import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  CHUNK_MAX_PER_ITEM,
  C2_CHUNK_MAX_CHARS,
  C3_CHUNK_MAX_CHARS,
  C2_CHUNK_POLICY_VERSION,
  C3_CHUNK_POLICY_VERSION,
  cleanEmbedText,
  buildQueryCanonical,
  chunkForC2,
  chunkForC3,
  computeChunkId,
} from '../../lib/recall-chunker.js'
import { lexicalScoreOf, competitionRanks, fuseRecallResults } from '../../lib/recall-rank-v2.js'

let pass = 0
let fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name) }
  catch (err) { fail++; failures.push({ name, err: err && err.stack ? err.stack : String(err) }); console.error('FAIL ' + name + ': ' + (err && err.message)) }
}

const shaHex = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const estTokens = (s) => {
  let han = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0x3400 && c <= 0x9fff) han++
  }
  return s.length ? Math.max(1, Math.ceil(han + (s.length - han) / 4)) : 0
}

test('常量与清洗 cleanEmbedText / 负路径空值', () => {
  assert.equal(CHUNK_MAX_PER_ITEM, 24)
  assert.equal(C2_CHUNK_MAX_CHARS, 900)
  assert.equal(C3_CHUNK_MAX_CHARS, 720)
  assert.equal(C2_CHUNK_POLICY_VERSION, 'recall-e5-v1')
  assert.equal(C3_CHUNK_POLICY_VERSION, 'recall-bge-v1')
  assert.equal(cleanEmbedText(null), '')
  assert.equal(cleanEmbedText(undefined), '')
  const cleaned = cleanEmbedText('  <!-- secret -->第一段e\u0301ccent  \r\n\r\n\r\n第二段 <!-- inline --> <!--\n多行\n-->\ndsh-status: superseded\n第三段\n<!-- 独立注释行 -->  ')
  assert.ok(cleaned.includes('éccent'))
  assert.ok(!cleaned.includes('secret') && !cleaned.includes('inline') && !cleaned.includes('多行') && !cleaned.includes('独立注释行'))
  assert.ok(!cleaned.includes('dsh-status'))
  assert.ok(!cleaned.includes('\n\n\n') && cleaned.startsWith('第一段') && cleaned.endsWith('第三段'))
})

test('buildQueryCanonical 短查询与 2000 字超长截断', () => {
  const shortQ = buildQueryCanonical('  如何优化   内存召回？\n')
  assert.deepEqual(shortQ, { text: '如何优化 内存召回？', truncated: false })
  const long = '首句说明整体背景与目标。' + '中间冗余填充文字用来拉长长度没有特定停用词过滤问题。'.repeat(50) + ' 尾实体Alpha Beta 内存阈值2GiB 向量池 ' + '尾'.repeat(1800)
  const res = buildQueryCanonical(long)
  assert.equal(res.truncated, true)
  assert.ok(res.text.length <= 900 && res.text.length > 0)
  assert.ok(res.text.startsWith('首句说明整体背景与目标。'))
  assert.ok(res.text.includes('alpha') || res.text.includes('beta') || res.text.includes('内存阈值2gib') || res.text.includes('向量池'))
  const singleHugeSentence = '超'.repeat(2000)
  const singleRes = buildQueryCanonical(singleHugeSentence)
  assert.equal(singleRes.truncated, true)
  assert.ok(singleRes.text.length <= 900)
})

