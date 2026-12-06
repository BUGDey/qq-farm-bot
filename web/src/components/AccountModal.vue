<script setup lang="ts">
import type { HarAccountPayload } from '@/stores/account'
import { useEventListener, useIntervalFn } from '@vueuse/core'
import { computed, reactive, ref, useId, watch } from 'vue'
import api from '@/api'
import { DEFAULT_YYB_PARAMS, getCodeFromYYB } from '@/api/yyb'
import HarLoginPanel from '@/components/HarLoginPanel.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseTextarea from '@/components/ui/BaseTextarea.vue'
import { useModalFocus } from '@/composables/useModalFocus'
import { useLoginFeatureFlagsStore } from '@/stores/login-feature-flags'
import { useWxLoginStore } from '@/stores/wx-login'
import { parseManualLoginInput } from '@/utils/gateway-url'

const props = defineProps<{
  show: boolean
  editData?: any
}>()

const emit = defineEmits(['close', 'saved'])

const CODE_QUERY_RE = /[?&]code=([^&]+)/i
const QR_AUTO_REFRESH_MS = 110_000
const QQ_QR_AUTO_REFRESH_MS = 100_000
const CAPTURE_SUCCESS_STORAGE_KEY = 'capture_login_succeeded'

const wxLoginStore = useWxLoginStore()

interface CaptureFlowState {
  id: string
  platform: 'qq' | 'wx'
  codeCaptured: boolean
  accountGid: string
  friendCount: number
  completed?: boolean
  result?: { saved?: boolean, startStatus?: string, startError?: string, importedFriendCount?: number }
  captureStatus: string
  proxy: {
    running: boolean
    status: string
    error: string
  }
  publicInfo: {
    host: string
    showAllAddresses?: boolean
    addresses: { address: string, kind: string, port?: number }[]
    mitmPort: number
    remainingSec: number
    certificateUrl: string
  }
}

const loginFeatureFlags = useLoginFeatureFlagsStore()
const activeTab = ref<'wx' | 'qq' | 'capture' | 'manual' | 'yyb' | 'har'>('manual')
watch(() => loginFeatureFlags.harLogin, (enabled) => {
  if (!enabled && activeTab.value === 'har')
    activeTab.value = 'manual'
}, { flush: 'sync' })
watch(() => props.editData?.id, () => {
  if (activeTab.value === 'har' || activeTab.value === 'qq')
    activeTab.value = 'manual'
  void cancelQqTask()
}, { flush: 'sync' })

const harChecking = ref(false)
let harGeneration = 0
watch(() => [props.show, props.editData?.id, activeTab.value], () => {
  ++harGeneration
  harChecking.value = false
}, { flush: 'sync' })
async function submitHar(payload: HarAccountPayload) {
  if (loading.value || harChecking.value || !props.show || activeTab.value !== 'har')
    return
  harChecking.value = true
  const accountId = props.editData?.id
  const generation = harGeneration
  const isCurrent = () => generation === harGeneration && props.show && activeTab.value === 'har' && accountId === props.editData?.id
  errorMessage.value = ''
  try {
    const enabled = await loginFeatureFlags.load()
    if (!isCurrent())
      return
    if (!enabled) {
      errorMessage.value = 'HAR 登录入口已关闭，请重新选择登录方式'
      return
    }
    const { data } = await api.post('/api/accounts', payload)
    if (!isCurrent())
      return
    if (data?.ok) {
      emit('saved')
      close()
    }
    else {
      errorMessage.value = `保存失败: ${data?.error || '未知错误'}`
    }
  }
  catch (error: any) {
    if (isCurrent())
      errorMessage.value = `保存失败: ${error.response?.data?.error || error.message}`
  }
  finally {
    if (isCurrent())
      harChecking.value = false
  }
}
const loading = ref(false)
let accountSaveGeneration = 0
watch(() => [props.show, props.editData?.id], () => {
  ++accountSaveGeneration
  loading.value = false
}, { flush: 'sync' })
const wxChecking = ref(false)
const errorMessage = ref('')
const wxAccountName = ref('')
const qqEnabled = ref(false)
const qqAccountName = ref('')
const qqTaskId = ref('')
const qqQrImage = ref('')
const qqStatus = ref('点击获取二维码')
const qqError = ref('')
const qqLoading = ref(false)
const qqChecking = ref(false)
const qqQrCreatedAt = ref(0)
let qqGeneration = 0
const captureEnabled = ref(false)
const captureLoading = ref(false)
const captureChecking = ref(false)
const captureCompleting = ref(false)
const captureError = ref('')
const captureCopiedField = ref<'host' | 'port' | ''>('')
const captureAccountName = ref('')
const capturePlatform = ref<'qq' | 'wx'>('qq')
const showCaptureHelp = ref(false)
const captureHelpMode = ref<'first' | 'daily'>('first')
const captureHelpDevice = ref<'ios' | 'android'>('ios')
const captureFlow = ref<CaptureFlowState | null>(null)

const form = reactive({
  name: '',
  code: '',
  platform: 'qq' as 'qq' | 'wx',
})

// YYB 获取相关状态
const yybLoading = ref(false)
const yybError = ref('')
const yybAccountName = ref('BUGDey')
const yybCode = ref('')
// YYB 入口开关：由「系统配置 → YY-GO 配置」里的开关控制，默认关闭不显示
const yybEnabled = ref(false)

const captureHelpSteps = computed(() => captureHelpMode.value === 'first'
  ? [
      '点击开始抓取，获取本次代理地址和端口',
      '打开 CA 证书，并在手机系统中安装和信任',
      '连续添加时，先切换到目标 QQ 并彻底关闭上一个农场',
      '将手机 Wi-Fi 代理设置为页面显示的地址和端口',
      '彻底关闭后重新打开对应的 QQ 或微信农场',
      'Code 获取后账号会立即添加；QQ 好友 GID 将在后台继续同步',
      'QQ 农场保持打开，完整好友列表同步后会立即释放代理，最迟约 15 秒',
    ]
  : [
      '点击开始抓取，确认本次代理地址和端口',
      '连续添加时，先切换到目标 QQ 并彻底关闭上一个农场',
      '将手机 Wi-Fi 代理更新为本次显示的地址和端口',
      '重新打开对应农场，并保持页面打开',
      '账号添加后，QQ 农场继续保持打开，最迟约 15 秒完成后台同步',
      '后台同步结束后，将手机 Wi-Fi 代理改回关闭',
    ])

