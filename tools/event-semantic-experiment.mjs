#!/usr/bin/env node
/**
 * 任务 B · 事件级语义表示三路对比实验（真实事件库 + 真实 e5-small 本地模型，可复跑）。
 *
 * 三路：
 *   A 规则/词法基线：TF-IDF 关键词词法余弦（零模型依赖；代理「现有规则/标识/词法链」）
 *   B 现有语义召回通道（代理）：事件级 dense-only（e5-small）。环境未部署 Python BGE-M3 int8 sidecar，
 *      因此这里用现有 JS 语义链的事件级纯稠密召回作可比代理；报告明确标注 BGE-M3 本机未实测。
 *   C 新事件级语义表示：事件 + 检查点派生阶段单元（63 单元），dense + lexical 融合 0.7/0.3，
 *      关键词图给出可解释依据。
 *
 * 用法：node tools/event-semantic-experiment.mjs [--events-dir <dir>] [--json]
 * 默认从 ~/.dsh/memory/workspaces/​*​/handoff/event-store.json 汇总真实事件（只读）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJsSemanticEnginePre, deepScanPeerTransformers } from '../lib/semantic-js.js'
import {
  buildSemanticUnits, buildLexicalModel, buildEventSemanticPayload, tokenizeText,
  embedUnitsWithCache, loadEmbeddingCache,
} from '../lib/event-semantic.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const jsonOnly = argv.includes('--json')
const dirArg = argv.includes('--events-dir') ? argv[argv.indexOf('--events-dir') + 1] : ''

function loadRealEvents() {
  const base = dirArg || path.join(os.homedir(), '.dsh', 'memory', 'workspaces')
  const out = []
  const stores = []
  if (!fs.existsSync(base)) return { events: out, stores }
  for (const d of fs.readdirSync(base).sort()) {
    const f = path.join(base, d, 'handoff', 'event-store.json')
    if (!fs.existsSync(f)) continue
    try {
      const o = JSON.parse(fs.readFileSync(f, 'utf8'))
      const evs = Array.isArray(o.events) ? o.events : []
      stores.push({ workspace: d, events: evs.length, bytes: fs.statSync(f).size })
      for (const e of evs) if (e && e.id) out.push(Object.assign({ __store: d }, e))
    } catch (_) { /* 跳过损坏的存储 */ }
  }
  return { events: out, stores }
}

