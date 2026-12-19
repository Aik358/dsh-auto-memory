/**
 * event-semantic.js —— 任务 B：事件级语义分析只读派生层（Auto Memory 3.5 第一阶段）
 *
 * 定位（只读派生，不接入生产写入/检索/上下文链）：
 *   · 输入真实事件（与 /event-list、/event-detail 同源的 event-store 事件）；输出「事件 / 阶段」
 *     语义单元、关键词图数据、只读候选与（可选）embedding 语义空间坐标。
 *   · 零模型依赖：关键词图与词法候选只依赖纯 JS；embedding 语义层由调用方注入 `embed`
 *     （宿主 e5-small q8）。注入缺失/失败时 semantic.ready=false 并降级为 lexical 候选 ——
 *     不抛、不伪造向量、不假装就绪。
 *   · 阶段（Stage）是**派生单元**，不是事件字段：事件内按 checkpoints 顺序切分，第 i 段由
 *     检查点 goal/state/dead/next + text，以及时间窗 [c_i.at, c_{i+1}.at) 内的
 *     userPercept / agentTrace / sharedGround / commitments 条目组成。零检查点事件整事件作
 *     单段（stageOrigin:'event-fallback'）。每段都带 stageOrigin 与 sourceFields，UI 必须明示来源。
 *
 * 本模块不写事件文件：唯一写盘是 embedding 派生缓存（独立文件，opts.cachePath 由宿主显式指定）。
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs'
import path from 'node:path'

export const EVENT_SEMANTIC_VERSION = 'event_semantic_v1'

/** 全部可调旋钮集中在默认值；实验/测试可用 opts 覆盖同名键。 */
export const EVENT_SEMANTIC_DEFAULTS = Object.freeze({
  textMax: 1100,
  previewMax: 150,
  /** 全局关键词节点上限 + 每单元在图中保留的关键词条数 */
  maxKeywords: 40,
  maxKeywordsPerUnit: 6,
  /** 每单元返回给 UI 的关键词依据条数 */
  keywordsPerUnit: 10,
  /** 关键词共现 PMI 边上限 */
  maxCooccurEdges: 36,
  topCandidates: 6,
  fusionDense: 0.7,
  fusionLexical: 0.3,
  /** 融合分阈值（真实事件上按实验标定；见 docs/event-semantic/EXPERIMENT.md） */
  minFusedScore: 0.72,
  minLexicalScore: 0.04,
  cacheMaxEntries: 2048,
})

const CJK_RUN_RE = /[\u3400-\u9fff]+/g
const LATIN_RE = /[a-z][a-z0-9_+#.-]*/g
const CJK_STOP_CHARS = new Set('的了是在我有和就不人都一上也很有到说要去你会着看好这那与及或为对中等把被让给从向于之其并而但')
const EN_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'had', 'not',
  'but', 'you', 'your', 'all', 'any', 'can', 'will', 'into', 'over', 'then', 'than', 'also', 'out', 'off',
  'its', 'they', 'them', 'their', 'there', 'here', 'when', 'what', 'which', 'who', 'how', 'why', 'use',
  'used', 'using', 'via', 'per', 'one', 'two', 'our', 'his', 'her', 'she', 'him', 'been', 'being', 'such',
  'only', 'more', 'most', 'some', 'each', 'other', 'about', 'after', 'before', 'should', 'would', 'could',
])

// ───────────────────────── 数值小工具 ─────────────────────────

