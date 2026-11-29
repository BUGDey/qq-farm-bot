'use strict';

const CACHE_TTL_MS = 30 * 60 * 1000;
const SYNC_TIMEOUT_MS = 120000;

function scopeKey(scope) {
    return scope && scope.accountId && /^[1-9]\d*$/.test(String(scope.gid || ''))
        ? JSON.stringify([String(scope.accountId), String(scope.gid), scope.epoch, scope.platform]) : '';
}

function normalizeFriendOptions(rows, selfGid) {
    const friends = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
        const gid = String(row?.gid || '');
        if (!/^[1-9]\d*$/.test(gid) || gid === String(selfGid)) continue;
        if ((row.name === '小小农夫' || row.remark === '小小农夫') && Number(row.level) === 1) continue;
        if (friends.has(gid)) continue;
        const name = String(row.remark || row.name || row.nickname || row.nickName || '').trim() || `GID:${gid}`;
        const friend = { gid, name };
        const avatarUrl = String(row.avatar_url || row.avatarUrl || '').trim();
        const uin = String(row.uin || '').trim();
        const ranchLevel = Number(row.big_farm_level);
        if (avatarUrl) friend.avatarUrl = avatarUrl;
        if (uin) friend.uin = uin;
        // Farm GameFriend.level is unrelated to the ranch level (ranch.proto field 25).
        if (Number.isSafeInteger(ranchLevel) && ranchLevel > 0) friend.ranchLevel = ranchLevel;
        friends.set(gid, friend);
    }
    return [...friends.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.gid.localeCompare(b.gid));
}

/** One bounded snapshot and one refresh per account worker; reads never acquire a scene lease. */
function createFriendOptionsSync({ getScope, refresh, getCachedFriends = () => [], now = Date.now,
    cacheTtlMs = CACHE_TTL_MS, syncTimeoutMs = SYNC_TIMEOUT_MS } = {}) {
    let closed = false;
    let pending = null;
    let lastReadAt = now();
    let state = { key: '', friends: [], error: '', updatedAt: 0 };
    const empty = key => ({ key, friends: [], error: '', updatedAt: 0 });
    const currentKey = () => scopeKey(getScope());
    const failure = (message, code) => Object.assign(new Error(message), { code });

    function read(forceSync = false) {
        if (closed) return { friends: [], syncing: false, error: '账号已停止', updatedAt: 0 };
        const scope = getScope();
        const key = scopeKey(scope);
        if (key !== state.key || (!pending && now() - lastReadAt >= cacheTtlMs)) state = empty(key);
        if (forceSync && pending && pending.key !== key) state.error = '账号连接已变化，请等待旧同步结束后重新同步';
        lastReadAt = now();
        if (forceSync && !pending) {
            if (!key) state.error = '账号尚未登录，无法同步好友名单';
            else {
                state.error = '';
                const job = { key, deadline: now() + syncTimeoutMs };
                const checkpoint = () => {
                    if (closed || currentKey() !== job.key) {
                        throw failure('好友名单同步期间账号连接已变化，本次结果已丢弃', 'SCENE_CANCELLED');
                    }
                    if (now() >= job.deadline) {
                        throw failure(`好友名单同步超过 ${Math.round(syncTimeoutMs / 1000)} 秒，请稍后重试`, 'FRIEND_OPTIONS_TIMEOUT');
                    }
                };
                pending = job;
                // Do not race a deadline against a live RPC: the refresh keeps its lease until it settles.
                job.promise = Promise.resolve().then(async () => {
                    checkpoint();
                    const rows = await refresh(checkpoint);
                    checkpoint();
                    if (state.key === job.key) {
                        state.friends = normalizeFriendOptions(rows, scope.gid);
                        state.updatedAt = now();
                        state.error = '';
                    }
                }).catch(error => {
                    if (!closed && currentKey() === job.key && state.key === job.key) {
                        state.error = String(error?.message || error || '好友名单同步失败');
                    }
                }).finally(() => {
                    if (pending === job) pending = null;
                });
            }
        }
        const cached = new Map(normalizeFriendOptions(getCachedFriends(), scope?.gid).map(friend => [friend.gid, friend]));
        const friends = state.friends.map(friend => {
            const ranch = cached.get(friend.gid);
            return { ...friend, ...(ranch?.avatarUrl ? { avatarUrl: ranch.avatarUrl } : {}),
                ...(ranch?.ranchLevel ? { ranchLevel: ranch.ranchLevel } : {}) };
        });
        return { friends, syncing: !!pending && pending.key === key,
            error: state.error, updatedAt: state.updatedAt };
    }

    return {
        read,
        diagnostics: () => ({
            cachedFriends: state.friends.length, syncing: !!pending, closed,
            pendingAgeMs: pending ? Math.max(0, now() - (pending.deadline - syncTimeoutMs)) : null,
            remainingDeadlineMs: pending ? Math.max(0, pending.deadline - now()) : null,
            lastUpdatedAgeMs: state.updatedAt ? Math.max(0, now() - state.updatedAt) : null,
            errorPresent: !!state.error, cacheTtlMs, syncTimeoutMs,
        }),
        close: () => { closed = true; state = empty(''); },
    };
}

module.exports = { createFriendOptionsSync, normalizeFriendOptions, CACHE_TTL_MS, SYNC_TIMEOUT_MS };
