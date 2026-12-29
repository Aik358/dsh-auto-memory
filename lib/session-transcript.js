// Session transcript verbatim search & coordinate window reader.
// Zero third-party dependencies; streams zstd frames one at a time (never whole-file readFile).
import fs from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { zstdDecompressSync } from 'node:zlib'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { stripSensitiveSections } from './injection-policy.js'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const SESSION_FILE_RE = /^session(?:[.-].*)?\.jsonl(\.zstd)?$/i
const SESSION_EXCLUDE_RE = /backup|corrupt/i
const CHUNK_BYTES = 2 * 1024 * 1024
const HEADER_INITIAL_BYTES = 16 * 1024
const HEADER_MAX_BYTES = 4 * 1024 * 1024
const MAX_FRAME_OUTPUT = 32 * 1024 * 1024
const MAX_PENDING_GARBAGE = 8 * 1024 * 1024
const MAX_LINE_BUFFER = 4 * 1024 * 1024
const OVERSIZED_BYTES = 16 * 1024 * 1024
const MAX_MESSAGE_KEEP = 32 * 1024
const QUOTE_PUNCTUATION = { '：': ':', '，': ',', '；': ';', '（': '(', '）': ')', '％': '%', '｛': '{', '｝': '}' }

function defaultSessionsRoot() {
  const envHome = String(process.env.DSH_HOME || '').trim()
  const home = envHome || path.join(os.homedir(), '.dsh')
  return path.join(home, 'sessions')
}

function clampInt(value, def, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function normalizeCwdKey(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return ''
  try {
    const resolved = path.resolve(cwd.trim())
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  } catch (_) {
    return cwd.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  }
}

function stripSessionPrefix(id) {
  return typeof id === 'string' ? id.replace(/^session-/i, '') : ''
}

function sameSessionId(a, b) {
  if (!a || !b) return false
  return a === b || stripSessionPrefix(a) === stripSessionPrefix(b)
}

function shortSessionLabel(id) {
  const bare = stripSessionPrefix(String(id || ''))
  return (bare || String(id || '')).slice(0, 8)
}

function toDateStr(ms) {
  const n = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : null
  if (n === null) return '未知日期'
  const d = new Date(n)
  if (!Number.isFinite(d.getTime())) return '未知日期'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return y + '-' + m + '-' + day
}

function safeText(value) {
  const raw = typeof value === 'string' ? value : String(value == null ? '' : value)
  try {
    const cleaned = stripSensitiveSections(raw)
    return typeof cleaned === 'string' ? cleaned : raw
  } catch (_) {
    return raw
  }
}

function singleLine(value) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ── zstd frame boundary inspection (single frame only) ──────────────────────
// Distinguishes 'incomplete' (valid headers, need more bytes from disk) from
// 'invalid' (bad magic / reserved bits / reserved block type / oversize block).
function inspectZstdFrameAt(buf, start) {
  if (start < 0 || start + 5 > buf.length) return { status: 'incomplete' }
  if (buf.readUInt32LE(start) !== 0xfd2fb528) return { status: 'invalid' }
  const fhd = buf[start + 4]
  if (fhd & 0x08) return { status: 'invalid' }
  const fcsFlag = fhd >> 6
  const single = (fhd >> 5) & 1
  const dictFlag = fhd & 3
  const cksum = (fhd >> 2) & 1
  let off = start + 5 + (single ? 0 : 1)
  off += [0, 1, 2, 4][dictFlag]
  off += fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag]
  if (off > buf.length) return { status: 'incomplete' }
  for (;;) {
    if (off + 3 > buf.length) return { status: 'incomplete' }
    const bh = buf.readUIntLE(off, 3)
    off += 3
    const last = bh & 1
    const btype = (bh >> 1) & 3
    if (btype === 3) return { status: 'invalid' }
    const blockSize = btype === 1 ? 1 : (bh >>> 3)
    const regenSize = bh >>> 3
    // RFC 8878 Block_Maximum_Size <= 128 KiB (both wire size for raw/compressed and regen size for RLE).
    if (regenSize > 128 * 1024 || (btype !== 1 && blockSize > 128 * 1024)) return { status: 'invalid' }
    off += blockSize
    if (off > buf.length) return { status: 'incomplete' }
    if (last) break
  }
  if (cksum) off += 4
  if (off > buf.length) return { status: 'incomplete' }
  return { status: 'ok', start, end: off }
}

function findCompleteFrameMagic(buf, from) {
  let idx = from
  for (let guard = 0; guard < 200000; guard++) {
    const m = buf.indexOf(ZSTD_MAGIC, idx)
    if (m < 0 || m + 5 > buf.length) return -1
    if ((buf[m + 4] & 0x08) === 0) {
      const info = inspectZstdFrameAt(buf, m)
      if (info.status === 'ok') return m
    }
    idx = m + 4
  }
  return -1
}

// ── surface (current / shadowed) tracking — exact host nodes[] fold model ────
// Mirrors host dsh-session-store replacementRange/applySurfacePlan: startSeq/endSeq are
// indices resolved via nodes.indexOf() into the CURRENT surface list (not a raw seq range).
// Using nodes[] (not numeric intervals) avoids false shadowing when prior replacements
// have reordered surface positions or left non-contiguous gaps.
const SURFACE_TYPES = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])

function createSurfaceState() {
  return { nodes: [], shadowed: new Set() }
}

function isShadowed(state, seq) {
  if (!Number.isInteger(seq) || !state || !state.shadowed) return false
  return state.shadowed.has(seq)
}

function applySurfaceEvent(ev, state) {
  if (!ev || typeof ev !== 'object' || !state || !Array.isArray(state.nodes)) return
  if (!Number.isInteger(ev.seq)) return
  const op = ev.surfaceOp
  if (op === 'append') { state.nodes.push(ev.seq); return }
  if (op && typeof op === 'object' && op.op === 'replace') {
    const startSeq = op.startSeq != null ? op.startSeq : op.start
    const endSeq = op.endSeq != null ? op.endSeq : op.end
    if (!Number.isInteger(startSeq) || !Number.isInteger(endSeq)) return
    const startIdx = state.nodes.indexOf(startSeq)
    const endIdx = state.nodes.indexOf(endSeq)
    if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) return
    for (let k = startIdx; k <= endIdx; k++) state.shadowed.add(state.nodes[k])
    state.nodes.splice(startIdx, endIdx - startIdx + 1, ev.seq)
    return
  }
  // Legacy logs (pre-surfaceOp) with message types entered the surface implicitly.
  if (op === undefined && SURFACE_TYPES.has(ev.type)) state.nodes.push(ev.seq)
}

// ── clean text extraction ───────────────────────────────────────────────────
function joinTextBlocks(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

// Returns { kind: 'user'|'assistant', text, legacyUser } | { kind: 'skip-nonhuman' } | null
function extractCleanMessage(ev) {
  if (!ev || typeof ev !== 'object') return null
  const data = ev.data
  if (ev.type === 'user/message') {
    const source = data && data.source
    if (source && source.kind !== undefined && source.kind !== null && source.kind !== '') {
      if (source.kind !== 'user') return { kind: 'skip-nonhuman' }
      const rawText = joinTextBlocks(data.content)
      const text = safeText(rawText)
      if (!text.trim()) return null
      return { kind: 'user', text, legacyUser: false, sourceKind: String(source.kind) }
    }
    // source.kind missing (or source missing): legacy v0 compatibility.
    const rawText = joinTextBlocks(data && data.content)
    if (!rawText.trim()) return null
    const legacyTrim = rawText.trimStart()
    if (legacyTrim.startsWith('<system-reminder>') || legacyTrim.startsWith('<skill') || legacyTrim.startsWith('<memory_system>') || legacyTrim.startsWith('<!--') || legacyTrim.startsWith('【记忆') || legacyTrim.startsWith('[记忆')) return { kind: 'skip-nonhuman' }
    const text = safeText(rawText)
    if (!text.trim()) return null
    return { kind: 'user', text, legacyUser: true, sourceKind: null }
  }
  if (ev.type === 'assistant/message') {
    const msgContent = data && data.message && Array.isArray(data.message.content) ? data.message.content : null
    const rawText = msgContent ? joinTextBlocks(msgContent) : joinTextBlocks(data && data.content)
    const text = safeText(rawText)
    if (!text.trim()) return null
    return { kind: 'assistant', text, legacyUser: false, sourceKind: null }
  }
  return null
}

function roleLabelOf(hit) {
  if (hit.role === 'assistant') return '助手回复'
  return hit.legacyUser ? '历史用户记录' : '用户原话'
}

// ── normalize for quote matching ────────────────────────────────────────────
function stripStatusLinePrefix(s) {
  const t = s.trim()
  const m = /^dsh-status:\s*(?:current|superseded|retracted)(?![\p{L}\p{N}_-])/i.exec(t)
  if (!m) return t
  let rest = t.slice(m[0].length)
    .replace(/^(?:[ \t]*(?:by|reason)=(?:"[^"]*"|\S+))*/i, '')
    .replace(/^[ \t]+/, '')
  if (/^[:：][ \t]*/.test(rest)) {
    rest = rest.replace(/^[:：][ \t]*/, '')
  } else {
    const dash = /^([-—:：])[ \t]+([\s\S]*)$/.exec(rest)
    if (dash && !/^\d{1,2}:\d{2}(?:\s|$)/.test(dash[2])) rest = dash[2]
  }
  return rest.trim()
}

function normalizeQuoteText(value) {
  const cleaned = String(value == null ? '' : value).normalize('NFC')
    .replace(/<!--\s*(?:dsh-)?memory[^>]*-->/gi, ' ')
    .replace(/<!--\s*dsh-status:[^>]*-->/gi, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
  const joined = cleaned.split(/\r?\n/).map(stripStatusLinePrefix).filter(Boolean).join(' ')
  return joined
    .replace(/[：，；（）％｛｝]/g, c => QUOTE_PUNCTUATION[c])
    .replace(/\s+/g, ' ').trim()
}

// ── cursor encode / decode ──────────────────────────────────────────────────
function fingerprintOf(input) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 32)
}

function encodeCursor(payload) {
  const compact = { v: 1, n: Number.isInteger(payload.n) ? payload.n : (Number.isInteger(payload.nextFileIndex) ? payload.nextFileIndex : 0), fp: payload.fp }
  if (payload.o > 0) compact.o = payload.o
  if (payload.s > 0) compact.s = payload.s
  return Buffer.from(JSON.stringify(compact), 'utf8').toString('base64url')
}

function decodeCursor(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return null
  try {
    const obj = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (!obj || typeof obj !== 'object' || obj.v !== 1) return null
    if (!Number.isInteger(obj.n) || obj.n < 0) return null
    if (typeof obj.fp !== 'string') return null
    return { n: obj.n, o: Number.isInteger(obj.o) && obj.o > 0 ? obj.o : 0, s: Number.isInteger(obj.s) && obj.s > 0 ? obj.s : 0, fp: obj.fp }
  } catch (_) { return null }
}

// ── file discovery & lightweight header probe ───────────────────────────────
function versionOfName(name) {
  const m = /^session[.-]v?(\d+)/i.exec(name)
  return m ? Number(m[1]) : 0
}

function pickBestFile(candidates) {
  if (!candidates.length) return null
  const sorted = candidates.slice().sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
    if (b.version !== a.version) return b.version - a.version
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)
  })
  return sorted[0]
}

