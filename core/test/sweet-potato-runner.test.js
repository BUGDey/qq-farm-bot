const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// An isolated protocol/clock harness: no sockets, worker, store or real account.
function harness({ at = '2026-11-26T23:00:00+08:00', config = {}, settings = {}, friends = [200, 201], runtime = {}, failPersist = false } = {}) {
    let now = Date.parse(at), connected = true, epoch = 0, waiting = false, balance = 0;
    let honey = 10, quoteChanged = false, ambiguous = false, commission = 10, shared = false;
    const calls = [], locks = [], reports = [];
    const goods = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id => ({ id, items: [{ id: id + 1000, count: 1 }] }));
    const bought = new Map();
    const node = () => ({ activity: { id: 2026111708, visible: true, start_time: 1, end_time: 9999999999 }, sweet_potato: {
        claims: { seed_claimed: true, shared }, red_dots: { share_unclaimed: !shared }, coins: balance, pending_commission_coin: commission,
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
            if (cmd === 92) {
                field = 'maple_market_get_shop';
                const gid = request[field].target_gid;
                const price = gid === 100 ? 100 : gid === 200 ? 101 : 120;
                const reads = calls.filter(row => row.request?.maple_market_get_shop?.target_gid === gid).length;
                result = { shop: { owner: { gid }, base_price: quoteChanged && reads > 1 ? price + 1 : price, boost_value: 0, remain_quota: 7 }, can_sell: true };
            } else if (cmd === 93) {
                if (ambiguous) throw new Error('sale result unknown');
                field = 'maple_market_sell'; const count = request[field].sell_count;
                const price = request[field].target_gid === 200 ? 101 : 120;
                honey -= count; balance += count * price;
                result = { sold_count: count, final_price: price, activity_coin_income: count * price, activity_coin: balance };
            } else if (cmd === 97) {
                field = 'maple_market_get_goods_list';
                result = { activity_coin: balance, goods: goods.map(row => ({ goods_id: row.id, activity_coin_price: 10, exchangeable: true,
                    limit_type: 2, limit_times: 1, purchased_total: bought.get(row.id) || 0 })) };
            } else if (cmd === 96) {
                field = 'maple_market_exchange'; const { goods_id: id, exchange_count: count } = request[field];
                balance -= 10 * count; bought.set(id, count);
                result = { activity_coin_cost: 10 * count, activity_coin: balance, items: [{ id: id + 1000, count }] };
            } else if (cmd === 99) {
                field = 'maple_market_claim_commission'; balance += commission;
                result = { claimed_coin: commission, activity_coin: balance }; commission = 0;
            } else throw new Error(`unexpected command ${cmd}`);
            return { body: { id: 2026111708, cmd, group: node(), [field]: result } };
        },
    };
    const deps = {
        '../config/sweet-potato': { SWEET_POTATO_WINDOW: { startTime: 1, endTime: 9999999999 }, SWEET_POTATO_SEED_ID: 20307, isSweetPotatoActive: () => true },
        '../utils/network': network, '../utils/proto': { types }, '../utils/utils': { getServerTimeSec: () => Math.floor(now / 1000), toNum: value => Number(value || 0) },
        './warehouse': { getBag: async () => ({ items: [{ id: 1032, count: honey }, { id: 1032, count: 20, locked: true }] }), getBagItems: bag => bag.items },
        './ranch-session': { ranchSession: { getEpoch: () => epoch, detached: fn => fn(), inFarm: async fn => { assert.equal(locks.at(-1), 'account'); return fn(); } } },
        './automation-lock': { detachedAutomation: fn => fn(), withAutomationLock: async (_name, fn) => { locks.push('account'); try { return await fn(); } finally { locks.pop(); } },
            getAutomationLockStats: () => [{ accountId: 'default', waiting: waiting ? 1 : 0 }] },
        '../config/gameConfig': { getItemById: () => ({}), getItemImageById: () => '' },
        '../activity-data/maple-market-20261125.json': { goods, priceTiers: [] },
        './friend': { getFriendsList: async () => friends.map(gid => ({ gid })) },
    };
    class ClockDate extends Date { static now() { return now; } }
    const context = { require: id => { assert.ok(deps[id], id); return deps[id]; }, module: { exports: {} }, Date: ClockDate, Intl, process: { env: {} } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/sweet-potato.js'), 'utf8'), context);
    return { calls, reports, config, settings, onRpc, advance: ms => { now += ms; }, setTime: at => { now = Date.parse(at); },
        disconnect: () => { connected = false; }, reset: () => { epoch++; }, wait: () => { waiting = true; },
        changeQuote: () => { quoteChanged = true; }, ambiguous: () => { ambiguous = true; }, share: () => { shared = true; },
        cmds: cmd => calls.filter(row => row.request?.cmd === cmd),
        run: () => context.module.exports.runSweetPotatoAutomation({ getSettings: () => settings, getConfig: () => config, getRuntime: () => runtime, setRuntime: value => { if (failPersist) throw new Error('disk write failed'); Object.assign(runtime, value); }, canRun: () => true,
            report: (...args) => reports.push(args) }),
    };
}
const saleSettings = () => ({ sweet_potato_auto_sell: true, sweet_potato_auto_exchange: true });

test('sale window boundaries, higher friend, inventory reserve, priority and once daily', async () => {
    const h = harness({ at: '2026-11-26T22:59:00+08:00', settings: saleSettings(), config: { compareAtNight: true, keepCount: 4, exchangePriority: [6, 2] } });
    await h.run(); assert.equal(h.cmds(93).length, 0); assert.equal(h.cmds(96).length, 0);
    h.advance(60000); await h.run();
    assert.equal(h.cmds(93).length, 1);
    assert.equal(h.cmds(93)[0].request.maple_market_sell.target_gid, 201);
    assert.equal(h.cmds(93)[0].request.maple_market_sell.sell_count, 6);
    assert.deepEqual(h.cmds(96).map(row => row.request.maple_market_exchange.goods_id), [6, 2]);
    h.advance(60000); await h.run(); assert.equal(h.cmds(93).length, 1); assert.equal(h.cmds(96).length, 2);
    h.setTime('2026-11-27T00:00:00+08:00'); await h.run(); assert.equal(h.cmds(93).length, 1);
});

test('custom sale time excludes start-minus-one and end, does not catch up next day', async () => {
    for (const at of ['2026-11-26T20:29:00+08:00', '2026-11-26T21:30:00+08:00', '2026-11-27T00:00:00+08:00']) {
        const h = harness({ at, settings: saleSettings(), config: { sellTime: '20:30', compareAtNight: true } }); await h.run(); assert.equal(h.cmds(93).length, 0);
    }
    const h = harness({ at: '2026-11-26T20:30:00+08:00', settings: saleSettings(), config: { sellTime: '20:30', compareAtNight: true } }); await h.run(); assert.equal(h.cmds(93).length, 1);
});

test('morning comparison is read-only once, empty priority never restored, legacy switches still gate actions', async () => {
    const h = harness({ at: '2026-11-26T10:00:00+08:00', settings: saleSettings(), config: { compareAt10: true, exchangePriority: [] } });
    await h.run(); assert.equal(h.cmds(92).length, 2); assert.equal(h.cmds(93).length, 0);
    h.advance(60000); await h.run(); assert.equal(h.cmds(92).length, 2);
    h.setTime('2026-11-26T23:00:00+08:00'); await h.run(); assert.equal(h.cmds(93).length, 1); assert.equal(h.cmds(96).length, 0);
    const disabled = harness({ settings: saleSettings(), config: { enabled: false, compareAtNight: true } }); await disabled.run(); assert.equal(disabled.calls.length, 0);
    const legacy = harness({ settings: { sweet_potato_seed_claim: true } }); await legacy.run(); assert.equal(legacy.calls.length, 1);
    const noSwitch = harness({ config: { compareAtNight: true } }); await noSwitch.run(); assert.equal(noSwitch.cmds(93).length, 0);
});

test('commission defaults to six hours and follows configured interval', async () => {
    const h = harness({ settings: { sweet_potato_commission_claim: true } }); await h.run(); assert.equal(h.cmds(99).length, 1);
    h.advance(6 * 3600000 - 60000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 1);
    h.advance(60000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 2);
    h.config.commissionIntervalHours = 1; h.advance(3600000); await h.run(); assert.equal(h.calls.filter(row => row.method === 'GetGroup').length, 3);
});

test('no sufficient price advantage or no available inventory produces no sale', async () => {
    for (const config of [{ minFriendPriceDiff: 21 }, { keepCount: 10 }]) {
        const h = harness({ settings: saleSettings(), config: { compareAtNight: true, ...config } }); await h.run(); assert.equal(h.cmds(93).length, 0); assert.equal(h.cmds(96).length, 0);
    }
});

test('disconnect, epoch cancellation and manual waiter prevent sale and cancel subsequent RPCs', async () => {
    for (const stop of ['disconnect', 'reset', 'wait']) {
        const h = harness({ settings: saleSettings(), config: { compareAtNight: true } });
        h.onRpc.fn = ({ request, options }) => { if (request.maple_market_get_shop?.target_gid === 200) { h[stop](); if (stop !== 'wait') assert.equal(options.isCancelled(), true); } };
        await h.run(); assert.equal(h.cmds(93).length, 0); assert.equal(h.cmds(92).length, 1);
    }
});

test('quote changes never fall back to own shop; submitted ambiguous sale never retries', async () => {
    const changed = harness({ settings: saleSettings(), config: { compareAtNight: true } }); changed.changeQuote(); await changed.run(); assert.equal(changed.cmds(93).length, 0);
    const h = harness({ settings: saleSettings(), config: { compareAtNight: true } }); h.ambiguous(); await h.run();
    h.advance(10 * 60000); await h.run(); assert.equal(h.cmds(93).length, 1); assert.equal(h.cmds(96).length, 0);
});

test('runtime survives reload, prevents duplicate sale and blocks uncertain exchange replay', async () => {
    const runtime = {};
    const first = harness({ settings: saleSettings(), config: { compareAtNight: true, exchangePriority: [] }, runtime });
    first.ambiguous(); await first.run(); assert.equal(runtime.saleAttempted, true);
    const reloaded = harness({ settings: saleSettings(), config: { compareAtNight: true }, runtime });
    await reloaded.run(); assert.equal(reloaded.cmds(93).length, 0); assert.equal(reloaded.cmds(96).length, 0);
    const failedWrite = harness({ settings: saleSettings(), config: { compareAtNight: true }, failPersist: true });
    await failedWrite.run(); assert.equal(failedWrite.cmds(93).length, 0);
    const blocked = harness({ settings: saleSettings(), runtime: { day: '2026-11-26', sold: true, saleAttempted: true,
        exchangeAwaiting: { goodsId: 1, coins: 100, remaining: 1, count: 1, cost: 10 } } });
    await blocked.run(); blocked.advance(600000); await blocked.run(); assert.equal(blocked.cmds(96).length, 0);
    assert.ok(blocked.reports.some(row => row[1].includes('待人工核对')));
    const commission = harness({ settings: { sweet_potato_commission_claim: true }, runtime: { commissionAt: Date.parse('2026-11-26T22:00:00+08:00') / 1000 } });
    await commission.run(); assert.equal(commission.calls.length, 0);
});

test('default priority follows screenshot; share only observes a real result without mutation or report', async () => {
    const h = harness({ settings: saleSettings(), config: { compareAtNight: true, exchangePriority: null } }); await h.run();
    assert.deepEqual(h.cmds(96).map(row => row.request.maple_market_exchange.goods_id), [1, 2, 6, 7, 8, 9, 5, 10, 4, 3]);
    const share = harness({ settings: { sweet_potato_auto_share: true } }); await share.run(); assert.equal(share.calls.length, 1); assert.equal(share.reports.length, 0);
    share.share(); share.advance(60000); await share.run(); assert.equal(share.reports.length, 1);
    assert.ok(share.calls.every(row => row.method === 'GetGroup'));
});
