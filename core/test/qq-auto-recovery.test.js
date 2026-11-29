const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoCodeRefreshService, reloginDelayMs } = require('../src/runtime/auto-code-refresh');

function fixture(overrides = {}) {
  let account = { id: 'qq', platform: 'qq', loginType: 'napcat_open_auth',
    username: 'original-owner', uin: '123456', name: 'fake', code: 'old', openId: 'AABBCCDD' };
  const config = { enabled: true, intervalMinutes: 7 };
  let online = false;
  const tasks = new Map(); const writes = []; const restarts = []; const calls = [];
  const service = createAutoCodeRefreshService({
    store: { getAutoCodeRefresh: () => config },
    getAccounts: () => ({ accounts: account ? [account] : [] }),
    addOrUpdateAccount: value => { writes.push(value); account = value; },
    isAccountOnline: () => online,
    napcatLogin: { refreshSavedAccount: async value => {
      calls.push(value);
      return { code: 'new', uin: '123456', friendOpenIds: { openIds: ['CCDDEEFF'] } };
    } },
    createScheduler: () => ({
      clear: key => tasks.delete(key), clearAll: () => tasks.clear(),
      setTimeoutTask: (key, delay, run) => tasks.set(key, { delay, run }),
      setIntervalTask: (key, delay, run) => tasks.set(key, { delay, run, interval: true }),
    }),
    resolveWorkerControls: () => ({ restartWorker: (value, options) => restarts.push({ value, options }) }),
    log: () => {}, addAccountLog: () => {}, ...overrides,
  });
  return { service, tasks, writes, restarts, calls, config,
    setOnline: value => { online = value; }, setAccount: value => { account = value; },
    get account() { return account; },
  };
}

test('QQ uses configured delay and deduplicates repeated offline notifications', async () => {
  const f = fixture();
  assert.equal(f.service.scheduleRelogin('qq', 'ws_400'), true);
  const task = f.tasks.get('relogin_qq');
  assert.equal(task.delay, 7 * 60000);
  f.service.scheduleRelogin('qq', 'ws_reconnect_failed:fake');
  assert.equal(f.tasks.get('relogin_qq'), task);
  await task.run();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].username, 'original-owner');
  assert.equal(f.writes[0].code, 'new');
  assert.equal(Object.hasOwn(f.writes[0], 'friendOpenIds'), false);
  assert.deepEqual(f.writes[0].qqFriendOpenIds.openIds, ['CCDDEEFF']);
  assert.deepEqual(f.restarts[0].value.qqFriendOpenIds.openIds, ['CCDDEEFF']);
});

test('online QQ never schedules or generates a one-time authorization', async () => {
  const f = fixture(); f.setOnline(true);
  f.service.scheduleAccount('qq');
  assert.equal(f.tasks.size, 0);
  assert.equal(f.service.scheduleRelogin('qq', 'ws_400'), false);
  assert.equal(await f.service.refreshAccountCode('qq'), false);
  assert.equal(f.calls.length, 0);
});

test('online recovery cancels timeout and rejects an in-flight late result', async () => {
  let release;
  const f = fixture({ napcatLogin: { refreshSavedAccount: () => new Promise(resolve => { release = resolve; }) } });
  f.service.scheduleRelogin('qq', 'ws_400');
  const pending = f.tasks.get('relogin_qq').run();
  f.setOnline(true); f.service.cancelRelogin('qq');
  release({ code: 'late', uin: '123456' });
  assert.equal(await pending, false);
  assert.equal(f.tasks.size, 0); assert.equal(f.writes.length, 0); assert.equal(f.restarts.length, 0);
});

test('manual stop invalidates late QQ restart callbacks and remains stopped after online cancellation', async () => {
  const f = fixture();
  await f.service.refreshAccountCode('qq', 'ws_400');
  const canStart = f.restarts[0].options.canStart;
  assert.equal(canStart(), true);
  f.service.stopAccount('qq'); f.service.cancelRelogin('qq');
  assert.equal(canStart(), false);
  assert.equal(f.service.scheduleRelogin('qq', 'ws_400'), false);
});

test('replacement coming online during restart is successful and clears recovery failures', async () => {
  const successes = []; let f; let attempts = 0;
  f = fixture({
    napcatLogin: { refreshSavedAccount: async () => {
      if (++attempts !== 3) throw new Error('fake failure before or after success');
      return { code: 'replacement', uin: '123456' };
    } },
    addAccountLog: action => successes.push(action),
    resolveWorkerControls: () => ({ restartWorker: async (_account, { canStart }) => {
      assert.equal(canStart(), true);
      f.setOnline(true);
      // Same callback as the worker-manager online event through runtime-engine.
      f.service.cancelRelogin('qq', { online: true });
    } }),
  });
  assert.equal(await f.service.refreshAccountCode('qq', 'ws_400'), false);
  assert.equal(await f.service.refreshAccountCode('qq', 'ws_400'), false);
  assert.equal(await f.service.refreshAccountCode('qq', 'ws_400'), true);
  assert.equal(successes.filter(x => x === 'auto_code_refresh').length, 1);
  f.setOnline(false);
  assert.equal(await f.service.refreshAccountCode('qq', 'ws_400'), false);
  // A successful third attempt reset the two earlier failures; the fourth
  // failure must still leave recovery available instead of hitting the fuse.
  assert.equal(f.service.scheduleRelogin('qq', 'offline'), true);
});

