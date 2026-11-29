<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { useNapCatLoginStore } from '@/stores/napcat-login'

const emit = defineEmits<{ success: [result: { code: string, uin?: string, nickname?: string, taskId: string, accountId?: string }] }>()
const store = useNapCatLoginStore()
const method = ref<'qr' | 'password'>('qr')
const uin = ref('')
const password = ref('')
const selected = ref('')
const validationError = ref('')
const cancelled = ref(false)
let alive = true
let revision = 0
let captcha: { show: () => void, destroy: () => void } | null = null
let captchaScript: HTMLScriptElement | null = null
let stopCaptchaLoad: (() => void) | null = null
const task = computed(() => store.task)
const message = computed(() => {
  if (cancelled.value) return '已取消登录，可重新扫码或选择其他登录方式'
  if (task.value?.status === 'initializing') return '手机已确认登录，NapCat 核心正在初始化，请耐心等待…'
  if (['error', 'failed', 'expired', 'cancelled'].includes(task.value?.status || '')) return task.value?.error || store.error || 'QQ 登录任务已结束，请重新登录'
  if (store.loading) return '正在处理 QQ 登录，请稍候…'
  if (task.value?.needPhoneConfirm) return '请在手机 QQ 中确认登录'
  switch (task.value?.status) {
    case 'captcha': return '请完成 QQ 安全验证'
    case 'device': return '请使用手机 QQ 扫描新设备验证二维码并确认'
    case 'password_pending': return '密码已提交，正在等待 QQ 登录'
    case 'scanned': return '已扫码，请在手机 QQ 中确认'
    case 'confirmed': return 'QQ 已登录，正在获取授权 Code，请稍候…'
    case 'success': return '正在保存账号…'
    default: return '请使用 QQ 扫描二维码并确认登录'
  }
})
function clearCaptcha() {
  stopCaptchaLoad?.()
  stopCaptchaLoad = null
  captcha?.destroy()
  captcha = null
  captchaScript?.remove()
  captchaScript = null
}
async function cancelLogin() {
  ++revision
  cancelled.value = true
  password.value = ''
  validationError.value = ''
  clearCaptcha()
  interval.pause()
  await store.cancel()
}
async function refreshQr() {
  cancelled.value = false
  interval.resume()
  const current = ++revision
  clearCaptcha()
  password.value = ''
  validationError.value = ''
  await store.start({ refresh: true })
  if (!alive || current !== revision) return
}
async function changeMethod(next: 'qr' | 'password') {
  const current = ++revision
  clearCaptcha()
  password.value = ''
  validationError.value = ''
  method.value = next
  cancelled.value = false
  interval.resume()
  await store.cancel()
  if (alive && current === revision && method.value === 'qr') await refreshQr()
}
async function submitPassword() {
  if (!/^[1-9]\d{4,11}$/.test(uin.value.trim()) || !password.value) {
    validationError.value = '请输入有效 QQ 号和密码'
    return
  }
  ++revision
  clearCaptcha()
  validationError.value = ''
  const secret = password.value
  password.value = ''
  cancelled.value = false
  interval.resume()
  await store.start({ mode: 'password', uin: uin.value.trim(), password: secret })
}
async function quickLogin() {
  const account = store.savedAccounts.find(item => item.accountId === selected.value)
  if (!account) return
  ++revision
  clearCaptcha()
  password.value = ''
  validationError.value = ''
  cancelled.value = false
  interval.resume()
  await store.start({ accountId: account.accountId, uin: account.uin }, true)
}
async function verifyCaptcha() {
  const id = task.value?.taskId
  const proofUrl = task.value?.proofWaterUrl || task.value?.captchaUrl
  if (!id || !proofUrl) return
  const current = ++revision
  clearCaptcha()
  validationError.value = ''
  try {
    const params = new URL(proofUrl)
    type CaptchaConstructor = new (appid: string, callback: (result: { ret: number, ticket?: string, randstr?: string }) => void, options: Record<string, unknown>) => { show: () => void, destroy: () => void }
    const target = window as Window & { TencentCaptcha?: CaptchaConstructor }
    if (!target.TencentCaptcha) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script')
        captchaScript = script
        script.src = 'https://captcha.gtimg.com/TCaptcha.js'
        script.async = true
        const timer = window.setTimeout(() => finish(new Error('验证组件加载超时，请重试')), 15000)
        const finish = (error?: Error) => {
          window.clearTimeout(timer)
          script.onload = null
          script.onerror = null
          stopCaptchaLoad = null
          if (error) reject(error)
          else resolve()
        }
        stopCaptchaLoad = () => finish(new Error('验证已取消'))
        script.onload = () => finish()
        script.onerror = () => finish(new Error('验证组件加载失败，请重试'))
        document.head.appendChild(script)
      })
    }
    if (!alive || current !== revision || store.task?.taskId !== id) return
    const Constructor = target.TencentCaptcha
    if (!Constructor) throw new Error('验证组件不可用，请重试')
    captcha = new Constructor(params.searchParams.get('aid') || '2081081773', (result) => {
      captcha?.destroy()
      captcha = null
      if (!alive || current !== revision || store.task?.taskId !== id) return
      if (result.ret === 0 && result.ticket && result.randstr)
        void store.action('password/captcha', { ticket: result.ticket, randstr: result.randstr, sid: task.value?.sid || params.searchParams.get('sid') || '' })
      else validationError.value = '已取消 QQ 安全验证，可重新验证'
    }, { type: 'popup', showHeader: false, login_appid: params.searchParams.get('login_appid') || undefined, uin: task.value?.uin || uin.value, sid: task.value?.sid || params.searchParams.get('sid') || '', enableAged: true })
    captcha.show()
  }
  catch (e) {
    if (alive && current === revision) validationError.value = (e as Error).message
  }
}
async function loadDeviceQr() {
  await store.action('password/device/qrcode')
}
const interval = useIntervalFn(async () => {
  if (!alive || cancelled.value || store.loading || store.checking
    || ['success', 'error', 'failed', 'expired', 'cancelled'].includes(task.value?.status || '')) return
  const current = revision
  if (task.value?.status === 'captcha') return
  if (task.value?.status === 'device') {
    if (!task.value.deviceQrImage) { await loadDeviceQr(); return }
    const result = await store.action('password/device/poll')
    if (!alive || current !== revision) return
    if (result && (result.deviceStatus === 0 || result.deviceStatus === '0')) await store.action('password/device/login')
    return
  }
  // Check confirmation before rotating an aged QR so confirmed scans are not lost.
  const result = await store.checkLogin()
  if (!alive || current !== revision) return
  if (result) { interval.pause(); emit('success', result); return }
  if (!store.error && task.value?.qrImage && !['confirmed', 'initializing', 'scanned', 'success', 'error', 'failed', 'expired', 'cancelled'].includes(task.value.status)
    && Date.now() - store.qrCreatedAt >= 100000) await refreshQr()
}, 1500, { immediate: false })
onMounted(() => {
  void store.loadSavedAccounts()
  void refreshQr()
  interval.resume()
})
onBeforeUnmount(() => {
  alive = false
  ++revision
  password.value = ''
  clearCaptcha()
  interval.pause()
  void store.cancel()
  store.clearSavedAccounts()
})
</script>

