'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createFriendOptionsSync, normalizeFriendOptions } = require('../src/services/friend-options');
const { createRanchSession } = require('../src/services/ranch-session');
const source = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function fixture(refresh, options = {}) {
    let now = 1000;
    let scope = { accountId: 'A', gid: '99', epoch: 1, platform: 'qq' };
    const service = createFriendOptionsSync({ getScope: () => scope, refresh, now: () => now, ...options });
    return { ...service, advance: ms => { now += ms; }, scope: value => { scope = value; } };
}

test('ordinary option reads, including expired cache, never fetch game data', async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; return [{ gid: 1, name: 'A' }]; });
    assert.deepEqual(f.read(), { friends: [], syncing: false, error: '', updatedAt: 0 });
    f.advance(1800001);
    assert.deepEqual(f.read().friends, []);
    assert.equal(calls, 0);
    assert.equal(f.read(true).syncing, true);
    await settle();
    assert.equal(calls, 1);
    assert.equal(f.read().updatedAt, 1801001);
    f.advance(1800000);
    assert.deepEqual(f.read().friends, []);
    assert.equal(calls, 1);
});

test('explicit sync returns immediately, joins one pending refresh and requests fresh data again', async () => {
    const gate = deferred();
    let calls = 0;
    const f = fixture(async () => { calls++; return gate.promise; });
    for (let i = 0; i < 20; i++) assert.equal(f.read(true).syncing, true);
    await settle();
    assert.equal(calls, 1);
    gate.resolve([{ gid: 1, name: 'friend' }]);
    await settle();
    assert.deepEqual(f.read().friends, [{ gid: '1', name: 'friend' }]);
    const copy = f.read(); copy.friends[0].name = 'mutated';
    assert.equal(f.read().friends[0].name, 'friend');
    assert.equal(f.read(true).syncing, true);
    await settle();
    assert.equal(calls, 2);
});

test('failed refresh retains last successful friends and timestamp and exposes the failure', async () => {
    let broken = false;
    const f = fixture(async () => { if (broken) throw Error('RPC unavailable'); return [{ gid: 1, name: 'old' }]; });
    f.read(true); await settle();
    const old = f.read();
    broken = true; f.advance(500);
    f.read(true); await settle();
    assert.deepEqual(f.read(), { ...old, error: 'RPC unavailable' });
    broken = false; f.read(true); await settle();
    assert.equal(f.read().error, '');
    assert.equal(f.read().updatedAt, 1500);
});

test('scope changes and worker closure discard late results, with bounded singleflight', async () => {
    const gate = deferred(); let calls = 0;
    const f = fixture(async () => { calls++; return gate.promise; });
    f.read(true); await settle();
    f.scope({ accountId: 'B', gid: '199', epoch: 2, platform: 'qq' });
    assert.deepEqual(f.read().friends, []);
    assert.equal(f.read().syncing, false);
    assert.match(f.read(true).error, /连接已变化/);
    await settle();
    assert.equal(calls, 1);
    gate.resolve([{ gid: 1, name: 'stale A' }]); await settle();
    assert.deepEqual(f.read().friends, []);
    assert.equal(f.read().updatedAt, 0);
    const closedGate = deferred();
    const stopped = fixture(() => closedGate.promise);
    stopped.read(true); await settle(); stopped.close();
    closedGate.resolve([{ gid: 2, name: 'late' }]); await settle();
    assert.deepEqual(stopped.read().friends, []);
    assert.equal(stopped.read().syncing, false);
    assert.match(stopped.read().error, /已停止/);
});

test('offline force has an explicit error, while a genuine empty roster is a successful sync', async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; return []; });
    f.scope(null);
    assert.match(f.read(true).error, /尚未登录/);
    assert.equal(calls, 0);
    f.scope({ accountId: 'A', gid: '99', epoch: 2, platform: 'wx' });
    f.read(true); await settle();
    assert.equal(f.read().updatedAt, 1000);
    assert.equal(f.read().error, '');
    assert.deepEqual(f.read().friends, []);
});

test('deadline does not release a live scene RPC or permit duplicate refreshes', async () => {
    const session = createRanchSession({ minDwellMs: 0 });
    const gate = deferred(); let calls = 0;
    const f = fixture(checkpoint => session.detached(() => session.inFarm(async () => {
        calls++; checkpoint();
        const rows = await gate.promise;
        checkpoint();
        return rows;
    }, { manual: true })), { syncTimeoutMs: 100 });
    f.read(true); await settle();
    assert.equal(session.snapshot().activeScene, 'farm');
    let ranchStarted = false;
    const other = session.inRanch(() => { ranchStarted = true; });
    f.advance(200); f.read(true); await settle();
    assert.equal(f.read().syncing, true);
    assert.equal(calls, 1);
    assert.equal(ranchStarted, false);
    gate.resolve([{ gid: 1, name: 'late' }]);
    await other; await settle();
    assert.match(f.read().error, /超过/);
    assert.equal(f.read().updatedAt, 0);
    assert.equal(ranchStarted, true);
});

