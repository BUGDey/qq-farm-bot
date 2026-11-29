'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { withAutomationLock, getAutomationLockStats } = require('../src/services/automation-lock');

const workerSource = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const ranchSource = workerSource.slice(workerSource.indexOf('function stopRanchAutomationTimer()'), workerSource.indexOf('// ==================== 帮助 Tick'));
const unifiedSource = workerSource.slice(workerSource.indexOf('async function runUnifiedTick()'), workerSource.indexOf('function scheduleUnifiedNextTick()'));
const scheduleSource = workerSource.slice(workerSource.indexOf('function scheduleUnifiedNextTick()'), workerSource.indexOf('function startUnifiedScheduler()'));
const resetSource = workerSource.slice(workerSource.indexOf('function resetUnifiedSchedule()'), workerSource.indexOf('// ==================== 农场 Tick'));
const backoffSource = workerSource.slice(workerSource.indexOf('const businessBackoff ='), workerSource.indexOf('async function runFarmTick('));
const manualSource = workerSource.slice(workerSource.indexOf('const MANUAL_WRITE_METHODS ='), workerSource.indexOf('async function handleApiCallInScene('));
let accountSequence = 0;

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function harness(overrides = {}) {
    const accountId = `worker-ranch-serial-${++accountSequence}`;
    const released = [];
    const logs = [];
    let permits = 0;
    const state = {
        loginReady: true,
        friendSyncPaused: false,
        ranchAutomationRunning: false,
        ranchAutomationStarted: true,
        detachRanchAutomationEvents: null,
        networkEvents: {},
        ranchAutomationEpoch: 0,
        nextRanchHealthCheckAt: 0,
        ranchRetryDelayMs: 0,
        unifiedRetryAt: 0,
        unifiedRetryDelayMs: 0,
        unifiedScheduleEpoch: 0,
        CONFIG: {},
        randomIntervalMs: min => min,
        process: { env: { FARM_ACCOUNT_ID: accountId } },
        offlinePollDelayMs: 1000,
        resourcePolicy: { offlinePollMinMs: 1000, offlinePollMaxMs: 30000 },
        getGatewayHealth: () => ({ healthy: true }),
        nextBusinessBackoffMs: previous => Math.min(120000, Math.max(30000, previous * 2)),
        unifiedSchedulerRunning: true,
        unifiedTickRunning: false,
        nextFarmRunAt: 0,
        nextHelpRunAt: Infinity,
        nextStealRunAt: Infinity,
        businessBackoffMs: 0,
        Date,
        workerScheduler: { clear() {}, setIntervalTask() {}, setTimeoutTask() {} },
        syncStatus() {},
        acquireTaskPermit: async () => ++permits,
        releaseTaskPermit: token => released.push(token),
        withAutomationLock: (name, run, options) => withAutomationLock(name, run, { ...options, accountId }),
        shouldSkipBusinessForGateway: () => false,
        hasManualIntent: () => false,
        // hosted-session 接线：VM 里跑 startBot/stopBot 切片时这些是外部依赖，回填桩
        hostedSessionAttached: false,
        configureHostedSession: () => {},
        activateHostedSession: async () => {},
        detachHostedSession: () => {},
        getAutomation: () => ({ farm: true, friend_help: true, friend_steal: true }),
        runFarmTick: async () => {},
        runHelpTick: async () => {},
        runStealTick: async () => {},
        isTransientNetworkError: () => false,
        log: (...args) => logs.push(args),
        require: name => {
            if (name === '../services/ranch-session') return { ranchSession: { snapshot: () => ({ blockedScenes: [] }) } };
            if (name === '../services/ranch-automation-events') return { attachRanchAutomationEvents: () => () => {} };
            assert.equal(name, '../services/ranch');
            return { getRanchService: () => ({ getAutomationSchedule: () => ({ farm: { enabled: state.ranchDue, running: false, nextAt: 0 } }), tickAutomation: () => state.ranchTask() }) };
        },
        ranchDue: false,
        ranchTask: async () => {},
        ...overrides,
    };
    vm.createContext(state);
    vm.runInContext([resetSource, backoffSource, ranchSource, unifiedSource, scheduleSource].join(String.fromCharCode(10)), state);
    return { state, released, logs, permits: () => permits, stats: () => getAutomationLockStats().find(entry => entry.accountId === accountId) };
}

async function flush() {
    await new Promise(resolve => setImmediate(resolve));
}

test('ranch tick waits for farm/help/steal to finish under the same account lock', async () => {
    const entered = deferred();
    const finish = deferred();
    const events = [];
    const h = harness({
        nextHelpRunAt: 0,
        nextStealRunAt: 0,
        runFarmTick: async () => { events.push('farm'); entered.resolve(); await finish.promise; h.state.nextFarmRunAt = Infinity; },
        runHelpTick: async () => { events.push('help'); },
        runStealTick: async () => { events.push('steal'); },
        ranchTask: async () => { events.push('ranch'); },
    });
    const farm = h.state.runUnifiedTick();
    await entered.promise;
    h.state.ranchDue = true;
    const ranch = h.state.tickRanchAutomation();
    await flush();
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.deepEqual(events, ['farm']);
    assert.equal(h.permits(), 2, 'overlapping ranch pulses must not queue more permits');
    assert.equal(h.stats().waiting, 1);
    finish.resolve();
    await Promise.all([farm, ranch]);
    assert.deepEqual(events, ['farm', 'help', 'steal', 'ranch']);
    assert.deepEqual(h.released.sort(), [1, 2]);
    assert.equal(h.stats().locked, false);
    assert.equal(h.state.ranchAutomationRunning, false);
});

