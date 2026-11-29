'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { registerAdminAccountRoutes } = require('../src/controllers/admin-account-routes');
const { registerLoginFeatureFlagsRoutes } = require('../src/controllers/login-feature-flags-routes');

function fixture(options = {}) {
  const routes = new Map(), calls = [], saved = [], gids = new Map([['7', [11]]]);
  const existing = { id: '7', username: 'alice', platform: 'qq', ...options.existing };
  let flags = { harLogin: options.enabled !== false };
  const app = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (url, ...handlers) => routes.set(`${method} ${url}`, handlers)]));
  const store = {
    getLoginFeatureFlags: () => ({ ...flags }),
    setLoginFeatureFlags: value => { calls.push('flags'); flags = value; return { ...flags }; },
    getKnownFriendGids: id => gids.get(id) || [],
    setKnownFriendGids(id, values) { calls.push(`gids:${id}`); gids.set(id, values); },
  };
  const provider = {
    getAccounts: () => ({ accounts: [existing] }),
    isAccountRunning: () => !!options.running,
    syncAccountConfig: id => calls.push(`sync:${id}`),
    clearFriendsCache: async id => calls.push(`clear:${id}`),
    startAccount: async id => { calls.push(`start:${id}`); assert.ok(gids.has(id) || !options.expectGids); },
    restartAccount: async id => { calls.push(`restart:${id}`); assert.ok(gids.has(id)); },
  };
  registerAdminAccountRoutes({ app, provider, store,
    getAccountsForUser: () => [existing], resolveAccountReference: id => id === 'alias' ? '7' : String(id),
    canAccessAccount: (req, id) => id === '7' && req.currentUser.username === 'alice',
    userStore: { checkAccountQuota: () => ({ ok: !options.noQuota, error: 'quota' }) },
    addOrUpdateAccount(account) {
      if (options.saveThrows) throw new Error('save failed');
      saved.push({ ...account }); calls.push('save');
      return { accounts: [{ ...account, id: account.id || '8' }] };
    },
  });
  registerLoginFeatureFlagsRoutes({ app, store, requireAdminRole: (req, res, next) => next() });
  async function request(route, body, role = 'user', username = 'alice') {
    const req = { body, currentUser: { role, username } };
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    const handlers = routes.get(route);
    async function run(index) { if (index < handlers.length) await handlers[index](req, res, () => run(index + 1)); }
    await run(0); return res;
  }
  return { calls, saved, gids, request, save: (body, username) => request('post /api/accounts', body, 'user', username) };
}
const valid = { name: 'HAR account', platform: 'qq', loginType: 'har', code: ' code ', knownFriendGids: ['12', '12', '13'] };

test('feature flag reads are no-store and admin writes require superadmin, boolean and confirmation', async () => {
  const f = fixture({ enabled: false });
  const read = await f.request('get /api/login-feature-flags');
  assert.deepEqual(read.body, { ok: true, data: { harLogin: false } });
  assert.equal(read.headers['Cache-Control'], 'no-store');
  for (const role of ['user', 'admin']) {
    assert.equal((await f.request('get /api/admin/login-feature-flags', {}, role)).statusCode, 403);
    assert.equal((await f.request('post /api/admin/login-feature-flags', { harLogin: true, confirmed: true }, role)).statusCode, 403);
  }
  for (const body of [{ harLogin: true }, { harLogin: 'true', confirmed: true }, { harLogin: true, confirmed: 'true' }]) {
    assert.equal((await f.request('post /api/admin/login-feature-flags', body, 'super_admin')).statusCode, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request('post /api/admin/login-feature-flags', { harLogin: true, confirmed: true }, 'super_admin')).body.data.harLogin, true);
  assert.equal((await f.save(valid)).body.ok, true);
});

