const { threadId } = require('node:worker_threads');
const { performance, PerformanceObserver } = require('node:perf_hooks');

const INTERVAL_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 288;
const GC_WINDOW_MS = 5 * 60 * 1000;
const MAX_ACTIVE_RESOURCE_TYPES = 64;
const LISTENER_EVENTS = ['warning', 'unhandledRejection', 'uncaughtException', 'uncaughtExceptionMonitor', 'beforeExit', 'exit'];
const GC_KIND_NAMES = { 1: 'minor', 4: 'major', 8: 'incremental', 16: 'weakcb' };
const diagnosticsStartedAt = Date.now();
const diagnosticsStartTime = performance.now();
const processStartedAt = Math.round(diagnosticsStartedAt - process.uptime() * 1000);
let gcTracker;

function finiteNumber(value) {
    return Number.isFinite(value) && value >= 0 ? value : 0;
}

function memoryStats(memoryUsage = process.memoryUsage, heapStatistics = () => require('node:v8').getHeapStatistics(),
    heapSpaces = () => require('node:v8').getHeapSpaceStatistics()) {
    const memory = memoryUsage();
    const stats = heapStatistics();
    const spaces = heapSpaces();
    const result = {};
    for (const key of ['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers']) result[key] = finiteNumber(memory[key]);
    const heap = {};
    for (const key of ['total_heap_size', 'total_heap_size_executable', 'total_physical_size', 'total_available_size',
        'used_heap_size', 'heap_size_limit', 'malloced_memory', 'peak_malloced_memory', 'does_zap_garbage',
        'number_of_native_contexts', 'number_of_detached_contexts']) {
        if (stats[key] !== undefined) heap[key] = finiteNumber(stats[key]);
    }
    result.v8HeapStatistics = heap;
    result.v8HeapSpaces = Array.isArray(spaces) ? spaces.map(space => {
        const item = { name: String(space.space_name || '') };
        for (const key of ['space_size', 'space_used_size', 'space_available_size', 'physical_space_size']) {
            if (space[key] !== undefined) item[key] = finiteNumber(space[key]);
        }
        return item;
    }) : [];
    return result;
}

function createGcTracker({ now = Date.now, monotonicNow = () => performance.now(), memoryUsage = process.memoryUsage,
    windowMs = GC_WINDOW_MS, bucketCount = 30, observerFactory = callback => new PerformanceObserver(callback) } = {}) {
    if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isInteger(bucketCount) || bucketCount < 1 || bucketCount > 300) {
        throw new RangeError('Invalid GC window bounds');
    }
    const bucketMs = windowMs / bucketCount;
    const buckets = new Array(bucketCount);
    const cumulative = { count: 0, durationMs: 0, byKind: {} };
    let observer; let observingSince = null; let lastMajorGc; let available = false;
    const add = (target, kind, duration) => {
        const row = target.byKind[kind] || (target.byKind[kind] = { count: 0, durationMs: 0 });
        row.count++; row.durationMs += duration; target.count++; target.durationMs += duration;
    };
    function record(list) {
        const current = monotonicNow();
        let latestMajor = null;
        for (const entry of list) {
            const rawKind = entry.detail && entry.detail.kind !== undefined ? entry.detail.kind : entry.kind;
            const kind = Object.hasOwn(GC_KIND_NAMES, rawKind) ? GC_KIND_NAMES[rawKind] : 'unknown';
            if (!Number.isFinite(entry.duration) || entry.duration < 0 || !Number.isFinite(entry.startTime) || entry.startTime < 0 || entry.startTime > current) continue;
            add(cumulative, kind, entry.duration);
            if (kind === 'major' && (!latestMajor || entry.startTime >= latestMajor.startTimeMs)) {
                latestMajor = { startTimeMs: entry.startTime, durationMs: entry.duration };
            }
            const tick = Math.floor(entry.startTime / bucketMs);
            if (tick >= Math.floor(current / bucketMs) - bucketCount + 1) {
                const index = tick % bucketCount;
                if (!buckets[index] || buckets[index].tick < tick) buckets[index] = { tick, count: 0, durationMs: 0, byKind: {} };
                if (buckets[index].tick === tick) add(buckets[index], kind, entry.duration);
            }
        }
        // Sample once after a delivered batch: delivery may occur well after GC and
        // other allocations/collections. This is an observation, not a retained live heap.
        if (latestMajor && (!lastMajorGc || latestMajor.startTimeMs >= lastMajorGc.startTimeMs)) {
            const memory = memoryUsage();
            lastMajorGc = { sampledAt: now(), ...latestMajor,
                observerDelayMs: Math.max(0, monotonicNow() - latestMajor.startTimeMs - latestMajor.durationMs),
                heapUsed: finiteNumber(memory.heapUsed), heapTotal: finiteNumber(memory.heapTotal),
                external: finiteNumber(memory.external), arrayBuffers: finiteNumber(memory.arrayBuffers) };
        }
    }
    function start() {
        if (observer) return;
        try {
            observer = observerFactory(list => record(list.getEntries()));
            observer.observe({ entryTypes: ['gc'] });
            observingSince = now(); available = true;
        } catch { if (observer && observer.disconnect) observer.disconnect(); observer = null; available = false; }
    }
    function report() {
        const currentTick = Math.floor(monotonicNow() / bucketMs);
        const recent = { count: 0, durationMs: 0, byKind: {} };
        for (const bucket of buckets) {
            if (!bucket || bucket.tick <= currentTick - bucketCount || bucket.tick > currentTick) continue;
            recent.count += bucket.count; recent.durationMs += bucket.durationMs;
            for (const [kind, row] of Object.entries(bucket.byKind)) {
                const target = recent.byKind[kind] || (recent.byKind[kind] = { count: 0, durationMs: 0 });
                target.count += row.count; target.durationMs += row.durationMs;
            }
        }
        return { available, observingSince, cumulative: { ...cumulative,
            byKind: Object.fromEntries(Object.entries(cumulative.byKind).map(([kind, row]) => [kind, { ...row }])) },
        recent, lastMajorGc: lastMajorGc ? { ...lastMajorGc } : null, windowMs, bucketMs, bucketCount };
    }
    return { start, record, report, dispose() { if (observer && observer.disconnect) observer.disconnect(); observer = null; available = false; } };
}

