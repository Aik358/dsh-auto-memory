import fsSync from 'node:fs'
import { createHash as __createHashInboxPre } from 'node:crypto'
function __fullShaPre(s) { return __createHashInboxPre('sha256').update(String(s || ''), 'utf8').digest('hex').slice(0, 32) }
/**
 * memory-v2-hooks —— Memory V2 运行期胶水纯函数集（可独立 import 测试，零隐藏全局状态）
 *
 * 职责：
 *  - 回滚可见性兜底（A: 常驻未认领摘要提示；B: A + 当日未认领并入内存日志视图；off: 关闭）
 *  - 自动沉淀写落点编排（inbox / bound_event / legacy）
 *  - 认领两阶段编排（beginInboxClaimPre 预绑定目标与幂等键 → 写事件检查点 → claimInboxRecordPre 标记 claimed）
 *  - 收件箱检索结果格式化
 */

import path from 'node:path'
import {
  inboxPathPre, addInboxRecordPre, claimInboxRecordPre, beginInboxClaimPre,
  getInboxRecordPre, listInboxRecordsPre, renderDayInboxLinesPre,
} from './memory-inbox.js'
import { writeProgressPre, normalizeFallbackModePre } from './memory-write-service.js'
import { readStorePre } from './event-store.js'
import { submitProposalPre } from './proposal-queue.js'

