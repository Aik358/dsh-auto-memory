/**
 * event-lifecycle-fold.js —— P1 陈旧 active 事件「路线甲：旁挂 sidecar 逻辑折叠」纯核心 + 显式 IO 提交器。
 *
 * 铁律（FINAL-P0-SPEC §P1 / substudy 4.2 路线甲定稿）：
 * - 绝不修改物理 ev.checkpoints 数组（顺序、下标、text、legacyKey 全不动），绝不改 ev.status，绝不刷新 ev.updatedAt。
 * - 折叠记录只存独立旁挂文件 event-compactions.json（不进热库根键，不污染 storeDigest / merge expectedStoreDigest CAS）。
 * - 默认 lifecycleMode='observe' 只产候选与统计，只有显式 mode='apply' 才写 sidecar，且由注入/封装的 IO 原子写。
 * - 词法兜底绝不只靠短摘要：每个折叠组与 entry 保存稀有词优先的关键词索引 terms，并提供
 *   matchFoldedCheckpointsPre 用 groupLexicalText includes 快筛 + 原始区间扫描直接返回真实原 checkpointIndex。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isNonBusinessCheckpointPre, deriveEventProgressTimesPre } from './recall-freshness.js'
import { computeLegacyCheckpointKey } from './ledger-doc/protocol.js'

export const FOLD_SIDECAR_SCHEMA_VERSION_PRE = 1
export const FOLD_SIDECAR_FILENAME_PRE = 'event-compactions.json'
export const FOLD_REASON_PRE = 'stale-active-fold'
export const DEFAULT_STALE_DAYS_MS_PRE = 14 * 86400000
export const DEFAULT_MIN_FOLDABLE_CPS_PER_EVENT_PRE = 20
export const DEFAULT_KEEP_RECENT_TAIL_PRE = 20
export const DEFAULT_MAX_FOLD_GROUP_SPAN_PRE = 80
export const DEFAULT_MIN_SEG_LEN_PRE = 10
export const FOLD_LEXICAL_TEXT_MAX_CHARS_PRE = 4000

const NON_QUAD_PANEL_KINDS_PRE = new Set(['log'])
const QUAD_KEYS_PRE = ['goal', 'state', 'dead', 'next', 'doing', 'deadend']
const STOPWORDS_PRE = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'are', 'was', 'were', 'not', 'but', 'can', 'will', 'all', 'any', 'our', 'out', 'use', 'used', 'via', 'per', 'into', 'only',
  '我们', '你们', '他们', '这个', '那个', '以及', '或者', '如果', '因为', '所以', '已经', '进行', '通过', '需要', '没有', '一个', '可以', '不是', '现在', '当前', '相关', '测试', '检查', '执行', '完成', '结果', '文件',
])

function nonEmptyStrPre(v) {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

export function sha256HexPre(text) {
  return crypto.createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex')
}

export function createEmptyFoldSidecarPre() {
  return { schemaVersion: FOLD_SIDECAR_SCHEMA_VERSION_PRE, entries: {}, groups: {} }
}

export function normalizeFoldSidecarPre(sidecarObj) {
  const out = createEmptyFoldSidecarPre()
  if (!sidecarObj || typeof sidecarObj !== 'object' || Array.isArray(sidecarObj)) return out
  if (sidecarObj.entries && typeof sidecarObj.entries === 'object' && !Array.isArray(sidecarObj.entries)) {
    for (const [k, v] of Object.entries(sidecarObj.entries)) {
      if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue
      out.entries[k] = { ...v }
    }
  }
  if (sidecarObj.groups && typeof sidecarObj.groups === 'object' && !Array.isArray(sidecarObj.groups)) {
    for (const [gk, g] of Object.entries(sidecarObj.groups)) {
      if (!gk || !g || typeof g !== 'object' || Array.isArray(g)) continue
      out.groups[gk] = { ...g, terms: Array.isArray(g.terms) ? g.terms.slice() : [] }
    }
  }
  return out
}

/** 稳定折叠键：有持久 checkpointId/uid 用之，否则 eventId + 原数组下标（下标永不改变）。 */
export function checkpointFoldKeyPre(eventId, cp, idx) {
  const evId = String(eventId == null ? '' : eventId).trim()
  if (cp && typeof cp === 'object') {
    const uid = nonEmptyStrPre(cp.checkpointId) ? String(cp.checkpointId).trim() : (nonEmptyStrPre(cp.uid) ? String(cp.uid).trim() : '')
    if (uid) return evId + ':uid:' + uid
  }
  return evId + ':' + String(idx)
}

export function foldGroupIdPre(eventId, startIndex) {
  return 'evt:' + String(eventId) + '/fold/' + String(startIndex)
}

/**
 * 抽取全文关键词集合（中文 2-gram/词 + 英文技术 token），稀有词优先保留，控制单块索引预算。
 * 返回字符串数组（小写），供 sidecar entry/group.terms 与词法 includes 快筛共用。
 */
export function lexicalKeyTermsOfPre(text, opts = {}) {
  const maxTerms = Number.isFinite(Number(opts.maxTerms)) && Number(opts.maxTerms) > 0 ? Math.floor(Number(opts.maxTerms)) : 160
  const s = String(text == null ? '' : text).toLowerCase()
  if (!s) return []
  const scored = new Map()
  const bump = (term, baseW) => {
    if (!term || term.length < 2 || STOPWORDS_PRE.has(term)) return
    const cur = scored.get(term) || { w: 0, first: 0 }
    cur.w += baseW
    scored.set(term, cur)
  }
  // 英文/技术 token：标识符、文件名、错误码、hash、issue 号
  const asciiRe = /[a-z_][a-z0-9_.:/-]{1,63}|[0-9a-f]{8,64}|#[0-9]{1,6}|err[a-z0-9_-]{2,}/g
  let m
  while ((m = asciiRe.exec(s)) !== null) {
    const tok = m[0]
    const lenW = tok.length >= 6 ? 2.2 : (tok.length >= 4 ? 1.4 : 0.6)
    bump(tok, lenW)
    // 路径/标识符中的下划线或点分子 token 也保底收录
    if (/[_.:/-]/.test(tok)) {
      for (const part of tok.split(/[_.:/-]+/)) {
        if (part.length >= 4 && !STOPWORDS_PRE.has(part)) bump(part, 0.8)
      }
    }
  }
  // 中文连续片段：切完整词块 + 2-gram（滑窗步长 1 保证子串可命中）
  const hanRe = /[\u4e00-\u9fff]{2,}/g
  while ((m = hanRe.exec(s)) !== null) {
    const run = m[0]
    if (run.length >= 2 && run.length <= 8) bump(run, run.length >= 4 ? 2.4 : 1.8)
    for (let i = 0; i + 2 <= run.length; i++) {
      const bg = run.slice(i, i + 2)
      if (STOPWORDS_PRE.has(bg)) continue
      bump(bg, 0.9)
    }
  }
  // 稀有词（长度较长、信息密度高、非纯停用词）排前面；同权按字典序保证确定性
  const arr = [...scored.entries()].map(([term, v]) => ({ term, score: v.w + Math.min(term.length, 24) * 0.12 }))
  arr.sort((a, b) => (b.score - a.score) || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0))
  return arr.slice(0, maxTerms).map((x) => x.term)
}

