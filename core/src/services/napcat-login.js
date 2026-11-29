const crypto = require('node:crypto');
const fs = require('node:fs');
const QRCode = require('qrcode');
const { AsyncLocalStorage } = require('node:async_hooks');
const { loginError, requireOwner, credentials, applyPasswordResult, ownedSavedAccounts } = require('./napcat-login-password');
const operationContext = new AsyncLocalStorage();
const operations = new Set();
let generation = 0;
let maintenance = false;
let createBusy = false;
const channelContext = new AsyncLocalStorage();
const taskContext = new AsyncLocalStorage();
function assertActiveTask(task = taskContext.getStore()) {
  if (task && (task.cancelled || tasks.get(task.id) !== task || task.expiresAt <= Date.now())) throw loginError('登录任务已取消或过期', 404);
}
let channelCache;
function channels() {
  const raw = String(process.env.NAPCAT_LOGIN_CHANNELS_JSON || '').trim();
  if (!channelCache || channelCache.raw !== raw) {
    const entries = raw ? JSON.parse(raw) : [{ id: 'default' }];
    if (!Array.isArray(entries) || !entries.length) throw new Error('NapCat 登录通道配置为空');
    const ids = new Set();
    channelCache = { raw, list: entries.map((entry, index) => {
      const id = String(entry.id || `channel-${index + 1}`);
      if (ids.has(id)) throw new Error('NapCat 登录通道 ID 重复');
      ids.add(id);
      return { ...entry, id, credential: '', activeTaskId: '', creating: false };
    }) };
  }
  return channelCache.list;
}
function channel() { return channelContext.getStore() || channels()[0]; }
function withTaskChannel(fn) {
  return async (...args) => {
    const task = ownedTask(args[0], args[1]);
    return channelContext.run(task.channel, () => taskContext.run(task, () => fn(...args)));
  };
}
async function createOnChannel(owner, options) {
  requireOwner(owner);
  const list = channels();
  // Timers may be delayed; expired entries must not keep a channel occupied.
  for (const task of [...tasks.values()]) {
    if (task.expiresAt <= Date.now()) {
      await channelContext.run(task.channel, () => release(task,
        task.mode && task.mode !== 'qr' || task.status === 'confirmed' ? 'logout'
          : task.status === 'scanned' ? 'restart' : '')).catch(() => {});
    }
  }
  const existing = [...tasks.values()].find(t => !t.cancelled && t.owner === owner && t.expiresAt > Date.now());
  if (existing && options?.background) throw loginError('此用户已有交互登录任务', 409);
  const selected = existing?.channel || list.find(ch => (!options?.channelId || options.channelId === ch.id) && !ch.creating && ![...tasks.values()].some(t => t.channel === ch));
  if (!selected || selected.creating) throw Object.assign(loginError('所有 QQ 登录通道正在使用，请稍后再试', 409), { busy: true, retryAfterMs: 1000 });
  const reservation = {};
  selected.creating = reservation;
  return channelContext.run(selected, async () => {
    try { return await guarded(create, { creating: true })(owner, options); }
    finally { if (selected.creating === reservation) selected.creating = false; }
  });
}
const MAINTENANCE_ERROR = 'NapCat 正在自动维护，请稍后重新扫码';

function assertGeneration() {
  const operation = operationContext.getStore();
  if (operation && operation.generation !== generation) throw new Error(MAINTENANCE_ERROR);
}

function guarded(fn, { creating = false, idle = false } = {}) {
  return async (...args) => {
    assertGeneration();
    if (maintenance && (creating || idle)) {
      if (idle) return false;
      throw new Error(MAINTENANCE_ERROR);
    }
    if (creating && idleGuardBusy) throw loginError('NapCat 正在清理空闲会话，请稍后再试', 409);
    const operation = { generation, controller: new AbortController() };
    operations.add(operation);
    try {
      return await operationContext.run(operation, async () => {
        const result = await fn(...args);
        assertGeneration();
        return result;
      });
    } finally {
      operations.delete(operation);
      if (creating && operation.generation === generation) createBusy = false;
    }
  };
}