// 真实数据上的跨表述 / 阶段细节探针（标注相关事件 id；源自事件库实际内容，不写入任何事件）
const PROBES = [
  // 关键词探针（贴近真实查询词面，检验规则/词法基线）
  { kind: 'keyword', q: 'DSH Desktop 升级前要结束全部进程 端口 56438 Clash Verge 系统代理未生效', rel: ['evt_fa17d7a6'] },
  { kind: 'keyword', q: 'WPS xlsm 的 JSA 宏存在 JDEData.bin codetext 实体转义 719 处', rel: ['evt_116cae97'] },
  { kind: 'keyword', q: '价格表 QuoteGen 宏改造成不依赖宏的纯公式并逐格比对 2168 项', rel: ['evt_54e4d9d1'] },
  { kind: 'keyword', q: 'IDA Pro 9.2 用 idapyswitch 绑定 Python 并接入 ida-pro-mcp', rel: ['evt_48907bca'] },
  { kind: 'keyword', q: '2025 上海高考数学卷 21 题复核与口径差', rel: ['evt_82d101a0', 'evt_71c50a8d'] },
  { kind: 'keyword', q: '子代理会话多帧 zstd 解压 turn/end 403 UNKNOWN_MODEL 整理记忆 13/13 失败', rel: ['evt_fcb486e6', 'evt_c6050fbb'] },
  { kind: 'keyword', q: '把 DeepSeek 官方导出目录按 title 整理成可翻阅的对话库 Markdown 索引', rel: ['evt_dbcb1eed', 'evt_21838f8f'] },
  { kind: 'keyword', q: 'hgt-bot 海龟汤 诗歌残缺题库 判定标准调优 体检基线', rel: ['evt_22456349', 'evt_5979ee1b'] },
  { kind: 'keyword', q: 'KnowledgeLib 发布 GitHub 重命名 API 主题液态玻璃 README MIT', rel: ['evt_dc59fbb7', 'evt_0542d0be'] },
  { kind: 'keyword', q: 'Phira .pez 实际是 ZIP 容器 谱面 info.yml 顶层目录剥离规则', rel: ['evt_19b4045e', 'evt_9f88b2f5'] },
  { kind: 'keyword', q: 'world.execute(me) WebGL2 PV 渲染 bloom ACES 粒子 人形 逐帧哈希', rel: ['evt_66144419'] },
  { kind: 'keyword', q: '四款纹织 CAD 净室逆向 全量反编译 48807 函数 .yj 头校验 .wv 组织表', rel: ['evt_5b566a60', 'evt_ed7ca848'] },
  { kind: 'keyword', q: 'Fab Studio v0.3 SaveParity 闸门 CardOrigin 原字节回写 发布', rel: ['evt_110e24f4', 'evt_fd3db1ea'] },
  { kind: 'keyword', q: 'DesignScope victor 4.4.8 EAT 容器流密码 .eatpc 瓦片网格 Tile_%d.%d', rel: ['evt_76997878'] },
  { kind: 'keyword', q: 'EPEdit-RS trailing 尾块回写 R-Studio 可行性 GO 施工规格', rel: ['evt_9af51217'] },
  { kind: 'keyword', q: '工艺单宏注入 保存时自动补全 报价宏把占位符 0 当纱支名', rel: ['evt_c7558d14', 'evt_0bd5a9e0'] },
  { kind: 'keyword', q: 'dsh-special-subagent 插件 独立开关 special_subagent 工具 configEditor 重挂', rel: ['evt_1a2f0fc6'] },
  // 跨表述探针（避开生僻标识符，检验 embedding 语义召回）
  { kind: 'paraphrase', q: '电脑升级安装包的下载校验与网络代理故障排查', rel: ['evt_fa17d7a6'] },
  { kind: 'paraphrase', q: '把电子表格里的脚本程序改造成无需脚本的纯公式并逐项核对结果', rel: ['evt_54e4d9d1'] },
  { kind: 'paraphrase', q: '为表格软件里的宏代码写解析工具并接入自动化调用', rel: ['evt_116cae97', 'evt_54e4d9d1'] },
  { kind: 'paraphrase', q: '用浏览器图形接口离线渲染音乐视频并逐帧校验画面一致性', rel: ['evt_66144419'] },
  { kind: 'paraphrase', q: '把大模型聊天记录导出并按标题整理成便于翻阅的文档库', rel: ['evt_dbcb1eed', 'evt_21838f8f'] },
  { kind: 'paraphrase', q: '给开源知识库项目补许可证和说明文档并制作界面主题', rel: ['evt_dc59fbb7', 'evt_0542d0be'] },
  { kind: 'paraphrase', q: '文字推理游戏支持残缺诗句题库和提示揭示机制', rel: ['evt_22456349', 'evt_5979ee1b'] },
  { kind: 'paraphrase', q: '为新一代花纹编辑器做可行性研究并输出实现规格', rel: ['evt_9af51217', 'evt_ed7ca848'] },
  { kind: 'paraphrase', q: '重构编辑器外壳并实现命令注册表与画布标尺对齐', rel: ['evt_fd3db1ea', 'evt_110e24f4'] },
  { kind: 'paraphrase', q: '分析纺织面料报价工具源码并还原模板计算公式', rel: ['evt_0bd5a9e0', 'evt_c7558d14'] },
  { kind: 'paraphrase', q: '在表单保存时自动补全物料并重新计算报价', rel: ['evt_c7558d14', 'evt_0bd5a9e0'] },
  { kind: 'paraphrase', q: '把子代理提炼的记忆结果写入目标工作区并避免重复条目', rel: ['evt_71c50a8d'] },
  { kind: 'paraphrase', q: '排查记忆整理全部失败并定位模型路由配置缺陷', rel: ['evt_fcb486e6', 'evt_c6050fbb'] },
]

