import { defineStore } from 'pinia'
import { ref } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'

export interface BlacklistItem {
  gid: number
  name: string
  avatarUrl: string
}

export interface KnownFriendSettings {
  knownFriendGids: number[]
  knownFriendGidSyncCooldownSec: number
  friendsListCacheTtlSec: number
}

export interface KnownFriendGidImportResult {
  ok: boolean
  addedCount: number
  verifiedCount?: number
  unconfirmed?: boolean
  error?: string
}

export interface QqSyncDiagnostics {
  known: number
  eligible: number
  filtered: number
  attempted: number
  returned: number
  missing: number
  failedBatches: number
  pendingRetryCount: number
  pausedCount: number
  partial: boolean
  batches: Array<{ requested: number, returned: number, missing: number, error: string }>
}

export const useFriendStore = defineStore('friend', () => {
  const friends = ref<any[]>([])
  const qqSyncDiagnostics = ref<QqSyncDiagnostics | null>(null)
  const friendsError = ref('')
  const loading = ref(false)
  const dogInfoLoading = ref(false)
  const friendLands = ref<Record<string, any[]>>({})
  const friendLandsLoading = ref<Record<string, boolean>>({})
  const blacklist = ref<BlacklistItem[]>([])
  const interactRecords = ref<any[]>([])
  const interactLoading = ref(false)
  const interactError = ref('')
  const cheatAnalysis = ref<any | null>(null)
  const cheatLoading = ref(false)
  const cheatError = ref('')

  const knownFriendGids = ref<number[]>([])
  const knownFriendGidSyncCooldownSec = ref(600)
  const friendsListCacheTtlSec = ref(60)
  const knownFriendSettingsLoading = ref(false)
  const knownFriendSettingsSaving = ref(false)

  let friendsRequest = 0

  function clearFriendData() {
    friendsRequest++
    loading.value = false
    friends.value = []
    qqSyncDiagnostics.value = null
    friendsError.value = ''
    friendLands.value = {}
    friendLandsLoading.value = {}
    blacklist.value = []
    interactRecords.value = []
    interactError.value = ''
    cheatAnalysis.value = null
    cheatError.value = ''
    knownFriendGids.value = []
    knownFriendGidSyncCooldownSec.value = 600
    friendsListCacheTtlSec.value = 60
  }

  function isCurrentAccount(accountId: string) {
    const accountStore = useAccountStore()
    const currentId = String((accountStore.currentAccountId as { value?: string })?.value ?? accountStore.currentAccountId ?? '')
    return currentId === String(accountId)
  }

  function buildPlantSummaryFromDetail(lands: any[], summary: any) {
    let stealNum = 0
    let dryNum = 0
    let weedNum = 0
    let insectNum = 0

    const detailLands = Array.isArray(lands) ? lands : []
    if (detailLands.length > 0) {
      for (const land of detailLands) {
        if (!land || !land.unlocked)
          continue
        if (land.status === 'stealable')
          stealNum++
        if (land.needWater)
          dryNum++
        if (land.needWeed)
          weedNum++
        if (land.needBug)
          insectNum++
      }
    }
    else {
      stealNum = Array.isArray(summary?.stealable) ? summary.stealable.length : 0
      dryNum = Array.isArray(summary?.needWater) ? summary.needWater.length : 0
      weedNum = Array.isArray(summary?.needWeed) ? summary.needWeed.length : 0
      insectNum = Array.isArray(summary?.needBug) ? summary.needBug.length : 0
    }

    return {
      stealNum: Number(stealNum) || 0,
      dryNum: Number(dryNum) || 0,
      weedNum: Number(weedNum) || 0,
      insectNum: Number(insectNum) || 0,
    }
  }

  function syncFriendPlantSummary(friendId: string, lands: any[], summary: any) {
    const key = String(friendId)
    const idx = friends.value.findIndex(f => String(f?.gid || '') === key)
    if (idx < 0)
      return

    const nextPlant = buildPlantSummaryFromDetail(lands, summary)
    friends.value[idx] = {
      ...friends.value[idx],
      plant: nextPlant,
    }
  }

  async function fetchFriends(accountId: string, forceSync = false) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    const request = ++friendsRequest
    loading.value = true
    friendsError.value = ''
    try {
      const res = await api.get('/api/friends', {
        headers: { 'x-account-id': accountId },
        params: forceSync ? { forceSync: 'true' } : {},
        timeout: forceSync ? 190000 : 60000,
      })
      if (request !== friendsRequest || !isCurrentAccount(requestedId))
        return
      const payload = res.data.data
      qqSyncDiagnostics.value = res.data.qqSyncDiagnostics ?? payload?.qqSyncDiagnostics ?? null
      if (res.data.ok && payload?.failed !== true) {
        const list = Array.isArray(payload) ? payload : payload?.friends
        if (Array.isArray(list))
          friends.value = list
      }
      else {
        friendsError.value = res.data.error || payload?.error || '好友列表刷新失败，已保留上次数据'
      }
    }
    catch (error: any) {
      if (request === friendsRequest && isCurrentAccount(requestedId)) {
        friendsError.value = error?.response?.data?.error || error?.message || '好友列表刷新失败，已保留上次数据'
        if (error?.response?.data?.qqSyncDiagnostics)
          qqSyncDiagnostics.value = error.response.data.qqSyncDiagnostics
      }
    }
    finally {
      if (request === friendsRequest)
        loading.value = false
    }
  }

  async function fetchFriendsDogInfo(accountId: string) {
    if (!accountId)
      return { ok: false, error: '账号ID无效' }
    const requestedId = String(accountId)
    dogInfoLoading.value = true
    try {
      const res = await api.post('/api/friends/fetch-dog-info', {}, {
        headers: { 'x-account-id': accountId },
        timeout: 600000,
      })
      if (res.data.ok && Array.isArray(res.data.friends) && isCurrentAccount(requestedId)) {
        friends.value = res.data.friends
      }
      return {
        ok: !!res.data.ok,
        failCount: res.data.failCount || 0,
        blacklistCount: res.data.blacklistCount || 0,
        guardDogCount: res.data.guardDogCount || 0,
        // 网关繁忙时后台补数据会让路：把"还剩多少个"透出去，界面才能说清而不是报失败。
        deferredCount: Array.isArray(res.data.deferredGids) ? res.data.deferredGids.length : 0,
        retryMs: Number(res.data.retryMs) || 0,
        error: res.data.error || '',
      }
    }
    catch (e: any) {
      return {
        ok: false,
        error: e?.response?.data?.error || e?.message || '获取狗信息失败',
      }
    }
    finally {
      dogInfoLoading.value = false
    }
  }

  async function fetchFriendDogInfo(accountId: string, gid: string | number) {
    if (!accountId || !gid)
      return null
    try {
      const res = await api.get(`/api/friend/${gid}/dog`, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok)
        return res.data.data
    }
    catch {
      // ignore
    }
    return null
  }
  async function fetchInteractRecords(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    interactLoading.value = true
    interactError.value = ''

    try {
      const res = await api.get('/api/interact-records', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        interactRecords.value = Array.isArray(res.data.data) ? res.data.data : []
      }
      else {
        interactError.value = res.data.error || '加载访客记录失败'
      }
    }
    catch (error: any) {
      interactError.value = error?.response?.data?.error || error?.message || '加载访客记录失败'
    }
    finally {
      interactLoading.value = false
    }
  }

  /** 外挂检测：先拉一次最新访客记录（累积样本），再取行为分析结果 */
  async function fetchCheatAnalysis(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    cheatLoading.value = true
    cheatError.value = ''

    try {
      // 拉最新访客记录（getInteractRecords 内部会累积 72 小时样本），失败不阻塞分析
      try {
        await api.get('/api/interact-records', { headers: { 'x-account-id': accountId } })
      }
      catch { }

      const res = await api.get('/api/friend-cheat-analysis', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        cheatAnalysis.value = res.data.data
      }
      else {
        cheatError.value = res.data.error || '外挂检测失败'
      }
    }
    catch (error: any) {
      cheatError.value = error?.response?.data?.error || error?.message || '外挂检测失败'
    }
    finally {
      cheatLoading.value = false
    }
  }

  async function fetchBlacklist(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    try {
      const res = await api.get('/api/friend-blacklist', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        blacklist.value = res.data.data || []
      }
    }
    catch { /* ignore */ }
  }

  async function toggleBlacklist(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    const res = await api.post('/api/friend-blacklist/toggle', { gid }, {
      headers: { 'x-account-id': accountId },
    })
    if (res.data.ok) {
      blacklist.value = res.data.data || []
    }
  }

  async function deleteFriend(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    const res = await api.post(`/api/friend/${gid}/delete`, {}, {
      headers: { 'x-account-id': accountId },
    })
    if (!res.data?.ok)
      throw new Error(res.data?.error || '删除好友失败')
    // 本地同步移除，避免头像/昵称映射残留
    friends.value = friends.value.filter(f => Number(f?.gid) !== Number(gid))
  }

  async function fetchFriendLands(accountId: string, friendId: string) {
    if (!accountId || !friendId)
      return
    const requestedId = String(accountId)
    friendLandsLoading.value[friendId] = true
    try {
      const res = await api.get(`/api/friend/${friendId}/lands`, {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        const lands = res.data.data.lands || []
        const summary = res.data.data.summary || null
        friendLands.value[friendId] = lands
        syncFriendPlantSummary(friendId, lands, summary)
      }
    }
    finally {
      friendLandsLoading.value[friendId] = false
    }
  }

  async function operate(accountId: string, friendId: string, opType: string) {
    if (!accountId || !friendId)
      return { ok: false, message: '参数无效' }
    try {
      const res = await api.post(`/api/friend/${friendId}/op`, { opType }, {
        headers: { 'x-account-id': accountId },
      })
      const result = res.data?.data || res.data || {}
      // 只刷新受影响好友的土地：整套好友列表重拉在好友多时请求体大、串行耗时，
      // 容易被误判成接口超时（操作回包本身已带这次操作的结果）。
      await fetchFriendLands(accountId, friendId)
      return result
    }
    catch (e: any) {
      return { ok: false, message: e?.response?.data?.error || e?.message || '操作失败' }
    }
  }

  function applyKnownFriendSettings(data: KnownFriendSettings | null | undefined) {
    if (!data)
      return
    knownFriendGids.value = Array.isArray(data.knownFriendGids) ? data.knownFriendGids : []
    knownFriendGidSyncCooldownSec.value = Number.isFinite(data.knownFriendGidSyncCooldownSec)
      ? Math.max(30, Math.min(86400, data.knownFriendGidSyncCooldownSec))
      : 600
    friendsListCacheTtlSec.value = Number.isFinite(data.friendsListCacheTtlSec)
      ? Math.max(10, Math.min(86400, data.friendsListCacheTtlSec))
      : 60
  }

  async function fetchKnownFriendSettings(accountId: string) {
    if (!accountId)
      return
    const requestedId = String(accountId)
    knownFriendSettingsLoading.value = true
    try {
      const res = await api.get('/api/friend-known-gids', {
        headers: { 'x-account-id': accountId },
      })
      if (!isCurrentAccount(requestedId))
        return
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsLoading.value = false
    }
  }

  async function saveKnownFriendSettings(accountId: string, payload: Partial<KnownFriendSettings>) {
    if (!accountId)
      return
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids', payload, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function removeKnownFriendGid(accountId: string, gid: number) {
    if (!accountId || !gid)
      return
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/remove', { gid }, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function batchAddKnownFriendGids(accountId: string, gids: number[]): Promise<KnownFriendGidImportResult> {
    const requestedId = String(accountId || '')
    const uniqueGids = [...new Set((gids || []).map(Number).filter(gid => Number.isFinite(gid) && gid > 0))]
    if (!requestedId || uniqueGids.length === 0)
      return { ok: false, addedCount: 0, error: '请输入有效的 GID 列表' }
    if (knownFriendSettingsSaving.value)
      return { ok: false, addedCount: 0, error: '正在保存 GID，请等待本次操作完成' }
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/batch-add', { gids: uniqueGids }, {
        headers: { 'x-account-id': requestedId },
        timeout: 60000,
        skipErrorToast: true,
      })
      if (res.data.ok && isCurrentAccount(requestedId)) {
        applyKnownFriendSettings(res.data.data)
      }
      return {
        ok: res.data.ok === true,
        addedCount: Number(res.data.addedCount) || 0,
        error: res.data.ok === true ? '' : res.data.error || 'GID 导入失败',
      }
    }
    catch (error: any) {
      const status = Number(error?.response?.status) || 0
      if (status >= 400 && status < 500 && status !== 408)
        return { ok: false, addedCount: 0, error: error?.response?.data?.error || 'GID 导入失败' }
      // 写入可能已经完成：只读核对已保存列表，不自动重发导入。
      try {
        const check = await api.get('/api/friend-known-gids', {
          headers: { 'x-account-id': requestedId },
          timeout: 20000,
          skipErrorToast: true,
        })
        const data = check.data?.data
        if (check.data?.ok === true && Array.isArray(data?.knownFriendGids)) {
          if (isCurrentAccount(requestedId))
            applyKnownFriendSettings(data)
          const savedGids = new Set(data.knownFriendGids.map(Number))
          if (uniqueGids.every(gid => savedGids.has(gid)))
            return { ok: true, addedCount: 0, verifiedCount: uniqueGids.length }
        }
      }
      catch {
        // 无法取得可靠回执时保留输入，交由用户核对，不误报成功或重复提交。
      }
      return {
        ok: false,
        addedCount: 0,
        unconfirmed: true,
        error: '导入结果暂未确认，请刷新已导入的 GID 列表核对，勿重复提交',
      }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  async function removeUnsyncedKnownFriendGids(accountId: string, gids: number[]) {
    if (!accountId || !gids || gids.length === 0)
      return { ok: false, removedCount: 0 }
    knownFriendSettingsSaving.value = true
    try {
      const res = await api.post('/api/friend-known-gids/batch-remove', { gids }, {
        headers: { 'x-account-id': accountId },
      })
      if (res.data.ok) {
        applyKnownFriendSettings(res.data.data)
      }
      return { ok: res.data.ok, removedCount: res.data.removedCount || 0 }
    }
    finally {
      knownFriendSettingsSaving.value = false
    }
  }

  return {
    friends,
    qqSyncDiagnostics,
    friendsError,
    loading,
    dogInfoLoading,
    friendLands,
    friendLandsLoading,
    blacklist,
    interactRecords,
    interactLoading,
    interactError,
    cheatAnalysis,
    cheatLoading,
    cheatError,
    knownFriendGids,
    knownFriendGidSyncCooldownSec,
    friendsListCacheTtlSec,
    knownFriendSettingsLoading,
    knownFriendSettingsSaving,
    clearFriendData,
    fetchFriends,
    fetchFriendsDogInfo,
    fetchFriendDogInfo,
    fetchBlacklist,
    toggleBlacklist,
    deleteFriend,
    fetchInteractRecords,
    fetchCheatAnalysis,
    fetchFriendLands,
    operate,
    fetchKnownFriendSettings,
    saveKnownFriendSettings,
    removeKnownFriendGid,
    batchAddKnownFriendGids,
    removeUnsyncedKnownFriendGids,
  }
})
