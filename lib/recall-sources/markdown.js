/**
 * lib/recall-sources/markdown.js — Markdown 记忆源只读适配器（P1）。
 * 覆盖：S-USER / S-PROJ-NOTES / S-LOG / S-REFLECT / S-PLAN / S-HANDOFF-LEDGER /
 *       S-R4-DOC / S-ARCHIVE / S-HANDOFF-ARCHIVE / S-HANDOFF-PREV。
 * 只读纪律：绝不修改任何源文件、绝不写锚点、绝不写缓存；>5MiB 文件跳过并计 skipped。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseAnchors } from '../memory-anchor.js'
import { segmentMarkdownItems, computeSegmentId, normalizeRelativeSourceRef } from '../recall-segments.js'
import { statusOfBodyPre } from '../note-status.js'
import { computeRevision, DOCUMENT_MARKER, DOCUMENT_ID_RE, normalizeText } from '../ledger-doc/protocol.js'

const MAX_FILE_BYTES = 5 * 1024 * 1024
const HEX64_RE = /\b(?:sha256:)?[0-9a-f]{64}\b/gi
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const STATUS_PREFIX_RE = /^\s*dsh-status:\s*(?:current|superseded|retracted)\b[^\n]*$/gim
const LOG_LINE_START_RE = /^\s*(?:[-*+]|\d{1,3}[.、)])\s+\S/

function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

function cutSafe(s, max) {
  const str = String(s == null ? '' : s)
  if (str.length <= max) return str
  if (max <= 1) return '\u2026'
  return str.slice(0, max - 1) + '\u2026'
}

function cleanBody(raw) {
  return String(raw == null ? '' : raw)
    .replace(HTML_COMMENT_RE, ' ')
    .replace(STATUS_PREFIX_RE, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanEmbed(raw) {
  return cleanBody(raw)
    .replace(HEX64_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function statusLabelFor(status, info) {
  if (status === 'superseded') {
    const by = info && info.supersededBy ? String(info.supersededBy) : ''
    return by ? '已过时 → 最新见 ' + by : '已过时'
  }
  if (status === 'retracted') {
    const reason = info && info.reason ? String(info.reason) : ''
    return reason ? '已撤回（' + reason + '）' : '已撤回'
  }
  if (status === 'closed') return '已完成'
  if (status === 'paused') return '已暂停'
  return null
}

function makeTitle(text, fallback) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const firstRaw = lines.find((l) => !/^#{1,6}\s*$/.test(l)) || ''
  const first = firstRaw.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '').trim()
  return cutSafe(first || fallback || '未命名条目', 140)
}

function toPosixRel(rootDir, filePath) {
  return path.relative(path.resolve(rootDir), path.resolve(filePath)).replace(/\\/g, '/')
}

function resolvePathsOf(ctx = {}) {
  const p = (ctx && ctx.paths) || {}
  const userDir = ctx.userDir || p.userDir || ''
  const userFile = p.userFile || (userDir ? path.join(userDir, 'MEMORY.md') : '')
  let projectDir = p.projectDir || ctx.projectDir || ''
  if (!projectDir && p.notesPath) projectDir = path.dirname(p.notesPath)
  if (!projectDir && p.logPath) projectDir = path.dirname(p.logPath)
  if (!projectDir && p.reflectDir) projectDir = path.dirname(p.reflectDir)
  const notesPath = p.notesPath || (projectDir ? path.join(projectDir, 'MEMORY.md') : '')
  const reflectDir = p.reflectDir || (projectDir ? path.join(projectDir, 'reflections') : '')
  const handoffDir = ctx.handoffDir || p.handoffDir || (projectDir ? path.join(projectDir, 'handoff') : '')
  const planPath = p.planPath || (handoffDir ? path.join(handoffDir, 'PLAN.md') : '')
  const ws = ctx.workspaceCwd || p.ws || projectDir || ''
  return { userDir, userFile, projectDir, notesPath, reflectDir, handoffDir, planPath, ws }
}

function safeListFiles(dir, predicate) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.isSymbolicLink() && predicate(d.name))
      .map((d) => d.name)
      .sort()
  } catch (_) {
    return []
  }
}

function isInsideSpanLine(spans, lineNumber) {
  for (const s of spans) {
    if (lineNumber >= s.lineStart && lineNumber <= s.lineEnd) return true
  }
  return false
}

/**
 * 把单个 Markdown 文件解析为 SourceItem 列表（无锚点段落 + 锚点 mem_ 记录）。
 * 返回 { items, skippedCount, diagnostics }。
 */
