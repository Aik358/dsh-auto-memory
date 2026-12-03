/** Exercise actual plan and rule projection from synthetic files. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHarness } from './_harness.mjs'
import { SUMMARY_POINTER } from '../../lib/injection/render-rules.js'

const T = createHarness('v5-p5-tier-plan-real')
const { ok } = T
const isolation = T.isolatedHome()
isolation.applyEnv()
const home = isolation.home
const project = path.join(home, 'project-memory')
const user = path.join(home, 'user-memory')
await Promise.all([user, path.join(project, 'handoff')].map(dir => mkdir(dir, { recursive: true })))
await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
  projectMemoryDir: project, userMemoryDir: user, memoryRoot: path.join(home, 'workspaces'),
  greetEnabled: false, pythonBackendEnabled: false, externalSources: {}, handoffEnabled: true,
  handoffPlanChars: 4800, fullInjectSlimBudgetChars: 3000,
}))
const anchor = n => '<!-- memory:mem_' + String(n).padStart(32, '0') + ' -->'
const rule = 'RULE_SENTINEL_403'
await writeFile(path.join(user, 'MEMORY.md'), anchor(90) + '\n## Fixture\n\n- 必须遵守 ' + rule + '。\n')
const marker = 'NONCORE_FIXTURE_ONLY'
const headers = ['当前状态', '近期进展', '关键约束', '下一步']
const entries = [
  '检查本地交接材料是否已有对应回执，记录每个阶段的真实结果。',
  '候选环境通过实际模型会话的验证之后才切换执行路径。',
  '在开始整理之前比对任务来源、进度和已有归属信息。',
  '对照完整日志与分项长度，汇总无法自动判断的问题。',
  '分类比较工作区、会话和模型切换带来的状态变化。',
  '核对独立环境的输入和输出，并保存能够再次复算的结果。',
  '验证人工暂停与失败回执在连续操作期间仍然可见。',
  '每次完成前检查命中范围、授权来源和候选数量。',
  '完成后的状态带回对应工作区，以便确认落盘路径。',
  '恢复失败后检查原始资料是否完整，并保留后续复核线索。',
  '使用确定性合成样本核对正负路径，最后再比对目标输出。',
  '确认文件格式、日期标记和接口返回值符合预期。',
  '检查阶段切换后是否仍只处理当前会话和选定范围。',
  '复盘生产日志时记录退出原因，避免误将等待当成完成。',
  '在完成回归后逐条标明受影响的资料以及保持的行为。',
  '验证重复执行的有限范围，再返回原操作可用的回执。',
  '确认读取依赖充足，给出明确标识及本次复测所使用的基线。',
  '记录测试耗时、返回的数据和复现验证所需的上下文。',
  '收集定向测试的通过数，并检查每个预期异常是否确实出现。',
  '复核挂起和等待的状态说明，确认用户可以定位具体问题。',
  '把版本差异和真正的运行结果并列记录，留下最终核验信息。',
  '分别检验默认值与显式设置，防止旧配置改变本次验证的含义。',
  '保留数据来源的追溯路径，在测试完成后复算影响和改动范围。',
  '核对独立会话触发条件以及失败后继续处理的可见边界。',
  '选取多个覆盖同一规则的对比样本并记录各项真实返回。',
  '用末端内容存在性验证实际边界，并记录是否发生预算截断。',
];
const plan = '# 白板合成材料\n\n## 附录\n\n- ' + marker + '\n' + anchor(9) + '\n\n' + headers.map((key, index) => {
  const rows = entries.map((line, i) => '- ' + (i + 1) + ' ' + key + ' ' + line)
  return '## ' + key + '\n\n- CORE_' + index + '. 合成的合法核心记录。\n' + rows.join('\n') + '\n' + anchor(index + 1)
}).join('\n\n') + '\n'

await writeFile(path.join(project, 'handoff', 'PLAN.md'), plan)
const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
const engine = new MemoryEngine()
await engine.refresh(undefined)
const state = engine.stateFor(undefined)
assert.ok(state.planText.includes(marker) && state.userText.includes(rule), 'production refresh must read both fixtures')

function render(tier, legacy = false) {
  state._injectTierPre = tier
  state.memLegacy = { legacy, reasons: legacy ? ['no-anchors'] : [], counts: {} }
  const output = engine.renderMemoryDynamic({ agent: undefined })
  const sections = new Map()
  let offset = 0
  for (const section of state.envelopeMeta.segments) {
    sections.set(section.kind, output.slice(offset, offset + section.chars))
    offset += section.chars
  }
  return sections
}

const fullTier = render('human_full')
const coreTier = render('run_full')
const slimTier = render('run_slim')
const humanSlimTier = render('human_slim')
const postCompact = render('post_compact')
const carry = render('handoff_carry')
const legacy = render('run_full', true)
const fullPlan = fullTier.get('whiteboard-plan') || ''
const corePlan = coreTier.get('whiteboard-plan') || ''
const legacyPlan = legacy.get('whiteboard-plan') || ''
const title = legacyPlan.match(/^\n+\[白板 PLAN\.md[^\n]*\]\n/)?.[0]

ok(fullPlan.includes(marker) && fullPlan.includes('CORE_0.'), 'full delivery keeps both the core and non-core sections')
ok(corePlan.includes('CORE_0.') && !corePlan.includes(marker) && corePlan.length < fullPlan.length,
  'core delivery omits the non-core section of this wide fixture')
ok(!slimTier.has('whiteboard-plan'), 'run_slim omits a nonempty plan')
ok(corePlan === humanSlimTier.get('whiteboard-plan'), 'human_slim and run_full select the same plan')
ok(fullPlan === postCompact.get('whiteboard-plan') && fullPlan === carry.get('whiteboard-plan'),
  'post-compaction and handoff use the same plan projection as human_full')
ok(legacyPlan.length > 0 && legacyPlan.length < corePlan.length, 'legacy still projects a narrower nonempty plan')
ok(Boolean(title) && legacyPlan.length - title.length <= 2400 && !legacyPlan.includes(marker),
  'legacy caps the plan body independently of the heading and line separators')
const legacyHint = legacy.get('mem-legacy-upgrade') || ''
ok(legacyHint.length > 0 && legacyHint.length <= 600, 'legacy carries an appropriately bounded migration hint')
for (const phrase of ['旧版流水账', '派出子代理', '开始迁移', '向用户汇报', '已临时截流']) {
  ok(legacyHint.includes(phrase), 'migration hint retains ' + phrase)
}

const fullRules = fullTier.get('rules-section') || ''
ok(fullRules.includes(rule), 'human_full delivers the loaded rule body')
ok(fullRules === postCompact.get('rules-section') && fullRules === carry.get('rules-section'),
  'post-compaction and handoff preserve the full rules')
for (const [tierName, rendered] of [['run_slim', slimTier], ['run_full', coreTier], ['human_slim', humanSlimTier]]) {
  const rules = rendered.get('rules-section') || ''
  ok(rules.includes(SUMMARY_POINTER) && !rules.includes(rule), tierName + ' has the summary pointer without the full rule body')
  ok(rules.includes('[记忆结构 · 先读懂再动手]') === (tierName === 'human_slim'),
    tierName + ' has the expected maintenance-block coverage')
}

console.log('== E. 成对断言：内联实现 vs 模块级实现**行为等价** ==')
{
  // ★判据选型（重要）：不能做「逐字符结构相同」断言 ——
  //   内联版有意做了一处等价简化（省掉 `const hit =` 中间变量），
  //   结构必然不同。守「函数体长得一样」是**错误的判据**，
  //   真正要守的不变量是「**同一输入给出同一输出**」。
  //   ⇒ 改成行为等价：多组输入喂两个实现，比输出。
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8')
  function extract(marker) {
    const st0 = src.indexOf(marker)
    if (st0 < 0) return null
    let i = src.indexOf('{', st0), d = 0, e = st0
    for (; i < src.length; i++) { const c = src[i]; if (c === '{') d++; else if (c === '}') { d--; if (d === 0) { e = i + 1; break } } }
    return src.slice(st0, e)
  }
  const modSrc = extract('const truncatePlanBySections = (text, sectionWhitelist, perSectionMax) => {')
  const inlSrc = extract('const _truncatePlanBySectionsInline = (text, sectionWhitelist, perSectionMax) => {')
  ok(!!modSrc, 'E-1 模块级实现存在')
  ok(!!inlSrc, 'E-2 内联实现存在')
  let fnMod = null, fnInl = null
  try { fnMod = new Function('return ' + modSrc.replace(/^const [A-Za-z0-9_]+ = /, ''))() } catch (e) {}
  try { fnInl = new Function('return ' + inlSrc.replace(/^const [A-Za-z0-9_]+ = /, ''))() } catch (e) {}
  ok(typeof fnMod === 'function', 'E-3 模块级实现可真执行')
  ok(typeof fnInl === 'function', 'E-4 内联实现可真执行')

  // 多组输入（覆盖：命中/不命中/超长截断/空输入/非法输入）
  const CASES = [
    ['两节命中', '## 甲\n内容甲\n## 乙\n内容乙', ['甲', '乙'], 2000],
    ['无命中', '## 丙\n内容丙', ['甲'], 2000],
    ['超长截断', '## 甲\n' + 'x'.repeat(500), ['甲'], 100],
    ['空文本', '', ['甲'], 2000],
    ['空白名单', '## 甲\n内容', [], 2000],
    ['null 白名单', '## 甲\n内容', null, 2000],
    ['大小写', '## ALPHA\n内容', ['alpha'], 2000],
    ['未给上限', '## 甲\n' + 'y'.repeat(50), ['甲'], undefined],
  ]
  let same = 0, diffs = []
  for (const [name, text, wl, cap] of CASES) {
    let a = null, b = null
    try { a = fnMod(text, wl, cap) } catch (e) { a = 'THROW:' + e.message }
    try { b = fnInl(text, wl, cap) } catch (e) { b = 'THROW:' + e.message }
    const eq = JSON.stringify(a) === JSON.stringify(b)
    if (eq) same++
    else diffs.push(name + ' (mod=' + JSON.stringify(a).slice(0, 40) + ' inl=' + JSON.stringify(b).slice(0, 40) + ')')
  }
  ok(same === CASES.length, 'E-5 ★8 组输入两实现输出完全一致（' + same + '/' + CASES.length + '）', diffs.length ? diffs.join(' | ') : '')
  ok(CASES.length >= 6, 'E-6 用例覆盖 ≥6 组（含截断/空/非法）', CASES.length + ' 组')
}
await flushDiagnostics()
isolation.restoreEnv()
T.done()
