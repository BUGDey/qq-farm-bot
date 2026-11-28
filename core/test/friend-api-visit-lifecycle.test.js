const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

// VM-load both modules with fake IPC/protobuf/timers: no worker, account, network or disk writes.
function harness() {
  const timers = new Set();
  const sessionModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/friend-visit-session.js'), 'utf8'), {
    module: sessionModule,
    setTimeout(callback) { const timer = { callback, unref() {} }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
  });
  const session = sessionModule.exports;
  const behavior = { phase: null };
  const fail = phase => { if (behavior.phase === phase) throw new Error(phase); };
  const events = new EventEmitter();
  events.on('friendLandsObserved', () => fail('emit'));
  const requestType = phase => ({ create: x => x, encode() { fail(phase); return { finish: () => Buffer.alloc(0) }; } });
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/friend-api.js'), 'utf8'), {
    module, Buffer, process: { env: {} },
    require(id) {
      if (id === 'protobufjs/minimal') return {};
      if (id === 'node:worker_threads') return { parentPort: null };
      if (id === '../config/config') return { CONFIG: {} };
      if (id === '../models/store') return { updateFriendDogInfoCache() { fail('update'); } };
      if (id === '../utils/network') return {
        networkEvents: events, getUserState: () => ({}),
        async sendMsgAsync(service, method) { fail(method === 'Enter' ? 'send' : 'leave-send'); return { body: Buffer.alloc(0) }; },
      };
      if (id === '../utils/proto') return { types: {
        VisitEnterRequest: requestType('encode'), VisitLeaveRequest: requestType('leave-encode'),
        VisitEnterReply: { decode() { fail('decode'); return {}; } },
      } };
      if (id === '../utils/utils') return { toNum: Number, toLong: Number };
      if (id === './interact' || id === './career') return {};
      if (id === './friend-visit-session') return session;
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return { api: module.exports, session, behavior, timers,
    expireLease() { for (const timer of [...timers]) timer.callback(); } };
}

test('failed Enter for distinct GIDs leaves no empty token-map keys', async () => {
  const h = harness();
  h.behavior.phase = 'send';
  for (let gid = 1; gid <= 256; gid++) await assert.rejects(h.api.enterFriendFarm(gid), /send/);
  assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 0);
  assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 0);
  assert.equal(h.timers.size, 0);
});

for (const phase of ['encode', 'send', 'decode', 'update', 'emit']) {
  test(`Enter ${phase} exception releases lease and permits next visit`, async () => {
    const h = harness();
    h.behavior.phase = phase;
    await assert.rejects(h.api.enterFriendFarm(11), new RegExp(phase));
    assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 0);
    assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 0);
    assert.equal(h.timers.size, 0);
    h.behavior.phase = null;
    await h.api.enterFriendFarm(22);
    assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 22);
    await h.api.leaveFriendFarm(22);
    assert.equal(h.timers.size, 0);
  });
}

test('successful Enter holds lease until Leave and blocks next visitor', async () => {
  const h = harness();
  await h.api.enterFriendFarm(11);
  let entered = false;
  const next = h.api.enterFriendFarm(22).then(() => { entered = true; });
  await Promise.resolve();
  assert.equal(entered, false);
  assert.equal(h.session.getFriendVisitSessionSnapshot().queued, 1);
  await h.api.leaveFriendFarm(11);
  await next;
  assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 22);
  await h.api.leaveFriendFarm(22);
  assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 0);
  assert.equal(h.timers.size, 0);
});

test('failed same-GID Enter removes only its own token after prior lease expiry', async () => {
  const h = harness();
  await h.api.enterFriendFarm(11);
  h.expireLease();
  h.behavior.phase = 'decode';
  await assert.rejects(h.api.enterFriendFarm(11), /decode/);
  assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 1);
  assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 0);
  h.behavior.phase = null;
  await h.api.enterFriendFarm(11);
  // First Leave consumes the earlier expired lease, not the active later lease.
  await h.api.leaveFriendFarm(11);
  assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 11);
  await h.api.leaveFriendFarm(11);
  assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 0);
  assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 0);
});

for (const phase of ['leave-encode', 'leave-send']) {
  test(`Leave ${phase} exception still releases the entered lease`, async () => {
    const h = harness();
    await h.api.enterFriendFarm(11);
    h.behavior.phase = phase;
    await h.api.leaveFriendFarm(11);
    assert.equal(h.session.getFriendVisitSessionSnapshot().activeGid, 0);
    assert.equal(h.api.getFriendApiDiagnostics().visitTokens, 0);
    assert.equal(h.timers.size, 0);
  });
}
