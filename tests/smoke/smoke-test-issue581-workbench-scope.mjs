import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const previousHome = process.env.DSH_HOME
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'issue581-workbench-scope-'))
const home = path.join(tmp, '.dsh')
fs.mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home
const { MemoryEngine } = await import('../lib/audit-engine.mjs?issue581-scope')

function fixture(consentGranted, verify) {
  const engine = new MemoryEngine()
  engine.configLoaded = true
  engine.config.workbenchEnabled = true
  engine.config.workbenchRoot = home
  let stored = { consentGranted }
  let createCount = 0
  let currentPreset = ''
  let verifyCount = 0
  engine._readWorkbench = async () => stored
  engine._writeWorkbench = async value => { stored = value; return true }
  engine._pruneStaleWorkbenchWorkspaces = async () => {}
  engine._workspaceRegistry = { list: () => [], create: async directory => ({ id: 'hub-ws', path: directory }) }
  const agents = { create: async ({ sessionId, meta }) => { createCount++; return { agent: { session: { id: sessionId, header: { cwd: meta.cwd } } } } } }
  const presets = { set: (_session, preset) => { currentPreset = preset }, current: () => currentPreset }
  engine._ctxRef = { get: key => key === 'agents' ? agents : key === 'permissionPresets' ? presets : null }
  engine._verifyWorkbench = async now => verify(++verifyCount, now, engine)
  engine._ensureWorkbenchVisible = async () => {}
  engine._applyWorkbenchRoute = async () => ({ ok: true })
  return { engine, get creates() { return createCount }, get preset() { return currentPreset }, get saved() { return stored } }
}

try {
  const firstUse = fixture(false, async () => ({ ok: false, reason: 'permission-mismatch', sessionId: 'old' }))
  const declined = await firstUse.engine.ensureWorkbench()
  assert.equal(declined.needPrompt, true, 'first setup without recorded consent stays in the consent gate')
  assert.equal(firstUse.creates, 0, 'first setup without consent never creates a session')

  const priorConsent = fixture(true, async (count, now, engine) => count === 1
    ? ({ ok: false, reason: 'permission-mismatch', sessionId: 'old' })
    : ({ ok: true, reason: 'ok', sessionId: 'new', epoch: engine._workbenchEpoch(now) }))
  assert.equal(priorConsent.engine._workbenchPermissionPreset(), 'workspace-write', 'workbench root equal to DSH_HOME maps to workspace-write')
  const repaired = await priorConsent.engine.ensureWorkbench()
  assert.equal(repaired.ok, true, 'persisted consent authorizes bounded self-repair after a root/permission mismatch')
  assert.equal(priorConsent.creates, 1, 'quiet repair creates exactly one replacement')
  assert.equal(priorConsent.preset, 'workspace-write', 'replacement uses the root-derived permission preset')
  assert.equal(priorConsent.saved.permission, 'workspace-write', 'new preset persists for verification after restart')
  assert.equal(priorConsent.saved.consentGranted, true, 'prior consent persists across self-repair')
  const reused = await priorConsent.engine.ensureWorkbench()
  assert.equal(reused.reused, true, 'the next verification reuses the repaired workbench')
  assert.equal(priorConsent.creates, 1, 'repeated verification does not create another workbench')

  const conflict = fixture(true, async () => ({ ok: false, reason: 'session-not-loaded', resolveError: 'writer-held', sessionId: 'held' }))
  const refusedTakeover = await conflict.engine.ensureWorkbench()
  assert.equal(refusedTakeover.reason, 'host-conflict', 'persisted consent never auto-takes over a live host writer')
  assert.equal(refusedTakeover.consentRequired, true, 'multi-host takeover still needs current explicit consent')
  assert.equal(conflict.creates, 0, 'live host conflict never silently creates a second workbench')

  console.log('PASS #581: scoped preset, first-use consent, prior-consent quiet repair, reuse, host-conflict refusal')
} finally {
  if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome
  fs.rmSync(tmp, { recursive: true, force: true })
}
