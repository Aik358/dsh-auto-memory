/**
 * lib/recall-sources/event.js — 事件与检查点只读源适配器（P1）。
 * 数据源：<handoffDir>/event-store.json（S-EVENTS）。
 * 只读纪律：只读磁盘，绝不写事件库、绝不改检查点。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { readStorePre } from '../event-store.js'
import { composeCheckpointEmbedTextPre, resolveCheckpointStableKeyPre } from '../vector-identity.js'
import {
  normalizeLifecycleModePre,
  normalizeFoldSidecarPre,
  foldSidecarPathPre,
  readFoldSidecarFilePre,
  projectFoldedCatalogItemsPre,
  sha256HexPre,
} from '../event-lifecycle-fold.js'

const MAX_STORE_BYTES = 64 * 1024 * 1024 // 软告警线（P0 起不再因超线直接返回空目录）
const HARD_READ_CEILING_BYTES = 128 * 1024 * 1024 // 读取硬上限 128MiB（防极端内存爆栈）
const OVERSIZE_KEEP_BUDGET_BYTES = 48 * 1024 * 1024 // 超软线时有界保留事件/检查点投影字节预算

/** 超软线时有界裁剪：优先保留全部 active/paused 事件与非超长检查点尾部，并保留最近 closed 事件直到预算用尽；绝不返回空目录冒充无数据。 */
function boundOversizeEventsPre(list, budgetBytes = OVERSIZE_KEEP_BUDGET_BYTES) {
  const nonClosed = []
  const closedSorted = []
  for (const e of list) {
    if (e && e.status === 'closed') closedSorted.push(e)
    else nonClosed.push(e)
  }
  closedSorted.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  const kept = []
  let bytes = 0
  let truncatedCpsCount = 0
  const packEvent = (ev, cpCap) => {
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
    const slice = cpCap >= cps.length ? cps : cps.slice(Math.max(0, cps.length - cpCap))
    if (slice.length < cps.length) truncatedCpsCount += (cps.length - slice.length)
    return Object.assign({}, ev, { checkpoints: slice })
  }
  for (const ev of nonClosed) {
    const approx = JSON.stringify(ev).length * 2
    if (bytes + approx <= budgetBytes) { kept.push(ev); bytes += approx }
    else {
      const compactEv = packEvent(ev, 12)
      const b2 = JSON.stringify(compactEv).length * 2
      if (bytes + b2 <= budgetBytes) { kept.push(compactEv); bytes += b2 }
    }
  }
  for (const ev of closedSorted) {
    const approx = JSON.stringify(ev).length * 2
    if (bytes + approx <= budgetBytes) { kept.push(ev); bytes += approx }
    else break
  }
  return { events: kept, truncatedCpsCount }
}
const HEX64_RE = /\b(?:sha256:)?[0-9a-f]{64}\b/gi

function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

function cutSafe(s, max) {
  const str = String(s == null ? '' : s)
  if (str.length <= max) return str
  if (max <= 1) return '\u2026'
  let cut = str.slice(0, max - 1)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut + '\u2026'
}

