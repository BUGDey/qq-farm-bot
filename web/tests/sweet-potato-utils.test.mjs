import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
function loadUtility(name, dependencies = {}) {
  const source = readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const module = { exports: {} }
  const localRequire = name => dependencies[name] ?? require(name)
  new Function('require', 'module', 'exports', outputText)(localRequire, module, module.exports)
  return module.exports
}
const { purchaseMaxCount } = loadUtility('purchase-limit')
const errors = loadUtility('api-error')
const { getMapleMarketErrorMessage } = loadUtility('maple-market-api', { './api-error': errors })

test('sweet potato purchase quantity respects both stock and exact integer affordability', () => {
  assert.equal(purchaseMaxCount(50, { count: 7, balance: 24 }), 3)
  assert.equal(purchaseMaxCount(2, { count: 7, balance: 100 }), 2)
  // A Number conversion would round this balance up to the unit price.
  assert.equal(purchaseMaxCount(10, { count: '9007199254740992', balance: '9007199254740991' }), 0)
  assert.equal(purchaseMaxCount(10, { count: '9007199254740992', balance: '18014398509481984' }), 2)
})

test('sweet potato purchase quantity rejects unavailable balance, invalid prices and sold-out stock', () => {
  assert.equal(purchaseMaxCount(5, { count: 1, balance: null }), 0)
  assert.equal(purchaseMaxCount(5, { count: 0, balance: 10 }), 0)
  assert.equal(purchaseMaxCount(5, { count: -1, balance: 10 }), 0)
  assert.equal(purchaseMaxCount(5, { count: 1, balance: -10 }), 0)
  assert.equal(purchaseMaxCount(0, { count: 1, balance: 10 }), 0)
  assert.equal(purchaseMaxCount(3), 3)
})

function httpError(status, data) {
  return { isAxiosError: true, response: { status, data }, config: { method: 'post', url: '/api/activity/sweet-potato/operate' } }
}

test('sweet potato operation errors preserve backend refusal reasons', () => {
  assert.equal(getMapleMarketErrorMessage(httpError(409, { error: '收购价已变动，请刷新后重试' }), '操作失败'), '收购价已变动，请刷新后重试')
  assert.equal(getMapleMarketErrorMessage(httpError(400, { message: '今日已领取' }), '操作失败'), '今日已领取')
})

test('sweet potato operation errors identify missing routes and hide network internals', () => {
  assert.equal(getMapleMarketErrorMessage(httpError(404, ''), '读取失败'), '接口不存在（404）：POST /api/activity/sweet-potato/operate')
  assert.equal(getMapleMarketErrorMessage({ isAxiosError: true, message: 'Network Error' }, '读取失败'), '读取失败')
  assert.equal(getMapleMarketErrorMessage(new Error('余额不足'), '操作失败'), '余额不足')
})