async function readDirSafe(dir) {
  try { return await readdir(dir, { withFileTypes: true }) } catch (_) { return [] }
}
async function readDirSafeResult(dir) {
  try { return { ok: true, entries: await readdir(dir, { withFileTypes: true }) } } catch (_) { return { ok: false, entries: [] } }
}

async function statSafe(p) {
  try { return await stat(p) } catch (_) { return null }
}

// Walk sessionsRoot/<wsDir>/<sessionDir> one level each (no deeper recursion).
async function mapLimit(items, concurrency, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const workers = new Array(Math.min(concurrency, Math.max(1, items.length))).fill(0).map(async () => {
    for (;;) {
      const i = cursor++
      if (i >= items.length) return
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

async function discoverSessionFiles(sessionsRoot, signal) {
  const wsEntries = await readDirSafe(sessionsRoot)
  const dirs = []
  for (const ws of wsEntries) {
    if (!ws.isDirectory() && !ws.isSymbolicLink()) continue
    dirs.push({ path: path.join(sessionsRoot, ws.name), kind: 'ws', wsName: ws.name })
  }
  const sessionDirs = []
  await mapLimit(dirs, 32, async (d) => {
    const sds = await readDirSafe(d.path)
    for (const sd of sds) {
      if (!sd.isDirectory() && !sd.isSymbolicLink()) continue
      sessionDirs.push({ wsName: d.wsName, sdName: sd.name, path: path.join(d.path, sd.name) })
    }
  })
  const perSessionCandidates = await mapLimit(sessionDirs, 32, async (sd) => {
    if (signal && signal.aborted) return null
    const files = await readDirSafe(sd.path)
    const candidates = []
    for (const f of files) {
      if (!f.isFile() && !f.isSymbolicLink()) continue
      if (!SESSION_FILE_RE.test(f.name) || SESSION_EXCLUDE_RE.test(f.name)) continue
      candidates.push({ name: f.name, filePath: path.join(sd.path, f.name) })
    }
    if (!candidates.length) return null
    const stats = await Promise.all(candidates.map(c => statSafe(c.filePath)))
    const enriched = []
    for (let i = 0; i < candidates.length; i++) {
      const st = stats[i]
      if (!st || !st.isFile()) continue
      enriched.push({
        ...candidates[i],
        size: st.size,
        mtimeMs: st.mtimeMs,
        version: versionOfName(candidates[i].name),
        sessionDirName: sd.sdName,
        wsDirName: sd.wsName,
        isZstd: /\.zstd$/i.test(candidates[i].name),
      })
    }
    return enriched
  })
  const found = []
  for (const list of perSessionCandidates) {
    if (!list) continue
    const best = pickBestFile(list)
    if (best) found.push(best)
  }
  return found
}

function findHeaderInText(text) {
  if (typeof text !== 'string') return null
  const lines = text.split('\n')
  for (let i = 0; i < lines.length && i < 200; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (!line.includes('"session"')) continue
    try {
      const ev = JSON.parse(line)
      if (ev && ev.type === 'session') return ev
    } catch (_) {}
  }
  // Also try whole text in case a single header line has no trailing newline yet.
  try {
    const ev = JSON.parse(text.trim())
    if (ev && ev.type === 'session') return ev
  } catch (_) {}
  return null
}

// Probe header.cwd/id/createdAt: decode ONLY first zstd frame (or first bytes for plain jsonl).
// Fallback to bounded streaming scan if header not in first frame.
async function probeSessionHeader(fileInfo, signal) {
  if (fileInfo.headerProbed) return fileInfo.header
  fileInfo.headerProbed = true
  let fh = null
  try {
    fh = await open(fileInfo.filePath, 'r')
    if (fileInfo.isZstd) {
      let want = HEADER_INITIAL_BYTES
      while (want <= HEADER_MAX_BYTES) {
        const buf = Buffer.allocUnsafe(want)
        const { bytesRead } = await fh.read(buf, 0, want, 0)
        const slice = buf.subarray(0, bytesRead)
        if (bytesRead >= 4 && slice.readUInt32LE(0) === 0xfd2fb528) {
          const info = inspectZstdFrameAt(slice, 0)
          if (info.status === 'ok') {
            try {
              const out = zstdDecompressSync(slice.subarray(0, info.end), { maxOutputLength: MAX_FRAME_OUTPUT })
              const header = findHeaderInText(out.toString('utf8'))
              if (header) { fileInfo.header = header; return header }
            } catch (_) {}
            break // first frame complete but no header -> streaming fallback
          }
          if (info.status === 'invalid') break
          if (bytesRead < want) break // EOF reached and frame still incomplete
        } else {
          break
        }
        want *= 4
      }
    } else {
      const want = HEADER_INITIAL_BYTES
      const buf = Buffer.allocUnsafe(want)
      const { bytesRead } = await fh.read(buf, 0, want, 0)
      const header = findHeaderInText(buf.subarray(0, bytesRead).toString('utf8'))
      if (header) { fileInfo.header = header; return header }
    }
  } catch (_) {
    // fall through to streaming fallback or return null
  } finally {
    if (fh) { try { await fh.close() } catch (_) {} }
  }
  // Streaming fallback: scan until header found or EOF.
  const hdrT0 = performance.now()
  let hdrFrames = 0
  const found = await new Promise(resolve => {
    let settled = false
    const done = (v) => { if (!settled) { settled = true; resolve(v) } }
    streamSessionFile(fileInfo, {
      signal: signal || null,
      shouldStop: () => (performance.now() - hdrT0 >= 800) || hdrFrames >= 64,
      onFrameDone: () => { hdrFrames++ },
      onLine: (line) => {
        const t = line.trim()
        if (!t || !t.includes('"session"')) return true
        try {
          const ev = JSON.parse(t)
          if (ev && ev.type === 'session') { done(ev); return false }
        } catch (_) {}
        return true
      },
    }).then(() => done(null)).catch(() => done(null))
  })
  fileInfo.header = found || null
  return fileInfo.header
}

// ── streaming frame decoder (shared by search, window, header fallback) ──────
// Reads with fs.promises.open + read in CHUNK_BYTES blocks, decodes each complete
// zstd frame independently via zstdDecompressSync(subarray(start,end)), recovers
// alignment after garbage bytes, and splits complete JSONL lines by byte newline.
async function streamSessionFile(fileInfo, opts) {
  const stats = {
    bytesRead: 0,
    framesDecoded: 0,
    failedFrames: 0,
    badJsonLines: 0,
    stoppedEarly: false,
    aborted: false,
    reachedEof: false,
    nextByteOffset: Number.isInteger(opts.startOffset) ? opts.startOffset : 0,
    leftoverB64: '',
  }
  const startOffset = Number.isInteger(opts.startOffset) && opts.startOffset > 0 ? opts.startOffset : 0
  let leftoverLines = Buffer.alloc(0)
  let droppingOversizeFrame = false
  const stopByteOffset = Number.isInteger(opts.stopByteOffset) && opts.stopByteOffset > 0 ? opts.stopByteOffset : Infinity
  const onRawFrameText = typeof opts.onRawFrameText === 'function' ? opts.onRawFrameText : null
  const onFrameDone = typeof opts.onFrameDone === 'function' ? opts.onFrameDone : null
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null
  const signal = opts.signal || null
  let fh = null
  try {
    fh = await open(fileInfo.filePath, 'r')
    let pending = Buffer.alloc(0)
    let pendingOffset = startOffset
    let filePos = startOffset
    let eof = false
    let framesSinceYield = 0
    let plainLeftover = leftoverLines
    let droppingOversizePlain = false
    const useZstd = fileInfo.isZstd !== false

    const handlePlainBytes = (chunk, isLast) => {
      if (droppingOversizePlain) {
        const nl = chunk.indexOf(0x0a)
        if (nl < 0) return
        droppingOversizePlain = false
        return handlePlainBytes(chunk.subarray(nl + 1), isLast)
      }
      const combined = plainLeftover.length ? Buffer.concat([plainLeftover, chunk]) : chunk
      const lastNl = combined.lastIndexOf(0x0a)
      if (lastNl >= 0) {
        const text = combined.subarray(0, lastNl).toString('utf8')
        const arr = text.split('\n')
        for (let i = 0; i < arr.length; i++) {
          let line = arr[i]
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (line.trim()) opts.onLine(line)
        }
        plainLeftover = Buffer.from(combined.subarray(lastNl + 1))
      } else if (combined.length) {
        plainLeftover = Buffer.from(combined)
      }
      if (plainLeftover.length > MAX_LINE_BUFFER) {
        stats.badJsonLines++
        plainLeftover = Buffer.alloc(0)
        droppingOversizePlain = true
      }
      if (isLast && plainLeftover.length) {
        const line = plainLeftover.toString('utf8').trim()
        if (line) {
          try { JSON.parse(line); opts.onLine(line) } catch (_) { stats.badJsonLines++ }
        }
        plainLeftover = Buffer.alloc(0)
      }
    }

    const handleFrameText = (chunk) => {
      if (droppingOversizeFrame) {
        const nl = chunk.indexOf(0x0a)
        if (nl < 0) return
        droppingOversizeFrame = false
        return handleFrameText(chunk.subarray(nl + 1))
      }
      const combined = leftoverLines.length ? Buffer.concat([leftoverLines, chunk]) : chunk
      const lastNl = combined.lastIndexOf(0x0a)
      if (lastNl >= 0) {
        const text = combined.subarray(0, lastNl).toString('utf8')
        const arr = text.split('\n')
        for (let i = 0; i < arr.length; i++) {
          let line = arr[i]
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (line.trim()) opts.onLine(line)
        }
        leftoverLines = Buffer.from(combined.subarray(lastNl + 1))
      } else if (combined.length) {
        leftoverLines = Buffer.from(combined)
      }
      if (leftoverLines.length > MAX_LINE_BUFFER) {
        stats.badJsonLines++
        leftoverLines = Buffer.alloc(0)
        droppingOversizeFrame = true
      }
    }

    while (!eof) {
      if (signal && signal.aborted) { stats.aborted = true; stats.stoppedEarly = true; break }
      if (shouldStop && shouldStop()) { stats.stoppedEarly = true; break }
      // Compact consumed prefix of pending so pending[0] is next unread byte in stream.
      const readBuf = Buffer.allocUnsafe(CHUNK_BYTES)
      const { bytesRead } = await fh.read(readBuf, 0, CHUNK_BYTES, filePos)
      if (bytesRead === 0) {
        eof = true
      } else {
        filePos += bytesRead
        stats.bytesRead += bytesRead
        const slice = readBuf.subarray(0, bytesRead)
        pending = pending.length ? Buffer.concat([pending, slice]) : Buffer.from(slice)
      }

      let pos = 0
      if (!useZstd) {
        if (pending.length) {
          handlePlainBytes(pending, eof)
          pos = pending.length
          stats.nextByteOffset = pendingOffset + pos
          pending = Buffer.alloc(0)
          pendingOffset += pos
        }
      } else {
        let brokeInner = false
        while (pos < pending.length) {
          const remain = pending.length - pos
          if (remain < 4) {
            if (eof) { stats.failedFrames++; pos = pending.length }
            break
          }
          let info = null
          if (pending.readUInt32LE(pos) === 0xfd2fb528) info = inspectZstdFrameAt(pending, pos)
          if (!info || info.status === 'invalid') {
            const nextMagic = findCompleteFrameMagic(pending, pos + 4)
            if (nextMagic < 0) {
              if (eof) {
                if (pending.length > pos) stats.failedFrames++
                pos = pending.length
              } else {
                // Keep unconsumed garbage+straddling tail for next chunk so a real frame
                // straddling CHUNK_BYTES boundary is never skipped by partial-magic guessing.
                const remainGarbage = pending.length - pos
                if (remainGarbage > MAX_PENDING_GARBAGE) {
                  const dropBytes = remainGarbage - 256
                  pending = pending.subarray(pending.length - 256)
                  pendingOffset += dropBytes
                  pos = 0
                  stats.failedFrames++
                }
              }
              break
            }
            if (nextMagic > pos) stats.failedFrames++
            pos = nextMagic
            continue
          }
          if (info.status === 'incomplete') {
            if (eof) { stats.failedFrames++; pos = pending.length }
            break
          }
          const frameStartAbs = pendingOffset + pos
          const frameBytes = pending.subarray(pos, info.end)
          pos = info.end
          const absFrameEnd = pendingOffset + pos
          if (absFrameEnd > stopByteOffset) break
          let out = null
          try {
            out = zstdDecompressSync(frameBytes, { maxOutputLength: MAX_FRAME_OUTPUT })
            stats.framesDecoded++
          } catch (_) {
            stats.failedFrames++
          }
          if (out && out.length) {
            if (!onRawFrameText) {
              const nextTrimStart = out.subarray(0, 64).toString('utf8').trimStart()
              if (nextTrimStart.startsWith('{')) {
                // A new complete zstd frame starting with '{' is a fresh JSONL write batch:
                // any unfinished or oversized leftover from a previous frame is terminated here,
                // and the new frame's first line must NOT be swallowed as leftover garbage.
                if (leftoverLines.length) {
                  const prevTrim = leftoverLines.toString('utf8').trim()
                  if (prevTrim) { try { JSON.parse(prevTrim) } catch (_) { stats.badJsonLines++ } }
                } else if (droppingOversizeFrame) {
                  // Oversized line counted once when cap exceeded; nothing more to add.
                }
                leftoverLines = Buffer.alloc(0)
                droppingOversizeFrame = false
              }
            }
            if (onRawFrameText) onRawFrameText(out.toString('utf8'), absFrameEnd)
            else handleFrameText(out)
          }
          if (onFrameDone) onFrameDone(frameStartAbs, absFrameEnd)
          framesSinceYield++
          // Check stop conditions at EVERY frame boundary so limit caps never overshoot limit!
          if (signal && signal.aborted) { stats.aborted = true; stats.stoppedEarly = true; brokeInner = true; break }
          if (shouldStop && shouldStop()) { stats.stoppedEarly = true; brokeInner = true; break }
        }
        // Consume processed bytes before any yield/checkpoint so offset stays frame-aligned.
        if (pos > 0) {
          pending = pending.subarray(pos)
          pendingOffset += pos
          pos = 0
        }
        stats.nextByteOffset = pendingOffset
        if (brokeInner) break
      }

      stats.nextByteOffset = pendingOffset
      // Yield event loop every chunk.
      await new Promise(resolve => setImmediate(resolve))
      if (signal && signal.aborted) { stats.aborted = true; stats.stoppedEarly = true; break }
    }

    if (!stats.stoppedEarly && eof) {
      stats.reachedEof = true
      stats.nextByteOffset = filePos
      if (useZstd && leftoverLines.length) {
        const tail = leftoverLines.toString('utf8').trim()
        if (tail) {
          try { JSON.parse(tail); opts.onLine(tail) } catch (_) { stats.badJsonLines++ }
        }
        leftoverLines = Buffer.alloc(0)
      }
    }
    stats.leftoverB64 = leftoverLines.length ? leftoverLines.toString('base64') : ''
    return stats
  } catch (err) {
    stats.error = err && err.code ? String(err.code) : 'read-error'
    return stats
  } finally {
    if (fh) { try { await fh.close() } catch (_) {} }
  }
}

// ── matching helpers ────────────────────────────────────────────────────────
function buildKeywordTerms(query) {
  const q = String(query == null ? '' : query)
  let terms = q.toLowerCase().split(/[\s,，、;；。:：]+/).filter(t => t.length >= 2).slice(0, 12)
  if (!terms.length && q.trim().length >= 2) terms = [q.trim().toLowerCase()]
  return [...new Set(terms)]
}

function countOccurrences(lowerText, term, cap = 64) {
  let count = 0
  let idx = lowerText.indexOf(term)
  while (idx !== -1 && count < cap) {
    count++
    idx = lowerText.indexOf(term, idx + term.length)
  }
  return { count, first: lowerText.indexOf(term) }
}

function makeSnippet(text, pos, termLen) {
  const safe = singleLine(text)
  if (!safe) return ''
  if (safe.length <= 260) return safe
  const approx = Math.max(0, Math.min(safe.length, pos))
  const start = Math.max(0, approx - 120)
  const end = Math.min(safe.length, approx + Math.max(1, termLen) + 120)
  return (start > 0 ? '…' : '') + safe.slice(start, end) + (end < safe.length ? '…' : '')
}

// ── public API 1: searchSessionTranscript ───────────────────────────────────
export async function searchSessionTranscript(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const t0 = Date.now()
  const sessionsRoot = typeof o.sessionsRoot === 'string' && o.sessionsRoot ? o.sessionsRoot : defaultSessionsRoot()
  const currentCwd = typeof o.currentCwd === 'string' ? o.currentCwd : ''
  const workspaceScope = o.workspaceScope === 'all' ? 'all' : 'current'
  const excludeSessionId = typeof o.excludeSessionId === 'string' && o.excludeSessionId ? o.excludeSessionId : ''
  const limit = clampInt(o.limit, 8, 1, 50)
  const budgetMs = clampInt(o.budgetMs, 3500, 300, 60000)
  const isQuote = o.match === 'quote'
  const matchMode = isQuote ? 'quote' : 'keyword'
  const roles = Array.isArray(o.roles) && o.roles.length ? o.roles.filter(r => r === 'user' || r === 'assistant') : ['user', 'assistant']
  const roleSet = new Set(roles.length ? roles : ['user', 'assistant'])
  const queryRaw = typeof o.query === 'string' ? o.query : ''
  const signal = o.signal || null

  const baseCoverage = {
    workspaceScope,
    currentCwd,
    filesTotal: 0,
    filesScanned: 0,
    bytesRead: 0,
    framesDecoded: 0,
    failedFrames: 0,
    badJsonLines: 0,
    nonHumanUserSkipped: 0,
    oversizedFilesScanned: 0,
    elapsedMs: 0,
    budgetMs,
    partial: false,
    cursor: null,
    aborted: false,
  }

  // Validate query early (before touching disk).
  let quoteNorm = ''
  let terms = []
  if (isQuote) {
    quoteNorm = normalizeQuoteText(queryRaw)
    if (!quoteNorm) {
      return {
        ok: true, query: queryRaw, match: matchMode, roles: [...roleSet], workspaceScope, currentCwd,
        results: [], hits: [], totalHits: 0, note: '请将一段连续的原话填入 query。', coverage: { ...baseCoverage, elapsedMs: Date.now() - t0 },
      }
    }
  } else {
    terms = buildKeywordTerms(queryRaw)
    if (!terms.length) {
      return {
        ok: true, query: queryRaw, match: matchMode, roles: [...roleSet], workspaceScope, currentCwd,
        results: [], hits: [], totalHits: 0, note: '查询过短，请输入至少 2 字的关键词或原话',
        coverage: { ...baseCoverage, elapsedMs: Date.now() - t0 },
      }
    }
  }

  // Fail-closed workspace boundary: never fall back to scanning all workspaces when currentCwd is unknown.
  if (workspaceScope === 'current' && !normalizeCwdKey(currentCwd)) {
    return {
      ok: false, code: 'workspace-unavailable', query: queryRaw, match: matchMode, roles: [...roleSet], workspaceScope, currentCwd,
      message: '未确定当前工作区路径，已拒绝执行当前工作区原话检索（未读取任何会话文件）。如需跨工作区检索请显式传 workspaceScope="all"。',
      results: [], hits: [], totalHits: 0, coverage: { ...baseCoverage, elapsedMs: Date.now() - t0 },
    }
  }

  // Pre-aborted signal: fast return with aborted=true, partial=true (<200ms).
  if (signal && signal.aborted) {
    const all = await discoverSessionFiles(sessionsRoot, signal)
    const cov = {
      ...baseCoverage,
      filesTotal: all.length,
      partial: true,
      aborted: true,
      elapsedMs: Date.now() - t0,
      cursor: encodeCursor({ v: 1, nextFileIndex: 0, fileOffset: 0, fp: fingerprintOf(['preabort', path.resolve(sessionsRoot), queryRaw, workspaceScope]).slice(0, 16) }),
    }
    return { ok: true, query: queryRaw, match: matchMode, roles: [...roleSet], workspaceScope, currentCwd, results: [], hits: [], totalHits: 0, coverage: cov }
  }

  const rootStat = await statSafe(sessionsRoot)
  if (!rootStat) {
    return { ok: false, code: 'sessions-directory-not-found', message: '会话日志目录不存在（' + String(sessionsRoot).slice(0, 120) + '），未执行原话检索。请确认宿主会话存储路径。' }
  }
  if (!rootStat.isDirectory()) {
    return { ok: false, code: 'sessions-directory-unreadable', message: '会话日志路径不是目录，未执行原话检索。' }
  }
  const rootEntriesProbe = await readDirSafeResult(sessionsRoot)
  if (!rootEntriesProbe.ok) {
    return { ok: false, code: 'sessions-directory-unreadable', message: '会话日志目录不可读取，未执行原话检索。' }
  }

  const allCandidates = await discoverSessionFiles(sessionsRoot, signal)
  const cwdKey = normalizeCwdKey(currentCwd)
  // Concurrent bounded batch header probing so small budgetMs is spent on transcript scanning.
  const probedCandidates = []
  for (let i = 0; i < allCandidates.length; i += 32) {
    if (signal && signal.aborted) break
    const slice = allCandidates.slice(i, i + 32)
    const headers = await Promise.all(slice.map(f => probeSessionHeader(f, signal)))
    for (let k = 0; k < slice.length; k++) {
      probedCandidates.push({ f: slice[k], header: headers[k] })
    }
  }
  const targetFiles = []
  for (const { f, header } of probedCandidates) {
    if (excludeSessionId && (sameSessionId(f.sessionDirName, excludeSessionId) || (header && sameSessionId(header.id, excludeSessionId)))) continue
    // Filter subagent sessions from the bounded header probe; missing metadata stays eligible.
    if (header && (header.origin === 'subagent' || Number(header.delegationDepth) > 0)) continue
    const headerId = header && typeof header.id === 'string' ? header.id : ''
    const sid = headerId || f.sessionDirName
    const headerCwd = header && typeof header.cwd === 'string' ? header.cwd : ''
    if (workspaceScope === 'current' && cwdKey) {
      if (normalizeCwdKey(headerCwd) !== cwdKey) continue
    }
    f.sessionId = sid
    f.cwd = headerCwd || currentCwd || ''
    f.createdAt = header && typeof header.createdAt === 'number' ? header.createdAt : null
    targetFiles.push(f)
  }
  targetFiles.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))

  const filesTotal = targetFiles.length
  const fp = fingerprintOf({
    sessionsRoot: path.resolve(sessionsRoot),
    query: quoteNorm || terms.join('|'),
    match: matchMode,
    roles: [...roleSet].sort(),
    workspaceScope,
    currentCwd: cwdKey,
    excludeSessionId: excludeSessionId ? stripSessionPrefix(excludeSessionId) : '',
    files: targetFiles.map(f => [f.sessionId, f.size, Math.round(f.mtimeMs)]),
  }).slice(0, 16)

  let startFileIndex = 0
  let startFileOffset = 0
  let startSkipCount = 0
  const decodedCursor = decodeCursor(o.cursor)
  let cursorFallbackNote = ''
  if (typeof o.cursor === 'string' && o.cursor) {
    if (!decodedCursor) {
      cursorFallbackNote = '传入的 cursor 无法解析，已忽略并从头重新扫描当前范围。'
    } else if (decodedCursor.fp !== fp) {
      cursorFallbackNote = '传入的 cursor 与本次查询或会话文件集不匹配（可能已换查询词或有新会话写入），已忽略并从头重新扫描。'
    } else if (decodedCursor.n > filesTotal || (decodedCursor.n === filesTotal && filesTotal > 0) || decodedCursor.o > (targetFiles[decodedCursor.n] ? targetFiles[decodedCursor.n].size : Infinity)) {
      cursorFallbackNote = '传入的 cursor 位置超出当前会话文件范围，已忽略并从头重新扫描。'
    } else {
      startFileIndex = decodedCursor.n
      startFileOffset = decodedCursor.o || 0
      startSkipCount = startFileOffset > 0 ? (decodedCursor.s || 0) : 0
    }
  }

  const cov = { ...baseCoverage, filesTotal }
  const committedHits = []
  let nextFileIndex = startFileIndex
  let nextFileOffset = startFileOffset
  let nextSkipCount = startSkipCount
  let partial = false
  let aborted = false

  // Surface pre-scan: decode frames in [fromByte, toByte) and apply only "surfaceOp" lines to ranges.
  const scanSurfaceInto = async (f, ranges, fromByte, toByte, signalRef) => {
    if (fromByte >= toByte || f.isZstd === false) return
    let lineBuf = Buffer.alloc(0)
    const consumeText = (str) => {
      if (!str) return
      lineBuf = lineBuf.length ? Buffer.concat([lineBuf, Buffer.from(str, 'utf8')]) : Buffer.from(str, 'utf8')
      if (lineBuf.length > MAX_LINE_BUFFER) { lineBuf = Buffer.alloc(0); return }
      const lastNl = lineBuf.lastIndexOf(0x0a)
      if (lastNl < 0) return
      const full = lineBuf.subarray(0, lastNl).toString('utf8')
      lineBuf = Buffer.from(lineBuf.subarray(lastNl + 1))
      if (!full.includes('"surfaceOp"') && !full.includes('/message"')) return
      const lines = full.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i]
        if (!ln.includes('"surfaceOp"') && !ln.includes('/message"')) continue
        try { applySurfaceEvent(JSON.parse(ln), ranges) } catch (_) {}
      }
    }
    await streamSessionFile(f, {
      startOffset: fromByte,
      stopByteOffset: toByte,
      signal: signalRef,
      shouldStop: () => (signalRef && signalRef.aborted),
      onRawFrameText: (text) => consumeText(text),
      onLine: () => {},
    })
  }

  const sortCmp = (a, b) => {
    if (!isQuote && a.allMatched !== b.allMatched) return a.allMatched ? -1 : 1
    if (b.score !== a.score) return b.score - a.score
    const sa = typeof a.seq === 'number' ? a.seq : -1
    const sb = typeof b.seq === 'number' ? b.seq : -1
    if (sb !== sa) return sb - sa
    return (b.timeMs || 0) - (a.timeMs || 0)
  }

  const scanT0 = performance.now()
  const budgetExceeded = () => (performance.now() - scanT0 >= budgetMs)

  for (let idx = startFileIndex; idx < targetFiles.length; idx++) {
    if (signal && signal.aborted) { aborted = true; partial = true; nextFileIndex = idx; nextFileOffset = 0; nextSkipCount = 0; break }
    if (budgetExceeded()) {
      partial = true
      nextFileIndex = idx
      nextFileOffset = idx === startFileIndex ? startFileOffset : 0
      nextSkipCount = idx === startFileIndex ? startSkipCount : 0
      break
    }
    if (committedHits.length >= limit) {
      partial = true
      nextFileIndex = idx
      nextFileOffset = idx === startFileIndex ? startFileOffset : 0
      nextSkipCount = idx === startFileIndex ? startSkipCount : 0
      break
    }

    const f = targetFiles[idx]
    const skipInFirstFrame = idx === startFileIndex ? startSkipCount : 0
    const startOff = idx === startFileIndex ? startFileOffset : 0
    const ranges = createSurfaceState()
    if (startOff > 0) await scanSurfaceInto(f, ranges, 0, startOff, signal)

    const isOversized = f.size > OVERSIZED_BYTES
    const fileExtra = { badJsonLines: 0, nonHumanUserSkipped: 0 }
    let currentFrameHits = []
    let firstFramePending = true
    let matchIdxInFirstFrame = 0
    let committedOffsetThisFile = startOff
    let nextSkipForOffset = skipInFirstFrame
    let stopRequested = false

    const st = await streamSessionFile(f, {
      startOffset: startOff,
      signal,
      shouldStop: () => stopRequested || (signal && signal.aborted) || budgetExceeded(),
      onFrameDone: (frameStartAbs, frameEndAbs) => {
        if (committedHits.length + currentFrameHits.length <= limit) {
          committedHits.push(...currentFrameHits)
          committedOffsetThisFile = frameEndAbs
          nextSkipForOffset = 0
        } else {
          const room = Math.max(0, limit - committedHits.length)
          const taken = currentFrameHits.slice(0, room)
          committedHits.push(...taken)
          committedOffsetThisFile = frameStartAbs
          nextSkipForOffset = (frameStartAbs === startOff ? skipInFirstFrame : 0) + taken.length
          stopRequested = true
        }
        firstFramePending = false
        currentFrameHits = []
      },
      onLine: (line) => {
        let ev = null
        try { ev = JSON.parse(line) } catch (_) { fileExtra.badJsonLines++; return }
        if (!ev || typeof ev !== 'object') return
        applySurfaceEvent(ev, ranges)
        const extracted = extractCleanMessage(ev)
        if (!extracted) return
        if (extracted.kind === 'skip-nonhuman') {
          fileExtra.nonHumanUserSkipped++
          return
        }
        const seq = Number.isInteger(ev.seq) ? ev.seq : null
        const role = extracted.kind
        if (!roleSet.has(role)) return
        const text = extracted.text.length > MAX_MESSAGE_KEEP ? extracted.text.slice(0, MAX_MESSAGE_KEEP) : extracted.text
        const timeMs = typeof ev.time === 'number' ? ev.time : (f.createdAt || f.mtimeMs)
        if (isQuote) {
          const normText = normalizeQuoteText(text)
          const pos = normText.indexOf(quoteNorm)
          if (pos === -1) return
          if (firstFramePending && (matchIdxInFirstFrame++) < skipInFirstFrame) return
          const score = quoteNorm.length * 10
          currentFrameHits.push({
            sessionId: f.sessionId, cwd: f.cwd, workspaceCwd: f.cwd, createdAt: timeMs, date: toDateStr(timeMs),
            seq, role, legacyUser: extracted.legacyUser, text,
            excerpt: makeSnippet(singleLine(text), Math.min(pos, singleLine(text).length), quoteNorm.length),
            score, allMatched: true, _ranges: ranges, timeMs,
          })
        } else {
          const lowerText = text.toLowerCase()
          let matchedTerms = 0
          let repeatExtra = 0
          let firstPos = -1
          let firstTermLen = terms[0].length
          for (const term of terms) {
            const r = countOccurrences(lowerText, term)
            if (r.count > 0) {
              matchedTerms++
              repeatExtra += (r.count - 1)
              if (firstPos === -1 || r.first < firstPos) { firstPos = r.first; firstTermLen = term.length }
            }
          }
          if (matchedTerms === 0) return
          if (firstFramePending && (matchIdxInFirstFrame++) < skipInFirstFrame) return
          const allMatched = matchedTerms === terms.length
          const score = matchedTerms * 10 + (allMatched ? 5 : 0) + Math.min(repeatExtra, 20) * 0.2
          currentFrameHits.push({
            sessionId: f.sessionId, cwd: f.cwd, workspaceCwd: f.cwd, createdAt: timeMs, date: toDateStr(timeMs),
            seq, role, legacyUser: extracted.legacyUser, text,
            excerpt: makeSnippet(text, firstPos, firstTermLen),
            score, allMatched, _ranges: ranges, timeMs,
          })
        }
      },
    });

    cov.bytesRead += st.bytesRead
    cov.framesDecoded += st.framesDecoded
    cov.failedFrames += st.failedFrames
    cov.badJsonLines += st.badJsonLines + fileExtra.badJsonLines
    cov.nonHumanUserSkipped += fileExtra.nonHumanUserSkipped
    if (isOversized && (st.bytesRead > 0 || st.reachedEof || startOff > 0)) cov.oversizedFilesScanned++
    if (st.aborted || (signal && signal.aborted)) aborted = true

    // Surface labels for committed hits: shadowed is monotonic (a shadowed seq never re-enters nodes).
    // When scanning stopped before EOF (limit reached or budget exhausted), fold surfaceOp events over the
    // whole file and union their shadowed set so hits emitted mid-file reflect replacements later in the file.
    if (!st.reachedEof && committedHits.length > 0 && f.isZstd !== false) {
      const fullSurf = createSurfaceState()
      await scanSurfaceInto(f, fullSurf, 0, f.size, signal)
      for (const h of committedHits) {
        if (h.sessionId === f.sessionId && Number.isInteger(h.seq) && fullSurf.shadowed.has(h.seq)) h._forceShadowed = true
      }
    }

    if (st.reachedEof && !stopRequested && !budgetExceeded() && !aborted) {
      nextFileIndex = idx + 1
      nextFileOffset = 0
      nextSkipCount = 0
      await new Promise(resolve => setImmediate(resolve))
      if (committedHits.length >= limit && idx + 1 < targetFiles.length) {
        partial = true
        break
      }
      continue
    }

    // Stopped mid-file (budget exhausted, abort, or limit reached at frame boundary).
    partial = true
    nextFileIndex = idx
    nextFileOffset = committedOffsetThisFile
    nextSkipCount = nextSkipForOffset
    break
  }

  if (nextFileIndex < filesTotal || nextSkipCount > 0) partial = true
  if (aborted || (signal && signal.aborted)) { aborted = true; partial = true }

  // Sort delivered batch by relevance (hits across pages are emitted in scan order without omission).
  const sortedHits = committedHits.slice().sort(sortCmp)
  const top = sortedHits.slice(0, limit).map(h => ({
    sessionId: h.sessionId,
    cwd: h.cwd,
    workspaceCwd: h.workspaceCwd,
    createdAt: h.createdAt,
    date: h.date,
    seq: h.seq,
    role: h.role,
    roleLabel: roleLabelOf(h),
    legacyUser: h.legacyUser,
    surface: (h._forceShadowed || isShadowed(h._ranges, h.seq)) ? 'shadowed' : 'current',
    text: h.text,
    excerpt: h.excerpt,
    score: h.score,
  }))

  cov.filesScanned = partial ? Math.min(nextFileIndex, filesTotal) : filesTotal
  cov.partial = partial
  cov.aborted = aborted
  cov.cursor = partial ? encodeCursor({ v: 1, n: nextFileIndex, o: nextFileOffset, s: nextSkipCount, fp }) : null
  cov.elapsedMs = Date.now() - t0
  return {
    ok: true,
    ...(cursorFallbackNote ? { note: cursorFallbackNote } : {}),
    query: queryRaw,
    match: matchMode,
    roles: [...roleSet],
    workspaceScope,
    currentCwd,
    results: top,
    hits: top,
    totalHits: sortedHits.length,
    truncatedByLimit: sortedHits.length > limit,
    coverage: cov,
  }
}

