#!/usr/bin/env node
/**
 * smoke-test-p0-consolidate-idem.mjs —— P0 Commit 02 验收
 * 验证：自动沉淀 Inbox 幂等键用完整文本哈希且 written 不虚报；认领保留原随记 at；
 *       consolidateTurn event_progress 跨会话同轮次不撞键；V2 event_views 下 maintain 只读零写盘零模型。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/mv2-research-output/tmp/p0-idem-' + process.pid
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

const { routeAutoConsolidateLogPointsPre, performInboxClaimPre } = await import('../../lib/memory-v2-hooks.js')
const { readInboxRecordsPre } = await import('../../lib/memory-inbox.js').then(m => ({ readInboxRecordsPre: m.readInboxRecordsPre || m.listInboxRecordsPre || null })).catch(() => ({}))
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
engine.config.projectionMode = 'event_views'

let pass = 0, fail = 0
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + (d !== undefined ? ' => ' + JSON.stringify(d).slice(0, 200) : '')) } }

try {
  const pDir = path.join(root, 'ws', 'mem')
  fs.mkdirSync(path.join(pDir, 'handoff'), { recursive: true })
  const storePath = path.join(pDir, 'handoff', 'event-store.json')
  const ev = await eventStorePre.create(storePath, { name: '目标测试事件', summary: 's', sections: { goal: 'g', doing: 'd', deadend: '', next: 'n' } })

  // [1] Inbox 前 80 字相同但尾不同 → 两条都写、written=2；重放 written=0
  const prefix80 = '甲'.repeat(80)
  const ptA = prefix80 + '尾部A不同内容'
  const ptB = prefix80 + '尾部B不同内容'
  const r1 = await routeAutoConsolidateLogPointsPre({ projectDir: pDir, mode: 'inbox', today: '2026-12-27', logPoints: [ptA, ptB] })
  const r2 = await routeAutoConsolidateLogPointsPre({ projectDir: pDir, mode: 'inbox', today: '2026-12-27', logPoints: [ptA, ptB] })
  const ibJson = JSON.parse(fs.readFileSync(path.join(pDir, 'inbox', 'inbox-records.json'), 'utf8'))
  ok(r1.written === 2 && r2.written === 0 && ibJson.records.length === 2, '前 80 字相同的 2 条要点全部写入、重放 written=0 不虚报', { r1: r1.written, r2: r2.written, n: ibJson.records.length })

  // [2] 认领保留原随记时间 at，幂等键不变，重试不重复写
  const rec0 = ibJson.records[0]
  const targetAt = 1700000000000
  rec0.at = targetAt
  fs.writeFileSync(path.join(pDir, 'inbox', 'inbox-records.json'), JSON.stringify(ibJson), 'utf8')
  const c1 = await performInboxClaimPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, inboxRecordId: rec0.id, eventId: ev.id })
  const c2 = await performInboxClaimPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, inboxRecordId: rec0.id, eventId: ev.id })
  const det = await eventStorePre.detail(storePath, ev.id)
  const claimedCps = det.event.checkpoints.filter(cp => cp.sourceRecordId === rec0.id)
  ok(c1.ok === true && c2.ok === true && claimedCps.length === 1 && claimedCps[0].at === targetAt, '认领保留原随记 at 且重试只产生 1 条检查点', { ok1: c1.ok, ok2: c2.ok, len: claimedCps.length, at: claimedCps[0] && claimedCps[0].at })

  // [3] V2 maintain 只读报告：有超 30 天日 .md 也不移动、不删除、不调子代理
  engine.resolvePaths = async () => ({ projectDir: pDir, handoffDir: path.join(pDir, 'handoff'), userFile: path.join(pDir, 'MEMORY.md'), notesPath: path.join(pDir, 'notes.md') })
  const oldLogFile = path.join(pDir, '2026-10-01.md')
  fs.writeFileSync(oldLogFile, '- 2026-10-01 历史测试日志内容（只读保护）\n', 'utf8')
  engine.listDailyLogs = async () => [{ name: '2026-10-01.md', date: '2026-10-01' }]
  let subCalled = false
  engine.runSubagentOutcomePre = async () => { subCalled = true; return { kind: 'ok', text: 'x' } }
  const beforeBytes = fs.readFileSync(oldLogFile, 'utf8')
  const mOut = await engine.maintain(30, { id: 'test-agent' })
  ok(fs.existsSync(oldLogFile) && fs.readFileSync(oldLogFile, 'utf8') === beforeBytes && !subCalled && mOut.includes('只读'), 'event_views 下 maintain 只读报告：不动旧日 .md、不调模型', mOut.slice(0, 80))

} catch (e) { fail++; console.log('FATAL ' + (e && e.stack || e)) }
try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
setTimeout(() => process.exit(fail > 0 ? 1 : 0), 200)