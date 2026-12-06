import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const ts = createRequire(import.meta.url)('typescript')
const source = readFileSync(new URL('../src/utils/level-forecast.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
const exports = {}
new Function('exports', outputText)(exports)
const { levelForecastDisplay } = exports
const generatedAt = Date.parse('2026-12-07T00:30:00Z')

function snapshot(forecast = {}) {
  return {
    connection: { connected: true },
    levelProgress: { current: 100, needed: 1000 },
    sessionExpGained: 9000,
    sessionUptime: 30,
    levelForecast: {
      generatedAt,
      remainingExp: 900,
      estimatedAt: generatedAt + 30 * 60000,
      source: 'planted',
      automatic: true,
      ...forecast,
    },
  }
}

test('current crop forecast takes priority over an unrealistically fast session gain rate', () => {
  const display = levelForecastDisplay(snapshot())
  assert.equal(display.eta, '约 30 分钟后升级')
  assert.equal(display.need, '还差 900 经验')
  assert.match(display.hint, /当前已种作物/)
  assert.doesNotMatch(display.eta, /历史|登录/)
})

test('mature crops distinguish automatic harvesting from manual harvesting without a login promise', () => {
  for (const automatic of [true, false]) {
    const display = levelForecastDisplay(snapshot({ source: 'ready', estimatedAt: generatedAt, automatic }))
    assert.match(display.eta, automatic ? /自动收获/ : /手动收获/)
    assert.match(display.hint, /已成熟作物/)
    assert.equal(display.need, '还差 900 经验')
    assert.doesNotMatch(display.eta, /登录|0 分钟/)
  }
})

test('future crop coverage explicitly requires manual harvesting when automation is disabled', () => {
  const display = levelForecastDisplay(snapshot({ automatic: false }))
  assert.match(display.eta, /30 分钟.*需手动收获/)
  assert.match(display.hint, /手动收获/)
})

test('mixed and history sources are visibly identified as historical extrapolation', () => {
  for (const source of ['mixed', 'history']) {
    const display = levelForecastDisplay(snapshot({ source }))
    assert.match(display.eta, /^历史估算：/)
    assert.match(display.hint, source === 'mixed' ? /当前已种作物与本次会话历史/ : /历史经验效率外推/)
    assert.equal(display.need, '还差 900 经验')
  }
})

test('missing forecasts never fall back to the session rate and missing experience is not zero', () => {
  const withoutForecast = { ...snapshot(), levelForecast: null }
  assert.equal(levelForecastDisplay(withoutForecast).eta, '暂无可靠预估')
  assert.equal(levelForecastDisplay(withoutForecast).need, '还差 900 经验')
  const unknown = levelForecastDisplay({ connection: { connected: true }, sessionExpGained: 9000, sessionUptime: 30 })
  assert.equal(unknown.need, '')
  assert.doesNotMatch(unknown.eta, /后升级|经验已达/)
  for (const value of [undefined, null, NaN, Infinity, -1, false, '0']) {
    const display = levelForecastDisplay({ ...snapshot({ remainingExp: value }), levelProgress: {} })
    assert.equal(display.need, '')
    assert.doesNotMatch(display.eta, /后升级|经验已达/)
  }
})

test('an unavailable backend estimate retains only confirmed remaining experience', () => {
  for (const estimatedAt of [undefined, null, NaN, -1, generatedAt - 1]) {
    const display = levelForecastDisplay(snapshot({ estimatedAt }))
    assert.equal(display.eta, '暂无可靠预估')
    assert.equal(display.need, '还差 900 经验')
  }
  for (const forecast of [{ generatedAt: null }, { source: 'unknown' }, { automatic: null }])
    assert.equal(levelForecastDisplay(snapshot(forecast)).eta, '暂无可靠预估')
})

test('disconnection and account switches immediately stop displaying a previously valid ETA', () => {
  const previous = snapshot()
  assert.match(levelForecastDisplay(previous).eta, /30 分钟/)
  const switching = levelForecastDisplay(previous, false)
  assert.equal(switching.eta, '等待升级预估')
  assert.equal(switching.need, '')
  const disconnected = levelForecastDisplay({ ...previous, connection: { connected: false } })
  assert.match(disconnected.eta, /未连接.*暂停/)
  assert.equal(disconnected.need, '')
  const next = levelForecastDisplay({ ...snapshot({ remainingExp: 50, estimatedAt: null }), levelProgress: { current: 950, needed: 1000 } })
  assert.equal(next.need, '还差 50 经验')
  assert.equal(next.eta, '暂无可靠预估')
})

test('browser clock skew cannot change a duration calculated from backend timestamps', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: generatedAt })
  t.after(() => t.mock.timers.reset())
  for (const offset of [-30 * 86400000, 30 * 86400000]) {
    t.mock.timers.setTime(generatedAt + offset)
    assert.equal(levelForecastDisplay(snapshot()).eta, '约 30 分钟后升级')
  }
})

test('long backend durations are readable and confirmed completion does not invent a login requirement', () => {
  assert.equal(levelForecastDisplay(snapshot({ estimatedAt: generatedAt + 2 * 3600000 })).eta, '约 2.0 小时后升级')
  assert.equal(levelForecastDisplay(snapshot({ estimatedAt: generatedAt + 3 * 86400000 })).eta, '约 3.0 天后升级')
  const complete = levelForecastDisplay(snapshot({ remainingExp: 0, estimatedAt: null }))
  assert.equal(complete.eta, '经验已达升级要求')
  assert.equal(complete.need, '还差 0 经验')
  assert.doesNotMatch(complete.eta, /登录/)
})
