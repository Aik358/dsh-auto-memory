// timeline-snapshot.js —— 进展与记忆侧栏轻量聚合快照组装（纯函数，供 Lead 接到 /event-list?view=timeline-v1）。
//
// 设计依据：TIMELINE-SIDEBAR-FINAL.md §3.1/§7.2 与 TIMELINE-SIDEBAR-SUPPLEMENT.md §1/§4。
// 焦点红线（FINAL §3.1）：121 个 active 绝不能全倒进「现在」——
//   ① sessionFocusEventIds 中属于本工作区且 status==='active' 的事件 → reason='session'（当前会话推进）；
//   ② focusEventIds 中存在且 active 的事件 → reason='bound'（显式绑定）；
//   ③ 仅当 ①② 均为空时，按 deriveEventProgressTimesPre 的 tBiz（真实业务进展，而非 updatedAt 审计刷新）
//      取最多 2 个最近活跃 active 事件 → reason='workspace-recent'（UI 文案须标「最近推进」，绝不冒充「正在做」）。
//   总数夹紧最多 3 个（1 主 + 2 次）。
//
// 未绑定作用域约定（供路由层接线）：
//   - sessionId 为空：默认返回安全空快照（不抛异常，UI 可直接渲染空焦点/空历史，不写工作区缓存）；
//   - workspaceKey 为空（含未绑定）：同样返回安全空快照（history.items=[]、focus=[]、upcomingActions=[]、nextCursor=null），
//     绝不使用任何全局/上一工作区缓存冒充；
//   - 路由层若传 strictScope: true，上述两种未绑定情况会抛出带 code 与 status=400 的 Error，由 handler 转 HTTP 400：
//       code='session-required'（缺 sessionId）或 code='workspace-unbound'（缺 workspaceKey）。
//   - 历史游标分页（before != null）是只读 keyset 翻页，不依赖跨页服务端状态，切换 focus 不会使历史游标漂移。

import { createHash } from 'node:crypto'
import { deriveEventProgressTimesPre } from './recall-freshness.js'
import {
  projectTimelineHistoryPre,
  normalizeDayBoundaryMinutesPre,
  DEFAULT_TIMELINE_LIMIT_PRE,
} from './timeline-history.js'

export const TIMELINE_SNAPSHOT_SCHEMA_PRE = 'dam.timeline.v1'
export const MAX_FOCUS_ITEMS_PRE = 3
export const MAX_WORKSPACE_RECENT_FOCUS_PRE = 2
export const MAX_UPCOMING_ACTIONS_PRE = 10
const FOCUS_TEXT_CHARS_PRE = 120
const FOCUS_NAME_CHARS_PRE = 120
const UPCOMING_LABEL_CHARS_PRE = 80

function oneLine(value, maxChars = 0) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return maxChars > 0 && s.length > maxChars ? s.slice(0, maxChars) : s
}

function isMeaningfulTextPre(value) {
  const s = oneLine(value, 0)
  if (!s) return false
  return !/^(?:无|无。|（无）|\(无\)|暂无|暂无。|待补充|-|--|—|none|null|n\/a)$/i.test(s)
}

function makeScopeError(code, message) {
  const err = new Error(message || code)
  err.code = code
  err.status = 400
  err.statusCode = 400
  return err
}

/** 导出作用域校验辅助（Lead 路由层也可单独调用）：返回 null 或带 status=400 的 Error */
export function checkTimelineScopePre({ sessionId, workspaceKey } = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return makeScopeError('session-required', 'timeline-v1 requires sessionId')
  if (typeof workspaceKey !== 'string' || !workspaceKey.trim()) return makeScopeError('workspace-unbound', 'workspace unavailable for this session')
  return null
}

function belongsToWorkspace(ev, workspaceKey) {
  if (!ev || typeof ev !== 'object') return false
  // 若事件对象显式携带 workspaceKey / ws 字段（防御跨工作区串数据测试/脏输入），必须与请求工作区一致
  if (ev.workspaceKey != null && String(ev.workspaceKey) !== '' && workspaceKey != null && String(ev.workspaceKey) !== String(workspaceKey)) return false
  return true
}

