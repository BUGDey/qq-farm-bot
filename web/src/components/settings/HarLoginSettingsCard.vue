<script setup lang="ts">
import { onMounted, ref } from 'vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useLoginFeatureFlagsStore } from '@/stores/login-feature-flags'
import { useToastStore } from '@/stores/toast'

const flags = useLoginFeatureFlagsStore()
const toast = useToastStore()
const switchRevision = ref(0)
onMounted(() => { void flags.load() })

async function toggle(enabled: boolean | undefined) {
  if (flags.saving)
    return
  try {
    await flags.save(enabled === true)
    toast.success(flags.harLogin ? 'HAR 登录入口已开启' : 'HAR 登录入口已关闭')
  }
  catch {
    toast.error('保存 HAR 登录入口设置失败，入口已安全关闭，请重新读取后再试')
  }
  finally {
    // BaseSwitch keeps an internal defineModel value; remount to match the server on refusal.
    ++switchRevision.value
  }
}
</script>

<template>
  <div class="ui-card rounded-xl p-4">
    <h3 class="mb-2 text-base font-semibold">HAR 本地登录</h3>
    <p class="mb-3 text-xs opacity-75">
      默认关闭。开启后，添加或编辑账号时显示 HAR 登录；文件仅在浏览器解析，不上传原 HAR。
      关闭会立即清除当前页面已选择的 HAR，并返回手动填码。
    </p>
    <BaseSwitch :key="switchRevision" :model-value="flags.harLogin" label="显示 HAR 登录入口" :disabled="flags.saving" @update:model-value="toggle" />
    <span v-if="flags.saving" class="ml-2 text-xs opacity-60">保存中…</span>
  </div>
</template>
