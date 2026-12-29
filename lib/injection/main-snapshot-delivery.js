import { Buffer } from 'node:buffer'

/**
 * main-snapshot-delivery.js —— 主记忆「短指针独立投递」纯逻辑核心模块（当前未接线，保留作未来宿主支持预留）。
 *
 * 纯 ESM、纯函数为主（零 IO、零时钟/随机依赖、不修改传入参数）。
 * 当前出厂宿主不会安全退役 auto-memory append 消息，因此保持不接入生产链路；本文件不 import lib/index.js。
 *
 * 设计红线（对应 SEARCH-ANCHOR-DELIVERY-FINAL.md §2.3 / §3 与 auto-memory-delivery-report）：
 * 1. 默认 mainSnapshotTransport = "runtime-context" 时行为与现状 100% 一致（直接 keep-runtime-context，O(1) 返回）。
 * 2. 灰度短指针只作为 pre-step decision.messages 尾部追加的 user/message（宿主落盘 surfaceOp:"append"），
 *    绝不使用 surfaceOp:"replace"，不放进 systemPrompt.section 动态变量。
 * 3. 防宿主 agent loop 续命：signalAborted 或 decisionMessages 非非空数组时绝不投递，规则变更/压缩也不能越过此门禁。
 *    （宿主 dsh-agent-loop:772-776 在 decision.messages.length === 0 时终止 turn；强塞消息会让本要结束的循环继续跑模型。）
 * 4. 节流账本随消息 source.autoMemoryDelivery 持久化到会话事件日志，进程重启后从 sessionEvents 恢复，不依赖 WeakMap。
 */

export const MAIN_SNAPSHOT_CHANNEL_PRE = 'dsh:auto-memory-pre'
export const MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE = 'runtime-context'
export const MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE = 'pre-step'
export const DEFAULT_MAIN_SNAPSHOT_MIN_STEPS_PRE = 20
export const POINTER_DEFAULT_MAX_CHARS_PRE = 1200
export const MAIN_SNAPSHOT_TRANSPORT_GENERATION_PRE = 'auto-memory-pointer-v1'

const POINTER_FOOTER_LINE_PRE = '完整记忆详情与原话请用 memory_read(kind="overview") 或 memory_recall 按需读取；本指针取代本频道更早的状态快照。'
const POINTER_RULE_READ_HINT_PRE = '完整规则原文请立即用 memory_rules(op="list") 读取，切勿把截断摘要当完整规则。'
const M6_TAIL_CHANNEL_PRE = 'dsh:m6-reference-tail-pre'

function isNonNegIntPre(v) {
  return Number.isSafeInteger(v) && v >= 0
}

function clampIntPre(v, def, min, max) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 配置归一化（纯函数，返回冻结对象）。 */
export function normalizeMainSnapshotOptionsPre(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {}
  const rawTransport = c.mainSnapshotTransport
  const mainSnapshotTransport = rawTransport === MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE || rawTransport === MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE
    ? rawTransport
    : MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE
  return Object.freeze({
    mainSnapshotTransport,
    mainSnapshotStrictThrottle: c.mainSnapshotStrictThrottle === true,
    mainSnapshotMinSteps: clampIntPre(c.mainSnapshotMinSteps, DEFAULT_MAIN_SNAPSHOT_MIN_STEPS_PRE, 5, 200),
    mainSnapshotMaxPointerChars: clampIntPre(c.mainSnapshotMaxPointerChars, POINTER_DEFAULT_MAX_CHARS_PRE, 400, 3000),
    mainSnapshotPinSessionTransport: c.mainSnapshotPinSessionTransport === undefined ? true : Boolean(c.mainSnapshotPinSessionTransport),
  })
}

