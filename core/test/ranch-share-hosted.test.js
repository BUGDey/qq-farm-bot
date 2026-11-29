'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { createRanchSession } = require('../src/services/ranch-session');
const { HostedNetwork } = require('../src/session/hosted-network');

const SHARE_SERVICE = 'gamepb.sharepb.ShareService';
const SHARE_METHODS = ['CheckCanShare', 'ReportShare', 'ClaimShareReward'];

function load(relative, stubs) {
    const filename = require.resolve(relative);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, Buffer, AbortController, setTimeout, clearTimeout,
        require: name => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name),
    }, { filename });
    return module.exports;
}

// The production gateway handler runs against a real scene executor. The fake
// transport records only business sends after prepare/lease checks; no sockets.
function gatewayFixture({ initialScene = 'farm', transitionError, onPrepare } = {}) {
    const session = createRanchSession({ minDwellMs: 0, diagnostics: null });
    session.adoptScene(initialScene);
    const transitions = [], sent = [], attempts = [], messages = [];
    session.configure({ transition: async target => {
        transitions.push(target);
        if (transitionError) throw transitionError;
    } });
    const port = new EventEmitter();
    const pending = new Map();
    let nextId = 0;
    port.postMessage = message => {
        messages.push(message);
        if (message.prepare) onPrepare?.(message, port);
        if (Object.hasOwn(message, 'ok')) {
            const resolve = pending.get(message.id);
            pending.delete(message.id);
            resolve?.(message);
        }
    };
    const network = {
        networkEvents: new EventEmitter(),
        getGatewayHealth: () => ({ connected: true }),
        async sendMsgAsync(service, method, body, timeout, options) {
            attempts.push({ service, method, timeout, options });
            return session.run(service, method, async () => {
                if (options.isCancelled()) throw new Error('此后端已释放会话');
                await options.prepareSend?.();
                if (options.isCancelled()) throw new Error('此后端已释放会话');
                options.onSent();
                sent.push({ service, method, body, timeout, scene: session.snapshot().scene,
                    activeScene: session.snapshot().activeScene });
                return { body: Buffer.from(`${method}:ok`), meta: { method_name: method } };
            });
        },
    };
    load('../src/session/gateway-worker', {
        'node:worker_threads': { parentPort: port, threadId: 0 },
        '../utils/network': network,
        '../services/ranch-session': { ranchSession: session },
        '../utils/proto': { types: {} }, '../config/config': {},
        '../runtime/memory-diagnostics': {}, '../runtime/diagnostic-identity': {},
        './ipc': { wireError: error => ({ message: error.message, code: error.code }) },
    });
    port.emit('message', { op: 'bind', epoch: 1 });
    function request(method, options, { service = SHARE_SERVICE, guarded = false, epoch = 1 } = {}) {
        const id = ++nextId;
        const result = new Promise(resolve => pending.set(id, resolve));
        port.emit('message', { op: 'request', id, epoch, params: {
            service, method, body: Buffer.from(method).toString('base64'), options, guarded,
        } });
        return result;
    }
    return { session, transitions, sent, attempts, messages, port, request };
}

function hostedFixture() {
    const calls = [];
    class OfflineHostedNetwork extends HostedNetwork {
        constructor(...args) {
            super(...args);
            this.socket = { readyState: 1 };
            this.client = { async call(op, params, timeout, hooks) {
                calls.push({ op, params, timeout, hooks });
                return { body: Buffer.from('hosted:ok').toString('base64'), meta: { fixture: true } };
            } };
        }
    }
    const network = load('../src/utils/network', {
        'node:process': { env: { FARM_SESSION_SOCKET: 'offline-fixture' } },
        ws: class { constructor() { throw new Error('offline test must not open sockets'); } },
        '../services/ranch-session': { ranchSession: createRanchSession({ minDwellMs: 0, diagnostics: null }) },
        '../services/logger': { createModuleLogger: () => ({ debug() {} }) },
        '../services/ace-service': {}, '../services/stats': {}, '../services/status': {},
        '../services/scheduler': { createScheduler: () => ({}) },
        '../config/config': { CONFIG: {} }, './utils': {}, './proto': { types: {} },
        './crypto-wasm': {}, './gateway-token': {}, './tsdk-runtime': {},
        '../session/hosted-network': { HostedNetwork: OfflineHostedNetwork },
    });
    network.configureHostedSession({ accountId: 'offline-fixture' });
    return { network, calls };
}

test('hosted transport forwards the ranch hint through the real adapter without changing hooks or default options', async () => {
    const { network, calls } = hostedFixture();
    const beforeSend = () => {}, onSent = () => {};
    const options = { scene: 'ranch', priority: 'foreground', expectedErrorCodes: [1000020], beforeSend, onSent };
    const body = Buffer.from([8, 102]);
    const reply = await network.sendMsgAsync(SHARE_SERVICE, 'CheckCanShare', body, 4321, options);
    const call = calls[0];
    assert.equal(call.op, 'request');
    assert.equal(call.params.service, SHARE_SERVICE);
    assert.equal(call.params.method, 'CheckCanShare');
    assert.equal(call.params.body, body.toString('base64'));
    assert.deepEqual(JSON.parse(JSON.stringify(call.params.options)), {
        timeoutMs: 4321, priority: 'foreground', expectedErrorCodes: [1000020], scene: 'ranch',
    });
    assert.equal(call.params.guarded, true);
    assert.equal(call.hooks, options);
    assert.equal(call.timeout, 5821);
    assert.equal(reply.body.toString(), 'hosted:ok');
    for (const plain of [{}, { scene: 'farm' }]) {
        await network.sendMsgAsync(SHARE_SERVICE, 'ReportShare', body, 0, plain);
        const forwarded = calls.at(-1);
        assert.deepEqual(Object.keys(forwarded.params.options), ['timeoutMs', 'priority', 'expectedErrorCodes']);
        assert.equal(forwarded.params.options.timeoutMs, 20000);
        assert.equal(forwarded.params.guarded, false);
        assert.equal(forwarded.hooks, plain);
    }
});