test('an online event during authorization invalidates result even if it drops again', async () => {
  let release;
  const f = fixture({ napcatLogin: { refreshSavedAccount: () => new Promise(resolve => { release = resolve; }) } });
  const pending = f.service.refreshAccountCode('qq', 'ws_400');
  f.service.cancelRelogin('qq', { online: true });
  release({ code: 'stale', uin: '123456' });
  assert.equal(await pending, false);
  assert.equal(f.writes.length, 0);
});

test('QQ settings changes preserve manual stop until explicit resume', () => {
  const f = fixture();
  f.service.stopAccount('qq');
  f.config.intervalMinutes = 9;
  f.service.scheduleAccount('qq');
  assert.equal(f.tasks.size, 0);
  assert.equal(f.service.scheduleRelogin('qq', 'offline'), false);
  f.service.scheduleAccount('qq', { resumeStopped: true });
  assert.equal(f.tasks.get('relogin_qq').delay, 9 * 60000);
});

test('disabled configuration rejects a late authorization without persistence', async () => {
  let release;
  const f = fixture({ napcatLogin: { refreshSavedAccount: () => new Promise(resolve => { release = resolve; }) } });
  const pending = f.service.refreshAccountCode('qq', 'ws_400');
  f.config.enabled = false;
  release({ code: 'late', uin: '123456' });
  assert.equal(await pending, false); assert.equal(f.writes.length, 0);
});

for (const result of [{ code: 'wrong', uin: '654321' },
  { code: 'wrong', uin: '123456', openID: 'EEEEFFFF' }, { code: '', uin: '123456' }]) {
  test(`QQ rejects mismatched or empty authorization ${JSON.stringify(result)}`, async () => {
    const f = fixture({ napcatLogin: { refreshSavedAccount: async () => result } });
    assert.equal(await f.service.refreshAccountCode('qq', 'ws_400'), false);
    assert.equal(f.writes.length, 0); assert.equal(f.restarts.length, 0);
  });
}

test('changed owner or deleted account invalidates in-flight QQ result', async () => {
  for (const deleted of [false, true]) {
    let release;
    const f = fixture({ napcatLogin: { refreshSavedAccount: () => new Promise(resolve => { release = resolve; }) } });
    const pending = f.service.refreshAccountCode('qq', 'ws_400');
    f.setAccount(deleted ? null : { ...f.account, username: 'other-owner' });
    release({ code: 'late', uin: '123456' });
    assert.equal(await pending, false); assert.equal(f.writes.length, 0);
  }
});

test('QQ failures retry on configured delay then stop at the existing failure fuse', async () => {
  let calls = 0;
  const f = fixture({ napcatLogin: { refreshSavedAccount: async () => { calls++; throw new Error('fake offline'); } } });
  for (let i = 0; i < 3; i++) {
    f.service.scheduleRelogin('qq', 'ws_400');
    const task = f.tasks.get('relogin_qq'); f.tasks.delete('relogin_qq');
    await task.run();
  }
  assert.equal(calls, 3);
  assert.equal(f.service.scheduleRelogin('qq', 'ws_400'), false);
  assert.equal(f.tasks.size, 0);
});

test('QQ in-flight recovery is shared by duplicate callers', async () => {
  let release; let calls = 0;
  const f = fixture({ napcatLogin: { refreshSavedAccount: () => { calls++; return new Promise(resolve => { release = resolve; }); } } });
  const a = f.service.refreshAccountCode('qq', 'ws_400');
  const b = f.service.refreshAccountCode('qq', 'ws_400');
  assert.equal(a, b); release({ code: 'new', uin: '123456' });
  assert.equal(await a, true); assert.equal(calls, 1);
});

test('WeChat preserves the 10/30/90/300 second ladder and configured fallback', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(n => reloginDelayMs(n, 7)), [10000, 30000, 90000, 300000, 420000]);
  const f = fixture(); f.setAccount({ id: 'qq', platform: 'wx', loginBuffer: 'fake', wxid: 'fake' });
  f.service.scheduleRelogin('qq', 'ws_400');
  assert.equal(f.tasks.get('relogin_qq').delay, 10000);
});
