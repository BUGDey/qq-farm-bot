const { fork } = require('node:child_process');
const path = require('node:path');
const process = require('node:process');
const { Worker } = require('node:worker_threads');
const store = require('../models/store');
const { getRuntimeConfig, updateRuntimeConfig } = require('../config/config');
const { sendPushooMessage, sendSmtpEmail } = require('../services/push');
const { MiniProgramLoginSession } = require('../services/qrlogin');
const { createAutoCodeRefreshService } = require('./auto-code-refresh');
const { createDataProvider } = require('./data-provider');
const { createReloginReminderService } = require('./relogin-reminder');
const { createRuntimeState } = require('./runtime-state');
const { createWorkerManager } = require('./worker-manager');
const { resourcePolicy } = require('./resource-policy');
const { listHostedSessions, findAccountSession } = require('../session/ipc');

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/**
 * 首页「已运行」以账号首次登录成功的时间为锚点。
 * 自动刷新 Code 会重启 worker 进程，worker 自己的 uptime 会归零，
 * 这里用持久化的 loginSince 还原成累计时长，避免刷新后时长跳回 0。
 */
function applySessionUptime(accountId, status) {
    if (!status || typeof status !== 'object') return status;
    if (typeof store.getAccountLoginSince !== 'function') return status;
    const connection = status.connection && typeof status.connection === 'object' ? status.connection : null;
    const connected = status.connected === true || (connection && connection.connected === true);
    if (!connected) return status;

    const workerUptimeSec = Math.max(0, Number(status.uptime) || 0);
    let since = Number(store.getAccountLoginSince(accountId)) || 0;
    if (!since) {
        // 首次观测到登录成功：锚点取「此刻」。
        // 不要用 worker 上报的 uptime 反推起点——锚点被清（手动启动/掉线/被踢）时，
        // worker 可能还是上一个会话的进程，反推会把旧时长又接回去，看起来就是「时间跳一下」。
        const anchor = Date.now();
        since = Number(store.markAccountLogin(accountId, anchor)) || anchor;
    }
    // 只用锚点计算：锚点被清（手动启动/掉线/被踢）后从头计，不会被 worker 进程的旧时长拉回去
    let totalSec = Math.floor((Date.now() - since) / 1000);
    if (!Number.isFinite(totalSec) || totalSec < 0) totalSec = 0;
    // uptime：累计运行时长（展示用）；sessionUptime：本次进程运行时长（算效率用，重启后从 0 开始）
    return { ...status, uptime: Math.max(0, totalSec), sessionUptime: workerUptimeSec };
}

/** 操作类型键列表 */
const OPERATION_KEYS = [
    'harvest', 'water', 'weed', 'bug', 'farming', 'fertilize', 'plant',
    'steal', 'helpWater', 'helpWeed', 'helpBug',
    'taskClaim', 'sell', 'upgrade', 'tongQiGift'
];

