import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'

function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
}
function execute(script, imports = {}) {
  const module = { exports: {} }
  new Function('require', 'exports', 'module', script)(id => {
    if (id.endsWith('.vue')) return { __esModule: true, default: {} }
    assert.ok(id in imports, `unexpected import ${id}`)
    return imports[id]
  }, module.exports, module)
  return module.exports
}
const helpers = execute(transpile(readFileSync(new URL('../src/utils/bag-category.ts', import.meta.url), 'utf8')))
const { bagItemCategory } = helpers
const componentSource = readFileSync(new URL('../src/components/BagPanel.vue', import.meta.url), 'utf8')
const descriptor = parse(componentSource).descriptor
const panelScript = transpile(`${descriptor.scriptSetup.content}\nexport { CATEGORY_OPTIONS, selectedCategory, categoryCounts, filteredItems, showInteractionItems, interactionItemId, handleUseClick, confirmModal, batchMode, selectedForBatch, batchSellResult, toggleBatchMode, selectAllSellable, handleBatchSellClick }`)
const rows = () => [
  { id: 501, itemType: 6, name: '普通果实', count: 2, price: 5 },
  { id: 502, itemType: 17, category: 'fruit', name: '类型超变', count: 3, price: 10 },
  { id: 503, itemType: 99, category: 'mutant', name: '明确超变', sellable: true, count: 1, price: 10 },
  { id: 504, itemType: 5, name: '种子', count: 2 },
  { id: 505, itemType: 11, name: '道具', count: 1 },
  { id: 506, itemType: 23, name: '互动道具', count: 1 },
  { id: 6001, name: '烟花', count: 1 },
  { id: 1800000, itemType: 0, name: '未识别物品', count: 2 },
]
function fixture() {
  const items = vue.ref(rows())
  const calls = []
  const account = { currentAccountId: vue.ref('a'), currentAccount: vue.ref({ running: false }) }
  const bag = { items, originalItems: vue.ref(items.value.map((row, i) => ({ ...row, uid: i + 100 }))), loading: vue.ref(false) }
  const status = { status: vue.ref({ connection: { connected: true } }), loading: vue.ref(false), error: vue.ref(''), realtimeConnected: vue.ref(true), currentStatusReady: vue.ref(true) }
  const ui = execute(panelScript, {
    vue: { ...vue, watch(source, callback) {
      if (source === account.currentAccountId || typeof source === 'function') return () => {}
      return vue.watch(source, callback, { flush: 'sync' })
    } },
    pinia: { storeToRefs: store => store },
    '@vueuse/core': { useIntervalFn() {} },
    '@/stores/account': { useAccountStore: () => account },
    '@/stores/bag': { useBagStore: () => bag },
    '@/stores/status': { useStatusStore: () => status },
    '@/stores/toast': { useToastStore: () => ({ warning: message => calls.push(message) }) },
    '@/utils/bag-category': helpers,
    '@/utils/number-format': { formatCurrencyAmountByLabel: String, formatGoldAmount: String, formatGoldBeanAmount: String },
  })
  return { ui, items, bag, calls }
}

test('mutant classification uses type 17 or explicit category, including legacy fruit labels', () => {
  assert.equal(bagItemCategory({ itemType: 17 }), 'mutant')
  assert.equal(bagItemCategory({ itemType: '17', category: 'fruit' }), 'mutant')
  assert.equal(bagItemCategory({ itemType: 6, category: 'mutant' }), 'mutant')
  assert.equal(bagItemCategory({ itemType: 6 }), 'fruit')
  assert.equal(bagItemCategory({ category: 'fruit' }), 'fruit')
})

test('item ID ranges do not guess mutants and existing seed, tool and other routes survive', () => {
  for (const id of [1000000, 1800000, 10999999, 11000000])
    assert.equal(bagItemCategory({ id }), 'other')
  assert.equal(bagItemCategory(null), 'other')
  assert.equal(bagItemCategory({ itemType: 5 }), 'seed')
  assert.equal(bagItemCategory({ category: 'seed' }), 'seed')
  for (const item of [{ itemType: 11 }, { itemType: 23 }, { id: 6001 }])
    assert.equal(bagItemCategory(item), 'tool')
})

test('real panel filters and counts partition items without losing the other category', () => {
  const { ui, items } = fixture()
  assert.ok(ui.CATEGORY_OPTIONS.some(option => option.value === 'mutant'))
  assert.ok(ui.CATEGORY_OPTIONS.some(option => option.value === 'other'))
  assert.deepEqual(ui.categoryCounts.value, { all: 8, fruit: 1, mutant: 2, seed: 1, tool: 3, other: 1 })
  const expected = { fruit: [501], mutant: [502, 503], seed: [504], tool: [505, 506, 6001], other: [1800000] }
  for (const [category, ids] of Object.entries(expected)) {
    ui.selectedCategory.value = category
    assert.deepEqual(ui.filteredItems.value.map(item => item.id), ids)
  }
  ui.selectedCategory.value = 'all'
  assert.equal(ui.filteredItems.value, items.value)
  assert.deepEqual(items.value.map(item => item.id), rows().map(item => item.id))
})

test('new bag data recomputes mutant results and counts without retaining stale items', () => {
  const { ui, items } = fixture()
  ui.selectedCategory.value = 'mutant'
  assert.equal(ui.filteredItems.value.length, 2)
  items.value = [{ id: 701, itemType: 17, name: '新超变', count: 1 }]
  assert.deepEqual(ui.filteredItems.value.map(item => item.id), [701])
  assert.equal(ui.categoryCounts.value.mutant, 1)
  assert.equal(ui.categoryCounts.value.fruit, 0)
  items.value = []
  assert.deepEqual(ui.filteredItems.value, [])
  assert.equal(ui.categoryCounts.value.all, 0)
})

test('mutant batch selection remains scoped to visible items and switching category clears it', () => {
  const { ui, calls } = fixture()
  ui.selectedCategory.value = 'mutant'
  ui.toggleBatchMode()
  ui.selectAllSellable()
  assert.deepEqual([...ui.selectedForBatch.value], [502, 503])
  ui.handleBatchSellClick()
  assert.equal(ui.confirmModal.value.show, true)
  assert.deepEqual(ui.confirmModal.value.selectedItems.map(item => [item.id, item.uid]), [[502, 101], [503, 102]])
  assert.deepEqual(calls, [])
  ui.batchSellResult.value = { gold: 40, goldBean: 0 }
  ui.selectedCategory.value = 'fruit'
  assert.equal(ui.batchMode.value, false)
  assert.equal(ui.selectedForBatch.value.size, 0)
  assert.equal(ui.batchSellResult.value, null)
})

test('interaction tools still open the target picker instead of an ordinary use confirmation', () => {
  const { ui, items } = fixture()
  ui.selectedCategory.value = 'tool'
  assert.ok(ui.filteredItems.value.some(item => item.id === 506))
  ui.handleUseClick(items.value.find(item => item.id === 506))
  assert.equal(ui.showInteractionItems.value, true)
  assert.equal(ui.interactionItemId.value, '506')
  assert.equal(ui.confirmModal.value.show, false)
})

test('updated bag component script and template compile together', () => {
  const script = compileScript(descriptor, { id: 'bag-category-test' })
  const compiled = compileTemplate({ source: descriptor.template.content, filename: 'BagPanel.vue', id: 'bag-category-test', compilerOptions: { bindingMetadata: script.bindings, expressionPlugins: ['typescript'] } })
  assert.deepEqual(compiled.errors, [])
})
