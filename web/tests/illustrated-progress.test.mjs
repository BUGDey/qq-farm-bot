import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as vue from 'vue'
import { parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

const source = readFileSync(new URL('../src/stores/illustrated.ts', import.meta.url), 'utf8')
const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
function deferred() {
  let resolve
  const promise = new Promise(res => { resolve = res })
  return { promise, resolve }
}
const book = (extra = {}) => ({ ok: true, data: { items: [], summary: { total: 10, unlocked: 4, locked: 6, canBuy: 2 }, userLevel: 31, level: 5, currentScore: 1200, nextScore: 2400, ...extra } })
function fixture(responses = []) {
  const account = vue.reactive({ currentAccountId: 'a' })
  const requests = []
  const imports = {
    pinia: { defineStore: (_name, setup) => setup }, vue,
    '@/stores/account': { useAccountStore: () => account },
    '@/api': { __esModule: true, default: {
      async get(url, options) {
        requests.push({ url, options })
        assert.ok(responses.length, 'unexpected additional request')
        const response = await responses.shift()
        if (response instanceof Error) throw response
        return { data: response }
      },
      post() { assert.fail('display-only progress must not send a write request') },
    } },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', script)(id => {
    assert.ok(id in imports, `unexpected import ${id}`)
    return imports[id]
  }, module.exports, module)
  return { store: module.exports.useIllustratedStore(), account, requests }
}
const progress = store => [store.level.value, store.currentScore.value, store.nextScore.value]

test('illustrated progress preserves confirmed book metadata separately from account level', async () => {
  const f = fixture([book()])
  assert.deepEqual(progress(f.store), [null, null, null])
  await f.store.fetchList('a', false, 2)
  assert.deepEqual(progress(f.store), [5, 1200, 2400])
  assert.equal(f.store.userLevel.value, 31)
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].options.headers['x-account-id'], 'a')
  assert.equal(f.requests[0].options.params.illustrated_type, 2)
})

test('confirmed zero survives while missing or invalid progress replaces old values with unknown', async () => {
  const f = fixture([
    book({ level: 0, currentScore: 0, nextScore: 0 }),
    book({ level: undefined, currentScore: null, nextScore: undefined }),
    book({ level: -1, currentScore: Infinity, nextScore: '2400' }),
  ])
  await f.store.fetchList('a')
  assert.deepEqual(progress(f.store), [0, 0, 0])
  await f.store.fetchList('a')
  assert.deepEqual(progress(f.store), [null, null, null])
  await f.store.fetchList('a')
  assert.deepEqual(progress(f.store), [null, null, null])
})

test('switching book type rejects the old response and keeps the latest progress', async () => {
  const old = deferred()
  const f = fixture([old.promise, book({ level: 2, currentScore: 20, nextScore: 80 })])
  const first = f.store.fetchList('a', false, 1)
  f.store.clearIllustratedData()
  const second = f.store.fetchList('a', false, 2)
  await second
  old.resolve(book())
  await first
  assert.deepEqual(progress(f.store), [2, 20, 80])
  assert.equal(f.store.loading.value, false)
})

test('account guard rejects late data even when a replacement request has not started', async () => {
  const old = deferred()
  const f = fixture([old.promise])
  const pending = f.store.fetchList('a')
  f.account.currentAccountId = 'b'
  old.resolve(book())
  await pending
  assert.deepEqual(progress(f.store), [null, null, null])
})

test('clearing the view invalidates pending reads, including returning to the same account', async () => {
  const old = deferred()
  const f = fixture([book(), old.promise])
  await f.store.fetchList('a')
  const pending = f.store.fetchList('a', true)
  f.account.currentAccountId = 'b'
  f.store.clearIllustratedData()
  f.account.currentAccountId = 'a'
  assert.deepEqual(progress(f.store), [null, null, null])
  old.resolve(book({ level: 99 }))
  await pending
  assert.deepEqual(progress(f.store), [null, null, null])
  assert.equal(f.store.loading.value, false)
})

test('failed refresh preserves known same-book progress with an error instead of inventing a reset', async () => {
  const f = fixture([book(), new Error('read timeout')])
  await f.store.fetchList('a')
  await f.store.fetchList('a', true)
  assert.deepEqual(progress(f.store), [5, 1200, 2400])
  assert.equal(f.store.error.value, 'read timeout')
})

test('actual illustrated template renders book level and scores, then honest unknown placeholders', async () => {
  const f = fixture([book()])
  await f.store.fetchList('a')
  const template = parse(readFileSync(new URL('../src/views/Illustrated.vue', import.meta.url), 'utf8')).descriptor.template.content
  const stub = { render: () => null }
  const noop = () => {}
  const component = {
    template,
    components: { RanchIllustrated: stub, BaseButton: stub, IllustratedItemCard: stub, CollectionsPanel: stub, MutationCatalogPanel: stub, ConfirmModal: stub },
    setup: () => ({ ...f.store, isRanchBook: false, isIllustratedMode: true, viewTabs: [], filterTabs: [], viewMode: 'crop', lockedCount: 6, currentAccountId: 'a', filteredItems: [], showConfirm: false, confirmTitle: '', confirmMessage: '', confirmLoading: false, segmentedButtonClasses: () => [], confirmBuyAll: noop, refreshList: noop, confirmBuySeed: noop, runConfirmedAction: noop, closeConfirm: noop }),
  }
  const known = await renderToString(vue.createSSRApp(component))
  assert.match(known, /账号 Lv\.31/)
  assert.match(known, /图鉴 Lv\.5/)
  assert.match(known, /积分 1,200 \/ 2,400/)
  f.store.clearIllustratedData()
  const unknown = await renderToString(vue.createSSRApp(component))
  assert.match(unknown, /图鉴等级未确认/)
  assert.match(unknown, /积分 — \/ —/)
  assert.doesNotMatch(unknown, /图鉴 Lv\.5|积分 1,200/)
})
