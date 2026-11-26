/** 北京时间夜间串行补读；账号批次与冷却持久化。 */
const friendPool = require('./friend-pool');
const { ACCOUNT_COOLDOWN_MS } = friendPool;
const { getAutoReadWindow } = require('./friend-pool-read-window');
const { createModuleLogger } = require('./logger');

const log = createModuleLogger('friend-pool-autoread');

const ITEMS_PER_BATCH = 10;
const BATCHES_PER_ROUND = 5;
const ROUND_COOLDOWN_MS = 30 * 60 * 1000;
/** 单条读取之间的间隔（传给 worker） */
const PER_ITEM_DELAY_MS = 500;
/** 一批里最多换几个账号试 */
const MAX_ACCOUNT_TRIES = Infinity;

/**
 * 运行态：主进程里正在跑的自动补读（页面轮询展示「正在读取 / 最近结果」）。
 * 持久化的部分在号池的 autoRead 里（跨重启保留），这里只放内存态的当前进度。
 */
const runtime = {
  running: false,
  startedAt: 0,
  finishedAt: 0,
  read: 0,
  batches: 0,
  accounts: [],
  lastError: '',
};

function dayKey(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function shuffle(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 旧记录没有 cooldownUntil 时，以该账号历史 lastRunAt 兼容推导。 */
function accountCooldownUntil(info = {}) {
  if (Number.isFinite(Number(info.cooldownUntil))) return Number(info.cooldownUntil);
  const lastRunAt = Number(info.lastRunAt) || 0;
  return lastRunAt ? lastRunAt + ACCOUNT_COOLDOWN_MS : 0;
}

/**
 * 尝试执行一轮自动补读；不满足条件时直接返回 skipped。
 * @param {{
 *   accounts?: Array<{id:any,name?:string,platform?:string}>,
 *   callWorkerApi?: Function,
 *   isAccountAvailable?: (accountId:string)=>boolean,
 *   sleep?: (ms:number)=>Promise<void>,
 *   now?: ()=>number
 * }} deps
 */
async function maybeRunDailyAutoRead(deps = {}) {
  const { accounts, callWorkerApi, now = () => Date.now() } = deps;
  if (runtime.running) return { skipped: true, reason: '自动补读正在进行中' };
  if (typeof callWorkerApi !== 'function') return { skipped: true, reason: '没有可用的 worker 调用入口' };

  const state = friendPool.getAutoReadState() || {};
  const nowMs = now();
  const window = getAutoReadWindow(nowMs);
  if (!window.windowActive) return { skipped: true, reason: '等待北京时间 02:00–06:00', ...window };
  const items = friendPool.getItemsMissingProfile(Number.MAX_SAFE_INTEGER);
  if (!items.length) return { skipped: true, reason: '号池资料已齐全', ...window };

  // 所有微信账号都能读（号池共享，不挑「谁加的好友」）
  const wxAccounts = (Array.isArray(accounts) ? accounts : [])
    .filter((account) => account && (account.platform === 'wx' || account.platform === 'wechat' || !account.platform));
  if (wxAccounts.length === 0) return { skipped: true, reason: '没有微信账号' };

  const perAccount = (state.accounts && typeof state.accounts === 'object') ? state.accounts : {};
  // 轮换：最久没用的账号优先；没记录过的打散后排后面
  const accountOrder = shuffle(wxAccounts)
    .map((account) => ({ account, lastRunAt: Number((perAccount[String(account.id)] || {}).lastRunAt) || 0 }))
    .sort((a, b) => a.lastRunAt - b.lastRunAt)
    .map((entry) => entry.account);
  const unavailable = new Set();
  const isOnline = (account) => typeof deps.isAccountAvailable !== 'function'
    || deps.isAccountAvailable(String(account.id));
  // 每次筛选和 RPC 前均重新读取持久状态，不能复用 tick 开始时的快照。
  const cooldownUntil = (account) => accountCooldownUntil(
    (friendPool.getAutoReadState().accounts || {})[String(account.id)],
  );
  const isAvailable = (account) => !unavailable.has(String(account.id))
    && isOnline(account) && cooldownUntil(account) <= now();
  const unavailableResult = (lastError = '') => {
    const pending = accountOrder.filter(isOnline).map(cooldownUntil).filter(until => until > now());
    return pending.length
      ? { reason: '账号都不可用：自动好友探查账号冷却中', nextAvailableAt: Math.min(...pending) }
      : { reason: `账号都不可用：${lastError || '没有在线账号'}` };
  };

  let read = 0;
  let batches = 0;
  let cursor = 0;
  let interrupted = false;
  let stopped = {};
  const usedAccounts = [];

  runtime.running = true;
  runtime.startedAt = nowMs;
  runtime.finishedAt = 0;
  runtime.read = 0;
  runtime.batches = 0;
  runtime.accounts = [];
  runtime.lastError = '';

  try {
    while (cursor < items.length && getAutoReadWindow(now()).windowActive && now() < window.windowEndAt) {
      const size = Math.min(ITEMS_PER_BATCH, items.length - cursor);
      const chunk = items.slice(cursor, cursor + size);
      const payload = chunk.map((item) => ({
        uid: item.uid,
        openid: item.openid,
        shareKey: item.shareKey,
        shareSource: item.shareSource,
      }));

      // 这一批在可用账号里轮着找；都不可用就放弃本轮，等下一次 tick
      let result = null;
      let usedAccountId = '';
      let lastError = '';
      const candidates = accountOrder.filter(isAvailable);
      const rotate = candidates.length ? batches % candidates.length : 0;
      let tries = 0;
      for (let attempt = 0; attempt < candidates.length && tries < MAX_ACCOUNT_TRIES; attempt += 1) {
        const account = candidates[(rotate + attempt) % candidates.length];
        const accountId = String(account.id);
        // 每次 RPC 前重新读 manager 的实时连接状态，重试期间也可能离线。
        if (!getAutoReadWindow(now()).windowActive || now() >= window.windowEndAt) break;
        if (!isAvailable(account)) continue;
        tries += 1;
        try {
          const response = await callWorkerApi(accountId, 'fetchSharerLevels', payload, {
            delayMs: PER_ITEM_DELAY_MS,
            autoRead: true,
            windowEndAt: window.windowEndAt,
          }, { _timeoutMs: 180000 });
          const total = Math.max(0, Math.min(size, Math.trunc(Number(response?.total) || 0)));
          // 中断或零进度账号本轮隔离，避免重连抖动造成反复选择、无限重试。
          if (response?.interrupted || total === 0) unavailable.add(accountId);
          if (total === 0) {
            lastError = response?.interrupted ? '账号读取中断' : '账号读取无进度';
            runtime.lastError = lastError;
            continue;
          }
          result = { ...response, total };
          usedAccountId = accountId;
          break;
        } catch (error) {
          lastError = String(error && error.message ? error.message : error);
          runtime.lastError = lastError;
          // 连接异常、未运行或繁忙时换号；其他业务异常仍向上报告。
          const connectionError = ['offline', 'auth', 'connection', 'disconnected', 'network'].includes(error?.errorType)
            || /^(CONNECTION_CLOSED|ECONNRESET|ECONNREFUSED|EPIPE|ENOTCONN)$/.test(String(error?.code || ''))
            || /账号未运行|离线|断线|断开|未连接|连接|会话.*断开|未登录|登录失效|请重新登录|connection|disconnect|socket|ECONN|EPIPE|not\s*connected|network/i.test(lastError);
          if (connectionError) unavailable.add(accountId);
          if (!connectionError && error?.errorType !== 'automation_busy'
              && !/automation_busy|正在执行|繁忙|busy/i.test(lastError)) throw error;
          log.info(`账号 ${accountId} 暂不可用（${lastError}），换下一个账号`, {
            module: 'friend', event: '自动读等级跳过账号',
          });
        } finally {
          // 已发起 RPC 的成功、失败、繁忙、超时或中断都从结束时开始冷却。
          friendPool.markAutoReadAccountCooldown(accountId, now(), { batchesPerRound: BATCHES_PER_ROUND, roundCooldownMs: ROUND_COOLDOWN_MS });
        }
      }
      if (!result) {
        stopped = unavailableResult(lastError);
        if (read > 0) {
          interrupted = true;
          break;
        }
        return {
          skipped: true,
          ...stopped,
        };
      }

      const ok = Number(result.ok) || 0;
      const failed = Number(result.failed) || 0;
      const completed = result.total;
      read += completed;
      batches += 1;
      cursor += completed;
      if (!usedAccounts.includes(usedAccountId)) usedAccounts.push(usedAccountId);
      runtime.read = read;
      runtime.batches = batches;
      runtime.accounts = usedAccounts.slice();

      friendPool.markAutoReadRun({
        lastAccountId: usedAccountId,
        itemsRead: completed,
        batches: 1,
        lastResult: { total: result.total, ok, failed },
        now: now(),
      });
      log.info(`已读 ${completed} 条（成功 ${ok}，失败 ${failed}），账号 ${usedAccountId}；每批最多 ${ITEMS_PER_BATCH} 人`, {
        module: 'friend', event: '自动读等级批次', result: ok > 0 ? 'ok' : 'failed',
      });

      if (cursor >= items.length) break;
      if (!accountOrder.some(isAvailable)) {
        stopped = unavailableResult();
        interrupted = true;
        break;
      }

    }
  } finally {
    runtime.running = false;
    runtime.finishedAt = now();
  }

  let missing = 0;
  try {
    missing = friendPool.getItemsMissingProfile(Number.MAX_SAFE_INTEGER).length;
  } catch (_) {
    missing = 0;
  }
  return {
    ok: true,
    ...stopped,
    interrupted,
    read,
    batches,
    accounts: usedAccounts,
    remaining: missing,
    ...getAutoReadWindow(now()),
  };
}

/**
 * 自动补读状态（给页面展示）：内存里的当前进度、北京时间窗口与账号冷却。
 */
function getAutoReadStatus(nowMs = Date.now()) {
  const state = friendPool.getAutoReadState() || {};
  let missing = 0;
  try {
    missing = friendPool.getItemsMissingProfile(Number.MAX_SAFE_INTEGER).length;
  } catch (_) {
    missing = 0;
  }
  const window = getAutoReadWindow(nowMs);
  const perAccount = (state.accounts && typeof state.accounts === 'object') ? state.accounts : {};
  const accounts = Object.keys(perAccount).map((accountId) => {
    const info = perAccount[accountId] || {};
    const cooldownUntil = accountCooldownUntil(info);
    return {
      accountId,
      lastRunAt: Number(info.lastRunAt) || 0,
      roundBatches: Number(info.roundBatches) || 0,
      cooldownUntil,
      cooldownRemainingMs: Math.max(0, cooldownUntil - nowMs),
      coolingDown: cooldownUntil > nowMs,
    };
  }).sort((a, b) => a.lastRunAt - b.lastRunAt);
  const coolingAccounts = accounts.filter(account => account.coolingDown);
  const nextAvailableAt = coolingAccounts.length
    ? Math.min(...coolingAccounts.map(account => account.cooldownUntil)) : 0;
  return {
    running: runtime.running,
    startedAt: runtime.startedAt,
    finishedAt: runtime.finishedAt,
    currentRead: runtime.read,
    currentBatches: runtime.batches,
    currentAccounts: runtime.accounts.slice(),
    lastError: runtime.lastError,
    lastRunAt: Number(state.lastRunAt) || 0,
    lastAccountId: state.lastAccountId || '',
    lastResult: state.lastResult || null,
    missing,
    accounts,
    ...window,
    batchesPerRound: BATCHES_PER_ROUND,
    batchGapMs: ACCOUNT_COOLDOWN_MS,
    roundCooldownMs: ROUND_COOLDOWN_MS,
    accountCooldownMs: ACCOUNT_COOLDOWN_MS,
    nextAvailableAt,
  };
}

module.exports = {
  maybeRunDailyAutoRead,
  dayKey,
  getAutoReadStatus,
  ITEMS_PER_BATCH,
  BATCHES_PER_ROUND,
  ROUND_COOLDOWN_MS,
  MAX_ACCOUNT_TRIES,
  ACCOUNT_COOLDOWN_MS,
};