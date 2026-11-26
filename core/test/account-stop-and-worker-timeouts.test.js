const test = require('node:test');
const assert = require('node:assert/strict');

const { createDataProvider } = require('../src/runtime/data-provider');
const { registerAdminAccountRuntimeRoutes } = require('../src/controllers/admin-account-runtime-routes');
const {
  DEFAULT_API_TIMEOUT_MS,
  getApiTimeoutMs
} = require('../src/runtime/worker-api-timeouts');

function createProvider(overrides = {}) {
  const calls = [];
  const provider = createDataProvider({
    workers: overrides.workers || {},
    globalLogs: [],
    accountLogs: [],
    store: {},
    getAccounts: () => ({ accounts: [{ id: 'account-1', name: '一号' }] }),
    filterLogs: logs => logs,
    callWorkerApi: () => Promise.reject(new Error('not used')),
    buildDefaultStatus: () => ({}),
    normalizeStatusForPanel: status => status,
    nextConfigRevision: () => 1,
    broadcastConfigToWorkers: () => {},
    startWorker: () => {},
    stopWorker: () => {
      calls.push(['stopWorker']);
    },
    restartWorker: () => {},
    getResourceStatus: () => null,
    scheduleAutoCodeRefresh: () => {},
    stopAutoCodeRefresh: (id) => {
      calls.push(['stopAutoCodeRefresh', id]);
    },
    refreshAccountCode: async () => false,
    ...overrides,
  });
  return { provider, calls };
}

test('神秘商店的写入接口不再沿用 10 秒默认超时', () => {
  // 读只要 1 次 RPC，但会排在网关队列后面；购买是 2 次串行 RPC。
  assert.equal(getApiTimeoutMs('getMysteryShop', false), 30000);
  assert.equal(getApiTimeoutMs('buyMysteryShopGoods', false), 60000);
  assert.equal(getApiTimeoutMs('abandonMysteryShop', false), 45000);
  assert.ok(getApiTimeoutMs('getMysteryShop', false) > DEFAULT_API_TIMEOUT_MS);
});

test('未登记的方法仍走 10 秒默认值，显式超时优先', () => {
  assert.equal(getApiTimeoutMs('getBag', false), 30000);
  assert.equal(getApiTimeoutMs('unknownMethod', false), DEFAULT_API_TIMEOUT_MS);
  assert.equal(getApiTimeoutMs('unknownMethod', true, 5000), 5000);
  // 非法显式值不能把超时变成 0/NaN，否则调用会立刻判超时
  assert.equal(getApiTimeoutMs('unknownMethod', true, 'abc'), DEFAULT_API_TIMEOUT_MS);
  assert.equal(getApiTimeoutMs('getMysteryShop', true, 12000), 12000);
});

test('手动停止先取消自动刷新/自动重登排程，再停 Worker', () => {
  const { provider, calls } = createProvider();
  assert.equal(provider.stopAccount('account-1'), true);
  assert.deepEqual(calls, [['stopAutoCodeRefresh', 'account-1'], ['stopWorker']]);
});

test('手动停止把账号对象交给 stopWorker，托管模式才能关掉宿主会话', () => {
  const received = [];
  const { provider } = createProvider({
    stopWorker: (account) => {
      received.push(account);
    },
  });
  provider.stopAccount('account-1');
  assert.equal(received.length, 1);
  assert.equal(received[0].id, 'account-1');
});

test('stopAccountAsync 等 Worker 消失后才返回', async () => {
  const workers = { 'account-1': { process: {} } };
  const { provider } = createProvider({
    workers,
    stopWorker: () => {
      // 模拟托管模式：会话关闭要一点时间，进程随后退出
      return new Promise((resolve) => {
        setTimeout(() => {
          delete workers['account-1'];
          resolve();
        }, 30);
      });
    },
  });

  const started = Date.now();
  assert.equal(await provider.stopAccountAsync('account-1'), true);
  assert.equal(workers['account-1'], undefined);
  assert.ok(Date.now() - started >= 25, 'stopAccountAsync 不应在 Worker 退出前返回');
});

test('stopAccountAsync 在 Worker 一直不退出时拒绝假成功', async () => {
  const workers = { 'account-1': { process: {} } };
  const { provider } = createProvider({
    workers,
    stopWorker: () => Promise.resolve(),
  });
  await assert.rejects(provider.stopAccountAsync('account-1', { waitMs: 120 }), /停止超时/);
  assert.ok(workers['account-1'], 'Worker 未退出时不应假装已停止');
});

test('停止接口等停止完成后才回应，避免面板刷新又显示运行中', async () => {
  const handlers = {};
  let settled = false;
  const provider = {
    stopAccountAsync: () => new Promise((resolve) => {
      setTimeout(() => {
        settled = true;
        resolve(true);
      }, 25);
    }),
  };
  registerAdminAccountRuntimeRoutes({
    app: { post: (route, handler) => { handlers[route] = handler; } },
    provider,
    resolveAccountReference: ref => ref,
    canAccessAccount: () => true,
  });

  let respondedAfterSettle = false;
  const res = {
    json: () => { respondedAfterSettle = settled; },
    status: () => res,
  };
  await handlers['/api/accounts/:id/stop']({ params: { id: 'account-1' } }, res);
  assert.equal(settled, true);
  assert.equal(respondedAfterSettle, true);
});

test('provider 没有 stopAccountAsync 时路由回退到同步停止', async () => {
  const handlers = {};
  let stopped = '';
  registerAdminAccountRuntimeRoutes({
    app: { post: (route, handler) => { handlers[route] = handler; } },
    provider: { stopAccount: (id) => { stopped = id; return true; } },
    resolveAccountReference: ref => ref,
    canAccessAccount: () => true,
  });

  let ok = false;
  await handlers['/api/accounts/:id/stop'](
    { params: { id: 'account-9' } },
    { json: () => { ok = true; }, status: () => ({ json: () => {} }) }
  );
  assert.equal(stopped, 'account-9');
  assert.equal(ok, true);
});
