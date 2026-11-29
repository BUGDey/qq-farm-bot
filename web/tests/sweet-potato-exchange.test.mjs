import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/sweet-potato-exchange.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const settle = () => new Promise(resolve => setImmediate(resolve))
const input = { goodsId: 7, count: 2, expectedUnitPrice: 10 }
const receipt = { ok: true, changed: true, count: 2, cost: 20, coinBalance: 80, remaining: 3 }
const requestId = 'intent /?1'
const job = (status, extra = {}, id = requestId) => ({ ok: true, job: { requestId: id, status, ...extra } })
const httpError = (status, message = `HTTP ${status}`) => Object.assign(new Error(message), { response: { status, data: { error: message } } })

function fixture({ posts = [job('pending')], gets = [], options = {} } = {}) {
  let now = 0
  let nextId = 0
  const timers = new Map()
  const calls = []
  const mod = { exports: {} }
  const setTimeout = (callback, ms) => { const id = ++nextId; timers.set(id, { callback, at: now + ms }); return id }
  const clearTimeout = id => timers.delete(id)
  new Function('exports', 'Date', 'setTimeout', 'clearTimeout', 'globalThis', js)(
    mod.exports, { now: () => now }, setTimeout, clearTimeout, { crypto: { randomUUID: () => requestId } },
  )
  async function respond(queue) {
    assert.ok(queue.length, 'unexpected extra API request')
    const next = queue.shift()
    if (next instanceof Error) throw next
    return { data: typeof next === 'function' ? await next() : next }
  }
  const http = {
    async post(url, body, config) { calls.push({ method: 'post', url, body, config }); return respond(posts) },
    async get(url, config) { calls.push({ method: 'get', url, config }); return respond(gets) },
  }
  return {
    calls, timers,
    run: overrides => mod.exports.submitSweetPotatoExchange(http, 'account-a', input, {
      requestId, pollIntervalMs: 10, waitTimeoutMs: 100, ...options, ...overrides,
    }),
    async tick(ms = 10) {
      await settle()
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) { timers.delete(id); timer.callback() }
      }
      await settle()
    },
  }
}

function assertSingleSubmission(f) {
  assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
  assert.deepEqual(f.calls[0].body, { ...input, requestId })
  assert.equal(f.calls[0].url, '/api/activity/sweet-potato/exchange-jobs')
  assert.ok(f.calls.every(call => call.config.timeout === 15000 && call.config.skipErrorToast === true))
  assert.ok(f.calls.every(call => call.config.headers['x-account-id'] === 'account-a'))
  assert.ok(f.calls.filter(call => call.method === 'get').every(call => call.url.endsWith(`?requestId=${encodeURIComponent(requestId)}`)))
}

test('pending exchange submits once and polls the same intent until confirmed completed', async () => {
  const f = fixture({ gets: [job('pending'), job('pending'), job('completed', { result: receipt })] })
  const pending = f.run()
  await f.tick(); await f.tick(); await f.tick()
  assert.deepEqual(await pending, receipt)
  assert.deepEqual(f.calls.map(call => call.method), ['post', 'get', 'get', 'get'])
  assertSingleSubmission(f)
  assert.equal(f.timers.size, 0)
})

test('lost acceptance on 500, HTTP 408 or network timeout only reads the same requestId', async (t) => {
  for (const failure of [httpError(500), httpError(408), Object.assign(new Error('timeout'), { code: 'ECONNABORTED' })]) {
    await t.test(failure.message, async () => {
      const f = fixture({ posts: [failure], gets: [job('completed', { result: receipt })] })
      assert.deepEqual(await f.run(), receipt)
      assert.deepEqual(f.calls.map(call => call.method), ['post', 'get'])
      assertSingleSubmission(f)
    })
  }
})

test('403 submission rejection does not query a job or retry the mutation', async () => {
  const f = fixture({ posts: [httpError(403, '无权操作')] })
  await assert.rejects(f.run(), /无权操作/)
  assert.deepEqual(f.calls.map(call => call.method), ['post'])
})

