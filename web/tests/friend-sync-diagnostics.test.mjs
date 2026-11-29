import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/stores/friend.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
function fixture(get) {
  const account = { currentAccountId: 'a' }
  const requests = []
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', js)((id) => {
    if (id === 'pinia') return { defineStore: (_name, setup) => setup }
    if (id === 'vue') return { ref: value => ({ value }) }
    if (id === '@/stores/account') return { useAccountStore: () => account }
    if (id === '@/api') return { __esModule: true, default: { get: async (...args) => { requests.push(args); return get(...args) } } }
    throw Error(id)
  }, mod, mod.exports)
  return { store: mod.exports.useFriendStore(), account, requests }
}
const diagnostics = { known: 238, eligible: 238, filtered: 0, attempted: 238, returned: 28, missing: 210, failedBatches: 0, pendingRetryCount: 210, pausedCount: 0, partial: true, batches: [{ requested: 40, returned: 28, missing: 12, error: '' }] }
test('old array, route sibling and worker wrapper remain compatible and force refresh is explicit', async () => {
  const responses = [
    { ok: true, data: [{ gid: 1 }] },
    { ok: true, data: [{ gid: 2 }], qqSyncDiagnostics: diagnostics },
    { ok: true, data: { friends: [{ gid: 3 }], qqSyncDiagnostics: diagnostics } },
  ]
  const f = fixture(async () => ({ data: responses.shift() }))
  await f.store.fetchFriends('a')
  assert.equal(f.store.friends.value[0].gid, 1)
  assert.equal(f.store.qqSyncDiagnostics.value, null)
  await f.store.fetchFriends('a', true)
  assert.equal(f.store.friends.value[0].gid, 2)
  assert.equal(f.store.qqSyncDiagnostics.value, diagnostics)
  assert.deepEqual(f.requests[1][1].params, { forceSync: 'true' })
  await f.store.fetchFriends('a')
  assert.equal(f.store.friends.value[0].gid, 3)
})
test('failed refresh preserves last friends and reports diagnostics without false success', async () => {
  let fail = false
  const f = fixture(async () => ({ data: fail ? { ok: false, error: 'failed', qqSyncDiagnostics: { ...diagnostics, failedBatches: 6 } } : { ok: true, data: [{ gid: 1 }] } }))
  await f.store.fetchFriends('a')
  fail = true
  await f.store.fetchFriends('a', true)
  assert.equal(f.store.friends.value[0].gid, 1)
  assert.equal(f.store.friendsError.value, 'failed')
  assert.equal(f.store.qqSyncDiagnostics.value.failedBatches, 6)
})
test('account switch clears diagnostics and late response cannot restore previous account data', async () => {
  let resolve
  const f = fixture(() => new Promise(yes => { resolve = yes }))
  const pending = f.store.fetchFriends('a')
  f.account.currentAccountId = 'b'
  f.store.clearFriendData()
  resolve({ data: { ok: true, data: [{ gid: 1 }], qqSyncDiagnostics: diagnostics } })
  await pending
  assert.deepEqual(f.store.friends.value, [])
  assert.equal(f.store.qqSyncDiagnostics.value, null)
  assert.equal(f.store.friendsError.value, '')
  assert.equal(f.store.loading.value, false)
})
