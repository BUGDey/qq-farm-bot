<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import ConfirmModal from '@/components/ConfirmModal.vue'
import FarmScene from '@/components/FarmScene.vue'
import LandDetailModal from '@/components/LandDetailModal.vue'
import { useAccountStore } from '@/stores/account'
import { useFarmStore } from '@/stores/farm'
import { useStatusStore } from '@/stores/status'
import { useToastStore } from '@/stores/toast'

const farmStore = useFarmStore()
const accountStore = useAccountStore()
const statusStore = useStatusStore()
const toast = useToastStore()
const { lands, summary, weather, loading, dogSkillGiftPendingCount, dogSkillGiftLoading, dogSkillGiftError } = storeToRefs(farmStore)
const { currentAccountId, currentAccount } = storeToRefs(accountStore)
const { status, loading: statusLoading, realtimeConnected, currentStatusReady } = storeToRefs(statusStore)

const operating = ref(false)
const operationError = ref('')
let accountGeneration = 0
const farmLoaded = ref(false)
const detailLand = ref<any | null>(null)
const confirmVisible = ref(false)
const farmViewport = ref<HTMLElement | null>(null)
const farmStageWidth = ref<number | null>(null)
// 农场场景舞台的最大展示宽度（画布逻辑尺寸仍为 FarmScene 内的 1200×650，按比例缩放）
const FARM_STAGE_MAX_WIDTH = 1600
type PendingLandAction = 'fertilize' | 'remove' | 'upgrade'

const confirmConfig = ref({
  accountId: '',
  title: '',
  message: '',
  opType: '',
  bulkAction: '' as 'removeAll' | '',
  landAction: '' as PendingLandAction | '',
  land: null as any | null,
  type: 'primary' as 'primary' | 'danger',
})

async function executeOperate() {
  const config = confirmConfig.value
  const requestedId = config.accountId
  if (!confirmVisible.value || operating.value || !requestedId || currentAccountId.value !== requestedId)
    return
  if (!config.opType && !config.bulkAction && (!config.landAction || !config.land))
    return

  const generation = accountGeneration
  const isCurrentView = () => currentAccountId.value === requestedId && accountGeneration === generation
  confirmVisible.value = false
  operating.value = true
  operationError.value = ''
  try {
    if (config.opType) {
      await farmStore.operate(requestedId, config.opType)
    }
    else if (config.bulkAction === 'removeAll') {
      await farmStore.removeAllPlants(requestedId)
    }
    else if (config.landAction === 'fertilize') {
      await farmStore.fertilizeLand(requestedId, Number(config.land.id))
    }
    else if (config.landAction === 'remove') {
      await farmStore.removePlant(requestedId, Number(config.land.id))
    }
    else if (config.landAction === 'upgrade') {
      const landId = Number(config.land.id)
      const result = await farmStore.operate(requestedId, 'upgrade', landId)
      if (isCurrentView()) {
        detailLand.value = null
        toast.success(`土地 #${landId} ${config.land.landInfo?.mode === 'unlock' ? '解锁' : '升级'}完成`)
        if (result?.refreshError) {
          operationError.value = result.refreshError
          toast.warning(result.refreshError)
        }
      }
    }
  }
  catch (error: any) {
    if (isCurrentView())
      operationError.value = String(error?.response?.data?.error || error?.message || '操作未能确认，请刷新核对')
  }
  finally {
    operating.value = false
  }
}

function handleOperate(opType: string) {
  if (!currentAccountId.value || operating.value)
    return

  const confirmMap: Record<string, string> = {
    harvest: '确定要收获所有成熟作物吗？',
    clear: '确定要执行一键务农吗？将自动浇水、除草、除虫。',
    plant: '确定要一键种植吗？(根据策略配置)',
    upgrade: '确定要升级所有可升级的土地吗？(消耗金币)',
    all: '确定要执行一键全收吗？将依次执行收获、务农、种植与升级。',
  }

  confirmConfig.value = {
    accountId: currentAccountId.value,
    title: '确认操作',
    message: confirmMap[opType] || '确定执行此操作吗？',
    opType,
    bulkAction: '',
    landAction: '',
    land: null,
    type: 'primary',
  }
  confirmVisible.value = true
}

