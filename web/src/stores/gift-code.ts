import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useUserStore } from '@/stores/user'
import { commerceAccountOnline, commerceFailure, giftCodeValidation, ownGiftAccounts } from '@/utils/commerce'

export type GiftCodeStatus = 'accepted' | 'failed' | 'unknown' | 'rate_limited' | 'not_attempted'
export interface GiftCodeResult {
  accountId: string
  status: GiftCodeStatus
  message: string
  serverCode?: number
  outcomeUnknown: boolean
  items: { id: string | number, count: string | number, name: string, image?: string }[]
  rewardsConfirmed: boolean
}

const RESULT_STATUSES = new Set(['accepted', 'failed', 'unknown', 'rate_limited', 'not_attempted'])

export const useGiftCodeStore = defineStore('gift-code', () => {
  const account = useAccountStore()
  const user = useUserStore()
  const busy = ref(false)
  const results = ref<GiftCodeResult[]>([])
  const error = ref('')
  const notice = ref('')
  const uncertainKeys = ref<string[]>([])
  let generation = 0

  function reset() {
    generation++
    results.value = []
    error.value = ''
    notice.value = ''
    // Keep the write lock until the old request settles: changing accounts does not unsend it.
  }
  watch(() => account.currentAccountId, reset, { flush: 'sync' })
  watch(() => user.username, () => {
    uncertainKeys.value = []
    reset()
  }, { flush: 'sync' })

  function unknownKey(code: string, accountId: string) {
    return JSON.stringify([user.username, accountId, code.trim()])
  }
  function needsVerification(code: string, ids: string[]) {
    return ids.some(id => uncertainKeys.value.includes(unknownKey(code, id)))
  }

  async function redeem(rawCode: string, selectedIds?: string[]) {
    if (busy.value)
      return
    const id = String(account.currentAccountId || '')
    const code = rawCode.trim() // Preserve case; do not uppercase game codes.
    const ids = [...new Set(selectedIds || [id])]
    error.value = giftCodeValidation(code)
    if (error.value)
      return
    if (!id || ids.length < 1 || ids.length > 20) {
      error.value = '请选择 1 至 20 个账号'
      return
    }
    const allowed = ownGiftAccounts(account.accounts, user.username)
    if (ids.some(target => !allowed.some(item => String(item.id) === target && commerceAccountOnline(item)))) {
      error.value = '只能兑换当前用户可见且已在线的账号，请重新选择'
      return
    }
    const gen = generation
    const username = user.username
    const isCurrent = () => gen === generation && String(account.currentAccountId || '') === id && user.username === username
    const unknownKeys = ids.map(target => unknownKey(code, target))
    const unknownResult = (target: string, message: string): GiftCodeResult => ({
      accountId: target,
      status: 'unknown',
      message,
      outcomeUnknown: true,
      items: [],
      rewardsConfirmed: false,
    })
    busy.value = true
    results.value = []
    notice.value = ''
    let received: GiftCodeResult[] = []
    try {
      const { data } = await api.post('/api/giftcode/redeem', {
        code,
        ...(selectedIds ? { accountIds: ids } : {}),
      }, {
        headers: { 'x-account-id': id },
        timeout: ids.length > 1 ? 310000 : 65000,
        skipErrorToast: true,
      })
      if (data?.ok === true && Array.isArray(data.data?.results)) {
        // A malformed or missing row must never be presented as a confirmed redemption.
        received = ids.map((target) => {
          const result = data.data.results.find((item: GiftCodeResult) => String(item.accountId) === target)
          if (!result || !RESULT_STATUSES.has(result.status))
            return unknownResult(target, '未收到完整回执，请到游戏内核对后再决定是否重试')
          return {
            ...result,
            accountId: target,
            outcomeUnknown: result.outcomeUnknown === true || result.status === 'unknown',
            items: Array.isArray(result.items) ? result.items : [],
            rewardsConfirmed: result.rewardsConfirmed === true,
          }
        })
        if (isCurrent() && data.data.stopped) {
          notice.value = data.data.stopReason === 'rate_limited'
            ? '游戏触发限流，本批后续账号已停止；未执行的账号可稍后手动重新选择。'
            : data.data.stopReason === 'deadline'
              ? '本批已达到处理时限，后续账号未执行。请先核对已发请求的回执，再手动选择未执行的账号。'
              : '本批已停止，后续账号未执行。请先核对结果未知的账号，再决定后续操作。'
        }
      }
      else if (data?.outcomeUnknown === true || !data?.code) {
        received = ids.map(target => unknownResult(target, data?.error || '回执不完整，请到游戏内核对，本页不会自动重发'))
      }
      else if (isCurrent()) {
        error.value = data.error || '游戏口令兑换被拒绝'
      }
    }
    catch (failure) {
      const result = commerceFailure(failure, '游戏口令兑换请求失败')
      if (result.unknown)
        received = ids.map(target => unknownResult(target, `${result.message}；结果未知，请到游戏内核对，本页不会自动重发`))
      else if (isCurrent())
        error.value = result.message
    }
    finally {
      // Remember uncertainty across account switches, but never carry it into another web login.
      if (user.username === username) {
        const keys = new Set(uncertainKeys.value)
        received.forEach((result, index) => {
          if (result.outcomeUnknown)
            keys.add(unknownKeys[index]!)
          else if (result.status !== 'not_attempted')
            keys.delete(unknownKeys[index]!)
        })
        uncertainKeys.value = [...keys]
      }
      if (isCurrent())
        results.value = received
      busy.value = false
    }
  }

  return { busy, results, error, notice, reset, redeem, needsVerification }
})
