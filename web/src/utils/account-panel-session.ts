import type { AxiosRequestConfig } from 'axios'
import { computed, ref, shallowRef, watch } from 'vue'
import api from '@/api'

interface PanelEnvelope<T> {
  ok: boolean
  data?: T
  error?: string
  message?: string
  outcomeUnknown?: boolean
  errorType?: string
}

export interface PanelActionResult {
  confirmed?: boolean
  outcomeUnknown?: boolean
  limitReached?: boolean
  message?: string
  code?: string
  refreshRequired?: boolean
  [key: string]: unknown
}

interface PanelContext<T> {
  accountId: () => string
  online: () => boolean
  verifyRead?: (data: T) => boolean
}

function messageFromError(error: unknown, fallback: string) {
  const value = error as { response?: { data?: { error?: string, message?: string } }, message?: string }
  return value.response?.data?.error || value.response?.data?.message || value.message || fallback
}

/** Explicit account headers and generations keep a late reply out of the next account's panel. */
export function createAccountPanelSession<T>(endpoint: string, context: PanelContext<T>) {
  const data = shallowRef<T | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const message = ref('')
  const outcomeUnknown = ref(false)
  const needsRefresh = ref(false)
  const lastAction = shallowRef<PanelActionResult | null>(null)
  const accountId = computed(context.accountId)
  const online = computed(context.online)
  const canWrite = computed(() => !!accountId.value && online.value && !!data.value
    && !loading.value && !saving.value && !outcomeUnknown.value && !needsRefresh.value)
  const unresolvedAccounts = new Set<string>()
  let generation = 0
  let controller: AbortController | null = null
  let writingAccount = ''

  function reset() {
    if (writingAccount)
      unresolvedAccounts.add(writingAccount)
    generation++
    controller?.abort()
    controller = null
    writingAccount = ''
    data.value = null
    loading.value = false
    saving.value = false
    error.value = ''
    message.value = ''
    lastAction.value = null
    outcomeUnknown.value = unresolvedAccounts.has(accountId.value)
    needsRefresh.value = outcomeUnknown.value
  }

  watch([accountId, online], reset, { flush: 'sync' })

  function requestConfig(id: string, signal: AbortSignal): AxiosRequestConfig {
    return { headers: { 'x-account-id': id }, signal, skipErrorToast: true }
  }

  function current(id: string, epoch: number) {
    return accountId.value === id && generation === epoch && online.value
  }

  async function load(params: Record<string, string | number | boolean> = {}) {
    if (!accountId.value || !online.value || loading.value || saving.value)
      return false
    const id = accountId.value
    const epoch = generation
    const request = new AbortController()
    controller = request
    loading.value = true
    error.value = ''
    try {
      const response = await api.get<PanelEnvelope<T>>(endpoint, { ...requestConfig(id, request.signal), timeout: 100000, params })
      if (!current(id, epoch))
        return false
      if (!response.data.ok || !response.data.data) {
        error.value = response.data.error || response.data.message || '查询失败，请稍后手动刷新'
        return false
      }
      data.value = response.data.data
      if (outcomeUnknown.value && context.verifyRead && !context.verifyRead(data.value)) {
        message.value = '本次查询仍不完整或返回了缓存，上次操作结果仍待核对。请稍后手动刷新。'
        return true
      }
      if (outcomeUnknown.value)
        message.value = '数据已刷新，请核对上次操作的实际结果后再继续。'
      outcomeUnknown.value = false
      needsRefresh.value = false
      unresolvedAccounts.delete(id)
      return true
    }
    catch (cause) {
      if (current(id, epoch) && !request.signal.aborted)
        error.value = messageFromError(cause, '查询失败，请稍后手动刷新')
      return false
    }
    finally {
      if (generation === epoch) {
        loading.value = false
        controller = null
      }
    }
  }

  async function write(action: string, body: Record<string, unknown>) {
    if (!canWrite.value)
      return null
    const id = accountId.value
    const epoch = generation
    const request = new AbortController()
    controller = request
    writingAccount = id
    saving.value = true
    error.value = ''
    message.value = ''
    lastAction.value = null
    try {
      const response = await api.post<PanelEnvelope<PanelActionResult>>(`${endpoint}/${action}`, body, { ...requestConfig(id, request.signal), timeout: 130000 })
      if (!current(id, epoch))
        return null
      if (!response.data || typeof response.data !== 'object' || typeof response.data.ok !== 'boolean')
        throw new Error('接口未返回明确结果')
      const result = response.data.data
      const unknown = response.data.outcomeUnknown || result?.outcomeUnknown
        || (response.data.ok && result?.confirmed !== true && !result?.limitReached && !result?.code && result?.status !== 'rejected')
      if (unknown) {
        outcomeUnknown.value = true
        unresolvedAccounts.add(id)
        needsRefresh.value = true
        message.value = result?.message || response.data.error || '操作结果未知，请手动刷新核对；不会自动重新提交。'
        lastAction.value = result || { outcomeUnknown: true }
        return lastAction.value
      }
      if (!response.data.ok || !result) {
        error.value = response.data.error || response.data.message || '操作未完成'
        return null
      }
      lastAction.value = result
      needsRefresh.value = true
      if (result.limitReached)
        message.value = result.message || '已达到放置上限，请手动核对或选中需要清理的物品；不会自动清理或重试。'
      else if (result.confirmed === true)
        message.value = result.message || '操作已确认，请刷新查看最新状态。'
      else
        message.value = result.message || '服务端尚未确认操作结果，请手动刷新核对。'
      return result
    }
    catch (cause) {
      if (!current(id, epoch))
        return null
      const value = cause as { response?: { status?: number, data?: PanelEnvelope<never> } }
      const body = value.response?.data
      // A structured business refusal is known. A transport failure or unstructured response may follow a game-side write.
      if (!body || body.outcomeUnknown || body.errorType?.includes('UNKNOWN') || (value.response?.status || 0) >= 500) {
        outcomeUnknown.value = true
        unresolvedAccounts.add(id)
        needsRefresh.value = true
        message.value = `${messageFromError(cause, '请求未返回明确结果')}。操作结果未知，请手动刷新核对；不会自动重新提交。`
        lastAction.value = { outcomeUnknown: true, message: message.value }
      }
      else {
        error.value = messageFromError(cause, '操作未完成')
      }
      return lastAction.value
    }
    finally {
      if (generation === epoch) {
        saving.value = false
        writingAccount = ''
        controller = null
      }
    }
  }

  return { data, loading, saving, error, message, outcomeUnknown, needsRefresh, lastAction, accountId, online, canWrite, load, write, reset }
}
