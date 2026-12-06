import { defineStore } from 'pinia'
import { createAccountPanelSession } from '@/utils/account-panel-session'
import { useAccountStore } from './account'
import { useStatusStore } from './status'

export type DisplayInt = number | string

export interface CloseFriendPeer {
  gid: string
  name: string
  avatarUrl?: string
  level?: DisplayInt
  relationType?: number
  relationTypeName?: string
  relationLevel?: DisplayInt
  intimacy?: DisplayInt
  intimacyNext?: DisplayInt
  remark?: string
  stats?: { days: DisplayInt, stolenCrops: DisplayInt, farmTended: DisplayInt, itemInteractions: DisplayInt }
  status?: string | number
  unread?: boolean
  createdAt?: DisplayInt
  eventType?: number
  eventLabel?: string
}

export interface CloseFriendData {
  options: {
    relations: { type: number, name: string, verified: boolean, maxCount: DisplayInt, minIntimacy: DisplayInt }[]
    remarks: { relationType: number, relationName: string, options: string[] }[]
    levels: unknown[]
    dissolveCost?: { known: boolean, amount: DisplayInt | null, currencyId: DisplayInt | null, warning: string }
  }
  friends: { count: DisplayInt, friends: CloseFriendPeer[], page: number, total: DisplayInt } | null
  applications: { count: DisplayInt, applications: CloseFriendPeer[], unreadCount: DisplayInt, page: number, total: DisplayInt } | null
  candidates: { count: DisplayInt, candidates: CloseFriendPeer[] } | null
  interactions: { count: DisplayInt, interactions: CloseFriendPeer[], page: number, unread: DisplayInt } | null
  weeklies: { gid: string, uid: string, remaining: DisplayInt, limit: DisplayInt, gained: DisplayInt, periodStart: DisplayInt, periodEnd: DisplayInt, itemId: DisplayInt, limitSource?: string }[]
  weeklyErrors: { gid: string, error: string }[]
  friendsError?: string | null
  applicationsError?: string | null
  candidatesError?: string | null
  interactionsError?: string | null
  weeklyError?: string | null
  partialErrors: { section: string, gid?: string, message: string, code?: string }[]
  partial: boolean
  cached: boolean
  fetchedAt: DisplayInt
  capabilities: { cancel: boolean, [action: string]: boolean }
}

export const useCloseFriendStore = defineStore('close-friends', () => {
  const account = useAccountStore()
  const status = useStatusStore()
  const session = createAccountPanelSession<CloseFriendData>('/api/close-friends', {
    accountId: () => String(account.currentAccountId || ''),
    online: () => !!account.currentAccount?.running && account.currentAccount.online !== false
      && (status.currentStatusReady ? status.status?.connection?.connected === true : account.currentAccount.online === true),
    verifyRead: data => data.cached === false && !data.partial,
  })

  function peerAction(action: string, gid: string, extra: Record<string, unknown> = {}) {
    if (!/^[1-9]\d*$/.test(gid))
      return Promise.resolve(null)
    return session.write(action, { gid, ...extra })
  }

  function apply(gid: string, relationType: number) {
    if (!session.data.value?.options.relations.some(item => item.type === relationType && item.verified))
      return Promise.resolve(null)
    return peerAction('apply', gid, { relationType })
  }

  function remark(gid: string, value: string) {
    const friend = session.data.value?.friends?.friends.find(item => item.gid === gid)
    const choices = session.data.value?.options.remarks.find(item => item.relationType === friend?.relationType)?.options || []
    if (!friend || !choices.includes(value))
      return Promise.resolve(null)
    return peerAction('remark', gid, { remark: value })
  }

  function markApplicationsViewed() {
    const gids = session.data.value?.applications?.applications.filter(item => item.unread).map(item => item.gid) || []
    if (!gids.length)
      return Promise.resolve(null)
    return session.write('applications-viewed', { gids })
  }

  function markInteractionsViewed() {
    const interactions = session.data.value?.interactions
    if (!interactions)
      return Promise.resolve(null)
    return session.write('interactions-viewed', { page: interactions.page || 1 })
  }

  return {
    ...session,
    apply,
    accept: (gid: string) => peerAction('accept', gid),
    reject: (gid: string) => peerAction('reject', gid),
    dissolve: (gid: string) => peerAction('dissolve', gid),
    remark,
    claimReward: (gid: string) => peerAction('claim-reward', gid, { eventType: 1 }),
    markApplicationsViewed,
    markInteractionsViewed,
  }
})
