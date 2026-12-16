import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = await mkdtemp(path.join(tmpdir(), 'dam-606-host-redraw-'))
process.env.DSH_HOME = root
const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}
const sha = text => createHash('sha256').update(text).digest('hex')
const manualPlan = '# 项目白板 · 手工夹具\n\n## 手工卡片\n<!-- memory:mem_0123456789abcdef0123456789abcdef -->\n手写结论必须保留。\n\n## 用户备注\n<!-- user -->\n用户原话：不要覆盖这段。\n<!-- /user -->\n'
const stableEvent = name => ({
  id: 'evt_60600001', name, summary: 'Structured migration event', outcome: 'Migrated', status: 'active',
  sections: { goal: 'Migrate legacy notes', doing: 'Host redraw fixture', deadend: '', next: 'Verify PLAN' },
  checkpoints: [{ kind: 'progress', text: 'Legacy note migrated with structured evidence', goal: 'Migrate', state: 'Recorded', dead: '', next: 'Verify PLAN' }],
  constraints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], createdAt: 1, updatedAt: 1,
})
async function fixture(name = 'a') {
  const memoryRoot = path.join(root, 'memory-' + name)
  const engine = new MemoryEngine()
  engine.config = {
    ...engine.config,
    memoryRoot,
    userMemoryDir: path.join(root, 'user-' + name),
    projectMemoryDir: '.project-memory',
    planAutoRedrawEnabled: false,
    teamEnabled: false,
    subagentGcEnabled: false,
  }
  engine.configLoaded = true
  engine._disposed = false
  engine._settingsMigrationActive = false
  engine._ctxRef = { get: () => undefined }
  engine.replayUpgradePendingWritesPre = async () => ({ ok: true, replayed: 0, failed: 0, remaining: 0 })
  const cwd = path.join(path.parse(root).root, 'dam-606-fixture', name)
  const wsKey = engine.wsKey(cwd)
  const wsPath = path.join(memoryRoot, wsKey)
  const handoffDir = path.join(wsPath, 'handoff')
  const planPath = path.join(handoffDir, 'PLAN.md')
  const storePath = path.join(handoffDir, 'event-store.json')
  await mkdir(handoffDir, { recursive: true })
  await writeFile(planPath, manualPlan, 'utf8')
  await writeFile(storePath, JSON.stringify({ schema: 'v4_event_store_v1', events: [stableEvent('迁移事件-' + name)] }, null, 2), 'utf8')
  await writeFile(path.join(wsPath, 'MEMORY.md'), '## Project\n- Legacy note\n', 'utf8')
  await writeFile(path.join(wsPath, '2026-12-12.md'), '- 08:00 [kind:fact] Legacy log\n', 'utf8')
  const parent = { id: 'hub-' + name, session: { id: 'hub-' + name, header: { cwd } }, ctx: { get() {} } }
  engine._workbenchParent = parent
  engine._lastAgent = parent
  engine.state.ws = cwd
  engine._workspaceRegistry = { list: () => [{ path: cwd }] }
  engine.resolvePaths = async () => ({ ws: cwd, wsBound: true, projectDir: wsPath, handoffDir, planPath })
  const ws = { name, cwd, wsKey, wsPath, handoffDir, planPath, storePath, parent }
  const job = {
    id: 'upg_606_' + name, epoch: 'epoch-' + name, file: path.join(root, 'upgrade-' + name + '.json'),
    owner: { host: 'fixture', pid: process.pid, dispatch: 'local' }, executorSessionId: '',
    workspaces: [{ wsKey, wsPath }], parentAgent: parent, parentSessionId: parent.session.id,
    pendingWrites: new Set(), terminal: null,
  }
  engine._inflightUpgradeJobs.set(job.id, job)
  const verdict = { overall: 'done', verifiable: true, rows: [{ wsKey, name, phase: 'done', evidence: { dStableEvent: 1, eventCount: 1, stableEventCount: 1, checkpointCount: 1, alreadyEventized: false } }] }
  const cur = { jobId: job.id, epoch: job.epoch, phase: 'running', perWorkspace: [{ wsKey, phase: 'done', evidence: verdict.rows[0].evidence }] }
  return { engine, ws, job, verdict, cur }
}

