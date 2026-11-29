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

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SWEET_POTATO_WINDOW, SWEET_POTATO_AUTOMATION_KEYS, isSweetPotatoActive } = require('../src/config/sweet-potato');
const { getPlantBySeedId, getItemById } = require('../src/config/gameConfig');
const proto = require('../src/utils/proto');

const { startTime, endTime } = SWEET_POTATO_WINDOW;
const activity = { id: 2026111708, visible: true, start_time: startTime, end_time: endTime };
const seedRequestHex = '08dc8590c607105bfa0b00';

test('activity uses an inclusive server time window', () => {
    for (const [time, active] of [[startTime - 1, false], [startTime, true], [endTime, true], [endTime + 1, false]]) {
        assert.equal(isSweetPotatoActive(time), active);
        const automation = Object.fromEntries(SWEET_POTATO_AUTOMATION_KEYS.map(key => [key, true]));
        require('../src/models/store')._test.disableHiddenActivityAutomation(automation, time);
        assert.ok(SWEET_POTATO_AUTOMATION_KEYS.every(key => automation[key] === active));
    }
});

test('daily claim matches the decrypted HAR and shares one mutation across callers', async t => {
    await proto.loadProto();
    t.mock.method(Date, 'now', () => startTime * 1000);
    const { types, getRoot } = proto;
    const stateType = getRoot().lookupType('gamepb.activitypb.SweetPotatoState');
    const read = hex => stateType.decode(Buffer.from(hex, 'hex'));
    const before = read('0a001200220408011801285138904e');
    const after = read('0a020801120022021801285138904e');
    const reward = getRoot().lookupType('gamepb.activitypb.SweetPotatoSeedClaimResult')
        .decode(Buffer.from('0a0608d39e01101c', 'hex'));
    const network = require('../src/utils/network');
    t.mock.method(network, 'isConnected', () => true);
    let queries = 0;
    let claims = 0;
    t.mock.method(network, 'sendMsgAsync', async (service, method, body) => {
        assert.equal(service, 'gamepb.activitypb.ActivityService');
        if (method === 'GetGroup') {
            queries++;
            assert.equal(Buffer.from(body).toString('hex'), '08db8590c607');
            return { body: types.ActivityGetGroupReply.encode({ group: {
                activity: { id: 2026111707 },
                children: [{ activity, sweet_potato: claims ? after : before }],
            } }).finish() };
        }
        assert.equal(method, 'Operate');
        assert.equal(Buffer.from(body).toString('hex'), seedRequestHex);
        claims++;
        return { body: types.ActivityOperateReply.encode({
            id: 2026111708, cmd: 91, group: { activity, sweet_potato: after }, sweet_potato_seed_claim: reward,
        }).finish() };
    });
    const service = loadService();
    const { shareUnclaimed: _optionalShareUnclaimed, ...normalized } = service.normalizeSweetPotato({ activity, sweet_potato: before }, startTime);
    assert.deepEqual(normalized,
        { active: true, settlement: false, startTime: startTime * 1000, endTime: endTime * 1000, phase: 'active', seedClaimed: false, canClaimSeed: true, shared: false, shareClaimed: false, shareAt: 0, canShare: true, boost: 0, commission: 0, commissionCount: 0, purchaseLogUnread: false, coins: 0, capacity: 10000, priceRateBp: 0, price: 81 });
    const result = await Promise.all([service.claimSweetPotatoSeeds(), service.operateSweetPotato('claim')]);
    assert.deepEqual(result, [{ changed: true, count: 28 }, { ok: true, changed: true, count: 28 }]);
    assert.equal(queries, 1);
    assert.deepEqual(await service.claimSweetPotatoSeeds(), { changed: false });
    assert.equal(claims, 1);
    Date.now.mock.mockImplementation(() => (endTime + 1) * 1000);
    assert.deepEqual(await service.getSweetPotatoActivity(), { active: false });
    await assert.rejects(service.operateSweetPotato('claim'), /当前不可用/);
    assert.equal(queries, 2);
});

