#!/usr/bin/env node
/**
 * smoke-test-main-snapshot-restore.mjs
 * 跨进程重启节流收据恢复、大窗口尾部扫描、回滚隔离与短指针长度硬预算验收。
 * CR-10：全部真 import → 真调用断言；含测试内隔离变异对照。
 * 零文件写入、零网络、零 os.tmpdir()。
 */
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mod = await import(pathToFileURL(path.join(REPO, 'lib/injection/main-snapshot-delivery.js')).href)
const { retainedSection } = await import(pathToFileURL(path.join(REPO, 'lib/injection/request-scope.js')).href)

const {
  MAIN_SNAPSHOT_CHANNEL_PRE,
  extractLastDeliveryReceiptPre,
  receiptFromSourcePre,
  stepsElapsedBetweenPre,
  planMainSnapshotDeliveryPre,
  buildPointerMessagePre,
  buildShortPointerTextPre,
  shouldIgnoreLegacyPointerChannelPre,
} = mod

let pass = 0
let fail = 0
const failures = []
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; failures.push(name); console.log('FAIL ' + name) }
}
function eq(actual, expected, name) {
  try {
    assert.deepStrictEqual(actual, expected)
    ok(true, name)
  } catch {
    ok(false, name + ' | got=' + JSON.stringify(actual) + ' want=' + JSON.stringify(expected))
  }
}

const NON_EMPTY_DECISION = [{ role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }]
function stepStart(turn, step, seq) { return { type: 'step/start', seq: seq ?? turn * 10000 + step, data: { turn, step } } }
function turnStart(turn, seq) { return { type: 'turn/start', seq: seq ?? turn * 10000, data: { turn } } }
function toolResult(seq) { return { type: 'tool/result', seq, surfaceOp: 'append', data: { role: 'user', content: [{ type: 'text', text: 'out-' + seq }], source: { kind: 'tool' } } } }

