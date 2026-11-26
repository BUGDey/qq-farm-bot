'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

function load(relative, stubs = {}, appendix = '', globals = {}) {
    const filename = require.resolve(relative);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + appendix, {
        module, exports: module.exports, __filename: filename, __dirname: require('node:path').dirname(filename),
        Buffer, AbortController, setTimeout, clearTimeout,
        require: name => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name), ...globals,
    }, { filename });
    return module.exports;
}

function hostFixture({ silent = false } = {}) {
    let active = 0;
    let maxActive = 0;
    let samples = 0;
    class Worker extends EventEmitter {
        constructor() { super(); this.threadId = 7; }
        postMessage(message) {
            if (message.op !== 'memoryDiagnostics') throw new Error('diagnostics sent business operation');
            samples++; active++; maxActive = Math.max(maxActive, active);
            if (!silent) setTimeout(() => {
                active--;
                this.emit('message', { id: message.id, ok: true, result: {
                    schemaVersion: 1, memory: { rss: 999, heapUsed: 11, heapTotal: 22, external: 33, arrayBuffers: 44 },
                    jobs: 2, inFlight: 3, network: { pending: 4, wasmMemoryBytes: 65536, secret: 'FAKE-TOKEN' },
                    accountKey: 'FAKE-KEY',
                } });
            }, 5);
        }
    }
    const api = load('../src/session/host', {
        'node:worker_threads': { Worker },
        './runtime-paths': { getRuntimePaths: () => ({ hostDataDir: 'synthetic' }) },
        './contract': { getContract: () => ({ SESSION_IPC_VERSION: 1 }) },
        'node:process': { env: {}, pid: 123, memoryUsage: () => ({ rss: 100, heapUsed: 10, heapTotal: 20, external: 30, arrayBuffers: 40 }) },
    }, '\nmodule.exports.fixture = { dispatch, sessions, GatewaySession };');
    return { ...api.fixture, stats: () => ({ maxActive, samples }) };
}

test('host samples main RSS once, coalesces requests and limits worker concurrency without credentials', async () => {
    const f = hostFixture();
    for (let i = 0; i < 12; i++) f.sessions.set(String(i), new f.GatewaySession('FAKE-KEY', String(i), 'qq'));
    const frame = { op: 'memoryDiagnostics' };
    const [a, b] = await Promise.all([f.dispatch({ role: 'control' }, frame), f.dispatch({ role: 'control' }, frame)]);
    assert.equal(a, b);
    assert.equal(a.partial, false);
    assert.equal(a.main.rss, 100);
    assert.equal(a.sessions.length, 12);
    assert.ok(f.stats().maxActive <= 4);
    assert.equal(f.stats().samples, 12);
    assert.equal(a.sessions[0].network.wasmMemoryBytes, 65536);
    assert.equal(a.sessions[0].jobs, 2);
    assert.equal(a.sessions[0].inFlight, 3);
    assert.equal(a.sessions[0].memory.heapUsed, 11);
    assert.equal(JSON.stringify(a).match(/"rss"/g).length, 1);
    assert.doesNotMatch(JSON.stringify(a), /FAKE|secret|accountKey/);
    for (const session of f.sessions.values()) assert.equal(session.pending.size, 0);
});

test('unresponsive workers return explicit partial within one global deadline and clear pending', async () => {
    const f = hostFixture({ silent: true });
    for (let i = 0; i < 9; i++) f.sessions.set(String(i), new f.GatewaySession('fake', String(i), 'qq'));
    const start = Date.now();
    const result = await f.dispatch({ role: 'control' }, { op: 'memoryDiagnostics' });
    assert.equal(result.partial, true);
    assert.ok(Date.now() - start < 1500);
    assert.equal(result.sessions.length, 9);
    assert.ok(result.sessions.every(item => item.partial && item.reason === 'timeout'));
    for (const session of f.sessions.values()) assert.equal(session.pending.size, 0);
    assert.ok(f.stats().samples <= 4);
});

test('host rejects unauthenticated access and handles empty, exited and unsupported workers', async () => {
    const f = hostFixture({ silent: true });
    await assert.rejects(f.dispatch({}, { op: 'memoryDiagnostics' }), /握手/);
    const empty = await f.dispatch({ role: 'control' }, { op: 'memoryDiagnostics' });
    assert.equal(empty.partial, false);
    assert.equal(empty.sessions.length, 0);
    const session = new f.GatewaySession('FAKE-KEY', 'fixture', 'qq');
    f.sessions.set('fixture', session);
    const exited = f.dispatch({ role: 'control' }, { op: 'memoryDiagnostics' });
    session.worker.emit('exit', 1);
    assert.equal((await exited).sessions[0].reason, 'unavailable');
    assert.equal(session.pending.size, 0);
    const older = new f.GatewaySession('FAKE-KEY', 'old', 'qq');
    f.sessions.set('old', older);
    const unsupported = f.dispatch({ role: 'control' }, { op: 'memoryDiagnostics' });
    older.worker.emit('message', { id: older.seq, ok: true, result: {} });
    assert.equal((await unsupported).sessions[0].reason, 'unsupported');
    assert.equal(older.pending.size, 0);
});

