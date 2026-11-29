const protobuf = require('protobufjs/minimal');
const { parentPort } = require('node:worker_threads');
const { CONFIG } = require('../config/config');
const {
  getKnownFriendGids,
  applyConfigSnapshot,
  getFriendBlacklist,
  removeFriendFromCache,
  updateFriendDogInfoCache,
} = require('../models/store');
const { sendMsgAsync, networkEvents, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { toLong, toNum, log, logWarn, randomDelay } = require('../utils/utils');
const { getInteractRecords } = require('./interact');
const { getCareerInfo } = require('./career');
const {
  acquireFriendVisitSession,
  releaseFriendVisitSession,
} = require('./friend-visit-session');

// ===== Constants =====
const QQ_FRIEND_LIST_BATCH_SIZE = 35;
const INVALID_KNOWN_FRIEND_GID_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours

// ===== Dog names mapping =====
const DOG_NAMES = {
  '90001': '田园犬',
  '90002': '牧羊犬',
  '90003': '斑点狗',
  '90011': '柯基',
  '90021': '护主犬',
  '90031': '比熊犬',
};

// ===== State =====
let hasInitializedFromVisitors = false;
let nextEmptyVisitorRetryAt = 0;
let hasBootstrappedQqFriendGids = false;
const invalidKnownFriendGidCooldownUntil = new Map();
const visitTokensByGid = new Map();
const QQ_MISSING_RETRY_MS = 30 * 60 * 1000;
const QQ_MISSING_STATE_LIMIT = 5000;
const missingQqFriendGids = new Map(); // gid -> { retryAt, checking }; no credentials or friend metadata
let qqSyncScope = '';
let qqSyncEpoch = 0;
let lastQqSyncDiagnostics = null;

function resetQqSyncState() {
  missingQqFriendGids.clear();
  lastQqSyncDiagnostics = null;
  qqSyncScope = '';
  qqSyncEpoch++;
}

function ensureQqSyncScope() {
  const scope = JSON.stringify([process.env.FARM_ACCOUNT_ID || '', toNum(getUserState().gid)]);
  if (scope !== qqSyncScope) {
    resetQqSyncState();
    qqSyncScope = scope;
  }
  return qqSyncEpoch;
}

function getLastQqSyncDiagnostics() {
  ensureQqSyncScope();
  return lastQqSyncDiagnostics ? JSON.parse(JSON.stringify(lastQqSyncDiagnostics)) : null;
}

if (networkEvents && typeof networkEvents.on === 'function') {
  networkEvents.on('disconnect', resetQqSyncState);
}

// ===== Dog Name =====
function getDogName(dogId) {
  return DOG_NAMES[toNum(dogId)] || '';
}

// ===== Protobuf helpers =====

/**
 * Check if a buffer is mostly printable UTF-8 text (>= 85% printable).
 * Used to decide whether to treat bytes as a nested protobuf or as a string.
 */
function isMostlyPrintableUtf8(buf) {
  if (!buf || buf.length === 0) return false;
  const text = Buffer.from(buf).toString('utf8');
  if (!text) return false;
  let printableCount = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    // TAB(9), LF(10), CR(13), or printable (32-126)
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
      printableCount++;
    }
  }
  return printableCount / text.length >= 0.85;
}

/**
 * Decode raw protobuf bytes into an array of {no, wire, value/length/fields} objects.
 * Recursively decodes nested messages up to `maxDepth` (default 2).
 */
function decodeProtoFields(rawBytes, depth = 0, maxDepth = 2) {
  const reader = protobuf.Reader.create(Buffer.from(rawBytes || []));
  const fields = [];
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x7;
    const entry = { no: fieldNo, wire: wireType };

    if (wireType === 0) {
      // Varint
      const val = reader.uint64();
      entry.value = Number(val.toString());
    } else if (wireType === 1) {
      // Fixed64
      entry.value = String(reader.fixed64());
    } else if (wireType === 2) {
      // Length-delimited (bytes / string / nested message)
      const bytes = reader.bytes();
      entry.length = bytes.length;
      if (isMostlyPrintableUtf8(bytes)) {
        entry.text = Buffer.from(bytes).toString('utf8');
      } else if (depth < maxDepth) {
        try {
          const nested = decodeProtoFields(bytes, depth + 1, maxDepth);
          if (nested.length > 0) {
            entry.fields = nested;
          }
        } catch (_) {
          // Ignore nested decode errors
        }
      }
    } else if (wireType === 5) {
      // Fixed32
      entry.value = reader.fixed32();
    } else {
      reader.skipType(wireType);
      continue;
    }
    fields.push(entry);
  }
  return fields;
}

/**
 * Recursively collect all varint (wireType === 0) integer values from decoded fields.
 */
function collectVarints(decodedFields, result = []) {
  for (const field of Array.isArray(decodedFields) ? decodedFields : []) {
    if (field && field.wire === 0 && Number.isFinite(field.value)) {
      result.push(Math.max(0, Math.floor(field.value)));
    }
    if (field && Array.isArray(field.fields)) {
      collectVarints(field.fields, result);
    }
  }
  return result;
}

/**
 * Parse the brief_dog_info protobuf bytes from VisitEnterReply.
 * Returns { dogId, numbers, rawLen, fields } or null.
 */
