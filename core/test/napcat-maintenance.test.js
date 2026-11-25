const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createBusyReporter, fileTransport } = require('../src/services/napcat-maintenance');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-busy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transport = fileTransport(dir);
  let now = 1_000_000;
  const state = { active: false };
  const login = { hasActiveTasks: () => state.active };
  const clock = { now: () => now, advance: ms => { now += ms; } };
  const reporter = createBusyReporter({ login, transport, now: clock.now, heartbeatMs: 50 });
  return { dir, transport, state, clock, reporter };
}

test('busy reporter writes idle heartbeat with a timestamp', t => {
  const { transport, clock, reporter } = fixture(t);
  reporter.tick();
  const status = transport.readStatus();
  assert.equal(status.busy, false);
  assert.equal(status.at, clock.now());
});

test('busy reporter records an active scan as busy', t => {
  const { transport, state, clock, reporter } = fixture(t);
  state.active = true;
  reporter.tick();
  const status = transport.readStatus();
  assert.equal(status.busy, true);
  assert.equal(status.at, clock.now());
});

test('busy reporter throttles writes inside the heartbeat window', t => {
  const { dir, transport, state, clock, reporter } = fixture(t);
  reporter.tick();
  const first = transport.readStatus();
  state.active = true;
  clock.advance(10);
  reporter.tick();
  assert.deepEqual(transport.readStatus(), first, '两次心跳间隔不足时不应重写状态');

  clock.advance(100);
  reporter.tick();
  const second = transport.readStatus();
  assert.equal(second.busy, true);
  assert.equal(second.at, clock.now());
  // 状态文件在目录里，宿主机 cron 直接读这个路径
  assert.equal(fs.existsSync(path.join(dir, 'busy.json')), true);
});

test('busy reporter survives a hasActiveTasks throw and keeps reporting', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'napcat-busy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const transport = fileTransport(dir);
  let now = 1_000_000;
  const errors = [];
  const reporter = createBusyReporter({
    login: { hasActiveTasks: () => { throw new Error('boom'); } },
    transport,
    now: () => now,
    heartbeatMs: 50,
    onError: error => errors.push(error.message),
  });
  reporter.tick();
  const status = transport.readStatus();
  assert.equal(status.busy, false, '读取失败按空闲处理，交给 cron 重启');
  assert.deepEqual(errors, []);
  now += 100;
  reporter.tick();
  assert.equal(transport.readStatus().at, now);
});

test('busy reporter start/stop keeps a single timer', t => {
  const { reporter } = fixture(t);
  const timers = new Set();
  let cleared = 0;
  const single = createBusyReporter({
    login: { hasActiveTasks: () => false },
    transport: { writeStatus() {} },
    setInterval: (fn) => { const id = setInterval(fn, 1000); timers.add(id); return id; },
    clearInterval: (id) => { cleared += 1; timers.delete(id); clearInterval(id); },
    heartbeatMs: 1000,
  });
  single.start();
  single.start();
  assert.equal(timers.size, 1, '重复 start 不应创建第二个定时器');
  single.stop();
  assert.equal(cleared, 1);
  reporter.stop();
});