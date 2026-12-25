/**
 * recall-scheduler —— 单例式后台闲时增量嵌入调度器。
 *
 * 优先级与并发纪律:
 * - 单一串行调度泵: 前台(foreground) > C2 后台 > C3 后台;
 *   任意时刻最多 1 个嵌入批次在飞, foreground 在当前批次结束后优先于所有未执行后台批执行。
 * - 每处理完一批后 setImmediate 让出事件循环。
 * - 失败退避: item 级 itemBackoffUntil(10s/30s/60s 封顶) + 池级连续失败冷却, 杜绝失败立即无限重试。
 * - C3 派发前调 memoryCheck(): 可用内存 < 2GiB 或 workerRss >= 4.75GiB(含 >=5.0GiB) 时暂停 C3 后台,
 *   C2 后台不受影响; 条件恢复后自动继续。
 */
import { createHash } from 'node:crypto'
import { chunkForC2, chunkForC3, computeChunkId } from './recall-chunker.js'

const DEFAULT_EMBEDDER_IDS = {
  c2: 'multilingual-e5-small-q8-recall-v1',
  c3: 'bge-m3-onnx-int8-recall-v1',
}
const BATCH_ITEMS = { c2: 32, c3: 8 }
const DEFAULT_MAX_CHUNK_PER_ITEM_BATCH = { c2: 32, c3: 8 }
const BG_PAUSE_BYTES = 2 * 1024 * 1024 * 1024
const BG_RSS_LIMIT_BYTES = 4.75 * 1024 * 1024 * 1024

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function yieldLoop() {
  return new Promise((resolve) => setImmediate(resolve))
}

function normalizeVectorForPool(vector, dim) {
  if (!vector || typeof vector.length !== 'number' || vector.length !== dim) return null
  const out = new Float32Array(dim)
  let sumSq = 0
  for (let i = 0; i < dim; i++) {
    const v = Number(vector[i])
    if (!Number.isFinite(v)) return null
    out[i] = v
    sumSq += v * v
  }
  const norm = Math.sqrt(sumSq)
  if (!Number.isFinite(norm) || norm <= 1e-12) return null
  if (Math.abs(norm - 1) > 1e-4) {
    for (let i = 0; i < dim; i++) out[i] /= norm
  }
  return out
}

