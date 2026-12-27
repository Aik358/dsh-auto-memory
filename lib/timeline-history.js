// timeline-history.js —— 进展与记忆侧栏：历史检查点投影、记忆日分组与 keyset 稳定游标（纯函数，零 IO）。
//
// 设计依据：TIMELINE-SIDEBAR-FINAL.md §3.1/§3.2/§7.2 与 TIMELINE-SIDEBAR-SUPPLEMENT.md §1/§4。
// 纪律：
//   1. 记忆日切分直接复用生产 lib/event-write.js 的 memDateOfPre / dateAtForMemDatePre，绝不另写日界公式。
//   2. 非业务桩排除直接复用 lib/recall-freshness.js 的 isNonBusinessCheckpointPre，与 deriveEventProgressTimesPre 同口径。
//   3. 不按 closed 过滤：过去事实由全部状态事件的检查点 cp.at（或可信 cp.occurredAt）承载。
//   4. 分页使用不透明 keyset 复合游标（sortAt + eventId/groupKey + checkpointIndex），不用数组偏移，翻旧页不受头部新增影响。
//   5. 不修改传入 events / checkpoints，不写回任何字段。

import { memDateOfPre, dateAtForMemDatePre, DEFAULT_DAY_BOUNDARY_MINUTES } from './event-write.js'
import { isNonBusinessCheckpointPre } from './recall-freshness.js'

export const TIMELINE_HISTORY_MODES_PRE = Object.freeze(['groups', 'checkpoints'])
export const DEFAULT_TIMELINE_LIMIT_PRE = 30
const MAX_LIMIT_PRE = 500
const CLOCK_SKEW_MS_PRE = 60000
const GROUP_PREVIEW_CHARS_PRE = 56
const GROUP_OUTCOME_CHARS_PRE = 48
const GROUP_NAME_CHARS_PRE = 64
const GROUP_CP_KEYS_CAP_PRE = 16
const ROW_PREVIEW_CHARS_PRE = 56

function pad2(n) { return (n < 10 ? '0' : '') + n }

/** 规范化日界（与 memDateOfPre 的容错口径一致，额外夹到 0..1439 分钟） */
export function normalizeDayBoundaryMinutesPre(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return DEFAULT_DAY_BOUNDARY_MINUTES
  return Math.min(1439, Math.floor(n))
}

function normalizeLimit(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(MAX_LIMIT_PRE, Math.max(1, Math.floor(n)))
}

/** 确定性字典序（UTF-16 code unit，不受系统 locale 影响） */
export function compareStrPre(a, b) {
  const sa = String(a == null ? '' : a)
  const sb = String(b == null ? '' : b)
  return sa < sb ? -1 : (sa > sb ? 1 : 0)
}

function cleanOneLine(value, maxChars) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (maxChars && s.length > maxChars) return s.slice(0, maxChars)
  return s
}

/** 自然日（本地日历或固定时区偏移显示口径；不影响 memDay） */
export function naturalDayAndHmPre(at, tzOffsetMinutes = null) {
  const offset = Number(tzOffsetMinutes)
  const useOffset = Number.isFinite(offset) && tzOffsetMinutes !== null && tzOffsetMinutes !== '' && tzOffsetMinutes !== false
  const d = useOffset ? new Date(at + Math.floor(offset) * 60000) : new Date(at)
  const y = useOffset ? d.getUTCFullYear() : d.getFullYear()
  const mo = (useOffset ? d.getUTCMonth() : d.getMonth()) + 1
  const day = useOffset ? d.getUTCDate() : d.getDate()
  const h = useOffset ? d.getUTCHours() : d.getHours()
  const mi = useOffset ? d.getUTCMinutes() : d.getMinutes()
  return {
    naturalDay: y + '-' + pad2(mo) + '-' + pad2(day),
    hhmm: pad2(h) + ':' + pad2(mi),
    seconds: useOffset ? d.getUTCSeconds() : d.getSeconds(),
    ms: useOffset ? d.getUTCMilliseconds() : d.getMilliseconds(),
  }
}

