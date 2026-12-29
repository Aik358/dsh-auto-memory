/**
 * Read-only DSH Timeline bridge. Named declarations can be serialized together
 * for the client factory. No imports, clock, subscriptions or retained state.
 */
export const TIMELINE_ADAPTER_STATES = Object.freeze({
  DISABLED: 'disabled',
  HOST_UNSUPPORTED: 'host_unsupported',
  PLUGIN_INACTIVE: 'plugin_inactive',
  NO_SESSION: 'no_session',
  EMPTY: 'empty',
  READY: 'ready',
  DEGRADED: 'degraded',
})

/** Shared wire/file checks, exported for the inline generator. */
export function timelineContractGuards() {
  function record(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    // A host snapshot can come from another realm with its own Object.prototype.
    // Only read own data fields; reject class instances and inherited records.
    return proto === null || proto === Object.prototype ||
      (Object.getPrototypeOf(proto) === null && Object.hasOwn(proto, 'constructor') && proto.constructor?.name === 'Object')
  }
  function id(value) {
    return typeof value === 'string' && value.length <= 80 && value.length > 0 && value.trim() === value
  }
  function time(value) {
    return Number.isFinite(value) && value > 0 && value <= 8640000000000000
  }
  function status(value) {
    return ['pending', 'active', 'paused', 'blocked', 'done', 'retired'].includes(value)
  }
  function priority(value) {
    return value === null || ['P0', 'P1', 'P2', 'P3'].includes(value)
  }
  function done(value) {
    return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) &&
      Number.isFinite(value[1]) && value[1] > 0 && value[0] >= 0 && value[0] <= value[1]
  }
  // Parent-first traversal also identifies cycles without recursion. Children
  // of an unresolved parent never enter the queue, so they never become roots.
  function order(tasks, warn) {
    const byId = new Map(tasks.map(t => [t.id, t]))
    const children = new Map()
    const queue = []
    for (const t of tasks) {
      if (t.parent === null) queue.push(t)
      else {
        const parent = byId.get(t.parent)
        if (!parent || (parent.status === 'retired' && t.status !== 'retired')) {
          warn('invalid_parent')
          continue
        }
        if (!children.has(t.parent)) children.set(t.parent, [])
        children.get(t.parent).push(t)
      }
    }
    for (let i = 0; i < queue.length; i++) {
      for (const child of children.get(queue[i].id) || []) queue.push(child)
    }
    if (queue.length !== tasks.length) warn('unreachable_tasks')
    return queue
  }
  return { record, id, time, status, priority, done, order }
}

export function probeTimelineFace(sessions, sessionId) {
  const S = TIMELINE_ADAPTER_STATES
  let stage = 'binding'
  try {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return { state: S.NO_SESSION, reason: 'missing_session' }
    if (typeof sessions?.binding !== 'function') return { state: S.HOST_UNSUPPORTED, reason: 'missing_binding' }
    const session = sessions.binding(sessionId)?.session
    if (!session) return { state: S.NO_SESSION, reason: 'unbound_session' }
    stage = 'projections'
    const boundId = session.sessionId ?? session.id
    if (boundId != null && boundId !== sessionId) return { state: S.DEGRADED, reason: 'session_mismatch' }
    const projections = session.projections
    if (typeof projections?.faceOf !== 'function') return { state: S.HOST_UNSUPPORTED, reason: 'missing_face_of' }
    stage = 'face'
    const face = projections.faceOf('timeline')
    if (face == null) return { state: S.PLUGIN_INACTIVE, reason: 'missing_face' }
    if (typeof face.getSnapshot !== 'function') return { state: S.DEGRADED, reason: 'invalid_face' }
    return { state: S.READY, reason: null, face }
  } catch {
    return { state: S.DEGRADED, reason: stage + '_failed' }
  }
}