function handleRemoveAllPlants() {
  if (!currentAccountId.value)
    return

  confirmConfig.value = {
    accountId: currentAccountId.value,
    title: '确认一键铲除',
    message: '确定要铲除全部已种植作物吗？此操作不可恢复。',
    opType: '',
    bulkAction: 'removeAll',
    landAction: '',
    land: null,
    type: 'danger',
  }
  confirmVisible.value = true
}

function getLandActionName(land: any) {
  return `#${land?.id ?? '-'} ${land?.plantName || '该作物'}`
}

// 点击土地只打开详情；单块解锁/升级在详情中另行确认。
function openLandDetail(land: any) {
  if (operating.value)
    return
  operationError.value = ''
  detailLand.value = land || null
}

function handleLandUpgrade(land: any) {
  if (!currentAccountId.value || operating.value || !status.value?.connection?.connected
    || !Number.isSafeInteger(land?.id) || land.id <= 0 || detailLand.value?.id !== land.id) {
    return
  }
  const info = land.landInfo
  if (!info || info.unknown || info.serverAllowed !== true || !['unlock', 'upgrade'].includes(info.mode))
    return
  const action = info.mode === 'unlock' ? '解锁' : '升级'
  const fees = (info.costs || []).map((cost: any) => `${cost.name || '物品'} ×${cost.count}`).join('、') || '无材料消耗'
  confirmConfig.value = {
    accountId: currentAccountId.value,
    title: `确认${action}土地 #${land.id}`,
    message: `将仅${action}本块土地。消耗：${fees}。`,
    opType: '',
    bulkAction: '',
    landAction: 'upgrade',
    land,
    type: 'primary',
  }
  confirmVisible.value = true
}

function handleLandFertilize(land: any) {
  if (!currentAccountId.value)
    return

  confirmConfig.value = {
    accountId: currentAccountId.value,
    title: '确认催熟',
    message: `确定要对 ${getLandActionName(land)} 使用有机肥料催熟吗？`,
    opType: '',
    bulkAction: '',
    landAction: 'fertilize',
    land,
    type: 'primary',
  }
  confirmVisible.value = true
}

function handleLandRemove(land: any) {
  if (!currentAccountId.value)
    return

  confirmConfig.value = {
    accountId: currentAccountId.value,
    title: '确认铲除',
    message: `确定要铲除 ${getLandActionName(land)} 吗？此操作不可恢复。`,
    opType: '',
    bulkAction: '',
    landAction: 'remove',
    land,
    type: 'danger',
  }
  confirmVisible.value = true
}

const operations = [
  { type: 'harvest', label: '收获', icon: 'i-carbon-wheat', color: 'bg-blue-600 hover:bg-blue-700' },
  { type: 'clear', label: '一键务农', icon: 'i-carbon-clean', color: 'bg-teal-600 hover:bg-teal-700' },
  { type: 'plant', label: '种植', icon: 'i-carbon-sprout', color: 'bg-green-600 hover:bg-green-700' },
  { type: 'upgrade', label: '升级土地', icon: 'i-carbon-upgrade', color: 'bg-purple-600 hover:bg-purple-700' },
  { type: 'all', label: '一键全收', icon: 'i-carbon-flash', color: 'bg-orange-600 hover:bg-orange-700' },
]

async function refresh() {
  if (currentAccountId.value) {
    const acc = currentAccount.value
    if (!acc)
      return

    try {
      if (!realtimeConnected.value) {
        await statusStore.fetchStatus(currentAccountId.value)
      }

      if (acc.running) {
        await Promise.all([
          farmStore.fetchLands(currentAccountId.value),
          farmStore.fetchDogSkillGiftStatus(currentAccountId.value),
        ])
      }
    }
    finally {
      farmLoaded.value = true
    }
  }
}

async function claimDogSkillGifts() {
  if (currentAccountId.value)
    await farmStore.claimDogSkillGifts(currentAccountId.value)
}

const showInitialLoading = computed(() =>
  !farmLoaded.value && (loading.value || statusLoading.value),
)

const farmStageStyle = computed(() => farmStageWidth.value
  ? { width: `${farmStageWidth.value}px` }
  : undefined)

