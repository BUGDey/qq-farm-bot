'use strict';

// All labels originate in this fixed protocol vocabulary, never in error text,
// arbitrary caller strings, response metadata, or decoded request bodies.
const PROTOCOL_METHODS = Object.freeze({
  'gamepb.userpb.UserService': 'Login PlayerLogin Heartbeat ReportArkClick GetUserSettings SetUserSettings BatchGetBasicInfo',
  'gamepb.acepb.AceService': 'AntiData',
  'gamepb.plantpb.PlantService': 'AllLands Harvest WaterLand Farming WeedOut Insecticide RemovePlant PutInsects PutWeeds PutSocialItem UpgradeLand UnlockLand CheckCanOperate Fertilize Plant GetLimitInfo GetOperateTimes GetStealInfo',
  'gamepb.friendpb.FriendService': 'GetAll GetGameFriends SyncAll ApplyFriend AcceptFriend RejectFriend DeleteFriend GetApplications GetFriendApplications GetFriendList',
  'gamepb.visitpb.VisitService': 'Enter Leave EnterHomestead LeaveHomestead',
  'gamepb.shoppb.ShopService': 'ShopProfiles ShopInfo BuyGoods RotationShopInfo RotationBuyGoods RotationShopClearRedpoint',
  'gamepb.itempb.ItemService': 'Bag GetBag GetBagTab Sell Use BatchUse',
  'gamepb.taskpb.TaskService': 'TaskInfo ClaimTaskReward BatchClaimTaskReward ClaimDailyReward',
  'gamepb.activitypb.ActivityService': 'GetGroup List Operate',
  'gamepb.weatherpb.WeatherService': 'GetWeatherStatus',
  'gamepb.sharepb.ShareService': 'CheckCanShare ReportShare ClaimShareReward',
  'gamepb.seasonpb.SeasonService': 'GetSeasonInfo ClaimBattlePassRewards',
  'gamepb.solartermspb.SolarTermsService': 'GetSolarTerms ClaimSolarTerms',
  'gamepb.collectionpb.CollectionService': 'GetCollections UpgradeCollection ClaimCollectionReward SwitchSceneDisplay',
  'gamepb.skinpb.SkinService': 'SkinsOwned SkinsEquipped Equip MarkAsViewed',
  'gamepb.avatarframepb.AvatarFrameService': 'AvatarFramesOwned UpdateEquip Equip Unequip',
  'gamepb.dogpb.DogService': 'GetDogInfo ClaimSkillGifts ActivateDog DeployDog WithdrawDog AddFood GetProtectLogs',
  'gamepb.emailpb.EmailService': 'GetEmailList ClaimEmail BatchClaimEmail',
  'gamepb.illustratedpb.IllustratedService': 'GetIllustratedList ClaimAllRewards ClaimReward GetIllustratedLevelList ClearNewUnlockedFruits GetIllustratedListV2 ClaimAllRewardsV2 GetIllustratedLevelListV2 ClearNewUnlockedFruitsV2 GetRanchWeightScoreV2 ClaimRanchWeightScoreRewardV2 GetRanchWeightRankV2',
  'gamepb.interactpb.InteractService': 'InteractRecords GetInteractRecords',
  'gamepb.interactpb.VisitorService': 'InteractRecords GetInteractRecords',
  'gamepb.mallpb.MallService': 'GetMallListBySlotType Purchase GetMonthCardInfos ClaimMonthCardReward GetDailyBenefitInfo ClaimDailyBenefit GetDailyBenefits ClaimDailyBenefits',
  'gamepb.mysteryshoppb.MysteryShopService': 'GetMysteryShopInfo GetShopInfo BuyGoods Purchase Refresh',
  'gamepb.paypb.PayService': 'GetRechargeInfo',
  'gamepb.careerpb.CareerService': 'CareerInfoGet',
  'gamepb.qqvippb.QQVipService': 'RefreshVipInfo GetQQVipRewardsStatus ClaimQQVipReward',
  'gamepb.globalscenepb.GlobalSceneService': 'PlayerSceneLogin GetPlayerSceneInfo',
  'gamepb.animalpb.AnimalService': 'StealProduce PlaceAnimal TriggerProduce FeedAnimal GetRanchDetail HarvestRanch',
  'gamepb.animalpb.RanchService': 'StrokeAnimal PutHazard GetRanchOpTimes CleanRanch CleanAllRanch',
  'gamepb.homesteadpb.HomesteadService': 'GetBuildingList GetFacilityDetail ActivateFacility UpgradeBuilding CompleteBuildingUpgrade AllCells',
  'gamepb.homesteadpb.FeedMachineService': 'AddFeed',
  'gamepb.homesteadpb.MainCityService': 'GetMainCityInfo BuyBuilding',
  'gamepb.orderpb.OrderService': 'SubmitOrder RefreshOrder GetOrderPanel',
});
const ALLOWED_METHODS = new Map(Object.entries(PROTOCOL_METHODS).map(([key, value]) => [key, new Set(value.split(' '))]));
const PRIORITIES = Object.freeze(['critical', 'foreground', 'farm', 'friend', 'background', 'other']);
const PHASES = Object.freeze(['total', 'sceneQueue', 'gateWait', 'encode', 'wasm', 'response', 'ipc']);
const FAILURE_PHASES = Object.freeze(['sceneQueue', 'queue', 'encode', 'send', 'response', 'ipc', 'connection', 'other']);
// Inclusive upper bounds in milliseconds. null is the JSON-safe +Infinity.
const HISTOGRAM_BUCKETS_MS = Object.freeze([10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, null]);
const WINDOW_MS = 300000;
const BUCKET_MS = 10000;
const WINDOW_BUCKETS = WINDOW_MS / BUCKET_MS;
const MAX_NUMBER = Number.MAX_SAFE_INTEGER;

