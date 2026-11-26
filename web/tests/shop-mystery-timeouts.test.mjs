import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/stores/shop.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText

test('mystery store requests outlast worker budgets and never retry mutations', async () => {
  const calls = []
  const mod = { exports: {} }
  const api = {
    get: async (url, config) => { calls.push({ url, config }); return { data: { ok: true, data: null } } },
    post: async (url, body, config) => { calls.push({ url, body, config }); throw new Error('timeout') },
  }
  new Function('require', 'exports', 'module', js)((id) => {
    if (id === 'pinia') return { defineStore: (_name, setup) => setup }
    if (id === 'vue') return { ref: value => ({ value }) }
    if (id === '@/api') return { default: api, __esModule: true }
    if (id === '@/stores/account') return { useAccountStore: () => ({ currentAccountId: '85' }) }
    throw new Error(`Unexpected import: ${id}`)
  }, mod.exports, mod)
  const store = mod.exports.useShopStore()
  await store.fetchMysteryShop('85')
  await assert.rejects(store.buyMysteryShopGoods('85', 1), /timeout/)
  await assert.rejects(store.abandonMysteryShop('85'), /timeout/)
  assert.deepEqual(calls.map(call => call.config.timeout), [35000, 65000, 50000])
  assert.equal(calls.length, 3)
  assert.ok(calls.every(call => call.config.headers['x-account-id'] === '85'))
})
