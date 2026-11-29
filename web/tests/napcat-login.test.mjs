import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/stores/napcat-login.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const ok = data => ({ data: { ok: true, data } })
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function fixture(handler) {
  const requests = []
  const api = Object.fromEntries(['get', 'post'].map(method => [method, async (url, body, options) => {
    requests.push({ method, url, body, options })
    return handler(url, body, options)
  }]))
  const module = { exports: {} }
  new Function('require', 'module', 'exports', js)(id => {
    if (id === 'pinia') return { defineStore: (_id, setup) => setup }
    if (id === 'vue') return { ref: value => ({ value }) }
    if (id === '@/api') return { default: api }
    throw new Error(id)
  }, module, module.exports)
  return { store: module.exports.useNapCatLoginStore(), requests }
}

test('closing while QR creation is pending releases the late task without adopting it', async () => {
  const late = deferred()
  const { store, requests } = fixture(url => url.endsWith('/tasks') ? late.promise : ok({}))
  const create = store.start({ refresh: true })
  await Promise.resolve()
  await store.cancel()
  late.resolve(ok({ taskId: 'late-qr', status: 'waiting', qrImage: 'qr' }))
  assert.equal(await create, false)
  assert.equal(store.task.value, null)
  assert.equal(store.loading.value, false)
  assert.ok(requests.some(r => r.url === '/api/napcat-login/tasks/late-qr/cancel'))
})

test('old Code completion cannot overwrite a switched login task', async () => {
  const code = deferred()
  let count = 0
  const { store } = fixture(url => {
    if (url.endsWith('/tasks')) return ok({ taskId: `task-${++count}`, status: 'waiting' })
    if (url.endsWith('/status')) return ok({ status: 'confirmed' })
    if (url.endsWith('/code')) return code.promise
    return ok({})
  })
  await store.start({})
  const checking = store.checkLogin()
  await Promise.resolve()
  await Promise.resolve()
  await store.start({ refresh: true })
  code.resolve(ok({ code: 'old-account-code', uin: '12345' }))
  assert.equal(await checking, null)
  assert.equal(store.task.value.taskId, 'task-2')
  assert.equal(store.task.value.status, 'waiting')
})

test('concurrent polls issue one status and one Code request', async () => {
  const status = deferred()
  const { store, requests } = fixture(url => {
    if (url.endsWith('/tasks')) return ok({ taskId: 'one', status: 'waiting' })
    if (url.endsWith('/status')) return status.promise
    return ok({ code: 'code', uin: '12345' })
  })
  await store.start({})
  const first = store.checkLogin()
  assert.equal(await store.checkLogin(), null)
  status.resolve(ok({ status: 'confirmed' }))
  assert.equal((await first).code, 'code')
  assert.equal(requests.filter(r => r.url.endsWith('/status')).length, 1)
  assert.equal(requests.filter(r => r.url.endsWith('/code')).length, 1)
})

test('password/captcha/device actions are scoped to a task and never resend password', async () => {
  const { store, requests } = fixture((url) => {
    if (url.endsWith('/tasks')) return ok({ taskId: 'password', status: 'captcha', needCaptcha: true, proofWaterUrl: 'https://example.test/' })
    if (url.endsWith('/captcha')) return ok({ taskId: 'password', status: 'device', needNewDevice: true })
    if (url.endsWith('/qrcode')) return ok({ taskId: 'password', status: 'device', deviceQrImage: 'qr', bytesToken: 'server-only-token', newDevicePullQrCodeSig: 'server-only-sig' })
    if (url.endsWith('/poll')) return ok({ taskId: 'password', status: 'device', deviceStatus: 0 })
    return ok({ taskId: 'password', status: 'password_pending' })
  })
  await store.start({ mode: 'password', uin: '12345', password: 'fixture-secret' })
  await store.action('password/captcha', { ticket: 'ticket', randstr: 'rand', sid: 'sid' })
  await store.action('password/device/qrcode')
  assert.equal(JSON.stringify(store.task.value).includes('server-only'), false)
  await store.action('password/device/poll')
  await store.action('password/device/login')
  assert.equal(store.task.value.status, 'password_pending')
  for (const req of requests.slice(1)) assert.equal('password' in req.body, false)
  assert.equal(JSON.stringify(store).includes('fixture-secret'), false)
})

