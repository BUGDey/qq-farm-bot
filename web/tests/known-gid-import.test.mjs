/* eslint-disable test/no-import-node-test, no-new-func -- Execute the actual store and page action with offline dependencies. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const storeSource = readFileSync(new URL('../src/stores/friend.ts', import.meta.url), 'utf8')
const pageSource = readFileSync(new URL('../src/views/Friends.vue', import.meta.url), 'utf8').split('<script setup lang="ts">')[1].split('</script>')[0]
const pageAst = ts.createSourceFile('Friends.ts', pageSource, ts.ScriptTarget.Latest, true)
const ref = value => ({ value })
const gids = Array.from({ length: 400 }, (_, index) => 100000 + index)
const settings = values => ({ knownFriendGids: values, knownFriendGidSyncCooldownSec: 600, friendsListCacheTtlSec: 60 })
const reply = values => ({ data: { ok: true, data: settings(values) } })
const timeout = () => Object.assign(new Error('request timed out'), { code: 'ECONNABORTED' })

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function storeHarness(handlers = {}) {
  const account = { currentAccountId: 'account-a' }
  const calls = []
  const api = Object.fromEntries(['get', 'post'].map(method => [method, async (...args) => {
    calls.push({ method, args })
    if (!handlers[method])
      throw new Error(`Unexpected offline API call: ${method} ${args[0]}`)
    return handlers[method](...args)
  }]))
  const dependencies = {
    'vue': { ref },
    'pinia': { defineStore: (_id, setup) => setup },
    '@/api': { default: api },
    '@/stores/account': { useAccountStore: () => account },
  }
  const mod = { exports: {} }
  new Function('require', 'exports', 'module', transpile(storeSource))((name) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`)
    return dependencies[name]
  }, mod.exports, mod)
  return { store: mod.exports.useFriendStore(), account, calls }
}

function pageHarness(result = { ok: true, addedCount: 400 }) {
  const messages = []
  const calls = []
  const currentAccountId = ref('account-a')
  const batchGidInput = ref(gids.join('\n'))
  const showBatchAddGidModal = ref(true)
  const knownFriendSettingsSaving = ref(false)
  const dependencies = {
    currentAccountId,
    batchGidInput,
    showBatchAddGidModal,
    knownFriendSettingsSaving,
    friendStore: { async batchAddKnownFriendGids(...args) { calls.push(args); return result } },
    toast: Object.fromEntries(['success', 'error', 'warning'].map(kind => [kind, message => messages.push({ kind, message })])),
    refreshFriendsAfterKnownGidChange() { throw new Error('Import must not wait for a full friend refresh') },
  }
  const names = ['parseBatchGids', 'handleBatchAddKnownFriendGids']
  const selected = pageAst.statements.filter((node) => {
    if (ts.isFunctionDeclaration(node))
      return names.includes(node.name?.text)
    return ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => declaration.name.getText(pageAst) === 'GID_BATCH_SEPARATOR_RE')
  })
  assert.equal(selected.length, 3)
  const source = `${selected.map(node => node.getText(pageAst)).join('\n')}\nreturn handleBatchAddKnownFriendGids;`
  const run = new Function(...Object.keys(dependencies), transpile(source))(...Object.values(dependencies))
  return { ...dependencies, run, messages, calls }
}

test('400 GIDs are submitted once with a bounded import timeout and no automatic full friend read', async () => {
  const h = storeHarness({ post: async () => ({ ...reply(gids), data: { ...reply(gids).data, addedCount: 400 } }) })
  const result = await h.store.batchAddKnownFriendGids('account-a', [...gids, gids[0]])
  assert.deepEqual(result, { ok: true, addedCount: 400, error: '' })
  assert.equal(h.calls.length, 1)
  const { method, args } = h.calls[0]
  assert.equal(method, 'post')
  assert.equal(args[0], '/api/friend-known-gids/batch-add')
  assert.deepEqual(args[1].gids, gids)
  assert.equal(args[2].timeout, 60000)
  assert.equal(args[2].skipErrorToast, true)
  assert.deepEqual(h.store.knownFriendGids.value, gids)
  assert.equal(h.store.knownFriendSettingsSaving.value, false)
})

test('a timed out write is confirmed by one account-scoped settings read without resubmission', async () => {
  const h = storeHarness({ post: async () => { throw timeout() }, get: async () => reply(gids) })
  const result = await h.store.batchAddKnownFriendGids('account-a', gids)
  assert.deepEqual(result, { ok: true, addedCount: 0, verifiedCount: 400 })
  assert.deepEqual(h.calls.map(call => call.method), ['post', 'get'])
  assert.equal(h.calls[1].args[0], '/api/friend-known-gids')
  assert.equal(h.calls[1].args[1].headers['x-account-id'], 'account-a')
  assert.deepEqual(h.store.knownFriendGids.value, gids)
})

test('partial membership and an unavailable verification remain unconfirmed without a retry', async (t) => {
  for (const mode of ['partial', 'unavailable']) {
    await t.test(mode, async () => {
      const h = storeHarness({
        post: async () => { throw timeout() },
        get: async () => { if (mode === 'unavailable') throw timeout(); return reply(gids.slice(0, 399)) },
      })
      const result = await h.store.batchAddKnownFriendGids('account-a', gids)
      assert.equal(result.ok, false)
      assert.equal(result.unconfirmed, true)
      assert.match(result.error, /勿重复提交/)
      assert.deepEqual(h.calls.map(call => call.method), ['post', 'get'])
      assert.equal(h.store.knownFriendSettingsSaving.value, false)
    })
  }
})

test('explicit authorization rejection stays a failure and does not invoke a verification query', async () => {
  const h = storeHarness({ post: async () => { throw { response: { status: 403, data: { error: '无权访问该账号' } } } } })
  const result = await h.store.batchAddKnownFriendGids('account-a', gids)
  assert.equal(result.ok, false)
  assert.equal(result.error, '无权访问该账号')
  assert.equal(result.unconfirmed, undefined)
  assert.equal(h.calls.length, 1)
})

test('late success or verification from a previous account cannot overwrite the selected account', async (t) => {
  for (const verify of [false, true]) {
    await t.test(verify ? 'verification' : 'direct receipt', async () => {
      const pending = deferred()
      const h = storeHarness({ post: async () => { if (verify) throw timeout(); return pending.promise }, get: async () => pending.promise })
      const work = h.store.batchAddKnownFriendGids('account-a', gids)
      await Promise.resolve()
      h.account.currentAccountId = 'account-b'
      h.store.knownFriendGids.value = [999]
      pending.resolve(reply(gids))
      assert.equal((await work).ok, true)
      assert.deepEqual(h.store.knownFriendGids.value, [999])
    })
  }
})

test('an in-flight import blocks a second submission and releases saving state on completion', async () => {
  const pending = deferred()
  const h = storeHarness({ post: async () => pending.promise })
  const first = h.store.batchAddKnownFriendGids('account-a', gids)
  assert.equal(h.store.knownFriendSettingsSaving.value, true)
  assert.equal((await h.store.batchAddKnownFriendGids('account-a', gids)).ok, false)
  assert.equal(h.calls.length, 1)
  pending.resolve(reply(gids))
  await first
  assert.equal(h.store.knownFriendSettingsSaving.value, false)
})

test('the page reports a committed import immediately without waiting for friend details', async () => {
  const h = pageHarness()
  await h.run()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0][1].length, 400)
  assert.equal(h.batchGidInput.value, '')
  assert.equal(h.showBatchAddGidModal.value, false)
  assert.equal(h.messages.length, 1)
  assert.equal(h.messages[0].kind, 'success')
  assert.match(h.messages[0].message, /400.*刷新列表/)
})

test('the page retains unconfirmed input and distinguishes read-back confirmation from a new-add count', async () => {
  const h = pageHarness({ ok: false, addedCount: 0, unconfirmed: true, error: '导入结果暂未确认，请勿重复提交' })
  const before = h.batchGidInput.value
  await h.run()
  assert.equal(h.batchGidInput.value, before)
  assert.equal(h.showBatchAddGidModal.value, true)
  assert.equal(h.messages[0].kind, 'warning')
  const checked = pageHarness({ ok: true, addedCount: 0, verifiedCount: 400 })
  await checked.run()
  assert.match(checked.messages[0].message, /已核对 400 个 GID/)
  assert.doesNotMatch(checked.messages[0].message, /添加 0/)
})

test('the page ignores late receipts after account switch and preserves text edited during a submission', async () => {
  const switched = pageHarness()
  const pending = deferred()
  switched.friendStore.batchAddKnownFriendGids = () => pending.promise
  const work = switched.run()
  switched.currentAccountId.value = 'account-b'
  switched.batchGidInput.value = '8888'
  pending.resolve({ ok: true, addedCount: 400 })
  await work
  assert.equal(switched.batchGidInput.value, '8888')
  assert.equal(switched.messages.length, 0)
  const edited = pageHarness()
  const updated = deferred()
  edited.friendStore.batchAddKnownFriendGids = () => updated.promise
  const saving = edited.run()
  edited.batchGidInput.value = '7777'
  updated.resolve({ ok: true, addedCount: 400 })
  await saving
  assert.equal(edited.batchGidInput.value, '7777')
  assert.equal(edited.showBatchAddGidModal.value, true)
})
