'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerMobileCatalogCompatRoutes, petSnapshot, calendarSnapshot, mallCatalog, shareSnapshot, milkSnapshot } = require('../src/controllers/mobile-catalog-compat');
const pb = require('protobufjs');
const encodedItem = (id, count) => pb.Writer.create().uint32(8).int64(id).uint32(16).int64(count).finish();
function fixture(provider = {}, permitted = true) {
  const routes = new Map(); const calls = [];
  const app = Object.fromEntries(['get', 'post'].map(method => [method, (path, handler) => routes.set(`${method} ${path}`, handler)]));
  registerMobileCatalogCompatRoutes({ app, provider: { getStatus: () => ({ connection: { connected: true }, status: { gold: 100, coupon: 20 } }), ...provider }, accountAccess: { getAccountIdFromRequest: req => req.headers['x-account-id'], canAccessAccount: () => permitted }, sendProviderError: (res, error) => res.status(500).json({ ok: false, error: error.message }) });
  const invoke = async (method, path, body = {}, params = {}, header = 'a') => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    const handler = routes.get(`${method} ${path}`); assert.ok(handler, `${method} ${path} exists`);
    await handler({ headers: { 'x-account-id': header }, body, params, query: {} }, res); return res;
  };
  return { invoke, calls, routes };
}
const goods = () => [{ goods_id: 7, name: 'fixture', enabled: true, price: encodedItem(1002, 2), item_ids: [encodedItem(90004, 1)] }];
test('pet DTO matches Kotlin active and duration keys without inventing ownership', () => {
  const raw = petSnapshot({ dogs: [{ id: 1, deployed: true, owned: true, desc: 'skill' }], deployedId: 1, foodSeconds: 123, protectSeconds: 999 });
  assert.equal(raw.dogs[0].active, true); assert.equal(raw.dogs[0].skillDescription, 'skill'); assert.equal(raw.remainingDuration, 123); assert.equal(raw.maxProtectDuration, 999);
});
test('calendar preserves real term statuses and disables unsupported quiz', () => {
  const raw = calendarSnapshot({ nowTime: 10, currentTerm: { id: 2 }, terms: [{ id: 2, status: 3, title: 'term', claimable: false, rewards: [{ itemId: 1001, count: 2 }] }] });
  assert.equal(raw.events[0].directClaimed, true); assert.equal(raw.events[0].canAnswer, false); assert.deepEqual(raw.seasons, []); assert.equal(raw.events[0].rewards[0].id, 1001); assert.equal(raw.serverTime, 10);
});
test('malformed calendar never becomes zero success', () => assert.throws(() => calendarSnapshot({}), /未下发/));
test('all compatible routes enforce account access before provider', async () => {
  let called = false; const f = fixture({ getPetOverview() { called = true; } }, false);
  for (const [key] of f.routes) { const split = key.indexOf(' '); const res = await f.invoke(key.slice(0, split), key.slice(split + 1)); assert.equal(res.statusCode, 403); }
  assert.equal(called, false);
});
test('missing account and disconnected account fail explicitly', async () => {
  assert.equal((await fixture().invoke('get', '/api/pets', {}, {}, '')).statusCode, 400);
  assert.equal((await fixture({ getStatus: () => ({}) }).invoke('get', '/api/pets')).statusCode, 409);
});
test('pet operation refreshes authoritative snapshot', async () => {
  const events = []; const f = fixture({ deployDog: async (...args) => { events.push(args); return { ok: true }; }, getPetOverview: async () => { events.push('read'); return { dogs: [], deployedId: 2 }; } });
  const res = await f.invoke('post', '/api/pets/deploy', { dogId: 2 }); assert.deepEqual(events, [['a', 2], 'read']); assert.equal(res.body.data.activeDogId, 2);
});
test('negative feed count is rejected without provider mutation', async () => {
  let called = false; const f = fixture({ feedDog: () => { called = true; } }); assert.equal((await f.invoke('post', '/api/pets/food/use', { itemId: 90004, count: -1 })).statusCode, 400); assert.equal(called, false);
});
test('mall binary price and rewards become Kotlin objects', () => { const c = mallCatalog(goods(), { status: { coupon: 20 } }); assert.equal(c.goods[0].price.id, 1002); assert.equal(c.goods[0].price.count, 2); assert.equal(c.goods[0].rewards[0].id, 90004); assert.equal(c.goods[0].purchasable, true); });
test('mall refuses changed expected price before purchase', async () => { let called = false; const f = fixture({ getMallGoods: async () => goods(), buyMallGoods() { called = true; } }); const res = await f.invoke('post', '/api/game-mall/purchase', { goodsId: 7, count: 1, expectedPrice: { id: 1002, count: 3, rewards: [{ id: 90004, count: 1 }] } }); assert.equal(res.statusCode, 409); assert.equal(called, false); });
test('mall purchase explicitly disables legacy fake-share fallback', async () => { let args; const f = fixture({ getMallGoods: async () => goods(), buyMallGoods: async (...input) => { args = input; return { goods_id: 7, count: 1 }; } }); const res = await f.invoke('post', '/api/game-mall/purchase', { goodsId: 7, count: 1, expectedPrice: { id: 1002, count: 2, rewards: [{ id: 90004, count: 1 }] } }); assert.equal(res.body.ok, true); assert.deepEqual(args, ['a', 7, 1, { allowShareFallback: false }]); assert.equal(res.body.data.refreshRequired, true); });
test('diamond purchases remain unavailable', () => { const g = goods()[0]; g.price = encodedItem(1004, 1); assert.equal(mallCatalog([g], {}).goods[0].purchasable, false); });
test('mystery refuses stale or missing offer without purchase', async () => { let called = false; const f = fixture({ getMysteryShop: async () => ({ active: true, npcId: 1, currencyId: 1002, price: 2, itemId: 9, itemCount: 1 }), buyMysteryShopGoods() { called = true; } }); assert.equal((await f.invoke('post', '/api/mystery-shop/purchase', { npcId: 1 })).statusCode, 409); assert.equal(called, false); });
test('quiz and share actions explicitly fail rather than empty success', async () => { const f = fixture(); assert.equal((await f.invoke('post', '/api/solar-calendar/answer')).statusCode, 501); assert.equal((await f.invoke('post', '/api/activities/milk-tea/share')).statusCode, 501); assert.equal((await f.invoke('post', '/api/activities/share-reward/:activityId/share')).statusCode, 501); });
test('share DTO disables reporting while preserving claim state', () => { const s = shareSnapshot({ activityId: 12, active: true, currentScore: 4, daily: { rewardClaimed: false, firstShareAwarded: false }, milestones: [{ state: 2, threshold: 3 }] }); assert.equal(s.canShare, false); assert.equal(s.canClaimDaily, true); assert.equal(s.canClaimMilestones, true); });
test('milk DTO adapts currencies and explicitly reflects settled phase', () => { const s = milkSnapshot({ phase: 'settling', balances: [{ id: '1041', count: '9' }], rules: 'a\nb', goods: [] }); assert.equal(s.active, true); assert.equal(s.settling, true); assert.equal(s.balances['1041'], '9'); assert.deepEqual(s.rules, ['a', 'b']); assert.equal(s.actionAvailability.craft, false); });
test('seed purchase resolves real shop price and retains real get_items', async () => { let args; const f = fixture({ getShopInfo: async (id, shop) => { assert.equal(shop, 2); return { goods_list: [{ id: 3, unlocked: true, price: 10 }] }; }, buyGoods: async (...input) => { args = input; return { get_items: [{ id: 20001, count: 2 }] }; } }); const res = await f.invoke('post', '/api/seeds/purchase', { goodsId: 3, count: 2 }); assert.deepEqual(args, ['a', 3, 2, 10]); assert.equal(res.body.data.get_items[0].id, 20001); });
test('ranch activity directory reads actual ranch resource', async () => { const f = fixture({ getRanchResource: async (id, view) => { assert.equal(view, 'activity'); return { activities: [], message: 'none registered' }; } }); const res = await f.invoke('get', '/api/activity-center/ranch-activities'); assert.deepEqual(res.body.data.activities, []); assert.equal(res.body.data.message, 'none registered'); });
test('milk exchange checks stale costs before mutation', async () => { let called = false; const f = fixture({ getMilkTea: async () => ({ goods: [{ id: '9', costs: [{ id: 1041, count: 3 }] }] }), operateMilkTea: () => { called = true; } }); const res = await f.invoke('post', '/api/activities/milk-tea/exchange', { goodsId: 9, count: 1, expectedCosts: [{ id: 1041, count: 2 }] }); assert.equal(res.statusCode, 409); assert.equal(called, false); });
test('milk exchange sends verified cost offer and normalized quantity', async () => { let args; const f = fixture({ getMilkTea: async () => ({ goods: [{ id: '9', costs: [{ id: 1041, count: 3 }] }] }), operateMilkTea: async (...a) => { args = a; return { ok: true }; } }); const res = await f.invoke('post', '/api/activities/milk-tea/exchange', { goodsId: 9, count: 2, expectedCosts: [{ id: 1041, count: 3 }] }); assert.equal(res.body.ok, true); assert.deepEqual(args, ['a', 'buy', { goodsId: 9, count: 2 }]); });
test('milk upgrade rejects stale level and malformed hire toggle', async () => { const f = fixture({ getMilkTea: async () => ({ summary: { level: 4 } }) }); assert.equal((await f.invoke('post', '/api/activities/milk-tea/upgrade', { expectedLevel: 3 })).statusCode, 409); assert.equal((await f.invoke('post', '/api/activities/milk-tea/hireSetting', { disabled: 'false' })).statusCode, 400); });
test('unsupported qixi greeting never calls random greeting provider', async () => { let called = false; const f = fixture({ sendQixiSachet: () => { called = true; } }); assert.equal((await f.invoke('post', '/api/activity-center/qixi/gift', { friendGid: '9', messageTextId: 15 })).statusCode, 501); assert.equal(called, false); });
test('maple state disables unsupported exchange and share capabilities', async () => { const f = fixture({ getSweetPotatoActivity: async () => ({ active: true, coins: 12, offers: [{ id: 1, exchangeable: true }] }) }); const res = await f.invoke('get', '/api/activities/maple-market'); assert.equal(res.body.data.coinBalance, 12); assert.equal(res.body.data.canShare, false); assert.equal(res.body.data.goods[0].exchangeable, false); assert.equal((await f.invoke('post', '/api/activities/maple-market/exchange')).statusCode, 501); });
test('maple sell returns actual receipt plus authoritative post-sale balance', async () => { const f = fixture({ operateSweetPotato: async (id, action, p) => { assert.equal(action, 'sell'); assert.deepEqual(p, { count: 2, expectedUnitPrice: 8, gid: 9 }); return { ok: true, sold: 2, income: 16 }; }, getSweetPotatoActivity: async () => ({ active: true, coins: 90 }) }); const res = await f.invoke('post', '/api/activities/maple-market/friend-quotes/sell', { gid: 9, count: 2, expectedUnitPrice: 8 }); assert.equal(res.body.data.income, 16); assert.equal(res.body.data.coinBalance, 90); });
test('maple seed claim retains checked real reward count', async () => { const f = fixture({ operateSweetPotato: async () => ({ changed: true, count: 3 }) }); const res = await f.invoke('post', '/api/activities/maple-market/claim-seed'); assert.equal(res.body.data.data.seed.id, 20307); assert.equal(res.body.data.data.seed.count, 3); });
test('provider errors do not become success', async () => { const f = fixture({ getPetOverview: async () => { throw new Error('fixture failure'); } }); const res = await f.invoke('get', '/api/pets'); assert.equal(res.body.ok, false); assert.equal(res.body.error, 'fixture failure'); });