// ── public API 2: formatSessionTranscriptResult ─────────────────────────────
export function formatSessionTranscriptResult(res) {
  if (res && typeof res === 'object' && res.ok === false) {
    const code = String(res.code || 'unknown')
    const detail = code === 'workspace-unavailable'
      ? '未确定当前工作区路径，本次未执行当前工作区原话检索（未读取任何会话文件，未触及宿主索引）。如需跨工作区检索请显式传 workspaceScope="all"。'
      : (code === 'sessions-directory-not-found' || code === 'sessions-directory-unreadable')
        ? String(res.message || '会话日志目录不可用，未执行原话检索。') + '（未命中结论不成立，请勿据此认定原话不存在。）'
      : (res.message ? String(res.message).slice(0, 240) : '检索未完成，请检查参数或稍后重试')
    return '[原话检索] 本次检索未完成（code=' + code + '），非未命中结论（未触及宿主索引）。\n' + detail
  }
  if (!res || typeof res !== 'object') {
    return '[原话检索] 无有效结果。\n若需要某条命中前后的完整对话上下文，或想核对事件摘要细节，可先查 scope="memory" 定位相关事件再 expand；不要为同一关键词反复重试。'
  }
  const cov = res.coverage || {}
  const matchLabel = res.match === 'quote' ? '精确原话' : '关键词'
  const scopeLabel = res.workspaceScope === 'all' ? '全部工作区' : '当前工作区'
  const lines = ['[原话检索] "' + String(res.query == null ? '' : res.query).replace(/"/g, "'") + '"（模式：' + matchLabel + '，范围：' + scopeLabel + '）']
  if (res.note) lines.push(res.note)
  const items = Array.isArray(res.results) ? res.results : (Array.isArray(res.hits) ? res.hits : [])
  if (!items.length) {
    lines.push('本次返回 0 条命中。')
  } else {
    lines.push('命中 ' + items.length + ' 条（本批候选 ' + (res.totalHits || items.length) + ' 条）：')
    for (const it of items) {
      const roleLabel = it.roleLabel || roleLabelOf(it)
      const sid8 = shortSessionLabel(it.sessionId)
      const surfaceStr = it.surface === 'shadowed' ? 'surface=shadowed（已压缩折叠）' : 'surface=current'
      lines.push('· [' + (it.date || toDateStr(it.createdAt)) + '] [' + roleLabel + '] [工作区: ' + (it.cwd || it.workspaceCwd || '') + '] [session: ' + sid8 + '] [seq=' + (it.seq == null ? '?' : it.seq) + '] [' + surfaceStr + ']')
      lines.push('  ' + singleLine(it.excerpt || it.text || ''))
    }
  }
  const filesTotal = Number.isFinite(cov.filesTotal) ? cov.filesTotal : 0
  const filesScanned = Number.isFinite(cov.filesScanned) ? cov.filesScanned : 0
  lines.push('本次扫描覆盖度：已扫 ' + filesScanned + '/' + filesTotal + ' 个会话文件，解压失败帧数 ' + (cov.failedFrames || 0) + '，大文件（>16MiB）完整读取个数 ' + (cov.oversizedFilesScanned || 0) + '，耗时 ' + (cov.elapsedMs || 0) + ' ms，预算 ' + (cov.budgetMs || 0) + ' ms（另：坏 JSON 行 ' + (cov.badJsonLines || 0) + '，跳过非真人注入 ' + (cov.nonHumanUserSkipped || 0) + ' 条）。')
  if (cov.partial) {
    const cur = cov.cursor || ''
    const remain = Math.max(0, filesTotal - filesScanned)
    lines.push('⚠ 本次为部分扫描（含 cursor 可继续），未命中不代表全部历史中没有；如需继续扫描剩余 ' + remain + ' 个会话，请再次调用 memory_recall(scope="sessions", 同 query, cursor="' + cur + '")，可适当增大 budgetMs')
  } else if (!items.length) {
    lines.push('已在上述全部目标会话的真人发言与助手可见回复中完整检索，未发现匹配原话（不含工具参数、推理和注入文本）')
  }
  lines.push('若需要某条命中前后的完整对话上下文，或想核对事件摘要细节，可先查 scope="memory" 定位相关事件再 expand；不要为同一关键词反复重试。')
  return lines.join('\n')
}

// Canonical origin digest shared by checkpoint origin writer and readSessionWindow verifier (single source of truth).
// Binds sessionId + ordered (seq, role, text) tuples of the requested target seqs only (neighbor context excluded).
export function computeSessionWindowOriginDigest(sessionId, messages, targetSeqs) {
  const wanted = new Set((Array.isArray(targetSeqs) ? targetSeqs : []).filter(n => Number.isInteger(n)))
  const picked = (Array.isArray(messages) ? messages : [])
    .filter(m => m && Number.isInteger(m.seq) && wanted.has(m.seq))
    .map(m => ({ seq: m.seq, role: String(m.role || ''), text: String(m.text || '') }))
    .sort((a, b) => a.seq - b.seq)
  return createHash('sha256').update(JSON.stringify({ v: 1, sessionId: String(sessionId || ''), messages: picked }), 'utf8').digest('hex')
}

// ── session file path safety & discovery cache ───────────────────────────────
function normFsPathForCompare(p) {
  if (typeof p !== 'string' || !p) return ''
  let resolved
  try { resolved = path.resolve(p) } catch (_) { resolved = p }
  let norm = resolved.replace(/\\/g, '/').replace(/\/+$/, '')
  if (process.platform === 'win32' || process.platform === 'darwin' || norm.startsWith('//')) norm = norm.toLowerCase()
  return norm
}

function realpathSafe(p) {
  try { return fs.realpathSync(p) } catch (_) { return null }
}

function isPathInsideRoot(candidateReal, rootReal) {
  if (!candidateReal || !rootReal) return false
  const c = normFsPathForCompare(candidateReal)
  const r = normFsPathForCompare(rootReal)
  if (!c || !r) return false
  if (c === r) return true
  return c.startsWith(r + '/')
}

// Verifies that root, dirPath, and filePath all realpath-resolve inside sessionsRoot (rejects symlink/junction escape).
function verifyContainedRealPaths(sessionsRoot, dirPath, filePath) {
  const rootReal = realpathSafe(sessionsRoot)
  if (!rootReal) return { ok: false, code: 'session-path-outside-root', reason: 'root-realpath-unavailable' }
  if (dirPath) {
    const dirReal = realpathSafe(dirPath)
    if (!dirReal || !isPathInsideRoot(dirReal, rootReal)) return { ok: false, code: 'session-path-outside-root', dirReal, rootReal }
  }
  if (filePath) {
    const fileReal = realpathSafe(filePath)
    if (!fileReal || !isPathInsideRoot(fileReal, rootReal)) return { ok: false, code: 'session-path-outside-root', fileReal, rootReal }
  }
  return { ok: true, rootReal }
}

const SESSION_LOCATE_CACHE_MAX = 512
const SESSION_LOCATE_CACHE_TTL_MS = 60 * 1000
const sessionLocateCache = new Map()

function sessionLocateCacheKey(sessionsRoot, sessionId, expectedSessionId) {
  return normFsPathForCompare(sessionsRoot) + '\0' + String(sessionId || '') + '\0' + String(expectedSessionId || '')
}

function getCachedSessionLocate(key) {
  const hit = sessionLocateCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > SESSION_LOCATE_CACHE_TTL_MS) {
    sessionLocateCache.delete(key)
    return null
  }
  sessionLocateCache.delete(key)
  sessionLocateCache.set(key, hit)
  return hit
}

function setCachedSessionLocate(key, value) {
  if (sessionLocateCache.size >= SESSION_LOCATE_CACHE_MAX) {
    const oldestKey = sessionLocateCache.keys().next().value
    if (oldestKey !== undefined) sessionLocateCache.delete(oldestKey)
  }
  sessionLocateCache.set(key, { at: Date.now(), ...value })
}

function clearCachedSessionLocate(key) {
  sessionLocateCache.delete(key)
}

export function clearSessionWindowCaches() {
  sessionLocateCache.clear()
}

async function collectCandidatesInDir(sessionsRoot, dirPath, dirName) {
  const files = await readDirSafe(dirPath)
  const cands = []
  const skippedOutside = []
  for (const f of files) {
    if (!f.isFile() && !f.isSymbolicLink()) continue
    if (!SESSION_FILE_RE.test(f.name) || SESSION_EXCLUDE_RE.test(f.name)) continue
    const fp = path.join(dirPath, f.name)
    const stInfo = await statSafe(fp)
    if (!stInfo || !stInfo.isFile()) continue
    const containment = verifyContainedRealPaths(sessionsRoot, dirPath, fp)
    const item = { filePath: fp, name: f.name, size: stInfo.size, mtimeMs: stInfo.mtimeMs, version: versionOfName(f.name), sessionDirName: dirName, isZstd: /\.zstd$/i.test(f.name) }
    if (!containment.ok) skippedOutside.push({ ...item, containment })
    else cands.push(item)
  }
  const best = pickBestFile(cands)
  return { best, skippedOutside }
}

async function findSessionDirMatches(sessionsRoot, sessionId, signal) {
  const dirMatches = []
  const outsideMatches = []
  const rootContainment = verifyContainedRealPaths(sessionsRoot, sessionsRoot, null)
  if (!rootContainment.ok) return { dirMatches, outsideMatches, code: 'session-path-outside-root' }
  const rootReal = rootContainment.rootReal
  const wsEntries = await readDirSafe(sessionsRoot)
  for (const ws of wsEntries) {
    if (signal && signal.aborted) return { dirMatches: [], outsideMatches: [], code: 'aborted' }
    if (!ws.isDirectory() && !ws.isSymbolicLink()) continue
    const wsPath = path.join(sessionsRoot, ws.name)
    const wsReal = realpathSafe(wsPath)
    const wsEscaped = !wsReal || !isPathInsideRoot(wsReal, rootReal)
    const pushDirFiles = async (dirPath, dirName, isExactDir) => {
      if (wsEscaped) {
        const files = await readDirSafe(dirPath)
        const hasSessionFile = files.some(f => (f.isFile() || f.isSymbolicLink()) && SESSION_FILE_RE.test(f.name) && !SESSION_EXCLUDE_RE.test(f.name))
        if (hasSessionFile) outsideMatches.push({ exact: isExactDir, best: null, dirPath })
        return
      }
      const { best, skippedOutside } = await collectCandidatesInDir(sessionsRoot, dirPath, dirName)
      if (best) dirMatches.push({ exact: isExactDir, best, dirPath })
      if (!best && skippedOutside.length) outsideMatches.push({ exact: isExactDir, best: skippedOutside[0], dirPath })
    }
    if (sameSessionId(ws.name, sessionId)) await pushDirFiles(wsPath, ws.name, ws.name === sessionId)
    const sds = await readDirSafe(wsPath)
    for (const sd of sds) {
      if (!sd.isDirectory() && !sd.isSymbolicLink()) continue
      if (!sameSessionId(sd.name, sessionId)) continue
      await pushDirFiles(path.join(wsPath, sd.name), sd.name, sd.name === sessionId)
    }
  }
  dirMatches.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || b.best.mtimeMs - a.best.mtimeMs)
  return { dirMatches, outsideMatches }
}

