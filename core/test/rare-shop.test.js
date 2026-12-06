const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const protobuf = require('protobufjs');
const { createRareShopService, validatePurchaseInput } = require('../src/services/rare-shop');

const root = new protobuf.Root().loadSync(path.join(__dirname, '../src/proto/rare-shop.proto'), { keepCase: true });
const types = Object.fromEntries(['RefreshShopInfoRequest', 'RefreshShopInfoReply', 'RefreshShopBuyRequest', 'RefreshShopBuyReply']
    .map(name => [name, root.lookupType(`gamepb.shoppb.${name}`)]));
const encode = (name, value) => Buffer.from(types[name].encode(types[name].fromObject(value)).finish());
const captured = '08021211080110e9a601180320e90728c0b8023803'
    + '1211080210a19d01180720e90728a09c013807'
    + '1211080310a89e01180720e90728a09c013807'
    + '1210080410999d01180720e90728d4613807'
    + '1a060801100118011a0b08021801220508ec07101e'
    + '220620808dd6d80630924e';
const rawGood = (overrides = {}) => ({ index: 1, item_id: 21353, item_count: 3, bought_count: 3, price_id: 1001, price: '40000', ...overrides });
const input = (overrides = {}) => ({ index: 1, count: 2, expected: { itemId: 21353, priceId: 1001, price: '40000' }, ...overrides });

function fixture({ good = rawGood(), buyError, buyReply, wrapped = false } = {}) {
    const calls = [];
    const service = createRareShopService({
        types,
        getItemById: id => ({ name: `物品${id}` }),
        getItemImageById: id => `/images/${id}.png`,
        sendMsgAsync: async (name, method, body) => {
            calls.push({ name, method, body });
            if (method === 'RefreshShopInfo') {
                const bytes = encode('RefreshShopInfoReply', { status: 2, goods_list: [good], rotation: { next_refresh_time: 1796572800 } });
                return wrapped ? { body: bytes } : bytes;
            }
            if (buyError) throw buyError;
            const bytes = encode('RefreshShopBuyReply', buyReply || {
                goods: rawGood({ item_count: 1 }), get_item: { id: 21353, count: 2 },
                cost_item: { id: 1001, count: '80000' }, rotation: { next_refresh_time: 1796572800 },
            });
            return wrapped ? { body: bytes } : bytes;
        },
    });
    return { service, calls };
}

test('rare protocol matches captured info and request bytes', async () => {
    assert.equal(encode('RefreshShopInfoRequest', { shop_id: 8 }).toString('hex'), '0808');
    assert.equal(encode('RefreshShopBuyRequest', { shop_id: 8, source: 1, index: 1, count: 4 }).toString('hex'), '0808100118012004');
    const service = createRareShopService({ types, sendMsgAsync: async () => Buffer.from(captured, 'hex'), getItemById: () => null, getItemImageById: () => '' });
    const result = await service.getRareShop();
    assert.equal(result.shopId, 8);
    assert.deepEqual(result.goods.map(row => [row.itemId, row.remaining, row.totalLimit, row.price]), [
        [21353, 3, 3, '40000'], [20129, 7, 7, '20000'], [20264, 7, 7, '20000'], [20121, 7, 7, '12500'],
    ]);
    assert.equal(result.nextRefreshTime, 1796572800);
    assert.equal(result.goods[0].priceName, '金币');
});

for (const wrapped of [false, true]) {
    test(`rare purchase rereads and checks confirmed item and actual cost (${wrapped ? 'wrapped' : 'buffer'})`, async () => {
        const { service, calls } = fixture({ wrapped });
        const result = await service.purchaseRareShop(input());
        assert.deepEqual(calls.map(row => row.method), ['RefreshShopInfo', 'RefreshShopBuy']);
        assert.equal(calls[0].name, 'gamepb.shoppb.ShopService');
        assert.equal(Number(types.RefreshShopBuyRequest.decode(calls[1].body).count), 2);
        assert.equal(result.status, 'confirmed');
        assert.equal(result.outcomeUnknown, false);
        assert.equal(result.item.count, 2);
        assert.equal(result.item.name, '物品21353');
        assert.equal(result.cost.count, '80000');
        assert.equal(result.goods.remaining, 1);
    });
}

