#!/usr/bin/env node
/**
 * lib/event-store-backup.js —— 独立、原子、防并发污染的事件库快照 / 回滚模块。
 *
 * 设计目标：
 *   - 备份目录与命名兼容 event-regroup-apply.js：`<dirname(storePath)>/.event-store-backups/event-store.<ts>.<tag>.json`；
 *   - 回滚前校验备份原 sha（幂等 alreadyApplied）与 opts.expectedPostHash（并发写保护，默认拒绝覆盖）；
 *   - 真正恢复时先把当前文件再备份一份，再写同目录 .tmp 后 rename 原子替换，绝不直接 copyFile 覆盖；
 *   - 同进程内按 storePath 串行执行回滚（Promise 链），避免并发回滚交错。
 */

import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile, mkdir, readdir, rename, unlink, stat } from 'node:fs/promises'
import path from 'node:path'
import { BACKUP_DIRNAME, MAX_BACKUPS } from './event-regroup-apply.js'

export { BACKUP_DIRNAME, MAX_BACKUPS }

/** @type {Map<string, Promise<unknown>>} 按规范化 storePath 串行化回滚操作 */
const _rollbackChains = new Map()

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function backupDirOf(storePath) {
  return path.join(path.dirname(path.resolve(String(storePath))), BACKUP_DIRNAME)
}

function safeLabelPart(label) {
  const s = String(label == null ? '' : label).trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return s.slice(0, 40) || 'snapshot'
}

async function writeSnapshotInternal(storePath, label) {
  let buf
  try {
    buf = await readFile(storePath)
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, code: 'store-not-exist', error: 'storePath 不存在，无法快照: ' + storePath }
    throw e
  }
  const dir = backupDirOf(storePath)
  await mkdir(dir, { recursive: true })
  const name = 'event-store.' + Date.now() + '.' + safeLabelPart(label) + '-' + randomBytes(3).toString('hex') + '.json'
  const backupPath = path.join(dir, name)
  await writeFile(backupPath, buf)

  // 裁剪旧快照（文件名前缀为毫秒时间戳，字典序即时间序）
  try {
    const names = (await readdir(dir)).filter((n) => /^event-store\..+\.json$/i.test(n)).sort()
    if (names.length > MAX_BACKUPS) {
      for (const old of names.slice(0, names.length - MAX_BACKUPS)) {
        try { await unlink(path.join(dir, old)) } catch (_) {}
      }
    }
  } catch (_) {}

  return { ok: true, backupPath, sha256: sha256Hex(buf), bytes: buf.length }
}

/**
 * 写盘前把 storePath 复制到备份目录。
 * @param {string} storePath 事件库 JSON 文件路径
 * @param {string} [label='snapshot'] 备份标签（会清洗后放进文件名）
 * @returns {Promise<{ok:boolean, backupPath?:string, sha256?:string, bytes?:number, code?:string, error?:string}>}
 */
export async function snapshotStorePre(storePath, label = 'snapshot') {
  const sp = String(storePath || '').trim()
  if (!sp) return { ok: false, code: 'no-store-path', error: '缺少 storePath' }
  try {
    return await writeSnapshotInternal(path.resolve(sp), label)
  } catch (e) {
    return { ok: false, code: 'snapshot-failed', error: String((e && e.message) || e).slice(0, 200) }
  }
}

