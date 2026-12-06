const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAdminExtraShopRoutes } = require('../src/controllers/admin-extra-shop-routes');

function fixture({ provider = {}, allowed = () => true, resolve = id => id } = {}) {
    const routes = new Map();
    const checks = [];
    const context = {};
    registerAdminExtraShopRoutes({
        app: { get: (route, handler) => routes.set(`GET ${route}`, handler), post: (route, handler) => routes.set(`POST ${route}`, handler) },
        getProvider: () => provider,
        helpers: { getAccountIdFromRequest: req => req.headers?.['x-account-id'] || '',
            canAccessAccount: (req, id) => { checks.push(id); return allowed(id, req); }, resolveAccountReference: resolve },
    });
    async function request(route, { body = {}, accountId = 'self', reqExtra = {}, resExtra = {} } = {}) {
        const req = { body, headers: { 'x-account-id': accountId }, ...reqExtra };
        const res = { statusCode: 200, locals: {}, status(code) { this.statusCode = code; return this; },
            json(data) { this.data = data; return this; }, ...resExtra };
        context.req = req;
        context.res = res;
        await routes.get(route)(req, res);
        return { req, res };
    }
    return { request, checks, context };
}
const accepted = { status: 'accepted', outcomeUnknown: false, rewardsConfirmed: false, items: [] };
const buy = { index: 1, count: 1, expected: { itemId: 2001, priceId: 1001, price: '40000' } };

test('gift batch authorizes every resolved account before first write', async () => {
    const calls = [];
    const { request, checks } = fixture({ provider: { redeemGiftCode: async (...args) => { calls.push(args); return accepted; } },
        resolve: id => id === 'alias' ? 'foreign' : id, allowed: id => id !== 'foreign' });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'AbCd', accountIds: ['self', 'alias'] } });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(checks, ['self', 'foreign']);
    assert.deepEqual(calls, []);
});

test('gift validates list and 64 character code without calling provider', async () => {
    let calls = 0;
    const { request } = fixture({ provider: { redeemGiftCode: async () => { calls++; return accepted; } } });
    for (const body of [{ code: 'a', accountIds: [] }, { code: 'a', accountIds: 'self' }, { code: 'a', accountIds: Array(21).fill('self') },
        { code: 'a', accountIds: [true] }, { code: 'x'.repeat(65) }, { code: 123 }]) {
        const { res } = await request('POST /api/giftcode/redeem', { body });
        assert.equal(res.statusCode, 400);
    }
    assert.equal(calls, 0);
});

test('gift header fallback preserves case and does not reflect code or guessed rewards', async () => {
    const calls = [];
    const { request } = fixture({ provider: { redeemGiftCode: async (...args) => { calls.push(args); return { ...accepted, code: 'SECRET', items: [{ id: 1 }] }; } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: '  AbCd  ' }, reqExtra: { destroyed: true } });
    assert.deepEqual(calls, [['self', 'AbCd']]);
    assert.equal(res.data.data.results[0].status, 'accepted');
    assert.deepEqual(res.data.data.results[0].items, []);
    assert.equal(res.data.data.results[0].rewardsConfirmed, false);
    assert.equal(JSON.stringify(res.data).includes('SECRET'), false);
    assert.equal(JSON.stringify(res.data).includes('AbCd'), false);
});

for (const kind of ['rate_limited', 'unknown']) {
    test(`gift ${kind} stops batch and marks later accounts not attempted`, async () => {
        const calls = [];
        const { request } = fixture({ provider: { redeemGiftCode: async id => {
            calls.push(id);
            if (kind === 'rate_limited') throw { code: 'GIFT_CODE_RATE_LIMITED', serverCode: 1048006, rateLimited: true, outcomeUnknown: false };
            throw { code: 'GIFT_CODE_OUTCOME_UNKNOWN', outcomeUnknown: true };
        } } });
        const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b', 'c'] } });
        assert.deepEqual(calls, ['a']);
        assert.equal(res.data.data.stopReason, kind);
        assert.deepEqual(res.data.data.results.map(row => row.status), [kind, 'not_attempted', 'not_attempted']);
        assert.equal(res.data.data.results[1].outcomeUnknown, false);
        assert.match(res.data.data.results[1].message, kind === 'unknown' ? /未知/ : /限流/);
    });
}

