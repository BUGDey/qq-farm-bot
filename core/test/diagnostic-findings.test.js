'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeDiagnosticHistory } = require('../src/runtime/diagnostic-findings');

function memory(threadId = 1, overrides = {}) {
    return { pid: 100, threadId, instanceId: `worker:100:${threadId}:1000`, heapUsed: 100, heapTotal: 200,
        external: 20, arrayBuffers: 10, v8HeapSpaces: [{ name: 'old_space', space_size: 160, space_used_size: 80 }],
        diagnosticIdentity: { appVersion: '2.19.3', buildCommit: null, sourceFingerprint: 'a'.repeat(64), sourceFingerprintStatus: { complete: true } },
        threadCpu: { supported: true, reason: null, delta: { userMicros: 24000000, systemMicros: 3000000 }, windowMs: 300000, percentSingleCore: 9 },
        eventLoopDelay: { supported: true, reason: null, samples: 1200, windowMs: 300000,
            resolutionMs: 250, p95Ms: 251, p99Ms: 260, maxMs: 280 }, ...overrides };
}
function worker(index = 1, overrides = {}) {
    return { accountId: `acct${index}`, generation: 1, partial: false, memory: memory(index),
        network: { pending: 0, health: { oldestPendingAgeMs: 0 }, gates: { request: { queued: 0, oldestWaitMs: 0 } } }, ...overrides };
}
function sample(at, workers = [worker()], overrides = {}) {
    return { sampledAt: at, partial: false, backend: { main: memory(0, { instanceId: 'main:100:0:1000', rss: 500 }), workers },
        host: { enabled: false }, ...overrides };
}
function finding(result, code) { return result.findings.find(row => row.code === code); }
function deepFreeze(value) {
    if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(deepFreeze); }
    return value;
}