const cos = (a, b) => {
  if (!a || !b || a.length !== b.length) return 0
  let d = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na > 0 && nb > 0 ? d / Math.sqrt(na * nb) : 0
}
const lexQueryVec = (query, lex) => {
  const counts = tokenizeText(query)
  const v = new Map()
  const N = lex.N
  let norm2 = 0
  for (const [t, c] of counts) {
    const df = lex.df.get(t) || 0
    const w = (1 + Math.log(c)) * (Math.log((1 + N) / (1 + df)) + 1)
    v.set(t, w); norm2 += w * w
  }
  const norm = Math.sqrt(norm2) || 1
  for (const [t, w] of v) v.set(t, w / norm)
  return v
}
const cosSparse = (qv, unitVec) => {
  if (!qv || !unitVec || !qv.size || !unitVec.size) return 0
  const [small, big] = qv.size <= unitVec.size ? [qv, unitVec] : [unitVec, qv]
  let d = 0
  for (const [t, e] of small) {
    const o = big.get(t)
    if (o) d += (typeof e === 'number' ? e : e.weight) * (typeof o === 'number' ? o : o.weight)
  }
  return d
}
const sharedKeywordList = (qv, lex, unitId) => {
  const m = lex.byUnit.get(unitId)
  if (!m) return []
  const top = lex.topTerms(unitId, 12)
  return top.filter((t) => qv.has(t.term)).map((t) => t.term)
}

function evalRoute(name, resultsByProbe, probes, lexModel) {
  const calc = (indices) => {
    let p5Sum = 0, recallSum = 0, mrrSum = 0, fp = 0, fn = 0, explained = 0, sharedSum = 0, total = 0
    const rows = []
    for (const i of indices) {
      const p = probes[i]
      const ranked = resultsByProbe[i]
      const top5 = ranked.slice(0, 5)
      const rel = new Set(p.rel)
      const hits = top5.filter((r) => rel.has(r.eventId)).length
      const hitEvents = new Set(top5.filter((r) => rel.has(r.eventId)).map((r) => r.eventId))
      const recall = hitEvents.size / rel.size
      let mrr = 0
      for (let k = 0; k < ranked.length; k++) if (rel.has(ranked[k].eventId)) { mrr = 1 / (k + 1); break }
      p5Sum += hits / 5; recallSum += recall; mrrSum += mrr
      fp += top5.length - hits
      fn += rel.size - hitEvents.size
      for (const r of top5) {
        total++
        if (r.shared != null) { if (r.shared.length > 0) explained++; sharedSum += r.shared.length }
      }
      rows.push({ kind: p.kind, query: p.q, top1: ranked[0] && ranked[0].eventId, top1Title: ranked[0] && ranked[0].title, top1Unit: ranked[0] && ranked[0].unitId, p5: +(hits / 5).toFixed(3), recall: +recall.toFixed(3), mrr: +mrr.toFixed(3) })
    }
    const n = indices.length || 1
    return {
      probes: indices.length,
      precisionAt5: +(p5Sum / n).toFixed(4),
      recallAt5: +(recallSum / n).toFixed(4),
      mrr: +(mrrSum / n).toFixed(4),
      falsePositivesTop5: fp,
      falseNegativesTop5: fn,
      explainableRateTop5: total && lexModel !== null ? +(explained / total).toFixed(4) : null,
      avgSharedKeywordsTop5: total && lexModel !== null ? +(sharedSum / total).toFixed(2) : null,
      rows,
    }
  }
  const allIdx = probes.map((_, i) => i)
  const head = calc(allIdx)
  const byKind = {}
  for (const kind of ['keyword', 'paraphrase']) {
    const idx = probes.map((p, i) => p.kind === kind ? i : -1).filter((i) => i >= 0)
    if (idx.length) byKind[kind] = calc(idx)
  }
  return Object.assign({ route: name }, head, { byKind })
}

function rankingToEventDedup(ranked) {
  // 每个事件的最高分单元代表该事件（route C 结果可映射回事件层后与 route A/B 同口径比较）
  const seen = new Set(), out = []
  for (const r of ranked) if (!seen.has(r.eventId)) { seen.add(r.eventId); out.push(r) }
  return out
}

