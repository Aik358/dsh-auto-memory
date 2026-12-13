import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mock } from 'node:test'
import { subagentResultReceiptPre } from '../../lib/subagent-compat.js'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'

const root = await mkdtemp(path.join(tmpdir(), 'dam-604-rc1-receipts-'))
process.env.DSH_HOME = root
let pass = 0
let fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}
const nextTick = () => new Promise(resolve => setImmediate(resolve))
const parent = { session: { id: 'parent-604-receipt' }, ctx: { get() {} } }
const provider = name => ({ name, continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true } })
const registry = entries => ({
  providers: new Map(entries.map(([name, value]) => [name, value])),
  getProvider(name) { return this.providers.get(name) },
})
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
const activation = result => ({ childId: 'child-receipt', messageId: 'message-receipt', result: Promise.resolve(result), dispose() {} })

try {
  await check('RC1 completed text is the only successful writable receipt', async () => {
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => activation({ stopReason: 'completed', output: [{ type: 'text', text: 'OK' }] })
    const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'ok')
    assert.equal(outcome.text, 'OK')
    assert.equal(outcome.terminal, 'completed')
    assert.equal(outcome.textBlocks, 1)
  })

  await check('completed without text remains empty and never becomes a parent notification', async () => {
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => activation({ stopReason: 'completed', output: [] })
    const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'empty')
    assert.equal(outcome.reason, 'completed-without-text')
    assert.equal(outcome.text, undefined)
  })

  await check('ordinary result rejection preserves code and is not retried as a legacy shape', async () => {
    let attempts = 0
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => {
      attempts++
      return { childId: 'child-rejected', messageId: 'message-rejected', result: Promise.reject(Object.assign(new Error('account quota exhausted'), { code: 'ACCOUNT_QUOTA' })), dispose() {} }
    }
    const engine = engineWith(sa)
    const outcome = await engine.runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(attempts, 1)
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.terminal, 'result-rejected')
    assert.equal(outcome.code, 'ACCOUNT_QUOTA')
    assert.match(outcome.reason, /ACCOUNT_QUOTA/)
  })

  await check('NO_PROVIDER, UNAUTHORIZED and PROVIDER_CHANGED reject startup once without nested retry', async () => {
    for (const code of ['NO_PROVIDER', 'UNAUTHORIZED', 'PROVIDER_CHANGED']) {
      let attempts = 0
      const sa = registry([['spawn', provider('spawn')]])
      sa.startActivation = async () => { attempts++; throw Object.assign(new Error(code + ' fixture'), { code }) }
      const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
      assert.equal(attempts, 1, code)
      assert.equal(outcome.kind, 'blocked', code)
      assert.equal(outcome.terminal, 'start-rejected', code)
      assert.equal(outcome.code, code)
    }
  })

  await check('RC1 diagnostic survives after the child handle is cleaned up', async () => {
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => activation({ stopReason: 'error', output: [], diagnostic: 'Subagent failure (code: ACCOUNT_QUOTA; HTTP status: 402)' })
    const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.terminal, 'execution-failed')
    assert.equal(outcome.code, 'ACCOUNT_QUOTA')
    assert.match(outcome.reason, /ACCOUNT_QUOTA/)
    assert.match(outcome.diagnostic, /HTTP status: 402/)
    assert.equal(outcome.text, undefined)
  })

  await check('child session terminal error remains a fallback when RC1 diagnostic is absent', async () => {
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => ({
      childId: 'child-session', messageId: 'message-session',
      localAgent: { session: { snapshotEvents: () => [{ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'provider p model m does not support effort max' } } } }] } },
      result: Promise.resolve({ stopReason: 'error', output: [] }), dispose() {},
    })
    const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.terminal, 'execution-failed')
    assert.equal(outcome.code, 'UNSUPPORTED_REASONING_EFFORT')
    assert.match(outcome.reason, /UNSUPPORTED_REASONING_EFFORT/)
  })

  await check('cancelled and timeout terminals are distinct from execution failure', async () => {
    const decoded = subagentResultReceiptPre({ stopReason: 'cancelled', output: [{ type: 'text', text: 'partial' }] })
    assert.equal(decoded.kind, 'failed')
    assert.equal(decoded.terminal, 'cancelled')
    assert.equal(decoded.text, undefined)
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-13T00:00:00Z') })
    try {
      const sa = registry([['spawn', provider('spawn')]])
      sa.startActivation = async () => ({ childId: 'timeout-child', messageId: 'timeout-message', result: new Promise(() => {}), dispose() {} })
      const running = engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
      await nextTick()
      mock.timers.tick(240000)
      const outcome = await running
      assert.equal(outcome.kind, 'uncertain')
      assert.equal(outcome.terminal, 'timeout')
      assert.equal(outcome.timeoutMs, 240000)
    } finally { mock.timers.reset() }
  })

  await check('RC1 blocked terminal is surfaced as refusal failure and never as empty success', () => {
    const decoded = subagentResultReceiptPre({ stopReason: 'refusal', output: [] })
    assert.equal(decoded.kind, 'refusal')
    assert.equal(decoded.terminal, 'refusal')
    assert.equal(decoded.reason, 'subagent-stop-refusal')
    assert.equal(decoded.retryable, false)
    assert.equal(decoded.text, undefined)
  })

  await check('unknown activation receipt without stopReason is uncertain, while legacy one-shot stays compatible', async () => {
    const modern = registry([['spawn', provider('spawn')]])
    modern.startActivation = async () => activation({ output: [{ type: 'text', text: 'must not write' }] })
    const unknown = await engineWith(modern).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(unknown.kind, 'uncertain')
    assert.equal(unknown.reason, 'missing-stop-reason')
    assert.equal(unknown.text, undefined)
    const legacy = { list: () => ['spawn'], start: async () => ({ result: Promise.resolve({ output: [{ type: 'text', text: 'legacy OK' }] }) }) }
    const compatible = await engineWith(legacy).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(compatible.kind, 'ok')
    assert.equal(compatible.text, 'legacy OK')
  })

  await check('completed receipt with diagnostic is not treated as success', () => {
    const decoded = subagentResultReceiptPre({ stopReason: 'completed', output: [{ type: 'text', text: 'partial' }], diagnostic: 'Subagent failure (code: UNKNOWN)' })
    assert.equal(decoded.kind, 'failed')
    assert.equal(decoded.terminal, 'result-rejected')
    assert.equal(decoded.text, undefined)
  })

  await check('diagnostic text is bounded and credential shapes are redacted', async () => {
    const sa = registry([['spawn', provider('spawn')]])
    sa.startActivation = async () => ({ childId: 'secret-child', messageId: 'secret-message', result: Promise.reject(new Error('Authorization: Bearer abc123XYZ ' + 'x'.repeat(800))), dispose() {} })
    const outcome = await engineWith(sa).runSubagentOutcomePre('task', 'auto-memory-summarize', parent)
    assert.equal(outcome.terminal, 'result-rejected')
    assert.ok(!outcome.diagnostic.includes('abc123XYZ'))
    assert.match(outcome.diagnostic, /secret-redacted/)
    assert.ok(outcome.diagnostic.length <= 500)
  })
} finally {
  await flushDiagnostics()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
