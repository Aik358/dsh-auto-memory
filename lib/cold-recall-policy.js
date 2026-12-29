/**
 * cold-recall-policy.js —— P1 coldRecallMode（assist 默认 / strict / off）冷数据可见性策略与分组渲染纯函数。
 *
 * 定稿口径（FINAL-P0-SPEC §P1 + 任务书）：
 * - normalizeColdRecallModePre：只认 'assist' | 'strict' | 'off'，缺省/非法值一律回 'assist'。
 * - strict：完全不附冷结果、不输出提示、不触发冷索引扫描。
 * - off：关闭冷补充。
 * - assist 仅允许普通手动 memory_recall 的 memory/all 非空检索：
 *     空 query（枚举）、match='quote'、expand 非空、scope 非 memory/all、
 *     channel 非 'memory_recall'（自动注入/主动联想/画像/做梦/接续等一律禁止）、热源异常 → 一律零冷补充。
 * - 先排热（按身份去重、保留原顺序）：热结果绝不因冷补充被挤掉；总返回条数严格 <= limit。
 * - 触发补充条件：去重后热结果 H < hotMinCount（默认 3）或冷源存在强精确命中；热足时仅补强精确命中。
 * - 补充上限：最多 min(3, 剩余 limit, 合格冷条数)。
 * - 冷补充命中仅作为渲染末尾附注（renderSection / coldSectionText），绝不进入 _outHits / o.hits（不污染 Reinforce 强化）。
 */

export const COLD_RECALL_MODES_PRE = Object.freeze(['assist', 'strict', 'off'])
export const DEFAULT_COLD_RECALL_MODE_PRE = 'assist'
export const COLD_BADGE_PRE = '已冷归档·历史参考'
export const COLD_KINDS_PRE = Object.freeze(['markdown-archive', 'event-cold', 'event-folded', 'inbox-cold'])
export const DEFAULT_COLD_ASSIST_MAX_PRE = 3
export const DEFAULT_HOT_MIN_COUNT_PRE = 3

const MANUAL_CHANNEL_PRE = 'memory_recall'

export function normalizeColdRecallModePre(v) {
  if (typeof v !== 'string') return DEFAULT_COLD_RECALL_MODE_PRE
  const t = v.trim().toLowerCase()
  return COLD_RECALL_MODES_PRE.includes(t) ? t : DEFAULT_COLD_RECALL_MODE_PRE
}

function nonEmptyStrPre(v) { return v !== undefined && v !== null && String(v).trim() !== '' }

function hitIdentityKeyPre(h, idx, prefix) {
  if (!h || typeof h !== 'object') return prefix + ':prim:' + String(h)
  const it = h.item && typeof h.item === 'object' ? h.item : {}
  const cand = h.coldKey || h.key || h.id || h.itemId || it.itemId || h.rawItemId || it.rawItemId || h.memoryId
  if (nonEmptyStrPre(cand)) return prefix + ':' + String(cand)
  const evId = h.eventId || it.eventId
  const cpIdx = h.checkpointIndex !== undefined ? h.checkpointIndex : it.checkpointIndex
  if (nonEmptyStrPre(evId) && Number.isInteger(Number(cpIdx))) return prefix + ':evt:' + evId + ':' + cpIdx
  if (nonEmptyStrPre(evId) && h.kind && !h.foldGroup) return prefix + ':ev:' + evId
  if (nonEmptyStrPre(h.recordId)) return prefix + ':rec:' + h.recordId
  const name = h.archiveName || h.fileName || h.name || it.name
  if (nonEmptyStrPre(name)) return prefix + ':name:' + String(name).toLowerCase() + ':' + String(h.lineStart ?? '')
  const txt = h.text || h.displayText || h.summary || h.excerpt || it.displayText
  if (nonEmptyStrPre(txt)) return prefix + ':txt:' + String(txt).replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase()
  return prefix + ':idx:' + idx
}

function dedupeHitsPre(list, prefix) {
  const out = []
  const seen = new Set()
  const arr = Array.isArray(list) ? list : []
  arr.forEach((h, i) => {
    if (h === null || h === undefined) return
    const k = hitIdentityKeyPre(h, i, prefix)
    if (seen.has(k)) return
    seen.add(k)
    out.push(h)
  })
  return out
}