/**
 * 高置信补记识别（绝不凭「中午 12 点」单独猜测）：
 *   1. 文本显式以 [补记 / [补写 开头，或显式 cp.backfill/isBackfill === true；
 *   2. 生产 memory_log 补记（lib/index.js:27232–27248）：idemKey 为 log:<date>:<HH:mm>:<hash12>，
 *      且 cp.at 精确等于 dateAtForMemDatePre(date, boundary, 外部日时刻) 合成的整点锚点（秒=0、毫秒=0）；
 *   3. kind='handoff' 且 sourceRef/idemKey 内嵌 YYYY-MM-DD 日期与 cp.at 的自然日、记忆日均不一致；
 *   4. cp.date 显式业务日期且与 cp.at 的记忆日不一致（kind 为 log/handoff）。
 */
export function detectTimelineBackfillPre(cp, at, dayBoundaryMinutes) {
  if (!cp || typeof cp !== 'object') return false
  const text = typeof cp.text === 'string' ? cp.text.trimStart() : ''
  if (/^\[补记/.test(text) || /^\[补写/.test(text)) return true
  if (cp.backfill === true || cp.isBackfill === true) return true
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const memDay = memDateOfPre(at, boundary)
  const nat = naturalDayAndHmPre(at, null).naturalDay
  const idem = typeof cp.idemKey === 'string' ? cp.idemKey : ''
  const m = /^log:(\d{4}-\d{2}-\d{2}):(\d{2}):(\d{2}):[0-9a-f]{12}$/.exec(idem)
  if (m) {
    let synth = null
    try { synth = dateAtForMemDatePre(m[1], boundary, at + 3 * 86400000) } catch (_) { synth = null }
    const atHm = pad2(new Date(at).getHours()) + ':' + pad2(new Date(at).getMinutes())
    const keyHm = m[2] + ':' + m[3]
    // 生产 memory_log 正常写入时 at === nowMs，idemKey 的 HH:mm 与 at 的本地 HH:mm 相同；
    // 补写过去日期时 at 被 dateAtForMemDatePre 落在目标日合成时刻（12:00 或日界），而 idemKey 保留真实写入时分。
    // 要求两者同时成立，绝不凭「中午 12 点」单独猜测。
    if (synth !== null && synth === at && atHm !== keyHm) return true
  }
  if (typeof cp.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cp.date) && cp.date !== memDay && (cp.kind === 'log' || cp.kind === 'handoff')) {
    return true
  }
  if (cp.kind === 'handoff') {
    const sr = typeof cp.sourceRef === 'string' ? cp.sourceRef : ''
    const dm = /(\d{4}-\d{2}-\d{2})/.exec(sr) || /(\d{4}-\d{2}-\d{2})/.exec(idem)
    if (dm && dm[1] !== memDay && dm[1] !== nat) return true
  }
  return false
}

/** 有效事实时间：优先可信 cp.occurredAt（>0 且不超 now+60s），否则 cp.at；非法返回 null */
export function timelineFactAtPre(cp, now = Date.now()) {
  if (!cp || typeof cp !== 'object') return null
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const maxAt = nowMs + CLOCK_SKEW_MS_PRE
  const occ = Number(cp.occurredAt)
  if (cp.occurredAt !== undefined && cp.occurredAt !== null && cp.occurredAt !== '' && Number.isFinite(occ) && occ > 0 && occ <= maxAt) {
    return Math.floor(occ)
  }
  const at = Number(cp.at)
  if (!Number.isFinite(at) || at <= 0 || at > maxAt) return null
  return Math.floor(at)
}

function isWaterCheckpointPre(cp) {
  if (!cp || typeof cp !== 'object') return false
  if (String(cp.kind || '').toLowerCase() === 'water') return true
  return typeof cp.idemKey === 'string' && cp.idemKey.startsWith('water:')
}

function isOpsStubPre(cp) {
  if (isNonBusinessCheckpointPre(cp)) return true
  // R4 文档事务 prepared 阶段只是预备桩，不是成果（补充报告 §3.2）
  if (cp && cp.opId && cp.phase === 'prepared') return true
  return false
}

/**
 * 为单事件生成稳定且不透明的检查点键（与 event.checkpoints 下标对齐的数组）。
 * 依据 FINAL §3.2：优先 checkpointId / 唯一 idemKey，缺少时由内容指纹 + 同元组出现序号生成；
 * append-only 事件在尾部追加不同检查点不会改变既有键，重复文本但不同元组不会互相覆盖。
 */
export function buildEventCheckpointKeysPre(event) {
  const cps = event && Array.isArray(event.checkpoints) ? event.checkpoints : []
  const eid = String((event && event.id) || '')
  const eidShort = eid.replace(/^evt_/, '') || 'ev'
  const seen = new Map()
  const out = new Array(cps.length)
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i] || {}
    const basis = cp.checkpointId != null && cp.checkpointId !== ''
      ? 'id:' + String(cp.checkpointId)
      : (cp.idemKey != null && cp.idemKey !== '' ? 'ik:' + String(cp.idemKey) : 'raw')
    const tupleKey = basis + '|' + String(cp.at == null ? '' : cp.at) + '|' + String(cp.kind || '') + '|' + String(cp.text || '').length + '|' + String(cp.text || '').slice(0, 64)
    const occ = seen.get(tupleKey) || 0
    seen.set(tupleKey, occ + 1)
    // 轻量确定性 FNV-1a 64 位变体（两次 32 位混合成 16 hex），纯同步零依赖
    let h1 = 0x811c9dc5
    let h2 = 0x01000193
    const s = eid + '|' + tupleKey + '|' + occ
    for (let j = 0; j < s.length; j++) {
      const c = s.charCodeAt(j)
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
      h2 = Math.imul(h2 ^ (c + j), 0x85ebca6b) >>> 0
    }
    const hex = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
    out[i] = 'ck:' + eidShort + ':' + hex.slice(0, 12) + (occ > 0 ? '.' + occ : '')
  }
  return out
}

