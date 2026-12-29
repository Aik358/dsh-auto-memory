#!/usr/bin/env node
/**
 * smoke-test-main-snapshot-delivery.mjs
 * 主记忆短指针独立投递纯核心：配置、门禁（防 agent loop 续命）、7 条准入触发与消息 source 契约。
 * CR-10：全部真 import → 真调用断言；内置隔离变异对照验证判据区分力。
 * 零文件写入、零网络、零 os.tmpdir()。
 */
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mod = await import(pathToFileURL(path.join(REPO, 'lib/injection/main-snapshot-delivery.js')).href)
const { retainedSection } = await import(pathToFileURL(path.join(REPO, 'lib/injection/request-scope.js')).href)
const { readDeliveryHistoryPage } = await import(pathToFileURL(path.join(REPO, 'lib/injection/delivery-history.js')).href)

const {
  MAIN_SNAPSHOT_CHANNEL_PRE,
  MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE,
  MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE,
  DEFAULT_MAIN_SNAPSHOT_MIN_STEPS_PRE,
  POINTER_DEFAULT_MAX_CHARS_PRE,
  normalizeMainSnapshotOptionsPre,
  buildShortPointerTextPre,
  receiptFromSourcePre,
  extractLastDeliveryReceiptPre,
  compareTurnStepPre,
  logicalStepIndexOfPre,
  stepsElapsedBetweenPre,
  planMainSnapshotDeliveryPre,
  buildPointerMessagePre,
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
  } catch (e) {
    ok(false, name + ' | got=' + JSON.stringify(actual) + ' want=' + JSON.stringify(expected))
  }
}

const NON_EMPTY_DECISION = [{ role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }]

function stepStart(turn, step, seq) {
  return { type: 'step/start', seq: seq ?? turn * 1000 + step, data: { turn, step } }
}
function turnStart(turn, seq) {
  return { type: 'turn/start', seq: seq ?? turn * 1000, data: { turn } }
}

/** 构造从 prev 之后到 beforeCurrentStep 的连续 step/start 事件（不含 prev 自身）。 */
function stepsAfter(prevTurn, prevStep, count) {
  const out = []
  for (let i = 1; i <= count; i++) out.push(stepStart(prevTurn, prevStep + i))
  return out
}

function basePlan(overrides = {}) {
  return planMainSnapshotDeliveryPre({
    transport: 'pre-step',
    options: normalizeMainSnapshotOptionsPre({ mainSnapshotTransport: 'pre-step' }),
    sessionEvents: [],
    currentTurn: 1,
    currentStep: 2,
    decisionMessages: NON_EMPTY_DECISION,
    snapshotDigest: 'digest-A',
    ...overrides,
  })
}

// ── 0. 常量与配置归一化 ──
eq(MAIN_SNAPSHOT_CHANNEL_PRE, 'dsh:auto-memory-pre', 'C0 主频道常量与规格一致')
eq(MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE, 'runtime-context', 'C0b 默认 transport 常量')
eq(MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE, 'pre-step', 'C0c pre-step 常量')
eq(DEFAULT_MAIN_SNAPSHOT_MIN_STEPS_PRE, 20, 'C0d 默认冷却 20 步')
eq(POINTER_DEFAULT_MAX_CHARS_PRE, 1200, 'C0e 默认指针上限 1200 字')
const defOpt = normalizeMainSnapshotOptionsPre(undefined)
eq(defOpt, {
  mainSnapshotTransport: 'runtime-context',
  mainSnapshotStrictThrottle: false,
  mainSnapshotMinSteps: 20,
  mainSnapshotMaxPointerChars: 1200,
  mainSnapshotPinSessionTransport: true,
}, 'C1 默认配置完全冻结且与定稿 §3 一致')
ok(Object.isFrozen(defOpt), 'C2 配置对象 Object.isFrozen')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotTransport: 'bogus' }).mainSnapshotTransport, 'runtime-context', 'C3 非法 transport 回退 runtime-context')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotTransport: 'pre-step' }).mainSnapshotTransport, 'pre-step', 'C4 显式 pre-step 被接受')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotMinSteps: 1 }).mainSnapshotMinSteps, 5, 'C5 minSteps 下夹紧 5')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotMinSteps: 9999 }).mainSnapshotMinSteps, 200, 'C6 minSteps 上夹紧 200')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotMaxPointerChars: 10 }).mainSnapshotMaxPointerChars, 400, 'C7 maxPointerChars 下夹紧 400')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotMaxPointerChars: 99999 }).mainSnapshotMaxPointerChars, 3000, 'C8 maxPointerChars 上夹紧 3000')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotStrictThrottle: 1 }).mainSnapshotStrictThrottle, false, 'C9 strictThrottle 仅认布尔 true（默认 false）')
eq(normalizeMainSnapshotOptionsPre({ mainSnapshotStrictThrottle: true }).mainSnapshotStrictThrottle, true, 'C10 strictThrottle=true 开启严格节流')

