const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalizeSweetPotatoAutomation: normalize, DEFAULT_SWEET_POTATO_AUTOMATION: defaults, DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY: priority } = require('../src/config/sweet-potato-automation');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-farm-sweet-config-'));
process.env.FARM_DATA_DIR = dataDir;
const store = require('../src/models/store');
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('defaults preserve opt-in switches and distinguish default from empty exchange allowlist', () => {
    assert.deepEqual(normalize(), defaults);
    assert.equal(normalize({ exchangePriority: null }).exchangePriority, null);
    assert.deepEqual(normalize({ exchangePriority: [] }).exchangePriority, []);
    assert.deepEqual(priority, [1, 2, 6, 7, 8, 9, 5, 10, 4, 3]);
    for (const [key, value] of Object.entries(store.getAutomation('new'))) {
        if (key.startsWith('sweet_potato_')) assert.equal(value, false, key);
    }
});

test('normalization validates strict booleans, bounded integer numbers, time and ordered unique IDs', () => {
    assert.deepEqual(normalize({ enabled: 'true', compareAt10: 1, compareAtNight: true, commissionIntervalHours: 0,
        sellTime: '24:00', minFriendPriceDiff: -1, keepCount: -4, exchangePriority: ['6', 2, 6, -1, 1.2, 'x'] }),
    { ...defaults, enabled: false, compareAtNight: true, commissionIntervalHours: 1, exchangePriority: [6, 2] });
    assert.equal(normalize({ commissionIntervalHours: Infinity }).commissionIntervalHours, 6);
    assert.equal(normalize({ keepCount: '12.9', sellTime: '09:05' }).keepCount, 12);
    assert.equal(normalize({ sellTime: '9:05' }).sellTime, '23:00');
});

test('partial patch merges config without changing unrelated automation or sharing arrays', () => {
    store.applyConfigSnapshot({ automation: { farm: true }, sweetPotatoAutomation: { enabled: false, keepCount: 23, exchangePriority: [6, 2] } }, { accountId: 'one', persist: false });
    store.applyConfigSnapshot({ sweetPotatoAutomation: { commissionIntervalHours: 8 } }, { accountId: 'one', persist: false });
    const actual = store.getSweetPotatoAutomation('one');
    assert.deepEqual(actual, { ...defaults, enabled: false, keepCount: 23, commissionIntervalHours: 8, exchangePriority: [6, 2] });
    actual.exchangePriority.push(3);
    store.getConfigSnapshot('one').sweetPotatoAutomation.exchangePriority.push(4);
    assert.deepEqual(store.getSweetPotatoAutomation('one').exchangePriority, [6, 2]);
    assert.equal(store.getAutomation('one').farm, true);
    assert.deepEqual(store.getSweetPotatoAutomation('two'), defaults);
});

test('persisted config reloads in a new process and explicit empty priority survives', () => {
    store.applyConfigSnapshot({ sweetPotatoAutomation: { exchangePriority: [], keepCount: 0 } }, { accountId: 'persisted' });
    const modulePath = require.resolve('../src/models/store');
    const child = spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(modulePath)}).getSweetPotatoAutomation('persisted')))`], {
        env: { ...process.env, FARM_DATA_DIR: dataDir }, encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), { ...defaults, exchangePriority: [] });
});

test('runtime persists independently per account and never leaks through configuration snapshots', () => {
    const expected = { day: '2026-11-26', saleAttempted: true, sold: true, exchangeDone: false, commissionAt: 123,
        exchangeAwaiting: { goodsId: 6, coins: 80, remaining: 2, count: 1, cost: 20 } };
    store.setSweetPotatoAutomationRuntime(expected, 'runtime/a');
    assert.deepEqual(store.getSweetPotatoAutomationRuntime('runtime/a'), expected);
    assert.equal(store.getSweetPotatoAutomationRuntime('runtime_a').saleAttempted, false);
    store.getSweetPotatoAutomationRuntime('runtime/a').exchangeAwaiting.coins = 0;
    assert.equal(store.getSweetPotatoAutomationRuntime('runtime/a').exchangeAwaiting.coins, 80);
    assert.equal(store.getConfigSnapshot('runtime/a').sweetPotatoAutomationRuntime, undefined);
    const child = spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(require.resolve('../src/models/store'))}).getSweetPotatoAutomationRuntime('runtime/a')))`], {
        env: { ...process.env, FARM_DATA_DIR: dataDir }, encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), expected);
});

test('runtime refuses corrupt state and failed pre-submit writes', () => {
    const directory = path.join(dataDir, 'sweet_potato_automation_runtime');
    const corruptFile = path.join(directory, `${Buffer.from('corrupt').toString('hex')}.json`);
    fs.writeFileSync(corruptFile, '{');
    assert.throws(() => store.getSweetPotatoAutomationRuntime('corrupt'));
    const failedFile = path.join(directory, `${Buffer.from('blocked').toString('hex')}.json`);
    fs.mkdirSync(failedFile);
    assert.throws(() => store.setSweetPotatoAutomationRuntime({ saleAttempted: true }, 'blocked'));
    assert.throws(() => store.setSweetPotatoAutomationRuntime({ commissionAt: Infinity }, 'invalid'));
});

test('default account plans carry configuration with isolated ordered lists', () => {
    store.setUserDefaultAccountPlan('sweet-user', { sweetPotatoAutomation: { sellTime: '22:30', exchangePriority: [8, 7] } });
    const account = store.addOrUpdateAccount({ username: 'sweet-user', name: 'offline test', code: 'offline-test' }).accounts.at(-1);
    assert.deepEqual(store.getSweetPotatoAutomation(account.id).exchangePriority, [8, 7]);
    assert.equal(store.getSweetPotatoAutomation(account.id).sellTime, '22:30');
    const plan = store.getUserDefaultAccountPlan('sweet-user');
    plan.config.sweetPotatoAutomation.exchangePriority.push(3);
    assert.deepEqual(store.getUserDefaultAccountPlan('sweet-user').config.sweetPotatoAutomation.exchangePriority, [8, 7]);
    store.setSweetPotatoAutomationRuntime({ saleAttempted: true }, account.id);
    store.deleteAccount(account.id);
    assert.equal(store.getSweetPotatoAutomationRuntime(account.id).saleAttempted, false);
});
