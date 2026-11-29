/**
 * 每日分享：农场礼包（1/42）与牧场罐头（share_id=102）独立执行。
 * 牧场使用 int64 分享 ID、share_infos 状态及官方奖励字段，不能复用旧礼包 bool 请求。
 */
const { sendMsgAsync } = require('../utils/network');
const { util: protobufUtil } = require('protobufjs');
const { ranchSession } = require('./ranch-session');
const { types } = require('../utils/proto');
const { log, toNum } = require('../utils/utils');
const { getItemById } = require('../config/gameConfig');
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');

const DAILY_KEY = 'daily_share';

// 分享上报场景号（抓包确认，对齐参考项目）
const DAILY_SHARE_FIELD_1 = 1;
const DAILY_SHARE_FIELD_4 = 42;
const RANCH_SHARE_ID = 102;
// ShareDoc：type=101、未废弃且无活动限制的牧场分享文案。
const RANCH_SHARE_DOC_ID = 2101;
const RANCH_DAILY_KEY = 'ranch_daily_share';
const CLAIM_STATE_FILE = () => getDataFile('share-claim-daily.json');

// 两次检查最小间隔：10分钟
const CHECK_COOLDOWN_MS = 10 * 60 * 1000;

// 每日状态追踪
let doneDateKey = '';
let claimDoneDateKey = null; // null = 尚未从持久化文件加载
let lastCheckAt = 0;
let lastClaimAt = 0;
let sharePending = null;
let recentResult = null; // 仅农场礼包复用；不能用于牧场 102 的领取判断。
let recentResultDate = '';
let ranchPending = null;
let ranchLastCheckAt = 0;
let ranchLastCheckDate = '';
let ranchShareReportedDate = '';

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

async function checkCanShare(options = {}) {
  const request = types.CheckCanShareRequest.encode(
    types.CheckCanShareRequest.create({})
  ).finish();
  const { body } = await sendMsgAsync('gamepb.sharepb.ShareService', 'CheckCanShare', request, 20000, options);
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
  return { outcome: items.some(item => toNum(item.id) > 0 && toNum(item.count) > 0) ? 'claimed' : 'unconfirmed', items };
}

// 农场礼包的独立 singleflight 与冷却，不影响牧场或活动自定义分享。
function getDailyShareResult(force = false) {
  if (sharePending) return sharePending;
  const today = getDateKey();
  if (!force && recentResultDate === today && Date.now() - lastCheckAt < CHECK_COOLDOWN_MS) {
    return Promise.resolve(recentResult || { outcome: 'check_failed', items: [] });
  }
  lastCheckAt = Date.now();
  recentResultDate = today;
  recentResult = null;
  sharePending = runShareFlow()
    .then(result => {
      recentResult = result;
      return result;
    })
    .finally(() => { sharePending = null; });
  return sharePending;
}

function hasRanchShareReward(items) {
  return items.reduce((total, item) => total + (toNum(item.id) === 80021 ? Math.max(0, toNum(item.count)) : 0), 0) >= 5;
}

