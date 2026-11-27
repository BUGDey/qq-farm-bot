'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { createRpcDiagnostics, safeLabels, sanitizeTrace } = require('../src/runtime/rpc-diagnostics');
const { createRequestGate, getRequestGateFailure } = require('../src/utils/request-priority');
const { HostedNetwork } = require('../src/session/hosted-network');
const service = 'gamepb.plantpb.PlantService';
const meta = { service, method: 'Harvest', priority: 'foreground', connectionGeneration: 3, seq: 7, requestBytes: 12 };
const plain = value => JSON.parse(JSON.stringify(value));

function clockFixture(options = {}) {
  let now = 1000;
  const rpc = createRpcDiagnostics({ clock: () => now, ...options });
  return { rpc, advance: ms => { now += ms; }, set: value => { now = value; } };
}

test('RPC aggregates caller, gate, encode, WASM and response intervals with fixed histograms', () => {
  const f = clockFixture();
  const token = f.rpc.start(meta);
  f.advance(11); // Caller scene queue belongs in total, but is not guessed as a measured phase.
  f.rpc.startPhase(token, 'gateWait'); f.advance(17); f.rpc.endPhase(token, 'gateWait');
  f.rpc.startPhase(token, 'encode'); f.advance(2);
  f.rpc.startPhase(token, 'wasm'); f.advance(23); f.rpc.endPhase(token, 'wasm');
  f.advance(3); f.rpc.endPhase(token, 'encode');
  f.rpc.annotate(token, { encodedBytes: 33 });
  f.rpc.startPhase(token, 'response'); f.advance(41); f.rpc.endPhase(token, 'response');
  f.rpc.finish(token, { status: 'ok', responseBytes: 19 });
  const snapshot = f.rpc.snapshot();
  assert.equal(snapshot.lifetime.started, 1);
  assert.equal(snapshot.lifetime.ok, 1);
  for (const [phase, duration] of Object.entries({ total: 97, gateWait: 17, encode: 28, wasm: 23, response: 41 })) {
    assert.equal(snapshot.lifetime.latency[phase].count, 1);
    assert.equal(snapshot.lifetime.latency[phase].sumMs, duration);
    assert.equal(snapshot.lifetime.latency[phase].maxMs, duration);
  }
  assert.equal(snapshot.phases.sceneQueue, 'unsupported');
  assert.equal(snapshot.phases.ipc, 'unsupported');
  assert.equal(snapshot.histogram.upperBoundsInclusive.at(-1), null);
  assert.equal(snapshot.lifetime.latency.total.histogram.reduce((sum, count) => sum + count, 0), 1);
  assert.equal(snapshot.lifetime.requestBytes, 12);
  assert.equal(snapshot.lifetime.encodedBytes, 33);
  assert.equal(snapshot.lifetime.responseBytes, 19);
  assert.deepEqual(plain(snapshot.recent5m), plain(snapshot.lifetime));
  snapshot.methods[0].lifetime.latency.total.histogram[0] = 1234;
  assert.equal(f.rpc.snapshot().methods[0].lifetime.latency.total.histogram[0], 0);
});

test('RPC failures and timeouts remain separate by queue, encode, response and IPC phase', () => {
  const f = clockFixture({ slowMs: 0 });
  for (const phase of ['queue', 'encode', 'response', 'ipc']) {
    const token = f.rpc.start(meta);
    f.advance(10);
    f.rpc.finish(token, { status: 'timeout', phase, code: 1045002 });
  }
  const failed = f.rpc.start(meta);
  f.rpc.finish(failed, { status: 'error', phase: 'response', code: 'token-should-not-be-retained' });
  const snapshot = f.rpc.snapshot();
  assert.equal(snapshot.lifetime.timeouts, 4);
  assert.equal(snapshot.lifetime.failed, 1);
  for (const phase of ['queue', 'encode', 'response', 'ipc']) assert.equal(snapshot.lifetime.timeoutsByPhase[phase], 1);
  assert.equal(snapshot.lifetime.failuresByPhase.response, 2);
  assert.equal(snapshot.recent.at(-1).code, null);
  assert.equal(snapshot.recent[0].code, 1045002);
});

