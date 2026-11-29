// Local-only HAR reader. Never send the input, URLs, or decoded frames to a server.
export const HAR_LOGIN_MAX_BYTES = 20 * 1024 * 1024
const MAX_FRAMES = 20000
const MAX_FRAME_BYTES = 2 * 1024 * 1024
const MAX_FIELDS = 500000
const MAX_DEPTH = 64
const FRIEND_SERVICE = 'gamepb.friendpb.FriendService'
const FRIEND_METHODS = new Set(['GetAll', 'GetGameFriends', 'SyncAll'])
const GATEWAY_HOSTS = new Set(['gate-obt.nqf.qq.com', 'gate.nqf.qq.com'])
const decoder = new TextDecoder('utf-8', { fatal: true })

type RecordValue = Record<string, unknown>
interface WireField { id: number, wire: number, value: bigint | Uint8Array }
interface Budget { fields: number }

export interface HarLoginResult {
  code: string
  friendGids: string[]
  platform?: 'qq'
  counts: {
    entries: number
    gatewayEntries: number
    frames: number
    decodedFrames: number
    invalidFrames: number
    friendResponseFrames: number
    friendGids: number
    excludedRecommendedGids: number
  }
  warnings: string[]
}

function record(value: unknown): RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}
}

function fail(message = 'HAR 中的协议数据无效'): never {
  throw new Error(message)
}

// Check nesting before JSON.parse; do not recursively walk arbitrary HAR content.
function checkInput(text: string) {
  if (text.length > HAR_LOGIN_MAX_BYTES || new TextEncoder().encode(text).length > HAR_LOGIN_MAX_BYTES)
    fail('HAR 文件不能超过 20 MiB')
  let depth = 0
  let quoted = false
  let escaped = false
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    }
    else if (char === '"') quoted = true
    else if (char === '{' || char === '[') {
      if (++depth > MAX_DEPTH) fail('HAR 嵌套层数过多')
    }
    else if (char === '}' || char === ']') depth--
  }
}

function fields(bytes: Uint8Array, budget: Budget): WireField[] {
  let pos = 0
  const result: WireField[] = []
  function varint(): bigint {
    let value = 0n
    for (let index = 0; index < 10; index++) {
      if (pos >= bytes.length) fail()
      const byte = bytes[pos++]!
      if (index === 9 && byte > 1) fail()
      value |= BigInt(byte & 127) << BigInt(index * 7)
      if (byte < 128) return value
    }
    return fail()
  }
  while (pos < bytes.length) {
    if (++budget.fields > MAX_FIELDS) fail('HAR 协议字段数量过多')
    const tag = varint()
    if (tag > 0xFFFFFFFFn || tag < 8n) fail()
    const id = Number(tag >> 3n)
    const wire = Number(tag & 7n)
    if (wire === 0) result.push({ id, wire, value: varint() })
    else if (wire === 2) {
      const size = varint()
      if (size > BigInt(bytes.length - pos)) fail()
      const end = pos + Number(size)
      result.push({ id, wire, value: bytes.subarray(pos, end) })
      pos = end
    }
    else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4
      if (pos > bytes.length) fail()
    }
    else fail()
  }
  return result
}

function one(list: WireField[], id: number, wire: number): WireField | undefined {
  const values = list.filter(field => field.id === id)
  if (values.length > 1 || values.some(field => field.wire !== wire)) fail()
  return values[0]
}
function blob(list: WireField[], id: number): Uint8Array {
  return one(list, id, 2)?.value as Uint8Array | undefined ?? new Uint8Array()
}
function integer(list: WireField[], id: number): bigint {
  return one(list, id, 0)?.value as bigint | undefined ?? 0n
}
function string(list: WireField[], id: number): string {
  const bytes = blob(list, id)
  if (bytes.length > 1024) fail()
  return decoder.decode(bytes)
}
function gid(list: WireField[]): string | undefined {
  const value = integer(list, 1)
  return value > 0n && value <= 0x7FFFFFFFFFFFFFFFn ? value.toString() : undefined
}
function decodeBase64(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_FRAME_BYTES / 3) * 4)
    fail()
  if (value.length % 4 !== 0 || !/^(?:[A-Z0-9+/]{4})*(?:[A-Z0-9+/]{2}==|[A-Z0-9+/]{3}=)?$/i.test(value)) fail()
  const binary = atob(value)
  if (binary.length > MAX_FRAME_BYTES) fail()
  return Uint8Array.from(binary, char => char.charCodeAt(0))
}