test('farm tick waits until ranch service and its scene work complete', async () => {
    const entered = deferred();
    const finish = deferred();
    const events = [];
    const h = harness({
        ranchTask: async () => { events.push('ranch:scene'); entered.resolve(); await finish.promise; events.push('ranch:done'); },
        runFarmTick: async () => { events.push('farm:scene'); h.state.nextFarmRunAt = Infinity; },
    });
    h.state.ranchDue = true;
    const ranch = h.state.tickRanchAutomation();
    await entered.promise;
    const farm = h.state.runUnifiedTick();
    await flush();
    assert.deepEqual(events, ['ranch:scene']);
    finish.resolve();
    await Promise.all([ranch, farm]);
    assert.deepEqual(events, ['ranch:scene', 'ranch:done', 'farm:scene']);
});

for (const changedState of [{ loginReady: false }, { friendSyncPaused: true }]) {
    test(`ranch rechecks ${Object.keys(changedState)[0]} after acquiring account lock`, async () => {
        const entered = deferred();
        const finish = deferred();
        let ranchRuns = 0;
        const h = harness({
            runFarmTick: async () => { entered.resolve(); await finish.promise; },
            ranchTask: async () => { ranchRuns += 1; },
        });
        const farm = h.state.runUnifiedTick();
        await entered.promise;
        h.state.ranchDue = true;
        const ranch = h.state.tickRanchAutomation();
        await flush();
        Object.assign(h.state, changedState);
        finish.resolve();
        await Promise.all([farm, ranch]);
        assert.equal(ranchRuns, 0);
        assert.equal(h.state.ranchAutomationRunning, false);
        assert.equal(h.released.length, 2);
        assert.equal(h.stats().locked, false);
    });
}

test('service failure releases ranch permit, account lock and running guard', async () => {
    let now = 1000;
    let runs = 0;
    const h = harness({ Date: { now: () => now }, ranchTask: async () => { runs += 1; throw new Error('ranch service failure'); } });
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.logs.length, 1);
    assert.equal(h.state.ranchAutomationRunning, false);
    assert.equal(h.stats().locked, false);
    assert.deepEqual(h.released, [1]);
    let farmRuns = 0;
    h.state.runFarmTick = async () => { farmRuns += 1; };
    await h.state.runUnifiedTick();
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(runs, 1, 'failed ranch work must wait for its retry deadline');
    now = h.state.nextRanchHealthCheckAt;
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(farmRuns, 1);
    assert.equal(runs, 2);
    assert.deepEqual(h.released, [1, 2, 3]);
});

test('permit rejection and lock rejection both clear overlap guard', async () => {
    const h = harness({ acquireTaskPermit: async () => { throw new Error('permit failure'); } });
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.ranchAutomationRunning, false);
    assert.deepEqual(h.released, []);
    h.state.acquireTaskPermit = async () => 'granted';
    h.state.nextRanchHealthCheckAt = 0;
    h.state.withAutomationLock = async () => { throw new Error('lock failure'); };
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.ranchAutomationRunning, false);
    assert.deepEqual(h.released, ['granted']);
});

test('stop invalidates a ranch tick waiting for the account lock', async () => {
    const entered = deferred();
    const finish = deferred();
    let ranchRuns = 0;
    const h = harness({
        runFarmTick: async () => { entered.resolve(); await finish.promise; },
        ranchTask: async () => { ranchRuns += 1; },
    });
    const farm = h.state.runUnifiedTick();
    await entered.promise;
    h.state.ranchDue = true;
    const ranch = h.state.tickRanchAutomation();
    await flush();
    h.state.stopRanchAutomationTimer();
    finish.resolve();
    await Promise.all([farm, ranch]);
    assert.equal(ranchRuns, 0);
    assert.equal(h.state.ranchAutomationRunning, false);
    assert.equal(h.released.length, 2);
});

test('old tick finalizer cannot clear a new generation running guard', async () => {
    const oldPermit = deferred();
    const newPermit = deferred();
    let requests = 0;
    let ranchRuns = 0;
    const h = harness({
        acquireTaskPermit: () => (++requests === 1 ? oldPermit.promise : newPermit.promise),
        ranchTask: async () => { ranchRuns += 1; },
    });
    h.state.ranchDue = true;
    const oldTick = h.state.tickRanchAutomation();
    h.state.startRanchAutomationTimer();
    const newTick = h.state.tickRanchAutomation();
    oldPermit.resolve('old');
    await oldTick;
    assert.equal(ranchRuns, 0, 'invalidated tick must skip service even after permit arrives');
    assert.equal(h.state.ranchAutomationRunning, true);
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(requests, 2, 'old finalizer must not allow another tick to accumulate');
    newPermit.resolve('new');
    await newTick;
    assert.equal(ranchRuns, 1);
    assert.equal(h.state.ranchAutomationRunning, false);
    assert.deepEqual(h.released, ['old', 'new']);
});

