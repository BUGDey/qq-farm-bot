const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const protobuf = require('protobufjs');

// Public reference commit ffa9a03ac8ba5d43e1234c0115eea54df169fe1e,
// core/tests/yishuhuanfu-proto.test.js: 2026-11-28 captured cmd97 slot.
// No encoder under test is used to manufacture these captured counter values.
const CATALOG_HEX = '0a0a080110c0843d180220010a0e080210e0d4031802201c300d38010a0c080310c0b8021802202838010a0e080410c0b80218022028300138010a0b080510b4421802203238010a0c080610e0da011802200a38010a0c080710e0da011802200a38010a0e080810e0da011802200a300138010a0c080910b891021802200a38010a0b080a10d83618022032380110eccc0d';
// Same reference's cmd96 counter/balance tail, unmodified. Grant UID and
// expiry metadata are intentionally excluded; they are irrelevant to counters.
const RECEIPT_COUNTER_HEX = '18ccce0220032810';
const RECEIPT_HEX = '08a0fe0a120608fb99061003' + RECEIPT_COUNTER_HEX;
let rootPromise;
async function protocol() {
    if (!rootPromise) rootPromise = new protobuf.Root().load(path.join(__dirname, '../src/proto/activitypb.proto'), { keepCase: true });
    const root = await rootPromise;
    const lookup = name => root.lookupType(`gamepb.activitypb.${name}`);
    return { root, types: {
        ActivityGetGroupRequest: lookup('GetGroupRequest'), ActivityGetGroupReply: lookup('GetGroupReply'),
        ActivityOperateReply: lookup('OperateReply'), MapleMarketOperateRequest: lookup('MapleMarketOperateRequest'),
    }, Catalog: lookup('MapleMarketGetGoodsListRsp'), Exchange: lookup('MapleMarketExchangeRsp') };
}

