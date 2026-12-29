/**
 * lib/timeline-backend.js — 进展与记忆右栏时间线的后端纯桥接层（ESM，零全局副作用）
 *
 * 设计纪律：
 *  1. 只读事件库与受控会话窗口/随记，绝不修改 event-store.json 或任何用户文件；
 *  2. A 级严格门禁：verifyOriginWindowSafePre + validateOriginTargetsStrictPre 双重核验，任一字段缺失/截断/部分读取即降级，绝不伪造 A；
 *  3. C 级候选默认关闭（allowRelatedSearch 默认 false）；开启后候选点击必须持服务端短时 hitKey 且在相同 workspaceKey 内，防跨工作区越权读日志；
 *  4. D 级绝不返回任何对话消息或伪造原文；
 *  5. key 与 timeline-history.js 完全同源（复用 projectTimelineHistoryPre 的确定性 checkpoint key 与 checkpointIndex）。
 */

import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { buildTimelineSnapshotPre } from './timeline-snapshot.js'
import { projectTimelineHistoryPre, normalizeDayBoundaryMinutesPre } from './timeline-history.js'
import { validateOriginTargetsStrictPre } from './timeline-evidence.js'
import { readSessionWindow, verifyOriginWindowSafePre, computeSessionWindowOriginDigest, searchSessionTranscript } from './session-transcript.js'
import { resolveCheckpointEvidencePre } from './recall/origin-resolver.js'
import { memDateOfPre } from './event-write.js'

const GRADE_LABELS_PRE = {
  A: 'A | 已核验原话',
  B: 'B | 原随记 / 写入上下文（未核验）',
  C: 'C | 可能相关的对话（未核验）',
  D: 'D | 未定位出处',
}

// ── Short-lived in-memory hitKey store (TTL 10 min, max 512, process-local only) ──
const HIT_TTL_MS_PRE = 10 * 60 * 1000
const HIT_MAX_PRE = 512
const hitStorePre = new Map()

function putHitPre(entry) {
  const now = Date.now()
  for (const [k, v] of hitStorePre.entries()) if (now - v.createdAt > HIT_TTL_MS_PRE) hitStorePre.delete(k)
  if (hitStorePre.size >= HIT_MAX_PRE) {
    const oldest = hitStorePre.keys().next().value
    if (oldest !== undefined) hitStorePre.delete(oldest)
  }
  const hitKey = 'hit_' + randomBytes(10).toString('hex')
  hitStorePre.set(hitKey, { ...entry, createdAt: now })
  return hitKey
}

function takeHitPre(hitKey, expectScopeKey = '') {
  const key = String(hitKey || '')
  const v = hitStorePre.get(key)
  if (!v) return null
  if (Date.now() - v.createdAt > HIT_TTL_MS_PRE) { hitStorePre.delete(key); return null }
  // Bind hitKey to the originating checkpoint (eventId + cpKey) so one checkpoint's candidate token cannot be replayed from another context
  if (expectScopeKey && v.scopeKey && String(v.scopeKey) !== String(expectScopeKey)) return null
  return v
}

export function _clearTimelineHitStoreForTestsPre() { hitStorePre.clear() }

function oneLinePre(s, max = 120) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

function isNonBusinessCpSimplePre(cp) {
  const kind = String((cp && cp.kind) || '')
  return kind === 'water'
}

function eventCheckpointRowsPre(ev) {
  const hist = projectTimelineHistoryPre({
    events: [ev], mode: 'checkpoints', limit: 50000,
    includeWater: true, includeOpsStubs: true,
  })
  return Array.isArray(hist.items) ? hist.items : []
}

function buildCpSummaryPre(cp) {
  if (cp && typeof cp.text === 'string' && cp.text.trim()) return oneLinePre(cp.text, 120)
  if (cp && typeof cp.state === 'string' && cp.state.trim()) return oneLinePre(cp.state, 120)
  if (cp && typeof cp.goal === 'string' && cp.goal.trim()) return oneLinePre(cp.goal, 120)
  return oneLinePre(cp && cp.kind ? cp.kind : '检查点', 60)
}

