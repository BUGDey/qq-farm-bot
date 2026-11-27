'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const process = require('node:process');
const { Worker } = require('node:worker_threads');
const { getContract } = require('./contract');
const { getRuntimePaths } = require('./runtime-paths');
const { wireError, sanitizeThreadMetrics, sanitizeDiagnosticIdentity, sanitizeNetworkDiagnostics, diagnosticCompatibility, diagnosticError } = require('./ipc');
const { getDiagnosticIdentity } = require('../runtime/diagnostic-identity');
const { readThreadMemory } = require('../runtime/memory-diagnostics');

const {
    acquireExclusiveLock,
    encodeFrame,
    FrameDecoder,
    readLockMetadata,
    SESSION_IPC_VERSION,
} = getContract();

const paths = getRuntimePaths();
const hostInstanceId = randomUUID();
const releaseId = process.env.FARM_RELEASE_ID || 'dev';
const sessions = new Map();
const peers = new Set();
let memorySample;
const MEMORY_TIMEOUT_MS = 800;
const MEMORY_CONCURRENCY = 4;
const memoryFields = ['heapUsed', 'heapTotal', 'external', 'arrayBuffers'];
const count = value => Number.isFinite(value) && value >= 0 ? Math.min(value, Number.MAX_SAFE_INTEGER) : 0;
const heapFields = ['total_heap_size', 'total_heap_size_executable', 'total_physical_size', 'total_available_size',
    'used_heap_size', 'heap_size_limit', 'malloced_memory', 'peak_malloced_memory', 'does_zap_garbage',
    'number_of_native_contexts', 'number_of_detached_contexts'];
const heapSpaceNames = new Set(['read_only_space', 'new_space', 'old_space', 'code_space', 'map_space',
    'large_object_space', 'code_large_object_space', 'new_large_object_space', 'shared_space', 'shared_large_object_space',
    'trusted_space', 'trusted_large_object_space', 'shared_trusted_space', 'shared_trusted_large_object_space']);
// Resource names are a closed Node diagnostic vocabulary, never arbitrary worker strings.
const resourceNames = new Set(['Timeout', 'Immediate', 'MessagePort', 'TCPServerWrap', 'TCPSocketWrap', 'TCPConnectWrap',
    'PipeWrap', 'PipeServerWrap', 'PipeConnectWrap', 'UDPWrap', 'TTYWrap', 'ProcessWrap', 'SignalWrap', 'FSEventWrap',
    'FSReqCallback', 'FSReqPromise', 'FileHandle', 'FileHandleCloseReq', 'GetAddrInfoReqWrap', 'GetNameInfoReqWrap',
    'ShutdownWrap', 'WriteWrap', 'TLSWrap', 'JSStream', 'StatWatcher', 'Zlib', 'Worker', 'CryptoJob', 'QueryWrap']);