function cleanInlinePre(v) {
  if (v === undefined || v === null) return ''
  return String(v)
    .replace(/<\/?memory_system[^>]*>/gi, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function sliceSummaryPre(text, budget) {
  if (budget <= 0) return ''
  if (text.length <= budget) return text
  if (budget === 1) return '…'
  // 优先在空白/标点边界收尾，避免把半句话硬切在句中；找不到合适边界再退到字符边界。
  const hard = text.slice(0, budget - 1)
  const minSoft = Math.floor(budget * 0.6)
  const softMatch = /[\s，、；：,;:）)\]]/g
  let last = -1
  let m
  while ((m = softMatch.exec(hard)) !== null) {
    if (m.index >= minSoft - 1) last = m.index
  }
  const cut = last >= minSoft - 1 ? hard.slice(0, last).trimEnd() : hard.trimEnd()
  return cut + '…'
}

/** 按完整句子/行打包 ruleNotice，绝不在句中截断否定词；超长单句或溢出部分显式指引 memory_rules 读原文。 */
function packRuleNoticePre(ruleText, budget) {
  if (!ruleText) return { text: '', omitted: false }
  if (budget <= 0) return { text: '', omitted: true }
  if (ruleText.length <= budget) return { text: ruleText, omitted: false }

  const hintLine = '[规则未完整内联：' + POINTER_RULE_READ_HINT_PRE + ']'
  const reserve = Math.min(budget, hintLine.length + 1)
  const packBudget = budget - reserve
  const pieces = ruleText.match(/[^\n。！？!?；;]+[。！？!?；;]*|\n+/g) || []
  const sentences = []
  for (const raw of pieces) {
    const s = raw.trim()
    if (s) sentences.push(s)
  }
  const kept = []
  let used = 0
  for (const s of sentences) {
    const need = s.length + (kept.length ? 1 : 0)
    if (used + need <= packBudget) {
      kept.push(s)
      used += need
    }
  }
  const keptText = kept.join('\n')
  const out = keptText ? keptText + '\n' + hintLine : hintLine
  if (out.length <= budget) return { text: out, omitted: true }
  // 预算极端紧张时至少保住完整规则读取指引行（不截断任何规则句子）。
  return { text: hintLine.slice(0, budget), omitted: true }
}

/**
 * 生成紧凑短指针文本。
 * 固定保留：识别头、规则提示（优先完整保留；超预算只按整句取舍并附完整读取指引）、拉取与取代声明尾行。
 * 优先压缩 doing / next / eventName 摘要；严格保证返回值 .length <= maxChars（maxChars 不小于固定头尾长度时）。
 */
