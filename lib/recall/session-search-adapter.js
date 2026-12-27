// Official ctx.sessionSearch service-layer adapter (pure ESM, zero host-package imports).
//
// Verified against @deepseek-ai/dsh-session-search (types.ts / lib/index.js) and
// dsh-session-search-sqlite (lib/index.js / src/query-plan.ts / src/searcher.ts):
// - Methods: stream(query, options?), search(query, options?), searchSession(withinQuery, options?), capabilities().
// - options.signal is the SECOND argument of stream/search (NOT a query field).
// - Workspace scoping is query.scope = { kind: "workspace", paths: [headerCwdRaw] } (exact string match in SQL).
// - Subagent exclusion is query.origins = [null] -> SQL `s.origin IS NULL` (SessionOrigin = 'subagent').
// - Cross-session items are { sessionId, title?, cwd?, createdAt, parentSession?, match: { field, seq, time, snippet, highlights } }.
//   `stream()` done frame carries { type: "done", hasMore, complete, progress?: { state, counts?: { indexed, total } } }.
//   `search()` drops `progress` (returns { items, hasMore, complete }); we prefer `stream()` when present.

const CJK_ONLY_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u
const STOPWORDS = new Set([
  'or', 'and', 'the', 'a', 'an', 'of', 'to', 'in', 'for', 'on', 'is', 'are', 'be', 'by', 'with', 'at', 'as', 'it', 'this', 'that',
  '的', '了', '和', '与', '或', '在', '是', '请', '帮我', '一下', '怎么', '什么', '这个', '那个',
])

export const SESSION_SEARCH_COOLDOWN_MS = 60 * 1000
export const SESSION_SEARCH_DEFAULT_TIMEOUT_MS = 4000
export const SESSION_SEARCH_MAX_LIMIT = 16

// Module-level single-flight gate shared across ALL adapter instances: at most ONE official
// cross-session search running at any moment. The gate slot is released ONLY when the underlying
// service promise settles (never merely when the caller-facing timeout race rejects), so timed-out
// queries that are slow to abort cannot pile up inside the host process.
const globalFlightGate = {
  busy: false,
  activeRun: null,
  queue: [],
}

export function _resetSessionSearchGateForTests() {
  globalFlightGate.busy = false
  globalFlightGate.activeRun = null
  globalFlightGate.queue.splice(0, globalFlightGate.queue.length)
}

function enqueueSingleFlight(taskFn, externalSignal) {
  return new Promise((resolve, reject) => {
    if (externalSignal && externalSignal.aborted) {
      reject(abortLikeError(externalSignal))
      return
    }
    const entry = { taskFn, resolve, reject, externalSignal, started: false, onAbort: null }
    entry.onAbort = () => {
      if (entry.started) return // in-flight runs manage their own abort signals
      const idx = globalFlightGate.queue.indexOf(entry)
      if (idx !== -1) globalFlightGate.queue.splice(idx, 1)
      reject(abortLikeError(externalSignal))
    }
    if (externalSignal) externalSignal.addEventListener('abort', entry.onAbort, { once: true })
    globalFlightGate.queue.push(entry)
    drainSingleFlightQueue()
  })
}

function drainSingleFlightQueue() {
  if (globalFlightGate.busy) return
  const next = globalFlightGate.queue.shift()
  if (!next) return
  if (next.externalSignal && next.externalSignal.aborted) {
    if (next.externalSignal) next.externalSignal.removeEventListener('abort', next.onAbort)
    next.reject(abortLikeError(next.externalSignal))
    return
  }
  next.started = true
  globalFlightGate.busy = true
  if (next.externalSignal) next.externalSignal.removeEventListener('abort', next.onAbort)

  // taskFn returns { promise } where `promise` resolves when the UNDERLYING work has actually exited,
  // and `result` is what the caller receives (which may settle earlier on timeout).
  let startedResult
  try {
    startedResult = next.taskFn()
  } catch (err) {
    globalFlightGate.busy = false
    next.reject(err)
    drainSingleFlightQueue()
    return
  }
  next.resolve(startedResult.result)
  const underlyingDone = Promise.resolve(startedResult.underlyingDone)
  globalFlightGate.activeRun = underlyingDone
  underlyingDone.then(releaseGate, releaseGate)
}

function releaseGate() {
  globalFlightGate.busy = false
  globalFlightGate.activeRun = null
  drainSingleFlightQueue()
}

