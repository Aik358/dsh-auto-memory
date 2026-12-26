#!/usr/bin/env node
/**
 * smoke-test-merge-split-codec-hardening.mjs
 * 针对 Codex 独立复审（codex-review-a）发现的边界漏洞做真 import / 真调用 / 真断言回归。
 * 覆盖：合法重放持久性、JSON 数组外壳与重复键绕过、validEventIds 缺省 fail-closed、脏检查点结构化拒绝。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseAndValidateConsolidateOutputPre } from '../../lib/consolidate-json-codec.js'
import { planMergeSplitExecutionPre, validateMergeSplitProposalPre } from '../../lib/event-merge-split.js'
import { emptyEventPre } from '../../lib/event-store.js'

process.env.DSH_HOME = 'D:/mv2-research-output/tmp/hardening-dsh-home'
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

let pass = 0, fail = 0
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + (e && e.stack || e)) }
}

function mkStore() {
  const now = 1700000000000
  const ev = (id, name, cps, extra = {}) => {
    const e = emptyEventPre(name, { id, now, summary: name + ' summary' })
    e.sections = { goal: 'g', doing: '', deadend: '', next: 'n' }
    e.checkpoints = cps.map((t, i) => ({ at: now + i * 1000, kind: 'log', text: t, checkpointId: 'ckpt_' + id.slice(4, 8) + String(i).padStart(12, '0') }))
    return Object.assign(e, extra)
  }
  return {
    schemaVersion: 1, updatedAt: now,
    events: [
      ev('evt_aaaaaaaa', '主线任务A', ['a1', 'a2']),
      ev('evt_bbbbbbbb', '子任务B', ['b1', 'b2']),
      ev('evt_cccccccc', '子任务C', ['c1', 'c2']),
      ev('evt_dddddddd', '待拆分事件D', ['d0', 'd1', 'd2']),
      ev('evt_eeeeeeee', '长outcome已关闭事件E', ['e1'], { status: 'closed', outcome: '原成果：' + '长'.repeat(1990) }),
    ],
  }
}

console.log('[1] Merge 合法重放持久性')
test('已 closed 源 outcome 接近 2000 字时，合并后原提案立即重放返回 noop:true', () => {
  const store = mkStore()
  const p = { operationId: 'm_long_outcome_01', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_eeeeeeee'] }
  const r1 = planMergeSplitExecutionPre(p, store, { now: 1700000100000 })
  assert.equal(r1.ok, true); assert.equal(r1.noop, false)
  const r2 = planMergeSplitExecutionPre(p, r1.nextStore, { now: 1700000101000 })
  assert.equal(r2.ok, true); assert.equal(r2.noop, true)
})
test('merge 完成后目标后来被正常 close，重放原提案仍返回 noop:true（不误报 operation-replay-incomplete）', () => {
  const store = mkStore()
  const p = { operationId: 'm_tgt_closed_later', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }
  const r1 = planMergeSplitExecutionPre(p, store, { now: 1700000100000 })
  assert.equal(r1.ok, true)
  const later = JSON.parse(JSON.stringify(r1.nextStore))
  const tgt = later.events.find(e => e.id === 'evt_aaaaaaaa')
  tgt.status = 'closed'; tgt.outcome = '主线任务A后续正常完成';
  const r2 = planMergeSplitExecutionPre(p, later, { now: 1700000200000 })
  assert.equal(r2.ok, true); assert.equal(r2.noop, true)
})
test('同一目标连续合并多个源后，最早一次提案重放仍为 noop:true（不受 rationale 后续覆盖影响）', () => {
  let store = mkStore()
  const p1 = { operationId: 'm_multi_r1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }
  const p2 = { operationId: 'm_multi_r2', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_cccccccc'] }
  store = planMergeSplitExecutionPre(p1, store).nextStore
  store = planMergeSplitExecutionPre(p2, store).nextStore
  const again = planMergeSplitExecutionPre(p1, store)
  assert.equal(again.ok, true); assert.equal(again.noop, true)
  // 负路径：同 operationId 少传 sourceEventIds 仍必须拒绝
  const bad = planMergeSplitExecutionPre({ ...p2, sourceEventIds: [] }, store)
  assert.equal(bad.ok, false); assert.equal(bad.noop, true)
})

console.log('[2] Split 合法重放持久性')
test('split 后编辑子事件 rationale、源 outcome，原提案重放仍为 noop:true；子事件被删则报 orphan', () => {
  const store = mkStore()
  const p = { operationId: 'sp_replay_edit_rationale', action: 'split', sourceEventId: 'evt_dddddddd', newEvents: [{ name: 'D1', checkpointIndices: [0, 1] }, { name: 'D2', checkpointIndices: [2] }] }
  const r1 = planMergeSplitExecutionPre(p, store, { now: 1700000100000 })
  assert.equal(r1.ok, true)
  const edited = JSON.parse(JSON.stringify(r1.nextStore))
  const kids = edited.events.filter(e => e.id !== 'evt_dddddddd' && e.id.startsWith('evt_') && !['evt_aaaaaaaa','evt_bbbbbbbb','evt_cccccccc','evt_eeeeeeee'].includes(e.id))
  assert.equal(kids.length, 2)
  kids[0].rationale = '用户后来修改了子事件说明'; kids[1].rationale = ''
  const srcEv = edited.events.find(e => e.id === 'evt_dddddddd')
  srcEv.outcome = '用户后来编辑的拆分总结（不再含原 split token）'
  const r2 = planMergeSplitExecutionPre(p, edited)
  assert.equal(r2.ok, true, JSON.stringify(r2)); assert.equal(r2.noop, true)
  // 负路径：真正删除一个子事件 ⇒ 报 operation-replay-orphan
  const removed = JSON.parse(JSON.stringify(edited))
  removed.events = removed.events.filter(e => e.id !== kids[0].id)
  const r3 = planMergeSplitExecutionPre(p, removed)
  assert.equal(r3.ok, false); assert.equal(r3.code, 'operation-replay-orphan')
})

console.log('[3] 历史脏检查点前置拒绝（不抛未捕获 TypeError）')
test('源/目标 checkpoints 含 null 或标量时 merge/split 返回结构化 ok:false 错误码', () => {
  const store = mkStore()
  store.events.find(e => e.id === 'evt_bbbbbbbb').checkpoints.splice(1, 0, null)
  store.events.find(e => e.id === 'evt_cccccccc').checkpoints.push(42)
  let threw = false
  let rM, rS
  try {
    rM = planMergeSplitExecutionPre({ operationId: 'm_dirty_null_1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store)
    rS = planMergeSplitExecutionPre({ operationId: 's_dirty_num_1', action: 'split', sourceEventId: 'evt_cccccccc', newEvents: [{ name: 'C1', checkpointIndices: [0] }, { name: 'C2', checkpointIndices: [1, 2] }] }, store)
  } catch (_) { threw = true }
  assert.equal(threw, false, '不应抛出未捕获异常')
  assert.equal(rM.ok, false); assert.equal(rM.code, 'source-checkpoint-invalid')
  assert.equal(rS.ok, false); assert.equal(rS.code, 'source-checkpoint-invalid')
})

console.log('[4] JSON 外壳与重复键绕过、白名单缺省 fail-closed')
test('数组外壳 [{schemaVersion:1,items:[...]}] 被整批拒绝且 items=[]', () => {
  const r = parseAndValidateConsolidateOutputPre('[{"schemaVersion":1,"items":[{"kind":"inbox","text":"x"}]}]')
  assert.equal(r.ok, false); assert.deepEqual(r.items, [])
  const r2 = parseAndValidateConsolidateOutputPre('结果：[{"kind":"inbox","text":"x"}]')
  assert.equal(r2.ok, false)
})
test('对象内重复键（含字符串转义重复 \\u0074ext）整批拒绝且不静默覆盖', () => {
  const r1 = parseAndValidateConsolidateOutputPre('{"schemaVersion":1,"items":[{"kind":"inbox","text":123,"text":"ok"}]}')
  assert.equal(r1.ok, false); assert.deepEqual(r1.items, [])
  const r2 = parseAndValidateConsolidateOutputPre('{"schemaVersion":1,"items":[{"kind":"inbox","\\u0074ext":"a","text":"b"}]}')
  assert.equal(r2.ok, false)
  // 不同对象各自有合法 text 键不算重复
  const ok = parseAndValidateConsolidateOutputPre('{"schemaVersion":1,"items":[{"kind":"inbox","text":"甲"},{"kind":"inbox","text":"乙"}]}')
  assert.equal(ok.ok, true); assert.equal(ok.items.length, 2)
})
test('漏传或错传 validEventIds 时 event_progress 拒绝（fail-closed），inbox 不受影响', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: 'evt_bbbbbbbb', text: '进展' }] })
  for (const opts of [{}, { validEventIds: 'all' }, { validEventIds: null }]) {
    const r = parseAndValidateConsolidateOutputPre(raw, opts)
    assert.equal(r.ok, false); assert.equal(r.canRetryFormat, false)
  }
  const okR = parseAndValidateConsolidateOutputPre(raw, { validEventIds: ['evt_bbbbbbbb'] })
  assert.equal(okR.ok, true)
  const inboxOk = parseAndValidateConsolidateOutputPre(JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '随记' }] }), {})
  assert.equal(inboxOk.ok, true)
})
test('散文包裹单个完整对象仍兼容放行，但两个拼接对象不被拼成假对象', () => {
  const ok = parseAndValidateConsolidateOutputPre('前言 {"schemaVersion":1,"items":[]} 后记')
  assert.equal(ok.ok, true)
  const bad = parseAndValidateConsolidateOutputPre('{"schemaVersion":1} {"schemaVersion":1,"items":[]}')
  assert.equal(bad.ok, false)
})

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)