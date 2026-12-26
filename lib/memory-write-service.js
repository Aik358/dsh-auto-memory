import { addInboxRecordPre } from './memory-inbox.js'

export const MEMORY_WRITE_FALLBACK_MODES = Object.freeze(['inbox', 'reject', 'legacy'])

export function normalizeFallbackModePre(v, def = 'inbox') {
  if (typeof v === 'string' && MEMORY_WRITE_FALLBACK_MODES.includes(v.trim())) return v.trim()
  if (typeof def === 'string' && MEMORY_WRITE_FALLBACK_MODES.includes(def.trim())) return def.trim()
  return 'inbox'
}

function isNonEmptyEventId(v) {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

function isAllowedEvent(allowed, eventId) {
  if (!allowed) return true
  const set = allowed instanceof Set ? allowed : (Array.isArray(allowed) ? new Set(allowed) : null)
  if (!set || set.size === 0) return true
  return set.has(eventId)
}

export async function writeProgressPre(ctx = {}, args = {}) {
  const mode = normalizeFallbackModePre(args.fallbackMode, 'inbox')

  if (mode === 'legacy') {
    if (typeof ctx.legacyMemoryLogFn !== 'function') {
      return { ok: false, targetType: 'none', error: 'legacy-memory-log-unavailable', message: 'legacy 模式未提供 legacyMemoryLogFn。' }
    }
    const res = await ctx.legacyMemoryLogFn(args)
    const base = res && typeof res === 'object' ? res : { result: res }
    return { ...base, ok: base.ok === undefined ? true : base.ok, targetType: 'legacy' }
  }

  const hasEvent = isNonEmptyEventId(args.eventId)
  const eventId = hasEvent ? String(args.eventId).trim() : null

  if (hasEvent && !isAllowedEvent(args.allowedEventIds, eventId) && !isAllowedEvent(args.allowedEventIds, args.eventId)) {
    return {
      ok: false,
      targetType: 'none',
      error: 'event-not-allowed',
      message: `事件 ${eventId} 不在允许写入的事件白名单（allowedEventIds）内，已拒绝写入。`,
    }
  }

  if (!hasEvent && mode === 'reject') {
    return {
      ok: false,
      needsEventId: true,
      targetType: 'none',
      message: '未指定归属事件 eventId。请先用 memory_recall(scope="events") 确认事件 ID 后重试，或确认是独立新任务后创建事件。',
    }
  }

  if (hasEvent) {
    if (typeof ctx.appendToEventFn !== 'function') {
      return { ok: false, targetType: 'none', error: 'append-to-event-unavailable', message: '未提供 appendToEventFn，无法写入事件检查点。' }
    }
    const payload = {
      text: args.text,
      kind: args.checkpointKind || 'log',
      origin: args.origin,
      idemKey: args.idemKey,
    }
    if (args.sections !== undefined) payload.sections = args.sections
    let res
    try {
      res = await ctx.appendToEventFn(eventId, payload)
    } catch (err) {
      return { ok: false, targetType: 'none', error: String((err && err.message) || err) }
    }
    if (res && res.ok === false) {
      return { ...res, ok: false, targetType: 'none' }
    }
    const base = res && typeof res === 'object' ? res : {}
    return { ...base, ok: base.ok === undefined ? true : base.ok, targetType: 'event' }
  }

  // mode === 'inbox' 且无 eventId：写入未归属随记收件箱
  const at = args.at !== undefined ? args.at : (typeof ctx.now === 'function' ? ctx.now() : undefined)
  const recRes = await addInboxRecordPre(ctx.inboxPath, {
    text: args.text,
    kind: args.kind,
    at,
    memDate: args.memDate,
    origin: args.origin,
    idemKey: args.idemKey,
    dailySoftCap: args.dailySoftCap,
  })
  return {
    ok: true,
    targetType: 'inbox',
    recordId: recRes.record.id,
    record: recRes.record,
    deduped: recRes.deduped === true,
    appended: recRes.appended,
    ...(recRes.softCapExceeded ? { softCapExceeded: true } : {}),
  }
}