function parseBriefDogInfoBytes(bytes) {
  if (!bytes || bytes.length === 0) return null;
  let fields = [];
  try {
    fields = decodeProtoFields(bytes);
  } catch (_) {
    fields = [];
  }
  const varints = collectVarints(fields).filter(v => v > 0);
  const dogId = varints.find(id => Object.hasOwn(DOG_NAMES, id)) || 0;
  return {
    dogId,
    numbers: varints.slice(-3),   // last 3 varints
    rawLen: bytes.length,
    fields,
  };
}

/**
 * Extract dog info from VisitEnter reply raw bytes.
 * Looks for field number 3, wire type 2 (length-delimited).
 */
function extractVisitEnterBriefDogInfo(rawBytes) {
  if (!rawBytes || rawBytes.length === 0) return null;
  const reader = protobuf.Reader.create(Buffer.from(rawBytes));
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    const fieldNo = tag >>> 3;
    const wireType = tag & 0x7;
    if (fieldNo === 3 && wireType === 2) {
      const bytes = reader.bytes();
      return parseBriefDogInfoBytes(bytes);
    }
    reader.skipType(wireType);
  }
  return null;
}

// ===== IPC to master process =====
function postToMaster(msg) {
  try {
    if (process.send) {
      process.send(msg);
      return true;
    }
    if (parentPort && typeof parentPort.postMessage === 'function') {
      parentPort.postMessage(msg);
      return true;
    }
  } catch (_) {
    // Ignore IPC errors
  }
  return false;
}

// ===== Invalid known friend GID cooldown management =====

/** Remove expired cooldown entries. */
function pruneInvalidKnownFriendGidCooldown(now = Date.now()) {
  for (const [gid, until] of invalidKnownFriendGidCooldownUntil.entries()) {
    if (!gid || until <= now) {
      invalidKnownFriendGidCooldownUntil.delete(gid);
    }
  }
}

/** Clear invalid marks for specific GIDs. */
function clearInvalidKnownFriendGidMarks(gids) {
  for (const gid of normalizeFriendGids(gids)) {
    invalidKnownFriendGidCooldownUntil.delete(gid);
  }
}

/** Mark a friend GID as invalid with a cooldown period. */
function markKnownFriendGidInvalid(gid, now = Date.now()) {
  const numericGid = toNum(gid);
  if (!numericGid) return;
  invalidKnownFriendGidCooldownUntil.set(numericGid, now + INVALID_KNOWN_FRIEND_GID_COOLDOWN_MS);
}

/** Get the set of currently invalid GIDs (prune first). */
function getInvalidKnownFriendGidSet(now = Date.now()) {
  pruneInvalidKnownFriendGidCooldown(now);
  return new Set(invalidKnownFriendGidCooldownUntil.keys());
}

/** Normalize an array of GIDs: convert to numbers, remove zeros and duplicates. */
function normalizeFriendGids(rawGids) {
  const result = [];
  for (const raw of Array.isArray(rawGids) ? rawGids : []) {
    const num = toNum(raw);
    if (num <= 0) continue;
    if (result.includes(num)) continue;
    result.push(num);
  }
  return result;
}

/** Extract game_friends array from the reply object (supports both snake_case and camelCase). */
function extractReplyFriends(reply) {
  if (Array.isArray(reply && reply.game_friends)) return reply.game_friends;
  if (Array.isArray(reply && reply.gameFriends)) return reply.gameFriends;
  return [];
}

/** Deduplicate friend list by GID, keeping first occurrence. */
function dedupeFriendsByGid(friends) {
  const result = [];
  const seen = new Set();
  for (const friend of Array.isArray(friends) ? friends : []) {
    const gid = toNum(friend && friend.gid);
    if (gid <= 0 || seen.has(gid)) continue;
    seen.add(gid);
    result.push(friend);
  }
  return result;
}

/** Wrap deduplicated friends into a reply-shaped object. */
function buildFriendReply(friends) {
  const deduped = dedupeFriendsByGid(friends);
  return { game_friends: deduped, gameFriends: deduped };
}

/** Sync known friend GIDs into config and notify master process. */
function syncKnownFriendGidsFromFriends(friends) {
  // 顺手把回包里带的 open_id 攒下来：以后可以用它们调 SyncAll 自动补 GID
  try {
    require('./friend-openids').harvestFromFriends(friends);
  } catch {
    // 收集失败不影响主流程
  }
  const newGids = normalizeFriendGids(
    (Array.isArray(friends) ? friends : []).map(f => f && f.gid)
  );
  if (newGids.length === 0) return [];

  clearInvalidKnownFriendGidMarks(newGids);

  const currentGids = normalizeFriendGids(getKnownFriendGids());
  const mergedGids = normalizeFriendGids([...currentGids, ...newGids]);

  // No change
  if (mergedGids.length === currentGids.length &&
      mergedGids.every((gid, i) => gid === currentGids[i])) {
    return mergedGids;
  }

  // Persist (non-blocking via IPC)
  applyConfigSnapshot({ knownFriendGids: mergedGids }, { persist: false });
  const synced = postToMaster({ type: 'known_friend_gids_sync', gids: mergedGids });

  if (!synced) {
    // Fallback to immediate persistence
    applyConfigSnapshot({ knownFriendGids: mergedGids }, { persist: true });
  }
  return mergedGids;
}

/**
 * Get known QQ friend GIDs, excluding invalid and blacklisted ones.
 */
function getEffectiveKnownQqFriendGids() {
  const gids = normalizeFriendGids(getKnownFriendGids());
  clearInvalidKnownFriendGidMarks(gids);
  const accountId = process.env.FARM_ACCOUNT_ID || '';
  const invalidSet = getInvalidKnownFriendGidSet();
  const blacklist = new Set(getFriendBlacklist(accountId));
  return normalizeFriendGids(gids).filter(
    gid => !invalidSet.has(gid) && !blacklist.has(gid)
  );
}

