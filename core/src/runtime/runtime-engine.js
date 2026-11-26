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
    const memoryDiagnostics = createMemoryDiagnostics({ collect: async () => {
        const main = readThreadMemory({ includeRss: true });
        const system = await require('./system-memory-diagnostics').collectSystemMemoryDiagnostics();
        const entries = Object.entries(workers);
        const workerSamples = await mapLimited(entries, 4, async ([accountId, worker]) => {
            const base = { accountId, generation: worker.generation,
                pendingRequests: worker.requests ? worker.requests.size : 0 };
            if (worker.stopping) return { ...base, partial: true, reason: 'stopping' };
            try {
                const result = await callWorkerApi(accountId, 'getMemoryDiagnostics', { _timeoutMs: 2000 });
                if (workers[accountId] !== worker) return { ...base, partial: true, reason: 'worker_replaced' };
                if (!result || !result.memory) return { ...base, partial: true, reason: 'unsupported' };
                return { ...base, ...result, partial: false };
            } catch {
                return { ...base, partial: true, reason: 'worker_unavailable_or_timeout' };
            }
        });
        const host = managed
            ? await require('../session/ipc').getHostedMemoryDiagnostics({ timeoutMs: 5000 })
            : { enabled: false };
        return { partial: workerSamples.some(item => item.partial) || host.partial === true || system.partial === true,
            backend: { main, system, workers: workerSamples,
                counts: { workers: entries.length, globalLogs: globalLogs.length,
                    accountLogs: accountLogs.length } }, host };
    } });
    dataProvider.sampleMemoryDiagnostics = memoryDiagnostics.sample;
    dataProvider.getMemoryDiagnostics = memoryDiagnostics.report;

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
                if (acc.platform === 'wx' && acc.loginBuffer) {
                    const refreshed = await autoCodeRefresh.refreshAccountCode(acc.id, 'startup');
                    if (!refreshed) launchWorker(acc);
                } else {
                    launchWorker(acc);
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
                if (session || shouldAutoStart) launchWorker(account);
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
        startWorker: launchWorker,
        stopWorker: managed ? stopAccountWorker : stopWorker,
        restartWorker,
        detachAllWorkers,
        callWorkerApi,
        log,
        addAccountLog
    };
}

module.exports = { createRuntimeEngine, _test: { applySessionUptime } };
