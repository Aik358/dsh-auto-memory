/**
 * recall-embedder —— 统一嵌入网关(C2 本地 E5 引擎 / C3 Python sidecar recall_embed RPC)。
 *
 * 只调用注入句柄, 绝不自行 spawn 模型进程, 不写任何向量缓存。
 * 超时保护一律返回 { ok:false, code:'timeout' } 而不 reject;
 * C3 向量严格校验维度=1024、有限性与 L2 范数(1±0.05), 不合格整批拒绝(code='invalid-vector'),
 * 不把脏向量喂给 pools; 之前已完整成功的批次通过 partialResults 返回供调度器参考。
 */
import { randomBytes } from 'node:crypto'

const POOL_DIM = { c2: 384, c3: 1024 }
const BATCH_LIMIT = { c2: 32, c3: 8 }
const C3_MODEL_ID = 'bge-m3-onnx-int8-pre-v1'
const NORM_MIN = 0.95
const NORM_MAX = 1.05

function requestId() {
  return 'rq-' + Date.now().toString(36) + '-' + randomBytes(4).toString('hex')
}

// Python encode_query 内容硬预算为 240 token: 保守按 <=210 估算 token 且 <=420 UTF-16 字符截断
// (常用汉字约 1 字 ~1 token -> 至多前 210 汉字; 英文约 4 字符/token -> 可取满前 420 字符)。
function boundC3QueryText(input) {
  const s = String(input ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 1800)
  let han = 0
  let nonHan = 0
  let end = 0
  for (let i = 0; i < s.length && end < 420; i++) {
    const code = s.charCodeAt(i)
    const isHan = code >= 0x3400 && code <= 0x9fff
    const nh = han + (isHan ? 1 : 0)
    const nnon = nonHan + (isHan ? 0 : 1)
    if (Math.ceil(nh + nnon / 4) > 210) break
    han = nh
    nonHan = nnon
    end = i + 1
  }
  return s.slice(0, end)
}

function vectorNorm(arr) {
  let sum = 0
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i]
    if (!Number.isFinite(v)) return NaN
    sum += v * v
  }
  return Math.sqrt(sum)
}

function toUnitFloat32(raw, expectedDim, normalizeIfNeeded) {
  if (!raw || typeof raw.length !== 'number' || raw.length !== expectedDim) {
    return { ok: false, reason: 'length:' + (raw && typeof raw.length === 'number' ? raw.length : 'null') }
  }
  const out = new Float32Array(expectedDim)
  for (let i = 0; i < expectedDim; i++) {
    const v = Number(raw[i])
    if (!Number.isFinite(v)) return { ok: false, reason: 'non-finite' }
    out[i] = v
  }
  const norm = vectorNorm(out)
  if (!Number.isFinite(norm) || norm <= 1e-12) return { ok: false, reason: 'zero-or-bad-norm' }
  if (normalizeIfNeeded || norm < NORM_MIN || norm > NORM_MAX) {
    if (!normalizeIfNeeded) return { ok: false, reason: 'norm-out-of-range:' + norm }
    for (let i = 0; i < expectedDim; i++) out[i] = out[i] / norm
  }
  return { ok: true, vector: out }
}

function withDeadline(workPromise, ms, signal) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (val) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      resolve(val)
    }
    const onAbort = () => finish({ __embedError: 'aborted' })
    if (signal) {
      if (signal.aborted) { finish({ __embedError: 'aborted' }); return }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    if (Number.isFinite(ms) && ms > 0) {
      timer = setTimeout(() => finish({ __embedError: 'timeout' }), ms)
    }
    Promise.resolve(workPromise).then(
      (value) => finish({ value }),
      (err) => finish({ __embedError: 'thrown', err }),
    )
  })
}

function extractC3Payload(res) {
  if (!res || typeof res !== 'object') return { ok: false, code: 'c3-unavailable', reason: 'empty-response' }
  if (res.ok === false) {
    return { ok: false, code: res.code || res.errorCode || 'c3-unavailable', reason: res.reason }
  }
  let payload = null
  if (res.frame && typeof res.frame === 'object' && res.frame.payload && typeof res.frame.payload === 'object') {
    payload = res.frame.payload
  } else if (res.payload && typeof res.payload === 'object') {
    payload = res.payload
  } else if (Array.isArray(res.items)) {
    payload = res
  }
  if (!payload) return { ok: false, code: 'invalid-response', reason: 'missing-payload' }
  if (payload.ok === false) {
    return { ok: false, code: payload.code || payload.errorCode || 'embed-failed', reason: payload.reason }
  }
  return { ok: true, payload }
}