function checkpointLexicalCorpusPre(c) {
  if (!c || typeof c !== 'object') return ''
  const parts = [c.kind, c.text, c.quoteRef, c.idemKey]
  const q = c.quad && typeof c.quad === 'object' ? c.quad : {}
  for (const k of QUAD_KEYS_PRE) { parts.push(c[k], q[k]) }
  if (Array.isArray(c.panels)) { for (const p of c.panels) parts.push(p && p.text) }
  return parts.filter(nonEmptyStrPre).join('\n')
}

/** 保护判据：返回 '' 表示可折，非空表示保护原因。 */
export function foldProtectionReasonPre(cp, idx, opts = {}) {
  const tailK = Number.isFinite(Number(opts.keepRecentTail)) ? Math.max(0, Math.floor(Number(opts.keepRecentTail))) : DEFAULT_KEEP_RECENT_TAIL_PRE
  const totalN = Number.isFinite(Number(opts.totalCount)) ? Math.floor(Number(opts.totalCount)) : (idx + 1)
  if (idx >= Math.max(0, totalN - tailK)) return 'recent-tail'
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return 'invalid-checkpoint'
  const idem = typeof cp.idemKey === 'string' ? cp.idemKey : ''
  if (idem.startsWith('merge:') || idem.startsWith('split:')) return 'merge-split-receipt'
  if (isNonBusinessCheckpointPre(cp)) return 'non-business-kind'
  if (Array.isArray(cp.commitments)) { if (cp.commitments.length > 0) return 'commitments' }
  else if (cp.commitments !== undefined && cp.commitments !== null && cp.commitments !== false && cp.commitments !== '') return 'commitments'
  if (String(cp.kind || '').trim().toLowerCase() === 'decision') return 'decision'
  const q = cp.quad && typeof cp.quad === 'object' ? cp.quad : {}
  for (const k of QUAD_KEYS_PRE) { if (nonEmptyStrPre(cp[k]) || nonEmptyStrPre(q[k])) return 'non-empty-quad' }
  if (opts.protectQuadPanels !== false && Array.isArray(cp.panels)) {
    for (const p of cp.panels) {
      if (p && !NON_QUAD_PANEL_KINDS_PRE.has(String(p.kind || '').toLowerCase()) && nonEmptyStrPre(p.text)) return 'quad-panel'
    }
  }
  return ''
}

function textHashOfGroupPre(ev, s, e) {
  const cps = ev.checkpoints.slice(s, e + 1)
  return sha256HexPre(JSON.stringify(cps))
}

function legacyKeysHashOfRangePre(ev, s, e) {
  const evId = String(ev.id)
  const hashes = []
  for (let i = s; i <= e; i++) {
    hashes.push(computeLegacyCheckpointKey({ ...ev.checkpoints[i], eventId: evId, checkpointIndex: i }))
  }
  return sha256HexPre(hashes.join('\n'))
}

/** 确定性抽取模板摘要（零模型依赖，<=1100 字）。 */
export function buildExtractiveDigestPre(ev, s, e, opts = {}) {
  const maxChars = Number.isFinite(Number(opts.digestMaxChars)) && Number(opts.digestMaxChars) > 0 ? Math.floor(Number(opts.digestMaxChars)) : 1100
  const cps = ev.checkpoints.slice(s, e + 1)
  const kindCounts = {}
  for (const c of cps) { const k = String((c && c.kind) || 'unknown'); kindCounts[k] = (kindCounts[k] || 0) + 1 }
  const kindStr = Object.entries(kindCounts).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + '×' + n).join(', ')
  const firstSentence = (c) => String((c && c.text) || '').replace(/\s+/g, ' ').trim().split(/[。；;\n]/)[0].slice(0, 60)
  const head = cps.slice(0, Math.min(8, cps.length)).map(firstSentence).filter(Boolean)
  const tail = cps.length > 8 ? cps.slice(-5).map(firstSentence).filter(Boolean) : []
  const special = cps.filter((c) => c && (c.kind === 'deadend' || c.kind === 'decision')).slice(0, 2).map(firstSentence).filter(Boolean)
  const freq = new Map()
  for (const c of cps) {
    const txt = String((c && c.text) || '')
    const re = /[A-Za-z_][A-Za-z0-9_.:/-]{3,40}|[0-9a-f]{8,64}|#[0-9]{1,6}|ERR[A-Z0-9_-]*/g
    let m
    while ((m = re.exec(txt)) !== null) { const t = m[0].toLowerCase(); freq.set(t, (freq.get(t) || 0) + 1) }
  }
  const topTokens = [...freq.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 24).map(([t]) => t)
  const backbone = [...head, ...special, ...tail].join('；')
  const raw = '区间 #' + s + '–#' + e + '（共 ' + (e - s + 1) + ' 条，kind: ' + kindStr + '）：' + backbone + (topTokens.length ? ' [关键词: ' + topTokens.join(', ') + ']' : '')
  let cut = raw.slice(0, maxChars)
  if (cut.length > 0) { const cc = cut.charCodeAt(cut.length - 1); if (cc >= 0xd800 && cc <= 0xdbff) cut = cut.slice(0, -1) }
  return cut
}

