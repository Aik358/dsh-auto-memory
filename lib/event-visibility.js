/**
 * event-visibility.js —— 统一「事件卡片与目录可见性选择器」（纯函数、零 IO）
 *
 * 解决三个实测痛点：
 *   ① 旧版先按 updatedAt 截前 N 个 active 再贴 currentEventIds 标签，焦点事件进不了卡片；
 *   ② 批量 paused 事件刷新 updatedAt 后挤满目录；
 *   ③ 纯 log 壳事件占据卡片名额而主任务被挤走。
 *
 * 三种可切换模式：
 *   - focus_first（默认）：focusEventIds 按序优先入卡，剩余名额按「有实质进展优先、updatedAt 降序」补齐；
 *     纯壳卡默认最多 1 张（可用 opts.maxShellCards 覆盖），宁可卡槽留空也不塞满纯壳。
 *     目录排除已展开卡片与 paused（pausedCount 单独返回），只列未展开 active（有实质内容优先 + updatedAt 降序），
 *     可选放至多 1 条近 recentClosedDays 天内且有真实 outcome 的 closed（includeClosedInCatalog === true 时）。
 *   - no_paused_catalog：卡片同旧版（active 按 updatedAt 降序取前 activeLimit，不强行 focus、不拦壳卡）；
 *     目录排除 paused（未展开 active + 可配 closed）。
 *   - legacy：旧行为回滚——active 按 updatedAt 降序取前 activeLimit 入卡；
 *     目录直接复用 event-render.js 的 filterCatalogVisiblePre 口径（active + paused + 近 14 天 closed），排除已展开卡片。
 *
 * 纪律：不修改输入数组或事件对象；返回的 cards / catalog 元素均为传入的原始事件对象引用（不克隆、不丢 id），
 *       且 catalog 与 cards 的 id 集合严格不相交。
 */

import { filterCatalogVisiblePre, DEFAULT_RECENT_CLOSED_DAYS } from './event-render.js'

export const EVENT_VISIBILITY_MODES = Object.freeze(['focus_first', 'no_paused_catalog', 'legacy'])

const DAY_MS = 24 * 3600 * 1000

export function normalizeEventVisibilityModePre(v) {
  return typeof v === 'string' && EVENT_VISIBILITY_MODES.includes(v) ? v : 'focus_first'
}

// status 缺省按 'active' 处理，与 filterCatalogVisiblePre 的既有约定一致（早期事件/夹具可能无 status）
const statusOf = (ev) => String((ev && ev.status) || 'active')

const updatedAtOf = (ev) => {
  const t = Number(ev && ev.updatedAt)
  return Number.isFinite(t) ? t : 0
}

const hasSummaryText = (ev) => Boolean(ev) && ev.summary !== null && ev.summary !== undefined && String(ev.summary).trim().length > 0

// 与 event-store 写入约定一致：checkpoint.kind 缺省视为 'log'；显式 progress/handoff 等非 log 一律不算纯壳
const isLogCheckpoint = (cp) => Boolean(cp) && typeof cp === 'object' && (cp.kind === undefined || cp.kind === null || cp.kind === 'log')

export function isLowInfoShellEventPre(ev) {
  if (!ev || typeof ev !== 'object') return false
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : null
  if (cps && cps.length > 0) {
    // 有非 log 检查点（progress/handoff 等）一律非纯壳；全为 log 时仅 <=2 条算纯壳
    if (cps.length > 2) return false
    return cps.every(isLogCheckpoint)
  }
  // checkpoints 为空数组或缺失：checkpointCount 是数字且 >1 说明有未展开的检查点，不算壳
  const count = cps
    ? cps.length
    : (typeof ev.checkpointCount === 'number' && Number.isFinite(ev.checkpointCount) ? ev.checkpointCount : 0)
  if (count > 1) return false
  // 无（或至多 1 条且未给出）检查点时，summary 为空即纯壳；summary 非空说明有实质摘要
  return !hasSummaryText(ev)
}

const toNonNegInt = (v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : fallback
}

const isRecentClosedWithOutcome = (ev, cutoff) => {
  if (statusOf(ev) !== 'closed') return false
  if (ev.outcome === undefined || ev.outcome === null || String(ev.outcome).trim().length === 0) return false
  const t = Number(ev.updatedAt) || Number(ev.closedAt) || 0
  return t >= cutoff
}

/**
 * @param {Array} events 事件对象数组
 * @param {object} [opts]
 * @returns {{cards: Array, catalog: Array, pausedCount: number, stats: {totalActive: number, hiddenShellsInCatalog: number, hiddenPausedFromCatalog: number}}}
 */
