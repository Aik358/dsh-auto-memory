import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { apply, getTestEngine } from '../lib/state-engine.mjs'
import { renderContinueGoalPlanPre } from '../../lib/dsh-session-state.js'

const root = mkdtempSync(path.join(tmpdir(), 'dam-pr592-'))
const home = path.join(root, 'home')
const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions')
const workspaces = [
  { id: 'source-ws', path: path.join(root, 'source-ws'), sessionIds: [] },
  { id: 'other-ws', path: path.join(root, 'other-ws'), sessionIds: [] },
]
mkdirSync(cacheDir, { recursive: true })
for (const ws of workspaces) mkdirSync(ws.path)
writeFileSync(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
  memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user-memory'),
  handoffEnabled: false, autoContinueEnabled: true, autoContinueCooldownMinutes: 30, autoContinueConfirmSeconds: 120,
  waterLevelWindowTokens: 4096, waterLevelProxyCompat: false, externalSources: {},
}))
process.env.DSH_HOME = home
const originalFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

const routes = new Map()
const events = new Map()
const agents = new Map()
const lazySuccessors = new Map()
const disposers = []
const account = { list: () => workspaces, get: id => workspaces.find(ws => ws.id === id) }
const model = { type: 'request/header', data: { header: { config: { provider: 'fixture', model: 'fixture-model' } } } }
const deliveries = []
const creates = []
let projection
let cacheProjection
let reads = 0
let destination = 'normal'
let serial = 0
const controller = {
  async create(request) {
    creates.push(request)
    if (destination === 'cwd' && request.workspaceId) {
      throw Object.assign(new Error('synthetic workspace failure'), {
        code: 'workspace/not-found', details: { workspaceId: request.workspaceId },
      })
    }
    const ws = destination === 'other' ? workspaces[1] : workspaces[0]
    const sessionId = 'gw-successor-' + (++serial)
    ws.sessionIds.push(sessionId)
    const actualCwd = destination === 'wrong-successor-cwd' ? workspaces[1].path : ws.path
    const successor = { session: {
      id: sessionId, header: { id: sessionId, version: 4, cwd: actualCwd }, events: [model],
    } }
    if (destination !== 'old-host') successor.followup = message => deliveries.push({ sessionId, ...message })
    // Current create waits through publish. An older lazy host first registers on prompt.
    await delay(1)
    if (destination === 'lazy-host') lazySuccessors.set(sessionId, successor)
    else agents.set(sessionId, successor)
    return { sessionId }
  },
  async cancel() {},
  async rename() {},
  async selectModel() {},
  async prompt(request) {
    const lazy = lazySuccessors.get(request.sessionId)
    if (lazy) {
      agents.set(request.sessionId, lazy)
      lazySuccessors.delete(request.sessionId)
    }
    if (request.sessionId.startsWith('gw-successor-')) deliveries.push(request)
    return { accepted: true }
  },
}
const ctx = {
  get(name) {
    if (name === 'workspaceRegistry') return account
    if (name === 'agents') return agents
    if (name === 'sessionController') return controller
    if (name === 'sessionProjections') { reads++; return projection }
    if (name === 'sessionProjectionCache') { reads++; return cacheProjection }
    if (name === 'goals' || name === 'planMode') throw new Error('unexpected goal/plan mutation service lookup')
    return undefined
  },
  on(name, fn) { events.set(name, fn); return () => events.delete(name) },
  effect(fn) { disposers.push(fn()); return () => {} },
  systemPrompt: { section() { return () => {} }, context() { return () => {} } },
  tools: { register() { return () => {} } },
  webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
}

const apiPath = name => '/api/dsh-auto-memory/' + name
async function call(name, body, query = '') {
  const route = routes.get(apiPath(name))
  assert.ok(route, 'real route is registered: ' + name)
  const req = {
    method: body === undefined ? 'GET' : 'POST', url: apiPath(name) + query,
    headers: { host: 'localhost:3080' }, socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) },
  }
  let payload
  await route.handler(req, { writeHead() {}, end(value) { payload = JSON.parse(value) } })
  return payload
}

