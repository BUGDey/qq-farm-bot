const test = require('node:test');
const assert = require('node:assert/strict');
const { registerSweetPotatoExchangeJobs } = require('../src/controllers/sweet-potato-exchange-jobs');

const ROUTE = '/api/activity/sweet-potato/exchange-jobs';
const input = (requestId = 'request_0001', extra = {}) => ({ requestId, goodsId: 2, count: 3, expectedUnitPrice: 60000, ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));
const receipt = (extra = {}) => ({ ok: true, changed: true, goodsId: 2, count: 3, cost: 180000,
  coinBalance: 42828, exchanged: 16, remaining: 12, ...extra });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(operate = async () => receipt()) {
  const routes = new Map(), calls = [];
  let time = 1000000, connected = true;
  registerSweetPotatoExchangeJobs({
    app: { get: (path, fn) => routes.set(`GET ${path}`, fn), post: (path, fn) => routes.set(`POST ${path}`, fn) },
    provider: { getStatus: () => ({ connection: { connected } }), operateSweetPotato: (...args) => { calls.push(args); return operate(...args); } },
    getAccountIdFromRequest: req => req.accountId,
    canAccessAccount: req => req.allowed !== false,
    sendProviderError: (res, error) => res.status(500).json({ ok: false, error: error.message }),
    now: () => time,
  });
  function request(method, { body, query = {}, accountId = 'account-a', allowed = true } = {}) {
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
    const result = routes.get(`${method} ${ROUTE}`)({ body, query, accountId, allowed }, res);
    assert.equal(result instanceof Promise, false, 'HTTP handlers must not await the game RPC');
    return res;
  }
  return { calls, request, advance: ms => { time += ms; }, offline: () => { connected = false; } };
}

test('submission responds immediately and submits exactly one original-service exchange', async () => {
  const gate = deferred();
  const h = harness(() => gate.promise);
  const response = h.request('POST', { body: input() });
  assert.equal(response.statusCode, 202);
  assert.deepEqual(response.body, { ok: true, job: { requestId: 'request_0001', status: 'pending' } });
  assert.equal(h.calls.length, 0);
  await tick();
  assert.deepEqual(h.calls, [['account-a', 'exchange', { goodsId: 2, count: 3, expectedUnitPrice: 60000 }]]);
  gate.resolve(receipt({ message: '已兑换', token: 'secret', accountId: 'private' }));
  await tick();
  const view = h.request('GET').body.job;
  assert.equal(view.status, 'completed');
  assert.equal(view.result.coinBalance, 42828);
  assert.equal(view.result.token, undefined);
  assert.equal(view.accountId, undefined);
  assert.equal(view.params, undefined);
  assert.equal(response.body.job.status, 'pending', 'response is a snapshot');
});

test('duplicate ids reuse pending/completed results; parameter changes and other pending ids conflict', async () => {
  const gate = deferred();
  const h = harness(() => gate.promise);
  h.request('POST', { body: input() });
  await tick();
  assert.equal(h.request('POST', { body: input() }).statusCode, 202);
  assert.equal(h.request('POST', { body: input('request_0001', { count: 4 }) }).statusCode, 409);
  const conflict = h.request('POST', { body: input('request_0002') });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.job.requestId, 'request_0001');
  assert.equal(h.calls.length, 1);
  gate.resolve(receipt());
  await tick();
  assert.equal(h.request('POST', { body: input() }).body.job.status, 'completed');
  await tick();
  assert.equal(h.calls.length, 1);
});

test('jobs and latest lookups are isolated by authorized account', async () => {
  const gate = deferred();
  const h = harness(() => gate.promise);
  h.request('POST', { body: input() });
  assert.equal(h.request('GET', { accountId: 'account-b' }).body.job, null);
  assert.equal(h.request('GET', { accountId: 'account-b', query: { requestId: 'request_0001' } }).body.job, null);
  assert.equal(h.request('POST', { body: input(), accountId: 'account-b' }).statusCode, 202);
  await tick();
  assert.equal(h.calls.length, 2);
  assert.equal(h.request('GET', { query: { requestId: 'request_0001' } }).body.job.status, 'pending');
  gate.resolve(receipt());
  await tick();
});

test('authorization applies to both routes and offline GET still reads receipts without RPC', async () => {
  const h = harness();
  for (const method of ['GET', 'POST']) {
    assert.equal(h.request(method, { accountId: '', body: input() }).statusCode, 400);
    assert.equal(h.request(method, { allowed: false, body: input() }).statusCode, 403);
  }
  assert.equal(h.calls.length, 0);
  h.request('POST', { body: input() });
  await tick();
  h.offline();
  assert.equal(h.request('GET').body.job.status, 'completed');
  assert.equal(h.request('POST', { body: input('request_0002') }).body.ok, false);
  assert.equal(h.calls.length, 1);
});