/**
 * 构建陈旧 active 逻辑折叠计划（纯函数，零 IO、零副作用）。
 * mode 默认 'observe'：只返回候选与统计，不写 sidecar。
 */
export function buildFoldPlanPre(input = {}) {
  const opts = input && typeof input === 'object' ? input : {}
  const now = Number.isFinite(Number(opts.now)) && Number(opts.now) > 0 ? Number(opts.now) : Date.now()
  const staleDaysMs = Number.isFinite(Number(opts.staleDaysMs)) && Number(opts.staleDaysMs) > 0 ? Number(opts.staleDaysMs) : DEFAULT_STALE_DAYS_MS_PRE
  const minFoldableCpsPerEvent = Number.isFinite(Number(opts.minFoldableCpsPerEvent)) ? Math.max(1, Math.floor(Number(opts.minFoldableCpsPerEvent))) : DEFAULT_MIN_FOLDABLE_CPS_PER_EVENT_PRE
  const keepRecentTail = Number.isFinite(Number(opts.keepRecentTail)) ? Math.max(0, Math.floor(Number(opts.keepRecentTail))) : DEFAULT_KEEP_RECENT_TAIL_PRE
  const maxFoldGroupSpan = Number.isFinite(Number(opts.maxFoldGroupSpan)) ? Math.max(1, Math.floor(Number(opts.maxFoldGroupSpan))) : DEFAULT_MAX_FOLD_GROUP_SPAN_PRE
  const minSegLen = Number.isFinite(Number(opts.minSegLen)) ? Math.max(1, Math.floor(Number(opts.minSegLen))) : DEFAULT_MIN_SEG_LEN_PRE
  const mode = opts.mode === 'apply' ? 'apply' : 'observe'
  const sidecar = normalizeFoldSidecarPre(opts.sidecar)
  const maxKeyTerms = Number.isFinite(Number(opts.maxKeyTerms)) ? Math.max(16, Math.floor(Number(opts.maxKeyTerms))) : 64

  const toFold = []
  const foldedEventIds = []
  const protectedCounts = {}
  let activeEvents = 0, staleActiveEvents = 0, staleNoBusinessTimeEvents = 0, keptCount = 0, rawOutsideTailCount = 0, staleActiveOverTailWindowEvents = 0
  let alreadyFoldedSkipped = 0, protectedOutsideTailCount = 0, totalCheckpoints = 0
  const bumpProt = (r) => { protectedCounts[r] = (protectedCounts[r] || 0) + 1 }

  const rawEvents = Array.isArray(opts.events) ? opts.events : (opts.events && typeof opts.events === 'object' ? Object.values(opts.events) : [])
  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue
    totalCheckpoints += Array.isArray(ev.checkpoints) ? ev.checkpoints.length : 0
    if (String(ev.status || '') !== 'active') continue
    activeEvents++
    const times = deriveEventProgressTimesPre(ev, now)
    if (times.tBiz == null) { staleNoBusinessTimeEvents++; continue }
    if (now - times.tBiz <= staleDaysMs) continue
    staleActiveEvents++
    const evId = String(ev.id || '').trim()
    if (!evId || !Array.isArray(ev.checkpoints)) continue
    const cps = ev.checkpoints
    const n = cps.length
    const limit = Math.max(0, n - keepRecentTail)
    rawOutsideTailCount += limit
    if (limit > 0) staleActiveOverTailWindowEvents++

    const flags = new Array(n).fill(false)
    const idemCounts = new Map()
    for (const c of cps) { if (c && nonEmptyStrPre(c.idemKey)) idemCounts.set(String(c.idemKey), (idemCounts.get(String(c.idemKey)) || 0) + 1) }

    for (let i = 0; i < n; i++) {
      const key = checkpointFoldKeyPre(evId, cps[i], i)
      if (sidecar.entries[key]) { alreadyFoldedSkipped++; flags[i] = false; keptCount++; bumpProt('already-folded'); continue }
      const pr = foldProtectionReasonPre(cps[i], i, { keepRecentTail, totalCount: n, protectQuadPanels: opts.protectQuadPanels !== false })
      if (pr) { flags[i] = false; keptCount++; if (i < limit) { protectedOutsideTailCount++; bumpProt(pr) } }
      else flags[i] = true
    }

    const candidateRuns = []
    let i = 0
    while (i < limit) {
      if (!flags[i]) { i++; continue }
      const s = i
      while (i < limit && flags[i]) i++
      const e = i - 1
      if (e - s + 1 >= minSegLen) candidateRuns.push([s, e])
    }

    // 决定每组跨度：优先 <=maxFoldGroupSpan 且不产生 <minSegLen 的碎尾
    const spans = []
    for (const [rs, re] of candidateRuns) {
      const len = re - rs + 1
      if (len < minSegLen) continue
      const parts = Math.ceil(len / maxFoldGroupSpan)
      const baseSpan = Math.floor(len / parts)
      let rem = len - baseSpan * parts
      let cur = rs
      for (let p = 0; p < parts; p++) {
        const extra = rem > 0 ? 1 : 0
        if (rem > 0) rem--
        const span = baseSpan + extra
        if (span >= minSegLen) { spans.push([cur, cur + span - 1]); cur += span }
      }
    }

    const totalEligibleInSpans = spans.reduce((acc, [s, e]) => acc + (e - s + 1), 0)
    if (totalEligibleInSpans < minFoldableCpsPerEvent) {
      // 窗口内可折总数未达事件级门槛：一个都不折，避免为 10 条造碎摘要
      continue
    }

    let foldedForEv = 0
    for (const [s, e] of spans) {
      const spanCps = cps.slice(s, e + 1)
      const entriesInGroup = []
      let corpus = ''
      for (let idx = s; idx <= e; idx++) {
        const cp = cps[idx]
        const key = checkpointFoldKeyPre(evId, cp, idx)
        const ctext = checkpointLexicalCorpusPre(cp)
        const rawText = String((cp && cp.text) || '')
        // 精简 entry 契约：严格只存折叠元数据 + summaryRef（指向 groupId），区间起止与关键词由 group 统一持有避免冗余膨胀。
        const groupRef = foldGroupIdPre(evId, s)
        const entry = {
          foldedAt: now,
          reason: FOLD_REASON_PRE,
          textHash: sha256HexPre(rawText),
          summaryRef: groupRef,
          eventId: evId,
          checkpointIndex: idx,
        }
        if (cp && cp.uid) entry.checkpointUid = String(cp.uid)
        if (cp && cp.idemKey && idemCounts.get(String(cp.idemKey)) === 1) entry.idemKey = String(cp.idemKey)
        entriesInGroup.push([key, entry])
        corpus += (corpus ? '\n' : '') + rawText
      }
      const digestText = buildExtractiveDigestPre(ev, s, e, opts)
      const groupId = foldGroupIdPre(evId, s)
      const groupTerms = lexicalKeyTermsOfPre(cps.slice(s, e + 1).map((c) => String((c && c.text) || '')).join('\n'), { maxTerms: maxKeyTerms })
      const group = {
        groupId,
        eventId: evId,
        startIndex: s,
        endIndex: e,
        count: e - s + 1,
        reason: FOLD_REASON_PRE,
        foldedAt: now,
        method: 'extractive-template',
        digestText,
        sourceHash: textHashOfGroupPre(ev, s, e),
        legacyKeysHash: legacyKeysHashOfRangePre(ev, s, e),
        terms: groupTerms,
        lexicalCharCount: corpus.length,
      }
      toFold.push({
        key: groupId,
        groupId,
        eventId: evId,
        startIndex: s,
        endIndex: e,
        count: e - s + 1,
        reason: FOLD_REASON_PRE,
        sourceHash: group.sourceHash,
        digestText,
        method: 'extractive-template',
        terms: groupTerms,
        group,
        entries: entriesInGroup,
      })
      foldedForEv += e - s + 1
      keptCount -= (e - s + 1)
    }
    if (foldedForEv > 0) foldedEventIds.push({ eventId: evId, tBiz: times.tBiz, count: foldedForEv })
  }

  const foldableCheckpointCount = toFold.reduce((a, g) => a + g.count, 0)
  const evByIdPlan = new Map()
  for (const ev of rawEvents) if (ev && ev.id != null) evByIdPlan.set(String(ev.id), ev)
  let foldedOriginalChars = 0, foldDigestChars = 0
  for (const g of toFold) {
    const ev = evByIdPlan.get(String(g.eventId))
    if (ev && Array.isArray(ev.checkpoints)) {
      for (let i = g.startIndex; i <= g.endIndex; i++) foldedOriginalChars += String((ev.checkpoints[i] && ev.checkpoints[i].text) || '').length
    }
    foldDigestChars += String(g.digestText || '').length
  }
  const estimatedSavedChars = Math.max(0, foldedOriginalChars - foldDigestChars)
  void keptCount
  const keptUnfoldedCount = (() => {
    let kept = 0
    for (const ev of rawEvents) {
      if (!ev || !Array.isArray(ev.checkpoints)) continue
      kept += ev.checkpoints.length
    }
    return kept - foldableCheckpointCount
  })()

  return {
    mode,
    reason: FOLD_REASON_PRE,
    generatedAt: now,
    toFold,
    keptCount: keptUnfoldedCount,
    stats: {
      totalEvents: rawEvents.length,
      totalCheckpoints,
      activeEvents,
      staleActiveEvents,
      staleNoBusinessTimeEvents,
      staleActiveOverTailWindowEvents,
      rawOutsideTailCount,
      alreadyFoldedSkipped,
      protectedOutsideTailCount,
      protectedCounts,
      foldableEvents: foldedEventIds.length,
      foldableGroups: toFold.length,
      foldableCheckpointCount,
      keptUnfoldedCount,
      foldedOriginalChars,
      foldDigestChars,
      estimatedSavedChars,
      minFoldableCpsPerEvent,
      keepRecentTail,
      maxFoldGroupSpan,
      minSegLen,
      staleDaysMs,
    },
  }
}

