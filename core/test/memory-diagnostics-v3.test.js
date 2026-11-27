const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreadDiagnostics, createMemoryDiagnostics, readThreadMemory, readResourceUsage, MAX_SERIALIZED_BYTES } = require('../src/runtime/memory-diagnostics');

function fixture(overrides = {}) {
    const state = { mono: 0, wall: 1000, thread: { user: 1000, system: 500 }, process: { user: 4000, system: 2000 },
        elu: { active: 100, idle: 400 }, count: 0, resets: 0, enables: 0, disables: 0, gcStarts: 0, gcDisposes: 0 };
    const histogram = { enable() { state.enables++; }, disable() { state.disables++; },
        reset() { state.resets++; state.count = 0; }, percentile: n => ({ 50: 2e6, 95: 4e6, 99: 6e6 })[n],
        get count() { return state.count; }, max: 10e6, mean: 3e6 };
    const monitor = createThreadDiagnostics({ now: () => state.wall, monotonicNow: () => state.mono,
        threadCpuUsage: () => ({ ...state.thread }), cpuUsage: () => ({ ...state.process }),
        eventLoopUtilization: () => ({ ...state.elu }), histogramFactory: options => { assert.equal(options.resolution, 250); return histogram; },
        resourceUsage: () => ({ userCPUTime: 1500, systemCPUTime: 1000, minorPageFault: 10, majorPageFault: 2,
            fsRead: 3, fsWrite: 4, voluntaryContextSwitches: 5, involuntaryContextSwitches: 6,
            argv: 'SECRET', maxRSS: 100000, path: 'SECRET' }),
        memoryUsage: () => ({ rss: 100, heapUsed: 7, heapTotal: 10, external: 2, arrayBuffers: 1 }),
        heapStatistics: () => ({ used_heap_size: 7 }), heapSpaces: () => [], identity: () => ({ appVersion: '2.19.3' }),
        resources: () => ({ activeResources: { available: true, byType: {} }, listeners: {} }),
        gcFactory: () => ({ start() { state.gcStarts++; }, report: () => ({ available: true, observingSince: 1000 }), dispose() { state.gcDisposes++; } }),
        pid: 123, currentThreadId: 7, role: 'worker', platform: 'linux', uptime: () => 3, ...overrides });
    return { monitor, state, histogram };
}

function advance(state, mono) { state.mono = mono; state.wall = 1000 + mono; }

test('CPU fixtures convert microseconds to single-core percent and allow process usage above 100%', () => {
    const { monitor, state } = fixture();
    const first = monitor.read({ includeRss: true });
    assert.equal(first.threadCpu.userMicros, 1000);
    assert.equal(first.threadCpu.delta, null); assert.equal(first.threadCpu.percentSingleCore, null);
    assert.equal(first.threadCpu.warmupReason, 'first_sample'); assert.equal(first.threadCpu.windowMs, null);
    assert.equal(first.processCpu.delta, null);
    advance(state, 200); state.thread = { user: 51000, system: 25500 }; state.process = { user: 454000, system: 152000 };
    const next = monitor.read({ includeRss: true });
    assert.deepEqual(next.threadCpu.delta, { userMicros: 50000, systemMicros: 25000 });
    assert.equal(next.threadCpu.windowMs, 200); assert.equal(next.threadCpu.percentSingleCore, 37.5);
    assert.equal(next.processCpu.percentAllCores, 300);
    assert.equal(next.samplingWindow.windowMs, 200); assert.equal(next.samplingWindow.previousSampleAt, 1000);
    assert.equal(next.samplingWindow.monotonicStartMs, 0); assert.equal(next.samplingWindow.monotonicEndMs, 200);
    assert.equal(next.role, 'worker'); assert.equal(next.instanceId, 'worker:123:7:1000');
    monitor.dispose();
});

