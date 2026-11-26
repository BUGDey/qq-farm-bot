/* eslint-disable test/no-import-node-test, no-new-func -- Match the existing Node test runner and isolated transpiled-script fixtures. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/components/admin/MemoryDiagnosticsPanel.vue', import.meta.url), 'utf8')
const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const js = ts.transpileModule(`${script}\nexport { history, loading, sampling, exporting, loadError, sampleError, exportError, latestTime, load, sample, exportJson, formatRss }`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(api, download = {}) {
  const mod = { exports: {} }
  const vue = {
    ref: value => ({ value }),
    computed: getter => ({ get value() { return getter() } }),
    onMounted: () => {},
  }
  new Function('require', 'exports', 'module', 'URL', 'document', js)((id) => {
    if (id === 'vue')
      return vue
    if (id === '@/api')
      return { __esModule: true, default: api }
    if (id.endsWith('.vue'))
      return {}
    throw new Error(`Unexpected import ${id}`)
  }, mod.exports, mod, download.URL, download.document)
  return mod.exports
}

function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const report = { schemaVersion: 2, samples: [{ sampledAt: '2026-11-26T10:00:00.000Z', backend: { main: { rss: 1048576, v8HeapSpaces: [{ spaceName: 'old_space', spaceUsedSize: 512 }], gc: { cumulative: { count: 3 } } }, system: { supported: true, cgroup: { currentBytes: 2097152 } } } }], intervalMs: 300000, maxSamples: 288, notes: ['diagnostic samples'] }

test('sampling is guarded and loads the bounded server history', async () => {
  const pending = deferred()
  let calls = 0
  const panel = fixture({
    post: (url, body, options) => {
      assert.equal(url, '/api/admin/diagnostics/memory/sample')
      assert.equal(body, undefined)
      assert.equal(options.timeout, 60000)
      calls++
      return pending.promise
    },
    get: async (url) => {
      assert.equal(url, '/api/admin/diagnostics/memory')
      return { data: { ok: true, data: report } }
    },
  })
  await panel.load()
  panel.history.value = { ...panel.history.value, maxSamples: 1 }
  const task = panel.sample()
  assert.equal(panel.sampling.value, true)
  await panel.sample()
  assert.equal(calls, 1)
  pending.resolve({ data: { ok: true, data: report.samples[0] } })
  await task
  assert.equal(panel.sampling.value, false)
  assert.deepEqual(panel.history.value, report)
  assert.notEqual(panel.latestTime.value, '暂无样本')
  assert.equal(panel.formatRss(1048576), '1.0 MiB')
  assert.equal(panel.formatRss(Number.NaN), '')
})

test('read, sample and export failures retain independent errors and release loading', async () => {
  const panel = fixture({
    get: async () => { throw new Error('read failure') },
    post: async () => { throw new Error('sample failure') },
  })
  await panel.load()
  await panel.sample()
  await panel.exportJson()
  assert.equal(panel.loadError.value, 'read failure')
  assert.equal(panel.sampleError.value, 'sample failure')
  assert.equal(panel.exportError.value, 'read failure')
  assert.equal(panel.loading.value, false)
  assert.equal(panel.sampling.value, false)
  assert.equal(panel.exporting.value, false)
})

test('export fetches authenticated JSON once, preserves report metadata and revokes URL', async () => {
  const pending = deferred()
  const events = []
  let blob
  let calls = 0
  const panel = fixture({ get: (url) => {
    assert.equal(url, '/api/admin/diagnostics/memory')
    calls++
    return pending.promise
  } }, {
    URL: {
      createObjectURL: (value) => {
        blob = value
        events.push('create')
        return 'blob:memory'
      },
      revokeObjectURL: url => events.push(`revoke:${url}`),
    },
    document: {
      createElement: () => ({ click: () => events.push('click'), remove: () => events.push('remove') }),
      body: { appendChild: () => events.push('append') },
    },
  })
  const task = panel.exportJson()
  await panel.exportJson()
  assert.equal(calls, 1)
  assert.equal(panel.exporting.value, true)
  pending.resolve({ data: { ok: true, data: report } })
  await task
  assert.deepEqual(JSON.parse(await blob.text()), report)
  assert.deepEqual(events, ['create', 'append', 'click', 'remove', 'revoke:blob:memory'])
  assert.equal(panel.exporting.value, false)
})

test('failed download still revokes URL and resets export state', async () => {
  let revoked = false
  const panel = fixture({ get: async () => ({ data: { ok: true, data: report } }) }, {
    URL: { createObjectURL: () => 'blob:memory', revokeObjectURL: () => { revoked = true } },
    document: { createElement: () => ({ click: () => { throw new Error('download failed') }, remove() {} }), body: { appendChild() {} } },
  })
  await panel.exportJson()
  assert.equal(revoked, true)
  assert.equal(panel.exportError.value, 'download failed')
  assert.equal(panel.exporting.value, false)
})

test('system integration excludes readonly and capture sections', () => {
  const parent = readFileSync(new URL('../src/components/admin/AdminSystemPanel.vue', import.meta.url), 'utf8')
  assert.match(parent, /<MemoryDiagnosticsPanel v-if="props\.section === 'system' && !readonly"\s*\/>/)
  assert.match(source, /:loading="sampling"/)
  assert.match(source, /:loading="exporting"/)
})