test('ranch start uses the unified scene-neutral timeout, without an interval', () => {
    let options, intervals = 0;
    const h = harness({ workerScheduler: { clear() {}, setIntervalTask() { intervals++; }, setTimeoutTask: (_key, _delay, _run, config) => { options = config; } } });
    h.state.startRanchAutomationTimer();
    assert.equal(options.scene, null);
    assert.equal(intervals, 0);
});

test('unhealthy ranch gateway backs off before requesting permits and recovers independently', async () => {
    let now = 1000;
    let checks = 0;
    let healthy = false;
    let runs = 0;
    const h = harness({
        Date: { now: () => now },
        getGatewayHealth: () => { checks += 1; return { healthy, reason: healthy ? '' : 'offline', pending: 3 }; },
        ranchTask: async () => { runs += 1; },
    });
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.nextRanchHealthCheckAt, 31000);
    assert.equal(h.permits(), 0);
    assert.equal(h.state.ranchAutomationRunning, false);
    for (now = 2000; now < 31000; now += 1000) await h.state.tickRanchAutomation();
    assert.equal(checks, 1, 'heartbeat must not repeatedly inspect the unhealthy gateway');
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.nextRanchHealthCheckAt, 91000);
    assert.equal(h.permits(), 0);
    assert.equal(h.logs.length, 1, 'same unhealthy reason should not spam logs');
    assert.match(h.logs[0][1], /牧场任务因网关不健康退避/);
    assert.equal(h.state.getBusinessDeferMs('farm'), 30000, 'ranch backoff must not advance farm backoff');
    healthy = true;
    now = 91000;
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(runs, 1);
    assert.equal(h.permits(), 1);
    assert.deepEqual(h.released, [1]);
    assert.ok(h.logs.some(entry => entry[1] === '牧场任务网关已恢复'));
    healthy = false;
    now += 1000;
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.nextRanchHealthCheckAt, now + 30000, 'successful health check resets ranch backoff');
});

test('restarting ranch timer resets the health-check deadline', async () => {
    const h = harness({ getGatewayHealth: () => ({ healthy: false, reason: 'offline' }) });
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.ok(h.state.nextRanchHealthCheckAt > 0);
    h.state.startRanchAutomationTimer();
    assert.equal(h.state.nextRanchHealthCheckAt, 0);
});

function manualHarness(overrides = {}) {
    const events = [];
    const responses = [];
    const session = {
        snapshot: () => ({ blockedScenes: [] }),
        detached: run => { events.push('detached'); return Promise.resolve().then(run); },
        inFarm: async (run, options) => { events.push(`farm:${options.manual}`); return run(); },
        inRanch: async (run, options) => { events.push(`ranch:${options.manual}`); return run(); },
    };
    const h = harness({
        withResourceVersion: run => run(),
        runWithRequestPriority: async (priority, run) => { events.push(priority); return run(); },
        handleApiCallInScene: async msg => { events.push(`business:${msg.method}`); return msg.method; },
        sendToMaster: response => responses.push(response),
        classifyError: err => ({ errorType: err.errorType }),
        serializeWorkerError: require('../src/utils/worker-api-error').serializeWorkerError,
        AutomationBusyError: require('../src/services/automation-lock').AutomationBusyError,
        beginManualIntent() { events.push('manual:begin'); },
        endManualIntent() { events.push('manual:end'); },
        holdFriendSyncPause() { h.state.friendSyncPaused = true; events.push('manual:pause'); },
        scheduleFriendSyncResume(reason, graceMs) { h.state.friendSyncPaused = false; events.push(`manual:resume:${reason}:${graceMs}`); },
        setTimeout, clearTimeout,
        ...overrides,
    });
    const locked = h.state.withAutomationLock;
    h.state.withAutomationLock = (name, run, options) => locked(name, () => {
        events.push(`lock:${name}`);
        return run();
    }, options);
    h.state.require = name => {
        if (name === '../services/friend-pool-read-window') return { isAutoReadWindow: () => true };
        if (name === '../services/ranch') return { getRanchService: () => ({ getAutomationSchedule: () => ({}) }) };
        assert.equal(name, '../services/ranch-session');
        return { ranchSession: session };
    };
    vm.runInContext(manualSource, h.state);
    return { ...h, events, responses, session };
}

for (const [method, scene, write] of [
    ['ranchAction', 'ranch', true],
    ['ranchStatus', 'ranch', false],
    ['ranchResource', 'ranch', false],
    ['ranchConnect', 'ranch', true],
    ['sellItems', 'farm', true],
    ['operateSweetPotato', 'farm', true],
    ['getSweetPotatoActivity', 'farm', false],
    ['getFriends', 'farm', false],
]) {
    test(`manual API ${method} enters ${scene} with manual intent and foreground priority`, async () => {
        const h = manualHarness();
        const result = await h.state.handleApiCall({ id: 1, method, args: [] });
        assert.equal(result, method);
        assert.deepEqual(h.events, [
            ...(method === 'operateSweetPotato' ? ['manual:begin'] : []),
            ...(write ? [`lock:manual.${method}`] : []),
            'detached', `${scene}:true`, 'foreground', `business:${method}`,
            ...(method === 'operateSweetPotato' ? ['manual:end'] : []),
        ]);
        if (write) assert.equal(h.stats().locked, false);
    });
}

