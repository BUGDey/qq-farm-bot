'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const workerFilename = path.join(__dirname, '../src/core/worker.js');
const workerSource = fs.readFileSync(workerFilename, 'utf8');
const syncStatusStart = workerSource.indexOf('function syncStatus() {');
assert.notEqual(syncStatusStart, -1, 'worker must contain syncStatus()');
assert.equal(syncStatusStart, workerSource.lastIndexOf('function syncStatus() {'));
// Execute the real file-tail function, without loading the worker or any game services.
const syncStatusScript = new vm.Script(workerSource.slice(syncStatusStart), {
    filename: workerFilename,
    lineOffset: workerSource.slice(0, syncStatusStart).split('\n').length - 1,
});

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function harness() {
    let now = 1_000_000;
    const sent = [];
    const statsRecords = [];
    const fixture = {
        userState: { name: 'fixture', level: 5, exp: 50, gold: 1200, coupon: 25, diamond: 8, goldBean: 3 },
        ws: { readyState: 1 },
        limits: { help: 100, steal: 50 },
        operations: { harvest: 2, steal: 1 },
        diamondCache: { diamond: 8, updatedAt: now - 5000 },
        ranchSchedule: { nextAt: now + 90_000, tasks: [{ key: 'collect', nextAt: now + 90_000 }] },
        ranchStats: { operations: { collect: 3 }, operationsTotal: { collect: 10 } },
        sceneScheduler: { scene: 'farm', queued: 0, switching: false },
        automation: { farm: true, friend_help: true, friend_steal: true, ranch: true },
        levelProgress: { current: 50, needed: 100, percent: 50 },
        uptime: undefined,
        levelForecast: { source: 'history', automatic: true, estimatedAt: 2_000_000, scheduledExp: 0 },
    };
    const modules = {
        '../services/friend': { getOperationLimits: () => fixture.limits },
        '../services/stats': {
            getStats(statusData, userState, connected, limits, uptime) {
                assert.equal(statusData, state.statusData);
                assert.equal(userState, fixture.userState);
                assert.equal(limits, fixture.limits);
                const stats = {
                    connection: { connected },
                    status: { ...userState },
                    uptime: fixture.uptime ?? uptime,
                    operations: plain(fixture.operations),
                    limits: plain(limits),
                };
                statsRecords.push({ stats, status: stats.status });
                return stats;
            },
        },
        '../services/farm-diamond-cache': {
            saveFarmDiamond(accountId, diamond) {
                assert.equal(accountId, 'status-dedup-fixture');
                return { ...fixture.diamondCache, diamond };
            },
            readFarmDiamond: () => ({ ...fixture.diamondCache }),
        },
        '../services/ranch': {
            getRanchService: () => ({
                getAutomationSchedule: () => plain(fixture.ranchSchedule),
                getOperationStats: () => plain(fixture.ranchStats),
            }),
        },
        '../services/level-forecast': { getLevelForecast: () => ({ ...fixture.levelForecast, generatedAt: now }) },
        '../services/ranch-session': { ranchSession: { snapshot: () => plain(fixture.sceneScheduler) } },
    };
    const state = {
        process: { send() {}, env: { FARM_ACCOUNT_ID: 'status-dedup-fixture' } },
        parentPort: null,
        Date: { now: () => now },
        loginReady: true,
        statusData: {},
        accountRunStartedAt: now - 100_000,
        nextFarmRunAt: now + 120_000,
        nextHelpRunAt: now + 150_000,
        nextStealRunAt: now + 180_000,
        appliedConfigRevision: 7,
        lastStatusHash: '',
        lastStatusSentAt: 0,
        resourcePolicy: { statusFullSyncIntervalMs: 60_000 },
        getUserState: () => fixture.userState,
        getWs: () => fixture.ws,
        getLevelExpProgress: () => plain(fixture.levelProgress),
        getAutomation: () => plain(fixture.automation),
        sendToMaster: message => sent.push(plain(message)),
        require(id) {
            assert.ok(Object.hasOwn(modules, id), `Unexpected dependency: ${id}`);
            return modules[id];
        },
    };
    vm.createContext(state);
    syncStatusScript.runInContext(state);
    return {
        state, fixture, sent, statsRecords,
        sync: () => state.syncStatus(),
        advance(ms) { now += ms; },
        now: () => now,
    };
}

const volatileChanges = [
    ['forecast observation time', h => { h.advance(1000); }, data => data.levelForecast.generatedAt, 1_001_000],
    ['historical forecast estimate', h => { h.fixture.levelForecast.estimatedAt += 1000; }, data => data.levelForecast.estimatedAt, 2_001_000],
    ['uptime', h => { h.fixture.uptime = 101; }, data => data.uptime, 101],
    ['diamondCachedAt', h => { h.fixture.diamondCache.updatedAt += 1000; }, data => data.status.diamondCachedAt, 996_000],
    ['nextChecks', h => {
        h.state.nextFarmRunAt += 1000;
        h.state.nextHelpRunAt += 2000;
        h.state.nextStealRunAt += 3000;
    }, data => plain(data.nextChecks), { farmRemainSec: 121, helpRemainSec: 152, stealRemainSec: 183, friendRemainSec: 183 }],
];

for (const [name, change, read, expected] of volatileChanges) {
    test(`syncStatus does not send again when only ${name} changes`, () => {
        const h = harness();
        h.sync();
        assert.equal(h.sent.length, 1);
        change(h);
        h.sync();
        assert.equal(h.sent.length, 1, `${name} alone must not defeat status deduplication`);
        assert.deepEqual(read(h.statsRecords.at(-1).stats), expected, 'the live stats must still be refreshed');
    });
}

