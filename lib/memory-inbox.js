import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeTextAtomicPreSync } from './config-io.js'
import { acquireSharedStateLockSync } from './shared-state-lock.js'

const SCHEMA = 'memory-inbox-v1'
const MAX_HISTORY = 10
const DEFAULT_SOFT_CAP = 200

// 按规范化 storePath 串行的 Promise 链；链尾吞掉异常以免污染后续任务。
const chains = new Map()
function enqueue(storePath, fn) {
  const key = path.resolve(String(storePath))
  const prev = chains.get(key) || Promise.resolve()
  // Cross-process mutual exclusion: process-local Promise chain alone loses updates across processes
  // (4 concurrent processes writing the same inbox-records.json overwrite each other).
  // acquireSharedStateLockSync uses openSync('wx') + dead-owner reclamation and is safe to nest
  // inside our per-process chain (lock target = <storePath>.lock, never nested with event-store lock).
  const runLocked = () => {
    let release = null, lastLockErr = null
    const lockDeadline = Date.now() + 20000
    while (!release) {
      try {
        release = acquireSharedStateLockSync(String(storePath) + '.lock', { timeoutMs: 5000 })
      } catch (e) {
        lastLockErr = e
        const msg = String((e && e.message) || e)
        const code = e && e.code
        if (!/EPERM|EACCES|EBUSY|state-lock-timeout/i.test(String(code || '') + ' ' + msg)) throw e
        if (Date.now() >= lockDeadline) throw e
        // Brief pause so Windows file-indexer / Defender releases deleted gate handle
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40) } catch (_) {}
      }
    }
    try {
      return fn()
    } finally {
      try { release() } catch (_) {}
    }
  }
  const next = prev.then(runLocked, runLocked)
  const tail = next.then(() => undefined, () => undefined)
  chains.set(key, tail)
  tail.then(() => { if (chains.get(key) === tail) chains.delete(key) })
  return next
}

function pad2(n) { return String(n).padStart(2, '0') }

function formatLocalDate(ts) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return formatLocalDate(Date.now())
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function emptyStore() {
  return { schema: SCHEMA, records: [], updatedAt: 0 }
}

function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.records)) return emptyStore()
  return {
    schema: SCHEMA,
    records: raw.records.filter((r) => r && typeof r === 'object' && typeof r.id === 'string').map((r) => ({
      ...r,
      status: r.status || 'unassigned',
      history: Array.isArray(r.history) ? r.history.slice(-MAX_HISTORY) : [],
    })),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
}

function readStoreSync(storePath) {
  let text
  try {
    text = fs.readFileSync(storePath, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return emptyStore()
    throw err
  }
  if (!text.trim()) return emptyStore()
  return normalizeStore(JSON.parse(text))
}

function writeStoreSync(storePath, store) {
  const body = JSON.stringify(store, null, 2) + '\n'
  let lastErr = ''
  // Windows Defender / file-indexer transient EPERM/EBUSY on renameSync: retry briefly under the cross-process lock.
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = writeTextAtomicPreSync(storePath, body)
    if (res && res.ok === true) return
    lastErr = String((res && res.error) || 'unknown')
    if (!/EPERM|EBUSY|EACCES/i.test(lastErr)) break
    const until = Date.now() + 25 * (attempt + 1)
    while (Date.now() < until) { /* short sync backoff */ }
  }
  throw new Error('inbox atomic write failed: ' + lastErr)
}

function newRecordId(records) {
  const existing = new Set(records.map((r) => r.id))
  for (let i = 0; i < 20; i++) {
    const id = 'rec_' + crypto.randomBytes(8).toString('hex')
    if (!existing.has(id)) return id
  }
  return 'rec_' + crypto.randomBytes(12).toString('hex').slice(0, 16)
}

export function inboxPathPre(projectDir) {
  return path.join(String(projectDir), 'inbox', 'inbox-records.json')
}

