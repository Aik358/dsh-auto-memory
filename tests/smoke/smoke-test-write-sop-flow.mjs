#!/usr/bin/env node
// smoke-test-write-sop-flow.mjs —— 写记忆五步 SOP + 焦点事件绑定路由 + Inbox 待办提醒 CR-10 验收
// 纪律：真 import → 真构造 → 真调用 → 断言返回值与落盘字节；临时目录仅在 D:/mv2-research-output/tmp/sop-work/ 下。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const TMP_BASE = 'D:/mv2-research-output/tmp/sop-work'
fs.mkdirSync(TMP_BASE, { recursive: true })
const root = fs.mkdtempSync(path.join(TMP_BASE, 'write-sop-flow-'))
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_AUTO_MEMORY_CONFIG = path.join(root, 'cfg.json')
process.env.TEMP = root
process.env.TMP = root
process.env.TMPDIR = root
fs.writeFileSync(process.env.DSH_AUTO_MEMORY_CONFIG, JSON.stringify({
  memoryRoot: path.join(root, 'memory', 'workspaces'), userMemoryDir: path.join(root, 'user'),
  handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {}, autoConsolidate: false,
}), 'utf8')

const mpp = await import('../../lib/memory-prompt-policy.js')
const hooks = await import('../../lib/memory-v2-hooks.js')
const { eventStorePre } = await import('../../lib/event-store.js')
const { inboxPathPre, listInboxRecordsPre, addInboxRecordPre } = await import('../../lib/memory-inbox.js')
const { listProposalsPre } = await import('../../lib/proposal-queue.js')
const { extractRulesLayerPre } = await import('../../lib/rules-layer.js')
const { renderRulesForTierPre } = await import('../../lib/injection/render-rules.js')
const { enforceChannelCapPre, zoneOfKindPre } = await import('../../lib/injection-zones.js')
const { composeMemoryEnvelopePre } = await import('../../lib/memory-envelope.js')
const { resolveRuntimePolicy } = await import('../../lib/injection/policy-runtime.js')
const { apply, MemoryEngine } = await import('../lib/state-engine.mjs')

let engine = null
const load = MemoryEngine.prototype.loadConfigSync
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: (f) => { f() } }, {})
} finally { globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe; MemoryEngine.prototype.loadConfigSync = load }
assert(engine)
engine.configLoaded = true

