import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { createAccountPanelSession } from '@/utils/account-panel-session'
import { useAccountStore } from './account'
import { useStatusStore } from './status'

type DisplayInt = string | number

export interface FarmInteractionItem {
  itemId: string
  name: string
  image?: string
  description: string
  targetKind: 'farm' | 'land'
  count: DisplayInt
  usable: boolean
  selfUsable: boolean
  friendUsable: boolean
  unsupportedReason: string
  nearestExpireTime: DisplayInt
}

export interface FarmInteractionItemData {
  hostGid: string
  isSelf: boolean
  ownerName: string
  items: FarmInteractionItem[]
  active: { itemId: string, itemName: string, image?: string, visitorGid: string, occurredAt: DisplayInt, expiresAt: DisplayInt, phase: DisplayInt, cleanable: boolean, reason?: string }[]
  lands: { landId: string, plantId: DisplayInt, name: string, phase: DisplayInt, eligibleItemIds: string[] }[]
  clearableItemIds: string[]
  limits: { maxCountPerAction: number, maxLandIds: number, friendClearAllowed: boolean, automaticClear: boolean }
  serverValidationRequired: boolean
}

export const useFarmInteractionItemsStore = defineStore('farm-interaction-items', () => {
  const account = useAccountStore()
  const status = useStatusStore()
  const targetGid = ref('')
  const previousTargets = new Map<string, string>()
  const session = createAccountPanelSession<FarmInteractionItemData>('/api/farm-items', {
    accountId: () => String(account.currentAccountId || ''),
    online: () => !!account.currentAccount?.running && account.currentAccount.online !== false
      && (status.currentStatusReady ? status.status?.connection?.connected === true : account.currentAccount.online === true),
  })
  watch(session.accountId, (id, oldId) => {
    if (oldId)
      previousTargets.set(oldId, targetGid.value)
    targetGid.value = previousTargets.get(id) || ''
  }, { flush: 'sync' })

  async function loadTarget(gid = targetGid.value) {
    const target = String(gid).trim()
    if (target && !/^[1-9]\d*$/.test(target)) {
      session.error.value = '请输入有效的好友 GID。'
      return false
    }
    if (session.loading.value || session.saving.value)
      return false
    if (target !== targetGid.value) {
      if (session.outcomeUnknown.value || session.needsRefresh.value) {
        session.error.value = '请先刷新当前农场，核对上次操作结果后再切换目标。'
        return false
      }
      session.reset()
      targetGid.value = target
    }
    return session.load(target ? { gid: target } : {})
  }

  function place(itemId: string, landId?: string) {
    const state = session.data.value
    const item = state?.items.find(row => String(row.itemId) === itemId)
    if (!state || !item || !item.usable || Number(item.count) <= 0
      || (state.isSelf ? !item.selfUsable : !item.friendUsable) || String(item.itemId) === '6001') {
      return Promise.resolve(null)
    }
    if (item.targetKind === 'land' && (!landId || !state.lands.some(land => String(land.landId) === landId
      && land.eligibleItemIds.map(String).includes(itemId)))) {
      return Promise.resolve(null)
    }
    const body: Record<string, unknown> = { itemId, gid: state.hostGid }
    if (item.targetKind === 'land')
      body.landId = landId
    return session.write('place', body)
  }

  function clear(itemIds: string[]) {
    const state = session.data.value
    const selected = [...new Set(itemIds)]
    if (!state?.isSelf || !selected.length || selected.some(id => !state.clearableItemIds.map(String).includes(id)
      || !state.active.some(event => String(event.itemId) === id && event.cleanable))) {
      return Promise.resolve(null)
    }
    return session.write('clear', { gid: state.hostGid, itemIds: selected })
  }

  return { ...session, targetGid, loadTarget, place, clear }
})
