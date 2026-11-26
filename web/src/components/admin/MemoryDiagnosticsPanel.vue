<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'

interface MemorySnapshot {
  sampledAt?: string | number
  backend?: { main?: { rss?: number } }
  host?: { main?: { rss?: number } }
  [key: string]: unknown
}

interface MemoryHistory {
  samples: MemorySnapshot[]
  intervalMs: number
  maxSamples: number
}

const history = ref<MemoryHistory>({ samples: [], intervalMs: 300000, maxSamples: 288 })
const loading = ref(false)
const sampling = ref(false)
const exporting = ref(false)
const loadError = ref('')
const sampleError = ref('')
const exportError = ref('')
const latest = computed(() => history.value.samples[history.value.samples.length - 1])
const latestTime = computed(() => {
  const timestamp = latest.value?.sampledAt
  if (timestamp === undefined || timestamp === null)
    return '暂无样本'
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '时间不可用' : date.toLocaleString()
})

function formatRss(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? `${(value / 1024 / 1024).toFixed(1)} MiB`
    : ''
}

function errorMessage(error: unknown, fallback: string) {
  const detail = error as { response?: { data?: { error?: string } }, message?: string }
  return detail?.response?.data?.error || detail?.message || fallback
}

async function fetchHistory(): Promise<MemoryHistory> {
  const response = await api.get('/api/admin/diagnostics/memory')
  if (!response.data?.ok || !Array.isArray(response.data.data?.samples))
    throw new Error(response.data?.error || '读取内存样本失败')
  return response.data.data
}

async function load() {
  if (loading.value)
    return
  loading.value = true
  loadError.value = ''
  try {
    history.value = await fetchHistory()
  }
  catch (error) {
    loadError.value = errorMessage(error, '读取内存样本失败')
  }
  finally {
    loading.value = false
  }
}

async function sample() {
  if (sampling.value || loading.value)
    return
  sampling.value = true
  sampleError.value = ''
  try {
    const response = await api.post('/api/admin/diagnostics/memory/sample', undefined, { timeout: 60000 })
    if (!response.data?.ok || !response.data.data || typeof response.data.data !== 'object')
      throw new Error(response.data?.error || '内存采样失败')
    history.value.samples = [...history.value.samples, response.data.data].slice(-history.value.maxSamples)
    await load()
  }
  catch (error) {
    sampleError.value = errorMessage(error, '内存采样失败')
  }
  finally {
    sampling.value = false
  }
}

async function exportJson() {
  if (exporting.value)
    return
  exporting.value = true
  exportError.value = ''
  try {
    const data = await fetchHistory()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
    const link = document.createElement('a')
    const url = URL.createObjectURL(blob)
    try {
      link.href = url
      link.download = `memory-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      document.body.appendChild(link)
      link.click()
    }
    finally {
      link.remove()
      URL.revokeObjectURL(url)
    }
  }
  catch (error) {
    exportError.value = errorMessage(error, '导出内存样本失败')
  }
  finally {
    exporting.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800" aria-label="内存诊断">
    <h4 class="mb-3 flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
      <div class="i-carbon-chart-line" />
      内存诊断
    </h4>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      每 5 分钟自动采样，最多保留 288 份，后端重启后清空。单次采样或数值变化不能直接判定内存泄漏。
    </p>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      新版报告包含各线程 V8 堆空间、自然 GC 次数与耗时、最近大 GC 后的近似占用、活动资源计数，以及 Linux 进程与容器内存分类。不会主动触发 GC 或生成堆快照；旧版会话宿主可能缺少新增指标。
    </p>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      建议账号数量稳定后持续运行 2–6 小时，再导出 JSON；同时记录启动、增减账号和异常操作的大致时间。自然 GC 后占用需结合多次采样比较，不能单凭一次读数确定泄漏。
    </p>
    <div class="mb-3 flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-700 dark:text-gray-200" aria-live="polite">
      <span>样本数：{{ history.samples.length }}</span>
      <span>最新时间：{{ latestTime }}</span>
      <span v-if="formatRss(latest?.backend?.main?.rss)">后端 RSS：{{ formatRss(latest?.backend?.main?.rss) }}</span>
      <span v-if="formatRss(latest?.host?.main?.rss)">会话宿主 RSS：{{ formatRss(latest?.host?.main?.rss) }}</span>
      <span v-if="latest?.partial" class="text-amber-600 dark:text-amber-400">本次采集不完整，详情见导出文件；宿主可能需要升级或线程暂未响应。</span>
      <span v-if="loading">正在读取样本…</span>
    </div>
    <div class="flex flex-wrap gap-2">
      <BaseButton variant="primary" size="sm" :loading="sampling" :disabled="loading" @click="sample">
        立即采样
      </BaseButton>
      <BaseButton variant="secondary" size="sm" :loading="exporting" @click="exportJson">
        导出 JSON
      </BaseButton>
      <BaseButton v-if="loadError" variant="secondary" size="sm" :loading="loading" :disabled="sampling" @click="load">
        重试读取
      </BaseButton>
    </div>
    <p v-if="loadError" role="alert" class="mt-2 text-sm text-red-600 dark:text-red-400">
      读取失败：{{ loadError }}
    </p>
    <p v-if="sampleError" role="alert" class="mt-2 text-sm text-red-600 dark:text-red-400">
      采样失败：{{ sampleError }}
    </p>
    <p v-if="exportError" role="alert" class="mt-2 text-sm text-red-600 dark:text-red-400">
      导出失败：{{ exportError }}
    </p>
  </section>
</template>