test('normalization keeps public friend metadata and removes invalid or duplicate GIDs', () => {
    assert.deepEqual(normalizeFriendOptions([
        { gid: 99, name: 'self' }, { gid: -1 }, { gid: 0 }, { gid: 'NaN' },
        { gid: 1, name: '小小农夫', level: 1 }, { gid: 2, name: 'Alice', avatar_url: 'secret' },
        { gid: 2, name: 'duplicate' }, { gid: '3', remark: 'Bob' }, { gid: 4 },
    ], 99), [{ gid: '2', name: 'Alice', avatarUrl: 'secret' }, { gid: '3', name: 'Bob' }, { gid: '4', name: 'GID:4' }]);
});

test('cached ranch metadata merges without RPC and never substitutes farm level', async () => {
    let refreshes = 0;
    const f = fixture(async () => { refreshes++; return [{ gid: 2, name: 'Alice', level: 88 }, { gid: 3, name: 'Bob', level: 66 }]; }, {
        getCachedFriends: () => [{ gid: 2, avatar_url: 'https://example.com/avatar.png', big_farm_level: 12 }],
    });
    f.read(true); await settle();
    assert.deepEqual(f.read().friends, [
        { gid: '2', name: 'Alice', avatarUrl: 'https://example.com/avatar.png', ranchLevel: 12 },
        { gid: '3', name: 'Bob' },
    ]);
    assert.equal(refreshes, 1);
    f.scope({ accountId: 'B', gid: '100', epoch: 2, platform: 'qq' });
    assert.deepEqual(f.read().friends, []);
});

function apiFixture({ gids = [1], failAt = 0, platform = 'qq', checkpoint } = {}) {
    const methods = []; let visitors = 0; let remember = 0;
    const file = source('services/friend-api.js');
    const start = file.indexOf('async function fetchQqFriendsByKnownGids(');
    const end = file.indexOf('/** Get pending friend applications.', start);
    const context = { CONFIG: { platform }, QQ_FRIEND_LIST_BATCH_SIZE: 35,
        getEffectiveKnownQqFriendGids: () => gids, getKnownFriendGids: () => gids,
        getUserState: () => ({ gid: 999 }), process: { env: { FARM_ACCOUNT_ID: 'fixture' } },
        normalizeFriendGids: n => [...new Set(n)], toNum: Number, isTransientNetworkError: () => false,
        networkEvents: null, toLong: n => n,
        types: { GetGameFriendsRequest: { create: n => n, encode: n => ({ finish: () => n }) },
            GetAllFriendsRequest: { create: n => n, encode: n => ({ finish: () => n }) },
            GetAllFriendsReply: { decode: n => n } },
        sendMsgAsync: async (service, method, payload) => {
            methods.push({ service, method, payload });
            if (methods.length === failAt) throw Error('batch failed');
            return { body: { game_friends: (payload.gids || [7]).map(gid => ({ gid, name: `friend ${gid}` })) } };
        }, syncKnownFriendGidsFromRecentVisitorsOnce: async () => { visitors++; },
        syncKnownFriendGidsFromFriends: () => { remember++; },
        extractReplyFriends: reply => reply.game_friends, dedupeFriendsByGid: n => n,
        buildFriendReply: game_friends => ({ game_friends }), logWarn() {}, log() {}, randomDelay: async () => {},
    };
    const state = file.slice(file.indexOf('const QQ_MISSING_RETRY_MS'), file.indexOf('// ===== Dog Name'));
    const helpers = file.slice(file.indexOf('function safeQqSyncError('), start);
    vm.runInNewContext(`${state}\n${helpers}\n${file.slice(start, end)}; this.getAllFriends = getAllFriends;`, context);
    return { run: (options = {}) => context.getAllFriends(true,
        { strict: true, skipVisitorSeed: true, checkpoint, ...options }), methods,
    visitors: () => visitors, remember: () => remember };
}

test('lightweight real refresh batches only GetGameFriends, skips visitors and rejects partial success', async () => {
    const gids = Array.from({ length: 71 }, (_, i) => i + 1);
    const f = apiFixture({ gids });
    const reply = await f.run();
    assert.equal(reply.game_friends.length, 71);
    assert.deepEqual(f.methods.map(call => call.payload.gids.length), [35, 35, 1]);
    assert.ok(f.methods.every(call => call.method === 'GetGameFriends' && call.payload.sync_flag === 1));
    assert.equal(f.visitors(), 0);
    assert.equal(f.remember(), 1);
    const broken = apiFixture({ gids, failAt: 2 });
    await assert.rejects(broken.run(), /batch failed/);
    assert.equal(broken.methods.length, 2);
    assert.equal(broken.remember(), 0);
    const legacy = apiFixture({ gids, failAt: 2 });
    assert.equal((await legacy.run({ strict: false })).game_friends.length, 36);
});

