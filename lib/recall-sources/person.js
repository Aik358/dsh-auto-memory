/**
 * lib/recall-sources/person.js — 用户画像与共同经历只读源适配器（P1）。
 * S-PERSON：合并独立 person 事件库 + 当前/跨工作区事件库的 userPercept（仅 accepted/used）。
 * S-EXPERIENCE：逻辑投影当前工作区事件的 sharedGround / commitments 与非空 outcome 里程碑。
 * 只读纪律：只读磁盘，绝不写任何事件库、绝不生成新文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { readStorePre } from '../event-store.js'

const MAX_STORE_BYTES = 64 * 1024 * 1024
const HEX64_RE = /\b(?:sha256:)?[0-9a-f]{64}\b/gi

function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

function cutSafe(s, max) {
  const str = String(s == null ? '' : s)
  if (str.length <= max) return str
  if (max <= 1) return '\u2026'
  return str.slice(0, max - 1) + '\u2026'
}

function s(val) {
  return typeof val === 'string' ? val.trim() : (val == null ? '' : String(val).trim())
}

function normalizePerceptText(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanEmbedText(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(HEX64_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

const PERCEPT_KIND_LABELS = {
  preference: '偏好',
  state: '当前状态',
  'unfinished-goal': '未完成目标',
  unfinished: '未完成目标',
  authorResponse: '用户回应',
  'author-response': '用户回应',
}

function kindLabelOf(kind) {
  const k = s(kind)
  return PERCEPT_KIND_LABELS[k] || '画像'
}

function resolvePathsInfo(ctx = {}) {
  const p = (ctx && ctx.paths) || {}
  const handoffDir = ctx.handoffDir || p.handoffDir || (p.projectDir ? path.join(p.projectDir, 'handoff') : '') || ''
  const projectDir = p.projectDir || (handoffDir ? path.dirname(handoffDir) : '') || ''
  const userDir = ctx.userDir || p.userDir || ''
  let dshHome = ctx.dshHome || p.dshHome || ''
  if (!dshHome && userDir) {
    const base = path.basename(path.resolve(userDir)).toLowerCase()
    if (base === 'memory') dshHome = path.dirname(path.resolve(userDir))
  }
  const ws = ctx.workspaceCwd || p.ws || projectDir || ''
  return { handoffDir, projectDir, userDir, dshHome, ws }
}

async function readEventsFromStoreFile(storePath) {
  if (!storePath) return []
  try {
    const st = fs.statSync(storePath)
    if (!st.isFile() || st.size > MAX_STORE_BYTES) return []
  } catch (_) {
    return []
  }
  try {
    const store = await readStorePre(storePath)
    if (store && Array.isArray(store.events)) return store.events.filter((e) => e && typeof e === 'object')
  } catch (_) {
    // 兼容 events 为 map 的历史/外部文件
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    const raw = parsed && parsed.events
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : [])
    return list.filter((e) => e && typeof e === 'object')
  } catch (_) {
    return []
  }
}

function pushUniquePath(list, seen, p) {
  if (!p) return
  const key = path.resolve(p)
  if (seen.has(key)) return
  seen.add(key)
  list.push(key)
}

/** 发现跨工作区 handoff/event-store.json（限定在 workspaces 直接子目录内，受控有界）。 */
function discoverWorkspaceEventStores(info) {
  const files = []
  const seen = new Set()
  if (info.handoffDir) pushUniquePath(files, seen, path.join(info.handoffDir, 'event-store.json'))

  const candidateBases = []
  if (info.dshHome) candidateBases.push(path.join(info.dshHome, 'memory', 'workspaces'))
  if (info.projectDir) candidateBases.push(path.dirname(info.projectDir))
  for (const base of candidateBases) {
    let entries = []
    try {
      entries = fs.readdirSync(base, { withFileTypes: true })
    } catch (_) {
      continue
    }
    for (const d of entries) {
      if (!d.isDirectory() || d.isSymbolicLink()) continue
      pushUniquePath(files, seen, path.join(base, d.name, 'handoff', 'event-store.json'))
    }
  }
  return files
}

function discoverPersonStoreFiles(info) {
  const files = []
  const seen = new Set()
  if (info.dshHome) pushUniquePath(files, seen, path.join(info.dshHome, 'memory', 'person', 'event-store.json'))
  if (info.userDir) pushUniquePath(files, seen, path.join(info.userDir, 'person', 'event-store.json'))
  return files
}

