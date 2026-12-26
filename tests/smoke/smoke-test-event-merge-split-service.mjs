import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TMP_BASE = 'D:/mv2-research-output/tmp/mv2-ms-svc-test'
fs.mkdirSync(TMP_BASE, { recursive: true })
const root = fs.mkdtempSync(path.join(TMP_BASE, 'run-'))
process.env.DSH_HOME = root
process.env.TEMP = TMP_BASE
process.env.TMP = TMP_BASE

const ES = await import(pathToFileURL(path.join(ROOT, 'lib/event-store.js')).href)
const SVC = await import(pathToFileURL(path.join(ROOT, 'lib/event-merge-split-service.js')).href)
const { eventStorePre } = ES

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log('  PASS ' + name) } else { fail++; console.log('  FAIL ' + name) } }

const storePath = path.join(root, 'handoff', 'event-store.json')
fs.mkdirSync(path.dirname(storePath), { recursive: true })
const mkCp = (text, at) => ({ at, kind: 'log', text, idemKey: 'seed:' + text })
const e1 = await eventStorePre.create(storePath, { name: '登录重构主线', summary: '目标：登录模块重构', sections: { goal: '重构登录', doing: '设计中', deadend: '', next: '写接口' } })
const e2 = await eventStorePre.create(storePath, { name: '缓存策略专项', summary: '目标：缓存优化', sections: { goal: '优化缓存', doing: '', deadend: '', next: '' } })
const e3 = await eventStorePre.create(storePath, { name: '同源子任务B', summary: '目标：同源B' })
await eventStorePre.append(storePath, e1.id, { checkpoint: mkCp('接口草案', 100) })
await eventStorePre.append(storePath, e1.id, { checkpoint: mkCp('表结构讨论', 200) })
await eventStorePre.append(storePath, e2.id, { checkpoint: mkCp('缓存命中率分析', 300) })
await eventStorePre.append(storePath, e2.id, { checkpoint: mkCp('淘汰策略验证', 400) })
await eventStorePre.append(storePath, e3.id, { checkpoint: mkCp('B子项1', 500) })
ok(e1.id && e2.id && e3.id, '前置：三个事件创建成功')

const owner = {}
const mergeProposal = { operationId: 'op_merge_e2_into_e1', action: 'merge', targetEventId: e1.id, sourceEventIds: [e2.id] }
const beforePreview = fs.readFileSync(storePath, 'utf8')
const pv = await SVC.previewMergeSplitPre(owner, { storePath, proposal: mergeProposal })
ok(pv.ok === true && pv.token && pv.changes.length >= 1, 'merge preview 成功并签发 token')
ok(fs.readFileSync(storePath, 'utf8') === beforePreview, '★preview 零写盘（文件字节完全不变）')

const cf = await SVC.confirmMergeSplitPre(owner, { token: pv.token })
ok(cf.ok === true && cf.noop === false && cf.backupFile && fs.existsSync(cf.backupFile), 'merge confirm 成功且生成写前备份文件')
const det1 = await eventStorePre.detail(storePath, e1.id)
const det2 = await eventStorePre.detail(storePath, e2.id)
ok(det1.event.checkpoints.length === 4, '目标事件收到源事件的 2 条检查点（原 2 + 源 2 = 4），实得 ' + det1.event.checkpoints.length)
ok(det2.event.status === 'closed' && String(det2.event.outcome || '').includes(e1.id), '源事件被合法 close 且 outcome 指向目标事件（不写非法 archived）')
const cfReplay = await SVC.confirmMergeSplitPre(owner, { token: pv.token })
ok(cfReplay.ok === false && cfReplay.code === 'invalid-or-expired-token', '★已消费的 token 不能重放')

const beforeBad = fs.readFileSync(storePath, 'utf8')
const pvBad = await SVC.previewMergeSplitPre(owner, { storePath, proposal: { operationId: 'op_bad_target', action: 'merge', targetEventId: 'evt_ffffffff', sourceEventIds: [e3.id] } })
ok(pvBad.ok === false && fs.readFileSync(storePath, 'utf8') === beforeBad, '负路径：target 不存在时 preview 拒绝且不写盘')

const splitProposal = { operationId: 'op_split_e1_ok', action: 'split', sourceEventId: e1.id, newEvents: [{ name: '登录接口部分', checkpointIndices: [0, 2] }, { name: '登录表结构部分', checkpointIndices: [1, 3] }] }
const pvS = await SVC.previewMergeSplitPre(owner, { storePath, proposal: splitProposal })
ok(pvS.ok === true, 'split preview 成功')
const cfMismatch = await SVC.confirmMergeSplitPre(owner, { token: pvS.token, proposal: { ...splitProposal, operationId: 'op_split_changed' } })
ok(cfMismatch.ok === false && cfMismatch.code === 'proposal-mismatch', '★confirm 携带不同提案 ⇒ 拒绝 proposal-mismatch')
const pvS2 = await SVC.previewMergeSplitPre(owner, { storePath, proposal: splitProposal })
const cfS = await SVC.confirmMergeSplitPre(owner, { token: pvS2.token })
ok(cfS.ok === true, 'split confirm 成功')
const stAfter = await ES.readStorePre(storePath)
ok(stAfter.events.every((e) => e.status !== 'archived') && stAfter.events.length >= 5, 'split 后事件全部为非 archived 合法状态，当前事件总数=' + stAfter.events.length)

// 锁内 expectedStoreDigest 复核（TOCTOU 防护）：携带过期/不匹配 digest 时直接拒绝且文件字节完全不变
{
  const beforeBytes = fs.readFileSync(storePath, 'utf8')
  const staleRes = await eventStorePre.applyMergeSplitPlan(storePath, { operationId: 'op_toctou_stale01', action: 'merge', targetEventId: e1.id, sourceEventIds: [e3.id] }, { expectedStoreDigest: '0'.repeat(64) })
  const afterBytes = fs.readFileSync(storePath, 'utf8')
  ok(staleRes && staleRes.ok === false && staleRes.code === 'store-changed-conflict' && beforeBytes === afterBytes, '锁内 expectedStoreDigest 复核拦截过期摘要且不写盘')
}
const pOk = SVC.parseConsolidateJsonToPointsPre(JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '待归属事项甲' }, { kind: 'project_note', text: '项目约定乙' }] }))
ok(pOk.ok === true && pOk.logPts.length === 1 && pOk.notePts.length === 1, 'parseConsolidateJsonToPointsPre 合法 JSON 正确分流')
const pBad = SVC.parseConsolidateJsonToPointsPre(JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: 'evt_deadbeef', text: '越权写入' }] }), { validEventIds: [e1.id] })
ok(pBad.ok === false && pBad.items.length === 0 && pBad.canRetryFormat === false, '负路径：越权 eventId ⇒ 整批拒绝且 canRetryFormat=false')

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)