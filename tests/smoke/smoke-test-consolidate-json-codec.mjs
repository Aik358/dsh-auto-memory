#!/usr/bin/env node
/**
 * smoke-test-consolidate-json-codec.mjs —— consolidate 严格 JSON 编解码模块行为验收。
 * 真 import → 真构造入参 → 真调用函数 → 断言返回值与输入不变异。
 */
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  CONSOLIDATE_OUTPUT_SCHEMA_DOC,
  parseAndValidateConsolidateOutputPre,
  buildConsolidateFormatRepairPromptPre,
} from '../../lib/consolidate-json-codec.js'

// 显式把 DSH_HOME 指向 D 盘专属测试子目录（测试结束后清理该子目录），绝不写 C 盘。
const baseWork = 'D:/mv2-research-output/lead-c-work'
const tmpRoot = 'D:/mv2-research-output/tmp'
mkdirSync(tmpRoot, { recursive: true })
const dshHome = path.join(baseWork, 'dsh-home', 'codec-test-' + process.pid)
mkdirSync(dshHome, { recursive: true })
process.env.DSH_HOME = dshHome
process.env.TEMP = tmpRoot
process.env.TMP = tmpRoot
process.env.TMPDIR = tmpRoot

let pass = 0, fail = 0
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + String(e && e.message || e)) }
}

const ids = ['evt_11111111', 'evt_22222222']

console.log('[1] 正向合法用例')
test('4 种 kind 合法组合 + text trim 规范化 + 深拷贝隔离', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [
    { kind: 'event_progress', eventId: ids[0], text: '  完成了 A 模块修复  ', idemKey: 'k1', sections: { doing: '已完成', next: '写测试' } },
    { kind: 'inbox', text: ' 一条未归属随记 ', reason: '不确定事件' },
    { kind: 'project_note', text: ' 项目约定：统一 LF ', supersedes: ['old-1'] },
    { kind: 'user_rule_candidate', text: ' 用户规则候选：不写 C 盘 ' },
  ] })
  const r = parseAndValidateConsolidateOutputPre(raw, { validEventIds: new Set(ids) })
  assert.equal(r.ok, true)
  assert.deepEqual(r.errors, [])
  assert.equal(r.canRetryFormat, false)
  assert.equal(r.items.length, 4)
  assert.equal(r.items[0].text, '完成了 A 模块修复')
  assert.deepEqual(r.items[0].sections, { doing: '已完成', next: '写测试' })
  assert.deepEqual(Object.keys(r.items[1]).sort(), ['kind', 'reason', 'text'])
  assert.deepEqual(Object.keys(r.items[2]).sort(), ['kind', 'supersedes', 'text'])
  assert.deepEqual(Object.keys(r.items[3]).sort(), ['kind', 'text'])
  r.items[2].supersedes.push('mutate')
  const r2 = parseAndValidateConsolidateOutputPre(raw, { validEventIds: ids })
  assert.deepEqual(r2.items[2].supersedes, ['old-1'])
})
test('空 items 数组是合法空结果', () => {
  const r = parseAndValidateConsolidateOutputPre('{"schemaVersion":1,"items":[]}')
  assert.equal(r.ok, true); assert.deepEqual(r.items, []); assert.deepEqual(r.errors, [])
})
test('```json 围栏包裹 + 前后空白', () => {
  const raw = '  \n\n```json\n{"schemaVersion":1,"items":[{"kind":"inbox","text":"hi"}]}\n``` \n '
  const r = parseAndValidateConsolidateOutputPre(raw)
  assert.equal(r.ok, true); assert.equal(r.items[0].text, 'hi')
})
test('无语言标记 ``` 围栏与首尾散文包裹也能提取 JSON 外壳', () => {
  const a = parseAndValidateConsolidateOutputPre('```\n{"schemaVersion":1,"items":[]}\n```')
  const b = parseAndValidateConsolidateOutputPre('以下是结果：{"schemaVersion":1,"items":[{"kind":"inbox","text":"x"}]} 完毕。')
  assert.equal(a.ok, true); assert.equal(b.ok, true); assert.equal(b.items[0].text, 'x')
})
test('CONSOLIDATE_OUTPUT_SCHEMA_DOC 长度 <=1200 且含 4 种 kind 与 schemaVersion', () => {
  assert.ok(typeof CONSOLIDATE_OUTPUT_SCHEMA_DOC === 'string')
  assert.ok(CONSOLIDATE_OUTPUT_SCHEMA_DOC.length <= 1200, 'doc length=' + CONSOLIDATE_OUTPUT_SCHEMA_DOC.length)
  for (const k of ['event_progress', 'inbox', 'project_note', 'user_rule_candidate', 'schemaVersion', '1']) {
    assert.ok(CONSOLIDATE_OUTPUT_SCHEMA_DOC.includes(k), 'doc missing ' + k)
  }
})

