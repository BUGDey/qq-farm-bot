'use strict';

const path = require('node:path');
const process = require('node:process');
const { getContract } = require('./contract');

let cached = null;

/**
 * 会话宿主/后端共用的运行路径解析。
 * appRoot 在本项目里是 core 目录（store.json / data 都在这里）。
 */
function getRuntimePaths() {
    if (cached) return cached;
    const { resolveRuntimePaths } = getContract();
    const isPackaged = !!process.pkg;
    const appRoot = isPackaged
        ? path.dirname(process.execPath)
        : path.resolve(__dirname, '../..'); // core/src/session -> core
    cached = resolveRuntimePaths({
        isPackaged,
        appRoot,
        execPath: process.execPath,
        defaultDataDir: path.join(appRoot, 'data'),
        defaultRuntimeDir: path.join(appRoot, 'runtime'),
        defaultResourceRoot: path.join(appRoot, 'src'),
        defaultWebRoot: path.resolve(appRoot, '..', 'web', 'dist'),
    });
    return cached;
}

/** 测试用：清空缓存 */
function resetRuntimePathsCache() { cached = null; }

module.exports = { getRuntimePaths, resetRuntimePathsCache };
