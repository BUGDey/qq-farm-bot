// 仅记录真实回包确认过的资产余额；时间戳不会因读取缓存、初始化或附着会话而刷新。
const ASSET_KEYS = new Set(['gold', 'coupon', 'goldBean']);
function balanceNumber(value) {
    if (value == null || typeof value === 'boolean') return null;
    const text = typeof value === 'object' ? value.toString() : value;
    if (typeof text !== 'number' && (typeof text !== 'string' || !text.trim())) return null;
    const amount = Number(text);
    return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}
function observeBalance(state, key, value, at = Date.now()) {
    if (!state || !ASSET_KEYS.has(key)) return false;
    const amount = balanceNumber(value);
    if (amount === null || !Number.isSafeInteger(at) || at <= 0) return false;
    state[key] = amount;
    if (!state.balanceObservedAt || typeof state.balanceObservedAt !== 'object') state.balanceObservedAt = {};
    state.balanceObservedAt[key] = at;
    return true;
}
function observeItemBalance(state, key, change, at = Date.now()) {
    const item = change?.item;
    if (!item || !state || !ASSET_KEYS.has(key)) return false;
    if (Object.hasOwn(item, 'count')) {
        if (observeBalance(state, key, item.count, at)) return true;
    } else if (Object.hasOwn(change, 'delta')) {
        const base = balanceNumber(state[key]);
        const raw = change.delta;
        const delta = raw == null || typeof raw === 'boolean' || String(raw).trim() === '' ? NaN : Number(raw);
        const knownAt = state.balanceObservedAt?.[key];
        if (base !== null && Number.isSafeInteger(knownAt) && knownAt > 0 && knownAt <= at && Number.isSafeInteger(delta)) {
            if (observeBalance(state, key, base + delta, at)) return true;
        }
    } else {
        return false;
    }
    // 错误总量或无基数 delta 已使当前总量不再可证，不能保留上一条可靠标记。
    if (state.balanceObservedAt) delete state.balanceObservedAt[key];
    return false;
}
module.exports = { observeBalance, observeItemBalance };
