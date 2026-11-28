const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createRequire } = require('node:module');
// Fresh service closure, retaining host prototypes for strict receipt assertions.
function loadService() {
    const filename = require.resolve('../src/services/sweet-potato');
    const isolated = { exports: {} };
    const source = require('node:fs').readFileSync(filename, 'utf8');
    vm.runInThisContext('(function(require, module, exports) {' + source + '\n})', { filename })(createRequire(filename), isolated, isolated.exports);
    return isolated.exports;
}

const { SWEET_POTATO_WINDOW } = require('../src/config/sweet-potato');
const proto = require('../src/utils/proto');

const { startTime, endTime } = SWEET_POTATO_WINDOW;
const ACTIVITY_ID = 2026111708;
const GROUP_ID = 2026111707;
const SERVICE = 'gamepb.activitypb.ActivityService';
const SHARE_CMD = 98;
const activity = { id: ACTIVITY_ID, visible: true, start_time: startTime, end_time: endTime };

function freshService() {
    const modulePath = require.resolve('../src/services/sweet-potato');
    return loadService();
}

test('maple market operates share boost through proto field 198', async () => {
    await proto.loadProto();
    const { types, getRoot } = proto;
    const requestType = getRoot().lookupType('gamepb.activitypb.MapleMarketOperateRequest');
    const field = requestType.fields.maple_market_share_boost;
    assert.equal(field.id, 198);
    assert.equal(field.name, 'maple_market_share_boost');
    assert.equal(field.resolvedType.name, 'MapleMarketShareBoostReq');
    assert.equal(requestType.fields.maple_market_share, undefined);
    assert.throws(() => getRoot().lookupType('gamepb.activitypb.MapleMarketShareRsp'), /no such type/);

    const body = requestType.encode({ id: ACTIVITY_ID, cmd: SHARE_CMD, maple_market_share_boost: {} }).finish();
    assert.equal(Buffer.from(body).toString('hex'), '08dc8590c6071062b20c00');
    const request = requestType.decode(body);
    assert.equal(Number(request.id), ACTIVITY_ID);
    assert.equal(Number(request.cmd), SHARE_CMD);
    assert.ok(Object.hasOwn(request, 'maple_market_share_boost'));
    assert.ok(!Object.hasOwn(request, 'maple_market_share'));

    const boostType = getRoot().lookupType('gamepb.activitypb.MapleMarketShareBoostRsp');
    assert.deepEqual(Object.keys(boostType.fields).sort(),
        ['boost_value', 'boosted', 'final_price', 'price_rate_bp', 'seed']);
    const reply = types.ActivityOperateReply.decode(types.ActivityOperateReply.encode({
        id: ACTIVITY_ID,
        cmd: SHARE_CMD,
        group: {
            activity,
            sweet_potato: {
                claims: { shared: true }, coins: 1200, base_price: 90, bonus_price: 12, price_rate_bp: 11200,
            },
        },
        maple_market_share_boost: {
            seed: { id: 20307, count: 5 },
            boost_value: 12, final_price: 102, price_rate_bp: 11200, boosted: true,
        },
    }).finish());
    assert.equal(reply.cmd, SHARE_CMD);
    assert.equal(Number(reply.maple_market_share_boost.seed.id), 20307);
    assert.equal(Number(reply.maple_market_share_boost.seed.count), 5);
    assert.equal(Number(reply.maple_market_share_boost.boost_value), 12);
    assert.equal(Number(reply.maple_market_share_boost.final_price), 102);
    assert.equal(Number(reply.maple_market_share_boost.price_rate_bp), 11200);
    assert.equal(reply.maple_market_share_boost.boosted, true);
    assert.equal(Number(reply.group.sweet_potato.price_rate_bp), 11200);
    assert.equal(reply.group.sweet_potato.claims.shared, true);
});