/**
 * On first login, seed known friend GIDs from recent visitor records.
 * Empty/failed discovery may retry on an explicit refresh, at most once per five minutes.
 */
async function syncKnownFriendGidsFromRecentVisitorsOnce(retryEmpty = false) {
  if (hasInitializedFromVisitors && (!retryEmpty || getEffectiveKnownQqFriendGids().length > 0
    || Date.now() < nextEmptyVisitorRetryAt)) return getEffectiveKnownQqFriendGids();
  nextEmptyVisitorRetryAt = Date.now() + 5 * 60 * 1000;

  const accountId = process.env.FARM_ACCOUNT_ID || '';
  const existingGids = normalizeFriendGids(getKnownFriendGids());

  // If we already have known GIDs, skip visitor seeding
  if (existingGids.length > 0 && getEffectiveKnownQqFriendGids().length > 0) {
    hasInitializedFromVisitors = true;
    return getEffectiveKnownQqFriendGids();
  }

  try {
    log('好友', '首次登录，尝试从访客记录获取好友GID...', {
      module: 'friend',
      event: '首次获取好友GID',
    });

    const interactRecords = await getInteractRecords();
    const invalidSet = getInvalidKnownFriendGidSet(Date.now());
    const visitorGids = normalizeFriendGids(
      (Array.isArray(interactRecords) ? interactRecords : [])
        .map(r => r && r.visitorGid)
    ).filter(gid => !invalidSet.has(gid));

    hasInitializedFromVisitors = true;

    if (visitorGids.length === 0) {
      log('好友', '访客记录为空，无法获取好友GID', {
        module: 'friend',
        event: '首次获取好友GID',
        result: 'empty',
      });
      return getEffectiveKnownQqFriendGids();
    }

    const mergedGids = normalizeFriendGids([...existingGids, ...visitorGids]);
    if (mergedGids.length > 0) {
      applyConfigSnapshot({ knownFriendGids: mergedGids }, {
        persist: false,
        accountId,
      });

      const synced = postToMaster({
        type: 'known_friend_gids_sync',
        gids: mergedGids,
      });

      if (!synced) {
        applyConfigSnapshot({ knownFriendGids: mergedGids }, {
          persist: true,
          accountId,
        });
      }

      log('好友', `首次登录从访客获取 ${mergedGids.length} 个好友GID`, {
        module: 'friend',
        event: '首次获取好友GID',
        result: 'ok',
        count: mergedGids.length,
      });
    }

    return getEffectiveKnownQqFriendGids();
  } catch (err) {
    hasInitializedFromVisitors = true;
    logWarn('好友', `首次获取好友GID失败: ${err.message}`, {
      module: 'friend',
      event: '首次获取好友GID',
      result: 'error',
    });
    return getEffectiveKnownQqFriendGids();
  }
}

/**
 * Best-effort QQ friend GID bootstrap for login flows that do not provide
 * platform openids (notably NapCat QR login), using applications and visitors.
 */
async function bootstrapQqFriendGids() {
  if (CONFIG.platform !== 'qq') return { skipped: true, reason: 'not_qq' };
  if (hasBootstrappedQqFriendGids) return { skipped: true, reason: 'already_bootstrapped' };
  hasBootstrappedQqFriendGids = true;

  const discovered = [];
  const sourceCounts = { applications: 0, visitors: 0 };
  const errors = [];

  try {
    const reply = await getApplications();
    const applications = Array.isArray(reply && reply.applications) ? reply.applications : [];
    sourceCounts.applications = applications.length;
    discovered.push(...applications.map(application => toNum(application && application.gid)));
  } catch (err) {
    errors.push(`applications: ${err.message}`);
  }

  try {
    const records = await getInteractRecords();
    const visitorGids = normalizeFriendGids(
      (Array.isArray(records) ? records : []).map(record => record && record.visitorGid)
    );
    sourceCounts.visitors = visitorGids.length;
    discovered.push(...visitorGids);
    hasInitializedFromVisitors = true;
  } catch (err) {
    errors.push(`visitors: ${err.message}`);
  }

  const ownGid = toNum(getUserState().gid);
  const gids = normalizeFriendGids(discovered).filter(gid => gid !== ownGid);
  const before = getEffectiveKnownQqFriendGids();
  if (gids.length > 0) syncKnownFriendGidsFromFriends(gids.map(gid => ({ gid })));
  const after = getEffectiveKnownQqFriendGids();

  let verifiedCount = 0;
  if (after.length > 0) {
    try {
      const verified = await fetchQqFriendsByKnownGids();
      verifiedCount = verified.length;
      if (verified.qqSyncDiagnostics?.partial) errors.push('verify: 好友批量查询结果不完整');
      syncKnownFriendGidsFromFriends(verified);
    } catch (err) {
      errors.push(`verify: ${err.message}`);
    }
  }

  const addedCount = Math.max(0, after.length - before.length);
  log('好友', `QQ 好友GID引导同步完成：发现 ${gids.length} 个，新增 ${addedCount} 个`, {
    module: 'friend',
    event: 'QQ好友GID引导同步',
    result: errors.length > 0 ? 'partial' : 'ok',
    sourceCounts,
    discoveredCount: gids.length,
    addedCount,
    verifiedCount,
    errors,
  });

  return { skipped: false, sourceCounts, discoveredCount: gids.length, addedCount, verifiedCount, errors };
}

