'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Evaluate only the route module: no real store, login service, or network is loaded.
const routeFile = path.join(__dirname, '../src/controllers/admin-account-routes.js');
const routeSource = fs.readFileSync(routeFile, 'utf8');

function fixture({ owned = true, validTask = true, validSession = true, saveThrows = false } = {}) {
  const calls = [];
  const saved = [];
  const routes = new Map();
  let accounts = [{ id: '7', username: owned ? 'alice' : 'bob', wxid: 'old-openid', loginBuffer: 'old-buffer' }];
  const binding = { sessionId: 'session-alice', openid: 'openid-alice' };
  const pending = { loginBuffer: 'server-buffer', refreshtoken: 'server-refresh', accesstoken: 'server-access', avatar: 'server-avatar' };
  const module = { exports: {} };
  const dependencies = {
    './admin-account-access': { getAccountOwner: account => account.username },
    '../config/user-system': { isElevatedRole: role => role === 'super_admin' },
    './mobile-login-compat': {
      pendingWxBinding(taskId, owner) {
        calls.push(['binding', taskId, owner]);
        return validTask && taskId === 'task-alice' && owner === 'alice' ? binding : null;
      },
    },
    '../services/wx-login-adapter': {
      peekPendingWxInfo(...args) {
        calls.push(['peek', ...args]);
        assert.deepEqual(args, [binding.sessionId, binding.openid, 'alice']);
        return validSession ? pending : null;
      },
      consumePendingWxInfo(...args) {
        calls.push(['consume', ...args]);
        assert.deepEqual(args, [binding.sessionId, binding.openid, 'alice']);
        return true;
      },
    },
    '../models/store': { clearAccountLogin: id => calls.push(['clearLogin', id]) },
  };
  vm.runInNewContext(routeSource, {
    module,
    exports: module.exports,
    URL,
    require(id) {
      assert.ok(Object.hasOwn(dependencies, id), `unexpected dependency: ${id}`);
      return dependencies[id];
    },
  }, { filename: routeFile });
  const provider = {
    getAccounts: () => ({ accounts }),
    isAccountRunning: () => false,
    startAccount: id => { calls.push(['start', id]); return Promise.resolve(); },
    saveAutoCodeRefresh: async (id, config) => { calls.push(['autoRefresh', id, { ...config }]); },
  };
  module.exports.registerAdminAccountRoutes({
    app: Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (url, handler) => routes.set(`${method} ${url}`, handler)])),
    provider,
    addOrUpdateAccount(account) {
      calls.push(['save']);
      if (saveThrows) throw new Error('offline persistence failure');
      const copy = { ...account };
      saved.push(copy);
      if (account.id) accounts = accounts.map(existing => existing.id === account.id ? { ...existing, ...copy } : existing);
      else accounts = [...accounts, { id: '8', ...copy }];
      return { accounts };
    },
    getAccountsForUser: username => username ? accounts.filter(account => account.username === username) : accounts,
    resolveAccountReference: id => String(id),
    canAccessAccount: (req, id) => accounts.some(account => account.id === id && account.username === req.currentUser.username),
    userStore: { checkAccountQuota: () => ({ ok: true }) },
    store: {},
  });
  async function save(body, username = 'alice') {
    const response = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get('post /api/accounts')({ body, currentUser: { username, role: 'user' } }, response);
    return response;
  }
  return { save, calls, saved };
}

for (const updating of [false, true]) {
  test(`task binding ${updating ? 'updates an owned account' : 'creates an account'} with server credentials`, async () => {
    const f = fixture();
    const body = { ...(updating ? { id: '7' } : {}), name: 'offline account', code: 'farm-code', wxLoginTaskId: 'task-alice', loginBuffer: 'forged-buffer', refreshtoken: 'forged-refresh', accesstoken: 'forged-access' };
    const response = await f.save(body);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.ok, true);
    assert.equal(f.saved.length, 1);
    const saved = f.saved[0];
    assert.equal(saved.wxid, 'openid-alice');
    assert.equal(saved.wxSessionId, 'session-alice');
    assert.equal(saved.platform, 'wx');
    assert.equal(saved.loginType, 'wx_qr');
    assert.equal(saved.loginBuffer, 'server-buffer');
    assert.equal(saved.refreshtoken, 'server-refresh');
    assert.equal(saved.accesstoken, 'server-access');
    assert.equal(saved.avatar, 'server-avatar');
    assert.equal(saved.wxDefaultsApplied, true);
    assert.equal(Object.hasOwn(saved, 'wxLoginTaskId'), false);
    assert.equal(body.wxLoginTaskId, 'task-alice', 'request body must remain intact');
    assert.equal(saved.id, updating ? '7' : undefined);
    if (!updating) {
      assert.equal(saved.username, 'alice');
      assert.ok(f.calls.some(call => call[0] === 'autoRefresh'), 'native WeChat task save must enable auto refresh');
    }
    assert.equal(f.calls.filter(call => call[0] === 'consume').length, 1);
    assert.ok(f.calls.findIndex(call => call[0] === 'save') < f.calls.findIndex(call => call[0] === 'consume'));
  });
}

for (const conflict of [{ wxid: 'other-openid' }, { wxSessionId: 'other-session' }, { platform: 'qq' }]) {
  test(`rejects task identity conflict ${Object.keys(conflict)[0]} before persistence or consumption`, async () => {
    const f = fixture();
    const response = await f.save({ wxLoginTaskId: 'task-alice', ...conflict });
    assert.equal(response.statusCode, 400);
    assert.equal(response.body.ok, false);
    assert.equal(f.saved.length, 0);
    assert.equal(f.calls.some(call => ['peek', 'consume', 'start'].includes(call[0])), false);
  });
}

test('accepts matching explicit session and wxid while retaining server-only credentials', async () => {
  const f = fixture();
  const response = await f.save({ wxLoginTaskId: 'task-alice', wxSessionId: 'session-alice', wxid: 'openid-alice', platform: 'wx' });
  assert.equal(response.statusCode, 200);
  assert.equal(f.saved[0].loginBuffer, 'server-buffer');
  assert.equal(Object.hasOwn(f.saved[0], 'wxLoginTaskId'), false);
});

test('another user cannot resolve or consume an owner-bound task', async () => {
  const f = fixture();
  const response = await f.save({ wxLoginTaskId: 'task-alice' }, 'bob');
  assert.equal(response.statusCode, 400);
  assert.equal(f.saved.length, 0);
  assert.equal(f.calls.some(call => ['peek', 'consume'].includes(call[0])), false);
});

test('an owned task cannot write credentials into another user account', async () => {
  const f = fixture({ owned: false });
  const response = await f.save({ id: '7', wxLoginTaskId: 'task-alice' });
  assert.equal(response.statusCode, 403);
  assert.equal(f.saved.length, 0);
  assert.equal(f.calls.some(call => ['peek', 'consume', 'clearLogin', 'start'].includes(call[0])), false);
});

for (const options of [{ validTask: false }, { validSession: false }, { saveThrows: true }]) {
  test(`does not consume pending credentials on ${Object.keys(options)[0]}`, async () => {
    const f = fixture(options);
    const response = await f.save({ wxLoginTaskId: 'task-alice' });
    assert.equal(response.statusCode, options.saveThrows ? 500 : 400);
    assert.equal(f.saved.length, 0);
    assert.equal(f.calls.some(call => call[0] === 'consume'), false);
  });
}
