const { threadId, isMainThread } = require('node:worker_threads');
const { performance, PerformanceObserver, monitorEventLoopDelay } = require('node:perf_hooks');
const { getDiagnosticIdentity } = require('./diagnostic-identity');

const INTERVAL_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 288;
const MAX_SERIALIZED_BYTES = 32 * 1024 * 1024;
const EVENT_LOOP_DELAY_RESOLUTION_MS = 250;
const GC_WINDOW_MS = 5 * 60 * 1000;
const MAX_ACTIVE_RESOURCE_TYPES = 64;
const LISTENER_EVENTS = ['warning', 'unhandledRejection', 'uncaughtException', 'uncaughtExceptionMonitor', 'beforeExit', 'exit'];
const GC_KIND_NAMES = { 1: 'minor', 4: 'major', 8: 'incremental', 16: 'weakcb' };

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

function nonnegativeOrNull(value) {
    return Number.isFinite(value) && value >= 0 ? value : null;
}

// Each reader receives a monotonic sample boundary. Repeated timestamps do not
// consume the baseline; rollbacks/counter resets establish a fresh warmup point.
function createDeltaReader(read, fields, { unsupportedReason, failureReason }) {
    let previous = null;
    return function sample(at) {
        const base = { supported: typeof read === 'function', reason: null, values: null, delta: null,
            windowMs: null, warmupReason: null };
        if (!base.supported) return { ...base, reason: unsupportedReason };
        let values;
        try {
            const raw = read();
            values = Object.fromEntries(fields.map(key => [key, nonnegativeOrNull(raw && raw[key])]));
        } catch { return { ...base, reason: failureReason }; }
        if (Object.values(values).some(value => value === null)) return { ...base, reason: 'invalid_counter_sample' };
        const result = { ...base, values };
        if (!Number.isFinite(at) || at < 0) return { ...result, reason: 'invalid_monotonic_clock' };
        if (!previous) {
            previous = { at, values };
            return { ...result, warmupReason: 'first_sample' };
        }
        const elapsed = at - previous.at;
        if (elapsed <= 0) {
            if (elapsed < 0) previous = { at, values };
            return { ...result, warmupReason: elapsed < 0 ? 'monotonic_clock_reset' : 'non_positive_window' };
        }
        if (fields.some(key => values[key] < previous.values[key])) {
            previous = { at, values };
            return { ...result, warmupReason: 'counter_reset' };
        }
        result.delta = Object.fromEntries(fields.map(key => [key, values[key] - previous.values[key]]));
        result.windowMs = elapsed;
        previous = { at, values };
        return result;
    };
}

function createCpuReader(read, percentField, unavailableReason) {
    const sample = createDeltaReader(read, ['user', 'system'], {
        unsupportedReason: unavailableReason, failureReason: 'cpu_usage_read_failed',
    });
    return at => {
        const row = sample(at);
        return { supported: row.supported, reason: row.reason, userMicros: row.values && row.values.user,
            systemMicros: row.values && row.values.system,
            delta: row.delta ? { userMicros: row.delta.user, systemMicros: row.delta.system } : null,
            windowMs: row.windowMs, [percentField]: row.delta ? (row.delta.user + row.delta.system) / (row.windowMs * 1000) * 100 : null,
            percentBasis: 'one_core_100_percent', warmupReason: row.warmupReason };
    };
}

function createEluReader(read) {
    const sample = createDeltaReader(read, ['active', 'idle'], {
        unsupportedReason: 'event_loop_utilization_unavailable', failureReason: 'event_loop_utilization_read_failed',
    });
    function format(values) {
        if (!values) return null;
        const total = values.active + values.idle;
        return { activeMs: values.active, idleMs: values.idle, utilization: total > 0 ? values.active / total : 0 };
    }
    return at => {
        const row = sample(at);
        return { supported: row.supported, reason: row.reason, utilization: format(row.values), delta: format(row.delta),
            windowMs: row.windowMs, warmupReason: row.warmupReason };
    };
}

