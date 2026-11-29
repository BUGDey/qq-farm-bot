const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// All workers, IPC, time, QR responses and notification transports are local fakes.
function harness(t, channel = 'webhook', platform = 'wx') {
    let now = 100000;
    const timers = new Map();
    const qrRequests = [], sent = [], deliveries = [], logs = [], watcherQueries = [];
    const workers = {}, processes = [];
    const account = { id: 'fake-account', name: 'fake', username: 'owner', platform };
    const scheduler = {
        setTimeoutTask(key, delay, callback) { timers.set(key, { at: now + delay, callback }); },
        setIntervalTask() {},
        clear(key) { timers.delete(key); },
        dispose() { timers.clear(); },
    };
    const cfg = {
        channel, endpoint: 'https://example.invalid/notify', msg: 'offline', reloginUrlMode: 'qq_link',
        smtpHost: 'smtp.invalid', smtpUser: 'fake-user', smtpPass: 'fake-password',
        recipientEmail: 'fake@example.invalid',
    };
    const controls = { config: cfg, runtimeStatus: { connection: { connected: false } }, transportOk: true };
    const transport = async payload => {
        sent.push(payload);
        if (controls.transportError) throw new Error('fake transport failure');
        return { ok: controls.transportOk };
    };
    const serviceModule = { exports: {} };
    const serviceFilename = path.join(__dirname, '../src/runtime/relogin-reminder.js');
    vm.runInNewContext(fs.readFileSync(serviceFilename, 'utf8'), {
        module: serviceModule, Date: { now: () => now },
        require(id) {
            if (id === '../utils/utils') return { sleep: async () => {} };
            throw new Error(`Unexpected reminder dependency ${id}`);
        },
    }, { filename: serviceFilename });
    const service = serviceModule.exports.createReloginReminderService({
        store: { getOfflineReminder: () => controls.config },
        miniProgramLoginSession: {
            requestLoginCode: () => new Promise((resolve, reject) => qrRequests.push({ resolve, reject })),
            queryStatus: async code => { watcherQueries.push(code); return { status: 'Used' }; },
        },
        sendPushooMessage: transport, sendSmtpEmail: transport,
        getAccounts: () => ({ accounts: [account] }),
        log() {}, addAccountLog() {}, addOrUpdateAccount() {},
    });
    const managerModule = { exports: {} };
    const filename = path.join(__dirname, '../src/runtime/worker-manager.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module: managerModule, process: { env: {}, platform: 'test' }, Date: { now: () => now },
        require(id) {
            if (id.endsWith('/scheduler')) return { createScheduler: () => scheduler };
            if (id === './resource-policy') return { resourcePolicy: {}, createResourceMonitor: () => ({ dispose() {}, snapshot() {} }) };
            if (id.endsWith('/ipc')) return { accountSessionKey: a => a.id };
            if (id.endsWith('/feature-flag')) return { PLUGIN_SYSTEM_ENABLED: false };
            if (id.endsWith('/kick-guard')) return { shouldStopAutoRelogin: () => false };
            if (id.endsWith('/store')) return {};
            if (id.endsWith('/worker-api-error')) return { workerApiError: () => new Error('timeout'), restoreWorkerError: msg => new Error(msg.error) };
            if (id.endsWith('/worker-api-timeouts')) return {
                DEFAULT_API_TIMEOUT_MS: 10000,
                getApiTimeoutMs: (method, custom, value) => custom && Number(value) > 0 ? Number(value) : 10000,
            };
            throw new Error(`Unexpected manager dependency ${id}`);
        },
    }, { filename });
    const manager = managerModule.exports.createWorkerManager({
        fork() {
            const proc = new EventEmitter();
            proc.sent = [];
            proc.send = message => {
                proc.sent.push(message);
                if (message.type === 'api_call' && controls.runtimeStatus !== undefined) proc.emit('message', {
                    type: 'api_response', id: message.id, result: controls.runtimeStatus,
                });
            };
            proc.kill = () => {};
            processes.push(proc);
            return proc;
        },
        runtimeMode: 'fork', processRef: { env: {} }, workers, globalLogs: [],
        log() {}, addAccountLog: (...args) => logs.push(args),
        normalizeStatusForPanel: value => value, buildConfigSnapshotForAccount: () => ({}),
        getOfflineAutoDeleteMs: () => Infinity,
        triggerOfflineReminder(params) {
            const result = service.triggerOfflineReminder(params);
            deliveries.push(result);
            return result;
        },
        getAccounts: () => ({ accounts: [account] }), addOrUpdateAccount() {}, deleteAccount() {},
    });
    manager.startWorker(account);
    t.after(() => manager.dispose());
    const status = connected => workers[account.id].process.emit('message', {
        type: 'status_sync', data: { connection: { connected } },
    });
    const drop = () => workers[account.id].process.emit('message', { type: 'ws_error', code: 400 });
    async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
    async function advance(ms) {
        now += ms;
        for (const [key, timer] of [...timers]) {
            if (timer.at <= now && timers.get(key) === timer) {
                timers.delete(key);
                await timer.callback();
            }
        }
    }
    async function confirmDrop() {
        drop();
        await advance(15000);
        await advance(5000);
    }
    const resolveQr = index => qrRequests[index].resolve({ code: 'fake-login-code', url: 'https://example.invalid/relogin' });
    const offlineLogs = () => logs.filter(item => item[0] === 'offline_reminder');
    return { account, workers, processes, manager, timers, qrRequests, sent, deliveries, logs, watcherQueries,
        controls, cfg, status, drop, advance, confirmDrop, resolveQr, offlineLogs, flush };
}