function normalizeSnapshotForClientPre(snap, events, boundaryMinutes) {
  const evById = new Map((Array.isArray(events) ? events : []).map(e => [String(e.id), e]))
  const focus = (Array.isArray(snap.focus) ? snap.focus : []).map(f => {
    const ev = evById.get(String(f.eventId)) || { checkpoints: [] }
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    const rows = eventCheckpointRowsPre(ev).filter(r => !isNonBusinessCpSimplePre(cps[r.checkpointIndex] || {}))
    const repRow = rows.length ? rows[rows.length - 1] : null
    return {
      ...f,
      title: f.name,
      checkpointCount: cps.filter(cp => !isNonBusinessCpSimplePre(cp)).length,
      representativeKey: repRow ? repRow.key : '',
      statusLabel: f.reason === 'session' ? '进行中' : f.reason === 'bound' ? '进行中' : '最近推进',
    }
  })
  const rawItems = snap.history && Array.isArray(snap.history.items) ? snap.history.items : []
  const items = rawItems.map(it => {
    if (snap.history && snap.history.mode === 'checkpoints') {
      return {
        ...it,
        summary: it.textPreview || it.summary || '',
        text: it.textPreview || it.summary || '',
        title: it.eventName || '',
        at: it.at,
        eventId: it.eventId,
      }
    }
    return {
      ...it,
      eventName: it.name || it.eventName || it.eventId,
      title: it.name || it.eventName || '',
      eventStatus: it.status || it.eventStatus || 'active',
      count: it.cpCount != null ? it.cpCount : (it.count || 0),
      latestAt: it.lastAt || it.latestAt || 0,
      summary: Array.isArray(it.previewLines) ? it.previewLines.join(' · ') : (it.summary || ''),
    }
  })
  return { ...snap, focus, history: { ...snap.history, items }, dayBoundaryMinutes: boundaryMinutes }
}

/**
 * 构建 view=timeline-v1 的快照响应。
 */
export function buildTimelineSnapshotViewPre({
  events = [], sessionId = '', workspaceKey = '', dayBoundaryMinutes = 450,
  mode = 'groups', cursor = null, limit = 30, sessionFocusEventIds = [], focusEventIds = [],
  timeZone = null, includeWater = false,
} = {}) {
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const lim = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Math.floor(Number(limit)))) : 30
  const snap = buildTimelineSnapshotPre({
    events, sessionId, workspaceKey, focusEventIds, sessionFocusEventIds,
    dayBoundaryMinutes: boundary, mode: mode === 'checkpoints' ? 'checkpoints' : 'groups',
    limit: lim, beforeKey: cursor || null, timeZone, includeWater,
    capabilities: { verifyOrigin: true, relatedSearch: false, schedule: true },
  })
  return normalizeSnapshotForClientPre(snap, events, boundary)
}

/**
 * 按记忆日展开某事件的检查点列表（view=timeline-v1 & op=day）。
 */
export function listTimelineDayCheckpointsPre({
  events = [], eventId = '', day = '', dayBoundaryMinutes = 450, limit = 80,
} = {}) {
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const ev = (Array.isArray(events) ? events : []).find(e => e && String(e.id) === String(eventId))
  if (!ev) return { ok: false, status: 404, code: 'event-not-found', items: [] }
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
  const rows = eventCheckpointRowsPre(ev)
  const lim = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Math.floor(Number(limit)))) : 80
  const out = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const cpIdx = Number.isInteger(r.checkpointIndex) ? r.checkpointIndex : -1
    const cp = cps[cpIdx]
    if (!cp || typeof cp !== 'object') continue
    if (isNonBusinessCpSimplePre(cp)) continue
    const at = Number(r.at || cp.at || 0)
    const memDay = memDateOfPre(at, boundary)
    if (day && memDay !== String(day)) continue
    out.push({
      key: r.key,
      checkpointKey: r.key,
      eventId: String(ev.id),
      at,
      time: at,
      day: memDay,
      kind: String(cp.kind || 'log'),
      summary: buildCpSummaryPre(cp),
      text: buildCpSummaryPre(cp),
      hasOrigin: !!(cp.origin && typeof cp.origin === 'object'),
    })
  }
  out.sort((a, b) => (b.at - a.at) || (String(a.key) < String(b.key) ? -1 : 1))
  const total = out.length
  return { ok: true, eventId: String(ev.id), day: String(day || ''), dayBoundaryMinutes: boundary, total, items: out.slice(0, lim) }
}