async function resolveSessionCandidates(sessionsRoot, sessionId, expectedSessionId, signal) {
  const cacheKey = sessionLocateCacheKey(sessionsRoot, sessionId, expectedSessionId)
  const cached = getCachedSessionLocate(cacheKey)
  if (cached) {
    const f = cached.best
    const stInfo = await statSafe(f.filePath)
    if (stInfo && stInfo.isFile()) {
      const containment = verifyContainedRealPaths(sessionsRoot, cached.dirPath, f.filePath)
      if (containment.ok) {
        // Freshness guard (Codex audit M1): compact/upgrade may drop a new session.* file into the same dir.
        // Re-check only that one session directory's pickBestFile (cheap, no full workspace scan).
        const dirNameOnly = path.basename(cached.dirPath || '') || String(sessionId || '')
        let bestStillCurrent = true
        try {
          const freshDir = await collectCandidatesInDir(sessionsRoot, cached.dirPath, dirNameOnly)
          if (freshDir && freshDir.best && freshDir.best.filePath !== f.filePath) bestStillCurrent = false
        } catch (_) {}
        if (bestStillCurrent) {
          const refreshed = { ...f, size: stInfo.size, mtimeMs: stInfo.mtimeMs, headerProbed: false, header: null }
          return { cacheHit: true, dirMatches: [{ exact: cached.exact, best: refreshed, dirPath: cached.dirPath }], outsideMatches: [], cacheKey }
        }
      }
    }
    clearCachedSessionLocate(cacheKey)
  }
  const found = await findSessionDirMatches(sessionsRoot, sessionId, signal)
  if (found.code === 'aborted') return { cacheHit: false, ...found, cacheKey }
  if (found.dirMatches.length) {
    const top = found.dirMatches[0]
    setCachedSessionLocate(cacheKey, { best: top.best, dirPath: top.dirPath, exact: top.exact })
  }
  return { cacheHit: false, ...found, cacheKey }
}

