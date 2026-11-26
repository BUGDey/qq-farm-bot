'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerMobileRanchCompatRoutes } = require('../src/controllers/mobile-ranch-compat');

function fixture() {
    return { sceneReady: true, ranchLevel: 8, serverTime: 1700000000,
        currencies: [{ id: 1007, count: '80', name: '金币' }],
        items: [{ uid: '9007199254740993', id: '2060002', count: '5', name: '固定产品', locked: false,
            type: 106, manualSellPrices: [{ id: '1007', count: '3' }] }, { id: '7001', count: '6' }],
        facilities: [{ instId: '9007199254740994', moduleType: 6, state: 1, name: '固定窝', ranch: { ranchInstId: '9007199254740995' } }],
        ranches: [{ ranchInstId: '9007199254740995', animalCount: 1, capacity: 3, hazards: [{ id: '99' }],
            shelves: [{ canCollect: true }], animals: [{ animalInstId: 12, animalId: 60002, slotIndex: 2,
                stage: 3, stageLabel: '生产期', name: '固定动物', canTriggerProduce: true,
                mutation: { mutationType: 1, weightDisplayX10: 1234 }, produceReadyAtMs: '1700000100000' }] }],
    };
}
const input = { uid: '9007199254740993', itemId: '2060002', count: 2 };
function harness(options = {}) {
    const paths = new Map(); let clock = 1000; let state = fixture(); const writes = []; const reads = [];
    const resources = {
        profile: { levelProgress: { current: 10, needed: 100 } },
        tasks: { tasks: [{ id: '9007199254740996', taskType: 4, progress: '2', totalProgress: '2', isUnlocked: true }] },
        friends: { friends: [{ gid: '9007199254740997', name: '好友', avatar: '/avatar' }] },
        illustrated: { currentLevel: 2, totalProgress: 5, nextLevelProgress: 8, hasClaimableReward: true,
            list: [{ fruitId: 2060002, name: '产品', giant: { bestWeightX10: 1234, harvestCount: '2', unlocked: true } }],
            weightScore: { totalScore: '9', levels: [{ id: 1, scoreCondition: '8', canClaim: true, rewards: [{ id: 1007, count: 3 }] }] } },
        shop: { resources: [{ id: 1007, count: '80' }], shops: [5, 6].map(shopId => ({ shopId,
            goodsList: [{ id: '10', itemId: '11', itemCount: '1', priceId: 1007, price: '9', name: '商品' }] })),
        exchangeMarket: { opened: true, present: true, shelves: [{ shelfId: 3, shelfName: '固定货架', sort: 2 }], goods: [{ id: '12', itemId: '13', itemCount: '2', costItemId: 1007, costCount: '4', effectiveCostCount: '3' }] } },
    };
    const provider = { getRanchStatus: async id => { reads.push(id); return state; },
        getRanchResource: async (id, key) => resources[key],
        ranchAction: async (id, body) => { writes.push({ id, body }); return { reply: {
            sellItems: [{ id: body.itemId, uid: body.uid, count: String(body.count) }], getItems: body.expectedRewards,
        } }; }, ...options.provider };
    registerMobileRanchCompatRoutes({ app: { get: (p, f) => paths.set(`GET ${p}`, f), post: (p, f) => paths.set(`POST ${p}`, f) },
        provider, getAccountIdFromRequest: req => req.account, canAccessAccount: req => req.allowed !== false,
        now: () => clock, ...options, provider });
    async function request(path, { account = 'A', body = {}, query = {}, allowed = true, action = 'sell' } = {}) {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; return this; } };
        let next = false;
        await paths.get(path)({ account, body, query, allowed, params: { action } }, res, () => { next = true; });
        return { ...res, next };
    }
    const quote = async (body = input) => (await request('POST /api/ranch/:action/quote', { body })).value.data.expected.signature;
    const execute = (signature, override = {}) => request('POST /api/ranch/sell', { body: { ...input, expected: { signature } }, ...override });
    return { request, quote, execute, paths, writes, reads, resources, state: () => state, setState: v => { state = v; }, tick: ms => { clock += ms; } };
}

