<script setup lang="ts">
import type { RareGoods } from '@/stores/rare-shop'
import { computed, onUnmounted, ref, useId, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useRareShopStore } from '@/stores/rare-shop'
import { useStatusStore } from '@/stores/status'
import { commerceAccountOnline, rareTotalPrice } from '@/utils/commerce'

const account = useAccountStore()
const store = useRareShopStore()
const statusStore = useStatusStore()
const quantityId = useId()
const quantities = ref<Record<number, number>>({})
const pending = ref<{ accountId: string, goods: RareGoods, count: number } | null>(null)
const refreshNotice = ref('')
const refreshingBalance = ref(false)
const online = computed(() => commerceAccountOnline(account.currentAccount))
const busy = computed(() => store.loading || store.buying)
const refreshTime = computed(() => {
  const timestamp = Number(store.shop?.nextRefreshTime)
  if (!Number.isFinite(timestamp) || timestamp <= 0)
    return '游戏尚未提供'
  const date = new Date(timestamp * 1000)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '游戏尚未提供'
})
const confirmationMessage = computed(() => {
  const selected = pending.value
  if (!selected)
    return ''
  const { goods, count } = selected
  return `账号：${account.currentAccount?.name || selected.accountId}\n购买：${goods.itemName} × ${count}\n单价：${goods.price} ${goods.priceName}\n合计：${rareTotalPrice(goods.price, count)} ${goods.priceName}\n${store.needsVerification(goods.itemId) ? '此商品曾有结果未知的购买，请先到游戏内核对，确认仍要购买后再继续。' : '提交前会核对当前货架；商品、币种、单价或库存变化时将停止购买，请重新读取并确认。'}`
})

function clearSelection() {
  quantities.value = {}
  pending.value = null
  refreshNotice.value = ''
}
watch(() => account.currentAccountId, clearSelection, { flush: 'sync' })
watch(online, () => {
  pending.value = null
})
watch(() => store.shop, () => {
  pending.value = null
})
onUnmounted(() => {
  pending.value = null
})

function countFor(goods: RareGoods) {
  return quantities.value[goods.index] ?? 1
}
function validCount(goods: RareGoods) {
  const count = countFor(goods)
  return Number.isSafeInteger(count) && count > 0 && count <= goods.remaining
}
function canBuy(goods: RareGoods) {
  return online.value && !busy.value && !store.stale && validCount(goods) && rareTotalPrice(goods.price, countFor(goods)) !== '—'
}
function requestPurchase(goods: RareGoods) {
  if (!canBuy(goods))
    return
  pending.value = { accountId: String(account.currentAccountId || ''), goods: { ...goods }, count: countFor(goods) }
}
async function confirmPurchase() {
  const selected = pending.value
  pending.value = null
  if (!selected || selected.accountId !== String(account.currentAccountId || '') || !online.value)
    return
  refreshNotice.value = ''
  await store.purchase(selected.goods.index, selected.count, {
    itemId: selected.goods.itemId,
    priceId: selected.goods.priceId,
    price: selected.goods.price,
  })
}
async function refresh() {
  pending.value = null
  await store.load()
}
async function refreshBalance() {
  if (refreshingBalance.value || !online.value)
    return
  const id = String(account.currentAccountId || '')
  refreshingBalance.value = true
  try {
    await statusStore.fetchStatus(id)
    if (id === String(account.currentAccountId || ''))
      refreshNotice.value = '已请求刷新当前账号资产；请到游戏内核对实际余额与库存。'
  }
  finally {
    refreshingBalance.value = false
  }
}
</script>