// ── public API 3: readSessionWindow ─────────────────────────────────────────
export async function readSessionWindow(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const sessionsRoot = typeof o.sessionsRoot === 'string' && o.sessionsRoot ? o.sessionsRoot : defaultSessionsRoot()
  const sessionId = typeof o.sessionId === 'string' ? o.sessionId.trim() : ''
  const expectedSessionId = typeof o.expectedSessionId === 'string' && o.expectedSessionId.trim() ? o.expectedSessionId.trim() : ''
  const seqs = Array.isArray(o.seqs) ? [...new Set(o.seqs.filter(n => Number.isFinite(n)).map(n => Math.floor(n)))].sort((a, b) => a - b) : []
  const radius = clampInt(o.radius, 20, 0, 100)
  const workspaceCwd = typeof o.workspaceCwd === 'string' ? o.workspaceCwd : ''
  const budgetMs = clampInt(o.budgetMs, 10000, 100, 60000)
  const maxBytesRead = Number.isFinite(Number(o.maxBytesRead)) && Number(o.maxBytesRead) > 0 ? Math.floor(Number(o.maxBytesRead)) : 256 * 1024 * 1024
  const expectedOriginHash = typeof o.expectedOriginHash === 'string' && o.expectedOriginHash.trim() ? o.expectedOriginHash.trim().toLowerCase().replace(/^sha256:/, '') : ''
  const signal = o.signal || null
  const wT0 = performance.now()

  // Optional new modes (all default off / undefined -> legacy radius-by-seq behavior).
  const hasBeforeMessages = o.beforeMessages !== undefined && o.beforeMessages !== null
  const hasAfterMessages = o.afterMessages !== undefined && o.afterMessages !== null
  const useMessageWindow = hasBeforeMessages || hasAfterMessages
  const beforeMessages = hasBeforeMessages ? clampInt(o.beforeMessages, 0, 0, 500) : null
  const afterMessages = hasAfterMessages ? clampInt(o.afterMessages, 0, 0, 500) : null
  const timeMsTarget = (typeof o.timeMs === 'number' && Number.isFinite(o.timeMs) && o.timeMs >= 0) ? Math.floor(o.timeMs) : null
  const useTimeMs = timeMsTarget !== null
  const earlyStopOpt = o.earlyStop
  const earlyStopEnabled = earlyStopOpt === true || (earlyStopOpt && typeof earlyStopOpt === 'object')
  const marginOpt = (earlyStopOpt && typeof earlyStopOpt === 'object') ? earlyStopOpt.margin : undefined
  const seqMargin = Number.isFinite(Number(marginOpt)) ? clampInt(marginOpt, 256, 16, 100000) : 256
  // After message-count window is satisfied, continue scanning up to seqEarlyStopMargin (or margin) extra seqs for nearby surfaceOp fold events.
  const msgEarlyStopSeqMargin = (earlyStopOpt && typeof earlyStopOpt === 'object' && Number.isFinite(Number(marginOpt))) ? clampInt(marginOpt, 256, 16, 100000) : 256
  const maxMessagesOpt = (earlyStopOpt && typeof earlyStopOpt === 'object' && Number.isFinite(Number(earlyStopOpt.maxMessages))) ? clampInt(earlyStopOpt.maxMessages, 400, 2, 4000) : null
  const maxWindowMessages = maxMessagesOpt || (useMessageWindow ? clampInt((beforeMessages || 0) + (afterMessages || 0) + seqs.length * 2 + 64, 400, 2, 2000) : 2000)
  const explicitMaxWindowBytes = Number.isFinite(Number(o.maxWindowBytes)) && Number(o.maxWindowBytes) > 0 ? Math.floor(Number(o.maxWindowBytes)) : null
  const maxWindowBytes = explicitMaxWindowBytes || 32 * 1024 * 1024

  if (!sessionId) return { ok: false, code: 'session-not-found' }
  if (sessionId === '.' || sessionId === '..' || /[\/\\]/.test(sessionId) || sessionId.includes('..') || sessionId.length > 256) {
    return { ok: false, code: 'invalid-session-id' }
  }
  if (!workspaceCwd || !normalizeCwdKey(workspaceCwd)) return { ok: false, code: 'workspace-unavailable', message: 'readSessionWindow requires non-empty workspaceCwd to verify workspace ownership' }
  if (!seqs.length && !useTimeMs) return { ok: false, code: 'invalid-seqs' }
  const wsKey = normalizeCwdKey(workspaceCwd)

  let resolved = await resolveSessionCandidates(sessionsRoot, sessionId, expectedSessionId, signal)
  if (resolved.code === 'aborted') return { ok: false, code: 'aborted' }
  if (resolved.code === 'session-path-outside-root' || (resolved.outsideMatches && resolved.outsideMatches.length)) {
    return { ok: false, code: 'session-path-outside-root' }
  }
  let dirMatches = resolved.dirMatches
  if (!dirMatches.length) return { ok: false, code: 'session-not-found' }

  const evaluateEligible = async (matches) => {
    const out = []
    const distinctIds = new Set()
    let mismatchSeen = false
    for (const entry of matches) {
      if (signal && signal.aborted) return { aborted: true, eligible: [], distinctIds, mismatchSeen }
      const f = entry.best
      const containment = verifyContainedRealPaths(sessionsRoot, entry.dirPath, f.filePath)
      if (!containment.ok) return { outsideRoot: true, eligible: [], distinctIds, mismatchSeen }
      const header = await probeSessionHeader(f)
      const headerCwd = header && typeof header.cwd === 'string' ? header.cwd : ''
      const headerId = header && typeof header.id === 'string' && header.id ? header.id : f.sessionDirName
      if (!sameSessionId(headerId, sessionId) && !sameSessionId(f.sessionDirName, sessionId)) continue
      if (normalizeCwdKey(headerCwd) !== wsKey) { mismatchSeen = true; continue }
      if (expectedSessionId && headerId !== expectedSessionId && f.sessionDirName !== expectedSessionId) { mismatchSeen = true; continue }
      distinctIds.add(headerId)
      out.push({ entry, headerId, headerCwd })
    }
    return { eligible: out, distinctIds, mismatchSeen }
  }

  let evalRes = await evaluateEligible(dirMatches)
  if (evalRes.aborted) return { ok: false, code: 'aborted' }
  if (evalRes.outsideRoot) return { ok: false, code: 'session-path-outside-root' }
  if (resolved.cacheHit && evalRes.eligible.length === 0 && !evalRes.mismatchSeen) {
    clearCachedSessionLocate(resolved.cacheKey)
    resolved = await resolveSessionCandidates(sessionsRoot, sessionId, expectedSessionId, signal)
    dirMatches = resolved.dirMatches || []
    if (resolved.outsideMatches && resolved.outsideMatches.length) return { ok: false, code: 'session-path-outside-root' }
    evalRes = await evaluateEligible(dirMatches)
    if (evalRes.aborted) return { ok: false, code: 'aborted' }
    if (evalRes.outsideRoot) return { ok: false, code: 'session-path-outside-root' }
  }

  const { eligible, distinctIds, mismatchSeen } = evalRes
  if (distinctIds.size > 1) return { ok: false, code: 'ambiguous-session', candidateCount: distinctIds.size }
  if (!eligible.length) return { ok: false, code: mismatchSeen ? 'workspace-mismatch' : 'session-not-found' }
  eligible.sort((a, b) => (a.headerId === sessionId ? 0 : 1) - (b.headerId === sessionId ? 0 : 1))

  const minSeq = seqs.length ? Math.min(...seqs) : 0
  const maxSeq = seqs.length ? Math.max(...seqs) : 0
  const seqLo = minSeq - radius
  const seqHi = maxSeq + radius
  // Upper bound for seq early-stop: numeric window high end, or last requested seq in message window.
  const earlyStopSeqBound = useTimeMs && !seqs.length ? null : (useMessageWindow ? maxSeq : seqHi)

  for (const item of eligible) {
    if (signal && signal.aborted) return { ok: false, code: 'aborted' }
    const f = item.entry.best
    const headerId = item.headerId
    const headerCwd = item.headerCwd
    const ranges = createSurfaceState()
    const targetSeqSet = new Set(seqs)
    // In legacy mode, store all in-window clean messages without ring eviction (identical to pre-change behavior).
    const collected = []
    const cleanRing = []
    const targetMsgs = new Map()
    const targetCtx = new Map()
    const preTargetBuffer = []
    const activeAfterTargets = []
    const maxBForCtx = useMessageWindow ? (beforeMessages !== null ? beforeMessages : radius) : 0
    const maxAForCtx = useMessageWindow ? (afterMessages !== null ? afterMessages : radius) : 0
    const targetFoundSet = new Set()
    const allTargetsFound = () => seqs.every(s => targetFoundSet.has(s))
    let bytesSeen = 0
    let maxSeqSeen = -Infinity
    let windowBytesEstimate = 0
    let earlyStopTriggered = false
    let msgWindowSatisfiedAtSeq = null
    let timeMsgBestSeq = null
    let timeMsgBestDiff = Infinity
    let timeBestSeq = null
    let timeBestDiff = Infinity

    const pushClean = (rec) => {
      if (!useMessageWindow && !useTimeMs) {
        if (rec.seq >= seqLo && rec.seq <= seqHi) collected.push(rec)
        return
      }
      if (useMessageWindow && seqs.length) {
        if (targetSeqSet.has(rec.seq)) targetMsgs.set(rec.seq, rec)
        // Per-target fixed-cap neighborhood accumulation: independent of trailing file length.
        for (const st of activeAfterTargets) {
          if (st.after.length < maxAForCtx) st.after.push(rec)
        }
        if (targetSeqSet.has(rec.seq) && !targetCtx.has(rec.seq)) {
          const entry = { before: preTargetBuffer.slice(Math.max(0, preTargetBuffer.length - maxBForCtx)), after: [] }
          targetCtx.set(rec.seq, entry)
          activeAfterTargets.push(entry)
        } else if (!targetSeqSet.has(rec.seq)) {
          preTargetBuffer.push(rec)
          if (preTargetBuffer.length > maxBForCtx) preTargetBuffer.splice(0, preTargetBuffer.length - maxBForCtx)
        }
        return
      }
      cleanRing.push(rec)
      windowBytesEstimate += MAX_MESSAGE_KEEP + 64
      if (targetSeqSet.has(rec.seq)) targetMsgs.set(rec.seq, rec)
      const ringCap = maxWindowMessages + (afterMessages !== null ? afterMessages : radius) * 2 + 256
      let guard = 0
      while (cleanRing.length > ringCap && guard++ < ringCap + 10) {
        const dropIdx = cleanRing.findIndex(r => !targetSeqSet.has(r.seq))
        if (dropIdx === -1) break
        cleanRing.splice(dropIdx, 1)
      }
      if (windowBytesEstimate > maxWindowBytes) {
        for (let i = 0; i < cleanRing.length && windowBytesEstimate > maxWindowBytes;) {
          if (targetSeqSet.has(cleanRing[i].seq)) { i++; continue }
          cleanRing.splice(i, 1)
        }
      }
    }

    const checkEarlyStop = () => {
      if (!earlyStopEnabled) return false
      if (useTimeMs && !seqs.length) {
        const anchorSeq = timeMsgBestSeq !== null ? timeMsgBestSeq : timeBestSeq
        if (anchorSeq === null) return false
        return maxSeqSeen >= anchorSeq + Math.max(seqMargin, 64)
      }
      if (useMessageWindow) {
        if (!allTargetsFound()) return false
        const bN = beforeMessages !== null ? beforeMessages : radius
        const aN = afterMessages !== null ? afterMessages : radius
        for (const s of seqs) {
          const ctx = targetCtx.get(s)
          if (!ctx || ctx.before.length < bN || ctx.after.length < aN) return false
        }
        if (msgWindowSatisfiedAtSeq === null) msgWindowSatisfiedAtSeq = maxSeqSeen
        return maxSeqSeen >= msgWindowSatisfiedAtSeq + msgEarlyStopSeqMargin
      }
      return earlyStopSeqBound !== null && maxSeqSeen > earlyStopSeqBound + seqMargin
    }

    const stRes = await streamSessionFile(f, {
      signal,
      shouldStop: () => earlyStopTriggered || (signal && signal.aborted) || (performance.now() - wT0 >= budgetMs) || bytesSeen >= maxBytesRead,
      onFrameDone: (_s, endAbs) => { if (endAbs > bytesSeen) bytesSeen = endAbs },
      onLine: (line) => {
        if (earlyStopTriggered) return
        // Fast regex seq pre-scan (no JSON.parse for irrelevant tool/chunk noise lines).
        const seqMatch = /"seq":(\d+)/.exec(line)
        const lineSeq = seqMatch ? Number(seqMatch[1]) : NaN
        if (Number.isInteger(lineSeq) && lineSeq > maxSeqSeen) maxSeqSeen = lineSeq
        const isSurfaceCandidate = line.includes('"surfaceOp"')
        const isMessageCandidate = line.includes('/message"') || line.includes('"tool/result"')
        const needsFullParse = isSurfaceCandidate || isMessageCandidate || (!useMessageWindow && !useTimeMs && Number.isInteger(lineSeq) && lineSeq >= seqLo && lineSeq <= seqHi)
        if (!needsFullParse) {
          if (checkEarlyStop()) earlyStopTriggered = true
          return
        }
        let ev = null
        try { ev = JSON.parse(line) } catch (_) { return }
        if (!ev || typeof ev !== 'object') return
        if (Number.isInteger(ev.seq) && ev.seq > maxSeqSeen) maxSeqSeen = ev.seq
        applySurfaceEvent(ev, ranges)
        // Legacy numeric radius mode without timeMs/message mode: non-clean events outside surface fold do not matter.

        const extracted = extractCleanMessage(ev)
        const isCleanMsg = Boolean(extracted && extracted.kind !== 'skip-nonhuman')

        if (useTimeMs && Number.isInteger(ev.seq) && typeof ev.time === 'number' && Number.isFinite(ev.time)) {
          const diff = Math.abs(ev.time - timeMsTarget)
          if (diff < timeBestDiff || (diff === timeBestDiff && (timeBestSeq === null || ev.seq < timeBestSeq))) {
            timeBestDiff = diff
            timeBestSeq = ev.seq
          }
          if (isCleanMsg && (diff < timeMsgBestDiff || (diff === timeMsgBestDiff && (timeMsgBestSeq === null || ev.seq < timeMsgBestSeq)))) {
            timeMsgBestDiff = diff
            timeMsgBestSeq = ev.seq
          }
        }

        if (isCleanMsg && Number.isInteger(ev.seq)) {
          const rawLen = extracted.text.length
          const truncated = rawLen > MAX_MESSAGE_KEEP
          const text = truncated ? extracted.text.slice(0, MAX_MESSAGE_KEEP) : extracted.text
          const rec = { seq: ev.seq, role: extracted.kind, text, sourceKind: extracted.sourceKind, legacyUser: extracted.legacyUser, truncated, _ranges: ranges, timeMs: typeof ev.time === 'number' ? ev.time : null }
          pushClean(rec)
          if (targetSeqSet.has(ev.seq)) targetFoundSet.add(ev.seq)
        }
        if (checkEarlyStop()) earlyStopTriggered = true
      },
    })

    const partial = !stRes.reachedEof || Boolean(stRes.stoppedEarly) || Boolean(stRes.aborted)
    const surfaceKnown = !partial

    const poolMap = new Map()
    for (const r of cleanRing) poolMap.set(r.seq, r)
    for (const [s, r] of targetMsgs) poolMap.set(s, r)
    const pool = [...poolMap.values()].sort((a, b) => a.seq - b.seq)

    let windowMsgs = []
    let anchorSeq = null
    if (useMessageWindow && seqs.length) {
      const bN = beforeMessages !== null ? beforeMessages : radius
      const aN = afterMessages !== null ? afterMessages : radius
      const selected = new Map()
      for (const s of seqs) {
        const ctx = targetCtx.get(s)
        if (ctx) {
          const tmsg = targetMsgs.get(s) || pool.find(m => m.seq === s)
          if (tmsg) selected.set(tmsg.seq, tmsg)
          for (const m of ctx.before.slice(Math.max(0, ctx.before.length - bN))) selected.set(m.seq, m)
          for (const m of ctx.after.slice(0, aN)) selected.set(m.seq, m)
        }
      }
      windowMsgs = [...selected.values()].sort((a, b) => a.seq - b.seq)
    } else if (useTimeMs) {
      anchorSeq = timeMsgBestSeq !== null ? timeMsgBestSeq : timeBestSeq
      if (anchorSeq !== null) {
        const idx = pool.findIndex(m => m.seq === anchorSeq)
        if (idx !== -1) {
          const bN = useMessageWindow ? (beforeMessages !== null ? beforeMessages : radius) : radius
          const aN = useMessageWindow ? (afterMessages !== null ? afterMessages : radius) : radius
          windowMsgs = pool.slice(Math.max(0, idx - bN), Math.min(pool.length, idx + aN + 1))
        } else {
          windowMsgs = pool.filter(m => m.seq >= anchorSeq - radius && m.seq <= anchorSeq + radius)
        }
      }
    } else if (useMessageWindow && !seqs.length) {
      windowMsgs = pool.slice(0, maxWindowMessages)
    } else {
      // Legacy radius-by-seq window: exact parity with pre-change implementation.
      windowMsgs = collected
    }

    // Per spec: when earlyStop was explicitly requested and we did not read to EOF, callers should treat surface as unknown.
    const messages = windowMsgs.map(m => ({
      seq: m.seq,
      role: m.role,
      text: m.text,
      surface: isShadowed(m._ranges, m.seq) ? 'shadowed' : (surfaceKnown || !earlyStopEnabled ? 'current' : 'unknown'),
      sourceKind: m.sourceKind == null ? null : m.sourceKind,
      legacyUser: Boolean(m.legacyUser),
      truncated: Boolean(m.truncated),
    }))

    const msgSeqSet = new Set(messages.map(m => m.seq))
    const requestedSeqsFound = seqs.filter(s => msgSeqSet.has(s)).sort((a, b) => a - b)
    const missingSeqs = seqs.filter(s => !msgSeqSet.has(s))
    // targetFound: every requested seq exists in transcript and is present in returned messages.
    const targetFound = seqs.length > 0 && missingSeqs.length === 0 && requestedSeqsFound.length === seqs.length
    const bytesReadOut = partial ? stRes.nextByteOffset : (f.size || stRes.bytesRead)

    let originVerified = null
    if (expectedOriginHash) {
      const computed = computeSessionWindowOriginDigest(headerId, messages, seqs)
      if (partial || missingSeqs.length > 0 || !targetFound) {
        const missCode = missingSeqs.length > 0 ? 'partial-target-missing' : (partial ? 'partial-read-incomplete' : 'partial-target-missing')
        return {
          ok: false,
          code: missCode,
          reason: missCode,
          originVerified: null,
          verified: null,
          sessionId: headerId,
          cwd: headerCwd,
          messages,
          requestedSeqsFound,
          missingSeqs,
          targetFound,
          surfaceKnown,
          bytesRead: bytesReadOut,
          partial,
          computedOriginHash: computed,
          ...(anchorSeq !== null ? { anchorSeq } : {}),
          ...(signal && signal.aborted ? { aborted: true } : {}),
        }
      }
      originVerified = computed === expectedOriginHash
      if (!originVerified) {
        return {
          ok: false,
          code: 'origin-hash-mismatch',
          originVerified: false,
          verified: false,
          sessionId: headerId,
          cwd: headerCwd,
          messages,
          requestedSeqsFound,
          missingSeqs,
          targetFound,
          surfaceKnown,
          bytesRead: bytesReadOut,
          partial,
          computedOriginHash: computed,
        }
      }
    }
    return {
      ok: true,
      sessionId: headerId,
      cwd: headerCwd,
      messages,
      requestedSeqsFound,
      missingSeqs,
      targetFound,
      surfaceKnown,
      bytesRead: bytesReadOut,
      partial,
      originVerified,
      ...(anchorSeq !== null ? { anchorSeq } : {}),
      ...(signal && signal.aborted ? { aborted: true } : {}),
    }
  }
  return { ok: false, code: 'session-not-found' }
}