test('red sweet potato footprint and local activity icons match official metadata', () => {
    assert.equal(getPlantBySeedId(20307).size, 1);
    assert.equal(getPlantBySeedId(20307).fruit.id, 40307);
    assert.equal(getItemById(1032).name, '蜜薯');
    const { getItemImageById } = require('../src/config/gameConfig');
    const { goods } = require('../src/activity-data/maple-market-20261125.json');
    for (const { items } of goods) {
        for (const { id } of items) {
            const image = getItemImageById(id);
            assert.ok(image, `missing image mapping for ${id}`);
            const directory = image.startsWith('/game-config/')
                ? '../../core/src/gameConfig'
                : '../../web/public';
            assert.ok(fs.existsSync(path.join(__dirname, directory, image.replace(/^\/game-config/, ''))), image);
        }
    }
    const dir = path.join(__dirname, '../../web/public/activity/sweet-potato');
    const assets = JSON.parse(fs.readFileSync(path.join(dir, 'assets.json')));
    for (const [name, asset] of Object.entries(assets)) {
        assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex'), asset.sha256);
    }
});

test('market validates active phase, inventory locks, quote, quota, exchange limits and server results', async t => {
    await proto.loadProto();
    const { types } = proto;
    const now = t.mock.method(Date, 'now', () => startTime * 1000);
    const network = require('../src/utils/network');
    const warehouse = require('../src/services/warehouse');
    t.mock.method(network, 'isConnected', () => true);
    t.mock.method(network, 'getUserState', () => ({ gid: 100 }));
    t.mock.method(warehouse, 'getBag', async () => ({
        items: [{ id: 1032, count: 2 }, { id: 1032, count: 30, locked: true }],
    }));
    const writes = [];
    let balance = 100;
    let commission = 10;
    let settleTime = 0;
    let automatic = false;
    let shared = false;
    const marketNode = () => ({
        activity: { ...activity, settle_start_time: settleTime },
        sweet_potato: {
            claims: { shared }, coins: balance, bonus_price: 19,
            ...(shared ? { share: { bonus: 19, timestamp: startTime } } : {}),
            actions: { field_1: 1, field_2: 0, field_3: 0 }, pending_commission_coin: commission,
            pending_commission_count: commission ? 1 : 0,
        },
    });
    const { ranchSession } = require('../src/services/ranch-session');
    t.mock.method(network, 'sendMsgAsync', async (service, method, request) => {
        if (automatic) ranchSession.assertAllowed();
        assert.equal(service, 'gamepb.activitypb.ActivityService');
        if (method === 'GetGroup') {
            return { body: types.ActivityGetGroupReply.encode({ group: {
                activity: { id: 2026111707 }, children: [marketNode()],
            } }).finish() };
        }
        const decoded = types.MapleMarketOperateRequest.decode(request);
        const cmd = Number(decoded.cmd);
        let field;
        let result;
        if (cmd === 92) {
            field = 'maple_market_get_shop';
            const gid = decoded[field].target_gid;
            result = { shop: { base_price: automatic && Number(gid) === 200 ? 200 : 81, boost_value: 19, owner: { gid }, remain_quota: 1 }, can_sell: true };
        } else if (cmd === 97) {
            field = 'maple_market_get_goods_list';
            result = { goods: [{ goods_id: 1, activity_coin_price: 80, limit_type: 2, limit_times: 1 }], activity_coin: balance };
        } else if (cmd === 95) {
            field = 'maple_market_get_purchase_log';
            result = { records: [{ timestamp: startTime, sold_count: 2, commission: 10 }] };
        } else {
            writes.push(cmd);
            if (cmd === 93) {
                field = 'maple_market_sell';
                assert.equal(Buffer.from(request).toString('hex'), '08dc8590c607105d8a0c0408641001');
                const price = automatic ? 219 : 100;
                balance += price;
                result = { sold_count: 1, final_price: price, activity_coin_income: price, activity_coin: balance };
            } else if (cmd === 96) {
                field = 'maple_market_exchange';
                assert.equal(Buffer.from(request).toString('hex'), '08dc8590c6071060a20c0408011001');
                balance -= 80;
                result = { activity_coin_cost: 80, activity_coin: balance, exchange_count: 1, exchanged: 1, items: [{ id: 204013, count: 1 }] };
            } else {
                assert.equal(cmd, 99);
                assert.equal(Buffer.from(request).toString('hex'), '08dc8590c6071063ba0c00');
                field = 'maple_market_claim_commission';
                balance += commission;
                result = { claimed_coin: commission, claimed_count: 1, activity_coin: balance };
                commission = 0;
            }
        }
        return { body: types.ActivityOperateReply.encode({ id: 2026111708, cmd, group: marketNode(), [field]: result }).finish() };
    });

    const modulePath = require.resolve('../src/services/sweet-potato');
    delete require.cache[modulePath];
    const { operateSweetPotato: operate, getSweetPotatoActivity, runSweetPotatoAutomation } = loadService();
    const initial = await getSweetPotatoActivity();
    assert.equal(initial.honey, 32);
    assert.equal(initial.sellableHoney, 2);
    assert.equal(initial.offers[0].remaining, 1);
    assert.equal((await operate('records')).records.length, 1);
    await assert.rejects(operate('sell', { gid: 300, count: 1, expectedUnitPrice: 100 }), /仅支持向自家/);
    for (const action of ['quotes', 'siteQuotes', 'siteSell']) await assert.rejects(operate(action), /无法执行/);
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 81 }), /收购价/);
    await assert.rejects(operate('sell', { count: 3, expectedUnitPrice: 100 }), /库存不足/);
    await assert.rejects(operate('exchange', { goodsId: 999, count: 1, expectedUnitPrice: 1 }), /暂不可兑换/);
    await assert.rejects(operate('exchange', { goodsId: 1, count: 2, expectedUnitPrice: 80 }), /限购/);
    assert.deepEqual(writes, []);
    assert.equal((await operate('sell', { gid: 100, count: 1, expectedUnitPrice: 100 })).changed, true);

    settleTime = startTime;
    await assert.rejects(operate('sell', { count: 1, expectedUnitPrice: 100 }), /当前阶段/);
    assert.equal((await operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 })).changed, true);
    assert.equal((await operate('commission')).changed, true);
    assert.deepEqual(writes, [93, 96, 99]);

    settleTime = 0;
    automatic = true;
    const settings = { sweet_potato_auto_share: false, sweet_potato_auto_exchange: true };
    const automation = { getSettings: () => settings, canRun: () => true, report: (_title, msg, failed) => assert.ok(!failed, msg) };
    let background;
    await ranchSession.inFarm(async () => {
        background = runSweetPotatoAutomation(automation);
    });
    await background;
    assert.ok(SWEET_POTATO_AUTOMATION_KEYS.includes('sweet_potato_auto_share'));
    assert.ok(!fs.readFileSync(modulePath, 'utf8').includes('ReportArkClick'));
    assert.deepEqual(writes, [93, 96, 99], 'automatic exchange keeps its existing sold gate');

    now.mock.mockImplementation(() => (endTime + 1) * 1000);
    await assert.rejects(operate('exchange', { goodsId: 1, count: 1, expectedUnitPrice: 80 }), /当前不可用/);
    await assert.rejects(operate('commission'), /当前不可用/);
    await runSweetPotatoAutomation(automation);
    assert.deepEqual(writes, [93, 96, 99], 'automatic exchange keeps its existing sold gate');
});

