'use strict';

/**
 * 后端 worker 内的网络替身：把 connect/sendMsgAsync 通过本地 IPC 转交给会话宿主。
 * 会话宿主进程持有真实 WebSocket，因此后端更新/重启时游戏连接保持在线。
 */
const { SessionClient } = require('./ipc');

class HostedNetwork {
    constructor(config, events, restore, notify) {
        this.config = config;
        this.events = events;
        this.restore = restore;
        this.notify = notify;
        this.client = null;
        this.released = false;
        this.socket = null; // { readyState: 1 } 供 getWs()/isConnected() 判断
        this.load = null;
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
        if (!this.socket || !this.client) throw new Error(`会话未连接: ${method}`);
        const result = await this.client.call('request', {
            service,
            method,
            body: Buffer.from(body).toString('base64'),
            options,
            guarded: Boolean((hooks && hooks.beforeSend) || (hooks && hooks.onSent)),
        }, (Number(options && options.timeoutMs) || 20000) + 1500, hooks);
        return { body: Buffer.from(result.body, 'base64'), meta: result.meta };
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