/**
 * 编码 keyset 游标为不透明 base64url 字符串。
 * payload 支持 { mode, at, eventId?, checkpointIndex?, groupKey?, dayBoundaryMinutes? }。
 */
export function encodeTimelineCursorPre(payload = {}) {
  const mode = payload.mode === 'checkpoints' ? 'checkpoints' : 'groups'
  const body = {
    v: 1,
    m: mode,
    a: Number(payload.at),
  }
  if (mode === 'groups') {
    body.k = String(payload.groupKey != null ? payload.groupKey : (payload.key != null ? payload.key : ''))
  } else {
    body.e = String(payload.eventId != null ? payload.eventId : '')
    body.c = String(payload.checkpointKey != null ? payload.checkpointKey : '')
  }
  if (payload.dayBoundaryMinutes !== undefined && payload.dayBoundaryMinutes !== null) {
    body.b = normalizeDayBoundaryMinutesPre(payload.dayBoundaryMinutes)
  }
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url')
}

/**
 * 解码 keyset 游标；非法输入返回 null（绝不抛异常，由路由层决定转 400）。
 */
export function decodeTimelineCursorPre(cursor) {
  if (!cursor) return null
  if (typeof cursor === 'object' && !Array.isArray(cursor)) {
    const at = Number(cursor.a != null ? cursor.a : cursor.at)
    if (!Number.isFinite(at)) return null
    const mode = (cursor.m || cursor.mode) === 'checkpoints' ? 'checkpoints' : 'groups'
    return {
      mode,
      at,
      groupKey: String(cursor.k != null ? cursor.k : (cursor.groupKey != null ? cursor.groupKey : '')),
      eventId: String(cursor.e != null ? cursor.e : (cursor.eventId != null ? cursor.eventId : '')),
      checkpointKey: typeof cursor.checkpointKey === 'string' ? cursor.checkpointKey : (typeof cursor.c === 'string' ? cursor.c : ''),
      checkpointIndex: Number.isFinite(Number(cursor.i != null ? cursor.i : cursor.checkpointIndex)) ? Math.floor(Number(cursor.i != null ? cursor.i : cursor.checkpointIndex)) : 0,
      dayBoundaryMinutes: cursor.b != null ? normalizeDayBoundaryMinutesPre(cursor.b) : (cursor.dayBoundaryMinutes != null ? normalizeDayBoundaryMinutesPre(cursor.dayBoundaryMinutes) : null),
    }
  }
  if (typeof cursor !== 'string') return null
  const trimmed = cursor.trim()
  if (!trimmed || trimmed.length > 2048 || !/^[A-Za-z0-9_-]+={0,2}$/.test(trimmed)) return null
  try {
    const raw = Buffer.from(trimmed, 'base64url').toString('utf8')
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || obj.v !== 1) return null
    const at = Number(obj.a)
    if (!Number.isFinite(at)) return null
    const mode = obj.m === 'checkpoints' ? 'checkpoints' : 'groups'
    return {
      mode,
      at,
      groupKey: typeof obj.k === 'string' ? obj.k : '',
      eventId: typeof obj.e === 'string' ? obj.e : '',
      checkpointKey: typeof obj.c === 'string' ? obj.c : '',
      checkpointIndex: Number.isSafeInteger(Number(obj.i)) ? Number(obj.i) : 0,
      dayBoundaryMinutes: obj.b != null ? normalizeDayBoundaryMinutesPre(obj.b) : null,
    }
  } catch (_) {
    return null
  }
}

