const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryDiagnostics, readThreadMemory, mapLimited, createGcTracker, memoryStats, readProcessResources } = require('../src/runtime/memory-diagnostics');

test('heap fixtures emit only finite numeric statistics and compact space snapshots', () => {
    const result = memoryStats(() => ({ heapUsed: 7, external: Infinity, arrayBuffers: -1 }),
        () => ({ used_heap_size: 42, malloced_memory: NaN, peak_malloced_memory: 99,
            number_of_native_contexts: 2, number_of_detached_contexts: 0, private: {} }),
        () => [{ space_name: 'old_space', space_size: 100, space_used_size: 80, space_available_size: 20, physical_space_size: Infinity, private: {} }]);
    assert.equal(result.heapUsed, 7);
    assert.equal(result.external, 0); assert.equal(result.arrayBuffers, 0);
    assert.deepEqual(result.v8HeapStatistics, { used_heap_size: 42, malloced_memory: 0, peak_malloced_memory: 99,
        number_of_native_contexts: 2, number_of_detached_contexts: 0 });
    assert.deepEqual(result.v8HeapSpaces, [{ name: 'old_space', space_size: 100, space_used_size: 80, space_available_size: 20, physical_space_size: 0 }]);
    assert.doesNotThrow(() => JSON.stringify(result));
});

test('GC fixtures retain bounded buckets and independent cumulative kind totals', () => {
    let mono = 0;
    const tracker = createGcTracker({ monotonicNow: () => mono, now: () => 1000 + mono, windowMs: 30, bucketCount: 3 });
    for (let i = 0; i < 1000; i++) {
        mono = i;
        tracker.record([{ detail: { kind: 1 }, startTime: i, duration: 0.25 }]);
    }
    mono = 1000; // Exactly at a bucket boundary: the oldest bucket expires.
    const report = tracker.report();
    assert.equal(report.cumulative.count, 1000);
    assert.equal(report.cumulative.byKind.minor.durationMs, 250);
    assert.equal(report.recent.count, 20);
    assert.equal(report.bucketCount, 3);
    mono = 1100;
    assert.equal(tracker.report().recent.count, 0);
    assert.equal(tracker.report().cumulative.count, 1000);
    report.cumulative.byKind.minor.count = -1;
    assert.equal(tracker.report().cumulative.byKind.minor.count, 1000);
});

test('GC observer fixture reads one approximate memory sample per major batch and exposes lifecycle', () => {
    let callback; let observed = 0; let disconnected = 0; let reads = 0;
    const tracker = createGcTracker({ monotonicNow: () => 100, now: () => 2000,
        memoryUsage: () => { reads++; return { heapUsed: 10, heapTotal: 20, external: 3, arrayBuffers: 1 }; },
        observerFactory: cb => { callback = cb; return { observe(options) { observed++; assert.deepEqual(options, { entryTypes: ['gc'] }); }, disconnect() { disconnected++; } }; } });
    assert.equal(tracker.report().observingSince, null);
    assert.equal(tracker.report().lastMajorGc, null);
    tracker.start(); tracker.start(); assert.equal(observed, 1);
    callback({ getEntries: () => [{ detail: { kind: 4 }, startTime: 10, duration: 2 },
        { detail: { kind: 4 }, startTime: 80, duration: 5 }, { detail: { kind: 8 }, startTime: 90, duration: 1 }] });
    assert.equal(reads, 1);
    assert.deepEqual(tracker.report().lastMajorGc, { sampledAt: 2000, startTimeMs: 80, durationMs: 5, observerDelayMs: 15,
        heapUsed: 10, heapTotal: 20, external: 3, arrayBuffers: 1 });
    assert.equal(tracker.report().cumulative.byKind.major.count, 2);
    assert.equal(tracker.report().cumulative.byKind.incremental.count, 1);
    assert.equal(tracker.report().observingSince, 2000);
    assert.equal(tracker.report().available, true);
    tracker.record([{ kind: 16, startTime: 95, duration: 1 }, { kind: 4, startTime: 1, duration: 1 }]);
    assert.equal(reads, 1); // Delayed older major events must not replace the latest sample.
    assert.equal(tracker.report().cumulative.byKind.weakcb.count, 1);
    tracker.report().lastMajorGc.heapUsed = -1;
    assert.equal(tracker.report().lastMajorGc.heapUsed, 10);
    tracker.dispose(); assert.equal(disconnected, 1); assert.equal(tracker.report().available, false);
});