function searchableTextOfColdPre(h) {
  if (!h || typeof h !== 'object') return ''
  const it = h.item && typeof h.item === 'object' ? h.item : {}
  const parts = [
    h.name, h.title, h.displayTitle, it.displayTitle,
    h.summary, h.outcome, h.excerpt, h.text, h.displayText, h.lexicalText, h.preview,
    h.archiveName, h.fileName, h.sourceRef, it.sourceRef,
    h.eventId, it.eventId, h.recordId, h.id, h.itemId, it.itemId,
  ]
  if (Array.isArray(h.outcomes)) parts.push(h.outcomes.join(' '))
  if (h.sections && typeof h.sections === 'object') parts.push(Object.values(h.sections).join(' '))
  return parts.filter(nonEmptyStrPre).join('\n').toLowerCase()
}

/** 检测冷条目是否具备强精确命中（完整 ID / 错误码 / 文件名 / 引号短语包含命中）。 */
export function detectExactStrongHitPre(query, coldHit) {
  const qRaw = String(query == null ? '' : query).trim()
  if (!qRaw || !coldHit || typeof coldHit !== 'object') return false
  const qLow = qRaw.toLowerCase()
  const hay = searchableTextOfColdPre(coldHit)
  if (!hay) return false

  // 1. 完整 ID（事件 evt_xxxxxxxx、记忆 mem_32hex、收件箱 rec_xxx）
  const idMatches = qLow.match(/evt_[0-9a-f]{8}|mem_[0-9a-f]{32}|rec_[0-9a-f]{6,}/gi) || []
  for (const id of idMatches) if (hay.includes(id.toLowerCase())) return true

  // 2. 错误码（ERR_XXX / ERRxxx / #12345 / issue #123 / [A-Z]+-\d{3,}）
  const errMatches = qRaw.match(/ERR[A-Z0-9_-]{3,}|errno\s*-?\d+|[A-Z]{2,}-\d{3,}|#[0-9]{1,6}/gi) || []
  for (const code of errMatches) if (hay.includes(String(code).toLowerCase())) return true

  // 3. 文件名（带扩展名）
  const fileMatches = qRaw.match(/[A-Za-z0-9_.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|py|txt|ya?ml|toml|sh|ps1)/g) || []
  for (const fn of fileMatches) if (hay.includes(String(fn).toLowerCase())) return true

  // 4. 引号短语（"..." / 「...」 / 『...』 / `...`，长度 >= 4）
  const quoteRe = /["“「『`]([^"”」』`\n]{4,200})["”」』`]/g
  let m
  while ((m = quoteRe.exec(qRaw)) !== null) {
    const phrase = m[1].trim().toLowerCase()
    if (phrase.length >= 4 && hay.includes(phrase)) return true
  }
  // 兼容整段 query 本身被冷条目完整包含且足够长（>= 12 字符的完整报错串/路径片段）
  if (qLow.length >= 12 && hay.includes(qLow)) return true
  return false
}

function isStrongColdPre(h, query, opts) {
  if (typeof opts.isStrongColdHit === 'function') return Boolean(opts.isStrongColdHit(h, query))
  if (typeof h.exactStrongHit === 'boolean') return h.exactStrongHit
  if (opts.autoDetectStrongHit !== false && detectExactStrongHitPre(query, h)) return true
  // 可选「冷条目 score 明显」判据：仅当调用方显式给出阈值时启用（不传阈值时绝不仅凭高 score 误补冷噪声）
  if (opts.coldStrongScoreThreshold !== undefined && Number.isFinite(Number(opts.coldStrongScoreThreshold))) {
    if (scoreOfColdPre(h) >= Number(opts.coldStrongScoreThreshold)) return true
  }
  return false
}

function scoreOfColdPre(h) {
  const s = Number(h && (h.score !== undefined ? h.score : (h.rankScore !== undefined ? h.rankScore : 0)))
  return Number.isFinite(s) ? s : 0
}

/** 解析 coldKind（四档枚举）。 */
export function resolveColdKindPre(h) {
  if (h && typeof h.coldKind === 'string' && COLD_KINDS_PRE.includes(h.coldKind)) return h.coldKind
  const rawKind = String((h && (h.kind || (h.item && h.item.kind))) || '').toLowerCase()
  if (rawKind.includes('fold') || (h && (h.foldGroup === true || h.folded === true)) || String((h && (h.itemId || h.rawItemId)) || '').includes('/fold/')) return 'event-folded'
  const recId = h && (h.recordId || h.id)
  if ((typeof recId === 'string' && recId.startsWith('rec_')) || (h && h.sourceId === 'S-INBOX') || rawKind.includes('inbox')) return 'inbox-cold'
  const fn = h && (h.archiveName || h.fileName || h.name)
  if (rawKind.includes('markdown-archive') || (h && h.sourceId === 'S-ARCHIVE') || (typeof fn === 'string' && fn.toLowerCase().endsWith('.md') && !nonEmptyStrPre(h && h.eventId))) return 'markdown-archive'
  return 'event-cold'
}

function bareArchiveNamePre(h) {
  const cand = h.archiveName || h.fileName || h.name || (typeof h.sourceRef === 'string' ? h.sourceRef : '')
  if (!nonEmptyStrPre(cand)) return ''
  const base = String(cand).split(/[\\/]/).pop().trim()
  if (!base || base === '.' || base === '..' || !base.toLowerCase().endsWith('.md')) return ''
  return base
}

/** 生成对应冷类型的可执行 readArgs（扁平工具入参对象，可直接展开传给对应工具；readTool 指明工具名）。 */
export function buildColdReadPlanPre(h, coldKind) {
  const kind = coldKind || resolveColdKindPre(h)
  if (kind === 'markdown-archive') {
    const name = bareArchiveNamePre(h || {})
    if (!name) return { readTool: 'memory_read', readArgs: null, expandInstruction: null }
    const readArgs = { kind: 'archive', name }
    return { readTool: 'memory_read', readArgs, expandInstruction: 'memory_read(kind="archive", name="' + name + '")' }
  }
  if (kind === 'inbox-cold') {
    const rawRec = h.recordId || h.id || (typeof h.expand === 'string' ? h.expand : '')
    const m = String(rawRec || '').match(/(rec_[0-9a-f]+)/i)
    const recId = m ? m[1] : ''
    if (!recId) return { readTool: 'memory_recall', readArgs: null, expandInstruction: null }
    const readArgs = { scope: 'inbox', expand: recId }
    if (h.archived === true || h.status === 'archived') readArgs.includeArchived = true
    return { readTool: 'memory_recall', readArgs, expandInstruction: 'memory_recall(scope="inbox", expand="' + recId + '")' }
  }
  // event-cold / event-folded
  const rawEvId = h.eventId || (h.item && h.item.eventId) || h.parentId || (typeof h.expand === 'string' ? h.expand : '')
  const evMatch = String(rawEvId || '').match(/(evt_[0-9a-f]{8})/i)
  const evId = evMatch ? evMatch[1] : ''
  if (!evId) return { readTool: 'memory_recall', readArgs: null, expandInstruction: null }
  const readArgs = { expand: evId, eventId: evId }
  const rawIdx = h.checkpointIndex !== undefined ? h.checkpointIndex : (h.item && h.item.checkpointIndex !== undefined ? h.item.checkpointIndex : undefined)
  if (rawIdx !== undefined && rawIdx !== null && Number.isInteger(Number(rawIdx)) && Number(rawIdx) >= 0) {
    readArgs.checkpointIndex = Number(rawIdx)
    return { readTool: 'memory_recall', readArgs, expandInstruction: 'memory_recall(expand="' + evId + '", checkpointIndex=' + Number(rawIdx) + ')' }
  }
  if (nonEmptyStrPre(h.idemKey)) {
    readArgs.idemKey = String(h.idemKey)
    return { readTool: 'memory_recall', readArgs, expandInstruction: 'memory_recall(expand="' + evId + '", idemKey="' + String(h.idemKey) + '")' }
  }
  return { readTool: 'memory_recall', readArgs, expandInstruction: 'memory_recall(expand="' + evId + '")' }
}

/** 给冷补充条目打标（不可变返回新对象，绝不改传入 hit）。 */
export function decorateColdHitPre(h) {
  const coldKind = resolveColdKindPre(h || {})
  const rp = buildColdReadPlanPre(h || {}, coldKind)
  const base = h && typeof h === 'object' ? { ...h } : { value: h }
  return {
    ...base,
    coldBadge: COLD_BADGE_PRE,
    coldKind,
    readTool: rp.readTool,
    readArgs: rp.readArgs,
    expandInstruction: rp.expandInstruction,
    // 标记该条目是冷补充附注而非主排名命中，调用方不得混入 _outHits
    coldAssistAppendix: true,
  }
}

function emptyPlanResultPre(mode, reason, hotList, limitInt, extra = {}) {
  return {
    mode,
    applied: false,
    reason,
    shouldQueryColdIndex: false,
    hotHits: hotList.slice(0, limitInt),
    hotCount: hotList.length,
    coldHits: [],
    coldResults: [],
    results: hotList.slice(0, limitInt),
    appendedCount: 0,
    remainingSlots: Math.max(0, limitInt - Math.min(limitInt, hotList.length)),
    hint: null,
    hintText: null,
    renderSection: '',
    ...extra,
  }
}

/**
 * 规划冷补充策略（纯函数）。
 * 返回 { mode, applied, reason, shouldQueryColdIndex, hotHits, hotCount, coldHits / coldResults / results, appendedCount, hint, hintText, renderSection }。
 */
export function planColdAssistPre(input = {}) {
  const opts = input && typeof input === 'object' ? input : {}
  const mode = normalizeColdRecallModePre(opts.mode)
  const limitRaw = Number(opts.limit)
  const limitInt = Number.isFinite(limitRaw) && limitRaw >= 0 ? Math.floor(limitRaw) : 8
  const hotMinCount = Number.isFinite(Number(opts.hotMinCount)) && Number(opts.hotMinCount) >= 0 ? Math.floor(Number(opts.hotMinCount)) : DEFAULT_HOT_MIN_COUNT_PRE
  const maxColdCap = Number.isFinite(Number(opts.maxColdAssist)) ? Math.max(0, Math.min(DEFAULT_COLD_ASSIST_MAX_PRE, Math.floor(Number(opts.maxColdAssist)))) : DEFAULT_COLD_ASSIST_MAX_PRE

  const dedupHot = dedupeHitsPre(opts.hotHits, 'hot')
  // 热结果之间若有与冷结果同身份者，后续冷去重也必须排除所有热身份
  const hotKeys = new Set(dedupHot.map((h, i) => hitIdentityKeyPre(h, i, 'item')))

  if (mode === 'strict') return emptyPlanResultPre(mode, 'strict-mode', dedupHot, limitInt)
  if (mode === 'off') return emptyPlanResultPre(mode, 'off-mode', dedupHot, limitInt)

  // 渠道守卫：只有显式手动 memory_recall（或未传 channel 的本地直接调用）允许 assist
  const ch = opts.channel === undefined || opts.channel === null || opts.channel === '' ? MANUAL_CHANNEL_PRE : String(opts.channel).trim()
  const nonManualFlag = opts.manual === false || opts.isManual === false || opts.autoInject === true || opts.isAutoRecall === true || opts.inject === true
  if (ch !== MANUAL_CHANNEL_PRE || nonManualFlag) return emptyPlanResultPre(mode, 'non-manual-channel', dedupHot, limitInt, { channel: ch })

  const queryStr = String(opts.query == null ? '' : opts.query).trim()
  if (!queryStr) return emptyPlanResultPre(mode, 'empty-query', dedupHot, limitInt)
  if (opts.match !== undefined && opts.match !== null && String(opts.match).trim() !== '') {
    return emptyPlanResultPre(mode, 'match-restricted', dedupHot, limitInt)
  }
  if (nonEmptyStrPre(opts.expand)) return emptyPlanResultPre(mode, 'expand-drilldown', dedupHot, limitInt)

  const scope = opts.scope === undefined || opts.scope === null || opts.scope === '' ? 'memory' : String(opts.scope)
  if (scope !== 'memory' && scope !== 'all') return emptyPlanResultPre(mode, 'scope-not-memory-all', dedupHot, limitInt, { scope })
  if (opts.legacyRecallPipeline === true) return emptyPlanResultPre(mode, 'legacy-pipeline', dedupHot, limitInt)
  if (opts.hotSourceFailed === true || opts.hotFailed === true || opts.unifiedFailed === true) {
    return emptyPlanResultPre(mode, 'hot-source-failed', dedupHot, limitInt)
  }

  const hotSlice = dedupHot.slice(0, limitInt)
  const H = dedupHot.length
  const remainingSlots = Math.max(0, limitInt - hotSlice.length)
  const hotDeficient = H < hotMinCount

  // 冷索引扫描决策（strict/off/非手动等已在上方短路，这里决定是否值得读 cold-index）
  const coldList = dedupeHitsPre(opts.coldHits, 'cold').filter((h, i) => !hotKeys.has(hitIdentityKeyPre(h, i, 'item')))
  const coldHitsProvided = Array.isArray(opts.coldHits)
  const strongCold = []
  const normalCold = []
  for (const h of coldList) {
    if (!h || typeof h !== 'object') continue
    if (isStrongColdPre(h, queryStr, opts)) strongCold.push(h)
    else normalCold.push(h)
  }
  // 排序：强精确命中永远优先，其次按 score 降序（稳定保持原顺序兜底）
  strongCold.sort((a, b) => scoreOfColdPre(b) - scoreOfColdPre(a))
  normalCold.sort((a, b) => scoreOfColdPre(b) - scoreOfColdPre(a))

  const orderedEligible = hotDeficient ? [...strongCold, ...normalCold] : strongCold
  const shouldQueryColdIndex = hotDeficient || (opts.coldIndexMayHaveStrongHit === true)

  if (remainingSlots === 0) {
    // 热占满 limit：绝不挤热结果。assist 下若热不足或存在强冷命中，给一行 archive 入口提示（不附冷正文条目）。
    let hint = null
    if (hotDeficient || strongCold.length > 0) {
      hint = '提示：冷归档未混入上方热结果（名额已满）；如需查找更早归档内容可显式调用 memory_recall(scope="archive", query="' + queryStr.replace(/"/g, '') .slice(0, 40) + '")' + (strongCold.length > 0 ? '（冷索引另有 ' + strongCold.length + ' 条强精确命中）' : '') + '。'
    }
    return {
      mode,
      applied: false,
      reason: 'limit-full-no-displace',
      shouldQueryColdIndex: false,
      hotHits: hotSlice,
      hotCount: H,
      hotMinCount,
      coldHits: [],
      coldResults: [],
      results: hotSlice.slice(),
      appendedCount: 0,
      remainingSlots: 0,
      strongColdAvailable: strongCold.length,
      hint,
      hintText: hint,
      renderSection: hint ? '\n\n' + hint : '',
    }
  }

  const take = Math.min(maxColdCap, remainingSlots, orderedEligible.length)
  if (take <= 0) {
    return {
      mode,
      applied: false,
      reason: hotDeficient ? 'no-cold-hits' : (coldHitsProvided ? 'hot-sufficient-no-strong-cold' : 'hot-sufficient-scan-only-if-needed'),
      shouldQueryColdIndex: !coldHitsProvided ? (hotDeficient || opts.coldIndexMayHaveStrongHit === true) : false,
      hotHits: hotSlice,
      hotCount: H,
      hotMinCount,
      coldHits: [],
      coldResults: [],
      results: hotSlice.slice(),
      appendedCount: 0,
      remainingSlots,
      strongColdAvailable: strongCold.length,
      hint: null,
      hintText: null,
      renderSection: '',
    }
  }

  const pickedCold = orderedEligible.slice(0, take).map(decorateColdHitPre)
  const results = [...hotSlice, ...pickedCold]
  const section = formatColdAssistSectionPre({ mode, coldResults: pickedCold, appendedCount: pickedCold.length, hint: null })
  return {
    mode,
    applied: true,
    reason: hotDeficient ? 'hot-deficient-assist' : 'strong-cold-exact-assist',
    shouldQueryColdIndex,
    hotHits: hotSlice,
    hotCount: H,
    hotMinCount,
    coldHits: pickedCold,
    coldResults: pickedCold,
    results,
    appendedCount: pickedCold.length,
    remainingSlots,
    strongColdAvailable: strongCold.length,
    hint: null,
    hintText: null,
    renderSection: section,
  }
}

/**
 * 分组渲染指令纯函数：生成末尾独立小节字符串（不带查询原文回显）。
 * strict / off 或无冷命中且无提示 → 恒返回 ''（逐字节零附加）。
 */
export function formatColdAssistSectionPre(planOrInput = {}) {
  const mode = normalizeColdRecallModePre(planOrInput.mode)
  if (mode === 'strict' || mode === 'off') return ''
  const cold = Array.isArray(planOrInput.coldResults) ? planOrInput.coldResults : (Array.isArray(planOrInput.coldHits) ? planOrInput.coldHits : [])
  const lines = []
  if (cold.length > 0) {
    lines.push('== 冷归档补充命中（' + cold.length + ' 条 · ' + COLD_BADGE_PRE + '；不影响上方热结果排名）==')
    cold.forEach((h, i) => {
      if (!h || typeof h !== 'object') return
      const title = h.title || h.displayTitle || h.name || (h.eventId ? '事件 ' + h.eventId : (h.recordId || h.archiveName || h.id || ('冷条目 ' + (i + 1))))
      const snippet = String(h.excerpt || h.summary || h.displayText || h.text || '').replace(/\s+/g, ' ').trim().slice(0, 220)
      const kindLabel = h.coldKind === 'markdown-archive' ? '归档日志' : (h.coldKind === 'event-folded' ? '折叠区历史检查点' : (h.coldKind === 'inbox-cold' ? '冷归档随记' : '冷归档事件'))
      lines.push((i + 1) + '. [' + COLD_BADGE_PRE + ' · ' + kindLabel + '] ' + String(title).slice(0, 120))
      if (snippet) lines.push('   摘录：' + snippet)
      if (h.expandInstruction) lines.push('   读取原文：' + h.expandInstruction)
    })
  }
  if (planOrInput.hint) lines.push(String(planOrInput.hint))
  return lines.length ? '\n\n' + lines.join('\n') : ''
}

/**
 * 渲染接入纯函数：将已渲染好的热结果文本末尾拼接冷补充小节。
 * 保证 strict/off/空补充时返回值与 hotRenderedText 逐字节一致。
 * 注意：只改字符串返回值，绝不触碰 hits / _outHits 数组！
 */
export function appendColdAssistToRenderedPre(hotRenderedText, planOrInput = {}) {
  const base = String(hotRenderedText == null ? '' : hotRenderedText)
  const extra = planOrInput && typeof planOrInput.renderSection === 'string' && planOrInput.mode !== undefined
    ? (normalizeColdRecallModePre(planOrInput.mode) === 'assist' ? planOrInput.renderSection : '')
    : formatColdAssistSectionPre(planOrInput)
  return base + (extra || '')
}

/** 判断给定 opts 是否属于禁止继承 assist 的入口（供 index.js / recall-unified.js 一行守卫调用）。 */
export function isColdAssistEligibleRequestPre(input = {}) {
  const plan = planColdAssistPre({ ...input, coldHits: [], hotHits: Array.isArray(input.hotHits) ? input.hotHits : [] })
  // 热占满(limit)属于正常 assist 请求只是剩余名额 0；渠道/模式/参数禁配由 reason 区分
  const eligibleReasons = new Set(['hot-deficient-assist', 'no-cold-hits', 'hot-sufficient-scan-only-if-needed', 'hot-sufficient-no-strong-cold', 'limit-full-no-displace'])
  return eligibleReasons.has(plan.reason)
}
