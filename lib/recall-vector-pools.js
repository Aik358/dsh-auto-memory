/**
 * recall-vector-pools —— C2(384d) / C3(1024d) 独立向量池与持久化缓存。
 *
 * 纪律:
 * - 两池维度严格隔离, 绝不跨池做点积; scorePool 查询维度不符直接 throw Error('dimension-mismatch')。
 * - 内存与磁盘只存 chunkId/itemId/hash/向量/必要元数据, 绝不存正文 text / embedText。
 * - putVectors 校验维度、全分量 Number.isFinite、L2 范数在 [0.95, 1.05]; 脏向量整行拒绝。
 * - 落盘按 hash(itemId)%32 分 32 桶; .rvi 页带 sha256 尾校验 + manifest 文件 sha256/长度双校验;
 *   写入走 tmp -> fsync -> rename, manifest 最后原子替换; 损坏/缺失页跳过计 corruptPages, 绝不 throw。
 */
import fs from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'

export const POOL_DIMENSIONS = Object.freeze({ c2: 384, c3: 1024 })

const DEFAULT_EMBEDDER_IDS = Object.freeze({
  c2: 'multilingual-e5-small-q8-recall-v1',
  c3: 'bge-m3-onnx-int8-recall-v1',
})

const PAGE_COUNT = 32
const HEADER_BYTES = 20
const CHECKSUM_BYTES = 32
const CACHE_SOFT_CAP_BYTES = 64 * 1024 * 1024
const NORM_MIN = 0.95
const NORM_MAX = 1.05

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest()
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function pageIndexOf(itemId) {
  const s = String(itemId)
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0
  return Math.abs(h) % PAGE_COUNT
}

function pageKeyOf(itemId) {
  return 'p' + String(pageIndexOf(itemId)).padStart(2, '0')
}

function normOf(vec) {
  let sum = 0
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]
    if (!Number.isFinite(v)) return NaN
    sum += v * v
  }
  return Math.sqrt(sum)
}

