const { isDeepStrictEqual } = require('node:util');

// Compatibility-only values describe the absence of these optional controls.
// They are never persisted: changing them requires backend execution support.
const UNSUPPORTED_SETTINGS = Object.freeze({
  preferredSeedId: 0,
  stealDelaySeconds: 0,
  plantOrderRandom: false,
  plantDelaySeconds: 0,
  autoAcceptRequireOwnLevel: false,
  autoAcceptHarvestStealEnabled: false,
  autoAcceptHarvestStealHarvest: 0,
  autoAcceptHarvestStealSteal: 1,
  emailClaimHour: null,
});
const UNSUPPORTED_AUTOMATION = Object.freeze({
  ranch_strategy: 'level',
  ranch_bag_fallback: 'level',
  ranch_coop_cub_priority: [],
  ranch_shed_cub_priority: [],
  ranch_coop_animal: 0,
  ranch_shed_animal: 0,
  ranch_grass_threshold_percent: 20,
  ranch_check_minutes: 5,
  ranch_feed_normal_stage: null,
  ranch_feed_organic_stage: null,
});
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function invalid(field, reason = '当前后台不支持修改此设置') {
  const error = new Error(`${field}: ${reason}`);
  error.statusCode = 400;
  error.code = 'UNSUPPORTED_SETTINGS';
  return error;
}

function mobileSettingsPayload(payload) {
  const { preferredSeedId, ...unsupported } = UNSUPPORTED_SETTINGS;
  const intervals = payload.intervals || {};
  return {
    ...payload,
    ...unsupported,
    preferredSeed: preferredSeedId,
    strategy: payload.plantingStrategy,
    intervals: { ...intervals, friendMin: intervals.helpMin, friendMax: intervals.helpMax },
    friendQuietHours: payload.friendQuietHours
      ? { ...payload.friendQuietHours, continueFarm: true } : payload.friendQuietHours,
    automation: { ...payload.automation, ...UNSUPPORTED_AUTOMATION },
    settingsCapabilities: {
      unsupported: [...Object.keys(UNSUPPORTED_SETTINGS), 'friendQuietHours.continueFarm',
        ...Object.keys(UNSUPPORTED_AUTOMATION).map(key => `automation.${key}`)],
      note: '兼容字段为不可配置的占位值；额外偷取/种植延迟为 0，牧场策略请使用后台专用牧场设置。',
    },
  };
}

function normalizeMobileSettings(settings, store, accountId) {
  if (!object(settings)) throw invalid('settings', '必须为对象');
  const patch = { ...settings };
  for (const [key, baseline] of Object.entries(UNSUPPORTED_SETTINGS)) {
    if (has(settings, key) && !isDeepStrictEqual(settings[key], baseline)) throw invalid(key);
    delete patch[key];
  }
  if (has(settings, 'preferredSeed')) {
    if (settings.preferredSeed !== 0) throw invalid('preferredSeed');
    delete patch.preferredSeed;
  }
  if (has(settings, 'intervals')) {
    if (!object(settings.intervals)) throw invalid('intervals', '必须为对象');
    patch.intervals = { ...settings.intervals };
    // Android sends the previous raw help fields alongside edited friend fields.
    if (has(patch.intervals, 'friendMin')) patch.intervals.helpMin = patch.intervals.friendMin;
    if (has(patch.intervals, 'friendMax')) patch.intervals.helpMax = patch.intervals.friendMax;
    delete patch.intervals.friendMin;
    delete patch.intervals.friendMax;
  }
  if (has(settings, 'friendQuietHours')) {
    if (!object(settings.friendQuietHours)) throw invalid('friendQuietHours', '必须为对象');
    patch.friendQuietHours = { ...settings.friendQuietHours };
    if (has(patch.friendQuietHours, 'continueFarm') && patch.friendQuietHours.continueFarm !== true) {
      throw invalid('friendQuietHours.continueFarm');
    }
    delete patch.friendQuietHours.continueFarm;
  }
  for (const [group, keys] of [
    [patch, ['prioritize2x2Crops', 'prioritizeGrowthTasks']],
    [patch.friendQuietHours || {}, ['enabled']],
    [patch.autoCodeRefresh || {}, ['enabled']],
  ]) {
    for (const key of keys) {
      if (has(group, key) && typeof group[key] !== 'boolean') throw invalid(key, '必须为布尔值');
    }
  }
  if (has(settings, 'automation')) {
    if (!object(settings.automation)) throw invalid('automation', '必须为对象');
    const defaults = store.getDefaultAccountConfig().automation;
    const current = store.getConfigSnapshot(accountId).automation || {};
    patch.automation = {};
    for (const [key, value] of Object.entries(settings.automation)) {
      if (has(UNSUPPORTED_AUTOMATION, key)) {
        if (!isDeepStrictEqual(value, UNSUPPORTED_AUTOMATION[key])) throw invalid(`automation.${key}`);
      } else if (has(defaults, key)) {
        if (typeof defaults[key] === 'boolean' && typeof value !== 'boolean') {
          throw invalid(`automation.${key}`, '必须为布尔值');
        }
        patch.automation[key] = value;
      } else if (!has(current, key) || !isDeepStrictEqual(value, current[key])) {
        throw invalid(`automation.${key}`);
      }
    }
  }
  return patch;
}

module.exports = { mobileSettingsPayload, normalizeMobileSettings };