/** 组排序比较：lastAt DESC，groupKey ASC（同 lastAt 时 day 必相同，等价于 eventId 字典序升序） */
function compareGroupsPre(a, b) {
  if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt
  return compareStrPre(a.key, b.key)
}

/** 检查点流排序比较：(at DESC, eventId ASC, checkpointKey ASC)。
 *  ★为什么不用数组下标 checkpointIndex 做平局键：当新检查点插入 event.checkpoints 头部时，
 *    所有旧检查点的数组下标整体位移，会导致旧游标在翻第 2 页时重复吐出第 1 页的项。
 *    checkpointKey 仅由检查点自身内容与出现序号哈希生成，与数组位置无关，真正免疫头部插入。 */
function compareRowsPre(a, b) {
  if (a.at !== b.at) return b.at - a.at
  const c = compareStrPre(a.eventId, b.eventId)
  if (c !== 0) return c
  return compareStrPre(a.key, b.key)
}

function groupAfterCursorPre(g, cur) {
  if (g.lastAt < cur.at) return true
  if (g.lastAt > cur.at) return false
  return compareStrPre(g.key, cur.groupKey || '') > 0
}

function rowAfterCursorPre(r, cur) {
  if (r.at < cur.at) return true
  if (r.at > cur.at) return false
  const c = compareStrPre(r.eventId, cur.eventId || '')
  if (c !== 0) return c > 0
  if (cur.checkpointKey) return compareStrPre(r.key, cur.checkpointKey) > 0
  return r.checkpointIndex > (cur.checkpointIndex || 0)
}

function sourceHintOfPre(cp) {
  if (cp && cp.origin && typeof cp.origin === 'object' && typeof cp.origin.sessionId === 'string' && cp.origin.sessionId && Array.isArray(cp.origin.seqs) && cp.origin.seqs.length > 0) return 'verifiable'
  if (cp && (cp.sourceRecordId || String(cp.idemKey || '').startsWith('inbox-claim:') || String(cp.sourceRef || '').startsWith('inbox:'))) return 'nearby'
  if (cp && cp.kind === 'water' && cp.sourceRef === 'auto:water') return 'nearby'
  if (cp && (cp.rawSha256 || cp.normalizedSha256)) return 'nearby'
  if (cp && typeof cp.text === 'string' && cp.text.trim().length >= 4) return 'searchable'
  return 'none'
}

