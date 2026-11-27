/* eslint-disable test/no-import-node-test, no-new-func -- Execute the real Vue script with isolated API and timer fixtures. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/settings/RanchSettings.vue', import.meta.url), 'utf8')
const script = source.split('<script setup lang="ts">')[1].split('</script>')[0]
const exported = 'active, policy, strokeFriends, strokeFriendsLoading, strokeFriendsError, loadStrokeFriends, syncStrokeFriends, cancelStrokeFriends'
const js = ts.transpileModule(`${script}\nexport { ${exported} }`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function response(friends = [], extra = {}) {
  return { data: { ok: true, data: { friends, syncing: false, error: '', updatedAt: 1, ...extra } } }
}
function fixture(get = async () => response(), readonly = false) {
  const account = { currentAccountId: 'account-a' }
  const requests = []
  const timers = new Map()
  const watchers = []
  const unmounts = []
  const success = []
  const errors = []
  let nextTimer = 0
  let now = 1000000
  const api = { get: async (url, config) => {
    requests.push({ url, ...config })
    if (url === '/api/ranch/settings')
      return { data: { ok: true, data: {} } }
    return get(url, config)
  }, post: async () => { throw new Error('Selector must not clear the shared friend cache') } }
  const vue = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    watch: (watched, callback) => watchers.push({ watched, callback }),
    onUnmounted: callback => unmounts.push(callback),
  }
  const mod = { exports: {} }
  class Clock extends Date {
    static now() {
      return now
    }
  }
  new Function('require', 'exports', 'module', 'defineProps', 'setTimeout', 'clearTimeout', 'Date', js)((id) => {
    if (id === 'vue')
      return vue
    if (id === '@/api')
      return { __esModule: true, default: api }
    if (id === '@/stores/account')
      return { useAccountStore: () => account }
    if (id === '@/stores/toast')
      return { useToastStore: () => ({ success: value => success.push(value), error: value => errors.push(value) }) }
    if (id === '@/composables/useRanchActionLock')
      return { useRanchActionLock: () => new Set() }
    if (id.startsWith('@/components/'))
      return { __esModule: true, default: {} }
    throw new Error(`Unexpected import ${id}`)
  }, mod.exports, mod, () => ({ readonly }), (callback, delay) => {
    const id = ++nextTimer
    timers.set(id, { callback, delay })
    return id
  }, id => timers.delete(id), Clock)
  const ui = mod.exports
  ui.active.value = 'daily'
  return { ui, account, requests, timers, watchers, unmounts, success, errors, advance: (milliseconds) => {
    now += milliseconds
  }, poll: async () => {
    const [id, timer] = timers.entries().next().value
    timers.delete(id)
    timer.callback()
    for (let i = 0; i < 8; i++)
      await Promise.resolve()
  } }
}

test('selector consumes its real friends array, uses name, removes duplicates and never clears shared cache', async () => {
  const f = fixture(async () => response([
    { gid: '123', name: '好友名字', nickname: 'wrong' },
    { gid: 456, nickname: '昵称' },
    { gid: '123', name: '好友名字' },
    { gid: 0, name: 'invalid' },
    { gid: 'bad' },
  ]))
  await f.ui.loadStrokeFriends()
  assert.deepEqual(f.ui.strokeFriends.value, [{ gid: '123', name: '好友名字' }, { gid: '456', name: '昵称' }])
  assert.equal(f.requests[0].url, '/api/friends/options')
  assert.equal(f.requests[0].headers['x-account-id'], 'account-a')
  assert.equal(f.ui.strokeFriendsLoading.value, false)
  assert.equal(f.timers.size, 0)
})

test('force sync returns progress immediately and polls without starting duplicate refreshes', async () => {
  let calls = 0
  const f = fixture(async () => ++calls === 1 ? response([], { syncing: true }) : response([{ gid: '123', name: '同步好友' }]))
  await f.ui.syncStrokeFriends()
  assert.equal(f.ui.strokeFriendsLoading.value, true)
  assert.equal(f.requests[0].params.forceSync, 'true')
  await f.ui.syncStrokeFriends()
  assert.equal(calls, 1)
  assert.equal(f.timers.size, 1)
  await f.poll()
  assert.equal(f.requests[1].params, undefined)
  assert.equal(f.ui.strokeFriendsLoading.value, false)
  assert.deepEqual(f.success, ['好友名单已同步，共 1 人'])
  assert.equal(f.timers.size, 0)
})

test('failed refresh retains cached names and saved selections and reports no false success', async () => {
  let calls = 0
  const cached = [{ gid: '123', name: '旧名单' }]
  const f = fixture(async () => response(cached, ++calls === 1 ? { syncing: true } : { error: '好友服务暂不可用' }))
  f.ui.policy.value = { strokeIncludeGids: ['123', '999'] }
  await f.ui.syncStrokeFriends()
  await f.poll()
  assert.deepEqual(f.ui.strokeFriends.value, cached)
  assert.deepEqual(f.ui.policy.value.strokeIncludeGids, ['123', '999'])
  assert.equal(f.ui.strokeFriendsError.value, '好友服务暂不可用')
  assert.deepEqual(f.errors, ['好友服务暂不可用'])
  assert.deepEqual(f.success, [])
})

test('empty successful cache and invalid error responses remain distinct', async () => {
  const empty = fixture()
  await empty.ui.loadStrokeFriends()
  assert.equal(empty.ui.strokeFriendsError.value, '')
  const failed = fixture(async () => ({ data: { ok: false, error: '账号未运行' } }))
  failed.ui.strokeFriends.value = [{ gid: '123', name: '保留' }]
  await failed.ui.syncStrokeFriends()
  assert.equal(failed.ui.strokeFriendsError.value, '账号未运行')
  assert.equal(failed.ui.strokeFriends.value.length, 1)
  assert.deepEqual(failed.success, [])
})

test('account switch aborts in-flight request and ignores old-account results', async () => {
  const pending = deferred()
  let calls = 0
  const f = fixture(async () => ++calls === 1 ? pending.promise : response([{ gid: '456', name: '新账号好友' }]))
  const old = f.ui.loadStrokeFriends()
  f.account.currentAccountId = 'account-b'
  f.watchers.find(watcher => typeof watcher.watched === 'function').callback()
  assert.equal(f.requests[0].signal.aborted, true)
  f.ui.active.value = 'daily'
  await f.ui.loadStrokeFriends()
  pending.resolve(response([{ gid: '123', name: '旧账号好友' }]))
  await old
  assert.deepEqual(f.ui.strokeFriends.value, [{ gid: '456', name: '新账号好友' }])
  assert.equal(f.ui.strokeFriendsError.value, '')
})

test('closing the dialog cancels polling and late failures cannot affect another view', async () => {
  const f = fixture(async () => response([], { syncing: true }))
  await f.ui.syncStrokeFriends()
  f.ui.active.value = ''
  f.watchers.find(watcher => watcher.watched === f.ui.active).callback('')
  assert.equal(f.timers.size, 0)
  assert.equal(f.ui.strokeFriendsLoading.value, false)
  assert.deepEqual(f.success, [])
  for (const callback of f.unmounts)
    callback()
  assert.equal(f.timers.size, 0)
})

test('unmount aborts pending read and stale rejected response is ignored', async () => {
  const pending = deferred()
  const f = fixture(async () => pending.promise)
  const request = f.ui.loadStrokeFriends()
  for (const callback of f.unmounts)
    callback()
  pending.reject(new Error('late failure'))
  await request
  assert.equal(f.requests[0].signal.aborted, true)
  assert.equal(f.ui.strokeFriendsError.value, '')
})

test('polling has a bounded wait and restores retry button if a task stays pending', async () => {
  const f = fixture(async () => response([], { syncing: true }))
  await f.ui.syncStrokeFriends()
  f.advance(240001)
  await f.poll()
  assert.equal(f.ui.strokeFriendsLoading.value, false)
  assert.equal(f.timers.size, 0)
  assert.equal(f.ui.strokeFriendsError.value, '好友同步仍在处理中，请稍后重试')
})

test('readonly settings cannot start synchronization', async () => {
  const f = fixture(async () => response(), true)
  await f.ui.syncStrokeFriends()
  assert.equal(f.requests.length, 0)
})
