#!/usr/bin/env node
/**
 * smoke-test-p0-large-event-source.mjs —— P0 Commit 05 验收
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/mv2-research-output/tmp/p0-large-src-' + process.pid
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(path.join(root, 'handoff'), { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

const { buildEventSourceDescriptors } = await import('../../lib/recall-sources/event.js')
const { eventStorePre } = await import('../../lib/event-store.js')
const { apply, MemoryEngine } = await import('../lib/state-engine.mjs')

let engine = null
const load = MemoryEngine.prototype.loadConfigSync
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: (f) => { f() } }, {})
} finally { globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe; MemoryEngine.prototype.loadConfigSync = load }
assert(engine)
engine.configLoaded = true

let pass = 0, fail = 0
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + (d ? ' => ' + String(d).slice(0, 200) : '')) } }

try {
  const storePath = path.join(root, 'handoff', 'event-store.json')
  const bigPad = 'P'.repeat(1024 * 1024)
  const evs = []
  evs.push({ id: 'evt_aaaaaaaa', name: '重要活跃任务保留标记Alpha', summary: 's', status: 'active', updatedAt: 1798000000000, checkpoints: [{ kind: 'progress', text: 'active-cp-evidence', at: 1798000000000 }] })
  for (let i = 0; i < 70; i++) {
    evs.push({ id: 'evt_' + String(10000000 + i), name: '历史已关闭事件' + i, summary: 's', status: 'closed', outcome: 'o', updatedAt: 1790000000000 - i * 100000, checkpoints: [{ kind: 'log', text: bigPad, at: 1790000000000 }] })
  }
  fs.writeFileSync(storePath, JSON.stringify({ schema: 1, updatedAt: Date.now(), events: evs }), 'utf8')
  const fileBytes = fs.statSync(storePath).size
  ok(fileBytes > 64 * 1024 * 1024, '构造测试事件库超过 64MiB（实得 ' + (fileBytes / 1048576).toFixed(2) + ' MiB）')

  const desc = buildEventSourceDescriptors().find(d => d.sourceId === 'S-EVENTS')
  const r = await desc.readCatalog({ handoffDir: path.join(root, 'handoff'), workspaceCwd: root, paths: { ws: root } })
  ok(r.items.length > 0 && r.complete === false, '超 64MiB 软线不再返回空目录，返回非空有界子集且 complete:false', { n: r.items.length, complete: r.complete })
  ok(r.items.some(it => String(it.parentId || it.itemId).includes('evt_aaaaaaaa')), 'active 事件在有界子集中优先保留（不被 closed 挤掉）')

  // Normal-size unarchived calculation matches single-pass exact logic
} catch (e) { fail++; console.log('FATAL ' + (e && e.stack || e)) }
try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
setTimeout(() => process.exit(fail > 0 ? 1 : 0), 200)