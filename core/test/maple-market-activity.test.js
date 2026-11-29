const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { SWEET_POTATO_WINDOW } = require('../src/config/sweet-potato');
const proto = require('../src/utils/proto');

// Fresh service closure, retaining host prototypes for strict receipt assertions.
function freshService() {
    const filename = require.resolve('../src/services/sweet-potato');
    const isolated = { exports: {} };
    const source = require('node:fs').readFileSync(filename, 'utf8');
    vm.runInThisContext('(function(require, module, exports) {' + source + '\n})', { filename })(createRequire(filename), isolated, isolated.exports);
    return isolated.exports;
}

const { startTime, endTime } = SWEET_POTATO_WINDOW;
const ACTIVITY_ID = 2026111708;
const GROUP_ID = 2026111707;
const SERVICE = 'gamepb.activitypb.ActivityService';
const activity = { id: ACTIVITY_ID, visible: true, start_time: startTime, end_time: endTime };

test('maple market cmd98 field198 keeps price/shop receipt separate from dated boost state', async () => {
    await proto.loadProto();
    const requestType = proto.getRoot().lookupType('gamepb.activitypb.MapleMarketOperateRequest');
    assert.equal(requestType.fields.maple_market_share_boost.id, 198);
    assert.equal(requestType.fields.maple_market_share_boost.resolvedType.name, 'MapleMarketShareBoostReq');
    assert.equal(requestType.fields.maple_market_share, undefined);
    const body = requestType.encode({ id: ACTIVITY_ID, cmd: 98, maple_market_share_boost: {} }).finish();
    assert.equal(Buffer.from(body).toString('hex'), '08dc8590c6071062b20c00');
    const request = requestType.decode(body);
    assert.equal(Number(request.id), ACTIVITY_ID);
    assert.equal(Number(request.cmd), 98);
    assert.ok(Object.hasOwn(request, 'maple_market_share_boost'));

    const type = proto.getRoot().lookupType('gamepb.activitypb.MapleMarketShareBoostRsp');
    assert.deepEqual(Object.keys(type.fields).sort(), ['field_3', 'field_5', 'field_6', 'price', 'seed', 'shop']);
    // Literal wire: seed1={20307,5}, price2=102, unknown3=7,
    // shop4={gid1=100,key2="k"}, unknown5=11200, unknown6=1.
    const reply = type.decode(Buffer.from('0a0608d39e011005106618072205086412016b28c0573001', 'hex'));
    assert.equal(Number(reply.seed.id), 20307);
    assert.equal(Number(reply.seed.count), 5);
    assert.equal(Number(reply.price), 102);
    assert.equal(Number(reply.field_3), 7);
    assert.equal(Number(reply.shop.gid), 100);
    assert.equal(reply.shop.share_key, 'k');
    assert.equal(Number(reply.field_5), 11200);
    assert.equal(Number(reply.field_6), 1);
    assert.equal(reply.boost_value, undefined);
    assert.equal(reply.final_price, undefined);
});

test('sweet potato progress uses action numbers without permission gates or invented rate/count', async () => {
    await proto.loadProto();
    const type = proto.getRoot().lookupType('gamepb.activitypb.SweetPotatoState');
    // Slot4 is {1:1,2:0,3:0}; slot7=10000 is capacity.
    const state = type.decode(Buffer.from('0a0012002206080110001800285138904e', 'hex'));
    const service = freshService();
    assert.deepEqual(service.normalizeSweetPotato({ activity, sweet_potato: state }, startTime), {
        active: true, settlement: false,
        startTime: startTime * 1000, endTime: endTime * 1000, phase: 'active',
        seedClaimed: false, canClaimSeed: true, shared: false, shareClaimed: false, shareAt: 0, canShare: true,
        boost: 0, commission: 0, commissionCount: 0, purchaseLogUnread: false,
        coins: 0, capacity: 10000, priceRateBp: 0, price: 81,
    });
    assert.equal(service.normalizeSweetPotato({ activity, sweet_potato: state }, endTime + 1).phase, 'ended');
    assert.equal(service.normalizeSweetPotato({
        activity: { ...activity, start_time: startTime + 60, end_time: endTime + 60 }, sweet_potato: state,
    }, startTime).phase, 'upcoming');
    assert.equal(service.normalizeSweetPotato({
        activity: { ...activity, settle_start_time: startTime }, sweet_potato: state,
    }, startTime).phase, 'settlement');
    const claimed = service.normalizeSweetPotato({ activity, sweet_potato: { ...state, claims: { shared: true } } }, startTime);
    assert.equal(claimed.shared, false, 'cmd98 claim alone cannot prove a daily boost');
    assert.equal(claimed.shareClaimed, true);
    assert.equal(claimed.canShare, true, 'claim without a dated boost must allow report repair');
});