test('chunkForC2 / chunkForC3 30,000 字窗口选取与首尾保留', () => {
  const para = (i) => `第${i}段 ` + '数据块内容甲乙丙丁。'.repeat(20) + '\n\n'
  let text = ''
  let i = 0
  while (text.length < 30500) text += para(i++)
  text = text.slice(0, 30000)
  const markerStart = '【原文唯一开头标记ALPHA001】'
  const markerEnd = '【原文唯一结尾标记OMEGA999】'
  const full = (markerStart + text).slice(0, 15000) + markerEnd + (markerStart + text + markerEnd).slice(15000 + markerEnd.length)
  const longText = (markerStart + text).padEnd(30000, '尾') + markerEnd
  void full

  const r2 = chunkForC2(longText)
  assert.equal(r2.chunkPolicyVersion, 'recall-e5-v1')
  assert.ok(r2.chunks.length <= 24 && r2.chunks.length > 0)
  assert.equal(r2.semanticTruncated, true)
  assert.ok(r2.coverageRatio > 0 && r2.coverageRatio < 1)
  assert.ok(r2.originalTokensEstimate > 0)
  for (const c of r2.chunks) assert.ok(c.length <= 900, 'C2 块超 900: ' + c.length)
  assert.ok(r2.chunks[0].startsWith(markerStart), '首块包含原文开头: ' + r2.chunks[0].slice(0, 40))
  assert.ok(r2.chunks[r2.chunks.length - 1].includes(markerEnd), '末块包含原文结尾')

  const r3 = chunkForC3(longText)
  assert.equal(r3.chunkPolicyVersion, 'recall-bge-v1')
  assert.ok(r3.chunks.length <= 24)
  assert.ok(r3.chunks.every((c) => c.length <= 720 && estTokens(c) <= 420))
  assert.ok(r3.chunks[0].includes(markerStart) && r3.chunks[r3.chunks.length - 1].includes(markerEnd))
  const hugeC3 = chunkForC3(longText.repeat(3))
  assert.equal(hugeC3.semanticTruncated, true)
  assert.ok(hugeC3.coverageRatio > 0 && hugeC3.coverageRatio < 1)
  assert.ok(hugeC3.chunks.every((c) => c.length <= 720 && estTokens(c) <= 420))

  // 纯汉字 2000 字: 1 汉字估算 1 token, 必须先撞 420 token 上限而非 720 字符上限
  const pureHan = chunkForC3('汉'.repeat(2000))
  assert.ok(pureHan.chunks.length >= 4, '2000 汉字按 420 token 预算至少切 5 段(24 块上限内): ' + pureHan.chunks.length)
  assert.equal(pureHan.semanticTruncated, false)
  for (const c of pureHan.chunks) {
    assert.ok(estTokens(c) <= 420, '纯汉字块估算 token 必须 <=420: ' + estTokens(c))
    assert.ok(c.length <= 420)
  }
  // 纯英文 3000 字符: 约 4 字符 1 token -> 先到 720 字符上限(720/4=180 <=420 token)
  const pureEn = chunkForC3('word '.repeat(700))
  assert.ok(pureEn.chunks.every((c) => c.length <= 720 && estTokens(c) <= 420))
  // 中英混排 + 长句无标点 + opts.maxContentChars 覆盖仍同时受 token 预算约束
  const mixed = chunkForC3('混合 English words 与汉字测试内容用于验证双重预算切分。'.repeat(200), { maxContentChars: 300 })
  assert.ok(mixed.chunks.length > 0)
  assert.ok(mixed.chunks.every((c) => c.length <= 300 && estTokens(c) <= 420))

  // 超长无标点单句硬切
  const noPunct = '无标点长句测试字符'.repeat(4000)
  const hard = chunkForC2(noPunct)
  assert.ok(hard.chunks.every((c) => c.length <= 900))
  assert.ok(hard.semanticTruncated === true)

  // <=24 块全部保留
  const small = chunkForC2('短文本内容一二。\n\n第二段。', { maxContentChars: 5 })
  assert.ok(small.chunks.length > 0 && small.chunks.length <= 24)
  assert.equal(small.semanticTruncated, false)
  assert.equal(small.coverageRatio, 1)
  const empty = chunkForC2('   <!-- only comment -->  ')
  assert.deepEqual(empty.chunks, [])
  assert.equal(empty.coverageRatio, 1)
})

test('computeChunkId 兄弟块平移不影响本块 ID, 本块改 1 字必变', () => {
  const base = { sourceId: 'src-1', itemId: 'it-1', embedderId: 'e5', projectionVersion: 'pv1', chunkPolicyVersion: 'recall-e5-v1', contentHash: 'ch0' }
  const texts = ['第一段固定内容。', '第二段固定内容。', '第三段固定内容。']
  const idBefore = texts.map((t, idx) => computeChunkId({ ...base, chunkOrdinal: idx, chunkTextHash: shaHex(t) }))
  // 在第 1 块前面插入一段新文字 -> 原第 2、3 块序号变为 2、3
  const afterInsert = ['插入的新前置段落。', ...texts]
  const idAfter = afterInsert.map((t, idx) => computeChunkId({ ...base, chunkOrdinal: idx, chunkTextHash: shaHex(t) }))
  assert.notEqual(idAfter[0], idBefore[0])
  assert.equal(idAfter[1], idBefore[0], '原第1块文本未变仅 ordinal+1 时 ID 不变')
  assert.equal(idAfter[2], idBefore[1], '原第2块文本未变 ID 不变')
  assert.equal(idAfter[3], idBefore[2], '原第3块文本未变 ID 不变')
  assert.match(idBefore[0], /^sha256:[0-9a-f]{64}$/)

  const modified = texts[1].slice(0, 2) + '变' + texts[1].slice(3)
  const idModified = computeChunkId({ ...base, chunkOrdinal: 1, chunkTextHash: shaHex(modified) })
  assert.notEqual(idModified, idBefore[1], '本块文字改 1 字 ID 改变')
  // 兼容直接传 chunkText
  assert.equal(computeChunkId({ ...base, chunkText: texts[1] }), idBefore[1])
})