function beginMaintenance() { maintenance = true; }
function endMaintenance() { maintenance = false; }
function invalidateForMaintenance() {
  generation += 1;
  createBusy = false;
  webUiCredential = '';
  for (const ch of channels()) { ch.credential = ''; ch.activeTaskId = ''; ch.creating = false; }
  for (const operation of operations) operation.controller.abort();
  for (const task of tasks.values()) { delete task.passwordMd5; if (task.timer) clearTimeout(task.timer); }
  tasks.clear();
  pendingQqInfo.clear();
  activeTaskId = '';
}
async function maintenanceReady() {
  try {
    const cfg = config();
    const hash = crypto.createHash('sha256').update(`${cfg.webuiToken}.napcat`).digest('hex');
    const auth = await requestJson(`${cfg.webui}/auth/login`, { body: { hash }, timeout: 5000 });
    const credential = auth?.data?.Credential;
    if (!credential) return false;
    const state = await requestJson(`${cfg.webui}/QQLogin/CheckLoginStatus`, { body: {}, token: credential, timeout: 5000 });
    return state.code === undefined || Number(state.code) === 0;
  } catch { return false; }
}

const APP_ID = '1112386029';
const TTL_MS = Math.max(30000, Number(process.env.NAPCAT_LOGIN_TTL_MS) || 120000);
const tasks = new Map();
const pendingQqInfo = new Map();
function peekPendingQqInfo(id, owner) {
  requireOwner(owner);
  const entry = pendingQqInfo.get(String(id || ''));
  if (!entry || entry.owner !== owner || entry.expiresAt <= Date.now()) return null;
  return structuredClone(entry.result);
}
function consumePendingQqInfo(id, owner) {
  const result = peekPendingQqInfo(id, owner);
  if (result) pendingQqInfo.delete(String(id));
  return result;
}
let activeTaskId = '';
let webUiCredential = '';

function trimUrl(value) { return String(value || '').trim().replace(/\/+$/, ''); }
function authToken() {
  const tokenFile = process.env.NAPCAT_TOKEN_FILE || '/app/napcat-auth/token';
  try { return fs.readFileSync(tokenFile, 'utf8').trim(); } catch { return String(process.env.NAPCAT_TOKEN || '').trim(); }
}

/**
 * 扫码插件的 Token 未必等于 WebUI Token：
 * 插件装在 NapCat 里以后，任何人都可能用 NapCat 的插件市场重装它并生成新 Token。
 * 所以优先读「插件自己的配置」，读不到才退回 WebUI Token（启动器首次安装时两者相同）。
 */
function pluginToken() {
  const direct = String(process.env.NAPCAT_PLUGIN_TOKEN || '').trim();
  if (direct) return direct;
  const configFile = String(process.env.NAPCAT_PLUGIN_TOKEN_FILE || '').trim();
  if (configFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      const token = String(parsed?.token || '').trim();
      if (token) return token;
    } catch {}
  }
  return authToken();
}

function config() {
  const ch = channel();
  let token = ch.token || '';
  if (ch.tokenFile) { try { token = fs.readFileSync(ch.tokenFile, 'utf8').trim(); } catch {} }
  if (!ch.tokenFile && !ch.token) token = authToken();
  return {
    webui: trimUrl(ch.webui || process.env.NAPCAT_WEBUI_URL || 'http://napcat:6099/api'),
    webuiToken: token,
    plugin: trimUrl(ch.plugin || process.env.NAPCAT_OPENAUTH_URL || 'http://napcat:6099/plugin/qq-miniapp-openauth/api'),
    pluginToken: ch.pluginToken || (ch.tokenFile || ch.token ? token : pluginToken()),
  };
}

/** 启动器是否选了「2) QQ 扫码版」——只代表开关，不代表 Token 已经就绪 */
function launchEnabled() {
  return /^(?:1|true|yes|on)$/i.test(String(process.env.NAPCAT_LOGIN_ENABLED || ''));
}

function isConfigured() {
  const cfg = config();
  return launchEnabled() && Boolean(cfg.webui && cfg.webuiToken && cfg.plugin && cfg.pluginToken);
}

/**
 * 面板用来决定「要不要显示 QQ 扫码页签」以及「显示二维码还是问题说明」。
 *
 * - launchEnabled：启动器选了扫码版 → 页签显示（此时可能还没拿到 Token）
 * - enabled：Token 与地址都齐 → 可以直接出二维码
 * - reasons：没就绪时逐条说明缺什么，避免前端只能显示一句「未检测到」
 */