// ===== Friend management APIs =====

/** Remove a known friend GID and mark it as invalid. */
function removeKnownFriendGid(gid, friendName, reason = '') {
  const numericGid = toNum(gid);
  if (!numericGid) return false;

  const currentGids = normalizeFriendGids(getKnownFriendGids());
  const filteredGids = currentGids.filter(g => g !== numericGid);
  markKnownFriendGidInvalid(numericGid);

  if (filteredGids.length !== currentGids.length) {
    applyConfigSnapshot({ knownFriendGids: filteredGids }, { persist: false });
  }

  const synced = postToMaster({
    type: 'known_friend_gid_remove',
    gid: numericGid,
    friendName: friendName || `GID:${numericGid}`,
    reason: String(reason || ''),
  });

  if (!synced && filteredGids.length !== currentGids.length) {
    applyConfigSnapshot({ knownFriendGids: filteredGids }, { persist: true });
  }

  logWarn('好友', `检测到失效好友 GID，已自动移除: ${friendName || `GID:${numericGid}`}`, {
    module: 'friend',
    event: '检测失效好友GID',
    result: 'auto_removed',
    friendName: friendName || `GID:${numericGid}`,
    friendGid: numericGid,
    reason: String(reason || ''),
  });

  return true;
}

/** Check if the error indicates the user is banned from entering the farm. */
function isEnterFarmBannedError(err) {
  const msg = String((err && err.message) || err || '');
  if (!msg) return false;
  return msg.includes('1002003');
}

/** Extract the RPC error code from an error message. */
function parseRpcErrorCode(err) {
  const msg = String((err && err.message) || err || '');
  const match = msg.match(/code=(\d+)/i);
  return match ? Number.parseInt(match[1], 10) || 0 : 0;
}

/** Check if the error is a transient network error (retryable). */
function isTransientNetworkError(err) {
  const msg = String((err && err.message) || err || '');
  if (!msg) return false;
  return [
    '连接未打开',
    '请求超时',
    '请求已中断',
    '连接关闭',
    '连接已在加密途中关闭',
    'worker exited',
  ].some(keyword => msg.includes(keyword));
}

/** Check if the error is due to an invalid friend relationship. */
function isInvalidFriendAccessError(err) {
  const msg = String((err && err.message) || err || '');
  if (!msg || isEnterFarmBannedError(err) || isTransientNetworkError(err)) return false;

  const lower = msg.toLowerCase();
  const matched = ['无效', '不存在', '删除', '关系', 'not found', 'invalid', 'not friend', 'friend']
    .some(kw => lower.includes(kw.toLowerCase()));

  return matched && parseRpcErrorCode(err) > 0;
}

/** Add a friend to the blacklist via IPC to master process. */
function addFriendToBlacklist(gid, friendName, reason = '') {
  const numericGid = toNum(gid);
  if (!numericGid) return false;

  const accountId = process.env.FARM_ACCOUNT_ID || '';
  const blacklist = getFriendBlacklist(accountId);
  const list = Array.isArray(blacklist) ? blacklist : [];
  if (list.includes(numericGid)) return false;

  const synced = postToMaster({
    type: 'friend_blacklist_add',
    gid: numericGid,
    friendName: friendName || `GID:${numericGid}`,
    reason: String(reason || ''),
  });
  if (!synced) return false;

  logWarn('好友', `检测到封禁好友，已自动加入黑名单: ${friendName || `GID:${numericGid}`}`, {
    module: 'friend',
    event: '加黑名单',
    result: 'auto_blocked',
    friendName: friendName || `GID:${numericGid}`,
    friendGid: numericGid,
    reason: String(reason || ''),
  });
  return true;
}

/** Handle errors encountered while entering a friend's farm. */
function handleFriendEnterError(gid, friendName, error) {
  const numericGid = toNum(gid);
  const name = String(friendName || '').trim() || `GID:${numericGid}`;
  const errMsg = String((error && error.message) || error || '');

  if (isEnterFarmBannedError(error)) {
    addFriendToBlacklist(numericGid, name, errMsg);
    return { handled: true, kind: 'blacklist' };
  }

  if (isInvalidFriendAccessError(error)) {
    removeKnownFriendGid(numericGid, name, errMsg);
    return { handled: true, kind: 'invalid_removed' };
  }

  return { handled: false, kind: 'error' };
}

// ===== QQ friend APIs =====

/** Only expose a bounded error category: upstream messages can contain credentials and IDs. */
function safeQqSyncError(err) {
  if (isTransientNetworkError(err) || /network|timeout|socket|connection/i.test(String(err?.message || ''))) {
    return '网络请求失败，请稍后重试';
  }
  return '好友批量查询失败';
}

function storeMissingQqFriend(gid, previous, now) {
  if (!missingQqFriendGids.has(gid) && missingQqFriendGids.size >= QQ_MISSING_STATE_LIMIT) {
    missingQqFriendGids.delete(missingQqFriendGids.keys().next().value);
  }
  missingQqFriendGids.set(gid, { retryAt: previous ? null : now + QQ_MISSING_RETRY_MS, checking: false });
}