function markdownFileToItems(opts) {
  const {
    filePath, rootDir, sourceRef, sourceId, kind, layerGroup, workspaceRef,
    statusDefault = 'current',
  } = opts || {}
  const diagnostics = []
  let stat = null
  try {
    stat = fs.statSync(filePath)
    if (!stat.isFile()) return { items: [], skippedCount: 0, diagnostics: [] }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { items: [], skippedCount: 0, diagnostics: [] }
    return { items: [], skippedCount: 1, diagnostics: ['stat-failed:' + path.basename(filePath)] }
  }
  if (stat.size > MAX_FILE_BYTES) {
    return { items: [], skippedCount: 1, diagnostics: ['file-too-large:' + path.basename(filePath)] }
  }
  let buf = null
  try {
    buf = fs.readFileSync(filePath)
  } catch (_) {
    return { items: [], skippedCount: 1, diagnostics: ['read-failed:' + path.basename(filePath)] }
  }
  if (buf.length > MAX_FILE_BYTES) {
    return { items: [], skippedCount: 1, diagnostics: ['file-too-large:' + path.basename(filePath)] }
  }
  const text = buf.toString('utf8')
  const relRef = normalizeRelativeSourceRef(sourceRef, rootDir)
  const updatedAt = stat.mtimeMs || 0
  const items = []
  const seenIds = new Set()
  const rawLines = text.split(/\r?\n/)
  let skippedCount = 0

  const pushItem = (item) => {
    if (!item || !item.embedText || seenIds.has(item.itemId)) { skippedCount += 1; return }
    seenIds.add(item.itemId)
    items.push(item)
  }

  const buildSourceItem = ({ itemId, bodyText, lexExtra, lineStart, lineEnd, status, statusInfo }) => {
    const embedText = cleanEmbed(bodyText)
    if (!embedText) return null
    const st = status || statusDefault || 'current'
    const label = statusLabelFor(st, statusInfo)
    const displayBody = cleanBody(bodyText)
    const titleBase = makeTitle(displayBody, path.basename(relRef))
    const lexParts = []
    if (Array.isArray(lexExtra) && lexExtra.length) lexParts.push(lexExtra.join(' > '))
    else if (typeof lexExtra === 'string' && lexExtra) lexParts.push(lexExtra)
    lexParts.push(relRef)
    lexParts.push(displayBody || embedText)
    const detailCore = displayBody || embedText
    const detailText = cutSafe((label ? '[' + label + ']\n' : '') + detailCore, 4000)
    return {
      itemId,
      sourceId,
      kind,
      layerGroup,
      parentId: null,
      workspaceRef,
      status: st,
      statusLabel: label,
      sourceRef: relRef,
      lineStart: Number(lineStart) || 0,
      lineEnd: Number(lineEnd) || 0,
      embedText,
      lexicalText: lexParts.filter(Boolean).join('\n'),
      displayTitle: titleBase,
      displayText: cutSafe(displayBody || embedText, 400),
      detailText,
      contentHash: sha256Hex(embedText),
      updatedAt,
    }
  }

  // 1) 无锚点段落
  let segResult = { items: [], diagnostics: [], anchoredByteSpans: [] }
  try {
    segResult = segmentMarkdownItems(text, { sourceId, sourceRef: relRef, rootDir }) || { items: [], diagnostics: [], anchoredByteSpans: [] }
  } catch (_) {
    diagnostics.push('segment-failed:' + path.basename(filePath))
  }
  if (Array.isArray(segResult.diagnostics)) {
    for (const d of segResult.diagnostics) {
      if (d && d.code === 'segment-id-collision') diagnostics.push('segment-id-collision:' + path.basename(filePath))
    }
  }

  const segItems = Array.isArray(segResult.items) ? segResult.items : []
  for (const seg of segItems) {
    const segText = String(seg.text || '')
    if (!segText.trim()) continue
    const nearStart = Math.max(0, (seg.lineStart || 1) - 4)
    const nearEnd = Math.min(rawLines.length, seg.lineEnd || seg.lineStart || 1)
    const nearRaw = rawLines.slice(nearStart, nearEnd).join('\n')
    const info = statusOfBodyPre(nearRaw)
    const segStatus = seg.status || 'current'
    const mergedStatus = segStatus !== 'current' ? segStatus : (info.status !== 'current' ? info.status : statusDefault)
    const statusInfo = info.status === mergedStatus ? info : undefined

    if (sourceId === 'S-LOG') {
      // 按真实文件行把日志条目逐条切出（排除锚点行/状态行），保证每条 - HH:MM 独立成项且行号精确
      const fileSlice = rawLines.slice(Math.max(0, (seg.lineStart || 1) - 1), seg.lineEnd || rawLines.length)
      const groups = []
      const spans = segResult.anchoredByteSpans || []
      for (let k = 0; k < fileSlice.length; k++) {
        const lineNo = (seg.lineStart || 1) + k
        if (isInsideSpanLine(spans, lineNo)) continue
        const ln = fileSlice[k]
        const t = ln.trim()
        if (!t || /^<!--/.test(t) || /^dsh-status:/i.test(t) || /^#{1,6}\s/.test(t)) continue
        const isNew = LOG_LINE_START_RE.test(ln) || /\[kind:[^\]]+\]/.test(ln) || groups.length === 0
        if (isNew) groups.push({ lines: [ln], startLine: lineNo, endLine: lineNo })
        else {
          groups[groups.length - 1].lines.push(ln)
          groups[groups.length - 1].endLine = lineNo
        }
      }
      const headingPath = Array.isArray(seg.headingPath) ? seg.headingPath : []
      for (const g of groups) {
        const gText = g.lines.join('\n').trim()
        if (!cleanEmbed(gText)) continue
        const contentHash = sha256Hex(gText.normalize('NFC'))
        let finalId = computeSegmentId({ sourceId, sourceRef: relRef, rootDir, headingPath, contentHash, duplicateOccurrence: 0 }, 16)
        if (seenIds.has(finalId)) {
          for (let occ = 1; occ < 1000; occ++) {
            finalId = computeSegmentId({ sourceId, sourceRef: relRef, rootDir, headingPath, contentHash, duplicateOccurrence: occ }, 16)
            if (!seenIds.has(finalId)) break
          }
        }
        const it = buildSourceItem({
          itemId: finalId, bodyText: gText, lexExtra: headingPath,
          lineStart: g.startLine, lineEnd: g.endLine, status: mergedStatus, statusInfo,
        })
        if (it) pushItem(it)
      }
    } else {
      const it = buildSourceItem({
        itemId: seg.itemId, bodyText: segText, lexExtra: Array.isArray(seg.headingPath) ? seg.headingPath : [],
        lineStart: seg.lineStart, lineEnd: seg.lineEnd, status: mergedStatus, statusInfo,
      })
      if (it) pushItem(it)
    }
  }

  // 2) 锚点 mem_ 记录（byteStart/byteEnd 为正文半开字节区间，不含 marker 行）
  let parsed = { records: [] }
  try {
    parsed = parseAnchors(buf)
  } catch (_) {
    diagnostics.push('anchor-parse-failed:' + path.basename(filePath))
  }
  for (const rec of (parsed.records || [])) {
    if (!rec || rec.kind !== 'anchored' || !rec.memoryId) continue
    const rawBody = buf.subarray(rec.byteStart, rec.byteEnd).toString('utf8')
    const info = statusOfBodyPre(rawBody)
    const st = info.status !== 'current' ? info.status : statusDefault
    const heading = rec.heading ? String(rec.heading) : ''
    const it = buildSourceItem({
      itemId: rec.memoryId, bodyText: rawBody, lexExtra: heading || relRef,
      lineStart: rec.lineStart, lineEnd: rec.lineEnd, status: st, statusInfo: info,
    })
    if (it) pushItem(it)
  }

  items.sort((a, b) => (a.lineStart - b.lineStart) || a.itemId.localeCompare(b.itemId))
  return { items, skippedCount, diagnostics }
}

