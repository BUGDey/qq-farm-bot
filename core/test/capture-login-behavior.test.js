const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAdminCaptureRoutes, setEmbeddedCapture, scheduleCapturedAccountStart } = require('../src/controllers/admin-capture-routes');

for (const [isUpdate, wasRunning, expected] of [[false, false, 'start'], [true, false, 'start'], [true, true, 'restart']]) {
  test(`capture startup update=${isUpdate} running=${wasRunning} invokes ${expected} and awaits it`, async () => {
    let callback;
    const flow = { result: {} };
    const calls = [];
    scheduleCapturedAccountStart({
      provider: { startAccount: async () => { calls.push('start'); return true; }, restartAccount: async () => { calls.push('restart'); return true; } },
      logger: { warn() {} }, flow, account: { id: 'fixture' }, isUpdate, wasRunning,
      schedule: fn => { callback = fn; },
    });
    assert.equal(flow.result.startStatus, 'scheduled');
    await callback();
    assert.deepEqual(calls, [expected]);
    assert.equal(flow.result.startStatus, 'started');
  });
}

for (const result of ['reject', false]) {
  test(`capture startup reports asynchronous ${result} without unhandled rejection`, async () => {
    let callback;
    const flow = { result: {} };
    scheduleCapturedAccountStart({
      provider: { startAccount: async () => { if (result === 'reject') throw new Error('fixture start failure'); return false; } },
      logger: { warn() {} }, flow, account: { id: 'fixture' },
      schedule: fn => { callback = fn; },
    });
    await callback();
    assert.equal(flow.result.startStatus, 'failed');
    assert.ok(flow.result.startError);
  });
}

test('completed capture saves fresh credentials, survives close, remains queryable and starts stopped account once', async () => {
  const routes = new Map();
  let account = { id: 'fixture', name: 'Fixture', createdAt: 123, platform: 'wx', loginBuffer: 'stale-fixture', refreshtoken: 'stale', accesstoken: 'stale' };
  let starts = 0;
  const logger = { info() {}, warn() {} };
  const config = { enabled: true, apiBase: 'http://fixture.invalid', autoImportQqGids: false };
  const store = {
    getCaptureConfig: () => config,
    getAccounts: () => ({ accounts: [account] }),
    addOrUpdateAccount: payload => { account = { ...account, ...payload }; return { accounts: [account] }; },
  };
  setEmbeddedCapture({ handleApiRequest: async (method, path) => ({ status: 200, body: { ok: true, data: { channels: { wx: { codes: [{ code: 'fresh-fixture-code' }] } } } } }) });
  registerAdminCaptureRoutes({
    app: Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, ...handlers) => routes.set(`${method} ${path}`, handlers.at(-1))])),
    store, logger, provider: { isAccountRunning: () => false, startAccount: async () => { starts++; return true; } },
    userStore: {}, canAccessAccount: () => true, resolveAccountReference: ref => ref,
  });
  async function invoke(key, body = {}, flowId = '') {
    let response;
    const req = { currentUser: { username: 'fixture-owner', role: 'super_admin' }, body, params: { flowId }, headers: {} };
    const res = { status() { return this; }, json(value) { response = structuredClone(value); return this; } };
    await routes.get(key)(req, res);
    return response;
  }
  try {
    const created = await invoke('post /api/capture/sessions', { accountId: 'fixture', platform: 'wx' });
    const id = created.data.id;
    const completed = await invoke('post /api/capture/sessions/:flowId/complete', {}, id);
    assert.equal(completed.data.saved, true);
    assert.equal(completed.data.startStatus, 'waiting_proxy');
    assert.equal(account.code, 'fresh-fixture-code');
    assert.equal(account.loginBuffer, '');
    assert.equal(account.refreshtoken, '');
    await invoke('delete /api/capture/sessions/:flowId', {}, id);
    await invoke('post /api/capture/sessions/:flowId/complete', {}, id);
    await new Promise(resolve => setTimeout(resolve, 1700));
    const status = await invoke('get /api/capture/sessions/:flowId', {}, id);
    assert.equal(status.data.result.startStatus, 'started');
    assert.equal(starts, 1);
  } finally { setEmbeddedCapture(null); }
});
