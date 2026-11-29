const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-worker-quota-'));
process.env.FARM_DATA_DIR = dir;
process.env.FARM_ADMIN_USERNAME = 'fakeadmin';
process.env.FARM_ADMIN_PASSWORD = 'FakeAdmin@12345';
const userStore = require('../src/models/user-store');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let userSequence = 0;
function user(limit = 1) {
  const username = `quotaowner${++userSequence}`;
  assert.equal(userStore.createUserByAdmin({ username, password: 'FakeUser@12345', accountLimit: limit, isPermanent: true }).ok, true);
  return username;
}
function expireGrant(owner) {
  const card = userStore.createCard({ type: 'quota', value: 2, durationUnit: 'week' }).cards[0];
  const now = Date.now; Date.now = () => now() - 8 * 86400000;
  try { assert.equal(userStore.redeemCard(owner, card.code).ok, true); }
  finally { Date.now = now; }
}
function harness(t, { managed = false, lookup = () => Promise.resolve([]), failFork = false } = {}) {
  const workers = {}, accounts = [], processes = [], timers = new Map();
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/runtime/worker-manager.js'), 'utf8'), {
    module, process: { env: managed ? { FARM_SESSION_SOCKET: 'fake' } : {}, platform: 'test' },
    require(id) {
      if (id.endsWith('/scheduler')) return { createScheduler: () => ({ clear: key => timers.delete(key), dispose() {}, setIntervalTask() {}, setTimeoutTask: (key, delay, run) => timers.set(key, { run }) }) };
      if (id === './resource-policy') return { resourcePolicy: {}, createResourceMonitor: () => ({ dispose() {} }) };
      if (id.endsWith('/ipc')) return { listHostedSessions: lookup, findAccountSession: () => null, accountSessionKey: a => a.id, stopHostedAccount: async () => {} };
      if (id.endsWith('/kick-guard')) return { shouldStopAutoRelogin: () => false };
      if (id.endsWith('/store')) return {};
      if (id.endsWith('/feature-flag')) return { PLUGIN_SYSTEM_ENABLED: false };
      if (id.endsWith('/worker-api-error')) return { workerApiError: () => new Error('fake'), restoreWorkerError: x => x };
      if (id === './worker-api-timeouts') return { DEFAULT_API_TIMEOUT_MS: 10000, getApiTimeoutMs: () => 10000 };
      throw new Error(`Unexpected dependency: ${id}`);
    },
  });
  const manager = module.exports.createWorkerManager({
    fork() { if (failFork) throw new Error('fake fork failure'); const p = new EventEmitter(); p.sent = []; p.send = m => p.sent.push(m); p.kill = () => {}; processes.push(p); return p; },
    runtimeMode: 'fork', processRef: { env: {} }, workers, userStore, globalLogs: [],
    getAccounts: () => ({ accounts }), addOrUpdateAccount() {}, deleteAccount() {},
    normalizeStatusForPanel: x => x, buildConfigSnapshotForAccount: () => ({}), getOfflineAutoDeleteMs: () => Infinity,
    triggerOfflineReminder() {}, log() {}, addAccountLog() {},
  });
  t.after(() => manager.dispose());
  return { manager, workers, accounts, processes, timers, account(owner) { const a = { id: `a${accounts.length}`, name: 'fake', platform: 'wx', owner, username: 'untrusted' }; accounts.push(a); return a; } };
}

test('expired quota uses effective permanent capacity; preserves existing workers and isolates owners', t => {
  const h = harness(t), owner = user(2); expireGrant(owner);
  const a = h.account(owner), b = h.account(owner), c = h.account(owner), d = h.account(user());
  assert.equal(h.manager.startWorker(a), true); assert.equal(h.manager.startWorker(b), true);
  assert.throws(() => h.manager.startWorker(c), /额度已到期/);
  assert.equal(h.manager.startWorker(d), true);
  assert.throws(() => h.manager.restartWorker(c), /额度已到期/);
  assert.equal(h.processes.length, 3); assert.equal(h.workers[a.id].stopping, false);
});

test('real user-store updates are read on every attempt and forged owner input is ignored', t => {
  const h = harness(t), owner = user(); const a = h.account(owner), b = h.account(owner);
  h.manager.startWorker(a);
  assert.throws(() => h.manager.startWorker({ ...b, owner: 'fakeadmin' }), /额度上限/);
  const card = userStore.createCard({ type: 'quota', value: 1, durationUnit: 'permanent' }).cards[0];
  userStore.redeemCard(owner, card.code);
  assert.equal(h.manager.startWorker(b), true);
  expireGrant(owner);
  const extra = h.account(owner); h.workers[extra.id] = { owner, process: {}, stopping: false };
  assert.throws(() => h.manager.restartWorker(a), /额度已到期/);
  assert.equal(h.workers[a.id].stopping, false);
});

test('host lookup reservations block parallel starts and duplicate account starts', async t => {
  let resolve; const wait = new Promise(r => { resolve = r; });
  const h = harness(t, { managed: true, lookup: () => wait }), owner = user();
  const a = h.account(owner), b = h.account(owner);
  const first = h.manager.startAccountWorker(a);
  await assert.rejects(h.manager.startAccountWorker(b), /额度上限/);
  assert.equal(await h.manager.startAccountWorker(a), false);
  resolve([]); assert.equal(await first, true); assert.equal(h.processes.length, 1);
});

test('expiry during async host lookup rechecks quota and releases rejected reservation', async t => {
  let resolve; const wait = new Promise(r => { resolve = r; });
  const h = harness(t, { managed: true, lookup: () => wait }), owner = user();
  const a = h.account(owner), b = h.account(owner);
  h.workers[a.id] = { owner, process: {}, stopping: false };
  const card = userStore.createCard({ type: 'quota', value: 1, durationUnit: 'week' }).cards[0];
  userStore.redeemCard(owner, card.code);
  const pending = h.manager.startWorker(b);
  const now = Date.now; Date.now = () => now() + 8 * 86400000;
  try { resolve([]); await assert.rejects(pending, /额度已到期/); }
  finally { Date.now = now; }
  delete h.workers[a.id];
  assert.equal(await h.manager.startWorker(b), true);
});

test('failed spawn and cancelled host start release reservations', async t => {
  const h = harness(t, { failFork: true }), owner = user();
  assert.equal(h.manager.startWorker(h.account(owner)), false);
  assert.equal(h.manager.startWorker(h.account(owner)), false);
  let resolve; const wait = new Promise(r => { resolve = r; }); let allowed = true;
  const m = harness(t, { managed: true, lookup: () => wait });
  const a = m.account(owner), b = m.account(owner);
  const pending = m.manager.startAccountWorker(a, { canStart: () => allowed }); allowed = false; resolve([]); await pending;
  assert.equal(await m.manager.startAccountWorker(b), true);
});

test('restart keeps reservation until replacement and rejects duplicate restart', t => {
  const h = harness(t), owner = user(), a = h.account(owner), b = h.account(owner);
  h.manager.startWorker(a); h.manager.restartWorker(a);
  assert.equal(h.manager.restartWorker(a), false);
  assert.throws(() => h.manager.startWorker(b), /额度上限/);
  h.processes[0].emit('exit', 0);
  assert.equal(h.processes.length, 2);
});
