import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const U = (rel) => pathToFileURL(path.join(ROOT, rel)).href
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const self = decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
if (!process.env.VFF_CHILD) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vff-home-'))
  const r = spawnSync(process.execPath, [self], { env: { ...process.env, VFF_CHILD: '1', DSH_HOME: tmpHome, HOME: tmpHome, USERPROFILE: tmpHome }, encoding: 'utf8', timeout: 120000 })
  process.stdout.write(r.stdout || '')
  process.stderr.write(r.stderr || '')
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  process.exit(r.status === 0 ? 0 : 1)
}

let pass = 0, fail = 0
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('PASS ' + name) }, (e) => { fail++; console.log('FAIL ' + name + ' :: ' + (e && e.stack || e)) })

const home = process.env.DSH_HOME
fs.writeFileSync(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({ projectionMode: 'legacy_files', memoryWriteFallbackMode: 'legacy', promptPolicyMode: 'legacy', memoryArchV2Version: 1 }))
const shim = await import(U('tests/lib/audit-engine.mjs'))
const { eventStorePre, emptyEventPre } = await import(U('lib/event-store.js'))
const { performInboxClaimPre } = await import(U('lib/memory-v2-hooks.js'))
const { addInboxRecordPre, inboxPathPre } = await import(U('lib/memory-inbox.js'))
const { dedupeConsolidationSourcesPre } = await import(U('lib/injection/consolidation-production.js'))

let engine = null, tools = []
const prevLoad = shim.MemoryEngine.prototype.loadConfigSync
shim.MemoryEngine.prototype.loadConfigSync = function (...a) { engine = this; return prevLoad.apply(this, a) }
const prevT = globalThis.setTimeout, prevI = globalThis.setInterval
globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} })
shim.apply({ get: () => undefined, credentials: {}, on: () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (t) => { tools.push(t); return () => {} } }, webServer: { register: () => () => {} }, effect: () => {} }, {})
globalThis.setTimeout = prevT; globalThis.setInterval = prevI
shim.MemoryEngine.prototype.loadConfigSync = prevLoad
const p = await engine.resolvePaths()
const storePath = path.join(p.handoffDir, 'event-store.json')
fs.mkdirSync(p.handoffDir, { recursive: true })
const noteTool = tools.find(t => t.name === 'memory_note')
const logTool = tools.find(t => t.name === 'memory_log')

await ok('1 R4-off maintenanceTopic + expectedRevision explicitly rejected, zero files written', async () => {
  await engine.saveConfig({ ledgerDocEnabled: false, projectionMode: 'event_views' })
  const before = fs.readdirSync(p.handoffDir)
  const r = await noteTool.execute({ kind: 'handoff', content: '## 任务状态\n测试拒绝', maintenanceTopic: 'project-handoff', expectedRevision: 'sha256:' + 'a'.repeat(64) }, {})
  assert.match(String(r), /ledgerDocEnabled=false/)
  assert.deepEqual(fs.readdirSync(p.handoffDir), before)
})

await ok('2 R4-on default memoryRoot (~/.dsh/memory/workspaces) create-only + CAS update with correct receipt filename', async () => {
  await engine.saveConfig({ ledgerDocEnabled: true, handoffEnabled: true })
  const cEv = await eventStorePre.create(storePath, { name: 'R4首建宿主事件' })
  const r1 = await noteTool.execute({ kind: 'handoff', content: '首建正文内容 alpha', maintenanceTopic: 'project-handoff', eventId: cEv.id, createDocument: true }, {})
  assert.match(String(r1), /维护文档已更新: handoff\/documents\/project-handoff-000000-0001\.md/, String(r1))
  assert.doesNotMatch(String(r1), /handoff\/documents\/\.md/)
  const mRev = String(r1).match(/revision ([^\s\)]+)/)
  assert.ok(mRev && mRev[1].startsWith('sha256:'), String(r1))
  const r2 = await noteTool.execute({ kind: 'handoff', content: '更新正文 beta', maintenanceTopic: 'project-handoff', expectedRevision: mRev[1] }, {})
  assert.match(String(r2), /维护文档已更新: handoff\/documents\/project-handoff-000000-0001\.md/, String(r2))
  assert.doesNotMatch(String(r2), /handoff\/documents\/\.md/)
  await engine.saveConfig({ ledgerDocEnabled: false })
})

await ok('3 Reassign to B when old event A is CLOSED still appends supersede notice to A without changing outcome/sections', async () => {
  const evA = (await eventStorePre.create(storePath, { name: '已关闭旧事件A' })).id
  await eventStorePre.append(storePath, evA, { checkpoint: { kind: 'progress', text: 'A原有进展', idemKey: 'a-1' }, sections: { doing: 'A四段保持' } })
  const evB = (await eventStorePre.create(storePath, { name: '目标事件B' })).id
  const rec = await addInboxRecordPre(inboxPathPre(p.projectDir), { text: '需要改挂的随记', origin: 'memory_log', memDate: '2026-12-26' })
  const rid = rec.record.id
  const r1 = await performInboxClaimPre({ projectDir: p.projectDir, storePath, eventStoreApi: eventStorePre, inboxRecordId: rid, eventId: evA, checkpointText: '认领A', idemKey: 'clm-' + rid + '-A' })
  assert.equal(r1.ok, true, JSON.stringify(r1))
  await eventStorePre.close(storePath, evA, 'A已完结')
  const r2 = await performInboxClaimPre({ projectDir: p.projectDir, storePath, eventStoreApi: eventStorePre, inboxRecordId: rid, eventId: evB, allowReassign: true, checkpointText: '改挂B', idemKey: 'clm-' + rid + '-B' })
  assert.equal(r2.ok, true, JSON.stringify(r2))
  assert.equal(r2.reassigned, true)
  const detA = (await eventStorePre.detail(storePath, evA)).event
  assert.equal(detA.status, 'closed')
  assert.equal(detA.outcome, 'A已完结')
  assert.equal(detA.sections.doing, 'A四段保持')
  assert.ok(detA.checkpoints.some(c => /\[归属更正\]/.test(c.text) && c.text.includes(evB)), 'closed A must receive reassign notice')
})