export function buildShortPointerTextPre({
  eventName,
  eventId,
  doing,
  next,
  ruleNotice,
  inboxUnassigned = 0,
  fullOverviewHint = true,
  maxChars = POINTER_DEFAULT_MAX_CHARS_PRE,
  transportGeneration,
  generation,
} = {}) {
  const cap = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : POINTER_DEFAULT_MAX_CHARS_PRE
  const gen = cleanInlinePre(transportGeneration || generation || MAIN_SNAPSHOT_TRANSPORT_GENERATION_PRE)
  const header = '[Auto Memory · 当前状态指针 · generation:' + gen + ']'
  const footer = POINTER_FOOTER_LINE_PRE
  const minFixed = header.length + 1 + footer.length
  // 物理上连固定头尾都放不下的极端 maxChars 兜底（正常配置 maxChars>=400 永不进入）。
  if (cap <= minFixed) return (header + '\n' + footer).slice(0, cap)

  const blocks = [header]
  let used = header.length + 1 + footer.length // 末尾预留 \n + footer

  const ruleRaw = typeof ruleNotice === 'string' ? ruleNotice.trim().replace(/\r\n/g, '\n') : ''
  const ruleClean = ruleRaw.replace(/<\/?memory_system[^>]*>/gi, ' ').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  if (ruleClean) {
    const avail = cap - used
    const packed = packRuleNoticePre(ruleClean, Math.max(0, avail - 1))
    if (packed.text) {
      blocks.push(packed.text)
      used += 1 + packed.text.length
    }
  }

  const nameClean = cleanInlinePre(eventName)
  const idClean = cleanInlinePre(eventId)
  const doingClean = cleanInlinePre(doing)
  const nextClean = cleanInlinePre(next)
  const inboxCount = Number.isFinite(Number(inboxUnassigned)) ? Math.max(0, Math.floor(Number(inboxUnassigned))) : 0
  const inboxLine = inboxCount > 0 ? 'Inbox 待认领：' + inboxCount + ' 条（memory_recall(scope="inbox") 查看）。' : ''

  const pushLine = (line) => {
    if (!line) return
    const need = line.length + 1
    if (used + need <= cap) {
      blocks.push(line)
      used += need
    }
  }

  const remainingBudget = () => Math.max(0, cap - used - 1)

  // 1) 焦点事件标识（单行，可被摘要压缩）
  const focusPrefix = '焦点：'
  const focusFull = nameClean || idClean ? nameClean + (idClean ? '（' + idClean + '）' : '') : ''
  if (focusFull) pushLine(focusPrefix + sliceSummaryPre(focusFull, Math.max(0, remainingBudget() - focusPrefix.length)))

  // 2) Inbox 未认领提示（简短一行，完整放入）
  if (inboxLine && remainingBudget() >= inboxLine.length) pushLine(inboxLine)

  // 3) doing / next 摘要：共享剩余预算，优先给 next 保底最小可读长度
  const budgetForSummaries = remainingBudget()
  if (budgetForSummaries > 0 && (doingClean || nextClean)) {
    const doingPrefix = '进行中：'
    const nextPrefix = '下一步：'
    const minNextReserve = nextClean && budgetForSummaries >= nextPrefix.length + 12 + doingPrefix.length + 12
      ? Math.floor(budgetForSummaries * 0.4)
      : 0
    const doingBudget = doingClean ? Math.max(0, budgetForSummaries - minNextReserve - doingPrefix.length) : 0
    const doingLine = doingClean && doingBudget >= 6 ? doingPrefix + sliceSummaryPre(doingClean, doingBudget) : ''
    if (doingLine) pushLine(doingLine)
    const nextBudget = nextClean ? Math.max(0, remainingBudget() - nextPrefix.length) : 0
    const nextLine = nextClean && nextBudget >= 6 ? nextPrefix + sliceSummaryPre(nextClean, nextBudget) : ''
    if (nextLine) pushLine(nextLine)
  }

  // 4) 可选补充拉取提示（仅在剩余空间充裕时加入，绝不挤占规则与固定尾行）
  if (fullOverviewHint && remainingBudget() >= 46) {
    pushLine('提示：此处仅为状态指针，历史详情按需拉取，勿以旧快照替代最新事件。')
  }

  blocks.push(footer)
  let result = blocks.join('\n')
  // 最终硬保证：任何边界组合下都满足长度上限。
  if (result.length > cap) result = result.slice(0, cap)
  return result
}

/** 从消息 source 对象提取标准化持久化投递收据。 */
export function receiptFromSourcePre(source) {
  if (!source || typeof source !== 'object') return null
  const raw = source.autoMemoryDelivery
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return null
  if (!Number.isInteger(raw.turn) || !Number.isInteger(raw.step)) return null
  if (raw.turn < 0 || raw.step < 0) return null
  return {
    turn: raw.turn,
    step: raw.step,
    stepStartSeq: isNonNegIntPre(raw.stepStartSeq) ? raw.stepStartSeq : null,
    compactionSeq: isNonNegIntPre(raw.compactionSeq) ? raw.compactionSeq : 0,
    snapshotDigest: typeof raw.snapshotDigest === 'string' ? raw.snapshotDigest : '',
    transportGeneration: typeof raw.transportGeneration === 'string' && raw.transportGeneration
      ? raw.transportGeneration
      : MAIN_SNAPSHOT_TRANSPORT_GENERATION_PRE,
    trigger: typeof raw.trigger === 'string' && raw.trigger ? raw.trigger : 'unknown',
  }
}

