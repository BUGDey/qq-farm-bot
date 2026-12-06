const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const statsPath = require.resolve('../src/services/stats');
function fresh() { delete require.cache[statsPath]; return require(statsPath); }
function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-daily-assets-'));
    const previous = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = dir;
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 7, 10).getTime() });
    t.after(() => {
        t.mock.timers.reset();
        if (previous === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = previous;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const stats = fresh();
    stats.initStatsWithPersistence('account-a', 0, 0);
    const user = { gold: 0, exp: 0, coupon: 0, goldBean: 0, balanceObservedAt: {} };
    const read = (connected = true) => stats.getStats({}, user, connected, {});
    function observe(key, value) { user[key] = value; user.balanceObservedAt[key] = Date.now(); }
    return { stats, user, read, observe };
}
test('unobserved login defaults stay unknown; confirmed zero establishes only its own asset', t => {
    const f = fixture(t);
    let state = f.read();
    assert.equal(state.dailyGoldGained, null);
    assert.equal(state.dailyCouponGained, null);
    assert.equal(state.dailyGoldBeanGained, null);
    f.observe('gold', 0);
    state = f.read();
    assert.equal(state.dailyGoldGained, 0);
    assert.equal(state.dailyBaseline.gold, 0);
    assert.deepEqual(state.dailyBaselineReady, { gold: true, coupon: false, goldBean: false });
    f.observe('gold', 120);
    assert.equal(f.read().dailyGoldGained, 120);
});
test('assets use independent first reliable balances and retain negative net spending', t => {
    const f = fixture(t);
    f.observe('gold', 1000);
    assert.equal(f.read().dailyGoldGained, 0);
    t.mock.timers.tick(1000);
    f.observe('coupon', 80);
    f.observe('goldBean', 40);
    f.read();
    f.observe('gold', 700);
    f.observe('coupon', 25);
    f.observe('goldBean', 90);
    const state = f.read();
    assert.equal(state.dailyGoldGained, -300);
    assert.equal(state.dailyCouponGained, -55);
    assert.equal(state.dailyGoldBeanGained, 50);
    assert.equal(state.dailyBaseline.gold, 1000);
    assert.equal(state.dailyBaseline.coupon, 80);
    assert.ok(state.dailyBaseline.observedAt.coupon > state.dailyBaseline.observedAt.gold);
    assert.equal(state.sessionGoldGained, 700, 'legacy session math is unchanged');
});
test('same-day restart restores baseline but waits for a new reliable balance', t => {
    const f = fixture(t);
    f.observe('gold', 100);
    f.read();
    f.stats.recordOperation('harvest', 3);
    f.stats.saveStats();
    const restarted = fresh();
    restarted.initStatsWithPersistence('account-a', 900, 0);
    const user = { gold: 900, exp: 0, coupon: 0, goldBean: 0 };
    let state = restarted.getStats({}, user, true, {});
    assert.equal(state.dailyBaseline.gold, 100);
    assert.equal(state.dailyGoldGained, null);
    assert.equal(state.operations.harvest, 3);
    user.balanceObservedAt = { gold: Date.now() };
    state = restarted.getStats({}, user, true, {});
    assert.equal(state.dailyGoldGained, 800);
    assert.equal(state.sessionGoldGained, 0);
    assert.equal(state.operations.harvest, 3);
});
test('cross-day cached balances never become a new-day observation', t => {
    const f = fixture(t);
    f.observe('gold', 100);
    f.observe('coupon', 50);
    f.read();
    f.observe('gold', 120);
    assert.equal(f.read().dailyGoldGained, 20);
    t.mock.timers.setTime(new Date(2026, 11, 8, 0, 1).getTime());
    let state = f.read();
    assert.equal(state.dailyGoldGained, null);
    assert.equal(state.dailyCouponGained, null);
    assert.equal(state.dailyBaseline.gold, null);
    f.observe('gold', 200);
    state = f.read();
    assert.equal(state.dailyGoldGained, 0);
    assert.equal(state.dailyBaseline.gold, 200);
    assert.equal(state.dailyCouponGained, null);
    f.observe('gold', 175);
    assert.equal(f.read().dailyGoldGained, -25);
});
test('disconnection and invalid metadata cannot fabricate observed zero', t => {
    const f = fixture(t);
    f.observe('gold', 100);
    assert.equal(f.read(false).dailyGoldGained, null);
    assert.equal(f.read(false).dailyBaseline.gold, null);
    for (const value of [null, undefined, '', true, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        f.observe('gold', value);
        assert.equal(f.read().dailyGoldGained, null);
    }
    f.user.gold = 0;
    f.user.balanceObservedAt.gold = Date.now() + 1000;
    assert.equal(f.read().dailyGoldGained, null);
    delete f.user.balanceObservedAt.gold;
    assert.equal(f.read().dailyGoldGained, null);
});
test('baseline is isolated by account and legacy initialState is never used as a daily baseline', t => {
    const f = fixture(t);
    f.observe('gold', 500);
    f.read();
    f.stats.initStatsWithPersistence('account-b', 0, 0);
    assert.equal(f.read().dailyBaseline.gold, 500, 'new account first genuine observation establishes its own baseline');
    f.stats.initStatsWithPersistence('account-a', 0, 0);
    f.observe('gold', 600);
    assert.equal(f.read().dailyGoldGained, 100);
    const legacy = { date: f.stats.getTodayKey(), initialState: { gold: 1, coupon: 1, exp: 1 }, operations: { harvest: 2 } };
    fs.writeFileSync(path.join(process.env.FARM_DATA_DIR, 'stats', 'legacy.json'), JSON.stringify(legacy));
    const reloaded = fresh();
    reloaded.initStatsWithPersistence('legacy', 0, 0);
    const state = reloaded.getStats({}, {}, true, {});
    assert.equal(state.dailyBaseline.gold, null);
    assert.equal(state.dailyGoldGained, null);
    assert.equal(state.operations.harvest, 2);
});
