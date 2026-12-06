const test = require('node:test');
const assert = require('node:assert/strict');
const { loadProto, types } = require('../src/utils/proto');
const { observeBalance } = require('../src/utils/balance-observation');
async function fixture(t) {
    await loadProto();
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const networkPath = require.resolve('../src/utils/network');
    const warehousePath = require.resolve('../src/services/warehouse');
    const savedNetwork = require.cache[networkPath];
    const savedWarehouse = require.cache[warehousePath];
    const f = { state: { gid: 123, gold: 10, coupon: 99, goldBean: 88, balanceObservedAt: {} }, items: [], calls: 0, onSend: () => {} };
    require.cache[networkPath] = { exports: {
        getUserState: () => f.state,
        sendMsgAsync: async (_service, method) => {
            assert.equal(method, 'Bag'); f.calls++;
            await f.onSend();
            return { body: types.BagReply.encode(types.BagReply.create({ item_bag: { items: f.items } })).finish() };
        },
    } };
    delete require.cache[warehousePath];
    f.warehouse = require(warehousePath);
    t.after(() => {
        t.mock.timers.reset();
        if (savedNetwork) require.cache[networkPath] = savedNetwork; else delete require.cache[networkPath];
        if (savedWarehouse) require.cache[warehousePath] = savedWarehouse; else delete require.cache[warehousePath];
    });
    return f;
}
test('existing bag reads mark only explicit assets, including zero, without adding RPCs', async t => {
    const f = await fixture(t);
    f.items = [{ id: 1001, count: 100 }, { id: 1002, count: 0 }, { id: 1005, count: 5 }];
    await f.warehouse.getBag();
    assert.deepEqual(f.state.balanceObservedAt, { gold: 1000, coupon: 1000, goldBean: 1000 });
    assert.equal(f.state.coupon, 0);
    assert.equal(f.state.goldBean, 5);
    t.mock.timers.setTime(2000);
    f.items = [{ id: 1002 }];
    await f.warehouse.getBag();
    assert.deepEqual(f.state.balanceObservedAt, { gold: 1000, coupon: 1000, goldBean: 1000 });
    assert.equal(f.calls, 2);
});
test('a late bag reply cannot overwrite a newer push or another connection', async t => {
    const f = await fixture(t);
    f.items = [{ id: 1002, count: 30 }];
    f.onSend = () => { t.mock.timers.setTime(2000); observeBalance(f.state, 'coupon', 50); };
    await f.warehouse.getBag();
    assert.equal(f.state.coupon, 50);
    assert.equal(f.state.balanceObservedAt.coupon, 2000);
    f.onSend = () => { f.state.balanceObservedAt = {}; };
    await f.warehouse.getBag();
    assert.equal(f.state.coupon, 50);
    assert.deepEqual(f.state.balanceObservedAt, {});
    f.onSend = () => { f.state.gid = 456; };
    await f.warehouse.getBag();
    assert.equal(f.state.coupon, 50);
    assert.deepEqual(f.state.balanceObservedAt, {});
});
