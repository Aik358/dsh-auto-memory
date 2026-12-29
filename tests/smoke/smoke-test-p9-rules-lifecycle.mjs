/**
 * P9 永久守卫：规则条目生命周期（状态淘汰 + 小节标记 + 条目级写盘口）
 *
 * 覆盖四条本轮落地的能力，每条都以**真行为**为主（不是源码文本断言）：
 *   G1 内联等价：rules-layer.js 的 statusOfEntryPre/stripStatusLinesPre ≡ note-status.js 的同名能力
 *   G2 零 import 不变式：rules-layer.js 顶层 import 必须为 0（p6a/p6b 两条守卫锁的设计属性）
 *   G3 retired 生命周期：superseded/retracted 条目进 retired、**不进规则段**
 *   G4 小节标记：`## <日期> · <标题>` 视为小节标记 ⇒ 渲染正文而非标题（原缺陷：规则段全是标题）
 *   G5 release 两表登记（漏登记的真实事故见 release.mjs 的 T7-e 注释）
 *   G6 单一写盘口：路由与模型工具共用 applyRuleEditPre
 *   G7 写盘口真行为：add/update(内容锚定)/remove/list 走真 fs 临时目录
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import * as RL from '../../lib/rules-layer.js'
import * as NS from '../../lib/note-status.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ok   - ' + m) } else { fail++; console.log('  FAIL - ' + m) } }
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + '  (got ' + JSON.stringify(a) + ')')
const SRC_RL = fs.readFileSync(path.join(ROOT, 'lib/rules-layer.js'), 'utf8')
const SRC_IX = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8')
const SRC_REL = fs.readFileSync(path.join(ROOT, 'tools/release.mjs'), 'utf8')

const MID = 'mem_' + 'a'.repeat(32)
const CASES = [
  '正文\n<!-- dsh-status: superseded by=' + MID + ' -->',
  '正文\n<!-- dsh-status: retracted reason="试过没用，别再来" -->',
  '正文\n<!-- dsh-status: current -->',
  '纯正文，无状态行',
  '',
  'x\n<!-- dsh-status: badvalue -->\ny',
  'a\n<!-- dsh-status: retracted -->\nb\n<!-- dsh-status: superseded by=' + MID + ' -->',
  '正文\n<!--dsh-status:retracted-->',
  '引用文本里的 <!-- dsh-status: superseded --> 不是整行',
]
console.log('[G1] 内联解析 ≡ note-status.js（等价性断言，防静默漂移）')
for (let i = 0; i < CASES.length; i++) {
  eq(RL.statusOfEntryPre(CASES[i]), NS.statusOfBodyPre(CASES[i]), 'statusOfEntryPre 等价 case' + i)
}
for (const c of [CASES[0], CASES[4], CASES[6]]) {
  ok(RL.stripStatusLinesPre(c) === NS.stripStatusLinePre(c), 'stripStatusLinesPre 等价：' + JSON.stringify(c.slice(0, 24)))
}

console.log('[G2] 零 import 不变式')
eq((SRC_RL.match(/^import /gm) || []).length, 0, 'rules-layer.js 顶层 import = 0')
ok(/export function statusOfEntryPre/.test(SRC_RL) && /export function stripStatusLinesPre/.test(SRC_RL), '两个内联解析器确实导出（P9C 事故的回归位）')

console.log('[G3] retired 生命周期')
const sup = '<!-- memory:' + MID + ' -->\n## 2026-01-01\n这条规则必须遵守但已作废。\n<!-- dsh-status: superseded by=' + MID + ' -->'
const l1 = RL.extractRulesLayerPre({ userText: sup, rulesLayeringMode: 'self' })
eq(l1.rules.length, 0, 'superseded 条目**不进** rules')
eq(l1.retired.length, 1, 'superseded 条目**进** retired')
eq(l1.retired[0].status, 'superseded', 'retired 带 status')
ok(!RL.renderRulesSectionPre(l1).text.includes('已作废'), '作废条目不出现在渲染结果里')
eq(l1.counts.retired, 1, 'counts.retired 已上报')
const cur = '<!-- memory:' + MID + ' -->\n## 2026-01-01\n这条规则必须遵守且仍然有效。'
const l2 = RL.extractRulesLayerPre({ userText: cur, rulesLayeringMode: 'self' })
eq(l2.rules.length, 1, '无状态条目照旧进 rules（向后兼容）')
eq(l2.retired.length, 0, '无状态条目不进 retired')
eq(RL.extractRulesLayerPre({}).counts.retired, 0, '未启用形态含 counts.retired')

console.log('[G4] 小节标记优先正文（D 项）')
eq(RL.ruleSummaryPre('## 2026-09-22 · 某条纪律\n全量回归出红时，必须先判定红守的是什么。'),
  '全量回归出红时，必须先判定红守的是什么。', '带标题的日期小节 ⇒ 渲染正文')
eq(RL.ruleSummaryPre('## 2026-08-14\n这条必须做。'), '这条必须做。', '纯日期小节 ⇒ 渲染正文')
eq(RL.ruleSummaryPre('## 2026-09-18 · 只有标题没有正文'), '2026-09-18 · 只有标题没有正文', '仅标题 ⇒ 兜底标题且剥 #')
eq(RL.ruleSummaryPre('## 2026-08-17'), '', '纯日期且无正文 ⇒ 空摘要')
eq(RL.ruleSummaryPre('- 21:50 [kind:rule] 写文件严禁 BOM'), '写文件严禁 BOM', 'P6B 行内标记仍被剥离')
const emptySec = RL.renderRulesSectionPre({ rules: [{ text: '## 2026-08-17' }] })
eq(emptySec.text, '', '全空摘要 ⇒ 不产裸 "- " 行（整段为空）')

console.log('[G5] release 构建已退化为纯复制（去 pre 后无改名表）')
// ★★去 pre 后的语义反转（2026-09-23，用户拍板「两张改名表整段删除，构建退化为纯复制」）：
//   本节原有断言守的是 `tools/release.mjs` 的 transforms / residual 两张表里
//   「memory_rules_pre → memory_rules」这条登记 —— **该对象已被有意移除**。
//   按纪律 35（守的语义未变、对象被移除 ⇒ 反转断言并补保留面）：
//   语义「发布物不含任何带后缀的名字」保持不变，只是它现在由**源码本身**保证
//   （无需转换表），故改为断言「改名表不存在」+「源码工具名本身即裸名」双面。
ok(!/const transforms\s*=\s*\[/.test(SRC_REL), '★ transforms 改名表已整段删除（构建退化为纯复制）')
ok(!/const residual\s*=\s*\[/.test(SRC_REL), '★ residual 残留闸门表已整段删除')
ok(SRC_REL.includes('note-status'), 'note-status 仍是模块基名（无 -pre 后缀）')
// 保留面：源码里的工具名不得再带 _pre（去 pre 的核心承诺，由源码直接保证）
const preToolNames = (SRC_IX.match(/defineTool\('([A-Za-z_]+)'/g) || []).filter((s) => /_pre'/.test(s))
eq(preToolNames.length, 0, '★ 源码中不存在任何带 _pre 后缀的工具名（去 pre 承诺）')

console.log('[G6] 单一写盘口')
eq((SRC_IX.match(/async function applyRuleEditPre\(/g) || []).length, 1, 'applyRuleEditPre 定义恰好 1 处')
ok(/defineTool\('memory_rules'/.test(SRC_IX), '模型工具 memory_rules 已注册')
const routeBlock = SRC_IX.slice(SRC_IX.indexOf("API['rules-apply']"), SRC_IX.indexOf("API['rules-apply']") + 1400)
ok(/applyRuleEditPre\(engine/.test(routeBlock) || /writeProposalTargetPre\(engine/.test(SRC_IX), '前端路由走同一共享写盘口')
ok(!/writeFull\(/.test(routeBlock), '路由内不再自带第二套写入')

console.log('[G7] 写盘口真行为（真 fs 临时目录）')
// ★2026-10-01：#160 起 applyRuleEditPre 依赖 readFile / createHash / memoryWriteLockKey 等
//   **模块级绑定**，「抽取源码 + new Function 重建作用域」的旧夹具式做法会把 ReferenceError
//   喂给外层 catch 吞掉（表现为 list 静默返回 {ok:false}）。上游改为**真 import**，本仓同步。
const { applyRuleEditPre: apply } = await import('../../lib/index.js')
ok(typeof apply === 'function', 'applyRuleEditPre 可被取出运行')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-rules-'))
const file = path.join(tmp, 'MEMORY.md')
fs.writeFileSync(file, '# 用户级记忆\n\n## 2026-08-16\n- 用户硬性规则：第一条严禁 X。\n- 第二条必须做 Y。\n', 'utf8')
const fakeEngine = {
  resolvePaths: async () => ({ userFile: file }),
  readTextSafe: async (p) => { try { return fs.readFileSync(p, 'utf8') } catch (_) { return '' } },
  writeFull: async (p, text) => { fs.writeFileSync(p, text, 'utf8'); return text },
}
const list0 = await apply(fakeEngine, 'list', {})
eq(list0.items.length, 2, 'list 读到 2 条')
const badIdx = await apply(fakeEngine, 'remove', { index: 99, expect: 'x' }, { requireExpect: true })
ok(!badIdx.ok, '越界 index 被拒')
const noExp = await apply(fakeEngine, 'remove', { index: 0 }, { requireExpect: true })
ok(!noExp.ok && /expect/.test(noExp.error), '缺 expect 被拒（内容锚定防护）')
const mism = await apply(fakeEngine, 'remove', { index: 0, expect: '这条不是当前的' }, { requireExpect: true })
ok(!mism.ok && /不符/.test(mism.error), 'expect 不符被拒（防索引漂移删错行）')
await apply(fakeEngine, 'update', { index: 0, expect: '用户硬性规则：第一条严禁 X。', text: '用户硬性规则：第一条严禁 X 与 Z。' }, { requireExpect: true })
ok(fs.readFileSync(file, 'utf8').includes('严禁 X 与 Z'), 'update 真写入（expect 相符时放行）')
const afterAdd = await apply(fakeEngine, 'add', { text: '第三条：新规则。' })
eq(afterAdd.items.length, 3, 'add 后 3 条')
// ★不带 dateSection 时按设计插到**文件头部** ⇒ 序号是 0 而非 2；正确姿势是 list 后按内容定位
const newIdx = afterAdd.items.findIndex((x) => x.text === '第三条：新规则。')
eq(newIdx, 0, 'add 落点在文件头部（用户手写区）')
const afterRm = await apply(fakeEngine, 'remove', { index: newIdx, expect: '第三条：新规则。' }, { requireExpect: true })
eq(afterRm.items.length, 2, 'remove 真删且条数回落')
ok(!fs.readFileSync(file, 'utf8').includes('第三条'), '被删条目确实从磁盘消失（真删，非软标）')
const noExpectRoute = await apply(fakeEngine, 'remove', { index: 1 }, { requireExpect: false })
ok(noExpectRoute.ok, 'GUI 侧 requireExpect=false 时沿用 R7 语义（不强制）')
console.log('[P9] #147 独占锚点卡条目删除（orphan-anchor 整篇拒写，2026-09-30）')
{
  const { parseAnchors } = await import('../../lib/memory-anchor.js')
  const { renderReplace } = await import('../../lib/memory-writer.js')
  const { removeRuleItemPre } = await import('../../lib/rules-edit.js')
  const NL = String.fromCharCode(10)
  const idA = 'mem_' + 'a'.repeat(32)
  const idB = 'mem_' + 'b'.repeat(32)
  // 真实形态：锚点卡背靠背 —— 删掉独占条目后，marker_a 直接撞上 marker_b ⇒ orphan-anchor。
  // （若中间隔有日期标题等非空行，parseAnchors 视其为卡内容 ⇒ 不触发 orphan，与本修法无冲突。）
  const text2 = ['# 用户级记忆', '', '<!-- memory:' + idA + ' -->', '- 独占卡条目：插件淘汰等于彻底删。', '<!-- memory:' + idB + ' -->', '- 共存卡普通条目。', ''].join(NL)
  const file2 = path.join(tmp, 'MEMORY-exclusive.md')
  fs.writeFileSync(file2, text2, 'utf8')
  // 注意：上方既有 fakeEngine 绑定的是原 file；此处按 #147 场景另起一个绑定 file2 的引擎。
  const fakeEngine2 = {
    resolvePaths: async () => ({ userFile: file2 }),
    readTextSafe: async (p) => { try { return fs.readFileSync(p, 'utf8') } catch (_) { return '' } },
    writeFull: async (p, t) => { fs.writeFileSync(p, t, 'utf8'); return t },
  }
  ok(parseAnchors(Buffer.from(text2, 'utf8')).status === 'clean', '#147 前置：样本文件 parseAnchors=clean（conflict 是删除动作自己造出来的）')
  const rawRm = removeRuleItemPre(text2, 0)
  ok(parseAnchors(Buffer.from(rawRm.text, 'utf8')).conflicts.some((c) => c.type === 'orphan-anchor'),
    '#147 复现：removeRuleItemPre 只摘正文行 ⇒ 空卡 orphan-anchor')
  ok(renderReplace(Buffer.from(text2, 'utf8'), Buffer.from(rawRm.text, 'utf8')).ok === false,
    '#147 复现：renderReplace 整篇拒写（conflict:orphan-anchor，与用户所报 memory-anchor-replace-failed 一致）')
  const r147 = await apply(fakeEngine2, 'remove', { index: 0, expect: '独占卡条目：插件淘汰等于彻底删。' }, { requireExpect: true })
  ok(r147.ok === true, '#147 修复：独占卡条目 remove 成功（不再整篇拒写）')
  ok(Array.isArray(r147.removedAnchors) && r147.removedAnchors[0] === idA,
    '#147 removedAnchors 透出被剥 memoryId（等价 renderReplace 语义中的 removed）')
  const disk2 = fs.readFileSync(file2, 'utf8')
  ok(!disk2.includes('独占卡条目') && !disk2.includes('<!-- memory:' + idA + ' -->'),
    '#147 磁盘真删：条目行与空锚点行都消失（不再需要手编文件绕过）')
  const after2 = parseAnchors(Buffer.from(disk2, 'utf8'))
  ok(after2.status === 'clean' && after2.records.some((r) => r.memoryId === idB),
    '#147 删后结构仍 clean，共存卡(idB)不受影响')
  const noOrphan = (await import('../../lib/index.js')).stripOrphanAnchorsPre('# 头部' + NL + NL + '- 普通条目没有锚点。' + NL)
  ok(noOrphan.ids.length === 0 && !noOrphan.text.includes('<!-- memory:'),
    '#147 反例：无锚点/无空卡文本零改动（不误删）')
  ok(SRC_IX.includes('stripOrphanAnchorsPre(r.text)'),
    '#147 源码守卫：applyRuleEditPre 删除分支接线 stripOrphanAnchorsPre（GUI 与 memory_rules 共用）')
}

fs.rmSync(tmp, { recursive: true, force: true })

console.log('\n[P9] ' + pass + ' passed, ' + fail + ' failed')
if (fail) process.exit(1)
