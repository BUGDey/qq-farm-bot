const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryDiagnostics, readThreadMemory, mapLimited } = require('../src/runtime/memory-diagnostics');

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
        require(id) {
            if (id.endsWith('/memory-diagnostics')) return { readThreadMemory: () => ({ heapUsed: 42 }) };
            if (id.endsWith('/network')) return { getMemoryDiagnostics: () => ({ pending: 1 }) };
            if (id.endsWith('/friend-land-analyzer')) return { getFriendsListCache: () => [1, 2] };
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
