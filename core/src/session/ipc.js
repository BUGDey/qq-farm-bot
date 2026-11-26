'use strict';

const { EventEmitter } = require('node:events');
const net = require('node:net');
const process = require('node:process');
const { getContract } = require('./contract');
const { getRuntimePaths } = require('./runtime-paths');

function wireError(cause) {
    return {
        name: cause && cause.name,
        message: String((cause && cause.message) != null ? cause.message : cause),
        code: cause && cause.code,
        serviceName: cause && cause.serviceName,
        methodName: cause && cause.methodName,
        errorMessage: cause && cause.errorMessage,
        clientSeq: cause && cause.clientSeq,
        outcomeUnknown: cause && cause.outcomeUnknown,
    };
}

class SessionClient extends EventEmitter {
    constructor() {
        super();
        const { encodeFrame, FrameDecoder, SESSION_IPC_VERSION } = getContract();
        this._contract = { encodeFrame, FrameDecoder, SESSION_IPC_VERSION };
        this.calls = new Map();
        this.seq = 0;
        this.socket = net.createConnection(getRuntimePaths().sessionSocketEndpoint);
        const decoder = new FrameDecoder(
            frame => this._receive(frame),
            err => this.socket.destroy(err),
        );
        this.socket.on('data', data => decoder.push(data));
        this.socket.on('error', err => this._fail(err));
        this.socket.once('close', () => {
            this._fail(new Error('会话宿主连接已关闭'));
            this.emit('closed');
        });
        this._ipcVersion = SESSION_IPC_VERSION;
    }

    static async open(role, timeoutMs = 3000) {
        const client = new SessionClient();
        try {
            await client.call('hello', {
                ipcVersion: client._ipcVersion,
                role,
                instanceId: process.env.FARM_BACKEND_INSTANCE_ID,
            }, timeoutMs);
            return client;
        } catch (err) {
            client.close();
            throw err;
        }
    }

    call(op, params = {}, timeoutMs = 3000, hooks) {
        const { encodeFrame } = this._contract;
        if (this.socket.destroyed) return Promise.reject(new Error('会话宿主连接已关闭'));
        const id = String(++this.seq);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const pending = this.calls.get(id);
                this.calls.delete(id);
                if (!this.socket.destroyed) {
                    try { this.socket.write(encodeFrame({ kind: 'cancel', id })); } catch { /* ignore */ }
                }
                reject(Object.assign(new Error(`会话宿主请求超时: ${op}`), {
                    outcomeUnknown: Boolean(pending && pending.approved),
                }));
            }, timeoutMs);
            this.calls.set(id, { resolve, reject, timer, hooks, approved: false });
            try {
                this.socket.write(encodeFrame({ kind: 'req', id, op, params }));
            } catch (e) {
                clearTimeout(timer);
                this.calls.delete(id);
                reject(e);
            }
        });
    }

    _receive(frame) {
        const { encodeFrame } = this._contract;
        if (frame.kind === 'event') {
            this.emit('event', frame.event, frame.data);
            return;
        }
        const call = this.calls.get(frame.id);
        if (!call) return;
        if (frame.kind === 'prepare') {
            try {
                const blocked = call.hooks && typeof call.hooks.beforeSend === 'function'
                    ? call.hooks.beforeSend() : null;
                if (blocked) throw blocked;
                if (call.hooks && typeof call.hooks.onSent === 'function') call.hooks.onSent();
                call.approved = true;
                this.socket.write(encodeFrame({ kind: 'decision', id: frame.id, ok: true }));
            } catch (err) {
                this.socket.write(encodeFrame({ kind: 'decision', id: frame.id, ok: false, error: wireError(err) }));
            }
            return;
        }
        if (frame.kind !== 'res') return;
        clearTimeout(call.timer);
        this.calls.delete(frame.id);
        if (frame.ok) call.resolve(frame.result);
        else call.reject(Object.assign(new Error((frame.error && frame.error.message) || '会话请求失败'), frame.error || {}));
    }

    _fail(error) {
        for (const call of this.calls.values()) {
            clearTimeout(call.timer);
            call.reject(Object.assign(new Error(error.message), { outcomeUnknown: Boolean(call.approved) }));
        }
        this.calls.clear();
    }

    close() { this.socket.destroy(); }
}

async function listHostedSessions() {
    const client = await SessionClient.open('backend');
    try {
        return (await client.call('listSessions')).sessions;
    } finally {
        client.close();
    }
}

async function getHostedMemoryDiagnostics(options = {}) {
    const requested = Number(options && options.timeoutMs);
    const timeoutMs = Number.isFinite(requested) ? Math.min(3000, Math.max(100, requested)) : 1500;
    const deadline = Date.now() + timeoutMs;
    let client;
    try {
        client = await SessionClient.open('control', timeoutMs);
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('会话宿主请求超时: memoryDiagnostics');
        const result = await client.call('memoryDiagnostics', {}, remaining);
        if (!result || result.schemaVersion !== 1 || !Array.isArray(result.sessions)) {
            return { schemaVersion: 1, partial: true, reason: 'unsupported', main: null, counts: null, sessions: [] };
        }
        return result;
    } catch (error) {
        const message = String(error && error.message);
        const reason = /未知.*操作|此操作需要后端连接|unknown.*(?:op|method)|unsupported/i.test(message) ? 'unsupported'
            : /超时|timeout/i.test(message) ? 'timeout' : 'unavailable';
        // Never copy errors from a possibly older host; they may contain request data.
        return { schemaVersion: 1, partial: true, reason, main: null, counts: null, sessions: [] };
    } finally { if (client) client.close(); }
}

function accountSessionKey(account) {
    return JSON.stringify([String(account.id), account.createdAt]);
}

function findAccountSession(sessions, account) {
    const key = accountSessionKey(account);
    return sessions.find(s => s.accountKey === key && s.platform === account.platform);
}

async function stopHostedAccount(accountId, accountKey) {
    const client = await SessionClient.open('backend');
    try {
        await client.call('stopAccount', { accountId, accountKey });
    } finally {
        client.close();
    }
}

async function getServiceSummary() {
    let hostRunning = false;
    if (process.env.FARM_SESSION_SOCKET) {
        try {
            const client = await SessionClient.open('control', 800);
            client.close();
            hostRunning = true;
        } catch { /* 宿主不可用时仍返回后端实例，便于控制脚本诊断 */ }
    }
    return {
        backendInstanceId: process.env.FARM_BACKEND_INSTANCE_ID || '',
        backendReleaseId: process.env.FARM_RELEASE_ID || 'dev',
        hostRunning,
    };
}

module.exports = {
    SessionClient,
    wireError,
    listHostedSessions,
    accountSessionKey,
    findAccountSession,
    stopHostedAccount,
    getServiceSummary,
    getHostedMemoryDiagnostics,
};