test('late challenge and saved-account list cannot repopulate a closed session', async () => {
  const challenge = deferred()
  const saved = deferred()
  const { store } = fixture(url => {
    if (url.endsWith('/saved-accounts')) return saved.promise
    if (url.endsWith('/captcha')) return challenge.promise
    return ok({ taskId: 'task', status: 'captcha' })
  })
  await store.start({})
  const action = store.action('password/captcha', { ticket: 'ticket' })
  const list = store.loadSavedAccounts()
  await store.cancel()
  store.clearSavedAccounts()
  challenge.resolve(ok({ status: 'device', deviceQrImage: 'stale' }))
  saved.resolve(ok({ accounts: [{ accountId: 'old-owner', uin: '12345' }] }))
  assert.equal(await action, null)
  await list
  assert.equal(store.task.value, null)
  assert.deepEqual(store.savedAccounts.value, [])
})

test('initializing preserves public diagnostics and expiry but excludes private fields', async () => {
  const expiresAt = Date.now() + 300000
  const { store, requests } = fixture(url => ok(url.endsWith('/tasks')
    ? { taskId: 'init', status: 'waiting', expiresAt }
    : { status: 'initializing', error: '手机已确认，核心初始化中', password: 'private', ticket: 'private' }))
  await store.start({})
  await store.checkLogin()
  assert.equal(store.task.value.status, 'initializing')
  assert.equal(store.task.value.expiresAt, expiresAt)
  assert.equal(store.error.value, '手机已确认，核心初始化中')
  assert.equal(JSON.stringify(store.task.value).includes('private'), false)
  assert.equal(requests.some(r => r.url.endsWith('/code')), false)
})

test('network and 5xx failures retry, and successful Code clears old errors', async () => {
  for (const status of [undefined, 500, 503]) {
    let attempts = 0
    const { store } = fixture(url => {
      if (url.endsWith('/tasks')) return ok({ taskId: 'retry', status: 'waiting' })
      if (url.endsWith('/status') && ++attempts === 1) throw { response: status ? { status, data: { error: 'temporary' } } : undefined }
      if (url.endsWith('/status')) return ok({ status: 'confirmed' })
      return ok({ code: 'recovered' })
    })
    await store.start({})
    assert.equal(await store.checkLogin(), null)
    assert.ok(store.error.value)
    assert.equal((await store.checkLogin()).code, 'recovered')
    assert.equal(store.error.value, '')
    assert.equal(store.task.value.error, '')
    assert.equal(attempts, 2)
  }
})

test('authorization, missing tasks and expiry stop polling until restart', async () => {
  for (const status of [401, 403, 404]) {
    const { store, requests } = fixture(url => {
      if (url.endsWith('/tasks')) return ok({ taskId: 'terminal', status: 'waiting' })
      throw { response: { status, data: { error: '任务不可用' } } }
    })
    await store.start({})
    await store.checkLogin()
    await store.checkLogin()
    assert.equal(store.task.value.status, 'error')
    assert.equal(store.error.value, '任务不可用')
    assert.equal(requests.filter(r => r.url.endsWith('/status')).length, 1)
  }
  const { store, requests } = fixture(() => ok({ taskId: 'expired', status: 'initializing', expiresAt: Date.now() - 1 }))
  await store.start({})
  await store.checkLogin()
  assert.equal(store.task.value.status, 'expired')
  assert.match(store.error.value, /过期/)
  assert.equal(requests.length, 1)
})

test('late poll failure cannot populate a cancelled or replaced generation', async () => {
  let reject
  const pending = new Promise((_resolve, r) => { reject = r })
  const { store } = fixture(url => url.endsWith('/status') ? pending : ok({ taskId: 'old', status: 'waiting' }))
  await store.start({})
  const poll = store.checkLogin()
  await store.cancel()
  reject({ response: { status: 404, data: { error: 'stale failure' } } })
  await poll
  assert.equal(store.task.value, null)
  assert.equal(store.error.value, '')
  assert.equal(store.checking.value, false)
})

test('quick login uses backend-owned saved-account identifiers and silent request errors', async () => {
  const { store, requests } = fixture(() => ok({ taskId: 'quick', mode: 'quick', status: 'password_pending' }))
  await store.start({ accountId: 'owned-id', uin: '12345' }, true)
  assert.equal(requests[0].url, '/api/napcat-login/tasks/quick-login')
  assert.deepEqual(requests[0].body, { accountId: 'owned-id', uin: '12345' })
  assert.ok(requests.every(r => r.options.skipErrorToast))
})
