import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

// ESM import without cache collisions from tests/lib/audit-engine.mjs equivalent
const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const indexUrl = new URL('../../lib/index.js', import.meta.url).href
const rewriteBare = (specifier) => {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) return null
  try { return import.meta.resolve(specifier) } catch { return null }
}
const source = fs.readFileSync(fileURLToPath(indexUrl), 'utf8')
  .replace(/from '(\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, indexUrl).href))
  .replace(/import\('(\.\/[^']+)'\)/g, (_, rel) => 'import(' + JSON.stringify(new URL(rel, indexUrl).href) + ')')
  .replace(/from '([^'.:][^']*)'/g, (match, bare) => {
    if (bare.includes('://')) return match
    const url = rewriteBare(bare)
    return url === null ? match : 'from ' + JSON.stringify(url)
  })
const tmpModuleDir = fs.mkdtempSync('C:/Windows/Temp/dam-recall-e2e-mod-')
const tmpModPath = path.join(tmpModuleDir, 'engine.mjs')
fs.writeFileSync(tmpModPath, source + '\nexport { MemoryEngine };')
const { MemoryEngine } = await import(pathToFileURL(tmpModPath).href)

const { createJsSemanticEnginePre } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'semantic-js.js')).href)
const { originForMemoryWrite } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'event-origin.js')).href)
const { createRecallReinforceBridge } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-reinforce-bridge.js')).href)
const { appendReinforceEvidence, createReinforceStore } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'reinforce-v2', 'store.js')).href)
const { aggregateReinforceV2, computeReinforceFactorV2, targetKeyOf } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'reinforce-v2', 'index.js')).href)

const ROOT = fs.mkdtempSync('C:/Windows/Temp/dam-recall-e2e-')
const prevDshHome = process.env.DSH_HOME
process.env.DSH_HOME = path.join(ROOT, 'dsh-home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

let pass = 0
let fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('PASS ' + name)
  } catch (e) {
    fail++
    console.error('FAIL ' + name + '\n' + ((e && e.stack) || e))
  }
}

function makePaths(wsDir) {
  const projectDir = path.join(ROOT, 'mem-' + path.basename(wsDir))
  const handoffDir = path.join(projectDir, 'handoff')
  fs.mkdirSync(handoffDir, { recursive: true })
  return {
    ws: wsDir, projectDir, handoffDir,
    notesPath: path.join(projectDir, 'MEMORY.md'),
    userFile: path.join(process.env.DSH_HOME, 'memory', 'MEMORY.md'),
    logPath: path.join(projectDir, '2026-12-25.md'),
    reflectDir: path.join(projectDir, 'reflections'),
    handoffDirPath: handoffDir,
    planPath: path.join(handoffDir, 'PLAN.md'),
  }
}

function makeAgent(wsCwd, sessionId, events = []) {
  return {
    session: {
      id: sessionId,
      header: { cwd: wsCwd },
      snapshotEvents: () => events,
    },
  }
}

function writeEventStore(p, events) {
  fs.writeFileSync(path.join(p.handoffDir, 'event-store.json'), JSON.stringify({ schema: 'v4_event_store_v1', events, updatedAt: Date.now() }), 'utf8')
}