function capability() {
  const cfg = config();
  const tokenPath = process.env.NAPCAT_TOKEN_FILE || '/app/napcat-auth/token';
  const reasons = [];
  if (!launchEnabled()) reasons.push('当前不是扫码版启动：请用 start.bat 选「2) 启动 QQ 扫码版」');
  if (!cfg.webuiToken) reasons.push(`没有读到 NapCat Token（${tokenPath} 不存在或为空），请让启动器重新生成`);
  if (!cfg.webui) reasons.push('NAPCAT_WEBUI_URL 为空，启动器没有写入 WebUI 地址');
  if (!cfg.plugin) reasons.push('NAPCAT_OPENAUTH_URL 为空，启动器没有写入扫码插件地址');
  return {
    launchEnabled: launchEnabled(),
    enabled: reasons.length === 0,
    hasToken: Boolean(cfg.webuiToken),
    tokenPath,
    webui: cfg.webui,
    reasons,
  };
}

async function requestJson(url, { method = 'POST', body, token = '', timeout = 15000 } = {}) {
  assertGeneration();
  assertActiveTask();
  let response;
  try {
    const signal = operationContext.getStore()?.controller.signal;
    response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new Error(`无法连接 NapCat: ${error.message}`);
  }
  assertGeneration();
  const text = await response.text();
  assertGeneration();
  assertActiveTask();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text }; }
  if (!response.ok) throw Object.assign(new Error(payload.error || payload.message || `NapCat HTTP ${response.status}`), { statusCode: response.status, busy: payload.busy === true, retryAfterMs: Number(payload.retryAfterMs) || 0, code: payload.code });
  return payload;
}

function normalize(value) {
  if (!value || typeof value !== 'object') return value;
  return { ...value, ...(value.data || {}), ...(value.result || {}), ...(value.data?.result || {}) };
}

function isAuthError(error) {
  return /unauthorized|credential|凭证|认证|登录失败|401/i.test(String(error?.message || ''));
}

async function webUiLogin() {
  const cfg = config();
  channel().credential = '';
  if (!cfg.webuiToken) throw new Error('NapCat WebUI 登录失败，请检查 Token 或关闭 2FA');
  const hash = crypto.createHash('sha256').update(`${cfg.webuiToken}.napcat`).digest('hex');
  const login = await requestJson(`${cfg.webui}/auth/login`, { body: { hash } });
  channel().credential = login?.data?.Credential || '';
  if (!channel().credential) throw new Error('NapCat WebUI 登录失败，请检查 Token 或关闭 2FA');
  return channel().credential;
}

/**
 * 调 NapCat WebUI 接口。
 *
 * NapCat 在 QQ 登录/注销、RestartNapCat 之后会让旧的 Credential 失效，
 * 而它返回的是 HTTP 200 + `{code:-1,message:"Unauthorized"}`，
 * 所以这里遇到鉴权失败要重新登录并重试一次，否则用户看到的就是一句英文 Unauthorized。
 */
async function webUi(action, body = {}) {
  const cfg = config();
  if (!channel().credential) await webUiLogin();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const payload = await requestJson(`${cfg.webui}${action}`, { body, token: channel().credential });
      if (payload.code !== undefined && Number(payload.code) !== 0) {
        const data = normalize(payload);
        if (/\/QQLogin\/(?:PasswordLogin|CaptchaLogin|NewDeviceLogin)$/.test(action) && (data.needCaptcha || data.needNewDevice || data.needPhoneConfirm)) return data;
        throw new Error(payload.message || 'NapCat WebUI 请求失败');
      }
      return normalize(payload);
    } catch (error) {
      if (attempt === 0 && isAuthError(error)) {
        await webUiLogin();
        continue;
      }
      if (isAuthError(error)) throw new Error('NapCat WebUI 鉴权失败：Token 与 NapCat 实际配置不一致，请重新运行启动器（选 2）后再试');
      throw error;
    }
  }
  throw new Error('NapCat WebUI 请求失败');
}

/** 调扫码插件（qq-miniapp-openauth），鉴权失败时给出人话提示 */
async function pluginRequest(action, { method = 'GET', body, timeout = 15000 } = {}) {
  const cfg = config();
  try {
    return await requestJson(`${cfg.plugin}${action}`, { method, body, token: cfg.pluginToken, timeout });
  } catch (error) {
    if (isAuthError(error)) throw new Error('扫码插件鉴权失败：插件 Token 与面板不一致，请重新运行启动器（选 2）后再试');
    throw error;
  }
}