test('gateway executes all three hinted share RPCs inside the real ranch lease', async () => {
    const f = gatewayFixture();
    for (const method of SHARE_METHODS) {
        const reply = await f.request(method, { scene: 'ranch', timeoutMs: 4321, priority: 'foreground', expectedErrorCodes: [1000020] });
        assert.equal(reply.ok, true);
        assert.equal(Buffer.from(reply.result.body, 'base64').toString(), `${method}:ok`);
        assert.equal(reply.result.meta.method_name, method);
    }
    assert.deepEqual(f.transitions, ['ranch']);
    assert.deepEqual(f.sent.map(call => [call.method, call.scene, call.activeScene]),
        SHARE_METHODS.map(method => [method, 'ranch', 'ranch']));
    for (const call of f.attempts) {
        assert.equal(call.timeout, 4321);
        assert.equal(call.options.priority, 'foreground');
        assert.deepEqual(call.options.expectedErrorCodes, [1000020]);
        assert.equal(typeof call.options.isCancelled, 'function');
        assert.equal(typeof call.options.onSent, 'function');
    }
    assert.equal(f.session.snapshot().activeScene, null);
    assert.equal(f.messages.filter(message => message.event === 'telemetry').length, 6);
});

test('unhinted farm shares and hints outside the three-action allowlist retain the farm scene', async () => {
    const f = gatewayFixture({ initialScene: 'ranch' });
    for (const method of SHARE_METHODS) assert.equal((await f.request(method)).ok, true);
    assert.equal((await f.request('ActivityShare', { scene: 'ranch' })).ok, true);
    for (const method of SHARE_METHODS) {
        assert.equal((await f.request(method, { scene: 'ranch' }, { service: 'fixture.OtherService' })).ok, true);
    }
    for (const scene of ['farm', 'RANCH']) assert.equal((await f.request('ReportShare', { scene })).ok, true);
    assert.deepEqual(f.transitions, ['farm']);
    assert.equal(f.sent.length, 9);
    assert.ok(f.sent.every(call => call.scene === 'farm' && call.activeScene === 'farm'));
});

test('ranch entry failure prevents every hinted share business send', async () => {
    for (const method of SHARE_METHODS) {
        const f = gatewayFixture({ transitionError: Object.assign(new Error('fixture ranch entry denied'), { code: 'SCENE_LOCKED' }) });
        const reply = await f.request(method, { scene: 'ranch' });
        assert.equal(reply.ok, false);
        assert.equal(reply.error.code, 'SCENE_LOCKED');
        assert.deepEqual(f.transitions, ['ranch']);
        assert.deepEqual(f.sent, []);
        assert.equal(f.session.snapshot().activeScene, null);
    }
});

test('ranch share lease keeps guarded prepare/decision and cancellation handling', async () => {
    const allowed = gatewayFixture({ onPrepare: (message, port) => {
        port.emit('message', { op: 'decision', id: message.id, epoch: 1, ok: true });
    } });
    assert.equal((await allowed.request('ReportShare', { scene: 'ranch' }, { guarded: true })).ok, true);
    assert.equal(allowed.messages.filter(message => message.prepare).length, 1);
    assert.equal(allowed.sent[0].scene, 'ranch');
    assert.equal(typeof allowed.attempts[0].options.prepareSend, 'function');

    const cancelled = gatewayFixture({ onPrepare: (message, port) => {
        port.emit('message', { op: 'cancel', id: message.id, epoch: 1, error: { message: 'fixture cancelled' } });
    } });
    const reply = await cancelled.request('ClaimShareReward', { scene: 'ranch' }, { guarded: true });
    assert.equal(reply.ok, false);
    assert.equal(reply.error.message, 'fixture cancelled');
    assert.deepEqual(cancelled.sent, []);
    assert.equal(cancelled.attempts[0].options.isCancelled(), true);
});

test('a queued ranch share cannot send after its owning backend epoch is released', async () => {
    const f = gatewayFixture();
    let release;
    const active = f.session.inFarm(() => new Promise(resolve => { release = resolve; }));
    const pending = f.request('ClaimShareReward', { scene: 'ranch' });
    assert.equal(f.session.snapshot().queued, 1);
    f.port.emit('message', { op: 'unbind', epoch: 2 });
    release();
    await active;
    const reply = await pending;
    assert.equal(reply.ok, false);
    assert.equal(reply.error.message, '此后端已释放会话');
    assert.deepEqual(f.sent, []);
    assert.equal(f.attempts[0].options.isCancelled(), true);
});
