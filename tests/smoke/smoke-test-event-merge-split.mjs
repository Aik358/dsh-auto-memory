#!/usr/bin/env node
/**
 * smoke-test-event-merge-split.mjs —— 事件 merge/split 纯事务模块行为验收。
 * 真 import event-store.js 真实 schema API → 构造合法 store → 真调用 → 断言。
 */
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  emptyEventPre, validateEventPre, EVENT_TOP_FIELDS,
  readStorePre, writeStorePre, EVENT_STORE_SCHEMA,
} from '../../lib/event-store.js'
import {
  validateMergeSplitProposalPre, planMergeSplitExecutionPre,
} from '../../lib/event-merge-split.js'

const baseWork = 'D:/mv2-research-output/lead-c-work'
const tmpRoot = 'D:/mv2-research-output/tmp'
mkdirSync(tmpRoot, { recursive: true })
const dshHome = path.join(baseWork, 'dsh-home', 'mergesplit-test-' + process.pid)
const sandbox = path.join(tmpRoot, 'mergesplit-test-' + process.pid)
mkdirSync(dshHome, { recursive: true })
mkdirSync(sandbox, { recursive: true })
process.env.DSH_HOME = dshHome
process.env.TEMP = tmpRoot
process.env.TMP = tmpRoot
process.env.TMPDIR = tmpRoot

let pass = 0, fail = 0
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + String(e && e.message || e)) }
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const k of Object.keys(o)) deepFreeze(o[k])
  }
  return o
}

function makeEvent(id, name, cps, extra = {}) {
  const ev = emptyEventPre(name, { id, now: 1700000000000, summary: name + ' 的总览摘要' })
  ev.startMs = 1700000000000
  ev.endMs = 1700000001000
  ev.checkpoints = cps.map((t, i) => ({ at: 1700000000000 + i * 1000, kind: 'log', text: t, idemKey: id + ':orig:' + i, checkpointId: 'ckpt_' + id.slice(4) + String(i).padStart(8, '0') }))
  Object.assign(ev, extra)
  const bad = validateEventPre(ev)
  assert.deepEqual(bad, [], 'fixture event must be valid: ' + bad.join(','))
  return ev
}

function makeStore() {
  const target = makeEvent('evt_aaaaaaaa', '目标事件', ['目标原检查点 1', '目标原检查点 2'])
  const s1 = makeEvent('evt_bbbbbbbb', '源事件1', ['源1 检查点 A', '源1 检查点 B'])
  const s2 = makeEvent('evt_cccccccc', '源事件2（paused）', ['源2 检查点 X'], { status: 'paused', pausedReason: '等待外部确认' })
  const sClosed = makeEvent('evt_dddddddd', '已收口源事件', ['已收口源检查点'], { status: 'closed', outcome: '先前已完成结项' })
  const s3 = makeEvent('evt_eeeeeeee', '待拆分事件', ['拆分块0', '拆分块1', '拆分块2', '拆分块3'], { sections: { goal: '原目标', doing: '进行中', deadend: '', next: '继续' } })
  const s4 = makeEvent('evt_ffffffff', '空检查点事件', [])
  return { schema: EVENT_STORE_SCHEMA, updatedAt: 1700000002000, events: [target, s1, s2, sClosed, s3, s4] }
}

