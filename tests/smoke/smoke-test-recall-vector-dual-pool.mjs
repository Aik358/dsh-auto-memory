import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRecallVectorPools, POOL_DIMENSIONS } from '../../lib/recall-vector-pools.js'
import { createRecallEmbedder } from '../../lib/recall-embedder.js'
import { createRecallScheduler } from '../../lib/recall-scheduler.js'

let pass = 0
let fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (err) { fail++; failures.push({ name, err: err && err.stack ? err.stack : String(err) }); console.error('FAIL ' + name + ': ' + (err && err.message)) }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function unitVec(dim, hotIndex = 0, sign = 1) {
  const v = new Float32Array(dim)
  v[hotIndex] = sign
  return v
}
function unitVecAngle(dim, angle, hotIndex = 0) {
  const v = new Float32Array(dim)
  v[hotIndex] = Math.cos(angle)
  v[(hotIndex + 1) % dim] = Math.sin(angle)
  return v
}
function sameVecBits(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
function bucketKeyOf(itemId) {
  let h = 0
  for (let i = 0; i < String(itemId).length; i++) h = (Math.imul(h, 31) + String(itemId).charCodeAt(i)) | 0
  return 'p' + String(Math.abs(h) % 32).padStart(2, '0')
}
async function waitUntil(pred, timeoutMs = 3000, stepMs = 15) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await sleep(stepMs)
  }
  return Boolean(pred())
}

