import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
const ts = createRequire(import.meta.url)('typescript')
function compile(path, require = () => ({})) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
  const exports = {}
  new Function('exports', 'require', outputText)(exports, require)
  return exports
}
const numbers = compile('../src/utils/number-format.ts')
const { dailyAssetChange } = compile('../src/utils/daily-assets.ts', () => numbers)
const now = new Date(2026, 11, 7, 10)
const date = '2026-12-07'
function snapshot(delta) {
  return { connection: { connected: true }, dailyGoldGained: delta, dailyBaseline: { date, observedAt: { gold: now.getTime() - 1000 } }, dailyBaselineReady: { gold: true }, dailyBalanceObservedAt: { gold: now.getTime() } }
}
test('daily net change displays confirmed zero and signed spending with an honest observation range', () => {
  assert.equal(dailyAssetChange(snapshot(0), 'gold', String).text, '今日净变化 0')
  assert.equal(dailyAssetChange(snapshot(100), 'gold', String).text, '今日净变化 +100')
  const spent = dailyAssetChange(snapshot(-50), 'gold', String)
  assert.equal(spent.text, '今日净变化 -50')
  assert.equal(spent.color, 'text-red-500')
  assert.match(spent.hint, /首次确认.*包含支出.*不代表全天总收入/)
})
test('daily net change never turns missing values, disconnected state or backend-unready metadata into zero', () => {
  const cases = [null, {}, snapshot(null), snapshot(undefined), snapshot(NaN), { ...snapshot(0), connection: { connected: false } }, { ...snapshot(0), dailyBaselineReady: { gold: false } }, { ...snapshot(0), dailyBaseline: { date: '' } }, { ...snapshot(0), dailyBalanceObservedAt: { gold: 0 } }]
  for (const state of cases)
    assert.equal(dailyAssetChange(state, 'gold', String).text, '今日净变化 —')
})
test('backend business date stays authoritative when the browser has a different local date', (t) => {
  const previous = process.env.TZ
  t.after(() => {
    if (previous === undefined)
      delete process.env.TZ
    else
      process.env.TZ = previous
  })
  process.env.TZ = 'America/Los_Angeles'
  const at = Date.parse('2026-12-07T00:30:00Z')
  assert.equal(new Date(at).getDate(), 6, 'the client is still on Dec 6 while the backend business day is Dec 7')
  const state = { ...snapshot(100), dailyBaseline: { date: '2026-12-07', observedAt: { gold: at - 1000 } }, dailyBalanceObservedAt: { gold: at } }
  const display = dailyAssetChange(state, 'gold', String)
  assert.equal(display.text, '今日净变化 +100')
  assert.match(display.hint, /统计日 2026-12-07（服务端日界）/)
  assert.match(display.hint, /时间按本机时区显示/)
})
test('client clocks ahead or behind cannot reject backend-confirmed balances', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() })
  t.after(() => t.mock.timers.reset())
  for (const offset of [-2 * 86400000, 2 * 86400000]) {
    t.mock.timers.setTime(now.getTime() + offset)
    assert.equal(dailyAssetChange(snapshot(100), 'gold', String).text, '今日净变化 +100')
    assert.equal(dailyAssetChange(snapshot(-50), 'gold', String).text, '今日净变化 -50')
  }
})
