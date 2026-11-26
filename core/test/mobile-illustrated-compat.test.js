const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function load(file, mocks) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers', file), 'utf8'), {
    module, exports: module.exports, Date, Number, Array,
    require: name => { if (!(name in mocks)) throw new Error(name); return mocks[name]; },
  });
  return module.exports;
}
const helpers = {
  buildIllustratedItem: item => ({ seedId: item.seed_id, illustratedTier: 1, name: 'crop', seedLevel: 3 }),
  sortIllustratedItems: items => items,
  getUserLevel: () => 9,
  summarizeIllustratedItems: items => ({ total: items.length }),
  getSeedShopGoodsMap: async () => new Map([[22, { goodsId: 33, price: 44 }]]),
};
const compat = load('mobile-illustrated-compat.js', {
  './admin-illustrated-helpers': helpers,
  '../config/gameConfig': { getPlantByFruitId: () => ({ seed_id: 22 }) },
});
function fixture() {
  const handlers = {}; const calls = [];
  const app = { get: (p, fn) => { handlers['GET ' + p] = fn; }, post: (p, fn) => { handlers['POST ' + p] = fn; } };
  const provider = { getIllustratedList: async (id, refresh, type) => {
    calls.push([id, type]); return { items: [{ seed_id: type === 1 ? 11 : 12, reward_score: 8 }], current_score: 50, next_score: 100 };
  } };
  const routes = load('admin-illustrated-routes.js', {
    './admin-illustrated-helpers': helpers,
    './admin-illustrated-purchase-routes': { registerAdminIllustratedPurchaseRoutes() {} },
    '../services/nongme-plant-data': { getNongmePlantData: async () => ({ byFruitId: new Map() }) },
    './mobile-illustrated-compat': compat,
  });
  routes.registerAdminIllustratedRoutes({ app, provider,
    adminLogger: { info() {}, error() {} },
    getAccountIdFromRequest: req => req.id, canAccessAccount: req => req.allowed !== false,
    sendProviderError: (res, err) => res.status(502).json({ error: err.message }),
  });
  const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
  return { handlers, calls, res };
}
test('App gets both books with real seed offer while web payload remains available', async () => {
  const { handlers, calls, res } = fixture();
  await handlers['GET /api/illustrated']({ id: 'a', query: {} }, res);
  assert.equal(res.code, 200);
  assert.deepEqual(calls, [['a', 1], ['a', 2]]);
  assert.equal(res.data.data.items[0].seedId, 11);
  assert.equal(res.data.data.crop.items[0].shopSeed.seedId, 22);
  assert.equal(res.data.data.mutant.type, 2);
  assert.equal(res.data.data.crop.claimable, false);
});
test('explicit web tab fetches only requested book and keeps original shape', async () => {
  const { handlers, calls, res } = fixture();
  await handlers['GET /api/illustrated']({ id: 'a', query: { illustrated_type: '2' } }, res);
  assert.deepEqual(calls, [['a', 2]]);
  assert.equal(res.data.data.crop, undefined);
  assert.equal(res.data.data.items[0].seedId, 12);
});
test('unauthorized reads never reach provider and claim never performs all-book mutation', async () => {
  const { handlers, calls, res } = fixture();
  await handlers['GET /api/illustrated']({ id: 'a', allowed: false, query: {} }, res);
  assert.equal(res.code, 403); assert.equal(calls.length, 0);
  handlers['POST /api/illustrated/claim']({ id: 'a', body: { type: 1 } }, res);
  assert.equal(res.code, 409); assert.equal(res.data.errorType, 'ILLUSTRATED_CLAIM_UNSUPPORTED');
  assert.equal(calls.length, 0);
});