test('manual farm and ranch writes wait for automation before entering any scene', async () => {
    const entered = deferred();
    const finish = deferred();
    const h = manualHarness({ runFarmTick: async () => { entered.resolve(); await finish.promise; } });
    const farm = h.state.runUnifiedTick();
    await entered.promise;
    h.events.length = 0;
    const ranchWrite = h.state.handleApiCall({ id: 1, method: 'ranchAction', args: [] });
    const farmWrite = h.state.handleApiCall({ id: 2, method: 'sellItems', args: [] });
    await flush();
    assert.deepEqual(h.events, [], 'scene acquisition must follow account-lock acquisition');
    finish.resolve();
    await Promise.all([farm, ranchWrite, farmWrite]);
    assert.deepEqual(h.events, [
        'lock:manual.ranchAction', 'detached', 'ranch:true', 'foreground', 'business:ranchAction',
        'lock:manual.sellItems', 'detached', 'farm:true', 'foreground', 'business:sellItems',
    ]);
    assert.equal(h.stats().locked, false);
});

test('automatic profile read observes quiet without pausing and skips a busy window', async () => {
    const h = manualHarness();
    h.state.waitForAutomationQuiet = async () => {
        assert.equal(h.state.friendSyncPaused, false);
        assert.equal(h.stats(), undefined, 'quiet wait must not hold the account lock');
        return { quiet: false, waitedMs: 120000 };
    };
    let resumes = 0;
    h.state.scheduleFriendSyncResume = () => { resumes++; };
    await h.state.handleApiCall({ id: 10, method: 'fetchSharerLevels', args: [[], { autoRead: true }] });
    assert.equal(h.events.length, 0, 'busy auto read must never acquire a scene or run business');
    assert.equal(h.responses.length, 1);
    assert.equal(h.responses[0].errorDetails.errorType, 'automation_busy');
    assert.equal(resumes, 0, 'quiet failure must not resume a pause owned by another task');
    h.state.waitForAutomationQuiet = async () => ({ quiet: true, waitedMs: 5000 });
    await h.state.handleApiCall({ id: 11, method: 'fetchSharerLevels', args: [[], { autoRead: true }] });
    assert.equal(h.events.at(-1), 'business:fetchSharerLevels');
    assert.equal(resumes, 1);
});

test('auto read rechecks the time window after quiet wait and after scene acquisition', async () => {
    for (const expireAt of ['quiet', 'scene']) {
        const h = manualHarness();
        let active = true;
        const originalRequire = h.state.require;
        h.state.require = name => name === '../services/friend-pool-read-window'
            ? { isAutoReadWindow: () => active } : originalRequire(name);
        h.state.waitForAutomationQuiet = async () => {
            if (expireAt === 'quiet') active = false;
            return { quiet: true, waitedMs: 5000 };
        };
        if (expireAt === 'scene') h.session.inFarm = async run => { active = false; return run(); };
        h.state.scheduleFriendSyncResume = () => {};
        await h.state.handleApiCall({ id: 15, method: 'fetchSharerLevels', args: [[], { autoRead: true }] });
        assert.ok(!h.events.includes('business:fetchSharerLevels'));
        assert.match(h.responses[0].error, /已离开自动读取时段/);
    }
});

test('offline batch read never pauses automation or enters a scene', async () => {
    const h = manualHarness({ loginReady: false });
    await h.state.handleApiCall({ id: 13, method: 'fetchSharerLevels', args: [[], { autoRead: true }] });
    assert.deepEqual(h.events, []);
    assert.match(h.responses[0].error, /账号已离线/);
    assert.equal(h.state.friendSyncPaused, false);
});

test('batch read rechecks connectivity after waiting for account lock', async () => {
    const entered = deferred();
    const finish = deferred();
    const h = manualHarness({ runFarmTick: async () => { entered.resolve(); await finish.promise; } });
    const farm = h.state.runUnifiedTick();
    await entered.promise;
    h.events.length = 0;
    const read = h.state.handleApiCall({ id: 14, method: 'fetchSharerLevels', args: [[], {}] });
    await flush();
    h.state.loginReady = false;
    finish.resolve();
    await Promise.all([farm, read]);
    assert.deepEqual(h.events, ['lock:manual.fetchSharerLevels']);
    assert.match(h.responses[0].error, /账号已离线/);
});

test('batch profile read acquires account lock before entering scene', async () => {
    const entered = deferred();
    const finish = deferred();
    const h = manualHarness({ runFarmTick: async () => { entered.resolve(); await finish.promise; } });
    h.state.scheduleFriendSyncResume = () => {};
    const farm = h.state.runUnifiedTick();
    await entered.promise;
    h.events.length = 0;
    const read = h.state.handleApiCall({ id: 12, method: 'fetchSharerLevels', args: [[], {}] });
    await flush();
    assert.deepEqual(h.events, []);
    finish.resolve();
    await Promise.all([farm, read]);
    assert.deepEqual(h.events, ['lock:manual.fetchSharerLevels', 'detached', 'farm:true', 'foreground', 'business:fetchSharerLevels']);
});

