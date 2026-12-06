const { ranchSession } = require('../services/ranch-session');
const { RANCH_NOTIFY_TYPES } = require('../services/ranch-automation-events');
const sceneLogger = require('../services/logger').createModuleLogger('scene');
const { Buffer } = require('node:buffer');
const EventEmitter = require('node:events');
/**
 * WebSocket 网络层 - 连接/消息编解码/登录/心跳
 */

const process = require('node:process');
const WebSocket = require('ws');
const { CONFIG, resolveClientVersion } = require('../config/config');
const { AceService } = require('../services/ace-service');
const { createScheduler } = require('../services/scheduler');
const { updateStatusFromLogin, updateStatusGold, updateStatusLevel } = require('../services/status');
const { recordOperation, recordTongQiGift, getTongQiGiftCount } = require('../services/stats');
const { types } = require('./proto');
const { toLong, toNum, syncServerTime, getServerTimeSec, log, logWarn } = require('./utils');
const { observeBalance, observeItemBalance } = require('./balance-observation');
const { affectsLandForecast, beginLandForecastMutation, invalidateLandForecast } = require('../services/level-forecast');

// 会话宿主模式：本进程不直接持有 WebSocket，由独立 session-host 进程持有。
// 设置 FARM_SESSION_SOCKET 并通过 configureHostedSession() 注入后，connect/sendMsg
// 等全部经本地 IPC 转给宿主，后端更新/重启时游戏连接保持在线。
let hosted = null;
let sessionHeartbeatReplies = 0;
const cryptoWasm = require('./crypto-wasm');
const { createGatewayToken } = require('./gateway-token');
const { NETWORK_TIMEOUT_MS, NETWORK_CHECK_INTERVAL_MS, shouldTerminateGateway, evaluateGatewayHealth, isIdleForBackground, getOldestPendingAgeMs } = require('./gateway-health');
const { createRequestGate, getRequestPriority, getRequestGateFailure } = require('./request-priority');
const { TsdkRuntime } = require('./tsdk-runtime');
const { createRpcDiagnostics, sanitizeTrace, safeLabels, numericCode, byteLength } = require('../runtime/rpc-diagnostics');
const rpcDiagnostics = createRpcDiagnostics({ scope: process.env.FARM_NETWORK_ROLE === 'gateway' ? 'gateway' : 'transport', clock: () => Date.now() });
const rpcDiagnosticKey = Symbol('rpcDiagnostic');
const responseDiagnosticInfo = new WeakMap();
function finishRpcDiagnostic(diagnostic, error, body) {
    try {
        const info = error && responseDiagnosticInfo.get(error);
        const result = { status: error ? 'error' : 'ok', code: error ? info?.code ?? numericCode(error) : 0,
            responseBytes: info?.responseBytes ?? byteLength(body) };
        const failure = error && getRequestGateFailure?.(error);
        if (failure) { result.phase = 'queue'; if (failure === 'queue_timeout') result.status = 'timeout'; }
        if (error?.code === 'REQUEST_TIMEOUT') { result.status = 'timeout'; result.phase = 'response'; }
        if (error?.code === 'ENCODE_TIMEOUT') { result.status = 'timeout'; result.phase = 'encode'; }
        if (error?.code === 'CONNECTION_CLOSED') result.status = 'cancelled';
        rpcDiagnostics.finish(diagnostic, result);
    } catch { /* Diagnostic metadata must not change promise/callback outcomes. */ }
}

const CLIENT_VERSION_RE = /^\d+(?:\.\d+){2,4}_\d{8}$/;

function extractServerClientVersion(versionInfo) {
    const source = versionInfo && typeof versionInfo === 'object' ? versionInfo : {};
    const candidates = [source.version_force, source.version_recommend];
    for (const candidate of candidates) {
        const value = String(candidate || '').trim();
        if (CLIENT_VERSION_RE.test(value)) return value;
    }
    return '';
}

function applyServerVersionInfo(versionInfo) {
    const serverVersion = extractServerClientVersion(versionInfo);
    if (!serverVersion) return false;
    const clientVersion = resolveClientVersion(serverVersion, CONFIG.clientVersion);
    if (clientVersion === CONFIG.clientVersion) return false;
    const previous = CONFIG.clientVersion;
    CONFIG.clientVersion = clientVersion;
    log('系统', `服务端版本信息已自动更新客户端版本: ${previous} -> ${clientVersion}`);
    networkEvents.emit('client_version_update', { clientVersion, previous });
    return true;
}

// 延迟加载 store 模块避免循环依赖
let storeModule = null;
function getStoreModule() {
    if (!storeModule) {
        storeModule = require('../models/store');
    }
    return storeModule;
}

// ============ 事件发射器 (用于推送通知) ============
const networkEvents = new EventEmitter();
// Forecast observers clear only derived display data; they do not schedule any work.
networkEvents.on('landsChanged', invalidateLandForecast);
networkEvents.on('disconnect', invalidateLandForecast);
networkEvents.on('kickout', invalidateLandForecast);

// ============ 内部状态 ============
let ws = null;
let clientSeq = 1;
let serverSeq = 0;
const pendingCallbacks = new Map();
const pendingStartedAt = new Map();
// 拟真节流：业务同时在途请求并发上限 1（拟真真机小程序的网络通信模型），
// 出队 250ms 基线间隔 + 0~150ms 随机抖动（见 request-priority.js）。
// 收菜/做奶茶/好友/任务等多任务并发触发时，底层平滑排队按人类手速发包，
// 避免瞬间打出上百个包被腾讯网关风控静默拉黑——黑名单不回包的典型表现
// 就是「请求超时 → 心跳无响应 → 心跳超时掉线」循环（2026-10-19 实测）。
function createNetworkRequestGate() { return createRequestGate({
    maxActive: 1,
    maxQueued: 100,
    // 分班次容量：心跳/前台优先，后台只在空闲时发（见 request-priority.js）
    starvationMs: 4000,
    nonForegroundActiveCap: 1,
    backgroundIdleOnly: true,
}); }
let requestGate = createNetworkRequestGate();
// Keep target pacing/class policies, but reserve separate connection-global lanes.
function createControlGate(maxQueued) { return createRequestGate({ maxActive: 1, maxQueued }); }
let aceGate = createControlGate(10);
let heartbeatGate = createControlGate(1);
const isControlRequest = (service, method) => service === 'gamepb.acepb.AceService'
    || (service === 'gamepb.userpb.UserService' && method === 'Heartbeat');
// Metadata only: no protobuf bodies, login codes or security tokens.
const requestTrace = [];
function traceRequest(event, seq, service, method, extra = {}) {
    try {
        const entry = sanitizeTrace(event, seq, service, method, connectionGeneration, extra, Date.now());
        if (entry) requestTrace.push(entry);
        if (requestTrace.length > 64) requestTrace.shift();
    } catch { /* Observability must never interrupt sending or receiving. */ }
}
let connectionGeneration = 0;
let connectionAbort = new AbortController();
require('node:events').setMaxListeners(0, connectionAbort.signal);
function connectionError(message) { return Object.assign(new Error(message), { code: 'CONNECTION_CLOSED' }); }

// The target gate has no signal API. Cancel callers immediately, and release any
// old-generation slot when its original pacing timer eventually resolves.
function acquireConnectionSlot(gate, priority, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(connectionError('请求已中断: 连接已结束'));
        const abort = () => reject(connectionError('请求已中断: 连接已结束'));
        signal.addEventListener('abort', abort, { once: true });
        gate.acquire(priority).then(release => {
            signal.removeEventListener('abort', abort);
            if (signal.aborted) { release(); return; }
            resolve(release);
        }, error => { signal.removeEventListener('abort', abort); reject(error); });
    });
}
let wsErrorState = { code: 0, at: 0, message: '' };
const networkScheduler = createScheduler('network');
let tsdkRuntime = null;
let aceService = null;
let initialGamePackInfo = '';

