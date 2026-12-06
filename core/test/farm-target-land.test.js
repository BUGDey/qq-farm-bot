const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { registerAdminFarmOperationRoutes } = require('../src/controllers/admin-farm-operation-routes');

const source = fs.readFileSync(require.resolve('../src/services/farming-orchestrator'), 'utf8');

function serviceFixture({ lands = [{ id: 1 }, { id: 2 }, { id: 3 }], analysis: patch = {}, failure } = {}) {
  const rpc = [];
  const sideEffects = [];
  const stats = [];
  const analysis = {
    harvestable: [8], needWater: [8], needWeed: [8], needBug: [8], needGoldenBug: [],
    growing: [9], empty: [10], dead: [11], unlockable: [2], upgradable: [1, 3], ...patch,
  };
  const write = name => async (...args) => {
    rpc.push([name, ...args]);
    if (failure) throw failure;
    return { land: { id: args[0], level: 2 } };
  };
  const deps = {
    '../config/config': { CONFIG: {} },
    '../utils/network': { getUserState: () => ({ gid: 1 }), isConnected: () => true, networkEvents: { emit() {}, on() {}, removeListener() {} } },
    '../utils/utils': { toNum: Number, log() {}, logWarn() {}, randomDelay: async () => {} },
    '../models/store': { isAutomationOn: () => true, getAutomation: () => ({}), getPrioritize2x2Crops: () => false },
    './stats': { recordOperation: (...args) => stats.push(args) },
    './scheduler': { createScheduler: () => ({ setTimeoutTask() {}, clearAll() {} }) },
    './farm-api': {
      getAllLands: async () => { rpc.push(['getAllLands']); return { lands }; },
      unlockLand: write('unlockLand'), upgradeLand: write('upgradeLand'), harvest: write('harvest'), farming: write('farming'),
    },
    './farm-land-analyzer': { analyzeLands: () => analysis, resolveRemovableHarvestedLands: async () => { sideEffects.push('remove'); return {}; } },
    './farm-fertilizer': { runFertilizerByConfig: async () => { sideEffects.push('fertilize'); return {}; } },
    './planting-service': { autoPlantEmptyLands: async () => { sideEffects.push('plant'); return {}; } },
    './farm-scheduler': { startFertilizerBuyCheckTimer() {}, stopFertilizerBuyCheckTimer() {} },
    './warehouse': { sellAllFruits: async () => sideEffects.push('sell') },
    './cheat-detect': { recordOwnMaturityHistory: () => sideEffects.push('maturity') },
    './capital-mode': { prepareForFarmOperation: async () => sideEffects.push('capital'), handleFarmHarvested: () => sideEffects.push('capital-harvest') },
  };
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    require(name) {
      assert.ok(Object.hasOwn(deps, name), `Unexpected dependency ${name}`);
      return deps[name];
    },
  }, { filename: 'farming-orchestrator.js' });
  return { ...mod.exports, rpc, sideEffects, stats };
}

test('targeted upgrade writes exactly the selected land and bypasses all other farm work', async () => {
  const f = serviceFixture();
  const result = await f.runFarmOperation('upgrade', 3);
  assert.equal(result.hadWork, true);
  assert.deepEqual(Array.from(result.actions), ['升级土地#3']);
  assert.deepEqual(f.rpc, [['getAllLands'], ['upgradeLand', 3]]);
  assert.deepEqual(f.stats, [['upgrade', 1]]);
  assert.deepEqual(f.sideEffects, []);
});

test('targeted unlock uses the existing RPC without upgrading the newly unlocked land again', async () => {
  const f = serviceFixture();
  const result = await f.runFarmOperation('upgrade', 2);
  assert.deepEqual(Array.from(result.actions), ['解锁土地#2']);
  assert.deepEqual(f.rpc, [['getAllLands'], ['unlockLand', 2, false]]);
  assert.deepEqual(f.sideEffects, []);
  assert.deepEqual(f.stats, []);
});

test('invalid targets and targets on other operations are rejected before any RPC', async () => {
  for (const landId of [null, '', '3', true, false, 0, -1, 1.5, NaN, Infinity, {}, [3], Number.MAX_SAFE_INTEGER + 1]) {
    const f = serviceFixture();
    await assert.rejects(f.runFarmOperation('upgrade', landId), { code: 'INVALID_LAND_ID' });
    assert.deepEqual(f.rpc, []);
    assert.deepEqual(f.sideEffects, []);
  }
  for (const opType of ['all', 'harvest', 'plant', 'clear', undefined]) {
    const f = serviceFixture();
    await assert.rejects(f.runFarmOperation(opType, 3), { code: 'INVALID_FARM_OPERATION_TARGET' });
    assert.deepEqual(f.rpc, []);
  }
});