function cleanOneLine(s, max = 40) {
  return String(s == null ? '' : s).replace(/[\r\n\u2028\u2029\u0000-\u001f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max)
}

export function normalizeInboxVisibilityModePre(v) {
  const s = String(v || 'A').trim()
  if (s === 'off' || s === 'A' || s === 'B') return s
  return 'A'
}

/**
 * 计算回滚/常态下的收件箱提示文本与内存日志附加行（纯函数，不改盘）。
 * 读取出错时返回 { noticeText: '', status: 'unreadable' }，不抛异常、不污染日志。
 */
export async function computeInboxVisibilityPre({ projectDir, mode = 'A', today = '', recentLogs = [] } = {}) {
  const m = normalizeInboxVisibilityModePre(mode)
  if (m === 'off' || !projectDir) return { noticeText: '', extraTodayLines: [], unassignedCount: 0, status: 'off' }
  let res
  try {
    res = await listInboxRecordsPre(inboxPathPre(projectDir), { status: 'unassigned', limit: 2000 })
  } catch (e) {
    return { noticeText: '', extraTodayLines: [], unassignedCount: 0, status: 'unreadable', error: String((e && e.message) || e).slice(0, 120) }
  }
  const items = Array.isArray(res.items) ? res.items : []
  const _totalUn = Number.isFinite(Number(res.total)) ? Number(res.total) : items.length
  if (!items.length && !_totalUn) return { noticeText: '', extraTodayLines: [], unassignedCount: 0, status: 'ok' }
  // Memory V2 cache-stability discipline: keep notice compact & stable (no volatile top-3 summary text);
  // changing only when unassigned count changes, so snapshots stay byte-identical across quiet turns.
  const sampleIds = items.slice(0, 2).map((r) => String((r && r.id) || '')).filter(Boolean)
  const sampleHint = sampleIds.length ? '如 ' + sampleIds.join('、') + '；' : ''
  const noticeText = '\n[待办 · 收件箱有 ' + _totalUn + ' 条未认领随记] 请在本任务告一段落或收尾时按序处理（不要忽略）：'
    + '① 用 memory_recall(scope="inbox", query="") 看内容，确认各属哪个任务；'
    + '② 有现成事件卡的拿 eventId，属于当前新阶段但还没建卡的先 memory_event(action="create", name="...") 建 1 张主卡拿 evt_xxx（勿逐条建碎卡）；'
    + '③ 对每条调 memory_event(action="append", eventId="目标ID", inboxRecordId="rec_xxx") 认领（不带 text，不重调 memory_log）。' + sampleHint
  let extraTodayLines = []
  if (m === 'B' && today) {
    const todayUnassigned = items.filter((r) => String(r.memDate || '') === String(today))
    const baseText = (recentLogs && recentLogs[0] && recentLogs[0].date === today) ? String(recentLogs[0].text || '') : ''
    const shownIds = new Set(items.slice(0, 3).map((r) => r.id))
    extraTodayLines = renderDayInboxLinesPre(todayUnassigned).filter((ln, idx) => {
      const rec = todayUnassigned[idx]
      const tag = '[inbox:' + rec.id + ']'
      if (baseText.includes(tag)) return false
      // Avoid showing the same summary twice when it is already in the top-3 notice: append id tag to dedupe cleanly
      return true
    }).map((ln) => ln + ' [inbox]')
  }
  return { noticeText, extraTodayLines, unassignedCount: _totalUn, status: 'ok' }
}

/** 把 computeInboxVisibilityPre 的结果合并进内存 state（绝不写磁盘） */
export async function refreshInboxVisibilityStatePre(engine, p, opts = {}) {
  const st = engine && engine.state
  if (!st) return null
  const mode = opts.mode !== undefined ? opts.mode : (engine.config && engine.config.inboxVisibilityMode)
  const today = (engine && typeof engine.memToday === 'function') ? engine.memToday() : String(opts.today || '')
  // Preserve disk-loaded base recentLogs so B-mode re-runs never accumulate duplicate lines
  if (!st._baseRecentLogsPre || opts.forceReloadBase !== false && st._baseRecentLogsStamp !== (st.recentLogs && st.recentLogs[0] && st.recentLogs[0].at)) {
    // Only snapshot as base when current recentLogs does not carry our marker
    const cur = Array.isArray(st.recentLogs) ? st.recentLogs : []
    if (!cur.some((r) => r && r._inboxMergedPre)) st._baseRecentLogsPre = cur.map((r) => ({ ...r }))
  }
  const baseLogs = st._baseRecentLogsPre || (Array.isArray(st.recentLogs) ? st.recentLogs : [])
  const r = await computeInboxVisibilityPre({ projectDir: p && p.projectDir, mode, today, recentLogs: baseLogs })
  st.inboxNoticeText = r.noticeText
  st.inboxUnassignedCount = r.unassignedCount
  if (r.extraTodayLines.length && baseLogs[0]) {
    const merged = [...r.extraTodayLines]
    // Only add lines that are not already in base text
    const fresh = merged.filter((ln) => !String(baseLogs[0].text || '').includes(ln))
    if (baseLogs[0].date === today) {
      st.recentLogs = [{ ...baseLogs[0], text: (baseLogs[0].text ? baseLogs[0].text + '\n' : '') + fresh.join('\n'), _inboxMergedPre: true }, ...baseLogs.slice(1).map((x) => ({ ...x }))]
    } else {
      st.recentLogs = baseLogs.map((x) => ({ ...x }))
    }
  } else {
    st.recentLogs = baseLogs.map((x) => ({ ...x }))
  }
  return r
}

/** 从 session 事件里提取 tool/result 的纯文本（兼容宿主 message.content[].content[].text / text / data.content / data.text） */
function __toolResultTextPre(ev) {
  const d = (ev && ev.data && typeof ev.data === 'object') ? ev.data : {}
  const msg = (d.message && typeof d.message === 'object') ? d.message : {}
  const blocks = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : (typeof d.content === 'string' ? [d.content] : []))
  const out = []
  const pushBlock = (b) => {
    if (typeof b === 'string') { out.push(b); return }
    if (!b || typeof b !== 'object') return
    if (typeof b.text === 'string') out.push(b.text)
    if (Array.isArray(b.content)) for (const bb of b.content) { if (bb && typeof bb.text === 'string') out.push(bb.text); else if (typeof bb === 'string') out.push(bb) }
    else if (typeof b.content === 'string') out.push(b.content)
  }
  for (const b of blocks) pushBlock(b)
  if (!out.length && typeof d.text === 'string') out.push(d.text)
  return out.join('\n')
}

function __sessionToolCallArgsPre(ev) {
  const d = (ev && ev.data && typeof ev.data === 'object') ? ev.data : {}
  let ar = d.arguments !== undefined ? d.arguments : (d.args !== undefined ? d.args : d.input)
  if (typeof ar === 'string') { try { ar = JSON.parse(ar) } catch (_) { return null } }
  return (ar && typeof ar === 'object') ? ar : null
}

