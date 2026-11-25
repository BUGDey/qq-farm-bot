/**
 * 好友号池：空闲时自动补读等级/犬种。
 *
 * 设计要点（用户 2026-11-23 需求）：
 * - **按周期配额**：每 48 小时一个周期，周期内最多读 400 条；读完就等下一个周期，
 *   面板显示的是「下一次周期开始」的倒计时，不再是每个账号 24 小时冷却；
 * - **所有可读账号轮着用**：不要求「必须是当前登录账号加的好友」——号池是全账号共享的，
 *   任何在跑的微信账号都能 Enter 进对方农场读资料，所以按「最久没用」轮换；
 * - **少量多次**：每批只读 ITEMS_PER_BATCH 条，读完歇一会儿再读下一批，
 *   避免影响账号巡查/自动任务；
 * - 有自动任务在跑、或者马上要跑，就先等空闲（worker 内 waitForAutomationQuiet），
 *   等不到就放弃这一轮、留给下一次 tick。
 */
const friendPool = require('./friend-pool');
const { createModuleLogger } = require('./logger');

const log = createModuleLogger('friend-pool-autoread');

/** 每批读几条：worker 里每条之间还有 500ms 间隔 */
const ITEMS_PER_BATCH = 5;
/** 一个周期多长：48 小时 */
const CYCLE_MS = 48 * 60 * 60 * 1000;
/** 一个周期最多读多少条 */
const CYCLE_TARGET = 400;
/** 两次 tick 之间至少隔 2 分钟，避免频繁触发 */
const MIN_TICK_GAP_MS = 2 * 60 * 1000;
/** 每批之间的休息时间：8~15 秒随机 */
const BATCH_GAP_MIN_MS = 8 * 1000;
const BATCH_GAP_MAX_MS = 15 * 1000;
/** 单条读取之间的间隔（传给 worker） */
const PER_ITEM_DELAY_MS = 500;
/** 一批里最多换几个账号试 */
const MAX_ACCOUNT_TRIES = 5;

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

