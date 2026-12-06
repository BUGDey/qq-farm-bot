import { computed, ref } from 'vue'
import api from '@/api'
import { useUserStore } from '@/stores/user'

export interface SystemConfig {
  serverUrl: string
  clientVersion: string
  platform: string
  os: string
  /** 访问凭证有效时长（小时）：wx refreshtoken 约 2h 过期，供账号管理页凭证倒计时使用 */
  credentialValidityHours: number
}

export interface CaptureConfig {
  enabled: boolean
  embedded: boolean
  running?: boolean
  apiBase: string
  apiToken: string
  tokenConfigured: boolean
  displayHost: string
  displayPort: string
  showAllAddresses: boolean
  autoImportQqGids: boolean
}

export interface LoginLinks {
  logoUrl: string
  title: string
  loginSubtitle: string
  registerSubtitle: string
  purchaseUrl: string
  qqGroupUrl: string
}

interface UseAdminSystemConfigOptions {
  showAlert: (message: string, type?: 'primary' | 'danger') => void
}

const defaultSystemConfigValues: SystemConfig = {
  serverUrl: 'wss://gate-obt.nqf.qq.com/prod/ws',
  // 与后端 DEFAULT_CLIENT_VERSION 保持一致，用于配置加载前的回退。
  clientVersion: '1.18.0.6_20261201',
  platform: 'qq',
  os: 'iOS',
  credentialValidityHours: 2,
}

const defaultCaptureConfig: CaptureConfig = {
  enabled: true,
  embedded: true,
  running: false,
  apiBase: 'http://127.0.0.1:8450',
  apiToken: '',
  tokenConfigured: false,
  displayHost: '',
  displayPort: '',
  showAllAddresses: true,
  autoImportQqGids: true,
}

const defaultLoginLinks: LoginLinks = {
  logoUrl: '',
  title: 'QQ农场智能助手',
  loginSubtitle: '欢迎回来，开启智慧农耕之旅',
  registerSubtitle: '创建账号，开启智慧农耕之旅',
  purchaseUrl: '',
  qqGroupUrl: '',
}

