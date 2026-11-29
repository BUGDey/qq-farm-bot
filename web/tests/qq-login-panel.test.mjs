import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/QqLoginPanel.vue', import.meta.url), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(`${source}\nexport { uin, password, submitPassword, changeMethod, quickLogin, cancelLogin, refreshQr, cancelled, message }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
function fixture() {
  let unmount
  let poll
  const events = []
  const calls = []
  const store = { task: { taskId: 'task', status: 'waiting' }, loading: false, checking: false, error: '', savedAccounts: [],
    start: async payload => calls.push(payload), cancel: async () => calls.push('cancel'), clearSavedAccounts: () => calls.push('clear-list'), checkLogin: async () => ({ code: 'code', taskId: 'task', accountId: 'owned-account' }) }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'defineEmits', js)(id => {
    if (id === 'vue') return { ref: value => ({ value }), computed: fn => ({ get value() { return fn() } }), onMounted() {}, onBeforeUnmount: fn => { unmount = fn } }
    if (id === '@vueuse/core') return { useIntervalFn: fn => { poll = fn; return { pause() {}, resume() {} } } }
    if (id === '@/stores/napcat-login') return { useNapCatLoginStore: () => store }
    return {}
  }, module, module.exports, () => (...args) => events.push(args))
  return { ...module.exports, store, events, calls, poll: () => poll(), unmount: () => unmount() }
}

test('real numeric QQ passes validation and password input clears before request completion', async () => {
  const panel = fixture()
  panel.uin.value = '123456'
  panel.password.value = 'fixture-password'
  const submitting = panel.submitPassword()
  assert.equal(panel.password.value, '')
  await submitting
  assert.deepEqual(panel.calls[0], { mode: 'password', uin: '123456', password: 'fixture-password' })
})

test('scanned and initializing tasks keep waiting beyond the old QR rotation age', async () => {
  for (const status of ['scanned', 'initializing']) {
    const panel = fixture()
    let polls = 0
    panel.store.task = { taskId: 'waiting', status, qrImage: 'qr' }
    panel.store.qrCreatedAt = Date.now() - 150000
    panel.store.checkLogin = async () => { polls++; return null }
    await panel.poll()
    await panel.poll()
    assert.equal(polls, 2)
    assert.deepEqual(panel.calls, [])
    assert.match(panel.message.value, status === 'initializing' ? /手机已确认.*核心.*初始化.*等待/ : /已扫码.*手机/)
  }
})

test('transient errors do not block polling or rotate an old QR; terminal states stop', async () => {
  const panel = fixture()
  let polls = 0
  panel.store.qrCreatedAt = Date.now() - 150000
  panel.store.task.qrImage = 'qr'
  panel.store.error = '网络暂时不可用'
  panel.store.checkLogin = async () => { polls++; return null }
  await panel.poll()
  assert.equal(polls, 1)
  assert.deepEqual(panel.calls, [])
  for (const status of ['error', 'failed', 'expired', 'cancelled', 'success']) {
    panel.store.task.status = status
    await panel.poll()
  }
  assert.equal(polls, 1)
})

test('panel success preserves task and original saved-account binding', async () => {
  const panel = fixture()
  await panel.poll()
  assert.deepEqual(panel.events, [['success', { code: 'code', taskId: 'task', accountId: 'owned-account' }]])
})

test('unmount clears secret and releases task; late Code cannot emit success', async () => {
  const panel = fixture()
  let resolve
  panel.store.checkLogin = () => new Promise(r => { resolve = r })
  const polling = panel.poll()
  panel.password.value = 'pending-secret'
  panel.unmount()
  resolve({ code: 'late-code', taskId: 'task' })
  await polling
  assert.deepEqual(panel.events, [])
  assert.equal(panel.password.value, '')
  assert.deepEqual(panel.calls, ['cancel', 'clear-list'])
})

test('cancel login clears secrets and blocks a late successful scan until explicitly restarted', async () => {
  const panel = fixture()
  let resolve
  panel.store.checkLogin = () => new Promise(r => { resolve = r })
  const polling = panel.poll()
  panel.password.value = 'pending-secret'
  await panel.cancelLogin()
  resolve({ code: 'late-code', taskId: 'task' })
  await polling
  assert.equal(panel.cancelled.value, true)
  assert.equal(panel.password.value, '')
  assert.deepEqual(panel.events, [])
  assert.deepEqual(panel.calls, ['cancel'])
  await panel.poll()
  assert.deepEqual(panel.calls, ['cancel'])
  await panel.refreshQr()
  assert.equal(panel.cancelled.value, false)
  assert.deepEqual(panel.calls[1], { refresh: true })
})

test('new-device verification only submits login for explicit successful poll status', async () => {
  for (const status of [undefined, '', 3, 0, '0']) {
    const panel = fixture()
    panel.store.task = { taskId: 'device', status: 'device', deviceQrImage: 'qr' }
    const actions = []
    panel.store.action = async path => { actions.push(path); return { deviceStatus: status } }
    await panel.poll()
    assert.deepEqual(actions, status === 0 || status === '0' ? ['password/device/poll', 'password/device/login'] : ['password/device/poll'])
  }
})

test('modal submits authoritative task binding and targets original quick-login account without renaming it', async () => {
  const modalSource = readFileSync(new URL('../src/components/AccountModal.vue', import.meta.url), 'utf8').match(/async function completeQqLogin[^]*?\n}/)[0]
  const js = ts.transpileModule(`${modalSource}\nreturn completeQqLogin`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const saves = []
  const complete = new Function('props', 'activeTab', 'qqAccountName', 'addAccount', js)({ show: true, editData: { id: 'different-edit-id', name: 'Different name' } }, { value: 'qq' }, { value: '' }, async payload => saves.push(payload))
  await complete({ code: 'code', taskId: 'task', accountId: 'saved-id', uin: '123456', nickname: 'New nick' })
  assert.equal(saves[0].napcatLoginTaskId, 'task')
  assert.equal(saves[0].id, 'saved-id')
  assert.equal(saves[0].name, undefined)
  assert.equal(saves[0].startAfterSave, true)
})