/** Extract a single login and confirmed response friend GIDs; throws safe errors on ambiguity. */
export function parseHarLogin(text: string): HarLoginResult {
  checkInput(text)
  let har: RecordValue
  try { har = record(JSON.parse(text)) }
  catch { return fail('无法解析 HAR，请选择有效的 .har 文件') }
  const entries = record(har.log).entries
  if (!Array.isArray(entries)) fail('HAR 缺少 log.entries')
  if (entries.length > MAX_FRAMES) fail('HAR 请求数量过多')
  const codes = new Set<string>()
  const platforms = new Set<string>()
  const identities = new Set<string>()
  const loginGids = new Set<string>()
  const friends = new Set<string>()
  const recommended = new Set<string>()
  const budget = { fields: 0 }
  const selected: RecordValue[] = []
  const counts: HarLoginResult['counts'] = {
    entries: entries.length, gatewayEntries: 0, frames: 0, decodedFrames: 0,
    invalidFrames: 0, friendResponseFrames: 0, friendGids: 0, excludedRecommendedGids: 0,
  }
  let skippedUnbound = false
  for (const item of entries) {
    const entry = record(item)
    let url: URL
    try { url = new URL(String(record(entry.request).url ?? '')) }
    catch { continue }
    if (!GATEWAY_HOSTS.has(url.hostname) || !['wss:', 'ws:'].includes(url.protocol) || url.pathname !== '/prod/ws' || url.username || url.password) continue
    counts.gatewayEntries++
    const values = url.searchParams.getAll('code')
    for (const value of values) {
      if (!value || value.length > 4096 || /[\s\x00-\x1F\x7F]/.test(value)) fail('HAR 登录 code 无效，请重新抓包')
      codes.add(value)
    }
    for (const key of ['openID', 'openid', 'open_id']) {
      for (const value of url.searchParams.getAll(key)) if (value) identities.add(value)
    }
    for (const value of url.searchParams.getAll('platform')) if (value) platforms.add(value)
    if (values.length) selected.push(entry)
    else if (Array.isArray(entry._webSocketMessages) && entry._webSocketMessages.length) skippedUnbound = true
  }
  if (codes.size > 1 || identities.size > 1 || platforms.size > 1) fail('HAR 包含多个登录 code 或账号身份，请仅保留一个账号的一次登录抓包')
  if (!codes.size) fail('未找到游戏网关 WebSocket 登录 code，请在打开游戏时重新抓包')
  for (const entry of selected) {
    const frames = entry._webSocketMessages
    if (frames === undefined) continue
    if (!Array.isArray(frames)) fail('HAR WebSocket 帧列表无效')
    if (counts.frames + frames.length > MAX_FRAMES) fail('HAR WebSocket 帧数量过多')
    counts.frames += frames.length
    for (const rawFrame of frames) {
      try {
        const frame = record(rawFrame)
        const gate = fields(decodeBase64(record(frame.payload).buffer), budget)
        const meta = fields(blob(gate, 1), budget)
        const type = integer(meta, 3)
        const service = string(meta, 1)
        const method = string(meta, 2)
        if (type < 1n || type > 3n) fail()
        // Request bodies may be encrypted. Only response bodies carry confirmed friends.
        if (type === 2n && integer(meta, 6) === 0n) {
          if (service === FRIEND_SERVICE && FRIEND_METHODS.has(method)) {
            const reply = fields(blob(gate, 2), budget)
            const pending: string[] = []
            const excluded: string[] = []
            for (const field of reply) {
              if (field.id !== 1 && !(method === 'SyncAll' && field.id === 5)) continue
              if (field.wire !== 2) fail()
              const value = gid(fields(field.value as Uint8Array, budget))
              if (value) (field.id === 1 ? pending : excluded).push(value)
            }
            for (const value of pending) friends.add(value)
            for (const value of excluded) recommended.add(value)
            counts.friendResponseFrames++
          }
          else if (service === 'gamepb.userpb.UserService' && (method === 'PlayerLogin' || method === 'Login')) {
            const reply = fields(blob(gate, 2), budget)
            const value = gid(fields(blob(reply, 1), budget))
            if (value) loginGids.add(value)
          }
        }
        counts.decodedFrames++
      }
      catch {
        if (budget.fields > MAX_FIELDS) fail('HAR 协议字段数量过多')
        counts.invalidFrames++
      }
    }
  }
  if (loginGids.size > 1) fail('HAR 包含多个登录账号，请仅保留一个账号的一次登录抓包')
  let unsafeGids = 0
  for (const value of friends) {
    if (BigInt(value) > BigInt(Number.MAX_SAFE_INTEGER)) {
      friends.delete(value)
      unsafeGids++
    }
  }
  if (friends.size > 10000) fail('HAR 好友数量超过 10000，请缩小抓包范围')
  counts.friendGids = friends.size
  counts.excludedRecommendedGids = recommended.size
  const warnings: string[] = []
  if (unsafeGids) warnings.push(`已排除 ${unsafeGids} 个超出安全整数范围的好友 GID`)
  if (!friends.size) warnings.push('未找到可确认的好友响应；可继续使用 code 登录，好友列表不会从此 HAR 导入')
  if (counts.invalidFrames) warnings.push(`有 ${counts.invalidFrames} 个帧无法解析，好友列表可能不完整`)
  if (skippedUnbound) warnings.push('已忽略未绑定登录 code 的网关帧，避免混入其他账号好友')
  const platform = [...platforms][0]
  if (platform && platform !== 'qq') fail('此 HAR 登录目前仅支持 QQ 平台')
  return {
    code: [...codes][0]!, friendGids: [...friends],
    ...(platform === 'qq' ? { platform } : {}), counts, warnings,
  }
}