function abortLikeError(signal) {
  const err = new Error('session search aborted')
  err.code = 'SESSION_SEARCH_ABORTED'
  err.name = 'AbortError'
  err.reason = signal && signal.reason
  return err
}

function stripSessionPrefix(id) {
  return typeof id === 'string' ? id.replace(/^session-/i, '') : ''
}

function sameSessionId(a, b) {
  if (!a || !b) return false
  return a === b || stripSessionPrefix(a) === stripSessionPrefix(b)
}

function foldLower(s) {
  try { return String(s || '').normalize('NFKC').toLowerCase() } catch (_) { return String(s || '').toLowerCase() }
}

function cleanQueryText(raw) {
  return String(raw == null ? '' : raw).replace(/\0/g, ' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function tokenizeQuery(cleaned) {
  const tokens = []
  const re = /"([^"]*)"?|(\S+)/gu
  let m
  while ((m = re.exec(cleaned)) !== null) {
    const rawTok = (m[1] !== undefined ? m[1] : m[0]).trim()
    if (!rawTok) continue
    tokens.push({ text: rawTok, quoted: m[1] !== undefined })
  }
  return tokens
}

function isAsciiShortWord(tok) {
  return /^[a-z0-9]{1,2}$/i.test(tok)
}

function isPureCjk(tok) {
  return CJK_ONLY_RE.test(tok)
}

function codePoints(tok) {
  return Array.from(tok).length
}

// Classify terms so queries that would fall into official non-indexed recency scanning
// (no trigram term >=3 code points AND not pure-CJK-only, e.g. "rc", "白板 ai", "白 ai")
// never hit the cross-session service with the weak short tokens.
function analyzeQueryGuard(cleanedQuery) {
  const toks = tokenizeQuery(cleanedQuery)
  const meaningful = toks.filter(t => {
    const f = foldLower(t.text)
    return !STOPWORDS.has(f) && f !== 'or' && f !== 'and' && f !== '|' && !/^[|\-^*]+$/.test(t.text)
  })
  const sourceToks = meaningful.length ? meaningful : toks.filter(t => !/^[|\-^*]+$/.test(t.text))

  const strongTerms = []
  const weakTerms = []
  let allPureShortAscii = sourceToks.length > 0
  for (const t of sourceToks) {
    const text = t.text
    const cp = codePoints(text)
    const shortAscii = isAsciiShortWord(text)
    if (!shortAscii) allPureShortAscii = false
    // Strong anchor terms hit FTS indexes: >=3 code points (trigram) OR >=2 pure CJK chars (cjk bigram).
    if (!t.quoted && (cp >= 3 || (isPureCjk(text) && cp >= 2))) strongTerms.push(text)
    else if (t.quoted && cp >= 3) strongTerms.push(text)
    else weakTerms.push(text)
  }

  // Pure short ASCII query like "rc" / "ai": never send to cross-session full scan.
  if (strongTerms.length === 0 && allPureShortAscii) {
    return {
      mode: 'skip',
      skippedReason: 'short-token-scan-guard',
      hint: '短英文/数字关键词建议提供上下文词或使用本地当前会话搜索',
      strongTerms,
      weakTerms,
      allTerms: sourceToks.map(t => t.text),
    }
  }
  // No strong indexable anchor at all AND mixed non-CJK short terms (e.g. "白 a", "白 ai") would slow-scan.
  if (strongTerms.length === 0 && weakTerms.length > 0) {
    const allCjk = sourceToks.every(t => isPureCjk(t.text))
    if (!allCjk) {
      return {
        mode: 'skip',
        skippedReason: 'short-token-scan-guard',
        hint: '短英文/数字与中英混合短词缺少可索引长词锚点，建议补充上下文长词（≥2 字中文或 ≥3 字符英文）',
        strongTerms,
        weakTerms,
        allTerms: sourceToks.map(t => t.text),
      }
    }
  }
  if (weakTerms.length > 0 && strongTerms.length > 0) {
    return {
      mode: 'long-anchor-verify',
      strongTerms,
      weakTerms,
      allTerms: sourceToks.map(t => t.text),
      serviceQuery: strongTerms.join(' '),
    }
  }
  return { mode: 'normal', strongTerms, weakTerms: [], allTerms: sourceToks.map(t => t.text), serviceQuery: cleanedQuery }
}

function textContainsTermFolded(foldedText, term) {
  const ft = foldLower(term)
  if (!ft) return false
  return foldedText.includes(ft)
}

