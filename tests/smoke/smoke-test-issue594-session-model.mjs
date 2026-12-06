import assert from 'node:assert/strict'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'

let pass = 0
let fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + (error?.stack || error)) }
}

const engine = new MemoryEngine()
engine.config = { ...engine.config, subagentProvider: 'workbench-provider', subagentModel: 'workbench-model' }
let globalSelectCalls = 0
let validationFailure = null
const validated = []
const selections = []
const sessionAgent = {
  session: { id: 'workbench-session' },
  model: { select: async value => { selections.push(value) } },
}
engine._workbenchParent = sessionAgent
engine._ctxRef = {
  get(name) {
    if (name === 'llm') return {
      resolveCallConfig: async value => {
        if (validationFailure) throw validationFailure
        validated.push(value)
        return value
      },
    }
    if (name === 'agents') return { get: id => id === sessionAgent.session.id ? sessionAgent : undefined }
    if (name === 'sessionController') return { selectModel: async () => { globalSelectCalls++ } }
    return undefined
  },
}

await check('new workbench session selection is validated and stays session-local', async () => {
  const result = await engine._applyWorkbenchRoute('workbench-session')
  assert.deepEqual(result, { ok: true, provider: 'workbench-provider', model: 'workbench-model' })
  assert.deepEqual(validated.at(-1), { provider: 'workbench-provider', model: 'workbench-model' })
  assert.deepEqual(selections.at(-1), { provider: 'workbench-provider', model: 'workbench-model' })
  assert.equal(globalSelectCalls, 0, 'sessionController.selectModel must not save agent-default-model')
})

await check('reused workbench session resolves its agent and still avoids global defaults', async () => {
  engine._workbenchParent = null
  const result = await engine._applyWorkbenchRoute('workbench-session')
  assert.equal(result.ok, true)
  assert.equal(selections.length, 2)
  assert.equal(globalSelectCalls, 0)
})

await check('invalid route is rejected before session selection', async () => {
  validationFailure = new Error('UNKNOWN_MODEL fixture')
  const before = selections.length
  const result = await engine._applyWorkbenchRoute('workbench-session')
  assert.equal(result.ok, false)
  assert.match(result.reason, /UNKNOWN_MODEL/)
  assert.equal(selections.length, before)
  assert.equal(globalSelectCalls, 0)
})

await check('unregistered workbench agent fails closed', async () => {
  validationFailure = null
  const result = await engine._applyWorkbenchRoute('missing-session')
  assert.deepEqual(result, { ok: false, reason: 'no-agent-model' })
  assert.equal(globalSelectCalls, 0)
})

await flushDiagnostics()
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