/**
 * 不可变应用折叠计划到 sidecar（幂等）。
 * 可传 options.validateAgainstEvents（event 数组）做锁内 sourceHash 区间哈希复核（只比区间不比数组总长，append 尾部不影响）。
 */
export function applyFoldPlanToSidecarPre(sidecarObj, plan, options = {}) {
  const next = normalizeFoldSidecarPre(sidecarObj)
  const result = { sidecar: next, appliedGroups: 0, appliedEntries: 0, skipped: 0, conflicts: [] }
  if (!plan || !Array.isArray(plan.toFold) || plan.toFold.length === 0) return result
  const evById = new Map()
  if (Array.isArray(options.events)) { for (const ev of options.events) if (ev && ev.id != null) evById.set(String(ev.id), ev) }
  const now = Number.isFinite(Number(options.now)) && Number(options.now) > 0 ? Number(options.now) : undefined

  for (const g of plan.toFold) {
    if (!g || !g.group || !Array.isArray(g.entries)) { result.skipped++; continue }
    if (Array.isArray(options.events)) {
      const ev = evById.get(String(g.eventId))
      if (!ev || !Array.isArray(ev.checkpoints) || g.endIndex >= ev.checkpoints.length || textHashOfGroupPre(ev, g.startIndex, g.endIndex) !== g.sourceHash) {
        result.conflicts.push({ groupId: g.groupId, code: 'source-hash-mismatch' })
        result.skipped++
        continue
      }
    }
    // 与已封口旧组重叠时跳过（已封口组永不修改）
    let overlaps = false
    for (const oldG of Object.values(next.groups)) {
      if (!oldG || String(oldG.eventId) !== String(g.eventId)) continue
      if (!(g.endIndex < oldG.startIndex || g.startIndex > oldG.endIndex)) { overlaps = true; break }
    }
    if (overlaps) { result.skipped++; continue }

    const groupCopy = JSON.parse(JSON.stringify(g.group))
    if (now !== undefined && !sidecarHasGroup(sidecarObj, g.groupId)) groupCopy.foldedAt = now
    const isNewGroup = !Object.prototype.hasOwnProperty.call(next.groups, g.groupId)
    next.groups[g.groupId] = groupCopy
    if (isNewGroup) result.appliedGroups++
    for (const [key, entry] of g.entries) {
      if (!key || !entry) continue
      if (!Object.prototype.hasOwnProperty.call(next.entries, key)) {
        const eCopy = { ...entry }
        if (now !== undefined) eCopy.foldedAt = now
        next.entries[key] = eCopy
        result.appliedEntries++
      }
    }
  }
  return result
}

