#!/usr/bin/env node
/**
 * smoke-test-p1-event-lifecycle-fold.mjs —— CR-10：P1 陈旧 active 逻辑折叠 sidecar 核心验收
 * 真 import + D 盘临时 sidecar 文件读写 + 真实生产 event-store.json 只读副本干跑。
 * 全程不修改主库、不写 C 盘用户目录、不使用 os.tmpdir()。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  buildFoldPlanPre,
  applyFoldPlanToSidecarPre,
  rollbackFoldSidecarPre,
  createEmptyFoldSidecarPre,
  lexicalKeyTermsOfPre,
  checkpointFoldKeyPre,
  foldProtectionReasonPre,
  isCheckpointFoldedPre,
  foldedCheckpointKeysPre,
  projectFoldedCatalogItemsPre,
  buildFoldLexicalWindowsPre,
  prefilterFoldGroupsPre,
  matchFoldedCheckpointsPre,
  verifyFoldPhysicalIntegrityPre,
  readFoldSidecarFilePre,
  writeFoldSidecarAtomicPre,
  removeFoldSidecarFilePre,
  foldSidecarPathPre,
  normalizeLifecycleModePre,
  shouldProjectFoldInCatalogPre,
  computeShadowTimeWeightPre,
  statusWeightSPre,
  statusLabelForP1Pre,
} from '../../lib/event-lifecycle-fold.js'
import { shouldPruneVectorChunkPre } from '../../lib/vector-identity.js'
import { computeLegacyCheckpointKey } from '../../lib/ledger-doc/protocol.js'

const WORK_TMP = 'D:/mv2-research-output/tmp/p1m-work'
process.env.TEMP = WORK_TMP
process.env.TMP = WORK_TMP
process.env.TMPDIR = WORK_TMP
process.env.DSH_HOME = path.join(WORK_TMP, 'dsh-home-fold-test')
fs.mkdirSync(WORK_TMP, { recursive: true })

let pass = 0, fail = 0
const ok = (cond, msg, detail) => {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg + (detail !== undefined ? ' :: ' + String(detail).slice(0, 240) : '')) }
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const NOW = 1800000000000
const DAY = 86400000
const sandboxDir = fs.mkdtempSync(path.join(WORK_TMP, 'fold-test-'))
const sidecarFile = foldSidecarPathPre(sandboxDir)
ok(sidecarFile.startsWith(sandboxDir) && sidecarFile.startsWith('D:'), 'sidecar 路径隔离在 D:/mv2-research-output/tmp/p1m-work 下', sidecarFile)

const cp = (i, daysAgo, extra = {}) => ({ kind: 'progress', text: '普通进展记录 #' + i + ' ', at: NOW - daysAgo * DAY, idemKey: 'k-' + i, ...extra })

try {
  // 1. 空库 / 缺字段 / 负路径
  const emptyPlan = buildFoldPlanPre({ events: [], now: NOW })
  ok(emptyPlan.toFold.length === 0 && emptyPlan.stats.foldableCheckpointCount === 0, '空事件库返回空折叠计划', JSON.stringify(emptyPlan.stats))
  const badPlan = buildFoldPlanPre({ events: [null, {}, { id: 'evt_bad1', status: 'active', checkpoints: null }, { id: 'evt_bad2', status: 'active', checkpoints: [null, 42, {}] }], now: NOW })
  ok(badPlan.toFold.length === 0, '缺字段/null/非对象检查点负路径不抛错且不折叠')
  const nonActivePlan = buildFoldPlanPre({
    now: NOW,
    events: [
      { id: 'evt_closed1', status: 'closed', updatedAt: NOW, checkpoints: Array.from({ length: 60 }, (_, i) => cp(i, 30 + i)) },
      { id: 'evt_pause1', status: 'paused', updatedAt: NOW, checkpoints: Array.from({ length: 60 }, (_, i) => cp(i, 30 + i)) },
      { id: 'evt_fresh1', status: 'active', updatedAt: NOW, checkpoints: Array.from({ length: 60 }, (_, i) => cp(i, i < 30 ? 20 : 1)) },
    ],
  })
  ok(nonActivePlan.toFold.length === 0 && nonActivePlan.stats.staleActiveEvents === 0, 'closed/paused/近14天有实质进展 active 均不进入陈旧折叠')

  // 2. 陈旧 active 构造：保护规则、K=20 热尾、minSegLen 与 minFoldableCpsPerEvent
  const cps = []
  for (let i = 0; i < 80; i++) {
    let extra = {}
    if (i === 3) extra = { idemKey: 'merge:op1:a:b', kind: 'merge' }
    if (i === 5) extra = { idemKey: 'split:op2:a', kind: 'split' }
    if (i === 7) extra = { kind: 'plan', text: 'plan stub ' + i }
    if (i === 9) extra = { idemKey: 'audit-note:x:' + i, kind: 'note' }
    if (i === 11) extra = { kind: 'decision', text: '关键裁定：必须使用不可变 sidecar #' + i }
    if (i === 13) extra = { commitments: [{ promise: '不推远端', state: 'open' }] }
    if (i === 15) extra = { goal: '当前四段目标', state: 'doing 四段', dead: 'dead 四段', next: 'next 四段' }
    if (i === 17) extra = { panels: [{ kind: 'next', text: '下一步面板：不要折掉 doing/next' }] }
    if (i === 19) extra = { text: '深层埋入罕见哨兵词 ERR_ZX_9911_UNIQUE quokkaZephyr991 的普通业务进展 #' + i }
    cps.push(cp(i, 30 + i, extra))
  }
  const evA = { id: 'evt_1111aaaa', name: '陈旧主线任务', status: 'active', updatedAt: NOW - 1 * DAY, sections: { doing: '当前 doing', next: '当前 next' }, checkpoints: cps }
  const evShort = { id: 'evt_2222bbbb', name: '短事件', status: 'active', updatedAt: NOW, checkpoints: Array.from({ length: 30 }, (_, i) => cp(i, 30 + i)) }
  const snapBefore = JSON.stringify([evA, evShort])
  const defaultPlan = buildFoldPlanPre({ events: [evA, evShort], now: NOW }) // 默认 minFoldableCpsPerEvent=20, minSegLen=10
  ok(defaultPlan.toFold.length === 1 && defaultPlan.toFold[0].eventId === 'evt_1111aaaa' && defaultPlan.toFold[0].count === 42, '默认 minFoldableCpsPerEvent=20：42 条最长可折段成 1 组，30 条短事件（窗口仅 10 条 < 20）不折', JSON.stringify(defaultPlan.toFold.map(g => [g.eventId, g.startIndex, g.endIndex])))
  const highGatePlan = buildFoldPlanPre({ events: [evA, evShort], now: NOW, minFoldableCpsPerEvent: 50 })
  ok(highGatePlan.toFold.length === 0, '事件级负路径：提高 minFoldableCpsPerEvent=50 后，虽然存在 42 条连续段但总可折数未达门槛，一个组都不封')

  const planMain = buildFoldPlanPre({ events: [evA], now: NOW, minFoldableCpsPerEvent: 10, keepRecentTail: 20, maxFoldGroupSpan: 80, minSegLen: 5 })
  ok(JSON.stringify([evA, evShort]) === snapBefore, 'buildFoldPlanPre 纯函数不改写传入事件、checkpoints、sections、updatedAt')
  const plan = planMain
  ok(plan.toFold.length >= 1 && plan.toFold.every((g) => g.eventId === 'evt_1111aaaa'), '只对陈旧 active 事件 evt_1111aaaa 生成折叠组', JSON.stringify(plan.toFold.map(g => [g.startIndex, g.endIndex])))
  const foldedIndices = plan.toFold.flatMap((g) => { const arr = []; for (let i = g.startIndex; i <= g.endIndex; i++) arr.push(i); return arr })
  const mustKeep = [3, 5, 7, 9, 11, 13, 15, 17]
  ok(mustKeep.every((i) => !foldedIndices.includes(i)), 'merge/split 凭证、plan/audit 非业务桩、decision、commitments、非空四段、非 log 四段 panels 全部保留不折')
  ok(foldedIndices.every((i) => i < 60), '最近 K=20 热尾（idx>=60）零折叠')
  ok(foldedIndices.includes(19), '普通陈旧业务检查点 #19 被纳入折叠计划')
  for (const g of plan.toFold) ok(g.digestText.length <= 1100 && g.terms.length > 0, '组摘要 <=1100 字且携带关键词索引（len=' + g.digestText.length + ', terms=' + g.terms.length + '）')

  // 3. Sidecar 应用、幂等、物理不变性、磁盘原子读写
  const s0 = createEmptyFoldSidecarPre()
  const r1 = applyFoldPlanToSidecarPre(s0, plan, { now: NOW })
  ok(s0.entries && Object.keys(s0.entries).length === 0 && Object.keys(s0.groups).length === 0, 'applyFoldPlanToSidecarPre 不可变：不修改原空 sidecar 对象')
  ok(r1.appliedGroups === plan.toFold.length && r1.appliedEntries === foldedIndices.length, '首次 apply 写入全部组与 entries（groups=' + r1.appliedGroups + ', entries=' + r1.appliedEntries + '）')
  const r2 = applyFoldPlanToSidecarPre(r1.sidecar, plan, { now: NOW + 5000 })
  ok(JSON.stringify(r2.sidecar) === JSON.stringify(r1.sidecar) && r2.appliedEntries === 0 && r2.appliedGroups === 0, '重复 apply 同一 plan 严格幂等（sidecar JSON 逐字节不变、foldedAt 不被重写）')

  const wRes = writeFoldSidecarAtomicPre(sidecarFile, r1.sidecar)
  ok(wRes.ok && fs.existsSync(sidecarFile) && !fs.readdirSync(sandboxDir).some((f) => f.includes('.tmp-')), 'D 盘临时目录原子写 sidecar 成功且无残留 tmp 文件', JSON.stringify(wRes))
  const rd = readFoldSidecarFilePre(sidecarFile)
  ok(rd.ok && JSON.stringify(rd.sidecar) === JSON.stringify(r1.sidecar), '从 D 盘临时文件读回 sidecar 与写入完全相等')
  const badSidecarFile = path.join(sandboxDir, 'corrupt.json')
  fs.writeFileSync(badSidecarFile, '{not valid json', 'utf8')
  const rdBad = readFoldSidecarFilePre(badSidecarFile)
  ok(!rdBad.ok && Object.keys(rdBad.sidecar.entries).length === 0, '损坏 sidecar 文件 fail-safe 返回空 sidecar 而不抛错')

  // 4. 目录投影、折叠隐藏向量 prune 保护、回滚后 0 重嵌恢复
  const rawItemBuilder = (ev, idx) => ({ itemId: 'evt:' + ev.id + '/cp/' + idx, sourceId: 'S-EVENTS', parentId: 'evt:' + ev.id, eventId: ev.id, checkpointIndex: idx, embedText: ev.checkpoints[idx].text, lexicalText: ev.checkpoints[idx].text, contentHash: sha(Buffer.from(ev.checkpoints[idx].text)) })
  const catBase = projectFoldedCatalogItemsPre(evA, r1.sidecar, { foldEnabled: false, buildCheckpointItem: rawItemBuilder })
  const catFold = projectFoldedCatalogItemsPre(evA, r1.sidecar, { foldEnabled: true, buildCheckpointItem: rawItemBuilder })
  const catFoldDisabled = projectFoldedCatalogItemsPre(evA, r1.sidecar, { foldEnabled: false, buildCheckpointItem: rawItemBuilder })
  ok(catBase.length === 80 && catFoldDisabled.length === 80 && JSON.stringify(catFoldDisabled) === JSON.stringify(catBase), 'foldEnabled=false 立即恢复全部 80 个原始 cp item 且逐字节一致')
  ok(catFold.length < catBase.length && catFold.some((it) => String(it.itemId).includes('/fold/')), 'foldEnabled=true 目录缩减并产出 evt:<id>/fold/<start> 命名空间的摘要 item（不抢占 /cp/ 命名空间）')
  const foldedKeys = foldedCheckpointKeysPre(r1.sidecar)
  let prunedFolded = 0
  for (const idx of foldedIndices) {
    const evId = evA.id
    if (shouldPruneVectorChunkPre({ itemId: 'ws1\u0000S-EVENTS\u0000evt:' + evId + '/cp/' + idx, scopeRef: 'ws1', missingSince: NOW - 400 * DAY, folded: true }, { complete: true, scopeRef: 'ws1', now: NOW + 10 * DAY, graceDays: 30, foldedKeys })) prunedFolded++
    if (shouldPruneVectorChunkPre({ itemId: 'evt:' + evId + '/cp/' + idx, scopeRef: 'ws1', missingSince: NOW - 400 * DAY }, { complete: true, scopeRef: 'ws1', now: NOW + 10 * DAY, graceDays: 30, foldedKeys })) prunedFolded++
  }
  ok(prunedFolded === 0, '所有被折叠隐藏的向量在 foldedKeys 保护下 prune 数 = 0（关折叠零重嵌的前提成立）')

  const rbAll = rollbackFoldSidecarPre(r1.sidecar)
  ok(rbAll.sidecar.entries && Object.keys(rbAll.sidecar.entries).length === 0 && Object.keys(rbAll.sidecar.groups).length === 0 && rbAll.removedEntries === foldedIndices.length, 'rollbackFoldSidecarPre 一键全量回滚后 entries/groups 均为空')
  const catAfterRb = projectFoldedCatalogItemsPre(evA, rbAll.sidecar, { foldEnabled: true, buildCheckpointItem: rawItemBuilder })
  ok(JSON.stringify(catAfterRb) === JSON.stringify(catBase), 'rollback 后即使 foldEnabled=true 目录也 100% 复原（0 重嵌恢复）')
  const rbPart = rollbackFoldSidecarPre(r1.sidecar, { eventId: 'evt_1111aaaa', sinceMs: NOW + 1 })
  ok(rbPart.sidecar.entries && Object.keys(rbPart.sidecar.entries).length === foldedIndices.length, '带 filter 的部分回滚只删匹配项，不匹配的全保留')
  ok(removeFoldSidecarFilePre(sidecarFile).ok && !fs.existsSync(sidecarFile), '显式删除 D 盘临时 sidecar 文件成功')

  // 5. 词法兜底：罕见词关键词索引 + 组内原 idx 精确定位
  const rareTerms = lexicalKeyTermsOfPre('在 lib/event-lifecycle-fold.js 中修复 ERR_ZX_9911_UNIQUE 异常，关联 #602606 与 quokkaZephyr991 这个配置键')
  ok(rareTerms.includes('err_zx_9911_unique') && rareTerms.some((t) => t.includes('quokka')), 'lexicalKeyTermsOfPre 抽取英文错误码与技术稀有 token', rareTerms.slice(0, 8).join(','))
  const mRare = matchFoldedCheckpointsPre({ event: evA, sidecar: r1.sidecar, query: 'ERR_ZX_9911_UNIQUE', limit: 2 })
  ok(mRare.matched && mRare.checkpoints.some((c) => c.checkpointIndex === 19) && mRare.checkpoints.every((c) => c.checkpointIndex >= r1.sidecar.groups[c.groupId].startIndex && c.checkpointIndex <= r1.sidecar.groups[c.groupId].endIndex), '罕见词 ERR_ZX_9911_UNIQUE 精确命中原始 checkpointIndex=19（非摘要代表下标）', JSON.stringify(mRare.checkpoints))
  const mRare2 = matchFoldedCheckpointsPre({ event: evA, sidecar: r1.sidecar, query: 'quokkaZephyr991', limit: 1 })
  ok(mRare2.matched && mRare2.checkpoints[0].checkpointIndex === 19, '长稀有标识符 quokkaZephyr991 命中原 idx=19')
  const mQuad = matchFoldedCheckpointsPre({ event: evA, sidecar: r1.sidecar, query: '下一步面板：不要折掉', limit: 3 })
  ok(!mQuad.matched, '受保护未折叠的检查点不由折叠组定位器重复返回（走原热尾/保留 item 通道）')
  ok(isCheckpointFoldedPre(r1.sidecar, evA.id, evA.checkpoints[19], 19) && !isCheckpointFoldedPre(r1.sidecar, evA.id, evA.checkpoints[11], 11), 'isCheckpointFoldedPre 准确区分已折项与受保护项')

  // 6. 真实生产 event-store.json 只读副本干跑
  const prodStore = 'C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--/handoff/event-store.json'
  const prodBefore = fs.readFileSync(prodStore)
  const prodCopyPath = path.join(WORK_TMP, 'event-store-smoke-copy-' + process.pid + '.json')
  fs.copyFileSync(prodStore, prodCopyPath)
  const rawCopyBuf = fs.readFileSync(prodCopyPath)
  const storeObj = JSON.parse(rawCopyBuf.toString('utf8'))
  const events = Array.isArray(storeObj.events) ? storeObj.events : Object.values(storeObj.events || {})
  const realNow = Date.now()
  const cpsBytesBefore = sha(Buffer.from(JSON.stringify(events.map((e) => e.checkpoints))))
  const evMetaBefore = sha(Buffer.from(JSON.stringify(events.map((e) => ({ id: e.id, status: e.status, updatedAt: e.updatedAt })))))
  const legacyBefore = []
  for (const ev of events) (ev.checkpoints || []).forEach((c, idx) => legacyBefore.push(computeLegacyCheckpointKey({ ...c, eventId: ev.id, checkpointIndex: idx })))

  const realPlan = buildFoldPlanPre({ events, now: realNow, mode: 'observe' }) // 定稿默认 minFoldableCpsPerEvent=20
  const realApply = applyFoldPlanToSidecarPre(createEmptyFoldSidecarPre(), realPlan, { now: realNow, events })
  const realSidecarPath = path.join(sandboxDir, 'real-event-compactions.json')
  const realWrite = writeFoldSidecarAtomicPre(realSidecarPath, realApply.sidecar)
  const realReadBack = readFoldSidecarFilePre(realSidecarPath)

  // 提交时区间哈希校验：append 尾部不影响旧区间哈希；区间内容改动则拒绝提交
  const evCopy = JSON.parse(JSON.stringify(events.find((e) => e.status === 'active' && (e.checkpoints || []).length > 0) || {}))
  const cpTailClone = JSON.parse(JSON.stringify(events))
  const targetLongEv = cpTailClone.find((e) => e.id === (realPlan.toFold[0] && realPlan.toFold[0].eventId))
  let appendConflictFree = true
  if (targetLongEv && realPlan.toFold.length > 0) {
    targetLongEv.checkpoints.push({ kind: 'progress', text: '锁外规划后新 append 的尾部进展', at: realNow })
    const rTailAppend = applyFoldPlanToSidecarPre(createEmptyFoldSidecarPre(), realPlan, { now: realNow, events: cpTailClone })
    appendConflictFree = rTailAppend.conflicts.length === 0 && rTailAppend.appliedGroups === realPlan.toFold.length
  }
  const cpMutatedClone = JSON.parse(JSON.stringify(events))
  let mutateRejected = true
  if (realPlan.toFold.length > 0) {
    const g0 = realPlan.toFold[0]
    const evM = cpMutatedClone.find((e) => e.id === g0.eventId)
    evM.checkpoints[g0.startIndex].text = '期间被 merge/人工修改过的文本'
    const rMut = applyFoldPlanToSidecarPre(createEmptyFoldSidecarPre(), realPlan, { now: realNow, events: cpMutatedClone })
    mutateRejected = rMut.conflicts.length > 0
  }
  ok(appendConflictFree, '锁内区间 sourceHash 校验：热尾 append 新增检查点不使旧折叠区间失效（不比对数组总长）')
  ok(mutateRejected, '锁内区间 sourceHash 校验：区间内文本被修改立即拒绝提交防错配')

  const integrity = verifyFoldPhysicalIntegrityPre(events, realReadBack.sidecar)
  const cpsBytesAfter = sha(Buffer.from(JSON.stringify(events.map((e) => e.checkpoints))))
  const evMetaAfter = sha(Buffer.from(JSON.stringify(events.map((e) => ({ id: e.id, status: e.status, updatedAt: e.updatedAt })))))
  const legacyAfter = []
  for (const ev of events) (ev.checkpoints || []).forEach((c, idx) => legacyAfter.push(computeLegacyCheckpointKey({ ...c, eventId: ev.id, checkpointIndex: idx })))
  const prodAfter = fs.readFileSync(prodStore)
  ok(cpsBytesBefore === cpsBytesAfter && Buffer.byteLength(JSON.stringify(events.map((e) => e.checkpoints))) === Buffer.byteLength(JSON.stringify(JSON.parse(rawCopyBuf.toString('utf8')).events.map((e) => e.checkpoints))), '真实库干跑物理 checkpoints 数组序列化字节数与 SHA-256 零变化')
  ok(evMetaBefore === evMetaAfter, '真实库干跑所有事件 status 与 updatedAt 零变化')
  ok(JSON.stringify(legacyBefore) === JSON.stringify(legacyAfter), '真实库干跑全部 legacyCheckpointKey 完全一致')
  ok(prodBefore.equals(prodAfter), 'C 盘生产 event-store.json 原文件字节完全未变（只读副本验证）')
  ok(integrity.ok && realWrite.ok && realReadBack.ok, '真实库 sidecar 落盘后 verifyFoldPhysicalIntegrityPre 全通过')

  // 词法命中率硬指标（A2 同款 120 均匀稀有词探针）：从真实库被折区挑「事件内出现 <=3 次、且不在组摘要 digest 里」的英文稀有 token，
  // 均匀抽样 120 个；用纯字符串预分窗 includes 超集快筛 + 组内原 idx 定位（不向定位器透露目标 idx），检验能否找回含该词的真实原 checkpointIndex。
  const evMapReal = new Map(events.map((e) => [e.id, e]))
  let allRareProbes = []
  const lexIndexReal = new Map()
  for (const [gk, g] of Object.entries(realReadBack.sidecar.groups)) {
    const ev = evMapReal.get(g.eventId)
    if (!ev) continue
    const digestLow = String(g.digestText || '').toLowerCase()
    const corpusLow = ev.checkpoints.map((c) => String(c.text || '')).join('\n').toLowerCase()
    const lexWin = buildFoldLexicalWindowsPre(ev, realReadBack.sidecar)
    lexIndexReal.set(ev.id, lexWin)
    for (let idx = g.startIndex; idx <= g.endIndex; idx++) {
      const toks = String(ev.checkpoints[idx].text || '').match(/[A-Za-z_][A-Za-z0-9_]{7,31}/g) || []
      for (const tok of toks) {
        const low = tok.toLowerCase()
        if (digestLow.includes(low)) continue
        let cnt = 0, p = 0
        while ((p = corpusLow.indexOf(low, p)) !== -1 && cnt <= 3) { cnt++; p += low.length }
        if (cnt <= 3) allRareProbes.push({ tok: low, eventId: g.eventId, idx, groupId: gk })
      }
    }
  }
  const probeCountTarget = Math.min(120, allRareProbes.length)
  const probeStep = allRareProbes.length ? allRareProbes.length / probeCountTarget : 1
  const sampleProbes = []
  for (let i = 0; i < probeCountTarget; i++) sampleProbes.push(allRareProbes[Math.floor(i * probeStep)])
  let exactOriginalIdxHits = 0, correctEventOrGroupHits = 0, summaryOnlyHits = 0
  for (const p of sampleProbes) {
    const ev = evMapReal.get(p.eventId)
    const g = realReadBack.sidecar.groups[p.groupId]
    const mr = matchFoldedCheckpointsPre({ event: ev, sidecar: realReadBack.sidecar, query: p.tok, limit: 5, lexicalWindows: lexIndexReal.get(p.eventId) })
    if (mr.matched) correctEventOrGroupHits++
    if (mr.checkpoints.some((c) => c.checkpointIndex === p.idx)) exactOriginalIdxHits++
    if (String(g.digestText || '').toLowerCase().includes(p.tok)) summaryOnlyHits++
  }
  const summaryHitRate = sampleProbes.length ? (summaryOnlyHits / sampleProbes.length * 100).toFixed(2) : '0.00'
  const locatorHitRate = sampleProbes.length ? (exactOriginalIdxHits / sampleProbes.length * 100).toFixed(2) : '100.00'
  ok(sampleProbes.length >= 60, '真实库稀有词探针抽样规模 >=60（实得 ' + sampleProbes.length + ' / 池大小 ' + allRareProbes.length + '）')
  ok(exactOriginalIdxHits === sampleProbes.length, '120 均匀非摘要稀有词探针精确命中真实原 checkpointIndex 率达 100%（实得 ' + exactOriginalIdxHits + '/' + sampleProbes.length + ' = ' + locatorHitRate + '%，纯摘要包含率对照仅 ' + summaryHitRate + '%）', JSON.stringify({ exactOriginalIdxHits, summaryOnlyHits, sample: sampleProbes.length }))
  // 纯 sidecar 字符串（完全不传 event.checkpoints）的分窗快筛本身不丢字验证：在分窗字符串上直接 indexOf 也 100% 覆盖
  let pureStringIndexHits = 0
  for (const p of sampleProbes) {
    const lexWin = lexIndexReal.get(p.eventId) || []
    const candGroups = prefilterFoldGroupsPre([p.tok], lexWin)
    if (candGroups.some((cg) => p.idx >= cg.startIndex && p.idx <= cg.endIndex)) pureStringIndexHits++
  }
  ok(pureStringIndexHits === sampleProbes.length, '纯运行时 groupLexicalText 分窗字符串 includes 超集快筛 100% 筛中含原 idx 的区间（' + pureStringIndexHits + '/' + sampleProbes.length + '）')

  // 跨边界词不被分窗切断验证
  const boundaryEv = { id: 'evt_55556666', status: 'active', checkpoints: Array.from({ length: 50 }, (_, i) => ({ kind: 'progress', text: '填充文字'.repeat(20) + '#' + i, at: NOW - 30 * DAY })) }
  boundaryEv.checkpoints[25].text = 'a'.repeat(3800) + ' BOUNDARY_UNIQUE_778899 跨窗边界标识'
  const bp = buildFoldPlanPre({ events: [boundaryEv], now: NOW, minFoldableCpsPerEvent: 5 })
  const bApplied = applyFoldPlanToSidecarPre(createEmptyFoldSidecarPre(), bp, { now: NOW })
  const bm = matchFoldedCheckpointsPre({ event: boundaryEv, sidecar: bApplied.sidecar, query: 'BOUNDARY_UNIQUE_778899' })
  ok(bm.matched && bm.checkpoints[0].checkpointIndex === 25, '跨 4000 字分窗边界的连续标识符 BOUNDARY_UNIQUE_778899 不被切窗漏掉（overlap 重叠保护生效）', JSON.stringify(bm.checkpoints))
  // 7. lifecycleMode 默认 observe 与时间影子权重 S=1.0 定稿验证
  ok(normalizeLifecycleModePre(undefined) === 'observe' && normalizeLifecycleModePre('bogus') === 'observe' && normalizeLifecycleModePre('off') === 'off' && normalizeLifecycleModePre('apply') === 'apply' && normalizeLifecycleModePre(false) === 'off' && normalizeLifecycleModePre(true) === 'apply', 'lifecycleMode 缺省/非法值默认 observe，兼容 eventFoldEnabled 布尔映射')
  ok(shouldProjectFoldInCatalogPre('observe', r1.sidecar) === false && shouldProjectFoldInCatalogPre('apply', r1.sidecar) === true && shouldProjectFoldInCatalogPre('off', r1.sidecar) === false, 'observe 模式只算候选不在目录折叠；apply 投影折叠；off 回滚原目录')
  ok(buildFoldPlanPre({ events: [evA], now: NOW }).mode === 'observe', 'buildFoldPlanPre 默认 mode 为 observe（只读候选，不授权写 sidecar）')
  const wNew = computeShadowTimeWeightPre({ baseScore: 0.02, ageDays: 0, alpha: 0.2, halfLifeDays: 30 })
  const wOld = computeShadowTimeWeightPre({ baseScore: 0.02, ageDays: 30, alpha: 0.2, halfLifeDays: 30 })
  ok(Math.abs(wNew.V - 0.024) < 1e-12 && Math.abs(wOld.V - (0.02 * 1.1)) < 1e-12, '影子时间权重公式 V=B×(1+α×2^(−d/H))×S 数值精确（d=0→1.2B，d=H=30d→1.1B）', JSON.stringify({ wNew, wOld }))
  ok(wNew.S === 1 && statusWeightSPre('superseded') === 1 && statusWeightSPre('retracted') === 1 && statusWeightSPre('closed') === 1 && statusWeightSPre('paused') === 1, 'P1 状态乘子 S 对所有状态（含 superseded/retracted/closed/paused）恒为 1.0')
  const baseRank = [{ id: 'a', s: 3 }, { id: 'b', s: 2 }, { id: 'c', s: 1 }]
  const flaggedRank = [{ id: 'a', s: 3, status: 'retracted' }, { id: 'b', s: 2, status: 'superseded' }, { id: 'c', s: 1 }].map((x) => ({ ...x, s: x.s * statusWeightSPre(x.status) })).sort((x, y) => y.s - x.s)
  ok(flaggedRank.map((x) => x.id).join(',') === baseRank.map((x) => x.id).join(','), 'superseded/retracted 条目在 S=1.0 下分数与名次不变（不硬沉底）')
  ok(statusLabelForP1Pre('superseded', 'mem_' + 'a'.repeat(32)) === '⚠已过时 → 后继 mem_' + 'a'.repeat(32) && statusLabelForP1Pre('superseded') === '⚠已过时（最新版未指明）' && statusLabelForP1Pre('retracted') === '⚠已撤回，原判断有误，勿据此执行', 'superseded/retracted 定稿警示文案精确匹配 FINAL-P0-SPEC')

  fs.rmSync(sandboxDir, { recursive: true, force: true })
  try { fs.unlinkSync(prodCopyPath) } catch (_) {}
} catch (e) {
  fail++
  console.log('FATAL ' + (e && e.stack || e))
}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)
