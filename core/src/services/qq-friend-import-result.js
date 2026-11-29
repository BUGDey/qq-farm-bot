'use strict';

// Persist/display counts only. Never pass worker errors, OpenIDs or packet bodies
// through the public account DTO. Capture and farm discovery are independent.
function normalizeResult(value) {
  if (!value || !['not_requested', 'pending', 'success', 'partial', 'failed'].includes(value.status)) return null;
  const count = (source, key) => Number.isFinite(Number(source[key])) ? Math.max(0, Math.min(1000000, Math.floor(Number(source[key])))) : 0;
  const updatedAt = source => Number.isFinite(Number(source.updatedAt)) ? Math.max(0, Math.min(Date.now(), Math.floor(Number(source.updatedAt)))) : 0;
  const result = {
    status: value.status,
    total: count(value, 'total'), converted: count(value, 'converted'), imported: count(value, 'imported'), failed: count(value, 'failed'),
    error: value.error ? (value.status === 'partial' ? '部分 QQ 好友导入失败' : 'QQ 好友导入失败，请查看服务端日志') : '',
    updatedAt: updatedAt(value),
  };
  for (const key of ['actualFriendCount', 'recommendedCount']) {
    if (value[key] != null && Number.isFinite(Number(value[key]))) result[key] = count(value, key);
  }
  const bootstrap = value.bootstrap;
  if (bootstrap && ['success', 'partial', 'failed'].includes(bootstrap.status)) {
    result.bootstrap = {
      status: bootstrap.status,
      discovered: count(bootstrap, 'discovered'), added: count(bootstrap, 'added'), verified: count(bootstrap, 'verified'),
      error: bootstrap.error ? '农场好友 GID 补全失败，请查看服务端日志' : '',
      updatedAt: updatedAt(bootstrap),
    };
  }
  return result;
}

module.exports = { normalizeResult };
