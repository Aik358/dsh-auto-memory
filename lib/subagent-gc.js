/** 子代理痕迹回收(pre 线,2026-09-08)。
 *
 * 背景(实测 2026-09-08):DSH 会为每个子代理创建持久化会话
 * `~/.dsh/sessions/<工作区>/<裸 uuid>/session.jsonl.zstd`,header 形如
 * `{origin:'subagent', parentSession, delegationDepth}`;一次性委派结束后文件仍留在磁盘。
 * 本插件的 auto-memory-* 子代理(自动沉淀 / 时段总结 / 问候 / 蒸馏 / 关键词)高频产生:
 * 实测全机 686 个子代理会话(302MB)中 638 个(93%)来自本插件,数量上千后拖慢会话列表
 * 与投影缓存加载,并可能触发子代理目录诊断报错。
 *
 * 本模块只做两件事,边界清晰、可单测:
 *   1) 扫描:识别「本插件产生的、已结束的一次性子代理会话」
 *      （legacy one-shot，或由宿主确认终态并留下精确身份记录的 continuable）；
 *   2) 回收:把会话目录 + 投影缓存文件**移动**到备份目录(不做不可逆删除,可整体回滚)。
 *
 * 安全边界:
 *   - 从日志验证会话 ID、工作区和子代理来历，保留普通会话；
 *   - continuable 需要插件终态记录、原始日志指纹和宿主写租约；未知会话保留；
 *   - keepMs 之内新产生的会话跳过(避免与运行中的子代理竞争);
 *   - 任一步失败只记录,不抛错(调用方 fail-soft)。
 */

import { readdir, lstat, rename, mkdir, access, readFile, writeFile, rm } from 'node:fs/promises'
import { zstdDecompressSync } from 'node:zlib'
import path from 'node:path'
import { retryRename } from './fs-retry.js'
import { atomicReplace } from './memory-writer.js'

/** 本插件 spawn 的子代理 label 前缀(runSubagent 的 label 参数)。 */
export const PLUGIN_LABEL_PREFIX = 'auto-memory-'

/** 默认保留时长:3 天(兜底 GC 用;任务结束即删路径不受此限制)。 */
export const DEFAULT_KEEP_MS = 3 * 24 * 60 * 60 * 1000