/** 数值小工具：统一四位小数，保证 artifact 与测试逐值可比。 */
function round(v, d = 4) {
  const p = 10 ** d
  return Math.round((Number(v) || 0) * p) / p
}
function clipText(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  if (!max || t.length <= max) return t
  return t.slice(0, Math.max(0, max - 1)) + '…'
}
function finiteOpt(v) {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
function leftCmp(a, b) {
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}
function sha256Hex(s) {
  return createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex')
}

// ───────────────────────── 1) 语义单元：事件 + 派生阶段 ─────────────────────────

function pushField(out, fieldPath, text, max) {
  const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  if (!t) return
  out.push({ path: fieldPath, text: clipText(t, max) })
}

function eventTime(ev) {
  for (const k of ['startMs', 'createdAt', 'updatedAt', 'endMs']) {
    const n = Number(ev && ev[k])
    if (Number.isFinite(n) && n > 0) return n
  }
  return 0
}

function eventFields(ev, max) {
  const out = []
  pushField(out, 'name', ev.name, max)
  pushField(out, 'summary', ev.summary, max)
  const sec = ev.sections && typeof ev.sections === 'object' ? ev.sections : {}
  for (const k of ['goal', 'doing', 'deadend', 'next']) pushField(out, 'sections.' + k, sec[k], max)
  pushField(out, 'rationale', ev.rationale, max)
  if (typeof ev.outcome === 'string') pushField(out, 'outcome', ev.outcome, max)
  else if (ev.outcome && typeof ev.outcome === 'object') pushField(out, 'outcome', ev.outcome.text || ev.outcome.summary || '', max)
  if (Array.isArray(ev.outcomes)) {
    ev.outcomes.forEach((o, i) => {
      const t = typeof o === 'string' ? o : (o && (o.text || o.summary || o.title)) || ''
      pushField(out, 'outcomes[' + i + ']', t, max)
    })
  }
  if (Array.isArray(ev.constraints)) {
    ev.constraints.forEach((c, i) => {
      const t = typeof c === 'string' ? c : (c && (c.text || c.constraint || c.rule)) || ''
      pushField(out, 'constraints[' + i + ']', t, max)
    })
  }
  if (ev.status === 'paused' && ev.pausedReason) pushField(out, 'pausedReason', ev.pausedReason, max)
  return out
}

/** 检查点时间窗内的解释层（percept/trace/sharedGround/commitments）；真实数据多为空，为空即无字段。 */
function stageWindowFields(out, ev, start, end, max) {
  const lists = [
    ['userPercept', ['text']],
    ['agentTrace', ['action', 'result']],
    ['sharedGround', ['claim', 'correction']],
    ['commitments', ['promise', 'boundary']],
  ]
  for (const [listKey, props] of lists) {
    const arr = Array.isArray(ev[listKey]) ? ev[listKey] : []
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i]
      if (!item || typeof item !== 'object') continue
      const t = Number(item.at)
      if (!Number.isFinite(t) || t < start || (end != null && t >= end)) continue
      for (const p of props) pushField(out, listKey + '[' + i + '].' + p, item[p], max)
    }
  }
}

function stageFields(ev, ck, ckIndex, start, end, max) {
  const out = []
  for (const k of ['goal', 'state', 'dead', 'next']) pushField(out, 'checkpoints[' + ckIndex + '].' + k, ck[k], max)
  pushField(out, 'checkpoints[' + ckIndex + '].text', ck.text, max)
  stageWindowFields(out, ev, start, end, max)
  return out
}

function stageTitle(ck, n) {
  const hint = String(ck.goal || ck.next || ck.state || ck.dead || ck.text || '').replace(/\s+/g, ' ').trim()
  return hint ? ('阶段 ' + n + ' · ' + clipText(hint, 16)) : ('阶段 ' + n)
}

function timeInRange(t, fromMs, toMs) {
  if (fromMs != null && t < fromMs) return false
  if (toMs != null && t > toMs) return false
  return true
}

function makeUnit(input, textMax) {
  const parts = []
  let total = 0
  for (const f of input.fields) {
    if (total >= textMax) break
    parts.push(f.text)
    total += f.text.length + 1
  }
  const text = clipText(parts.join('；'), textMax)
  return {
    id: input.id,
    kind: input.kind,
    eventId: input.eventId,
    eventName: input.eventName,
    stageIndex: input.stageIndex,
    title: input.title,
    at: Number(input.at) || 0,
    status: input.status || '',
    stageOrigin: input.stageOrigin || '',
    fields: input.fields,
    sourceFields: input.fields.map((f) => f.path),
    text,
    textHash: sha256Hex(text).slice(0, 16),
  }
}

/**
 * 从真实事件数组派生语义单元（纯函数，不读写磁盘）。
 * 时间范围：事件按事件时间（startMs → createdAt → updatedAt → endMs）过滤；阶段按检查点时间过滤。
 * @param {Array} events event-store 的 events 数组（原始事件对象，不做展示投影）
 * @returns {{units:Array, totalEvents:number}}
 */