function createEventLoopDelayReader({ histogramFactory, resolutionMs, now, monotonicNow }) {
    if (!Number.isInteger(resolutionMs) || resolutionMs < 100) throw new RangeError('Event loop delay resolution must be at least 100ms');
    let histogram; let reason = typeof histogramFactory === 'function' ? null : 'monitor_event_loop_delay_unavailable';
    let observedSince = now(); let start = monotonicNow(); let disposed = false;
    if (!reason) {
        try {
            histogram = histogramFactory({ resolution: resolutionMs });
            if (!histogram || typeof histogram.enable !== 'function' || typeof histogram.disable !== 'function'
                || typeof histogram.reset !== 'function' || typeof histogram.percentile !== 'function') throw Error('unsupported');
            histogram.enable();
            // Native monitorEventLoopDelay timers are unreferenced by Node itself.
            if (typeof histogram.unref === 'function') histogram.unref();
        } catch {
            if (histogram && typeof histogram.disable === 'function') { try { histogram.disable(); } catch { /* best effort */ } }
            histogram = null; reason = 'event_loop_delay_initialization_failed';
        }
    }
    return {
        read(at, wallTime) {
            const result = { supported: Boolean(histogram) && !disposed, reason: disposed ? 'diagnostics_disposed' : reason,
                resolutionMs, samples: null, observedSince, sampledAt: wallTime, windowMs: nonnegativeOrNull(at - start),
                p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null, meanMs: null };
            if (!result.supported) return result;
            try {
                const count = typeof histogram.count === 'bigint' ? Number(histogram.count) : histogram.count;
                result.samples = Number.isSafeInteger(count) && count >= 0 ? count : null;
                if (result.samples === null) result.reason = 'histogram_sample_count_unavailable';
                else if (!result.samples) result.reason = 'no_observations';
                else {
                    for (const percentile of [50, 95, 99]) result[`p${percentile}Ms`] = nonnegativeOrNull(histogram.percentile(percentile) / 1e6);
                    result.maxMs = nonnegativeOrNull(histogram.max / 1e6);
                    result.meanMs = nonnegativeOrNull(histogram.mean / 1e6);
                    if ([result.p50Ms, result.p95Ms, result.p99Ms, result.maxMs, result.meanMs].some(value => value === null)) result.reason = 'invalid_histogram_sample';
                }
                if (!Number.isFinite(at) || at < start) {
                    result.reason = 'monotonic_clock_reset'; result.windowMs = null;
                    histogram.reset(); start = at; observedSince = wallTime;
                } else if (at > start) {
                    histogram.reset(); start = at; observedSince = wallTime;
                } else if (result.reason === null) result.reason = 'non_positive_window';
            } catch { result.reason = 'event_loop_delay_read_or_reset_failed'; }
            return result;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            if (histogram) { try { histogram.disable(); } catch { /* best effort */ } }
        },
    };
}

const RESOURCE_USAGE_FIELDS = { userCpuMicros: 'userCPUTime', systemCpuMicros: 'systemCPUTime', minorPageFaults: 'minorPageFault',
    majorPageFaults: 'majorPageFault', fsRead: 'fsRead', fsWrite: 'fsWrite',
    voluntaryContextSwitches: 'voluntaryContextSwitches', involuntaryContextSwitches: 'involuntaryContextSwitches' };

function readResourceUsage(read = process.resourceUsage && process.resourceUsage.bind(process), platform = process.platform) {
    const result = { supported: typeof read === 'function', reason: null,
        ...Object.fromEntries(Object.keys(RESOURCE_USAGE_FIELDS).map(key => [key, null])), missingFields: [], fieldReasons: {} };
    if (!result.supported) return { ...result, reason: 'process_resource_usage_unavailable' };
    let raw;
    try { raw = read(); } catch { return { ...result, reason: 'process_resource_usage_read_failed' }; }
    for (const [key, source] of Object.entries(RESOURCE_USAGE_FIELDS)) {
        // Node documents these three counters as unsupported on Windows even
        // when libuv returns numeric zero placeholders for them.
        if (platform === 'win32' && ['majorPageFaults', 'voluntaryContextSwitches', 'involuntaryContextSwitches'].includes(key)) {
            result.fieldReasons[key] = 'not_supported_on_windows';
        } else {
            result[key] = nonnegativeOrNull(raw && raw[source]);
            if (result[key] === null) result.fieldReasons[key] = 'unavailable_or_invalid';
        }
        if (result[key] === null) result.missingFields.push(key);
    }
    if (result.missingFields.length) result.reason = 'resource_usage_fields_unavailable';
    return result;
}