export function createRecallScheduler({ pools, embedder, memoryCheck = null, budgetConfig = {} } = {}) {
  if (!pools || typeof pools.replaceItemChunks !== 'function') throw new Error('scheduler-requires-pools')
  if (!embedder || typeof embedder.embedPassages !== 'function') throw new Error('scheduler-requires-embedder')

  const embedderIds = { ...DEFAULT_EMBEDDER_IDS, ...(pools.embedderIds || {}), ...((budgetConfig && budgetConfig.embedderIds) || {}) }
  const projectionVersion = (budgetConfig && budgetConfig.projectionVersion) || 'recall-proj-v1'
  const MAX_CHUNK_PER_ITEM_BATCH = {
    c2: (budgetConfig && budgetConfig.bgChunkBudget && Number.isFinite(budgetConfig.bgChunkBudget.c2) && budgetConfig.bgChunkBudget.c2 > 0) ? Math.floor(budgetConfig.bgChunkBudget.c2) : DEFAULT_MAX_CHUNK_PER_ITEM_BATCH.c2,
    c3: (budgetConfig && budgetConfig.bgChunkBudget && Number.isFinite(budgetConfig.bgChunkBudget.c3) && budgetConfig.bgChunkBudget.c3 > 0) ? Math.floor(budgetConfig.bgChunkBudget.c3) : DEFAULT_MAX_CHUNK_PER_ITEM_BATCH.c3,
  }

  const fgQueue = []
  const bgQueues = { c2: [], c3: [] }
  const queuedBgKeys = { c2: new Map(), c3: new Map() }
  const itemBackoffUntil = new Map()
  const itemFailCounts = new Map()
  const poolFailCounts = { c2: 0, c3: 0 }
  const poolBackoffUntil = { c2: 0, c3: 0 }

  let running = false
  let bgPaused = false
  let disposed = false
  let inFlightBackground = false
  let c3PausedReason = null
  let resumeTimer = null
  const stats = { embeddedBatches: 0, failedBatches: 0, embeddedItems: 0 }

  function itemKey(poolName, itemId) {
    return poolName + '\0' + String(itemId)
  }

  function backoffForFailure(count) {
    const list = budgetConfig && Array.isArray(budgetConfig.backoffMsList) && budgetConfig.backoffMsList.length > 0
      ? budgetConfig.backoffMsList
      : null
    if (list) {
      const idx = Math.max(0, Math.min(list.length - 1, Number(count || 1) - 1))
      const v = Number(list[idx])
      if (Number.isFinite(v) && v >= 0) return v
    }
    if (count <= 1) return 10000
    if (count === 2) return 30000
    return 60000
  }

  function isItemFresh(poolName, item) {
    if (!item || item.itemId === undefined || item.itemId === null) return false
    const rows = buildChunkSpecs(poolName, item)
    if (rows.length === 0) return false
    return rows.every((r) => pools.hasFresh(poolName, r.chunkId))
  }

  function buildChunkSpecs(poolName, item) {
    if (Array.isArray(item.chunkRows) && item.chunkRows.length > 0) {
      return item.chunkRows.map((r, idx) => ({
        itemId: String(item.itemId),
        chunkId: String(r.chunkId || computeChunkId({
          sourceId: item.sourceId || '',
          itemId: item.itemId,
          embedderId: embedderIds[poolName],
          projectionVersion: item.projectionVersion || projectionVersion,
          chunkPolicyVersion: poolName === 'c2' ? 'recall-e5-v1' : 'recall-bge-v1',
          contentHash: item.contentHash || '',
          chunkTextHash: sha256Hex(r.text || ''),
        })),
        text: String(r.text !== undefined ? r.text : ''),
        chunkIndex: Number.isFinite(r.chunkIndex) ? r.chunkIndex : idx,
        semanticTruncated: Boolean(item.semanticTruncated || r.semanticTruncated),
      }))
    }
    const rawText = item.embedText !== undefined && item.embedText !== null ? item.embedText : (item.text || '')
    const res = poolName === 'c2' ? chunkForC2(rawText, item.chunkOpts || {}) : chunkForC3(rawText, item.chunkOpts || {})
    return res.chunks.map((text, idx) => ({
      itemId: String(item.itemId),
      chunkId: computeChunkId({
        sourceId: item.sourceId || '',
        itemId: item.itemId,
        embedderId: embedderIds[poolName],
        projectionVersion: item.projectionVersion || projectionVersion,
        chunkPolicyVersion: res.chunkPolicyVersion,
        contentHash: item.contentHash || '',
        chunkTextHash: sha256Hex(text),
      }),
      text,
      chunkIndex: idx,
      semanticTruncated: res.semanticTruncated,
    }))
  }

  function nextBackoffDelayMs() {
    const now = Date.now()
    let nearest = Infinity
    for (const t of [poolBackoffUntil.c2 || 0, poolBackoffUntil.c3 || 0]) { if (t > now && t < nearest) nearest = t }
    for (const t of itemBackoffUntil.values()) { if (t > now && t < nearest) nearest = t }
    if (nearest === Infinity) return 250
    return Math.max(250, Math.min(60000, nearest - now + 50))
  }
  function scheduleResumePoll() {
    if (disposed || resumeTimer) return
    resumeTimer = setTimeout(() => {
      resumeTimer = null
      if (disposed) return
      kick()
      if (!disposed && (bgQueues.c2.length > 0 || bgQueues.c3.length > 0 || fgQueue.length > 0 || c3PausedReason)) scheduleResumePoll()
    }, nextBackoffDelayMs())
    if (typeof resumeTimer.unref === 'function') resumeTimer.unref()
  }

  function evaluateC3Memory() {
    if (typeof memoryCheck !== 'function') {
      if (c3PausedReason === 'memory-headroom') c3PausedReason = null
      return true
    }
    let m = null
    try { m = memoryCheck() } catch { return c3PausedReason !== 'memory-headroom' }
    if (!m || typeof m !== 'object') return true
    const avail = Number(m.availableBytes)
    const rss = Number(m.workerRssBytes)
    const lowMem = Number.isFinite(avail) && avail < BG_PAUSE_BYTES
    const highRss = Number.isFinite(rss) && rss >= BG_RSS_LIMIT_BYTES
    if (lowMem || highRss) {
      c3PausedReason = 'memory-headroom'
      scheduleResumePoll()
      return false
    }
    if (c3PausedReason === 'memory-headroom') c3PausedReason = null
    return true
  }

  function enqueueBackground(poolName, items) {
    if (disposed || (poolName !== 'c2' && poolName !== 'c3') || !Array.isArray(items)) return 0
    let added = 0
    const pendingMap = queuedBgKeys[poolName]
    for (const raw of items) {
      if (!raw || raw.itemId === undefined || raw.itemId === null) continue
      const id = String(raw.itemId)
      const ch = String(raw.contentHash || '')
      const dedupKey = id + '\0' + ch
      if (pendingMap.has(dedupKey)) continue
      if (itemBackoffUntil.get(itemKey(poolName, id)) > Date.now()) {
        // 仍在 item 退避期, 不重复塞进队列造成堆积
        continue
      }
      const entry = { poolName, item: { ...raw, itemId: id }, dedupKey, enqueueAt: Date.now() }
      pendingMap.set(dedupKey, entry)
      bgQueues[poolName].push(entry)
      added++
    }
    if (added > 0) kick()
    return added
  }

  function takeBackgroundSelection() {
    const now = Date.now()
    for (const poolName of ['c2', 'c3']) {
      if (poolBackoffUntil[poolName] > now) continue
      if (poolName === 'c3' && !evaluateC3Memory()) continue
      const q = bgQueues[poolName]
      if (q.length === 0) continue

      const selected = []
      const selectedEntries = []
      let chunkBudget = MAX_CHUNK_PER_ITEM_BATCH[poolName]
      const maxItems = BATCH_ITEMS[poolName]

      // 跳过仍在 item 退避期或过期的队列项
      let scanned = 0
      while (q.length > 0 && scanned < Math.max(maxItems * 4, 64) && selected.length < maxItems) {
        scanned++
        const entry = q.shift()
        queuedBgKeys[poolName].delete(entry.dedupKey)
        const until = itemBackoffUntil.get(itemKey(poolName, entry.item.itemId)) || 0
        if (until > now) {
          // 保留未到期退避项于队尾(不丢任务), 但本轮不派发
          bgQueues[poolName].push(entry)
          queuedBgKeys[poolName].set(entry.dedupKey, entry)
          continue
        }
        const specs = buildChunkSpecs(poolName, entry.item)
        if (specs.length === 0 || specs.every((s) => pools.hasFresh(poolName, s.chunkId))) {
          continue
        }
        const missingCount = specs.filter((s) => !pools.hasFresh(poolName, s.chunkId)).length
        if (selected.length > 0 && missingCount > chunkBudget) {
          // 放回队首稍后处理, 保持批次块数在预算内
          q.unshift(entry)
          queuedBgKeys[poolName].set(entry.dedupKey, entry)
          break
        }
        selectedEntries.push({ item: entry.item, entry, specs })
        selected.push(entry)
        chunkBudget -= missingCount
      }
      if (selectedEntries.length > 0) return { poolName, items: selectedEntries }
    }
    return null
  }

  function takeForegroundSelection() {
    if (fgQueue.length === 0) return null
    const first = fgQueue.shift()
    const poolName = first.poolName
    const batch = [first]
    const maxItems = BATCH_ITEMS[poolName]
    while (fgQueue.length > 0 && batch.length < maxItems && fgQueue[0].poolName === poolName) {
      batch.push(fgQueue.shift())
    }
    return { poolName, isForeground: true, items: batch.map((t) => ({ item: t.item, task: t, specs: t.specs })) }
  }

  async function processGroup(poolName, entries, isForeground) {
    const dim = pools.dimensionOf(poolName)
    const missingInput = []
    const mergedByItem = new Map()

    for (const e of entries) {
      const item = e.item
      const byChunk = new Map()
      for (const spec of e.specs) {
        if (pools.hasFresh(poolName, spec.chunkId) && typeof pools.getVector === 'function') {
          const existing = pools.getVector(poolName, spec.chunkId)
          if (existing) {
            byChunk.set(spec.chunkId, { spec, vector: existing })
            continue
          }
        }
        missingInput.push({ itemId: spec.itemId, chunkId: spec.chunkId, text: spec.text })
      }
      mergedByItem.set(item.itemId, { item, specs: e.specs, byChunk, missingCount: e.specs.filter((s) => !byChunk.has(s.chunkId)).length })
    }

    const commitReady = () => {
      let addedTotal = 0
      let allOk = true
      for (const { item, specs, byChunk } of mergedByItem.values()) {
        const allRows = []
        let complete = specs.length > 0
        for (const s of specs) {
          const got = byChunk.get(s.chunkId)
          if (!got || !got.vector) { complete = false; break }
          allRows.push({
            chunkId: s.chunkId,
            itemId: s.itemId,
            parentId: item.parentId ?? null,
            sourceId: item.sourceId ?? null,
            contentHash: item.contentHash ?? null,
            chunkIndex: s.chunkIndex,
            semanticTruncated: s.semanticTruncated,
            vector: got.vector,
          })
        }
        if (complete) {
          const rr = pools.replaceItemChunks(poolName, item.itemId, allRows)
          if (rr && rr.added > 0 && rr.rejected === 0) addedTotal += rr.added
          else allOk = false
        } else {
          allOk = false
        }
      }
      return { addedTotal, allOk }
    }

    let success = true
    if (missingInput.length > 0) {
      let res
      try {
        res = await embedder.embedPassages(poolName, missingInput)
      } catch (err) {
        res = { ok: false, code: 'thrown', reason: err && err.message ? String(err.message) : undefined }
      }
      if (!res || !res.ok || !Array.isArray(res.results)) {
        success = false
      } else {
        // 严格按 chunkId 精确回填(核对 itemId): 缺块留空交给 commitReady 判 incomplete, 绝不借用兄弟块向量
        const byChunkExact = new Map()
        for (const r of res.results) {
          if (!r || r.chunkId === undefined || r.chunkId === null) continue
          const vec = normalizeVectorForPool(r.vector, dim)
          if (!vec) continue
          byChunkExact.set(String(r.chunkId), { itemId: r.itemId, vec })
        }
        for (const { specs, byChunk } of mergedByItem.values()) {
          for (const s of specs) {
            if (byChunk.has(s.chunkId)) continue
            const hit = byChunkExact.get(String(s.chunkId))
            if (!hit) continue
            if (hit.itemId !== undefined && hit.itemId !== null && String(hit.itemId) !== String(s.itemId)) continue
            byChunk.set(s.chunkId, { spec: s, vector: hit.vec })
          }
        }
      }
    }
    const { addedTotal, allOk } = commitReady()

    if (isForeground) {
      return { success: allOk && addedTotal >= 0, embeddedVectors: addedTotal }
    }

    if (success && allOk) {
      poolFailCounts[poolName] = 0
      poolBackoffUntil[poolName] = 0
      stats.embeddedBatches++
      stats.embeddedItems += mergedByItem.size
      for (const { item } of mergedByItem.values()) {
        itemFailCounts.delete(itemKey(poolName, item.itemId))
        itemBackoffUntil.delete(itemKey(poolName, item.itemId))
      }
    } else {
      poolFailCounts[poolName] = (poolFailCounts[poolName] || 0) + 1
      poolBackoffUntil[poolName] = Date.now() + backoffForFailure(poolFailCounts[poolName])
      stats.failedBatches++
      for (const { item } of mergedByItem.values()) {
        const k = itemKey(poolName, item.itemId)
        if (isItemFresh(poolName, item)) {
          itemFailCounts.delete(k)
          itemBackoffUntil.delete(k)
          continue
        }
        const nextCount = (itemFailCounts.get(k) || 0) + 1
        itemFailCounts.set(k, nextCount)
        itemBackoffUntil.set(k, Date.now() + backoffForFailure(nextCount))
      }
      // Re-enqueue failed background items at queue tail (keeping queuedBgKeys dedup so they never duplicate);
      // itemBackoffUntil gates them from dispatch until backoff expires. Fixes silent drop of failed bg items.
      for (const e of entries) {
        const item = e && e.item
        if (!item) continue
        if (isItemFresh(poolName, item)) continue
        const orig = (e && e.entry) || null
        const id = String(item.itemId)
        const dk = orig && orig.dedupKey ? orig.dedupKey : (id + '\0' + String(item.contentHash || ''))
        const map = queuedBgKeys[poolName]
        if (!map.has(dk)) {
          const entry = orig || { poolName, item, dedupKey: dk, enqueueAt: Date.now() }
          map.set(dk, entry)
          bgQueues[poolName].push(entry)
        }
      }
      scheduleResumePoll()
    }
    return { success: success && allOk, embeddedVectors: addedTotal }
  }
  async function pump() {
    if (running || disposed) return
    running = true
    try {
      while (!disposed) {
        const fg = takeForegroundSelection()
        if (fg) {
          inFlightBackground = false
          try { await processGroup(fg.poolName, fg.items, true) } catch (err) { stats.lastError = err && err.message ? String(err.message) : String(err) }
          await yieldLoop()
          continue
        }

        if (bgPaused) break

        const bg = takeBackgroundSelection()
        if (bg) {
          inFlightBackground = true
          try {
            try { await processGroup(bg.poolName, bg.items, false) } catch (err) { stats.lastError = err && err.message ? String(err.message) : String(err) }
          } finally {
            inFlightBackground = false
          }
          await yieldLoop()
          continue
        }

        // 若仅因退避/内存门导致暂时无活可干, 空闲退出泵; enqueue / timer 负责唤醒
        break
      }
    } finally {
      running = false
    }
  }

  function kick() {
    if (disposed) return
    if (!running) {
      Promise.resolve().then(() => pump()).catch((err) => { stats.lastError = err && err.message ? String(err.message) : String(err) })
    }
  }

  async function ensureForeground(poolName, items, { maxItems = 64, maxChunks = Infinity, signal, timeoutMs = 1500 } = {}) {
    if (poolName !== 'c2' && poolName !== 'c3' || !Array.isArray(items)) {
      return { embedded: 0, skippedFresh: 0, timedOut: false }
    }
    if (disposed || (signal && signal.aborted)) {
      return { embedded: 0, skippedFresh: 0, timedOut: false }
    }

    const seen = new Set()
    const candidates = []
    for (const raw of items) {
      if (!raw || raw.itemId === undefined || raw.itemId === null) continue
      const id = String(raw.itemId)
      if (seen.has(id)) continue
      seen.add(id)
      candidates.push({ ...raw, itemId: id })
    }

    let skippedFresh = 0
    const needEmbed = []
    for (const item of candidates) {
      if (isItemFresh(poolName, item)) skippedFresh++
      else needEmbed.push(item)
    }

    const cap = Number.isFinite(maxItems) && maxItems >= 0 ? Math.floor(maxItems) : 64
    const chunkCap = Number.isFinite(maxChunks) && maxChunks > 0 ? Math.floor(maxChunks) : Number.POSITIVE_INFINITY
    const fgTargets = []
    const overflow = []
    let usedChunks = 0
    for (const item of needEmbed) {
      const nChunks = buildChunkSpecs(poolName, item).length
      if (fgTargets.length >= cap || usedChunks + nChunks > chunkCap) { overflow.push(item); continue }
      usedChunks += nChunks
      fgTargets.push(item)
    }
    if (overflow.length > 0) enqueueBackground(poolName, overflow)

    if (fgTargets.length === 0) return { embedded: 0, skippedFresh, timedOut: false }

    const tasks = fgTargets.map((item) => ({ poolName, item, specs: buildChunkSpecs(poolName, item), foreground: true }))
    fgQueue.unshift(...tasks)
    kick()

    const budget = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 1500
    const startAt = Date.now()
    const countFreshTargets = () => {
      let n = 0
      for (const item of fgTargets) { if (isItemFresh(poolName, item)) n++ }
      return n
    }

    await new Promise((resolve) => {
      let finished = false
      let timer = null
      const finish = () => {
        if (finished) return
        finished = true
        if (timer) clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = () => finish()
      if (signal) {
        if (signal.aborted) { finish(); return }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const poll = () => {
        if (finished || disposed) { finish(); return }
        if (signal && signal.aborted) { finish(); return }
        if (countFreshTargets() >= fgTargets.length) { finish(); return }
        if (Date.now() - startAt >= budget) { finish(); return }
        timer = setTimeout(poll, Math.min(20, Math.max(2, budget - (Date.now() - startAt))))
      }
      timer = setTimeout(poll, Math.min(10, Math.max(1, budget)))
    })

    // 未完成的 foreground 任务转为后台任务继续慢慢嵌, 不白扔已排队任务
    for (const t of tasks) {
      const idx = fgQueue.indexOf(t)
      if (idx >= 0) {
        fgQueue.splice(idx, 1)
        if (isItemFresh(poolName, t.item)) continue
        const item = t.item
        const dedupKey = String(item.itemId) + '\0' + String(item.contentHash || '')
        if (!queuedBgKeys[poolName].has(dedupKey)) {
          const entry = { poolName, item, dedupKey, enqueueAt: Date.now() }
          queuedBgKeys[poolName].set(dedupKey, entry)
          bgQueues[poolName].push(entry)
        }
      }
    }
    kick()

    const timedOut = !(signal && signal.aborted) && countFreshTargets() < fgTargets.length
    const embeddedNow = countFreshTargets()
    return { embedded: embeddedNow, skippedFresh, timedOut }
  }

  function cancelQueuedForeground(poolName = null) {
    let removed = 0
    for (let i = fgQueue.length - 1; i >= 0; i--) {
      if (poolName === null || fgQueue[i].poolName === poolName) {
        fgQueue.splice(i, 1)
        removed++
      }
    }
    return removed
  }

  function pauseBackground() {
    bgPaused = true
  }

  function resumeBackground() {
    if (!bgPaused) return
    bgPaused = false
    kick()
    if (!disposed && (bgQueues.c2.length > 0 || bgQueues.c3.length > 0)) scheduleResumePoll()
  }

  function status() {
    return {
      queueSizes: { foreground: fgQueue.length, c2: bgQueues.c2.length, c3: bgQueues.c3.length },
      inFlightBackground,
      c3PausedReason,
      stats: {
        embeddedBatches: stats.embeddedBatches,
        failedBatches: stats.failedBatches,
        embeddedItems: stats.embeddedItems,
      },
    }
  }

  function dispose() {
    disposed = true
    fgQueue.length = 0
    bgQueues.c2.length = 0
    bgQueues.c3.length = 0
    queuedBgKeys.c2.clear()
    queuedBgKeys.c3.clear()
    itemBackoffUntil.clear()
    if (resumeTimer) {
      clearTimeout(resumeTimer)
      resumeTimer = null
    }
  }

  return { enqueueBackground, ensureForeground, cancelQueuedForeground, pauseBackground, resumeBackground, status, dispose }
}