test('rare requires expected item, currency, price and valid positive quantity before any read', async () => {
    const { service, calls } = fixture();
    for (const bad of [undefined, {}, input({ expected: undefined }), input({ count: 0 }), input({ count: 1000 }), input({ count: true }),
        input({ expected: { itemId: 21353, priceId: 1001 } }), input({ expected: { itemId: 21353, priceId: 1001, price: null } }),
        input({ expected: { itemId: 21353, priceId: 1001, price: 1.5 } }), input({ expected: { itemId: 21353, priceId: 1001, price: '9223372036854775808' } })]) {
        await assert.rejects(() => service.purchaseRareShop(bad), error => error.code === 'RARE_SHOP_INVALID_INPUT');
    }
    assert.equal(calls.length, 0);
    assert.equal(validatePurchaseInput(input({ expected: { itemId: 21353, priceId: 1001, price: 40000 } })).expected.price, '40000');
});

for (const changed of [{ item_id: 999 }, { price_id: 1004 }, { price: '40001' }, { index: 2 }]) {
    test(`rare refuses stale shelf ${JSON.stringify(changed)} without buy`, async () => {
        const { service, calls } = fixture({ good: rawGood(changed) });
        await assert.rejects(() => service.purchaseRareShop(input()), error => error.code === 'RARE_SHOP_SLOT_STALE');
        assert.deepEqual(calls.map(row => row.method), ['RefreshShopInfo']);
    });
}

for (const good of [rawGood({ item_count: 0 }), rawGood({ item_count: 1 }), rawGood({ bought_count: 1 })]) {
    test(`rare respects remaining stock and limit ${good.item_count}/${good.bought_count}`, async () => {
        const { service, calls } = fixture({ good });
        await assert.rejects(() => service.purchaseRareShop(input()), error => error.code === 'RARE_SHOP_STOCK_CHANGED');
        assert.equal(calls.length, 1);
    });
}

test('rare purchase write timeout and mismatched cost are unknown, sent once', async () => {
    for (const options of [
        { buyError: Object.assign(new Error('timeout'), { code: 'REQUEST_TIMEOUT' }) },
        { buyError: Object.assign(new Error('host timeout'), { code: 'WORKER_RPC_TIMEOUT', approved: true }) },
        { buyReply: { goods: rawGood({ item_count: 1 }), get_item: { id: 21353, count: 2 }, cost_item: { id: 1001, count: '70000' } } },
        { buyReply: { goods: rawGood({ item_id: 0 }), get_item: { id: 21353, count: 2 }, cost_item: { id: 1001, count: '80000' } } },
        { buyReply: { goods: rawGood({ item_count: 1 }), get_item: { id: 999, count: 2 }, cost_item: { id: 1001, count: '80000' } } },
    ]) {
        const { service, calls } = fixture(options);
        await assert.rejects(() => service.purchaseRareShop(input()), error => error.code === 'RARE_SHOP_OUTCOME_UNKNOWN' && error.outcomeUnknown);
        assert.equal(calls.filter(row => row.method === 'RefreshShopBuy').length, 1);
    }
});

test('rare game rejection and unapproved dispatch are known failures', async () => {
    for (const buyError of [new Error('RefreshShopBuy 错误: code=1050001 refused'), { code: 'WORKER_RPC_TIMEOUT', approved: false }]) {
        const { service } = fixture({ buyError });
        await assert.rejects(() => service.purchaseRareShop(input()), error => !error.outcomeUnknown
            && (error.code === 'RARE_SHOP_REJECTED' || error.code === 'RARE_SHOP_NOT_SENT'));
    }
});

test('rare totals use exact int64 arithmetic beyond JavaScript safe precision', async () => {
    const unit = '4503599627370497';
    const { service } = fixture({ good: rawGood({ price: unit }), buyReply: {
        goods: rawGood({ item_count: 1, price: unit }), get_item: { id: 21353, count: 2 }, cost_item: { id: 1001, count: '9007199254740994' },
    } });
    const result = await service.purchaseRareShop(input({ expected: { itemId: 21353, priceId: 1001, price: unit } }));
    assert.equal(result.cost.count, '9007199254740994');
});