test('gift explicitly offline outcome false stays failed and allows following account', async () => {
    const calls = [];
    const { request } = fixture({ provider: { redeemGiftCode: async id => {
        calls.push(id);
        if (id === 'a') throw { code: 'ACCOUNT_OFFLINE', outcomeUnknown: false };
        return accepted;
    } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b'] } });
    assert.deepEqual(calls, ['a', 'b']);
    assert.deepEqual(res.data.data.results.map(row => row.status), ['failed', 'accepted']);
    assert.equal(res.data.data.stopped, false);
});

test('gift deadline reserves full worker timeout before dispatch', async () => {
    let calls = 0;
    const { request } = fixture({ provider: { redeemGiftCode: async () => { calls++; return accepted; } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b'] },
        resExtra: { locals: { requestDeadlineAt: Date.now() + 60000 } } });
    assert.equal(calls, 0);
    assert.equal(res.data.data.stopReason, 'deadline');
    assert.deepEqual(res.data.data.results.map(row => row.status), ['not_attempted', 'not_attempted']);
});

test('gift checks remaining deadline after first account and does not dispatch second', async () => {
    const locals = { requestDeadlineAt: Date.now() + 300000 };
    const calls = [];
    const { request } = fixture({ provider: { redeemGiftCode: async id => { calls.push(id); locals.requestDeadlineAt = Date.now(); return accepted; } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b'] }, resExtra: { locals } });
    assert.deepEqual(calls, ['a']);
    assert.equal(res.data.data.stopReason, 'deadline');
    assert.deepEqual(res.data.data.results.map(row => row.status), ['accepted', 'not_attempted']);
});

test('gift disconnection during first in-flight write drains it without sending later accounts or writing response', async () => {
    const calls = [];
    const { request, context } = fixture({ provider: { redeemGiftCode: async id => {
        calls.push(id); context.res.destroyed = true; return accepted;
    } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b'] } });
    assert.deepEqual(calls, ['a']);
    assert.equal(res.data, undefined);
});

test('gift rechecks permission immediately before each dispatch', async () => {
    let ownsSecond = true;
    const calls = [];
    const { request } = fixture({ allowed: id => id !== 'b' || ownsSecond, provider: { redeemGiftCode: async id => {
        calls.push(id); ownsSecond = false; return accepted;
    } } });
    const { res } = await request('POST /api/giftcode/redeem', { body: { code: 'a', accountIds: ['a', 'b'] } });
    assert.deepEqual(calls, ['a']);
    assert.equal(res.data.data.results[1].status, 'failed');
});

test('rare routes reject foreign read/write and missing expected without provider calls', async () => {
    let calls = 0;
    const { request } = fixture({ allowed: id => id !== 'foreign', provider: { getRareShop: async () => { calls++; }, purchaseRareShop: async () => { calls++; } } });
    for (const route of ['GET /api/rare-shop', 'POST /api/rare-shop/purchase']) {
        const { res } = await request(route, { accountId: 'foreign', body: buy });
        assert.equal(res.statusCode, 403);
    }
    const { res } = await request('POST /api/rare-shop/purchase', { body: { index: 1, count: 1 } });
    assert.equal(res.statusCode, 400);
    assert.equal(calls, 0);
});

test('rare route uses per-request provider and exact expected price', async () => {
    let args;
    const { request } = fixture({ provider: { purchaseRareShop: async (...input) => { args = input; return { status: 'confirmed' }; } } });
    const { res } = await request('POST /api/rare-shop/purchase', { body: buy });
    assert.deepEqual(args, ['self', buy]);
    assert.equal(res.data.ok, true);
});

for (const [error, expectedStatus, unknown] of [
    [{ code: 'RARE_SHOP_SLOT_STALE', message: '货架已变化', outcomeUnknown: false }, 409, false],
    [{ code: 'RARE_SHOP_OUTCOME_UNKNOWN', outcomeUnknown: true }, 200, true],
    [new Error('transport lost'), 200, true],
    [{ code: 'WORKER_RPC_TIMEOUT', approved: true }, 200, true],
    [{ code: 'ACCOUNT_OFFLINE', outcomeUnknown: false }, 200, false],
]) {
    test(`rare route distinguishes stale/unknown/known ${error.code}`, async () => {
        const { request } = fixture({ provider: { purchaseRareShop: async () => { throw error; } } });
        const { res } = await request('POST /api/rare-shop/purchase', { body: buy });
        assert.equal(res.statusCode, expectedStatus);
        assert.equal(res.data.ok, false);
        assert.equal(res.data.outcomeUnknown, unknown);
    });
}
