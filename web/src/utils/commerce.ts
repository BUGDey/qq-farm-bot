export interface CommerceAccount {
  id: string
  name: string
  owner?: string
  username?: string
  running?: boolean
  online?: boolean
  connectionState?: string
}

export function commerceAccountOnline(account: CommerceAccount | undefined): boolean {
  if (!account?.running || account.online === false)
    return false
  return !account.connectionState || account.connectionState === 'online'
}

/** The server remains authoritative; the picker only uses this user's visible accounts. */
export function ownGiftAccounts(accounts: CommerceAccount[], username: string): CommerceAccount[] {
  if (!username)
    return []
  return accounts.filter((account) => {
    const owner = String(account.owner || account.username || '')
    return !owner || owner === username
  })
}

export function giftCodeValidation(value: string): string {
  const code = value.trim()
  if (!code)
    return '请输入游戏兑换口令'
  if (code.length > 64)
    return '游戏兑换口令最多 64 个字符'
  const hasControlCharacter = [...code].some((character) => {
    const characterCode = character.charCodeAt(0)
    return characterCode <= 0x1F || characterCode === 0x7F
  })
  if (/\s/u.test(code) || hasControlCharacter)
    return '游戏兑换口令不能包含空白或控制字符'
  return ''
}

/** Preserve integer currency amounts instead of rounding through Number. */
export function rareTotalPrice(price: string, count: number): string {
  if (!/^\d+$/.test(price) || !Number.isSafeInteger(count) || count < 1)
    return '—'
  return (BigInt(price) * BigInt(count)).toString()
}

export function commerceFailure(error: unknown, fallback: string) {
  const failure = error as { message?: string, response?: { status?: number, data?: { error?: string, message?: string, code?: string, outcomeUnknown?: boolean } } }
  const body = failure?.response?.data
  const status = Number(failure?.response?.status || 0)
  const unknown = body?.outcomeUnknown === true || !status || status === 408 || status >= 500
  return {
    message: String(body?.error || body?.message || failure?.message || fallback),
    code: String(body?.code || ''),
    unknown,
  }
}