/** Project only display fields. Never spread host objects or forward error text. */
export function normalizeTimelineView(rawView, opts = {}) {
  const S = TIMELINE_ADAPTER_STATES
  const g = timelineContractGuards()
  const warnings = new Set()
  let truncated = false
  function warn(code) { warnings.add(code) }
  function clip(code) { truncated = true; warn(code) }
  function finish(view) {
    const state = warnings.size ? S.DEGRADED : view.trees.length ? S.READY : S.EMPTY
    return { state, reason: warnings.values().next().value ?? null, warnings: [...warnings], truncated, view }
  }
  function limit(key, max) {
    const n = opts?.[key]
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : max
  }
  function fields(input, names, kind) {
    if (!g.record(input)) { warn('invalid_' + kind); return null }
    const keys = names.split(' ')
    const row = Object.create(null)
    for (const key in input) {
      if (!Object.hasOwn(input, key)) continue
      if (!keys.includes(key)) { warn('unknown_' + kind + '_field'); break }
    }
    for (const key of keys) if (Object.hasOwn(input, key)) row[key] = input[key]
    return row
  }
  function list(input, max, kind, tail = false) {
    if (!Array.isArray(input)) { warn('invalid_' + kind); return [] }
    const n = input.length
    if (!Number.isSafeInteger(n) || n < 0) { warn('invalid_' + kind); return [] }
    if (n > max) clip(kind + '_truncated')
    const start = tail ? Math.max(0, n - max) : 0
    const out = []
    for (let i = start; i < Math.min(n, start + max); i++) {
      if (Object.hasOwn(input, i)) out.push(input[i])
      else warn('sparse_' + kind)
    }
    return out
  }
  function text(value, max, kind, required = false) {
    if (typeof value !== 'string') { warn('invalid_' + kind); return '' }
    if (value.length > max) clip(kind + '_truncated')
    const s = value.slice(0, max).trim()
    if (required && !s) warn('empty_' + kind)
    return s
  }
  function timestamp(value) {
    if (g.time(value)) return value
    warn('invalid_timestamp')
    return null
  }
  function unique(row, ids, kind) {
    if (!row || !g.id(row.id) || ids.has(row.id)) { warn('invalid_' + kind + '_id'); return false }
    ids.add(row.id)
    return true
  }
  function readTree(value, ids) {
    const t = fields(value, 'id title description tasks createdAt lastTaskUpdate', 'tree')
    if (!unique(t, ids, 'tree')) return null
    const rows = list(t.tasks, limit('maxTasks', 1000), 'tasks')
    let incomplete = !Array.isArray(t.tasks) || t.tasks.length !== rows.length
    const seen = new Set()
    const tasks = []
    for (const item of rows) {
      const r = fields(item, 'id parent title description status done timeShare remaining mode note details priority createdAt updatedAt history', 'task')
      if (!unique(r, seen, 'task')) continue
      if (!g.status(r.status)) { warn('invalid_status'); continue }
      if (r.parent !== null && !g.id(r.parent)) { warn('invalid_parent'); continue }
      const done = Array.isArray(r.done) && r.done.length === 2 ? [r.done[0], r.done[1]] : null
      if (!g.done(done) || !Number.isFinite(r.timeShare) || r.timeShare <= 0 ||
          (r.status === 'pending' && done[0] !== 0)) {
        warn('invalid_progress')
        continue
      }
      if (r.priority !== undefined && !g.priority(r.priority)) { warn('invalid_priority'); continue }
      if (!['parallel', 'serial'].includes(r.mode) || (r.remaining !== null &&
          (!Number.isFinite(r.remaining) || r.remaining < 0)) || typeof r.description !== 'string' ||
          typeof r.details !== 'string' || (r.history !== undefined && !Array.isArray(r.history))) warn('invalid_task_fields')
      tasks.push({ id: r.id, parent: r.parent, title: text(r.title, 120, 'title', true),
        status: r.status, done, timeShare: r.timeShare,
        priority: r.priority ?? null, note: text(r.note, 400, 'note'),
        createdAt: timestamp(r.createdAt), updatedAt: timestamp(r.updatedAt) })
    }
    const ordered = g.order(tasks, warn)
    if (ordered.length !== rows.length) incomplete = true
    return { id: t.id, title: text(t.title, 120, 'title', true), description: text(t.description, 320, 'description'),
      createdAt: timestamp(t.createdAt), lastTaskUpdate: t.lastTaskUpdate === undefined ? null : timestamp(t.lastTaskUpdate),
      tasks: ordered, incomplete }
  }
  function readReport(value, ids) {
    const r = fields(value, 'id level start end createdAt policy children source toolCount covered contextSeq workMs ranges summary', 'report')
    if (!unique(r, ids, 'report')) return null
    const start = timestamp(r.start)
    const end = timestamp(r.end)
    const summary = fields(r.summary, 'progress uncertainties userActions', 'summary')
    if (!start || !end || start > end || !Number.isInteger(r.level) || r.level < 0 || r.level > 4 ||
        !summary || !['model', 'no-activity'].includes(r.source)) { warn('invalid_report'); return null }
    if (typeof r.policy !== 'string' || [r.toolCount, r.covered, r.contextSeq].some(n => !Number.isInteger(n) || n < 0) ||
        (r.workMs !== undefined && (!Number.isFinite(r.workMs) || r.workMs < 0))) warn('invalid_report_fields')
    if (r.ranges !== undefined) {
      for (const range of list(r.ranges, 512, 'ranges')) {
        if (!Array.isArray(range) || range.length !== 2 || !g.time(range[0]) || !g.time(range[1]) ||
            range[0] < start || range[1] > end || range[0] >= range[1]) {
          warn('invalid_range')
          break
        }
      }
    }
    function lines(key, max) {
      return list(summary[key], max, key).map(s => text(s, 600, key, true)).filter(Boolean)
    }
    const progress = lines('progress', 4)
    if (!progress.length) { warn('missing_progress'); return null }
    const children = list(r.children, 512, 'children').filter(g.id)
    if (children.length !== r.children?.length) warn('invalid_children')
    return { id: r.id, level: r.level, start, end, createdAt: r.createdAt === undefined ? null : timestamp(r.createdAt),
      source: r.source, children, summary: { progress, uncertainties: lines('uncertainties', 5), userActions: lines('userActions', 5) } }
  }
  function readAnnotation(value, ids, treeTasks, reports) {
    const a = fields(value, 'id target text createdAt reply control', 'annotation')
    if (!unique(a, ids, 'annotation')) return null
    const t = fields(a.target, 'kind tree task report', 'target')
    if (!t || !(t.kind === 'report' ? reports.has(t.report) :
      t.kind === 'task' ? treeTasks.get(t.tree)?.has(t.task) :
        t.kind === 'tree' && treeTasks.has(t.tree))) {
      warn('invalid_target')
      return null
    }
    const target = t.kind === 'report' ? { kind: t.kind, report: t.report } : { kind: t.kind, tree: t.tree }
    if (t.kind === 'task') target.task = t.task
    const reply = a.reply === null ? null : fields(a.reply, 'text createdAt', 'reply')
    if (a.control !== undefined) {
      const c = fields(a.control, 'action delivery outcome', 'control')
      if (!c || t.kind === 'report' || !['pause', 'resume'].includes(c.action) ||
          !['sending', 'accepted', 'unknown'].includes(c.delivery)) warn('invalid_control')
      else if (c.outcome !== null) {
        const o = fields(c.outcome, 'status at', 'outcome')
        if (!o || !g.time(o.at) || !['applied', 'completed', 'unavailable', 'answered', 'superseded'].includes(o.status)) {
          warn('invalid_outcome')
        }
      }
    }
    return { id: a.id, target, text: text(a.text, 4000, 'annotation', true), createdAt: timestamp(a.createdAt),
      reply: reply && { text: text(reply.text, 4000, 'reply', true), createdAt: timestamp(reply.createdAt) } }
  }
  try {
    const v = fields(rawView, 'trees annotations activeTreeId reports error sessionId', 'view')
    if (!v) return finish(null)
    if (v.sessionId !== undefined && v.sessionId !== opts?.sessionId) {
      warn('session_mismatch')
      return finish(null)
    }
    const treeIds = new Set()
    const trees = list(v.trees, limit('maxTrees', 16), 'trees').map(t => readTree(t, treeIds)).filter(Boolean)
    const activeTreeId = treeIds.has(v.activeTreeId) ? v.activeTreeId : null
    if (!activeTreeId && (trees.length || v.activeTreeId !== null)) warn('invalid_active_tree')
    const reportIds = new Set()
    const reports = list(v.reports, limit('maxReports', 1024), 'reports', true).map(r => readReport(r, reportIds)).filter(Boolean)
    const treeTasks = new Map(trees.map(t => [t.id, new Set(t.tasks.map(task => task.id))]))
    const retained = new Set(reports.map(r => r.id))
    const annotationIds = new Set()
    const annotations = list(v.annotations, limit('maxAnnotations', 512), 'annotations', true)
      .map(a => readAnnotation(a, annotationIds, treeTasks, retained)).filter(Boolean)
    const error = v.error === null ? null : typeof v.error === 'string' ? 'timeline_error' : 'invalid_error'
    if (error) warn(error)
    return finish({ trees, activeTreeId, annotations, reports, error })
  } catch {
    warn('view_read_failed')
    return finish(null)
  }
}

