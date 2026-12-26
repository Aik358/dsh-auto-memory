import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const U = (rel) => pathToFileURL(path.join(ROOT, rel)).href
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const self = decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
if (!process.env.I10K_CHILD) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'i10k-h-'))
  const r = spawnSync(process.execPath, [self], { env: { ...process.env, I10K_CHILD: '1', DSH_HOME: h, HOME: h, USERPROFILE: h }, encoding: 'utf8', timeout: 120000 })
  process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '')
  fs.rmSync(h, { recursive: true, force: true })
  process.exit(r.status === 0 ? 0 : 1)
}
const home = process.env.DSH_HOME
fs.writeFileSync(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({ memoryArchV2Version: 1, memoryWriteFallbackMode: 'inbox', promptPolicyMode: 'unified', projectionMode: 'event_views' }))
const shim = await import(U('tests/lib/audit-engine.mjs'))
const { inboxPathPre } = await import(U('lib/memory-inbox.js'))
let engine = null
const prevLoad = shim.MemoryEngine.prototype.loadConfigSync
shim.MemoryEngine.prototype.loadConfigSync = function (...a) { engine = this; return prevLoad.apply(this, a) }
const prevT = globalThis.setTimeout, prevI = globalThis.setInterval
globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} })
shim.apply({ get: () => undefined, credentials: {}, on: () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: () => {} }, {})
globalThis.setTimeout = prevT; globalThis.setInterval = prevI
shim.MemoryEngine.prototype.loadConfigSync = prevLoad
const p = await engine.resolvePaths()
fs.mkdirSync(path.dirname(inboxPathPre(p.projectDir)), { recursive: true })
const now = Date.now()
const records = []
for (let i = 1; i <= 10001; i++) {
  const extra = i === 2001 ? ' 独特暗号甲UNIQUE2001XYZ' : i === 10001 ? ' 独特暗号乙UNIQUE10001QWE' : ''
  records.push({ id: 'rec_' + String(i).padStart(12, '0') + 'abcdef', at: now - i * 1000, memDate: '2026-12-26', kind: 'fact', text: '普通随记第' + i + '条关于系统日常状态记录' + extra, origin: 'memory_log', idemKey: 'idem-' + i, status: 'unassigned', linkedEventId: null, claimedAt: null, history: [] })
}
fs.writeFileSync(inboxPathPre(p.projectDir), JSON.stringify({ version: 1, updatedAt: now, records }))
let pass = 0, fail = 0
for (const [label, opts] of [['unified', {}], ['legacy-lex', { legacyRecallPipeline: true }]]) {
  for (const scope of ['memory', 'all']) {
    for (const [token, expectId] of [['UNIQUE2001XYZ', 'rec_000000002001abcdef'], ['UNIQUE10001QWE', 'rec_000000010001abcdef']]) {
      const out = await engine.recall(token, 8, null, scope, opts)
      const hit = String(out).includes(expectId)
      if (hit) pass++; else fail++
      console.log((hit ? 'PASS' : 'FAIL') + ' ' + label + ' scope=' + scope + ' token=' + token + (hit ? '' : ' OUT=' + String(out).slice(0, 600)))
    }
  }
}
console.log('10K INBOX RECALL: ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
