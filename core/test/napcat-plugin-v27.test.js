const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const load = relative => import(pathToFileURL(path.resolve(__dirname, '../../napcat', relative)).href);
function record(root, uin = '12345') {
  fs.mkdirSync(path.join(root, 'nt_qq/global/nt_db'), { recursive: true });
  fs.mkdirSync(path.join(root, 'nt_qq/global/nt_data/Login'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nt_qq/global/nt_db/login.db'), 'fake SQLite data');
  fs.writeFileSync(path.join(root, 'nt_qq/global/nt_db/login.db-wal'), 'fake WAL');
  fs.writeFileSync(path.join(root, 'nt_qq/global/nt_db/login.db-shm'), 'process local');
  fs.writeFileSync(path.join(root, 'nt_qq/global/nt_data/Login', `.${uin}`), 'fake marker');
}
test('snapshot only real current records, preserve WAL, remove shm and safely restore mount contents', async t => {
  const { createProfileStore, normalizeUin } = await load('plugins/qq-miniapp-openauth/quick-login.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-profile-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const liveRoot = path.join(temp, 'QQ');
  const store = createProfileStore({ liveRoot, root: path.join(temp, 'profiles') });
  assert.throws(() => normalizeUin('../../x'));
  assert.equal(store.save({ uin: '12345' }), false);
  record(liveRoot);
  assert.equal(store.save({ uin: '67890' }), false);
  assert.equal(store.save({ uin: '12345', nickname: 'fake nick' }), true);
  const saved = path.join(temp, 'profiles/12345/QQ/nt_qq/global/nt_db');
  assert.equal(fs.existsSync(path.join(saved, 'login.db-shm')), false);
  assert.equal(fs.existsSync(path.join(saved, 'login.db-wal')), true);
  assert.deepEqual(store.list().map(p => p.uin), ['12345']);
  fs.rmSync(path.join(liveRoot, 'nt_qq'), { recursive: true });
  fs.writeFileSync(path.join(liveRoot, 'stale'), 'old');
  store.restore('12345');
  assert.equal(store.liveHas('12345'), true);
  assert.equal(fs.existsSync(path.join(liveRoot, 'stale')), false);
  assert.throws(() => store.restore('67890'), /unavailable/);
  assert.equal(store.liveHas('12345'), true);
});
test('quick login uses V27 authenticated WebUI request and never returns credentials', async () => {
  const { createQuickLoginClient } = await load('plugins/qq-miniapp-openauth/quick-login.mjs');
  const calls = [];
  const quick = createQuickLoginClient({ token: 'fake-secret', request: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => url.endsWith('/auth/login') ? { code: 0, data: { Credential: 'fake-credential' } } : { code: 0 } };
  } });
  assert.deepEqual(await quick('12345'), { ok: true, uin: '12345', accepted: true });
  await quick('12345');
  assert.equal(calls.length, 3);
  assert.equal(calls[1].url, 'http://127.0.0.1:6099/api/QQLogin/SetQuickLogin');
  assert.equal(calls[1].opts.headers.Authorization, 'Bearer fake-credential');
  assert.deepEqual(JSON.parse(calls[1].opts.body), { uin: '12345' });
});
test('plugin routes enforce authentication and publish only validated cold restart requests', async t => {
  const plugin = await load('plugins/qq-miniapp-openauth/index.mjs');
  const { createProfileStore } = await load('plugins/qq-miniapp-openauth/quick-login.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-routes-'));
  t.after(() => { plugin.plugin_cleanup(); fs.rmSync(temp, { recursive: true, force: true }); });
  const liveRoot = path.join(temp, 'QQ');
  const root = path.join(temp, 'profiles');
  record(liveRoot);
  createProfileStore({ liveRoot, root }).save({ uin: '12345' });
  fs.rmSync(liveRoot, { recursive: true });
  const configPath = path.join(temp, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'fake-secret', qqRoot: liveRoot, quickLoginRoot: root }));
  const routes = new Map();
  const envKeys = ['NAPCAT_CHANNEL_SUPERVISED', 'NAPCAT_RESTART_REQUEST', 'NAPCAT_QUICK_LOGIN_UIN'];
  const old = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  t.after(() => { for (const key of envKeys) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; } });
  process.env.NAPCAT_CHANNEL_SUPERVISED = '1';
  process.env.NAPCAT_RESTART_REQUEST = path.join(temp, 'restart.json');
  delete process.env.NAPCAT_QUICK_LOGIN_UIN;
  await plugin.plugin_init({ configPath, core: { selfInfo: {}, context: { session: { getNodeMiscService: () => ({ checkSessionForMiniApp: async () => ({ code: 'fake-code' }) }) } } }, router: {
    getNoAuth: (url, handler) => routes.set(`GET ${url}`, handler), postNoAuth: (url, handler) => routes.set(`POST ${url}`, handler),
  } });
  async function invoke(key, body, auth = 'Bearer fake-secret') {
    const result = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; return this; } };
    await routes.get(key)({ headers: { authorization: auth }, body }, result); return result;
  }
  assert.equal((await invoke('GET /quick-login/profiles', {}, '')).statusCode, 401);
  assert.equal((await invoke('POST /miniapp', { appId: '1112386029' })).data.code, 'fake-code');
  assert.equal((await invoke('POST /quick-login', { uin: '../bad' })).statusCode, 400);
  const accepted = await invoke('POST /quick-login', { uin: '12345', pid: 999, path: '/ignored' });
  assert.equal(accepted.statusCode, 202);
  assert.equal(accepted.data.restarting, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.NAPCAT_RESTART_REQUEST, 'utf8')), { uin: '12345' });
  assert.equal((await invoke('POST /quick-login', { uin: '12345' })).statusCode, 409);
});