// Parse one complete frame only. A malformed/truncated suffix has no safe next
// boundary; callers keep the valid prefix and decide whether to report it.
function zstdFrameAtPre(buf, start) {
  if (start + 5 > buf.length || buf.readUInt32LE(start) !== 0xfd2fb528) return null
  const fhd = buf.readUInt8(start + 4)
  if (fhd & 0x08) return null // Reserved descriptor bit must be zero.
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

/**
 * 按块头定位多帧 zstd 文件的每个帧区间。
 * 会话日志是逐事件追加的独立 zstd 帧,单次 zstdDecompressSync 只解第一帧。
 * @param {Buffer} buf - 原始文件内容。
 * @returns {{start:number,end:number}[]} 帧区间。
 */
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

/**
 * 多帧 zstd 全量解压为文本(单帧文件同样适用)。
 * @param {Buffer} buf - 原始文件内容。
 * @returns {string} 解压文本(坏帧跳过)。
 */
export function decodeZstdFrames(buf) {
  const parts = []
  for (const fr of scanZstdFrames(buf)) {
    try { parts.push(zstdDecompressSync(buf.subarray(fr.start, fr.end))) } catch (e) { /* 坏帧跳过 */ }
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * 头帧解码:仅尝试前 maxFrames 帧，累计输出不超过 maxBytes。
 *
 * 背景(实测 2026-09-11,DSH Desktop 0.5.10 / Electron 内置 Node 22.22.1):
 * Node 22 的实验性 `node:zlib` zstd 在解压巨型会话文件(数 MB 压缩、数万帧)
 * 时会令整个宿主进程直接崩溃(crashpad not connected,无 JS 异常可捕获);
 * 同样的文件在 Node 24 下正常。扫描会话头(header + subagent descriptor)
 * 只需要最前面几帧,因此扫描路径一律改用本函数,避免全量解压巨型旧会话。
 * @param {Buffer} buf - 原始文件内容。
 * @param {number} [maxFrames=8] - 最多解压的帧数。
 * @param {number} [maxBytes=4*1024*1024] - 解压结果累计上限(字节),超出即停。
 * @param {object} [observation] 可选本次观测：failedFrames / limited；不保存正文。
 * @returns {string} 前若干帧解压文本(坏帧跳过，预算超限即停)。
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
    // Check before parsing: suffixes outside this requested head are unobserved.
    if (frames >= maxFrames || bytes >= maxBytes) { info.limited = true; break }
    const fr = zstdFrameAtPre(buf, off)
    if (!fr) { info.failedFrames++; break }
    off = fr.end
    frames++ // Failed frames also consume the attempt budget.
    try {
      const part = zstdDecompressSync(buf.subarray(fr.start, fr.end), { maxOutputLength: maxBytes - bytes })
      if (part.length > maxBytes - bytes) { info.limited = true; break }
      parts.push(part)
      bytes += part.length
    } catch (e) {
      if (e && e.code === 'ERR_BUFFER_TOO_LARGE') { info.limited = true; break }
      info.failedFrames++ // Actual decoding failure, distinct from the head budget.
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/**
 * 从会话日志文本里取首帧 header 与 subagent descriptor。
 * @param {string} text - 解压后的 JSONL 文本。
 * @returns {{header:object|null,descriptor:{label?:string,mode?:string}|null,eventCount:number}}
 */
export function parseSessionHead(text) {
  let header = null
  let descriptor = null
  let eventCount = 0
  for (const ln of String(text).split('\n')) {
    if (!ln) continue
    let ev = null
    try { ev = JSON.parse(ln) } catch (e) { continue }
    eventCount++
    if (ev.type === 'session' && header === null) header = ev
    else if (ev.type === 'subagent/descriptor' && descriptor === null && ev.data && typeof ev.data === 'object') {
      descriptor = { label: ev.data.label, mode: ev.data.mode }
    }
    if (header !== null && descriptor !== null) break
  }
  return { header, descriptor, eventCount }
}

/** Classify legacy one-shots or a continuable child with its exact terminal proof. */
export function isPluginOneShotSubagent(head, opts = {}) {
  const labelPrefix = opts.labelPrefix || PLUGIN_LABEL_PREFIX
  const keepMs = Number.isFinite(opts.keepMs) ? opts.keepMs : DEFAULT_KEEP_MS
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const { header, descriptor } = head || {}
  const label = String(descriptor?.label || '')
  const mode = String(descriptor?.mode || '')
  const verdict = (reason) => ({ hit: reason === 'hit', reason, label, mode })
  if (!header) return verdict('no-header')
  if (header.origin !== 'subagent') return verdict('not-subagent')
  if (typeof header.parentSession !== 'string' || !header.parentSession) return verdict('no-parent')
  if (!label.startsWith(labelPrefix)) return verdict('foreign-label')
  if (mode !== 'one-shot' && mode !== 'continuable') return verdict('unknown-mode')
  if (mode === 'continuable' && !matchesTerminalProof(opts.proof, {
    sessionId: header.id, parentSession: header.parentSession, wsDir: opts.wsDir,
    file: opts.file, fingerprint: opts.fingerprint,
  })) return verdict('continuable')
  const mt = Number(opts.mtimeMs || 0)
  if (keepMs > 0 && mt > 0 && now - mt < keepMs) return verdict('too-recent')
  return verdict('hit')
}

// Stat identity matches the JSONL backend's physical revision. It also changes
// on replacement or same-length edits whose mtime has been restored.
function logFingerprint(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

async function latestSessionLog(dir) {
  if (!(await lstat(dir)).isDirectory() || !(await lstat(path.dirname(dir))).isDirectory()) return null
  const names = (await readdir(dir)).filter(name => /^session(?:[.-].+)?[.]jsonl(?:[.]zstd)?$/i.test(name) && !/backup|corrupt/i.test(name))
  let newest = null
  let tied = false
  for (const name of names) {
    const file = path.join(dir, name)
    const stat = await lstat(file, { bigint: true })
    if (!stat.isFile()) return null
    if (!newest || stat.mtimeNs > newest.stat.mtimeNs) {
      newest = { file, stat }
      tied = false
    } else if (stat.mtimeNs === newest.stat.mtimeNs) tied = true
  }
  if (!newest || tied) return null
  return {
    file: newest.file, mtimeMs: Number(newest.stat.mtimeMs),
    sizeBytes: Number(newest.stat.size), fingerprint: logFingerprint(newest.stat),
  }
}

function isSessionId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id)
}

function sessionLocation(sessionsRoot, dir, sessionId) {
  const relative = path.relative(sessionsRoot, dir)
  const [wsDir, sid, ...rest] = relative.split(path.sep)
  if (!wsDir || wsDir === '..' || rest.length || !sid || path.isAbsolute(relative)) return null
  if (!isSessionId(sessionId) || (sid !== sessionId && sid !== 'session-' + sessionId)) return null
  return { wsDir, sid, dir, sessionId, sessionsRoot }
}

function proofPath(backupRoot, sessionId) {
  return path.join(backupRoot, '_terminal', sessionId + '.json')
}

async function readProof(backupRoot, sessionId) {
  if (!backupRoot || !isSessionId(sessionId)) return null
  try { return JSON.parse(await readFile(proofPath(backupRoot, sessionId), 'utf8')) } catch (_) { return null }
}

function matchesTerminalProof(proof, entry) {
  return Boolean(proof && proof.version === 1 && entry.file && entry.fingerprint &&
    proof.id === entry.sessionId && proof.parent === entry.parentSession && proof.workspace === entry.wsDir &&
    proof.log === path.basename(entry.file) && proof.fingerprint === entry.fingerprint)
}

async function inspectSessionDirectory(opts, dir) {
  const log = await latestSessionLog(dir)
  if (!log) return { reason: 'no-file' }
  const raw = await readFile(log.file)
  const head = parseSessionHead(log.file.endsWith('.zstd') ? decodeZstdFramesHead(raw) : raw.toString('utf8'))
  const { header, descriptor } = head
  const location = header?.origin === 'subagent' ? sessionLocation(opts.sessionsRoot, dir, header.id) : null
  const hasPluginLabel = typeof descriptor?.label === 'string' && descriptor.label.startsWith(opts.labelPrefix || PLUGIN_LABEL_PREFIX)
  const proof = descriptor?.mode === 'continuable' && location && hasPluginLabel ? await readProof(opts.backupRoot, header.id) : null
  const verdict = isPluginOneShotSubagent(head, { ...opts, ...log, wsDir: location?.wsDir, proof })
  const subagent = header?.origin === 'subagent'
  if (!verdict.hit || !location) return { subagent, reason: verdict.hit ? 'id-mismatch' : verdict.reason }
  return {
    subagent, reason: 'hit', candidate: {
      ...location, ...log, label: verdict.label, mode: verdict.mode,
      parentSession: header.parentSession, delegationDepth: Number(header.delegationDepth || 0),
    },
  }
}

export async function findPluginSubagentSession(opts, dir) {
  try { return (await inspectSessionDirectory(opts, dir)).candidate || null } catch (_) { return null }
}

/** Scan for candidates. A move still requires fresh identity and activity checks. */
export async function scanPluginSubagentSessions(opts = {}) {
  const { sessionsRoot } = opts
  if (!sessionsRoot) throw new Error('scanPluginSubagentSessions: sessionsRoot required')
  const scanOptions = { now: Date.now(), ...opts }
  const maxEntries = Number(opts.maxEntries || 20000)
  const out = { candidates: [], scanned: 0, subagents: 0, bytes: 0, reasons: {} }
  const bump = (r) => { out.reasons[r] = (out.reasons[r] || 0) + 1 }
  const wsDirs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => [])
  for (const ws of wsDirs) {
    if (!ws.isDirectory()) continue
    const workspace = path.join(sessionsRoot, ws.name)
    const entries = await readdir(workspace, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (out.scanned >= maxEntries) break
      out.scanned++
      try {
        const { subagent, reason, candidate } = await inspectSessionDirectory(scanOptions, path.join(workspace, entry.name))
        if (subagent) out.subagents++
        bump(reason)
        if (candidate) {
          out.candidates.push(candidate)
          out.bytes += candidate.sizeBytes
        }
      } catch (_) { bump('decode-error') }
    }
  }
  out.candidates.sort((a, b) => a.mtimeMs - b.mtimeMs)
  return out
}

function gcRefusal(reason) {
  return Object.assign(new Error(reason), { gcRefusal: true })
}

function samePath(left, right) {
  return typeof left === 'string' && typeof right === 'string' && path.relative(left, right) === ''
}

function sameHeader(header, candidate) {
  return header?.id === candidate.sessionId && header.origin === 'subagent' && header.parentSession === candidate.parentSession
}

function currentHostLog(snapshot, candidate) {
  return snapshot?.formatStatus === 'current' && typeof snapshot.revision === 'string' && snapshot.revision !== '' &&
    snapshot.location?.kind === 'jsonl' && samePath(snapshot.location.path, candidate.file) && sameHeader(snapshot.header, candidate)
}

// The public write handle atomically excludes active DSH writers, including a
// concurrent cold resume. Keep it open through validation and that rename attempt.
async function withSessionWriteLease(persistence, candidate, fn, diag) {
  if (typeof persistence?.stat !== 'function' || typeof persistence?.open !== 'function') throw gcRefusal('host-unavailable')
  const signal = AbortSignal.timeout(10000)
  const before = await persistence.stat(candidate.sessionId, { signal })
  if (!currentHostLog(before, candidate)) throw gcRefusal('host-log-mismatch')
  let lease
  try { lease = await persistence.open(candidate.sessionId, 'write', { signal }) } catch (error) {
    if (error?.name === 'SessionAlreadyOwnedError') throw gcRefusal('session-active')
    throw error
  }
  try {
    if (!lease || lease.access !== 'write' || lease.id !== candidate.sessionId || !sameHeader(lease.header, candidate) || typeof lease.close !== 'function') {
      throw gcRefusal('host-lease-unavailable')
    }
    const after = await persistence.stat(candidate.sessionId, { signal })
    if (!currentHostLog(after, candidate) || after.revision !== before.revision) throw gcRefusal('host-log-changed')
    return await fn(lease)
  } finally {
    if (typeof lease?.close === 'function') {
      try { await lease.close() } catch (error) { diag?.('subagent gc: write lease close failed: ' + String(error)) }
    }
  }
}

// A second accepted message/turn, even one completed before the receipt could
// be recorded, must never be mistaken for the plugin's original activation.
async function hasOnlyOriginalTurn(lease, messageId) {
  if (typeof lease.read !== 'function' || lease.inheritedEventCount !== 0) return false
  const { events } = await lease.read()
  if (!Array.isArray(events)) return false
  let deliveries = 0
  let starts = 0
  let ends = 0
  for (const { type, data } of events) {
    if (type === 'agent/inbox/spliced') {
      if (!Array.isArray(data?.inserted)) return false
      for (const message of data.inserted) {
        if (message?.id !== messageId || ++deliveries > 1) return false
      }
    } else if (type === 'user/message' && data?.source?.kind !== 'runtime-context' && data?.id !== messageId) {
      return false
    } else if (type === 'turn/start') starts++
    else if (type === 'turn/end') ends++
  }
  return deliveries === 1 && starts === 1 && ends === 1
}

async function assertCurrentLog(candidate) {
  const location = sessionLocation(candidate.sessionsRoot, candidate.dir, candidate.sessionId)
  const log = await latestSessionLog(candidate.dir).catch(() => null)
  if (!location || location.wsDir !== candidate.wsDir || location.sid !== candidate.sid || !log ||
      !samePath(log.file, candidate.file) || log.fingerprint !== candidate.fingerprint) throw gcRefusal('log-changed')
}

/** Persist only terminal identity and its physical generation, never prompts or results. */
export async function recordCompletedSubagent(opts) {
  const { sessionsRoot, backupRoot, persistence, childId, parentSession, messageId, canRecycle, diag } = opts
  if (!isSessionId(childId) || typeof parentSession !== 'string' || !parentSession || typeof messageId !== 'string' || !messageId ||
      typeof persistence?.stat !== 'function' || typeof persistence?.open !== 'function') return null
  try {
    const snapshot = await persistence.stat(childId, { signal: AbortSignal.timeout(10000) })
    if (!snapshot?.location?.path) return null
    const dir = path.dirname(snapshot.location.path)
    const location = sessionLocation(sessionsRoot, dir, childId)
    if (!location) return null
    const log = await latestSessionLog(dir)
    if (!log) return null
    const candidate = { ...location, ...log, parentSession, mode: 'continuable' }
    return await withSessionWriteLease(persistence, candidate, async (lease) => {
      if (!await hasOnlyOriginalTurn(lease, messageId)) return null
      await assertCurrentLog(candidate)
      const proof = { version: 1, id: childId, parent: parentSession, workspace: location.wsDir,
        log: path.basename(log.file), fingerprint: log.fingerprint }
      const raw = await readFile(log.file)
      const head = parseSessionHead(log.file.endsWith('.zstd') ? decodeZstdFramesHead(raw) : raw.toString('utf8'))
      const verdict = isPluginOneShotSubagent(head, { ...opts, ...candidate, keepMs: 0, proof })
      if (verdict.mode !== 'continuable' || !verdict.hit || canRecycle?.() === false) return null
      await atomicReplace(proofPath(backupRoot, childId), JSON.stringify(proof), undefined, {
        preserveOnFailure: false,
        beforeRename: async () => {
          await assertCurrentLog(candidate)
          if (canRecycle?.() === false) throw gcRefusal('disabled')
        },
      })
      return { ...candidate, label: verdict.label }
    }, diag)
  } catch (error) {
    diag?.('subagent gc: terminal identity not recorded: ' + error.message)
    return null
  }
}

/** 目标路径是否已存在。 */
async function exists(p) {
  try { await access(p); return true } catch (e) { return false }
}

/**
 * 把候选会话移动到备份目录(可回滚),并顺带移走对应的投影缓存文件。
 * 不做任何删除;同名冲突时跳过并记录。
 * @param {{candidates:object[],backupRoot:string,projcacheRoot?:string,apply?:boolean}} opts - 回收参数。
 * @returns {Promise<{moved:object[],skipped:object[],failed:object[],bytes:number,applied:boolean}>}
 */
export async function recycleSessions(opts = {}) {
  const apply = opts.apply === true
  const backupRoot = opts.backupRoot
  const projcacheRoot = opts.projcacheRoot || ''
  const out = { moved: [], skipped: [], failed: [], bytes: 0, applied: apply }
  if (!backupRoot) throw new Error('recycleSessions: backupRoot required')
  for (const c of opts.candidates || []) {
    const destDir = path.join(backupRoot, c.wsDir || '_', c.sid)
    try {
      if (await exists(destDir)) { out.skipped.push({ sid: c.sid, reason: 'backup-exists' }); continue }
      if (!apply) { out.moved.push({ sid: c.sid, label: c.label, sizeBytes: c.sizeBytes, to: destDir, dryRun: true }); out.bytes += c.sizeBytes; continue }
      const guardedRename = async (from, to) => {
        const move = async () => {
          if (opts.canRecycle?.() === false) throw gcRefusal('disabled')
          await mkdir(path.dirname(to), { recursive: true })
          if (await exists(to)) throw gcRefusal('backup-exists')
          await assertCurrentLog(c)
          if (opts.canRecycle?.() === false) throw gcRefusal('disabled')
          await (opts.rename || rename)(from, to)
        }
        if (c.mode === 'one-shot') return move()
        if (c.mode !== 'continuable') throw gcRefusal('unknown-mode')
        return withSessionWriteLease(opts.persistence, c, async () => {
          const proof = await readProof(backupRoot, c.sessionId)
          if (!matchesTerminalProof(proof, c)) throw gcRefusal('terminal-proof-changed')
          return move()
        }, opts.diag)
      }
      // Every retry takes a fresh lease and revalidates the original scan.
      await retryRename(c.dir, destDir, { fs: { rename: guardedRename }, delays: [0, 250, 800, 2000], sleep: opts.sleep })
      out.moved.push({ sid: c.sid, label: c.label, sizeBytes: c.sizeBytes, to: destDir })
      out.bytes += c.sizeBytes
      if (c.mode === 'continuable') await rm(proofPath(backupRoot, c.sessionId), { force: true }).catch(() => {})
      if (projcacheRoot) {
        // 2026-09-24 修复:真实存储是 <sid>.json(storages/session_projcache/sessions/),
        // 旧写法拼 <sid> 无扩展名 ⇒ existsSync 恒 false,投影缓存回收从未生效。
        for (const cacheName of [c.sid + '.json', c.sid]) {
          const cacheFile = path.join(projcacheRoot, cacheName)
          if (!(await exists(cacheFile))) continue
          const cacheDest = path.join(backupRoot, '_projcache', cacheName)
          await mkdir(path.dirname(cacheDest), { recursive: true })
          await rename(cacheFile, cacheDest).catch(() => {})
          break
        }
      }
    } catch (e) {
      if (e?.gcRefusal) out.skipped.push({ sid: c.sid, reason: e.message })
      else out.failed.push({ sid: c.sid, error: e && e.message ? e.message : String(e) })
    }
  }
  return out
}


/**
 * 从活存储的父会话文件里剔除「已不存在的子代理」目录条目。
 *
 * 背景(2026-09-24 实测):前端「子代理不可用」的唯一数据源是父会话投影
 * `.record.rows.subagentCatalog.val.head.values[].childId`。会话目录被搬走后,
 * 该数组仍保留 childId ⇒ dsh-subagent 观测失败后返回
 * `{kind:'diagnostic', reason:'unavailable'}`,前端即显示为不可用条目。
 * 搬移会话目录时必须同步剔除这里,否则每次回收都在制造幽灵。
 *
 * 边界:
 *   - 只改 subagentCatalog 数组,其余键原样带回(整对象 JSON 读改写);
 *   - 只剔 `removedIds` 里明确给出的 id,且该 id 必须「已不在磁盘」;
 *   - 写前备份到 backupRoot/_catalog-purge/<ts>/,失败只记录不抛错;
 *   - 幂等:无可剔条目则完全不写盘。
 *
 * @param {{liveDir:string,removedIds:Iterable<string>,onDiskIds?:Iterable<string>,backupRoot?:string,apply?:boolean,now?:Date}} opts - 参数。
 * @returns {Promise<{scanned:number,files:number,purged:number,written:number,backupDir:string,failed:object[]}>}
 */
export async function purgeSubagentCatalog(opts = {}) {
  const out = { scanned: 0, files: 0, purged: 0, written: 0, backupDir: '', failed: [] }
  if (opts.storageRoot) {
    let domains
    try { domains = await readdir(opts.storageRoot, { withFileTypes: true }) } catch (e) {
      out.failed.push({ error: 'storage domains: ' + e.message }); return out
    }
    for (const domain of domains) {
      if (!domain.isDirectory() || !/^session_projcache(?:_|$)/.test(domain.name)) continue
      const result = await purgeSubagentCatalog({ ...opts, storageRoot: null,
        liveDir: path.join(opts.storageRoot, domain.name, 'sessions'),
        backupRoot: path.join(opts.backupRoot || opts.storageRoot, '_catalog-domains', domain.name),
      })
      for (const key of ['scanned', 'files', 'purged', 'written']) out[key] += result[key]
      out.failed.push(...result.failed)
    }
    if (Array.from(opts.removedIds || []).length && !out.purged && typeof opts.diag === 'function') {
      try { opts.diag('subagent gc: no catalog match in projection cache domains') } catch (_) {}
    }
    return out
  }
  const liveDir = opts.liveDir
  if (!liveDir) { out.failed.push({ error: 'liveDir required' }); return out }
  const apply = opts.apply === true
  const removed = new Set()
  for (const id of opts.removedIds || []) if (id) removed.add(String(id))
  if (!removed.size) return out
  const onDisk = new Set()
  for (const id of opts.onDiskIds || []) if (id) onDisk.add(String(id))
  let names = []
  try { names = await readdir(liveDir) } catch (e) { out.failed.push({ error: 'readdir: ' + e.message }); return out }
  const targets = []
  for (const name of names) {
    if (!/\.json$/i.test(name)) continue
    const file = path.join(liveDir, name)
    out.scanned++
    let txt = ''
    try { txt = await readFile(file, 'utf8') } catch (e) { continue }
    let any = false
    for (const id of removed) { if (txt.includes(id)) { any = true; break } }
    if (!any) continue
    let doc = null
    try { doc = JSON.parse(txt) } catch (e) { out.failed.push({ file: name, error: 'json' }); continue }
    const cat = doc && doc.record && doc.record.rows && doc.record.rows.subagentCatalog
    const arr = cat && cat.val && cat.val.head && Array.isArray(cat.val.head.values) ? cat.val.head.values : null
    if (!arr) continue
    const kept = arr.filter((row) => {
      const cid = row && row.childId ? String(row.childId) : ''
      if (!cid || !removed.has(cid)) return true
      return onDisk.has(cid) // 磁盘上还在的保守保留
    })
    if (kept.length === arr.length) continue
    out.files++
    out.purged += arr.length - kept.length
    targets.push({ file, name, doc, arr, kept, removedCount: arr.length - kept.length })
  }
  if (!targets.length) return out
  if (!apply) { out.written = 0; return out }
  // 备份后写
  const ts = (opts.now instanceof Date ? opts.now : new Date()).toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const backupDir = path.join(opts.backupRoot || path.join(liveDir, '_catalog-purge'), ts)
  try { await mkdir(backupDir, { recursive: true }) } catch (e) { }
  out.backupDir = backupDir
  for (const t of targets) {
    try {
      const bak = path.join(backupDir, t.name)
      try { await writeFile(bak, await readFile(t.file)) } catch (e) { }
      t.arr.length = 0
      for (const row of t.kept) t.arr.push(row)
      const outTxt = JSON.stringify(t.doc)
      const tmp = t.file + '.purge-tmp'
      await writeFile(tmp, outTxt, 'utf8')
      await rename(tmp, t.file)
      out.written++
    } catch (e) {
      out.failed.push({ file: t.name, error: e && e.message ? e.message : String(e) })
    }
  }
  return out
}
