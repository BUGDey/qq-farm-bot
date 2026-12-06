import type { ResourceCurrency } from './number-format'
import { formatDashboardValue } from './number-format'

export function dailyAssetChange(snapshot: any, asset: ResourceCurrency, format: (value: number) => string) {
  const date = snapshot?.dailyBaseline?.date
  const field = { gold: 'dailyGoldGained', coupon: 'dailyCouponGained', goldBean: 'dailyGoldBeanGained' }[asset]
  const value = snapshot?.[field]
  const baselineAt = Number(snapshot?.dailyBaseline?.observedAt?.[asset])
  const observedAt = Number(snapshot?.dailyBalanceObservedAt?.[asset])
  const ready = snapshot?.connection?.connected === true
    && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && snapshot?.dailyBaselineReady?.[asset] === true
    && Number.isFinite(baselineAt) && baselineAt > 0
    && Number.isFinite(observedAt) && observedAt >= baselineAt
    && typeof value === 'number' && Number.isSafeInteger(value)
  if (!ready)
    return { text: '今日净变化 —', color: 'text-gray-500', hint: '尚未取得今日可靠余额；从当天首次确认的余额起计算净变化。' }
  const start = new Date(baselineAt).toLocaleString('zh-CN', { hour12: false })
  const last = new Date(observedAt).toLocaleString('zh-CN', { hour12: false })
  return {
    text: `今日净变化 ${value > 0 ? '+' : ''}${formatDashboardValue(value, format)}`,
    color: value > 0 ? 'text-green-500' : value < 0 ? 'text-red-500' : 'text-gray-500',
    hint: `统计日 ${date}（服务端日界）；从 ${start} 首次确认的余额起计算，截至 ${last}（时间按本机时区显示），包含支出；不代表全天总收入。`,
  }
}
