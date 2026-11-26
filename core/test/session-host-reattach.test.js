'use strict';

// Real host + worker thread + local protobuf WebSocket + production HostedNetwork.
// All credentials and game replies below are synthetic and restricted to localhost.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { WebSocketServer } = require('ws');
const { HostedNetwork } = require('../src/session/hosted-network');
const { SessionClient } = require('../src/session/ipc');
const paths = require('../src/session/runtime-paths');
const { getContract } = require('../src/session/contract');
const { checkHost } = require('../src/session/check-host');
const { loadProto, types } = require('../src/utils/proto');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('same backend replaces its IPC owner and HostedNetwork is ready before resumed business requests', { timeout: 25000 }, async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-reattach-'));
    const env = {
        FARM_DATA_DIR: path.join(tmp, 'data'),
        FARM_RUNTIME_DIR: path.join(tmp, 'runtime'),
        FARM_SESSION_SOCKET: path.join(tmp, 'session.sock'),
        FARM_BACKEND_INSTANCE_ID: 'same-backend-fixture',
    };
    const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    paths.resetRuntimePathsCache();
    fs.mkdirSync(env.FARM_RUNTIME_DIR, { recursive: true });
    const lock = getContract().acquireExclusiveLock(path.join(env.FARM_RUNTIME_DIR, 'backend-writer.lock'), {
        role: 'backend', instanceId: env.FARM_BACKEND_INSTANCE_ID, nonce: 'fixture',
    });
    let host;
    let control;
    const networks = [];
    let connections = 0;
    const codes = [];
    const methods = [];
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    t.after(async () => {
        for (const network of networks) {
            try { await network.release('detach'); } catch { /* already replaced */ }
        }
        control?.close();
        if (host && host.exitCode === null) {
            host.kill();
            await Promise.race([once(host, 'exit'), delay(2000)]);
        }
        for (const socket of server.clients) socket.terminate();
        await new Promise(resolve => server.close(resolve));
        lock.release();
        for (const key of Object.keys(env)) {
            if (oldEnv[key] === undefined) delete process.env[key];
            else process.env[key] = oldEnv[key];
        }
        paths.resetRuntimePathsCache();
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    await once(server, 'listening');
    await loadProto();
    server.on('connection', (socket, request) => {
        connections++;
        codes.push(new URL(request.url, 'http://localhost').searchParams.get('code'));
        socket.on('message', bytes => {
            const frame = types.GateMessage.decode(bytes);
            const method = frame.meta.method_name;
            methods.push(method);
            let body = Buffer.alloc(0);
            if (method === 'Login' || method === 'PlayerLogin') {
                const Type = method === 'Login' ? types.LoginReply : types.PlayerLoginReply;
                body = Type.encode(Type.fromObject({ basic: { gid: 12345, name: 'local fixture', level: 1 }, unlocked_scene_ids: [1] })).finish();
            } else if (method === 'PlayerSceneLogin') {
                const protocol = require('../src/services/ranch-protocol').createRanchProtocol();
                body = protocol.rpc.PlayerSceneLogin.responseType.encode({ global_scene_id: 1 }).finish();
            }
            socket.send(types.GateMessage.encode({ meta: { ...frame.meta, message_type: 2, error_code: 0 }, body }).finish());
        });
    });
    host = spawn(process.execPath, ['--require', path.join(__dirname, 'fixtures/session-test-security.cjs'), path.join(__dirname, '../src/session/host.js')], {
        env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    host.stdout.on('data', data => { output += data; });
    host.stderr.on('data', data => { output += data; });
    let healthy;
    for (let i = 0; i < 80; i++) {
        try { healthy = await checkHost(); break; } catch { await delay(50); }
    }
    assert.ok(healthy?.ok, output);
    const config = { accountId: 'fixture', accountKey: 'fixture-key', platform: 'qq', systemServerUrl: `ws://127.0.0.1:${server.address().port}/`, systemClientVersion: '1.14.0' };
    const makeNetwork = settings => {
        const events = new EventEmitter();
        const errors = [];
        events.on('disconnect', data => errors.push(data));
        const network = new HostedNetwork(settings, events, snapshot => assert.equal(snapshot.userState.gid, 12345), () => {});
        networks.push(network);
        return { network, errors };
    };
    const first = makeNetwork(config);
    await first.network.connect('FAKE-ORIGINAL-CODE', async () => {
        assert.equal(first.network.socket?.readyState, 1);
        await first.network.request('fixture.Service', 'ShopInfo', Buffer.alloc(0), { timeoutMs: 2000 });
    });
    assert.deepEqual(first.errors, [], output);
    control = await SessionClient.open('control');
    const original = (await control.call('listSessions')).sessions[0];
    assert.ok(original?.sessionId);

    // A worker can be replaced before its old IPC connection has closed. Both
    // peers authenticate against the same backend writer lock, as in production.
    const replaced = once(first.network.events, 'disconnect');
    const next = makeNetwork({ ...config, sessionId: original.sessionId });
    let ready = 0;
    await next.network.connect('FAKE-REFRESHED-CODE', async () => {
        ready++;
        assert.equal(next.network.socket?.readyState, 1);
        const reply = await next.network.request('fixture.Service', 'GetIllustratedListV2', Buffer.alloc(0), { timeoutMs: 2000 });
        assert.equal(reply.meta.method_name, 'GetIllustratedListV2');
        await next.network.activate();
    });
    assert.deepEqual(next.errors, [], 'reattach must not reject the matching same-backend session');
    assert.equal(ready, 1);
    await replaced;
    assert.equal(first.network.socket, null, 'old worker must stop reporting connected after takeover');
    await assert.rejects(first.network.request('fixture.Service', 'OldOwnerMustNotSend', Buffer.alloc(0)), /会话未连接/);
    const resumed = (await control.call('listSessions')).sessions[0];
    assert.equal(resumed.sessionId, original.sessionId);
    assert.equal(resumed.businessState, 'ACTIVE');
    assert.equal(resumed.attachedBackendId, env.FARM_BACKEND_INSTANCE_ID);
    assert.equal(connections, 1);
    assert.deepEqual(codes, ['FAKE-ORIGINAL-CODE'], 'refresh must retain the stored authenticated host socket');
    assert.equal(methods.filter(method => method === 'Login' || method === 'PlayerLogin').length, 1);
    assert.ok(methods.includes('ShopInfo'));
    assert.ok(methods.includes('GetIllustratedListV2'));

    // Session identity remains mandatory; another account/key cannot steal it.
    const outsider = await SessionClient.open('backend');
    try {
        await assert.rejects(outsider.call('attachSession', { accountId: 'fixture', accountKey: 'wrong-key', sessionId: original.sessionId }), /不匹配/);
        await assert.rejects(outsider.call('stopAccount', { accountId: 'fixture', accountKey: 'wrong-key' }), /凭据不匹配/);
        assert.equal((await control.call('listSessions')).sessions[0].businessState, 'ACTIVE');
    } finally { outsider.close(); }

    await t.test('gateway HTTP rejection reaches HostedNetwork as ws_error before disconnect', async () => {
        const http = require('node:http');
        const rejected = http.createServer();
        rejected.on('upgrade', (_request, socket) => {
            socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        });
        rejected.listen(0, '127.0.0.1');
        await once(rejected, 'listening');
        try {
            const events = new EventEmitter();
            const received = [];
            events.on('ws_error', data => received.push({ event: 'ws_error', data }));
            events.on('disconnect', data => received.push({ event: 'disconnect', data }));
            const network = new HostedNetwork({ ...config, accountId: 'rejected-fixture', accountKey: 'rejected-key', systemServerUrl: `ws://127.0.0.1:${rejected.address().port}/` }, events, () => {}, () => {});
            networks.push(network);
            let ready = false;
            await network.connect('FAKE-EXPIRED-CODE', () => { ready = true; });
            assert.equal(ready, false);
            assert.equal(network.socket, null);
            assert.equal(received[0]?.event, 'ws_error');
            assert.equal(received[0]?.data.code, 400);
            assert.equal(received.filter(item => item.event === 'disconnect').length, 1);
        } finally {
            await new Promise(resolve => rejected.close(resolve));
        }
    });
    await t.test('stale session attachment reports terminal offline without invoking login ready', async () => {
        const events = new EventEmitter();
        const received = [];
        events.on('disconnect', info => received.push(info));
        const network = new HostedNetwork({ ...config, sessionId: 'missing-session-fixture' }, events, () => {}, () => {});
        networks.push(network);
        let ready = false;
        await network.connect('FAKE-UNUSED-CODE', () => { ready = true; });
        assert.equal(ready, false);
        assert.equal(network.socket, null);
        assert.equal(received.length, 1);
        assert.equal(received[0].terminal, true);
        assert.equal(received[0].source, 'session_attach');
    });
    const backend = await SessionClient.open('backend');
    try {
        await backend.call('stopAccount', { accountId: 'fixture', accountKey: 'fixture-key' });
        assert.equal((await control.call('listSessions')).sessions.some(item => item.accountId === 'fixture'), false);
    } finally { backend.close(); }
});
