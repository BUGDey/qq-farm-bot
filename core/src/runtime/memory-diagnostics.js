const { threadId } = require('node:worker_threads');

const INTERVAL_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 288;

function readThreadMemory({ includeRss = false } = {}) {
    const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
    return { pid: process.pid, threadId, processUptimeSeconds: process.uptime(), heapUsed, heapTotal, external, arrayBuffers,
        ...(includeRss ? { rss } : {}) };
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
        report: () => ({ schemaVersion: 1, intervalMs, maxSamples, samples: samples.slice(),
            notes: ['All memory sizes are bytes.', 'RSS is process-wide; do not sum RSS for threads sharing a pid.',
                'arrayBuffers is included in external; do not add them together.',
                'Samples are retained in memory and reset when the backend restarts.'] }),
        start() {
            if (timer || disposed) return;
            timer = setIntervalFn(() => { void sample().catch(() => {}); }, intervalMs);
            if (timer && timer.unref) timer.unref();
            void sample().catch(() => {});
        },
        dispose() { disposed = true; if (timer) clearIntervalFn(timer); timer = null; }
    };
}

module.exports = { INTERVAL_MS, MAX_SAMPLES, readThreadMemory, mapLimited, createMemoryDiagnostics };