test('409 with another completed order cannot impersonate this new purchase', async () => {
  const conflict = httpError(409, '已有订单待核对')
  conflict.response.data.job = job('completed', { result: receipt }, 'previous-order').job
  const f = fixture({ posts: [conflict] })
  await assert.rejects(f.run(), /暂未确认.*已有订单待核对/)
  assert.deepEqual(f.calls.map(call => call.method), ['post'])
})

test('unknown, false changed and malformed success receipts require verification', async (t) => {
  for (const response of [
    job('unknown', { error: '回执不确定' }),
    job('completed', { result: { ...receipt, changed: false } }),
    job('completed', { result: { ...receipt, changed: 'true' } }),
    job('completed', { result: { ...receipt, ok: false } }),
    job('completed', { result: { ok: true } }),
  ]) {
    await t.test(JSON.stringify(response), async () => {
      const f = fixture({ posts: [response] })
      await assert.rejects(f.run(), /暂未确认.*核对/)
      assert.deepEqual(f.calls.map(call => call.method), ['post'])
    })
  }
})

test('pending read errors are retried as GET while preserving one POST', async () => {
  const f = fixture({ gets: [httpError(500), job('pending'), job('completed', { result: receipt })] })
  const pending = f.run()
  await f.tick(); await f.tick(); await f.tick()
  assert.deepEqual(await pending, receipt)
  assertSingleSubmission(f)
  assert.equal(f.calls.length, 4)
})

test('terminal authorization or missing-job read failures stop polling', async (t) => {
  for (const status of [401, 403, 404]) {
    await t.test(String(status), async () => {
      const f = fixture({ gets: [httpError(status)] })
      const rejected = assert.rejects(f.run(), /暂未确认/)
      await f.tick()
      await rejected
      assert.deepEqual(f.calls.map(call => call.method), ['post', 'get'])
      assert.equal(f.timers.size, 0)
    })
  }
})

test('aborting a pending wait removes its timer and never submits or queries again', async () => {
  const controller = new AbortController()
  const f = fixture({ options: { signal: controller.signal } })
  const rejected = assert.rejects(f.run(), /取消/)
  await settle()
  assert.equal(f.timers.size, 1)
  controller.abort()
  await rejected
  assert.equal(f.timers.size, 0)
  assert.deepEqual(f.calls.map(call => call.method), ['post'])
  assert.equal(f.calls[0].config.signal, controller.signal)
})

test('aborting a failed submission skips even receipt reconciliation', async () => {
  const controller = new AbortController()
  const f = fixture({ posts: [() => { controller.abort(); throw new Error('cancelled') }], options: { signal: controller.signal } })
  await assert.rejects(f.run(), /cancelled/)
  assert.deepEqual(f.calls.map(call => call.method), ['post'])
})

test('poll deadline leaves an uncertain result without repeating POST', async () => {
  const f = fixture({ options: { waitTimeoutMs: 10 }, gets: [job('pending')] })
  const rejected = assert.rejects(f.run(), /后台仍可能继续处理/)
  await f.tick()
  await rejected
  assertSingleSubmission(f)
  assert.deepEqual(f.calls.map(call => call.method), ['post', 'get'])
})

test('lost acceptance plus failed read is uncertain and never re-posts', async () => {
  const f = fixture({ posts: [httpError(500)], gets: [httpError(500)] })
  await assert.rejects(f.run(), /暂未确认/)
  assert.deepEqual(f.calls.map(call => call.method), ['post', 'get'])
})

test('mismatched receipt identity cannot return another request result', async () => {
  const f = fixture({
    posts: [job('completed', { result: receipt }, 'wrong-request')],
    gets: [job('completed', { result: receipt }, 'wrong-request')],
  })
  await assert.rejects(f.run(), /暂未确认/)
  assert.deepEqual(f.calls.map(call => call.method), ['post', 'get'])
})

test('failed job preserves its explicit failure without reporting success', async () => {
  const f = fixture({ posts: [job('failed', { error: '余额不足' })] })
  await assert.rejects(f.run(), /余额不足/)
  assert.deepEqual(f.calls.map(call => call.method), ['post'])
})
