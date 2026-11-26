const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const configDir = path.join(__dirname, '..', 'src', 'gameConfig');
const activityDir = path.join(__dirname, '..', 'src', 'activity-data');

const itemInfo = require(path.join(configDir, 'ItemInfo.json'));
const plant = require(path.join(configDir, 'Plant.json'));
const illustrated = require(path.join(configDir, 'Illustrated.json'));
const mapleMarket = require(path.join(activityDir, 'maple-market-20261125.json'));

// 以薯换福（红薯）活动依赖的物品：蜜薯、福气币、红薯种子、红薯、黄金·红薯、福气金豆礼包、七彩花弦
const MAPLE_ITEMS = new Map([
  [1032, '蜜薯'],
  [1033, '福气币'],
  [20307, '红薯种子'],
  [40307, '红薯'],
  [1040307, '黄金·红薯'],
  [101627, '福气金豆礼包'],
  [204013, '七彩花弦'],
]);

test('ItemInfo.json carries every maple-market item with the expected name', () => {
  const byId = new Map(itemInfo.map(entry => [entry.id, entry]));
  for (const [id, name] of MAPLE_ITEMS) {
    const entry = byId.get(id);
    assert.ok(entry, `ItemInfo.json 缺少 id ${id}`);
    assert.equal(entry.name, name, `id ${id} 的名称不匹配`);
    assert.equal(typeof entry.icon_res === 'string' || entry.icon_res === null, true);
  }
  // 种子/果实需要资产名，活动商品需要展示页签
  assert.equal(byId.get(20307).asset_name, 'Crop_307');
  assert.equal(byId.get(40307).asset_name, 'Crop_307');
  assert.equal(byId.get(1040307).asset_name, 'gold/Crop_307');
  assert.equal(byId.get(20307).activity_id, 2026110708);
});

test('gameConfig.getItemById resolves every maple-market item name', () => {
  const { getItemById } = require('../src/config/gameConfig');
  for (const [id, name] of MAPLE_ITEMS) {
    const item = getItemById(id);
    assert.ok(item, `getItemById(${id}) 返回空`);
    assert.equal(item.name, name, `getItemById(${id}) 名称不匹配`);
  }
});

test('Plant.json links 红薯种子 20307 to 红薯 40307 and the golden mutant', () => {
  const bySeedId = new Map(plant.map(entry => [entry.seed_id, entry]));
  const crop = plant.find(entry => entry.id === 1020307);
  assert.ok(crop, 'Plant.json 缺少 1020307 红薯');
  assert.equal(crop.seed_id, 20307);
  assert.equal(crop.fruit.id, 40307);
  assert.equal(crop.name, '红薯');
  assert.equal(crop.fruit.count, 48);
  assert.equal(crop.mutant_effect_plant, '5:1120307:1');
  assert.equal(bySeedId.get(20307), crop);

  const golden = plant.find(entry => entry.id === 1120307);
  assert.ok(golden, 'Plant.json 缺少 1120307 黄金·红薯');
  assert.equal(golden.name, '黄金·红薯');
  assert.equal(golden.fruit.id, 1040307);
  assert.equal(golden.seed_id, null);
  assert.equal(golden.mutant_effect_plant, null);

  const { getPlantById, getPlantByFruitId } = require('../src/config/gameConfig');
  const loaded = getPlantById(1020307);
  assert.ok(loaded, 'getPlantById(1020307) 返回空');
  assert.equal(loaded.seed_id, 20307);
  assert.equal(loaded.fruit.id, 40307);
  assert.equal(getPlantByFruitId(40307).id, 1020307);
});

test('patched JSON files stay valid and grew by the maple-market entries', () => {
  assert.ok(Array.isArray(itemInfo));
  assert.ok(Array.isArray(plant));
  assert.ok(Array.isArray(illustrated));
  assert.ok(itemInfo.length >= 1081, `ItemInfo.json 条目数 ${itemInfo.length} 少于预期`);
  assert.ok(plant.length >= 319, `Plant.json 条目数 ${plant.length} 少于预期`);
  assert.ok(illustrated.length >= 322, `Illustrated.json 条目数 ${illustrated.length} 少于预期`);

  for (const id of MAPLE_ITEMS.keys()) {
    assert.ok(itemInfo.some(entry => entry.id === id), `ItemInfo.json 缺少 id ${id}`);
  }
  assert.equal(itemInfo.at(-1).id, 204013);

  const normal = illustrated.find(entry => entry.id === 40307001);
  assert.ok(normal, 'Illustrated.json 缺少 40307001');
  assert.equal(normal.illustrated_type, '普通图鉴');
  assert.equal(normal.param, 40307);
  assert.equal(normal.sort, 20037);

  const mutant = illustrated.find(entry => entry.id === 1040307001);
  assert.ok(mutant, 'Illustrated.json 缺少 1040307001');
  assert.equal(mutant.illustrated_type, '超变图鉴');
  assert.equal(mutant.param, 1040307);
  assert.equal(mutant.sort, 20037);
});

test('maple-market activity data exposes goods 1..10 and resolvable rewards', () => {
  assert.equal(mapleMarket.groupId, '2026111707');
  assert.equal(mapleMarket.activityId, '2026111708');
  assert.equal(mapleMarket.seedItemId, 20307);
  assert.equal(mapleMarket.cropItemId, 1032);
  assert.equal(mapleMarket.coinItemId, 1033);
  assert.deepEqual(mapleMarket.priceTiers.map(tier => tier.name), ['普通', '高价', '超高价']);
  for (const tier of mapleMarket.priceTiers) {
    assert.ok(tier.min < tier.max, `${tier.name} 价格区间无效`);
  }

  assert.deepEqual(mapleMarket.goods.map(goods => goods.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const itemIds = new Set(itemInfo.map(entry => entry.id));
  for (const goods of mapleMarket.goods) {
    assert.ok(Array.isArray(goods.items) && goods.items.length > 0, `商品 ${goods.id} 没有奖励项`);
    for (const item of goods.items) {
      assert.ok(itemIds.has(item.id), `商品 ${goods.id} 的奖励 id ${item.id} 不在 ItemInfo.json 中`);
      assert.ok(Number.isInteger(item.count) && item.count > 0);
    }
  }
});