const captureDeviceSteps = computed(() => captureHelpDevice.value === 'ios'
  ? [
      '在 Safari 中点击“打开证书”并允许下载描述文件',
      '进入“设置 → 通用 → VPN 与设备管理”安装描述文件',
      '进入“设置 → 通用 → 关于本机 → 证书信任设置”启用完全信任',
    ]
  : [
      '点击“打开证书”下载 CA 文件',
      '进入系统安全设置中的“安装证书”或“凭据存储”',
      '选择 CA 证书并确认安装；不同品牌的菜单名称可能不同',
    ])

const captureCurrentStep = computed(() => {
  if (!captureFlow.value)
    return '开始新的抓取任务'
  if (captureFlow.value.completed) {
    const status = captureFlow.value.result?.startStatus
    if (status === 'started') return '账号已保存，自动启动请求已完成'
    if (status === 'failed') return '账号已保存，自动启动失败'
    return '账号已保存，正在自动启动'
  }
  if (!captureFlow.value.codeCaptured)
    return `设置 Wi-Fi 代理并打开${captureFlow.value.platform === 'qq' ? ' QQ' : '微信'}农场`
  return '已获取 Code，正在立即完成账号操作'
})

const captureNextStep = computed(() => {
  if (!captureFlow.value)
    return '开始后按本次显示的代理信息设置手机 Wi-Fi'
  if (captureFlow.value.completed) {
    if (captureFlow.value.result?.startStatus === 'started') return '可关闭窗口，请在账号列表查看连接状态，并关闭手机 Wi-Fi 代理'
    if (captureFlow.value.result?.startStatus === 'failed') return '请查看错误提示，账号 Code 已保存，可在账号列表手动启动'
    return captureFlow.value.result?.startStatus === 'waiting_proxy' ? '正在同步好友并释放代理，通常最多约 15 秒' : '正在发送启动请求，请稍候'
  }
  if (!captureFlow.value.codeCaptured)
    return '重新打开小程序，并保持农场页面打开'
  if (captureFlow.value.platform === 'qq')
    return `即将自动${props.editData ? '更新' : '添加'}账号，好友 GID 将在后台同步`
  return `即将自动${props.editData ? '更新' : '添加'}账号`
})

const { pause: stopWxCheck, resume: startWxCheck } = useIntervalFn(pollWxLogin, 2000, { immediate: false })

async function pollWxLogin(refreshExpired = true) {
  if (!props.show || document.hidden || activeTab.value !== 'wx' || wxLoginStore.isLoading || wxChecking.value)
    return
  if (refreshExpired && shouldRefreshWxQr()) {
    await loadWxQRCode()
    return
  }
  if (wxLoginStore.status !== 'qr_ready' && wxLoginStore.status !== 'confirming')
    return

  wxChecking.value = true
  try {
    const result = await wxLoginStore.checkLogin()
    if (result.success && result.wxid) {
      stopWxCheck()
      const codeResult = await wxLoginStore.getFarmCode(result.wxid)
      if (codeResult.success && codeResult.code) {
        const name = wxAccountName.value.trim() || result.nickname || `微信账号${Date.now()}`
        await addAccount({
          id: props.editData?.id,
          name: props.editData ? (props.editData.name || name) : name,
          code: codeResult.code,
          platform: 'wx',
          loginType: 'wx_qr',
          wxid: result.wxid,
          avatar: result.avatar,
          wxSessionId: wxLoginStore.uuid,
          // 扫码登录完成后直接启动，不用回列表手动点「开始」
          startAfterSave: true,
        })
      }
    }
  }
  finally {
    wxChecking.value = false
  }
}

useEventListener(document, 'visibilitychange', () => {
  // 先检查原二维码，避免切回时丢弃已在微信确认的登录。
  if (!document.hidden)
    void pollWxLogin(false)
})

const { pause: stopCaptureCheck, resume: startCaptureCheck } = useIntervalFn(async () => {
  if (activeTab.value !== 'capture' || !captureFlow.value || captureCompleting.value || captureChecking.value)
    return
  captureChecking.value = true
  const flowId = captureFlow.value.id
  try {
    const { data } = await api.get(`/api/capture/sessions/${flowId}`, { timeout: 20000 })
    if (captureFlow.value?.id !== flowId || !data?.ok || !data.data)
      return
    captureFlow.value = data.data
    captureError.value = data.data.result?.startError || data.data.proxy?.error || ''
    if (data.data.completed) {
      if (['started', 'failed'].includes(data.data.result?.startStatus)) {
        stopCaptureCheck()
      }
      return
    }
    if (data.data.codeCaptured)
      await completeCaptureAccount()
  }
  catch (e: any) {
    captureError.value = e.response?.data?.error || e.message || '查询抓取状态失败'
  }
  finally {
    captureChecking.value = false
  }
}, 1500, { immediate: false })

function isCurrentQqFlow(generation: number, accountId: unknown) {
  return generation === qqGeneration && props.show && activeTab.value === 'qq'
    && props.editData?.id === accountId
}

const { pause: stopQqCheck, resume: startQqCheck } = useIntervalFn(pollQqLogin, 1500, { immediate: false })

