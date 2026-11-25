interface MallItem {
  id: number
  name: string
  image: string
  count: number
  rarity: number
}

export interface MallGoodsDto {
  id: number
  name: string
  type: number
  rewards: MallItem[]
  price: MallItem & { balance: number | null }
  originalPrice: number | null
  isFree: boolean
  limit: { type: number, bought: number, max: number, remaining: number | null } | null
  isLimited: boolean
  discountText: string
  isDiscounted: boolean
  discountEndTime: number
  available: boolean
  purchasable: boolean
}
