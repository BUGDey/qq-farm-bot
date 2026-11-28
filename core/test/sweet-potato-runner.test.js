const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// An isolated protocol/clock harness: no sockets, worker, store or real account.
function harness({ at = '2026-11-26T23:00:00+08:00', config = {}, settings = {}, runtime = {}, failPersist = false, shareFixture = {} } = {}) {
    let now = Date.parse(at), connected = true, epoch = 0, waiting = false, manual = false, balance = 100;
    let commission = 10, shared = shareFixture.shared === true, runnable = true;
    const calls = [], locks = [], reports = [], shareCalls = [];
    const share = {
        checkCanShare: async (...args) => {
            shareCalls.push({ method: 'CheckCanShare', args });
            if (shareFixture.onCheck) await shareFixture.onCheck();
            if (shareFixture.checkError) throw new Error(shareFixture.checkError);
            return shareFixture.checkReply ?? { can_share: true };
        },
        reportActivityShare: async (...args) => {
            shareCalls.push({ method: 'ReportShare', args });
            if (shareFixture.reportError) throw new Error(shareFixture.reportError);
            return {};
        },
    };
    if (shareFixture.missingCheck) delete share.checkCanShare;
    const goods = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id => ({ id, items: [{ id: id + 1000, count: 1 }] }));
    const bought = new Map();
    const node = () => ({ activity: { id: 2026111708, visible: true, start_time: 1, end_time: 9999999999 }, sweet_potato: {
        claims: { seed_claimed: true, shared }, ...(shareFixture.missingRedDot ? {} : { red_dots: { share_unclaimed: shareFixture.redDot ?? !shared } }),
        bonus_price: shared ? 19 : 0, base_price: 81, coins: balance, pending_commission_coin: commission,
    } });
    const types = new Proxy({}, { get: () => ({ encode: input => ({ finish: () => input }), decode: input => input }) });
    const onRpc = { fn: null };
    const network = {
        isConnected: () => connected, getUserState: () => ({ gid: 100 }),
        sendMsgAsync: async (service, method, request, timeout, options) => {
            assert.equal(timeout, undefined);
            if (options?.isCancelled()) throw new Error('cancelled');
            calls.push({ service, method, request });
            if (onRpc.fn) await onRpc.fn({ service, method, request, options });
            if (method === 'GetGroup') return { body: { group: { activity: { id: 2026111707 }, children: [node()] } } };
            const cmd = request.cmd;
            let field, result;
            if (cmd === 97) {
                field = 'maple_market_get_goods_list';
                result = { activity_coin: balance, goods: goods.map(row => ({ goods_id: row.id, activity_coin_price: 10, exchangeable: true,
                    limit_type: 2, limit_times: 1, purchased_total: bought.get(row.id) || 0 })) };
            } else if (cmd === 96) {
                field = 'maple_market_exchange'; const { goods_id: id, exchange_count: count } = request[field];
                balance -= 10 * count; bought.set(id, count);
                result = { activity_coin_cost: 10 * count, activity_coin: balance, items: [{ id: id + 1000, count }] };
            } else if (cmd === 98) {
                if (shareFixture.mutationError) throw new Error(shareFixture.mutationError);
                assert.equal(service, 'gamepb.activitypb.ActivityService');
                assert.equal(method, 'Operate');
                assert.equal(request.id, 2026111708);
                assert.equal(Object.keys(request.maple_market_share_boost).length, 0);
                field = 'maple_market_share_boost';
                shared = !shareFixture.badReceipt;
                result = { boost_value: 19, final_price: 100 };
            } else if (cmd === 99) {
                field = 'maple_market_claim_commission'; balance += commission;
                result = { claimed_coin: commission, activity_coin: balance }; commission = 0;
            } else throw new Error(`unexpected command ${cmd}`);
            return { body: { id: 2026111708, cmd: cmd === 98 && shareFixture.badReceipt ? 97 : cmd, group: node(), [field]: result } };
        },
    };
    const deps = {
        '../config/sweet-potato': { SWEET_POTATO_WINDOW: { startTime: 1, endTime: 9999999999 }, SWEET_POTATO_SEED_ID: 20307, isSweetPotatoActive: () => true },
        '../utils/network': network, '../utils/proto': { types }, '../utils/utils': { getServerTimeSec: () => Math.floor(now / 1000), toNum: value => Number(value || 0) },
        './warehouse': {},
        './ranch-session': { ranchSession: { getEpoch: () => epoch, detached: fn => fn(), inFarm: async fn => { assert.equal(locks.at(-1), 'account'); return fn(); } } },
        './automation-lock': { detachedAutomation: fn => fn(), withAutomationLock: async (_name, fn) => { locks.push('account'); try { return await fn(); } finally { locks.pop(); } },
            getAutomationLockStats: () => [{ accountId: 'default', waiting: waiting ? 1 : 0 }],
            hasManualIntent: () => manual },
        '../config/gameConfig': { getItemById: () => ({}), getItemImageById: () => '' },
        '../activity-data/maple-market-20261125.json': { goods, priceTiers: [] },
        './share': share,
    };
    class ClockDate extends Date { static now() { return now; } }
    const context = { require: id => { assert.ok(deps[id], id); return deps[id]; }, module: { exports: {} }, Date: ClockDate, Intl, process: { env: {} } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/sweet-potato.js'), 'utf8'), context);
    return { calls, reports, shareCalls, config, settings, onRpc, stop: () => { runnable = false; }, resume: () => { runnable = true; }, advance: ms => { now += ms; }, setTime: at => { now = Date.parse(at); },
        disconnect: () => { connected = false; }, reset: () => { epoch++; }, wait: () => { waiting = true; },
        manual: () => { manual = true; }, releaseManual: () => { manual = false; },
        cmds: cmd => calls.filter(row => row.request?.cmd === cmd),
        run: () => context.module.exports.runSweetPotatoAutomation({ getSettings: () => settings, getConfig: () => config, getRuntime: () => runtime, setRuntime: value => { if (failPersist) throw new Error('disk write failed'); Object.assign(runtime, value); }, canRun: () => runnable,
            report: (...args) => reports.push(args) }),
    };
}
test('commission defaults to six hours and follows configured interval', async () => {
    const h = harness({ settings: { sweet_potato_commission_claim: true } }); await h.run(); assert.equal(h.cmds(99).length, 1);
    h.advance(6 * 3600000 - 60000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 1);
    h.advance(60000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 2);
    h.config.commissionIntervalHours = 1; h.advance(3600000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 3);
});