function createThreadDiagnostics({ now = Date.now, monotonicNow = () => performance.now(),
    threadCpuUsage = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage.bind(process) : null,
    cpuUsage = typeof process.cpuUsage === 'function' ? process.cpuUsage.bind(process) : null,
    eventLoopUtilization = typeof performance.eventLoopUtilization === 'function' ? performance.eventLoopUtilization.bind(performance) : null,
    histogramFactory = typeof monitorEventLoopDelay === 'function' ? options => monitorEventLoopDelay(options) : null,
    resolutionMs = EVENT_LOOP_DELAY_RESOLUTION_MS, resourceUsage = typeof process.resourceUsage === 'function' ? process.resourceUsage.bind(process) : null,
    memoryUsage = process.memoryUsage, heapStatistics, heapSpaces, identity = getDiagnosticIdentity,
    resources = readProcessResources, gcFactory = options => createGcTracker(options),
    pid = process.pid, currentThreadId = threadId, role = isMainThread ? 'main' : 'worker', platform = process.platform, uptime = () => process.uptime() } = {}) {
    if (!Number.isInteger(resolutionMs) || resolutionMs < 100) throw new RangeError('Event loop delay resolution must be at least 100ms');
    const diagnosticsStartedAt = now(); const diagnosticsStartTime = monotonicNow();
    const processStartedAt = Math.round(diagnosticsStartedAt - uptime() * 1000);
    const safeRole = ['main', 'worker', 'host', 'gateway'].includes(role) ? role : (isMainThread ? 'main' : 'worker');
    const instanceId = `${safeRole}:${pid}:${currentThreadId}:${diagnosticsStartedAt}`;
    const gc = gcFactory({ now, monotonicNow, memoryUsage });
    gc.start();
    const delay = createEventLoopDelayReader({ histogramFactory, resolutionMs, now, monotonicNow });
    const sampleThreadCpu = createCpuReader(threadCpuUsage, 'percentSingleCore', 'thread_cpu_usage_unavailable');
    const sampleProcessCpu = createCpuReader(cpuUsage, 'percentAllCores', 'process_cpu_usage_unavailable');
    const sampleElu = createEluReader(eventLoopUtilization);
    let previousSample = null; let disposed = false;
    return {
        read({ includeRss = false } = {}) {
            const sampledAt = now(); const at = monotonicNow();
            const memory = memoryStats(memoryUsage, heapStatistics, heapSpaces);
            const { rss, ...threadMemory } = memory;
            const threadCpu = sampleThreadCpu(at); const eventLoop = sampleElu(at); const eventLoopDelay = delay.read(at, sampledAt);
            const gcReport = gc.report();
            const samplingWindow = { sampledAt, previousSampleAt: previousSample ? previousSample.wallTime : null,
                monotonicStartMs: previousSample ? previousSample.at : null, monotonicEndMs: at,
                windowMs: previousSample && at > previousSample.at ? at - previousSample.at : null };
            if (!previousSample || at !== previousSample.at) previousSample = { at, wallTime: sampledAt };
            const capability = row => ({ supported: row.supported, reason: row.reason });
            const capabilities = { threadCpu: capability(threadCpu), eventLoop: capability(eventLoop), eventLoopDelay: capability(eventLoopDelay),
                naturalGc: { supported: gcReport.available, reason: gcReport.available ? null : 'gc_observer_unavailable' },
                processCpu: { supported: false, reason: 'process_metrics_not_requested' },
                resourceUsage: { supported: false, reason: 'process_metrics_not_requested' } };
            const result = { pid, threadId: currentThreadId, role: safeRole, instanceId, processUptimeSeconds: uptime(),
                threadUptimeSeconds: Math.max(0, at - diagnosticsStartTime) / 1000,
                nodeVersion: process.version, v8Version: process.versions.v8, processStartedAt, diagnosticsStartedAt,
                diagnosticIdentity: identity(), samplingWindow, ...threadMemory, gc: gcReport, ...resources(),
                threadCpu, eventLoop, eventLoopDelay, capabilities };
            if (includeRss) {
                result.rss = rss; result.processCpu = sampleProcessCpu(at); result.resourceUsage = readResourceUsage(resourceUsage, platform);
                capabilities.processCpu = capability(result.processCpu); capabilities.resourceUsage = capability(result.resourceUsage);
            }
            return result;
        },
        get disposed() { return disposed; },
        dispose() { if (disposed) return; disposed = true; delay.dispose(); gc.dispose(); },
    };
}

