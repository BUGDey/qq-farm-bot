const { createScheduler } = require('../services/scheduler');
const wxLoginAdapter = require('../services/wx-login-adapter');
const kickGuard = require('../services/kick-guard');

// 掉线后的重登阶梯：先快后慢。前四次在 5 分钟内试完，
// 超过阶梯再退回用户配置的定时间隔，避免拿凭证猛砸服务器。
const RELOGIN_LADDER_MS = [10 * 1000, 30 * 1000, 90 * 1000, 300 * 1000];

function reloginDelayMs(attempt, intervalMinutes = 60) {
  const index = Math.max(0, (Number(attempt) || 1) - 1);
  if (index < RELOGIN_LADDER_MS.length) return RELOGIN_LADDER_MS[index];
  return Math.max(1, Number(intervalMinutes) || 60) * 60000;
}

function createAutoCodeRefreshService(deps) {
  const {
    store,
    getAccounts,
    addOrUpdateAccount,
    resolveWorkerControls,
    log,
    addAccountLog,
    isAccountOnline = () => false,
    napcatLogin,
  } = deps;

  const scheduler = (deps.createScheduler || createScheduler)('auto_code_refresh');
  const recoveryState = new Map();
  const stopped = new Set();
  const generations = new Map();
  const onlineGenerations = new Map();
  const reloginStreak = new Map();
  const inFlight = new Map();
  const pendingRelogins = new Set();
  const MAX_DAILY_RECOVERIES = 8;
  const MAX_CONSECUTIVE_FAILURES = 3;

  function getRecoveryState(accountId) {
    const date = new Date().toISOString().slice(0, 10);
    const current = recoveryState.get(String(accountId));
    if (!current || current.date !== date) {
      const fresh = { date, attempts: 0, failures: 0 };
      recoveryState.set(String(accountId), fresh);
      return fresh;
    }
    return current;
  }

  function isRecoveryReason(reason) {
    return ['ws_400', 'kickout:', 'ws_reconnect_failed:', 'refresh_failed', 'session_closed:', 'offline']
      .some(prefix => String(reason || '').includes(prefix));
  }

  function getTaskName(accountId) {
    return `refresh_${  String(accountId || '')}`;
  }

  function getKeepaliveTaskName(accountId) {
    return `wx_keepalive_${String(accountId || '')}`;
  }

  function findAccount(accountId) {
    const data = getAccounts();
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    return accounts.find(acc => String(acc.id) === String(accountId));
  }

  function normalizeConfig(accountId) {
    const cfg = store.getAutoCodeRefresh ? store.getAutoCodeRefresh(accountId) : null;
    return {
      enabled: cfg && cfg.enabled === true,
      intervalMinutes: Math.max(1, Math.min(1440, Number(cfg && cfg.intervalMinutes) || 60)),
    };
  }

  async function requestFarmCode(account) {
    const wxid = String(account && account.wxid || '').trim();
    if (!wxid) throw new Error('账号缺少 wxid，无法自动刷新 Code');

    if (!account.loginBuffer) throw new Error('账号缺少应用宝登录凭据，请重新扫码登录');
    if (account.refreshtoken) {
      const keepalive = await wxLoginAdapter.keepWxCredentialAlive(account);
      if (!keepalive.Success) throw new Error(keepalive.Message || '微信凭证续期失败');
    }
    const local = await wxLoginAdapter.getFarmCode(wxid, { accountId: account.id });
    if (local.Success && local.Data && local.Data.code) return String(local.Data.code);
    throw new Error(local.Message || '进程内获取 Code 失败');
  }

  function refreshAccountCode(accountId, reason = 'timer') {
    const key = String(accountId);
    if (inFlight.has(key)) return inFlight.get(key);
    const task = executeRefresh(accountId, reason).finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
    inFlight.set(key, task);
    return task;
  }

  async function executeRefresh(accountId, reason) {
    const key = String(accountId);
    if (stopped.has(key)) return false;
    const generation = generations.get(key) || 0;
    const cancelled = () => stopped.has(key) || (generations.get(key) || 0) !== generation;
    const account = findAccount(accountId);
    if (!account) return false;

    const qq = account.platform !== 'wx' && account.loginType === 'napcat_open_auth';
    if (account.platform !== 'wx' && !qq) return false;
    const onlineGeneration = onlineGenerations.get(key) || 0;
    const accountCancelled = () => cancelled() || (qq && (
      !normalizeConfig(accountId).enabled
      || !findAccount(key) || findAccount(key).desiredState === 'stopped'
      || String(findAccount(key).uin || findAccount(key).qq || '') !== String(account.uin || account.qq || '')
      || findAccount(key).username !== account.username
      || findAccount(key).loginType !== account.loginType));
    const qqCancelled = () => accountCancelled() || (qq && (isAccountOnline(key)
      || (onlineGenerations.get(key) || 0) !== onlineGeneration));
    if (qqCancelled()) return false;

    const recovery = isRecoveryReason(reason) ? getRecoveryState(accountId) : null;
    if (recovery && (recovery.attempts >= MAX_DAILY_RECOVERIES
      || recovery.failures >= MAX_CONSECUTIVE_FAILURES)) {
      addAccountLog('auto_relogin_blocked', '自动重登已熔断，请检查网络或重新扫码',
        account.id, account.name, { reason, ...recovery });
      return false;
    }
    if (recovery) recovery.attempts += 1;

    try {
      const result = qq
        ? await (napcatLogin || require('../services/napcat-login')).refreshSavedAccount(account)
        : await requestFarmCode(account);
      if (qqCancelled()) return false;
      const code = typeof result === 'string' ? result : String(result?.code || '').trim();
      if (!code) throw new Error('自动登录未返回 Code');
      if (qq) {
        const boundUin = String(account.uin || account.qq || '').trim();
        if (!boundUin || String(result?.uin || '').trim() !== boundUin) {
          throw new Error('NapCat 当前QQ与目标账号不匹配');
        }
        const boundOpenId = String(account.openId || account.openID || account.openid || '').trim();
        const returnedOpenId = String(result?.openId || result?.openID || result?.openid || '').trim();
        if (boundOpenId && returnedOpenId && boundOpenId.toUpperCase() !== returnedOpenId.toUpperCase()) {
          throw new Error('NapCat 当前QQ与目标农场账号不匹配');
        }
      }
      const nextAccount = { ...findAccount(accountId), code,
        ...(qq ? { qqFriendOpenIds: result.friendOpenIds || null,
          friendOpenIdsError: result.friendOpenIdsError || '',
          qqFriendImportResult: { status: 'pending', total: Number(result.friendOpenIds?.qqFriendCount) || 0,
            converted: 0,
            imported: 0, failed: 0, error: '', updatedAt: Date.now() } } : {}),
        ...(qq && result.channelId ? { napcatChannelId: String(result.channelId) } : {}) };
      addOrUpdateAccount(nextAccount);

      const controls = typeof resolveWorkerControls === 'function' ? (resolveWorkerControls() || {}) : {};
      if (typeof controls.restartWorker === 'function') {
        const runtimeAccount = qq ? { ...nextAccount,
          friendOpenIdsError: String(result.friendOpenIdsError || '') } : nextAccount;
        await controls.restartWorker(runtimeAccount, { canStart: () => !qqCancelled() });
      }
      // Online events from this replacement are success, not cancellation.
      // canStart still checks online/generation immediately before creating it.
      if (accountCancelled()) return false;

      addAccountLog('auto_code_refresh', `自动刷新 Code 成功，已重启账号: ${  account.name}`,
        account.id, account.name, { reason });
      log('系统', `自动刷新 Code 成功: ${  account.name}`, {
        accountId: String(account.id),
        accountName: account.name,
      });
      if (recovery) recovery.failures = 0;
      reloginStreak.delete(String(accountId));
      return true;
    } catch (err) {
      if (qqCancelled()) return false;
      if (recovery) recovery.failures += 1;
      addAccountLog('auto_code_refresh_failed', `自动刷新 Code 失败: ${  err.message}`,
        account.id, account.name, { reason });
      log('错误', `自动刷新 Code 失败: ${  account.name  } - ${  err.message}`, {
        accountId: String(account.id),
        accountName: account.name,
      });
      if (qq && recovery) scheduleRelogin(accountId, reason);
      return false;
    }
  }

  function scheduleAccount(accountId, { resumeStopped = false } = {}) {
    const savedAccount = findAccount(accountId);
    const savedQq = savedAccount && savedAccount.platform !== 'wx' && savedAccount.loginType === 'napcat_open_auth';
    if (!savedQq || resumeStopped) stopped.delete(String(accountId));
    const cfg = normalizeConfig(accountId);
    const taskName = getTaskName(accountId);
    scheduler.clear(taskName);
    scheduler.clear(getKeepaliveTaskName(accountId));

    const account = findAccount(accountId);
    // QQ uses an offline-only timeout, never an online Code rotation interval.
    if (account && account.platform !== 'wx' && account.loginType === 'napcat_open_auth') {
      cancelRelogin(accountId);
      if (cfg.enabled) scheduleRelogin(accountId, 'offline');
      return;
    }
    if (!account || account.platform !== 'wx') return;

    if (!String(account.wxid || '').trim()) {
      log('系统', '自动刷新 Code 未启动: 账号缺少 wxid', {
        accountId: String(accountId),
        accountName: account.name || '',
      });
      return;
    }

    if (account.loginBuffer && account.refreshtoken) {
      scheduler.setIntervalTask(getKeepaliveTaskName(accountId), 30 * 60000, async () => {
        const latest = findAccount(accountId);
        if (!latest) return;
        const result = await wxLoginAdapter.keepWxCredentialAlive(latest);
        if (!result.Success) {
          log('错误', `微信凭证保活失败: ${latest.name} - ${result.Message || '未知错误'}`, {
            accountId: String(accountId), accountName: latest.name,
          });
        }
      }, { preventOverlap: true });
    }

    if (!cfg.enabled) return;

    scheduler.setIntervalTask(taskName, cfg.intervalMinutes * 60000, () => {
      // 刚被其他终端顶号时先让路：刷完重启只会再被顶一次，白白耗掉一次凭证
      if (kickGuard.isRecentlyKicked(accountId)) {
        const latest = findAccount(accountId);
        log('系统', `跳过本轮自动刷新：账号 ${latest ? latest.name : accountId} 刚被其他终端顶号，先让路`, {
          accountId: String(accountId),
          accountName: latest ? latest.name : '',
        });
        return;
      }
      refreshAccountCode(accountId, 'timer');
    }, { preventOverlap: true });

    log('系统', `自动刷新 Code 已启用: ${  account.name  }，间隔 ${  cfg.intervalMinutes  } 分钟`, {
      accountId: String(accountId),
      accountName: account.name,
    });
  }

  function rescheduleAll() {
    scheduler.clearAll();
    const data = getAccounts();
    const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
    for (const account of accounts) {
      if (!stopped.has(String(account.id))) scheduleAccount(account.id);
    }
  }

  function cancelRelogin(accountId, { online = false } = {}) {
    const key = String(accountId);
    const target = online ? onlineGenerations : generations;
    target.set(key, (target.get(key) || 0) + 1);
    pendingRelogins.delete(key);
    reloginStreak.delete(key);
    scheduler.clear(`relogin_${key}`);
  }

  function stopAccount(accountId) {
    const key = String(accountId);
    stopped.add(key);
    cancelRelogin(accountId);
    scheduler.clear(getTaskName(accountId));
    scheduler.clear(getKeepaliveTaskName(accountId));
    scheduler.clear(`relogin_${String(accountId || '')}`);
  }

  function scheduleRelogin(accountId, reason = 'offline') {
    if (stopped.has(String(accountId))) return false;
    const cfg = normalizeConfig(accountId);
    if (!cfg.enabled) return false;
    const account = findAccount(accountId);
    const qq = account && account.platform !== 'wx' && account.loginType === 'napcat_open_auth';
    if (!account || (qq ? (!String(account.uin || account.qq || '').trim()
      || account.desiredState === 'stopped' || isAccountOnline(String(accountId))) : !account.loginBuffer)) return false;
    if (qq && pendingRelogins.has(String(accountId))) return true;
    const recovery = getRecoveryState(accountId);
    if (recovery.attempts >= MAX_DAILY_RECOVERIES
      || recovery.failures >= MAX_CONSECUTIVE_FAILURES) {
      addAccountLog('auto_relogin_blocked', '自动重登次数已达上限，请检查网络或重新扫码',
        account.id, account.name, { reason, ...recovery });
      return false;
    }
    const taskName = `relogin_${String(accountId || '')}`;
    scheduler.clear(taskName);
    const key = String(accountId);
    const attempt = (reloginStreak.get(key) || 0) + 1;
    reloginStreak.set(key, attempt);
    // QQ saved-profile authorization is delayed by the configured minutes;
    // WeChat retains its established fast-to-slow ladder.
    const delayMs = qq ? cfg.intervalMinutes * 60000 : reloginDelayMs(attempt, cfg.intervalMinutes);
    pendingRelogins.add(key);
    scheduler.setTimeoutTask(taskName, delayMs, () => {
      pendingRelogins.delete(key);
      return refreshAccountCode(accountId, reason);
    });
    const human = delayMs >= 60000 ? `${Math.round(delayMs / 60000)} 分钟` : `${Math.round(delayMs / 1000)} 秒`;
    log('系统', `账号 ${account.name} 将在 ${human}后自动刷新凭证并重登（第 ${attempt} 次）`, {
      accountId: String(accountId), accountName: account.name, reason, attempt, delayMs,
    });
    return true;
  }

  return {
    refreshAccountCode,
    scheduleAccount,
    rescheduleAll,
    stopAccount,
    cancelRelogin,
    scheduleRelogin,
    reloginDelayMs,
  };
}

module.exports = { createAutoCodeRefreshService, reloginDelayMs };