// ── ① 默认 transport=runtime-context 所有场景不投 ──
const defaultScenarios = [
  { name: '首次 step', extra: { isFirstValidStep: true } },
  { name: '压缩后', extra: { isCompactedNow: true, compactionSeq: 10 } },
  { name: '关键规则变更', extra: { hasImportantRuleChange: true } },
  { name: '新真人 turn 内容变', extra: { userTurnFresh: true, snapshotDigest: 'new' } },
  { name: '长链冷却满 20 步且内容变', extra: { sessionEvents: stepsAfter(1, 1, 25), lastReceipt: { turn: 1, step: 1, compactionSeq: 0, snapshotDigest: 'old' } } },
]
for (const s of defaultScenarios) {
  const rDefaultParam = planMainSnapshotDeliveryPre({
    decisionMessages: NON_EMPTY_DECISION, currentTurn: 1, currentStep: 5, snapshotDigest: 'new', ...s.extra,
  })
  ok(rDefaultParam.shouldDeliver === false && rDefaultParam.action === 'keep-runtime-context' && rDefaultParam.receipt === null && rDefaultParam.reason === 'transport-runtime-context-default', 'T1 缺省 transport 下「' + s.name + '」保持 keep-runtime-context')
  const rExplicit = planMainSnapshotDeliveryPre({
    transport: MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE, decisionMessages: NON_EMPTY_DECISION, currentTurn: 1, currentStep: 5, snapshotDigest: 'new', ...s.extra,
  })
  ok(rExplicit.shouldDeliver === false && rExplicit.action === 'keep-runtime-context', 'T1b 显式 runtime-context 下「' + s.name + '」不投')
}

// ── ② 会话固定在 runtime-context 时拒绝热切换到 pre-step ──
{
  const pinned = basePlan({ sessionPinnedTransport: 'runtime-context', hasImportantRuleChange: true, isCompactedNow: true })
  ok(pinned.shouldDeliver === false && pinned.action === 'keep-runtime-context' && pinned.reason === 'session-pinned-to-runtime-context', 'T2 会话 pinned 到 runtime-context 时即使规则变更+压缩也拒绝切 pre-step')
  const pinnedUnpinOpt = basePlan({ sessionPinnedTransport: 'runtime-context', options: { mainSnapshotPinSessionTransport: false } })
  ok(pinnedUnpinOpt.shouldDeliver === true && pinnedUnpinOpt.trigger === 'first-step', 'T2b 显式关闭 pin（mainSnapshotPinSessionTransport=false）允许切换')
  const pinnedToPointer = basePlan({ sessionPinnedTransport: 'pre-step' })
  ok(pinnedToPointer.shouldDeliver === true, 'T2c 会话已固定为 pre-step 时正常投递')
  const pinDefaultTrue = basePlan({ sessionPinnedTransport: 'runtime-context', options: {} })
  ok(pinDefaultTrue.shouldDeliver === false && pinDefaultTrue.reason === 'session-pinned-to-runtime-context', 'T2d options 未指定 pin 键时默认 true 防混杂承载')
}

