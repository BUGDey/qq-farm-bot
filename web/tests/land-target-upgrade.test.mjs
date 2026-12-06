/* eslint-disable test/no-import-node-test, no-new-func -- Exercise real Vue/store scripts with isolated API and lifecycle fixtures. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'

const ref = value => ({ value })
function computed(getter) {
  return {
    get value() {
      return getter()
    },
  }
}
function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const modalSource = source('../src/components/LandDetailModal.vue')
const panelSource = source('../src/components/FarmPanel.vue')
const vueScript = value => value.split('<script setup lang="ts">')[1].split('</script>')[0]
const modalJs = transpile(`${vueScript(modalSource)}\nexport { costs, canUpgrade, requestUpgrade, upgradeBlockedReason }`)
const panelJs = transpile(`${vueScript(panelSource)}\nexport { operating, operationError, detailLand, confirmConfig, confirmVisible, executeOperate, openLandDetail, handleLandUpgrade, handleOperate }`)
const storeJs = transpile(source('../src/stores/farm.ts'))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function execute(js, modules, { props = {}, emit = () => {}, window = {} } = {}) {
  const mod = { exports: {} }
  new Function('require', 'exports', 'module', 'defineProps', 'defineEmits', 'window', js)((id) => {
    if (Object.hasOwn(modules, id))
      return modules[id]
    if (id.endsWith('.vue'))
      return { __esModule: true, default: {} }
    throw new Error(`Unexpected fixture import: ${id}`)
  }, mod.exports, mod, () => props, () => emit, window)
  return mod.exports
}
function land(id = 3, patch = {}) {
  return {
    id,
    landInfo: {
      mode: 'upgrade',
      serverAllowed: true,
      unknown: false,
      needLevel: 10,
      prerequisite: null,
      precedingLands: { met: true },
      costs: [{ id: '1001', name: '金币', count: '1000' }],
      ...patch,
    },
  }
}
function modalFixture(patch = {}) {
  const props = { connected: true, operating: false, land: land(), player: { level: 100, gold: '2000', coupon: '20', goldBean: '30' }, ...patch }
  const events = []
  const ui = execute(modalJs, { vue: { computed } }, { props, emit: (...args) => events.push(args) })
  return { props, events, ...ui }
}
function storeFixture({ post = async () => ({ data: { ok: true } }), get = async () => ({ data: { ok: true, data: { lands: [land()], summary: { empty: 1 } } } }) } = {}) {
  const account = { currentAccountId: 'account-a' }
  const requests = []
  const api = {
    post: async (...args) => {
      requests.push(['post', ...args])
      return post(...args)
    },
    get: async (...args) => {
      requests.push(['get', ...args])
      return get(...args)
    },
  }
  const ui = execute(storeJs, {
    'vue': { ref },
    'pinia': { defineStore: (_id, setup) => setup },
    '@/api': { __esModule: true, default: api },
    '@/stores/account': { useAccountStore: () => account },
  }).useFarmStore()
  return { ui, account, requests }
}
function panelFixture(operate = async () => ({ ok: true })) {
  const watchers = []
  const unmounts = []
  const notices = []
  const calls = []
  const account = { currentAccountId: ref('account-a'), currentAccount: ref({ running: false }) }
  const farm = {
    lands: ref([land()]),
    summary: ref({}),
    weather: ref(null),
    loading: ref(false),
    dogSkillGiftPendingCount: ref(0),
    dogSkillGiftLoading: ref(false),
    dogSkillGiftError: ref(''),
    operate: async (...args) => {
      calls.push(args)
      return operate(...args)
    },
    clearFarmData() {},
    fetchLands: async () => {},
    fetchDogSkillGiftStatus: async () => {},
  }
  const status = {
    status: ref({ connection: { connected: true }, status: { level: 100, gold: '2000' } }),
    loading: ref(false),
    realtimeConnected: ref(true),
    currentStatusReady: ref(true),
    clearAccountScopedData() {},
    fetchStatus: async () => {},
  }
  const vue = {
    ref,
    computed,
    nextTick: callback => Promise.resolve().then(callback),
    onMounted() {},
    onUnmounted: callback => unmounts.push(callback),
    watch: (watched, callback, options) => {
      watchers.push({ watched, callback })
      if (options?.immediate)
        callback(watched.value, undefined)
    },
  }
  const ui = execute(panelJs, {
    vue,
    'pinia': { storeToRefs: value => value },
    '@vueuse/core': { useIntervalFn: () => ({ pause() {}, resume() {} }) },
    '@/stores/account': { useAccountStore: () => account },
    '@/stores/farm': { useFarmStore: () => farm },
    '@/stores/status': { useStatusStore: () => status },
    '@/stores/toast': { useToastStore: () => ({ success: text => notices.push(['success', text]), warning: text => notices.push(['warning', text]) }) },
  })
  return {
    ...ui,
    account,
    farm,
    calls,
    notices,
    unmounts,
    switchAccount(value) {
      const previous = account.currentAccountId.value
      account.currentAccountId.value = value
      watchers.find(watcher => watcher.watched === account.currentAccountId).callback(value, previous)
    },
    updateLands(value) {
      farm.lands.value = value
      watchers.find(watcher => watcher.watched === farm.lands).callback(value)
    },
  }
}
function confirmLand(f, target = land()) {
  f.openLandDetail(target)
  f.handleLandUpgrade(target)
  return target
}

test('single-land button requires authoritative permission, complete conditions and all balances', () => {
  const f = modalFixture()
  assert.equal(f.canUpgrade.value, true)
  assert.equal(f.costs.value[0].missing, 0n)
  f.requestUpgrade()
  assert.deepEqual(f.events, [['upgrade', f.props.land]])

  const blocked = [
    { connected: false },
    { operating: true },
    { land: land(0) },
    { land: land('3') },
    { land: land(3, { mode: 'max' }) },
    { land: land(3, { serverAllowed: false }) },
    { land: land(3, { unknown: true }) },
    { land: land(3, { needLevel: null }) },
    { land: land(3, { needLevel: 101 }) },
    { land: land(3, { prerequisite: { met: false } }) },
    { land: land(3, { precedingLands: { met: null } }) },
    { player: { level: 100, gold: '999' } },
    { player: { level: 100 } },
    { land: land(3, { costs: [{ id: '1001', count: 'invalid' }] }) },
    { land: land(3, { costs: [{ id: '6000', count: '1' }] }) },
  ]
  for (const patch of blocked) {
    const denied = modalFixture(patch)
    assert.equal(denied.canUpgrade.value, false, JSON.stringify(patch))
    denied.requestUpgrade()
    assert.deepEqual(denied.events, [])
  }
})

test('unlock uses the same single-target button while exact large amounts stay lossless', () => {
  const unlock = modalFixture({ land: land(4, { mode: 'unlock', prerequisite: { met: true } }) })
  assert.equal(unlock.canUpgrade.value, true)
  unlock.requestUpgrade()
  assert.deepEqual(unlock.events, [['upgrade', unlock.props.land]])
  const exact = modalFixture({
    land: land(3, { costs: [{ id: '1001', count: '9007199254740993' }] }),
    player: { level: 100, gold: '9007199254740992' },
  })
  assert.equal(exact.costs.value[0].missing, 1n)
  assert.equal(exact.canUpgrade.value, false)
})

test('farm store sends landId for single upgrades and preserves the existing batch request shape', async () => {
  const single = storeFixture()
  await single.ui.operate('account-a', 'upgrade', 3)
  assert.deepEqual(single.requests[0].slice(0, 3), ['post', '/api/farm/operate', { opType: 'upgrade', landId: 3 }])
  assert.equal(single.requests[0][3].headers['x-account-id'], 'account-a')
  assert.deepEqual(single.requests.map(request => request[0]), ['post', 'get'])
  const batch = storeFixture()
  await batch.ui.operate('account-a', 'upgrade')
  assert.deepEqual(batch.requests[0][2], { opType: 'upgrade' })
})

test('farm store rejects invalid and non-upgrade targets before an API call', async () => {
  for (const target of [null, '3', 0, -1, true, 1.5, Number.NaN, Infinity, {}, [3], Number.MAX_SAFE_INTEGER + 1]) {
    const f = storeFixture()
    await assert.rejects(f.ui.operate('account-a', 'upgrade', target), /正整数土地ID/)
    assert.deepEqual(f.requests, [])
  }
  const f = storeFixture()
  await assert.rejects(f.ui.operate('account-a', 'harvest', 3), /正整数土地ID/)
  assert.deepEqual(f.requests, [])
})

test('failed or unconfirmed writes never refresh or retry and known success survives a failed refresh', async () => {
  const rejected = storeFixture({ post: async () => ({ data: { ok: false, error: '土地不可升级' } }) })
  await assert.rejects(rejected.ui.operate('account-a', 'upgrade', 3), /土地不可升级/)
  assert.deepEqual(rejected.requests.map(request => request[0]), ['post'])
  const timeout = storeFixture({
    post: async () => {
      throw new Error('request timeout')
    },
  })
  await assert.rejects(timeout.ui.operate('account-a', 'upgrade', 3), /timeout/)
  assert.deepEqual(timeout.requests.map(request => request[0]), ['post'])
  const refresh = storeFixture({
    get: async () => {
      throw new Error('read unavailable')
    },
  })
  refresh.ui.lands.value = [land()]
  const result = await refresh.ui.operate('account-a', 'upgrade', 3)
  assert.equal(result.ok, true)
  assert.match(result.refreshError, /已完成.*勿重复提交/)
  assert.deepEqual(refresh.ui.lands.value, [])
  assert.deepEqual(refresh.requests.map(request => request[0]), ['post', 'get'])
})

test('switching accounts during a mutation suppresses old-account refreshes and stale reads', async () => {
  const pending = deferred()
  const f = storeFixture({ post: () => pending.promise })
  const writing = f.ui.operate('account-a', 'upgrade', 3)
  f.account.currentAccountId = 'account-b'
  f.ui.lands.value = [{ id: 12 }]
  pending.resolve({ data: { ok: true } })
  await writing
  assert.deepEqual(f.requests.map(request => request[0]), ['post'])
  assert.deepEqual(f.ui.lands.value, [{ id: 12 }])
  const read = deferred()
  const g = storeFixture({ get: () => read.promise })
  const reading = g.ui.operate('account-a', 'upgrade', 3)
  await Promise.resolve()
  await Promise.resolve()
  g.account.currentAccountId = 'account-b'
  g.ui.lands.value = [{ id: 14 }]
  read.resolve({ data: { ok: true, data: { lands: [land(3)] } } })
  await reading
  assert.deepEqual(g.ui.lands.value, [{ id: 14 }])
})

test('details confirmation pins the account and one land, while double clicks produce one mutation', async () => {
  const pending = deferred()
  const f = panelFixture(() => pending.promise)
  const target = confirmLand(f, land(7))
  assert.equal(f.confirmVisible.value, true)
  assert.equal(f.confirmConfig.value.accountId, 'account-a')
  assert.equal(f.confirmConfig.value.land.id, 7)
  assert.match(f.confirmConfig.value.message, /仅升级本块土地.*金币 ×1000/)
  const first = f.executeOperate()
  await f.executeOperate()
  f.openLandDetail(land(9))
  assert.equal(f.detailLand.value, target)
  assert.equal(f.operating.value, true)
  assert.deepEqual(f.calls, [['account-a', 'upgrade', 7]])
  pending.resolve({ ok: true })
  await first
  assert.equal(f.operating.value, false)
  assert.equal(f.detailLand.value, null)
  assert.deepEqual(f.notices, [['success', '土地 #7 升级完成']])
})

test('account switches cancel pending confirmations and isolate late successes even after switching back', async () => {
  const cancelled = panelFixture()
  confirmLand(cancelled)
  cancelled.switchAccount('account-b')
  assert.equal(cancelled.confirmVisible.value, false)
  assert.equal(cancelled.detailLand.value, null)
  await cancelled.executeOperate()
  assert.deepEqual(cancelled.calls, [])

  const pending = deferred()
  const f = panelFixture(() => pending.promise)
  confirmLand(f)
  const writing = f.executeOperate()
  f.switchAccount('account-b')
  f.switchAccount('account-a')
  pending.resolve({ ok: true })
  await writing
  assert.deepEqual(f.calls, [['account-a', 'upgrade', 3]])
  assert.deepEqual(f.notices, [])
  assert.equal(f.operationError.value, '')
})

test('late failures cannot contaminate a new account and normal errors remain visible without success notices', async () => {
  const pending = deferred()
  const f = panelFixture(() => pending.promise)
  confirmLand(f)
  const writing = f.executeOperate()
  f.switchAccount('account-b')
  pending.reject(new Error('old account failed'))
  await writing
  assert.equal(f.operationError.value, '')
  assert.deepEqual(f.notices, [])
  const failed = panelFixture(async () => {
    throw new Error('土地当前不可升级')
  })
  confirmLand(failed)
  await failed.executeOperate()
  assert.equal(failed.operationError.value, '土地当前不可升级')
  assert.deepEqual(failed.notices, [])
})

test('existing batch control still omits the target and open details track refreshed land conditions', async () => {
  const f = panelFixture()
  f.handleOperate('upgrade')
  await f.executeOperate()
  assert.deepEqual(f.calls, [['account-a', 'upgrade']])
  const target = land()
  f.openLandDetail(target)
  const latest = land(3, { mode: 'max' })
  f.updateLands([latest])
  assert.equal(f.detailLand.value, latest)
  f.updateLands([])
  assert.equal(f.detailLand.value, null)
})

test('changed Vue templates compile and wire the guarded single-land flow', () => {
  for (const [filename, component] of [
    ['LandDetailModal.vue', modalSource],
    ['FarmPanel.vue', panelSource],
    ['LandCard.vue', source('../src/components/LandCard.vue')],
  ]) {
    const parsed = parse(component, { filename })
    assert.deepEqual(parsed.errors, [])
    compileScript(parsed.descriptor, { id: filename })
    const compiled = compileTemplate({ source: parsed.descriptor.template.content, filename, id: filename, compilerOptions: { expressionPlugins: ['typescript'] } })
    assert.deepEqual(compiled.errors, [], filename)
  }
  assert.match(modalSource, /:disabled="!canUpgrade"/)
  assert.match(modalSource, /@click="requestUpgrade"/)
  assert.match(panelSource, /@upgrade="handleLandUpgrade"/)
})
