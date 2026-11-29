const assert = require('node:assert/strict');
const { test } = require('node:test');
const { credentials, ownedSavedAccounts } = require('../src/services/napcat-login-password');
const { registerAdminNapcatLoginRoutes } = require('../src/controllers/admin-napcat-login-routes');
const json = payload => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });

function fixture(t, pool = false) {
  const original = global.fetch;
  const previous = { ...process.env };
  Object.assign(process.env, { NAPCAT_LOGIN_ENABLED: 'true', NAPCAT_TOKEN: 'fake-token', NAPCAT_WEBUI_URL: 'http://one.test/api', NAPCAT_OPENAUTH_URL: 'http://one.test/plugin' });
  if (pool) process.env.NAPCAT_LOGIN_CHANNELS_JSON = JSON.stringify(['one', 'two'].map(id => ({ id, webui: `http://${id}.test/api`, plugin: `http://${id}.test/plugin`, token: `${id}-token` })));
  else delete process.env.NAPCAT_LOGIN_CHANNELS_JSON;
  const calls = [];
  const states = new Map();
  global.fetch = async (url, options) => {
    const parsed = new URL(url);
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ host: parsed.hostname, path: parsed.pathname, body, headers: options.headers });
    const state = states.get(parsed.hostname) || {};
    states.set(parsed.hostname, state);
    if (parsed.pathname.endsWith('/auth/login')) return json({ code: 0, data: { Credential: `${parsed.hostname}-credential` } });
    if (parsed.pathname.endsWith('/PasswordLogin')) { state.uin = body.uin; return json({ code: 0, data: { needCaptcha: true, proofWaterUrl: 'https://captcha.test/', sid: 'sid' } }); }
    if (parsed.pathname.endsWith('/CaptchaLogin')) return json({ code: 0, data: { needNewDevice: true, jumpUrl: 'https://device.test/' } });
    if (parsed.pathname.endsWith('/GetNewDeviceQRCode')) return json({ code: 0, data: { str_url: 'https://device.test/?str_url=device-token' } });
    if (parsed.pathname.endsWith('/PollNewDeviceQR')) return json({ code: 0, data: { uint32_guarantee_status: 0, str_nt_succ_token: 'verified-sig' } });
    if (parsed.pathname.endsWith('/NewDeviceLogin')) { state.loggedIn = true; return json({ code: 0 }); }
    if (parsed.pathname.endsWith('/CheckLoginStatus')) return json({ code: 0, data: { isLogin: !!state.loggedIn } });
    if (parsed.pathname.endsWith('/GetQQLoginInfo')) return json({ code: 0, data: { uin: state.uin, nickname: 'fake' } });
    if (parsed.pathname.endsWith('/GetQQLoginQrcode')) return json({ code: 0, data: { qrcode: 'https://qr.test/' } });
    if (parsed.pathname.endsWith('/status')) return json({ ok: true, ready: true });
    if (parsed.pathname.endsWith('/miniapp')) return json({ ok: true, code: 'fake-code', uin: state.uin, nickname: 'fake', openId: 'fake-openid', friendOpenIds: { openIds: ['friend'] } });
    if (parsed.pathname.endsWith('/logout')) { state.loggedIn = false; return json({ ok: true, loggedOut: true }); }
    if (parsed.pathname.endsWith('/quick-login/profiles')) return json({ ok: true, profiles: [{ uin: '12345', updatedAt: 100 }] });
    if (parsed.pathname.endsWith('/quick-login')) { state.uin = body.uin; state.loggedIn = true; return json({ ok: true, accepted: true }); }
    return json({ code: 0 });
  };
  delete require.cache[require.resolve('../src/services/napcat-login')];
  const login = require('../src/services/napcat-login');
  t.after(() => { login.invalidateForMaintenance(); global.fetch = original; for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]; Object.assign(process.env, previous); });
  return { login, calls, states };
}

test('failed remote cleanup releases the local slot and clears private task state', async t => {
  const { login, states } = fixture(t);
  const first = await login.create('alice');
  states.get('one.test').loggedIn = true;
  states.get('one.test').uin = '12345';
  await login.status(first.taskId, 'alice');
  const base = global.fetch;
  global.fetch = async (url, options) => {
    if (url.endsWith('/logout')) throw new Error('cleanup unavailable');
    return base(url, options);
  };
  await assert.rejects(login.cancel(first.taskId, 'alice'), /cleanup unavailable/);
  await assert.rejects(login.status(first.taskId, 'alice'), /不存在或已过期/);
  states.get('one.test').loggedIn = false;
  global.fetch = base;
  const second = await login.create('bob');
  assert.notEqual(second.taskId, first.taskId);
  await login.cancel(first.taskId, 'alice');
  assert.equal((await login.status(second.taskId, 'bob')).taskId, second.taskId);
  await login.cancel(second.taskId, 'bob');
});