const DEFAULT_DEVICE_FINGERPRINT = Object.freeze({
    os: 'iOS',
    sysSoftware: 'iOS 26.2.1',
    deviceBrand: 'Apple',
    deviceModel: 'iPhone18,3',
    deviceId: 'iPhone X<iPhone18,3>',
    memory: '7672',
});

function resolveDeviceFingerprint(deviceProtocol) {
    const custom = deviceProtocol && deviceProtocol.enabled ? deviceProtocol : null;
    if (!custom) return { ...DEFAULT_DEVICE_FINGERPRINT, userAgent: '' };

    const userAgent = String(custom.userAgent || '').trim();
    const isAndroid = /android/i.test(userAgent);
    const isApple = /iphone|ipad|ios/i.test(userAgent)
        || /apple/i.test(String(custom.deviceBrand || ''));
    if (isAndroid && isApple) {
        throw new Error('设备协议矛盾：Android UA 不能与 Apple/iOS 设备信息混用');
    }

    const deviceBrand = String(custom.deviceBrand || '').trim();
    const deviceModel = String(custom.deviceModel || '').trim();
    const deviceId = String(custom.deviceId || custom.deviceMac || custom.imei || '').trim();
    if (!deviceBrand || !deviceModel || !deviceId) {
        throw new Error('设备协议不完整：启用自定义设备时必须设置品牌、型号和稳定设备ID');
    }

    const osName = isAndroid ? 'Android' : 'iOS';
    return {
        os: osName,
        sysSoftware: osName,
        deviceBrand,
        deviceModel,
        deviceId,
        memory: DEFAULT_DEVICE_FINGERPRINT.memory,
        userAgent,
    };
}

function logAce(level, message) {
    if (level === 'warn' || level === 'error') logWarn('ACE', message);
    else log('ACE', message);
}

function buildTsdkDeviceInfo(deviceProtocol) {
    const custom = deviceProtocol && deviceProtocol.enabled ? deviceProtocol : null;
    if (!custom) {
        // Keep the long-standing TSDK defaults. Supplying the synthetic login
        // fingerprint here changes the ACE identity used for every encrypted
        // request, even though the protobuf login itself succeeds.
        return { platform: CONFIG.os };
    }

    const device = resolveDeviceFingerprint(custom);
    return {
        deviceModel: device.deviceModel,
        deviceBrand: device.deviceBrand,
        deviceId: device.deviceId,
        deviceMac: String(custom.deviceMac || '').trim(),
        imei: String(custom.imei || '').trim(),
        platform: device.os,
        system: device.sysSoftware,
    };
}

function createTsdkRuntime(deviceProtocol) {
    return new TsdkRuntime({
        accountId: process.env.FARM_ACCOUNT_ID,
        platform: CONFIG.platform,
        gameId: CONFIG.tsdkGameId,
        appKey: CONFIG.tsdkAppKey,
        deviceInfo: buildTsdkDeviceInfo(deviceProtocol),
        logger: logAce,
    });
}

async function startSecurityRuntime(deviceProtocol) {
    stopSecurityRuntime('重新初始化');
    if (!CONFIG.tsdkAceEnabled) {
        throw new Error('TSDK/ACE 已通过 FARM_TSDK_ACE_ENABLED=false 关闭，网关请求不会使用伪造 Token');
    }
    tsdkRuntime = createTsdkRuntime(deviceProtocol);
    initialGamePackInfo = '';
    cryptoWasm.setRuntime(tsdkRuntime);
    await tsdkRuntime.init();
}

function startAceService() {
    if (!tsdkRuntime || !tsdkRuntime.ready) throw new Error('TSDK 尚未就绪');
    if (aceService) aceService.stop('重新启动');
    aceService = new AceService({
        runtime: tsdkRuntime,
        sendRequest: sendMsgAsync,
        isConnected,
        types,
        logger: logAce,
    });
    aceService.start();
}

function stopSecurityRuntime(reason = '停止') {
    if (aceService) {
        aceService.stop(reason);
        aceService = null;
    }
    if (tsdkRuntime) {
        tsdkRuntime.destroy();
        tsdkRuntime = null;
    }
    initialGamePackInfo = '';
    cryptoWasm.setRuntime(null);
}

function rejectAllPendingRequests(reason = '请求被中断') {
    const entries = Array.from(pendingCallbacks.entries());
    pendingCallbacks.clear();
    pendingStartedAt.clear();
    for (const [, callback] of entries) {
        try {
            callback(connectionError(reason));
        } catch {
            // ignore callback failure
        }
    }
    return entries.length;
}

// ============ 用户状态 (登录后设置) ============
const userState = {
    gid: 0,
    name: '',
    level: 0,
    gold: 0,
    exp: 0,
    coupon: 0, // 点券(ID:1002)
    diamond: 0, // 钻石(ID:1004)
    goldBean: 0, // 金豆豆(ID:1005)
    balanceObservedAt: {},
    openId: '',
    avatar: '',
    loginMode: 'legacy',
    unlockedSceneIds: [1],
};

function getUserState() { return userState; }
function getWsErrorState() { return { ...wsErrorState }; }
function setWsErrorState(code, message) {
    wsErrorState = { code: Number(code) || 0, at: Date.now(), message: message || '' };
}
function clearWsErrorState() {
    wsErrorState = { code: 0, at: 0, message: '' };
}

function logLoginSummary(loginTimeMs) {
    const lines = [
        `GID: ${userState.gid}`,
        `昵称: ${userState.name}`,
        `等级: ${userState.level}`,
        `金币: ${userState.gold}`,
    ];
    if (loginTimeMs) {
        lines.push(`时间: ${new Date(loginTimeMs).toLocaleString()}`);
    }
    log('系统', `登录摘要\n${lines.join('\n')}`);
}

function hasOwn(obj, key) {
    return !!obj && Object.hasOwn(obj, key);
}

// ============ 消息编解码 ============
// async function encodeMsg(serviceName, methodName, bodyBytes) {
async function encodeMsg(serviceName, methodName, bodyBytes, clientSeqValue, generation, diagnostic) {
    let finalBody = bodyBytes || Buffer.alloc(0);
    if (finalBody.length > 0) {
        rpcDiagnostics.startPhase(diagnostic, 'wasm');
        try { finalBody = await cryptoWasm.encryptBuffer(finalBody); }
        finally { rpcDiagnostics.endPhase(diagnostic, 'wasm'); }
    }
    if (generation !== connectionGeneration) throw connectionError('请求已中断: 编码期间连接已改变');
    const gatewayToken = initialGamePackInfo || createGatewayToken();
    initialGamePackInfo = '';
    const msg = types.GateMessage.create({
        meta: {
            service_name: serviceName,
            method_name: methodName,
            message_type: 1,
            // client_seq: toLong(clientSeq),
            client_seq: toLong(clientSeqValue),
            server_seq: toLong(serverSeq),
        },
        body: finalBody,
        auth_token: gatewayToken,
    });
    // clientSeq++;
    return types.GateMessage.encode(msg).finish();
}