function number(value) { return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_NUMBER, value)) : 0; }
function code(value) { return typeof value === 'number' && Number.isSafeInteger(value) ? value : null; }
function integer(value) { return Math.floor(number(value)); }
function bounded(value, fallback, max) { return Math.min(max, Math.max(1, integer(value) || fallback)); }
function add(a, b) { return Math.min(MAX_NUMBER, a + b); }
function safeLabels(service, method) {
  if (typeof service !== 'string' || service.length > 96 || typeof method !== 'string' || method.length > 64
    || !ALLOWED_METHODS.get(service)?.has(method)) return { service: 'other', method: 'other' };
  return { service, method };
}
function safePriority(value) { return PRIORITIES.includes(value) ? value : 'other'; }
function safePhase(value) {
  if (value === 'gateWait') return 'queue';
  if (value === 'wasm') return 'encode';
  return FAILURE_PHASES.includes(value) ? value : 'other';
}
function numericCode(error) {
  try { return code(error?.code); } catch { return null; }
}
function byteLength(value) {
  try { return integer(value?.byteLength); } catch { return 0; }
}
function blankLatency(histogram) {
  return { count: 0, sumMs: 0, maxMs: 0, ...(histogram ? { histogram: HISTOGRAM_BUCKETS_MS.map(() => 0) } : {}) };
}
function blankStats(phases, histogram = true) {
  return { started: 0, completed: 0, ok: 0, failed: 0, timeouts: 0, cancelled: 0,
    requestBytes: 0, encodedBytes: 0, responseBytes: 0,
    failuresByPhase: FAILURE_PHASES.map(() => 0), timeoutsByPhase: FAILURE_PHASES.map(() => 0),
    latency: Object.fromEntries(phases.map(phase => [phase, blankLatency(histogram && phase === 'total')])) };
}
function mergeStats(to, from) {
  for (const key of ['started', 'completed', 'ok', 'failed', 'timeouts', 'cancelled', 'requestBytes', 'encodedBytes', 'responseBytes']) to[key] = add(to[key], from[key]);
  for (let i = 0; i < FAILURE_PHASES.length; i++) {
    to.failuresByPhase[i] = add(to.failuresByPhase[i], from.failuresByPhase[i]);
    to.timeoutsByPhase[i] = add(to.timeoutsByPhase[i], from.timeoutsByPhase[i]);
  }
  for (const phase of Object.keys(to.latency)) {
    const a = to.latency[phase], b = from.latency[phase];
    a.count = add(a.count, b.count); a.sumMs = add(a.sumMs, b.sumMs); a.maxMs = Math.max(a.maxMs, b.maxMs);
    if (a.histogram) for (let i = 0; i < a.histogram.length; i++) a.histogram[i] = add(a.histogram[i], b.histogram[i]);
  }
}
function exportStats(stats) {
  return { ...stats, failuresByPhase: Object.fromEntries(FAILURE_PHASES.map((phase, i) => [phase, stats.failuresByPhase[i]])),
    timeoutsByPhase: Object.fromEntries(FAILURE_PHASES.map((phase, i) => [phase, stats.timeoutsByPhase[i]])),
    latency: Object.fromEntries(Object.entries(stats.latency).map(([phase, value]) => [phase, { ...value,
      ...(value.histogram ? { histogram: [...value.histogram] } : {}) }])) };
}

