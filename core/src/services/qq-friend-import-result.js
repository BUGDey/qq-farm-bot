'use strict';

// Persist/display counts only. Never pass worker errors, OpenIDs or packet bodies
// through the public account DTO.
function normalizeResult(value) {
  if (!value || !['pending', 'success', 'partial', 'failed'].includes(value.status)) return null;
  const count = key => Number.isFinite(Number(value[key])) ? Math.max(0, Math.min(1000000, Math.floor(Number(value[key])))) : 0;
  return {
    status: value.status,
    total: count('total'), converted: count('converted'), imported: count('imported'), failed: count('failed'),
    error: value.error ? (value.status === 'partial' ? '部分 QQ 好友导入失败' : 'QQ 好友导入失败，请查看服务端日志') : '',
    updatedAt: Number.isFinite(Number(value.updatedAt)) ? Math.max(0, Math.min(Date.now(), Math.floor(Number(value.updatedAt)))) : 0,
  };
}

module.exports = { normalizeResult };
