const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const proto = require('../src/utils/proto');
const { SWEET_POTATO_WINDOW } = require('../src/config/sweet-potato');

const ACTIVITY_ID = 2026111708;
const GROUP_ID = 2026111707;
const INITIAL_TIME = SWEET_POTATO_WINDOW.startTime + 3600;
const bytes = (...parts) => Buffer.concat(parts);
// Assemble independent wire fixtures by field number, never with proto.encode.
function varint(value) {
    let remaining = BigInt(value);
    const result = [];
    do {
        let next = Number(remaining & 127n);
        remaining >>= 7n;
        if (remaining) next |= 128;
        result.push(next);
    } while (remaining);
    return Buffer.from(result);
}
const scalar = (field, value) => bytes(varint(field * 8), varint(value));
const message = (field, body) => bytes(varint(field * 8 + 2), varint(body.length), body);
function rawState(state) {
    return bytes(
        message(1, bytes(scalar(1, 0), scalar(2, Number(state.claimed)))),
        message(2, bytes(scalar(1, state.shareBonus), scalar(3, state.shareAt))),
        scalar(3, 170660),
        message(4, Buffer.from('080110001800', 'hex')),
        scalar(5, 100), scalar(6, state.boost), scalar(7, 10000), scalar(13, 1),
    );
}
function rawNode(state) {
    return bytes(message(1, bytes(
        scalar(1, ACTIVITY_ID), scalar(6, SWEET_POTATO_WINDOW.startTime),
        scalar(7, SWEET_POTATO_WINDOW.endTime), scalar(20, 1),
    )), message(130, rawState(state)));
}
function rawGroup(state) {
    return message(1, bytes(message(1, scalar(1, GROUP_ID)), message(2, rawNode(state))));
}
function rawShareReply(state) {
    return bytes(scalar(1, ACTIVITY_ID), scalar(2, 98), message(3, rawNode(state)),
        // seed={20307,5}; price=102; unknown3=7; self shop={gid100,key"k"}.
        message(198, Buffer.from('0a0608d39e011005106618072205086412016b28c0573001', 'hex')));
}
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function fixture(t, platform = 'wx') {
    const h = {
        now: INITIAL_TIME, connected: true, writes: 0, checks: 0, reports: 0, reads: 0,
        state: { claimed: false, boost: 0, shareBonus: 0, shareAt: 0 },
    };
    t.mock.method(Date, 'now', () => h.now * 1000);
    const network = {
        isConnected: () => h.connected,
        getUserState: () => ({ gid: 100, platform }),
        sendMsgAsync: async (service, method, request) => {
            assert.equal(service, 'gamepb.activitypb.ActivityService');
            if (method === 'GetGroup') {
                assert.equal(Buffer.from(request).toString('hex'), '08db8590c607');
                h.reads++;
                return { body: rawGroup(h.state) };
            }
            assert.equal(method, 'Operate');
            assert.equal(Buffer.from(request).toString('hex'), '08dc8590c6071062b20c00');
            h.writes++;
            h.state.claimed = true;
            if (h.writeError) throw new Error(h.writeError);
            return { body: rawShareReply(h.state) };
        },
    };
    const share = {
        checkCanShare: async () => {
            h.checks++;
            return { can_share: h.canShare !== false };
        },
        reportActivityShare: async (...args) => {
            assert.deepEqual(args, [28, 2017]);
            h.reports++;
            if (h.onReport) return h.onReport();
            h.confirm();
        },
    };
    h.confirm = () => Object.assign(h.state, { boost: 15, shareBonus: 15, shareAt: h.now });
    const filename = require.resolve('../src/services/sweet-potato');
    const actualRequire = createRequire(filename);
    const isolated = { exports: {} };
    const load = id => id === '../utils/network' ? network : id === './share' ? share : actualRequire(id);
    vm.runInThisContext('(function(require,module,exports){' + fs.readFileSync(filename, 'utf8') + '\n})', { filename })(load, isolated, isolated.exports);
    h.service = isolated.exports;
    return h;
}

test.before(() => proto.loadProto());

for (const platform of ['qq', 'wx']) {
    test(`${platform}: raw state actions do not prevent a real dated share boost`, async t => {
        const h = fixture(t, platform);
        const before = await h.service.readSweetPotatoProgress();
        assert.equal(before.canClaimSeed, true);
        assert.equal(before.canShare, true);
        assert.equal(before.shared, false);
        assert.equal(before.capacity, 10000);
        assert.equal(before.priceRateBp, 0);
        assert.equal(before.commissionCount, 0);
        const result = await h.service.operateSweetPotato('share');
        assert.equal(result.changed, true);
        assert.equal(result.boost, 15);
        assert.equal(result.finalPrice, 115, 'cmd98 price102/unknown7 cannot confirm the final price');
        assert.equal(result.seed.count, 5);
        assert.deepEqual([h.writes, h.checks, h.reports], [1, 1, 1]);
        assert.equal((await h.service.operateSweetPotato('share')).changed, false);
        assert.deepEqual([h.writes, h.checks, h.reports], [1, 1, 1]);
    });
}