/** Fixed-storage aggregator; clock is injectable and observation never throws. */
function createRpcDiagnostics(options = {}) {
  const scope = ['transport', 'gateway', 'hosted_client'].includes(options.scope) ? options.scope : 'transport';
  const supported = scope === 'hosted_client' ? ['total', 'ipc'] : ['total', 'gateWait', 'encode', 'wasm', 'response'];
  const maxMethods = bounded(options.maxMethods, 128, 128);
  const maxActive = bounded(options.maxActive, 64, 64);
  const maxRecent = bounded(options.maxRecent, 32, 32);
  const maxReported = bounded(options.maxReportedMethods, 16, 32);
  const slowMs = typeof options.slowMs === 'number' ? number(options.slowMs) : 1000;
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  let lastNow = 0, serial = 0, inFlight = 0;
  const overflow = { methods: 0, active: 0, recent: 0, diagnosticErrors: 0, lateCompletions: 0 };
  const methods = new Map(), active = new Map(), records = new WeakMap(), recent = [];
  const summary = makeAggregate();
  function readClock() {
    const next = clock();
    if (typeof next !== 'number' || !Number.isFinite(next)) throw new TypeError('Invalid diagnostic clock');
    lastNow = Math.max(lastNow, number(next));
    return lastNow;
  }
  function safe(fn, fallback = null) {
    try { return fn(); } catch { overflow.diagnosticErrors = add(overflow.diagnosticErrors, 1); return fallback; }
  }
  function makeAggregate() { return { lifetime: blankStats(supported), buckets: Array(WINDOW_BUCKETS).fill(null) }; }
  function bucket(aggregate, time) {
    const epoch = Math.floor(time / BUCKET_MS), index = epoch % WINDOW_BUCKETS;
    if (aggregate.buckets[index]?.epoch !== epoch) aggregate.buckets[index] = { epoch, stats: blankStats(supported) };
    return aggregate.buckets[index].stats;
  }
  function update(aggregate, time, fn) { fn(aggregate.lifetime); fn(bucket(aggregate, time)); }
  function windowStats(aggregate, time) {
    const current = Math.floor(time / BUCKET_MS), result = blankStats(supported);
    for (const entry of aggregate.buckets) if (entry && entry.epoch <= current && entry.epoch > current - WINDOW_BUCKETS) mergeStats(result, entry.stats);
    return result;
  }
  function methodAggregate(labels, priority) {
    const key = `${labels.service}.${labels.method}|${priority}`;
    if (methods.has(key)) return methods.get(key);
    // Reserve one slot for cardinality overflow. No eviction loses lifetime data.
    if (methods.size < maxMethods - 1) {
      const entry = { ...labels, priority, ...makeAggregate() }; methods.set(key, entry); return entry;
    }
    overflow.methods = add(overflow.methods, 1);
    const otherKey = 'other.other|other';
    if (!methods.has(otherKey)) methods.set(otherKey, { service: 'other', method: 'other', priority: 'other', ...makeAggregate() });
    return methods.get(otherKey);
  }
  function start(meta = {}) {
    return safe(() => {
      const time = readClock(), labels = safeLabels(meta.service, meta.method), priority = safePriority(meta.priority);
      const aggregate = methodAggregate(labels, priority), token = {};
      const record = { ...labels, priority, id: ++serial, startedAt: time,
        seq: code(meta.seq), connectionGeneration: integer(meta.connectionGeneration),
        requestBytes: integer(meta.requestBytes), encodedBytes: 0, responseBytes: 0,
        phase: scope === 'hosted_client' ? 'ipc' : 'sceneQueue', durations: {}, open: {}, finished: false, aggregate };
      records.set(token, record); inFlight++;
      if (active.size < maxActive) active.set(record.id, record); else overflow.active = add(overflow.active, 1);
      for (const entry of [summary, aggregate]) update(entry, time, stats => { stats.started = add(stats.started, 1); });
      return token;
    });
  }
  function startPhase(token, phase) {
    return safe(() => {
      const record = records.get(token); if (!record || record.finished || !supported.includes(phase) || phase === 'total') return;
      record.phase = phase; record.open[phase] = readClock();
    });
  }
  function endPhase(token, phase) {
    return safe(() => {
      const record = records.get(token); if (!record || record.finished || record.open[phase] === undefined) return;
      record.durations[phase] = add(record.durations[phase] || 0, number(readClock() - record.open[phase])); delete record.open[phase];
    });
  }
  function annotate(token, fields = {}) {
    return safe(() => {
      const record = records.get(token); if (!record || record.finished) return;
      if (fields.seq !== undefined) record.seq = code(fields.seq);
      if (fields.connectionGeneration !== undefined) record.connectionGeneration = integer(fields.connectionGeneration);
      for (const key of ['requestBytes', 'encodedBytes', 'responseBytes']) if (fields[key] !== undefined) record[key] = integer(fields[key]);
      if (FAILURE_PHASES.includes(fields.phase)) record.phase = fields.phase;
    });
  }
  function finish(token, result = {}) {
    return safe(() => {
      const record = records.get(token); if (!record) return;
      if (record.finished) { overflow.lateCompletions = add(overflow.lateCompletions, 1); return; }
      const time = readClock(); record.finished = true; active.delete(record.id); inFlight = Math.max(0, inFlight - 1);
      for (const phase of supported) if (record.open[phase] !== undefined) record.durations[phase] = add(record.durations[phase] || 0, number(time - record.open[phase]));
      record.durations.total = number(time - record.startedAt);
      const status = ['ok', 'error', 'timeout', 'cancelled'].includes(result.status) ? result.status : 'ok';
      const phase = safePhase(result.phase || record.phase), phaseIndex = FAILURE_PHASES.indexOf(phase);
      const responseBytes = result.responseBytes === undefined ? record.responseBytes : integer(result.responseBytes);
      const apply = stats => {
        stats.completed = add(stats.completed, 1);
        stats[status === 'ok' ? 'ok' : status === 'timeout' ? 'timeouts' : status === 'cancelled' ? 'cancelled' : 'failed'] = add(stats[status === 'ok' ? 'ok' : status === 'timeout' ? 'timeouts' : status === 'cancelled' ? 'cancelled' : 'failed'], 1);
        if (status !== 'ok') stats.failuresByPhase[phaseIndex] = add(stats.failuresByPhase[phaseIndex], 1);
        if (status === 'timeout') stats.timeoutsByPhase[phaseIndex] = add(stats.timeoutsByPhase[phaseIndex], 1);
        stats.requestBytes = add(stats.requestBytes, record.requestBytes); stats.encodedBytes = add(stats.encodedBytes, record.encodedBytes); stats.responseBytes = add(stats.responseBytes, responseBytes);
        for (const name of supported) {
          if (record.durations[name] === undefined) continue;
          const metric = stats.latency[name], value = record.durations[name];
          metric.count = add(metric.count, 1); metric.sumMs = add(metric.sumMs, value); metric.maxMs = Math.max(metric.maxMs, value);
          if (metric.histogram) { const index = HISTOGRAM_BUCKETS_MS.findIndex(upper => upper === null || value <= upper); metric.histogram[index] = add(metric.histogram[index], 1); }
        }
      };
      for (const aggregate of [summary, record.aggregate]) update(aggregate, time, apply);
      if (status !== 'ok' || record.durations.total >= slowMs) {
        recent.push({ service: record.service, method: record.method, priority: record.priority,
          phase, status, code: code(result.code), seq: record.seq ?? record.id,
          connectionGeneration: record.connectionGeneration, elapsedMs: record.durations.total,
          requestBytes: record.requestBytes, encodedBytes: record.encodedBytes, responseBytes });
        if (recent.length > maxRecent) { recent.shift(); overflow.recent = add(overflow.recent, 1); }
      }
    });
  }
  function snapshot() {
    return safe(() => {
      const time = readClock();
      const entries = [...methods.values()].sort((a, b) => b.lifetime.started - a.lifetime.started || a.service.localeCompare(b.service) || a.method.localeCompare(b.method));
      const visible = entries.slice(0, maxReported);
      const pending = [...active.values()].map(record => ({ service: record.service, method: record.method, priority: record.priority,
        phase: record.phase, seq: record.seq ?? record.id, connectionGeneration: record.connectionGeneration,
        ageMs: number(time - record.startedAt), requestBytes: record.requestBytes, encodedBytes: record.encodedBytes }));
      pending.sort((a, b) => b.ageMs - a.ageMs);
      return { schemaVersion: 1, scope, capturedAt: time, windowMs: WINDOW_MS, windowBucketMs: BUCKET_MS,
        histogram: { unit: 'ms', upperBoundsInclusive: [...HISTOGRAM_BUCKETS_MS] },
        phases: Object.fromEntries(PHASES.map(phase => [phase, supported.includes(phase) ? 'supported' : 'unsupported'])),
        lifetime: exportStats(summary.lifetime), recent5m: exportStats(windowStats(summary, time)),
        methods: visible.map(entry => ({ service: entry.service, method: entry.method, priority: entry.priority,
          lifetime: exportStats(entry.lifetime), recent5m: exportStats(windowStats(entry, time)) })),
        active: pending, recent: recent.map(item => ({ ...item })),
        health: { inFlight, tracked: active.size, oldest: pending[0] ? { ...pending[0] } : null, oldestPartial: inFlight > active.size },
        limits: { methods: maxMethods, reportedMethods: maxReported, active: maxActive, recent: maxRecent, windowBuckets: WINDOW_BUCKETS },
        reported: { methods: visible.length, active: pending.length, recent: recent.length },
        truncated: { methods: entries.length > visible.length || overflow.methods > 0, active: inFlight > active.size, recent: overflow.recent > 0 }, overflow: { ...overflow } };
    }, { schemaVersion: 1, scope, available: false, reason: 'diagnostic_error' });
  }
  return { start, startPhase, endPhase, annotate, finish, snapshot };
}

function sanitizeTrace(event, seq, service, method, generation, extra = {}, atMs = Date.now()) {
  if (!['sent', 'response'].includes(event)) return null;
  return { event, atMs: number(atMs), seq: code(seq), ...safeLabels(service, method), connectionGeneration: integer(generation),
    ...(typeof extra.matched === 'boolean' ? { matched: extra.matched } : {}),
    ...(typeof extra.pending === 'number' ? { pending: integer(extra.pending) } : {}),
    ...(typeof extra.responseError === 'number' ? { code: code(extra.responseError) } : {}) };
}

module.exports = { createRpcDiagnostics, safeLabels, safePriority, numericCode, byteLength, sanitizeTrace };
