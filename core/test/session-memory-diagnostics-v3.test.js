'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const ipc = require('../src/session/ipc');

function load(relative, stubs = {}) {
    const filename = require.resolve(relative);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, __filename: filename, __dirname: require('node:path').dirname(filename),
        Buffer, AbortController, setTimeout, clearTimeout,
        require: name => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name),
    }, { filename });
    return module.exports;
}
function memory() {
    return { heapUsed: 11, heapTotal: 22, external: 33, arrayBuffers: 44, rss: 100,
        pid: 123, threadId: 0, instanceId: 'main:123:0:2000', diagnosticIdentity: { appVersion: '2.19.3' },
        v8HeapStatistics: { heap_size_limit: 999 }, gc: { available: true },
        threadCpu: { supported: false, reason: 'thread_cpu_usage_unavailable', userMicros: null, delta: null, warmupReason: null },
        eventLoop: { supported: true, utilization: { activeMs: 3, idleMs: 7, utilization: 0.3 }, delta: null, warmupReason: 'first_sample' },
        eventLoopDelay: { supported: true, reason: 'no_observations', samples: 0, p99Ms: null },
        resourceUsage: { supported: true, majorPageFaults: null, missingFields: ['majorPageFaults'], fieldReasons: { majorPageFaults: 'not_supported_on_windows' } } };
}
function hostResult(schemaVersion = 3) { return { schemaVersion, partial: false, main: memory(), counts: { sessions: 0 }, sessions: [] }; }
async function withHost(result, fn, helloResult) {
    const original = ipc.SessionClient.open;
    let closed = 0;
    ipc.SessionClient.open = async role => {
        assert.equal(role, 'control');
        return { helloResult, close() { closed++; }, async call(op) {
            assert.equal(op, 'memoryDiagnostics');
            if (result instanceof Error) throw result;
            return result;
        } };
    };
    try { await fn(await ipc.getHostedMemoryDiagnostics()); assert.equal(closed, 1); }
    finally { ipc.SessionClient.open = original; }
}

test('IPC accepts all supported diagnostic schemas without erasing legacy data', async () => {
    for (const version of [1, 2, 3]) await withHost(hostResult(version), result => {
        assert.equal(result.schemaVersion, version);
        assert.notEqual(result.reason, 'unsupported');
        assert.equal(result.main.heapUsed, 11);
        assert.equal(result.main.threadCpu.userMicros, null);
        assert.equal(result.main.threadCpu.delta, null);
        assert.equal(result.main.eventLoop.warmupReason, 'first_sample');
        assert.equal(result.main.resourceUsage.fieldReasons.majorPageFaults, 'not_supported_on_windows');
        assert.equal(result.compatibility.observedSchemaVersion, version);
        assert.deepEqual(result.compatibility.acceptedSchemaVersions, [1, 2, 3]);
        assert.ok(result.request.sampleCompletedAt >= result.request.sampleStartedAt);
    });
    const legacy = hostResult(2);
    legacy.main = { heapUsed: 11 };
    await withHost(legacy, result => {
        assert.equal(result.partial, true);
        assert.equal(result.main.heapUsed, 11);
        assert.equal(result.reason, 'enhanced_metrics_unavailable');
        assert.equal(result.requiredUpgrade, true);
        assert.equal(result.restartScope, 'session-host');
        assert.equal(result.diagnosticIdentity, null);
    });
});

test('IPC distinguishes unknown operation, role rejection, unknown schema, malformed response and timeout', async () => {
    const cases = [
        [new Error('未知的会话操作: memoryDiagnostics FAKE-SECRET'), 'unsupported', 'unknown_operation', true],
        [new Error('此操作需要后端连接 FAKE-SECRET'), 'unsupported', 'control_role_rejected', true],
        [{ schemaVersion: 77, sessions: [] }, 'unsupported', 'unsupported_schema', null],
        [{ schemaVersion: 3 }, 'unsupported', 'malformed_response', null],
        [Object.assign(new Error('FAKE-SECRET'), { code: 'MEMORY_TIMEOUT' }), 'timeout', 'request_timeout', null],
        [Object.assign(new Error('FAKE-SECRET'), { code: 'WORKER_API_TIMEOUT' }), 'timeout', 'request_timeout', null],
        [new Error('FAKE-SECRET'), 'unavailable', 'connection_unavailable', null],
    ];
    for (const [value, reason, detail, requiredUpgrade] of cases) await withHost(value, result => {
        assert.equal(result.reason, reason);
        assert.equal(result.reasonDetail, detail);
        assert.equal(result.requiredUpgrade, requiredUpgrade);
        assert.equal(result.main, null);
        assert.equal(result.counts, null);
        assert.doesNotMatch(JSON.stringify(result), /FAKE|SECRET/);
    });
});