export function buildSemanticUnits(events, opts = {}) {
  const cfg = Object.assign({}, EVENT_SEMANTIC_DEFAULTS, opts)
  const textMax = Math.min(1200, Math.max(200, Number(cfg.textMax) || EVENT_SEMANTIC_DEFAULTS.textMax))
  const fromMs = finiteOpt(opts.fromMs)
  const toMs = finiteOpt(opts.toMs)
  const list = Array.isArray(events) ? events : []
  const units = []
  let totalEvents = 0
  for (const ev of list) {
    if (!ev || typeof ev !== 'object' || !ev.id) continue
    totalEvents++
    const eventId = String(ev.id)
    const name = String(ev.name == null ? '' : ev.name).replace(/\s+/g, ' ').trim() || eventId
    const status = String(ev.status || '')
    const at = eventTime(ev)
    const inRange = timeInRange(at, fromMs, toMs)
    if (inRange) {
      units.push(makeUnit(
        { id: eventId, kind: 'event', eventId, eventName: name, stageIndex: null, title: name, at, status, stageOrigin: '', fields: eventFields(ev, textMax) },
        textMax,
      ))
    }
    const cks = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    const valid = []
    cks.forEach((c, i) => { if (c && typeof c === 'object') valid.push({ c, i }) })
    if (!valid.length) {
      // 零检查点：整事件作单段（标 event-fallback，来源字段仍取自 sections）
      if (inRange) {
        const sec = ev.sections && typeof ev.sections === 'object' ? ev.sections : {}
        const fields = []
        for (const k of ['goal', 'doing', 'deadend', 'next']) pushField(fields, 'sections.' + k, sec[k], textMax)
        if (!fields.length) pushField(fields, 'name', ev.name, textMax)
        units.push(makeUnit(
          { id: eventId + '#s1', kind: 'stage', eventId, eventName: name, stageIndex: 1, title: '整事件（无检查点）', at, status, stageOrigin: 'event-fallback', fields },
          textMax,
        ))
      }
      continue
    }
    valid.forEach((v, vi) => {
      const ckAt = Number(v.c.at)
      const sAt = Number.isFinite(ckAt) && ckAt > 0 ? ckAt : at
      if (!timeInRange(sAt, fromMs, toMs)) return
      let end = null
      for (let k = vi + 1; k < valid.length; k++) {
        const nAt = Number(valid[k].c.at)
        if (Number.isFinite(nAt) && nAt > 0) { end = nAt; break }
      }
      const fields = stageFields(ev, v.c, v.i, sAt, end, textMax)
      if (!fields.length) pushField(fields, 'name', name, textMax)
      units.push(makeUnit(
        { id: eventId + '#s' + (vi + 1), kind: 'stage', eventId, eventName: name, stageIndex: vi + 1, title: stageTitle(v.c, vi + 1), at: sAt, status, stageOrigin: 'checkpoints', fields },
        textMax,
      ))
    })
  }
  return { units, totalEvents }
}

// ───────────────────────── 2) 词法：分词 + TF-IDF ─────────────────────────

/** 中英混合分词：拉丁词（小写、≥2 字符、去英文停用词）+ 中文二元词（去停用字组合）。 */
export function tokenizeText(text) {
  const s = String(text == null ? '' : text).toLowerCase()
  const counts = new Map()
  const add = (t) => { counts.set(t, (counts.get(t) || 0) + 1) }
  const latin = s.match(LATIN_RE) || []
  for (let w of latin) {
    w = w.replace(/[.\-_+#]+$/g, '')
    if (w.length < 2 || EN_STOP.has(w)) continue
    add(w)
  }
  const runs = s.match(CJK_RUN_RE) || []
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i++) {
      const a = run[i]
      const b = run[i + 1]
      if (CJK_STOP_CHARS.has(a) || CJK_STOP_CHARS.has(b)) continue
      add(a + b)
    }
  }
  return counts
}

/**
 * 构建语料级词法模型：每单元 TF-IDF 归一向量 + 字段出处 + 全局权重。
 * 字段出处按字段分别分词汇总，因此每个词能回答「出现在哪个字段」。
 * 权重：w = (1 + ln(count)) * (ln((1+N)/(1+df)) + 1)，单元内 L2 归一。
 */