test('process metrics and RSS are opt-in and thread CPU never falls back to process counters', () => {
    let processCalls = 0;
    const { monitor } = fixture({ threadCpuUsage: null, cpuUsage: () => { processCalls++; return { user: 9, system: 10 }; } });
    const row = monitor.read();
    assert.equal(processCalls, 0); assert.equal('processCpu' in row, false); assert.equal('resourceUsage' in row, false);
    assert.equal('rss' in row, false); assert.equal(row.threadCpu.supported, false);
    assert.equal(row.threadCpu.reason, 'thread_cpu_usage_unavailable'); assert.equal(row.threadCpu.userMicros, null);
    assert.equal(row.threadCpu.percentSingleCore, null); assert.equal(row.capabilities.processCpu.reason, 'process_metrics_not_requested');
    const processRow = monitor.read({ includeRss: true });
    assert.equal(processCalls, 1); assert.equal(processRow.processCpu.userMicros, 9); assert.equal(processRow.rss, 100);
    monitor.dispose();
});

test('CPU duplicate samples preserve baseline and counter/clock resets restart the window', () => {
    const { monitor, state } = fixture();
    monitor.read(); state.thread.user += 1000;
    assert.equal(monitor.read().threadCpu.warmupReason, 'non_positive_window');
    advance(state, 100); state.thread.user += 49000;
    assert.equal(monitor.read().threadCpu.percentSingleCore, 50);
    advance(state, 200); state.thread = { user: 0, system: 0 };
    assert.equal(monitor.read().threadCpu.warmupReason, 'counter_reset');
    advance(state, 50); state.thread.user = 100;
    assert.equal(monitor.read().threadCpu.warmupReason, 'monotonic_clock_reset');
    advance(state, 150); state.thread = { user: 50100, system: 25000 };
    const recovered = monitor.read().threadCpu;
    assert.equal(recovered.windowMs, 100); assert.equal(recovered.percentSingleCore, 75);
    monitor.dispose();
});

test('CPU missing/failed/invalid samples remain null and recover without inventing zero CPU', () => {
    let reads = 0;
    const { monitor, state } = fixture({ threadCpuUsage() {
        reads++;
        if (reads === 1) throw Error('SECRET PATH');
        return reads === 2 ? { user: NaN, system: -1 } : { user: 1000, system: 500 };
    } });
    assert.equal(monitor.read().threadCpu.reason, 'cpu_usage_read_failed');
    advance(state, 10);
    const invalid = monitor.read().threadCpu;
    assert.equal(invalid.reason, 'invalid_counter_sample'); assert.equal(invalid.userMicros, null);
    advance(state, 20); assert.equal(monitor.read().threadCpu.warmupReason, 'first_sample');
    assert.equal(JSON.stringify(monitor.read()).includes('SECRET'), false);
    monitor.dispose();
});

test('ELU reports cumulative and delta milliseconds independently from CPU', () => {
    const { monitor, state } = fixture();
    const first = monitor.read();
    assert.deepEqual(first.eventLoop.utilization, { activeMs: 100, idleMs: 400, utilization: 0.2 });
    assert.equal(first.eventLoop.delta, null); assert.equal(first.eventLoop.warmupReason, 'first_sample');
    advance(state, 100); state.elu = { active: 110, idle: 490 }; state.thread.user += 50000;
    const second = monitor.read();
    assert.deepEqual(second.eventLoop.delta, { activeMs: 10, idleMs: 90, utilization: 0.1 });
    assert.equal(second.threadCpu.percentSingleCore, 50); assert.equal(second.eventLoop.windowMs, 100);
    advance(state, 200); state.elu = { active: 0, idle: 0 };
    assert.equal(monitor.read().eventLoop.warmupReason, 'counter_reset');
    monitor.dispose();
});

test('ELU and lag feature detection identify unsupported APIs', () => {
    const { monitor } = fixture({ eventLoopUtilization: null, histogramFactory: null });
    const row = monitor.read();
    assert.equal(row.eventLoop.supported, false); assert.equal(row.eventLoop.utilization, null);
    assert.equal(row.eventLoop.reason, 'event_loop_utilization_unavailable');
    assert.equal(row.eventLoopDelay.supported, false); assert.equal(row.eventLoopDelay.samples, null);
    assert.equal(row.eventLoopDelay.p99Ms, null); assert.equal(row.eventLoopDelay.reason, 'monitor_event_loop_delay_unavailable');
    monitor.dispose();
});