function numericFields(value, fields) {
    return Object.fromEntries(fields.map(key => [key, count(value && value[key])]));
}
function gcSummary(value) {
    const result = numericFields(value, ['count', 'durationMs']);
    result.byKind = {};
    for (const kind of ['minor', 'major', 'incremental', 'weakcb', 'unknown']) {
        if (value && value.byKind && value.byKind[kind]) result.byKind[kind] = numericFields(value.byKind[kind], ['count', 'durationMs']);
    }
    return result;
}
function isolateMemory(value = {}) {
    const result = { ...numericFields(value, memoryFields), ...sanitizeThreadMetrics(value) };
    for (const key of ['pid', 'threadId', 'processUptimeSeconds', 'threadUptimeSeconds', 'processStartedAt', 'diagnosticsStartedAt']) {
        if (Number.isFinite(value[key]) && value[key] >= 0) result[key] = count(value[key]);
    }
    for (const key of ['nodeVersion', 'v8Version']) {
        if (typeof value[key] === 'string' && /^v?\d{1,3}(?:\.\d{1,10}){1,3}(?:-node\.\d{1,10})?$/.test(value[key])) result[key] = value[key];
    }
    if (value.v8HeapStatistics && typeof value.v8HeapStatistics === 'object') result.v8HeapStatistics = numericFields(value.v8HeapStatistics, heapFields);
    if (Array.isArray(value.v8HeapSpaces)) result.v8HeapSpaces = value.v8HeapSpaces.slice(0, 32)
        .filter(space => space && heapSpaceNames.has(space.name)).map(space => ({ name: space.name,
            ...numericFields(space, ['space_size', 'space_used_size', 'space_available_size', 'physical_space_size']) }));
    if (value.gc && typeof value.gc === 'object') {
        const gc = value.gc;
        result.gc = { available: gc.available === true, observingSince: Number.isFinite(gc.observingSince) ? count(gc.observingSince) : null,
            cumulative: gcSummary(gc.cumulative), recent: gcSummary(gc.recent),
            ...numericFields(gc, ['windowMs', 'bucketMs', 'bucketCount']), lastMajorGc: gc.lastMajorGc && typeof gc.lastMajorGc === 'object'
                ? numericFields(gc.lastMajorGc, ['sampledAt', 'startTimeMs', 'durationMs', 'observerDelayMs', ...memoryFields]) : null };
    }
    if (value.activeResources && typeof value.activeResources === 'object') {
        const resources = value.activeResources;
        const byType = {};
        let otherCount = count(resources.otherCount);
        for (const [name, amount] of Object.entries(resources.byType || {}).slice(0, 64)) {
            if (resourceNames.has(name)) byType[name] = count(amount);
            else otherCount = count(otherCount + count(amount));
        }
        result.activeResources = { available: resources.available === true, byType, otherCount, maxTypes: 64 };
    }
    if (value.listeners && typeof value.listeners === 'object') result.listeners = numericFields(value.listeners,
        ['warning', 'unhandledRejection', 'uncaughtException', 'uncaughtExceptionMonitor', 'beforeExit', 'exit']);
    return result;
}
function hasEnhancedMetrics(memory) {
    return !!(memory.v8HeapStatistics && Array.isArray(memory.v8HeapSpaces) && memory.gc && memory.activeResources && memory.listeners);
}

function send(peer, frame) {
    if (!peer.socket.destroyed) peer.socket.write(encodeFrame(frame));
}

class GatewaySession {
    constructor(accountKey, accountId, platform) {
        this.sessionId = randomUUID();
        this.accountKey = accountKey;
        this.accountId = accountId;
        this.platform = platform;
        this.owner = undefined;
        this.opening = undefined;
        this.epoch = 0;
        this.seq = 0;
        this.pending = new Map();
        this.lifecycle = 'CONNECTING';
        this.businessState = 'DETACHED';
        this.onlineAt = 0;
        this.heartbeatReplies = 0;

        const source = __filename.endsWith('.ts');
        this.worker = new Worker(path.join(__dirname, source ? 'gateway-worker.ts' : 'gateway-worker.js'), {
            env: {
                ...process.env,
                FARM_GATEWAY_WORKER: '1',
                FARM_ACCOUNT_ID: accountId,
                FARM_DATA_DIR: paths.hostDataDir,
            },
            ...(source ? { execArgv: ['--require', 'tsx/cjs'] } : {}),
        });
        this.worker.on('message', message => this._receive(message));
        this.worker.once('error', err => this._finish(err));
        this.worker.once('exit', code => this._finish(new Error(`网关工作进程已退出 (${code})`)));
    }

    summary() {
        return {
            sessionId: this.sessionId,
            accountId: this.accountId,
            accountKey: this.accountKey,
            platform: this.platform,
            lifecycle: this.lifecycle,
            businessState: this.businessState,
            onlineAt: this.onlineAt,
            attachedBackendId: (this.owner && this.owner.instanceId) || '',
            heartbeatReplies: this.heartbeatReplies,
        };
    }

    bind(peer) {
        if (this.owner || peer.session) throw new Error('会话仍由另一个连接持有');
        this.owner = peer;
        peer.session = this;
        this.businessState = 'ATTACHING';
        this.worker.postMessage({ op: 'bind', epoch: ++this.epoch });
    }

    unbind(peer) {
        if (this.owner !== peer) return;
        this.owner = undefined;
        peer.session = undefined;
        peer.jobs.clear();
        this.businessState = 'DETACHED';
        this.worker.postMessage({ op: 'unbind', epoch: ++this.epoch });
    }

