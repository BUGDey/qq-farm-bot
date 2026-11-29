'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const bashAvailable = spawnSync('bash', ['--version']).status === 0;
function fixture(t, command, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-gateway-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.copyFileSync(path.join(root, 'tools/docker-gateway.sh'), path.join(dir, 'tools/docker-gateway.sh'));
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'bin/docker'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  *'ps -aq session-host') [ "$HAS_HOST" != 1 ] || echo fixture-host ;;
  *'ps -q session-host') [ "$HAS_HOST" != 1 ] || echo fixture-host ;;
  *'ps -q qq-farm-bot') [ "$HAS_HOST" != 1 ] || echo fixture-backend ;;
  'inspect --format '*) echo sha256:previous ;;
  *'up -d --no-deps --force-recreate --wait session-host')
    if [ "$FAIL_HEALTH" = 1 ] && [ ! -f "$CALL_LOG.failed" ]; then touch "$CALL_LOG.failed"; exit 1; fi ;;
  *'up -d --no-deps --wait qq-farm-bot')
    if [ "$FAIL_HEALTH" = 1 ] && [ ! -f "$CALL_LOG.failed" ]; then touch "$CALL_LOG.failed"; exit 1; fi ;;
  *'scripts/reset-admin-password.js'*) exit 0 ;;
  *'src/session/check-host.js'*) exit "$CHECK_EXIT" ;;
esac
exit 0
`, { mode: 0o755 });
  if (options.napcat) fs.writeFileSync(path.join(dir, '.env'), 'NAPCAT_LOGIN_ENABLED=true\n');
  if (options.marker) fs.writeFileSync(path.join(dir, 'data/.docker-gateway-mode'), '');
  const result = spawnSync('bash', ['tools/docker-gateway.sh', command, ...(options.confirm ? ['--confirm-reconnect'] : [])], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`,
      CALL_LOG: log, HAS_HOST: options.host ? '1' : '0', CHECK_EXIT: options.reject ? '1' : '0', FAIL_HEALTH: options.failHealth ? '1' : '0' },
  });
  return { ...result, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] };
}
test('Docker gateway first start pins host and checks candidate before starting backend', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'start');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.calls.includes('tag qq-farm-bot:latest qq-farm-session-host:gateway'));
  const check = result.calls.findIndex(s => s.includes('src/session/check-host.js'));
  const backend = result.calls.findIndex(s => s.endsWith('up -d --no-deps --wait qq-farm-bot'));
  assert.ok(check >= 0 && backend > check);
  assert.ok(result.calls.some(s => s.endsWith('up -d --no-recreate --wait session-host')));
});
test('Enabled NapCat is built and started on initial gateway installation and online update', { skip: !bashAvailable }, t => {
  for (const command of ['start', 'update']) {
    const result = fixture(t, command, { napcat: true, host: command === 'update' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.calls.some(s => s.endsWith('--profile napcat build napcat')));
    assert.ok(result.calls.some(s => s.endsWith('--profile napcat up -d --no-deps napcat')));
    if (command === 'update') assert.ok(!result.calls.some(s => s.includes('up -d --no-recreate') || s.includes(' stop ') || s.includes(' down')));
  }
});

test('Docker online update never recreates or retags host', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'update', { marker: true, host: true });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.calls.some(s => s.endsWith('up -d --no-deps --wait qq-farm-bot')));
  assert.ok(!result.calls.some(s => (s.startsWith('tag ') && s.includes('qq-farm-session-host:gateway')) || s.includes('up -d --no-recreate') || s.includes(' down')));
});
test('Incompatible candidate leaves running backend unchanged', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'update', { marker: true, host: true, reject: true });
  assert.equal(result.status, 1);
  assert.ok(!result.calls.some(s => s.includes(' up ') || s.includes(' restart ') || s.includes(' stop ')));
});
test('Unhealthy replacement restores previous backend without stopping host', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'update', { marker: true, host: true, failHealth: true });
  assert.equal(result.status, 1);
  assert.ok(result.calls.includes('tag sha256:previous qq-farm-bot:gateway-previous'));
  assert.ok(result.calls.includes('tag qq-farm-bot:gateway-previous qq-farm-bot:latest'));
  assert.equal(result.calls.filter(s => s.endsWith('up -d --no-deps --wait qq-farm-bot')).length, 2);
  assert.ok(!result.calls.some(s => s.includes(' stop ') || s.endsWith('up -d --no-recreate --wait session-host')));
});
test('Failed initial migration prints backend logs and keeps host alive', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'start', { failHealth: true });
  assert.equal(result.status, 1);
  assert.ok(result.calls.some(s => s.endsWith('logs --no-color --tail=80 qq-farm-bot')));
  assert.ok(!result.calls.some(s => s.includes(' stop ') || s.includes(' down')));
});
test('Host upgrade requires explicit reconnection acknowledgement before mutation', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'upgrade-host', { marker: true, host: true });
  assert.equal(result.status, 2);
  assert.ok(!result.calls.some(s => / build | stop | up |^tag /.test(s)));
});
test('Host upgrade builds before stopping backend and recreates both PID namespace participants', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'upgrade-host', { marker: true, host: true, confirm: true });
  assert.equal(result.status, 0, result.stderr);
  const build = result.calls.findIndex(s => s.endsWith('build qq-farm-bot'));
  const stop = result.calls.findIndex(s => s.endsWith('stop qq-farm-bot'));
  const host = result.calls.findIndex(s => s.endsWith('up -d --no-deps --force-recreate --wait session-host'));
  const check = result.calls.findIndex(s => s.includes('src/session/check-host.js'));
  const backend = result.calls.findIndex(s => s.endsWith('up -d --no-deps --force-recreate --wait qq-farm-bot'));
  assert.ok(build >= 0 && stop > build && host > stop && check > host && backend > check);
  assert.ok(result.calls.includes('tag sha256:previous qq-farm-session-host:gateway-previous'));
});
test('Host upgrade health failure restores host and backend images', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'upgrade-host', { marker: true, host: true, confirm: true, failHealth: true });
  assert.equal(result.status, 1);
  assert.ok(result.calls.includes('tag qq-farm-session-host:gateway-previous qq-farm-session-host:gateway'));
  assert.ok(result.calls.includes('tag qq-farm-bot:gateway-previous qq-farm-bot:latest'));
  assert.equal(result.calls.filter(s => s.endsWith('up -d --no-deps --force-recreate --wait session-host')).length, 2);
  assert.ok(result.calls.some(s => s.endsWith('up -d --no-deps --force-recreate --wait qq-farm-bot')));
});
test('Update without gateway deployment refuses rather than switching installation', { skip: !bashAvailable }, t => {
  const result = fixture(t, 'update');
  assert.equal(result.status, 1);
  assert.ok(!result.calls.some(s => s.includes(' build ') || s.includes(' up ')));
});
