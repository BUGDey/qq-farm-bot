'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { observeBalance } = require('../src/utils/balance-observation');

const sourcePath = path.resolve(__dirname, '../src/services/warehouse.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function fixture() {
    const f = {
        state: { gid: 123, gold: 10, coupon: 20, goldBean: 30, balanceObservedAt: {} },
        requests: [], now: 1000,
    };
    const noItem = () => null;
    const seed = id => Number(id) === 2001 ? { name: 'fixture seed', seed_id: 2001 } : null;
    const modules = {
        '../config/gameConfig': {
            getFruitName: () => '', getPlantByFruitId: noItem,
            getPlantBySeedId: seed, getItemById: noItem,
            getItemImageById: () => '', getSeedLevel: () => 0,
            getSeedImageBySeedId: () => '', isSeedItem: id => !!seed(id),
        },
        '../models/store': { isAutomationOn: () => false, getSellFruitExcludes: () => [] },
        '../utils/network': {
            getUserState: () => f.state,
            sendMsgAsync: (service, method) => {
                assert.equal(service, 'gamepb.itempb.ItemService');
                assert.equal(method, 'Bag');
                return new Promise((resolve, reject) => f.requests.push({ resolve, reject }));
            },
        },
        '../utils/proto': { types: {
            BagRequest: { create: value => value, encode: () => ({ finish: () => Buffer.alloc(0) }) },
            BagReply: { decode: value => value },
        } },
        '../utils/utils': {
            toLong: Number, toNum: Number, log: () => {}, logWarn: () => {},
            sleep: async () => {}, getServerTimeSec: () => f.now / 1000,
        },
        './firework-use': { FIREWORK_ITEM_ID: 6001, createFireworkUse: () => async () => {} },
        '../config/sell-conditions': { evaluateSellCondition: () => ({ sellable: false }) },
        '../utils/bag-seed-order': { compareBagSeedGameOrder: () => 0 },
        './status': { updateStatusGold: () => {} },
        '../utils/balance-observation': { observeBalance: (state, key, value) => observeBalance(state, key, value, f.now) },
        '../gameConfig/RanchConfig.json': { MCItemInfo: [] },
    };
    const module = { exports: {} };
    class FixtureDate extends Date { static now() { return f.now; } }
    vm.runInNewContext(source, {
        module, exports: module.exports, Buffer, Date: FixtureDate,
        require: id => {
            assert.ok(Object.hasOwn(modules, id), `Unexpected dependency: ${id}`);
            return modules[id];
        },
    }, { filename: sourcePath });
    f.warehouse = module.exports;
    f.reply = (index, items = []) => {
        const reply = { item_bag: { items } };
        f.requests[index].resolve({ body: reply });
        return reply;
    };
    return f;
}

test('explicit readonly bag requests share only the pending request', async () => {
    const f = fixture();
    const first = f.warehouse.getBag({ coalesce: true });
    const second = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 1);
    const reply = f.reply(0, [{ id: 2001, count: 3 }]);
    assert.equal(await first, reply);
    assert.equal(await second, reply);
    const next = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 2);
    f.reply(1);
    const nextReply = await next;
    assert.equal(nextReply.item_bag.items.length, 0);
});

test('default and fresh reads remain independent from an explicit readonly request', async () => {
    const f = fixture();
    const first = f.warehouse.getBag();
    const second = f.warehouse.getBag();
    const readonly = f.warehouse.getBag({ coalesce: true });
    const fresh = f.warehouse.getBag({ coalesce: true, fresh: true });
    const joined = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 4);
    for (let i = 0; i < 4; i++) f.reply(i, [{ id: 2001, count: i + 1 }]);
    const replies = await Promise.all([first, second, readonly, fresh, joined]);
    assert.deepEqual(replies.map(reply => reply.item_bag.items[0].count), [1, 2, 3, 4, 3]);
});

test('an independent read does not replace or clear a pending readonly request', async () => {
    const f = fixture();
    const readonly = f.warehouse.getBag({ coalesce: true });
    const independent = f.warehouse.getBag();
    f.reply(1);
    await independent;
    const joined = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 2);
    const reply = f.reply(0);
    assert.equal(await readonly, reply);
    assert.equal(await joined, reply);
});

test('a rejected shared read rejects all waiters and the next read sends again', async () => {
    const f = fixture();
    const first = f.warehouse.getBag({ coalesce: true });
    const second = f.warehouse.getBag({ coalesce: true });
    const error = Object.assign(new Error('offline fixture failure'), { code: 'GATEWAY_BUSY' });
    const checks = [first, second].map(request => assert.rejects(request, actual => actual === error));
    f.requests[0].reject(error);
    await Promise.all(checks);
    const next = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 2);
    f.reply(1);
    await next;
});

