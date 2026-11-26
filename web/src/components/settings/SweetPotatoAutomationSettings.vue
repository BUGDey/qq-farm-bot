<script setup lang="ts">
import type { AutomationConfig } from '@/stores/setting'
import type { SweetPotatoAutomationConfig } from '@/constants/sweet-potato-automation'
import { computed } from 'vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY, SWEET_POTATO_GOODS } from '@/constants/sweet-potato-automation'

const automation = defineModel<AutomationConfig>({ required: true })
const config = defineModel<SweetPotatoAutomationConfig>('config', { required: true })
const priority = computed(() => config.value.exchangePriority ?? DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY)
function move(index: number, direction: number) {
  const next = [...priority.value]
  const target = index + direction
  if (target < 0 || target >= next.length)
    return
  const value = next[index]!
  next[index] = next[target]!
  next[target] = value
  config.value.exchangePriority = next
}
function remove(id: number) {
  config.value.exchangePriority = priority.value.filter(value => value !== id)
}
function name(id: number) {
  return SWEET_POTATO_GOODS.find(item => item.id === id)?.name || `商品 #${id}`
}
</script>

<template>
  <section class="border border-orange-100 rounded-lg p-4 space-y-4 dark:border-orange-900/40">
    <h3 class="text-sm font-medium">以薯换福自动配置</h3>
    <BaseSwitch v-model="config.enabled" label="启用以薯换福自动化" />
    <div class="grid gap-3 sm:grid-cols-2">
      <BaseSwitch v-model="automation.sweet_potato_seed_claim" label="每日领取红薯种子" />
      <BaseSwitch v-model="automation.sweet_potato_auto_share" label="每日分享暴击（检查真实分享状态）" />
    </div>
    <p class="text-xs text-gray-500">分享需在游戏内真实完成；这里只检查真实分享后的领取状态，不自动上报或伪造分享。</p>
    <div class="grid items-end gap-3 sm:grid-cols-2">
      <BaseSwitch v-model="automation.sweet_potato_commission_claim" label="自动领取小铺提成" />
      <BaseInput v-model.number="config.commissionIntervalHours" type="number" label="提成领取间隔（小时）" :min="1" :max="168" />
    </div>
    <div class="grid gap-3 sm:grid-cols-2">
      <BaseSwitch v-model="config.compareAt10" label="每日 10:00 比价" />
      <BaseSwitch v-model="config.compareAtNight" label="晚间出售前重新比价" />
    </div>
    <BaseSwitch v-model="automation.sweet_potato_auto_sell" label="晚间卖给价格更高的好友" />
    <div class="grid gap-3 sm:grid-cols-3">
      <BaseInput v-model="config.sellTime" type="time" label="出售时间（北京时间）" />
      <BaseInput v-model.number="config.minFriendPriceDiff" type="number" label="至少比自家高" :min="1" :max="999999" />
      <BaseInput v-model.number="config.keepCount" type="number" label="保留蜜薯数量" :min="0" :step="1" />
    </div>
    <p class="text-xs text-gray-500">10 点比价在 10:00–10:59 执行；出售从设定时间起一小时内尝试，最晚至当日 23:59。每日最多提交一次出售；关闭晚间比价时使用当天比价结果，无更高价好友则不卖。</p>
    <BaseSwitch v-model="automation.sweet_potato_auto_exchange" label="每日售出后自动兑换" />
    <div class="space-y-2">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm font-medium">商品兑换优先级</span>
        <BaseButton size="sm" variant="secondary" @click="config.exchangePriority = null">恢复默认</BaseButton>
      </div>
      <p class="text-xs text-gray-500">从上往下优先兑换；移除的商品不参与兑换，全部移除后不兑换。</p>
      <div v-for="(id, index) in priority" :key="id" class="flex items-center gap-2 border border-gray-200 rounded-lg px-3 py-2 dark:border-gray-700">
        <span class="min-w-0 flex-1 text-sm">{{ index + 1 }}. {{ name(id) }}</span>
        <BaseButton size="sm" variant="secondary" :disabled="index === 0" :aria-label="`上移${name(id)}`" @click="move(index, -1)">上移</BaseButton>
        <BaseButton size="sm" variant="secondary" :disabled="index === priority.length - 1" :aria-label="`下移${name(id)}`" @click="move(index, 1)">下移</BaseButton>
        <BaseButton size="sm" variant="secondary" :aria-label="`移除${name(id)}`" @click="remove(id)">移除</BaseButton>
      </div>
      <p v-if="priority.length === 0" class="text-sm text-gray-500">未选择商品，不会自动兑换。可恢复默认重新添加。</p>
    </div>
    <BaseSwitch v-model="automation.sweet_potato_plant_priority" label="额外选项：空地优先种植红薯种子" />
  </section>
</template>
