const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeResult } = require('../src/services/qq-friend-import-result');

test('friend import public DTO whitelists counts and removes raw errors and IDs', () => {
  assert.equal(normalizeResult(null), null);
  assert.equal(normalizeResult({ status: 'invented' }), null);
  const result = normalizeResult({ status: 'failed', total: Infinity, converted: -1, imported: 2.8,
    failed: NaN, updatedAt: Infinity, error: 'secret-token AABBCCDD', openIds: ['secret'] });
  assert.deepEqual(result, { status: 'failed', total: 0, converted: 0, imported: 2, failed: 0,
    error: 'QQ 好友导入失败，请查看服务端日志', updatedAt: 0 });
});

test('no capture and independent farm bootstrap expose safe bounded statistics', () => {
  const result = normalizeResult({ status: 'not_requested', failed: 0,
    bootstrap: { status: 'partial', discovered: 33, added: 5.9, verified: -2,
      error: 'secret-token', updatedAt: Infinity, openIds: ['private'] } });
  assert.equal(result.status, 'not_requested'); assert.equal(result.failed, 0);
  assert.deepEqual(result.bootstrap, { status: 'partial', discovered: 33, added: 5, verified: 0,
    error: '农场好友 GID 补全失败，请查看服务端日志', updatedAt: 0 });
  assert.equal(JSON.stringify(result).includes('secret'), false);
});