function collectValidRowsPre(events, opts) {
  const { now, dayBoundaryMinutes, tzOffsetMinutes, includeWater, includeOpsStubs } = opts
  const rows = []
  const meta = { eventsSeen: 0, closedEventsIncluded: 0, waterFolded: 0, opsStubsExcluded: 0, invalidTimeExcluded: 0, duplicateIdemExcluded: 0 }
  const list = Array.isArray(events) ? events : (events && Array.isArray(events.events) ? events.events : [])
  for (const ev of list) {
    if (!ev || typeof ev !== 'object') continue
    const eventId = String(ev.id == null ? '' : ev.id)
    if (!eventId) continue
    meta.eventsSeen++
    if (ev.status === 'closed') meta.closedEventsIncluded++
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    const keys = buildEventCheckpointKeysPre(ev)
    const name = String(ev.name == null ? '' : ev.name)
    const status = String(ev.status == null ? '' : ev.status)
    const seenDedupe = new Set()
    for (let i = 0; i < cps.length; i++) {
      const cp = cps[i]
      if (!cp || typeof cp !== 'object') { meta.invalidTimeExcluded++; continue }
      const at = timelineFactAtPre(cp, now)
      if (at === null) { meta.invalidTimeExcluded++; continue }
      if (!includeWater && isWaterCheckpointPre(cp)) { meta.waterFolded++; continue }
      if (!includeOpsStubs && isOpsStubPre(cp)) { meta.opsStubsExcluded++; continue }
      const idem = cp.idemKey != null && String(cp.idemKey) !== '' ? String(cp.idemKey) : ''
      const cid = cp.checkpointId != null && String(cp.checkpointId) !== '' ? String(cp.checkpointId) : ''
      const dedupeId = cid ? 'cid:' + cid : (idem ? 'ik:' + idem : null)
      if (dedupeId) {
        if (seenDedupe.has(dedupeId)) { meta.duplicateIdemExcluded++; continue }
        seenDedupe.add(dedupeId)
      }
      const memDay = memDateOfPre(at, dayBoundaryMinutes)
      const localNat = naturalDayAndHmPre(at, null)
      const nat = tzOffsetMinutes == null ? localNat : naturalDayAndHmPre(at, tzOffsetMinutes)
      // 「次日」指本地自然日已跨午夜但尚未过记忆日日界（与 memDateOfPre 同源时钟比较）
      const cross = localNat.naturalDay > memDay
      const isBackfill = detectTimelineBackfillPre(cp, at, dayBoundaryMinutes)
      const text = typeof cp.text === 'string' ? cp.text : ''
      const timeLabel = isBackfill ? '补记' : (cross ? '次日 ' + localNat.hhmm : (tzOffsetMinutes == null ? localNat.hhmm : nat.hhmm))
      const row = {
        key: keys[i],
        eventId,
        eventName: name,
        eventStatus: status,
        checkpointIndex: i,
        kind: String(cp.kind == null ? 'log' : cp.kind),
        textPreview: cleanOneLine(text, ROW_PREVIEW_CHARS_PRE),
        at,
        day: nat.naturalDay,
        memDay,
        timeLabel,
        sourceHint: sourceHintOfPre(cp),
      }
      if (isBackfill) row.isBackfill = true
      if (cross) row.crossDayMark = '次日 ' + localNat.hhmm
      if (cp.idemKey != null && String(cp.idemKey) !== '') row.idemKey = String(cp.idemKey).slice(0, 96)
      rows.push({ row, cp })
    }
  }
  return { entries: rows, meta }
}

/** 组内预览优先级：有 origin 坐标 > progress/成果类 kind > 结构化 state > 普通文本，再按 at 新到旧 */
function previewScorePre(item) {
  const cp = item.cp
  let score = 0
  if (cp.origin && typeof cp.origin === 'object' && Array.isArray(cp.origin.seqs) && cp.origin.seqs.length > 0) score += 8
  const k = String(cp.kind || '')
  if (k === 'progress') score += 4
  else if (k === 'deadend' || k === 'state' || k === 'decision') score += 2
  if (cp.phase === 'committed') score += 2
  if (typeof cp.state === 'string' && cp.state.trim()) score += 2
  const t = cleanOneLine(cp.text, 0)
  if (t.length >= 12) score += 1
  return score
}


/**
 * 历史检查点投影与记忆日分组（纯函数）。
 * 返回 { mode, items, nextCursor, nextBeforeKey, hasMore, dayBoundaryMinutes, meta }。
 *   - mode='groups'：items 为 DayEventGroup（记忆日 × eventId 聚合，lastAt DESC / key ASC，limit 夹紧 1..500）。
 *   - mode='checkpoints'：items 为扁平检查点流（at DESC / eventId ASC / checkpointIndex ASC）。
 *   - beforeKey（或别名 before）：encodeTimelineCursorPre 产出的不透明游标，严格返回排序在其后的下一页。
 *   - memDay 始终由后端宿主本地生产函数 memDateOfPre(at, dayBoundaryMinutes) 决定；
 *     tzOffsetMinutes 仅在非 null 时影响 day（自然日显示标记）与 hhmm 文案，不重写 memDay（补充报告 §4）。
 */