// ── ③ 防 agent loop 续命：空批次 / abort 绝不投（最高优先级） ──
{
  const emptyCases = [
    { name: '空批次 + 首次 step + 规则变更 + 压缩', d: { decisionMessages: [], isFirstValidStep: true, hasImportantRuleChange: true, isCompactedNow: true, compactionSeq: 99 } },
    { name: '空批次 + 规则变更 + 新真人 turn 内容变', d: { decisionMessages: [], hasImportantRuleChange: true, userTurnFresh: true, snapshotDigest: 'brand-new' } },
    { name: 'decisionMessages=null + 规则变更', d: { decisionMessages: null, hasImportantRuleChange: true } },
    { name: 'decisionMessages 非数组 + 压缩', d: { decisionMessages: 'not-array', isCompactedNow: true } },
  ]
  for (const c of emptyCases) {
    const r = basePlan(c.d)
    ok(r.shouldDeliver === false && r.action === 'skip' && r.receipt === null && r.reason === 'empty-decision-messages-no-loop-extension', 'T3 ★防循环续命：' + c.name + ' 绝不投递')
  }
  const aborted = basePlan({ signalAborted: true, hasImportantRuleChange: true, isFirstValidStep: true, isCompactedNow: true, compactionSeq: 5 })
  ok(aborted.shouldDeliver === false && aborted.receipt === null && aborted.reason === 'aborted-signal', 'T3b ★signalAborted=true 即使规则变更+首步+压缩也绝不投递')
  const abortBeatsEmpty = basePlan({ signalAborted: true, decisionMessages: [] })
  ok(abortBeatsEmpty.shouldDeliver === false && abortBeatsEmpty.reason === 'aborted-signal', 'T3c signalAborted 与空批次同时成立时不投递')
  // 注意：Lead 接线层须传 decision.kind===enter 的 decisionMessages；若 kind===reject 上游已清空 messages，也会被本门禁拦截。
}