// ── ① 模拟进程重启：不传内存 lastReceipt，只从 sessionEvents 恢复节流状态 ──
{
  let seqCounter = 0
  const nextSeq = () => seqCounter++
  const sessionEvents = [turnStart(1, nextSeq()), stepStart(1, 1, nextSeq())]

  // 第一次投递（冷启动，无 lastReceipt）
  const firstPlan = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 1,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-before-restart', compactionSeq: 0,
  })
  ok(firstPlan.shouldDeliver === true && firstPlan.receipt.snapshotDigest === 'digest-before-restart', 'S1-pre 重启前首次投递成功并产生 receipt')
  const text1 = buildShortPointerTextPre({ eventName: '重启测试事件', doing: '第一阶段的进展', next: '第二阶段' })
  const msg1 = buildPointerMessagePre({ text: text1, receipt: firstPlan.receipt })
  const userMsgSeq = nextSeq()
  sessionEvents.push({ type: 'user/message', seq: userMsgSeq, surfaceOp: 'append', data: msg1 })
  const receiptMsgIndex = sessionEvents.length - 1

  // —— 模拟进程重启：内存 lastReceipt 变量销毁（保持 null/undefined），后续只持有 sessionEvents ——
  // 在投递消息之后追加至 turn 1 step 19 落盘（prev 是 step 1，后面落盘了 2..19 共 18 个新边界）
  for (let s = 2; s <= 19; s++) {
    sessionEvents.push(toolResult(nextSeq()), toolResult(nextSeq()), stepStart(1, s, nextSeq()), toolResult(nextSeq()))
  }
  // 当前 pre-step 拟进入 turn 1 step 20（此时当前 step/start 尚未落盘，逻辑位置距上次恰好 19 步）
  const afterRestart19 = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 20,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-after-restart-changed', compactionSeq: 0,
    // 故意不传 lastReceipt！
  })
  ok(afterRestart19.shouldDeliver === false && afterRestart19.reason === 'cooldown-active' && afterRestart19.elapsedSteps === 19,
    'S1 ★重启后不传 lastReceipt：自动恢复上次 digest/位置，19 步内仍拦截 cooldown-active（elapsedSteps=19）')
  // 再把 step 20 落盘后（满 20 个新边界 2..20），下一拟进步为 step 21：距上次恰好 20 步
  sessionEvents.push(stepStart(1, 20, nextSeq()))
  const afterRestart20Ready = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 21,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-after-restart-changed', compactionSeq: 0,
  })
  ok(afterRestart20Ready.shouldDeliver === true && afterRestart20Ready.trigger === 'cooldown-changed' && afterRestart20Ready.elapsedSteps === 20,
    'S1a ★重启后满 20 个新逻辑步（落盘至 step 20，拟进步 21）且 digest 变化 → 放行 cooldown-changed')

  // 同 digest 即使满 20 步也跳过（step 20 已落盘，拟进步 21 的 step/start 未落盘）
  const afterRestart20Same = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 21,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-before-restart', compactionSeq: 0,
  })
  ok(afterRestart20Same.shouldDeliver === false && afterRestart20Same.reason === 'content-unchanged' && afterRestart20Same.elapsedSteps === 20,
    'S1b ★重启后满 20 步但 snapshotDigest 与持久化收据相同 → content-unchanged 跳过')

  // 对照：连 step 21 的 step/start 也已落盘时（currentStep=21），elapsedSteps 依然精确为 20
  sessionEvents.push(stepStart(1, 21, nextSeq()))
  const sessionWithoutCurrentStep21 = sessionEvents.slice(0, sessionEvents.length - 1)
  const afterRestart20OnDisk = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 21,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-after-restart-changed', compactionSeq: 0,
  })
  const afterRestart20Changed = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents: sessionWithoutCurrentStep21, currentTurn: 1, currentStep: 21,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-after-restart-changed', compactionSeq: 0,
  })
  ok(afterRestart20Changed.shouldDeliver === true && afterRestart20Changed.trigger === 'cooldown-changed' && afterRestart20Changed.elapsedSteps === 20 && afterRestart20OnDisk.elapsedSteps === 20 && afterRestart20OnDisk.shouldDeliver === true,
    'S1c ★重启后满 20 步且 digest 变化 → 放行 cooldown-changed（当前 step/start 落盘与否 elapsedSteps 均为 20）')

  // extractLastDeliveryReceiptPre 直接验证恢复出的字段与 foundAtIndex
  const extracted = extractLastDeliveryReceiptPre(sessionEvents)
  ok(extracted && extracted.foundAtIndex === receiptMsgIndex && extracted.snapshotDigest === 'digest-before-restart' && extracted.turn === 1 && extracted.step === 1 && extracted.compactionSeq === 0,
    'S1d extractLastDeliveryReceiptPre 精确定位 foundAtIndex 并恢复 turn/step/digest/compactionSeq')

  // 干扰项：后面追加了 M6 消息、其它 channel 消息、以及无收据或坏收据的主频道消息，都不能覆盖有效主收据
  const m6Msg = {
    role: 'user', content: [{ type: 'text', text: 'm6' }],
    source: {
      kind: 'auto-memory', plugin: 'auto-memory', channel: 'dsh:m6-reference-tail-pre', form: 'snapshot',
      sections: [{ name: 'dsh:m6-reference-tail-pre', text: 'm6' }],
      autoMemoryDelivery: { version: 1, turn: 9, step: 9, snapshotDigest: 'm6-wrong' },
    },
  }
  const badVersionMsg = buildPointerMessagePre({ text: 'bad', receipt: { version: 2, turn: 9, step: 9, snapshotDigest: 'bad-ver' } })
  const legacyMainNoReceipt = {
    role: 'user', content: [{ type: 'text', text: 'legacy' }],
    source: { kind: 'auto-memory', channel: MAIN_SNAPSHOT_CHANNEL_PRE, form: 'snapshot', sections: [{ name: MAIN_SNAPSHOT_CHANNEL_PRE, text: 'legacy' }] },
  }
  const noiseTail = [
    { type: 'user/message', seq: nextSeq(), surfaceOp: 'append', data: legacyMainNoReceipt },
    { type: 'user/message', seq: nextSeq(), surfaceOp: 'append', data: m6Msg },
    { type: 'user/message', seq: nextSeq(), surfaceOp: 'append', data: badVersionMsg },
    { type: 'assistant/message', seq: nextSeq(), data: { source: msg1.source } }, // 非 user/message 不取
  ]
  const afterNoise = extractLastDeliveryReceiptPre(sessionEvents.concat(noiseTail))
  ok(afterNoise && afterNoise.foundAtIndex === receiptMsgIndex && afterNoise.snapshotDigest === 'digest-before-restart',
    'S1e M6 频道、无收据旧快照、version!=1 坏收据与非 user/message 事件均不干扰收据恢复')
  ok(extractLastDeliveryReceiptPre(noiseTail) === null, 'S1f 只有噪音/坏收据时 extractLastDeliveryReceiptPre 返回 null')

  // 压缩序号在重启后从收据恢复并触发 post-compaction
  const afterRestartCompact = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents, currentTurn: 1, currentStep: 22,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'digest-before-restart', compactionSeq: 888,
  })
  ok(afterRestartCompact.shouldDeliver === true && afterRestartCompact.trigger === 'post-compaction' && afterRestartCompact.receipt.compactionSeq === 888,
    'S1g 重启后 compactionSeq 前进触发 post-compaction 并把新 compactionSeq 写入 receipt')
}