/**
 * 解析本会话最近 30 分钟内的焦点事件 ID（最近优先，只认 active/paused）。
 * 顶层 tool/call 保持旧口径；PTC 只认成功完成的 tool/ptc-dispatch，start 事件永不算写入成功。
 * 30 分钟没有确认写入时再看 fallbackWindowMs（默认 2 小时），并保留最近一次已确认写入作为最后回退。
 */
export async function resolveBoundFocusEventIdPre({ sessionEventList = [], nowMs = Date.now(), windowMs = 30 * 60 * 1000, fallbackWindowMs = 2 * 60 * 60 * 1000, storeEvents = null, storePath = '' } = {}) {
  const evs = Array.isArray(sessionEventList) ? sessionEventList : []
  const win = Number.isFinite(Number(windowMs)) && Number(windowMs) > 0 ? Number(windowMs) : 30 * 60 * 1000
  const fallbackWin = Number.isFinite(Number(fallbackWindowMs)) && Number(fallbackWindowMs) > 0 ? Number(fallbackWindowMs) : 2 * 60 * 60 * 1000
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const eventTimeOf = (ev) => Number(ev && (ev.time !== undefined ? ev.time : (ev.data && ev.data.time))) || 0
  const tierOf = (ev) => {
    const t = eventTimeOf(ev)
    if (!t) return 1
    const age = now - t
    if (age <= win) return 1
    if (age <= fallbackWin) return 2
    return 3
  }
  const isMemoryTool = (name) => name === 'memory_event' || name === 'memory_log'

  // 先建立 callId -> 工具名索引，供 tool/result 归属核对。
  const callInfoById = new Map()
  for (const ev of evs) {
    if (!ev || ev.type !== 'tool/call') continue
    const d = ev.data || {}
    const cid = d.callId || d.id
    const name = String(d.name || d.tool || '')
    if (cid) callInfoById.set(String(cid), name)
  }
  const resultCallIdOf = (ev) => {
    const d = (ev && ev.data) || {}
    const msg = d.message || {}
    const blocks = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : [])
    for (const b of blocks) {
      if (b && typeof b === 'object' && (b.toolCallId || b.callId)) return String(b.toolCallId || b.callId)
    }
    return String(d.callId || d.toolCallId || msg.toolCallId || (msg.source && msg.source.callId) || '')
  }

  const candidates = []
  const candidateById = new Map()
  let latestConfirmedId = ''
  const pushCand = (eid, tier) => {
    const id = String(eid || '').trim()
    if (!/^evt_[0-9a-f]{8}$/i.test(id)) return
    const old = candidateById.get(id)
    if (!old || tier < old.tier) {
      const row = old || { id, tier }
      row.tier = tier
      candidateById.set(id, row)
      if (!old) candidates.push(row)
    }
  }
  const eventIdFromText = (text) => {
    const re = /事件已建立:\s*(evt_[0-9a-f]{8})\b/g
    let m = null, lastId = ''
    while ((m = re.exec(String(text || ''))) !== null) lastId = m[1]
    return lastId
  }

  // 按时间倒序扫描；同一 subCallId 的重复 dispatch 只确认一次。
  const confirmedDispatches = new Set()
  for (let i = evs.length - 1; i >= 0; i--) {
    const ev = evs[i]
    if (!ev) continue
    const tier = tierOf(ev)
    const d = ev.data || {}
    if (ev.type === 'tool/call') {
      const name = String(d.name || d.tool || '')
      if (!isMemoryTool(name)) continue
      const ar = __sessionToolCallArgsPre(ev)
      if (!ar || ar.dryRun === true) continue
      if (ar.eventId) {
        pushCand(ar.eventId, tier)
        if (!latestConfirmedId) latestConfirmedId = String(ar.eventId).trim()
      }
      continue
    }
    if (ev.type === 'tool/ptc-dispatch') {
      if (d.isError === true || !isMemoryTool(String(d.name || ''))) continue
      const subId = String(d.subCallId || d.callId || '').trim()
      if (!subId || confirmedDispatches.has(subId)) continue
      confirmedDispatches.add(subId)
      const ar = __sessionToolCallArgsPre(ev)
      if (ar && ar.dryRun !== true && ar.eventId) {
        pushCand(ar.eventId, tier)
        if (!latestConfirmedId) latestConfirmedId = String(ar.eventId).trim()
      }
      const text = __toolResultTextPre(ev)
      if (ar && ar.dryRun !== true && (!ar.eventId || String(ar.action || '') === 'create')) {
        const eid = eventIdFromText(text)
        if (eid) {
          pushCand(eid, tier)
          if (!latestConfirmedId) latestConfirmedId = eid
        }
      }
      continue
    }
    if (ev.type === 'tool/result') {
      const msg = d.message || {}
      const blocks = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : [])
      const isErr = !!(d.error || msg.isError || blocks.some((b) => b && typeof b === 'object' && b.isError === true))
      if (isErr) continue
      const rcid = resultCallIdOf(ev)
      const cname = rcid ? callInfoById.get(rcid) : ''
      if (rcid && cname && !isMemoryTool(cname)) continue
      const callEv = rcid ? evs.find((x) => x && x.type === 'tool/call' && String((x.data || {}).callId || (x.data || {}).id || '') === rcid) : null
      const ar = callEv ? __sessionToolCallArgsPre(callEv) : null
      if (ar && ar.dryRun === true) continue
      if (ar && ar.eventId) {
        pushCand(ar.eventId, tier)
        if (!latestConfirmedId) latestConfirmedId = String(ar.eventId).trim()
      }
      // Preserve the legacy tool/result receipt path when call metadata is absent; a known non-memory call was rejected above.
      if (!ar || (ar.dryRun !== true && (!ar.eventId || String(ar.action || '') === 'create'))) {
        const eid = eventIdFromText(__toolResultTextPre(ev))
        if (eid) {
          pushCand(eid, tier)
          if (!latestConfirmedId) latestConfirmedId = eid
        }
      }
    }
  }

  // Tier 3 只保留最近一次确认写入，满足「无近期写入但已有当前焦点」的安全回退；bash-only 仍无候选。
  const tiered = candidates.filter((x) => x.tier <= 2)
  if (!tiered.length && latestConfirmedId) pushCand(latestConfirmedId, 3)
  if (!candidateById.size) return ''

  let eventsPool = Array.isArray(storeEvents) ? storeEvents : null
  if (!eventsPool && storePath) {
    try {
      const st = await readStorePre(storePath)
      eventsPool = st && Array.isArray(st.events) ? st.events : []
    } catch (_) { eventsPool = null }
  }
  const ordered = candidates.slice().sort((a, b) => a.tier - b.tier)
  if (!eventsPool) return ordered[0] ? ordered[0].id : ''
  for (const row of ordered) {
    const evObj = eventsPool.find((e) => e && String(e.id) === row.id)
    if (evObj && (evObj.status === 'active' || evObj.status === 'paused')) return row.id
  }
  return ''
}