function updateFarmStageSize() {
  const viewport = farmViewport.value
  if (!viewport) {
    farmStageWidth.value = null
    return
  }
  const availableWidth = viewport.parentElement?.clientWidth || 0
  if (availableWidth <= 0) {
    // 容器还没布局出来（切页动画/隐藏状态），交给 CSS 的 width:100% 兜底。
    farmStageWidth.value = null
    return
  }
  // 不再限制在一屏内（内容区可滚动），让土地尽量铺满卡片、显示更全；
  // 上限 FARM_STAGE_MAX_WIDTH 防止过宽拉伸，与 FarmScene 的 max-width 保持一致。
  farmStageWidth.value = Math.min(availableWidth, FARM_STAGE_MAX_WIDTH)
}

// 土地数据是异步到的，场景容器出现时机晚于 onMounted，元素挂载后要补算一次尺寸。
watch(farmViewport, (viewport) => {
  if (viewport)
    nextTick(updateFarmStageSize)
})

watch(lands, (currentLands) => {
  if (detailLand.value)
    detailLand.value = currentLands.find(land => land.id === detailLand.value.id) || null
})

watch(currentAccountId, (newId, oldId) => {
  if (newId !== oldId) {
    accountGeneration++
    detailLand.value = null
    confirmVisible.value = false
    operationError.value = ''
  }
  if (oldId !== undefined && newId !== oldId) {
    farmLoaded.value = false
    farmStore.clearFarmData()
    statusStore.clearAccountScopedData()
  }
  refresh()
}, { immediate: true, flush: 'sync' })

watch(() => currentAccount.value?.running, () => {
  refresh()
})

const { pause, resume } = useIntervalFn(() => {
  if (lands.value) {
    lands.value = lands.value.map((l: any) =>
      l.matureInSec > 0 ? { ...l, matureInSec: l.matureInSec - 1 } : l,
    )
  }
}, 1000)

const { pause: pauseRefresh, resume: resumeRefresh } = useIntervalFn(refresh, 60000)

resume()
resumeRefresh()
onMounted(() => {
  window.addEventListener('resize', updateFarmStageSize)
  updateFarmStageSize()
})
onUnmounted(() => {
  pause()
  pauseRefresh()
  window.removeEventListener('resize', updateFarmStageSize)
})
</script>

