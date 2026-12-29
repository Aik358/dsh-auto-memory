import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as zlib from 'node:zlib'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'
import { findSessionModelPre, parseModelWindowsPre, pickWindowPre, scanPressureSignalsPre } from '../../lib/water-window.js'

const home = await mkdtemp(path.join(tmpdir(), 'dam-588-water-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home
const cwd = path.join(home, 'project')
await mkdir(cwd)
after(async () => {
  await flushDiagnostics()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

const header = (seq, provider, maxTokens, model = 'shared') => ({ seq, type: 'request/header', data: { header: { config: { provider, model, maxTokens } } } })
const context = (seq, provider, contextWindow, model = 'shared') => ({ seq, type: 'request/context', data: { provider, model, contextWindow } })
const attempt = (seq, failure) => ({ seq, type: 'assistant/attempt', data: { stream: [{ chunk: { type: 'finish', reason: { kind: 'error', failure } } }] } })
const overflow = attempt(3, { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'maximum context length is 24,000 tokens. However, you requested 26,000 tokens (24,000 in the messages, 2,000 in the completion).' })
const pressure = (events) => scanPressureSignalsPre(events, { currentRouteOnly: true })

function makeAgent(id, provider, width, used, compaction) {
  const agent = { session: { id, header: { id, cwd }, events: [header(1, provider, 2000), context(2, provider, width)] }, used }
  agent.ctx = { get: (service) => service === 'compaction' ? compaction : service === 'tokenMeter'
    ? { measure: () => ({ totalTokens: agent.used, baseline: { kind: 'usage' } }) } : undefined }
  return agent
}

function makeEngine(config = {}) {
  const engine = new MemoryEngine()
  // Memory V2 双组契约：本套件测旧水位时间戳骨架账本刷新逻辑，显式启用 legacy_files（waterLevelAutoHandoff 由各用例显式给出）；
  // V2 默认（projectionMode=event_views）不写时间戳账本的行为由 smoke-test-mv2-final-boundaries / Astra 水位双门测试覆盖。
  Object.assign(engine.config, { boardMode: 'graph', projectionMode: 'legacy_files', ...config })
  engine.configLoaded = true
  engine.resolvePathsForSession = async () => ({ handoffDir: cwd, wsBound: false })
  engine.isUnattendedNow = () => false
  return engine
}

test('nested exact routes and a 32K declared window beat fallback estimates', async () => {
  const windows = parseModelWindowsPre([
    '- id: llm-pi-ai', '  config:', '    providers:', '      p1:', '        models:',
    '          - id: shared', '            contextWindow: 32000', '      p2:', '        models:',
    '          - id: shared', '            contextWindow: 64000',
  ].join('\n'))
  assert.equal(pickWindowPre(windows, 'p1', 'shared', true), 32000)
  assert.equal(pickWindowPre(windows, 'p2', 'shared', true), 64000)
  assert.equal(pickWindowPre(windows, 'unregistered', 'shared', true), 0)
  const engine = makeEngine()
  const agent = makeAgent('route-case', 'route-small', 32000, 16000)
  const initial = await engine.checkWaterLevel(agent)
  assert.equal(initial.window, 32000)
  assert.equal(initial.ratio, 0.5)
  assert.equal(initial.source, 'official-context')
  agent.session.events.push(overflow, header(4, 'route-new'))
  assert.deepEqual(findSessionModelPre(agent.session.events), {
    provider: 'route-new', model: 'shared', contextWindow: 0, maxTokens: 0,
  })
  const missing = await engine.checkWaterLevel(agent)
  assert.equal(missing.source, 'fallback')
  assert.equal(missing.reserve, 0)
  assert.equal(missing.hard, false)
  assert.equal(missing.modelKnown, false)
  agent.session.events.push(context(5, 'route-new', 64000))
  engine.config.waterLevelWindowTokens = 50000
  assert.equal((await engine.checkWaterLevel(agent)).window, 50000)
})

test('only scoped overflow evidence and committed replacement affect pressure', () => {
  const base = [header(1, 'a', 2000), context(2, 'a', 32000), overflow]
  assert.equal(pressure(base).overflow.windowTokens, 24000)
  assert.equal(pressure([...base, header(4, 'b')]).overflow, null)
  const started = [...base, { seq: 4, type: 'compaction/start', data: { compactionId: 'c' } },
    { seq: 5, type: 'compaction/summary', data: { compactionId: 'c' } }]
  const replaced = [...started, { seq: 6, type: 'user/message', surfaceOp: { op: 'replace' },
    data: { source: { kind: 'compact-checkpoint', compactionId: 'c' } }, sourceEventSeqs: [4, 5] }]
  const failed = [...replaced, { seq: 7, type: 'compaction/end', data: { compactionId: 'c', error: 'failed' } }]
  assert.equal(pressure(started).compactionSeq, 0)
  assert.equal(pressure(failed).compactionSeq, 0)
  assert.equal(pressure(failed).overflow.seq, 3)
  const committed = [...replaced, { seq: 7, type: 'compaction/end', data: { compactionId: 'c' } }]
  assert.equal(pressure(committed).compactionSeq, 5)
  assert.equal(pressure(committed).overflow, null)
  assert.equal(pressure([{ seq: 9, type: 'compaction/summary' }]).compactionSeq, 9)
  for (const failure of [{ status: 403, code: 'ACCOUNT_QUOTA', message: 'maximum context length is 32 tokens' },
    { status: 400, code: 'INVALID_REQUEST', message: 'Range of input length should be [1, 32000]' }]) {
    assert.equal(pressure([attempt(9, failure)]).overflow, null)
  }
  const unnumbered = pressure([attempt(9, { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'route capacity exceeded' })]).overflow
  assert.equal(unnumbered.seq, 9)
  assert.equal(unnumbered.windowTokens, 0)
})

test('live exact compaction policy and legacy tuple selection keep complete parameters', () => {
  const engine = makeEngine({ waterLevelAutoMargin: 1 })
  engine._officialParamsCache = { at: Date.now(), scanned: [
    { preset: 'a', ratio: 0.6, headroomTokens: 1000 },
    { preset: 'b', ratio: 0.8, headroomTokens: 50000 },
  ] }
  assert.equal(engine._resolveWaterLevelPre(100000, 10000, { provider: 'p', model: 'shared' }).officialTokens, 40000)
  const compaction = { config: { auto: true, thresholdRatio: 0.65, headroomTokens: 1000,
    modelPolicies: [{ provider: 'p', model: 'shared', headroomTokens: 50000 }] } }
  const agent = makeAgent('host-config', 'p', 100000, 50000, compaction)
  assert.equal(engine._resolveWaterLevelPre(100000, 10000, { provider: 'p', model: 'shared' }, agent).officialTokens, 40000)
  engine.config.officialHeadroomTokens = 0
  const explicit = engine._resolveWaterLevelPre(100000, 10000, { provider: 'p', model: 'shared' }, agent)
  assert.equal(explicit.officialTokens, 65000)
  assert.equal(explicit.source, 'plugin-config+host-compaction')
})

test('advisory, panel and review card use the correct session and separate trigger thresholds', async () => {
  const engine = makeEngine({ autoContinueEnabled: true, waterLevelAutoHandoff: false,
    officialCompactionRatio: 0.65, officialHeadroomTokens: 0, waterLevelAutoMargin: 0.7,
    promptLayerOverrides: { snapshotWaterTitle: 'WATER_MARKER', snapshotWaterBody: 'WATER_PCT={pct}' } })
  const a = makeAgent('session-a588', 'p', 32000, 16000)
  const b = makeAgent('session-b588', 'q', 64000, 6400)
  const soft = await engine.checkWaterLevel(a)
  await engine.checkWaterLevel(b)
  assert.match(engine.renderMemoryDynamic({ agent: a }), /WATER_PCT=50/)
  assert.doesNotMatch(engine.renderMemoryDynamic({ agent: b }), /WATER_MARKER/)
  const waterA = (await engine.handoffPanelData(null, a.session.id)).waterLevel
  const waterB = (await engine.handoffPanelData(null, b.session.id)).waterLevel
  assert.equal(waterA.ratio, 0.5)
  assert.equal(waterA.threshold, 0.65 * 0.7)
  assert.equal(waterA.thresholdMode, 'auto')
  assert.equal(waterB.ratio, 0.1)
  assert.equal(waterB.window, 64000)
  engine.armAutoContinue(a, soft)
  assert.equal(engine.autoContinueState(a.session.id).armed, null)
  engine.state.waterLevelRing = 0.9
  engine.state.waterLevelWall = 77777
  a.used = 6000
  a.session.events.push(overflow)
  const hard = await engine.checkWaterLevel(a)
  assert.equal(hard.ratio, 0.25)
  assert.equal(hard.hard, true)
  engine.armAutoContinue(a, hard)
  const armed = engine.autoContinueState(a.session.id).armed
  assert.equal(armed.ratio, hard.decisionRatio)
  assert.equal(armed.measuredRatio, 0.25)
  assert.equal(armed.ring, 0.25)
  assert.equal(armed.wall, 22000)
  assert.equal(armed.hardReason, 'overflow')
  assert.equal(engine.autoContinueState(b.session.id).armed, null)
  engine.rememberWaterRecord('old-row', { ratio: 0.18, at: Date.now() })
  const old = (await engine.handoffPanelData(null, 'old-row')).waterLevel
  assert.equal(old.ratio, 0.18)
  assert.equal(old.thresholdMode, '')
})

test('material claim waits for write success and failed work can retry after cooldown', async () => {
  const engine = makeEngine({ autoContinueEnabled: true, handoffEnabled: true, waterLevelAutoHandoff: true,
    waterLevelThresholdMode: 'fixed', waterLevelThreshold: 0.45 })
  const agent = makeAgent('write-receipt', 'fixture', 32000, 16000)
  engine.resolvePaths = async () => ({ projectDir: cwd, handoffDir: cwd, logPath: path.join(cwd, 'log.md'), notesPath: path.join(cwd, 'notes.md') })
  let resolveWrite
  let started
  const writeStarted = new Promise((resolve) => { started = resolve })
  let writes = 0
  engine.writeHandoffLedger = async () => {
    writes++
    started()
    return new Promise((resolve) => { resolveWrite = resolve })
  }
  const first = engine.checkWaterLevel(agent)
  assert.equal(await Promise.race([writeStarted.then(() => true), first.then(() => false)]), true)
  const rt = engine.runtimeFor(agent)
  try {
    assert.equal(rt.waterLevelAutoHandoffDone, undefined)
    await engine.checkWaterLevel(agent)
    assert.equal(writes, 1)
  } finally {
    resolveWrite({ ok: false, error: 'fixture write refused' })
    await first
  }
  assert.equal(rt.waterLevelAutoHandoffDone, undefined)
  assert.equal(rt.waterLevelAutoHandoffInFlight, false)
  await engine.checkWaterLevel(agent)
  assert.equal(writes, 1)
  rt.waterLevelAutoHandoffFailedAt -= 61000
  engine.writeHandoffLedger = async () => ({ ok: ++writes > 1, path: path.join(cwd, 'handoff.md') })
  await engine.checkWaterLevel(agent)
  assert.equal(rt.waterLevelAutoHandoffDone, true)
  await engine.checkWaterLevel(agent)
  assert.equal(writes, 2)
})

test('higher water bands refresh handoff after pruning without a compact event', async () => {
  const engine = makeEngine({ autoContinueEnabled: true, handoffEnabled: true, waterLevelAutoHandoff: true,
    waterLevelThresholdMode: 'fixed', waterLevelThreshold: 0.45 })
  const agent = makeAgent('water-band-refresh', 'fixture', 32000, 16000)
  engine.resolvePaths = async () => ({ projectDir: cwd, handoffDir: cwd, logPath: path.join(cwd, 'log.md'), notesPath: path.join(cwd, 'notes.md') })
  engine.readTextSafe = async file => String(file).endsWith('notes.md') ? '## 当前目标\nKeep handoff current.' : '- still working'
  let writes = 0
  engine.writeHandoffLedger = async () => ({ ok: true, path: path.join(cwd, 'handoff-' + (++writes) + '.md') })

  await engine.checkWaterLevel(agent)
  const runtime = engine.runtimeFor(agent)
  assert.equal(writes, 1, 'initial threshold crossing writes one handoff')
  assert.equal(runtime.waterLevelAutoHandoffDone, true)
  assert.equal(runtime.waterLevelAdvisedBand, 5)

  agent.used = 19000 // 59.4%: still in the same 50–59% band; no repeated write.
  await engine.checkWaterLevel(agent)
  assert.equal(writes, 1, 'same band is suppressed')

  agent.used = 22000 // 68.8%: crosses into the next band, with no compaction event.
  await engine.checkWaterLevel(agent)
  assert.equal(writes, 2, 'new pressure band refreshes materials without compacted/overflowed')
  assert.equal(runtime.waterLevelAdvisedBand, 6)
  assert.equal(agent.session.events.some(event => event.type === 'compaction/start'), false)
})

test('host file selection wins and legacy disk resolution verifies ID and workspace', async () => {
  const engine = makeEngine()
  const id = 'disk-588'
  const otherCwd = path.join(home, 'other-project')
  const seed = async (workspace, dir, file, meta) => {
    const destination = path.join(home, 'sessions', workspace, dir, file)
    await mkdir(path.dirname(destination), { recursive: true })
    const header = Buffer.from(JSON.stringify({ type: 'session', version: 4, ...meta }) + '\n')
    await writeFile(destination, destination.endsWith('.zstd') ? zlib.zstdCompressSync(header) : header)
    return destination
  }
  await seed('first', id, 'session.v4.jsonl', { id: 'wrong', cwd })
  const genuine = await seed('new-key', 'session-' + id, 'session.v4.jsonl', { id, cwd })
  assert.equal((await engine.locateSessionLogPre(id)).file, genuine)
  const other = await seed('old-key', id, 'session.v3.jsonl', { id, cwd: otherCwd })
  assert.equal(await engine.locateSessionLogPre(id), null)
  assert.equal((await engine.locateSessionLogPre(id, { id, cwd })).file, genuine)
  if (typeof zlib.zstdCompressSync === 'function') {
    const zipped = await seed('old-key', 'session-zipped', 'session.jsonl.zstd', { id: 'zipped', cwd })
    assert.equal((await engine.locateSessionLogPre('zipped')).file, zipped)
  }
  const legacyId = 'legacy-directory-identity'
  const oldShape = { id: undefined, type: undefined, version: undefined, agentPreset: 'default' }
  const legacy = await seed('first', 'session-' + legacyId, 'session.jsonl', { ...oldShape, cwd })
  assert.equal((await engine.locateSessionLogPre(legacyId)).file, legacy)
  await seed('other', legacyId, 'session.jsonl', { ...oldShape, cwd: otherCwd })
  assert.equal(await engine.locateSessionLogPre(legacyId), null, 'two legacy paths still need independent workspace evidence')
  assert.equal((await engine.locateSessionLogPre(legacyId, { cwd })).file, legacy)
  await seed('first', 'incomplete-modern-588', 'session.jsonl', { cwd, agentPreset: 'default' })
  assert.equal(await engine.locateSessionLogPre('incomplete-modern-588'), null, 'modern header cannot omit its ID')
  engine._engineCtx = () => ({ get: () => ({ stat: async () => ({ header: { id, cwd: otherCwd }, location: { kind: 'jsonl', path: other } }) }) })
  assert.equal((await engine.locateSessionLogPre(id)).file, other)
  engine._engineCtx = () => ({ get: () => ({ stat: async () => { throw Error('ambiguous backend') } }) })
  assert.equal(await engine.locateSessionLogPre(id, { id, cwd }), null)
})
