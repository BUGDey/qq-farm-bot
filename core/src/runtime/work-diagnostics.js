'use strict';

// No timers, payloads, error strings or identity-bearing keys are retained here.
const CAPS = Object.freeze({ aggregates: 128, top: 16, recent: 32, active: 64, windowBuckets: 30, bucketMs: 10000 });
const LATENCY_BOUNDS_MS = Object.freeze([1, 5, 10, 50, 100, 500, 1000, 5000, 15000, 30000, 60000, 120000]);
const DOMAINS = ['automation', 'scene', 'scheduler'];
const FIELDS = Object.freeze({
    automation: { counters: ['requested', 'acquired', 'reentrant', 'waitTimeout', 'queueFull', 'taskTimeout', 'failed'], timings: ['waitMs', 'holdMs', 'runMs'] },
    scene: { counters: ['queued', 'started', 'coalesced', 'queueFull', 'queueTimeout', 'cancelled', 'failed', 'transitions', 'transitionFailed', 'overrun'], timings: ['queueWaitMs', 'leaseRunMs', 'sceneTransitionMs', 'rpcQueueWaitMs'] },
    scheduler: { counters: ['wakeups', 'runs', 'skipOverlap', 'skipScene', 'failed', 'cleared'], timings: ['delayMs', 'runMs'] },
});
const AUTOMATION_LABELS = new Set(['daily-routine', 'startup.daily', 'pet-auto-feed', 'star-activity-claim', 'mystery-shop', 'ranch.tick', 'muge.automation', 'scheduler.tick']);
const MANUAL_METHODS = new Set(('sellItems doFarmOp useItem buyFertilizer checkAndBuyFertilizer fertilizeLand removePlant removeAllPlants buyGoods buyMallGoods buyMysteryShopGoods buyActivityShopItem refreshActivityShop claimDogSkillGifts feedDog activateDog deployDog withdrawDog claimStarRecordRewards exchangeStarShopItem buildQixiBridge sendQixiSachet useQixiDew claimSeasonPassportRewards claimSolarTermsReward claimQingmeiSeeds brewAndSellQingmeiWine claimIllustratedRewards operateMilkTea operatePetDiary operateMugeActivity operateSweetPotato ranchConnect ranchDisconnect ranchAction applyFriendInvites').split(' '));
const SWEET_ACTIONS = Object.freeze({
    sweet_potato_seed_claim: 'seed-claim', sweet_potato_commission_claim: 'commission-claim',
    sweet_potato_auto_share: 'auto-share', sweet_potato_auto_sell: 'auto-sell', sweet_potato_auto_exchange: 'auto-exchange',
    '10点好友比价': 'morning-quotes', '晚间好友比价': 'night-quotes',
    claim: 'claim', commission: 'commission', share: 'share', sell: 'sell', exchange: 'exchange', quotes: 'quotes', records: 'records',
});
const NAMESPACES = new Set(['worker', 'network', 'farm', 'friend', 'task', 'ace', 'admin', 'auto_code_refresh', 'worker_manager', 'capital-mode', 'fertilizer_buy']);
const TASKS = new Set(('session_cleanup daily_routine_interval pet_diary_treasure_ready rain_poem_weather_renew star_activity_claim_interval mystery_shop_auto_buy_interval pet_auto_feed_interval ranch_automation muge_automation unified_next_tick star_activity_claim_after_save mystery_shop_auto_buy_after_save mall_coupon_gift_buy_after_save daily_routine_immediate fertilizer_immediate_after_save friend_bad_immediate friend_golden_bug_immediate ws_error_cleanup rain_poem_after_harvest napcat_friend_gid_bootstrap status_sync kickout_stop napcat_release_qq inactive_activity_config friend_pool_auto_read_boot friend_pool_auto_read watchdog_tick process_received_data heartbeat_tick speed_hack_check send_status function_check ace_poll withdraw_safety withdraw_after_harvest check farm_warehouse_full_pause farm_check_loop farm_push_check friend_check_loop friend_check_bootstrap_applications task_claim_debounce task_init_bootstrap login_error_exit network_timeout_check heartbeat_interval auto_reconnect login_timeout').split(' '));
const DYNAMIC_TASKS = ['api_timeout_', 'request_timeout_', 'offline_reminder_', 'force_kill_', 'napcat_release_', 'restart_fallback_', 'wx_keepalive_', 'refresh_', 'relogin_'];
const SCENES = new Set(['farm', 'ranch', 'neutral']);

