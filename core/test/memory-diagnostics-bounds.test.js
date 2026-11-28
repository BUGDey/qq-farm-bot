const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMemoryDiagnostics } = require('../src/runtime/memory-diagnostics');

function monitor(options) { return createMemoryDiagnostics({ onDispose() {}, ...options }); }

test('stuck collector reaches deadline, coalesces callers and never starts duplicate work', async () => {
    let calls = 0; let release;
    const m = monitor({ sampleTimeoutMs: 20, collect: () => { calls++; return new Promise(resolve => { release = resolve; }); } });
    const first = m.sample(); assert.equal(first, m.sample());
    assert.equal((await first).reason, 'collection_deadline');
    assert.equal((await m.sample()).reason, 'collection_in_flight');
    assert.equal(calls, 1);
    assert.equal(m.report({ summary: true }).collection.collectorInFlight, true);
    release({ backend: {} }); await Promise.resolve(); await Promise.resolve();
    const next = m.sample(); await Promise.resolve(); release({ backend: {} }); await next;
    assert.equal(calls, 2); m.dispose();
});

test('summary parses one retained snapshot, skips findings and preserves history after failed collection', async () => {
    let fail = false;
    const m = monitor({ collect: () => { if (fail) throw Error('offline'); return { backend: {} }; } });
    await m.sample(); await m.sample(); fail = true;
    await assert.rejects(m.sample());
    const parse = JSON.parse; let parses = 0;
    JSON.parse = (...args) => { parses++; return parse(...args); };
    let summary;
    try { summary = m.report({ summary: true }); } finally { JSON.parse = parse; }
    assert.equal(parses, 1); assert.equal(summary.samples.length, 1);
    assert.equal(summary.sampleCount, 2); assert.equal(summary.analysis, null);
    assert.equal(m.report().samples.length, 2); m.dispose();
});

test('atomic bounded disk history restores legacy snapshots without credentials across restart', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-history-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'memory-history.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, samples: [{ sampledAt: 1, backend: { main: { heapUsed: 1 } }, password: 'FAKE-SECRET' }] }));
    const m = monitor({ storageDir: dir, maxSamples: 2, collect: () => ({ backend: {}, accessToken: 'FAKE-TOKEN' }) });
    assert.equal(m.report().persistence.loadedSamples, 1);
    await m.sample(); await m.sample(); await m.flush();
    const body = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(body, /FAKE|SECRET|TOKEN/);
    assert.equal(JSON.parse(body).samples.length, 2);
    assert.deepEqual(fs.readdirSync(dir), ['memory-history.json']);
    const restored = monitor({ storageDir: dir, maxSamples: 2, collect() { throw Error('offline'); } });
    assert.equal(restored.report().samples.length, 2);
    await assert.rejects(restored.sample()); assert.equal(restored.report().samples.length, 2);
    m.dispose(); restored.dispose();
});

test('malformed, oversized and unwritable storage never break sampling or erase retained history', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-history-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'memory-history.json');
    for (const body of ['{bad', 'x'.repeat(70000)]) {
        fs.writeFileSync(file, body);
        const m = monitor({ storageDir: dir, maxSerializedBytes: 512, collect: () => ({ backend: {} }) });
        assert.equal(m.report().persistence.lastError, 'history_read_failed');
        await m.sample(); await m.flush();
        assert.equal(m.report().samples.length, 1); m.dispose();
    }
    const blocker = path.join(dir, 'file'); fs.writeFileSync(blocker, 'block');
    const m = monitor({ storageDir: blocker, collect: () => ({ backend: {} }) });
    await m.sample(); await m.flush();
    assert.equal(m.report().persistence.lastError, 'history_write_failed');
    assert.equal(m.report().samples.length, 1); m.dispose();
});