    call(op, params, peer, requestId) {
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, peer, requestId });
            if (peer && requestId) peer.jobs.set(requestId, id);
            this.worker.postMessage({ id, op, params, epoch: this.epoch });
        });
    }

    memoryDiagnostics(timeoutMs) {
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(Object.assign(new Error('memory diagnostics timeout'), { code: 'MEMORY_TIMEOUT' }));
            }, timeoutMs);
            this.pending.set(id, {
                resolve: result => { clearTimeout(timer); resolve(result); },
                reject: error => { clearTimeout(timer); reject(error); },
            });
            try { this.worker.postMessage({ id, op: 'memoryDiagnostics' }); }
            catch (error) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(error);
            }
        });
    }

    decision(peer, frame) {
        const id = peer.jobs.get(frame.id);
        if (this.owner === peer && id !== undefined) {
            this.worker.postMessage({
                op: frame.kind,
                id,
                epoch: this.epoch,
                ok: frame.ok,
                error: frame.error,
            });
        }
    }

    _receive(message) {
        if (message.event) {
            if (message.event === 'telemetry' && message.data) {
                this.heartbeatReplies = message.data.heartbeatReplies || 0;
            }
            if (message.event === 'online') {
                this.lifecycle = 'ONLINE';
                this.onlineAt = Date.now();
            }
            if (this.owner) {
                try { send(this.owner, { kind: 'event', event: message.event, data: message.data }); }
                catch { this.owner.socket.destroy(); }
            }
            if (message.event === 'disconnected') {
                this._stop((message.data && message.data.reason) || '游戏连接结束', false);
            }
            return;
        }
        const job = this.pending.get(message.id);
        if (!job) return;
        if (message.prepare) {
            if (job.peer && job.peer === this.owner) {
                send(job.peer, { kind: 'prepare', id: job.requestId });
            }
            return;
        }
        this.pending.delete(message.id);
        if (job.requestId && job.peer) job.peer.jobs.delete(job.requestId);
        if (message.ok) job.resolve(message.result);
        else job.reject(Object.assign(new Error((message.error && message.error.message) || '会话请求失败'), message.error || {}));
    }

    _finish(error, notify = true) {
        if (this.lifecycle === 'CLOSED') return;
        this.lifecycle = 'CLOSED';
        if (sessions.get(this.accountId) === this) sessions.delete(this.accountId);
        if (this.owner) {
            if (notify && !this.owner.socket.destroyed) {
                send(this.owner, { kind: 'event', event: 'disconnected', data: { source: 'host_worker_exit', reason: error.message } });
            }
            this.owner.session = undefined;
            this.owner.jobs.clear();
            this.owner = undefined;
        }
        for (const job of this.pending.values()) job.reject(error);
        this.pending.clear();
    }

    async _stop(reason, notify = true) {
        this._finish(new Error(reason), notify);
        try { await this.worker.terminate(); } catch { /* ignore */ }
    }
}

function readDiagnosticIdentity() {
    try { return getDiagnosticIdentity(); } catch { return null; }
}

function hostInfo() {
    return {
        ready: true,
        hostInstanceId,
        releaseId,
        ipcVersion: SESSION_IPC_VERSION,
        pid: process.pid,
        sessionCount: sessions.size,
        diagnosticSchemaVersions: [1, 2, 3],
        diagnosticCapabilities: ['memory', 'enhancedMemory', 'threadCpu', 'eventLoop', 'eventLoopDelay', 'identity', 'network'],
        diagnosticIdentity: readDiagnosticIdentity(),
    };
}