test('lag histograms report exact observation windows, convert ns to ms and reset each window', () => {
    const { monitor, state } = fixture();
    assert.equal(state.enables, 1); assert.equal(state.gcStarts, 1); // Started before any read.
    const first = monitor.read().eventLoopDelay;
    assert.equal(first.samples, 0); assert.equal(first.reason, 'no_observations'); assert.equal(first.meanMs, null);
    assert.equal(state.resets, 0);
    advance(state, 500); state.count = 2;
    const second = monitor.read().eventLoopDelay;
    assert.deepEqual(second, { supported: true, reason: null, resolutionMs: 250, samples: 2,
        observedSince: 1000, sampledAt: 1500, windowMs: 500, p50Ms: 2, p95Ms: 4, p99Ms: 6, maxMs: 10, meanMs: 3 });
    assert.equal(state.resets, 1);
    advance(state, 1000);
    const empty = monitor.read().eventLoopDelay;
    assert.equal(empty.observedSince, 1500); assert.equal(empty.windowMs, 500); assert.equal(empty.samples, 0);
    assert.equal(empty.p99Ms, null); assert.equal(empty.reason, 'no_observations'); assert.equal(state.resets, 2);
    monitor.dispose(); monitor.dispose(); assert.equal(state.disables, 1); assert.equal(state.gcDisposes, 1);
});

test('lag empty/invalid/count-unavailable histograms never leak NaN, bigint or sentinel extrema', () => {
    const { monitor, state, histogram } = fixture();
    histogram.mean = NaN; histogram.max = Number.MAX_SAFE_INTEGER;
    advance(state, 500); state.count = 0n;
    const empty = monitor.read().eventLoopDelay;
    assert.equal(empty.samples, 0); assert.equal(empty.maxMs, null); assert.equal(empty.meanMs, null);
    advance(state, 1000); state.count = 3n;
    const invalid = monitor.read().eventLoopDelay;
    assert.equal(invalid.meanMs, null); assert.equal(invalid.reason, 'invalid_histogram_sample');
    advance(state, 1500); state.count = undefined;
    const absent = monitor.read().eventLoopDelay;
    assert.equal(absent.samples, null); assert.equal(absent.reason, 'histogram_sample_count_unavailable');
    assert.doesNotThrow(() => JSON.stringify(absent)); monitor.dispose();
});

test('lag clock rollback resets its window and failed histograms are explicitly unavailable', () => {
    const { monitor, state } = fixture();
    advance(state, 500); monitor.read(); advance(state, 100);
    assert.equal(monitor.read().eventLoopDelay.reason, 'monotonic_clock_reset');
    advance(state, 600); state.count = 1;
    assert.equal(monitor.read().eventLoopDelay.windowMs, 500); monitor.dispose();
    const broken = fixture({ histogramFactory() { throw Error('SECRET'); } }).monitor;
    assert.equal(broken.read().eventLoopDelay.reason, 'event_loop_delay_initialization_failed'); broken.dispose();
    assert.throws(() => fixture({ resolutionMs: 50 }), /at least 100ms/);
});

test('resourceUsage includes only bounded process counters, missing values remain null', () => {
    const { monitor } = fixture();
    const row = monitor.read({ includeRss: true }).resourceUsage;
    assert.deepEqual(row, { supported: true, reason: null, userCpuMicros: 1500, systemCpuMicros: 1000,
        minorPageFaults: 10, majorPageFaults: 2, fsRead: 3, fsWrite: 4, voluntaryContextSwitches: 5,
        involuntaryContextSwitches: 6, missingFields: [], fieldReasons: {} });
    assert.equal(readResourceUsage(null).reason, 'process_resource_usage_unavailable');
    assert.equal(readResourceUsage(() => { throw Error('SECRET'); }).reason, 'process_resource_usage_read_failed');
    const partial = readResourceUsage(() => ({ fsRead: 0, fsWrite: NaN }));
    assert.equal(partial.fsRead, 0); assert.equal(partial.fsWrite, null);
    assert.equal(partial.reason, 'resource_usage_fields_unavailable'); assert.equal(partial.missingFields.length, 7);
    monitor.dispose();
});