test('IPC detects a changed host between handshake and diagnostic result', async () => {
    const value = { ...hostResult(), hostInstanceId: '22222222-2222-2222-2222-222222222222' };
    await withHost(value, result => {
        assert.equal(result.reasonDetail, 'host_replaced');
        assert.equal(result.errorCode, 'DIAGNOSTIC_HOST_REPLACED');
        assert.equal(result.main, null);
        assert.equal(result.requiredUpgrade, null);
    }, { hostInstanceId: '11111111-1111-1111-1111-111111111111' });
});

test('IPC bounds nested diagnostics and strips payloads, credentials, extra RSS and unknown reasons', async () => {
    const value = hostResult();
    value.accountKey = 'FAKE-SECRET';
    value.main.secret = 'FAKE-SECRET';
    value.main.threadCpu.secret = 'FAKE-SECRET';
    value.main.resourceUsage.fieldReasons['FAKE-SECRET'] = 'FAKE-SECRET';
    value.sessions = [{ accountId: '1', memory: { ...memory(), secret: 'FAKE-SECRET' }, partial: true,
        reason: 'FAKE-SECRET', accountKey: 'FAKE-SECRET', network: { pending: 3, payload: 'FAKE-SECRET',
            gates: { request: { active: 1, queued: 2, maxActive: 2, maxQueued: 100,
                pacing: { baseMs: 250, jitterMs: 150 }, byPriority: { farm: 2 }, limits: { friend: { active: 2, queued: 30 } }, payload: 'FAKE-SECRET' } },
            rpc: { active: Array.from({ length: 100 }, () => ({ service: 'FAKE-SECRET', method: 'FAKE-SECRET', ageMs: 8, body: 'FAKE-SECRET' })),
                recent: [{ service: 'gamepb.friendpb.FriendService', method: 'SyncAll', status: 'timeout', elapsedMs: 55, code: -2 }] },
            requestTraceRecent: Array.from({ length: 70 }, () => ({ event: 'sent', atMs: 1, service: 'gamepb.friendpb.FriendService', method: 'SyncAll', seq: 1 })) } }];
    await withHost(value, result => {
        assert.equal(result.partial, true);
        assert.equal(result.sessions[0].network.rpc.active.length, 64);
        assert.equal(result.sessions[0].network.rpc.recent[0].method, 'SyncAll');
        assert.equal(result.sessions[0].network.rpc.recent[0].code, -2);
        assert.equal(result.sessions[0].network.requestTraceRecent[0].event, 'sent');
        assert.equal(result.sessions[0].network.gates.request.queued, 2);
        assert.equal(result.sessions[0].network.gates.request.maxQueued, 100);
        assert.equal(result.sessions[0].network.gates.request.pacing.baseMs, 250);
        assert.equal(result.sessions[0].network.gates.request.byPriority.farm, 2);
        assert.equal(result.sessions[0].network.gates.request.limits.friend.queued, 30);
        assert.equal(result.sessions[0].network.requestTraceRecent.length, 64);
        assert.equal(result.sessions[0].memory.resourceUsage, undefined);
        assert.equal(JSON.stringify(result).match(/"rss"/g).length, 1);
        assert.doesNotMatch(JSON.stringify(result), /FAKE|SECRET|payload|accountKey|"body"/);
    });
});

