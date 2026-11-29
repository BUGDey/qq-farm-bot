const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createDataProvider } = require('../src/runtime/data-provider');

// Exercise only account construction, replacing all persistence with memory.
test('saved QQ profile fields survive account creation and later updates', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/models/store.js'), 'utf8');
  const start = source.indexOf('function addOrUpdateAccount(account) {');
  const end = source.indexOf('\nfunction deleteAccount(', start);
  assert.ok(start > 0 && end > start);
  let data = { accounts: [], nextId: 1 };
  const context = { loadAccounts: () => data, normalizeAccountsData: x => x,
    saveAccounts: x => { data = x; }, globalConfig: { userDefaultAccountPlans: {} },
    ensureAccountConfig() {}, require: () => ({ reattachStats() {} }) };
  vm.createContext(context);
  vm.runInContext(`${source.slice(start, end)}; this.save = addOrUpdateAccount;`, context);
  context.save({ platform: 'qq', loginType: 'napcat_open_auth', username: 'fake-owner',
    napcatChannelId: 'fake-channel', qqFriendOpenIds: { openIds: ['AABBCCDD'] } });
  assert.equal(data.accounts[0].napcatChannelId, 'fake-channel');
  assert.deepEqual(data.accounts[0].qqFriendOpenIds, { openIds: ['AABBCCDD'] });
  context.save({ id: '1', code: 'fresh' });
  assert.equal(data.accounts[0].napcatChannelId, 'fake-channel');
  assert.deepEqual(data.accounts[0].qqFriendOpenIds, { openIds: ['AABBCCDD'] });
});

test('public account list redacts saved QQ profile internals', () => {
  const provider = createDataProvider({ workers: {}, store: { getSystemConfig: () => ({}) },
    getAccounts: () => ({ accounts: [{ id: 'fake', platform: 'qq',
      napcatChannelId: 'private-channel', qqFriendOpenIds: ['AABBCCDD'] }] }) });
  const account = provider.getAccounts().accounts[0];
  assert.equal(Object.hasOwn(account, 'napcatChannelId'), false);
  assert.equal(Object.hasOwn(account, 'qqFriendOpenIds'), false);
});

test('explicit QQ start and restart resume stopped recovery scheduling', async () => {
  const scheduled = [];
  const provider = createDataProvider({ workers: {}, globalLogs: [], accountLogs: [], store: {},
    getAccounts: () => ({ accounts: [{ id: 'fake', platform: 'qq', loginType: 'napcat_open_auth' }] }),
    scheduleAutoCodeRefresh: (...args) => scheduled.push(args), startWorker() {}, restartWorker() {} });
  await provider.startAccount('fake'); provider.restartAccount('fake');
  assert.deepEqual(scheduled, [ ['fake', { resumeStopped: true }], ['fake', { resumeStopped: true }] ]);
});