async function main() {
await test('双池维度隔离、脏向量拒绝与 scorePool 余弦精度', () => {
  const pools = createRecallVectorPools()
  assert.deepEqual(POOL_DIMENSIONS, { c2: 384, c3: 1024 })
  assert.equal(pools.dimensionOf('c2'), 384)
  assert.equal(pools.dimensionOf('c3'), 1024)
  assert.throws(() => pools.dimensionOf('c4'), /unknown-pool/)

  const q = unitVec(384, 0)
  const qAngle = unitVecAngle(384, Math.PI / 6, 0)
  const r1 = pools.putVectors('c2', [
    { itemId: 'itemA', chunkId: 'a0', contentHash: 'ha', chunkIndex: 0, vector: unitVec(384, 0) },
    { itemId: 'itemA', chunkId: 'a1', contentHash: 'ha', chunkIndex: 1, semanticTruncated: false, vector: unitVec(384, 1) },
  ])
  assert.deepEqual(r1, { inserted: 2, rejected: 0, reasons: [] })

  const cross = pools.putVectors('c3', [{ itemId: 'bad', chunkId: 'bad1', vector: q }])
  assert.equal(cross.rejected, 1)
  assert.equal(cross.inserted, 0)
  assert.ok(cross.reasons.length >= 1)
  assert.equal(pools.hasFresh('c3', 'bad1'), false)

  // 非有限分量 / 范数不在 1±0.05 / 同 chunkId 不同 contentHash 冲突
  const nanVec = unitVec(384, 0); nanVec[5] = NaN
  const zeroVec = new Float32Array(384)
  const bigVec = unitVec(384, 0); bigVec[0] = 3
  const dirty = pools.putVectors('c2', [
    { itemId: 'x', chunkId: 'dnan', contentHash: 'h', vector: nanVec },
    { itemId: 'x', chunkId: 'dzero', contentHash: 'h', vector: zeroVec },
    { itemId: 'x', chunkId: 'dbig', contentHash: 'h', vector: bigVec },
    { itemId: 'x', chunkId: 'a0', contentHash: 'DIFFERENT_HASH', vector: unitVec(384, 0) },
  ])
  assert.equal(dirty.rejected, 4)
  assert.equal(dirty.inserted, 0)
  assert.equal(dirty.reasons.length, 4)
  assert.equal(pools.hasFresh('c2', 'dnan'), false)

  assert.throws(() => pools.scorePool('c3', q), /dimension-mismatch/)
  assert.throws(() => pools.scorePool('c2', new Float32Array(100)), /dimension-mismatch/)
  assert.throws(() => pools.scorePool('nope', q), /unknown-pool/)

  const scores = pools.scorePool('c2', qAngle)
  assert.equal(scores.size, 1)
  const entry = scores.get('itemA')
  assert.ok(entry && entry.coveredChunks === 2)
  // 手算点积: qAngle = [cos30, sin30], a0 = [1,0], a1 = [0,1] -> a0 点积 cos30 更高
  const expected = Math.cos(Math.PI / 6) * 1 + Math.sin(Math.PI / 6) * 0
  assert.ok(Math.abs(entry.score - expected) < 1e-6, '余弦误差: ' + Math.abs(entry.score - expected))
  assert.equal(entry.bestChunkIndex, 0)

  // 存入深拷贝: 调用方修改原向量不影响池内
  const mutable = unitVec(384, 0)
  pools.putVectors('c2', [{ itemId: 'itemB', chunkId: 'b0', contentHash: 'hb', vector: mutable }])
  mutable[0] = 0
  assert.equal(pools.getVector('c2', 'b0')[0], 1)

  // coverageOf: 去重、缺失计数与比例
  const cov = pools.coverageOf('c2', ['a0', 'a0', 'b0', 'missing-x'])
  assert.deepEqual(cov, { total: 3, embedded: 2, missing: 1, percent: 2 / 3 })
  assert.deepEqual(pools.coverageOf('c3', []), { total: 0, embedded: 0, missing: 0, percent: 1 })
})

await test('replaceItemChunks 原子替换与 itemId 混杂保护', () => {
  const pools = createRecallVectorPools()
  pools.replaceItemChunks('c2', 'A', [
    { itemId: 'A', chunkId: 'A0', contentHash: 'hA', chunkIndex: 0, vector: unitVec(384, 0) },
    { itemId: 'A', chunkId: 'A1', contentHash: 'hA', chunkIndex: 1, vector: unitVec(384, 1) },
  ])
  pools.putVectors('c2', [{ itemId: 'B', chunkId: 'B0', contentHash: 'hB', chunkIndex: 0, vector: unitVec(384, 2) }])
  const beforeB = pools.getVector('c2', 'B0').slice()
  assert.equal(pools.hasFresh('c2', 'A1'), true)

  // 重嵌后只剩 1 块 -> 旧 A1 消失
  const rr = pools.replaceItemChunks('c2', 'A', [{ itemId: 'A', chunkId: 'A_new0', contentHash: 'hA2', chunkIndex: 0, vector: unitVec(384, 3) }])
  assert.equal(rr.removedOld, 2)
  assert.equal(rr.added, 1)
  assert.equal(rr.rejected, 0)
  assert.equal(pools.hasFresh('c2', 'A0'), false)
  assert.equal(pools.hasFresh('c2', 'A1'), false)
  assert.equal(pools.hasFresh('c2', 'A_new0'), true)
  assert.ok(sameVecBits(pools.getVector('c2', 'B0'), beforeB), '兄弟 item B 完全不动')

  // 混入别的 itemId -> 整体拒绝且不删除已有 A 数据
  const badMix = pools.replaceItemChunks('c2', 'A', [{ itemId: 'INTRUDER', chunkId: 'intr0', contentHash: 'hx', vector: unitVec(384, 0) }])
  assert.ok(badMix.error || badMix.rejected > 0)
  assert.equal(pools.hasFresh('c2', 'A_new0'), true)
  assert.equal(pools.hasFresh('c2', 'intr0'), false)
})

await test('持久化、逐位一致、字节损坏页隔离恢复与模型版本不匹配', async () => {
  const root = fs.mkdtempSync('C:/Windows/Temp/recall-p1-vp-')
  try {
    const pools = createRecallVectorPools({ cacheDir: root })
    assert.deepEqual(await pools.saveToDisk(), { ok: true, skipped: true })
    assert.deepEqual(await pools.loadFromDisk(), { loadedPages: 0, corruptPages: 0, loadedVectors: 0 })
    const noDirPool = createRecallVectorPools({ cacheDir: path.join(root, 'nonexistent-subdir') })
    assert.deepEqual(await noDirPool.loadFromDisk(), { loadedPages: 0, corruptPages: 0, loadedVectors: 0 })

    const memOnly = createRecallVectorPools()
    assert.deepEqual(await memOnly.saveToDisk(), { ok: true, skipped: true })

    // 挑落在至少 3 个不同桶的 itemId, 确保多页写入与单页损坏隔离可验证
    const items = []
    const seenBuckets = new Set()
    for (let i = 0; i < 500 && seenBuckets.size < 4; i++) {
      const id = 'item-persist-' + i
      const bk = bucketKeyOf(id)
      if (!seenBuckets.has(bk)) { seenBuckets.add(bk); items.push(id) }
    }
    assert.equal(items.length, 4)
    for (let i = 0; i < items.length; i++) {
      pools.putVectors('c2', [
        { itemId: items[i], parentId: 'p:' + items[i], sourceId: 'src', contentHash: 'ch' + i, chunkId: 'c2-' + i, chunkIndex: 0, vector: unitVecAngle(384, 0.1 * (i + 1)) },
      ])
      pools.putVectors('c3', [
        { itemId: items[i], parentId: 'p:' + items[i], sourceId: 'src', contentHash: 'ch' + i, chunkId: 'c3-' + i, chunkIndex: 0, vector: unitVecAngle(1024, 0.07 * (i + 1)) },
      ])
    }
    // 记忆中没有正文文本
    const saveRes = await pools.saveToDisk()
    assert.equal(saveRes.ok, true)
    assert.equal(saveRes.skipped, false)
    assert.equal(saveRes.capacityLimited, undefined)
    assert.equal(pools.lastSaveReport.capacityLimited, false)
    assert.ok(pools.lastSaveReport.writtenPages >= 8)
    assert.equal(fs.existsSync(path.join(root, 'c2', 'manifest.json')), true)
    const c2Manifest = JSON.parse(fs.readFileSync(path.join(root, 'c2', 'manifest.json'), 'utf8'))
    assert.ok(c2Manifest.pages.length >= 4)
    const firstPageFile = path.join(root, 'c2', 'pages', c2Manifest.pages[0].file)
    const firstBuf = fs.readFileSync(firstPageFile)
    assert.equal(firstBuf.subarray(0, 4).toString('ascii'), 'RVI1')
    const metaLen = firstBuf.readUInt32LE(16)
    const metaStr = firstBuf.subarray(20, 20 + metaLen).toString('utf8')
    assert.ok(!metaStr.includes('"text"') && !metaStr.includes('embedText'), 'metaJson 不含正文字段')

    // 新实例加载 -> 逐位一致
    const pools2 = createRecallVectorPools({ cacheDir: root })
    const loadRes = await pools2.loadFromDisk()
    assert.equal(loadRes.corruptPages, 0)
    assert.ok(loadRes.loadedPages >= 8)
    for (let i = 0; i < items.length; i++) {
      assert.equal(pools2.hasFresh('c2', 'c2-' + i), true)
      assert.equal(pools2.hasFresh('c3', 'c3-' + i), true)
      assert.ok(sameVecBits(pools2.getVector('c2', 'c2-' + i), unitVecAngle(384, 0.1 * (i + 1))))
      assert.ok(sameVecBits(pools2.getVector('c3', 'c3-' + i), unitVecAngle(1024, 0.07 * (i + 1))))
    }

    // 人为改 c2 某一 .rvi 文件偏移 20 处字节 XOR 0xff
    const victimEntry = c2Manifest.pages[0]
    const victimFile = path.join(root, 'c2', 'pages', victimEntry.file)
    const rawVictim = fs.readFileSync(victimFile)
    rawVictim[20] = rawVictim[20] ^ 0xff
    fs.writeFileSync(victimFile, rawVictim)

    // 找出 victim 桶里的 item 序号
    const victimBucketKey = victimEntry.pageKey
    const victimIndices = items.map((id, idx) => (bucketKeyOf(id) === victimBucketKey ? idx : -1)).filter((x) => x >= 0)
    assert.ok(victimIndices.length >= 1)

    const pools3 = createRecallVectorPools({ cacheDir: root })
    const loadCorrupt = await pools3.loadFromDisk()
    assert.ok(loadCorrupt.corruptPages >= 1, 'corruptPages 应 >=1: ' + JSON.stringify(loadCorrupt))
    // 被改页的数据不混入内存
    for (const idx of victimIndices) assert.equal(pools3.hasFresh('c2', 'c2-' + idx), false)
    // 其它未损页正常加载且向量精确一致
    for (let i = 0; i < items.length; i++) {
      if (!victimIndices.includes(i)) {
        assert.equal(pools3.hasFresh('c2', 'c2-' + i), true, '未损页 c2-' + i + ' 应加载')
        assert.ok(sameVecBits(pools3.getVector('c2', 'c2-' + i), unitVecAngle(384, 0.1 * (i + 1))))
      }
      assert.equal(pools3.hasFresh('c3', 'c3-' + i), true, 'c3 池不受影响')
    }

    // 模型/embedderId 不匹配 -> 不加载旧代缓存, 记 reason
    const otherModel = createRecallVectorPools({ cacheDir: root, embedderIds: { c2: 'other-model-id', c3: 'bge-m3-onnx-int8-recall-v1' } })
    const mm = await otherModel.loadFromDisk()
    assert.equal(otherModel.lastLoadReport.pools.c2.loadedPages, 0)
    assert.equal(otherModel.lastLoadReport.pools.c2.reason, 'model-revision-mismatch')
    assert.equal(otherModel.scorePool('c2', unitVec(384, 0)).size, 0)
    assert.ok(otherModel.scorePool('c3', unitVec(1024, 0)).size >= 4)
    void mm
    const bothMismatch = createRecallVectorPools({ cacheDir: root, embedderIds: { c2: 'other-m', c3: 'other-m3' } })
    const mm2 = await bothMismatch.loadFromDisk()
    assert.equal(mm2.loadedPages, 0)
    assert.equal(mm2.reason, 'model-revision-mismatch')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await test('Embedder 网关: C3 分批(8+2)、顺序对齐、错误与坏向量拒绝', async () => {
  const calls = []
  const pythonSidecar = {
    request: async (type, payload, opts) => {
      calls.push({ type, payload, opts })
      assert.equal(type, 'recall_embed')
      assert.equal(payload.modelId, 'bge-m3-onnx-int8-pre-v1')
      const items = payload.items.map((it) => {
        const dim = payload.mode === 'query' ? 1024 : 1024
        return { itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(dim, (it.chunkId.charCodeAt(it.chunkId.length - 1) || 0) % dim)) }
      })
      // 逆序返回测试 Host 端按 itemId 对齐回请求顺序
      items.reverse()
      return { ok: true, frame: { type: 'recall_embed_result', payload: { schemaVersion: 1, requestId: payload.requestId, ok: true, dimension: 1024, normalization: 'l2', items } } }
    },
  }
  const emb = createRecallEmbedder({ pythonSidecar })
  const rows = Array.from({ length: 10 }, (_, i) => ({ itemId: 'item-' + i, chunkId: 'chunk-' + i, text: '文本' + i }))
  const res = await emb.embedPassages('c3', rows)
  assert.equal(res.ok, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].payload.items.length, 8)
  assert.equal(calls[1].payload.items.length, 2)
  assert.equal(res.results.length, 10)
  for (let i = 0; i < 10; i++) {
    assert.equal(res.results[i].itemId, 'item-' + i)
    assert.equal(res.results[i].chunkId, 'chunk-' + i)
    assert.ok(res.results[i].vector instanceof Float32Array && res.results[i].vector.length === 1024)
  }

  const qres = await emb.embedQuery('c3', 'x'.repeat(2000))
  assert.equal(qres.ok, true)
  assert.equal(qres.vector.length, 1024)
  const lastCall = calls[calls.length - 1].payload
  assert.equal(lastCall.mode, 'query')
  assert.equal(lastCall.items[0].text.length, 420, 'ASCII 查询按 420 字符上限截断(估算 token=105 <= 210)')

  // res.payload 第二种结构兼容
  const embDirect = createRecallEmbedder({
    pythonSidecar: { request: async (t, p) => ({ ok: true, payload: { ok: true, dimension: 1024, items: p.items.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, 0)) })) } }) },
  })
  assert.equal((await embDirect.embedPassages('c3', rows.slice(0, 1))).ok, true)

  // circuit-open 不抛异常
  const embOpen = createRecallEmbedder({ pythonSidecar: { request: async () => ({ ok: false, code: 'circuit-open', reason: 'breaker' }) } })
  const rOpen = await embOpen.embedPassages('c3', rows)
  assert.equal(rOpen.ok, false)
  assert.equal(rOpen.code, 'circuit-open')

  // 长度 512 坏向量
  const embShort = createRecallEmbedder({
    pythonSidecar: { request: async (t, p) => ({ ok: true, frame: { payload: { ok: true, dimension: 1024, items: p.items.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: new Array(512).fill(0.04) })) } } }) },
  })
  const rShort = await embShort.embedPassages('c3', rows)
  assert.equal(rShort.ok, false)
  assert.equal(rShort.code, 'invalid-vector')

  // 1024 维但范数=5 未归一向量拒绝
  const embUnnorm = createRecallEmbedder({
    pythonSidecar: { request: async (t, p) => ({ ok: true, frame: { payload: { ok: true, dimension: 1024, items: p.items.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, 0, 5)) })) } } }) },
  })
  const rUnn = await embUnnorm.embedPassages('c3', rows)
  assert.equal(rUnn.ok, false)
  assert.equal(rUnn.code, 'invalid-vector')

  // chunkId 与请求不一致拒绝
  const embMismatch = createRecallEmbedder({
    pythonSidecar: { request: async (t, p) => ({ ok: true, frame: { payload: { ok: true, dimension: 1024, items: p.items.map((it) => ({ itemId: it.itemId, chunkId: 'WRONG-' + it.chunkId, vector: Array.from(unitVec(1024, 0)) })) } } }) },
  })
  assert.equal((await embMismatch.embedPassages('c3', rows)).code, 'invalid-vector')

  // 部分批次成功后第 2 批失败 -> partialResults 含第 1 批但不冒充全批成功
  let batchIdx = 0
  const embPartial = createRecallEmbedder({
    pythonSidecar: {
      request: async (t, p) => {
        batchIdx++
        if (batchIdx === 2) return { ok: false, code: 'embed-failed' }
        return { ok: true, frame: { payload: { ok: true, dimension: 1024, items: p.items.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, 0)) })) } } }
      },
    },
  })
  const rPart = await embPartial.embedPassages('c3', Array.from({ length: 18 }, (_, i) => ({ itemId: 'pi' + i, chunkId: 'pc' + i, text: 't' })))
  assert.equal(rPart.ok, false)
  assert.equal(rPart.code, 'embed-failed')
  assert.equal(rPart.partialResults.length, 8)
})