// Keep real requests in flight until settlement, even after the reader deadline.
const diagnosticCollections = new WeakMap();
async function collectRuntimeDiagnostics({ workers, callWorkerApi, readThreadMemory, collectSystem, collectHost, mapLimited,
    dataProvider, workerManager, globalLogs, accountLogs, runtimeMode, hostState = {},
    identity = () => require('./diagnostic-identity').getDiagnosticIdentity(), now = Date.now,
    monotonicNow = () => require('node:perf_hooks').performance.now(), deadlineMs = 8000, workerTimeoutMs = 2000 }) {
    const sampleStartedAt = now();
    const started = monotonicNow();
    const realNow = () => require('node:perf_hooks').performance.now();
    const deadline = realNow() + deadlineMs;
    let state = diagnosticCollections.get(workers);
    if (!state) { state = { components: new Map(), workers: new Map() }; diagnosticCollections.set(workers, state); }
    const remaining = () => Math.max(0, deadline - realNow());
    const wait = (promise, ms, reason) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Object.assign(new Error(reason), { diagnosticReason: reason })), Math.max(1, ms));
        promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
    const componentErrors = [];
    const entries = Object.entries(workers);
    const read = async (component, fn) => {
        try {
            if (!remaining()) throw Object.assign(new Error('deadline'), { diagnosticReason: 'collection_deadline' });
            if (state.components.has(component)) throw Object.assign(new Error('in flight'), { diagnosticReason: 'collection_in_flight' });
            const probe = Promise.resolve().then(fn);
            state.components.set(component, probe);
            const cleanup = () => { if (state.components.get(component) === probe) state.components.delete(component); };
            probe.then(cleanup, cleanup);
            const value = await wait(probe, remaining(), 'collection_deadline');
            if (value == null) throw new Error('diagnostic component unavailable');
            return value;
        }
        catch (error) {
            componentErrors.push({ component, code: 'LOCAL_COLLECTION_UNAVAILABLE', reason: error.diagnosticReason || 'unavailable' });
            return null;
        }
    };
    const mainPromise = read('main', () => readThreadMemory({ includeRss: true }));
    const identityPromise = read('identity', identity);
    const localCountsPromise = read('dataProvider', () => dataProvider.getLocalDiagnosticCounts?.() ?? null);
    const managerPromise = read('workerManager', () => workerManager.getDiagnosticState?.() ?? null);
    // Start all remote/local probes together: a slow host must not shift worker
    // windows by seconds, nor should one component erase the remaining evidence.
    const systemPromise = read('system', collectSystem);
    const hostPromise = collectHost ? read('host', collectHost) : Promise.resolve({ enabled: false });
    const workerPromise = mapLimited(entries, 4, async ([accountId, worker]) => {
        const requestStartedAt = now();
        const requestStart = monotonicNow();
        const base = { accountId, generation: worker.generation,
            runtimeMode: runtimeMode === 'fork' ? 'fork' : 'thread',
            pendingRequests: worker.requests ? worker.requests.size : 0,
            sampleStartedAt: requestStartedAt, queueWaitMs: Math.max(0, requestStart - started) };
        const finish = result => ({ ...result, sampleCompletedAt: now(),
            durationMs: Math.max(0, monotonicNow() - requestStart), requestLatencyMs: Math.max(0, monotonicNow() - requestStart) });
        if (worker.stopping) return finish({ ...base, partial: true, reason: 'stopping', errorCode: 'DIAGNOSTIC_STOPPING' });
        const partial = reason => finish({ ...base, partial: true, reason, errorCode: 'DIAGNOSTIC_' + reason.toUpperCase() });
        if (!remaining()) return partial('collection_deadline');
        if (state.workers.has(worker)) return partial('collection_in_flight');
        if (state.workers.size >= 4) return partial('collection_busy');
        try {
            const timeoutMs = Math.max(1, Math.min(workerTimeoutMs, remaining()));
            const probe = Promise.resolve().then(() => callWorkerApi(accountId, 'getMemoryDiagnostics', { _timeoutMs: timeoutMs }));
            state.workers.set(worker, probe);
            const cleanup = () => { if (state.workers.get(worker) === probe) state.workers.delete(worker); };
            probe.then(cleanup, cleanup);
            const result = await wait(probe, timeoutMs, timeoutMs < workerTimeoutMs ? 'collection_deadline' : 'worker_timeout');
            if (workers[accountId] !== worker) return finish({ ...base, partial: true, reason: 'worker_replaced',
                observedGeneration: workers[accountId]?.generation ?? null, errorCode: 'DIAGNOSTIC_WORKER_REPLACED' });
            if (!result || typeof result !== 'object') return finish({ ...base, partial: true, reason: 'unsupported', errorCode: 'DIAGNOSTIC_UNSUPPORTED' });
            const componentErrors = (Array.isArray(result.componentErrors) ? result.componentErrors : []).slice(0, 12)
                .filter(error => error && ['memory', 'network', 'work', 'scene', 'runtime', 'caches', 'schedulers'].includes(error.component))
                .map(error => ({ component: error.component, code: 'LOCAL_COLLECTION_UNAVAILABLE' }));
            if (!result.memory && !componentErrors.some(error => error.component === 'memory')) componentErrors.push({ component: 'memory', code: 'LOCAL_COLLECTION_UNAVAILABLE' });
            const collection = Object.fromEntries(['sampleStartedAt', 'sampleCompletedAt', 'durationMs']
                .map(key => [key, Number.isFinite(result[key]) && result[key] >= 0 ? result[key] : null]));
            return finish({ ...result, ...base, collection, partial: result.partial === true || componentErrors.length > 0,
                componentErrors, errorCode: componentErrors.length ? 'DIAGNOSTIC_COMPONENT_UNAVAILABLE' : null });
        } catch (error) {
            if (error.diagnosticReason) return partial(error.diagnosticReason);
            const details = require('../session/ipc').diagnosticError(error);
            return finish({ ...base, partial: true, ...details });
        }
    });
    let [system, host, workerSamples, main, diagnosticIdentity, localCounts, manager] = await Promise.all([systemPromise, hostPromise, workerPromise, mainPromise, identityPromise, localCountsPromise, managerPromise]);
    if (!system) system = { partial: true, reason: 'unavailable', errorCode: 'DIAGNOSTIC_COMPONENT_UNAVAILABLE' };
    if (!host) host = { partial: true, reason: 'unavailable', errorCode: 'DIAGNOSTIC_COMPONENT_UNAVAILABLE', main: null, counts: null, sessions: [] };
    if (host.hostInstanceId) {
        host = { ...host, previousHostInstanceId: hostState.instanceId || null,
            hostChanged: Boolean(hostState.instanceId && hostState.instanceId !== host.hostInstanceId) };
        hostState.instanceId = host.hostInstanceId;
    }
    const sampleCompletedAt = now();
    return { sampleStartedAt, sampleCompletedAt, durationMs: Math.max(0, monotonicNow() - started),
        partial: componentErrors.length > 0 || workerSamples.some(item => item.partial) || host.partial === true || system.partial === true,
        componentErrors,
        sampling: { deadlineMs, deadlineReached: remaining() <= 0, inFlightWorkers: state.workers.size, workerConcurrency: 4, workerTimeoutMs, hostTimeoutMs: collectHost ? 5000 : null,
            expectedWorkers: entries.length, completedWorkers: workerSamples.filter(row => row.memory).length,
            partialWorkers: workerSamples.filter(row => row.partial).length },
        backend: { role: 'backend', diagnosticIdentity, main, system, workers: workerSamples, manager, localCounts,
            counts: { workers: entries.length, globalLogs: globalLogs.length, accountLogs: accountLogs.length } }, host };
}