test('RPC cardinality, active records, slow/failure history and exported methods remain bounded', () => {
  const f = clockFixture({ maxMethods: 4, maxActive: 2, maxRecent: 3, maxReportedMethods: 2, slowMs: 0 });
  const tokens = [];
  for (const method of ['Harvest', 'WaterLand', 'Farming', 'WeedOut', 'Insecticide', 'RemovePlant']) {
    tokens.push(f.rpc.start({ ...meta, method }));
  }
  let snapshot = f.rpc.snapshot();
  assert.equal(snapshot.active.length, 2);
  assert.equal(snapshot.health.inFlight, 6);
  assert.equal(snapshot.health.oldestPartial, true);
  assert.equal(snapshot.overflow.active, 4);
  assert.equal(snapshot.methods.length, 2);
  assert.equal(snapshot.limits.methods, 4);
  assert.ok(snapshot.overflow.methods > 0);
  for (const token of tokens) { f.advance(10); f.rpc.finish(token, { status: 'error', phase: 'response' }); }
  f.rpc.finish(tokens[0], { status: 'error', phase: 'response' });
  snapshot = f.rpc.snapshot();
  assert.equal(snapshot.health.inFlight, 0);
  assert.equal(snapshot.lifetime.completed, 6);
  assert.equal(snapshot.recent.length, 3);
  assert.equal(snapshot.overflow.recent, 3);
  assert.equal(snapshot.overflow.lateCompletions, 1);
  const defaults = clockFixture({ maxMethods: 999, maxActive: 999, maxRecent: 999, maxReportedMethods: 999 }).rpc.snapshot();
  assert.deepEqual(defaults.limits, { methods: 128, reportedMethods: 32, active: 64, recent: 32, windowBuckets: 30 });
});

test('RPC fixed five-minute buckets expire, clocks cannot create negative durations, and observation is fail-open', () => {
  const f = clockFixture();
  const token = f.rpc.start(meta); f.advance(25); f.rpc.finish(token);
  f.advance(300000);
  assert.equal(f.rpc.snapshot().lifetime.ok, 1);
  assert.equal(f.rpc.snapshot().recent5m.ok, 0);
  const newer = f.rpc.start(meta); f.set(0); f.rpc.finish(newer);
  assert.equal(f.rpc.snapshot().lifetime.latency.total.sumMs, 25);
  const broken = createRpcDiagnostics({ clock: () => { throw new Error('secret clock'); } });
  assert.doesNotThrow(() => { broken.start(meta); broken.startPhase({}, 'response'); broken.finish({}); broken.snapshot(); });
  assert.deepEqual(broken.snapshot(), { schemaVersion: 1, scope: 'transport', available: false, reason: 'diagnostic_error' });
});

test('RPC and trace expose only fixed labels and finite numeric metadata, never arbitrary error context', () => {
  const f = clockFixture({ slowMs: 0 });
  const secret = 'token=https://example.invalid/?code=FAKE-LOGIN';
  for (const [s, m] of [[secret, secret], [service, secret], ['__proto__', 'constructor'], ['x'.repeat(10000), 'Harvest']]) {
    assert.deepEqual(safeLabels(s, m), { service: 'other', method: 'other' });
    const token = f.rpc.start({ service: s, method: m, priority: secret, seq: secret, connectionGeneration: Infinity,
      requestBytes: -1, body: secret, token: secret, headers: { Authorization: secret } });
    f.rpc.annotate(token, { phase: secret, encodedBytes: NaN, seq: secret });
    f.rpc.finish(token, { status: 'error', phase: secret, code: secret, message: secret });
  }
  const trace = sanitizeTrace('response', 'secret-seq', secret, secret, NaN,
    { matched: true, pending: Infinity, responseError: 2, message: secret, headers: secret }, Infinity);
  const output = JSON.stringify({ rpc: f.rpc.snapshot(), trace });
  assert.doesNotMatch(output, /FAKE-LOGIN|Authorization|https:|secret-seq|Infinity|NaN/);
  assert.equal(trace.service, 'other'); assert.equal(trace.method, 'other'); assert.equal(trace.seq, null);
  assert.equal(trace.code, 2);
  assert.equal(sanitizeTrace('dangerous-event', 1, service, 'Harvest', 0), null);
});

test('late completion of an old generation cannot remove a new request with the same local seq', () => {
  const f = clockFixture();
  const old = f.rpc.start(meta); f.rpc.finish(old, { status: 'cancelled', phase: 'encode' });
  const fresh = f.rpc.start({ ...meta, connectionGeneration: 4 });
  f.rpc.endPhase(old, 'wasm'); f.rpc.annotate(old, { seq: 7, encodedBytes: 999 }); f.rpc.finish(old);
  const snapshot = f.rpc.snapshot();
  assert.equal(snapshot.active.length, 1);
  assert.equal(snapshot.active[0].connectionGeneration, 4);
  assert.equal(snapshot.lifetime.completed, 1);
  assert.equal(snapshot.lifetime.encodedBytes, 0);
  f.rpc.finish(fresh);
});

