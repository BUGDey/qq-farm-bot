const { workerApiError, restoreWorkerError } = require('../utils/worker-api-error');
const { createScheduler } = require('../services/scheduler');
const { resourcePolicy, createResourceMonitor } = require('./resource-policy');
const { listHostedSessions, accountSessionKey, findAccountSession, stopHostedAccount } = require('../session/ipc');
const { DEFAULT_API_TIMEOUT_MS, getApiTimeoutMs } = require('./worker-api-timeouts');

/**
 * 创建 Worker 管理器
 * 负责账号 Worker 进程/线程的启动、停止、重启、消息处理和 RPC 调用
 */
function createWorkerManager(deps) {
    const {
        fork,
        WorkerThread,
        runtimeMode = 'thread',
        processRef,
        mainEntryPath,
        workerScriptPath,
        workers,
        globalLogs,
        log,
        addAccountLog,
        normalizeStatusForPanel,
        buildConfigSnapshotForAccount,
        getOfflineAutoDeleteMs,
        triggerOfflineReminder,
        addOrUpdateAccount,
        getAccounts,
        deleteAccount,
        scheduleAutoRelogin,
        cancelAutoRelogin,
        refreshAccountCode,
        updateSystemClientVersion,
        onStatusSync,
        onWorkerLog
    } = deps;

    // 活动插件宿主允许启动后注入（runtime-engine 先建 manager，admin server 建好插件宿主
    // 后调用 setPluginHost；新 worker 启动时据此下发插件清单）
    let pluginHostRef = deps.pluginHost || null;

    // 插件系统暂时关闭（默认 false）：不下发插件清单，worker 侧不加载任何插件后端
    const { PLUGIN_SYSTEM_ENABLED } = require('../plugins/feature-flag');

    const scheduler = createScheduler('worker_manager');
    // session-host 托管模式：FARM_SESSION_SOCKET 存在时，游戏会话由独立宿主进程持有，
    // 后端 worker 只附着到宿主会话；重启/替换后端不会断线。
    const managed = !!(process.env && process.env.FARM_SESSION_SOCKET);
    const resourceMonitor = createResourceMonitor();
    const restartHistory = new Map();
    const credentialRefreshes = new Map();
    const startReservations = new Map();
    const accountOwner = account => String(account?.owner || '').trim() || String(account?.username || '').trim();

    // Resolve ownership and quota from server stores on every check, including after async waits.
    function assertAccountStartAllowed(account) {
        const accounts = getAccounts()?.accounts || [];
        const latest = accounts.find(row => String(row.id) === String(account?.id)) || account;
        const owner = accountOwner(latest);
        if (!owner || !deps.userStore) return latest;
        const user = deps.userStore.getUserByName(owner);
        if (!user) throw new Error('账号所属用户不存在，无法启动');
        const occupied = new Set([...Object.keys(workers), ...startReservations.keys()]);
        occupied.delete(String(latest.id));
        let count = 0;
        for (const id of occupied) {
            const stored = accounts.find(row => String(row.id) === id);
            const current = stored || startReservations.get(id)?.account || workers[id];
            if (accountOwner(current) === owner) count++;
        }
        const quota = deps.userStore.checkAccountConcurrencyQuota(user, count);
        if (!quota.ok) {
            const error = new Error(quota.error);
            error.code = 'ACCOUNT_CONCURRENCY_QUOTA';
            throw error;
        }
        return latest;
    }

    function reserveStart(account) {
        const latest = assertAccountStartAllowed(account);
        const reservation = { account: latest };
        startReservations.set(String(latest.id), reservation);
        return reservation;
    }

    function releaseStart(account, reservation) {
        if (startReservations.get(String(account.id)) === reservation) startReservations.delete(String(account.id));
    }

    function reportStartError(account, error) {
        log('系统', `账号 ${account.name || account.id} 启动被阻止: ${error.message}`, {
            accountId: String(account.id), accountName: account.name, event: 'start_blocked'
        });
    }
    const permitQueue = [];
    const activePermits = new Map();
    let workerGeneration = 0;
    const diagnosticMethods = new Set(['getBag', 'getFriends', 'getFriendOptions', 'clearFriendsCache',
        'getMemoryDiagnostics', 'getRuntimeStatus', 'getStatus', 'getIllustratedList', 'getCollectionsSnapshot',
        'ranchAction', 'ranchStatus', 'ranchResource', 'getSweetPotatoActivity', 'operateSweetPotato',
        'fetchSharerLevels', 'applyFriendInvites']);
    const apiCallDiagnostics = { completed: 0, ok: 0, error: 0, timeout: 0, cancelled: 0,
        totalMs: 0, maxMs: 0, lateResponses: 0 };
    const recentApiCalls = [];
    function recordApiCall(pending, outcome) {
        if (!pending || pending.diagnosticsRecorded) return;
        pending.diagnosticsRecorded = true;
        const durationMs = Math.max(0, Date.now() - (Number(pending.startedAt) || Date.now()));
        apiCallDiagnostics.completed++;
        apiCallDiagnostics[outcome]++;
        apiCallDiagnostics.totalMs += durationMs;
        apiCallDiagnostics.maxMs = Math.max(apiCallDiagnostics.maxMs, durationMs);
        if (outcome !== 'ok' || durationMs >= 1000) {
            recentApiCalls.push({ method: pending.diagnosticMethod || 'other', outcome, durationMs, at: Date.now() });
            if (recentApiCalls.length > 32) recentApiCalls.shift();
        }
    }
    function getDiagnosticState() {
        const now = Date.now();
        const age = at => Number.isFinite(at) ? Math.max(0, now - at) : null;
        let pendingCount = 0;
        const pendingCalls = [];
        for (const worker of Object.values(workers)) {
            pendingCount += worker.requests?.size || 0;
            for (const pending of worker.requests?.values() || []) {
                pendingCalls.push({ method: pending.diagnosticMethod || 'other', ageMs: age(pending.startedAt),
                    timeoutMs: pending.timeoutMs ?? null });
                pendingCalls.sort((a, b) => (b.ageMs || 0) - (a.ageMs || 0));
                if (pendingCalls.length > 32) pendingCalls.length = 32;
            }
        }
        pendingCalls.sort((a, b) => (b.ageMs || 0) - (a.ageMs || 0));
        return {
            mode: threadMode ? 'thread' : 'process', managed,
            caches: { restartHistoryAccounts: restartHistory.size, credentialRefreshes: credentialRefreshes.size },
            permits: { active: activePermits.size, queued: permitQueue.length,
                oldestQueuedMs: permitQueue.length ? permitQueue.reduce((max, row) => Math.max(max, age(row.requestedAt) || 0), 0) : null,
                oldestActiveMs: activePermits.size ? [...activePermits.values()].reduce((max, row) => Math.max(max, age(row.grantedAt) || 0), 0) : null },
            calls: { ...apiCallDiagnostics, pending: pendingCount, pendingCalls: pendingCalls.slice(0, 32),
                truncatedPending: Math.max(0, pendingCount - 32), recent: recentApiCalls.map(row => ({ ...row })) },
        };
    }
    const WATCHDOG_PING_MS = 30000;
    const WATCHDOG_TIMEOUT_MS = 180000;
    const WATCHDOG_MAX_RESTARTS = 3;
    // 微信账号下线提醒的延迟确认窗口：自动刷新 Code（含重启 Worker）实测约需 10 秒上下，
    // 窗口内恢复在线则撤销提醒，避免"刚推送下线提醒就自动刷新成功"的误报
    const WECHAT_REMINDER_CONFIRM_DELAY_MS = 15000;
    // 宽限复检：确认时刻可能恰好落在重启换 Worker 的空档，多给一次机会再定论
    const WECHAT_REMINDER_RECHECK_DELAY_MS = 5000;

    /** 是否支持 Thread 模式（非 pkg 打包 + Worker 可用） */
    const threadMode = runtimeMode === 'thread' && !processRef.pkg && typeof WorkerThread === 'function';

    function drainPermitQueue() {
        const limit = resourcePolicy.globalTaskConcurrency;
        while (permitQueue.length > 0) {
            if (limit > 0 && activePermits.size >= limit) break;
            const request = permitQueue.shift();
            const wrk = workers[request.accountId];
            if (!wrk || wrk.process !== request.proc || wrk.stopping) continue;
            request.grantedAt = Date.now();
            activePermits.set(request.token, request);
            try { request.proc.send({ type: 'task_permit_granted', token: request.token }); } catch {
                activePermits.delete(request.token);
            }
        }
    }

    function permitKey(accountId, generation, token) {
        return `${accountId}:${generation}:${String(token || '')}`;
    }

    function releaseWorkerPermits(accountId, wrk) {
        if (!wrk) return;
        for (let i = permitQueue.length - 1; i >= 0; i -= 1) {
            const request = permitQueue[i];
            if (String(request.accountId) === String(accountId) && request.generation === wrk.generation) {
                permitQueue.splice(i, 1);
            }
        }
        for (const [token, request] of activePermits.entries()) {
            if (String(request.accountId) === String(accountId) && request.generation === wrk.generation) {
                activePermits.delete(token);
            }
        }
        drainPermitQueue();
    }

    function retireWorker(accountId, wrk, reason = 'Worker exited') {
        if (!wrk) return;
        cancelPendingOfflineReminder(accountId, wrk);
        releaseWorkerPermits(accountId, wrk);
        if (wrk.requests) {
            for (const [reqId, pending] of wrk.requests.entries()) {
                scheduler.clear(`api_timeout_${accountId}_${wrk.generation}_${reqId}`);
                recordApiCall(pending, 'cancelled');
                try { pending.reject(new Error(reason)); } catch { }
            }
            wrk.requests.clear();
        }
    }

    function cleanText(value) {
        return String(value || '').trim();
    }

    function resolveAccountPlatform(accountId, wrk) {
        if (wrk && wrk.platform) return String(wrk.platform).toLowerCase();
        try {
            const data = getAccounts();
            const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
            const acc = accounts.find(item => String(item.id) === String(accountId));
            return String((acc && acc.platform) || '').toLowerCase();
        } catch {
            return '';
        }
    }

    function isCurrentWorker(accountId, wrk) {
        return !!wrk && workers[accountId]?.process === wrk.process;
    }

    function isWorkerConnected(accountId) {
        const current = workers[accountId];
        if (!current || current.stopping) return null;
        const connected = current.status?.connection?.connected;
        return typeof connected === 'boolean' ? connected : null;
    }

    function cancelPendingOfflineReminder(accountId, wrk) {
        const pending = wrk?.pendingOfflineReminder;
        if (!pending) return false;
        wrk.pendingOfflineReminder = null;
        scheduler.clear(pending.timerKey);
        return true;
    }

    function notifyAbnormalOffline(accountId, wrk, reason, action, message) {
        if (!wrk || wrk.offlineReminderTriggered) return false;
        wrk.offlineReminderTriggered = true;
        const normalizedReason = cleanText(reason) || 'unknown';
        const offlineMs = wrk.disconnectedSince ? Date.now() - wrk.disconnectedSince : 0;
        const isWechat = resolveAccountPlatform(accountId, wrk) === 'wx';
        // Keep the event identity beyond confirmation: link generation can outlive recovery
        // and another drop on this same worker must not revive the earlier delivery.
        const reminderEvent = {};
        wrk.offlineReminderEvent = reminderEvent;
        const isReminderCurrent = () => isCurrentWorker(accountId, wrk) && !wrk.stopping
            && wrk.offlineReminderTriggered && wrk.offlineReminderEvent === reminderEvent;
        const canSend = async () => {
            if (!isReminderCurrent()) return false;
            try {
                const status = await callWorkerApi(accountId, 'getRuntimeStatus', { _timeoutMs: 5000 });
                if (!isReminderCurrent()) return false;
                const connected = status?.connection?.connected;
                if (connected === false) return true;
                // Fresh online/unknown results invalidate delivery, never fall back to cache.
                wrk.offlineReminderTriggered = false;
                if (connected === true) {
                    wrk.status = normalizeStatusForPanel({ ...wrk.status,
                        connection: { ...wrk.status?.connection, connected: true } }, accountId, wrk.name);
                    wrk.disconnectedSince = 0;
                }
            } catch {
                if (isReminderCurrent()) wrk.offlineReminderTriggered = false;
            }
            return false;
        };

        const sendReminder = () => {
            if (!isCurrentWorker(accountId, wrk)) return;
            const delivery = triggerOfflineReminder({
                accountId,
                accountName: wrk.name,
                username: wrk.username,
                reason: normalizedReason,
                offlineMs,
                ...(isWechat ? { canSend } : {})
            });
            const recordDelivery = sent => {
                if (sent === false || !isCurrentWorker(accountId, wrk)) return;
                if (action && message) {
                    addAccountLog(action, message, accountId, wrk.name, { reason: normalizedReason });
                }
            };
            if (isWechat && delivery && typeof delivery.then === 'function') {
                delivery.then(recordDelivery).catch(() => {});
            } else recordDelivery(delivery);
        };

        // 微信账号开启了自动刷新 Code：掉线后几秒内可能自动恢复在线。
        // 先等一个确认窗口，恢复就撤销提醒；确认仍离线才真正推送。
        // QQ 等其他登录方式保持原逻辑（立即提醒）。
        if (resolveAccountPlatform(accountId, wrk) === 'wx') {
            log('系统', `微信账号 ${wrk.name} 触发下线事件，${Math.round(WECHAT_REMINDER_CONFIRM_DELAY_MS / 1000)} 秒后确认是否仍离线`, {
                accountId: String(accountId),
                accountName: wrk.name,
                reason: normalizedReason
            });
            const pending = {
                timerKey: `offline_reminder_${accountId}_${wrk.generation}`
            };
            wrk.pendingOfflineReminder = pending;
            const isPending = () => isCurrentWorker(accountId, wrk)
                && wrk.pendingOfflineReminder === pending;
            const cancelReminder = (note) => {
                if (!isPending()) return;
                cancelPendingOfflineReminder(accountId, wrk);
                wrk.offlineReminderTriggered = false;
                addAccountLog('offline_reminder_cancelled',
                    `账号 ${wrk.name} 已恢复在线，撤销下线提醒${note ? `（${note}）` : ''}`,
                    accountId, wrk.name, { reason: normalizedReason });
            };
            const confirm = async (finalCheck = false) => {
                if (!isPending()) return;
                let connected = null;
                try {
                    // 必须读取当前代的实时游戏连接状态；进程存在、缓存缺失或 RPC
                    // 超时都不能作为离线证据。RPC 返回后再次核对本次掉线事件。
                    const status = await callWorkerApi(accountId, 'getRuntimeStatus', { _timeoutMs: 5000 });
                    if (!isPending()) return;
                    connected = status?.connection?.connected;
                    if (typeof connected === 'boolean') {
                        wrk.status = normalizeStatusForPanel({
                            ...wrk.status, connection: { ...wrk.status?.connection, connected }
                        }, accountId, wrk.name);
                        connected = isWorkerConnected(accountId);
                    }
                } catch (err) {
                    if (!isPending()) return;
                    log('系统', `账号 ${wrk.name} 下线提醒状态确认暂不可用: ${err.message}`, {
                        accountId: String(accountId), accountName: wrk.name
                    });
                }
                if (!isPending()) return;
                if (connected === true) {
                    wrk.disconnectedSince = 0;
                    cancelReminder(finalCheck ? '宽限复检' : '实时状态确认');
                    return;
                }
                if (!finalCheck) {
                    scheduler.setTimeoutTask(pending.timerKey, WECHAT_REMINDER_RECHECK_DELAY_MS,
                        () => confirm(true));
                    return;
                }
                cancelPendingOfflineReminder(accountId, wrk);
                if (connected !== false) {
                    // 未知状态留待下一次明确离线事件处理，不能按离线发送。
                    wrk.offlineReminderTriggered = false;
                    return;
                }
                sendReminder();
            };
            scheduler.setTimeoutTask(pending.timerKey, WECHAT_REMINDER_CONFIRM_DELAY_MS, () => confirm());
            return true;
        }

        sendReminder();
        return true;
    }

    function buildQqAvatarUrl(qq) {
        const value = cleanText(qq);
        if (!/^\d+$/.test(value)) return '';
        return `https://q1.qlogo.cn/g?b=qq&nk=${  value  }&s=100`;
    }

    function resolveLoginProfile(status, worker) {
        const data = status && typeof status === 'object' ? status : {};
        const info = data.status && typeof data.status === 'object' ? data.status : {};
        const platform = cleanText(info.platform || data.platform || worker.platform || 'qq').toLowerCase();
        const gid = cleanText(info.gid || data.gid);
        const openId = cleanText(info.openId || info.open_id || data.openId || data.open_id);
        const avatar = cleanText(info.avatar || info.avatarUrl || info.avatar_url || data.avatar || data.avatarUrl || data.avatar_url);
        const qq = cleanText(info.qq || info.uin || data.qq || data.uin || worker.qq || worker.uin);
        const fallbackAvatar = platform === 'qq' ? buildQqAvatarUrl(qq) : '';

        return {
            platform,
            gid,
            openId,
            qq,
            avatar: avatar || fallbackAvatar
        };
    }

    function syncAccountProfile(accountId, msgData, worker) {
        const profile = resolveLoginProfile(msgData, worker);
        const update = { id: accountId };

        if (profile.openId && worker.openId !== profile.openId) {
            update.openId = profile.openId;
        }
        if (profile.gid && worker.gid !== profile.gid) {
            update.gid = profile.gid;
        }
        if (profile.qq && worker.qq !== profile.qq) {
            update.qq = profile.qq;
            update.uin = profile.qq;
        }
        if (profile.avatar && worker.avatar !== profile.avatar) {
            update.avatar = profile.avatar;
        }

        if (Object.keys(update).length <= 1) return;

        addOrUpdateAccount(update);
        if (update.openId) worker.openId = update.openId;
        if (update.gid) worker.gid = update.gid;
        if (update.qq) {
            worker.qq = update.qq;
            worker.uin = update.uin;
        }
        if (update.avatar) worker.avatar = update.avatar;
    }

    /**
     * 创建 Thread Worker
     */
    function createThreadWorker(account) {
        const worker = new WorkerThread(workerScriptPath, {
            workerData: {
                accountId: String(account.id || ''),
                channel: 'thread'
            }
        });
        // 统一 send/kill 接口
        worker.send = (msg) => worker.postMessage(msg);
        worker.kill = () => worker.terminate();
        return worker;
    }

    /**
     * 创建 Fork Worker
     */
    function createForkWorker(account) {
        if (processRef.pkg) {
            // pkg 打包模式：fork 主入口而不是 worker 脚本
            return fork(mainEntryPath, [], {
                execPath: processRef.execPath,
                stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
                env: {
                    ...processRef.env,
                    FARM_WORKER: '1',
                    FARM_ACCOUNT_ID: String(account.id || '')
                }
            });
        }
        return fork(workerScriptPath, [], {
            stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
            env: {
                ...processRef.env,
                FARM_ACCOUNT_ID: String(account.id || ''),
            }
        });
    }

    /**
     * 根据运行模式创建 Worker
     */
    function createWorker(account) {
        if (threadMode) return createThreadWorker(account);
        return createForkWorker(account);
    }

    /**
     * 启动账号 Worker
     */
    function startWorker(account, sessionId) {
        if (!account || !account.id) return false;
        if (workers[account.id] || startReservations.has(String(account.id))) return false;
        const reservation = reserveStart(account);
        account = reservation.account;
        if (managed) {
            // Only session lookup may fall back; quota/start errors must not retry the launch.
            const lookup = sessionId !== undefined ? sessionId : findAccountSessionSafe(account).catch(() => undefined);
            return Promise.resolve(lookup)
                .then((sid) => startWorkerNow(account, sid))
                .finally(() => releaseStart(account, reservation));
        }
        try { return startWorkerNow(account); }
        finally { releaseStart(account, reservation); }
    }

    // managed 模式下从宿主取会话；同步返回 Promise，供 startWorker 串接。
    function findAccountSessionSafe(account) {
        return listHostedSessions().then(sessions => {
            const found = findAccountSession(sessions || [], account);
            return found ? found.sessionId : undefined;
        });
    }

    // 供 runtime-engine 在托管模式下显式带 sessionId 启动
    async function startAccountWorker(account, { canStart = () => true } = {}) {
        if (!canStart() || !account?.id) return;
        if (!managed) return startWorker(account);
        if (workers[account.id] || startReservations.has(String(account.id))) return false;
        const reservation = reserveStart(account);
        account = reservation.account;
        try {
            let sessionId;
            try { sessionId = await findAccountSessionSafe(account); }
            catch { /* 宿主暂时不可用：让 worker 自己开新会话 */ }
            if (!canStart()) return;
            return startWorkerNow(account, sessionId);
        } finally { releaseStart(account, reservation); }
    }

    function startWorkerNow(account, sessionId) {
        if (!account || !account.id) return false;
        if (workers[account.id]) return false;
        account = assertAccountStartAllowed(account);

        const runningCount = Object.keys(workers).length;
        if (resourcePolicy.maxRunningAccounts > 0 && runningCount >= resourcePolicy.maxRunningAccounts) {
            log('系统', `低配资源策略已阻止启动账号 ${account.name}：运行账号数达到 ${resourcePolicy.maxRunningAccounts}`, {
                accountId: String(account.id), accountName: account.name
            });
            return false;
        }
        const rssMb = processRef.memoryUsage ? processRef.memoryUsage().rss / 1024 / 1024 : 0;
        if (resourcePolicy.maxRssMb > 0 && rssMb >= resourcePolicy.maxRssMb) {
            log('系统', `资源策略已阻止启动账号 ${account.name}：RSS ${Math.round(rssMb)}MB`, {
                accountId: String(account.id), accountName: account.name
            });
            return false;
        }

        log('系统', `正在启动账号: ${  account.name}`, {
            accountId: String(account.id),
            accountName: account.name
        });

        let proc = null;
        try {
            proc = createWorker(account);
        } catch (err) {
            const errorMsg = err && err.message ? err.message : String(err || 'unknown error');
            log('错误', `账号 ${  account.name  } 启动失败: ${  errorMsg}`, {
                accountId: String(account.id),
                accountName: account.name
            });
            addAccountLog('start_failed', `账号 ${  account.name  } 启动失败`,
                account.id, account.name, { reason: errorMsg });
            return false;
        }

        // 注册 Worker 记录
        const generation = ++workerGeneration;
        workers[account.id] = {
            process: proc,
            accountKey: accountSessionKey(account),
            generation,
            status: null,
            connectionState: 'connecting',
            logs: [],
            requests: new Map(),
            reqId: 1,
            name: account.name,
            username: account.username || '',
            owner: accountOwner(account),
            platform: account.platform || 'qq',
            gid: account.gid || '',
            openId: account.openId || account.open_id || '',
            qq: account.qq || account.uin || '',
            uin: account.uin || account.qq || '',
            avatar: account.avatar || account.avatarUrl || '',
            stopping: false,
            disconnectedSince: 0,
            offlineReminderTriggered: false,
            autoDeleteTriggered: false,
            wsError: null,
            lastPongAt: Date.now()
        };

        // 发送启动配置与配置快照。
        // fork 模式下通道已关闭时 send 会同步抛错；此时先注册好监听器，
        // 让 exit 事件把 worker 记录清掉，避免留下无监听的僵尸记录。
        try {
            proc.send({
                type: 'start',
                config: {
                    code: sessionId ? undefined : account.code,
                    accountId: String(account.id),
                    accountKey: accountSessionKey(account),
                    sessionId,
                    platform: account.platform,
                    loginType: account.loginType || 'manual',
                    napcatChannelId: String(account.napcatChannelId || ''),
                    qqFriendOpenIds: account.qqFriendOpenIds || null,
                    qqFriendImportResult: account.qqFriendImportResult
                        ? require('../services/qq-friend-import-result').normalizeResult(account.qqFriendImportResult) : null,
                    friendOpenIdsError: String(account.friendOpenIdsError || '')
                }
            });
            proc.send({
                type: 'config_sync',
                config: buildConfigSnapshotForAccount(account.id)
            });
            // 下发已启用的活动插件清单，worker 据此加载插件后端（插件系统关闭时恒为空）
            proc.send({ type: 'plugin_sync', plugins: PLUGIN_SYSTEM_ENABLED && pluginHostRef ? pluginHostRef.listForWorkerSync() : [] });
        } catch { }

        // 监听 Worker 消息
        proc.on('message', (msg) => {
            handleWorkerMessage(account.id, proc, msg);
        });

        // 监听 Worker 错误
        proc.on('error', (err) => {
            const current = workers[account.id];
            if (!current || current.process !== proc) return;
            log('系统', `账号 ${  account.name  } 子进程启动失败: ${ 
                err && err.message ? err.message : err}`, {
                accountId: String(account.id),
                accountName: account.name
            });
        });

        // 监听 Worker 退出
        proc.on('exit', (code, signal) => {
            const wrk = workers[account.id];
            if (!wrk || wrk.process !== proc) {
                // 旧代退出不能清理当前代的定时器、请求、许可或离线状态。
                return;
            }
            const displayName = wrk.name ? wrk.name : account.name;

            log('系统', `账号 ${  displayName  } 进程退出 (code=${  code 
                }, signal=${  signal || 'none'  })`, {
                accountId: String(account.id),
                accountName: displayName,
                runtimeMode: threadMode ? 'thread' : 'fork'
            });

            if (!wrk.stopping) {
                const reason = `worker_exit:code=${code == null ? 'unknown' : code},signal=${signal || 'none'}${wrk.fatalCause ? `,cause=${wrk.fatalCause}` : ''}`;
                notifyAbnormalOffline(account.id, wrk, reason, 'worker_unexpected_exit',
                    `账号 ${displayName} 异常掉线（Worker 意外退出${wrk.fatalCause ? `：${wrk.fatalCause}` : '，请核对服务端控制台日志'}）`);
            }

            scheduler.clear(`force_kill_${  account.id}`);
            scheduler.clear(`restart_fallback_${  account.id}`);
            retireWorker(account.id, wrk);
            delete workers[account.id];
            if (!wrk.stopping && findAccount(account.id)?.loginType === 'napcat_open_auth'
                && typeof scheduleAutoRelogin === 'function') scheduleAutoRelogin(account.id, 'offline:worker_exit');
        });

        return true;
    }

    /**
     * 停止账号 Worker
     */
    let napcatReleaseTimer = null;

    /**
     * Windows 上 NapCat 会抢占本机 QQ 登录，所以拿完 Code 要把 QQ 退出来；
     * 但 NapCat 是所有 QQ 号共用的，退早了别人重连就会 400。
     * 因此只在「所有在跑的 QQ 号都已连上游戏」之后统一释放一次。
     * Linux/macOS 没有抢登录的问题，不释放，免得后续重连还要重新扫码。
     */
    /**
     * 账号因为掉线 / 被踢而停止时，把「已运行」的计时锚点一起清掉：
     * 下次重新扫码登录应该从 0 开始，而不是接着几天前的记录算。
     * 自动刷新 Code 能自愈的情况不清，避免累计时长被误清零。
     */
    // 「已在其他终端登录」属于外部顶号：反复自动重登只会互相顶，状态放在 kick-guard 里共享
    const kickGuard = require('../services/kick-guard');

    function shouldStopAutoRelogin(accountId, reason) {
        return kickGuard.shouldStopAutoRelogin(accountId, reason);
    }

    function resetLoginSince(accountId) {
        try {
            const accountStore = require('../models/store');
            if (accountStore && typeof accountStore.clearAccountLogin === 'function') {
                accountStore.clearAccountLogin(accountId);
            }
        } catch { /* 存储不可用时忽略 */ }
    }

    function maybeReleaseNapcatQq() {
        if (process.platform !== 'win32') return;
        const running = Object.values(workers).filter(w => w && !w.stopping && String(w.platform || '') === 'qq');
        if (running.length === 0) return;
        if (running.some(w => !w.codeConsumedAt)) return;
        if (napcatReleaseTimer) return;

        napcatReleaseTimer = scheduler.setTimeoutTask('napcat_release_qq', 3000, () => {
            napcatReleaseTimer = null;
            try {
                const current = Object.values(workers).filter(w => w && !w.stopping && String(w.platform || '') === 'qq');
                if (current.length === 0 || current.some(w => !w.codeConsumedAt)) return;
                const napcat = require('../services/napcat-login');
                if (typeof napcat.hasActiveTasks === 'function' && napcat.hasActiveTasks()) return;
                void Promise.resolve(napcat.releaseIdleSession()).catch(() => {});
            } catch { /* NapCat 未配置时忽略 */ }
        });
    }

    function findAccount(accountId) {
        const data = typeof getAccounts === 'function' ? getAccounts() : { accounts: [] };
        return (data.accounts || []).find(a => String(a.id) === String(accountId)) || null;
    }

    /**
     * 停止 Worker。参数可以是账号 id，也可以是账号对象：
     * 托管模式下这个位置注入的是 stopAccountWorker(account)，
     * 面板停止传的是 id —— 两边都要能接住，否则托管模式会静默什么都不做。
     */
    function stopWorker(accountOrId, { closeSession = true } = {}) {
        const accountId = accountOrId && typeof accountOrId === 'object'
            ? accountOrId.id
            : accountOrId;
        const wrk = workers[accountId];
        if (!wrk) return;

        const targetProc = wrk.process;
        wrk.stopping = true;
        wrk.connectionState = 'stopping';
        wrk.status = normalizeStatusForPanel({ ...wrk.status,
            connection: { ...wrk.status?.connection, connected: false } }, accountId, wrk.name);
        wrk.codeConsumedAt = 0;

        // 发送停止指令（fork 模式下通道已关闭时 send 会同步抛错，走强制杀死兜底）
        try {
            wrk.process.send({ type: 'stop' });
        } catch { }

        // 显式停止账号：托管模式下连宿主会话一起关掉（重启 worker 只 detach）
        if (managed && closeSession) {
            const key = wrk.accountKey || accountSessionKey(findAccount(accountId) || { id: accountId });
            // 宿主会话没关掉等于没停：Worker 已 detach，但游戏连接仍留在宿主进程里，
            // 面板会继续显示运行中，手动停止也看起来无效。失败必须留日志，不能静默吞。
            void Promise.resolve(stopHostedAccount(String(accountId), key)).catch((error) => {
                log('警告', `账号 ${accountId} 的宿主会话关闭失败：${error && error.message ? error.message : error}`, {
                    accountId: String(accountId)
                });
            });
        }

        // 1 秒后强制杀死
        scheduler.setTimeoutTask(`force_kill_${  accountId}`, 1000, () => {
            const current = workers[accountId];
            if (current && current.process === targetProc) {
                current.process.kill();
                retireWorker(accountId, current, 'Worker stopped');
                delete workers[accountId];
            }
        });

        // NapCat 里的 QQ 会话是所有 QQ 号共用的：只有「一个 QQ 号都不跑了」才放掉它。
        // 提前登出会让其他还在跑的号在下一次重连时直接拿到 400。
        scheduler.setTimeoutTask(`napcat_release_${  accountId}`, 2000, () => {
            try {
                const self = findAccount(accountId);
                if (!self || String(self.platform || '') !== 'qq') return;
                const data = typeof getAccounts === 'function' ? getAccounts() : { accounts: [] };
                const otherRunning = (data.accounts || []).some(other => String(other.id) !== String(accountId)
                    && String(other.platform || '') === 'qq'
                    && workers[other.id] && !workers[other.id].stopping);
                if (otherRunning) return;
                const napcat = require('../services/napcat-login');
                void Promise.resolve(napcat.releaseIdleSession()).catch(() => {});
            } catch { /* NapCat 未配置时忽略 */ }
        });
    }

    // 等待 worker 真正退出（带 2.5s 强杀兜底），用于托管模式下的 detach/stop。
    function endWorker(worker, type) {
        if (!worker) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const child = worker.process;
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { child.off && child.off('exit', onExit); } catch { }
                resolve();
            };
            const onExit = () => finish();
            const timer = setTimeout(() => {
                try { child.kill(); } catch { }
                // 兜底：个别运行模式 kill 之后不再派发 exit 事件。不补这层，
                // 停止流程会永远挂着，账号在面板上一直是「运行中」。
                setTimeout(() => {
                    if (settled) return;
                    if (child.exitCode != null || child.signalCode) return finish();
                    settled = true;
                    child.off?.('exit', onExit);
                    reject(new Error('Worker 强制停止后仍未确认退出'));
                }, 1000);
            }, 2500);
            child.once('exit', onExit);
            if (child.exitCode != null || child.signalCode) { finish(); return; }
            try { child.send({ type }); }
            catch { try { child.kill(); } catch {} }
        });
    }

    async function stopAccountWorker(accountOrId) {
        const account = accountOrId && typeof accountOrId === 'object'
            ? accountOrId
            : (findAccount(accountOrId) || { id: accountOrId });
        if (!account || account.id === undefined || account.id === null) return;
        const wrk = workers[account.id];
        if (wrk) { wrk.stopping = true; await endWorker(wrk, 'stop'); }
        if (managed) {
            const key = wrk?.accountKey || accountSessionKey(account);
            try {
                await stopHostedAccount(String(account.id), key);
            } catch (error) {
                // 吞掉会把「宿主会话没关、游戏连接还活着」变成无痕的假停止
                log('警告', `账号 ${account.id} 的宿主会话关闭失败：${error && error.message ? error.message : error}`, {
                    accountId: String(account.id),
                    accountName: account.name
                });
                throw error;
            }
        }
        if (wrk && workers[account.id] === wrk) { delete workers[account.id]; }
    }

    async function detachAllWorkers() {
        await Promise.all(Object.values(workers).map(w => endWorker(w, 'detach')));
        for (const id of Object.keys(workers)) delete workers[id];
    }

    /**
     * 重启账号 Worker
     */
    function restartWorker(account, { canStart = () => true } = {}) {
        if (!account || !canStart()) return;
        if (startReservations.has(String(account.id))) return false;
        // Check before stopping so an over-quota restart cannot evict an existing worker.
        account = assertAccountStartAllowed(account);
        if (managed) {
            const reservation = reserveStart(account);
            return Promise.resolve(stopAccountWorker(account))
                .then(() => {
                    releaseStart(account, reservation);
                    return canStart() ? startAccountWorker(account, { canStart }) : undefined;
                }).finally(() => releaseStart(account, reservation));
        }
        const accountId = account.id;
        const wrk = workers[accountId];

        // 如果未运行，直接启动
        if (!wrk) return canStart() ? startWorker(account) : undefined;

        const targetProc = wrk.process;
        const reservation = reserveStart(account);
        let restarted = false;

        const doRestart = () => {
            if (restarted) return;
            if (!canStart()) { releaseStart(account, reservation); return; }
            restarted = true;
            scheduler.clear(`restart_fallback_${  accountId}`);
            try {
                const current = workers[accountId];
                if (current && current.process !== targetProc) return;
                if (current) {
                    retireWorker(accountId, current, 'Worker restarted');
                    delete workers[accountId];
                }
                releaseStart(account, reservation);
                return startWorker(account);
            } catch (error) { reportStartError(account, error); }
            finally { releaseStart(account, reservation); }
        };

        const forceKill = () => {
            const current = workers[accountId];
            if (!current || current.process !== targetProc) return false;
            try { current.process.kill(); } catch { }
            retireWorker(accountId, current, 'Worker restarted');
            delete workers[accountId];
            return true;
        };

        // 如果进程已退出，直接重启
        if (typeof targetProc.exitCode === 'number' || targetProc.signalCode) {
            return doRestart();
        }

        // 先尝试正常停止，再等待退出事件
        targetProc.once('exit', doRestart);
        stopWorker(accountId);

        // 1500ms 超时回退
        scheduler.setTimeoutTask(`restart_fallback_${  accountId}`, 1500, () => {
            if (restarted) return;
            if (!canStart()) { releaseStart(account, reservation); return; }
            forceKill();
            doRestart();
        });
    }

    /**
     * 处理 Worker 消息
     */
    function handleWorkerMessage(accountId, proc, msg) {
        const wrk = workers[accountId];
        if (!wrk || wrk.process !== proc) return;

        if (msg.type === 'worker_fatal') {
            const safe = value => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value) ? value : '';
            const origin = msg.origin === 'unhandledRejection' ? 'unhandledRejection' : 'uncaughtException';
            wrk.fatalCause = [origin, safe(msg.name) || 'Error', safe(msg.code)].filter(Boolean).join(':');
            log('系统', `账号 ${wrk.name || accountId} Worker 发生致命异常（${wrk.fatalCause}）；完整调用栈请查看服务端控制台日志`, {
                accountId: String(accountId), accountName: wrk.name, event: 'Worker 致命异常', result: 'error'
            });
        } else if (msg.type === 'task_permit_request') {
            const token = permitKey(accountId, wrk.generation, msg.token);
            permitQueue.push({ accountId, token, proc, generation: wrk.generation, requestedAt: Date.now() });
            drainPermitQueue();
        } else if (msg.type === 'task_permit_release') {
            activePermits.delete(permitKey(accountId, wrk.generation, msg.token));
            drainPermitQueue();
        } else if (msg.type === 'qq_friend_import_result') {
            const account = findAccount(accountId);
            const result = require('../services/qq-friend-import-result').normalizeResult(msg.result);
            if (account?.loginType === 'napcat_open_auth' && result) {
                addOrUpdateAccount({ id: accountId, qqFriendImportResult: result,
                    qqFriendOpenIds: null, friendOpenIdsError: '' });
            }
        } else if (msg.type === 'qq_code_consumed') {
            if (wrk) wrk.codeConsumedAt = Date.now();
            maybeReleaseNapcatQq();
        } else if (msg.type === 'connection_state') {
            if (wrk.stopping) return;
            const connected = msg.connected === true;
            wrk.connectionState = connected ? 'online' : (msg.terminal ? 'offline' : 'reconnecting');
            wrk.status = normalizeStatusForPanel({ ...wrk.status,
                connection: { ...wrk.status?.connection, connected } }, accountId, wrk.name);
            if (typeof onStatusSync === 'function') onStatusSync(accountId, wrk.status, wrk.name);
            if (connected) {
                if (findAccount(accountId)?.loginType === 'napcat_open_auth' && typeof cancelAutoRelogin === 'function') cancelAutoRelogin(accountId);
                cancelPendingOfflineReminder(accountId, wrk);
                wrk.disconnectedSince = 0;
                wrk.offlineReminderTriggered = false;
            } else {
                if (!wrk.disconnectedSince) wrk.disconnectedSince = Date.now();
                if (!msg.terminal && findAccount(accountId)?.loginType === 'napcat_open_auth'
                    && typeof scheduleAutoRelogin === 'function') scheduleAutoRelogin(accountId, 'offline:connection');
                if (msg.terminal) {
                    notifyAbnormalOffline(accountId, wrk, `session_closed:${cleanText(msg.reason) || '游戏会话已结束'}`);
                    // The old host session is already closed. Never stop an account by key here:
                    // a credential refresh may already be opening a replacement host session.
                    stopWorker(accountId, { closeSession: false });
                    if (findAccount(accountId)?.loginType === 'napcat_open_auth' && typeof scheduleAutoRelogin === 'function') {
                        scheduleAutoRelogin(accountId, `session_closed:${cleanText(msg.reason) || 'offline'}`);
                    }
                }
            }
        } else if (msg.type === 'status_sync') {
            // A queued online snapshot cannot revive a worker already being stopped.
            if (wrk.stopping) return;
            // 状态同步
            wrk.status = normalizeStatusForPanel(msg.data, accountId, wrk.name);
            if (typeof onStatusSync === 'function') {
                onStatusSync(accountId, wrk.status, wrk.name);
            }

            syncAccountProfile(accountId, msg.data, wrk);

            // 同步昵称
            if (msg.data && msg.data.status && msg.data.status.name) {
                const nick = String(msg.data.status.name).trim();
                if (nick && nick !== '未知' && nick !== '未登录') {
                    if (wrk.nick !== nick) {
                        const oldNick = wrk.nick;
                        wrk.nick = nick;
                        addOrUpdateAccount({ id: accountId, nick });
                        if (oldNick !== nick) {
                            log('系统', `已同步账号昵称: ${  oldNick || 'None'  } -> ${  nick}`, {
                                accountId, accountName: wrk.name
                            });
                        }
                    }
                }
            }

            // 连接状态追踪和离线提醒
            const isConnected = msg.data?.connection?.connected;
            if (isConnected === true) {
                if (findAccount(accountId)?.loginType === 'napcat_open_auth' && typeof cancelAutoRelogin === 'function') cancelAutoRelogin(accountId);
                wrk.connectionState = 'online';
                if (cancelPendingOfflineReminder(accountId, wrk)) {
                    addAccountLog('offline_reminder_cancelled', `账号 ${wrk.name} 已恢复在线，撤销下线提醒`,
                        accountId, wrk.name);
                }
                wrk.disconnectedSince = 0;
                wrk.offlineReminderTriggered = false;
                wrk.autoDeleteTriggered = false;
                wrk.wsError = null;
            } else if (isConnected === false && !wrk.stopping) {
                if (wrk.connectionState === 'online') wrk.connectionState = 'reconnecting';
                if (findAccount(accountId)?.loginType === 'napcat_open_auth'
                    && typeof scheduleAutoRelogin === 'function') scheduleAutoRelogin(accountId, 'offline:status');
                const now = Date.now();
                if (!wrk.disconnectedSince) wrk.disconnectedSince = now;

                const offlineDuration = now - wrk.disconnectedSince;
                if (!wrk.offlineReminderTriggered && offlineDuration >= 60000) {
                    // 触发下线提醒即视为这次运行结束，已运行时长清零，重新登录后从 0 开始
                    resetLoginSince(accountId);
                    const offlineMinutes = Math.floor(offlineDuration / 60000);
                    log('系统', `账号 ${  wrk.name  } 已离线 ${  offlineMinutes  } 分钟，发送下线提醒`);

                    notifyAbnormalOffline(accountId, wrk, 'offline', 'offline_reminder',
                        `账号 ${  wrk.name  } 已离线 ${  offlineMinutes  } 分钟，已发送下线提醒`,
                    );
                }

                const autoDeleteMs = typeof getOfflineAutoDeleteMs === 'function'
                    ? getOfflineAutoDeleteMs(wrk.username)
                    : Infinity;
                if (!wrk.autoDeleteTriggered && offlineDuration >= autoDeleteMs) {
                    wrk.autoDeleteTriggered = true;
                    const offlineMinutes = Math.floor(offlineDuration / 60000);
                    log('系统', `账号 ${  wrk.name  } 持续离线 ${  offlineMinutes  } 分钟，自动删除账号信息`, {
                        accountId: String(accountId),
                        accountName: wrk.name
                    });
                    triggerOfflineReminder({
                        accountId,
                        accountName: wrk.name,
                        username: wrk.username,
                        reason: 'offline_timeout',
                        offlineMs: offlineDuration
                    });
                    addAccountLog('offline_delete',
                        `账号 ${  wrk.name  } 持续离线 ${  offlineMinutes  } 分钟，已自动删除`,
                        accountId, wrk.name, { reason: 'offline_timeout', offlineMs: offlineDuration });
                    stopWorker(accountId);
                    try {
                        if (typeof deleteAccount === 'function') deleteAccount(accountId);
                    } catch (err) {
                        log('错误', `删除离线账号失败: ${  err.message}`);
                    }
                }
            }
        } else if (msg.type === 'log') {
            // 日志消息
            const timestamp = Date.now();
            const entry = {
                ...msg.data,
                logId: `worker-${accountId}-${timestamp}-${globalLogs.length}`,
                accountId,
                accountName: wrk.name,
                ts: timestamp,
                level: msg.data && msg.data.isWarn ? 'warn' : 'info',
                source: 'business',
                meta: msg.data && msg.data.meta ? msg.data.meta : {}
            };
            entry._searchText = (`${entry.msg || ''  } ${  entry.tag || '' 
                } ${  JSON.stringify(entry.meta || {})}`).toLowerCase();

            wrk.logs.push(entry);
            if (wrk.logs.length > 1000) wrk.logs.shift();

            globalLogs.push(entry);
            if (globalLogs.length > 2000) globalLogs.shift();

            if (typeof onWorkerLog === 'function') {
                onWorkerLog(entry, accountId, wrk.name);
            }
        } else if (msg.type === 'error') {
            log('错误', `账号[${  accountId  }]进程报错: ${  msg.error}`, {
                accountId: String(accountId),
                accountName: wrk.name
            });
            // 带上 worker 侧调用栈，否则「爆栈」这类错误无法定位
            if (msg.stack) {
                log('错误', `账号[${  accountId  }]报错栈: ${String(msg.stack).split('\n').slice(0, 6).join(' | ')}`, {
                    accountId: String(accountId),
                    accountName: wrk.name
                });
            }
        } else if (msg.type === 'ws_error') {
            // WebSocket 错误
            const code = Number(msg.code) || 0;
            const message = msg.message || '';
            wrk.wsError = { code, message, at: Date.now() };

            // Code 400 = 登录失效
            if (code === 400) {
                wrk.connectionState = 'offline';
                wrk.status = normalizeStatusForPanel({ ...wrk.status,
                    connection: { ...wrk.status?.connection, connected: false } }, accountId, wrk.name);
                notifyAbnormalOffline(accountId, wrk, `ws_400:${message || '登录失效'}`,
                    'offline_reminder', `账号 ${wrk.name} 登录失效，已发送下线提醒`);
                addAccountLog('ws_400', `账号 ${  wrk.name  } 登录失效，请更新 Code`,
                    accountId, wrk.name);
                const account = findAccount(accountId);
                const isWx = String(account && account.platform || '') === 'wx';
                if (!isWx && account?.loginType === 'napcat_open_auth') {
                    resetLoginSince(accountId);
                    stopWorker(accountId);
                    if (typeof scheduleAutoRelogin === 'function') scheduleAutoRelogin(accountId, 'ws_400');
                } else if (!isWx) {
                    // QQ 号没有可再生凭证：刷不回来，继续按阶梯重试只会
                    // 反复用已失效的 Code 撞 400，日志刷屏还拖着别的号一起掉。
                    // 这里直接停下，等用户重新扫码。
                    log('警告', `账号 ${wrk.name} 的 Code 已失效（QQ 号无法自动刷新），已停止，请重新扫码`, {
                        accountId, accountName: wrk.name
                    });
                    addAccountLog('ws_400_need_rescan', 'Code 已失效，请重新扫码', accountId, wrk.name);
                resetLoginSince(accountId);
                    wrk.stopping = true;
                    stopWorker(accountId);
                } else if (typeof refreshAccountCode === 'function') {
                    const existingRefresh = credentialRefreshes.get(accountId);
                    if (existingRefresh?.proc !== proc) {
                        const task = Promise.resolve(refreshAccountCode(accountId, 'ws_400'))
                            .then(ok => {
                                if (!isCurrentWorker(accountId, wrk)) return;
                                if (!ok && typeof scheduleAutoRelogin === 'function') {
                                    scheduleAutoRelogin(accountId, 'ws_400_refresh_failed');
                                }
                            })
                            .finally(() => {
                                if (credentialRefreshes.get(accountId)?.task === task) {
                                    credentialRefreshes.delete(accountId);
                                }
                            });
                        credentialRefreshes.set(accountId, { proc, task });
                    }
                }
            }
        } else if (msg.type === 'watchdog_pong') {
            wrk.lastPongAt = Date.now();
            wrk.watchdogMisses = 0;
        } else if (msg.type === 'account_kicked') {
            // 同 ws_reconnect_failed：停止中的 Worker 补发的顶号消息不应再触发停止/重登流程
            if (wrk && wrk.stopping) return;
            // 被踢下线
            const reason = msg.reason || '未知';
            log('系统', `账号 ${  wrk.name  } 被踢下线，已自动停止账号`, {
                accountId: String(accountId),
                accountName: wrk.name
            });

            notifyAbnormalOffline(accountId, wrk, `kickout:${reason}`);
            addAccountLog('kickout_stop',
                `账号 ${  wrk.name  } 被踢下线，已自动停止`,
                accountId, wrk.name, { reason });

            resetLoginSince(accountId);
            const stopRelogin = shouldStopAutoRelogin(accountId, reason);
            stopWorker(accountId);
            if (stopRelogin) {
                log('警告', `账号 ${wrk.name} 短时间内多次被其他终端顶号，已停止自动重登（继续重登只会互相顶）。请关掉在别处登录的这个号，或手动启动`,
                    { accountId: String(accountId), accountName: wrk.name, reason });
                addAccountLog('kickout_auto_relogin_disabled',
                    '多次被其他终端顶号，已停止自动重登（请检查别处是否还登着这个号）',
                    accountId, wrk.name, { reason });
            } else if (typeof scheduleAutoRelogin === 'function') {
                scheduleAutoRelogin(accountId, `kickout:${reason}`);
            }
        } else if (msg.type === 'ws_reconnect_failed') {
            // 正在被（手动或自动）停止的 Worker 在退出前可能还会补发这条消息：
            // 如果这里不去理会、不重新排程自动重登，就可以避免「点了停止却被拉回运行中」。
            if (wrk && wrk.stopping) {
                log('系统', `账号 ${  wrk.name  } 已在停止中，忽略掉线重试消息`, {
                    accountId: String(accountId), accountName: wrk.name
                });
                return;
            }
            const reason = msg.reason || '未知';
            log('系统', `账号 ${  wrk.name  } 连接多次重试失败，已自动停止账号`, {
                accountId: String(accountId),
                accountName: wrk.name
            });

            notifyAbnormalOffline(accountId, wrk, `ws_reconnect_failed:${reason}`);
            addAccountLog('ws_reconnect_failed',
                `账号 ${  wrk.name  } 连接多次重试失败，已自动停止`,
                accountId, wrk.name, { reason });

            resetLoginSince(accountId);
            stopWorker(accountId);
            if (typeof scheduleAutoRelogin === 'function') {
                scheduleAutoRelogin(accountId, `ws_reconnect_failed:${reason}`);
            }
        } else if (msg.type === 'client_version_update') {
            const clientVersion = cleanText(msg.clientVersion);
            if (clientVersion && typeof updateSystemClientVersion === 'function') {
                const changed = updateSystemClientVersion(clientVersion);
                if (changed) {
                    log('系统', `已根据服务端 WebSocket 回包更新游戏版本: ${clientVersion}`, {
                        accountId: String(accountId), accountName: wrk.name
                    });
                    addAccountLog('client_version_update',
                        `服务端已自动更新游戏版本: ${clientVersion}`,
                        accountId, wrk.name, { previous: cleanText(msg.previous) });
                }
            }
        } else if (msg.type === 'automation_patch') {
            const patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : {};
            if ((patch.automation && typeof patch.automation === 'object')
                || patch.friendBadRetryDate !== undefined) {
                const store = require('../models/store');
                store.applyConfigSnapshot(patch, { accountId });
                const currentWrk = workers[accountId];
                if (currentWrk && currentWrk.process) {
                    currentWrk.process.send({
                        type: 'config_sync',
                        config: buildConfigSnapshotForAccount(accountId)
                    });
                }
            }
        } else if (msg.type === 'bag_seed_priority_sync') {
            const store = require('../models/store');
            store.applyConfigSnapshot({
                bagSeedPriority: msg.priority,
                bagSeedKnownIds: msg.knownIds
            }, { accountId });
            const currentWrk = workers[accountId];
            if (currentWrk && currentWrk.process) {
                currentWrk.process.send({
                    type: 'config_sync',
                    config: buildConfigSnapshotForAccount(accountId)
                });
            }
        } else if (msg.type === 'api_response') {
            // API 响应
            const { id, result, error } = msg;
            scheduler.clear(`api_timeout_${  accountId  }_${  wrk.generation  }_${  id}`);

            const pending = wrk.requests.get(id);
            if (pending) {
                recordApiCall(pending, error ? 'error' : 'ok');
                if (error) pending.reject(restoreWorkerError(error, msg.errorDetails));
                else pending.resolve(result);
                wrk.requests.delete(id);
            } else {
                apiCallDiagnostics.lateResponses++;
            }
        } else if (msg.type === 'known_friend_gids_sync' || msg.type === 'known_friend_gid_remove') {
            const store = require('../models/store');
            const current = store.getKnownFriendGids(accountId);
            const validGid = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
            let next;
            if (msg.type === 'known_friend_gids_sync') {
                if (!Array.isArray(msg.gids)) return;
                next = [...new Set([...current, ...msg.gids.filter(validGid)])];
            } else {
                if (!validGid(msg.gid)) return;
                next = current.filter(gid => gid !== msg.gid);
            }
            if (next.length !== current.length || next.some((gid, index) => gid !== current[index])) {
                store.setKnownFriendGids(accountId, next);
            }
            // Persist before sending any configuration back to the worker. Later
            // blacklist/settings updates must include the newly imported GIDs.
            proc.send({ type: 'config_sync', config: buildConfigSnapshotForAccount(accountId) });
        } else if (msg.type === 'friend_blacklist_add') {
            // 好友黑名单添加
            const gid = Number(msg.gid) || 0;
            if (gid > 0) {
                const { addFriendToBlacklist } = require('../models/store');
                addFriendToBlacklist(accountId, gid);
                log('好友', `已将好友 ${  msg.friendName || `GID:${  gid}`  } 加入黑名单`, {
                    accountId: String(accountId),
                    accountName: wrk.name,
                    friendGid: gid,
                    friendName: msg.friendName,
                    reason: msg.reason
                });

                // 同步黑名单到 Worker
                const currentWrk = workers[accountId];
                if (currentWrk && currentWrk.process) {
                    currentWrk.process.send({
                        type: 'config_sync',
                        config: buildConfigSnapshotForAccount(accountId)
                    });
                }
            }
        }
    }

    function findAccount(accountId) {
        const data = typeof getAccounts === 'function' ? getAccounts() : { accounts: [] };
        return (data.accounts || []).find(account => String(account.id) === String(accountId));
    }

    const persistInactiveActivities = () => {
        try {
            const changed = require('../models/store').persistInactiveActivityAutomation();
            for (const accountId of changed) {
                const wrk = workers[accountId];
                if (wrk?.process && !wrk.stopping) wrk.process.send({
                    type: 'config_sync', config: buildConfigSnapshotForAccount(accountId),
                });
            }
        } catch (error) {
            log('系统', `活动过期开关保存失败：${error.message}`);
        }
    };
    persistInactiveActivities();
    scheduler.setIntervalTask('inactive_activity_config', WATCHDOG_PING_MS, persistInactiveActivities);

    // 好友号池：每天挑一个空闲的微信账号读一小批等级/犬种（见 services/friend-pool-autoread.js）。
    // 实际读取在 worker 内执行，会先等自动任务收尾、再暂停好友同步，尽量不打断巡查。
    const kickFriendPoolAutoRead = () => {
        try {
            const { maybeRunDailyAutoRead } = require('../services/friend-pool-autoread');
            const accountList = (typeof getAccounts === 'function' ? (getAccounts().accounts || []) : [])
                .map((account) => ({ id: account.id, name: account.name, platform: account.platform }));
            const isAccountAvailable = (accountId) => {
                const wrk = workers[String(accountId)];
                return !!(wrk && wrk.process && !wrk.stopping && wrk.status?.connection?.connected);
            };
            maybeRunDailyAutoRead({ accounts: accountList, callWorkerApi, isAccountAvailable })
                .then((result) => {
                    if (!result) return;
                    if (result.skipped) {
                        if (result.reason === '号池资料已齐全') log('好友', '每日自动读取等级：号池资料已齐全，跳过');
                        return;
                    }
                    log('好友', `每日自动读取等级：本轮读取 ${result.read} 条，共用 ${result.accounts.length} 个账号，待补资料 ${result.remaining} 条`);
                })
                .catch((error) => log('好友', `每日自动读取等级异常：${error && error.message ? error.message : error}`));
        } catch (error) {
            log('好友', `每日自动读取等级异常：${error && error.message ? error.message : error}`);
        }
    };
    // 启动 2 分钟后试一次，之后每 10 分钟轮询：每轮只读几小批，读完当天预算就停
    scheduler.setTimeoutTask('friend_pool_auto_read_boot', 120000, kickFriendPoolAutoRead);
    scheduler.setIntervalTask('friend_pool_auto_read', 10 * 60 * 1000, kickFriendPoolAutoRead);

    scheduler.setIntervalTask('watchdog_tick', WATCHDOG_PING_MS, () => {
        const now = Date.now();
        for (const [accountId, wrk] of Object.entries(workers)) {
            if (!wrk || wrk.stopping) continue;
            if (now - Number(wrk.lastPongAt || 0) > WATCHDOG_TIMEOUT_MS) {
                // 一次没回话不代表死了：worker 可能在等一串长请求、或者刚好在做重活。
                // 必须连续两次（约 WATCHDOG_PING_MS * 2）都没回，才认定它真的卡住，
                // 否则误杀一次就要用旧 Code 重连，反而把账号彻底搞掉。
                wrk.watchdogMisses = Number(wrk.watchdogMisses || 0) + 1;
                if (wrk.watchdogMisses < 2) {
                    log('警告', `账号 ${wrk.name} Worker 心跳延迟（第 ${wrk.watchdogMisses} 次），先观察一轮`, {
                        accountId, accountName: wrk.name
                    });
                    try { wrk.process.send({ type: 'watchdog_ping', at: now }); } catch { }
                    continue;
                }
                const history = (restartHistory.get(accountId) || [])
                    .filter(at => now - at < 60 * 60 * 1000);
                if (history.length >= WATCHDOG_MAX_RESTARTS) {
                    wrk.stopping = true;
                    notifyAbnormalOffline(accountId, wrk, 'worker_watchdog_stopped',
                        'offline_reminder', `账号 ${wrk.name} Worker 连续无响应，已发送下线提醒`);
                    stopWorker(accountId);
                    log('错误', `账号 ${wrk.name} Worker 连续无响应，已停止自动重启`, {
                        accountId, accountName: wrk.name
                    });
                    addAccountLog('worker_watchdog_stopped',
                        `Worker 一小时内已重启 ${WATCHDOG_MAX_RESTARTS} 次，停止账号`,
                        accountId, wrk.name);
                    continue;
                }
                history.push(now);
                restartHistory.set(accountId, history);
                const account = findAccount(accountId);
                log('错误', `账号 ${wrk.name} Worker 连续 ${Math.round(WATCHDOG_TIMEOUT_MS / 1000)} 秒无响应，正在自动重启`, {
                    accountId, accountName: wrk.name
                });
                if (account) {
                    try { Promise.resolve(restartWorker(account)).catch(error => reportStartError(account, error)); }
                    catch (error) { reportStartError(account, error); }
                }
                continue;
            }
            try { wrk.process.send({ type: 'watchdog_ping', at: now }); } catch { }
        }
    }, { preventOverlap: true });

    /**
     * 调用 Worker API（RPC）
     */
    function callWorkerApi(accountId, method, ...args) {
        const wrk = workers[accountId];
        if (!wrk) return Promise.reject(new Error('账号未运行'));

        // 检查最后一个参数是否包含 _timeoutMs
        const lastArg = args.at(-1);
        const customTimeout = lastArg && typeof lastArg === 'object' && lastArg._timeoutMs;
        const timeoutMs = customTimeout
            ? getApiTimeoutMs(method, true, lastArg._timeoutMs)
            : getApiTimeoutMs(method, false);

        const actualArgs = customTimeout ? args.slice(0, -1) : args;

        return new Promise((resolve, reject) => {
            const reqId = wrk.reqId++;
            wrk.requests.set(reqId, { resolve, reject, startedAt: Date.now(), timeoutMs,
                diagnosticMethod: diagnosticMethods.has(method) ? method : 'other' });

            // API 超时保护
            scheduler.setTimeoutTask(`api_timeout_${  accountId  }_${  wrk.generation  }_${  reqId}`, timeoutMs, () => {
                if (wrk.requests.has(reqId)) {
                    recordApiCall(wrk.requests.get(reqId), 'timeout');
                    wrk.requests.delete(reqId);
                    reject(workerApiError(method, timeoutMs, accountId));
                }
            });

            wrk.process.send({
                type: 'api_call',
                id: reqId,
                method,
                args: actualArgs
            });
        });
    }

    return {
        startWorker,
        startAccountWorker,
        assertAccountStartAllowed,
        stopWorker,
        stopAccountWorker,
        detachAllWorkers,
        restartWorker,
        callWorkerApi,
        getDiagnosticState,
        // 插件宿主注入点：admin server 侧建好 host 后回填，供新 worker 启动时同步插件清单
        setPluginHost: (host) => { pluginHostRef = host || null; },
        getResourceStatus: () => ({
            policy: resourcePolicy,
            runtime: resourceMonitor.snapshot(),
            governor: { active: activePermits.size, queued: permitQueue.length }
        }),
        dispose: () => {
            for (const [accountId, wrk] of Object.entries(workers)) {
                cancelPendingOfflineReminder(accountId, wrk);
            }
            scheduler.dispose();
            resourceMonitor.dispose();
        },
        maybeReleaseNapcatQq
    };
}

module.exports = { createWorkerManager };