/** 收集事件上的 userPercept：兼容事件顶层 userPercept 与 checkpoints[].userPercept。 */
function collectPerceptsOfEvent(ev) {
  const out = []
  const pushList = (arr) => {
    if (!Array.isArray(arr)) return
    for (const item of arr) {
      if (item && typeof item === 'object') out.push(item)
    }
  }
  pushList(ev.userPercept)
  if (Array.isArray(ev.checkpoints)) {
    for (const cp of ev.checkpoints) {
      if (cp && typeof cp === 'object') pushList(cp.userPercept)
    }
  }
  return out
}

function makePersonItem(item, workspaceRef, sourceEvent, fromGlobalStore) {
  const text = normalizePerceptText(item.text)
  if (!text) return null
  const stage = s(item.stage)
  if (stage !== 'accepted' && stage !== 'used') return null
  const kind = s(item.kind) || 'preference'
  const label = kindLabelOf(kind)
  const itemId = 'person:' + sha256Hex(text).slice(0, 16)
  const embedText = cleanEmbedText('[' + label + '] ' + text)
  if (!embedText) return null
  const evName = cleanEmbedText(s(sourceEvent && sourceEvent.name) || '')
  const lexParts = [label, text, stage]
  if (evName && !evName.includes('\\')) lexParts.push(evName)
  const detailParts = [label + '：' + text, '确认阶段：' + (stage === 'accepted' ? '用户已确认 (accepted)' : '实际已使用 (used)')]
  if (evName) detailParts.push('来源事件：' + evName)
  if (s(item.sourceRef)) detailParts.push('来源标记：' + s(item.sourceRef))
  const updatedAt = Number(item.at || (sourceEvent && sourceEvent.updatedAt) || 0) || 0
  return {
    itemId,
    sourceId: 'S-PERSON',
    kind: 'person-perception',
    layerGroup: '用户画像',
    parentId: sourceEvent && s(sourceEvent.id) ? 'evt:' + s(sourceEvent.id) : null,
    workspaceRef,
    status: 'current',
    statusLabel: null,
    sourceRef: fromGlobalStore ? 'person/event-store.json' : 'userPercept:' + s(item.kind || 'preference'),
    lineStart: 0,
    lineEnd: 0,
    ...(s(item.eventId || (sourceEvent && sourceEvent.id)) ? { eventId: s(item.eventId || (sourceEvent && sourceEvent.id)) } : {}),
    stage,
    perceptKind: kind,
    embedText,
    lexicalText: lexParts.filter(Boolean).join('\n'),
    displayTitle: cutSafe(label + '：' + text, 140),
    displayText: cutSafe(text, 400),
    detailText: cutSafe(detailParts.join('\n'), 4000),
    contentHash: sha256Hex(embedText),
    updatedAt,
  }
}

function buildPersonCatalog(ctx) {
  const info = resolvePathsInfo(ctx)
  const items = []
  const diagnostics = []
  const seenIds = new Set()
  const add = (it) => {
    if (!it || seenIds.has(it.itemId)) return
    seenIds.add(it.itemId)
    items.push(it)
  }
  // 1) 独立 person store（用户全局画像 → workspaceRef: "user"）
  for (const fp of discoverPersonStoreFiles(info)) {
    const events = readEventsFromStoreFileSync(fp, diagnostics)
    for (const ev of events) {
      for (const p of collectPerceptsOfEvent(ev)) {
        add(makePersonItem(p, 'user', ev, true))
      }
    }
  }
  // 2) 当前及跨工作区事件库（先当前工作区，后其它工作区；同文本去重时优先保留 user 全局/当前工作区来源）
  const storeFiles = discoverWorkspaceEventStores(info)
  const currentStore = info.handoffDir ? path.resolve(path.join(info.handoffDir, 'event-store.json')) : ''
  storeFiles.sort((a, b) => {
    const rank = (p) => (p === currentStore ? 0 : (path.resolve(p).startsWith(path.resolve(info.projectDir || '\0') + path.sep) ? 1 : 2))
    return rank(a) - rank(b)
  })
  for (const fp of storeFiles) {
    const events = readEventsFromStoreFileSync(fp, diagnostics)
    for (const ev of events) {
      for (const p of collectPerceptsOfEvent(ev)) {
        add(makePersonItem(p, info.ws, ev, false))
      }
    }
  }
  items.sort((a, b) => (b.updatedAt - a.updatedAt) || a.itemId.localeCompare(b.itemId))
  const uniqueDiagnostics = [...new Set(diagnostics)]
  return { items, complete: uniqueDiagnostics.length === 0, partial: uniqueDiagnostics.length > 0, ...(uniqueDiagnostics.length ? { reason: uniqueDiagnostics[0] } : {}), skippedCount: uniqueDiagnostics.length, diagnostics: uniqueDiagnostics }
}