/** Build a detached card from a single session snapshot, without reading a clock. */
export function projectTimelineCompanionModel(rawView, context = {}) {
  const { view, ...result } = normalizeTimelineView(rawView, context)
  const tree = view?.trees.find(t => t.id === view.activeTreeId)
  if (!tree) return { ...result, model: null }

  // Parent-first for priority inheritance, then bottom-up for weighted progress.
  const groups = new Map()
  const priorities = new Map()
  for (const task of tree.tasks) {
    if (task.status === 'retired') continue
    priorities.set(task.id, task.priority ?? priorities.get(task.parent) ?? null)
    if (!groups.has(task.parent)) groups.set(task.parent, [])
    groups.get(task.parent).push(task)
  }
  const measures = new Map()
  function fraction(id) {
    const children = groups.get(id)
    if (!children) return null
    const max = Math.max(...children.map(t => t.timeShare))
    let weight = 0, sum = 0, complete = true
    for (const t of children) {
      const w = t.timeShare / max
      const part = measures.get(t.id)
      weight += w
      sum += w * part
      if (part !== 1) complete = false
    }
    return complete ? 1 : Math.min(0.9999, sum / weight)
  }
  const counts = { done: 0, active: 0, blocked: 0, pending: 0 }
  const leaves = []
  let pausedCount = 0
  for (let i = tree.tasks.length - 1; i >= 0; i--) {
    const t = tree.tasks[i]
    if (t.status === 'retired') continue
    const group = fraction(t.id)
    if (group !== null) { measures.set(t.id, group); continue }
    measures.set(t.id, t.status === 'done' ? 1 : Math.min(0.9999, t.done[0] / t.done[1]))
    if (t.status === 'paused') pausedCount++
    counts[t.status === 'paused' ? 'pending' : t.status]++
    if (t.status !== 'done' && t.status !== 'paused') leaves.push({ id: t.id, title: t.title,
      status: t.status, note: t.note, updatedAt: t.updatedAt, priority: priorities.get(t.id) })
  }
  leaves.reverse().sort((a, b) => {
    const x = a.priority ?? 'P4', y = b.priority ?? 'P4'
    return x < y ? -1 : x > y ? 1 : Number(b.status === 'active') - Number(a.status === 'active')
  })
  const progress = tree.incomplete ? null : fraction(null)
  const progressPercent = progress === null ? null : progress === 1 ? 100 : Math.min(99, Math.round(progress * 100))
  try {
    const sessionId = context?.sessionId
    const now = context?.nowMs ?? view.reports.reduce((end, r) => Math.max(end, r.end), 0)
    if (!Number.isFinite(now) || now < 0 || (now === 0 && view.reports.length) ||
        (sessionId !== undefined && typeof sessionId !== 'string')) {
      return { ...result, state: 'degraded', reason: 'invalid_context', warnings: [...result.warnings, 'invalid_context'], model: null }
    }
    const reports = view.reports.filter(r => r.end >= now - 604800000 && r.end <= now)
      .sort((a, b) => b.end - a.end || b.level - a.level).slice(0, 5)
    const model = {
      source: 'dsh-timeline', sessionId: sessionId ?? null, readOnly: true,
      boundary: '仅当前会话只读参考 · 非 Auto Memory 事件账本',
      activeTree: { id: tree.id, title: tree.title, description: tree.description,
        createdAt: tree.createdAt, lastTaskUpdate: tree.lastTaskUpdate, incomplete: tree.incomplete },
      counts, pausedCount, progressPercent,
      topActive: leaves.filter(t => t.status === 'active').slice(0, 3),
      topBlocked: leaves.filter(t => t.status === 'blocked').slice(0, 3),
      topP0: leaves.filter(t => t.priority === 'P0').slice(0, 3),
      nextTask: tree.incomplete ? null : leaves.find(t => t.status !== 'blocked') ?? null,
      reports,
    }
    return { ...result, model }
  } catch {
    return { ...result, state: 'degraded', reason: 'context_read_failed', warnings: [...result.warnings, 'context_read_failed'], model: null }
  }
}