export async function addInboxRecordPre(storePath, input = {}) {
  return enqueue(storePath, async () => {
    const rawText = input && input.text
    const text = rawText == null ? '' : String(rawText).trim()
    if (!text) throw new Error('inbox record text must be a non-empty string')

    const store = readStoreSync(storePath)
    const idemKey = input.idemKey != null && String(input.idemKey) !== '' ? String(input.idemKey) : null
    if (idemKey) {
      const hit = store.records.find((r) => r.idemKey === idemKey)
      if (hit) return { ok: true, record: hit, deduped: true, appended: 0 }
    }

    const at = Number.isFinite(Number(input.at)) && input.at !== null && input.at !== ''
      ? Number(input.at)
      : Date.now()
    const memDate = input.memDate ? String(input.memDate) : formatLocalDate(at)
    const dailySoftCap = input.dailySoftCap === undefined ? DEFAULT_SOFT_CAP : Number(input.dailySoftCap)
    const unassignedToday = store.records.filter((r) => r.memDate === memDate && r.status === 'unassigned').length
    const softCapExceeded = Number.isFinite(dailySoftCap) && dailySoftCap >= 0 ? (unassignedToday + 1) > dailySoftCap : false

    const now = Date.now()
    const record = {
      id: newRecordId(store.records),
      at,
      memDate,
      kind: input.kind ? String(input.kind) : 'note',
      text,
      origin: input.origin != null ? String(input.origin) : 'memory_log',
      idemKey,
      status: 'unassigned',
      linkedEventId: null,
      claimedAt: null,
      history: [{ at: now, action: 'create', origin: input.origin != null ? String(input.origin) : 'memory_log' }],
    }
    store.records.push(record)
    store.updatedAt = now
    writeStoreSync(storePath, store)

    return { ok: true, record, deduped: false, appended: 1, softCapExceeded }
  })
}

export async function getInboxRecordPre(storePath, id) {
  const targetId = String(id || '').trim()
  if (!targetId) return null
  const store = readStoreSync(storePath)
  const rec = store.records.find((r) => r.id === targetId)
  return rec ? { ...rec } : null
}

/**
 * 两阶段认领第一步（崩溃安全预绑定）：
 * 在写事件检查点之前先把 claimTargetEventId + claimIdemKey 原子落到 Inbox 记录上。
 * 之后即使进程在「事件已写入、标记 claimed 之前」崩溃：
 *  - 重试同一 eventId 会复用同一 idemKey 命中去重并完成认领；
 *  - 换另一个 eventId 重试会被明确拒绝（inbox-claim-target-mismatch），防止跨事件双写！
 * 已 claimed 的记录：
 *  - 同 eventId ⇒ 幂等返回 deduped:true；
 *  - 不同 eventId ⇒ 默认拒绝（inbox-already-claimed-elsewhere），只有显式传 opts.allowReassign===true（显式改挂）才放行。
 */
export async function beginInboxClaimPre(storePath, id, targetEventId, opts = {}) {
  return enqueue(storePath, async () => {
    const target = String(targetEventId == null ? '' : targetEventId).trim()
    if (!target) throw new Error('targetEventId must be a non-empty string')
    const store = readStoreSync(storePath)
    const record = store.records.find((r) => r.id === id)
    if (!record) return { ok: false, error: 'record-not-found', id }
    if (record.status === 'archived') return { ok: false, error: 'record-archived', id }

    const key = (opts && opts.idemKey) ? String(opts.idemKey) : ('inbox-claim:' + record.id)
    if (record.status === 'claimed' && record.linkedEventId) {
      if (record.linkedEventId === target) return { ok: true, record: { ...record }, deduped: true, alreadyClaimed: true, idemKey: record.claimIdemKey || key }
      if (!(opts && opts.allowReassign === true)) {
        return { ok: false, error: 'inbox-already-claimed-elsewhere', linkedEventId: record.linkedEventId, id }
      }
    } else if (record.claimTargetEventId && record.claimTargetEventId !== target) {
      return { ok: false, error: 'inbox-claim-target-mismatch', pendingTargetEventId: record.claimTargetEventId, id }
    }

    const now = Date.now()
    const changed = record.claimTargetEventId !== target || record.claimIdemKey !== key || record.claimStartedAt == null
    record.claimTargetEventId = target
    record.claimIdemKey = key
    if (record.claimStartedAt == null) record.claimStartedAt = now
    if (changed) {
      record.history = [...(Array.isArray(record.history) ? record.history : []), { at: now, action: 'claim-begin', to: target }].slice(-MAX_HISTORY)
      store.updatedAt = now
      writeStoreSync(storePath, store)
    }
    return { ok: true, record: { ...record }, deduped: !changed, alreadyClaimed: false, idemKey: key }
  })
}

