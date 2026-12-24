/**
 * recall-segments.js — 无锚点 Markdown 段落分段器与 `seg_` 派生 ID 展开校验（P1 契约）。
 *
 * 只读纯函数模块：不读写磁盘、不修改任何 Markdown。
 * - 用 memory-anchor.js 的 parseAnchors 定位 mem_<32hex> 锚点块，锚点块内正文不再生成 seg_ 项（防双重计数）。
 * - 对锚点块外正文维护 headingPath 标题栈，保留自然段/列表块边界，单段超 2000 字符优先在换行处切块。
 * - lineStart/lineEnd 为 1 基行号（\r\n 与 \n 同为 1 行）；byteStart/byteEnd 为原始输入 UTF-8 Buffer 的精确半开字节区间。
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { parseAnchors } from './memory-anchor.js'

const MAX_SEGMENT_CHARS = 2000
const HEADING_RE = /^(#{1,6})(?:[ \t]+(.*))?$/
const HR_RE = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/
const ANCHOR_MARKER_LINE_RE = /^\s*<!--\s*memory:mem_[0-9a-f]{32}\s*-->\s*$/i
const STATUS_COMMENT_RE = /<!--\s*dsh-status:\s*(superseded|retracted|current)\b[^>]*-->/gi
const STATUS_LINE_START_RE = /^\s*dsh-status:\s*(superseded|retracted|current)\b/i
const SEGMENT_ID_RE = /^seg_[0-9a-f]{16}(?:[0-9a-f]{16})?$/

function sha256Hex(input) {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

function statusRank(status) {
  if (status === 'retracted') return 3
  if (status === 'superseded') return 2
  return 1
}

function pickStrongerStatus(a, b) {
  return statusRank(a) >= statusRank(b) ? a : b
}

/**
 * 按原始字节 0x0A 切行，剥离行尾 CR，保留精确原始字节偏移。
 * byteStart = start（含 BOM 的行首行额外记 contentStart = start + 3），contentEnd 不含 \r\n 或 \n。
 */
function splitRawLines(rawBuf) {
  const lines = []
  let start = 0
  const pushLine = (s, eInclusive, nextStart) => {
    let contentEnd = eInclusive
    if (contentEnd > s && rawBuf[contentEnd - 1] === 0x0d) contentEnd -= 1
    let text = rawBuf.toString('utf8', s, contentEnd)
    let contentStart = s
    if (lines.length === 0 && text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1)
      contentStart = s + 3
    }
    lines.push({ index: lines.length, lineNumber: lines.length + 1, start: s, contentStart, contentEnd, end: nextStart, text })
  }
  for (let i = 0; i < rawBuf.length; i++) {
    if (rawBuf[i] === 0x0a) {
      pushLine(start, i, i + 1)
      start = i + 1
    }
  }
  if (start < rawBuf.length) pushLine(start, rawBuf.length, rawBuf.length)
  return lines
}

