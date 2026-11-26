/**
 * 分享服务 - 每日自动完成分享并领取奖励
 *
 * 流程对齐参考项目（liyangpengs/qq-farm-bot core/src/services/share.ts）：
 * - CheckCanShare → 判断分享入口是否可用
 * - ReportShare(field_1=1, field_4=42) → 上报每日礼包分享（青梅酿为 field_1=11/field_4=215）
 * - ClaimShareReward(field_1=true) → 领取奖励，回包 items 即到账物品
 *
 * 协议字段以抓包为准：ClaimShareRewardReply.items 位于 field 1（wire type 2），
 * 旧版本误把它声明成 field 3 的 success，导致领取成功也被判失败。
 *
 * 成功判据：ReportShare/ClaimShareReward 无错误抛出即视为成功（items 仅用于日志摘要）；
 * 错误码 1009001 /「已经领取」视为今日已完成并持久化。
 */
const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { log, toNum } = require('../utils/utils');
const { getItemById } = require('../config/gameConfig');
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');

const DAILY_KEY = 'daily_share';

// 分享上报场景号（抓包确认，对齐参考项目）
const DAILY_SHARE_FIELD_1 = 1;
const DAILY_SHARE_FIELD_4 = 42;
const CLAIM_STATE_FILE = () => getDataFile('share-claim-daily.json');

// 两次检查最小间隔：10分钟
const CHECK_COOLDOWN_MS = 10 * 60 * 1000;

// 每日状态追踪
let doneDateKey = '';
let claimDoneDateKey = null; // null = 尚未从持久化文件加载
let lastCheckAt = 0;
let lastClaimAt = 0;

// ---- 日期工具 ----

function getDateKey() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function markDoneToday() {
  doneDateKey = getDateKey();
}

function isDoneToday() {
  return doneDateKey === getDateKey();
}

// ---- 奖励摘要 ----
// 1001→金币, 1002→经验, 500→点券

function getRewardSummary(items) {
  const list = Array.isArray(items) ? items : [];
  const parts = [];
  for (const item of list) {
    const id = toNum(item.id);
    const count = toNum(item.count);
    if (count <= 0) continue;
    if (id === 1001 || id === 500001) {
      parts.push(`金币${count}`);
    } else if (id === 1002 || id === 500002) {
      parts.push(`经验${count}`);
    } else if (id === 500) {
      parts.push(`点券${count}`);
    } else {
      const info = getItemById(id);
      const name = info && info.name ? String(info.name) : `物品#${id}`;
      parts.push(`${name}x${count}`);
    }
  }
  return parts.join('/');
}

/**
 * 判断是否"已领取"错误
 */
function isAlreadyClaimedError(err) {
  const msg = String(err && err.message || '');
  return msg.includes('code=1009001') || msg.includes('1009001') || msg.includes('已经领取');
}

// ---- RPC 调用 ----

async function checkCanShare() {
  const request = types.CheckCanShareRequest.encode(
    types.CheckCanShareRequest.create({})
  ).finish();
  const { body } = await sendMsgAsync('gamepb.sharepb.ShareService', 'CheckCanShare', request);
  return types.CheckCanShareReply.decode(body);
}

async function reportShare(field1 = DAILY_SHARE_FIELD_1, field4 = DAILY_SHARE_FIELD_4) {
  const request = types.ReportShareRequest.encode(
    types.ReportShareRequest.create({ field_1: field1, field_4: field4 })
  ).finish();
  const { body } = await sendMsgAsync('gamepb.sharepb.ShareService', 'ReportShare', request);
  return types.ReportShareReply.decode(body);
}

async function claimShareReward() {
  const request = types.ClaimShareRewardRequest.encode(
    types.ClaimShareRewardRequest.create({ field_1: true })
  ).finish();
  const { body } = await sendMsgAsync('gamepb.sharepb.ShareService', 'ClaimShareReward', request);
  return types.ClaimShareRewardReply.decode(body);
}

/**
 * 执行一次完整分享流程（Check → Report → Claim）。
 * @returns {Promise<{outcome:'claimed'|'none'|'already'|'check_failed', items:Array}>}
 */
async function runShareFlow() {
  let checkResult;
  try {
    checkResult = await checkCanShare();
  } catch (err) {
    log('分享', `每日分享-检查失败: ${err && err.message || err}`, {
      module: 'task', event: DAILY_KEY, result: 'error'
    });
    return { outcome: 'check_failed', items: [] };
  }
  if (!checkResult || !checkResult.can_share) {
    return { outcome: 'none', items: [] };
  }

  // 上报分享（每日礼包固定场景 1/42）——这是游戏内的“每日礼包”上报，
  // 与 QQ 原生转发（wish 活动的 ReportArkClick）无关，属于参考项目确认的正常流程。
  await reportShare();

  let claimResult;
  try {
    claimResult = await claimShareReward();
  } catch (err) {
    if (isAlreadyClaimedError(err)) return { outcome: 'already', items: [] };
    throw err;
  }

  const items = Array.isArray(claimResult && claimResult.items) ? claimResult.items : [];
  return { outcome: 'claimed', items };
}