export async function claimInboxRecordPre(storePath, id, targetEventId, opts = {}) {
  return enqueue(storePath, async () => {
    const target = targetEventId == null ? '' : String(targetEventId).trim()
    if (!target) throw new Error('targetEventId must be a non-empty string')
    const store = readStoreSync(storePath)
    const record = store.records.find((r) => r.id === id)
    if (!record) return { ok: false, error: 'record-not-found', id }

    if (record.status === 'claimed' && record.linkedEventId === target) {
      return { ok: true, record, deduped: true }
    }
    // Guard in-flight claims against cross-target hijack unless explicitly allowed
    if (!(opts && opts.allowReassign === true)) {
      if (record.status === 'claimed' && record.linkedEventId && record.linkedEventId !== target) {
        return { ok: false, error: 'inbox-already-claimed-elsewhere', linkedEventId: record.linkedEventId, id }
      }
      if (record.status !== 'claimed' && record.claimTargetEventId && record.claimTargetEventId !== target) {
        return { ok: false, error: 'inbox-claim-target-mismatch', pendingTargetEventId: record.claimTargetEventId, id }
      }
    }

    const now = Date.now()
    const prevTarget = record.linkedEventId || null
    const wasClaimed = record.status === 'claimed' && !!prevTarget
    record.status = 'claimed'
    record.linkedEventId = target
    record.claimedAt = now
    record.claimTargetEventId = target
    if (opts && opts.idemKey) record.claimIdemKey = String(opts.idemKey)
    const entry = {
      at: now,
      action: wasClaimed ? 'reassign' : 'claim',
      from: prevTarget,
      to: target,
      note: opts && opts.note != null ? String(opts.note) : null,
    }
    record.history = [...(Array.isArray(record.history) ? record.history : []), entry].slice(-MAX_HISTORY)
    store.updatedAt = now
    writeStoreSync(storePath, store)
    return { ok: true, record, deduped: false, reassigned: wasClaimed && prevTarget !== target }
  })
}

export async function archiveInboxRecordPre(storePath, ids) {
  return enqueue(storePath, async () => {
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '')).filter(Boolean)
    const targetIds = new Set(list)
    const store = readStoreSync(storePath)
    const now = Date.now()
    let archived = 0
    for (const r of store.records) {
      if (!targetIds.has(r.id) || r.status === 'archived') continue
      r.status = 'archived'
      r.archivedAt = now
      r.history = [...(Array.isArray(r.history) ? r.history : []), { at: now, action: 'archive' }].slice(-MAX_HISTORY)
      archived++
    }
    if (archived > 0) {
      store.updatedAt = now
      writeStoreSync(storePath, store)
    }
    return { ok: true, archived }
  })
}

export async function listInboxRecordsPre(storePath, query = {}) {
  const store = readStoreSync(storePath)
  let rows = store.records
  if (query.status) {
    rows = rows.filter((r) => r.status === query.status)
  } else if (!query.includeArchived) {
    rows = rows.filter((r) => r.status !== 'archived')
  }
  if (query.memDate) rows = rows.filter((r) => r.memDate === query.memDate)
  if (query.linkedEventId !== undefined) rows = rows.filter((r) => r.linkedEventId === query.linkedEventId)
  if (query.id) rows = rows.filter((r) => r.id === String(query.id))
  if (Array.isArray(query.ids)) { const s = new Set(query.ids.map(String)); rows = rows.filter((r) => s.has(r.id)) }

  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => (b.r.at - a.r.at) || (b.i - a.i)).map((x) => x.r)
  const total = sorted.length
  const cursor = Math.max(0, Math.floor(Number(query.cursor) || 0))
  const limitNum = Number(query.limit)
  const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.floor(limitNum) : 50
  const items = sorted.slice(cursor, cursor + limit)
  const nextCursor = cursor + items.length < total ? cursor + items.length : null
  return { ok: true, total, items, nextCursor }
}

export function renderDayInboxLinesPre(records) {
  const list = Array.isArray(records) ? records : (records && Array.isArray(records.records) ? records.records : [])
  const lines = list.filter(Boolean).map((r) => {
    const d = new Date(Number.isFinite(Number(r.at)) ? Number(r.at) : 0)
    const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    const kind = String(r.kind || 'note').replace(/[\r\n]+/g, ' ').trim() || 'note'
    const summary = String(r.text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\u0000-\u001f]/g, ' ').replace(/\s{2,}/g, ' ').trim()
    const linked = r.status === 'claimed' && r.linkedEventId ? ` [已关联事件: #${String(r.linkedEventId).replace(/^#/, '')}]` : ''
    return `- ${hhmm} [kind:${kind}] ${summary}${linked}`
  })
  return lines
}
