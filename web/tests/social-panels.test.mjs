/* eslint-disable test/no-import-node-test, no-new-func -- Exercise actual account sessions and stores with offline transport. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const sources = {
  session: read('../src/utils/account-panel-session.ts'),
  close: read('../src/stores/close-friend.ts'),
  farm: read('../src/stores/farm-interaction-items.ts'),
}
function load(source, dependencies) {
  const mod = { exports: {} }
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'exports', 'module', js)((id) => {
    assert.ok(Object.hasOwn(dependencies, id), `Unexpected dependency: ${id}`)
    return dependencies[id]
  }, mod.exports, mod)
  return mod.exports
}
function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const reply = data => ({ data: { ok: true, data } })
const farmData = (isSelf = true) => ({
  hostGid: isSelf ? '100' : '200', isSelf, ownerName: '',
  items: [
    { itemId: '6011', name: '兔子', targetKind: 'farm', count: 3, usable: !isSelf, selfUsable: false, friendUsable: true },
    { itemId: '6012', name: '土地道具', targetKind: 'land', count: 2, usable: true, selfUsable: true, friendUsable: true },
    { itemId: '6001', name: '烟花', targetKind: 'farm', count: 1, usable: true, selfUsable: true, friendUsable: true },
  ],
  active: [{ itemId: '6011', itemName: '兔子', cleanable: isSelf }],
  clearableItemIds: isSelf ? ['6011'] : [], lands: [{ landId: '2', eligibleItemIds: ['6012'] }],
})
function fixture(t, kind = 'session', extra = {}) {
  const calls = []
  const current = vue.reactive({ id: 'A', online: true })
  const account = vue.reactive({ currentAccountId: 'A', currentAccount: { running: true, online: true } })
  const handlers = {
    get: async () => reply(kind === 'farm' ? farmData() : { account: current.id }),
    post: async () => reply({ confirmed: true }),
  }
  const api = Object.fromEntries(['get', 'post'].map(method => [method, (...args) => {
    calls.push({ method, args })
    return handlers[method](...args)
  }]))
  const scope = vue.effectScope()
  t.after(() => scope.stop())
  const sessionModule = load(sources.session, { vue, '@/api': { default: api } })
  const store = scope.run(() => {
    if (kind === 'session') {
      return sessionModule.createAccountPanelSession('/api/test', {
        accountId: () => current.id, online: () => current.online, ...extra,
      })
    }
    const module = load(sources[kind], {
      vue,
      pinia: { defineStore: (_name, setup) => setup },
      './account': { useAccountStore: () => account },
      './status': { useStatusStore: () => ({ currentStatusReady: false }) },
      '@/utils/account-panel-session': sessionModule,
    })
    return kind === 'farm' ? module.useFarmInteractionItemsStore() : module.useCloseFriendStore()
  })
  return { store, current, account, calls, handlers }
}

test('late account A reads are aborted and never overwrite an in-flight account B read', async (t) => {
  const h = fixture(t)
  const a = deferred()
  const b = deferred()
  h.handlers.get = (_path, config) => config.headers['x-account-id'] === 'A' ? a.promise : b.promise
  const first = h.store.load()
  const aSignal = h.calls[0].args[1].signal
  assert.equal(h.calls[0].args[1].timeout, 100000)
  h.current.id = 'B'
  assert.equal(aSignal.aborted, true)
  assert.equal(h.store.data.value, null)
  const second = h.store.load()
  a.resolve(reply({ account: 'A', secret: 'old data' }))
  await first
  assert.equal(h.store.loading.value, true)
  assert.equal(h.store.data.value, null)
  b.resolve(reply({ account: 'B' }))
  await second
  assert.deepEqual(h.store.data.value, { account: 'B' })
  assert.equal(h.calls[1].args[1].headers['x-account-id'], 'B')
})

test('one write in flight blocks double clicks; switching accounts discards its completion', async (t) => {
  const h = fixture(t)
  await h.store.load()
  const write = deferred()
  h.handlers.post = () => write.promise
  const first = h.store.write('apply', { gid: '300' })
  assert.equal(await h.store.write('apply', { gid: '300' }), null)
  assert.equal(h.calls.filter(item => item.method === 'post').length, 1)
  assert.equal(h.calls[1].args[2].headers['x-account-id'], 'A')
  assert.equal(h.calls[1].args[2].timeout, 130000)
  h.current.id = 'B'
  await h.store.load()
  write.resolve(reply({ confirmed: true, message: 'old write success' }))
  await first
  assert.equal(h.store.message.value, '')
  assert.deepEqual(h.store.data.value, { account: 'B' })
  h.current.id = 'A'
  assert.equal(h.store.outcomeUnknown.value, true)
  assert.equal(h.store.canWrite.value, false)
})

test('write timeouts stay unknown without automatic reads or resubmission; a manual fresh read unlocks', async (t) => {
  const h = fixture(t)
  await h.store.load()
  h.handlers.post = async () => { throw Object.assign(new Error('request timed out'), { code: 'ECONNABORTED' }) }
  const result = await h.store.write('place', { itemId: '6011' })
  assert.equal(result.outcomeUnknown, true)
  assert.equal(h.store.outcomeUnknown.value, true)
  assert.equal(h.store.canWrite.value, false)
  assert.equal(h.calls.length, 2)
  await h.store.write('place', { itemId: '6011' })
  assert.equal(h.calls.length, 2)
  h.handlers.get = async () => { throw new Error('read offline') }
  await h.store.load()
  assert.equal(h.store.outcomeUnknown.value, true)
  h.handlers.get = async () => reply({ account: 'A', checked: true })
  await h.store.load()
  assert.equal(h.store.outcomeUnknown.value, false)
  assert.equal(h.store.canWrite.value, true)
  assert.equal(h.calls.filter(item => item.method === 'post').length, 1)
})

test('structured unknown 409, successful-but-unconfirmed, and malformed writes all require verification', async (t) => {
  for (const mode of ['unknown409', 'unconfirmed', 'malformed']) {
    const h = fixture(t)
    await h.store.load()
    h.handlers.post = async () => {
      if (mode === 'unknown409')
        throw { response: { status: 409, data: { ok: false, error: '待核对', outcomeUnknown: true, errorType: 'CLOSE_FRIEND_RESULT_UNKNOWN' } } }
      return mode === 'malformed' ? { data: '<html>gateway</html>' } : reply({ confirmed: false })
    }
    await h.store.write('accept', { gid: '300' })
    assert.equal(h.store.outcomeUnknown.value, true, mode)
    assert.equal(h.store.canWrite.value, false, mode)
  }
})

test('cached or partial close-friend reads cannot clear an unknown write', async (t) => {
  const h = fixture(t, 'close')
  const full = { cached: false, partial: false, options: { relations: [{ type: 4, verified: true }] } }
  h.handlers.get = async () => reply(full)
  await h.store.load()
  h.handlers.post = async () => { throw new Error('response lost') }
  await h.store.accept('300')
  for (const invalid of [{ ...full, cached: true }, { ...full, partial: true, partialErrors: [{ section: 'friends', message: 'failed' }] }]) {
    h.handlers.get = async () => reply(invalid)
    await h.store.load({ force: 1 })
    assert.equal(h.store.outcomeUnknown.value, true)
    assert.equal(h.store.canWrite.value, false)
  }
  h.handlers.get = async () => reply(full)
  await h.store.load({ force: 1 })
  assert.equal(h.store.outcomeUnknown.value, false)
})

test('offline panels clear account data and send neither reads nor writes', async (t) => {
  const h = fixture(t)
  await h.store.load()
  h.current.online = false
  assert.equal(h.store.data.value, null)
  assert.equal(h.store.canWrite.value, false)
  const count = h.calls.length
  await h.store.load()
  await h.store.write('clear', { itemIds: ['6011'] })
  assert.equal(h.calls.length, count)
})

test('farm item store rejects offline account reads even if an older status claimed connected', async (t) => {
  const h = fixture(t, 'farm')
  await h.store.loadTarget()
  h.account.currentAccount.online = false
  const count = h.calls.length
  assert.equal(h.store.data.value, null)
  await h.store.loadTarget()
  await h.store.place('6012', '2')
  assert.equal(h.calls.length, count)
})

test('farm item writes enforce self/friend, land choice, selected clear types, and the legacy firework exclusion', async (t) => {
  const h = fixture(t, 'farm')
  await h.store.loadTarget()
  await h.store.place('6011')
  await h.store.place('6001')
  await h.store.place('6012')
  await h.store.place('6012', '99')
  await h.store.clear([])
  await h.store.clear(['9999'])
  assert.equal(h.calls.filter(item => item.method === 'post').length, 0)
  await h.store.place('6012', '2')
  assert.deepEqual(h.calls.at(-1).args[1], { itemId: '6012', gid: '100', landId: '2' })
  assert.equal(h.calls.at(-1).args[0], '/api/farm-items/place')
  await h.store.loadTarget()
  await h.store.clear(['6011', '6011'])
  assert.deepEqual(h.calls.at(-1).args[1], { gid: '100', itemIds: ['6011'] })
  await h.store.loadTarget()
  h.handlers.get = async () => reply(farmData(false))
  await h.store.loadTarget('200')
  const count = h.calls.length
  await h.store.clear(['6011'])
  assert.equal(h.calls.length, count)
  await h.store.place('6011')
  assert.deepEqual(h.calls.at(-1).args[1], { itemId: '6011', gid: '200' })
})

test('returning to an account with an interrupted friend-farm write verifies that same target', async (t) => {
  const h = fixture(t, 'farm')
  h.handlers.get = async (_path, config) => reply(config.params.gid === '200' ? farmData(false) : farmData())
  await h.store.loadTarget('200')
  const write = deferred()
  h.handlers.post = () => write.promise
  const pending = h.store.place('6011')
  h.account.currentAccountId = 'B'
  assert.equal(h.store.targetGid.value, '')
  await h.store.loadTarget()
  h.account.currentAccountId = 'A'
  assert.equal(h.store.targetGid.value, '200')
  assert.equal(h.store.outcomeUnknown.value, true)
  await h.store.loadTarget('')
  assert.equal(h.store.targetGid.value, '200')
  const count = h.calls.length
  await h.store.loadTarget()
  assert.equal(h.calls.length, count + 1)
  assert.deepEqual(h.calls.at(-1).args[1].params, { gid: '200' })
  assert.equal(h.calls.at(-1).args[1].headers['x-account-id'], 'A')
  write.resolve(reply({ confirmed: true }))
  await pending
  assert.equal(h.store.data.value.hostGid, '200')
})

test('a farm limit refusal never triggers automatic cleanup or another place', async (t) => {
  const h = fixture(t, 'farm')
  await h.store.loadTarget()
  h.handlers.post = async () => reply({ confirmed: false, limitReached: true, code: 'LIMIT', message: '已达上限' })
  await h.store.place('6012', '2')
  await h.store.place('6012', '2')
  assert.equal(h.store.needsRefresh.value, true)
  assert.equal(h.store.outcomeUnknown.value, false)
  assert.deepEqual(h.calls.map(item => item.args[0]), ['/api/farm-items', '/api/farm-items/place'])
})

test('close-friend read and mark-viewed are separate; write bodies retain decimal GIDs', async (t) => {
  const h = fixture(t, 'close')
  const gid = '9007199254740993'
  h.handlers.get = async () => reply({
    options: { relations: [{ type: 4, verified: true }], remarks: [] },
    applications: { applications: [{ gid, unread: true }, { gid: '300', unread: false }] },
    interactions: { page: 1, interactions: [] },
  })
  await h.store.load()
  assert.equal(h.calls.length, 1)
  await h.store.markApplicationsViewed()
  assert.equal(h.calls.at(-1).args[0], '/api/close-friends/applications-viewed')
  assert.deepEqual(h.calls.at(-1).args[1], { gids: [gid] })
  await h.store.load()
  await h.store.claimReward(gid)
  assert.deepEqual(h.calls.at(-1).args[1], { gid, eventType: 1 })
})

test('Vue entry points compile, partial errors are displayed, and type23 cannot use the generic use path', () => {
  const paths = [
    '../src/components/friends/CloseFriendsPanel.vue', '../src/components/FarmInteractionItemsPanel.vue',
    '../src/views/Friends.vue', '../src/components/BagPanel.vue', '../src/components/friends/FriendsTabs.vue',
    '../src/components/friends/FriendsPageHeader.vue',
  ]
  for (const [index, path] of paths.entries()) {
    const source = read(path)
    const parsed = parse(source)
    assert.deepEqual(parsed.errors, [], path)
    const script = compileScript(parsed.descriptor, { id: `social-${index}` })
    const template = compileTemplate({ source: parsed.descriptor.template.content, filename: path, id: `social-${index}`, compilerOptions: { bindingMetadata: script.bindings } })
    assert.deepEqual(template.errors, [], path)
  }
  const friends = read('../src/views/Friends.vue')
  assert.match(friends, /<CloseFriendsPanel v-if="activeTab === 'close-friends'"/)
  const close = read('../src/components/friends/CloseFriendsPanel.vue')
  assert.match(close, /data\.partialErrors/)
  assert.match(close, /weeklyErrors/)
  assert.match(close, /data\.friendsError/)
  assert.match(close, /data\.applicationsError/)
  assert.match(close, /data\.candidatesError/)
  assert.match(close, /data\.interactionsError/)
  const bag = read('../src/components/BagPanel.vue')
  assert.match(bag, /<FarmInteractionItemsPanel v-if="showInteractionItems"/)
  const ast = ts.createSourceFile('BagPanel.ts', bag.split('<script setup lang="ts">')[1].split('</script>')[0], ts.ScriptTarget.Latest, true)
  const selected = ast.statements.filter(node => ts.isFunctionDeclaration(node) && ['itemType', 'canUse', 'handleUseClick'].includes(node.name?.text))
  const source = `${selected.map(node => node.getText(ast)).join('\n')}\nreturn { canUse, handleUseClick };`
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const opened = []
  const modal = { value: null }
  const methods = new Function('openInteractionItem', 'useQuantity', 'confirmModal', js)(item => opened.push(item), { value: 1 }, modal)
  const item = { id: 6011, itemType: 23, usable: true, count: 5 }
  assert.equal(methods.canUse(item), false)
  methods.handleUseClick(item)
  assert.equal(opened.length, 1)
  assert.equal(modal.value, null)
  assert.equal(methods.canUse({ id: 6001, itemType: 23, count: 2 }), true)
  methods.handleUseClick({ id: 6001, itemType: 23, count: 2 })
  assert.equal(modal.value.action, 'use')
})
