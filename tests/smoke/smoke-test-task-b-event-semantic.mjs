/**
 * 任务 B（3.5 第一阶段）· 事件语义分析只读派生层单测 + 静态边界守卫。
 *
 * 覆盖：
 *   A 语义单元：事件 + 派生阶段（检查点四段 + 时间窗解释层）、零检查点事件整段回退、时间范围过滤、不修改输入；
 *   B 关键词图：中英混合分词、TF-IDF 归一、字段出处、rel 边与正 PMI 共现边、确定性；
 *   C 只读候选：词法模式（无 dense 不伪造语义分）与融合模式 0.7/0.3 公式、共享关键词依据、来源字段；
 *   D 语义空间：2D PCA 确定性、边界输入安全、相似度以原始向量（不依赖投影）；
 *   E 降级：embed 抛错/缺失 ⇒ semantic.ready=false，词法候选与关键词图仍可用；
 *   F 缓存：独立派生文件首跑写入、二跑命中零嵌入调用、损坏缓存容错；
 *   G 静态边界：只读页签注册、无写接口调用、/state 只读分支、无新增路由常量。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EVENT_SEMANTIC_VERSION, EVENT_SEMANTIC_DEFAULTS, buildSemanticUnits, tokenizeText,
  buildLexicalModel, buildKeywordGraph, buildCandidates, projectVectors2D, embeddingKey,
  loadEmbeddingCache, saveEmbeddingCache, embedUnitsWithCache, buildEventSemanticPayload,
} from '../../lib/event-semantic.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
let passed = 0
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  ok - ' + msg) }
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; console.log('  ok - ' + msg) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-es-unit-'))
try {
  // ── A 语义单元 ───────────────────────────────────────────────
  console.log('== A 语义单元（事件 + 派生阶段） ==')
  const t0 = 1_790_000_000_000
  const events = [
    {
      id: 'evt_alpha', name: '修复登录重试风暴', summary: 'limit login retry backoff', status: 'active',
      startMs: t0, createdAt: t0, updatedAt: t0 + 4000,
      sections: { goal: '让登录重试有指数退避', doing: '调小 retry 窗口', deadend: '旧网关固定 5 秒', next: '补集成测试' },
      checkpoints: [
        { at: t0 + 1000, kind: 'progress', goal: '定位 retry 风暴', state: '复现成功', dead: '', next: '加 backoff', text: 'retry storm reproduced' },
        { at: t0 + 3000, kind: 'deadend', goal: '确认网关限制', state: '网关固定重试', dead: '旧网关超时 5s 阻断', next: '绕过网关', text: 'gateway timeout blocked' },
      ],
      userPercept: [{ at: t0 + 500, text: '用户补充：只有移动端复现' }, { at: t0 + 9000, text: '范围外事件' }],
      agentTrace: [{ at: t0 + 1500, action: '读取登录日志', result: '发现 429 重试堆积' }],
      sharedGround: [{ at: t0 + 3100, claim: '确认限流阈值过低', correction: '阈值是 20 rps' }],
      commitments: [{ at: t0 + 3200, promise: '明天前给出修复', boundary: '不改网关配置' }],
      constraints: ['不得修改生产配置'],
      rationale: '同属登录稳定性问题', outcomes: [{ text: '形成退避方案' }],
    },
    {
      id: 'evt_beta', name: '整理发布清单', summary: 'release checklist', status: 'closed',
      startMs: t0 + 86400000 * 10, createdAt: t0 + 86400000 * 10, updatedAt: t0 + 86400000 * 10 + 10,
      sections: { goal: '发布前核对清单', doing: '', deadend: '', next: '' },
      checkpoints: [],
      userPercept: [], agentTrace: [], sharedGround: [], commitments: [], constraints: [],
    },
  ]
  const snapshot = JSON.stringify(events)
  const built = buildSemanticUnits(events)
  eq(built.totalEvents, 2, 'totalEvents 统计输入事件数')
  eq(built.units.map((u) => u.id), ['evt_alpha', 'evt_alpha#s1', 'evt_alpha#s2', 'evt_beta', 'evt_beta#s1'], '事件单元 + 每检查点派生阶段 + 零检查点整段回退')
  const evUnit = built.units[0], s1 = built.units[1], s2 = built.units[2], fb = built.units[4]
  eq([evUnit.kind, s1.kind, s1.stageOrigin, s1.stageIndex, fb.stageOrigin], ['event', 'stage', 'checkpoints', 1, 'event-fallback'], '单元类型与阶段来源标注')
  ok(s1.sourceFields.includes('checkpoints[0].goal') && s1.sourceFields.includes('checkpoints[0].text') && s1.sourceFields.includes('agentTrace[0].action'), '阶段来源字段含检查点四段/原文与时间窗内解释层')
  ok(!s1.sourceFields.some((f) => f.includes('userPercept[1]')), '阶段时间窗只纳入 [c_i.at, c_{i+1}.at) 内条目')
  ok(s2.sourceFields.includes('sharedGround[0].claim') && s2.sourceFields.includes('commitments[0].promise'), '后一阶段纳入共享事实与承诺，且 userPercept[0] 不再重复出现')
  ok(!s2.sourceFields.some((f) => f.includes('userPercept[0]')), '前一阶段条目不会串入下一阶段')
  ok(evUnit.sourceFields.includes('sections.goal') && evUnit.sourceFields.includes('outcomes[0]') && evUnit.sourceFields.includes('constraints[0]'), '事件单元覆盖 sections/outcome/rationale/约束')
  ok(fb.sourceFields.includes('sections.goal') && fb.title.includes('整事件'), '零检查点事件回退为整事件阶段且来源仍为 sections')
  ok(built.units.every((u) => typeof u.textHash === 'string' && u.textHash.length === 16), '每个单元有短文本哈希')
  eq(JSON.stringify(events), snapshot, '构建单元不修改输入事件对象')
  const filtered = buildSemanticUnits(events, { fromMs: t0 + 86400000 * 5, toMs: t0 + 86400000 * 11 })
  eq(filtered.units.map((u) => u.id), ['evt_beta', 'evt_beta#s1'], '时间范围过滤按事件/阶段时间生效')
  const empty = buildSemanticUnits(null)
  eq([empty.units.length, empty.totalEvents], [0, 0], '空/非法输入返回空单元不抛')
  ok(EVENT_SEMANTIC_VERSION === 'event_semantic_v1', '载荷版本常量固定')

  // ── B 关键词图 ───────────────────────────────────────────────
  console.log('== B 关键词图（关键词 + 依据 + PMI） ==')
  const toks = tokenizeText('Login retry 风暴，网关 timeout；retry 5s 且登录重试')
  ok(toks.get('retry') === 2 && toks.get('login') === 1 && toks.get('网关') === 1 && toks.get('登录') === 1, '中英混合分词：英文小写去停用词 + 中文二元词')
  ok(!toks.has('the') && !toks.has('的'), '停用词不进入词表')
  const corpus = built.units
  const lex = buildLexicalModel(corpus)
  const graph = buildKeywordGraph(corpus, lex)
  ok(graph.keywords.length > 0 && graph.keywords.length <= EVENT_SEMANTIC_DEFAULTS.maxKeywords, '关键词节点数量受上限约束')
  ok(graph.byUnit['evt_alpha#s1'].length > 0 && graph.byUnit['evt_alpha#s1'].every((k) => k.term && k.weight > 0 && Array.isArray(k.fields)), '每单元关键词带权重与字段出处')
  const relEdges = graph.edges.filter((e) => e.kind === 'rel')
  const pmiEdges = graph.edges.filter((e) => e.kind === 'pmi')
  ok(relEdges.length > 0 && relEdges.every((e) => e.weight > 0 && e.weight <= 1.0001 && e.to.startsWith('kw:')), '单元↔关键词 rel 边归一且端点合法')
  ok(pmiEdges.every((e) => e.pmi > 0 && e.weight > 0 && e.weight <= 1.0001), '共现 PMI 边只保留正 PMI')
  eq(JSON.stringify(buildKeywordGraph(corpus, buildLexicalModel(corpus))), JSON.stringify(graph), '关键词图确定性：同输入逐字节一致')
  const graphEmpty = buildKeywordGraph([], buildLexicalModel([]))
  eq([graphEmpty.keywords.length, graphEmpty.edges.length, graphEmpty.pmi.pairs], [0, 0, 0], '空语料图安全退化')

  // ── C 只读候选 ───────────────────────────────────────────────
  console.log('== C 只读候选（词法 / 融合） ==')
  const lexCands = buildCandidates(corpus, lex, null)
  eq(lexCands.mode, 'lexical', '无 embedding ⇒ lexical 模式（不伪造 dense）')
  const allLex = Object.values(lexCands.byUnit).flat()
  ok(allLex.length > 0 && allLex.every((c) => c.dense === null && c.lexical >= 0 && c.score === c.lexical), '词法模式 dense 恒为 null 且 score=lexical')
  ok(allLex.every((c) => c.source && Array.isArray(c.source.fields) && c.source.eventId), '候选带来源字段（事件 / 字段 / 阶段来源）')
  // 构造显式向量便于验证融合公式与阈值
  const vecs = {
    evt_alpha: [1, 0, 0], 'evt_alpha#s1': [0.8, 0.6, 0], 'evt_alpha#s2': [0, 1, 0],
    evt_beta: [0.6, 0.8, 0], 'evt_beta#s1': [0, 0, 1],
  }
  const fused = buildCandidates(corpus, lex, vecs, { minFusedScore: 0.5 })
  eq(fused.mode, 'fused', '传入向量 ⇒ fused 模式')
  const fList = Object.values(fused.byUnit).flat()
  ok(fList.length > 0 && fList.every((c) => c.dense != null && Math.abs(c.score - (0.7 * c.dense + 0.3 * c.lexical)) < 0.0002), '融合分 = 0.7×dense + 0.3×lexical（四位舍入容差）')
  ok(fList.every((c) => Array.isArray(c.shared) && c.shared.length <= 5 && c.shared.every((s) => s.term && s.weight >= 0 && Array.isArray(s.fields))), '候选共享关键词依据结构完整且上限 5')
  ok(fList.every((c) => typeof c.sameEvent === 'boolean' && typeof c.identicalText === 'boolean'), '候选标注同事件/同文本')
  ok(Object.values(fused.byUnit).every((arr) => arr.length <= 6), '每单元候选数 ≤ topCandidates')
  const strict = buildCandidates(corpus, lex, vecs, { minFusedScore: 0.999 })
  ok(Object.values(strict.byUnit).flat().length <= fList.length, '阈值单调：提高阈值不会增加候选')
  const ident = buildCandidates(corpus, lex, { ...vecs, evt_beta: [1, 0, 0] }, { minFusedScore: 0 })
  ok(Object.values(ident.byUnit).flat().every((c) => c.score >= 0), '零阈值下候选分非负')

  // ── D 语义空间 ───────────────────────────────────────────────
  console.log('== D 语义空间（确定性 2D PCA） ==')
  const p1 = projectVectors2D(vecs), p2 = projectVectors2D(vecs)
  eq(JSON.stringify(p1), JSON.stringify(p2), '同输入投影确定性一致')
  ok(Object.keys(p1).length === 5 && Object.values(p1).every((xy) => xy.length === 2 && xy.every((v) => Number.isFinite(v) && v >= -1.0001 && v <= 1.0001)), '坐标有限且归一在 [-1,1]')
  ok(p1.evt_alpha[0] !== p1['evt_beta#s1'][0] || p1.evt_alpha[1] !== p1['evt_beta#s1'][1], '不同向量获得不同投影坐标')
  eq(JSON.stringify(projectVectors2D({})), '{}', '空向量集返回空坐标')
  eq(JSON.stringify(projectVectors2D({ a: [1, 2, 3] })), '{"a":[0,0]}', '单条向量退化到原点')
  const deg = projectVectors2D({ a: [2, 2], b: [2, 2] })
  ok(Object.values(deg).every((xy) => xy.every((v) => Number.isFinite(v) && Math.abs(v) <= 1.0001)), '常量向量集确定性退化布局不抛且坐标有限')

  // ── E 降级 + F 缓存 ───────────────────────────────────────────
  console.log('== E 降级 / F 派生缓存 ==')
  const noEmbed = await buildEventSemanticPayload(events, { semanticReason: 'model asset missing' })
  eq([noEmbed.semantic.ready, noEmbed.semantic.degraded, noEmbed.candidates.mode, noEmbed.space.ready], [false, true, 'lexical', false], '无 embed 注入 ⇒ 显式降级未就绪 + 词法候选 + 无空间坐标')
  ok(noEmbed.graph.keywords.length > 0 && noEmbed.units.length === 5 && noEmbed.readonly === true, '零模型依赖最小闭环仍产出单元与关键词图')
  eq(noEmbed.semantic.reason, 'model asset missing', '未就绪原因透传')
  let embedCalls = 0
  const badEmbed = await buildEventSemanticPayload(events, { embed: async () => { embedCalls++; throw new Error('worker crashed') } })
  eq([badEmbed.semantic.ready, badEmbed.semantic.degraded, badEmbed.candidates.mode, badEmbed.space.ready], [false, true, 'lexical', false], 'embed 抛错 ⇒ 降级不抛、不伪造向量')
  ok(badEmbed.semantic.reason.includes('worker crashed') && embedCalls === 1, '降级原因包含错误信息且只调用一次')
  const cacheFile = path.join(tmp, 'semantic', 'event-semantic-cache.json')
  let embedTexts = []
  const fakeEmbed = async (texts) => { embedTexts.push(texts.slice()); return texts.map((_, i) => [1 + (i % 3), 0.5, 0.25 + (i % 2)]) }
  const pay1 = await buildEventSemanticPayload(events, { embed: fakeEmbed, cachePath: cacheFile, model: 'fake-e5' })
  eq([pay1.semantic.ready, pay1.semantic.degraded, pay1.candidates.mode, pay1.space.ready, pay1.space.dims], [true, false, 'fused', true, 3], '注入 embed 且成功 ⇒ 语义就绪 + 融合候选 + 语义空间')
  eq([pay1.semantic.hits, pay1.semantic.misses, pay1.semantic.cacheWrote], [0, 5, true], '首跑全部 miss 并写入独立缓存文件')
  ok(pay1.space.coords && Object.keys(pay1.space.coords).length === 5 && fs.existsSync(cacheFile), '缓存文件落盘且坐标覆盖全部单元')
  const pay2 = await buildEventSemanticPayload(events, { embed: fakeEmbed, cachePath: cacheFile, model: 'fake-e5' })
  eq([pay2.semantic.hits, pay2.semantic.misses, pay2.semantic.cacheWrote, embedTexts.length], [5, 0, false, 1], '二跑全命中缓存且不再调用 embed')
  ok(Math.abs(pay1.candidates.byUnit[Object.keys(pay1.candidates.byUnit)[0]][0]?.score - pay2.candidates.byUnit[Object.keys(pay2.candidates.byUnit)[0]][0]?.score) < 1e-9, '缓存命中复现同一候选分')
  eq(embeddingKey('m', 't'), embeddingKey('m', 't'), 'embeddingKey 稳定')
  ok(embeddingKey('m', 't') !== embeddingKey('m', 'u') && embeddingKey('m', 't').length === 64, 'embeddingKey 区分文本且为 sha256 hex')
  fs.writeFileSync(cacheFile, '{broken json')
  const badCache = loadEmbeddingCache(cacheFile)
  eq([badCache.version, Object.keys(badCache.entries).length], [EVENT_SEMANTIC_VERSION, 0], '损坏缓存按空缓存容错')
  ok(saveEmbeddingCache(cacheFile, { version: EVENT_SEMANTIC_VERSION, model: 'x', entries: {} }) === true, '缓存原子写（tmp→rename）成功')
  const pruned = await embedUnitsWithCache(buildSemanticUnits(events).units, { embed: fakeEmbed, cachePath: cacheFile, model: 'm2', cacheMaxEntries: 16 })
  ok(pruned.stats.embedded === 5 && Object.keys(pruned.vectors).length === 5, '缓存容量裁剪对当前批次无影响')
  eq(buildEventSemanticPayload.length, 1, '载荷入口签名固定')

  // ── G 静态边界 ───────────────────────────────────────────────
  console.log('== G 静态边界（只读 / 写域 / 路由） ==')
  const eventSemanticSrc = fs.readFileSync(path.join(ROOT, 'lib', 'event-semantic.js'), 'utf8')
  const indexSrc = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  const clientSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')
  ok(eventSemanticSrc.includes('export function buildSemanticUnits') && eventSemanticSrc.includes('export async function buildEventSemanticPayload'), '派生层为独立模块，不依赖宿主/生产写链路')
  const esImports = eventSemanticSrc.split('\n').filter((l) => /^\s*import\b/.test(l)).join('\n')
  ok(!/index\.js|event-write|event-store/.test(esImports), '派生层仅 import node 内置模块，不依赖宿主入口/事件写模块')
  ok(!/writeFileSync\(|renameSync\(|unlinkSync\(/.test(eventSemanticSrc.replace(/export function saveEmbeddingCache[\s\S]*?\n}/, '')), '除缓存写函数外模块内无任何写盘调用')
  ok(clientSrc.includes("id: 'auto-memory-pre-semantic'") && clientSrc.includes("name: 'conversation.view'"), '页签注册在 conversation.view 槽位（独立 id）')
  ok(clientSrc.includes("label: function () { return L('语义分析', 'Semantic analysis') }") && /id: 'auto-memory-pre-semantic', order: 82/.test(clientSrc), '页签标签双语 + 独立 order 82 不抢既有页签')
  ok(clientSrc.includes("id: 'auto-memory-pre-kanban'") && clientSrc.includes("id: 'auto-memory-pre-panel'"), '既有「记忆」「白板看板」注册保持不动')
  const blockStart = clientSrc.indexOf('任务 B（3.5 第一阶段）：事件语义分析独立页签（只读实验面板）')
  const blockEnd = clientSrc.indexOf('任务 B 区段结束', blockStart)
  ok(blockStart > 0 && blockEnd > blockStart, '语义分析组件块为独立连续区段')
  const block = clientSrc.slice(blockStart, blockEnd)
  ok(!/apiPost\s*\(|apiDelete\s*\(|fetch\([^)]*method\s*:\s*'(POST|PUT|DELETE|PATCH)'|\.emit\s*\(/.test(block), '组件块不调用任何写接口或广播写事件')
  const apiCalls = Array.from(block.matchAll(/apiGet\(API\.(\w+)/g)).map((m) => m[1])
  ok(apiCalls.length > 0 && apiCalls.every((k) => ['eventList', 'eventDetail', 'state'].includes(k)), '组件只读三个既有只读端点（eventList/eventDetail/state）')
  const esFnAt = indexSrc.indexOf('async function eventSemanticStatePre')
  const stateBranch = indexSrc.slice(esFnAt, indexSrc.indexOf(' * Mount the memory engine', esFnAt))
  ok(stateBranch.includes('readFileSync(storePath') && !/writeFileSync|renameSync|eventStorePre\.(create|set|append|close|rename)|createEventForWorkPre|appendCheckpointPre/.test(stateBranch), '/state?eventSemantic=1 只读事件库，不调用事件写原语')
  const beforeApi = indexSrc.match(/const API = \{[\s\S]*?\n\}/)
  ok(beforeApi && !beforeApi[0].includes('event-semantic') && !/eventSemantic\s*:/.test(indexSrc.slice(indexSrc.indexOf('const API = {'), indexSrc.indexOf('const API = {') + 5000)), '未新增任何 HTTP 路由（88 路由锁保持不变）')
  ok(indexSrc.includes("url.searchParams.get('eventSemantic')") && indexSrc.includes("writeJson(res, 200, await eventSemanticStatePre(engine, url))"), '/state 只读分支由显式 eventSemantic 参数触发')
  ok(clientSrc.includes("var API = {") && !clientSrc.slice(clientSrc.indexOf('var API = {'), clientSrc.indexOf('var API = {') + 6000).includes('semanticTab'), '客户端 API 表未新增路由键')
  const tabReg = /slots\.inject\('conversation\.view', function \(\) \{\s*return slots\.register\(\s*\{\s*name: 'conversation\.view', id: 'auto-memory-pre-semantic'[\s\S]{0,600}\}\)/.test(clientSrc)
  ok(tabReg && /h\(EventSemanticView, \{/.test(clientSrc), '页签渲染入口直接挂 EventSemanticView 组件')

  console.log('[task-b-semantic-unit] PASS ' + passed + ' / FAIL 0')
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
}