async function sendMsg(serviceName, methodName, bodyBytes, callback, options = {}) {
    const ownsDiagnostic = !Object.hasOwn(options, rpcDiagnosticKey);
    const diagnostic = options[rpcDiagnosticKey] || rpcDiagnostics.start({ service: serviceName, method: methodName,
        priority: getRequestPriority(options.priority), connectionGeneration, requestBytes: byteLength(bodyBytes) });
    const complete = (error, body, meta) => {
        rpcDiagnostics.endPhase(diagnostic, 'response');
        if (ownsDiagnostic) finishRpcDiagnostic(diagnostic, error, body);
        if (callback) callback(error, body, meta);
    };
    try {
        const isLogin = serviceName === 'gamepb.userpb.UserService' && ['Login', 'PlayerLogin'].includes(methodName);
        if (!isLogin && !isControlRequest(serviceName, methodName)) ranchSession.assertAllowed();
        const socket = ws;
        const generation = connectionGeneration;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            log('系统', '[WS] 连接未打开');
            if (ownsDiagnostic) rpcDiagnostics.finish(diagnostic, { status: 'error', phase: 'connection' });
            return false;
        }
        const seq = clientSeq;
        clientSeq += 1;
        rpcDiagnostics.annotate(diagnostic, { seq, connectionGeneration: generation });
        rpcDiagnostics.startPhase(diagnostic, 'encode');
        const encoded = await encodeMsg(serviceName, methodName, bodyBytes, seq, generation, diagnostic);
        rpcDiagnostics.endPhase(diagnostic, 'encode');
        rpcDiagnostics.annotate(diagnostic, { encodedBytes: byteLength(encoded), phase: 'send' });
        if (!isLogin && !isControlRequest(serviceName, methodName)) ranchSession.assertAllowed();
        if (options.isCancelled?.() || generation !== connectionGeneration || socket !== ws || socket?.readyState !== WebSocket.OPEN) {
            throw connectionError('请求已中断: 编码期间连接已改变');
        }
        if (callback) {
            pendingCallbacks.set(seq, complete);
            pendingStartedAt.set(seq, Date.now());
        }
        try {
            rpcDiagnostics.startPhase(diagnostic, 'response');
            socket.send(encoded);
            traceRequest('sent', seq, serviceName, methodName, { pending: pendingCallbacks.size });
            options.onSent?.();
        } catch (err) {
            rpcDiagnostics.annotate(diagnostic, { phase: 'send' });
            if (callback) {
                pendingCallbacks.delete(seq);
                pendingStartedAt.delete(seq);
                complete(err);
            } else if (ownsDiagnostic) rpcDiagnostics.finish(diagnostic, { status: 'error', phase: 'send', code: numericCode(err) });
            return false;
        }
        if (!callback && ownsDiagnostic) rpcDiagnostics.finish(diagnostic, { status: 'ok', phase: 'send' });
        return true;
    } catch (error) {
        if (ownsDiagnostic) rpcDiagnostics.finish(diagnostic, { status: error?.code === 'CONNECTION_CLOSED' ? 'cancelled' : 'error', phase: 'encode', code: numericCode(error) });
        throw error;
    }
}

// Successful official HAR (2026-11-17): seq5 sends 0801, receives field10
// then AllLands; seq43 sends 0802, receives field11 then Homestead/Animal RPCs.
// Global scene IDs are farm=1/ranch=2; PlayerLogin.game_scene_id is a separate field.
ranchSession.configure({
    transition: async scene => {
        if (userState.loginMode !== 'player') {
            throw Object.assign(new Error('当前连接使用旧版 Login，不支持切换牧场；请使用 1.15 及以上客户端版本重新登录'), { code: 'SCENE_LOGIN_UNSUPPORTED' });
        }
        const id = scene === 'ranch' ? 2 : 1;
        // PlayerLogin 返回的场景列表只是登录时快照，缺少目标不等于当前无权进入。
        // 以正式切场响应为准；切场失败仍直接抛出，绝不继续发送目标场景业务。
        const protocol = require('../services/ranch-protocol').createRanchProtocol();
        const { body } = await sendMsgAsyncInScene('gamepb.globalscenepb.GlobalSceneService', 'PlayerSceneLogin',
            protocol.encode('PlayerSceneLogin', { global_scene_id: id }), 20000, { priority: 'foreground' });
        const reply = protocol.decode('PlayerSceneLogin', body);
        if (reply.global_scene_id !== id) throw new Error('服务端场景登录响应与目标场景不一致');
        if (!userState.unlockedSceneIds.includes(id)) userState.unlockedSceneIds.push(id);
    },
    onEvent: (event, data) => {
        if (event === 'batch_overrun') {
            // Diagnostic only: do not forward routine slow batches to runtime log hooks.
            sceneLogger.debug('场景任务批次超过软预算', { event, ...data });
            return;
        }
        sceneLogger.debug(event === 'scene_enter' ? `已进入${data.scene === 'ranch' ? '牧场' : '农场'}` : event,
            { module: 'scene', event, ...data });
    },
});

/** Promise 版发送 */
async function sendMsgAsync(serviceName, methodName, bodyBytes, timeout = 20000, options = {}) {
    const finishForecastMutation = affectsLandForecast(serviceName, methodName) ? beginLandForecastMutation() : null;
    try {
        return await dispatchMsgAsync(serviceName, methodName, bodyBytes, timeout, options);
    } finally {
        finishForecastMutation?.();
    }
}

async function dispatchMsgAsync(serviceName, methodName, bodyBytes, timeout = 20000, options = {}) {
    if (hosted) {
        return hosted.request(serviceName, methodName, bodyBytes, {
            timeoutMs: Math.max(1, Number(timeout) || 20000),
            priority: options.priority,
            expectedErrorCodes: options.expectedErrorCodes,
            ...(options.scene === 'ranch' ? { scene: 'ranch' } : {}),
        }, options);
    }
    const diagnostic = rpcDiagnostics.start({ service: serviceName, method: methodName, priority: getRequestPriority(options.priority),
        connectionGeneration, requestBytes: byteLength(bodyBytes) });
    try {
        if (!isControlRequest(serviceName, methodName) && getRequestPriority(options.priority) === 'background'
            && !isGatewayIdleForLowPriority()) {
            rpcDiagnostics.annotate(diagnostic, { phase: 'queue' });
            throw Object.assign(new Error('网关繁忙，后台补数据已让路'), { code: 'GATEWAY_BUSY', errorType: 'gateway_busy' });
        }
        const result = await ranchSession.run(serviceName, methodName, () => sendMsgAsyncInScene(serviceName, methodName,
            bodyBytes, timeout, { ...options, [rpcDiagnosticKey]: diagnostic }));
        finishRpcDiagnostic(diagnostic, null, result.body);
        return result;
    } catch (error) {
        finishRpcDiagnostic(diagnostic, error);
        throw error;
    }
}