function computeHitTerms(snippet, terms) {
  const folded = foldLower(snippet)
  const hits = []
  for (const t of terms) {
    if (!t) continue
    if (textContainsTermFolded(folded, t) && !hits.includes(t)) hits.push(t)
  }
  return hits
}

function pickDiscriminativeTerms(tokens, maxCount = 2) {
  const candidates = []
  for (const t of tokens) {
    const text = t.text
    const f = foldLower(text)
    if (STOPWORDS.has(f) || f === 'or' || f === 'and' || f === '|') continue
    const cp = codePoints(text)
    // Skip pure 1-2 char ASCII weak tokens for expansion queries (they trigger slow scans on their own).
    if (isAsciiShortWord(text)) continue
    let score = Math.min(cp, 24)
    if (/[_./:="\\@-]/.test(text)) score += 12 // code identifiers, paths, version strings are high-signal
    if (isPureCjk(text)) score += cp >= 3 ? 4 : 0
    if (t.quoted) score += 6
    candidates.push({ text, score })
  }
  candidates.sort((a, b) => b.score - a.score)
  const out = []
  const seen = new Set()
  for (const c of candidates) {
    const key = foldLower(c.text)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(c.text)
    if (out.length >= maxCount) break
  }
  return out
}

function normalizeRawHit(raw, queryTerms, excludedIds) {
  if (!raw || typeof raw !== 'object') return null
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : (raw.session && typeof raw.session.id === 'string' ? raw.session.id : '')
  if (!sessionId) return null
  // Second-line subagent defense (service query already filters origins:[null]).
  if (raw.origin === 'subagent' || (raw.header && raw.header.origin === 'subagent')) return null
  for (const ex of excludedIds) {
    if (sameSessionId(sessionId, ex)) return null
  }
  const matchObj = (raw.match && typeof raw.match === 'object') ? raw.match : raw
  const seq = Number.isInteger(matchObj.seq) ? matchObj.seq : null
  const time = (typeof matchObj.time === 'number' && Number.isFinite(matchObj.time)) ? matchObj.time : null
  const snippet = typeof matchObj.snippet === 'string' ? matchObj.snippet : (typeof raw.snippet === 'string' ? raw.snippet : '')
  const field = typeof matchObj.field === 'string' ? matchObj.field : (typeof raw.field === 'string' ? raw.field : undefined)
  const ownerSessionId = typeof raw.ownerSessionId === 'string' && raw.ownerSessionId ? raw.ownerSessionId : undefined
  let coordKind = 'candidate'
  if (ownerSessionId && ownerSessionId !== sessionId) coordKind = 'owner'
  else if (raw.coordKind === 'self' || raw.coordKind === 'owner') coordKind = raw.coordKind

  const item = {
    sessionId,
    ...(ownerSessionId ? { ownerSessionId } : {}),
    seq,
    time,
    snippet,
    hitTerms: computeHitTerms(snippet, queryTerms),
  }
  if (field !== undefined) item.field = field
  const rawScore = typeof raw.score === 'number' ? raw.score : (typeof matchObj.score === 'number' ? matchObj.score : undefined)
  if (rawScore !== undefined && Number.isFinite(rawScore)) item.score = rawScore
  item.coordKind = coordKind
  if (typeof raw.cwd === 'string' && raw.cwd) item.cwd = raw.cwd
  return item
}

function runSingleServiceQuery(service, queryObj, signal) {
  // Consumes stream() (preferred, preserves done.progress) or falls back to search() on the same signal.
  // On abort/timeout, the returned promise rejects promptly for the caller, BUT underlyingSettled only
  // resolves once the underlying iter.next() / search() promise and iterator cleanup have truly settled.
  const collected = []
  let doneFrame = null
  let finished = false
  let iter = null
  let pendingNext = null
  let resolveUnderlying
  const underlyingSettled = new Promise(r => { resolveUnderlying = r })

  let cleanupPromise = null
  const cleanupIterator = () => {
    // Always call iter.return() (even after a yielded 'done' frame): an async generator paused at
    // 'yield { type: "done" }' has NOT run its 'finally' cleanup until closed by return() or full drain.
    if (!cleanupPromise) {
      if (iter && typeof iter.return === 'function') {
        cleanupPromise = Promise.resolve().then(() => iter.return()).then(() => {}, () => {})
      } else {
        cleanupPromise = Promise.resolve()
      }
    }
    return cleanupPromise
  }

  const main = (async () => {
    if (typeof service.stream === 'function') {
      iter = service.stream(queryObj, { signal })[Symbol.asyncIterator]()
      for (;;) {
        if (signal && signal.aborted) throw abortLikeError(signal)
        let onAb = null
        let abPromise = null
        if (signal) {
          abPromise = new Promise((_, reject) => {
            onAb = () => reject(abortLikeError(signal))
            if (signal.aborted) onAb()
            else signal.addEventListener('abort', onAb, { once: true })
          })
        }
        const nextP = Promise.resolve().then(() => iter.next())
        pendingNext = nextP
        nextP.then(
          () => { if (pendingNext === nextP) pendingNext = null },
          () => { if (pendingNext === nextP) pendingNext = null },
        )
        let res
        try {
          res = abPromise ? await Promise.race([nextP, abPromise]) : await nextP
        } finally {
          if (signal && onAb) signal.removeEventListener('abort', onAb)
        }
        if (res.done) { finished = true; break }
        const frame = res.value
        if (frame && frame.type === 'matches' && Array.isArray(frame.items)) {
          for (const it of frame.items) collected.push(it)
        } else if (frame && frame.type === 'done') {
          doneFrame = {
            hasMore: Boolean(frame.hasMore),
            complete: frame.complete !== false,
            ...(frame.progress && typeof frame.progress === 'object' ? { progress: frame.progress } : {}),
          }
          finished = true
          break
        }
      }
      return { rawItems: collected, done: doneFrame || { hasMore: false, complete: true } }
    }
    if (typeof service.search === 'function') {
      const searchP = Promise.resolve().then(() => service.search(queryObj, { signal }))
      pendingNext = searchP
      searchP.then(() => { if (pendingNext === searchP) pendingNext = null }, () => { if (pendingNext === searchP) pendingNext = null })
      let onAb = null
      let abPromise = null
      if (signal) {
        abPromise = new Promise((_, reject) => {
          onAb = () => reject(abortLikeError(signal))
          if (signal.aborted) onAb()
          else signal.addEventListener('abort', onAb, { once: true })
        })
      }
      let res
      try {
        res = abPromise ? await Promise.race([searchP, abPromise]) : await searchP
      } finally {
        if (signal && onAb) signal.removeEventListener('abort', onAb)
      }
      const items = res && Array.isArray(res.items) ? res.items : []
      return {
        rawItems: items,
        done: {
          hasMore: Boolean(res && res.hasMore),
          complete: !(res && res.complete === false),
          ...(res && res.progress && typeof res.progress === 'object' ? { progress: res.progress } : {}),
        },
      }
    }
    throw new Error('session-search service exposes neither stream() nor search()')
  })()

  // Keep underlyingDone alive until any pending underlying promise AND iterator return settle.
  // Attach handlers immediately so rejections are always observed.
  main.then(
    () => {
      Promise.resolve(pendingNext).catch(() => {}).then(() => cleanupIterator()).then(() => resolveUnderlying(), () => resolveUnderlying())
    },
    () => {
      Promise.resolve(pendingNext).catch(() => {}).then(() => cleanupIterator()).then(() => resolveUnderlying(), () => resolveUnderlying())
    },
  )

  return { promise: main, underlyingSettled }
}

function buildCoverage(doneFrame, expandedNote) {
  const complete = doneFrame ? doneFrame.complete !== false : true
  const progress = (doneFrame && doneFrame.progress && typeof doneFrame.progress === 'object') ? doneFrame.progress : null
  const counts = progress && progress.counts && typeof progress.counts === 'object' ? progress.counts : null
  const indexed = counts && Number.isFinite(Number(counts.indexed)) ? Number(counts.indexed) : null
  const total = counts && Number.isFinite(Number(counts.total)) ? Number(counts.total) : null
  const state = progress && typeof progress.state === 'string' ? progress.state : (complete ? 'settled' : 'unknown')
  let note
  if (complete) {
    note = '已索引历史可用，覆盖全部已落盘会话（complete:true）。'
  } else if (state === 'failed') {
    note = '部分历史索引读取失败，当前结果基于已索引部分（complete:false，结果仍有效，不触发自动重试）。'
  } else if (counts && indexed !== null && total !== null && indexed < total) {
    note = '部分历史尚未索引（已索引 ' + indexed + '/' + total + ' 个会话），当前结果基于已索引部分；近期新增会话可能暂未入库（不触发自动重试）。'
  } else {
    // Official source: `progress` omits `counts` when incomplete is caused by live in-memory dirty buffers or an in-flight list().
    note = '已索引历史可用，近期增量或活跃会话实时缓冲尾部可能尚未同步（complete:false 且无 counts 缺口，多由实时缓冲未 flush 引起，不代表已落盘历史缺失；不触发重试）。'
  }
  if (expandedNote) note += ' ' + expandedNote
  return { complete, indexed, total, state, note }
}

export function createSessionSearchAdapterPre(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const service = opts.sessionSearch || null
  const diag = typeof opts.diag === 'function' ? opts.diag : () => {}
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => Date.now()
  const cooldownMs = Number.isFinite(Number(opts.cooldownMs)) && Number(opts.cooldownMs) >= 0 ? Number(opts.cooldownMs) : SESSION_SEARCH_COOLDOWN_MS
  let cooldownUntil = 0
  let lastCooldownReason = null

  function isAvailable() {
    if (!service || typeof service !== 'object') return false
    const hasMethod = typeof service.stream === 'function' || typeof service.search === 'function'
    if (!hasMethod) return false
    if (typeof service.capabilities === 'function') {
      try {
        const cap = service.capabilities()
        if (cap && cap.enabled === false) return false
      } catch (_) {
        return false
      }
    }
    return true
  }

  function effectiveLimitFor(requested) {
    const base = Math.min(SESSION_SEARCH_MAX_LIMIT, Math.max(1, Math.floor(Number(requested) || 8)))
    if (service && typeof service.capabilities === 'function') {
      try {
        const cap = service.capabilities()
        if (cap && Number.isFinite(Number(cap.maxLimit)) && Number(cap.maxLimit) >= 1) {
          return Math.max(1, Math.min(base, Math.floor(Number(cap.maxLimit))))
        }
      } catch (_) {}
    }
    return base
  }

  async function searchCandidates(args = {}) {
    const a = args && typeof args === 'object' ? args : {}
    const startedAt = nowFn()
    const timeoutMsRaw = Number(a.timeoutMs)
    const timeoutMs = Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0 ? Math.min(Math.max(timeoutMsRaw, 50), 30000) : SESSION_SEARCH_DEFAULT_TIMEOUT_MS
    const deadline = startedAt + timeoutMs
    const limit = effectiveLimitFor(a.limit === undefined ? 8 : a.limit)
    const fields = Array.isArray(a.fields) && a.fields.length ? a.fields.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim()) : ['prompt', 'response']
    const safeFields = fields.length ? [...new Set(fields)] : ['prompt', 'response']
    const cwd = typeof a.cwd === 'string' && a.cwd.trim() ? a.cwd : null // raw header.cwd value, never path.resolve()-rewritten
    const excludeSessionIds = Array.isArray(a.excludeSessionIds) ? a.excludeSessionIds.filter(x => typeof x === 'string' && x) : []
    const matchMode = typeof a.matchMode === 'string' ? a.matchMode : 'auto'
    const externalSignal = a.signal || null
    const query = cleanQueryText(a.query)

    if (!query) {
      return { ok: false, code: 'invalid-query', message: 'query 为空', items: [] }
    }
    if (!isAvailable()) {
      return { ok: false, code: 'session-search-unavailable', items: [], message: 'ctx.sessionSearch 不可用或未启用' }
    }
    if (cooldownUntil > startedAt) {
      const retryAfterMs = Math.max(0, cooldownUntil - startedAt)
      return { ok: false, code: 'session-search-cooldown', retryAfterMs, items: [], message: '官方会话搜索处于冷却期（上次超时/异常后 60s 熔断），请走本地检索' }
    }

    // Short-token guard (decided before entering the global gate so guarded queries never queue or scan).
    const guard = analyzeQueryGuard(query)
    if (guard.mode === 'skip') {
      return {
        ok: true,
        items: [],
        skippedReason: guard.skippedReason,
        hint: guard.hint,
        expanded: false,
        engine: 'official',
        coverage: buildCoverage({ complete: true }, '已被短词扫描防护拦截，未调用跨会话索引。'),
      }
    }

    // Build combined abort signal: external signal + shared deadline timer.
    const ac = new AbortController()
    let timedOut = false
    let externallyAborted = false
    const forwardExternalAbort = () => {
      externallyAborted = true
      if (!ac.signal.aborted) { try { ac.abort(externalSignal && externalSignal.reason) } catch (_) { ac.abort() } }
    }
    if (externalSignal) {
      if (externalSignal.aborted) forwardExternalAbort()
      else externalSignal.addEventListener('abort', forwardExternalAbort, { once: true })
    }
    const remainingMs = Math.max(0, deadline - nowFn())
    const timer = setTimeout(() => {
      timedOut = true
      if (!ac.signal.aborted) { try { ac.abort(new Error('session-search-timeout')) } catch (_) { ac.abort() } }
    }, remainingMs)
    if (timer && typeof timer.unref === 'function') timer.unref()

    const scope = cwd ? { kind: 'workspace', paths: [cwd] } : { kind: 'global' }
    const makeQueryObj = (qText, qLimit) => ({
      query: qText,
      scope,
      fields: safeFields,
      origins: [null],
      ...(excludeSessionIds.length ? { excludeSessionIds: [...excludeSessionIds] } : {}),
      limit: effectiveLimitFor(qLimit),
    })

    // Single underlying job executed inside global single-flight gate.
    // It aborts its own signal at `deadline` and its `underlyingDone` resolves ONLY when all
    // underlying service work has settled or rejected (so the global slot never releases early).
    const underlyingRunner = async () => {
      const result = { rounds: [], error: null, abortedByTimeout: false, externallyAborted: false }
      const pendingSettles = []
      const runOne = (qObj) => {
        const job = runSingleServiceQuery(service, qObj, ac.signal)
        pendingSettles.push(job.underlyingSettled)
        return job.promise
      }
      try {
        if (ac.signal.aborted) throw abortLikeError(ac.signal)
        const round1QueryText = guard.mode === 'long-anchor-verify' ? guard.serviceQuery : query
        const r1 = await runOne(makeQueryObj(round1QueryText, limit))
        result.rounds.push({ query: round1QueryText, res: r1 })

        // Determine whether OR expansion is needed (using effective filtered hit count).
        const previewItems = r1.rawItems.map(it => normalizeRawHit(it, guard.allTerms, excludeSessionIds)).filter(Boolean)
        const effectiveItems = guard.mode === 'long-anchor-verify'
          ? previewItems.filter(it => guard.allTerms.every(t => textContainsTermFolded(foldLower(it.snippet), t)))
          : previewItems

        const meaningfulTokens = tokenizeQuery(query)
        const chosenExpansionTerms = pickDiscriminativeTerms(meaningfulTokens, 2)
        const shouldExpand = matchMode === 'auto'
          && guard.mode === 'normal'
          && chosenExpansionTerms.length >= 2
          && effectiveItems.length < Math.min(limit, 3)

        if (shouldExpand) {
          // True OR semantics: official query parser has NO `OR` operator (it treats OR as a literal term),
          // so we issue separate single-term queries under the SAME shared deadline and merge results.
          for (const term of chosenExpansionTerms.slice(0, 2)) {
            const left = deadline - nowFn()
            if (left <= 80 || ac.signal.aborted) break
            try {
              const r = await runOne(makeQueryObj(term, limit))
              result.rounds.push({ query: term, res: r, expansion: true })
            } catch (err) {
              if (ac.signal.aborted) break
              diag({ event: 'session-search-expand-error', query: term, error: String(err && err.message || err) })
            }
          }
        }
      } catch (err) {
        result.error = err
      }
      result.abortedByTimeout = timedOut
      result.externallyAborted = externallyAborted || Boolean(externalSignal && externalSignal.aborted)
      // Wait for ALL in-flight underlying queries (including slow-to-abort iter.next()) to truly settle
      // before resolving underlyingDone and releasing the global single-flight slot.
      if (pendingSettles.length) {
        await Promise.allSettled(pendingSettles)
      }
      return result
    }

    // Also race the job with the shared deadline so a slow-to-abort service cannot block the caller past budgetMs,
    // while enqueueSingleFlight releases the concurrency slot only on underlyingDone.
    let jobSettled = false
    let raceTimer = null
    const clearRigSignals = () => {
      clearTimeout(timer)
      if (raceTimer) clearTimeout(raceTimer)
      if (externalSignal) externalSignal.removeEventListener('abort', forwardExternalAbort)
    }

    let racedOutcome
    try {
      const callerPromise = new Promise((resolve) => {
        let completed = false
        const finishCaller = (val) => {
          if (completed) return
          completed = true
          resolve(val)
        }
        const raceMs = Math.max(0, deadline - nowFn())
        raceTimer = setTimeout(() => {
          if (!completed) {
            timedOut = true
            if (!ac.signal.aborted) { try { ac.abort(new Error('session-search-timeout')) } catch (_) { ac.abort() } }
            finishCaller({ kind: 'timeout' })
          }
        }, raceMs)
        if (raceTimer && typeof raceTimer.unref === 'function') raceTimer.unref()

        enqueueSingleFlight(() => {
          const underlyingDone = underlyingRunner().then(
            (val) => { jobSettled = true; finishCaller({ kind: 'done', val }); return val },
            (err) => { jobSettled = true; finishCaller({ kind: 'thrown', err }); return { error: err, rounds: [] } },
          )
          return { result: { started: true }, underlyingDone }
        }, ac.signal).then(
          () => {},
          (err) => { finishCaller({ kind: 'queue-error', err }) },
        )
      })
      racedOutcome = await callerPromise
    } finally {
      clearRigSignals()
    }

    if (racedOutcome.kind === 'queue-error') {
      if (externalSignal && externalSignal.aborted) {
        return { ok: false, code: 'session-search-aborted', items: [], message: '调用方取消' }
      }
      if (timedOut || (ac.signal.aborted && nowFn() >= deadline - 5)) {
        cooldownUntil = nowFn() + cooldownMs
        lastCooldownReason = 'timeout-queue'
        return { ok: false, code: 'session-search-timeout', retryAfterMs: cooldownMs, items: [], message: '官方会话搜索排队等待超时（并发名额仍被前一慢查询占用），已熔断，请走本地检索' }
      }
      cooldownUntil = nowFn() + cooldownMs
      lastCooldownReason = 'queue-error'
      return { ok: false, code: 'session-search-error', items: [], message: String(racedOutcome.err && racedOutcome.err.message || racedOutcome.err) }
    }

    if (racedOutcome.kind === 'timeout' || (!jobSettled && timedOut)) {
      cooldownUntil = nowFn() + cooldownMs
      lastCooldownReason = 'timeout'
      diag({ event: 'session-search-timeout', timeoutMs, cooldownMs })
      return {
        ok: false,
        code: 'session-search-timeout',
        retryAfterMs: cooldownMs,
        items: [],
        message: '官方会话搜索超时（共享预算 ' + timeoutMs + ' ms 已用尽，底层仍在后台收尾，并发名额保持占用直至底层退出），已熔断 ' + Math.round(cooldownMs / 1000) + ' 秒，请走本地检索',
      }
    }

    if (racedOutcome.kind === 'thrown') {
      cooldownUntil = nowFn() + cooldownMs
      lastCooldownReason = 'thrown'
      return { ok: false, code: 'session-search-error', retryAfterMs: cooldownMs, items: [], message: String(racedOutcome.err && racedOutcome.err.message || racedOutcome.err) }
    }
    const out = racedOutcome.val
    if (!jobSettled || !out) {
      // Enqueued wait ended via abort (external signal aborted while queued).
      if (externalSignal && externalSignal.aborted) {
        return { ok: false, code: 'session-search-aborted', items: [], message: '调用方取消' }
      }
      return { ok: false, code: 'session-search-aborted', items: [], message: '官方会话搜索已取消' }
    }

    if (out.error) {
      const code = out.error && out.error.code ? String(out.error.code) : ''
      if (out.externallyAborted || ((out.abortedByTimeout || externalSignal?.aborted) && (code === 'SESSION_SEARCH_ABORTED' || out.error.name === 'AbortError'))) {
        if (out.abortedByTimeout || (!out.externallyAborted && timedOut)) {
          cooldownUntil = nowFn() + cooldownMs
          lastCooldownReason = 'timeout'
          return { ok: false, code: 'session-search-timeout', retryAfterMs: cooldownMs, items: [], message: '官方会话搜索超时已熔断，请走本地检索' }
        }
        return { ok: false, code: 'session-search-aborted', items: [], message: '调用方取消' }
      }
      if (code === 'SESSION_SEARCH_ABORTED') {
        if (timedOut) {
          cooldownUntil = nowFn() + cooldownMs
          lastCooldownReason = 'timeout'
          return { ok: false, code: 'session-search-timeout', retryAfterMs: cooldownMs, items: [], message: '官方会话搜索超时已熔断，请走本地检索' }
        }
        return { ok: false, code: 'session-search-aborted', items: [], message: '官方会话搜索已取消' }
      }
      cooldownUntil = nowFn() + cooldownMs
      lastCooldownReason = code || 'error'
      diag({ event: 'session-search-error', code, error: String(out.error && out.error.message || out.error) })
      return { ok: false, code: code || 'session-search-error', retryAfterMs: cooldownMs, items: [], message: String(out.error && out.error.message || out.error) }
    }

    if (!out.rounds.length && (timedOut || out.abortedByTimeout)) {
      cooldownUntil = nowFn() + cooldownMs
      lastCooldownReason = 'timeout'
      return { ok: false, code: 'session-search-timeout', retryAfterMs: cooldownMs, items: [], message: '官方会话搜索超时已熔断，请走本地检索' }
    }

    // Merge & dedupe across rounds. Cross-session official service returns at most 1 hit per session per round.
    const mergedByKey = new Map()
    let lastDone = null
    let expanded = out.rounds.some(r => r.expansion)
    for (const round of out.rounds) {
      if (round.res && round.res.done) lastDone = round.res.done
      const rawList = round.res && Array.isArray(round.res.rawItems) ? round.res.rawItems : []
      for (const raw of rawList) {
        const norm = normalizeRawHit(raw, guard.allTerms, excludeSessionIds)
        if (!norm) continue
        if (guard.mode === 'long-anchor-verify') {
          const foldedSnippet = foldLower(norm.snippet)
          // Local verification of short terms to preserve AND semantics without sending weak tokens to full scan.
          const okAll = guard.allTerms.every(t => textContainsTermFolded(foldedSnippet, t))
          if (!okAll) continue
        }
        const key = norm.sessionId
        const prev = mergedByKey.get(key)
        if (!prev) {
          mergedByKey.set(key, norm)
        } else {
          // Merge hitTerms union and keep the richer snippet.
          const union = [...new Set([...(prev.hitTerms || []), ...(norm.hitTerms || [])])]
          if ((norm.snippet || '').length > (prev.snippet || '').length) {
            prev.snippet = norm.snippet
            prev.seq = norm.seq
            prev.time = norm.time
            if (norm.field) prev.field = norm.field
          }
          prev.hitTerms = union
          if (prev.score === undefined && norm.score !== undefined) prev.score = norm.score
        }
      }
    }

    if (guard.mode === 'long-anchor-verify') expanded = true
    const allTerms = guard.allTerms
    const ranked = [...mergedByKey.values()]
    ranked.sort((x, y) => {
      const hx = (x.hitTerms || []).length
      const hy = (y.hitTerms || []).length
      if (hy !== hx) return hy - hx
      const sx = typeof x.score === 'number' ? x.score : -1
      const sy = typeof y.score === 'number' ? y.score : -1
      if (sy !== sx) return sy - sx
      return (y.time || 0) - (x.time || 0)
    })
    const items = ranked.slice(0, limit).map(it => {
      const o = {
        sessionId: it.sessionId,
        ...(it.ownerSessionId ? { ownerSessionId: it.ownerSessionId } : {}),
        seq: it.seq,
        time: it.time,
        snippet: it.snippet,
        hitTerms: it.hitTerms || computeHitTerms(it.snippet, allTerms),
        coordKind: it.coordKind || 'candidate',
      }
      if (it.score !== undefined) o.score = it.score
      if (it.field) o.field = it.field
      if (it.cwd) o.cwd = it.cwd
      return o
    })

    return {
      ok: true,
      items,
      expanded: Boolean(expanded),
      ...(guard.mode === 'long-anchor-verify' ? { guarded: true, skippedShortTerms: [...guard.weakTerms] } : {}),
      engine: 'official',
      elapsedMs: Math.max(0, nowFn() - startedAt),
      coverage: buildCoverage(lastDone, expanded ? '已合并单轮多词命中与拆词补充候选（OR 语义由多次独立查询合并实现，非字面 OR 运算符）。' : ''),
    }
  }

  return {
    isAvailable,
    searchCandidates,
    getCooldownInfo: () => ({ until: cooldownUntil, active: cooldownUntil > nowFn(), retryAfterMs: Math.max(0, cooldownUntil - nowFn()), reason: lastCooldownReason }),
    resetCooldown: () => { cooldownUntil = 0; lastCooldownReason = null },
  }
}
