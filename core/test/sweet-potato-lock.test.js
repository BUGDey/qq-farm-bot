const test = require('node:test');
const assert = require('node:assert/strict');
const proto = require('../src/utils/proto');
const { withAutomationLock, getAutomationLockStats } = require('../src/services/automation-lock');
const { ranchSession } = require('../src/services/ranch-session');
const { SWEET_POTATO_WINDOW: window } = require('../src/config/sweet-potato');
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
