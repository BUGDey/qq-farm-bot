const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function routes() {
  let imported;
  const removed = [];
  const handlers = {};
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers/admin-friend-pool-routes.js'), 'utf8'), {
    module: mod, exports: mod.exports,
    require: name => name.endsWith('/friend-pool') ? {
      upsertInviteItems: items => { imported = items; return { added: items.length, updated: 0 }; },
      getPoolOverview: () => ({ summary: {} }),
      removeEntry: uid => { removed.push(uid); return uid !== 'missing'; },
    } : { parseShareLink: text => Object.fromEntries(new URLSearchParams(text.replace(/^\?/, ''))) },
  });
  mod.exports.registerAdminFriendPoolRoutes({ app: {
    get: () => {}, post: (route, ...middleware) => { handlers[route] = middleware.at(-1); },
  } });
  return { handlers, getImported: () => imported, removed };
}
for (const format of ['items', 'json', 'text']) test(`import accepts 1200 entries: ${format}`, () => {
  const ctx = routes();
  const items = Array.from({ length: 1200 }, (_, i) => ({ uid: String(i + 1), openid: `open-${i}` }));
  const body = format === 'items' ? { items } : { text: format === 'json' ? JSON.stringify({ data: items }) : items.map(x => `uid=${x.uid}&openid=${x.openid}`).join('\r\n') };
  let response; let code = 200;
  const res = { status: value => { code = value; return res; }, json: value => { response = value; } };
  ctx.handlers['/api/admin/friend-pool/import']({ body }, res);
  assert.equal(code, 200); assert.equal(response.data.total, 1200); assert.equal(ctx.getImported().length, 1200);
});

function invoke(ctx, route, body) {
  let status = 200; let payload;
  const res = { status(value) { status = value; return res; }, json(value) { payload = value; } };
  ctx.handlers[route]({ body }, res);
  return { status, payload };
}

test('batch removal accepts 1200 entries and reports only actual removals', () => {
  const ctx = routes();
  const uids = Array.from({ length: 1200 }, (_, i) => String(i + 1));
  uids.push('missing');
  const result = invoke(ctx, '/api/admin/friend-pool/remove-batch', { uids });
  assert.equal(result.status, 200);
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.data.removed, 1200);
  assert.deepEqual(ctx.removed, uids);
});

test('batch removal validates empty and over-limit requests before deleting', () => {
  const ctx = routes();
  for (const body of [{}, { uids: [] }, { uids: Array(10001).fill('1') }]) {
    const result = invoke(ctx, '/api/admin/friend-pool/remove-batch', body);
    assert.equal(result.status, 400);
    assert.equal(result.payload.ok, false);
  }
  assert.equal(ctx.removed.length, 0);
});

test('single removal remains available and returns 404 for missing entries', () => {
  const ctx = routes();
  const result = invoke(ctx, '/api/admin/friend-pool/remove', { uid: ' 123 ' });
  assert.equal(result.status, 200);
  assert.equal(result.payload.data.removed, 1);
  assert.deepEqual(ctx.removed, ['123']);
  assert.equal(invoke(ctx, '/api/admin/friend-pool/remove', { uid: 'missing' }).status, 404);
});
