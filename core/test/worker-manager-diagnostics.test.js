const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function harness(t) {
    let now = 100000;
    const timers = new Map();
    const scheduler = { setTimeoutTask(key, delay, fn) { timers.set(key, { at: now + delay, fn }); },
        setIntervalTask() {}, clear(key) { timers.delete(key); }, dispose() { timers.clear(); } };
    const module = { exports: {} };
    const filename = path.join(__dirname, '../src/runtime/worker-manager.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, process: { env: {}, platform: 'test' },
        Date: { now: () => now }, require(id) {
            if (id.endsWith('/scheduler')) return { createScheduler: () => scheduler };
            if (id === './resource-policy') return { resourcePolicy: { globalTaskConcurrency: 1 },
                createResourceMonitor: () => ({ dispose() {}, snapshot() {} }) };
            if (id.endsWith('/ipc')) return { accountSessionKey: account => account.id };
            if (id.endsWith('/feature-flag')) return { PLUGIN_SYSTEM_ENABLED: false };
            if (id.endsWith('/store')) return {};
            if (id.endsWith('/worker-api-error')) return { workerApiError: () => new Error('timeout'), restoreWorkerError: () => new Error('worker failure') };
            if (id === './worker-api-timeouts') return { DEFAULT_API_TIMEOUT_MS: 10000,
                getApiTimeoutMs: (method, custom, value) => custom ? value : 10000 };
            if (id.endsWith('/kick-guard')) return { shouldStopAutoRelogin: () => false };
            throw new Error(`Unexpected dependency ${id}`);
        } }, { filename });
    const workers = {};
    const account = { id: 'private-account-GID', name: 'private-name', platform: 'wx' };
    const manager = module.exports.createWorkerManager({
        fork() { const proc = new EventEmitter(); proc.sent = []; proc.send = msg => proc.sent.push(msg); proc.kill = () => {}; return proc; },
        runtimeMode: 'fork', processRef: { env: {} }, workers, globalLogs: [], log() {}, addAccountLog() {},
        normalizeStatusForPanel: value => value, buildConfigSnapshotForAccount: () => ({}),
        getOfflineAutoDeleteMs: () => Infinity, triggerOfflineReminder() {},
        getAccounts: () => ({ accounts: [account] }), addOrUpdateAccount() {}, deleteAccount() {},
    });
    manager.startWorker(account);
    t.after(() => manager.dispose());
    const proc = workers[account.id].process;
    const call = (method = 'getFriends') => manager.callWorkerApi(account.id, method);
    const reply = (error) => { const request = proc.sent.filter(msg => msg.type === 'api_call').at(-1);
        proc.emit('message', { type: 'api_response', id: request.id, result: { ok: true }, error }); };
    async function advance(ms) { now += ms;
        for (const [key, timer] of [...timers]) if (timer.at <= now && timers.get(key) === timer) {
            timers.delete(key); await timer.fn();
        }
    }
    return { manager, proc, call, reply, advance };
}

test('manager exposes pending method ages and success latency without account or payload identifiers', async t => {
    const h = harness(t);
    const request = h.call();
    await h.advance(1250);
    const state = h.manager.getDiagnosticState();
    assert.equal(state.calls.pending, 1);
    assert.equal(state.calls.pendingCalls[0].method, 'getFriends');
    assert.equal(state.calls.pendingCalls[0].ageMs, 1250);
    h.reply(); await request;
    const done = h.manager.getDiagnosticState();
    assert.equal(done.calls.pending, 0);
    assert.equal(done.calls.ok, 1);
    assert.equal(done.calls.maxMs, 1250);
    assert.equal(JSON.stringify(done).includes('private'), false);
    done.calls.recent[0].method = 'mutated';
    assert.equal(h.manager.getDiagnosticState().calls.recent[0].method, 'getFriends');
});

test('manager timeouts and late replies remain distinct and recent diagnostic history is bounded', async t => {
    const h = harness(t);
    const pending = h.call('sensitiveToken123456');
    const rejection = assert.rejects(pending, /timeout/);
    await h.advance(10000); await rejection;
    h.reply();
    assert.equal(h.manager.getDiagnosticState().calls.timeout, 1);
    assert.equal(h.manager.getDiagnosticState().calls.lateResponses, 1);
    assert.equal(h.manager.getDiagnosticState().calls.recent[0].method, 'other');
    for (let index = 0; index < 40; index++) {
        const request = h.call(); const rejection = assert.rejects(request, /worker failure/);
        h.reply('sensitive failure text'); await rejection;
    }
    const state = h.manager.getDiagnosticState();
    assert.equal(state.calls.recent.length, 32);
    assert.equal(JSON.stringify(state).includes('sensitive'), false);
});

test('permit grant and queue diagnostics distinguish wait age from real active age', async t => {
    const h = harness(t);
    h.proc.emit('message', { type: 'task_permit_request', token: '1' });
    await h.advance(500);
    h.proc.emit('message', { type: 'task_permit_request', token: '2' });
    await h.advance(700);
    const state = h.manager.getDiagnosticState();
    assert.equal(state.permits.active, 1);
    assert.equal(state.permits.queued, 1);
    assert.equal(state.permits.oldestActiveMs, 1200);
    assert.equal(state.permits.oldestQueuedMs, 700);
    h.proc.emit('message', { type: 'task_permit_release', token: '1' });
    assert.equal(h.manager.getDiagnosticState().permits.oldestActiveMs, 0);
});
