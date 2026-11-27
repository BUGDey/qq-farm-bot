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
test('maple state reflects provider share capability and goods exchangeability', async () => { const f = fixture({ getSweetPotatoActivity: async () => ({ active: true, phase: 'active', canShare: true, coins: 12, offers: [{ id: 1, exchangeable: true }] }), operateSweetPotato: async () => ({ ok: true, changed: true, goodsId: 1, count: 1, cost: 10, coinBalance: 2, remaining: 0, items: [] }) }); const res = await f.invoke('get', '/api/activities/maple-market'); assert.equal(res.body.data.coinBalance, 12); assert.equal(res.body.data.canShare, true); assert.equal(res.body.data.goods[0].exchangeable, true); assert.equal((await f.invoke('post', '/api/activities/maple-market/exchange', { goodsId: 1, count: 1, expectedUnitPrice: 10 })).statusCode, 200); });
test('maple sell returns actual receipt plus authoritative post-sale balance', async () => { const f = fixture({ operateSweetPotato: async (id, action, p) => { assert.equal(action, 'sell'); assert.deepEqual(p, { count: 2, expectedUnitPrice: 8, gid: 9 }); return { ok: true, sold: 2, income: 16 }; }, getSweetPotatoActivity: async () => ({ active: true, coins: 90 }) }); const res = await f.invoke('post', '/api/activities/maple-market/friend-quotes/sell', { gid: 9, count: 2, expectedUnitPrice: 8 }); assert.equal(res.body.data.income, 16); assert.equal(res.body.data.coinBalance, 90); });
test('maple seed claim retains checked real reward count', async () => { const f = fixture({ operateSweetPotato: async () => ({ changed: true, count: 3 }) }); const res = await f.invoke('post', '/api/activities/maple-market/claim-seed'); assert.equal(res.body.data.data.seed.id, 20307); assert.equal(res.body.data.data.seed.count, 3); });
test('provider errors do not become success', async () => { const f = fixture({ getPetOverview: async () => { throw new Error('fixture failure'); } }); const res = await f.invoke('get', '/api/pets'); assert.equal(res.body.ok, false); assert.equal(res.body.error, 'fixture failure'); });
test('maple snapshot flattens contract fields and keeps quote/goods truthfulness', async () => {
  const f = fixture({ getSweetPotatoActivity: async () => ({ active: true, phase: 'active', startTime: 1795572000000, endTime: 1796831999000, serverTime: 1795600000000, seedClaimed: false, canClaimSeed: true, shared: false, canShare: true, commission: 5, commissionCount: 2, purchaseLogUnread: true, coins: 40, rules: ['每日可售'], offers: [{ id: 1, name: 'goods', description: '兑换说明', items: [{ id: 90004, count: 2 }, { id: 204013, count: 1 }], price: 30, limitType: 1, limitTimes: 3, remaining: 2, exchangeable: true }, { id: 2, name: 'sold', items: [], price: 10, limitType: 1, limitTimes: 1, remaining: 0, exchangeable: true }], quote: { gid: 9, basePrice: 100, boost: 10, unitPrice: 110, priceRateBp: 250, complete: true, tier: '高价', ownerName: 'owner', remaining: 4, canSell: true }, seeds: 3, honey: 8, sellableHoney: 6 }) });
  const data = (await f.invoke('get', '/api/activities/maple-market')).body.data;
  assert.equal(data.activityId, '2026111707');
  assert.equal(data.phase, 'active');
  assert.equal(data.coinBalance, 40);
  assert.equal(data.pendingCommissionCoin, 5);
  assert.equal(data.pendingCommissionCount, 2);
  assert.equal(data.canClaimCommission, true);
  assert.equal(data.quote.unitPrice, 110);
  assert.equal(data.quote.remainingQuota, 4);
  assert.equal(data.quote.priceRateBp, 250);
  assert.equal(data.goods[0].remaining, 2);
  assert.equal(data.goods[0].exchangeable, true);
  assert.equal(data.goods[0].items[0].id, 90004);
  assert.equal(data.goods[0].items[0].name.length > 0, true);
  // App 兑换页展示商品说明与奖励物品说明，接口需原样下发。
  assert.equal(data.goods[0].description, '兑换说明');
  assert.equal(String(data.goods[0].items[1].description || '').length > 0, true);
  assert.equal(data.goods[1].exchangeable, false);
  assert.equal(data.startTime, 1795572000000);
  assert.equal(data.endTime, 1796831999000);
  assert.equal(data.serverTime, 1795600000000);
  assert.equal(data.seedItemId, 20307);
  assert.equal(data.cropItemId, 1032);
  assert.equal(data.coinItemId, 1033);
  assert.deepEqual(data.rules, ['每日可售']);
  assert.equal(data.seedStock, 3);
  assert.equal(data.cropStock, 8);
  assert.equal(data.sellableCropStock, 6);
});
test('maple phase follows service value and falls back only when missing', async () => {
  const upcoming = fixture({ getSweetPotatoActivity: async () => ({ active: true, phase: 'upcoming', commission: 9, commissionCount: 1 }) });
  const u = (await upcoming.invoke('get', '/api/activities/maple-market')).body.data;
  assert.equal(u.phase, 'upcoming'); assert.equal(u.canClaimCommission, false);
  const ended = fixture({ getSweetPotatoActivity: async () => ({ active: false, phase: 'ended', commission: 9 }) });
  assert.equal((await ended.invoke('get', '/api/activities/maple-market')).body.data.phase, 'ended');
  const settled = fixture({ getSweetPotatoActivity: async () => ({ active: true, settlement: true, commission: 1 }) });
  const s = (await settled.invoke('get', '/api/activities/maple-market')).body.data;
  assert.equal(s.phase, 'settlement'); assert.equal(s.canClaimCommission, true);
  const missing = fixture({ getSweetPotatoActivity: async () => ({ active: false }) });
  const m = (await missing.invoke('get', '/api/activities/maple-market')).body.data;
  assert.equal(m.phase, 'unavailable'); assert.equal(m.quote, null); assert.deepEqual(m.goods, []); assert.deepEqual(m.rules, []);
  assert.equal(m.startTime, 1795572000000); assert.equal(m.endTime, 1796831999000);
});
test('maple claim-seed maps confirmed and skipped receipts', async () => {
  const f = fixture({ operateSweetPotato: async (id, action, params) => { assert.equal(action, 'claim'); assert.deepEqual(params, {}); return { ok: true, changed: true, count: 3 }; } });
  const c = (await f.invoke('post', '/api/activities/maple-market/claim-seed')).body.data;
  assert.equal(c.status, 'confirmed'); assert.deepEqual(c.data, { activityId: '2026111707', seed: { id: 20307, count: 3, name: '红薯种子' } });
  const skipped = fixture({ operateSweetPotato: async () => ({ ok: true, changed: false, message: '当前无可领取种子' }) });
  const s = (await skipped.invoke('post', '/api/activities/maple-market/claim-seed')).body.data;
  assert.equal(s.status, 'skipped'); assert.equal(s.data, null); assert.equal(s.message, '当前无可领取种子');
});
test('maple share-boost returns receipt and a null seed when absent', async () => {
  const f = fixture({ operateSweetPotato: async (id, action, params) => { assert.equal(action, 'share'); assert.deepEqual(params, {}); return { ok: true, changed: true, boost: 20, finalPrice: 120, priceRateBp: 200, seed: { id: 20307, count: 1 } }; } });
  const d = (await f.invoke('post', '/api/activities/maple-market/share-boost')).body.data;
  assert.equal(d.status, 'confirmed'); assert.equal(d.data.boost, 20); assert.equal(d.data.finalPrice, 120); assert.equal(d.data.priceRateBp, 200); assert.deepEqual(d.data.seed, { id: 20307, count: 1 });
  const noSeed = fixture({ operateSweetPotato: async () => ({ ok: true, changed: true, boost: 5, finalPrice: 105, priceRateBp: 0 }) });
  const n = (await noSeed.invoke('post', '/api/activities/maple-market/share-boost')).body.data;
  assert.equal(n.status, 'confirmed'); assert.equal(n.data.seed, null); assert.equal(n.data.boost, 5);
  const skipped = fixture({ operateSweetPotato: async () => ({ ok: true, changed: false, message: '今日已分享' }) });
  const s = (await skipped.invoke('post', '/api/activities/maple-market/share-boost')).body.data;
  assert.equal(s.status, 'skipped'); assert.equal(s.data, null); assert.equal(s.message, '今日已分享');
});
test('maple claim-commission maps confirmed and skipped receipts', async () => {
  const f = fixture({ operateSweetPotato: async (id, action, params) => { assert.equal(action, 'commission'); assert.deepEqual(params, {}); return { ok: true, changed: true, claimedCoin: 12, claimedCount: 2, coinBalance: 52 }; } });
  const d = (await f.invoke('post', '/api/activities/maple-market/claim-commission')).body.data;
  assert.equal(d.status, 'confirmed'); assert.equal(d.data.activityId, '2026111707'); assert.equal(d.data.claimedCoin, 12); assert.equal(d.data.claimedCount, 2); assert.equal(d.data.coinBalance, 52);
  const skipped = fixture({ operateSweetPotato: async () => ({ ok: true, changed: false, message: '当前没有可领取的小铺提成' }) });
  const s = (await skipped.invoke('post', '/api/activities/maple-market/claim-commission')).body.data;
  assert.equal(s.status, 'skipped'); assert.equal(s.data, null); assert.equal(s.message, '当前没有可领取的小铺提成');
});
test('maple exchange passes verified params and normalizes granted items', async () => {
  let args; const f = fixture({ operateSweetPotato: async (...a) => { args = a; return { ok: true, changed: true, goodsId: 2, count: 3, cost: 90, coinBalance: 10, remaining: 1, items: [{ id: 101627, count: 1 }] }; } });
  const d = (await f.invoke('post', '/api/activities/maple-market/exchange', { goodsId: 2, count: 3, expectedUnitPrice: 30 })).body.data;
  assert.deepEqual(args, ['a', 'exchange', { goodsId: 2, count: 3, expectedUnitPrice: 30 }]);
  assert.equal(d.goodsId, 2); assert.equal(d.count, 3); assert.equal(d.cost, 90); assert.equal(d.coinBalance, 10); assert.equal(d.remaining, 1); assert.equal(d.refreshRequired, true);
  assert.equal(d.items[0].id, 101627); assert.equal(d.items[0].count, 1); assert.equal(typeof d.items[0].name, 'string'); assert.equal(d.items[0].name.length > 0, true);
});
test('maple exchange rejects non-positive params before provider mutation', async () => {
  let called = false; const f = fixture({ operateSweetPotato: () => { called = true; } });
  for (const body of [{ goodsId: 0, count: 1, expectedUnitPrice: 1 }, { goodsId: 1, count: -1, expectedUnitPrice: 1 }, { goodsId: 1, count: 1, expectedUnitPrice: 0 }]) assert.equal((await f.invoke('post', '/api/activities/maple-market/exchange', body)).statusCode, 400);
  assert.equal(called, false);
});
test('maple purchase-log transmits service order without resorting', async () => {
  const f = fixture({ operateSweetPotato: async (id, action, params) => { assert.equal(action, 'records'); assert.deepEqual(params, {}); return { ok: true, records: [{ timestamp: 3, sellerGid: '9', sellerName: 'b', sellerAvatar: 'ba', sellerLevel: 4, soldCount: 1, income: 2, commission: 0 }, { timestamp: 1, sellerGid: '8', sellerName: 'a', soldCount: 2, income: 4, commission: 1 }] }; } });
  const d = (await f.invoke('get', '/api/activities/maple-market/purchase-log')).body.data;
  assert.deepEqual(d.records.map(r => r.timestamp), [3, 1]);
  assert.deepEqual(d.records[0], { timestamp: 3, sellerGid: '9', sellerName: 'b', sellerAvatar: 'ba', sellerLevel: 4, soldCount: 1, income: 2, commission: 0 });
  assert.equal(d.records[1].sellerAvatar, ''); assert.equal(d.records[1].commission, 1);
});
test('maple sell prefers receipt balance over a second read', async () => {
  let reads = 0; const f = fixture({ operateSweetPotato: async () => ({ ok: true, changed: true, sold: 1, unitPrice: 9, income: 9, coinBalance: 42, remainingQuota: 4 }), getSweetPotatoActivity: async () => { reads += 1; return { active: true, coins: 1 }; } });
  const d = (await f.invoke('post', '/api/activities/maple-market/sell', { count: 1, expectedUnitPrice: 9 })).body.data;
  assert.equal(d.coinBalance, 42); assert.equal(d.remainingQuota, 4); assert.equal(d.unitPrice, 9); assert.equal(d.refreshRequired, true); assert.equal(reads, 0);
});
test('maple provider errors map to documented statuses and keep messages', async () => {
  const cases = [['报价已变化，请刷新', 409], ['操作结果待核对，请刷新活动状态', 409], ['数量或价格无效', 400], ['以薯换福当前不可用', 503], ['余额不足，无法兑换', 409]];
  for (const [message, status] of cases) {
    const f = fixture({ operateSweetPotato: async () => { throw new Error(message); } });
    const res = await f.invoke('post', '/api/activities/maple-market/claim-seed');
    assert.equal(res.statusCode, status); assert.equal(res.body.ok, false); assert.equal(res.body.error, message);
  }
});
