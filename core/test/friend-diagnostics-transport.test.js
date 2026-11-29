'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { registerAdminFriendRoutes } = require('../src/controllers/admin-friend-routes');
const diagnostics = { known: 238, attempted: 238, returned: 28, missing: 210, failedBatches: 0, partial: true, batches: [] };
function fixture(reply) {
  const routes = new Map(); const calls = [];
  registerAdminFriendRoutes({ app: { get: (url, ...handlers) => routes.set(url, handlers.at(-1)), post() {} },
    provider: { getFriends: async (...args) => { calls.push(args); return reply; } }, store: {},
    getAccountIdFromRequest: () => 'a', canAccessAccount: () => true,
    sendProviderError: (_res, error) => { throw error; } });
  return { routes, calls };
}
test('friend route preserves array contract and transports diagnostics independently', async () => {
  const friends = [{ gid: 1 }];
  const f = fixture({ friends, qqSyncDiagnostics: diagnostics }); let result;
  await f.routes.get('/api/friends')({ query: { forceSync: 'true' } }, { json: value => { result = value; } });
  assert.equal(result.ok, true); assert.equal(result.data, friends);
  assert.equal(result.qqSyncDiagnostics, diagnostics);
  assert.deepEqual(f.calls, [['a', true]]);
  const old = fixture(friends);
  await old.routes.get('/api/friends')({ query: {} }, { json: value => { result = value; } });
  assert.equal(result.data, friends); assert.equal(result.qqSyncDiagnostics, null);
});
test('failed worker reply cannot become an ok empty friend list', async () => {
  const f = fixture({ failed: true, error: 'failed', qqSyncDiagnostics: diagnostics }); let result;
  await f.routes.get('/api/friends')({ query: {} }, { json: value => { result = value; } });
  assert.equal(result.ok, false); assert.equal(result.error, 'failed');
  assert.equal(result.data, undefined); assert.equal(result.qqSyncDiagnostics, diagnostics);
});
test('worker getFriends wrapper survives JSON IPC with counts on success and failure', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
  const start = source.indexOf("            case 'getFriends': {");
  const end = source.indexOf("            case 'getDiamondBalance':", start);
  assert.ok(start > 0 && end > start);
  const code = `(async () => { let result; switch ('getFriends') { ${source.slice(start, end)} } return result; })()`;
  for (const fail of [false, true]) {
    let force;
    const result = await vm.runInNewContext(code, { args: [true],
      getFriendsList: async value => { force = value; if (fail) throw Error('private'); return [{ gid: 1 }]; },
      getLastQqSyncDiagnostics: () => diagnostics });
    const transported = JSON.parse(JSON.stringify(result));
    assert.equal(force, true); assert.deepEqual(transported.qqSyncDiagnostics, diagnostics);
    assert.equal(transported.failed === true, fail);
    assert.equal(JSON.stringify(transported).includes('private'), false);
    if (!fail) assert.deepEqual(transported.friends, [{ gid: 1 }]);
  }
});
