import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'

export interface SavedQqAccount {
  accountId: string
  uin: string
  name: string
  avatar?: string
}
export interface QqLoginTask {
  taskId: string
  status: string
  mode?: string
  accountId?: string
  qrImage?: string
  uin?: string
  needCaptcha?: boolean
  proofWaterUrl?: string
  captchaUrl?: string
  sid?: string
  needNewDevice?: boolean
  jumpUrl?: string
  deviceQrImage?: string
  deviceStatus?: number | string
  needPhoneConfirm?: boolean
  error?: string
  expiresAt?: number
}

// No password, ticket or device token is persisted in the store or browser storage.
export const useNapCatLoginStore = defineStore('napcat-login', () => {
  const task = ref<QqLoginTask | null>(null)
  const loading = ref(false)
  const checking = ref(false)
  const error = ref('')
  const qrCreatedAt = ref(0)
  const savedAccounts = ref<SavedQqAccount[]>([])
  const savedAccountsLoading = ref(false)
  let generation = 0
  let savedGeneration = 0
  const options = { timeout: 30000, skipErrorToast: true }

  function applyTask(data: QqLoginTask, accountId = task.value?.accountId) {
    // Explicit allowlist keeps backend-held verification tokens out of reactive state.
    task.value = {
      taskId: data.taskId || task.value?.taskId || '', status: data.status,
      mode: data.mode || task.value?.mode, accountId,
      uin: data.uin, qrImage: data.qrImage,
      needCaptcha: data.needCaptcha, proofWaterUrl: data.proofWaterUrl, captchaUrl: data.captchaUrl, sid: data.sid,
      needNewDevice: data.needNewDevice, jumpUrl: data.jumpUrl, deviceQrImage: data.deviceQrImage,
      deviceStatus: data.deviceStatus, needPhoneConfirm: data.needPhoneConfirm,
      error: typeof data.error === 'string' ? data.error : undefined,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : task.value?.expiresAt,
    }
    error.value = task.value.status === 'success' ? '' : task.value.error || ''
  }
  function stopPolling(message: string, status = 'error') {
    if (task.value) task.value = { ...task.value, status, error: message }
    error.value = message
  }
  function isTerminal() {
    if (!task.value) return true
    if (['success', 'error', 'failed', 'expired', 'cancelled'].includes(task.value.status)) return true
    if (task.value.expiresAt !== undefined && task.value.expiresAt <= Date.now()) {
      stopPolling('QQ 登录任务已过期，请重新登录', 'expired')
      return true
    }
    return false
  }
  function failPolling(e: unknown) {
    const status = (e as { response?: { status?: number } })?.response?.status
    fail(e, 'QQ 登录状态暂时获取失败，正在重试…')
    if (status === 401 || status === 403 || status === 404)
      stopPolling(error.value)
  }
  function fail(e: unknown, fallback: string) {
    // Never log Axios errors: their config may contain the submitted password.
    const response = (e as { response?: { data?: { error?: string } } })?.response
    error.value = response?.data?.error || fallback
  }
  async function release(id: string) {
    if (!id) return
    try { await api.post(`/api/napcat-login/tasks/${encodeURIComponent(id)}/cancel`, undefined, options) }
    catch { /* The backend also expires abandoned tasks. */ }
  }
  async function cancel() {
    ++generation
    const id = task.value?.taskId || ''
    task.value = null
    loading.value = false
    checking.value = false
    error.value = ''
    qrCreatedAt.value = 0
    await release(id)
  }
  async function start(payload: { refresh?: boolean, mode?: 'password', uin?: string, password?: string } | { accountId: string, uin: string }, quick = false) {
    const previous = task.value?.taskId || ''
    const current = ++generation
    task.value = null
    loading.value = true
    checking.value = false
    error.value = ''
    qrCreatedAt.value = 0
    try {
      await release(previous)
      if (current !== generation) return false
      const { data } = await api.post(quick ? '/api/napcat-login/tasks/quick-login' : '/api/napcat-login/tasks', payload, { ...options, timeout: 75000 })
      if (current !== generation) {
        if (data?.data?.taskId) await release(data.data.taskId)
        return false
      }
      if (!data?.ok || !data.data?.taskId) throw new Error('missing task')
      applyTask(data.data, quick && 'accountId' in payload ? payload.accountId : undefined)
      qrCreatedAt.value = Date.now()
      return true
    }
    catch (e) { if (current === generation) fail(e, 'QQ 登录任务创建失败，请重试'); return false }
    finally { if (current === generation) loading.value = false }
  }
  async function action(path: string, payload: Record<string, string> = {}) {
    const id = task.value?.taskId
    if (!id || loading.value || isTerminal()) return null
    const current = generation
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.post(`/api/napcat-login/tasks/${encodeURIComponent(id)}/${path}`, payload, options)
      if (current !== generation || task.value?.taskId !== id) return null
      if (!data?.ok) throw new Error('task action failed')
      applyTask(data.data)
      return task.value
    }
    catch (e) {
      if (current === generation) {
        fail(e, 'QQ 验证失败，请重试')
        const status = (e as { response?: { status?: number } })?.response?.status
        if (status === 401 || status === 403 || status === 404) stopPolling(error.value)
      }
      return null
    }
    finally { if (current === generation) loading.value = false }
  }
  async function checkLogin() {
    const id = task.value?.taskId
    if (!id || loading.value || checking.value || isTerminal()) return null
    const current = generation
    checking.value = true
    try {
      const { data } = await api.post(`/api/napcat-login/tasks/${encodeURIComponent(id)}/status`, undefined, options)
      if (current !== generation || task.value?.taskId !== id) return null
      if (!data?.ok) throw new Error('status failed')
      applyTask(data.data)
      if (isTerminal() || data.data.status !== 'confirmed') return null
      loading.value = true
      const result = await api.post(`/api/napcat-login/tasks/${encodeURIComponent(id)}/code`, undefined, { ...options, timeout: 120000 })
      if (current !== generation || task.value?.taskId !== id) return null
      if (!result.data?.ok || !result.data.data?.code) throw new Error('code failed')
      task.value = { ...task.value, status: 'success', error: '' }
      error.value = ''
      return { ...result.data.data, taskId: id, accountId: task.value.accountId } as { code: string, uin?: string, nickname?: string, taskId: string, accountId?: string }
    }
    catch (e) { if (current === generation) failPolling(e); return null }
    finally {
      if (current === generation) { checking.value = false; loading.value = false }
    }
  }
  async function loadSavedAccounts() {
    const current = ++savedGeneration
    savedAccountsLoading.value = true
    savedAccounts.value = []
    try {
      const { data } = await api.get('/api/napcat-login/saved-accounts', options)
      if (current === savedGeneration && data?.ok)
        savedAccounts.value = Array.isArray(data.data?.accounts) ? data.data.accounts : []
    }
    catch { /* An unavailable quick-login list must not block QR login. */ }
    finally { if (current === savedGeneration) savedAccountsLoading.value = false }
  }
  function clearSavedAccounts() {
    ++savedGeneration
    savedAccounts.value = []
    savedAccountsLoading.value = false
  }
  return { task, loading, checking, error, qrCreatedAt, savedAccounts, savedAccountsLoading, start, action, checkLogin, cancel, loadSavedAccounts, clearSavedAccounts }
})
