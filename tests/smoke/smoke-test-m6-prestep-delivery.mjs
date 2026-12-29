import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

// 硬闸：任何未捕获异常都必须 exit(1)，绝不被插件的 uncaughtException 日志兜底改写成 exit 0 造成假绿
process.on('uncaughtException', (err) => { console.error('FATAL uncaughtException:', err); process.exit(1) })
process.on('unhandledRejection', (err) => { console.error('FATAL unhandledRejection:', err); process.exit(1) })

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm6-prestep-e2e-'))
process.env.DSH_HOME = path.join(root, 'home')
process.env.HOME = process.env.DSH_HOME
process.env.USERPROFILE = process.env.DSH_HOME
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })
const oldSetTimeout = globalThis.setTimeout, oldSetInterval = globalThis.setInterval
globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {}, ref() {}, clear() {} })
let passed = 0
const ok = (cond, label) => { assert.ok(cond, label); passed++; console.log('  PASS ' + label) }

try {
  const mod = await import('../lib/audit-engine.mjs')
  const { apply, MemoryEngine } = mod
  let engine = null
  const origLoad = MemoryEngine.prototype.loadConfigSync
  const handlers = new Map(), contexts = new Map(), tools = []
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return origLoad.call(this) }
  try {
    apply({
      get: () => undefined, set: () => {}, provide: () => {}, consume: () => {},
      on(name, fn) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); return () => {} },
      effect(fn) { try { const r = fn(); return typeof r === 'function' ? r : () => {} } catch (_) { return () => {} } },
      systemPrompt: { context(def) { contexts.set(def.name, def); return () => {} }, section() { return () => {} } },
      tools: { register(t) { tools.push(t); return () => {} } },
      webServer: { register() { return () => {} } },
    }, {})
  } finally { MemoryEngine.prototype.loadConfigSync = origLoad; globalThis.setTimeout = oldSetTimeout; globalThis.setInterval = oldSetInterval }
  engine._hubProbe = false
  engine._hubMsgReject = false
  engine.refresh = async () => {}
  engine.checkWaterLevelAtStep = () => {}

  console.log('=== A. 主快照 context 桶中不再含 M6，尾注走官方 agent/pre-step ===')
  ok(!contexts.has('dsh:m6-reference-tail-pre'), 'A1 systemPrompt.context 桶中不再注册 dsh:m6-reference-tail-pre（不再混进主快照）')
  ok(contexts.has('dsh:auto-memory-pre'), 'A2 主快照通道 dsh:auto-memory-pre 仍正常注册')
  ok(handlers.has('agent/pre-step') && handlers.get('agent/pre-step').length > 0, 'A3 存在 agent/pre-step 监听器')
  const preStepHandler = handlers.get('agent/pre-step')[0]

  // 模拟官方 RuntimeContextProjection（直接按官方 agent-loop 源码 isOwned + deepEqualJson 语义）
  const makeRuntimeContextProjection = (session) => {
    let retained
    const isOwned = (m) => m?.source?.kind === 'runtime-context'
    const sectionsOf = (m) => (isOwned(m) && m.source.form === 'snapshot' ? m.source.sections : undefined)
    session.onEvents.push((ev) => { if (ev.type === 'user/message' && isOwned(ev.data)) retained = { seq: ev.seq, sections: sectionsOf(ev.data) } })
    return {
      project(sections) {
        const prev = retained?.sections
        if (retained === undefined && sections.length === 0) return undefined
        if (prev !== undefined && isDeepStrictEqual(prev, sections)) return undefined
        return { id: 'rtc-' + (events.length + 1), role: 'user', content: [{ type: 'text', text: sections.map(s => s.text).join('\n\n') }], source: { kind: 'runtime-context', form: 'snapshot', sections } }
      },
    }
  }

  // 构造一个带受控 renderTailFor 的真实 runtime agent
  const ws = path.join(root, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const events = []
  const listeners = []
  const session = {
    id: 'sess-m6-e2e', header: { id: 'sess-m6-e2e', cwd: ws },
    get seq() { return events.length + 1 },
    snapshotEvents: () => events.slice(),
    surface: { get nodes() { return events.map(e => e.seq) } },
    append(type, data) { const ev = { seq: events.length + 1, type, time: Date.now(), data }; events.push(ev); for (const fn of session.onEvents) fn(ev); return ev },
    onEvents: listeners,
  }
  const agent = { id: 'agent-m6-e2e', session, header: session.header }
  engine.hasReliableSessionIdentity = () => true
  const rtState = engine.stateFor(agent)
  Object.assign(rtState, { ws, loadedAt: Date.now(), userText: '用户规约正文XYZ', slimEventT1: [], eventCardsText: '' })

  let renderCalls = 0
  let pendingTail = 'Source: mem_' + 'a'.repeat(32) + ' / Workspace / v1\nReference: 用户偏好中文回复\nVerify against the current user request and tool results.'
  engine._activationHost = {
    onPreStep() {},
    renderTailFor() {
      renderCalls++
      const t = pendingTail
      pendingTail = ''
      return t
    },
  }

  const runPreStepPipeline = async ({ turn, step, messages, downstream }) => {
    const payload = { agent, turn, step, signal: { aborted: false }, messages, modelSelection: { provider: 'p', model: 'm' } }
    // 模拟 waterfall: 仅第一个（我们的）pre-step handler 包装 downstream
    return preStepHandler(payload, async () => downstream(payload))
  }

  console.log('=== B. 空批次守卫：绝不 push、绝不消费 packet ===')
  {
    const beforeCalls = renderCalls
    const r1 = await runPreStepPipeline({ turn: 1, step: 1, messages: [], downstream: () => ({ kind: 'enter', messages: [] }) })
    ok(r1.messages.length === 0, 'B1 首帧空批次（phase.step===0 即返回）不 push 尾注、不开启新 turn')
    ok(renderCalls === beforeCalls, 'B2 空批次时不调用 renderTailFor（不浪费 markDelivered / packet）')
    const r2 = await runPreStepPipeline({ turn: 1, step: 2, messages: [], downstream: () => ({ kind: 'enter', messages: [] }) })
    ok(r2.messages.length === 0 && renderCalls === beforeCalls, 'B3 循环终止步空批次（宿主 turnEnds && length===0 将 break）绝不 push')
    const r3 = await runPreStepPipeline({ turn: 1, step: 3, messages: [], downstream: () => ({ kind: 'reject', messages: [] }) })
    ok(r3.kind === 'reject' && renderCalls === beforeCalls, 'B4 下游 reject 时不投递尾注')
  }

  console.log('=== C. 多步工具循环：主快照只投 1 次，尾注作为独立 auto-memory 消息投递 ===')
  const proj = makeRuntimeContextProjection(session)
  {
    const humanMsg = { id: 'h1', role: 'user', content: [{ type: 'text', text: '帮我查一下偏好' }], source: { kind: 'user' } }
    session.append('turn/start', { turn: 2 })
    const admittedLog = []
    let firstMainSections = null
    let firstTailMsg = null
    for (let step = 1; step <= 3; step++) {
      // 模拟 pre-step 内部注入回调已完成（注意：主快照 text() 完全不碰尾注）
      const sections = [{ name: 'dsh:auto-memory-pre', text: step === 1 ? 'FULL-CONSTANT-SNAPSHOT' : 'FULL-CONSTANT-SNAPSHOT' }]
      // 验证主快照 text() 不会触发 renderTailFor：sections 里也没有尾注键
      const ctxDef = contexts.get('dsh:auto-memory-pre')
      const mainSectionText = ctxDef.text({ agent, toolSet: {} })
      ok(!mainSectionText.includes('mem_' + 'a'.repeat(32)) || step > 1, 'C-step' + step + ' 主快照 context text() 不含未投递尾注')
      const rcMsg = proj.project([{ name: 'dsh:auto-memory-pre', text: mainSectionText }])
      const claimed = step === 1 ? [humanMsg] : [{ id: 'tc' + step, role: 'user', content: [{ type: 'text', text: 'tool result' }], source: { kind: 'tool' } }]
      session.append('step/start', { turn: 2, step })
      const dec = await runPreStepPipeline({
        turn: 2, step, messages: claimed,
        downstream: () => ({ kind: 'enter', messages: rcMsg ? [...claimed, rcMsg] : [...claimed] }),
      })
      // 按官方 agent-loop step() 落盘逻辑：append decision.messages 中的非 runtime-context，再加 refreshContext 的 runtime-context
      const admitted = []
      for (const m of dec.messages) {
        if (m.source?.kind !== 'runtime-context') { const ev = session.append('user/message', m); admitted.push(ev.data) }
      }
      if (rcMsg) { session.append('user/message', rcMsg); admitted.push(rcMsg) }
      for (const m of admitted) {
        if (m.source?.kind === 'runtime-context') {
          if (!firstMainSections) firstMainSections = m.source.sections
        }
        if (m.source?.kind === 'auto-memory' && m.source?.channel === 'dsh:m6-reference-tail-pre') {
          firstTailMsg = firstTailMsg || m
          ok(m.source.form === 'snapshot' && Array.isArray(m.source.sections) && m.source.sections[0].name === 'dsh:m6-reference-tail-pre', 'C-step' + step + ' 尾注 source 带 channel + form=snapshot + sections')
          ok(m.source.plugin === 'auto-memory', 'C-step' + step + ' 尾注 source 带 plugin=auto-memory 标记')
        }
      }
      admittedLog.push(admitted)
      session.append('step/end', { turn: 2, step })
    }
    const allAdmitted = admittedLog.flat()
    const rcCount = allAdmitted.filter(m => m.source?.kind === 'runtime-context').length
    const tailCount = allAdmitted.filter(m => m.source?.kind === 'auto-memory').length
    ok(rcCount === 1, 'C1 3 步工具循环中 runtime-context 主快照只投递 1 次（实得 ' + rcCount + ' 次，乒乓已根除）')
    ok(tailCount === 1, 'C2 尾注仅在有候选的那一步投递 1 次（实得 ' + tailCount + ' 次），后续无候选步零新增')
    ok(!!firstTailMsg && firstTailMsg.content[0].text.startsWith('<system-reminder>'), 'C3 尾注模型正文以 <system-reminder> 包裹（与官方 time-context 一致）')
    // 同一 (turn, step) 再次触发 pre-step（如请求重试/并发装配）：不得重复 append 已投递尾注
    const retryDec = await runPreStepPipeline({ turn: 2, step: 1, messages: [humanMsg], downstream: () => ({ kind: 'enter', messages: [humanMsg] }) })
    ok(!retryDec.messages.some(m => m.source?.kind === 'auto-memory'), 'C4 同一 (turn, step) 重试/二次触发不重复 push 尾注')
  }

  console.log('=== D. UI 显示与内部消费隔离（通用宿主机制，不依赖任何魔改） ===')
  {
    // 复刻官方 dsh-client-ui-chat/lib/client.js 的 messageDefinition.start + contextProducer 规则
    const KNOWN_FORMS = ['instructions', 'catalog', 'snapshot', 'notice', 'relay', 'recall']
    const uiClassify = (msg) => {
      if (msg.source.kind === 'user') return { view: 'UserStyleBubble（用户气泡）' }
      const kind = msg.source.kind
      const role = 'inject'
      const label = kind
      const form = KNOWN_FORMS.includes(msg.source.form) ? msg.source.form : null
      const rowTitle = role === 'inject' ? '上下文注入' : '跨会话召回'
      return { view: 'ContextInjectionRow（上下文卡片）', title: rowTitle + ' · ' + label, label, form }
    }
    const tailEv = events.find(e => e.type === 'user/message' && e.data.source?.kind === 'auto-memory')
    const humanEv = events.find(e => e.type === 'user/message' && e.data.source?.kind === 'user')
    const uiTail = uiClassify(tailEv.data)
    ok(uiTail.view.startsWith('ContextInjectionRow') && uiTail.title === '上下文注入 · auto-memory' && uiTail.form === 'snapshot', 'D1 尾注在官方 ui-chat 显示为「上下文注入 · auto-memory」快照卡片而非用户气泡（实得 ' + uiTail.title + '）')
    ok(uiClassify(humanEv.data).view.startsWith('UserStyleBubble'), 'D2 真人消息仍正常显示为用户气泡')
    // 所有 session 事件走真实 M2 观察入口：auto-memory 不生成观察素材
    const runtime = engine.runtimeFor(agent)
    const cursorBefore = runtime.nativeCursor || 0
    let segsProduced = 0
    const origIngestEnv = engine.ingestEnvelope.bind(engine)
    engine.ingestEnvelope = (...args) => { segsProduced++; return origIngestEnv(...args) }
    engine.ingestSessionEventRecord(runtime, tailEv)
    ok(segsProduced === 0 && runtime.nativeCursor >= tailEv.seq, 'D3 M2 观察器跳过 source.kind=auto-memory 尾注且游标正常推进（不自我回流）')
    engine.ingestEnvelope = origIngestEnv
  }

  console.log('=== E. 迁移裁定：默认项覆盖为新默认，非默认自定义值保留 ===')
  {
    const pv2 = await import(pathToFileURL(path.resolve('lib/injection/policy-v2.js')).href)
    for (const v of [5, 10, 20, 40, undefined]) {
      const e = new MemoryEngine()
      e.config = { ...e.config, snapshotMinGapRounds: v, snapshotGapDefaultsVersion: 0 }
      e.upgradeSnapshotGapDefaultPre(v === undefined ? {} : { snapshotMinGapRounds: v })
      ok(e.config.snapshotMinGapRounds === 40, 'E1 历史默认/缺省 snapshotMinGapRounds=' + v + ' 迁移为新默认 40')
    }
    for (const v of [0, 3, 7, 15, 30, 50]) {
      const e = new MemoryEngine()
      e.config = { ...e.config, snapshotMinGapRounds: v, snapshotGapDefaultsVersion: 0 }
      e.upgradeSnapshotGapDefaultPre({ snapshotMinGapRounds: v })
      ok(e.config.snapshotMinGapRounds === v, 'E2 非默认自定义 snapshotMinGapRounds=' + v + ' 保持不变（不被误覆盖）')
    }
    for (const v of [3, 8, 15, undefined]) {
      const e = new MemoryEngine()
      e.config = { ...e.config, slimEveryRounds: v, slimEveryDefaultsVersion: 0 }
      e.upgradeSnapshotGapDefaultPre(v === undefined ? {} : { slimEveryRounds: v })
      ok(e.config.slimEveryRounds === 15, 'E3 历史默认/缺省 slimEveryRounds=' + v + ' 迁移为新默认 15')
    }
    for (const v of [1, 2, 5, 12, 20]) {
      const e = new MemoryEngine()
      e.config = { ...e.config, slimEveryRounds: v, slimEveryDefaultsVersion: 0 }
      e.upgradeSnapshotGapDefaultPre({ slimEveryRounds: v })
      ok(e.config.slimEveryRounds === v, 'E4 非默认自定义 slimEveryRounds=' + v + ' 保持不变')
    }
    // saved deliveryPolicy triggers 同步按同口径迁移并落盘
    {
      const pol1 = pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', triggers: { fullGapRounds: 10, slimEveryRounds: 8, waterPct: [25] } })
      const pol2 = pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', triggers: { fullGapRounds: 25, slimEveryRounds: 4, waterPct: [30] } })
      const cfgPath = path.join(process.env.DSH_HOME, 'dsh-auto-memory.json')
      fs.writeFileSync(cfgPath, JSON.stringify({ deliveryPolicy: pol1 }))
      const e1 = new MemoryEngine(); e1._configPath = cfgPath; e1.loadConfigSync()
      const d1 = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      ok(d1.deliveryPolicy.triggers.fullGapRounds === 40 && d1.deliveryPolicy.triggers.slimEveryRounds === 15 && d1.deliveryPolicy.triggers.waterPct.length === 0, 'E5 saved deliveryPolicy 中的历史默认 fullGapRounds/slimEveryRounds/waterPct 一并迁移并落盘')
      fs.writeFileSync(cfgPath, JSON.stringify({ deliveryPolicy: pol2 }))
      const e2 = new MemoryEngine(); e2._configPath = cfgPath; e2.loadConfigSync()
      ok(e2.config.deliveryPolicy.triggers.fullGapRounds === 25 && e2.config.deliveryPolicy.triggers.slimEveryRounds === 4 && e2.config.deliveryPolicy.triggers.waterPct.join(',') === '30', 'E6 saved deliveryPolicy 中的非默认自定义值 (25, 4, [30]) 全部保留')
      // 版本戳幂等：迁移后手动改回旧默认值 5，绝不被二次覆盖
      d1.deliveryPolicy.triggers.fullGapRounds = 5
      fs.writeFileSync(cfgPath, JSON.stringify(d1))
      const e3 = new MemoryEngine(); e3._configPath = cfgPath; e3.loadConfigSync()
      ok(e3.config.deliveryPolicy.triggers.fullGapRounds === 5, 'E7 版本戳迁移完成后用户显式改回旧默认 5 不被二次覆盖')
    }
  }
  console.log('=== F. 二轮复核回归：provenance 版本戳边界、匿名身份守卫、非 plain triggers 安全 ===')
  {
    for (const [ver, val, expectVal] of [[2, 3, 3], [2, 8, 8], [2, 15, 15], [2, 1, 1], [0, 3, 15], [1, 8, 15], [undefined, 3, 15], [undefined, undefined, 15]]) {
      const e = new MemoryEngine()
      const raw = { slimEveryRounds: val }
      if (ver !== undefined) raw.slimEveryDefaultsVersion = ver
      e.config = { ...e.config, slimEveryRounds: val, slimEveryDefaultsVersion: ver }
      e.upgradeSnapshotGapDefaultPre(raw)
      ok(e.config.slimEveryRounds === expectVal, 'F1 slimEveryDefaultsVersion=' + ver + ' + slim=' + val + ' → ' + e.config.slimEveryRounds + '（预期 ' + expectVal + '）')
    }
    for (const [ver, val, expectVal] of [[3, 5, 5], [3, 20, 20], [2, 5, 40], [1, 10, 40], [undefined, 20, 40], [3, 40, 40]]) {
      const e = new MemoryEngine()
      const raw = { snapshotMinGapRounds: val }
      if (ver !== undefined) raw.snapshotGapDefaultsVersion = ver
      e.config = { ...e.config, snapshotMinGapRounds: val, snapshotGapDefaultsVersion: ver }
      e.upgradeSnapshotGapDefaultPre(raw)
      ok(e.config.snapshotMinGapRounds === expectVal, 'F2 snapshotGapDefaultsVersion=' + ver + ' + gap=' + val + ' → ' + e.config.snapshotMinGapRounds + '（预期 ' + expectVal + '）')
    }
    for (const bad of ['bad', ['x'], 123]) {
      const e2 = new MemoryEngine()
      e2.config = { ...e2.config, deliveryPolicy: { triggers: bad } }
      e2.upgradeWaterPctDefaultPre({ deliveryPolicy: { triggers: bad } })
      e2.upgradeSnapshotGapDefaultPre({ deliveryPolicy: { triggers: bad } })
      ok(JSON.stringify(e2.config.deliveryPolicy.triggers) === JSON.stringify(bad), 'F3 triggers=' + JSON.stringify(bad) + ' 不被迁移 spread 篡改类型')
    }
    {
      delete engine.hasReliableSessionIdentity
      const anonSession = { header: { cwd: root } }
      const anonAgent = { session: anonSession }
      ok(engine.hasReliableSessionIdentity(anonAgent) === false, 'F4-init 匿名测试 agent 确实无可靠 session 身份（真实原型方法判定 false）')
      const rtCountBefore = engine.runtimes._all.size
      const seqBefore = engine.runtimes._sequence
      ok(Number.isInteger(rtCountBefore) && Number.isInteger(seqBefore), 'F4-0 runtime 计数器真实有效（_all.size=' + rtCountBefore + ', _sequence=' + seqBefore + '）')
      const callsBefore = renderCalls
      const dec = await preStepHandler({ agent: anonAgent, turn: 9, step: 1, signal: { aborted: false }, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }] }, async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }] }))
      ok(dec && dec.kind === 'enter' && engine.runtimes._all.size === rtCountBefore && engine.runtimes._sequence === seqBefore && renderCalls === callsBefore, 'F4a 匿名 agent pre-step 不创建 runtime 且不触发尾注渲染消费')
      engine.runtimeFor(anonAgent)
      ok(engine.runtimes._all.size === rtCountBefore + 1 && engine.runtimes._sequence === seqBefore + 1, 'F4b 变异灵敏度自检：绕过身份守卫调 runtimeFor(匿名 agent) 时计数确实 +1（证明 F4a 非伪断言）')
    }
  }
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
if (passed < 60) { console.error('M6 E2E INCOMPLETE: only ' + passed + ' assertions ran'); process.exit(1) }
console.log('' + String.fromCharCode(10) + '[m6-prestep-delivery] ALL ' + passed + ' PASSED')