test('sweet potato progress exposes price rate, activity timestamps and phase', async () => {
    await proto.loadProto();
    const stateType = proto.getRoot().lookupType('gamepb.activitypb.SweetPotatoState');
    const state = stateType.decode(Buffer.from('0a001200220408011801285138904e', 'hex'));
    const service = freshService();

    assert.deepEqual(service.normalizeSweetPotato({ activity, sweet_potato: state }, startTime), {
        active: true, settlement: false,
        startTime: startTime * 1000, endTime: endTime * 1000, phase: 'active',
        seedClaimed: false, canClaimSeed: true, shared: false, canShare: true,
        boost: 0, commission: 0, commissionCount: 0, purchaseLogUnread: false,
        coins: 0, priceRateBp: 10000, price: 81,
    });
    assert.equal(service.normalizeSweetPotato({ activity, sweet_potato: state }, endTime + 1).phase, 'ended');
    assert.equal(service.normalizeSweetPotato({
        activity: { ...activity, start_time: startTime + 60, end_time: endTime + 60 }, sweet_potato: state,
    }, startTime).phase, 'upcoming');
    assert.equal(service.normalizeSweetPotato({
        activity: { ...activity, settle_start_time: startTime }, sweet_potato: state,
    }, startTime).phase, 'settlement');
    assert.equal(service.normalizeSweetPotato({
        activity, sweet_potato: { ...state, claims: { shared: true }, red_dots: { share_unclaimed: true } },
    }, startTime).canShare, false);
    assert.equal(service.normalizeSweetPotato({
        activity, sweet_potato: { ...state, claims: {}, red_dots: { share_unclaimed: false } },
    }, startTime).canShare, false);
    assert.equal(service.normalizeSweetPotato({
        activity, sweet_potato: { ...state, claims: { shared: true }, red_dots: { share_unclaimed: false } },
    }, startTime).canShare, false);
});