export function createRecallVectorPools({ cacheDir = null, embedderIds } = {}) {
  const mergedIds = { ...DEFAULT_EMBEDDER_IDS, ...(embedderIds || {}) }
  const pools = {}
  for (const name of ['c2', 'c3']) {
    pools[name] = {
      name,
      dimension: POOL_DIMENSIONS[name],
      embedderId: String(mergedIds[name]),
      modelRevision: String((embedderIds && embedderIds[name + 'Revision']) || (embedderIds && embedderIds[name]) || DEFAULT_EMBEDDER_IDS[name]),
      vectors: new Map(),
      itemToChunks: new Map(),
      dirtyBuckets: new Set(),
      generation: 0,
    }
  }

  function assertPool(poolName) {
    if (poolName !== 'c2' && poolName !== 'c3') throw new Error('unknown-pool: ' + String(poolName))
    return pools[poolName]
  }

  function poolPaths(poolName) {
    const root = path.join(String(cacheDir), poolName)
    return { root, pagesDir: path.join(root, 'pages'), manifestPath: path.join(root, 'manifest.json') }
  }

  function indexChunk(pool, meta, vec) {
    const prev = pool.vectors.get(meta.chunkId)
    if (prev && prev.itemId !== meta.itemId) {
      const oldSet = pool.itemToChunks.get(prev.itemId)
      if (oldSet) {
        oldSet.delete(meta.chunkId)
        if (oldSet.size === 0) pool.itemToChunks.delete(prev.itemId)
      }
    }
    pool.vectors.set(meta.chunkId, {
      vector: vec,
      itemId: meta.itemId,
      parentId: meta.parentId ?? null,
      sourceId: meta.sourceId ?? null,
      contentHash: meta.contentHash ?? null,
      chunkIndex: Number.isFinite(meta.chunkIndex) ? meta.chunkIndex : 0,
      semanticTruncated: Boolean(meta.semanticTruncated),
    })
    let set = pool.itemToChunks.get(meta.itemId)
    if (!set) {
      set = new Set()
      pool.itemToChunks.set(meta.itemId, set)
    }
    set.add(meta.chunkId)
  }

  function removeChunkById(pool, chunkId) {
    const prev = pool.vectors.get(chunkId)
    if (!prev) return false
    pool.vectors.delete(chunkId)
    const set = pool.itemToChunks.get(prev.itemId)
    if (set) {
      set.delete(chunkId)
      if (set.size === 0) pool.itemToChunks.delete(prev.itemId)
    }
    return true
  }

  function validateRow(pool, row) {
    if (!row || typeof row !== 'object') return { ok: false, reason: 'row-not-object' }
    if (typeof row.chunkId !== 'string' || !row.chunkId) return { ok: false, reason: 'missing-chunkId' }
    if (typeof row.itemId !== 'string' || !row.itemId) return { ok: false, reason: 'missing-itemId' }
    const vec = row.vector
    if (!vec || typeof vec.length !== 'number') return { ok: false, reason: 'missing-vector' }
    if (vec.length !== pool.dimension) {
      return { ok: false, reason: 'dimension-mismatch: expected ' + pool.dimension + ', got ' + vec.length }
    }
    const copy = new Float32Array(pool.dimension)
    for (let i = 0; i < pool.dimension; i++) {
      const v = vec[i]
      if (!Number.isFinite(v)) return { ok: false, reason: 'non-finite-component' }
      copy[i] = v
    }
    const norm = normOf(copy)
    if (!Number.isFinite(norm) || norm < NORM_MIN || norm > NORM_MAX) {
      return { ok: false, reason: 'norm-out-of-range: ' + String(norm) }
    }
    const existing = pool.vectors.get(row.chunkId)
    if (existing && row.contentHash != null && existing.contentHash != null && row.contentHash !== existing.contentHash) {
      return { ok: false, reason: 'chunk-id-conflict: ' + row.chunkId }
    }
    return { ok: true, copy }
  }

  function dimensionOf(poolName) {
    return assertPool(poolName).dimension
  }

  function hasFresh(poolName, chunkId) {
    const pool = assertPool(poolName)
    return pool.vectors.has(chunkId)
  }

  function getVector(poolName, chunkId) {
    const pool = assertPool(poolName)
    const entry = pool.vectors.get(chunkId)
    return entry ? entry.vector : undefined
  }

  function putVectors(poolName, rows) {
    const pool = assertPool(poolName)
    const list = Array.isArray(rows) ? rows : []
    let inserted = 0
    let rejected = Array.isArray(rows) ? 0 : 1
    const reasons = Array.isArray(rows) ? [] : ['rows-not-array']
    for (const row of list) {
      const check = validateRow(pool, row)
      if (!check.ok) {
        rejected++
        reasons.push(check.reason)
        continue
      }
      const prev = pool.vectors.get(row.chunkId)
      indexChunk(pool, row, check.copy)
      pool.dirtyBuckets.add(pageIndexOf(row.itemId))
      if (prev && prev.itemId !== row.itemId) pool.dirtyBuckets.add(pageIndexOf(prev.itemId))
      inserted++
    }
    return { inserted, rejected, reasons }
  }

  function replaceItemChunks(poolName, itemId, rows) {
    const pool = assertPool(poolName)
    if (!Array.isArray(rows)) return { removedOld: 0, added: 0, rejected: 0, error: 'rows-not-array' }
    for (const r of rows) {
      if (!r || r.itemId !== itemId) {
        return { removedOld: 0, added: 0, rejected: rows.length || 1, error: 'item-id-mismatch' }
      }
    }
    let removedOld = 0
    const oldSet = pool.itemToChunks.get(itemId)
    if (oldSet) {
      for (const cid of Array.from(oldSet)) {
        if (removeChunkById(pool, cid)) removedOld++
      }
      pool.itemToChunks.delete(itemId)
    }
    pool.dirtyBuckets.add(pageIndexOf(itemId))
    const res = putVectors(poolName, rows)
    return { removedOld, added: res.inserted, rejected: res.rejected, reasons: res.reasons }
  }

  function scorePool(poolName, queryVector, options = null) {
    const pool = assertPool(poolName)
    if (!queryVector || typeof queryVector.length !== 'number' || queryVector.length !== pool.dimension) {
      throw new Error('dimension-mismatch')
    }
    const allowChunkIds = options && options.allowChunkIds instanceof Set ? options.allowChunkIds : null
    const q = queryVector
    const dim = pool.dimension
    const bestByItem = new Map()
    for (const [chunkIdKey, entry] of pool.vectors.entries()) {
      // Current-catalog chunk allowlist: deleted items and stale content versions never contribute ghost scores.
      if (allowChunkIds && !allowChunkIds.has(chunkIdKey)) continue
      const v = entry.vector
      let dot = 0
      for (let i = 0; i < dim; i++) dot += q[i] * v[i]
      const cur = bestByItem.get(entry.itemId)
      if (!cur) {
        bestByItem.set(entry.itemId, {
          score: dot,
          bestChunkIndex: entry.chunkIndex,
          semanticTruncated: entry.semanticTruncated,
          coveredChunks: 1,
        })
      } else {
        cur.coveredChunks += 1
        if (dot > cur.score) {
          cur.score = dot
          cur.bestChunkIndex = entry.chunkIndex
          cur.semanticTruncated = entry.semanticTruncated
        }
      }
    }
    return bestByItem
  }

  function coverageOf(poolName, expectedChunkIds) {
    const pool = assertPool(poolName)
    const uniq = new Set(Array.isArray(expectedChunkIds) ? expectedChunkIds : [])
    let embedded = 0
    for (const cid of uniq) {
      if (pool.vectors.has(cid)) embedded++
    }
    const total = uniq.size
    const missing = total - embedded
    return { total, embedded, missing, percent: total ? embedded / total : 1 }
  }

  function buildPageBuffer(pool, rows) {
    const sorted = rows.slice().sort((a, b) => {
      const ia = String(a[0])
      const ib = String(b[0])
      return ia < ib ? -1 : ia > ib ? 1 : 0
    })
    const metas = sorted.map(([, e]) => ({
      chunkId: e.chunkId,
      itemId: e.itemId,
      parentId: e.parentId,
      sourceId: e.sourceId,
      contentHash: e.contentHash,
      chunkIndex: e.chunkIndex,
      semanticTruncated: e.semanticTruncated,
    }))
    // 确保 chunkId 写入元数据但不改变字段白名单语义
    const metaList = sorted.map(([cid, e]) => ({
      chunkId: cid,
      itemId: e.itemId,
      parentId: e.parentId,
      sourceId: e.sourceId,
      contentHash: e.contentHash,
      chunkIndex: e.chunkIndex,
      semanticTruncated: e.semanticTruncated,
    }))
    void metas
    const metaJson = Buffer.from(JSON.stringify(metaList), 'utf8')
    const rowCount = sorted.length
    const vecBytes = rowCount * pool.dimension * 4
    const bodyLen = HEADER_BYTES + metaJson.length + vecBytes
    const totalLen = bodyLen + CHECKSUM_BYTES
    const buf = Buffer.alloc(totalLen)
    buf.write('RVI1', 0, 'ascii')
    buf.writeUInt32LE(1, 4)
    buf.writeUInt32LE(pool.dimension, 8)
    buf.writeUInt32LE(rowCount, 12)
    buf.writeUInt32LE(metaJson.length, 16)
    metaJson.copy(buf, HEADER_BYTES)
    let off = HEADER_BYTES + metaJson.length
    for (const [, e] of sorted) {
      for (let i = 0; i < pool.dimension; i++) {
        buf.writeFloatLE(e.vector[i], off)
        off += 4
      }
    }
    sha256Buf(buf.subarray(0, bodyLen)).copy(buf, bodyLen)
    return buf
  }

  async function writeFileAtomic(targetPath, buf) {
    const dir = path.dirname(targetPath)
    const tmpPath = path.join(dir, '.tmp-' + path.basename(targetPath) + '-' + process.pid + '-' + randomBytes(6).toString('hex'))
    let handle = null
    try {
      handle = await fs.open(tmpPath, 'w')
      await handle.write(buf, 0, buf.length, 0)
      await handle.sync()
      await handle.close()
      handle = null
      await fs.rename(tmpPath, targetPath)
    } finally {
      if (handle) {
        try { await handle.close() } catch {}
      }
      try { await fs.unlink(tmpPath) } catch {}
    }
  }

  async function readManifestSafe(manifestPath) {
    try {
      const raw = await fs.readFile(manifestPath, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  async function saveOnePool(pool) {
    const report = { poolName: pool.name, writtenPages: 0, capacityLimited: false, skipped: false }
    if (!cacheDir) {
      report.skipped = true
      return report
    }
    const { pagesDir, manifestPath } = poolPaths(pool.name)
    await fs.mkdir(pagesDir, { recursive: true })

    const oldManifest = await readManifestSafe(manifestPath)
    const oldPages = new Map()
    if (oldManifest && Array.isArray(oldManifest.pages)) {
      for (const p of oldManifest.pages) {
        if (p && typeof p.pageKey === 'string' && typeof p.file === 'string') oldPages.set(p.pageKey, p)
      }
    }

    const bucketRows = new Map()
    for (const entry of pool.vectors.entries()) {
      const [chunkId, meta] = entry
      const pKey = pageKeyOf(meta.itemId)
      let arr = bucketRows.get(pKey)
      if (!arr) { arr = []; bucketRows.set(pKey, arr) }
      arr.push([chunkId, meta])
    }

    const dirtyKeys = new Set()
    for (const b of pool.dirtyBuckets) dirtyKeys.add('p' + String(b).padStart(2, '0'))

    const manifestCompatible = oldManifest && oldManifest.embedderId === pool.embedderId && oldManifest.dimension === pool.dimension
    if (pool.vectors.size === 0 && !oldManifest) {
      report.skipped = true
      return report
    }
    if (dirtyKeys.size === 0 && manifestCompatible) {
      report.skipped = true
      return report
    }

    const nextPagesMap = new Map()
    let estimatedBytes = 0
    for (const [k, p] of oldPages.entries()) {
      if (!dirtyKeys.has(k) && Number.isFinite(p.byteLength)) {
        nextPagesMap.set(k, p)
        estimatedBytes += p.byteLength
      }
    }

    const allTargetKeys = Array.from(new Set([...dirtyKeys])) .sort()
    for (const pKey of allTargetKeys) {
      const rows = bucketRows.get(pKey) || []
      if (rows.length === 0) {
        nextPagesMap.delete(pKey)
        continue
      }
      const pageBuf = buildPageBuffer(pool, rows)
      if (estimatedBytes + pageBuf.length > CACHE_SOFT_CAP_BYTES) {
        report.capacityLimited = true
        if (oldPages.has(pKey)) nextPagesMap.set(pKey, oldPages.get(pKey))
        continue
      }
      const digestHex = sha256Hex(pageBuf)
      const fileName = pKey + '-' + digestHex.slice(0, 8) + '.rvi'
      await writeFileAtomic(path.join(pagesDir, fileName), pageBuf)
      nextPagesMap.set(pKey, {
        pageKey: pKey,
        file: fileName,
        sha256: digestHex,
        byteLength: pageBuf.length,
        itemCount: new Set(rows.map(([, m]) => m.itemId)).size,
      })
      estimatedBytes += pageBuf.length
      report.writtenPages++
      pool.dirtyBuckets.delete(Number(pKey.slice(1)))
    }

    pool.generation = Math.max(pool.generation, oldManifest && Number.isFinite(oldManifest.generation) ? oldManifest.generation : 0) + 1
    const manifest = {
      schemaVersion: 1,
      poolName: pool.name,
      embedderId: pool.embedderId,
      modelRevision: pool.modelRevision,
      dimension: pool.dimension,
      generation: pool.generation,
      updatedAt: new Date().toISOString(),
      pages: Array.from(nextPagesMap.values()).sort((a, b) => (a.pageKey < b.pageKey ? -1 : a.pageKey > b.pageKey ? 1 : 0)),
    }
    await writeFileAtomic(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'))

    // 重读 manifest 后仅清理本池 pages/ 下不再被引用的 .rvi 文件
    const confirmed = (await readManifestSafe(manifestPath)) || manifest
    const referenced = new Set((confirmed.pages || []).map((p) => p.file))
    try {
      const files = await fs.readdir(pagesDir)
      for (const f of files) {
        if (!f.endsWith('.rvi') || referenced.has(f)) continue
        try { await fs.unlink(path.join(pagesDir, f)) } catch {}
      }
    } catch {}
    report.totalBytes = estimatedBytes
    return report
  }

  async function saveToDisk() {
    if (!cacheDir) {
      api.lastSaveReport = { ok: true, skipped: true, pools: {} }
      return { ok: true, skipped: true }
    }
    const c2 = await saveOnePool(pools.c2)
    const c3 = await saveOnePool(pools.c3)
    api.lastSaveReport = {
      writtenPages: c2.writtenPages + c3.writtenPages,
      capacityLimited: Boolean(c2.capacityLimited || c3.capacityLimited),
      pools: { c2, c3 },
    }
    return { ok: true, skipped: Boolean(c2.skipped && c3.skipped) }
  }

  function decodePage(pool, buf, manifestEntry) {
    if (!Buffer.isBuffer(buf)) return { ok: false, reason: 'not-buffer' }
    if (Number.isFinite(manifestEntry.byteLength) && buf.length !== manifestEntry.byteLength) {
      return { ok: false, reason: 'byte-length-mismatch' }
    }
    if (typeof manifestEntry.sha256 === 'string' && manifestEntry.sha256 && sha256Hex(buf) !== manifestEntry.sha256) {
      return { ok: false, reason: 'manifest-sha256-mismatch' }
    }
    if (buf.length < HEADER_BYTES + CHECKSUM_BYTES) return { ok: false, reason: 'file-too-short' }
    if (buf.subarray(0, 4).toString('ascii') !== 'RVI1') return { ok: false, reason: 'bad-magic' }
    const version = buf.readUInt32LE(4)
    const dimension = buf.readUInt32LE(8)
    const rowCount = buf.readUInt32LE(12)
    const metaByteLength = buf.readUInt32LE(16)
    if (version !== 1 || dimension !== pool.dimension) return { ok: false, reason: 'header-version-or-dim' }
    const expectedLen = HEADER_BYTES + metaByteLength + rowCount * pool.dimension * 4 + CHECKSUM_BYTES
    if (buf.length !== expectedLen) return { ok: false, reason: 'payload-length-mismatch' }
    const bodyEnd = buf.length - CHECKSUM_BYTES
    const expectedSum = sha256Buf(buf.subarray(0, bodyEnd))
    if (!buf.subarray(bodyEnd).equals(expectedSum)) return { ok: false, reason: 'checksum-mismatch' }

    let metas
    try {
      metas = JSON.parse(buf.subarray(HEADER_BYTES, HEADER_BYTES + metaByteLength).toString('utf8'))
    } catch {
      return { ok: false, reason: 'meta-json-invalid' }
    }
    if (!Array.isArray(metas) || metas.length !== rowCount) return { ok: false, reason: 'meta-count-mismatch' }

    const decoded = []
    let off = HEADER_BYTES + metaByteLength
    for (let r = 0; r < rowCount; r++) {
      const m = metas[r]
      if (!m || typeof m !== 'object' || typeof m.chunkId !== 'string' || !m.chunkId || typeof m.itemId !== 'string' || !m.itemId) {
        return { ok: false, reason: 'meta-row-invalid' }
      }
      const vec = new Float32Array(pool.dimension)
      for (let i = 0; i < pool.dimension; i++) {
        const f = buf.readFloatLE(off)
        off += 4
        if (!Number.isFinite(f)) return { ok: false, reason: 'vector-non-finite' }
        vec[i] = f
      }
      decoded.push([{
        chunkId: m.chunkId,
        itemId: m.itemId,
        parentId: m.parentId ?? null,
        sourceId: m.sourceId ?? null,
        contentHash: m.contentHash ?? null,
        chunkIndex: Number.isFinite(m.chunkIndex) ? m.chunkIndex : 0,
        semanticTruncated: Boolean(m.semanticTruncated),
      }, vec])
    }
    return { ok: true, decoded }
  }

  async function loadOnePool(pool) {
    const stats = { loadedPages: 0, corruptPages: 0, loadedVectors: 0, reason: null }
    if (!cacheDir) return stats
    const { pagesDir, manifestPath } = poolPaths(pool.name)
    let raw
    try {
      raw = await fs.readFile(manifestPath, 'utf8')
    } catch {
      return stats
    }
    let manifest
    try {
      manifest = JSON.parse(raw)
    } catch {
      stats.corruptPages += 1
      stats.reason = 'manifest-corrupt'
      return stats
    }
    if (
      !manifest ||
      manifest.poolName !== pool.name ||
      manifest.dimension !== pool.dimension ||
      manifest.embedderId !== pool.embedderId ||
      (manifest.modelRevision !== undefined && manifest.modelRevision !== pool.modelRevision)
    ) {
      stats.reason = 'model-revision-mismatch'
      return stats
    }
    if (!Array.isArray(manifest.pages)) return stats
    if (Number.isFinite(manifest.generation)) pool.generation = Math.max(pool.generation, manifest.generation)

    for (const entry of manifest.pages) {
      if (!entry || typeof entry.file !== 'string' || !entry.file.endsWith('.rvi') || entry.file.includes('/') || entry.file.includes('\\') || entry.file.includes('..')) {
        stats.corruptPages++
        continue
      }
      let buf
      try {
        buf = await fs.readFile(path.join(pagesDir, entry.file))
      } catch {
        stats.corruptPages++
        continue
      }
      const decoded = decodePage(pool, buf, entry)
      if (!decoded.ok) {
        stats.corruptPages++
        continue
      }
      for (const [meta, vec] of decoded.decoded) indexChunk(pool, meta, vec)
      stats.loadedPages++
      stats.loadedVectors += decoded.decoded.length
    }
    return stats
  }

  async function loadFromDisk() {
    if (!cacheDir) return { loadedPages: 0, corruptPages: 0, loadedVectors: 0 }
    const c2 = await loadOnePool(pools.c2)
    const c3 = await loadOnePool(pools.c3)
    api.lastLoadReport = { pools: { c2, c3 } }
    const out = {
      loadedPages: c2.loadedPages + c3.loadedPages,
      corruptPages: c2.corruptPages + c3.corruptPages,
      loadedVectors: c2.loadedVectors + c3.loadedVectors,
    }
    const reason = c2.reason || c3.reason
    if (reason) out.reason = reason
    return out
  }

  const api = {
    cacheDir,
    embedderIds: mergedIds,
    lastSaveReport: null,
    lastLoadReport: null,
    dimensionOf,
    hasFresh,
    getVector,
    putVectors,
    replaceItemChunks,
    scorePool,
    coverageOf,
    saveToDisk,
    loadFromDisk,
  }
  return api
}