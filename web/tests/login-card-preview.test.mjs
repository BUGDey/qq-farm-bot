/* eslint-disable test/no-import-node-test -- Node built-in test runner for transpiled SFC script fixtures. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/views/Login.vue', import.meta.url), 'utf8')
const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText

// The template expression is what renders the card preview; evaluate it with the real formatCardValue.
const displayExpr = source.match(/\{\{\s*(cardPreview\.data\?\.type === 'quota'[\s\S]*?)\s*\}\}/)[1]
const userStore = readFileSync(new URL('../src/stores/user.ts', import.meta.url), 'utf8')
function extractFunction(src, name) {
  const at = src.indexOf(`function ${name}(`)
  assert.ok(at >= 0, `${name} should be exported from stores/user.ts`)
  let depth = 0
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0)
      return `export ${src.slice(at, i + 1)}`
  }
  throw new Error(`Unterminated function ${name}`)
}
const formatSrc = extractFunction(userStore, 'formatDurationMs') + '\n' + extractFunction(userStore, 'formatCardValue')
const formatJs = ts.transpileModule(formatSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const fmtMod = { exports: {} }
new Function('exports', 'module', formatJs)(fmtMod.exports, fmtMod)
const formatCardValue = fmtMod.exports.formatCardValue

function renderPreview(card) {
  return new Function('cardPreview', 'formatCardValue', `return (${displayExpr})`)(
    { ok: true, data: card },
    formatCardValue,
  )
}

test('month card displays 1 个月, not 1 天', () => {
  const card = { type: 'time', isPermanent: false, durationValue: 1, durationUnit: 'month', durationMs: 2592000000, days: 30 }
  assert.equal(renderPreview(card), '加时卡 · 1 个月')
})

test('week and year cards display their own units', () => {
  assert.equal(renderPreview({ type: 'time', durationValue: 2, durationUnit: 'week', durationMs: 1209600000 }), '加时卡 · 2 周')
  assert.equal(renderPreview({ type: 'time', durationValue: 1, durationUnit: 'year', durationMs: 31536000000 }), '加时卡 · 1 年')
})

test('quarter card displays its original three-month unit', () => {
  assert.equal(renderPreview({ type: 'time', durationValue: 1, durationUnit: 'quarter', durationMs: 7776000000 }), '加时卡 · 1 季')
})

test('hour card still displays 小时', () => {
  assert.equal(renderPreview({ type: 'time', durationValue: 6, durationUnit: 'hour', durationMs: 21600000 }), '加时卡 · 6 小时')
})

test('permanent and quota cards keep their wording', () => {
  assert.equal(renderPreview({ type: 'time', isPermanent: true, durationValue: 0, durationUnit: 'day' }), '加时卡 · 永久')
  assert.equal(renderPreview({ type: 'quota', value: 3 }), '额度卡 · +3 个账号')
})

test('temporary quota preview includes its validity and legacy quota keeps its display', () => {
  assert.equal(renderPreview({ type: 'quota', value: 3, durationUnit: 'month' }), '额度卡 · +3 额度 · 1 个月')
  assert.equal(renderPreview({ type: 'quota', value: 2, durationUnit: 'quarter' }), '额度卡 · +2 额度 · 1 季')
  assert.equal(renderPreview({ type: 'quota', value: 1, durationUnit: 'permanent' }), '额度卡 · +1 额度 · 永久')
})

test('Login.vue imports formatCardValue from stores/user', () => {
  assert.match(script, /formatCardValue/)
  assert.match(source, /加时卡 · \$\{formatCardValue\(cardPreview\.data\)\}/)
})