test('cleanup keeps its channel reserved until it settles and duplicate cancel shares cleanup', async t => {
  const { login, states, calls } = fixture(t);
  const first = await login.create('alice');
  Object.assign(states.get('one.test'), { loggedIn: true, uin: '12345' });
  await login.status(first.taskId, 'alice');
  const base = global.fetch;
  let rejectLogout;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  global.fetch = async (url, options) => {
    if (url.endsWith('/logout')) {
      entered();
      return new Promise((resolve, reject) => { rejectLogout = reject; });
    }
    return base(url, options);
  };
  const cancel = login.cancel(first.taskId, 'alice');
  await started;
  const duplicate = login.cancel(first.taskId, 'alice');
  await assert.rejects(login.create('bob'), /所有 QQ 登录通道正在使用/);
  rejectLogout(new Error('cleanup unavailable'));
  await Promise.all([assert.rejects(cancel), assert.rejects(duplicate)]);
  global.fetch = base;
  states.get('one.test').loggedIn = false;
  const next = await login.create('bob');
  await login.cancel(next.taskId, 'bob');
  assert.equal(calls.filter(call => call.path.endsWith('/GetQQLoginQrcode')).length, 2);
});

test('expired QR tasks are reclaimed on create even before the expiry timer runs', async t => {
  const { login } = fixture(t);
  const old = await login.create('alice');
  const now = Date.now;
  Date.now = () => now() + 180000;
  try {
    const next = await login.create('bob');
    assert.notEqual(next.taskId, old.taskId);
    await login.cancel(next.taskId, 'bob');
  } finally { Date.now = now; }
});

test('old creation completion cannot clear a new generation channel reservation', async t => {
  const { login } = fixture(t);
  const base = global.fetch;
  const pending = [];
  global.fetch = async (url, options) => {
    if (url.endsWith('/GetQQLoginQrcode')) return new Promise(resolve => pending.push(resolve));
    return base(url, options);
  };
  const old = login.create('alice');
  // Wait for the deferred QR request without advancing real task timers.
  while (pending.length < 1) await new Promise(resolve => setImmediate(resolve));
  login.beginMaintenance();
  login.invalidateForMaintenance();
  login.endMaintenance();
  const next = login.create('bob');
  while (pending.length < 2) await new Promise(resolve => setImmediate(resolve));
  const rejected = assert.rejects(old, /自动维护/);
  pending[0](json({ code: 0, data: { qrcode: 'https://qr.test/old' } }));
  await rejected;
  await assert.rejects(login.create('carol'), /所有 QQ 登录通道正在使用/);
  pending[1](json({ code: 0, data: { qrcode: 'https://qr.test/new' } }));
  const task = await next;
  await login.cancel(task.taskId, 'bob');
});

test('QR status preserves actual initialization, failure and ready phases', async t => {
  const { login } = fixture(t);
  const task = await login.create('alice');
  const fetchBase = global.fetch;
  let state = { isLogin: false, isOffline: false, qrLoginAccepted: true, loginPhase: 'initializing' };
  let infoFails = false;
  global.fetch = async (url, options) => {
    if (url.endsWith('/CheckLoginStatus')) return json({ code: 0, data: state });
    if (url.endsWith('/GetQQLoginInfo')) return infoFails ? json({ code: -1, message: 'identity not ready' }) : json({ code: 0, data: { uin: '12345' } });
    return fetchBase(url, options);
  };
  assert.equal((await login.status(task.taskId, 'alice')).status, 'initializing');
  assert.equal((await login.status(task.taskId, 'alice')).error.includes('初始化'), true);
  assert.equal((await login.status(task.taskId, 'alice')).qrImage, task.qrImage);
  state = { isLogin: false, loginError: 'QQ initialization failed' };
  const failure = await login.status(task.taskId, 'alice');
  assert.equal(failure.status, 'failed');
  assert.equal(failure.error, 'QQ initialization failed');
  state = { isLogin: true, loginPhase: 'ready' };
  infoFails = true;
  assert.equal((await login.status(task.taskId, 'alice')).status, 'initializing');
  infoFails = false;
  const ready = await login.status(task.taskId, 'alice');
  assert.equal(ready.status, 'confirmed');
  assert.equal(ready.error, '');
  global.fetch = fetchBase;
  await login.cancel(task.taskId, 'alice');
});

