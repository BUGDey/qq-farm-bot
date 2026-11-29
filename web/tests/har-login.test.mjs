import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/har-login.ts', import.meta.url), 'utf8')
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const { parseHarLogin, HAR_LOGIN_MAX_BYTES } = await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`)

// All identities and codes below are invented offline fixtures.
function uint(value) {
  let n = BigInt(value)
  const out = []
  do {
    const next = Number(n & 127n)
    n >>= 7n
    out.push(next | (n ? 128 : 0))
  } while (n)
  return Buffer.from(out)
}
const scalar = (id, value) => Buffer.concat([uint(id * 8), uint(value)])
function blob(id, value) {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value
  return Buffer.concat([uint(id * 8 + 2), uint(bytes.length), bytes])
}
const friend = id => blob(1, scalar(1, id))
function frame(method = 'GetGameFriends', body = friend(101), options = {}) {
  const meta = Buffer.concat([
    blob(1, options.service ?? 'gamepb.friendpb.FriendService'), blob(2, method),
    scalar(3, options.type ?? 2), ...(options.error ? [scalar(6, 7)] : []),
  ])
  return { flow: options.flow ?? 1, payload: { type: 2, buffer: Buffer.concat([blob(1, meta), blob(2, body)]).toString('base64') } }
}
function entry(frames = [], query = 'code=offline-fixture-code&platform=qq', host = 'gate-obt.nqf.qq.com') {
  return { request: { url: `wss://${host}/prod/ws?${query}` }, _webSocketMessages: frames }
}
const har = (...entries) => JSON.stringify({ log: { entries } })

test('Reqable HAR gatepb replies merge exact game_friends path and exclude recommendations', () => {
  const result = parseHarLogin(har(entry([
    frame('SyncAll', Buffer.concat([friend(101), friend(102), blob(5, scalar(1, 999))])),
    frame('GetGameFriends', Buffer.concat([friend(102), friend(103)])),
    frame('GetAll', friend(104)),
    frame('GetGameFriends', scalar(1, 555), { type: 1, flow: 0 }),
    frame('GetAll', friend(556), { type: 3 }),
    frame('GetAll', friend(557), { service: 'other.Service' }),
    frame('GetAll', friend(558), { error: true }),
  ])))
  assert.equal(result.code, 'offline-fixture-code')
  assert.equal(result.platform, 'qq')
  assert.deepEqual(result.friendGids, ['101', '102', '103', '104'])
  assert.equal(result.counts.frames, 7)
  assert.equal(result.counts.decodedFrames, 7)
  assert.equal(result.counts.friendResponseFrames, 3)
  assert.equal(result.counts.excludedRecommendedGids, 1)
  assert.deepEqual(result.warnings, [])
})

test('only allowlisted game WebSocket URL code counts; encoded code is decoded once', () => {
  const result = parseHarLogin(har(
    entry([frame('GetAll', friend(666))], 'code=evil', 'gate-obt.nqf.qq.com.attacker.invalid'),
    entry([frame('GetAll', friend(667))], 'code=evil', 'unknown.nqf.qq.com'),
    entry([], 'code=offline%2Bfixture%2525&platform=qq'),
  ))
  assert.equal(result.code, 'offline+fixture%25')
  assert.equal(result.counts.gatewayEntries, 1)
  assert.deepEqual(result.friendGids, [])
  assert.throws(() => parseHarLogin(har({ request: { url: 'https://gate-obt.nqf.qq.com/prod/ws?code=offline' } })), /未找到/)
})

test('different codes, repeated query ambiguity and different identities fail without echoing secrets', () => {
  for (const input of [
    har(entry([], 'code=fixture-secret-one'), entry([], 'code=fixture-secret-two')),
    har(entry([], 'code=fixture-secret-one&code=fixture-secret-two')),
    har(entry([], 'code=fixture-secret-one&openID=identity-a'), entry([], 'code=fixture-secret-one&openID=identity-b')),
    har(entry([], 'code=fixture-secret-one&platform=qq'), entry([], 'code=fixture-secret-one&platform=wx')),
  ]) {
    assert.throws(() => parseHarLogin(input), (error) => {
      assert.match(error.message, /多个/)
      assert.doesNotMatch(error.message, /fixture-secret|identity-/)
      return true
    })
  }
})

