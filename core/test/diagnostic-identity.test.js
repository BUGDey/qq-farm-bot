const test = require('node:test');
const assert = require('node:assert/strict');
const { getDiagnosticIdentity, createDiagnosticIdentityGetter } = require('../src/runtime/diagnostic-identity');

function identity(options = {}) {
    return createDiagnosticIdentityGetter({ appVersion: '2.19.3', nodeVersion: 'v22.0.0', v8Version: '12.0',
        platform: 'win32', arch: 'x64', env: {}, readSource: name => Buffer.from(`fixture:${name}`), ...options });
}

test('diagnostic identity caches a finite immutable JSON object and reads only fixed source inputs once', () => {
    const files = []; const limits = [];
    const read = identity({ readSource(name, limit) { files.push(name); limits.push(limit); return Buffer.from(name); } });
    const a = read(); const b = read();
    assert.equal(a, b); assert.equal(files.length, 20); assert.equal(new Set(files).size, 20);
    assert.ok(files.every(name => name.startsWith('src/') && !name.includes('..')));
    assert.ok(limits.every(value => value === 512 * 1024));
    assert.equal(a.sourceFingerprintStatus.maxTotalSourceBytes, 20 * 512 * 1024);
    assert.match(a.sourceFingerprint, /^[a-f\d]{64}$/); assert.equal(a.sourceFingerprintStatus.complete, true);
    assert.equal(a.appVersion, '2.19.3'); assert.equal(a.nodeVersion, 'v22.0.0');
    assert.equal(a.platform, 'win32'); assert.equal(a.arch, 'x64');
    a.appVersion = 'MUTATED'; a.sourceFingerprintStatus.filesHashed = -1;
    assert.equal(read().appVersion, '2.19.3'); assert.equal(read().sourceFingerprintStatus.filesHashed, 20);
    assert.deepEqual(JSON.parse(JSON.stringify(a)), a);
});

test('same app version with different code produces different deterministic source fingerprints', () => {
    const sameA = identity()(); const sameB = identity()();
    const changed = identity({ readSource: name => Buffer.from(name === 'src/core/worker.js' ? 'changed-code' : `fixture:${name}`) })();
    assert.equal(sameA.appVersion, changed.appVersion); assert.equal(sameA.sourceFingerprint, sameB.sourceFingerprint);
    assert.notEqual(sameA.sourceFingerprint, changed.sourceFingerprint);
});

test('every fixed critical helper and host source contributes to the source fingerprint', () => {
    const paths = [];
    const baseline = identity({ readSource(name) { paths.push(name); return Buffer.from(name); } })();
    for (const name of ['src/runtime/worker-local-diagnostics.js', 'src/runtime/work-diagnostics.js', 'src/runtime/rpc-diagnostics.js',
        'src/runtime/diagnostic-findings.js', 'src/session/host.js', 'src/session/gateway-worker.js', 'src/session/hosted-network.js']) {
        assert.ok(paths.includes(name), `missing fixed helper: ${name}`);
    }
    for (const changedPath of paths) {
        const changed = identity({ readSource: name => Buffer.from(name + (name === changedPath ? ':changed' : '')) })();
        assert.notEqual(changed.sourceFingerprint, baseline.sourceFingerprint, changedPath);
    }
});

test('build commit accepts only whitelisted hex strings and omits arbitrary env/secrets/paths', () => {
    const env = { FARM_BUILD_COMMIT: 'ABCDEF0123456789', GIT_COMMIT: '1234567', SOURCE_COMMIT: 'abcdef0',
        TOKEN: 'SECRET_TOKEN', USERNAME: 'SECRET_USER', SESSION_ID: 'SECRET_SESSION', BUILD_COMMIT: 'SECRET_UNLISTED' };
    const row = identity({ env })();
    assert.equal(row.buildCommit, 'abcdef0123456789'); assert.equal(row.buildSource, 'environment:FARM_BUILD_COMMIT');
    assert.equal(row.buildCommitReason, null);
    const text = JSON.stringify(row);
    for (const secret of ['SECRET', 'TOKEN', 'USERNAME', 'SESSION_ID', '"env"', 'argv', 'relativePath', 'src/']) assert.equal(text.includes(secret), false);
    const fallback = identity({ env: { FARM_BUILD_COMMIT: 'secret/path', GIT_COMMIT: '1234567' } })();
    assert.equal(fallback.buildCommit, '1234567'); assert.equal(fallback.buildSource, 'environment:GIT_COMMIT');
});

test('missing/invalid commits are null with explicit reason and are never invented from other env keys', () => {
    const absent = identity({ env: { COMMIT: 'abcdef0', TOKEN: 'abcdef1' } })();
    assert.equal(absent.buildCommit, null); assert.equal(absent.buildCommitReason, 'build_commit_not_provided');
    assert.equal(absent.buildSource, 'source-fingerprint');
    for (const value of ['abc', 'abcdef0\n', 'abcdef0/path', 'x'.repeat(40), 'a'.repeat(65), {}, 1234567]) {
        const invalid = identity({ env: { FARM_BUILD_COMMIT: value } })();
        assert.equal(invalid.buildCommit, null); assert.equal(invalid.buildCommitReason, 'no_valid_build_commit');
    }
});

test('missing/oversized sources produce explicit partial identity without leaking exception details', () => {
    const partial = identity({ readSource(name, limit) {
        if (name === 'src/core/worker.js') throw Error('SECRET full disk path');
        if (name === 'src/utils/network.js') return Buffer.alloc(limit + 1);
        return Buffer.from(name);
    } })();
    assert.equal(partial.sourceFingerprintStatus.filesHashed, 18); assert.equal(partial.sourceFingerprintStatus.missingFiles, 2);
    assert.equal(partial.sourceFingerprintStatus.complete, false);
    assert.equal(partial.sourceFingerprintStatus.reason, 'some_source_files_unavailable_or_oversized');
    assert.match(partial.sourceFingerprint, /^[a-f\d]{64}$/);
    assert.equal(JSON.stringify(partial).includes('SECRET'), false);
    const absent = identity({ readSource() { throw Error('SECRET'); } })();
    assert.equal(absent.sourceFingerprint, null); assert.equal(absent.sourceFingerprintStatus.reason, 'source_files_unavailable');
});

test('public getDiagnosticIdentity is cached and provides current package/runtime identity without runtime account data', () => {
    const row = getDiagnosticIdentity();
    assert.equal(row, getDiagnosticIdentity()); assert.equal(row.appVersion, require('../package.json').version);
    assert.equal(row.nodeVersion, process.version); assert.equal(row.v8Version, process.versions.v8);
    assert.equal(row.platform, process.platform); assert.equal(row.arch, process.arch);
    assert.ok(row.sourceFingerprintStatus.bytesHashed <= row.sourceFingerprintStatus.maxTotalSourceBytes);
    assert.match(row.sourceFingerprint, /^[a-f\d]{64}$/);
    for (const key of ['env', 'argv', 'token', 'username', 'gid', 'sessionId', 'loginCode', 'pid', 'threadId']) assert.equal(key in row, false);
});
