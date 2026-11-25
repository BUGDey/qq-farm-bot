'use strict';

// session-contract 是零依赖的 CommonJS 包。源码树里位于 <repo>/packages/session-contract；
// 打包/发布后可能被放到 node_modules/@qq-farm-bot/session-contract。这里集中做路径探测，
// 其余 session 模块统一从本模块取契约符号，避免到处写死相对路径。
const path = require('node:path');

let cached = null;

function getContract() {
    if (cached) return cached;
    const candidates = [
        path.join(__dirname, '../../../packages/session-contract'),
        path.join(__dirname, '../../packages/session-contract'),
        '@qq-farm-bot/session-contract',
    ];
    let lastError = null;
    for (const candidate of candidates) {
        try {
            cached = require(candidate);
            return cached;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('无法加载 session-contract 包');
}

module.exports = { getContract };