export function projectTimelineHistoryPre({
  events = [],
  now = Date.now(),
  dayBoundaryMinutes = 450,
  mode = 'groups',
  limit = 30,
  beforeKey = null,
  before = null,
  tzOffsetMinutes = null,
  includeWater = false,
  includeOpsStubs = false,
} = {}) {
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const resolvedMode = mode === 'checkpoints' ? 'checkpoints' : 'groups'
  const lim = normalizeLimit(limit, DEFAULT_TIMELINE_LIMIT_PRE)
  const nowMs = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now()
  const rawCursor = beforeKey != null && beforeKey !== '' ? beforeKey : (before != null && before !== '' ? before : null)
  const cursor = rawCursor != null ? decodeTimelineCursorPre(rawCursor) : null

  const { entries, meta } = collectValidRowsPre(events, {
    now: nowMs,
    dayBoundaryMinutes: boundary,
    tzOffsetMinutes,
    includeWater: includeWater === true,
    includeOpsStubs: includeOpsStubs === true,
  })
  meta.timeZone = tzOffsetMinutes == null ? 'host-local' : ('fixed-offset:' + tzOffsetMinutes)

  if (resolvedMode === 'checkpoints') {
    const rows = entries.map((e) => e.row).sort(compareRowsPre)
    const filtered = cursor ? rows.filter((r) => rowAfterCursorPre(r, cursor)) : rows
    const page = filtered.slice(0, lim)
    const hasMore = filtered.length > page.length
    const nextCursor = hasMore && page.length ? encodeTimelineCursorPre({
      mode: 'checkpoints',
      at: page[page.length - 1].at,
      eventId: page[page.length - 1].eventId,
      checkpointKey: page[page.length - 1].key,
      dayBoundaryMinutes: boundary,
    }) : null
    return { mode: 'checkpoints', items: page, nextCursor, nextBeforeKey: nextCursor, hasMore, dayBoundaryMinutes: boundary, meta }
  }

  // groups 模式
  const groupMap = new Map()
  for (const entry of entries) {
    const r = entry.row
    const gk = r.memDay + '|' + r.eventId
    let bucket = groupMap.get(gk)
    if (!bucket) {
      bucket = { key: gk, day: r.memDay, eventId: r.eventId, eventName: r.eventName, eventStatus: r.eventStatus, items: [], outcome: '' }
      groupMap.set(gk, bucket)
    }
    bucket.items.push(entry)
  }
  const built = []
  const rawEvents = Array.isArray(events) ? events : (events && Array.isArray(events.events) ? events.events : [])
  const outcomeById = new Map()
  for (const ev of rawEvents) {
    if (ev && ev.id != null && typeof ev.outcome === 'string' && ev.outcome.trim()) outcomeById.set(String(ev.id), ev.outcome)
  }
  for (const bucket of groupMap.values()) {
    bucket.items.sort((a, b) => {
      if (a.row.at !== b.row.at) return b.row.at - a.row.at
      return a.row.checkpointIndex - b.row.checkpointIndex
    })
    const lastAt = bucket.items[0].row.at
    let firstAt = lastAt
    for (const it of bucket.items) if (it.row.at < firstAt) firstAt = it.row.at
    const scored = bucket.items.slice().sort((a, b) => {
      const ds = previewScorePre(b) - previewScorePre(a)
      if (ds !== 0) return ds
      if (a.row.at !== b.row.at) return b.row.at - a.row.at
      return a.row.checkpointIndex - b.row.checkpointIndex
    })
    const previewLines = []
    for (const it of scored) {
      const line = cleanOneLine(it.cp.text, GROUP_PREVIEW_CHARS_PRE)
      if (!line || previewLines.includes(line)) continue
      previewLines.push(line)
      if (previewLines.length >= 2) break
    }
    if (previewLines.length === 0) {
      for (const it of scored) {
        const st = cleanOneLine(it.cp.state || it.cp.goal || '', GROUP_PREVIEW_CHARS_PRE)
        if (st && !previewLines.includes(st)) {
          previewLines.push(st)
          if (previewLines.length >= 2) break
        }
      }
    }
    const crossItems = bucket.items.filter((it) => it.row.crossDayMark)
    const allKeys = bucket.items.map((it) => it.row.key)
    const group = {
      key: bucket.key,
      day: bucket.day,
      eventId: bucket.eventId,
      name: cleanOneLine(bucket.eventName, GROUP_NAME_CHARS_PRE),
      status: bucket.eventStatus,
      cpCount: bucket.items.length,
      lastAt,
      firstAt,
      previewLines,
      cpKeys: allKeys.slice(0, GROUP_CP_KEYS_CAP_PRE),
      representativeKey: bucket.items[0].row.key,
    }
    const oc = cleanOneLine(outcomeById.get(bucket.eventId) || '', GROUP_OUTCOME_CHARS_PRE)
    if (oc) group.outcome = oc
    if (crossItems.length) group.crossDayMark = crossItems[0].row.crossDayMark
    if (allKeys.length > GROUP_CP_KEYS_CAP_PRE) group.cpKeysOmitted = allKeys.length - GROUP_CP_KEYS_CAP_PRE
    if (bucket.items.some((it) => it.row.isBackfill)) group.hasBackfill = true
    built.push(group)
  }
  built.sort(compareGroupsPre)
  const filtered = cursor ? built.filter((g) => groupAfterCursorPre(g, cursor)) : built
  const page = filtered.slice(0, lim)
  const hasMore = filtered.length > page.length
  const nextCursor = hasMore && page.length ? encodeTimelineCursorPre({
    mode: 'groups',
    at: page[page.length - 1].lastAt,
    groupKey: page[page.length - 1].key,
    dayBoundaryMinutes: boundary,
  }) : null
  return { mode: 'groups', items: page, nextCursor, nextBeforeKey: nextCursor, hasMore, dayBoundaryMinutes: boundary, meta }
}