function readEventsFromStoreFileSync(storePath, diagnostics = []) {
  let st
  try {
    st = fs.statSync(storePath)
  } catch (_) {
    return []
  }
  if (!st.isFile()) return []
  if (st.size > MAX_STORE_BYTES) {
    if (Array.isArray(diagnostics)) diagnostics.push('person-source-over-soft-cap')
    return []
  }
  try {
    const raw = fs.readFileSync(storePath, 'utf8')
    const parsed = JSON.parse(raw)
    const ev = parsed && parsed.events
    const list = Array.isArray(ev) ? ev : (ev && typeof ev === 'object' ? Object.values(ev) : [])
    return list.filter((e) => e && typeof e === 'object')
  } catch (_) {
    return []
  }
}

function makeExpBase({ ev, text, subLabel, detailLines, extraLex, workspaceRef }) {
  const cleanT = cleanEmbedText(text)
  if (!cleanT) return null
  const evId = s(ev.id)
  const embedText = cleanEmbedText(subLabel + ' ' + cleanT)
  const contentHash = sha256Hex(embedText)
  const itemId = 'exp:' + sha256Hex(evId + embedText).slice(0, 16)
  const evName = cleanEmbedText(s(ev.name) || evId)
  return {
    itemId,
    sourceId: 'S-EXPERIENCE',
    kind: 'shared-experience',
    layerGroup: '共同经历',
    parentId: evId ? 'evt:' + evId : null,
    workspaceRef,
    status: 'current',
    statusLabel: null,
    sourceRef: 'event-store.json#' + evId,
    lineStart: 0,
    lineEnd: 0,
    eventId: evId,
    contentHash,
    embedText,
    lexicalText: [evName, subLabel, cleanT, ...(extraLex || [])].filter(Boolean).join('\n'),
    displayTitle: cutSafe(evName + ' · ' + cleanT, 140),
    displayText: cutSafe(cleanT, 400),
    detailText: cutSafe(detailLines.join('\n'), 4000),
    updatedAt: Number(ev.updatedAt || 0) || 0,
    _dedupKey: evId + '\u0000' + contentHash,
  }
}

function collectExperienceItem(ev, item, typeTag, workspaceRef) {
  if (!item || typeof item !== 'object') return null
  if (typeTag === 'sharedGround') {
    const claim = s(item.claim || item.text)
    if (!claim) return null
    const by = s(item.confirmedBy)
    const correction = s(item.correction)
    const extra = correction ? '（修正：' + cutSafe(correction, 160) + '）' : ''
    const text = cutSafe(claim + extra, 1200)
    return makeExpBase({
      ev,
      text,
      subLabel: '[已达成共识]',
      extraLex: [by ? '确认方：' + by : '', correction ? '修正：' + correction : ''],
      detailLines: ['共识：' + claim, by ? '确认方：' + by : '', correction ? '修正：' + correction : ''].filter(Boolean),
      workspaceRef,
    })
  }
  const promise = s(item.promise || item.text)
  if (!promise) return null
  const boundary = s(item.boundary)
  const st = s(item.state)
  const text = cutSafe(promise + (boundary ? '（边界：' + cutSafe(boundary, 160) + '）' : ''), 1200)
  return makeExpBase({
    ev,
    text,
    subLabel: '[共同约定]',
    extraLex: [boundary ? '边界：' + boundary : '', st ? '状态：' + st : ''],
    detailLines: ['约定：' + promise, boundary ? '边界：' + boundary : '', st ? '约定状态：' + st : ''].filter(Boolean),
    workspaceRef,
  })
}

