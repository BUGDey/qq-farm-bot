// Presentation settings only: never pass these values to proxy listeners or API requests.
function normalizeDisplayConfig(input = {}) {
  const displayHost = String(input.displayHost || '').trim();
  const displayPort = String(input.displayPort ?? '').trim();
  if (displayHost && (displayHost.length > 253 || /[\s/\\?#@]/.test(displayHost))) {
    throw new Error('展示地址请填写 IP 或域名，不包含协议、路径或空格');
  }
  if (displayPort && (!/^\d+$/.test(displayPort) || Number(displayPort) < 1 || Number(displayPort) > 65535)) {
    throw new Error('展示端口必须为 1–65535 的整数，或留空');
  }
  return { displayHost, displayPort, showAllAddresses: input.showAllAddresses !== false };
}
module.exports = { normalizeDisplayConfig };