test('new HAR account stores deduplicated GIDs under saved ID before start without leaking GIDs into account', async () => {
  const f = fixture({ expectGids: true });
  assert.equal((await f.save(valid)).body.ok, true);
  assert.deepEqual(f.calls, ['save', 'gids:8', 'sync:8', 'start:8']);
  assert.deepEqual(f.gids.get('8'), [12, 13]);
  assert.equal(f.saved[0].code, 'code');
  assert.equal(f.saved[0].loginType, 'har');
  assert.equal(f.saved[0].username, 'alice');
  assert.equal(Object.hasOwn(f.saved[0], 'knownFriendGids'), false);
});

test('running update merges existing GIDs and synchronizes and clears cache before existing restart lifecycle', async () => {
  const f = fixture({ running: true });
  assert.equal((await f.save({ ...valid, id: 'alias' })).body.ok, true);
  assert.deepEqual(f.calls, ['save', 'gids:7', 'sync:7', 'clear:7', 'restart:7']);
  assert.deepEqual(f.gids.get('7'), [11, 12, 13]);
});

test('stopped update stays stopped; non-HAR requests cannot inject known GIDs', async () => {
  const f = fixture();
  await f.save({ ...valid, id: '7' });
  assert.equal(f.calls.some(c => c.startsWith('start') || c.startsWith('restart')), false);
  const manual = fixture();
  await manual.save({ id: '7', name: 'rename', knownFriendGids: ['99'] });
  assert.deepEqual(manual.calls, ['save']);
  assert.equal(Object.hasOwn(manual.saved[0], 'knownFriendGids'), false);
});

for (const [label, options, body, username, status] of [
  ['disabled', { enabled: false }, valid, 'alice', 403],
  ['ownership', {}, { ...valid, id: '7' }, 'bob', 403],
  ['quota', { noQuota: true }, valid, 'alice', 403],
  ['save failure', { saveThrows: true }, valid, 'alice', 500],
]) {
  test(`${label} cannot write GIDs or start`, async () => {
    const f = fixture(options);
    assert.equal((await f.save(body, username)).statusCode, status);
    assert.deepEqual(f.calls, []);
  });
}
test('HAR rejects missing or existing WeChat targets before mutation', async () => {
  for (const [id, existing, status] of [['99', {}, 403], ['7', { platform: 'wx' }, 400], ['7', { wxid: 'wx-user' }, 400]]) {
    const f = fixture({ existing });
    assert.equal((await f.save({ ...valid, id })).statusCode, status);
    assert.deepEqual(f.calls, []);
  }
});
test('HAR account persistence allowlists fields so raw HAR content is never stored', async () => {
  const f = fixture();
  await f.save({ ...valid, har: 'secret raw HAR', owner: 'mallory', username: 'mallory' });
  assert.equal(Object.hasOwn(f.saved[0], 'har'), false);
  assert.equal(Object.hasOwn(f.saved[0], 'owner'), false);
  assert.equal(f.saved[0].username, 'alice');
});
const invalid = [
  { code: '' }, { code: '  ' }, { code: 123 }, { code: 'bad code' }, { code: 'bad\ncode' }, { code: 'bad\u0000code' }, { code: 'bad\u007fcode' }, { code: 'x'.repeat(4097) },
  { platform: 'wx' }, { platform: undefined }, { knownFriendGids: undefined },
  ...['0', '-1', '1.5', '1e2', '12junk', '9007199254740992', '01', '', ' 1'].map(gid => ({ knownFriendGids: [gid] })),
  { knownFriendGids: [1] }, { knownFriendGids: Array(10001).fill('1') },
  ...['wxid', 'wxSessionId', 'wxLoginTaskId', 'loginBuffer', 'refreshToken', 'napcatLoginTaskId', 'napcatChannelId', 'gatewayUrl', 'qqFriendOpenIds', 'openId', 'uin'].map(field => ({ [field]: '' })),
];
for (const [index, patch] of invalid.entries()) {
  test(`rejects malformed/mixed HAR input ${index} before mutation`, async () => {
    const f = fixture();
    assert.equal((await f.save({ ...valid, ...patch })).statusCode, 400);
    assert.deepEqual(f.calls, []);
    assert.equal(f.saved.length, 0);
  });
}