/** Fetch QQ friends by batch-requesting known GIDs via GetGameFriends. */
async function fetchQqFriendsByKnownGids(options = {}) {
  const checkpoint = options.checkpoint || (() => {});
  checkpoint();
  if (!types.GetGameFriendsRequest || !types.GetAllFriendsReply) {
    throw new Error('GetGameFriends 接口类型未加载');
  }

  const epoch = ensureQqSyncScope();
  if (options.force) missingQqFriendGids.clear();
  const now = Date.now();
  const known = normalizeFriendGids(getKnownFriendGids());
  const ownGid = toNum(getUserState().gid);
  const effective = getEffectiveKnownQqFriendGids().filter(gid => gid !== ownGid);
  const knownSet = new Set(known);
  for (const gid of missingQqFriendGids.keys()) {
    if (!knownSet.has(gid)) missingQqFriendGids.delete(gid);
  }
  const gids = effective.filter(gid => {
    const state = missingQqFriendGids.get(gid);
    return !state || (!state.checking && state.retryAt !== null && state.retryAt <= now);
  });
  const diagnostics = { known: known.length, eligible: gids.length, filtered: known.length - gids.length,
    attempted: 0, returned: 0, missing: 0, failedBatches: 0, pendingRetryCount: 0, pausedCount: 0,
    partial: false, batches: [] };
  const allFriends = [];
  const returnedRequestedGids = new Set();
  const finish = () => {
    const unique = dedupeFriendsByGid(allFriends);
    diagnostics.returned = returnedRequestedGids.size;
    diagnostics.pendingRetryCount = 0;
    diagnostics.pausedCount = 0;
    if (epoch === qqSyncEpoch) {
      const eligibleSet = new Set(effective);
      for (const [gid, state] of missingQqFriendGids) {
        if (!eligibleSet.has(gid)) continue;
        if (state.retryAt === null) diagnostics.pausedCount++;
        else diagnostics.pendingRetryCount++;
      }
      diagnostics.partial = diagnostics.missing > 0 || diagnostics.failedBatches > 0
        || diagnostics.pendingRetryCount > 0 || diagnostics.pausedCount > 0;
      lastQqSyncDiagnostics = diagnostics;
    }
    Object.defineProperty(unique, 'qqSyncDiagnostics', { value: diagnostics, enumerable: false });
    return unique;
  };
  if (gids.length === 0) {
    const result = finish();
    (diagnostics.partial ? logWarn : log)('好友', 'QQ 好友批量查询结束', {
      module: 'friend', event: '好友列表接口', result: diagnostics.partial ? 'partial' : 'empty', ...diagnostics,
    });
    if (options.strict && effective.length === 0) throw new Error('没有可查询的 QQ 好友 GID，请先在好友页同步或维护好友');
    return result;
  }
  for (let i = 0; i < gids.length; i += QQ_FRIEND_LIST_BATCH_SIZE) {
    checkpoint();
    const batch = gids.slice(i, i + QQ_FRIEND_LIST_BATCH_SIZE);
    const payload = types.GetGameFriendsRequest.encode(
      types.GetGameFriendsRequest.create({ gids: batch.map(g => toLong(g)), sync_flag: 1 })
    ).finish();

    const prior = new Map(batch.map(gid => [gid, missingQqFriendGids.get(gid)]));
    if (epoch === qqSyncEpoch) {
      for (const gid of batch) {
        const state = prior.get(gid);
        if (state) state.checking = true;
      }
    }
    const batchDiagnostic = { requested: batch.length, returned: 0, missing: 0, error: '' };
    diagnostics.attempted += batch.length;
    diagnostics.batches.push(batchDiagnostic);
    try {
      const { body } = await sendMsgAsync(
        'gamepb.friendpb.FriendService',
        'GetGameFriends',
        payload
      );
      checkpoint();
      ensureQqSyncScope();
      if (epoch !== qqSyncEpoch) throw Object.assign(new Error('好友查询连接已变化'), { code: 'SCENE_CANCELLED' });
      const reply = types.GetAllFriendsReply.decode(body);
      const rows = dedupeFriendsByGid(extractReplyFriends(reply));
      const returned = new Set(rows.map(friend => toNum(friend.gid)));
      allFriends.push(...rows);
      const matchedGids = batch.filter(gid => returned.has(gid));
      matchedGids.forEach(gid => returnedRequestedGids.add(gid));
      batchDiagnostic.returned = matchedGids.length;
      batchDiagnostic.missing = batch.length - matchedGids.length;
      diagnostics.missing += batchDiagnostic.missing;
      if (epoch === qqSyncEpoch) {
        for (const gid of batch) {
          if (returned.has(gid)) missingQqFriendGids.delete(gid);
          else storeMissingQqFriend(gid, prior.get(gid), Date.now());
        }
      }
    } catch (err) {
      batchDiagnostic.error = safeQqSyncError(err);
      diagnostics.failedBatches++;
      if (epoch === qqSyncEpoch) {
        for (const gid of batch) {
          const state = prior.get(gid);
          if (state) state.checking = false;
        }
      }
      finish();
      if (options.strict || err?.code === 'SCENE_CANCELLED' || err?.code === 'FRIEND_OPTIONS_TIMEOUT') throw err;
    }
    const batchPartial = batchDiagnostic.missing > 0 || !!batchDiagnostic.error;
    (batchPartial ? logWarn : log)('好友', 'QQ 好友批量查询', {
      module: 'friend', event: '好友列表接口', result: batchPartial ? 'partial' : 'ok',
      method: 'GetGameFriends', ...batchDiagnostic,
    });
    finish();

    if (i + QQ_FRIEND_LIST_BATCH_SIZE < gids.length) {
      await randomDelay(500, 1500);
      checkpoint();
    }
  }

  const result = finish();
  (diagnostics.partial ? logWarn : log)('好友', 'QQ 好友批量查询结束', {
    module: 'friend', event: '好友列表接口', result: diagnostics.partial ? 'partial' : 'ok',
    ...diagnostics,
  });
  return result;
}

