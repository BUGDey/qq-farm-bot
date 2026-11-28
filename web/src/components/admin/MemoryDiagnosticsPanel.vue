<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'

interface MemorySnapshot {
  sampledAt?: string | number
  backend?: { main?: { rss?: number } }
  host?: { main?: { rss?: number }, enabled?: boolean, supported?: boolean, partial?: boolean, requiredUpgrade?: unknown }
  [key: string]: unknown
}

interface MemoryHistory {
  samples: MemorySnapshot[]
  sampleCount?: number
  persistence?: { enabled?: boolean, loadedSamples?: number, lastError?: string | null }
  intervalMs: number
  maxSamples: number
  schemaVersion?: number
  retention?: { maxSerializedBytes?: number, retainedSerializedBytes?: number, evictedSamples?: number }
  analysis?: { findings?: { code: string, severity: string, message: string }[] } | null
}

const history = ref<MemoryHistory>({ samples: [], intervalMs: 300000, maxSamples: 288 })
const loading = ref(false)
const sampling = ref(false)
const exporting = ref(false)
const loadError = ref('')
const sampleError = ref('')
const exportError = ref('')
const sampleCount = computed(() => history.value.sampleCount ?? history.value.samples.length)
const latest = computed(() => history.value.samples[history.value.samples.length - 1])
const findings = computed(() => (history.value.analysis?.findings || []).slice(0, 6))
const hostStatus = computed(() => {
  const host = latest.value?.host
  if (!host)
    return '宿主：尚无采样数据'
  if (host.enabled === false)
    return '宿主：当前未启用独立会话宿主'
  if (host.requiredUpgrade)
    return '宿主：需要升级后才能补齐诊断指标'
  if (host.supported === false || host.partial)
    return '宿主：采集不完整，原因已写入导出文件'
  return '宿主：已收到诊断数据'
})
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

async function fetchHistory(summary = true): Promise<MemoryHistory> {
  const response = await api.get('/api/admin/diagnostics/memory', summary
    ? { params: { summary: 1 }, timeout: 20000 }
    : { timeout: 60000 })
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
    const data = await fetchHistory()
    if (history.value.samples.length && !data.samples.length)
      throw new Error('摘要暂未返回已有样本，已保留上次数据，请重试读取')
    history.value = data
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
    const response = await api.post('/api/admin/diagnostics/memory/sample', undefined, { timeout: 20000 })
    if (!response.data?.ok || !response.data.data || typeof response.data.data !== 'object' || Array.isArray(response.data.data))
      throw new Error(response.data?.error || '内存采样失败')
    // Keep the successful sample visible even if the subsequent summary request fails.
    const previousCount = sampleCount.value
    history.value = { ...history.value, samples: [response.data.data], sampleCount: Math.min(previousCount + 1, history.value.maxSamples) }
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
    const data = await fetchHistory(false)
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
  <section class="border border-gray-200 rounded-lg bg-white p-4 dark:border-gray-700 dark:bg-gray-800" aria-label="内存与性能诊断">
    <h4 class="mb-3 flex items-center gap-2 text-base text-gray-900 font-bold dark:text-gray-100">
      <div class="i-carbon-chart-line" />
      内存与性能诊断
    </h4>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      每 5 分钟自动采样，后端保存有界历史并在重启后恢复；最多保留 288 份，同时受总容量上限约束，超过上限会淘汰最早样本。面板只读取最新样本摘要，导出 JSON 包含后端保留的完整历史与诊断证据汇总。
    </p>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      报告包含构建身份、各线程 CPU、事件循环延迟、V8 堆与自然 GC、锁与场景排队、定时任务、RPC 分段耗时、缓存数量，以及进程和容器资源压力。不支持或超时的指标会明确标记，不会当作零值。
    </p>
    <p class="mb-3 text-sm text-gray-600 dark:text-gray-300">
      确认后端和会话宿主均已更新后，建议账号数量稳定运行 2–6 小时，出现异常时点立即采样并导出 JSON。报告附带证据汇总与采集缺项；不会强制 GC 或自动生成堆快照，单次读数仍不能保证确定所有问题的根因。
    </p>
    <div class="mb-3 flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-700 dark:text-gray-200" aria-live="polite">
      <span>样本数：{{ sampleCount }}</span>
      <span v-if="history.schemaVersion">报告格式：v{{ history.schemaVersion }}</span>
      <span>{{ hostStatus }}</span>
      <span v-if="history.retention">历史大小：{{ formatRss(history.retention.retainedSerializedBytes) }} / {{ formatRss(history.retention.maxSerializedBytes) }}</span>
      <span v-if="history.retention?.evictedSamples">已淘汰旧样本：{{ history.retention.evictedSamples }}</span>
      <span>最新时间：{{ latestTime }}</span>
      <span v-if="formatRss(latest?.backend?.main?.rss)">后端 RSS：{{ formatRss(latest?.backend?.main?.rss) }}</span>
      <span v-if="formatRss(latest?.host?.main?.rss)">会话宿主 RSS：{{ formatRss(latest?.host?.main?.rss) }}</span>
      <span v-if="latest?.partial" class="text-amber-600 dark:text-amber-400">本次采集不完整，详情见导出文件；宿主可能需要升级或线程暂未响应。</span>
      <span v-if="loading">正在读取样本…</span>
    </div>
    <p v-if="history.persistence?.lastError" role="alert" class="mb-3 text-sm text-amber-600 dark:text-amber-400">
      历史保存或恢复异常：{{ history.persistence.lastError }}；当前数据仍可导出，请及时保存。
    </p>
    <ul v-if="findings.length" class="mb-3 list-disc pl-5 text-sm text-gray-600 dark:text-gray-300" aria-label="诊断证据汇总">
      <li v-for="finding in findings" :key="finding.code">
        {{ finding.message }}
      </li>
    </ul>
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