function sidecarHasGroup(sidecarObj, groupId) {
  return !!(sidecarObj && sidecarObj.groups && Object.prototype.hasOwnProperty.call(sidecarObj.groups, groupId))
}

/**
 * 一键回滚 sidecar（不可变返回新对象）。
 * filter 省略 → 全量回滚（entries 与 groups 全空）；
 * filter 可传：function(entry, key) => boolean 保留谓词 / RegExp 匹配 key / { eventId, groupId, sinceMs, untilMs, reason } 对象。
 * 回滚只删 sidecar 记录，绝不碰物理向量与物理 checkpoints → 关折叠 0 重嵌恢复。
 */
export function rollbackFoldSidecarPre(sidecarObj, filter = undefined) {
  const cur = normalizeFoldSidecarPre(sidecarObj)
  const next = createEmptyFoldSidecarPre()
  const keepEntry = makeKeepPredicatePre(filter, 'entry')
  const keepGroup = makeKeepPredicatePre(filter, 'group')
  let removedEntries = 0, removedGroups = 0
  for (const [k, v] of Object.entries(cur.entries)) {
    if (keepEntry(v, k)) next.entries[k] = { ...v }
    else removedEntries++
  }
  for (const [gk, gv] of Object.entries(cur.groups)) {
    if (keepGroup(gv, gk)) next.groups[gk] = { ...gv, terms: Array.isArray(gv.terms) ? gv.terms.slice() : [] }
    else removedGroups++
  }
  return { sidecar: next, removedEntries, removedGroups, remainingEntries: Object.keys(next.entries).length, remainingGroups: Object.keys(next.groups).length }
}

function makeKeepPredicatePre(filter, kind) {
  if (filter === undefined || filter === null) return () => false
  if (typeof filter === 'function') return (val, key) => { try { return Boolean(filter(val, key, kind)) } catch (_) { return true } }
  if (filter instanceof RegExp) return (_val, key) => filter.test(key)
  if (typeof filter === 'object') {
    return (val) => {
      if (!val) return true
      if (filter.eventId !== undefined && String(val.eventId) !== String(filter.eventId)) return true
      if (filter.groupId !== undefined && String(val.groupId || val.key || '') !== String(filter.groupId)) return true
      if (filter.reason !== undefined && String(val.reason) !== String(filter.reason)) return true
      if (filter.sinceMs !== undefined && Number(val.foldedAt || 0) < Number(filter.sinceMs)) return true
      if (filter.untilMs !== undefined && Number(val.foldedAt || 0) > Number(filter.untilMs)) return true
      return false
    }
  }
  return () => true
}

/** 判断某物理检查点是否被 sidecar 逻辑折叠隐藏。 */
export function isCheckpointFoldedPre(sidecarObj, eventId, cp, idx) {
  if (!sidecarObj || !sidecarObj.entries) return false
  const key = checkpointFoldKeyPre(eventId, cp, idx)
  if (Object.prototype.hasOwnProperty.call(sidecarObj.entries, key)) return true
  // 若 cp 后续才分配了 uid，也兼容按 eventId:idx 兜底查
  if (sidecarObj.entries[String(eventId) + ':' + String(idx)]) return true
  return false
}

/** 返回所有被折叠隐藏的稳定键集合（供向量池 prune 保护）。 */
export function foldedCheckpointKeysPre(sidecarObj, opts = {}) {
  const keys = new Set()
  if (!sidecarObj || typeof sidecarObj !== 'object') return keys
  const entries = sidecarObj.entries && typeof sidecarObj.entries === 'object' ? sidecarObj.entries : {}
  for (const [k, e] of Object.entries(entries)) {
    keys.add(k)
    if (e && e.eventId != null && Number.isInteger(e.checkpointIndex)) {
      const rawItemId = 'evt:' + String(e.eventId) + '/cp/' + String(e.checkpointIndex)
      keys.add(rawItemId)
      keys.add(String(e.eventId) + ':' + String(e.checkpointIndex))
    }
    if (e && e.checkpointUid) keys.add(String(e.eventId) + ':uid:' + String(e.checkpointUid))
    if (e && e.itemId) keys.add(String(e.itemId))
    void k
  }
  if (opts.includeGroupIds !== false && sidecarObj.groups && typeof sidecarObj.groups === 'object') {
    for (const gk of Object.keys(sidecarObj.groups)) keys.add(gk)
  }
  return keys
}

/**
 * 读取侧目录投影：
 * foldEnabled=false（默认回滚档）→ 所有原始 cp item 原样输出（原 itemId/originalContentHash 不变），零 fold item；
 * foldEnabled=true → 未折叠 cp 用原始 item 输出，被折区间用 /fold/<startIndex> 摘要 item 替代（原 idx item 不进目录/向量白名单）。
 */