/** Only the explicit boolean opt-in can reach the host, even via property getters. */
export function evaluateTimelineAdapterState(input) {
  const S = TIMELINE_ADAPTER_STATES
  function stop(state, reason) {
    return { state, reason, warnings: state === S.DEGRADED ? [reason] : [], truncated: false, model: null }
  }
  let stage = 'options'
  try {
    if (!input || !Object.hasOwn(input, 'enabled') || input.enabled !== true) return stop(S.DISABLED, 'disabled')
    const sessionId = input.sessionId
    if (typeof sessionId !== 'string' || !sessionId.trim()) return stop(S.NO_SESSION, 'missing_session')
    let view = Object.hasOwn(input, 'rawViewOverride') ? input.rawViewOverride : undefined
    if (view === undefined) {
      stage = 'sessions'
      const probe = probeTimelineFace(input.sessions, sessionId)
      if (probe.state !== S.READY) return stop(probe.state, probe.reason)
      stage = 'snapshot'
      view = probe.face.getSnapshot()
      if (view == null) return stop(S.PLUGIN_INACTIVE, 'missing_snapshot')
    }
    return projectTimelineCompanionModel(view, { sessionId, nowMs: input.nowMs })
  } catch {
    return stop(S.DEGRADED, stage + '_failed')
  }
}