function taskPublic(task) {
  return { taskId: task.id, status: task.status, mode: task.mode || 'qr', uin: task.user?.uin || task.uin || '', qrImage: task.qrImage || '', expiresAt: task.expiresAt, error: task.error || '', ...(task.challenge || {}), ...(task.device || {}) };
}
function profile(value) {
  const user = normalize(value) || {};
  return {
    uin: String(user.uin || user.user_id || user.qq || '').trim(),
    nickname: String(user.nickname || user.nick || user.name || '').trim(),
  };
}
function ownedTask(id, owner) {
  requireOwner(owner);
  const task = tasks.get(String(id || ''));
  if (!task || task.cancelled || task.owner !== owner || task.expiresAt <= Date.now()) throw loginError('登录任务不存在或已过期', 404);
  return task;
}

function hasQqSession(state) {
  return state?.isLogin === true || state?.isOffline === true;
}

async function logout() {
  // Prevent the persisted QQ session from being restored when NapCat restarts.
  await webUi('/QQLogin/SetQuickLoginQQ', { uin: '' }).catch(() => {});
  const payload = await pluginRequest('/logout', { method: 'POST' });
  if (payload.ok !== true || payload.loggedOut !== true) throw new Error(payload.error || 'NapCat 注销失败');
  await new Promise(resolve => setTimeout(resolve, 250));
  try {
    const state = await webUi('/QQLogin/CheckLoginStatus');
    if (!hasQqSession(state)) return;
  } catch {}
  await resetNapcat();
}

async function resetNapcat() {
  await webUi('/QQLogin/RestartNapCat');
  // 重启后旧的 Credential 一定失效，先清掉，下一轮请求会重新登录
  channel().credential = '';
  for (let i = 0; i < 24; i += 1) {
    await new Promise(resolve => setTimeout(resolve, i ? 250 : 1000));
    try {
      const state = await webUi('/QQLogin/CheckLoginStatus');
      if (!hasQqSession(state)) return;
    } catch {}
  }
  throw new Error('NapCat 重启后仍未确认退出登录');
}

/**
 * 空闲守卫：NapCat 只在「扫码取 Code」这段时间需要 QQ 在线，
 * 用完必须退出来，否则同一个 QQ 号会把用户电脑上的 QQ 顶下线。
 *
 * 没有进行中的登录任务、但 NapCat 里还挂着 QQ 会话时，就主动注销；
 * 刚扫码进任务的过程中不会误伤（tasks.size > 0 直接跳过）。
 */
const IDLE_GUARD_INTERVAL_MS = 30 * 1000;
let idleGuardTimer = null;
let idleGuardInitialTimer = null;
let idleGuardBusy = false;

const releaseIdleSession = guarded(async function releaseIdleSession() {
  if (idleGuardBusy) return false;
  if (operations.size > 1 || tasks.size > 0 || createBusy || maintenance) return false;
  idleGuardBusy = true;
  try {
    let released = false;
    for (const ch of channels()) {
      await channelContext.run(ch, async () => {
        const state = await webUi('/QQLogin/CheckLoginStatus').catch(() => null);
        if (!state || !hasQqSession(state)) return;
        await logout();
        released = true;
      });
    }
    if (released) console.log('[NapCat] 已自动退出 QQ 登录，把号还给本机 QQ');
    return released;
  } catch (error) {
    // 退不掉也不能把守卫打死，下一轮再试
    return false;
  } finally {
    idleGuardBusy = false;
  }
}, { idle: true });

function startIdleGuard() {
  if (idleGuardTimer) return;
  // 启动后先等一会儿，避免和扫码流程抢
  idleGuardInitialTimer = setTimeout(() => { void releaseIdleSession(); }, 5000);
  idleGuardInitialTimer.unref?.();
  idleGuardTimer = setInterval(() => { void releaseIdleSession(); }, IDLE_GUARD_INTERVAL_MS);
  idleGuardTimer.unref?.();
}

function stopIdleGuard() {
  if (idleGuardInitialTimer) clearTimeout(idleGuardInitialTimer);
  idleGuardInitialTimer = null;
  if (idleGuardTimer) clearInterval(idleGuardTimer);
  idleGuardTimer = null;
}

async function clearStaleSession() {
  try {
    const state = await webUi('/QQLogin/CheckLoginStatus');
    if (hasQqSession(state)) await logout();
  } catch (error) {
    if (!/QQ Is Logined/i.test(error.message)) return;
    await logout();
  }
}