test('mobile ranch explicit routes preserve web endpoints and optional gate', async () => {
    const h = harness();
    for (const p of ['action', 'settings', 'connect', 'disconnect']) assert.equal(h.paths.has(`POST /api/ranch/${p}`), false);
    const gated = harness({ isMobileRequest: () => false });
    assert.equal((await gated.request('GET /api/ranch')).next, true);
    assert.equal(gated.reads.length, 0);
});

test('mobile ranch enforces missing account and ownership before provider calls', async () => {
    const h = harness();
    assert.equal((await h.request('GET /api/ranch', { account: '' })).statusCode, 400);
    assert.equal((await h.request('POST /api/ranch/:action/quote', { allowed: false, body: input })).statusCode, 403);
    assert.equal(h.reads.length, 0);
});

test('mobile ranch animal/facility DTO preserves int64 IDs and nests real ranch data', async () => {
    const h = harness(); const data = (await h.request('GET /api/ranch')).value.data;
    assert.equal(data.level, 8); assert.equal(data.grass, '6'); assert.equal(data.currentExp, 10);
    const f = data.facilities[0]; assert.equal(f.id, '9007199254740994'); assert.equal(f.moduleType, 6);
    assert.equal(f.ranch.count, 1); assert.equal(f.ranch.shelves[0].canCollect, true);
    const a = f.ranch.animals[0]; assert.equal(a.id, 12); assert.equal(a.ranchId, '9007199254740995');
    assert.equal(a.slot, 2); assert.equal(a.canProduce, true); assert.equal(a.mutation.weightX10, 1234);
    assert.equal(a.nextAtMs, '1700000100000');
    for (const view of ['overview', 'facilities']) assert.equal((await h.request('GET /api/ranch', { query: { view } })).value.ok, true);
});

test('mobile ranch bag/tasks/friends/book DTOs use Android parser keys', async () => {
    const h = harness();
    const view = async view => (await h.request('GET /api/ranch', { query: { view } })).value.data;
    const bag = (await view('bag')).bag[0]; assert.equal(bag.uid, input.uid); assert.equal(bag.canSell, true); assert.equal(bag.sellPrices[0].count, '3');
    const task = (await view('tasks')).tasks[0]; assert.equal(task.id, '9007199254740996'); assert.equal(task.total, '2'); assert.equal(task.canClaim, false);
    const friend = (await view('friends')).friends[0]; assert.equal(friend.avatarUrl, '/avatar'); assert.equal(friend.canSteal, false);
    const book = (await view('illustrated')).book; assert.equal(book.normal.nextProgress, 8); assert.equal(book.giant.levels[0].score, '8');
    assert.equal(book.animals[0].giant.weightKg, 12.34);
    assert.equal(book.normal.canClaim, false); assert.equal(book.giant.levels[0].canClaim, false);
});

test('mobile ranch shop/cans/market DTOs carry real reward, price and balance', async () => {
    const h = harness();
    for (const [view, key] of [['shop', 'shop'], ['cans', 'canShop'], ['market', 'market']]) {
        const data = (await h.request('GET /api/ranch', { query: { view } })).value.data;
        const g = data[key].goods[0]; assert.equal(g.price.balance, '80'); assert.equal(g.available, false);
        if (view === 'market') { assert.equal(data.market.present, true); assert.deepEqual(data.market.shelves[0], { id: 3, name: '固定货架', sort: 2 }); }
        assert.equal(g.reward.count, view === 'market' ? '2' : '1'); assert.equal(g.price.count, view === 'market' ? '3' : '9');
    }
    for (const query of [{ view: 'mall' }, { hostGid: '99' }, { view: 'unknown' }, { view: 'shop', shopId: '999' }]) {
        const r = await h.request('GET /api/ranch', { query }); assert.equal(r.statusCode, 422); assert.equal(r.value.ok, false);
    }
});

