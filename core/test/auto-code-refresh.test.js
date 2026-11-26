const test = require('node:test');
const assert = require('node:assert/strict');

const { createAutoCodeRefreshService } = require('../src/runtime/auto-code-refresh');
const adapter = require('../src/services/wx-login-adapter');

test('stopping during an in-flight Code request prevents persistence and restart', async t => {
  const previous = adapter.getFarmCode;
  let release;
  adapter.getFarmCode = () => new Promise(resolve => { release = resolve; });
  t.after(() => { adapter.getFarmCode = previous; });
  let writes = 0; let restarts = 0;
  const service = createAutoCodeRefreshService({
    store: { getAutoCodeRefresh: () => ({ enabled: true }) },
    getAccounts: () => ({ accounts: [{ id: '1', platform: 'wx', wxid: 'wx', loginBuffer: 'buffer' }] }),
    addOrUpdateAccount: () => { writes++; },
    resolveWorkerControls: () => ({ restartWorker: () => { restarts++; } }),
    log: () => {}, addAccountLog: () => {},
  });
  const pending = service.refreshAccountCode('1');
  service.stopAccount('1');
  release({ Success: true, Data: { code: 'new-code' } });
  assert.equal(await pending, false);
  assert.equal(writes, 0); assert.equal(restarts, 0);
  assert.equal(service.scheduleRelogin('1'), false);
});

function createService(account, logs) {
  return createAutoCodeRefreshService({
    store: {
      getAutoCodeRefresh: () => ({ enabled: false, intervalMinutes: 60 }),
    },
    getAccounts: () => ({ accounts: [account] }),
    addOrUpdateAccount: () => {},
    resolveWorkerControls: () => ({}),
    log: (...args) => logs.push(args),
    addAccountLog: () => {},
  });
}

test('QQ accounts do not emit a missing wxid warning during Code refresh scheduling', () => {
  const logs = [];
  const service = createService({ id: 'qq-1', name: 'QQ account', platform: 'qq' }, logs);

  service.scheduleAccount('qq-1');

  assert.deepEqual(logs, []);
});

test('WeChat accounts still report a missing wxid during Code refresh scheduling', () => {
  const logs = [];
  const service = createService({ id: 'wx-1', name: 'WeChat account', platform: 'wx' }, logs);

  service.scheduleAccount('wx-1');

  assert.equal(logs.length, 1);
  assert.equal(logs[0][1], '自动刷新 Code 未启动: 账号缺少 wxid');
});