<template>
  <div class="space-y-4" :style="{ color: 'var(--theme-text)' }">
    <div class="flex gap-2">
      <BaseButton variant="secondary" :disabled="method === 'qr'" @click="changeMethod('qr')">QQ 扫码</BaseButton>
      <BaseButton variant="secondary" :disabled="method === 'password'" @click="changeMethod('password')">密码登录</BaseButton>
      <BaseButton variant="secondary" :disabled="cancelled || (!task && !store.loading)" @click="cancelLogin">取消登录</BaseButton>
    </div>
    <div class="space-y-2">
      <label class="block text-sm">已保存的 QQ 账号
        <select v-model="selected" class="mt-1 w-full border rounded px-3 py-2 text-sm" :style="{ background: 'var(--theme-bg)' }" :disabled="store.savedAccountsLoading || store.loading">
          <option value="">{{ store.savedAccountsLoading ? '正在读取…' : '选择当前用户的 QQ 账号' }}</option>
          <option v-for="account in store.savedAccounts" :key="account.accountId" :value="account.accountId">{{ account.name }}（{{ account.uin }}）</option>
        </select>
      </label>
      <BaseButton variant="secondary" size="sm" :disabled="!selected || store.loading" @click="quickLogin">一键登录</BaseButton>
      <p class="text-xs opacity-60">仅显示当前用户已保存的 QQ；凭据失效时请重新扫码或输入密码。</p>
    </div>
    <form v-if="method === 'password'" class="space-y-3" @submit.prevent="submitPassword">
      <BaseInput v-model="uin" label="QQ 号" inputmode="numeric" autocomplete="off" :disabled="store.loading" />
      <BaseInput v-model="password" label="QQ 密码" type="password" autocomplete="new-password" :disabled="store.loading" />
      <BaseButton type="submit" :loading="store.loading">登录 QQ</BaseButton>
      <p class="text-xs opacity-60">密码提交后立即清空，不保存到浏览器。</p>
    </form>
    <div class="flex flex-col items-center gap-3">
      <img v-if="task?.deviceQrImage || task?.qrImage" :src="task.deviceQrImage || task.qrImage" :alt="task.deviceQrImage ? 'QQ 新设备验证二维码' : 'QQ 登录二维码'" class="h-48 w-48 rounded bg-white p-2 object-contain">
      <p role="status" class="text-center text-sm">{{ message }}</p>
      <BaseButton v-if="task?.status === 'captcha'" variant="secondary" :disabled="store.loading" @click="verifyCaptcha">完成安全验证</BaseButton>
      <BaseButton v-if="task?.status === 'device'" variant="secondary" :disabled="store.loading" @click="loadDeviceQr">刷新验证二维码</BaseButton>
      <BaseButton v-if="method === 'qr' && !['captcha', 'device'].includes(task?.status || '')" variant="secondary" :disabled="store.loading" @click="refreshQr">刷新登录二维码</BaseButton>
      <p v-if="validationError || store.error" role="alert" class="text-sm text-red-600">{{ validationError || store.error }}</p>
    </div>
    <p class="text-center text-xs opacity-60">登录成功后自动获取 Code，并退出临时 NapCat QQ 会话。</p>
  </div>
</template>
