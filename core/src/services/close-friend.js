// Manual CloseFriendService adapter. Verified protocol source:
// muyuewang/qq-farm-bot-404@ec3f48136faba62659f7ddb8733ad2cba3c238c7.
// The worker owns the account mutex and farm scene. Do not acquire either here.
const Long = require('long');
const OPTIONS = require('../gameConfig/CloseFriendOptions.json');

const SERVICE = 'gamepb.closefriendpb.CloseFriendService';
const CACHE_TTL_MS = 30000;
const MAX_ACCOUNT_SCOPES = 16;
const MAX_CACHE_VARIANTS = 4;
const MAX_ROWS = 200;
const MAX_WEEKLY_TARGETS = 16;
const DEFAULT_WEEKLY_ITEM_ID = '6011';
const WEEKLY_INTIMACY_LIMIT = 500;
const INT64_MAX = 9223372036854775807n;
const INT64_MIN = -9223372036854775808n;
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const SAFE_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const RELATION_NAMES = Object.fromEntries(OPTIONS.relations.map(row => [row.type, row.name]));
const CAPABILITIES = Object.freeze({
    apply: true, accept: true, reject: true, dissolve: true, remark: true,
    'claim-reward': true, 'interactions-viewed': true, 'applications-viewed': true,
    cancel: false,
});
const CLOSE_FRIEND_PROTO_TYPES = [
    'GetCloseFriendsRequest', 'GetCloseFriendsReply',
    'GetCloseFriendApplicationsRequest', 'GetCloseFriendApplicationsReply',
    'GetCloseFriendCandidatesRequest', 'GetCloseFriendCandidatesReply',
    'GetCloseFriendInteractionsRequest', 'GetCloseFriendInteractionsReply',
    'CheckIntimacyWeeklyLimitRequest', 'CheckIntimacyWeeklyLimitReply',
    'ApplyCloseFriendRequest', 'ApplyCloseFriendReply',
    'AcceptCloseFriendRequest', 'AcceptCloseFriendReply',
    'RejectCloseFriendRequest', 'RejectCloseFriendReply',
    'DissolveCloseFriendRequest', 'DissolveCloseFriendReply',
    'SetCloseFriendRemarkRequest', 'SetCloseFriendRemarkReply',
    'ClaimCloseFriendRewardRequest', 'ClaimCloseFriendRewardReply',
    'MarkCloseFriendInteractionsViewedRequest', 'MarkCloseFriendInteractionsViewedReply',
    'MarkCloseFriendApplicationsViewedRequest', 'MarkCloseFriendApplicationsViewedReply',
    'CloseFriendIntimacyChangeNotify',
];

function problem(code, message, extra = {}) {
    return Object.assign(new Error(message), { code, outcomeUnknown: false, ...extra });
}

function int64Text(value, label = '整数') {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
        throw problem('INVALID_ARGUMENT', `${label}超过安全整数范围，请使用十进制字符串`);
    }
    const text = typeof value === 'bigint' ? value.toString() : String(value ?? '').trim();
    if (!/^-?\d+$/.test(text)) throw problem('INVALID_ARGUMENT', `${label}必须是十进制整数`);
    const parsed = BigInt(text);
    if (parsed < INT64_MIN || parsed > INT64_MAX) throw problem('INVALID_ARGUMENT', `${label}超出 int64 范围`);
    return parsed.toString();
}

function gidText(value) {
    const text = int64Text(value, 'GID');
    if (BigInt(text) <= 0n) throw problem('INVALID_ARGUMENT', '密友操作需要有效的 GID');
    return text;
}