test('gateway diagnostics bypass an unresolved business request and omit RSS', async () => {
    const port = new EventEmitter();
    const replies = [];
    port.postMessage = message => replies.push(message);
    let calls = 0;
    load('../src/session/gateway-worker', {
        'node:worker_threads': { parentPort: port, threadId: 17 },
        '../utils/network': { networkEvents: new EventEmitter(), sendMsgAsync: () => { calls++; return new Promise(() => {}); },
            getMemoryDiagnostics: () => ({ pending: 1, wasmMemoryBytes: 65536 }) },
        '../utils/proto': { types: {} }, '../config/config': {},
        'node:process': { memoryUsage: () => ({ rss: 999, heapUsed: 1, heapTotal: 2, external: 3, arrayBuffers: 4 }) },
    });
    port.emit('message', { id: 1, op: 'request', epoch: 0, params: { service: 'fixture', method: 'blocked', body: '' } });
    port.emit('message', { id: 2, op: 'memoryDiagnostics' });
    assert.equal(calls, 1);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].id, 2);
    assert.equal(replies[0].result.inFlight, 1);
    assert.equal(replies[0].result.jobs, 1);
    assert.equal(replies[0].result.threadId, 17);
    assert.equal(Object.hasOwn(replies[0].result.memory, 'rss'), false);
});

test('IPC helper bounds deadlines, closes control client and reports old hosts as partial', async () => {
    const ipc = require('../src/session/ipc');
    const original = ipc.SessionClient.open;
    let closed = 0;
    let mode = 'old';
    ipc.SessionClient.open = async (role, timeout) => {
        assert.equal(role, 'control');
        assert.ok(timeout <= 3000);
        return { close() { closed++; }, async call(op, params, deadline) {
            assert.equal(op, 'memoryDiagnostics');
            assert.ok(deadline <= 3000);
            if (mode === 'old') throw new Error('未知的会话操作: memoryDiagnostics FAKE-SECRET');
            if (mode === 'timeout') throw new Error('会话宿主请求超时: memoryDiagnostics');
            return { schemaVersion: 1, partial: false, sessions: [] };
        } };
    };
    try {
        assert.equal((await ipc.getHostedMemoryDiagnostics({ timeoutMs: Infinity })).reason, 'unsupported');
        mode = 'timeout';
        assert.equal((await ipc.getHostedMemoryDiagnostics({ timeoutMs: 99999 })).reason, 'timeout');
        mode = 'ok';
        assert.equal((await ipc.getHostedMemoryDiagnostics()).partial, false);
        assert.equal(closed, 3);
    } finally { ipc.SessionClient.open = original; }
});

test('network exports local numeric counts without taking locks or sending RPC', () => {
    const gate = { snapshot: () => ({ active: 2, queued: 3, payload: 'FAKE-SECRET' }) };
    const network = load('../src/utils/network', {
        '../services/ranch-session': { ranchSession: { configure() {} } },
        '../services/logger': { createModuleLogger: () => ({}) },
        '../config/config': { CONFIG: {} }, '../services/ace-service': {},
        '../services/scheduler': { createScheduler: () => ({}) }, '../services/status': {}, '../services/stats': {},
        './proto': {}, './utils': {}, './crypto-wasm': {}, './gateway-token': {}, './tsdk-runtime': {},
        './request-priority': { createRequestGate: () => gate },
    }, '\ntsdkRuntime = { getStatus: () => ({ memoryBytes: 131072, token: "FAKE-SECRET" }) };');
    const result = network.getMemoryDiagnostics();
    assert.equal(result.pending, 0);
    assert.equal(result.pendingStartedAt, 0);
    assert.equal(result.requestTrace, 0);
    assert.equal(result.wasmMemoryBytes, 131072);
    assert.equal(result.requestGate.queued, 3);
    assert.doesNotMatch(JSON.stringify(result), /FAKE|payload|token/);
});

test('TSDK status reads current synthetic WebAssembly memory size without initialization', () => {
    const { TsdkRuntime } = require('../src/utils/tsdk-runtime');
    const runtime = new TsdkRuntime({ accountId: 'fixture', dataDir: 'synthetic-unused' });
    assert.equal(runtime.getStatus().memoryBytes, 0);
    runtime.memory = new WebAssembly.Memory({ initial: 1, maximum: 3 });
    assert.equal(runtime.getStatus().memoryBytes, 65536);
    runtime.memory.grow(1);
    assert.equal(runtime.getStatus().memoryBytes, 131072);
    runtime.destroy();
    assert.equal(runtime.getStatus().memoryBytes, 0);
});