// ── ④ 准入触发规则与拦截（7 条全覆盖） ──
{
  // 规则 1：首个有效非空 step
  const first = basePlan({ isFirstValidStep: true })
  ok(first.shouldDeliver === true && first.action === 'deliver-pointer' && first.trigger === 'first-step' && first.receipt && first.receipt.version === 1, 'R1 首步无收据投递 first-step')
  const noReceiptImplicit = basePlan({})
  ok(noReceiptImplicit.shouldDeliver === true && noReceiptImplicit.trigger === 'first-step', 'R1b sessionEvents 无持久收据时也判首步')

  // 规则 2：压缩后的首个有效非空 step
  const prevCompact = { turn: 1, step: 2, stepStartSeq: 12, compactionSeq: 0, snapshotDigest: 'digest-A', transportGeneration: 'g', trigger: 'first-step' }
  const postCompSeq = basePlan({
    sessionEvents: [stepStart(1, 2), ...stepsAfter(1, 2, 1)],
    currentTurn: 1, currentStep: 3, compactionSeq: 50, lastReceipt: prevCompact, snapshotDigest: 'digest-A',
  })
  ok(postCompSeq.shouldDeliver === true && postCompSeq.trigger === 'post-compaction', 'R2 compactionSeq 前进（0→50）即使内容 digest 未变也立即投递 post-compaction')
  const postCompFlag = basePlan({
    currentTurn: 1, currentStep: 3, isCompactedNow: true, compactionSeq: 0, lastReceipt: prevCompact, snapshotDigest: 'digest-A',
  })
  ok(postCompFlag.shouldDeliver === true && postCompFlag.trigger === 'post-compaction', 'R2b isCompactedNow=true 立即投递 post-compaction')
  const noNewCompact = basePlan({
    currentTurn: 1, currentStep: 3, compactionSeq: 50, lastReceipt: { ...prevCompact, compactionSeq: 50 }, snapshotDigest: 'digest-B',
  })
  ok(noNewCompact.shouldDeliver === false && noNewCompact.reason === 'cooldown-active', 'R2c compactionSeq 未前进时不误判为 post-compaction')

  // 规则 5（优先级测试在 ③ 后）：关键用户规则变更越过 20 步冷却
  const ruleChange = basePlan({
    sessionEvents: [stepStart(1, 1), stepStart(1, 2)],
    currentTurn: 1, currentStep: 2,
    lastReceipt: { ...prevCompact, turn: 1, step: 1, snapshotDigest: 'old-digest' },
    snapshotDigest: 'new-rule-digest', hasImportantRuleChange: true,
  })
  ok(ruleChange.shouldDeliver === true && ruleChange.trigger === 'rule-change' && ruleChange.elapsedSteps === 1 && ruleChange.receipt.trigger === 'rule-change', 'R5 关键规则变更距上次仅 1 步（<20）仍立即投递 rule-change')
  const ruleUnchangedDigest = basePlan({
    sessionEvents: [stepStart(1, 1), stepStart(1, 2)], currentTurn: 1, currentStep: 2,
    lastReceipt: { ...prevCompact, turn: 1, step: 1, snapshotDigest: 'same' }, snapshotDigest: 'same',
    hasImportantRuleChange: true,
  })
  ok(ruleUnchangedDigest.shouldDeliver === true && ruleUnchangedDigest.trigger === 'rule-change', 'R5b 规则变更本身即触发（不依赖 snapshotDigest 变化）')

  // 规则 3 & 7：新真人 turn 首步 digest 未变跳过、变了才投；full/slim 乒乓消除
  const prevHuman = { turn: 1, step: 3, compactionSeq: 0, snapshotDigest: 'stable-core-digest' }
  const humanSame = basePlan({
    sessionEvents: [stepStart(1, 3), turnStart(2), stepStart(2, 1)],
    currentTurn: 2, currentStep: 1, userTurnFresh: true,
    lastReceipt: prevHuman, snapshotDigest: 'stable-core-digest',
  })
  ok(humanSame.shouldDeliver === false && humanSame.action === 'skip' && humanSame.receipt === null && humanSame.reason === 'human-turn-unchanged-digest', 'R3 新真人 turn 首步但有效 digest 未变 → human-turn-unchanged-digest 跳过')
  const humanChanged = basePlan({
    sessionEvents: [stepStart(1, 3), turnStart(2), stepStart(2, 1)],
    currentTurn: 2, currentStep: 1, userTurnFresh: true,
    lastReceipt: prevHuman, snapshotDigest: 'stable-core-digest-v2',
  })
  ok(humanChanged.shouldDeliver === true && humanChanged.trigger === 'human-turn-changed', 'R3b 新真人 turn 首步且 digest 变化 → human-turn-changed 投递')

  // full → slim 档位变化但有效内容 digest 相同，跑满 50 步也不重投（消除 5,589B/12,252B 乒乓）
  const fullToSlim = basePlan({
    sessionEvents: [stepStart(1, 1), ...stepsAfter(1, 1, 49)],
    currentTurn: 1, currentStep: 50,
    options: { mainSnapshotMinSteps: 20, mainSnapshotStrictThrottle: true },
    lastReceipt: { turn: 1, step: 1, compactionSeq: 0, snapshotDigest: 'stable-core-digest' }, snapshotDigest: 'stable-core-digest',
  })
  ok(fullToSlim.shouldDeliver === false && fullToSlim.reason === 'content-unchanged' && fullToSlim.elapsedSteps === 49, 'R7 full→slim 档位乒乓但 digest 相同，隔 49 步仍 content-unchanged 拦截')

  // 规则 4 & 6：非真人长链 19 步拦、满 20 步且 digest 变才投（真实 step/start 事件精确计数）
  const prevAtOne = { turn: 1, step: 1, stepStartSeq: 100, compactionSeq: 0, snapshotDigest: 'chain-d1' }
  // 场景 A：当前进入 step 20（距上次 step 1 已隔 19 个新步边界 2..20），无论 step 20 的 step/start 是否落盘都必须算 19
  const ev19Pending = [stepStart(1, 1), ...stepsAfter(1, 1, 18)] // 已落盘到 step 19（prev 之后 18 个），当前步 20 未落盘
  const s19 = basePlan({
    sessionEvents: ev19Pending, currentTurn: 1, currentStep: 20,
    lastReceipt: prevAtOne, snapshotDigest: 'chain-d2',
  })
  ok(s19.shouldDeliver === false && s19.reason === 'cooldown-active' && s19.elapsedSteps === 19, 'R4a ★进入第 20 步（距上次 19 个新边界，当前步未落盘）冷却拦截 cooldown-active，elapsedSteps=19')
  const ev19OnDisk = [stepStart(1, 1), ...stepsAfter(1, 1, 19)] // step 20 已落盘
  const s19b = basePlan({
    sessionEvents: ev19OnDisk, currentTurn: 1, currentStep: 20,
    lastReceipt: prevAtOne, snapshotDigest: 'chain-d2',
  })
  ok(s19b.shouldDeliver === false && s19b.reason === 'cooldown-active' && s19b.elapsedSteps === 19, 'R4a2 ★当前步 step 20 已落盘时 elapsedSteps 仍精确为 19（不重复计数）')

  // 场景 B：恰好在 sessionEvents 中构造 prev 之后的 20 个 step/start（steps 2..21），当前步=21
  const exact20Starts = stepsAfter(1, 1, 20) // 20 个 step/start：turn 1, step 2..21
  eq(exact20Starts.length, 20, 'R4-pre 精确构造 20 个新 step/start 事件（step 2..21）')
  const s20a = basePlan({
    sessionEvents: exact20Starts, currentTurn: 1, currentStep: 21,
    lastReceipt: prevAtOne, snapshotDigest: 'chain-d2',
  })
  ok(s20a.shouldDeliver === true && s20a.trigger === 'cooldown-changed' && s20a.elapsedSteps === 20, 'R4b ★精确 20 个新 step/start 且 digest 变化 → 放行 cooldown-changed，elapsedSteps=20')
  // 当前 step(21) 的 step/start 也已落盘在 sessionEvents 中，结果必须一致（不差一）
  const s20WithCurrentOnDisk = basePlan({
    sessionEvents: [stepStart(1, 1), ...exact20Starts], currentTurn: 1, currentStep: 21,
    lastReceipt: prevAtOne, snapshotDigest: 'chain-d2',
  })
  ok(s20WithCurrentOnDisk.shouldDeliver === true && s20WithCurrentOnDisk.elapsedSteps === 20, 'R4c ★当前 step/start 已落盘时 elapsedSteps 仍为 20（不重复计数当前步）')
  // 20 步冷却满但 digest 未变 → content-unchanged
  const s20SameDigest = basePlan({
    sessionEvents: exact20Starts, currentTurn: 1, currentStep: 21,
    lastReceipt: prevAtOne, snapshotDigest: 'chain-d1',
  })
  ok(s20SameDigest.shouldDeliver === false && s20SameDigest.reason === 'content-unchanged' && s20SameDigest.elapsedSteps === 20, 'R4d 满 20 步但 digest 未变 → content-unchanged 不投')

  // 跨 turn + step 跳号精确计数（不依赖 step 不跳号、不按 turn*100000 近似）
  const crossTurnEvents = [
    turnStart(1), stepStart(1, 10),
    turnStart(2), stepStart(2, 1), stepStart(2, 5), stepStart(2, 9),
    turnStart(3), stepStart(3, 2),
  ]
  // (turn1,step10) 之后到 (turn3,step2)（含当前步）的真实 step/start 边界为 (2,1),(2,5),(2,9),(3,2) 共 4 个
  const crossElapsed = stepsElapsedBetweenPre({ turn: 1, step: 10 }, { turn: 3, step: 2 }, crossTurnEvents)
  eq(crossElapsed, 4, 'R4e ★跨 turn + step 跳号（1,5,9,2）只按真实 4 个新 step 边界计数（非算术差）')
  const crossPlan = basePlan({
    sessionEvents: crossTurnEvents, currentTurn: 3, currentStep: 2,
    lastReceipt: { turn: 1, step: 10, compactionSeq: 0, snapshotDigest: 'chain-d1' }, snapshotDigest: 'chain-d2',
  })
  ok(crossPlan.shouldDeliver === false && crossPlan.elapsedSteps === 4 && crossPlan.reason === 'cooldown-active', 'R4f 跨 turn 跳号但实际只走了 4 步仍按冷却拦截')
  // turn/start 边界本身不算一个模型 step（只有 step/start 才算）
  const turnOnlyEvents = [stepStart(1, 1), turnStart(2), stepStart(2, 1)]
  eq(stepsElapsedBetweenPre({ turn: 1, step: 1 }, { turn: 2, step: 1 }, turnOnlyEvents), 1, 'R4g turn/start 不计入模型 step，仅 step/start 计数')

  // compareTurnStepPre / logicalStepIndexOfPre 契约
  ok(compareTurnStepPre({ turn: 2, step: 1 }, { turn: 1, step: 99 }) === 1 && compareTurnStepPre({ turn: 1, step: 2 }, { turn: 1, step: 10 }) === -1 && compareTurnStepPre({ turn: 1, step: 2 }, { turn: 1, step: 2 }) === 0, 'U1 compareTurnStepPre 字典序正确')
  const logIdx = logicalStepIndexOfPre(crossTurnEvents, 9, 9)
  eq([logIdx.turn, logIdx.step], [3, 2], 'U2 logicalStepIndexOfPre 取最后一个 step/start')
  eq(logicalStepIndexOfPre([], 4, 5).cmpKey, 400005, 'U3 logicalStepIndexOfPre 空事件回退 fallback')
}

