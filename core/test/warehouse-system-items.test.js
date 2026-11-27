'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('getBagDetail projects the four system items for the App', async () => {
    const path = require('node:path');
    const { loadProto, types } = require('../src/utils/proto');
    await loadProto();

    const warehousePath = require.resolve('../src/services/warehouse.js');
    const networkPath = require.resolve('../src/utils/network.js');
    const originalNetwork = require.cache[networkPath];
    const originalWarehouse = require.cache[warehousePath];

    const fakeNetwork = {
        getUserState: () => ({ userId: 1 }),
        sendMsgAsync: async () => {
            const BagReply = types.BagReply;
            const reply = BagReply.create({
                item_bag: {
                    items: [
                        { id: 1011, count: 7200, name: '普通化肥', interactionType: 'fertilizerbucket' },
                        { id: 1012, count: 5400, name: '有机化肥', interactionType: 'fertilizerbucket' },
                        { id: 3001, count: 300000, name: '普通收藏点' },
                        { id: 3002, count: 42, name: '典藏收藏点' },
                    ],
                },
            });
            return { body: BagReply.encode(reply).finish() };
        },
    };

    require.cache[networkPath] = { exports: fakeNetwork };
    delete require.cache[warehousePath];
    const warehouse = require(warehousePath);
    try {
        const detail = await warehouse.getBagDetail();
        assert.ok(Array.isArray(detail.systemItems), 'systemItems should be an array');
        const byId = new Map(detail.systemItems.map((row) => [row.id, row]));
        assert.ok(byId.has(1011), '普通化肥 present');
        assert.ok(byId.has(1012), '有机化肥 present');
        assert.ok(byId.has(3001), '普通收藏点 present');
        assert.ok(byId.has(3002), '典藏收藏点 present');
        assert.equal(byId.get(1011).count, 7200);
        assert.equal(byId.get(1011).interactionType, 'fertilizerbucket');
        assert.ok(/小时$/.test(byId.get(1011).hoursText), '化肥 hoursText should be present');
        assert.equal(byId.get(3001).count, 300000, '收藏点保留大整数');
        assert.equal(byId.get(3002).count, 42);
        assert.equal(byId.get(3001).hoursText, '', '收藏点无 hoursText');
    } finally {
        if (originalNetwork) require.cache[networkPath] = originalNetwork;
        else delete require.cache[networkPath];
        if (originalWarehouse) require.cache[warehousePath] = originalWarehouse;
        else delete require.cache[warehousePath];
    }
});