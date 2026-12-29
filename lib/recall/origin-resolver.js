import { validateAndNormalizeOrigin } from '../event-origin.js'

export const ORIGIN_EVIDENCE_LEVELS_PRE = Object.freeze(['A', 'B', 'C', 'D'])

const STOP_WORDS = new Set([
  '测试', '事件', '完成', '检查点', '用户', '系统', 'memory', 'event', '文件', '已经',
  '查看', '相关', '内容', '来源', '记录', '上下文', '对话', '检查', '结果', '操作',
  'this', 'that', 'with', 'from', 'into', 'when', 'where', 'then', 'else', 'true', 'false',
])

const TOKEN_WEIGHT = Object.freeze({
  idemKey: 100, eventId: 95, 'file-basename': 90, 'error-code': 85,
  version: 80, 'commit-sha': 75, 'function-name': 65, phrase: 60,
})

function asText(value) { return typeof value === 'string' ? value : '' }
function uniqueReasons(values) { return [...new Set(values.filter((value) => typeof value === 'string' && value))] }
function validSeqList(value) { return Array.isArray(value) && value.length > 0 && value.every((seq) => Number.isSafeInteger(seq) && seq > 0) }

function normalizedOrigin(origin) {
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return null
  try {
    const checked = validateAndNormalizeOrigin(origin)
    if (checked && checked.ok && checked.origin && typeof checked.origin.sessionId === 'string' && validSeqList(checked.origin.seqs)) return checked.origin
  } catch (_) {}
  return null
}

