const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-mobile-settings-'));
process.env.FARM_DATA_DIR = dataDir;
const store = require('../src/models/store');
const { createDataProvider } = require('../src/runtime/data-provider');
const { registerAdminSettingsRoutes } = require('../src/controllers/admin-settings-routes');
const { mobileSettingsPayload } = require('../src/controllers/mobile-settings');
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function fixture(id) {
  const calls = [];
  const provider = createDataProvider({
    store, workers: {}, getAccounts: () => ({ accounts: [] }),
    nextConfigRevision: () => { calls.push('revision'); return 42; },
    broadcastConfigToWorkers: accountId => calls.push(['broadcast', accountId]),
    scheduleAutoCodeRefresh: accountId => calls.push(['schedule', accountId]),
  });
  return { provider, calls, id };
}
function getPayload(id) {
  const config = store.getConfigSnapshot(id);
  return mobileSettingsPayload({ ...config, automation: store.getAutomation(id) });
}
// Mirror FarmApiClient.kt:735-800: raw intervals/automation plus unconditional fields.
function appRoundTrip(view) {
  return {
    plantingStrategy: view.strategy,
    preferredSeedId: view.preferredSeed,
    intervals: { ...view.intervals, farm: view.intervals.farmMin },
    friendQuietHours: view.friendQuietHours,
    stealDelaySeconds: view.stealDelaySeconds,
    plantOrderRandom: view.plantOrderRandom,
    plantDelaySeconds: view.plantDelaySeconds,
    fertilizerBuyOrganicCount: view.fertilizerBuyOrganicCount,
    fertilizerBuyOrganicThresholdHours: view.fertilizerBuyOrganicThresholdHours,
    fertilizerBuyNormalCount: view.fertilizerBuyNormalCount,
    fertilizerBuyNormalThresholdHours: view.fertilizerBuyNormalThresholdHours,
    fertilizerBuyCheckIntervalMinutes: view.fertilizerBuyCheckIntervalMinutes,
    autoAcceptFriendMinLevel: view.autoAcceptFriendMinLevel,
    autoAcceptRequireOwnLevel: view.autoAcceptRequireOwnLevel,
    autoAcceptHarvestStealEnabled: view.autoAcceptHarvestStealEnabled,
    autoAcceptHarvestStealHarvest: view.autoAcceptHarvestStealHarvest,
    autoAcceptHarvestStealSteal: view.autoAcceptHarvestStealSteal,
    automation: Object.fromEntries(Object.entries(view.automation).filter(([key]) => !['ranch_feed_normal_stage', 'ranch_feed_organic_stage', 'ranch_coop_cub_priority', 'ranch_shed_cub_priority'].includes(key))),
  };
}

test('App raw intervals prioritize edited friend fields; supported automation persists with one broadcast', async () => {
  const f = fixture('android');
  store.applyConfigSnapshot({ plantingStrategy: 'max_profit', intervals: { farmMin: 8, farmMax: 12, helpMin: 30, helpMax: 35 }, automation: { friend_bad: true }, friendBlacklist: [12345] }, { accountId: f.id });
  const before = getPayload(f.id);
  assert.equal(before.strategy, 'max_profit');
  assert.equal(before.intervals.friendMin, 30);
  const input = appRoundTrip(before);
  input.intervals.friendMin = 41;
  input.intervals.friendMax = 49;
  input.automation.friend_help = false;
  input.automation.fertilizer = 'organic';
  input.automation.fertilizer_land_types = ['gold'];
  input.automation.fertilizer_smart_seconds = 600;
  const result = await f.provider.saveSettings(f.id, input);
  assert.equal(result.configRevision, 42);
  const config = store.getConfigSnapshot(f.id);
  assert.equal(config.intervals.helpMin, 41);
  assert.equal(config.intervals.helpMax, 49);
  assert.equal(config.automation.friend_help, false);
  assert.equal(config.automation.friend_bad, true);
  assert.equal(config.automation.fertilizer, 'organic');
  assert.deepEqual(config.automation.fertilizer_land_types, ['gold']);
  assert.equal(config.automation.fertilizer_smart_seconds, 600);
  assert.deepEqual(config.friendBlacklist, [12345]);
  assert.equal(Object.hasOwn(config.automation, 'ranch_strategy'), false);
  assert.deepEqual(f.calls, ['revision', ['broadcast', f.id]]);
  const disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'store.json'), 'utf8'));
  assert.equal(disk.accountConfigs[f.id].automation.friend_help, false);
});