test('request-gate snapshot describes classes and capacity with detached limits without scheduling changes', async () => {
  const filename = require.resolve('../src/utils/request-priority');
  const localRequire = createRequire(filename);
  let now = 0;
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, require: localRequire,
    setTimeout, clearTimeout, Date: class extends Date { static now() { return now; } } }, { filename });
  const gate = module.exports.createRequestGate({ maxActive: 1, maxQueued: 3, sendIntervalBaseMs: 0, sendIntervalJitterMs: 0 });
  const holder = await gate.acquire('foreground');
  const background = gate.acquire('background'), control = gate.acquire('critical');
  now = 1234;
  const snapshot = gate.snapshot();
  assert.equal(snapshot.maxActive, 1); assert.equal(snapshot.maxQueued, 3);
  assert.equal(snapshot.byClass.foreground.active, 1);
  assert.equal(snapshot.byClass.background.queued, 1);
  assert.equal(snapshot.byClass.control.queued, 1);
  assert.equal(snapshot.byClass.background.oldestWaitMs, 1234);
  snapshot.limits.background.active = 999;
  assert.equal(gate.snapshot().limits.background.active, 1);
  holder(); (await control)(); (await background)();
  assert.equal(gate.snapshot().active, 0);
});

test('request-gate queue full and queue timeout have private fixed diagnostic markers', async () => {
  const gate = createRequestGate({ maxActive: 1, maxQueued: 1, perClassLimits: false, sendIntervalBaseMs: 0, sendIntervalJitterMs: 0 });
  const hold = await gate.acquire('foreground');
  const queued = gate.acquire('background', { queueTimeoutMs: 10 });
  await assert.rejects(gate.acquire('foreground'), error => getRequestGateFailure(error) === 'queue_full');
  const keepAlive = setTimeout(() => {}, 1000);
  try { await assert.rejects(queued, error => getRequestGateFailure(error) === 'queue_timeout' && error.errorType === 'gateway_busy'); }
  finally { clearTimeout(keepAlive); hold(); }
});

test('hosted diagnostics measure IPC including remote work, explicitly leave transport phases unsupported and send no diagnostic RPC', async () => {
  let now = 0, resolveCall, calls = 0;
  const network = new HostedNetwork({}, new EventEmitter(), () => {}, () => {}, { clock: () => now });
  network.socket = { readyState: 1 };
  network.client = { call(op) { calls++; assert.equal(op, 'request'); return new Promise(resolve => { resolveCall = resolve; }); } };
  const pending = network.request(service, 'Harvest', Buffer.from('DO-NOT-REPORT'), { timeoutMs: 20 });
  now = 60;
  const active = network.getMemoryDiagnostics();
  assert.equal(active.rpc.scope, 'hosted_client');
  assert.equal(active.health.oldestPendingAgeMs, 60);
  assert.equal(active.rpc.phases.response, 'unsupported');
  assert.equal(active.rpc.phases.encode, 'unsupported');
  assert.equal(active.rpc.phases.gateWait, 'unsupported');
  assert.equal(active.rpc.phases.ipc, 'supported');
  assert.equal(active.gates.available, false);
  resolveCall({ body: Buffer.from('reply').toString('base64'), meta: { token: 'DO-NOT-REPORT' } });
  await pending;
  const snapshot = network.getMemoryDiagnostics().rpc;
  assert.equal(snapshot.lifetime.latency.ipc.sumMs, 60);
  assert.equal(snapshot.lifetime.latency.total.sumMs, 60);
  assert.equal(snapshot.lifetime.responseBytes, 5);
  assert.equal(calls, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /DO-NOT-REPORT|base64/);
});

test('hosted IPC timeout uses a fixed code without inspecting arbitrary error strings', async () => {
  let now = 0;
  const network = new HostedNetwork({}, new EventEmitter(), () => {}, () => {}, { clock: () => now });
  const error = Object.assign(new Error('FAKE-TOKEN-SECRET'), { code: 'IPC_TIMEOUT' });
  network.socket = { readyState: 1 };
  network.client = { async call() { now = 250; throw error; } };
  await assert.rejects(network.request(service, 'Harvest', Buffer.alloc(0), {}), value => value === error);
  const snapshot = network.getMemoryDiagnostics().rpc;
  assert.equal(snapshot.lifetime.timeoutsByPhase.ipc, 1);
  assert.equal(snapshot.lifetime.latency.ipc.sumMs, 250);
  assert.equal(snapshot.recent[0].code, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /FAKE-TOKEN-SECRET|IPC_TIMEOUT/);
});
