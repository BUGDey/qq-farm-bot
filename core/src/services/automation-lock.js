'use strict';

/**
 * 自动任务全局互斥锁。
 *
 * 背景：定时巡检（农场/好友/每日例行/活动领取）与后台"立即执行"按钮可能同时
 * 操作同一个账号，导致重复收获、重复领取、协议状态互相踩踏。
 *
 * 设计要点：
 * 1. 以账号为粒度串行（同一账号同一时刻只允许一个自动任务在跑）；
 * 2. 可重入：任务内部再次调用不会被自己卡死（AsyncLocalStorage 记录持有栈）；
 * 3. 等锁超时抛 AutomationBusyError（errorType=automation_busy），调用方按"本轮跳过"处理；
 * 4. 单任务超时向调用方报错，未结束的任务仍持锁，避免后台继续运行时并发发包；
 * 5. 心跳 / ACE / 只读查询不进这把锁（由调用方决定），避免影响实时性。
 */

const { AsyncLocalStorage } = require('async_hooks');
const { workDiagnostics, normalizeAutomationLabel, CAPS } = require('../runtime/work-diagnostics');

const DEFAULT_LOCK_TIMEOUT_MS = 120000;
const DEFAULT_TASK_TIMEOUT_MS = 180000;
const MAX_WAITING = 20;

class AutomationBusyError extends Error {
    constructor(message) {
        super(message || '上一轮自动任务尚未结束，本轮跳过');
        this.name = 'AutomationBusyError';
        this.errorType = 'automation_busy';
        this.code = 'AUTOMATION_BUSY';
    }
}

const heldStore = new AsyncLocalStorage();
const locks = new Map();
// 手动意图登记：auto 任务拿锁前检查，已有手动排队时主动让路；不抢占已持锁任务。
const manualIntents = new Map();
let diagnosticGeneration = 0;

function getAutomationLockDiagnostics() {
    const at = workDiagnostics.now(), active = [];
    let held = 0, waiting = 0, pending = 0, oldestWaitMs = 0;
    for (const lock of locks.values()) {
        waiting += lock.waiters.length;
        for (const waiter of lock.waiters) oldestWaitMs = Math.max(oldestWaitMs, at - waiter.queuedAt);
        if (!lock.locked) continue;
        held++;
        const entry = lock.diagnosticEntry;
        pending += entry?.pending.size || 0;
        if (active.length < CAPS.active) active.push({
            labelKey: entry?.labelKey || 'other', heldForMs: entry ? Math.max(0, at - entry.acquiredAt) : 0,
            pending: entry?.pending.size || 0, draining: !!entry?.callerTimedOut && (entry?.pending.size || 0) > 0,
            waiting: lock.waiters.length,
            oldestWaitMs: lock.waiters.reduce((max, waiter) => Math.max(max, at - waiter.queuedAt), 0),
        });
    }
    return { generation: diagnosticGeneration, held, pending, waiting, oldestWaitMs: Math.max(0, oldestWaitMs), active, truncated: Math.max(0, held - active.length) };
}
workDiagnostics.registerProvider('automation', getAutomationLockDiagnostics);

function resolveKey(options) {
    const explicit = options && (options.key || options.accountId);
    if (explicit) return String(explicit);
    return String(process.env.FARM_ACCOUNT_ID || 'default');
}

function getLock(key) {
    let lock = locks.get(key);
    if (!lock) {
        lock = { key, locked: false, waiters: [], current: null, lastHolder: null, totalRuns: 0, totalTimeouts: 0 };
        locks.set(key, lock);
    }
    return lock;
}

function takeTurn(lock, timeoutMs, name, requestGeneration, priority) {
    if (!lock.locked) {
        lock.locked = true;
        lock.current = name;
        return Promise.resolve();
    }
    if (lock.waiters.length >= MAX_WAITING) {
        if (requestGeneration === diagnosticGeneration) workDiagnostics.record('automation', name, 'queueFull');
        return Promise.reject(new AutomationBusyError(`自动任务排队过多（${lock.waiters.length}），本轮跳过`));
    }
    return new Promise((resolve, reject) => {
        const waiter = { resolve, timer: null, queuedAt: workDiagnostics.now(), priority };
        const finish = (fn, value) => {
            if (waiter.timer) {
                clearTimeout(waiter.timer);
                waiter.timer = null;
            }
            fn(value);
        };
        waiter.resolve = () => finish(resolve);
        // 超时值要先归一化再用：调用方可能没传 timeout（undefined/NaN），
        // 直接拿原值做文案会打出「超时（NaNs）」这种鬼话。
        const waitMs = Math.max(50, Number(timeoutMs) || DEFAULT_LOCK_TIMEOUT_MS);
        waiter.timer = setTimeout(() => {
            const index = lock.waiters.indexOf(waiter);
            if (index >= 0) lock.waiters.splice(index, 1);
            if (requestGeneration === diagnosticGeneration) {
                workDiagnostics.record('automation', name, 'waitTimeout');
                workDiagnostics.record('automation', name, 'waitMs', workDiagnostics.now() - waiter.queuedAt);
            }
            reject(new AutomationBusyError(`等待自动任务锁超时（${Math.round(waitMs / 1000)}s），本轮跳过`));
        }, waitMs);
        // 不阻止进程退出
        if (waiter.timer.unref) waiter.timer.unref();
        // 手动优先：只在入队时插到普通等待者前面；releaseTurn 的交接语义保持不变。
        if (priority === 'manual') {
            const firstNormal = lock.waiters.findIndex(w => w.priority !== 'manual');
            if (firstNormal >= 0) lock.waiters.splice(firstNormal, 0, waiter);
            else lock.waiters.push(waiter);
        }
        else lock.waiters.push(waiter);
    });
}

