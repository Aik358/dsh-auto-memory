#!/usr/bin/env node
// smoke-test-mpp-full-contract.mjs —— Memory V2 Prompt SSOT 完整契约（正/负路径 + 边界回落 + 纯函数不变量）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PROMPT_POLICY_MODES,
  normalizePromptPolicyModePre,
  POLICY_LINES_V2,
  buildWriteRulesTextPre,
  buildMemoryEventDescriptionPre,
  buildMemoryLogDescriptionPre,
  buildMemoryNoteDescriptionPre,
  buildRuntimeFrameRulesPre,
  buildWatermarkAdvisoryBodyPre,
  buildPlanUpdateRequestBodyPre,
  buildToolCompletenessFooterPre,
} from '../../lib/memory-prompt-policy.js'

const FORBIDDEN = ['宁建勿挂', '原文载体仍是', '完成实质性工作后必须调用 memory_log']

// 显式把 DSH_HOME 与临时目录钉到 D 盘临时测试子目录，结束时只清理自己创建的子目录。
const TMP_BASE = 'D:/mv2-research-output/tmp'
fs.mkdirSync(TMP_BASE, { recursive: true })
const prevDshHome = process.env.DSH_HOME
const prevTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
const testHome = fs.mkdtempSync(path.join(TMP_BASE, 'mpp-full-contract-'))
assert.ok(path.resolve(testHome).toLowerCase().startsWith('d:'), '测试临时目录必须位于 D 盘')
process.env.DSH_HOME = testHome
process.env.TEMP = testHome
process.env.TMP = testHome
process.env.TMPDIR = testHome
const fileURLPath = path.dirname(fileURLToPath(import.meta.url))
assert.ok(fs.existsSync(path.join(fileURLPath, '..', '..', 'lib', 'memory-prompt-policy.js')), '模块文件存在')

let pass = 0
let fail = 0
const failures = []
function ok(name, fn) {
  try {
    fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    failures.push({ name, message: e && e.message ? e.message : String(e) })
    console.log('  FAIL ' + name + ' => ' + (e && e.message ? e.message : String(e)))
  }
}
function assertNoForbidden(text) {
  for (const bad of FORBIDDEN) assert.ok(!text.includes(bad), '不应包含禁用串: ' + bad)
}

