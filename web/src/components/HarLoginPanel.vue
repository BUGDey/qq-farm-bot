<script setup lang="ts">
import type { HarLoginResult } from '@/utils/har-login'
import type { HarAccountPayload } from '@/stores/account'
import { onBeforeUnmount, ref, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import { parseHarLogin } from '@/utils/har-login'

const props = defineProps<{ accountId?: string, accountName?: string, enabled: boolean, saving: boolean }>()
const emit = defineEmits<{ save: [payload: HarAccountPayload] }>()
const fileInput = ref<HTMLInputElement | null>(null)
const parsed = ref<HarLoginResult | null>(null)
const name = ref(props.accountName || '')
const error = ref('')
const parsing = ref(false)
let generation = 0

function clear() {
  ++generation
  parsed.value = null
  error.value = ''
  parsing.value = false
  if (fileInput.value)
    fileInput.value.value = ''
}

async function selectFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  clear()
  if (!file || !props.enabled)
    return
  const request = generation
  // Release the input's File reference; the current operation owns the sole temporary read.
  input.value = ''
  if (file.size > 20 * 1024 * 1024) {
    error.value = 'HAR 文件不能超过 20 MiB'
    return
  }
  parsing.value = true
  try {
    const text = await file.text()
    if (request !== generation || !props.enabled)
      return
    parsed.value = parseHarLogin(text)
  }
  catch (cause) {
    if (request === generation)
      error.value = cause instanceof Error ? cause.message : 'HAR 解析失败，请重新选择文件'
  }
  finally {
    if (request === generation)
      parsing.value = false
  }
}

function submit() {
  if (!props.enabled || props.saving || !parsed.value)
    return
  emit('save', {
    ...(props.accountId ? { id: props.accountId } : {}),
    name: name.value.trim(),
    code: parsed.value.code,
    platform: parsed.value.platform || 'qq',
    loginType: 'har',
    knownFriendGids: [...parsed.value.friendGids],
  })
}

watch(() => [props.accountId, props.enabled], () => {
  clear()
  name.value = props.accountName || ''
}, { flush: 'sync' })
onBeforeUnmount(clear)
</script>

<template>
  <div class="space-y-4">
    <p class="text-xs opacity-75" style="color: var(--theme-text);">
      HAR 仅在当前浏览器本地解析，不上传原文件。仅保存登录 Code 和正式好友 GID；含多个登录身份的 HAR 会被拒绝。文件最大 20 MiB。
    </p>
    <BaseInput v-model="name" label="账号备注（可选）" placeholder="填写方便识别的账号备注" :disabled="saving" />
    <label class="block text-sm space-y-2" style="color: var(--theme-text);">
      <span>选择 HAR 文件</span>
      <input ref="fileInput" type="file" class="block w-full text-sm" :disabled="!enabled || saving || parsing" @change="selectFile">
    </label>
    <p v-if="parsing" class="text-sm" role="status">正在本地解析…</p>
    <p v-if="error" class="text-sm text-red-500" role="alert">{{ error }}</p>
    <div v-if="parsed" class="rounded-lg bg-green-50 p-3 text-sm text-green-800 dark:bg-green-900/20 dark:text-green-200" role="status">
      <p>已解析登录 Code（已隐藏），正式好友 GID：{{ parsed.friendGids.length }} 个</p>
      <p class="mt-1 text-xs">扫描 {{ parsed.counts.entries }} 条请求，成功解码 {{ parsed.counts.decodedFrames }} 帧。保存后使用 Code 登录并同步已导入的好友资料。</p>
      <p v-for="(warning, index) in parsed.warnings" :key="index" class="mt-1 text-xs">{{ warning }}</p>
      <p class="mt-1 text-xs">好友同步沿用账号现有启动模式；已停用账号不会为同步而自动启动。</p>
    </div>
    <div class="flex justify-end gap-2">
      <BaseButton variant="secondary" :disabled="saving" @click="clear">清除选择</BaseButton>
      <BaseButton :disabled="!enabled || !parsed || parsing" :loading="saving" @click="submit">保存账号</BaseButton>
    </div>
  </div>
</template>