let pass = 0, fail = 0
const failures = []
async function ok(name, fn) {
  try { await fn(); pass++; console.log("  PASS " + name) }
  catch (e) { fail++; failures.push({ name, message: String((e && e.stack) || e) }); console.log("  FAIL " + name + " => " + ((e && e.message) || e)) }
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')

try {
  // ═══════════════════════ 一、五步 SOP 提示词 SSOT ═══════════════════════
  await ok('S-01 POLICY_LINES_V2 恰好 7 条且冻结；WRITE_SOP_STEPS_V1 恰好 5 步且冻结', () => {
    assert.equal(POLICY_LEN(mpp.POLICY_LINES_V2), 7)
    assert.equal(Object.isFrozen(mpp.POLICY_LINES_V2), true)
    assert.equal(mpp.WRITE_SOP_STEPS_V1.length, 5)
    assert.equal(Object.isFrozen(mpp.WRITE_SOP_STEPS_V1), true)
    function POLICY_LEN(a) { return a.length }
  })

  await ok('S-02 slim/static/full/tool 均在 head 后、POLICY_LINES_V2 之前含五步 SOP 与全部关键锚点', () => {
    for (const level of ['slim', 'static', 'full', 'tool']) {
      const t = mpp.buildWriteRulesTextPre({ mode: 'unified', level, projectionMode: 'event_views', fallbackMode: 'inbox' })
      const iSop = t.indexOf('写记忆五步顺序')
      const iCore = t.indexOf(mpp.POLICY_LINES_V2[0])
      assert.ok(iSop > 0, level + ' 缺少五步 SOP 标题')
      assert.ok(iCore > iSop, level + ' 五步 SOP 必须位于 POLICY_LINES_V2[0] 之前: sop=' + iSop + ' core=' + iCore)
      for (const anchor of ['第 1 步', '第 2 步', '第 3 步', '第 4 步', '第 5 步', '严格按 1→2→3→4→5', 'memory_event(action="create"', 'memory_event(action="append"', 'eventId', 'sections:{doing,deadend,next}', 'fromEvents=true', '不要再补写一遍 memory_log', 'inboxRecordId']) {
        assert.ok(t.includes(anchor), level + ' 缺少 SOP 锚点: ' + anchor)
      }
      for (const ln of mpp.POLICY_LINES_V2) assert.ok(t.includes(ln), level + " 缺少 POLICY_LINES_V2 核心句")
    }
    // legacy 分支逐字不变且不含 SOP
    const leg = mpp.buildWriteRulesTextPre({ mode: 'legacy', level: 'static' })
    assert.ok(!leg.includes('写记忆五步顺序') && leg.includes('宁建勿挂'))
  })

  await ok('S-03 收尾铭文五步引导 + memory_log 定位为兼容/兜底入口（legacy 保持原契约）', () => {
    const rt = mpp.buildRuntimeFrameRulesPre({ mode: 'unified', fallbackMode: 'inbox', projectionMode: 'event_views' })
    assert.ok(rt.includes('五步顺序') && rt.includes('①定归属') && rt.includes('②写检查点') && rt.includes('③同步四段') && rt.length > 0)
    assert.ok(rt.includes('正常进展别丢收件箱') && rt.includes('不补写 memory_log') && rt.includes('inboxRecordId'))
    assert.equal(mpp.buildRuntimeFrameRulesPre({ mode: 'legacy' }), '')
    const dInbox = mpp.buildMemoryLogDescriptionPre('unified', 'inbox')
    assert.ok(dInbox.includes('兼容/兜底入口（不是写事件进展的首选') && dInbox.includes('确实无归属且非新任务'))
    assert.ok(dInbox.includes('当场用') && dInbox.includes('认领'), '描述需含当场认领引导')
    assert.equal(mpp.buildMemoryLogDescriptionPre('legacy', 'legacy'), mpp.buildMemoryLogDescriptionPre('legacy', undefined))
  })

  await ok('S-04 renderMemoryStatic 在 event_views/unified 下无过期旧句且含五步 SOP；legacy 模式逐字节不变', async () => {
    engine.config.promptPolicyMode = 'unified'
    engine.config.projectionMode = 'event_views'
    const st = engine.renderMemoryStatic()
    assert.ok(!st.includes('定期调用 memory_maintain 做 30 天蒸馏'), '不应残留旧 maintain 指引')
    assert.ok(!st.includes('宁建勿挂'), '不应残留宁建勿挂')
    assert.ok(!st.includes('memory_note(kind=plan) 把它重写'), '不应残留 PLAN 重写旧句')
    assert.ok(!st.includes('把有记录价值的写进今日日志'), '不应残留自动沉淀写今日日志旧句')
    assert.ok(st.includes('写记忆五步顺序') && st.includes('第 5 步'))
    assert.ok(st.includes('memory_maintain 在事件视图下仅做只读清点'))
    // 2026-12-28 重钉：CR-10 在静态段尾部追加 270 字符固定 footer + 换行；原 4328 基线 + 271 = 实测 4599。
    engine.config.promptPolicyMode = 'legacy'
    engine.config.projectionMode = 'legacy_files'
    const legSt = engine.renderMemoryStatic()
    assert.ok(!legSt.includes('写记忆五步顺序') && legSt.includes('定期调用 memory_maintain 做 30 天蒸馏') && legSt.includes('宁建勿挂') && legSt.includes('memory_note(kind=plan) 把它重写'))
    assert.equal(legSt.length, 4599, 'legacy renderMemoryStatic 长度锁：新增固定 footer 后实测 4599 字符: ' + legSt.length)
    engine.config.promptPolicyMode = 'unified'
    engine.config.projectionMode = 'event_views'
  })

  // ═══════════════════════ 二、焦点事件识别 resolveBoundFocusEventIdPre ═══════════════════════
  await ok('F-01 从 create 的 tool/result「事件已建立: evt_xxx」识别焦点（兼容多种 tool/result 结构），忽略后续普通工具', async () => {
    const now = Date.now()
    const mkCall = (id, name, args, t) => ({ type: 'tool/call', time: t, data: { name, callId: id, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })
    const mkResMsg = (callId, text, t) => ({ type: 'tool/result', time: t, data: { message: { role: 'tool', content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text }] }] } } })
    const seq = [
      mkCall('c1', 'memory_event', { action: 'create', name: '刚创建的新任务' }, now - 60000),
      mkResMsg('c1', '事件已建立: evt_1234abcd\n名称: 刚创建的新任务\n状态: active', now - 55000),
      mkCall('c2', 'read', { file_path: 'a.js' }, now - 5000),
      { type: 'tool/result', time: now - 1000, data: { message: { content: [{ toolCallId: 'c2', content: [{ type: 'text', text: '文件内容事件已建立: evt_ffffffff（阅读历史文本里的假样例）' }] }] } } },
    ]
    const id1 = await hooks.resolveBoundFocusEventIdPre({ sessionEventList: seq, nowMs: now, storeEvents: [{ id: 'evt_1234abcd', status: 'active' }, { id: 'evt_ffffffff', status: 'active' }] })
    assert.equal(id1, 'evt_1234abcd', '应取 create 回执的新事件 evt_1234abcd，而非后续普通 read 结果文本')

    // 真实宿主另一种结构：block.content 直接是字符串 + data.content 为字符串
    const seq2 = [
      { type: 'tool/result', time: now - 2000, data: { callId: 'c9', message: { content: [{ toolCallId: 'c9', type: 'tool-result', content: '事件已建立: evt_9a9b9c9d\n状态: active' }] } } },
      { type: 'tool/result', time: now - 1000, data: { content: '事件已建立: evt_deadbeef' } },
    ]
    assert.equal(await hooks.resolveBoundFocusEventIdPre({ sessionEventList: seq2, nowMs: now }), 'evt_deadbeef')
    assert.equal(await hooks.resolveBoundFocusEventIdPre({ sessionEventList: [seq2[0]], nowMs: now }), 'evt_9a9b9c9d')
  })

  await ok('F-02 跳过 closed/不存在事件选上一个活跃焦点；忽略超 30 分钟窗口、dryRun 与无关事件', async () => {
    const now = Date.now()
    const evs = [
      { type: 'tool/call', time: now - 31 * 60000, data: { name: 'memory_event', arguments: { eventId: 'evt_0de57101', action: 'append' } } },
      { type: 'tool/call', time: now - 200000, data: { name: 'memory_event', arguments: { eventId: 'evt_c105ed01', action: 'append' } } },
      { type: 'tool/call', time: now - 150000, data: { name: 'memory_event', arguments: { eventId: 'evt_ac11ee01', action: 'append' } } },
      { type: 'tool/call', time: now - 100000, data: { name: 'memory_event', arguments: { eventId: 'evt_c105ed02', action: 'append' } } },
      { type: 'tool/call', time: now - 50000, data: { name: 'memory_log', arguments: { note: 'x', dryRun: true, eventId: 'evt_d4b70001' } } },
    ]
    const pool = [
      { id: 'evt_0de57101', status: 'active' },
      { id: 'evt_c105ed01', status: 'closed' },
      { id: 'evt_ac11ee01', status: 'active' },
      { id: 'evt_c105ed02', status: 'closed' },
      { id: 'evt_d4b70001', status: 'active' },
    ]
    const got = await hooks.resolveBoundFocusEventIdPre({ sessionEventList: evs, nowMs: now, storeEvents: pool })
    assert.equal(got, 'evt_ac11ee01')
    assert.equal(await hooks.resolveBoundFocusEventIdPre({ sessionEventList: evs, nowMs: now }), 'evt_c105ed02', '未传 storeEvents 时按最近候选返回')
    assert.equal(await hooks.resolveBoundFocusEventIdPre({ sessionEventList: [{ type: 'tool/call', time: now - 40000, data: { name: 'bash', arguments: {} } }], nowMs: now }), '')
  })

  await ok('F-03 _focusIds 接线：刚 create 的新事件经真 refreshEventStatePre 进入焦点并被标为当前', async () => {
    const wsF = path.join(root, 'ws-focus')
    fs.mkdirSync(wsF, { recursive: true })
    const agent = { session: { id: 's-focus-1', header: { cwd: wsF }, events: [] } }
    const pF = await engine.resolvePaths(agent)
    fs.mkdirSync(pF.handoffDir, { recursive: true })
    const spF = path.join(pF.handoffDir, 'event-store.json')
    const older = await eventStorePre.create(spF, { name: '较早的旧任务事件', summary: '旧任务' })
    const newer = await eventStorePre.create(spF, { name: '本会话刚 create 的新事件', summary: '新任务' })
    const now = Date.now()
    agent.session.events = [
      { type: 'tool/call', time: now - 10000, data: { name: 'memory_event', callId: 'cf1', arguments: JSON.stringify({ action: 'create', name: '本会话刚 create 的新事件' }) } },
      { type: 'tool/result', time: now - 9000, data: { message: { content: [{ type: 'tool-result', toolCallId: 'cf1', content: [{ type: 'text', text: '事件已建立: ' + newer.id + '\n名称: 本会话刚 create 的新事件\n状态: active' }] }] } } },
    ]
    engine.state.focusEventId = older.id
    await engine.refreshEventStatePre(agent)
    assert.equal(engine.state.focusEventIdsPre[0], newer.id, 'focusEventIdsPre 首项应为刚 create 的新事件: ' + JSON.stringify(engine.state.focusEventIdsPre))
  })

  // ═══════════════════════ 三、自动沉淀路由 bound_event ═══════════════════════
  await ok('R-01 默认（不传 mode）bound_event 把 logPts 写进焦点事件 checkpoints 而不写进 Inbox', async () => {
    const pDir = path.join(root, 'route-r1')
    fs.mkdirSync(path.join(pDir, 'handoff'), { recursive: true })
    const storePath = path.join(pDir, 'handoff', 'event-store.json')
    const ev = await eventStorePre.create(storePath, { name: 'R-01 焦点任务', summary: '绑定测试' })
    const now = Date.now()
    const sess = [
      { type: 'tool/call', time: now - 5000, data: { name: 'memory_event', callId: 'r1c', arguments: JSON.stringify({ action: 'create', name: 'R-01 焦点任务' }) } },
      { type: 'tool/result', time: now - 4000, data: { message: { content: [{ toolCallId: 'r1c', content: [{ type: 'text', text: '事件已建立: ' + ev.id }] }] } } },
    ]
    const beforeCps = (await eventStorePre.detail(storePath, ev.id)).event.checkpoints.length
    const r1 = await hooks.routeAutoConsolidateLogPointsPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, today: '2026-12-27', logPoints: ['绑定焦点事件要点甲（已验证 PASS）', '绑定焦点事件要点乙（已验证 PASS）'], sessionEventList: sess, nowMs: now })
    assert.equal(r1.written, 2, 'written 应为 2: ' + JSON.stringify(r1))
    assert.equal(r1.toEvent, 2)
    assert.equal(r1.targetType, 'event')
    assert.ok(!fs.existsSync(inboxPathPre(pDir)), '不应创建 inbox-records.json')
    const det1 = await eventStorePre.detail(storePath, ev.id)
    assert.equal(det1.event.checkpoints.length, beforeCps + 2)
    assert.ok(det1.event.checkpoints.some((c) => c.text.includes('要点甲')))
    assert.ok(det1.event.checkpoints.some((c) => c.text.includes('要点乙')))

    // ② 重放幂等：written=0、deduped=2，不重复追加检查点
    const r2 = await hooks.routeAutoConsolidateLogPointsPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, today: '2026-12-27', logPoints: ['绑定焦点事件要点甲（已验证 PASS）', '绑定焦点事件要点乙（已验证 PASS）'], sessionEventList: sess, nowMs: now })
    assert.equal(r2.written, 0)
    assert.equal(r2.deduped, 2, 'deduped 应为 2: ' + JSON.stringify(r2))
    assert.equal((await eventStorePre.detail(storePath, ev.id)).event.checkpoints.length, beforeCps + 2)
  })

  await ok('R-02 bound_event 无焦点/closed 时转为待审批项目笔记提案，保留写入数、去重数与原文断言', async () => {
    // 口径变更：未命中活跃焦点时不再制造未认领 Inbox 死信；改存 project_note 提案，仍须人工审批。
    const pDir = path.join(root, 'route-r2')
    fs.mkdirSync(path.join(pDir, 'handoff'), { recursive: true })
    const storePath = path.join(pDir, 'handoff', 'event-store.json')
    const proposalQueuePath = path.join(root, 'route-r2-proposals', 'pending-proposals.json')
    const closedEv = await eventStorePre.create(storePath, { name: '已收口旧事件' })
    await eventStorePre.close(storePath, closedEv.id, { outcome: '完成' })
    const now = Date.now()
    const sess = [{ type: 'tool/call', time: now - 5000, data: { name: 'memory_log', arguments: JSON.stringify({ note: 'x', eventId: closedEv.id }) } }]
    const pts = ['无焦点沉淀要点A（同 80 字前缀）', '无焦点沉淀要点B（同 80 字前缀）']
    const r1 = await hooks.routeAutoConsolidateLogPointsPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, proposalQueuePath, today: '2026-12-27', logPoints: pts, sessionEventList: sess, nowMs: now })
    assert.equal(r1.targetType, 'proposal')
    assert.equal(r1.written, 2)
    assert.equal(r1.toProposal, 2)
    assert.equal(r1.toInbox, 0)
    assert.equal(r1.deduped, 0)
    const proposalRows = listProposalsPre(proposalQueuePath, { status: 'pending', limit: 10 })
    assert.equal(proposalRows.length, 2, '两条无焦点要点都必须持久进入审批队列')
    assert.deepEqual(new Set(proposalRows.map((x) => x.text)), new Set(pts), '审批队列必须保留两条原文')
    assert.equal(fs.existsSync(inboxPathPre(pDir)), false, 'bound_event 无焦点不得创建 Inbox 文件')
    const r2 = await hooks.routeAutoConsolidateLogPointsPre({ projectDir: pDir, storePath, eventStoreApi: eventStorePre, proposalQueuePath, today: '2026-12-27', logPoints: pts, sessionEventList: sess, nowMs: now })
    assert.equal(r2.written, 0)
    assert.equal(r2.deduped, 2)
    assert.equal(r2.toProposal, 2)
    assert.equal(listProposalsPre(proposalQueuePath, { status: 'pending', limit: 10 }).length, 2, '重复路由不新增候选行')
    assert.equal(fs.existsSync(inboxPathPre(pDir)), false, '重复路由仍不得回落 Inbox')
  })

  await ok('R-03 excludeTexts 排除与 event_progress 重叠的 logPt；consolidateTurn 端到端不在同一事件刷两遍', async () => {
    // 直接测 routeAutoConsolidateLogPointsPre 的 excludeTexts
    const pDir = path.join(root, 'route-r3')
    fs.mkdirSync(path.join(pDir, 'handoff'), { recursive: true })
    const storePath = path.join(pDir, 'handoff', 'event-store.json')
    const ev = await eventStorePre.create(storePath, { name: 'R-03 焦点任务' })
    const now = Date.now()
    const sess = [{ type: 'tool/call', time: now - 5000, data: { name: 'memory_event', arguments: { action: 'append', eventId: ev.id } } }]
    const fullText = '完成写记忆五步顺序 SOP 与焦点路由接线并通过全部契约测试'
    const rx = await hooks.routeAutoConsolidateLogPointsPre({
      projectDir: pDir, storePath, eventStoreApi: eventStorePre, today: '2026-12-27',
      logPoints: [fullText, '未在 event_progress 中的独立补充要点'], sessionEventList: sess, nowMs: now,
      excludeTexts: [fullText],
    })
    assert.equal(rx.written, 1)
    assert.equal(rx.deduped, 1)
    const cps = (await eventStorePre.detail(storePath, ev.id)).event.checkpoints
    assert.equal(cps.filter((c) => c.text.includes('写记忆五步顺序 SOP 与焦点路由')).length, 0, 'excludeTexts 命中的文本不应写进事件')

    // 真 consolidateTurn 端到端（mock 子代理回包，真事件库与 Inbox 落盘）
    const wsC = path.join(root, 'ws-consolidate')
    fs.mkdirSync(wsC, { recursive: true })
    const agentC = { session: { id: 'sess-cons-rt', header: { cwd: wsC }, events: [] }, ctx: { get() {} } }
    const pC = await engine.resolvePaths(agentC)
    fs.mkdirSync(pC.handoffDir, { recursive: true })
    const spC = path.join(pC.handoffDir, 'event-store.json')
    const evC = await eventStorePre.create(spC, { name: 'consolidateTurn 端到端目标任务' })
    const nowC = Date.now()
    agentC.session.events = [
      { type: 'turn/start', time: nowC - 60000, data: { turn: 77 } },
      { type: 'user/message', time: nowC - 59000, data: { message: { role: 'user', content: [{ type: 'text', text: '请完成五步记忆写入顺序 SOP 提示词与焦点事件路由接线的端到端验证工作，要求确认自动沉淀写入绑定当前焦点事件且不重复刷检查点、不回落收件箱。' }] } } },
      { type: 'assistant/message', time: nowC - 20000, data: { message: { role: 'assistant', content: [{ type: 'text', text: '已完成五步记忆写入接线与焦点事件识别改造，契约测试与落盘断言全部通过，确认自动沉淀会绑定刚创建的目标事件并排除重复文本。' }] } } },
      { type: 'tool/call', time: nowC - 15000, data: { name: 'memory_event', callId: 'cc-create', arguments: JSON.stringify({ action: 'create', name: 'consolidateTurn 端到端目标任务' }) } },
      { type: 'tool/result', time: nowC - 14000, data: { message: { content: [{ toolCallId: 'cc-create', content: [{ type: 'text', text: '事件已建立: ' + evC.id }] }] } } },
      { type: 'turn/end', time: nowC - 10000, data: { turn: 77, reason: { kind: 'completed' } } },
    ]
    engine.config.autoConsolidate = true
    engine.config.autoConsolidateMinChars = 1
    const _prevAcm = engine.config.autoConsolidateWriteMode
    delete engine.config.autoConsolidateWriteMode // 显式删除走 DEFAULT_CONFIG 的 bound_event 默认
    engine.config.projectionMode = 'event_views'
    engine.config.promptPolicyMode = 'unified'
    const origCfg = { autoConsolidate: engine.config.autoConsolidate, minChars: engine.config.autoConsolidateMinChars, cooldown: engine.config.autoConsolidateCooldownMinutes, maxDaily: engine.config.autoConsolidateDailyMax }
    engine.config.autoConsolidateCooldownMinutes = 0
    engine.config.autoConsolidateDailyMax = 50
    const origRunSub = engine.runSubagentOutcomePre
    const overlapText = '端到端五步接线已完成且验证通过（event_progress 与 log 重叠句）'
    engine.runSubagentOutcomePre = async () => ({ kind: 'ok', text: JSON.stringify({ schemaVersion: 1, items: [
      { kind: 'event_progress', eventId: evC.id, text: overlapText },
      { kind: 'inbox', text: overlapText },
    ] }) })
    try {
      await engine.withAgent(agentC, () => engine.consolidateTurn(77, agentC))
    } finally {
      engine.runSubagentOutcomePre = origRunSub
      engine.config.autoConsolidate = origCfg.autoConsolidate
      engine.config.autoConsolidateMinChars = origCfg.minChars
      engine.config.autoConsolidateCooldownMinutes = origCfg.cooldown
      engine.config.autoConsolidateDailyMax = origCfg.maxDaily
      if (_prevAcm !== undefined) engine.config.autoConsolidateWriteMode = _prevAcm
    }
    const detC = await eventStorePre.detail(spC, evC.id)
    const hitCnt = detC.event.checkpoints.filter((c) => String(c.text || '').includes('端到端五步接线已完成且验证通过')).length
    assert.equal(hitCnt, 1, '重叠要点在目标事件里只能出现 1 次，实际 ' + hitCnt + ': ' + JSON.stringify(detC.event.checkpoints.map(c => c.text)))
    const ibC = fs.existsSync(inboxPathPre(pC.projectDir)) ? (await listInboxRecordsPre(inboxPathPre(pC.projectDir))).items : []
    assert.equal(ibC.filter((r) => String(r.text || '').includes('端到端五步接线已完成且验证通过')).length, 0, '焦点存在且已写 event_progress 时不应再落 Inbox')
  })

  // ═══════════════════════ 四、Inbox 待认领提醒升级与防预算挤掉 ═══════════════════════
  await ok('I-01 Inbox 有 3 条未认领记录时 noticeText 为含①②③与真实 rec_xxx 的待办清单，长度 ≤550；全认领后清空', async () => {
    const pDir = path.join(root, 'inbox-notice')
    fs.mkdirSync(path.join(pDir, 'inbox'), { recursive: true })
    const ids = ['rec_aaaabbbbcccc0001', 'rec_dddd111122223333', 'rec_eeee444455556666']
    const now = Date.now()
    const records = ids.map((id, i) => ({ id, at: now - i * 1000, memDate: '2026-12-27', kind: 'log', text: '待认领随记 ' + i, origin: 'auto-consolidate', idemKey: 'k' + i, status: 'unassigned', linkedEventId: null, claimedAt: null, history: [] }))
    fs.writeFileSync(inboxPathPre(pDir), JSON.stringify({ version: 1, updatedAt: now, records }, null, 2))
    const r1 = await hooks.computeInboxVisibilityPre({ projectDir: pDir, mode: 'A' })
    assert.equal(r1.unassignedCount, 3)
    assert.ok(r1.noticeText.includes('[待办 · 收件箱有 3 条未认领随记]'))
    for (const s of ['①', '②', '③', 'memory_event(action="create"', 'inboxRecordId', 'memory_recall(scope="inbox"', '不要忽略']) assert.ok(r1.noticeText.includes(s), '缺少: ' + s)
    assert.ok(r1.noticeText.includes(ids[0]) || r1.noticeText.includes(ids[1]), '必须含真实样本 rec_ ID: ' + r1.noticeText)
    assert.ok(r1.noticeText.length <= 550, '长度应 ≤550，实测 ' + r1.noticeText.length)
    // 字节稳定性：同状态重复调用逐字节相同
    const r1Again = await hooks.computeInboxVisibilityPre({ projectDir: pDir, mode: 'A' })
    assert.equal(r1Again.noticeText, r1.noticeText)
    // mode=off 返回空
    const rOff = await hooks.computeInboxVisibilityPre({ projectDir: pDir, mode: 'off' })
    assert.equal(rOff.noticeText, '')
    // 全部标记 claimed
    for (const r of records) { r.status = 'claimed'; r.linkedEventId = 'evt_12345678' }
    fs.writeFileSync(inboxPathPre(pDir), JSON.stringify({ version: 1, updatedAt: now, records }, null, 2))
    const r2 = await hooks.computeInboxVisibilityPre({ projectDir: pDir, mode: 'A' })
    assert.equal(r2.noticeText, '')
    assert.equal(r2.unassignedCount, 0)
  })

  await ok('I-02 zone/envelope 与完整/精简帧真实渲染：与 water-advisory 同场时 inbox 待办不被挤掉', async () => {
    const notice = '\n[待办 · 收件箱有 3 条未认领随记] 请按①②③顺序认领（测试样本）'
    const waterBody = '\n[上下文水位提示] ' + '上下文接近上限请保存交接进展。'.repeat(18)
    const segs = [
      { bucket: 'otherDynamic', kind: 'water-advisory', text: waterBody, priority: 'must' },
      { bucket: 'otherDynamic', kind: 'inbox-unassigned-notice', text: notice, priority: 'must' },
      { bucket: 'otherDynamic', kind: 'diagnostic', text: 'x'.repeat(1200), priority: 'low' },
    ]
    assert.equal(zoneOfKindPre('inbox-unassigned-notice'), 'memory')
    assert.notEqual(zoneOfKindPre('inbox-unassigned-notice'), 'channel')
    const zones = enforceChannelCapPre(segs, 300)
    assert.ok(!zones.dropped.some((d) => d.kind === 'inbox-unassigned-notice'))
    const env = composeMemoryEnvelopePre({ segments: zones.segs, limits: { otherDynamic: 600 } })
    assert.ok(env.text.includes('[待办 · 收件箱有'))
    assert.ok(!env.dropped.some((d) => d.kind === 'inbox-unassigned-notice'))

    // 真引擎 human_full（非 units）：同时存在 water-advisory 与紧张 otherDynamic 预算
    const wsI = path.join(root, 'ws-inbox-frame')
    fs.mkdirSync(wsI, { recursive: true })
    const agentI = { session: { id: 's-inbox-frame', header: { cwd: wsI }, events: [] } }
    await engine.resolvePaths(agentI)
    engine.config.promptPolicyMode = 'unified'
    engine.config.projectionMode = 'event_views'
    engine.config.waterLevelAdvisory = true
    engine.config.isUnattendedNow = undefined
    engine.state.ws = 'ws-inbox-frame'
    engine.state.inboxNoticeText = notice
    const stI = engine.stateFor(agentI) || engine.state
    stI.ws = 'ws-inbox-frame'
    stI.inboxNoticeText = notice
    stI.waterLevelSample = { ratio: 0.92, measuredRatio: 0.92, windowVerified: true, threshold: 0.8, at: Date.now() }
    stI.waterLevelRatio = 0.92
    stI.waterLevelAt = Date.now()
    stI._injectTierPre = 'human_full'
    const prevWaterTh = engine.config.waterLevelThreshold
    engine.config.waterLevelThreshold = 0.8
    const prevOther = engine.config.otherDynamicBudgetChars
    const prevDelivery = engine.config.deliveryPolicy
    engine.config.otherDynamicBudgetChars = 900
    engine.config.deliveryPolicy = null
    try {
      const fullTxt = String(engine.renderMemoryDynamic({ agent: agentI }) || '')
      assert.ok(fullTxt.includes('[待办 · 收件箱有'), 'human_full 在 water-advisory 同场且预算紧张时必须保留 Inbox 待办')
      const draftMeta = engine.state.envelopeMeta
      assert.ok(draftMeta && !(draftMeta.dropped || []).some((d) => d.kind === 'inbox-unassigned-notice'), 'inbox-unassigned-notice 不得被 envelope drop: ' + JSON.stringify(draftMeta && draftMeta.dropped))

      // 真引擎 human_slim 非 units 路径
      stI._injectTierPre = 'human_slim'
      const slimTxt = String(engine.renderSlimSnapshotPre('', agentI) || '')
      assert.ok(slimTxt.includes('[待办 · 收件箱有'), 'human_slim 非 units 路径必须包含 Inbox 待办')

      // 真引擎 human_slim units 路径（即便预算较紧也不静默丢）
      const basePol = resolveRuntimePolicy({}).policy
      engine.config.deliveryPolicy = { ...basePol, deliveryMode: 'units', enabled: true, transport: { ...(basePol.transport || {}), strength: 'hard', jsChars: 7200 } }
      const slimUnits = String(engine.renderSlimSnapshotPre('', agentI) || '')
      const draft = engine.state._unitDeliveryDraftsPre && engine.state._unitDeliveryDraftsPre.slim

      assert.ok(draft && !draft.result.receipt.budgetOvercommit, 'slim units 不得 budgetOvercommit: ' + JSON.stringify(draft && draft.result.receipt.degradations))
      assert.ok(slimUnits.includes('[待办 · 收件箱有'), 'human_slim units 路径必须包含 Inbox 待办')
    } finally {
      engine.config.otherDynamicBudgetChars = prevOther
      engine.config.deliveryPolicy = prevDelivery
      engine.config.waterLevelThreshold = prevWaterTh
      stI.inboxNoticeText = ''
      stI.waterLevelRatio = 0
    }
  })

  await ok('S-05 完整帧运行时（plan 标题 / water-advisory / 收尾铭文）无旧重写句；client.js 镜像常量仅供 legacy 与设置页使用', async () => {
    const wsP = path.join(root, 'ws-full-clean')
    fs.mkdirSync(wsP, { recursive: true })
    const agentP = { session: { id: 's-full-clean', header: { cwd: wsP }, events: [] } }
    await engine.resolvePaths(agentP)
    engine.config.promptPolicyMode = 'unified'
    engine.config.projectionMode = 'event_views'
    const stP = engine.stateFor(agentP) || engine.state
    stP.ws = 'ws-full-clean'
    stP.planText = '## 目标\n验证白板标题动态替换'
    stP.planUpdatePending = null
    stP.waterLevelSample = { ratio: 0.9, measuredRatio: 0.9, windowVerified: true, threshold: 0.75, at: Date.now() }
    const prevDelivery = engine.config.deliveryPolicy
    const prevOther = engine.config.otherDynamicBudgetChars
    engine.config.deliveryPolicy = null
    delete engine.config.otherDynamicBudgetChars
    try {
      stP._injectTierPre = 'human_full'
      const fullOut = String(engine.renderMemoryDynamic({ agent: agentP }) || '')
      assert.ok(fullOut.length > 0)
      assert.ok(!fullOut.includes('用 memory_note(kind=plan) 重写**'), '完整帧白板标题不得残留「用 memory_note(kind=plan) 重写」')
      assert.ok(!fullOut.includes('模型应尽快用 memory_note(kind=plan)'), '水位提示不得要求用 memory_note(kind=plan) 重写白板全貌')
      assert.ok(!fullOut.includes('memory_note(kind=handoff) 写交接账本'), '水位提示不得要求手写 handoff 账本')
      assert.ok(!fullOut.includes('宁建勿挂'), '完整帧不得残留「宁建勿挂」')
      assert.ok(fullOut.includes('写记忆五步顺序'), '完整帧铭文应包含五步 SOP')
      assert.ok(fullOut.includes('事件自动投影,用户在面板可见'), '白板标题应标注事件自动投影')
      // 白板更新请求（pre-step 独立消息）同样无旧句
      const prevAc = engine.config.autoContinueEnabled, prevHe = engine.config.handoffEnabled
      engine.config.autoContinueEnabled = true
      engine.config.handoffEnabled = true
      const planReq = engine.withAgent(agentP, () => {
        engine.state.planUpdatePending = { reason: 'water', at: Date.now() }
        return engine.renderPlanUpdateRequest()
      })
      engine.config.autoContinueEnabled = prevAc
      engine.config.handoffEnabled = prevHe
      assert.ok(planReq.length > 0)
      assert.ok(planReq.includes('无需手写账本或覆盖白板全文') && !planReq.includes('完整新全貌'))
    } finally {
      engine.config.deliveryPolicy = prevDelivery
      if (prevOther !== undefined) engine.config.otherDynamicBudgetChars = prevOther
      stP.planText = ''
      stP.planUpdatePending = null
      stP.waterLevelSample = null
    }
  })

  // ═══════════════════════ 五、[硬约束] 共 N 条口径一致 ═══════════════════════
  await ok('H-01 [硬约束] 共 N 条的 N 与 renderRulesForTierPre 实际渲染条数一致（_slimRuleCountPre 与回落路径同口径）', async () => {
    const wsH = path.join(root, 'ws-hard')
    fs.mkdirSync(wsH, { recursive: true })
    const agentH = { session: { id: 's-hard-1', header: { cwd: wsH }, events: [] } }
    await engine.resolvePaths(agentH)
    const userText = [
      '## 2026-12-01',
      '- 第一条硬性规则：严禁提交未经测试的代码',
      '  - 说明一：测试必须真实运行不能造假',
      '  - 说明二：失败日志需要贴出关键报错词',
      '- 第二条硬性规则：修改文件前必须先读取原文件',
    ].join('\n')
    engine.state.userText = userText
    engine.state.notesText = ''
    engine.config.rulesLayeringMode = 'self'
    engine.state._slimRuleCountPre = undefined
    await engine.refreshEventStatePre(agentH)
    const extracted = extractRulesLayerPre({ userText, notesText: '', rulesLayeringMode: 'self' })
    const rpFull = renderRulesForTierPre({ rules: extracted, tier: 'human_full' })
    assert.ok(extracted.rules.some((r) => r.kind === 'note'), 'fixture 必须产生 note 子条目以覆盖混合口径：' + JSON.stringify(extracted.rules.map(r=>r.kind)))
    const renderedLines = rpFull.text.split('\n').filter((l) => l.startsWith('- ')).length
    assert.equal(renderedLines, rpFull.counts.rendered, 'renderRulesForTierPre 渲染行数与 counts.rendered 应一致')
    assert.equal(engine.state._slimRuleCountPre, renderedLines, '_slimRuleCountPre 必须等于实际规则渲染条数: pre=' + engine.state._slimRuleCountPre + ' rendered=' + renderedLines)
    engine.state._slimRuleCountPre = undefined // 测回落路径
    const slimTxt = String(engine.renderSlimSnapshotPre('', agentH) || '')
    const mPtr = slimTxt.match(/\[硬约束\] 共 (\d+) 条/)
    assert.ok(mPtr, '精简帧必须包含 [硬约束] 共 N 条指针: ' + slimTxt.slice(0, 400))
    assert.equal(Number(mPtr[1]), renderedLines, '[硬约束] 共 N 条的 N 必须等于实际规则段条目总数')
    assert.equal(engine.state._slimRuleCountPre, undefined) // 非 units 精简渲染不写 state._slimRuleCountPre（仅回落抽取计数）
  })
} catch (e) {
  fail++
  console.log('FATAL ' + ((e && e.stack) || e))
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) console.log(JSON.stringify(failures, null, 2))
setTimeout(() => process.exit(fail > 0 ? 1 : 0), 200)