/** Validate a portable UTF-8 JSON text. No restore, execution or metadata merge. */
export function parsePortableTimelineJson(input, opts = {}) {
  const g = timelineContractGuards()
  function reject(reason) { return { ok: false, reason, data: null } }
  function shape(value, keys) {
    return g.record(value) && Object.keys(value).every(k => keys.includes(k))
  }
  function string(s, length, required = false) {
    return typeof s === 'string' && s.length <= length && (!required || !!s.trim())
  }
  function optional(obj, key, test) {
    return !Object.hasOwn(obj, key) || test(obj[key])
  }
  function revision(r) {
    const ratio = n => Number.isFinite(n) && n >= 0 && n <= 1
    return shape(r, ['parent', 'title', 'description', 'status', 'done', 'note', 'details', 'priority',
      'at', 'progress', 'previousProgress', 'weight']) &&
      (r.parent === null || g.id(r.parent)) && string(r.title, 120, true) && string(r.description, 320) &&
      g.status(r.status) && g.done(r.done) && string(r.note, 400) && string(r.details, 4000) &&
      optional(r, 'priority', g.priority) && validTime(r.at) && ratio(r.progress) &&
      (r.previousProgress === null || ratio(r.previousProgress)) && Number.isFinite(r.weight) && r.weight > 0
  }
  function validTime(n) { return n === 0 || g.time(n) }
  function note(n) {
    return string(n.text, 4000, true) && optional(n, 'createdAt', validTime)
  }
  if (typeof input !== 'string') return reject('invalid_input')
  let data
  try {
    const max = 2 * 1024 * 1024
    const requested = opts?.maxBytes
    const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, max) : max
    if (input.length > limit || new TextEncoder().encode(input).byteLength > limit) return reject('too_large')
    data = JSON.parse(input)
  } catch {
    return reject('invalid_json')
  }
  if (!g.record(data) || data.format !== 'dsh-timeline-tree') return reject('invalid_format')
  if (data.version !== 1) return reject('unsupported_version')
  if (!shape(data, ['format', 'version', 'title', 'description', 'elapsedMs', 'tasks', 'discussions', 'metadata']) ||
      !string(data.title, 120, true) || !optional(data, 'description', s => string(s, 320)) ||
      !optional(data, 'elapsedMs', n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER) ||
      !optional(data, 'metadata', g.record) || !Array.isArray(data.tasks) || data.tasks.length > 1000) return reject('invalid_file')

  const tasks = []
  const ids = new Set()
  const parents = new Set()
  for (const t of data.tasks) {
    if (!shape(t, ['id', 'parent', 'title', 'description', 'status', 'done', 'weight', 'note', 'details', 'priority', 'history']) ||
        !g.id(t.id) || ids.has(t.id) || !string(t.title, 120, true) ||
        !optional(t, 'parent', p => p === null || g.id(p)) || !optional(t, 'status', g.status) ||
        !optional(t, 'done', g.done) || (t.status === 'pending' && t.done?.[0] > 0) ||
        !optional(t, 'weight', w => Number.isFinite(w) && w > 0) || !optional(t, 'priority', g.priority) ||
        !optional(t, 'description', s => string(s, 320)) || !optional(t, 'note', s => string(s, 400)) ||
        !optional(t, 'details', s => string(s, 4000)) ||
        !optional(t, 'history', h => Array.isArray(h) && h.every(revision))) return reject('invalid_task')
    ids.add(t.id)
    tasks.push({ id: t.id, parent: t.parent ?? null, status: t.status })
    if (t.status !== 'retired') parents.add(t.parent)
  }
  if (data.tasks.some(t => parents.has(t.id) && (t.status !== undefined || t.done !== undefined)) ||
      g.order(tasks, () => {}).length !== tasks.length) return reject('invalid_graph')
  if (!optional(data, 'discussions', rows => Array.isArray(rows) && rows.length <= 10000 &&
    rows.every(n => shape(n, ['task', 'text', 'createdAt', 'reply']) && note(n) &&
      optional(n, 'task', id => ids.has(id)) &&
      optional(n, 'reply', r => shape(r, ['text', 'createdAt']) && note(r))))) return reject('invalid_discussion')
  return { ok: true, reason: null, data }
}