function getClaimAccountKey() {
  return String(process.env.FARM_ACCOUNT_ID || 'default')
    .trim().replace(/[^\w-]/g, '_') || 'default';
}

function loadClaimDoneDate() {
  if (claimDoneDateKey !== null) return claimDoneDateKey;
  try {
    const state = readJsonFile(CLAIM_STATE_FILE(), () => ({}));
    claimDoneDateKey = String((state && state[getClaimAccountKey()]) || '');
  } catch {
    claimDoneDateKey = '';
  }
  return claimDoneDateKey;
}

function markClaimDoneToday() {
  const key = getDateKey();
  claimDoneDateKey = key;
  try {
    const loaded = readJsonFile(CLAIM_STATE_FILE(), () => ({}));
    const state = (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) ? loaded : {};
    state[getClaimAccountKey()] = key;
    writeJsonFileAtomic(CLAIM_STATE_FILE(), state, 2);
  } catch (err) {
    log('分享', `领取状态持久化失败: ${err && err.message || err}`, {
      module: 'task', event: DAILY_KEY, result: 'error'
    });
  }
}

// ---- 每日首次分享领奖（自动化开关 gated）----

/**
 * 每日首次分享领奖（与 performDailyShare 同一协议流程，但独立持久化 + 自动化开关 gate）。
 *
 * @param {object} [automation=null] 可选的自动化配置；显式为 false 时不执行。
 * @returns {Promise<boolean>} 是否确认领取到账
 */
async function claimDailyShareRewardIfAvailable(automation = null) {
  if (automation && automation.share_claim_daily === false) return false;
  if (loadClaimDoneDate() === getDateKey()) return false;

  let result;
  try {
    result = await runShareFlow();
  } catch (err) {
    log('分享', `每日分享领奖失败: ${err && err.message || err}`, {
      module: 'task', event: DAILY_KEY, result: 'error'
    });
    return false;
  }

  if (result.outcome === 'none') {
    log('分享', '每日分享领奖-当前无可领取分享', {
      module: 'task', event: DAILY_KEY, result: 'none'
    });
    return false;
  }
  if (result.outcome === 'check_failed') return false;

  markClaimDoneToday();
  lastClaimAt = Date.now();
  if (result.outcome === 'already') {
    log('分享', '每日分享领奖-今日已领取', {
      module: 'task', event: DAILY_KEY, result: 'none'
    });
    return false;
  }

  const summary = getRewardSummary(result.items);
  log('分享', `每日分享领奖成功${summary ? ` → ${summary}` : ''}`, {
    module: 'task', event: DAILY_KEY, result: 'ok', count: result.items.length
  });
  return true;
}

// ---- 主逻辑（与参考项目 checkDailyShareStatus 一致）----

/**
 * 执行每日分享任务；带 10 分钟检查冷却与当日去重。
 * @param {boolean} force - 强制检查
 */
async function performDailyShare(force = false) {
  const now = Date.now();

  if (!force && isDoneToday()) return false;
  if (!force && now - lastCheckAt < CHECK_COOLDOWN_MS) return false;

  lastCheckAt = now;

  let result;
  try {
    result = await runShareFlow();
  } catch (err) {
    log('分享', `领取失败: ${err && err.message || err}`, {
      module: 'task', event: DAILY_KEY, result: 'error'
    });
    return false;
  }

  if (result.outcome === 'none') {
    log('分享', '今日暂无可领取分享礼包', { module: 'task', event: DAILY_KEY, result: 'none' });
    return false;
  }
  if (result.outcome === 'check_failed') return false;

  markDoneToday();
  if (result.outcome === 'already') {
    log('分享', '今日分享奖励已领取', { module: 'task', event: DAILY_KEY, result: 'none' });
    return false;
  }

  const summary = getRewardSummary(result.items);
  lastClaimAt = Date.now();
  log('分享', summary ? `领取成功 → ${summary}` : '领取成功', {
    module: 'task', event: DAILY_KEY, result: 'ok', count: result.items.length
  });
  return true;
}

module.exports = {
  checkCanShare,
  performDailyShare,
  claimDailyShareRewardIfAvailable,
  reportShare,
  reportActivityShare: (source, scene) => reportShare(source, scene),
  getShareDailyState: () => ({
    key: DAILY_KEY,
    doneToday: isDoneToday(),
    claimDoneToday: loadClaimDoneDate() === getDateKey(),
    lastCheckAt,
    lastClaimAt,
  }),
};
