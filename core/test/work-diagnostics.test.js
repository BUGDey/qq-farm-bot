'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const helper = require('../src/runtime/work-diagnostics');
const { createRanchSession } = require('../src/services/ranch-session');
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function clockFixture() {
    let time = 1000;
    const timers = new Set();
    const make = (fn, delay, interval = 0) => { const timer = { fn, due: time + delay, interval, unref() {} }; timers.add(timer); return timer; };
    const clock = { now: () => time, set: value => { time = value; }, setTimeout: (fn, delay) => make(fn, delay),
        setInterval: (fn, delay) => make(fn, delay, delay), clearTimeout: timer => timers.delete(timer), clearInterval: timer => timers.delete(timer),
        advance: async delta => {
            time += delta;
            for (let guard = 0; guard < 100; guard++) {
                const due = [...timers].filter(timer => timer.due <= time);
                if (!due.length) break;
                for (const timer of due) {
                    if (!timers.has(timer)) continue;
                    if (timer.interval) timer.due = time + timer.interval; else timers.delete(timer);
                    timer.fn();
                }
                await flush();
            }
            await flush();
        }, timers };
    return clock;
}
function loadService(name, clock, diagnostics, replacements = {}) {
    const filename = path.resolve(__dirname, `../src/services/${name}.js`);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, process: { env: {} }, console: { warn() {} },
        Date: { now: clock.now }, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        setInterval: clock.setInterval, clearInterval: clock.clearInterval,
        require: id => id === '../runtime/work-diagnostics' ? { ...helper, workDiagnostics: diagnostics }
            : Object.hasOwn(replacements, id) ? replacements[id] : localRequire(id),
    }, { filename });
    return module.exports;
}
function automationFixture() {
    const clock = clockFixture();
    const diagnostics = helper.createWorkDiagnostics({ now: clock.now });
    return { clock, diagnostics, lock: loadService('automation-lock', clock, diagnostics) };
}
function sceneFixture(extra = {}) {
    const clock = clockFixture();
    const diagnostics = helper.createWorkDiagnostics({ now: clock.now });
    const session = createRanchSession({ now: clock.now, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout, minDwellMs: 0, diagnostics, ...extra });
    session.configure({ transition: async () => {} });
    return { clock, diagnostics, session, rpc: fn => session.run('fixture.Service', 'Read', fn || (async () => 'ok')) };
}
function schedulerFixture({ scene = null } = {}) {
    const f = sceneFixture();
    const freshCalls = [];
    const api = loadService('scheduler', f.clock, f.diagnostics, {
        './logger': { createModuleLogger: () => ({ warn() {} }) },
        '../config/game-resources': { withResourceVersion: (fn, options) => { freshCalls.push(options); return fn(); } },
        './ranch-session': { ranchSession: f.session },
    });
    return { ...f, api, freshCalls, scheduler: api.createScheduler('worker', { scene }) };
}

test('bounded helper stores only fixed labels, detaches snapshots, and reads do not rotate windows', () => {
    const clock = clockFixture(), d = helper.createWorkDiagnostics({ now: clock.now });
    for (let i = 0; i < 2000; i++) {
        d.record('automation', `secret-user-${i}-token-123456789`, 'failed');
        d.record('scheduler', helper.normalizeSchedulerLabel('network', `request_timeout_${i}_secret`), 'runMs', i + 5000);
    }
    for (let i = 0; i < 90; i++) d.begin('automation', 'ranch.tick', 'run');
    let snapshot = d.snapshot();
    assert.equal(snapshot.aggregateCount, 4);
    assert.equal(snapshot.recent.length, 32);
    assert.equal(snapshot.automation.active.length, 64);
    assert.equal(snapshot.truncated.activeDropped, 26);
    assert.ok(snapshot.truncated.recentDropped > 0);
    assert.equal(JSON.stringify(snapshot).includes('secret'), false);
    assert.equal(helper.normalizeAutomationLabel('manual.sellItems'), 'manual.sellItems');
    assert.equal(helper.normalizeAutomationLabel('manual.someUserInput'), 'other');
    assert.equal(helper.normalizeSchedulerLabel('ace-account-secret', 'heartbeat_tick'), 'ace.heartbeat-tick');
    assert.equal(helper.normalizeSchedulerLabel('worker_manager', 'api_timeout_account-secret_1234567890'), 'worker-manager.api-timeout');
    assert.equal(helper.normalizeWorkLabel('scene', 'timer:network:request_timeout_123456789'), 'network.request-timeout');
    const expected = JSON.stringify(snapshot);
    assert.equal(JSON.stringify(d.snapshot()), expected);
    snapshot.automation.totals.counters.failed = 0;
    snapshot.scheduler.top[0].timings.runMs.buckets.fill(0);
    assert.equal(JSON.stringify(d.snapshot()), expected);
    clock.set(400000);
    const after = d.snapshot();
    assert.equal(after.automation.recent5m.counters.failed, 0);
    assert.equal(after.automation.totals.counters.failed, 2000);
    assert.equal(d.snapshot().startAt, 1000);
    assert.equal(clock.timers.size, 0, 'the collector must create no timer');
});

