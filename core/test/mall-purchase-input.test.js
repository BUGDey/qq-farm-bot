'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '../src/services/mall.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function fixture() {
    const f = {
        calls: 0, encodes: 0, bridgeCalls: 0,
        reply: { goods_id: 9, count: 1, reward_info: Buffer.alloc(0), result: Buffer.alloc(0) },
    };
    const modules = {
        'node:buffer': { Buffer },
        '../utils/network': {
            getUserState: () => ({}),
            sendMsgAsync: async (service, method) => {
                assert.equal(service, 'gamepb.mallpb.MallService');
                assert.equal(method, 'Purchase');
                f.calls++;
                if (f.error) throw f.error;
                return { body: Buffer.alloc(0) };
            },
        },
        '../utils/proto': { types: {
            PurchaseRequest: {
                create: value => { f.input = value; return value; },
                encode: () => { f.encodes++; return { finish: () => Buffer.alloc(0) }; },
            },
            PurchaseResponse: { decode: () => f.reply },
        } },
        '../utils/utils': { toNum: Number, log: () => {}, sleep: async () => {} },
        '../plugins/worker-host-bridge': { callApiMethod: async () => {
            f.bridgeCalls++;
            return { found: true };
        } },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, {
        module, exports: module.exports, Buffer,
        require: id => {
            assert.ok(Object.hasOwn(modules, id), `Unexpected dependency: ${id}`);
            return modules[id];
        },
    }, { filename: sourcePath });
    f.mall = module.exports;
    return f;
}

test('mall purchase accepts integers and preserves replies without a success field', async () => {
    const f = fixture();
    const reply = await f.mall.purchaseMallGoods(9, 2);
    assert.equal(reply, f.reply);
    assert.equal(Object.hasOwn(reply, 'success'), false);
    assert.equal(f.input.goods_id, 9);
    assert.equal(f.input.count, 2);
    assert.equal(f.calls, 1);
    assert.equal(f.encodes, 1);
});

test('mall purchase accepts decimal strings without treating zero as a default', async () => {
    const f = fixture();
    await f.mall.purchaseMallGoods(' 009 ', '02');
    assert.equal(f.input.goods_id, 9);
    assert.equal(f.input.count, 2);
    assert.equal(f.calls, 1);
    await assert.rejects(f.mall.purchaseMallGoods('9', '0'), error => error.code === 'MALL_INVALID_INPUT');
    assert.equal(f.calls, 1);
});

test('mall purchase retains the omitted and undefined count default', async () => {
    const f = fixture();
    await f.mall.purchaseMallGoods(9);
    assert.equal(f.input.count, 1);
    await f.mall.purchaseMallGoods(9, undefined);
    assert.equal(f.input.count, 1);
    assert.equal(f.calls, 2);
});

const invalidValues = [
    null, true, false, '', ' ', '\t', 0, -1, 1.5, NaN, Infinity, -Infinity,
    '0', '-1', '1.5', '1e2', '0x10', '+1', 'not-a-number',
    Number.MAX_SAFE_INTEGER + 1, '9007199254740992', 2147483648, '2147483648',
    [], [1], {}, { toString: () => '9' }, { valueOf: () => 9 }, new Number(9), 9n, Symbol('9'),
];

test('invalid mall goods IDs fail before encoding, RPC or share fallback', async () => {
    const f = fixture();
    for (const value of [...invalidValues, undefined]) {
        await assert.rejects(f.mall.purchaseMallGoods(value, 1), error =>
            error.code === 'MALL_INVALID_INPUT' && error.outcomeUnknown === false);
    }
    assert.equal(f.encodes, 0);
    assert.equal(f.calls, 0);
    assert.equal(f.bridgeCalls, 0);
});

test('invalid mall counts fail before encoding, RPC or share fallback', async () => {
    const f = fixture();
    for (const value of invalidValues) {
        await assert.rejects(f.mall.purchaseMallGoods(9, value), error =>
            error.code === 'MALL_INVALID_INPUT' && error.outcomeUnknown === false);
    }
    assert.equal(f.encodes, 0);
    assert.equal(f.calls, 0);
    assert.equal(f.bridgeCalls, 0);
});

test('mall purchase keeps valid int32 values instead of wrapping larger integers', async () => {
    const f = fixture();
    await f.mall.purchaseMallGoods(2147483647, '2147483647');
    assert.equal(f.input.goods_id, 2147483647);
    assert.equal(f.input.count, 2147483647);
    assert.equal(f.calls, 1);
});

test('mobile share-required purchase remains one RPC without a share bridge call', async () => {
    const f = fixture();
    f.error = new Error('103012 你还没有完成分享！');
    await assert.rejects(f.mall.purchaseMallGoods(9, 1, { allowShareFallback: false }), error =>
        error.errorType === 'share_required' && error.code === '103012');
    assert.equal(f.calls, 1);
    assert.equal(f.bridgeCalls, 0);
});

test('unrelated purchase failures propagate unchanged without retries', async () => {
    const f = fixture();
    const error = Object.assign(new Error('offline fixture timeout'), { code: 'TIMEOUT', outcomeUnknown: true });
    f.error = error;
    await assert.rejects(f.mall.purchaseMallGoods(9, 1), actual => actual === error);
    assert.equal(f.calls, 1);
    assert.equal(f.bridgeCalls, 0);
});
