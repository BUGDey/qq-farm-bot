<script setup lang="ts">
import type { FarmInteractionItem } from '@/stores/farm-interaction-items'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import { useFarmInteractionItemsStore } from '@/stores/farm-interaction-items'

const props = withDefaults(defineProps<{ initialItemId?: string }>(), { initialItemId: '' })
const store = useFarmInteractionItemsStore()
const { data, loading, saving, error, message, outcomeUnknown, needsRefresh, lastAction, accountId, online, canWrite, targetGid } = storeToRefs(store)
const targetMode = ref<'self' | 'friend'>('self')
const friendGid = ref('')
const selectedLands = ref<Record<string, string>>({})
const selectedClearIds = ref<string[]>([])
const pending = ref<{ accountId: string, hostGid: string, action: 'place' | 'clear', itemId?: string, landId?: string, itemIds?: string[], title: string, message: string } | null>(null)
const activeTypes = computed(() => [...new Map((data.value?.active || []).map(item => [String(item.itemId), item])).values()]
  .map(item => ({ ...item, cleanable: data.value?.active.some(event => String(event.itemId) === String(item.itemId) && event.cleanable) === true })))
const resultRewards = computed(() => Array.isArray(lastAction.value?.rewards) ? lastAction.value.rewards as { id?: string | number, itemId?: string | number, name?: string, count?: string | number }[] : [])
const choosingTargetDisabled = computed(() => loading.value || saving.value || outcomeUnknown.value || needsRefresh.value)

watch([accountId, online], () => {
  pending.value = null
  selectedLands.value = {}
  selectedClearIds.value = []
  targetMode.value = targetGid.value ? 'friend' : 'self'
  friendGid.value = targetGid.value
  if (online.value && !outcomeUnknown.value && !needsRefresh.value)
    store.loadTarget()
}, { immediate: true })

watch(data, () => {
  selectedLands.value = {}
  selectedClearIds.value = []
})

function loadTarget() {
  pending.value = null
  if (targetMode.value === 'friend' && !/^[1-9]\d*$/.test(friendGid.value.trim())) {
    store.error = '请输入有效的好友 GID。'
    return
  }
  return store.loadTarget(targetMode.value === 'friend' ? friendGid.value.trim() : '')
}

function refresh() {
  pending.value = null
  return store.loadTarget()
}

function eligibleLands(item: FarmInteractionItem) {
  return (data.value?.lands || []).filter(land => land.eligibleItemIds.map(String).includes(String(item.itemId)))
}

function usable(item: FarmInteractionItem) {
  return item.usable && Number(item.count) > 0 && String(item.itemId) !== '6001'
    && (data.value?.isSelf ? item.selfUsable : item.friendUsable)
}

function formatTime(value: string | number) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0)
    return '未提供'
  const date = new Date(number < 1e12 ? number * 1000 : number)
  return Number.isNaN(date.getTime()) ? '未提供' : date.toLocaleString()
}

function askPlace(item: FarmInteractionItem) {
  if (!canWrite.value || !data.value || !usable(item))
    return
  const landId = selectedLands.value[String(item.itemId)]
  if (item.targetKind === 'land' && !eligibleLands(item).some(land => String(land.landId) === landId))
    return
  pending.value = {
    accountId: accountId.value,
    hostGid: data.value.hostGid,
    action: 'place',
    itemId: String(item.itemId),
    landId,
    title: '确认放置农场道具',
    message: `向${data.value.isSelf ? '自己的农场' : `${data.value.ownerName || '好友'}的农场（GID ${data.value.hostGid}）`}${item.targetKind === 'land' ? `第 ${landId} 号土地` : ''}放置 1 个「${item.name}」？\n不会自动清理已有道具；达到上限或结果未知时不会自动重试。`,
  }
}

function askClear() {
  if (!canWrite.value || !data.value?.isSelf || !selectedClearIds.value.length)
    return
  const ids = [...new Set(selectedClearIds.value)]
  if (ids.some(id => !data.value?.clearableItemIds.map(String).includes(id)))
    return
  const names = ids.map(id => activeTypes.value.find(item => String(item.itemId) === id)?.itemName || `物品 #${id}`)
  pending.value = {
    accountId: accountId.value,
    hostGid: data.value.hostGid,
    action: 'clear',
    itemIds: ids,
    title: '确认清理已选道具',
    message: `仅清理自己农场中明确选中的 ${ids.length} 类道具：${names.join('、')}。\n同一物品 ID 会清理该种全部已放置事件（没有独立事件 UID）；烟花可能会被点燃，并会对一块有效主作物地执行务农（浇水、除草、除虫）作为清理载体。清理后不会接着放置，也不会自动重试。`,
  }
}