test('bag details opt in and seeds can explicitly join the same readonly request', async () => {
    const f = fixture();
    const first = f.warehouse.getBagDetail();
    const second = f.warehouse.getBagDetail();
    const seeds = f.warehouse.getBagSeeds({ coalesce: true });
    assert.equal(f.requests.length, 1);
    f.reply(0, [{ id: 2001, count: 3 }, { id: 3001, count: 42 }]);
    const [a, b, list] = await Promise.all([first, second, seeds]);
    assert.equal(a.items.find(item => item.id === 2001).count, 3);
    assert.equal(b.systemItems.find(item => item.id === 3001).count, 42);
    assert.equal(list[0].seedId, 2001);
    assert.equal(list[0].count, 3);
});

test('seed reads used for delivery checks stay independent by default', async () => {
    const f = fixture();
    const earlierReadonly = f.warehouse.getBagDetail();
    const seedBefore = f.warehouse.getBagSeeds();
    const seedAfter = f.warehouse.getBagSeeds();
    assert.equal(f.requests.length, 3);
    f.reply(0, [{ id: 2001, count: 2 }]);
    f.reply(1, [{ id: 2001, count: 2 }]);
    f.reply(2, [{ id: 2001, count: 7 }]);
    const [before, after] = await Promise.all([seedBefore, seedAfter]);
    await earlierReadonly;
    assert.equal(before[0].count, 2);
    assert.equal(after[0].count, 7);
});

test('fresh bag details bypass an earlier readonly request', async () => {
    const f = fixture();
    const first = f.warehouse.getBagDetail();
    const fresh = f.warehouse.getBagDetail({ fresh: true });
    assert.equal(f.requests.length, 2);
    f.reply(0);
    f.reply(1);
    await Promise.all([first, fresh]);
});

for (const change of ['state', 'gid', 'observation']) {
    test(`readonly requests do not cross a changed ${change} identity`, async () => {
        const f = fixture();
        const first = f.warehouse.getBag({ coalesce: true });
        if (change === 'state') f.state = { ...f.state, balanceObservedAt: {} };
        if (change === 'gid') f.state.gid = 456;
        if (change === 'observation') f.state.balanceObservedAt = {};
        const second = f.warehouse.getBag({ coalesce: true });
        assert.equal(f.requests.length, 2);
        f.reply(0, [{ id: 1002, count: 7 }]);
        await first;
        assert.equal(f.state.coupon, 20);
        const joined = f.warehouse.getBag({ coalesce: true });
        assert.equal(f.requests.length, 2, 'old finally must not clear the newer identity request');
        f.reply(1, [{ id: 1002, count: 8 }]);
        assert.equal(await second, await joined);
        assert.equal(f.state.coupon, 8);
    });
}

test('a late shared reply cannot overwrite a newer explicit balance push', async () => {
    const f = fixture();
    const first = f.warehouse.getBag({ coalesce: true });
    f.now = 2000;
    observeBalance(f.state, 'coupon', 50, f.now);
    const second = f.warehouse.getBag({ coalesce: true });
    f.now = 3000;
    f.reply(0, [{ id: 1002, count: 30 }]);
    await Promise.all([first, second]);
    assert.equal(f.requests.length, 1);
    assert.equal(f.state.coupon, 50);
    assert.equal(f.state.balanceObservedAt.coupon, 2000);
});

test('shared replies record explicit zero but never invent absent asset balances', async () => {
    const f = fixture();
    const first = f.warehouse.getBag({ coalesce: true });
    const second = f.warehouse.getBag({ coalesce: true });
    f.reply(0, [{ id: 1002, count: 0 }, { id: 1005 }]);
    await Promise.all([first, second]);
    assert.equal(f.state.coupon, 0);
    assert.equal(f.state.balanceObservedAt.coupon, 1000);
    assert.equal(f.state.goldBean, 30);
    assert.equal(Object.hasOwn(f.state.balanceObservedAt, 'goldBean'), false);
    assert.equal(Object.hasOwn(f.state.balanceObservedAt, 'gold'), false);
});

test('unknown account identity never shares a readonly request', async () => {
    const f = fixture();
    f.state.gid = 0;
    const first = f.warehouse.getBag({ coalesce: true });
    const second = f.warehouse.getBag({ coalesce: true });
    assert.equal(f.requests.length, 2);
    f.reply(0);
    f.reply(1);
    await Promise.all([first, second]);
});