function getClaimAccountKey() {
  const accountId = String(process.env.FARM_ACCOUNT_ID || 'default').trim() || 'default';
  return `${Buffer.from(accountId, 'utf8').toString('hex')}:ranch-share-102-v2`;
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

// ---- 牧场每日首次分享领奖（独立的 share_id=102）----

function ranchShareInfo(reply) {
  const infos = reply && reply.share_infos;
  if (!infos) return null;
  // protobufjs 将 int64 map 键解码为 8 字节哈希；toObject 后才是十进制字符串。
  for (const key of [String(RANCH_SHARE_ID), protobufUtil.longToHash(RANCH_SHARE_ID)]) {
    if (Object.prototype.hasOwnProperty.call(infos, key)) return infos[key];
  }
  return null;
}

async function runRanchShareFlow(dayKey) {
  // 托管网关在另一线程持有连接，需显式传递牧场场景；直连仍复用外层事务。
  const options = { scene: 'ranch' };
  if (ranchShareReportedDate !== dayKey) {
    const check = await checkCanShare(options);
    if (!check || check.can_share !== true) return { outcome: 'none', items: [] };

    const reportRequest = types.RanchReportShareRequest.encode(
      types.RanchReportShareRequest.create({
        share_id: RANCH_SHARE_ID, params: [], channel: 0, doc_id: RANCH_SHARE_DOC_ID,
      })
    ).finish();
    const report = await sendMsgAsync('gamepb.sharepb.ShareService', 'ReportShare', reportRequest, 20000, options);
    const info = ranchShareInfo(types.RanchReportShareReply.decode(report.body));
    if (info && info.is_claimed === true) return { outcome: 'already', items: [] };
    if (!info || toNum(info.share_count) <= 0) {
      return { outcome: 'unconfirmed', items: [], reason: '分享回包未确认 102 的分享状态' };
    }
    ranchShareReportedDate = dayKey;
  }

  const claimRequest = types.RanchClaimShareRewardRequest.encode(
    types.RanchClaimShareRewardRequest.create({ share_id: RANCH_SHARE_ID })
  ).finish();
  let claim;
  try {
    const response = await sendMsgAsync('gamepb.sharepb.ShareService', 'ClaimShareReward', claimRequest, 20000, options);
    claim = types.RanchClaimShareRewardReply.decode(response.body);
  } catch (err) {
    if (isAlreadyClaimedError(err)) {
      return { outcome: 'unconfirmed', items: [], reason: '领取接口提示已领取，但未返回 102 的领取状态' };
    }
    throw err;
  }
  const items = Array.isArray(claim.rewards) ? claim.rewards : [];
  if (hasRanchShareReward(items)) return { outcome: 'claimed', items };
  const info = ranchShareInfo(claim);
  if (info && info.is_claimed === true) return { outcome: 'already', items: [] };
  return { outcome: 'unconfirmed', items: [], reason: '领取回包未确认罐头×5或 102 已领取状态' };
}

/** 牧场开关独立控制；同一账号同日只保留一条在途链，失败至少等 10 分钟。 */
async function claimDailyShareRewardIfAvailable(automation = null) {
  if (automation && automation.share_claim_daily === false) return false;
  const dayKey = getDateKey();
  if (loadClaimDoneDate() === dayKey) return false;
  if (ranchPending) return ranchPending;
  if (ranchLastCheckDate === dayKey && Date.now() - ranchLastCheckAt < CHECK_COOLDOWN_MS) return false;
  ranchLastCheckAt = Date.now();
  ranchLastCheckDate = dayKey;
  ranchPending = (async () => {
    try {
      // 牧场分享配置的 global_scene_ids=2；整条链复用牧场租约，不让默认农场路由接管。
      const result = await ranchSession.inRanch(() => runRanchShareFlow(dayKey), { key: 'daily-share-102' });
      // 旧日的迟到回包不能把新一天标成已领取。
      if (dayKey !== getDateKey()) return false;
      if (result.outcome === 'claimed' || result.outcome === 'already') {
        markClaimDoneToday();
        if (result.outcome === 'already') {
          log('分享', '牧场每日分享（102）：服务端已确认今日已领取', {
            module: 'task', event: RANCH_DAILY_KEY, result: 'none',
          });
          return false;
        }
        lastClaimAt = Date.now();
        const summary = getRewardSummary(result.items);
        log('分享', `牧场每日分享（102）领取成功${summary ? ` → ${summary}` : ''}`, {
          module: 'task', event: RANCH_DAILY_KEY, result: 'ok', count: result.items.length,
        });
        return true;
      }
      log('分享', result.outcome === 'none'
        ? '牧场每日分享（102）：当前不可分享，10 分钟后再检查'
        : `牧场每日分享（102）未确认：${result.reason}，10 分钟后再检查`, {
        module: 'task', event: RANCH_DAILY_KEY, result: 'none',
      });
      return false;
    } catch (err) {
      log('分享', `牧场每日分享（102）失败，10 分钟后再检查: ${err && err.message || err}`, {
        module: 'task', event: RANCH_DAILY_KEY, result: 'error',
      });
      return false;
    }
  })().finally(() => { ranchPending = null; });
  return ranchPending;
}

// ---- 主逻辑（与参考项目 checkDailyShareStatus 一致）----

/**
 * 执行每日分享任务；带 10 分钟检查冷却与当日去重。
 * @param {boolean} force - 强制检查
 */
async function performDailyShare(force = false) {
  if (!force && isDoneToday()) return false;
  let result;
  try {
    result = await getDailyShareResult();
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
  if (result.outcome === 'check_failed' || result.outcome === 'unconfirmed') return false;

  markDoneToday();
  if (result.outcome === 'already') {
    log('分享', '今日农场分享奖励已领取', { module: 'task', event: DAILY_KEY, result: 'none' });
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
    ranchLastCheckAt,
    lastClaimAt,
  }),
};