test('share confirms fresh dated state rather than cmd98 price or unknown receipt fields', async t => {
    await proto.loadProto();
    const { types } = proto;
    t.mock.method(Date, 'now', () => startTime * 1000);
    const network = require('../src/utils/network');
    const share = require('../src/services/share');
    t.mock.method(network, 'isConnected', () => true);
    t.mock.method(network, 'getUserState', () => ({ gid: 100 }));
    let state = { claims: {}, coins: 10, base_price: 100, capacity: 10000, actions: { field_1: 1, field_2: 0, field_3: 0 } };
    const calls = [];
    t.mock.method(network, 'sendMsgAsync', async (service, method, request) => {
        assert.equal(service, SERVICE);
        calls.push(method);
        if (method === 'GetGroup') return { body: types.ActivityGetGroupReply.encode({ group: {
            activity: { id: GROUP_ID }, children: [{ activity, sweet_potato: state }],
        } }).finish() };
        const decoded = types.MapleMarketOperateRequest.decode(request);
        assert.equal(Number(decoded.id), ACTIVITY_ID);
        assert.equal(Number(decoded.cmd), 98);
        assert.ok(Object.hasOwn(decoded, 'maple_market_share_boost'));
        state = { ...state, claims: { shared: true } };
        return { body: types.ActivityOperateReply.encode({
            id: ACTIVITY_ID, cmd: 98, group: { activity, sweet_potato: state },
            maple_market_share_boost: { seed: { id: 20307, count: 3 }, price: 115, field_3: 900, shop: { gid: 100, share_key: 'test' } },
        }).finish() };
    });
    const reports = [];
    t.mock.method(share, 'checkCanShare', async () => { calls.push('CheckCanShare'); return { can_share: true }; });
    t.mock.method(share, 'reportActivityShare', async (...args) => {
        calls.push('ReportShare'); reports.push(args);
        state = { ...state, share: { bonus: 15, timestamp: startTime }, bonus_price: 15 };
    });
    const service = freshService();
    assert.deepEqual(await service.operateSweetPotato('share'), {
        ok: true, changed: true, boost: 15, finalPrice: 115, priceRateBp: 0,
        seed: { id: 20307, count: 3, name: '红薯种子' }, price: 115,
        shareReported: true, shareReportError: '', message: '分享暴击成功，收购价 +15 福气币',
    });
    assert.deepEqual(calls, ['GetGroup', 'Operate', 'CheckCanShare', 'ReportShare', 'GetGroup']);
    assert.deepEqual(reports, [[28, 2017]]);
    assert.deepEqual(await service.operateSweetPotato('share'), { ok: true, changed: false, message: '今日分享暴击已触发' });
    assert.equal(calls.filter(method => method === 'Operate').length, 1);
    assert.equal(reports.length, 1);
});

