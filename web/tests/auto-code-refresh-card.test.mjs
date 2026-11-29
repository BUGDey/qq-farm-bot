import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const card = readFileSync(new URL('../src/components/settings/AutoCodeRefreshCard.vue', import.meta.url), 'utf8')
const script = card.match(/<script setup lang="ts">([^]*?)<\/script>/)[1]
const js = ts.transpileModule(`${script}\nexport { isNapcat, isLegacyNapcat }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
function fixture(loginType, enabled) {
  const config = { enabled, intervalMinutes: 17 }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'withDefaults', 'defineProps', 'defineModel', 'defineEmits', js)(
    id => id === 'vue' ? { computed: fn => ({ get value() { return fn() } }) } : {},
    module, module.exports, value => value, () => ({ loginType }), () => ({ value: config }), () => () => {},
  )
  return { ...module.exports, config }
}

test('new QQ profiles expose recovery while legacy tasks do not claim profile recovery', () => {
  const current = fixture('napcat_open_auth', false)
  assert.equal(current.isNapcat.value, true)
  assert.equal(current.isLegacyNapcat.value, false)
  const legacy = fixture('qq_napcat', true)
  assert.equal(legacy.isNapcat.value, false)
  assert.equal(legacy.isLegacyNapcat.value, true)
  const wx = fixture('wx', false)
  assert.equal(wx.isNapcat.value, false)
  assert.equal(wx.isLegacyNapcat.value, false)
})

test('displaying QQ settings preserves explicit enabled state and minute interval', () => {
  for (const enabled of [false, true]) {
    const panel = fixture('napcat_open_auth', enabled)
    assert.deepEqual(panel.config, { enabled, intervalMinutes: 17 })
  }
  assert.match(card, /v-model="config.enabled"/)
  assert.match(card, /v-model.number="config.intervalMinutes"/)
  assert.match(card, /掉线重登间隔\(分钟\)/)
  assert.match(card, /QQ 在线时跳过 Code 刷新/)
  assert.match(card, /手动停止账号后保持停止，修改设置不会重新启动账号/)
  assert.match(card, /v-else-if="isLegacyNapcat"/)
  assert.match(card, /v-if="!isNapcat"[^]*?emit\('refresh'\)/)
})

test('settings forwards actual login type and saves only the selected account recovery config', async () => {
  const view = readFileSync(new URL('../src/views/Settings.vue', import.meta.url), 'utf8')
  assert.match(view, /:login-type="currentAccount\?\.loginType"/)
  const source = view.match(/async function saveAutoCodeRefreshSettings\(\)[^]*?\n}/)[0]
  const saveJs = ts.transpileModule(`${source}\nreturn saveAutoCodeRefreshSettings`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const calls = []
  const config = { enabled: false, intervalMinutes: 17 }
  const save = new Function('accountConfigReady', 'autoCodeRefreshSaving', 'settingStore', 'currentAccountId', 'localAutoCodeRefresh', 'showAlert', saveJs)(
    { value: true }, { value: false }, { saveAutoCodeRefresh: async (...args) => { calls.push(args); return { ok: true } } },
    { value: 'selected-qq' }, { value: config }, () => {},
  )
  await save()
  assert.deepEqual(calls, [['selected-qq', { enabled: false, intervalMinutes: 17 }]])
})
