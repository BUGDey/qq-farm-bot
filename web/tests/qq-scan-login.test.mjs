import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/AccountModal.vue', import.meta.url), 'utf8')
const script = source.match(/<script setup lang="ts">([^]*?)<\/script>/)[1]
const js = ts.transpileModule(`${script}\nexport { startQqLogin, cancelQqTask, pollQqLogin, loadQqCapability, qqReady, qqEnabled, qqTaskId, qqQrImage, qqLoading, qqChecking, qqError, qqQrCreatedAt, activeTab, close, loading, errorMessage, addAccount }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const ok = data => ({ data: { ok: true, data } })
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

function fixture(handler = () => ok({})) {
  const requests = []
  const events = []
  const props = { show: true, editData: undefined }
  const api = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, async (url, body, options) => {
    requests.push({ method, url, body, options })
    return handler(url, body, options)
  }]))
  const vue = { ref: value => ({ value }), reactive: value => value, computed: fn => ({ get value() { return fn() } }), watch() {}, useId: () => 'fixture' }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'defineProps', 'defineEmits', 'document', 'localStorage', js)(id => {
    if (id === 'vue') return vue
    if (id === '@vueuse/core') return { useEventListener() {}, useIntervalFn: () => ({ pause() {}, resume() {} }) }
    if (id === '@/api') return { default: api }
    if (id === '@/stores/login-feature-flags') return { useLoginFeatureFlagsStore: () => ({ harLogin: false }) }
    if (id === '@/stores/wx-login') return { useWxLoginStore: () => ({ resetState() {} }) }
    if (id === '@/composables/useModalFocus') return { useModalFocus() {} }
    return {}
  }, module, module.exports, () => props, () => (...args) => events.push(args), {}, { setItem() {}, getItem() {} })
  const modal = module.exports
  modal.activeTab.value = 'qq'
  modal.qqReady.value = true
  return { ...modal, props, requests, events }
}

test('baseline QQ scan obtains a QR, polls confirmation, exchanges Code and saves the requested account', async () => {
  const modal = fixture(url => {
    if (url === '/api/napcat-login/tasks') return ok({ taskId: 'scan', qrImage: 'data:image/png;base64,fixture' })
    if (url.endsWith('/status')) return ok({ status: 'confirmed' })
    if (url.endsWith('/code')) return ok({ code: 'fixture-code', uin: '12345', nickname: 'Fixture' })
    return { data: { ok: true, data: { accounts: [] } } }
  })
  modal.props.editData = { id: 'existing', name: 'Saved remark' }
  await modal.startQqLogin()
  assert.equal(modal.qqTaskId.value, 'scan')
  await modal.pollQqLogin()
  assert.deepEqual(modal.requests.map(r => r.url), ['/api/napcat-login/tasks', '/api/napcat-login/tasks/scan/status', '/api/napcat-login/tasks/scan/code', '/api/accounts'])
  assert.deepEqual(modal.requests[0].body, { refresh: false })
  assert.deepEqual(modal.requests.at(-1).body, { id: 'existing', name: 'Saved remark', code: 'fixture-code', platform: 'qq', loginType: 'qq_napcat', qq: '12345', uin: '12345', startAfterSave: true })
  assert.deepEqual(modal.events, [['saved'], ['close']])
  assert.equal(modal.loading.value, false)
})

test('manual QR refresh releases the old QR task before creating the replacement', async () => {
  let index = 0
  const modal = fixture(url => url === '/api/napcat-login/tasks' ? ok({ taskId: `qr-${++index}`, qrImage: 'qr' }) : ok({}))
  await modal.startQqLogin()
  await modal.startQqLogin()
  assert.deepEqual(modal.requests.map(r => r.url), ['/api/napcat-login/tasks', '/api/napcat-login/tasks/qr-1/cancel', '/api/napcat-login/tasks'])
  assert.deepEqual(modal.requests.at(-1).body, { refresh: true })
  assert.equal(modal.qqTaskId.value, 'qr-2')
})

test('cancelling while QR creation is pending releases the late task instead of adopting it', async () => {
  const late = deferred()
  const modal = fixture(url => url === '/api/napcat-login/tasks' ? late.promise : ok({}))
  const creating = modal.startQqLogin()
  await flush()
  await modal.cancelQqTask()
  late.resolve(ok({ taskId: 'late', qrImage: 'late-image' }))
  await creating
  assert.equal(modal.qqTaskId.value, '')
  assert.equal(modal.qqQrImage.value, '')
  assert.equal(modal.qqLoading.value, false)
  assert.ok(modal.requests.some(r => r.url === '/api/napcat-login/tasks/late/cancel'))
})

test('concurrent status polls issue only one status request', async () => {
  const response = deferred()
  const modal = fixture(url => url.endsWith('/status') ? response.promise : ok({}))
  modal.qqTaskId.value = 'pending'
  const first = modal.pollQqLogin()
  await modal.pollQqLogin()
  response.resolve(ok({ status: 'scanned' }))
  await first
  assert.equal(modal.requests.length, 1)
  assert.equal(modal.qqChecking.value, false)
})

test('closing during Code exchange prevents a late Code from saving an account', async () => {
  const response = deferred()
  const modal = fixture(url => url.endsWith('/code') ? response.promise : ok({ status: 'confirmed' }))
  modal.qqTaskId.value = 'old'
  const polling = modal.pollQqLogin()
  await flush()
  modal.props.show = false
  await modal.cancelQqTask()
  response.resolve(ok({ code: 'late-code' }))
  await polling
  assert.equal(modal.requests.some(r => r.url === '/api/accounts'), false)
  assert.deepEqual(modal.events, [])
})

test('a late account-save response does not close the modal for a different edited account', async () => {
  const response = deferred()
  const modal = fixture(url => {
    if (url.endsWith('/code')) return ok({ code: 'code', uin: '12345' })
    if (url === '/api/accounts') return response.promise
    return ok({ status: 'confirmed' })
  })
  modal.qqTaskId.value = 'save'
  modal.props.editData = { id: 'first' }
  const polling = modal.pollQqLogin()
  await flush()
  modal.props.editData = { id: 'second' }
  response.resolve({ data: { ok: true } })
  await polling
  assert.deepEqual(modal.events, [])
})

test('a superseded account-save response cannot release or overwrite the current save state', async () => {
  const oldResponse = deferred()
  const nextResponse = deferred()
  const modal = fixture((url, body) => url === '/api/accounts'
    ? (body.id === 'first' ? oldResponse.promise : nextResponse.promise)
    : ok({}))
  const oldSave = modal.addAccount({ id: 'first', code: 'old-code' })
  const nextSave = modal.addAccount({ id: 'second', code: 'new-code' })
  modal.errorMessage.value = 'current save state'
  oldResponse.resolve({ data: { ok: true } })
  await oldSave
  assert.equal(modal.loading.value, true)
  assert.equal(modal.errorMessage.value, 'current save state')
  assert.deepEqual(modal.events, [])
  nextResponse.resolve({ data: { ok: false, error: 'current refusal' } })
  await nextSave
  assert.equal(modal.loading.value, false)
  assert.equal(modal.errorMessage.value, '保存失败: current refusal')
})

test('capability still controls QQ scan availability without querying new login extensions', async () => {
  const modal = fixture(() => ok({ launchEnabled: true, enabled: false, reasons: ['Token missing'] }))
  await modal.loadQqCapability()
  assert.equal(modal.qqEnabled.value, true)
  assert.equal(modal.qqReady.value, false)
  assert.deepEqual(modal.requests.map(r => r.url), ['/api/napcat-login/capability'])
})

test('remaining entry points keep WeChat, capture, manual Code and YYB while QQ extensions are absent', () => {
  assert.match(source, /QQ 扫码/)
  assert.match(source, /微信扫码/)
  assert.match(source, /抓包登录/)
  assert.match(source, /手动填码/)
  assert.match(source, /YYB获取/)
  assert.match(source, /data\.data\.completed/)
  assert.doesNotMatch(source, /QqLoginPanel|completeQqLogin|napcatLoginTaskId|showAfterLogin/)
  const accountPanel = readFileSync(new URL('../src/components/settings/AccountSettingsTab.vue', import.meta.url), 'utf8')
  assert.match(accountPanel, /workerAlive/)
  assert.doesNotMatch(accountPanel, /qqFriendImportResult|qqImportVisibility/)
  const friends = readFileSync(new URL('../src/views/Friends.vue', import.meta.url), 'utf8')
  assert.match(friends, /handleBatchAddKnownFriendGids/)
  assert.match(friends, /qqSyncDiagnostics/)
  assert.match(source, /HarLoginPanel/)
  assert.match(source, /loginFeatureFlags.harLogin/)
  for (const rel of ['components/HarLoginPanel.vue', 'stores/login-feature-flags.ts', 'utils/har-login.ts', 'components/settings/HarLoginSettingsCard.vue'])
    assert.equal(existsSync(new URL(`../src/${rel}`, import.meta.url)), true, rel)
  for (const rel of ['components/QqLoginPanel.vue', 'stores/napcat-login.ts', 'stores/qq-import-visibility.ts'])
    assert.equal(existsSync(new URL(`../src/${rel}`, import.meta.url)), false, rel)
})
