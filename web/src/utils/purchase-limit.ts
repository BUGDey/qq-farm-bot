/** 数量上限与所用货币余额共同决定可购买数量；免费商品不传费用。 */
export function purchaseMaxCount(limit: number, price?: { count: number | string, balance?: number | string | null }) {
  const maximum = BigInt(Math.max(0, Math.floor(limit)))
  if (!price)
    return Number(maximum)
  if (price.balance == null)
    return 0
  const unitPrice = BigInt(price.count)
  if (unitPrice <= 0n)
    return 0
  const affordable = BigInt(price.balance) / unitPrice
  return Number(affordable < 0n ? 0n : affordable < maximum ? affordable : maximum)
}