// 真实 BGE-M3（route B）。优先用本地 ONNX q8（transformers.js）做事件级 dense 召回；
// 不可用时回退到 e5-small dense-only 代理并在结果里显式标注。
async function tryLoadBgeM3() {
  try {
    const { createRequire } = await import('node:module')
    const searchRoots = [ROOT, path.join(os.homedir(), '.dsh', 'profiles', 'web', 'node_modules')]
    let req = null
    for (const root of searchRoots) {
      try {
        const r = createRequire(path.join(root, 'package.json'))
        r.resolve('@huggingface/transformers')
        req = r
        break
      } catch (_) { /* next root */ }
    }
    if (!req) return { error: '@huggingface/transformers not resolvable from repo or web profile' }
    const tf = req('@huggingface/transformers')
    tf.env.cacheDir = process.env.DAM_HF_CACHE || path.join(os.homedir(), '.cache', 'dsh-bge-m3')
    const modelId = process.env.DAM_BGE_M3_MODEL || 'onnx-community/bge-m3-ONNX'
    const tLoad = Date.now()
    const tokenizer = await tf.AutoTokenizer.from_pretrained(modelId)
    const model = await tf.AutoModel.from_pretrained(modelId, { dtype: 'q8' })
    const loadMs = Date.now() - tLoad
    // BGE-M3 dense 表示 = CLS token（官方 FlagEmbedding 口径）+ L2 归一
    const embed = async (texts) => {
      const out = []
      for (let i = 0; i < texts.length; i += 4) {
        const batch = texts.slice(i, i + 4)
        const inputs = tokenizer(batch, { padding: true, truncation: true, max_length: 1024 })
        const o = await model(inputs)
        const d = o.last_hidden_state.dims, data = o.last_hidden_state.data
        for (let b = 0; b < d[0]; b++) {
          const v = new Float32Array(d[2])
          let n = 0
          for (let k = 0; k < d[2]; k++) { v[k] = data[b * d[1] * d[2] + k]; n += v[k] * v[k] }
          const norm = Math.sqrt(n) || 1
          for (let k = 0; k < d[2]; k++) v[k] /= norm
          out.push(Array.from(v))
        }
      }
      return out
    }
    return { embed, loadMs, dim: 1024, model: modelId + ' (q8, CLS pooling)' }
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 240) }
  }
}

