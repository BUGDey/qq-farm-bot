const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('worker binds activity runtime reads and writes to its own account', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/core/worker.js'), 'utf8');
    const start = source.indexOf('async function runStarActivityAutoClaimsInternal()');
    const end = source.indexOf('    const claimPassport =', start);
    assert.ok(start >= 0 && end > start);
    for (const accountId of ['account-a', 'account-b']) {
        const calls = [];
        const value = { day: '2026-11-27', saleAttempted: true };
        const context = {
            loginReady: true, friendSyncPaused: false, starActivityClaimRunning: false,
            getAutomation: () => ({}), pluginWorkerHost: { hasEnabledAutomation: () => false },
            process: { env: { FARM_ACCOUNT_ID: accountId } }, log: () => {},
            require(name) {
                if (name === '../services/activity-milk-tea') return { AUTO_ACTIONS: {} };
                if (name === '../models/store') return {
                    getSweetPotatoAutomation: () => ({}),
                    getSweetPotatoAutomationRuntime(id) { assert.equal(id, accountId); calls.push(['read', id]); return value; },
                    setSweetPotatoAutomationRuntime(input, id) { assert.equal(id, accountId); assert.equal(input, value); calls.push(['write', id]); },
                };
                if (name === '../services/sweet-potato') return {
                    async runSweetPotatoAutomation(options) { options.setRuntime(options.getRuntime()); },
                };
                throw new Error(`Unexpected module ${name}`);
            },
        };
        vm.createContext(context);
        vm.runInContext(`${source.slice(start, end)}\n}`, context);
        await context.runStarActivityAutoClaimsInternal();
        assert.deepEqual(calls, [['read', accountId], ['write', accountId]]);
    }
});