console.log('[1] merge 正向、不变异与幂等')
test('merge active+paused 源进 active 目标：检查点守恒、idemKey/ckptId 正确、源 close 且 outcome 指向目标、深冻结原 store 不变', () => {
  const store = makeStore()
  deepFreeze(store)
  const snap = JSON.stringify(store)
  const proposal = { operationId: 'merge_op_0001', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb', 'evt_cccccccc'], reason: '同一根因合并' }
  const v = validateMergeSplitProposalPre(proposal, store)
  assert.equal(v.ok, true); assert.equal(v.noop, false)
  const r = planMergeSplitExecutionPre(proposal, store, { now: 1700000500000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.noop, false)
  assert.ok(Array.isArray(r.changes) && r.changes.length > 0)
  assert.ok(Array.isArray(r.affectedIds) && r.affectedIds.includes('evt_aaaaaaaa'))
  assert.equal(JSON.stringify(store), snap, '原 store 深冻结对象绝不能被修改')
  assert.notEqual(r.nextStore, store)

  const next = r.nextStore
  const t = next.events.find((e) => e.id === 'evt_aaaaaaaa')
  assert.equal(t.checkpoints.length, 2 + 2 + 1, '目标检查点数 = 原目标2 + 源1的2 + 源2的1 = 5')
  const copiedKeys = t.checkpoints.slice(2).map((c) => c.idemKey)
  assert.deepEqual(copiedKeys, ['merge:merge_op_0001:evt_bbbbbbbb:0', 'merge:merge_op_0001:evt_bbbbbbbb:1', 'merge:merge_op_0001:evt_cccccccc:0'])
  assert.equal(new Set(t.checkpoints.map((c) => c.checkpointId)).size, 5, '复制检查点 checkpointId 不冲突')
  assert.equal(t.checkpoints[2].text, '源1 检查点 A')
  assert.ok(String(t.checkpoints[2].sourceRef).includes('evt_bbbbbbbb'))
  assert.ok(t.rationale.includes('merge:merge_op_0001'))
  assert.equal(t.status, 'active')
  assert.equal(validateEventPre(t).length, 0)

  for (const sid of ['evt_bbbbbbbb', 'evt_cccccccc']) {
    const s = next.events.find((e) => e.id === sid)
    assert.equal(s.status, 'closed', sid + ' should be closed')
    assert.equal(s.pausedReason, null)
    assert.ok(s.outcome.includes('evt_aaaaaaaa'))
    assert.ok(s.checkpoints.length >= 1)
    assert.equal(validateEventPre(s).length, 0, 'closed source must pass validateEventPre')
  }
  const s1 = next.events.find((e) => e.id === 'evt_bbbbbbbb')
  assert.equal(s1.checkpoints.length, 3, '源1 原2条保留 + 1条 merge 说明检查点')
  assert.equal(s1.checkpoints[0].text, '源1 检查点 A')
  assert.equal(s1.checkpoints[1].text, '源1 检查点 B')
  assert.ok(next.events.every((e) => e.status !== 'archived'))
  assert.ok(next.events.every((e) => Object.keys(e).every((k) => EVENT_TOP_FIELDS.includes(k))))
})

test('同 operationId 重放同一 merge（对已执行结果重放）：noop:true 且不追加/不二次 close/nextStore 深拷贝', () => {
  const store = makeStore()
  const proposal = { operationId: 'merge_op_replay_1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'], reason: 'r' }
  const r1 = planMergeSplitExecutionPre(proposal, store, { now: 1700000600000 })
  assert.equal(r1.ok, true)
  deepFreeze(r1.nextStore)
  const snapAfter1 = JSON.stringify(r1.nextStore)
  const r2 = planMergeSplitExecutionPre(proposal, r1.nextStore, { now: 1700000999999 })
  assert.equal(r2.ok, true)
  assert.equal(r2.noop, true)
  assert.deepEqual(JSON.parse(JSON.stringify(r2.nextStore)), JSON.parse(snapAfter1))
  assert.notEqual(r2.nextStore, r1.nextStore)
  assert.equal(JSON.stringify(r1.nextStore), snapAfter1, '重放不得修改传入的已执行 store')
})

test('同 operationId 改成 source 子集不能误报 merge noop', () => {
  const store = makeStore()
  const proposal = { operationId: 'merge_op_digest_1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb', 'evt_cccccccc'] }
  const first = planMergeSplitExecutionPre(proposal, store, { now: 1700000610000 })
  assert.equal(first.ok, true, JSON.stringify(first))
  const changed = { ...proposal, sourceEventIds: ['evt_bbbbbbbb'] }
  const replay = planMergeSplitExecutionPre(changed, first.nextStore, { now: 1700000615000 })
  assert.equal(replay.ok, false); assert.equal(replay.noop, true)
  assert.ok(!Object.prototype.hasOwnProperty.call(replay, 'nextStore'))
})

