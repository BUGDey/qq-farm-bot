export interface PoolStatusEntry {
  shareKey?: string
  linkExpired?: boolean
  deadCount?: number
  status?: string
  visitClosed?: boolean
}

export type PoolLinkStatus = 'valid' | 'expired' | 'visit-closed'

/** 链接失效优先于拜访关闭；兼容旧接口的密钥和账号失败状态。 */
export function getPoolLinkStatus(entry: PoolStatusEntry): PoolLinkStatus {
  if (entry.linkExpired === true || !entry.shareKey || (entry.deadCount ?? 0) > 0 || entry.status === 'dead')
    return 'expired'
  if (entry.visitClosed === true)
    return 'visit-closed'
  return 'valid'
}
