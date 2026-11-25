'use strict';

// session-host IPC 集成测试：在独立进程里启动宿主，用 SessionClient 走真实本地 socket/IPC
// 验证握手（hello）、status、listSessions 与 IPC 版本不匹配拒绝。不连接真实游戏。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HOST_ENTRY = path.join(ROOT, 'src', 'session', 'host.js');
const { getContract } = require('../src/session/contract');
const runtimePaths = require('../src/session/runtime-paths');
const { SESSION_IPC_VERSION } = getContract();
const { SessionClient } = require('../src/session/ipc');

const ENV_KEYS = ['FARM_DATA_DIR', 'FARM_RUNTIME_DIR', 'FARM_SESSION_SOCKET'];

function useEnv(values) {
    const saved = {};
    for (const key of ENV_KEYS) {
        saved[key] = process.env[key];
        if (values[key] == null) delete process.env[key];
        else process.env[key] = values[key];
    }
    runtimePaths.resetRuntimePathsCache();
    return () => {
        for (const key of ENV_KEYS) {
            if (saved[key] == null) delete process.env[key];
            else process.env[key] = saved[key];
        }
        runtimePaths.resetRuntimePathsCache();
    };
}

function waitForFile(file, timeoutMs = 8000) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
        const tick = () => {
            if (fs.existsSync(file)) return resolve();
            if (Date.now() - start > timeoutMs) return reject(new Error(`等待文件超时: ${file}`));
            setTimeout(tick, 100);
        };
        tick();
    });
}

// 宿主 acquire lock 先于 server.listen，等 socket 真正可连再发请求，避免偶发 ENOENT。
function waitForSocket(endpoint, timeoutMs = 8000) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
        const attempt = () => {
            const sock = net.createConnection(endpoint);
            const done = (err) => {
                sock.destroy();
                if (!err) return resolve();
                if (Date.now() - start > timeoutMs) return reject(err);
                setTimeout(attempt, 100);
            };
            sock.once('connect', () => done(null));
            sock.once('error', done);
        };
        attempt();
    });
}

function startHost(env) {
    const proc = spawn(process.execPath, [HOST_ENTRY], {
        cwd: ROOT,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    return { proc, getStderr: () => stderr };
}

async function stopHost(proc) {
    if (!proc || proc.exitCode !== null) return;
    proc.kill('SIGTERM');
    await Promise.race([
        new Promise(resolve => proc.once('exit', resolve)),
        new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
}

function makeTmp(prefix) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const runtimeDir = path.join(tmp, 'runtime');
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    return { tmp, runtimeDir, dataDir };
}

test('session-host handshake: hello/status/listSessions over real IPC', async t => {
    const { tmp, runtimeDir, dataDir } = makeTmp('qq-farm-session-test-');
    const env = {
        FARM_DATA_DIR: dataDir,
        FARM_RUNTIME_DIR: runtimeDir,
        FARM_SESSION_SOCKET: path.join(runtimeDir, 'session-host.sock'),
    };
    const restoreEnv = useEnv(env);
    const host = startHost(env);
    t.after(async () => {
        await stopHost(host.proc);
        restoreEnv();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await waitForFile(path.join(runtimeDir, 'session-host.lock'));
    await waitForSocket(runtimePaths.getRuntimePaths().sessionSocketEndpoint);

    // control 角色无需 backend-writer.lock 即可连接（供健康检查使用）
    const client = await SessionClient.open('control', 4000);
    try {
        const status = await client.call('status', {}, 4000);
        assert.equal(status.ipcVersion, SESSION_IPC_VERSION);
        assert.ok(status.hostInstanceId, '宿主应报告实例 id');
        assert.equal(typeof status.sessionCount, 'number');
        assert.equal(typeof status.ready, 'boolean');

        const listed = await client.call('listSessions', {}, 4000);
        assert.ok(Array.isArray(listed.sessions), 'listSessions 应返回会话数组');
        assert.equal(listed.sessions.length, 0, '新宿主没有已附着会话');
    } finally {
        client.close();
    }
});

test('session-host rejects mismatched IPC version', async t => {
    const { tmp, runtimeDir, dataDir } = makeTmp('qq-farm-session-ver-test-');
    const env = {
        FARM_DATA_DIR: dataDir,
        FARM_RUNTIME_DIR: runtimeDir,
        FARM_SESSION_SOCKET: path.join(runtimeDir, 'session-host.sock'),
    };
    const restoreEnv = useEnv(env);
    const host = startHost(env);
    t.after(async () => {
        await stopHost(host.proc);
        restoreEnv();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    await waitForFile(path.join(runtimeDir, 'session-host.lock'));
    await waitForSocket(runtimePaths.getRuntimePaths().sessionSocketEndpoint);

    const client = new SessionClient();
    try {
        await assert.rejects(
            () => client.call('hello', { ipcVersion: SESSION_IPC_VERSION + 1, role: 'control' }, 4000),
            /IPC|版本|version|不兼容/i,
        );
    } finally {
        client.close();
    }
});
