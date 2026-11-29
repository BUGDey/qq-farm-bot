const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function harness(t, loginType = 'napcat_open_auth', accountOverrides = {}) {
  const timers = new Map(); const events = []; const workers = {}; const processes = [];
  const account = { id: 'fake', platform: 'qq', loginType, username: 'owner', uin: '123456',
    qqFriendOpenIds: { openIds: ['AABBCCDD'] }, ...accountOverrides };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/runtime/worker-manager.js'), 'utf8'), {
    module, process: { env: {}, platform: 'test' },
    require(id) {
      if (id.endsWith('/scheduler')) return { createScheduler: () => ({
        clear: key => timers.delete(key), dispose() {}, setIntervalTask() {},
        setTimeoutTask: (key, delay, run) => timers.set(key, { delay, run }),
      }) };
      if (id === './resource-policy') return { resourcePolicy: {}, createResourceMonitor: () => ({ dispose() {} }) };
      if (id.endsWith('/ipc')) return { accountSessionKey: a => a.id };
      if (id.endsWith('/feature-flag')) return { PLUGIN_SYSTEM_ENABLED: false };
      if (id.endsWith('/kick-guard')) return { shouldStopAutoRelogin: () => false };
      if (id.endsWith('/qq-friend-import-result')) return require('../src/services/qq-friend-import-result');
      if (id.endsWith('/store')) return {};
      if (id.endsWith('/worker-api-error')) return { workerApiError: () => new Error('fake'), restoreWorkerError: () => new Error('fake') };
      if (id === './worker-api-timeouts') return { DEFAULT_API_TIMEOUT_MS: 10000, getApiTimeoutMs: () => 10000 };
      throw new Error(`Unexpected dependency: ${id}`);
    },
  });
  const manager = module.exports.createWorkerManager({
    fork() {
      const proc = new EventEmitter(); proc.sent = []; proc.send = msg => proc.sent.push(msg);
      proc.kill = () => events.push('kill'); processes.push(proc); return proc;
    },
    runtimeMode: 'fork', processRef: { env: {} }, workers, globalLogs: [],
    getAccounts: () => ({ accounts: [account] }), addOrUpdateAccount() {}, deleteAccount() {},
    normalizeStatusForPanel: x => x, buildConfigSnapshotForAccount: () => ({}),
    getOfflineAutoDeleteMs: () => Infinity, triggerOfflineReminder() {}, log() {}, addAccountLog() {},
    scheduleAutoRelogin: (id, reason) => events.push(['schedule', id, reason]),
    cancelAutoRelogin: id => events.push(['cancel', id]),
    refreshAccountCode: () => events.push('immediate-refresh'),
  });
  manager.startWorker(account); t.after(() => manager.dispose());
  return { manager, workers, processes, account, events, timers,
    send: msg => processes[0].emit('message', msg) };
}

test('saved QQ code 400 stops fake worker and requests delayed recovery only', t => {
  const h = harness(t);
  h.send({ type: 'ws_error', code: 400 });
  assert.equal(h.workers.fake.stopping, true);
  assert.deepEqual(h.events, [['schedule', 'fake', 'ws_400']]);
  assert.equal(h.processes[0].sent.some(x => x.type === 'stop'), true);
});

test('manual QQ code 400 retains rescan behavior', t => {
  const h = harness(t, 'manual'); h.send({ type: 'ws_error', code: 400 });
  assert.equal(h.workers.fake.stopping, true); assert.deepEqual(h.events, []);
});

test('online QQ state and status cancel pending automatic recovery', t => {
  const h = harness(t);
  h.send({ type: 'connection_state', connected: true });
  h.send({ type: 'status_sync', data: { connection: { connected: true } } });
  assert.deepEqual(h.events, [['cancel', 'fake'], ['cancel', 'fake']]);
});

test('terminal QQ host close requests delayed recovery', t => {
  const h = harness(t); h.send({ type: 'connection_state', connected: false, terminal: true, reason: 'fake' });
  assert.deepEqual(h.events, [['schedule', 'fake', 'session_closed:fake']]);
});

test('QQ friend OpenIDs are forwarded as runtime start configuration', t => {
  const h = harness(t);
  assert.deepEqual(h.processes[0].sent.find(x => x.type === 'start').config.qqFriendOpenIds, h.account.qqFriendOpenIds);
});

test('new worker receives persisted capture and independent bootstrap after consumption', t => {
  const saved = { status: 'failed', total: 4, failed: 1, error: 'private error', updatedAt: 1234,
    bootstrap: { status: 'success', discovered: 33, added: 33, verified: 33, updatedAt: 1234 } };
  const h = harness(t, 'napcat_open_auth', { qqFriendOpenIds: null, qqFriendImportResult: saved });
  const config = h.processes[0].sent.find(x => x.type === 'start').config;
  assert.equal(config.qqFriendOpenIds, null);
  assert.deepEqual(config.qqFriendImportResult, require('../src/services/qq-friend-import-result').normalizeResult(saved));
  assert.equal(JSON.stringify(config).includes('private error'), false);
});

test('transient QQ drop schedules recovery and online cancels it', t => {
  const h = harness(t);
  h.send({ type: 'connection_state', connected: false });
  h.send({ type: 'status_sync', data: { connection: { connected: false } } });
  h.send({ type: 'connection_state', connected: true });
  assert.deepEqual(h.events, [['schedule', 'fake', 'offline:connection'],
    ['schedule', 'fake', 'offline:status'], ['cancel', 'fake']]);
});

test('unexpected QQ worker exit schedules recovery after old worker is retired', t => {
  const h = harness(t);
  h.processes[0].emit('exit', 1);
  assert.equal(h.workers.fake, undefined);
  assert.deepEqual(h.events, [['schedule', 'fake', 'offline:worker_exit']]);
});

test('stopped QQ worker exit does not schedule recovery', t => {
  const h = harness(t); h.manager.stopWorker('fake'); h.processes[0].emit('exit', 0);
  assert.deepEqual(h.events, []);
});

test('cancelled restart fallback cannot kill a replacement fake worker', t => {
  const h = harness(t); let allowed = true;
  h.manager.restartWorker(h.account, { canStart: () => allowed });
  allowed = false;
  h.timers.get('restart_fallback_fake').run();
  assert.equal(h.events.includes('kill'), false);
  assert.equal(h.processes.length, 1);
});