test('lexicalScoreOf 零命中/关键词加权/全命中奖励/中文长句片段/负路径', () => {
  const item = { displayTitle: '向量检索优化方案', lexicalText: '使用向量池缓存。向量池可以复用向量。其他无关词。' }
  assert.equal(lexicalScoreOf(item, '量子力学波函数坍缩'), 0)
  assert.equal(lexicalScoreOf(null, 'query'), 0)
  assert.equal(lexicalScoreOf({}, ''), 0)
  const kw = lexicalScoreOf(item, '向量池 检索')
  const noTitleKw = lexicalScoreOf({ lexicalText: '向量池' }, '向量池 检索', ['向量池', '检索'])
  assert.ok(kw > 0 && kw > noTitleKw, '标题+多次命中得分更高: ' + kw + ' vs ' + noTitleKw)
  const partial = lexicalScoreOf({ lexicalText: '向量池出现在这里' }, '向量池 量子力学')
  const allHit = lexicalScoreOf({ lexicalText: '向量池与量子力学' }, '向量池 量子力学')
  assert.ok(allHit >= partial + 10 - 1e-9, '全部词项命中额外 +10')

  const noSpace = '向量检索分层优化与事件簇融合机制是如何设计的呢'
  const partialHan = lexicalScoreOf({ lexicalText: '这套向量检索分层优化方案着重解决性能问题' }, noSpace)
  const fullHan = lexicalScoreOf({ lexicalText: noSpace }, noSpace)
  assert.ok(partialHan > 0, '无空格中文长句部分片段命中得分 > 0')
  assert.ok(fullHan > partialHan && fullHan - partialHan <= 40)
})

test('competitionRanks 标准并列名次 1,1,3 且与顺序无关', () => {
  const a = competitionRanks([{ id: 'a', score: 10 }, { id: 'b', score: 10 }, { id: 'c', score: 5 }])
  const b = competitionRanks([{ id: 'c', score: 5 }, { id: 'b', score: 10 }, { id: 'a', score: 10 }])
  assert.equal(a.get('a'), 1)
  assert.equal(a.get('b'), 1)
  assert.equal(a.get('c'), 3)
  assert.deepEqual(Array.from(a.entries()).sort(), Array.from(b.entries()).sort())
  const four = competitionRanks([{ id: 'x', score: 1 }, { id: 'y', score: 3 }, { id: 'z', score: 3 }, { id: 'w', score: 0 }])
  assert.equal(four.get('y'), 1)
  assert.equal(four.get('z'), 1)
  assert.equal(four.get('x'), 3)
  assert.equal(four.get('w'), 4)
})