// Exact three-state origin verification over a readSessionWindow result.
// verified: true ONLY when read completed (not partial), every origin.seq is present,
// every target is a non-empty, non-truncated real user message (source.kind === 'user', legacyUser !== true),
// and the canonical origin digest matches origin.sourceHash.
export function verifyOriginWindowSafePre(origin, windowRes, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (!origin || typeof origin !== 'object' || !Array.isArray(origin.seqs) || origin.seqs.length === 0) {
    return { verified: false, reason: 'origin-invalid' }
  }
  const targetSeqs = [...new Set(origin.seqs.filter(n => Number.isFinite(Number(n))).map(n => Math.floor(Number(n))))].sort((a, b) => a - b)
  if (!targetSeqs.length) return { verified: false, reason: 'origin-invalid' }

  if (!windowRes || typeof windowRes !== 'object' || !Array.isArray(windowRes.messages)) {
    return { verified: null, reason: 'partial-read-incomplete', ...(windowRes && windowRes.code ? { code: windowRes.code } : {}) }
  }
  const messages = windowRes.messages
  const msgSeqSet = new Set(messages.filter(m => m && Number.isInteger(m.seq)).map(m => m.seq))
  const absentTargets = targetSeqs.filter(s => !msgSeqSet.has(s))
  const missingSeqs = Array.isArray(windowRes.missingSeqs) ? windowRes.missingSeqs : absentTargets
  const isPartial = windowRes.partial === true || windowRes.surfaceKnown === false

  // Tier 1: incomplete read or missing target seq -> unknown (null), NEVER false-hash-mismatch and NEVER true.
  if (missingSeqs.length > 0 || absentTargets.length > 0 || isPartial) {
    const reason = (missingSeqs.length > 0 || absentTargets.length > 0) ? 'partial-target-missing' : 'partial-read-incomplete'
    return { verified: null, reason, ...(windowRes.code ? { code: windowRes.code } : {}), missingSeqs: [...new Set([...missingSeqs, ...absentTargets])] }
  }
  if (windowRes.ok === false) {
    return { verified: null, reason: 'partial-read-incomplete', ...(windowRes.code ? { code: windowRes.code } : {}) }
  }

  const targetSet = new Set(targetSeqs)
  const targetMsgs = messages.filter(m => m && targetSet.has(m.seq))

  // Tier 2: targets present but not provably real non-truncated user text -> verified: false.
  for (const m of targetMsgs) {
    const textOk = typeof m.text === 'string' && m.text.trim().length > 0
    const sourceBad = m.sourceKind !== 'user'
    if (!textOk || m.truncated !== false || sourceBad || m.legacyUser !== false || m.role !== 'user') {
      return { verified: false, reason: 'origin-target-not-verifiable-real-user', seq: m.seq }
    }
  }

  // Tier 3: hash comparison.
  const rawHash = o.expectedOriginHash || origin.sourceHash || origin.originHash || ''
  const expectedHex = String(rawHash).trim().toLowerCase().replace(/^sha256:/, '')
  if (!/^[0-9a-f]{64}$/.test(expectedHex)) {
    return { verified: false, reason: 'origin-hash-missing' }
  }
  const sidForDigest = String(o.sessionId || origin.sessionId || windowRes.sessionId || '')
  const computedHex = computeSessionWindowOriginDigest(sidForDigest, messages, targetSeqs).toLowerCase()
  if (computedHex !== expectedHex) {
    return { verified: false, reason: 'origin-hash-mismatch', expectedHash: expectedHex, computedHash: computedHex }
  }
  return { verified: true, reason: 'verified', sessionId: sidForDigest, seqs: targetSeqs, computedHash: computedHex }
}
