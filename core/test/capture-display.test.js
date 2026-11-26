const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDisplayConfig } = require('../src/capture/display-config');
const { serializeFlow } = require('../src/controllers/admin-capture-routes');
test('display overrides do not mutate capture connection information', () => {
  const flow = { id: 'fixture', friendGids: new Set(), certificateToken: 'fixture', publicInfo: { host: 'original', mitmPort: 18000, addresses: [{ address: '192.0.2.1', kind: 'lan' }] } };
  const before = JSON.stringify(flow.publicInfo);
  const result = serializeFlow(flow, { getCaptureConfig: () => normalizeDisplayConfig({ displayHost: 'proxy.example.com', displayPort: '28000' }) });
  assert.equal(result.publicInfo.host, 'proxy.example.com');
  assert.equal(result.publicInfo.mitmPort, 28000);
  assert.equal(result.publicInfo.addresses[0].port, 18000);
  assert.equal(JSON.stringify(flow.publicInfo), before);
  const hidden = serializeFlow(flow, { getCaptureConfig: () => ({ showAllAddresses: false }) });
  assert.deepEqual(hidden.publicInfo.addresses, []);
  assert.equal(hidden.publicInfo.host, 'original');
  assert.equal(hidden.publicInfo.mitmPort, 18000);
});
test('display settings keep defaults and reject invalid ports', () => {
  assert.deepEqual(normalizeDisplayConfig(), { displayHost: '', displayPort: '', showAllAddresses: true });
  for (const displayPort of ['0', '65536', '-1', '1.5', 'abc']) assert.throws(() => normalizeDisplayConfig({ displayPort }));
  assert.throws(() => normalizeDisplayConfig({ displayHost: 'https://example.com/path' }));
});