async function harness({ balance = 222828, exchanged = 13, limit = 28, limitType = 2, field5 = 0, receipt, runtime = {}, onCatalog, onExchange } = {}) {
    const proto = await protocol();
    const { types, Catalog, Exchange } = proto;
    let now = Date.parse('2026-11-28T12:00:00+08:00'), running = true, connected = true;
    const calls = [], reports = [], saved = [];
    const node = () => ({ activity: { id: 2026111708, visible: true, start_time: 1, end_time: 9999999999 },
        sweet_potato: { claims: { seed_claimed: true, shared: true }, coins: balance } });
    const network = {
        isConnected: () => connected, getUserState: () => ({ gid: 100 }),
        sendMsgAsync: async (_service, method, bytes, _timeout, options) => {
            assert.equal(options.isCancelled(), false);
            if (method === 'GetGroup') return { body: types.ActivityGetGroupReply.encode({ group: {
                activity: { id: 2026111707 }, children: [node()],
            } }).finish() };
            const request = types.MapleMarketOperateRequest.decode(bytes);
            const cmd = Number(request.cmd);
            calls.push(cmd);
            let field, result, state = node();
            if (cmd === 92) {
                field = 'maple_market_get_shop';
                const gid = request[field].target_gid;
                result = { shop: { base_price: 81, boost_value: 19, owner: { gid }, remain_quota: 1 }, can_sell: true };
            } else if (cmd === 97) {
                field = 'maple_market_get_goods_list';
                result = Catalog.decode(Buffer.from(CATALOG_HEX, 'hex'));
                result.activity_coin = balance;
                result.goods = result.goods.filter(row => Number(row.goods_id) === 2);
                Object.assign(result.goods[0], { limit_type: limitType, limit_times: limit, field_5: field5, exchanged });
                if (onCatalog) await onCatalog({ stop: () => { running = false; } });
            } else if (cmd === 96) {
                field = 'maple_market_exchange';
                const count = Number(request[field].exchange_count);
                const before = { balance, exchanged };
                if (onExchange) await onExchange({ stop: () => { running = false; }, disconnect: () => { connected = false; }, options });
                balance -= 60000 * count;
                exchanged += count;
                result = receipt ? receipt({ before, count, balance, exchanged, Exchange }) : {
                    activity_coin_cost: 60000 * count, items: [{ id: 101627, count }],
                    activity_coin: balance, exchange_count: count, exchanged,
                };
                state = node();
            } else throw new Error(`unexpected cmd ${cmd}`);
            return { body: types.ActivityOperateReply.encode({ id: 2026111708, cmd, group: state, [field]: result }).finish() };
        },
    };
    const deps = {
        '../config/sweet-potato': { SWEET_POTATO_WINDOW: { startTime: 1, endTime: 9999999999 }, SWEET_POTATO_SEED_ID: 20307, isSweetPotatoActive: () => true },
        '../utils/network': network, '../utils/proto': { types },
        '../utils/utils': { getServerTimeSec: () => Math.floor(now / 1000), toNum: value => Number(value || 0) },
        './warehouse': { getBag: async () => ({ items: [] }), getBagItems: value => value.items },
        './ranch-session': { ranchSession: { getEpoch: () => 0, detached: fn => fn(), inFarm: fn => fn() } },
        './automation-lock': { detachedAutomation: fn => fn(), withAutomationLock: async (_name, fn) => fn(), getAutomationLockStats: () => [], hasManualIntent: () => false },
        '../config/gameConfig': { getItemById: () => ({}), getItemImageById: () => '' },
        '../activity-data/maple-market-20261125.json': { goods: [{ id: 2, name: '福气金豆礼包', items: [{ id: 101627, count: 1 }] }], priceTiers: [] },
        './share': {},
    };
    class ClockDate extends Date { static now() { return now; } }
    const module = { exports: {} };
    const context = { require: id => { assert.ok(deps[id], id); return deps[id]; }, module, Date: ClockDate, Intl, process: { env: {} } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/sweet-potato.js'), 'utf8'), context);
    const service = module.exports;
    return { service, calls, reports, runtime, saved,
        exchange: count => service.operateSweetPotato('exchange', { goodsId: 2, count, expectedUnitPrice: 60000 }),
        advance: () => { now += 301000; }, resume: () => { running = true; connected = true; },
        run: () => service.runSweetPotatoAutomation({ getSettings: () => ({ sweet_potato_auto_exchange: true }),
            getConfig: () => ({ exchangePriority: [2] }), getRuntime: () => runtime, canRun: () => running,
            setRuntime: value => { Object.assign(runtime, value); saved.push(JSON.parse(JSON.stringify(value))); }, report: (...args) => reports.push(args) }),
    };
}

const validReceipt = ({ count, balance, exchanged }) => ({ activity_coin_cost: 60000 * count,
    items: [{ id: 101627, count }], activity_coin: balance, exchange_count: count, exchanged });

test('captured raw slots distinguish catalog field6, receipt field4 and receipt field5', async () => {
    const { Catalog, Exchange } = await protocol();
    const catalog = Catalog.decode(Buffer.from(CATALOG_HEX, 'hex'));
    const offer = catalog.goods.find(row => Number(row.goods_id) === 2);
    assert.equal(Number(offer.limit_times), 28);
    assert.equal(Number(offer.exchanged), 13);
    assert.equal(Object.hasOwn(offer, 'field_5'), false);
    assert.equal(Object.hasOwn(catalog.goods[0], 'field_7'), false);
    assert.equal(Number(catalog.activity_coin), 222828);
    const receipt = Exchange.decode(Buffer.from(RECEIPT_HEX, 'hex'));
    assert.equal(Number(receipt.activity_coin_cost), 180000);
    assert.equal(Number(receipt.items[0].id), 101627);
    assert.equal(Number(receipt.items[0].count), 3);
    assert.equal(Number(receipt.exchange_count), 3);
    assert.equal(Number(receipt.exchanged), 16);
    assert.equal(Number(receipt.activity_coin), 42828);
    const h = await harness({ receipt: ({ Exchange }) => Exchange.decode(Buffer.from(RECEIPT_HEX, 'hex')) });
    const result = await h.exchange(3);
    assert.equal(result.remaining, 12);
    assert.equal(result.exchanged, 16);
    assert.equal(result.coinBalance, 42828);
});

test('catalog uses cumulative field6 for every limit type and ignores unverified fields5/7', async () => {
    for (const limitType of [1, 2]) {
        const h = await harness({ limitType, field5: 27 });
        const view = await h.service.getSweetPotatoActivity();
        assert.equal(view.offers[0].exchanged, 13);
        assert.equal(view.offers[0].remaining, 15);
        assert.equal(view.offers[0].exchangeable, true);
    }
    const h = await harness({ exchanged: 30 });
    assert.equal((await h.service.getSweetPotatoActivity()).offers[0].remaining, 0);
    await assert.rejects(h.exchange(1), /限购/);
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 0);
});

