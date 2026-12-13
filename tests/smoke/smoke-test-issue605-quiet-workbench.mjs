import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'

const root = await mkdtemp(path.join(tmpdir(), 'dam-605-quiet-'))
process.env.DSH_HOME = root
let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}

function fixture({ quiet = false, initial = {}, verify } = {}) {
  const engine = new MemoryEngine()
  engine.config = {
    ...engine.config,
    workbenchEnabled: true,
    workbenchQuiet: quiet,
    workbenchRoot: path.join(root, 'hub'),
    autoArchiveDays: 2,
    subagentGcEnabled: false,
  }
  engine.configLoaded = true
  engine._disposed = false
  let state = { version: 2, ...initial }
  let prompts = 0, creates = 0, renames = 0, deletes = 0, routes = 0
  const parent = { session: { id: 'hub-parent' }, ctx: { get() {} } }
  const sc = {
    async prompt() { prompts++; return { ok: true } },
    async create() { creates++; return { sessionId: 'hub-new-' + creates } },
    async rename() { renames++; return { ok: true } },
  }
  engine._sessionController = sc
  engine._workbenchParent = parent
  engine._workbenchCwd = () => path.join(root, 'hub')
  engine._workbenchEpoch = () => 'epoch-605'
  engine._workbenchPeriodDays = () => 2
  engine._workbenchEpochToken = (epoch, sid) => epoch + '-' + sid
  engine._pruneStaleWorkbenchWorkspaces = async () => 0
  engine._readWorkbench = async () => state
  engine._writeWorkbench = async next => { state = { ...next }; return { ok: true } }
  engine._applyWorkbenchRoute = async () => { routes++; return { ok: true } }
  engine._agentBySessionId = () => parent
  engine._permPresets = () => ({ set() {} })
  engine._workbenchPermissionPreset = () => 'workspace-write'
  engine._workspaceRegistry = {
    list: () => [{ id: 'ws-hub', path: path.join(root, 'hub'), sessionIds: [] }],
    async create() { return { id: 'ws-hub' } },
    async delete() { deletes++; return true },
  }
  engine._ctxRef = { get: name => name === 'agents' ? { create: async () => ({ agent: parent }) } : name === 'sessionController' ? sc : undefined }
  let verifyCalls = 0
  engine._verifyWorkbench = async () => {
    verifyCalls++
    if (verify) return verify(verifyCalls, state)
    return { ok: true, sessionId: state.sessionId || 'hub-parent' }
  }
  return {
    engine, sc, parent,
    get state() { return state },
    get prompts() { return prompts },
    get creates() { return creates },
    get renames() { return renames },
    get deletes() { return deletes },
    get routes() { return routes },
  }
}

try {
  await check('workbenchQuiet defaults false and missing key keeps legacy visibility behavior', async () => {
    const f = fixture()
    assert.equal(f.engine.config.workbenchQuiet, false)
    const sent = await f.engine._ensureWorkbenchVisible('sid-default', {})
    assert.equal(sent, true)
    assert.equal(f.prompts, 1)
    assert.ok(f.state.visibleAt)
  })

  await check('quiet mode skips only the initialization prompt and never writes visibleAt', async () => {
    const f = fixture({ quiet: true })
    const st = { sessionId: 'sid-quiet' }
    const sent = await f.engine._ensureWorkbenchVisible('sid-quiet', st)
    assert.equal(sent, false)
    assert.equal(f.prompts, 0)
    assert.equal(Object.prototype.hasOwnProperty.call(st, 'visibleAt'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(f.state, 'visibleAt'), false)
  })

  await check('quiet reuse remains ready, applies route and preserves the existing session', async () => {
    const f = fixture({ quiet: true, initial: { sessionId: 'hub-existing', phase: 'active', current: { sessionId: 'hub-existing' } } })
    const out = await f.engine.ensureWorkbench({ consent: true })
    assert.equal(out.ok, true)
    assert.equal(out.reused, true)
    assert.equal(out.sessionId, 'hub-existing')
    assert.equal(f.engine._workbenchReady, true)
    assert.equal(f.prompts, 0)
    assert.equal(f.creates, 0)
    assert.equal(f.deletes, 0)
    assert.equal(f.routes, 1)
    assert.equal(f.state.visibleAt, undefined)
  })

  await check('quiet creation still creates and readies the hub without seeding visibility', async () => {
    const f = fixture({ quiet: true, verify: (n, state) => n === 1 ? { ok: false, reason: 'no-state' } : { ok: true, sessionId: state.sessionId } })
    const out = await f.engine.ensureWorkbench({ consent: true })
    assert.equal(out.ok, true)
    assert.equal(out.reused, false)
    assert.equal(f.creates, 1)
    assert.equal(f.renames, 1)
    assert.equal(f.prompts, 0)
    assert.equal(f.deletes, 0)
    assert.equal(f.routes, 1)
    assert.equal(f.engine._workbenchReady, true)
    assert.equal(f.state.visibleAt, undefined)
    assert.equal(f.state.consentGranted, true)
  })

  await check('quiet rotation creates a new epoch, keeps previous and does not prompt', async () => {
    const f = fixture({
      quiet: true,
      initial: { sessionId: 'hub-old', phase: 'active', current: { sessionId: 'hub-old' }, previous: { sessionId: 'hub-older' } },
      verify: () => ({ ok: true, sessionId: 'hub-old' }),
    })
    const out = await f.engine.ensureWorkbench({ consent: true, rotate: true })
    assert.equal(out.ok, true)
    assert.equal(out.reused, false)
    assert.equal(f.creates, 1)
    assert.equal(f.prompts, 0)
    assert.equal(f.deletes, 0)
    assert.equal(f.state.sessionId, 'hub-new-1')
    assert.equal(f.state.previous.sessionId, 'hub-old')
    assert.equal(f.state.visibleAt, undefined)
  })

  await check('legacy creation still prompts once and records visibleAt', async () => {
    const f = fixture({ quiet: false, verify: (n, state) => n === 1 ? { ok: false, reason: 'no-state' } : { ok: true, sessionId: state.sessionId } })
    const out = await f.engine.ensureWorkbench({ consent: true })
    assert.equal(out.ok, true)
    assert.equal(f.prompts, 1)
    assert.ok(f.state.visibleAt)
  })

  await check('explicit status remains readable in quiet mode', async () => {
    const f = fixture({ quiet: true, initial: { sessionId: 'hub-existing', phase: 'active', current: { sessionId: 'hub-existing' } } })
    await f.engine.ensureWorkbench({ consent: true })
    const st = await f.engine.workbenchStatus()
    assert.equal(st.ready, true)
    assert.equal(st.state.sessionId, 'hub-existing')
    assert.equal(st.quiet, true)
  })
} finally {
  await flushDiagnostics()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
