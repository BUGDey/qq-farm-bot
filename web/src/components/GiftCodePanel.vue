<script setup lang="ts">
import { computed, onUnmounted, ref, useId, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useAccountStore } from '@/stores/account'
import { useGiftCodeStore } from '@/stores/gift-code'
import { useStatusStore } from '@/stores/status'
import { useUserStore } from '@/stores/user'
import { commerceAccountOnline, giftCodeValidation, ownGiftAccounts } from '@/utils/commerce'

const account = useAccountStore()
const user = useUserStore()
const store = useGiftCodeStore()
const statusStore = useStatusStore()
const inputId = useId()
const code = ref('')
const batch = ref(false)
const selectedIds = ref<string[]>([])
const confirmation = ref<{ code: string, accountIds: string[], accountId: string } | null>(null)
const refreshNotice = ref('')
const refreshing = ref(false)
const allowedAccounts = computed(() => ownGiftAccounts(account.accounts, user.username))
const current = computed(() => allowedAccounts.value.find(item => String(item.id) === String(account.currentAccountId)))
const online = computed(() => commerceAccountOnline(current.value))
const targets = computed(() => batch.value ? selectedIds.value : [String(account.currentAccountId || '')])
const invalid = computed(() => giftCodeValidation(code.value))
const canSubmit = computed(() => !store.busy && online.value && !invalid.value && targets.value.length > 0 && targets.value.length <= 20
  && targets.value.every(id => allowedAccounts.value.some(item => String(item.id) === id && commerceAccountOnline(item))))
const resultLabels = { accepted: '游戏已受理', failed: '兑换失败', unknown: '结果未知', rate_limited: '已限流', not_attempted: '未执行' }
const confirmationMessage = computed(() => {
  const pending = confirmation.value
  if (!pending)
    return ''
  const names = pending.accountIds.map(id => allowedAccounts.value.find(item => String(item.id) === id)?.name || id)
  return `向 ${names.join('、')}（共 ${names.length} 个账号）提交游戏兑换口令？口令保留原有大小写。\n${store.needsVerification(pending.code, pending.accountIds) ? '这些账号的上次请求仍有结果未知的记录，请先到游戏内核对，确认要再次提交后再继续。' : '批量逐个执行，遇到限流会停止。网络超时不代表兑换失败，请到游戏内核对；本页不会自动重发。'}`
})

function clearForm() {
  code.value = ''
  selectedIds.value = []
  batch.value = false
  confirmation.value = null
  refreshNotice.value = ''
}
watch(() => account.currentAccountId, clearForm, { flush: 'sync' })
watch(() => user.username, clearForm, { flush: 'sync' })
watch(() => allowedAccounts.value.map(item => `${item.id}:${commerceAccountOnline(item)}`).join(','), () => {
  selectedIds.value = selectedIds.value.filter(id => allowedAccounts.value.some(item => String(item.id) === id && commerceAccountOnline(item)))
  confirmation.value = null
})
watch(online, () => {
  confirmation.value = null
})
onUnmounted(() => {
  confirmation.value = null
})

function requestRedemption() {
  if (!canSubmit.value)
    return
  confirmation.value = { code: code.value.trim(), accountIds: [...targets.value], accountId: String(account.currentAccountId || '') }
}
async function confirmRedemption() {
  const pending = confirmation.value
  confirmation.value = null
  if (!pending || pending.accountId !== String(account.currentAccountId || '') || !online.value)
    return
  refreshNotice.value = ''
  await store.redeem(pending.code, pending.accountIds)
}
function toggleAccount(id: string, checked: boolean) {
  if (store.busy)
    return
  if (checked && selectedIds.value.length < 20)
    selectedIds.value = [...new Set([...selectedIds.value, id])]
  else if (!checked)
    selectedIds.value = selectedIds.value.filter(item => item !== id)
}
async function refreshBalance() {
  if (refreshing.value || !online.value)
    return
  const id = String(account.currentAccountId || '')
  refreshing.value = true
  try {
    await statusStore.fetchStatus(id)
    if (id === String(account.currentAccountId || ''))
      refreshNotice.value = '已请求刷新当前账号资产；奖励请同时到游戏内核对。'
  }
  finally {
    refreshing.value = false
  }
}
</script>

