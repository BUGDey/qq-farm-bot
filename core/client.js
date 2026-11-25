const process = require('node:process');

const {
    startAdminServer,
    emitRealtimeStatus,
    emitRealtimeLog,
    emitRealtimeAccountLog,
} = require('./src/controllers/admin');
const { createRuntimeEngine } = require('./src/runtime/runtime-engine');
const { createModuleLogger } = require('./src/services/logger');
const { getRuntimePaths } = require('./src/session/runtime-paths');

const mainLogger = createModuleLogger('main');
const isWorkerProcess = process.env.FARM_WORKER === '1';

async function bootstrap() {
    if (isWorkerProcess) {
        require('./src/core/worker');
        return;
    }

    // 抓包服务子命令：qq-farm-bot --capture（或 FARM_CAPTURE_SERVER=1）
    if (process.argv.includes('--capture') || process.env.FARM_CAPTURE_SERVER === '1') {
        const { startCaptureServer } = require('./src/capture/index');
        const { resolveAdvertiseAddresses } = require('./src/capture/ip-utils');
        const { config, stop, log } = await startCaptureServer();
        const advertise = resolveAdvertiseAddresses(config);
        log.info(`抓包服务已启动，API: http://${config.apiHost}:${config.apiPort}`);
        log.info(`对外代理地址: ${advertise.addresses.length
            ? advertise.addresses.map(item => `${item.address} (${item.kind})`).join(', ')
            : '未检测到可用地址'}`);
        const shutdown = (signal) => {
            log.info(`收到 ${signal}，正在关闭抓包服务...`);
            void stop().then(() => process.exit(0));
        };
        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
        return;
    }

    // 后端实例身份：控制脚本用 backend-writer.lock 的 instanceId 与
    // /api/game-version 的 serviceSummary.backendInstanceId 交叉校验，
    // 确认在线更新时替换的确实是旧实例、新实例已接管。
    const { randomUUID } = require('node:crypto');
    const instanceId = randomUUID();
    process.env.FARM_BACKEND_INSTANCE_ID = instanceId;

    let writerLock = null;
    if (process.env.FARM_SESSION_SOCKET) {
        const { acquireExclusiveLock, BackendChildTracker } = require('../packages/session-contract');
        const paths = getRuntimePaths();
        const path = require('node:path');
        const tracker = new BackendChildTracker(path.join(paths.runtimeDir, 'backend-children.json'));
        writerLock = acquireExclusiveLock(
            path.join(paths.runtimeDir, 'backend-writer.lock'),
            {
                role: 'backend',
                instanceId,
                nonce: randomUUID(),
                pid: process.pid,
                releaseId: process.env.FARM_RELEASE_ID || 'dev',
            },
            { childRegistryPath: tracker.registryPath }
        );
        process.once('exit', () => { try { writerLock && writerLock.release(); } catch {} });
    }

    const runtimeEngine = createRuntimeEngine({
        processRef: process,
        mainEntryPath: __filename,
        startAdminServer,
        onStatusSync: (accountId, status) => {
            emitRealtimeStatus(accountId, status);
        },
        onLog: (entry, accountId) => {
            if (accountId && entry) {
                entry.accountId = accountId;
            }
            emitRealtimeLog(entry);
        },
        onAccountLog: (entry) => {
            emitRealtimeAccountLog(entry);
        },
    });

    // 优雅停机：先停 admin 面板，再让所有账号 worker detach（会话留在宿主进程），
    // 避免在线更新时断开真实游戏连接。
    let closing = false;
    const shutdown = (signal) => {
        if (closing) return;
        closing = true;
        mainLogger.info('received shutdown signal, detaching hosted sessions', { signal });
        void Promise.all([
            typeof runtimeEngine.detachAllWorkers === 'function'
                ? Promise.resolve(runtimeEngine.detachAllWorkers())
                : Promise.resolve(),
        ]).finally(() => {
            try { writerLock && writerLock.release(); } catch {}
            process.exit(0);
        });
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    runtimeEngine.start({
        startAdminServer: true,
        autoStartAccounts: false,
    }).catch((err) => {
        mainLogger.error('runtime bootstrap failed', {
            error: err && err.message ? err.message : String(err),
        });
    });
}

bootstrap().catch((err) => {
    console.error('Bootstrap failed:', err);
    process.exit(1);
});
