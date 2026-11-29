'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { HostedNetwork } = require('../src/session/hosted-network');

test('hosted disconnect is terminal, clears socket before notification and is idempotent', () => {
    const events = new EventEmitter();
    const network = new HostedNetwork({}, events, () => {}, () => {});
    let closed = 0;
    network.socket = { readyState: 1 };
    network.client = { close() { closed++; } };
    const received = [];
    events.on('disconnect', info => {
        assert.equal(network.socket, null);
        received.push(info);
    });
    network._disconnected({ source: 'session_ipc', reason: 'host lost' });
    network._disconnected({ source: 'session_attach' });
    assert.equal(closed, 1);
    assert.equal(received.length, 1);
    assert.equal(received[0].terminal, true);
});

function disconnectHarness(ready) {
    const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
    const begin = source.indexOf('    onDisconnectHandler = (info) => {');
    const end = source.indexOf("    networkEvents.on('disconnect', onDisconnectHandler);", begin);
    const messages = [];
    let stops = 0;
    let ranchStops = 0;
    const context = vm.createContext({ loginReady: ready, loginEpoch: 4, unifiedScheduleEpoch: 7,
        unifiedTickRunning: true, sendToMaster: msg => messages.push(msg),
        stopRanchAutomationTimer() { ranchStops++; },
        log() {}, stopBot: async () => { stops++; }, exitWorker() {} });
    vm.runInContext(source.slice(begin, end), context);
    return { context, messages, stops: () => stops, ranchStops: () => ranchStops };
}

for (const ready of [false, true]) test(`terminal disconnect stops worker even before login ready (${ready})`, () => {
    const h = disconnectHarness(ready);
    h.context.onDisconnectHandler({ terminal: true, reason: 'attach failed' });
    assert.equal(h.context.loginReady, false);
    assert.equal(h.context.loginEpoch, 5, 'disconnect invalidates an async login callback');
    assert.equal(h.context.unifiedScheduleEpoch, 8, 'disconnect invalidates queued automatic work');
    assert.equal(h.context.unifiedTickRunning, false);
    assert.equal(h.ranchStops(), 1, 'disconnect stops ranch and detaches its event listener');
    assert.equal(h.messages[0].state, 'offline');
    assert.equal(h.messages[0].terminal, true);
    assert.equal(h.stops(), 1);
});

test('direct websocket transient disconnect remains reconnectable', () => {
    const h = disconnectHarness(true);
    h.context.onDisconnectHandler({ code: 1006 });
    assert.equal(h.context.loginReady, false);
    assert.equal(h.context.loginEpoch, 5, 'disconnect invalidates an async login callback');
    assert.equal(h.context.unifiedScheduleEpoch, 8, 'disconnect invalidates queued automatic work');
    assert.equal(h.context.unifiedTickRunning, false);
    assert.equal(h.ranchStops(), 1, 'disconnect stops ranch and detaches its event listener');
    assert.equal(h.messages[0].state, 'reconnecting');
    assert.equal(h.stops(), 0);
});
