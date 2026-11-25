'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const controller = import(pathToFileURL(path.resolve(__dirname, '../../tools/service-control.mjs')).href);

test('rollback checks candidate protocol against online host', async () => {
    const { compareReleaseVersions } = await controller;
    assert.equal(compareReleaseVersions({ qq: '1', ipc: 2 }, { qq: '1', ipc: 1 }, 1).compatible, false);
    assert.equal(compareReleaseVersions({ qq: '1', ipc: 1 }, { qq: '1', ipc: 2 }, 1).compatible, true);
});
test('source root protocol is readable before staging', async () => {
    const { readReleaseIpcVersion, assertBackendIpc } = await controller;
    const root = path.resolve(__dirname, '../..');
    const version = readReleaseIpcVersion(root);
    assert.ok(Number.isInteger(version));
    assert.doesNotThrow(() => assertBackendIpc(root, { ipcVersion: version }));
    assert.throws(() => assertBackendIpc(root, { ipcVersion: version + 1 }), /不兼容/);
});
test('selective fingerprints include contract, dependencies and gateway network inputs', async t => {
    const { targetFingerprints } = await controller;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-fingerprints-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const write = (file, value) => { const full = path.join(root, file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, value); };
    write('core/src/utils/network.js', 'one'); write('web/src/app.js', 'one'); write('packages/session-contract/constants.js', 'one'); write('pnpm-lock.yaml', 'one');
    const before = await targetFingerprints(root);
    write('core/runtime/session-host.lock', 'live data'); write('core/data/account.json', 'private data');
    assert.deepEqual(await targetFingerprints(root), before);
    write('core/src/utils/network.js', 'two');
    const network = await targetFingerprints(root);
    assert.notEqual(network.host, before.host); assert.equal(network.web, before.web);
    write('packages/session-contract/constants.js', 'two');
    const contract = await targetFingerprints(root);
    assert.notEqual(contract.backend, network.backend); assert.notEqual(contract.host, network.host);
    write('pnpm-lock.yaml', 'two');
    const deps = await targetFingerprints(root);
    for (const key of ['web', 'backend', 'host']) assert.notEqual(deps[key], contract[key]);
});
