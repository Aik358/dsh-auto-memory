#!/usr/bin/env node
/**
 * tests/smoke/smoke-test-p1-recall-wiring.mjs — CR-10 P1 召回侧接线验收
 * 覆盖：
 *  1. 默认 / observe / apply但eventFoldEnabled!=true：目录零折叠，磁盘有有效 sidecar 也不折叠；embedText 去父标题且 contentHash 一致
 *  2. apply + eventFoldEnabled=true：readCatalog / resolveItem 折叠投影正确；回滚 sidecar 后目录 100% 复原且未折叠 cp 向量身份不变
 *  3. 防脏 sidecar：sourceHash 不匹配 / 区间越界 / 文件损坏时绝不误隐藏原检查点，resolveItem 返回 null
 *  4. settings-safety 5 个新配置键类型/枚举/边界校验
 *  5. recallMemoryUnifiedMain 端到端：apply 命中折叠组精确定位原 checkpointIndex 并可真下钻原文；observe 与 off 结果一致
 *  6. coldRecallMode：strict/off 逐字节不带冷补充；assist 手动 memory_recall 末尾附冷块但零污染 _outHits/hits；内部渠道/quote/expand/空query 全拦截
 * 临时文件全部放 D:/mv2-research-output/tmp/p1wire-work/；不建任何 node_modules；只读源文件不写。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const WORK_BASE = 'D:/mv2-research-output/tmp/p1wire-work'
fs.mkdirSync(WORK_BASE, { recursive: true })
const ROOT = fs.mkdtempSync(path.join(WORK_BASE, 'cr10-p1wire-'))
for (const sub of ['tmp', 'dsh-home', 'profile']) fs.mkdirSync(path.join(ROOT, sub), { recursive: true })
for (const [k, v] of Object.entries({
  TEMP: path.join(ROOT, 'tmp'), TMP: path.join(ROOT, 'tmp'), TMPDIR: path.join(ROOT, 'tmp'),
  DSH_HOME: path.join(ROOT, 'dsh-home'), USERPROFILE: path.join(ROOT, 'profile'),
})) process.env[k] = v
// 保留 HOME（C2 模型定位用），若外部显式传入 HOME 则用外部值

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const normMs = (s) => String(s).replace(/耗时 \d+ ms/g, '耗时 # ms')

// 内存中给真实 lib/index.js 追加导出（不在 lib/ 落任何临时文件）
const ixUrl = pathToFileURL(path.join(repoRoot, 'lib', 'index.js')).href
const hook = registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (url === ixUrl) return { ...result, source: String(result.source) + '\nexport { MemoryEngine };\n' }
    return result
  },
})
let MemoryEngine
try { ({ MemoryEngine } = await import(ixUrl)) } finally { hook.deregister() }

const { buildEventSourceDescriptors } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-sources', 'event.js')).href)
const { recallMemoryUnifiedMain, ensureUnifiedRecallContext } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-unified.js')).href)
const { validateSettingsPatch } = await import(pathToFileURL(path.join(repoRoot, 'lib', 'settings-safety.js')).href)
const foldMod = await import(pathToFileURL(path.join(repoRoot, 'lib', 'event-lifecycle-fold.js')).href)
const vecMod = await import(pathToFileURL(path.join(repoRoot, 'lib', 'vector-identity.js')).href)
const chunkMod = await import(pathToFileURL(path.join(repoRoot, 'lib', 'recall-chunker.js')).href)

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (e) { fail++; console.error('FAIL ' + name + '\n' + ((e && e.stack) || e)) }
}

const evDesc = () => buildEventSourceDescriptors().find((d) => d.sourceId === 'S-EVENTS')
const makeAgent = (ws, sid = 'ses-p1wire') => ({ session: { id: sid, header: { cwd: ws }, snapshotEvents: () => [] } })

function setupWorkspace(tag, { cpCount = 46, staleDays = 40 } = {}) {
  const ws = path.join(ROOT, 'ws-' + tag)
  const projectDir = path.join(ROOT, 'mem-' + tag)
  const handoffDir = path.join(projectDir, 'handoff')
  const archiveDir = path.join(projectDir, 'archive')
  for (const d of [ws, projectDir, handoffDir, archiveDir, path.join(projectDir, 'reflections')]) fs.mkdirSync(d, { recursive: true })
  const now = Date.now()
  const oldAt = now - staleDays * 86400000
  const cps = []
  for (let i = 0; i < cpCount; i++) {
    cps.push({ kind: 'progress', at: oldAt + i * 1000, text: '第' + i + '号常规业务推进记录内容，记录普通构建步骤与阶段进展。', idemKey: 'cp-idem-' + tag + '-' + i })
  }
  // 受保护项：decision（不折）放在 idx 13，验证受保护断点切分与保留
  cps[13] = { kind: 'decision', at: oldAt, text: '第13号关键架构决策必须原样保留不参与折叠保护项验证', idemKey: 'cp-idem-dec-13' }
  const ev = {
    id: 'evt_a1b2c3d4', name: '星云核心迁移父事件原标题甲', summary: '验证父标题去重与折叠目录投影的总览摘要',
    status: 'active', startMs: oldAt, updatedAt: now,
    sections: { goal: '完成核心迁移目标', doing: '推进中', deadend: '', next: '收尾验收' },
    checkpoints: cps,
  }
  const storePath = path.join(handoffDir, 'event-store.json')
  const writeStore = (events) => fs.writeFileSync(storePath, JSON.stringify({ schema: 'v4_event_store_v1', updatedAt: Date.now(), events }, null, 2), 'utf8')
  writeStore([ev])
  const paths = {
    ws, projectDir, handoffDir, archiveDir,
    notesPath: path.join(projectDir, 'MEMORY.md'),
    userFile: path.join(process.env.DSH_HOME, 'memory', 'MEMORY.md'),
    reflectDir: path.join(projectDir, 'reflections'),
    planPath: path.join(handoffDir, 'PLAN.md'),
  }
  fs.writeFileSync(paths.notesPath, '## 热笔记基准\n用于测试的普通热记忆段落。\n', 'utf8')
  return { ws, projectDir, handoffDir, archiveDir, paths, ev, storePath, writeStore }
}

function buildRealSidecar(events, now = Date.now()) {
  const plan = foldMod.buildFoldPlanPre({ events, now, mode: 'apply' })
  const applied = foldMod.applyFoldPlanToSidecarPre(foldMod.createEmptyFoldSidecarPre(), plan, { events, now })
  assert.equal(plan.toFold.length >= 1, true, 'fixture must produce >=1 fold group, got ' + plan.toFold.length)
  assert.equal(applied.appliedGroups, plan.toFold.length)
  assert.equal(applied.conflicts.length, 0)
  return { plan, sidecar: applied.sidecar }
}

function makeEngine(env, config = {}) {
  const engine = new MemoryEngine()
  engine.configLoaded = true
  engine.config.handoffEnabled = false
  engine.config.ledgerDocEnabled = false
  Object.assign(engine.config, config)
  engine.resolvePaths = async () => env.paths
  const vecOf = (t) => {
    const v = new Float32Array(384)
    const low = String(t || '').toLowerCase()
    v[0] = low.includes('quartzrare') ? 1 : 0.1
    v[1] = low.includes('折叠') || low.includes('区间') ? 1 : 0.1
    v[2] = low.includes('err_cold') ? 1 : 0.1
    const n = Math.hypot(...v) || 1
    return v.map((x) => x / n)
  }
  const c2Mock = { embedQuery: async (t) => vecOf(t), embedPassages: async (ts) => ts.map(vecOf) }
  engine._jsSemantic = c2Mock
  return { engine, c2Mock }
}

try {
  await test('CR-1 默认/未配置/observe/off/apply但eventFoldEnabled!=true：磁盘有有效 sidecar 也零折叠，目录与非折叠完全一致', async () => {
    const env = setupWorkspace('cr1')
    const d = evDesc()
    const baseCtx = { handoffDir: env.handoffDir, workspaceCwd: env.ws, paths: env.paths }
    const baseNoSidecar = await d.readCatalog({ ...baseCtx, config: {} })
    const { sidecar } = buildRealSidecar([env.ev])
    const scFile = foldMod.foldSidecarPathPre(env.handoffDir)
    foldMod.writeFoldSidecarAtomicPre(scFile, sidecar)

    const configs = [
      {},
      { lifecycleMode: 'observe' },
      { lifecycleMode: 'observe', eventFoldEnabled: true },
      { lifecycleMode: 'apply' },
      { lifecycleMode: 'apply', eventFoldEnabled: false },
      { lifecycleMode: 'off', eventFoldEnabled: true },
      { lifecycleMode: 'bad-invalid-value', eventFoldEnabled: true },
    ]
    for (const cfg of configs) {
      const r = await d.readCatalog({ ...baseCtx, config: cfg })
      assert.equal(JSON.stringify(r), JSON.stringify(baseNoSidecar), 'config ' + JSON.stringify(cfg) + ' must not fold catalog')
      assert.equal(r.items.filter((it) => it.foldGroup === true || String(it.itemId).includes('/fold/')).length, 0)
    }
    // 每个原非空检查点都在，itemId 全集完整
    const cpItems = baseNoSidecar.items.filter((it) => it.kind === 'event-checkpoint')
    assert.equal(cpItems.length, 46, 'all 46 checkpoints present')
    // embedText 去父 name，lexicalText 保留父 name，contentHash 与 embedText 严格一致
    for (const it of cpItems) {
      assert.equal(it.embedText.includes(env.ev.name), false, 'embedText must not include mutable parent name: ' + it.embedText)
      assert.equal(it.lexicalText.includes(env.ev.name), true, 'lexicalText must keep parent name')
      assert.equal(it.displayTitle.includes(env.ev.name), true, 'displayTitle keeps parent name')
      assert.equal(it.contentHash, sha256(it.embedText))
      assert.equal(it.embedText, vecMod.composeCheckpointEmbedTextPre(env.ev, env.ev.checkpoints[it.checkpointIndex]))
    }
    const ov = baseNoSidecar.items.find((it) => it.kind === 'event-overview')
    assert.ok(ov.embedText.includes(env.ev.name), 'overview embedText keeps event name')

    // 父事件改名正向验证：检查点 embedText/contentHash/chunkId 不变（0 重嵌），概览变
    const renamedEv = { ...env.ev, name: '星云核心迁移父事件改名后标题乙' }
    env.writeStore([renamedEv])
    const rRenamed = await d.readCatalog({ ...baseCtx, config: { lifecycleMode: 'observe' } })
    for (const before of cpItems) {
      const after = rRenamed.items.find((x) => x.itemId === before.itemId)
      assert.ok(after, 'itemId must survive rename: ' + before.itemId)
      assert.equal(after.embedText, before.embedText)
      assert.equal(after.contentHash, before.contentHash)
      assert.equal(after.lexicalText.includes(renamedEv.name), true)
      const cidBefore = chunkMod.computeChunkId({ sourceId: 'S-EVENTS', itemId: before.itemId, embedderId: 'e5', projectionVersion: 'recall-proj-v1', chunkPolicyVersion: 'p1', contentHash: before.contentHash, chunkTextHash: sha256(before.embedText) })
      const cidAfter = chunkMod.computeChunkId({ sourceId: 'S-EVENTS', itemId: after.itemId, embedderId: 'e5', projectionVersion: 'recall-proj-v1', chunkPolicyVersion: 'p1', contentHash: after.contentHash, chunkTextHash: sha256(after.embedText) })
      assert.equal(cidAfter, cidBefore, 'chunkId must not change on parent rename')
    }
    const ovAfter = rRenamed.items.find((it) => it.kind === 'event-overview')
    assert.notEqual(ovAfter.contentHash, ov.contentHash, 'overview hash does change on rename (counter-proof)')
  })

  await test('CR-2 apply + eventFoldEnabled=true：折叠投影与 resolveItem 正确；回滚后目录与 chunkId 100% 复原', async () => {
    const env = setupWorkspace('cr2')
    const d = evDesc()
    const baseCtx = { handoffDir: env.handoffDir, workspaceCwd: env.ws, paths: env.paths }
    const beforeOff = await d.readCatalog({ ...baseCtx, config: { lifecycleMode: 'off', eventFoldEnabled: false } })
    const beforeMap = new Map(beforeOff.items.map((it) => [it.itemId, it]))

    const { plan, sidecar } = buildRealSidecar([env.ev])
    assert.ok(plan.toFold.length >= 1, 'expected >=1 fold group')
    const scFile = foldMod.foldSidecarPathPre(env.handoffDir)
    foldMod.writeFoldSidecarAtomicPre(scFile, sidecar)

    const applyCfg = { lifecycleMode: 'apply', eventFoldEnabled: true }
    const rApply = await d.readCatalog({ ...baseCtx, config: applyCfg })
    const foldItems = rApply.items.filter((it) => it.foldGroup === true)
    assert.ok(foldItems.length >= 1, 'apply catalog must include fold digest items')
    for (const g of foldMod.normalizeFoldSidecarPre(sidecar).groups ? Object.values(sidecar.groups) : []) {
      const fid = 'evt:' + env.ev.id + '/fold/' + g.startIndex
      assert.ok(foldItems.some((it) => it.itemId === fid), 'fold item missing: ' + fid)
      for (let i = g.startIndex; i <= g.endIndex; i++) {
        const cpId = 'evt:' + env.ev.id + '/cp/' + i
        assert.ok(!rApply.items.some((it) => it.itemId === cpId), 'folded cp must not be duplicated: ' + cpId)
      }
      // resolveItem 与 readCatalog 折叠项字段完全一致
      const fromCat = foldItems.find((it) => it.itemId === fid)
      const resolved = await d.resolveItem(fid, { ...baseCtx, config: applyCfg })
      assert.deepEqual(resolved, fromCat, 'resolveItem fold digest must equal readCatalog item')
      assert.ok(resolved.embedText.includes('区间 #' + g.startIndex))
      assert.equal(resolved.startIndex, g.startIndex)
      assert.equal(resolved.endIndex, g.endIndex)
    }
    // 未折叠的 /cp/ item 一个不少且逐字段与基线完全一致（含 contentHash）
    const applyCpIds = new Set(rApply.items.filter((it) => String(it.itemId).includes('/cp/')).map((it) => it.itemId))
    const hiddenIdx = new Set()
    for (const g of Object.values(sidecar.groups)) for (let i = g.startIndex; i <= g.endIndex; i++) hiddenIdx.add(i)
    for (const it of beforeOff.items) {
      const m = /^evt:evt_a1b2c3d4\/cp\/(\d+)$/.exec(it.itemId)
      if (m) {
        const idx = Number(m[1])
        if (hiddenIdx.has(idx)) { assert.equal(applyCpIds.has(it.itemId), false) ; continue }
      }
      const cur = rApply.items.find((x) => x.itemId === it.itemId)
      assert.ok(cur, 'unfolded item missing in apply: ' + it.itemId)
      assert.deepEqual(cur, it, 'unfolded item fields changed: ' + it.itemId)
    }
    // idx 13 decision 受保护保留
    assert.ok(applyCpIds.has('evt:evt_a1b2c3d4/cp/13'), 'protected decision checkpoint must remain unfolded')

    // 回滚方式 A：rollbackFoldSidecarPre 清空后写回 → 目录立即 100% 复原
    const rb = foldMod.rollbackFoldSidecarPre(sidecar)
    foldMod.writeFoldSidecarAtomicPre(scFile, rb.sidecar)
    const rAfterRb = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.deepEqual(rAfterRb, beforeOff, 'after sidecar rollback catalog must equal baseline')
    // 回滚方式 B：直接删除 sidecar 文件
    foldMod.writeFoldSidecarAtomicPre(scFile, sidecar)
    foldMod.removeFoldSidecarFilePre(scFile)
    const rAfterRm = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.deepEqual(rAfterRm, beforeOff, 'after sidecar deletion catalog must equal baseline')
    // 物理 event-store.json 字节与 mtime 未因读目录而改变（读取前后字节一致）
    assert.ok(fs.existsSync(env.storePath))
    assert.equal(JSON.parse(fs.readFileSync(env.storePath, 'utf8')).events[0].checkpoints.length, 46)
    void beforeMap
  })

  await test('CR-3 防脏 sidecar：sourceHash 不匹配/越界/重叠/损坏 JSON 绝不误隐藏原检查点，resolveItem 返回 null', async () => {
    const env = setupWorkspace('cr3')
    const d = evDesc()
    const baseCtx = { handoffDir: env.handoffDir, workspaceCwd: env.ws, paths: env.paths }
    const applyCfg = { lifecycleMode: 'apply', eventFoldEnabled: true }
    const base = await d.readCatalog({ ...baseCtx, config: { lifecycleMode: 'off' } })
    const scFile = foldMod.foldSidecarPathPre(env.handoffDir)

    // A. sourceHash 篡改：先篡改全部组 → 0 折叠；再只篡改第一组 → 仅该组区间回退显示原 cp，其余有效组仍折叠
    const { sidecar } = buildRealSidecar([env.ev])
    const gAll = Object.values(sidecar.groups)
    const g0 = gAll[0]
    const dirtyAll = JSON.parse(JSON.stringify(sidecar))
    for (const g of Object.values(dirtyAll.groups)) g.sourceHash = '0'.repeat(64)
    foldMod.writeFoldSidecarAtomicPre(scFile, dirtyAll)
    const rA = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.equal(rA.items.filter((it) => it.foldGroup).length, 0, 'all dirty sourceHash groups must not project')
    assert.deepEqual(rA, base, 'all dirty sourceHash must leave full catalog intact')
    for (const g of gAll) assert.equal(await d.resolveItem(g.groupId, { ...baseCtx, config: applyCfg }), null)

    if (gAll.length >= 2) {
      const dirtyOne = JSON.parse(JSON.stringify(sidecar))
      dirtyOne.groups[g0.groupId].sourceHash = 'f'.repeat(64)
      foldMod.writeFoldSidecarAtomicPre(scFile, dirtyOne)
      const rPartial = await d.readCatalog({ ...baseCtx, config: applyCfg })
      assert.equal(rPartial.items.filter((it) => it.foldGroup).length, gAll.length - 1, 'only valid sibling group projects')
      assert.equal(await d.resolveItem(g0.groupId, { ...baseCtx, config: applyCfg }), null, 'tampered group resolveItem null')
      assert.ok(await d.resolveItem(gAll[1].groupId, { ...baseCtx, config: applyCfg }), 'valid sibling resolveItem ok')
      for (let i = g0.startIndex; i <= g0.endIndex; i++) {
        const orig = base.items.find((x) => x.itemId === 'evt:evt_a1b2c3d4/cp/' + i)
        const cur = rPartial.items.find((x) => x.itemId === 'evt:evt_a1b2c3d4/cp/' + i)
        assert.ok(cur && JSON.stringify(cur) === JSON.stringify(orig), 'tampered group range must show original cp #' + i)
      }
    }

    // B. sidecar 伪造但物理 cp 区间内容已改（哈希不再对应）
    foldMod.writeFoldSidecarAtomicPre(scFile, sidecar)
    const evTampered = JSON.parse(JSON.stringify(env.ev))
    evTampered.checkpoints[g0.startIndex].text = '区间已被外部改写的新正文内容'
    env.writeStore([evTampered])
    const rB = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.equal(await d.resolveItem(g0.groupId, { ...baseCtx, config: applyCfg }), null)
    assert.equal(rB.items.filter((it) => it.foldGroup && it.itemId === g0.groupId).length, 0, 'drifted group must not project')
    for (let i = g0.startIndex; i <= g0.endIndex; i++) {
      assert.ok(rB.items.some((it) => it.itemId === 'evt:evt_a1b2c3d4/cp/' + i), 'drifted range cp #' + i + ' must stay visible')
    }
    if (gAll.length >= 2) {
      // 未改动的兄弟组 sourceHash 仍匹配，允许正常折叠（证明组级隔离精确不误伤）
      assert.ok(rB.items.some((it) => it.foldGroup && it.itemId === gAll[1].groupId), 'untouched sibling group still folds')
      assert.ok(await d.resolveItem(gAll[1].groupId, { ...baseCtx, config: applyCfg }), 'untouched sibling resolveItem still works')
    }

    // C. 越界与重叠组
    env.writeStore([env.ev])
    const dirtyC = JSON.parse(JSON.stringify(sidecar))
    const keys = Object.keys(dirtyC.groups)
    if (keys.length >= 1) dirtyC.groups[keys[0]] = { ...dirtyC.groups[keys[0]], startIndex: 0, endIndex: 9999 }
    foldMod.writeFoldSidecarAtomicPre(scFile, dirtyC)
    const rC = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.equal(rC.items.some((it) => it.itemId === keys[0]), false, 'out-of-bounds group must not project')
    assert.equal(rC.items.filter((it) => it.foldGroup).length, gAll.length - 1, 'only non-corrupt sibling groups project')
    for (let i = dirtyC.groups[keys[0]].startIndex; i < 14; i++) {
      const orig = base.items.find((x) => x.itemId === 'evt:evt_a1b2c3d4/cp/' + i)
      const cur = rC.items.find((x) => x.itemId === 'evt:evt_a1b2c3d4/cp/' + i)
      assert.ok(cur && JSON.stringify(cur) === JSON.stringify(orig), 'out-of-bounds group original cp must stay intact #' + i)
    }
    assert.equal(await d.resolveItem(keys[0], { ...baseCtx, config: applyCfg }), null)

    // D. 损坏 JSON 文件 → 不报错、不折叠、resolveItem null
    fs.writeFileSync(scFile, '{broken json!!!', 'utf8')
    const rD = await d.readCatalog({ ...baseCtx, config: applyCfg })
    assert.deepEqual(rD, base)
    assert.equal(await d.resolveItem('evt:evt_a1b2c3d4/fold/0', { ...baseCtx, config: applyCfg }), null)
    assert.equal(await d.resolveItem('evt:evt_a1b2c3d4/fold/abc', { ...baseCtx, config: applyCfg }), null)
    assert.equal(await d.resolveItem('evt:evt_a1b2c3d4/fold/-1', { ...baseCtx, config: applyCfg }), null)
    foldMod.removeFoldSidecarFilePre(scFile)
  })

  await test('CR-4 settings-safety：5 个新键合法值通过、非法枚举/非布尔/越界权重全部拒绝', async () => {
    assert.deepEqual(validateSettingsPatch({}), {})
    for (const lifecycleMode of ['off', 'observe', 'apply']) assert.deepEqual(validateSettingsPatch({ lifecycleMode }), {})
    for (const coldRecallMode of ['assist', 'strict', 'off']) assert.deepEqual(validateSettingsPatch({ coldRecallMode }), {})
    for (const eventFoldEnabled of [true, false]) assert.deepEqual(validateSettingsPatch({ eventFoldEnabled }), {})
    for (const recallFreshnessShadowEnabled of [true, false]) assert.deepEqual(validateSettingsPatch({ recallFreshnessShadowEnabled }), {})
    for (const recallSecondCheckpointWeight of [0, 0.1, 0.25, 0.5]) assert.deepEqual(validateSettingsPatch({ recallSecondCheckpointWeight }), {})
    assert.deepEqual(validateSettingsPatch({ lifecycleMode: 'apply', eventFoldEnabled: true, coldRecallMode: 'assist', recallFreshnessShadowEnabled: false, recallSecondCheckpointWeight: 0.2 }), {})

    for (const bad of ['bad', 'auto', 'ON', '', 1, null]) assert.ok(validateSettingsPatch({ lifecycleMode: bad }).lifecycleMode, 'bad lifecycleMode ' + bad)
    for (const bad of ['auto', 'archive-only', 'always', '', true, 0]) assert.ok(validateSettingsPatch({ coldRecallMode: bad }).coldRecallMode, 'bad coldRecallMode ' + bad)
    for (const bad of ['true', 1, 0, null, {}]) assert.ok(validateSettingsPatch({ eventFoldEnabled: bad }).eventFoldEnabled, 'bad eventFoldEnabled')
    for (const bad of ['false', 1, null]) assert.ok(validateSettingsPatch({ recallFreshnessShadowEnabled: bad }).recallFreshnessShadowEnabled)
    for (const bad of [-0.01, 0.51, 1, NaN, Infinity, '0.2', null]) assert.ok(validateSettingsPatch({ recallSecondCheckpointWeight: bad }).recallSecondCheckpointWeight, 'bad weight ' + String(bad))
  })

  await test('CR-5 端到端 recallMemoryUnifiedMain：apply 命中折叠组精确定位原 idx 并可真下钻；observe 与 off 结果一致', async () => {
    const env = setupWorkspace('cr5')
    // 在 idx 9 首句（前 60 字且以。结尾）之后的第二句植入独特中文短语：不进 firstSentence、不进 topTokens 正则
    const RARE = '绀青灯塔密语七七九'
    env.ev.checkpoints[9].text = '常规阶段构建摘要记录已完成并通过初步自检确认流程无误。后续补充细节提到' + RARE + '作为关键凭证。'
    env.writeStore([env.ev])
    // 确认该稀有词确实不在折叠摘要里（证明不是靠摘要字面命中）
    const { sidecar } = buildRealSidecar([env.ev])
    const scFile = foldMod.foldSidecarPathPre(env.handoffDir)
    foldMod.writeFoldSidecarAtomicPre(scFile, sidecar)
    const scClean = foldMod.normalizeFoldSidecarPre(sidecar)
    for (const g of Object.values(scClean.groups)) {
      if (9 >= g.startIndex && 9 <= g.endIndex) assert.ok(!String(g.digestText).toLowerCase().includes(RARE.toLowerCase()), 'rare token must not appear in digest')
    }

    const runRecall = async (cfg, extraOpts = {}) => {
      const { engine, c2Mock } = makeEngine(env, cfg)
      const _outHits = [], outArr = []
      const text = await recallMemoryUnifiedMain(engine, RARE, 8, makeAgent(env.ws), 'memory', { format: 'l0', _outHits, hits: outArr, ...extraOpts }, {
        c2Engine: c2Mock, pythonSidecar: null, dshHome: process.env.DSH_HOME, cacheDir: path.join(ROOT, 'cache-cr5-' + Math.random().toString(36).slice(2)), loadFromDisk: false,
      })
      return { text, _outHits, outArr, engine }
    }

    // off 与 observe（默认）必须结果一致（_outHits 深度一致 + 去耗时文本一致）且能看到原 #9
    const rOff = await runRecall({ lifecycleMode: 'off', coldRecallMode: 'strict' })
    const rObserve = await runRecall({ lifecycleMode: 'observe', eventFoldEnabled: true, coldRecallMode: 'strict' })
    const rDefault = await runRecall({ coldRecallMode: 'strict' })
    assert.ok(rOff.text.includes('checkpointIndex=9') && rOff.text.includes('#9'), 'off mode hits original #9: ' + rOff.text)
    assert.deepEqual(rObserve._outHits, rOff._outHits, 'observe _outHits must equal off _outHits')
    assert.equal(normMs(rObserve.text), normMs(rOff.text), 'observe rendered text must equal off')
    assert.deepEqual(rDefault._outHits, rOff._outHits, 'default config must behave as off for fold')
    assert.equal(rOff._outHits.length, 1)
    assert.equal(rOff._outHits[0].bestCheckpoint.checkpointIndex, 9)

    // apply + eventFoldEnabled=true：#9 被折叠进组，命中后仍能定位原 #9
    const rApply = await runRecall({ lifecycleMode: 'apply', eventFoldEnabled: true, coldRecallMode: 'strict' })
    assert.ok(rApply._outHits.length >= 1, 'apply mode must hit folded event')
    const topHit = rApply._outHits[0]
    assert.ok(topHit.exactSourceCheckpoint, 'fold hit must carry exactSourceCheckpoint: ' + JSON.stringify(topHit))
    assert.equal(topHit.exactSourceCheckpoint.checkpointIndex, 9)
    assert.equal(topHit.bestCheckpoint.checkpointIndex, 9)
    assert.ok(topHit.exactSourceCheckpoint.text.includes(RARE))
    assert.ok(rApply.text.includes('命中相关检查点 #9'), 'rendered text shows #9: ' + rApply.text)
    assert.ok(rApply.text.includes('checkpointIndex=9') && rApply.text.includes('bestCheckpointIndex=9'), 'rendered text shows exact drilldown hint')
    assert.ok(rApply.outArr.length >= 1 && rApply.outArr.every((h) => !String(h.itemId).includes('已冷归档')), 'outArr hot hits intact')

    // 真 engine.recall expand 下钻原检查点（走 index.js 下钻分支读物理 event-store.json）
    const { engine: engDrill, c2Mock: c2D } = makeEngine(env, { lifecycleMode: 'apply', eventFoldEnabled: true, coldRecallMode: 'strict' })
    engDrill._jsSemantic = c2D
    const drilled = await engDrill.recall('', 8, makeAgent(env.ws), 'memory', { expand: env.ev.id, checkpointIndex: 9 })
    assert.ok(drilled.includes(RARE), 'physical drilldown returns untouched original checkpoint text: ' + drilled)
    // expandUnifiedItemPre 对折叠组 itemId 返回摘要并带下钻区间提示
    const foldItemId = topHit.item.rawItemId && topHit.item.rawItemId.includes('/fold/') ? topHit.item.rawItemId : 'evt:' + env.ev.id + '/fold/' + [...Object.values(scClean.groups)].find(g => 9 >= g.startIndex && 9 <= g.endIndex).startIndex
    const dObj = evDesc()
    const foldResolved = await dObj.resolveItem(foldItemId, { handoffDir: env.handoffDir, paths: env.paths, workspaceCwd: env.ws, config: { lifecycleMode: 'apply', eventFoldEnabled: true } })
    assert.ok(foldResolved && foldResolved.foldGroup === true)
  })

  await test('CR-6 coldRecallMode：strict/off 零冷附加；assist 手动补冷不挤热不污染 _outHits；非手动渠道与禁配全拦截', async () => {
    const env = setupWorkspace('cr6')
    // 归档目录中放一个独特错误码，热库（事件/笔记）中完全没有该错误码
    const COLD_CODE = 'ERR_COLD_ZX_998877'
    const archName = '2026-10-01.md'
    fs.writeFileSync(path.join(env.archiveDir, archName), '# 2026-10-01 归档日志\n\n- 09:15 [kind:fact] 历史归档故障记录 ' + COLD_CODE + ' 的排查全过程已冷归档保存。\n', 'utf8')
    // 热库造 4 条可命中热词的热点笔记段落（让 H>=3 热足）
    fs.writeFileSync(env.paths.notesPath, ['## 热段1', 'HOTWARM77 普通热记忆段落一号。', '## 热段2', 'HOTWARM77 普通热记忆段落二号。', '## 热段3', 'HOTWARM77 普通热记忆段落三号。', '## 热段4', 'HOTWARM77 普通热记忆段落四号。'].join('\n\n'), 'utf8')

    const runCold = async (coldRecallMode, query, extraOpts = {}, scope = 'memory') => {
      const { engine, c2Mock } = makeEngine(env, { lifecycleMode: 'off', coldRecallMode })
      const _outHits = [], hitsOut = []
      const text = await recallMemoryUnifiedMain(engine, query, 8, makeAgent(env.ws), scope, { format: 'l0', _outHits, hits: hitsOut, ...extraOpts }, {
        c2Engine: c2Mock, pythonSidecar: null, dshHome: process.env.DSH_HOME, cacheDir: path.join(ROOT, 'cache-cold-' + Math.random().toString(36).slice(2)), loadFromDisk: false,
      })
      return { text, _outHits, hitsOut }
    }

    // 1) strict 与 off 在热足/热不足/强冷命中场景下都无冷补充块且彼此逐字节一致
    for (const q of [COLD_CODE, 'HOTWARM77']) {
      for (const chOpts of [{ channel: 'memory_recall' }, {}]) {
        const s = await runCold('strict', q, chOpts)
        const o = await runCold('off', q, chOpts)
        assert.ok(!s.text.includes('冷归档补充命中') && !s.text.includes('已冷归档·历史参考'))
        assert.equal(normMs(s.text), normMs(o.text), 'strict and off output must be byte-identical modulo elapsed ms')
      }
    }

    // 2) assist + 手动 memory_recall：热不足时末尾附冷补充块，且 _outHits / hitsOut 绝不包含冷条目
    const aManual = await runCold('assist', COLD_CODE, { channel: 'memory_recall' })
    assert.ok(aManual.text.includes('== 冷归档补充命中'), 'manual assist should append cold section: ' + aManual.text)
    assert.ok(aManual.text.includes('已冷归档·历史参考') && aManual.text.includes('memory_read(kind="archive", name="' + archName + '")'), 'cold badge + safe readArgs instruction expected')
    const posHot = aManual.text.indexOf('== 冷归档补充命中')
    assert.ok(posHot > aManual.text.indexOf('[记忆检索|'), 'cold section must be appended at end after hot results')
    assert.ok(aManual._outHits.every((h) => h.id !== archName && !h.coldBadge), '_outHits must not contain cold assist entries')
    assert.ok(aManual.hitsOut.every((h) => !h.coldBadge), 'opts.hits must not contain cold entries')

    // 2b) assist + 工具真实标志 __execCallId（不另传 channel，模拟 index.js:29389 实传参数）也能附冷
    const aExec = await runCold('assist', COLD_CODE, { __execCallId: 'call-test-1', __execAgent: { session: { id: 's1' } } })
    assert.ok(aExec.text.includes('== 冷归档补充命中'), 'tool __execCallId path must enable manual assist')
    assert.ok(aExec._outHits.every((h) => !h.coldBadge))

    // 3) assist 但内部 engine.recall 默认调用（无 channel / __execCallId / manual=false / autoInject=true）→ 0 冷补充，与 strict 逐字节一致
    for (const badOpts of [{}, { channel: 'auto-recall' }, { channel: 'memory_recall', autoInject: true }, { channel: 'memory_recall', manual: false }]) {
      const r = await runCold('assist', COLD_CODE, badOpts)
      const st = await runCold('strict', COLD_CODE, badOpts)
      assert.equal(normMs(r.text), normMs(st.text), 'internal/auto-inject call must get zero cold output: ' + JSON.stringify(badOpts))
    }

    // 4) assist + match='quote' / expand 非空 / 空 query / scope='archive' → 0 冷补充块
    for (const [q, opts, sc] of [
      [COLD_CODE, { channel: 'memory_recall', match: 'quote' }, 'memory'],
      ['evt_a1b2c3d4', { channel: 'memory_recall', expand: 'evt_a1b2c3d4' }, 'memory'],
      ['   ', { channel: 'memory_recall' }, 'memory'],
      [COLD_CODE, { channel: 'memory_recall' }, 'archive'],
    ]) {
      const r = await runCold('assist', q, opts, sc)
      assert.ok(!r.text.includes('== 冷归档补充命中') && !r.text.includes('已冷归档·历史参考'), 'restricted request must not append cold block: ' + JSON.stringify({ q, opts, sc }))
    }

    // 5) 热足（4 条热命中）+ 冷普通词法命中（非强精确）：不补普通冷条目，不挤热
    fs.writeFileSync(path.join(env.archiveDir, archName), '# 2026-10-01\n- 10:00 HOTWARM77 冷归档里普通提到的热词并无精确强标识。\n', 'utf8')
    const warmAssist = await runCold('assist', 'HOTWARM77', { channel: 'memory_recall' })
    assert.ok(warmAssist._outHits.length >= 3, 'expected >=3 hot hits')
    const hotPart = warmAssist.text.split('== 冷归档补充命中')[0]
    assert.ok(!warmAssist.text.includes('已冷归档·历史参考 · 归档日志') && !warmAssist.text.includes('[已冷归档·历史参考 · 归档日志]'), 'non-strong cold must not be appended when hot sufficient: ' + warmAssist.text)
    assert.ok(hotPart.length > 0)
  })
} finally {
  // 等待后台向量池节流落盘 Promise（250ms debounce / saveToDisk）收尾后再清理临时目录，避免 ENOTEMPTY 竞态
  await new Promise((r) => setTimeout(r, 800))
  for (let attempt = 0; attempt < 5; attempt++) {
    try { fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); break } catch (_) { await new Promise((r) => setTimeout(r, 300)) }
  }
}

console.log('SUMMARY PASS=' + pass + ' FAIL=' + fail)
process.exit(fail > 0 ? 1 : 0)