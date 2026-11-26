import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
function setup(post) {
  const source = readFileSync(new URL('../src/components/activity/MapleMarketCompare.vue', import.meta.url), 'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm, '')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const props = { accountId: 'A', ownQuote: null, stock: 0, activityBusy: false }
  let accountChanged
  let unmount
  const listeners = new Map()
  const document = { hidden: false, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) }
  const dependencies = {
    ref: value => ({ value }), computed: fn => ({ get value() { return fn() } }),
    watch: (_get, fn) => { accountChanged = fn }, onUnmounted: fn => { unmount = fn }, useId: () => 'id',
    defineProps: () => props, defineEmits: () => () => {}, useToastStore: () => ({}),
    api: { post }, document, SWEET_POTATO_ACTIVITY_WINDOW: {}, isWithinActivityWindowMs: () => true,
    getMapleMarketErrorMessage: cause => cause.message,
  }
  const state = new Function(...Object.keys(dependencies), `${outputText}\nreturn { loadComparison, result, loading, starting, running, error, queryButtonText, statusText };`)(...Object.values(dependencies))
  return { ...state, props, document, changeAccount() { props.accountId = 'B'; accountChanged() }, hide() { document.hidden = true; listeners.get('visibilitychange')() }, unmount: () => unmount() }
}
const page = (start, nextOffset, total = 512) => ({ data: { ok: true, total, nextOffset, rows: [{ gid: start, name: `Friend ${start}`, quote: { remaining: 10, unitPrice: 100 } }] } })
const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

test('524 after progress ends loading, retains usable quotes and retries the failed cursor', async () => {
  const requests = []
  let calls = 0
  const state = setup(async (_path, body, options) => {
    requests.push({ body, options })
    if (++calls === 1) return page(200, 1)
    if (calls === 2) throw new Error('HTTP 524')
    return page(201, null, 2)
  })
  await state.loadComparison()
  assert.equal(state.running.value, false)
  assert.equal(state.loading.value, false)
  assert.equal(state.starting.value, false)
  assert.equal(state.result.value.status, 'ready')
  assert.equal(state.result.value.checked, 1)
  assert.equal(state.result.value.partial, true)
  assert.equal(state.error.value, 'HTTP 524')
  assert.equal(state.queryButtonText.value, '继续查询剩余好友')
  assert.equal(requests[0].options.timeout, 120_000)
  await state.loadComparison()
  assert.deepEqual(requests.map(row => row.body.offset), [0, 1, 1])
  assert.deepEqual(state.result.value.rows.map(row => row.gid), [200, 201])
  assert.equal(state.result.value.partial, false)
})

test('first-page error ends loading and retry starts at offset zero', async () => {
  const offsets = []
  const state = setup(async (_path, body) => {
    offsets.push(body.offset)
    if (offsets.length === 1) throw new Error('HTTP 524')
    return page(200, null, 1)
  })
  await state.loadComparison()
  assert.equal(state.result.value, null)
  assert.equal(state.running.value, false)
  await state.loadComparison()
  assert.deepEqual(offsets, [0, 0])
  assert.equal(state.result.value.checked, 1)
})

test('account epoch rejects late success and old finally cannot clear a new scan', async () => {
  const old = deferred()
  const newer = deferred()
  const signals = []
  const state = setup((_path, _body, options) => { signals.push(options.signal); return signals.length === 1 ? old.promise : newer.promise })
  const first = state.loadComparison()
  state.changeAccount()
  assert.equal(signals[0].aborted, true)
  const second = state.loadComparison()
  old.resolve(page(200, null, 1))
  await first
  assert.equal(state.result.value, null)
  assert.equal(state.loading.value, true)
  newer.resolve(page(300, null, 1))
  await second
  assert.equal(state.result.value.rows[0].gid, 300)
  assert.equal(state.loading.value, false)
})

test('hidden/unmounted scans abort and late failures do not revive errors or loading', async () => {
  for (const cancel of ['hide', 'unmount']) {
    const request = deferred()
    let signal
    const state = setup((_path, _body, options) => { signal = options.signal; return request.promise })
    const scan = state.loadComparison()
    state[cancel]()
    assert.equal(signal.aborted, true)
    request.reject(new Error('late abort'))
    await scan
    assert.equal(state.loading.value, false)
    assert.equal(state.running.value, false)
    assert.equal(state.error.value, '')
  }
})

test('non advancing page stops with retry available instead of spinning requests', async () => {
  const state = setup(async () => page(200, 0))
  await state.loadComparison()
  assert.equal(state.loading.value, false)
  assert.match(state.error.value, /未前进/)
})


test('waiting quote read shows bounded account wait, prevents duplicate scans and preserves timeout cursor', async () => {
  const pending = deferred()
  let calls = 0
  const state = setup(() => { calls++; return pending.promise })
  const scan = state.loadComparison()
  assert.match(state.statusText.value, /等待账号空闲.*30 秒/)
  await state.loadComparison()
  assert.equal(calls, 1)
  pending.reject(new Error('好友比价等待账号空闲超时（最多 30 秒），本次未读取报价、未提交出售，请稍后继续查询'))
  await scan
  assert.equal(state.running.value, false)
  assert.match(state.error.value, /未提交出售/)
})