function cleanEmbedText(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(HEX64_RE, ' ')
    .replace(/[A-Za-z]:\\[^\s]+/g, (m) => path.basename(m))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanDisplay(raw) {
  return String(raw == null ? '' : raw)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function s(val) {
  return typeof val === 'string' ? val.trim() : (val == null ? '' : String(val).trim())
}

/** 事件 sections 四段（真实 schema 为 goal/doing/deadend/next，兼容 state/dead 别名）。 */
function eventSections(ev) {
  const sec = (ev && ev.sections && typeof ev.sections === 'object') ? ev.sections : {}
  return {
    goal: s(sec.goal),
    doing: s(sec.doing != null && sec.doing !== '' ? sec.doing : sec.state),
    deadend: s(sec.deadend != null && sec.deadend !== '' ? sec.deadend : sec.dead),
    next: s(sec.next),
  }
}

/** 检查点四段（goal/state/dead/next），兼容嵌套 quad 对象。 */
function cpQuad(c) {
  const q = (c && c.quad && typeof c.quad === 'object') ? c.quad : {}
  const pick = (k) => s(c && c[k] != null && c[k] !== '' ? c[k] : q[k])
  return {
    goal: pick('goal'),
    state: pick('state'),
    dead: pick('dead'),
    next: pick('next'),
  }
}

function eventStatusOf(ev) {
  const st = s(ev && ev.status)
  if (st === 'closed' || st === 'paused' || st === 'superseded' || st === 'retracted') return st
  return 'current'
}

function eventStatusLabel(status) {
  if (status === 'closed') return '已完成'
  if (status === 'paused') return '已暂停'
  if (status === 'superseded') return '已过时'
  if (status === 'retracted') return '已撤回'
  return null
}

function checkpointStatusOf(c) {
  const st = s(c && c.status).toLowerCase()
  if (st === 'superseded' || c && c.superseded === true) return 'superseded'
  if (st === 'retracted' || c && c.retracted === true) return 'retracted'
  if (st === 'closed') return 'closed'
  return 'current'
}

function cpStatusLabel(st) {
  if (st === 'superseded') return '已过时'
  if (st === 'retracted') return '已撤回'
  if (st === 'closed') return '已完成'
  return null
}

function resolveHandoffDir(ctx = {}) {
  const p = (ctx && ctx.paths) || {}
  return ctx.handoffDir || p.handoffDir || (p.projectDir ? path.join(p.projectDir, 'handoff') : '') || ''
}

function resolveWorkspaceRef(ctx = {}, handoffDir) {
  const p = (ctx && ctx.paths) || {}
  return ctx.workspaceCwd || p.ws || p.projectDir || (handoffDir ? path.dirname(handoffDir) : '') || ''
}

/** 兼容 store.events 为数组或对象 map 两种磁盘形态；优先复用 event-store.js 的 readStorePre。 */
async function loadEvents(handoffDir) {
  if (!handoffDir) return { events: [], complete: true, diagnostics: [] }
  const storePath = path.join(handoffDir, 'event-store.json')
  if (!fs.existsSync(storePath)) return { events: [], complete: true, diagnostics: [] }
  try {
    const st = fs.statSync(storePath)
    if (!st.isFile() || st.size > HARD_READ_CEILING_BYTES) {
      return { events: [], complete: false, diagnostics: ['event-store-oversized-over-hard-ceiling'] }
    }
    var _fileSizeBytes = st.size
  } catch (_) {
    return { events: [], complete: false, diagnostics: ['event-store-stat-failed'] }
  }
  try {
    const store = await readStorePre(storePath)
    if (store && Array.isArray(store.events)) {
      const cleanList = store.events.filter((e) => e && typeof e === 'object')
      if (_fileSizeBytes > MAX_STORE_BYTES) {
        const b = boundOversizeEventsPre(cleanList)
        // ★complete:false 明确告知下游「目录不完整」，下游有命中时显示 [部分结果] 且绝不据此清理孤儿向量
        return { events: b.events, complete: false, diagnostics: ['event-store-over-soft-cap-bounded-subset: omitted closed/cps=' + b.truncatedCpsCount] }
      }
      return { events: cleanList, complete: true, diagnostics: [] }
    }
  } catch (_) {
    // 落到 JSON 直读以兼容 events 为对象 map 的旧档
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    const rawEv = parsed && parsed.events
    let list = []
    if (Array.isArray(rawEv)) list = rawEv
    else if (rawEv && typeof rawEv === 'object') list = Object.values(rawEv)
    const events = list.filter((e) => e && typeof e === 'object' && s(e.id))
    return { events, complete: true, diagnostics: [] }
  } catch (_) {
    return { events: [], complete: false, diagnostics: ['event-store-parse-failed'] }
  }
}

function buildOverviewItem(ev, workspaceRef) {
  const evId = s(ev.id)
  const name = cleanDisplay(ev.name) || evId
  const summary = cleanDisplay(ev.summary)
  const sec = eventSections(ev)
  const parts = []
  const seenTexts = new Set()
  const pushSeg = (label, text) => {
    const t = s(text)
    if (!t) return
    const key = t.replace(/\s+/g, ' ')
    if (seenTexts.has(key)) return // 相邻/完全重复文本段去重
    seenTexts.add(key)
    parts.push((label ? ' [' + label + '] ' : '') + t)
  }
  parts.push('[事件] ' + name)
  seenTexts.add(name.replace(/\s+/g, ' '))
  pushSeg('总览', summary)
  pushSeg('目标', sec.goal)
  pushSeg('进展', sec.doing)
  pushSeg('问题', sec.deadend)
  pushSeg('下一步', sec.next)
  const embedText = cleanEmbedText(parts.join(''))
  if (!embedText) return null

  const members = Array.isArray(ev.members) ? ev.members.map((m) => path.basename(String(m || ''))).filter(Boolean) : []
  const lexParts = [name]
  if (summary) lexParts.push(summary)
  lexParts.push(sec.goal, sec.doing, sec.deadend, sec.next)
  if (s(ev.outcome)) lexParts.push(s(ev.outcome))
  if (Array.isArray(ev.outcomes)) lexParts.push(ev.outcomes.map(s).filter(Boolean).join(' '))
  if (members.length) lexParts.push(members.join(' '))
  if (ev.pausedReason && s(ev.pausedReason)) lexParts.push(s(ev.pausedReason))

  const displayText = summary || sec.goal || sec.doing || sec.deadend || sec.next || name
  const detailParts = ['# ' + name]
  if (summary) detailParts.push('总览：' + summary)
  if (sec.goal) detailParts.push('目标：' + sec.goal)
  if (sec.doing) detailParts.push('进展：' + sec.doing)
  if (sec.deadend) detailParts.push('问题：' + sec.deadend)
  if (sec.next) detailParts.push('下一步：' + sec.next)
  if (s(ev.outcome)) detailParts.push('成果：' + s(ev.outcome))
  if (s(ev.pausedReason)) detailParts.push('暂停原因：' + s(ev.pausedReason))

  const status = eventStatusOf(ev)
  const updatedAt = Number(ev.updatedAt || ev.endMs || ev.startMs || 0) || 0
  return {
    itemId: 'evt:' + evId,
    sourceId: 'S-EVENTS',
    kind: 'event-overview',
    layerGroup: '事件与检查点',
    parentId: null,
    workspaceRef,
    status,
    statusLabel: eventStatusLabel(status),
    sourceRef: 'event-store.json#' + evId,
    lineStart: 0,
    lineEnd: 0,
    eventId: evId,
    embedText,
    lexicalText: lexParts.filter(Boolean).join('\n'),
    displayTitle: cutSafe(name, 140),
    displayText: cutSafe(displayText, 400),
    detailText: cutSafe(detailParts.join('\n'), 4000),
    contentHash: sha256Hex(embedText),
    updatedAt,
  }
}

function buildCheckpointItem(ev, idx, workspaceRef) {
  const c = Array.isArray(ev.checkpoints) ? ev.checkpoints[idx] : null
  if (!c || typeof c !== 'object') return null
  const evId = s(ev.id)
  const evName = cleanDisplay(ev.name) || evId
  const text = cleanDisplay(c.text)
  const q = cpQuad(c)
  if (!text && !q.goal && !q.state && !q.dead && !q.next) return null

  // embedText 只含检查点自身 kind + 四段 + text（绝不拼父事件可变 name，父改名 0 重嵌检查点）；
  // lexicalText 与 displayTitle/detailText 继续保留父标题供词法检索与展示。
  const quadLabels = [
    ['goal', '[目标] ', q.goal],
    ['state', '[现状] ', q.state],
    ['dead', '[遇到的问题] ', q.dead],
    ['next', '[下一步] ', q.next],
  ]
  const embedText = cleanEmbedText(composeCheckpointEmbedTextPre(ev, c))
  if (!embedText) return null
  const stable = resolveCheckpointStableKeyPre(ev, c, idx)

  let displayText = ''
  if (text) {
    displayText = cutSafe(text, 300)
  } else {
    const quadTagMap = { goal: '目标', state: '现状', dead: '问题', next: '下一步' }
    const firstQuad = quadLabels.find(([, , val]) => val)
    displayText = firstQuad ? (quadTagMap[firstQuad[1]] || firstQuad[1]) + '：' + firstQuad[2] : evName
  }

  const detailParts = ['事件：' + evName, '检查点 #' + idx + (s(c.kind) ? '（' + s(c.kind) + '）' : '')]
  if (q.goal) detailParts.push('目标：' + q.goal)
  if (q.state) detailParts.push('现状：' + q.state)
  if (q.dead) detailParts.push('遇到的问题：' + q.dead)
  if (q.next) detailParts.push('下一步：' + q.next)
  if (text) detailParts.push('记录：' + text)
  if (s(c.quoteRef)) {
    const ql = Number.isFinite(Number(c.quoteLine)) && Number(c.quoteLine) > 0 ? ' L' + Math.floor(Number(c.quoteLine)) : ''
    detailParts.push('来源引文' + ql + '：' + s(c.quoteRef))
  }

  const status = checkpointStatusOf(c)
  const updatedAt = Number(c.at || ev.updatedAt || 0) || 0
  const item = {
    itemId: 'evt:' + evId + '/cp/' + idx,
    sourceId: 'S-EVENTS',
    kind: 'event-checkpoint',
    layerGroup: '事件与检查点',
    parentId: 'evt:' + evId,
    workspaceRef,
    status,
    statusLabel: cpStatusLabel(status),
    sourceRef: 'event-store.json#' + evId + '/cp/' + idx,
    lineStart: 0,
    lineEnd: 0,
    eventId: evId,
    checkpointIndex: idx,
    ...(c.idemKey ? { idemKey: s(c.idemKey) } : {}),
    // 非破坏向量稳定身份元数据：公共 itemId 仍为 'evt:<evId>/cp/<idx>'，下钻/Reinforce/前端契约不变；
    // identityKind 为 uid/idemKey 时 vectorKey 跨数组下标偏移不变；index 兜底时下游回退原 itemId 派生。
    vectorKey: stable.key,
    identityKind: stable.identityKind,
    embedText,
    lexicalText: [evName, s(c.kind), q.goal, q.state, q.dead, q.next, text, s(c.quoteRef)].filter(Boolean).join('\n'),
    displayTitle: cutSafe(evName + ' #' + idx, 140),
    displayText: cutSafe(displayText, 400),
    detailText: cutSafe(detailParts.join('\n'), 4000),
    contentHash: sha256Hex(embedText),
    updatedAt,
  }
  // 非枚举挂载稳定身份与嵌入哈希元数据：不影响 Object.keys / JSON 序列化与既有键集断言
  Object.defineProperty(item, 'checkpointStableKey', { value: stable.key, enumerable: false, configurable: true })
  Object.defineProperty(item, 'vectorIdentityKey', { value: stable.key, enumerable: false, configurable: true })
  Object.defineProperty(item, 'vectorIdentityKind', { value: stable.identityKind, enumerable: false, configurable: true })
  Object.defineProperty(item, 'embeddedTextHash', { value: item.contentHash, enumerable: false, configurable: true })
  return item
}

/** 与 event-lifecycle-fold.js 内部 textHashOfGroupPre 完全一致的区间哈希（sha256(JSON.stringify(slice))）。 */
function foldRangeSourceHash(ev, startIndex, endIndex) {
  const cps = Array.isArray(ev && ev.checkpoints) ? ev.checkpoints : []
  return sha256HexPre(JSON.stringify(cps.slice(startIndex, endIndex + 1)))
}

/**
 * 过滤 sidecar.groups 中属于 ev 且【区间合法、互不重叠、sourceHash 与当前物理区间一致】的组。
 * 防脏 sidecar 误隐藏原检查点：任一校验失败即跳过该组（保留原 /cp/ 项全量可见）。
 */
function validFoldGroupsForEvent(ev, sidecarObj) {
  const evId = s(ev && ev.id)
  const cps = Array.isArray(ev && ev.checkpoints) ? ev.checkpoints : []
  const sc = normalizeFoldSidecarPre(sidecarObj)
  const valid = []
  const sorted = Object.entries(sc.groups)
    .filter(([, g]) => g && String(g.eventId) === evId)
    .map(([gk, g]) => ({ gk, g }))
    .sort((a, b) => (Number(a.g.startIndex) - Number(b.g.startIndex)) || String(a.gk).localeCompare(String(b.gk)))
  let lastEnd = -1
  for (const { gk, g } of sorted) {
    if (!Number.isInteger(g.startIndex) || !Number.isInteger(g.endIndex)) continue
    if (g.startIndex < 0 || g.endIndex >= cps.length || g.startIndex > g.endIndex || g.startIndex <= lastEnd) continue
    if (typeof g.digestText !== 'string' || !g.digestText.trim()) continue
    if (typeof g.sourceHash !== 'string' || !g.sourceHash) continue
    const actualHash = foldRangeSourceHash(ev, g.startIndex, g.endIndex)
    if (g.sourceHash !== actualHash && g.sourceHash !== 'sha256:' + actualHash) continue
    lastEnd = g.endIndex
    valid.push({ ...g, groupId: g.groupId || ('evt:' + evId + '/fold/' + g.startIndex) || gk })
  }
  return { groups: valid }
}

/** 构造折叠组摘要 item（readCatalog 与 resolveItem 共用，字段与 projectFoldedCatalogItemsPre 保持一致）。 */
function buildFoldGroupItem(ev, g, workspaceRef) {
  const evId = s(ev.id)
  const evName = cleanDisplay(ev.name) || evId
  const digest = String(g.digestText || '')
  const terms = Array.isArray(g.terms) ? g.terms : []
  const embedText = cleanEmbedText(digest)
  if (!embedText) return null
  const item = {
    itemId: 'evt:' + evId + '/fold/' + g.startIndex,
    sourceId: 'S-EVENTS',
    kind: 'event-checkpoint',
    layerGroup: '事件与检查点',
    parentId: 'evt:' + evId,
    workspaceRef,
    status: 'current',
    statusLabel: null,
    sourceRef: 'event-store.json#' + evId + '/fold/' + g.startIndex + '-' + g.endIndex,
    lineStart: 0,
    lineEnd: 0,
    eventId: evId,
    checkpointIndex: g.startIndex,
    foldGroup: true,
    startIndex: g.startIndex,
    endIndex: g.endIndex,
    embedText,
    lexicalText: [digest, terms.join(' ')].filter(Boolean).join('\n'),
    displayTitle: cutSafe(evName + ' · 折叠 #' + g.startIndex + '–#' + g.endIndex, 140),
    displayText: cutSafe(digest, 400),
    detailText: cutSafe('折叠区间：#' + g.startIndex + '–#' + g.endIndex + '（共 ' + (g.endIndex - g.startIndex + 1) + ' 条检查点）\n' + digest, 4000),
    contentHash: sha256Hex(embedText),
    updatedAt: Number(g.foldedAt || ev.updatedAt || 0) || 0,
  }
  return item
}

/** 读取旁挂折叠 sidecar：文件不存在返回空 sidecar 不报错；永不写 sidecar。 */
function loadFoldSidecarSafe(handoffDir) {
  if (!handoffDir) return { ok: true, exists: false, sidecar: { schemaVersion: 1, entries: {}, groups: {} } }
  try {
    const res = readFoldSidecarFilePre(foldSidecarPathPre(handoffDir))
    if (res && res.sidecar && res.ok !== false) return res
  } catch (_) {}
  return { ok: false, exists: false, sidecar: { schemaVersion: 1, entries: {}, groups: {} } }
}

/** 仅当 lifecycleMode==='apply' 且 eventFoldEnabled===true 时允许目录投影折叠（双重保险，默认不折叠）。 */
function isFoldCatalogProjectionEnabled(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  return normalizeLifecycleModePre(cfg.lifecycleMode) === 'apply' && cfg.eventFoldEnabled === true
}

async function collectForEvent(ev, workspaceRef, opts = {}) {
  const overview = buildOverviewItem(ev, workspaceRef)
  const out = []
  if (overview) out.push(overview)
  if (opts.foldEnabled === true && opts.sidecar) {
    const validGroups = validFoldGroupsForEvent(ev, opts.sidecar).groups
    if (validGroups.length > 0) {
      const groupsMap = {}
      for (const g of validGroups) groupsMap[g.groupId] = g
      const cleanSidecar = { schemaVersion: 1, entries: {}, groups: groupsMap }
      const projected = projectFoldedCatalogItemsPre(ev, cleanSidecar, {
        foldEnabled: true,
        buildCheckpointItem: (e, i) => buildCheckpointItem(e, i, workspaceRef),
      })
      const foldByStart = new Map(validGroups.map((g) => [g.startIndex, g]))
      for (const pIt of projected) {
        if (pIt && pIt.foldGroup === true) {
          const g = foldByStart.get(pIt.startIndex)
          const fullItem = g ? buildFoldGroupItem(ev, g, workspaceRef) : null
          if (fullItem) out.push(fullItem)
        } else if (pIt) {
          // 直接用 buildCheckpointItem 原对象，保留非枚举元数据且与未开启折叠时逐字段一致
          const rawIt = buildCheckpointItem(ev, pIt.checkpointIndex, workspaceRef)
          if (rawIt) out.push(rawIt)
        }
      }
      return out
    }
  }
  const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
  for (let idx = 0; idx < cps.length; idx++) {
    const cpItem = buildCheckpointItem(ev, idx, workspaceRef)
    if (cpItem) out.push(cpItem)
  }
  return out
}

/**
 * 构建 S-EVENTS 源描述符（单元素数组）。
 * @returns {Array<object>}
 */
export function buildEventSourceDescriptors() {
  return [{
    sourceId: 'S-EVENTS',
    sourceVersion: 1,
    storageIds: ['S-EVENTS'],
    kind: 'event-overview',
    layerGroup: '事件与检查点',
    defaultTier: 'memory',
    scope: 'memory',
    workspacePolicy: 'current-workspace',
    readCatalog: async (ctx = {}) => {
      const handoffDir = resolveHandoffDir(ctx)
      const workspaceRef = resolveWorkspaceRef(ctx, handoffDir)
      const { events, complete, diagnostics } = await loadEvents(handoffDir)
      const foldEnabled = isFoldCatalogProjectionEnabled(ctx.config)
      const sidecar = foldEnabled ? loadFoldSidecarSafe(handoffDir).sidecar : null
      const items = []
      const seen = new Set()
      for (const ev of events) {
        if (!s(ev.id)) continue
        const list = await collectForEvent(ev, workspaceRef, { foldEnabled, sidecar })
        for (const it of list) {
          if (seen.has(it.itemId)) continue
          seen.add(it.itemId)
          items.push(it)
        }
      }
      return { items, complete, skippedCount: 0, diagnostics }
    },
    itemIdOf: (it) => it.itemId,
    parentIdOf: (it) => it.parentId || null,
    statusOf: (it) => it.status,
    embedTextOf: (it) => it.embedText,
    lexicalTextOf: (it) => [it.lexicalText],
    renderL0: (it) => ({
      id: it.itemId, title: it.displayTitle, excerpt: it.displayText, layerGroup: it.layerGroup,
      sourceId: it.sourceId, status: it.status, statusLabel: it.statusLabel,
    }),
    renderDetail: (it) => ({ text: it.detailText || it.lexicalText }),
    resolveItem: async (itemId, ctx = {}) => {
      if (typeof itemId !== 'string' || !itemId.startsWith('evt:')) return null
      const rest = itemId.slice(4)
      const foldMatch = /^(evt_[^/]+)\/fold\/(\d+)$/.exec(rest)
      if (foldMatch) {
        const foldEvId = foldMatch[1]
        const foldStart = Number(foldMatch[2])
        if (!Number.isSafeInteger(foldStart) || foldStart < 0) return null
        const handoffDir = resolveHandoffDir(ctx)
        const workspaceRef = resolveWorkspaceRef(ctx, handoffDir)
        const scRes = loadFoldSidecarSafe(handoffDir)
        if (!scRes.exists) return null
        const { events } = await loadEvents(handoffDir)
        const ev = events.find((e) => s(e.id) === foldEvId)
        if (!ev) return null
        const valid = validFoldGroupsForEvent(ev, scRes.sidecar).groups
        const g = valid.find((x) => x.startIndex === foldStart)
        if (!g) return null
        return buildFoldGroupItem(ev, g, workspaceRef)
      }
      let evId = ''
      let cpIdx = null
      const cpMatch = /^(.*)\/cp\/([^/]+)$/.exec(rest)
      if (cpMatch) {
        evId = cpMatch[1]
        if (!/^\d+$/.test(cpMatch[2])) return null
        cpIdx = Number(cpMatch[2])
      } else {
        if (rest.includes('/cp/') || rest.includes('/fold/')) return null
        evId = rest
      }
      if (!evId) return null
      const handoffDir = resolveHandoffDir(ctx)
      const workspaceRef = resolveWorkspaceRef(ctx, handoffDir)
      const { events } = await loadEvents(handoffDir)
      const ev = events.find((e) => s(e.id) === evId)
      if (!ev) return null
      if (cpIdx === null) return buildOverviewItem(ev, workspaceRef)
      const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints : []
      if (!Number.isInteger(cpIdx) || cpIdx < 0 || cpIdx >= cps.length) return null
      return buildCheckpointItem(ev, cpIdx, workspaceRef)
    },
    injection: { mode: 'none' },
    autoRecall: { mode: 'none' },
  }]
}