export function buildLexicalModel(units) {
  const list = Array.isArray(units) ? units : []
  const N = list.length
  const df = new Map()
  const raw = new Map()
  for (const u of list) {
    const agg = new Map()
    for (const f of u.fields) {
      const c = tokenizeText(f.text)
      for (const [t, n] of c) {
        let e = agg.get(t)
        if (!e) { e = { count: 0, fields: new Set() }; agg.set(t, e) }
        e.count += n
        e.fields.add(f.path)
      }
    }
    raw.set(u.id, agg)
    for (const t of agg.keys()) df.set(t, (df.get(t) || 0) + 1)
  }
  const idfOf = (t) => Math.log((1 + N) / (1 + (df.get(t) || 0))) + 1
  const byUnit = new Map()
  const global = new Map()
  for (const u of list) {
    const agg = raw.get(u.id) || new Map()
    const terms = new Map()
    let norm2 = 0
    for (const [t, e] of agg) {
      const w = (1 + Math.log(e.count)) * idfOf(t)
      terms.set(t, { term: t, count: e.count, weight: w, fields: Array.from(e.fields) })
      norm2 += w * w
    }
    const norm = Math.sqrt(norm2) || 1
    const normTerms = new Map()
    for (const [t, e] of terms) {
      const w = e.weight / norm
      normTerms.set(t, { term: t, count: e.count, weight: w, fields: e.fields })
      global.set(t, (global.get(t) || 0) + w)
    }
    byUnit.set(u.id, normTerms)
  }
  function topTerms(unitId, k) {
    const m = byUnit.get(unitId)
    if (!m) return []
    return Array.from(m.values())
      .sort((a, b) => (b.weight - a.weight) || leftCmp(a.term, b.term))
      .slice(0, Math.max(0, k | 0))
  }
  return { N, df, byUnit, vectors: byUnit, global, topTerms }
}

function cosineSparse(a, b) {
  if (!a || !b || !a.size || !b.size) return 0
  let dot = 0
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  for (const [t, e] of small) {
    const o = big.get(t)
    if (o) dot += e.weight * o.weight
  }
  return dot
}

// ───────────────────────── 3) 关键词图数据（节点 + 单元/PMI 边） ─────────────────────────

/**
 * 关键词图（数据层；客户端按选中单元渲染聚焦子图）：
 *   · keywords：全局 TF-IDF 权重最高的关键词节点（含 df）。
 *   · byUnit：每单元 top 关键词依据（含字段出处）—— 解释「为什么相关」的原子证据。
 *   · edges：单元↔关键词（TF-IDF 归一权重）+ 关键词共现 PMI（同单元 top 词共现计数，只留正 PMI）。
 */
