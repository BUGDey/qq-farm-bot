import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function loadScript(path, exports, imports, globals = {}) {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8')
  const source = path.endsWith('.vue') ? text.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1] : text
  const js = ts.transpileModule(`${source}\nexport { ${exports} }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const mod = { exports: {} }
  const vue = { ref: value => ({ value }), reactive: value => value, computed: fn => ({ get value() { return fn() } }), useId: () => 'fixture', watch() {}, onBeforeUnmount() {} }
  const require = id => id === 'vue' ? vue : imports[id] || {}
  new Function('require', 'exports', 'module', ...Object.keys(globals), js)(require, mod.exports, mod, ...Object.values(globals))
  return mod.exports
}

const result = { code: 'synthetic-secret', platform: 'qq', friendGids: ['123', '456'], counts: { entries: 2, decodedFrames: 3 }, warnings: ['测试备注'] }
function panel(parser = () => structuredClone(result)) {
  const events = []
  const props = { enabled: true, saving: false, accountId: 'account-1', accountName: 'fixture' }
  const state = loadScript('../src/components/HarLoginPanel.vue', 'selectFile, clear, submit, parsed, error, fileInput', {
    '@/utils/har-login': { parseHarLogin: parser },
  }, { defineProps: () => props, defineEmits: () => (...args) => events.push(args) })
  return { ...state, props, events }
}
function fileEvent(file) {
  const input = { files: [file], value: 'fixture.har' }
  return { target: input }
}

test('HAR selection reads locally, clears file input and emits only whitelisted fields', async () => {
  const state = panel()
  const event = fileEvent({ size: 30, text: async () => 'synthetic HAR' })
  state.fileInput.value = event.target
  await state.selectFile(event)
  assert.equal(event.target.value, '')
  assert.deepEqual(state.parsed.value.friendGids, ['123', '456'])
  state.submit()
  assert.deepEqual(state.events, [['save', { id: 'account-1', name: 'fixture', code: 'synthetic-secret', platform: 'qq', loginType: 'har', knownFriendGids: ['123', '456'] }]])
  assert.equal(JSON.stringify(state.events).includes('synthetic HAR'), false)
  state.clear()
  assert.equal(state.parsed.value, null)
})

test('oversized files are rejected before text is read', async () => {
  const state = panel()
  await state.selectFile(fileEvent({ size: 20 * 1024 * 1024 + 1, text() { throw new Error('must not read') } }))
  assert.match(state.error.value, /20 MiB/)
  assert.equal(state.parsed.value, null)
})

test('cancel invalidates a pending read and disabled state cannot emit credentials', async () => {
  const state = panel()
  let resolve
  const pending = state.selectFile(fileEvent({ size: 1, text: () => new Promise(done => { resolve = done }) }))
  state.clear()
  resolve('{}')
  await pending
  assert.equal(state.parsed.value, null)
  state.parsed.value = result
  state.props.enabled = false
  state.submit()
  assert.deepEqual(state.events, [])
})

test('ambiguous parser results remain unsaveable', async () => {
  const state = panel(() => { throw new Error('HAR 包含多个登录身份，请分别导出') })
  await state.selectFile(fileEvent({ size: 1, text: async () => '{}' }))
  assert.equal(state.parsed.value, null)
  assert.match(state.error.value, /多个登录身份/)
  state.submit()
  assert.deepEqual(state.events, [])
})

function flagsFixture(api) {
  return loadScript('../src/stores/login-feature-flags.ts', 'useLoginFeatureFlagsStore', {
    pinia: { defineStore: (_id, setup) => setup },
    '@/api': { default: api },
  }).useLoginFeatureFlagsStore()
}

function modalFixture(flags, postResponse = async () => ({ data: { ok: true } })) {
  const posts = []
  const events = []
  const props = { show: true, editData: { id: 'account-1' } }
  const state = loadScript('../src/components/AccountModal.vue', 'submitHar, activeTab, errorMessage, harChecking', {
    '@vueuse/core': { useEventListener() {}, useIntervalFn: () => ({ pause() {}, resume() {} }) },
    '@/stores/login-feature-flags': { useLoginFeatureFlagsStore: () => flags },
    '@/stores/wx-login': { useWxLoginStore: () => ({ resetState() {} }) },
    '@/composables/useModalFocus': { useModalFocus() {} },
    '@/api': { default: { post: async (url, payload) => { posts.push({ url, payload }); return postResponse() } } },
    vue: {},
  }, { defineProps: () => props, defineEmits: () => (...args) => events.push(args), document: {}, localStorage: { getItem() {} } })
  state.activeTab.value = 'har'
  return { ...state, posts, props, events }
}

test('HAR save checks feature availability and blocks concurrent writes', async () => {
  let resolve
  const state = modalFixture({ harLogin: true, load: () => new Promise(done => { resolve = done }) })
  const payload = { code: 'synthetic', loginType: 'har', knownFriendGids: [] }
  const first = state.submitHar(payload)
  await state.submitHar(payload)
  resolve(true)
  await first
  assert.equal(state.posts.length, 1)
  assert.equal(state.posts[0].url, '/api/accounts')
})

test('feature revocation and account switch during preflight never save', async () => {
  for (const mode of ['disabled', 'switch']) {
    let resolve
    const state = modalFixture({ harLogin: true, load: () => new Promise(done => { resolve = done }) })
    const pending = state.submitHar({ code: 'synthetic', loginType: 'har', knownFriendGids: [] })
    if (mode === 'switch') state.props.editData.id = 'account-2'
    resolve(mode !== 'disabled')
    await pending
    assert.deepEqual(state.posts, [])
  }
})

test('late HAR POST success and failure cannot close or overwrite a switched modal', async () => {
  for (const outcome of ['success', 'failure']) {
    for (const change of ['account', 'close', 'tab']) {
      let resolvePost
      let rejectPost
      const state = modalFixture({ harLogin: true, load: async () => true }, () => new Promise((resolve, reject) => { resolvePost = resolve; rejectPost = reject }))
      const pending = state.submitHar({ code: 'synthetic', loginType: 'har', knownFriendGids: [] })
      await Promise.resolve()
      assert.equal(state.posts.length, 1)
      if (change === 'account') state.props.editData.id = 'account-2'
      if (change === 'close') state.props.show = false
      if (change === 'tab') state.activeTab.value = 'manual'
      state.errorMessage.value = 'new modal error'
      state.harChecking.value = true
      if (outcome === 'success') resolvePost({ data: { ok: true } })
      else rejectPost(new Error('old request failed'))
      await pending
      assert.deepEqual(state.events, [])
      assert.equal(state.errorMessage.value, 'new modal error')
      assert.equal(state.harChecking.value, true)
    }
  }
})

test('feature flags default hidden and failed reads fail closed', async () => {
  const flags = flagsFixture({ get: async () => { throw new Error('offline') } })
  assert.equal(flags.harLogin.value, false)
  flags.harLogin.value = true
  await flags.load()
  assert.equal(flags.harLogin.value, false)
})

test('disabling flags immediately closes entry and stale reads cannot reopen it', async () => {
  let resolveRead
  let resolveSave
  const flags = flagsFixture({
    get: () => new Promise(resolve => { resolveRead = resolve }),
    post: () => new Promise(resolve => { resolveSave = resolve }),
  })
  flags.harLogin.value = true
  const reading = flags.load()
  const saving = flags.save(false)
  assert.equal(flags.harLogin.value, false)
  resolveRead({ data: { ok: true, data: { harLogin: true } } })
  await reading
  assert.equal(flags.harLogin.value, false)
  resolveSave({ data: { ok: true, data: { harLogin: false } } })
  await saving
  assert.equal(flags.harLogin.value, false)
})