test('successive receipts advance the cumulative total and stop cmd96 at the limit', async () => {
    const h = await harness({ balance: 1000000, limit: 18, limitType: 1, field5: 17 });
    assert.equal((await h.exchange(3)).remaining, 2);
    assert.equal((await h.exchange(2)).remaining, 0);
    await assert.rejects(h.exchange(1), /限购/);
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 2);
});

test('invalid receipts remain uncertain and cannot cause an immediate second mutation', async t => {
    const variants = {
        'wrong current count': value => { value.exchange_count = 16; },
        'wrong cumulative count': value => { value.exchanged = 3; },
        'missing current count': value => { delete value.exchange_count; },
        'missing cumulative count': value => { delete value.exchanged; },
        'wrong cost': value => { value.activity_coin_cost++; },
        'wrong balance': value => { value.activity_coin++; },
        'missing balance': value => { delete value.activity_coin; },
        'wrong item': value => { value.items[0].id = 204013; },
        'wrong item quantity': value => { value.items[0].count--; },
        'empty items': value => { value.items = []; },
        'negative offset item': value => { value.items = [{ id: 101627, count: 4 }, { id: 101627, count: -1 }]; },
        'zero item': value => { value.items.push({ id: 101627, count: 0 }); },
    };
    for (const [name, change] of Object.entries(variants)) await t.test(name, async () => {
        const h = await harness({ receipt: args => { const value = validReceipt(args); change(value); return value; } });
        await assert.rejects(h.exchange(3), /待核对/);
        await assert.rejects(h.exchange(3), /待核对/);
        assert.equal(h.calls.filter(cmd => cmd === 96).length, 1);
    });
});

test('only one mutation is submitted while another exchange waits for its receipt', async () => {
    let release, submitted;
    const started = new Promise(resolve => { submitted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const h = await harness({ onExchange: async () => { submitted(); await gate; } });
    const pending = h.exchange(3);
    await started;
    await assert.rejects(h.exchange(1), /正在处理/);
    release();
    assert.equal((await pending).changed, true);
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 1);
});

test('cancellation before submission does not send cmd96', async () => {
    const runtime = { day: '2026-11-28', sold: true };
    const h = await harness({ runtime, onCatalog: async ({ stop }) => stop() });
    await h.run();
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 0);
});

test('cancelled receipt retains durable pending state and reconciles without resubmitting', async () => {
    const runtime = { day: '2026-11-28', sold: true };
    const h = await harness({ runtime, onExchange: async ({ stop, options }) => { stop(); assert.equal(options.isCancelled(), true); } });
    await h.run();
    assert.ok(runtime.exchangeAwaiting);
    assert.equal(runtime.exchangeDone, false);
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 1);
    h.advance(); h.resume();
    await h.run();
    assert.equal(runtime.exchangeAwaiting, null);
    assert.equal(runtime.exchangeDone, true);
    assert.equal(h.calls.filter(cmd => cmd === 96).length, 1);
});

test('unknown receipt with unchanged server counters survives reload and never auto-retries', async () => {
    const runtime = { day: '2026-11-28', sold: true };
    const h = await harness({ runtime, onExchange: async () => { throw new Error('mock exchange transport timeout'); } });
    await h.run();
    assert.ok(runtime.exchangeAwaiting);
    assert.ok(h.saved.some(value => value.exchangeAwaiting));
    const reloaded = await harness({ runtime });
    await reloaded.run(); reloaded.advance(); await reloaded.run();
    assert.ok(runtime.exchangeAwaiting);
    assert.equal(reloaded.calls.filter(cmd => cmd === 96).length, 0);
    assert.ok(reloaded.reports.some(row => /待人工核对/.test(row[1])));
});
