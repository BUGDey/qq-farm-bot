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

test('source counts preserve explicit zero but remain unknown for old records', () => {
  const old = normalizeResult({ status: 'success' });
  assert.equal(Object.hasOwn(old, 'actualFriendCount'), false);
  assert.equal(Object.hasOwn(old, 'recommendedCount'), false);
  const current = normalizeResult({ status: 'success', actualFriendCount: 8.9, recommendedCount: 0 });
  assert.equal(current.actualFriendCount, 8);
  assert.equal(current.recommendedCount, 0);
  const invalid = normalizeResult({ status: 'success', actualFriendCount: null, recommendedCount: Infinity });
  assert.equal(Object.hasOwn(invalid, 'actualFriendCount'), false);
  assert.equal(Object.hasOwn(invalid, 'recommendedCount'), false);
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