<template>
  <section class="space-y-4" aria-labelledby="rare-shop-title">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="rare-shop-title" class="flex items-center gap-2 text-base font-semibold">
          <span class="i-carbon-star text-amber-500" />稀有商店
        </h2>
        <p class="mt-1 text-sm text-gray-500 leading-6 dark:text-gray-400">
          读取游戏当前货架后，选择数量并手动确认购买。当前显示价格和库存以游戏实际回执为准。
        </p>
        <p v-if="store.shop" class="mt-1 text-xs text-gray-500">
          游戏下次换货时间：{{ refreshTime }}
        </p>
      </div>
      <BaseButton variant="outline" :disabled="!online || busy" :loading="store.loading" @click="refresh">
        读取当前货架
      </BaseButton>
    </div>
    <p v-if="!account.currentAccountId" class="rounded-lg bg-gray-50 p-6 text-center text-sm text-gray-500 dark:bg-gray-900/40">
      请先选择账号。
    </p>
    <p v-else-if="!online" class="rounded-lg bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      当前账号未在线，请先运行并登录账号后再读取或购买。
    </p>
    <p v-if="store.error || store.outcomeUnknown" class="rounded-lg p-3 text-sm" :class="store.outcomeUnknown ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300' : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300'" role="alert">
      {{ store.error }}<span v-if="store.outcomeUnknown" class="mt-1 block font-medium">购买结果未知。请先核对游戏库存与余额，本页不会自动重发；重新读取货架也不能证明上次购买失败。</span>
    </p>
    <p v-if="store.receipt" class="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300" role="status">
      游戏确认已购买 {{ store.receipt.item.name }} × {{ store.receipt.item.count }}，实际花费 {{ store.receipt.cost.count }} {{ store.receipt.cost.name }}。可手动刷新资产，核对游戏内余额。
    </p>
    <p v-if="store.stale && store.shop" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      当前货架需要重新读取，购买已暂停。
    </p>
    <div v-if="!store.shop && !store.loading && online" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40">
      点击“读取当前货架”查看稀有商品。
    </div>
    <div v-else-if="store.loading && !store.shop" class="p-8 text-center text-sm text-gray-500" role="status">
      正在读取稀有商店……
    </div>
    <div v-if="store.shop && !store.shop.goods.length" class="rounded-lg bg-gray-50 p-8 text-center text-sm text-gray-500 dark:bg-gray-900/40">
      当前没有可展示的稀有商品，可稍后手动读取。
    </div>
    <div v-if="store.shop" class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
      <article v-for="goods in store.shop.goods" :key="`${goods.index}:${goods.itemId}`" class="min-w-0 flex flex-col border border-gray-200 rounded-xl p-4 dark:border-gray-700">
        <div class="grid mb-3 h-20 place-items-center rounded-lg bg-gray-50 dark:bg-gray-900/40">
          <img v-if="goods.itemImage" :src="goods.itemImage" :alt="goods.itemName" class="max-h-16 max-w-16 object-contain"><span v-else class="i-carbon-sprout text-3xl text-gray-400" />
        </div>
        <h3 class="break-words text-sm font-semibold">
          {{ goods.itemName }}
        </h3>
        <p class="mt-2 inline-flex items-center gap-1 break-all text-sm text-amber-700 dark:text-amber-400">
          <img v-if="goods.priceImage" :src="goods.priceImage" alt="" class="h-5 w-5 object-contain">{{ goods.price }} {{ goods.priceName }} / 个
        </p>
        <p class="mt-1 text-xs text-gray-500">
          剩余可购 {{ goods.remaining }}<span v-if="goods.totalLimit > 0"> / 限购 {{ goods.totalLimit }}</span>
        </p>
        <label :for="`${quantityId}-${goods.index}`" class="mt-3 text-xs text-gray-500">购买数量</label>
        <input :id="`${quantityId}-${goods.index}`" v-model.number="quantities[goods.index]" type="number" min="1" :max="goods.remaining" step="1" placeholder="1" class="mt-1 min-h-11 w-full border border-gray-300 rounded-lg bg-transparent px-3 text-sm dark:border-gray-600" :disabled="!online || busy || store.stale || goods.remaining < 1">
        <p class="my-2 break-all text-xs text-gray-500">
          合计 {{ rareTotalPrice(goods.price, countFor(goods)) }} {{ goods.priceName }}
        </p>
        <BaseButton variant="primary" class="mt-auto w-full" :disabled="!canBuy(goods)" :loading="store.buying" @click="requestPurchase(goods)">
          {{ goods.remaining < 1 ? '已售罄' : '确认购买' }}
        </BaseButton>
      </article>
    </div>
    <div v-if="store.receipt || store.outcomeUnknown" class="flex flex-wrap items-center gap-3">
      <BaseButton variant="outline" :disabled="!online || busy" :loading="refreshingBalance" @click="refreshBalance">
        手动刷新当前账号资产
      </BaseButton>
      <p v-if="refreshNotice" class="text-xs text-gray-500" role="status">
        {{ refreshNotice }}
      </p>
    </div>
    <ConfirmModal :show="!!pending" title="确认购买稀有商品" :message="confirmationMessage" confirm-text="提交购买" :confirm-disabled="busy || !online || store.stale" @confirm="confirmPurchase" @cancel="pending = null" @close="pending = null" />
  </section>
</template>