async function rollbackInner(storePath, backupPath, opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  let backupBuf
  try {
    backupBuf = await readFile(backupPath)
  } catch (e) {
    return { ok: false, code: 'backup-read-failed', error: String((e && e.message) || e).slice(0, 200) }
  }
  const backupSha = sha256Hex(backupBuf)

  let curBuf = null
  try {
    curBuf = await readFile(storePath)
  } catch (e) {
    if (!e || e.code !== 'ENOENT') return { ok: false, code: 'store-read-failed', error: String((e && e.message) || e).slice(0, 200) }
  }
  const currentHash = curBuf ? sha256Hex(curBuf) : null

  // ① 当前内容已与备份一致 ⇒ 幂等返回，不重复写盘
  if (currentHash && currentHash === backupSha) {
    return { ok: true, alreadyApplied: true, sha256: currentHash, restored: storePath, from: backupPath }
  }

  // ② 并发污染检测：指定了 expectedPostHash 时，当前 sha 必须等于它才允许恢复
  const expectedPostHash = o.expectedPostHash != null && String(o.expectedPostHash).trim() !== ''
    ? String(o.expectedPostHash).trim().toLowerCase()
    : null
  if (expectedPostHash && currentHash !== expectedPostHash && o.force !== true) {
    return { ok: false, code: 'concurrent-modification-detected', currentHash, expectedHash: o.expectedPostHash }
  }

  // ③ 执行恢复前先备份当前文件（有当前文件时）
  let preRollbackSnapshot = null
  if (curBuf) {
    preRollbackSnapshot = await writeSnapshotInternal(storePath, 'before-rollback')
    if (!preRollbackSnapshot || !preRollbackSnapshot.ok) {
      return { ok: false, code: 'pre-rollback-backup-failed', error: '回滚前备份当前文件失败，已中止恢复' }
    }
  }

  // ④ 同目录写 .tmp 再 rename 原子替换（Windows 下若 rename 遇占用失败则清理临时文件）
  const tmpPath = storePath + '.rollback-' + process.pid + '-' + randomBytes(4).toString('hex') + '.tmp'
  try {
    await writeFile(tmpPath, backupBuf)
    await rename(tmpPath, storePath)
  } catch (e) {
    try { await unlink(tmpPath) } catch (_) {}
    return { ok: false, code: 'restore-write-failed', error: String((e && e.message) || e).slice(0, 200) }
  }

  return {
    ok: true,
    alreadyApplied: false,
    restored: storePath,
    from: backupPath,
    sha256: backupSha,
    bytes: backupBuf.length,
    safetyBackupPath: preRollbackSnapshot ? preRollbackSnapshot.backupPath : undefined,
  }
}

/**
 * 从快照原子回滚 storePath。
 * @param {string} storePath 目标事件库路径
 * @param {string} backupPath 备份文件路径（或 snapshotStorePre 返回对象，兼容传 {backupPath} / {file}）
 * @param {{expectedPostHash?:string, force?:boolean}} [opts={}]
 *   expectedPostHash：本次升级写入后的预期 sha256；不匹配且未 force 时返回 concurrent-modification-detected 且不覆盖。
 *   force：为 true 时跳过 expectedPostHash 检查（仍保留 alreadyApplied 幂等与回滚前自备份）。
 * @returns {Promise<object>}
 */
export function rollbackFromSnapshotPre(storePath, backupPath, opts = {}) {
  const sp = path.resolve(String(storePath || ''))
  const bpRaw = (backupPath && typeof backupPath === 'object')
    ? (backupPath.backupPath || backupPath.file || '')
    : backupPath
  const bp = path.resolve(String(bpRaw || ''))
  if (!String(storePath || '').trim() || !String(bpRaw || '').trim()) {
    return Promise.resolve({ ok: false, code: 'invalid-args', error: '缺 storePath 或 backupPath' })
  }
  const prev = _rollbackChains.get(sp) || Promise.resolve()
  const run = prev.catch(() => {}).then(() => rollbackInner(sp, bp, opts))
  const tail = run.catch(() => {})
  _rollbackChains.set(sp, tail)
  tail.finally(() => {
    if (_rollbackChains.get(sp) === tail) _rollbackChains.delete(sp)
  }).catch(() => {})
  return run
}

/**
 * 列出某 storePath 对应的快照目录内所有备份（供诊断使用）。
 * @param {string} storePath
 * @returns {Promise<Array<{name:string, backupPath:string, bytes:number, mtimeMs:number, sha256:string}>>} 按时间从新到旧排序
 */
export async function listBackupsPre(storePath) {
  const sp = String(storePath || '').trim()
  if (!sp) return []
  const dir = backupDirOf(path.resolve(sp))
  let names = []
  try {
    names = (await readdir(dir)).filter((n) => /\.json$/i.test(n))
  } catch (e) {
    if (e && e.code === 'ENOENT') return []
    throw e
  }
  const items = []
  for (const name of names) {
    const backupPath = path.join(dir, name)
    try {
      const [buf, st] = await Promise.all([readFile(backupPath), stat(backupPath)])
      items.push({ name, backupPath, bytes: buf.length, mtimeMs: st.mtimeMs, sha256: sha256Hex(buf) })
    } catch (_) {}
  }
  items.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name))
  return items
}

export default {
  BACKUP_DIRNAME,
  MAX_BACKUPS,
  snapshotStorePre,
  rollbackFromSnapshotPre,
  listBackupsPre,
}
