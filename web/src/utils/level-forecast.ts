interface LevelForecastSnapshot {
  connection?: { connected?: unknown } | null
  levelProgress?: { current?: unknown, needed?: unknown } | null
  levelForecast?: {
    generatedAt?: unknown
    remainingExp?: unknown
    estimatedAt?: unknown
    source?: unknown
    automatic?: unknown
  } | null
}

export interface LevelForecastDisplay {
  eta: string
  need: string
  hint: string
}

function nonnegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function remainingExperience(snapshot: LevelForecastSnapshot): number | null {
  const remaining = nonnegativeNumber(snapshot.levelForecast?.remainingExp)
  if (remaining !== null)
    return remaining
  const current = nonnegativeNumber(snapshot.levelProgress?.current)
  const needed = nonnegativeNumber(snapshot.levelProgress?.needed)
  return current !== null && needed !== null && needed > 0 ? Math.max(0, needed - current) : null
}

function formatDuration(milliseconds: number): string {
  const minutes = milliseconds / 60000
  if (minutes < 60)
    return `${Math.max(1, Math.ceil(minutes))} 分钟`
  if (minutes < 1440)
    return `${(minutes / 60).toFixed(1)} 小时`
  return `${(minutes / 1440).toFixed(1)} 天`
}

/** Display only the current account's connected snapshot; never keep a previous ETA. */
export function levelForecastDisplay(snapshot: LevelForecastSnapshot | null | undefined, currentAccountReady = true): LevelForecastDisplay {
  if (!currentAccountReady || !snapshot || snapshot.connection?.connected !== true) {
    const disconnected = currentAccountReady && snapshot?.connection?.connected === false
    return {
      eta: disconnected ? '未连接，暂停预估' : '等待升级预估',
      need: '',
      hint: disconnected ? '连接恢复后根据最新状态重新预估。' : '等待当前账号的最新状态。',
    }
  }

  const remaining = remainingExperience(snapshot)
  const need = remaining === null ? '' : `还差 ${Math.ceil(remaining).toLocaleString('zh-CN')} 经验`
  if (remaining === 0)
    return { eta: '经验已达升级要求', need, hint: '以游戏同步的等级状态为准。' }

  const forecast = snapshot.levelForecast
  const unavailable = {
    eta: remaining === null ? '等待升级预估' : '暂无可靠预估',
    need,
    hint: '尚未取得可靠的升级时间，等待最新种植状态。',
  }
  if (remaining === null || !forecast)
    return unavailable

  const generatedAt = nonnegativeNumber(forecast.generatedAt)
  const estimatedAt = nonnegativeNumber(forecast.estimatedAt)
  const source = forecast.source
  if (generatedAt === null || generatedAt <= 0 || estimatedAt === null || estimatedAt < generatedAt
    || typeof forecast.automatic !== 'boolean'
    || typeof source !== 'string' || !['ready', 'planted', 'mixed', 'history'].includes(source))
    return unavailable

  const automatic = forecast.automatic
  const action = automatic ? '自动收获' : '手动收获'
  if (source === 'ready') {
    return {
      eta: automatic ? '成熟作物待自动收获升级' : '成熟作物需手动收获升级',
      need,
      hint: `当前已成熟作物的经验可覆盖升级所需经验，需${action}，以实际收获为准。`,
    }
  }

  // Both timestamps come from the backend: browser clock skew cannot change this duration.
  const duration = formatDuration(estimatedAt - generatedAt)
  const eta = automatic ? `约 ${duration}后升级` : `约 ${duration}后可升级，需手动收获`
  if (source === 'planted') {
    return {
      eta,
      need,
      hint: `根据当前已种作物的成熟计划预估，经验可覆盖升级需求；需${action}，以实际收获为准。`,
    }
  }
  return {
    eta: `历史估算：${eta}`,
    need,
    hint: source === 'mixed'
      ? `根据当前已种作物与本次会话历史经验效率综合估算，历史部分不是已种作物的保证；需${action}。`
      : `按本次会话历史经验效率外推，不代表当前已种作物足够升级；需${action}。`,
  }
}
