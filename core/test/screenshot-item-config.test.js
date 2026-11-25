const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { getItemById, getItemImageById, getPlantBySeedId, getPlantByFruitId } = require('../src/config/gameConfig');
const sources = require('../src/gameConfig/seed_images_named/screenshot-item-sources.json');
const imageRoot = path.join(__dirname, '../src/gameConfig/seed_images_named');

test('screenshot items resolve names and their exact official PNG assets', () => {
  for (const source of sources.items) {
    assert.equal(getItemById(source.id)?.name, source.name);
    assert.equal(getItemImageById(source.id), source.id === 20307
      ? '/activity/sweet-potato/seed.png' : `/game-config/seed_images_named/${source.file}`);
    const bytes = fs.readFileSync(path.join(imageRoot, source.file));
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), source.sha256);
    assert.match(source.url, /^https:\/\/cdn-resource\.nqf\.qq\.com\/release\/remote\/plant\/native\//);
  }
});

test('flower supplements retain official relationships, levels, phases and golden item types', () => {
  const ranchItems = require('../src/gameConfig/RanchConfig.json').MCItemInfo;
  for (const [seedId, fruitId, goldId, name] of [[26038, 46038, 1046038, '款冬花'], [26084, 46084, 1046084, '山茶花']]) {
    assert.equal(ranchItems.find(item => item.id === fruitId)?.name, name, 'local official name evidence');
    const plant = getPlantBySeedId(seedId);
    assert.equal(plant?.fruit.id, fruitId);
    assert.equal(plant?.fruit.count, 48);
    assert.equal(plant?.exp, 1680);
    assert.equal(plant?.grow_phases, '种子:8640;发芽:8640;小叶子:8640;大叶子:8640;初熟:8640;成熟:0;');
    assert.equal(getItemById(seedId)?.level, 41);
    assert.equal(getItemById(fruitId)?.type, 6);
    assert.equal(getPlantByFruitId(goldId)?.seed_id, null);
    assert.equal(getPlantByFruitId(goldId)?.fruit.count, 10);
    assert.equal(getItemById(goldId)?.type, 17);
  }
  const sweetPotato = getPlantBySeedId(20307);
  assert.equal(sweetPotato?.id, 1020307);
  assert.equal(sweetPotato?.fruit.id, 40307);
  assert.equal(sweetPotato?.fruit.count, 48);
  assert.equal(sweetPotato?.size, 1);
  assert.equal(sweetPotato?.exp, 1440);
});

test('animal collection point and mutant icons exist in host without a plugin provider', () => {
  assert.equal(getItemById(3003)?.name, '动物普通收藏点');
  assert.equal(decodeURI(getItemImageById(3003)), '/game-config/seed_images_named/3003_动物普通收藏点.png');
  for (const file of ['3003_动物普通收藏点.png', 'mutant/naicha.png', 'mutant/butterfly.png']) {
    const host = fs.readFileSync(path.join(imageRoot, file));
    const plugin = fs.readFileSync(path.join(__dirname, '../plugins/material-plugin/assets/seed_images_named', file));
    assert.deepEqual(host, plugin, file);
  }
});
