import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useUserStore } from '@/stores/user'
import { commerceAccountOnline, commerceFailure, rareTotalPrice } from '@/utils/commerce'

export interface RareGoods {
  index: number
  itemId: number
  itemName: string
  itemImage: string
  remaining: number
  totalLimit: number
  priceId: number
  priceName: string
  priceImage: string
  price: string
  discount: string
}
export interface RareShop {
  shopId: number
  status: number
  goods: RareGoods[]
  nextRefreshTime: number
}
export interface RarePurchaseExpected {
  itemId: number
  priceId: number
  price: string
}
export interface RarePurchaseReceipt {
  status: 'confirmed'
  outcomeUnknown: false
  item: { id: number, count: number, name: string, image: string }
  cost: { id: number, count: string, name: string, image: string }
  goods: RareGoods
  nextRefreshTime: number
}

export const useRareShopStore = defineStore('rare-shop', () => {
  const account = useAccountStore()
  const user = useUserStore()
  const shop = ref<RareShop | null>(null)
  const loading = ref(false)
  const buying = ref(false)
  const stale = ref(true)
  const error = ref('')
  const outcomeUnknown = ref(false)
  const receipt = ref<RarePurchaseReceipt | null>(null)
  const uncertainKeys = ref<string[]>([])
  let generation = 0
  let readSequence = 0
  let readController: AbortController | null = null

  function reset() {
    generation++
    readSequence++
    readController?.abort()
    readController = null
    shop.value = null
    loading.value = false
    stale.value = true
    error.value = ''
    outcomeUnknown.value = false
    receipt.value = null
    // A write can still be executing for the old account; retain its global click lock.
  }
  watch(() => account.currentAccountId, reset, { flush: 'sync' })
  watch(() => user.username, () => {
    uncertainKeys.value = []
    reset()
  }, { flush: 'sync' })

  function purchaseKey(itemId: number) {
    return JSON.stringify([user.username, String(account.currentAccountId || ''), itemId])
  }
  function needsVerification(itemId: number) {
    return uncertainKeys.value.includes(purchaseKey(itemId))
  }

  async function load() {
    if (buying.value)
      return
    const id = String(account.currentAccountId || '')
    if (!id || !commerceAccountOnline(account.currentAccount)) {
      error.value = '请先选择并登录在线账号，再读取稀有商店'
      stale.value = true
      return
    }
    readController?.abort()
    const controller = new AbortController()
    readController = controller
    const seq = ++readSequence
    const gen = generation
    const isCurrent = () => gen === generation && seq === readSequence && String(account.currentAccountId || '') === id
    loading.value = true
    stale.value = true
    error.value = ''
    try {
      const { data } = await api.get('/api/rare-shop', {
        headers: { 'x-account-id': id },
        signal: controller.signal,
        timeout: 65000,
        skipErrorToast: true,
      })
      if (!isCurrent())
        return
      if (data?.ok === true && data.data?.shopId === 8 && Array.isArray(data.data.goods)) {
        shop.value = data.data
        stale.value = false
      }
      else {
        error.value = data?.error || '未收到完整的稀有商店数据，请手动重新读取'
      }
    }
    catch (failure) {
      if (isCurrent() && !controller.signal.aborted)
        error.value = commerceFailure(failure, '读取稀有商店失败').message
    }
    finally {
      if (isCurrent()) {
        loading.value = false
        readController = null
      }
    }
  }

  async function purchase(index: number, count: number, expected: RarePurchaseExpected) {
    if (buying.value || loading.value)
      return
    const id = String(account.currentAccountId || '')
    if (!id || !commerceAccountOnline(account.currentAccount)) {
      error.value = '账号未在线，请先登录后再购买'
      return
    }
    const goods = shop.value?.goods.find(item => item.index === index)
    if (stale.value || !goods || goods.itemId !== expected.itemId || goods.priceId !== expected.priceId || String(goods.price) !== String(expected.price)) {
      error.value = '货架已变化或尚未读取，请先手动刷新后重新确认'
      return
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > goods.remaining || rareTotalPrice(String(expected.price), count) === '—') {
      error.value = '购买数量或价格无效，请检查剩余库存'
      return
    }
    const gen = generation
    const username = user.username
    const key = purchaseKey(goods.itemId)
    const isCurrent = () => gen === generation && String(account.currentAccountId || '') === id && user.username === username
    const rememberUnknown = () => {
      if (user.username === username && !uncertainKeys.value.includes(key))
        uncertainKeys.value = [...uncertainKeys.value, key]
    }
    buying.value = true
    error.value = ''
    outcomeUnknown.value = false
    receipt.value = null
    try {
      const { data } = await api.post('/api/rare-shop/purchase', {
        index,
        count,
        expected: { ...expected },
      }, { headers: { 'x-account-id': id }, timeout: 100000, skipErrorToast: true })
      const result = data?.data
      const confirmed = data?.ok === true && result?.status === 'confirmed' && result.outcomeUnknown === false
        && result.item?.id === expected.itemId && result.item?.count === count
        && result.cost?.id === expected.priceId && result.cost?.count === rareTotalPrice(String(expected.price), count)
        && result.goods?.index === index && result.goods?.itemId === expected.itemId
        && result.goods?.priceId === expected.priceId && String(result.goods?.price) === String(expected.price)
      // A claimed success with a mismatched receipt cannot establish this purchase's outcome.
      const unknown = data?.ok === true || data?.outcomeUnknown === true || !data?.code
      if (!confirmed && unknown)
        rememberUnknown()
      if (!isCurrent())
        return
      if (confirmed) {
        receipt.value = data.data
        uncertainKeys.value = uncertainKeys.value.filter(item => item !== key)
        if (shop.value) {
          shop.value = {
            ...shop.value,
            goods: shop.value.goods.map(item => item.index === index ? data.data.goods : item),
            nextRefreshTime: data.data.nextRefreshTime,
          }
        }
      }
      else {
        stale.value = true
        outcomeUnknown.value = unknown
        error.value = data?.error || '未收到完整购买回执，请到游戏内核对，本页不会自动重发'
      }
    }
    catch (failure) {
      const result = commerceFailure(failure, '购买请求失败')
      if (result.unknown)
        rememberUnknown()
      if (isCurrent()) {
        stale.value = true
        outcomeUnknown.value = result.unknown
        error.value = result.message
      }
    }
    finally {
      buying.value = false
    }
  }

  return { shop, loading, buying, stale, error, outcomeUnknown, receipt, reset, load, purchase, needsVerification }
})