function memoryDiagnostics() {
    // Coalesce callers so repeated control requests cannot flood worker queues.
    if (memorySample) return memorySample;
    memorySample = (async () => {
        const sampleStartedAt = Date.now();
        const entries = [...sessions.values()];
        const result = {
            schemaVersion: 3, sampledAt: sampleStartedAt, sampleStartedAt, hostInstanceId,
            role: 'host', diagnosticIdentity: readDiagnosticIdentity(), partial: false, componentErrors: [], main: null,
            counts: {
                sessions: entries.length, peers: peers.size,
                pending: entries.reduce((sum, session) => sum + session.pending.size, 0),
                jobs: [...peers].reduce((sum, peer) => sum + peer.jobs.size, 0),
            },
            sessions: Array.from({ length: entries.length }),
        };
        if (!result.diagnosticIdentity) {
            result.partial = true;
            result.componentErrors.push({ component: 'identity', code: 'LOCAL_COLLECTION_UNAVAILABLE' });
        }
        try {
            const usage = readThreadMemory({ includeRss: true }); // RSS is process-wide: only the host main owns it.
            result.main = { ...isolateMemory(usage), pid: process.pid, rss: count(usage.rss) };
            if (!hasEnhancedMetrics(result.main)) {
                result.partial = true;
                result.componentErrors.push({ component: 'main', code: 'ENHANCED_METRICS_UNAVAILABLE' });
            }
        } catch {
            result.partial = true;
            result.componentErrors.push({ component: 'main', code: 'LOCAL_COLLECTION_UNAVAILABLE' });
        }
        let cursor = 0;
        const deadline = sampleStartedAt + MEMORY_TIMEOUT_MS;
        const sample = async () => {
            while (cursor < entries.length) {
                const index = cursor++;
                const session = entries[index];
                const requestStartedAt = Date.now();
                const sampledWorker = session.worker;
                const row = { sessionId: session.sessionId, accountId: session.accountId, role: 'gateway',
                    threadId: sampledWorker.threadId, generation: session.sessionId, pending: session.pending.size,
                    sampleStartedAt: requestStartedAt, partial: false, componentErrors: [] };
                result.sessions[index] = row;
                try {
                    const remaining = deadline - Date.now();
                    if (remaining <= 0) throw Object.assign(new Error('deadline'), { code: 'MEMORY_TIMEOUT' });
                    const data = await session.memoryDiagnostics(remaining);
                    if (sessions.get(session.accountId) !== session || session.worker !== sampledWorker) {
                        row.partial = true; row.reason = 'worker_replaced'; row.errorCode = 'DIAGNOSTIC_WORKER_REPLACED';
                        continue;
                    }
                    if (!data || ![1, 2, 3].includes(data.schemaVersion)) {
                        row.partial = true; row.reason = 'unsupported'; row.reasonDetail = data && Number.isInteger(data.schemaVersion) ? 'unsupported_schema' : 'malformed_response';
                        row.errorCode = 'DIAGNOSTIC_UNSUPPORTED'; row.requiredUpgrade = null; row.restartScope = 'gateway-worker';
                        row.compatibility = diagnosticCompatibility(data && data.schemaVersion);
                        continue;
                    }
                    row.schemaVersion = data.schemaVersion;
                    row.collection = { sampleStartedAt: Number.isFinite(data.sampleStartedAt) ? count(data.sampleStartedAt) : null,
                        sampleCompletedAt: Number.isFinite(data.sampleCompletedAt) ? count(data.sampleCompletedAt) : null,
                        durationMs: Number.isFinite(data.durationMs) ? count(data.durationMs) : null };
                    row.diagnosticIdentity = sanitizeDiagnosticIdentity(data.diagnosticIdentity || data.memory?.diagnosticIdentity);
                    row.memory = data.memory && typeof data.memory === 'object' ? isolateMemory(data.memory) : null;
                    row.network = sanitizeNetworkDiagnostics(data.network);
                    row.jobs = data.jobs === undefined ? null : count(data.jobs);
                    row.inFlight = data.inFlight === undefined ? null : count(data.inFlight);
                    row.partial = data.partial === true;
                    for (const error of Array.isArray(data.componentErrors) ? data.componentErrors.slice(0, 8) : []) {
                        if (error && ['memory', 'network', 'identity', 'scene'].includes(error.component)) row.componentErrors.push({ component: error.component, code: 'LOCAL_COLLECTION_UNAVAILABLE' });
                    }
                    for (const component of ['memory', 'network']) if (!row[component] && !row.componentErrors.some(error => error.component === component)) {
                        row.componentErrors.push({ component, code: 'LOCAL_COLLECTION_UNAVAILABLE' });
                    }
                    const observed = [];
                    if (row.memory) observed.push('memory');
                    if (row.memory && hasEnhancedMetrics(row.memory)) observed.push('enhancedMemory');
                    for (const key of ['threadCpu', 'eventLoop', 'eventLoopDelay']) if (row.memory && row.memory[key]) observed.push(key);
                    if (row.diagnosticIdentity) observed.push('identity');
                    if (row.network) observed.push('network');
                    row.compatibility = diagnosticCompatibility(data.schemaVersion, observed);
                    if (row.compatibility.missingCapabilities.length || row.componentErrors.length) {
                        row.partial = true;
                        row.reason = row.memory && !hasEnhancedMetrics(row.memory) ? 'enhanced_metrics_unavailable' : 'component_unavailable';
                    }
                    row.requiredUpgrade = data.schemaVersion < 3 && row.compatibility.missingCapabilities.length > 0;
                    row.restartScope = row.requiredUpgrade ? 'gateway-worker' : null;
                    row.errorCode = null;
                } catch (error) {
                    row.partial = true;
                    Object.assign(row, diagnosticError(error));
                    row.requiredUpgrade = row.reason === 'unsupported' ? true : null;
                    row.restartScope = row.reason === 'unsupported' ? 'gateway-worker' : null;
                    row.compatibility = diagnosticCompatibility(null);
                } finally {
                    row.sampleCompletedAt = Date.now();
                    row.durationMs = Math.max(0, row.sampleCompletedAt - requestStartedAt);
                    row.requestLatencyMs = row.durationMs;
                    result.partial = result.partial || row.partial;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(MEMORY_CONCURRENCY, entries.length) }, sample));
        result.sampleCompletedAt = Date.now();
        result.durationMs = Math.max(0, result.sampleCompletedAt - sampleStartedAt);
        result.sampling = { concurrency: MEMORY_CONCURRENCY, timeoutMs: MEMORY_TIMEOUT_MS,
            expectedWorkers: entries.length, completedWorkers: result.sessions.filter(row => row.memory).length,
            partialWorkers: result.sessions.filter(row => row.partial).length };
        return result;
    })().finally(() => { memorySample = undefined; });
    return memorySample;
}