function computeSnapshotVersionPre(events, dayBoundaryMinutes) {
  const list = Array.isArray(events) ? events : []
  let maxUpdatedAt = 0
  let maxCpAt = 0
  for (const ev of list) {
    if (!ev || typeof ev !== 'object') continue
    const u = Number(ev.updatedAt)
    if (Number.isFinite(u) && u > maxUpdatedAt) maxUpdatedAt = u
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    for (const cp of cps) {
      if (!cp || typeof cp !== 'object') continue
      const a = Number(cp.at)
      if (Number.isFinite(a) && a > maxCpAt) maxCpAt = a
    }
  }
  const basis = [list.length, maxUpdatedAt, maxCpAt, dayBoundaryMinutes].join('|')
  return 'tl1-' + createHash('sha256').update(basis, 'utf8').digest('hex').slice(0, 16)
}

function toFocusItemPre(ev, reason, nowMs, tBiz) {
  const sections = (ev.sections && typeof ev.sections === 'object') ? ev.sections : {}
  const item = {
    eventId: String(ev.id),
    name: oneLine(ev.name, FOCUS_NAME_CHARS_PRE) || String(ev.id),
    reason,
  }
  if (isMeaningfulTextPre(sections.doing)) item.doing = oneLine(sections.doing, FOCUS_TEXT_CHARS_PRE)
  if (isMeaningfulTextPre(sections.next)) item.next = oneLine(sections.next, FOCUS_TEXT_CHARS_PRE)
  item.lastProgressAt = Number.isFinite(Number(tBiz)) && Number(tBiz) > 0 ? Number(tBiz) : null
  void nowMs
  return item
}

function selectFocusEventsPre(list, { focusEventIds, sessionFocusEventIds, workspaceKey, nowMs }) {
  const byId = new Map()
  for (const ev of list) {
    if (!ev || typeof ev !== 'object' || ev.id == null || !String(ev.id)) continue
    if (!belongsToWorkspace(ev, workspaceKey)) continue
    byId.set(String(ev.id), ev)
  }
  const picked = []
  const seen = new Set()
  const pushId = (rawId, reason) => {
    const id = String(rawId == null ? '' : rawId).trim()
    if (!id || seen.has(id)) return
    const ev = byId.get(id)
    if (!ev || ev.status !== 'active') return
    seen.add(id)
    const prog = deriveEventProgressTimesPre(ev, nowMs)
    picked.push({ ev, reason, tBiz: prog.tBiz })
  }

  // ① 当前会话焦点（按传入顺序）
  if (Array.isArray(sessionFocusEventIds)) {
    for (const id of sessionFocusEventIds) pushId(id, 'session')
  }
  // ② 显式绑定焦点（按传入顺序，与 ① 去重）
  if (Array.isArray(focusEventIds)) {
    for (const id of focusEventIds) pushId(id, 'bound')
  }

  // ③ 前两者均无有效结果时，才从工作区最近业务进展取最多 2 个 active（reason='workspace-recent'）
  if (picked.length === 0) {
    const recent = []
    for (const ev of byId.values()) {
      if (ev.status !== 'active') continue
      const prog = deriveEventProgressTimesPre(ev, nowMs)
      if (!Number.isFinite(prog.tBiz) || prog.tBiz <= 0) continue
      recent.push({ ev, reason: 'workspace-recent', tBiz: prog.tBiz })
    }
    recent.sort((a, b) => {
      if (a.tBiz !== b.tBiz) return b.tBiz - a.tBiz
      const ai = String(a.ev.id), bi = String(b.ev.id)
      return ai < bi ? -1 : (ai > bi ? 1 : 0)
    })
    for (const item of recent.slice(0, MAX_WORKSPACE_RECENT_FOCUS_PRE)) {
      if (!seen.has(String(item.ev.id))) {
        seen.add(String(item.ev.id))
        picked.push(item)
      }
    }
  }

  // 总数夹紧最多 3 个（1 主 + 2 次）
  const top = picked.slice(0, MAX_FOCUS_ITEMS_PRE)
  return {
    focus: top.map((p) => toFocusItemPre(p.ev, p.reason, nowMs, p.tBiz)),
    focusEvents: top.map((p) => p.ev),
  }
}

