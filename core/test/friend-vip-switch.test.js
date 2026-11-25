'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** 在独立进程里按给定环境变量加载门禁，返回是否放行（next 被调用） */
function probeGate(envValue, user) {
  const script = `
    const { requireFriendVip } = require(${JSON.stringify(path.join(ROOT, 'src/controllers/admin-friend-routes.js'))});
    let passed = false;
    const res = { status() { return this; }, json() { return this; } };
    requireFriendVip({ currentUser: ${JSON.stringify(user)} }, res, () => { passed = true; });
    process.stdout.write(passed ? 'PASS' : 'BLOCK');
  `;
  const env = { ...process.env };
  delete env.FRIEND_VIP_ENABLED;
  if (envValue !== undefined) env.FRIEND_VIP_ENABLED = envValue;
  const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('VIP 禁用（默认）时普通用户也被放行', () => {
  assert.equal(probeGate(undefined, { username: 'normal', role: 'user', vip: false }), 'PASS');
});

test('VIP 禁用时显式 FRIEND_VIP_ENABLED=false 同样放行', () => {
  assert.equal(probeGate('false', { username: 'normal', role: 'user', vip: false }), 'PASS');
});

test('VIP 恢复（FRIEND_VIP_ENABLED=true）时普通用户被拦截', () => {
  assert.equal(probeGate('true', { username: 'normal', role: 'user', vip: false }), 'BLOCK');
});

test('VIP 恢复时 VIP 用户与管理员被放行', () => {
  assert.equal(probeGate('true', { username: 'vip', role: 'user', vip: true }), 'PASS');
  assert.equal(probeGate('true', { username: 'boss', role: 'super_admin', vip: false }), 'PASS');
});

test('friendVipEnabled 标志与环境变量一致', () => {
  function readFlag(envValue) {
    const script = `
      const { FRIEND_VIP_ENABLED } = require(${JSON.stringify(path.join(ROOT, 'src/config/friend-vip.js'))});
      process.stdout.write(String(FRIEND_VIP_ENABLED));
    `;
    const env = { ...process.env };
    delete env.FRIEND_VIP_ENABLED;
    if (envValue !== undefined) env.FRIEND_VIP_ENABLED = envValue;
    const result = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  assert.equal(readFlag(undefined), 'false');
  assert.equal(readFlag('false'), 'false');
  assert.equal(readFlag('true'), 'true');
});
