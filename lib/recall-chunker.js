/**
 * recall-chunker —— 召回文本清洗、查询规范化与 C2/C3 切块(纯函数, 不读写磁盘)。
 *
 * 策略要点:
 * - C2 策略 recall-e5-v1: 单块 <= 900 UTF-16 字符; C3 策略 recall-bge-v1: 单块 <= 720 UTF-16 字符且估算 token <= 420。
 * - C3 双上限留足 Python 端 480 content token 硬校验安全余量(常用汉字约 1 字 ~1 token, 英文约 4 字符/token)。
 * - 段落/句子边界贪心打包, overlap = 0; 单 item 每模型最多 24 块。
 * - 超出 24 块时确定性保留第 0、1 块 + 倒数第 2、1 块 + 中间 20 个等距窗口。
 * - computeChunkId 摘要材料共 7 段, 用 '\0' 连接; 第 7 段为块内容哈希 chunkTextHash(该块清洗文本的 sha256 hex),
 *   而非全局 chunkOrdinal: 兄弟块增删导致序号平移时, 文本未变的块 chunkId 不变, 向量缓存可直接复用。
 */
import { createHash } from 'node:crypto'

export const CHUNK_MAX_PER_ITEM = 24
export const C2_CHUNK_MAX_CHARS = 900
export const C3_CHUNK_MAX_CHARS = 720
export const C2_CHUNK_POLICY_VERSION = 'recall-e5-v1'
export const C3_CHUNK_POLICY_VERSION = 'recall-bge-v1'

const QUERY_MAX_CHARS = C2_CHUNK_MAX_CHARS
const C3_CHUNK_TOKEN_BUDGET = 360
const C3_DEFAULT_MAX_CHARS = C3_CHUNK_MAX_CHARS
const QUERY_TAIL_FRAGMENT_MAX = 12

const STOPWORDS = new Set([
  '的', '了', '是', '在', '和', '与', '或', '及', '以及', '把', '被', '让', '对', '对于', '关于',
  '请', '请问', '一下', '什么', '怎么', '怎样', '为什么', '为何', '哪些', '哪个', '多少', '如何',
  '这个', '那个', '这些', '那些', '我们', '你们', '他们', '它们', '可以', '能否', '能够', '是否',
  '一个', '一些', '这种', '那种', '还是', '或者', '如果', '因为', '所以', '但是', '然后', '现在',
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'in', 'on', 'at', 'for', 'with',
  'and', 'or', 'how', 'what', 'why', 'when', 'where', 'which', 'who', 'can', 'could', 'please', 'do', 'does',
])