test('GC fixtures reject invalid events, bound unknown kinds, and tolerate missing observer support', () => {
    const tracker = createGcTracker({ monotonicNow: () => 10, observerFactory: () => { throw Error('unsupported'); } });
    tracker.start(); assert.equal(tracker.report().available, false);
    tracker.record([{ kind: 1, startTime: 11, duration: 1 }, { kind: 1, startTime: -1, duration: 1 },
        { kind: 1, startTime: 1, duration: NaN }, { kind: 1, startTime: 1, duration: -1 },
        ...Array.from({ length: 1000 }, (_, i) => ({ kind: 100 + i, startTime: 1, duration: 1 }))]);
    assert.deepEqual(tracker.report().cumulative, { count: 1000, durationMs: 1000, byKind: { unknown: { count: 1000, durationMs: 1000 } } });
    tracker.record([{ kind: '__proto__', startTime: 1, duration: 1 }]);
    assert.equal(tracker.report().cumulative.byKind.unknown.count, 1001);
    assert.throws(() => createGcTracker({ bucketCount: 0 }), RangeError);
    assert.throws(() => createGcTracker({ windowMs: Infinity }), RangeError);
});

test('process resource fixtures count only bounded types and fixed listener events', () => {
    const result = readProcessResources({ getActiveResourcesInfo: () => ['Timeout', 'Timeout', '__proto__',
        ...Array.from({ length: 100 }, (_, i) => `Resource${i}`)], listenerCount: event => event === 'warning' ? 2 : 0 });
    assert.equal(result.activeResources.byType.Timeout, 2);
    assert.equal(result.activeResources.byType.__proto__, 1);
    assert.equal(Object.keys(result.activeResources.byType).length, 64);
    assert.equal(result.activeResources.otherCount, 38);
    assert.equal(result.listeners.warning, 2);
    assert.equal(Object.keys(result.listeners).length, 6);
    assert.equal(readProcessResources({ getActiveResourcesInfo: null }).activeResources.available, false);
    assert.equal(readProcessResources({ getActiveResourcesInfo() { throw Error('unsupported'); } }).activeResources.available, false);
});

test('report v2 explains natural GC approximations and preserves original schema fields', () => {
    const report = createMemoryDiagnostics({ collect: () => ({}) }).report();
    assert.equal(report.schemaVersion, 3);
    assert.ok(report.notes.some(note => note.includes('asynchronous observer')));
    assert.ok(report.notes.some(note => note.includes('No forced GC')));
    const memory = readThreadMemory();
    assert.equal(memory.nodeVersion, process.version);
    assert.equal(memory.v8Version, process.versions.v8);
    assert.ok(memory.threadUptimeSeconds >= 0);
    assert.ok(memory.diagnosticsStartedAt >= memory.processStartedAt);
    assert.ok(memory.v8HeapStatistics.used_heap_size > 0);
    assert.ok(memory.v8HeapSpaces.length > 0);
});

test('thread memory excludes shared RSS unless process sample explicitly requested', () => {
    assert.equal('rss' in readThreadMemory(), false);
    assert.ok(readThreadMemory({ includeRss: true }).rss > 0);
    assert.ok(readThreadMemory().heapUsed > 0);
});

test('sampling coalesces requests, bounds retained history, and stops retention on dispose', async () => {
    let resolve; let calls = 0; let now = 0;
    const monitor = createMemoryDiagnostics({ maxSamples: 2, now: () => ++now,
        collect: () => { calls++; return new Promise(done => { resolve = done; }); } });
    const a = monitor.sample(); const b = monitor.sample();
    assert.equal(a, b);
    await Promise.resolve();
    assert.equal(calls, 1);
    resolve({ backend: {} }); await a;
    for (let i = 0; i < 2; i++) {
        const next = monitor.sample(); await Promise.resolve(); resolve({ backend: {} }); await next;
    }
    assert.deepEqual(monitor.report().samples.map(item => item.sampledAt), [2, 3]);
    const final = monitor.sample(); await Promise.resolve(); monitor.dispose(); resolve({}); await final;
    assert.equal(monitor.report().samples.length, 2);
    await assert.rejects(monitor.sample(), /已停止/);
});