export function projectFoldedCatalogItemsPre(ev, sidecarObj, opts = {}) {
  const cps = Array.isArray(ev && ev.checkpoints) ? ev.checkpoints : []
  const evId = String((ev && ev.id) || '')
  const baseBuilder = typeof opts.buildCheckpointItem === 'function' ? opts.buildCheckpointItem : null
  const rawItemFor = (idx) => {
    if (baseBuilder) {
      const it = baseBuilder(ev, idx)
      return it ? { ...it, itemId: 'evt:' + evId + '/cp/' + idx, rawItemId: it.rawItemId || ('evt:' + evId + '/cp/' + idx), parentId: 'evt:' + evId } : null
    }
    const c = cps[idx] || {}
    return {
      itemId: 'evt:' + evId + '/cp/' + idx,
      rawItemId: 'evt:' + evId + '/cp/' + idx,
      sourceId: 'S-EVENTS',
      kind: 'event-checkpoint',
      parentId: 'evt:' + evId,
      eventId: evId,
      checkpointIndex: idx,
      embedText: String(c.text || ''),
      lexicalText: String(c.text || ''),
      displayText: String(c.text || '').slice(0, 300),
      contentHash: sha256HexPre(String(c.text || '')),
    }
  }
  const foldEnabled = opts.foldEnabled === true || (opts.foldEnabled === undefined && opts.enabled === true)
  const out = []
  if (!foldEnabled) {
    for (let i = 0; i < cps.length; i++) { const it = rawItemFor(i); if (it) out.push(it) }
    return out
  }
  const groupStarts = new Map()
  const skipIdx = new Set()
  const sc = normalizeFoldSidecarPre(sidecarObj)
  for (const [gk, g] of Object.entries(sc.groups)) {
    if (!g || String(g.eventId) !== evId) continue
    if (!Number.isInteger(g.startIndex) || !Number.isInteger(g.endIndex) || g.startIndex < 0 || g.endIndex >= cps.length) continue
    groupStarts.set(g.startIndex, g)
    for (let idx = g.startIndex; idx <= g.endIndex; idx++) skipIdx.add(idx)
    void gk
  }
  // 兼容只有 entries 没有 groups 的旧 sidecar：仍不折叠进组（安全退化），只输出原始 cp 防丢
  for (let i = 0; i < cps.length; i++) {
    if (groupStarts.has(i)) {
      const g = groupStarts.get(i)
      const gItem = {
        itemId: g.groupId,
        rawItemId: g.groupId,
        sourceId: 'S-EVENTS',
        kind: 'event-checkpoint',
        layerGroup: '事件与检查点',
        parentId: 'evt:' + evId,
        eventId: evId,
        checkpointIndex: g.startIndex,
        foldGroup: true,
        startIndex: g.startIndex,
        endIndex: g.endIndex,
        embedText: String(g.digestText || ''),
        lexicalText: String(g.digestText || '') + '\n' + (Array.isArray(g.terms) ? g.terms : []).join(' '),
        displayText: String(g.digestText || '').slice(0, 300),
        displayTitle: String(ev.name || evId) + ' · 折叠 #' + g.startIndex + '–#' + g.endIndex,
        contentHash: sha256HexPre(String(g.digestText || '')),
        status: 'current',
      }
      out.push(gItem)
      continue
    }
    if (skipIdx.has(i)) continue
    const it = rawItemFor(i)
    if (it) out.push(it)
  }
  return out
}

/**
 * 构建运行时纯字符串词法快筛索引（普通字符串数组，绝不是 item 对象、不进 itemsById、不进 allowedC2/C3）。
 * 原文 100% 来自物理 ev.checkpoints[startIndex..endIndex].text，零截断、零丢字；
 * 按 windowChars（默认 4000）分窗并在相邻窗保留 overlapChars（默认 128）重叠，防跨窗边界的报错码/短语被切断。
 */
export function buildFoldLexicalWindowsPre(ev, sidecarObj, opts = {}) {
  const cps = Array.isArray(ev && ev.checkpoints) ? ev.checkpoints : []
  const windowChars = Number.isFinite(Number(opts.windowChars)) && Number(opts.windowChars) >= 256 ? Math.floor(Number(opts.windowChars)) : FOLD_LEXICAL_TEXT_MAX_CHARS_PRE
  const overlapChars = Number.isFinite(Number(opts.overlapChars)) && Number(opts.overlapChars) >= 0 ? Math.min(Math.floor(Number(opts.overlapChars)), Math.floor(windowChars / 2)) : 128
  const sc = normalizeFoldSidecarPre(sidecarObj)
  const out = []
  const evId = String((ev && ev.id) || '')
  for (const [gk, g] of Object.entries(sc.groups)) {
    if (!g || String(g.eventId) !== evId) continue
    if (!Number.isInteger(g.startIndex) || !Number.isInteger(g.endIndex) || g.startIndex < 0 || g.endIndex >= cps.length) continue
    const full = cps.slice(g.startIndex, g.endIndex + 1).map((c) => String((c && c.text) || '')).join('\n').toLowerCase()
    const windows = []
    if (full.length === 0) { windows.push('') }
    else {
      let pos = 0
      const step = Math.max(1, windowChars - overlapChars)
      while (pos < full.length) {
        windows.push(full.slice(pos, pos + windowChars))
        if (pos + windowChars >= full.length) break
        pos += step
      }
    }
    out.push({ groupId: g.groupId || gk, startIndex: g.startIndex, endIndex: g.endIndex, windows, terms: Array.isArray(g.terms) ? g.terms : [], totalChars: full.length })
  }
  return out
}

/** 对运行时纯字符串快筛索引做 terms includes 超集快筛，返回候选 foldGroup 描述数组（不碰 itemsById）。 */
export function prefilterFoldGroupsPre(queryOrTerms, foldLexIndex) {
  const terms = (Array.isArray(queryOrTerms) ? queryOrTerms : String(queryOrTerms == null ? '' : queryOrTerms).toLowerCase().split(/[\s,，、;；。:：?!！？]+/))
    .map((t) => String(t || '').toLowerCase().trim()).filter((t) => t.length >= 1)
  const fullQuery = Array.isArray(queryOrTerms) ? terms.join(' ') : String(queryOrTerms == null ? '' : queryOrTerms).toLowerCase().trim()
  const idxList = Array.isArray(foldLexIndex) ? foldLexIndex : []
  const matched = []
  for (const fg of idxList) {
    if (!fg || !Array.isArray(fg.windows)) continue
    let hit = false
    for (const w of fg.windows) {
      if (!w) continue
      if (fullQuery.length >= 2 && w.includes(fullQuery)) { hit = true; break }
      for (const t of terms) { if (t && w.includes(t)) { hit = true; break } }
      if (hit) break
    }
    if (!hit && Array.isArray(fg.terms)) {
      const kw = fg.terms.join(' ').toLowerCase()
      if (terms.some((t) => t && kw.includes(t))) hit = true
    }
    if (hit) matched.push(fg)
  }
  return matched
}

/**
 * 两阶段词法精确定位：
 * 阶段1：纯字符串 includes 超集快筛（对完整物理原文分窗扫，100% 不漏原文存在的字面子串；无窗口数据时才退回 group.terms/digest 快筛）；
 * 阶段2：只在筛中的 fold 组 [startIndex, endIndex] 区间内用真实 lexicalScoreOf（未注入则用内置词频计分）给原始 ev.checkpoints[i] 打分，
 *        取 Top-N 真实原始 checkpointIndex（绝不拿摘要代表下标冒充所有命中下标）。
 */
