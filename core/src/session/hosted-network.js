'use strict';

/**
 * 后端 worker 内的网络替身：把 connect/sendMsgAsync 通过本地 IPC 转交给会话宿主。
 * 会话宿主进程持有真实 WebSocket，因此后端更新/重启时游戏连接保持在线。
 */
const { SessionClient } = require('./ipc');
const { createRpcDiagnostics, numericCode, byteLength } = require('../runtime/rpc-diagnostics');
const { getRequestPriority } = require('../utils/request-priority');

class HostedNetwork {
    constructor(config, events, restore, notify, diagnosticOptions = {}) {
        this.config = config;
        this.events = events;
        this.restore = restore;
        this.notify = notify;
        this.client = null;
        this.released = false;
        this.socket = null; // { readyState: 1 } 供 getWs()/isConnected() 判断
        this.load = null;
        this.rpcDiagnostics = createRpcDiagnostics({ ...diagnosticOptions, scope: 'hosted_client' });
        this.connectionGeneration = 0;
    }

    async connect(code, onLoginSuccess) {
        try {
            const client = await SessionClient.open('backend');
            if (this.released) { client.close(); return; }
            this.client = client;
            client.on('closed', () => this._disconnected({ source: 'session_ipc', reason: '与会话宿主的连接已关闭' }));
            client.on('event', (event, data) => {
                if (this.released) return;
                if (event === 'notify' && this.socket) {
                    try { this.notify(Buffer.from(data, 'base64')); } catch { /* ignore */ }
                }
                if (event === 'telemetry') this.load = data && data.load;
                if (event === 'disconnected') this._disconnected(data);
                if (event === 'ws_error' || event === 'kickout') this.events.emit(event, data);
            });
            const { accountId, accountKey, sessionId, ...settings } = this.config;
            this.config = undefined;
            const args = sessionId
                ? { accountId, accountKey, sessionId }
                : { accountId, accountKey, config: { ...settings, code } };
            const { snapshot } = await client.call(sessionId ? 'attachSession' : 'openSession', args, 60000);
            if (this.released) return;
            this.load = snapshot && snapshot.load;
            this.restore(snapshot);
            this.connectionGeneration++;
            this.socket = { readyState: 1 };
            if (typeof onLoginSuccess === 'function') await onLoginSuccess();
        } catch (err) {
            this._disconnected({ source: 'session_attach', reason: err && err.message });
        }
    }

    _disconnected(data) {
        if (this.released) return;
        this.released = true;
        this.socket = null;
        this.client && this.client.close();
        // Hosted sessions are destroyed on disconnect; this adapter cannot reconnect.
        this.events.emit('disconnect', { ...(data || { source: 'session', reason: '会话已断开' }), terminal: true });
    }

    async request(service, method, body, options, hooks) {
        const diagnostic = this.rpcDiagnostics.start({ service, method, priority: getRequestPriority(options?.priority),
            connectionGeneration: this.connectionGeneration, requestBytes: byteLength(body) });
        try {
            if (!this.socket || !this.client) {
                this.rpcDiagnostics.annotate(diagnostic, { phase: 'connection' });
                throw new Error(`会话未连接: ${method}`);
            }
            // Includes IPC dispatch, remote scene/gate/encoding/response and return IPC.
            // The actual socket send->response interval is measured in gateway network.js.
            this.rpcDiagnostics.startPhase(diagnostic, 'ipc');
            const result = await this.client.call('request', {
                service,
                method,
                body: Buffer.from(body).toString('base64'),
                options,
                guarded: Boolean((hooks && hooks.beforeSend) || (hooks && hooks.onSent)),
            }, (Number(options && options.timeoutMs) || 20000) + 1500, hooks);
            this.rpcDiagnostics.endPhase(diagnostic, 'ipc');
            const decoded = { body: Buffer.from(result.body, 'base64'), meta: result.meta };
            this.rpcDiagnostics.finish(diagnostic, { status: 'ok', phase: 'ipc', code: 0, responseBytes: byteLength(decoded.body) });
            return decoded;
        } catch (error) {
            let status = 'error', phase;
            try {
                if (error?.code === 'IPC_TIMEOUT') { status = 'timeout'; phase = 'ipc'; }
                if (error?.code === 'REQUEST_TIMEOUT') { status = 'timeout'; phase = 'response'; }
                if (error?.code === 'ENCODE_TIMEOUT') { status = 'timeout'; phase = 'encode'; }
                if (error?.code === 'CONNECTION_CLOSED') status = 'cancelled';
            } catch { /* never inspect arbitrary error text */ }
            this.rpcDiagnostics.finish(diagnostic, { status, phase, code: numericCode(error) });
            throw error;
        }
    }

    getMemoryDiagnostics() {
        const rpc = this.rpcDiagnostics.snapshot();
        const oldestPending = rpc.health?.oldest || null;
        return { rpc, health: { scope: 'hosted_client', connected: Boolean(this.socket && this.client),
            connectionGeneration: this.connectionGeneration, pending: rpc.health?.inFlight || 0,
            oldestPending, oldestPendingAgeMs: oldestPending?.ageMs || 0 },
        gates: { available: false, reason: 'hosted_client' } };
    }

    activate() {
        return this.client && this.client.call('activate');
    }

    async release(op) {
        if (this.released) return;
        this.released = true;
        this.socket = null;
        if (!this.client) return;
        try { await this.client.call(op); }
        finally { this.client.close(); }
    }

    invalidate(reason) {
        void this.release('close').catch(() => {}).finally(() => {
            this.events.emit('disconnect', { source: 'game_scene_unknown', reason, terminal: true });
        });
    }
}

module.exports = { HostedNetwork };
