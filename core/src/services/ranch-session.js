/** Account-wide scene executor. A lease covers a complete business transaction, not one RPC. */
const { AsyncLocalStorage } = require('node:async_hooks');
const { workDiagnostics, normalizeWorkLabel } = require('../runtime/work-diagnostics');
function createRanchSession({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    minDwellMs = 15000, maxWaitMs = 30000, batchBudgetMs = 10000, maxQueued = 100,
    queueTimeoutMs = 40000, manualQueueTimeoutMs = 20000, diagnostics = workDiagnostics } = {}) {
    const context = new AsyncLocalStorage();
    let suspended = false;
    let epoch = 0, active = null, scene = null, enteredAt = 0, wake = null;
    let transition = async () => {}, onEvent = () => {}, retryAt = 0;
    const retryByScene = new Map();
    const blockedScenes = new Map();
    const pending = [];
    const keyed = new Map();
    const counts = { transitions: 0, transitionFailed: 0, failures: 0, overruns: 0, queueTimeouts: 0, queueFull: 0, cancelled: 0 };
    const diag = (method, ...args) => { try { return diagnostics?.[method]?.(...args); } catch { return null; } };
    const record = (label, field, elapsed) => diag('record', 'scene', label, field, elapsed);
    const cancelled = () => Object.assign(new Error('账号连接已重置或场景事务已结束，旧请求已取消'), { code: 'SCENE_CANCELLED' });
    // 排队超时必须在网关断开之前返回可读错误，不能让请求一直挂在队列里等到反代 524。
    const queueTimeout = (item, limit) => Object.assign(
        new Error(`${item.scene === 'ranch' ? '牧场' : '农场'}场景排队超过 ${Math.round(limit / 1000)} 秒仍未开始执行，本次操作未提交，请稍后重试`),
        { code: 'SCENE_QUEUE_TIMEOUT', scene: item.scene, waitedMs: now() - item.queuedAt });
    function assertAllowed() {
        const lease = context.getStore();
        if (suspended) throw new Error('账号场景调度已停止，等待重新登录');
        if (lease && (lease.epoch !== epoch || lease.closed)) throw cancelled();
        if (lease?.invalid) throw lease.entryFailed && lease.failure ? lease.failure : cancelled();
    }
    function invalidate() { scene = null; if (active) active.prepared = false; }
    function clearWake() { if (wake !== null) clearTimer(wake); wake = null; }
    function choose() {
        const first = pending.find(item => now() - item.queuedAt >= maxWaitMs) || pending.find(item => item.manual) || pending[0];
        if (!first || first.manual || first.scene === 'neutral' || scene === null || first.scene === scene) return first;
        const age = now() - first.queuedAt;
        if (age >= maxWaitMs || now() - enteredAt >= minDwellMs) return first;
        const same = pending.find(item => item.scene === scene);
        if (same) return same;
        const wait = Math.max(1, Math.min(minDwellMs - (now() - enteredAt), maxWaitMs - age));
        wake = setTimer(() => { wake = null; pump(); }, wait);
        return null;
    }
    function pump() {
        if (active) return;
        clearWake();
        const item = choose();
        if (!item) return;
        pending.splice(pending.indexOf(item), 1);
        if (item.timer !== null) { clearTimer(item.timer); item.timer = null; }
        const lease = { scene: item.scene, epoch: item.epoch, closed: false, invalid: false,
            prepared: false, visiting: false, requests: Promise.resolve(), startedAt: now(),
            labelKey: item.labelKey, manual: item.manual, rpcQueued: 0, rpcRunning: false, draining: false };
        record(item.labelKey, 'started');
        record(item.labelKey, 'queueWaitMs', lease.startedAt - item.queuedAt);
        lease.diagnosticToken = diag('begin', 'scene', item.labelKey, 'lease', lease.startedAt);
        active = lease;
        context.run(lease, async () => {
            let result, error;
            try { assertAllowed(); result = await item.fn(); }
            catch (err) { error = err; }
            // Drain even accidentally unawaited RPCs before another lease can acquire the connection.
            lease.draining = lease.rpcRunning || lease.rpcQueued > 0;
            diag('update', lease.diagnosticToken, { draining: lease.draining, pending: lease.rpcQueued + (lease.rpcRunning ? 1 : 0) });
            await lease.requests.catch(() => {});
            if (lease.epoch !== epoch) error = cancelled();
            if (lease.epoch === epoch && (lease.visiting || (lease.invalid && !lease.preserveScene))) invalidate();
            if (!error && lease.failure) error = lease.failure;
            lease.closed = true;
            diag('end', lease.diagnosticToken);
            if (lease.epoch === epoch) {
                record(lease.labelKey, 'leaseRunMs', now() - lease.startedAt);
                if (error) { counts.failures++; record(lease.labelKey, 'failed'); }
                if (now() - lease.startedAt > batchBudgetMs) { counts.overruns++; record(lease.labelKey, 'overrun'); }
            }
            if (now() - lease.startedAt > batchBudgetMs) onEvent('batch_overrun', { scene: lease.scene, elapsedMs: now() - lease.startedAt });
            active = null;
            if (item.key && keyed.get(item.key) === item.promise) keyed.delete(item.key);
            if (error) item.reject(error); else item.resolve(result);
            pump();
        }).catch(err => { onEvent('executor_error', { message: err.message }); });
    }
    function inScene(target, fn, options = {}) {
        assertAllowed();
        const lease = context.getStore();
        if (lease) {
            if (lease.scene !== target) return Promise.reject(new Error('禁止在场景事务中嵌套切换场景'));
            return fn();
        }
        const key = options.key ? `${target}:${options.key}` : null;
        const labelKey = normalizeWorkLabel('scene', options.label || options.key);
        if (key && keyed.has(key)) { record(labelKey, 'coalesced'); return keyed.get(key); }
        if (pending.length >= maxQueued) { counts.queueFull++; record(labelKey, 'queueFull'); return Promise.reject(new Error('账号场景任务队列已满')); }
        let resolve, reject;
        const promise = new Promise((a, b) => { resolve = a; reject = b; });
        if (key) keyed.set(key, promise);
        const limit = options.manual ? manualQueueTimeoutMs : queueTimeoutMs;
        const item = { scene: target, fn, epoch, queuedAt: now(), manual: !!options.manual, key, promise, resolve, reject, timer: null, labelKey };
        record(labelKey, 'queued');
        // 定时器可能被上层合并触发，必须按真实等待时长复核，早触发时重新挂表而不是提前失败。
        const arm = () => {
            if (limit <= 0) return;
            item.timer = setTimer(() => {
                item.timer = null;
                const at = pending.indexOf(item);
                if (at < 0) return;
                const elapsed = now() - item.queuedAt;
                if (elapsed < limit) { arm(); return; }
                pending.splice(at, 1);
                if (item.key && keyed.get(item.key) === item.promise) keyed.delete(item.key);
                counts.queueTimeouts++; record(item.labelKey, 'queueTimeout'); record(item.labelKey, 'queueWaitMs', elapsed);
                reject(queueTimeout(item, limit));
                clearWake(); pump();
            }, Math.max(1, limit - (now() - item.queuedAt)));
        };
        arm();
        pending.push(item);
        pump();
        return promise;
    }
    async function prepare(lease) {
        assertAllowed();
        if (lease.prepared) return;
        if (lease.scene === 'neutral') { lease.prepared = true; return; }
        if (scene !== lease.scene) {
            const backoff = retryByScene.get(lease.scene);
            const blocked = blockedScenes.get(lease.scene);
            if (blocked || now() < (backoff?.retryAt || 0)) {
                const error = blocked || Object.assign(new Error(`${lease.scene === 'ranch' ? '牧场' : '农场'}场景切换失败退避中，暂不执行业务请求`), { code: 'SCENE_BACKOFF' });
                lease.invalid = true; lease.entryFailed = true; lease.preserveScene = true; lease.failure = error; throw error;
            }
            const transitionAt = now();
            const transitionToken = diag('begin', 'scene', lease.labelKey, 'transition', transitionAt);
            counts.transitions++; record(lease.labelKey, 'transitions');
            try {
                await transition(lease.scene);
                assertAllowed();
                scene = lease.scene; enteredAt = now();
                retryByScene.delete(lease.scene);
                retryAt = Math.max(0, ...[...retryByScene.values()].map(b => b.retryAt));
                onEvent('scene_enter', { scene });
            } catch (err) {
                if (lease.epoch !== epoch) throw cancelled();
                counts.transitionFailed++; record(lease.labelKey, 'transitionFailed');
                lease.invalid = true; lease.entryFailed = true; lease.failure = err;
                // An explicit refusal/local capability check does not change the server scene.
                lease.preserveScene = /1045002/.test(`${err.code} ${err.message}`) || ['SCENE_LOCKED', 'SCENE_LOGIN_UNSUPPORTED'].includes(err.code);
                if (!lease.preserveScene) invalidate();
                if (lease.preserveScene) blockedScenes.set(lease.scene, err);
                else {
                    const count = retryByScene.get(lease.scene)?.failures || 0;
                    retryByScene.set(lease.scene, { retryAt: now() + Math.min(60000, 5000 * 2 ** Math.min(count, 4)), failures: count + 1 });
                }
                retryAt = Math.max(0, ...[...retryByScene.values()].map(b => b.retryAt));
                throw err;
            } finally {
                diag('end', transitionToken);
                if (lease.epoch === epoch) record(lease.labelKey, 'sceneTransitionMs', now() - transitionAt);
            }
        }
        lease.prepared = true;
    }
    async function run(service, method, fn) {
        // Connection-global heartbeat/ACE may run alongside a business transaction.
        if (service === 'gamepb.acepb.AceService' || (service === 'gamepb.userpb.UserService' && method === 'Heartbeat')) return context.exit(fn);
        assertAllowed();
        const lease = context.getStore();
        if (!lease) return inScene(service === 'gamepb.acepb.AceService' ? 'neutral' : 'farm', () => run(service, method, fn));
        const queuedAt = now();
        lease.rpcQueued++;
        const task = lease.requests.then(async () => {
            lease.rpcQueued--; lease.rpcRunning = true;
            if (lease.epoch === epoch) record(lease.labelKey, 'rpcQueueWaitMs', now() - queuedAt);
            try {
                await prepare(lease);
                assertAllowed();
                const visit = /VisitService$/.test(service);
                // A failed visit can also have changed server state; fail closed until re-entry.
                if (visit && ['Enter', 'EnterHomestead'].includes(method)) lease.visiting = true;
                try {
                    const result = await fn();
                    assertAllowed();
                    if (visit && ['Leave', 'LeaveHomestead'].includes(method)) lease.visiting = false;
                    return result;
                } catch (err) {
                    if (visit || /1045108|REQUEST_TIMEOUT|ENCODE_TIMEOUT|CONNECTION_CLOSED/.test(`${err.code} ${err.message}`)) {
                        lease.invalid = true; lease.failure = err; invalidate();
                    }
                    throw err;
                }
            } finally { lease.rpcRunning = false; }
        });
        lease.requests = task.catch(() => {});
        return task;
    }
    function diagnosticSnapshot() {
        const at = now(), current = active?.epoch === epoch ? active : null;
        return { scene, epoch, suspended, activeScene: current?.scene || null,
            active: current ? { labelKey: current.labelKey, scene: current.scene, ageMs: Math.max(0, at - current.startedAt), manual: current.manual,
                rpcQueued: current.rpcQueued, rpcRunning: current.rpcRunning, draining: current.draining } : null,
            queued: pending.length, oldestWaitMs: pending.reduce((max, item) => Math.max(max, at - item.queuedAt), 0),
            staleDraining: !!active && active.epoch !== epoch, ...counts };
    }
    return {
        assertAllowed, run, adoptScene: target => { scene = target; enteredAt = now(); }, getEpoch: () => epoch,
        inFarm: (fn, options) => inScene('farm', fn, options),
        inRanch: (fn, options) => inScene('ranch', fn, options),
        detached: fn => context.exit(fn),
        configure: options => { transition = options.transition || transition; onEvent = options.onEvent || onEvent; },
        shouldYield: () => {
            const lease = context.getStore();
            return !!lease && pending.some(item => item.scene !== lease.scene)
                && (now() - lease.startedAt >= batchBudgetMs || pending.some(item => item.manual || now() - item.queuedAt >= maxWaitMs));
        },
        snapshot: () => ({ scene, epoch, suspended, activeScene: active?.scene || null, queued: pending.length, retryAt, blockedScenes: [...blockedScenes.keys()] }),
        diagnostics: diagnosticSnapshot,
        // 当前异步上下文是否就在正在执行的那个场景事务里（后台补数据的让路判断需要区分）
        insideActiveScene: () => {
            const lease = context.getStore();
            return !!lease && !!active && lease.scene === active.scene;
        },
        suspend: () => { suspended = true; },
        resume: () => { suspended = false; },
        reset: () => {
            epoch++; scene = null; retryAt = 0; retryByScene.clear(); blockedScenes.clear(); clearWake();
            for (const item of pending.splice(0)) {
                if (item.timer !== null) { clearTimer(item.timer); item.timer = null; }
                counts.cancelled++; record(item.labelKey, 'cancelled'); record(item.labelKey, 'queueWaitMs', now() - item.queuedAt);
                item.reject(cancelled());
            }
            keyed.clear();
            if (active) { active.invalid = true; diag('end', active.diagnosticToken); }
        },
    };
}
const ranchSession = createRanchSession();
workDiagnostics.registerProvider('scene', () => ranchSession.diagnostics());
module.exports = { createRanchSession, ranchSession };