async function release(task, cleanup = '') {
  // Retire stale task objects locally, but never touch a newer channel session.
  if (task.releasePromise) return task.releasePromise;
  task.cancelled = true;
  if (task.timer) clearTimeout(task.timer);
  delete task.passwordMd5;
  const current = tasks.get(task.id) === task && task.generation === generation;
  task.releasePromise = (async () => {
    try {
      if (!current || maintenance) return;
      await guarded(async () => {
        if (cleanup === 'logout') await taskContext.run(null, () => logout());
        else if (cleanup === 'restart') await taskContext.run(null, () => resetNapcat());
      })();
    } finally {
      // Keep the slot reserved until remote cleanup settles, even on failure.
      if (tasks.get(task.id) === task) tasks.delete(task.id);
      if (task.channel.activeTaskId === task.id) task.channel.activeTaskId = '';
    }
  })();
  return task.releasePromise;
}

async function create(owner, options = {}) {
  requireOwner(owner);
  const { refresh = false } = options;
  const mode = options.mode || options.method || 'qr';
  if (!['qr', 'password', 'quick'].includes(mode)) throw loginError('不支持的 QQ 登录方式');
  const secret = mode === 'password' ? credentials(options) : null;
  if (mode === 'quick' && !/^\d{5,20}$/.test(String(options.uin || ''))) throw loginError('请输入正确的 QQ 账号');
  if (!isConfigured()) throw new Error('NapCat 扫码登录未配置');
  const current = tasks.get(channel().activeTaskId);
  if (current && current.expiresAt > Date.now()) {
    if (current.owner !== owner) throw Object.assign(loginError('已有 QQ 登录任务正在进行，请稍后再试', 409), { busy: true, retryAfterMs: Math.max(0, current.expiresAt - Date.now()) });
    if ((current.mode || 'qr') !== mode || (mode !== 'qr' && current.uin !== (secret?.uin || String(options.uin))) || (mode === 'quick' && current.accountId !== options.accountId)) throw loginError('此用户已有另一项 QQ 登录任务，请先取消', 409);
    if (current.status === 'cleaning') throw new Error('上一账号正在清理 QQ 会话，请稍候');
    if (current.status === 'cleanup_failed') await release(current, 'restart');
    else return taskPublic(current);
  } else if (current) {
    await release(current, current.status === 'confirmed' ? 'logout' : '').catch(() => {});
  }
  await clearStaleSession();
  if (mode !== 'qr') {
    const task = newTask(owner, { mode, accountId: mode === 'quick' ? String(options.accountId || '') : '', uin: secret?.uin || String(options.uin), passwordMd5: secret?.passwordMd5, status: 'password_pending' });
    try {
      if (mode === 'password') applyPasswordResult(task, await taskContext.run(task, () => passwordRequest('/QQLogin/PasswordLogin', secret)));
      else {
        const result = await taskContext.run(task, () => pluginRequest('/quick-login', { method: 'POST', body: { uin: task.uin } }));
        if (result.ok !== true) throw new Error(result.error || 'QQ 一键登录失败');
        if (result.restarting === true) { channel().credential = ''; task.restarting = true; }
      }
      assertActiveTask(task);
      return taskPublic(task);
    } catch (error) {
      await release(task, 'logout').catch(() => {});
      throw error;
    }
  }
  if (refresh) {
    await webUi('/QQLogin/RefreshQRcode');
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  let result;
  try {
    result = await webUi('/QQLogin/GetQQLoginQrcode');
  } catch (error) {
    if (/QQ Is Logined/i.test(error.message)) {
      await logout();
    } else if (refresh) throw error;
    await webUi('/QQLogin/RefreshQRcode');
    await new Promise(resolve => setTimeout(resolve, 300));
    result = await webUi('/QQLogin/GetQQLoginQrcode');
  }
  const raw = result.qrcode || result.qrCode || result.qrUrl || result.qr_url || result.image || result.base64;
  if (!raw) throw new Error('NapCat 未返回登录二维码');
  const qrImage = /^data:image\//i.test(raw) ? raw : (/^[a-z0-9+/]+={0,2}$/i.test(raw) && raw.length > 128 ? `data:image/png;base64,${raw}` : await QRCode.toDataURL(raw, { width: 280, margin: 1 }));
  assertGeneration();
  return taskPublic(newTask(owner, { status: 'waiting_scan', qrImage }));
}

function newTask(owner, fields) {
  assertGeneration();
  const task = { generation, channel: channel(), id: crypto.randomBytes(18).toString('hex'), owner, expiresAt: Date.now() + TTL_MS, ...fields };
  task.timer = setTimeout(() => { void release(task, task.mode && task.mode !== 'qr' || task.status === 'confirmed' ? 'logout' : task.status === 'scanned' ? 'restart' : '').catch(() => {}); }, TTL_MS + 10);
  task.timer.unref?.();
  tasks.set(task.id, task);
  channel().activeTaskId = task.id;
  return task;
}

// Password risk-control results must survive nonzero WebUI codes as challenges.
async function passwordRequest(action, body) {
  const deadline = Date.now() + 30000;
  while (true) {
    try { return await webUi(action, body); }
    catch (error) {
      assertActiveTask();
      if (/登录需要手Q验证/.test(error.message)) return { needPhoneConfirm: true };
      if (action !== '/QQLogin/PasswordLogin' || !/(?:密码登录功能未初始化|password login.*not initialized)/i.test(error.message) || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

async function passwordAction(id, owner, action, body = {}) {
  const task = ownedTask(id, owner);
  if (task.mode !== 'password' || !task.passwordMd5) throw loginError('此任务不支持密码验证');
  if (task.actionBusy || task.codePromise) throw loginError('登录任务正在处理，请稍后重试', 409);
  task.actionBusy = true;
  try {
    if (action === 'captcha') {
      if (task.status !== 'captcha') throw loginError('当前任务不需要验证码');
      const ticket = String(body.ticket || '').trim();
      const randstr = String(body.randstr || '').trim();
      if (!ticket || !randstr) throw loginError('验证码结果不完整');
      applyPasswordResult(task, await passwordRequest('/QQLogin/CaptchaLogin', { uin: task.uin, passwordMd5: task.passwordMd5, ticket, randstr, sid: String(body.sid || task.challenge?.sid || '') }));
    } else {
      if (task.status !== 'device') throw loginError('当前任务不需要新设备验证');
      if (action === 'qrcode') {
        const jumpUrl = String(body.jumpUrl || task.challenge?.jumpUrl || '').trim();
        if (!jumpUrl) throw loginError('新设备验证参数不完整');
        const data = await webUi('/QQLogin/GetNewDeviceQRCode', { uin: task.uin, jumpUrl });
        const qrUrl = String(data.str_url || '').trim();
        if (!qrUrl) throw new Error('NapCat 未返回新设备验证二维码');
        let bytesToken = String(data.bytes_token || '').trim();
        if (!bytesToken) {
          try { const value = new URL(qrUrl).searchParams.get('str_url'); if (value) bytesToken = Buffer.from(value).toString('base64'); } catch {}
        }
        task.device = { deviceQrImage: await QRCode.toDataURL(qrUrl, { width: 320, margin: 2 }), bytesToken, deviceStatus: '' };
      } else if (action === 'poll') {
        const bytesToken = String(body.bytesToken || task.device?.bytesToken || '').trim();
        if (!bytesToken) throw loginError('新设备验证状态参数不完整');
        const data = await webUi('/QQLogin/PollNewDeviceQR', { uin: task.uin, bytesToken });
        const sig = String(data.newDevicePullQrCodeSig || data.str_nt_succ_token || data.sig || '');
        task.device = { ...task.device, deviceStatus: data.uint32_guarantee_status ?? data.status ?? data.state ?? '', deviceResult: { uint32_guarantee_status: data.uint32_guarantee_status, status: data.status, state: data.state, message: data.message, newDevicePullQrCodeSig: sig } };
        if (sig) task.challenge.newDevicePullQrCodeSig = sig;
      } else if (action === 'login') {
        const sig = String(body.newDevicePullQrCodeSig || task.challenge?.newDevicePullQrCodeSig || '').trim();
        if (!sig) throw loginError('新设备验证凭据为空');
        applyPasswordResult(task, await passwordRequest('/QQLogin/NewDeviceLogin', { uin: task.uin, passwordMd5: task.passwordMd5, newDevicePullQrCodeSig: sig }));
        task.device = null;
      } else throw loginError('未知的密码验证步骤');
    }
    assertGeneration();
    assertActiveTask(task);
    return taskPublic(task);
  } finally { task.actionBusy = false; }
}

async function savedAccounts(owner, accounts) {
  requireOwner(owner);
  const results = await Promise.allSettled(channels().map(ch => channelContext.run(ch, async () => {
    const result = normalize(await pluginRequest('/quick-login/profiles'));
    if (result.ok === false) throw new Error(result.error || 'QQ 登录资料读取失败');
    return (result.profiles || []).map(profile => ({ ...profile, channelId: ch.id }));
  })));
  if (results.every(result => result.status === 'rejected')) throw results[0].reason;
  const profiles = results.filter(result => result.status === 'fulfilled').flatMap(result => result.value).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  return ownedSavedAccounts(owner, accounts, profiles).map(account => ({ ...account, channelId: profiles.find(p => String(p.uin) === account.uin)?.channelId }));
}

async function status(id, owner) {
  const task = ownedTask(id, owner);
  if (task.result) return taskPublic(task);
  if (task.expiresAt <= Date.now()) { await release(task, task.status === 'confirmed' ? 'logout' : '').catch(() => {}); throw new Error('登录任务已过期'); }
  let state;
  try { state = await webUi('/QQLogin/CheckLoginStatus'); }
  catch (error) {
    assertActiveTask(task);
    if (/OneBot context (?:not available|is not available)/i.test(error.message || '')) {
      // QQ can already be logged in while WebUI's OneBot adapter is starting.
      // Only a ready plugin with an actual QQ identity can confirm this task.
      const health = await pluginRequest('/status', { method: 'GET', timeout: 5000 }).catch(() => null);
      assertActiveTask(task);
      const user = profile(health);
      if (health?.ok === true && health.ready === true && /^\d{5,20}$/.test(user.uin)) {
        if (task.uin && task.uin !== user.uin) throw loginError('QQ 登录身份与目标账号不一致', 409);
        task.user = user;
        task.status = 'confirmed';
        task.error = '';
        task.challenge = null;
        task.device = null;
        delete task.passwordMd5;
      }
      return taskPublic(task);
    }
    if (task.restarting) { channel().credential = ''; return taskPublic(task); }
    throw error;
  }
  const text = `${state.loginPhase || ''} ${state.status || ''} ${state.message || ''}`.toLowerCase();
  task.error = '';
  if (state.loginError) {
    task.status = 'failed';
    task.error = String(state.loginError).slice(0, 500);
    return taskPublic(task);
  }
  if (state.isOffline !== true && (state.qrLoginAccepted === true || state.loginPhase === 'initializing')) {
    task.status = 'initializing';
    task.error = '手机已确认，正在等待 NapCat 完成 QQ 核心初始化';
  }
  if (state.isLogin === true) {
    try {
      const user = profile(await webUi('/QQLogin/GetQQLoginInfo'));
      if (user.uin) {
        if (task.uin && task.uin !== user.uin) throw loginError('QQ 登录身份与目标账号不一致', 409);
        task.user = user;
        task.status = 'confirmed';
        task.error = '';
        task.challenge = null;
        task.device = null;
        delete task.passwordMd5;
      }
    } catch (error) {
      if (error.statusCode) throw error;
      task.status = 'initializing';
      task.error = 'QQ 登录身份暂未就绪，请稍候；若持续等待，请检查 NapCat 运行日志';
    }
  } else if (task.status !== 'initializing' && /scanned|待确认|等待确认/.test(text)) task.status = 'scanned';
  else if (/expired|timeout|过期|失效/.test(text)) task.status = 'expired';
  return taskPublic(task);
}

async function code(id, owner) {
  const task = ownedTask(id, owner);
  if (task.result) return task.result;
  if (task.status !== 'confirmed') throw new Error('请先完成 QQ 扫码确认');
  if (!task.codePromise) {
    task.codePromise = (async () => {
      let ready = false;
      for (let i = 0; i < 40; i += 1) {
        try {
          const health = await pluginRequest('/status', { method: 'GET', timeout: 5000 });
          if (health.ok === true && health.ready === true) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      if (!ready) throw new Error('QQ 已确认登录，但 NapCat 上下文尚未就绪，请稍后重试');
      const result = await pluginRequest('/miniapp', { method: 'POST', body: { appId: APP_ID, interactive: true }, timeout: TTL_MS });
      const authCode = String(result.code || (result.operation === 'loginWithAppId' ? result.result : '') || '').trim();
      if (!result.ok || !authCode) throw new Error(result.error || 'NapCat 未返回小程序授权 Code');

      const identity = {
        uin: String(result.uin || task.user?.uin || '').trim(),
        nickname: String(result.nickname || task.user?.nickname || '').trim(),
      };
      assertGeneration();
      assertActiveTask(task);
      if (task.uin && task.uin !== identity.uin) throw loginError('QQ 授权身份与目标账号不一致', 409);
      task.result = { code: authCode, ...identity };
      for (const [key, entry] of pendingQqInfo) if (entry.expiresAt <= Date.now()) pendingQqInfo.delete(key);
      pendingQqInfo.set(task.id, { owner: task.owner, expiresAt: Date.now() + 10 * 60 * 1000, result: { ...task.result, taskId: task.id, channelId: task.channel.id, accountId: task.accountId || '', appId: APP_ID, openId: String(result.openId || result.openid || ''), ...(result.friendOpenIds ? { friendOpenIds: result.friendOpenIds } : {}), friendOpenIdsError: result.friendOpenIdsError ? '读取 QQ 好友 OpenID 失败' : '' } });
      task.status = 'cleaning';
      delete task.passwordMd5;
      if (task.timer) clearTimeout(task.timer);
      task.cleanupPromise = logout()
        .then(() => release(task))
        .catch((error) => {
          if (task.generation !== generation || task.cancelled || tasks.get(task.id) !== task) return;
          task.status = 'cleanup_failed';
          task.error = error.message;
          task.expiresAt = Date.now() + TTL_MS;
          task.timer = setTimeout(() => { void release(task, 'restart').catch(() => {}); }, TTL_MS);
          task.timer.unref?.();
        });
      return task.result;
    })().catch(error => { task.error = error.message; task.codePromise = null; throw error; });
  }
  return task.codePromise;
}

async function cancel(id, owner) {
  requireOwner(owner);
  const task = tasks.get(String(id || ''));
  const pending = pendingQqInfo.get(String(id || ''));
  if (pending?.owner === owner) pendingQqInfo.delete(String(id));
  if (!task) return;
  if (task.owner !== owner) throw loginError('无权取消此登录任务', 404);
  await channelContext.run(task.channel, () => release(task, task.mode && task.mode !== 'qr' || task.status === 'confirmed' ? 'logout' : task.status === 'scanned' ? 'restart' : ''));
}

async function refreshSavedAccount(account) {
  const owner = String(account?.username || '').trim();
  const available = await savedAccounts(owner, [account]);
  const selected = available.find(a => a.accountId === String(account.id) && a.uin === String(account.uin || account.qq || ''));
  if (!selected) throw loginError('该 QQ 没有可用的一键登录资料，请重新扫码', 404);
  const task = await createOnChannel(owner, { mode: 'quick', uin: selected.uin, accountId: selected.accountId, channelId: selected.channelId, background: true });
  // Never reuse a user-operated task for background recovery.
  const internal = tasks.get(task.taskId);
  if (internal.mode !== 'quick' || internal.accountId !== selected.accountId) throw loginError('此账号已有交互登录任务', 409);
  try {
    for (let i = 0; i < 200; i += 1) {
      const state = await channelContext.run(internal.channel, () => taskContext.run(internal, () => status(task.taskId, owner)));
      if (state.status === 'confirmed') {
        const result = await channelContext.run(internal.channel, () => taskContext.run(internal, () => code(task.taskId, owner)));
        const pending = consumePendingQqInfo(task.taskId, owner);
        if (result.uin !== selected.uin) throw loginError('QQ 授权身份与目标账号不一致', 409);
        return { ...result, appId: APP_ID, channelId: internal.channel.id, ...(pending?.openId ? { openId: pending.openId } : {}), ...(pending?.friendOpenIds ? { friendOpenIds: pending.friendOpenIds } : {}), friendOpenIdsError: pending?.friendOpenIdsError || '' };
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('QQ 一键登录超时，请重新扫码');
  } finally { await cancel(task.taskId, owner).catch(() => {}); }
}

/**
 * 是否有扫码任务正在进行（释放 QQ 登录态前要避开它）。
 */
function hasActiveTasks() {
    return tasks.size > 0 || operations.size > 0 || idleGuardBusy || createBusy;
}

module.exports = {
    hasActiveTasks,
  beginMaintenance,
  endMaintenance,
  invalidateForMaintenance,
  maintenanceReady,
  APP_ID,
  isConfigured,
  launchEnabled,
  capability,
  pluginToken,
  create: createOnChannel,
  status: withTaskChannel(guarded(status)),
  code: withTaskChannel(guarded(code)),
  passwordAction: withTaskChannel(guarded(passwordAction)),
  savedAccounts: guarded(savedAccounts),
  refreshSavedAccount: guarded(refreshSavedAccount),
  peekPendingQqInfo,
  consumePendingQqInfo,
  cancel: guarded(cancel),
  logout: guarded(logout),
  releaseIdleSession,
  startIdleGuard,
  stopIdleGuard,
};