/** Get QQ friends by known GIDs; WeChat uses its normal GetAll endpoint. */
async function getAllFriends(forceRefresh = false, options = {}) {
  const checkpoint = options.checkpoint || (() => {});
  checkpoint();
  const isQQ = CONFIG.platform === 'qq';

  if (isQQ) {
    // Lightweight selectors query only roster data, without visitor discovery/avatar enrichment.
    if (!options.skipVisitorSeed) await syncKnownFriendGidsFromRecentVisitorsOnce(forceRefresh);
    checkpoint();

    const knownFriends = await fetchQqFriendsByKnownGids({ ...options, force: forceRefresh || options.force }).catch((err) => {
      if (options.strict || err?.code === 'SCENE_CANCELLED' || err?.code === 'FRIEND_OPTIONS_TIMEOUT') throw err;
      logWarn('好友', `GetGameFriends 失败: ${safeQqSyncError(err)}`, {
        module: 'friend', event: '好友列表接口', result: 'error', method: 'GetGameFriends',
      });
      return [];
    });
    checkpoint();

    if (knownFriends.length > 0) {
      syncKnownFriendGidsFromFriends(knownFriends);
    } else if (getEffectiveKnownQqFriendGids().length === 0) {
      logWarn('好友',
        'QQ 好友列表为空；若近期接口已切到 GetGameFriends，请先在好友页维护已知好友 GID 列表',
        { module: 'friend', event: '好友列表接口', result: 'empty' }
      );
    }
    return { ...buildFriendReply(knownFriends), qqSyncDiagnostics: knownFriends.qqSyncDiagnostics || getLastQqSyncDiagnostics() };
  }

  // WeChat platform: direct GetAll
  const payload = types.GetAllFriendsRequest.encode(
    types.GetAllFriendsRequest.create({ sync_flag: 1 })
  ).finish();
  const { body } = await sendMsgAsync(
    'gamepb.friendpb.FriendService',
    'GetAll',
    payload
  );
  checkpoint();
  return types.GetAllFriendsReply.decode(body);
}

/** Get pending friend applications. */
async function getApplications() {
  const payload = types.GetApplicationsRequest.encode(
    types.GetApplicationsRequest.create({})
  ).finish();
  const { body } = await sendMsgAsync(
    'gamepb.friendpb.FriendService',
    'GetApplications',
    payload
  );
  return types.GetApplicationsReply.decode(body);
}

/** Accept friend requests by GID list. */
async function acceptFriends(gids) {
  const payload = types.AcceptFriendsRequest.encode(
    types.AcceptFriendsRequest.create({
      friend_gids: gids.map(g => toLong(g)),
    })
  ).finish();
  const { body } = await sendMsgAsync(
    'gamepb.friendpb.FriendService',
    'AcceptFriends',
    payload
  );
  return types.AcceptFriendsReply.decode(body);
}

/** Delete a friend by GID. */
async function delFriend(gid) {
  const numericGid = toNum(gid);
  if (!numericGid) throw new Error('无效的好友 GID');

  const payload = types.DelFriendRequest.encode(
    types.DelFriendRequest.create({ friend_gid: toLong(numericGid) })
  ).finish();
  const { body } = await sendMsgAsync(
    'gamepb.friendpb.FriendService',
    'DelFriend',
    payload
  );
  const reply = types.DelFriendReply.decode(body);

  // Remove from local cache
  const accountId = process.env.FARM_ACCOUNT_ID || '';
  if (accountId) {
    removeFriendFromCache(accountId, numericGid);
  }

  log('好友', `已删除好友 GID: ${numericGid}`, {
    module: 'friend',
    event: '删除好友',
    result: 'ok',
    friendGid: numericGid,
  });
  return reply;
}

/** Enter a friend's farm. Visit reason = 2 (general visit). */
async function enterFriendFarm(gid) {
  const visitToken = await acquireFriendVisitSession(gid);
  const visitKey = toNum(gid);
  const tokens = visitTokensByGid.get(visitKey) || [];
  tokens.push(visitToken);
  visitTokensByGid.set(visitKey, tokens);
  try {
    const payload = types.VisitEnterRequest.encode(
      types.VisitEnterRequest.create({ host_gid: toLong(gid), reason: 2 })
    ).finish();
    const { body } = await sendMsgAsync('gamepb.visitpb.VisitService', 'Enter', payload);
    const reply = types.VisitEnterReply.decode(body);

    // Extract dog info (try both parsed field and raw bytes)
    const dogInfo = parseBriefDogInfoBytes(reply.brief_dog_info) ||
                    extractVisitEnterBriefDogInfo(body);
    if (dogInfo) {
      reply.__briefDogInfo = dogInfo;
    }
    const accountId = process.env.FARM_ACCOUNT_ID || '';
    updateFriendDogInfoCache(accountId, gid, {
      dogId: toNum(dogInfo && dogInfo.dogId),
      dogName: getDogName(dogInfo && dogInfo.dogId),
    });
    networkEvents.emit('friendLandsObserved', {
      gid: toNum(gid),
      name: reply.basic && reply.basic.name || '',
      lands: reply.lands || [],
      source: 'visit_enter',
    });

    return reply;
  } catch (error) {
    const pending = (visitTokensByGid.get(visitKey) || []).filter(token => token !== visitToken);
    if (pending.length > 0) visitTokensByGid.set(visitKey, pending);
    else visitTokensByGid.delete(visitKey);
    releaseFriendVisitSession(visitToken);
    throw error;
  }
}

