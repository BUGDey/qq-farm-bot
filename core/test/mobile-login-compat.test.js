'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const napcatLogin = require('../src/services/napcat-login');
const wxAdapter = require('../src/services/wx-login-adapter');
const { registerMobileLoginCompatRoutes, pendingWxBinding } = require('../src/controllers/mobile-login-compat');

const ORIGINAL_NAPCAT = { ...napcatLogin };
const ORIGINAL_WX = { ...wxAdapter };

function restore() {
  for (const key of Object.keys(napcatLogin)) if (typeof napcatLogin[key] === 'function') napcatLogin[key] = ORIGINAL_NAPCAT[key];
  for (const key of Object.keys(wxAdapter)) if (typeof wxAdapter[key] === 'function') wxAdapter[key] = ORIGINAL_WX[key];
}

// 极简假 app：把 (path, auth, handler) 三段保存下来，invoke 先跑鉴权桩再跑 handler。
// 鉴权桩只校验 x-admin-token === 't'，与生产 requireAdminToken 的差别仅在于不查会话表。
function fixture() {
  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`get ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`post ${path}`, handlers),
    delete: (path, ...handlers) => routes.set(`delete ${path}`, handlers),
  };
  const requireAdminToken = (req, res, next) => {
    if (req.headers['x-admin-token'] !== 't') return res.status(401).json({ ok: false, error: '未授权访问' });
    req.currentUser = { username: req.headers['x-test-owner'] || 'alice' };
    return next();
  };
  registerMobileLoginCompatRoutes({ app, requireAdminToken });
  const invoke = async (method, path, body = {}, params = {}, token = 't', owner = 'alice') => {
    const key = `${method} ${path}`;
    const handlers = routes.get(key);
    assert.ok(handlers, `${key} 已注册`);
    const res = {
      statusCode: 200,
      headers: {},
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
      type(value) { this.contentType = value; return this; },
      setHeader(name, value) { this.headers[name] = value; },
      send(value) { this.sent = value; return this; },
    };
    const req = { headers: token ? { 'x-admin-token': token, 'x-test-owner': owner } : {}, body, params };
    for (const handler of handlers) {
      if (res.body || res.sent) break;
      const next = () => undefined;
      const outcome = handler(req, res, next);
      if (outcome && typeof outcome.then === 'function') await outcome;
    }
    return res;
  };
  return { invoke, routes };
}

const wxQr = { Success: true, Data: { Uuid: 'session-1', QrBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64') } };

test.afterEach(() => restore());

test('QQ 任务使用 App 期望的 snake_case 字段与秒级过期时间', async () => {
  napcatLogin.create = async (owner, options) => {
    assert.equal(owner, 'alice');
    assert.deepEqual(options, { refresh: true });
    return { taskId: 'qq-1', status: 'waiting_scan', qrImage: 'data:image/png;base64,AAA', expiresAt: 1_700_000_000_000 };
  };
  const { invoke } = fixture();
  const res = await invoke('post', '/api/qq-login/tasks', { refresh: true });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data, { task_id: 'qq-1', status: 'waiting_scan', qr_image: 'data:image/png;base64,AAA', expires_at: 1_700_000_000 });
});

test('QQ 清理态对 App 仍算已确认，清理失败算失败', async () => {
  const { invoke } = fixture();
  napcatLogin.status = async () => ({ taskId: 'qq-1', status: 'cleaning', qrImage: '', expiresAt: 1_700_000_000_000 });
  assert.equal((await invoke('post', '/api/qq-login/tasks/:taskId/status', {}, { taskId: 'qq-1' })).body.data.status, 'confirmed');
  napcatLogin.status = async () => ({ taskId: 'qq-1', status: 'cleanup_failed', qrImage: '', expiresAt: 1_700_000_000_000 });
  assert.equal((await invoke('post', '/api/qq-login/tasks/:taskId/status', {}, { taskId: 'qq-1' })).body.data.status, 'failed');
});

test('QQ 取码返回 code 与 app_id，取消返回 cancelled', async () => {
  napcatLogin.code = async (id, owner) => {
    assert.equal(id, 'qq-1');
    assert.equal(owner, 'alice');
    return { code: 'QQCODE', nickname: '昵称', uin: '10001' };
  };
  napcatLogin.cancel = async () => undefined;
  const { invoke } = fixture();
  const coded = await invoke('post', '/api/qq-login/tasks/:taskId/code', {}, { taskId: 'qq-1' });
  assert.equal(coded.body.data.code, 'QQCODE');
  assert.equal(coded.body.data.uin, '10001');
  assert.equal(coded.body.data.app_id, napcatLogin.APP_ID);
  assert.equal((await invoke('post', '/api/qq-login/tasks/:taskId/cancel', {}, { taskId: 'qq-1' })).body.data.status, 'cancelled');
});

test('QQ 未配置时给出 503 而不是 500', async () => {
  napcatLogin.create = async () => {
    throw new Error('NapCat 扫码登录未配置');
  };
  const res = await fixture().invoke('post', '/api/qq-login/tasks');
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /未配置/);
});

test('所有 App 登录路由都要求登录凭证', async () => {
  const { routes, invoke } = fixture();
  for (const key of routes.keys()) {
    const split = key.indexOf(' ');
    const res = await invoke(key.slice(0, split), key.slice(split + 1), {}, {}, '');
    assert.equal(res.statusCode, 401, `${key} 应拒绝无凭证请求`);
  }
});

test('微信任务返回 qr_url 且 /qr 输出真实图片字节', async () => {
  wxAdapter.getQRCode = async owner => {
    assert.equal(owner, 'alice');
    return wxQr;
  };
  const { invoke } = fixture();
  const created = await invoke('post', '/api/wx-login/tasks');
  assert.equal(created.statusCode, 200);
  const taskId = created.body.data.task_id;
  assert.equal(created.body.data.app_id, 'wx5306c5978fdb76e4');
  assert.equal(created.body.data.status, 'waiting');
  assert.equal(created.body.data.qr_url, `/api/wx-login/tasks/${taskId}/qr`);
  const image = await invoke('get', '/api/wx-login/tasks/:taskId/qr', {}, { taskId });
  assert.equal((await invoke('get', '/api/wx-login/tasks/:taskId/qr', {}, { taskId }, 't', 'bob')).statusCode, 403);
  assert.equal(image.statusCode, 200);
  assert.equal(image.contentType, 'image/png');
  assert.equal(image.headers['Cache-Control'], 'no-store');
  assert.equal(Buffer.compare(image.sent, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])), 0);
});

test('微信扫码状态按等待、已扫码、已授权流转并暴露 openid', async () => {
  wxAdapter.getQRCode = async () => wxQr;
  const { invoke } = fixture();
  const taskId = (await invoke('post', '/api/wx-login/tasks')).body.data.task_id;

  wxAdapter.checkQR = async () => ({ Success: true, Data: { status: 0 } });
  assert.equal((await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId })).body.data.status, 'waiting');
  wxAdapter.checkQR = async () => ({ Success: true, Data: { status: 1 } });
  assert.equal((await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId })).body.data.status, 'scanned');
  wxAdapter.checkQR = async (sessionId, owner) => {
    assert.equal(sessionId, 'session-1');
    assert.equal(owner, 'alice');
    return { Success: true, Data: { acctSectResp: { userName: 'wxopenid', nickName: '微信昵称' } } };
  };
  assert.equal((await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId })).body.data.status, 'authorized');
  assert.deepEqual(pendingWxBinding(taskId, 'alice'), { sessionId: 'session-1', openid: 'wxopenid' });
  assert.equal(pendingWxBinding(taskId, 'bob'), null);
});

test('微信未授权不能确认，确认后才能取 code，且任务保留给保存账号用', async () => {
  wxAdapter.getQRCode = async () => wxQr;
  let codeCalls = 0;
  wxAdapter.getFarmCode = async (openid, options) => {
    codeCalls += 1;
    assert.equal(openid, 'wxopenid');
    assert.deepEqual(options, { sessionId: 'session-1', owner: 'alice' });
    return { Success: true, Data: { code: 'WXCODE' } };
  };
  const { invoke } = fixture();
  const taskId = (await invoke('post', '/api/wx-login/tasks')).body.data.task_id;

  const denied = await invoke('post', '/api/wx-login/tasks/:taskId/confirm', {}, { taskId });
  assert.equal(denied.statusCode, 409);

  wxAdapter.checkQR = async () => ({ Success: true, Data: { acctSectResp: { userName: 'wxopenid', nickName: '微信昵称' } } });
  await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId });
  assert.equal((await invoke('post', '/api/wx-login/tasks/:taskId/code', {}, { taskId })).statusCode, 409);
  const confirmed = await invoke('post', '/api/wx-login/tasks/:taskId/confirm', {}, { taskId });
  assert.equal(confirmed.body.data.status, 'ready_for_code');

  const coded = await invoke('post', '/api/wx-login/tasks/:taskId/code', {}, { taskId });
  assert.equal(coded.statusCode, 200);
  await invoke('post', '/api/wx-login/tasks/:taskId/code', {}, { taskId });
  assert.equal(codeCalls, 1);
  assert.deepEqual(coded.body.data, { openid: 'wxopenid', app_id: 'wx5306c5978fdb76e4', code: 'WXCODE', nickname: '微信昵称', err_msg: 'login:ok' });
  assert.deepEqual(pendingWxBinding(taskId, 'alice'), { sessionId: 'session-1', openid: 'wxopenid' });
});

test('微信扫码取消与过期给出终态而不是继续等待', async () => {
  wxAdapter.getQRCode = async () => wxQr;
  const { invoke } = fixture();
  const taskId = (await invoke('post', '/api/wx-login/tasks')).body.data.task_id;
  wxAdapter.checkQR = async () => ({ Success: false, Message: '用户取消扫码' });
  const cancelled = await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId });
  assert.equal(cancelled.body.data.status, 'cancelled');

  const second = (await invoke('post', '/api/wx-login/tasks')).body.data.task_id;
  wxAdapter.checkQR = async () => ({ Success: false, Message: '二维码已过期，请重新获取' });
  const expired = await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId: second });
  assert.equal(expired.body.data.status, 'expired');
  assert.equal((await invoke('get', '/api/wx-login/tasks/:taskId/status', {}, { taskId: second })).statusCode, 404);
});

test('微信任务过期后确认和取码均不再访问上游', async () => {
  wxAdapter.getQRCode = async () => wxQr;
  const { invoke } = fixture();
  const taskId = (await invoke('post', '/api/wx-login/tasks')).body.data.task_id;
  const now = Date.now;
  wxAdapter.getFarmCode = async () => { throw new Error('不应访问上游'); };
  try {
    Date.now = () => now() + 120000;
    assert.equal((await invoke('post', '/api/wx-login/tasks/:taskId/confirm', {}, { taskId })).statusCode, 410);
    assert.equal((await invoke('post', '/api/wx-login/tasks/:taskId/code', {}, { taskId })).statusCode, 404);
    assert.equal(pendingWxBinding(taskId, 'alice'), null);
  } finally {
    Date.now = now;
  }
});

test('微信取二维码失败时不创建假任务', async () => {
  wxAdapter.getQRCode = async () => ({ Success: false, Message: '获取二维码失败: 网络不可用' });
  const res = await fixture().invoke('post', '/api/wx-login/tasks');
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /网络不可用/);
});

test('登录页签配置按 NapCat 扫码开关决定 QQ 页签', async () => {
  const { invoke } = fixture();
  const originalCapability = napcatLogin.capability;
  napcatLogin.capability = () => ({ launchEnabled: true, enabled: false, reasons: ['没有读到 NapCat Token'] });
  const enabled = await invoke('get', '/api/settings/login-config');
  assert.deepEqual(enabled.body.data, { wechatQrLogin: true, qqQrLogin: true, qqQrLoginReady: false, qqQrLoginReasons: ['没有读到 NapCat Token'] });
  napcatLogin.capability = () => ({ launchEnabled: false, enabled: false, reasons: ['当前不是扫码版启动'] });
  const disabled = await invoke('get', '/api/settings/login-config');
  assert.equal(disabled.body.data.qqQrLogin, false);
  napcatLogin.capability = originalCapability;
});