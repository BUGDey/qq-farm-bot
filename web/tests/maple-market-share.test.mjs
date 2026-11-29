import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/views/activity-center/MapleMarketPage.vue', import.meta.url), 'utf8')
const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(`${script}\nexport { request, state, pending, error, saleIncome, commissionHint, selectExchange, exchangeOffer, goodsAction }`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText
const exchangeSource = readFileSync(new URL('../src/utils/sweet-potato-exchange.ts', import.meta.url), 'utf8')
const exchangeModule = { exports: {} }
new Function('exports', ts.transpileModule(exchangeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText)(exchangeModule.exports)

function activity(patch = {}) {
  return {
    active: true, settlement: false, serverTime: 1795881600000,
    seedClaimed: true, canClaimSeed: false, shared: false, canShare: true,
    seeds: 3, honey: 8, sellableHoney: 7, coins: 100, commission: 0,
    commissionCount: 0, purchaseLogUnread: false, rules: ['活动规则'],
    quote: { basePrice: 100, boost: 0, unitPrice: 100, complete: true, canSell: true, remaining: 6000, tier: 'A' },
    offers: [{ id: 1, name: '奖励', items: [], price: 10, limitType: 1, limitTimes: 5, remaining: 4, exchangeable: true }],
    ...patch,
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture({ get = () => ({ ok: true, activity: activity() }), post = () => ({ ok: true, changed: true }) } = {}) {
  const calls = []
  const notices = []
  const account = { value: 'account-a' }
  const document = { hidden: false, documentElement: { classList: { contains: () => false } } }
  let windowActive = true
  let accountWatcher
  const api = {
    async get(url, config) {
      calls.push({ method: 'get', url, config })
      return { data: await get(config, url) }
    },
    async post(url, body, config) {
      calls.push({ method: 'post', url, body, config })
      return { data: await post(body, config, url) }
    },
  }
  const mod = { exports: {} }
  const vue = {
    ref: value => ({ value }),
    computed: fn => ({ get value() { return fn() } }),
    watch: (_source, callback) => { accountWatcher = callback },
    onMounted() {},
    onUnmounted() {},
  }
  new Function('require', 'exports', 'module', 'defineEmits', 'document', js)(
    (id) => {
      if (id === 'vue') return vue
      if (id === 'pinia') return { storeToRefs: value => value }
      if (id === '@vueuse/core') return { useMutationObserver() {} }
      if (id === '@/api') return { default: api, __esModule: true }
      if (id === '@/stores/account') return { useAccountStore: () => ({ currentAccountId: account }) }
      if (id === '@/stores/toast') return { useToastStore: () => ({
        success: message => notices.push({ type: 'success', message }),
        info: message => notices.push({ type: 'info', message }),
      }) }
      if (id === '@/constants/activity-windows') return {
        SWEET_POTATO_ACTIVITY_WINDOW: { startMs: 1795708800000, endMs: 1796918400000 },
        isWithinActivityWindowMs: () => windowActive,
      }
      if (id === '@/utils/maple-market-api') return { getMapleMarketErrorMessage: (cause, fallback) => cause.message || fallback }
      if (id === '@/utils/sweet-potato-exchange') return exchangeModule.exports
      if (id.endsWith('.css') || id.endsWith('.vue') || id.startsWith('naive-ui/')) return {}
      throw new Error(`Unexpected import: ${id}`)
    }, mod.exports, mod, () => {}, document,
  )
  return {
    ...mod.exports, calls, notices, document,
    setWindowActive(value) { windowActive = value },
    switchAccount(value) { account.value = value; accountWatcher() },
  }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('normalized share flags preserve zero boost quotes and existing market fields', async () => {
  const f = fixture()
  await f.request()
  assert.equal(f.state.value.shared, false)
  assert.equal(f.state.value.canShare, true)
  assert.equal(f.state.value.quote.boost, 0)
  assert.equal(f.state.value.quote.unitPrice, 100)
  assert.equal(f.state.value.quote.remainingQuota, 6000)
  assert.equal(f.state.value.quote.canSell, true)
  assert.equal(f.saleIncome.value, 100)
  assert.equal(f.state.value.seedStock, 3)
  assert.equal(f.state.value.cropStock, 8)
  assert.equal(f.state.value.coinBalance, 100)
  assert.equal(f.state.value.goods[0].remaining, 4)
  assert.doesNotMatch(f.commissionHint.value, /0\s*笔/)
})

test('share confirms success only from ok and changed, then refreshes the whole activity', async () => {
  let shared = false
  const f = fixture({
    get: () => ({ ok: true, activity: activity(shared
      ? { shared: true, canShare: false, coins: 150, quote: { basePrice: 100, boost: 25, unitPrice: 125, complete: true, canSell: true, remaining: 5800 } }
      : {}) }),
    post: (body) => { assert.deepEqual(body, { action: 'share' }); shared = true; return { ok: true, changed: true, message: '分享暴击已触发' } },
  })
  await f.request()
  await f.request('share')
  assert.deepEqual(f.calls.map(call => call.method), ['get', 'post', 'get'])
  assert.equal(f.calls[1].url, '/api/activity/sweet-potato/operate')
  assert.ok(f.calls.every(call => call.config.timeout === 60000 && call.config.skipErrorToast === true))
  assert.ok(f.calls.every(call => call.config.headers['x-account-id'] === 'account-a'))
  assert.ok(f.calls.every(call => call.config.signal === f.calls[0].config.signal))
  assert.deepEqual(f.notices, [{ type: 'success', message: '分享暴击已触发' }])
  assert.equal(f.state.value.shared, true)
  assert.equal(f.state.value.canShare, false)
  assert.equal(f.state.value.quote.unitPrice, 125)
  assert.equal(f.state.value.quote.remainingQuota, 5800)
  assert.equal(f.state.value.coinBalance, 150)
  assert.equal(f.pending.value, null)
  await f.request('share')
  assert.equal(f.calls.length, 3)
})

test('missing or false changed never produces a success toast or fabricates a boost', async (t) => {
  for (const changed of [false, undefined, 'true']) {
    await t.test(`changed=${String(changed)}`, async () => {
      const f = fixture({ post: () => ({ ok: true, changed }) })
      await f.request()
      await f.request('share')
      assert.deepEqual(f.calls.map(call => call.method), ['get', 'post', 'get'])
      assert.equal(f.notices.filter(notice => notice.type === 'success').length, 0)
      assert.equal(f.notices[0].type, 'info')
      assert.equal(f.state.value.shared, false)
      assert.equal(f.state.value.quote.boost, 0)
      assert.equal(f.state.value.quote.unitPrice, 100)
    })
  }
})

test('failed, unconfirmed, and timed out share responses stay visible and disable stale write controls', async (t) => {
  for (const outcome of [
    () => ({ ok: false, changed: true, error: '分享结果待核对' }),
    () => ({ changed: true }),
    () => ({ ok: 'true', changed: true }),
    () => { throw new Error('分享请求超时') },
  ]) {
    await t.test(String(outcome), async () => {
      const f = fixture({ post: outcome })
      await f.request()
      await f.request('share')
      assert.ok(f.error.value)
      assert.equal(f.state.value.canShare, false)
      assert.equal(f.state.value.canClaimSeed, false)
      assert.equal(f.state.value.quote.canSell, false)
      assert.equal(f.state.value.goods[0].exchangeable, false)
      assert.equal(f.state.value.quote.boost, 0)
      assert.deepEqual(f.notices, [])
      assert.deepEqual(f.calls.map(call => call.method), ['get', 'post'])
      await f.request('share')
      assert.equal(f.calls.length, 2)
    })
  }
})

test('share is guarded by normalized flags, phase, account, visibility and activity window', async (t) => {
  for (const patch of [
    { shared: true, canShare: true },
    { canShare: false },
    { canShare: undefined },
    { canShare: 'true' },
    { settlement: true },
    { active: false },
  ]) {
    await t.test(JSON.stringify(patch), async () => {
      const f = fixture({ get: () => ({ ok: true, activity: activity(patch) }) })
      await f.request()
      await f.request('share')
      assert.equal(f.calls.length, 1)
    })
  }
  const f = fixture()
  await f.request()
  f.document.hidden = true
  await f.request('share')
  f.document.hidden = false
  f.setWindowActive(false)
  await f.request('share')
  f.setWindowActive(true)
  f.switchAccount(null)
  await f.request('share')
  assert.equal(f.calls.length, 1)
})

test('busy share blocks duplicate writes and reads without optimistic state changes', async () => {
  const receipt = deferred()
  const f = fixture({ post: () => receipt.promise })
  await f.request()
  const sharing = f.request('share')
  assert.equal(f.pending.value, 'share')
  await f.request('share')
  await f.request()
  await f.request('sell')
  assert.deepEqual(f.calls.map(call => call.method), ['get', 'post'])
  assert.equal(f.state.value.shared, false)
  assert.equal(f.state.value.quote.boost, 0)
  assert.deepEqual(f.notices, [])
  receipt.resolve({ ok: true, changed: true })
  await sharing
  assert.equal(f.calls.length, 3)
  assert.equal(f.pending.value, null)
})

test('switching accounts isolates late share success and failure from new account state', async (t) => {
  for (const fail of [false, true]) {
    await t.test(fail ? 'late failure' : 'late success', async () => {
      const receipt = deferred()
      const nextAccountRead = deferred()
      const f = fixture({
        get: config => config.headers['x-account-id'] === 'account-b' ? nextAccountRead.promise : { ok: true, activity: activity() },
        post: () => receipt.promise,
      })
      await f.request()
      const oldSignal = f.calls[0].config.signal
      const sharing = f.request('share')
      f.switchAccount('account-b')
      assert.equal(oldSignal.aborted, true)
      assert.equal(f.state.value, null)
      assert.equal(f.pending.value, 'read')
      if (fail) receipt.reject(new Error('旧账号分享失败'))
      else receipt.resolve({ ok: true, changed: true, message: '旧账号分享成功' })
      await sharing
      assert.equal(f.state.value, null)
      assert.equal(f.pending.value, 'read')
      assert.equal(f.error.value, '')
      assert.deepEqual(f.notices, [])
      assert.deepEqual(f.calls.map(call => call.config.headers['x-account-id']), ['account-a', 'account-a', 'account-b'])
      nextAccountRead.resolve({ ok: true, activity: activity({ shared: true, canShare: false, coins: 999 }) })
      await settle()
      assert.equal(f.state.value.coinBalance, 999)
      assert.equal(f.state.value.shared, true)
      assert.equal(f.pending.value, null)
      assert.deepEqual(f.notices, [])
    })
  }
})

test('quote exposes a regular themed share button and explicit daily shared state', () => {
  const template = source.slice(source.indexOf('<template>'), source.indexOf('<style scoped>'))
  const shareBlock = template.match(/<div class="maple-quote__share"[\s\S]*?<\/div>/)[0]
  assert.match(shareBlock, /v-if="state\.shared"[\s\S]*今日已分享/)
  assert.match(shareBlock, /<NButton v-else type="primary" size="small"/)
  assert.match(shareBlock, /:loading="pending === 'share'"/)
  assert.match(shareBlock, /:disabled="!state\.canShare \|\| !!pending"/)
  assert.match(shareBlock, /@click="request\('share'\)"/)
  assert.doesNotMatch(source, /\.maple-quote__share[^}]*?(?:opacity:\s*0|visibility:\s*hidden|display:\s*none)|:hover[^}]*maple-quote__share/)
  assert.match(template, /state\.shared \? '分享暴击' : '未分享暴击'/)
  assert.doesNotMatch(template, /state\.quote\.boost > 0 \? '分享暴击'/)
})

function exchangeJob(body, status = 'completed', result = {}) {
  return {
    ok: true,
    job: {
      requestId: body.requestId,
      status,
      result: { ok: true, changed: true, count: 2, cost: 20, coinBalance: 80, remaining: 2, ...result },
    },
  }
}

function offers(remaining = 4) {
  return [
    { id: 1, name: '奖励', items: [], price: 10, limitType: 1, limitTimes: 5, remaining, exchangeable: true },
    { id: 2, name: '其它奖励', items: [], price: 20, limitType: 2, limitTimes: 10, remaining: 6, exchangeable: true },
  ]
}

test('unknown exchange refreshes true balance and limits while keeping available goods exchangeable', async () => {
  let reads = 0
  const f = fixture({
    get: () => ({ ok: true, activity: activity(++reads === 1 ? { offers: offers() } : { coins: 73, offers: offers(2) }) }),
    post: body => exchangeJob(body, 'unknown'),
  })
  await f.request()
  f.selectExchange(f.state.value.goods[0])
  await f.request('exchange', 2)
  assert.deepEqual(f.calls.map(call => call.method), ['get', 'post', 'get'])
  assert.equal(f.calls[1].url, '/api/activity/sweet-potato/exchange-jobs')
  assert.deepEqual({ ...f.calls[1].body, requestId: 'generated' }, { goodsId: 1, count: 2, expectedUnitPrice: 10, requestId: 'generated' })
  assert.equal(f.calls[1].config.timeout, 15000)
  assert.match(f.error.value, /核对余额和剩余限购次数/)
  assert.equal(f.state.value.coinBalance, 73)
  assert.equal(f.state.value.goods[0].remaining, 2)
  assert.ok(f.state.value.goods.every(goods => goods.exchangeable && f.goodsAction(goods).enabled))
  assert.equal(f.state.value.quote.canSell, true)
  assert.equal(f.state.value.canShare, true)
  assert.equal(f.exchangeOffer.value, null)
  assert.equal(f.pending.value, null)
  assert.deepEqual(f.notices, [])
})

test('unknown exchange with failed refresh preserves existing goods and never blanket-disables the shop', async () => {
  let reads = 0
  const f = fixture({
    get: () => { if (++reads > 1) throw new Error('读取失败'); return { ok: true, activity: activity({ offers: offers() }) } },
    post: body => exchangeJob(body, 'unknown'),
  })
  await f.request()
  f.selectExchange(f.state.value.goods[0])
  await f.request('exchange', 2)
  assert.match(f.error.value, /核对.*商品状态刷新也未完成/)
  assert.equal(f.state.value.coinBalance, 100)
  assert.equal(f.state.value.goods[0].remaining, 4)
  assert.ok(f.state.value.goods.every(goods => goods.exchangeable))
  assert.deepEqual(f.notices, [])
  assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
})

test('confirmed exchange applies receipt balance and quota before refresh and retains success if refresh fails', async () => {
  const reload = deferred()
  let reads = 0
  const f = fixture({
    get: () => ++reads === 1 ? { ok: true, activity: activity({ offers: offers() }) } : reload.promise,
    post: body => exchangeJob(body),
  })
  await f.request()
  f.selectExchange(f.state.value.goods[0])
  const exchanging = f.request('exchange', 2)
  await settle()
  assert.equal(f.state.value.coinBalance, 80)
  assert.equal(f.state.value.goods[0].remaining, 2)
  assert.equal(f.state.value.goods[1].remaining, 6)
  assert.equal(f.exchangeOffer.value, null)
  assert.deepEqual(f.notices, [{ type: 'success', message: '已兑换 奖励 ×2，扣除 20 福气币' }])
  reload.reject(new Error('快照读取超时'))
  await exchanging
  assert.match(f.error.value, /兑换已确认成功，但活动数据刷新失败/)
  assert.doesNotMatch(f.error.value, /兑换失败|兑换请求异常/)
  assert.equal(f.state.value.coinBalance, 80)
  assert.equal(f.state.value.goods[0].remaining, 2)
  assert.equal(f.pending.value, null)
  assert.deepEqual(f.calls.map(call => call.method), ['get', 'post', 'get'])
})

test('completed exchange with changed false is uncertain and refreshes without a success notice', async () => {
  let reads = 0
  const f = fixture({
    get: () => ({ ok: true, activity: activity(++reads === 1 ? {} : { coins: 90, offers: offers(3) }) }),
    post: body => exchangeJob(body, 'completed', { changed: false }),
  })
  await f.request()
  f.selectExchange(f.state.value.goods[0])
  await f.request('exchange', 1)
  assert.equal(f.state.value.coinBalance, 90)
  assert.equal(f.state.value.goods[0].remaining, 3)
  assert.equal(f.state.value.goods[0].exchangeable, true)
  assert.match(f.error.value, /核对/)
  assert.deepEqual(f.notices, [])
  assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
})

test('exchange double click and concurrent read cannot submit a second mutation', async () => {
  const acceptance = deferred()
  let reads = 0
  const f = fixture({
    get: () => ({ ok: true, activity: activity(++reads === 1 ? {} : { coins: 80, offers: offers(2) }) }),
    post: () => acceptance.promise,
  })
  await f.request()
  f.selectExchange(f.state.value.goods[0])
  const exchanging = f.request('exchange', 2)
  assert.equal(f.pending.value, 'exchange')
  await f.request('exchange', 2)
  await f.request()
  await f.request('share')
  assert.deepEqual(f.calls.map(call => call.method), ['get', 'post'])
  assert.equal(f.state.value.coinBalance, 100)
  acceptance.resolve(exchangeJob(f.calls[1].body))
  await exchanging
  assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
  assert.equal(f.state.value.coinBalance, 80)
  assert.equal(f.notices.filter(notice => notice.type === 'success').length, 1)
})

test('switching accounts aborts exchange and ignores late success or failure', async (t) => {
  for (const fail of [false, true]) {
    await t.test(fail ? 'late rejection' : 'late success', async () => {
      const acceptance = deferred()
      const nextRead = deferred()
      const f = fixture({
        get: config => config.headers['x-account-id'] === 'account-b' ? nextRead.promise : { ok: true, activity: activity() },
        post: () => acceptance.promise,
      })
      await f.request()
      f.selectExchange(f.state.value.goods[0])
      const exchanging = f.request('exchange', 2)
      const oldSignal = f.calls[1].config.signal
      f.switchAccount('account-b')
      assert.equal(oldSignal.aborted, true)
      assert.equal(f.exchangeOffer.value, null)
      if (fail) acceptance.reject(new Error('旧账号兑换超时'))
      else acceptance.resolve(exchangeJob(f.calls[1].body))
      await exchanging
      assert.equal(f.state.value, null)
      assert.equal(f.pending.value, 'read')
      assert.equal(f.error.value, '')
      assert.deepEqual(f.notices, [])
      assert.deepEqual(f.calls.map(call => call.config.headers['x-account-id']), ['account-a', 'account-a', 'account-b'])
      nextRead.resolve({ ok: true, activity: activity({ coins: 999, offers: offers(5) }) })
      await settle()
      assert.equal(f.state.value.coinBalance, 999)
      assert.equal(f.state.value.goods[0].remaining, 5)
      assert.equal(f.pending.value, null)
      assert.equal(f.calls.filter(call => call.method === 'post').length, 1)
    })
  }
})
