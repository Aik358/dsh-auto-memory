import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mock } from 'node:test'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'
import { subagentResultReceiptPre } from '../../lib/subagent-compat.js'

const root = await mkdtemp(path.join(tmpdir(), 'dam-maintain-outcomes-'))
process.env.DSH_HOME = root
let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}
const exists = file => stat(file).then(() => true, () => false)
const parent = { session: { id: 'parent-maintain', header: { cwd: root } }, ctx: { get() {} } }

function makeEngine(resultFactory, opts = {}) {
  const engine = Object.create(MemoryEngine.prototype)
  Object.defineProperty(engine, 'state', { value: { notesText: '', logText: '' } })
  const provider = { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true } }
  let starts = 0
  const subagents = {
    providers: new Map([['spawn', provider]]),
    getProvider(name) { return this.providers.get(name) },
    async startActivation() {
      starts++
      const result = resultFactory()
      if (result instanceof Error) { const rejected = Promise.reject(result); rejected.catch(() => {}); return { childId: 'child-maintain', messageId: 'message-maintain', result: rejected, dispose() {} } }
      return { childId: 'child-maintain', messageId: 'message-maintain', result: Promise.resolve(result), dispose() {} }
    },
  }
  Object.assign(engine, {
    config: { subagentTimeoutSeconds: 240, subagentProvider: 'p', subagentModel: 'm' },
    configLoaded: true, _disposed: false, _subagentInflight: 0, _ownSubagents: new WeakSet(),
    _workbenchReady: true, _workbenchParent: parent, _workbenchEpoch: () => '',
    _readWorkbench: async () => ({}), wbOwnerOf: () => 'current', _wbTokenOf: () => '',
    bumpGenFor: async () => {}, _subagents: subagents,
    _ctxRef: { get: name => name === 'subagents' ? subagents : null },
  })
  if (opts.timeout) engine.runSubagentOutcomePre = async () => subagentResultReceiptPre({ stopReason: 'timeout', output: [] })
  if (opts.workbenchBlocked) {
    engine._workbenchReady = false
    engine._workbenchInit = Promise.resolve()
    engine._workbenchFailedAt = Date.now()
    engine._workbenchReason = 'fixture-not-ready'
  }
  if (opts.capacityBlocked) engine._subagentInflight = 3
  const paths = {
    projectDir: opts.projectDir, notesPath: path.join(opts.projectDir, 'MEMORY.md'),
    logPath: path.join(opts.projectDir, '2026-12-13.md'), userDir: path.join(opts.projectDir, 'user'), ws: root,
  }
  engine.resolvePaths = async () => paths
  engine.listDailyLogs = async () => [{ name: '2020-01-01.md', date: '2020-01-01' }]
  engine.readTextSafe = async file => readFile(file, 'utf8').catch(() => '')
  engine.memToday = () => '2026-12-13'
  engine._withDocumentLockPre = async (_file, job) => job()
  engine._withMemoryMutationPre = async (file, job) => job(file)
  engine.writeFull = async (file, text) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text, 'utf8') }
  engine.ensureBudget = async () => ({ ok: true })
  engine.appendText = async (file, text) => { const before = await readFile(file, 'utf8').catch(() => ''); const after = before + text; await writeFile(file, after, 'utf8'); return after }
  return { engine, starts: () => starts }
}

async function fixture(name) {
  const projectDir = path.join(root, name)
  await mkdir(projectDir, { recursive: true })
  const oldLog = path.join(projectDir, '2020-01-01.md')
  const notes = path.join(projectDir, 'MEMORY.md')
  await writeFile(oldLog, '- 08:00 [kind:fact] old durable fact\n', 'utf8')
  await writeFile(notes, '## Project\n- existing note\n', 'utf8')
  return { projectDir, oldLog, notes }
}

