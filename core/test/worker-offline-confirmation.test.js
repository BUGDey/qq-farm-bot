const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// Isolated manager, fake scheduler and IPC only: never starts a real worker/account.
function harness(t, platform = 'wx') {
    let now = 100000;
    const timers = new Map();
    const scheduler = {
        setTimeoutTask(key, delay, callback) { timers.set(key, { at: now + delay, callback }); },
        setIntervalTask() {},
        clear(key) { timers.delete(key); },
        dispose() { timers.clear(); }
    };
    const module = { exports: {} };
    const filename = path.join(__dirname, '../src/runtime/worker-manager.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, process: { env: {}, platform: 'test' },
        Date: { now: () => now },
        require(id) {
            if (id.endsWith('/scheduler')) return { createScheduler: () => scheduler };
            if (id === './resource-policy') return { resourcePolicy: {}, createResourceMonitor: () => ({ dispose() {}, snapshot() {} }) };
            if (id.endsWith('/ipc')) return { accountSessionKey: a => a.id };
            if (id.endsWith('/feature-flag')) return { PLUGIN_SYSTEM_ENABLED: false };
            if (id.endsWith('/kick-guard')) return { shouldStopAutoRelogin: () => false };
            if (id.endsWith('/store')) return {};
            if (id.endsWith('/worker-api-error')) return { workerApiError: () => new Error('timeout'), restoreWorkerError: msg => new Error(msg.error) };
            if (id.endsWith('/worker-api-timeouts') || id === './worker-api-timeouts') {
                // 镜像真实选择逻辑：显式超时优先生效，非法值回落默认
                return {
                    DEFAULT_API_TIMEOUT_MS: 10000,
                    getApiTimeoutMs: (m, c, v) => c ? (Number(v) > 0 ? Number(v) : 10000) : 10000,
                };
            }
            throw new Error(`Unexpected dependency ${id}`);
        }
    }, { filename });
    const workers = {}, processes = [], reminders = [], logs = [];
    const account = { id: 'a', name: 'fake', username: 'owner', platform };
    const manager = module.exports.createWorkerManager({
        fork() {
            const proc = new EventEmitter();
            proc.sent = [];
            proc.reply = { connection: { connected: false } };
            proc.send = msg => {
                proc.sent.push(msg);
                if (msg.type === 'api_call' && proc.reply !== undefined) {
                    proc.emit('message', { type: 'api_response', id: msg.id, result: proc.reply });
                }
            };
            proc.kill = () => {};
            processes.push(proc);
            return proc;
        },
        runtimeMode: 'fork', processRef: { env: {} }, workers, globalLogs: [],
        log() {}, addAccountLog: (...args) => logs.push(args),
        normalizeStatusForPanel: x => x, buildConfigSnapshotForAccount: () => ({}),
        getOfflineAutoDeleteMs: () => Infinity, triggerOfflineReminder: x => reminders.push(x),
        getAccounts: () => ({ accounts: [account] }), addOrUpdateAccount() {}, deleteAccount() {}
    });
    manager.startWorker(account);
    t.after(() => manager.dispose());
    const status = (connected, proc = workers.a.process) => proc.emit('message', {
        type: 'status_sync', data: connected === undefined ? {} : { connection: { connected } }
    });
    const drop = () => workers.a.process.emit('message', { type: 'ws_error', code: 400 });
    async function advance(ms) {
        now += ms;
        // RPC answers are synchronous mocks; nested timers are scheduled from callback time.
        for (const [key, timer] of [...timers]) {
            if (timer.at <= now && timers.get(key) === timer) {
                timers.delete(key);
                await timer.callback();
            }
        }
    }
    return { workers, processes, reminders, logs, manager, account, timers, status, drop, advance };
}

test('wx confirms using fresh status RPC after 15s and 5s; sends only once', async t => {
    const h = harness(t);
    h.drop(); h.drop();
    await h.advance(14999);
    assert.equal(h.processes[0].sent.filter(x => x.type === 'api_call').length, 0);
    await h.advance(1);
    assert.equal(h.reminders.length, 0);
    await h.advance(5000);
    assert.equal(h.reminders.length, 1);
    assert.equal(h.reminders[0].username, 'owner');
    assert.deepEqual(h.processes[0].sent.filter(x => x.type === 'api_call').map(x => x.method), ['getRuntimeStatus', 'getRuntimeStatus']);
    h.drop();
    await h.advance(60000);
    assert.equal(h.reminders.length, 1);
});

test('fresh online status overrides stale cached offline state', async t => {
    const h = harness(t);
    h.status(false); h.drop();
    h.processes[0].reply = { connection: { connected: true } };
    await h.advance(15000); await h.advance(5000);
    assert.equal(h.reminders.length, 0);
    assert.equal(h.workers.a.status.connection.connected, true);
    assert.equal(h.workers.a.offlineReminderTriggered, false);
    assert.equal(h.logs.filter(x => x[0] === 'offline_reminder_cancelled').length, 1);
});

test('process exists with no status is unknown, never evidence of online or offline', async t => {
    const h = harness(t);
    h.drop(); h.processes[0].reply = {};
    await h.advance(15000); await h.advance(5000);
    assert.equal(h.reminders.length, 0);
    assert.equal(h.workers.a.offlineReminderTriggered, false);
});

test('missing connected in status_sync cannot accumulate an offline reminder', async t => {
    const h = harness(t);
    h.status(undefined); await h.advance(61000); h.status(undefined);
    assert.equal(h.workers.a.disconnectedSince, 0);
    assert.equal(h.workers.a.offlineReminderTriggered, false);
    assert.equal([...h.timers.keys()].filter(key => key.startsWith('offline_reminder_')).length, 0);
});