export function extractOriginSearchTokensPre(text, cp) {
  const checkpoint = cp && typeof cp === 'object' ? cp : {}
  const body = asText(text)
  const terms = new Map()
  const add = (raw, source) => {
    const term = asText(raw).trim().replace(/\s+/gu, ' ')
    if (!term || term.length > 180 || STOP_WORDS.has(term.toLowerCase())) return
    const key = term.toLowerCase()
    const item = { term, weight: TOKEN_WEIGHT[source] || 0, source }
    const prior = terms.get(key)
    if (!prior || item.weight > prior.weight) terms.set(key, item)
  }
  if (typeof checkpoint.idemKey === 'string') add(checkpoint.idemKey, 'idemKey')
  const eventId = asText(checkpoint.eventId || checkpoint.id || checkpoint.event?.id)
  if (/^evt_[a-f0-9]{8}$/i.test(eventId)) add(eventId, 'eventId')
  const sourceRef = asText(checkpoint.sourceRef)
  if (sourceRef && !sourceRef.toLowerCase().startsWith('auto:')) {
    const basename = sourceRef.split(/[\\/]/u).filter(Boolean).at(-1) || ''
    const cleanBasename = basename.replace(/(?:#|:)(?:L)?\d+(?:-\d+)?$/iu, '')
    if (cleanBasename.length >= 3) add(cleanBasename, 'file-basename')
  }
  for (const match of body.matchAll(/\b[A-Z][A-Z0-9_]{3,}\b/gu)) add(match[0], 'error-code')
  for (const match of body.matchAll(/\bv?\d+\.\d+(?:\.\d+){0,3}(?:[-+][A-Za-z0-9.-]+)?\b/giu)) add(match[0], 'version')
  for (const match of body.matchAll(/\b[a-f0-9]{7,64}\b/giu)) add(match[0], 'commit-sha')
  for (const match of body.matchAll(/\b[$A-Za-z_][$\w]*(?=\s*\()/gu)) add(match[0], 'function-name')
  for (const match of body.matchAll(/[\u3400-\u9fff]{4,12}/gu)) add(match[0], 'phrase')
  return [...terms.values()].sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term)).slice(0, 8).map((item) => ({ ...item }))
}

export function validateOriginTargetsStrictPre(origin, windowRes) {
  const reasons = []
  const seqs = origin && Array.isArray(origin.seqs) ? [...origin.seqs] : []
  if (!origin || typeof origin.sessionId !== 'string' || !origin.sessionId.trim() || !validSeqList(seqs)) return { complete: false, reasons: ['origin-invalid'] }
  if (!windowRes || typeof windowRes !== 'object' || Array.isArray(windowRes)) return { complete: false, reasons: ['origin-window-unavailable'] }
  if (windowRes.partial !== false) reasons.push('partial-window')
  const found = Array.isArray(windowRes.requestedSeqsFound) ? windowRes.requestedSeqsFound : null
  const missing = Array.isArray(windowRes.missingSeqs) ? windowRes.missingSeqs : null
  const foundSet = new Set(found || [])
  const messages = Array.isArray(windowRes.messages) ? windowRes.messages : []
  const bySeq = new Map()
  for (const message of messages) if (message && Number.isSafeInteger(message.seq) && !bySeq.has(message.seq)) bySeq.set(message.seq, message)
  const targetsComplete = !!found && !!missing && missing.length === 0 && seqs.every((seq) => foundSet.has(seq) && bySeq.has(seq))
  if (!targetsComplete) reasons.push('missing-target-seqs')
  for (const seq of seqs) {
    const message = bySeq.get(seq)
    if (!message) continue
    if (typeof message.text !== 'string' || !message.text.trim() || message.truncated !== false) reasons.push('empty-or-truncated-target')
    if (message.legacyUser !== false || message.sourceKind !== 'user') reasons.push('unknown-target-source')
  }
  return { complete: reasons.length === 0, reasons: uniqueReasons(reasons) }
}

function candidateRows(result) {
  if (Array.isArray(result)) return result
  if (!result || typeof result !== 'object') return []
  if (Array.isArray(result.candidates)) return result.candidates
  if (Array.isArray(result.results)) return result.results
  if (Array.isArray(result.items)) return result.items
  return []
}
function candidateAt(value) {
  if (Number.isFinite(value)) return Number(value)
  if (typeof value === 'string' && value.trim()) { const numeric = Number(value); if (Number.isFinite(numeric)) return numeric; const parsed = Date.parse(value); if (Number.isFinite(parsed)) return parsed }
  return null
}
function candidateIsInjected(candidate) {
  const sourceKind = asText(candidate && candidate.sourceKind).toLowerCase()
  if (sourceKind === 'runtime-context' || sourceKind === 'auto-memory') return true
  return [candidate && candidate.text, candidate && candidate.snippet, candidate && candidate.excerpt].some((value) => /<memory_system>|dsh:auto-memory/iu.test(asText(value)))
}
function inboxRecordIdOf(cp) {
  const sourceRecordId = asText(cp && cp.sourceRecordId).trim()
  if (sourceRecordId) return sourceRecordId
  const idemKey = asText(cp && cp.idemKey)
  if (idemKey.startsWith('inbox-claim:')) return idemKey.slice('inbox-claim:'.length).trim()
  const sourceRef = asText(cp && cp.sourceRef)
  if (sourceRef.startsWith('inbox:')) return sourceRef.slice('inbox:'.length).trim()
  return ''
}
function makeResult(level, kindLabel, label, checkedAt, warnings, details) {
  return { level, kindLabel, label, ...(details || {}), warnings: uniqueReasons(warnings), checkedAt }
}

export async function resolveCheckpointEvidencePre({ event, cp, cpIndex, workspaceCwd, deps = {}, options = {} } = {}) {
  const checkpoint = cp && typeof cp === 'object' ? cp : {}
  const eventValue = event && typeof event === 'object' ? event : {}
  const now = Number(options.nowMs)
  const checkedAt = Number.isFinite(now) ? now : Date.now()
  const searchHints = extractOriginSearchTokensPre(asText(checkpoint.text), { ...checkpoint, eventId: eventValue.id })
  const warnings = []
  const limitRaw = Number(options.candidateLimit)
  const candidateLimit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 5
  const signal = options.signal
  if (signal && signal.aborted) return makeResult('D', 'unresolved', '未定位原始出处', checkedAt, ['resolution-aborted'], { searchHints: searchHints.map((item) => item.term) })
  const origin = normalizedOrigin(checkpoint.origin)
  let hashMismatch = false
  if (checkpoint.origin && !origin) warnings.push('origin-invalid')
  if (origin) {
    let windowRes = null
    let verifyResult = null
    try {
      if (typeof deps.readWindowFn === 'function') {
        verifyResult = await deps.readWindowFn({ sessionId: origin.sessionId, seqs: [...origin.seqs], workspaceCwd, signal })
        windowRes = verifyResult && verifyResult.window && typeof verifyResult.window === 'object' ? verifyResult.window : verifyResult
      } else if (typeof deps.verifyOriginFn === 'function') {
        verifyResult = await deps.verifyOriginFn({ origin, workspaceCwd, signal })
        windowRes = verifyResult && (verifyResult.window || verifyResult.windowRes) || null
      } else warnings.push('origin-window-unavailable')
    } catch (_) {
      warnings.push(signal && signal.aborted ? 'resolution-aborted' : 'origin-window-unreadable')
      if (signal && signal.aborted) return makeResult('D', 'unresolved', '未定位原始出处', checkedAt, warnings, { searchHints: searchHints.map((item) => item.term) })
    }
    if (verifyResult && (verifyResult.code === 'origin-hash-mismatch' || verifyResult.originVerified === false)) { hashMismatch = true; warnings.push('origin-hash-mismatch') }
    const structural = validateOriginTargetsStrictPre(origin, windowRes)
    warnings.push(...structural.reasons)
    let hashOk = false
    if (windowRes && typeof deps.hashCheckFn === 'function') {
      try { const checkedHash = await deps.hashCheckFn(origin, windowRes); if (checkedHash === true) hashOk = true; else if (checkedHash === false) { hashMismatch = true; warnings.push('origin-hash-mismatch') } else warnings.push('origin-hash-unverified') }
      catch (_) { warnings.push('origin-hash-unverified') }
    } else if (windowRes && windowRes.originVerified === true) hashOk = true
    else if (windowRes && windowRes.originVerified === false) { hashMismatch = true; warnings.push('origin-hash-mismatch') }
    else warnings.push('origin-hash-unverified')
    if (structural.complete && hashOk && !hashMismatch) return makeResult('A', 'verified-dialogue', '查看已核验原话', checkedAt, warnings, { target: { sessionId: origin.sessionId, seqs: [...origin.seqs] } })
    if (!hashMismatch) return makeResult('B', 'write-context', '查看写入时上下文（未完成原话核验）', checkedAt, warnings, { target: { sessionId: origin.sessionId, seqs: [...origin.seqs] } })
  }
  const inboxRecordId = inboxRecordIdOf(checkpoint)
  if (!hashMismatch && inboxRecordId) {
    if (typeof deps.readInboxFn === 'function') {
      try { const inbox = await deps.readInboxFn({ recordId: inboxRecordId, cwd: workspaceCwd, signal }); if (!inbox || inbox.ok === false || inbox.found === false) warnings.push('inbox-record-unreadable'); const linkedEventId = asText(inbox && (inbox.linkedEventId || inbox.record?.linkedEventId)); if (linkedEventId && eventValue.id && linkedEventId !== eventValue.id) warnings.push('inbox-linked-event-mismatch') }
      catch (_) { warnings.push('inbox-record-unreadable') }
    }
    return makeResult('B', 'inbox-source', '查看原始随记', checkedAt, warnings, { inboxRecordId })
  }
  const sourceRef = asText(checkpoint.sourceRef).trim()
  if (!hashMismatch && sourceRef && !sourceRef.toLowerCase().startsWith('auto:')) {
    let verified = options.fileVerified === true
    if (!verified && typeof deps.verifyFileFn === 'function') {
      try { const fileResult = await deps.verifyFileFn({ sourceRef, quoteLine: checkpoint.quoteLine, cwd: workspaceCwd, signal }); verified = !!(fileResult && fileResult.ok === true); if (!verified) warnings.push('file-source-unverified') }
      catch (_) { warnings.push('file-source-unverified') }
    }
    if (verified) return makeResult('B', 'file-source', '查看已核验文件依据', checkedAt, warnings, { sourceRef, line: Number.isInteger(checkpoint.quoteLine) && checkpoint.quoteLine >= 1 ? checkpoint.quoteLine : null })
  }
  if (!hashMismatch && checkpoint.kind === 'water' && typeof checkpoint.idemKey === 'string') {
    const match = /^water:([^:]+):(compact|overflow):(\d+)$/u.exec(checkpoint.idemKey)
    if (match) { let sessionId = ''; try { sessionId = decodeURIComponent(match[1]) } catch (_) {}; const seq = Number(match[3]); if (sessionId && Number.isSafeInteger(seq) && seq > 0) return makeResult('B', 'water-context', '查看水位事件附近对话', checkedAt, warnings, { target: { sessionId, seq } }) }
  }
  if (options.allowRelatedSearch === true && typeof deps.searchCandidatesFn === 'function' && searchHints.length > 0) {
    const at = candidateAt(checkpoint.at)
    const deduped = new Map()
    for (const hint of searchHints.slice(0, 3)) {
      if (signal && signal.aborted) { warnings.push('resolution-aborted'); break }
      try {
        const found = await deps.searchCandidatesFn({ query: hint.term, cwd: workspaceCwd, limit: candidateLimit, signal })
        for (const candidate of candidateRows(found)) {
          if (!candidate || typeof candidate !== 'object' || candidateIsInjected(candidate)) continue
          const sessionId = asText(candidate.sessionId).trim()
          const seq = Number(candidate.seq)
          if (!sessionId || !Number.isSafeInteger(seq) || seq <= 0) continue
          const key = sessionId + '#' + seq
          const foundAt = candidateAt(candidate.at ?? candidate.time)
          const score = at !== null && foundAt !== null ? 1 / (1 + Math.abs(at - foundAt) / 3600000) : 0
          const snippet = asText(candidate.snippet || candidate.excerpt || candidate.text).slice(0, 500)
          const next = { sessionId, seq, at: foundAt, snippet, score }
          const old = deduped.get(key)
          if (!old || next.score > old.score) deduped.set(key, next)
        }
      } catch (_) { warnings.push('related-search-failed') }
    }
    const candidates = [...deduped.values()].sort((a, b) => b.score - a.score || (a.at || 0) - (b.at || 0) || a.sessionId.localeCompare(b.sessionId) || a.seq - b.seq).slice(0, candidateLimit)
    if (candidates.length) return makeResult('C', 'candidate-search', '可能相关的对话（未核验）', checkedAt, warnings, { candidates })
  }
  return makeResult('D', 'unresolved', '未定位原始出处', checkedAt, warnings, { searchHints: searchHints.map((item) => item.term) })
}