test('syncStatus sends complete live stats at 60s + 1ms, but not at exactly 60s', () => {
    const h = harness();
    h.sync();
    const first = h.sent[0].data;
    h.advance(60_000);
    h.fixture.diamondCache.updatedAt = h.now();
    h.sync();
    assert.equal(h.sent.length, 1, 'volatile changes must not send at the exact heartbeat boundary');
    h.advance(1);
    h.fixture.diamondCache.updatedAt = h.now();
    h.sync();
    assert.equal(h.sent.length, 2);
    const heartbeat = h.sent[1];
    assert.equal(heartbeat.type, 'status_sync');
    assert.deepEqual(heartbeat.data, plain(h.statsRecords.at(-1).stats));
    assert.equal(heartbeat.data.uptime, 160);
    assert.equal(heartbeat.data.status.diamondCachedAt, 1_060_001);
    assert.equal(heartbeat.data.status.diamondCached, 8);
    assert.deepEqual(heartbeat.data.nextChecks, {
        farmRemainSec: 60, helpRemainSec: 90, stealRemainSec: 120, friendRemainSec: 120,
    });
    assert.deepEqual(heartbeat.data.ranchNextChecks, h.fixture.ranchSchedule);
    assert.deepEqual(heartbeat.data.ranchStats, h.fixture.ranchStats);
    assert.deepEqual(heartbeat.data.sceneScheduler, h.fixture.sceneScheduler);
    assert.deepEqual(heartbeat.data.automation, h.fixture.automation);
    assert.deepEqual(heartbeat.data.levelProgress, h.fixture.levelProgress);
    assert.equal(heartbeat.data.configRevision, 7);
    assert.equal(first.uptime, 100);
    assert.equal(first.status.diamondCachedAt, 995_000);
    assert.equal(first.nextChecks.farmRemainSec, 120);
    h.sync();
    assert.equal(h.sent.length, 2, 'the heartbeat must also update the last-send time');
});

const businessChanges = [
    ['forecast crop data', h => { h.fixture.levelForecast.scheduledExp += 100; }, data => data.levelForecast.scheduledExp],
    ['forecast availability', h => { h.fixture.levelForecast.source = 'unavailable'; }, data => data.levelForecast.source],
    ...['gold', 'coupon', 'diamond', 'goldBean'].map(key => [
        `${key} balance`, h => { h.fixture.userState[key] += 1; }, data => data.status[key],
    ]),
    ['WebSocket connection', h => { h.fixture.ws.readyState = 3; }, data => data.connection.connected],
    ['login readiness', h => { h.state.loginReady = false; }, data => data.connection.connected],
    ['operations', h => { h.fixture.operations.harvest += 1; }, data => data.operations.harvest],
    ['ranch schedule', h => { h.fixture.ranchSchedule.tasks[0].nextAt += 1000; }, data => data.ranchNextChecks.tasks[0].nextAt],
    ['ranch operations', h => { h.fixture.ranchStats.operations.collect += 1; }, data => data.ranchStats.operations.collect],
    ['scene scheduler', h => { h.fixture.sceneScheduler.scene = 'ranch'; }, data => data.sceneScheduler.scene],
    ['automation settings', h => { h.fixture.automation.farm = false; }, data => data.automation.farm],
    ['configRevision', h => { h.state.appliedConfigRevision += 1; }, data => data.configRevision],
];

for (const [name, change, read] of businessChanges) {
    test(`syncStatus sends a changed ${name} immediately, without waiting for the heartbeat`, () => {
        const h = harness();
        h.sync();
        const previous = read(h.sent[0].data);
        const previousSentAt = h.state.lastStatusSentAt;
        change(h);
        h.sync();
        assert.equal(h.sent.length, 2, `${name} must send even at the same clock time`);
        assert.equal(h.state.lastStatusSentAt, previousSentAt);
        assert.notDeepEqual(read(h.sent[1].data), previous);
        assert.deepEqual(h.sent[1].data, plain(h.statsRecords.at(-1).stats));
        h.sync();
        assert.equal(h.sent.length, 2, 'the newly sent business state must become the deduplication baseline');
    });
}

test('stable hashing preserves uptime, nextChecks and the original stats.status object on every path', () => {
    const h = harness();
    h.sync();
    h.advance(1000);
    h.fixture.diamondCache.updatedAt = h.now();
    h.sync();
    assert.equal(h.sent.length, 1);
    h.advance(59_001);
    h.fixture.diamondCache.updatedAt = h.now();
    h.sync();
    assert.equal(h.sent.length, 2);
    assert.equal(h.statsRecords.length, 3);
    for (const { stats, status } of h.statsRecords) {
        assert.equal(stats.status, status, 'hashing must not replace the original status object');
        assert.ok(Object.hasOwn(stats, 'uptime'), 'hashing must not delete stats.uptime');
        assert.ok(Object.hasOwn(stats, 'nextChecks'), 'hashing must not delete stats.nextChecks');
        assert.ok(Object.hasOwn(status, 'diamondCachedAt'), 'hashing must not delete stats.status.diamondCachedAt');
        assert.equal(status.diamondCached, 8);
        assert.equal(status.gold, 1200);
        assert.deepEqual(stats.operations, { harvest: 2, steal: 1 });
    }
    assert.deepEqual(h.statsRecords.map(({ stats }) => stats.uptime), [100, 101, 160]);
    assert.deepEqual(h.statsRecords.map(({ status }) => status.diamondCachedAt), [995_000, 1_001_000, 1_060_001]);
    assert.deepEqual(h.statsRecords.map(({ stats }) => stats.nextChecks.farmRemainSec), [120, 119, 60]);
    assert.deepEqual(h.fixture.userState, {
        name: 'fixture', level: 5, exp: 50, gold: 1200, coupon: 25, diamond: 8, goldBean: 3,
    });
});