function mapC3Vectors(payload, batchRows) {
  const dim = POOL_DIM.c3
  if (payload.dimension !== undefined && payload.dimension !== null && payload.dimension !== dim) {
    return { ok: false, code: 'invalid-vector', reason: 'payload-dimension:' + payload.dimension }
  }
  if (!Array.isArray(payload.items) || payload.items.length !== batchRows.length) {
    return { ok: false, code: 'invalid-vector', reason: 'items-length-mismatch' }
  }
  const used = new Array(batchRows.length).fill(false)
  const ordered = new Array(batchRows.length).fill(null)
  const byChunkId = new Map()
  for (let i = 0; i < batchRows.length; i++) {
    const cid = String(batchRows[i].chunkId)
    if (!byChunkId.has(cid)) byChunkId.set(cid, [])
    byChunkId.get(cid).push(i)
  }

  for (const it of payload.items) {
    if (!it || typeof it !== 'object') return { ok: false, code: 'invalid-vector', reason: 'item-not-object' }
    const itId = it.itemId === undefined || it.itemId === null ? null : String(it.itemId)
    const hasChunkId = it.chunkId !== undefined && it.chunkId !== null && it.chunkId !== ''
    let matchIdx = -1

    if (hasChunkId) {
      // 优先按唯一 chunkId 精确匹配: 同一 itemId 多块乱序时不会错配兄弟块
      const candidates = byChunkId.get(String(it.chunkId)) || []
      for (const idx of candidates) {
        if (!used[idx]) { matchIdx = idx; break }
      }
      if (matchIdx < 0) return { ok: false, code: 'invalid-vector', reason: 'unexpected-chunkId' }
      const inputRow = batchRows[matchIdx]
      if (itId !== null && itId !== String(inputRow.itemId)) {
        return { ok: false, code: 'invalid-vector', reason: 'itemId-mismatch' }
      }
    } else {
      // 仅兼容明确不带 chunkId 的旧响应: 回退按 itemId 匹配首个未用行
      if (itId === null) return { ok: false, code: 'invalid-vector', reason: 'missing-itemId-and-chunkId' }
      for (let i = 0; i < batchRows.length; i++) {
        if (!used[i] && String(batchRows[i].itemId) === itId) { matchIdx = i; break }
      }
      if (matchIdx < 0) return { ok: false, code: 'invalid-vector', reason: 'unexpected-itemId' }
    }

    const inputRow = batchRows[matchIdx]
    const checked = toUnitFloat32(it.vector, dim, false)
    if (!checked.ok) return { ok: false, code: 'invalid-vector', reason: checked.reason }
    used[matchIdx] = true
    ordered[matchIdx] = { itemId: inputRow.itemId, chunkId: inputRow.chunkId, vector: checked.vector }
  }
  if (ordered.some((x) => !x)) return { ok: false, code: 'invalid-vector', reason: 'unmatched-input-row' }
  return { ok: true, items: ordered }
}