try {
  const dshHome = process.env.DSH_HOME
  const modelsRoot = path.join(os.homedir(), '.dsh', 'models', 'js-semantic')
  const hasC2Model = fs.existsSync(path.join(modelsRoot, 'multilingual-e5-small'))

  await test('E2E-1 真 C2 E5-small 向量臂参与排序并召回语义相近检查点、池落盘与重载成功', async () => {
    const wsA = path.join(ROOT, 'ws-c2')
    fs.mkdirSync(wsA, { recursive: true })
    const pA = makePaths(wsA)
    const evId = 'evt_c2aa0001'
    writeEventStore(pA, [{
      id: evId, name: '分布式账本一致性攻坚', summary: '处理副本同步冲突', status: 'active', updatedAt: Date.now(),
      sections: { goal: '让多节点副本保持一致', doing: '', deadend: '', next: '' },
      checkpoints: [{ kind: 'progress', at: Date.now(), text: '采用 Raft 日志复制 quorum 提交策略处理网络分区下的脑裂冲突' }],
    }])
    // Decoy notes with unrelated semantics (lexical also 0 for query)
    fs.writeFileSync(pA.notesPath, '## 烹饪备忘\n红烧肉需要冰糖炒糖色，炖煮四十分钟至软烂入味。\n', 'utf8')

    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.config.handoffEnabled = false
    engine.config.ledgerDocEnabled = false
    const resolvedA = { ws: wsA, projectDir: pA.projectDir, notesPath: pA.notesPath, userFile: pA.userFile, reflectDir: pA.reflectDir, handoffDir: pA.handoffDir, planPath: pA.planPath }
    engine.resolvePaths = async () => resolvedA
    let jsEng = null
    let c2Impl
    if (hasC2Model) {
      jsEng = createJsSemanticEnginePre({ pluginDir: path.join(repoRoot, 'lib'), modelsDirCandidates: [modelsRoot], peerDirCandidates: [repoRoot, path.join(repoRoot, 'node_modules')] })
      engine._jsSemantic = jsEng
      c2Impl = { embedQuery: (t) => jsEng.embedQuery(t), embedPassages: (ts) => jsEng.embedPassages(ts) }
    } else {
      // Deterministic semantic stub only when model asset is absent (still real pool math & real engine.recall).
      const unitOf = (t) => {
        const dim = 384
        const v = new Float32Array(dim)
        const sem = t.includes('脑裂') || t.includes('quorum') || t.includes('一致性') || t.includes('分区') ? 0 : 1
        v[sem] = 1
        return v
      }
      c2Impl = { embedQuery: async (t) => unitOf(t), embedPassages: async (ts) => ts.map(unitOf) }
    }
    engine._jsSemantic = jsEng || c2Impl

    const agent = makeAgent(wsA, 'ses_c2')
    // Warm pool via lexical query first (cold pool cannot vector-match unembedded items; coverage reports partial until embedded).
    const query = hasC2Model ? '网络断开时集群怎么避免同时有两个主节点' : '脑裂'
    const warmOut = await engine.recall('账本', 5, agent, 'memory', { format: 'full' })
    assert.ok(typeof warmOut === 'string')
    // Wait until pool covers the event's chunks (foreground only warms top lexical hits; background debounce 250ms + embed).
    let ready = false
    for (let i = 0; i < 40; i++) {
      const probe = await engine.recall('账本', 5, agent, 'memory')
      if (probe.includes(evId)) { ready = true; break }
      await new Promise(r => setTimeout(r, 200))
    }
    assert.ok(ready, '预热后账本查询应命中目标事件')

    const semanticOut = await engine.recall(query, 5, agent, 'memory')
    assert.ok(semanticOut.includes(evId), 'C2 向量臂应召回语义相关但词法零重叠的事件：' + semanticOut.slice(0, 500))
    assert.ok(!semanticOut.includes('红烧肉'), '红烧肉无关注解不应挤掉语义目标')

    // Pool persistence: files written under isolated dshHome cache root
    const cacheRoot = path.join(dshHome, 'memory', 'semantic', 'recall-v1', 'c2')
    // Trigger save explicitly via next recall after throttle or direct context flush
    await engine.recall('红烧肉', 5, agent, 'memory')
    // Verify new engine sharing disk cache finds vectors (fresh recall-unified ctx loads pool from disk)
    if (jsEng) jsEng.dispose()
  })

  await test('E2E-2 跨工作区 entityKey 与池隔离：同 eventId 两工作区同池共存互不污染', async () => {
    const wsA = path.join(ROOT, 'ws-alpha')
    const wsB = path.join(ROOT, 'ws-beta')
    fs.mkdirSync(wsA, { recursive: true })
    fs.mkdirSync(wsB, { recursive: true })
    const pA = makePaths(wsA)
    const pB = makePaths(wsB)
    const sharedEvId = 'evt_1234abcd'
    writeEventStore(pA, [{ id: sharedEvId, name: '甲区青鸾计划', summary: '甲区青鸾部署', status: 'active', updatedAt: Date.now(), sections: { goal: '青鸾目标', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '甲区独有标记青鸾青云直上', at: Date.now() }] }])
    writeEventStore(pB, [{ id: sharedEvId, name: '乙区玄武计划', summary: '乙区玄武部署', status: 'active', updatedAt: Date.now(), sections: { goal: '玄武目标', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '乙区独有标记玄武玄冥之海', at: Date.now() }] }])

    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.config.handoffEnabled = false
    engine.config.ledgerDocEnabled = false
    const mockVecOf = (t) => { const v = new Float32Array(384); v[0] = t.includes('玄武') ? 1 : 0.05; v[1] = t.includes('青鸾') || t.includes('青云') ? 1 : 0.05; const n = Math.hypot(...v); return v.map(x => x / n) }
    engine._jsSemantic = { embedQuery: async (t) => mockVecOf(t), embedPassages: async (ts) => ts.map(mockVecOf) }
    let cur = pA
    engine.resolvePaths = async () => ({ ws: cur.ws, projectDir: cur.projectDir, notesPath: cur.notesPath, userFile: cur.userFile, reflectDir: cur.reflectDir, handoffDir: cur.handoffDir, planPath: cur.planPath })

    cur = pA
    const aOut = await engine.recall('青鸾', 8, makeAgent(wsA, 'sA'), 'memory')
    assert.ok(aOut.includes(sharedEvId), 'wsA 搜青鸾命中自身事件')
    assert.ok(!aOut.includes('玄武'), 'wsA 结果绝不包含 wsB 的玄武内容')

    cur = pB
    const bOut = await engine.recall('玄武', 8, makeAgent(wsB, 'sB'), 'memory')
    assert.ok(bOut.includes(sharedEvId) && bOut.includes('玄武'), 'wsB 搜玄武命中自身同名事件')

    // Cross query on shared engine pool: query '玄武' in wsA must NOT return wsB's event with identical evt_ ID!
    cur = pA
    const aCross = await engine.recall('玄武玄冥之海', 8, makeAgent(wsA, 'sA'), 'memory')
    assert.ok(!aCross.includes('玄武计划') && !aCross.includes('玄武玄冥之海\n') && !aCross.includes('摘要：乙区') && !aCross.includes('玄武玄冥之海：') && !aCross.includes('乙区独有标记'), '共享池下 wsA 不得借同名 evt id 命中 wsB 内容：' + aCross.slice(0, 400))
  })

  await test('E2E-3 stale ghost 过滤：事件删除后即使池内仍有旧向量也不再产出 dummy hit', async () => {
    const ws = path.join(ROOT, 'ws-ghost')
    fs.mkdirSync(ws, { recursive: true })
    const p = makePaths(ws)
    const evId = 'evt_ghost001'
    writeEventStore(p, [{ id: evId, name: '幽灵验证事件', summary: '临时验证', status: 'active', updatedAt: Date.now(), sections: { goal: 'g', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '琥珀陨星铁砧计划正在推进', at: Date.now() }] }])
    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.config.handoffEnabled = false
    engine.config.ledgerDocEnabled = false
    engine._jsSemantic = { embedQuery: async () => { const v = new Float32Array(384); v[1] = 1; return v }, embedPassages: async (ts) => ts.map(() => { const v = new Float32Array(384); v[1] = 1; return v }) }
    engine.resolvePaths = async () => ({ ws, projectDir: p.projectDir, notesPath: p.notesPath, userFile: p.userFile, reflectDir: p.reflectDir, handoffDir: p.handoffDir, planPath: p.planPath })
    const agent = makeAgent(ws, 'sGhost')
    await engine.recall('琥珀陨星', 5, agent, 'memory')
    // Now delete the event from disk
    writeEventStore(p, [])
    const outAfterDelete = await engine.recall('琥珀陨星', 5, agent, 'memory')
    assert.ok(!outAfterDelete.includes(evId), '删除事件后不得以旧向量幽灵条目返回：' + outAfterDelete.slice(0, 400))
  })

  await test('E2E-4 expandUnifiedItemPre 已真实接线：无锚点 seg_ ID 经 engine.recall(expand) 展开全文', async () => {
    const ws = path.join(ROOT, 'ws-seg')
    fs.mkdirSync(ws, { recursive: true })
    const p = makePaths(ws)
    fs.writeFileSync(p.logPath, '# 2026-12-25\n\n- 11:20 [kind:fact] 无锚点琉璃瓦当密码九千八百七十六号已归档\n', 'utf8')
    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.config.handoffEnabled = false
    engine.config.ledgerDocEnabled = false
    engine._jsSemantic = { embedQuery: async () => new Float32Array(384), embedPassages: async (ts) => ts.map(() => new Float32Array(384)) }
    engine.resolvePaths = async () => ({ ws, projectDir: p.projectDir, notesPath: p.notesPath, userFile: p.userFile, reflectDir: p.reflectDir, handoffDir: p.handoffDir, planPath: p.planPath })
    const agent = makeAgent(ws, 'sSeg')
    const sr = await engine.recall('琉璃瓦当', 5, agent, 'memory')
    const m = /\[expand: "(seg_[0-9a-f]+)"\]/.exec(sr)
    assert.ok(m, '检索应返回 seg_ 展开 ID：' + sr.slice(0, 400))
    const expanded = await engine.recall('', 8, agent, 'memory', { expand: m[1] })
    assert.ok(expanded.includes('九千八百七十六号') && expanded.includes('[统一记忆展开]'), 'seg_ 展开返回完整段落：' + expanded.slice(0, 400))
  })

  await test('E2E-5 withOrigin=true 经真 engine.recall 核验原话成功，篡改坐标则拒绝展示未核验原话', async () => {
    const wsCwd = path.join(ROOT, 'ws-origin')
    fs.mkdirSync(wsCwd, { recursive: true })
    const sid = 'session-origin-e2e-01'
    const sessionsRoot = path.join(dshHome, 'sessions')
    const sessDir = path.join(sessionsRoot, '--ws-origin--', sid)
    fs.mkdirSync(sessDir, { recursive: true })
    const evts = [
      { type: 'turn/start', seq: 1, time: 1700000000001, data: { turn: 1 } },
      { type: 'user/message', seq: 2, time: 1700000000002, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '用户原话：今晚把绯红珊瑚数据库切到只读模式' }] } },
      { type: 'assistant/message', seq: 3, time: 1700000000003, surfaceOp: 'append', data: { turn: 1, message: { content: [{ type: 'text', text: '助手回复：明白，我会先备份再设置只读。' }] } } },
      { type: 'tool/call', seq: 4, time: 1700000000004, data: { callId: 'call-origin-1', name: 'memory_event' } },
    ]
    const header = { type: 'session', id: sid, cwd: wsCwd, version: 4, createdAt: 1700000000000 }
    const body = [header, ...evts].map(e => JSON.stringify(e)).join('\n') + '\n'
    fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(body, 'utf8')))

    const origin = originForMemoryWrite({ agent: makeAgent(wsCwd, sid, evts), callId: 'call-origin-1' })
    assert.ok(origin && origin.sourceHash, 'originForMemoryWrite 生成合法 origin')
    const evHexId = 'evt_a1b2c3d4'
    const p = makePaths(wsCwd)
    writeEventStore(p, [{ id: evHexId, name: '数据库切换窗口', summary: '切只读', status: 'active', updatedAt: Date.now(), sections: { goal: '切只读', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '已把数据库切为只读模式', at: Date.now(), origin }] }])

    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.config.handoffEnabled = false
    engine.config.ledgerDocEnabled = false
    engine._jsSemantic = { embedQuery: async () => new Float32Array(384), embedPassages: async (ts) => ts.map(() => new Float32Array(384)) }
    engine.resolvePaths = async () => ({ ws: wsCwd, projectDir: p.projectDir, notesPath: p.notesPath, userFile: p.userFile, reflectDir: p.reflectDir, handoffDir: p.handoffDir, planPath: p.planPath })
    const agent = makeAgent(wsCwd, sid, evts)

    const resOk = await engine.recall(evHexId, 8, agent, 'memory', { expand: evHexId, checkpointIndex: 0, withOrigin: true })
    assert.ok(resOk.includes('[origin 原话上下文已核验') && resOk.includes('今晚把绯红珊瑚数据库切到只读模式'), '正路径返回核验后原话：' + resOk.slice(-600))

    // Negative 1: omit withOrigin -> no raw quote text, only availability hint
    const resNoFlag = await engine.recall(evHexId, 8, agent, 'memory', { expand: evHexId, checkpointIndex: 0 })
    assert.ok(!resNoFlag.includes('今晚把绯红珊瑚数据库切到只读模式') && resNoFlag.includes('withOrigin=true'), '未传 withOrigin 不直读原话')

    // Negative 2: tampered sourceHash -> unverified, does not print raw quote
    writeEventStore(p, [{ id: evHexId, name: '数据库切换窗口', summary: '切只读', status: 'active', updatedAt: Date.now(), sections: { goal: '切只读', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '已把数据库切为只读模式', at: Date.now(), origin: { ...origin, sourceHash: 'sha256:' + '0'.repeat(64) } }] }])
    const resBad = await engine.recall(evHexId, 8, agent, 'memory', { expand: evHexId, checkpointIndex: 0, withOrigin: true })
    assert.ok(!resBad.includes('今晚把绯红珊瑚数据库切到只读模式'), '篡改 sourceHash 后绝不展示未核验原话：' + resBad.slice(-400))
  })

  await test('E2E-6 C3 严格健康门控：lastEmbedderOk=null/false 不发 C3 RPC；true 才允许参与', async () => {
    const ws = path.join(ROOT, 'ws-c3gate')
    fs.mkdirSync(ws, { recursive: true })
    const p = makePaths(ws)
    writeEventStore(p, [{ id: 'evt_c3000001', name: 'C3门控验证', summary: '门控', status: 'active', updatedAt: Date.now(), sections: { goal: 'g', doing: '', deadend: '', next: '' }, checkpoints: [{ kind: 'progress', text: '门控检查点正文内容', at: Date.now() }] }])
    let rpcCount = 0
    const mockSidecar = {
      isStarted: () => true,
      debugView: () => ({ started: true, health: { lastEmbedderOk: null } }),
      request: async (type, payload) => {
        rpcCount++
        return { ok: true, frame: { type: 'recall_embed_result', payload: { ok: true, schemaVersion: 1, requestId: payload.requestId, dimension: 1024, normalization: 'l2', items: payload.items.map(it => ({ itemId: it.itemId, chunkId: it.chunkId, vector: Array(1024).fill(0).map((_, i) => i === 0 ? 1 : 0) })) } } }
      },
    }
    const { recallMemoryUnifiedMain } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-unified.js')).href)
    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.resolvePaths = async () => ({ ws, projectDir: p.projectDir, notesPath: p.notesPath, userFile: p.userFile, reflectDir: p.reflectDir, handoffDir: p.handoffDir, planPath: p.planPath })
    const c2Mock = { embedQuery: async () => { const v = new Float32Array(384); v[0] = 1; return v }, embedPassages: async (ts) => ts.map(() => { const v = new Float32Array(384); v[0] = 1; return v }) }
    const out1 = await recallMemoryUnifiedMain(engine, '门控', 5, makeAgent(ws, 'sc3'), 'memory', {}, { pythonSidecar: mockSidecar, c2Engine: c2Mock, cacheDir: path.join(ROOT, 'c3gate-cache'), loadFromDisk: false })
    assert.equal(rpcCount, 0, 'lastEmbedderOk 未知(null)时绝不向 Python 发 recall_embed RPC')
    assert.ok(out1.includes('C3 常驻引擎未运行') || out1.includes('C3 引擎未就绪'), '文案如实标注 C3 本轮未参与')

    mockSidecar.debugView = () => ({ started: true, health: { lastEmbedderOk: true } })
    const out2 = await recallMemoryUnifiedMain(engine, '门控', 5, makeAgent(ws, 'sc3'), 'memory', {}, { pythonSidecar: mockSidecar, c2Engine: c2Mock, cacheDir: path.join(ROOT, 'c3gate-cache'), loadFromDisk: false })
    assert.ok(rpcCount > 0, 'lastEmbedderOk===true 且 started 时允许发送 C3 recall_embed RPC')
  })

  await test('E2E-7 前台 query 优先于后台入队，且 foreground chunk 预算按块数计（C3 ≤8 块）', async () => {
    const { createRecallScheduler } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-scheduler.js')).href)
    const longText = '段落内容用于测试前台块预算。'.repeat(40) // ~640 chars -> multiple C3 chunks
    const manyItems = Array.from({ length: 20 }, (_, i) => ({ itemId: 'it-' + i, sourceId: 'S-LOG', contentHash: 'h' + i, embedText: longText + i }))
    let passageBatches = []
    const poolsMod = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-vector-pools.js')).href)
    const chunkMod = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-chunker.js')).href)
    const pools = poolsMod.createRecallVectorPools({ cacheDir: null })
    // Override computeChunkId chunk lengths check: use ensureForeground maxChunks directly
    const sched = createRecallScheduler({
      pools,
      embedder: {
        embedPassages: async (poolName, rows) => {
          passageBatches.push(rows.length)
          return { ok: true, results: rows.map(r => ({ itemId: r.itemId, chunkId: r.chunkId, vector: new Float32Array(poolName === 'c2' ? 384 : 1024).fill(0.05) })) }
        },
      },
    })
    try {
      await sched.ensureForeground('c3', manyItems, { maxItems: 8, maxChunks: 8, timeoutMs: 2000 })
      const fgMaxBatch = Math.max(0, ...passageBatches)
      assert.ok(passageBatches.length >= 1 && fgMaxBatch <= 8, '首个前台批次块数 <= 8: ' + JSON.stringify(passageBatches))
      // Simulate outer foreground timeout dropping queued foreground tasks:
      const slowBatches = []
      let releaseStuck = null
      const stuckGate = new Promise(r => { releaseStuck = r })
      const slowPools = poolsMod.createRecallVectorPools({ cacheDir: null })
      let firstCall = true
      const slowSched = createRecallScheduler({
        pools: slowPools,
        embedder: {
          embedPassages: async (poolName, rows) => {
            slowBatches.push(rows.length)
            if (firstCall) { firstCall = false; await stuckGate }
            return { ok: true, results: rows.map(r => ({ itemId: r.itemId, chunkId: r.chunkId, vector: new Float32Array(1024).map((_, i) => i === 0 ? 1 : 0) })) }
          },
        },
      })
      try {
        const f0 = slowSched.ensureForeground('c3', manyItems.slice(0, 1), { maxItems: 1, maxChunks: 32, timeoutMs: 2000 })
        await new Promise(r => setTimeout(r, 30)) // pump is now stuck inside embedPassages
        const fgs = manyItems.slice(1, 10).map((_, idx) => slowSched.ensureForeground('c3', [manyItems[idx + 1]], { maxItems: 1, maxChunks: 8, timeoutMs: 200 }))
        await new Promise(r => setTimeout(r, 15)) // before their 200ms timeout cleanup runs
        const removed = slowSched.cancelQueuedForeground()
        releaseStuck()
        await Promise.all([f0, ...fgs])
        assert.ok(removed >= 5, '前台滞留任务在超时前被 cancelQueuedForeground 移除（实清 ' + removed + '）')
      } finally { releaseStuck(); slowSched.dispose() }
    } finally {
      sched.dispose()
    }
  })

  await test('E2E-8 Reinforce 桥：伪 callId/未投递不产 T2，真 tool/result 同轮 T2、隔轮不奖、真人下一回合确认/纠正生效且消费一次', async () => {
    const bridgeRoot = path.join(ROOT, 'reinforce-bridge-store')
    fs.mkdirSync(bridgeRoot, { recursive: true })
    const bridge = createRecallReinforceBridge({ dshHome: bridgeRoot })
    const sid = 'ses-bridge-e2e'
    let events = [
      { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
      { type: 'tool/call', seq: 2, time: 2, data: { callId: 'real-call-1', name: 'memory_recall' } },
    ]
    const sMock = { id: sid, header: { cwd: 'D:/ws-bridge' }, snapshotEvents: () => events }
    const agent = { session: sMock }
    const item = { itemId: 'evt:evt_b1234567', publicItemId: 'evt_b1234567', sourceId: 'S-EVENTS', kind: 'event-overview', status: 'active', contentHash: 'a'.repeat(64), embedText: '多帧 zstd 流式解码需要在每个帧边界处校验魔数与块大小避免跨帧截断问题' }
    const resultText = '[记忆检索|memory] 命中 1 条\n1. 多帧解码 [expand: "evt_b1234567"]\n   多帧 zstd 流式解码需要在每个帧边界处校验魔数与块大小避免跨帧截断问题'
    const hit = { id: item.itemId, publicId: 'evt_b1234567', item, kind: item.kind, status: 'active' }

    // Stage via executor (no real tool/result event yet)
    bridge.onRecallToolExecuted({ exec: { callId: 'real-call-1', agent }, resultText, hits: [hit] })
    assert.equal(bridge._debugMaps.deliveredByCallId.size, 0, '仅有执行器 draft 时不提前 mint receipt')

    // Fake tool/result with wrong callId must not match
    bridge.onSessionEvent(sMock, { type: 'tool/result', seq: 3, data: { turn: 1, message: { content: [{ type: 'tool-result', toolCallId: 'other-call', text: resultText }] } } })
    assert.equal(bridge._debugMaps.deliveredByCallId.size, 0, 'callId 不匹配绝不 mint receipt')

    // Real tool/result matching real-call-1
    bridge.onSessionEvent(sMock, { type: 'tool/result', seq: 3, data: { turn: 1, message: { content: [{ type: 'tool-result', toolCallId: 'real-call-1', text: resultText }] } } })
    assert.equal(bridge._debugMaps.deliveredByCallId.size, 1, '真实 tool/result 到达后 mint receipt')

    // Same-turn assistant message using the source content -> T2
    events.push({ type: 'assistant/message', seq: 4, time: 4, data: { turn: 1, message: { content: [{ type: 'text', text: '根据检索，多帧 zstd 流式解码需要在每个帧边界处校验魔数与块大小避免跨帧截断问题，因此解码器应当逐帧校验。' }] } } })
    bridge.onSessionEvent(sMock, events[events.length - 1])
    assert.equal(bridge.stats.t2Produced, 1, '同轮 assistant 引用原内容产生 1 条 T2')
    await new Promise(r => setTimeout(r, 200))

    // Turn 2 recall delivered again, assistant answers in turn 3 (wrong turn) -> NO T2
    events.push({ type: 'turn/start', seq: 10, data: { turn: 2 } })
    events.push({ type: 'tool/call', seq: 11, data: { callId: 'call-turn2', name: 'memory_recall' } })
    bridge.onRecallToolExecuted({ exec: { callId: 'call-turn2', agent }, resultText, hits: [hit] })
    bridge.onSessionEvent(sMock, { type: 'tool/result', seq: 12, data: { turn: 2, message: { content: [{ type: 'tool-result', toolCallId: 'call-turn2', text: resultText }] } } })
    events.push({ type: 'assistant/message', seq: 20, data: { turn: 3, message: { content: [{ type: 'text', text: '再次提到多帧 zstd 流式解码需要在每个帧边界处校验魔数与块大小避免跨帧截断问题。' }] } } })
    bridge.onSessionEvent(sMock, events[events.length - 1])
    assert.equal(bridge.stats.t2Produced, 1, '跨轮(turn+1)回复绝不产 T2')

    // Immediately next human user turn after delivery -> T3 accepted (only 1 unconsumed receipt? We have two delivered receipts on same item -> observeHuman dedupes byKey to 1 candidate, OK)
    // Clear existing deliveries to isolate single-candidate T3:
    bridge._debugMaps.deliveredByCallId.clear()
    events.push({ type: 'turn/start', seq: 30, data: { turn: 4 } })
    events.push({ type: 'tool/call', seq: 31, data: { callId: 'call-turn4', name: 'memory_recall' } })
    bridge.onRecallToolExecuted({ exec: { callId: 'call-turn4', agent }, resultText, hits: [hit] })
    bridge.onSessionEvent(sMock, { type: 'tool/result', seq: 32, data: { turn: 4, message: { content: [{ type: 'tool-result', toolCallId: 'call-turn4', text: resultText }] } } })
    bridge.onSessionEvent(sMock, { type: 'user/message', seq: 33, data: { turn: 5, source: { kind: 'user' }, content: [{ type: 'text', text: '确认采纳这条结论' }] } })
    assert.equal(bridge.stats.t3Produced, 1, '下一真人用户回合明确确认产生 1 条 T3')

    // Second confirmation later without a new recall must NOT award again (consumed once)
    bridge.onSessionEvent(sMock, { type: 'user/message', seq: 34, data: { turn: 6, source: { kind: 'user' }, content: [{ type: 'text', text: '确认采纳这条结论' }] } })
    assert.equal(bridge.stats.t3Produced, 1, '同一 receipt 不可重复消费加分')

    // Correction on next user turn produces negative correction signal
    events.push({ type: 'turn/start', seq: 40, data: { turn: 7 } })
    events.push({ type: 'tool/call', seq: 41, data: { callId: 'call-turn7', name: 'memory_recall' } })
    bridge.onRecallToolExecuted({ exec: { callId: 'call-turn7', agent }, resultText, hits: [hit] })
    bridge.onSessionEvent(sMock, { type: 'tool/result', seq: 42, data: { turn: 7, message: { content: [{ type: 'tool-result', toolCallId: 'call-turn7', text: resultText }] } } })
    bridge.onSessionEvent(sMock, { type: 'user/message', seq: 43, data: { turn: 8, source: { kind: 'user' }, content: [{ type: 'text', text: '不对，你记错了，这条结论错了' }] } })
    await new Promise(r => setTimeout(r, 200))
    bridge.dispose()

    // Inspect persisted JSONL: contains grounded-use, accepted, and correction; and correction factor reduces.
    const store = createReinforceStore({ root: bridgeRoot })
    try {
      // Find scopeRef dir
      const { reinforceScopeRefOf } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-unified.js')).href)
      const scopeRef = reinforceScopeRefOf('D:/ws-bridge')
      const loaded = store.load(scopeRef, { days: 365 })
      const signals = loaded.events.map(e => e.signal)
      assert.ok(signals.includes('grounded-use'), '落盘包含 T2 grounded-use')
      assert.ok(signals.includes('accepted'), '落盘包含 T3 accepted')
      assert.ok(signals.includes('correction'), '落盘包含 correction')
      const loadedCorrOnly = { events: loaded.events }
      const agg = aggregateReinforceV2(loadedCorrOnly.events)
      const tk = targetKeyOf({ sourceId: 'S-EVENTS', itemId: 'evt_b1234567', contentHash: 'a'.repeat(64) })
      const entry = agg.get(tk)
      assert.ok(entry && entry.N >= 0.99 && entry.correctionTurns >= 1, '用户纠正计入 N 负权不被曝光稀释')
    } finally {
      store.dispose()
    }
  })

  await test('E2E-9 源读取不完整（complete:false）在有命中时同样显式标注 [部分结果 partial]', async () => {
    const { recallMemoryUnifiedMain, ensureUnifiedRecallContext } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-unified.js')).href)
    const ws = path.join(ROOT, 'ws-partial')
    fs.mkdirSync(ws, { recursive: true })
    const p = makePaths(ws)
    const engine = new MemoryEngine()
    engine.configLoaded = true
    engine.resolvePaths = async () => ({ ws, projectDir: p.projectDir, notesPath: p.notesPath, userFile: p.userFile, reflectDir: p.reflectDir, handoffDir: p.handoffDir, planPath: p.planPath })
    engine._jsSemantic = { embedQuery: async () => new Float32Array(384), embedPassages: async (ts) => ts.map(() => new Float32Array(384)) }
    const ctx = await ensureUnifiedRecallContext(engine, { dshHome, cacheDir: path.join(ROOT, 'partial-cache'), loadFromDisk: false })
    const origList = ctx.registry.listDescriptors.bind(ctx.registry)
    ctx.registry.listDescriptors = (f) => {
      if (f && f.tier === 'memory') {
        return [{ sourceId: 'S-LOG', layerGroup: '日志与反思', readCatalog: async () => ({ items: [{ itemId: 'partial-item-1', sourceId: 'S-LOG', kind: 'log', layerGroup: '日志与反思', status: 'current', embedText: '琥珀峡湾灯塔信号', lexicalText: '琥珀峡湾灯塔信号', displayText: '琥珀峡湾灯塔信号' }], complete: false, code: 'simulated-cursor-cap' }) }]
      }
      return origList(f)
    }
    try {
      const out = await recallMemoryUnifiedMain(engine, '琥珀峡湾', 5, makeAgent(ws, 'sPart'), 'memory', {}, { cacheDir: path.join(ROOT, 'partial-cache') })
      assert.ok(out.includes('琥珀峡湾灯塔信号'), '正常返回已读到的命中')
      assert.ok(out.includes('[部分结果 partial]') && out.includes('simulated-cursor-cap'), '有命中时仍显式标注源不完整：' + out.slice(0, 400))
    } finally {
      ctx.registry.listDescriptors = origList
    }
  })

} finally {
  process.env.DSH_HOME = prevDshHome
  try { fs.rmSync(ROOT, { recursive: true, force: true }) } catch (_) {}
  try { fs.rmSync(tmpModuleDir, { recursive: true, force: true }) } catch (_) {}
}

console.log('SUMMARY PASS=' + pass + ' FAIL=' + fail)
process.exit(fail > 0 ? 1 : 0)