async function confirm() {
  const request = pending.value
  if (!request || request.accountId !== accountId.value || request.hostGid !== data.value?.hostGid || !canWrite.value)
    return
  pending.value = null
  if (request.action === 'place')
    await store.place(request.itemId!, request.landId)
  else
    await store.clear(request.itemIds!)
}
</script>

<template>
  <section class="border border-blue-100 rounded-xl bg-white p-4 shadow space-y-4 dark:border-gray-700 dark:bg-gray-800" aria-label="农场互动道具">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 class="text-lg font-semibold">
          农场互动道具
        </h3>
        <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
          按道具用途选择自家、好友农场或一块土地；每次放置 1 个。
        </p>
      </div>
      <button class="rounded-lg bg-blue-500 px-3 py-2 text-sm text-white disabled:opacity-50" :disabled="!online || loading || saving" @click="refresh">
        {{ loading ? '查询中…' : '刷新当前农场' }}
      </button>
    </div>
    <p v-if="!accountId" class="text-sm text-gray-500">
      请选择账号后使用农场道具。
    </p>
    <p v-else-if="!online" role="status" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      账号未在线，查询、放置与清理均暂不可用。
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <label class="text-sm">目标农场
        <select v-model="targetMode" class="ml-1 border border-gray-300 rounded px-2 py-1.5 dark:border-gray-600 dark:bg-gray-700" :disabled="!online || choosingTargetDisabled">
          <option value="self">自己的农场</option>
          <option value="friend">好友的农场</option>
        </select>
      </label>
      <input v-if="targetMode === 'friend'" v-model="friendGid" aria-label="好友农场GID" inputmode="numeric" placeholder="输入好友 GID" class="min-w-0 border border-gray-300 rounded px-3 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700" :disabled="!online || choosingTargetDisabled">
      <button class="rounded bg-gray-100 px-3 py-1.5 text-sm dark:bg-gray-700 disabled:opacity-50" :disabled="!online || choosingTargetDisabled" @click="loadTarget">
        查询目标
      </button>
    </div>
    <p v-if="error" role="alert" class="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">
      {{ error }}
    </p>
    <div v-if="message || outcomeUnknown || needsRefresh" role="status" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      <p>{{ message || '上次操作可能已提交，请手动刷新当前农场核对。' }}</p>
      <p v-if="outcomeUnknown" class="mt-1 font-medium">
        操作结果未知，不会自动重新提交。请刷新当前农场，核对数量及已放置道具。
      </p>
      <p v-else-if="needsRefresh" class="mt-1">
        请先刷新当前农场，再继续放置、清理或切换目标。
      </p>
    </div>
    <p v-if="lastAction?.limitReached" class="text-sm text-amber-700 dark:text-amber-300">
      已达到放置上限；如需清理，请刷新后显式选中自己农场的道具。
    </p>
    <p v-if="resultRewards.length" class="text-sm text-green-700 dark:text-green-300">
      服务端返回奖励：<span v-for="(reward, index) in resultRewards" :key="index">{{ index ? '、' : '' }}{{ reward.name || `物品 #${reward.itemId || reward.id}` }} × {{ reward.count ?? 0 }}</span>
    </p>
    <p v-if="loading && !data" class="py-6 text-center text-sm text-gray-500">
      正在查询道具、土地及已放置记录…
    </p>
    <template v-if="data">
      <p class="text-sm font-medium">
        当前显示：{{ data.isSelf ? '自己的农场' : `${data.ownerName || '好友'}的农场` }}（GID {{ data.hostGid }}）
      </p>
      <p v-if="!data.items.length" class="py-4 text-center text-sm text-gray-500">
        背包中暂无可展示的农场互动道具。
      </p>
      <div class="grid gap-3 lg:grid-cols-3 sm:grid-cols-2">
        <article v-for="item in data.items" :key="item.itemId" class="border border-gray-200 rounded-lg p-3 dark:border-gray-700" :class="String(item.itemId) === props.initialItemId ? 'ring-2 ring-blue-400' : ''">
          <div class="flex items-center gap-3">
            <img v-if="item.image" :src="item.image" alt="" class="h-12 w-12 object-contain" loading="lazy">
            <div class="min-w-0">
              <h4 class="break-words font-medium">
                {{ item.name }}
              </h4>
              <p class="text-xs text-gray-500">
                #{{ item.itemId }} · 数量 {{ item.count }} · {{ item.targetKind === 'land' ? '土地级' : '农场级' }}
              </p>
            </div>
          </div>
          <p class="mt-2 whitespace-pre-line break-words text-xs text-gray-500 dark:text-gray-400">
            {{ item.description || '暂无用途说明' }}
          </p>
          <p class="mt-2 text-xs text-gray-500">
            可用于：{{ item.selfUsable ? '自己' : '' }}{{ item.selfUsable && item.friendUsable ? ' / ' : '' }}{{ item.friendUsable ? '好友' : '' }}{{ !item.selfUsable && !item.friendUsable ? '暂无支持目标' : '' }}
          </p>
          <p v-if="Number(item.nearestExpireTime) > 0" class="mt-1 text-xs text-gray-500">
            最近到期：{{ formatTime(item.nearestExpireTime) }}
          </p>
          <p v-if="!usable(item)" class="mt-2 text-xs text-amber-700 dark:text-amber-300">
            {{ item.unsupportedReason || (Number(item.count) <= 0 ? '库存不足' : '此道具不支持当前目标') }}
          </p>
          <template v-else>
            <select v-if="item.targetKind === 'land'" v-model="selectedLands[String(item.itemId)]" :aria-label="`${item.name}的目标土地`" class="mt-3 w-full border border-gray-300 rounded px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-700" :disabled="!canWrite">
              <option :value="undefined" disabled>
                选择一块符合条件的土地
              </option>
              <option v-for="land in eligibleLands(item)" :key="land.landId" :value="String(land.landId)">
                土地 #{{ land.landId }} · {{ land.name || '未种植' }} · 阶段 {{ land.phase }}
              </option>
            </select>
            <p v-if="item.targetKind === 'land' && !eligibleLands(item).length" class="mt-2 text-xs text-amber-700 dark:text-amber-300">
              当前没有符合此道具条件的土地。
            </p>
            <button class="mt-3 w-full rounded bg-blue-500 px-3 py-1.5 text-sm text-white disabled:opacity-50" :disabled="!canWrite || (item.targetKind === 'land' && !selectedLands[String(item.itemId)])" @click="askPlace(item)">
              放置 1 个
            </button>
          </template>
        </article>
      </div>
      <div class="border-t border-gray-200 pt-4 dark:border-gray-700">
        <h4 class="font-semibold">
          已放置道具（{{ data.active.length }}）
        </h4>
        <p v-if="!data.isSelf" class="mt-2 text-xs text-gray-500">
          好友农场仅支持查看，不可代为清理。
        </p>
        <p v-else class="mt-2 text-xs text-gray-500">
          按物品 ID 显式选择清理范围。清理和放置分别确认，不会自动清空农场。
        </p>
        <p v-if="!data.active.length" class="mt-3 text-sm text-gray-500">
          暂无已放置记录。
        </p>
        <div v-for="event in activeTypes" :key="event.itemId" class="mt-3 flex items-start gap-3 rounded-lg bg-gray-50 p-3 dark:bg-gray-900/40">
          <input v-if="data.isSelf" v-model="selectedClearIds" type="checkbox" :value="String(event.itemId)" :aria-label="`清理${event.itemName}（物品${event.itemId}）`" class="mt-1" :disabled="!canWrite || !event.cleanable || !data.clearableItemIds.map(String).includes(String(event.itemId))">
          <div class="min-w-0 flex-1 text-sm">
            <p class="font-medium">
              {{ event.itemName || `物品 #${event.itemId}` }} <span class="text-xs text-gray-500">#{{ event.itemId }} · {{ data.active.filter(item => String(item.itemId) === String(event.itemId)).length }} 条记录</span>
            </p>
            <p v-for="(instance, index) in data.active.filter(item => String(item.itemId) === String(event.itemId))" :key="index" class="mt-1 text-xs text-gray-500">
              放置者 GID {{ instance.visitorGid || '未知' }} · 阶段 {{ instance.phase }} · 到期 {{ formatTime(instance.expiresAt) }}{{ instance.reason ? ` · ${instance.reason}` : '' }}
            </p>
            <p v-if="event.reason || !event.cleanable" class="mt-1 text-xs text-amber-700 dark:text-amber-300">
              {{ event.reason || '当前不可清理' }}
            </p>
          </div>
        </div>
        <button v-if="data.isSelf" class="mt-3 rounded bg-red-500 px-4 py-2 text-sm text-white disabled:opacity-50" :disabled="!canWrite || !selectedClearIds.length" @click="askClear">
          清理已选的 {{ selectedClearIds.length }} 类道具
        </button>
      </div>
    </template>
    <ConfirmModal :show="!!pending" :title="pending?.title" :message="pending?.message" :type="pending?.action === 'clear' ? 'danger' : 'primary'" :loading="saving" :confirm-disabled="!canWrite" @confirm="confirm" @cancel="pending = null" @close="pending = null" />
  </section>
</template>