async function sendMsgAsyncInScene(serviceName, methodName, bodyBytes, timeout = 20000, options = {}) {
    const ownsDiagnostic = !Object.hasOwn(options, rpcDiagnosticKey);
    const diagnostic = ownsDiagnostic ? rpcDiagnostics.start({ service: serviceName, method: methodName,
        priority: getRequestPriority(options.priority), connectionGeneration, requestBytes: byteLength(bodyBytes) }) : options[rpcDiagnosticKey];
    try {
        if (!userState.gid) {
            rpcDiagnostics.annotate(diagnostic, { phase: 'connection' });
            throw connectionError(`请求已中断: 尚未登录 (${methodName})`);
        }
        const priority = getRequestPriority(options.priority);
        const generation = connectionGeneration;
        const signal = connectionAbort.signal;
        const queuedAt = Date.now();
        const control = isControlRequest(serviceName, methodName);
        const gate = serviceName === 'gamepb.acepb.AceService' ? aceGate : control ? heartbeatGate : requestGate;
        rpcDiagnostics.startPhase(diagnostic, 'gateWait');
        let release;
        try { release = await acquireConnectionSlot(gate, priority, signal); }
        catch (error) { rpcDiagnostics.annotate(diagnostic, { phase: 'queue' }); throw error; }
        finally { rpcDiagnostics.endPhase(diagnostic, 'gateWait'); }
        try {
            rpcDiagnostics.annotate(diagnostic, { phase: 'connection' });
            if (generation !== connectionGeneration || signal.aborted) throw connectionError('请求已中断: 连接已改变');
            const result = await new Promise((resolve, reject) => {
                if (!ws || ws.readyState !== WebSocket.OPEN) return reject(connectionError(`连接未打开: ${methodName}`));
                if (pendingCallbacks.size >= 10) {
                    rpcDiagnostics.annotate(diagnostic, { phase: 'queue' });
                    return reject(new Error(`请求队列已满: ${methodName} (pending=${pendingCallbacks.size})`));
                }
                const seq = clientSeq;
                const timeoutKey = `request_timeout_${seq}`;
                const startedAt = Date.now();
                let settled = false, sent = false;
                function finish(error, body, meta) {
                    if (settled) return;
                    settled = true;
                    signal.removeEventListener('abort', abort);
                    networkScheduler.clear(timeoutKey);
                    pendingCallbacks.delete(seq);
                    pendingStartedAt.delete(seq);
                    if (error) reject(error); else resolve({ body, meta });
                }
                function abort() { finish(connectionError('请求已中断: 连接已结束')); }
                signal.addEventListener('abort', abort, { once: true });
                const onTimeout = () => {
                    const error = Object.assign(new Error(`请求超时: ${methodName} (seq=${seq}, pending=${pendingCallbacks.size})`), { code: sent ? 'REQUEST_TIMEOUT' : 'ENCODE_TIMEOUT' });
                    logWarn('WS', error.message, {
                        accountId: process.env.FARM_ACCOUNT_ID, generation, method: safeLabels(serviceName, methodName).method, seq,
                        queueMs: startedAt - queuedAt, elapsedMs: Date.now() - startedAt,
                        failureType: error.code, inboundAgeMs: Date.now() - lastInboundAt,
                        sceneState: ranchSession.snapshot?.(), requestTrace: requestTrace.map(item => ({ ...item })),
                    });
                    finish(error);
                    // A local deadline cannot cancel server execution. Abort queued work
                    // before the slot is released to avoid overlapping an uncertain RPC.
                    if (!control && generation === connectionGeneration) failConnection('business_timeout');
                };
                networkScheduler.setTimeoutTask(timeoutKey, timeout, onTimeout);
                sendMsg(serviceName, methodName, bodyBytes, finish, {
                    ...options,
                    [rpcDiagnosticKey]: diagnostic,
                    isCancelled: () => settled || signal.aborted,
                    onSent: () => { sent = true; options.onSent?.(); },
                }).then(ok => { if (!ok) finish(new Error(`发送失败: ${methodName}`)); }).catch(finish);
            });
            if (ownsDiagnostic) finishRpcDiagnostic(diagnostic, null, result.body);
            return result;
        } finally { release(); }
    } catch (error) {
        if (ownsDiagnostic) finishRpcDiagnostic(diagnostic, error);
        throw error;
    }
}

// ============ 原始帧钩子（网关进程用） ============
// 连接网关进程持有 WebSocket，但业务解码与分发必须留在 worker。
// 网关把每一帧原样转给 worker，worker 侧调用 ingestFrame() 走本地 handleMessage。
let rawMessageHook = null;
function setRawMessageHook(fn) { rawMessageHook = typeof fn === 'function' ? fn : null; }

// ============ 消息处理 ============
function handleMessage(data) {
    try {
        // 只要收到任何下行帧，就说明链路活着（心跳回复只是其中一种）。
        lastInboundAt = Date.now();
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        const msg = types.GateMessage.decode(buf);
        const meta = msg.meta;
        if (!meta) return;

        if (meta.server_seq) {
            const seq = toNum(meta.server_seq);
            if (seq > serverSeq) serverSeq = seq;
        }

        const msgType = meta.message_type;

        // Notify
        if (msgType === 3) {
            // 网关进程只负责连接：业务通知交给 worker 解码，这里不复算一遍
            if (process.env.FARM_NETWORK_ROLE === 'gateway') return;
            networkEvents.emit('sessionNotify', buf);
            handleNotify(msg);
            return;
        }

        // Response
        if (msgType === 2) {
            const errorCode = toNum(meta.error_code);
            const clientSeqVal = toNum(meta.client_seq);
            traceRequest('response', clientSeqVal, meta.service_name, meta.method_name,
                { matched: pendingCallbacks.has(clientSeqVal), responseError: errorCode });

            const cb = pendingCallbacks.get(clientSeqVal);
            if (cb) {
                pendingCallbacks.delete(clientSeqVal);
                pendingStartedAt.delete(clientSeqVal);
                if (errorCode !== 0) {
                    const error = new Error(`${meta.service_name}.${meta.method_name} 错误: code=${errorCode} ${meta.error_message || ''}`);
                    responseDiagnosticInfo.set(error, { code: errorCode, responseBytes: byteLength(msg.body) });
                    cb(error);
                } else {
                    cb(null, msg.body, meta);
                }
                return;
            }

            if (errorCode !== 0) {
                logWarn('错误', `${meta.service_name}.${meta.method_name} code=${errorCode} ${meta.error_message || ''}`);
            }
        }
    } catch (err) {
        logWarn('解码', err.message);
    } finally {
        checkNetworkTimeout();
    }
}