async function pollQqLogin() {
  if (!props.show || activeTab.value !== 'qq' || !qqTaskId.value || qqLoading.value || qqChecking.value)
    return
  if (qqQrCreatedAt.value && Date.now() - qqQrCreatedAt.value >= QQ_QR_AUTO_REFRESH_MS) {
    await startQqLogin()
    return
  }
  const generation = qqGeneration
  const accountId = props.editData?.id
  const taskId = qqTaskId.value
  const isCurrent = () => isCurrentQqFlow(generation, accountId) && qqTaskId.value === taskId
  qqChecking.value = true
  try {
    const { data } = await api.post(`/api/napcat-login/tasks/${taskId}/status`, undefined, { timeout: 20000, skipErrorToast: true } as any)
    if (!isCurrent())
      return
    if (!data?.ok)
      throw new Error(data?.error || '查询扫码状态失败')
    qqStatus.value = data.data.status === 'scanned' ? '已扫码，请在 QQ 中确认' : '请使用 QQ 扫码登录'
    if (data.data.status === 'confirmed') {
      stopQqCheck()
      qqLoading.value = true
      qqStatus.value = '正在获取农场 Code 并清理 QQ 会话…'
      const result = await api.post(`/api/napcat-login/tasks/${taskId}/code`, undefined, { timeout: 120000, skipErrorToast: true } as any)
      if (!isCurrent())
        return
      if (!result.data?.ok || !result.data.data?.code)
        throw new Error(result.data?.error || '获取农场 Code 失败')
      qqTaskId.value = ''
      await addAccount({ id: accountId, name: props.editData?.name || qqAccountName.value.trim() || result.data.data.nickname || `QQ账号${result.data.data.uin || Date.now()}`, code: result.data.data.code, platform: 'qq', loginType: 'qq_napcat', qq: result.data.data.uin || '', uin: result.data.data.uin || '', startAfterSave: true }, () => isCurrentQqFlow(generation, accountId))
    }
  }
  catch (e: any) {
    if (isCurrent()) {
      stopQqCheck()
      qqError.value = e.response?.data?.error || e.message || 'QQ 扫码登录失败'
    }
  }
  finally {
    if (generation === qqGeneration) {
      qqChecking.value = false
      qqLoading.value = false
    }
  }
}

const qqCapabilityLoading = ref(false)
/** 启动器是否选过「QQ 扫码版」——决定页签显不显示 */
const qqReady = ref(false)
const qqReasons = ref<string[]>([])
async function loadQqCapability() {
  qqCapabilityLoading.value = true
  try {
    const { data } = await api.get('/api/napcat-login/capability')
    const info = data?.ok ? data.data : null
    qqEnabled.value = info?.launchEnabled === true
    qqReady.value = info?.enabled === true
    qqReasons.value = Array.isArray(info?.reasons) ? info.reasons : []
  }
  catch {
    qqEnabled.value = false
    qqReady.value = false
    qqReasons.value = []
  }
  finally { qqCapabilityLoading.value = false }
}

/** 面板单独重启后 NapCat 可能已经起来了，允许用户手动重新检测一次 */
async function retryQqCapability() {
  await loadQqCapability()
  if (qqReady.value) {
    qqError.value = ''
    if (!qqTaskId.value)
      void startQqLogin()
    return
  }
  qqError.value = '仍未能连接到 NapCat：请用 start.bat 选 2 启动扫码版，再回来点「重新检测」'
}

async function releaseQqTask(id: string) {
  if (!id)
    return
  try {
    await api.post(`/api/napcat-login/tasks/${id}/cancel`, undefined, { timeout: 30000, skipErrorToast: true } as any)
  }
  catch {}
}

async function cancelQqTask() {
  ++qqGeneration
  stopQqCheck()
  const id = qqTaskId.value
  qqTaskId.value = ''
  qqQrImage.value = ''
  qqQrCreatedAt.value = 0
  qqLoading.value = false
  qqChecking.value = false
  await releaseQqTask(id)
}

async function startQqLogin(forceRefresh = Boolean(qqQrImage.value)) {
  if (qqLoading.value || !props.show || activeTab.value !== 'qq' || !qqReady.value)
    return
  const previousId = qqTaskId.value
  const generation = ++qqGeneration
  const accountId = props.editData?.id
  stopQqCheck()
  qqTaskId.value = ''
  qqQrImage.value = ''
  qqQrCreatedAt.value = 0
  qqLoading.value = true
  qqChecking.value = false
  qqError.value = ''
  try {
    await releaseQqTask(previousId)
    if (!isCurrentQqFlow(generation, accountId))
      return
    const { data } = await api.post('/api/napcat-login/tasks', { refresh: forceRefresh }, { timeout: 30000, skipErrorToast: true } as any)
    if (!isCurrentQqFlow(generation, accountId)) {
      await releaseQqTask(data?.data?.taskId || '')
      return
    }
    if (!data?.ok || !data.data?.taskId)
      throw new Error(data?.error || '获取 QQ 二维码失败')
    qqTaskId.value = data.data.taskId
    qqQrImage.value = data.data.qrImage
    qqQrCreatedAt.value = Date.now()
    qqStatus.value = '请使用 QQ 扫码并确认登录'
    startQqCheck()
  }
  catch (e: any) {
    if (isCurrentQqFlow(generation, accountId))
      qqError.value = e.response?.data?.error || e.message || '获取 QQ 二维码失败'
  }
  finally {
    if (generation === qqGeneration)
      qqLoading.value = false
  }
}

async function loadYybCapability() {
  try {
    const { data } = await api.get('/api/user/yyb-config')
    yybEnabled.value = data?.ok && data.config?.enabled === true
  }
  catch {
    yybEnabled.value = false
  }
  if (!yybEnabled.value && activeTab.value === 'yyb')
    activeTab.value = 'manual'
}

async function loadCaptureConfig() {
  try {
    const { data } = await api.get('/api/capture/config')
    captureEnabled.value = data?.ok && data.data?.enabled === true
    if (!captureEnabled.value && activeTab.value === 'capture')
      activeTab.value = 'manual'
  }
  catch {
    captureEnabled.value = false
    if (activeTab.value === 'capture')
      activeTab.value = 'manual'
  }
}

async function cancelCaptureSession() {
  stopCaptureCheck()
  const flowId = captureFlow.value?.completed ? '' : captureFlow.value?.id
  captureFlow.value = null
  if (flowId) {
    try {
      await api.delete(`/api/capture/sessions/${flowId}`)
    }
    catch {}
  }
}

async function startCaptureSession() {
  captureLoading.value = true
  captureError.value = ''
  await cancelCaptureSession()
  try {
    const { data } = await api.post('/api/capture/sessions', {
      platform: capturePlatform.value,
      accountId: props.editData?.id || '',
    }, { timeout: 35000 })
    if (!data?.ok || !data.data)
      throw new Error(data?.error || '启动抓取失败')
    captureFlow.value = data.data
    startCaptureCheck()
  }
  catch (e: any) {
    captureError.value = e.response?.data?.error || e.message || '启动抓取失败'
  }
  finally {
    captureLoading.value = false
  }
}