test('manual writes use a bounded lock wait shorter than the web request budget', async () => {
    const h = manualHarness();
    h.state.withAutomationLock = async (_name, _run, options) => {
        assert.equal(options.lockTimeoutMs, 5000);
        throw new h.state.AutomationBusyError('busy');
    };
    await h.state.handleApiCall({ id: 13, method: 'sellItems', args: [] });
    assert.equal(h.events.length, 0);
    assert.equal(h.responses[0].errorType, 'automation_busy');
});

test('manual scene failure responds once and releases account lock for the next request', async () => {
    const h = manualHarness();
    h.session.inRanch = async () => { throw new Error('scene unavailable'); };
    await h.state.handleApiCall({ id: 8, method: 'ranchAction', args: [] });
    assert.equal(h.responses.length, 1);
    assert.equal(h.responses[0].id, 8);
    assert.equal(h.responses[0].error, 'scene unavailable');
    assert.equal(h.stats().locked, false);
    await h.state.handleApiCall({ id: 9, method: 'sellItems', args: [] });
    assert.equal(h.events.at(-1), 'business:sellItems');
});


test('manual records bypasses the automation mutex but retains the manual scene and foreground sequence', async () => {
    const h = manualHarness();
    h.state.withAutomationLock = async () => { assert.fail('read-only records must not wait for the account mutex'); };
    await h.state.handleApiCall({ id: 20, method: 'operateSweetPotato', args: ['records', { offset: 4 }] });
    assert.deepEqual(h.events, [
        'manual:begin', 'detached', 'farm:true', 'foreground', 'business:operateSweetPotato', 'manual:end',
    ]);
    assert.equal(h.responses.length, 0);
});

test('manual records read preserves its cursor while an automatic batch still holds the account mutex', async () => {
    const entered = deferred();
    const finish = deferred();
    const h = manualHarness({ runFarmTick: async () => { entered.resolve(); await finish.promise; } });
    const automatic = h.state.runUnifiedTick();
    await entered.promise;
    h.events.length = 0;
    let cursor;
    h.state.handleApiCallInScene = async msg => { cursor = msg.args[1].offset; };
    const manual = h.state.handleApiCall({ id: 21, method: 'operateSweetPotato', args: ['records', { offset: 4 }] });
    try {
        await manual;
        assert.equal(h.stats().locked, true, 'record read must finish without releasing the automatic batch mutex');
        assert.equal(h.stats().waiting, 0);
        assert.equal(cursor, 4);
        assert.deepEqual(h.events, [
            'manual:begin', 'detached', 'farm:true', 'foreground', 'manual:end',
        ]);
    } finally {
        finish.resolve();
        await automatic;
    }
});


for (const action of ['claim', 'commission', 'exchange', 'sell']) {
    test(`manual activity ${action} pauses automation and gets manual queue priority`, async () => {
        const h = manualHarness();
        let calls = 0;
        h.state.withAutomationLock = async (_label, run, options) => {
            calls++;
            assert.equal(options.lockTimeoutMs, 30000);
            assert.equal(options.priority, 'manual');
            assert.equal(h.state.friendSyncPaused, true);
            assert.deepEqual(h.events, ['manual:begin']);
            return run();
        };
        await h.state.handleApiCall({ id: 50, method: 'operateSweetPotato', args: [action, {}] });
        assert.equal(calls, 1);
        assert.equal(h.events.at(-1), 'manual:end');
    });
}

test('manual activity lock timeout never enters the scene or retries the mutation', async () => {
    const h = manualHarness();
    h.state.withAutomationLock = async () => {
        throw new h.state.AutomationBusyError('等待自动任务锁超时（30s），本轮跳过');
    };
    await h.state.handleApiCall({ id: 51, method: 'operateSweetPotato', args: ['claim', {}] });
    assert.deepEqual(h.events, ['manual:begin', 'manual:end']);
    assert.equal(h.responses.length, 1);
    assert.match(h.responses[0].error, /30 秒.*未提交操作/);
});

test('disabled unified groups neither acquire permits nor contribute expired deadlines', async () => {
    let now = 10000;
    let waitMs;
    const h = harness({
        Date: { now: () => now }, nextFarmRunAt: 15000, nextHelpRunAt: 1, nextStealRunAt: 1,
        getAutomation: () => ({ farm: true }),
        workerScheduler: { clear() {}, setTimeoutTask: (_name, delay) => { waitMs = delay; } },
    });
    await h.state.runUnifiedTick();
    assert.equal(h.permits(), 0);
    h.state.scheduleUnifiedNextTick();
    assert.equal(waitMs, 5000, 'disabled help/steal cannot force 100ms wakeups');
    h.state.getAutomation = () => ({});
    now = 20000;
    await h.state.runUnifiedTick();
    h.state.scheduleUnifiedNextTick();
    assert.equal(h.permits(), 0);
    assert.equal(waitMs, 30000, 'all-disabled workers use the idle check');
});

test('paused unified work uses a one-second idle check and resumes its original deadlines', async () => {
    let waitMs;
    const h = harness({
        Date: { now: () => 10000 }, friendSyncPaused: true,
        nextFarmRunAt: 1, nextHelpRunAt: 1, nextStealRunAt: 1,
        workerScheduler: { clear() {}, setTimeoutTask: (_name, delay) => { waitMs = delay; } },
    });
    await h.state.runUnifiedTick();
    h.state.scheduleUnifiedNextTick();
    assert.equal(h.permits(), 0);
    assert.equal(waitMs, 1000);
    h.state.friendSyncPaused = false;
    h.state.scheduleUnifiedNextTick();
    assert.equal(waitMs, 100);
    assert.equal(h.state.nextFarmRunAt, 1);
});

