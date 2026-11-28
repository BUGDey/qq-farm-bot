'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const lock = require('../src/services/automation-lock');
const { createRanchSession } = require('../src/services/ranch-session');

const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
const manualSource = source.slice(source.indexOf('async function handleApiCall(msg)'), source.indexOf('let friendOptionsSync ='));
const internalSource = source.slice(source.indexOf('async function handleApiCallInternal(msg)'), source.indexOf('async function handleApiCallInScene(msg)'));
const deferred = () => {
    let resolve;
    const promise = new Promise(yes => { resolve = yes; });
    return { promise, resolve };
};
const flush = () => new Promise(resolve => setImmediate(resolve));
let sequence = 0;

function harness() {
    const accountId = `records-offline-${++sequence}`;
    const session = createRanchSession({ minDwellMs: 0 });
    const responses = [], events = [], acquisitions = [];
    const state = {
        MANUAL_WRITE_METHODS: new Set(['operateSweetPotato', 'sellItems']),
        AutomationBusyError: lock.AutomationBusyError,
        beginManualIntent: () => { events.push('intent:begin'); lock.beginManualIntent(accountId); },
        endManualIntent: () => { events.push('intent:end'); lock.endManualIntent(accountId); },
        holdFriendSyncPause: () => { state.friendSyncPaused = true; },
        scheduleFriendSyncResume: () => { state.friendSyncPaused = false; },
        withAutomationLock: (label, run, options) => {
            acquisitions.push(label);
            assert.equal(session.insideActiveScene(), false, 'account mutex must be requested outside a scene lease');
            return lock.withAutomationLock(label, run, { ...options, accountId });
        },
        require: name => {
            assert.equal(name, '../services/ranch-session');
            return { ranchSession: session };
        },
        withResourceVersion: run => run(),
        runWithRequestPriority: (priority, run) => { events.push(`priority:${priority}`); return run(); },
        sendToMaster: response => responses.push(response),
        serializeWorkerError: err => ({ code: err.code }),
        classifyError: err => ({ errorType: err.errorType }),
        handleApiCallInScene: async msg => {
            assert.equal(session.insideActiveScene(), true);
            const result = [];
            for (const rpc of ['GetGroup', 'Operate:95']) {
                await session.run('gamepb.activitypb.ActivityService', rpc, async () => {
                    events.push(rpc);
                    result.push(rpc);
                });
            }
            state.sendToMaster({ type: 'api_response', id: msg.id, result, cursor: msg.args[1] });
        },
        friendSyncPaused: false,
        batchInviteRunning: false,
    };
    vm.createContext(state);
    vm.runInContext(`${manualSource}\n${internalSource}`, state);
    const automatic = (run, options) => lock.withAutomationLock('scheduler.tick', run, { ...options, accountId });
    const stats = () => lock.getAutomationLockStats().find(row => row.accountId === accountId);
    const records = () => state.handleApiCall({ id: 95, method: 'operateSweetPotato', args: ['records', { offset: 4 }] });
    return { state, session, events, responses, acquisitions, automatic, stats, records, accountId };
}

test('records completes while a long automation batch still owns its account mutex', async () => {
    const h = harness(), entered = deferred(), finish = deferred();
    const running = h.automatic(async () => { entered.resolve(); await finish.promise; });
    await entered.promise;
    try {
        await h.records();
        assert.equal(h.stats().locked, true, 'read must not release the automation mutex');
        assert.equal(h.stats().waiting, 0, 'read must never join the 30-second mutex queue');
        assert.deepEqual(h.acquisitions, []);
        assert.deepEqual(h.events, ['intent:begin', 'priority:foreground', 'GetGroup', 'Operate:95', 'intent:end']);
        assert.equal(h.responses[0].cursor.offset, 4);
        assert.equal(lock.hasManualIntent(h.accountId), false);
    } finally { finish.resolve(); await running; }
});

test('records waits for the current mutation scene to drain then runs before the account batch finishes', async () => {
    const h = harness(), submitted = deferred(), drain = deferred(), boundary = deferred(), finish = deferred();
    const running = h.automatic(async () => {
        await h.session.inFarm(async () => {
            await h.session.run('gamepb.activitypb.ActivityService', 'Sell', async () => {
                h.events.push('sell:submitted'); submitted.resolve(); await drain.promise; h.events.push('sell:drained');
            });
        });
        boundary.resolve();
        await finish.promise;
    });
    await submitted.promise;
    const read = h.records();
    await flush();
    assert.equal(h.responses.length, 0);
    assert.equal(h.stats().locked, true);
    assert.equal(h.session.snapshot().queued, 1);
    drain.resolve();
    try {
        await boundary.promise;
        await read;
        assert.equal(h.stats().locked, true);
        assert.ok(h.events.indexOf('sell:drained') < h.events.indexOf('GetGroup'));
        assert.equal(h.responses.length, 1);
    } finally { finish.resolve(); await running; }
});

test('manual records gets the next scene boundary ahead of queued automatic work', async () => {
    const h = harness(), submitted = deferred(), drain = deferred();
    const active = h.session.inRanch(async () => {
        submitted.resolve(); await drain.promise; h.events.push('ranch:drained');
    });
    await submitted.promise;
    const queued = h.session.detached(() => h.session.inFarm(() => h.events.push('automatic:next')));
    const read = h.records();
    await flush();
    drain.resolve();
    await Promise.all([active, queued, read]);
    assert.ok(h.events.indexOf('Operate:95') < h.events.indexOf('automatic:next'));
});

for (const action of ['sell', 'exchange', 'claim', 'share', 'commission', 'unknown']) {
    test(`${action} still waits for the account mutex before entering a scene`, async () => {
        const h = harness(), entered = deferred(), finish = deferred();
        const running = h.automatic(async () => { entered.resolve(); await finish.promise; });
        await entered.promise;
        const mutation = h.state.handleApiCall({ id: 1, method: 'operateSweetPotato', args: [action, {}] });
        await flush();
        assert.deepEqual(h.acquisitions, ['manual.operateSweetPotato']);
        assert.equal(h.stats().waiting, 1);
        assert.equal(h.session.snapshot().queued, 0, 'never hold a scene while waiting for account mutex');
        assert.equal(h.responses.length, 0);
        finish.resolve();
        await Promise.all([running, mutation]);
        assert.equal(h.responses.length, 1);
        assert.equal(lock.hasManualIntent(h.accountId), false);
    });
}

test('failed records cleans up manual intent and allows automation to resume', async () => {
    const h = harness();
    h.state.handleApiCallInScene = async () => { throw new Error('offline records failure'); };
    await h.records();
    assert.equal(h.responses.length, 1);
    assert.equal(h.responses[0].error, 'offline records failure');
    assert.equal(lock.hasManualIntent(h.accountId), false);
    assert.equal(h.state.friendSyncPaused, false);
    assert.deepEqual(h.acquisitions, []);
    let resumed = false;
    await h.automatic(async () => { resumed = true; });
    assert.equal(resumed, true);
});

test('only literal records gets the read exemption; coercible action stays locked', async () => {
    const h = harness();
    await h.state.handleApiCall({ id: 2, method: 'operateSweetPotato', args: [{ toString: () => 'records' }] });
    assert.deepEqual(h.acquisitions, ['manual.operateSweetPotato']);
});