async function completeCaptureAccount() {
  if (!captureFlow.value || captureFlow.value.completed || captureCompleting.value)
    return
  captureCompleting.value = true
  captureError.value = ''
  const flowId = captureFlow.value.id
  try {
    const { data } = await api.post(`/api/capture/sessions/${flowId}/complete`, {
      name: captureAccountName.value.trim(),
    }, { timeout: 35000 })
    if (!data?.ok)
      throw new Error(data?.error || (props.editData ? '更新账号失败' : '添加账号失败'))
    localStorage.setItem(CAPTURE_SUCCESS_STORAGE_KEY, '1')
    if (captureFlow.value?.id !== flowId || !props.show || activeTab.value !== 'capture')
      return
    captureFlow.value = { ...captureFlow.value, completed: true, result: data.data }
    startCaptureCheck()
  }
  catch (e: any) {
    if (e.response?.data?.code === 'DUPLICATE_CAPTURE_ACCOUNT') {
      stopCaptureCheck()
      captureFlow.value = null
    }
    captureError.value = e.response?.data?.error || e.message || (props.editData ? '更新账号失败' : '添加账号失败')
  }
  finally {
    captureCompleting.value = false
  }
}

function openCaptureHelp() {
  captureHelpMode.value = localStorage.getItem(CAPTURE_SUCCESS_STORAGE_KEY) === '1' ? 'daily' : 'first'
  showCaptureHelp.value = true
}

async function copyCaptureValue(field: 'host' | 'port') {
  const host = captureFlow.value?.publicInfo.host || ''
  const port = captureFlow.value?.publicInfo.mitmPort || 0
  if (!host || !port)
    return
  const value = field === 'host' ? host : String(port)
  try {
    let copied = false
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value)
        copied = true
      }
      catch {}
    }
    if (!copied) {
      const textarea = document.createElement('textarea')
      textarea.value = value
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      copied = document.execCommand('copy')
      textarea.remove()
    }
    if (!copied)
      throw new Error('copy failed')
    captureCopiedField.value = field
    setTimeout(() => {
      if (captureCopiedField.value === field)
        captureCopiedField.value = ''
    }, 1800)
  }
  catch {
    captureError.value = '复制失败，请手动填写代理地址和端口'
  }
}

function shouldRefreshWxQr() {
  return !!wxLoginStore.qrCreatedAt
    && (wxLoginStore.status === 'qr_ready' || wxLoginStore.status === 'confirming')
    && Date.now() - wxLoginStore.qrCreatedAt > QR_AUTO_REFRESH_MS
}

async function loadWxQRCode() {
  if (activeTab.value !== 'wx' || wxLoginStore.isLoading)
    return
  stopWxCheck()
  wxLoginStore.resetState()
  const success = await wxLoginStore.getQRCode()
  if (success)
    startWxCheck()
}

async function addAccount(data: any, isCurrent = () => true) {
  const generation = ++accountSaveGeneration
  const canUpdate = () => generation === accountSaveGeneration && isCurrent()
  loading.value = true
  errorMessage.value = ''
  try {
    const res = await api.post('/api/accounts', data)
    if (!canUpdate())
      return
    if (res.data.ok) {
      emit('saved')
      close()
    }
    else {
      errorMessage.value = `保存失败: ${res.data.error}`
    }
  }
  catch (e: any) {
    if (canUpdate())
      errorMessage.value = `保存失败: ${e.response?.data?.error || e.message}`
  }
  finally {
    if (generation === accountSaveGeneration)
      loading.value = false
  }
}

async function submitManual() {
  errorMessage.value = ''
  if (!form.code) {
    errorMessage.value = '请输入 Code'
    return
  }

  const parsedInput = parseManualLoginInput(form.code)
  let code = parsedInput.code
  if (!code) {
    errorMessage.value = '请输入有效 Code 或官方 WebSocket URL'
    return
  }
  if (!parsedInput.gatewayUrl) {
    const match = code.match(CODE_QUERY_RE)
    if (match && match[1])
      code = decodeURIComponent(match[1])
  }
  form.code = code
  if (parsedInput.platform)
    form.platform = parsedInput.platform

  let payload: any = {}
  if (props.editData) {
    const onlyNameChanged = !parsedInput.gatewayUrl
      && form.name !== props.editData.name
      && form.code === (props.editData.code || '')
      && form.platform === (props.editData.platform || 'qq')

    if (onlyNameChanged) {
      payload = { id: props.editData.id, name: form.name }
    }
    else {
      payload = {
        id: props.editData.id,
        name: form.name,
        code,
        platform: form.platform,
        loginType: 'manual',
        ...(parsedInput.gatewayUrl ? { gatewayUrl: parsedInput.gatewayUrl } : {}),
      }
    }
  }
  else {
    payload = {
      name: form.name,
      code,
      platform: form.platform,
      loginType: 'manual',
      ...(parsedInput.gatewayUrl ? { gatewayUrl: parsedInput.gatewayUrl } : {}),
    }
  }

  await addAccount(payload)
}

/**
 * YYB 获取 Code 功能
 * 从YYB系统获取微信登录Code并自动添加账号
 */
async function getYYBCode() {
  yybError.value = ''
  yybLoading.value = true

  try {
    // 调用YYB API获取code
    const code = await getCodeFromYYB(DEFAULT_YYB_PARAMS)

    // 只填充code到输入框，让用户手动点击确定按钮提交
    form.code = code
    yybCode.value = code
  }
  catch (error: any) {
    yybError.value = error.message || 'YYB获取失败'
  }
  finally {
    yybLoading.value = false
  }
}

/**
 * 重置YYB状态
 */
function resetYYBState() {
  yybLoading.value = false
  yybError.value = ''
  yybAccountName.value = 'BUGDey'
  yybCode.value = ''
}

const wxQrImageSrc = computed(() => {
  if (!wxLoginStore.qrCode)
    return ''
  if (wxLoginStore.qrCode.startsWith('data:'))
    return wxLoginStore.qrCode
  if (wxLoginStore.qrCode.startsWith('http'))
    return wxLoginStore.qrCode
  return `data:image/png;base64,${wxLoginStore.qrCode}`
})

function close() {
  if (captureFlow.value?.completed)
    emit('saved')
  stopWxCheck()
  void cancelQqTask()
  stopCaptureCheck()
  void cancelCaptureSession()
  wxLoginStore.resetState()
  resetYYBState()
  showCaptureHelp.value = false
  emit('close')
}