/**
 * 解析单个 R4 维护文档文件（不调用 current({}) 选择器，避免 >=2 篇报 document-selection-required）。
 * 仅对正文第 9 行起的内容做分段，排除 5 行 front-matter（revision sha256 等元数据不进 embedText）。
 */
function r4DocumentFileToItems(opts) {
  const { filePath, handoffDir, sourceId, layerGroup, workspaceRef } = opts
  let stat = null
  try {
    stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink()) return { items: [], skippedCount: 0, diagnostics: [] }
  } catch (_) {
    return { items: [], skippedCount: 0, diagnostics: [] }
  }
  if (stat.size > MAX_FILE_BYTES) {
    return { items: [], skippedCount: 1, diagnostics: ['file-too-large:' + path.basename(filePath)] }
  }
  let rawText = ''
  try { rawText = fs.readFileSync(filePath, 'utf8') } catch (_) {
    return { items: [], skippedCount: 1, diagnostics: ['read-failed:' + path.basename(filePath)] }
  }
  const norm = normalizeText(rawText)
  const lines = norm.split('\n')
  const docIdFromName = path.basename(filePath, '.md')
  const isR4 = lines.length >= 2 && lines[1] === DOCUMENT_MARKER && DOCUMENT_ID_RE.test(docIdFromName)
  if (!isR4) {
    return { items: [], skippedCount: 1, diagnostics: ['r4-format-invalid:' + path.basename(filePath)] }
  }
  const diagnostics = []
  const docId = (lines[2] && lines[2].startsWith('documentId:')) ? lines[2].slice('documentId:'.length).trim() : docIdFromName
  const title = lines[0].startsWith('# ') ? lines[0].slice(2).trim() : docId
  let contentStartLine = 8 // 0-based index 8 = 文件第 9 行（正文起点）
  if (lines[7] !== '' || !(lines[6] || '').startsWith('revision:')) contentStartLine = 2
  if ((lines[6] || '').startsWith('revision:')) {
    const rev = lines[6].slice('revision:'.length).trim()
    if (rev && computeRevision(norm) !== rev) diagnostics.push('r4-revision-mismatch:' + docId)
  }
  const bodyText = lines.slice(contentStartLine).join('\n')
  const lineOffset = contentStartLine
  const sourceRef = toPosixRel(handoffDir, filePath)
  const updatedAt = stat.mtimeMs || 0

  const segRes = segmentMarkdownItems(bodyText, { sourceId, sourceRef, rootDir: handoffDir })
  const items = []
  const seen = new Set()
  const mkDocItem = ({ itemId, rawBody, lineStart, lineEnd }) => {
    const embedText = cleanEmbed(rawBody)
    if (!embedText) return null
    return {
      itemId,
      sourceId: 'S-R4-DOC',
      kind: 'r4-doc',
      layerGroup,
      parentId: null,
      workspaceRef,
      status: 'current',
      statusLabel: null,
      sourceRef,
      lineStart: lineStart + lineOffset,
      lineEnd: lineEnd + lineOffset,
      documentId: docId,
      embedText,
      lexicalText: [title, docId, sourceRef, cleanBody(rawBody)].filter(Boolean).join('\n'),
      displayTitle: cutSafe(title + ' · ' + makeTitle(rawBody, docId), 140),
      displayText: cutSafe(cleanBody(rawBody), 400),
      detailText: cutSafe(title + '\n\n' + cleanBody(rawBody), 4000),
      contentHash: sha256Hex(embedText),
      updatedAt,
    }
  }

  for (const seg of (segRes.items || [])) {
    if (!seg || seen.has(seg.itemId)) continue
    const it = mkDocItem({ itemId: seg.itemId, rawBody: seg.text, lineStart: seg.lineStart || 1, lineEnd: seg.lineEnd || 1 })
    if (it) {
      seen.add(seg.itemId)
      items.push(it)
    }
  }
  if (bodyText.includes('<!-- memory:')) {
    const bodyBuf = Buffer.from(bodyText, 'utf8')
    const parsed = parseAnchors(bodyBuf)
    for (const rec of (parsed.records || [])) {
      if (!rec || rec.kind !== 'anchored' || !rec.memoryId || seen.has(rec.memoryId)) continue
      const rawBody = bodyBuf.subarray(rec.byteStart, rec.byteEnd).toString('utf8')
      const it = mkDocItem({ itemId: rec.memoryId, rawBody, lineStart: rec.lineStart || 1, lineEnd: rec.lineEnd || 1 })
      if (it) {
        seen.add(rec.memoryId)
        items.push(it)
      }
    }
  }
  if (!items.length && title) {
    const fallbackItem = {
      itemId: 'seg_' + sha256Hex('S-R4-DOC' + '\u0000' + sourceRef + '\u0000title').slice(0, 16),
      sourceId: 'S-R4-DOC',
      kind: 'r4-doc',
      layerGroup,
      parentId: null,
      workspaceRef,
      status: 'current',
      statusLabel: null,
      sourceRef,
      lineStart: 1,
      lineEnd: 1,
      documentId: docId,
      embedText: cleanEmbed(title),
      lexicalText: title + '\n' + docId + '\n' + sourceRef,
      displayTitle: cutSafe(title, 140),
      displayText: cutSafe(title, 400),
      detailText: cutSafe(title, 4000),
      contentHash: sha256Hex(cleanEmbed(title)),
      updatedAt,
    }
    items.push(fallbackItem)
  }
  return { items, skippedCount: 0, diagnostics }
}