test('QR confirmation waits through OneBot startup and requires ready plugin identity', async t => {
  const { login } = fixture(t);
  const task = await login.create('alice');
  const fetchBase = global.fetch;
  let health = { ok: true, ready: false, uin: '12345' };
  global.fetch = async (url, options) => {
    if (url.endsWith('/CheckLoginStatus')) return json({ code: -1, message: 'OneBot context not available' });
    if (url.endsWith('/status')) return json(health);
    return fetchBase(url, options);
  };
  assert.equal((await login.status(task.taskId, 'alice')).status, 'waiting_scan');
  health = { ok: true, ready: true };
  assert.equal((await login.status(task.taskId, 'alice')).status, 'waiting_scan');
  health = { ok: true, ready: true, uin: '12345', nickname: 'fake' };
  assert.equal((await login.status(task.taskId, 'alice')).status, 'confirmed');
  global.fetch = fetchBase;
  await login.cancel(task.taskId, 'alice');
});

test('OneBot startup fallback rejects a different quick-login identity', async t => {
  const { login } = fixture(t);
  const task = await login.create('alice', { mode: 'quick', uin: '12345', accountId: 'a1' });
  const fetchBase = global.fetch;
  global.fetch = async (url, options) => {
    if (url.endsWith('/CheckLoginStatus')) return json({ code: -1, message: 'OneBot context not available' });
    if (url.endsWith('/status')) return json({ ok: true, ready: true, uin: '54321' });
    return fetchBase(url, options);
  };
  await assert.rejects(() => login.status(task.taskId, 'alice'), /身份/);
  assert.equal(login.peekPendingQqInfo(task.taskId, 'alice'), null);
});

const account = { id: 'a1', username: 'alice', loginType: 'napcat_open_auth', uin: '12345', name: 'mine' };

test('password credential validation accepts digits and never the reference double-backslash pattern', () => {
  assert.equal(credentials({ uin: '12345', password: 'secret' }).passwordMd5, '5ebe2294ecd0e0f08eab7690d2a6ee69');
  for (const uin of ['\\ddddd', 'abcde', '1234', '12345x']) assert.throws(() => credentials({ uin, password: 'secret' }));
  assert.deepEqual(ownedSavedAccounts('alice', [account, { ...account, id: 'b', username: 'bob' }], [{ uin: '12345', updatedAt: 3 }]).map(a => a.accountId), ['a1']);
});

test('password task completes captcha/device flow without returning password material', async t => {
  const { login, calls } = fixture(t);
  await assert.rejects(() => login.create('', {}), /未登录/);
  const task = await login.create('alice', { mode: 'password', uin: '12345', password: 'secret' });
  assert.equal(task.status, 'captcha');
  assert.equal(task.needCaptcha, true);
  assert.equal(JSON.stringify(task).includes('5ebe2294'), false);
  const before = calls.length;
  await assert.rejects(() => login.passwordAction(task.taskId, 'bob', 'captcha', { ticket: 'x', randstr: 'x' }), /不存在/);
  assert.equal(calls.length, before);
  await assert.rejects(() => login.passwordAction(task.taskId, 'alice', 'captcha', {}), /验证码/);
  assert.equal((await login.passwordAction(task.taskId, 'alice', 'captcha', { ticket: 'ticket', randstr: 'rand' })).status, 'device');
  const device = await login.passwordAction(task.taskId, 'alice', 'qrcode');
  assert.match(device.deviceQrImage, /^data:image\/png;base64,/);
  assert.equal(device.bytesToken, Buffer.from('device-token').toString('base64'));
  assert.equal((await login.passwordAction(task.taskId, 'alice', 'poll')).deviceStatus, 0);
  await login.passwordAction(task.taskId, 'alice', 'login');
  assert.equal((await login.status(task.taskId, 'alice')).status, 'confirmed');
  assert.deepEqual(await login.code(task.taskId, 'alice'), { code: 'fake-code', uin: '12345', nickname: 'fake' });
  assert.equal(login.peekPendingQqInfo(task.taskId, 'bob'), null);
  const pending = login.peekPendingQqInfo(task.taskId, 'alice');
  assert.equal(pending.openId, 'fake-openid');
  assert.deepEqual(pending.friendOpenIds, { openIds: ['friend'] });
  assert.equal(pending.passwordMd5, undefined);
  assert.equal(calls.find(c => c.path.endsWith('/NewDeviceLogin')).body.newDevicePullQrCodeSig, 'verified-sig');
  login.consumePendingQqInfo(task.taskId, 'alice');
  assert.equal(login.peekPendingQqInfo(task.taskId, 'alice'), null);
});