<template>
  <section class="rounded-xl bg-white p-4 shadow-sm space-y-4 dark:bg-gray-800 sm:p-6" aria-labelledby="game-gift-code-title">
    <div>
      <h2 id="game-gift-code-title" class="flex items-center gap-2 text-lg font-semibold">
        <span class="i-carbon-gift text-emerald-500" />游戏口令兑换
      </h2>
      <p class="mt-2 text-sm text-gray-500 leading-6 dark:text-gray-400">
        输入游戏官方提供的兑换口令。这里兑换游戏道具，与网页登录、注册或续费使用的激活码无关。
      </p>
    </div>
    <p v-if="!account.currentAccountId" class="rounded-lg bg-gray-50 p-4 text-sm text-gray-500 dark:bg-gray-900/40">
      请先选择账号。
    </p>
    <p v-else-if="!online" class="rounded-lg bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300" role="status">
      当前账号未在线或不属于当前用户，请先运行并登录自己的账号后兑换。
    </p>
    <form class="space-y-4" @submit.prevent="requestRedemption">
      <div>
        <label :for="inputId" class="mb-2 block text-sm font-medium">游戏兑换口令</label>
        <input :id="inputId" v-model="code" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="64" placeholder="保留原有大小写，最多 64 个字符" class="min-h-11 w-full border border-gray-300 rounded-lg bg-transparent px-3 py-2 text-sm outline-none dark:border-gray-600 focus:border-emerald-500" :disabled="store.busy || !online" :aria-describedby="`${inputId}-hint`">
        <p :id="`${inputId}-hint`" class="mt-1 text-xs text-gray-500">
          {{ code && invalid ? invalid : '仅手动提交；切换账号会清空输入和待确认操作。' }}
        </p>
      </div>
      <label class="min-h-11 flex items-center gap-2 text-sm">
        <input v-model="batch" type="checkbox" :disabled="store.busy || !online" class="h-4 w-4">
        批量兑换（最多 20 个自己的在线账号）
      </label>
      <fieldset v-if="batch" class="border border-gray-200 rounded-lg p-3 dark:border-gray-700" :disabled="store.busy">
        <legend class="px-1 text-sm text-gray-500">
          已选 {{ selectedIds.length }} / 20
        </legend>
        <div class="grid gap-1 lg:grid-cols-3 sm:grid-cols-2">
          <label v-for="item in allowedAccounts" :key="item.id" class="min-h-11 min-w-0 flex items-center gap-2 rounded px-2 text-sm">
            <input type="checkbox" :checked="selectedIds.includes(String(item.id))" :disabled="!commerceAccountOnline(item) || (!selectedIds.includes(String(item.id)) && selectedIds.length >= 20)" class="h-4 w-4 shrink-0" @change="toggleAccount(String(item.id), ($event.target as HTMLInputElement).checked)">
            <span class="truncate">{{ item.name }}</span><span v-if="!commerceAccountOnline(item)" class="shrink-0 text-xs text-gray-400">未在线</span>
          </label>
        </div>
      </fieldset>
      <div class="flex flex-wrap items-center gap-3">
        <BaseButton type="submit" variant="primary" :disabled="!canSubmit" :loading="store.busy">
          确认兑换
        </BaseButton>
        <span class="text-xs text-gray-500">{{ store.busy ? '正在逐个等待游戏回执，请勿重复提交。' : batch ? `本次选择 ${targets.length} 个账号` : `当前账号：${current?.name || '未选择'}` }}</span>
      </div>
    </form>
    <p v-if="store.error" class="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300" role="alert">
      {{ store.error }}
    </p>
    <p v-if="store.notice" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300" role="status">
      {{ store.notice }}
    </p>
    <div v-if="store.results.length" class="border border-gray-200 rounded-lg dark:border-gray-700" aria-live="polite">
      <h3 class="border-b border-gray-200 px-4 py-3 text-sm font-semibold dark:border-gray-700">
        本次兑换回执
      </h3>
      <ul class="divide-y divide-gray-100 dark:divide-gray-700">
        <li v-for="result in store.results" :key="result.accountId" class="px-4 py-3 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span class="font-medium">{{ allowedAccounts.find(item => String(item.id) === result.accountId)?.name || result.accountId }}</span>
            <span :class="result.outcomeUnknown || result.status === 'rate_limited' ? 'text-amber-600 dark:text-amber-400' : result.status === 'accepted' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'">{{ resultLabels[result.status] }}</span>
          </div>
          <p class="break-words text-sm text-gray-500 dark:text-gray-400">
            {{ result.message }}
          </p>
          <p v-if="result.outcomeUnknown" class="text-sm text-amber-700 dark:text-amber-300">
            结果未知，请先到游戏内核对，再决定是否手动重试。
          </p>
          <div v-if="result.rewardsConfirmed && result.items.length" class="flex flex-wrap gap-3 text-sm">
            <span v-for="item in result.items" :key="item.id" class="inline-flex items-center gap-1"><img v-if="item.image" :src="item.image" alt="" class="h-6 w-6 object-contain">{{ item.name }} × {{ item.count }}</span>
          </div>
          <p v-else-if="result.status === 'accepted'" class="text-xs text-gray-500">
            游戏已受理本次兑换；具体奖励及到账情况请到游戏内查看。
          </p>
        </li>
      </ul>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <BaseButton variant="outline" :disabled="store.busy || !online" :loading="refreshing" @click="refreshBalance">
        手动刷新当前账号资产
      </BaseButton>
      <p v-if="refreshNotice" class="text-xs text-gray-500" role="status">
        {{ refreshNotice }}
      </p>
    </div>
    <ConfirmModal :show="!!confirmation" title="确认游戏口令兑换" :message="confirmationMessage" confirm-text="提交兑换" :confirm-disabled="store.busy || !online" @confirm="confirmRedemption" @cancel="confirmation = null" @close="confirmation = null" />
  </section>
</template>