function safeText(value) {
    return typeof value === 'string' ? value.slice(0, 192) : '';
}
function normalizeSchedulerLabel(namespace, task) {
    let ns = safeText(namespace);
    if (ns.startsWith('ace-')) ns = 'ace';
    if (!NAMESPACES.has(ns)) return 'other';
    let key = safeText(task);
    if (!TASKS.has(key)) {
        const prefix = DYNAMIC_TASKS.find(candidate => key.startsWith(candidate));
        if (!prefix) return 'other';
        key = prefix.slice(0, -1);
    }
    return `${ns}.${key}`.replace(/_/g, '-').replace(/\d{4,}/g, 'n').replace(/[^A-Za-z0-9.-]/g, '').slice(0, 80);
}
function normalizeAutomationLabel(value) {
    const label = safeText(value);
    if (AUTOMATION_LABELS.has(label)) return label;
    if (label.startsWith('manual.') && MANUAL_METHODS.has(label.slice(7))) return label;
    if (label.startsWith('sweet-potato.')) {
        const action = label.slice(13);
        if (Object.hasOwn(SWEET_ACTIONS, action)) return `sweet-potato.${SWEET_ACTIONS[action]}`;
        if (Object.values(SWEET_ACTIONS).includes(action)) return `sweet-potato.${action}`;
    }
    return 'other';
}
function normalizeLabel(domain, value) {
    if (domain === 'scheduler') {
        const text = safeText(value);
        const at = text.indexOf('.');
        // Internal canonical scheduler labels are always revalidated against fixed names.
        if (at < 0) return 'other';
        const ns = text.slice(0, at).replace(/-/g, '_');
        const namespace = NAMESPACES.has(ns) ? ns : text.slice(0, at);
        const task = text.slice(at + 1).replace(/-/g, '_');
        if (TASKS.has(task) || DYNAMIC_TASKS.some(prefix => task === prefix.slice(0, -1))) {
            return normalizeSchedulerLabel(namespace, TASKS.has(task) ? task : `${task}_redacted`);
        }
        return 'other';
    }
    const label = normalizeAutomationLabel(value);
    if (label !== 'other' || domain === 'automation') return label;
    const text = safeText(value);
    if (text.startsWith('timer:')) {
        const parts = text.split(':');
        return parts.length >= 3 ? normalizeSchedulerLabel(parts[1], parts.slice(2).join(':')) : 'other';
    }
    return normalizeLabel('scheduler', text);
}
function emptySummary(domain) {
    return { counters: Object.fromEntries(FIELDS[domain].counters.map(key => [key, 0])), timings: Object.fromEntries(FIELDS[domain].timings.map(key => [key, { count: 0, totalMs: 0, maxMs: 0, buckets: new Array(LATENCY_BOUNDS_MS.length + 1).fill(0) }])) };
}
function addSummary(target, source) {
    for (const key of Object.keys(target.counters)) target.counters[key] += source.counters[key];
    for (const key of Object.keys(target.timings)) {
        const to = target.timings[key], from = source.timings[key];
        to.count += from.count; to.totalMs += from.totalMs; to.maxMs = Math.max(to.maxMs, from.maxMs);
        for (let i = 0; i < to.buckets.length; i++) to.buckets[i] += from.buckets[i];
    }
}