// JSON numbers are only used when lossless. Every identifier remains a string.
function quantity(value) {
    const text = int64Text(value ?? 0);
    const parsed = BigInt(text);
    return parsed >= SAFE_MIN && parsed <= SAFE_MAX ? Number(text) : text;
}
function id(value) { return int64Text(value ?? 0); }
function positiveInteger(value, label, fallback) {
    const candidate = value == null ? fallback : value;
    const text = int64Text(candidate, label);
    if (BigInt(text) <= 0n) throw problem('INVALID_ARGUMENT', `${label}必须大于零`);
    return text;
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function list(value) { return Array.isArray(value) ? value : []; }
function messageOf(error) {
    return String(error?.errorMessage || error?.message || '请求失败')
        .replace(/((?:access[_-]?token|refresh[_-]?token|login[_-]?buffer|token)\s*[=:]\s*)[^,\s;]+/gi, '$1[REDACTED]')
        .slice(0, 300);
}
function codeOf(error) { return String(error?.code ?? 'CLOSE_FRIEND_READ_FAILED').slice(0, 80); }
function responseBody(raw) {
    const errorCode = String(raw?.meta?.error_code ?? 0);
    if (!/^-?\d+$/.test(errorCode)) throw new Error('密友回包错误码无效');
    if (BigInt(errorCode) !== 0n) {
        throw problem('CLOSE_FRIEND_REJECTED', messageOf({ message: raw.meta.error_message || `游戏服务端拒绝请求（${errorCode}）` }), { serverCode: errorCode });
    }
    const body = raw instanceof Uint8Array ? raw : raw?.body;
    if (!(body instanceof Uint8Array)) throw new Error('密友回包正文无效');
    return body;
}
function getCloseFriendOptions() {
    return {
        relations: OPTIONS.relations.map(row => ({ ...row })),
        remarks: OPTIONS.remarks.map(row => ({ ...row, relationName: RELATION_NAMES[row.relationType] || '', options: [...row.options] })),
        levels: OPTIONS.levels.map(row => ({ ...row })),
        dissolveCost: { known: false, amount: null, currencyId: null, warning: '解除规则及费用由游戏服务端判定' },
    };
}
function avatarFrames(value) {
    return list(value).slice(0, 32).map(row => ({
        frameId: quantity(row.frame_id), status: quantity(row.status),
        equipped: quantity(row.equipped), expireTime: quantity(row.expire_time),
    }));
}
function relation(raw) {
    const relationType = quantity(raw.relation_type);
    const relationLevel = quantity(raw.relation_level);
    return {
        relationType, relationTypeName: RELATION_NAMES[relationType] || '',
        // Captures omit f10 after the same established relation remains level 1.
        relationLevel: BigInt(relationLevel) > 0n ? relationLevel : (BigInt(relationType) > 0n ? 1 : 0),
        intimacy: quantity(raw.intimacy),
    };
}
function mapFriend(raw) {
    const stats = raw.stats || {};
    return {
        gid: id(raw.gid), name: String(raw.name || ''), avatarUrl: String(raw.avatar_url || ''),
        level: quantity(raw.level), ...relation(raw), intimacyNext: quantity(raw.intimacy_next),
        remark: String(raw.remark || ''),
        stats: { days: quantity(stats.days), stolenCrops: quantity(stats.stolen_crops), farmTended: quantity(stats.farm_tended), itemInteractions: quantity(stats.item_interactions) },
        avatarFrames: avatarFrames(raw.equip_avatar_frames),
    };
}
function mapApplication(raw) {
    const relationType = quantity(raw.relation_type);
    return {
        gid: id(raw.gid), name: String(raw.name || ''), avatarUrl: String(raw.avatar_url || ''),
        level: quantity(raw.level), relationType, relationTypeName: RELATION_NAMES[relationType] || '',
        status: quantity(raw.status), unread: BigInt(quantity(raw.unread)) > 0n,
        createdAt: quantity(raw.created_at), avatarFrames: avatarFrames(raw.equip_avatar_frames),
    };
}
function mapCandidate(raw) {
    return {
        gid: id(raw.gid), name: String(raw.name || ''), avatarUrl: String(raw.avatar_url || ''),
        level: quantity(raw.level), intimacy: quantity(raw.intimacy), avatarFrames: avatarFrames(raw.equip_avatar_frames),
    };
}
function mapInteraction(raw) {
    const friend = raw.friend || {};
    const eventType = quantity(raw.event_type);
    return {
        gid: id(friend.gid), name: String(friend.name || ''), avatarUrl: String(friend.avatar_url || ''),
        level: quantity(friend.level), ...relation(friend.relation || {}), eventType,
        eventLabel: eventType === 1 ? '亲密度等级提升' : '', createdAt: quantity(raw.created_at),
        avatarFrames: avatarFrames(friend.equip_avatar_frames),
    };
}
function mappedRows(raw, mapper, name) {
    const rows = list(raw);
    return { count: Math.min(rows.length, MAX_ROWS), [name]: rows.slice(0, MAX_ROWS).map(mapper), truncated: rows.length > MAX_ROWS };
}

function createCloseFriendService({ send, types, getAccountId = () => '', getUserGid = () => '', now = Date.now, waitForReady = async () => {} } = {}) {
    if (typeof send !== 'function') throw new TypeError('CloseFriendService requires a send function');
    const scopes = new Map();
    function scopeKey(input = {}) {
        const accountId = String(input.accountId ?? getAccountId() ?? '').trim();
        const userGid = String(getUserGid() ?? '').trim();
        if (!accountId && !userGid) throw problem('CLOSE_FRIEND_ACCOUNT_REQUIRED', '密友请求缺少当前账号上下文');
        return JSON.stringify([accountId, userGid]);
    }
    function stateFor(key) {
        let state = scopes.get(key);
        if (state) {
            scopes.delete(key);
            scopes.set(key, state);
            return state;
        }
        while (scopes.size >= MAX_ACCOUNT_SCOPES) {
            const idle = [...scopes].find(([, value]) => value.inFlight.size === 0 && value.writes === 0);
            if (!idle) throw problem('CLOSE_FRIEND_BUSY', '密友查询繁忙，请稍后刷新');
            scopes.delete(idle[0]);
        }
        state = { version: 0, cache: new Map(), inFlight: new Map(), writes: 0 };
        scopes.set(key, state);
        return state;
    }
    function invalidateState(state) { state.version++; state.cache.clear(); }
    function resetCloseFriendCache(accountId) {
        for (const [key, state] of scopes) {
            if (accountId == null || JSON.parse(key)[0] === String(accountId)) invalidateState(state);
        }
    }
    function type(name) {
        const found = types?.[name];
        if (!found) throw problem('CLOSE_FRIEND_PROTO_NOT_READY', `密友协议类型未加载：${name}`);
        return found;
    }
    async function prepare(requestType, replyType, payload) {
        try {
            await waitForReady();
            const req = type(requestType), reply = type(replyType);
            return { body: Buffer.from(req.encode(req.create(payload)).finish()), reply };
        } catch (error) {
            throw problem(error?.code || 'CLOSE_FRIEND_PREPARE_FAILED', messageOf(error));
        }
    }
    async function request(method, requestType, replyType, payload = {}) {
        const prepared = await prepare(requestType, replyType, payload);
        const raw = await send(SERVICE, method, prepared.body);
        return prepared.reply.decode(responseBody(raw));
    }
    async function settle(section, task, partialErrors, gid) {
        try { return await task(); } catch (error) {
            partialErrors.push({ section, ...(gid ? { gid } : {}), code: codeOf(error), message: messageOf(error) });
            return null;
        }
    }
    async function readOverview(itemId) {
        const partialErrors = [];
        // Empty first-page reads match the captured plaintext. Never auto-mark viewed.
        const [friends, applications, candidates, interactions] = await Promise.all([
            settle('friends', async () => {
                const raw = await request('GetCloseFriends', 'GetCloseFriendsRequest', 'GetCloseFriendsReply');
                return { ...mappedRows(raw.friends, mapFriend, 'friends'), page: quantity(raw.page), total: quantity(raw.total) };
            }, partialErrors),
            settle('applications', async () => {
                const raw = await request('GetCloseFriendApplications', 'GetCloseFriendApplicationsRequest', 'GetCloseFriendApplicationsReply');
                const mapped = mappedRows(raw.applications, mapApplication, 'applications');
                return { ...mapped, unreadCount: mapped.applications.filter(row => row.unread).length, page: quantity(raw.page), total: quantity(raw.total) };
            }, partialErrors),
            settle('candidates', async () => {
                const raw = await request('GetCloseFriendCandidates', 'GetCloseFriendCandidatesRequest', 'GetCloseFriendCandidatesReply');
                return mappedRows(raw.candidates, mapCandidate, 'candidates');
            }, partialErrors),
            settle('interactions', async () => {
                const raw = await request('GetCloseFriendInteractions', 'GetCloseFriendInteractionsRequest', 'GetCloseFriendInteractionsReply');
                return { ...mappedRows(raw.interactions, mapInteraction, 'interactions'), page: quantity(raw.page), unread: quantity(raw.unread) };
            }, partialErrors),
        ]);
        const targets = (friends?.friends || []).filter(row => BigInt(row.gid) > 0n).slice(0, MAX_WEEKLY_TARGETS);
        const weeklies = [];
        // Bound gateway concurrency. Each query is target+item-specific, not a global quota.
        for (const friend of targets) {
            const weekly = await settle('weekly', async () => {
                const raw = await request('CheckIntimacyWeeklyLimit', 'CheckIntimacyWeeklyLimitRequest', 'CheckIntimacyWeeklyLimitReply', {
                    gid: Long.fromString(gidText(friend.gid), false), item_id: Long.fromString(itemId, false),
                });
                const hasLimit = BigInt(quantity(raw.limit)) > 0n;
                const limit = hasLimit ? quantity(raw.limit) : WEEKLY_INTIMACY_LIMIT;
                const remaining = quantity(raw.remaining);
                const difference = BigInt(limit) - BigInt(remaining);
                return { gid: friend.gid, itemId, uid: id(raw.uid), remaining, limit,
                    limitSource: hasLimit ? 'server' : 'client-display', gained: quantity(difference > 0n ? difference : 0n),
                    periodStart: quantity(raw.period_start), periodEnd: quantity(raw.period_end), flag: quantity(raw.flag) };
            }, partialErrors, friend.gid);
            if (weekly) weeklies.push(weekly);
        }
        const errorFor = section => partialErrors.find(row => row.section === section)?.message || null;
        const weeklyErrors = partialErrors.filter(row => row.section === 'weekly').map(row => ({ gid: row.gid, error: row.message, code: row.code }));
        return { options: getCloseFriendOptions(), capabilities: { ...CAPABILITIES },
            weeklyLimit: WEEKLY_INTIMACY_LIMIT, weekly: weeklies[0] || null,
            weeklyGid: weeklies[0]?.gid || '', weeklies, weeklyErrors, weeklyError: errorFor('weekly'),
            weeklyTargetsTruncated: (friends?.friends.length || 0) > MAX_WEEKLY_TARGETS,
            friends, applications, candidates, interactions,
            friendsError: errorFor('friends'), applicationsError: errorFor('applications'),
            candidatesError: errorFor('candidates'), interactionsError: errorFor('interactions'),
            partialErrors, partial: partialErrors.length > 0, fetchedAt: now(), cached: false };
    }
    async function getCloseFriends(options = {}) {
        const itemId = positiveInteger(options.weeklyItemId, '互动道具 ID', DEFAULT_WEEKLY_ITEM_ID);
        const key = scopeKey(options), state = stateFor(key), variant = itemId;
        const entry = state.cache.get(variant);
        if (!options.force && !options.refresh && entry && now() - entry.at < CACHE_TTL_MS) return { ...clone(entry.value), cached: true };
        const existing = state.inFlight.get(variant);
        if (existing?.version === state.version) return clone(await existing.promise);
        if (state.inFlight.size >= MAX_CACHE_VARIANTS) throw problem('CLOSE_FRIEND_BUSY', '密友查询过多，请稍后刷新');
        const version = state.version;
        const token = { version, promise: null };
        token.promise = readOverview(itemId).then(value => {
            if (state.version === version && state.writes === 0) {
                state.cache.delete(variant);
                state.cache.set(variant, { at: now(), value });
                while (state.cache.size > MAX_CACHE_VARIANTS) state.cache.delete(state.cache.keys().next().value);
            }
            return value;
        });
        state.inFlight.set(variant, token);
        try { return clone(await token.promise); } finally {
            if (state.inFlight.get(variant) === token) state.inFlight.delete(variant);
        }
    }
    function mutationSpec(action, input) {
        if (action === 'cancel') throw problem('CLOSE_FRIEND_UNSUPPORTED_ACTION', '取消密友申请协议尚未核实，暂不支持');
        if (!Object.hasOwn(CAPABILITIES, action) || !CAPABILITIES[action]) throw problem('CLOSE_FRIEND_UNSUPPORTED_ACTION', '不支持的密友操作');
        if (action === 'interactions-viewed') {
            const page = positiveInteger(input.page, '页码', 1);
            return { method: 'MarkCloseFriendInteractionsViewed', requestType: 'MarkCloseFriendInteractionsViewedRequest', replyType: 'MarkCloseFriendInteractionsViewedReply', payload: { page: Long.fromString(page, false) }, result: { page: quantity(page) } };
        }
        if (action === 'applications-viewed') {
            if (!Array.isArray(input.gids) || input.gids.length < 1 || input.gids.length > MAX_ROWS) throw problem('INVALID_ARGUMENT', '需要 1 至 200 个申请 GID');
            const gids = [...new Set(input.gids.map(gidText))];
            return { method: 'MarkCloseFriendApplicationsViewed', requestType: 'MarkCloseFriendApplicationsViewedRequest', replyType: 'MarkCloseFriendApplicationsViewedReply', payload: { gids: gids.map(gid => Long.fromString(gid, false)) }, result: { gids } };
        }
        const gid = gidText(input.gid), payload = { gid: Long.fromString(gid, false) }, result = { gid };
        const methods = { apply: 'ApplyCloseFriend', accept: 'AcceptCloseFriend', reject: 'RejectCloseFriend', dissolve: 'DissolveCloseFriend', remark: 'SetCloseFriendRemark', 'claim-reward': 'ClaimCloseFriendReward' };
        if (action === 'apply') {
            const relationType = Number(input.relationType);
            if (!Number.isInteger(relationType) || !OPTIONS.relations.some(row => row.type === relationType)) throw problem('INVALID_ARGUMENT', '请选择已核实的关系类型 1 至 4');
            payload.relation_type = relationType;
            result.relationType = relationType;
        }
        if (action === 'remark') {
            if (typeof input.remark !== 'string' || [...input.remark].length > 32) throw problem('INVALID_ARGUMENT', '称谓必须是不超过 32 字的字符串');
            payload.remark = input.remark;
            result.remark = input.remark;
        }
        if (action === 'claim-reward') {
            if (input.eventType != null && String(input.eventType) !== '1') throw problem('INVALID_ARGUMENT', '目前仅核实亲密度升级奖励（eventType=1）');
            payload.page_index = Long.ZERO;
            payload.event_type = Long.ONE;
            result.eventType = 1;
        }
        const method = methods[action];
        return { method, requestType: `${method}Request`, replyType: `${method}Reply`, payload, result };
    }
    async function operateCloseFriend(action, input = {}) {
        const spec = mutationSpec(action, input);
        const prepared = await prepare(spec.requestType, spec.replyType, spec.payload);
        const key = scopeKey(input), state = stateFor(key);
        invalidateState(state);
        state.writes++;
        try {
            // Exactly one attempt. Timeout/close/decode failure cannot prove a write failed.
            const raw = await send(SERVICE, spec.method, prepared.body);
            const reply = prepared.reply.decode(responseBody(raw));
            if (action === 'dissolve' && reply.result && reply.result.code !== 1) throw new Error('解除关系回包结果未能确认');
            return { ok: true, action, ...spec.result, confirmed: true, refreshRequired: true };
        } catch (error) {
            // Preserve explicit gateway refusals and IPC's before-send false flag.
            // Other transport/decode errors cannot establish whether a write ran.
            if (error?.code === 'CLOSE_FRIEND_REJECTED') throw error;
            const prefix = `${SERVICE}.${spec.method} 错误: code=`;
            const serverCode = String(error?.message || '').startsWith(prefix)
                ? String(error.message).slice(prefix.length).match(/^-?\d+(?=\s|$)/)?.[0]
                : null;
            const typedRejection = error?.name === 'GatewayError'
                || (error?.serviceName === SERVICE && error?.methodName === spec.method)
                || (error?.outcomeUnknown === false && typeof error?.errorMessage === 'string');
            const typedCode = typedRejection && /^-?\d+$/.test(String(error.code)) ? String(error.code) : null;
            const rejectionCode = serverCode || typedCode;
            if (rejectionCode && BigInt(rejectionCode) !== 0n) {
                throw problem('CLOSE_FRIEND_REJECTED', messageOf(error), { serverCode: rejectionCode });
            }
            if (error?.outcomeUnknown === false) {
                throw problem(error.code || 'CLOSE_FRIEND_NOT_SENT', messageOf(error), { retryable: false, action, ...spec.result });
            }
            throw problem('CLOSE_FRIEND_RESULT_UNKNOWN', '操作结果未能确认，请刷新并到游戏内核对，勿重复提交', {
                outcomeUnknown: true, retryable: false, action, ...spec.result,
            });
        } finally {
            state.writes--;
            invalidateState(state);
        }
    }
    return { getCloseFriends, operateCloseFriend, resetCloseFriendCache };
}

let defaultService;
function service() {
    if (!defaultService) {
        const network = require('../utils/network');
        const proto = require('../utils/proto');
        defaultService = createCloseFriendService({
            send: (...args) => network.sendMsgAsync(...args),
            types: proto.types, waitForReady: proto.waitForProtoReady,
            getAccountId: () => process.env.FARM_ACCOUNT_ID || '',
            getUserGid: () => String(network.getUserState()?.gid || ''),
        });
        network.networkEvents?.on('disconnect', () => defaultService.resetCloseFriendCache());
    }
    return defaultService;
}
function getCloseFriends(options = {}) { return service().getCloseFriends(options); }
function operateCloseFriend(action, input = {}) { return service().operateCloseFriend(action, input); }
function resetCloseFriendCache(accountId) { return defaultService?.resetCloseFriendCache(accountId); }

module.exports = { getCloseFriends, operateCloseFriend, createCloseFriendService, resetCloseFriendCache,
    getCloseFriendOptions, CLOSE_FRIEND_PROTO_TYPES, CAPABILITIES, CACHE_TTL_MS, MAX_ACCOUNT_SCOPES, MAX_CACHE_VARIANTS };