/** Leave a friend's farm. */
async function leaveFriendFarm(gid) {
  try {
    const payload = types.VisitLeaveRequest.encode(
      types.VisitLeaveRequest.create({ host_gid: toLong(gid) })
    ).finish();
    await sendMsgAsync('gamepb.visitpb.VisitService', 'Leave', payload);
  } catch (_) {
    // Ignore leave errors
  } finally {
    const visitKey = toNum(gid);
    const pending = visitTokensByGid.get(visitKey) || [];
    const token = pending.shift();
    if (pending.length > 0) visitTokensByGid.set(visitKey, pending);
    else visitTokensByGid.delete(visitKey);
    releaseFriendVisitSession(token);
  }
}

/** Check whether we can perform a remote operation on a friend's farm. */
async function checkCanOperateRemote(gid, operationId) {
  if (!types.CheckCanOperateRequest || !types.CheckCanOperateReply) {
    return { canOperate: true, canStealNum: 0 };
  }

  try {
    const payload = types.CheckCanOperateRequest.encode(
      types.CheckCanOperateRequest.create({
        host_gid: toLong(gid),
        operation_id: toLong(operationId),
      })
    ).finish();
    const { body } = await sendMsgAsync(
      'gamepb.plantpb.PlantService',
      'CheckCanOperate',
      payload
    );
    const reply = types.CheckCanOperateReply.decode(body);
    return {
      canOperate: !!reply.can_operate,
      canStealNum: toNum(reply.can_steal_num),
    };
  } catch (_) {
    return { canOperate: true, canStealNum: 0 };
  }
}

// ===== Quiet hours =====