test('pool assigns different owners independent credentials and rejects full capacity', async t => {
  const { login, calls } = fixture(t, true);
  const [a, b] = await Promise.all([login.create('alice'), login.create('bob')]);
  await assert.rejects(() => login.create('charlie'), /所有 QQ/);
  await Promise.all([login.status(a.taskId, 'alice'), login.status(b.taskId, 'bob')]);
  for (const call of calls.filter(c => c.path.endsWith('/CheckLoginStatus'))) assert.equal(call.headers.Authorization, `Bearer ${call.host}-credential`);
  assert.deepEqual(new Set(calls.filter(c => c.path.endsWith('/GetQQLoginQrcode')).map(c => c.host)), new Set(['one.test', 'two.test']));
  await login.cancel(a.taskId, 'alice');
  const c = await login.create('charlie');
  await login.cancel(c.taskId, 'charlie');
  await login.cancel(b.taskId, 'bob');
});

test('quick recovery binds saved account and preserves identity before code', async t => {
  const { login, states } = fixture(t);
  assert.deepEqual((await login.savedAccounts('alice', [account, { ...account, id: 'other', username: 'bob' }])).map(a => a.accountId), ['a1']);
  const result = await login.refreshSavedAccount(account);
  assert.equal(result.uin, '12345');
  assert.equal(result.code, 'fake-code');
  assert.equal(result.openId, 'fake-openid');
  await assert.rejects(() => login.refreshSavedAccount({ ...account, username: '' }), /未登录/);
  const task = await login.create('alice', { mode: 'password', uin: '54321', password: 'secret' });
  states.get('one.test').loggedIn = true;
  states.get('one.test').uin = '99999';
  await assert.rejects(() => login.status(task.taskId, 'alice'), /身份/);
});

test('cancelled code response cannot resurrect pending and recovery cannot reuse interactive quick task', async t => {
  const { login } = fixture(t);
  const task = await login.create('alice', { mode: 'quick', uin: '12345', accountId: 'a1' });
  await assert.rejects(() => login.refreshSavedAccount(account), /交互登录任务/);
  await login.status(task.taskId, 'alice');
  const fetchBefore = global.fetch;
  let resolveMiniapp;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/miniapp')) { started(); return new Promise(resolve => { resolveMiniapp = resolve; }); }
    return fetchBefore(url, options);
  };
  const code = login.code(task.taskId, 'alice');
  await ready;
  await login.cancel(task.taskId, 'alice');
  resolveMiniapp(json({ ok: true, code: 'late-code', uin: '12345' }));
  await assert.rejects(() => code, /取消或过期/);
  assert.equal(login.peekPendingQqInfo(task.taskId, 'alice'), null);
});

test('routes reject anonymous and arbitrary quick uin and pass server-owned channel/account', async () => {
  const routes = new Map();
  const calls = [];
  registerAdminNapcatLoginRoutes({ app: { get: (p, h) => routes.set(p, h), post: (p, h) => routes.set(p, h) }, getAccountsForUser: () => [account], login: { capability: () => ({}), savedAccounts: async () => [{ accountId: 'a1', uin: '12345', channelId: 'trusted' }], create: async (...args) => { calls.push(args); return {}; } } });
  async function request(path, body, username = 'alice') {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; } };
    await routes.get(path)({ body, currentUser: { username } }, res);
    return res;
  }
  assert.equal((await request('/api/napcat-login/tasks', {}, '')).statusCode, 401);
  assert.equal((await request('/api/napcat-login/tasks', { mode: 'quick', uin: '12345' })).statusCode, 400);
  assert.equal((await request('/api/napcat-login/tasks/quick-login', { accountId: 'a1', uin: '99999' })).statusCode, 404);
  await request('/api/napcat-login/tasks/quick-login', { accountId: 'a1', uin: '12345', channelId: 'attacker' });
  assert.deepEqual(calls[0], ['alice', { mode: 'quick', uin: '12345', accountId: 'a1', channelId: 'trusted' }]);
});