test('uncertain exchange remains blocked across reloads and never submits a sale', async () => {
    const runtime = { day: '2026-11-26', sold: true, saleAttempted: true,
        exchangeAwaiting: { goodsId: 1, coins: 100, remaining: 1, count: 1, cost: 10 } };
    for (let i = 0; i < 2; i++) {
        const h = harness({ settings: { sweet_potato_auto_exchange: true }, runtime });
        await h.run(); assert.equal(h.cmds(96).length, 0); assert.equal(h.cmds(93).length, 0);
        assert.ok(h.reports.some(row => row[1].includes('待人工核对')));
        assert.ok(runtime.exchangeAwaiting);
    }
});

test('automatic exchange preserves the existing sold gate and empty priority', async () => {
    const idle = harness({ settings: { sweet_potato_auto_exchange: true } });
    await idle.run(); assert.equal(idle.calls.length, 0);
    const h = harness({ settings: { sweet_potato_auto_exchange: true }, config: { exchangePriority: [] },
        runtime: { day: '2026-11-26', sold: true } });
    await h.run(); assert.equal(h.cmds(96).length, 0);
});

test('default priority follows screenshot; enabled sharing submits cmd98 and activity report once', async () => {
    const h = harness({ settings: { sweet_potato_auto_exchange: true, sweet_potato_commission_claim: true }, config: { exchangePriority: null }, runtime: { day: '2026-11-26', sold: true } }); await h.run();
    assert.deepEqual(h.cmds(96).map(row => row.request.maple_market_exchange.goods_id), [1, 2, 6, 7, 8, 9, 5, 10, 4, 3]);
    const share = harness({ settings: { sweet_potato_auto_share: true } });
    await share.run();
    assert.equal(share.cmds(98).length, 1);
    assert.deepEqual(share.shareCalls, [{ method: 'CheckCanShare', args: [] }, { method: 'ReportShare', args: [28, 2017] }]);
    assert.ok(share.reports.some(row => row[1].includes('分享暴击成功')));
    share.advance(60000); await share.run();
    assert.equal(share.cmds(98).length, 1);
    assert.equal(share.shareCalls.length, 2);
});

const shareSettings = () => ({ sweet_potato_auto_share: true });

test('share switch, master switch and completed state prevent duplicate mutations', async () => {
    for (const options of [{ settings: {} }, { settings: shareSettings(), config: { enabled: false } },
        { settings: shareSettings(), shareFixture: { shared: true } }]) {
        const h = harness(options); await h.run(); h.advance(60000); await h.run();
        assert.equal(h.cmds(98).length, 0);
        assert.deepEqual(h.shareCalls, []);
    }
});

test('share red dot may be absent; explicit false still closes the entry', async () => {
    const absent = harness({ settings: shareSettings(), shareFixture: { missingRedDot: true } });
    await absent.run(); assert.equal(absent.cmds(98).length, 1); assert.equal(absent.shareCalls.length, 2);
    const closed = harness({ settings: shareSettings(), shareFixture: { redDot: false } });
    await closed.run(); assert.equal(closed.cmds(98).length, 0); assert.deepEqual(closed.shareCalls, []);
});