function headingTitleOf(lineText) {
  const m = HEADING_RE.exec(lineText)
  if (!m) return null
  const level = m[1].length
  const rawTitle = (m[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim()
  return { level, title: rawTitle.normalize('NFC') }
}

/**
 * 识别紧邻状态标记行（独占一行的 <!-- dsh-status: ... --> 或行首 dsh-status: ... 无正文）。
 * 返回 { status } 表示整行是状态控制行；返回 null 表示不是状态控制行。
 */
function standaloneStatusOf(lineText) {
  const t = lineText.trim()
  if (!t) return null
  if (/^<!--[\s\S]*-->$/.test(t)) {
    STATUS_COMMENT_RE.lastIndex = 0
    const m = STATUS_COMMENT_RE.exec(t)
    STATUS_COMMENT_RE.lastIndex = 0
    if (m && t.replace(STATUS_COMMENT_RE, '').trim() === '') return { status: m[1].toLowerCase() }
    return null
  }
  if (STATUS_LINE_START_RE.test(t)) {
    const rest = stripStatusPrefix(t)
    if (rest === '') {
      const sm = STATUS_LINE_START_RE.exec(t)
      return { status: sm[1].toLowerCase() }
    }
  }
  return null
}

function stripStatusPrefix(raw) {
  const s = raw.trim()
  const m = STATUS_LINE_START_RE.exec(s)
  if (!m) return s
  let rest = s.slice(m[0].length)
    .replace(/^(?:[ \t]*(?:by|reason|rev)=(?:"[^"]*"|\S+))*/i, '')
    .replace(/^[ \t]+/, '')
  if (/^[:：][ \t]*/.test(rest)) {
    rest = rest.replace(/^[:：][ \t]*/, '')
  } else {
    const dash = /^([-—:：])[ \t]+([\s\S]*)$/.exec(rest)
    if (dash) rest = dash[2]
  }
  return rest.trim()
}

/** 提取一行正文：剥离 HTML 注释控制标记与行首 dsh-status 控制前缀，返回 { text, status, pureComment }。 */
function cleanContentLine(lineText, inMultiComment) {
  let status = null
  const sm = STATUS_LINE_START_RE.exec(lineText)
  let s = lineText
  if (sm) {
    status = sm[1].toLowerCase()
    s = stripStatusPrefix(lineText)
  }
  STATUS_COMMENT_RE.lastIndex = 0
  s = s.replace(STATUS_COMMENT_RE, ' ')
  // 用带捕获的替换提取所有状态注释的等级
  const commentMatches = lineText.match(/<!--[\s\S]*?-->/g) || []
  for (const c of commentMatches) {
    const cm = /<!--\s*dsh-status:\s*(superseded|retracted|current)\b/i.exec(c)
    if (cm) status = status ? pickStrongerStatus(status, cm[1].toLowerCase()) : cm[1].toLowerCase()
  }
  if (inMultiComment) {
    const closeIdx = s.indexOf('-->')
    if (closeIdx === -1) return { text: '', status, pureComment: true, closesComment: false, opensComment: false }
    s = s.slice(closeIdx + 3)
  }
  // 去掉未闭合的多行注释开头之后的部分（本行部分仍保留），并标记下一行进入注释
  let opensComment = false
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  const lastOpen = s.lastIndexOf('<!--')
  if (lastOpen !== -1) {
    s = s.slice(0, lastOpen)
    opensComment = true
  }
  const text = s.replace(/[ \t]{2,}/g, ' ').trim()
  return { text, status, pureComment: text === '', closesComment: inMultiComment, opensComment }
}

/** 内部核心：把 Markdown 原始 Buffer 切分为候选正文块（不含 sourceId/segmentId）。 */
function collectBlocks(text, options = {}) {
  const excludeAnchored = options.excludeAnchored !== false
  const rawBuf = Buffer.isBuffer(text) ? text : Buffer.from(String(text == null ? '' : text), 'utf8')
  const lines = splitRawLines(rawBuf)
  const excluded = new Array(lines.length).fill(false)
  const anchoredByteSpans = []
  const diagnostics = []

  if (excludeAnchored && lines.length > 0) {
    const parsed = parseAnchors(rawBuf)
    for (const rec of parsed.records || []) {
      if (rec.kind !== 'anchored') continue
      // span 的 [lineStart,lineEnd]/[byteStart,byteEnd) 与 parseAnchors 锚点记录 locator 完全一致；
      // 另外从 marker 行号起排除整行，确保 marker 与正文之间的行也不生成 seg_。
      const span = {
        memoryId: rec.memoryId,
        lineStart: rec.lineStart,
        lineEnd: rec.lineEnd,
        byteStart: rec.byteStart,
        byteEnd: rec.byteEnd,
        markerLine: rec.anchorLine,
        markerByteStart: rec.markerByteStart,
      }
      anchoredByteSpans.push(span)
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i]
        if (ln.lineNumber >= rec.anchorLine && ln.lineNumber <= rec.lineEnd) excluded[i] = true
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (ANCHOR_MARKER_LINE_RE.test(lines[i].text)) excluded[i] = true
  }

  const headingStack = []
  const blocks = []
  let current = null
  let pendingStatus = null
  let pendingStatusLineIdx = -1
  let inComment = false

  const flushCurrent = () => {
    if (current && current.pieces.length > 0) {
      blocks.push(current)
    }
    current = null
  }

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]
    if (excluded[i]) {
      flushCurrent()
      pendingStatus = null
      pendingStatusLineIdx = -1
      inComment = false
      continue
    }

    const rawTrim = ln.text.trim()
    if (inComment) {
      if (rawTrim.includes('-->')) {
        const after = rawTrim.slice(rawTrim.lastIndexOf('-->') + 3).trim()
        inComment = false
        if (after === '') continue
        // 注释结束后本行还有正文，去掉注释部分继续处理
        const cleanedAfter = cleanContentLine(after, false)
        appendBodyLine(ln, cleanedAfter, i)
      }
      continue
    }

    if (rawTrim === '') {
      flushCurrent()
      continue
    }

    const heading = headingTitleOf(ln.text)
    if (heading) {
      flushCurrent()
      while (headingStack.length && headingStack[headingStack.length - 1].level >= heading.level) headingStack.pop()
      headingStack.push({ level: heading.level, title: heading.title })
      pendingStatus = null
      pendingStatusLineIdx = -1
      continue
    }

    if (HR_RE.test(ln.text)) {
      flushCurrent()
      pendingStatus = null
      pendingStatusLineIdx = -1
      continue
    }

    const standaloneStatus = standaloneStatusOf(ln.text)
    if (standaloneStatus) {
      if (current) {
        current.status = pickStrongerStatus(current.status, standaloneStatus.status)
      } else {
        pendingStatus = pendingStatus ? pickStrongerStatus(pendingStatus, standaloneStatus.status) : standaloneStatus.status
        pendingStatusLineIdx = i
      }
      continue
    }

    const cleaned = cleanContentLine(ln.text, false)
    if (cleaned.opensComment) inComment = true
    if (cleaned.pureComment) {
      // 纯 HTML 注释行：保持紧邻状态传递（不重置 pendingStatus，不占位）
      if (cleaned.status && !current) {
        pendingStatus = pendingStatus ? pickStrongerStatus(pendingStatus, cleaned.status) : cleaned.status
        pendingStatusLineIdx = i
      } else if (cleaned.status && current) {
        current.status = pickStrongerStatus(current.status, cleaned.status)
      }
      continue
    }
    appendBodyLine(ln, cleaned, i)
  }
  flushCurrent()

  function appendBodyLine(ln, cleaned, i) {
    if (!cleaned.text) return
    if (!current) {
      // 紧邻上一行（允许中间隔纯非状态 HTML 注释行）的状态标记生效
      const hasOnlyCommentsBetween = pendingStatusLineIdx >= 0 && pendingStatusLineIdx < i &&
        lines.slice(pendingStatusLineIdx + 1, i).every(prev => {
          const t = prev.text.trim()
          return t.startsWith('<!--') && t.endsWith('-->') && !excluded[prev.index]
        })
      const inherited = (pendingStatus && (i - pendingStatusLineIdx === 1 || hasOnlyCommentsBetween)) ? pendingStatus : null
      current = {
        headingPath: headingStack.map(h => h.title),
        status: inherited ? pickStrongerStatus(inherited, cleaned.status || 'current') : (cleaned.status || 'current'),
        pieces: [],
        lineStart: ln.lineNumber,
        lineEnd: ln.lineNumber,
        byteStart: ln.contentStart,
        byteEnd: ln.contentEnd,
      }
      pendingStatus = null
      pendingStatusLineIdx = -1
    } else {
      if (cleaned.status) current.status = pickStrongerStatus(current.status, cleaned.status)
    }
    current.pieces.push({ lineIndex: i, startByte: ln.contentStart, endByte: ln.contentEnd, text: cleaned.text })
    current.lineEnd = ln.lineNumber
    current.byteEnd = ln.contentEnd
  }

  // 把块展平为 <= MAX_SEGMENT_CHARS 的段落切片，优先在换行处切块
  const candidates = []
  for (const blk of blocks) {
    const chunks = chunkPieces(blk.pieces)
    for (const ch of chunks) {
      const textValue = ch.text.normalize('NFC').trim()
      if (!textValue) continue
      candidates.push({
        text: textValue,
        contentHash: sha256Hex(textValue),
        headingPath: blk.headingPath.slice(),
        status: blk.status,
        lineStart: ch.lineStart,
        lineEnd: ch.lineEnd,
        byteStart: ch.byteStart,
        byteEnd: ch.byteEnd,
      })
    }
  }

  // 计算同 headingPath + contentHash 的 0 起出现序号
  const occMap = new Map()
  for (const c of candidates) {
    const key = c.headingPath.join(' > ') + c.contentHash
    const occ = occMap.has(key) ? occMap.get(key) : 0
    occMap.set(key, occ + 1)
    c.duplicateOccurrence = occ
  }

  return { candidates, anchoredByteSpans, diagnostics, rawBuf }
}

function chunkPieces(pieces) {
  const chunks = []
  let curPieces = []
  let curLen = 0

  const emitCur = () => {
    if (!curPieces.length) return
    chunks.push(makeChunkFromPieces(curPieces))
    curPieces = []
    curLen = 0
  }

  for (const p of pieces) {
    // 单行本身超上限：先结算当前块，再对该行做定长硬切
    if (p.text.length > MAX_SEGMENT_CHARS) {
      emitCur()
      let offset = 0
      while (offset < p.text.length) {
        const sliceText = p.text.slice(offset, offset + MAX_SEGMENT_CHARS)
        const beforeBuf = Buffer.from(p.text.slice(0, offset), 'utf8')
        const sliceBuf = Buffer.from(sliceText, 'utf8')
        const bStart = p.startByte + beforeBuf.length
        chunks.push({
          text: sliceText,
          lineStart: p.lineIndex + 1,
          lineEnd: p.lineIndex + 1,
          byteStart: bStart,
          byteEnd: bStart + sliceBuf.length,
        })
        offset += MAX_SEGMENT_CHARS
      }
      continue
    }
    const addedLen = curPieces.length ? curLen + 1 + p.text.length : p.text.length
    if (curPieces.length && addedLen > MAX_SEGMENT_CHARS) {
      emitCur()
      curPieces.push(p)
      curLen = p.text.length
    } else {
      curPieces.push(p)
      curLen = addedLen
    }
  }
  emitCur()
  return chunks
}

function makeChunkFromPieces(pieces) {
  return {
    text: pieces.map(p => p.text).join('\n'),
    lineStart: pieces[0].lineIndex + 1,
    lineEnd: pieces[pieces.length - 1].lineIndex + 1,
    byteStart: pieces[0].startByte,
    byteEnd: pieces[pieces.length - 1].endByte,
  }
}

/**
 * 计算 normalizedRelativeSourceRef：统一 / 分隔；绝对路径在 rootDir 内则转相对 rootDir；绝不包含盘符或用户绝对目录。
 */
export function normalizeRelativeSourceRef(sourceRef, rootDir) {
  const s0 = String(sourceRef == null ? '' : sourceRef).replace(/\\/g, '/')
  let s = s0
  const isAbs = /^[A-Za-z]:\//.test(s) || s.startsWith('/')
  if (isAbs) {
    const rootPosix = rootDir ? String(rootDir).replace(/\\/g, '/') : ''
    if (rootPosix) {
      const rel = path.relative(path.resolve(rootDir), path.resolve(String(sourceRef)))
      const relPosix = rel.replace(/\\/g, '/')
      if (relPosix && relPosix !== '..' && !relPosix.startsWith('../') && !path.isAbsolute(relPosix)) {
        return relPosix.replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')
      }
    }
    s = s.replace(/^[A-Za-z]:/, '')
    const userDirMatch = /\/(?:Users|home)\/[^/]+\//i.exec(s)
    if (userDirMatch) s = s.slice(userDirMatch.index + userDirMatch[0].length)
    s = s.replace(/^\/+/, '')
    return path.posix.normalize(s || 'memory.md')
  }
  s = path.posix.normalize(s)
  s = s.replace(/^[A-Za-z]:/, '').replace(/^(?:\.\/)+/, '').replace(/^(?:\.\.\/)+/, '')
  return s || 'memory.md'
}

/** 计算 segmentId（默认 16 hex，fullHexLen=32 时返回 32 hex 扩展形式）。 */
export function computeSegmentId({ sourceId, sourceRef, rootDir, headingPath, contentHash, duplicateOccurrence }, hexLength = 16) {
  const sid = String(sourceId == null ? '' : sourceId)
  const normRef = normalizeRelativeSourceRef(sourceRef, rootDir)
  const hp = (Array.isArray(headingPath) ? headingPath : []).join(' > ')
  const input = [sid, normRef, hp, String(contentHash), String(duplicateOccurrence)].join('\u0000')
  return 'seg_' + sha256Hex(input).slice(0, hexLength)
}

/**
 * segmentMarkdownItems(text, opts) -> { items, anchoredByteSpans, diagnostics }
 * opts: { sourceId, sourceRef, rootDir }
 */
export function segmentMarkdownItems(text, opts = {}) {
  const sourceId = String(opts.sourceId == null ? '' : opts.sourceId)
  const sourceRef = String(opts.sourceRef == null ? '' : opts.sourceRef)
  const rootDir = opts.rootDir
  const { candidates, anchoredByteSpans, diagnostics } = collectBlocks(text, { excludeAnchored: true })

  const idToHashes = new Map()
  const items = []
  for (const c of candidates) {
    let itemId = computeSegmentId({ sourceId, sourceRef, rootDir, headingPath: c.headingPath, contentHash: c.contentHash, duplicateOccurrence: c.duplicateOccurrence }, 16)
    if (idToHashes.has(itemId)) {
      const prevHashes = idToHashes.get(itemId)
      if (!prevHashes.includes(c.contentHash)) {
        const longId = computeSegmentId({ sourceId, sourceRef, rootDir, headingPath: c.headingPath, contentHash: c.contentHash, duplicateOccurrence: c.duplicateOccurrence }, 32)
        diagnostics.push({
          code: 'segment-id-collision',
          type: 'collision',
          originalItemId: itemId,
          itemId: longId,
          contentHash: c.contentHash,
          previousContentHash: prevHashes[0],
          lineStart: c.lineStart,
          lineEnd: c.lineEnd,
          detail: 'segment itemId 16-hex 前缀碰撞但 contentHash 不同，已自动扩为 32 hex',
        })
        idToHashes.set(longId, [c.contentHash])
        itemId = longId
      }
    }
    const key16 = itemId.slice(0, 20)
    if (!idToHashes.has(key16)) idToHashes.set(key16, [c.contentHash])
    if (!idToHashes.has(itemId)) idToHashes.set(itemId, [c.contentHash])

    items.push({
      itemId,
      kind: 'segment',
      text: c.text,
      lexicalText: c.text,
      lineStart: c.lineStart,
      lineEnd: c.lineEnd,
      byteStart: c.byteStart,
      byteEnd: c.byteEnd,
      headingPath: c.headingPath,
      contentHash: c.contentHash,
      sourceRef,
      sourceId,
      status: c.status,
    })
  }

  return { items, anchoredByteSpans, diagnostics }
}

/**
 * extractRawParagraphs(text, opts) — 纯按文本提取候选正文段落（含 contentHash / headingPath / 重复序号）。
 * 默认排除锚点块内行（与 segmentMarkdownItems 同规则）；opts.excludeAnchored === false 可关闭。
 */
export function extractRawParagraphs(text, opts = {}) {
  const excludeAnchored = opts.excludeAnchored !== false
  const { candidates, anchoredByteSpans } = collectBlocks(text, { excludeAnchored })
  return candidates.map(c => ({
    text: c.text,
    lexicalText: c.text,
    contentHash: c.contentHash,
    headingPath: c.headingPath.slice(),
    status: c.status,
    lineStart: c.lineStart,
    lineEnd: c.lineEnd,
    byteStart: c.byteStart,
    byteEnd: c.byteEnd,
    duplicateOccurrence: c.duplicateOccurrence,
  }))
}

/**
 * verifySegmentExpansion({ itemId, text, expectedContentHash, sourceId?, sourceRef?, rootDir? })
 *   -> { ok: true, text } | { ok: false, code: "source-stale", text?: undefined }
 *
 * 校验规则：
 * - 传入 sourceId 且传入 sourceRef 时：对每个候选段落精确重算 itemId（含 duplicateOccurrence，兼容 16/32 hex），
 *   若同时传了 expectedContentHash 也要求其一致。
 * - 未传 sourceId/sourceRef 时：用 expectedContentHash（或 64hex 形式的 itemId 直接作为 contentHash）匹配候选段落，
 *   并要求 itemId 为合法 seg_<16|32 hex> 形式；匹配不到（如正文被改一字导致 contentHash 改变）返回 source-stale。
 */
export function verifySegmentExpansion(params = {}) {
  const { itemId, text, expectedContentHash, sourceId, sourceRef, rootDir } = params || {}
  if (typeof itemId !== 'string' || !itemId) return { ok: false, code: 'source-stale' }
  if (text == null || (typeof text !== 'string' && !Buffer.isBuffer(text))) return { ok: false, code: 'source-stale' }

  const { candidates } = collectBlocks(text, { excludeAnchored: true })
  const hasExpectedHash = typeof expectedContentHash === 'string' && expectedContentHash.length > 0
  const hasExactScope = typeof sourceId === 'string' && sourceId.length > 0 && sourceRef !== undefined && sourceRef !== null

  for (const c of candidates) {
    if (hasExpectedHash && c.contentHash !== expectedContentHash) continue
    if (hasExactScope) {
      const id16 = computeSegmentId({ sourceId, sourceRef, rootDir, headingPath: c.headingPath, contentHash: c.contentHash, duplicateOccurrence: c.duplicateOccurrence }, 16)
      const id32 = computeSegmentId({ sourceId, sourceRef, rootDir, headingPath: c.headingPath, contentHash: c.contentHash, duplicateOccurrence: c.duplicateOccurrence }, 32)
      if (itemId === id16 || itemId === id32) return { ok: true, text: c.text }
      continue
    }
    if (hasExpectedHash && SEGMENT_ID_RE.test(itemId)) {
      return { ok: true, text: c.text }
    }
    if (!hasExpectedHash && /^[0-9a-f]{64}$/.test(itemId) && c.contentHash === itemId) {
      return { ok: true, text: c.text }
    }
  }
  return { ok: false, code: 'source-stale' }
}