test('strict no-GID QQ sync fails explicitly and WeChat queries the real GetAll endpoint', async () => {
    const empty = apiFixture({ gids: [] });
    await assert.rejects(empty.run(), /没有可查询/);
    assert.equal(empty.methods.length, 0);
    const wx = apiFixture({ platform: 'wx' });
    await wx.run();
    assert.equal(wx.methods[0].method, 'GetAll');
    assert.equal(wx.visitors(), 0);
});

test('between-RPC checkpoints prevent later batches after cancellation', async () => {
    let checks = 0;
    const f = apiFixture({ gids: Array.from({ length: 70 }, (_, i) => i + 1), checkpoint: () => {
        if (++checks >= 5) throw Object.assign(Error('expired'), { code: 'FRIEND_OPTIONS_TIMEOUT' });
    } });
    await assert.rejects(f.run(), /expired/);
    assert.equal(f.methods.length, 1);
    assert.equal(f.remember(), 0);
});

test('dedicated route enforces ownership and forwards forceSync without clearing the legacy cache', async () => {
    const routes = new Map(), calls = [];
    const context = { module: { exports: {} }, require: () => ({}) };
    vm.runInNewContext(source('controllers/admin-friend-routes.js'), context);
    context.module.exports.registerAdminFriendRoutes({
        app: new Proxy({}, { get: () => (route, ...handlers) => routes.set(route, handlers.at(-1)) }),
        store: {}, provider: { getFriendOptions: async (...args) => { calls.push(args); return { friends: [], syncing: args[1], error: '', updatedAt: 0 }; } },
        getAccountIdFromRequest: req => req.accountId, canAccessAccount: req => req.allowed !== false,
        sendProviderError: (res, error) => res.status(500).json({ error: error.message }),
    });
    const handle = routes.get('/api/friends/options');
    const response = () => ({ code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } });
    const missing = response(); await handle({ query: {} }, missing); assert.equal(missing.code, 400);
    const denied = response(); await handle({ accountId: 'B', allowed: false, query: {} }, denied); assert.equal(denied.code, 403);
    assert.equal(calls.length, 0);
    const cached = response(); await handle({ accountId: 'A', query: {} }, cached);
    assert.deepEqual(calls[0], ['A', false]);
    const force = response(); await handle({ accountId: 'B', query: { forceSync: 'true' } }, force);
    assert.deepEqual(calls[1], ['B', true]);
    assert.equal(force.body.ok, true);
    assert.equal(force.body.data.syncing, true);
});

test('worker cached reads and refresh submission bypass an occupied scene and use the strict lightweight API', async () => {
    const session = createRanchSession({ minDwellMs: 0 });
    const busy = deferred(), rpc = deferred(), responses = [], calls = [];
    const occupied = session.inRanch(() => busy.promise);
    await settle();
    const file = source('core/worker.js');
    const start = file.indexOf('let friendOptionsSync = null;');
    const end = file.indexOf('    if (method === \'getMemoryDiagnostics\')', start);
    const context = { process: { env: { FARM_ACCOUNT_ID: 'A' } }, loginReady: true,
        CONFIG: { platform: 'qq' }, getUserState: () => ({ gid: 99 }),
        withResourceVersion: fn => fn(), runWithRequestPriority: (_, fn) => fn(),
        sendToMaster: msg => responses.push(msg), serializeWorkerError: () => ({}),
        require: name => {
            if (name.endsWith('ranch-session')) return { ranchSession: session };
            if (name.endsWith('friend-options')) return { createFriendOptionsSync };
            if (name.endsWith('/ranch')) return { getRanchService: () => ({ getCachedFriendOptions: () => [] }) };
            if (name.endsWith('friend-api')) return { getAllFriends: async (...args) => { calls.push(args); return rpc.promise; } };
            throw Error(`unexpected dependency ${name}`);
        } };
    vm.runInNewContext(`${file.slice(start, end)} } this.handle = handleApiCallInternal;`, context);
    await context.handle({ id: 1, method: 'getFriendOptions', args: [] });
    await context.handle({ id: 2, method: 'getFriendOptions', args: [true] });
    assert.equal(responses.length, 2);
    assert.equal(responses[0].result.syncing, false);
    assert.equal(responses[1].result.syncing, true);
    assert.equal(calls.length, 0);
    busy.resolve(); await occupied; await settle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], true);
    assert.equal(calls[0][1].strict, true);
    assert.equal(calls[0][1].skipVisitorSeed, true);
    assert.equal(typeof calls[0][1].checkpoint, 'function');
    rpc.resolve({ game_friends: [{ gid: 1, name: 'live' }] }); await settle();
    await context.handle({ id: 3, method: 'getFriendOptions', args: [] });
    assert.equal(responses.at(-1).result.friends[0].name, 'live');
    assert.equal(responses.at(-1).result.syncing, false);
});