try {
  await check('refusal is a terminal failure with no archive, no note write and no retry', async () => {
    const ws = await fixture('refusal')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const beforeNotes = await readFile(ws.notes, 'utf8')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'refusal', output: [] }), { projectDir: ws.projectDir })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 1)
    assert.equal(report.kind, 'failed')
    assert.equal(report.subagent.kind, 'refusal')
    assert.equal(report.subagent.terminal, 'refusal')
    assert.equal(report.subagent.retryable, false)
    assert.match(message, /未归档、未写入/)
    assert.match(message, /不进入自动重试/)
    assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
    assert.equal(await readFile(ws.notes, 'utf8'), beforeNotes)
    assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
    assert.ok(!JSON.stringify(report).includes(parent.session.id))
  })

  await check('retryable no-terminal workbench blocked fails before raw archival', async () => {
    const ws = await fixture('blocked-no-terminal')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const beforeNotes = await readFile(ws.notes, 'utf8')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'completed', output: [{ type: 'text', text: 'should not run' }] }), { projectDir: ws.projectDir, workbenchBlocked: true })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 0)
    assert.equal(report.kind, 'failed')
    assert.equal(report.subagent.kind, 'blocked')
    assert.equal(report.subagent.terminal, '')
    assert.equal(report.retryable, true)
    assert.match(message, /可在既有有界调度中重试/)
    assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
    assert.equal(await readFile(ws.notes, 'utf8'), beforeNotes)
    assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
  })

  await check('retryable no-terminal capacity block fails before raw archival', async () => {
    const ws = await fixture('blocked-capacity')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const beforeNotes = await readFile(ws.notes, 'utf8')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'completed', output: [{ type: 'text', text: 'should not run' }] }), { projectDir: ws.projectDir, capacityBlocked: true })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 0)
    assert.equal(report.kind, 'failed')
    assert.equal(report.subagent.kind, 'blocked')
    assert.equal(report.subagent.reason, 'subagent-capacity')
    assert.equal(report.retryable, true)
    assert.match(message, /可在既有有界调度中重试/)
    assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
    assert.equal(await readFile(ws.notes, 'utf8'), beforeNotes)
    assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
  })

  await check('completed text is the only positive maintain path', async () => {
    const ws = await fixture('completed')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'completed', output: [{ type: 'text', text: '### Durable\n- keep this conclusion' }] }), { projectDir: ws.projectDir })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 1)
    assert.equal(report.kind, 'ok')
    assert.equal(report.subagent.terminal, 'completed')
    assert.match(message, /完成/)
    assert.match(await readFile(ws.notes, 'utf8'), /keep this conclusion/)
    assert.equal(await exists(path.join(ws.projectDir, 'archive', '2020-01-01.md')), true)
    assert.equal(await exists(ws.oldLog), false)
  })

  await check('completed without text uses one bounded raw-archive fallback', async () => {
    const ws = await fixture('empty')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'completed', output: [] }), { projectDir: ws.projectDir })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 1)
    assert.equal(report.kind, 'partial')
    assert.equal(report.subagent.kind, 'empty')
    assert.equal(report.subagent.terminal, 'completed')
    assert.match(message, /部分完成/)
    assert.equal(await exists(path.join(ws.projectDir, 'archive', '2020-01-01.md')), true)
    assert.equal(await exists(ws.oldLog), false)
  })

  await check('timeout remains uncertain/retryable and writes nothing', async () => {
    const ws = await fixture('timeout')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const beforeNotes = await readFile(ws.notes, 'utf8')
    const { engine } = makeEngine(() => ({ stopReason: 'timeout', output: [] }), { projectDir: ws.projectDir, timeout: true })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(report.kind, 'failed')
    assert.equal(report.subagent.terminal, 'timeout')
    assert.equal(report.subagent.retryable, true)
    assert.match(message, /未归档、未写入/)
    assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
    assert.equal(await readFile(ws.notes, 'utf8'), beforeNotes)
    assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
  })

  await check('retryable result rejection is bounded and diagnostics are redacted', async () => {
    const ws = await fixture('retryable')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const secret = 'token=super-secret-value'
    const { engine, starts } = makeEngine(() => Object.assign(new Error('ECONNRESET ' + secret), { code: 'ECONNRESET' }), { projectDir: ws.projectDir })
    let report
    const message = await engine.maintain(30, parent, value => { report = value })
    assert.equal(starts(), 1)
    assert.equal(report.kind, 'failed')
    assert.equal(report.subagent.terminal, 'result-rejected')
    assert.equal(report.subagent.retryable, true)
    assert.ok(!message.includes(secret))
    assert.ok(!JSON.stringify(report).includes(secret))
    assert.match(report.subagent.diagnostic, /secret-redacted/)
    assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
    assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
  })

  await check('scheduled maintain does not retry a terminal refusal', async () => {
    const ws = await fixture('scheduled-refusal')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'refusal', output: [] }), { projectDir: ws.projectDir })
    engine.config = { ...engine.config, consolidateScheduleEnabled: false, maintainScheduleEnabled: true, maintainScheduleTime: '10:00', autoSummaryTimes: [] }
    engine._lastAgent = parent
    engine._scheduleBusy = false
    engine._maintainScheduleDone = ''
    engine.memToday = () => '2026-12-13'
    engine.runtimes = { values: () => [] }
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 13, 10, 0, 0) })
    try {
      engine.tickTime()
      for (let i = 0; i < 200 && engine._scheduleBusy; i++) await new Promise(resolve => setImmediate(resolve))
      assert.equal(starts(), 1)
      assert.equal(engine._scheduleViewSnapshot().maintain.attempts, 1)
      assert.equal(engine._maintainScheduleDone, '')
      mock.timers.tick(60000)
      engine.tickTime()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(starts(), 1)
      assert.equal(engine._scheduleViewSnapshot().maintain.attempts, 1)
      assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
    } finally { mock.timers.reset() }
  })

  await check('scheduled maintain retries a real blocked startup at bounded intervals without archiving', async () => {
    const ws = await fixture('scheduled-blocked')
    const beforeLog = await readFile(ws.oldLog, 'utf8')
    const beforeNotes = await readFile(ws.notes, 'utf8')
    const { engine, starts } = makeEngine(() => ({ stopReason: 'completed', output: [{ type: 'text', text: 'must not execute' }] }), { projectDir: ws.projectDir, workbenchBlocked: true })
    engine.config = { ...engine.config, consolidateScheduleEnabled: false, maintainScheduleEnabled: true, maintainScheduleTime: '10:00', autoSummaryTimes: [] }
    engine._lastAgent = parent
    engine._scheduleBusy = false
    engine._maintainScheduleDone = ''
    engine.memToday = () => '2026-12-14'
    engine.runtimes = { values: () => [] }
    const scheduledOutcomes = []
    const realMaintain = engine.maintain.bind(engine)
    engine.maintain = (days, agent, report) => realMaintain(days, agent, outcome => { scheduledOutcomes.push(outcome); report(outcome) })
    const drain = async () => {
      for (let i = 0; i < 200 && engine._scheduleBusy; i++) await new Promise(resolve => setImmediate(resolve))
      assert.equal(engine._scheduleBusy, false, 'scheduled maintain settles')
    }
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 14, 10, 0, 0) })
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        engine.tickTime()
        await drain()
        assert.equal(engine._scheduleViewSnapshot().maintain.attempts, attempt, JSON.stringify({ attempt, now: Date.now(), day: engine._scheduleViewSnapshot().day, snapshot: engine._scheduleViewSnapshot().maintain, outcome: scheduledOutcomes.at(-1) }))
        assert.equal(starts(), 0)
        mock.timers.tick(60000)
      }
      engine.tickTime()
      await Promise.resolve(); await Promise.resolve()
      assert.equal(engine._scheduleViewSnapshot().maintain.attempts, 3)
      assert.equal(engine._scheduleViewSnapshot().maintain.exhausted, true)
      assert.equal(engine._maintainScheduleDone, '2026-12-14|maintain|10:00')
      assert.equal(await readFile(ws.oldLog, 'utf8'), beforeLog)
      assert.equal(await readFile(ws.notes, 'utf8'), beforeNotes)
      assert.equal(await exists(path.join(ws.projectDir, 'archive')), false)
    } finally { mock.timers.reset() }
  })
} finally {
  await flushDiagnostics()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