function getGcTracker() {
    if (!gcTracker) { gcTracker = createGcTracker(); gcTracker.start(); }
    return gcTracker;
}

function readProcessResources({ getActiveResourcesInfo = process.getActiveResourcesInfo, listenerCount = event => process.listenerCount(event) } = {}) {
    const byType = {}; let otherCount = 0; let available = false;
    try {
        if (typeof getActiveResourcesInfo === 'function') {
            const types = getActiveResourcesInfo(); available = true;
            for (const type of types) {
                if (typeof type !== 'string') continue;
                if (Object.hasOwn(byType, type)) byType[type]++;
                else if (Object.keys(byType).length < MAX_ACTIVE_RESOURCE_TYPES) Object.defineProperty(byType, type, { value: 1, enumerable: true, writable: true });
                else otherCount++;
            }
        }
    } catch { available = false; }
    return { activeResources: { available, byType, otherCount, maxTypes: MAX_ACTIVE_RESOURCE_TYPES },
        listeners: Object.fromEntries(LISTENER_EVENTS.map(event => [event, finiteNumber(listenerCount(event))])) };
}

function readThreadMemory({ includeRss = false } = {}) {
    const memory = memoryStats();
    const gc = getGcTracker().report();
    const { rss, ...threadMemory } = memory;
    return { pid: process.pid, threadId, processUptimeSeconds: process.uptime(), threadUptimeSeconds: (performance.now() - diagnosticsStartTime) / 1000,
        nodeVersion: process.version, v8Version: process.versions.v8, processStartedAt, diagnosticsStartedAt, ...threadMemory,
        ...(includeRss ? { rss } : {}), gc, ...readProcessResources() };
}

// Bounded fan-out prevents a large account list from creating a burst of requests.
async function mapLimited(items, concurrency, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            results[index] = await fn(items[index], index);
        }
    }));
    return results;
}

function createMemoryDiagnostics({ collect, intervalMs = INTERVAL_MS, maxSamples = MAX_SAMPLES,
    now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
    const samples = [];
    let pending = null;
    let timer = null;
    let disposed = false;
    function sample() {
        if (disposed) return Promise.reject(new Error('内存诊断已停止'));
        if (pending) return pending;
        pending = Promise.resolve().then(collect).then(data => {
            const entry = { ...data, sampledAt: now() };
            if (!disposed) {
                samples.push(entry);
                if (samples.length > maxSamples) samples.splice(0, samples.length - maxSamples);
            }
            return entry;
        }).finally(() => { pending = null; });
        return pending;
    }
    return {
        sample,
        report: () => ({ schemaVersion: 2, intervalMs, maxSamples, samples: samples.slice(), notes: [
        'All memory sizes are bytes; v8HeapStatistics and v8HeapSpaces are numeric snapshots.',
        'GC metrics start at observingSince on the first read in each thread; earlier collections are unavailable. No forced GC or heap snapshot is taken.',
        'lastMajorGc is one memory read at asynchronous observer delivery for the latest major entry in that batch, not the exact post-GC heap or proof of a leak; subsequent allocations and GC may already have occurred.',
        'recent GC totals use fixed time buckets and cover approximately windowMs (up to bucketMs shorter); cumulative totals cover all valid events delivered since observation began.',
        'threadUptimeSeconds measures monotonic time since diagnostic module initialization, not exact worker creation time. processStartedAt is an approximate wall-clock process start; pid/threadId and diagnosticsStartedAt identify incarnations.',
        'Active resource counts and listener counts describe this isolate/process view; resources are type counts only and excess distinct types are grouped in otherCount.',
        'RSS is process-wide; do not sum RSS for threads sharing a pid. arrayBuffers is included in external; do not add them together.',
        'Samples and bounded GC history reset when the backend restarts.'] }),
        start() {
            if (timer || disposed) return;
            timer = setIntervalFn(() => { void sample().catch(() => {}); }, intervalMs);
            if (timer && timer.unref) timer.unref();
            void sample().catch(() => {});
        },
        dispose() { disposed = true; if (timer) clearIntervalFn(timer); timer = null; }
    };
}

module.exports = { INTERVAL_MS, MAX_SAMPLES, GC_WINDOW_MS, readThreadMemory, mapLimited, createMemoryDiagnostics,
    createGcTracker, memoryStats, readProcessResources };
