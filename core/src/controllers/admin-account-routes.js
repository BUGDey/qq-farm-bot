const { getAccountOwner } = require("./admin-account-access");
const { isElevatedRole } = require("../config/user-system");

function createLogQuery(query) {
  return {
    limit: Number.parseInt(query.limit) || 100,
    tag: query.tag || "",
    module: query.module || "",
    event: query.event || "",
    keyword: query.keyword || "",
    isWarn: query.isWarn,
    timeFrom: query.timeFrom || "",
    timeTo: query.timeTo || "",
  };
}

function isSuperAdminUser(user) {
  return user && user.role === "super_admin";
}

function hasWxRefreshIdentity(account) {
  return !!String((account && account.wxid) || "").trim();
}

const PROTECTED_WX_CREDENTIAL_FIELDS = [
  "loginBuffer",
  "refreshtoken",
  "accesstoken",
  "refreshToken",
  "accessToken",
];

function stripProtectedWxCredentials(source) {
  const result = { ...(source && typeof source === "object" ? source : {}) };
  for (const field of PROTECTED_WX_CREDENTIAL_FIELDS) delete result[field];
  return result;
}

const HAR_CODE_MAX_LENGTH = 4096;
const HAR_GIDS_MAX_COUNT = 10000;
const HAR_MIXED_FIELDS = [
  ...PROTECTED_WX_CREDENTIAL_FIELDS, 'gatewayUrl', 'wxid', 'wxSessionId',
  'wxLoginTaskId', 'napcatLoginTaskId', 'napcatChannelId', 'openId', 'openid',
  'uin', 'qqFriendOpenIds', 'qqFriendImportResult', 'friendOpenIdsError',
];

function validateHarLogin(body, store) {
  if (store?.getLoginFeatureFlags?.().harLogin !== true) return { error: 'HAR 登录功能未开启', status: 403 };
  if (body.platform !== 'qq') return { error: 'HAR 登录仅支持 QQ 平台', status: 400 };
  if (HAR_MIXED_FIELDS.some(field => Object.hasOwn(body, field))) {
    return { error: 'HAR 登录不能混用其他登录凭据或会话', status: 400 };
  }
  if (typeof body.code !== 'string' || !body.code.trim() || body.code.length > HAR_CODE_MAX_LENGTH
    || /[\s\u0000-\u001f\u007f]/.test(body.code.trim())) {
    return { error: 'HAR Code 无效或超出长度限制', status: 400 };
  }
  if (!Array.isArray(body.knownFriendGids) || body.knownFriendGids.length > HAR_GIDS_MAX_COUNT) {
    return { error: 'HAR 好友 GID 列表无效或超过 10000 条', status: 400 };
  }
  const gids = new Set();
  for (const gid of body.knownFriendGids) {
    if (typeof gid !== 'string' || !/^[1-9]\d*$/.test(gid) || !Number.isSafeInteger(Number(gid))) {
      return { error: 'HAR 好友 GID 必须为正安全整数', status: 400 };
    }
    gids.add(Number(gid));
  }
  return { gids: [...gids] };
}

const CLIENT_VERSION_RE = /^\d+(?:\.\d+){2,4}_\d{8}$/;

function parseOfficialGatewayUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "wss:"
    || url.hostname !== "gate-obt.nqf.qq.com"
    || url.pathname !== "/prod/ws") return null;
  const code = String(url.searchParams.get("code") || "").trim();
  const clientVersion = String(url.searchParams.get("ver") || "").trim();
  if (!code || !CLIENT_VERSION_RE.test(clientVersion)) return null;
  return { code, clientVersion };
}