test('golden-bug-only automation still schedules and runs the help group', async () => {
    let helpRuns = 0;
    const h = harness({
        getAutomation: () => ({ friend_golden_bug: true }), nextHelpRunAt: 1,
        runHelpTick: async () => { helpRuns++; },
    });
    await h.state.runUnifiedTick();
    assert.equal(helpRuns, 1);
    assert.equal(h.permits(), 1);
});

test('unified work rechecks enabled actions after waiting for a permit', async () => {
    const gate = deferred();
    let enabled = true, runs = 0;
    const h = harness({
        acquireTaskPermit: () => gate.promise,
        getAutomation: () => ({ farm: enabled }),
        runFarmTick: async () => { runs++; },
    });
    const pending = h.state.runUnifiedTick();
    await flush();
    enabled = false;
    gate.resolve('permit');
    await pending;
    assert.equal(runs, 0);
    assert.deepEqual(h.released, ['permit']);
});

test('unified lock failures back off with a cap without advancing business deadlines', async () => {
    let now = 10000, attempts = 0, waitMs;
    const h = harness({
        Date: { now: () => now }, nextFarmRunAt: 1,
        withAutomationLock: async () => { attempts++; throw new Error('lock unavailable'); },
        workerScheduler: { clear() {}, setTimeoutTask: (_name, delay) => { waitMs = delay; } },
    });
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
        await assert.rejects(h.state.runUnifiedTick(), /lock unavailable/);
        assert.equal(h.state.unifiedTickRunning, false);
        assert.equal(h.state.unifiedRetryAt, now + delay);
        assert.equal(h.state.nextFarmRunAt, 1);
        h.state.scheduleUnifiedNextTick();
        assert.equal(waitMs, delay);
        const before = attempts;
        await h.state.runUnifiedTick();
        assert.equal(attempts, before, 'early callbacks cannot queue more lock waits');
        now += delay;
    }
    let farmRuns = 0;
    h.state.withAutomationLock = async (_name, run) => run();
    h.state.runFarmTick = async () => { farmRuns++; h.state.nextFarmRunAt = now + 5000; };
    await h.state.runUnifiedTick();
    assert.equal(farmRuns, 1);
    assert.equal(h.state.unifiedRetryAt, 0);
    assert.equal(h.state.unifiedRetryDelayMs, 0);
    h.state.scheduleUnifiedNextTick();
    assert.equal(waitMs, 5000, 'successful work restores the original business schedule');
    assert.equal(h.released.length, 8);
});

test('ranch lock failures back off and recover without changing the service interval', async () => {
    let now = 10000, attempts = 0;
    const h = harness({
        Date: { now: () => now },
        withAutomationLock: async () => { attempts++; throw new Error('ranch lock unavailable'); },
    });
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
        h.state.ranchDue = true;
        await h.state.tickRanchAutomation();
        assert.equal(h.state.nextRanchHealthCheckAt, now + delay);
        assert.equal(h.state.ranchAutomationRunning, false);
        const before = attempts;
        h.state.ranchDue = true;
        await h.state.tickRanchAutomation();
        assert.equal(attempts, before);
        now += delay;
    }
    h.state.withAutomationLock = async (_name, run) => run();
    h.state.ranchDue = true;
    await h.state.tickRanchAutomation();
    assert.equal(h.state.ranchRetryDelayMs, 0);
    assert.equal(h.state.nextRanchHealthCheckAt, now + 1000);
    assert.equal(h.logs[0][2].retryInMs, 1000);
    assert.ok(h.logs[0][2].accountId.startsWith('worker-ranch-serial-'));
});

test('an old ranch failure cannot postpone a restarted timer', async () => {
    const gate = deferred();
    const h = harness({ acquireTaskPermit: () => gate.promise });
    h.state.ranchDue = true;
    const pending = h.state.tickRanchAutomation();
    h.state.startRanchAutomationTimer();
    gate.reject(new Error('old permit failed'));
    await pending;
    assert.equal(h.state.nextRanchHealthCheckAt, 0);
    assert.equal(h.state.ranchRetryDelayMs, 0);
});

test('a unified failure from before a schedule reset cannot restore stale retry state', async () => {
    const gate = deferred();
    let waitMs;
    const h = harness({
        Date: { now: () => 10000 },
        withAutomationLock: () => gate.promise,
        workerScheduler: { clear() {}, setTimeoutTask: (_name, delay) => { waitMs = delay; } },
    });
    const pending = h.state.runUnifiedTick();
    await flush();
    h.state.resetUnifiedSchedule();
    const resetDeadline = h.state.nextFarmRunAt;
    assert.equal(h.state.unifiedScheduleEpoch, 1);
    h.state.scheduleUnifiedNextTick();
    const resetWait = waitMs;
    gate.reject(new Error('old lock wait expired'));
    await assert.rejects(pending, /old lock wait expired/);
    assert.equal(h.state.unifiedRetryAt, 0);
    assert.equal(h.state.unifiedRetryDelayMs, 0);
    assert.equal(h.state.nextFarmRunAt, resetDeadline);
    assert.equal(h.state.unifiedTickRunning, false);
    h.state.scheduleUnifiedNextTick();
    assert.equal(waitMs, resetWait);
    assert.equal(h.released.length, 1);
});