// ── ② 大窗口/截断模拟：2,000+ 事件、1,800 条无关 tool/result，仍准确恢复与计步 ──
{
  // 情况 A：前面塞 1,800 条无关 tool/result，中间是上次投递，之后再塞大量事件（总长度 > 2,000）
  const bigEvents = []
  bigEvents.push(turnStart(1, 0), stepStart(1, 1, 1))
  for (let i = 0; i < 1800; i++) bigEvents.push(toolResult(10 + i)) // 大量历史无关事件
  // 在投递之前还放了 40 个历史 step/start（早于收据位置，绝不能计入 elapsedSteps）
  for (let s = 2; s <= 41; s++) bigEvents.push(stepStart(1, s)) // 1 号步之后又走了 40 步才投递
  // 上次投递发生在逻辑位置 (turn=2, step=3)
  bigEvents.push(turnStart(2), stepStart(2, 3))
  const recReceipt = {
    version: 1, transportGeneration: 'auto-memory-pointer-v1',
    turn: 2, step: 3, stepStartSeq: bigEvents[bigEvents.length - 1].seq,
    compactionSeq: 7, snapshotDigest: 'big-window-digest', trigger: 'human-turn-changed',
  }
  const recMsg = buildPointerMessagePre({ text: '[Auto Memory] pointer', receipt: recReceipt })
  const recIdx = bigEvents.length
  bigEvents.push({ type: 'user/message', seq: 50000 + bigEvents.length, surfaceOp: 'append', data: recMsg })
  // 投递之后再塞 200 条无关 tool/result，以及 25 个新 step/start（跨 turn 2 尾部与 turn 3 前部）
  for (let i = 0; i < 200; i++) bigEvents.push(toolResult(90000 + i))
  for (let s = 4; s <= 14; s++) bigEvents.push(stepStart(2, s)) // 11 个 step（4..14）
  bigEvents.push(turnStart(3))
  for (let s = 1; s <= 14; s++) bigEvents.push(stepStart(3, s)) // 14 个 step（1..14）→ 合计 25 个新 step
  for (let i = 0; i < 100; i++) bigEvents.push(toolResult(120000 + i))
  ok(bigEvents.length >= 2000, 'W0-pre 构造大窗口 sessionEvents 长度 >= 2000（实测 ' + bigEvents.length + '）')

  const extBig = extractLastDeliveryReceiptPre(bigEvents)
  ok(extBig && extBig.foundAtIndex === recIdx && extBig.snapshotDigest === 'big-window-digest' && extBig.turn === 2 && extBig.step === 3,
    'W1 ★从后往前扫穿 2,000+ 事件（含 1,800+ 无关 tool/result 和 M6/其它噪音之外的大量历史）准确找到收据')
  // 收据 (2,3) 之后已落盘 25 个新边界：(2,4..14)=11 个 + (3,1..14)=14 个；拟进步为 (3,15)（尚未落盘），故当前逻辑位置 elapsed = 26
  eq(stepsElapsedBetweenPre(extBig, { turn: 3, step: 15 }, bigEvents), 26, 'W2 收据前的 40 个旧 step/start 不计入，收据后 25 个落盘边界 + 当前拟进步 = 26')

  // 在 turn 3 step 15（当前 step 未落盘）调用 plan：elapsed=26 >= 20 且 digest 变化 → 放行
  const bigPlan25 = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents: bigEvents, currentTurn: 3, currentStep: 15,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'big-window-digest-v2', compactionSeq: 7,
    // 不传 lastReceipt，完全靠大数组恢复
  })
  ok(bigPlan25.shouldDeliver === true && bigPlan25.trigger === 'cooldown-changed' && bigPlan25.elapsedSteps === 26,
    'W3 ★大窗口下不传 lastReceipt 仍精确算出 26 步（不被旧 step 干扰）并放行 cooldown-changed')

  // 情况 B：收据本身就在最近 2,000 条之外（数组 index 很小，后面跟 2,050 条新事件），证明内部不设 2,000/768 截断上限
  const deepEvents = []
  deepEvents.push({ type: 'user/message', seq: 1, surfaceOp: 'append', data: recMsg }) // index=0（最远）
  for (let i = 0; i < 2050; i++) deepEvents.push(toolResult(i + 10))
  for (let s = 1; s <= 18; s++) deepEvents.push(stepStart(2, 3 + s)) // 18 个新 step 落盘（turn 2 step 4..21），拟进步 22 → 共 19 步
  const extDeep = extractLastDeliveryReceiptPre(deepEvents)
  ok(extDeep && extDeep.foundAtIndex === 0, 'W4 ★收据距离数组尾部超过 2,050 条事件（超出常见 2,000 窗口）依然能被扫到（不设内部截断）')
  const deepPlan = planMainSnapshotDeliveryPre({
    transport: 'pre-step', sessionEvents: deepEvents, currentTurn: 2, currentStep: 23,
    decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'big-window-digest-v2', compactionSeq: 7,
  })
  ok(deepPlan.shouldDeliver === false && deepPlan.reason === 'cooldown-active' && deepPlan.elapsedSteps === 19,
    'W5 ★超深窗口下 19 步冷却计算不受前置 2,050 条 tool/result 干扰')
}