function sourceOfMessageEventPre(ev) {
  if (!ev || typeof ev !== 'object') return null
  // 真实宿主 session.snapshotEvents() 结构：{ type: "user/message", data: message, seq, ... }（见 delivery-history.js:28）。
  // 兼容直接挂 ev.source 的包装形态。
  if (ev.data && typeof ev.data === 'object' && ev.data.source && typeof ev.data.source === 'object') return ev.data.source
  if (ev.source && typeof ev.source === 'object') return ev.source
  return null
}

/** 从后往前扫描完整 sessionEvents（不设分页上限），恢复主频道最近一次持久化投递收据。 */
export function extractLastDeliveryReceiptPre(sessionEvents, { channel = MAIN_SNAPSHOT_CHANNEL_PRE } = {}) {
  if (!Array.isArray(sessionEvents)) return null
  for (let i = sessionEvents.length - 1; i >= 0; i--) {
    const ev = sessionEvents[i]
    if (!ev || ev.type !== 'user/message') continue
    const source = sourceOfMessageEventPre(ev)
    if (!source || source.kind !== 'auto-memory' || source.channel !== channel) continue
    const receipt = receiptFromSourcePre(source)
    if (receipt) return { ...receipt, foundAtIndex: i }
  }
  return null
}

/**
 * Read-only counters for model-visible main-snapshot append events.
 * Runtime-context equality prevents identical proposals from being appended, but
 * only the Session surface replacement operation removes prior append nodes.
 * This projection reports recorded bytes, never message text, and performs no IO.
 */
export function summarizeMainSnapshotDeliveryPre(sessionEvents, {
  channel = MAIN_SNAPSHOT_CHANNEL_PRE,
  recentLimit = 20,
} = {}) {
  const targetChannel = typeof channel === 'string' && channel ? channel : MAIN_SNAPSHOT_CHANNEL_PRE
  const limit = clampIntPre(recentLimit, 20, 0, 100)
  if (!Array.isArray(sessionEvents)) {
    return Object.freeze({
      available: false, reason: 'session-history-unavailable', channel: targetChannel, recentLimit: limit,
      frames: 0, runtimeContextFrames: 0, preStepPointerFrames: 0, runtimeContextRedeliveries: 0,
      runtimeContextResent: false, totalAppendedBytes: 0, replayBytesEstimate: 0, recentBytesEstimate: 0,
      recentReplayBytesEstimate: 0, lastFrame: null, recentFrames: Object.freeze([]),
    })
  }

  const frames = []
  for (let index = 0; index < sessionEvents.length; index++) {
    const event = sessionEvents[index]
    if (!event || event.type !== 'user/message') continue
    const surfaceOp = event.surfaceOp
    if (surfaceOp !== 'append' && !(surfaceOp && typeof surfaceOp === 'object' && surfaceOp.op === 'append')) continue
    const source = sourceOfMessageEventPre(event)
    if (!source || source.form !== 'snapshot') continue

    let transport = ''
    let sections = []
    if (source.kind === 'runtime-context') {
      transport = 'runtime-context'
      sections = Array.isArray(source.sections) ? source.sections.filter(section => section && section.name === targetChannel && typeof section.text === 'string') : []
      if (sections.length === 0) continue
    } else if (source.kind === 'auto-memory' && source.channel === targetChannel) {
      transport = 'pre-step'
      const sourceSections = Array.isArray(source.sections) ? source.sections : []
      sections = sourceSections.filter(section => section && section.name === targetChannel && typeof section.text === 'string')
      if (sourceSections.length > 0 && sections.length === 0) continue
    } else {
      continue
    }

    const bytes = sections.reduce((total, section) => total + Buffer.byteLength(section.text, 'utf8'), 0)
    frames.push({ seq: isNonNegIntPre(event.seq) ? event.seq : index, transport, bytes })
  }

  const runtimeFrames = frames.filter(frame => frame.transport === 'runtime-context')
  const pointerFrames = frames.filter(frame => frame.transport === 'pre-step')
  const recent = limit === 0 ? [] : frames.slice(-limit)
  const replayRows = frames.slice(1)
  const recentReplayStart = Math.max(1, frames.length - limit)
  const recentReplayRows = limit === 0 ? [] : frames.slice(recentReplayStart)
  const sumBytes = rows => rows.reduce((total, frame) => total + frame.bytes, 0)
  const latest = frames.length ? frames[frames.length - 1] : null

  return Object.freeze({
    available: true, channel: targetChannel, recentLimit: limit,
    frames: frames.length, runtimeContextFrames: runtimeFrames.length, preStepPointerFrames: pointerFrames.length,
    runtimeContextRedeliveries: Math.max(0, runtimeFrames.length - 1),
    runtimeContextResent: runtimeFrames.length > 1,
    totalAppendedBytes: sumBytes(frames), replayBytesEstimate: sumBytes(replayRows),
    recentBytesEstimate: sumBytes(recent), recentReplayBytesEstimate: sumBytes(recentReplayRows),
    lastFrame: latest ? Object.freeze({ ...latest }) : null,
    recentFrames: Object.freeze(recent.map(frame => Object.freeze({ ...frame }))),
  })
}