async function seedRunningState(ws, job, overrides = {}) {
  const beforePlan = await readFile(ws.planPath, 'utf8')
  const state = {
    phase: 'running', jobId: job.id, epoch: job.epoch,
    perWorkspace: [{ wsKey: ws.wsKey, phase: 'pending' }],
    evidenceBaseline: [{ wsKey: ws.wsKey, name: ws.name, dir: ws.wsPath, ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: sha(beforePlan).slice(0, 16) }],
    ...overrides,
  }
  await writeFile(job.file, JSON.stringify(state, null, 2), 'utf8')
  return state
}

try {
  await check('host redraw preserves manual cards, user bytes and anchors while deriving event plan', async () => {
    const { engine, ws, job, verdict, cur } = await fixture('happy')
    const beforeStore = await readFile(ws.storePath)
    const patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    const out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.overall, 'done')
    assert.equal(out.counts.redrawn, 1)
    assert.equal(patch.perWorkspace[0].planRedraw.status, 'redrawn')
    const plan = await readFile(ws.planPath, 'utf8')
    assert.match(plan, /迁移事件-happy/)
    assert.match(plan, /手写结论必须保留/)
    assert.match(plan, /用户原话：不要覆盖这段/)
    assert.match(plan, /mem_0123456789abcdef0123456789abcdef/)
    assert.deepEqual(await readFile(ws.storePath), beforeStore)
    assert.ok((await readdir(path.join(ws.handoffDir, 'archive'))).length >= 1)
    const again = { phase: 'done', perWorkspace: patch.perWorkspace }
    const second = await engine.redrawUpgradePlansPre(ws.parent, job, cur, again, verdict)
    assert.equal(second.counts.unchanged, 1)
    assert.equal(again.perWorkspace[0].planRedraw.status, 'unchanged')
  })

  await check('unqualified events and manifest-external rows are skipped without writes', async () => {
    const { engine, ws, job, verdict, cur } = await fixture('skip')
    const before = await readFile(ws.planPath, 'utf8')
    verdict.rows[0].phase = 'failed'
    verdict.rows[0].evidence.stableEventCount = 0
    cur.perWorkspace.push({ wsKey: 'outside-manifest', phase: 'done', evidence: { stableEventCount: 1 } })
    const patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    const out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.counts.skipped, 1)
    assert.equal(patch.perWorkspace[0].planRedraw.reason, 'event-evidence-insufficient')
    assert.equal(patch.perWorkspace[1].planRedraw.reason, 'not-in-manifest')
    assert.equal(await readFile(ws.planPath, 'utf8'), before)
  })

  await check('stale task, cancelled task and changed workbench parent never redraw', async () => {
    const { engine, ws, job, verdict, cur } = await fixture('guards')
    const before = await readFile(ws.planPath, 'utf8')
    engine._inflightUpgradeJobs.delete(job.id)
    let patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    let out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.rows[0].reason, 'task-not-current')
    engine._inflightUpgradeJobs.set(job.id, job)
    job.cancelled = true
    patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.rows[0].reason, 'task-cancelled')
    job.cancelled = false
    engine._workbenchParent = { session: { id: 'new-hub' } }
    patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.rows[0].reason, 'workbench-parent-changed')
    assert.equal(await readFile(ws.planPath, 'utf8'), before)
  })

  await check('target failure and revision conflict are distinct and prevent done', async () => {
    const { engine, ws, job, verdict, cur } = await fixture('conflict')
    const originalResolve = engine.resolveWriteTargetPre
    engine.resolveWriteTargetPre = async () => ({ ok: false, code: 'target-unreadable' })
    let patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    let out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.rows[0].status, 'failed')
    assert.equal(out.rows[0].reason, 'target-unreadable')
    engine.resolveWriteTargetPre = originalResolve
    const originalWrite = engine.writePlanSnapshot
    engine.writePlanSnapshot = async (_dir, merge) => {
      await merge(await readFile(ws.planPath, 'utf8'))
      return { ok: false, error: 'plan-version-conflict: concurrent edit' }
    }
    patch = { phase: 'done', perWorkspace: cur.perWorkspace }
    out = await engine.redrawUpgradePlansPre(ws.parent, job, cur, patch, verdict)
    assert.equal(out.rows[0].status, 'conflict')
    assert.equal(patch.phase, 'partial')
    assert.match(patch.error, /plan-redraw-incomplete/)
    engine.writePlanSnapshot = originalWrite
  })

  await check('finishUpgradeJobPre keeps event evidence but marks plan conflict as partial', async () => {
    const { engine, ws, job } = await fixture('finish')
    const beforeStore = await readFile(ws.storePath)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    await writeFile(job.file, JSON.stringify({
      phase: 'running', jobId: job.id, epoch: job.epoch,
      perWorkspace: [{ wsKey: ws.wsKey, phase: 'pending' }],
      evidenceBaseline: [{ wsKey: ws.wsKey, name: ws.name, dir: ws.wsPath, ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: sha(beforePlan).slice(0, 16) }],
    }, null, 2), 'utf8')
    engine.writePlanSnapshot = async (_dir, merge) => {
      await merge(await readFile(ws.planPath, 'utf8'))
      return { ok: false, error: 'plan-version-conflict: concurrent editor' }
    }
    const result = await engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'Events migrated' })
    assert.equal(result.ok, true)
    const state = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(state.phase, 'partial')
    assert.match(state.error, /plan-redraw-incomplete/)
    assert.equal(state.perWorkspace[0].evidence.dStableEvent, 1)
    assert.equal(state.perWorkspace[0].planRedraw.status, 'conflict')
    assert.deepEqual(await readFile(ws.storePath), beforeStore)
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
  })

  await check('legacy job with no manifest targets keeps its existing done terminal', async () => {
    const { engine, ws, job } = await fixture('no-manifest')
    job.workspaces = []
    const patch = { phase: 'done', perWorkspace: [] }
    const out = await engine.redrawUpgradePlansPre(ws.parent, job, { perWorkspace: [] }, patch, { rows: [] })
    assert.equal(out.overall, 'skipped')
    assert.equal(out.rows.length, 0)
    assert.equal(patch.phase, 'done')
    assert.equal(patch.error, undefined)
  })

  await check('missing identity and unreadable state fail closed before PLAN redraw', async () => {
    const { engine, ws, job } = await fixture('missing-state')
    const beforePlan = await readFile(ws.planPath, 'utf8')
    await writeFile(job.file, '{}', 'utf8')
    let result = await engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now() })
    assert.equal(result.ok, false)
    assert.equal(result.dropped, true)
    assert.deepEqual(JSON.parse(await readFile(job.file, 'utf8')), {})
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    const broken = await fixture('broken-state')
    await writeFile(broken.job.file, '{not-json', 'utf8')
    result = await broken.engine.finishUpgradeJobPre(broken.ws.parent, broken.job.id, { phase: 'done', finishedAt: Date.now() })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'state-unreadable')
    assert.equal(await readFile(broken.ws.planPath, 'utf8'), beforePlan)
  })

  await check('phase or epoch mismatch fails closed before target resolution', async () => {
    for (const change of [{ phase: 'done' }, { epoch: 'other-epoch' }]) {
      const { engine, ws, job } = await fixture('mismatch-' + Object.keys(change)[0])
      const running = await seedRunningState(ws, job)
      await writeFile(job.file, JSON.stringify({ ...running, ...change }, null, 2), 'utf8')
      const beforePlan = await readFile(ws.planPath, 'utf8')
      let resolveCalls = 0
      engine.resolveWriteTargetPre = async () => { resolveCalls++; return { ok: false, code: 'should-not-run' } }
      const result = await engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now() })
      assert.equal(result.ok, false)
      assert.equal(result.dropped, true)
      assert.equal(resolveCalls, 0)
      assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    }
  })

  await check('resolver barrier cannot redraw after disk job identity is replaced', async () => {
    const { engine, ws, job } = await fixture('resolver-race')
    await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    const beforeStore = await readFile(ws.storePath)
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const originalResolve = engine.resolveWriteTargetPre
    let resolveCalls = 0
    engine.resolveWriteTargetPre = async (...args) => {
      resolveCalls++
      entered.resolve()
      await release.promise
      return originalResolve.apply(engine, args)
    }
    const finishing = engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'late result' })
    await entered.promise
    const replacement = { jobId: 'replacement-job', epoch: 'replacement-epoch', phase: 'running', marker: 'keep-new-state' }
    await writeFile(job.file, JSON.stringify(replacement, null, 2), 'utf8')
    release.resolve()
    const result = await finishing
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'finalization-stale')
    assert.equal(resolveCalls, 1)
    assert.deepEqual(JSON.parse(await readFile(job.file, 'utf8')), replacement)
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    assert.deepEqual(await readFile(ws.storePath), beforeStore)
    assert.equal(engine._inflightUpgradeJobs.has(job.id), false)
    assert.deepEqual(await readdir(path.join(ws.handoffDir, 'archive')).catch(() => []), [])
  })

  await check('PLAN writer barrier rejects a changed workbench parent', async () => {
    const { engine, ws, job } = await fixture('parent-race')
    const running = await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const originalWrite = engine.writePlanSnapshot
    let writerCalls = 0
    engine.writePlanSnapshot = async (...args) => {
      writerCalls++
      entered.resolve()
      await release.promise
      return originalWrite.apply(engine, args)
    }
    const finishing = engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'late result' })
    await entered.promise
    engine._workbenchParent = { session: { id: 'new-hub' } }
    release.resolve()
    const result = await finishing
    assert.equal(result.ok, true)
    assert.equal(writerCalls, 1)
    const settled = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(settled.phase, 'partial')
    assert.match(JSON.stringify(settled.planRedraw), /workbench-parent-changed|finalization-stale|PLAN_FINALIZATION_STALE/)
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    assert.equal(engine._inflightUpgradeJobs.has(job.id), false)
    assert.deepEqual(await readdir(path.join(ws.handoffDir, 'archive')).catch(() => []), [])
  })

  await check('rename barrier linearizes finalization before cancellation waiting on the state lock', async () => {
    const { engine, ws, job } = await fixture('rename-race')
    await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    let attempts = 0
    job.beforePlanRename = async (from, to) => {
      if (++attempts !== 1) return
      entered.resolve()
      await release.promise
      await rename(from, to)
    }
    const finishing = engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'rename barrier' })
    await entered.promise
    const cancelling = engine.cancelUpgradeJobPre(ws.parent, job.id, 'late-cancel')
    assert.equal(job.cancelled, undefined)
    release.resolve()
    const result = await finishing
    assert.equal(result.ok, true)
    assert.equal(attempts, 1)
    const cancelled = await cancelling
    assert.equal(cancelled.ok, false)
    assert.equal(cancelled.reason, 'already-terminal')
    assert.notEqual(await readFile(ws.planPath, 'utf8'), beforePlan)
    const state = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(state.phase, 'done')
    assert.equal(state.cancelled, undefined)
    assert.equal(engine._inflightUpgradeJobs.has(job.id), false)
    assert.equal((await readdir(path.join(ws.handoffDir, 'archive'))).length, 1)
  })

  await check('rename retry revalidates parent identity after transient failure', async () => {
    const { engine, ws, job } = await fixture('rename-retry-parent-race')
    await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    let renameCalls = 0
    job.beforePlanRename = async (from, to) => {
      renameCalls++
      if (renameCalls === 1) {
        engine._workbenchParent = { session: { id: 'new-hub-during-retry' } }
        const error = new Error('injected transient rename contention')
        error.code = 'EPERM'
        throw error
      }
      await rename(from, to)
    }
    const result = await engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'retry guard' })
    assert.equal(result.ok, true)
    assert.equal(renameCalls, 1, 'retry guard refuses before second rename dispatch')
    const state = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(state.phase, 'partial')
    assert.match(JSON.stringify(state.planRedraw), /workbench-parent-changed/)
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    assert.equal(engine._inflightUpgradeJobs.has(job.id), false)
    assert.deepEqual(await readdir(path.join(ws.handoffDir, 'archive')).catch(() => []), [])
    assert.deepEqual((await readdir(ws.handoffDir)).filter(name => name.endsWith('.tmp')), [])
  })

  await check('cancellation that owns the state lock first prevents PLAN projection', async () => {
    const { engine, ws, job } = await fixture('cancel-wins')
    await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    const beforeStore = await readFile(ws.storePath)
    assert.deepEqual(await engine.cancelUpgradeJobPre(ws.parent, job.id, 'cancel-wins'), { ok: true })
    const result = await engine.finishUpgradeJobPre(ws.parent, job.id, { phase: 'done', finishedAt: Date.now(), summary: 'must be dropped' })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'not-inflight')
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    assert.deepEqual(await readFile(ws.storePath), beforeStore)
    const state = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(state.phase, 'cancelled')
    assert.equal(state.error, 'cancel-wins')
    assert.deepEqual(await readdir(path.join(ws.handoffDir, 'archive')).catch(() => []), [])
  })

  await check('real RC1 cancelled terminal reaches finalize and preserves event evidence without PLAN write', async () => {
    const { engine, ws, job } = await fixture('terminal-cancel')
    await seedRunningState(ws, job)
    const beforePlan = await readFile(ws.planPath, 'utf8')
    const beforeStore = await readFile(ws.storePath)
    const provider = { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true } }
    const subagents = {
      providers: new Map([['spawn', provider]]),
      getProvider(name) { return this.providers.get(name) },
      async startActivation() { return { childId: 'cancelled-child', messageId: 'cancelled-message', result: Promise.resolve({ stopReason: 'cancelled', output: [] }), dispose() {} } },
    }
    engine._subagents = subagents
    engine._ctxRef = { get: name => name === 'subagents' ? subagents : undefined }
    engine._workbenchReady = true
    engine._readWorkbench = async () => ({})
    engine.wbOwnerOf = () => 'current'
    engine._wbTokenOf = () => ''
    engine.bumpGenFor = async () => {}
    let terminalError
    try { await engine.runSubagent('fixture', 'auto-memory-upgrade', ws.parent, 1000, undefined, job.id) }
    catch (error) { terminalError = error }
    assert.ok(terminalError)
    assert.equal(terminalError.subagentTerminal, 'cancelled', terminalError.message)
    const result = await engine.finishUpgradeJobPre(ws.parent, job.id, {
      phase: 'failed', finishedAt: Date.now(), error: terminalError.message,
      subagentOutcome: terminalError.subagentOutcome, subagentTerminal: terminalError.subagentTerminal,
      subagentStopReason: terminalError.subagentStopReason, subagentCode: terminalError.subagentCode,
      subagentDiagnostic: terminalError.subagentDiagnostic,
    })
    assert.equal(result.ok, true)
    const state = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(state.phase, 'cancelled')
    assert.equal(state.subagent.terminal, 'cancelled')
    assert.equal(state.perWorkspace[0].phase, 'cancelled')
    assert.equal(state.perWorkspace[0].evidence.stableEventCount, 1)
    assert.equal(await readFile(ws.planPath, 'utf8'), beforePlan)
    assert.deepEqual(await readFile(ws.storePath), beforeStore)
  })
} finally {
  await flushDiagnostics()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