test('Windows resource counters unsupported by Node remain null even when the API returns zero', () => {
    const { monitor } = fixture({ platform: 'win32' });
    const row = monitor.read({ includeRss: true }).resourceUsage;
    assert.equal(row.minorPageFaults, 10); assert.equal(row.fsRead, 3);
    for (const key of ['majorPageFaults', 'voluntaryContextSwitches', 'involuntaryContextSwitches']) {
        assert.equal(row[key], null); assert.equal(row.fieldReasons[key], 'not_supported_on_windows');
    }
    assert.equal(row.missingFields.length, 3); monitor.dispose();
});

test('history count and JSON byte budgets evict oldest samples with truthful retention totals', async () => {
    let counter = 0;
    const monitor = createMemoryDiagnostics({ collect: () => ({ data: 'x'.repeat(30), seq: ++counter }),
        now: () => counter, maxSamples: 3, maxSerializedBytes: 160, onDispose: null });
    for (let i = 0; i < 4; i++) await monitor.sample();
    const report = monitor.report();
    assert.equal(report.schemaVersion, 3); assert.ok(report.samples.length < 3);
    assert.equal(report.samples.at(-1).seq, 4); assert.ok(report.retention.evictedSamples > 0);
    assert.equal(report.retention.retainedSerializedBytes,
        report.samples.reduce((total, row) => total + Buffer.byteLength(JSON.stringify(row)), 0));
    assert.ok(report.retention.retainedSerializedBytes <= 160); monitor.dispose();
});

test('oversized samples become bounded partial markers and tiny budgets do not retain them', async () => {
    const monitor = createMemoryDiagnostics({ collect: () => ({ data: 'x'.repeat(1000) }), maxSerializedBytes: 200, now: () => 7, onDispose: null });
    await monitor.sample();
    const report = monitor.report();
    assert.equal(report.samples[0].partial, true); assert.equal(report.samples[0].reason, 'sample_exceeds_serialized_budget');
    assert.equal(report.retention.oversizedSamples, 1); assert.ok(report.retention.retainedSerializedBytes <= 200); monitor.dispose();
    const tiny = createMemoryDiagnostics({ collect: () => ({ data: 'large' }), maxSerializedBytes: 1, onDispose: null });
    await tiny.sample(); assert.equal(tiny.report().samples.length, 0); assert.equal(tiny.report().retention.oversizedSamples, 1); tiny.dispose();
    assert.equal(createMemoryDiagnostics({ collect: () => ({}), onDispose: null }).report().retention.maxSerializedBytes, MAX_SERIALIZED_BYTES);
});

test('collector, sample and report snapshots cannot mutate retained diagnostic history', async () => {
    const data = { nested: { value: 1 } };
    const monitor = createMemoryDiagnostics({ collect: () => data, onDispose: null });
    const row = await monitor.sample();
    data.nested.value = 2; row.nested.value = 3;
    const report = monitor.report(); report.samples[0].nested.value = 4; report.retention.retainedSerializedBytes = 0;
    assert.equal(monitor.report().samples[0].nested.value, 1); assert.ok(monitor.report().retention.retainedSerializedBytes > 0);
    monitor.dispose();
});

test('monitor disposal tears down attached thread observations exactly once', () => {
    const { monitor: thread, state } = fixture();
    const monitor = createMemoryDiagnostics({ collect: () => thread.read(), onDispose: () => thread.dispose() });
    monitor.dispose(); monitor.dispose(); assert.equal(state.disables, 1); assert.equal(state.gcDisposes, 1);
    assert.throws(() => createMemoryDiagnostics({ maxSerializedBytes: 0 }), /retention bounds/);
});

test('runtime read preserves memory schema and exposes only serializable runtime identity', () => {
    const row = readThreadMemory({ includeRss: true });
    assert.equal(row.diagnosticIdentity.appVersion, require('../package.json').version);
    assert.equal(typeof row.instanceId, 'string'); assert.ok(row.heapUsed > 0); assert.ok(row.rss > 0);
    assert.equal(typeof row.capabilities.threadCpu.supported, 'boolean');
    if (typeof process.threadCpuUsage !== 'function') {
        assert.equal(row.threadCpu.supported, false); assert.equal(row.threadCpu.userMicros, null);
    }
    assert.ok(row.gc.observingSince <= row.samplingWindow.sampledAt);
    assert.equal('env' in row.diagnosticIdentity, false); assert.equal('argv' in row, false);
    assert.doesNotThrow(() => JSON.stringify(row));
});
