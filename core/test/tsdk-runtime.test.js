const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
    OFFICIAL_SHA256,
    OFFICIAL_VERSION,
    TsdkRuntime,
} = require('../src/utils/tsdk-runtime');

function createRuntime(name) {
    return new TsdkRuntime({
        accountId: name,
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), `qq-farm-${name}-`)),
    });
}

test('loads and validates the matching official WASM', async (t) => {
    const runtime = createRuntime('load');
    t.after(() => runtime.destroy());
    await runtime.init();
    const status = runtime.getStatus();
    assert.equal(status.ready, true);
    assert.equal(status.version, OFFICIAL_VERSION);
    assert.equal(status.wasmSha256, OFFICIAL_SHA256);
    assert.equal(runtime.gameId, 3167);
    assert.equal(runtime.appKey, '0');
    assert.equal(runtime.getResult().length, 64);
});

test('encrypt/decrypt roundtrip and token generation', async (t) => {
    const runtime = createRuntime('crypto');
    t.after(() => runtime.destroy());
    await runtime.init();

    const plain = Buffer.from('qq-farm-tsdk-offline-roundtrip');
    const encrypted = runtime.encrypt(plain);
    assert.notDeepEqual(encrypted, plain);
    assert.deepEqual(runtime.decrypt(encrypted), plain);

    const first = runtime.generateToken(Buffer.from('request-sequence-1'));
    const second = runtime.generateToken(Buffer.from('request-sequence-2'));
    assert.ok(first.token.length > 0);
    assert.ok(second.token.length > 0);
    assert.notEqual(first.token, second.token);
});

test('heartbeat produces typed ACE data and instances remain isolated', async (t) => {
    const first = createRuntime('isolation-a');
    const second = createRuntime('isolation-b');
    t.after(() => {
        first.destroy();
        second.destroy();
    });
    await Promise.all([first.init(), second.init()]);

    first.heartbeatTick();
    const data = first.getDataToServer();
    assert.ok(Buffer.isBuffer(data));
    assert.ok(data.length > 0);
    assert.equal(first.getStatus().heartbeatTicks, 1);
    assert.equal(second.getStatus().heartbeatTicks, 0);
});

test('official wrapper lifecycle hooks update runtime metrics', async (t) => {
    const runtime = createRuntime('lifecycle');
    t.after(() => runtime.destroy());
    await runtime.init();

    runtime.processReceivedData();
    runtime.sendStatus();
    runtime.detectSpeedHack(30000);
    runtime.checkFunctionArray([runtime.getDataToServer], 0);
    assert.equal(runtime.bindUser('test-open-id'), true);
    assert.match(runtime.getEncryptedInitInfo(), /^[a-z0-9+/]+=*$/i);

    const status = runtime.getStatus();
    assert.equal(status.processTicks, 1);
    assert.equal(status.statusReports, 1);
    assert.equal(status.functionChecks, 1);
    assert.equal(status.userBound, true);
});

test('destroy during WASM instantiation prevents binding or bootstrapping the late instance', async (t) => {
    const runtime = createRuntime('destroy-during-init');
    const instantiate = WebAssembly.instantiate;
    let completeInstantiation;
    let started;
    const entered = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { completeInstantiation = resolve; });
    t.mock.method(WebAssembly, 'instantiate', async (...args) => {
        const result = await instantiate(...args);
        started();
        await gate;
        return result;
    });
    let bindings = 0;
    const bindExports = runtime.bindExports.bind(runtime);
    runtime.bindExports = (...args) => { bindings++; return bindExports(...args); };
    t.after(() => runtime.destroy());
    const initializing = runtime.init();
    await entered;
    runtime.destroy();
    completeInstantiation();
    await assert.rejects(initializing, /destroyed/);
    assert.equal(bindings, 0, 'a destroyed runtime must not rebind late WASM exports');
    assert.equal(runtime.instance, null);
    assert.equal(runtime.memory, null);
    assert.equal(runtime.exports, null);
    assert.equal(runtime.getStatus().memoryBytes, 0);
    await assert.rejects(runtime.init(), /destroyed/);
});

test('rejects wrong WASM versions and use after destroy', async () => {
    const wrong = new TsdkRuntime({
        accountId: 'bad-wasm',
        wasmPath: path.join(__dirname, '../src/utils/tsdk-legacy.wasm'),
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-bad-wasm-')),
    });
    await assert.rejects(wrong.init(), /checksum mismatch/);

    const runtime = createRuntime('destroy');
    await runtime.init();
    runtime.destroy();
    assert.throws(() => runtime.generateToken(Buffer.from('x')), /not ready/);
});