test('recovery clears pending timer; second drop gets its own 15s window', async t => {
    const h = harness(t);
    h.drop(); await h.advance(10000); h.status(true); h.drop();
    await h.advance(5000);
    assert.equal(h.processes[0].sent.filter(x => x.type === 'api_call').length, 0);
    await h.advance(10000); await h.advance(5000);
    assert.equal(h.reminders.length, 1);
});

test('recovery between initial confirmation and recheck cancels reminder', async t => {
    const h = harness(t);
    h.drop(); await h.advance(15000); h.status(true); await h.advance(5000);
    assert.equal(h.reminders.length, 0);
    assert.equal([...h.timers.keys()].filter(key => key.startsWith('offline_reminder_')).length, 0);
});

test('worker code=0 exit then replacement cannot inherit old pending reminder', async t => {
    const h = harness(t);
    h.processes[0].emit('exit', 0, null);
    h.manager.startWorker(h.account);
    h.status(false);
    await h.advance(15000); await h.advance(5000);
    assert.equal(h.reminders.length, 0);
    assert.equal(h.processes[1].sent.filter(x => x.type === 'api_call').length, 0);
    h.drop(); await h.advance(15000); await h.advance(5000);
    assert.equal(h.reminders.length, 1);
});

test('online sync during in-flight confirmation invalidates its late offline response', async t => {
    const h = harness(t);
    h.drop(); h.processes[0].reply = undefined;
    const pending = h.advance(15000);
    const call = h.processes[0].sent.at(-1);
    h.status(true); h.drop();
    h.processes[0].emit('message', { type: 'api_response', id: call.id, result: { connection: { connected: false } } });
    await pending;
    // A second explicit 400 invalidates the old online cache immediately.
    assert.equal(h.workers.a.status.connection.connected, false);
    await h.advance(5000);
    assert.equal(h.reminders.length, 0);
});

test('RPC timeout and unsupported response remain unknown instead of sending', async t => {
    const h = harness(t);
    h.drop(); h.processes[0].reply = undefined;
    const first = h.advance(15000);
    await h.advance(5000); await first;
    const second = h.advance(5000);
    const call = h.processes[0].sent.at(-1);
    h.processes[0].emit('message', { type: 'api_response', id: call.id, error: 'Unknown method' });
    await second;
    assert.equal(h.reminders.length, 0);
    assert.equal(h.workers.a.offlineReminderTriggered, false);
});

test('replaced worker rejects old confirmation RPC without changing new state', async t => {
    const h = harness(t);
    h.drop(); h.processes[0].reply = undefined;
    const first = h.advance(15000);
    h.processes[0].exitCode = 0;
    h.manager.restartWorker(h.account);
    await first;
    h.status(true);
    await h.advance(5000);
    assert.equal(h.reminders.length, 0);
    assert.equal(h.workers.a.status.connection.connected, true);
});

test('worker runtime status fast path reads live login and websocket before scene access', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
    const begin = source.indexOf('async function handleApiCallInternal(msg) {');
    const end = source.indexOf("    const session = require('../services/ranch-session').ranchSession;", begin);
    const prefix = source.slice(begin, end);
    for (const [ready, socket, expected] of [
        [true, { readyState: 1 }, true], [false, { readyState: 1 }, false],
        [true, { readyState: 3 }, false], [true, null, false]
    ]) {
        const replies = [];
        const context = { loginReady: ready, getWs: () => socket, sendToMaster: x => replies.push(x) };
        const read = vm.runInNewContext(`(${prefix}\nthrow new Error('scene accessed');\n})`, context);
        await read({ id: 7, method: 'getRuntimeStatus' });
        assert.equal(replies[0].id, 7);
        assert.equal(replies[0].result.connection.connected, expected);
    }
});

test('dispose cancels pending confirmation', async t => {
    const h = harness(t);
    h.drop(); h.manager.dispose(); await h.advance(60000);
    assert.equal(h.reminders.length, 0);
    assert.equal([...h.timers.keys()].filter(key => key.startsWith('offline_reminder_')).length, 0);
});

test('terminal host disconnect marks offline before delayed exit; stale online sync cannot revive it', t => {
    const h = harness(t);
    h.status(true);
    const proc = h.processes[0];
    proc.emit('message', { type: 'connection_state', connected: false, terminal: true, reason: 'attach failed' });
    assert.equal(h.workers.a.status.connection.connected, false);
    assert.equal(h.workers.a.stopping, true);
    assert.ok(proc.sent.some(msg => msg.type === 'stop'));
    h.status(true);
    assert.equal(h.workers.a.status.connection.connected, false);
    proc.exitCode = 0;
    h.manager.restartWorker(h.account);
    h.status(true);
    proc.emit('message', { type: 'connection_state', connected: false, terminal: true });
    proc.emit('exit', 0, null);
    assert.equal(h.workers.a.process, h.processes[1]);
    assert.equal(h.workers.a.status.connection.connected, true);
});

test('transient disconnect tracks reconnecting without stopping and recovers online', t => {
    const h = harness(t);
    h.status(true);
    h.processes[0].emit('message', { type: 'connection_state', connected: false });
    assert.equal(h.workers.a.connectionState, 'reconnecting');
    assert.equal(h.workers.a.stopping, false);
    h.processes[0].emit('message', { type: 'connection_state', connected: true });
    assert.equal(h.workers.a.connectionState, 'online');
    assert.equal(h.workers.a.status.connection.connected, true);
});

test('QQ abnormal exit still immediately reminds, stopped exit does not', t => {
    const h = harness(t, 'qq');
    h.processes[0].emit('exit', 0, null);
    assert.equal(h.reminders.length, 1);
    h.manager.startWorker(h.account); h.manager.stopWorker('a');
    h.processes[1].emit('exit', 0, null);
    assert.equal(h.reminders.length, 1);
});
