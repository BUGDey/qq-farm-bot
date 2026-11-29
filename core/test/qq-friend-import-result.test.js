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