<template>
  <div
    class="space-y-4"
    :class="{ 'farm-panel-modal-open': confirmVisible }"
  >
    <div class="rounded-lg bg-white shadow dark:bg-gray-800">
      <!-- Header with Title and Actions -->
      <div class="flex flex-col items-stretch justify-between gap-2 border-b border-gray-100 p-2.5 sm:flex-row sm:items-center dark:border-gray-700 sm:p-3">
        <h3 class="flex items-center gap-2 text-lg font-bold">
          <div class="i-carbon-grid text-xl" />
          土地详情
        </h3>
        <div class="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
          <button
            v-for="op in operations"
            :key="op.type"
            class="flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs text-white transition disabled:cursor-not-allowed sm:gap-1.5 sm:px-3 sm:py-2 sm:text-sm disabled:opacity-50"
            :class="op.color"
            :disabled="operating"
            @click="handleOperate(op.type)"
          >
            <div :class="op.icon" />
            <span class="hidden sm:inline">{{ op.label }}</span>
            <span class="sm:hidden">{{ op.type === 'clear' ? '务农' : op.label.replace('一键', '') }}</span>
          </button>
          <button
            class="flex items-center justify-center gap-1 rounded bg-red-600 px-2 py-1.5 text-xs text-white transition disabled:cursor-not-allowed sm:gap-1.5 hover:bg-red-700 sm:px-3 sm:py-2 sm:text-sm disabled:opacity-50"
            :disabled="operating"
            @click="handleRemoveAllPlants"
          >
            <div class="i-carbon-trash-can" />
            一键铲除
          </button>
        </div>
      </div>

      <p v-if="operationError" role="alert" class="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
        {{ operationError }}
      </p>

      <div
        v-if="dogSkillGiftPendingCount > 0"
        class="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100"
      >
        <div class="i-carbon-gift text-xl" />
        <div class="min-w-0 flex-1">
          待拾取同气连枝礼包 ×{{ dogSkillGiftPendingCount }}
        </div>
        <button
          class="rounded bg-amber-600 px-3 py-1.5 text-white hover:bg-amber-700 disabled:opacity-50"
          :disabled="dogSkillGiftLoading"
          @click="claimDogSkillGifts"
        >
          {{ dogSkillGiftLoading ? '拾取中…' : '拾取' }}
        </button>
      </div>
      <div v-else-if="dogSkillGiftError" class="border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
        {{ dogSkillGiftError }}
      </div>

      <!-- Summary -->
      <div class="grid grid-cols-4 gap-2 border-b border-gray-100 bg-gray-50 px-3 py-2 text-xs sm:flex sm:flex-wrap sm:gap-4 dark:border-gray-700 dark:bg-gray-900/50 sm:px-4 sm:py-3 sm:text-sm">
        <div class="flex items-center gap-1.5 rounded-full bg-orange-100 px-3 py-1 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400">
          <div class="i-carbon-clean" />
          <span class="font-medium">可收: {{ summary?.harvestable || 0 }}</span>
        </div>
        <div class="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-green-700 dark:bg-green-900/30 dark:text-green-400">
          <div class="i-carbon-sprout" />
          <span class="font-medium">生长: {{ summary?.growing || 0 }}</span>
        </div>
        <div class="flex items-center gap-1.5 rounded-full bg-gray-100 px-3 py-1 text-gray-700 dark:bg-gray-800 dark:text-gray-400">
          <div class="i-carbon-checkbox" />
          <span class="font-medium">空闲: {{ summary?.empty || 0 }}</span>
        </div>
        <div class="flex items-center gap-1.5 rounded-full bg-red-100 px-3 py-1 text-red-700 dark:bg-red-900/30 dark:text-red-400">
          <div class="i-carbon-warning" />
          <span class="font-medium">枯萎: {{ summary?.dead || 0 }}</span>
        </div>
      </div>

      <!-- Grid -->
      <div class="p-1 sm:p-3">
        <div v-if="showInitialLoading" class="flex justify-center py-12">
          <div class="i-svg-spinners-90-ring-with-bg text-4xl text-blue-500" />
        </div>

        <div v-else-if="!currentAccountId" class="flex flex-col items-center justify-center gap-4 rounded-lg bg-white p-12 text-center text-gray-500 shadow dark:bg-gray-800">
          <div class="i-carbon-user-offline text-4xl text-gray-400" />
          <div>
            <div class="text-lg text-gray-700 font-medium dark:text-gray-300">
              未登录账号
            </div>
            <div class="mt-1 text-sm text-gray-400">
              请先添加农场账号
            </div>
          </div>
        </div>

        <div v-else-if="!lands || lands.length === 0" class="flex justify-center py-12 text-gray-500">
          暂无土地数据
        </div>

        <div v-else-if="currentStatusReady && !status?.connection?.connected" class="flex flex-col items-center justify-center gap-4 rounded-lg bg-white p-12 text-center text-gray-500 shadow dark:bg-gray-800">
          <div class="i-carbon-connection-signal-off text-4xl text-gray-400" />
          <div>
            <div class="text-lg text-gray-700 font-medium dark:text-gray-300">
              账号未登录
            </div>
            <div class="mt-1 text-sm text-gray-400">
              请先运行账号或检查网络连接
            </div>
          </div>
        </div>

        <div v-else>
          <div ref="farmViewport">
            <FarmScene
              :lands="lands"
              :weather="weather"
              :style="farmStageStyle"
              @fertilize="handleLandFertilize"
              @remove="handleLandRemove"
              @land="openLandDetail"
            />
          </div>
        </div>
      </div>
    </div>

    <LandDetailModal
      v-if="detailLand"
      :land="detailLand"
      :player="status?.status"
      :connected="!!status?.connection?.connected"
      :operating="operating"
      :operation-error="operationError"
      @upgrade="handleLandUpgrade"
      @close="detailLand = null"
    />

    <ConfirmModal
      :show="confirmVisible"
      :title="confirmConfig.title"
      :message="confirmConfig.message"
      :type="confirmConfig.type"
      :loading="operating"
      @confirm="executeOperate"
      @close="confirmVisible = false"
      @cancel="confirmVisible = false"
    />
  </div>
</template>