function mapWindowMessagesPre(windowRes, targetSeqs) {
  if (!windowRes || !Array.isArray(windowRes.messages)) return []
  const tset = new Set((targetSeqs || []).map(Number))
  return windowRes.messages.filter(m => m && typeof m.text === 'string').map(m => ({
    seq: m.seq,
    role: m.role === 'user' ? 'user' : 'assistant',
    text: m.text,
    at: m.timeMs || null,
    time: m.timeMs || null,
    surface: m.surface || 'current',
    legacyUser: !!m.legacyUser,
    humanSource: m.sourceKind === 'user',
    target: tset.has(Number(m.seq)),
  }))
}

/**
 * 读取单条原话证据（view=timeline-v1 & op=verify|window|search）。
 * 所有坐标读取均限定在当前请求工作区授权内。
 */
export async function resolveTimelineEvidenceViewPre({
  events = [], eventId = '', cpKey = '', op = 'verify', hitKey = '',
  sessionId = '', workspaceKey = '', workspaceCwd = '', dayBoundaryMinutes = 450,
  allowRelatedSearch = false, sessionsRoot = '', readInboxFn = null, searchCandidatesFn = null,
  budgetMs = 2500, signal = null,
} = {}) {
  const opNorm = String(op || 'verify')
  const cwd = String(workspaceCwd || '')

  // ── Hit window lookup (C-level candidate drill-down by opaque hitKey) ──
  if (hitKey || opNorm === 'window') {
    const entry = takeHitPre(hitKey, (eventId || cpKey) ? (String(eventId) + '|' + String(cpKey)) : '')
    if (!entry) return { grade: 'D', level: 'D', kindLabel: 'hit-expired', label: GRADE_LABELS_PRE.D, reason: 'hit-expired', warnings: ['候选定位凭据已过期或不存在，请重新搜索'], messages: [], source: null }
    if (workspaceKey && entry.workspaceKey && String(entry.workspaceKey) !== String(workspaceKey)) {
      return { grade: 'D', level: 'D', kindLabel: 'access-denied', label: GRADE_LABELS_PRE.D, reason: 'workspace-mismatch', warnings: ['跨工作区凭据拒绝读取'], messages: [], source: null }
    }
    const w = await readSessionWindow({
      sessionsRoot: sessionsRoot || undefined, sessionId: entry.sessionId, seqs: [entry.seq],
      workspaceCwd: cwd, beforeMessages: 2, afterMessages: 2, budgetMs, signal,
    })
    if (!w || w.ok !== true) {
      return { grade: 'C', level: 'C', kindLabel: 'candidate-search', label: GRADE_LABELS_PRE.C, source: { sessionId: entry.sessionId, seqs: [entry.seq] }, seqs: [entry.seq], messages: [], warnings: ['候选窗口当前不可读（' + String((w && w.code) || 'unavailable') + '）'] }
    }
    return {
      grade: 'C', level: 'C', kindLabel: 'candidate-window', label: GRADE_LABELS_PRE.C, complete: false, partial: !!w.partial,
      source: { sessionId: entry.sessionId, seqs: [entry.seq] }, seqs: [entry.seq],
      messages: mapWindowMessagesPre(w, [entry.seq]), warnings: w.partial ? ['partial-window'] : [],
    }
  }

  const ev = (Array.isArray(events) ? events : []).find(e => e && String(e.id) === String(eventId))
  if (!ev) return { grade: 'D', level: 'D', kindLabel: 'event-not-found', label: GRADE_LABELS_PRE.D, reason: 'event-not-found', messages: [], source: null, warnings: [] }
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
  if (!cps.length) return { grade: 'D', level: 'D', kindLabel: 'no-checkpoint', label: GRADE_LABELS_PRE.D, reason: 'no-checkpoint', messages: [], source: null, warnings: [] }

  const rows = eventCheckpointRowsPre(ev)
  let cpIndex = -1
  if (cpKey) {
    const found = rows.find(r => r.key === cpKey)
    if (found && Number.isInteger(found.checkpointIndex)) cpIndex = found.checkpointIndex
  } else {
    const sorted = rows.slice().sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
    if (sorted[0] && Number.isInteger(sorted[0].checkpointIndex)) cpIndex = sorted[0].checkpointIndex
  }
  const cp = cpIndex >= 0 ? cps[cpIndex] : null
  if (!cp || typeof cp !== 'object') {
    return { grade: 'D', level: 'D', kindLabel: 'checkpoint-not-found', label: GRADE_LABELS_PRE.D, reason: 'checkpoint-not-found-in-event', messages: [], source: null, warnings: ['未在本事件内定位到该检查点键'] }
  }

  const deps = {
    readWindowFn: async ({ sessionId: sid, seqs, workspaceCwd: wc, signal: sig }) => {
      const w = await readSessionWindow({
        sessionsRoot: sessionsRoot || undefined, sessionId: sid, seqs, workspaceCwd: wc || cwd,
        beforeMessages: 2, afterMessages: 2, budgetMs, signal: sig,
      })
      const safe = verifyOriginWindowSafePre({ sessionId: sid, seqs, sourceHash: (cp.origin && cp.origin.sourceHash) || '' }, w)
      return { verified: safe.verified === true, originVerified: safe.verified === true, code: safe.reason, window: w, partial: w && w.partial === true, missingSeqs: (w && w.missingSeqs) || [] }
    },
    hashCheckFn: (origin, windowRes) => {
      if (!windowRes || windowRes.ok !== true || windowRes.partial === true) return false
      const exp = String(origin.sourceHash || '').replace(/^sha256:/, '').toLowerCase()
      const got = computeSessionWindowOriginDigest(String(origin.sessionId), windowRes.messages || [], origin.seqs).toLowerCase()
      return exp.length === 64 && exp === got
    },
    readInboxFn: readInboxFn || undefined,
    searchCandidatesFn: undefined,
  }

  if (allowRelatedSearch === true) {
    if (typeof searchCandidatesFn === 'function') deps.searchCandidatesFn = searchCandidatesFn
    else deps.searchCandidatesFn = async function ({ query, cwd: scwd, limit, signal: ssig }) {
      try {
        const r = await searchSessionTranscript({ query, limit: Math.min(8, limit || 5), currentCwd: scwd || cwd, workspaceScope: 'current', budgetMs: 1500, signal: ssig })
        if (r && Array.isArray(r.hits)) return r.hits
        if (r && Array.isArray(r.items)) return r.items.map(it => ({ sessionId: it.sessionId, seq: it.seq || (it.match && it.match.seq), snippet: it.snippet || (it.match && it.match.snippet), time: it.time || (it.match && it.match.time) }))
        return []
      } catch (_) { return [] }
    }
  }

  let resolved
  try {
    resolved = await resolveCheckpointEvidencePre({
      event: ev, cp, cpIndex, workspaceCwd: cwd, deps,
      options: { allowRelatedSearch: allowRelatedSearch === true, candidateLimit: 5, signal },
    })
  } catch (e) {
    return { grade: 'D', level: 'D', kindLabel: 'resolver-error', label: GRADE_LABELS_PRE.D, reason: 'resolver-error', warnings: [String((e && e.message) || e)], messages: [], source: null }
  }

  const level = resolved && 'ABCD'.includes(resolved.level) ? resolved.level : 'D'
  const warnings = Array.isArray(resolved.warnings) ? resolved.warnings.slice(0, 6) : []

  if (level === 'D') {
    return {
      grade: 'D', level: 'D', kindLabel: resolved.kindLabel || 'unresolved', label: GRADE_LABELS_PRE.D,
      reason: 'unresolved', summary: buildCpSummaryPre(cp), text: buildCpSummaryPre(cp),
      warnings, messages: [], hits: [], source: null,
    }
  }

  if (level === 'A') {
    // Re-read full window with neighbors for A preview (bounded & strict)
    const tSid = String(resolved.target && resolved.target.sessionId || (cp.origin && cp.origin.sessionId) || '')
    const tSeqs = (resolved.target && Array.isArray(resolved.target.seqs)) ? resolved.target.seqs.slice() : (cp.origin && cp.origin.seqs ? cp.origin.seqs.slice() : [])
    const w = await readSessionWindow({
      sessionsRoot: sessionsRoot || undefined, sessionId: tSid, seqs: tSeqs,
      workspaceCwd: cwd, beforeMessages: 1, afterMessages: 1, budgetMs, signal,
    })
    // Final fail-closed check on the preview window itself
    const vCheck = verifyOriginWindowSafePre({ sessionId: tSid, seqs: tSeqs, sourceHash: cp.origin && cp.origin.sourceHash }, w)
    if (vCheck.verified !== true) {
      // Never show A if the exact preview window is not provably verified
      return {
        grade: 'B', level: 'B', kindLabel: 'write-context', label: GRADE_LABELS_PRE.B,
        reason: vCheck.reason || 'preview-window-not-strict', complete: false, partial: !!(w && w.partial),
        source: tSid ? { sessionId: tSid, seqs: tSeqs } : null, seqs: tSeqs,
        messages: w && Array.isArray(w.messages) ? mapWindowMessagesPre(w, tSeqs) : [],
        warnings: [...warnings, 'preview-window-downgraded-to-B'],
      }
    }
    return {
      grade: 'A', level: 'A', kindLabel: 'verified-dialogue', label: GRADE_LABELS_PRE.A,
      complete: true, partial: false, missingSeqs: [],
      source: { sessionId: tSid, seqs: tSeqs }, seqs: tSeqs,
      messages: mapWindowMessagesPre(w, tSeqs), warnings,
    }
  }

  if (level === 'B') {
    const out = {
      grade: 'B', level: 'B', kindLabel: resolved.kindLabel || 'write-context', label: GRADE_LABELS_PRE.B,
      complete: false, warnings, messages: [], source: null, seqs: [],
    }
    if (resolved.inboxRecordId) {
      out.inboxRecordId = resolved.inboxRecordId
      if (typeof readInboxFn === 'function') {
        try {
          const rec = await readInboxFn({ recordId: resolved.inboxRecordId, cwd, signal })
          const linkedId = String((rec && (rec.linkedEventId || (rec.record && rec.record.linkedEventId))) || '').trim()
          if (linkedId && linkedId !== String(eventId)) {
            out.warnings = [...(out.warnings || []), 'inbox-linked-event-mismatch-blocked']
          } else {
            const txt = rec && (rec.text || (rec.record && (rec.record.text || rec.record.content || rec.record.note)) || rec.content)
            if (txt) out.inboxText = String(txt).slice(0, 4000)
            out.inboxRecord = { text: out.inboxText || '' }
          }
        } catch (_) {}
      }
    }
    if (resolved.filePath || resolved.sourceRef) {
      out.filePath = String(resolved.filePath || resolved.sourceRef)
      if (resolved.line) out.line = resolved.line
    }
    const bTarget = resolved.target || null
    if (bTarget && bTarget.sessionId) {
      const seqList = Array.isArray(bTarget.seqs) && bTarget.seqs.length ? bTarget.seqs.slice() : (bTarget.seq ? [bTarget.seq] : [])
      if (seqList.length) {
        const w = await readSessionWindow({
          sessionsRoot: sessionsRoot || undefined, sessionId: String(bTarget.sessionId), seqs: seqList,
          workspaceCwd: cwd, beforeMessages: 2, afterMessages: 2, budgetMs, signal,
        })
        out.source = { sessionId: String(bTarget.sessionId), seqs: seqList }
        out.seqs = seqList
        if (w && Array.isArray(w.messages)) out.messages = mapWindowMessagesPre(w, seqList)
      }
    }
    if (!out.inboxText) out.inboxText = '' // keep undefined-free predictable field? Frontend checks truthy, '' is fine
    if (!out.inboxText && !out.messages.length && !out.filePath) out.summary = buildCpSummaryPre(cp)
    return out
  }

  // level === 'C'
  const cands = Array.isArray(resolved.candidates) ? resolved.candidates.slice(0, 5) : []
  const hits = []
  for (const c of cands) {
    if (!c || !c.sessionId || !Number.isSafeInteger(Number(c.seq))) continue
    const hk = putHitPre({ sessionId: String(c.sessionId), seq: Number(c.seq), workspaceKey: String(workspaceKey || ''), scopeKey: String(eventId || '') + '|' + String(cpKey || '') })
    hits.push({
      hitKey: hk,
      title: '候选对话片段',
      snippet: oneLinePre(c.snippet || c.excerpt || '', 160),
      at: c.at || null,
    })
  }
  return {
    grade: 'C', level: 'C', kindLabel: 'candidate-search', label: GRADE_LABELS_PRE.C,
    complete: false, source: null, seqs: [], messages: [], hits,
    warnings: hits.length ? warnings : [...warnings, '候选检索未命中或当前未开启候选检索'],
  }
}

