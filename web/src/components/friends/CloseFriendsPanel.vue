<script setup lang="ts">
import type { CloseFriendPeer, DisplayInt } from '@/stores/close-friend'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import { useCloseFriendStore } from '@/stores/close-friend'

const store = useCloseFriendStore()
const { data, loading, saving, error, message, outcomeUnknown, needsRefresh, accountId, online, canWrite } = storeToRefs(store)
const relationChoices = ref<Record<string, number>>({})
const remarkChoices = ref<Record<string, string>>({})
type Action = 'apply' | 'accept' | 'reject' | 'dissolve' | 'remark' | 'claim-reward' | 'interactions-viewed' | 'applications-viewed'
const pending = ref<{ accountId: string, action: Action, gid: string, title: string, message: string, relationType?: number, remark?: string } | null>(null)
const sectionNames: Record<string, string> = { friends: '密友关系', applications: '关系申请', candidates: '推荐候选', interactions: '互动记录', weekly: '周亲密度额度' }
const unreadApplications = computed(() => data.value?.applications?.applications.some(item => item.unread) || false)

function refresh() {
  pending.value = null
  return store.load({ force: 1 })
}

watch([accountId, online], () => {
  pending.value = null
  relationChoices.value = {}
  remarkChoices.value = {}
  if (online.value && !outcomeUnknown.value && !needsRefresh.value)
    store.load({ force: 1 })
}, { immediate: true })

function choices(friend: CloseFriendPeer) {
  return data.value?.options.remarks.find(item => item.relationType === friend.relationType)?.options || []
}

function weekly(gid: string) {
  return data.value?.weeklies.find(item => item.gid === gid)
}

function weeklyError(gid: string) {
  return data.value?.weeklyErrors.find(item => item.gid === gid)?.error
}

function formatTime(value?: DisplayInt) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0)
    return '时间未知'
  const time = new Date(number < 1e12 ? number * 1000 : number)
  return Number.isNaN(time.getTime()) ? '时间未知' : time.toLocaleString()
}

function supported(action: Action) {
  return data.value?.capabilities[action] !== false
}

function ask(action: Action, friend?: CloseFriendPeer) {
  if (!canWrite.value || !supported(action))
    return
  const name = friend?.name || friend?.gid || ''
  const titles: Record<Action, string> = {
    'apply': '申请密友关系',
    'accept': '接受关系申请',
    'reject': '拒绝关系申请',
    'dissolve': '解除密友关系',
    'remark': '修改密友称呼',
    'claim-reward': '领取等级奖励',
    'interactions-viewed': '标记互动已读',
    'applications-viewed': '标记申请已读',
  }
  const relationType = relationChoices.value[friend?.gid || '']
  const relationName = data.value?.options.relations.find(item => item.type === relationType)?.name
  const remark = remarkChoices.value[friend?.gid || '']
  if (action === 'apply' && !relationName)
    return
  if (action === 'remark' && !remark)
    return
  let text = `${titles[action]}${name ? `：${name}（GID ${friend?.gid}）` : ''}？`
  if (action === 'apply')
    text += `\n关系：${relationName}；是否满足门槛由游戏服务端判定。`
  if (action === 'dissolve')
    text += `\n解除关系可能产生游戏规则影响。${data.value?.options.dissolveCost?.warning || '解除规则及费用由游戏服务端判定'}。`
  if (action === 'remark')
    text += `\n新称呼：${remark}`
  if (action === 'claim-reward')
    text += '\n仅提交这位密友的等级提升事件奖励，能否领取由游戏服务端判定。'
  pending.value = { accountId: accountId.value, action, gid: friend?.gid || '', title: titles[action], message: text, relationType, remark }
}

async function confirm() {
  const request = pending.value
  if (!request || request.accountId !== accountId.value || !canWrite.value)
    return
  pending.value = null
  switch (request.action) {
    case 'apply':
      await store.apply(request.gid, request.relationType!)
      break
    case 'accept':
      await store.accept(request.gid)
      break
    case 'reject':
      await store.reject(request.gid)
      break
    case 'dissolve':
      await store.dissolve(request.gid)
      break
    case 'remark':
      await store.remark(request.gid, request.remark!)
      break
    case 'claim-reward':
      await store.claimReward(request.gid)
      break
    case 'interactions-viewed':
      await store.markInteractionsViewed()
      break
    case 'applications-viewed':
      await store.markApplicationsViewed()
      break
  }
}
</script>