console.log('[2] 负路径与 canRetryFormat 判定')
const badCases = [
  ['空字符串 / 非字符串 / 纯散文', ['', '   ', null, 42, '没有任何 JSON'], true],
  ['坏 JSON（括号未闭合 / 尾逗号）', ['{"schemaVersion":1,"items":[', '{"schemaVersion":1,"items":[],}'], true],
  ['schemaVersion=2 或字符串 "1"', [JSON.stringify({ schemaVersion: 2, items: [] }), JSON.stringify({ schemaVersion: '1', items: [] })], true],
  ['顶层多未知字段', [JSON.stringify({ schemaVersion: 1, items: [], status: 'ok' })], true],
  ['顶层缺 items 或 items 非数组', [JSON.stringify({ schemaVersion: 1 }), JSON.stringify({ schemaVersion: 1, items: {} })], true],
  ['item 多未知字段', [JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: 'a', extra: 1 }] })], true],
  ['缺 text / 空 text / 纯空白 text / 非字符串 text', [
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '   ' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: 123 }] }),
  ], true],
  ['缺 kind / sections 非法（未知段、非对象、非字符串值）', [
    JSON.stringify({ schemaVersion: 1, items: [{ text: 'a' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: ids[0], text: 'a', sections: { bad: 'x' } }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: ids[0], text: 'a', sections: [] }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: ids[0], text: 'a', sections: { doing: 1 } }] }),
  ], true],
  ['可选字段类型错（idemKey/reason/supersedes）', [
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: ids[0], text: 'a', idemKey: 9 }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: 'a', reason: [] }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'project_note', text: 'a', supersedes: [1] }] }),
  ], true],
  ['未知 kind（业务错误 ⇒ 不可重试）', [JSON.stringify({ schemaVersion: 1, items: [{ kind: 'archived_event', text: 'a' }] }), JSON.stringify({ schemaVersion: 1, items: [{ kind: 'note', text: 'a' }] })], false],
  ['越权 eventId（不在 validEventIds 白名单 ⇒ 不可重试）', [JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: 'evt_99999999', text: 'x' }] })], false],
  ['eventId 为空或非字符串（业务/权限 ⇒ 不可重试）', [
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: '', text: 'x' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: 123, text: 'x' }] }),
    JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', text: 'x' }] }),
  ], false],
]
for (const [label, raws, expectedRetry] of badCases) {
  test(label + ' ⇒ 整批 Reject items=[] 且 canRetryFormat=' + expectedRetry, () => {
    for (const raw of raws) {
      const r = parseAndValidateConsolidateOutputPre(raw, { validEventIds: ids })
      assert.equal(r.ok, false, 'should fail for ' + String(raw))
      assert.deepEqual(r.items, [])
      assert.ok(Array.isArray(r.errors) && r.errors.length > 0)
      assert.equal(r.canRetryFormat, expectedRetry, 'canRetryFormat mismatch for ' + String(raw) + ' errors=' + JSON.stringify(r.errors))
    }
  })
}