export function buildKeywordGraph(units, lex, opts = {}) {
  const cfg = Object.assign({}, EVENT_SEMANTIC_DEFAULTS, opts)
  const list = Array.isArray(units) ? units : []
  const maxK = Math.max(4, Math.min(64, Number(cfg.maxKeywords) || EVENT_SEMANTIC_DEFAULTS.maxKeywords))
  const entries = Array.from(lex.global.entries()).sort((a, b) => (b[1] - a[1]) || leftCmp(a[0], b[0]))
  const kwTerms = entries.slice(0, maxK).map((e) => e[0])
  const kwSet = new Set(kwTerms)
  const keywords = kwTerms.map((term) => ({
    id: 'kw:' + term,
    term,
    weight: round(lex.global.get(term) || 0, 4),
    df: lex.df.get(term) || 0,
  }))
  const perUnit = Math.max(1, Math.min(20, Number(cfg.keywordsPerUnit) || EVENT_SEMANTIC_DEFAULTS.keywordsPerUnit))
  const byUnit = {}
  for (const u of list) {
    byUnit[u.id] = lex.topTerms(u.id, perUnit).map((t) => ({
      term: t.term,
      weight: round(t.weight, 4),
      count: t.count,
      fields: t.fields.slice(0, 4),
    }))
  }
  const edges = []
  const keywordSlot = Math.max(1, Number(cfg.maxKeywordsPerUnit) || EVENT_SEMANTIC_DEFAULTS.maxKeywordsPerUnit)
  const slotTerms = new Map()
  for (const u of list) {
    const top = lex.topTerms(u.id, keywordSlot + 4).filter((t) => kwSet.has(t.term))
    slotTerms.set(u.id, top.map((t) => t.term))
    const used = top.slice(0, keywordSlot)
    if (!used.length) continue
    const localMax = used[0].weight || 1
    for (const t of used) edges.push({ from: u.id, to: 'kw:' + t.term, kind: 'rel', weight: round(t.weight / localMax, 4) })
  }
  // 共现 PMI：p(a,b)/(p(a)p(b)) 的 log；分母用「进入关键词点的单元数」做平滑
  const cnt = new Map()
  for (const terms of slotTerms.values()) for (const t of terms) cnt.set(t, (cnt.get(t) || 0) + 1)
  const pairCnt = new Map()
  for (const terms of slotTerms.values()) {
    for (let i = 0; i < terms.length; i++) {
      for (let j = i + 1; j < terms.length; j++) {
        const a = terms[i]
        const b = terms[j]
        const key = a < b ? a + '\u0000' + b : b + '\u0000' + a
        pairCnt.set(key, (pairCnt.get(key) || 0) + 1)
      }
    }
  }
  const N = list.length || 1
  const pmiRows = []
  for (const [key, cab] of pairCnt) {
    const parts = key.split('\u0000')
    const ca = cnt.get(parts[0]) || 0
    const cb = cnt.get(parts[1]) || 0
    const pmi = Math.log((cab * N) / Math.max(1, ca * cb))
    if (pmi > 0) pmiRows.push({ a: parts[0], b: parts[1], pmi: round(pmi, 4), co: cab })
  }
  pmiRows.sort((x, y) => (y.pmi - x.pmi) || (y.co - x.co) || leftCmp(x.a + x.b, y.a + y.b))
  const maxEdges = Math.max(0, Number(cfg.maxCooccurEdges) || EVENT_SEMANTIC_DEFAULTS.maxCooccurEdges)
  const pmiTop = pmiRows.slice(0, maxEdges)
  const maxPmi = pmiTop.length ? pmiTop[0].pmi : 1
  for (const r of pmiTop) {
    edges.push({ from: 'kw:' + r.a, to: 'kw:' + r.b, kind: 'pmi', weight: round(r.pmi / maxPmi, 4), pmi: r.pmi, co: r.co })
  }
  return { keywords, byUnit, edges, pmi: { pairs: pmiRows.length, kept: pmiTop.length } }
}

// ───────────────────────── 4) 只读候选：词法 + 语义融合 ─────────────────────────

function sharedTerms(lex, aId, bId, max) {
  const a = lex.byUnit.get(aId)
  const b = lex.byUnit.get(bId)
  if (!a || !b) return []
  const top = lex.topTerms(aId, 12)
  const out = []
  for (const t of top) {
    const o = b.get(t.term)
    if (!o) continue
    out.push({ term: t.term, weight: round(Math.min(t.weight, o.weight), 4), fields: t.fields.slice(0, 3) })
  }
  out.sort((x, y) => (y.weight - x.weight) || leftCmp(x.term, y.term))
  return out.slice(0, Math.max(1, max))
}

function cosineDense(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let d = 0
  for (let i = 0; i < a.length; i++) d += (Number(a[i]) || 0) * (Number(b[i]) || 0)
  return d
}

/**
 * 候选生成：每个单元的只读候选（默认 top 6）。
 * 语义层就绪：score = 0.7 * denseCosine + 0.3 * lexicalCosine（沿用 semantic-js.js D6_FUSION_WEIGHTS_PRE_V1 口径）；
 * 语义层未就绪：mode='lexical'，score = lexicalCosine，只保留词法依据，不伪造语义分。
 */