test('web help-only payload and strategy alias preserve other settings', async () => {
  const f = fixture('web');
  await f.provider.saveSettings(f.id, { strategy: 'max_exp', intervals: { helpMin: 51, helpMax: 59 }, automation: { sell: true } });
  assert.equal(store.getPlantingStrategy(f.id), 'max_exp');
  assert.equal(store.getIntervals(f.id).helpMin, 51);
  assert.equal(store.getIntervals(f.id).helpMax, 59);
  assert.equal(store.getAutomation(f.id).sell, true);
});

test('unsupported changes and string booleans reject atomically before revision or persistence', async () => {
  const variants = [
    { preferredSeedId: 1001 }, { stealDelaySeconds: 1 }, { plantOrderRandom: true }, { plantDelaySeconds: 2 },
    { friendQuietHours: { continueFarm: false } }, { autoAcceptRequireOwnLevel: true },
    { autoAcceptHarvestStealEnabled: true }, { autoAcceptHarvestStealHarvest: 8 },
    { autoAcceptHarvestStealSteal: 2 }, { emailClaimHour: 10 },
    { automation: { ranch_strategy: 'max_profit' } }, { automation: { ranch_coop_animal: 3 } },
    { automation: { ranch_feed_normal_stage: 'any' } }, { automation: { unknown_setting: true } },
    { automation: { friend_help: 'false' } }, { friendQuietHours: { enabled: 'false' } },
    { autoCodeRefresh: { enabled: 'false' } }, { prioritizeGrowthTasks: 'true' },
  ];
  for (const [index, variant] of variants.entries()) {
    const f = fixture(`reject-${index}`);
    const before = store.getConfigSnapshot(f.id);
    await assert.rejects(f.provider.saveSettings(f.id, { plantingStrategy: 'max_profit', ...variant }), error => error.statusCode === 400 && /不支持|布尔值/.test(error.message));
    assert.deepEqual(store.getConfigSnapshot(f.id), before);
    assert.deepEqual(f.calls, []);
  }
});

test('GET compatibility values describe unsupported features and do not mutate store values', () => {
  const config = store.getConfigSnapshot('view');
  const result = mobileSettingsPayload(config);
  assert.equal(result.preferredSeed, 0);
  assert.equal(result.stealDelaySeconds, 0);
  assert.equal(result.plantOrderRandom, false);
  assert.equal(result.friendQuietHours.continueFarm, true);
  assert.equal(result.autoAcceptHarvestStealEnabled, false);
  assert.equal(result.emailClaimHour, null);
  assert.ok(result.settingsCapabilities.unsupported.includes('automation.ranch_strategy'));
  assert.equal(Object.hasOwn(config.friendQuietHours, 'continueFarm'), false);
  assert.equal(Object.hasOwn(config.automation, 'ranch_strategy'), false);
});

test('GET settings route supplies the App aliases from the actual account configuration', async () => {
  const f = fixture('get-route');
  store.applyConfigSnapshot({ plantingStrategy: 'max_fert_profit', intervals: { helpMin: 61, helpMax: 67 } }, { accountId: f.id });
  const routes = {};
  registerAdminSettingsRoutes({ app: { get: (key, fn) => { routes[key] = fn; }, post() {}, put() {} }, provider: f.provider, store, logger: {}, getAccountIdFromRequest: () => f.id, canAccessAccount: () => true });
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await routes['/api/settings']({}, res);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.strategy, 'max_fert_profit');
  assert.equal(res.body.data.plantingStrategy, 'max_fert_profit');
  assert.equal(res.body.data.intervals.friendMin, 61);
  assert.equal(res.body.data.intervals.friendMax, 67);
  assert.equal(res.body.data.sweetPotatoAutomation.commissionIntervalHours, 6);
  await f.provider.saveSettings(f.id, { sweetPotatoAutomation: { sellTime: '22:30', keepCount: 12, exchangePriority: [] } });
  assert.equal(store.getSweetPotatoAutomation(f.id).sellTime, '22:30');
  assert.equal(store.getSweetPotatoAutomation(f.id).keepCount, 12);
  assert.deepEqual(store.getSweetPotatoAutomation(f.id).exchangePriority, []);
  await f.provider.saveSettings(f.id, appRoundTrip(res.body.data));
  assert.equal(store.getIntervals(f.id).helpMin, 61);
});

test('save route returns clear HTTP 400 on unsupported changes', async () => {
  const f = fixture('route');
  const routes = {};
  registerAdminSettingsRoutes({ app: { get: (key, fn) => { routes[key] = fn; }, post: (key, fn) => { routes[key] = fn; }, put() {} }, provider: f.provider, store, logger: {}, getAccountIdFromRequest: () => f.id, canAccessAccount: () => true });
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await routes['/api/settings/save']({ body: { preferredSeedId: 99 } }, res);
  assert.equal(res.code, 400);
  assert.equal(res.body.ok, false);
  assert.match(res.body.error, /preferredSeedId.*不支持/);
  assert.deepEqual(f.calls, []);
});
