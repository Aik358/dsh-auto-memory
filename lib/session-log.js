// Generic DSH session-log decoding. This module has no subagent lifecycle or
// garbage-collection behavior; it only decodes JSONL/zstd session frames.
import { zstdDecompressSync } from 'node:zlib'

// Parse one complete frame only. A malformed/truncated suffix has no safe next
// boundary; callers keep the valid prefix and decide whether to report it.
function zstdFrameAtPre(buf, start) {
  if (start + 5 > buf.length || buf.readUInt32LE(start) !== 0xfd2fb528) return null
  const fhd = buf.readUInt8(start + 4)
  if (fhd & 0x08) return null
  const fcsFlag = fhd >> 6
  const single = (fhd >> 5) & 1
  const dictFlag = fhd & 3
  const cksum = (fhd >> 2) & 1
  let off = start + 5 + (single ? 0 : 1)
  off += [0, 1, 2, 4][dictFlag]
  off += fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag]
  if (off > buf.length) return null
  for (;;) {
    if (off + 3 > buf.length) return null
    const bh = buf.readUIntLE(off, 3)
    off += 3
    const last = bh & 1
    const btype = (bh >> 1) & 3
    if (btype === 3) return null
    off += btype === 1 ? 1 : bh >>> 3
    if (off > buf.length) return null
    if (last) break
  }
  if (cksum) off += 4
  return off <= buf.length ? { start, end: off } : null
}

/** Locate every complete zstd frame without decompressing the session. */
export function scanZstdFrames(buf) {
  const frames = []
  let off = 0
  while (off < buf.length) {
    const frame = zstdFrameAtPre(buf, off)
    if (!frame) break
    frames.push(frame)
    off = frame.end
  }
  return frames
}

/** Decode all complete frames; malformed frames are skipped. */
export function decodeZstdFrames(buf) {
  const parts = []
  for (const fr of scanZstdFrames(buf)) {
    try { parts.push(zstdDecompressSync(buf.subarray(fr.start, fr.end))) } catch (_) {}
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * Decode only a bounded head. Node 22 can crash while decompressing very large
 * sessions, so session inspection must use this path instead of full decoding.
 * The observation object receives counters only; no session text is retained.
 */
export function decodeZstdFramesHead(buf, maxFrames = 8, maxBytes = 4 * 1024 * 1024, observation = null) {
  const parts = []
  let frames = 0
  let bytes = 0
  const info = observation || {}
  info.failedFrames = 0
  info.limited = false
  let off = 0
  while (off < buf.length) {
    if (frames >= maxFrames || bytes >= maxBytes) { info.limited = true; break }
    const fr = zstdFrameAtPre(buf, off)
    if (!fr) { info.failedFrames++; break }
    off = fr.end
    frames++
    try {
      const part = zstdDecompressSync(buf.subarray(fr.start, fr.end), { maxOutputLength: maxBytes - bytes })
      if (part.length > maxBytes - bytes) { info.limited = true; break }
      parts.push(part)
      bytes += part.length
    } catch (error) {
      if (error && error.code === 'ERR_BUFFER_TOO_LARGE') { info.limited = true; break }
      info.failedFrames++
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Parse the session header and first subagent descriptor from JSONL text. */
export function parseSessionHead(text) {
  let header = null
  let descriptor = null
  let eventCount = 0
  for (const line of String(text).split('\n')) {
    if (!line) continue
    let event = null
    try { event = JSON.parse(line) } catch (_) { continue }
    eventCount++
    if (event.type === 'session' && header === null) header = event
    else if (event.type === 'subagent/descriptor' && descriptor === null && event.data && typeof event.data === 'object') {
      descriptor = { label: event.data.label, mode: event.data.mode }
    }
    if (header !== null && descriptor !== null) break
  }
  return { header, descriptor, eventCount }
}
