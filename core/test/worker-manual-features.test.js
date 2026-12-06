'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { workerApiError, serializeWorkerError, restoreWorkerError } = require('../src/utils/worker-api-error');
const { getApiTimeoutMs } = require('../src/runtime/worker-api-timeouts');
const { loadProto, types } = require('../src/utils/proto');
const { CLOSE_FRIEND_PROTO_TYPES } = require('../src/services/close-friend');

const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const sceneStart = source.indexOf('async function handleApiCallInScene(msg)');
const sceneEnd = source.indexOf('// ==================== 每日礼包总览', sceneStart);
assert.ok(sceneStart >= 0 && sceneEnd > sceneStart);

const calls = [
    ['redeemGiftCode', ['Example'], '../services/giftcode'],
    ['getRareShop', [], '../services/rare-shop'],
    ['purchaseRareShop', [{ index: 2 }], '../services/rare-shop'],
    ['getCloseFriends', [{ force: true }], '../services/close-friend'],
    ['operateCloseFriend', ['remark', { gid: '123', remark: 'test' }], '../services/close-friend'],
    ['getFarmInteractionItems', [{ gid: '123' }], '../services/farm-interaction-items'],
    ['operateFarmInteractionItem', ['place', { itemId: '6002' }], '../services/farm-interaction-items'],
];

function sceneHarness(online) {
    const responses = [];
    const dispatches = [];
    const context = {
        loginReady: online,
        serializeWorkerError,
        classifyError: () => ({ errorType: 'test' }),
        sendToMaster: value => responses.push(value),
        require: name => new Proxy({}, {
            get: (_, method) => async (...args) => {
                dispatches.push({ name, method, args });
                return { confirmed: true };
            },
        }),
    };
    vm.createContext(context);
    vm.runInContext(source.slice(sceneStart, sceneEnd), context);
    return { context, responses, dispatches };
}

for (const [method, args, service] of calls) {
    test(`${method} dispatches only while the selected worker remains online`, async () => {
        const offline = sceneHarness(false);
        await offline.context.handleApiCallInScene({ id: 1, method, args });
        assert.equal(offline.dispatches.length, 0);
        assert.equal(offline.responses[0].errorDetails.code, 'ACCOUNT_OFFLINE');
        assert.equal(offline.responses[0].errorDetails.outcomeUnknown, false);
        const online = sceneHarness(true);
        await online.context.handleApiCallInScene({ id: 2, method, args });
        assert.equal(online.dispatches.length, 1);
        assert.equal(online.dispatches[0].name, service);
        assert.equal(online.dispatches[0].method, method);
        assert.equal(online.responses[0].error, null);
        assert.equal(online.responses[0].result.confirmed, true);
    });
}

test('worker deadlines distinguish reads from submitted writes and retain refusal metadata through IPC', () => {
    for (const [method] of calls) {
        const mutation = ['redeemGiftCode', 'purchaseRareShop', 'operateCloseFriend', 'operateFarmInteractionItem'].includes(method);
        const timeout = workerApiError(method, getApiTimeoutMs(method, false), 'fixture');
        assert.equal(timeout.outcomeUnknown === true, mutation);
        assert.ok(timeout.timeoutMs >= 60000);
    }
    const refused = Object.assign(new Error('refused'), {
        code: 1048006, serverCode: 1048006, outcomeUnknown: false, rateLimited: true, args: ['private'], token: 'private',
    });
    const restored = restoreWorkerError(refused.message, serializeWorkerError(refused));
    assert.equal(restored.code, 1048006);
    assert.equal(restored.serverCode, 1048006);
    assert.equal(restored.outcomeUnknown, false);
    assert.equal(restored.rateLimited, true);
    assert.equal(restored.args, undefined);
    assert.equal(restored.token, undefined);
});

test('the production protobuf loader registers every new manual-feature message without replacing legacy shop types', async () => {
    await loadProto();
    for (const name of ['GiftCodeRedeemRequest', 'RefreshShopInfoRequest', 'RefreshShopInfoReply',
        'RefreshShopBuyRequest', 'RefreshShopBuyReply', ...CLOSE_FRIEND_PROTO_TYPES]) {
        assert.equal(typeof types[name]?.encode, 'function', name);
    }
    assert.equal(types.FarmingReply.fields.social_event_rewards.id, 4);
    assert.equal(typeof types.ShopInfoReply?.decode, 'function');
});

test('warehouse rejects a whole mixed batch before any generic item use and preserves the legacy firework path', async () => {
    const warehouseSource = fs.readFileSync(path.join(__dirname, '../src/services/warehouse.js'), 'utf8');
    const guardStart = warehouseSource.indexOf('function assertGeneralItemUse(itemId)');
    const guardEnd = warehouseSource.indexOf('/** 给使用回包', guardStart);
    const batchStart = warehouseSource.indexOf('async function batchUseItems(entries)');
    const batchEnd = warehouseSource.indexOf('// ---- 数据解析 ----', batchStart);
    assert.ok(guardStart >= 0 && guardEnd > guardStart && batchStart > guardEnd && batchEnd > batchStart);
    const uses = [];
    const fixtures = new Map([
        [6002, { id: 6002, type: 23, can_use: 1, interaction_type: '', desc: '放置到好友农场' }],
        [6001, { id: 6001, type: 23, can_use: 1, interaction_type: '', desc: '放置到自己的农场' }],
    ]);
    const context = {
        require: name => {
            assert.equal(name, './farm-interaction-items');
            return require('../src/services/farm-interaction-items');
        },
        getItemById: id => fixtures.get(id), toNum: Number, toLong: value => value,
        FIREWORK_ITEM_ID: 6001, useFirework: async () => uses.push('firework'),
        useBagItem: async (...args) => { uses.push(args); return {}; },
        describeUseReply: value => value,
        types: { BatchUseRequest: { create: value => value, encode: value => ({ finish: () => value }) },
            BatchUseReply: { decode: value => value } },
        sendMsgAsync: async (...args) => { uses.push(args); return { body: {} }; },
    };
    vm.createContext(context);
    vm.runInContext(`${warehouseSource.slice(guardStart, guardEnd)}\n${warehouseSource.slice(batchStart, batchEnd)}`, context);
    await assert.rejects(context.batchUseItems([{ itemId: 100003 }, { itemId: 6002 }]), error => error.code === 'FARM_ITEM_VALIDATION' && error.outcomeUnknown === false);
    await assert.rejects(context.useItem(6002), error => error.code === 'FARM_ITEM_VALIDATION');
    assert.deepEqual(uses, []);
    await context.useItem(6001);
    assert.deepEqual(uses, ['firework']);
    await context.batchUseItems([{ itemId: 100003 }]);
    assert.equal(uses[1][1], 'BatchUse');
});