test('gateway keeps successful components when its memory or network getter throws', () => {
    for (const failed of ['memory', 'network']) {
        const port = new EventEmitter();
        const replies = [];
        port.postMessage = message => replies.push(message);
        load('../src/session/gateway-worker', {
            'node:worker_threads': { parentPort: port, threadId: 17 },
            '../utils/network': { networkEvents: new EventEmitter(), getMemoryDiagnostics() {
                if (failed === 'network') throw new Error('FAKE-SECRET');
                return { pending: 2 };
            } },
            '../utils/proto': {}, '../config/config': {},
            '../runtime/memory-diagnostics': { readThreadMemory() {
                if (failed === 'memory') throw new Error('FAKE-SECRET');
                return memory();
            } },
            '../runtime/diagnostic-identity': { getDiagnosticIdentity: () => ({ appVersion: '2.19.3' }) },
        });
        port.emit('message', { id: 2, op: 'memoryDiagnostics' });
        const result = replies[0].result;
        assert.equal(replies[0].ok, true);
        assert.equal(result.partial, true);
        assert.equal(result[failed], null);
        assert.ok(result[failed === 'memory' ? 'network' : 'memory']);
        assert.equal(result.componentErrors[0].component, failed);
        assert.doesNotMatch(JSON.stringify(result), /FAKE|SECRET/);
    }
});

function runtimeCollector() {
    const stubs = Object.fromEntries(['../models/store', '../config/config', '../services/push', '../services/qrlogin',
        './auto-code-refresh', './data-provider', './relogin-reminder', './runtime-state', './worker-manager', './resource-policy'].map(name => [name, {}]));
    return load('../src/runtime/runtime-engine', stubs)._test.collectRuntimeDiagnostics;
}
test('runtime global deadline bounds many workers and deduplicates real stuck probes across rounds', async () => {
    const collect = runtimeCollector(); let calls = 0; let hostCalls = 0;
    const options = runtimeOptions({ deadlineMs: 30, workerTimeoutMs: 2000,
        workers: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [String(i), { generation: 1 }])),
        callWorkerApi: () => { calls++; return new Promise(() => {}); },
        collectHost: () => { hostCalls++; return new Promise(() => {}); },
    });
    const started = Date.now();
    const first = await collect(options);
    assert.ok(Date.now() - started < 1000);
    assert.equal(first.partial, true); assert.equal(first.backend.workers.length, 80);
    assert.equal(calls, 4); assert.equal(first.sampling.inFlightWorkers, 4);
    assert.ok(first.backend.workers.some(row => row.reason === 'collection_deadline'));
    assert.ok(first.componentErrors.some(row => row.component === 'host' && row.reason === 'collection_deadline'));
    const next = await collect(options);
    assert.equal(calls, 4); assert.equal(hostCalls, 1);
    assert.ok(next.backend.workers.every(row => ['collection_in_flight', 'collection_busy'].includes(row.reason)));
});

function runtimeOptions(overrides = {}) {
    return { workers: { a: { generation: 1, requests: new Map() } },
        callWorkerApi: async () => ({ memory: memory(), partial: false }),
        readThreadMemory: memory, collectSystem: async () => ({ partial: false, cpu: { usageUsec: 12 } }),
        collectHost: async () => ({ ...hostResult(), hostInstanceId: '11111111-1111-1111-1111-111111111111' }),
        mapLimited: require('../src/runtime/memory-diagnostics').mapLimited,
        dataProvider: { getLocalDiagnosticCounts: () => ({ cache: 7 }) },
        workerManager: { getDiagnosticState: () => ({ pending: 8 }) }, globalLogs: [], accountLogs: [],
        runtimeMode: 'thread', identity: () => ({ appVersion: '2.19.3' }), ...overrides };
}

