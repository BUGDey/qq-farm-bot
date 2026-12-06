import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const card = readFileSync(new URL('../src/components/settings/AutoCodeRefreshCard.vue', import.meta.url), 'utf8')
const view = readFileSync(new URL('../src/views/Settings.vue', import.meta.url), 'utf8')

test('refresh settings retain the WeChat controls and do not offer QQ profile recovery', () => {
  assert.match(card, /微信定时刷新重登/)
  assert.match(card, /v-model="config.enabled"/)
  assert.match(card, /v-model.number="config.intervalMinutes"/)
  assert.match(card, /emit\('refresh'\)/)
  assert.match(card, /微信凭证保活/)
  assert.doesNotMatch(card, /isNapcat|isLegacyNapcat|QQ 自动重登|loginType/)
  assert.match(view, /v-for="account in accounts.filter\(account => account.platform === 'wx'\)"/)
  assert.match(view, /<AutoCodeRefreshCard\s+v-if="currentAccount\?\.platform === 'wx'"/)
})

test('saving refresh settings only writes the selected WeChat account without changing its configured interval', async () => {
  const source = view.match(/async function saveAutoCodeRefreshSettings\(\)[^]*?\n}/)[0]
  const js = ts.transpileModule(`${source}\nreturn saveAutoCodeRefreshSettings`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const calls = []
  const currentAccount = { value: { platform: 'wx' } }
  const saving = { value: false }
  const config = { enabled: false, intervalMinutes: 17 }
  const save = new Function('currentAccount', 'accountConfigReady', 'autoCodeRefreshSaving', 'settingStore', 'currentAccountId', 'localAutoCodeRefresh', 'showAlert', js)(
    currentAccount, { value: true }, saving,
    { saveAutoCodeRefresh: async (...args) => { calls.push(args); return { ok: true } } },
    { value: 'selected-wx' }, { value: config }, () => {},
  )
  await save()
  assert.deepEqual(calls, [['selected-wx', { enabled: false, intervalMinutes: 17 }]])
  assert.equal(saving.value, false)
  currentAccount.value = { platform: 'qq' }
  await save()
  assert.equal(calls.length, 1)
})