async function dispatch(peer, frame) {
    const { op, params = {} } = frame;
    if (op === 'hello') {
        if (peer.role || params.ipcVersion !== SESSION_IPC_VERSION || !['backend', 'control'].includes(params.role)) {
            throw new Error('不兼容的会话 IPC 握手');
        }
        if (params.role === 'backend') {
            const writer = readLockMetadata(path.join(paths.runtimeDir, 'backend-writer.lock'));
            if (!writer || writer.instanceId !== params.instanceId) throw new Error('后端实例未持有运行锁');
        }
        peer.role = params.role;
        peer.instanceId = params.instanceId;
        return hostInfo();
    }
    if (!peer.role) throw new Error('需要先完成会话 IPC 握手');
    if (op === 'status') return hostInfo();
    if (op === 'memoryDiagnostics') return memoryDiagnostics();
    if (op === 'listSessions') {
        return { sessions: Array.from(sessions.values(), session => session.summary()) };
    }
    if (peer.role !== 'backend') throw new Error('此操作需要后端连接');
    const session = sessions.get(String(params.accountId));
    if (op === 'openSession') {
        if (session || peer.session) throw new Error('账号已有会话');
        if (!params.accountId || !params.accountKey || !(params.config && params.config.code)) {
            throw new Error('缺少账号标识或登录凭据');
        }
        const fresh = new GatewaySession(params.accountKey, String(params.accountId), (params.config && params.config.platform) || 'qq');
        sessions.set(fresh.accountId, fresh);
        fresh.bind(peer);
        try {
            fresh.opening = fresh.call('open', params.config);
            const snapshot = await fresh.opening;
            return { session: fresh.summary(), snapshot };
        } catch (err) {
            await fresh._stop('登录未完成');
            throw err;
        } finally {
            fresh.opening = undefined;
        }
    }
    if (op === 'attachSession') {
        if (!session || session.accountKey !== params.accountKey || session.sessionId !== params.sessionId) {
            throw new Error('已在线会话不匹配');
        }
        // A replacement account worker may connect before its old IPC peer has
        // closed, even inside the same backend instance. Session identity above
        // and the writer-lock handshake authorize takeover; peer identity, not
        // backend instance identity, determines whether ownership must move.
        if (peer.session) throw new Error('会话仍由另一个连接持有');
        if (session.owner && session.owner !== peer) {
            const previousOwner = session.owner;
            session.unbind(previousOwner);
            previousOwner.socket.destroy();
        }
        session.bind(peer);
        try {
            if (session.opening) await session.opening;
            if (session.owner !== peer) throw new Error('会话连接已经释放');
            const snapshot = await session.call('resume', {});
            return { session: session.summary(), snapshot };
        } catch (error) {
            session.unbind(peer);
            throw error;
        }
    }
    if (op === 'stopAccount') {
        if (session) {
            if (session.accountKey !== params.accountKey) throw new Error('停止账号失败：会话凭据不匹配');
            if (session.owner && session.owner.instanceId !== peer.instanceId) throw new Error('停止账号失败：会话已由其他后端接管');
            await session._stop('账号已停止');
        }
        return {};
    }
    const active = peer.session;
    if (!active || active.owner !== peer) throw new Error('后端已释放此会话');
    switch (op) {
        case 'request': return active.call('request', params, peer, frame.id);
        case 'activate':
            active.businessState = 'ACTIVE';
            return {};
        case 'detach':
            active.unbind(peer);
            return {};
        case 'close':
            await active._stop('账号已停止');
            return {};
        default: throw new Error(`未知的会话操作: ${op}`);
    }
}