export function buildCandidates(units, lex, vectors, opts = {}) {
  const cfg = Object.assign({}, EVENT_SEMANTIC_DEFAULTS, opts)
  const list = Array.isArray(units) ? units : []
  const hasDense = !!(vectors && typeof vectors === 'object')
  const mode = hasDense ? 'fused' : 'lexical'
  const topK = Math.max(1, Math.min(20, Number(cfg.topCandidates) || EVENT_SEMANTIC_DEFAULTS.topCandidates))
  const minFused = finiteOpt(cfg.minFusedScore)
  const minLexical = finiteOpt(cfg.minLexicalScore)
  const byUnit = {}
  let totalCandidates = 0
  for (const u of list) {
    const cands = []
    for (const v of list) {
      if (v.id === u.id) continue
      const lexical = cosineSparse(lex.vectors.get(u.id), lex.vectors.get(v.id))
      let dense = null
      if (hasDense) {
        const a = vectors[u.id]
        const b = vectors[v.id]
        if (a && b && a.length === b.length) dense = cosineDense(a, b)
      }
      const score = dense == null ? lexical : cfg.fusionDense * dense + cfg.fusionLexical * lexical
      const threshold = dense == null ? (minLexical == null ? 0 : minLexical) : (minFused == null ? 0 : minFused)
      if (score < threshold) continue
      cands.push({
        unitId: v.id,
        kind: v.kind,
        eventId: v.eventId,
        eventName: v.eventName,
        title: v.title,
        stageIndex: v.stageIndex,
        at: v.at,
        score: round(score, 4),
        dense: dense == null ? null : round(dense, 4),
        lexical: round(lexical, 4),
        sameEvent: v.eventId === u.eventId,
        identicalText: v.textHash === u.textHash,
        shared: sharedTerms(lex, u.id, v.id, 5),
        source: {
          eventId: v.eventId,
          stageIndex: v.stageIndex,
          stageOrigin: v.stageOrigin,
          fields: v.sourceFields.slice(0, 6),
        },
      })
    }
    cands.sort((a, b) => (b.score - a.score) || leftCmp(a.unitId, b.unitId))
    const top = cands.slice(0, topK)
    byUnit[u.id] = top
    totalCandidates += top.length
  }
  return {
    mode,
    thresholds: {
      fusionDense: cfg.fusionDense,
      fusionLexical: cfg.fusionLexical,
      minFusedScore: minFused,
      minLexicalScore: minLexical,
      topCandidates: topK,
    },
    totalCandidates,
    byUnit,
  }
}

// ───────────────────────── 5) embedding 语义空间投影（确定性 PCA，2D 仅展示） ─────────────────────────

function normalizeVec(v) {
  let n = 0
  for (let i = 0; i < v.length; i++) n += v[i] * v[i]
  n = Math.sqrt(n)
  if (!(n > 0)) return 0
  for (let i = 0; i < v.length; i++) v[i] /= n
  return n
}

/**
 * 把高维单位向量投影到 2D（幂迭代求前两主成分；坐标仅用于展示，相似度一律用原始向量余弦）。
 * 空/单条/常量向量均有确定性退化布局，不抛。
 */
export function projectVectors2D(vectors) {
  const ids = Object.keys(vectors || {}).sort(leftCmp)
  const out = {}
  const n = ids.length
  if (!n) return out
  const first = vectors[ids[0]]
  const dim = first && first.length ? first.length : 0
  if (n === 1 || dim === 0) {
    for (let i = 0; i < n; i++) out[ids[i]] = [0, 0]
    return out
  }
  const rows = ids.map((id) => Float64Array.from(vectors[id] || [], (x) => Number(x) || 0))
  const mean = new Float64Array(dim)
  for (const r of rows) for (let j = 0; j < dim; j++) mean[j] += r[j] / n
  const centered = rows.map((r) => {
    const c = new Float64Array(dim)
    for (let j = 0; j < dim; j++) c[j] = (r[j] || 0) - mean[j]
    return c
  })
  const power = (src) => {
    const v = new Float64Array(dim)
    for (let j = 0; j < dim; j++) v[j] = Math.sin((j + 1) * 12.9898) + 0.5 * Math.cos((j + 1) * 4.1414)
    if (!normalizeVec(v)) return { v, proj: src.map(() => 0), maxProj: 0 }
    for (let it = 0; it < 48; it++) {
      const w = new Float64Array(dim)
      for (const r of src) {
        let dot = 0
        for (let j = 0; j < dim; j++) dot += r[j] * v[j]
        for (let j = 0; j < dim; j++) w[j] += dot * r[j]
      }
      if (!normalizeVec(w)) break
      let dir = 0
      for (let j = 0; j < dim; j++) dir += w[j] * v[j]
      if (dir < 0) for (let j = 0; j < dim; j++) w[j] = -w[j]
      for (let j = 0; j < dim; j++) v[j] = w[j]
    }
    let maxProj = 0
    const proj = src.map((r) => {
      let dot = 0
      for (let j = 0; j < dim; j++) dot += r[j] * v[j]
      if (Math.abs(dot) > maxProj) maxProj = Math.abs(dot)
      return dot
    })
    return { v, proj, maxProj }
  }
  const p1 = power(centered)
  if (p1.maxProj === 0) {
    for (let i = 0; i < n; i++) {
      const ang = (2 * Math.PI * i) / n
      out[ids[i]] = [round(Math.cos(ang) * 0.85, 4), round(Math.sin(ang) * 0.85, 4)]
    }
    return out
  }
  const defl = centered.map((r, i) => {
    const c = new Float64Array(dim)
    const p = p1.proj[i]
    for (let j = 0; j < dim; j++) c[j] = r[j] - p * p1.v[j]
    return c
  })
  const p2 = power(defl)
  const m1 = p1.maxProj || 1
  const m2 = p2.maxProj || 1
  for (let i = 0; i < n; i++) {
    out[ids[i]] = [round(p1.proj[i] / m1, 4), p2.maxProj === 0 ? 0 : round(p2.proj[i] / m2, 4)]
  }
  return out
}