test('a unified success from before a reset cannot clear the new schedule retry state', async () => {
    const gate = deferred();
    const h = harness({ withAutomationLock: () => gate.promise });
    const pending = h.state.runUnifiedTick();
    await flush();
    h.state.resetUnifiedSchedule();
    h.state.unifiedRetryAt = 123456;
    h.state.unifiedRetryDelayMs = 4000;
    gate.resolve();
    await pending;
    assert.equal(h.state.unifiedRetryAt, 123456);
    assert.equal(h.state.unifiedRetryDelayMs, 4000);
    assert.equal(h.state.unifiedTickRunning, false);
    assert.equal(h.released.length, 1);
});

// Execute the production worker functions in a VM with a deterministic timeout clock.
function deadlineHarness(options = {}) {
    let now = 10000;
    const timers = new Map();
    const groups = { farm: { enabled: true, nextAt: 15000, running: false } };
    const events = [];
    let blocked = false;
    const h = harness({
        Date: { now: () => now }, getAutomation: () => ({}),
        workerScheduler: {
            clear: key => timers.delete(key),
            setIntervalTask: () => assert.fail('ranch must not install a polling interval'),
            setTimeoutTask: (key, delay, run, config) => {
                assert.equal(config.scene, null);
                timers.set(key, { at: now + delay, run });
            },
        },
        ranchTask: async () => { events.push('ranch'); groups.farm.nextAt = now + 20000; },
        ...options,
    });
    h.state.require = name => {
        if (name === '../services/ranch-session') return { ranchSession: { snapshot: () => ({ blockedScenes: blocked ? ['ranch'] : [] }) } };
        if (name === '../services/ranch-automation-events') return { attachRanchAutomationEvents: ({ onWake }) => { h.wake = onWake; return () => {}; } };
        assert.equal(name, '../services/ranch');
        return { getRanchService: () => ({ getAutomationSchedule: () => groups, tickAutomation: () => h.state.ranchTask() }) };
    };
    return { ...h, get wake() { return h.wake; }, groups, timers, events, clock: value => { now = value; }, block: () => { blocked = true; },
        fire: async () => {
            const timer = timers.get('unified_next_tick');
            assert.ok(timer); timers.delete('unified_next_tick'); now = timer.at;
            await timer.run();
        },
    };
}

test('VM clock: ranch alone uses its deadline and never depends on farm/help/steal enabling', async () => {
    const h = deadlineHarness();
    h.state.startRanchAutomationTimer();
    assert.equal(h.timers.size, 1);
    assert.equal(h.timers.get('unified_next_tick').at, 15000);
    await h.fire();
    assert.deepEqual(h.events, ['ranch']);
    assert.equal(h.permits(), 1, 'unified ranch reuses the permit and lock');
    assert.equal(h.timers.get('unified_next_tick').at, 35000);
    assert.equal(h.stats().locked, false);
});

test('VM clock: short farm deadlines do not starve ranch and due farm wins after permit wait', async () => {
    const gate = deferred();
    const h = deadlineHarness({ acquireTaskPermit: () => gate.promise, getAutomation: () => ({ farm: true }), nextFarmRunAt: 16000 });
    h.groups.farm.nextAt = 15000;
    h.state.runFarmTick = async () => { h.events.push('farm'); h.state.nextFarmRunAt = 19000; };
    h.state.scheduleUnifiedNextTick();
    const firing = h.fire();
    h.clock(17000); gate.resolve('permit'); await firing;
    assert.deepEqual(h.events, ['farm', 'ranch']);
    assert.deepEqual(h.released, ['permit']);
    assert.equal(h.timers.get('unified_next_tick').at, 19000);
});

test('VM clock: long friend batch refreshes newly due farm once then gives ranch a turn', async () => {
    const h = deadlineHarness({ getAutomation: () => ({ farm: true, friend_help: true }), nextFarmRunAt: 12000, nextHelpRunAt: 10000 });
    h.groups.farm.nextAt = 10000;
    h.state.runHelpTick = async () => { h.events.push('help'); h.clock(14000); h.state.nextHelpRunAt = 100000; };
    h.state.runFarmTick = async () => { h.events.push('farm'); h.state.nextFarmRunAt = 16000; };
    await h.state.runUnifiedTick();
    assert.deepEqual(h.events, ['help', 'farm', 'ranch']);
});

for (const reason of ['manual', 'timeout']) test(`VM clock: ${reason} during friend batch prevents a new ranch scene`, async () => {
    const h = deadlineHarness({ getAutomation: () => ({ friend_help: true }), nextHelpRunAt: 10000 });
    h.groups.farm.nextAt = 10000;
    h.state.runHelpTick = async () => {
        if (reason === 'manual') h.state.hasManualIntent = () => true;
        else h.clock(130000);
    };
    await h.state.runUnifiedTick();
    assert.deepEqual(h.events, []);
    assert.equal(h.stats().locked, false);
});