/**
 * 创建运行时引擎
 * @param {object} options
 * @param {object} options.processRef - process 引用
 * @param {string} options.mainEntryPath - 主入口文件路径
 * @param {string} options.workerScriptPath - Worker 脚本路径
 * @param {string} options.runtimeMode - 运行模式 'thread' | 'fork'
 * @param {Function} options.onStatusSync - 状态同步回调
 * @param {Function} options.onLog - 日志回调
 * @param {Function} options.onAccountLog - 账号日志回调
 * @param {Function} options.startAdminServer - 启动管理服务器回调
 */
function createRuntimeEngine(options = {}) {
    const processRef = options.processRef || process;
    const mainEntryPath = options.mainEntryPath || path.join(__dirname, '../../client.js');
    const workerScriptPath = options.workerScriptPath || path.join(__dirname, '../core/worker.js');
    const runtimeMode = String(options.runtimeMode || processRef.env.FARM_RUNTIME_MODE || 'thread').toLowerCase();
    const onStatusSync = typeof options.onStatusSync === 'function' ? options.onStatusSync : null;
    const onLog = typeof options.onLog === 'function' ? options.onLog : null;
    const onAccountLog = typeof options.onAccountLog === 'function' ? options.onAccountLog : null;
    const startAdminServer = typeof options.startAdminServer === 'function' ? options.startAdminServer : null;

    // Worker 启动/重启的引用占位
    const engine = { startWorker: null, restartWorker: null };

    // 创建运行时状态
    const runtimeState = createRuntimeState({
        store,
        operationKeys: OPERATION_KEYS
    });

    const {
        workers,
        globalLogs,
        accountLogs,
        runtimeEvents,
        nextConfigRevision,
        buildConfigSnapshotForAccount,
        log,
        addAccountLog,
        normalizeStatusForPanel,
        buildDefaultStatus,
        filterLogs
    } = runtimeState;

    // 创建重登提醒服务
    const reloginReminder = createReloginReminderService({
        store,
        miniProgramLoginSession: MiniProgramLoginSession,
        sendPushooMessage,
        sendSmtpEmail,
        log,
        addAccountLog,
        getAccounts: store.getAccounts,
        addOrUpdateAccount: store.addOrUpdateAccount,
        resolveWorkerControls: () => engine
    });
    const { getOfflineAutoDeleteMs, triggerOfflineReminder } = reloginReminder;

    const autoCodeRefresh = createAutoCodeRefreshService({
        store,
        getAccounts: store.getAccounts,
        addOrUpdateAccount: store.addOrUpdateAccount,
        resolveWorkerControls: () => engine,
        isAccountOnline: id => !!workers[String(id)] && !workers[String(id)].stopping
            && (workers[String(id)].connectionState === 'online'
                || workers[String(id)].status?.connection?.connected === true),
        log,
        addAccountLog
    });

    // 创建 Worker 管理器
    const workerManager = createWorkerManager({
        fork,
        WorkerThread: Worker,
        runtimeMode,
        processRef,
        mainEntryPath,
        workerScriptPath,
        workers,
        globalLogs,
        store,
        userStore: require('../models/user-store'),
        log,
        addAccountLog,
        normalizeStatusForPanel,
        buildConfigSnapshotForAccount,
        getOfflineAutoDeleteMs,
        triggerOfflineReminder,
        addOrUpdateAccount: store.addOrUpdateAccount,
        getAccounts: store.getAccounts,
        deleteAccount: store.deleteAccount,
        scheduleAutoRelogin: autoCodeRefresh.scheduleRelogin,
        cancelAutoRelogin: id => autoCodeRefresh.cancelRelogin(id, { online: true }),
        refreshAccountCode: autoCodeRefresh.refreshAccountCode,
        updateSystemClientVersion: (clientVersion) => {
            const value = String(clientVersion || '').trim();
            const current = store.getSystemConfig() || store.DEFAULT_SYSTEM_CONFIG || {};
            if (!value || current.clientVersion === value) return false;
            const saved = store.setSystemConfig({ ...current, clientVersion: value });
            if (saved) updateRuntimeConfig(saved);
            return !!saved;
        },
        onStatusSync: (accountId, status, accountName) => {
            const safeStatus = applySessionUptime(accountId, status);
            runtimeEvents.emit('status', { accountId, status: safeStatus, accountName });
            if (onStatusSync) onStatusSync(accountId, safeStatus, accountName);
        },
        onWorkerLog: (entry, accountId, accountName) => {
            runtimeEvents.emit('worker_log', { entry, accountId, accountName });
            if (onLog) onLog(entry, accountId, accountName);
        }
    });

    const {
        startWorker,
        startAccountWorker,
        assertAccountStartAllowed,
        stopWorker,
        stopAccountWorker,
        detachAllWorkers,
        restartWorker,
        callWorkerApi,
        getResourceStatus
    } = workerManager;

    // 托管模式下用 startAccountWorker（附着已有宿主会话），否则用普通启动。
    const managed = !!(processRef.env && processRef.env.FARM_SESSION_SOCKET);
    const launchWorker = managed ? startAccountWorker : startWorker;
    engine.startWorker = launchWorker;
    engine.restartWorker = restartWorker;
    engine.detachAllWorkers = detachAllWorkers;

    // 创建数据提供器
    const dataProviderDeps = {
        workers,
        globalLogs,
        accountLogs,
        store,
        getAccounts: store.getAccounts,
        callWorkerApi,
        buildDefaultStatus,
        normalizeStatusForPanel,
        filterLogs,
        addAccountLog,
        nextConfigRevision,
        broadcastConfigToWorkers,
        assertAccountStartAllowed,
        startWorker: launchWorker,
        stopWorker: managed ? stopAccountWorker : stopWorker,
        restartWorker,
        getResourceStatus,
        scheduleAutoCodeRefresh: autoCodeRefresh.scheduleAccount,
        stopAutoCodeRefresh: autoCodeRefresh.stopAccount,
        refreshAccountCode: autoCodeRefresh.refreshAccountCode
    };
    const dataProvider = createDataProvider(dataProviderDeps);
    const { createMemoryDiagnostics, readThreadMemory, mapLimited } = require('./memory-diagnostics');
    const diagnosticHostState = {};
    const memoryDiagnostics = createMemoryDiagnostics({ storageDir: require('../config/runtime-paths').getDataFile('diagnostics'), collect: () => collectRuntimeDiagnostics({
        workers, callWorkerApi, readThreadMemory, mapLimited, dataProvider, workerManager, globalLogs, accountLogs, runtimeMode,
        hostState: diagnosticHostState,
        collectSystem: () => require('./system-memory-diagnostics').collectSystemMemoryDiagnostics(),
        collectHost: managed ? () => require('../session/ipc').getHostedMemoryDiagnostics({ timeoutMs: 5000 }) : null,
    }) });
    dataProvider.sampleMemoryDiagnostics = memoryDiagnostics.sample;
    dataProvider.getMemoryDiagnostics = options => memoryDiagnostics.report(options);
    dataProvider.getMemoryDiagnosticsSummary = () => memoryDiagnostics.report({ summary: true });

    // 绑定全局日志事件
    runtimeEvents.on('log', (entry) => {
        if (onLog) {
            onLog(
                entry,
                entry && entry.accountId ? entry.accountId : '',
                entry && entry.accountName ? entry.accountName : ''
            );
        }
    });

    runtimeEvents.on('account_log', (entry) => {
        if (onAccountLog) onAccountLog(entry);
    });

    /** 广播配置到所有/指定 Worker */
    function broadcastConfigToWorkers(accountId = '') {
        const targetId = String(accountId || '').trim();
        for (const [id, worker] of Object.entries(workers)) {
            if (targetId && String(id) !== targetId) continue;
            const config = buildConfigSnapshotForAccount(id);
            try {
                worker.process.send({ type: 'config_sync', config });
            } catch { }
        }
    }

    /** 启动所有账号 */
    async function startAllAccounts() {
        const accounts = store.getAccounts().accounts || [];
        if (accounts.length > 0) {
            log('系统', `发现 ${  accounts.length  } 个账号，正在启动...`);
            let launchedInBatch = 0;
            for (const acc of accounts) {
                // 为移植前已扫码保存凭证的微信账号执行一次默认策略迁移。
                if (acc.platform === 'wx' && acc.loginBuffer && acc.wxDefaultsApplied !== true) {
                    const currentRefresh = store.getAutoCodeRefresh(acc.id);
                    store.setAutoCodeRefresh(acc.id, {
                        enabled: true,
                        intervalMinutes: currentRefresh.intervalMinutes || 60
                    });
                    store.addOrUpdateAccount({ id: acc.id, wxDefaultsApplied: true });
                    acc.wxDefaultsApplied = true;
                    log('系统', `已为微信扫码账号 ${acc.name} 默认开启自动刷新 Code`, {
                        accountId: String(acc.id), accountName: acc.name
                    });
                }
                try {
                    assertAccountStartAllowed(acc);
                    if (acc.platform === 'wx' && acc.loginBuffer) {
                        const refreshed = await autoCodeRefresh.refreshAccountCode(acc.id, 'startup');
                        if (!refreshed) await launchWorker(acc);
                    } else {
                        await launchWorker(acc);
                    }
                } catch (error) {
                    log('系统', `账号 ${acc.name || acc.id} 启动被阻止: ${error.message}`, { accountId: String(acc.id) });
                }
                launchedInBatch += 1;
                if (launchedInBatch >= resourcePolicy.workerStartConcurrency) {
                    launchedInBatch = 0;
                    await delay(resourcePolicy.workerStartDelayMs);
                }
            }
        } else {
            log('系统', '未发现账号，请访问管理面板添加账号');
        }
    }

    /** 引擎启动入口 */
    async function start(startOpts = {}) {
        const shouldStartAdmin = startOpts.startAdminServer !== false;
        const shouldAutoStart = startOpts.autoStartAccounts !== false;

        // 加载系统配置
        const sysConfig = store.getSystemConfig();
        if (sysConfig) {
            updateRuntimeConfig(sysConfig);
            const runtimeSystemConfig = getRuntimeConfig();
            if (runtimeSystemConfig.clientVersion !== sysConfig.clientVersion) {
                store.setSystemConfig({ ...sysConfig, clientVersion: runtimeSystemConfig.clientVersion });
            }
            log('系统', `已加载系统配置: serverUrl=${  sysConfig.serverUrl
                 }, clientVersion=${  runtimeSystemConfig.clientVersion
                 }, platform=${  sysConfig.platform}`);
        }

        if (shouldStartAdmin && startAdminServer) {
            startAdminServer(dataProvider);
            // 插件宿主在管理服务器启动时创建，随后注入 worker-manager，
            // 保证之后新起的 worker 都能收到 plugin_sync 清单。
            const pluginHost = startAdminServer.pluginHost;
            if (pluginHost && typeof workerManager.setPluginHost === 'function') {
                workerManager.setPluginHost(pluginHost);
            }
        }

        if (managed) {
            // 托管模式：只接管宿主上已存在的会话，不重新跑登录流程。
            let sessions = [];
            try { sessions = await listHostedSessions(); } catch { /* 宿主暂不可用 */ }
            const accounts = (store.getAccounts() || {}).accounts || [];
            for (const account of accounts) {
                const session = findAccountSession(sessions || [], account);
                if (session || shouldAutoStart) {
                    try { await launchWorker(account); }
                    catch (error) {
                        log('系统', `账号 ${account.name || account.id} 启动被阻止: ${error.message}`, { accountId: String(account.id) });
                    }
                }
            }
        } else if (shouldAutoStart) {
            await startAllAccounts();
        }
        autoCodeRefresh.rescheduleAll();
        memoryDiagnostics.start();
    }

    /** 停止所有账号 */
    function stopAllAccounts() {
        if (managed) {
            void Promise.all(Object.keys(workers).map(id => {
                const acc = (store.getAccounts() || {}).accounts?.find(a => String(a.id) === String(id)) || { id };
                return Promise.resolve(stopAccountWorker(acc));
            }));
            return;
        }
        for (const id of Object.keys(workers)) {
            stopWorker(id);
        }
    }

    return {
        store,
        runtimeEvents,
        workers,
        dataProvider,
        getResourceStatus,
        start,
        startAllAccounts,
        stopAllAccounts,
        broadcastConfigToWorkers,
        assertAccountStartAllowed,
        startWorker: launchWorker,
        stopWorker: managed ? stopAccountWorker : stopWorker,
        restartWorker,
        detachAllWorkers,
        callWorkerApi,
        log,
        addAccountLog
    };
}

module.exports = { createRuntimeEngine, _test: { applySessionUptime, collectRuntimeDiagnostics } };