test('empty, malformed and schema 1/2 histories state unavailable coverage without invented zero CPU', () => {
    const empty = analyzeDiagnosticHistory(undefined);
    assert.equal(empty.memoryTrend.reason, 'no_samples');
    assert.equal(empty.latest.processRss.observedTotalBytes, null);
    assert.equal(empty.window.spanMs, null);
    assert.deepEqual(empty.findings, []);
    const legacy = [1, 2].map((schemaVersion, index) => sample(1000 + index * 300000, [worker(1, {
        memory: { heapUsed: 5, heapTotal: 10, processCpu: { percentAllCores: 900 } },
    })], { schemaVersion, host: { supported: false, partial: true, reason: 'unsupported' } }));
    const result = analyzeDiagnosticHistory(legacy);
    assert.equal(result.coverage.validSamples, 2);
    assert.equal(result.coverage.partialSamples, 2);
    assert.equal(result.coverage.threadCpu.missing, 2);
    assert.equal(result.coverage.host.unsupportedSamples, 2);
    assert.ok(result.coverage.buildIdentity.unconfirmed > 0);
    assert.deepEqual(result.latest.workerCpuTop, []);
    assert.equal(result.memoryTrend.available, false);
    assert.equal(finding(result, 'HOST_UPGRADE_REQUIRED'), undefined);
    assert.equal(finding(result, 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
    const malformed = analyzeDiagnosticHistory([null, {}, sample(1000, [null])]);
    assert.equal(malformed.coverage.invalidSamples, 2);
    assert.equal(malformed.coverage.missingWorkerMemory, 1);
    assert.equal(malformed.memoryTrend.available, false);
    assert.doesNotThrow(() => JSON.stringify(malformed));
});

test('same worker complete endpoints separate retained heap capacity, used heap, old_space and RSS', () => {
    const first = sample(1000);
    const last = sample(301000, [worker(1, { memory: memory(1, { heapUsed: 140, heapTotal: 300,
        v8HeapSpaces: [{ name: 'old_space', space_size: 240, space_used_size: 100 }] }) })]);
    const result = analyzeDiagnosticHistory([first, last]);
    assert.equal(result.memoryTrend.available, true);
    assert.equal(result.memoryTrend.sampleCount, 2);
    assert.equal(result.memoryTrend.spanMs, 300000);
    assert.deepEqual(result.memoryTrend.workerTotals.heapUsed, { available: true, reason: null, from: 100, to: 140, deltaBytes: 40 });
    assert.equal(result.memoryTrend.workerTotals.heapTotal.deltaBytes, 100);
    assert.equal(result.memoryTrend.workerTotals.oldSpaceCapacity.deltaBytes, 80);
    assert.equal(result.memoryTrend.workerTotals.oldSpaceUsed.deltaBytes, 20);
    assert.equal(result.memoryTrend.workers[0].instanceId, 'worker:100:1:1000');
    assert.equal(result.latest.workerCpuTop[0].accountId, 'acct1');
    assert.equal(result.latest.workerCpuTop[0].percentSingleCore, 9);
    assert.equal(finding(result, 'WORKER_HEAP_ENDPOINT_INCREASE').observed.heapUsed.deltaBytes, 40);
    assert.deepEqual(result.window, { fromSampledAt: 1000, toSampledAt: 301000, spanMs: 300000, timestampedSamples: 2 });
    assert.ok(result.notes.some(note => note.includes('单核')));
    assert.ok(result.notes.some(note => note.includes('不能证明泄漏')));
});

test('generation, worker membership, main/thread incarnation, duplicates and clock rollback stop comparisons', () => {
    const first = sample(1000);
    const cases = [
        [sample(301000, [worker(1, { generation: 2 })]), 'worker_set_or_generation_changed'],
        [sample(301000, [worker(1, { memory: memory(1, { instanceId: 'worker:100:1:2000' }) })]), 'worker_set_or_generation_changed'],
        [sample(301000, [worker(), worker(2)]), 'worker_set_or_generation_changed'],
        [sample(301000, [worker(), worker()]), 'duplicate_worker_identity'],
        [sample(1000), 'non_increasing_sample_time'],
        [sample(301000, [worker()], { backend: { main: memory(0, { instanceId: 'main:100:0:9999' }), workers: [worker()] } }), 'main_instance_changed'],
    ];
    for (const [last, reason] of cases) {
        const result = analyzeDiagnosticHistory([first, last]);
        assert.equal(result.memoryTrend.available, false, reason);
        assert.equal(result.memoryTrend.reason, reason);
        assert.equal(finding(result, 'WORKER_HEAP_ENDPOINT_INCREASE'), undefined);
    }
});

test('partial samples are hard boundaries, including component errors even if outer flag is false', () => {
    const first = sample(1000);
    for (const middle of [sample(301000, [worker()], { partial: true }),
        sample(301000, [worker(1, { componentErrors: [{ component: 'work', message: 'PRIVATE' }] })]),
        sample(301000, [worker(1, { memory: null })])]) {
        const result = analyzeDiagnosticHistory([first, middle, sample(601000)]);
        assert.equal(result.memoryTrend.available, false);
        assert.equal(result.memoryTrend.reason, 'partial_or_invalid_sample');
        assert.equal(result.coverage.partialSamples, 1);
    }
    const resumed = analyzeDiagnosticHistory([first, sample(301000, [worker()], { partial: true }), sample(601000), sample(901000)]);
    assert.equal(resumed.memoryTrend.available, true);
    assert.equal(resumed.memoryTrend.sampleCount, 2);
    assert.equal(resumed.memoryTrend.fromSampledAt, 601000);
    const latestPartial = analyzeDiagnosticHistory([first, sample(301000, [worker()], { partial: true })]);
    assert.equal(latestPartial.memoryTrend.reason, 'latest_sample_partial_or_invalid');
});

test('reordering the same worker identity set remains comparable and metric absence is not zero', () => {
    const first = sample(1000, [worker(1), worker(2)]);
    const last = sample(301000, [worker(2, { memory: memory(2, { heapUsed: 160, external: null, v8HeapSpaces: [] }) }), worker(1)]);
    const result = analyzeDiagnosticHistory([first, last]);
    assert.equal(result.memoryTrend.available, true);
    assert.equal(result.memoryTrend.workerTotals.heapUsed.deltaBytes, 60);
    assert.equal(result.memoryTrend.workerTotals.external.available, false);
    assert.equal(result.memoryTrend.workerTotals.external.to, null);
    assert.equal(result.memoryTrend.workerTotals.oldSpaceUsed.available, false);
});

test('same pid thread RSS is counted once and missing pid RSS stays uncounted', () => {
    const current = sample(1000, [worker(1, { memory: memory(1, { rss: 500 }) }), worker(2, { memory: memory(2, { rss: 600 }) }),
        worker(3, { memory: memory(3, { pid: undefined, rss: 9999 }) })],
    { host: { supported: true, main: memory(0, { pid: 200, instanceId: 'host:200:0:1000', rss: 700 }), sessions: [
        { memory: memory(1, { pid: 200, instanceId: 'gateway:200:1:1000', rss: 700 }) },
    ] } });
    const rss = analyzeDiagnosticHistory([current]).latest.processRss;
    assert.equal(rss.processCount, 2);
    assert.equal(rss.observedTotalBytes, 1200);
    assert.equal(rss.processes[0].rssBytes, 500);
    assert.equal(rss.processes[0].readings, 3);
    assert.equal(rss.processes[0].conflictingReadings, 1);
    assert.equal(rss.missingPid, 1);
});

test('CPU unsupported/warmup/invalid states stay separate, and ELU cannot stand in for CPU', () => {
    const current = sample(1000, [
        worker(1, { memory: memory(1, { threadCpu: { supported: false, reason: 'not_supported' }, eventLoop: { utilization: 1 } }) }),
        worker(2, { memory: memory(2, { threadCpu: { supported: true, delta: null, windowMs: null, percentSingleCore: null } }) }),
        worker(3, { memory: memory(3, { threadCpu: { supported: true, delta: { userMicros: -1, systemMicros: 2 }, windowMs: 1, percentSingleCore: 100 } }) }),
        worker(4, { memory: memory(4, { threadCpu: { supported: true, reason: 'cpu_usage_read_failed', delta: null, windowMs: null, percentSingleCore: null } }) }),
    ]);
    const result = analyzeDiagnosticHistory([current]);
    assert.deepEqual(result.coverage.threadCpu, { available: 0, missing: 0, unsupported: 1, warmup: 1, invalid: 2 });
    assert.deepEqual(result.latest.workerCpuTop, []);
});

test('latest loop delay, pending ages and queue stages carry exact numeric evidence', () => {
    const current = sample(301000, [worker(1, { memory: memory(1, { eventLoopDelay: {
        supported: true, reason: null, samples: 50, windowMs: 300000, p95Ms: 400, p99Ms: 1500, maxMs: 2500, resolutionMs: 250,
    } }), network: { pending: 2, health: { oldestPendingAgeMs: 33000 }, gates: {
        request: { queued: 3, oldestWaitMs: 45000 }, ace: { queued: 0, oldestWaitMs: 90000 },
    } }, work: { automation: { state: { waiting: 1, oldestWaitMs: 70000 } },
        scene: { state: { queued: 2, oldestWaitMs: 65000 } }, scheduler: { state: { running: 3, active: [{ ageMs: 99000 }] } } } })]);
    const result = analyzeDiagnosticHistory([current]);
    assert.equal(finding(result, 'EVENT_LOOP_DELAY_HIGH').observed.workers[0].p99Ms, 1500);
    assert.deepEqual(finding(result, 'LONG_PENDING_OR_QUEUE_WAIT').observed.queues.map(row => [row.stage, row.count, row.ageMs]),
        [['automation_wait', 1, 70000], ['scene_wait', 2, 65000], ['request_gate', 3, 45000], ['rpc_pending', 2, 33000]]);
    assert.equal(finding(result, 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
});

test('sustained CPU requires complete same-incarnation consecutive high windows', () => {
    const high = at => sample(at, [worker(1, { memory: memory(1, { threadCpu: {
        supported: true, reason: null, delta: { userMicros: 250000000, systemMicros: 5000000 }, windowMs: 300000, percentSingleCore: 85,
    } }) })]);
    const result = analyzeDiagnosticHistory([high(1000), high(301000)]);
    assert.equal(finding(result, 'WORKER_CPU_SUSTAINED_HIGH').observed.workers[0].minPercentSingleCore, 85);
    assert.equal(finding(result, 'WORKER_CPU_SUSTAINED_HIGH').observed.workers[0].spanMs, 300000);
    assert.equal(finding(analyzeDiagnosticHistory([high(1000)]), 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
    assert.equal(finding(analyzeDiagnosticHistory([high(1000), sample(301000), high(601000)]), 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
    const replaced = high(301000); replaced.backend.workers[0].generation++;
    assert.equal(finding(analyzeDiagnosticHistory([high(1000), replaced]), 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
    const brief = high(301000); brief.backend.workers[0].memory.threadCpu.windowMs = 1;
    assert.equal(finding(analyzeDiagnosticHistory([high(1000), brief]), 'WORKER_CPU_SUSTAINED_HIGH'), undefined);
    assert.equal(finding(result, 'WORKER_CPU_SUSTAINED_HIGH').observed.workers[0].coveredSpanMs, 300000);
});

test('natural major GC needs distinct events and is described as asynchronous observations', () => {
    const withGc = (at, event, used) => sample(at, [worker(1, { memory: memory(1, { gc: { available: true,
        lastMajorGc: { sampledAt: at - 10, startTimeMs: event, heapUsed: used, heapTotal: 200, observerDelayMs: 5 } } }) })]);
    const first = withGc(1000, 10, 50), last = withGc(301000, 10000, 60);
    const result = analyzeDiagnosticHistory([first, last]);
    const evidence = finding(result, 'NATURAL_MAJOR_GC_OBSERVATION_DELTA');
    assert.equal(evidence.observed.workers[0].heapUsedDeltaBytes, 10);
    assert.equal(evidence.observed.workers[0].first.observerDelayMs, 5);
    assert.match(evidence.message, /异步观察/);
    assert.equal(finding(analyzeDiagnosticHistory([first, withGc(301000, 10, 90)]), 'NATURAL_MAJOR_GC_OBSERVATION_DELTA'), undefined);
});

test('host upgrades require explicit evidence, and complete fingerprint or commit confirms build identity', () => {
    const current = sample(1000, [worker(1, { memory: memory(1, { diagnosticIdentity: {
        appVersion: '2.19.4', buildCommit: 'b'.repeat(40), sourceFingerprint: 'c'.repeat(64), sourceFingerprintStatus: { complete: false },
    } }) })], { host: { supported: false, partial: true, reason: 'unsupported', requiredUpgrade: true } });
    const result = analyzeDiagnosticHistory([current]);
    assert.equal(result.coverage.host.requiredUpgradeSamples, 1);
    assert.ok(finding(result, 'HOST_UPGRADE_REQUIRED'));
    assert.ok(finding(result, 'MIXED_APP_VERSIONS'));
    assert.equal(finding(result, 'MIXED_SOURCE_FINGERPRINTS'), undefined);
    assert.equal(result.coverage.buildIdentity.confirmed, 2);
    assert.equal(result.coverage.buildIdentity.unconfirmed, 1);
    const noHost = sample(1000); delete noHost.host;
    assert.equal(analyzeDiagnosticHistory([noHost]).coverage.host.missingSamples, 1);
});

test('unsafe account/instance/build strings, arbitrary errors, paths, environment and raw memory never escape', () => {
    const secret = 'GID-123456789-TOKEN-/private/path';
    const current = sample(1000, [worker(1, { accountId: secret, componentErrors: [{ message: secret }],
        memory: memory(1, { instanceId: secret, diagnosticIdentity: { appVersion: secret, buildCommit: secret, sourceFingerprint: secret },
            env: { TOKEN: secret }, path: secret, arbitrary: secret }), network: { error: { message: secret } } }), worker(2, { accountId: 'a12' })]);
    const before = JSON.stringify(current);
    const result = analyzeDiagnosticHistory(deepFreeze([current]));
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /GID-|TOKEN|private|arbitrary|"env"|"memory"/);
    assert.equal(result.latest.workerCpuTop[0].accountId, 'worker-index-1');
    assert.equal(result.latest.workerCpuTop[0].instanceId, null);
    assert.equal(result.latest.workerCpuTop[1].accountId, 'a12');
    assert.equal(JSON.stringify(current), before);
    result.latest.workerCpuTop[1].accountId = 'modified';
    assert.equal(current.backend.workers[1].accountId, 'a12');
});

test('incomplete host and missing base heap fields are coverage gaps and hard continuity boundaries', () => {
    for (const host of [{ supported: false }, {}, { supported: true, main: memory(0), sessions: [{ partial: true }] }]) {
        const result = analyzeDiagnosticHistory([sample(1000), sample(301000, [worker()], { host })]);
        assert.equal(result.coverage.host.partialSamples, 1);
        assert.equal(result.memoryTrend.reason, 'latest_sample_partial_or_invalid');
        assert.equal(finding(result, 'HOST_UPGRADE_REQUIRED'), undefined);
    }
    const middle = sample(301000, [worker(1, { memory: memory(1, { heapUsed: null }) })]);
    const result = analyzeDiagnosticHistory([sample(1000), middle, sample(601000)]);
    assert.equal(result.coverage.partialSamples, 1);
    assert.equal(result.coverage.partialWorkers, 1);
    assert.equal(result.memoryTrend.reason, 'partial_or_invalid_sample');
});

test('a full bounded history compares complete worker sets without cross-worker scans', () => {
    const workers = Array.from({ length: 512 }, (_, index) => worker(index + 1));
    const history = Array.from({ length: 288 }, (_, index) => sample(index * 300000, workers));
    const result = analyzeDiagnosticHistory(history);
    assert.equal(result.coverage.completeSamples, 288);
    assert.equal(result.coverage.truncatedSamples, 0);
    assert.equal(result.memoryTrend.available, true);
    assert.equal(result.memoryTrend.sampleCount, 288);
    assert.equal(result.memoryTrend.workerTotals.heapUsed.deltaBytes, 0);
    assert.equal(result.memoryTrend.workerCount, 512);
    assert.equal(result.memoryTrend.workers.length, 8);
    assert.ok(JSON.stringify(result).length < 30000);
});

test('reports bound input analysis, finding counts and all ranked evidence arrays', () => {
    const workers = Array.from({ length: 600 }, (_, index) => worker(index + 1, { memory: memory(index + 1, {
        threadCpu: { supported: true, delta: { userMicros: 1000000, systemMicros: 0 }, windowMs: 1000, percentSingleCore: index + 1 },
        eventLoopDelay: { supported: true, samples: 1, windowMs: 1000, p99Ms: 1000 + index },
    }), network: { pending: 1, health: { oldestPendingAgeMs: 40000 + index } } }));
    const history = Array.from({ length: 300 }, (_, index) => sample(index * 300000, workers));
    const result = analyzeDiagnosticHistory(history);
    assert.equal(result.coverage.analyzedSamples, 288);
    assert.equal(result.coverage.omittedSamples, 12);
    assert.equal(result.coverage.truncatedSamples, 288);
    assert.equal(result.coverage.workerObservations, 288 * 512);
    assert.equal(result.latest.workerCpuTop.length, 8);
    assert.equal(result.latest.workerCpuTop[0].percentSingleCore, 512);
    assert.equal(result.latest.workerCpuOmitted, 504);
    assert.ok(result.findings.length <= 16);
    for (const row of result.findings) {
        assert.ok(['info', 'warning'].includes(row.severity));
        assert.ok(row.message && row.code && row.observed);
        for (const value of Object.values(row.observed)) if (Array.isArray(value)) assert.ok(value.length <= 8);
    }
    assert.ok(JSON.stringify(result).length < 30000);
});