async function main() {
    const lock = acquireExclusiveLock(path.join(paths.runtimeDir, 'session-host.lock'), {
        role: 'host', instanceId: hostInstanceId, releaseId, nonce: randomUUID(),
    });
    process.once('exit', () => lock.release());
    const endpoint = paths.sessionSocketEndpoint;
    if (process.platform !== 'win32') {
        fs.mkdirSync(path.dirname(endpoint), { recursive: true, mode: 0o700 });
        if (fs.existsSync(endpoint)) {
            if (!fs.lstatSync(endpoint).isSocket()) throw new Error('IPC 路径不是套接字');
            const active = await new Promise((resolve, reject) => {
                const probe = net.createConnection(endpoint);
                probe.once('connect', () => { probe.destroy(); resolve(true); });
                probe.once('error', e => {
                    if (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') resolve(false);
                    else reject(e);
                });
            });
            if (active) throw new Error('IPC 套接字已在使用');
            if (fs.existsSync(endpoint)) fs.unlinkSync(endpoint);
        }
    }
    const server = net.createServer(socket => {
        const peer = { socket, jobs: new Map() };
        peers.add(peer);
        const decoder = new FrameDecoder(frame => {
            if (frame && (frame.kind === 'cancel' || frame.kind === 'decision')) {
                if (peer.session) peer.session.decision(peer, frame);
                return;
            }
            if (!frame || frame.kind !== 'req' || typeof frame.id !== 'string') {
                socket.destroy();
                return;
            }
            dispatch(peer, frame)
                .then(result => send(peer, { kind: 'res', id: frame.id, ok: true, result }))
                .catch(err => send(peer, { kind: 'res', id: frame.id, ok: false, error: wireError(err) }));
        }, () => socket.destroy());
        socket.on('data', chunk => decoder.push(chunk));
        socket.on('error', () => socket.destroy());
        socket.once('close', () => {
            if (peer.session) peer.session.unbind(peer);
            peers.delete(peer);
        });
    });
    server.listen(endpoint, () => {
        if (process.platform !== 'win32') fs.chmodSync(endpoint, 0o600);
    });
    const shutdown = async () => {
        server.close();
        for (const peer of peers) peer.socket.destroy();
        await Promise.all(Array.from(sessions.values(), session => session._stop('会话宿主已停止')));
        lock.release();
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
}

if (require.main === module) {
    main().catch(err => { console.error('[session-host]', err.message); process.exitCode = 1; });
}

module.exports = { hostInfo, main };