test('automatic sharing sends real cmd98 and ShareService 28/2017 with protobuf receipts', async t => {
    await proto.loadProto();
    const { types } = proto;
    const network = require('../src/utils/network');
    const { ranchSession } = require('../src/services/ranch-session');
    const modulePath = require.resolve('../src/services/sweet-potato');
    const sharePath = require.resolve('../src/services/share');
    for (const scenario of ['enabled', 'missing red dot', 'disabled', 'master disabled', 'completed', 'explicit false', 'read error', 'cancelled', 'report error', 'bad receipt']) {
        await t.test(scenario, async t => {
            let clock = startTime * 1000, allowed = true;
            t.mock.method(Date, 'now', () => clock);
            t.mock.method(network, 'isConnected', () => true);
            const utils = require('../src/utils/utils');
            t.mock.method(utils, 'getServerTimeSec', () => Math.floor(clock / 1000));
            const calls = [], reports = [];
            let shared = scenario === 'completed';
            let shareAt = shared ? Math.floor(clock / 1000) : 0;
            const node = () => ({ activity, sweet_potato: { claims: { shared }, base_price: 81, bonus_price: shared ? 19 : 0,
                ...(shareAt ? { share: { bonus: 19, timestamp: shareAt } } : {}), actions: { field_1: 1, field_2: 0, field_3: 0 } } });
            t.mock.method(network, 'sendMsgAsync', async (service, method, request, timeout, options) => {
                ranchSession.assertAllowed();
                calls.push(method);
                if (service === 'gamepb.sharepb.ShareService') {
                    if (method === 'CheckCanShare') {
                        assert.deepEqual(types.CheckCanShareRequest.decode(request).toJSON(), {});
                        return { body: types.CheckCanShareReply.encode({ can_share: true }).finish() };
                    }
                    assert.equal(method, 'ReportShare');
                    const decoded = types.ReportShareRequest.decode(request);
                    assert.equal(Number(decoded.field_1), 28);
                    assert.equal(Number(decoded.field_4), 2017);
                    if (scenario === 'report error') throw new Error('mock ReportShare timeout');
                    shareAt = Math.floor(clock / 1000);
                    return { body: types.ReportShareReply.encode({}).finish() };
                }
                assert.equal(service, 'gamepb.activitypb.ActivityService');
                assert.equal(timeout, undefined);
                assert.equal(options.isCancelled(), false);
                if (method === 'GetGroup') {
                    if (scenario === 'read error') throw new Error('mock read timeout');
                    if (scenario === 'cancelled') { allowed = false; assert.equal(options.isCancelled(), true); }
                    return { body: types.ActivityGetGroupReply.encode({ group: {
                        activity: { id: 2026111707 }, children: [node()],
                    } }).finish() };
                }
                assert.equal(method, 'Operate');
                const decoded = types.MapleMarketOperateRequest.decode(request);
                assert.equal(Number(decoded.id), 2026111708);
                assert.equal(Number(decoded.cmd), 98);
                assert.ok(decoded.maple_market_share_boost);
                shared = true;
                return { body: types.ActivityOperateReply.encode({ id: 2026111708, cmd: scenario === 'bad receipt' ? 97 : 98,
                    group: node(), maple_market_share_boost: { price: 100, field_3: 7, shop: { gid: 100, share_key: 'test' } } }).finish() };
            });
            // Reload both services so the share helper captures this test's mocked transport.
            delete require.cache[modulePath]; delete require.cache[sharePath];
            t.after(() => { delete require.cache[modulePath]; delete require.cache[sharePath]; });
            const { runSweetPotatoAutomation } = require(modulePath);
            const options = { getSettings: () => ({ sweet_potato_auto_share: scenario !== 'disabled' }),
                getConfig: () => ({ enabled: scenario !== 'master disabled' }), canRun: () => allowed, report: (...args) => reports.push(args) };
            const run = async () => {
                let background;
                await ranchSession.inFarm(() => { background = runSweetPotatoAutomation(options); });
                await background;
            };
            await run(); clock += 61_000; await run();
            if (['enabled', 'missing red dot', 'explicit false', 'bad receipt'].includes(scenario)) {
                assert.deepEqual(calls, ['GetGroup', 'Operate', 'CheckCanShare', 'ReportShare', 'GetGroup']);
                assert.equal(reports.length, 1);
                assert.match(reports[0][1], /分享暴击成功/);
                assert.notEqual(reports[0][2], true);
            } else if (scenario === 'report error') {
                assert.deepEqual(calls, ['GetGroup', 'Operate', 'CheckCanShare', 'ReportShare', 'GetGroup', 'GetGroup']);
                assert.equal(reports.length, 1);
                assert.equal(reports[0][2], true);
                assert.match(reports[0][1], /mock ReportShare timeout/);
            } else if (scenario === 'disabled' || scenario === 'master disabled') {
                assert.deepEqual(calls, []); assert.deepEqual(reports, []);
            } else if (scenario === 'cancelled') {
                assert.deepEqual(calls, ['GetGroup']); assert.deepEqual(reports, []);
            } else if (scenario === 'completed') {
                assert.deepEqual(calls, ['GetGroup']); assert.deepEqual(reports, []);
            } else if (scenario === 'read error') {
                assert.deepEqual(calls, ['GetGroup', 'GetGroup']);
                assert.ok(reports.every(row => row[1] === 'mock read timeout' && row[2] === true));
            }
        });
    }
});