function handleNotify(msg) {
    if (!msg.body || msg.body.length === 0) return;
    try {
        const event = types.EventMessage.decode(msg.body);
        const type = event.message_type || '';
        const eventBody = event.body;

        // Known notification names invalidate a future patrol only. Their payload
        // schemas are not available; never infer shop/host fields from RPC schemas.
        if (RANCH_NOTIFY_TYPES.has(type)) {
            networkEvents.emit('ranchAutomationInvalidate', { type });
            return;
        }

        // 通知只携带交易上下文，不在网关推送处理中追加支付查询。
        if (type.includes('RechargeInfoNotify')) {
            return;
        }

        // 被踢下线
        if (type.includes('Kickout')) {
            cleanup('被踢下线');
            log('推送', `被踢下线! ${type}`);
            try {
                const notify = types.KickoutNotify.decode(eventBody);
                log('推送', `原因: ${notify.reason_message || '未知'}`);
                networkEvents.emit('kickout', {
                    type,
                    reason: notify.reason_message || '未知',
                });
            } catch { }
            return;
        }

        // 土地状态变化 (被放虫/放草/偷菜等)
        if (type.includes('LandsNotify')) {
            try {
                const notify = types.LandsNotify.decode(eventBody);
                const hostGid = toNum(notify.host_gid);
                const lands = notify.lands || [];
                if (lands.length > 0) {
                    // 如果是自己的农场，触发事件
                    if (hostGid === userState.gid || hostGid === 0) {
                        networkEvents.emit('landsChanged', lands);
                    } else {
                        networkEvents.emit('friendLandsObserved', {
                            gid: hostGid,
                            lands,
                            source: 'lands_notify',
                        });
                    }
                }
            } catch { }
            return;
        }

        if (type.includes('PendingGiftCountNotify')) {
            try {
                const notify = types.PendingGiftCountNotify.decode(eventBody);
                networkEvents.emit('dogSkillGiftPending', Math.max(0, toNum(notify.count)));
            } catch { }
            return;
        }

        // 物品变化通知 (经验/金币等)
        if (type.includes('ItemNotify')) {
            try {
                const notify = types.ItemNotify.decode(eventBody);
                const items = notify.items || [];
                for (const itemChg of items) {
                    const item = itemChg.item;
                    if (!item) continue;
                    const id = toNum(item.id);
                    const count = toNum(item.count);
                    const delta = toNum(itemChg.delta);
                    if (type === 'gamepb.itempb.ItemNotify' && (id === 7002 || id === 1008) && delta > 0) {
                        networkEvents.emit('ranchAutomationInvalidate', { type, id, count, delta });
                    }
                    
                    // 仅使用 ID=1101 作为经验值标准
                    if (id === 1101) {
                        // 优先使用总量；若仅有 delta 也可累加
                        if (count > 0) userState.exp = count;
                        else if (delta !== 0) userState.exp = Math.max(0, Number(userState.exp || 0) + delta);
                        // 这里调用 updateStatusLevel 会触发 status.js -> worker.js -> stats.js 的更新流程
                        updateStatusLevel(userState.level, userState.exp);
                    } else if (id === 1 || id === 1001) {
                        // 明确的总量（含 0）或有可靠基数的 delta 才是资产观测。
                        if (observeItemBalance(userState, 'gold', itemChg, Date.now())) updateStatusGold(userState.gold);
                    } else if (id === 1002) {
                        observeItemBalance(userState, 'coupon', itemChg, Date.now());
                    } else if (id === 1005) {
                        observeItemBalance(userState, 'goldBean', itemChg, Date.now());
                    } else if (id === 1004) {
                        // 钻石
                        if (count > 0) {
                            userState.diamond = count;
                        } else if (delta !== 0) {
                            userState.diamond = Math.max(0, Number(userState.diamond || 0) + delta);
                        }
                    } else if (id === 101351) {
                        // 同气连枝礼包 - 帮忙好友时有概率获得
                        if (delta > 0 || count > 0) {
                            const giftDelta = delta > 0 ? delta : (count > 0 ? 1 : 0);
                            recordTongQiGift(giftDelta);
                            const currentCount = getTongQiGiftCount();
                            log('好友', `获得同气连枝礼包 +${giftDelta} (今日: ${currentCount})`, {
                                module: 'friend',
                                event: '同气连枝礼包',
                                result: 'ok',
                                count: giftDelta,
                                dailyTotal: currentCount,
                            });
                        }
                    }
                }
            } catch { }
            return;
        }

        // 基本信息变化 (升级等)
        if (type.includes('BasicNotify')) {
            try {
                const notify = types.BasicNotify.decode(eventBody);
                if (notify.basic) {
                    const oldLevel = userState.level;
                    if (hasOwn(notify.basic, 'level')) {
                        const nextLevel = toNum(notify.basic.level);
                        if (Number.isFinite(nextLevel) && nextLevel > 0) userState.level = nextLevel;
                    }
                    let shouldUpdateGoldView = false;
                    if (hasOwn(notify.basic, 'gold')) {
                        if (observeBalance(userState, 'gold', notify.basic.gold, Date.now())) {
                            shouldUpdateGoldView = true;
                        }
                    }
                    if (hasOwn(notify.basic, 'exp')) {
                        const exp = toNum(notify.basic.exp);
                        if (Number.isFinite(exp) && exp >= 0) {
                            userState.exp = exp;
                            updateStatusLevel(userState.level, exp);
                        }
                    }
                    if (shouldUpdateGoldView) {
                        updateStatusGold(userState.gold);
                    }
                    if (userState.level !== oldLevel) {
                        recordOperation('levelUp', 1);
                    }
                }
            } catch { }
            return;
        }

        // 好友申请通知 (微信同玩)
        if (type.includes('FriendApplicationReceivedNotify')) {
            try {
                const notify = types.FriendApplicationReceivedNotify.decode(eventBody);
                const applications = notify.applications || [];
                if (applications.length > 0) {
                    networkEvents.emit('friendApplicationReceived', applications);
                }
            } catch { }
            return;
        }

        // 好友添加成功通知
        if (type.includes('FriendAddedNotify')) {
            try {
                const notify = types.FriendAddedNotify.decode(eventBody);
                const friends = notify.friends || [];
                if (friends.length > 0) {
                    const names = friends.map(f => f.name || f.remark || `GID:${toNum(f.gid)}`).join(', ');
                    log('好友', `新好友: ${names}`);
                }
            } catch { }
            return;
        }

        // 商品解锁通知 (升级后解锁新种子等)
        if (type.includes('GoodsUnlockNotify')) {
            try {
                const notify = types.GoodsUnlockNotify.decode(eventBody);
                const goods = notify.goods_list || [];
                if (goods.length > 0) {
                    networkEvents.emit('goodsUnlockNotify', goods);
                }
            } catch { }
            return;
        }

        // 任务状态变化通知
        if (type.includes('TaskInfoNotify')) {
            try {
                const notify = types.TaskInfoNotify.decode(eventBody);
                if (notify.task_info) {
                    networkEvents.emit('taskInfoNotify', notify.task_info);
                }
            } catch { }
            
        }

        // 其他未处理的推送类型 (调试用)
        // log('推送', `未处理类型: ${type}`);
    } catch (e) {
        logWarn('推送', `解码失败: ${e.message}`);
    }
}

// ============ 登录 ============
function buildLoginDeviceInfo(deviceProtocol) {
    const custom = deviceProtocol && deviceProtocol.enabled ? deviceProtocol : null;
    if (!custom) {
        return {
            client_version: CONFIG.clientVersion,
            sys_software: 'Windows',
        };
    }

    const device = resolveDeviceFingerprint(custom);
    return {
        client_version: CONFIG.clientVersion,
        sys_software: device.sysSoftware,
        sys_hardware: `${device.deviceBrand} ${device.deviceModel}`,
        network: 'wifi',
        memory: device.memory,
        device_id: device.deviceId,
    };
}

function usesPlayerLogin(version = CONFIG.clientVersion) {
    const match = /^(\d+)\.(\d+)/.exec(String(version));
    return !!match && (Number(match[1]) > 1 || Number(match[1]) === 1 && Number(match[2]) >= 15);
}
function buildLoginBody(deviceProtocol, modern = usesPlayerLogin()) {
    const requestType = modern ? types.PlayerLoginRequest : types.LoginRequest;
    return Buffer.from(requestType.encode(requestType.create({
        sharer_id: toLong(0),
        sharer_open_id: '',
        device_info: buildLoginDeviceInfo(deviceProtocol),
        share_cfg_id: toLong(0),
        scene_id: '1234567',
        report_data: {
            callback: '', cd_extend_info: '', click_id: '', clue_token: '',
            minigame_channel: 'other-qq', minigame_platid: 2, req_id: '', trackid: '',
        },
        ...(modern ? { share_key: '', game_scene_id: 1 } : { extra: Buffer.alloc(0) }),
    })).finish());
}