test('aggregate overflow merges into other and serialized export remains compact', () => {
    const d = helper.createWorkDiagnostics({ now: () => 1000 });
    const tasks = ('session_cleanup daily_routine_interval pet_diary_treasure_ready rain_poem_weather_renew star_activity_claim_interval mystery_shop_auto_buy_interval pet_auto_feed_interval ranch_automation muge_automation unified_next_tick star_activity_claim_after_save mystery_shop_auto_buy_after_save mall_coupon_gift_buy_after_save daily_routine_immediate fertilizer_immediate_after_save friend_bad_immediate friend_golden_bug_immediate ws_error_cleanup rain_poem_after_harvest napcat_friend_gid_bootstrap status_sync kickout_stop napcat_release_qq inactive_activity_config friend_pool_auto_read_boot friend_pool_auto_read watchdog_tick process_received_data heartbeat_tick speed_hack_check send_status function_check ace_poll withdraw_safety withdraw_after_harvest check farm_warehouse_full_pause farm_check_loop farm_push_check friend_check_loop friend_check_bootstrap_applications task_claim_debounce task_init_bootstrap login_error_exit network_timeout_check heartbeat_interval auto_reconnect login_timeout').split(' ');
    for (const ns of ['worker', 'network']) for (const task of tasks) {
        const label = helper.normalizeSchedulerLabel(ns, task);
        d.record('scheduler', label, 'runs'); d.record('scene', label, 'started');
    }
    const snapshot = d.snapshot();
    assert.equal(snapshot.aggregateCount, 128);
    assert.ok(snapshot.truncated.aggregateOverflowSamples > 0);
    assert.equal(snapshot.scheduler.top.length, 16);
    assert.equal(snapshot.scene.top.length, 16);
    assert.ok(snapshot.scheduler.top.some(row => row.labelKey === 'other'));
    assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 100000);
});

test('reset ignores stale active tokens and malformed clocks never escape instrumentation', () => {
    let time = 1000;
    const d = helper.createWorkDiagnostics({ now: () => time });
    const old = d.begin('automation', 'ranch.tick', 'hold');
    d.reset();
    const fresh = d.begin('automation', 'daily-routine', 'hold');
    d.end(old); d.update(old, { draining: true });
    assert.equal(d.snapshot().automation.active.length, 1);
    assert.equal(d.snapshot().automation.active[0].labelKey, 'daily-routine');
    d.end(fresh);
    time = NaN;
    assert.doesNotThrow(() => d.record('automation', 'ranch.tick', 'holdMs', Infinity));
    assert.doesNotThrow(() => d.snapshot());
});

test('lock records real wait/run/hold durations without changing return values or error identity', async () => {
    const { clock, diagnostics, lock } = automationFixture();
    const finish = deferred();
    const first = lock.withAutomationLock('ranch.tick', () => finish.promise, { key: 'private-account' });
    await flush();
    clock.set(1020);
    const value = {};
    const second = lock.withAutomationLock('daily-routine', () => { clock.set(1080); return value; }, { key: 'private-account' });
    clock.set(1050);
    let state = diagnostics.snapshot().automation.state;
    assert.equal(state.active[0].heldForMs, 50);
    assert.equal(state.oldestWaitMs, 30);
    assert.equal(state.waiting, 1);
    assert.equal(state.pending, 1);
    finish.resolve(); await first;
    assert.equal(await second, value);
    const snap = diagnostics.snapshot();
    assert.equal(snap.automation.totals.timings.waitMs.totalMs, 30);
    assert.equal(snap.automation.totals.timings.holdMs.totalMs, 80);
    assert.equal(snap.automation.totals.timings.runMs.totalMs, 80);
    assert.equal(JSON.stringify(snap).includes('private-account'), false);
    const error = Error('sensitive-error');
    await assert.rejects(lock.withAutomationLock('pet-auto-feed', () => { throw error; }), err => err === error);
    assert.equal(JSON.stringify(diagnostics.snapshot()).includes('sensitive-error'), false);
    assert.equal(lock.getAutomationLockStats()[0].accountId, 'private-account');
});

