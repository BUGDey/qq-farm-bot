<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'

interface ResourcePreview {
  version: string
  bundles: Record<string, string>
  available: boolean
}

interface ResourceStatus {
  resourceVersion: string
  running: boolean
  canRollback: boolean
  inventory: { files: number, images: number, configs: number, bytes: number }
  autoCheckEnabled: boolean
  canConfigureAutoCheck: boolean
  nextCheckAt: string | null
  preview: ResourcePreview | null
  lastAttempt: { time: string, error: string | null } | null
}

const status = ref<ResourceStatus | null>(null)
const preview = computed(() => status.value?.preview)
const pending = ref('')
const error = ref('')
const busy = computed(() => !!pending.value || !!status.value?.running)
let timer: ReturnType<typeof setInterval>
let statusRequest = 0
const formatBytes = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`
const metrics = computed(() => {
  const inventory = status.value?.inventory
  return [
    { name: '资源文件', value: inventory?.files },
    { name: '图片', value: inventory?.images },
    { name: '配置文件', value: inventory?.configs },
    { name: '资源大小', value: inventory ? formatBytes(inventory.bytes) : undefined },
  ]
})

async function readStatus() {
  if (document.hidden)
    return
  const request = ++statusRequest
  try {
    const { data } = await api.get('/api/game-resources/status', { skipErrorToast: true })
    if (request === statusRequest)
      status.value = data.data
  }
  catch (cause: any) {
    error.value = cause.response?.data?.error || cause.message
  }
}

onMounted(() => {
  void readStatus()
  document.addEventListener('visibilitychange', readStatus)
  timer = setInterval(() => {
    if (!pending.value)
      void readStatus()
  }, 10000)
})
onUnmounted(() => {
  statusRequest++
  clearInterval(timer)
  document.removeEventListener('visibilitychange', readStatus)
})

async function operate(action: 'check' | 'update' | 'rollback') {
  if (busy.value)
    return
  pending.value = action
  error.value = ''
  try {
    await api.post(`/api/game-resources/${action}`, undefined, {
      timeout: 240000,
      skipErrorToast: true,
    })
  }
  catch (cause: any) {
    error.value = cause.response?.data?.error || cause.message
  }
  finally {
    await readStatus()
    pending.value = ''
  }
}

async function setAutoCheck(enabled: boolean | undefined) {
  if (typeof enabled !== 'boolean' || pending.value || !status.value?.canConfigureAutoCheck)
    return
  pending.value = 'auto-check'
  statusRequest++
  error.value = ''
  try {
    const { data } = await api.put('/api/game-resources/auto-check', { enabled }, { skipErrorToast: true })
    status.value = data.data
  }
  catch (cause: any) {
    error.value = cause.response?.data?.error || cause.message
  }
  finally {
    pending.value = ''
  }
}

</script>

<template>
  <section class="space-y-4">
    <h3 class="text-lg font-semibold">
      资源更新
    </h3>
    <dl class="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <div v-for="metric in metrics" :key="metric.name" class="ui-card min-w-0 rounded-lg p-3">
        <dt class="text-sm text-gray-500">{{ metric.name }}</dt>
        <dd class="mt-1 text-lg font-semibold">{{ metric.value ?? '—' }}</dd>
      </div>
    </dl>
    <dl class="ui-card space-y-2 rounded-lg p-3 text-sm">
      <div>
        <dt class="text-gray-500">当前版本</dt>
        <dd class="break-all">{{ status?.resourceVersion === 'builtin' ? '内置资源' : (status?.resourceVersion || '读取中') }}</dd>
      </div>
      <div v-if="status?.lastAttempt">
        <dt class="text-gray-500">上次操作</dt>
        <dd>{{ new Date(status.lastAttempt.time).toLocaleString() }}</dd>
      </div>
    </dl>
    <div class="ui-card rounded-lg p-3">
      <BaseSwitch label="自动检查更新" :model-value="status?.autoCheckEnabled" :disabled="!status?.canConfigureAutoCheck || !!pending" @update:model-value="setAutoCheck" />
      <p v-if="status?.nextCheckAt" class="text-sm text-gray-500">
        下次检查 {{ new Date(status.nextCheckAt).toLocaleString() }}
      </p>
      <p v-else-if="status && !status.canConfigureAutoCheck" class="text-sm text-gray-500">
        部署配置已关闭自动检查
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <BaseButton size="sm" :disabled="busy" :loading="pending === 'check'" @click="operate('check')">
        检查更新
      </BaseButton>
      <BaseButton size="sm" :disabled="busy" :loading="pending === 'update'" @click="operate('update')">
        手动更新
      </BaseButton>
      <BaseButton v-if="status?.canRollback" size="sm" :disabled="busy" :loading="pending === 'rollback'" @click="operate('rollback')">
        回滚
      </BaseButton>
    </div>
    <p v-if="status?.running && !pending" class="text-sm text-gray-500">
      正在更新资源
    </p>
    <div v-if="preview" class="ui-card space-y-1 rounded-lg p-3 text-sm">
      <p>{{ preview.available ? '有可用的 CDN 资源' : '当前已安装此 CDN 版本' }}</p>
      <p class="break-all text-gray-500">
        {{ Object.entries(preview.bundles).map(([name, version]) => `${name} ${version}`).join(' · ') }}
      </p>
    </div>
    <p v-if="error || status?.lastAttempt?.error"  role="status" class="break-all text-sm text-red-500">
      {{ error || status?.lastAttempt?.error }}
    </p>
  </section>
</template>