/** (turn, step) 字典序比较：a<b 返回 -1，a>b 返回 1，相等返回 0。 */
export function compareTurnStepPre(a, b) {
  const at = Number.isFinite(a && a.turn) ? Number(a.turn) : 0
  const bt = Number.isFinite(b && b.turn) ? Number(b.turn) : 0
  if (at !== bt) return at < bt ? -1 : 1
  const as = Number.isFinite(a && a.step) ? Number(a.step) : 0
  const bs = Number.isFinite(b && b.step) ? Number(b.step) : 0
  if (as !== bs) return as < bs ? -1 : 1
  return 0
}

function turnStepFromEventPre(ev) {
  if (!ev || ev.type !== 'step/start' || !ev.data || typeof ev.data !== 'object') return null
  const { turn, step } = ev.data
  if (!Number.isSafeInteger(turn) || turn < 0 || !Number.isSafeInteger(step) || step < 0) return null
  return { turn, step }
}

/** 返回会话当前最新逻辑步位置（最后一个 step/start），无则回退 fallback。 */
export function logicalStepIndexOfPre(sessionEvents, fallbackTurn = 0, fallbackStep = 0) {
  if (Array.isArray(sessionEvents)) {
    for (let i = sessionEvents.length - 1; i >= 0; i--) {
      const pos = turnStepFromEventPre(sessionEvents[i])
      if (pos) return { ...pos, cmpKey: pos.turn * 100000 + pos.step }
    }
  }
  const turn = Number.isFinite(fallbackTurn) ? fallbackTurn : 0
  const step = Number.isFinite(fallbackStep) ? fallbackStep : 0
  return { turn, step, cmpKey: turn * 100000 + step }
}

/**
 * 精确计算 prev 之后到 curr（含 curr，不含 prev）之间实际发生的逻辑模型 step 边界数。
 * 按 sessionEvents 里的 step/start 事件去重 (turn, step) 计数：跨 turn、step 跳号、同 step 重试都准确；
 * 同时把 curr 计入候选集合，因此无论 pre-step 内当前 step/start 是否已落盘，elapsedSteps 完全一致。
 */
export function stepsElapsedBetweenPre(prev, curr, sessionEvents) {
  if (!prev || !curr) return 0
  const pt = Number(prev.turn)
  const ps = Number(prev.step)
  if (!Number.isFinite(pt) || !Number.isFinite(ps)) return 0
  const prevPos = { turn: pt, step: ps }
  const seen = new Set()
  const visit = (t, s) => {
    if (!Number.isSafeInteger(t) || t < 0 || !Number.isSafeInteger(s) || s < 0) return
    const key = t + ':' + s
    if (seen.has(key)) return
    if (compareTurnStepPre({ turn: t, step: s }, prevPos) <= 0) return
    if (compareTurnStepPre({ turn: t, step: s }, curr) > 0) return
    seen.add(key)
  }
  if (Array.isArray(sessionEvents)) {
    for (let i = 0; i < sessionEvents.length; i++) {
      const pos = turnStepFromEventPre(sessionEvents[i])
      if (pos) visit(pos.turn, pos.step)
    }
  }
  if (Number.isSafeInteger(curr.turn) && Number.isSafeInteger(curr.step)) visit(curr.turn, curr.step)
  return seen.size
}

