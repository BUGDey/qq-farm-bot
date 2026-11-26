const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function routes() {
  let imported;
  const handlers = {};
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers/admin-friend-pool-routes.js'), 'utf8'), {
    module: mod, exports: mod.exports,
    require: name => name.endsWith('/friend-pool') ? {
      upsertInviteItems: items => { imported = items; return { added: items.length, updated: 0 }; },
      getPoolOverview: () => ({ summary: {} }),
    } : { parseShareLink: text => Object.fromEntries(new URLSearchParams(text.replace(/^\?/, ''))) },
  });
  mod.exports.registerAdminFriendPoolRoutes({ app: {
    get: () => {}, post: (route, ...middleware) => { handlers[route] = middleware.at(-1); },
  } });
  return { handlers, getImported: () => imported };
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
