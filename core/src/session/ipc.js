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
            client.helloResult = await client.call('hello', {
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

const ACCEPTED_DIAGNOSTIC_SCHEMAS = Object.freeze([1, 2, 3]);
const DIAGNOSTIC_CAPABILITIES = Object.freeze(['memory', 'enhancedMemory', 'threadCpu', 'eventLoop', 'eventLoopDelay', 'identity', 'network']);
const DIAGNOSTIC_REASONS = new Set(['unsupported', 'timeout', 'unavailable', 'enhanced_metrics_unavailable', 'component_unavailable',
    'unknown_operation', 'control_role_rejected', 'unsupported_schema', 'malformed_response', 'request_timeout', 'connection_unavailable',
    'worker_replaced', 'host_replaced', 'stopping', 'not_requested', 'LOCAL_COLLECTION_UNAVAILABLE',
    'thread_cpu_usage_unavailable', 'process_cpu_usage_unavailable', 'cpu_usage_read_failed', 'invalid_counter_sample',
    'invalid_monotonic_clock', 'first_sample', 'monotonic_clock_reset', 'non_positive_window', 'counter_reset',
    'event_loop_utilization_unavailable', 'event_loop_utilization_read_failed', 'monitor_event_loop_delay_unavailable',
    'event_loop_delay_initialization_failed', 'diagnostics_disposed', 'histogram_sample_count_unavailable', 'no_observations',
    'invalid_histogram_sample', 'event_loop_delay_read_or_reset_failed', 'gc_observer_unavailable', 'process_metrics_not_requested',
    'process_resource_usage_unavailable', 'process_resource_usage_read_failed', 'not_supported_on_windows',
    'unavailable_or_invalid', 'resource_usage_fields_unavailable', 'diagnostic_error']);
const diagnosticNumber = value => Number.isFinite(value) && value >= 0 ? Math.min(value, Number.MAX_SAFE_INTEGER) : null;
const safeReason = value => DIAGNOSTIC_REASONS.has(value) ? value : (value == null ? null : 'unavailable');
const numbers = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value || {}, key)).map(key => [key, diagnosticNumber(value[key])]));
const safeInstanceId = value => typeof value === 'string' && /^(?:main|worker|host|gateway):\d{1,12}:\d{1,12}:\d{1,16}$/.test(value) ? value : null;
const safeUuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value : null;
function sanitizeDiagnosticIdentity(value) {
    if (!value || typeof value !== 'object') return null;
    const string = (key, expression) => typeof value[key] === 'string' && expression.test(value[key]) ? value[key] : null;
    const status = value.sourceFingerprintStatus;
    return {
        appVersion: string('appVersion', /^\d{1,4}(?:\.\d{1,4}){1,3}(?:-[a-z\d.-]{1,32})?$/i),
        nodeVersion: string('nodeVersion', /^v?\d{1,3}(?:\.\d{1,10}){1,3}$/),
        v8Version: string('v8Version', /^\d{1,3}(?:\.\d{1,10}){1,3}(?:-node\.\d{1,10})?$/),
        platform: ['win32', 'linux', 'darwin', 'freebsd', 'openbsd', 'aix', 'sunos', 'android'].includes(value.platform) ? value.platform : null,
        arch: ['x64', 'arm64', 'arm', 'ia32', 'ppc64', 's390x', 'riscv64', 'loong64'].includes(value.arch) ? value.arch : null,
        buildCommit: string('buildCommit', /^[a-f\d]{7,64}$/i),
        buildCommitReason: ['no_valid_build_commit', 'build_commit_not_provided'].includes(value.buildCommitReason) ? value.buildCommitReason : null,
        buildSource: ['source-fingerprint', 'environment:FARM_BUILD_COMMIT', 'environment:GIT_COMMIT', 'environment:SOURCE_COMMIT'].includes(value.buildSource) ? value.buildSource : null,
        sourceFingerprint: string('sourceFingerprint', /^[a-f\d]{64}$/i), sourceFingerprintAlgorithm: value.sourceFingerprintAlgorithm === 'sha256' ? 'sha256' : null,
        sourceFingerprintStatus: status && typeof status === 'object' ? { complete: status.complete === true,
            ...numbers(status, ['filesHashed', 'totalFiles', 'missingFiles', 'bytesHashed', 'maxSourceBytes', 'maxTotalSourceBytes']),
            reason: ['some_source_files_unavailable_or_oversized', 'source_files_unavailable'].includes(status.reason) ? status.reason : null } : null,
    };
}
function sanitizeThreadMetrics(value) {
    const result = { instanceId: safeInstanceId(value.instanceId), diagnosticIdentity: sanitizeDiagnosticIdentity(value.diagnosticIdentity) };
    if (value.samplingWindow) result.samplingWindow = numbers(value.samplingWindow, ['sampledAt', 'previousSampleAt', 'monotonicStartMs', 'monotonicEndMs', 'windowMs']);
    for (const key of ['threadCpu', 'processCpu', 'eventLoop', 'eventLoopDelay', 'resourceUsage']) {
        const row = value[key];
        if (!row || typeof row !== 'object') continue;
        const copy = { supported: row.supported === true, reason: safeReason(row.reason),
            ...numbers(row, ['userMicros', 'systemMicros', 'windowMs', 'percentSingleCore', 'percentAllCores', 'resolutionMs', 'samples',
                'observedSince', 'sampledAt', 'p50Ms', 'p95Ms', 'p99Ms', 'maxMs', 'meanMs', 'userCpuMicros', 'systemCpuMicros',
                'minorPageFaults', 'majorPageFaults', 'fsRead', 'fsWrite', 'voluntaryContextSwitches', 'involuntaryContextSwitches']) };
        if (Object.hasOwn(row, 'warmupReason')) copy.warmupReason = safeReason(row.warmupReason);
        if (row.percentBasis === 'one_core_100_percent') copy.percentBasis = row.percentBasis;
        for (const nested of ['delta', 'utilization']) if (Object.hasOwn(row, nested)) copy[nested] = row[nested] == null ? null
            : numbers(row[nested], ['userMicros', 'systemMicros', 'activeMs', 'idleMs', 'utilization']);
        const fields = ['userCpuMicros', 'systemCpuMicros', 'minorPageFaults', 'majorPageFaults', 'fsRead', 'fsWrite', 'voluntaryContextSwitches', 'involuntaryContextSwitches'];
        if (Array.isArray(row.missingFields)) copy.missingFields = fields.filter(field => row.missingFields.includes(field));
        if (row.fieldReasons) copy.fieldReasons = Object.fromEntries(fields.filter(field => Object.hasOwn(row.fieldReasons, field)).map(field => [field, safeReason(row.fieldReasons[field])]));
        result[key] = copy;
    }
    if (value.capabilities) result.capabilities = Object.fromEntries(['threadCpu', 'eventLoop', 'eventLoopDelay', 'naturalGc', 'processCpu', 'resourceUsage']
        .filter(key => value.capabilities[key]).map(key => [key, { supported: value.capabilities[key].supported === true, reason: safeReason(value.capabilities[key].reason) }]));
    return result;
}

