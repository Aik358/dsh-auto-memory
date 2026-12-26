/**
 * memory-views.js —— 统一只读视图投影引擎（mv1）
 *
 * 纪律：纯函数、零磁盘 IO、零实时时钟；同输入永远输出逐字节相同文本。
 */

import { createHash } from 'node:crypto'

export const VIEW_RENDERER_VERSION = "mv1"

const DEFAULT_DAY_BOUNDARY_MINUTES = 450

function pad2(n) { return (n < 10 ? "0" : "") + n }

function normBoundary(boundaryMinutes) {
  const b = Number(boundaryMinutes)
  return Number.isFinite(b) && b >= 0 && b <= 1439 ? Math.floor(b) : DEFAULT_DAY_BOUNDARY_MINUTES
}

/** 与 event-write.js memDateOfPre 同口径（本地时区 + 日界分钟） */
function memDateOf(ms, boundaryMinutes) {
  const boundary = normBoundary(boundaryMinutes)
  const d = new Date(Number(ms) || 0)
  if (d.getHours() * 60 + d.getMinutes() < boundary) d.setDate(d.getDate() - 1)
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate())
}

function hhmmOf(ms) {
  const d = new Date(Number(ms) || 0)
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes())
}

function fullTimeOf(ms) {
  const d = new Date(Number(ms) || 0)
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + hhmmOf(ms)
}

/** 码点安全截断到 n 个 UTF-16 码元内（含省略号） */
function cutPre(s, n) {
  const src = String(s == null ? "" : s)
  if (src.length <= n) return src
  if (n <= 1) return "…"
  let end = n - 1
  const code = src.charCodeAt(end)
  if (code >= 0xdc00 && code <= 0xdfff) end -= 1
  return src.slice(0, Math.max(0, end)) + "…"
}

/** 折叠换行为「；」并压成单行 */
function oneLineSemiPre(text, maxChars = 160) {
  const s = String(text == null ? "" : text)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s*[\r\n]+\s*/g, "；")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^(?:；)+|(?:；)+$/g, "")
    .trim()
  return cutPre(s, maxChars)
}

function inlinePre(text, maxChars = 120) {
  return oneLineSemiPre(text, maxChars).replace(/；/g, " ")
}

function arrPre(v) { return Array.isArray(v) ? v : [] }

function sortByIdPre(list) {
  return arrPre(list).slice().sort((a, b) => {
    const ai = String((a && a.id) || "")
    const bi = String((b && b.id) || "")
    return ai < bi ? -1 : ai > bi ? 1 : 0
  })
}

function normSectionsPre(sections) {
  const s = sections && typeof sections === "object" ? sections : {}
  return {
    goal: String(s.goal == null ? "" : s.goal),
    doing: String(s.doing == null ? "" : s.doing),
    deadend: String(s.deadend == null ? "" : s.deadend),
    next: String(s.next == null ? "" : s.next),
  }
}

function normCheckpointsForHashPre(ev) {
  return arrPre(ev && ev.checkpoints).map((cp) => ({
    at: Number(cp && cp.at) || 0,
    kind: String((cp && cp.kind) || ""),
    text: String((cp && cp.text) == null ? "" : (cp && cp.text)),
    idemKey: cp && cp.idemKey != null ? String(cp.idemKey) : null,
  }))
}

export function computeViewsSourceHashPre(input = {}) {
  const events = sortByIdPre(input && input.events).map((ev) => ({
    id: String((ev && ev.id) || ""),
    status: String((ev && ev.status) || ""),
    name: String((ev && ev.name) || ""),
    summary: String((ev && ev.summary) == null ? "" : (ev && ev.summary)),
    sections: normSectionsPre(ev && ev.sections),
    updatedAt: Number(ev && ev.updatedAt) || 0,
    checkpoints: normCheckpointsForHashPre(ev),
  }))
  const inboxRecords = sortByIdPre(input && input.inboxRecords).map((r) => ({
    id: String((r && r.id) || ""),
    memDate: String((r && r.memDate) || ""),
    text: String((r && r.text) == null ? "" : (r && r.text)),
    status: String((r && r.status) || ""),
    linkedEventId: r && r.linkedEventId != null ? String(r.linkedEventId) : null,
  }))
  const canonical = JSON.stringify({ events, inboxRecords })
  return createHash("sha256").update(canonical, "utf8").digest("hex")
}

function cpLinkedToInbox(cp, rec) {
  if (!cp || !rec) return false
  const recId = String(rec.id || "")
  if (!recId) return false
  if (cp.sourceRecordId != null && String(cp.sourceRecordId) === recId) return true
  if (cp.idemKey != null && String(cp.idemKey).includes(recId)) return true
  return false
}