test('supervisor waits for owned process exit before restore, scopes signals and rejects invalid profiles', async t => {
  const { startSupervisor } = await load('channel-supervisor.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-supervisor-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const requestFile = path.join(temp, 'request.json');
  const events = [];
  const children = [];
  const supervisor = startSupervisor({ requestFile, pollMs: 60000, env: {}, args: [],
    store: { list: () => [{ uin: '12345' }], restore: uin => events.push(`restore:${uin}`) },
    spawnChild: (command, args, opts) => {
      events.push(`spawn:${opts.env.NAPCAT_QUICK_LOGIN_UIN}`);
      const child = Object.assign(new EventEmitter(), { pid: 100 + children.length, exitCode: null });
      children.push(child); return child;
    },
    signalGroup: (pid, signal) => {
      assert.ok(children.some(child => child.pid === pid));
      if (signal === 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      events.push(`signal:${pid}:${signal}`);
      if (signal === 'SIGTERM') queueMicrotask(() => { const child = children.find(c => c.pid === pid); child.exitCode = 0; events.push('exit'); child.emit('exit', 0); });
    },
    onExit: code => events.push(`supervisor-exit:${code}`),
  });
  fs.writeFileSync(requestFile, JSON.stringify({ uin: '12345', pid: 99999, path: '/ignored' }));
  await supervisor.check();
  assert.ok(events.indexOf('exit') < events.indexOf('restore:12345'));
  assert.equal(children.length, 2);
  assert.equal(fs.existsSync(requestFile), false);
  fs.writeFileSync(requestFile, JSON.stringify({ uin: '../../invalid' }));
  await supervisor.check();
  assert.equal(children.length, 2);
  assert.ok(events.includes('supervisor-exit:1'));
  await supervisor.stop();
});


test('miniapp extracts QQ friend OpenIDs using verified packet API and keeps auth code on packet failure', async t => {
  const plugin = await load('plugins/qq-miniapp-openauth/index.mjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-friends-'));
  t.after(() => { plugin.plugin_cleanup(); fs.rmSync(temp, { recursive: true, force: true }); });
  const configPath = path.join(temp, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ token: 'test', qqRoot: path.join(temp, 'QQ'), quickLoginRoot: path.join(temp, 'profiles') }));
  const field = (n, bytes) => Buffer.concat([Buffer.from([n * 8 + 2, bytes.length]), bytes]);
  const openId = 'A'.repeat(32);
  const payload = field(4, Buffer.concat([field(2, field(3, Buffer.from(openId))), field(2, field(3, Buffer.from('invalid')))]));
  const routes = new Map(); let fail = false; let packets = 0;
  await plugin.plugin_init({ configPath, core: { selfInfo: { uin: '12345' }, apis: { PacketApi: { pkt: { operation: {
    sendPacket: async (request, response) => {
      packets++; assert.equal(response, true);
      assert.equal(request.cmd, 'LightAppSvc.mini_app_cloudstorage.GetFriendCloudStorage');
      assert.equal(request.data.toString('hex'), '2213120a313131323338363032391a0573636f7265');
      if (fail) throw new Error('secret packet body'); return payload;
    },
  } } } }, context: { session: { getNodeMiscService: () => ({ checkSessionForMiniApp: async () => ({ code: 'fake-code' }) }) } } }, router: {
    getNoAuth: (url, fn) => routes.set(url, fn), postNoAuth: (url, fn) => routes.set(url, fn),
  } });
  const invoke = async () => { const res = { status() { return this; }, json(data) { this.data = data; } };
    await routes.get('/miniapp')({ headers: { authorization: 'Bearer test' }, body: { appId: '1112386029' } }, res); return res.data; };
  const good = await invoke();
  assert.deepEqual(good.friendOpenIds, { openIds: [openId], qqFriendCount: 2, convertedCount: 1, failedCount: 1 });
  assert.equal(good.friendOpenIdsError, '');
  fail = true; const bad = await invoke();
  assert.equal(bad.code, 'fake-code'); assert.equal(bad.friendOpenIds, null);
  assert.ok(bad.friendOpenIdsError); assert.equal(JSON.stringify(bad).includes('secret packet'), false);
  assert.equal(packets, 2);
});