test('merge 已 closed 源：保留 closed 与原文 outcome 并补充归并去向，检查点同样复制且源原检查点不删', () => {
  const store = makeStore()
  const proposal = { operationId: 'merge_closed_src_01', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_dddddddd'] }
  const r = planMergeSplitExecutionPre(proposal, store, { now: 1700000700000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  const t = r.nextStore.events.find((e) => e.id === 'evt_aaaaaaaa')
  const s = r.nextStore.events.find((e) => e.id === 'evt_dddddddd')
  assert.equal(t.checkpoints.length, 3)
  assert.equal(t.checkpoints[2].text, '已收口源检查点')
  assert.equal(s.status, 'closed')
  assert.ok(s.outcome.startsWith('先前已完成结项') && s.outcome.includes('evt_aaaaaaaa'))
  assert.equal(s.checkpoints.length, 2)
  assert.equal(validateEventPre(s).length, 0)
})

test('merge paused 目标：目标保持 paused 且 pausedReason 非空、通过 validateEventPre', () => {
  const store = makeStore()
  store.events[0].status = 'paused'
  store.events[0].pausedReason = '等外部接口'
  const r = planMergeSplitExecutionPre({ operationId: 'merge_paused_tgt1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store, { now: 1700000700000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  const t = r.nextStore.events.find((e) => e.id === 'evt_aaaaaaaa')
  assert.equal(t.status, 'paused'); assert.equal(t.pausedReason, '等外部接口')
  assert.equal(validateEventPre(t).length, 0)
})

test('复制源带同值 checkpointId 时按 sha256 确定性重派避免目标内冲突（模拟原源间重复 ckpt id）', () => {
  const store = makeStore()
  // 构造 source 的 checkpointId 与 target 某条相同：但源本身内部不重复（合法源）
  store.events[1].checkpoints[0].checkpointId = store.events[0].checkpoints[0].checkpointId
  assert.deepEqual(validateEventPre(store.events[1]), [])
  const r = planMergeSplitExecutionPre({ operationId: 'merge_ckpt_dedup1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store, { now: 1700000700000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  const t = r.nextStore.events.find((e) => e.id === 'evt_aaaaaaaa')
  assert.equal(new Set(t.checkpoints.map((c) => c.checkpointId)).size, t.checkpoints.length)
  assert.equal(validateEventPre(t).length, 0)
})

console.log('[2] split 正向、守恒与幂等')
test('split 4 条检查点分 3 个子事件：索引守恒、子事件合法、sections 合并、源 closed 且保留全部原检查点、深冻结不变', () => {
  const store = makeStore()
  deepFreeze(store)
  const snap = JSON.stringify(store)
  const proposal = {
    operationId: 'split_op_000001', action: 'split', sourceEventId: 'evt_eeeeeeee',
    newEvents: [
      { name: '子任务一', summary: '负责 A 线', checkpointIndices: [2, 0], sections: { goal: '子目标A' } },
      { name: '子任务二', checkpointIndices: [1] },
      { name: '子任务三', checkpointIndices: [3] },
    ],
  }
  const v = validateMergeSplitProposalPre(proposal, store)
  assert.equal(v.ok, true, JSON.stringify(v))
  const r = planMergeSplitExecutionPre(proposal, store, { now: 1700000800000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.noop, false)
  assert.equal(JSON.stringify(store), snap, 'split 深冻结原 store 不得变异')

  assert.equal(r.nextStore.events.length, store.events.length + 3)
  const src = r.nextStore.events.find((e) => e.id === 'evt_eeeeeeee')
  assert.equal(src.status, 'closed'); assert.equal(src.pausedReason, null)
  for (let i = 0; i < 4; i++) assert.equal(src.checkpoints[i].text, '拆分块' + i)
  assert.equal(validateEventPre(src).length, 0)

  const children = r.nextStore.events.filter((e) => e.id !== src.id && e.checkpoints.some((c) => typeof c.idemKey === 'string' && c.idemKey.startsWith('split:split_op_000001:')))
  assert.equal(children.length, 3)
  const allAssigned = children.flatMap((c) => c.checkpoints.map((x) => x.text)).sort()
  assert.deepEqual(allAssigned, ['拆分块0', '拆分块1', '拆分块2', '拆分块3'])
  for (const ch of children) {
    assert.match(ch.id, /^evt_[0-9a-f]{8}$/)
    assert.ok(src.outcome.includes(ch.id), '源 outcome 必须包含新子事件 id ' + ch.id)
    assert.equal(ch.status, 'active'); assert.equal(ch.pausedReason, null); assert.equal(ch.outcome, null)
    assert.equal(validateEventPre(ch).length, 0, 'child bad=' + validateEventPre(ch).join(','))
    assert.equal(Object.keys(ch).length, 26)
  }
  assert.equal(children[0].sections.goal, '子目标A')
  assert.equal(children[0].sections.doing, '进行中', '未覆盖的 section 继承源值')
  assert.deepEqual(children[0].checkpoints.map((c) => c.text), ['拆分块2', '拆分块0'], '保持 proposal 指定顺序')
})

test('同 operationId 重放同一 split：noop:true 且不重复新建事件/不二次追加', () => {
  const store = makeStore()
  const proposal = { operationId: 'split_op_replay1', action: 'split', sourceEventId: 'evt_eeeeeeee', newEvents: [{ name: 'A', checkpointIndices: [0, 1] }, { name: 'B', checkpointIndices: [2, 3] }] }
  const r1 = planMergeSplitExecutionPre(proposal, store, { now: 1700000810000 })
  assert.equal(r1.ok, true, JSON.stringify(r1))
  const r2 = planMergeSplitExecutionPre(proposal, r1.nextStore, { now: 1700000999999 })
  assert.equal(r2.ok, true); assert.equal(r2.noop, true)
  assert.equal(r2.nextStore.events.length, r1.nextStore.events.length)
  assert.deepEqual(r2.nextStore, JSON.parse(JSON.stringify(r1.nextStore)))
  const r3 = planMergeSplitExecutionPre({ operationId: 'split_op_replay1', action: 'split', sourceEventId: 'evt_eeeeeeee' }, r1.nextStore)
  assert.equal(r3.ok, false); assert.equal(r3.noop, true, '缺少必需 newEvents 的重放必须拒绝')
  assert.ok(!Object.prototype.hasOwnProperty.call(r3, 'nextStore'))
})

test('同 operationId 改变 split checkpointIndices 不能误报 noop', () => {
  const store = makeStore()
  const proposal = { operationId: 'split_op_digest1', action: 'split', sourceEventId: 'evt_eeeeeeee', newEvents: [{ name: 'A', checkpointIndices: [0, 1] }, { name: 'B', checkpointIndices: [2, 3] }] }
  const first = planMergeSplitExecutionPre(proposal, store, { now: 1700000815000 })
  assert.equal(first.ok, true, JSON.stringify(first))
  const changed = { ...proposal, newEvents: [{ name: 'A', checkpointIndices: [0, 2] }, { name: 'B', checkpointIndices: [1, 3] }] }
  const replay = planMergeSplitExecutionPre(changed, first.nextStore)
  assert.equal(replay.ok, false); assert.equal(replay.noop, true)
  assert.ok(!Object.prototype.hasOwnProperty.call(replay, 'nextStore'))
})

console.log('[3] 负路径与 schema-validation-failed 整批拒绝')
const mergeBad = [
  ['target 不存在', { operationId: 'm_op_01', action: 'merge', targetEventId: 'evt_00000000', sourceEventIds: ['evt_bbbbbbbb'] }],
  ['target 为 closed', { operationId: 'm_op_02', action: 'merge', targetEventId: 'evt_dddddddd', sourceEventIds: ['evt_bbbbbbbb'] }],
  ['target 在 sourceEventIds 中', { operationId: 'm_op_03', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_aaaaaaaa'] }],
  ['sourceEventIds 重复', { operationId: 'm_op_04', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb', 'evt_bbbbbbbb'] }],
  ['sourceEventIds 为空数组', { operationId: 'm_op_05', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: [] }],
  ['source 不存在', { operationId: 'm_op_06', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_00000001'] }],
  ['缺 operationId', { action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }],
  ['operationId 含非法字符（点号/空格）', { operationId: 'bad op.id', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }],
  ['operationId 过短（<4字符）', { operationId: 'ab', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }],
  ['proposal 多未知字段', { operationId: 'm_op_07', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'], extra: 1 }],
]
for (const [label, prop] of mergeBad) {
  test('merge 负路径: ' + label + ' ⇒ ok:false 无 nextStore 且原 store 未变', () => {
    const store = makeStore()
    const before = JSON.stringify(store)
    deepFreeze(store)
    const v = validateMergeSplitProposalPre(prop, store)
    assert.equal(v.ok, false)
    const r = planMergeSplitExecutionPre(prop, store, { now: 1700000900000 })
    assert.equal(r.ok, false); assert.equal(r.noop, true)
    assert.ok(typeof r.code === 'string' && r.code.length > 0)
    assert.ok(typeof r.error === 'string' && r.error.length > 0)
    assert.ok(!Object.prototype.hasOwnProperty.call(r, 'nextStore'))
    assert.equal(JSON.stringify(store), before)
  })
}

const splitBase = { operationId: 'sp_op_0001', action: 'split', sourceEventId: 'evt_eeeeeeee' }
const splitBad = [
  ['索引遗漏（[0,1] 对 4 条）', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [0] }, { name: 'B', checkpointIndices: [1] }] }],
  ['指定案例 [0,0] 重复且遗漏（对 2 条源）', null], // 特殊构造
  ['索引越界（含 4）', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [0, 1, 4] }, { name: 'B', checkpointIndices: [2, 3] }] }],
  ['负数/非整数索引', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [-1, 0] }, { name: 'B', checkpointIndices: [1.5, 2, 3] }] }],
  ['跨子事件重复索引（0 同时给 A、B）', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [0, 1] }, { name: 'B', checkpointIndices: [0, 2, 3] }] }],
  ['newEvents 只有 1 项', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [0, 1, 2, 3] }] }],
  ['newEvents 某项 checkpointIndices 为空（空壳子事件）', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [] }, { name: 'B', checkpointIndices: [0, 1, 2, 3] }] }],
  ['source 已 closed', { ...splitBase, sourceEventId: 'evt_dddddddd', newEvents: [{ name: 'A', checkpointIndices: [0] }, { name: 'B', checkpointIndices: [0] }] }],
  ['source 不存在', { ...splitBase, sourceEventId: 'evt_00000009', newEvents: [{ name: 'A', checkpointIndices: [0] }, { name: 'B', checkpointIndices: [1] }] }],
  ['source checkpoints 为空', { ...splitBase, sourceEventId: 'evt_ffffffff', newEvents: [{ name: 'A', checkpointIndices: [0] }, { name: 'B', checkpointIndices: [1] }] }],
  ['name 为空或超长 >80', { ...splitBase, newEvents: [{ name: '   ', checkpointIndices: [0, 1] }, { name: 'x'.repeat(81), checkpointIndices: [2, 3] }] }],
  ['sections 含非法键', { ...splitBase, newEvents: [{ name: 'A', checkpointIndices: [0, 1], sections: { bad: 'x' } }, { name: 'B', checkpointIndices: [2, 3] }] }],
]
for (const [label, rawProp] of splitBad) {
  test('split 负路径: ' + label + ' ⇒ ok:false 无 nextStore 且原 store 未变', () => {
    const store = makeStore()
    let prop = rawProp
    if (prop === null) {
      store.events = store.events.filter((e) => e.id !== 'evt_eeeeeeee')
      store.events.push(makeEvent('evt_eeeeeeee', '仅2条源', ['s0', 's1']))
      prop = { operationId: 'sp_op_2idx', action: 'split', sourceEventId: 'evt_eeeeeeee', newEvents: [{ name: 'A', checkpointIndices: [0, 0] }, { name: 'B', checkpointIndices: [1] }] }
    }
    const before = JSON.stringify(store)
    deepFreeze(store)
    assert.equal(validateMergeSplitProposalPre(prop, store).ok, false)
    const r = planMergeSplitExecutionPre(prop, store, { now: 1700000900000 })
    assert.equal(r.ok, false); assert.equal(r.noop, true)
    assert.ok(!Object.prototype.hasOwnProperty.call(r, 'nextStore'))
    assert.equal(JSON.stringify(store), before)
  })
}