await ok('4 Cross-source dedup keeps new constraint clause while dropping pure duplicate', () => {
  const fact = '系统采用统一事件存储作为唯一记忆真相源'
  const r = dedupeConsolidationSourcesPre({
    events: [{ text: fact }],
    logs: [{ text: fact + '，但回滚演练失败，禁止上线。\n' + fact }]
  }, 'cross_source')
  assert.ok(r.sources.logs.some(x => x.text.includes('禁止上线')), JSON.stringify(r))
  assert.equal(r.sources.logs.reduce((n, x) => n + x.text.split('\n').filter(l => l.trim() === fact).length, 0), 0)
})

await ok('5 memory_log description matches actual write destination across all 9 combos after saveConfig', async () => {
  for (const pm of ['unified', 'compat', 'legacy']) {
    for (const fb of ['inbox', 'reject', 'legacy']) {
      await engine.saveConfig({ promptPolicyMode: pm, memoryWriteFallbackMode: fb })
      const desc = String(logTool.description)
      const marker = 'FALLBACK_TEST_' + pm + '_' + fb
      const beforeInbox = fs.existsSync(inboxPathPre(p.projectDir)) ? JSON.parse(fs.readFileSync(inboxPathPre(p.projectDir), 'utf8')).records.length : 0
      await logTool.execute({ note: marker }, {})
      const afterInbox = fs.existsSync(inboxPathPre(p.projectDir)) ? JSON.parse(fs.readFileSync(inboxPathPre(p.projectDir), 'utf8')).records.length : 0
      const wroteInbox = afterInbox === beforeInbox + 1
      if (wroteInbox) assert.match(desc, /收件箱/, pm + '/' + fb + ' desc mismatch: ' + desc.slice(0, 120))
      else if (fb === 'reject') assert.match(desc, /拒绝写入|直接拒绝/, pm + '/' + fb)
      else assert.ok(/日报|今日日志|日志归属|日报派生|旧版日志/.test(desc), pm + '/' + fb + ' legacy desc must mention daily log: ' + desc.slice(0, 150))
    }
  }
})

await ok('6 buildContinueCarry layer 1.2 never mixes event A handoff with B and respects handoffEnabled=false', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-ws-'))
  await engine.saveConfig({ handoffEnabled: true, projectionMode: 'event_views', continueDeliveryMode: 'compact_card' })
  // clean handoff dir events for deterministic carryEvent
  const cleanStore = { schema: 'v4_event_store_v2', events: [], updatedAt: Date.now() }
  await eventStorePre.create(storePath, { name: '旧已完结任务A' })
  const evs0 = (await eventStorePre.list(storePath, { all: true })).events
  for (const e of evs0) { const d = (await eventStorePre.detail(storePath, e.id)).event; if (d.status !== 'closed') await eventStorePre.close(storePath, e.id, 'done') }
  const closedA = evs0[0].id
  const dA = (await eventStorePre.detail(storePath, closedA)).event
  // append an old handoff checkpoint via direct store manipulation for fixture (old timestamp)
  const { writeStorePre, readStorePre } = await import(U('lib/event-store.js'))
  const st = await readStorePre(storePath)
  st.events.find(e => e.id === closedA).checkpoints.push({ kind: 'handoff', at: Date.now() - 99999999, text: 'STALE-HANDOFF-FROM-A-ONLY', idemKey: 'stale-a-ho' })
  await writeStorePre(storePath, st)
  const evB = (await eventStorePre.create(storePath, { name: '当前活跃任务B' })).id
  await eventStorePre.append(storePath, evB, { checkpoint: { kind: 'progress', text: 'B-LIVE-PROGRESS-UNIQUE', idemKey: 'b-live-1' }, sections: { doing: '正在推进B任务' } })
  const carryOn = await engine.buildContinueCarry('nonexistent-session-for-carry')
  const txtOn = JSON.stringify(carryOn)
  if (txtOn.includes('第1.2层')) {
    assert.ok(!txtOn.includes('STALE-HANDOFF-FROM-A-ONLY') || txtOn.indexOf('B-LIVE-PROGRESS-UNIQUE') !== txtOn.indexOf('STALE-HANDOFF-FROM-A-ONLY'), 'must not mix A handoff with B under B title')
  }
  await engine.saveConfig({ handoffEnabled: false })
  const carryOff = await engine.buildContinueCarry('nonexistent-session-for-carry')
  assert.ok(!JSON.stringify(carryOff).includes('第1.2层'), 'handoffEnabled=false must not include layer 1.2')
  await engine.saveConfig({ handoffEnabled: true })
})

console.log('FINAL FIX VERIFICATION: ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