try {
  ok('模块导出齐全：全部提示策略构造器均可真调用', () => {
    for (const fn of [normalizePromptPolicyModePre, buildWriteRulesTextPre, buildMemoryEventDescriptionPre, buildMemoryLogDescriptionPre, buildMemoryNoteDescriptionPre, buildRuntimeFrameRulesPre, buildWatermarkAdvisoryBodyPre, buildPlanUpdateRequestBodyPre, buildToolCompletenessFooterPre]) {
      assert.equal(typeof fn, 'function')
    }
    assert.deepEqual([...PROMPT_POLICY_MODES], ['unified', 'compat', 'legacy'])
    assert.equal(Object.isFrozen(PROMPT_POLICY_MODES), true)
    assert.equal(DSH_HOME_OK(), true)
    function DSH_HOME_OK() { return path.resolve(process.env.DSH_HOME).toLowerCase().startsWith('d:') }
  })

  ok('POLICY_LINES_V2 恰好 7 条非空字符串、冻结且拒绝修改（负路径）', () => {
    assert.equal(Object.isFrozen(POLICY_LINES_V2), true)
    assert.equal(POLICY_LINES_V2.length, 7)
    for (const s of POLICY_LINES_V2) { assert.equal(typeof s, 'string'); assert.ok(s.length > 10) }
    assert.throws(() => { POLICY_LINES_V2[0] = 'mutated' }, TypeError)
    assert.throws(() => { POLICY_LINES_V2.push('x') }, TypeError)
  })

  ok('buildWriteRulesTextPre legacy 分支保持原行为且不受 level/fallbackMode/projectionMode 影响', () => {
    const base = buildWriteRulesTextPre({ mode: 'legacy', level: 'static' })
    assert.ok(base.includes('完成实质性工作后立即调用 memory_log'))
    assert.ok(base.includes('memory_note(kind=handoff)'))
    assert.ok(base.includes('宁建勿挂'))
    for (const level of ['full', 'slim', 'tool', 'bogus']) {
      assert.equal(buildWriteRulesTextPre({ mode: 'legacy', level, fallbackMode: 'reject', projectionMode: 'event_views' }), base)
    }
  })

  ok('unified/compat 在 static/full/slim 均含前三条核心句（实际全 7 条）、满足 full>static>slim 且无禁用串', () => {
    for (const mode of ['unified', 'compat']) {
      const texts = ['static', 'full', 'slim'].map((level) => buildWriteRulesTextPre({ mode, level }))
      const [st, fu, sl] = texts
      for (const t of texts) {
        for (const line of POLICY_LINES_V2.slice(0, 3)) assert.ok(t.includes(line), '缺前三条核心句')
        for (const line of POLICY_LINES_V2) assert.ok(t.includes(line), '缺核心句')
        assertNoForbidden(t)
        assert.ok(!t.includes('kind=handoff)'), '不得含裸 kind=handoff)')
        assert.ok(!/必须.*sha256|必带溯源|必须.*quoteLine/.test(t), '不得强制 sha256/溯源')
      }
      assert.ok(fu.length > st.length && st.length > sl.length, mode + ' 长度不满足 full>static>slim: ' + [fu.length, st.length, sl.length].join('>'))
      assert.notEqual(st, fu); assert.notEqual(st, sl); assert.notEqual(fu, sl)
    }
  })

  ok('slim 保留核心骨架（归属查、Inbox 查/认领、不手写账本/PLAN、感知时机、fallbackMode 去向）', () => {
    for (const mode of ['unified', 'compat']) {
      const sl = buildWriteRulesTextPre({ mode, level: 'slim' })
      for (const sub of ['memory_recall(scope="events")', 'memory_recall(scope="inbox"', 'inboxRecordId', 'memoryWriteFallbackMode', 'inbox', 'reject', '手写账本', '四类感知', '纯读取', '纯等待', '重复确认', 'outcome']) {
        assert.ok(sl.includes(sub), 'slim 缺少: ' + sub)
      }
    }
  })

  ok('full/static 完整展开归属闭环、事件四段与 close 规则、legacy_files 分流与项目笔记规则', () => {
    for (const mode of ['unified', 'compat']) {
      const fu = buildWriteRulesTextPre({ mode, level: 'full' })
      for (const sub of ['memory_recall(scope="events", query=', 'query=""', 'inboxRecordId="rec_xxx"', 'memory_recall(scope="inbox"', 'expand="rec_xxx"', '语义候选', 'pausedReason', 'close', 'outcome', 'goal', 'doing', 'deadend', 'next', 'legacy_files', 'maintenanceTopic', 'expectedRevision', 'memory_note(kind="note", action="append")', 'memory_rules']) {
        assert.ok(fu.includes(sub), 'full 缺少: ' + sub)
      }
      const st = buildWriteRulesTextPre({ mode, level: 'static' })
      for (const sub of ['sections=', 'memory_recall(scope="inbox"', 'supersedes', 'op="list"']) assert.ok(st.includes(sub), 'static 缺少: ' + sub)
    }
  })

  ok('compat 保留 memory_log(note, eventId) 路径且不含禁用词（负路径：非 legacy 绝不出现 legacy 特有禁句）', () => {
    for (const level of ['static', 'full', 'slim', 'tool']) {
      const t = buildWriteRulesTextPre({ mode: 'compat', level })
      assert.ok(t.includes('memory_log(note, eventId)'))
      assertNoForbidden(t)
    }
  })

  ok('buildWriteRulesTextPre 对非法 mode/level/非对象入参安全回落且不抛异常（含 Symbol 值）', () => {
    const uSlim = buildWriteRulesTextPre({ mode: 'unified', level: 'slim' })
    const uStatic = buildWriteRulesTextPre({ mode: 'unified', level: 'static' })
    assert.equal(buildWriteRulesTextPre({ mode: 'bogus', level: 'slim' }), uSlim)
    assert.equal(buildWriteRulesTextPre({ mode: Symbol('x'), level: 'slim' }), uSlim)
    assert.equal(buildWriteRulesTextPre({ mode: 'unified', level: 'bogus' }), uStatic)
    assert.equal(buildWriteRulesTextPre({ mode: 'unified', level: Symbol('l') }), uStatic)
    for (const lvl of ['slim', 'static', 'full']) {
      const t = buildWriteRulesTextPre({ mode: 'unified', level: lvl, projectionMode: 'legacy_files', fallbackMode: 'reject' })
      assert.ok(t.includes('projectionMode="legacy_files"') && t.includes('memoryWriteFallbackMode=reject'), '显式 legacy_files/reject 应在输出体现')
      assert.ok(t.includes('R4 关闭时按旧账本契约追加'), 'legacy_files 不能把 R4 当必经路径')
      assert.ok(!t.includes('日报/账本/白板由事件自动投影'), 'legacy_files 不得宣称自动投影')
      assert.ok(!t.includes('· 精简底线：不写'), '非投影档不能套用无条件禁写')
      assertNoForbidden(t)
    }
    for (const bad of [undefined, null, 0, 'unified', 123, true, Symbol('o'), []]) {
      const out = buildWriteRulesTextPre(bad)
      assert.equal(typeof out, 'string')
      assert.ok(out.length > 0)
    }
  })

  ok('buildMemoryLogDescriptionPre legacy 默认与 undefined 含今日日志且与显式 legacy 一致', () => {
    const a = buildMemoryLogDescriptionPre('legacy')
    const b = buildMemoryLogDescriptionPre('legacy', undefined)
    const c = buildMemoryLogDescriptionPre('legacy', 'legacy')
    assert.equal(a, b); assert.equal(a, c)
    for (const sub of ['今日日志', 'append-only', 'dryRun=true', 'eventId']) assert.ok(a.includes(sub), 'legacy log 缺: ' + sub)
  })

  ok('buildMemoryLogDescriptionPre 三档描述精确区分、保留 R4/不要编造 与 mpp 107-126 断言短语', () => {
    for (const mode of ['unified', 'compat']) {
      const inbox = buildMemoryLogDescriptionPre(mode, 'inbox')
      const reject = buildMemoryLogDescriptionPre(mode, 'reject')
      const legacy = buildMemoryLogDescriptionPre(mode, 'legacy')
      assert.ok(inbox.includes('fallbackMode=inbox') && inbox.includes('未归属随记收件箱'))
      assert.ok(inbox.includes('不自动新建事件') && inbox.includes('不写日报/日志文件'))
      assert.ok(!inbox.includes('直接拒绝写入，不落盘任何文件'))
      assert.ok(inbox.includes('语义候选') && inbox.includes('inboxRecordId') && inbox.includes('不要重调 memory_log'))
      assert.ok(reject.includes('fallbackMode=reject') && reject.includes('直接拒绝写入') && reject.includes('不落盘任何文件'))
      assert.ok(!reject.includes('写入未归属随记收件箱'))
      assert.ok(legacy.includes('fallbackMode=legacy') && legacy.includes('旧版日志归属兜底'))
      assert.ok(legacy.includes('词袋') && legacy.includes('新建事件') && !legacy.includes('直接拒绝写入'))
      assert.notEqual(inbox, reject); assert.notEqual(inbox, legacy); assert.notEqual(reject, legacy)
      for (const d of [inbox, reject, legacy]) {
        assert.ok(d.length > 100)
        assert.ok(d.includes('R4 开启时维护文档有两种写法'))
        assert.ok(d.includes('不要编造'))
        assert.ok(d.includes('dryRun') && d.includes('eventId') && d.includes('append-only'))
        assertNoForbidden(d)
      }
      for (const badFb of ['bogus', '', 'INBOX', null, 123, {}, [], Symbol('fb')]) {
        assert.equal(buildMemoryLogDescriptionPre(mode, badFb), inbox, '非法 fallbackMode 应回落 inbox')
      }
      assert.equal(buildMemoryLogDescriptionPre(mode), inbox)
    }
  })

  ok('buildMemoryEventDescriptionPre legacy 文案完全不动并保留旧 C4 句', () => {
    const l1 = buildMemoryEventDescriptionPre('legacy')
    const l2 = buildMemoryEventDescriptionPre('legacy', { extra: 1 })
    assert.equal(l1, l2)
    assert.ok(l1.length > 800)
    assert.ok(l1.includes('不确定事件归属时先 create'))
  })

  ok('buildMemoryEventDescriptionPre unified 长度严格在 1200..1780 且满足 mpp/v4-c4/task33 全部断言', () => {
    const u = buildMemoryEventDescriptionPre('unified')
    console.log('    [info] unified memory_event description length = ' + u.length)
    assert.ok(u.length >= 1200 && u.length <= 1780, '长度越界: ' + u.length)
    for (const sub of [
      'append-only', '选填', 'create', 'close', 'rename', 'idemKey', 'paused',
      'retrieved（被检索到）', 'accepted（用户确认）', 'retrieved', 'delivered', 'used', 'mentioned', 'accepted',
      'preference', 'state', 'unfinished-goal', 'authorResponse', '只有 accepted/used 会进', '用户画像', '其余是噪声',
      'wasRefuted', 'wasRefuted:true', 'open', 'kept', 'dropped',
      '实质性进展', '纯读取', '纯等待', '重复确认', '新结论落地', '验收结果', '交付物落盘',
      '作者回应', '同意', 'summary', '≤400', 'sections', 'goal/state/dead/next', '当次', '当前四段优先用 sections',
      'inboxRecordId', '只配 eventId + inboxRecordId',
    ]) assert.ok(u.includes(sub), 'unified event desc 缺少: ' + sub)
    assert.ok(/close[\s\S]*必须提供非空 outcome/.test(u))
    assert.ok(/paused[\s\S]*必须提供非空 pausedReason/.test(u))
    assert.ok(!u.includes('必须 sha256'))
    assert.ok(!u.includes('不确定事件归属时先 create'))
    assertNoForbidden(u)
    const exCount = (u.split('示例').length - 1) + (u.split('例 {').length - 1)
    assert.ok(exCount >= 2, '示例数应 >=2，实测 ' + exCount)
    assert.ok(/示例1：\{stage:"accepted",kind:"preference",text:"[^"]+"\}/.test(u), '示例1 userPercept 格式合法')
    assert.ok(/示例2：\{action:"[^"]+",result:"[^"]+",wasRefuted:false\}/.test(u), '示例2 agentTrace 格式合法')
  })

  ok('buildMemoryEventDescriptionPre compat 无禁用词且非法 mode 回落 unified', () => {
    const unified = buildMemoryEventDescriptionPre('unified')
    assert.ok(unified.includes('append 可顺带更新 summary、sections'))
    assert.ok(!unified.includes('事件头字段可用 set 或随 append 改'))
    const c = buildMemoryEventDescriptionPre('compat')
    assertNoForbidden(c)
    assert.ok(c.length >= 1000)
    const u = buildMemoryEventDescriptionPre('unified')
    for (const bad of ['bogus', '', null, undefined, 123, Symbol('m')]) {
      assert.equal(buildMemoryEventDescriptionPre(bad), u)
    }
  })

  ok('buildMemoryNoteDescriptionPre legacy 返回原经典描述且不受其他参数影响', () => {
    const l = buildMemoryNoteDescriptionPre({ mode: 'legacy' })
    assert.ok(l.length > 1500)
    assert.ok(l.includes('kind=note(默认)') && l.includes('P-H1') && l.includes('memory_read(kind=plan)'))
    assert.equal(buildMemoryNoteDescriptionPre({ mode: 'legacy', projectionMode: 'event_views', fallbackMode: 'reject', ledgerDocEnabled: true }), l)
  })

  ok('buildMemoryNoteDescriptionPre 非 legacy 长度 200..650、按 projectionMode/fallbackMode/ledgerDocEnabled 如实区分且无锚点字面串', () => {
    let checked = 0
    for (const mode of ['unified', 'compat']) {
      for (const pm of ['event_views', 'hybrid_views', 'legacy_files']) {
        for (const fb of ['inbox', 'reject', 'legacy']) {
          for (const r4 of [false, true]) {
            const s = buildMemoryNoteDescriptionPre({ mode, projectionMode: pm, fallbackMode: fb, ledgerDocEnabled: r4 })
            assert.equal(typeof s, 'string')
            assert.ok(s.length >= 200 && s.length <= 650, '长度越界: ' + s.length + ' (' + [mode, pm, fb, r4].join(',') + ')')
            for (const sub of ['kind="note"', 'action="append"', 'action="replace"', 'kind="handoff"', 'kind="plan"', 'fromEvents=true']) assert.ok(s.includes(sub), '缺少: ' + sub)
            assert.ok(!s.includes('<!--') && !s.includes('memory:'), '不得出现 HTML 锚点字面起始串')
            assertNoForbidden(s)
            if (pm !== 'legacy_files') {
              assert.ok(s.includes('事件检查点'), '非 legacy_files 应说明写入事件检查点')
              assert.ok(s.includes('revision 做 CAS') || s.includes('CAS'))
              if (r4) { assert.ok(s.includes('createDocument:true') && s.includes('expectedRevision')) }
              else { assert.ok(s.includes('ledgerDocEnabled=false')) }
              if (fb === 'inbox') assert.ok(s.includes('收件箱'))
              else assert.ok(s.includes(fb + ' 档') || s.includes('fallbackMode=' + fb))
            } else if (r4) {
              assert.ok(s.includes('维护文档 CAS') && s.includes('createDocument:true'))
            } else {
              assert.ok(s.includes('时间戳账本'))
            }
            checked++
          }
        }
      }
    }
    assert.equal(checked, 36)
    const hybrid = buildMemoryNoteDescriptionPre({ projectionMode: 'hybrid_views' })
    assert.ok(hybrid.includes('只读视图'))
    const dflt = buildMemoryNoteDescriptionPre()
    assert.ok(dflt.length >= 200 && dflt.length <= 650)
    assert.equal(buildMemoryNoteDescriptionPre({ projectionMode: 'bogus', fallbackMode: 'bogus', mode: 'bogus' }), dflt)
  })

  ok('buildRuntimeFrameRulesPre legacy 返回空串，非 legacy 长度 300..480 且无外壳标签、三档 fallback 互异', () => {
    assert.equal(buildRuntimeFrameRulesPre({ mode: 'legacy' }), '')
    assert.equal(buildRuntimeFrameRulesPre({ mode: 'legacy', fallbackMode: 'reject' }), '')
    const outs = ['inbox', 'reject', 'legacy'].map((fb) => buildRuntimeFrameRulesPre({ mode: 'unified', fallbackMode: fb }))
    for (const s of outs) {
      assert.equal(typeof s, 'string')
      assert.ok(s.length >= 300 && s.length <= 480, 'runtime frame 长度越界: ' + s.length)
      assert.ok(!s.includes('<memory_system>') && !s.includes('</memory_system>'))
      for (const sub of ['memory_event(action="append"', 'eventId', 'memory_recall(scope="events")', 'sections', 'close', 'outcome', 'next', 'PLAN', '纯读取', '纯等待', '重复确认', '实质']) assert.ok(s.includes(sub), 'runtime frame 缺: ' + sub)
      assertNoForbidden(s)
    }
    assert.notEqual(outs[0], outs[1]); assert.notEqual(outs[0], outs[2]); assert.notEqual(outs[1], outs[2])
    assert.ok(outs[0].includes('inboxRecordId') && outs[0].includes('收件箱'))
    assert.ok(!outs[1].includes('inboxRecordId') && outs[1].includes('先向用户确认归属'))
    assert.equal(buildRuntimeFrameRulesPre({ fallbackMode: 'bogus' }), outs[0])
    assert.equal(buildRuntimeFrameRulesPre({ mode: 'bogus', fallbackMode: 'inbox' }), outs[0])
    for (const badOpts of [undefined, null, 0, 42, 'legacy', true, Symbol('s'), []]) {
      const s = buildRuntimeFrameRulesPre(badOpts)
      assert.equal(typeof s, 'string')
      assert.ok(s.length >= 300 && s.length <= 480)
    }
  })

  ok('buildWatermarkAdvisoryBodyPre 非 legacy/非 legacy_files 长度 150..320 含 {pct} 与一键接续且不要求写 handoff/plan', () => {
    for (const pm of ['event_views', 'hybrid_views']) {
      const s = buildWatermarkAdvisoryBodyPre({ mode: 'unified', projectionMode: pm })
      assert.equal(typeof s, 'string')
      assert.ok(s.length >= 150 && s.length <= 320, 'watermark 长度越界: ' + s.length)
      for (const sub of ['{pct}', 'memory_event(action="append"', 'eventId', '四段', '一键接续', '新会话']) assert.ok(s.includes(sub), 'watermark 缺: ' + sub)
      assert.ok(!s.includes('memory_note'), '水位提示不得再要求写 memory_note')
      assertNoForbidden(s)
    }
    assert.equal(buildWatermarkAdvisoryBodyPre({ mode: 'legacy' }), null)
    assert.equal(buildWatermarkAdvisoryBodyPre({ projectionMode: 'legacy_files' }), null)
    assert.equal(buildWatermarkAdvisoryBodyPre({ mode: 'legacy', projectionMode: 'legacy_files' }), null)
    assert.notEqual(buildWatermarkAdvisoryBodyPre({ mode: 'compat' }), null)
    assert.equal(buildWatermarkAdvisoryBodyPre({ projectionMode: 'bogus' }), buildWatermarkAdvisoryBodyPre({ projectionMode: 'event_views' }))
  })

  ok('buildPlanUpdateRequestBodyPre 非 legacy/非 legacy_files 长度 150..300 指引更新事件而非手写 PLAN/账本', () => {
    for (const pm of ['event_views', 'hybrid_views']) {
      const s = buildPlanUpdateRequestBodyPre({ mode: 'unified', projectionMode: pm })
      assert.equal(typeof s, 'string')
      assert.ok(s.length >= 150 && s.length <= 300, 'plan update 长度越界: ' + s.length)
      for (const sub of ['memory_event', 'PLAN', '投影', 'memory_event(action="set"', 'memory_event(action="append"', 'sections', 'eventId']) assert.ok(s.includes(sub), 'plan update 缺: ' + sub)
      assert.ok(!s.includes('memory_note(kind'), '不得要求手写 memory_note(kind=...) 账本/白板')
      assertNoForbidden(s)
    }
    assert.equal(buildPlanUpdateRequestBodyPre({ mode: 'legacy' }), null)
    assert.equal(buildPlanUpdateRequestBodyPre({ projectionMode: 'legacy_files' }), null)
    assert.notEqual(buildPlanUpdateRequestBodyPre({ mode: 'compat' }), null)
    assert.equal(buildPlanUpdateRequestBodyPre({ projectionMode: 'bogus' }), buildPlanUpdateRequestBodyPre({ projectionMode: 'event_views' }))
  })

  ok('全部构造器均为纯字符串/纯 null、多次调用结果稳定且无副作用（含畸形 opts 入参）', () => {
    const builders = [buildWriteRulesTextPre, buildMemoryEventDescriptionPre, buildMemoryLogDescriptionPre, buildMemoryNoteDescriptionPre, buildRuntimeFrameRulesPre, buildWatermarkAdvisoryBodyPre, buildPlanUpdateRequestBodyPre]
    const malformed = [undefined, null, '', 'legacy', 0, -1, NaN, true, false, [], ['unified'], Symbol('opts'), Object.create(null), { get mode() { return 'unified' } }]
    for (const b of builders) {
      for (const m of malformed) {
        const r1 = b(m)
        const r2 = b(m)
        const okType = r1 === null || typeof r1 === 'string'
        assert.ok(okType, '返回值只能是 string 或 null，实测 ' + typeof r1)
        assert.equal(r1, r2, '纯函数多次调用返回值必须一致')
      }
    }
    assert.deepEqual(fs.readdirSync(testHome), [], '测试 DSH_HOME 目录内不应被纯函数写入任何文件')
  })
} finally {
  try { fs.rmSync(testHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (_) {}
  if (prevDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDshHome
  for (const k of ['TEMP', 'TMP', 'TMPDIR']) {
    if (prevTemp[k] === undefined) delete process.env[k]; else process.env[k] = prevTemp[k]
  }
}

assert.ok(!fs.existsSync(testHome), '测试结束后已清理自建临时子目录 ' + testHome)
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) { console.log(JSON.stringify(failures, null, 2)); process.exit(1) }
process.exit(0)