test('claims and stale, future or mismatched timestamps cannot certify a daily boost', async t => {
    const h = fixture(t);
    h.state.claimed = true;
    h.state.boost = 15;
    h.state.shareBonus = 15;
    for (const timestamp of [0, h.now - 86400, h.now + 1]) {
        h.state.shareAt = timestamp;
        const progress = await h.service.readSweetPotatoProgress();
        assert.equal(progress.shared, false);
        assert.equal(progress.canShare, true);
    }
    h.state.shareAt = h.now;
    h.state.shareBonus = 14;
    assert.equal((await h.service.readSweetPotatoProgress()).shared, false);
    h.state.shareBonus = 15;
    assert.equal((await h.service.readSweetPotatoProgress()).shared, true);
});

test('an existing claim repairs the report without submitting cmd98 again', async t => {
    const h = fixture(t);
    h.state.claimed = true;
    const result = await h.service.operateSweetPotato('share');
    assert.equal(result.changed, true);
    assert.equal(result.seed, null);
    assert.deepEqual([h.writes, h.checks, h.reports], [0, 1, 1]);
});

test('CheckCanShare false is honored and cannot produce a success receipt', async t => {
    const h = fixture(t);
    h.canShare = false;
    await assert.rejects(h.service.operateSweetPotato('share'), /CheckCanShare/);
    assert.deepEqual([h.writes, h.checks, h.reports], [1, 1, 0]);
    await assert.rejects(h.service.operateSweetPotato('share'), /稍后刷新/);
    assert.deepEqual([h.writes, h.checks, h.reports], [1, 1, 0]);
});

test('a lost ReportShare reply still reads and confirms an actually applied boost', async t => {
    const h = fixture(t);
    h.onReport = () => { h.confirm(); throw new Error('report response lost'); };
    const result = await h.service.operateSweetPotato('share');
    assert.equal(result.changed, true);
    assert.equal(result.boost, 15);
    assert.equal(result.shareReported, false);
    assert.match(result.shareReportError, /response lost/);
    assert.equal(h.reads, 2);
    h.now += 301;
    h.onReport = () => h.confirm();
    assert.equal((await h.service.operateSweetPotato('share')).changed, false);
    assert.deepEqual([h.writes, h.checks, h.reports], [1, 2, 2]);
});

test('uncertain share mutation retries only report and read after five minutes', async t => {
    const h = fixture(t);
    h.writeError = 'mutation response lost';
    h.onReport = () => { throw new Error('report response lost'); };
    await assert.rejects(h.service.operateSweetPotato('share'), /结果待核对/);
    await assert.rejects(h.service.operateSweetPotato('share'), /稍后刷新/);
    assert.deepEqual([h.writes, h.checks, h.reports], [1, 1, 1]);
    h.now += 301;
    h.onReport = () => h.confirm();
    const result = await h.service.operateSweetPotato('share');
    assert.equal(result.changed, true);
    assert.equal(result.seed, null, 'lost seed receipt cannot invent a seed grant');
    assert.deepEqual([h.writes, h.checks, h.reports], [1, 2, 2]);
});

test('concurrent manual sharing cannot submit a second activity mutation', async t => {
    const h = fixture(t);
    const entered = deferred();
    const release = deferred();
    h.onReport = async () => { entered.resolve(); await release.promise; h.confirm(); };
    const first = h.service.operateSweetPotato('share');
    await entered.promise;
    await assert.rejects(h.service.operateSweetPotato('share'), /活动操作正在处理/);
    release.resolve();
    assert.equal((await first).changed, true);
    assert.equal(h.writes, 1);
});

test('disconnect after reporting prevents a success result and another mutation', async t => {
    const h = fixture(t);
    h.onReport = () => { h.confirm(); h.connected = false; };
    await assert.rejects(h.service.operateSweetPotato('share'), /取消/);
    assert.equal(h.reads, 1);
    h.connected = true;
    assert.equal((await h.service.operateSweetPotato('share')).changed, false);
    assert.equal(h.writes, 1);
});

test('a receipt crossing a Beijing day boundary cannot confirm the old daily flow', async t => {
    const h = fixture(t);
    h.onReport = () => { h.now += 86400; h.confirm(); };
    await assert.rejects(h.service.operateSweetPotato('share'), /分享状态已变化/);
    assert.equal(h.writes, 1);
    h.state = { claimed: false, boost: 0, shareBonus: 0, shareAt: 0 };
    h.onReport = () => h.confirm();
    assert.equal((await h.service.operateSweetPotato('share')).changed, true);
    assert.equal(h.writes, 2, 'the next day has its own share transaction');
});