export function renderDayLogMarkdownPre(input = {}) {
  const date = String((input && input.date) || "")
  const boundary = normBoundary(input && input.dayBoundaryMinutes)
  const events = arrPre(input && input.events)
  const inbox = arrPre(input && input.inboxRecords)
  // Map of recId -> current linkedEventId (claimed destination) so reassigned copies on old events do not duplicate the body
  const _linkedTo = Object.create(null)
  for (const _r of inbox) if (_r && _r.id) _linkedTo[String(_r.id)] = _r.linkedEventId ? String(_r.linkedEventId) : null
  const rows = []

  for (const ev of events) {
    if (!ev || !ev.id) continue
    for (const cp of arrPre(ev.checkpoints)) {
      if (!cp || !Number.isFinite(Number(cp.at))) continue
      const kind = String(cp.kind || "")
      if (kind !== "log" && kind !== "progress") continue
      if (cp.idemKey != null && String(cp.idemKey).startsWith("curate:")) continue
      // If checkpoint is an inbox-claim copy whose record was later reassigned to another event, suppress duplicate body on this non-destination event
      const _recRef = cp.sourceRecordId != null ? String(cp.sourceRecordId) : ((cp.idemKey && String(cp.idemKey).match(/^inbox-claim:(rec_[0-9a-f]+)/)) ? String(cp.idemKey).match(/^inbox-claim:(rec_[0-9a-f]+)/)[1] : "")
      if (_recRef && _linkedTo[_recRef] && _linkedTo[_recRef] !== String(ev.id) && String(cp.idemKey || "").indexOf("inbox-reassign-notice:") !== 0) continue
      if (memDateOf(cp.at, boundary) !== date) continue
      const body = oneLineSemiPre(cp.text, 160)
      if (!body) continue
      rows.push({
        at: Number(cp.at),
        sortKey: "e:" + String(ev.id) + ":" + String(cp.idemKey || cp.at),
        line: "- " + hhmmOf(cp.at) + " " + body + " [" + String(ev.id) + "]",
      })
    }
  }

  for (const rec of inbox) {
    if (!rec || !rec.id) continue
    if (String(rec.memDate || "") !== date) continue
    if (String(rec.status || "") === "archived") continue
    // Crash-window dedup: regardless of claimed/unassigned status, if a checkpoint with this record's
    // pointer (sourceRecordId or idemKey inbox-claim:<id> / inbox:<id>) already exists, render only ONE copy.
    // Status label on the Inbox row stays honest (still shows unassigned if not yet marked claimed).
    const dup = events.some((ev) => arrPre(ev && ev.checkpoints).some((cp) => cpLinkedToInbox(cp, rec)))
    if (dup) continue
    const claimed = String(rec.status || "") === "claimed" || !!rec.linkedEventId
    const body = oneLineSemiPre(rec.text, 160)
    if (!body) continue
    const at = Number.isFinite(Number(rec.at)) ? Number(rec.at) : 0
    const tag = claimed
      ? " [已关联:" + String(rec.linkedEventId || "") + "]"
      : " [inbox:" + String(rec.id) + "]"
    rows.push({
      at,
      sortKey: "i:" + String(rec.id),
      line: "- " + hhmmOf(at) + " " + body + tag,
    })
  }

  rows.sort((a, b) => (a.at - b.at) || (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
  const head = "# " + date + "\n"
  return rows.length ? head + rows.map((r) => r.line).join("\n") + "\n" : head
}

function sortedCpsPre(event) {
  return arrPre(event && event.checkpoints).slice().sort((a, b) => {
    const at = Number(a && a.at) || 0
    const bt = Number(b && b.at) || 0
    return at - bt
  })
}

export function renderEventHandoffViewPre(input = {}) {
  const event = (input && input.event) || {}
  const id = String(event.id || "")
  const name = inlinePre(event.name || "(未命名事件)", 120) || "(未命名事件)"
  const sections = normSectionsPre(event.sections)
  const cps = sortedCpsPre(event)
  const last3 = cps.slice(-3)

  const statusLines = ["- 状态：" + (String(event.status || "") || "unknown")]
  if (last3.length) {
    statusLines.push("- 最近检查点：")
    for (const cp of last3) {
      statusLines.push("  - " + fullTimeOf(cp.at) + " [" + (String(cp.kind || "") || "log") + "] " + (oneLineSemiPre(cp.text, 80) || "（空）"))
    }
  } else {
    statusLines.push("- 最近检查点：无")
  }

  const goalText = sections.goal.trim() || oneLineSemiPre(event.summary, 300) || "（未填写）"
  const deadendText = sections.deadend.trim() || "（暂无记录）"

  const progressLines = []
  if (sections.doing.trim()) progressLines.push(sections.doing.trim())
  if (sections.next.trim()) progressLines.push("下一步：" + sections.next.trim())
  const nonLog = cps.filter((cp) => String(cp.kind || "") !== "log").slice(-5).reverse()
  if (nonLog.length) {
    progressLines.push("最近非 log 检查点：")
    for (const cp of nonLog) {
      progressLines.push("- " + fullTimeOf(cp.at) + " [" + String(cp.kind || "progress") + "] " + (oneLineSemiPre(cp.text, 100) || "（空）"))
    }
  }
  if (!progressLines.length) progressLines.push("（暂无进展与下一步）")

  return [
    "# 交接账本 · " + name,
    "",
    "## 任务状态",
    ...statusLines,
    "",
    "## 目标",
    goalText,
    "",
    "## 已试方案与失败原因",
    deadendText,
    "",
    "## 进度与下一步",
    ...progressLines,
    "",
    "<!-- auto-generated by dsh-auto-memory view-renderer mv1; eventId=" + id + " -->",
    "",
  ].join("\n")
}

function substantiveCpsPre(ev) {
  return arrPre(ev && ev.checkpoints).filter((cp) => cp && String(cp.text || "").trim().length > 0)
}

function latestCpAtPre(ev) {
  let max = 0
  for (const cp of substantiveCpsPre(ev)) {
    const t = Number(cp.at) || 0
    if (t > max) max = t
  }
  if (!max) {
    const u = Number(ev && ev.updatedAt) || 0
    const c = Number(ev && ev.createdAt) || 0
    return u || c
  }
  return max
}

function nextTodoLinesPre(ev) {
  const next = String((ev && ev.sections && ev.sections.next) || "")
  const out = []
  for (const raw of next.split(/\r?\n/)) {
    const item = raw.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, "").trim()
    if (!item) continue
    if (item.includes("已完成")) continue
    const clean = inlinePre(item, 200)
    if (clean) out.push(clean)
  }
  return out
}

export function renderPlanFromEventsV2Pre(input = {}) {
  const wsName = String((input && input.wsName) || "")
  const maxRaw = Number(input && input.maxChars)
  const maxChars = Number.isFinite(maxRaw) && maxRaw >= 0 ? Math.floor(maxRaw) : 12000
  const events = arrPre(input && input.events).filter(Boolean)

  const byRecent = (a, b) => (latestCpAtPre(b) - latestCpAtPre(a)) || (String(a.id || "") < String(b.id || "") ? -1 : 1)

  const active = events
    .filter((ev) => String(ev.status || "") === "active")
    .filter((ev) => String(ev.summary || "").trim() || substantiveCpsPre(ev).length > 0)
    .sort(byRecent)

  const currentLines = active.map((ev) => {
    const name = inlinePre(ev.name || "(未命名事件)", 80) || "(未命名事件)"
    const doing = inlinePre((ev.sections && ev.sections.doing) || ev.summary || "（进行中）", 120)
    return "- " + name + " (#" + String(ev.id || "") + ") — " + doing
  })
  if (!currentLines.length) currentLines.push("（暂无活跃事件）")

  const recentEvs = events
    .filter((ev) => substantiveCpsPre(ev).length > 0)
    .sort(byRecent)
    .slice(0, 10)
  const recentLines = recentEvs.map((ev) => {
    const cps = substantiveCpsPre(ev).slice().sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
    const last = cps[cps.length - 1]
    const name = inlinePre(ev.name || "(未命名事件)", 80) || "(未命名事件)"
    return "- " + name + " (#" + String(ev.id || "") + ")：" + oneLineSemiPre(last.text, 140)
  })
  if (!recentLines.length) recentLines.push("（暂无近期进展）")

  const seenConstraints = new Set()
  const constraintLines = []
  for (const ev of events) {
    for (const c of arrPre(ev.constraints)) {
      const text = typeof c === "string" ? c : String((c && c.text) || "")
      const clean = inlinePre(text, 200)
      if (!clean || seenConstraints.has(clean)) continue
      seenConstraints.add(clean)
      constraintLines.push("- " + clean)
      if (constraintLines.length >= 15) break
    }
    if (constraintLines.length >= 15) break
  }
  if (!constraintLines.length) constraintLines.push("（暂无关键约束）")

  const todoLines = []
  const seenTodos = new Set()
  const todoEvs = events
    .filter((ev) => ev.status === "active" || ev.status === "paused")
    .sort((a, b) => (String(a.id || "") < String(b.id || "") ? -1 : String(a.id || "") > String(b.id || "") ? 1 : 0))
  for (const ev of todoEvs) {
    for (const item of nextTodoLinesPre(ev)) {
      const line = "- " + item + " [" + String(ev.id || "") + "]"
      if (seenTodos.has(line)) continue
      seenTodos.add(line)
      todoLines.push(line)
    }
  }
  if (!todoLines.length) todoLines.push("（暂无待办）")

  const allLines = [
    "# 项目白板 · " + inlinePre(wsName, 80),
    "",
    "## 当前状态",
    ...currentLines,
    "",
    "## 近期进展（按时间倒序）",
    ...recentLines,
    "",
    "## 关键约束",
    ...constraintLines,
    "",
    "## 待办",
    ...todoLines,
  ]

  if (maxChars === 0) return ""
  const kept = []
  let len = 0
  for (const line of allLines) {
    const nextLen = len + line.length + (kept.length ? 1 : 0)
    if (nextLen > maxChars) break
    kept.push(line)
    len = nextLen
  }
  return kept.join("\n")
}

export function parseGeneratedViewMetaPre(text) {
  const m = /<!-- auto-generated by dsh-auto-memory view-renderer ([^;\s]+); eventId=([^\s>]+) -->/.exec(String(text == null ? "" : text))
  if (!m) return { isGenerated: false }
  return { isGenerated: true, renderer: m[1], eventId: m[2] }
}