test('share cancellation before mutation and between check/report stops subsequent writes', async () => {
    for (const stop of ['stop', 'disconnect', 'reset', 'manual']) {
        const h = harness({ settings: shareSettings() });
        h.onRpc.fn = ({ method }) => { if (method === 'GetGroup') h[stop](); };
        await h.run(); assert.equal(h.cmds(98).length, 0, stop); assert.deepEqual(h.shareCalls, [], stop);
    }
    const fixture = {};
    const h = harness({ settings: shareSettings(), shareFixture: fixture });
    fixture.onCheck = () => h.stop();
    await h.run(); assert.equal(h.cmds(98).length, 1);
    assert.deepEqual(h.shareCalls.map(row => row.method), ['CheckCanShare']);
    assert.equal(h.reports.length, 0, 'cancelled work must not announce completion');
});

test('share check denial/missing interface and report failure are visible, never fabricated as successful reports', async () => {
    for (const [fixture, reason] of [[{ checkReply: { can_share: false } }, /CheckCanShare|入口/],
        [{ missingCheck: true }, /检查|CheckCanShare|接口|不可用/],
        [{ checkReply: {} }, /CheckCanShare|入口/],
        [{ reportError: 'mock ReportShare timeout' }, /mock ReportShare timeout/]]) {
        const h = harness({ settings: shareSettings(), shareFixture: fixture }); await h.run();
        assert.equal(h.cmds(98).length, 1);
        assert.equal(h.shareCalls.filter(row => row.method === 'ReportShare').length, fixture.reportError ? 1 : 0);
        assert.ok(h.reports.some(row => reason.test(row[1]) && row[2] === true), JSON.stringify(h.reports));
        h.advance(60000); await h.run(); assert.equal(h.cmds(98).length, 1, 'confirmed activity mutation cannot be replayed to retry reporting');
    }
});

test('failed share report retries only the report after five minutes without replaying cmd98', async () => {
    const fixture = { reportError: 'mock report rejected' };
    const h = harness({ settings: shareSettings(), shareFixture: fixture });
    await h.run();
    assert.equal(h.cmds(98).length, 1);
    assert.equal(h.shareCalls.filter(row => row.method === 'ReportShare').length, 1);
    h.advance(299999); await h.run();
    assert.equal(h.shareCalls.filter(row => row.method === 'ReportShare').length, 1);
    fixture.reportError = '';
    h.advance(60000); await h.run();
    assert.equal(h.cmds(98).length, 1);
    assert.equal(h.shareCalls.filter(row => row.method === 'ReportShare').length, 2);
    h.advance(60000); await h.run();
    assert.equal(h.shareCalls.filter(row => row.method === 'ReportShare').length, 2);
});

test('cancellation after cmd98 or setting disable during check prevents ReportShare', async () => {
    const h = harness({ settings: shareSettings() });
    h.onRpc.fn = ({ request, options }) => { if (request.cmd === 98) { h.stop(); assert.equal(options.isCancelled(), true); } };
    await h.run(); assert.equal(h.cmds(98).length, 1); assert.deepEqual(h.shareCalls, []); assert.deepEqual(h.reports, []);
    const fixture = {};
    const disabled = harness({ settings: shareSettings(), shareFixture: fixture });
    fixture.onCheck = () => { disabled.settings.sweet_potato_auto_share = false; };
    await disabled.run(); assert.deepEqual(disabled.shareCalls.map(row => row.method), ['CheckCanShare']); assert.deepEqual(disabled.reports, []);
});

test('bad share receipt and ambiguous transport failure do not report or blindly retry cmd98', async () => {
    for (const fixture of [{ badReceipt: true }, { mutationError: 'mock cmd98 timeout' }]) {
        const h = harness({ settings: shareSettings(), shareFixture: fixture }); await h.run();
        assert.equal(h.cmds(98).length, 1); assert.deepEqual(h.shareCalls, []);
        assert.ok(h.reports.some(row => row[2] === true && /待核对|timeout/.test(row[1])));
        h.advance(60000); await h.run(); assert.equal(h.cmds(98).length, 1, 'uncertain share remains in cooldown');
        h.advance(600000); await h.run(); assert.equal(h.cmds(98).length, 1, 'uncertain share is not replayed after cooldown on the same day');
        assert.deepEqual(h.shareCalls, []);
    }
});

test('confirmed pending exchange reconciles across day rollover without new spending', async () => {
    const runtime = { day: '2026-11-25', sold: true,
        exchangeAwaiting: { goodsId: 1, coins: 110, remaining: 2, count: 1, cost: 10 } };
    const h = harness({ settings: { sweet_potato_auto_exchange: true }, runtime });
    await h.run();
    assert.equal(runtime.exchangeAwaiting, null);
    assert.equal(h.cmds(97).length, 1);
    assert.equal(h.cmds(96).length, 0);
    assert.deepEqual(h.reports, []);
});