export function matchFoldedCheckpointsPre(input = {}) {
  const ev = input.event
  const sidecar = normalizeFoldSidecarPre(input.sidecar)
  const query = String(input.query == null ? '' : input.query).toLowerCase().trim()
  const limit = Number.isFinite(Number(input.limit)) && Number(input.limit) > 0 ? Math.floor(Number(input.limit)) : 2
  if (!ev || !Array.isArray(ev.checkpoints) || !query) return { matched: false, reason: 'empty-query-or-event', checkpoints: [], groups: [] }
  const terms = (Array.isArray(input.terms) && input.terms.length ? input.terms : query.split(/[\s,，、;；。:：?!！？]+/)).map((t) => String(t || '').toLowerCase().trim()).filter((t) => t.length >= 1)
  const cps = ev.checkpoints
  const lexicalScoreOf = typeof input.lexicalScoreOf === 'function' ? input.lexicalScoreOf : null
  const lexIndex = Array.isArray(input.lexicalWindows) ? input.lexicalWindows : buildFoldLexicalWindowsPre(ev, sidecar, input)
  const prefilteredGroups = new Set(prefilterFoldGroupsPre(terms, lexIndex).map((g) => g.groupId))
  const vectorHitGroups = input.vectorHitGroupIds instanceof Set ? input.vectorHitGroupIds : (Array.isArray(input.vectorHitGroupIds) ? new Set(input.vectorHitGroupIds) : null)

  const groupResults = []
  const allHits = []
  for (const [gk, g] of Object.entries(sidecar.groups)) {
    if (!g || String(g.eventId) !== String(ev.id)) continue
    if (g.endIndex >= cps.length || g.startIndex > g.endIndex) continue
    const gId = g.groupId || gk
    const fastScreenHit = prefilteredGroups.has(gId)
    const vecHit = vectorHitGroups ? vectorHitGroups.has(gk) || vectorHitGroups.has(gId) : false
    if (!fastScreenHit && !vecHit) continue
    const scored = []
    for (let idx = g.startIndex; idx <= g.endIndex; idx++) {
      const cp = cps[idx]
      const textLow = String((cp && cp.text) || '').toLowerCase()
      let sc = 0
      if (lexicalScoreOf) {
        sc = Number(lexicalScoreOf({ lexicalText: textLow, displayTitle: '' }, query, terms)) || 0
      } else {
        for (const t of terms) { if (!t) continue; let p = 0, cnt = 0; while (p <= textLow.length - t.length && cnt < 20) { const k = textLow.indexOf(t, p); if (k < 0) break; cnt++; p = k + t.length } if (cnt > 0) sc += 4 * cnt }
        if (query.length >= 2 && textLow.includes(query)) sc += 1000
      }
      if (sc > 0) {
        const rec = {
          eventId: String(ev.id),
          checkpointIndex: idx,
          score: sc,
          groupId: gId,
          preview: String((cp && cp.text) || '').slice(0, 120),
        }
        if (cp && cp.idemKey) rec.idemKey = String(cp.idemKey)
        scored.push(rec)
        allHits.push(rec)
      }
    }
    scored.sort((a, b) => (b.score - a.score) || (a.checkpointIndex - b.checkpointIndex))
    groupResults.push({ groupId: gId, startIndex: g.startIndex, endIndex: g.endIndex, matchedIndices: scored.slice(0, limit).map((x) => x.checkpointIndex), top: scored.slice(0, limit) })
  }
  allHits.sort((a, b) => (b.score - a.score) || (a.checkpointIndex - b.checkpointIndex))
  const seenIdx = new Set()
  const top = []
  for (const h of allHits) { if (seenIdx.has(h.checkpointIndex)) continue; seenIdx.add(h.checkpointIndex); top.push(h); if (top.length >= limit) break }
  return { matched: top.length > 0, checkpoints: top, groups: groupResults }
}

/** 验证 sidecar 中记录的 legacyKey 与当前物理 checkpoints 完全一致（零物理漂移证明）。 */
export function verifyFoldPhysicalIntegrityPre(events, sidecarObj) {
  const sc = normalizeFoldSidecarPre(sidecarObj)
  const evMap = new Map()
  for (const ev of (Array.isArray(events) ? events : [])) if (ev && ev.id != null) evMap.set(String(ev.id), ev)
  let checked = 0, mismatches = 0, missingEvents = 0
  for (const [gk, g] of Object.entries(sc.groups)) {
    const ev = evMap.get(String(g && g.eventId))
    if (!ev || !Array.isArray(ev.checkpoints)) { missingEvents++; continue }
    if (g.endIndex >= ev.checkpoints.length) { mismatches++; continue }
    const lh = legacyKeysHashOfRangePre(ev, g.startIndex, g.endIndex)
    const th = textHashOfGroupPre(ev, g.startIndex, g.endIndex)
    checked++
    if (lh !== g.legacyKeysHash || th !== g.sourceHash) mismatches++
    void gk
  }
  return { ok: mismatches === 0 && missingEvents === 0, checkedGroups: checked, mismatches, missingEvents, totalEntries: Object.keys(sc.entries).length }
}

// ── 显式注入式 / 薄封装 sidecar 文件 IO（绝不由纯函数自动触发）──

export function foldSidecarPathPre(handoffDir) {
  return path.join(String(handoffDir || ''), FOLD_SIDECAR_FILENAME_PRE)
}

export function readFoldSidecarFilePre(filePath, io = fs) {
  try {
    if (!io.existsSync(filePath)) return { ok: true, exists: false, sidecar: createEmptyFoldSidecarPre() }
    const raw = io.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, code: 'invalid-sidecar-shape', sidecar: createEmptyFoldSidecarPre() }
    return { ok: true, exists: true, sidecar: normalizeFoldSidecarPre(parsed) }
  } catch (e) {
    return { ok: false, code: 'sidecar-read-failed', error: String((e && e.message) || e), sidecar: createEmptyFoldSidecarPre() }
  }
}

