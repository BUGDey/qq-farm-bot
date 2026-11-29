const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function fixture(fetch, opts = {}) {
    let now = 1000;
    const exports = {};
    const logs = [];
    const warns = [];
    const state = { interactCalls: 0 };
    const context = { module: { exports }, process: { env: {} }, Date: { now: () => now },
        require: name => {
            if (name === './friend-api') return { getAllFriends: fetch };
            if (name === './interact') return { getInteractRecords: async () => {
                state.interactCalls++;
                if (opts.interactThrows) throw Error('interact offline');
                return opts.interactRecords || [];
            } };
            if (name === '../utils/utils') return { toNum: Number, log: (...a) => logs.push(a), logWarn: (...a) => warns.push(a) };
            if (name === '../utils/network') return { getUserState: () => ({ gid: 99 }) };
            return {};
        } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/friend-land-analyzer.js'), 'utf8'), context);
    return { ...context.module.exports, advance: ms => { now += ms; }, logs, warns, state };
}
test('shared list cache merges concurrent reads and refreshes after five minutes', async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; return { game_friends: [{ gid: calls, name: 'friend' }] }; });
    const [a, b] = await Promise.all([f.getFriendsList(), f.getFriendsList(true)]);
    assert.equal(calls, 1); assert.equal(a, b);
    await f.getFriendsList(); assert.equal(calls, 1);
    f.advance(300000); await f.getFriendsList(); assert.equal(calls, 2);
    f.setFriendsListCache(null); await f.getFriendsList(); assert.equal(calls, 3);
});
test('empty successful refreshes are rate limited', async () => {
    let calls = 0;
    const f = fixture(async () => { calls++; return { game_friends: [] }; });
    await f.getFriendsList(); await f.getFriendsList(); assert.equal(calls, 1);
    f.advance(300000); await f.getFriendsList(); assert.equal(calls, 2);
});
test('force flag reaches API and failed refresh preserves cache without reporting success', async () => {
    const flags = [];
    const f = fixture(async force => {
        flags.push(force);
        if (flags.length === 2) throw Error('offline');
        return { game_friends: [{ gid: 11, name: 'old' }] };
    });
    const old = await f.getFriendsList();
    await assert.rejects(f.getFriendsList(true), /offline/);
    assert.equal(f.getFriendsListCache(), old);
    await f.getFriendsList();
    assert.deepEqual(flags, [false, true, false]);
});
test('all failed QQ batches reject before replacing cache while partial data remains usable', async () => {
    let calls = 0;
    const f = fixture(async () => ++calls === 1
        ? { game_friends: [{ gid: 11, name: 'old' }] }
        : { game_friends: [], qqSyncDiagnostics: { failedBatches: 2, returned: 0 } });
    const old = await f.getFriendsList();
    await assert.rejects(f.getFriendsList(true), /已保留/);
    assert.equal(f.getFriendsListCache(), old);
});

test('missing friend avatars are backfilled from visitor records by gid', async () => {
    const f = fixture(async () => ({ game_friends: [
        { gid: 11, name: 'a', avatar_url: '' },
        { gid: 12, name: 'b', avatar_url: 'https://q1.qlogo.cn/keep' },
        { gid: 13, name: 'c' },
    ] }), { interactRecords: [
        { visitorGid: 11, avatarUrl: 'https://q1.qlogo.cn/a' },
        { visitorGid: 12, avatarUrl: 'https://q1.qlogo.cn/should-not-override' },
        { visitorGid: 11, avatarUrl: 'https://q1.qlogo.cn/a-later' },
        { visitorGid: 14, avatarUrl: '' },
    ] });
    const friends = await f.getFriendsList(true);
    const byGid = new Map(friends.map(friend => [friend.gid, friend.avatarUrl]));
    assert.equal(byGid.get(11), 'https://q1.qlogo.cn/a');
    assert.equal(byGid.get(12), 'https://q1.qlogo.cn/keep');
    assert.equal(byGid.get(13), '');
    assert.equal(f.state.interactCalls, 1);
});

test('avatar backfill is skipped when all friends have avatars and never breaks listing', async () => {
    const full = fixture(async () => ({ game_friends: [{ gid: 11, name: 'a', avatar_url: 'https://x/a' }] }));
    const fullFriends = await full.getFriendsList(true);
    assert.equal(full.state.interactCalls, 0);
    assert.equal(fullFriends[0].avatarUrl, 'https://x/a');
    assert.equal(full.warns.length, 0);

    const broken = fixture(async () => ({ game_friends: [{ gid: 11, name: 'a' }] }), { interactThrows: true });
    const brokenFriends = await broken.getFriendsList(true);
    assert.equal(brokenFriends.length, 1);
    assert.equal(brokenFriends[0].avatarUrl, '');
    assert.ok(broken.warns.some(args => String(args[1] || '').includes('avatar_url')));
});

test('empty visitor discovery retries after cooldown and keeps existing excluded GIDs', async () => {
    let now = 1000, calls = 0, known = [9];
    const context = { module: { exports: {} }, process: { env: {} }, Date: { now: () => now },
        require: name => {
            if (name === '../models/store') return { getKnownFriendGids: () => known,
                getFriendBlacklist: () => [9], applyConfigSnapshot: patch => { known = patch.knownFriendGids; } };
            if (name === '../utils/utils') return { toNum: Number, log() {}, logWarn() {} };
            if (name === './interact') return { getInteractRecords: async () => {
                calls++; return calls === 1 ? [] : [{ visitorGid: 10 }];
            } };
            return {};
        } };
    const source = fs.readFileSync(path.join(__dirname, '../src/services/friend-api.js'), 'utf8');
    vm.runInNewContext(`${source}\nmodule.exports.retryVisitors = syncKnownFriendGidsFromRecentVisitorsOnce;`, context);
    const retry = context.module.exports.retryVisitors;
    await retry(true); await retry(true); assert.equal(calls, 1);
    now += 300000; await retry(true); assert.equal(calls, 2);
    assert.deepEqual(Array.from(known), [9, 10]);
    now += 300000; await retry(true); assert.equal(calls, 2);
});
