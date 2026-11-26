const test = require('node:test');
const assert = require('node:assert/strict');
const proto = require('../src/utils/proto');
const { withAutomationLock, getAutomationLockStats } = require('../src/services/automation-lock');
const { ranchSession } = require('../src/services/ranch-session');
const { SWEET_POTATO_WINDOW: window } = require('../src/config/sweet-potato');
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { resolve, promise }; };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('background activity queues behind its creator account lock before taking a scene', async t => {
    await proto.loadProto();
    const network = require('../src/utils/network');
    t.mock.method(Date, 'now', () => window.startTime * 1000);
    t.mock.method(network, 'isConnected', () => true);
    let reads = 0;
    t.mock.method(network, 'sendMsgAsync', async () => {
        reads++;
        assert.equal(getAutomationLockStats().find(lock => lock.accountId === 'default').current, 'sweet-potato.sweet_potato_seed_claim');
        return { body: proto.types.ActivityGetGroupReply.encode({ group: { activity: { id: 2026111707 }, children: [{
            activity: { id: 2026111708, visible: true, start_time: window.startTime, end_time: window.endTime },
            sweet_potato: { claims: { seed_claimed: true } },
        }] } }).finish() };
    });
    const modulePath = require.resolve('../src/services/sweet-potato');
    delete require.cache[modulePath];
    t.after(() => delete require.cache[modulePath]);
    const { runSweetPotatoAutomation } = require(modulePath);
    let background;
    await withAutomationLock('activity-parent', () => ranchSession.inFarm(async () => {
        background = runSweetPotatoAutomation({ getSettings: () => ({ sweet_potato_seed_claim: true }), canRun: () => true, report: () => {} });
        await flush();
        assert.equal(reads, 0, 'background cannot borrow the still-active parent account lock');
        assert.equal(ranchSession.snapshot().queued, 0, 'must wait for account mutex without occupying/queuing a scene');
        assert.equal(getAutomationLockStats().find(lock => lock.accountId === 'default').waiting, 1);
    }));
    await background;
    assert.equal(reads, 1);
    assert.equal(getAutomationLockStats().find(lock => lock.accountId === 'default').locked, false);
});

test('automatic comparison yields to a manual waiter without submitting any sale', async t => {
    await proto.loadProto();
    const network = require('../src/utils/network');
    const friend = require('../src/services/friend');
    const warehouse = require('../src/services/warehouse');
    t.mock.method(Date, 'now', () => Date.parse('2026-11-26T23:00:00+08:00'));
    t.mock.method(network, 'isConnected', () => true);
    t.mock.method(network, 'getUserState', () => ({ gid: 100 }));
    t.mock.method(warehouse, 'getBag', async () => ({ items: [{ id: 1032, count: 10 }] }));
    t.mock.method(warehouse, 'getBagItems', bag => bag.items);
    t.mock.method(friend, 'getFriendsList', async () => [{ gid: 200, name: 'One' }, { gid: 201, name: 'Two' }]);
    const entered = deferred();
    const finish = deferred();
    const calls = [];
    const node = { activity: { id: 2026111708, visible: true, start_time: window.startTime, end_time: window.endTime }, sweet_potato: { claims: {} } };
    t.mock.method(network, 'sendMsgAsync', async (_service, method, bytes) => {
        if (method === 'GetGroup') return { body: proto.types.ActivityGetGroupReply.encode({ group: { activity: { id: 2026111707 }, children: [node] } }).finish() };
        const request = proto.types.MapleMarketOperateRequest.decode(bytes);
        assert.equal(Number(request.cmd), 92, 'no sell command may be submitted or retried');
        const gid = Number(request.maple_market_get_shop.target_gid);
        calls.push(gid);
        if (gid === 200) { entered.resolve(); await finish.promise; }
        return { body: proto.types.ActivityOperateReply.encode({ id: 2026111708, cmd: 92, group: node, maple_market_get_shop: {
            shop: { owner: { gid }, base_price: 100, boost_value: 20, remain_quota: 10 }, can_sell: true,
        } }).finish() };
    });
    const modulePath = require.resolve('../src/services/sweet-potato');
    delete require.cache[modulePath];
    t.after(() => delete require.cache[modulePath]);
    const { runSweetPotatoAutomation } = require(modulePath);
    const background = runSweetPotatoAutomation({ getSettings: () => ({ sweet_potato_auto_sell: true }), getConfig: () => ({ compareAtNight: true }), canRun: () => true, report: (_title, message, failed) => { assert.equal(failed, undefined, message); } });
    await Promise.race([entered.promise, background.then(() => { throw new Error(`automation ended before friend query: ${JSON.stringify(calls)}`); })]);
    let manualRan = false;
    const manual = withAutomationLock('manual.quotes', () => ranchSession.inFarm(() => { manualRan = true; }));
    await flush();
    assert.equal(manualRan, false);
    finish.resolve();
    await Promise.all([background, manual]);
    assert.equal(manualRan, true);
    assert.deepEqual(calls, [200], 'remaining friends should wait for a later timer');
});
