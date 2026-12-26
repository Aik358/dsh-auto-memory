#!/usr/bin/env node
// smoke-test-mpp-prompt-policy.mjs —— 直接 import 真实模块验证统一提示词政策（纯内存断言，零文件落盘、不碰真实记忆目录）。
import assert from 'node:assert/strict'
import {
  PROMPT_POLICY_MODES,
  normalizePromptPolicyModePre,
  POLICY_LINES_V2,
  buildWriteRulesTextPre,
  buildMemoryEventDescriptionPre,
  buildMemoryLogDescriptionPre,
} from '../../lib/memory-prompt-policy.js'

let pass = 0
let fail = 0
function ok(name, fn) {
  try {
    fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' => ' + (e && e.message ? e.message : String(e)))
  }
}

const FORBIDDEN = ['宁建勿挂', '原文载体仍是', '完成实质性工作后必须调用 memory_log']

ok('PROMPT_POLICY_MODES 为冻结的三模式数组', () => {
  assert.deepEqual([...PROMPT_POLICY_MODES], ['unified', 'compat', 'legacy'])
  assert.equal(Object.isFrozen(PROMPT_POLICY_MODES), true)
})

ok('POLICY_LINES_V2 为冻结的 5~7 条核心规则', () => {
  assert.equal(Array.isArray(POLICY_LINES_V2), true)
  assert.equal(Object.isFrozen(POLICY_LINES_V2), true)
  assert.ok(POLICY_LINES_V2.length >= 5 && POLICY_LINES_V2.length <= 7)
  for (const s of POLICY_LINES_V2) assert.equal(typeof s, 'string')
})

ok('normalizePromptPolicyModePre 对三合法值原样返回，未知值/空值回落 unified', () => {
  for (const m of PROMPT_POLICY_MODES) assert.equal(normalizePromptPolicyModePre(m), m)
  for (const bad of ['xxx', '', 'UNIFIED', null, undefined, 123, {}, []]) {
    assert.equal(normalizePromptPolicyModePre(bad), 'unified')
  }
})

ok('三模式 × 四 level 组合均不抛错且返回非空字符串', () => {
  for (const mode of PROMPT_POLICY_MODES) {
    for (const level of ['static', 'full', 'slim', 'tool']) {
      const t = buildWriteRulesTextPre({ mode, level })
      assert.equal(typeof t, 'string')
      assert.ok(t.trim().length > 0)
    }
    assert.equal(typeof buildMemoryEventDescriptionPre(mode), 'string')
    assert.ok(buildMemoryEventDescriptionPre(mode).length > 100)
    for (const fb of ['inbox', 'reject', 'legacy']) {
      assert.equal(typeof buildMemoryLogDescriptionPre(mode, fb), 'string')
      assert.ok(buildMemoryLogDescriptionPre(mode, fb).length > 100)
    }
  }
})

ok('unified 下 static/full/slim 均逐字包含 POLICY_LINES_V2 前三条核心句且不含禁用旧句', () => {
  const outputs = ['static', 'full', 'slim'].map((level) => buildWriteRulesTextPre({ mode: 'unified', level }))
  for (const text of outputs) {
    for (const line of POLICY_LINES_V2.slice(0, 3)) assert.ok(text.includes(line), '缺少核心句: ' + line.slice(0, 20))
    for (const bad of FORBIDDEN) assert.ok(!text.includes(bad), '不应包含禁用句: ' + bad)
    assert.ok(!text.includes('kind=handoff)') || text.includes('不写 memory_note(kind="handoff")'))
    assert.ok(!/必须.*sha256|必带溯源|必须.*quoteLine/.test(text), '不应强制要求手填溯源指纹')
  }
  // 详略确实不同，但核心 7 条全部一致在场
  assert.notEqual(outputs[0], outputs[1])
  assert.notEqual(outputs[0], outputs[2])
  assert.notEqual(outputs[1], outputs[2])
  assert.ok(outputs[1].length > outputs[0].length && outputs[0].length > outputs[2].length)
})

ok('unified 工具描述符合真实校验且不吹必须 sha256，也不含旧矛盾归属句', () => {
  const ev = buildMemoryEventDescriptionPre('unified')
  assert.ok(ev.includes('append-only'))
  assert.ok(/close[\s\S]*必须提供非空 outcome/.test(ev))
  assert.ok(/paused[\s\S]*必须提供非空 pausedReason/.test(ev))
  assert.ok(ev.includes('选填') && !ev.includes('必须 sha256'))
  for (const bad of FORBIDDEN) {
    assert.ok(!ev.includes(bad))
    assert.ok(!buildMemoryLogDescriptionPre('unified', 'inbox').includes(bad))
    assert.ok(!buildMemoryLogDescriptionPre('compat', 'inbox').includes(bad))
  }
})

ok('compat 保留 memory_log(eventId=...) 路径并去掉矛盾句', () => {
  for (const level of ['static', 'full', 'slim', 'tool']) {
    const t = buildWriteRulesTextPre({ mode: 'compat', level })
    assert.ok(t.includes('memory_log(note, eventId)'))
    for (const bad of FORBIDDEN) assert.ok(!t.includes(bad), 'compat 不应含: ' + bad)
  }
})

ok('legacy 返回旧版核心写入规则与工具文案', () => {
  const t = buildWriteRulesTextPre({ mode: 'legacy', level: 'static' })
  assert.ok(t.includes('完成实质性工作后立即调用 memory_log'))
  assert.ok(t.includes('memory_note(kind=handoff)'))
  assert.ok(t.includes('宁建勿挂'))
  assert.ok(buildMemoryLogDescriptionPre('legacy').includes('今日日志'))
})

ok('buildMemoryLogDescriptionPre 的 fallbackMode 三档描述各自准确且互不混淆', () => {
  const inbox = buildMemoryLogDescriptionPre('unified', 'inbox')
  const reject = buildMemoryLogDescriptionPre('unified', 'reject')
  const legacy = buildMemoryLogDescriptionPre('unified', 'legacy')
  // inbox：写未归属收件箱，不建事件、不写日志/日报文件
  assert.ok(inbox.includes('fallbackMode=inbox') && inbox.includes('未归属随记收件箱'))
  assert.ok(inbox.includes('不自动新建事件') && inbox.includes('不写日报/日志文件'))
  assert.ok(!inbox.includes('直接拒绝写入，不落盘任何文件'))
  // reject：拒绝写入、不落盘
  assert.ok(reject.includes('fallbackMode=reject') && reject.includes('直接拒绝写入') && reject.includes('不落盘任何文件'))
  assert.ok(!reject.includes('写入未归属随记收件箱'))
  // legacy：旧版日志归属兜底（标识+词袋、匹配不上新建、回执三态）
  assert.ok(legacy.includes('fallbackMode=legacy') && legacy.includes('旧版日志归属兜底'))
  assert.ok(legacy.includes('词袋') && legacy.includes('新建事件'))
  assert.ok(!legacy.includes('直接拒绝写入'))
  assert.notEqual(inbox, reject)
  assert.notEqual(inbox, legacy)
  assert.notEqual(reject, legacy)
  // 非法 fallbackMode 回落到默认 inbox 描述
  assert.equal(buildMemoryLogDescriptionPre('unified', 'bogus'), inbox)
})

console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