function syncGatewayClientVersion(gateway, store, updateRuntimeConfig) {
  if (!gateway || !store || typeof store.getSystemConfig !== "function") return false;
  const currentSystemConfig = store.getSystemConfig() || {};
  if (String(currentSystemConfig.clientVersion || "") === gateway.clientVersion) return false;
  const savedSystemConfig = store.setSystemConfig({
    ...currentSystemConfig,
    clientVersion: gateway.clientVersion,
  });
  if (savedSystemConfig && typeof updateRuntimeConfig === "function") {
    updateRuntimeConfig(savedSystemConfig);
  }
  return !!savedSystemConfig;
}

function registerAdminAccountRoutes({
  app,
  provider,
  getIo,
  addOrUpdateAccount,
  deleteAccount,
  findAccountByRef,
  getAccountsForUser,
  getAccountIdFromRequest,
  resolveAccountReference,
  canAccessAccount,
  getAccessibleAccountIdsFromRequest,
  userStore,
  sendProviderError,
  store,
  updateRuntimeConfig,
}) {
  app.get("/api/accounts", (req, res) => {
    try {
      const currentUser = req.currentUser;
      let data;
      if (currentUser) {
        // 所有登录用户可见全部账号（仅展示）；能否操作由接口层的归属校验决定
        // （仅超级管理员不受归属限制，普通用户与管理员都只能控制本人添加的账号）。
        // owner 为归一化后的创建者/绑定用户字段（优先 owner，兼容旧数据回落 username）。
        const accounts = provider.getAccounts();
        const allAccounts = accounts && Array.isArray(accounts.accounts) ? accounts.accounts : null;
        if (allAccounts) {
          // 账号可见性开关（全局设置）：关闭时普通用户只能看到自己添加的账号；
          // 管理员及以上不受限。默认关闭。
          const canSeeAll = isElevatedRole(currentUser.role) || store.getUsersSeeAllAccounts();
          const isSuper = isSuperAdminUser(currentUser);
          const selfName = String(currentUser.username || "").trim();
          // 开启"普通用户可见全部账号"后，他人账号的创建者展示脱敏（仅超管与本人保持全显）。
          // username 字段保留原值供功能引用；展示层（ownerLabel）优先取 owner，因此展示为掩码。
          const maskOwnerName = owner => (owner ? `${owner.slice(0, 1)}***` : owner);
          const baseAccounts = canSeeAll
            ? allAccounts
            : allAccounts.filter(account => getAccountOwner(account) === selfName);
          const visibleAccounts = baseAccounts.map((account) => {
            const owner = getAccountOwner(account);
            const next = { ...account, owner };
            if (canSeeAll && !isSuper && owner !== selfName) {
              next.owner = maskOwnerName(owner);
            }
            return next;
          });
          data = {
            ...accounts,
            accounts: visibleAccounts,
          };
        } else {
          data = accounts;
        }
      } else {
        data = { accounts: [], nextId: 1 };
      }
      res.json({ ok: true, data });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  app.post("/api/accounts/refresh-wx-codes", async (req, res) => {
    try {
      const currentUser = req.currentUser;
      if (!currentUser) {
        return res.status(401).json({ ok: false, error: "未登录" });
      }
      if (!provider || typeof provider.refreshAccountCode !== "function") {
        return res.status(500).json({ ok: false, error: "自动刷新服务不可用" });
      }

      const allAccounts = getAccountsForUser();
      // 仅超级管理员可刷新全部账号的微信 Code；管理员与普通用户都只能刷本人添加的账号
      const accessibleAccounts = isSuperAdminUser(currentUser)
        ? allAccounts
        : allAccounts.filter(
            (account) => account && getAccountOwner(account) === String(currentUser.username || "").trim(),
          );
      const targetAccounts = accessibleAccounts.filter(hasWxRefreshIdentity);

      if (targetAccounts.length === 0) {
        return res.json({
          ok: false,
          error: "没有可刷新的微信账号",
          data: { total: 0, success: 0, failed: 0, skipped: accessibleAccounts.length },
        });
      }

      const results = [];
      for (const account of targetAccounts) {
        try {
          const result = await provider.refreshAccountCode(account.id);
          const success = result && result.ok !== false;
          results.push({
            accountId: account.id,
            name: account.name || account.nick || account.id,
            ok: success,
            error: success ? "" : "刷新失败",
          });
        } catch (error) {
          results.push({
            accountId: account.id,
            name: account.name || account.nick || account.id,
            ok: false,
            error: error.message || "刷新失败",
          });
        }
      }

      const success = results.filter((item) => item.ok).length;
      const failed = results.length - success;
      res.json({
        ok: failed === 0,
        data: {
          total: results.length,
          success,
          failed,
          skipped: accessibleAccounts.length - targetAccounts.length,
          results,
        },
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  app.post("/api/account/remark", (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const accountRef =
        body.id || body.accountId || body.uin || req.headers["x-account-id"];
      const account = findAccountByRef(getAccountsForUser(), accountRef);
      if (!account || !account.id) {
        return res.status(404).json({ ok: false, error: "Account not found" });
      }
      // 改备注也属于控制操作：仅归属用户或超级管理员可执行
      if (!canAccessAccount(req, String(account.id))) {
        return res.status(403).json({ ok: false, error: "无权访问此账号" });
      }

      const remark = String(
        body.remark !== undefined ? body.remark : body.name || "",
      ).trim();
      if (!remark) {
        return res.status(400).json({ ok: false, error: "Missing remark" });
      }

      const accountId = String(account.id);
      const data = addOrUpdateAccount({ id: accountId, name: remark });
      if (provider && typeof provider.setRuntimeAccountName === "function") {
        provider.setRuntimeAccountName(accountId, remark);
      }
      if (provider && provider.addAccountLog) {
        provider.addAccountLog("update", `更新账号备注: ${  remark}`, accountId, remark);
      }
      res.json({ ok: true, data });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  app.post("/api/accounts", async (req, res) => {
    try {
      const rawBody = req.body && typeof req.body === "object" ? req.body : {};
      const isHarLogin = rawBody.loginType === 'har';
      const harImport = isHarLogin ? validateHarLogin(rawBody, store) : null;
      if (harImport?.error) return res.status(harImport.status).json({ ok: false, error: harImport.error });
      const body = isHarLogin
        ? Object.fromEntries(['id', 'name', 'code', 'platform', 'loginType', 'startAfterSave']
          .filter(field => Object.hasOwn(rawBody, field)).map(field => [field, rawBody[field]]))
        : stripProtectedWxCredentials(rawBody);
      // GIDs are trusted only after the dedicated HAR validation, never as account metadata.
      delete body.knownFriendGids;
      if (isHarLogin) body.code = body.code.trim();
      const gateway = parseOfficialGatewayUrl(body.gatewayUrl);
      if (body.gatewayUrl && !gateway) {
        return res.status(400).json({ ok: false, error: "WebSocket URL 无效或缺少有效的 code/ver" });
      }
      if (gateway) body.code = gateway.code;
      delete body.gatewayUrl;
      delete body.qqFriendOpenIds;
      delete body.friendOpenIdsError;
      delete body.qqFriendImportResult;
      delete body.napcatChannelId;
      let qqBinding = null;
      const qqTaskId = String(body.napcatLoginTaskId || "").trim();
      if (qqTaskId) {
        if (!req.currentUser) return res.status(401).json({ ok: false, error: "请先登录" });
        const login = require("../services/napcat-login");
        qqBinding = login.peekPendingQqInfo(qqTaskId, req.currentUser.username);
        if (!qqBinding || !qqBinding.code || !qqBinding.uin) {
          return res.status(400).json({ ok: false, error: "QQ 登录会话无效或已过期，请重新登录" });
        }
        if ((body.platform && body.platform !== "qq")
          || (body.uin && String(body.uin) !== String(qqBinding.uin))
          || (body.openId && String(body.openId) !== String(qqBinding.openId))
          || body.wxSessionId || body.wxLoginTaskId) {
          return res.status(400).json({ ok: false, error: "QQ 登录会话与账号参数不一致" });
        }
        if (qqBinding.accountId) {
          const boundId = String(qqBinding.accountId);
          if (body.id && String(resolveAccountReference(body.id) || body.id) !== boundId) {
            return res.status(400).json({ ok: false, error: "快速登录必须更新原账号" });
          }
          const existing = getAccountsForUser().find(account => String(account.id) === boundId);
          if (!existing || !canAccessAccount(req, boundId)
            || String(existing.uin || "") !== String(qqBinding.uin)) {
            return res.status(403).json({ ok: false, error: "快速登录账号已变更或无权访问" });
          }
          body.id = boundId;
        }
        Object.assign(body, {
          platform: "qq", loginType: "napcat_open_auth", code: qqBinding.code,
          uin: String(qqBinding.uin),
          ...(qqBinding.openId ? { openId: String(qqBinding.openId) } : {}),
          napcatChannelId: String(qqBinding.channelId || "default"),
          qqFriendOpenIds: qqBinding.friendOpenIds || null,
          friendOpenIdsError: qqBinding.friendOpenIdsError || '',
          qqFriendImportResult: { status: 'pending', total: Number(qqBinding.friendOpenIds?.qqFriendCount) || 0,
            converted: 0,
            imported: 0, failed: 0, error: '', updatedAt: Date.now() },
        });
      }
      delete body.napcatLoginTaskId;
      const startAfterSave = body.startAfterSave === true;
      delete body.startAfterSave;
      const currentUser = req.currentUser;
      const isUpdate = !!body.id;
      const isSuperAdmin = isSuperAdminUser(currentUser);

      // App 扫码登录保存账号时只带 wxLoginTaskId（没有 wxSessionId/wxid）：
      // 补齐扫码会话与 wxid，下面既有的凭证写入与消费逻辑即可复用，保证自动续期可用。
      if (body.wxLoginTaskId && currentUser) {
        const { pendingWxBinding } = require("./mobile-login-compat");
        const binding = pendingWxBinding(body.wxLoginTaskId, currentUser.username);
        if (!binding) {
          return res.status(400).json({ ok: false, error: "微信扫码会话无效或已过期，请重新扫码" });
        }
        if ((body.wxSessionId && body.wxSessionId !== binding.sessionId)
          || (body.wxid && body.wxid !== binding.openid)
          || (body.platform && body.platform !== "wx")) {
          return res.status(400).json({ ok: false, error: "微信扫码任务与账号参数不一致" });
        }
        body.wxSessionId = binding.sessionId;
        body.wxid = binding.openid;
        body.platform = "wx";
        body.loginType = "wx_qr";
      }
      delete body.wxLoginTaskId;

      // 更新已有账号需要归属校验：仅超级管理员可绕过
      if (isUpdate && currentUser && !isSuperAdmin) {
        if (!canAccessAccount(req, resolveAccountReference(body.id))) {
          return res.status(403).json({ ok: false, error: "无权访问此账号" });
        }
      }

      // 新增账号时校验额度：额度卡可提升上限，超级管理员不受限制（-1 表示不限）
      if (!isUpdate && currentUser && !isSuperAdmin) {
        const accountCount = getAccountsForUser(currentUser.username).length;
        const quota = userStore.checkAccountQuota(currentUser, accountCount);
        if (!quota.ok) {
          return res.status(403).json({ ok: false, error: quota.error, quota });
        }
      }

      const resolvedId = isUpdate ? resolveAccountReference(body.id) : "";
      if (isHarLogin && isUpdate) {
        const existing = getAccountsForUser().find(account => String(account.id) === String(resolvedId || body.id));
        if (!existing) return res.status(404).json({ ok: false, error: '账号不存在' });
        if (existing.platform === 'wx' || hasWxRefreshIdentity(existing)) {
          return res.status(400).json({ ok: false, error: 'HAR 登录不能更新微信账号' });
        }
      }
      const nextAccount = isUpdate
        ? { ...body, id: resolvedId || String(body.id) }
        : body;

      // 扫码凭证只允许由同一登录用户持有的短期会话写入账号。
      if (body.wxSessionId && body.wxid && currentUser) {
        const wxLoginAdapter = require("../services/wx-login-adapter");
        const pending = wxLoginAdapter.peekPendingWxInfo(
          body.wxSessionId,
          body.wxid,
          currentUser.username,
        );
        if (!pending) {
          return res.status(400).json({ ok: false, error: "微信扫码会话无效或已过期，请重新扫码" });
        }
        Object.assign(nextAccount, {
          loginBuffer: pending.loginBuffer,
          refreshtoken: pending.refreshtoken,
          accesstoken: pending.accesstoken,
          avatar: pending.avatar || nextAccount.avatar || "",
          wxDefaultsApplied: true,
        });
      }

      // wxid 换绑后旧账号凭据绝不能继续使用；只有新的扫码会话可以重新写入。
      if (isUpdate) {
        const existing = getAccountsForUser().find(
          (account) => String(account.id) === String(nextAccount.id),
        );
        const wxidChanged = existing
          && Object.hasOwn(body, "wxid")
          && String(existing.wxid || "") !== String(body.wxid || "");
        if (wxidChanged && !body.wxSessionId) {
          Object.assign(nextAccount, {
            loginBuffer: "",
            refreshtoken: "",
            accesstoken: "",
          });
        }
      }

      let wasRunning = false;
      if (isUpdate && provider.isAccountRunning) {
        wasRunning = provider.isAccountRunning(nextAccount.id);
      }

      let onlyRenaming = false;
      let existingLoginBuffer = "";
      if (isUpdate) {
        const accounts = provider.getAccounts();
        const existing = accounts.accounts.find(
          (account) => account.id === nextAccount.id,
        );
        if (existing) {
          existingLoginBuffer = existing.loginBuffer || "";
          const keys = Object.keys(nextAccount);
          onlyRenaming =
            keys.length === 2 && keys.includes("id") && keys.includes("name");
        }
      }

      if (!isUpdate && currentUser) nextAccount.username = currentUser.username;
      const data = addOrUpdateAccount(nextAccount);
      if (isHarLogin) {
        const targetId = isUpdate ? String(nextAccount.id) : String(data.accounts.at(-1)?.id || '');
        if (!targetId) throw new Error('HAR 账号保存失败');
        const currentGids = store.getKnownFriendGids(targetId);
        store.setKnownFriendGids(targetId, [...new Set([...currentGids, ...harImport.gids])]);
        // Publish the persisted snapshot before restart so worker shutdown cannot retain stale GIDs.
        if (typeof provider.syncAccountConfig === 'function') provider.syncAccountConfig(targetId);
        else if (typeof provider.broadcastConfig === 'function') provider.broadcastConfig(targetId);
        if (wasRunning && typeof provider.clearFriendsCache === 'function') {
          await provider.clearFriendsCache(targetId);
        }
      }
      if (qqBinding) {
        require("../services/napcat-login").consumePendingQqInfo(qqTaskId, currentUser.username);
      }
      // 重新扫码 / 重新填码 = 一次全新登录：把「已运行」的计时锚点清零，从这次登录重新算。
      // 自动刷新 Code 走的是 restartWorker，不经过这里，所以累计时长不会被误清。
      try {
        const credentialChanged = isUpdate
          && nextAccount.loginBuffer !== undefined
          && String(nextAccount.loginBuffer || "") !== String(existingLoginBuffer || "");
        if (credentialChanged) {
          const accountStore = require("../models/store");
          const targetId = nextAccount.id
            || (Array.isArray(data.accounts) ? (data.accounts.at(-1) || {}).id : "");
          if (targetId && typeof accountStore.clearAccountLogin === "function") {
            accountStore.clearAccountLogin(targetId);
          }
        }
      } catch { /* 计时锚点清理失败不影响保存 */ }
      const clientVersionUpdated = syncGatewayClientVersion(gateway, store, updateRuntimeConfig);
      if (body.wxSessionId && body.wxid && currentUser) {
        const wxLoginAdapter = require("../services/wx-login-adapter");
        wxLoginAdapter.consumePendingWxInfo(body.wxSessionId, body.wxid, currentUser.username);
      }
      if (provider.addAccountLog) {
        const accountId = isUpdate
          ? String(nextAccount.id)
          : String((data.accounts.at(-1) || {}).id || "");
        const name = nextAccount.name || "";
        provider.addAccountLog(
          isUpdate ? "update" : "add",
          (isUpdate ? "更新账号: " : "添加账号: ") + (name || accountId),
          accountId,
          name,
        );
      }

      let autoRefreshEnabled = false;
      let startQueued = false;
      if (!isUpdate) {
        const created = data.accounts.at(-1);
        if (created) {
          const isNativeWxScan = created.platform === "wx"
            && created.loginType === "wx_qr"
            && !!body.wxSessionId;
          if (isNativeWxScan && typeof provider.saveAutoCodeRefresh === "function") {
            await provider.saveAutoCodeRefresh(created.id, {
              enabled: true,
              intervalMinutes: 60,
            });
            autoRefreshEnabled = true;
          }
          // 启动微信账号会包含凭证续期和 MMTLS 换 Code，不能阻塞新增账号响应。
          // 账号与刷新策略落盘后立即返回，启动任务在后台继续执行。
          startQueued = true;
          Promise.resolve(provider.startAccount(created.id)).catch((error) => {
            if (provider.addAccountLog) {
              provider.addAccountLog(
                "start_failed",
                `账号 ${created.name || created.id} 后台启动失败: ${isHarLogin ? '启动失败' : (error.message || error)}`,
                created.id,
                created.name || "",
              );
            }
          });
        }
      } else if (!onlyRenaming && (wasRunning || startAfterSave)) {
        startQueued = true;
        const startOperation = wasRunning
          ? provider.restartAccount(nextAccount.id)
          : provider.startAccount(nextAccount.id);
        Promise.resolve(startOperation).catch((error) => {
          if (provider.addAccountLog) {
            provider.addAccountLog(
              "start_failed",
              `账号 ${nextAccount.name || nextAccount.id} 后台启动失败: ${isHarLogin ? '启动失败' : (error.message || error)}`,
              nextAccount.id,
              nextAccount.name || "",
            );
          }
        });
      }

      // 使用 provider 的脱敏结果，避免把微信滚动凭证返回浏览器。
      res.json({
        ok: true,
        data: provider.getAccounts(),
        startup: { queued: startQueued, autoRefreshEnabled },
        clientVersion: gateway ? gateway.clientVersion : "",
        clientVersionUpdated,
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: req.body?.loginType === 'har' ? 'HAR 账号保存失败' : error.message });
    }
  });

  app.delete("/api/accounts/:id", (req, res) => {
    try {
      const accountId =
        resolveAccountReference(req.params.id) || String(req.params.id || "");
      if (!canAccessAccount(req, accountId)) {
        return res.status(403).json({ ok: false, error: "无权访问此账号" });
      }

      const accounts = provider.getAccounts();
      const account = findAccountByRef(accounts.accounts || [], req.params.id);
      provider.stopAccount(accountId);
      const data = deleteAccount(accountId);
      if (provider.addAccountLog) {
        provider.addAccountLog(
          "delete",
          `删除账号: ${  (account && account.name) || req.params.id}`,
          accountId,
          account ? account.name : "",
        );
      }
      res.json({ ok: true, data });
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  app.get("/api/account-logs", (req, res) => {
    try {
      const limit = Number.parseInt(req.query.limit) || 100;
      const currentUser = req.currentUser;
      const requestedAccountId = getAccountIdFromRequest(req);
      let logs = provider.getAccountLogs ? provider.getAccountLogs(limit) : [];
      if (!Array.isArray(logs)) logs = [];
      if (requestedAccountId) {
        if (!canAccessAccount(req, requestedAccountId)) {
          return res.status(403).json({ ok: false, error: "无权访问此账号" });
        }
        logs = logs.filter((log) => {
          const accountId = String(log.accountId || log.id || "");
          return accountId === requestedAccountId;
        });
      }
      if (currentUser) {
        const accessibleIds = getAccessibleAccountIdsFromRequest(req);
        logs = logs.filter((log) => {
          const accountId = log.accountId || log.id;
          return accessibleIds.includes(accountId);
        });
      }
      res.json(logs);
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  app.get("/api/logs", (req, res) => {
    const requestedAccountId = (req.query.accountId || "").toString().trim();
    const accountId = requestedAccountId
      ? requestedAccountId === "all"
        ? ""
        : resolveAccountReference(requestedAccountId)
      : getAccountIdFromRequest(req);
    const currentUser = req.currentUser;
    if (!currentUser) {
      return res.status(401).json({ ok: false, error: "未登录" });
    }
    if (accountId && !canAccessAccount(req, accountId)) {
      return res.status(403).json({ ok: false, error: "无权访问此账号" });
    }

    if (!accountId) {
      const accessibleIds = getAccessibleAccountIdsFromRequest(req);
      const mergedLogs = [];
      const query = createLogQuery(req.query);
      for (const accessibleId of accessibleIds) {
        const logs = provider.getLogs(accessibleId, query);
        if (Array.isArray(logs)) mergedLogs.push(...logs);
      }
      mergedLogs.sort((a, b) => (b.time || 0) - (a.time || 0));
      return res.json({ ok: true, data: mergedLogs.slice(0, query.limit) });
    }

    const query = createLogQuery(req.query);
    const logs = provider.getLogs(accountId, query);
    res.json({ ok: true, data: logs });
  });

  app.delete("/api/logs", (req, res) => {
    const accountId = getAccountIdFromRequest(req);
    if (!accountId) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing x-account-id" });
    }
    if (!canAccessAccount(req, accountId)) {
      return res.status(403).json({ ok: false, error: "无权访问此账号" });
    }

    try {
      const data = provider.clearLogs(accountId);
      const io = getIo();
      if (io && provider && typeof provider.getLogs === "function") {
        const accountLogs = provider.getLogs(accountId, { limit: 100 });
        io.to(`account:${  accountId}`).emit("logs:snapshot", {
          accountId,
          logs: Array.isArray(accountLogs) ? accountLogs : [],
        });
        const historicalAccountLogs =
          typeof provider.getAccountLogs === "function"
            ? provider
                .getAccountLogs(300)
                .filter(
                  (log) =>
                    String(log.accountId || log.id || "") === String(accountId),
                )
            : [];
        io.to(`account:${  accountId}`).emit("account-logs:snapshot", {
          accountId,
          logs: historicalAccountLogs,
        });
        const allLogs = provider.getLogs("", { limit: 100 });
        io.to("account:all").emit("logs:snapshot", {
          accountId: "all",
          logs: Array.isArray(allLogs) ? allLogs : [],
        });
        const allHistoricalAccountLogs =
          typeof provider.getAccountLogs === "function"
            ? provider.getAccountLogs(300)
            : [];
        io.to("account:all").emit("account-logs:snapshot", {
          accountId: "all",
          logs: Array.isArray(allHistoricalAccountLogs)
            ? allHistoricalAccountLogs
            : [],
        });
      }
      res.json({ ok: true, data });
    } catch (error) {
      sendProviderError(res, error);
    }
  });
}

module.exports = {
  parseOfficialGatewayUrl,
  registerAdminAccountRoutes,
  stripProtectedWxCredentials,
  syncGatewayClientVersion,
};