function sha256Hex(input) {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * 清洗嵌入文本: NFC 规范化、剥离 HTML 注释与独立状态控制行、折叠 3+ 连续换行为 2 个换行并 trim。
 * 保留自然段换行, 供后续段落/句子边界切块对齐。
 */
export function cleanEmbedText(text) {
  if (text === null || text === undefined) return ''
  let s = String(text).normalize('NFC').replace(/\r\n?/g, '\n')
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.split('\n').filter((line) => !/^\s*<!--/.test(line) && !/^\s*dsh-status\s*:/i.test(line)).join('\n')
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
  return s.trim()
}

/**
 * 构造共享查询规范文本: 折叠空白, <=900 UTF-16 字符。
 * 超长时保留首句并拼接去停用词后的尾部关键词实体(每段 <=12 字), 总长截断到 900, truncated=true。
 */
export function buildQueryCanonical(query) {
  const cleaned = cleanEmbedText(query).replace(/\s+/g, ' ').trim()
  if (cleaned.length <= QUERY_MAX_CHARS) return { text: cleaned, truncated: false }

  const m = cleaned.match(/[^。！？!?]+[。！？!?]?/)
  const firstSentence = m && m[0] ? m[0].trim() : cleaned.slice(0, 200)
  if (firstSentence.length >= QUERY_MAX_CHARS) {
    return { text: firstSentence.slice(0, QUERY_MAX_CHARS), truncated: true }
  }

  const tailSource = cleaned.slice(firstSentence.length)
  const rawTokens = tailSource.split(/[\s,，、;；。:：?!！？()（）\[\]【】"'“”‘’/\\|—_-]+/)
  const seen = new Set()
  const fragments = []
  for (const raw of rawTokens) {
    const tok = raw.trim().toLowerCase()
    if (tok.length < 2 || STOPWORDS.has(tok)) continue
    for (let off = 0; off < tok.length; off += QUERY_TAIL_FRAGMENT_MAX) {
      const piece = tok.slice(off, off + QUERY_TAIL_FRAGMENT_MAX)
      if (piece.length < 2 || STOPWORDS.has(piece) || seen.has(piece)) continue
      seen.add(piece)
      fragments.push(piece)
    }
  }

  let result = firstSentence
  for (const piece of fragments) {
    const next = result + ' ' + piece
    if (next.length <= QUERY_MAX_CHARS) result = next
  }
  if (result.length > QUERY_MAX_CHARS) result = result.slice(0, QUERY_MAX_CHARS)
  return { text: result.trim(), truncated: true }
}

function estimateTokens(cleaned) {
  if (!cleaned) return 0
  // Conservative weighting calibrated against real BGE-M3 tokenizer (2205 live chunks):
  // CJK ideographs ~1 token (p99 actual/est ratio for CJK=1.0), CJK/fullwidth punctuation ~1 token,
  // ASCII symbols/punctuation ~0.8 (markdown pipes/backticks/slashes tokenize aggressively), letters/digits ~0.4.
  let cjk = 0, asciiWord = 0, asciiSym = 0
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i)
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) cjk++
    else if (code < 128 && ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95)) asciiWord++
    else asciiSym++
  }
  return Math.max(1, Math.ceil(cjk + asciiWord * 0.45 + asciiSym * 0.8))
}

function isHanCharCode(code) {
  return code >= 0x3400 && code <= 0x9fff
}

/** 超长片段按字符 + 估算 token 双预算硬切, 保证每小段 <=maxChars 且 estimateTokens<=maxTokens。 */
function splitByBudget(seg, maxChars, maxTokens) {
  const out = []
  let start = 0
  let han = 0
  let nonHan = 0
  for (let i = 0; i < seg.length; i++) {
    const isHan = isHanCharCode(seg.charCodeAt(i))
    const nextHan = han + (isHan ? 1 : 0)
    const nextNonHan = nonHan + (isHan ? 0 : 1)
    const nextLen = i + 1 - start
    const tokenEst = Math.max(nextLen, estimateTokens(seg.slice(start, i + 1)))
    if (nextLen > maxChars || tokenEst > maxTokens) {
      if (i > start) {
        out.push(seg.slice(start, i))
        start = i
        i--
        han = 0
        nonHan = 0
        continue
      }
      // 单字符本身超预算的极端情形兜底
      out.push(seg.slice(start, i + 1))
      start = i + 1
      han = 0
      nonHan = 0
      continue
    }
    han = nextHan
    nonHan = nextNonHan
  }
  if (start < seg.length) out.push(seg.slice(start))
  return out
}

/** 按 \n\n、\n、中文句末标点切出带边界的片段, 超预算单句按 maxChars 与 maxTokens 硬切。 */
function boundaryPieces(cleaned, maxChars, maxTokens) {
  const parts = cleaned.split(/(\n\n|\n|[。！？；])/g)
  const segs = []
  for (let i = 0; i < parts.length; i += 2) {
    const body = parts[i] || ''
    const sep = parts[i + 1] || ''
    if (!body && !sep) continue
    if (!body && segs.length > 0) segs[segs.length - 1] += sep
    else segs.push(body + sep)
  }
  const pieces = []
  for (const seg of segs) {
    if (seg.length <= maxChars && estimateTokens(seg) <= maxTokens) pieces.push(seg)
    else pieces.push(...splitByBudget(seg, maxChars, maxTokens))
  }
  return pieces
}

function fitsBudget(text, maxChars, maxTokens) {
  return text.length <= maxChars && (maxTokens === Infinity || estimateTokens(text) <= maxTokens)
}

