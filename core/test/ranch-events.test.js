const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createRanchScheduler } = require('../src/services/ranch-scheduler');
const { attachRanchAutomationEvents } = require('../src/services/ranch-automation-events');

function fixture() {
    let clock = 10000;
    const scheduler = createRanchScheduler({ now: () => clock, random: () => 0 });
    let enabled = true;
    const settings = () => ({ autoCollect: enabled });
    const policy = () => ({ farmMin: 60, farmMax: 60 });
    const status = () => scheduler.status(settings(), policy()).farm;
    const tick = run => scheduler.tick({ settings, policy, run });
    const wake = () => { status(); return scheduler.wake('farm'); };
    return { scheduler, status, tick, wake, setTime: value => { clock = value; }, disable: () => { enabled = false; } };
}

test('wake coalesces bursts, bounds reentry and cannot enable a disabled queue', async () => {
    const f = fixture();
    await f.tick(async () => {});
    assert.equal(f.wake(), true);
    assert.equal(f.status().nextAt, 11000);
    f.setTime(10500);
    assert.equal(f.wake(), false);
    assert.equal(f.status().nextAt, 11000);
    f.setTime(11000);
    await f.tick(async () => {});
    assert.equal(f.wake(), true);
    assert.equal(f.status().nextAt, 31000);
    f.disable();
    assert.equal(f.wake(), false);
    assert.equal(f.status().enabled, false);
    assert.equal(f.status().nextAt, 0);
});

test('push during an awaited run survives finally and cannot bypass failure backoff', async () => {
    for (const fails of [false, true]) {
        const f = fixture();
        let finish;
        const job = f.tick(() => new Promise((resolve, reject) => { finish = () => fails ? reject(Error('offline fixture')) : resolve(); }));
        assert.equal(f.wake(), true);
        finish();
        if (fails) await assert.rejects(job, /offline fixture/);
        else await job;
        assert.equal(f.status().nextAt, fails ? 70000 : 11000);
        assert.equal(f.wake(), false);
    }
});

test('reset discards old pending events and completion cannot restore them', async () => {
    const f = fixture();
    let finish;
    const job = f.tick(() => new Promise(resolve => { finish = resolve; }));
    f.wake();
    f.scheduler.reset();
    finish(); await job;
    assert.equal(f.status().nextAt, 10000);
    await f.tick(async () => {});
    assert.equal(f.status().nextAt, 70000);
});

test('adapter validates events, only reschedules accepted wake and detaches idempotently', () => {
    const events = new EventEmitter();
    const calls = [];
    let wakes = 0;
    const detach = attachRanchAutomationEvents({ events, service: { noteAutomationEvent: event => { calls.push(event); return calls.length === 1; } }, onWake: () => wakes++ });
    for (const event of [{ type: 'unknown' }, { type: 'prefix.gamepb.shoppb.RotationShopNotify' }, { type: 'gamepb.itempb.ItemNotify', id: 1008, delta: 0 }]) events.emit('ranchAutomationInvalidate', event);
    events.emit('ranchAutomationInvalidate', { type: 'gamepb.shoppb.RotationShopNotify' });
    events.emit('ranchAutomationInvalidate', { type: 'gamepb.homesteadpb.FacilitiesNotify' });
    assert.equal(calls.length, 2);
    assert.equal(wakes, 1);
    detach(); detach();
    assert.equal(events.listenerCount('ranchAutomationInvalidate'), 0);
});