for (const channel of ['webhook', 'smtp']) {
    test(`${channel}: recovery while awaiting relogin link cancels actual delivery and watcher`, async t => {
        const h = harness(t, channel);
        h.status(true);
        await h.confirmDrop();
        assert.equal(h.qrRequests.length, 1);
        h.status(true);
        h.resolveQr(0);
        assert.equal(await h.deliveries[0], false);
        assert.equal(h.sent.length, 0);
        assert.equal(h.watcherQueries.length, 0);
        assert.equal(h.offlineLogs().length, 0);
    });

    test(`${channel}: fresh online runtime status cancels delivery despite cached offline status`, async t => {
        const h = harness(t, channel);
        h.status(true);
        await h.confirmDrop();
        assert.equal(h.workers[h.account.id].status.connection.connected, false);
        h.controls.runtimeStatus = { connection: { connected: true } };
        h.resolveQr(0);
        assert.equal(await h.deliveries[0], false);
        assert.equal(h.sent.length, 0);
        assert.equal(h.workers[h.account.id].status.connection.connected, true);
        assert.equal(h.workers[h.account.id].disconnectedSince, 0);
        assert.equal(h.workers[h.account.id].offlineReminderTriggered, false);
    });

    for (const failure of ['rejected', 'throw']) {
        test(`${channel}: ${failure} transport does not record a delivered reminder`, async t => {
            const h = harness(t, channel);
            h.cfg.reloginUrlMode = 'none';
            if (failure === 'throw') h.controls.transportError = true;
            else h.controls.transportOk = false;
            await h.confirmDrop();
            assert.equal(await h.deliveries[0], false);
            assert.equal(h.sent.length, 1);
            assert.equal(h.offlineLogs().length, 0);
        });
    }
}

test('replacement worker online while awaiting relogin link cancels old delivery', async t => {
    const h = harness(t);
    h.status(true);
    await h.confirmDrop();
    h.processes[0].exitCode = 0;
    h.manager.restartWorker(h.account);
    h.status(true);
    h.resolveQr(0);
    assert.equal(await h.deliveries[0], false);
    assert.equal(h.sent.length, 0);
    assert.equal(h.workers[h.account.id].process, h.processes[1]);
});

test('a replacement still starting does not inherit old offline delivery', async t => {
    const h = harness(t);
    await h.confirmDrop();
    h.processes[0].exitCode = 0;
    h.manager.restartWorker(h.account);
    h.resolveQr(0);
    assert.equal(await h.deliveries[0], false);
    assert.equal(h.sent.length, 0);
    assert.equal(h.workers[h.account.id].connectionState, 'connecting');
});

test('a new drop cannot revive an earlier reminder waiting for its relogin link', async t => {
    const h = harness(t);
    h.status(true);
    await h.confirmDrop();
    h.status(true);
    await h.confirmDrop();
    assert.equal(h.qrRequests.length, 2);
    h.resolveQr(0);
    h.resolveQr(1);
    const results = await Promise.all(h.deliveries);
    assert.deepEqual(results, [false, true]);
    assert.equal(h.sent.length, 1);
    assert.equal(h.offlineLogs().length, 1);
});