/**
 * 事件详情二级抽屉：展开单个事件的检查点完整列表（供细查）。
 * 与侧栏总览不同：详情保留 water 与非业务备注（includeWater/includeOpsStubs 默认 true，与 FINAL §3.2
 * 「原始记录保留在事件详情中」一致），仍默认剔除非法/未来脏时间（includeInvalidTime=true 可查看全部并置后）。
 * day 参数为记忆日 'YYYY-MM-DD'（按 memDateOfPre 过滤，与总览组 day 对齐）。
 */
export function buildEventTimelineDetailPre({
  event,
  day = null,
  dayBoundaryMinutes = 450,
  limit = 50,
  cursor = null,
  includeWater = true,
  includeOpsStubs = true,
  includeInvalidTime = false,
  now = Date.now(),
} = {}) {
  const ev = event && typeof event === 'object' ? event : {}
  const eventId = String(ev.id == null ? '' : ev.id)
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const lim = normalizeLimit(limit, 50)
  const nowMs = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now()
  const cur = cursor != null && cursor !== '' ? decodeTimelineCursorPre(cursor) : null
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
  const keys = buildEventCheckpointKeysPre(ev)
  const items = []
  let excludedInvalid = 0
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i]
    if (!cp || typeof cp !== 'object') { excludedInvalid++; continue }
    const at = timelineFactAtPre(cp, nowMs)
    if (at === null) {
      excludedInvalid++
      if (!includeInvalidTime) continue
    }
    const memDay = at !== null ? memDateOfPre(at, boundary) : null
    if (day != null && day !== '' && memDay !== String(day)) continue
    if (!includeWater && isWaterCheckpointPre(cp)) continue
    if (!includeOpsStubs && isOpsStubPre(cp)) continue
    const effAt = at !== null ? at : 0
    const nat = at !== null ? naturalDayAndHmPre(at, null) : { naturalDay: '', hhmm: '' }
    const cross = at !== null && nat.naturalDay > memDay
    const isBackfill = at !== null ? detectTimelineBackfillPre(cp, at, boundary) : false
    const quad = {}
    for (const qk of ['goal', 'state', 'dead', 'next']) {
      if (typeof cp[qk] === 'string' && cp[qk].trim()) quad[qk] = cp[qk]
    }
    const item = {
      checkpointIndex: i,
      key: keys[i],
      eventId,
      kind: String(cp.kind == null ? 'log' : cp.kind),
      text: typeof cp.text === 'string' ? cp.text : '',
      textPreview: cleanOneLine(cp.text || cp.state || cp.goal || '', 120),
      panels: Array.isArray(cp.panels) ? cp.panels.filter((p) => p && typeof p === 'object').map((p) => ({ kind: String(p.kind || ''), text: String(p.text == null ? '' : p.text) })) : [],
      sections: cp.sections && typeof cp.sections === 'object' ? cp.sections : (Object.keys(quad).length ? quad : undefined),
      at: at !== null ? at : (Number.isFinite(Number(cp.at)) ? Number(cp.at) : 0),
      memDay,
      day: nat.naturalDay,
      timeLabel: at === null ? '时间无效' : (isBackfill ? '补记' : (cross ? '次日 ' + nat.hhmm : nat.hhmm)),
      sourceHint: sourceHintOfPre(cp),
      timeValid: at !== null,
    }
    if (!item.sections) delete item.sections
    if (isBackfill) item.isBackfill = true
    if (cross) item.crossDayMark = '次日 ' + nat.hhmm
    if (cp.sourceRef != null && cp.sourceRef !== '') item.sourceRef = String(cp.sourceRef)
    if (cp.sourceRecordId != null && cp.sourceRecordId !== '') item.sourceRecordId = String(cp.sourceRecordId)
    if (cp.idemKey != null && cp.idemKey !== '') item.idemKey = String(cp.idemKey)
    if (cp.origin && typeof cp.origin === 'object') item.origin = cp.origin
    if (cp.quoteLine != null && Number.isFinite(Number(cp.quoteLine)) && Number(cp.quoteLine) > 0) item.quoteLine = Math.floor(Number(cp.quoteLine))
    if (cp.quoteRef != null && cp.quoteRef !== '') item.quoteRef = String(cp.quoteRef)
    if (cp.rel != null && cp.rel !== '') item.rel = String(cp.rel)
    if (cp.checkpointId != null && cp.checkpointId !== '') item.checkpointId = String(cp.checkpointId)
    if (cp.opId != null && cp.opId !== '') { item.opId = String(cp.opId); item.phase = String(cp.phase || '') }
    if (!includeWater && item.kind === 'water') continue
    items.push(item)
  }
  items.sort((a, b) => {
    if (a.timeValid !== b.timeValid) return a.timeValid ? -1 : 1
    if (a.at !== b.at) return b.at - a.at
    return compareStrPre(a.key, b.key)
  })
  const afterCursor = cur
    ? items.filter((it) => it.timeValid && (it.at < cur.at || (it.at === cur.at && (compareStrPre(eventId, cur.eventId || eventId) > 0 || ((cur.eventId || eventId) === eventId && (cur.checkpointKey ? compareStrPre(it.key, cur.checkpointKey) > 0 : it.checkpointIndex > cur.checkpointIndex))))))
    : items
  const page = afterCursor.slice(0, lim)
  const hasMore = afterCursor.length > page.length
  const nextCursor = hasMore && page.length ? encodeTimelineCursorPre({
    mode: 'checkpoints',
    at: page[page.length - 1].at,
    eventId: eventId,
    checkpointKey: page[page.length - 1].key,
    dayBoundaryMinutes: boundary,
  }) : null
  const out = {
    eventId,
    name: String(ev.name == null ? '' : ev.name),
    status: String(ev.status == null ? '' : ev.status),
    day: day != null && day !== '' ? String(day) : null,
    dayBoundaryMinutes: boundary,
    items: page,
    nextCursor,
    hasMore,
    totalMatched: items.length,
    excludedInvalidCount: excludedInvalid,
  }
  if (ev.outcome != null && String(ev.outcome).trim()) out.outcome = String(ev.outcome)
  Object.defineProperty(out, 'checkpoints', { value: page, enumerable: false, configurable: true })
  return out
}