// ── ⑤ 消息 source 形状与跨模块真实识别（retainedSection / delivery-history） ──
{
  const plan = basePlan({ currentTurn: 3, currentStep: 7, sessionEvents: [stepStart(3, 7, 500)] })
  eq(plan.receipt.stepStartSeq, 500, 'M-pre receipt 捕获当前已落盘 step/start 的 seq')
  const preStepPlan = basePlan({ currentTurn: 3, currentStep: 8, sessionEvents: [stepStart(3, 7, 500)] })
  eq(preStepPlan.receipt.stepStartSeq, null, 'M-pre2 pre-step 内当前 step/start 未落盘时 stepStartSeq=null（不伪造 seq）')

  const text = buildShortPointerTextPre({
    eventName: '投递核心模块', eventId: 'evt_12345678',
    doing: '实现纯函数准入判定', next: '补测试',
    ruleNotice: '绝不修改已有文件', inboxUnassigned: 2,
  })
  const msg = buildPointerMessagePre({ text, receipt: plan.receipt })
  ok(msg && msg.role === 'user' && !('surfaceOp' in msg), 'M1 消息 role=user 且自身不携带 surfaceOp（由宿主 append 时写 surfaceOp:append）')
  ok(Array.isArray(msg.content) && msg.content.length === 1 && msg.content[0].type === 'text' && msg.content[0].text === text, 'M2 content 为单块 text 且等于短指针正文')
  eq(msg.source.kind, 'auto-memory', 'M3 source.kind=auto-memory')
  eq(msg.source.plugin, 'auto-memory', 'M4 source.plugin=auto-memory')
  eq(msg.source.channel, MAIN_SNAPSHOT_CHANNEL_PRE, 'M5 source.channel=dsh:auto-memory-pre（非 M6 频道）')
  eq(msg.source.form, 'snapshot', 'M6 source.form=snapshot')
  eq(msg.source.sections, [{ name: MAIN_SNAPSHOT_CHANNEL_PRE, text }], 'M7 source.sections 恰含本频道一个 section 且 text 对齐')
  eq(msg.source.autoMemoryDelivery, plan.receipt, 'M8 source.autoMemoryDelivery 与准入收据完全一致')
  ok(!JSON.stringify(msg.source).includes('dsh:m6-reference-tail-pre'), 'M9 短指针消息绝不混入 M6 频道（遵守定稿 §2.3 单 channel 约束）')

  const readBack = receiptFromSourcePre(msg.source)
  eq(readBack, {
    turn: plan.receipt.turn,
    step: plan.receipt.step,
    stepStartSeq: plan.receipt.stepStartSeq,
    compactionSeq: plan.receipt.compactionSeq,
    snapshotDigest: plan.receipt.snapshotDigest,
    transportGeneration: plan.receipt.transportGeneration,
    trigger: plan.receipt.trigger,
  }, 'M10 receiptFromSourcePre 完整读回全部 7 个标准字段')
  eq(receiptFromSourcePre({ autoMemoryDelivery: { version: 2, turn: 1, step: 1 } }), null, 'M11 version!==1 拒绝识别')
  eq(receiptFromSourcePre({ autoMemoryDelivery: { version: 1, turn: 1.5, step: 1 } }), null, 'M12 turn 非整数拒绝识别')
  eq(receiptFromSourcePre({ autoMemoryDelivery: { version: 1, turn: 1 } }), null, 'M13 缺整数 step 拒绝识别')
  eq(receiptFromSourcePre(null), null, 'M14 null source 返回 null')

  // 真实 request-scope.js retainedSection 识别
  const sessionEvents = [
    { type: 'user/message', seq: 0, surfaceOp: 'append', data: { role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 1, surfaceOp: 'append', data: msg },
  ]
  eq(retainedSection(sessionEvents, MAIN_SNAPSHOT_CHANNEL_PRE), text, 'M15 ★真实 request-scope.retainedSection 能读出短指针正文（可被插件 systemPrompt 链识别）')
  // 真实 delivery-history.js 识别为 main 投递
  const fakeSession = { seq: sessionEvents.length, snapshotEvents: (from, end) => sessionEvents.slice(from, end) }
  const hist = readDeliveryHistoryPage(fakeSession)
  ok(hist.status === 'ready' && hist.rows.length === 1 && hist.rows[0].kind === 'main' && hist.rows[0].bytes > 0, 'M16 ★真实 delivery-history.readDeliveryHistoryPage 识别为 kind=main 投递记录')

  // 直接挂 ev.source 的兼容形态
  const directEv = [{ type: 'user/message', source: msg.source }]
  const extDirect = extractLastDeliveryReceiptPre(directEv)
  ok(extDirect && extDirect.foundAtIndex === 0 && extDirect.snapshotDigest === plan.receipt.snapshotDigest, 'M17 extractLastDeliveryReceiptPre 兼容 ev.source 形态并带 foundAtIndex')
}

// ── ⑥ 测试内隔离变异对照（证明上述门禁断言有区分力） ──
{
  // 变异 1：删掉空批次门禁 → 空批次 + 规则变更就会误投（证明 T3 必红）
  const mutatedDropEmptyGuard = (args) => {
    if (args.transport === 'pre-step' && args.hasImportantRuleChange && args.signalAborted !== true) {
      return { shouldDeliver: true, trigger: 'rule-change' }
    }
    return planMainSnapshotDeliveryPre(args)
  }
  const mutantOut = mutatedDropEmptyGuard({
    transport: 'pre-step', options: {}, decisionMessages: [], hasImportantRuleChange: true, snapshotDigest: 'x',
  })
  const realOut = basePlan({ decisionMessages: [], hasImportantRuleChange: true, snapshotDigest: 'x' })
  ok(mutantOut.shouldDeliver === true && realOut.shouldDeliver === false, 'V1 ★[变异对照] 去掉空批次门禁后空批次被误投（mutant=true, real=false），证明 T3 断言有区分力')
}

console.log('\n── smoke-test-main-snapshot-delivery：' + pass + ' PASS / ' + fail + ' FAIL ──')
if (fail > 0) {
  console.error('Failures:\n' + failures.join('\n'))
  process.exit(1)
}