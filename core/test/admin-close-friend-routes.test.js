const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test, after } = require('node:test');
const express = require('express');

// Real Express routing, HTTP parsing and production account-access/error helpers.
// Only the authenticated identity, account inventory and worker provider are fixtures.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'close-friend-http-'));
const previousEnvironment = {
    FARM_DATA_DIR: process.env.FARM_DATA_DIR,
    FARM_RESOURCE_AUTO_UPDATE: process.env.FARM_RESOURCE_AUTO_UPDATE,
};
process.env.FARM_DATA_DIR = temporary;
process.env.FARM_RESOURCE_AUTO_UPDATE = '0';
const { registerAdminCloseFriendRoutes } = require('../src/controllers/admin-close-friend-routes');
const { createAdminAccountAccess } = require('../src/controllers/admin-account-access');
const { createAdminRouteHelpers } = require('../src/controllers/admin-route-helpers');

after(() => {
    for (const [key, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    fs.rmSync(temporary, { recursive: true, force: true });
});

async function fixture(t, { user = { username: 'alice', role: 'user' } } = {}) {
    const calls = [];
    const accounts = [
        { id: 'owned-a', uin: '10001', owner: 'alice', username: 'legacy-name' },
        { id: 'owned-b', uin: '10002', username: 'alice' },
        { id: 'foreign', uin: '20001', owner: 'bob' },
    ];
    const inventory = () => ({ accounts });
    let provider = {
        getAccounts: inventory,
        async getCloseFriends(...args) { calls.push(['read', ...args]); return { cached: false, partial: false, friends: [] }; },
        async operateCloseFriend(...args) { calls.push(['write', ...args]); return { confirmed: true, refreshRequired: true }; },
    };
    const getProvider = () => provider;
    const store = { getAccounts: inventory };
    const accountAccess = createAdminAccountAccess({ store, getProvider });
    const errors = createAdminRouteHelpers({ store, userStore: {}, logger: {}, getProvider });
    const app = express();
    app.use(express.json({ strict: false }));
    app.use((req, res, next) => { req.currentUser = user; next(); });
    registerAdminCloseFriendRoutes({ app, getProvider, helpers: { ...accountAccess, ...errors } });
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
    }));
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        calls,
        setProvider(patch) { provider = { getAccounts: inventory, ...patch }; },
        async request(url = '/api/close-friends', { method = 'GET', accountId = 'owned-a', body } = {}) {
            const headers = { 'content-type': 'application/json' };
            if (accountId) headers['x-account-id'] = accountId;
            const response = await fetch(`${base}${url}`, {
                method, headers, body: body === undefined ? undefined : JSON.stringify(body),
            });
            return { status: response.status, body: await response.json() };
        },
    };
}

test('GET and POST reject missing, foreign, aliased foreign and unknown accounts before provider calls', async t => {
    const f = await fixture(t);
    for (const method of ['GET', 'POST']) {
        const url = method === 'POST' ? '/api/close-friends/accept' : '/api/close-friends';
        for (const [accountId, status] of [['', 400], ['foreign', 403], ['20001', 403], ['missing-account', 403]]) {
            const response = await f.request(url, { method, accountId, ...(method === 'POST' ? { body: { gid: '300' } } : {}) });
            assert.equal(response.status, status, `${method} ${accountId || '<missing>'}`);
            assert.equal(response.body.ok, false);
        }
    }
    assert.deepEqual(f.calls, []);
});

test('account ownership is enforced by real helpers even without an authenticated identity', async t => {
    const f = await fixture(t, { user: null });
    for (const method of ['GET', 'POST']) {
        const response = await f.request(method === 'GET' ? '/api/close-friends' : '/api/close-friends/accept', {
            method, ...(method === 'POST' ? { body: { gid: '300' } } : {}),
        });
        assert.equal(response.status, 403);
    }
    assert.deepEqual(f.calls, []);
});

test('GET resolves current header and allowlists force and weeklyItemId, ignoring account-scope injection', async t => {
    const f = await fixture(t);
    const response = await f.request('/api/close-friends?force=1&weeklyItemId=9007199254740993&accountId=foreign&gid=999&account=foreign', { accountId: '10001' });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.deepEqual(f.calls, [['read', 'owned-a', { force: true, weeklyItemId: '9007199254740993' }]]);
    await f.request('/api/close-friends?refresh=true', { accountId: 'owned-b' });
    assert.deepEqual(f.calls[1], ['read', 'owned-b', { force: true }]);
    await f.request('/api/close-friends?force=false');
    assert.deepEqual(f.calls[2], ['read', 'owned-a', { force: false }]);
});

test('GET rejects malformed weekly IDs and repeated query parameters before worker access', async t => {
    const f = await fixture(t);
    for (const query of ['weeklyItemId=0', 'weeklyItemId=-1', 'weeklyItemId=1.5', 'weeklyItemId=1e3', 'weeklyItemId=', 'weeklyItemId=1&weeklyItemId=2', 'weeklyItemId[x]=1']) {
        const response = await f.request(`/api/close-friends?${query}`);
        assert.equal(response.status, 400, query);
        assert.equal(response.body.errorType, 'INVALID_ARGUMENT');
    }
    assert.deepEqual(f.calls, []);
});