function createWorkDiagnostics({ now = Date.now } = {}) {
    const clock = () => { try { const value = Number(now()); return Number.isFinite(value) ? value : 0; } catch { return 0; } };
    let startAt = clock(), generation = 0, nextId = 0, overflowSamples = 0, activeDropped = 0, recentDropped = 0, errors = 0;
    let aggregates, totals, windows, active, recent;
    const providers = Object.create(null);
    function initialize() {
        aggregates = new Map(); totals = Object.create(null); windows = Object.create(null); active = new Map(); recent = [];
        for (const domain of DOMAINS) {
            totals[domain] = emptySummary(domain); windows[domain] = new Array(CAPS.windowBuckets);
            aggregates.set(`${domain}:other`, { domain, labelKey: 'other', value: emptySummary(domain), samples: 0 });
        }
    }
    initialize();
    function safely(fn, fallback = null) { try { return fn(); } catch { errors++; return fallback; } }
    function record(domain, label, field, elapsed) {
        return safely(() => {
            const schema = FIELDS[domain];
            if (!schema || (!schema.counters.includes(field) && !schema.timings.includes(field))) return;
            const at = clock(), labelKey = normalizeLabel(domain, label);
            let row = aggregates.get(`${domain}:${labelKey}`);
            if (!row) {
                if (aggregates.size >= CAPS.aggregates) { overflowSamples++; row = aggregates.get(`${domain}:other`); }
                else { row = { domain, labelKey, value: emptySummary(domain), samples: 0 }; aggregates.set(`${domain}:${labelKey}`, row); }
            }
            row.samples++;
            const tick = Math.floor(at / CAPS.bucketMs), slot = ((tick % CAPS.windowBuckets) + CAPS.windowBuckets) % CAPS.windowBuckets;
            let bucket = windows[domain][slot];
            if (!bucket || bucket.tick !== tick) windows[domain][slot] = bucket = { tick, value: emptySummary(domain) };
            const timing = schema.timings.includes(field);
            const ms = Math.max(0, Math.min(Number(elapsed) || 0, Number.MAX_SAFE_INTEGER));
            for (const summary of [totals[domain], row.value, bucket.value]) {
                if (!timing) summary.counters[field]++;
                else {
                    const hist = summary.timings[field];
                    let index = LATENCY_BOUNDS_MS.findIndex(bound => ms <= bound);
                    if (index < 0) index = LATENCY_BOUNDS_MS.length;
                    hist.count++; hist.totalMs += ms; hist.maxMs = Math.max(hist.maxMs, ms); hist.buckets[index]++;
                }
            }
            if ((timing && ms >= 5000) || /Timeout|Full|failed|Failed|overrun/.test(field)) {
                if (recent.length === CAPS.recent) { recent.shift(); recentDropped++; }
                recent.push({ at, domain, labelKey: row.labelKey, stage: field, ...(timing ? { durationMs: ms } : {}) });
            }
        });
    }
    function begin(domain, label, kind, at = clock()) {
        return safely(() => {
            if (!FIELDS[domain]) return null;
            if (active.size >= CAPS.active) { activeDropped++; return null; }
            const token = { generation, id: ++nextId };
            const stage = ['hold', 'run', 'lease', 'transition'].includes(kind) ? kind : 'run';
            active.set(token.id, { domain, labelKey: normalizeLabel(domain, label), kind: stage, startedAt: Number(at) || 0, draining: false });
            return token;
        });
    }
    function update(token, fields = {}) {
        return safely(() => {
            if (!token || token.generation !== generation) return;
            const row = active.get(token.id);
            if (!row) return;
            if (typeof fields.draining === 'boolean') row.draining = fields.draining;
            if (Number.isFinite(fields.pending)) row.pending = Math.max(0, fields.pending);
        });
    }
    function end(token) { return safely(() => { if (token?.generation === generation) active.delete(token.id); }); }
    function clearActive(domain) { return safely(() => { for (const [id, row] of active) if (row.domain === domain) active.delete(id); }); }
    function registerProvider(domain, getter) {
        if (DOMAINS.includes(domain) && typeof getter === 'function') providers[domain] = getter;
    }
    function snapshot() {
        return safely(() => {
            const at = clock(), tick = Math.floor(at / CAPS.bucketMs), result = {
                schemaVersion: 1, generatedAt: at, startAt, generation,
                window: { kind: 'rolling-buckets', durationMs: CAPS.windowBuckets * CAPS.bucketMs, bucketMs: CAPS.bucketMs, startAt: Math.max(startAt, (tick - CAPS.windowBuckets + 1) * CAPS.bucketMs), endAt: at, partialOldestBucket: true },
                caps: { ...CAPS }, histogramUpperBoundsMs: [...LATENCY_BOUNDS_MS, null],
                truncated: { aggregateOverflowSamples: overflowSamples, activeDropped, recentDropped, topOmitted: 0 },
                unsupported: ['business-outcome', 'rpc-network-stages'], diagnosticErrors: errors,
            };
            for (const domain of DOMAINS) {
                const recent5m = emptySummary(domain);
                for (const bucket of windows[domain]) if (bucket && bucket.tick <= tick && bucket.tick > tick - CAPS.windowBuckets) addSummary(recent5m, bucket.value);
                const rows = [...aggregates.values()].filter(row => row.domain === domain && row.samples > 0).sort((a, b) => b.samples - a.samples || a.labelKey.localeCompare(b.labelKey));
                const top = rows.slice(0, CAPS.top).map(row => ({ labelKey: row.labelKey, samples: row.samples, ...row.value }));
                result.truncated.topOmitted += Math.max(0, rows.length - top.length);
                result[domain] = { totals: totals[domain], recent5m, top, topOmitted: Math.max(0, rows.length - top.length), active: [...active.values()].filter(row => row.domain === domain).map(row => ({ ...row, ageMs: Math.max(0, at - row.startedAt) })) };
                if (providers[domain]) {
                    try { result[domain].state = providers[domain](); }
                    catch { result[domain].state = { unsupported: true, reason: 'diagnostic-provider-failed' }; }
                } else result[domain].state = { unsupported: true, reason: 'provider-not-loaded' };
            }
            result.aggregateCount = aggregates.size;
            result.recent = recent;
            // Detach all nested arrays/objects; reads neither rotate windows nor mutate state.
            return JSON.parse(JSON.stringify(result));
        }, { schemaVersion: 1, unsupported: ['diagnostic-snapshot-failed'] });
    }
    function reset() {
        generation++; startAt = clock(); overflowSamples = 0; activeDropped = 0; recentDropped = 0; errors = 0; initialize();
    }
    return { record, begin, update, end, clearActive, registerProvider, snapshot, reset, now: clock, normalizeLabel, normalizeAutomationLabel, normalizeSchedulerLabel };
}
const workDiagnostics = createWorkDiagnostics();
module.exports = { getWorkDiagnostics: () => workDiagnostics.snapshot(), workDiagnostics, createWorkDiagnostics, normalizeAutomationLabel, normalizeSchedulerLabel, normalizeWorkLabel: normalizeLabel, CAPS };