test('VM clock: blocked ranch and running groups do not acquire a permit or spin', async () => {
    const h = deadlineHarness(); h.groups.farm.nextAt = 1; h.block();
    h.state.scheduleUnifiedNextTick();
    assert.equal(h.timers.get('unified_next_tick').at, 40000);
    await h.state.runUnifiedTick();
    assert.equal(h.permits(), 0);
});

test('VM clock: wake keeps failure backoff, coalesces timeout, and stopped epoch cannot wake', async () => {
    const h = deadlineHarness(); h.state.startRanchAutomationTimer();
    h.groups.farm.nextAt = 1;
    h.state.ranchTask = async () => { throw new Error('failure'); };
    await h.state.runUnifiedTick();
    assert.equal(h.state.nextRanchHealthCheckAt, 11000);
    for (let i = 0; i < 10; i++) h.wake();
    assert.equal(h.timers.size, 1);
    assert.equal(h.timers.get('unified_next_tick').at, 11000);
    const oldWake = h.wake; h.state.stopRanchAutomationTimer();
    h.timers.clear(); oldWake();
    assert.equal(h.timers.size, 0);
});

test('VM clock: config reset invalidates waiting unified callback and preserves new running guard', async () => {
    const oldPermit = deferred(), freshPermit = deferred(); let requests = 0;
    const h = deadlineHarness({ getAutomation: () => ({ farm: true }), nextFarmRunAt: 1,
        acquireTaskPermit: () => ++requests === 1 ? oldPermit.promise : freshPermit.promise });
    h.state.runFarmTick = async () => h.events.push('farm');
    const old = h.state.runUnifiedTick();
    h.state.resetUnifiedSchedule(); h.state.nextFarmRunAt = 1;
    const fresh = h.state.runUnifiedTick();
    oldPermit.resolve('old'); await old;
    assert.equal(h.state.unifiedTickRunning, true);
    assert.deepEqual(h.events, []);
    freshPermit.resolve('fresh'); await fresh;
    assert.deepEqual(h.events, ['farm']);
    assert.equal(h.state.unifiedTickRunning, false);
});

for (const hosted of [false, true]) test(`VM login restores one deadline timer and detaches stale event wake (hosted=${hosted})`, async () => {
    const listeners = new Map(); const callbacks = []; const bags = [];
    const noop = () => {};
    let detached = 0;
    const h = deadlineHarness({
        loginReady: false, loginEpoch: 0, isRunning: false, CONFIG: {},
        loadProto: noop, applyRuntimeConfig: noop, getConfigSnapshot: noop,
        initStatusBar: noop, setStatusPlatform: noop, sendToMaster: noop,
        networkEvents: { on: (key, fn) => listeners.set(key, fn), off: key => listeners.delete(key) },
        onWsError: null, onReconnectFailed: noop, onKickout: noop, onClientVersionUpdate: null,
        onDisconnectHandler: null, accountRunStartedAt: 0, onSellGain: null,
        onFarmHarvested: null, onDogSkillGiftPending: null,
        getBag: () => { const bag = deferred(); bags.push(bag); return bag.promise; }, getBagItems: () => [],
        getUserState: () => ({}), process: { env: {} },
        initStatsWithPersistence: noop, resetSessionGains: noop, processInviteCodes: noop,
        startFarmCheckLoop: noop, startFriendCheckLoop: noop,
        initTaskSystem: noop, startDailyRoutineTimer: noop,
        startStarActivityClaimTimer: noop, startMysteryShopAutoBuyTimer: noop, startPetAutoFeedTimer: noop,
        startMugeAutomationTimer: noop, runStartupSequence: async () => {},
        connect: (_code, ready) => callbacks.push(ready),
    });
    h.state.startMugeAutomationTimer = noop;
    // Login status timer is unrelated to ranch polling.
    h.state.workerScheduler.setIntervalTask = key => assert.equal(key, 'status_sync');
    const originalRequire = h.state.require;
    h.state.require = name => {
        if (name === '../services/pay') return { getDiamondBalance: async () => 0 };
        if (name === '../services/ranch-automation-events') return { attachRanchAutomationEvents: () => () => { detached++; } };
        return originalRequire(name);
    };
    vm.runInContext(workerSource.slice(workerSource.indexOf('async function startBot('), workerSource.indexOf('async function stopBot(')), h.state);
    await h.state.startBot({ code: 'mock', ...(hosted ? { sessionId: 'mock' } : {}) });
    const first = callbacks[0]();
    if (!hosted) {
        h.state.onDisconnectHandler();
        const second = callbacks[0]();
        bags[0].resolve({}); await first;
        assert.equal(h.state.ranchAutomationStarted, false, 'old async login cannot restore ranch state');
        assert.equal(h.timers.size, 0, 'old async login cannot install a deadline timer');
        bags[1].resolve({}); await second;
    } else await first;
    assert.equal(h.timers.size, 1);
    for (const event of ['sell', 'farmHarvested', 'dogSkillGiftPending']) assert.equal(typeof listeners.get(event), 'function');
    assert.equal(h.state.ranchAutomationStarted, true);
    h.state.onDisconnectHandler();
    assert.equal(h.state.ranchAutomationStarted, false);
    assert.ok(detached >= 1);
    const before = h.permits(); await h.state.runUnifiedTick(); assert.equal(h.permits(), before);
});