export function writeFoldSidecarAtomicPre(filePath, sidecarObj, io = fs) {
  const clean = normalizeFoldSidecarPre(sidecarObj)
  clean.schemaVersion = FOLD_SIDECAR_SCHEMA_VERSION_PRE
  const payload = JSON.stringify(clean, null, 2) + '\n'
  const tmpPath = filePath + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
  const dir = path.dirname(filePath)
  if (typeof io.mkdirSync === 'function') io.mkdirSync(dir, { recursive: true })
  try {
    if (typeof io.openSync === 'function' && typeof io.writeSync === 'function' && typeof io.fsyncSync === 'function' && typeof io.closeSync === 'function') {
      const fd = io.openSync(tmpPath, 'w')
      try { io.writeSync(fd, payload, null, 'utf8'); io.fsyncSync(fd) } finally { io.closeSync(fd) }
    } else {
      io.writeFileSync(tmpPath, payload, 'utf8')
    }
    io.renameSync(tmpPath, filePath)
    return { ok: true, bytes: Buffer.byteLength(payload, 'utf8'), filePath }
  } catch (e) {
    try { if (io.existsSync(tmpPath)) io.unlinkSync(tmpPath) } catch (_) {}
    return { ok: false, code: 'sidecar-write-failed', error: String((e && e.message) || e), filePath }
  }
}

/** 删除旁车文件本身（仅显式调用时执行；用 unlink/rm 单文件，绝不递归删目录）。 */
export function removeFoldSidecarFilePre(filePath, io = fs) {
  try {
    if (io.existsSync(filePath)) io.unlinkSync(filePath)
    return { ok: true, removed: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

// ── P1 lifecycleMode（默认 observe）与时间影子权重（S=1.0 定稿）纯函数 ──
export const LIFECYCLE_MODES_PRE = Object.freeze(['off', 'observe', 'apply'])
export const DEFAULT_LIFECYCLE_MODE_PRE = 'observe'

/**
 * 归一化逻辑折叠生命周期模式：
 * - 'off'：停写新折叠、读侧目录恢复全量原始 cp（一键回滚档）
 * - 'observe'（默认）：只计算候选、受保护引用与预计节省，不写 sidecar
 * - 'apply'：允许经人工确认/显式授权写 sidecar，并在读侧投影 fold-digest item
 * 兼容布尔开关 eventFoldEnabled：false→'off'，true→'apply'。
 */
export function normalizeLifecycleModePre(v) {
  if (v === true) return 'apply'
  if (v === false) return 'off'
  if (typeof v !== 'string') return DEFAULT_LIFECYCLE_MODE_PRE
  const t = v.trim().toLowerCase()
  return LIFECYCLE_MODES_PRE.includes(t) ? t : DEFAULT_LIFECYCLE_MODE_PRE
}

/** 按 lifecycleMode 决定读侧 readCatalog 是否投影 fold-digest（observe 默认看原始目录，便于影子对照候选节省量）。 */
export function shouldProjectFoldInCatalogPre(lifecycleMode, sidecarObj) {
  const mode = normalizeLifecycleModePre(lifecycleMode)
  if (mode === 'apply') return true
  if (mode === 'observe' && sidecarObj && sidecarObj.projectExistingSidecarInObserve === true) {
    return Boolean(sidecarObj.groups && Object.keys(sidecarObj.groups).length > 0)
  }
  return false
}

/**
 * P1 时间影子权重（FINAL-P0-SPEC §P1）：V = B × (1 + α × 2^(−d/H)) × S，S 恒为 1.0。
 * 注意：S 对 active/paused/closed/superseded/retracted 一律为 1.0 —— 不惩罚 superseded/retracted 的分数与名次，
 * 只给它们加状态警示标签（见 statusLabelForP1Pre）；d 用业务推进时间 tBiz（或 lastProgressAt）推算的天数，绝不用 updatedAt 装嫩。
 */
export function computeShadowTimeWeightPre(input = {}) {
  const baseScore = Number(input.baseScore !== undefined ? input.baseScore : (input.B !== undefined ? input.B : 0))
  const B = Number.isFinite(baseScore) ? baseScore : 0
  const alphaRaw = input.alpha !== undefined ? Number(input.alpha) : 0.15
  const alpha = Number.isFinite(alphaRaw) && alphaRaw >= 0 ? alphaRaw : 0.15
  const hRaw = input.halfLifeDays !== undefined ? Number(input.halfLifeDays) : (input.H !== undefined ? Number(input.H) : 45)
  const H = Number.isFinite(hRaw) && hRaw > 0 ? hRaw : 45
  let d = Number(input.ageDays)
  if (!Number.isFinite(d)) {
    const refAt = input.tBiz !== undefined && input.tBiz !== null ? input.tBiz : input.lastProgressAt
    const now = Number(input.now)
    d = (Number.isFinite(Number(refAt)) && Number(refAt) > 0 && Number.isFinite(now)) ? (now - Number(refAt)) / 86400000 : 0
  }
  if (!Number.isFinite(d) || d < 0) d = 0
  const S = 1.0
  const factor = (1 + alpha * Math.pow(2, -d / H)) * S
  return { value: B * factor, weight: factor, V: B * factor, S, alpha, halfLifeDays: H, ageDays: d }
}

/** P1 状态乘子 S 恒为 1.0（superseded/retracted 也不改分数名次）。 */
export function statusWeightSPre(_status) { return 1.0 }

/**
 * P1 状态标签：superseded 标「⚠已过时」与后继（无指针写「最新版未指明」），retracted 标「⚠已撤回，原判断有误，勿据此执行」。
 */
export function statusLabelForP1Pre(itemOrStatus, successorId) {
  let st = typeof itemOrStatus === 'string' ? itemOrStatus : (itemOrStatus && itemOrStatus.status)
  if (!st && itemOrStatus && typeof itemOrStatus === 'object') {
    if (itemOrStatus.retracted === true) st = 'retracted'
    else if (itemOrStatus.superseded === true) st = 'superseded'
  }
  st = String(st || '').toLowerCase()
  if (st === 'superseded') {
    const by = successorId || (itemOrStatus && typeof itemOrStatus === 'object' ? (itemOrStatus.supersededBy || itemOrStatus.superseded_by || itemOrStatus.by || itemOrStatus.nextVersionId) : '')
    return by && String(by).trim() ? '⚠已过时 → 后继 ' + String(by).trim() : '⚠已过时（最新版未指明）'
  }
  if (st === 'retracted') return '⚠已撤回，原判断有误，勿据此执行'
  return null
}
