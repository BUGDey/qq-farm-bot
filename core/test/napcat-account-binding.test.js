'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../src/controllers/admin-account-routes.js'), 'utf8');
function fixture(options = {}) {
  const saved = [], calls = [], routes = new Map();
  const existing = { id: '7', username: 'alice', uin: '123456', name: 'remark', platform: 'qq' };
  const pending = { code: 'server-code', uin: '123456', openId: '', channelId: 'slot2', friendOpenIds: ['friend-openid'], ...options.pending };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, URL, require(id) {
    if (id === './admin-account-access') return { getAccountOwner: a => a.username };
    if (id === '../config/user-system') return { isElevatedRole: r => r === 'super_admin' };
    if (id === '../services/napcat-login') return {
      peekPendingQqInfo(taskId, owner) { calls.push('peek'); return taskId === 'task-alice' && owner === 'alice' && !options.expired ? pending : null; },
      consumePendingQqInfo() { calls.push('consume'); },
    };
    throw new Error(`Unexpected dependency ${id}`);
  } });
  module.exports.registerAdminAccountRoutes({
    app: Object.fromEntries(['get', 'post', 'delete'].map(m => [m, (url, handler) => routes.set(`${m} ${url}`, handler)])),
    provider: { isAccountRunning: () => false, getAccounts: () => ({ accounts: [existing] }), startAccount: async () => {} },
    getAccountsForUser: () => [existing], resolveAccountReference: id => String(id),
    canAccessAccount: (req, id) => id === '7' && req.currentUser.username === 'alice',
    userStore: { checkAccountQuota: () => ({ ok: !options.noQuota, error: 'quota' }) },
    addOrUpdateAccount(account) { if (options.saveThrows) throw new Error('save failed'); calls.push('save'); saved.push({ ...account }); return { accounts: [{ id: '8', ...account }] }; },
    store: {},
  });
  async function save(body, owner = 'alice') {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get('post /api/accounts')({ body, currentUser: { username: owner, role: 'user' } }, res);
    return res;
  }
  return { saved, calls, save };
}
test('QQ task binds server credentials, optional OpenID and private friend/channel fields', async () => {
  const f = fixture();
  const result = await f.save({ napcatLoginTaskId: 'task-alice', code: 'forged', qqFriendOpenIds: ['forged'], napcatChannelId: 'forged' });
  assert.equal(result.body.ok, true);
  assert.equal(f.saved[0].code, 'server-code');
  assert.equal(f.saved[0].uin, '123456');
  assert.equal(f.saved[0].loginType, 'napcat_open_auth');
  assert.equal(f.saved[0].napcatChannelId, 'slot2');
  assert.deepEqual([...f.saved[0].qqFriendOpenIds], ['friend-openid']);
  assert.equal(Object.hasOwn(f.saved[0], 'napcatLoginTaskId'), false);
  assert.deepEqual(f.calls, ['peek', 'save', 'consume']);
});
test('quick login without caller id updates the original account without quota consumption', async () => {
  const f = fixture({ pending: { accountId: '7' }, noQuota: true });
  assert.equal((await f.save({ napcatLoginTaskId: 'task-alice' })).body.ok, true);
  assert.equal(f.saved[0].id, '7');
  assert.equal(Object.hasOwn(f.saved[0], 'name'), false);
});
for (const body of [{ uin: '654321' }, { openId: 'forged' }, { platform: 'wx' }, { wxLoginTaskId: 'wx-task' }, { id: '8' }]) {
  test(`reject QQ task conflict ${Object.keys(body)[0]} without saving or consuming`, async () => {
    const f = fixture({ pending: { accountId: '7' } });
    assert.equal((await f.save({ napcatLoginTaskId: 'task-alice', ...body })).statusCode, 400);
    assert.equal(f.saved.length, 0);
    assert.equal(f.calls.includes('consume'), false);
  });
}
for (const options of [{ expired: true }, { saveThrows: true }, { pending: { accountId: '7', uin: '654321' } }]) {
  test(`QQ binding failure retains unconsumed task: ${Object.keys(options)[0]}`, async () => {
    const f = fixture(options);
    assert.equal((await f.save({ napcatLoginTaskId: 'task-alice' })).body.ok, false);
    assert.equal(f.calls.includes('consume'), false);
  });
}
test('object friend capture and extraction error survive server binding with pending zero GID counts', async () => {
  const f = fixture({ pending: { friendOpenIds: { openIds: ['A'.repeat(32)], qqFriendCount: 2, failedCount: 1 }, friendOpenIdsError: 'capture failed' } });
  await f.save({ napcatLoginTaskId: 'task-alice', qqFriendImportResult: { status: 'success', imported: 999 }, friendOpenIdsError: 'forged' });
  assert.equal(f.saved[0].qqFriendOpenIds.openIds.length, 1);
  assert.equal(f.saved[0].friendOpenIdsError, 'capture failed');
  assert.equal(f.saved[0].qqFriendImportResult.status, 'pending');
  assert.equal(f.saved[0].qqFriendImportResult.converted, 0);
  assert.equal(f.saved[0].qqFriendImportResult.imported, 0);
});
test('other user cannot consume QQ pending task', async () => {
  const f = fixture();
  assert.equal((await f.save({ napcatLoginTaskId: 'task-alice' }, 'bob')).statusCode, 400);
  assert.equal(f.saved.length, 0);
});