async function sendLogin(onLoginSuccess, deviceProtocol) {
    const generation = connectionGeneration;
    const modern = usesPlayerLogin();
    const body = buildLoginBody(deviceProtocol, modern);

    await sendMsg('gamepb.userpb.UserService', modern ? 'PlayerLogin' : 'Login', body, (err, bodyBytes, _meta) => {
        if (generation !== connectionGeneration) return;
        if (err) {
            log('登录', `失败: ${err.message}`);
            // 如果是验证失败，直接退出进程
            if (err.message.includes('code=')) {
                log('系统', '账号验证失败，即将停止运行...');
                networkScheduler.setTimeoutTask('login_error_exit', 1000, () => process.exit(0));
            }
            return;
        }
        try {
            const reply = (modern ? types.PlayerLoginReply : types.LoginReply).decode(bodyBytes);
            if (!reply.basic || toNum(reply.basic.gid) <= 0) throw new Error('登录响应缺少有效账号信息');
            userState.loginMode = modern ? 'player' : 'legacy';
            userState.unlockedSceneIds = modern ? [...new Set((reply.unlocked_scene_ids || []).map(toNum))] : [1];
            if (!modern) ranchSession.adoptScene?.('farm');
            log('登录', `登录协议: ${modern ? 'PlayerLogin' : 'Login（旧版，仅农场）'}；已解锁场景: ${userState.unlockedSceneIds.join(',') || '无'}`);
            applyServerVersionInfo(reply.version_info);
            if (reply.basic) {
                clearWsErrorState();
                userState.gid = toNum(reply.basic.gid);
                userState.name = reply.basic.name || '未知';
                userState.level = toNum(reply.basic.level);
                userState.gold = toNum(reply.basic.gold);
                if (hasOwn(reply.basic, 'gold')) observeBalance(userState, 'gold', reply.basic.gold, Date.now());
                userState.exp = toNum(reply.basic.exp);
                userState.openId = String(reply.basic.open_id || '').trim();
                userState.avatar = String(reply.basic.avatar_url || '').trim();
                if (tsdkRuntime && userState.openId) {
                    tsdkRuntime.bindUser(userState.openId);
                    initialGamePackInfo = tsdkRuntime.getEncryptedInitInfo();
                    logAce('info', `ACE 用户身份已绑定：初始化凭据长度 ${initialGamePackInfo.length}`);
                }

                // 更新状态栏
                updateStatusFromLogin({
                    gid: userState.gid,
                    name: userState.name,
                    level: userState.level,
                    gold: userState.gold,
                    exp: userState.exp,
                    openId: userState.openId,
                    avatar: userState.avatar,
                });

                log('系统', `登录成功: ${userState.name} (Lv${userState.level})`);

                let loginTimeMs = 0;
                if (reply.time_now_millis) {
                    const loginTime = toNum(reply.time_now_millis);
                    loginTimeMs = loginTime > 1e12 ? loginTime : loginTime * 1000;
                    syncServerTime(loginTimeMs);
                }
                logLoginSummary(loginTimeMs);

            }

            networkScheduler.clear('login_timeout');
            reconnectAttempts = 0;
            ranchSession.resume();
            startHeartbeat();
            startAceService();
            if (onLoginSuccess) onLoginSuccess();
        } catch (e) {
            log('登录', `解码失败: ${e.message}`);
        }
    });
}

// ============ 心跳 ============
let lastHeartbeatResponse = Date.now();
// 任意下行帧都会刷新这个时间戳：空闲期只要还在收帧（通知、回包）就不该判死。
let lastInboundAt = Date.now();
let heartbeatMissCount = 0;
// RPC deadlines are independent of transport liveness.
function getGatewayHealth() {
    const now = Date.now();
    const oldestPendingAgeMs = getOldestPendingAgeMs(pendingStartedAt.values(), now);
    const result = evaluateGatewayHealth({ connected: isConnected() && userState.gid > 0,
        oldestPendingAgeMs, heartbeatMisses: heartbeatMissCount });
    return { ...result, heartbeatMisses: heartbeatMissCount, heartbeatMissCount,
        pending: pendingCallbacks.size, queue: requestGate.snapshot(), oldestPendingAgeMs,
        inboundAgeMs: now - lastInboundAt, heartbeatAgeMs: now - lastHeartbeatResponse };
}
function isGatewayHealthyForBusiness() { return getGatewayHealth(); }
function isGatewayIdleForLowPriority() {
    const health = getGatewayHealth();
    const scene = ranchSession.snapshot?.() || {};
    return isIdleForBackground({
        healthy: health.healthy,
        queue: health.queue,
        sceneActive: !!scene.activeScene,
        sceneQueued: scene.queued || 0,
        insideScene: typeof ranchSession.insideActiveScene === 'function' && ranchSession.insideActiveScene(),
    });
}
function failConnection(reason) {
    if (!ws) return;
    cleanup(reason);
    closeCurrentWs({ terminate: true });
    userState.gid = 0;
    networkEvents.emit('disconnect', { code: reason });
    scheduleReconnect(reason);
}
function checkNetworkTimeout() {
    if (shouldTerminateGateway({ inboundAgeMs: Date.now() - lastInboundAt, pendingCount: pendingStartedAt.size })) {
        failConnection('request_timeout');
    }
}

/**
 * 等待网关进入空闲状态（最多 maxWaitMs），超时返回 false 由调用方"留到下一轮"。
 */
async function waitForGatewayIdle(maxWaitMs = 8000, pollMs = 200) {
    const limit = Math.max(0, Number(maxWaitMs) || 0);
    const step = Math.max(50, Number(pollMs) || 200);
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) {
        if (isGatewayIdleForLowPriority()) return true;
        await new Promise(resolve => setTimeout(resolve, step));
    }
    return isGatewayIdleForLowPriority();
}

function startHeartbeat() {
    networkScheduler.clear('heartbeat_interval');
    lastHeartbeatResponse = Date.now();
    heartbeatMissCount = 0;
    networkScheduler.setIntervalTask('network_timeout_check', NETWORK_CHECK_INTERVAL_MS, checkNetworkTimeout);
    networkScheduler.setIntervalTask('heartbeat_interval', CONFIG.heartbeatInterval, async () => {
        if (!userState.gid) return;
        const generation = connectionGeneration;
        try {
            const { body: replyBody } = await sendMsgAsync('gamepb.userpb.UserService', 'Heartbeat', buildHeartbeatBody(userState.gid), 20000, { priority: 'critical' });
            if (generation !== connectionGeneration) return;
            lastHeartbeatResponse = Date.now();
            heartbeatMissCount = 0;
            sessionHeartbeatReplies += 1;
            networkEvents.emit('sessionTelemetry');
            try {
                const reply = types.HeartbeatReply.decode(replyBody);
                applyServerVersionInfo(reply.version_info);
                if (reply.server_time) {
                    const serverTime = toNum(reply.server_time);
                    syncServerTime(serverTime > 1e12 ? serverTime : serverTime * 1000);
                }
            } catch { }
        } catch (error) {
            if (generation !== connectionGeneration) return;
            heartbeatMissCount++;
            logWarn('心跳', `心跳失败: ${error.message}`, {
                accountId: process.env.FARM_ACCOUNT_ID, generation,
                failureType: error.code || 'send_or_server_error', ...getGatewayHealth(),
            });
            if (error.code === 'REQUEST_TIMEOUT' && Date.now() - lastInboundAt >= 20000) failConnection('heartbeat_timeout');
        }
    });
}

function buildHeartbeatBody(gid) {
    return Buffer.from(types.HeartbeatRequest.encode(types.HeartbeatRequest.create({
        gid: toLong(gid),
        client_version: CONFIG.clientVersion,
        field_3: toLong(0),
    })).finish());
}

// ============ WebSocket 连接 ============
let savedLoginCallback = null;
let savedCode = null;
let reconnectAttempts = 0;
let networkStopped = false;

function buildWebSocketHeaders(deviceProtocol) {
    const resourceVersion = String(CONFIG.clientVersion || '').split('_')[0];
    const headers = {
        'Origin': 'https://gate-obt.nqf.qq.com',
        'Referer': `https://appservice.qq.com/1112386029/${resourceVersion}/page-frame.html`,
    };
    const userAgent = resolveDeviceFingerprint(deviceProtocol).userAgent;
    if (userAgent) headers['User-Agent'] = userAgent;
    return headers;
}

// 断网几分钟不该等于「账号报废」：重试次数要够多，单次间隔要封顶，
// 这样 2~3 分钟的抖动可以靠同一份 code 自己扛过去，不用等人工或换凭证。
const MAX_RECONNECT_ATTEMPTS = 8;
const RECONNECT_BASE_DELAY_MS = 2000;
const RECONNECT_MAX_DELAY_MS = 30000;