test('sale quote binds account and exact parameters and executes once with expected rewards', async () => {
    const h = harness(); const signature = await h.quote();
    assert.equal((await h.execute(signature, { account: 'B' })).value.code, 'RANCH_QUOTE_INVALID');
    assert.equal((await h.execute(signature, { body: { ...input, count: 3, expected: { signature } } })).value.code, 'RANCH_QUOTE_INVALID');
    const r = await h.execute(signature); assert.equal(r.value.data.status, 'confirmed');
    assert.deepEqual(h.writes[0], { id: 'A', body: { action: 'sell', ...input, expectedRewards: [{ id: '1007', count: '6' }] } });
    assert.equal((await h.execute(signature)).value.code, 'RANCH_QUOTE_INVALID'); assert.equal(h.writes.length, 1);
});

test('sale rejects expired, changed stock, changed price, locked lot and unavailable scene', async () => {
    for (const change of [h => h.tick(30000), h => { h.state().items[0].count = '4'; }, h => { h.state().items[0].manualSellPrices[0].count = '4'; },
        h => { h.state().items[0].locked = true; }, h => { h.state().sceneReady = false; }]) {
        const h = harness(); const signature = await h.quote(); change(h);
        assert.equal((await h.execute(signature)).value.ok, false); assert.equal(h.writes.length, 0);
        assert.equal((await h.execute(signature)).value.ok, false);
    }
});

test('sale concurrent replay cannot submit a second mutation', async () => {
    const h = harness(); const signature = await h.quote();
    const results = await Promise.all([h.execute(signature), h.execute(signature)]);
    assert.equal(results.filter(r => r.value.ok).length, 1); assert.equal(h.writes.length, 1);
});

test('sale unknown provider result never fabricates confirmed and burns signature', async () => {
    for (const ranchAction of [async () => ({}), async () => ({ reply: { sellItems: [{ id: 'wrong' }] } }),
        async () => { throw new Error('fixed offline timeout'); }]) {
        const h = harness({ provider: { ranchAction } }); const signature = await h.quote();
        assert.equal((await h.execute(signature)).value.code, 'RANCH_RESULT_UNKNOWN');
        assert.equal((await h.execute(signature)).value.code, 'RANCH_QUOTE_INVALID');
    }
});

test('missing resources never masquerade as empty successful views', async () => {
    const h = harness({ provider: { getRanchResource: async () => null } });
    for (const view of ['tasks', 'friends', 'illustrated', 'shop', 'market']) {
        const r = await h.request('GET /api/ranch', { query: { view } });
        assert.equal(r.value.ok, false); assert.equal(r.value.code, 'RANCH_RESOURCE_INCOMPLETE');
    }
});

test('quote capacity is bounded and expiry is rechecked after asynchronous state read', async () => {
    const capped = harness({ maxQuotes: 1 }); await capped.quote();
    assert.equal((await capped.request('POST /api/ranch/:action/quote', { body: input })).statusCode, 429);
    capped.tick(30000); assert.ok(await capped.quote());
    let reads = 0; let h;
    h = harness({ provider: { getRanchStatus: async () => { if (++reads === 2) h.tick(30000); return h.state(); } } });
    const signature = await h.quote();
    assert.equal((await h.execute(signature)).value.code, 'RANCH_QUOTE_INVALID'); assert.equal(h.writes.length, 0);
});

test('unsupported/bulk sale and extra mutation arguments fail closed', async () => {
    const h = harness();
    for (const body of [{ all: true }, { ...input, count: '2' }, { ...input, hostGid: '99' }, { ...input, uid: 9007199254740992 }]) {
        assert.equal((await h.request('POST /api/ranch/:action/quote', { body })).value.code, 'RANCH_INVALID_INPUT');
    }
    assert.equal((await h.request('POST /api/ranch/:action/quote', { action: 'harvest' })).value.code, 'RANCH_ACTION_UNSUPPORTED');
    assert.equal((await h.request('POST /api/ranch/harvest')).value.code, 'RANCH_ACTION_UNSUPPORTED');
    assert.equal(h.writes.length, 0);
});
