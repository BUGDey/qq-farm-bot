'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
test('Docker excludes live runtime paths without excluding runtime source', () => {
  const patterns = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
    .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  assert.ok(!patterns.includes('**/runtime'));
  assert.ok(!patterns.includes('**/releases'));
  for (const dir of ['/runtime', '/core/runtime', '/releases', '/core/releases']) {
    assert.ok(patterns.includes(dir), dir);
  }
  for (const file of ['core/src/runtime/runtime-engine.js', 'core/src/session/host.js', 'core/src/session/check-host.js', 'packages/session-contract/index.js']) {
    assert.ok(fs.existsSync(path.join(root, file)), file);
    const ancestors = file.split('/').slice(0, -1);
    const prefixes = ancestors.map((_, i) => ancestors.slice(0, i + 1).join('/'));
    assert.ok(!patterns.some(p => prefixes.includes(p.replace(/^\//, ''))), file);
  }
  const dockerfile = fs.readFileSync(path.join(root, 'core/Dockerfile'), 'utf8');
  assert.ok(dockerfile.includes("require.resolve(p)"));
  assert.ok(dockerfile.includes("'./src/runtime/runtime-engine'"));
});