test('fuseRecallResults 跨臂 RRF + 事件簇 max 不被低分概览拖垮', () => {
  const itemsById = {
    'evt:E1': { itemId: 'evt:E1', kind: 'event-overview', eventId: 'E1', layerGroup: '事件与检查点', displayTitle: 'E1 概览' },
    'ck1': { itemId: 'ck1', kind: 'event-checkpoint', parentId: 'evt:E1', eventId: 'E1', checkpointIndex: 0, idemKey: 'ik0', displayText: '关键细节0', text: '细节正文0', layerGroup: '事件与检查点' },
    'N1': { itemId: 'N1', kind: 'fact', layerGroup: '项目笔记', sourceId: 's1', status: 'active' },
    'evt:E_good': { itemId: 'evt:E_good', kind: 'event-overview', eventId: 'E_good' },
    'ck_good': { itemId: 'ck_good', kind: 'event-checkpoint', parentId: 'evt:E_good', eventId: 'E_good', checkpointIndex: 2, idemKey: 'ikg', displayText: 'good 细节' },
    'sup1': { itemId: 'sup1', kind: 'fact', status: 'superseded', statusLabel: '已废弃', layerGroup: '日志' },
    'irrelevant': { itemId: 'irrelevant', kind: 'fact', status: 'active' },
  }

  // E1: ck1 在向量臂 rank=1, overview 在向量臂 rank=200; N1 词法臂 rank=1
  const c3Scores = new Map()
  for (let i = 1; i < 200; i++) c3Scores.set('filler' + i, 0.8 - i * 0.001)
  c3Scores.set('ck1', 0.85)
  c3Scores.set('evt:E1', 0.11) // 排在 200 个 filler 之后 = rank 201
  const lexScores = new Map([['N1', 20]])
  itemsById.filler199 = { itemId: 'filler199', kind: 'fact' }

  const fused = fuseRecallResults({
    lexicalScores: lexScores,
    c2Scores: new Map(),
    c3Scores,
    itemsById,
    limit: 500,
  })
  const e1Hit = fused.hits.find((h) => h.id === 'evt:E1')
  assert.ok(e1Hit, 'E1 事件簇进入结果')
  assert.equal(e1Hit.kind, 'event-cluster')
  assert.equal(e1Hit.layerGroup, '事件与检查点')
  const ckRank = e1Hit.arms.c3Rank // 簇内最小 rank = ck 的 rank
  assert.ok(ckRank <= 200, '簇内 arms 记录最佳检查点名次: ' + ckRank)
  // 手算 baseRRF (ck1=0.85 最高 -> c3Rank=1; evt:E1=0.11 低于全部 199 个 filler 与 ck1 -> c3Rank=201)
  const ckBase = 1.35 / (60 + 1)
  const ovRank = 201
  const ovBase = 1.35 / (60 + ovRank)
  console.log('E1 数值验证: overviewBase=' + ovBase.toFixed(6) + ', ckBase=' + ckBase.toFixed(6) + ', clusterScore=' + e1Hit.score.toFixed(6))
  assert.ok(Math.abs(e1Hit.score - Math.max(ovBase, ckBase)) < 1e-12, 'E1 簇分数等于 max(overviewBase, ckBase): ' + e1Hit.score)
  assert.ok(e1Hit.bestCheckpoint && e1Hit.bestCheckpoint.itemId === 'ck1')
  assert.equal(e1Hit.bestCheckpoint.checkpointIndex, 0)
  assert.equal(e1Hit.bestCheckpoint.idemKey, 'ik0')
  assert.equal(e1Hit.retainSelectors.length, 1)

  // A3 反例: ck 排第 3 而概览不在向量臂 -> 簇分必须大于把 overview 以低名次硬 RRF 加入时的旧分数
  const lexGood = new Map([['ck_good', 30]])
  const c3Good = new Map([['f1', 0.9], ['f2', 0.8], ['ck_good', 0.7]])
  itemsById.f1 = { itemId: 'f1', kind: 'fact' }
  itemsById.f2 = { itemId: 'f2', kind: 'fact' }
  const goodRes = fuseRecallResults({ lexicalScores: lexGood, c3Scores: c3Good, itemsById, limit: 50 })
  const goodHit = goodRes.hits.find((h) => h.id === 'evt:E_good')
  const ckBestBase = 1.35 / (60 + 3) + 1.0 / (60 + 1)
  const overviewOldLowRankRrf = 1.35 / (60 + 999) // 若把概览以很低名次硬塞进向量 RRF
  assert.ok(goodHit, 'E_good 事件簇存在')
  assert.ok(goodHit.score > overviewOldLowRankRrf && goodHit.score >= ckBestBase - 1e-12)

  // learnedFactorOf=100 绝不把臂外无关条目抬进榜
  const withFactor = fuseRecallResults({ lexicalScores: new Map([['N1', 5]]), itemsById, learnedFactorOf: () => 100, limit: 10 })
  assert.ok(!withFactor.hits.some((h) => h.id === 'irrelevant'))
  const n1FactorHit = withFactor.hits.find((h) => h.id === 'N1')
  assert.ok(n1FactorHit && n1FactorHit.score === (1.0 / 61) * 100)

  // superseded 条目照常返回并带 status/statusLabel
  const supRes = fuseRecallResults({ c2Scores: { sup1: 0.42 }, itemsById, limit: 10 })
  const supHit = supRes.hits.find((h) => h.id === 'sup1')
  assert.ok(supHit && supHit.status === 'superseded' && supHit.statusLabel)
  assert.ok(supHit.arms.c2Rank === 1 && supHit.matchedVia.includes('c2'))
})

console.log(`\nSUMMARY pass=${pass} fail=${fail}`)
if (fail > 0) {
  for (const f of failures) console.error(f.err)
  process.exit(1)
}