test('lock queue full and wait timeout are separate; caller timeout retains lock until all nested tasks drain', async () => {
    const { clock, diagnostics, lock } = automationFixture();
    const finish = deferred();
    const first = lock.withAutomationLock('ranch.tick', () => finish.promise, { key: 'identity', taskTimeoutMs: 100 });
    const rejected = assert.rejects(first, /执行超时/);
    await flush();
    const queued = Array.from({ length: 20 }, () => lock.withAutomationLock('daily-routine', () => 'queued', { key: 'identity', lockTimeoutMs: 50 }));
    const waitRejections = queued.map(promise => assert.rejects(promise, err => err instanceof lock.AutomationBusyError));
    await assert.rejects(lock.withAutomationLock('pet-auto-feed', () => null, { key: 'identity' }), /排队过多/);
    await clock.advance(50); await Promise.all(waitRejections);
    await clock.advance(50); await rejected;
    let snapshot = diagnostics.snapshot();
    assert.equal(snapshot.automation.state.active[0].draining, true);
    assert.equal(snapshot.automation.state.active[0].pending, 1);
    assert.equal(snapshot.automation.totals.counters.queueFull, 1);
    assert.equal(snapshot.automation.totals.counters.waitTimeout, 20);
    assert.equal(snapshot.automation.totals.counters.taskTimeout, 1);
    assert.equal(snapshot.automation.totals.timings.holdMs.count, 0);
    let started = false;
    const next = lock.withAutomationLock('daily-routine', () => { started = true; }, { key: 'identity' });
    await flush(); assert.equal(started, false);
    clock.set(1300); finish.resolve(); await next;
    snapshot = diagnostics.snapshot();
    assert.equal(snapshot.automation.state.held, 0);
    assert.equal(snapshot.automation.totals.timings.holdMs.maxMs, 300);
    const nested = deferred();
    const outer = lock.withAutomationLock('scheduler.tick', () => lock.withAutomationLock('pet-auto-feed', () => nested.promise, { key: 'nested', taskTimeoutMs: 10 }), { key: 'nested', taskTimeoutMs: 100 });
    const nestedRejected = assert.rejects(outer, /执行超时/);
    await flush(); await clock.advance(10); await nestedRejected;
    snapshot = diagnostics.snapshot();
    assert.equal(snapshot.automation.state.active[0].draining, true);
    assert.equal(snapshot.automation.totals.counters.reentrant, 1);
    const holds = snapshot.automation.totals.timings.holdMs.count;
    nested.resolve(); await flush();
    assert.equal(diagnostics.snapshot().automation.totals.timings.holdMs.count, holds + 1, 'nested tasks must not double-count a lock hold');
});

test('lock reset does not let old drain overwrite a new holder diagnostic', async () => {
    const { clock, diagnostics, lock } = automationFixture();
    const oldFinish = deferred(), newFinish = deferred();
    const old = lock.withAutomationLock('ranch.tick', () => oldFinish.promise, { key: 'same-account' });
    await flush(); lock.resetAutomationLocks();
    const fresh = lock.withAutomationLock('daily-routine', () => newFinish.promise, { key: 'same-account' });
    await flush(); clock.set(1100); oldFinish.resolve(); await old;
    assert.equal(diagnostics.snapshot().automation.state.active[0].labelKey, 'daily-routine');
    assert.equal(diagnostics.snapshot().automation.active.filter(row => row.kind === 'hold').length, 1);
    newFinish.resolve(); await fresh;
});

test('scene diagnostics separate queue, transition, lease and serialized RPC waiting; status snapshot is stable', async () => {
    const { clock, diagnostics, session, rpc } = sceneFixture({ batchBudgetMs: 25 });
    session.configure({ transition: async () => { clock.set(clock.now() + 10); } });
    const finish = deferred();
    const first = session.inRanch(async () => {
        await rpc();
        await finish.promise;
    }, { key: 'ranch.tick' });
    await flush();
    const second = session.inFarm(async () => {
        const a = rpc(async () => { clock.set(clock.now() + 15); });
        const b = rpc();
        await Promise.all([a, b]);
    }, { key: 'timer:worker:unified_next_tick', manual: true });
    clock.set(1050);
    const status = session.snapshot();
    assert.equal(session.diagnostics().oldestWaitMs, 40);
    assert.equal(session.diagnostics().active.ageMs, 50);
    assert.equal(session.diagnostics().queued, 1);
    assert.equal(session.diagnostics().active.manual, false);
    clock.set(1060); assert.deepEqual(session.snapshot(), status);
    finish.resolve(); await Promise.all([first, second]);
    const timing = diagnostics.snapshot().scene.totals.timings;
    assert.equal(timing.queueWaitMs.totalMs, 50);
    assert.equal(timing.sceneTransitionMs.totalMs, 20);
    assert.equal(timing.leaseRunMs.totalMs, 85);
    assert.equal(timing.rpcQueueWaitMs.maxMs, 25);
    assert.equal(session.diagnostics().transitions, 2);
    assert.equal(session.diagnostics().overruns, 1);
});

