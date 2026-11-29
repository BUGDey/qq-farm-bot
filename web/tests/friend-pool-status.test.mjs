/* eslint-disable test/no-import-node-test, no-new-func -- Run the actual helpers and Vue scripts without mounting or network access. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

function loadScript(path, names = '', dependencies = {}) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
  const script = path.endsWith('.vue') ? source.split('<script setup lang="ts">')[1].split('</script>')[0] : source
  const js = ts.transpileModule(`${script}\n${names ? `export { ${names} }` : ''}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const mod = { exports: {} }
  new Function('require', 'exports', 'module', js)((name) => {
    if (Object.hasOwn(dependencies, name))
      return dependencies[name]
    if (name.startsWith('@/components/'))
      return {}
    throw new Error(`Unexpected import: ${name}`)
  }, mod.exports, mod)
  return mod.exports
}

const status = loadScript('utils/friend-pool-status.ts')
const { getPoolLinkStatus } = status

function component(path, names) {
  const ref = value => ({ value })
  return loadScript(path, names, {
    'vue': {
      ref,
      computed: value => ({ get value() { return typeof value === 'function' ? value() : value.get() } }),
      watch() {},
      onMounted() {},
      onBeforeUnmount() {},
    },
    '@/api': { get() { throw new Error('Offline regression must not call the API') } },
    '@/stores/account': { useAccountStore: () => ({ accounts: [], currentAccountId: '' }) },
    '@/stores/toast': { useToastStore: () => ({}) },
    '@/stores/friend-import': Object.fromEntries([
      ['allowUnknownLevel', false], ['cancelled', false], ['delayMs', 1000], ['poolDailyLimit', {}],
      ['progress', { total: 0, done: 0 }], ['results', []], ['running', false], ['selectedAccountIds', []],
    ].map(([key, value]) => [key, ref(value)])),
    '@/utils/friend-pool-status': status,
  })
}

const row = overrides => ({ shareKey: 'fixture-key', deadCount: 0, level: 20, pendingCount: 0, friendCount: 0, ...overrides })

test('explicit link expiry takes precedence over visit closure without fabricating account failure counts', () => {
  const entry = Object.freeze(row({ linkExpired: true, visitClosed: true }))
  assert.equal(getPoolLinkStatus(entry), 'expired')
  assert.equal(entry.deadCount, 0)
  assert.equal(getPoolLinkStatus({ ...entry, linkExpired: false }), 'visit-closed')
})

test('legacy payloads retain missing-key, dead-account and visit-closed classification', () => {
  assert.equal(getPoolLinkStatus(row({ shareKey: '' })), 'expired')
  assert.equal(getPoolLinkStatus(row({ deadCount: 2 })), 'expired')
  assert.equal(getPoolLinkStatus(row({ status: 'dead' })), 'expired')
  assert.equal(getPoolLinkStatus(row({ visitClosed: true })), 'visit-closed')
  assert.equal(getPoolLinkStatus(row({})), 'valid')
  assert.equal(getPoolLinkStatus(row({ linkExpired: 'true' })), 'valid')
})

test('admin badges, tooltips and all three filters agree on link expiry with zero dead accounts', () => {
  const ui = component('components/admin/AdminFriendPoolPanel.vue', 'entries, filtered, keyword, levelFilter, statusFilter, statusLabel, statusClass, statusTitle')
  const expired = row({ uid: 'expired-fixture', name: '失效示例', linkExpired: true, visitClosed: true })
  const closed = row({ uid: 'closed-fixture', visitClosed: true })
  const valid = row({ uid: 'valid-fixture' })
  const dead = row({ uid: 'dead-fixture', deadCount: 1 })
  const noKey = row({ uid: 'missing-fixture', shareKey: '' })
  ui.entries.value = [expired, closed, valid, dead, noKey]
  assert.equal(ui.statusLabel(expired), '已失效')
  assert.match(ui.statusClass(expired), /bg-red-100/)
  assert.match(ui.statusTitle(expired), /未返回好友申请令牌/)
  for (const [filter, expected] of [['expired', [expired, dead, noKey]], ['visit-closed', [closed]], ['valid', [valid]], ['all', ui.entries.value]]) {
    ui.statusFilter.value = filter
    assert.deepEqual(ui.filtered.value, expected)
  }
  ui.statusFilter.value = 'expired'
  ui.keyword.value = '失效示例'
  assert.deepEqual(ui.filtered.value, [expired])
  ui.levelFilter.value = '30'
  assert.deepEqual(ui.filtered.value, [])
})

test('account overview counts expired links once and excludes them from application targets', () => {
  const ui = component('components/settings/FriendApplyTab.vue', 'entries, summary, applyTargets')
  const expired = row({ status: 'new', linkExpired: true, visitClosed: true })
  const friend = row({ status: 'friend', linkExpired: true })
  const closed = row({ status: 'pending', visitClosed: true })
  const valid = row({ status: 'new' })
  const dead = row({ status: 'dead' })
  const noKey = row({ status: 'new', shareKey: '' })
  ui.entries.value = [expired, friend, closed, valid, dead, noKey]
  assert.deepEqual(ui.summary.value, { total: 6, withKey: 5, valid: 1, expired: 4, visitClosed: 1, withLevel: 6 })
  assert.deepEqual(ui.applyTargets.value, [valid])
  assert.equal(friend.status, 'friend')
  expired.linkExpired = false
  expired.visitClosed = false
  assert.deepEqual(ui.applyTargets.value, [expired, valid])
})
