'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, fork } = require('node:child_process');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { SessionClient } = require('../src/session/ipc');
const paths = require('../src/session/runtime-paths');
const { loadProto, types } = require('../src/utils/proto');
const { getContract } = require('../src/session/contract');
const { checkHost } = require('../src/session/check-host');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('backend replacement preserves actual gateway socket and one login; incompatible candidate is rejected first', { timeout: 30000 }, async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-update-continuity-'));
    const env = { FARM_DATA_DIR: path.join(tmp, 'data'), FARM_RUNTIME_DIR: path.join(tmp, 'runtime'), FARM_SESSION_SOCKET: path.join(tmp, 'session.sock') };
    const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    paths.resetRuntimePathsCache();
    fs.mkdirSync(env.FARM_RUNTIME_DIR, { recursive: true });
    let host; let backend; let connections = 0; let logins = 0; let closes = 0;
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    t.after(async () => {
        if (backend?.proc.exitCode === null) backend.proc.kill();
        if (host && host.exitCode === null) { host.kill(); await Promise.race([once(host, 'exit'), delay(3000)]); }
        for (const socket of server.clients) socket.terminate();
        await new Promise(resolve => server.close(resolve));
        for (const key of Object.keys(env)) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; }
        delete process.env.FARM_BACKEND_INSTANCE_ID;
        paths.resetRuntimePathsCache();
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    await once(server, 'listening');
    await loadProto();
    server.on('connection', socket => {
        connections++;
        socket.on('close', () => closes++);
        socket.on('message', bytes => {
            const frame = types.GateMessage.decode(bytes);
            const method = frame.meta.method_name;
            let body = Buffer.alloc(0);
            if (method === 'Login' || method === 'PlayerLogin') {
                logins++;
                const Type = method === 'Login' ? types.LoginReply : types.PlayerLoginReply;
                body = Type.encode(Type.fromObject({ basic: { gid: 12345, name: 'local fixture', level: 1 }, unlocked_scene_ids: [1] })).finish();
            } else if (method === 'PlayerSceneLogin') {
                const protocol = require('../src/services/ranch-protocol').createRanchProtocol();
                const Type = protocol.rpc.PlayerSceneLogin.responseType;
                body = Type.encode({ global_scene_id: 1 }).finish();
            }
            socket.send(types.GateMessage.encode({ meta: { ...frame.meta, message_type: 2, error_code: 0 }, body }).finish());
        });
    });
    host = spawn(process.execPath, ['--require', path.join(__dirname, 'fixtures/session-test-security.cjs'), path.join(__dirname, '../src/session/host.js')], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    host.stdout.on('data', data => { output += data; });
    host.stderr.on('data', data => { output += data; });
    let healthy;
    for (let i = 0; i < 80; i++) { try { healthy = await checkHost(); break; } catch { await delay(75); } }
    assert.ok(healthy?.ok, output);
    const identity = healthy.hostInstanceId;
    const connectBackend = async instanceId => {
        const proc = fork(path.join(__dirname, 'fixtures/session-test-backend.cjs'), [], { env: { ...process.env, ...env, FARM_BACKEND_INSTANCE_ID: instanceId }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
        proc.stdout.on('data', data => { output += data; });
        proc.stderr.on('data', data => { output += data; });
        const first = await Promise.race([once(proc, 'message'), once(proc, 'exit').then(() => { throw new Error(output); })]);
        assert.equal(first[0].ready, true);
        let seq = 0;
        backend = { proc, call(op, params = {}) {
            const id = ++seq;
            return new Promise((resolve, reject) => {
                const handler = message => {
                    if (message.id !== id) return;
                    proc.off('message', handler);
                    if (message.error) reject(new Error(message.error)); else resolve(message.result);
                };
                proc.on('message', handler);
                proc.send({ id, op, params });
            });
        } };
    };
    await connectBackend('old-backend');
    const opened = await backend.call('openSession', { accountId: 'fixture', accountKey: 'fixture-key', config: { code: 'FAKE-LOCAL-ONLY', platform: 'qq', systemServerUrl: `ws://127.0.0.1:${server.address().port}/`, systemClientVersion: '1.14.0' } }, 15000).catch(error => { throw new Error(`${error.message}\n${output}`); });
    assert.equal(logins, 1);
    assert.equal(connections, 1);
    const candidate = new SessionClient();
    await assert.rejects(candidate.call('hello', { role: 'control', ipcVersion: getContract().SESSION_IPC_VERSION + 1 }), /握手/);
    candidate.close();
    assert.equal((await checkHost()).hostInstanceId, identity);
    // Graceful backend update: release ownership/lock, leave the gateway alive.
    const oldPid = backend.proc.pid;
    const exited = once(backend.proc, 'exit');
    await backend.call('shutdown');
    await exited;
    await delay(100);
    assert.equal(closes, 0);
    await connectBackend('new-backend');
    assert.notEqual(backend.proc.pid, oldPid, 'backend must be a replacement process');
    const attached = await backend.call('attachSession', { accountId: 'fixture', accountKey: 'fixture-key', sessionId: opened.session.sessionId }, 10000);
    assert.equal(attached.session.sessionId, opened.session.sessionId);
    assert.equal((await checkHost()).hostInstanceId, identity);
    const reply = await backend.call('request', { service: 'fixture.Service', method: 'AfterUpdate', body: '', options: { timeoutMs: 2000 } });
    assert.equal(reply.meta.method_name, 'AfterUpdate');
    assert.deepEqual({ connections, logins, closes }, { connections: 1, logins: 1, closes: 0 });
});