test('collector failure is recoverable and interval is unreferenced and disposed', async () => {
    let callback; let unref = false; let cleared = false; let fail = true;
    const monitor = createMemoryDiagnostics({ collect: async () => { if (fail) throw Error('test'); return {}; },
        setIntervalFn: cb => { callback = cb; return { unref() { unref = true; } }; },
        clearIntervalFn: () => { cleared = true; } });
    await assert.rejects(monitor.sample()); fail = false;
    monitor.start(); await monitor.sample(); callback(); await monitor.sample();
    assert.equal(unref, true); monitor.dispose(); assert.equal(cleared, true);
});

test('worker collection concurrency is limited and order preserved', async () => {
    let active = 0; let peak = 0;
    const rows = await mapLimited([1, 2, 3, 4, 5], 2, async n => {
        active++; peak = Math.max(peak, active); await new Promise(resolve => setImmediate(resolve)); active--; return n * 2;
    });
    assert.equal(peak, 2); assert.deepEqual(rows, [2, 4, 6, 8, 10]);
});

test('account worker diagnostics bypass scene and automation locks', async () => {
    const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
    const start = source.indexOf('async function handleApiCallInternal(msg)');
    const end = source.indexOf('    const session =', start);
    let response;
    const context = { getSchedulerRegistrySnapshot: () => ({ schedulerCount: 1, schedulers: [{ taskCount: 2, tasks: [{ running: true }, {}] }] }),
        sendToMaster: data => { response = data; },
        getAutomation: () => ({}), CONFIG: { platform: 'wx' }, resourcePolicy: {},
        loginReady: true, isRunning: true, appliedConfigRevision: 0, friendSyncPaused: false, batchInviteRunning: false,
        unifiedTickRunning: false, farmTaskRunning: false, helpTaskRunning: false, stealTaskRunning: false,
        ranchAutomationRunning: false, mugeAutomationRunning: false, starActivityClaimRunning: false, harvestSellRunning: false,
        pendingPermits: new Map(), mugeSubmitted: new Set(), friendOptionsSync: null,
        require(id) {
            if (id.endsWith('/worker-local-diagnostics')) return { collectWorkerDiagnostics: () => ({ memory: { heapUsed: 42, heapTotal: 80 }, counts: { scheduledTasks: 2, runningTasks: 1, friendsListCache: 2 } }) };
            if (id.endsWith('/memory-diagnostics')) return { readThreadMemory: () => ({ heapUsed: 42 }) };
            if (id.endsWith('/network')) return { getMemoryDiagnostics: () => ({ pending: 1 }) };
            if (id.endsWith('/work-diagnostics')) return { getWorkDiagnostics: () => ({ schemaVersion: 1 }) };
            if (id.endsWith('/ranch-session')) return { ranchSession: { diagnostics: () => ({ epoch: 1 }) } };
            if (id.endsWith('/friend-land-analyzer')) return { getFriendCacheDiagnostics: () => ({ friends: 2 }) };
            if (id.endsWith('/friend-api')) return { getFriendApiDiagnostics: () => ({ visitTokens: 0 }) };
            if (id.endsWith('/game-resources')) return { getResourceCacheDiagnostics: () => ({ configs: 1 }) };
            throw Error('Must not enter scene');
        } };
    vm.createContext(context); vm.runInContext(source.slice(start, end) + '\n}', context);
    await context.handleApiCallInternal({ id: 3, method: 'getMemoryDiagnostics' });
    assert.equal(response.result.memory.heapUsed, 42);
    assert.equal(response.result.counts.scheduledTasks, 2);
    assert.equal(response.result.counts.runningTasks, 1);
    assert.equal(response.result.counts.friendsListCache, 2);
});

test('admin memory routes fail closed and return only provider diagnostics', async () => {
    const routes = new Map();
    require('../src/controllers/admin-log-routes').registerAdminLogRoutes({
        app: { get: (url, ...handlers) => routes.set(url, handlers), post: (url, ...handlers) => routes.set(url, handlers) },
        provider: { getMemoryDiagnostics: () => ({ samples: [] }), sampleMemoryDiagnostics: async () => ({ sampledAt: 1 }) }
    });
    let status; let body;
    const res = { status(n) { status = n; return this; }, json(data) { body = data; }, setHeader() {} };
    routes.get('/api/admin/diagnostics/memory')[0]({}, res);
    assert.equal(status, 403);
    await routes.get('/api/admin/diagnostics/memory/sample')[1]({}, res);
    assert.deepEqual(body, { ok: true, data: { sampledAt: 1 } });
});
