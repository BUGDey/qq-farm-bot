'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-login-flags-'));
process.env.FARM_DATA_DIR = dataDir;
const storePath = require.resolve('../src/models/store');
let store = require(storePath);
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
test('login feature flags default false, persist and return independent normalized snapshots', () => {
  assert.deepEqual(store.getLoginFeatureFlags(), { harLogin: false });
  assert.equal(store.setLoginFeatureFlags({ harLogin: 'true' }), null);
  assert.deepEqual(store.setLoginFeatureFlags({ harLogin: true, ignored: 'private' }), { harLogin: true });
  const copy = store.getLoginFeatureFlags(); copy.harLogin = false;
  assert.equal(store.getLoginFeatureFlags().harLogin, true);
  delete require.cache[storePath]; store = require(storePath);
  assert.deepEqual(store.getLoginFeatureFlags(), { harLogin: true });
  store.setLoginFeatureFlags({ harLogin: false });
  delete require.cache[storePath]; store = require(storePath);
  assert.deepEqual(store.getLoginFeatureFlags(), { harLogin: false });
});
test('failed feature flag persistence throws and rolls back the in-memory value', () => {
  const file = path.join(dataDir, 'store.json');
  const backup = path.join(dataDir, 'store.backup.json');
  fs.renameSync(file, backup);
  fs.mkdirSync(file);
  try {
    assert.throws(() => store.setLoginFeatureFlags({ harLogin: true }));
    assert.deepEqual(store.getLoginFeatureFlags(), { harLogin: false });
  } finally {
    fs.rmdirSync(file);
    fs.renameSync(backup, file);
  }
  delete require.cache[storePath]; store = require(storePath);
  assert.deepEqual(store.getLoginFeatureFlags(), { harLogin: false });
});
