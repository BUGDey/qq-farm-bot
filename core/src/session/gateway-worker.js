'use strict';

/**
 * 会话宿主的账号工作线程：唯一持有真实游戏 WebSocket 的地方。
 * 后端 worker 只通过宿主的本地 IPC 附着，后端更新/重启时本线程不退出，游戏连接因此不断。
 * 由 core/src/session/host.js 以 worker_threads 启动（env FARM_GATEWAY_WORKER=1）。
 */
const { parentPort, threadId } = require('node:worker_threads');
const { readThreadMemory } = require('../runtime/memory-diagnostics');
const { getDiagnosticIdentity } = require('../runtime/diagnostic-identity');
const network = require('../utils/network');
const { ranchSession } = require('../services/ranch-session');
const { loadProto, types } = require('../utils/proto');
const { updateRuntimeConfig } = require('../config/config');
const { wireError } = require('./ipc');

const port = parentPort;
let epoch = 0;
let bound = false;
let sceneUncertain = false;
let visit; // { method, gid }
let heartbeatReplies = 0;
const jobs = new Map(); // id -> { cancelled, deny, allow }
const inFlight = new Set();
const released = () => new Error('此后端已释放会话');

function event(name, data) { port.postMessage({ event: name, data }); }
function telemetry() {
    event('telemetry', { load: network.getGatewayHealth(), heartbeatReplies });
}

network.networkEvents.on('sessionTelemetry', () => { heartbeatReplies += 1; telemetry(); });
network.networkEvents.on('sessionNotify', buf => event('notify', Buffer.from(buf).toString('base64')));
// Preserve HTTP handshake failures (notably expired Code / 400) for the backend
// worker's existing Code refresh path before the subsequent disconnect event.
network.networkEvents.on('ws_error', data => event('ws_error', data));
network.networkEvents.on('disconnect', data => event('disconnected', {
    source: (data && data.source) || 'network',
    reason: (data && data.reason) || (data && data.code != null ? `连接关闭(${data.code})` : '游戏连接已断开'),
    code: data && data.code,
}));
network.networkEvents.on('kickout', data => {
    event('kickout', data);
    event('disconnected', { source: 'kickout', reason: data && data.reason });
});

async function open(config) {
    updateRuntimeConfig({
        platform: config.platform,
        serverUrl: config.systemServerUrl,
        timeZone: config.systemTimeZone,
        clientVersion: config.systemClientVersion,
        wxClientVersion: config.systemWxClientVersion,
        deviceInfo: config.systemDeviceInfo,
    });
    await loadProto();
    await new Promise((resolve, reject) => {
        let done = false;
        const onDisconnect = data => {
            if (done) return;
            done = true;
            reject(new Error((data && data.reason) || '游戏连接已断开'));
        };
        network.networkEvents.once('disconnect', onDisconnect);
        network.connect(config.code, () => {
            if (done) return;
            done = true;
            network.networkEvents.off('disconnect', onDisconnect);
            resolve();
        });
    });
    event('online', {});
    return network.getSessionSnapshot();
}

async function request(id, owner, params) {
    const job = { cancelled: false };
    jobs.set(id, job);
    const { service, method } = params;
    const body = Buffer.from(params.body, 'base64');
    // 只有仍被当前后端持有、且 epoch 未变的请求才允许真正发到服务器。
    const beforeSend = () => (bound && epoch === owner && !job.cancelled ? null : released());
    const scene = service === 'gamepb.globalscenepb.GlobalSceneService' && method === 'PlayerSceneLogin';
    const visiting = service === 'gamepb.visitpb.VisitService';
    const enterType = visiting && method === 'Enter' ? types.VisitEnterRequest
        : visiting && method === 'EnterHomestead' ? (types.RanchEnterHomesteadRequest || null)
            : null;
    let entry;
    if (enterType) {
        try { entry = { method, gid: String(enterType.decode(body).host_gid) }; } catch { /* ignore */ }
    }
    const previousVisit = visit;
    const previousSceneUncertain = sceneUncertain;
    let sent = false;
    const options = {
        ...(params.options || {}),
        isCancelled: () => !bound || epoch !== owner || job.cancelled,
        prepareSend: params.guarded ? async () => {
            const blocked = beforeSend();
            if (blocked) throw blocked;
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('后端未确认发送')), 1500);
                job.allow = () => { clearTimeout(timer); resolve(); };
                job.deny = err => { clearTimeout(timer); reject(err); };
                port.postMessage({ id, prepare: true });
            });
        } : undefined,
        onSent: () => {
            sent = true;
            if (entry) visit = entry;
            if (scene) sceneUncertain = true;
        },
    };
    try {
        // 本项目 sendMsgAsync 签名为 (service, method, body, timeout, options)
        const timeout = Number(params.options && params.options.timeoutMs) || 20000;
        const send = () => network.sendMsgAsync(service, method, body, timeout, options);
        // Only ranch daily-share RPCs carry this internal hint; other shares keep their default scene.
        const ranchShare = service === 'gamepb.sharepb.ShareService'
            && ['CheckCanShare', 'ReportShare', 'ClaimShareReward'].includes(method) && options.scene === 'ranch';
        const reply = await (ranchShare ? ranchSession.inRanch(send) : send());
        telemetry();
        if (scene) {
            try {
                const protocol = require('../services/ranch-protocol').createRanchProtocol();
                const replyObj = protocol.decode('PlayerSceneLogin', reply.body);
                const requested = protocol.decode('PlayerSceneLogin', body);
                if (replyObj.global_scene_id !== requested.global_scene_id) {
                    throw new Error('场景登录回包与目标不一致');
                }
                if (network.getUserState()) network.getUserState().globalSceneId = Number(requested.global_scene_id);
                sceneUncertain = false;
            } catch (err) {
                if (err.message === '场景登录回包与目标不一致') throw err;
                // 解码能力缺失时不影响主流程，只保留 sceneUncertain 标记
            }
        }
        if (visiting && (method === 'Leave' || method === 'LeaveHomestead')) visit = undefined;
        return { body: Buffer.from(reply.body).toString('base64'), meta: reply.meta };
    } catch (err) {
        if (sent && err && err.name === 'GatewayError') {
            if (entry && visit === entry) visit = previousVisit;
            if (scene) sceneUncertain = previousSceneUncertain;
        }
        throw err;
    } finally {
        jobs.delete(id);
        telemetry();
    }
}