/**
 * view=timeline-v1 统一请求分发（挂在既有 event-list / event-detail 路由上，新增 HTTP 路由数为 0）。
 * 所有工作区归属检查由调用方在传入 workspaceKey/workspaceCwd/pa 前完成（wsBound===false 已由路由 400）。
 */

/**
 * 按事件 ID 获取单事件详情与全部非水位业务检查点摘要（供点击 #evt_xxx 直达定位，不受分页 30 组限制）。
 * 严格在当前工作区 store 内查找，跨工作区 eventId 一律 404 不泄露。
 */
export function buildTimelineSingleEventViewPre({ events = [], eventId = '', dayBoundaryMinutes = 450, limit = 120 } = {}) {
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const ev = (Array.isArray(events) ? events : []).find(e => e && String(e.id) === String(eventId))
  if (!ev) return { ok: false, status: 404, code: 'event-not-found', error: '当前工作区未找到事件 ' + eventId }
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
  const rows = eventCheckpointRowsPre(ev)
  const out = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const cpIdx = Number.isInteger(r.checkpointIndex) ? r.checkpointIndex : -1
    const cp = cps[cpIdx]
    if (!cp || typeof cp !== 'object' || isNonBusinessCpSimplePre(cp)) continue
    const at = Number(r.at || cp.at || 0)
    out.push({
      key: r.key, checkpointKey: r.key, eventId: String(ev.id), at, time: at,
      day: memDateOfPre(at, boundary), kind: String(cp.kind || 'progress'),
      summary: buildCpSummaryPre(cp), text: buildCpSummaryPre(cp),
      hasOrigin: !!(cp.origin && typeof cp.origin === 'object'),
    })
  }
  out.sort((a, b) => (b.at - a.at) || (String(a.key) < String(b.key) ? -1 : 1))
  const lim = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Math.floor(Number(limit)))) : 120
  const secs = ev.sections && typeof ev.sections === 'object' ? ev.sections : {}
  return {
    ok: true, eventId: String(ev.id), name: String(ev.name || ''), status: String(ev.status || ''),
    summary: typeof ev.summary === 'string' ? ev.summary.slice(0, 600) : '',
    outcome: typeof ev.outcome === 'string' ? ev.outcome.slice(0, 600) : '',
    sections: {
      goal: String(secs.goal || '').slice(0, 400),
      doing: String(secs.doing || '').slice(0, 400),
      deadend: String(secs.deadend || '').slice(0, 400),
      next: String(secs.next || '').slice(0, 400),
    },
    totalCheckpoints: out.length, items: out.slice(0, lim), dayBoundaryMinutes: boundary,
  }
}

