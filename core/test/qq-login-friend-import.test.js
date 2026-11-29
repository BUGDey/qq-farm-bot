const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Evaluate just the login import block with fake game RPCs, not the worker entry.
const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const start = source.indexOf("        if (loginType === 'napcat_open_auth') {");
const end = source.indexOf('        // NapCat only supplies Code/UIN.', start);
assert.ok(start > 0 && end > start);
const block = source.slice(start, end);

async function runImport(config, { staleAfterSync = false } = {}) {
  const calls = []; const logs = []; let current = true;
  await vm.runInNewContext(`(async () => { ${block} })()`, {
    config, loginType: config.loginType, isCurrentLogin: () => current,
    bootstrapQqFriendGids: async () => calls.push(['bootstrap']),
    log: (...args) => logs.push(args),
    require: id => {
      assert.equal(id, '../services/friend-api');
      return { syncFriendsFromOpenIds: async ids => {
        calls.push(['sync', Array.from(ids)]);
        if (staleAfterSync) current = false;
        return { returned: 2, matched: [{ gid: 1 }, { gid: 2 }], errors: [] };
      } };
    },
  });
  return { calls, logs };
}

test('saved-profile friend OpenIDs import after login then run existing GID bootstrap', async () => {
  const config = { loginType: 'napcat_open_auth', qqFriendOpenIds: { openIds: ['AABBCCDD'] } };
  const result = await runImport(config);
  assert.deepEqual(result.calls, [['sync', ['AABBCCDD']], ['bootstrap']]);
  assert.equal(result.logs[0][2].count, 2);
  assert.equal(config.qqFriendOpenIds, null);
  assert.equal(config.friendOpenIdsError, '');
});

test('missing QQ OpenIDs retains existing farm-side bootstrap', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth' });
  assert.deepEqual(result.calls, [['bootstrap']]);
});

test('stale login aborts bootstrap after late OpenID result', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: ['AABBCCDD'] }, { staleAfterSync: true });
  assert.deepEqual(result.calls, [['sync', ['AABBCCDD']]]);
  assert.equal(result.logs.length, 0);
});

test('friend OpenID failure is logged locally without aborting login', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', friendOpenIdsError: 'fake failure' });
  assert.equal(result.logs[0][2].result, 'error');
});

test('other login types do not enter saved-profile import', async () => {
  const result = await runImport({ loginType: 'wx_qr', qqFriendOpenIds: ['AABBCCDD'] });
  assert.deepEqual(result.calls, []);
});
