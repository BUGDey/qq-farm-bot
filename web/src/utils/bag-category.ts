export type BagItemCategory = 'fruit' | 'mutant' | 'seed' | 'tool' | 'other'

interface BagCategoryItem {
  id?: unknown
  itemType?: unknown
  category?: unknown
}

/** Prefer explicit mutant evidence; item IDs alone do not identify mutant fruit. */
export function bagItemCategory(item: BagCategoryItem | null | undefined): BagItemCategory {
  const type = Number(item?.itemType)
  if (item?.category === 'mutant' || type === 17)
    return 'mutant'
  if (item?.category === 'seed')
    return 'seed'
  if (item?.category === 'fruit')
    return 'fruit'
  if (type === 6)
    return 'fruit'
  if (type === 5)
    return 'seed'
  if (type === 11 || type === 23 || Number(item?.id) === 6001)
    return 'tool'
  return 'other'
}