watch(() => props.show, (newVal) => {
  if (newVal) {
    errorMessage.value = ''
    captureError.value = ''
    captureCopiedField.value = ''
    captureAccountName.value = props.editData?.name || ''
    capturePlatform.value = props.editData?.platform === 'wx' ? 'wx' : 'qq'
    captureHelpMode.value = localStorage.getItem(CAPTURE_SUCCESS_STORAGE_KEY) === '1' ? 'daily' : 'first'
    void loginFeatureFlags.load()
    void loadCaptureConfig()
    void loadQqCapability()
    void loadYybCapability()
    if (props.editData) {
      activeTab.value = 'manual'
      form.name = props.editData.name || ''
      form.code = props.editData.code || ''
      form.platform = props.editData.platform || 'qq'
      wxAccountName.value = props.editData.name || ''
      qqAccountName.value = props.editData.name || ''
    }
    else {
      activeTab.value = 'manual'
      form.name = ''
      form.code = ''
      form.platform = 'qq'
      wxAccountName.value = ''
      qqAccountName.value = ''
    }
  }
  else {
    stopWxCheck()
    void cancelQqTask()
    stopCaptureCheck()
    void cancelCaptureSession()
    wxLoginStore.resetState()
  }
})

watch(activeTab, (tab) => {
  if (tab === 'har' && !loginFeatureFlags.harLogin) {
    activeTab.value = 'manual'
    return
  }
  if (tab === 'capture' && !captureEnabled.value) {
    activeTab.value = 'manual'
    return
  }
  if (tab === 'yyb' && !yybEnabled.value) {
    activeTab.value = 'manual'
    return
  }
  if (tab === 'qq' && !qqEnabled.value) {
    activeTab.value = 'manual'
    return
  }
  if (tab === 'wx')
    loadWxQRCode()
  if (tab === 'qq' && qqReady.value && !qqTaskId.value)
    void startQqLogin()
  if (tab !== 'qq')
    void cancelQqTask()
  if (tab !== 'capture')
    void cancelCaptureSession()
})
const helpSurface = ref<HTMLElement | null>(null)
useModalFocus(() => showCaptureHelp.value, helpSurface, () => {
  showCaptureHelp.value = false
})
const modalSurface = ref<HTMLElement | null>(null)
const modalId = useId()
useModalFocus(() => props.show, modalSurface, close)
</script>

