import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { LedgerDocumentStore } from '../../lib/ledger-doc/document-store.js'
import { MemoryEngine, apply } from '../lib/audit-engine.mjs'
import { eventStorePre } from '../../lib/event-store.js'

const root = path.resolve('artifacts', '_batch2-2.6-note-integration')
const ws = path.join(root, 'workspace')
await fs.rm(root, { recursive: true, force: true })
await fs.mkdir(ws, { recursive: true })
await fs.writeFile(path.join(root, 'dsh-auto-memory.json'), JSON.stringify({ memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'), ledgerDocEnabled: false, criteriaGate: false, handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {}, projectionMode: 'legacy_files', memoryWriteFallbackMode: 'legacy' }))
const agent = { session: { id: 'task-10-session', header: { cwd: ws } } }
const exec = { agent }
let p
let storePath
let engine, note
const timerInterval = globalThis.setInterval
const timerTimeout = globalThis.setTimeout
const originalFetch = globalThis.fetch
const originalHome = process.env.DSH_HOME
const load = MemoryEngine.prototype.loadConfigSync
const listeners = new Map(['uncaughtException', 'unhandledRejection', 'exit'].map((key) => [key, new Set(process.listeners(key))]))
const ledger = '# Synthetic task-10\n## 任务状态\n- 用于验证显式事件归属的任务状态正文，足够长\n## 目标\n- 验证真实 memory_note 写入目标事件，而不写入其它事件\n## 已试方案与失败原因\n- 本轮没有需要记录的失败方案，使用隔离临时根\n## 进度与下一步\n- 运行真实工具入口并检查每个事件的检查点数量\n'
const plan = '# Synthetic plan\n## 目标\n- 足够长的项目目标内容用于通过正式白板判据。\n'
let pass = 0
const check = (condition, message) => { assert.ok(condition, message); pass++ }
const detail = async (id) => (await eventStorePre.detail(storePath, id)).event
const allDetails = async () => Promise.all((await eventStorePre.list(storePath, { all: true })).events.map(async (event) => [event.id, (await detail(event.id)).checkpoints.length]))
const listFiles = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name)
try {
  process.env.DSH_HOME = root
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => new Response('{}', { status: 503 })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (tool) => { if (tool.name === 'memory_note') note = tool; return () => {} } }, webServer: { register: () => () => {} }, effect: (run) => { run() } }, {})
  check(typeof note?.execute === 'function' && engine instanceof MemoryEngine, 'real MemoryEngine and registered memory_note')
  p = await engine.resolvePaths(agent)
  storePath = path.join(p.handoffDir, 'event-store.json')
  // 第一组（Memory V2 默认契约）：projectionMode=event_views 下显式 eventId 的 handoff 写入事件检查点，不新建时间戳账本。
  {
    engine.config.projectionMode = 'event_views'
    engine.config.memoryWriteFallbackMode = 'inbox'
    const v2Ev = await eventStorePre.create(storePath, { name: 'task10 V2 event_views target' })
    const v2Before = (await detail(v2Ev.id)).checkpoints.length
    const handoffDirBefore = await listFiles(p.handoffDir).catch(() => [])
    const v2Receipt = await note.execute({ kind: 'handoff', content: ledger + 'V2-EVENT-VIEWS\n', eventId: v2Ev.id }, exec)
    check(String(v2Receipt).includes('projectionMode=event_views') && String(v2Receipt).includes('eventId=' + v2Ev.id), 'V2 default event_views receipt confirms event write :: ' + String(v2Receipt))
    const v2Detail = await detail(v2Ev.id)
    check(v2Detail.checkpoints.length === v2Before + 1 && v2Detail.checkpoints.some((cp) => cp.kind === 'handoff' && cp.text.includes('V2-EVENT-VIEWS')), 'V2 event_views appends checkpoint to explicit target event')
    const handoffDirAfter = await listFiles(p.handoffDir).catch(() => [])
    check(JSON.stringify(handoffDirAfter.filter((n) => /^handoff-\d{8}-\d{6}/.test(n))) === JSON.stringify(handoffDirBefore.filter((n) => /^handoff-\d{8}-\d{6}/.test(n))), 'V2 event_views creates zero timestamped handoff-*.md files')
    // 第二组（显式回滚兼容验证）：切到 legacy_files + legacy fallback，原样验证旧账本 + Phase1/3 行为。
    engine.config.projectionMode = 'legacy_files'
    engine.config.memoryWriteFallbackMode = 'legacy'
  }
  const active = await eventStorePre.create(storePath, { name: 'task10 active' })
  const paused = await eventStorePre.create(storePath, { name: 'task10 paused' })
  await eventStorePre.set(storePath, paused.id, { status: 'paused', pausedReason: 'task10 pause' })
  const closed = await eventStorePre.create(storePath, { name: 'task10 closed' })
  await eventStorePre.close(storePath, closed.id, { outcome: 'task10 closed' })
  for (const id of [active.id, paused.id]) {
    const before = (await detail(id)).checkpoints.length
    const result = await note.execute({ kind: 'handoff', content: ledger + id + '\n', eventId: id }, exec)
    check(String(result).includes('已写入'), 'real handoff accepted for ' + id + ' :: ' + String(result))
    check((await detail(id)).checkpoints.length === before + 1, 'explicit target checkpoint +1')
  }
  for (const id of [closed.id, 'evt_deadbeef', '../bad']) {
    const before = await allDetails()
    const beforeFiles = await listFiles(p.handoffDir)
    const result = await note.execute({ kind: 'handoff', content: ledger, eventId: id }, exec)
    check(String(result).includes('event-id-unavailable'), 'explicit invalid id rejected through tool')
    check(JSON.stringify(await allDetails()) === JSON.stringify(before), 'invalid id creates no checkpoints')
    check(JSON.stringify(await listFiles(p.handoffDir)) === JSON.stringify(beforeFiles), 'invalid id has no document side effect')
  }
  const fallback = await note.execute({ kind: 'handoff', content: ledger + 'fallback\n' }, exec)
  check(String(fallback).includes('已写入'), 'no eventId compatibility accepted')
  check((await detail(active.id)).checkpoints.some((cp) => cp.kind === 'handoff' && cp.text.includes('fallback')), 'default latest-active handoff remains unchanged')

  const beforePhase3 = (await detail(active.id)).checkpoints.length
  const originalPlan = engine.writePlanSnapshot.bind(engine)
  let called = false
  engine.writePlanSnapshot = async (...args) => { called = true; return { ok: false, error: 'stale-revision' } }
  const phase3 = await note.execute({ kind: 'plan', content: plan, eventId: active.id }, exec)
  engine.writePlanSnapshot = originalPlan
  check(called && String(phase3).includes('stale-revision'), 'real tool reaches Phase3 failure')
  const phase3Checks = (await detail(active.id)).checkpoints.slice(beforePhase3)
  // 2.9：真源先落盘，文档失败时没有成功 plan 检查点；失败仍须归入同一显式 eventId。
  // 不补造 plan 正文，也不把「正文未记」误判为「失败未记」。
  check(phase3Checks.some((cp) => cp.kind === 'plan-write-failed') && phase3Checks.every((cp) => cp.kind !== 'plan'), 'failed document keeps failure in same explicit eventId without fabricated plan checkpoint')

  engine.config.ledgerDocEnabled = true
  const a1Event = await eventStorePre.create(storePath, { name: 'task10 A1 event' })
  const beforeA1 = (await detail(a1Event.id)).checkpoints.length
  const a1 = await note.execute({ kind: 'handoff', documentId: 'task10-a1-000000-0001', createDocument: true, eventId: a1Event.id, content: ledger }, exec)
  check(String(a1).includes('维护文档已更新'), 'A1 document create succeeds :: ' + String(a1))
  const storedA1 = await new LedgerDocumentStore(path.join(p.handoffDir, 'documents'), { readOnly: true }).readDocument('task10-a1-000000-0001')
  check(storedA1.ok === true && /^sha256:[0-9a-f]{64}$/.test(storedA1.revision), 'A1 physical document has a real revision :: ' + JSON.stringify({ ok: storedA1.ok, error: storedA1.error, revision: storedA1.revision, keys: Object.keys(storedA1) }))
  check(String(a1).includes('revision ' + storedA1.revision), 'A1 create-only receipt exposes the same real revision')
  check((await detail(a1Event.id)).checkpoints.length === beforeA1, 'A1 does not use legacy handoff checkpoint path')
  console.log('SUMMARY PASS ' + pass + ' / FAIL 0')
} finally {
  globalThis.setInterval = timerInterval
  globalThis.setTimeout = timerTimeout
  globalThis.fetch = originalFetch
  MemoryEngine.prototype.loadConfigSync = load
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  for (const [key, previous] of listeners) for (const listener of process.listeners(key)) if (!previous.has(listener)) process.removeListener(key, listener)
  if (!process.env.TASK10_SKIP_MUTATION) {
    const mutationRoot = path.resolve('artifacts', '_batch2-2.6-note-mutation')
    await fs.rm(mutationRoot, { recursive: true, force: true })
    await fs.mkdir(mutationRoot, { recursive: true })
    const source = await fs.readFile('lib/index.js', 'utf8')
    const anchor = '            eventId: args.eventId,'
    assert.equal(source.split(anchor).length - 1, 1, 'Phase1 eventId pass-through anchor exactly once')
    const mutantPath = path.join(mutationRoot, 'index.js')
    await fs.writeFile(mutantPath, source.replace(anchor, '            eventId: undefined,'))
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, DAM_AUDIT_ENGINE_SOURCE: mutantPath, TASK10_SKIP_MUTATION: '1' }, encoding: 'utf8', timeout: 120000 })
    const output = String(child.stdout || '') + String(child.stderr || '')
    assert.notEqual(child.status, 0, 'deleting Phase1 eventId pass-through must turn the real integration suite red: ' + output.slice(-500))
    console.log('MUTATION phase1-eventId-removed CAUGHT / MISSED 0')
  }
  if (pass >= 20) await fs.rm(root, { recursive: true, force: true })
}