test('share boost validates availability, daily state and server result', async t => {
    await proto.loadProto();
    const { types } = proto;
    let clock = startTime * 1000;
    t.mock.method(Date, 'now', () => clock);
    const network = require('../src/utils/network');
    t.mock.method(network, 'isConnected', () => true);
    t.mock.method(network, 'getUserState', () => ({ gid: 100 }));

    let settleTime = 0;
    let state = { claims: {}, coins: 10, base_price: 100, price_rate_bp: 10000, red_dots: { share_unclaimed: true } };
    let returned;
    let shouldReport = true;
    const writes = [];
    t.mock.method(network, 'sendMsgAsync', async (service, method, request) => {
        assert.equal(service, SERVICE);
        if (method === 'GetGroup') {
            return { body: types.ActivityGetGroupReply.encode({ group: {
                activity: { id: GROUP_ID },
                children: [{ activity: { ...activity, settle_start_time: settleTime }, sweet_potato: state }],
            } }).finish() };
        }
        const decoded = types.MapleMarketOperateRequest.decode(request);
        assert.equal(Number(decoded.id), ACTIVITY_ID);
        assert.equal(Number(decoded.cmd), SHARE_CMD);
        assert.ok(Object.hasOwn(decoded, 'maple_market_share_boost'));
        writes.push(Number(decoded.cmd));
        return { body: types.ActivityOperateReply.encode({
            id: ACTIVITY_ID, cmd: SHARE_CMD,
            group: { activity, sweet_potato: returned.sweets },
            maple_market_share_boost: returned.result,
        }).finish() };
    });

    const share = require('../src/services/share');
    const original = { checkCanShare: share.checkCanShare, reportActivityShare: share.reportActivityShare };
    const reports = [];
    share.checkCanShare = async () => {
        if (shouldReport === 'throw-check') throw new Error('share center unavailable');
        return { can_share: shouldReport === true || shouldReport === 'throw' };
    };
    share.reportActivityShare = async (source, scene) => {
        if (shouldReport === 'throw') throw new Error('report failed');
        reports.push([source, scene]);
    };
    t.after(() => {
        share.checkCanShare = original.checkCanShare;
        share.reportActivityShare = original.reportActivityShare;
    });

    const { operateSweetPotato } = freshService();

    state = { claims: {}, coins: 10, base_price: 100, price_rate_bp: 10000, red_dots: { share_unclaimed: false } };
    assert.deepEqual(await operateSweetPotato('share'),
        { ok: true, changed: false, message: '当前不可触发分享暴击' });
    state = { claims: { shared: true }, coins: 10, base_price: 100, price_rate_bp: 10000, red_dots: { share_unclaimed: true } };
    assert.deepEqual(await operateSweetPotato('share'),
        { ok: true, changed: false, message: '今日分享暴击已触发' });
    assert.deepEqual(writes, []);

    settleTime = startTime;
    state = { claims: {}, coins: 10, base_price: 100, price_rate_bp: 10000, red_dots: { share_unclaimed: true } };
    await assert.rejects(operateSweetPotato('share'), /以薯换福当前不可用/);
    settleTime = 0;

    returned = {
        result: { seed: { id: 20307, count: 3 }, boost_value: 15, final_price: 115, price_rate_bp: 11500, boosted: true },
        sweets: {
            claims: { shared: true }, coins: 10, base_price: 100, bonus_price: 15, price_rate_bp: 11500,
        },
    };
    assert.deepEqual(await operateSweetPotato('share'), {
        ok: true, changed: true, boost: 15, finalPrice: 115, priceRateBp: 11500,
        seed: { id: 20307, count: 3, name: '红薯种子' }, price: 115,
        shareReported: true, shareReportError: '',
        message: '分享暴击成功，收购价 +15 福气币',
    });
    assert.deepEqual(writes, [SHARE_CMD]);
    assert.deepEqual(reports, [[28, 2017]]);

    returned = { result: { ...returned.result, boost_value: 0 }, sweets: returned.sweets };
    await assert.rejects(operateSweetPotato('share'), /分享暴击结果待核对/);
    returned = { result: { ...returned.result, boost_value: 15 }, sweets: { ...returned.sweets, claims: {} } };
    await assert.rejects(operateSweetPotato('share'), /分享暴击结果待核对/);
    returned = {
        result: { ...returned.result, boost_value: 15, final_price: 0 },
        sweets: { ...returned.sweets, claims: { shared: true } },
    };
    await assert.rejects(operateSweetPotato('share'), /分享暴击结果待核对/);
    // 回执不下发 price_rate_bp 时用状态值兜底，不因此判定失败。
    returned = {
        result: { ...returned.result, final_price: 115, price_rate_bp: 0 },
        sweets: { ...returned.sweets, claims: { shared: true } },
    };
    shouldReport = false;
    assert.equal((await operateSweetPotato('share')).priceRateBp, 11500);
    shouldReport = true;
    assert.equal(writes.length, 5);
    // cmd98 与 ShareService 是完整序列；异常业务状态只在上报后再读分组核对，仍不能误报成功。
    assert.deepEqual(reports, Array.from({ length: 4 }, () => [28, 2017]));
    const reportCount = reports.length;

    shouldReport = 'throw';
    const failedReport = await operateSweetPotato('share');
    assert.equal(failedReport.changed, true);
    assert.equal(failedReport.shareReported, false);
    assert.equal(failedReport.shareReportError, 'report failed');
    assert.match(failedReport.message, /分享上报失败.*report failed/);
    shouldReport = 'throw-check';
    const failedCheck = await operateSweetPotato('share');
    assert.equal(failedCheck.changed, true);
    assert.equal(failedCheck.shareReported, false);
    assert.equal(failedCheck.shareReportError, 'share center unavailable');
    shouldReport = false;
    const denied = await operateSweetPotato('share');
    assert.equal(denied.changed, true);
    assert.equal(denied.shareReported, false);
    assert.match(denied.shareReportError, /CheckCanShare/);
    assert.equal(reports.length, reportCount);

    // 未导出检查函数时无法确认分享资格，必须显式透出失败且不能越过检查上报。
    shouldReport = true;
    delete share.checkCanShare;
    const missingCheck = await operateSweetPotato('share');
    assert.equal(missingCheck.changed, true);
    assert.equal(missingCheck.shareReported, false);
    assert.match(missingCheck.shareReportError, /分享检查接口不可用/);
    assert.equal(reports.length, reportCount);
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

    let balance = 100;
    let commission = 10;
    let purchases = 2;
    let corrupt = null;
    const writes = [];
    const nodeState = () => ({
        claims: {}, coins: balance, bonus_price: 19, price_rate_bp: 10000,
        red_dots: { share_unclaimed: true },
        pending_commission_coin: commission, pending_commission_count: commission ? 1 : 0,
    });
    t.mock.method(network, 'sendMsgAsync', async (service, method, request) => {
        assert.equal(service, SERVICE);
        if (method === 'GetGroup') {
            return { body: types.ActivityGetGroupReply.encode({ group: {
                activity: { id: GROUP_ID },
                children: [{ activity, sweet_potato: nodeState() }],
            } }).finish() };
        }
        const decoded = types.MapleMarketOperateRequest.decode(request);
        const cmd = Number(decoded.cmd);
        let field;
        let result;
        if (cmd === 92) {
            field = 'maple_market_get_shop';
            result = {
                shop: { base_price: 81, boost_value: 19, owner: { gid: Number(decoded[field].target_gid) }, remain_quota: 1 },
                can_sell: true,
            };
        } else if (cmd === 97) {
            field = 'maple_market_get_goods_list';
            result = {
                goods: [{ goods_id: 1, activity_coin_price: 80, limit_type: 2, limit_times: 3, purchased_total: purchases, exchangeable: true }],
                activity_coin: balance,
            };
        } else if (cmd === 95) {
            field = 'maple_market_get_purchase_log';
            result = { records: [
                { timestamp: startTime, sold_count: 1, income: 100, commission: 5, seller_gid: 251, seller_name: '好友A', seller_avatar: 'avatar.png', seller_level: 2 },
                { timestamp: startTime + 5, sold_count: 2, income: 200, commission: 10, seller_gid: 250 },
            ] };
        } else if (cmd === 93) {
            writes.push(cmd);
            field = 'maple_market_sell';
            const income = 100;
            balance += income;
            result = {
                sold_count: 1, final_price: corrupt === 'sell' ? 99 : 100, activity_coin_income: income,
                remain_quota: 0, activity_coin: balance,
            };
        } else if (cmd === 96) {
            writes.push(cmd);
            field = 'maple_market_exchange';
            balance -= 80;
            purchases += 1;
            result = {
                activity_coin_cost: 80, activity_coin: balance,
                items: [{ id: 204013, count: corrupt === 'exchange' ? 2 : 1 }],
            };
        } else {
            assert.equal(cmd, 99);
            writes.push(cmd);
            field = 'maple_market_claim_commission';
            const claimed = commission;
            balance += claimed;
            commission = 0;
            result = {
                claimed_coin: claimed, claimed_count: 1,
                activity_coin: corrupt === 'commission' ? balance + 7 : balance,
            };
        }
        return { body: types.ActivityOperateReply.encode({
            id: ACTIVITY_ID, cmd, group: { activity, sweet_potato: nodeState() }, [field]: result,
        }).finish() };
    });

    const service = freshService();
    const operate = service.operateSweetPotato;
    const records = (await operate('records')).records;
    assert.deepEqual(records.map(row => row.sellerGid), [250, 251]);
    assert.equal(records[0].timestamp, (startTime + 5) * 1000);
    assert.equal(records[0].sellerName, 'GID:250');
    assert.equal(records[0].sellerAvatar, '');
    assert.equal(records[1].sellerName, '好友A');
    assert.equal(records[1].sellerAvatar, 'avatar.png');

    const snapshot = await service.getSweetPotatoActivity();
    assert.equal(snapshot.priceRateBp, 10000);
    assert.equal(snapshot.quote.priceRateBp, 10000);
    assert.equal(snapshot.quote.unitPrice, 100);
    // 客户端兑换页会展示商品说明与奖励物品说明，缺失时该区域为空。
    assert.equal(snapshot.offers.length, 1);
    assert.ok(String(snapshot.offers[0].description || '').trim().length > 0);
    assert.ok(String(snapshot.offers[0].items[0].description || '').trim().length > 0);

    await assert.rejects(operate('sell', { gid: 300, count: 1, expectedUnitPrice: 100 }), /仅支持向自家/);
    for (const action of ['quotes', 'siteQuotes', 'siteSell']) await assert.rejects(operate(action), /无法执行/);
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 81 }), /收购价/);
    await assert.rejects(operate('exchange', { goodsId: 999, count: 1, expectedUnitPrice: 1 }), /暂不可兑换/);
    await assert.rejects(operate('exchange', { goodsId: 1, count: 2, expectedUnitPrice: 80 }), /限购/);
    const saved = balance;
    balance = 10;
    await assert.rejects(operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 }), /福气币不足/);
    balance = saved;
    assert.deepEqual(writes, []);

    assert.deepEqual(await operate('commission'), {
        ok: true, changed: true, claimedCoin: 10, claimedCount: 1, coinBalance: 110,
        message: '已领取 10 福气币',
    });
    assert.deepEqual(await operate('sell', { gid: 100, count: 1, expectedUnitPrice: 100 }), {
        ok: true, changed: true, sold: 1, unitPrice: 100, income: 100, coinBalance: 210, remainingQuota: 0,
        message: '已出售 1 个蜜薯，获得 100 福气币',
    });
    const exchange = await operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 });
    assert.equal(exchange.changed, true);
    assert.equal(exchange.goodsId, 1);
    assert.equal(exchange.count, 1);
    assert.equal(exchange.cost, 80);
    assert.equal(exchange.coinBalance, 130);
    assert.equal(exchange.remaining, 0);
    assert.equal(exchange.items.length, 1);
    assert.equal(exchange.items[0].id, 204013);
    assert.equal(exchange.items[0].count, 1);
    assert.ok(exchange.items[0].name);
    assert.ok(exchange.items[0].image);
    assert.deepEqual(writes, [99, 93, 96]);

    corrupt = 'sell';
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 100 }), /出售结果待核对/);
    clock += 300_001;
    corrupt = 'exchange';
    purchases = 2;
    await assert.rejects(operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 }), /兑换结果待核对/);
    clock += 300_001;
    corrupt = 'commission';
    commission = 5;
    await assert.rejects(operate('commission'), /提成领取结果待核对/);
});