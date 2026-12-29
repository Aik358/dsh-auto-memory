#!/usr/bin/env node
/** smoke-test-continuation-wake-guard.mjs —— 真实 import lib/continuation-wake-guard.js 的行为断言测试。 */
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import path from 'node:path'

process.env.DSH_HOME = 'D:/mv2-research-output/lead-d-work/test-dsh-home-' + process.pid
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'
process.env.TMPDIR = 'D:/mv2-research-output/tmp'

const TMP_ROOT = 'D:/mv2-research-output/tmp'
const LEAD_WORK = 'D:/mv2-research-output/lead-d-work'
mkdirSync(TMP_ROOT, { recursive: true })
mkdirSync(LEAD_WORK, { recursive: true })
const testHome = mkdtempSync(path.join(LEAD_WORK, 'test-dsh-home-'))
process.env.DSH_HOME = testHome

const mod = await import('../../lib/continuation-wake-guard.js')
const {
  RETIRED_WAKE_GUARD_MODES,
  LATE_WAKE_SOURCE_KINDS,
  normalizeRetiredWakeGuardModePre,
  planRetiredWakeNoticePre,
  createRetiredWakeGuardStatePre,
} = mod

let pass = 0, fail = 0
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  PASS - ' + name) }
  else { fail++; console.log('  FAIL - ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 300) : '')) }
}

try {
  console.log('[1] 常量与 mode 归一化')
  ok(JSON.stringify(LATE_WAKE_SOURCE_KINDS) === JSON.stringify(['subagent-settled', 'tool-jobs', 'schedule']), 'LATE_WAKE_SOURCE_KINDS 恰为 subagent-settled/tool-jobs/schedule', LATE_WAKE_SOURCE_KINDS)
  ok(!LATE_WAKE_SOURCE_KINDS.includes('agent-message'), 'agent-message 不在默认迟到唤醒来源中')
  ok(Array.isArray(RETIRED_WAKE_GUARD_MODES) && RETIRED_WAKE_GUARD_MODES.includes('off'), 'RETIRED_WAKE_GUARD_MODES 含 off')
  ok(normalizeRetiredWakeGuardModePre('off') === 'off', 'normalize off')
  ok(normalizeRetiredWakeGuardModePre('unknown') === 'targeted_once', '未知 mode 回落 targeted_once')
  ok(normalizeRetiredWakeGuardModePre(null) === 'targeted_once' && normalizeRetiredWakeGuardModePre(Symbol('m')) === 'targeted_once', 'null/Symbol mode 归一化不抛错')

  const baseRecord = { from: 'sess-old-1', to: 'sess-successor-9', status: 'done', at: 1700000000000, eventId: 'evt_ab12cd34' }

  console.log('[2] 普通 user 与 agent-message 不触发')
  for (const kind of ['user', 'agent-message', 'auto-memory', '']) {
    const r = planRetiredWakeNoticePre({ mode: 'targeted_once', record: baseRecord, messages: [{ role: 'user', source: { kind }, content: 'hello' }] })
    ok(r && r.emit === false, 'source.kind=' + JSON.stringify(kind) + ' 不触发', r)
  }
  const mixedUserAgent = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'user' }, content: 'u' }, { source: { kind: 'agent-message' }, content: 'a' }] })
  ok(mixedUserAgent.emit === false, 'user + agent-message 混合批次仍不触发')

  console.log('[3] 三种默认来源触发且文案带 successor/to + eventId')
  for (const kind of ['subagent-settled', 'tool-jobs', 'schedule']) {
    const r = planRetiredWakeNoticePre({ mode: 'targeted_once', record: baseRecord, messages: [{ role: 'user', source: { kind }, content: 'late result for ' + kind }] })
    ok(r.emit === true && typeof r.signature === 'string' && r.signature.length > 0, kind + ' 触发 emit=true 且带 signature')
    ok(r.text.includes('evt_ab12cd34') && r.text.includes('eventId'), kind + ' 文案带 eventId 与事件 ID')
    ok((r.text.includes('successor/to') || /to[=:：]/.test(r.text)) && r.text.includes('sess-successor-9'), kind + ' 文案带 successor/to 与后继会话 ID', r.text.slice(0, 160))
  }
  const defaultModeR = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: 'job done' }] }] })
  ok(defaultModeR.emit === true, '省略 mode 时默认 targeted_once 触发（content 数组块兼容）')

  console.log('[4] off 模式不触发')
  const offR = planRetiredWakeNoticePre({ mode: 'off', record: baseRecord, messages: [{ source: { kind: 'subagent-settled' }, content: 'done' }] })
  ok(offR.emit === false, 'mode=off 即使迟到来源也不触发')

  console.log('[5] 计划不消费、duplicate 去重与消费分离')
  const guardSt = createRetiredWakeGuardStatePre()
  const agent1 = { id: 'agent-1' }
  const seen1 = guardSt.seenSetFor(agent1)
  ok(seen1 && typeof seen1.has === 'function' && typeof seen1.add === 'function', 'seenSetFor 返回具备 has/add 的集合')
  ok(seen1 === guardSt.seenSetFor(agent1), '同一 agent 复用同一 seenSet')
  const t0 = 1700001000000
  const dupInput = { mode: 'targeted_once', record: baseRecord, messages: [{ source: { kind: 'subagent-settled' }, content: 'child result A' }], seenSet: seen1, now: t0 }
  const p1 = planRetiredWakeNoticePre(dupInput)
  const p1Again = planRetiredWakeNoticePre(dupInput)
  ok(p1.emit === true && p1Again.emit === true && seen1.size === 0, '计划纯计算不消费：未 add 前重复 plan 仍放行且集合为空')
  // 模拟 index.js：notice 构造并追加成功后才 seenSet.add(signature)
  seen1.add(p1.signature)
  const pDup = planRetiredWakeNoticePre({ ...dupInput, now: t0 + 1000 })
  ok(pDup.emit === false && pDup.reason === 'duplicate', 'add 后相同 signature 返回 emit:false, reason:duplicate', pDup)
  const pOther = planRetiredWakeNoticePre({ ...dupInput, messages: [{ source: { kind: 'subagent-settled' }, content: 'child result B' }], now: t0 + 2000 })
  ok(pOther.emit === true && pOther.signature !== p1.signature, '不同内容产生不同 signature 不被误判 duplicate')

  console.log('[6] 60 分钟滑窗每 agent 最多 4 次，第 5 次 rate-limited，窗口后恢复')
  const stRate = createRetiredWakeGuardStatePre()
  const agentR = { id: 'rate-agent' }
  const agentOther = { id: 'other-agent' }
  const seenR = stRate.seenSetFor(agentR)
  const seenOther = stRate.seenSetFor(agentOther)
  const baseT = 1700010000000
  const offsets = [0, 10 * 60_000, 20 * 60_000, 30 * 60_000]
  for (let i = 0; i < offsets.length; i++) {
    const tCur = baseT + offsets[i]
    const pr = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'schedule' }, content: 'cron tick ' + i }], seenSet: seenR, now: tCur })
    if (pr.emit) seenR.add(pr.signature, tCur)
    ok(pr.emit === true, '滑窗内第 ' + (i + 1) + ' 次提醒放行')
  }
  ok(seenR.size === 4, '仅放行消费后才写入 4 条 admission（计划函数本身未多写）', seenR.size)
  const fifth = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'schedule' }, content: 'cron tick 4' }], seenSet: seenR, now: baseT + 40 * 60_000 })
  ok(fifth.emit === false && fifth.reason === 'rate-limited', '60 分钟内第 5 次新提醒被限流 reason=rate-limited', fifth)
  const dupWhileLimited = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'schedule' }, content: 'cron tick 0' }], seenSet: seenR, now: baseT + 40 * 60_000 })
  ok(dupWhileLimited.emit === false && dupWhileLimited.reason === 'duplicate', '限流期间重复旧 signature 仍优先报 duplicate')
  const otherAgentP = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'schedule' }, content: 'cron tick 4' }], seenSet: seenOther, now: baseT + 40 * 60_000 })
  ok(otherAgentP.emit === true, '限流按 agent 隔离，其它 agent 不受影响')
  // t = 60m + 1s：第一笔（t=0）已出窗（剩 3 笔 active），第 4 个新提醒放行；再一个立即 rate-limited
  const slideT1 = baseT + 60 * 60_000 + 1000
  const afterSlide1 = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: 'job after window 1' }], seenSet: seenR, now: slideT1 })
  ok(afterSlide1.emit === true, '最早一笔滑出 60 分钟窗口后恢复放行（剩余 3 笔）', afterSlide1)
  seenR.add(afterSlide1.signature, slideT1)
  const slideBlocked = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: 'job after window 2' }], seenSet: seenR, now: slideT1 + 1000 })
  ok(slideBlocked.emit === false && slideBlocked.reason === 'rate-limited', '滑窗内重新占满 4 笔后立即恢复限流', slideBlocked)
  // 兼容 index.js 单参数 add(signature)（墙钟）路径：不传 now 时 4 次放行、第 5 次 rate-limited
  const realSeen = stRate.seenSetFor({ id: 'wall-clock-agent' })
  for (let i = 0; i < 4; i++) {
    const pr = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: 'wall clock job ' + i }], seenSet: realSeen })
    if (pr.emit) realSeen.add(pr.signature)
  }
  const wall5 = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: 'wall clock job 4' }], seenSet: realSeen })
  ok(wall5.emit === false && wall5.reason === 'rate-limited', 'index.js 原生调用形态（plan 不传 now + seen.add(sig)）第 5 次同样 rate-limited', wall5)
  // 全部滑出窗口后（t = 30m 那笔之后 60m）完全恢复
  const allExpiredT = baseT + 30 * 60_000 + 60 * 60_000 + 2000
  const allRecovered = planRetiredWakeNoticePre({ record: baseRecord, messages: [{ source: { kind: 'tool-jobs' }, content: 'job all expired' }], seenSet: seenR, now: () => allExpiredT })
  ok(allRecovered.emit === true, '全部 admission 过窗后完全恢复（now 支持函数形式）')
  ok(guardSt.seenSetFor(null) === null && guardSt.seenSetFor(123) === null, 'seenSetFor 对 null/原始值安全返回 null')

  console.log('[7] 畸形输入与抛错 accessor 绝不抛出')
  const throwingProxy = new Proxy({}, { get() { throw new Error('getter boom') }, has() { throw new Error('has boom') } })
  const malformedInputs = [
    undefined, null, 42, 'str', true, [], Symbol('bad'), throwingProxy,
    { mode: 'targeted_once' },
    { record: null, messages: null },
    { record: { from: 'a' }, messages: [{ source: { kind: 'schedule' } }] },
    { record: { from: 'a', to: 'b' }, messages: 'not-array' },
    { record: { from: 'a', to: 'b' }, messages: [null, undefined, 7, {}, { source: null }, { source: { get kind() { throw new Error('kind boom') } } }, { source: { kind: 'schedule' }, get content() { throw new Error('content boom') } }] },
    { record: { get from() { throw new Error('from boom') } }, messages: [] },
    { record: { from: 'a', to: 'b', at: Symbol('at'), eventId: { toString() { throw new Error('ev boom') } } }, messages: [{ source: { kind: 'schedule' }, content: 'x' }], seenSet: { has() { throw new Error('seen boom') } } },
    { record: baseRecord, messages: [{ source: { kind: 'schedule' }, content: 'ok' }], seenSet: throwingProxy, now: NaN },
  ]
  let allNoThrow = true
  for (const mIn of malformedInputs) {
    try {
      const r = planRetiredWakeNoticePre(mIn)
      if (!r || typeof r.emit !== 'boolean') allNoThrow = false
    } catch (e) {
      allNoThrow = false
      console.log('    threw:', String(e && e.message || e))
    }
  }
  ok(allNoThrow, '全部畸形输入/抛错 getter/Proxy 下 planRetiredWakeNoticePre 均不抛错且返回合法结构')
  ok(normalizeRetiredWakeGuardModePre(throwingProxy) === 'targeted_once', 'normalize 对 Proxy 抛错对象不抛错')
} finally {
  try { rmSync(testHome, { recursive: true, force: true }) } catch (_) {}
}

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) process.exitCode = 1
