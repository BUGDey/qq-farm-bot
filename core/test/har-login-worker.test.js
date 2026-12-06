'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const start = source.indexOf("        if (loginType === 'har' && !harFriendsHydrated)");
const end = source.indexOf('        // NapCat only supplies Code/UIN.', start);
assert.ok(start > 0 && end > start);
function worker(loginType = 'har', read = async () => {}) {
  const calls = [], context = { loginType, read, calls, current: true };
  vm.runInNewContext(`let harFriendsHydrated = false;
    const isCurrentLogin = () => current;
    const log = (...args) => calls.push(args);
    const getFriendsList = async force => { calls.push(force); await read(); };
    async function ready() { ${source.slice(start, end)} calls.push('continued'); }
    globalThis.ready = ready;`, context);
  return { context, calls, ready: () => context.ready() };
}
test('HAR hydrates once per started worker and not once per reconnect', async () => {
  const first = worker(); await first.ready(); await first.ready();
  assert.deepEqual(first.calls, [true, 'continued', 'continued']);
  const next = worker(); await next.ready();
  assert.deepEqual(next.calls, [true, 'continued']);
});
test('manual and NapCat workers do not consume a HAR hydration', async () => {
  for (const type of ['manual', 'napcat_open_auth', 'qq_napcat', 'capture']) {
    const f = worker(type); await f.ready(); assert.deepEqual(f.calls, ['continued']);
  }
});
test('failed hydration records only a fixed message and permits login without retrying on reconnect', async () => {
  const f = worker('har', async () => { throw new Error('secret HAR content'); });
  await f.ready(); await f.ready();
  assert.equal(f.calls.filter(x => x === true).length, 1);
  assert.equal(f.calls.filter(x => x === 'continued').length, 2);
  assert.equal(JSON.stringify(f.calls).includes('secret'), false);
});
test('login cancellation during hydration stops stale initialization, including read errors', async () => {
  for (const fails of [false, true]) {
    let f;
    f = worker('har', async () => { f.context.current = false; if (fails) throw new Error('cancelled'); });
    await f.ready();
    assert.deepEqual(f.calls, [true]);
  }
});