test('missing and no-longer-upgradable targets cannot fall back to a batch or write RPC', async () => {
  for (const options of [{}, { analysis: { upgradable: [], unlockable: [] } }, { lands: [] }]) {
    const f = serviceFixture(options);
    await assert.rejects(f.runFarmOperation('upgrade', 99), { code: 'LAND_NOT_UPGRADABLE' });
    assert.deepEqual(f.rpc, [['getAllLands']]);
    assert.deepEqual(f.sideEffects, []);
    assert.deepEqual(f.stats, []);
  }
  const changed = serviceFixture({ analysis: { upgradable: [], unlockable: [] } });
  await assert.rejects(changed.runFarmOperation('upgrade', 3), { code: 'LAND_NOT_UPGRADABLE' });
  assert.deepEqual(changed.rpc, [['getAllLands']]);
});

test('target RPC errors propagate once with no retry or success accounting', async () => {
  const failure = Object.assign(new Error('fixture upgrade failed'), { code: 'REQUEST_TIMEOUT' });
  const f = serviceFixture({ failure });
  await assert.rejects(f.runFarmOperation('upgrade', 3), error => error === failure);
  assert.deepEqual(f.rpc, [['getAllLands'], ['upgradeLand', 3]]);
  assert.deepEqual(f.stats, []);
  assert.deepEqual(f.sideEffects, []);
});

test('omitting the target retains existing batch unlock and upgrade behavior', async () => {
  const f = serviceFixture();
  const result = await f.runFarmOperation('upgrade');
  assert.equal(result.hadWork, true);
  assert.deepEqual(f.rpc, [['getAllLands'], ['unlockLand', 2, false], ['upgradeLand', 1], ['upgradeLand', 3]]);
  assert.deepEqual(f.sideEffects, ['maturity', 'capital']);
  assert.deepEqual(f.stats, [['upgrade', 2]]);
});

function routeFixture({ accountId = 'account-a', allowed = true, failure } = {}) {
  const routes = new Map();
  const calls = [];
  registerAdminFarmOperationRoutes({
    app: { post: (url, handler) => routes.set(url, handler) },
    provider: { doFarmOp: async (...args) => { calls.push(args); if (failure) throw failure; } },
    getAccountIdFromRequest: () => accountId,
    canAccessAccount: () => allowed,
    sendProviderError: (res, error) => res.status(500).json({ ok: false, error: error.message }),
  });
  return {
    calls,
    async operate(body) {
      const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; } };
      await routes.get('/api/farm/operate')({ body }, res);
      return res;
    },
  };
}

test('farm route forwards an optional numeric target only after account authorization', async () => {
  const f = routeFixture();
  const result = await f.operate({ opType: 'upgrade', landId: 3 });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.deepEqual(f.calls, [['account-a', 'upgrade', 3]]);

  const batch = routeFixture();
  await batch.operate({ opType: 'upgrade' });
  assert.deepEqual(batch.calls, [['account-a', 'upgrade']]);

  for (const options of [{ accountId: '' }, { allowed: false }]) {
    const denied = routeFixture(options);
    const res = await denied.operate({ opType: 'upgrade', landId: 3 });
    assert.equal(res.statusCode, options.allowed === false ? 403 : 400);
    assert.deepEqual(denied.calls, []);
  }
});

test('farm route returns 400 for invalid or non-upgrade target before the provider', async () => {
  for (const landId of [undefined, null, '', '3', 0, -1, true, 1.5, Infinity, {}, [3], Number.MAX_SAFE_INTEGER + 1]) {
    const f = routeFixture();
    const res = await f.operate({ opType: 'upgrade', landId });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.ok, false);
    assert.deepEqual(f.calls, []);
  }
  for (const opType of ['all', 'harvest', 'plant', 'clear', undefined]) {
    const f = routeFixture();
    const res = await f.operate({ opType, landId: 3 });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(f.calls, []);
  }
});

test('targeted operation failure is returned through the existing provider error path', async () => {
  const f = routeFixture({ failure: new Error('土地当前不可升级') });
  const res = await f.operate({ opType: 'upgrade', landId: 3 });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { ok: false, error: '土地当前不可升级' });
  assert.deepEqual(f.calls, [['account-a', 'upgrade', 3]]);
});
