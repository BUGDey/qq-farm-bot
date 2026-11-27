/**
 * 农场钻石缓存。
 *
 * 背景：牧场场景的 GetBag 不会下发钻石（道具 1004），导致牧场/面板里钻石
 * 显示为 0。农场登录与状态同步时是拿得到钻石的，这里把农场侧读到的钻石
 * 按账号持久化到 data/farm-diamond-cache.json，供牧场侧读取兜底。
 *
 * 文件结构：{ [accountId]: { diamond: Number, updatedAt: Number } }
 * 只缓存真实读到的数值；读不到时返回 null，绝不伪造 0。
 */
const { getDataFile } = require('../config/runtime-paths');
const { readJsonFile, writeJsonFileAtomic } = require('./json-db');

let cacheFile = getDataFile('farm-diamond-cache.json');
// 余额变化立即落盘；不变时保留最新观察时间，至多每分钟刷新一次持久化心跳。
const PERSIST_INTERVAL_MS = 60000;
const observations = new Map();

function currentCacheFile() {
    const file = getDataFile('farm-diamond-cache.json');
    if (file !== cacheFile) {
        cacheFile = file;
        observations.clear();
    }
    return file;
}

function readAll(file) {
    const data = readJsonFile(file, () => ({}));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function cacheKey(accountId) {
    const key = String(accountId || '').trim();
    return key || 'default';
}

function saveFarmDiamond(accountId, diamond) {
    const value = Number(diamond);
    if (!Number.isFinite(value) || value < 0) return null;
    const file = currentCacheFile();
    const key = cacheKey(accountId);
    const now = Date.now();
    const entry = { diamond: value, updatedAt: now };
    const previous = observations.get(key);
    if (previous && previous.entry.diamond === value
        && now >= previous.persistedAt && now - previous.persistedAt < PERSIST_INTERVAL_MS) {
        previous.entry = entry;
        return { ...entry };
    }
    // 多账号 worker 共用文件：每次实际写入前读最新整表，不缓存整表覆盖其他账号。
    const all = readAll(file);
    all[key] = entry;
    writeJsonFileAtomic(file, all);
    // 写入成功后才推进持久化时间；失败后相同余额也会继续尝试写入。
    observations.set(key, { entry, persistedAt: now });
    return { ...entry };
}

function readFarmDiamond(accountId) {
    const file = currentCacheFile();
    const key = cacheKey(accountId);
    const stored = readAll(file)[key];
    const persisted = stored && Number.isFinite(Number(stored.diamond))
        ? { diamond: Number(stored.diamond), updatedAt: Number(stored.updatedAt) || 0 }
        : null;
    const observed = observations.get(key);
    if (observed && (!persisted || observed.entry.updatedAt > persisted.updatedAt)) {
        return { ...observed.entry };
    }
    if (persisted) observations.set(key, { entry: persisted, persistedAt: persisted.updatedAt });
    return persisted ? { ...persisted } : null;
}

module.exports = {
    get CACHE_FILE() { return currentCacheFile(); },
    saveFarmDiamond,
    readFarmDiamond
};