export async function handleTimelineViewRequestPre({
  q, endpoint = 'event-list', pa = {}, sid = '', engine = null, readStore = null,
} = {}) {
  const view = q && typeof q.get === 'function' ? String(q.get('view') || '') : ''
  if (view !== 'timeline-v1') return null // caller continues normal legacy handler

  const workspaceKey = String((pa && pa.ws) || '')
  const workspaceCwd = String((pa && pa.ws) || '')
  if (!workspaceKey) return { status: 400, body: { ok: false, error: 'workspace unavailable for this session', code: 'workspace-unbound' } }

  const storePath = path.join(String(pa.handoffDir || ''), 'event-store.json')
  const readFn = typeof readStore === 'function' ? readStore : null
  const store = readFn ? await readFn(storePath) : null
  const events = (store && Array.isArray(store.events)) ? store.events : []

  const boundary = engine && engine.config ? Number(engine.config.dayBoundaryMinutes) : 450
  const op = q.get('op') || ''

  // sessionFocusEventIds: from session binding if stored on events, else empty (snapshot falls back to workspace-recent)
  if (op === 'event') {
    const r = buildTimelineSingleEventViewPre({ events, eventId: q.get('eventId') || q.get('id') || '', dayBoundaryMinutes: boundary, limit: Number(q.get('limit')) || 120 })
    return { status: r.ok ? 200 : (r.status || 404), body: r }
  }

  if (op === 'day' || endpoint === 'event-list' && q.get('eventId')) {
    const r = listTimelineDayCheckpointsPre({
      events, eventId: q.get('eventId') || q.get('id') || '', day: q.get('day') || '',
      dayBoundaryMinutes: boundary, limit: Number(q.get('limit')) || 80,
    })
    return { status: r.ok ? 200 : (r.status || 404), body: r }
  }

  if (op === 'verify' || op === 'window' || op === 'search' || op === 'evidence' || endpoint === 'event-detail') {
    // Verify target event belongs to current workspace's store (already guaranteed since events came from pa.handoffDir storePath!)
    const cfg = (engine && engine.config) || {}
    const evidenceOp = op === 'evidence' ? 'verify' : (op || 'verify')
    const allowRelated = evidenceOp === 'search'
      ? cfg.sessionOriginAllowRelatedSearch === true
      : evidenceOp === 'verify' && cfg.sessionOriginResolveOnDemand === true
    const pDir = (pa && pa.projectDir) ? String(pa.projectDir) : ''
    const readInboxFn = pDir ? async ({ recordId }) => {
      try {
        const { getInboxRecordPre, inboxPathPre } = await import('./memory-inbox.js')
        return await getInboxRecordPre(inboxPathPre(pDir), String(recordId || ''))
      } catch (_) { return null }
    } : null
    const r = await resolveTimelineEvidenceViewPre({
      events, eventId: q.get('eventId') || q.get('id') || '', cpKey: q.get('cpKey') || '',
      op: evidenceOp,
      hitKey: q.get('hitKey') || '',
      sessionId: sid, workspaceKey, workspaceCwd,
      dayBoundaryMinutes: boundary,
      allowRelatedSearch: allowRelated,
      sessionsRoot: undefined,
      readInboxFn,
      budgetMs: 2500,
    })
    return { status: 200, body: r }
  }

  const snap = buildTimelineSnapshotViewPre({
    events, sessionId: sid, workspaceKey, dayBoundaryMinutes: boundary,
    mode: q.get('mode') === 'checkpoints' ? 'checkpoints' : 'groups',
    cursor: q.get('cursor') || q.get('before') || null,
    limit: Number(q.get('limit')) || 30,
    timeZone: q.get('tz') || null,
  })
  return { status: 200, body: snap }
}