export function createRecallEmbedder({ c2Engine, pythonSidecar, timeoutMs } = {}) {
  const defaultC2QueryMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2000
  const c3QueryMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000

  async function embedQuery(poolName, queryText, { signal, timeoutMs: callTimeout } = {}) {
    if (poolName !== 'c2' && poolName !== 'c3') return { ok: false, code: 'unknown-pool', reason: String(poolName) }
    if (signal && signal.aborted) return { ok: false, code: 'aborted' }

    if (poolName === 'c2') {
      if (!c2Engine || typeof c2Engine.embedQuery !== 'function') return { ok: false, code: 'c2-unavailable' }
      const ms = Number.isFinite(callTimeout) && callTimeout > 0 ? callTimeout : defaultC2QueryMs
      const raced = await withDeadline(c2Engine.embedQuery(String(queryText ?? '')), ms, signal)
      if (raced.__embedError) {
        if (raced.__embedError === 'thrown') return { ok: false, code: 'c2-unavailable' }
        return { ok: false, code: raced.__embedError }
      }
      if (!raced.value) return { ok: false, code: 'c2-unavailable' }
      const checked = toUnitFloat32(raced.value, POOL_DIM.c2, true)
      if (!checked.ok) {
        return { ok: false, code: checked.reason && checked.reason.startsWith('length:') ? 'c2-unavailable' : 'invalid-vector', reason: checked.reason }
      }
      return { ok: true, vector: checked.vector }
    }

    if (!pythonSidecar || typeof pythonSidecar.request !== 'function') return { ok: false, code: 'c3-unavailable' }
    const ms = Number.isFinite(callTimeout) && callTimeout > 0 ? callTimeout : c3QueryMs
    const payload = {
      schemaVersion: 1,
      requestId: requestId(),
      modelId: C3_MODEL_ID,
      mode: 'query',
      items: [{ itemId: 'query', chunkId: 'query', text: boundC3QueryText(queryText) }],
    }
    const rpcOpts = { timeoutMs: ms }
    if (signal) rpcOpts.signal = signal
    const raced = await withDeadline(pythonSidecar.request('recall_embed', payload, rpcOpts), ms + 50, signal)
    if (raced.__embedError) {
      if (raced.__embedError === 'thrown') return { ok: false, code: 'c3-unavailable', reason: raced.err && raced.err.message ? String(raced.err.message) : undefined }
      return { ok: false, code: raced.__embedError }
    }
    const ext = extractC3Payload(raced.value)
    if (!ext.ok) return { ok: false, code: ext.code, reason: ext.reason }
    const mapped = mapC3Vectors(ext.payload, [{ itemId: 'query', chunkId: 'query' }])
    if (!mapped.ok) return { ok: false, code: mapped.code, reason: mapped.reason }
    return { ok: true, vector: mapped.items[0].vector }
  }

  async function embedPassages(poolName, rows, { signal, timeoutMs: callTimeout } = {}) {
    if (poolName !== 'c2' && poolName !== 'c3') return { ok: false, code: 'unknown-pool', reason: String(poolName) }
    const input = Array.isArray(rows) ? rows : []
    if (input.length === 0) return { ok: true, results: [] }
    const batchSize = BATCH_LIMIT[poolName]
    const defaultMs = poolName === 'c2' ? 8000 : 15000
    const ms = Number.isFinite(callTimeout) && callTimeout > 0 ? callTimeout : defaultMs
    const accumulated = []

    for (let start = 0; start < input.length; start += batchSize) {
      const batch = input.slice(start, start + batchSize)
      if (signal && signal.aborted) return { ok: false, code: 'aborted', partialResults: accumulated.slice() }

      if (poolName === 'c2') {
        if (!c2Engine || typeof c2Engine.embedPassages !== 'function') {
          return { ok: false, code: 'c2-unavailable', partialResults: accumulated.slice() }
        }
        const texts = batch.map((r) => String(r && r.text !== undefined ? r.text : ''))
        const raced = await withDeadline(c2Engine.embedPassages(texts), ms, signal)
        if (raced.__embedError) {
          if (raced.__embedError === 'thrown') {
            return { ok: false, code: 'c2-unavailable', reason: raced.err && raced.err.message ? String(raced.err.message) : undefined, partialResults: accumulated.slice() }
          }
          return { ok: false, code: raced.__embedError, partialResults: accumulated.slice() }
        }
        const list = raced.value
        if (!Array.isArray(list) || list.length !== batch.length) {
          return { ok: false, code: 'c2-unavailable', reason: 'c2-passage-count-mismatch', partialResults: accumulated.slice() }
        }
        const batchOut = []
        for (let i = 0; i < batch.length; i++) {
          const checked = toUnitFloat32(list[i], POOL_DIM.c2, true)
          if (!checked.ok) {
            return { ok: false, code: 'invalid-vector', reason: checked.reason, partialResults: accumulated.slice() }
          }
          batchOut.push({ itemId: batch[i].itemId, chunkId: batch[i].chunkId, vector: checked.vector })
        }
        for (const x of batchOut) accumulated.push(x)
        continue
      }

      if (!pythonSidecar || typeof pythonSidecar.request !== 'function') {
        return { ok: false, code: 'c3-unavailable', partialResults: accumulated.slice() }
      }
      const payload = {
        schemaVersion: 1,
        requestId: requestId(),
        modelId: C3_MODEL_ID,
        mode: 'passage',
        items: batch.map((r) => ({
          itemId: String(r.itemId),
          chunkId: String(r.chunkId),
          text: String(r && r.text !== undefined ? r.text : '').slice(0, 1800),
        })),
      }
      const rpcOpts = { timeoutMs: ms }
      if (signal) rpcOpts.signal = signal
      const raced = await withDeadline(pythonSidecar.request('recall_embed', payload, rpcOpts), ms + 50, signal)
      if (raced.__embedError) {
        if (raced.__embedError === 'thrown') {
          return { ok: false, code: 'c3-unavailable', reason: raced.err && raced.err.message ? String(raced.err.message) : undefined, partialResults: accumulated.slice() }
        }
        return { ok: false, code: raced.__embedError, partialResults: accumulated.slice() }
      }
      const ext = extractC3Payload(raced.value)
      if (!ext.ok) return { ok: false, code: ext.code, reason: ext.reason, partialResults: accumulated.slice() }
      const mapped = mapC3Vectors(ext.payload, batch)
      if (!mapped.ok) {
        // Salvage valid rows when worker reported only oversized individual items in payload.errors
        // (partial-batch mode): one oversized chunk must not discard its 7 valid siblings.
        const errRows = Array.isArray(ext.payload.errors) ? ext.payload.errors.filter((e) => e && typeof e === 'object') : []
        const oversizedCids = new Set(errRows.filter((e) => e.error === 'item-too-long' && e.chunkId).map((e) => String(e.chunkId)))
        const returned = Array.isArray(ext.payload.items) ? ext.payload.items : []
        if (oversizedCids.size > 0 && errRows.length === oversizedCids.size && returned.length + oversizedCids.size === batch.length) {
          const salvageRows = batch.filter((r) => !oversizedCids.has(String(r.chunkId)))
          const salvage = salvageRows.length ? mapC3Vectors(ext.payload, salvageRows) : { ok: true, items: [] }
          if (salvage.ok) {
            for (const x of salvage.items) accumulated.push(x)
            continue
          }
        }
        return { ok: false, code: mapped.code, reason: mapped.reason, partialResults: accumulated.slice() }
      }
      for (const x of mapped.items) accumulated.push(x)
    }

    return { ok: true, results: accumulated }
  }

  return { embedQuery, embedPassages }
}