test('trade returns quote, balance and exchange details with existing guards', async t => {
    await proto.loadProto();
    const { types } = proto;
    let clock = startTime * 1000;
    t.mock.method(Date, 'now', () => clock);
    const network = require('../src/utils/network');
    const warehouse = require('../src/services/warehouse');
    t.mock.method(network, 'isConnected', () => true);
    t.mock.method(network, 'getUserState', () => ({ gid: 100 }));
    t.mock.method(warehouse, 'getBag', async () => ({ items: [{ id: 1032, count: 40 }] }));
    let balance = 100, commission = 10, purchases = 2, corrupt = null;
    const writes = [];
    const nodeState = () => ({ claims: {}, coins: balance, bonus_price: 19, capacity: 10000,
        actions: { field_1: 1, field_2: 0, field_3: 0 }, pending_commission_coin: commission, commission_flag: commission ? 1 : 0 });
    t.mock.method(network, 'sendMsgAsync', async (service, method, request) => {
        assert.equal(service, SERVICE);
        if (method === 'GetGroup') return { body: types.ActivityGetGroupReply.encode({ group: {
            activity: { id: GROUP_ID }, children: [{ activity, sweet_potato: nodeState() }],
        } }).finish() };
        const decoded = types.MapleMarketOperateRequest.decode(request);
        const cmd = Number(decoded.cmd);
        let field, result;
        if (cmd === 92) {
            field = 'maple_market_get_shop';
            result = { shop: { base_price: 81, boost_value: 19, owner: { gid: Number(decoded[field].target_gid) }, remain_quota: 1 }, can_sell: true };
        } else if (cmd === 97) {
            field = 'maple_market_get_goods_list';
            result = { goods: [{ goods_id: 1, activity_coin_price: 80, limit_type: 2, limit_times: 3, exchanged: purchases }], activity_coin: balance };
        } else if (cmd === 95) {
            field = 'maple_market_get_purchase_log';
            result = { records: [
                { timestamp: startTime, sold_count: 1, income: 100, commission: 5, seller_gid: 251, seller_name: '好友A', seller_avatar: 'avatar.png', seller_level: 2 },
                { timestamp: startTime + 5, sold_count: 2, income: 200, commission: 10, seller_gid: 250 },
            ] };
        } else if (cmd === 93) {
            writes.push(cmd); field = 'maple_market_sell'; balance += 100;
            result = { sold_count: 1, final_price: corrupt === 'sell' ? 99 : 100, activity_coin_income: 100, remain_quota: 0, activity_coin: balance };
        } else if (cmd === 96) {
            writes.push(cmd); field = 'maple_market_exchange'; balance -= 80; purchases++;
            result = { activity_coin_cost: 80, activity_coin: balance, exchange_count: 1, exchanged: purchases,
                items: [{ id: 204013, count: corrupt === 'exchange' ? 2 : 1 }] };
        } else {
            assert.equal(cmd, 99);
            assert.ok(Object.hasOwn(decoded, 'maple_market_claim_commission'));
            assert.equal(Buffer.from(request).toString('hex'), '08dc8590c6071063ba0c00');
            writes.push(cmd); field = 'maple_market_claim_commission';
            const claimed = commission; balance += claimed; commission = 0;
            result = { claimed_coin: claimed, claimed_count: 1, activity_coin: corrupt === 'commission' ? balance + 7 : balance };
        }
        return { body: types.ActivityOperateReply.encode({ id: ACTIVITY_ID, cmd,
            group: { activity, sweet_potato: nodeState() }, [field]: result }).finish() };
    });
    const service = freshService(), operate = service.operateSweetPotato;
    const records = (await operate('records')).records;
    assert.deepEqual(records.map(row => row.sellerGid), [250, 251]);
    assert.equal(records[0].timestamp, (startTime + 5) * 1000);
    assert.equal(records[0].sellerName, 'GID:250');
    assert.equal(records[0].sellerAvatar, '');
    assert.equal(records[1].sellerName, '好友A');
    assert.equal(records[1].sellerAvatar, 'avatar.png');
    const snapshot = await service.getSweetPotatoActivity();
    assert.equal(snapshot.priceRateBp, 0);
    assert.equal(snapshot.quote.priceRateBp, 0);
    assert.equal(snapshot.quote.unitPrice, 100);
    assert.equal(snapshot.offers.length, 1);
    assert.ok(String(snapshot.offers[0].description || '').trim());
    assert.ok(String(snapshot.offers[0].items[0].description || '').trim());
    await assert.rejects(operate('sell', { gid: 300, count: 1, expectedUnitPrice: 100 }), /仅支持向自家/);
    for (const action of ['quotes', 'siteQuotes', 'siteSell']) await assert.rejects(operate(action), /无法执行/);
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 81 }), /收购价/);
    await assert.rejects(operate('exchange', { goodsId: 999, count: 1, expectedUnitPrice: 1 }), /暂不可兑换/);
    await assert.rejects(operate('exchange', { goodsId: 1, count: 2, expectedUnitPrice: 80 }), /限购/);
    const saved = balance; balance = 10;
    await assert.rejects(operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 }), /福气币不足/);
    balance = saved;
    assert.deepEqual(writes, []);
    assert.deepEqual(await operate('commission'), { ok: true, changed: true, claimedCoin: 10, claimedCount: 1, coinBalance: 110, message: '已领取 10 福气币' });
    assert.deepEqual(await operate('sell', { gid: 100, count: 1, expectedUnitPrice: 100 }), {
        ok: true, changed: true, sold: 1, unitPrice: 100, income: 100, coinBalance: 210, remainingQuota: null, quotaCap: 0,
        message: '已出售 1 个蜜薯，获得 100 福气币',
    });
    const exchange = await operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 });
    assert.equal(exchange.changed, true); assert.equal(exchange.goodsId, 1); assert.equal(exchange.count, 1);
    assert.equal(exchange.cost, 80); assert.equal(exchange.coinBalance, 130); assert.equal(exchange.remaining, 0);
    assert.equal(exchange.items.length, 1); assert.equal(exchange.items[0].id, 204013); assert.equal(exchange.items[0].count, 1);
    assert.ok(exchange.items[0].name); assert.ok(exchange.items[0].image);
    assert.deepEqual(writes, [99, 93, 96]);
    corrupt = 'sell';
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 100 }), /出售结果待核对/);
    clock += 300_001; corrupt = 'exchange'; purchases = 2;
    await assert.rejects(operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 }), /兑换结果待核对/);
    clock += 300_001; corrupt = 'commission'; commission = 5;
    await assert.rejects(operate('commission'), /提成领取结果待核对/);
});
