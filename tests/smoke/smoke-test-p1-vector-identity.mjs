#!/usr/bin/env node
/**
 * smoke-test-p1-vector-identity.mjs —— CR-10：P1 向量稳定身份、去标题嵌入文本、embeddedTextHash 与回收守卫验收
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  composeCheckpointEmbedTextPre,
  resolveCheckpointStableKeyPre,
  computeEmbeddedTextHashPre,
  verifyEmbeddedTextHashPre,
  isVectorChunkFreshForTextPre,
  shouldPruneVectorChunkPre,
  explainPruneVectorChunkPre,
  selectPrunableVectorChunksPre,
  computeEffectiveCoveragePre,
} from '../../lib/vector-identity.js'
import { chunkForC2, computeChunkId } from '../../lib/recall-chunker.js'
import {
  createEmptyFoldSidecarPre,
  applyFoldPlanToSidecarPre,
  buildFoldPlanPre,
  foldedCheckpointKeysPre,
} from '../../lib/event-lifecycle-fold.js'

const WORK_TMP = 'D:/mv2-research-output/tmp/p1m-work'
process.env.TEMP = WORK_TMP
process.env.TMP = WORK_TMP
process.env.TMPDIR = WORK_TMP
process.env.DSH_HOME = path.join(WORK_TMP, 'dsh-home-vector-test')
fs.mkdirSync(WORK_TMP, { recursive: true })

let pass = 0, fail = 0
const ok = (cond, msg, detail) => {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg + (detail !== undefined ? ' :: ' + String(detail).slice(0, 240) : '')) }
}

const DAY = 86400000
const NOW = 1800000000000

try {
  // 1. composeCheckpointEmbedTextPre 去父标题验证
  const evA = { id: 'evt_aaaaaaaa', name: '旧标题 AlphaTitle', summary: '旧摘要 AlphaSummary', sections: { doing: '父四段 doing' }, checkpoints: [] }
  const cp1 = { kind: 'progress', text: '完成检查点向量身份改造并跑通验证', goal: '检查点自己的目标', state: '检查点自己的现状', next: '检查点自己的下一步' }
  const t1 = composeCheckpointEmbedTextPre(evA, cp1)
  const evRenamed = { ...evA, name: '全新标题 CompletelyDifferentName', summary: '全新父摘要 ChangedSummary' }
  const t2 = composeCheckpointEmbedTextPre(evRenamed, cp1)
  ok(t1.length > 0 && t1 === t2, '父事件改名/改 summary 后 composeCheckpointEmbedTextPre 逐字节不变')
  ok(!t1.includes('AlphaTitle') && !t1.includes('旧标题') && !t1.includes('父四段'), '检查点嵌入文本不包含父事件 name 或父事件 sections')
  ok(t1.includes('progress') && t1.includes('检查点自己的目标') && t1.includes('检查点自己的现状') && t1.includes('完成检查点向量身份改造'), '检查点嵌入文本保留自身 kind、四段与正文')
  ok(composeCheckpointEmbedTextPre(evA, null) === '' && composeCheckpointEmbedTextPre(evA, {}) === '' && composeCheckpointEmbedTextPre(null, {}) === '', '空检查点/null 负路径返回空串')
  ok(composeCheckpointEmbedTextPre(evA, { text: '含 HTML 注释 <!-- secret --> 正文' }).includes('<!--') === false, 'HTML 注释被清洗不进嵌入文本')

  // 2. 真实 chunkForC2 + computeChunkId 验证父标题改名 0 重嵌（对照旧拼父标题写法）
  const buildChunkIds = (embedText) => {
    const res = chunkForC2(embedText)
    const contentHash = computeEmbeddedTextHashPre(embedText)
    return res.chunks.map((ct) => computeChunkId({ sourceId: 'S-EVENTS', itemId: 'ws1\u0000S-EVENTS\u0000evt:evt_aaaaaaaa/cp/0', embedderId: 'e5-small', projectionVersion: 'p1', chunkPolicyVersion: res.chunkPolicyVersion, contentHash, chunkTextHash: crypto.createHash('sha256').update(ct).digest('hex') }))
  }
  ok(JSON.stringify(buildChunkIds(t1)) === JSON.stringify(buildChunkIds(t2)), '真实 chunkForC2 + computeChunkId：父事件改名后 chunkId 100% 不变（0 重嵌）')
  const oldStyle1 = buildChunkIds('[事件] ' + evA.name + ' ' + t1).join(',')
  const oldStyle2 = buildChunkIds('[事件] ' + evRenamed.name + ' ' + t2).join(',')
  ok(oldStyle1 !== oldStyle2, '正向反证：若拼接父标题，改名确实会导致全部 chunkId 改变（证明本模块修复有效）')

  // 3. resolveCheckpointStableKeyPre 优先级与歧义降级
  const evU = { id: 'evt_u0000001', checkpoints: [ { id: 'a', uid: 'uid-001', idemKey: 'same-key' }, { id: 'b', checkpointId: 'ckpt-002', idemKey: 'same-key' }, { id: 'c', idemKey: 'unique-key' }, { id: 'd', idemKey: '' } ] }
  const s0 = resolveCheckpointStableKeyPre(evU, evU.checkpoints[0], 0)
  const s1 = resolveCheckpointStableKeyPre(evU, evU.checkpoints[1], 1)
  const s2 = resolveCheckpointStableKeyPre(evU, evU.checkpoints[2], 2)
  const s3 = resolveCheckpointStableKeyPre(evU, evU.checkpoints[3], 3)
  ok(s0.identityKind === 'uid' && s0.key.includes('uid-001'), '优先持久 checkpointId/uid（identityKind=uid）', s0.key)
  ok(s1.identityKind === 'uid' && s1.key.includes('ckpt-002'), 'checkpointId 优先于重复 idemKey', s1.key)
  ok(s2.identityKind === 'idemKey' && s2.idemKey === 'unique-key', '事件内唯一非空 idemKey 用作 identityKind=idemKey')
  ok(s0.identityKind === 'uid' && resolveCheckpointStableKeyPre({ id: 'evt_u0000001', checkpoints: [{ idemKey: 'dup' }, { idemKey: 'dup' }] }, { idemKey: 'dup' }, 0).identityKind === 'index', '重复 idemKey 有歧义立即降级为 index，绝不误用歧义 idemKey')
  ok(s3.identityKind === 'index' && s3.checkpointIndex === 3 && s3.selector.checkpointIndex === 3, '空 idemKey 降级为 index 并保留原 checkpointIndex')
  const sReordered = resolveCheckpointStableKeyPre({ id: 'evt_u0000001', checkpoints: [evU.checkpoints[2], evU.checkpoints[1]] }, evU.checkpoints[2], 0)
  ok(sReordered.key === s2.key, 'identityKind=idemKey 的稳定键在数组内位置变化后仍保持不变')

  // 4. embeddedTextHash SHA-256 校验与失配退词法/补嵌标记
  const h1 = computeEmbeddedTextHashPre('hello world')
  ok(h1.length === 64 && /^[0-9a-f]{64}$/.test(h1), 'computeEmbeddedTextHashPre 返回 64 位小写 hex SHA-256')
  const vOk = verifyEmbeddedTextHashPre({ embeddedTextHash: h1 }, 'hello world')
  const vOkPrefix = verifyEmbeddedTextHashPre({ contentHash: 'sha256:' + h1 }, 'hello world')
  const vBad = verifyEmbeddedTextHashPre({ embeddedTextHash: h1 }, 'hello world CHANGED')
  ok(vOk.ok && vOkPrefix.ok && vOk.code === 'ok', 'verifyEmbeddedTextHashPre 支持纯 hex 与 sha256: 前缀匹配')
  ok(!vBad.ok && vBad.fallbackToLexical === true && vBad.needReembed === true && vBad.code === 'embedded-text-hash-mismatch', 'embeddedTextHash 失配时返回退词法与补嵌标志')
  const freshOld = isVectorChunkFreshForTextPre({ embeddedTextHash: h1, modelId: 'm1' }, 'hello world', { modelId: 'm2' })
  ok(!freshOld.fresh && freshOld.reason === 'model-changed', '模型更换时即使文本相同也判向量不新鲜')

  // 5. shouldPruneVectorChunkPre 守卫矩阵
  const metaBase = { chunkId: 'c1', itemId: 'ws1\u0000S-EVENTS\u0000evt:evt_11112222/cp/5', rawItemId: 'evt:evt_11112222/cp/5', scopeRef: 'ws1', missingSince: NOW - 31 * DAY }
  const ctxBase = { scopeRef: 'ws1', complete: true, now: NOW, graceDays: 30, foldedKeys: new Set() }
  ok(shouldPruneVectorChunkPre(metaBase, ctxBase) === true, '正例：complete=true、scopeRef 匹配、超 30 天宽限、非折叠隐藏、非跨区 → 允许回收')
  ok(shouldPruneVectorChunkPre(metaBase, { ...ctxBase, complete: false }) === false, '负路径：complete=false（部分扫描/64MiB截断）绝不回收')
  ok(shouldPruneVectorChunkPre({ ...metaBase, scopeRef: 'ws2' }, ctxBase) === false, '负路径：meta.scopeRef 与目标分区不符绝不跨区回收')
  ok(shouldPruneVectorChunkPre({ ...metaBase, itemId: 'ws2\u0000S-EVENTS\u0000evt:evt_11112222/cp/5' }, ctxBase) === false, '负路径：itemId 内嵌分区前缀与 scopeRef 不符拒绝回收')
  ok(shouldPruneVectorChunkPre({ ...metaBase, crossWorkspace: true }, ctxBase) === false, '负路径：跨工作区块绝不回收')
  ok(shouldPruneVectorChunkPre(metaBase, { ...ctxBase, scopeRef: null }) === false ? false : shouldPruneVectorChunkPre(metaBase, { ...ctxBase }), '自洽：ctx 未给 scopeRef 时按显式 ctx 规则判定')
  ok(explainPruneVectorChunkPre({ ...metaBase, scopeRef: '' }, ctxBase).prune === false, '负路径：ctx 要求 scopeRef 但 meta.scopeRef 显式为空串时拒绝回收（fail-closed，不借 itemId 前缀兜底）')
  const legacyNoScope = { ...metaBase }; delete legacyNoScope.scopeRef
  ok(explainPruneVectorChunkPre(legacyNoScope, ctxBase).prune === true, '存量老向量行未写 scopeRef 字段(===undefined)时可从 workspace-qualified itemId 前缀正确解析分区')
  ok(shouldPruneVectorChunkPre({ ...metaBase, missingSince: NOW - 10 * DAY }, ctxBase) === false, '负路径：未超 30 天宽限期不回收')
  ok(shouldPruneVectorChunkPre({ ...metaBase, missingSince: undefined, updatedAt: NOW - 999 * DAY }, ctxBase) === false, '负路径：缺 missingSince 起点时间戳时绝不拿 updatedAt 猜着删')
  ok(shouldPruneVectorChunkPre(metaBase, { ...ctxBase, now: undefined }) === false, '负路径：缺有效 now 时不执行回收')

  // 6. 与真实折叠 sidecar 联动的 foldedKeys 保护（在 D 盘临时文件落盘再读回）
  const tmpDir = fs.mkdtempSync(path.join(WORK_TMP, 'vec-fold-'))
  const evFold = { id: 'evt_33334444', status: 'active', updatedAt: NOW, checkpoints: Array.from({ length: 60 }, (_, i) => ({ kind: 'progress', text: '旧业务记录 #' + i, at: NOW - (40 + i) * DAY, idemKey: 'fk-' + i })) }
  const plan = buildFoldPlanPre({ events: [evFold], now: NOW, minFoldableCpsPerEvent: 10 })
  const applied = applyFoldPlanToSidecarPre(createEmptyFoldSidecarPre(), plan, { now: NOW })
  const tmpFile = path.join(tmpDir, 'event-compactions.json')
  fs.writeFileSync(tmpFile, JSON.stringify(applied.sidecar, null, 2), 'utf8')
  const reloaded = JSON.parse(fs.readFileSync(tmpFile, 'utf8'))
  const foldedKeys = foldedCheckpointKeysPre(reloaded)
  ok(foldedKeys.size > 0 && Object.keys(applied.sidecar.entries).length === plan.stats.foldableCheckpointCount, '从 D 盘 sidecar 文件重读并提取 foldedKeys 非空')
  let anyFoldedPruned = false
  for (const entry of Object.values(reloaded.entries)) {
    const candidates = [
      { itemId: entry.eventId + '/cp/' + entry.checkpointIndex, scopeRef: 'ws1', missingSince: NOW - 500 * DAY },
      { itemId: 'ws1\u0000S-EVENTS\u0000evt:' + entry.eventId + '/cp/' + entry.checkpointIndex, scopeRef: 'ws1', missingSince: NOW - 500 * DAY },
      { key: (entry.eventId + ':' + entry.checkpointIndex), scopeRef: 'ws1', missingSince: NOW - 500 * DAY },
    ]
    for (const m of candidates) if (shouldPruneVectorChunkPre(m, { ...ctxBase, foldedKeys })) anyFoldedPruned = true
  }
  ok(!anyFoldedPruned, '所有折叠隐藏检查点的向量在超 500 天宽限下依然 0 回收（关折叠 0 重嵌保证）')
  // 对照：非折叠隐藏的旧残留向量在同样条件下可以回收，证明守卫不是「全都不删」
  const nonFoldedStale = { itemId: 'ws1\u0000S-EVENTS\u0000evt:evt_99990000/cp/0', scopeRef: 'ws1', missingSince: NOW - 500 * DAY }
  ok(shouldPruneVectorChunkPre(nonFoldedStale, { ...ctxBase, foldedKeys }) === true, '对照：非折叠隐藏、确已消失超宽限的同区残留向量允许回收（证明守卫双向有效）')
  const anyEntry = Object.values(reloaded.entries)[0]
  const foldedChunkCandidate = { itemId: 'ws1\u0000S-EVENTS\u0000evt:' + anyEntry.eventId + '/cp/' + anyEntry.checkpointIndex, scopeRef: 'ws1', missingSince: NOW - 500 * DAY, chunkId: 'foldHiddenMustKeep' }
  const nonFoldedCandidate = { ...nonFoldedStale, chunkId: 'pruneMe' }
  const batchPruned = selectPrunableVectorChunksPre([foldedChunkCandidate, nonFoldedCandidate], { ...ctxBase, foldedKeys })
  ok(batchPruned.includes('pruneMe') && !batchPruned.includes('foldHiddenMustKeep'), 'selectPrunableVectorChunksPre 批量筛选保留折叠隐藏块(foldHiddenMustKeep)、只回收真残留(pruneMe)', JSON.stringify(batchPruned))

  // 7. 向量有效覆盖：只计当前期望且新鲜的块，池内残留孤儿不虚增覆盖；complete=false 报 unknown 不虚报 0%
  const cov = computeEffectiveCoveragePre({ expectedChunkIds: new Set(['e1', 'e2', 'e3', 'e4']), freshChunkIds: new Set(['e1', 'e2']), poolChunkIds: new Set(['e1', 'e2', 'stale1', 'stale2', 'stale3']), complete: true, poolReady: true })
  ok(cov.embedded === 2 && cov.total === 4 && cov.percent === 0.5 && cov.stalePoolRows === 3 && cov.unknown === false, '向量有效覆盖只按当前期望新鲜块计 2/4=50%，识别池内 3 条残留孤儿不虚增分子')
  const covPartial = computeEffectiveCoveragePre({ expectedChunkIds: new Set(['e1', 'e2']), freshChunkIds: new Set(), complete: false, poolReady: true })
  ok(covPartial.unknown === true && covPartial.percent !== 0 || covPartial.unknown === true, 'complete=false 时覆盖标记 unknown=true，不虚报确定结论')
  const covOffline = computeEffectiveCoveragePre({ expectedChunkIds: new Set(['e1']), freshChunkIds: new Set(), complete: true, poolReady: false })
  ok(covOffline.unknown === true && covOffline.effectivePercentText.includes('未知'), '向量池离线(poolReady=false)时覆盖文本显示「未知（覆盖不完整）」而非误导性 0%')

  fs.rmSync(tmpDir, { recursive: true, force: true })
} catch (e) {
  fail++
  console.log('FATAL ' + (e && e.stack || e))
}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)
