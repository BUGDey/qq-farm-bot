const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_SOURCE_BYTES = 512 * 1024;
const COMMIT_KEYS = ['FARM_BUILD_COMMIT', 'GIT_COMMIT', 'SOURCE_COMMIT'];
// Fixed inputs only: no directory scans, git, processes, or runtime/account data.
const SOURCE_FILES = Object.freeze([
    ['identity', 'src/runtime/diagnostic-identity.js'],
    ['memoryDiagnostics', 'src/runtime/memory-diagnostics.js'],
    ['runtimeEngine', 'src/runtime/runtime-engine.js'],
    ['workerLocalDiagnostics', 'src/runtime/worker-local-diagnostics.js'],
    ['workDiagnostics', 'src/runtime/work-diagnostics.js'],
    ['rpcDiagnostics', 'src/runtime/rpc-diagnostics.js'],
    ['diagnosticFindings', 'src/runtime/diagnostic-findings.js'],
    ['systemMemoryDiagnostics', 'src/runtime/system-memory-diagnostics.js'],
    ['workerManager', 'src/runtime/worker-manager.js'],
    ['worker', 'src/core/worker.js'],
    ['network', 'src/utils/network.js'],
    ['friendApi', 'src/services/friend-api.js'],
    ['automationLock', 'src/services/automation-lock.js'],
    ['ranchSession', 'src/services/ranch-session.js'],
    ['scheduler', 'src/services/scheduler.js'],
    ['sessionHost', 'src/session/host.js'],
    ['gatewayWorker', 'src/session/gateway-worker.js'],
    ['sessionIpc', 'src/session/ipc.js'],
    ['hostedNetwork', 'src/session/hosted-network.js'],
    ['gameResources', 'src/config/game-resources.js'],
]);

function readBoundedSource(relativePath) {
    const fd = fs.openSync(path.join(__dirname, '../..', relativePath), 'r');
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) return null;
        const buffer = Buffer.alloc(stat.size);
        let bytes = 0;
        while (bytes < buffer.length) {
            const count = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null);
            if (!count) break;
            bytes += count;
        }
        return bytes === stat.size ? buffer.subarray(0, bytes) : null;
    } finally { fs.closeSync(fd); }
}

function createDiagnosticIdentityGetter({ env = process.env, readSource = readBoundedSource,
    appVersion = require('../../package.json').version, nodeVersion = process.version,
    v8Version = process.versions.v8, platform = process.platform, arch = process.arch } = {}) {
    let cached;
    return function getIdentity() {
        if (cached) return cached;
        let buildCommit = null; let commitKey = null; let invalidCommit = false;
        for (const key of COMMIT_KEYS) {
            const value = env[key];
            if (value === undefined || value === '') continue;
            if (typeof value === 'string' && /^[a-f\d]{7,64}$/i.test(value)) {
                buildCommit = value.toLowerCase(); commitKey = key; break;
            }
            invalidCommit = true;
        }
        const hash = createHash('sha256');
        let filesHashed = 0; let bytesHashed = 0;
        for (const [id, relativePath] of SOURCE_FILES) {
            let buffer;
            try { buffer = readSource(relativePath, MAX_SOURCE_BYTES); } catch { buffer = null; }
            if (!Buffer.isBuffer(buffer) || buffer.length > MAX_SOURCE_BYTES) {
                hash.update(`${id}:unavailable\n`);
                continue;
            }
            const digest = createHash('sha256').update(buffer).digest('hex');
            hash.update(`${id}:${buffer.length}:${digest}\n`);
            filesHashed++; bytesHashed += buffer.length;
        }
        const complete = filesHashed === SOURCE_FILES.length;
        cached = Object.freeze({
            appVersion, nodeVersion, v8Version, platform, arch, buildCommit,
            buildCommitReason: buildCommit ? null : (invalidCommit ? 'no_valid_build_commit' : 'build_commit_not_provided'),
            buildSource: commitKey ? `environment:${commitKey}` : 'source-fingerprint',
            sourceFingerprint: filesHashed ? hash.digest('hex') : null,
            sourceFingerprintAlgorithm: 'sha256',
            sourceFingerprintStatus: Object.freeze({ complete, filesHashed, totalFiles: SOURCE_FILES.length,
                missingFiles: SOURCE_FILES.length - filesHashed, bytesHashed, maxSourceBytes: MAX_SOURCE_BYTES, maxTotalSourceBytes: MAX_SOURCE_BYTES * SOURCE_FILES.length,
                reason: complete ? null : (filesHashed ? 'some_source_files_unavailable_or_oversized' : 'source_files_unavailable') }),
        });
        return cached;
    };
}

const getDiagnosticIdentity = createDiagnosticIdentityGetter();

module.exports = { getDiagnosticIdentity, createDiagnosticIdentityGetter };
