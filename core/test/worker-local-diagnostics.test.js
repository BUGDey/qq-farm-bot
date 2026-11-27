const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { collectWorkerDiagnostics } = require('../src/runtime/worker-local-diagnostics');

function collectors() {
    return {
        memory: () => ({ heapUsed: 100 }), network: () => ({ pending: 2 }),
        work: () => ({ schemaVersion: 1 }), scene: () => ({ epoch: 3 }),
        runtime: () => ({ loginReady: true }), caches: () => ({ friendList: { friends: 12 } }),
        schedulers: () => ({ schedulerCount: 1, schedulers: [{ taskCount: 2, tasks: [{ running: true }, { running: false }] }] }),
    };
}

test('local composition preserves counts and does not run any async or business collector', () => {
    const result = collectWorkerDiagnostics(collectors());
    assert.equal(result.partial, false);
    assert.deepEqual(result.counts, { friendsListCache: 12, schedulers: 1, scheduledTasks: 2, runningTasks: 1 });
    assert.equal(result.memory.heapUsed, 100);
});

test('one failed collector cannot discard memory and never exports its sensitive error', () => {
    const input = collectors();
    input.scene = () => { throw new Error('token=secret-and-GID-12345'); };
    const result = collectWorkerDiagnostics(input);
    assert.equal(result.partial, true);
    assert.equal(result.scene, null);
    assert.equal(result.memory.heapUsed, 100);
    assert.deepEqual(result.componentErrors, [{ component: 'scene', code: 'LOCAL_COLLECTION_UNAVAILABLE' }]);
    assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('unavailable cache and scheduler counts are null instead of false zeroes', () => {
    const result = collectWorkerDiagnostics({ memory: () => ({ heapUsed: 1 }) });
    assert.equal(result.partial, true);
    assert.equal(result.counts.friendsListCache, null);
    assert.equal(result.counts.runningTasks, null);
});

test('real worker diagnostic branch responds before acquiring any scene or automation lock', async () => {
    const filename = path.join(__dirname, '../src/core/worker.js');
    const source = fs.readFileSync(filename, 'utf8');
    const start = source.indexOf("    if (method === 'getMemoryDiagnostics') {");
    const end = source.indexOf('    // 离线提醒确认', start);
    assert.ok(start > 0 && end > start);
    const modules = {
        '../runtime/worker-local-diagnostics': { collectWorkerDiagnostics },
        '../runtime/memory-diagnostics': { readThreadMemory: () => ({ heapUsed: 123 }) },
        '../utils/network': { getMemoryDiagnostics: () => ({ pending: 4 }) },
        '../runtime/work-diagnostics': { getWorkDiagnostics: () => ({ schemaVersion: 1 }) },
        '../services/ranch-session': { ranchSession: { diagnostics: () => ({ epoch: 2 }),
            inFarm: () => assert.fail('must not acquire scene'), inRanch: () => assert.fail('must not acquire scene') } },
        '../services/friend-land-analyzer': { getFriendCacheDiagnostics: () => ({ friends: 7 }) },
        '../services/friend-api': { getFriendApiDiagnostics: () => ({ visitTokens: 5 }) },
        '../config/game-resources': { getResourceCacheDiagnostics: () => ({ configs: 3 }) },
    };
    const context = { method: 'getMemoryDiagnostics', id: 77, require: name => {
        assert.ok(modules[name], `unexpected module ${name}`); return modules[name];
    }, sendToMaster: message => { context.result = message; },
    getSchedulerRegistrySnapshot: () => ({ schedulerCount: 0, schedulers: [] }),
    getAutomation: () => ({ farm: true, token: 'must-never-export' }), CONFIG: { platform: 'wx' },
    pendingPermits: new Map(), mugeSubmitted: new Set(), resourcePolicy: {}, friendOptionsSync: null };
    for (const name of ['loginReady', 'isRunning', 'appliedConfigRevision', 'friendSyncPaused', 'batchInviteRunning',
        'unifiedTickRunning', 'farmTaskRunning', 'helpTaskRunning', 'stealTaskRunning', 'ranchAutomationRunning',
        'mugeAutomationRunning', 'starActivityClaimRunning', 'harvestSellRunning', 'nextFarmRunAt', 'nextHelpRunAt',
        'nextStealRunAt', 'nextRanchHealthCheckAt', 'unifiedRetryAt', 'unifiedRetryDelayMs', 'ranchRetryDelayMs',
        'unifiedScheduleEpoch', 'ranchAutomationEpoch']) context[name] = 0;
    vm.createContext(context);
    await vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context);
    assert.equal(context.result.id, 77);
    assert.equal(context.result.result.partial, false);
    assert.equal(context.result.result.memory.heapUsed, 123);
    assert.equal(context.result.result.counts.friendsListCache, 7);
    assert.equal(JSON.stringify(context.result).includes('must-never-export'), false);
});