<template>
  <section class="space-y-4" aria-label="密友关系">
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white p-4 shadow dark:bg-gray-800">
      <div>
        <h3 class="text-lg font-semibold">
          密友关系
        </h3>
        <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
          查看关系、申请与互动；所有关系变更和已读操作均需手动确认。
        </p>
      </div>
      <button class="rounded-lg bg-blue-500 px-4 py-2 text-sm text-white disabled:opacity-50" :disabled="!online || loading || saving" @click="refresh">
        {{ loading ? '查询中…' : '刷新密友数据' }}
      </button>
    </div>
    <p v-if="!accountId" class="rounded-lg bg-white p-6 text-center text-gray-500 dark:bg-gray-800">
      请选择账号后查看密友。
    </p>
    <p v-else-if="!online" role="status" class="rounded-lg bg-amber-50 p-4 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      账号未在线，密友查询与操作暂不可用。
    </p>
    <p v-if="error" role="alert" class="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">
      {{ error }}
    </p>
    <div v-if="message || outcomeUnknown || needsRefresh" role="status" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      <p>{{ message || '上次操作可能已提交，请手动刷新核对。' }}</p>
      <p v-if="outcomeUnknown" class="mt-1 font-medium">
        结果未知，不会自动重新提交。请刷新核对实际结果后再操作。
      </p>
      <p v-else-if="needsRefresh" class="mt-1">
        请先刷新数据，再进行下一项操作。
      </p>
    </div>
    <div v-if="loading && !data" class="py-8 text-center text-sm text-gray-500">
      正在分别查询密友、申请、候选及互动数据…
    </div>
    <template v-if="data">
      <div v-if="data.partial" role="alert" class="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
        <p class="font-medium">
          部分查询未完成，已返回的数据仍可查看。
        </p>
        <p v-for="(item, index) in data.partialErrors" :key="`${item.section}-${item.gid || index}`" class="mt-1 break-words">
          {{ sectionNames[item.section] || item.section }}{{ item.gid ? `（GID ${item.gid}）` : '' }}：{{ item.message }}
        </p>
      </div>

      <section class="rounded-xl bg-white p-4 shadow dark:bg-gray-800">
        <h4 class="mb-3 font-semibold">
          当前密友（{{ data.friends?.count ?? '未获取' }}）
        </h4>
        <p v-if="data.friendsError" role="alert" class="text-sm text-red-600 dark:text-red-300">
          {{ data.friendsError }}
        </p>
        <p v-else-if="!data.friends?.friends.length" class="text-sm text-gray-500">
          暂无密友关系。
        </p>
        <div class="grid gap-3 lg:grid-cols-2">
          <article v-for="friend in data.friends?.friends || []" :key="friend.gid" class="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
            <div class="flex items-center gap-3">
              <img v-if="friend.avatarUrl" :src="friend.avatarUrl" alt="" class="h-10 w-10 rounded-full object-cover" loading="lazy" referrerpolicy="no-referrer">
              <div class="min-w-0 flex-1">
                <p class="break-words font-medium">
                  {{ friend.name || friend.gid }} <span class="text-xs text-gray-500">Lv.{{ friend.level }}</span>
                </p>
                <p class="text-xs text-gray-500">
                  GID {{ friend.gid }} · {{ friend.relationTypeName || '未知关系' }} Lv.{{ friend.relationLevel }}
                </p>
              </div>
              <button v-if="supported('dissolve')" class="border border-red-200 rounded px-2 py-1 text-xs text-red-600 dark:border-red-900 dark:text-red-300 disabled:opacity-50" :disabled="!canWrite" @click="ask('dissolve', friend)">
                解除
              </button>
            </div>
            <p class="mt-2 text-sm">
              亲密度 {{ friend.intimacy ?? 0 }}<span v-if="friend.intimacyNext"> / {{ friend.intimacyNext }}</span> · 称呼 {{ friend.remark || friend.relationTypeName }}
            </p>
            <p v-if="friend.stats" class="mt-1 text-xs text-gray-500">
              相伴 {{ friend.stats.days }} 天 · 偷取 {{ friend.stats.stolenCrops }} · 照料 {{ friend.stats.farmTended }} · 道具互动 {{ friend.stats.itemInteractions }}
            </p>
            <p v-if="weekly(friend.gid)" class="mt-2 text-xs text-gray-500">
              道具 #{{ weekly(friend.gid)?.itemId }} 本周亲密度：剩余 {{ weekly(friend.gid)?.remaining }} / {{ weekly(friend.gid)?.limit }}，已获 {{ weekly(friend.gid)?.gained }}
              <span v-if="weekly(friend.gid)?.limitSource === 'client-display'">（上限按客户端规则展示）</span>
            </p>
            <p v-if="weeklyError(friend.gid)" role="alert" class="mt-2 text-xs text-red-600 dark:text-red-300">
              此好友周额度查询失败：{{ weeklyError(friend.gid) }}
            </p>
            <div v-if="choices(friend).length && supported('remark')" class="mt-3 flex flex-wrap items-center gap-2">
              <select v-model="remarkChoices[friend.gid]" :aria-label="`${friend.name || friend.gid}的称呼`" class="min-w-0 flex-1 border border-gray-300 rounded px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-700" :disabled="!canWrite">
                <option :value="undefined" disabled>
                  选择新称呼
                </option>
                <option v-for="value in choices(friend)" :key="value" :value="value">
                  {{ value }}
                </option>
              </select>
              <button class="rounded bg-gray-100 px-2 py-1 text-sm dark:bg-gray-700 disabled:opacity-50" :disabled="!canWrite || !remarkChoices[friend.gid]" @click="ask('remark', friend)">
                修改称呼
              </button>
            </div>
          </article>
        </div>
        <p class="mt-3 text-xs text-gray-500">
          周额度按好友和互动道具分别查询，不表示全部道具共用额度。
        </p>
      </section>

      <section class="rounded-xl bg-white p-4 shadow dark:bg-gray-800">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 class="font-semibold">
            关系申请（{{ data.applications?.count ?? '未获取' }}）
          </h4>
          <button v-if="supported('applications-viewed')" class="rounded bg-gray-100 px-3 py-1 text-sm dark:bg-gray-700 disabled:opacity-50" :disabled="!canWrite || !unreadApplications" @click="ask('applications-viewed')">
            标记本页申请已读
          </button>
        </div>
        <p v-if="data.applicationsError" role="alert" class="text-sm text-red-600 dark:text-red-300">
          {{ data.applicationsError }}
        </p>
        <p v-else-if="!data.applications?.applications.length" class="text-sm text-gray-500">
          暂无关系申请。
        </p>
        <div v-for="(application, index) in data.applications?.applications || []" :key="`${application.gid}-${index}`" class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 py-3 last:border-b-0 dark:border-gray-700">
          <div>
            <p class="font-medium">
              {{ application.name || application.gid }} · {{ application.relationTypeName }} <span v-if="application.unread" class="text-xs text-orange-500">未读</span>
            </p>
            <p class="text-xs text-gray-500">
              GID {{ application.gid }} · 状态 {{ application.status }} · {{ formatTime(application.createdAt) }}
            </p>
          </div>
          <div class="flex gap-2">
            <button v-if="supported('accept')" class="rounded bg-green-500 px-3 py-1 text-sm text-white disabled:opacity-50" :disabled="!canWrite" @click="ask('accept', application)">
              接受
            </button>
            <button v-if="supported('reject')" class="rounded bg-gray-100 px-3 py-1 text-sm dark:bg-gray-700 disabled:opacity-50" :disabled="!canWrite" @click="ask('reject', application)">
              拒绝
            </button>
          </div>
        </div>
        <p v-if="data.capabilities.cancel === false" class="mt-3 text-xs text-gray-500">
          当前接口不支持取消已发出的申请。
        </p>
      </section>

      <section class="rounded-xl bg-white p-4 shadow dark:bg-gray-800">
        <h4 class="mb-3 font-semibold">
          推荐候选（{{ data.candidates?.count ?? '未获取' }}）
        </h4>
        <p v-if="data.candidatesError" role="alert" class="text-sm text-red-600 dark:text-red-300">
          {{ data.candidatesError }}
        </p>
        <p v-else-if="!data.candidates?.candidates.length" class="text-sm text-gray-500">
          暂无推荐候选。
        </p>
        <div v-for="candidate in data.candidates?.candidates || []" :key="candidate.gid" class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 py-3 last:border-b-0 dark:border-gray-700">
          <div>
            <p class="font-medium">
              {{ candidate.name || candidate.gid }} <span class="text-xs text-gray-500">Lv.{{ candidate.level }}</span>
            </p>
            <p class="text-xs text-gray-500">
              GID {{ candidate.gid }} · 亲密度 {{ candidate.intimacy ?? 0 }}
            </p>
          </div>
          <div v-if="supported('apply')" class="max-w-full flex items-center gap-2">
            <select v-model="relationChoices[candidate.gid]" :aria-label="`与${candidate.name || candidate.gid}建立的关系`" class="min-w-0 border border-gray-300 rounded px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-700" :disabled="!canWrite">
              <option :value="undefined" disabled>
                选择关系
              </option>
              <option v-for="relation in data.options.relations.filter(item => item.verified)" :key="relation.type" :value="relation.type">
                {{ relation.name }}（亲密度≥{{ relation.minIntimacy }}，最多{{ relation.maxCount }}位）
              </option>
            </select>
            <button class="shrink-0 rounded bg-blue-500 px-3 py-1 text-sm text-white disabled:opacity-50" :disabled="!canWrite || !relationChoices[candidate.gid]" @click="ask('apply', candidate)">
              申请
            </button>
          </div>
        </div>
      </section>

      <section class="rounded-xl bg-white p-4 shadow dark:bg-gray-800">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 class="font-semibold">
            互动记录（{{ data.interactions?.count ?? '未获取' }}）
          </h4>
          <button v-if="supported('interactions-viewed')" class="rounded bg-gray-100 px-3 py-1 text-sm dark:bg-gray-700 disabled:opacity-50" :disabled="!canWrite || !data.interactions?.interactions.length" @click="ask('interactions-viewed')">
            标记本页互动已读
          </button>
        </div>
        <p v-if="data.interactionsError" role="alert" class="text-sm text-red-600 dark:text-red-300">
          {{ data.interactionsError }}
        </p>
        <p v-else-if="!data.interactions?.interactions.length" class="text-sm text-gray-500">
          暂无互动记录。
        </p>
        <div v-for="(interaction, index) in data.interactions?.interactions || []" :key="`${interaction.gid}-${interaction.createdAt}-${index}`" class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 py-3 last:border-b-0 dark:border-gray-700">
          <div>
            <p class="font-medium">
              {{ interaction.name || interaction.gid }} · {{ interaction.eventLabel || `事件 ${interaction.eventType}` }}
            </p>
            <p class="text-xs text-gray-500">
              {{ interaction.relationTypeName }} Lv.{{ interaction.relationLevel }} · {{ formatTime(interaction.createdAt) }}
            </p>
          </div>
          <button v-if="Number(interaction.eventType) === 1 && supported('claim-reward')" class="rounded bg-blue-500 px-3 py-1 text-sm text-white disabled:opacity-50" :disabled="!canWrite" @click="ask('claim-reward', interaction)">
            领取等级奖励
          </button>
        </div>
      </section>
    </template>
    <ConfirmModal :show="!!pending" :title="pending?.title" :message="pending?.message" :type="pending?.action === 'dissolve' || pending?.action === 'reject' ? 'danger' : 'primary'" :loading="saving" :confirm-disabled="!canWrite" @confirm="confirm" @cancel="pending = null" @close="pending = null" />
  </section>
</template>