export function selectVisibleEventsPre(events, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const mode = normalizeEventVisibilityModePre(o.mode)
  const activeLimit = toNonNegInt(o.activeLimit, 2)
  const catalogLimit = toNonNegInt(o.catalogLimit, 12)
  const includeClosedInCatalog = o.includeClosedInCatalog === true
  const daysRaw = Number(o.recentClosedDays)
  const recentClosedDays = o.recentClosedDays !== undefined && o.recentClosedDays !== null && Number.isFinite(daysRaw) && daysRaw >= 0
    ? daysRaw
    : DEFAULT_RECENT_CLOSED_DAYS
  const nowRaw = Number(o.now)
  const now = o.now !== undefined && o.now !== null && Number.isFinite(nowRaw) && nowRaw >= 0 ? nowRaw : Date.now()
  const cutoff = now - recentClosedDays * DAY_MS

  // 过滤无 id / 非对象项并按 String(id) 去重（保留首见原始引用与输入顺序）
  const list = []
  const byKey = new Map()
  const rawList = Array.isArray(events) ? events : []
  for (let i = 0; i < rawList.length; i++) {
    const ev = rawList[i]
    if (!ev || typeof ev !== 'object') continue
    if (ev.id === undefined || ev.id === null || String(ev.id) === '') continue
    const key = String(ev.id)
    if (byKey.has(key)) continue
    const entry = { ev, key, index: i }
    byKey.set(key, entry)
    list.push(entry)
  }

  const actives = list.filter((e) => statusOf(e.ev) === 'active')
  const totalActive = actives.length
  const pausedCount = list.reduce((n, e) => n + (statusOf(e.ev) === 'paused' ? 1 : 0), 0)

  const isShell = (entry) => isLowInfoShellEventPre(entry.ev)
  const byUpdatedDesc = (a, b) => (updatedAtOf(b.ev) - updatedAtOf(a.ev)) || (a.index - b.index)
  const bySubstanceThenUpdated = (a, b) => (Number(isShell(a)) - Number(isShell(b))) || byUpdatedDesc(a, b)

  const cards = []
  const cardKeys = new Set()
  const pushCard = (entry) => {
    if (cardKeys.has(entry.key)) return false
    cardKeys.add(entry.key)
    cards.push(entry.ev)
    return true
  }

  const pickOptionalClosed = (currentCatalogEntries) => {
    if (!includeClosedInCatalog || currentCatalogEntries.length >= catalogLimit) return
    const closedCandidates = list
      .filter((e) => isRecentClosedWithOutcome(e.ev, cutoff) && !cardKeys.has(e.key))
      .sort(byUpdatedDesc)
    // 至多占 1 个名额，追加在 active 之后（不挤占 active 名额）
    if (closedCandidates.length > 0) currentCatalogEntries.push(closedCandidates[0])
  }

  let catalogEntries = []

  if (mode === 'legacy') {
    const sortedActives = actives.slice().sort(byUpdatedDesc)
    for (const entry of sortedActives) {
      if (cards.length >= activeLimit) break
      pushCard(entry)
    }
    // 直接复用旧 filterCatalogVisiblePre 保证口径逐条对齐（active / paused / 近 N 天 closed）
    const legacyVisible = filterCatalogVisiblePre(list.map((e) => e.ev), { now, recentClosedDays }).visible
    const seenLegacy = new Set()
    const legacyEntries = []
    for (const ev of legacyVisible) {
      const key = String(ev.id)
      if (cardKeys.has(key) || seenLegacy.has(key)) continue
      seenLegacy.add(key)
      legacyEntries.push({ ev, key, index: legacyEntries.length })
    }
    catalogEntries = legacyEntries.sort(byUpdatedDesc).slice(0, catalogLimit)
  } else if (mode === 'no_paused_catalog') {
    const sortedActives = actives.slice().sort(byUpdatedDesc)
    for (const entry of sortedActives) {
      if (cards.length >= activeLimit) break
      pushCard(entry)
    }
    catalogEntries = actives
      .filter((e) => !cardKeys.has(e.key))
      .sort(byUpdatedDesc)
      .slice(0, catalogLimit)
    pickOptionalClosed(catalogEntries)
  } else {
    // focus_first
    const focusIds = Array.isArray(o.focusEventIds) ? o.focusEventIds : []
    const activeByKey = new Map(actives.map((e) => [e.key, e]))
    for (const fid of focusIds) {
      if (cards.length >= activeLimit) break
      if (fid === undefined || fid === null || String(fid) === '') continue
      const entry = activeByKey.get(String(fid))
      if (entry) pushCard(entry)
    }
    const maxShellCards = toNonNegInt(o.maxShellCards, 1)
    let shellCount = cards.filter((ev) => isLowInfoShellEventPre(ev)).length
    const rest = actives
      .filter((e) => !cardKeys.has(e.key))
      .sort(bySubstanceThenUpdated)
    for (const entry of rest) {
      if (cards.length >= activeLimit) break
      if (isShell(entry)) {
        if (shellCount >= maxShellCards) continue // 宁可卡槽留空也不超纯壳上限
        shellCount++
      }
      pushCard(entry)
    }
    catalogEntries = actives
      .filter((e) => !cardKeys.has(e.key))
      .sort(bySubstanceThenUpdated)
      .slice(0, catalogLimit)
    pickOptionalClosed(catalogEntries)
  }

  const catalog = catalogEntries.map((e) => e.ev)
  const catalogKeys = new Set(catalogEntries.map((e) => e.key))

  let hiddenShellsInCatalog = 0
  for (const entry of actives) {
    if (!isShell(entry)) continue
    if (!cardKeys.has(entry.key) && !catalogKeys.has(entry.key)) hiddenShellsInCatalog++
  }
  let hiddenPausedFromCatalog = 0
  for (const entry of list) {
    if (statusOf(entry.ev) !== 'paused') continue
    if (!catalogKeys.has(entry.key)) hiddenPausedFromCatalog++
  }

  return {
    cards,
    catalog,
    pausedCount,
    stats: {
      totalActive,
      hiddenShellsInCatalog,
      hiddenPausedFromCatalog,
    },
  }
}

export default {
  EVENT_VISIBILITY_MODES,
  normalizeEventVisibilityModePre,
  isLowInfoShellEventPre,
  selectVisibleEventsPre,
}
