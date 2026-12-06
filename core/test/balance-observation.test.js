const test = require('node:test');
const assert = require('node:assert/strict');
const { observeBalance, observeItemBalance } = require('../src/utils/balance-observation');

test('default and inherited counts are not observations, but an explicit zero is valid', () => {
    const state = { coupon: 0, balanceObservedAt: {} };
    assert.equal(observeItemBalance(state, 'coupon', { item: Object.create({ count: 0 }) }, 1000), false);
    assert.deepEqual(state.balanceObservedAt, {});
    assert.equal(observeItemBalance(state, 'coupon', { item: { count: 0 } }, 1000), true);
    assert.equal(state.coupon, 0);
    assert.equal(state.balanceObservedAt.coupon, 1000);
});
test('delta needs a proven base and never borrows initialization zero', () => {
    const state = { goldBean: 0, balanceObservedAt: {} };
    assert.equal(observeItemBalance(state, 'goldBean', { item: {}, delta: 7 }, 1000), false);
    assert.equal(state.balanceObservedAt.goldBean, undefined);
    assert.equal(observeBalance(state, 'goldBean', 50, 1000), true);
    assert.equal(observeItemBalance(state, 'goldBean', { item: {}, delta: -15 }, 2000), true);
    assert.equal(state.goldBean, 35);
    assert.equal(state.balanceObservedAt.goldBean, 2000);
    assert.equal(observeItemBalance(state, 'goldBean', { item: {}, delta: -100 }, 3000), false);
    assert.equal(state.balanceObservedAt.goldBean, undefined);
});
test('invalid totals never refresh reliable timestamps', () => {
    const state = { gold: 10, balanceObservedAt: { gold: 1000 } };
    assert.equal(observeItemBalance(state, 'gold', { item: { count: null }, delta: 5 }, 2000), false);
    assert.equal(state.gold, 10);
    assert.equal(state.balanceObservedAt.gold, undefined);
    assert.equal(observeBalance(state, 'gold', { toString: () => '200' }, 3000), true);
    assert.equal(state.gold, 200);
    assert.equal(state.balanceObservedAt.gold, 3000);
});