test('invalid ids, unsafe numbers and overflowing cost are rejected before provider calls', async () => {
  const h = harness();
  for (const body of [input('short'), input('request.0001'), input('x'.repeat(97)), input('request_0001', { goodsId: 0 }),
    input('request_0001', { count: '3' }), input('request_0001', { expectedUnitPrice: -1 }),
    input('request_0001', { count: Number.MAX_SAFE_INTEGER, expectedUnitPrice: 2 })]) {
    assert.equal(h.request('POST', { body }).statusCode, 400);
  }
  assert.equal(h.request('GET', { query: { requestId: ['request_0001'] } }).statusCode, 400);
  await tick();
  assert.equal(h.calls.length, 0);
});

test('sync throws and rejected RPCs become unknown and never trigger automatic resubmission', async () => {
  for (const operate of [() => { throw new Error('private credential'); }, async () => { throw new Error('RPC timeout'); }]) {
    const h = harness(operate);
    h.request('POST', { body: input() });
    await tick();
    const unknown = h.request('GET').body.job;
    assert.equal(unknown.status, 'unknown');
    assert.doesNotMatch(unknown.error, /private credential/);
    assert.equal(h.request('POST', { body: input() }).body.job.status, 'unknown');
    h.advance(299999);
    const conflict = h.request('POST', { body: input('request_0002') });
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.body.job.requestId, 'request_0001');
    await tick();
    assert.equal(h.calls.length, 1);
    h.advance(1);
    assert.equal(h.request('POST', { body: input('request_0002') }).statusCode, 202);
    await tick();
    assert.equal(h.calls.length, 2, 'a new explicit request after hold is the only resubmission');
  }
});

test('only explicit ok:true and changed:true completes; changed:false is never success', async () => {
  for (const result of [null, {}, { ok: true }, { ok: true, changed: false }, { ok: false, changed: false }, { ok: false, changed: true }]) {
    const h = harness(async () => result);
    h.request('POST', { body: input() });
    await tick();
    assert.equal(h.request('GET').body.job.status, 'unknown');
    assert.equal(h.request('GET').body.job.result, undefined);
    assert.equal(h.calls.length, 1);
  }
});

test('ok and changed flags cannot replace complete matching exchange receipt fields', async () => {
  const variants = [{ ok: true, changed: true }];
  for (const key of ['goodsId', 'count', 'cost', 'coinBalance', 'exchanged', 'remaining']) {
    const missing = receipt(); delete missing[key]; variants.push(missing);
  }
  for (const extra of [{ goodsId: 3 }, { count: 4 }, { cost: 179999 }, { coinBalance: -1 },
    { coinBalance: 1.5 }, { coinBalance: Number.MAX_SAFE_INTEGER + 1 }, { exchanged: 2 },
    { exchanged: 3.1 }, { remaining: -1 }, { remaining: '12' }]) variants.push(receipt(extra));
  for (const value of variants) {
    const h = harness(async () => value);
    h.request('POST', { body: input() });
    await tick();
    const job = h.request('GET').body.job;
    assert.equal(job.status, 'unknown', JSON.stringify(value));
    assert.equal(job.result, undefined);
    assert.equal(h.request('POST', { body: input('request_0002') }).statusCode, 409);
    assert.equal(h.calls.length, 1);
  }
  const h = harness(async () => receipt({ remaining: null, coinBalance: 0 }));
  h.request('POST', { body: input() });
  await tick();
  assert.equal(h.request('GET').body.job.status, 'completed');
});

test('pending jobs survive arbitrary clock advances and full capacity refuses new RPCs', async () => {
  const gate = deferred();
  const h = harness(() => gate.promise);
  for (let i = 0; i < 256; i++) assert.equal(h.request('POST', { accountId: `account-${i}`, body: input() }).statusCode, 202);
  await tick();
  assert.equal(h.calls.length, 256);
  h.advance(60 * 60 * 1000);
  assert.equal(h.request('GET', { accountId: 'account-0' }).body.job.status, 'pending');
  assert.equal(h.request('POST', { accountId: 'overflow', body: input() }).statusCode, 503);
  await tick();
  assert.equal(h.calls.length, 256);
  gate.resolve(receipt());
  await tick();
  assert.equal(h.request('POST', { accountId: 'overflow', body: input() }).statusCode, 503, 'fresh receipts retain their full window');
  h.advance(15 * 60 * 1000);
  assert.equal(h.request('GET', { accountId: 'account-0' }).body.job, null);
  assert.equal(h.request('POST', { accountId: 'overflow', body: input() }).statusCode, 202);
  await tick();
  assert.equal(h.calls.length, 257);
});