await test('C3 query 与 chunk 预算严守 Python 480/240 token 硬校验(超线 mock 整批拒 item-too-long)', async () => {
  const est = (s) => {
    let han = 0
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0x3400 && c <= 0x9fff) han++ }
    return s.length ? Math.ceil(han + (s.length - han) / 4) : 0
  }
  // 模拟真实 Python sidecar 硬校验: passage >480 token 或 >1800 字符拒; query >240 token 或 >1800 字符拒
  const pythonSidecar = {
    request: async (type, payload) => {
      for (const it of payload.items) {
        if (payload.mode === 'passage') {
          if (est(it.text) > 480 || it.text.length > 1800) return { ok: false, code: 'item-too-long', reason: 'passage-too-long' }
        } else if (payload.mode === 'query') {
          if (est(it.text) > 240 || it.text.length > 1800) return { ok: false, code: 'item-too-long', reason: 'query-too-long' }
        }
      }
      const items = payload.items.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, 1)) }))
      return { ok: true, frame: { payload: { ok: true, dimension: 1024, normalization: 'l2', items } } }
    },
  }
  const emb = createRecallEmbedder({ pythonSidecar })
  // 2000 纯汉字 query -> 最多前 210 字
  const qHan = await emb.embedQuery('c3', '汉'.repeat(2000))
  assert.equal(qHan.ok, true, '2000 汉字 query 不应触发 item-too-long')
  // 3000 英文 query -> 最多前 420 字符
  const qEn = await emb.embedQuery('c3', 'abcdefghij'.repeat(300))
  assert.equal(qEn.ok, true)
  // 中英混合 query 同时受双限
  const qMix = await emb.embedQuery('c3', '这是一个混合 Query with English words 混合内容测试。'.repeat(150))
  assert.equal(qMix.ok, true)

  // 直接断言发出的请求文本长度满足双上限
  const sent = []
  const spy = createRecallEmbedder({
    pythonSidecar: {
      request: async (t, p) => {
        sent.push({ mode: p.mode, text: p.items[0].text })
        return { ok: true, frame: { payload: { ok: true, dimension: 1024, items: [{ itemId: p.items[0].itemId, chunkId: p.items[0].chunkId, vector: Array.from(unitVec(1024, 1)) }] } } }
      },
    },
  })
  await spy.embedQuery('c3', '汉'.repeat(2000))
  assert.equal(sent[0].text.length, 210)
  await spy.embedQuery('c3', 'x'.repeat(2000))
  assert.equal(sent[1].text.length, 420)

  // chunkForC3 切出的块直接喂给 embedPassages -> 通过 480 token 硬校验, 且超 8 块自动分批
  const { chunkForC3 } = await import('../../lib/recall-chunker.js')
  const longHan = '这是一段全中文正文用来检验切块后送入 BGE-M3 嵌入时不会触发 token 上限错误。'.repeat(400)
  const c3Chunks = chunkForC3(longHan).chunks
  assert.ok(c3Chunks.length > 8 && c3Chunks.length <= 24)
  const pRes = await emb.embedPassages('c3', c3Chunks.map((text, i) => ({ itemId: 'same', chunkId: 'c' + i, text })))
  assert.equal(pRes.ok, true, 'C3 chunks 全部通过 480 token 硬校验: ' + JSON.stringify(pRes))
  assert.equal(pRes.results.length, c3Chunks.length)
})