// ── ③ shouldIgnoreLegacyPointerChannelPre 回滚隔离与真实 retainedSection 联动 ──
{
  const ptrSrc = { kind: 'auto-memory', plugin: 'auto-memory', channel: MAIN_SNAPSHOT_CHANNEL_PRE, form: 'snapshot' }
  const m6Src = { kind: 'auto-memory', plugin: 'auto-memory', channel: 'dsh:m6-reference-tail-pre', form: 'snapshot' }
  const noticeSrc = { kind: 'auto-memory', plugin: 'auto-memory', channel: 'dsh:auto-memory-notice-pre', form: 'notice' }
  const rtSrc = { kind: 'runtime-context', plugin: 'runtime-context', form: 'snapshot' }

  eq(shouldIgnoreLegacyPointerChannelPre(ptrSrc, 'runtime-context'), true, 'I1 activeTransport=runtime-context 时忽略主频道 kind=auto-memory 旧指针')
  eq(shouldIgnoreLegacyPointerChannelPre(m6Src, 'runtime-context'), false, 'I2 不忽略 M6 尾注频道 dsh:m6-reference-tail-pre')
  eq(shouldIgnoreLegacyPointerChannelPre(noticeSrc, 'runtime-context'), false, 'I3 不忽略 notice 频道')
  eq(shouldIgnoreLegacyPointerChannelPre(rtSrc, 'runtime-context'), false, 'I4 不忽略 runtime-context 本身')
  eq(shouldIgnoreLegacyPointerChannelPre(ptrSrc, 'pre-step'), false, 'I5 activeTransport=pre-step 时不忽略主指针')
  eq(shouldIgnoreLegacyPointerChannelPre(null, 'runtime-context'), false, 'I6 null source 安全返回 false')

  // 复现真实 retainedSection 的「auto-memory 永久压过 runtime-context」陷阱，并验证过滤后的回滚效果
  const sharedRtMsg = {
    role: 'user', content: [{ type: 'text', text: 'rt' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: MAIN_SNAPSHOT_CHANNEL_PRE, text: 'FRESH_RUNTIME_CONTEXT_MEMORY' }, { name: 'timeline:state', text: 't' }] },
  }
  const oldPtrMsg = buildPointerMessagePre({ text: 'STALE_POINTER_MEMORY', receipt: { version: 1, turn: 1, step: 1, compactionSeq: 0, snapshotDigest: 'x', transportGeneration: 'g', trigger: 'first-step' } })
  const m6HistMsg = {
    role: 'user', content: [{ type: 'text', text: 'm6' }],
    source: { kind: 'auto-memory', channel: 'dsh:m6-reference-tail-pre', form: 'snapshot', sections: [{ name: 'dsh:m6-reference-tail-pre', text: 'M6_TAIL_KEEP_ME' }] },
  }
  // 时间顺序：旧独立指针较早（seq 1）→ 切回 runtime-context 后最新共享帧（seq 2）→ M6 尾注（seq 3）
  // 真实陷阱是：即使 shared runtime-context 在 seq 2 更新，只要日志中曾经有任何 auto-memory 主频道消息，内层扫描（:80-87）就会优先返回旧 auto-memory！
  const evs = [
    { type: 'user/message', seq: 1, surfaceOp: 'append', data: oldPtrMsg },
    { type: 'user/message', seq: 2, surfaceOp: 'append', data: sharedRtMsg },
    { type: 'user/message', seq: 3, surfaceOp: 'append', data: m6HistMsg },
  ]
  eq(retainedSection(evs, MAIN_SNAPSHOT_CHANNEL_PRE), 'STALE_POINTER_MEMORY', 'I7 ★实证风险：不过滤时真实 retainedSection 被历史 auto-memory 劫持，忽略更新的 runtime-context 主快照')

  const filteredForRuntimeContext = (events, activeTransport) => events.filter(e => !shouldIgnoreLegacyPointerChannelPre(e?.data?.source, activeTransport))
  eq(retainedSection(filteredForRuntimeContext(evs, 'runtime-context'), MAIN_SNAPSHOT_CHANNEL_PRE), 'FRESH_RUNTIME_CONTEXT_MEMORY', 'I8 ★用 shouldIgnoreLegacyPointerChannelPre 过滤后，runtime-context 最新主快照恢复生效')
  eq(retainedSection(filteredForRuntimeContext(evs, 'pre-step'), MAIN_SNAPSHOT_CHANNEL_PRE), 'STALE_POINTER_MEMORY', 'I9 pre-step 模式下 retainedSection 正常读取最新独立主指针')
  eq(retainedSection(filteredForRuntimeContext(evs, 'runtime-context'), 'dsh:m6-reference-tail-pre'), 'M6_TAIL_KEEP_ME', 'I10 回滚隔离完全不影响 M6 尾注的 retainedSection 行为')
}