// Observe natural GC and delay as soon as this isolate loads the diagnostic module.
// No extra JS sampling timer is created; CPU/ELU are read at the existing cadence.
let defaultThreadDiagnostics = createThreadDiagnostics();
function readThreadMemory(options = {}) {
    if (defaultThreadDiagnostics.disposed) defaultThreadDiagnostics = createThreadDiagnostics();
    return defaultThreadDiagnostics.read(options);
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
    maxSerializedBytes = MAX_SERIALIZED_BYTES, now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval,
    onDispose = () => defaultThreadDiagnostics.dispose(), sampleTimeoutMs = 10000, storageDir = null } = {}) {
    if (!Number.isInteger(maxSamples) || maxSamples < 1 || !Number.isSafeInteger(maxSerializedBytes) || maxSerializedBytes < 1) {
        throw new RangeError('Invalid diagnostic retention bounds');
    }
    if (!Number.isFinite(sampleTimeoutMs) || sampleTimeoutMs < 1) throw new RangeError('Invalid diagnostic sample timeout');
    const samples = [];
    let retainedSerializedBytes = 0; let evictedSamples = 0; let oversizedSamples = 0;
    let pending = null;
    let collectorInFlight = null;
    let writing = null; let dirty = false;
    const persistence = { enabled: Boolean(storageDir), loadedSamples: 0, lastError: null };
    const historyFile = storageDir ? require('node:path').join(storageDir, 'memory-history.json') : null;
    const historyLimit = maxSerializedBytes + 64 * 1024;
    // Only diagnostic snapshots are persisted. Never serialize exceptions, config or credentials.
    const persistReplacer = (key, value) => /password|passwd|secret|credential|authorization|cookie|access.?token|refresh.?token|session.?key|login.?code|^token$/i.test(key) ? undefined : value;
    function persist() {
        if (!historyFile) return Promise.resolve();
        dirty = true;
        if (writing) return writing;
        writing = (async () => {
            const fs = require('node:fs/promises');
            const temp = historyFile + '.' + process.pid + '.tmp';
            try {
                await fs.mkdir(storageDir, { recursive: true, mode: 0o700 });
                while (dirty) {
                    dirty = false;
                    const body = '{"schemaVersion":3,"samples":[' + samples.map(row => row.serialized).join(',') + ']}';
                    if (Buffer.byteLength(body) > historyLimit) throw Error('budget');
                    await fs.writeFile(temp, body, { encoding: 'utf8', mode: 0o600 });
                    await fs.rename(temp, historyFile);
                    persistence.lastError = null;
                }
            } catch {
                persistence.lastError = 'history_write_failed';
                try { await fs.unlink(temp); } catch { /* preserve last good history */ }
            }
        })().finally(() => { writing = null; });
        return writing;
    }
    let timer = null;
    let disposed = false;
    function retain(serialized, sampledAt) {
        let bytes = Buffer.byteLength(serialized, 'utf8');
        if (bytes > maxSerializedBytes) {
            oversizedSamples++;
            serialized = JSON.stringify({ sampledAt, partial: true, reason: 'sample_exceeds_serialized_budget', serializedBytes: bytes });
            bytes = Buffer.byteLength(serialized, 'utf8');
        }
        if (bytes > maxSerializedBytes) return;
        samples.push({ serialized, bytes }); retainedSerializedBytes += bytes;
        while (samples.length > maxSamples || retainedSerializedBytes > maxSerializedBytes) {
            retainedSerializedBytes -= samples.shift().bytes; evictedSamples++;
        }
    }
    if (historyFile) {
        try {
            const fs = require('node:fs');
            // Read from a bounded descriptor, not an unchecked file-sized allocation.
            const fd = fs.openSync(historyFile, 'r');
            let body;
            try {
                const size = fs.fstatSync(fd).size;
                if (size > historyLimit) throw Error('budget');
                const buffer = Buffer.alloc(size + 1);
                const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
                if (bytes > historyLimit) throw Error('budget');
                body = JSON.parse(buffer.toString('utf8', 0, bytes));
            } finally { fs.closeSync(fd); }
            const history = Array.isArray(body) ? body : body.samples;
            if (!Array.isArray(history)) throw Error('schema');
            for (const entry of history.slice(-maxSamples)) {
                if (!entry || typeof entry !== 'object' || !Number.isFinite(entry.sampledAt) || entry.sampledAt < 0) continue;
                retain(JSON.stringify(entry, persistReplacer), entry.sampledAt);
            }
            persistence.loadedSamples = samples.length;
        } catch (error) { if (error.code !== 'ENOENT') persistence.lastError = 'history_read_failed'; }
    }
    function sample() {
        if (disposed) return Promise.reject(new Error('内存诊断已停止'));
        if (pending) return pending;
        const blocked = Boolean(collectorInFlight);
        let deadlineTimer;
        let result;
        if (blocked) result = Promise.resolve({ partial: true, reason: 'collection_in_flight' });
        else {
            const probe = Promise.resolve().then(collect);
            collectorInFlight = probe;
            const cleanup = () => { if (collectorInFlight === probe) collectorInFlight = null; };
            probe.then(cleanup, cleanup);
            result = Promise.race([probe, new Promise(resolve => {
                deadlineTimer = setTimeout(() => resolve({ partial: true, reason: 'collection_deadline',
                    errorCode: 'DIAGNOSTIC_COLLECTION_DEADLINE' }), sampleTimeoutMs);
            })]);
        }
        pending = result.then(data => {
            const entry = { ...data, sampledAt: now() };
            const serialized = JSON.stringify(entry, persistReplacer);
            if (!disposed) { retain(serialized, entry.sampledAt); void persist(); }
            // JSON storage keeps callers/collectors from mutating retained state.
            return JSON.parse(serialized);
        }).finally(() => { clearTimeout(deadlineTimer); pending = null; });
        return pending;
    }
    return {
        sample,
        flush: () => writing || Promise.resolve(),
        report: (options = {}) => {
            const { analyzeDiagnosticHistory } = require('./diagnostic-findings');
            const summary = options.summary === true;
            const snapshots = (summary ? samples.slice(-1) : samples).map(row => JSON.parse(row.serialized));
            return { schemaVersion: 3, intervalMs, maxSamples, samples: snapshots, sampleCount: samples.length,
            collection: { inFlight: Boolean(pending), collectorInFlight: Boolean(collectorInFlight), sampleTimeoutMs },
            persistence: { ...persistence },
            analysis: summary || options.includeAnalysis === false ? null : analyzeDiagnosticHistory(snapshots),
            retention: { maxSerializedBytes, retainedSerializedBytes, evictedSamples, oversizedSamples }, notes: [
        'All memory sizes are bytes; v8HeapStatistics and v8HeapSpaces are numeric snapshots.',
        'GC metrics start at observingSince during diagnostic module initialization in each thread; earlier collections are unavailable. No forced GC or heap snapshot is taken.',
        'lastMajorGc is one memory read at asynchronous observer delivery for the latest major entry in that batch, not the exact post-GC heap or proof of a leak; subsequent allocations and GC may already have occurred.',
        'recent GC totals use fixed time buckets and cover approximately windowMs (up to bucketMs shorter); cumulative totals cover all valid events delivered since observation began.',
        'threadUptimeSeconds measures monotonic time since diagnostic module initialization, not exact worker creation time. processStartedAt is an approximate wall-clock process start; pid/threadId and diagnosticsStartedAt identify incarnations.',
        'CPU cumulative/delta userMicros and systemMicros are microseconds; percent divides delta CPU milliseconds by monotonic windowMs. One fully used core is 100%; process percentAllCores can exceed 100%. Thread CPU uses process.threadCpuUsage only and is unsupported when that API is absent.',
        'eventLoop activeMs/idleMs and utilization measure event-loop activity, not CPU time. Initial deltas are null until warmup; invalid windows and counter resets require another valid sample.',
        'eventLoopDelay samples count native histogram observations, not diagnostic reads; nanoseconds are converted to milliseconds. Histograms use resolutionMs >= 100 and reset each sample window. Empty windows return null delays with a reason; monitors do not keep the process alive and disable on dispose.',
        'resourceUsage contains only fixed process-wide cumulative counters; it and processCpu appear only when includeRss is requested. Missing counters are null with explicit reasons, never fabricated zero values.',
        'Active resource counts and listener counts describe this isolate/process view; resources are type counts only and excess distinct types are grouped in otherCount.',
        'RSS is process-wide; do not sum RSS for threads sharing a pid. arrayBuffers is included in external; do not add them together.',
        'History is bounded by maxSamples and retention.maxSerializedBytes (serialized JSON bytes); oldest samples are evicted and a single oversized sample becomes a partial marker if the marker fits. History may cover less than 24 hours.',
        'When persistence is enabled, bounded diagnostic snapshots are restored across backend restarts; GC trackers and CPU baselines still restart with each process. Persistence errors do not clear retained history.'] };
        },
        start() {
            if (timer || disposed) return;
            timer = setIntervalFn(() => { void sample().catch(() => {}); }, intervalMs);
            if (timer && timer.unref) timer.unref();
            void sample().catch(() => {});
        },
        dispose() {
            if (disposed) return;
            disposed = true; if (timer) clearIntervalFn(timer); timer = null;
            if (typeof onDispose === 'function') onDispose();
        },
    };
}

module.exports = { INTERVAL_MS, MAX_SAMPLES, MAX_SERIALIZED_BYTES, EVENT_LOOP_DELAY_RESOLUTION_MS, GC_WINDOW_MS,
    readThreadMemory, createThreadDiagnostics, mapLimited, createMemoryDiagnostics, createGcTracker,
    memoryStats, readProcessResources, readResourceUsage };