<template>
  <!-- 统一挂载到 body：设置页的卡片容器带 transform / overflow，
       fixed 定位会被降级成局部定位，遮罩只能盖住卡片那一片。 -->
  <Teleport to="body">
    <div v-if="show" class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50">
      <div ref="modalSurface" role="dialog" aria-modal="true" :aria-labelledby="`${modalId}-title`" tabindex="-1" class="modal-glass max-h-[90vh] max-w-md w-full overflow-hidden rounded-lg shadow-xl">
        <div class="flex items-center justify-between border-b p-4" :style="{ borderColor: 'color-mix(in srgb, var(--theme-text) 10%, transparent)' }">
          <h3 :id="`${modalId}-title`" class="text-lg font-semibold" :style="{ color: 'var(--theme-text)' }">
            {{ editData ? '编辑账号' : '添加账号' }}
          </h3>
          <BaseButton variant="ghost" aria-label="关闭弹窗" class="!p-1" @click="close">
            <div class="i-carbon-close text-xl" :style="{ color: 'var(--theme-text)' }" />
          </BaseButton>
        </div>

        <div class="max-h-[calc(90vh-80px)] overflow-y-auto p-4">
          <div v-if="errorMessage" class="mb-4 rounded p-3 text-sm" :style="{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }">
            {{ errorMessage }}
          </div>

          <div class="mb-4 flex flex-wrap border-b" :style="{ borderColor: 'color-mix(in srgb, var(--theme-text) 10%, transparent)' }">
            <button
              v-if="qqEnabled"
              class="flex-1 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'qq' ? 'border-b-2' : 'opacity-60'"
              :style="{ color: activeTab === 'qq' ? 'var(--theme-primary)' : 'var(--theme-text)', borderColor: 'var(--theme-primary)' }"
              @click="activeTab = 'qq'"
            >
              QQ 扫码
            </button>
            <button
              class="flex-1 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'manual' ? 'border-b-2' : 'opacity-60'"
              :style="{
                color: activeTab === 'manual' ? 'var(--theme-primary)' : 'var(--theme-text)',
                borderColor: 'var(--theme-primary)',
              }"
              @click="activeTab = 'manual'"
            >
              手动填码
            </button>
            <button
              v-if="yybEnabled"
              class="flex-1 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'yyb' ? 'border-b-2' : 'opacity-60'"
              :style="{
                color: activeTab === 'yyb' ? 'var(--theme-primary)' : 'var(--theme-text)',
                borderColor: 'var(--theme-primary)',
              }"
              @click="activeTab = 'yyb'"
            >
              YYB获取
            </button>
            <button
              class="flex-1 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'wx' ? 'border-b-2' : 'opacity-60'"
              :style="{
                color: activeTab === 'wx' ? 'var(--theme-primary)' : 'var(--theme-text)',
                borderColor: 'var(--theme-primary)',
              }"
              @click="activeTab = 'wx'"
            >
              微信扫码
            </button>
            <button
              v-if="captureEnabled"
              class="flex-1 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'capture' ? 'border-b-2' : 'opacity-60'"
              :style="{
                color: activeTab === 'capture' ? 'var(--theme-primary)' : 'var(--theme-text)',
                borderColor: 'var(--theme-primary)',
              }"
              @click="activeTab = 'capture'"
            >
              抓包登录
            </button>
            <button
              v-if="loginFeatureFlags.harLogin"
              class="flex-1 whitespace-nowrap px-2 py-2 text-center text-sm font-medium transition-colors"
              :class="activeTab === 'har' ? 'border-b-2' : 'opacity-60'"
              :style="{ color: activeTab === 'har' ? 'var(--theme-primary)' : 'var(--theme-text)', borderColor: 'var(--theme-primary)' }"
              @click="activeTab = 'har'"
            >
              HAR 登录
            </button>
          </div>

          <HarLoginPanel
            v-if="activeTab === 'har' && loginFeatureFlags.harLogin"
            :key="String(editData?.id || 'new')"
            :account-id="editData?.id"
            :account-name="editData?.name"
            :enabled="loginFeatureFlags.harLogin"
            :saving="loading || harChecking"
            @save="submitHar"
          />

          <div v-if="activeTab === 'qq'" class="space-y-4">
            <div
              v-if="!qqReady"
              class="rounded-lg p-4 text-sm space-y-3"
              :style="{ background: 'color-mix(in srgb, var(--theme-bg) 88%, var(--theme-text))', color: 'var(--theme-text)' }"
            >
              <p class="font-medium">
                扫码服务还没准备好
              </p>
              <ul v-if="qqReasons.length" class="list-disc pl-5 opacity-80 space-y-1">
                <li v-for="reason in qqReasons" :key="reason">
                  {{ reason }}
                </li>
              </ul>
              <p v-else class="opacity-80">
                启动器写了开关，但面板没有读到 NapCat Token。
              </p>
              <p class="opacity-80">
                QQ 扫码需要在启动器里选「2) 启动 QQ 扫码版」，它会顺手拉起 NapCat 并写好 Token。
              </p>
              <p class="opacity-80">
                如果你已经启动过、只是面板单独重启了，点下面的按钮重新检测。
              </p>
              <BaseButton variant="secondary" size="sm" :loading="qqCapabilityLoading" @click="retryQqCapability">
                重新检测
              </BaseButton>
            </div>
            <template v-else>
              <BaseInput v-model="qqAccountName" label="账号备注（可选）" placeholder="留空则使用默认账号名" />
              <div class="flex flex-col items-center justify-center py-4 space-y-4">
                <div
                  v-if="qqQrImage"
                  class="border rounded-lg bg-white p-2 transition-opacity"
                  :class="qqLoading ? 'cursor-wait opacity-60' : 'cursor-pointer hover:opacity-80'"
                  title="点击刷新二维码"
                  role="button"
                  tabindex="0"
                  @click="!qqLoading && startQqLogin()"
                  @keydown.enter.prevent="!qqLoading && startQqLogin()"
                  @keydown.space.prevent="!qqLoading && startQqLogin()"
                >
                  <img :src="qqQrImage" class="h-48 w-48">
                </div>
                <div v-else class="h-48 w-48 flex items-center justify-center rounded-lg" :style="{ background: 'color-mix(in srgb, var(--theme-bg) 90%, var(--theme-text))' }">
                  <div v-if="qqLoading" i-svg-spinners-90-ring-with-bg class="text-3xl" :style="{ color: 'var(--theme-primary)' }" />
                  <span v-else class="text-sm" :style="{ color: 'var(--theme-text)' }">正在获取二维码…</span>
                </div>
                <p class="text-center text-sm" :style="{ color: 'var(--theme-text)' }">
                  {{ qqStatus }}
                </p>
                <p v-if="qqError" class="text-center text-sm text-red-600">
                  {{ qqError }}
                </p>
              </div>
              <div class="text-center text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
                扫码成功后会自动获取 Code，并退出临时 NapCat QQ 会话
              </div>
            </template>
          </div>

          <div v-if="activeTab === 'wx'" class="space-y-4">
            <BaseInput
              v-model="wxAccountName"
              label="账号备注（可选）"
              placeholder="留空则使用微信昵称"
            />

            <div class="flex flex-col items-center justify-center py-4 space-y-4">
              <div
                v-if="wxQrImageSrc"
                class="border rounded-lg p-2"
                :style="{ borderColor: 'color-mix(in srgb, var(--theme-text) 20%, transparent)', background: '#fff' }"
              >
                <img :src="wxQrImageSrc" class="h-48 w-48">
              </div>
              <div
                v-else
                class="h-48 w-48 flex cursor-pointer items-center justify-center rounded-lg transition-opacity hover:opacity-80"
                :style="{ background: 'color-mix(in srgb, var(--theme-bg) 90%, var(--theme-text))' }"
                role="button"
                tabindex="0"
                @click="loadWxQRCode"
                @keydown.enter.prevent="loadWxQRCode"
                @keydown.space.prevent="loadWxQRCode"
              >
                <div v-if="wxLoginStore.isLoading" i-svg-spinners-90-ring-with-bg class="text-3xl" :style="{ color: 'var(--theme-primary)' }" />
                <span v-else class="text-sm" :style="{ color: 'var(--theme-text)' }">点击获取二维码</span>
              </div>

              <p class="text-center text-sm" :style="{ color: 'var(--theme-text)' }">
                {{ wxLoginStore.statusMessage }}
              </p>

              <p v-if="wxLoginStore.errorMessage" class="text-center text-sm text-red-600">
                {{ wxLoginStore.errorMessage }}
              </p>

              <BaseButton variant="secondary" size="sm" :loading="wxLoginStore.isLoading" @click="loadWxQRCode">
                {{ wxLoginStore.qrCode ? '刷新二维码' : '获取二维码' }}
              </BaseButton>
            </div>

            <div class="text-center text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
              使用微信扫描二维码登录，成功后会自动添加账号
            </div>
          </div>

          <div v-if="activeTab === 'capture'" class="space-y-4">
            <BaseInput
              v-model="captureAccountName"
              label="账号备注（可选）"
              placeholder="留空则使用默认账号名"
              :disabled="!!captureFlow"
            />

            <div class="flex flex-col gap-1.5">
              <label class="text-sm font-medium" :style="{ color: 'var(--theme-text)' }">平台</label>
              <div class="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  class="h-9 rounded-lg px-3 text-sm transition-colors"
                  :class="capturePlatform === 'qq' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                  :style="capturePlatform === 'qq' ? { background: 'var(--theme-gradient)' } : {}"
                  :disabled="!!captureFlow"
                  @click="capturePlatform = 'qq'"
                >
                  QQ 小程序
                </button>
                <button
                  type="button"
                  class="h-9 rounded-lg px-3 text-sm transition-colors"
                  :class="capturePlatform === 'wx' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                  :style="capturePlatform === 'wx' ? { background: 'var(--theme-gradient)' } : {}"
                  :disabled="!!captureFlow"
                  @click="capturePlatform = 'wx'"
                >
                  微信小程序
                </button>
              </div>
            </div>

            <button
              v-if="!captureFlow"
              type="button"
              class="h-11 w-full flex items-center justify-between border border-gray-200 rounded-lg px-3 text-left text-sm dark:border-gray-700"
              :style="{ color: 'var(--theme-text)' }"
              @click="openCaptureHelp"
            >
              <span class="flex items-center gap-2">
                <span class="i-carbon-help" :style="{ color: 'var(--theme-primary)' }" />
                使用说明
              </span>
              <span class="i-carbon-chevron-right opacity-60" />
            </button>

            <div v-if="captureError" class="rounded-lg bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-300">
              {{ captureError }}
            </div>

            <div v-if="!captureFlow" class="flex flex-col items-center gap-3 py-4">
              <div class="h-16 w-16 flex items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800">
                <div class="i-carbon-data-connected text-3xl" :style="{ color: 'var(--theme-primary)' }" />
              </div>
              <BaseButton variant="primary" :loading="captureLoading" @click="startCaptureSession">
                开始抓取
              </BaseButton>
            </div>

            <template v-else>
              <div class="rounded-lg px-3 py-3 text-sm" style="background-color: color-mix(in srgb, var(--theme-primary) 10%, transparent); color: var(--theme-text);">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <div class="text-xs opacity-60">
                      当前步骤
                    </div>
                    <div class="mt-1 break-words font-semibold">
                      {{ captureCurrentStep }}
                    </div>
                    <div class="mt-1 break-words text-xs opacity-70">
                      下一步：{{ captureNextStep }}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="h-8 w-8 flex flex-none items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
                    title="使用说明"
                    @click="openCaptureHelp"
                  >
                    <span class="i-carbon-help text-lg" />
                  </button>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2 text-sm">
                <div class="min-w-0 flex items-center justify-between gap-1 border border-gray-200 rounded-lg px-3 py-3 dark:border-gray-700">
                  <div class="min-w-0">
                    <div class="text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
                      代理服务器
                    </div>
                    <div class="mt-1 break-all font-semibold" :style="{ color: 'var(--theme-text)' }">
                      {{ captureFlow.publicInfo.host || '-' }}
                    </div>
                  </div>
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    :title="captureCopiedField === 'host' ? '已复制' : '复制代理服务器'"
                    class="flex-none !px-2"
                    @click="copyCaptureValue('host')"
                  >
                    <span :class="captureCopiedField === 'host' ? 'i-carbon-checkmark text-green-600' : 'i-carbon-copy'" />
                  </BaseButton>
                </div>
                <div class="min-w-0 flex items-center justify-between gap-1 border border-gray-200 rounded-lg px-3 py-3 dark:border-gray-700">
                  <div class="min-w-0">
                    <div class="text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
                      代理端口
                    </div>
                    <div class="mt-1 font-semibold" :style="{ color: 'var(--theme-text)' }">
                      {{ captureFlow.publicInfo.mitmPort || '-' }}
                    </div>
                  </div>
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    :title="captureCopiedField === 'port' ? '已复制' : '复制代理端口'"
                    class="flex-none !px-2"
                    @click="copyCaptureValue('port')"
                  >
                    <span :class="captureCopiedField === 'port' ? 'i-carbon-checkmark text-green-600' : 'i-carbon-copy'" />
                  </BaseButton>
                </div>
              </div>

              <div v-if="captureFlow.publicInfo.showAllAddresses !== false && captureFlow.publicInfo.addresses?.length > 1" class="border border-gray-200 rounded-lg p-3 text-sm dark:border-gray-700">
                <div class="mb-2 text-xs opacity-60" :style="{ color: 'var(--theme-text)' }">
                  全部可用地址（按当前网络环境选择，代理端口相同）
                </div>
                <div class="space-y-1.5">
                  <div
                    v-for="item in captureFlow.publicInfo.addresses"
                    :key="item.address"
                    class="flex items-center justify-between gap-2"
                  >
                    <span class="min-w-0 break-all text-xs font-mono" :style="{ color: 'var(--theme-text)' }">
                      {{ item.address }}:{{ item.port || captureFlow.publicInfo.mitmPort }}
                    </span>
                    <span
                      class="flex-none rounded px-1.5 py-0.5 text-[10px] font-medium"
                      :style="{
                        color: item.kind === 'tailscale' ? '#0ea5e9' : item.kind === 'lan' ? '#10b981' : 'var(--theme-text)',
                        background: 'color-mix(in srgb, currentColor 10%, transparent)',
                      }"
                    >
                      {{ item.kind === 'tailscale' ? 'Tailscale' : item.kind === 'lan' ? '局域网' : '其他' }}
                    </span>
                  </div>
                </div>
              </div>

              <div class="rounded-lg bg-gray-50 p-3 text-sm dark:bg-gray-800">
                <div class="flex items-center justify-between gap-3">
                  <span :style="{ color: 'var(--theme-text)' }">Code</span>
                  <span :class="captureFlow.codeCaptured ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400'">
                    {{ captureFlow.codeCaptured ? '已获取' : '等待中' }}
                  </span>
                </div>
                <div v-if="captureFlow.platform === 'qq'" class="mt-2 flex items-center justify-between gap-3">
                  <span :style="{ color: 'var(--theme-text)' }">好友 GID</span>
                  <span :style="{ color: 'var(--theme-primary)' }">{{ captureFlow.friendCount }} 个</span>
                </div>
                <div class="mt-2 flex items-center justify-between gap-3">
                  <span :style="{ color: 'var(--theme-text)' }">剩余时间</span>
                  <span :style="{ color: 'var(--theme-text)' }">{{ captureFlow.publicInfo.remainingSec }} 秒</span>
                </div>
              </div>

              <div class="modal-glass sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 border-t border-gray-200 px-4 py-3 -mx-4 dark:border-gray-700">
                <BaseButton
                  variant="secondary"
                  size="sm"
                  :href="captureFlow.publicInfo.certificateUrl"
                >
                  <span class="i-carbon-certificate" />
                  打开证书
                </BaseButton>
                <BaseButton variant="outline" size="sm" @click="captureFlow.completed ? close() : cancelCaptureSession()">
                  {{ captureFlow.completed ? '关闭结果' : '取消抓取' }}
                </BaseButton>
                <BaseButton
                  v-if="captureFlow.codeCaptured && !captureFlow.completed"
                  variant="primary"
                  size="sm"
                  :loading="captureCompleting"
                  @click="completeCaptureAccount"
                >
                  {{ editData ? '立即更新' : '立即添加' }}
                </BaseButton>
              </div>
            </template>
          </div>

          <div v-if="activeTab === 'manual'" class="space-y-4">
            <BaseInput
              v-model="form.name"
              label="账号备注（可选）"
              placeholder="留空则使用默认账号名"
            />

            <BaseTextarea
              v-model="form.code"
              label="Code"
              placeholder="请输入登录 Code"
              :rows="3"
            />

            <div v-if="!editData" class="flex gap-4">
              <label class="flex cursor-pointer items-center gap-2">
                <input
                  v-model="form.platform"
                  type="radio"
                  value="qq"
                  class="h-4 w-4"
                  :style="{ accentColor: 'var(--theme-primary)' }"
                >
                <span class="text-sm" :style="{ color: 'var(--theme-text)' }">QQ 小程序</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2">
                <input
                  v-model="form.platform"
                  type="radio"
                  value="wx"
                  class="h-4 w-4"
                  :style="{ accentColor: 'var(--theme-primary)' }"
                >
                <span class="text-sm" :style="{ color: 'var(--theme-text)' }">微信小程序</span>
              </label>
            </div>

            <div class="flex justify-end gap-2 pt-4">
              <BaseButton variant="outline" @click="close">
                取消
              </BaseButton>
              <BaseButton variant="primary" :loading="loading" @click="submitManual">
                {{ editData ? '保存' : '添加' }}
              </BaseButton>
            </div>
          </div>

          <div v-if="activeTab === 'yyb'" class="space-y-4">
            <BaseInput
              v-model="form.name"
              label="账号备注（可选）"
              placeholder="默认：BUGDey"
            />

            <BaseTextarea
              v-model="form.code"
              label="Code"
              placeholder="点击下方按钮获取Code"
              :rows="3"
            />

            <div v-if="errorMessage" class="text-sm text-red-600">
              {{ errorMessage }}
            </div>

            <div class="flex justify-end gap-2 pt-4">
              <BaseButton variant="outline" @click="close">
                取消
              </BaseButton>
              <BaseButton
                variant="outline"
                :loading="yybLoading"
                @click="getYYBCode"
              >
                获取Code
              </BaseButton>
              <BaseButton
                variant="primary"
                :loading="loading"
                @click="submitManual"
              >
                保存
              </BaseButton>
            </div>
          </div>
        </div>
      </div>

      <div
        v-if="showCaptureHelp"
        class="fixed inset-0 z-[10001] flex items-end justify-center bg-black/50 md:items-center"
        @click.self="showCaptureHelp = false"
      >
        <div ref="helpSurface" role="dialog" aria-modal="true" aria-label="抓包登录使用说明" tabindex="-1" class="modal-glass max-h-[78vh] max-w-md w-full flex flex-col overflow-hidden rounded-t-lg shadow-2xl md:rounded-lg">
          <div class="h-14 flex flex-none items-center justify-between border-b border-gray-200 px-4 dark:border-gray-700">
            <h4 class="text-base font-semibold" :style="{ color: 'var(--theme-text)' }">
              抓包登录使用说明
            </h4>
            <BaseButton variant="ghost" class="!h-9 !w-9 !p-0" title="关闭使用说明" @click="showCaptureHelp = false">
              <span class="i-carbon-close text-lg" />
            </BaseButton>
          </div>

          <div class="flex-1 overflow-y-auto p-4">
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="h-9 rounded-lg px-3 text-sm transition-colors"
                :class="captureHelpMode === 'first' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                :style="captureHelpMode === 'first' ? { background: 'var(--theme-gradient)' } : {}"
                @click="captureHelpMode = 'first'"
              >
                首次使用
              </button>
              <button
                type="button"
                class="h-9 rounded-lg px-3 text-sm transition-colors"
                :class="captureHelpMode === 'daily' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                :style="captureHelpMode === 'daily' ? { background: 'var(--theme-gradient)' } : {}"
                @click="captureHelpMode = 'daily'"
              >
                已装证书
              </button>
            </div>

            <div class="mt-4 divide-y divide-gray-200 dark:divide-gray-700">
              <div v-for="(step, index) in captureHelpSteps" :key="step" class="flex items-start gap-3 py-3 first:pt-0">
                <span class="h-6 w-6 flex flex-none items-center justify-center rounded-full text-xs text-white font-semibold" :style="{ background: 'var(--theme-primary)' }">
                  {{ index + 1 }}
                </span>
                <span class="min-w-0 break-words text-sm leading-6" :style="{ color: 'var(--theme-text)' }">
                  {{ step }}
                </span>
              </div>
            </div>

            <template v-if="captureHelpMode === 'first'">
              <div class="mt-3 border-t border-gray-200 pt-4 dark:border-gray-700">
                <div class="mb-3 text-sm font-semibold" :style="{ color: 'var(--theme-text)' }">
                  证书安装帮助
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    class="h-9 rounded-lg px-3 text-sm transition-colors"
                    :class="captureHelpDevice === 'ios' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                    :style="captureHelpDevice === 'ios' ? { background: 'var(--theme-gradient)' } : {}"
                    @click="captureHelpDevice = 'ios'"
                  >
                    iPhone / iPad
                  </button>
                  <button
                    type="button"
                    class="h-9 rounded-lg px-3 text-sm transition-colors"
                    :class="captureHelpDevice === 'android' ? 'text-white' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'"
                    :style="captureHelpDevice === 'android' ? { background: 'var(--theme-gradient)' } : {}"
                    @click="captureHelpDevice = 'android'"
                  >
                    Android
                  </button>
                </div>
                <div class="mt-3 space-y-2">
                  <div v-for="(step, index) in captureDeviceSteps" :key="step" class="flex items-start gap-2 text-xs leading-5" :style="{ color: 'var(--theme-text)' }">
                    <span class="flex-none opacity-60">{{ index + 1 }}.</span>
                    <span class="break-words">{{ step }}</span>
                  </div>
                </div>
              </div>
            </template>

            <div class="mt-4 rounded-lg bg-amber-50 px-3 py-3 text-xs text-amber-800 leading-5 dark:bg-amber-900/20 dark:text-amber-200">
              <div>每次任务的代理端口可能变化，请以当前页面显示为准。</div>
              <div class="mt-1">
                服务端会自动释放代理，但账号完成后仍需在手机上手动关闭 Wi-Fi 代理。
              </div>
              <div v-if="capturePlatform === 'wx'" class="mt-1">
                微信抓取成功后无法继续进入农场属于正常现象。
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