/** Parse a "HH:MM" time string to total minutes. Returns null if invalid. */
function parseTimeToMinutes(timeStr) {
  const match = String(timeStr || '').match(/^(\d{1,2}):(\d{1,2})$/);
  if (!match) return null;
  const h = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/** Check if the current time falls within the friend quiet hours. */
function inFriendQuietHours(now = new Date()) {
  const { getFriendQuietHours } = require('../models/store');
  const quietHours = getFriendQuietHours();
  if (!quietHours || !quietHours.enabled) return false;

  const startMin = parseTimeToMinutes(quietHours.start);
  const endMin = parseTimeToMinutes(quietHours.end);
  if (startMin === null || endMin === null) return false;

  const currentMin = now.getHours() * 60 + now.getMinutes();

  if (startMin === endMin) return true; // All-day quiet
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Crosses midnight (e.g. 23:00 - 03:00)
  return currentMin >= startMin || currentMin < endMin;
}

/** Clear all cooldown marks for invalid friend GIDs. */
function clearAllInvalidKnownFriendGidCooldown() {
  invalidKnownFriendGidCooldownUntil.clear();
}

// ===== Explicit open_id import =====

/** Resolve caller-supplied open_ids; never used as an empty-list discovery probe. */
async function syncFriendsFromOpenIds(openIds, options = {}) {
  const Req = types.SyncAllRequest || types.SyncAllFriendsRequest;
  const Rep = types.SyncAllReply || types.SyncAllFriendsReply;
  if (!Req || !Rep) throw new Error('SyncAll 接口类型未加载');

  const seen = new Set();
  const ids = [];
  for (const raw of Array.isArray(openIds) ? openIds : []) {
    const value = String(raw || '').trim();
    if (!/^[0-9a-fA-F]{8,64}$/.test(value)) continue;
    const key = value.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(key);
  }
  if (ids.length === 0) {
    throw new Error('没有可用的 open_id（应为 32 位十六进制字符串）');
  }

  const batchSize = Math.max(1, Math.min(200, toNum(options.batchSize) || 100));
  const friends = new Map();
  const errors = [];
  let batches = 0;
  let failed = 0;

  for (let cursor = 0; cursor < ids.length; cursor += batchSize) {
    const slice = ids.slice(cursor, cursor + batchSize);
    batches += 1;
    try {
      const payload = Req.encode(Req.create({ open_ids: slice, sync_flag: 1 })).finish();
      const { body } = await sendMsgAsync('gamepb.friendpb.FriendService', 'SyncAll', payload);
      const reply = Rep.decode(body);
      for (const friend of extractReplyFriends(reply)) {
        const gid = toNum(friend.gid);
        if (!gid) continue;
        friends.set(gid, {
          gid,
          openId: friend.open_id || friend.openId || '',
          name: friend.name || '',
          avatarUrl: friend.avatar_url || friend.avatarUrl || '',
          level: toNum(friend.level) || 0,
        });
      }
      // 服务端有时会顺带下发推荐好友（带 gid + open_id），一并吃进来
      for (const rec of (Array.isArray(reply.recommended_friends) ? reply.recommended_friends : [])) {
        const recGid = toNum(rec && rec.gid);
        const recOpenId = String((rec && rec.open_id) || '').trim().toUpperCase();
        if (!recGid || !/^[0-9A-F]{8,64}$/.test(recOpenId) || friends.has(recGid)) continue;
        friends.set(recGid, {
          gid: recGid,
          openId: recOpenId,
          name: rec.name || '',
          avatarUrl: rec.avatar_url || '',
          level: toNum(rec.level) || 0,
          recommended: true,
        });
      }
    } catch (err) {
      failed += slice.length;
      errors.push(`第 ${batches} 批失败：${(err && err.message) || err}`);
    }
  }

  const list = [...friends.values()].sort((a, b) => a.gid - b.gid);
  if (options.remember !== false && list.length > 0) {
    try {
      syncKnownFriendGidsFromFriends(list);
    } catch (err) {
      errors.push(`写入已知 GID 失败：${(err && err.message) || err}`);
    }
  }

  return {
    requested: ids.length,
    failed,
    remembered: !errors.some(error => error.startsWith('写入已知 GID 失败')),
    batches,
    recommended: list.filter(friend => friend.recommended === true).length,
    actualFriendCount: list.filter(friend => friend.recommended !== true).length,
    recommendedCount: list.filter(friend => friend.recommended === true).length,
    returned: list.length,
    matched: list,
    errors,
  };
}

/**
 * 扫码登录后把「农场好友的 open_id」自己捞出来，再反过来补好友列表。
 *
 * NapCat 只能给 QQ 号，给不了 open_id；但游戏自己的 `CareerInfoGet` 用 GID
 * 就能换回 open_id（`CareerInfoGetReply.open_id`），而 `SyncAll` 只要拿到
 * open_id 就会把对应的农场好友整条吐回来。两步一接，就等于「扫码后自动拿到
 * 农场好友 openid 并导入好友列表」。
 */
async function harvestFriendOpenIds(options = {}) {
  if (CONFIG.platform !== 'qq' && options.force !== true) {
    return { skipped: true, reason: 'not_qq' };
  }

  const ownGid = toNum(getUserState().gid);
  const maxGids = Math.max(1, Math.min(500, toNum(options.maxGids) || 500));
  const concurrency = Math.max(1, Math.min(6, toNum(options.concurrency) || 4));
  const maxRounds = Math.max(1, Math.min(10, toNum(options.maxRounds) || 6));
  const errors = [];

  const sourceGids = Array.isArray(options.gids) && options.gids.length > 0
    ? normalizeFriendGids(options.gids)
    : normalizeFriendGids(getEffectiveKnownQqFriendGids());
  const gids = sourceGids.filter(gid => gid !== ownGid).slice(0, maxGids);

  const discovered = new Map(); // openId -> { gid, name }
  const queue = [...gids];
  let scanned = 0;

  async function scanWorker() {
    for (;;) {
      const gid = queue.shift();
      if (!gid) return;
      try {
        const info = await getCareerInfo(gid);
        scanned += 1;
        const openId = String(info.openId || '').trim().toUpperCase();
        if (/^[0-9A-F]{8,64}$/.test(openId)) {
          discovered.set(openId, { gid, name: info.name || '' });
        }
      } catch (err) {
        errors.push(`GID ${gid} 取 open_id 失败：${(err && err.message) || err}`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, () => scanWorker())
  );

  const knownGidsBefore = getEffectiveKnownQqFriendGids().length;
  let round = 0;
  let returnedFriends = 0;
  let recommendedFriends = 0;
  const seenOpenIds = new Set(discovered.keys());

  while (round < maxRounds && seenOpenIds.size > 0) {
    round += 1;
    let result;
    try {
      result = await syncFriendsFromOpenIds([...seenOpenIds], {
        batchSize: 100,
        remember: options.remember !== false,
      });
    } catch (err) {
      errors.push(`第 ${round} 轮 SyncAll 失败：${(err && err.message) || err}`);
      break;
    }
    returnedFriends += result.returned;
    recommendedFriends += toNum(result.recommended) || 0;
    let grown = 0;
    for (const friend of result.matched) {
      const openId = String(friend.openId || '').trim().toUpperCase();
      if (!openId || seenOpenIds.has(openId)) continue;
      seenOpenIds.add(openId);
      discovered.set(openId, { gid: toNum(friend.gid), name: friend.name || '' });
      grown += 1;
    }
    if (errors.length > 0) break;
    if (grown === 0) break;
  }

  const knownGidsAfter = getEffectiveKnownQqFriendGids().length;

  return {
    skipped: false,
    scannedGids: scanned,
    totalGids: gids.length,
    openIds: discovered.size,
    rounds: round,
    returnedFriends,
    recommendedFriends,
    knownGidsBefore,
    knownGidsAfter,
    errors,
  };
}

module.exports = {
  getLastQqSyncDiagnostics,
  getFriendApiDiagnostics: () => ({
    invalidKnownFriendCooldowns: invalidKnownFriendGidCooldownUntil.size,
    visitTokens: visitTokensByGid.size,
  }),
  DOG_NAMES,
  getDogName,
  postToMaster,
  normalizeFriendGids,
  extractReplyFriends,
  dedupeFriendsByGid,
  buildFriendReply,
  syncKnownFriendGidsFromFriends,
  getEffectiveKnownQqFriendGids,
  isEnterFarmBannedError,
  parseRpcErrorCode,
  isTransientNetworkError,
  isInvalidFriendAccessError,
  addFriendToBlacklist,
  handleFriendEnterError,
  removeKnownFriendGid,
  parseTimeToMinutes,
  inFriendQuietHours,
  getAllFriends,
  syncFriendsFromOpenIds,
  harvestFriendOpenIds,
  bootstrapQqFriendGids,
  getApplications,
  acceptFriends,
  delFriend,
  enterFriendFarm,
  leaveFriendFarm,
  checkCanOperateRemote,
  parseBriefDogInfoBytes,
  extractVisitEnterBriefDogInfo,
  clearAllInvalidKnownFriendGidCooldown,
};