function releaseTurn(lock) {
    const next = lock.waiters.shift();
    if (next) {
        // 直接把持有权交给下一个等待者，避免"释放瞬间被新请求插队"
        lock.current = null;
        next.resolve();
        return;
    }
    lock.locked = false;
    lock.current = null;
}

function runWithTimeout(task, timeoutMs, name, entry) {
    const startedAt = workDiagnostics.now();
    const token = entry.diagnosticGeneration === diagnosticGeneration ? workDiagnostics.begin('automation', name, 'run', startedAt) : null;
    const running = Promise.resolve().then(task);
    entry.pending.add(running);
    workDiagnostics.update(entry.holdToken, { pending: entry.pending.size });
    const settled = failed => {
        entry.pending.delete(running);
        workDiagnostics.end(token);
        if (entry.diagnosticGeneration !== diagnosticGeneration) return;
        workDiagnostics.record('automation', name, 'runMs', workDiagnostics.now() - startedAt);
        if (failed) workDiagnostics.record('automation', name, 'failed');
        workDiagnostics.update(entry.holdToken, { pending: entry.pending.size });
    };
    running.then(() => settled(false), () => settled(true));
    const limit = Number(timeoutMs) || DEFAULT_TASK_TIMEOUT_MS;
    if (!Number.isFinite(limit) || limit <= 0) return running;
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (entry.diagnosticGeneration === diagnosticGeneration) {
                entry.callerTimedOut = true;
                workDiagnostics.record('automation', name, 'taskTimeout');
                workDiagnostics.update(entry.holdToken, { draining: true, pending: entry.pending.size });
            }
            reject(new Error(`自动任务 ${name} 执行超时（${Math.round(limit / 1000)}s）`));
        }, limit);
        if (timer.unref) timer.unref();
        running.then(value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        }).catch(err => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            });
    });
}

/**
 * 在全局互斥锁内执行一个自动任务。
 * @param {string} name 任务名（用于日志/诊断）
 * @param {() => Promise<any>|any} task 任务体
 * @param {{key?: string, accountId?: string, lockTimeoutMs?: number, taskTimeoutMs?: number, priority?: 'manual'}} [options]
 */