// ── ④ buildShortPointerTextPre 长度硬上限与规则保护 ──
{
  const ruleCore = '【关键规则】严禁未经用户明确批准修改任何已存在文件！'
  const ruleNotice120 = ruleCore + '（补充说明：本规则为最高优先级用户红线，覆盖所有灰度投递、冷却节流、压缩恢复、跨会话重启与回滚隔离等全部场景，任何自动策略或模型自主判断在任何情况下都不允许绕过、缩减或忽略。）'
  ok(ruleNotice120.length >= 110 && ruleNotice120.length <= 130, 'B0-pre 构造约 120 字 ruleNotice（实测 ' + ruleNotice120.length + ' 字）')
  const longDoing = '正在推进超长工具链施工与多轮验证，遇到大量中间日志与细节输出。'.repeat(180) // > 5,000 字
  const longNext = '接下来还要继续做极其繁琐且冗长的回归测试与数据核对工作，暂时不能停。'.repeat(180) // > 5,000 字
  ok(longDoing.length >= 5000 && longNext.length >= 5000, 'B0b-pre doing/next 各超过 5,000 字')

  const out600 = buildShortPointerTextPre({
    eventName: '超长状态测试焦点事件', eventId: 'evt_abcdef12',
    doing: longDoing, next: longNext,
    ruleNotice: ruleNotice120, inboxUnassigned: 7, maxChars: 600,
  })
  ok(out600.length <= 600, 'B1 ★5,000+ 字 doing/next + 120 字规则在 maxChars=600 下返回长度 <=600（实测 ' + out600.length + '）')
  ok(out600.includes(ruleCore), 'B2 ★返回文本完整包含 ruleNotice 核心规则句（不被截断否定词）')
  ok(out600.includes(ruleNotice120), 'B3 120 字 ruleNotice 整体完整保留')
  ok(out600.includes('完整记忆详情与原话请用 memory_read(kind="overview") 或 memory_recall 按需读取；本指针取代本频道更早的状态快照。'), 'B4 ★固定拉取指引与取代声明尾行完整保留')
  ok(out600.startsWith('[Auto Memory · 当前状态指针 · generation:'), 'B5 以明确的 Auto Memory 状态指针头开头（含 generation）')
  ok(out600.includes('进行中：') && out600.includes('…'), 'B6 doing 被压缩为带省略号的摘要而非静默丢弃结构')

  // 超预算 ruleNotice：多条完整规则 + 超长后续条款 → 只保留完整句子，绝不半句截断，附完整读取指引
  const ruleSentences = [
    '【红线一】绝不破坏前缀缓存导致额外付费！',
    '【红线二】严禁向空批次 decision.messages 塞入记忆消息！',
    '【红线三】未经用户批准不得合并或推送分支。',
  ]
  const hugeRuleNotice = ruleSentences.join('') + '补充细则条款。' + '这是一段非常冗长的规则背景说明文字，用来测试当规则本身超出预算时模块如何处理。'.repeat(60)
  const outHugeRule = buildShortPointerTextPre({
    eventName: '规则超限测试', doing: longDoing.slice(0, 400), next: longNext.slice(0, 400),
    ruleNotice: hugeRuleNotice, maxChars: 600,
  })
  ok(outHugeRule.length <= 600, 'B7 规则自身超 2,000 字时输出仍 <=600 字（实测 ' + outHugeRule.length + '）')
  ok(outHugeRule.includes(ruleSentences[0]) && outHugeRule.includes(ruleSentences[1]) && outHugeRule.includes(ruleSentences[2]), 'B8 ★超预算规则优先完整保留关键红线整句')
  ok(outHugeRule.includes('memory_rules(op="list")'), 'B9 ★超预算规则附带 memory_rules(op="list") 完整原文拉取指引')
  // 验证绝无句中截断：规则块（首行指针头之后、焦点行/固定尾行之前）的每一行都必须是完整句（在已知完整句集合内或带省略号的规则提示行），且必须带「未完整内联 + memory_rules(op=list)」提示行
  const knownFullSentences = new Set([
    ...ruleSentences,
    ...Array.from({ length: 60 }, () => '这是一段非常冗长的规则背景说明文字，用来测试当规则本身超出预算时模块如何处理。'),
    '补充细则条款。',
  ])
  const ruleRegion = outHugeRule.split('\n').slice(1, -1).filter(l => !l.startsWith('焦点') && !l.startsWith('进行中') && !l.startsWith('下一步') && !l.startsWith('提示：') && !l.startsWith('Inbox'))
  const everyLineComplete = ruleRegion.every(line => {
    if (line.startsWith('[规则未完整内联：') && line.endsWith(']')) return true
    return knownFullSentences.has(line)
  })
  ok(everyLineComplete && outHugeRule.includes('memory_rules(op="list")') && ruleRegion.length > 3,
    'B10 ★规则区每一行均为完整句子（绝无半句/残句截断）且附完整拉取提示行（共 ' + ruleRegion.length + ' 行）')
  ok(outHugeRule.includes('本指针取代本频道更早的状态快照。'), 'B11 规则超限时固定尾行依然完整')

  // 极端极小预算（如 200）也守规则核心句与尾行，且不超上限
  const out200 = buildShortPointerTextPre({ doing: longDoing, next: longNext, ruleNotice: ruleCore, maxChars: 200 })
  ok(out200.length <= 200 && out200.includes(ruleCore) && out200.includes('本指针取代本频道更早的状态快照。'), 'B12 极限小预算 maxChars=200 下仍保留完整规则核心句与固定尾行')

  // 默认 1200 上限与正常几百字输出、Inbox 提示、输入不变性（纯函数）
  const frozenInput = Object.freeze({ eventName: '测试事件', eventId: 'evt_00000001', doing: '已完成核心模块实现与测试编写', next: '等待 Lead 统一接线', ruleNotice: '', inboxUnassigned: 3 })
  const outDefault = buildShortPointerTextPre(frozenInput)
  const outDefault2 = buildShortPointerTextPre(frozenInput)
  ok(outDefault === outDefault2 && outDefault.length <= 1200 && outDefault.length < 700, 'B13 正常短指针简洁（<700 字，远低于 1,200 上限）且重复调用逐字节一致（纯函数）')
  ok(outDefault.includes('Inbox') && outDefault.includes('3'), 'B14 inboxUnassigned>0 时输出简短 Inbox 提示')
  const outNoInbox = buildShortPointerTextPre({ doing: 'x', inboxUnassigned: 0 })
  ok(!outNoInbox.includes('Inbox 待认领'), 'B15 inboxUnassigned=0 时不输出 Inbox 待认领行')

  // 收据提取与步数边界负路径
  eq(extractLastDeliveryReceiptPre(null), null, 'B16 extractLastDeliveryReceiptPre(null) 安全返回 null')
  eq(stepsElapsedBetweenPre(null, { turn: 1, step: 1 }, []), 0, 'B17 prev 为 null 时 elapsed=0')
}


