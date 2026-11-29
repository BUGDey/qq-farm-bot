import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'

export interface LoginFeatureFlags {
  harLogin: boolean
}

export const useLoginFeatureFlagsStore = defineStore('login-feature-flags', () => {
  const harLogin = ref(false)
  const saving = ref(false)
  let revision = 0

  async function load() {
    const request = ++revision
    try {
      const { data } = await api.get('/api/login-feature-flags')
      if (request === revision)
        harLogin.value = data?.ok === true && data.data?.harLogin === true
    }
    catch {
      if (request === revision)
        harLogin.value = false
    }
    return harLogin.value
  }

  async function save(enabled: boolean) {
    saving.value = true
    ++revision
    // Disabling immediately invalidates an open HAR form, including during the request.
    if (!enabled)
      harLogin.value = false
    try {
      const { data } = await api.post('/api/admin/login-feature-flags', { harLogin: enabled, confirmed: true })
      if (!data?.ok)
        throw new Error(data?.error || '保存登录入口设置失败')
      harLogin.value = data.data?.harLogin === true
    }
    catch (error) {
      harLogin.value = false
      throw error
    }
    finally {
      saving.value = false
    }
  }

  return { harLogin, saving, load, save }
})
