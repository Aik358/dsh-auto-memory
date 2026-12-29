#!/usr/bin/env node
/**
 * tests/smoke/smoke-test-p1-vector-identity-wiring.mjs — CR-10 P1 向量稳定身份接线验收
 *
 * 覆盖：
 *  1. 下标偏移不换向量身份（头部插入后 cpB 的 vectorKey/池内键/chunkId 不变；纯向量查询词法 0 命中、命中向量臂且 bestCheckpoint 指向最新 /cp/2，真下钻读到 cpB 原文）
 *  2. 无 idemKey / 重复 idemKey 降级安全（identityKind=index、池内键回退 itemId 派生、不冲突不抛错，hit/bestCheckpoint 指向各自当前 idx）
 *  3. 同一 idemKey 修改正文后旧向量不冒充（chunkId 改变、旧 chunkId 不进白名单、旧向量被 replaceItemChunks 原子替换、纯向量打分不拿旧文本向量给新文本加分）
 *  4. 折叠回滚向量不丢（apply 不进实时白名单不嵌入；回滚 observe/off 后纯向量查询 0 新增嵌入直接命中；跨重启 loadFromDisk 同样 0 重嵌；回收守卫保护折叠块/跨工作区/宽限期内条目）
 *  5. 内建变异对照：强制用含 idx 的 itemId 派生池键时，①的 chunkId 一致性断言必红
 *  6. 附加契约：跨工作区 scopeRef 隔离、recallSecondCheckpointWeight=0 / recallFreshnessShadowEnabled=false 默认不被意外开启
 *
 * 临时文件全部放 D:/mv2-research-output/tmp/p1vecid-work/；不创建/链接/修改任何 node_modules；不触碰 C 盘文件。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = process.env.P1VECID_REPO_ROOT || path.resolve(here, '..', '..')
const WORK_BASE = 'D:/mv2-research-output/tmp/p1vecid-work'
fs.mkdirSync(WORK_BASE, { recursive: true })
const ROOT = fs.mkdtempSync(path.join(WORK_BASE, 'cr10-p1vecid-'))
for (const sub of ['tmp', 'dsh-home']) fs.mkdirSync(path.join(ROOT, sub), { recursive: true })
for (const [k, v] of Object.entries({
  TEMP: path.join(ROOT, 'tmp'), TMP: path.join(ROOT, 'tmp'), TMPDIR: path.join(ROOT, 'tmp'),
  DSH_HOME: path.join(ROOT, 'dsh-home'),
})) process.env[k] = v

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const libUrl = (rel) => pathToFileURL(path.join(repoRoot, 'lib', rel)).href

const { buildEventSourceDescriptors } = await import(libUrl('recall-sources/event.js'))
const {
  recallMemoryUnifiedMain,
  ensureUnifiedRecallContext,
  workspaceEntityKey,
  reinforceScopeRefOf,
  vectorPoolItemKeyOf,
  buildExpectedChunkSet,
  expectedChunkIdsForItem,
  selectPrunablePoolChunksPre,
} = await import(libUrl('recall-unified.js'))
const foldMod = await import(libUrl('event-lifecycle-fold.js'))
const vecMod = await import(libUrl('vector-identity.js'))
const chunkMod = await import(libUrl('recall-chunker.js'))
const { createRecallVectorPools } = await import(libUrl('recall-vector-pools.js'))

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (e) { fail++; console.error('FAIL ' + name + '\n' + ((e && e.stack) || e)) }
}

const evDesc = () => buildEventSourceDescriptors().find((d) => d.sourceId === 'S-EVENTS')
const makeAgent = (ws, sid = 'ses-p1vecid') => ({ session: { id: sid, header: { cwd: ws }, snapshotEvents: () => [] } })

function setupWorkspace(tag, events) {
  const ws = path.join(ROOT, 'ws-' + tag)
  const projectDir = path.join(ROOT, 'mem-' + tag)
  const handoffDir = path.join(projectDir, 'handoff')
  for (const d of [ws, handoffDir]) fs.mkdirSync(d, { recursive: true })
  const storePath = path.join(handoffDir, 'event-store.json')
  const writeStore = (evs) => fs.writeFileSync(storePath, JSON.stringify({ schema: 'v4_event_store_v1', updatedAt: Date.now(), events: evs }, null, 2), 'utf8')
  writeStore(events)
  fs.writeFileSync(path.join(projectDir, 'MEMORY.md'), '', 'utf8')
  const paths = {
    ws, projectDir, handoffDir,
    notesPath: path.join(projectDir, 'MEMORY.md'),
    userFile: path.join(process.env.DSH_HOME, 'memory', 'MEMORY.md'),
    reflectDir: path.join(projectDir, 'reflections'),
    planPath: path.join(handoffDir, 'PLAN.md'),
  }
  return { ws, projectDir, handoffDir, paths, storePath, writeStore }
}

// Semantic mock C2 engine:
// - marker tokens map to distinct unit-vector axes;
// - special query tokens "zzvecaxis<N>zz" map directly to axis N (never present in checkpoint text),
//   guaranteeing lexicalScoreOf === 0 for those queries so hits come 100% from the vector pool.
const AXIS_TOKENS = { 0: 'coralfalcon', 1: 'violetotter', 2: 'amberheron', 3: 'silvermarten', 4: 'cobaltwren' }
function unitAxis(axis) {
  const v = new Float32Array(384)
  v[axis] = 1
  v[30] = 0.02
  const n = Math.hypot(...v)
  for (let i = 0; i < 384; i++) v[i] /= n
  return v
}
function vecOfText(t) {
  const low = String(t || '').toLowerCase()
  const m = /zzvecaxis(\d+)zz/.exec(low)
  if (m) return unitAxis(Number(m[1]))
  for (const [axis, tok] of Object.entries(AXIS_TOKENS)) {
    if (low.includes(tok)) return unitAxis(Number(axis))
  }
  return unitAxis(20)
}
function makeC2Spy() {
  const embeddedTexts = []
  return {
    embeddedTexts,
    embedQuery: async (t) => vecOfText(t),
    embedPassages: async (ts) => {
      for (const t of ts) embeddedTexts.push(String(t))
      return ts.map(vecOfText)
    },
  }
}

function makeEngine(env, config = {}, c2Engine = makeC2Spy()) {
  const engine = {
    configLoaded: true,
    config: {
      handoffEnabled: false, ledgerDocEnabled: false, coldRecallMode: 'strict',
      recallSecondCheckpointWeight: 0, recallFreshnessShadowEnabled: false,
      ...config,
    },
    _jsSemantic: c2Engine,
    resolvePaths: async () => env.paths,
  }
  return { engine, c2Engine }
}

const readCat = (env, cfg = {}) => evDesc().readCatalog({
  handoffDir: env.handoffDir, workspaceCwd: env.ws, paths: env.paths, config: cfg,
})

function makeCtxLike(pools = { embedderIds: {} }) {
  return { chunkMod, pools, embedder: {} }
}

function poolChunkIdsFor(poolName, it, scopeRef) {
  const text = it.embedText || it.lexicalText || ''
  const res = poolName === 'c2' ? chunkMod.chunkForC2(text) : chunkMod.chunkForC3(text)
  return expectedChunkIdsForItem(makeCtxLike(), poolName, it, res.chunks || [], scopeRef)
}

function spyPoolEmbedRequests(ctx) {
  if (ctx.__reqSpy) return ctx.__reqSpy
  const arr = []
  const orig = ctx.embedder.embedPassages.bind(ctx.embedder)
  ctx.embedder.embedPassages = async (poolName, rows, opts) => {
    for (const r of (rows || [])) arr.push({ poolName, itemId: String(r.itemId), chunkId: String(r.chunkId), text: String(r.text || '') })
    return orig(poolName, rows, opts)
  }
  ctx.__reqSpy = arr
  return arr
}

async function disposeCtxOf(engine) {
  try {
    const p = engine._recallUnifiedInitPromise
    if (p) {
      const ctx = await p
      if (ctx && ctx.scheduler && typeof ctx.scheduler.dispose === 'function') ctx.scheduler.dispose()
    }
  } catch (_) {}
  delete engine._recallUnifiedInitPromise
}

try {
  await test('CR-10① 下标偏移不换向量身份：头部插入后 cpB 键/chunkId 不变，纯向量命中最新 /cp/2 且下钻读到 cpB 原文（0 重嵌）', async () => {
    const evId = 'evt_vecid0001'
    const ev0 = {
      id: evId, name: '向量稳定身份测试事件', summary: '索引偏移验证', status: 'active', updatedAt: Date.now(),
      sections: { goal: '验证向量身份与下标解耦', doing: '', deadend: '', next: '' },
      checkpoints: [
        { kind: 'progress', text: 'cpA 普通构建步骤记录 amberheron Alpha 甲', idemKey: 'idem-cpA', at: Date.now() },
        { kind: 'progress', text: 'cpB 独有迁移方案 coralfalcon 关键结论正文', idemKey: 'idem-cpB', at: Date.now() + 1 },
        { kind: 'progress', text: 'cpC 普通收尾验收记录 violetotter Gamma 丙', idemKey: 'idem-cpC', at: Date.now() + 2 },
      ],
    }
    const env = setupWorkspace('cr1', [ev0])
    const d = evDesc()
    const cat0 = await readCat(env, { lifecycleMode: 'observe' })
    const cpB0 = cat0.items.find((it) => it.idemKey === 'idem-cpB')
    assert.ok(cpB0, 'cpB must exist before insertion')
    assert.equal(cpB0.itemId, 'evt:' + evId + '/cp/1')
    assert.equal(cpB0.identityKind, 'idemKey')
    assert.equal(cpB0.vectorKey, 'ckpt:' + evId + ':idem:idem-cpB')
    assert.equal(cpB0.vectorIdentityKey, cpB0.vectorKey, 'non-enum vectorIdentityKey also present')
    assert.equal(Object.keys(cpB0).includes('checkpointStableKey'), false, 'non-enum metadata stays out of Object.keys')

    const scopeRef = reinforceScopeRefOf(env.ws)
    const poolKey0 = vectorPoolItemKeyOf(scopeRef, cpB0)
    const chunkIds0 = poolChunkIdsFor('c2', cpB0, scopeRef)

    // Phase A: embed cpB (idx 1) into real pool via production scheduler and persist to disk.
    const cacheDir = path.join(ROOT, 'cache-cr1')
    const c2SpyWarm = makeC2Spy()
    const { engine: engWarm } = makeEngine(env, { lifecycleMode: 'observe' }, c2SpyWarm)
    const depsWarm = { c2Engine: c2SpyWarm, pythonSidecar: null, cacheDir, loadFromDisk: false }
    const ctxWarm = await ensureUnifiedRecallContext(engWarm, depsWarm)
    const poolItemsWarm = cat0.items.map((it) => ({ ...it, itemId: vectorPoolItemKeyOf(scopeRef, it) }))
    await ctxWarm.scheduler.ensureForeground('c2', poolItemsWarm, { maxItems: 32, maxChunks: 64, timeoutMs: 4000 })
    await ctxWarm.pools.saveToDisk()
    for (const cid of chunkIds0) assert.equal(ctxWarm.pools.hasFresh('c2', cid), true, 'cpB embedded before insertion')
    await disposeCtxOf(engWarm)

    // Phase B: insert a brand-new checkpoint at head (cpA 0->1, cpB 1->2, cpC 2->3).
    const ev1 = JSON.parse(JSON.stringify(ev0))
    ev1.checkpoints.unshift({ kind: 'progress', text: '头部新插入检查点 plain insertion note 琥珀普通词', idemKey: 'idem-cpNew', at: Date.now() + 99 })
    env.writeStore([ev1])
    const cat1 = await readCat(env, { lifecycleMode: 'observe' })
    const cpB1 = cat1.items.find((it) => it.idemKey === 'idem-cpB')
    assert.equal(cpB1.itemId, 'evt:' + evId + '/cp/2', 'public itemId reflects current idx 2')
    assert.equal(cpB1.checkpointIndex, 2)
    assert.equal(cpB1.vectorKey, cpB0.vectorKey, 'vectorKey must NOT change when idx shifts')
    assert.equal(vectorPoolItemKeyOf(scopeRef, cpB1), poolKey0, 'pool item key must NOT change when idx shifts')
    const chunkIds1 = poolChunkIdsFor('c2', cpB1, scopeRef)
    assert.deepEqual(chunkIds1, chunkIds0, 'chunkIds for unchanged cpB text must be 100% identical after idx shift')
    const allowed1 = buildExpectedChunkSet(makeCtxLike(), 'c2', cat1.items, scopeRef)
    for (const cid of chunkIds0) assert.ok(allowed1.has(cid), 'existing cpB chunkId must already be in current allowlist after insertion')

    // Phase C: brand-new engine loads pool from disk (0 passage embeds needed for cpB); query with pure vector probe
    // "zzvecaxis0zz" which maps to coralfalcon axis (dim 0) and NEVER appears in any checkpoint text (lexRank must be null).
    const c2SpyRead = makeC2Spy()
    const { engine: engRead } = makeEngine(env, { lifecycleMode: 'observe' }, c2SpyRead)
    const depsRead = { c2Engine: c2SpyRead, pythonSidecar: null, cacheDir, loadFromDisk: true }
    const ctxReadEarly = await ensureUnifiedRecallContext(engRead, depsRead)
    const reqSpyRead = spyPoolEmbedRequests(ctxReadEarly)
    const outHits = []
    const publicHits = []
    await recallMemoryUnifiedMain(engRead, 'zzvecaxis0zz', 10, makeAgent(env.ws), 'memory', { format: 'l0', _outHits: outHits, hits: publicHits }, depsRead)
    assert.ok(publicHits.some((h) => h.itemId === 'evt:' + evId + '/cp/2' || h.itemId === 'evt:' + evId), 'opts.hits public itemId uses current public id space: ' + JSON.stringify(publicHits.map((h) => h.itemId)))
    const cpBHit = outHits.find((h) => h.bestCheckpoint && h.bestCheckpoint.idemKey === 'idem-cpB')
    assert.ok(cpBHit, 'expected pure vector hit for cpB: hits=' + JSON.stringify(outHits.map((h) => ({ id: h.id, via: h.matchedVia, bc: h.bestCheckpoint && h.bestCheckpoint.idemKey }))))
    assert.ok(cpBHit.matchedVia.includes('c2'), 'cpB hit matched via C2 vector arm')
    assert.equal(cpBHit.arms.lexRank, null, 'probe query has zero lexical rank — hit proves pure vector identity match, not lexical')
    assert.equal(cpBHit.bestCheckpoint.checkpointIndex, 2, 'bestCheckpoint.checkpointIndex is CURRENT idx 2, not stale 1')
    assert.equal(cpBHit.bestCheckpoint.rawItemId || cpBHit.bestCheckpoint.itemId, 'evt:' + evId + '/cp/2', 'bestCheckpoint public itemId (rawItemId) is current /cp/2')
    assert.ok(String(cpBHit.bestCheckpoint.detailText).includes('coralfalcon'), 'hit detailText is cpB text, not whatever now sits at idx 1')

    // ResolveItem drilldown on the reported public itemId returns exact cpB text at current idx 2.
    const resolvedCpB = await d.resolveItem(cpBHit.bestCheckpoint.rawItemId || cpBHit.bestCheckpoint.itemId, { handoffDir: env.handoffDir, paths: env.paths, workspaceCwd: env.ws })
    assert.ok(resolvedCpB && resolvedCpB.idemKey === 'idem-cpB' && String(resolvedCpB.detailText || resolvedCpB.embedText).includes('coralfalcon') && resolvedCpB.checkpointIndex === 2, 'resolveItem(/cp/2) reads exact cpB original')
    // Counter-proof: old /cp/1 now holds cpA, proving a vector following old idx 1 would have fetched the wrong text.
    const atOldIdx = await d.resolveItem('evt:' + evId + '/cp/1', { handoffDir: env.handoffDir, paths: env.paths, workspaceCwd: env.ws })
    assert.equal(atOldIdx.idemKey, 'idem-cpA', 'old /cp/1 is now cpA — following idx would have mismatched')

    // 0 re-embeddings of unchanged cpA/cpB/cpC chunkIds after head insertion (only brand-new head item may embed).
    const cat1OffIds = cat1.items.filter((it) => it.idemKey !== 'idem-cpNew').flatMap((it) => poolChunkIdsFor('c2', it, scopeRef))
    const setOffIds = new Set(cat1OffIds)
    await new Promise((r) => setTimeout(r, 300))
    const reembeddedUnchanged = reqSpyRead.filter((r) => setOffIds.has(r.chunkId))
    assert.deepEqual(reembeddedUnchanged, [], '0 re-embeddings of unchanged cpA/cpB/cpC chunkIds after index shift: ' + JSON.stringify(reembeddedUnchanged))
    assert.equal(poolKey0, workspaceEntityKey(scopeRef, 'S-EVENTS', cpB0.vectorKey), 'pool key uses workspaceEntityKey(scopeRef, sourceId, vectorKey)')
    await disposeCtxOf(engRead)
  })

  await test('CR-10② 无 idemKey / 重复 idemKey 检查点安全降级：不冲突不抛错，hit.itemId 与下钻指向各自正确当前 idx', async () => {
    const evId = 'evt_vecid0002'
    const ev = {
      id: evId, name: '降级安全检查点事件', summary: '', status: 'active', updatedAt: Date.now(),
      checkpoints: [
        { kind: 'progress', text: '无键第一条 amberheron 内容甲', at: Date.now() },
        { kind: 'progress', text: '重复键第一份 violetotter 内容乙', idemKey: 'dup-idem', at: Date.now() + 1 },
        { kind: 'progress', text: '重复键第二份 cobaltwren 内容丙', idemKey: 'dup-idem', at: Date.now() + 2 },
        { kind: 'progress', text: '持久 uid 项 silvermarten uid 正文', uid: 'uid-stable-9', idemKey: 'dup-idem', at: Date.now() + 3 },
      ],
    }
    const env = setupWorkspace('cr2', [ev])
    const cat = await readCat(env)
    const cps = cat.items.filter((it) => it.kind === 'event-checkpoint')
    assert.equal(cps.length, 4)
    assert.equal(cps[0].identityKind, 'index', 'missing idemKey falls back to index')
    assert.equal(cps[1].identityKind, 'index', 'duplicate idemKey A falls back to index')
    assert.equal(cps[2].identityKind, 'index', 'duplicate idemKey B falls back to index')
    assert.equal(cps[3].identityKind, 'uid', 'uid wins over ambiguous idemKey')
    const scopeRef = reinforceScopeRefOf(env.ws)
    assert.equal(vectorPoolItemKeyOf(scopeRef, cps[0]), workspaceEntityKey(scopeRef, 'S-EVENTS', cps[0].itemId), 'index fallback keeps itemId-derived pool key')
    assert.notEqual(vectorPoolItemKeyOf(scopeRef, cps[1]), vectorPoolItemKeyOf(scopeRef, cps[2]), 'two duplicate-idemKey items never collide on pool key')
    assert.equal(vectorPoolItemKeyOf(scopeRef, cps[3]), workspaceEntityKey(scopeRef, 'S-EVENTS', cps[3].vectorKey))

    const c2Spy = makeC2Spy()
    const { engine } = makeEngine(env, { lifecycleMode: 'observe' }, c2Spy)
    const deps = { c2Engine: c2Spy, pythonSidecar: null, cacheDir: path.join(ROOT, 'cache-cr2'), loadFromDisk: false }
    // Warm pool once via production scheduler (recall-unified foreground only warms lexical-ranked items).
    const ctxWarm2 = await ensureUnifiedRecallContext(engine, deps)
    const poolItems2 = cat.items.map((it) => ({ ...it, itemId: vectorPoolItemKeyOf(scopeRef, it) }))
    await ctxWarm2.scheduler.ensureForeground('c2', poolItems2, { maxItems: 32, maxChunks: 64, timeoutMs: 4000 })
    const cases = [
      { probe: 'zzvecaxis4zz', idx: 2, textPart: 'cobaltwren' },
      { probe: 'zzvecaxis3zz', idx: 3, textPart: 'silvermarten' },
      { probe: 'zzvecaxis1zz', idx: 1, textPart: 'violetotter' },
      { probe: 'zzvecaxis2zz', idx: 0, textPart: 'amberheron' },
    ]
    for (const c of cases) {
      const hits = []
      await recallMemoryUnifiedMain(engine, c.probe, 10, makeAgent(env.ws), 'memory', { format: 'l0', _outHits: hits }, deps)
      const cpHit = hits.find((h) => h.bestCheckpoint && h.bestCheckpoint.checkpointIndex === c.idx)
      assert.ok(cpHit, 'vector probe axis for idx ' + c.idx + ' must hit that exact checkpoint; got=' + JSON.stringify(hits.map((h) => h.bestCheckpoint && h.bestCheckpoint.checkpointIndex)))
      assert.equal(cpHit.bestCheckpoint.rawItemId || cpHit.bestCheckpoint.itemId, 'evt:' + evId + '/cp/' + c.idx, 'bestCheckpoint public itemId matches current idx ' + c.idx)
      const resolved = await evDesc().resolveItem(cpHit.bestCheckpoint.rawItemId || cpHit.bestCheckpoint.itemId, { handoffDir: env.handoffDir, paths: env.paths, workspaceCwd: env.ws })
      assert.ok(resolved && resolved.checkpointIndex === c.idx && String(resolved.detailText || resolved.embedText).includes(c.textPart), 'itemId resolves to exact checkpoint containing ' + c.textPart)
    }
    await disposeCtxOf(engine)
  })

  await test('CR-10③ 同一 idemKey 修改正文后旧向量不冒充：chunkId 变、旧块退出白名单、旧向量被原子替换', async () => {
    const evId = 'evt_vecid0003'
    const ev = {
      id: evId, name: '文本新鲜度验证事件', summary: '', status: 'active', updatedAt: Date.now(),
      checkpoints: [
        { kind: 'progress', text: '原始旧语义正文 coralfalcon v1 方案', idemKey: 'idem-mut', at: Date.now() },
        { kind: 'progress', text: '另一条 amberheron 参照项', idemKey: 'idem-ref', at: Date.now() + 1 },
      ],
    }
    const env = setupWorkspace('cr3', [ev])
    const cat0 = await readCat(env, { lifecycleMode: 'observe' })
    const scopeRef = reinforceScopeRefOf(env.ws)
    const oldItem = cat0.items.find((it) => it.idemKey === 'idem-mut')
    const oldChunkIds = poolChunkIdsFor('c2', oldItem, scopeRef)

    // Embed OLD text (coralfalcon = axis 0) via real pipeline and persist to disk.
    const cacheDir = path.join(ROOT, 'cache-cr3')
    const c2Spy0 = makeC2Spy()
    const { engine: eng0 } = makeEngine(env, { lifecycleMode: 'observe' }, c2Spy0)
    const deps0 = { c2Engine: c2Spy0, pythonSidecar: null, cacheDir, loadFromDisk: false }
    const ctx0 = await ensureUnifiedRecallContext(eng0, deps0)
    const poolItems0 = cat0.items.map((it) => ({ ...it, itemId: vectorPoolItemKeyOf(scopeRef, it) }))
    await ctx0.scheduler.ensureForeground('c2', poolItems0, { maxItems: 32, maxChunks: 64, timeoutMs: 4000 })
    await ctx0.pools.saveToDisk()
    await disposeCtxOf(eng0)

    // Edit text of the SAME idemKey checkpoint in place: coralfalcon(axis 0) -> violetotter(axis 1).
    ev.checkpoints[0].text = '修改后全新语义正文 violetotter v2 改写方案'
    env.writeStore([ev])
    const cat1 = await readCat(env, { lifecycleMode: 'observe' })
    const newItem = cat1.items.find((it) => it.idemKey === 'idem-mut')
    assert.equal(newItem.vectorKey, oldItem.vectorKey, 'same idemKey keeps same vectorKey')
    assert.notEqual(newItem.contentHash, oldItem.contentHash, 'contentHash must change with embedText')
    assert.notEqual(newItem.embeddedTextHash, oldItem.embeddedTextHash, 'embeddedTextHash updates with embedText')
    const newChunkIds = poolChunkIdsFor('c2', newItem, scopeRef)
    for (const c of oldChunkIds) assert.ok(!newChunkIds.includes(c), 'new text must have different chunkId')
    const allowedAfter = buildExpectedChunkSet(makeCtxLike(), 'c2', cat1.items, scopeRef)
    for (const c of oldChunkIds) assert.ok(!allowedAfter.has(c), 'old stale chunkId must NOT be in current allowlist')

    // Load persisted pool into a fresh ctx and prove OLD vector gives ZERO score to current (new-text) item:
    const c2Spy1 = makeC2Spy()
    const { engine: eng1 } = makeEngine(env, { lifecycleMode: 'observe' }, c2Spy1)
    const deps1 = { c2Engine: c2Spy1, pythonSidecar: null, cacheDir, loadFromDisk: true }
    const ctx1 = await ensureUnifiedRecallContext(eng1, deps1)
    const poolKey = vectorPoolItemKeyOf(scopeRef, newItem)
    const qAxis0 = unitAxis(0)
    const scoresOldProbe = ctx1.pools.scorePool('c2', qAxis0, { allowChunkIds: allowedAfter })
    assert.equal(scoresOldProbe.get(poolKey), undefined, 'old vector (axis 0) is NOT used to score new text item under current allowlist')

    // Before new text is embedded, even direct lexical-free recall must NOT give cp0 old coralfalcon vector points:
    const hitsPre = []
    await recallMemoryUnifiedMain(eng1, 'zzvecaxis0zz', 8, makeAgent(env.ws), 'memory', { format: 'l0', _outHits: hitsPre }, { ...deps1, loadFromDisk: false })
    assert.ok(!hitsPre.some((h) => h.bestCheckpoint && h.bestCheckpoint.idemKey === 'idem-mut' && h.arms.lexRank === null), 'before re-embedding new text, cp0 gets no pure-vector hit from old vector')

    // Now simulate scheduler re-embedding new text under the SAME pool item key (replaceItemChunks atomically drops old chunkIds):
    await ctx1.scheduler.ensureForeground('c2', [{ ...newItem, itemId: poolKey }], { maxItems: 4, maxChunks: 8, timeoutMs: 4000 })
    for (const oldCid of oldChunkIds) assert.equal(ctx1.pools.hasFresh('c2', oldCid), false, 'old chunkId atomically removed by replaceItemChunks')
    for (const newCid of newChunkIds) assert.equal(ctx1.pools.hasFresh('c2', newCid), true, 'new chunkId embedded and present')

    // Pure vector probe for NEW axis (violetotter = axis 1) now hits current /cp/0 with new text:
    const hitsPost = []
    await recallMemoryUnifiedMain(eng1, 'zzvecaxis1zz', 8, makeAgent(env.ws), 'memory', { format: 'l0', _outHits: hitsPost }, { ...deps1, loadFromDisk: false })
    const hitCp = hitsPost.find((h) => h.bestCheckpoint && h.bestCheckpoint.idemKey === 'idem-mut')
    assert.ok(hitCp && (hitCp.bestCheckpoint.rawItemId || hitCp.bestCheckpoint.itemId) === 'evt:' + evId + '/cp/0', 'new-text vector hit resolves to current /cp/0: ' + JSON.stringify(hitsPost.map((h) => h.bestCheckpoint)))
    assert.equal(hitCp.arms.lexRank, null, 'hit from pure vector arm')
    assert.ok(hitCp.bestCheckpoint.detailText.includes('violetotter v2'), 'hit shows NEW text, not old text')

    // Fail-closed embeddedTextHash mismatch guard:
    const tampered = { ...newItem, embeddedTextHash: sha256('different text that was embedded') }
    assert.equal(vecMod.verifyEmbeddedTextHashPre({ embeddedTextHash: tampered.embeddedTextHash }, tampered.embedText).ok, false)
    const allowedTampered = buildExpectedChunkSet(makeCtxLike(), 'c2', [tampered], scopeRef)
    assert.equal(allowedTampered.size, 0, 'mismatched embeddedTextHash excludes item from vector allowlist')
    await disposeCtxOf(eng1)
  })

  await test('CR-10④ 折叠回滚向量不丢：apply 不进白名单不嵌入；回滚 observe/off 后 0 新增嵌入纯向量命中；回收守卫不误删', async () => {
    const evId = 'evt_vecid0004'
    const oldAt = Date.now() - 45 * 86400000
    const cps = []
    for (let i = 0; i < 46; i++) {
      cps.push({ kind: 'progress', at: oldAt + i * 1000, text: '第' + i + '号常规业务推进记录内容，记录普通构建步骤与阶段进展。', idemKey: 'idem-fold-' + i })
    }
    cps[13] = { kind: 'decision', at: oldAt, text: '第13号关键架构决策必须原样保留不参与折叠保护项', idemKey: 'idem-fold-decision' }
    const RARE_IDX = 9
    const RARE_MARK = 'silvermarten'
    cps[RARE_IDX].text = '常规阶段构建摘要记录已完成并通过初步自检确认流程无误。后续补充关键细节 ' + RARE_MARK + ' 作为核心凭证。'
    const ev = {
      id: evId, name: '折叠向量回滚测试父事件', summary: '折叠隐藏块向量保留验证', status: 'active', startMs: oldAt, updatedAt: Date.now(),
      sections: { goal: '折叠回滚验证目标', doing: '推进中', deadend: '', next: '收尾' },
      checkpoints: cps,
    }
    const env = setupWorkspace('cr4', [ev])
    const plan = foldMod.buildFoldPlanPre({ events: [ev], now: Date.now(), mode: 'apply' })
    const applied = foldMod.applyFoldPlanToSidecarPre(foldMod.createEmptyFoldSidecarPre(), plan, { events: [ev], now: Date.now() })
    assert.ok(plan.toFold.length >= 1, 'must produce fold group')
    const groupContaining9 = plan.toFold.find((g) => RARE_IDX >= g.startIndex && RARE_IDX <= g.endIndex)
    assert.ok(groupContaining9, 'idx 9 must be inside a foldable group')
    const scFile = foldMod.foldSidecarPathPre(env.handoffDir)
    foldMod.writeFoldSidecarAtomicPre(scFile, applied.sidecar)

    const cacheDir = path.join(ROOT, 'cache-cr4')
    const scopeRef = reinforceScopeRefOf(env.ws)
    // Phase 1: observe (unfolded) — embed everything once and persist.
    const c2Spy1 = makeC2Spy()
    const { engine: engObs } = makeEngine(env, { lifecycleMode: 'observe', eventFoldEnabled: true }, c2Spy1)
    const depsObs = { c2Engine: c2Spy1, pythonSidecar: null, cacheDir, loadFromDisk: false }
    const ctxObs = await ensureUnifiedRecallContext(engObs, depsObs)
    const catOff = await readCat(env, { lifecycleMode: 'observe' })
    const poolItemsOff = catOff.items.map((it) => ({ ...it, itemId: vectorPoolItemKeyOf(scopeRef, it) }))
    await ctxObs.scheduler.ensureForeground('c2', poolItemsOff, { maxItems: 100, maxChunks: 200, timeoutMs: 5000 })
    await ctxObs.pools.saveToDisk()
    const it9Off = catOff.items.find((it) => it.checkpointIndex === RARE_IDX)
    const chunkIds9 = poolChunkIdsFor('c2', it9Off, scopeRef)
    for (const cid of chunkIds9) assert.equal(ctxObs.pools.hasFresh('c2', cid), true, 'cp9 embedded in observe phase')
    const key9 = vectorPoolItemKeyOf(scopeRef, it9Off)
    await disposeCtxOf(engObs)

    // Phase 2: apply mode on a fresh engine loaded from disk: cp9 hidden from allowlist and NOT re-embedded.
    const c2Spy2 = makeC2Spy()
    const applyCfg = { lifecycleMode: 'apply', eventFoldEnabled: true }
    const { engine: engApply } = makeEngine(env, applyCfg, c2Spy2)
    const depsApply = { c2Engine: c2Spy2, pythonSidecar: null, cacheDir, loadFromDisk: true }
    const catApply = await readCat(env, applyCfg)
    assert.ok(!catApply.items.some((it) => it.itemId === 'evt:' + evId + '/cp/' + RARE_IDX), 'cp9 not in apply catalog')
    const ctxApply = await ensureUnifiedRecallContext(engApply, depsApply)
    const reqSpyApply = spyPoolEmbedRequests(ctxApply)
    const allowedApply = buildExpectedChunkSet(makeCtxLike(ctxApply.pools), 'c2', catApply.items, scopeRef)
    for (const cid of chunkIds9) {
      assert.equal(allowedApply.has(cid), false, 'fold-hidden cp9 chunkId must NOT be in apply live allowlist')
      assert.equal(ctxApply.pools.hasFresh('c2', cid), true, 'fold-hidden cp9 vector must STILL exist in pool during apply (not deleted)')
    }
    await recallMemoryUnifiedMain(engApply, 'zzvecaxis3zz', 8, makeAgent(env.ws), 'memory', { format: 'l0' }, depsApply)
    await new Promise((r) => setTimeout(r, 350))
    await recallMemoryUnifiedMain(engApply, RARE_MARK, 8, makeAgent(env.ws), 'memory', { format: 'l0' }, depsApply)
    const cp9ReembedsInApply = reqSpyApply.filter((r) => chunkIds9.includes(r.chunkId) || r.itemId === key9)
    assert.equal(cp9ReembedsInApply.length, 0, 'fold-hidden cp9 chunks must not be re-embedded during apply mode: ' + JSON.stringify(cp9ReembedsInApply))

    // Prune guard verification (pure read-only): fold-hidden, cross-workspace, grace-period, and partial-scan protected.
    const NOW = Date.now()
    const sweepCandidates = [
      { chunkId: chunkIds9[0], itemId: key9, vectorKey: it9Off.vectorKey, eventId: evId, checkpointIndex: RARE_IDX, missingSince: NOW - 400 * 86400000 },
      { chunkId: 'legacy-idx-key', itemId: workspaceEntityKey(scopeRef, 'S-EVENTS', 'evt:' + evId + '/cp/' + RARE_IDX), missingSince: NOW - 400 * 86400000 },
      { chunkId: 'gone-other-ws', itemId: workspaceEntityKey('other-ws', 'S-EVENTS', 'evt:evt_other/cp/0'), missingSince: NOW - 400 * 86400000 },
      { chunkId: 'gone-fresh', itemId: workspaceEntityKey(scopeRef, 'S-EVENTS', 'evt:evt_gone/cp/0'), missingSince: NOW - 1 * 86400000 },
      { chunkId: 'gone-old-unrelated', itemId: workspaceEntityKey(scopeRef, 'S-EVENTS', 'evt:evt_deleted/cp/0'), missingSince: NOW - 90 * 86400000 },
    ]
    assert.deepEqual(selectPrunablePoolChunksPre(sweepCandidates, { complete: false, scopeRef, now: NOW, sidecar: applied.sidecar, events: [ev] }), [], 'complete=false prunes nothing')
    assert.deepEqual(selectPrunablePoolChunksPre(sweepCandidates, { complete: true, scopeRef: '', now: NOW, sidecar: applied.sidecar, events: [ev] }), [], 'empty scopeRef fails closed')
    const prunedFull = selectPrunablePoolChunksPre(sweepCandidates, { complete: true, scopeRef, now: NOW, sidecar: applied.sidecar, events: [ev] })
    assert.deepEqual(prunedFull, ['gone-old-unrelated'], 'only unrelated, same-workspace, >30d grace, non-folded chunk is prunable; got ' + JSON.stringify(prunedFull))
    await disposeCtxOf(engApply)

    // Phase 3: rollback — switch lifecycleMode to observe (and also verify off) on brand-new engine loading pool from disk.
    for (const rbMode of ['observe', 'off']) {
      const c2SpyRb = makeC2Spy()
      const { engine: engRb } = makeEngine(env, { lifecycleMode: rbMode, eventFoldEnabled: true }, c2SpyRb)
      const depsRb = { c2Engine: c2SpyRb, pythonSidecar: null, cacheDir, loadFromDisk: true }
      const catRb = await readCat(env, { lifecycleMode: rbMode, eventFoldEnabled: true })
      const cp9Rb = catRb.items.find((it) => it.checkpointIndex === RARE_IDX)
      assert.ok(cp9Rb && cp9Rb.itemId === 'evt:' + evId + '/cp/' + RARE_IDX, 'after rollback to ' + rbMode + ', cp9 item restored at original public itemId')
      assert.equal(vectorPoolItemKeyOf(scopeRef, cp9Rb), key9, 'pool vector key unchanged across fold/unfold roundtrip')
      const ctxRb = await ensureUnifiedRecallContext(engRb, depsRb)
      const reqSpyRb = spyPoolEmbedRequests(ctxRb)
      assert.equal(ctxRb.pools.hasFresh('c2', chunkIds9[0]), true, 'cp9 vector still fresh in loaded pool')
      const rbHits = []
      // Pure vector probe on axis 3 (silvermarten) — never appears in probe string itself, lexRank must be null.
      const outRb = await recallMemoryUnifiedMain(engRb, 'zzvecaxis3zz', 10, makeAgent(env.ws), 'memory', { format: 'l0', _outHits: rbHits }, depsRb)
      await new Promise((r) => setTimeout(r, 320))
      const newEmbedsForCp9 = reqSpyRb.filter((r) => chunkIds9.includes(r.chunkId) || r.itemId === key9)
      assert.equal(newEmbedsForCp9.length, 0, '0 re-embeddings of rolled-back cp9 after switching to ' + rbMode)
      // Find top c2 hit among rbHits for axis 3; bestCheckpoint with checkpointIndex===RARE_IDX must be present.
      const hit9 = rbHits.find((h) => h.bestCheckpoint && h.bestCheckpoint.checkpointIndex === RARE_IDX)
      assert.ok(hit9, 'rolled-back cp9 vector hit directly from persisted pool in ' + rbMode + ': hits=' + JSON.stringify(rbHits.map((h) => ({ via: h.matchedVia, bc: h.bestCheckpoint && h.bestCheckpoint.checkpointIndex }))))
      assert.ok(hit9.matchedVia.includes('c2'), 'rolled-back cp9 hit via C2 vector arm (not just digest)')
      assert.equal(hit9.bestCheckpoint.rawItemId || hit9.bestCheckpoint.itemId, 'evt:' + evId + '/cp/' + RARE_IDX)
      assert.equal(hit9.arms.lexRank, null, 'rolled-back cp9 hit is pure vector match (lexRank === null)')
      assert.ok(String(hit9.bestCheckpoint.detailText).includes(RARE_MARK))
      assert.ok(outRb.includes(evId))
      await disposeCtxOf(engRb)
    }
  })

  await test('CR-10⑤ 变异对照（内存函数变异，不改仓库文件）：池键退回含 idx 的 itemId 时①的 chunkId 不变断言必红', async () => {
    const scopeRef = 'wsr_mutcheck0001'
    const itBefore = { kind: 'event-checkpoint', itemId: workspaceEntityKey(scopeRef, 'S-EVENTS', 'evt:evt_m/cp/1'), rawItemId: 'evt:evt_m/cp/1', vectorKey: 'ckpt:evt_m:idem:idem-cpB', identityKind: 'idemKey', sourceId: 'S-EVENTS', embedText: 'coralfalcon unchanged text', contentHash: sha256('coralfalcon unchanged text') }
    const itAfter = { ...itBefore, itemId: workspaceEntityKey(scopeRef, 'S-EVENTS', 'evt:evt_m/cp/2'), rawItemId: 'evt:evt_m/cp/2', checkpointIndex: 2 }
    // Real implementation: stable.
    const realBefore = poolChunkIdsFor('c2', itBefore, scopeRef)
    const realAfter = poolChunkIdsFor('c2', itAfter, scopeRef)
    assert.deepEqual(realAfter, realBefore, 'real production chunkId helper keeps cpB chunks identical across index shift')
    // Mutant: derive pool itemId from rawItemId (index-bearing) instead of vectorPoolItemKeyOf.
    const mutantExpected = (it) => {
      const res = chunkMod.chunkForC2(it.embedText)
      return res.chunks.map((ct) => chunkMod.computeChunkId({
        sourceId: it.sourceId, itemId: workspaceEntityKey(scopeRef, it.sourceId, it.rawItemId), embedderId: 'multilingual-e5-small-q8-recall-v1',
        projectionVersion: 'recall-proj-v1', chunkPolicyVersion: 'recall-e5-v1', contentHash: it.contentHash, chunkTextHash: sha256(ct),
      }))
    }
    let mutantRed = false
    try {
      assert.deepEqual(mutantExpected(itAfter), mutantExpected(itBefore))
    } catch (_) { mutantRed = true }
    assert.ok(mutantRed, 'MUTATION PROOF: reverting pool key to index-bearing itemId makes test ① chunkId equality RED')

    // index fallback guard: identityKind=index must not be promoted to vectorKey pool identity.
    const idxItem = { ...itBefore, identityKind: 'index', vectorKey: 'ckpt:evt_m:idx:1' }
    assert.equal(vectorPoolItemKeyOf(scopeRef, idxItem), idxItem.itemId, 'index fallback is NOT promoted to vectorKey pool identity')
  })

  await test('CR-10⑥ 跨工作区隔离 + 配置默认未被意外开启 + lib/index.js DEFAULT_CONFIG 键核对', async () => {
    const evIdShared = 'evt_shared01'
    const evA = { id: evIdShared, name: 'A区事件', checkpoints: [{ kind: 'progress', text: 'coralfalcon 甲区正文', idemKey: 'same-idem' }] }
    const evB = { id: evIdShared, name: 'B区事件', checkpoints: [{ kind: 'progress', text: 'violetotter 乙区正文', idemKey: 'same-idem' }] }
    const envA = setupWorkspace('cr6A', [evA])
    const envB = setupWorkspace('cr6B', [evB])
    const catA = await readCat(envA)
    const catB = await readCat(envB)
    const aItem = catA.items.find((x) => x.idemKey === 'same-idem')
    const bItem = catB.items.find((x) => x.idemKey === 'same-idem')
    assert.equal(aItem.vectorKey, bItem.vectorKey, 'vectorKey itself is event-scoped')
    const kA = vectorPoolItemKeyOf(reinforceScopeRefOf(envA.ws), aItem)
    const kB = vectorPoolItemKeyOf(reinforceScopeRefOf(envB.ws), bItem)
    assert.notEqual(kA, kB, 'workspaceEntityKey scopeRef keeps pool item keys isolated across workspaces')

    const fsLib = fs.readFileSync(path.join(repoRoot, 'lib', 'index.js'), 'utf8')
    assert.ok(/recallSecondCheckpointWeight:\s*0\b/.test(fsLib), 'index.js recallSecondCheckpointWeight remains 0')
    assert.ok(/recallFreshnessShadowEnabled:\s*false\b/.test(fsLib), 'index.js recallFreshnessShadowEnabled remains false')

    const ovA = catA.items.find((it) => it.kind === 'event-overview')
    assert.equal(vectorPoolItemKeyOf(reinforceScopeRefOf(envA.ws), ovA), workspaceEntityKey(reinforceScopeRefOf(envA.ws), 'S-EVENTS', ovA.itemId), 'event-overview keeps original itemId-derived pool key')
  })
} finally {
  await new Promise((r) => setTimeout(r, 600))
  for (let attempt = 0; attempt < 5; attempt++) {
    try { fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); break } catch (_) { await new Promise((r) => setTimeout(r, 200)) }
  }
}

console.log('SUMMARY PASS=' + pass + ' FAIL=' + fail)
process.exit(fail > 0 ? 1 : 0)