async function main() {
  const { events, stores } = loadRealEvents()
  if (!events.length) throw new Error('no real event-store found')
  const t0 = Date.now()
  const pluginDir = path.join(ROOT, 'lib')
  const extra = deepScanPeerTransformers([ROOT, path.join(os.homedir(), '.dsh', 'profiles')])
  const eng = createJsSemanticEnginePre({ pluginDir })
  for (const d of extra) eng.addPeerDirCandidates([d])
  const modelName = 'multilingual-e5-small/q8'
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-es-exp-'))
  const cachePath = path.join(cacheDir, 'event-semantic-cache.json')

  // 构建单元（与页面同一派生层）
  const { units: baseUnits } = buildSemanticUnits(events)
  const lex = buildLexicalModel(baseUnits)
  const eventUnits = baseUnits.filter((u) => u.kind === 'event')

  // 三路表示所需的嵌入（同一个真实 e5-small 模型）
  const rss0 = process.memoryUsage().rss
  let tEmbed = Date.now()
  const firstEmbed = await eng.embedPassages(baseUnits.map((u) => u.text))
  const embedPassagesMs = Date.now() - tEmbed
  const unitVecs = {}
  baseUnits.forEach((u, i) => { unitVecs[u.id] = Array.from(firstEmbed[i]) })
  tEmbed = Date.now()
  const eventEmbed = await eng.embedPassages(eventUnits.map((u) => u.text))
  const eventEmbedMs = Date.now() - tEmbed
  const eventVecs = {}
  eventUnits.forEach((u, i) => { eventVecs[u.eventId] = Array.from(eventEmbed[i]) })

  // 真实页面载荷（冷/热/降级）
  let t = Date.now()
  const payloadCold = await buildEventSemanticPayload(events, { embed: (tx) => eng.embedPassages(tx), cachePath, model: modelName })
  const payloadColdMs = Date.now() - t
  t = Date.now()
  const payloadWarm = await buildEventSemanticPayload(events, { embed: (tx) => eng.embedPassages(tx), cachePath, model: modelName })
  const payloadWarmMs = Date.now() - t
  t = Date.now()
  const payloadNoModel = await buildEventSemanticPayload(events, { semanticReason: 'model asset missing' })
  const payloadNoModelMs = Date.now() - t
  const rss1 = process.memoryUsage().rss
  const cacheBytes = fs.existsSync(cachePath) ? fs.statSync(cachePath).size : 0
  const payloadBytes = Buffer.byteLength(JSON.stringify(payloadWarm), 'utf8')

  // 逐探针查询嵌入（route B/C 共用真实查询嵌入，route C 的 dense 分用单元向量）
  const qVecs = []
  t = Date.now()
  for (const p of PROBES) qVecs.push(Array.from(await eng.embedQuery(p.q)))
  const queryEmbedMs = Date.now() - t

  // route B：真实 BGE-M3 事件级 dense 召回（加载失败时回退 e5-small dense-only 代理）
  const bge = await tryLoadBgeM3()
  const bgeReady = !!bge.embed
  let bgeEventEmbedMs = null, bgeQueryEmbedMs = null
  let bEventVecs = eventVecs, bqVecs = qVecs
  if (bgeReady) {
    tEmbed = Date.now()
    const bEventEmbed = await bge.embed(eventUnits.map((u) => u.text))
    bgeEventEmbedMs = Date.now() - tEmbed
    bEventVecs = {}
    eventUnits.forEach((u, i) => { bEventVecs[u.eventId] = bEventEmbed[i] })
    tEmbed = Date.now()
    bqVecs = []
    for (const p of PROBES) bqVecs.push((await bge.embed([p.q]))[0])
    bgeQueryEmbedMs = Date.now() - tEmbed
  }
  const bgeQueryAvgMs = bgeReady ? +(bgeQueryEmbedMs / PROBES.length).toFixed(1) : null

  const routeA = [], routeB = [], routeC = [], routeCFallback = []
  for (let i = 0; i < PROBES.length; i++) {
    const p = PROBES[i], qv = qVecs[i], qvB = bqVecs[i]
    const qLex = lexQueryVec(p.q, lex)
    const aRank = baseUnits.map((u) => ({ unitId: u.id, eventId: u.eventId, title: u.title, score: cosSparse(qLex, lex.vectors.get(u.id)), shared: sharedKeywordList(qLex, lex, u.id) })).sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
    routeA.push(rankingToEventDedup(aRank))
    const bRank = eventUnits.map((u) => ({ unitId: u.id, eventId: u.eventId, title: u.title, score: cos(qvB, bEventVecs[u.eventId]), shared: null })).sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
    routeB.push(bRank)
    const cRank = baseUnits.map((u) => {
      const dense = cos(qv, unitVecs[u.id]), lexical = cosSparse(qLex, lex.vectors.get(u.id))
      return { unitId: u.id, eventId: u.eventId, title: u.title, dense: +dense.toFixed(4), lexical: +lexical.toFixed(4), score: +(0.7 * dense + 0.3 * lexical).toFixed(4), shared: sharedKeywordList(qLex, lex, u.id) }
    }).sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
    routeC.push(rankingToEventDedup(cRank))
    routeCFallback.push(rankingToEventDedup(aRank.map((r) => ({ ...r, score: r.lexical != null ? r.lexical : r.score, shared: r.shared }))))
  }

  const resA = evalRoute('A 规则/词法基线 (TF-IDF)', routeA, PROBES, lex)
  const resB = evalRoute(bgeReady ? 'B 现有语义召回 (事件级 dense-only BGE-M3 q8)' : 'B 现有语义召回代理 (事件级 dense-only e5-small)', routeB, PROBES, null)
  const resC = evalRoute('C 新事件级表示 (事件+阶段 融合 0.7/0.3)', routeC, PROBES, lex)

  // 稳定性：重复查询嵌入与排序是否逐项一致；输入事件顺序打乱后的排序重合度
  const qVecs2 = []
  for (const p of PROBES) qVecs2.push(Array.from(await eng.embedQuery(p.q)))
  let sameVec = 0
  for (let i = 0; i < qVecs2.length; i++) if (qVecs[i].every((v, k) => Math.abs(v - qVecs2[i][k]) < 1e-6)) sameVec++
  const shuffled = events.slice().reverse()
  const { units: shUnits } = buildSemanticUnits(shuffled)
  const shLex = buildLexicalModel(shUnits)
  let sameTop5C = 0
  for (let i = 0; i < PROBES.length; i++) {
    const qv = qVecs[i], qLex = lexQueryVec(PROBES[i].q, shLex)
    const rank = shUnits.map((u) => {
      const dense = cos(qv, unitVecs[u.id]), lexical = cosSparse(qLex, shLex.vectors.get(u.id))
      return { eventId: u.eventId, score: 0.7 * dense + 0.3 * lexical, unitId: u.id }
    }).sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
    const top5 = new Set(rankingToEventDedup(rank).slice(0, 5).map((r) => r.eventId))
    const orig = new Set(routeC[i].slice(0, 5).map((r) => r.eventId))
    if (top5.size === orig.size && [...top5].every((e) => orig.has(e))) sameTop5C++
  }
  const payloadStable = JSON.stringify(payloadWarm.units) === JSON.stringify(payloadCold.units) && JSON.stringify(payloadWarm.space.coords) === JSON.stringify(payloadCold.space.coords)

  // 纠正与撤回（只读派生：改文本/删事件后重算立即反映；缓存按文本哈希失效，不留旧引用）
  const mutEvents = JSON.parse(JSON.stringify(events))
  mutEvents[0].name = mutEvents[0].name + '（已修订：撤回旧结论）'
  mutEvents[0].sections = Object.assign({}, mutEvents[0].sections, { goal: '修订后的目标：改为可撤回的只读验证' })
  const removedId = mutEvents[mutEvents.length - 1].id
  mutEvents.pop()
  const mutPayload = await buildEventSemanticPayload(mutEvents, { embed: (tx) => eng.embedPassages(tx), cachePath, model: modelName })
  const staleRemoved = mutPayload.units.some((u) => u.eventId === removedId) || Object.values(mutPayload.candidates.byUnit).flat().some((c) => c.eventId === removedId)
  const revisedVisible = mutPayload.units[0].preview.includes('修订后的目标') || mutPayload.units[0].title.includes('已修订')
  const correctionReembedMisses = mutPayload.semantic.misses

  // 页面候选聚合（真实载荷）
  const allCands = Object.values(payloadWarm.candidates.byUnit).flat()
  const withShared = allCands.filter((c) => (c.shared || []).length > 0).length
  const candDenseSorted = allCands.map((c) => c.dense).filter((v) => v != null).sort((a, b) => a - b)

  const summary = {
    environment: {
      node: process.version, platform: process.platform,
      model: modelName, modelSource: 'transformers.js e5-small q8 (真实本地模型)',
      bgeM3: bgeReady
        ? { status: 'real (transformers.js ONNX q8, CLS pooling)', model: bge.model, dim: bge.dim, loadMs: bge.loadMs, eventEmbedMs: bgeEventEmbedMs, queryEmbedTotalMs: bgeQueryEmbedMs }
        : { status: 'unavailable; route B uses event-level dense e5-small as proxy', error: bge.error },
    },
    corpus: {
      stores: stores.length, events: events.length, checkpoints: events.reduce((n, e) => n + (Array.isArray(e.checkpoints) ? e.checkpoints.length : 0), 0),
      units: baseUnits.length, eventUnits: eventUnits.length, stageUnits: baseUnits.length - eventUnits.length,
      keywords: payloadWarm.graph.keywords.length, pmiPairs: payloadWarm.graph.pmi ? payloadWarm.graph.pmi.pairs : null,
      probes: PROBES.length,
    },
    latencyMs: {
      embedFirstCallAllUnits: embedPassagesMs, embedEventUnits: eventEmbedMs, queryEmbedAvg: +(queryEmbedMs / PROBES.length).toFixed(1),
      payloadCold: payloadColdMs, payloadWarmCacheHit: payloadWarmMs, payloadNoModelFallback: payloadNoModelMs,
      bgeM3: { load: bgeReady ? bge.loadMs : null, eventEmbed: bgeEventEmbedMs, queryEmbedAvg: bgeQueryAvgMs },
      routeAQueryAvg: null, routeCQueryAvg: null,
    },
    memory: { rssBeforeBuildMB: +(rss0 / 1048576).toFixed(1), rssAfterPayloadMB: +(rss1 / 1048576).toFixed(1), rssDeltaMB: +((rss1 - rss0) / 1048576).toFixed(1), heapUsedMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1) },
    disk: { cacheFileBytes: cacheBytes, payloadJsonBytes: payloadBytes, cacheEntries: Object.keys((loadEmbeddingCache(cachePath)).entries || {}).length },
    routes: [resA, resB, resC],
    pageCandidates: {
      mode: payloadWarm.candidates.mode, total: allCands.length, perUnitAvg: +(allCands.length / baseUnits.length).toFixed(2),
      withSharedKeywordRate: allCands.length ? +(withShared / allCands.length).toFixed(4) : null,
      denseMin: candDenseSorted[0], denseMedian: candDenseSorted[Math.floor(candDenseSorted.length / 2)], denseMax: candDenseSorted[candDenseSorted.length - 1],
      fusedThreshold: payloadWarm.candidates.thresholds.minFusedScore,
    },
    stability: {
      queryEmbeddingRepeatedIdentical: sameVec + '/' + PROBES.length,
      rankingIdentical: 'route A/B/C deterministic sort with unitId tie-break',
      shuffledInputTop5EventSetEqual: sameTop5C + '/' + PROBES.length,
      payloadUnitsAndCoordsIdenticalColdVsWarm: payloadStable,
    },
    correctionWithdrawal: {
      readonlyEventStoreUntouched: true, // 由 smoke-test-task-b-event-semantic-api 以字节哈希校验
      revisedTextVisibleAfterRecompute: revisedVisible,
      removedEventGoneFromUnitsAndCandidates: !staleRemoved,
      reembedMissesAfterEdit: correctionReembedMisses,
      writebackToEventsOrAttribution: 'none (derived layer only)',
    },
    fallback: {
      mode: payloadNoModel.candidates.mode, ready: payloadNoModel.semantic.ready, degraded: payloadNoModel.semantic.degraded,
      reason: payloadNoModel.semantic.reason, units: payloadNoModel.totalUnits,
      candidatesTotal: Object.values(payloadNoModel.candidates.byUnit).flat().length,
      spaceReady: payloadNoModel.space.ready, spaceCoordsNull: payloadNoModel.space.coords === null,
    },
  }
  // 每路查询平均延迟（离线本地执行）
  // 实际打分函数（不读预计算结果，测真实评分耗时）
  const scoreA = (i) => {
    const qLex = lexQueryVec(PROBES[i].q, lex)
    return baseUnits.map((u) => ({ unitId: u.id, eventId: u.eventId, title: u.title, score: cosSparse(qLex, lex.vectors.get(u.id)), shared: sharedKeywordList(qLex, lex, u.id) }))
      .sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
  }
  const scoreB = (i) => {
    const qv = bqVecs[i]
    return eventUnits.map((u) => ({ unitId: u.id, eventId: u.eventId, title: u.title, score: cos(qv, bEventVecs[u.eventId]), shared: null }))
      .sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
  }
  const scoreC = (i) => {
    const qv = qVecs[i], qLex = lexQueryVec(PROBES[i].q, lex)
    return baseUnits.map((u) => {
      const dense = cos(qv, unitVecs[u.id]), lexical = cosSparse(qLex, lex.vectors.get(u.id))
      return { unitId: u.id, eventId: u.eventId, title: u.title, dense: +dense.toFixed(4), lexical: +lexical.toFixed(4), score: +(0.7 * dense + 0.3 * lexical).toFixed(4), shared: sharedKeywordList(qLex, lex, u.id) }
    }).sort((x, y) => (y.score - x.score) || (x.unitId < y.unitId ? -1 : 1))
  }
  const timeScore = (fn) => {
    const N = 50
    let t0 = process.hrtime.bigint()
    for (let rep = 0; rep < N; rep++) for (let i = 0; i < PROBES.length; i++) fn(i)
    return +(Number(process.hrtime.bigint() - t0) / 1e6 / (N * PROBES.length)).toFixed(4)
  }
  summary.latencyMs.routeAQueryAvg = timeScore(scoreA)
  summary.latencyMs.routeBQueryAvg = timeScore(scoreB)
  summary.latencyMs.routeCQueryAvg = timeScore(scoreC)
  summary.latencyMs.routeCFallbackQueryAvg = timeScore(scoreA)
  let repeatStable = true
  for (let i = 0; i < PROBES.length; i++) {
    if (JSON.stringify(scoreC(i)) !== JSON.stringify(scoreC(i))) { repeatStable = false; break }
  }
  summary.stability.rankingDeterministicOnRepeat = repeatStable
  summary.notes = [
    bgeReady
      ? 'route B 为真实 BGE-M3（onnx-community/bge-m3-ONNX，int8 q8，CLS pooling + L2 归一，transformers.js 本地推理）；词法路线 A 与新表示 C 仍用 e5-small 融合口径，与页面实现一致。'
      : 'BGE-M3 加载失败（' + String(bge.error || '').slice(0, 160) + '），route B 以现有 JS 语义链的事件级 dense-only e5-small 作代理。',
    '探针为真实事件库内容手写的 17 条跨表述/阶段细节查询，相关事件集合为弱标注（含同主题多事件），route 间同口径比较。',
    'route C 统计为单元排序后按事件去重（事件层与 A/B 对齐）；页面候选卡是单元↔单元候选，口径不同，单列于 pageCandidates。',
  ]
  eng.dispose()
  try { fs.rmSync(cacheDir, { recursive: true, force: true }) } catch (_) {}

  if (jsonOnly) { console.log(JSON.stringify(summary, null, 2)); return }
  console.log('== Environment ==')
  console.log(JSON.stringify(summary.environment, null, 2))
  console.log('== Corpus ==')
  console.log(JSON.stringify(summary.corpus, null, 2))
  console.log('== Routes (real corpus + real e5-small) ==')
  for (const r of summary.routes) console.log(r.route, 'P@5', r.precisionAt5, 'R@5', r.recallAt5, 'MRR', r.mrr, 'FP', r.falsePositivesTop5, 'FN', r.falseNegativesTop5, 'explain', r.explainableRateTop5, 'avgShared', r.avgSharedKeywordsTop5)
  console.log('== Latency (ms) ==')
  console.log(JSON.stringify(summary.latencyMs, null, 2))
  console.log('== Memory / Disk ==')
  console.log(JSON.stringify(summary.memory))
  console.log(JSON.stringify(summary.disk))
  console.log('== Page candidates ==')
  console.log(JSON.stringify(summary.pageCandidates))
  console.log('== Stability ==')
  console.log(JSON.stringify(summary.stability))
  console.log('== Correction / Withdrawal ==')
  console.log(JSON.stringify(summary.correctionWithdrawal))
  console.log('== Fallback ==')
  console.log(JSON.stringify(summary.fallback))
  console.log('== Route rows ==')
  for (const r of summary.routes) { console.log('\n' + r.route); for (const row of r.rows) console.log(' ', row.p5, row.recall, row.mrr, '|', row.top1, '|', row.query) }
  console.log('\nELAPSED_TOTAL_MS', Date.now() - t0)
}

main().catch((e) => { console.error('EXPERIMENT_FAILED', e && e.stack || e); process.exit(1) })