// Network diagnostics contain only this closed vocabulary. Numeric arrays and
// container cardinalities are bounded; arbitrary error text and payloads are dropped.
const NETWORK_KEYS = new Set(('pending pendingStartedAt requestTrace requestTraceRecent wasmMemoryBytes requestGate aceGate heartbeatGate gates request ace heartbeat '
    + 'active queued available oldestWaitMs byClass foreground background control capacity limit concurrency connectionGeneration connected '
    + 'health healthy state reason heartbeatMisses inboundAgeMs heartbeatAgeMs oldestPendingAgeMs oldestPending '
    + 'rpc schemaVersion scope capturedAt windowMs windowBucketMs histogram unit upperBoundsInclusive phases total sceneQueue gateWait encode wasm response ipc '
    + 'lifetime recent5m methods recent started completed ok failed timeouts cancelled requestBytes encodedBytes responseBytes failuresByPhase timeoutsByPhase '
    + 'queue send connection other latency count sumMs maxMs priority phase status code seq ageMs elapsedMs service method '
    + 'inFlight tracked oldest oldestPartial limits reported truncated overflow reportedMethods windowBuckets diagnosticErrors lateCompletions '
    + 'event atMs matched responseError sent supported maxActive maxQueued byPriority activeByPriority pacing baseMs jitterMs waitingCritical '
    + 'critical farm friend nonForegroundActiveCap starvationMs backgroundIdleOnly').split(' '));