test('multiple login response identities reject even when URL code matches', () => {
  const login = id => frame('PlayerLogin', blob(1, scalar(1, id)), { service: 'gamepb.userpb.UserService' })
  assert.throws(() => parseHarLogin(har(entry([login(801), login(802)]))), /多个登录账号/)
  const legacy = frame('Login', blob(1, scalar(1, 802)), { service: 'gamepb.userpb.UserService' })
  assert.throws(() => parseHarLogin(har(entry([login(801), legacy]))), /多个登录账号/)
})

test('same login repeated is allowed but unbound gateway frames cannot pollute friends', () => {
  const result = parseHarLogin(har(entry([frame()]), entry([frame('GetAll', friend(102))]), entry([frame('GetAll', friend(999))], 'platform=qq')))
  assert.deepEqual(result.friendGids, ['101', '102'])
  assert.match(result.warnings.join(' '), /未绑定/)
})

test('invalid/truncated frames and wrong wire are counted; no partial friend values leak', () => {
  const bad = { payload: { buffer: 'CA==' } }
  const badBase64 = { payload: { buffer: '<script>' } }
  const oversizedVarint = { payload: { buffer: Buffer.from([8, ...Array(10).fill(255)]).toString('base64') } }
  const result = parseHarLogin(har(entry([
    bad, badBase64, oversizedVarint,
    frame('GetAll', Buffer.concat([friend(777), scalar(1, 888)])), frame(),
  ])))
  assert.deepEqual(result.friendGids, ['101'])
  assert.equal(result.counts.invalidFrames, 4)
  assert.equal(result.counts.friendResponseFrames, 1)
  assert.match(result.warnings.join(' '), /4 个帧/)
})

test('GIDs are positive exact integers; unsafe integers are excluded with an explicit warning', () => {
  const result = parseHarLogin(har(entry([frame('GetAll', Buffer.concat([
    friend(0), friend(101), friend(9007199254740991n), friend(9007199254740993n), friend(18446744073709551615n),
  ]))])))
  assert.deepEqual(result.friendGids, ['101', '9007199254740991'])
  assert.match(result.warnings.join(' '), /安全整数/)
})

test('invalid HAR, unsupported platform and invalid code return safe errors', () => {
  for (const input of ['not-json', '{}', '{"log":{"entries":{}}}'])
    assert.throws(() => parseHarLogin(input), /HAR/)
  assert.throws(() => parseHarLogin(har(entry([], 'code=offline&platform=wx'))), /仅支持 QQ/)
  assert.throws(() => parseHarLogin(har(entry([], 'code=offline%0Asecret'))), /code 无效/)
})

test('escaped quotes and backslashes do not corrupt JSON nesting checks; code whitespace is rejected', () => {
  const value = entry([frame()])
  value.comment = 'Synthetic "quoted" text with \\ slash and [{ escaped punctuation'
  assert.deepEqual(parseHarLogin(har(value)).friendGids, ['101'])
  for (const whitespace of [' ', '\t', '\n', '\r', '\u00A0']) {
    assert.throws(() => parseHarLogin(har(entry([], `code=offline${encodeURIComponent(whitespace)}fixture`))), /code 无效/)
  }
})

test('bounded file bytes, JSON nesting, frame count and protocol field count', () => {
  assert.throws(() => parseHarLogin(' '.repeat(HAR_LOGIN_MAX_BYTES + 1)), /20 MiB/)
  assert.throws(() => parseHarLogin(`{"nested":${'['.repeat(65)}0${']'.repeat(65)}}`), /嵌套/)
  assert.throws(() => parseHarLogin(har(entry(Array(20001).fill({})))), /帧数量/)
  const manyFields = Buffer.concat(Array(500001).fill(scalar(4, 1)))
  assert.throws(() => parseHarLogin(har(entry([frame('GetAll', manyFields)]))), /字段数量/)
})

test('friend imports reject oversized lists rather than silently truncating', () => {
  const body = Buffer.concat(Array.from({ length: 10001 }, (_, i) => friend(i + 1)))
  assert.throws(() => parseHarLogin(har(entry([frame('GetAll', body)]))), /10000/)
})