test('scene records transition failure, queue timeout/full and ignores late prior-epoch completion', async () => {
    const f = sceneFixture({ maxQueued: 1, queueTimeoutMs: 50 });
    const { clock, diagnostics, session, rpc } = f;
    const error = Error('private transition error');
    session.configure({ transition: async () => { clock.set(clock.now() + 7); throw error; } });
    await assert.rejects(session.inRanch(() => rpc(), { key: 'ranch.tick' }), err => err === error);
    assert.equal(session.diagnostics().transitionFailed, 1);
    session.configure({ transition: async () => {} });
    const finish = deferred();
    const old = session.inFarm(() => rpc(() => finish.promise), { key: 'daily-routine' });
    const oldRejected = assert.rejects(old, /重置/);
    await flush();
    const waiting = session.inFarm(() => rpc(), { key: 'user-secret-123456789' });
    const waitingRejected = assert.rejects(waiting, err => err.code === 'SCENE_QUEUE_TIMEOUT');
    await assert.rejects(session.inRanch(() => rpc()), /队列已满/);
    await clock.advance(50); await waitingRejected;
    assert.equal(session.diagnostics().queueTimeouts, 1);
    assert.equal(session.diagnostics().queueFull, 1);
    session.reset();
    assert.equal(session.diagnostics().active, null);
    assert.equal(session.diagnostics().staleDraining, true);
    const failures = session.diagnostics().failures;
    finish.resolve(); await oldRejected;
    await session.inFarm(() => rpc(), { key: 'pet-auto-feed' });
    assert.equal(session.diagnostics().failures, failures);
    assert.equal(session.diagnostics().staleDraining, false);
    assert.equal(JSON.stringify(diagnostics.snapshot()).includes('user-secret'), false);
    assert.equal(JSON.stringify(diagnostics.snapshot()).includes('private transition'), false);
});

test('diagnostic hook exceptions cannot interrupt scene business', async () => {
    const diagnostics = new Proxy({}, { get() { throw Error('diagnostic failed'); } });
    const session = createRanchSession({ diagnostics, minDwellMs: 0 });
    const value = {};
    assert.equal(await session.inFarm(() => session.run('fixture.Service', 'Read', async () => value)), value);
    session.reset();
});

test('scheduler records wakeups, actual runs, overlap skip, delay and runtime while keeping resource fresh', async () => {
    const { clock, diagnostics, scheduler, api, freshCalls } = schedulerFixture();
    const finish = deferred();
    let count = 0;
    scheduler.setIntervalTask('ranch_automation', 10, () => { count++; return finish.promise; });
    await clock.advance(15);
    const oldStatus = scheduler.getSnapshot();
    assert.equal(api.getSchedulerDiagnostics().active[0].ageMs, 0);
    await clock.advance(10);
    assert.equal(count, 1);
    assert.equal(api.getSchedulerDiagnostics().active[0].ageMs, 10);
    assert.equal(scheduler.getSnapshot().tasks[0].runCount, oldStatus.tasks[0].runCount);
    finish.resolve(); await flush(); scheduler.dispose();
    const snapshot = diagnostics.snapshot();
    assert.equal(snapshot.scheduler.totals.counters.wakeups, 2);
    assert.equal(snapshot.scheduler.totals.counters.runs, 1);
    assert.equal(snapshot.scheduler.totals.counters.skipOverlap, 1);
    assert.equal(snapshot.scheduler.totals.timings.delayMs.totalMs, 5);
    assert.equal(snapshot.scheduler.totals.timings.runMs.totalMs, 10);
    assert.ok(freshCalls.every(options => options.fresh === true));
});

test('scheduler scene-blocked/stale timeout never executes business, and queued start delay includes scene wait', async () => {
    const { clock, diagnostics, scheduler, session, rpc } = schedulerFixture({ scene: 'farm' });
    const finish = deferred();
    const holder = session.inRanch(() => rpc(() => finish.promise));
    await flush();
    let ran = false;
    scheduler.setTimeoutTask('unified_next_tick', 10, () => { ran = true; });
    await clock.advance(15);
    assert.equal(diagnostics.snapshot().scheduler.state.active[0].phase, 'scene-wait');
    assert.equal(ran, false);
    clock.set(1060); finish.resolve(); await holder; await flush();
    assert.equal(ran, true);
    assert.equal(diagnostics.snapshot().scheduler.totals.timings.delayMs.totalMs, 50);
    scheduler.setTimeoutTask('unified_next_tick', 10, () => { throw Error('must not run'); });
    session.reset(); await clock.advance(10);
    assert.equal(diagnostics.snapshot().scheduler.totals.counters.skipScene, 1);
    assert.equal(diagnostics.snapshot().scheduler.totals.counters.runs, 1);
    scheduler.dispose();
});