test('落盘前强校验拦截 touched 事件自带 schema 非法字段（不静默放过脏 touched 事件、不返回 nextStore）', () => {
  const store = makeStore()
  // sourceEventIds 中把一个源事件的 kind 改成非法枚举 'task'（validateEventPre 会报 bad-kind:task）
  store.events[1].kind = 'task'
  const before = JSON.stringify(store)
  const r = planMergeSplitExecutionPre({ operationId: 'm_dirty_src1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store, { now: 1700000950000 })
  assert.equal(r.ok, false, JSON.stringify(r))
  assert.equal(r.code, 'schema-validation-failed')
  assert.ok(!Object.prototype.hasOwnProperty.call(r, 'nextStore'))
  assert.equal(JSON.stringify(store), before)
})

test('未触碰的存量坏事件不被隐式篡改或阻断本次合法写入（与 event-store #535 语义一致），且深拷贝独立', () => {
  const store = makeStore()
  const legacyDirty = emptyEventPre('存量坏事件', { id: 'evt_12345678', now: 1700000000000 })
  legacyDirty.status = 'archived' // 故意构造历史脏状态，验证本次不触碰也不新增 archived
  store.events.push(legacyDirty)
  const untouchedBefore = JSON.stringify(store.events.find((e) => e.id === 'evt_12345678'))
  const r = planMergeSplitExecutionPre({ operationId: 'm_untouched_bad', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store, { now: 1700000960000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  const unT = r.nextStore.events.find((e) => e.id === 'evt_12345678')
  assert.equal(JSON.stringify(unT), untouchedBefore, '未触碰存量事件逐字不动')
  assert.notEqual(unT, store.events.find((e) => e.id === 'evt_12345678'), 'nextStore 必须是深拷贝而非共享引用')
  assert.equal(r.nextStore.events.filter((e) => e.status === 'archived').length, 1, '本次绝不新增 archived')
})

test('未触碰 v1 事件原样保留且 store 顶层 metadata 不丢；v1 target 被触及时才升级', () => {
  const store = makeStore()
  const legacyV1 = { id: 'evt_12345678', name: '未触碰 v1', status: 'active', createdAt: 1600000000000, updatedAt: 1600000000000 }
  store.events.push(legacyV1)
  store.appliedOps = { keep: { at: 123, operation: 'prior' } }
  store.extraMeta = { note: 'preserve top-level metadata', values: [1, 2, 3] }
  const legacyBefore = JSON.stringify(legacyV1)
  const r = planMergeSplitExecutionPre({ operationId: 'merge_v1_target_1', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, store, { now: 1700000965000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  const untouched = r.nextStore.events.find((e) => e.id === legacyV1.id)
  assert.equal(JSON.stringify(untouched), legacyBefore, '未触碰 v1 事件不得补字段或被拒绝')
  assert.notEqual(untouched, legacyV1)
  assert.deepEqual(r.nextStore.appliedOps, store.appliedOps)
  assert.deepEqual(r.nextStore.extraMeta, store.extraMeta)
  assert.equal(r.nextStore.schema, store.schema)
  assert.equal(r.nextStore.updatedAt, 1700000965000)
  assert.deepEqual(Object.keys(r.nextStore).sort(), Object.keys(store).sort(), 'nextStore 保留输入 store 的全部顶层字段')

  const touchedV1 = { id: 'evt_aaaaaaa1', name: '被触及 v1 目标', status: 'active', createdAt: 1600000000000, updatedAt: 1600000000000 }
  const store2 = { schema: EVENT_STORE_SCHEMA, updatedAt: 1600000000000, events: [touchedV1, makeEvent('evt_bbbbbbb1', '源', ['src cp'])], retained: { x: 1 } }
  const r2 = planMergeSplitExecutionPre({ operationId: 'merge_v1_target_2', action: 'merge', targetEventId: touchedV1.id, sourceEventIds: ['evt_bbbbbbb1'] }, store2, { now: 1700000966000 })
  assert.equal(r2.ok, true, JSON.stringify(r2))
  assert.equal(validateEventPre(r2.nextStore.events[0]).length, 0, '被触及 v1 target 由真实 upgrader 补齐后校验')
  assert.deepEqual(r2.nextStore.retained, store2.retained)
})

test('split 重放时若对应子事件已被外部移出 store ⇒ fail-closed 返回 operation-replay-orphan（不盲目 noop）', () => {
  const store = makeStore()
  const prop = { operationId: 'split_orphan_test', action: 'split', sourceEventId: 'evt_eeeeeeee', newEvents: [{ name: 'A', checkpointIndices: [0, 1] }, { name: 'B', checkpointIndices: [2, 3] }] }
  const r1 = planMergeSplitExecutionPre(prop, store, { now: 1700000820000 })
  assert.equal(r1.ok, true)
  const pruned = { ...r1.nextStore, events: r1.nextStore.events.filter((e) => !(typeof e.rationale === 'string' && e.rationale.includes('[split:split_orphan_test:'))) }
  const r2 = planMergeSplitExecutionPre(prop, pruned)
  assert.equal(r2.ok, false); assert.equal(r2.code, 'operation-replay-orphan'); assert.equal(r2.noop, true)
})

console.log('[4] 纯内存零磁盘副作用与外部显式落盘往返')
const base = makeStore()
const planned = planMergeSplitExecutionPre({ operationId: 'io_roundtrip_01', action: 'merge', targetEventId: 'evt_aaaaaaaa', sourceEventIds: ['evt_bbbbbbbb'] }, base, { now: 1700000970000 })
assert.equal(planned.ok, true)
const storeFile = path.join(sandbox, 'event-store.json')
assert.equal(existsSync(storeFile), false, '纯函数绝不自行写 event-store.json')
try {
  await writeStorePre(storeFile, planned.nextStore)
  const back = await readStorePre(storeFile)
  assert.equal(back.events.length, base.events.length)
  pass++; console.log('  PASS 模块本身零写盘（调用后 storeFile 不存在）；外部显式 writeStorePre 后 readStorePre 回读一致')
} catch (e) {
  fail++; console.log('  FAIL 外部显式落盘回读失败 -> ' + String(e && e.message || e))
}

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
try { rmSync(sandbox, { recursive: true, force: true }); rmSync(dshHome, { recursive: true, force: true }) } catch (_) {}
process.exit(fail > 0 ? 1 : 0)
