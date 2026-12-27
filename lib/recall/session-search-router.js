// Unified pre-module session search & conversation window router (pure ESM, zero side effects on injection).
// Never calls host sessionQuery.searchSessions (legacy slow path). Only uses local session-transcript
// and/or official ctx.sessionSearch via createSessionSearchAdapterPre.

import { searchSessionTranscript, readSessionWindow, verifyOriginWindowSafePre } from '../session-transcript.js'
import { createSessionSearchAdapterPre } from './session-search-adapter.js'

export { verifyOriginWindowSafePre }

const CJK_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u

function clampInt(v, def, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function stripSessionPrefix(id) {
  return typeof id === 'string' ? id.replace(/^session-/i, '') : ''
}

function sameSessionId(a, b) {
  return Boolean(a && b) && (a === b || stripSessionPrefix(a) === stripSessionPrefix(b))
}

// Classify query shape for auto routing:
// - rare identifier / version / code token -> official index first (fast, cross-session scope)
// - recent verbatim phrasing (CJK sentence-like or match=quote) -> local recent transcript first
export function classifySessionQueryPre(query, match = 'search') {
  if (match === 'quote') return 'quote-local'
  const q = String(query || '').trim()
  if (!q) return 'empty'
  // Version strings, dotted/underscored identifiers, paths, hex hashes, camelCase identifiers
  const hasVersion = /\bv?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?\b/.test(q)
  const hasCodeIdent = /\b[a-zA-Z][a-zA-Z0-9]*(?:[_./-][a-zA-Z0-9]+)+\b/.test(q) || /\b[a-z]+[A-Z][A-Za-z0-9]*\b/.test(q)
  const hasHexHash = /\b[0-9a-f]{10,64}\b/i.test(q)
  if (hasVersion || hasCodeIdent || hasHexHash) return 'rare-identifier-official-first'
  // Short ASCII token (>=3 chars) or mixed identifier-ish keyword -> official index is strong
  if (/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{2,63}$/.test(q)) return 'rare-identifier-official-first'
  const tokens = q.split(/\s+/).filter(Boolean)
  const allShortCjk = tokens.every(t => CJK_RE.test(t) && Array.from(t).length <= 6)
  if (allShortCjk) return 'recent-verbatim-local-first'
  // Longer natural phrase (>=12 chars) reads like a recent verbatim quote
  if (Array.from(q).length >= 12) return 'recent-verbatim-local-first'
  return 'rare-identifier-official-first'
}

function normalizeLocalHit(it) {
  if (!it || typeof it !== 'object' || !it.sessionId) return null
  return {
    sessionId: String(it.sessionId),
    seq: Number.isInteger(it.seq) ? it.seq : null,
    time: typeof it.time === 'number' ? it.time : (typeof it.createdAt === 'number' ? it.createdAt : null),
    snippet: String(it.excerpt || it.text || ''),
    text: typeof it.text === 'string' ? it.text : undefined,
    role: it.role,
    cwd: it.cwd || it.workspaceCwd,
    surface: it.surface,
    engine: 'local',
    coordKind: 'self',
    ...(typeof it.score === 'number' ? { score: it.score } : {}),
  }
}

function normalizeOfficialItem(it, sessionIdOverride) {
  if (!it || typeof it !== 'object' || !it.sessionId) return null
  return {
    sessionId: sessionIdOverride ? String(sessionIdOverride) : String(it.sessionId),
    ...(it.ownerSessionId ? { ownerSessionId: it.ownerSessionId } : {}),
    seq: Number.isInteger(it.seq) ? it.seq : null,
    time: typeof it.time === 'number' ? it.time : null,
    snippet: String(it.snippet || ''),
    engine: 'official',
    coordKind: it.coordKind || 'candidate',
    hitTerms: Array.isArray(it.hitTerms) ? it.hitTerms : [],
    ...(it.field ? { field: it.field } : {}),
    ...(it.cwd ? { cwd: it.cwd } : {}),
    ...(typeof it.score === 'number' ? { score: it.score } : {}),
  }
}

// Merge official + local hits, dedupe by sessionId (+ seq/snippet for local multiple hits), tag engine.
function mergeUnifiedHits(officialItems, localHits, limit) {
  const out = []
  const seenKeys = new Set()
  const bySessionSeq = new Map()
  const pushItem = (item) => {
    if (!item) return
    const seqPart = item.seq == null ? '' : String(item.seq)
    const k1 = item.sessionId + '\0' + seqPart
    const k2 = item.sessionId + '\0' + item.snippet
    if (seenKeys.has(k1) || (item.snippet && seenKeys.has(k2))) return
    seenKeys.add(k1)
    if (item.snippet) seenKeys.add(k2)
    out.push(item)
  }
  for (const o of officialItems) {
    if (o && typeof o === 'object') {
      // Cross-session official returns 1 candidate per session; pair with same-session local hit if present.
      const localMatch = localHits.find(l => sameSessionId(l.sessionId, o.sessionId))
      if (localMatch) {
        const merged = { ...localMatch, engine: 'merged', officialSeq: o.seq, officialSnippet: o.snippet, coordKind: localMatch.seq === o.seq || o.seq == null ? localMatch.coordKind : localMatch.coordKind }
        pushItem(merged)
        bySessionSeq.set(o.sessionId, merged)
        continue
      }
    }
    pushItem(normalizeOfficialItem(o))
  }
  for (const l of localHits) {
    if (bySessionSeq.has(l.sessionId)) continue
    pushItem(l)
  }
  return out.slice(0, limit)
}

export async function searchSessionUnifiedPre(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const query = String(o.query == null ? '' : o.query)
  const cwd = typeof o.cwd === 'string' ? o.cwd : ''
  const limit = clampInt(o.limit, 8, 1, 50)
  const officialLimit = clampInt(o.officialLimit, limit, 1, 50)
  const mode = typeof o.mode === 'string' ? o.mode : 'auto'
  const match = o.match === 'quote' ? 'quote' : 'search'
  const budgetMs = clampInt(o.budgetMs, 4500, 100, 60000)
  const signal = o.signal || undefined
  const deps = o.deps && typeof o.deps === 'object' ? o.deps : {}
  const t0 = Date.now()

  const localSearch = typeof deps.searchSessionTranscript === 'function' ? deps.searchSessionTranscript : searchSessionTranscript
  const workspaceScope = o.workspaceScope === 'all' ? 'all' : (cwd ? 'current' : 'all')

  const runLocal = async (localBudgetMs) => {
    const localOpts = {
      query,
      currentCwd: cwd,
      workspaceScope,
      limit,
      budgetMs: clampInt(localBudgetMs, 1000, 100, 60000),
      match: match === 'quote' ? 'quote' : 'search',
    }
    if (signal) localOpts.signal = signal
    if (o.sessionsRoot || deps.sessionsRoot) localOpts.sessionsRoot = o.sessionsRoot || deps.sessionsRoot
    try {
      const res = await localSearch(localOpts)
      const rawList = res && Array.isArray(res.results) ? res.results : (res && Array.isArray(res.hits) ? res.hits : [])
      const hits = rawList.map(normalizeLocalHit).filter(Boolean)
      return { ok: res && res.ok !== false, hits, coverage: (res && res.coverage) || null, code: res && res.code }
    } catch (err) {
      return { ok: false, hits: [], error: String(err && err.message || err) }
    }
  }

  // 1. Default: no official sessionSearch service, or explicit local mode -> pure local.
  const adapter = (mode !== 'local' && deps.sessionSearch) ? createSessionSearchAdapterPre({
    sessionSearch: deps.sessionSearch,
    ...(deps.diag ? { diag: deps.diag } : {}),
  }) : null

  if (!adapter || mode === 'local' || !adapter.isAvailable()) {
    const local = await runLocal(budgetMs)
    return {
      ok: local.ok,
      engine: 'local',
      query,
      match,
      results: local.hits,
      items: local.hits,
      ...(local.coverage ? { coverage: local.coverage } : {}),
      ...(local.error ? { error: local.error } : {}),
      elapsedMs: Date.now() - t0,
      budgetMs,
    }
  }

  // 2. match="quote": local preserves exact contiguous verbatim semantics; official only supplements candidates.
  if (match === 'quote') {
    const localBudget = Math.max(200, Math.floor(budgetMs * 0.65))
    const localP = runLocal(localBudget)
    const offP = adapter.searchCandidates({ query, cwd: cwd || undefined, limit: officialLimit, timeoutMs: budgetMs, matchMode: 'quote', ...(signal ? { signal } : {}) }).catch(err => ({ ok: false, items: [], error: String(err) }))
    const [local, off] = await Promise.all([localP, offP])
    // Exact-quote semantics: results[] ONLY contain verified local contiguous verbatim matches.
    // Official items are exposed separately as unverified candidate supplements and never alter quote precision.
    const offItems = (off && Array.isArray(off.items) ? off.items : []).map(it => ({ ...normalizeOfficialItem(it), coordKind: 'candidate', supplementKind: 'official-candidate' }))
    const results = local.hits.slice(0, limit)
    return {
      ok: local.ok,
      engine: 'local',
      query,
      match: 'quote',
      results,
      items: results,
      officialCandidates: offItems,
      ...(off && off.coverage ? { officialCoverage: off.coverage, coverage: off.coverage } : {}),
      ...(local.coverage ? { localCoverage: local.coverage } : {}),
      elapsedMs: Date.now() - t0,
      budgetMs,
    }
  }

  // 3. mode=official: official only.
  if (mode === 'official') {
    const off = await adapter.searchCandidates({ query, cwd: cwd || undefined, limit: officialLimit, timeoutMs: budgetMs, matchMode: 'auto', ...(signal ? { signal } : {}) })
    const items = (off.items || []).map(it => normalizeOfficialItem(it))
    return {
      ok: Boolean(off.ok),
      engine: 'official',
      query,
      match,
      results: items,
      items,
      ...(off.coverage ? { coverage: off.coverage, officialCoverage: off.coverage } : {}),
      ...(off.code ? { code: off.code } : {}),
      ...(off.skippedReason ? { skippedReason: off.skippedReason, hint: off.hint } : {}),
      elapsedMs: Date.now() - t0,
      budgetMs,
    }
  }

  // 4. mode=auto with service available: shape-based routing.
  const shape = classifySessionQueryPre(query, match)
  let officialItems = []
  let localHits = []
  let offRes = null
  let localRes = null

  if (shape === 'recent-verbatim-local-first') {
    localRes = await runLocal(budgetMs)
    localHits = localRes.hits
    if (localHits.length < limit && (budgetMs - (Date.now() - t0)) > 300) {
      offRes = await adapter.searchCandidates({ query, cwd: cwd || undefined, limit: officialLimit, timeoutMs: Math.max(300, budgetMs - (Date.now() - t0)), matchMode: 'auto', ...(signal ? { signal } : {}) })
      officialItems = offRes.ok ? (offRes.items || []) : []
    }
  } else {
    // Rare identifier / cross-session discovery: official small-limit first, local supplement if official empty or budget remains.
    const offBudget = Math.max(300, Math.floor(budgetMs * 0.6))
    offRes = await adapter.searchCandidates({ query, cwd: cwd || undefined, limit: officialLimit, timeoutMs: offBudget, matchMode: 'auto', ...(signal ? { signal } : {}) })
    officialItems = offRes && offRes.ok ? (offRes.items || []) : []
    const remaining = budgetMs - (Date.now() - t0)
    if (officialItems.length < limit && remaining > 250) {
      localRes = await runLocal(remaining)
      localHits = localRes.hits
    }
  }

  const results = mergeUnifiedHits(officialItems, localHits, limit)
  let engine = 'local'
  if (officialItems.length && localHits.length) engine = 'merged'
  else if (officialItems.length) engine = 'official'
  return {
    ok: true,
    engine,
    query,
    match,
    route: shape,
    results,
    items: results,
    ...(offRes && offRes.coverage ? { coverage: offRes.coverage, officialCoverage: offRes.coverage } : {}),
    ...(localRes && localRes.coverage ? { localCoverage: localRes.coverage } : {}),
    ...(offRes && !offRes.ok && offRes.code ? { officialCode: offRes.code, ...(offRes.skippedReason ? { skippedReason: offRes.skippedReason } : {}) } : {}),
    elapsedMs: Date.now() - t0,
    budgetMs,
  }
}

export async function readConversationWindowPre(opts = {}, deps = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const d = deps && typeof deps === 'object' ? deps : {}
  const readWindow = typeof d.readSessionWindow === 'function' ? d.readSessionWindow : readSessionWindow
  const sessionId = String(o.sessionId || '').trim()
  const workspaceCwd = String(o.workspaceCwd || o.cwd || '')
  const hasSeqs = Array.isArray(o.seqs) && o.seqs.length > 0
  const hasTime = typeof o.timeMs === 'number' && Number.isFinite(o.timeMs)
  const radius = clampInt(o.radius, 20, 0, 100)
  // Cross-workspace hits carry their own header.cwd in `itemCwd`/`headerCwd` or `o.cwd`
  // (if o.cwd is the owning session's cwd it matches header; readSessionWindow checks equality with header.cwd).
  const callOpts = {
    sessionId,
    workspaceCwd,
    radius,
  }
  if (hasSeqs) callOpts.seqs = o.seqs
  if (hasTime) callOpts.timeMs = o.timeMs
  if (o.beforeMessages !== undefined && o.beforeMessages !== null) callOpts.beforeMessages = o.beforeMessages
  else if (o.before !== undefined && o.before !== null) callOpts.beforeMessages = o.before
  if (o.afterMessages !== undefined && o.afterMessages !== null) callOpts.afterMessages = o.afterMessages
  else if (o.after !== undefined && o.after !== null) callOpts.afterMessages = o.after
  callOpts.radius = radius
  if (o.earlyStop !== undefined) callOpts.earlyStop = o.earlyStop
  else if (hasSeqs || hasTime) callOpts.earlyStop = true
  if (o.sessionsRoot || d.sessionsRoot) callOpts.sessionsRoot = o.sessionsRoot || d.sessionsRoot
  if (o.budgetMs !== undefined) callOpts.budgetMs = o.budgetMs
  if (o.maxBytesRead !== undefined) callOpts.maxBytesRead = o.maxBytesRead
  if (o.maxWindowBytes !== undefined) callOpts.maxWindowBytes = o.maxWindowBytes
  if (o.expectedOriginHash !== undefined) callOpts.expectedOriginHash = o.expectedOriginHash
  if (o.expectedSessionId !== undefined) callOpts.expectedSessionId = o.expectedSessionId
  if (o.signal) callOpts.signal = o.signal

  const res = await readWindow(callOpts)
  // Cross-workspace fallback: when item.cwd belongs to another workspace than caller's cwd,
  // retry only if explicit o.headerCwd / o.sessionCwd was supplied (never guess silently).
  if (res && res.ok === false && res.code === 'workspace-mismatch' && o.headerCwd && o.headerCwd !== workspaceCwd) {
    return await readWindow({ ...callOpts, workspaceCwd: String(o.headerCwd) })
  }
  return res
}