function sleep(ms, deps) {
  if (typeof deps.sleep === 'function') return deps.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomGap() {
  return BATCH_GAP_MIN_MS + Math.floor(Math.random() * (BATCH_GAP_MAX_MS - BATCH_GAP_MIN_MS + 1));
}

/** 当前周期的起点与进度：跨周期就重置 */
function cycleState(state, nowMs) {
  const startedAt = Number(state && state.cycleStartedAt) || 0;
  const read = Number(state && state.readInCycle) || 0;
  if (!startedAt || nowMs - startedAt >= CYCLE_MS) {
    return { startedAt: nowMs, read: 0, fresh: true };
  }
  return { startedAt, read, fresh: false };
}

/**
 * 尝试执行一轮自动补读；不满足条件时直接返回 skipped。
 * @param {{
 *   accounts?: Array<{id:any,name?:string,platform?:string}>,
 *   callWorkerApi?: Function,
 *   sleep?: (ms:number)=>Promise<void>,
 *   now?: ()=>number
 * }} deps
 */
async function maybeRunDailyAutoRead(deps = {}) {
  const { accounts, callWorkerApi, now = () => Date.now() } = deps;
  if (typeof callWorkerApi !== 'function') return { skipped: true, reason: '没有可用的 worker 调用入口' };

  const state = friendPool.getAutoReadState() || {};
  const nowMs = now();
  if (state.lastRunAt && nowMs - Number(state.lastRunAt) < MIN_TICK_GAP_MS) {
    return { skipped: true, reason: '距上一条读取不足 2 分钟' };
  }

  const cycle = cycleState(state, nowMs);
  const cycleLeft = Math.max(0, CYCLE_TARGET - cycle.read);
  const nextCycleAt = cycle.startedAt + CYCLE_MS;

  // 新周期先把起点落盘，面板倒计时才有依据
  if (cycle.fresh) {
    try {
      friendPool.markAutoReadRun({
        cycleStartedAt: cycle.startedAt,
        readInCycle: 0,
        now: nowMs,
      });
    } catch (_) {
      // 落盘失败不影响本轮读取
    }
  }

  if (cycleLeft === 0) {
    return {
      skipped: true,
      reason: `本周期 400 条已读完，等待下一次周期`,
      nextCycleAt,
      cycleRead: cycle.read,
      cycleTarget: CYCLE_TARGET,
    };
  }

  const items = friendPool.getItemsMissingProfile(Math.min(cycleLeft, CYCLE_TARGET));
  if (items.length === 0) {
    return {
      skipped: true,
      reason: '号池资料已齐全',
      nextCycleAt,
      cycleRead: cycle.read,
      cycleTarget: CYCLE_TARGET,
    };
  }

  // 所有微信账号都能读（号池共享，不挑「谁加的好友」）
  const wxAccounts = (Array.isArray(accounts) ? accounts : [])
    .filter((account) => account && (account.platform === 'wx' || account.platform === 'wechat' || !account.platform));
  if (wxAccounts.length === 0) return { skipped: true, reason: '没有微信账号' };

  const perAccount = (state.accounts && typeof state.accounts === 'object') ? state.accounts : {};
  // 轮换：最久没用的账号优先；没记录过的打散后排后面
  const accountOrder = shuffle(wxAccounts)
    .map((account) => ({ account, lastRunAt: Number((perAccount[String(account.id)] || {}).lastRunAt) || 0 }))
    .sort((a, b) => a.lastRunAt - b.lastRunAt)
    .map((entry) => entry.account)
    .slice(0, MAX_ACCOUNT_TRIES);

  let read = 0;
  let batches = 0;
  let cursor = 0;
  let cycleRead = cycle.read;
  const usedAccounts = [];

  runtime.running = true;
  runtime.startedAt = nowMs;
  runtime.finishedAt = 0;
  runtime.read = 0;
  runtime.batches = 0;
  runtime.accounts = [];
  runtime.lastError = '';

  try {
    while (cursor < items.length && cycleRead < CYCLE_TARGET) {
      const size = Math.min(ITEMS_PER_BATCH, items.length - cursor, CYCLE_TARGET - cycleRead);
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
      const rotate = batches % accountOrder.length;
      for (let attempt = 0; attempt < accountOrder.length; attempt += 1) {
        const account = accountOrder[(rotate + attempt) % accountOrder.length];
        const accountId = String(account.id);
        try {
          result = await callWorkerApi(accountId, 'fetchSharerLevels', payload, {
            delayMs: PER_ITEM_DELAY_MS,
            autoRead: true,
          }, { _timeoutMs: 180000 });
          usedAccountId = accountId;
          break;
        } catch (error) {
          lastError = String(error && error.message ? error.message : error);
          runtime.lastError = lastError;
          // 账号没在跑/被别的任务占着：换下一个账号试这批
          if (!/账号未运行|automation_busy|正在执行|繁忙|busy/i.test(lastError)) throw error;
          log.info(`账号 ${accountId} 暂不可用（${lastError}），换下一个账号`, {
            module: 'friend', event: '自动读等级跳过账号',
          });
        }
      }
      if (!result) {
        return {
          skipped: true,
          reason: `账号都不可用：${lastError}`,
          nextCycleAt,
          cycleRead,
          cycleTarget: CYCLE_TARGET,
        };
      }

      const ok = Number(result.ok) || 0;
      const failed = Number(result.failed) || 0;
      read += size;
      cycleRead += size;
      batches += 1;
      cursor += size;
      if (!usedAccounts.includes(usedAccountId)) usedAccounts.push(usedAccountId);
      runtime.read = read;
      runtime.batches = batches;
      runtime.accounts = usedAccounts.slice();

      friendPool.markAutoReadRun({
        lastAccountId: usedAccountId,
        itemsRead: size,
        batches: 1,
        lastResult: { total: result.total, ok, failed },
        cycleStartedAt: cycle.startedAt,
        readInCycle: cycleRead,
        now: now(),
      });
      log.info(`已读 ${size} 条（成功 ${ok}，失败 ${failed}），账号 ${usedAccountId}；本周期 ${cycleRead}/${CYCLE_TARGET}`, {
        module: 'friend', event: '自动读等级批次', result: ok > 0 ? 'ok' : 'failed',
      });

      if (cursor >= items.length || cycleRead >= CYCLE_TARGET) break;
      await sleep(randomGap(), deps);
    }
  } finally {
    runtime.running = false;
    runtime.finishedAt = Date.now();
  }

  let missing = 0;
  try {
    missing = friendPool.getItemsMissingProfile(5000).length;
  } catch (_) {
    missing = 0;
  }
  return {
    ok: true,
    read,
    batches,
    accounts: usedAccounts,
    remaining: missing,
    cycleRead,
    cycleTarget: CYCLE_TARGET,
    nextCycleAt,
  };
}

/**
 * 自动补读状态（给页面展示）：内存里的当前进度 + 48 小时周期进度。
 */
function getAutoReadStatus(nowMs = Date.now()) {
  const state = friendPool.getAutoReadState() || {};
  let missing = 0;
  try {
    missing = friendPool.getItemsMissingProfile(5000).length;
  } catch (_) {
    missing = 0;
  }
  const cycle = cycleState(state, nowMs);
  const nextCycleAt = cycle.startedAt + CYCLE_MS;
  const perAccount = (state.accounts && typeof state.accounts === 'object') ? state.accounts : {};
  const accounts = Object.keys(perAccount).map((accountId) => {
    const info = perAccount[accountId] || {};
    return {
      accountId,
      lastRunAt: Number(info.lastRunAt) || 0,
    };
  }).sort((a, b) => a.lastRunAt - b.lastRunAt);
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
    // 周期信息：面板显示「本周期已读 N/400，下次周期 X 后」
    cycleStartedAt: cycle.startedAt,
    cycleRead: cycle.read,
    cycleTarget: CYCLE_TARGET,
    nextCycleAt,
    cycleRemainingMs: Math.max(0, nextCycleAt - nowMs),
    cycleMs: CYCLE_MS,
    cooldownMs: CYCLE_MS,
    minTickGapMs: MIN_TICK_GAP_MS,
  };
}

module.exports = {
  maybeRunDailyAutoRead,
  dayKey,
  getAutoReadStatus,
  ITEMS_PER_BATCH,
  CYCLE_MS,
  CYCLE_TARGET,
  MAX_ACCOUNT_TRIES,
};