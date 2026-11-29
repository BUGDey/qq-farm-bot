'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Execute the real route module while blocking dependencies that initialize account data.
const filename = path.join(__dirname, '../src/controllers/admin-friend-routes.js');
const context = {
    module: { exports: {} },
    require(id) {
        if (id === '../models/user-store') return { isElevatedRole: () => false };
        if (id === '../config/friend-vip') return { FRIEND_VIP_ENABLED: false };
        throw new Error(`Unexpected route dependency: ${id}`);
    },
};
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
const { registerAdminFriendRoutes } = context.module.exports;

function fixture(initial = [], { failSave = false } = {}) {
    const routes = new Map();
    const saved = new Map([['mine', [...initial]], ['other', [999999]]]);
    const calls = { reads: [], writes: [], broadcasts: [], business: [] };
    const provider = {
        broadcastConfig(accountId) {
            calls.broadcasts.push(accountId);
            // Import acknowledges the local write without awaiting worker application.
            return new Promise(() => {});
        },
        getFriends(...args) {
            calls.business.push(['getFriends', ...args]);
            throw new Error('Import must not fetch friends');
        },
        syncFriendsFromGids(...args) {
            calls.business.push(['syncFriendsFromGids', ...args]);
            throw new Error('Import must not perform business RPC');
        },
    };
    registerAdminFriendRoutes({
        app: {
            get: (route, ...handlers) => routes.set(`GET ${route}`, handlers.at(-1)),
            post: (route, ...handlers) => routes.set(`POST ${route}`, handlers.at(-1)),
        },
        provider,
        store: {
            getKnownFriendGids(accountId) {
                calls.reads.push(accountId);
                return [...(saved.get(accountId) || [])];
            },
            setKnownFriendGids(accountId, gids) {
                calls.writes.push({ accountId, gids: Array.from(gids) });
                if (failSave) throw new Error('fake store unavailable');
                saved.set(accountId, Array.from(gids));
            },
        },
        getAccountIdFromRequest: req => req.accountId,
        canAccessAccount: req => req.allowed !== false,
        sendProviderError: (res, error) => res.status(500).json({ ok: false, error: error.message }),
    });
    return {
        calls,
        saved,
        async invoke(request, method = 'POST') {
            const response = {
                code: 200,
                status(code) { this.code = code; return this; },
                json(body) { this.body = body; return this; },
            };
            const route = method === 'GET' ? '/api/friend-known-gids' : '/api/friend-known-gids/batch-add';
            await routes.get(`${method} ${route}`)(request, response);
            return response;
        },
    };
}

for (const count of [400, 625]) {
    test(`known GID import persists ${count} entries once without awaiting friend synchronization`, { timeout: 1000 }, async () => {
        const f = fixture();
        const gids = Array.from({ length: count }, (_, i) => 10000 + i);
        const response = await f.invoke({ accountId: 'mine', body: { gids } });
        assert.equal(response.code, 200);
        assert.equal(response.body.ok, true);
        assert.equal(response.body.addedCount, count);
        assert.deepEqual(Array.from(response.body.data.knownFriendGids), gids);
        assert.deepEqual(f.calls.writes, [{ accountId: 'mine', gids }]);
        assert.deepEqual(f.calls.broadcasts, ['mine']);
        assert.deepEqual(f.calls.business, []);
        assert.deepEqual(f.saved.get('other'), [999999]);
    });
}

test('500+ import normalizes numeric strings, deduplicates existing/input GIDs and skips invalid entries', async () => {
    const f = fixture([10001, 10002]);
    const unique = Array.from({ length: 625 }, (_, i) => 10001 + i);
    const gids = [...unique, ...unique.map(String), 0, -1, '', 'not-a-gid', null, NaN, Infinity];
    const response = await f.invoke({ accountId: 'mine', body: { gids } });
    assert.equal(response.body.addedCount, 623);
    assert.deepEqual(Array.from(response.body.data.knownFriendGids), unique);
    assert.deepEqual(f.calls.writes, [{ accountId: 'mine', gids: unique }]);
    assert.deepEqual(f.calls.broadcasts, ['mine']);
    assert.deepEqual(f.calls.business, []);
    assert.deepEqual(f.saved.get('other'), [999999]);
});

test('import requires an account and ownership before reading, saving or broadcasting', async () => {
    const f = fixture();
    const missing = await f.invoke({ body: { gids: [10001] } });
    assert.equal(missing.code, 400);
    const denied = await f.invoke({ accountId: 'other', allowed: false, body: { gids: [10001] } });
    assert.equal(denied.code, 403);
    assert.deepEqual(f.calls, { reads: [], writes: [], broadcasts: [], business: [] });
});

test('import rejects missing, non-array and empty inputs without touching store or provider', async () => {
    const f = fixture();
    for (const body of [undefined, {}, { gids: '10001' }, { gids: [] }]) {
        const response = await f.invoke({ accountId: 'mine', body });
        assert.equal(response.code, 400);
        assert.equal(response.body.ok, false);
    }
    assert.deepEqual(f.calls, { reads: [], writes: [], broadcasts: [], business: [] });
});

test('repeating a successful batch reports zero additions and keeps the same unique local list', async () => {
    const f = fixture();
    const gids = Array.from({ length: 400 }, (_, i) => 20000 + i);
    const request = { accountId: 'mine', body: { gids } };
    assert.equal((await f.invoke(request)).body.addedCount, 400);
    const repeated = await f.invoke(request);
    assert.equal(repeated.body.addedCount, 0);
    assert.deepEqual(Array.from(repeated.body.data.knownFriendGids), gids);
    assert.equal(f.calls.writes.length, 2);
    assert.equal(f.calls.broadcasts.length, 2);
    assert.deepEqual(f.calls.business, []);
});

test('lightweight read verifies imported GIDs without writing or calling the friend provider', async () => {
    const f = fixture([10001, 10002]);
    const response = await f.invoke({ accountId: 'mine' }, 'GET');
    assert.equal(response.code, 200);
    assert.equal(response.body.ok, true);
    assert.deepEqual(Array.from(response.body.data.knownFriendGids), [10001, 10002]);
    assert.deepEqual(f.calls, { reads: ['mine'], writes: [], broadcasts: [], business: [] });
});

test('store failure returns a provider error without broadcasting or fetching friends', async () => {
    const f = fixture([], { failSave: true });
    const response = await f.invoke({ accountId: 'mine', body: { gids: [10001] } });
    assert.equal(response.code, 500);
    assert.equal(response.body.ok, false);
    assert.equal(response.body.error, 'fake store unavailable');
    assert.equal(f.calls.writes.length, 1);
    assert.deepEqual(f.calls.broadcasts, []);
    assert.deepEqual(f.calls.business, []);
    assert.deepEqual(f.saved.get('mine'), []);
});
