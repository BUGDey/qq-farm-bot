import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/AccountModal.vue', import.meta.url), 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(`${source}\nexport { completeCaptureAccount, cancelCaptureSession, captureFlow, captureCurrentStep, captureError, activeTab }`, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
function fixture() {
  const events = []
  const requests = []
  const api = { post: async () => ({ data: { ok: true, data: { saved: true, startStatus: 'waiting_proxy' } } }), delete: async url => requests.push(url) }
  const vue = { ref: value => ({ value }), reactive: value => value, computed: fn => ({ get value() { return fn() } }), watch() {}, useId: () => 'fixture' }
  const mod = { exports: {} }
  new Function('require', 'exports', 'module', 'defineProps', 'defineEmits', 'document', 'localStorage', js)(
    id => {
      if (id === 'vue') return vue
      if (id === '@vueuse/core') return { useEventListener() {}, useIntervalFn: () => ({ pause() {}, resume() {} }) }
      if (id === '@/api') return { default: api }
      if (id === '@/stores/wx-login') return { useWxLoginStore: () => ({}) }
      if (id === '@/stores/login-feature-flags') return { useLoginFeatureFlagsStore: () => ({ harLogin: false, load: async () => false }) }
      if (id === '@/composables/useModalFocus') return { useModalFocus() {} }
      return {}
    }, mod.exports, mod, () => ({ show: true, editData: { id: 'fixture' } }), () => (...args) => events.push(args), {}, { setItem() {}, getItem() {} },
  )
  return { ...mod.exports, requests, events }
}

test('capture completion keeps modal open with saved/start progress and close does not cancel successful flow', async () => {
  const state = fixture()
  state.activeTab.value = 'capture'
  state.captureFlow.value = { id: 'fixture', codeCaptured: true }
  await state.completeCaptureAccount()
  assert.equal(state.captureFlow.value.completed, true)
  assert.match(state.captureCurrentStep.value, /账号已保存，正在自动启动/)
  assert.deepEqual(state.events, [])
  await state.cancelCaptureSession()
  assert.deepEqual(state.requests, [])
})

test('explicit cancellation still deletes an unfinished capture', async () => {
  const state = fixture()
  state.captureFlow.value = { id: 'unfinished' }
  await state.cancelCaptureSession()
  assert.deepEqual(state.requests, ['/api/capture/sessions/unfinished'])
})
