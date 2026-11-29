const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const proto = require('../src/utils/proto');
const { SWEET_POTATO_WINDOW: window, isSweetPotatoActive } = require('../src/config/sweet-potato');

// Real protobuf round trips, with an isolated service and no socket/account/store.
async function harness({ seedClaimed = false, actions, settlement = false, receipt = 'ok', config = {}, settings = { sweet_potato_seed_claim: true } } = {}) {
    await proto.loadProto();
    const { types } = proto;
    let now = (window.startTime + 60) * 1000;
    let connected = true, runnable = true, epoch = 0;
    const calls = [], reports = [];
    const activity = { id: 2026111708, visible: true, start_time: window.startTime, end_time: window.endTime,
        ...(settlement ? { settle_start_time: window.startTime } : {}) };
    const node = () => ({ activity, sweet_potato: { claims: { seed_claimed: seedClaimed },
        ...(actions === undefined ? {} : { actions }) } });
    const hooks = { onRead: null, onWrite: null };
    const network = {
        isConnected: () => connected,
        getUserState: () => ({ gid: 100 }),
        sendMsgAsync: async (_service, method, body, _timeout, options) => {
            if (options.isCancelled()) throw new Error('cancelled');
            calls.push(method);
            if (method === 'GetGroup') {
                if (hooks.onRead) hooks.onRead();
                return { body: types.ActivityGetGroupReply.encode({ group: {
                    activity: { id: 2026111707 }, children: [node()],
                } }).finish() };
            }
            const request = types.ActivityOperateRequest.decode(body);
            assert.equal(Number(request.id), 2026111708);
            assert.equal(Number(request.cmd), 91);
            assert.ok(request.sweet_potato_seed_claim);
            if (hooks.onWrite) hooks.onWrite(options);
            if (receipt === 'timeout') throw new Error('response timeout');
            if (receipt === 'ok') seedClaimed = true;
            return { body: types.ActivityOperateReply.encode({
                id: receipt === 'bad-id' ? 2026111707 : 2026111708,
                cmd: receipt === 'bad-cmd' ? 92 : 91, group: node(),
                sweet_potato_seed_claim: { rewards: [{ id: receipt === 'bad-reward' ? 1032 : 20307,
                    count: receipt === 'zero-reward' ? 0 : 28 }] },
            }).finish() };
        },
    };
    class ClockDate extends Date { static now() { return now; } }
    const deps = {
        '../config/sweet-potato': { SWEET_POTATO_WINDOW: window, SWEET_POTATO_SEED_ID: 20307,
            isSweetPotatoActive: (time = Math.floor(now / 1000)) => isSweetPotatoActive(time) },
        '../utils/network': network, '../utils/proto': { types },
        '../utils/utils': { getServerTimeSec: () => Math.floor(now / 1000), toNum: value => Number(value || 0) },
        './warehouse': {},
        './ranch-session': { ranchSession: { getEpoch: () => epoch, detached: fn => fn(), inFarm: fn => fn() } },
        './automation-lock': { detachedAutomation: fn => fn(), withAutomationLock: (_key, fn) => fn(),
            getAutomationLockStats: () => [], hasManualIntent: () => false },
        '../config/gameConfig': {}, '../activity-data/maple-market-20261125.json': { goods: [], priceTiers: [] },
    };
    const context = { require: id => { assert.ok(deps[id], id); return deps[id]; },
        module: { exports: {} }, Date: ClockDate, Intl, process: { env: {} } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/sweet-potato.js'), 'utf8'), context);
    const service = context.module.exports;
    return { service, calls, reports, hooks, settings, config,
        writes: () => calls.filter(method => method === 'Operate').length,
        advance: ms => { now += ms; }, disconnect: () => { connected = false; },
        cancel: () => { runnable = false; }, resetEpoch: () => { epoch++; },
        claim: () => service.claimSweetPotatoSeeds(() => runnable),
        run: () => service.runSweetPotatoAutomation({ getSettings: () => settings, getConfig: () => config,
            canRun: () => runnable, report: (...args) => reports.push(args) }),
        normalized: () => service.normalizeSweetPotato(types.ActivityGetGroupReply.decode(
            types.ActivityGetGroupReply.encode({ group: node() }).finish()).group),
    };
}

test('real protobuf recent action numbers never gate seed claims', async () => {
    for (const [actions, seedClaimed, settlement, expected] of [
        [undefined, false, false, true], [{}, false, false, true],
        [{ field_1: 1, field_2: 0, field_3: 0 }, false, false, true],
        [{ field_1: 0, field_2: 0, field_3: 0 }, false, false, true],
        [undefined, true, false, false], [{ field_1: 1 }, true, false, false],
        [undefined, false, true, false], [{ field_1: 1 }, false, true, false],
    ]) {
        const h = await harness({ actions, seedClaimed, settlement });
        assert.equal(h.normalized().canClaimSeed, expected);
        await h.run();
        assert.equal(h.writes(), expected ? 1 : 0);
        if (expected) {
            assert.equal(h.reports.length, 1);
            assert.match(h.reports[0][1], /28/);
            h.advance(60000); await h.run();
            assert.equal(h.writes(), 1, 'confirmed claimed state must not repeat');
        }
    }
});

test('literal action wire preserves numeric zero and does not create permission bools', async () => {
    await proto.loadProto();
    const type = proto.getRoot().lookupType('gamepb.activitypb.MapleMarketActionSlot');
    const slot = type.decode(Buffer.from('080110001800', 'hex'));
    assert.equal(Number(slot.field_1), 1);
    assert.equal(Number(slot.field_2), 0);
    assert.equal(Number(slot.field_3), 0);
    assert.ok(Object.hasOwn(slot, 'field_2'));
    assert.ok(Object.hasOwn(slot, 'field_3'));
    assert.equal(slot.seed_unclaimed, undefined);
    assert.equal(slot.share_unclaimed, undefined);
});

test('seed runner respects action switch, master switch, connectivity and cancellation', async () => {
    for (const options of [{ settings: {} }, { config: { enabled: false } }]) {
        const h = await harness(options); await h.run(); assert.equal(h.calls.length, 0);
    }
    for (const stop of ['disconnect', 'cancel']) {
        const h = await harness(); h[stop](); await h.run(); assert.equal(h.calls.length, 0);
    }
    for (const stop of ['disconnect', 'cancel', 'resetEpoch', 'disable-action', 'disable-master']) {
        const h = await harness();
        h.hooks.onRead = () => {
            if (stop === 'disable-action') h.settings.sweet_potato_seed_claim = false;
            else if (stop === 'disable-master') h.config.enabled = false;
            else h[stop]();
        };
        await h.run(); assert.equal(h.writes(), 0, stop);
    }
});

test('bad receipts and uncertain writes keep the existing 300 second duplicate-write guard', async () => {
    for (const receipt of ['bad-id', 'bad-cmd', 'bad-reward', 'zero-reward', 'unclaimed', 'timeout']) {
        const h = await harness({ receipt });
        await h.run();
        assert.equal(h.writes(), 1, receipt);
        assert.equal(h.reports.length, 1);
        assert.equal(h.reports[0][2], true);
        h.advance(60000); await h.run();
        assert.equal(h.writes(), 1, `${receipt}: runner must not replay an uncertain write during cooldown`);
        await assert.rejects(h.claim(), /待确认/);
        assert.equal(h.writes(), 1);
    }
});

test('concurrent seed callers share a single mutation', async () => {
    const h = await harness({ actions: {} });
    const [first, second] = await Promise.all([h.claim(), h.claim()]);
    assert.equal(first.changed, true); assert.equal(second.changed, true);
    assert.equal(h.writes(), 1);
});