// ───────────────────────── 6) 只读派生缓存（独立文件，不写事件库） ─────────────────────────

export function embeddingKey(model, text) {
  return sha256Hex(String(model || '') + '\n' + String(text == null ? '' : text))
}

export function loadEmbeddingCache(filePath) {
  const empty = { version: EVENT_SEMANTIC_VERSION, model: '', entries: {} }
  if (!filePath) return empty
  try {
    const o = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!o || o.version !== EVENT_SEMANTIC_VERSION || !o.entries || typeof o.entries !== 'object' || Array.isArray(o.entries)) return empty
    return { version: o.version, model: String(o.model || ''), entries: o.entries }
  } catch (_) {
    return empty
  }
}

export function saveEmbeddingCache(filePath, cache) {
  if (!filePath || !cache || typeof cache !== 'object') return false
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now()
  try {
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(tmp, JSON.stringify(cache), 'utf8')
    renameSync(tmp, filePath)
    return true
  } catch (_) {
    try { unlinkSync(tmp) } catch (_e) { /* ignore */ }
    return false
  }
}

/**
 * 嵌入单元文本：按 hash 复用缓存（同输入必同向量），只对未见过的文本调用 embed（一次批量）。
 * 缓存写入只落 opts.cachePath（独立派生文件）；不传时仅内存生效。
 */
export async function embedUnitsWithCache(units, opts = {}) {
  if (typeof opts.embed !== 'function') throw new Error('embed-unavailable')
  const list = Array.isArray(units) ? units : []
  const model = String(opts.model || '')
  const cache = opts.cache && typeof opts.cache === 'object' ? opts.cache : loadEmbeddingCache(opts.cachePath)
  if (cache.version !== EVENT_SEMANTIC_VERSION) { cache.version = EVENT_SEMANTIC_VERSION; cache.entries = {} }
  if (!cache.entries || typeof cache.entries !== 'object') cache.entries = {}
  if (model && cache.model !== model) { cache.model = model; cache.entries = {} }
  const unitKeys = new Map()
  const pending = new Map()
  let unitHits = 0
  for (const u of list) {
    const key = embeddingKey(model, u.text)
    unitKeys.set(u.id, key)
    const hit = cache.entries[key]
    if (hit && Array.isArray(hit.v) && hit.v.length > 0 && hit.v.every((x) => Number.isFinite(Number(x)))) { unitHits++; continue }
    if (!pending.has(key)) pending.set(key, u.text)
  }
  const missList = Array.from(pending.entries())
  const t0 = Date.now()
  if (missList.length) {
    const vecs = await opts.embed(missList.map((m) => m[1]))
    if (!Array.isArray(vecs) || vecs.length !== missList.length) {
      throw new Error('embed returned ' + (Array.isArray(vecs) ? vecs.length : 'non-array') + ' vectors for ' + missList.length + ' texts')
    }
    for (let i = 0; i < missList.length; i++) {
      const raw = vecs[i]
      if (!raw || typeof raw.length !== 'number' || !raw.length) throw new Error('embed produced invalid vector at index ' + i)
      const arr = Array.from(raw, (x) => round(Number(x), 6))
      cache.entries[missList[i][0]] = { v: arr, at: Date.now() }
    }
  }
  const embedMs = Date.now() - t0
  const maxEntries = Math.max(16, Number(opts.cacheMaxEntries) || EVENT_SEMANTIC_DEFAULTS.cacheMaxEntries)
  const keys = Object.keys(cache.entries)
  let pruned = 0
  if (keys.length > maxEntries) {
    keys.sort((a, b) => (Number(cache.entries[b].at) || 0) - (Number(cache.entries[a].at) || 0))
    for (const k of keys.slice(maxEntries)) { delete cache.entries[k]; pruned++ }
  }
  let wrote = false
  if (missList.length && opts.cachePath) wrote = saveEmbeddingCache(opts.cachePath, cache)
  const vectors = {}
  for (const u of list) {
    const e = cache.entries[unitKeys.get(u.id)]
    if (e) vectors[u.id] = e.v
  }
  return {
    vectors,
    stats: {
      total: list.length,
      unique: unitKeys.size,
      hits: unitHits,
      misses: missList.length,
      embedded: missList.length,
      embedMs,
      wrote,
      pruned,
      cacheSize: Object.keys(cache.entries).length,
    },
  }
}