function buildUpcomingActionsPre(focusEvents) {
  const out = []
  const seen = new Set()
  for (const ev of focusEvents) {
    if (!ev || !ev.sections || typeof ev.sections !== 'object') continue
    const raw = ev.sections.next
    if (!isMeaningfulTextPre(raw)) continue
    const label = oneLine(raw, UPCOMING_LABEL_CHARS_PRE)
    if (!label) continue
    const key = String(ev.id) + '|' + label
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ eventId: String(ev.id), label })
    if (out.length >= MAX_UPCOMING_ACTIONS_PRE) break
  }
  return out
}

/**
 * 组装 dam.timeline.v1 聚合快照（纯函数、无副作用、不扇出读详情、不带大段 checkpoints 正文）。
 */
export function buildTimelineSnapshotPre({
  events = [],
  sessionId = '',
  workspaceKey = '',
  focusEventIds = [],
  sessionFocusEventIds = [],
  dayBoundaryMinutes = 450,
  mode = 'groups',
  limit = DEFAULT_TIMELINE_LIMIT_PRE,
  before = null,
  beforeKey = null,
  now = Date.now(),
  capabilities = {},
  timeZone = null,
  includeWater = false,
  includeOpsStubs = false,
  strictScope = false,
  historyMeta = false,
} = {}) {
  const boundary = normalizeDayBoundaryMinutesPre(dayBoundaryMinutes)
  const resolvedMode = mode === 'checkpoints' ? 'checkpoints' : 'groups'
  const tzLabel = (typeof timeZone === 'string' && timeZone.trim()) ? timeZone.trim() : 'host-local'
  const nowMs = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now()

  const capOut = { verifyOrigin: true, relatedSearch: false, schedule: false }
  if (capabilities && typeof capabilities === 'object') {
    for (const [k, v] of Object.entries(capabilities)) {
      if (typeof v === 'boolean') capOut[k] = v
    }
  }

  const scopeErr = checkTimelineScopePre({ sessionId, workspaceKey })
  if (scopeErr) {
    if (strictScope === true) throw scopeErr
    const emptyHistory = projectTimelineHistoryPre({ events: [], now: nowMs, dayBoundaryMinutes: boundary, mode: resolvedMode, limit: 0 })
    return {
      schema: TIMELINE_SNAPSHOT_SCHEMA_PRE,
      version: computeSnapshotVersionPre([], boundary),
      scope: { sessionId: typeof sessionId === 'string' ? sessionId : '', workspaceKey: typeof workspaceKey === 'string' ? workspaceKey : '', timeZone: tzLabel },
      focus: [],
      upcomingActions: [],
      history: { mode: resolvedMode, items: emptyHistory.items },
      nextCursor: null,
      capabilities: capOut,
      timeBasis: { dayBoundaryMinutes: boundary, timeZone: tzLabel, historyDayBasis: 'memory-day' },
      scopeState: scopeErr.code,
    }
  }

  const list = Array.isArray(events) ? events : (events && Array.isArray(events.events) ? events.events : [])
  const { focus, focusEvents } = selectFocusEventsPre(list, {
    focusEventIds,
    sessionFocusEventIds,
    workspaceKey,
    nowMs,
  })
  const upcomingActions = buildUpcomingActionsPre(focusEvents)

  const cursorInput = before != null && before !== '' ? before : (beforeKey != null && beforeKey !== '' ? beforeKey : null)
  const hist = projectTimelineHistoryPre({
    events: list,
    now: nowMs,
    dayBoundaryMinutes: boundary,
    mode: resolvedMode,
    limit,
    beforeKey: cursorInput,
    includeWater,
    includeOpsStubs,
  })

  const historyOut = { mode: resolvedMode, items: hist.items }
  if (historyMeta === true) {
    historyOut.meta = hist.meta
    historyOut.hasMore = hist.hasMore
  }

  const snapshot = {
    schema: TIMELINE_SNAPSHOT_SCHEMA_PRE,
    version: computeSnapshotVersionPre(list, boundary),
    scope: {
      sessionId: String(sessionId).trim(),
      workspaceKey: String(workspaceKey).trim(),
      timeZone: tzLabel,
    },
    focus,
    upcomingActions,
    history: historyOut,
    nextCursor: hist.nextCursor || null,
    capabilities: capOut,
    timeBasis: {
      dayBoundaryMinutes: boundary,
      timeZone: tzLabel,
      historyDayBasis: 'memory-day',
    },
  }
  return snapshot
}