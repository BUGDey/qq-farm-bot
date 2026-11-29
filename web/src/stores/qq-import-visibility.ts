import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useUserStore } from '@/stores/user'

// Presentation state belongs to the current panel login, never persisted with accounts.
export const useQqImportVisibilityStore = defineStore('qq-import-visibility', () => {
  const user = useUserStore()
  const visibleAccountIds = ref<string[]>([])
  watch(() => user.token, () => { visibleAccountIds.value = [] }, { flush: 'sync' })

  function showAfterLogin(accountId: string | number) {
    const id = String(accountId || '')
    if (user.token && id && !visibleAccountIds.value.includes(id))
      visibleAccountIds.value = [...visibleAccountIds.value, id]
  }

  function isVisible(accountId: string | number) {
    return !!user.token && visibleAccountIds.value.includes(String(accountId))
  }

  return { showAfterLogin, isVisible }
})