// ───────────────────────── 7) 汇总（只读视图载荷） ─────────────────────────

function publicUnit(u, previewMax) {
  return {
    id: u.id,
    kind: u.kind,
    eventId: u.eventId,
    eventName: u.eventName,
    stageIndex: u.stageIndex,
    title: u.title,
    at: u.at,
    status: u.status,
    stageOrigin: u.stageOrigin,
    sourceFields: u.sourceFields.slice(0, 12),
    fieldCount: u.fields.length,
    preview: clipText(u.fields.map((f) => f.text).join(' · '), previewMax),
    textHash: u.textHash,
  }
}

/**
 * 构建语义分析页签的完整只读载荷。
 * opts: { fromMs, toMs, embed?: (texts)=>Promise<number[][]>, cachePath?, model?, semanticReady?, semanticReason? }
 */
export async function buildEventSemanticPayload(events, opts = {}) {
  const t0 = Date.now()
  const cfg = Object.assign({}, EVENT_SEMANTIC_DEFAULTS, opts)
  const fromMs = finiteOpt(opts.fromMs)
  const toMs = finiteOpt(opts.toMs)
  const { units, totalEvents } = buildSemanticUnits(events, { fromMs, toMs, textMax: cfg.textMax })
  const lex = buildLexicalModel(units)
  const graph = buildKeywordGraph(units, lex, cfg)
  const model = String(opts.model || '')
  let vectors = null
  let semantic = {
    ready: units.length ? false : opts.semanticReady === true,
    degraded: false,
    reason: units.length ? '' : (opts.semanticReady === true ? '' : String(opts.semanticReason || '')),
    model,
    hits: 0,
    misses: 0,
    embedMs: 0,
    cacheWrote: false,
  }
  if (units.length && typeof opts.embed === 'function') {
    try {
      const r = await embedUnitsWithCache(units, {
        embed: opts.embed, cachePath: opts.cachePath, model, cacheMaxEntries: cfg.cacheMaxEntries,
      })
      vectors = r.vectors
      semantic = {
        ready: true, degraded: false, reason: '', model,
        hits: r.stats.hits, misses: r.stats.misses, embedMs: r.stats.embedMs, cacheWrote: !!r.stats.wrote,
      }
    } catch (e) {
      semantic = {
        ready: false, degraded: true, reason: clipText(String((e && e.message) || e), 160), model,
        hits: 0, misses: 0, embedMs: 0, cacheWrote: false,
      }
    }
  } else if (units.length) {
    semantic.degraded = true
    semantic.reason = clipText(String(opts.semanticReason || 'semantic engine unavailable'), 160)
  }
  const candidates = buildCandidates(units, lex, vectors, cfg)
  let space = { ready: false, dims: 0, coords: null }
  if (vectors) {
    const firstId = Object.keys(vectors)[0]
    space = { ready: true, dims: firstId ? vectors[firstId].length : 0, coords: projectVectors2D(vectors) }
  }
  return {
    ok: true,
    version: EVENT_SEMANTIC_VERSION,
    readonly: true,
    generatedAt: Date.now(),
    range: { fromMs, toMs },
    totalEvents,
    totalUnits: units.length,
    units: units.map((u) => publicUnit(u, cfg.previewMax)),
    graph,
    space,
    candidates,
    semantic,
    elapsedMs: Date.now() - t0,
  }
}
