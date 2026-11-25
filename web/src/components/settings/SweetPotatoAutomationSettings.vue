<script setup lang="ts">
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

const automation = defineModel<{
  sweet_potato_seed_claim?: boolean
  sweet_potato_commission_claim?: boolean
  sweet_potato_auto_share?: boolean
  sweet_potato_plant_priority?: boolean
  sweet_potato_auto_sell?: boolean
  sweet_potato_auto_exchange?: boolean
}>({ required: true })

</script>

<template>
  <section class="border border-orange-100 rounded-lg p-4 space-y-3 dark:border-orange-900/40">
    <h3 class="text-sm font-medium">
      以薯换福
    </h3>
    <div class="grid gap-3 sm:grid-cols-2">
      <BaseSwitch v-model="automation.sweet_potato_seed_claim" label="自动领取每日红薯种子" />
      <BaseSwitch v-model="automation.sweet_potato_commission_claim" label="自动领取小铺提成" />
      <BaseSwitch v-model="automation.sweet_potato_auto_share" label="自动分享收购价" />
      <BaseSwitch v-model="automation.sweet_potato_plant_priority" label="空地优先种植红薯种子" />
      <BaseSwitch v-model="automation.sweet_potato_auto_sell" label="超高价自动比价出售蜜薯" />
      <BaseSwitch v-model="automation.sweet_potato_auto_exchange" label="按官方商品顺序自动兑换" />
    </div>
  </section>
</template>