async function withAutomationLock(name, task, options = {}) {
    if (typeof task !== 'function') throw new TypeError('withAutomationLock 需要一个函数');
    const key = resolveKey(options);
    const label = String(name || 'automation');
    const requestedAt = workDiagnostics.now();
    const requestGeneration = diagnosticGeneration;
    workDiagnostics.record('automation', label, 'requested');
    const priority = options.priority === 'manual' ? 'manual' : 'normal';

    // 可重入：同一 async 调用链里已经持有该账号的锁。
    // 必须同时检查 active：锁释放后，原来的 async 上下文（例如任务里注册的定时器、
    // 尚未结束的 .finally 链）仍然能看到这份 Map，若只看 has(key) 就会误判成"重入"
    // 而绕过排队，导致两个任务同时操作同一账号。
    const held = heldStore.getStore();
    if (held && held.has(key) && held.get(key).active) {
        const entry = held.get(key);
        workDiagnostics.record('automation', label, 'reentrant');
        entry.depth += 1;
        try {
            return await runWithTimeout(task, options.taskTimeoutMs, label, entry);
        } finally {
            entry.depth -= 1;
        }
    }

    // 手动最高优先级：有手动意图登记时，新来的自动任务直接本轮让路（不排队、不抢占）。
    // 已经持锁的自动任务不会被中断；manual 以 priority 入队，当前任务释放后第一时间交接。
    if (priority !== 'manual' && hasManualIntent(key)) {
        if (requestGeneration === diagnosticGeneration) workDiagnostics.record('automation', label, 'manualYield');
        throw new AutomationBusyError('手动操作进行中，自动任务本轮让路');
    }

    const lock = getLock(key);
    await takeTurn(lock, options.lockTimeoutMs, label, requestGeneration, priority);

    const nextHeld = new Map(held || []);
    const acquiredAt = workDiagnostics.now();
    const entry = { depth: 1, name: label, active: true, pending: new Set(), labelKey: normalizeAutomationLabel(label),
        acquiredAt, callerTimedOut: false, diagnosticGeneration: requestGeneration,
        holdToken: requestGeneration === diagnosticGeneration ? workDiagnostics.begin('automation', label, 'hold', acquiredAt) : null };
    if (requestGeneration === diagnosticGeneration) {
        workDiagnostics.record('automation', label, 'acquired');
        workDiagnostics.record('automation', label, 'waitMs', acquiredAt - requestedAt);
    }
    lock.diagnosticEntry = entry;
    lock.current = label;
    nextHeld.set(key, entry);
    lock.totalRuns += 1;
    const startAt = Date.now();
    try {
        return await heldStore.run(nextHeld, () => runWithTimeout(task, options.taskTimeoutMs, label, entry));
    } catch (err) {
        if (err && /执行超时/.test(String(err.message || ''))) {
            lock.totalTimeouts += 1;
            try {
                console.warn(`[automation-lock] ${label} 超时，等待任务结束后释放账号锁（耗时 ${Date.now() - startAt}ms）`);
            } catch { /* 忽略日志异常 */ }
        }
        throw err;
    } finally {
        const release = () => {
            workDiagnostics.end(entry.holdToken);
            if (entry.diagnosticGeneration === diagnosticGeneration) workDiagnostics.record('automation', label, 'holdMs', workDiagnostics.now() - acquiredAt);
            if (lock.diagnosticEntry === entry) lock.diagnosticEntry = null;
            entry.active = false;
            releaseTurn(lock);
        };
        if (entry.pending.size === 0) release();
        else {
            // 超时只结束等待，不能取消 JS Promise。连同嵌套任务一起收尾后再交接锁。
            const drain = async () => {
                while (entry.pending.size > 0) await Promise.allSettled([...entry.pending]);
                release();
            };
            void drain();
        }
    }
}

/** 当前是否已有自动任务持有该账号的锁（用于调度器决定是否延后） */
function isAutomationBusy(accountId) {
    const key = String(accountId || process.env.FARM_ACCOUNT_ID || 'default');
    const lock = locks.get(key);
    return !!(lock && (lock.locked || lock.waiters.length > 0));
}

/**
 * 手动操作意图登记：网页上用户手动点击查询/比价时调用，auto 任务拿锁前据此让路。
 * 幂等计数，多次 begin/end 成对；超时兜底由调用方 finally 保证 end 一定被调用。
 */
function beginManualIntent(accountId) {
    const key = String(accountId || process.env.FARM_ACCOUNT_ID || 'default');
    manualIntents.set(key, (manualIntents.get(key) || 0) + 1);
}

function endManualIntent(accountId) {
    const key = String(accountId || process.env.FARM_ACCOUNT_ID || 'default');
    const next = (manualIntents.get(key) || 0) - 1;
    if (next > 0) manualIntents.set(key, next);
    else manualIntents.delete(key);
}

function hasManualIntent(accountId) {
    const key = String(accountId || process.env.FARM_ACCOUNT_ID || 'default');
    return (manualIntents.get(key) || 0) > 0;
}

/** 诊断快照：后台可展示"当前在跑什么、排队几个" */
function getAutomationLockStats() {
    const result = [];
    for (const lock of locks.values()) {
        result.push({
            accountId: lock.key,
            locked: lock.locked,
            current: lock.current,
            waiting: lock.waiters.length,
            totalRuns: lock.totalRuns,
            totalTimeouts: lock.totalTimeouts
        });
    }
    return result;
}

/** 测试用：清空全部锁状态 */
function resetAutomationLocks() {
    diagnosticGeneration++;
    workDiagnostics.clearActive('automation');
    locks.clear();
    manualIntents.clear();
}

module.exports = {
    AutomationBusyError,
    withAutomationLock,
    // Fire-and-forget work must queue independently, never borrow its creator's lease.
    detachedAutomation: task => heldStore.exit(task),
    isAutomationBusy,
    beginManualIntent,
    endManualIntent,
    hasManualIntent,
    getAutomationLockStats,
    getAutomationLockDiagnostics,
    resetAutomationLocks,
    DEFAULT_LOCK_TIMEOUT_MS,
    DEFAULT_TASK_TIMEOUT_MS,
    MAX_WAITING
};