function listR4DocumentFiles(handoffDir) {
  const docsDir = path.join(handoffDir, 'documents')
  const names = safeListFiles(docsDir, (n) => n.toLowerCase().endsWith('.md'))
  return names
    .filter((n) => DOCUMENT_ID_RE.test(n.slice(0, -3)))
    .map((n) => path.join(docsDir, n))
}

function makeMarkdownDescriptor(cfg) {
  const {
    sourceId, kind, layerGroup, defaultTier = 'memory', scope = 'memory',
    workspacePolicy = 'current-workspace', storageIds = [], selectFiles, scopeAllowed,
  } = cfg
  const collect = (ctx = {}) => {
    if (scopeAllowed && !scopeAllowed(ctx)) return { items: [], complete: true, skippedCount: 0, diagnostics: [] }
    const paths = resolvePathsOf(ctx)
    const files = selectFiles(paths, ctx) || []
    const all = []
    let skippedCount = 0
    const diagnostics = []
    let complete = true
    for (const entry of files) {
      const r = entry.r4
        ? r4DocumentFileToItems({
            filePath: entry.filePath, handoffDir: entry.rootDir, sourceId, kind, layerGroup, workspaceRef: entry.workspaceRef,
          })
        : markdownFileToItems({
            filePath: entry.filePath, rootDir: entry.rootDir, sourceRef: entry.sourceRef, sourceId, kind, layerGroup,
            workspaceRef: entry.workspaceRef, statusDefault: entry.statusDefault || 'current',
          })
      for (const it of r.items) all.push(it)
      skippedCount += r.skippedCount || 0
      if (r.diagnostics && r.diagnostics.length) diagnostics.push(...r.diagnostics)
      if ((r.skippedCount || 0) > 0) complete = false
      if (entry.r4 && (r.diagnostics || []).some((d) => d.startsWith('r4-format-invalid'))) complete = false
    }
    const seen = new Set()
    const items = []
    for (const it of all) {
      if (seen.has(it.itemId)) continue
      seen.add(it.itemId)
      items.push(it)
    }
    return { items, complete, skippedCount, diagnostics }
  }
  return {
    sourceId,
    sourceVersion: 1,
    storageIds,
    kind,
    layerGroup,
    defaultTier,
    scope,
    workspacePolicy,
    readCatalog: async (ctx = {}) => collect(ctx),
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
      if (typeof itemId !== 'string' || !itemId) return null
      const res = await collect(ctx)
      return res.items.find((it) => it.itemId === itemId) || null
    },
    injection: { mode: 'none' },
    autoRecall: { mode: 'none' },
  }
}