test('maxItems 超限 ⇒ 拒绝且 canRetryFormat=true', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '1' }, { kind: 'inbox', text: '2' }, { kind: 'inbox', text: '3' }] })
  const r = parseAndValidateConsolidateOutputPre(raw, { maxItems: 2 })
  assert.equal(r.ok, false); assert.deepEqual(r.items, []); assert.equal(r.canRetryFormat, true)
})
test('maxTextChars 超限 ⇒ 拒绝且 canRetryFormat=true', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: 'x'.repeat(21) }] })
  const r = parseAndValidateConsolidateOutputPre(raw, { maxTextChars: 20 })
  assert.equal(r.ok, false); assert.deepEqual(r.items, []); assert.equal(r.canRetryFormat, true)
})
test('allowEventProgress:false 拦截 event_progress（即便 eventId 合法）⇒ canRetryFormat=false', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [{ kind: 'event_progress', eventId: ids[0], text: 'ok' }] })
  const r = parseAndValidateConsolidateOutputPre(raw, { allowEventProgress: false, validEventIds: ids })
  assert.equal(r.ok, false); assert.deepEqual(r.items, []); assert.equal(r.canRetryFormat, false)
})
test('部分通过防御：一项合法 inbox + 一项越权 event_progress ⇒ items 仍为空', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [
    { kind: 'inbox', text: '合法随记' },
    { kind: 'event_progress', eventId: 'evt_deadbeef', text: '越权' },
  ] })
  const r = parseAndValidateConsolidateOutputPre(raw, { validEventIds: ids })
  assert.equal(r.ok, false); assert.deepEqual(r.items, []); assert.equal(r.canRetryFormat, false)
})
test('混合错误：一格式错（空 text）+ 一越权错（eventId 不在白名单）⇒ items=[] 且 canRetryFormat=false', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [
    { kind: 'inbox', text: '' },
    { kind: 'event_progress', eventId: 'evt_00000000', text: 'x' },
  ] })
  const r = parseAndValidateConsolidateOutputPre(raw, { validEventIds: ids })
  assert.equal(r.ok, false); assert.deepEqual(r.items, []); assert.equal(r.canRetryFormat, false)
  assert.ok(r.errors.length >= 2)
})
test('混合错误：未知 kind + 格式错 ⇒ canRetryFormat=false', () => {
  const raw = JSON.stringify({ schemaVersion: 1, items: [{ kind: 'weird', text: 'a' }, { kind: 'inbox', text: '' }] })
  const r = parseAndValidateConsolidateOutputPre(raw)
  assert.equal(r.ok, false); assert.equal(r.canRetryFormat, false)
})

console.log('[3] 格式修正指令构造')
test('包含错误文本与 schemaVersion 提示', () => {
  const s = buildConsolidateFormatRepairPromptPre(['items[0].text 为空字符串'])
  assert.ok(s.includes('items[0].text 为空字符串'))
  assert.ok(s.includes('schemaVersion'))
  assert.ok(s.includes('event_progress') && s.includes('inbox') && s.includes('project_note') && s.includes('user_rule_candidate'))
  assert.ok(s.includes('eventId') && s.includes('JSON'))
  assert.ok(s.length <= 1000)
})
test('容错非数组/空数组入参不抛错且 <=1000 字', () => {
  for (const bad of [undefined, null, [], {}, 123, '单字符串错误']) {
    const s = buildConsolidateFormatRepairPromptPre(bad)
    assert.ok(typeof s === 'string' && s.length > 0 && s.length <= 1000)
    assert.ok(s.includes('schemaVersion') && s.includes('eventId'))
  }
})
test('超多超长 errors 时总长 <=1000 且完整保留 eventId/JSON/schemaVersion 硬要求不被截断', () => {
  const errs = Array.from({ length: 100 }, (_, i) => '超长错误' + i + ':' + 'x'.repeat(500))
  const s = buildConsolidateFormatRepairPromptPre(errs)
  assert.ok(s.length <= 1000, 'len=' + s.length)
  assert.ok(s.includes('超长错误0'))
  assert.ok(s.includes('schemaVersion') && s.includes('eventId') && s.includes('JSON'))
  assert.ok(s.includes('严禁编造或猜测 eventId'))
})

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
try { (await import('node:fs')).rmSync(dshHome, { recursive: true, force: true }) } catch (_) {}
process.exit(fail > 0 ? 1 : 0)
