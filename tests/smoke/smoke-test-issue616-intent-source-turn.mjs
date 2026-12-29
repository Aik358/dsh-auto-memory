#!/usr/bin/env node
/**
 * [issue616-intent-source-turn] Issue #616 集成回归：
 *   1) pickConsolidationTextPre 的 sourceKind 三级来源优先级矩阵（纯函数，支持 DAM_INTENT_CLEAN_MODULE 覆盖模块 URL）；
 *   2) 端到端 consolidateTurn：本轮 turn 窗口限窗 + 注入来源过滤 + reasoning 剔除 + 缺轮界绝不回退全会话，
 *      正路径验证 runSubagent / prompt / episodic.append / 真实巩固 episode 的 intent 与 entities。
 * 真行为纪律：全部真 import → 真构造 → 真调用 → 断言返回值与副作用。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { MemoryEngine, flushDiagnostics } from '../lib/audit-engine.mjs'
import { createEpisodicStorePre } from '../../lib/episodic-store.js'

// ★临时根目录纪律：沙箱里 os.tmpdir() 可能返回 undefined\temp，固定使用显式 Temp 前缀。
const TEMP_ROOT = 'C:/Users/JH Z/AppData/Local/Temp'
await mkdir(TEMP_ROOT, { recursive: true })
const BASE = await mkdtemp(path.join(TEMP_ROOT, 'dam-i616-intent-turn-'))
const PREV_DSH_HOME = process.env.DSH_HOME

// 支持 DAM_INTENT_CLEAN_MODULE 指定模块 URL / 路径（供变异副本加载）；默认加载仓库真实模块。
const defaultModuleUrl = new URL('../../lib/intent-clean.js', import.meta.url)
const modEnv = process.env.DAM_INTENT_CLEAN_MODULE
let targetModuleUrl = defaultModuleUrl.href
if (modEnv) {
  targetModuleUrl = /^(?:file|https?):\/\//i.test(modEnv) ? modEnv : pathToFileURL(path.resolve(modEnv)).href
}
const { pickConsolidationTextPre } = await import(targetModuleUrl)
assert.equal(typeof pickConsolidationTextPre, 'function', 'pickConsolidationTextPre 必须是可调用函数')

let pass = 0, fail = 0
const failedNames = []
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ok - ' + name) }
  else { fail++; failedNames.push(name); console.error('  FAIL - ' + name + (detail !== undefined ? '  ' + String(detail) : '')) }
}
function eq(actual, expected, name) {
  const same = JSON.stringify(actual) === JSON.stringify(expected)
  ok(same, name, same ? '' : 'expected=' + JSON.stringify(expected) + ' actual=' + JSON.stringify(actual))
}

// ============================================================================
// Part 1：纯函数 pickConsolidationTextPre 来源分支矩阵（28 组）
// ============================================================================
const REAL_Q = '为什么 Python 档的 act.skill 在到站时拿不到 query 文本？'
const ANSWER = '已定位到帧到达时 JS 侧上下文未同步，并补充了回归测试与回滚验证说明。'
const U = (text) => ({ role: 'user', eventType: 'user/message', text })
const S = (text, sourceKind) => ({ role: 'user', eventType: 'user/message', text, sourceKind })
const A = (text) => ({ role: 'assistant', eventType: 'assistant/message', text })

console.log('[P1-PURE] pickConsolidationTextPre sourceKind 矩阵（module=' + targetModuleUrl + '）')
{
  const matrix = [
    ['01 仅显式 user', [S(REAL_Q, 'user'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['02 仅缺省 sourceKind（undefined）', [U(REAL_Q), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['03 null sourceKind 走 tier 1', [S(REAL_Q, null), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['04 显式 user 后跟 time-context', [S(REAL_Q, 'user'), S('Time sampled while preparing turn 2: ...', 'time-context'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['05 缺省来源后跟 time-context', [U(REAL_Q), S('Time sampled...', 'time-context'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['06 显式 user 后跟 dsh-ops:batching-guidance', [S(REAL_Q, 'user'), S('dsh-ops:batching-guidance batch independent calls', 'dsh-ops:batching-guidance'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['07 dsh-ops 裸 kind 跳过', [S(REAL_Q, 'user'), S('dsh-ops notice body', 'dsh-ops'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['08 agent-message 跳过', [S(REAL_Q, 'user'), S('peer agent report', 'agent-message'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['09 subagent-settled 跳过', [S(REAL_Q, 'user'), S('subagent completion notice', 'subagent-settled'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['10 ptc-mode 跳过', [S(REAL_Q, 'user'), S('ptc mode enabled', 'ptc-mode'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['11 runtime-context 跳过（即使正文不含已知前缀）', [S(REAL_Q, 'user'), S('ordinary looking runtime text', 'runtime-context'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['12 skill-catalog 跳过', [S(REAL_Q, 'user'), S('skill catalog text', 'skill-catalog'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['13 model-selection 跳过', [S(REAL_Q, 'user'), S('model switched notice', 'model-selection'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['14 session-auto-resume 跳过', [S(REAL_Q, 'user'), S('session resumed notice', 'session-auto-resume'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['15 auto-memory 跳过（防自污染闭环）', [S(REAL_Q, 'user'), S('auto memory injected note', 'auto-memory'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['16 空串 sourceKind 显式存在 ⇒ 跳过', [S(REAL_Q, 'user'), S('empty kind synthetic payload', ''), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['17 未知桥接 kind 跳过', [S(REAL_Q, 'user'), S('bridge payload', 'some-bridge-kind'), A(ANSWER)], { userText: REAL_Q, assistantText: ANSWER }],
    ['18 本轮只有 time-context → userText 为空', [S('Time sampled...', 'time-context'), A(ANSWER)], { userText: '', assistantText: ANSWER }],
    ['19 本轮只有多种注入 kind → userText 为空', [S('a', 'time-context'), S('b', 'dsh-ops:batching-guidance'), S('c', 'agent-message'), A(ANSWER)], { userText: '', assistantText: ANSWER }],
    ['20 显式 user 优先于后面的缺省来源（tier 2 > tier 1）', [S('EXPLICIT_Q_MARK', 'user'), U('LATER_DEFAULT_Q_MARK'), A(ANSWER)], { userText: 'EXPLICIT_Q_MARK', assistantText: ANSWER }],
    ['21 显式 user 优先于前面的缺省来源', [U('EARLIER_DEFAULT_Q'), S('LATER_EXPLICIT_Q', 'user'), A(ANSWER)], { userText: 'LATER_EXPLICIT_Q', assistantText: ANSWER }],
    ['22 tier 2 之间取最后一条非空', [S('FIRST_EXPLICIT', 'user'), S('SECOND_EXPLICIT', 'user'), S('INJ', 'time-context')], { userText: 'SECOND_EXPLICIT', assistantText: '' }],
    ['23 tier 1 之间取最后一条非空', [U('FIRST_DEFAULT'), U('SECOND_DEFAULT'), S('INJ', 'dsh-ops')], { userText: 'SECOND_DEFAULT', assistantText: '' }],
    ['24 tier 1 已选后 tier 2 空白/纯信封不覆盖', [U(REAL_Q), S('   ', 'user'), S('<memory_system>纯注入</memory_system>', 'user')], { userText: REAL_Q, assistantText: '' }],
    ['25 assistant 尾部纯空白不覆盖有效正文', [S(REAL_Q, 'user'), A(ANSWER), A('   \n\t  ')], { userText: REAL_Q, assistantText: ANSWER }],
    ['26 真人引用 reminder（sourceKind=user）不被误删', [S('这段 <system-reminder>提醒</system-reminder> 为什么反复出现？', 'user'), S('Current runtime context. This snapshot supersedes earlier runtime context.', 'runtime-context'), A(ANSWER)], { userText: '这段 <system-reminder>提醒</system-reminder> 为什么反复出现？', assistantText: ANSWER }],
    ['27 tool/result 与非 user/message 事件不混入', [S(REAL_Q, 'user'), { role: 'user', eventType: 'tool/result', text: '{"x":1}', sourceKind: 'user' }, { role: 'user', eventType: 'user/message', text: 'bad kind', sourceKind: 'tool' }], { userText: REAL_Q, assistantText: '' }],
    ['28 纯防御：null / 非数组输入', null, { userText: '', assistantText: '' }],
  ]
  for (const [name, input, expected] of matrix) {
    let got, threw = false
    try { got = pickConsolidationTextPre(input) } catch (_) { threw = true }
    ok(!threw && got && got.userText === expected.userText && got.assistantText === expected.assistantText,
      'PURE-' + name, 'got=' + JSON.stringify(got))
  }
}

// ============================================================================
// Part 2：端到端 consolidateTurn（真 MemoryEngine + 真事件流 + 真 episodic store）
// ============================================================================
const MARK = {
  real: 'REALUSERQ616MARK',
  prevQ: 'PREVTURNREALQ616MARK',
  nextQ: 'NEXTTURNQ616MARK',
  inj: 'INJECTIONSIGNATURE616MARK',
}

const userMsgEv = (text, sourceKind = 'user') => ({
  type: 'user/message',
  data: { role: 'user', content: [{ type: 'text', text }], ...(sourceKind !== undefined ? { source: { kind: sourceKind } } : {}) },
})
// 故意按真实 user/message 形态（data 本身即 UserMessage、无 .message、无 .turn）测试 messageOfEvent。
const assistantMsgEv = (parts, turn = 1) => ({
  type: 'assistant/message',
  data: { turn, message: { role: 'assistant', content: Array.isArray(parts) ? parts : [{ type: 'text', text: String(parts) }] } },
})
const turnStartEv = (turn) => ({ type: 'turn/start', data: { turn } })
const turnEndEv = (turn) => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })

const LONG_SUFFIX = '这是一段足够长的真实技术讨论内容，包含实现细节、验证步骤、回滚方案与测试结论，用于稳定越过最小长度门槛。'

function makeHarness(label, extraConfig = {}) {
  const home = path.join(BASE, label)
  fs.mkdirSync(home, { recursive: true })
  process.env.DSH_HOME = home
  const engine = new MemoryEngine()
  engine.configLoaded = true
  Object.assign(engine.config, {
    autoConsolidate: true,
    autoConsolidateMinChars: 80,
    autoConsolidateCooldownMinutes: 0,
    autoConsolidateDailyMax: 50,
    dayBoundaryMinutes: 0,
    memoryHubEnabled: true,
    episodicMinSegments: 1,
    memoryAnchorEnabled: false,
    handoffEnabled: false,
    // ★钉死记忆根到临时 home（默认 config.memoryRoot 指向真实 ~/.dsh/memory，仅靠 DSH_HOME 不够）
    memoryRoot: path.join(home, 'memory', 'workspaces'),
    userMemoryDir: path.join(home, 'user'),
    ...extraConfig,
  })
  engine._autoCallDate = engine.memToday()
  engine._autoCallCount = 0
  const ws = path.join(home, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const agent = { id: 'agent-' + label, session: { id: 'sess-' + label, header: { cwd: ws }, events: [] }, ctx: { get() {} } }
  const rt = engine.runtimeFor(agent)
  rt.sessionId = agent.session.id
  rt.lastConsolidateAt = 0
  rt.lastTurn = undefined
  rt.consolidating = undefined

  const episodic = createEpisodicStorePre({ config: { minSegments: Number(engine.config.episodicMinSegments) || 1 } })
  const appendCalls = []
  const realAppend = episodic.append.bind(episodic)
  episodic.append = (seg) => { appendCalls.push({ ...seg }); return realAppend(seg) }
  const episodesLog = []
  const realConsolidate = episodic.consolidate.bind(episodic)
  episodic.consolidate = () => {
    const r = realConsolidate()
    if (r && r.ok && r.episode) episodesLog.push(r.episode)
    return r
  }
  engine._memoryHub = {
    stores: { episodic, procedures: null },
    crossFeed: () => ({ fed: [] }),
  }

  // 只替换最底层子代理执行边界（runSubagentOutcomePre 与 runSubagent 同步计数、同一 spy），
  // 其余 consolidateTurn 门控、窗口抽取、来源挑选、episodic 写入与日志落盘全部跑真实代码。
  let modelCalls = 0
  const prompts = []
  const modelReply = extraConfig.__modelReply ||
    '[TOPIC]\n沉淀来源与轮窗回归验证\n[LOG]\n- 本轮已确认沉淀输入只取当前轮真人提问与可见回复，注入上下文不会进入长期记忆要点。\n'
  const fakeOutcome = async (prompt, subLabel) => {
    modelCalls++
    prompts.push({ prompt: String(prompt), label: String(subLabel || '') })
    return { kind: 'ok', text: modelReply }
  }
  engine.runSubagentOutcomePre = fakeOutcome
  engine.runSubagent = async (text, subLabel, ...rest) => {
    const out = await fakeOutcome(text, subLabel, ...rest)
    return out && out.text ? out.text : ''
  }

  return {
    home, ws, engine, agent, rt, episodic, appendCalls, episodesLog,
    get modelCalls() { return modelCalls },
    get autoCallCount() { return engine._autoCallCount },
    prompts,
    pushEvents(evs) { agent.session.events.push(...evs) },
    resetConsolidationGates() {
      rt.lastConsolidateAt = 0
      rt.consolidating = undefined
    },
  }
}

async function runConsolidate(h, turn) {
  h.resetConsolidationGates()
  await h.engine.withAgent(h.agent, () => h.engine.consolidateTurn(turn, h.agent))
}

try {
  console.log('\n[E2E-N1] 上一轮有真人长问答，本轮只有 time-context / dsh-ops / agent-message 注入')
  {
    const h = makeHarness('n1')
    const t1User = MARK.prevQ + '：' + LONG_SUFFIX
    h.pushEvents([turnStartEv(1), userMsgEv(t1User, 'user'), assistantMsgEv('上一轮完整回复 ' + LONG_SUFFIX, 1), turnEndEv(1)])
    h.pushEvents([
      turnStartEv(2),
      userMsgEv('Time sampled while preparing turn 2: ' + MARK.inj + ' time-context ' + LONG_SUFFIX, 'time-context'),
      userMsgEv('dsh-ops:batching-guidance batching advice ' + MARK.inj + ' ' + LONG_SUFFIX, 'dsh-ops:batching-guidance'),
      userMsgEv('agent-message peer completion ' + MARK.inj + ' ' + LONG_SUFFIX, 'agent-message'),
      assistantMsgEv('本轮助手只回应了注入上下文 ' + LONG_SUFFIX, 2),
      turnEndEv(2),
    ])
    await runConsolidate(h, 2)
    ok(h.modelCalls === 0 && h.engine._autoCallCount === 0, 'N1 本轮只有注入 → runSubagent 调用 0 次且 _autoCallCount 不增', 'calls=' + h.modelCalls + ' auto=' + h.autoCallCount)
    ok(h.appendCalls.length === 0 && h.episodic.getStats().segmentsAppended === 0, 'N1 episodic.append 未新增段', 'appendCalls=' + h.appendCalls.length)
    ok(!h.episodic.hasCurrent && h.episodic.query().length === 0, 'N1 未产生 current 缓冲或 episode')

    // 对照：上一轮本身（turn 1）确实有真人问题与回复，应当能正常沉淀，证明上面 0 次不是引擎坏了。
    await runConsolidate(h, 1)
    ok(h.modelCalls === 1 && h.autoCallCount === 1, 'N1 对照：上一轮 turn 1 有真人长问答 → 正常沉淀 1 次（证明负路径非环境失效）', 'calls=' + h.modelCalls)
  }

  console.log('\n[E2E-N2] 本轮有真人问题，但 assistant 只有 reasoning part（无可见正文）')
  {
    const h = makeHarness('n2')
    const prevAns = '上一轮助手可见长回复不应被借用 ' + LONG_SUFFIX + ' ' + MARK.prevQ
    h.pushEvents([turnStartEv(1), userMsgEv('上一轮问题 ' + LONG_SUFFIX, 'user'), assistantMsgEv(prevAns, 1), turnEndEv(1)])
    h.pushEvents([
      turnStartEv(2),
      userMsgEv('本轮真人提出了一个足够具体且长度充足的问题，但助手只产出了内部推理 ' + LONG_SUFFIX, 'user'),
      assistantMsgEv([{ type: 'reasoning', text: 'INTERNAL_COT_ONLY_SECRET ' + MARK.inj + ' ' + LONG_SUFFIX }], 2),
      turnEndEv(2),
    ])
    await runConsolidate(h, 2)
    ok(h.modelCalls === 0 && h.autoCallCount === 0, 'N2 assistant 仅 reasoning → 不借上一轮旧回复凑数，runSubagent 0 次', 'calls=' + h.modelCalls)
    ok(h.appendCalls.length === 0, 'N2 episodic 段数不增')
  }

  console.log('\n[E2E-N3] 600ms 延迟窗口：下一轮 turn/start + 注入已写入事件流，调上一轮 consolidateTurn')
  {
    // N3-a：上一轮本身是注入轮（无真人问题），下一轮已写入真人问题 + 注入 → 绝不跨轮借下一轮的真人问题。
    const h1 = makeHarness('n3a')
    h1.pushEvents([
      turnStartEv(5),
      userMsgEv('Time sampled turn5 ' + MARK.inj + ' ' + LONG_SUFFIX, 'time-context'),
      assistantMsgEv('turn5 针对注入的回复 ' + LONG_SUFFIX, 5),
      turnEndEv(5),
      // turn 5 turn/end 后、延迟 consolidateTurn 执行前，turn 6 已开写
      turnStartEv(6),
      userMsgEv(MARK.nextQ + ' 下一轮真人问题 ' + LONG_SUFFIX, 'user'),
      userMsgEv('下一轮 dsh-ops:batching-guidance 注入 ' + MARK.inj, 'dsh-ops:batching-guidance'),
      assistantMsgEv('下一轮助手回复 ' + LONG_SUFFIX, 6),
      turnEndEv(6),
    ])
    await runConsolidate(h1, 5)
    ok(h1.modelCalls === 0 && h1.appendCalls.length === 0, 'N3-a 上一轮(turn5)只有注入、下一轮(turn6)有真人+注入 → 调 consolidateTurn(5) 绝不取下一轮内容', 'calls=' + h1.modelCalls)

    // N3-b：上一轮是有效真人轮，下一轮已写入新内容 → consolidateTurn(上一轮) 只取上一轮文本，不含下一轮标志词。
    const h2 = makeHarness('n3b')
    const prevRealQ = '上一轮真实决策问题 N3B_PREV_REAL ' + LONG_SUFFIX
    h2.pushEvents([
      turnStartEv(10),
      userMsgEv(prevRealQ, 'user'),
      assistantMsgEv('上一轮真实回复 N3B_PREV_ANS ' + LONG_SUFFIX, 10),
      turnEndEv(10),
      turnStartEv(11),
      userMsgEv(MARK.nextQ + ' 下一轮新问题绝不可混入 ' + LONG_SUFFIX, 'user'),
      assistantMsgEv('下一轮新回复 NEXT_TURN_ANS_FORBIDDEN ' + LONG_SUFFIX, 11),
      turnEndEv(11),
    ])
    await runConsolidate(h2, 10)
    ok(h2.modelCalls === 1 && h2.prompts.length === 1, 'N3-b 上一轮有效时按上一轮 turn 窗口正常沉淀 1 次', 'calls=' + h2.modelCalls)
    const p = (h2.prompts[0] || {}).prompt || ''
    ok(p.includes('N3B_PREV_REAL') && p.includes('N3B_PREV_ANS') && !p.includes(MARK.nextQ) && !p.includes('NEXT_TURN_ANS_FORBIDDEN'),
      'N3-b prompt 仅含第 10 轮文本、不含第 11 轮用户/助手文本', p.slice(-400))
  }

  console.log('\n[E2E-N4] 轮界缺失（无 turn/start 且无同号 turn/end）→ 绝不回退全会话')
  {
    const h = makeHarness('n4')
    h.pushEvents([
      userMsgEv('无轮界事件流里的真人问题 ' + MARK.prevQ + ' ' + LONG_SUFFIX, 'user'),
      assistantMsgEv('无轮界事件流里的回复 ' + LONG_SUFFIX, 8),
    ])
    await runConsolidate(h, 8)
    ok(h.modelCalls === 0 && h.autoCallCount === 0 && h.appendCalls.length === 0,
      'N4 找不到 turn/start 与 turn/end 时返回 [] → consolidateTurn 跳过（M4 变异负路径）', 'calls=' + h.modelCalls)
  }

  console.log('\n[E2E-N5] 有同号 turn/start 但缺同号 turn/end（600ms 内用户追加消息致轮未闭合）→ 绝不退化到数组尾捎带后续消息（GPT 终审 BLOCKER 钉死）')
  {
    const h = makeHarness('n5')
    h.pushEvents([
      turnStartEv(8),
      userMsgEv('第 8 轮真人提问 ' + MARK.prevQ + ' ' + LONG_SUFFIX, 'user'),
      assistantMsgEv('第 8 轮助手回复 ' + LONG_SUFFIX, 8),
      // 无 turnEndEv(8)！此时窗口外已有后续未闭合消息（若退到 eventsRaw.length 就会错误命中）
      userMsgEv('窗口外追加消息 OUTSIDE_UNCLOSED_MARKER ' + MARK.nextQ + ' ' + LONG_SUFFIX, 'user'),
    ])
    await runConsolidate(h, 8)
    ok(h.modelCalls === 0 && h.autoCallCount === 0 && h.appendCalls.length === 0,
      'N5 缺同号 turn/end 时返回 [] 跳过沉淀，绝不退化到数组末尾', 'calls=' + h.modelCalls)
  }

console.log('\n[E2E-P1] 正路径：显式 sourceKind=user 真人长问题 + 后续注入 + 可见 assistant 长回复 → 恰好沉淀 1 次且 episode 干净')
  const { listInboxRecordsPre, inboxPathPre } = await import('../../lib/memory-inbox.js')
  const runP1Case = async (label, extraConfig, writeMode) => {
    const cleanQuestion = '请核查发布流水线回滚开关与灰度配置的一致性 REALP1INTENT'
    const h = makeHarness(label, { episodicMinSegments: 1, ...(writeMode !== undefined ? { autoConsolidateWriteMode: writeMode } : {}), ...extraConfig })
    // 前序轮次（不同 turn，验证限窗不会串入）
    h.pushEvents([turnStartEv(1), userMsgEv('历史轮问题 PREV_TURN_Q_SHOULD_NOT_APPEAR ' + LONG_SUFFIX, 'user'), assistantMsgEv('历史轮回复 ' + LONG_SUFFIX, 1), turnEndEv(1)])
    h.pushEvents([
      turnStartEv(2),
      userMsgEv(cleanQuestion + '，背景补充：' + LONG_SUFFIX, 'user'),
      userMsgEv('dsh-ops:batching-guidance — batch independent tool calls ' + MARK.inj + ' ' + LONG_SUFFIX, 'dsh-ops:batching-guidance'),
      userMsgEv('Time sampled while preparing turn 2 ' + MARK.inj + ' Current runtime context. ' + LONG_SUFFIX, 'time-context'),
      userMsgEv('QQ bridge peer payload ' + MARK.inj + ' ' + LONG_SUFFIX, 'agent-message'),
      assistantMsgEv([
        { type: 'reasoning', text: 'REASONING_ONLY_SECRET_COT_SHOULD_NOT_APPEAR ' + LONG_SUFFIX },
        { type: 'text', text: '已完成发布流水线回滚开关核查与灰度配置一致性校验，测试全部通过 ' + LONG_SUFFIX },
      ], 2),
      turnEndEv(2),
    ])
    await runConsolidate(h, 2)
    ok(h.modelCalls === 1 && h.autoCallCount === 1, 'P1 runSubagent 恰好调用 1 次且 _autoCallCount=1', 'calls=' + h.modelCalls)
    const prompt = (h.prompts[0] || {}).prompt || ''
    ok(prompt.includes(cleanQuestion), 'P1 prompt 包含真人问题原文')
    ok(!prompt.includes('dsh-ops') && !prompt.includes('batching') && !prompt.includes('batch independent') &&
       !prompt.includes(MARK.inj) && !prompt.includes('Time sampled') && !prompt.includes('REASONING_ONLY_SECRET_COT_SHOULD_NOT_APPEAR') &&
       !prompt.includes('PREV_TURN_Q_SHOULD_NOT_APPEAR'),
      'P1 prompt 不包含 dsh-ops / batching / time-context 注入词、不含 reasoning 或上一轮文本', prompt.slice(-600))

    ok(h.appendCalls.length === 1, 'P1 episodic.append 恰好捕获 1 次入参', 'got=' + h.appendCalls.length)
    const seg = h.appendCalls[0] || {}
    ok(typeof seg.userText === 'string' && seg.userText.length > 0 && seg.userText.trim().startsWith(cleanQuestion) &&
       !seg.userText.includes('dsh-ops') && !seg.userText.includes('batching') && !seg.userText.includes(MARK.inj) && !seg.userText.includes('Time sampled'),
      'P1 episodic.append 的 userText 为干净真人问题切片', JSON.stringify(seg.userText))
    ok(typeof seg.assistantText === 'string' && seg.assistantText.includes('已完成发布流水线回滚开关核查') && !seg.assistantText.includes('REASONING_ONLY'),
      'P1 episodic.append 的 assistantText 只含可见正文', JSON.stringify(seg.assistantText))

    ok(h.episodesLog.length === 1 && h.episodic.query().length === 1, 'P1 episodicMinSegments=1 当场巩固产出 1 个真实 episode', 'got=' + h.episodesLog.length)
    const ep = h.episodesLog[0] || { intent: '', entities: [] }
    const epStr = JSON.stringify({ intent: ep.intent, entities: ep.entities, unresolved: ep.unresolved })
    ok(typeof ep.intent === 'string' && ep.intent.includes('REALP1INTENT') &&
       !/dsh-ops|batching|batch independent|Time sampled|INJECTIONSIGNATURE|REASONING_ONLY/i.test(epStr) &&
       Array.isArray(ep.entities) && !ep.entities.some(t => /batching|dsh-ops|ops/i.test(String(t))),
      'P1 产出的 episode intent 与 entities 不含注入词', epStr)

    // 验证今日日志真实落盘写入（证明不是被门控 skip 的假阳性）
    const logFiles = []
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, ent.name)
        if (ent.isDirectory()) walk(fp)
        else if (ent.name.endsWith('.md')) logFiles.push(fp)
      }
    }
    // 越界防护：任何写盘路径都必须位于本次临时 home 内
    const resolved = await h.engine.resolvePaths(h.agent)
    ok(String(resolved.logPath).startsWith(h.home + path.sep) && String(resolved.projectDir).startsWith(h.home + path.sep),
      'P1 resolvePaths 完全落在临时 home 内（零真实记忆目录污染）', JSON.stringify({ logPath: resolved.logPath, home: h.home }))
    walk(h.home)
    let foundWritten = false
    for (const f of logFiles) {
      const txt = fs.readFileSync(f, 'utf8')
      if (txt.includes('沉淀来源与轮窗回归验证') && !txt.includes('dsh-ops:batching-guidance')) foundWritten = true
    }
    if (writeMode === 'legacy') {
      ok(foundWritten, 'P1 今日日志文件真实写入沉淀要点（autoConsolidateWriteMode=legacy，全链路无提前 skip）', 'logFiles=' + JSON.stringify(logFiles))
    } else if (writeMode === 'bound_event' || writeMode === undefined || writeMode === '') {
      // 2026-12-28 用户裁定治理：默认 bound_event 无焦点事件时不再回退 Inbox（防止子代理总结经主会话沉淀刷屏未认领随记），改交 proposal-queue 待人工审批
      const inboxRecords = (await listInboxRecordsPre(inboxPathPre(resolved.projectDir))).items || []
      ok(inboxRecords.length === 0, 'P1-V2 默认 bound_event 无焦点时 Inbox 零新增（2026-12-28 防洪治理，不再回退 Inbox）', JSON.stringify(inboxRecords.map(r => String(r.text || '').slice(0, 40))))
      ok(!foundWritten && !fs.existsSync(resolved.logPath), 'P1-V2 默认 bound_event 无焦点时不写今日日志 .md 文件', 'logPath=' + resolved.logPath)
      const storeFile = path.join(resolved.handoffDir, 'event-store.json')
      ok(!fs.existsSync(storeFile), 'P1-V2 默认 bound_event 无焦点时不建壳事件（event-store.json 未生成）', storeFile)
    } else {
      // 显式 inbox 档契约（不受 bound_event 防洪变更影响）：无 eventId 时写 Inbox，不双写日报 .md，也不建壳事件。
      const inboxRecords = (await listInboxRecordsPre(inboxPathPre(resolved.projectDir))).items || []
      const inInbox = inboxRecords.some((rec) => String(rec.text || '').includes('沉淀来源与轮窗回归验证') || (rec.meta && JSON.stringify(rec).includes('注入上下文不会进入长期记忆要点'))) || inboxRecords.some((rec) => String(rec.text || '').includes('注入上下文不会进入长期记忆要点'))
      ok(inInbox, 'P1-V2 默认 inbox 档要点真实写入 Inbox（全链路无提前 skip）', JSON.stringify(inboxRecords.map((r) => String(r.text).slice(0, 60))))
      ok(!foundWritten && !fs.existsSync(resolved.logPath), 'P1-V2 默认 inbox 档不双写今日日志 .md 文件', 'logPath=' + resolved.logPath)
      const storeFile = path.join(resolved.handoffDir, 'event-store.json')
      ok(!fs.existsSync(storeFile), 'P1-V2 默认 inbox 档事件库不建壳事件（event-store.json 未生成）', storeFile)
    }
  }
  // 第一组（2026-12-27 用户裁定新默认）：autoConsolidateWriteMode='bound_event'（绑定焦点事件，无焦点才回退 Inbox）
  // 该 harness 会话无 memory_event/memory_log 写调用 ⇒ bound_event 绑不到焦点，须回退写 Inbox 且不建壳事件；
  // 同时补正向反证：显式传 inbox 档也走同一回退，显式传 legacy 走原日志文件。
  {
    const probe = makeHarness('p1-default-probe')
    ok(String(probe.engine.config.autoConsolidateWriteMode || '') === 'bound_event', 'P1 确认生产默认 autoConsolidateWriteMode=bound_event')
  }
  await runP1Case('p1', {}, undefined)
  await runP1Case('p1-explicit-inbox', {}, 'inbox')
  // 第二组：显式回滚 autoConsolidateWriteMode='legacy'，原样跑通旧写今日日志全部断言
  await runP1Case('p1-legacy', {}, 'legacy')
} finally {
  process.env.DSH_HOME = PREV_DSH_HOME
  try { await flushDiagnostics() } catch (_) {}
  await rm(BASE, { recursive: true, force: true }).catch(() => {})
}

console.log('\n[issue616-intent-source-turn] 结果: pass=' + pass + ' fail=' + fail + ' module=' + targetModuleUrl)
if (fail > 0) console.error('[issue616-intent-source-turn] FAILED (' + failedNames.length + '): ' + failedNames.join(' | '))
process.exit(fail ? 1 : 0)
