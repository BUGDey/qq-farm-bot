import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function fixture() {
  const user = { token: 'session-one' }
  let onTokenChange
  const source = readFileSync(new URL('../src/stores/qq-import-visibility.ts', import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const mod = { exports: {} }
  const imports = {
    pinia: { defineStore: (_id, setup) => setup },
    vue: { ref: value => ({ value }), watch: (_get, callback) => { onTokenChange = callback } },
    '@/stores/user': { useUserStore: () => user },
  }
  new Function('require', 'exports', 'module', js)(id => imports[id], mod.exports, mod)
  return { store: mod.exports.useQqImportVisibilityStore(), changeToken(token) { user.token = token; onTokenChange() } }
}

test('historical imports are hidden until this session completes a QQ login', () => {
  const { store } = fixture()
  assert.equal(store.isVisible('existing-account'), false)
  store.showAfterLogin('scanned-account')
  assert.equal(store.isVisible('scanned-account'), true)
  assert.equal(store.isVisible('existing-account'), false)
})

test('logout and next panel login clear all visible import records', () => {
  const { store, changeToken } = fixture()
  store.showAfterLogin('account')
  changeToken('')
  assert.equal(store.isVisible('account'), false)
  store.showAfterLogin('account')
  changeToken('session-two')
  assert.equal(store.isVisible('account'), false)
  store.showAfterLogin('account')
  assert.equal(store.isVisible('account'), true)
  changeToken('session-three')
  assert.equal(store.isVisible('account'), false)
  assert.equal(fixture().store.isVisible('account'), false)
})

test('account card uses session visibility and successful QQ saves reveal the saved account', () => {
  const card = readFileSync(new URL('../src/components/settings/AccountSettingsTab.vue', import.meta.url), 'utf8')
  assert.ok(card.includes('acc.qqFriendImportResult && isOwnedAccount(acc) && qqImportVisibility.isVisible(acc.id)'))
  const modal = readFileSync(new URL('../src/components/AccountModal.vue', import.meta.url), 'utf8')
  const handler = modal.slice(modal.indexOf('async function addAccount(data: any)'), modal.indexOf('async function submitManual'))
  const js = ts.transpileModule(`${handler}\nexport { addAccount }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const shown = []
  let ok = true
  const mod = { exports: {} }
  new Function('exports', 'api', 'loading', 'errorMessage', 'emit', 'close', 'useQqImportVisibilityStore', js)(mod.exports,
    { post: async () => ({ data: { ok, data: { accounts: [{ id: 'new-id' }] } } }) },
    { value: false }, { value: '' }, () => {}, () => {}, () => ({ showAfterLogin: id => shown.push(id) }))
  return (async () => {
    await mod.exports.addAccount({ napcatLoginTaskId: 'task' })
    await mod.exports.addAccount({ id: 'existing-id', napcatLoginTaskId: 'task-2' })
    await mod.exports.addAccount({ code: 'manual' })
    ok = false
    await mod.exports.addAccount({ id: 'failed-id', napcatLoginTaskId: 'task-3' })
    assert.deepEqual(shown, ['new-id', 'existing-id'])
  })()
})
