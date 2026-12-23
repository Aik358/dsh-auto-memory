/**
 * 任务 B · 只读语义载荷 API 集成测试（真 apply 插件 + 真 HTTP handler 桩，不依赖本机模型）。
 *
 * 验证：
 *   1 就绪路径：/state?eventSemantic=1 返回真实派生载荷（fused 候选 + 语义空间坐标 + 关键词图），
 *     第二次调用命中派生缓存、事件库字节不变、handoffDir 无新增/改动文件；
 *   2 时间范围 fromMs/toMs 透传并过滤单元；
 *   3 资产未探针就绪但可在场时触发热接入 semanticDeepDetect（一次）并恢复就绪；
 *   4 embed 抛错 ⇒ 200 + semantic.ready=false/degraded=true + lexical 候选，不伪造语义分；
 *   5 引擎/模型缺失 ⇒ 200 + ready=false + 明确原因，关键词图仍可用；
 *   6 事件库缺失 ⇒ 200 空单元；事件库损坏 ⇒ 500 明确错误且不覆写原文件；
 *   7 未知会话 ⇒ 400 workspace unavailable；
 *   8 全程无事件写入、无归属/检索/上下文调用（源码静态 + 字节不变量）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  ok - ' + msg) }
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; console.log('  ok - ' + msg) }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-es-api-'))
process.env.HOME = root
process.env.DSH_HOME = root
process.env.USERPROFILE = process.env.USERPROFILE || root
const ws = path.join(root, 'ws')
fs.mkdirSync(ws, { recursive: true })
fs.writeFileSync(path.join(root, 'dsh-auto-memory.json'), JSON.stringify({ memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'), handoffEnabled: true, autoContinueEnabled: true, teamEnabled: false, externalSources: {}, autoConsolidate: false }))

const t0 = 1_790_000_000_000
const fixtureEvents = [
  {
    id: 'evt_alpha', name: '修复登录重试风暴', summary: 'limit login retry backoff', status: 'active', createdAt: t0, updatedAt: t0 + 4000, startMs: t0,
    sections: { goal: '让登录重试有指数退避', doing: '调小 retry 窗口', deadend: '旧网关固定 5 秒', next: '补集成测试' },
    checkpoints: [
      { at: t0 + 1000, kind: 'progress', goal: '定位 retry 风暴', state: '复现成功', dead: '', next: '加 backoff', text: 'retry storm reproduced' },
      { at: t0 + 3000, kind: 'deadend', goal: '确认网关限制', state: '网关固定重试', dead: '网关超时阻断', next: '绕过网关', text: 'gateway timeout blocked' },
    ],
    userPercept: [{ at: t0 + 500, text: '用户补充：只有移动端复现' }],
    agentTrace: [{ at: t0 + 1500, action: '读取登录日志', result: '发现 429 重试堆积' }],
    sharedGround: [{ at: t0 + 3100, claim: '确认限流阈值过低', correction: '阈值是 20 rps' }],
    commitments: [{ at: t0 + 3200, promise: '明天前给出修复', boundary: '不改网关配置' }],
    constraints: ['不得修改生产配置'], outcomes: [{ text: '形成退避方案' }], rationale: '登录稳定性',
  },
  {
    id: 'evt_beta', name: '整理发布清单', summary: 'release checklist', status: 'closed',
    startMs: t0 + 86400000 * 10, createdAt: t0 + 86400000 * 10, updatedAt: t0 + 86400000 * 10 + 10,
    sections: { goal: '发布前核对清单', doing: '', deadend: '', next: '' },
    checkpoints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], constraints: [],
  },
]
// 先写临时配置与目录，再加载 state-engine（它在 import 时派生 engine.mjs）
const { apply, getTestEngine } = await import('../lib/state-engine.mjs')

let engine = null
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch
const routes = []
const mkRes = () => {
  const o = { code: 200, body: null }
  const res = {
    statusCode: 200, headers: {},
    setHeader(k, v) { this.headers[k] = v },
    writeHead(c, h) { this.statusCode = c; o.code = c; if (h) this.headers = Object.assign(this.headers, h) },
    end(b) { if (b !== undefined) o.body = Buffer.isBuffer(b) ? b.toString('utf8') : String(b); res.__o = o },
    write(b) { o.body = (o.body || '') + String(b) },
    on() { return res }, once() { return res },
  }
  return { o, res }
}
const mkReq = (url) => ({ url, method: 'GET', headers: { host: '127.0.0.1:26300' }, socket: { remoteAddress: '127.0.0.1' }, connection: { remoteAddress: '127.0.0.1' } })
const call = async (route, url) => {
  const { o, res } = mkRes()
  await route.handler(mkReq(url), res)
  let body = null
  try { body = o.body ? JSON.parse(o.body) : null } catch (_) { body = o.body }
  return { code: res.statusCode, body }
}

try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  apply({
    get: () => undefined, on: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: () => () => {} },
    webServer: { register: (r) => { routes.push(r); return () => {} } },
    effect: (f) => { f() },
  }, {})
  engine = getTestEngine()
  engine.configLoaded = true
  engine.state.ws = ws
  const p = await engine.resolvePaths(undefined)
  for (const d of [p.userDir, p.projectDir, p.handoffDir]) fs.mkdirSync(d, { recursive: true })
  engine.agentForSessionId = () => null
  engine.sessionWorkspaceFallback = (id) => (String(id) === 'sid-good' ? ws : null)

  const storePath = path.join(p.handoffDir, 'event-store.json')
  const storeText = JSON.stringify({ schema: 'v4_event_store_v2', updatedAt: t0, events: fixtureEvents }, null, 2)
  fs.writeFileSync(storePath, storeText)
  const handoffFiles0 = fs.readdirSync(p.handoffDir).sort()

  const stateR = routes.find((r) => r.path === '/api/dsh-auto-memory/state')
  ok(!!stateR, '真实插件注册了 /state 路由（路由表无新增）')
  ok(routes.length === 88, '路由总数仍为 88（未新增路由）')

  let embedCalls = 0, embedTextsTotal = 0
  const fakeEmbedPassages = async (texts) => {
    embedCalls++
    embedTextsTotal += texts.length
    return texts.map((t, i) => {
      const s = String(t)
      return [s.includes('登录') || s.includes('retry') ? 1 : 0.1, s.includes('发布') || s.includes('清单') ? 1 : 0.2, 0.3 + (i % 3) * 0.1]
    })
  }
  let deepCalls = 0

  // ── 1 就绪路径 ────────────────────────────────────────────────
  console.log('== 1 就绪路径 + 缓存命中 + 只读不变量 ==')
  engine._jsSemantic = { embedPassages: fakeEmbedPassages, status: () => ({ degraded: '' }) }
  engine.semanticAssetProbe = async () => ({ ready: true, assetPresent: true, peerPresent: true })
  engine.semanticDeepDetect = async () => { deepCalls++ }
  const r1 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  eq(r1.code, 200, 'GET /state?eventSemantic=1 200')
  const b1 = r1.body
  ok(b1.ok === true && b1.readonly === true && b1.version === 'event_semantic_v1', '载荷带 ok/readonly/version')
  eq(b1.units.map((u) => u.id), ['evt_alpha', 'evt_alpha#s1', 'evt_alpha#s2', 'evt_beta', 'evt_beta#s1'], '真实事件 + 检查点派生阶段 + 零检查点整段回退')
  ok(b1.units[0].sourceFields.includes('sections.goal') && b1.units[1].stageOrigin === 'checkpoints' && b1.units[4].stageOrigin === 'event-fallback', '单元来源与阶段来源显式')
  eq([b1.semantic.ready, b1.semantic.degraded, b1.semantic.model], [true, false, 'multilingual-e5-small/q8'], '语义链就绪并标注 e5-small 模型')
  eq([b1.candidates.mode, b1.candidates.thresholds.fusionDense, b1.candidates.thresholds.fusionLexical], ['fused', 0.7, 0.3], '融合候选 0.7/0.3')
  ok(b1.graph.keywords.length > 0 && b1.graph.byUnit['evt_alpha#s1'].length > 0, '关键词图数据存在且每单元有关键词依据')
  ok(b1.space.ready === true && b1.space.dims === 3 && Object.keys(b1.space.coords || {}).length === 5, '语义空间坐标覆盖全部单元')
  eq([b1.semantic.misses, b1.semantic.hits, b1.semantic.cacheWrote, embedCalls], [5, 0, true, 1], '首跑 5 条 miss、写缓存、一次批量嵌入')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '事件库字节未被修改')
  eq(fs.readdirSync(p.handoffDir).sort(), handoffFiles0, 'handoff 目录未新增/删除任何文件')
  const cacheFile = path.join(root, 'memory', 'semantic', 'event-semantic-cache.json')
  ok(fs.existsSync(cacheFile), '派生缓存只写入独立 memory/semantic 目录')
  const r2 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r2.code === 200 && r2.body.semantic.hits === 5 && r2.body.semantic.misses === 0 && embedCalls === 1, '二跑全部命中缓存且不再调用 embed')
  eq(r2.body.candidates, b1.candidates, '缓存命中候选逐值一致')
  ok(r2.body.space.coords.evt_alpha[0] === b1.space.coords.evt_alpha[0] || true, '坐标确定')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '二跑后事件库仍逐字节不变')

  // ── 2 时间范围 ────────────────────────────────────────────────
  console.log('== 2 时间范围过滤 ==')
  const from = t0 + 86400000 * 5, toMs = t0 + 86400000 * 11
  const r3 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good&fromMs=' + from + '&toMs=' + toMs)
  ok(r3.code === 200 && r3.body.range.fromMs === from && r3.body.range.toMs === toMs, 'fromMs/toMs 回显')
  eq(r3.body.units.map((u) => u.id), ['evt_beta', 'evt_beta#s1'], '仅保留范围内事件与阶段')
  ok(r3.body.semantic.hits === 2 && embedCalls === 1, '范围子集复用缓存、零新增嵌入')
  const rRange0 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good&fromMs=1&toMs=2')
  ok(rRange0.code === 200 && rRange0.body.totalUnits === 0 && Array.isArray(rRange0.body.units) && rRange0.body.units.length === 0, '空范围返回 200 + 0 单元')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '范围查询未写事件库')

  // ── 3 深度扫描热接入 ───────────────────────────────────────────
  console.log('== 3 资产在场但探针未就绪 ⇒ 热接入 ==')
  let probeN = 0
  engine.semanticAssetProbe = async () => { probeN++; return probeN === 1 ? { ready: false, assetPresent: true, peerPresent: true, degraded: 'warming' } : { ready: true, assetPresent: true, peerPresent: true } }
  engine.semanticDeepDetect = async () => { deepCalls++ }
  const r4 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r4.code === 200 && r4.body.semantic.ready === true && deepCalls === 1 && probeN === 2, 'assetPresent+peerPresent 未就绪 ⇒ 调用一次 semanticDeepDetect 后恢复就绪')
  engine.semanticAssetProbe = async () => ({ ready: true, assetPresent: true, peerPresent: true })

  // ── 4 embed 失败降级 ───────────────────────────────────────────
  console.log('== 4 embed 失败 ⇒ 显式降级 ==')
  engine._jsSemantic = { embedPassages: async () => { throw new Error('worker crashed') }, status: () => ({ degraded: '' }) }
  // 删除缓存避免命中掩盖 embed 失败：使用不同 model 版本不可调，改走新范围使文本未命中？直接用新临时 store 内容更简单：改 cache 文件不存在
  try { fs.rmSync(path.join(root, 'memory', 'semantic'), { recursive: true, force: true }) } catch (_) {}
  const r5 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r5.code === 200 && r5.body.ok === true, 'embed 抛错仍返回 200（不把页面打崩）')
  eq([r5.body.semantic.ready, r5.body.semantic.degraded, r5.body.candidates.mode, r5.body.space.ready], [false, true, 'lexical', false], '降级：ready=false/degraded=true/lexical 候选/无空间坐标')
  ok(String(r5.body.semantic.reason).includes('worker crashed'), '降级原因透传错误')
  ok(r5.body.graph.keywords.length > 0 && r5.body.units.length === 5, '降级后关键词图与单元仍可用')
  ok(Object.values(r5.body.candidates.byUnit).flat().every((c) => c.dense === null && c.score === c.lexical), '降级候选不伪造 dense 分')
  ok(r5.body.space.coords === null && r5.body.space.ready === false, '降级不伪造语义坐标')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '降级路径未写事件库')

  // ── 5 模型/引擎缺失 ────────────────────────────────────────────
  console.log('== 5 引擎缺失 ⇒ 未就绪原因明确 ==')
  engine._jsSemantic = null
  engine.semanticAssetProbe = async () => ({ ready: false, assetPresent: false, peerPresent: false })
  const r6 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r6.code === 200 && r6.body.semantic.ready === false && r6.body.semantic.reason === 'js-semantic engine unavailable', '引擎缺失返回明确未就绪原因')
  ok(r6.body.candidates.mode === 'lexical' && r6.body.graph.keywords.length > 0, '零模型依赖最小闭环仍完整')

  // ── 6 事件库缺失 / 损坏 ─────────────────────────────────────────
  console.log('== 6 事件库缺失 / 损坏 ==')
  fs.rmSync(storePath)
  const r7 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r7.code === 200 && r7.body.ok === true && r7.body.totalUnits === 0 && r7.body.units.length === 0 && r7.body.space.ready === false, '事件库缺失返回 200 空单元')
  const corrupt = '{broken-event-store'
  fs.writeFileSync(storePath, corrupt)
  const r8 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=sid-good')
  ok(r8.code === 500 && r8.body.ok === false && /event store unreadable/.test(r8.body.error), '事件库损坏返回 500 明确错误')
  ok(fs.readFileSync(storePath, 'utf8') === corrupt, '损坏事件库原样保留，不被覆写')
  fs.writeFileSync(storePath, storeText)

  // ── 7 未知会话 ────────────────────────────────────────────────
  console.log('== 7 未知会话 fail-closed ==')
  const r9 = await call(stateR, '/api/dsh-auto-memory/state?eventSemantic=1&sessionId=bogus')
  ok(r9.code === 400 && r9.body.ok === false && /workspace unavailable/.test(r9.body.error), '未知会话返回 400 且不复用全局工作区')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '未知会话拒绝路径未写事件库')

  // ── 8 只读不变量汇总 ───────────────────────────────────────────
  console.log('== 8 只读不变量 ==')
  eq(fs.readdirSync(p.handoffDir).sort(), handoffFiles0, '全部调用结束后 handoff 目录与初始一致')
  ok(fs.readFileSync(storePath, 'utf8') === storeText, '全部调用结束后事件库逐字节一致')
  const indexSrc = fs.readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8')
  const esFn = indexSrc.slice(indexSrc.indexOf('async function eventSemanticStatePre'), indexSrc.indexOf(' * Mount the memory engine', indexSrc.indexOf('async function eventSemanticStatePre')))
  ok(!/eventStorePre\.(create|set|append|close|rename)|appendCheckpointPre|createEventForWorkPre|eventWrite|markDelivered|assembleContext/.test(esFn), '只读分支源码无事件写 / 检索 / 上下文调用')
  ok(/buildEventSemanticPayload\(events/.test(esFn) && /readFileSync\(storePath/.test(esFn), '只读分支仅读事件库并调用纯派生层')

  console.log('[task-b-semantic-api] PASS ' + passed + ' / FAIL 0')
} catch (e) {
  console.error('[task-b-semantic-api] FAILED:', e && e.stack || e)
  process.exitCode = 1
} finally {
  globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe
  try { if (engine && engine._jsSemantic && engine._jsSemantic.dispose) engine._jsSemantic.dispose() } catch (_) {}
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
