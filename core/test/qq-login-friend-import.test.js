const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Evaluate just the login import block with fake game RPCs, not the worker entry.
const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const start = source.indexOf("        if (loginType === 'napcat_open_auth' && config.qqFriendImportCompleted !== true) {");
const end = source.indexOf('        // NapCat only supplies Code/UIN.', start);
assert.ok(start > 0 && end > start);
const block = source.slice(start, end);

async function runImport(config, { staleAfterSync = false, syncResult, syncError,
  bootstrapResult = { discoveredCount: 33, addedCount: 33, verifiedCount: 33, errors: [] }, bootstrapError } = {}) {
  const calls = []; const logs = []; const messages = []; let current = true;
  await vm.runInNewContext(`(async () => { ${block} })()`, {
    config, loginType: config.loginType, isCurrentLogin: () => current,
    bootstrapQqFriendGids: async () => {
      calls.push(['bootstrap']);
      if (bootstrapError) throw new Error(bootstrapError);
      return bootstrapResult;
    },
    log: (...args) => logs.push(args), sendToMaster: msg => messages.push(JSON.parse(JSON.stringify(msg))),
    require: id => {
      if (id === '../services/qq-friend-import-result') return require('../src/services/qq-friend-import-result');
      assert.equal(id, '../services/friend-api');
      return { syncFriendsFromOpenIds: async ids => {
        calls.push(['sync', Array.from(ids)]);
        if (staleAfterSync) current = false;
        if (syncError) throw new Error(syncError);
        return syncResult || { returned: 2, matched: [{ gid: 1 }, { gid: 2 }], errors: [] };
      } };
    },
  });
  return { calls, logs, messages };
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
  assert.equal(result.messages[0].result.status, 'not_requested');
  assert.equal(result.messages[0].result.failed, 0);
  assert.equal(result.messages[0].result.error, '');
  assert.deepEqual(result.messages[0].result.bootstrap, { status: 'success', discovered: 33,
    added: 33, verified: 33, error: '', updatedAt: result.messages[0].result.bootstrap.updatedAt });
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

test('same worker reconnect does not overwrite completed statistics after consuming capture', async () => {
  const config = { loginType: 'napcat_open_auth', qqFriendOpenIds: ['A'] };
  const first = await runImport(config);
  assert.equal(first.messages[0].result.status, 'success');
  const second = await runImport(config);
  assert.deepEqual(second.calls, []);
  assert.deepEqual(second.messages, []);
});
test('other login types do not enter saved-profile import', async () => {
  const result = await runImport({ loginType: 'wx_qr', qqFriendOpenIds: ['AABBCCDD'] });
  assert.deepEqual(result.calls, []);
});


test('partial batches stay partial and conversion counts are real game results', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: { openIds: ['A', 'B', 'C'], qqFriendCount: 4, failedCount: 1 } },
    { syncResult: { returned: 1, remembered: true, failed: 2, errors: ['raw-secret'] } });
  const stats = result.messages[0].result;
  assert.equal(stats.status, 'partial'); assert.equal(stats.total, 4);
  assert.equal(stats.converted, 1); assert.equal(stats.imported, 1); assert.equal(stats.failed, 3);
  assert.equal(JSON.stringify(stats).includes('raw-secret'), false);
});
test('failed extraction still bootstraps and never reports successful import', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', friendOpenIdsError: 'secret' });
  assert.deepEqual(result.calls, [['bootstrap']]);
  assert.equal(result.messages[0].result.status, 'failed');
  assert.equal(result.messages[0].result.error.includes('secret'), false);
});
test('failed storage does not count converted GIDs as imported', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: ['A'] },
    { syncResult: { returned: 2, remembered: false, errors: ['write failed'] } });
  assert.equal(result.messages[0].result.converted, 2);
  assert.equal(result.messages[0].result.imported, 0);
  assert.equal(result.messages[0].result.status, 'failed');
});
test('rejected GID conversion still bootstraps and records failure', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: ['A'] }, { syncError: 'secret RPC response' });
  assert.deepEqual(result.calls, [['sync', ['A']], ['bootstrap']]);
  assert.equal(result.messages[0].result.status, 'failed');
  assert.equal(JSON.stringify(result.messages).includes('secret RPC'), false);
});
for (const status of ['success', 'partial', 'failed']) {
  test(`new offline worker preserves persisted ${status} capture after payload consumption`, async () => {
    const previous = { status, total: 8, converted: 5, imported: status === 'failed' ? 0 : 5,
      failed: status === 'success' ? 0 : 3, error: status === 'success' ? '' : 'previous failure', updatedAt: 1234 };
    const config = { loginType: 'napcat_open_auth', qqFriendOpenIds: null, qqFriendImportResult: previous };
    const result = await runImport(config);
    const stats = result.messages[0].result;
    assert.deepEqual(result.calls, [['bootstrap']]);
    assert.deepEqual({ ...stats, bootstrap: undefined },
      { ...require('../src/services/qq-friend-import-result').normalizeResult(previous), bootstrap: undefined });
    assert.equal(stats.bootstrap.discovered, 33);
    assert.equal(stats.bootstrap.added, 33);
    assert.equal(stats.bootstrap.status, 'success');
  });
}

test('real extraction error overrides historical capture but bootstrap 33 stays independent', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', friendOpenIdsError: 'private extraction failure',
    qqFriendImportResult: { status: 'success', imported: 9 } });
  const stats = result.messages[0].result;
  assert.equal(stats.status, 'failed'); assert.equal(stats.failed, 1); assert.equal(stats.imported, 0);
  assert.equal(stats.bootstrap.discovered, 33); assert.equal(stats.bootstrap.added, 33);
  assert.equal(stats.bootstrap.status, 'success');
  assert.equal(JSON.stringify(stats).includes('private'), false);
});

test('farm bootstrap failure does not invalidate successful OpenID import', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: ['A'] }, { bootstrapError: 'private RPC' });
  const stats = result.messages[0].result;
  assert.equal(stats.status, 'success'); assert.equal(stats.failed, 0); assert.equal(stats.error, '');
  assert.equal(stats.bootstrap.status, 'failed');
  assert.equal(JSON.stringify(stats).includes('private RPC'), false);
});

test('farm bootstrap partial statistics retain capture outcome', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth' },
    { bootstrapResult: { discoveredCount: 33, addedCount: 5, verifiedCount: 12, errors: ['private details'] } });
  const stats = result.messages[0].result;
  assert.equal(stats.status, 'not_requested'); assert.equal(stats.failed, 0);
  assert.equal(stats.bootstrap.status, 'partial'); assert.equal(stats.bootstrap.discovered, 33);
  assert.equal(stats.bootstrap.added, 5); assert.equal(stats.bootstrap.verified, 12);
  assert.equal(JSON.stringify(stats).includes('private details'), false);
});

test('late old login result never emits persistent statistics', async () => {
  const result = await runImport({ loginType: 'napcat_open_auth', qqFriendOpenIds: ['A'] }, { staleAfterSync: true });
  assert.deepEqual(result.messages, []);
});