function handoffArchiveFiles(handoffDir, ws) {
  const out = []
  const seenPaths = new Set()
  const push = (filePath, rootDir) => {
    const key = path.resolve(filePath)
    if (seenPaths.has(key)) return
    seenPaths.add(key)
    out.push({
      filePath, rootDir, sourceRef: toPosixRel(rootDir, filePath), workspaceRef: ws,
    })
  }
  const archDir = path.join(handoffDir, 'archive')
  for (const n of safeListFiles(archDir, (name) =>
    name.endsWith('.md') && (name.startsWith('handoff-') || name.startsWith('PLAN-'))
  )) {
    push(path.join(archDir, n), handoffDir)
  }
  for (const n of safeListFiles(handoffDir, (name) => name.startsWith('PLAN-') && name.endsWith('.md'))) {
    push(path.join(handoffDir, n), handoffDir)
  }
  return out
}

/**
 * 构建 10 个 Markdown 源描述符。
 * @returns {Array<object>}
 */
export function buildMarkdownSourceDescriptors() {
  const tier = (paths, filePath, rootDir, sourceRef, extra = {}) => ({
    filePath, rootDir, sourceRef, workspaceRef: paths.ws || paths.projectDir || '', ...extra,
  })
  return [
    makeMarkdownDescriptor({
      sourceId: 'S-USER', kind: 'memory-note', layerGroup: '用户记忆',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global', storageIds: ['S-USER'],
      selectFiles: (p) => (p.userFile ? [tier({ ws: 'user' }, p.userFile, p.userDir || path.dirname(p.userFile), path.basename(p.userFile), { workspaceRef: 'user' })] : []),
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-PROJ-NOTES', kind: 'memory-note', layerGroup: '项目笔记',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-PROJ-NOTES'],
      selectFiles: (p) => (p.notesPath ? [tier(p, p.notesPath, p.projectDir || path.dirname(p.notesPath), 'MEMORY.md')] : []),
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-LOG', kind: 'log-entry', layerGroup: '日志与反思',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-LOG'],
      selectFiles: (p) => {
        if (!p.projectDir) return []
        const names = safeListFiles(p.projectDir, (n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
          .sort().reverse().slice(0, 30)
        return names.map((n) => tier(p, path.join(p.projectDir, n), p.projectDir, n))
      },
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-REFLECT', kind: 'reflection', layerGroup: '日志与反思',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-REFLECT'],
      selectFiles: (p) => {
        if (!p.reflectDir) return []
        const names = safeListFiles(p.reflectDir, (n) => n.endsWith('.md')).sort().reverse().slice(0, 30)
        return names.map((n) => tier(p, path.join(p.reflectDir, n), p.projectDir || path.dirname(p.reflectDir), 'reflections/' + n))
      },
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-PLAN', kind: 'plan', layerGroup: '交接与白板',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-PLAN'],
      selectFiles: (p) => (p.planPath ? [tier(p, p.planPath, p.handoffDir || path.dirname(p.planPath), 'PLAN.md')] : []),
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-HANDOFF-LEDGER', kind: 'handoff-ledger', layerGroup: '交接与白板',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-HANDOFF-LEDGER'],
      selectFiles: (p) => {
        if (!p.handoffDir) return []
        const names = safeListFiles(p.handoffDir, (n) => n.startsWith('handoff-') && n.endsWith('.md')).sort().reverse().slice(0, 40)
        return names.map((n) => tier(p, path.join(p.handoffDir, n), p.handoffDir, n))
      },
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-R4-DOC', kind: 'r4-doc', layerGroup: '交接与白板',
      defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace', storageIds: ['S-R4-DOC'],
      selectFiles: (p) => {
        if (!p.handoffDir) return []
        return listR4DocumentFiles(p.handoffDir).map((fp) => ({
          filePath: fp, rootDir: p.handoffDir, workspaceRef: p.ws || p.projectDir || '', r4: true,
        }))
      },
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-ARCHIVE', kind: 'segment', layerGroup: '归档',
      defaultTier: 'explicit', scope: 'archive', workspacePolicy: 'current-workspace', storageIds: ['S-ARCHIVE'],
      scopeAllowed: (ctx) => ctx && ctx.scope === 'archive',
      selectFiles: (p) => {
        if (!p.projectDir) return []
        const archDir = path.join(p.projectDir, 'archive')
        const names = safeListFiles(archDir, (n) => n.endsWith('.md')).sort().reverse()
        return names.map((n) => tier(p, path.join(archDir, n), archDir, 'archive/' + n))
      },
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-HANDOFF-ARCHIVE', kind: 'segment', layerGroup: '交接与续接',
      defaultTier: 'explicit', scope: 'handoff', workspacePolicy: 'current-workspace', storageIds: ['S-HANDOFF-ARCHIVE'],
      scopeAllowed: (ctx) => ctx && ctx.scope === 'handoff',
      selectFiles: (p) => (p.handoffDir ? handoffArchiveFiles(p.handoffDir, p.ws || p.projectDir || '') : []),
    }),
    makeMarkdownDescriptor({
      sourceId: 'S-HANDOFF-PREV', kind: 'segment', layerGroup: '交接与续接',
      defaultTier: 'explicit', scope: 'handoff', workspacePolicy: 'current-workspace', storageIds: ['S-HANDOFF-PREV'],
      scopeAllowed: (ctx) => ctx && ctx.scope === 'handoff',
      selectFiles: (p) => {
        if (!p.handoffDir) return []
        const names = safeListFiles(p.handoffDir, (n) =>
          /^prev-session-[\w-]+\.md$/.test(n) || /^carry-.+\.md$/i.test(n) || /-carry\.md$/i.test(n)
        ).sort().reverse().slice(0, 40)
        return names.map((n) => tier(p, path.join(p.handoffDir, n), p.handoffDir, n))
      },
    }),
  ]
}