test('a still-offline account sends once even with duplicate drop/status events', async t => {
    const h = harness(t);
    h.status(true);
    await h.confirmDrop();
    h.drop();
    await h.advance(60000);
    h.status(false);
    assert.equal(h.qrRequests.length, 1);
    h.resolveQr(0);
    assert.equal(await h.deliveries[0], true);
    assert.equal(h.sent.length, 1);
    assert.equal(h.watcherQueries.length, 1);
    assert.equal(h.offlineLogs().length, 1);
});

for (const [name, result] of [['missing connected', { connection: {} }], ['missing connection', {}], ['null', null]]) {
    test(`final ${name} status cannot reuse cached offline state`, async t => {
        const h = harness(t);
        await h.confirmDrop();
        h.controls.runtimeStatus = result;
        h.resolveQr(0);
        assert.equal(await h.deliveries[0], false);
        assert.equal(h.sent.length, 0);
        assert.equal(h.workers[h.account.id].offlineReminderTriggered, false);
    });
}

test('final live status timeout does not send and a later independent drop can notify', async t => {
    const h = harness(t);
    await h.confirmDrop();
    h.controls.runtimeStatus = undefined;
    h.resolveQr(0);
    await h.flush();
    await h.advance(5000);
    assert.equal(await h.deliveries[0], false);
    assert.equal(h.sent.length, 0);
    assert.equal(h.workers[h.account.id].offlineReminderTriggered, false);
    h.status(true);
    h.controls.runtimeStatus = { connection: { connected: false } };
    await h.confirmDrop();
    h.resolveQr(1);
    assert.equal(await h.deliveries[1], true);
    assert.equal(h.sent.length, 1);
});

test('replacing worker while final runtime status is pending cancels old delivery', async t => {
    const h = harness(t);
    await h.confirmDrop();
    h.controls.runtimeStatus = undefined;
    h.resolveQr(0);
    await h.flush();
    const oldProcess = h.processes[0];
    const oldRequest = oldProcess.sent.filter(message => message.type === 'api_call').at(-1);
    oldProcess.exitCode = 0;
    h.manager.restartWorker(h.account);
    oldProcess.emit('message', { type: 'api_response', id: oldRequest.id, result: { connection: { connected: false } } });
    assert.equal(await h.deliveries[0], false);
    assert.equal(h.sent.length, 0);
    assert.equal(h.workers[h.account.id].process, h.processes[1]);
});

test('QR request rejection still uses guarded plain-content fallback for an offline account', async t => {
    const h = harness(t);
    await h.confirmDrop();
    h.qrRequests[0].reject(new Error('fake QR failure'));
    assert.equal(await h.deliveries[0], true);
    assert.equal(h.sent.length, 1);
    assert.equal(h.watcherQueries.length, 0);
});

test('missing configuration does not record a delivered reminder', async t => {
    const h = harness(t);
    h.controls.config = null;
    await h.confirmDrop();
    assert.equal(await h.deliveries[0], false);
    assert.equal(h.sent.length, 0);
    assert.equal(h.offlineLogs().length, 0);
});

test('QQ unexpected exit retains immediate notification dispatch and event logging', async t => {
    const h = harness(t, 'webhook', 'qq');
    h.processes[0].emit('exit', 1, null);
    assert.equal(h.deliveries.length, 1);
    assert.equal(h.logs.filter(item => item[0] === 'worker_unexpected_exit').length, 1);
    h.resolveQr(0);
    assert.equal(await h.deliveries[0], true);
    assert.equal(h.sent.length, 1);
});

test('never-online startup retains its existing confirmed-offline reminder behavior', async t => {
    const h = harness(t);
    h.status(false);
    await h.advance(61000);
    h.status(false);
    await h.advance(15000);
    await h.advance(5000);
    assert.equal(h.qrRequests.length, 1);
    assert.equal(h.workers[h.account.id].disconnectedSince, 100000);
    h.resolveQr(0);
    assert.equal(await h.deliveries[0], true);
    assert.equal(h.sent.length, 1);
});
