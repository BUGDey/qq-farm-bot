import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as vue from 'vue'
import { parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

function loadTs(path, imports = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const mod = { exports: {} }
  new Function('require', 'exports', 'module', js)((id) => {
    assert.ok(id in imports, `Unexpected import: ${id}`)
    return imports[id]
  }, mod.exports, mod)
  return mod.exports
}
const helpers = loadTs('../src/utils/commerce.ts')
const giftRow = (accountId, status = 'accepted', extra = {}) => ({ accountId, status, message: status, outcomeUnknown: status === 'unknown', items: [], rewardsConfirmed: false, ...extra })
const giftResponse = (results, extra = {}) => ({ ok: true, data: { results, stopped: false, ...extra } })
const goods = (overrides = {}) => ({ index: 0, itemId: 700, itemName: '稀有种子', itemImage: '', remaining: 5, totalLimit: 5, priceId: 1004, priceName: '钻石', priceImage: '', price: '9007199254740993', discount: '100', ...overrides })
const shelf = item => ({ ok: true, data: { shopId: 8, status: 1, goods: [item], nextRefreshTime: 1800000000 } })
const expected = item => ({ itemId: item.itemId, priceId: item.priceId, price: item.price })
const httpError = (status, error = '明确拒绝') => Object.assign(new Error(error), { response: { status, data: { ok: false, error, code: 'REJECTED' } } })
function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fixture(name, { gets = [], posts = [] } = {}) {
  const calls = []
  const user = vue.reactive({ username: 'owner' })
  const account = vue.reactive({
    currentAccountId: 'a',
    accounts: ['a', 'b', 'c'].map(id => ({ id, name: id, owner: 'owner', running: true, online: true, connectionState: 'online' })),
    get currentAccount() { return this.accounts.find(item => item.id === this.currentAccountId) },
  })
  async function respond(queue) {
    assert.ok(queue.length, 'unexpected additional HTTP request')
    const response = await queue.shift()
    if (response instanceof Error) throw response
    return { data: response }
  }
  const api = {
    get(url, config) { calls.push({ method: 'get', url, config }); return respond(gets) },
    post(url, body, config) { calls.push({ method: 'post', url, body, config }); return respond(posts) },
  }
  const exports = loadTs(`../src/stores/${name}.ts`, {
    pinia: { defineStore: (_name, setup) => setup }, vue,
    '@/api': { default: api, __esModule: true },
    '@/stores/account': { useAccountStore: () => account },
    '@/stores/user': { useUserStore: () => user },
    '@/utils/commerce': helpers,
  })
  return { calls, account, user, store: exports[name === 'gift-code' ? 'useGiftCodeStore' : 'useRareShopStore']() }
}

test('commerce helper preserves exact integer prices and restricts account ownership/online state', () => {
  assert.equal(helpers.rareTotalPrice('9007199254740993', 3), '27021597764222979')
  for (const price of ['-1', '1.5', 'NaN', '1e3', '']) assert.equal(helpers.rareTotalPrice(price, 1), '—')
  for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal(helpers.rareTotalPrice('1', count), '—')
  assert.equal(helpers.giftCodeValidation('MiXeD中文'), '')
  assert.match(helpers.giftCodeValidation('x'.repeat(65)), /64/)
  assert.match(helpers.giftCodeValidation('a b'), /空白/)
  assert.deepEqual(helpers.ownGiftAccounts([{ id: 'a', owner: 'owner' }, { id: 'b', owner: 'other' }], 'owner').map(a => a.id), ['a'])
  assert.deepEqual(helpers.ownGiftAccounts([{ id: 'a' }], ''), [])
  assert.equal(helpers.commerceAccountOnline({ running: true, connectionState: 'reconnecting' }), false)
  assert.equal(helpers.commerceAccountOnline({ running: true, online: false }), false)
})

test('gift store rejects blank, excessive, foreign and offline targets before any request', async () => {
  const f = fixture('gift-code')
  await f.store.redeem(' ')
  await f.store.redeem('abc', Array.from({ length: 21 }, (_, i) => String(i)))
  await f.store.redeem('abc', ['foreign'])
  f.account.accounts[0].online = false
  await f.store.redeem('abc')
  assert.equal(f.calls.length, 0)
  assert.match(f.store.error.value, /在线/)
})

test('gift store preserves case, binds header, limits request budget and does not invent rewards', async () => {
  const f = fixture('gift-code', { posts: [giftResponse([giftRow('a'), giftRow('b')])] })
  await f.store.redeem(' MiXeD中文 ', ['a', 'b'])
  assert.equal(f.calls[0].url, '/api/giftcode/redeem')
  assert.deepEqual(f.calls[0].body, { code: 'MiXeD中文', accountIds: ['a', 'b'] })
  assert.equal(f.calls[0].config.headers['x-account-id'], 'a')
  assert.equal(f.calls[0].config.timeout, 310000)
  assert.equal(f.store.results.value[0].status, 'accepted')
  assert.equal(f.store.results.value[0].rewardsConfirmed, false)
  assert.deepEqual(f.store.results.value[0].items, [])
  assert.equal(f.calls.length, 1)
})

test('gift double-click and A to B to A never resend or display the old result', async () => {
  const response = deferred()
  const f = fixture('gift-code', { posts: [response.promise] })
  const request = f.store.redeem('AbC')
  await f.store.redeem('AbC')
  f.account.currentAccountId = 'b'
  f.account.currentAccountId = 'a'
  assert.equal(f.store.busy.value, true)
  assert.deepEqual(f.store.results.value, [])
  response.resolve(giftResponse([giftRow('a')]))
  await request
  assert.deepEqual(f.store.results.value, [])
  assert.equal(f.store.busy.value, false)
  assert.equal(f.calls.length, 1)
})

test('gift network timeout makes every target unknown, keeps a verification warning and never retries', async () => {
  const f = fixture('gift-code', { posts: [new Error('timeout')] })
  await f.store.redeem('AbC', ['a', 'b'])
  assert.ok(f.store.results.value.every(result => result.status === 'unknown' && result.outcomeUnknown))
  assert.equal(f.store.needsVerification('AbC', ['a']), true)
  f.account.currentAccountId = 'b'
  f.account.currentAccountId = 'a'
  assert.equal(f.store.needsVerification('AbC', ['a']), true)
  assert.equal(f.calls.length, 1)
})

test('gift definite denial, limit and deadline remain distinct without auto continuation', async () => {
  const denied = fixture('gift-code', { posts: [httpError(403)] })
  await denied.store.redeem('code')
  assert.equal(denied.store.error.value, '明确拒绝')
  assert.deepEqual(denied.store.results.value, [])
  for (const reason of ['rate_limited', 'deadline', 'unknown', 'disconnected']) {
    const f = fixture('gift-code', { posts: [giftResponse([giftRow('a', 'rate_limited'), giftRow('b', 'not_attempted')], { stopped: true, stopReason: reason })] })
    await f.store.redeem('code', ['a', 'b'])
    assert.equal(f.store.results.value[1].status, 'not_attempted')
    assert.ok(f.store.notice.value)
    assert.equal(f.calls.length, 1)
  }
})

test('gift malformed/missing result rows become unknown rather than successful', async () => {
  const f = fixture('gift-code', { posts: [giftResponse([giftRow('a', 'unsupported')])] })
  await f.store.redeem('code', ['a', 'b'])
  assert.ok(f.store.results.value.every(result => result.outcomeUnknown && result.status === 'unknown'))
})

test('rare shop aborts superseded reads and rejects old A to B to A snapshots', async () => {
  const old = deferred()
  const latest = goods({ itemId: 702 })
  const f = fixture('rare-shop', { gets: [old.promise, shelf(latest)] })
  const first = f.store.load()
  f.account.currentAccountId = 'b'
  assert.equal(f.calls[0].config.signal.aborted, true)
  f.account.currentAccountId = 'a'
  await f.store.load()
  old.resolve(shelf(goods()))
  await first
  assert.equal(f.store.shop.value.goods[0].itemId, 702)
  assert.equal(f.store.loading.value, false)
  assert.equal(f.store.stale.value, false)
  assert.ok(f.calls.every(call => call.config.headers['x-account-id'] === 'a'))
  assert.ok(f.calls.every(call => call.config.timeout === 65000))
})

test('rare shop refuses stale prices, currencies, invalid counts and offline writes locally', async () => {
  const item = goods()
  const f = fixture('rare-shop', { gets: [shelf(item)] })
  await f.store.load()
  await f.store.purchase(0, 1, { ...expected(item), price: '1' })
  await f.store.purchase(0, 1, { ...expected(item), priceId: 1001 })
  await f.store.purchase(0, 6, expected(item))
  await f.store.purchase(0, 1.5, expected(item))
  f.account.accounts[0].online = false
  await f.store.purchase(0, 1, expected(item))
  assert.equal(f.calls.filter(call => call.method === 'post').length, 0)
})

test('rare purchase submits expected identity/currency/exact price once and displays confirmed cost', async () => {
  const item = goods()
  const response = deferred()
  const f = fixture('rare-shop', { gets: [shelf(item)], posts: [response.promise] })
  await f.store.load()
  const request = f.store.purchase(0, 2, expected(item))
  await f.store.purchase(0, 2, expected(item))
  const updated = goods({ remaining: 3 })
  response.resolve({ ok: true, data: { status: 'confirmed', outcomeUnknown: false, item: { id: 700, count: 2, name: '稀有种子', image: '' }, cost: { id: 1004, count: '18014398509481986', name: '钻石', image: '' }, goods: updated, nextRefreshTime: 1800000000 } })
  await request
  const post = f.calls.find(call => call.method === 'post')
  assert.equal(post.url, '/api/rare-shop/purchase')
  assert.deepEqual(post.body, { index: 0, count: 2, expected: expected(item) })
  assert.equal(post.config.headers['x-account-id'], 'a')
  assert.equal(post.config.timeout, 100000)
  assert.equal(f.calls.length, 2)
  assert.equal(f.store.receipt.value.cost.count, '18014398509481986')
  assert.equal(f.store.shop.value.goods[0].remaining, 3)
})

test('rare outcome unknown disables stale shelf and survives a manual read without automatic rebuy', async () => {
  const item = goods()
  const f = fixture('rare-shop', { gets: [shelf(item), shelf(item)], posts: [{ ok: false, error: '超时', code: 'RARE_SHOP_OUTCOME_UNKNOWN', outcomeUnknown: true }] })
  await f.store.load()
  await f.store.purchase(0, 1, expected(item))
  assert.equal(f.store.outcomeUnknown.value, true)
  assert.equal(f.store.stale.value, true)
  assert.equal(f.store.needsVerification(700), true)
  await f.store.purchase(0, 1, expected(item))
  assert.equal(f.calls.length, 2)
  await f.store.load()
  assert.equal(f.store.outcomeUnknown.value, true)
  assert.equal(f.store.error.value, '')
  assert.equal(f.store.stale.value, false)
  assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
})

test('gift not-attempted rows preserve uncertainty from an earlier submission', async () => {
  const f = fixture('gift-code', { posts: [
    new Error('timeout'),
    giftResponse([giftRow('a', 'not_attempted')], { stopped: true, stopReason: 'deadline' }),
  ] })
  await f.store.redeem('SameCode')
  assert.equal(f.store.needsVerification('SameCode', ['a']), true)
  await f.store.redeem('SameCode')
  assert.equal(f.store.results.value[0].status, 'not_attempted')
  assert.equal(f.store.needsVerification('SameCode', ['a']), true)
  assert.equal(f.calls.length, 2)
})

test('rare mismatched claimed successes remain unknown and never update the shelf or receipt', async (t) => {
  const item = goods()
  const receipt = () => ({ status: 'confirmed', outcomeUnknown: false,
    item: { id: 700, count: 2, name: '稀有种子', image: '' },
    cost: { id: 1004, count: '18014398509481986', name: '钻石', image: '' },
    goods: goods({ remaining: 3 }), nextRefreshTime: 1800000000,
  })
  const variants = [
    ['wrong item', result => { result.item.id = 701 }],
    ['wrong count', result => { result.item.count = 1 }],
    ['wrong currency', result => { result.cost.id = 1001 }],
    ['wrong total', result => { result.cost.count = '18014398509481985' }],
    ['rounded numeric total', result => { result.cost.count = 18014398509481986 }],
    ['wrong shelf item', result => { result.goods.itemId = 701 }],
    ['wrong shelf currency', result => { result.goods.priceId = 1001 }],
    ['wrong shelf index', result => { result.goods.index = 1 }],
    ['wrong shelf price', result => { result.goods.price = '1' }],
    ['missing receipt item', result => { delete result.item }],
  ]
  for (const [name, mutate] of variants) {
    await t.test(name, async () => {
      const result = receipt()
      mutate(result)
      // Even a supplied code cannot turn a mismatched claimed success into a definite failure.
      const f = fixture('rare-shop', { gets: [shelf(item)], posts: [{ ok: true, code: 'CLAIMED_SUCCESS', data: result }] })
      await f.store.load()
      await f.store.purchase(0, 2, expected(item))
      assert.equal(f.store.receipt.value, null)
      assert.equal(f.store.outcomeUnknown.value, true)
      assert.equal(f.store.stale.value, true)
      assert.equal(f.store.shop.value.goods[0].remaining, 5)
      assert.equal(f.store.needsVerification(700), true)
      assert.equal(f.calls.length, 2)
    })
  }
})

test('rare panel keeps the actual unknown banner visible after a successful manual read', async () => {
  const item = goods()
  const f = fixture('rare-shop', { gets: [shelf(item), shelf(item)], posts: [{ ok: false, error: '超时', code: 'RARE_SHOP_OUTCOME_UNKNOWN', outcomeUnknown: true }] })
  await f.store.load()
  await f.store.purchase(0, 1, expected(item))
  await f.store.load()
  assert.equal(f.store.error.value, '')
  assert.equal(f.store.outcomeUnknown.value, true)
  const source = readFileSync(new URL('../src/components/shop/RareShopPanel.vue', import.meta.url), 'utf8')
  const template = parse(source).descriptor.template.content
  const viewStore = vue.reactive({ error: f.store.error.value, outcomeUnknown: f.store.outcomeUnknown.value, shop: null, receipt: null, loading: false, stale: false })
  const stub = { render: () => null }
  const component = {
    template,
    components: { BaseButton: stub, ConfirmModal: stub },
    setup: () => ({ store: viewStore, account: { currentAccountId: 'a' }, online: true, busy: false, pending: null, refreshTime: '', quantityId: 'test', confirmationMessage: '', refreshingBalance: false, refreshNotice: '', refresh() {}, refreshBalance() {}, confirmPurchase() {} }),
  }
  const html = await renderToString(vue.createSSRApp(component))
  assert.match(html, /购买结果未知/)
  assert.match(html, /重新读取货架也不能证明上次购买失败/)
  viewStore.outcomeUnknown = false
  const confirmedHtml = await renderToString(vue.createSSRApp(component))
  assert.doesNotMatch(confirmedHtml, /购买结果未知/)
})

test('rare definite rejection remains a failure; switched account never receives a late purchase receipt', async () => {
  const item = goods()
  const denied = fixture('rare-shop', { gets: [shelf(item)], posts: [httpError(409, '价格变动')] })
  await denied.store.load()
  await denied.store.purchase(0, 1, expected(item))
  assert.equal(denied.store.error.value, '价格变动')
  assert.equal(denied.store.outcomeUnknown.value, false)
  assert.equal(denied.store.stale.value, true)
  const response = deferred()
  const f = fixture('rare-shop', { gets: [shelf(item)], posts: [response.promise] })
  await f.store.load()
  const request = f.store.purchase(0, 1, expected(item))
  f.account.currentAccountId = 'b'
  f.account.currentAccountId = 'a'
  response.resolve({ ok: false, error: '超时', code: 'RARE_SHOP_OUTCOME_UNKNOWN', outcomeUnknown: true })
  await request
  assert.equal(f.store.shop.value, null)
  assert.equal(f.store.receipt.value, null)
  assert.equal(f.store.error.value, '')
  assert.equal(f.store.needsVerification(700), true)
  assert.equal(f.calls.length, 2)
})