function __normLogTextPre(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[，。、；：！？,.;:!?「」『』（）()【】\[\]"'“”‘’·—-]/g, '')
}

function __isExcludedLogPointPre(pt, excludeTexts) {
  if (!Array.isArray(excludeTexts) || !excludeTexts.length) return false
  const a = __normLogTextPre(pt)
  if (!a) return false
  for (const ex of excludeTexts) {
    const b = __normLogTextPre(ex)
    if (!b) continue
    if (a === b) return true
    const maxLen = Math.max(a.length, b.length)
    if (maxLen > 0 && (a.includes(b) || b.includes(a)) && Math.abs(a.length - b.length) / maxLen < 0.3) return true
  }
  return false
}

/**
 * 自动沉淀日志要点分流：
 *  - legacy：保持原有写日志方式由调用方执行（本函数返回 { handled:false }）
 *  - inbox：写 Inbox（零壳事件、零污染日报 .md）
 *  - bound_event（默认）：绑定本会话最近 30 分钟焦点事件（含刚 create 的事件），写为事件检查点；无安全绑定目标时提交待审批项目笔记提案，不写 Inbox
 *  - excludeTexts：本批已直接写入 event_progress 的文本，避免自动沉淀把同一条进展在事件卡里刷两遍
 */
export async function routeAutoConsolidateLogPointsPre({
  projectDir, handoffDir, storePath, eventStoreApi, proposalQueuePath = '', mode = 'bound_event', today = '', logPoints = [], sessionEventList = [], nowMs = Date.now(), appendLogFileFn,
  originCwd = '', originWorkspaceKey = '', originNotesPath = '', originLabel = '',
  excludeTexts = [],
} = {}) {
  const m = String(mode || 'bound_event')
  const allPts = Array.isArray(logPoints) ? logPoints.filter(Boolean) : []
  if (!allPts.length) return { handled: true, written: 0, deduped: 0, targetType: 'none', toEvent: 0, toInbox: 0 }
  if (m === 'legacy' && typeof appendLogFileFn === 'function') {
    await appendLogFileFn(allPts)
    return { handled: true, written: allPts.length, targetType: 'legacy_log' }
  }
  let excludedCount = 0
  const pts = []
  for (const pt of allPts) {
    if (__isExcludedLogPointPre(pt, excludeTexts)) excludedCount++
    else pts.push(pt)
  }
  if (!pts.length) return { handled: true, written: 0, deduped: excludedCount, targetType: 'none', toEvent: 0, toInbox: 0, excludedByEventProgress: excludedCount }

  let boundId = ''
  if (m === 'bound_event') {
    boundId = await resolveBoundFocusEventIdPre({ sessionEventList, nowMs, storePath: (storePath && eventStoreApi) ? storePath : '', storeEvents: (!storePath || !eventStoreApi) ? null : undefined })
    // 若 storePath 不可读但传入了 eventStoreApi.detail，做一次详情兜底核验（closed/不存在不绑）
    if (boundId && (!storePath || !eventStoreApi)) {
      if (eventStoreApi && typeof eventStoreApi.detail === 'function' && storePath) {
        try {
          const det = await eventStoreApi.detail(storePath, boundId)
          const st = det && det.event && det.event.status
          if (st !== 'active' && st !== 'paused') boundId = ''
        } catch (_) { boundId = '' }
      }
    }
  }

  let written = 0, toEvent = 0, toInbox = 0, toProposal = 0, unboundSkipped = 0, dedupedCount = excludedCount
  for (const pt of pts) {
    let done = false
    const ptFullKey = __fullShaPre(pt)
    if (boundId && storePath && eventStoreApi && typeof eventStoreApi.append === 'function' && typeof eventStoreApi.detail === 'function') {
      try {
        const det = await eventStoreApi.detail(storePath, boundId)
        const ev = det && det.event
        if (ev && (ev.status === 'active' || ev.status === 'paused')) {
          const r = await writeProgressPre({
            appendToEventFn: async (eid, payload) => eventStoreApi.append(storePath, eid, { checkpoint: { kind: 'log', text: String(payload.text || ''), idemKey: payload.idemKey } }),
          }, { eventId: boundId, text: pt, fallbackMode: 'reject', idemKey: 'acons:v2:' + today + ':' + boundId + ':' + ptFullKey })
          if (r && r.ok && !r.deduped) { done = true; toEvent++; written++ }
          else if (r && r.ok && r.deduped) { done = true; dedupedCount++ }
        }
      } catch (_) { /* fall through to pending project-note proposal */ }
    }
    if (!done && m === 'bound_event') {
      try {
        const proposal = await submitProposalPre({
          queuePath: proposalQueuePath, target: 'project_note', text: pt,
          reason: '自动沉淀无法安全绑定到活跃焦点事件；等待人工审批后再写入项目笔记',
          originCwd, originWorkspaceKey, originNotesPath, originLabel,
        })
        if (proposal && proposal.ok === true) {
          done = true
          toProposal++
          if (proposal.deduped === true) dedupedCount++
          else written++
        } else {
          // Never fall back to Inbox here. Count the skipped point for caller diagnostics.
          done = true
          unboundSkipped++
        }
      } catch (_) {
        // Never fall back to Inbox here. Count the skipped point for caller diagnostics.
        done = true
        unboundSkipped++
      }
    }
    if (!done && m === 'inbox') {
      try {
        const ir = await addInboxRecordPre(inboxPathPre(projectDir), { text: pt, kind: 'log', origin: 'auto-consolidate', idemKey: 'acons:v2:' + today + ':' + ptFullKey })
        if (ir && ir.ok) {
          done = true
          if (!ir.deduped) { toInbox++; written++ } else { dedupedCount++ }
        }
      } catch (_) {}
    }
  }
  const targetType = toEvent ? ((toInbox || toProposal) ? 'mixed' : 'event') : (toInbox ? 'inbox' : (toProposal ? 'proposal' : (m === 'inbox' ? 'inbox' : 'none')))
  return { handled: true, written, deduped: dedupedCount, targetType, toEvent, toInbox, toProposal, unboundSkipped, excludedByEventProgress: excludedCount }
}

/**
 * 原子两阶段认领编排（供 memory_event append 调用）：
 *  1) beginInboxClaimPre 在 Inbox 上持久预绑定目标 eventId 与 idemKey（防换目标双写）
 *  2) 若已 claimed 同目标且事件里已有该检查点 ⇒ 幂等完成
 *  3) 写事件检查点（全文原文 + [认领自...] 前缀 + sourceRecordId + 固定 idemKey）
 *  4) 读回事件核实检查点确实存在且 idemKey 匹配（不只看 deduped 布尔！）
 *  5) claimInboxRecordPre 标记 claimed；若第 5 步失败，返回 { ok:false, checkpointWritten:true, claimPending:true } 如实告知「检查点已写、认领待完成」，重试同目标自动收敛。
 */
export async function performInboxClaimPre({
  projectDir, storePath, eventStoreApi, inboxRecordId, eventId, allowReassign = false, note = '',
} = {}) {
  const rid = String(inboxRecordId || '').trim()
  const eid = String(eventId || '').trim()
  if (!rid || !eid) return { ok: false, message: 'memory_event: 认领需要同时给出非空 eventId 和 inboxRecordId。' }
  if (!projectDir || !storePath || !eventStoreApi || typeof eventStoreApi.append !== 'function') {
    return { ok: false, message: 'memory_event: 当前环境缺少事件存储服务，本次未认领（0 写入）。' }
  }
  const ip = inboxPathPre(projectDir)
  const idemKey = 'inbox-claim:' + rid
  const b = await beginInboxClaimPre(ip, rid, eid, { idemKey, allowReassign })
  if (!b || !b.ok) {
    const reasonMap = {
      'record-not-found': '收件箱记录 ' + rid + ' 不存在',
      'record-archived': '收件箱记录 ' + rid + ' 已归档',
      'inbox-already-claimed-elsewhere': '记录 ' + rid + ' 已关联到其它事件 #' + (b && b.linkedEventId || '') + '；如确需改挂请显式传 allowReassign=true（注意旧事件检查点按 append-only 原则不会删除）',
      'inbox-claim-target-mismatch': '记录 ' + rid + ' 上次认领中断的目标事件是 #' + (b && b.pendingTargetEventId || '') + '，请对原目标重试以幂等完成（防跨事件重复写入）',
    }
    return { ok: false, code: b && b.error, message: 'memory_event: 未执行认领（0 新写入）。' + (reasonMap[(b && b.error) || ''] || String((b && b.error) || '未知原因')) }
  }
  const rec = b.record
  const fullText = '[认领自未归属随记 ' + rid + '] ' + String(rec.text || '')
  const origAt = Number(rec.at)
  const hasOrigAt = Number.isFinite(origAt) && origAt > 0 && origAt <= Date.now()
  // Write checkpoint idempotently (closed event with existing idemKey replays cleanly); preserve original note time (P0)
  let wr = null
  try {
    wr = await eventStoreApi.append(storePath, eid, {
      checkpoint: { kind: 'progress', text: fullText, idemKey, sourceRecordId: rid, sourceRef: 'inbox:' + rid, ...(hasOrigAt ? { at: origAt } : {}) },
    })
  } catch (e) {
    return { ok: false, message: 'memory_event: 写入目标事件 ' + eid + ' 失败，未执行认领标记。原因：' + String((e && e.message) || e) }
  }
  // Verify by reading back the target event
  let verified = false
  try {
    const det = await eventStoreApi.detail(storePath, eid)
    const ev = det && det.event
    const cps = (ev && Array.isArray(ev.checkpoints)) ? ev.checkpoints : []
    verified = cps.some((cp) => cp && cp.idemKey === idemKey)
  } catch (_) { verified = false }
  if (!verified) {
    return { ok: false, message: 'memory_event: 检查点写入回执未能在目标事件 ' + eid + ' 核实到 idemKey（可能写后不可读），本次未标记 claimed；记录保持可重试状态，请稍后对同一 eventId 重试。' }
  }
  let cl = null
  try {
    cl = await claimInboxRecordPre(ip, rid, eid, { idemKey, allowReassign, note: note || 'claimed via memory_event append' })
  } catch (e) {
    return { ok: false, checkpointWritten: true, claimPending: true, message: 'memory_event: 检查点已写入事件 ' + eid + '（已核实），但标记收件箱 claimed 时失败（' + String((e && e.message) || e) + '）。记录仍为待认领；请直接对同一 eventId 再次调用相同 inboxRecordId 完成收尾（不会重复写检查点）。' }
  }
  if (!cl || cl.ok === false) {
    return { ok: false, checkpointWritten: true, claimPending: true, message: 'memory_event: 检查点已写入事件 ' + eid + '，但认领标记返回失败（' + String((cl && cl.error) || 'unknown') + '）。请对同一 eventId 重试本认领即可收尾（检查点不会重复）。' }
  }
  // If explicitly reassigned from a previously linked event, append a non-destructive supersede marker to the OLD event
  // (append-only principle: original checkpoint stays intact, marker explains it was reattached so readers are not misled).
  const prevLinked = (cl && cl.record && Array.isArray(cl.record.history))
    ? (cl.record.history.filter((h) => h && (h.action === 'reassign') && h.from && h.from !== eid).map((h) => h.from).pop() || '')
    : ''
  if (cl && cl.reassigned && prevLinked && prevLinked !== eid) {
    const _noticeCp = { kind: 'note', text: '[归属更正] 收件箱记录 ' + rid + ' 已改挂到事件 #' + eid + '，本事件中早前关于该随记的认领副本不再作为当前归属（原记录保留备查）。', idemKey: 'inbox-reassign-notice:' + rid + ':' + prevLinked + ':' + eid }
    try {
      if (typeof eventStoreApi.appendAuditNote === 'function') await eventStoreApi.appendAuditNote(storePath, prevLinked, _noticeCp)
      else await eventStoreApi.append(storePath, prevLinked, { checkpoint: _noticeCp })
    } catch (_) {
      try { await eventStoreApi.append(storePath, prevLinked, { checkpoint: _noticeCp }) } catch (_) {}
    }
  }
  return { ok: true, deduped: !!(wr && wr.deduped) && !!(b.alreadyClaimed || cl.deduped), recordId: rid, eventId: eid, reassigned: !!(cl && cl.reassigned) }
}

export function formatInboxRecallPre({ total = 0, items = [], nextCursor = null, queryUsed = '' } = {}) {
  const list = Array.isArray(items) ? items : []
  const un = list.filter((r) => r && r.status === 'unassigned').length
  const out = ['[记忆检索|inbox] 随记收件箱：匹配 ' + total + ' 条（本页 ' + list.length + ' 条，其中待认领 ' + un + ' 条；nextCursor=' + (nextCursor === null ? 'null' : nextCursor) + '）。']
  if (!list.length) out.push('没有匹配的收件箱记录（若刚提交过 memory_log，可在 inbox 目录或换关键词重查）。')
  for (const r of list) {
    const stLabel = r.status === 'claimed' ? '已关联 #' + r.linkedEventId : (r.claimTargetEventId ? '认领中(待完成标记)→#' + r.claimTargetEventId : '待认领')
    out.push('- ' + r.id + ' [' + stLabel + '] ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 240))
  }
  if (list.length) {
    out.push('认领方式：确认目标后调用 memory_event(action="append", eventId="<目标事件ID>", inboxRecordId="<rec_xxx>")；若中途失败请对同一 eventId 重试，不要改调 memory_log 或换 id。')
  }
  return out.join('\n')
}

export { normalizeFallbackModePre }

/** 将事件库最新交接状态合并到 legacy 内存视图（纯只读、不新建时间戳文件），保证切回 legacy_files 后新写交接不隐身 */
export async function appendLiveHandoffForLegacyViewPre(engine, p, baseLegacyText = '') {
  try {
    const rawBase = String(baseLegacyText == null ? '' : baseLegacyText)
    if (!p || !p.handoffDir) return rawBase
    const sp = path.join(p.handoffDir, 'event-store.json')
    if (!fsSync.existsSync(sp)) return rawBase
    const { readStorePre } = await import('./event-store.js')
    const st = await readStorePre(sp)
    const evs = Array.isArray(st && st.events) ? st.events : []
    let lastHandoffCpAt = 0, lastHandoffText = '', lastHandoffEvId = ''
    for (const ev of evs) {
      for (const cp of (Array.isArray(ev && ev.checkpoints) ? ev.checkpoints : [])) {
        if (cp && cp.kind === 'handoff' && Number(cp.at) > lastHandoffCpAt) {
          lastHandoffCpAt = Number(cp.at); lastHandoffText = String(cp.text || ''); lastHandoffEvId = String(ev.id)
        }
      }
    }
    let latestFileMtime = 0
    try {
      const files = fsSync.readdirSync(p.handoffDir).filter((f) => /^handoff-\d{8}-\d{6}\.md$/.test(f))
      for (const f of files) { const mt = fsSync.statSync(path.join(p.handoffDir, f)).mtimeMs; if (mt > latestFileMtime) latestFileMtime = mt }
    } catch (_) {}
    // Only pick ONE coherent source:
    // Prefer the specific event that owns a handoff checkpoint NEWER than the legacy file; else pick the newest active event with updatedAt > latestFileMtime.
    // Never concatenate a stale event-A handoff with an unrelated event-B body.
    let chosenEv = null, handoffSnippet = ''
    if (lastHandoffCpAt > latestFileMtime && lastHandoffEvId) {
      chosenEv = evs.find((e) => e && e.id === lastHandoffEvId) || null
      handoffSnippet = lastHandoffText
    } else {
      const newerAct = evs.filter((e) => e && e.status === 'active' && Array.isArray(e.checkpoints) && e.checkpoints.length > 0 && (Number(e.updatedAt) || 0) > latestFileMtime)
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      chosenEv = newerAct[0] || null
    }
    if (!chosenEv) return rawBase
    const { renderEventHandoffViewPre } = await import('./memory-views.js')
    const header = '【事件库最新交接状态（回滚兼容 · 只读合并视图，源事件 ' + chosenEv.id + '，比最新时间戳账本文件更新）】\n'
      + (handoffSnippet ? handoffSnippet + '\n\n' : '')
      + renderEventHandoffViewPre({ event: chosenEv })
    return header + (rawBase.trim() ? '\n---\n\n【旧时间戳账本文件原文（未改动）】\n' + rawBase : '')
  } catch (_) { return String(baseLegacyText || '') }
}
export async function searchInboxForLegacyRecallPre(projectDir, queryTerms, limit = 6) {
  try {
    if (!projectDir) return []
    const ip = inboxPathPre(projectDir)
    if (!fsSync.existsSync(ip)) return []
    const terms = (Array.isArray(queryTerms) ? queryTerms : []).map((t) => String(t || '').toLowerCase()).filter(Boolean)
    const allItems = []
    let cursor = 0
    for (let page = 0; page < 200; page++) {
      const res = await listInboxRecordsPre(ip, { includeArchived: false, limit: 1000, cursor })
      allItems.push(...(res.items || []))
      if (res.nextCursor == null) break
      cursor = Number(res.nextCursor) || (cursor + 1000)
    }
    const scored = []
    for (const r of allItems) {
      const hay = (String(r.text || '') + ' ' + r.id + ' ' + String(r.linkedEventId || '')).toLowerCase()
      let matchedTerms = 0
      for (const t of terms) { if (t && hay.includes(t)) matchedTerms++ }
      if (terms.length && !matchedTerms) continue
      // Score by fraction of query terms matched + rare/longest-term bonus, so a unique long query token
      // on record #10001 is never crowded out by generic tokens on the newest 2000 records.
      const longestHit = terms.filter((t) => hay.includes(t)).reduce((m, t) => Math.max(m, String(t).length), 0)
      const frac = terms.length ? matchedTerms / terms.length : 1
      const score = frac * 1000 + longestHit * 2 + (hay.includes(String(r.id).toLowerCase()) ? 500 : 0)
      const label = r.status === 'claimed' ? '已关联 #' + r.linkedEventId : '未归属随记（Inbox 待认领）'
      scored.push({ score, at: Number(r.at) || 0, recordId: r.id, line: '[' + label + ' · ' + (r.memDate || '') + '] ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 200) })
    }
    scored.sort((a, b) => (b.score - a.score) || (b.at - a.at))
    return scored.slice(0, Math.max(1, Number(limit) || 6)).map((x) => ({ recordId: x.recordId, line: x.line }))
  } catch (_) { return [] }
}