await test('Embedder C3 同一 item 多块逆序响应优先按 chunkId 精确匹配', async () => {
  // 同一 itemId 的 4 个不同 chunkId, 响应按逆序返回且每个 chunk 的向量方向不同
  const batch = [0, 1, 2, 3].map((k) => ({ itemId: 'same-item', chunkId: 'same-item/chunk-' + k, text: '第' + k + '块文本' }))
  const sidecar = {
    request: async (type, payload) => {
      assert.equal(payload.mode, 'passage')
      const items = payload.items.slice().reverse().map((it) => {
        const k = Number(it.chunkId.split('-').pop())
        return { itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, k + 10)) }
      })
      return { ok: true, frame: { type: 'recall_embed_result', payload: { ok: true, dimension: 1024, normalization: 'l2', items } } }
    },
  }
  const emb = createRecallEmbedder({ pythonSidecar: sidecar })
  const r = await emb.embedPassages('c3', batch)
  assert.equal(r.ok, true, '同 item 多块逆序响应不应报 chunkId-mismatch: ' + JSON.stringify(r.reason))
  assert.equal(r.results.length, 4)
  for (let k = 0; k < 4; k++) {
    assert.equal(r.results[k].itemId, 'same-item')
    assert.equal(r.results[k].chunkId, 'same-item/chunk-' + k)
    assert.equal(r.results[k].vector[k + 10], 1, '第 k 块必须拿回属于自己的向量')
  }

  // 乱序且返回顺序任意打乱(非纯逆序)
  const permSidecar = {
    request: async (t2, p) => {
      const picked = [p.items[2], p.items[0], p.items[3], p.items[1]]
      const items = picked.map((it) => {
        const k = Number(it.chunkId.split('-').pop())
        return { itemId: it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, k + 10)) }
      })
      return { ok: true, frame: { payload: { ok: true, dimension: 1024, items } } }
    },
  }
  const rp = await createRecallEmbedder({ pythonSidecar: permSidecar }).embedPassages('c3', batch)
  assert.equal(rp.ok, true)
  for (let k = 0; k < 4; k++) assert.equal(rp.results[k].vector[k + 10], 1)

  // 负路径: chunkId 存在但对应了错误的 itemId -> 拒绝
  const wrongItemSidecar = {
    request: async (t2, p) => {
      const items = p.items.map((it, idx) => ({
        itemId: idx === 0 ? 'other-item' : it.itemId, chunkId: it.chunkId, vector: Array.from(unitVec(1024, 0)),
      }))
      return { ok: true, frame: { payload: { ok: true, dimension: 1024, items } } }
    },
  }
  const rw = await createRecallEmbedder({ pythonSidecar: wrongItemSidecar }).embedPassages('c3', batch)
  assert.equal(rw.ok, false)
  assert.equal(rw.code, 'invalid-vector')

  // 负路径: 响应里给了未知 chunkId -> 拒绝
  const wrongChunkSidecar = {
    request: async (t2, p) => {
      const items = p.items.map((it, idx) => ({
        itemId: it.itemId, chunkId: idx === 1 ? 'UNKNOWN-CHUNK' : it.chunkId, vector: Array.from(unitVec(1024, 0)),
      }))
      return { ok: true, frame: { payload: { ok: true, dimension: 1024, items } } }
    },
  }
  assert.equal((await createRecallEmbedder({ pythonSidecar: wrongChunkSidecar }).embedPassages('c3', batch)).code, 'invalid-vector')

  // 兼容旧响应: 明确不带 chunkId 时回退按 itemId 匹配
  const noChunkSidecar = {
    request: async (t2, p) => {
      const items = p.items.map((it) => ({
        itemId: it.itemId, vector: Array.from(unitVec(1024, 0)),
      }))
      return { ok: true, frame: { payload: { ok: true, dimension: 1024, items } } }
    },
  }
  const rOld = await createRecallEmbedder({ pythonSidecar: noChunkSidecar }).embedPassages('c3', batch)
  assert.equal(rOld.ok, true)
  assert.equal(rOld.results.length, 4)
})
await test('真实链路 scheduler -> embedder -> pools -> 落盘重载 -> scorePool 串联(含同 item 多块逆序)', async () => {
  const root = fs.mkdtempSync('C:/Windows/Temp/recall-p1-chain-')
  let sched = null
  try {
    const pools = createRecallVectorPools({ cacheDir: root })
    // 用真 createRecallEmbedder 包装 mock 底层句柄: C3 响应乱序返回且同 item 4 个不同 chunk 各给不同正交方向
    const makeDir = (dim, hot) => { const v = new Array(dim).fill(0); v[hot % dim] = 1; return v }
    const embedder = createRecallEmbedder({
      c2Engine: {
        embedQuery: async () => makeDir(384, 3),
        embedPassages: async (texts) => texts.map((tx, idx) => makeDir(384, (tx.length + idx) % 20 + 1)),
      },
      pythonSidecar: {
        request: async (type, payload) => {
          const items = payload.items.slice().reverse().map((it) => {
            let hot = 5
            for (let i = 0; i < it.text.length; i++) hot = (hot * 31 + it.text.charCodeAt(i)) % 900 + 1
            return { itemId: it.itemId, chunkId: it.chunkId, vector: makeDir(1024, hot) }
          })
          return { ok: true, frame: { type: 'recall_embed_result', payload: { schemaVersion: 1, requestId: payload.requestId, ok: true, dimension: 1024, normalization: 'l2', items } } }
        },
      },
    })
    sched = createRecallScheduler({ pools, embedder, memoryCheck: () => ({ availableBytes: 8 * 1024 ** 3, workerRssBytes: 3.6 * 1024 ** 3 }) })
    const items = Array.from({ length: 4 }, (_, i) => ({
      itemId: 'evt:e' + i,
      parentId: null,
      sourceId: 'src-main',
      contentHash: 'hash-' + i,
      embedText: ('关于事件' + i + '的向量检索与分块嵌入测试正文，包含检查点细节和结论。\n\n').repeat(6),
    }))
    // 同时入 C2 和 C3 后台, C3 单 item 多块且响应逆序
    sched.enqueueBackground('c3', items)
    sched.enqueueBackground('c2', items)
    const drained = await waitUntil(() => {
      const st = sched.status()
      return st.queueSizes.c2 === 0 && st.queueSizes.c3 === 0 && st.stats.failedBatches === 0 && !st.inFlightBackground
    }, 5000)
    assert.equal(drained, true, '真实链路后台排空且无失败批次: ' + JSON.stringify(sched.status()))
    const c3Map = pools.scorePool('c3', new Float32Array(1024).map((_, i) => (i === 6 ? 1 : 0)))
    void c3Map
    for (const it of items) {
      assert.ok(pools.coverageOf('c3', []).percent === 1)
      assert.ok(pools.scorePool('c3', unitVec(1024, 0)).has(it.itemId), 'C3 池包含 ' + it.itemId)
      assert.ok(pools.scorePool('c2', unitVec(384, 1)).has(it.itemId), 'C2 池包含 ' + it.itemId)
    }

    // 前台查新 item 立即落池并可被 scorePool 命中
    const fgItem = { itemId: 'evt:fg-live', sourceId: 'src-main', contentHash: 'hf-live', embedText: '前台实时嵌入验证专用文本' }
    const fgRes = await sched.ensureForeground('c2', [fgItem], { timeoutMs: 1500 })
    assert.equal(fgRes.embedded, 1)
    assert.equal(fgRes.timedOut, false)
    assert.equal(pools.scorePool('c2', unitVec(384, 0)).has('evt:fg-live'), true)

    // 落盘重载后向量完整且维度严格正确
    const sv = await pools.saveToDisk()
    assert.equal(sv.ok, true)
    const poolsReload = createRecallVectorPools({ cacheDir: root })
    const ld = await poolsReload.loadFromDisk()
    assert.equal(ld.corruptPages, 0)
    assert.ok(ld.loadedVectors >= 5)
    assert.ok(poolsReload.scorePool('c3', unitVec(1024, 0)).has('evt:e0'))
    assert.ok(poolsReload.scorePool('c2', unitVec(384, 0)).has('evt:fg-live'))
  } finally {
    if (sched) sched.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await test('调度器遇到缺块响应时不拿兄弟块向量顶替(该 item 不写残缺覆盖)', async () => {
  const pools = createRecallVectorPools()
  let callNo = 0
  const sched = createRecallScheduler({
    pools,
    embedder: {
      embedPassages: async (poolName, rows) => {
        callNo++
        // 故意只返回第 1 个 chunk 的向量, 丢掉其余 chunk
        return { ok: true, results: rows.slice(0, 1).map((r) => ({ itemId: r.itemId, chunkId: r.chunkId, vector: unitVec(1024, 0) })) }
      },
    },
  })
  try {
    const multi = '第一句很长用来凑成多块内容甲。\n\n'.repeat(30) + '第二段独立内容。'.repeat(100)
    sched.enqueueBackground('c3', [{ itemId: 'incomplete-item', contentHash: 'hi1', embedText: multi, chunkOpts: { maxContentChars: 100 } }])
    await sleep(200)
    assert.equal(pools.scorePool('c3', unitVec(1024, 0)).has('incomplete-item'), false, '缺块时绝不把部分块或错块向量写进池')
    assert.ok(sched.status().stats.failedBatches >= 1)
    void callNo
  } finally {
    sched.dispose()
  }
})
await test('Embedder C2: 维度校验、防御性归一、抛错/空值与超时保护', async () => {
  const rawNonUnit = new Array(384).fill(0).map((_, i) => (i < 2 ? 3 : 0)) // 范数 sqrt(18)
  const emb = createRecallEmbedder({
    c2Engine: {
      embedQuery: async () => rawNonUnit,
      embedPassages: async (texts) => texts.map(() => rawNonUnit),
    },
  })
  const q = await emb.embedQuery('c2', 'hi')
  assert.equal(q.ok, true)
  assert.ok(q.vector instanceof Float32Array && q.vector.length === 384)
  assert.ok(Math.abs(Math.hypot(...q.vector) - 1) < 1e-6)
  const p = await emb.embedPassages('c2', Array.from({ length: 35 }, (_, i) => ({ itemId: 'c2i' + i, chunkId: 'c2c' + i, text: 't' + i })))
  assert.equal(p.ok, true)
  assert.equal(p.results.length, 35, 'C2 自动按 32 分批: 32+3')

  const embThrow = createRecallEmbedder({ c2Engine: { embedQuery: async () => { throw new Error('worker dead') }, embedPassages: async () => { throw new Error('boom') } } })
  assert.deepEqual(await embThrow.embedQuery('c2', 'hi'), { ok: false, code: 'c2-unavailable' })
  assert.equal((await embThrow.embedPassages('c2', [{ itemId: 'a', chunkId: 'c', text: 't' }])).ok, false)

  const embNull = createRecallEmbedder({ c2Engine: { embedQuery: async () => null } })
  assert.equal((await embNull.embedQuery('c2', 'hi')).ok, false)

  const embSlow = createRecallEmbedder({ c2Engine: { embedQuery: () => new Promise(() => {}), embedPassages: () => new Promise(() => {}) } })
  const t0 = Date.now()
  const slowRes = await embSlow.embedQuery('c2', 'hi', { timeoutMs: 40 })
  assert.equal(slowRes.ok, false)
  assert.equal(slowRes.code, 'timeout')
  assert.ok(Date.now() - t0 < 500)
  const slowP = await embSlow.embedPassages('c2', [{ itemId: 'a', chunkId: 'c', text: 't' }], { timeoutMs: 40 })
  assert.deepEqual({ ok: slowP.ok, code: slowP.code }, { ok: false, code: 'timeout' })
})

await test('调度器: 后台并发恒为 1、前台插队优先、超时保留后台任务', async () => {
  const pools = createRecallVectorPools()
  let inFlight = 0
  let maxConcurrent = 0
  let bgStartedBeforeFg = 0
  const embOrder = []
  const embedder = {
    embedPassages: async (poolName, rows) => {
      inFlight++
      maxConcurrent = Math.max(maxConcurrent, inFlight)
      const isFg = rows.some((r) => r.itemId.startsWith('fg-'))
      embOrder.push(isFg ? 'fg' : 'bg-' + poolName)
      try {
        await sleep(isFg ? 5 : 12)
        return {
          ok: true,
          results: rows.map((r) => ({ itemId: r.itemId, chunkId: r.chunkId, vector: unitVec(poolName === 'c2' ? 384 : 1024, 0) })),
        }
      } finally {
        inFlight--
      }
    },
  }
  const sched = createRecallScheduler({ pools, embedder })
  try {
    const c2Items = Array.from({ length: 8 }, (_, i) => ({ itemId: 'bg-c2-' + i, contentHash: 'h' + i, embedText: 'C2 后台文本 ' + i }))
    const c3Items = Array.from({ length: 6 }, (_, i) => ({ itemId: 'bg-c3-' + i, contentHash: 'h' + i, embedText: 'C3 后台文本 ' + i }))
    // 同一 contentHash 重复入队去重
    assert.equal(sched.enqueueBackground('c2', c2Items), 8)
    assert.equal(sched.enqueueBackground('c2', c2Items), 0)
    sched.enqueueBackground('c3', c3Items)

    // 等后台先跑起来后插前台
    await sleep(5)
    const fgP = sched.ensureForeground('c3', [{ itemId: 'fg-target', contentHash: 'hf', embedText: '前台急查内容' }], { timeoutMs: 1500 })
    const fgRes = await fgP
    assert.equal(fgRes.timedOut, false)
    assert.equal(fgRes.embedded, 1)
    assert.equal(pools.scorePool('c3', unitVec(1024, 0)).has('fg-target'), true)

    const drained = await waitUntil(() => {
      const s = sched.status()
      return s.queueSizes.c2 === 0 && s.queueSizes.c3 === 0 && !s.inFlightBackground && inFlight === 0
    }, 5000)
    assert.equal(drained, true)
    assert.equal(maxConcurrent, 1, '任意时刻后台并发不超过 1')
    // 检查在 fg 完成之后启动的后台批次排在 fg 之后(即 fg 插队后下一个批次应是 fg)
    const bgIdx = embOrder.findIndex((x) => x.startsWith('bg-'))
    const fgIdx = embOrder.indexOf('fg')
    assert.ok(bgIdx >= 0 && fgIdx > bgIdx, '前台批次已执行: ' + embOrder.join(','))
    void bgStartedBeforeFg

    const c2Cov = pools.coverageOf('c2', [])
    void c2Cov
    for (let i = 0; i < 8; i++) assert.equal(pools.scorePool('c2', unitVec(384, 0)).has('bg-c2-' + i), true)
    for (let i = 0; i < 6; i++) assert.equal(pools.scorePool('c3', unitVec(1024, 0)).has('bg-c3-' + i), true)
    const st = sched.status()
    assert.equal(st.inFlightBackground, false)
    assert.ok(st.stats.embeddedBatches > 0 && st.stats.embeddedItems >= 14)

    // ensureForeground 超时后后台继续嵌完, 不白扔任务
    const slowSched = createRecallScheduler({
      pools,
      embedder: {
        embedPassages: async (poolName, rows) => {
          await sleep(150)
          return { ok: true, results: rows.map((r) => ({ itemId: r.itemId, chunkId: r.chunkId, vector: unitVec(poolName === 'c2' ? 384 : 1024, 0) })) }
        },
      },
    })
    try {
      const tTimeout = await slowSched.ensureForeground('c2', [{ itemId: 'slow-fg-item', contentHash: 'hs', embedText: '慢任务内容' }], { timeoutMs: 30 })
      assert.equal(tTimeout.timedOut, true)
      assert.equal(tTimeout.embedded, 0)
      const laterDone = await waitUntil(() => pools.scorePool('c2', unitVec(384, 0)).has('slow-fg-item'), 2000)
      assert.equal(laterDone, true, '超时保留的后台任务稍后仍完成嵌入')

      // signal abort 不抛异常
      const ac = new AbortController()
      ac.abort()
      const ab = await slowSched.ensureForeground('c2', [{ itemId: 'ab-item', contentHash: 'ha', embedText: 'x' }], { signal: ac.signal })
      assert.equal(typeof ab.timedOut, 'boolean')
    } finally {
      slowSched.dispose()
    }
  } finally {
    sched.dispose()
  }
})

await test('调度器: C3 内存保护门暂停/恢复而 C2 不受影响 + 失败退避防刷爆', async () => {
  const mem = { availableBytes: 1 * 1024 ** 3, workerRssBytes: 4.8 * 1024 ** 3 }
  const pools = createRecallVectorPools()
  let c3Calls = 0
  const embedder = {
    embedPassages: async (poolName, rows) => {
      if (poolName === 'c3') c3Calls++
      await sleep(5)
      return { ok: true, results: rows.map((r) => ({ itemId: r.itemId, chunkId: r.chunkId, vector: unitVec(poolName === 'c2' ? 384 : 1024, 0) })) }
    },
  }
  const sched = createRecallScheduler({ pools, embedder, memoryCheck: () => mem })
  try {
    sched.enqueueBackground('c2', Array.from({ length: 4 }, (_, i) => ({ itemId: 'mem-c2-' + i, contentHash: 'h' + i, embedText: 'C2正常跑' })))
    sched.enqueueBackground('c3', Array.from({ length: 4 }, (_, i) => ({ itemId: 'mem-c3-' + i, contentHash: 'h' + i, embedText: 'C3被暂停' })))

    const c2Done = await waitUntil(() => {
      const s = pools.scorePool('c2', unitVec(384, 0))
      return [0, 1, 2, 3].every((i) => s.has('mem-c2-' + i))
    }, 2000)
    assert.equal(c2Done, true, 'C3 暂停时 C2 照常嵌入完成')
    await sleep(200)
    assert.equal(c3Calls, 0, 'C3 后台未派发')
    assert.equal(sched.status().c3PausedReason, 'memory-headroom')
    assert.equal(pools.scorePool('c3', unitVec(1024, 0)).size, 0)

    // 条件恢复 -> 自动继续 C3
    mem.availableBytes = 8 * 1024 ** 3
    mem.workerRssBytes = 3.5 * 1024 ** 3
    const c3Resumed = await waitUntil(() => pools.scorePool('c3', unitVec(1024, 0)).size === 4, 3000)
    assert.equal(c3Resumed, true, '内存恢复后 C3 自动继续嵌入')
    assert.equal(sched.status().c3PausedReason, null)

    // RSS >= 5.0GiB 同样暂停 C3
    mem.workerRssBytes = 5.2 * 1024 ** 3
    sched.enqueueBackground('c3', [{ itemId: 'mem-c3-high-rss', contentHash: 'hr', embedText: '高RSS测试' }])
    await sleep(200)
    assert.equal(sched.status().c3PausedReason, 'memory-headroom')
    assert.equal(pools.scorePool('c3', unitVec(1024, 0)).has('mem-c3-high-rss'), false)
  } finally {
    sched.dispose()
  }

  // 失败退避: 500ms 内失败重试调用次数 < 5
  let failCalls = 0
  const failSched = createRecallScheduler({
    pools: createRecallVectorPools(),
    embedder: { embedPassages: async () => { failCalls++; return { ok: false, code: 'circuit-open' } } },
  })
  try {
    failSched.enqueueBackground('c3', Array.from({ length: 6 }, (_, i) => ({ itemId: 'fail-' + i, contentHash: 'f' + i, embedText: '总是失败' })))
    await sleep(500)
    assert.ok(failCalls >= 1 && failCalls < 5, '退避生效, 500ms 内调用次数=' + failCalls)
    assert.ok(failSched.status().stats.failedBatches >= 1)
  } finally {
    failSched.dispose()
  }
})

console.log(`\nSUMMARY pass=${pass} fail=${fail}`)
if (fail > 0) {
  for (const f of failures) console.error(f.err)
  process.exit(1)
}
}

main().catch((e) => { console.error(e); process.exit(1) })