function source(name, { workspace = workspaces[0], logCwd = workspace.path, attached = true } = {}) {
  const id = 'gw-pr592-' + name
  const header = { id, version: 4, createdAt: ++serial, cwd: workspace.path, isSeeded: false }
  const session = { id, header, events: [model] }
  const agent = {
    id, session, status: 'idle',
    ctx: { get: key => key === 'tokenMeter' ? { measure: () => ({ totalTokens: 4500, baseline: { kind: 'usage' } }) } : undefined },
  }
  if (attached) workspace.sessionIds.push(id)
  agents.set(id, agent)
  const logDir = path.join(home, 'sessions', workspace.id, id)
  mkdirSync(logDir, { recursive: true })
  const history = { type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: 'synthetic-history-' + name }] } } }
  writeFileSync(path.join(logDir, 'session.jsonl'), [
    { ...header, cwd: logCwd, agentPreset: 'fixture' }, model, history,
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  return { id, agent, file: path.join(cacheDir, id + '.json'), history: 'synthetic-history-' + name }
}

function goal(objective, phase = 'active') {
  return { goal: { id: 'goal-fixture', revision: 2, objective, phase, maxGoalRounds: 8 }, roundsStarted: 3, createdAt: 10, updatedAt: 11 }
}

function checkpoint(s, current, { active = true, wanted = null, running = null, version = 7 } = {}) {
  const { version: formatVersion, createdAt, cwd, isSeeded } = s.agent.session.header
  return { version, record: {
    identity: { formatVersion, createdAt, cwd, isSeeded, inheritedEventCount: 0 },
    rows: {
      goal: { ver: 6, seq: 4, val: { current, seenGoalIds: current ? [current.goal.id] : [], failure: null } },
      plan: { ver: 4, seq: 4, val: { active, wanted, running, activeAtLastHeader: null, entered: active } },
    },
  } }
}

async function arm(s) {
  // These cases exercise source/session routing, not the global cooldown. Isolate
  // the singleton cooldown timestamp between synthetic source scenarios.
  const engine = getTestEngine()
  assert.ok(engine, 'test engine handle is available')
  engine._autoContState = { ...engine._autoContState, lastRunAt: 0 }
  events.get('agent/turn-stopping')({ agent: s.agent, turn: 1 })
  let lastState
  // The lifecycle handler intentionally starts water evaluation in the background.
  // Poll longer than a single CI scheduler slice; fail with the observed state.
  for (let tries = 0; tries < 400; tries++) {
    lastState = await call('auto-continue-state', undefined, '?sessionId=' + s.id)
    if (lastState.armed?.sessionId === s.id) return lastState.armed.edgeAt
    await delay(25)
  }
  assert.fail('source was not armed by the host lifecycle: ' + s.id + ' state=' + JSON.stringify(lastState))
}

async function deliver(s, action, edgeAt) {
  const count = deliveries.length
  const result = await call('auto-continue-decide', { action, edgeAt, sessionId: s.id, authorized: true, sourceSession: s.agent.session })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(deliveries.length, count + 1, 'one successor prompt, no extra command prompt')
  const request = deliveries[count]
  assert.equal(request.sessionId, result.sessionId)
  const text = request.content.map(block => block.text).join('')
  assert.ok(text.includes(s.history), 'real buildContinueCarry preserved synthetic historical material')
  if (text.includes(referenceLabel)) {
    assert.equal(request.content.length, 2)
    assert.doesNotMatch(request.content[0].text, /源会话 DSH 状态/)
    assert.equal(request.role, 'user')
    assert.deepEqual(request.source, { kind: 'dsh-auto-memory-handoff', form: 'recall' },
      'the host goal authority check sees this as a non-human turn')
  } else {
    assert.equal(request.content.length, 1)
    assert.equal(request.mode, 'queue', 'ordinary continuation keeps sessionController.prompt')
  }
  assert.doesNotMatch(JSON.stringify(result), /源会话 DSH 状态|synthetic-objective/)
  return text
}

const referenceLabel = '【源会话 DSH 状态（引用'
function parseReference(text) {
  const block = text.slice(text.lastIndexOf(referenceLabel))
  assert.ok(block.startsWith(referenceLabel), 'missing reference block')
  const [guard, data, ...extra] = block.split('\n')
  assert.match(guard, /真人明确确认/)
  assert.doesNotMatch(guard, /create_goal|\/plan\b/)
  assert.ok(data.startsWith('> '))
  assert.equal(extra.length, 0, 'quoted data is one complete line')
  return JSON.parse(data.slice(2))
}

try {
  apply(ctx, {})
  await call('config')
  const engine = getTestEngine()
  assert.ok(engine, 'engine singleton available')

  // Memory V2 契约更新：kimi-max-cont 合入 continueDeliveryMode 三档（默认 compact_card / 折中 no_ritual_carry / 回滚 legacy_ritual）。
  //   原断言默认即走 legacy_ritual（刷新仪式 + buildContinueCarry + 源会话 goal/plan 授权引用块 + sc.prompt queue）。
  //   现契约：goal/plan 授权引用块仅在 legacy_ritual 投递；compact_card / no_ritual_carry 免仪式走 successor.followup 且不读 goal/plan 投影。
  //   因此先在此严格验证 compact_card（默认新契约）与 no_ritual_carry（折中预案），随后显式切到 legacy_ritual 完整跑完下方原 PR #592 全部断言（零删减）。
  assert.equal(engine.config.continueDeliveryMode, 'compact_card', 'Memory V2 默认 continueDeliveryMode 为 compact_card')

  const uEv = (text, kind = 'user') => ({ type: 'user/message', data: { message: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } } })
  // --- 1) 默认 compact_card：短卡 + followup + active 事件绑定（绝不绑 closed）+ 一次性补缺标记 + 不读 goal/plan 投影 ---
  {
    const s = source('v2-compact')
    const pPaths = await engine.resolvePathsForSession(s.id)
    mkdirSync(pPaths.handoffDir, { recursive: true })
    const closedId = 'evt_cc0001', activeId = 'evt_aa0002'
    writeFileSync(path.join(pPaths.handoffDir, 'event-store.json'), JSON.stringify({
      schema: 'v4_event_store_v1', updatedAt: 1,
      events: [
        { id: closedId, name: '已关闭旧任务不应绑定', status: 'closed', summary: 'done', sections: { goal: 'g', doing: '', deadend: '', next: '' }, checkpoints: [{ text: 'c', at: 90, origin: { sessionId: s.id } }], createdAt: 1, updatedAt: 900 },
        { id: activeId, name: '进行中目标任务', status: 'active', summary: 'doing', sections: { goal: '完成 V2 接续', doing: '编写测试', deadend: '', next: '跑回归' }, checkpoints: [{ text: 'c', at: 20, origin: { sessionId: s.id } }], createdAt: 1, updatedAt: 100 },
      ],
    }))
    s.agent.session.events.push(
      uEv('compact-真人原话-' + s.name),
      uEv('compact-历史线程-' + s.name),
      uEv('非真人交接注入不得冒充用户原话', 'dsh-auto-memory-handoff'),
    )
    writeFileSync(s.file, JSON.stringify(checkpoint(s, goal('synthetic-objective-compact-secret'))))
    const edgeAt = await arm(s)
    const r0 = reads, d0 = deliveries.length
    const res = await call('auto-continue-decide', { action: 'agree', edgeAt, sessionId: s.id })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.continueDeliveryMode, 'compact_card')
    assert.equal(res.refreshRitual, 'skipped-compact_card', 'compact_card 跳过 LLM 刷新仪式')
    assert.equal(res.transferDeliveryMode, 'followup', 'compact_card 优先用 successor.followup 投递')
    assert.equal(res.transferEventId, activeId, 'compact_card 只挑 active/paused 事件，绝不挑更新的 closed 事件')
    assert.equal(deliveries.length, d0 + 1, 'compact_card 只向新会话投一条消息（不发旧会话退役 prompt）')
    assert.equal(reads, r0, 'compact_card 不读取源会话 goal/plan 私有投影服务')
    const req = deliveries[d0]
    assert.equal(req.sessionId, res.sessionId)
    assert.equal(req.role, 'user')
    assert.deepEqual(req.source, { kind: 'dsh-auto-memory-handoff', form: 'recall' }, '投递带 handoff/recall 标记，宿主不把它当真人回合授权 goal 工具')
    assert.equal(req.content.length, 1)
    const card = req.content[0].text
    assert.ok(card.length > 0 && card.length <= 2400, '短卡长度 ≤2400（实测 ' + card.length + '）')
    assert.ok(card.includes('目标任务：eventId=' + activeId), '短卡绑定目标任务 eventId')
    assert.ok(!card.includes(closedId), '短卡绝不绑定/写入 closed 事件 id')
    assert.ok(card.includes('完成 V2 接续') && card.includes('跑回归'), '短卡含目标事件四段摘录')
    assert.ok(card.includes('compact-真人原话-' + s.name) && card.includes('compact-历史线程-' + s.name), '短卡摘录真人 user 原话')
    assert.ok(!card.includes('非真人交接注入不得冒充用户原话'), '短卡排除非 source.kind=user 的伪用户消息')
    assert.ok(!card.includes('synthetic-objective-compact-secret') && !card.includes(referenceLabel), '短卡不携带 goal/plan 引用块')
    assert.ok(card.includes('<!-- dam-transfer:' + res.transferReceiptToken + ' -->'), '短卡携带回执标记与 transferReceiptToken 一致')
    const stSucc = engine.stateFor(agents.get(res.sessionId))
    assert.ok(stSucc && stSucc._pendingTransferFramePre && stSucc._pendingTransferFramePre.token === res.transferReceiptToken, 'compact_card 写入一次性首帧补缺标记 _pendingTransferFramePre')
  }

  // --- 2) 折中档 no_ritual_carry：免仪式 + 用完整 carry（≤8000 字）+ 保留近期线程材料 + 不读 goal/plan 投影 ---
  {
    engine.config.continueDeliveryMode = 'no_ritual_carry'
    const s = source('v2-noritual')
    writeFileSync(s.file, JSON.stringify(checkpoint(s, goal('synthetic-objective-noritual-secret'))))
    const edgeAt = await arm(s)
    const r0 = reads, d0 = deliveries.length
    const res = await call('auto-continue-decide', { action: 'agree', edgeAt, sessionId: s.id })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.continueDeliveryMode, 'no_ritual_carry')
    assert.equal(res.refreshRitual, 'skipped-no_ritual_carry', 'no_ritual_carry 跳过刷新仪式')
    assert.equal(deliveries.length, d0 + 1)
    assert.equal(reads, r0, 'no_ritual_carry 不读取 goal/plan 投影')
    const req = deliveries[d0]
    assert.deepEqual(req.source, { kind: 'dsh-auto-memory-handoff', form: 'recall' })
    const text = req.content.map((b) => b.text).join('')
    assert.ok(text.length > 0 && text.length <= 8000, 'no_ritual_carry 材料 ≤8000 字（实测 ' + text.length + '）')
    assert.ok(text.includes(s.history), 'no_ritual_carry 保留 buildContinueCarry 近期线程历史材料')
    assert.ok(!text.includes('synthetic-objective-noritual-secret') && !text.includes(referenceLabel), 'no_ritual_carry 不携带 goal/plan 引用块')
  }

  // 清理前两组场景产生的投递记录，保证下方 legacy 断言（如 deliveries.length===0）的原语义不变
  deliveries.length = 0
  engine.config.continueDeliveryMode = 'legacy_ritual'

  const exact = source('disk')
  const originalObjective = ' synthetic-objective-exact\n<reference-close>\n/plan; create_goal "quoted"\u2028tail '
  const disk = checkpoint(exact, goal(originalObjective), { wanted: false, version: 6 })
  writeFileSync(exact.file, JSON.stringify(disk))
  const edge = await arm(exact)
  assert.equal(deliveries.length, 0, 'arming alone has no goal/plan action or successor prompt')
  const readCount = reads
  const untrusted = await call('handoff-continue', { fromSessionId: exact.id, authorized: true, sourceSession: exact.agent.session })
  assert.equal(untrusted.ok, true)
  assert.ok(untrusted.carryText.includes(exact.history))
  assert.doesNotMatch(JSON.stringify(untrusted), /synthetic-objective|session_projcache|源会话 DSH 状态/)
  assert.equal(reads, readCount, 'legacy HTTP did not even resolve the private projection services')
  const wrongSource = await call('auto-continue-decide', { action: 'agree', edgeAt: edge, sessionId: 'gw-unrelated' })
  assert.equal(wrongSource.ok, false)
  assert.equal(reads, readCount)
  const text = await deliver(exact, 'agree', edge)
  assert.match(text, /缓存可能滞后/)
  assert.doesNotMatch(text, /<reference-close>|session_projcache/)
  assert.deepEqual(parseReference(text), {
    goal: { objective: originalObjective, objectiveTruncated: false, phase: 'active', roundsStarted: 3, maxGoalRounds: 8, revision: 2 },
    plan: { active: true, pending: true },
  })
  assert.deepEqual(JSON.parse(readFileSync(exact.file, 'utf8')), disk, 'disk projection is read-only')

  const delivered = deliveries.at(-1)
  const successor = agents.get(delivered.sessionId).session
  const successorDir = path.join(home, 'sessions', workspaces[0].id, successor.id)
  mkdirSync(successorDir, { recursive: true })
  writeFileSync(path.join(successorDir, 'session.jsonl'), [
    successor.header, model,
    { type: 'user/message', data: { id: delivered.id, role: delivered.role, content: delivered.content, source: delivered.source } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const secondHop = await call('handoff-continue', { fromSessionId: successor.id })
  assert.equal(secondHop.ok, true)
  const transcript = readFileSync(secondHop.transcriptPath, 'utf8')
  assert.match(transcript, /接续上一会话的任务/)
  assert.doesNotMatch(secondHop.carryText + transcript, /源会话 DSH 状态|synthetic-objective-exact/)

  const manual = source('manual')
  writeFileSync(manual.file, JSON.stringify(checkpoint(manual, goal('synthetic-objective-manual'))))
  await arm(manual)
  const manualReads = reads
  assert.ok(!(await deliver(manual, 'manual')).includes(referenceLabel), 'manual HTTP cannot borrow an existing arm witness')
  assert.equal(reads, manualReads)

  const live = source('live')
  writeFileSync(live.file, JSON.stringify(checkpoint(live, goal('synthetic-objective-stale-cache'))))
  const long = '长'.repeat(1499) + '🙂' + 'synthetic-objective-discarded-tail'
  projection = { snapshot(session, keys) {
    assert.equal(session, live.agent.session)
    assert.deepEqual(keys, ['goal', 'plan'])
    return { asOfSeq: 5, values: { goal: goal(long, 'paused'), plan: { active: false, pending: false } } }
  } }
  const liveText = await deliver(live, 'agree', await arm(live))
  const liveReference = parseReference(liveText)
  assert.equal(liveReference.goal.objective, '长'.repeat(1499))
  assert.equal(liveReference.goal.objectiveTruncated, true)
  assert.equal(liveReference.goal.phase, 'paused')
  assert.deepEqual(liveReference.plan, { active: false, pending: false })
  assert.doesNotMatch(liveText, /stale-cache|discarded-tail|缓存可能滞后/)
  projection = undefined

  const terminal = source('complete')
  cacheProjection = { cachedSnapshot(header, keys) {
    assert.equal(header, terminal.agent.session.header)
    assert.deepEqual(keys, ['goal', 'plan'])
    return { values: { goal: goal('synthetic-objective-complete', 'complete') } }
  } }
  const completed = parseReference(await deliver(terminal, 'agree', await arm(terminal)))
  assert.equal(completed.goal.phase, 'complete')
  cacheProjection = undefined

  const blocked = source('blocked')
  writeFileSync(blocked.file, JSON.stringify(checkpoint(blocked, goal('synthetic-objective-blocked', 'blocked'))))
  assert.equal(parseReference(await deliver(blocked, 'agree', await arm(blocked))).goal.phase, 'blocked')

  const planOnly = source('plan-only')
  writeFileSync(planOnly.file, JSON.stringify(checkpoint(planOnly, null, {
    active: false, running: { commandId: 'plan-fixture', wanted: true },
  })))
  assert.deepEqual(parseReference(await deliver(planOnly, 'agree', await arm(planOnly))), {
    plan: { active: false, pending: true },
  })

  for (const kind of ['empty', 'damaged', 'missing', 'wrong-cwd', 'stale', 'foreign-version', 'linked', 'oversized']) {
    const s = source(kind)
    const doc = checkpoint(s, goal('synthetic-objective-' + kind), { active: false })
    if (kind === 'empty') doc.record.rows.goal.val = { current: null, seenGoalIds: [], failure: null }
    if (kind === 'wrong-cwd') doc.record.identity.cwd = workspaces[1].path
    if (kind === 'stale') doc.record.identity.createdAt++
    if (kind === 'foreign-version') doc.version = 8
    if (kind === 'linked') {
      const other = path.join(root, 'other-projection.json')
      writeFileSync(other, JSON.stringify(doc))
      linkSync(other, s.file)
    } else if (kind !== 'missing') {
      writeFileSync(s.file, kind === 'damaged' ? '{' : kind === 'oversized' ? ' '.repeat(1024 * 1024 + 1) : JSON.stringify(doc))
    }
    const carry = await deliver(s, 'agree', await arm(s))
    assert.ok(!carry.includes(referenceLabel), kind + ' omits optional state')
    assert.doesNotMatch(carry, /session_projcache|synthetic-objective/)
  }

  for (const kind of ['source-replaced', 'unattached', 'historical-cwd', 'other-destination', 'wrong-successor-cwd', 'cwd-fallback', 'old-host', 'lazy-host']) {
    const s = source(kind, {
      attached: kind !== 'unattached',
      logCwd: kind === 'historical-cwd' ? workspaces[1].path : workspaces[0].path,
    })
    writeFileSync(s.file, JSON.stringify(checkpoint(s, goal('synthetic-objective-' + kind))))
    const armedAt = await arm(s)
    if (kind === 'source-replaced') agents.set(s.id, { session: { ...s.agent.session } })
    destination = { 'other-destination': 'other', 'cwd-fallback': 'cwd' }[kind] ?? kind
    const before = reads
    const carry = await deliver(s, 'agree', armedAt)
    assert.ok(!carry.includes(referenceLabel), kind + ' withholds the optional state')
    assert.equal(reads, before, kind + ' never enters state reading')
  }
  assert.ok(creates.some(request => request.cwd === workspaces[0].path), 'legacy cwd continuation still works')

  const key = 'gw-pr592-exact-name'
  const alias = { id: key, header: { ...exact.agent.session.header, id: key } }
  const decoy = path.join(cacheDir, key.slice(3) + '.json')
  writeFileSync(decoy, JSON.stringify(disk))
  let keyReads = 0
  const forbiddenId = { id: '../outside', header: { ...alias.header, id: '../outside' } }
  assert.equal(renderContinueGoalPlanPre({ get() { keyReads++; return undefined } }, forbiddenId, home), '')
  assert.equal(keyReads, 0)
  assert.equal(renderContinueGoalPlanPre(ctx, alias, home), '', 'never probes stripped or prefixed alias names')
  console.log('PASS: actual host and HTTP continuation, scoped state read, lifecycle/format/path gates, quoted data and normal fallbacks')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  for (const dispose of disposers.reverse()) dispose?.()
  globalThis.fetch = originalFetch
  rmSync(root, { recursive: true, force: true })
}