async function resume(owner) {
    // 等待旧后端已发出的请求全部结算；新后端不重放这些业务操作。
    await Promise.allSettled([...inFlight]);
    const check = () => { if (!bound || epoch !== owner) throw released(); };
    check();
    if (visit) {
        const ranch = visit.method === 'EnterHomestead';
        const Type = ranch ? types.RanchLeaveHomesteadRequest : types.VisitLeaveRequest;
        if (Type) {
            try {
                const body = Type.encode(Type.fromObject({ host_gid: visit.gid })).finish();
                await network.sendMsgAsync('gamepb.visitpb.VisitService', ranch ? 'LeaveHomestead' : 'Leave', body, 20000);
                visit = undefined;
            } catch { /* 离开失败不阻断交接 */ }
        } else {
            visit = undefined;
        }
    }
    check();
    if (sceneUncertain || !network.getUserState().globalSceneId || Number(network.getUserState().globalSceneId) !== 1) {
        try { await network.loginGameScene(1); sceneUncertain = false; } catch { /* 下一轮业务会重试 */ }
    }
    check();
    return network.getSessionSnapshot();
}

port.on('message', message => {
    const { op, id, params } = message;
    if (op === 'memoryDiagnostics') {
        // Bypass request/resume, inFlight and scene locks, including during handover.
        const sampleStartedAt = Date.now();
        const result = { schemaVersion: 3, role: 'gateway', threadId, sampleStartedAt,
            jobs: jobs.size, inFlight: inFlight.size, partial: false, componentErrors: [] };
        for (const [component, read] of [['memory', () => readThreadMemory()], ['network', () => network.getMemoryDiagnostics()], ['diagnosticIdentity', getDiagnosticIdentity]]) {
            try { result[component] = read(); }
            catch {
                result[component] = null; result.partial = true;
                result.componentErrors.push({ component: component === 'diagnosticIdentity' ? 'identity' : component, code: 'LOCAL_COLLECTION_UNAVAILABLE' });
            }
        }
        result.sampleCompletedAt = Date.now();
        result.durationMs = Math.max(0, result.sampleCompletedAt - sampleStartedAt);
        port.postMessage({ id, ok: true, result });
        return;
    }
    if (op === 'bind' || op === 'unbind') {
        epoch = Number(message.epoch) || 0;
        bound = op === 'bind';
        for (const job of jobs.values()) { job.cancelled = true; job.deny && job.deny(released()); }
        return;
    }
    if (op === 'decision' || op === 'cancel') {
        if (Number(message.epoch) !== epoch) return;
        const job = jobs.get(id);
        if (job && op === 'decision' && message.ok) job.allow && job.allow();
        else if (job) { job.cancelled = true; job.deny && job.deny(new Error((message.error && message.error.message) || '请求已取消')); }
        return;
    }
    const task = op === 'open' ? open(params)
        : op === 'resume' ? resume(Number(message.epoch))
            : request(id, Number(message.epoch), params);
    if (op === 'request' || op === 'resume') inFlight.add(task);
    void task.then(
        result => port.postMessage({ id, ok: true, result }),
        err => port.postMessage({ id, ok: false, error: wireError(err) }),
    ).finally(() => inFlight.delete(task));
});