export function useAdminSystemConfig(options: UseAdminSystemConfigOptions) {
  const userStore = useUserStore()
  // 系统配置的读写对所有登录用户开放：管理员走管理端点，普通用户走公开端点（同一套逻辑）
  const systemConfigApiBase = computed(() => userStore.isAdmin ? '/api/admin/system-config' : '/api/system-config')
  const systemConfigSaving = ref(false)
  const systemConfigLoading = ref(false)
  const captureConfigSaving = ref(false)
  const captureConfigTesting = ref(false)
  const loginLinksSaving = ref(false)
  const loginLogoUploading = ref(false)

  const showResetSystemConfirm = ref(false)
  const showSaveSystemConfirm = ref(false)
  const showResetLoginLinksConfirm = ref(false)

  const localSystemConfig = ref<SystemConfig>({ ...defaultSystemConfigValues })
  const defaultSystemConfig = ref<SystemConfig>({ ...defaultSystemConfigValues })
  const localCaptureConfig = ref<CaptureConfig>({ ...defaultCaptureConfig })
  const localLoginLinks = ref<LoginLinks>({ ...defaultLoginLinks })

  async function loadLoginLinks() {
    try {
      const { data } = await api.get('/api/admin/login-links')
      if (data?.ok && data.data)
        localLoginLinks.value = { ...data.data }
    }
    catch (e: any) {
      console.error('加载登录页链接失败:', e)
    }
  }

  async function handleSaveLoginLinks() {
    loginLinksSaving.value = true
    try {
      const { data } = await api.post('/api/admin/login-links', {
        ...localLoginLinks.value,
        confirmed: true,
      })
      if (data?.ok) {
        localLoginLinks.value = { ...data.data }
        options.showAlert('登录页设置已保存', 'primary')
      }
      else {
        options.showAlert(data?.error || '保存失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(`保存失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      loginLinksSaving.value = false
    }
  }

  async function handleResetLoginLinks() {
    showResetLoginLinksConfirm.value = false
    loginLinksSaving.value = true
    try {
      const { data } = await api.post('/api/admin/login-links/reset', {
        confirmed: true,
      })
      if (data?.ok && data.data) {
        localLoginLinks.value = { ...data.data }
        options.showAlert('登录页设置已恢复默认', 'primary')
      }
      else {
        options.showAlert(data?.error || '恢复默认失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(e?.response?.data?.error || `恢复默认失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      loginLinksSaving.value = false
    }
  }

  function openResetLoginLinksConfirm() {
    showResetLoginLinksConfirm.value = true
  }

  async function handleUploadLoginLogo(file: File) {
    const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon']
    if (!allowedTypes.includes(file.type)) {
      options.showAlert('仅支持 PNG、JPG、WebP、GIF、SVG 或 ICO 图片', 'danger')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      options.showAlert('图片大小不能超过 2MB', 'danger')
      return
    }

    loginLogoUploading.value = true
    try {
      const formData = new FormData()
      formData.append('file', file)
      const { data } = await api.post('/api/admin/login-logo', formData)
      if (data?.ok && data.data) {
        localLoginLinks.value = { ...data.data }
        options.showAlert('登录图标已上传并保存', 'primary')
      }
      else {
        options.showAlert(data?.error || '上传失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(e?.response?.data?.error || `上传失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      loginLogoUploading.value = false
    }
  }

  const platformOptions = [
    { label: 'QQ', value: 'qq' },
    { label: '微信', value: 'wx' },
  ]

  const osOptions = [
    { label: 'iOS', value: 'iOS' },
    { label: 'Android', value: 'Android' },
  ]

  async function loadCaptureConfig() {
    try {
      const { data } = await api.get('/api/admin/capture-config')
      if (data?.ok && data.data)
        localCaptureConfig.value = { ...defaultCaptureConfig, ...data.data, apiToken: '' }
    }
    catch (e: any) {
      console.error('加载抓包服务配置失败:', e)
    }
  }

  async function handleTestCaptureConfig() {
    captureConfigTesting.value = true
    try {
      const { data } = await api.post('/api/admin/capture-config/test', localCaptureConfig.value, { timeout: 20000 })
      if (data?.ok) {
        const proxyPort = Number(data.data?.proxyPort) || 18000
        const poolSize = Number(data.data?.portPoolSize) || 0
        options.showAlert(`连接成功${poolSize ? `，代理端口 ${proxyPort} 可用` : ''}`, 'primary')
      }
      else {
        options.showAlert(data?.error || '连接失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(e?.response?.data?.error || `连接失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      captureConfigTesting.value = false
    }
  }

  async function handleSaveCaptureConfig() {
    captureConfigSaving.value = true
    try {
      const { data } = await api.post('/api/admin/capture-config', {
        ...localCaptureConfig.value,
        confirmed: true,
      })
      if (data?.ok && data.data) {
        localCaptureConfig.value = { ...defaultCaptureConfig, ...data.data, apiToken: '' }
        options.showAlert('Code/GID 抓取服务配置已保存', 'primary')
      }
      else {
        options.showAlert(data?.error || '保存失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(e?.response?.data?.error || `保存失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      captureConfigSaving.value = false
    }
  }

  async function loadSystemConfig(readonly = false) {
    systemConfigLoading.value = true
    try {
      // 普通用户走公开端点（内容相同，仅不含运行时快照）
      const { data } = await api.get(readonly ? '/api/system-config' : '/api/admin/system-config')
      if (data?.ok) {
        if (data.data.saved)
          localSystemConfig.value = { ...defaultSystemConfigValues, ...data.data.saved }
        if (data.data.default)
          defaultSystemConfig.value = { ...defaultSystemConfigValues, ...data.data.default }
      }
    }
    catch (e: any) {
      console.error('加载系统配置失败:', e)
    }
    finally {
      systemConfigLoading.value = false
    }
  }

  async function handleSaveSystemConfig() {
    showSaveSystemConfirm.value = false
    systemConfigSaving.value = true
    try {
      const { data } = await api.post(systemConfigApiBase.value, {
        ...localSystemConfig.value,
        confirmed: true,
      })
      if (data?.ok)
        options.showAlert('系统配置已保存并立即生效，无需重启项目', 'primary')
      else
        options.showAlert(data?.error || '保存失败', 'danger')
    }
    catch (e: any) {
      options.showAlert(`保存失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      systemConfigSaving.value = false
    }
  }

  async function handleResetSystemConfig() {
    showResetSystemConfirm.value = false
    systemConfigSaving.value = true
    try {
      const { data } = await api.post(`${systemConfigApiBase.value}/reset`, {
        confirmed: true,
      })
      if (data?.ok) {
        localSystemConfig.value = { ...data.data.saved }
        options.showAlert('系统配置已重置为默认值', 'primary')
      }
      else {
        options.showAlert(data?.error || '重置失败', 'danger')
      }
    }
    catch (e: any) {
      options.showAlert(`重置失败: ${e.message || '未知错误'}`, 'danger')
    }
    finally {
      systemConfigSaving.value = false
    }
  }

  function openResetSystemConfirm() {
    showResetSystemConfirm.value = true
  }

  function openSaveSystemConfirm() {
    showSaveSystemConfirm.value = true
  }

  return {
    systemConfigSaving,
    systemConfigLoading,
    captureConfigSaving,
    captureConfigTesting,
    loginLinksSaving,
    loginLogoUploading,
    showResetSystemConfirm,
    showSaveSystemConfirm,
    showResetLoginLinksConfirm,
    localSystemConfig,
    defaultSystemConfig,
    localCaptureConfig,
    localLoginLinks,
    platformOptions,
    osOptions,
    loadCaptureConfig,
    handleTestCaptureConfig,
    handleSaveCaptureConfig,
    loadLoginLinks,
    handleSaveLoginLinks,
    handleResetLoginLinks,
    openResetLoginLinksConfirm,
    handleUploadLoginLogo,
    loadSystemConfig,
    handleSaveSystemConfig,
    handleResetSystemConfig,
    openResetSystemConfirm,
    openSaveSystemConfirm,
  }
}
