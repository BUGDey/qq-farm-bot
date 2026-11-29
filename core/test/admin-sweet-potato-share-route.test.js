const assert = require('node:assert/strict');
const test = require('node:test');
const { registerAdminWishShareActivityRoutes } = require('../src/controllers/admin-wish-share-activity-routes');

function fixture({ connected = true, result = { ok: true, changed: true }, failure } = {}) {
    const routes = new Map();
    const calls = [];
    const provider = {
        getStatus: () => ({ connection: { connected } }),
        getSweetPotatoActivity: async accountId => {
            calls.push({ accountId, method: 'get' });
            return { active: true, shared: false, canShare: true, quote: { boost: 0 } };
        },
        operateSweetPotato: async (accountId, action, input) => {
            calls.push({ accountId, action, input });
            if (failure) throw new Error(failure);
            return result;
        },
    };
    registerAdminWishShareActivityRoutes({
        app: {
            get: (path, handler) => routes.set(`get ${path}`, handler),
            post: (path, handler) => routes.set(`post ${path}`, handler),
        },
        provider,
        getAccountIdFromRequest: req => req.accountId,
        canAccessAccount: req => req.allowed !== false,
        sendProviderError: (res, error) => res.status(400).json({ ok: false, error: error.message }),
    });
    return {
        calls,
        async invoke(method, slug, request = {}) {
            const res = {
                code: 200,
                status(code) { this.code = code; return this; },
                json(body) { this.body = body; return this; },
            };
            const handler = routes.get(`${method} /api/activity/${slug}${method === 'post' ? '/operate' : ''}`);
            assert.ok(handler, 'route was registered');
            await handler(request, res);
            return res;
        },
    };
}

test('sweet-potato share reaches its existing operator with account and complete request body', async () => {
    const f = fixture();
    const body = { action: 'share' };
    const response = await f.invoke('post', 'sweet-potato', { accountId: 'mine', body });
    assert.equal(response.code, 200);
    assert.deepEqual(response.body, { ok: true, changed: true });
    assert.deepEqual(f.calls, [{ accountId: 'mine', action: 'share', input: body }]);
    assert.strictEqual(f.calls[0].input, body);
});

test('sweet-potato getter retains normalized sharing flags and a zero quote boost', async () => {
    const f = fixture();
    const response = await f.invoke('get', 'sweet-potato', { accountId: 'mine' });
    assert.deepEqual(response.body, {
        ok: true,
        activity: { active: true, shared: false, canShare: true, quote: { boost: 0 } },
    });
});

test('share requires an owned running account before calling the activity provider', async () => {
    const f = fixture();
    assert.equal((await f.invoke('post', 'sweet-potato', { body: { action: 'share' } })).code, 400);
    assert.equal((await f.invoke('post', 'sweet-potato', { accountId: 'other', allowed: false, body: { action: 'share' } })).code, 403);
    assert.deepEqual(f.calls, []);
    const offline = fixture({ connected: false });
    const response = await offline.invoke('post', 'sweet-potato', { accountId: 'mine', body: { action: 'share' } });
    assert.equal(response.body.ok, false);
    assert.match(response.body.error, /账号未运行/);
    assert.deepEqual(offline.calls, []);
});

test('sweet-potato share preserves unchanged, failed and uncertain receipts', async (t) => {
    for (const result of [
        { ok: true, changed: false, message: '今日分享暴击已触发' },
        { ok: false, changed: false, error: '分享暴击结果待核对' },
    ]) {
        await t.test(JSON.stringify(result), async () => {
            const f = fixture({ result });
            const response = await f.invoke('post', 'sweet-potato', { accountId: 'mine', body: { action: 'share' } });
            assert.deepEqual(response.body, result);
        });
    }
    const f = fixture({ failure: '分享暴击结果待核对' });
    const response = await f.invoke('post', 'sweet-potato', { accountId: 'mine', body: { action: 'share' } });
    assert.equal(response.code, 400);
    assert.deepEqual(response.body, { ok: false, error: '分享暴击结果待核对' });
});

test('share allowlist stays specific to sweet-potato and rejects unknown actions', async () => {
    const f = fixture();
    const unknown = await f.invoke('post', 'sweet-potato', { accountId: 'mine', body: { action: 'shareAll' } });
    assert.equal(unknown.code, 400);
    assert.deepEqual(unknown.body, { ok: false, error: '活动操作无效' });
    const unrelated = await f.invoke('post', 'wish-sign', { accountId: 'mine', body: { action: 'share' } });
    assert.equal(unrelated.code, 400);
    assert.deepEqual(f.calls, []);
});

test('all existing sweet-potato actions remain accepted', async () => {
    const f = fixture();
    for (const action of ['claim', 'commission', 'sell', 'exchange', 'records']) {
        const response = await f.invoke('post', 'sweet-potato', { accountId: 'mine', body: { action } });
        assert.equal(response.code, 200, action);
    }
    assert.deepEqual(f.calls.map(call => call.action), ['claim', 'commission', 'sell', 'exchange', 'records']);
});
