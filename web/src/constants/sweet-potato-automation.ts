export interface SweetPotatoAutomationConfig {
  enabled: boolean
  commissionIntervalHours: number
  compareAt10: boolean
  compareAtNight: boolean
  sellTime: string
  minFriendPriceDiff: number
  keepCount: number
  /** null uses the default priority; [] disables every exchange item. */
  exchangePriority: number[] | null
}

export function createDefaultSweetPotatoAutomation(): SweetPotatoAutomationConfig {
  return { enabled: true, commissionIntervalHours: 6, compareAt10: false, compareAtNight: false, sellTime: '23:00', minFriendPriceDiff: 1, keepCount: 0, exchangePriority: null }
}

export const DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY = [1, 2, 6, 7, 8, 9, 5, 10, 4, 3]

// IDs and names from the official maple-market-20261125 catalog.
export const SWEET_POTATO_GOODS = [
  { id: 1, name: '七彩花弦' },
  { id: 2, name: '福气金豆礼包' },
  { id: 3, name: '金币果' },
  { id: 4, name: '经验蘑菇' },
  { id: 5, name: '有机肥 1h' },
  { id: 6, name: '南瓜种子礼包' },
  { id: 7, name: '荷风种子礼包' },
  { id: 8, name: '千星种子礼包' },
  { id: 9, name: '萌宠种子礼包' },
  { id: 10, name: '化肥 1h' },
]