function findStepStartSeqPre(sessionEvents, turn, step) {
  if (!Array.isArray(sessionEvents)) return null
  for (let i = sessionEvents.length - 1; i >= 0; i--) {
    const ev = sessionEvents[i]
    if (!ev || ev.type !== 'step/start' || !ev.data) continue
    if (ev.data.turn === turn && ev.data.step === step) {
      return isNonNegIntPre(ev.seq) ? ev.seq : i
    }
  }
  // pre-step 返回前宿主尚未 append 当前 step/start（dsh-agent-loop:764-781），诚实记 null。
  return null
}

function makeSkipPre(reason, elapsedSteps, action = 'skip') {
  return { action, shouldDeliver: false, trigger: null, reason, receipt: null, elapsedSteps }
}

/**
 * 投递准入判定纯函数。
 * 调用方（Lead 接线层）在 pre-step 的 await next() 之后传入 _downstreamDecision.messages；
 * 接线层仍应先确认 _downstreamDecision.kind === "enter"（与本模块 decisionMessages 非空门禁双重保护）。
 */
export function planMainSnapshotDeliveryPre({
  transport = MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE,
  options = {},
  sessionEvents = [],
  currentTurn = 0,
  currentStep = 0,
  compactionSeq = 0,
  decisionMessages = [],
  signalAborted = false,
  snapshotDigest = '',
  lastReceipt = null,
  sessionPinnedTransport = null,
  userTurnFresh = false,
  hasImportantRuleChange = false,
  isCompactedNow = false,
  isFirstValidStep = false,
} = {}) {
  // 第一门禁：transport 模式与会话固定代际（默认 runtime-context 零扫描 O(1) 返回）。
  if (transport !== MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE) {
    return makeSkipPre('transport-runtime-context-default', 0, 'keep-runtime-context')
  }
  const pinSession = !options || options.mainSnapshotPinSessionTransport !== false
  if (pinSession && sessionPinnedTransport && sessionPinnedTransport !== MAIN_SNAPSHOT_TRANSPORT_POINTER_PRE) {
    return makeSkipPre('session-pinned-to-runtime-context', 0, 'keep-runtime-context')
  }

  // 第二门禁：防 agent loop 续命硬规则（优先级最高，规则变更/压缩/首步均不可覆盖）。
  if (signalAborted === true) return makeSkipPre('aborted-signal', 0)
  if (!Array.isArray(decisionMessages) || decisionMessages.length === 0) {
    return makeSkipPre('empty-decision-messages-no-loop-extension', 0)
  }

  const prev = lastReceipt == null ? extractLastDeliveryReceiptPre(sessionEvents) : lastReceipt
  const digest = typeof snapshotDigest === 'string' ? snapshotDigest : String(snapshotDigest ?? '')
  const currPos = {
    turn: Number.isFinite(currentTurn) ? currentTurn : 0,
    step: Number.isFinite(currentStep) ? currentStep : 0,
  }
  const elapsedSteps = prev ? stepsElapsedBetweenPre(prev, currPos, sessionEvents) : 0
  const minSteps = clampIntPre(options && options.mainSnapshotMinSteps, DEFAULT_MAIN_SNAPSHOT_MIN_STEPS_PRE, 5, 200)
  const cSeq = isNonNegIntPre(compactionSeq) ? compactionSeq : (Number.isFinite(compactionSeq) ? Math.max(0, Math.floor(compactionSeq)) : 0)
  const transportGeneration = options && typeof options.transportGeneration === 'string' && options.transportGeneration
    ? options.transportGeneration
    : MAIN_SNAPSHOT_TRANSPORT_GENERATION_PRE

  const deliver = (trigger) => ({
    action: 'deliver-pointer',
    shouldDeliver: true,
    trigger,
    reason: trigger,
    receipt: {
      version: 1,
      transportGeneration,
      turn: currPos.turn,
      step: currPos.step,
      stepStartSeq: findStepStartSeqPre(sessionEvents, currPos.turn, currPos.step),
      compactionSeq: cSeq,
      snapshotDigest: digest,
      trigger,
    },
    elapsedSteps,
  })

  // ① 压缩后立即投
  if (isCompactedNow || (cSeq > 0 && prev && Number(prev.compactionSeq || 0) < cSeq)) {
    return deliver('post-compaction')
  }
  // ② 首个有效 step / 无历史收据
  if (!prev || isFirstValidStep) {
    return deliver('first-step')
  }
  // ③ 关键规则变更越过冷却立即投
  if (hasImportantRuleChange) {
    return deliver('rule-change')
  }
  // ④ 新真人 turn 首步：仅指纹变化才投
  if (userTurnFresh) {
    if (digest !== prev.snapshotDigest) return deliver('human-turn-changed')
    return makeSkipPre('human-turn-unchanged-digest', elapsedSteps)
  }
  // ⑤ 非真人普通 step：指纹变化且满足逻辑步冷却才投（指纹相同优先报 content-unchanged，消除 full/slim 乒乓）
  if (digest === prev.snapshotDigest) {
    return makeSkipPre('content-unchanged', elapsedSteps)
  }
  if (elapsedSteps < minSteps) {
    return makeSkipPre('cooldown-active', elapsedSteps)
  }
  return deliver('cooldown-changed')
}

