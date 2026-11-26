/* eslint-disable test/no-import-node-test, no-new-func -- Match the existing Node test runner and isolated transpiled-script fixtures. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/views/Renewal.vue', import.meta.url), 'utf8')
const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(`${script}\nexport { tokenVisible, loginToken, tokenDisplay, copyToken }`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture({ token = '', secure = true, clipboard = 'ok', execResult = true } = {}) {
  const storage = { value: token }
  const calls = { success: [], warning: [], error: [], clipboardText: [], exec: 0 }

  const vue = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    onMounted: () => {},
  }
  const toast = {
    success: message => calls.success.push(message),
    warning: message => calls.warning.push(message),
    error: message => calls.error.push(message),
  }
  const navigatorStub = clipboard === 'missing'
    ? {}
    : { clipboard: { writeText: async (value) => {
        calls.clipboardText.push(value)
        if (clipboard === 'reject')
          throw new Error('denied')
      } } }
  const documentStub = {
    createElement: () => ({ style: {}, setAttribute() {}, select() {}, setSelectionRange() {}, remove() {} }),
    body: { appendChild: () => {} },
    execCommand: () => {
      calls.exec++
      return execResult
    },
  }

  const mod = { exports: {} }
  new Function('require', 'exports', 'module', 'window', 'navigator', 'document', js)((id) => {
    if (id === 'vue')
      return vue
    if (id === '@vueuse/core')
      return { useStorage: () => storage }
    if (id === 'vue-router')
      return { useRouter: () => ({ push: () => {} }) }
    if (id === '@/stores/account')
      return { useAccountStore: () => ({ accounts: [] }) }
    if (id === '@/stores/toast')
      return { useToastStore: () => toast }
    if (id === '@/stores/user') {
      return {
        formatExpiresAt: () => '',
        formatRemaining: () => '',
        useUserStore: () => ({
          username: 'tester',
          isAdmin: true,
          isExpired: false,
          accountLimit: 5,
          subscription: null,
          fetchMyRedemptions: async () => ({ redemptions: [] }),
        }),
      }
    }
    throw new Error(`Unexpected import ${id}`)
  }, mod.exports, mod, { isSecureContext: secure }, navigatorStub, documentStub)

  return { exports: mod.exports, calls, storage }
}

const LONG = 'bb337abe0123456789abcdefghijklmnopqrstuvwxyz616e04'

test('默认只显示 Token 占位，点显示后才展开完整凭证', () => {
  const { exports } = fixture({ token: LONG })
  assert.equal(exports.tokenVisible.value, false)
  assert.equal(exports.tokenDisplay.value, 'Token')

  exports.tokenVisible.value = true
  assert.equal(exports.tokenDisplay.value, LONG)
  // 展示用占位，复制时必须拿到完整凭证
  assert.equal(exports.loginToken.value, LONG)

  exports.tokenVisible.value = false
  assert.equal(exports.tokenDisplay.value, 'Token')
})

test('没有登录凭证时显示未登录，点显示也不出现占位以外的内容', () => {
  const { exports } = fixture({ token: '' })
  assert.equal(exports.tokenDisplay.value, '未登录')
  exports.tokenVisible.value = true
  assert.equal(exports.tokenDisplay.value, '未登录')
})

test('没有登录凭证时不触碰剪贴板', async () => {
  const { exports, calls } = fixture({ token: '' })
  await exports.copyToken()
  assert.deepEqual(calls.clipboardText, [])
  assert.equal(calls.exec, 0)
  assert.equal(calls.warning.length, 1)
  assert.equal(calls.success.length, 0)
})

test('安全上下文下优先使用 Clipboard API 复制完整凭证', async () => {
  const { exports, calls } = fixture({ token: LONG })
  await exports.copyToken()
  assert.deepEqual(calls.clipboardText, [LONG])
  assert.equal(calls.exec, 0)
  assert.equal(calls.success.length, 1)
})

test('非安全上下文或局域网地址回退到 execCommand', async () => {
  const insecure = fixture({ token: LONG, secure: false })
  await insecure.exports.copyToken()
  assert.deepEqual(insecure.calls.clipboardText, [])
  assert.equal(insecure.calls.exec, 1)
  assert.equal(insecure.calls.success.length, 1)

  const rejected = fixture({ token: LONG, clipboard: 'reject' })
  await rejected.exports.copyToken()
  assert.equal(rejected.calls.clipboardText.length, 1)
  assert.equal(rejected.calls.exec, 1)
  assert.equal(rejected.calls.success.length, 1)
})

test('两种复制方式都失败时提示手动复制，不谎报成功', async () => {
  const { exports, calls } = fixture({ token: LONG, secure: false, execResult: false })
  await exports.copyToken()
  assert.equal(calls.success.length, 0)
  assert.equal(calls.error.length, 1)
})