test('runtime starts host and system before worker probes and preserves worker partial evidence', async () => {
    let hostStarted = false;
    let systemStarted = false;
    const result = await runtimeCollector()(runtimeOptions({
        collectHost: async () => { hostStarted = true; return hostResult(); },
        collectSystem: async () => { systemStarted = true; return { partial: false, cpu: { pressure: 9 } }; },
        callWorkerApi: async () => {
            assert.equal(hostStarted, true); assert.equal(systemStarted, true);
            return { memory: memory(), sampleStartedAt: 21, sampleCompletedAt: 23, durationMs: 2, partial: true, work: { active: 3 }, componentErrors: [null, { component: 'network', code: 'LOCAL_COLLECTION_UNAVAILABLE' }] };
        },
    }));
    assert.equal(result.partial, true);
    assert.equal(result.backend.workers[0].partial, true);
    assert.equal(result.backend.workers[0].componentErrors[0].component, 'network');
    assert.equal(result.backend.workers[0].work.active, 3);
    assert.equal(result.backend.workers[0].collection.durationMs, 2);
    assert.equal(result.backend.workers[0].collection.sampleStartedAt, 21);
    assert.equal(result.backend.main.rss, 100);
    assert.equal(result.backend.system.cpu.pressure, 9);
    assert.equal(result.backend.localCounts.cache, 7);
    assert.equal(result.backend.manager.pending, 8);
    assert.ok(result.backend.workers[0].requestLatencyMs >= 0);
    assert.ok(result.sampleCompletedAt >= result.sampleStartedAt);
});

test('runtime classifies worker timeout, replacement, stopping and unsupported without arbitrary errors', async () => {
    const collect = runtimeCollector();
    const options = runtimeOptions({ workers: {
        timeout: { generation: 1 }, replaced: { generation: 2 }, stopping: { generation: 3, stopping: true }, old: { generation: 4 }, throw: { generation: 5 },
    } });
    options.callWorkerApi = async id => {
        if (id === 'timeout') throw Object.assign(new Error('FAKE-SECRET'), { code: 'MEMORY_TIMEOUT' });
        if (id === 'replaced') { options.workers[id] = { generation: 99 }; return { memory: memory() }; }
        if (id === 'throw') throw new Error('FAKE-SECRET');
        return null;
    };
    const result = await collect(options);
    const rows = Object.fromEntries(result.backend.workers.map(row => [row.accountId, row]));
    assert.equal(rows.timeout.errorCode, 'DIAGNOSTIC_TIMEOUT');
    assert.equal(rows.replaced.reason, 'worker_replaced');
    assert.equal(rows.replaced.observedGeneration, 99);
    assert.equal(rows.replaced.memory, undefined);
    assert.equal(rows.stopping.reason, 'stopping');
    assert.equal(rows.old.reason, 'unsupported');
    assert.equal(rows.throw.errorCode, 'DIAGNOSTIC_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(result), /FAKE|SECRET/);
});

test('runtime retains a partial sample when main, host, system or count getters throw', async () => {
    const result = await runtimeCollector()(runtimeOptions({
        readThreadMemory: () => { throw new Error('FAKE-SECRET'); },
        collectSystem: async () => { throw new Error('FAKE-SECRET'); },
        collectHost: async () => { throw new Error('FAKE-SECRET'); },
        dataProvider: { getLocalDiagnosticCounts: () => { throw new Error('FAKE-SECRET'); } },
    }));
    assert.equal(result.partial, true);
    assert.equal(result.backend.main, null);
    assert.equal(result.backend.workers[0].memory.heapUsed, 11);
    assert.equal(result.host.main, null);
    assert.equal(result.backend.system.partial, true);
    assert.deepEqual(Array.from(result.componentErrors, row => row.component).sort(), ['dataProvider', 'host', 'main', 'system']);
    assert.doesNotMatch(JSON.stringify(result), /FAKE|SECRET/);
});

test('runtime annotates host incarnation changes between samples without mixing worker generations', async () => {
    const collect = runtimeCollector();
    const hostState = {};
    const options = runtimeOptions({ hostState });
    const first = await collect(options);
    assert.equal(first.host.hostChanged, false);
    options.collectHost = async () => ({ ...hostResult(), hostInstanceId: '22222222-2222-2222-2222-222222222222' });
    const second = await collect(options);
    assert.equal(second.host.hostChanged, true);
    assert.equal(second.host.previousHostInstanceId, first.host.hostInstanceId);
    assert.equal(second.backend.workers[0].generation, 1);
});