test('each supported POST forwards only its public input and header-selected account', async t => {
    const f = await fixture(t);
    const actions = [
        ['apply', { gid: '300', relationType: 4 }], ['accept', { gid: '300' }],
        ['reject', { gid: '300' }], ['dissolve', { gid: '300' }],
        ['remark', { gid: '300', remark: '义父' }], ['claim-reward', { gid: '300', eventType: 1 }],
        ['interactions-viewed', { page: 1 }], ['applications-viewed', { gids: ['300', '301'] }],
    ];
    for (const [action, input] of actions) {
        const response = await f.request(`/api/close-friends/${action}`, {
            method: 'POST', accountId: 'owned-b', body: { ...input, accountId: 'foreign', owner: 'bob', force: true, unsupported: 'ignored' },
        });
        assert.equal(response.status, 200, action);
        assert.equal(response.body.data.confirmed, true);
        assert.deepEqual(f.calls.at(-1), ['write', 'owned-b', action, input]);
    }
    assert.equal(f.calls.length, actions.length);
});

test('cancel, inherited property names and unknown actions never dispatch a mutation', async t => {
    const f = await fixture(t);
    for (const action of ['cancel', 'constructor', 'toString', 'all']) {
        const response = await f.request(`/api/close-friends/${action}`, { method: 'POST', body: { gid: '300' } });
        assert.equal(response.status, 400, action);
        assert.equal(response.body.errorType, 'CLOSE_FRIEND_UNSUPPORTED_ACTION');
    }
    assert.deepEqual(f.calls, []);
});

test('POST refuses array and primitive JSON before worker dispatch', async t => {
    const f = await fixture(t);
    for (const body of [[], ['300'], 3, '300', true]) {
        const response = await f.request('/api/close-friends/accept', { method: 'POST', body });
        assert.equal(response.status, 400);
        assert.equal(response.body.errorType, 'INVALID_ARGUMENT');
    }
    assert.deepEqual(f.calls, []);
});

test('known game refusal is 409 with false uncertainty and only safe primitive server codes', async t => {
    const f = await fixture(t);
    for (const [serverCode, expected] of [[1047001, '1047001'], ['1047002', '1047002'], [Number.MAX_SAFE_INTEGER + 1, undefined], [{ private: 'must-not-leak' }, undefined], [null, undefined], [true, undefined]]) {
        let attempts = 0;
        f.setProvider({ operateCloseFriend: async () => { attempts++; throw Object.assign(new Error('game refused'), { code: 'CLOSE_FRIEND_REJECTED', serverCode, outcomeUnknown: false }); } });
        const response = await f.request('/api/close-friends/accept', { method: 'POST', body: { gid: '300' } });
        assert.equal(response.status, 409);
        assert.equal(response.body.errorType, 'CLOSE_FRIEND_REJECTED');
        assert.equal(response.body.outcomeUnknown, false);
        assert.equal(response.body.retryable, false);
        assert.equal(response.body.serverCode, expected);
        assert.equal(Object.hasOwn(response.body, 'serverCode'), expected !== undefined);
        assert.equal(attempts, 1);
        assert.equal(JSON.stringify(response.body).includes('must-not-leak'), false);
    }
});

test('unknown outcomes stay 409 and nonretryable with no automatic second dispatch', async t => {
    const f = await fixture(t);
    for (const error of [
        Object.assign(new Error('reply lost'), { code: 'CLOSE_FRIEND_RESULT_UNKNOWN' }),
        Object.assign(new Error('timeout'), { code: 'WORKER_RPC_TIMEOUT', outcomeUnknown: true }),
        Object.assign(new Error('uncertain refusal'), { code: 'CLOSE_FRIEND_REJECTED', outcomeUnknown: true, serverCode: { private: 'hidden' } }),
    ]) {
        let attempts = 0;
        f.setProvider({ operateCloseFriend: async () => { attempts++; throw error; } });
        const response = await f.request('/api/close-friends/accept', { method: 'POST', body: { gid: '300' } });
        assert.equal(response.status, 409);
        assert.equal(response.body.errorType, 'CLOSE_FRIEND_RESULT_UNKNOWN');
        assert.equal(response.body.outcomeUnknown, true);
        assert.equal(response.body.retryable, false);
        assert.equal(Object.hasOwn(response.body, 'serverCode'), false);
        assert.equal(attempts, 1);
    }
});

test('service validation errors stay 400 and ordinary errors use the production provider error helper', async t => {
    const f = await fixture(t);
    for (const [code, status] of [['INVALID_ARGUMENT', 400], ['CLOSE_FRIEND_UNSUPPORTED_ACTION', 400], ['INTERNAL_ERROR', 500]]) {
        f.setProvider({ operateCloseFriend: async () => { throw Object.assign(new Error('fixture failure'), { code }); } });
        const response = await f.request('/api/close-friends/accept', { method: 'POST', body: { gid: '300' } });
        assert.equal(response.status, status);
        assert.equal(response.body.ok, false);
        assert.equal(response.body.error, 'fixture failure');
        if (status === 400) assert.equal(response.body.errorType, code);
    }
});

test('provider availability is read on each request and absent services return 503', async t => {
    const f = await fixture(t);
    f.setProvider({});
    const read = await f.request();
    const write = await f.request('/api/close-friends/accept', { method: 'POST', body: { gid: '300' } });
    assert.equal(read.status, 503);
    assert.equal(write.status, 503);
    assert.deepEqual(f.calls, []);
    f.setProvider({ getCloseFriends: async id => ({ account: id, replacement: true }) });
    const fresh = await f.request('/api/close-friends', { accountId: 'owned-b' });
    assert.deepEqual(fresh.body, { ok: true, data: { account: 'owned-b', replacement: true } });
});