function packChunks(cleaned, maxChars, maxTokens = Infinity) {
  if (!cleaned) return []
  const pieces = boundaryPieces(cleaned, maxChars, maxTokens)
  const packed = []
  let buf = ''
  for (const piece of pieces) {
    if (!buf) {
      buf = piece
    } else if (fitsBudget(buf + piece, maxChars, maxTokens)) {
      buf += piece
    } else {
      packed.push(buf)
      buf = piece
    }
  }
  if (buf) packed.push(buf)
  return packed.map((c) => c.trim()).filter((c) => c.length > 0)
}
function selectWindowIndices(total, cap) {
  if (total <= cap) return null
  const selected = new Set([0, 1, total - 2, total - 1])
  const middle = []
  const midSeen = new Set()
  for (let k = 0; k < 20; k++) {
    const rawIdx = Math.round(2 + k * ((total - 5) / 19))
    const idx = Math.min(total - 1, Math.max(0, rawIdx))
    if (!midSeen.has(idx)) {
      midSeen.add(idx)
      middle.push(idx)
    }
  }
  for (const idx of middle) {
    if (selected.size >= cap) break
    selected.add(idx)
  }
  if (selected.size < cap) {
    for (let i = 0; i < total && selected.size < cap; i++) selected.add(i)
  }
  return Array.from(selected).sort((a, b) => a - b).slice(0, cap)
}

function chunkImpl(text, opts, defaultMaxChars, policyVersion, defaultMaxTokens) {
  const override = opts && Number.isFinite(opts.maxContentChars) && opts.maxContentChars > 0
    ? Math.floor(opts.maxContentChars)
    : defaultMaxChars
  const maxChars = Math.max(1, override)
  const maxTokens = defaultMaxTokens === undefined
    ? Infinity
    : (opts && Number.isFinite(opts.maxTokens) && opts.maxTokens > 0 ? Math.floor(opts.maxTokens) : defaultMaxTokens)
  const cleaned = cleanEmbedText(text)
  const all = packChunks(cleaned, maxChars, maxTokens)
  const total = all.length
  const indices = selectWindowIndices(total, CHUNK_MAX_PER_ITEM)
  const chunks = indices ? indices.map((i) => all[i]) : all
  return {
    chunks,
    chunkPolicyVersion: policyVersion,
    semanticTruncated: total > CHUNK_MAX_PER_ITEM,
    originalTokensEstimate: estimateTokens(cleaned),
    coverageRatio: total <= CHUNK_MAX_PER_ITEM ? 1 : chunks.length / total,
  }
}

export function chunkForC2(text, opts = {}) {
  return chunkImpl(text, opts, C2_CHUNK_MAX_CHARS, C2_CHUNK_POLICY_VERSION, undefined)
}

export function chunkForC3(text, opts = {}) {
  return chunkImpl(text, opts, C3_CHUNK_MAX_CHARS, C3_CHUNK_POLICY_VERSION, C3_CHUNK_TOKEN_BUDGET)
}

/**
 * 计算 chunkId: 'sha256:' + sha256(7 个字段以 '\0' 连接)。
 * 前 6 段为 sourceId/itemId/embedderId/projectionVersion/chunkPolicyVersion/contentHash,
 * 第 7 段优先取 chunkTextHash(块清洗文本的 sha256 hex); 若未传 chunkTextHash 但传了 chunkText 则现算其 sha256 hex,
 * 仅兼容旧调用方只传 chunkOrdinal 时才退化为序号字符串。推荐调用方始终传 chunkTextHash。
 */
export function computeChunkId({
  sourceId,
  itemId,
  embedderId,
  projectionVersion,
  chunkPolicyVersion,
  contentHash,
  chunkTextHash,
  chunkText,
  chunkOrdinal,
} = {}) {
  let seventh
  if (chunkTextHash !== undefined && chunkTextHash !== null) seventh = String(chunkTextHash)
  else if (chunkText !== undefined && chunkText !== null) seventh = sha256Hex(String(chunkText))
  else seventh = String(chunkOrdinal ?? '')
  const fields = [sourceId, itemId, embedderId, projectionVersion, chunkPolicyVersion, contentHash, seventh]
  const material = fields.map((v) => (v === undefined || v === null ? '' : String(v))).join('\0')
  return 'sha256:' + sha256Hex(material)
}
