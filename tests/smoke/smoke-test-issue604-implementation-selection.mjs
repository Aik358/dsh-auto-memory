import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  subagentImplementationInventoryPre,
  selectSubagentImplementationPre,
} from '../../lib/subagent-compat.js'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'

const root = await mkdtemp(path.join(tmpdir(), 'dam-604-implementation-'))
process.env.DSH_HOME = root
let pass = 0
let fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}
const provider = (name, options = {}) => ({
  name,
  continuable: options.local !== false,
  inheritsParentContext: options.inheritsParentContext === true,
  capabilities: {
    agentOptions: options.agentOptions !== false,
    agentPreset: options.agentPreset !== false,
    outputSchema: options.outputSchema !== false,
    depthLimit: options.depthLimit !== false,
  },
})
const registry = entries => ({
  providers: new Map(entries.map(([name, value]) => [name, value])),
  getProvider(name) { return this.providers.get(name) },
})
const parent = { session: { id: 'parent-604' }, ctx: { get() {} } }
function engineWith(subagents) {
  const engine = Object.create(MemoryEngine.prototype)
  Object.defineProperty(engine, 'state', { value: {} })
  Object.assign(engine, {
    config: { subagentGcEnabled: false, subagentTimeoutSeconds: 240, subagentProvider: 'llm-provider' },
    configLoaded: true,
    _inflightUpgradeJobs: new Map(), _subagentInflight: 0, _ownSubagents: new WeakSet(),
    _workbenchReady: true, _workbenchParent: parent, _workbenchEpoch: () => '',
    _readWorkbench: async () => ({}), wbOwnerOf: () => 'current', _wbTokenOf: () => '',
    bumpGenFor: async () => {}, _subagents: subagents,
    _ctxRef: { get: name => name === 'subagents' ? subagents : null },
  })
  return engine
}

try {
  await check('getProvider registry prefers qualified spawn over fork', () => {
    const sa = registry([['fork', provider('fork')], ['spawn', provider('spawn')]])
    const selected = selectSubagentImplementationPre(sa, { needsAgentOptions: true })
    assert.equal(selected.ok, true)
    assert.equal(selected.name, 'spawn')
    assert.equal(selected.local, true)
    assert.equal(selected.inventory.source, 'getProvider')
  })

  await check('only qualified fork is selected when spawn is absent', () => {
    const sa = registry([['fork', provider('fork')]])
    const selected = selectSubagentImplementationPre(sa, { needsAgentOptions: true, requireLocal: true })
    assert.equal(selected.ok, true)
    assert.equal(selected.name, 'fork')
  })

  await check('external implementation requires explicit authorization and never satisfies local-only work', () => {
    const sa = registry([['external', provider('external', { local: false })]])
    assert.equal(selectSubagentImplementationPre(sa, { needsAgentOptions: true }).reason, 'no-qualified-implementation')
    assert.equal(selectSubagentImplementationPre(sa, { needsAgentOptions: true, allowExternal: true }).name, 'external')
    assert.equal(selectSubagentImplementationPre(sa, { needsAgentOptions: true, requireLocal: true, allowExternal: true }).reason, 'no-qualified-implementation')
  })

  await check('missing registry and unenumerable getProvider registry report different reasons', () => {
    assert.equal(selectSubagentImplementationPre(null).reason, 'subagents-unavailable')
    assert.equal(selectSubagentImplementationPre({}).reason, 'registry-unavailable')
    const sa = { getProvider() { return undefined } }
    const inventory = subagentImplementationInventoryPre(sa)
    assert.equal(inventory.enumerable, false)
    assert.equal(inventory.reason, 'registry-unenumerable')
    assert.equal(selectSubagentImplementationPre(sa).reason, 'registry-unenumerable')
  })

  await check('legacy list stays compatible but unknown implementations require external authorization', () => {
    assert.equal(selectSubagentImplementationPre({ list: () => ['custom', 'spawn'] }).name, 'spawn')
    const custom = { list: () => ['custom'] }
    const defaultSelection = selectSubagentImplementationPre(custom, { allowExternal: false })
    assert.equal(defaultSelection.ok, false)
    assert.equal(defaultSelection.reason, 'no-qualified-implementation')
    assert.equal(selectSubagentImplementationPre(custom, { allowExternal: true }).name, 'custom')
    assert.equal(selectSubagentImplementationPre({ list: () => ['custom'] }, { requireLocal: true }).reason, 'no-qualified-implementation')
    assert.equal(selectSubagentImplementationPre({ list: () => ['fork'] }, { requireLocal: true }).name, 'fork')
  })

  await check('dispatch keeps implementation name separate from agentOptions LLM provider', async () => {
    const seen = []
    const sa = registry([['spawn', provider('spawn')], ['fork', provider('fork')]])
    sa.startActivation = async spec => {
      seen.push(spec)
      return { childId: 'child-604', messageId: 'message-604', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'OK' }] }) }
    }
    const outcome = await engineWith(sa).runSubagentOutcomePre('fixed task', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'ok')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].provider, 'spawn')
    assert.equal(seen[0].agentOptions.provider, 'llm-provider')
    assert.equal(seen[0].delivery, 'caller')
  })

  await check('provider changed during startup is rejected once without fallback', async () => {
    let attempts = 0
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => {
      attempts++
      throw Object.assign(new Error('subagent provider "spawn" changed during startup'), { code: 'PROVIDER_CHANGED' })
    }
    const outcome = await engineWith(sa).runSubagentOutcomePre('fixed task', 'auto-memory-summarize', parent)
    assert.equal(attempts, 1)
    assert.equal(outcome.kind, 'blocked')
    assert.equal(outcome.terminal, 'start-rejected')
    assert.equal(outcome.code, 'PROVIDER_CHANGED')
  })

  await check('contract probe and fixed-answer run probe share the same implementation inventory', async () => {
    const seen = []
    const sa = registry([['fork', provider('fork')]])
    sa.startActivation = async spec => {
      seen.push(spec)
      return { childId: 'probe-child', messageId: 'probe-message', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'OK' }] }), dispose() {} }
    }
    const engine = engineWith(sa)
    const contract = await engine.subagentProbeContract()
    assert.equal(contract.implementation.source, 'getProvider')
    assert.deepEqual(contract.implementation.providers.map(row => row.name), ['fork'])
    const run = await engine.subagentProbeRun({ text: 'Reply OK only.' })
    assert.equal(run.ok, true)
    assert.equal(run.provider, 'fork')
    assert.equal(run.dispatch.accepted, true)
    assert.equal(run.result.textBlocks, 1)
    assert.equal(run.result.hasText, true)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].parent, parent)
    assert.equal(seen[0].delivery, 'caller')
    assert.equal(contract.sendMessageToolMarked, null)
    assert.equal(contract.returnGuidanceWillInject, null)
  })

  await check('run probe distinguishes accepted dispatch from a rejected result', async () => {
    const sa = registry([['fork', provider('fork')]])
    sa.startActivation = async () => ({
      childId: 'probe-rejected-child', messageId: 'probe-rejected-message',
      result: Promise.reject(Object.assign(new Error('account quota exhausted'), { code: 'ACCOUNT_QUOTA' })),
      dispose() {},
    })
    const run = await engineWith(sa).subagentProbeRun({ text: 'Reply OK only.' })
    assert.equal(run.dispatch.accepted, true)
    assert.equal(run.ok, false)
    assert.equal(run.error.terminal, 'result-rejected')
    assert.equal(run.error.code, 'ACCOUNT_QUOTA')
  })
} finally {
  await flushDiagnostics()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