// ── ⑤ 测试内隔离变异对照：证明重启恢复断言有区分力 ──
{
  // 模拟「只看内存 lastReceipt 参数、不从 sessionEvents 恢复」的变异实现：
  // 当 lastReceipt 未传时错误地认为没有历史投递 → 把本应在冷却期内的 step 判成 first-step 误投！
  const mutatedMemoryOnlyPlan = (args) => {
    if (args.transport === 'pre-step' && args.lastReceipt == null && args.decisionMessages?.length > 0 && !args.signalAborted) {
      return { shouldDeliver: true, trigger: 'first-step' }
    }
    return planMainSnapshotDeliveryPre(args)
  }
  // 构造只有 3 个间隔步（<20）的持久化历史
  const hist = [
    stepStart(1, 1),
    { type: 'user/message', seq: 5, surfaceOp: 'append', data: buildPointerMessagePre({ text: 'p', receipt: { version: 1, turn: 1, step: 1, stepStartSeq: null, compactionSeq: 0, snapshotDigest: 'd0', transportGeneration: 'g', trigger: 'first-step' } }) },
    stepStart(1, 2), stepStart(1, 3),
  ]
  const mutantRes = mutatedMemoryOnlyPlan({ transport: 'pre-step', sessionEvents: hist, currentTurn: 1, currentStep: 4, decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'd1' })
  const realRes = planMainSnapshotDeliveryPre({ transport: 'pre-step', sessionEvents: hist, currentTurn: 1, currentStep: 4, decisionMessages: NON_EMPTY_DECISION, snapshotDigest: 'd1' })
  ok(mutantRes.shouldDeliver === true && realRes.shouldDeliver === false && realRes.reason === 'cooldown-active' && realRes.elapsedSteps === 3,
    'V2 ★[变异对照] 去掉 sessionEvents 收据恢复后间隔 3 步被误判为首步重投（mutant=true, real=false），证明重启恢复测试必能抓出该缺陷')
}

console.log('\n── smoke-test-main-snapshot-restore：' + pass + ' PASS / ' + fail + ' FAIL ──')
if (fail > 0) {
  console.error('Failures:\n' + failures.join('\n'))
  process.exit(1)
}