/**
 * 构造 pre-step 短指针 user/message（供 Lead 追加到 _downstreamDecision.messages 末尾）。
 * 不带 surfaceOp（宿主 session.append 落盘时统一以 { surfaceOp: "append" } 写入），不使用 replace。
 */
export function buildPointerMessagePre({
  text,
  receipt,
  existingChannel = MAIN_SNAPSHOT_CHANNEL_PRE,
  transportGeneration,
}) {
  const body = String(text == null ? '' : text)
  const channel = typeof existingChannel === 'string' && existingChannel ? existingChannel : MAIN_SNAPSHOT_CHANNEL_PRE
  const source = {
    kind: 'auto-memory',
    plugin: 'auto-memory',
    channel,
    form: 'snapshot',
    sections: [{ name: channel, text: body }],
    autoMemoryDelivery: receipt && typeof receipt === 'object'
      ? { ...receipt, ...(transportGeneration ? { transportGeneration } : {}) }
      : (receipt ?? null),
  }
  return {
    role: 'user',
    content: [{ type: 'text', text: body }],
    source,
  }
}

/**
 * 回滚隔离（供 Lead 后续改 lib/injection/request-scope.js 的 retainedSection 时接入）：
 * 当 activeTransport === "runtime-context" 时忽略历史里残留的独立主频道 kind:"auto-memory" 指针，
 * 防止 retainedSection 永远优先返回旧 auto-memory 而压过 runtime-context 主快照。
 *
 * ★接线注意：retainedSection 中必须有两处都过滤（缺一会漏）：
 *   ① request-scope.js:71 的 `if (src.kind === "auto-memory")` 分支；
 *   ② request-scope.js:80-87 内层扫描 `inner?.kind === "auto-memory" && inner.channel === name` 的循环（
 *      否则旧的独立 auto-memory 仍会在 shared runtime-context 分支里被 `delivered` 优先返回）。
 * 注意：M6 尾注 dsh:m6-reference-tail-pre 不在此忽略范围，行为完全不变。
 */
export function shouldIgnoreLegacyPointerChannelPre(source, activeTransport) {
  return activeTransport === MAIN_SNAPSHOT_TRANSPORT_DEFAULT_PRE
    && !!source
    && typeof source === 'object'
    && source.kind === 'auto-memory'
    && source.channel === MAIN_SNAPSHOT_CHANNEL_PRE
}

// 内部自检常量引用（避免未使用告警，同时向读者明示 M6 频道常量值）。
export const MAIN_SNAPSHOT_M6_CHANNEL_REFERENCE_PRE = M6_TAIL_CHANNEL_PRE
