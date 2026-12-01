import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createProcedureStorePre } from '../../lib/procedure-store.js'

const candidate = { title: 'Inspect the published report', steps: ['Verify the report'], successCriteria: ['Totals match'] }

test('ordinary promotion still uses evidence gates and persists validated state', () => {
  let durable
  const store = createProcedureStorePre({ io: { save: snapshot => { durable = structuredClone(snapshot) } } })
  const { procedureId } = store.observe(candidate).procedure
  assert.deepEqual(store.evaluatePromotion(procedureId).reasonCodes, ['diversity-below-3'])
  for (const sessionRef of ['session-a', 'session-b', 'session-c']) {
    assert.equal(store.addEvidence(procedureId, { kind: 'success', sessionRef }).ok, true)
  }
  assert.equal(store.evaluatePromotion(procedureId).decision, 'promote')
  assert.equal(store.promote(procedureId).persisted, true)
  assert.equal(durable.procedures[0].stage, 'validated')
  assert.equal(store.getStats().validated, 1)
})

test('repeated promotion leaves the active record, stats, and pending IO untouched', () => {
  let attempts = 0
  let failSave = false
  let durable
  let clock = 0
  const store = createProcedureStorePre({ now: () => ++clock, io: { save(snapshot) {
    attempts++
    if (failSave) return { ok: false, reason: 'injected IO failure' }
    durable = structuredClone(snapshot)
  } } })
  const { procedureId } = store.observe(candidate).procedure
  assert.equal(store.promote(procedureId, {}, { authorizedBy: 'user' }).promoted, true)
  failSave = true
  assert.equal(store.activate(procedureId).persisted, false)
  assert.equal(durable.procedures[0].stage, 'validated')
  const initial = store.get(procedureId)
  assert.equal(initial.stage, 'active')
  const stats = store.getStats()
  const initialAttempts = attempts
  const initialClock = clock
  const keep = { ok: true, decision: 'keep', reasonCodes: ['already-active'] }
  assert.deepEqual(store.evaluatePromotion(procedureId), keep)
  assert.deepEqual(store.promotionOverrideView(procedureId), { ...keep, overridable: false, gateKind: 'structural' })
  for (const authorizedBy of [undefined, 'user', 'model']) {
    const result = store.promote(procedureId, {}, { authorizedBy })
    assert.deepEqual(result, { ...keep, promoted: false, procedure: initial })
  }
  assert.deepEqual(store.get(procedureId), initial)
  assert.deepEqual(store.getStats(), stats)
  assert.equal(attempts, initialAttempts)
  assert.equal(clock, initialClock)
  failSave = false
  const retry = store.activate(procedureId)
  assert.equal(retry.alreadyActive, true)
  assert.equal(retry.persisted, true)
  assert.equal(durable.procedures[0].stage, 'active')
  assert.equal(store.getStats().activated, 1)
})

test('registered tools report active status, real reason codes, and per-entry evaluation failures', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'dam-pr569-'))
  const workspace = path.join(root, 'project')
  const previousHome = process.env.DSH_HOME
  const previousFetch = globalThis.fetch
  const disposers = []
  try {
    mkdirSync(workspace)
    process.env.DSH_HOME = root
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
    writeFileSync(path.join(root, 'dsh-auto-memory.json'), JSON.stringify({
      memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'), externalSources: {},
    }))
    const { apply, MemoryEngine, flushDiagnostics } = await import('../lib/state-engine.mjs')
    const tools = new Map()
    let engine
    const loadConfig = MemoryEngine.prototype.loadConfigSync
    MemoryEngine.prototype.loadConfigSync = function () { engine = this; return loadConfig.call(this) }
    try {
      apply({
        get() {}, on() {},
        effect(install) { disposers.push(install()) },
        systemPrompt: { section() {}, context() {} },
        tools: { register(tool) { tools.set(tool.name, tool) } },
        webServer: { register() {} },
      }, {})
    } finally {
      MemoryEngine.prototype.loadConfigSync = loadConfig
    }
    const store = engine._memoryHub.stores.procedures
    const writer = tools.get('memory_procedure')
    const reader = tools.get('memory_procedure_list')
    const args = { action: 'activate', title: candidate.title, steps: candidate.steps.join('\n'), successCriteria: candidate.successCriteria.join('\n') }
    assert.match(await writer.execute(args, {}), /已晋升.*并激活/)
    const active = store.activeProcedures()[0]
    const beforeReplay = store.getStats()
    const agent = { session: { id: 'test-session', header: { cwd: workspace } } }
    const replay = await writer.execute(args, { agent })
    assert.match(replay, /已激活（already-active）/)
    assert.match(replay, /已导出 SKILL\.md/)
    assert.doesNotMatch(replay, /未激活|仍在审批列表|已晋升/)
    assert.equal(store.get(active.procedureId).activatedAt, active.activatedAt)
    assert.deepEqual(store.getStats(), beforeReplay)

    const ordinary = store.observe({ ...candidate, title: 'Needs more evidence' }).procedure
    const thrown = store.observe({ ...candidate, title: 'Evaluator throws' }).procedure
    const failed = store.observe({ ...candidate, title: 'Evaluator returns failure' }).procedure
    const evaluate = store.evaluatePromotion
    store.evaluatePromotion = id => {
      if (id === thrown.procedureId) throw new Error('injected evaluation failure')
      if (id === failed.procedureId) return { ok: false, reason: 'fixture-missing-row' }
      return evaluate(id)
    }
    const status = await reader.execute({ scope: 'all' }, {})
    assert.match(status, /已激活（already-active）/)
    assert.match(status, /未晋升：keep（diversity-below-3）/)
    assert.equal(status.match(/晋升判定失败，请查看诊断日志/g)?.length, 2)
    assert.ok(status.includes(ordinary.procedureId), 'list continues past per-entry failures')
    await flushDiagnostics()
    const log = readFileSync(path.join(root, 'dsh-auto-memory-diagnose.log'), 'utf8')
    assert.ok(log.includes('evaluatePromotion failed for ' + thrown.procedureId + ': injected evaluation failure'))
    assert.ok(log.includes('evaluatePromotion failed for ' + failed.procedureId + ': fixture-missing-row'))
  } finally {
    for (const dispose of disposers.reverse()) if (typeof dispose === 'function') dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    globalThis.fetch = previousFetch
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
})