function buildExperienceCatalog(ctx) {
  const info = resolvePathsInfo(ctx)
  const storePath = info.handoffDir ? path.join(info.handoffDir, 'event-store.json') : ''
  const diagnostics = []
  const events = readEventsFromStoreFileSync(storePath, diagnostics)
  const out = []
  const seen = new Set()
  const add = (it) => {
    if (!it || seen.has(it._dedupKey)) return
    seen.add(it._dedupKey)
    const { _dedupKey, ...rest } = it
    out.push(rest)
  }

  for (const ev of events) {
    // 1) 事件顶层 sharedGround / commitments
    if (Array.isArray(ev.sharedGround)) {
      for (const sg of ev.sharedGround) add(collectExperienceItem(ev, sg, 'sharedGround', info.ws))
    }
    if (Array.isArray(ev.commitments)) {
      for (const cm of ev.commitments) add(collectExperienceItem(ev, cm, 'commitments', info.ws))
    }
    // 2) 检查点上的 sharedGround / commitments（兼容挂在 cp 上的写法）
    if (Array.isArray(ev.checkpoints)) {
      for (const cp of ev.checkpoints) {
        if (!cp || typeof cp !== 'object') continue
        if (Array.isArray(cp.sharedGround)) {
          for (const sg of cp.sharedGround) add(collectExperienceItem(ev, sg, 'sharedGround', info.ws))
        }
        if (Array.isArray(cp.commitments)) {
          for (const cm of cp.commitments) add(collectExperienceItem(ev, cm, 'commitments', info.ws))
        }
      }
    }
    // 3) 关键里程碑：事件 outcome 非空时投影简短成果摘要（不整篇复制正文）
    const outcome = s(ev.outcome)
    if (outcome) {
      const shortOutcome = cutSafe(outcome.replace(/\s+/g, ' '), 360)
      const text = cutSafe(shortOutcome, 600)
      const evName = s(ev.name) || s(ev.id)
      add(makeExpBase({
        ev,
        text,
        subLabel: '[里程碑成果]',
        extraLex: [evName],
        detailLines: ['事件：' + evName, '成果：' + outcome],
        workspaceRef: info.ws,
      }))
    }
  }
  out.sort((a, b) => (b.updatedAt - a.updatedAt) || a.itemId.localeCompare(b.itemId))
  const uniqueDiagnostics = [...new Set(diagnostics)]
  return { items: out, complete: uniqueDiagnostics.length === 0, partial: uniqueDiagnostics.length > 0, ...(uniqueDiagnostics.length ? { reason: uniqueDiagnostics[0] } : {}), skippedCount: uniqueDiagnostics.length, diagnostics: uniqueDiagnostics }
}

function makeDescriptor({ sourceId, kind, layerGroup, workspacePolicy, storageIds, catalogFn, resolveFn }) {
  return {
    sourceId,
    sourceVersion: 1,
    storageIds,
    kind,
    layerGroup,
    defaultTier: 'memory',
    scope: 'memory',
    workspacePolicy,
    readCatalog: async (ctx = {}) => catalogFn(ctx),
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
    resolveItem: async (itemId, ctx = {}) => resolveFn(itemId, ctx),
    injection: { mode: 'none' },
    autoRecall: { mode: 'none' },
  }
}

/**
 * 构建 S-PERSON 与 S-EXPERIENCE 两个源描述符。
 * @returns {Array<object>}
 */
export function buildPersonSourceDescriptors() {
  return [
    makeDescriptor({
      sourceId: 'S-PERSON',
      kind: 'person-perception',
      layerGroup: '用户画像',
      workspacePolicy: 'user-global',
      storageIds: ['S-PERSON'],
      catalogFn: buildPersonCatalog,
      resolveFn: async (itemId, ctx) => {
        if (typeof itemId !== 'string' || !itemId.startsWith('person:')) return null
        return buildPersonCatalog(ctx).items.find((it) => it.itemId === itemId) || null
      },
    }),
    makeDescriptor({
      sourceId: 'S-EXPERIENCE',
      kind: 'shared-experience',
      layerGroup: '共同经历',
      workspacePolicy: 'current-workspace',
      storageIds: ['S-EVENTS'],
      catalogFn: buildExperienceCatalog,
      resolveFn: async (itemId, ctx) => {
        if (typeof itemId !== 'string' || !itemId.startsWith('exp:')) return null
        return buildExperienceCatalog(ctx).items.find((it) => it.itemId === itemId) || null
      },
    }),
  ]
}