const NETWORK_ENUMS = new Set(('transport gateway hosted_client ms supported unsupported critical foreground farm friend background other '
    + 'total sceneQueue gateWait encode wasm response ipc queue send connection ok error timeout cancelled sent '
    + 'healthy degraded stalled disconnected unavailable diagnostic_error').split(' '));
function sanitizeNetworkDiagnostics(value) {
    const { safeLabels } = require('../runtime/rpc-diagnostics');
    let budget = 24000;
    function copy(row, depth = 0, key = '') {
        if (--budget < 0 || depth > 12) return null;
        if (row == null) return null;
        if (typeof row === 'number') return key === 'code' && Number.isSafeInteger(row) ? row : diagnosticNumber(row);
        if (typeof row === 'boolean') return row;
        if (typeof row === 'string') return NETWORK_ENUMS.has(row) ? row : null;
        if (Array.isArray(row)) return row.slice(0, ['active', 'requestTrace', 'requestTraceRecent'].includes(key) ? 64 : 32).map(item => copy(item, depth + 1, key));
        if (typeof row !== 'object') return null;
        const result = {};
        if (Object.hasOwn(row, 'service') || Object.hasOwn(row, 'method')) Object.assign(result, safeLabels(row.service, row.method));
        for (const name of Object.keys(row).slice(0, 128)) {
            if (NETWORK_KEYS.has(name) && name !== 'service' && name !== 'method') result[name] = copy(row[name], depth + 1, name);
        }
        return result;
    }
    return value && typeof value === 'object' ? copy(value) : null;
}
function sanitizeMemorySnapshot(value, includeRss = false) {
    if (!value || typeof value !== 'object') return null;
    const result = { ...numbers(value, ['heapUsed', 'heapTotal', 'external', 'arrayBuffers', 'pid', 'threadId', 'processUptimeSeconds',
        'threadUptimeSeconds', 'processStartedAt', 'diagnosticsStartedAt']), ...sanitizeThreadMetrics(value) };
    if (includeRss) Object.assign(result, numbers(value, ['rss']));
    else { delete result.processCpu; delete result.resourceUsage; }
    for (const key of ['nodeVersion', 'v8Version']) if (typeof value[key] === 'string' && /^v?\d{1,3}(?:\.\d{1,10}){1,3}(?:-node\.\d{1,10})?$/.test(value[key])) result[key] = value[key];
    if (value.v8HeapStatistics) result.v8HeapStatistics = numbers(value.v8HeapStatistics, ['total_heap_size', 'total_heap_size_executable',
        'total_physical_size', 'total_available_size', 'used_heap_size', 'heap_size_limit', 'malloced_memory', 'peak_malloced_memory',
        'does_zap_garbage', 'number_of_native_contexts', 'number_of_detached_contexts']);
    const spaces = ['read_only_space', 'new_space', 'old_space', 'code_space', 'map_space', 'large_object_space', 'code_large_object_space',
        'new_large_object_space', 'shared_space', 'shared_large_object_space', 'trusted_space', 'trusted_large_object_space', 'shared_trusted_space', 'shared_trusted_large_object_space'];
    if (Array.isArray(value.v8HeapSpaces)) result.v8HeapSpaces = value.v8HeapSpaces.slice(0, 32).filter(row => spaces.includes(row?.name))
        .map(row => ({ name: row.name, ...numbers(row, ['space_size', 'space_used_size', 'space_available_size', 'physical_space_size']) }));
    if (value.gc) {
        const summary = row => ({ ...numbers(row, ['count', 'durationMs']), byKind: Object.fromEntries(['minor', 'major', 'incremental', 'weakcb', 'unknown']
            .filter(key => row?.byKind?.[key]).map(key => [key, numbers(row.byKind[key], ['count', 'durationMs'])])) });
        const gc = value.gc;
        result.gc = { available: gc.available === true, ...numbers(gc, ['observingSince', 'windowMs', 'bucketMs', 'bucketCount']),
            cumulative: summary(gc.cumulative), recent: summary(gc.recent),
            lastMajorGc: gc.lastMajorGc ? numbers(gc.lastMajorGc, ['sampledAt', 'startTimeMs', 'durationMs', 'observerDelayMs', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers']) : null };
    }
    if (value.activeResources) {
        const known = ['Timeout', 'Immediate', 'MessagePort', 'TCPServerWrap', 'TCPSocketWrap', 'TCPConnectWrap', 'PipeWrap', 'PipeServerWrap',
            'PipeConnectWrap', 'UDPWrap', 'TTYWrap', 'ProcessWrap', 'SignalWrap', 'FSEventWrap', 'FSReqCallback', 'FSReqPromise', 'FileHandle',
            'FileHandleCloseReq', 'GetAddrInfoReqWrap', 'GetNameInfoReqWrap', 'ShutdownWrap', 'WriteWrap', 'TLSWrap', 'JSStream', 'StatWatcher', 'Zlib', 'Worker', 'CryptoJob', 'QueryWrap'];
        const byType = numbers(value.activeResources.byType, known);
        result.activeResources = { available: value.activeResources.available === true, byType,
            otherCount: diagnosticNumber(value.activeResources.otherCount), maxTypes: 64 };
    }
    if (value.listeners) result.listeners = numbers(value.listeners, ['warning', 'unhandledRejection', 'uncaughtException', 'uncaughtExceptionMonitor', 'beforeExit', 'exit']);
    return result;
}
function sanitizeHostResult(value) {
    const timings = ['sampledAt', 'sampleStartedAt', 'sampleCompletedAt', 'durationMs'];
    const components = rows => (Array.isArray(rows) ? rows : []).slice(0, 12).filter(row => ['main', 'memory', 'network', 'identity', 'scene'].includes(row?.component))
        .map(row => ({ component: row.component, code: row.code === 'ENHANCED_METRICS_UNAVAILABLE' ? row.code : 'LOCAL_COLLECTION_UNAVAILABLE' }));
    return { schemaVersion: value.schemaVersion, partial: value.partial === true, ...numbers(value, timings), role: 'host',
        reason: safeReason(value.reason), reasonDetail: safeReason(value.reasonDetail), hostInstanceId: safeUuid(value.hostInstanceId),
        diagnosticIdentity: sanitizeDiagnosticIdentity(value.diagnosticIdentity), main: sanitizeMemorySnapshot(value.main, true),
        counts: value.counts ? numbers(value.counts, ['sessions', 'peers', 'pending', 'jobs']) : null,
        componentErrors: components(value.componentErrors),
        sampling: value.sampling ? numbers(value.sampling, ['concurrency', 'timeoutMs', 'expectedWorkers', 'completedWorkers', 'partialWorkers']) : null,
        sessions: value.sessions.slice(0, 4096).filter(row => row && typeof row === 'object').map(row => ({ ...numbers(row, [...timings, 'threadId', 'pending', 'jobs', 'inFlight', 'requestLatencyMs']),
            sessionId: safeUuid(row.sessionId), accountId: typeof row.accountId === 'string' ? row.accountId.slice(0, 128) : null,
            role: 'gateway', generation: safeUuid(row.generation || row.sessionId), schemaVersion: [1, 2, 3].includes(row.schemaVersion) ? row.schemaVersion : null,
            diagnosticIdentity: sanitizeDiagnosticIdentity(row.diagnosticIdentity || row.memory?.diagnosticIdentity),
            collection: row.collection ? numbers(row.collection, ['sampleStartedAt', 'sampleCompletedAt', 'durationMs']) : null,
            partial: row.partial === true || !row.memory || !row.network, reason: safeReason(row.reason), reasonDetail: safeReason(row.reasonDetail),
            requiredUpgrade: typeof row.requiredUpgrade === 'boolean' ? row.requiredUpgrade : null,
            restartScope: row.restartScope === 'gateway-worker' ? row.restartScope : null,
            errorCode: ['DIAGNOSTIC_TIMEOUT', 'DIAGNOSTIC_UNSUPPORTED', 'DIAGNOSTIC_UNAVAILABLE', 'DIAGNOSTIC_WORKER_REPLACED', 'DIAGNOSTIC_ROLE_REJECTED'].includes(row.errorCode) ? row.errorCode : null,
            compatibility: diagnosticCompatibility(row.compatibility?.observedSchemaVersion ?? row.schemaVersion, row.compatibility?.observedCapabilities || []),
            componentErrors: components(row.componentErrors), memory: sanitizeMemorySnapshot(row.memory), network: sanitizeNetworkDiagnostics(row.network) })) };
}
function diagnosticCompatibility(schemaVersion, observedCapabilities = []) {
    const observed = DIAGNOSTIC_CAPABILITIES.filter(key => observedCapabilities.includes(key));
    return { observedSchemaVersion: Number.isInteger(schemaVersion) && schemaVersion >= 1 && schemaVersion <= 1000 ? schemaVersion : null,
        acceptedSchemaVersions: [...ACCEPTED_DIAGNOSTIC_SCHEMAS], expectedCapabilities: [...DIAGNOSTIC_CAPABILITIES],
        observedCapabilities: observed, missingCapabilities: DIAGNOSTIC_CAPABILITIES.filter(key => !observed.includes(key)) };
}
function diagnosticError(error) {
    const code = error && error.code;
    const message = String((error && error.message) || '');
    if (['MEMORY_TIMEOUT', 'SESSION_TIMEOUT', 'WORKER_API_TIMEOUT', 'ETIMEDOUT'].includes(code) || /超时|time[ -]?out|timed[ -]?out/i.test(message)) return { reason: 'timeout', reasonDetail: 'request_timeout', errorCode: 'DIAGNOSTIC_TIMEOUT' };
    if (code === 'SESSION_UNKNOWN_OPERATION' || /未知.*操作|unknown.*(?:op|method)|unsupported/i.test(message)) return { reason: 'unsupported', reasonDetail: 'unknown_operation', errorCode: 'DIAGNOSTIC_UNSUPPORTED' };
    if (code === 'SESSION_ROLE_FORBIDDEN' || /此操作需要后端连接/.test(message)) return { reason: 'unsupported', reasonDetail: 'control_role_rejected', errorCode: 'DIAGNOSTIC_ROLE_REJECTED' };
    return { reason: 'unavailable', reasonDetail: 'connection_unavailable', errorCode: 'DIAGNOSTIC_UNAVAILABLE' };
}

async function getHostedMemoryDiagnostics(options = {}) {
    const requested = Number(options && options.timeoutMs);
    const timeoutMs = Number.isFinite(requested) ? Math.min(5000, Math.max(100, requested)) : 1500;
    const sampleStartedAt = Date.now();
    const deadline = sampleStartedAt + timeoutMs;
    let client;
    let handshake;
    const finish = result => ({ ...result, request: { sampleStartedAt, sampleCompletedAt: Date.now(), durationMs: Math.max(0, Date.now() - sampleStartedAt), timeoutMs } });
    const failure = (details, schemaVersion = null) => finish({ schemaVersion: 3, partial: true, ...details,
        requiredUpgrade: details.reason === 'unsupported' && ['unknown_operation', 'control_role_rejected'].includes(details.reasonDetail) ? true : null,
        restartScope: details.reason === 'unsupported' ? 'session-host' : null,
        compatibility: diagnosticCompatibility(schemaVersion), diagnosticIdentity: sanitizeDiagnosticIdentity(handshake && handshake.diagnosticIdentity),
        hostInstanceId: safeUuid(handshake && handshake.hostInstanceId), main: null, counts: null, sessions: [] });
    try {
        client = await SessionClient.open('control', timeoutMs);
        handshake = client.helloResult;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw Object.assign(new Error('diagnostic timeout'), { code: 'MEMORY_TIMEOUT' });
        const result = await client.call('memoryDiagnostics', {}, remaining);
        if (!result || !ACCEPTED_DIAGNOSTIC_SCHEMAS.includes(result.schemaVersion)) {
            return failure({ reason: 'unsupported', reasonDetail: result && Number.isInteger(result.schemaVersion) ? 'unsupported_schema' : 'malformed_response', errorCode: 'DIAGNOSTIC_UNSUPPORTED' }, result && result.schemaVersion);
        }
        if (!Array.isArray(result.sessions)) return failure({ reason: 'unsupported', reasonDetail: 'malformed_response', errorCode: 'DIAGNOSTIC_INVALID_RESPONSE' }, result.schemaVersion);
        const before = safeUuid(handshake && handshake.hostInstanceId);
        const after = safeUuid(result.hostInstanceId);
        if (before && after && before !== after) return failure({ reason: 'unavailable', reasonDetail: 'host_replaced', errorCode: 'DIAGNOSTIC_HOST_REPLACED' }, result.schemaVersion);
        const observed = result.main && typeof result.main === 'object' ? ['memory'] : [];
        if (result.main && result.main.v8HeapStatistics && result.main.gc) observed.push('enhancedMemory');
        for (const name of ['threadCpu', 'eventLoop', 'eventLoopDelay']) if (result.main && result.main[name]) observed.push(name);
        if (sanitizeDiagnosticIdentity(result.diagnosticIdentity || result.main?.diagnosticIdentity)) observed.push('identity');
        if (result.sessions.length === 0 || result.sessions.some(row => row && row.network)) observed.push('network');
        const compatibility = diagnosticCompatibility(result.schemaVersion, observed);
        const partial = result.partial === true || !result.main || result.sessions.length > 4096
            || result.sessions.some(row => !row || typeof row !== 'object' || row.partial === true || !row.memory || !row.network)
            || compatibility.missingCapabilities.length > 0;
        return finish({ ...sanitizeHostResult(result), partial, compatibility, requiredUpgrade: compatibility.missingCapabilities.length ? (result.schemaVersion < 3 ? true : null) : false,
            restartScope: compatibility.missingCapabilities.length ? 'session-host' : null,
            ...(partial && !result.reason ? { reason: 'enhanced_metrics_unavailable', reasonDetail: 'component_unavailable' } : {}),
            diagnosticIdentity: sanitizeDiagnosticIdentity(result.diagnosticIdentity || result.main && result.main.diagnosticIdentity),
            hostInstanceId: after || before, errorCode: null });
    } catch (error) {
        // Never copy arbitrary host error text; older hosts may include request data.
        return failure(diagnosticError(error));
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
    sanitizeThreadMetrics,
    sanitizeDiagnosticIdentity,
    sanitizeNetworkDiagnostics,
    diagnosticCompatibility,
    diagnosticError,
};