function closeCurrentWs({ terminate = false } = {}) {
    const current = ws;
    if (!current) return;
    ws = null;
    current.removeAllListeners();
    try {
        if (terminate && typeof current.terminate === 'function') current.terminate();
        else current.close();
    } catch { }
}

function getReconnectDelayMs() {
    const delay = RECONNECT_BASE_DELAY_MS * (2 ** Math.max(0, reconnectAttempts - 1));
    return Math.min(RECONNECT_MAX_DELAY_MS, delay);
}

function scheduleReconnect(reason) {
    if (networkStopped || !savedLoginCallback) return;
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        const message = `自动重连失败次数过多，已停止重连${reason ? ` (${reason})` : ''}`;
        logWarn('系统', `[WS] ${message}`);
        networkEvents.emit('reconnect_failed', {
            attempts: reconnectAttempts,
            reason: reason || '',
        });
        return;
    }

    reconnectAttempts += 1;
    const delayMs = getReconnectDelayMs();
    networkScheduler.setTimeoutTask('auto_reconnect', delayMs, () => {
        if (networkStopped || !savedLoginCallback) return;
        log('系统', `[WS] 尝试自动重连... (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);
        reconnect(null);
    });
}

function connect(code, onLoginSuccess) {
    invalidateLandForecast();
    userState.balanceObservedAt = {};
    if (hosted) {
        void hosted.connect(code, onLoginSuccess);
        return;
    }
    cleanup('建立新连接');
    userState.gid = 0;
    userState.loginMode = 'legacy';
    userState.unlockedSceneIds = [1];
    lastInboundAt = lastHeartbeatResponse = Date.now();
    heartbeatMissCount = 0;
    networkStopped = false;
    savedLoginCallback = onLoginSuccess;
    if (code) savedCode = code;
    // 获取设备协议配置
    let deviceProtocol = null;
    try {
        const store = getStoreModule();
        deviceProtocol = store.getDeviceProtocolForAccount(process.env.FARM_ACCOUNT_ID);
    // eslint-disable-next-line unused-imports/no-unused-vars
    } catch (e) {
        log('system', `failed to load device protocol config: ${e.message}`, {
            module: 'network',
            event: 'device_protocol',
            isWarn: true,
        });
    }

    let deviceFingerprint;
    try {
        deviceFingerprint = resolveDeviceFingerprint(deviceProtocol);
    } catch (error) {
        logWarn('系统', `设备协议校验失败，已中止连接：${error.message}`);
        networkEvents.emit('security_error', { message: error.message });
        return;
    }
    const url = `${CONFIG.serverUrl}?platform=${CONFIG.platform}&os=${deviceFingerprint.os}&ver=${CONFIG.clientVersion}&code=${savedCode}&openID=`;
    closeCurrentWs({ terminate: true });

    // 输出自定义设备信息日志
    if (deviceProtocol && deviceProtocol.enabled) {
        const deviceInfo = [
            `品牌: ${deviceProtocol.deviceBrand || '未设置'}`,
            `型号: ${deviceProtocol.deviceModel || '未设置'}`,
            `MAC: ${deviceProtocol.deviceMac || '未设置'}`,
            `设备ID: ${deviceProtocol.deviceId || '未设置'}`,
            `IMEI: ${deviceProtocol.imei || '未设置'}`,
        ].join(' | ');
        const userAgent = String(deviceProtocol.userAgent || '').trim();
        log('系统', `使用自定义设备协议登录\n${deviceInfo}\nUA: ${userAgent ? `${userAgent.substring(0, 100)}...` : '不发送'}`, {
            module: 'network',
            event: '设备协议',
        });
    }

    const socket = new WebSocket(url, {
        headers: buildWebSocketHeaders(deviceProtocol),
    });
    ws = socket;

    socket.binaryType = 'arraybuffer';
    const generation = connectionGeneration;
    const isCurrentSocket = () => generation === connectionGeneration && ws === socket;
    const armLoginDeadline = () => networkScheduler.setTimeoutTask('login_timeout', NETWORK_TIMEOUT_MS, () => {
        if (isCurrentSocket()) failConnection('login_timeout');
    });
    // Bound connection establishment and async security initialization as well as Login.
    armLoginDeadline();
    socket.on('open', async () => {
        if (!isCurrentSocket()) return;
        armLoginDeadline();
        try {
            await startSecurityRuntime(deviceProtocol);
            if (!isCurrentSocket()) return;
            await sendLogin(onLoginSuccess, deviceProtocol);
        } catch (error) {
            if (!isCurrentSocket()) return;
            logWarn('ACE', `安全运行时启动失败，已中止登录：${error.message}`);
            networkEvents.emit('security_error', { message: error.message });
            stopSecurityRuntime('初始化失败');
            closeCurrentWs({ terminate: true });
        }
    });

    socket.on('message', (data) => {
        if (!isCurrentSocket()) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        // 网关角色：先把原始帧抛给钩子（转发给 worker），再本地处理（解析自己发的请求回包）
        if (rawMessageHook) {
            try { rawMessageHook(buf); } catch { /* 转发失败不影响本地处理 */ }
        }
        handleMessage(buf);
    });

    socket.on('close', (code, _reason) => {
        if (!isCurrentSocket()) return;
        ws = null;
        logWarn('系统', `[WS] 连接关闭 (code=${code})`);
        networkEvents.emit('disconnect', { code });
        cleanup();
        scheduleReconnect(`close:${code}`);
    });

    socket.on('error', (err) => {
        if (!isCurrentSocket()) return;
        const message = err && err.message ? String(err.message) : '';
        logWarn('系统', `[WS] 错误: ${message}`);
        const match = message.match(/Unexpected server response:\s*(\d+)/i);
        if (match) {
            const code = Number.parseInt(match[1], 10) || 0;
            if (code) {
                setWsErrorState(code, message);
                networkEvents.emit('ws_error', { code, message });
            }
        }
    });
}

function cleanup(reason = '网络清理') {
    invalidateLandForecast();
    userState.balanceObservedAt = {};
    if (hosted) return hosted.release('close');
    ranchSession.suspend();
    ranchSession.reset();
    connectionGeneration++;
    requestTrace.length = 0;
    connectionAbort.abort();
    connectionAbort = new AbortController();
    require('node:events').setMaxListeners(0, connectionAbort.signal);
    requestGate = createNetworkRequestGate();
    aceGate = createControlGate(10);
    heartbeatGate = createControlGate(1);
    stopSecurityRuntime(reason);
    rejectAllPendingRequests(`请求已中断: ${reason}`);
    networkScheduler.clearAll();
    clientSeq = 1;
    serverSeq = 0;
}

function reconnect(newCode) {
    if (networkStopped || !savedLoginCallback) return false;
    cleanup('主动重连');
    closeCurrentWs({ terminate: true });
    userState.gid = 0;
    connect(newCode || savedCode, savedLoginCallback);
    return true;
}

function stopNetwork(reason = '停止网络') {
    networkStopped = true;
    savedLoginCallback = null;
    reconnectAttempts = 0;
    cleanup(reason);
    closeCurrentWs({ terminate: true });
    userState.gid = 0;
}

function getWs() { return hosted ? hosted.socket : ws; }
function isConnected() {
    if (hosted) return !!(hosted.socket && hosted.socket.readyState === 1);
    return !!(ws && ws.readyState === WebSocket.OPEN);
}
// Local snapshots only: never send telemetry RPCs, take locks or retain payloads.
// Gate diagnostics must not echo payloads or arbitrary fields back to the caller.
function sanitizeDiagnosticGates(gateState) {
    if (!gateState || typeof gateState !== 'object') return gateState;
    const keep = (value) => value === null || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string';
    const clean = {};
    for (const [key, value] of Object.entries(gateState)) {
        if (key === 'payload' || key === 'payloadPreview' || key === 'token' || key === 'secret') continue;
        if (keep(value)) clean[key] = value;
        else if (value && typeof value === 'object' && !Array.isArray(value)) clean[key] = sanitizeDiagnosticGates(value);
    }
    return clean;
}
function getMemoryDiagnostics() {
    const gateSnapshot = (gate, control = false) => {
        try {
            const result = gate.snapshot();
            if (control) result.byClass = { foreground: { queued: 0, active: 0, oldestWaitMs: 0 },
                background: { queued: 0, active: 0, oldestWaitMs: 0 },
                control: { queued: result.queued, active: result.active, oldestWaitMs: result.oldestWaitMs } };
            return result;
        } catch { return { active: 0, queued: 0, available: false }; }
    };
    const gates = { request: gateSnapshot(requestGate), ace: gateSnapshot(aceGate, true), heartbeat: gateSnapshot(heartbeatGate, true) };
    let wasmMemoryBytes = 0;
    try { wasmMemoryBytes = tsdkRuntime ? tsdkRuntime.getStatus().memoryBytes : 0; } catch { /* diagnostic only */ }
    let hostedDiagnostics;
    try { hostedDiagnostics = hosted?.getMemoryDiagnostics(); } catch { /* diagnostic only */ }
    const rpc = hostedDiagnostics?.rpc || rpcDiagnostics.snapshot();
    let health;
    if (hostedDiagnostics) health = hostedDiagnostics.health;
    else {
        const now = Date.now();
        let oldestPending = null;
        for (const [seq, startedAt] of pendingStartedAt) {
            const ageMs = Math.max(0, now - startedAt);
            if (oldestPending && oldestPending.ageMs >= ageMs) continue;
            const request = rpc.active?.find(item => item.seq === seq && item.connectionGeneration === connectionGeneration)
                || requestTrace.findLast(item => item.seq === seq && item.connectionGeneration === connectionGeneration);
            oldestPending = { ...safeLabels(request?.service, request?.method), seq, connectionGeneration, ageMs };
        }
        const state = evaluateGatewayHealth({ connected: isConnected() && userState.gid > 0,
            oldestPendingAgeMs: oldestPending?.ageMs || 0, heartbeatMisses: heartbeatMissCount });
        health = { ...state, connected: isConnected(), connectionGeneration, pending: pendingCallbacks.size,
            oldestPending, oldestPendingAgeMs: oldestPending?.ageMs || 0, heartbeatMisses: heartbeatMissCount,
            inboundAgeMs: Math.max(0, now - lastInboundAt), heartbeatAgeMs: Math.max(0, now - lastHeartbeatResponse) };
    }
    return {
        pending: pendingCallbacks.size,
        pendingStartedAt: pendingStartedAt.size,
        requestTrace: requestTrace.length,
        requestGate: { active: gates.request.active, queued: gates.request.queued },
        aceGate: { active: gates.ace.active, queued: gates.ace.queued },
        heartbeatGate: { active: gates.heartbeat.active, queued: gates.heartbeat.queued },
        wasmMemoryBytes,
        rpc,
        health,
        gates: sanitizeDiagnosticGates(hostedDiagnostics ? hostedDiagnostics.gates : gates),
        requestTraceRecent: requestTrace.map(item => ({ ...item })),
    };
}

function getAceStatus() {
    if (aceService) return aceService.getStatus();
    return tsdkRuntime ? { running: false, runtime: tsdkRuntime.getStatus() } : null;
}

function ingestFrame(buf) {
    handleMessage(Buffer.isBuffer(buf) ? buf : Buffer.from(buf || ''));
}

// ============ 会话宿主模式接线 ============
// 只有设置了 FARM_SESSION_SOCKET 才启用；worker 启动后调用 configureHostedSession(config)。
function configureHostedSession(config) {
    if (!process.env.FARM_SESSION_SOCKET) return;
    const { HostedNetwork } = require('../session/hosted-network');
    const { getServerTimeSec: readServerTimeSec } = require('./utils');
    networkEvents.on('ws_error', data => {
        if (data && data.code) setWsErrorState(data.code, data.message);
    });
    networkEvents.on('login', () => {
        try { ranchSession.adoptScene('farm'); ranchSession.resume(); } catch { /* ignore */ }
    });
    hosted = new HostedNetwork(
        config,
        networkEvents,
        snapshot => {
            try { clearWsErrorState(); } catch { /* ignore */ }
            if (snapshot && snapshot.userState) {
                Object.assign(userState, snapshot.userState);
                // 附着会话只恢复原始观测时间，不能把旧余额重新标成刚刚读取。
                userState.balanceObservedAt = { ...(snapshot.userState.balanceObservedAt || {}) };
            }
            if (snapshot && Number.isFinite(snapshot.serverTime) && snapshot.serverTime > 0) {
                syncServerTime(snapshot.serverTime > 1e12 ? snapshot.serverTime : snapshot.serverTime * 1000);
            }
            try { updateStatusFromLogin(userState); } catch { /* ignore */ }
        },
        body => {
            try { handleNotify(types.GateMessage.decode(body)); } catch { /* ignore */ }
        },
    );
}

function getSessionSnapshot() {
    return {
        userState: { ...userState, balanceObservedAt: { ...userState.balanceObservedAt } },
        serverTime: getServerTimeSec(),
        load: hosted ? hosted.load : getGatewayHealth(),
        heartbeatReplies: sessionHeartbeatReplies,
        scene: ranchSession.snapshot ? ranchSession.snapshot() : null,
    };
}

function getSessionTelemetry() {
    return { load: hosted ? hosted.load : getGatewayHealth(), heartbeatReplies: sessionHeartbeatReplies };
}

function activateHostedSession() { return hosted ? hosted.activate() : undefined; }
function detachHostedSession() {
    if (hosted) return hosted.release('detach');
    return cleanup();
}
function invalidateGameScene(reason = '游戏场景状态未知，需要重新登录') {
    if (hosted) {
        hosted.invalidate(reason);
        return;
    }
    const context = ws;
    if (!context) return;
    try { context.terminate(); } catch { /* ignore */ }
}
async function loginGameScene(globalSceneId) {
    const id = Number(globalSceneId) === 2 ? 2 : 1;
    const protocol = require('../services/ranch-protocol').createRanchProtocol();
    const body = protocol.encode('PlayerSceneLogin', { global_scene_id: id });
    const { body: replyBody } = await sendMsgAsync('gamepb.globalscenepb.GlobalSceneService', 'PlayerSceneLogin', body, 20000, { priority: 'foreground' });
    const reply = protocol.decode('PlayerSceneLogin', replyBody);
    if (!reply || Number(reply.global_scene_id) !== id) throw new Error('游戏场景登录回包不完整');
    if (userState) userState.globalSceneId = id;
    return reply;
}

module.exports = {
    setRawMessageHook,
    ingestFrame,
    connect, reconnect, cleanup, stopNetwork, getWs, isConnected,
    sendMsg, sendMsgAsync,
    getUserState,
    getWsErrorState,
    getGatewayHealth,
    getMemoryDiagnostics,
    isGatewayHealthyForBusiness,
    isGatewayIdleForLowPriority,
    waitForGatewayIdle,
    getAceStatus,
    buildLoginDeviceInfo,
    buildLoginBody,
    usesPlayerLogin,
    buildHeartbeatBody,
    buildWebSocketHeaders,
    buildTsdkDeviceInfo,
    resolveDeviceFingerprint,
    extractServerClientVersion,
    applyServerVersionInfo,
    networkEvents,
    handleMessage,
    configureHostedSession,
    getSessionSnapshot,
    getSessionTelemetry,
    activateHostedSession,
    detachHostedSession,
    invalidateGameScene,
    loginGameScene,
};
