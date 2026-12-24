// Checkpoint origin coordinates: capture, validation, digest stripping, and session-window verification.
import { stripSensitiveSections } from './injection-policy.js'
import { computeSessionWindowOriginDigest } from './session-transcript.js'

export const ORIGIN_SCHEMA_VERSION = 1
export const ORIGIN_NORMALIZATION = 'origin-visible-v1'

// Matches MAX_MESSAGE_KEEP in lib/session-transcript.js.
const MAX_MESSAGE_KEEP = 32 * 1024
const SHA256_HEX_RE = /^sha256:[0-9a-f]{64}$/
const BARE_SHA256_RE = /^[0-9a-f]{64}$/

function safeText(value) {
  const raw = typeof value === 'string' ? value : String(value == null ? '' : value)
  try {
    const cleaned = stripSensitiveSections(raw)
    return typeof cleaned === 'string' ? cleaned : raw
  } catch (_) {
    return raw
  }
}

function joinTextBlocks(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

// Equivalent to session-transcript.js extractCleanMessage for source.kind === 'user'.
// Returns null when readSessionWindow would omit the message from messages[].
function extractUserVisibleText(ev) {
  if (!ev || ev.type !== 'user/message') return null
  const data = ev.data
  if (!data || !data.source || data.source.kind !== 'user') return null
  const text = safeText(joinTextBlocks(data.content))
  if (!text.trim()) return null
  return text.length > MAX_MESSAGE_KEEP ? text.slice(0, MAX_MESSAGE_KEEP) : text
}

export function originForMemoryWrite({ agent, callId, isReplay } = {}) {
  try {
    const s = agent && agent.session
    if (!s || isReplay) return undefined
    const sid = typeof s.id === 'string' ? s.id : ''
    if (!sid || sid.length > 128 || sid.startsWith('pending-') || sid.includes('\0')) return undefined
    if (typeof s.snapshotEvents !== 'function') return undefined
    const events = Array.from(s.snapshotEvents())
    if (!callId) return undefined
    const call = events.filter(e => e?.type === 'tool/call' && e.data?.callId === callId).at(-1)
      || events.filter(e => e?.type === 'tool/ptc-dispatch-start' && e.data?.subCallId === callId).at(-1)
    if (!call || !Number.isSafeInteger(call.seq)) return undefined
    const turnStart = events.filter(e => e?.type === 'turn/start' && Number.isSafeInteger(e.seq) && e.seq < call.seq && Number.isSafeInteger(e.data?.turn) && e.data.turn > 0).at(-1)
    if (!turnStart) return undefined
    const seqs = [...new Set(events.filter(e => e?.type === 'user/message' && e.data?.source?.kind === 'user' && Number.isSafeInteger(e.seq) && e.seq >= turnStart.seq && e.seq < call.seq).map(e => e.seq))].sort((a, b) => a - b)
    if (!seqs.length || seqs.length > 50) return undefined
    const bySeq = new Map()
    for (const e of events) {
      if (e && Number.isSafeInteger(e.seq) && !bySeq.has(e.seq)) bySeq.set(e.seq, e)
    }
    const msgObjs = []
    for (const seq of seqs) {
      const text = extractUserVisibleText(bySeq.get(seq))
      if (text !== null) msgObjs.push({ seq, role: 'user', text })
    }
    const hex = computeSessionWindowOriginDigest(sid, msgObjs, seqs)
    return {
      version: ORIGIN_SCHEMA_VERSION,
      sessionId: sid,
      seqs,
      turn: turnStart.data.turn,
      sourceHash: 'sha256:' + hex,
      normalization: ORIGIN_NORMALIZATION,
    }
  } catch (_) {
    return undefined
  }
}

export function validateAndNormalizeOrigin(raw) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false }
    if (raw.version != null && raw.version !== ORIGIN_SCHEMA_VERSION) return { ok: false }
    const sid = raw.sessionId
    if (typeof sid !== 'string' || !sid || !sid.trim() || sid.length > 128 || sid.startsWith('pending-') || sid.includes('\0')) return { ok: false }
    const seqs = raw.seqs
    if (!Array.isArray(seqs) || seqs.length < 1 || seqs.length > 50) return { ok: false }
    for (let i = 0; i < seqs.length; i++) {
      const n = seqs[i]
      if (!Number.isSafeInteger(n) || n <= 0) return { ok: false }
      if (i > 0 && seqs[i - 1] >= n) return { ok: false }
    }
    const turn = raw.turn
    if (!Number.isInteger(turn) || turn <= 0 || !Number.isSafeInteger(turn)) return { ok: false }
    if (typeof raw.sourceHash !== 'string') return { ok: false }
    let sourceHash = raw.sourceHash.trim()
    if (BARE_SHA256_RE.test(sourceHash)) sourceHash = 'sha256:' + sourceHash
    if (!SHA256_HEX_RE.test(sourceHash)) return { ok: false }
    if (raw.normalization != null && raw.normalization !== ORIGIN_NORMALIZATION) return { ok: false }
    return {
      ok: true,
      origin: {
        version: ORIGIN_SCHEMA_VERSION,
        sessionId: sid,
        seqs: seqs.slice(),
        turn,
        sourceHash,
        normalization: ORIGIN_NORMALIZATION,
      },
    }
  } catch (_) {
    return { ok: false }
  }
}

export function stripOriginForDigest(value) {
  if (Array.isArray(value)) return value.map((item) => stripOriginForDigest(item))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) {
      if (key === 'origin') continue
      out[key] = stripOriginForDigest(value[key])
    }
    return out
  }
  return value
}

export async function verifyCheckpointOrigin({ origin, workspaceCwd, sessionsRoot } = {}) {
  if (!origin) return { verified: false, code: 'origin-missing' }
  if (!workspaceCwd || typeof workspaceCwd !== 'string') return { verified: false, code: 'workspace-unavailable' }
  try {
    const checked = validateAndNormalizeOrigin(origin)
    if (!checked.ok) return { verified: false, code: 'origin-invalid' }
    const clean = checked.origin
    const { readSessionWindow } = await import('./session-transcript.js')
    const res = await readSessionWindow({
      sessionId: clean.sessionId,
      expectedSessionId: clean.sessionId,
      seqs: clean.seqs,
      workspaceCwd,
      radius: 2,
      ...(sessionsRoot ? { sessionsRoot } : {}),
      budgetMs: 8000,
      maxBytesRead: 256 * 1024 * 1024,
      expectedOriginHash: clean.sourceHash.replace(/^sha256:/, ''),
    })
    if (res && res.ok && res.originVerified === true) return { verified: true, window: res }
    return {
      verified: false,
      code: (res && res.code) || 'origin-hash-mismatch',
      ...(res && res.ok ? { window: res } : {}),
    }
  } catch (_) {
    return { verified: false, code: 'origin-verify-error' }
  }
}
