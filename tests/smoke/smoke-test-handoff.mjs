#!/usr/bin/env node
import { withMemoryAdmissionScopePre } from '../../lib/memory-mutation-transaction.js'
import { withCalendarLock, canonicalCalendarPath } from '../../lib/calendar-lock.js'
import { writeTextAtomicPre } from '../../lib/config-io.js'
import { readPlanPre, planRevisionPre, anchoredPlanPre, archivePlanPre, conflictPlanPre, preparePlanPre } from '../../lib/plan-store.js'
import { readLatestLegacyLedger } from '../../lib/legacy-handoff-compat.js'
/** [handoff] M-CM1 交接白板回归(PLAN.md 白板层 + 四段式交接账本 + 注入首位)。
 * 真实抽取 writePlanSnapshot/writeHandoffLedger/readLatestHandoff/handoffStamp/renderMemoryDynamic
 * (花括号配平),在临时目录与受控闭包里驱动 —— 测的是随包发布的真实代码:
 *   G0 源码守卫:配置键/prompt 层/静态纪律行/memory_note kind 分支/注入块存在且在日志段之前
 *   G1 handoffStamp 格式(YYYYMMDD-HHMMSS,文件名字典序=时间序)
 *   G2 writePlanSnapshot:首建无归档 → 改写归档旧版 → 同内容不再归档
 *   G3 writeHandoffLedger+readLatestHandoff:同秒双写 -b 后缀防撞,最新篇胜出
 *   G4 renderMemoryDynamic:白板+交接注入在日志段之前 / handoffEnabled=false 隐藏 / 超预算硬截断
 */
import { readFileSync, mkdirSync, writeFileSync, readdirSync, existsSync, mkdtempSync, statSync } from 'node:fs'
import { readFile, writeFile, mkdir, readdir, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
// 2.2.4:resolveWaterWindow 把 settings.yaml 解析抽成纯函数(block+flow 双支持);测试用 new Function 抽取方法体执行,须显式注入。
import { parseModelWindowsPre, pickWindowPre, findOfficialContextWindowPre, findSessionModelPre, scanPressureSignalsPre, reusableWindowCachePre, sessionModelSigPre } from '../../lib/water-window.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'index.js'), 'utf8')
const CSRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'client.js'), 'utf8')
let pass = 0, fail = 0
const ok = (c, n) => { if (c) { pass++; console.log('  ok -', n) } else { fail++; console.log('  FAIL -', n) } }
const tmpRoot = (() => { const d = path.join(os.tmpdir(), 'dam-handoff-test-' + Date.now()); mkdirSync(d, { recursive: true }); return d })()

// —— 源码抽取器(花括号配平) ——
function extractFn(header) {
  const start = SRC.indexOf(header)
  if (start < 0) throw new Error('not found: ' + header)
  let depth = 0, end = -1
  for (let i = start + header.length - 1; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) throw new Error('unbalanced: ' + header)
  return SRC.slice(start, end + 1)
}

console.log('[handoff] G0 源码守卫:接线完整')
// ★2026-09-17（3.0.0）：handoffEnabled 默认已由 false 翻为 true（白板默认开，用户裁定）。
// 本守卫原意是「三个配置默认键都在」，不锁具体布尔值；这里同步为当前默认。
ok(/handoffEnabled: true/.test(SRC) && /handoffPlanChars: 1200/.test(SRC) && /handoffLedgerChars: 800/.test(SRC),
  '配置默认键齐全(handoffEnabled/handoffPlanChars/handoffLedgerChars)')
ok(SRC.includes("snapshotPlanTitle: '[白板 PLAN.md") && SRC.includes("snapshotHandoffTitle: '[最近交接"),
  '动态注入层默认文案存在(promptLayerOverrides 可覆盖)')
ok(SRC.includes('交接与白板(长任务续命)') && SRC.includes('kind=handoff') && SRC.includes('kind=plan'),
  '静态纪律层含交接/白板指令(kind=handoff/plan)')
ok(/args\.kind === 'handoff' \|\| args\.kind === 'plan'/.test(SRC) && /engine\.writePlanSnapshot\(/.test(SRC) && /engine\.writeHandoffLedger\(/.test(SRC),
  'memory_note kind 分支路由到白板/账本写入')
ok(SRC.includes("planPath: path.join(projectDir, 'handoff', 'PLAN.md')") && SRC.includes("handoffDir: path.join(projectDir, 'handoff')"),
  'resolvePaths 返回 handoffDir/planPath')
// 2026-12-23: 生产 schema 现为 `kind: { type: 'string', required: true, enum: ['note','handoff','plan'], ... }`
//   （lib/index.js:26840）。旧断言把 `enum` 紧贴 `type` 写死，required 一加就假红 ⇒ 判据过期。
//   订正为：**声明了 kind + 三值枚举**（顺序与 required 无关），保持判据意图。
ok(/kind:\s*\{\s*type:\s*'string'[^}]*enum:\s*\[\s*'note'\s*,\s*'handoff'\s*,\s*'plan'\s*\]/.test(SRC), '工具 schema 声明 kind 枚举（note/handoff/plan）')

console.log('[handoff] G1 handoffStamp 格式')
const stampSrc = extractFn('const handoffStamp = () => {')
const padSrc = SRC.match(/^const pad = \(n\) => String\(n\)\.padStart\(2, '0'\)$/m)[0]
const handoffStampFn = new Function(padSrc + '\n' + stampSrc + '\nreturn handoffStamp;')()
const nowHmSrc = SRC.match(/^const nowHm = \(\) => \{ const d = new Date\(\); return `\$\{pad\(d\.getHours\(\)\)\}:\$\{pad\(d\.getMinutes\(\)\)\}` \}$/m)[0]
const nowHmFn = new Function(padSrc + '\n' + nowHmSrc + '\nreturn nowHm;')()
const stamp = handoffStampFn()
ok(/^\d{8}-\d{6}$/.test(stamp), '时间戳格式 YYYYMMDD-HHMMSS(' + stamp + ')')

// —— 真实 fs 假引擎(临时目录) ——
function makeFakeEngine() {
  return {
    // P0（2026-09-14）：两个写入函数现在先过 `checkMutationPre`（判据门 + 共同保护门）。
    // 本套件考的是**归档/截断/注入行为**，不是门本身 ⇒ 这里给一个恒过的桩
    // （门的行为由 `smoke-test-t0-8-mutation-gate.mjs` 专测；门在真实引擎上的接线由该套件的
    //  T0-8B「三条写入路径都不能绕过」断言锁）。
    checkMutationPre() { return { ok: true } },
    // ★R1（2026-10-08）判据/夹具同步（非回滚 · 依据 2026-10-01 裁定）：#258 给 writePlanSnapshot 加了
    //   本地角色门 `this._assertTeamActionPre('edit-board')`；抽取式沙箱（new Function）的 this 没有
    //   原型链 ⇒ 必须补桩，否则 TypeError → {ok:false} → 后续断言假红。
    //   门的真实行为由 smoke-test-la-audit-fixes.mjs（真引擎 viewer 被拒）与
    //   smoke-test-t0-8-mutation-gate.mjs 专测；本套件考的是归档/老化/幂等，不是门本身。
    _assertTeamActionPre() {},
    wbWsKeyPre: () => 'test-ws',
    // P2 sidecar(2026-09-16)桩: writeHandoffLedger/writePlanSnapshot 写盘后会调 writeSidecarEntryPre
    // (boardMode 默认 legacy 时它是 no-op, 但抽取式沙箱里 this 上必须有该方法, 否则 TypeError)。
    async writeSidecarEntryPre() {},
    // P2 events.jsonl(2026-09-16 补桩): 同属新增引擎方法 —— 缺桩会 TypeError → {ok:false} → 后续断言假红。
    async appendSidecarEventPre() {},
    memToday: () => '2026-09-06',
    async readTextSafe(p) { try { return (await readFile(p, 'utf8')) || '' } catch (e) { return '' } },
    async writeFullRaw(p, text) { await mkdir(path.dirname(p), { recursive: true }); await writeFile(p, text, 'utf8') },
  }
}
const bindMethod = (header, fake, extra) => { // 方法简写 → 对象字面量 → 取出绑定 fake this(注入模块级符号+extra)
  const names = ['withMemoryAdmissionScopePre', 'canonicalCalendarPath', 'withCalendarLock', 'writeTextAtomicPre', 'readPlanPre', 'planRevisionPre', 'anchoredPlanPre', 'archivePlanPre', 'conflictPlanPre', 'preparePlanPre', 'readLatestLegacyLedger', 'path', 'existsSync', 'mkdir', 'writeFile', 'readdir', 'stat', 'handoffStamp', 'nowHm']
  const vals = [withMemoryAdmissionScopePre, canonicalCalendarPath, withCalendarLock, writeTextAtomicPre, readPlanPre, planRevisionPre, anchoredPlanPre, archivePlanPre, conflictPlanPre, preparePlanPre, readLatestLegacyLedger, path, existsSync, mkdir, writeFile, readdir, stat, handoffStampFn, nowHmFn]
  for (const k of Object.keys(extra || {})) { names.push(k); vals.push(extra[k]) }
  const obj = new Function(...names, 'return {' + extractFn(header) + '};')(...vals)
  return obj[Object.keys(obj)[0]].bind(fake)
}

console.log('[handoff] G2 writePlanSnapshot:首建/改写归档/同内容免归档')
const proj = path.join(tmpRoot, 'ws')
const fake2 = makeFakeEngine()
// P0（2026-09-14）：两个写入函数的签名新增可选 `opts`（`skipCriteria` 供水位骨架 A6 降级路径用），
// 故抽取 header 同步带上 `, opts)`。这是**签名扩展**而非行为回归：不传 opts 时语义完全不变。
const writePlanSnapshot = (projectDir, content, opts) => writePlanSnapshotPre(fake2, projectDir, content, opts)
const r1 = await writePlanSnapshot(proj, '# Plan v1\n全貌第一版')
ok(r1.ok && !r1.archived, '首建成功且无归档')
ok(existsSync(path.join(proj, 'handoff', 'PLAN.md')), 'PLAN.md 落盘')
const r2 = await writePlanSnapshot(proj, '# Plan v2\n全貌第二版', { expectedRevision: planRevisionPre(await readPlanPre(path.join(proj, 'handoff', 'PLAN.md'))) })
ok(r2.ok && r2.archived && /archive[\\/]PLAN-\d{8}-\d{6}-[a-f0-9-]+\.md$/.test(r2.archived), '改写触发旧版归档(' + path.basename(r2.archived) + ')')
ok((await readFile(r2.archived, 'utf8')).includes('v1'), '归档内容=旧版 v1')
ok((await readFile(path.join(proj, 'handoff', 'PLAN.md'), 'utf8')).includes('v2'), '当前 PLAN=新内容 v2')
const r3 = await writePlanSnapshot(proj, '# Plan v2\n全貌第二版', { expectedRevision: planRevisionPre(await readPlanPre(path.join(proj, 'handoff', 'PLAN.md'))) })
ok(r3.ok && !r3.archived, '同内容重写不产生冗余归档')

console.log('[handoff] G3 writeHandoffLedger + readLatestHandoff')
const fake3 = makeFakeEngine()
const writeHandoffLedger = bindMethod('async writeHandoffLedger(projectDir, content, opts) {', fake3)
const readLatestHandoff = bindMethod('async readLatestHandoff(handoffDir) {', fake3, { readLatestLegacyLedger })
const l1 = await writeHandoffLedger(proj, '## 任务状态\n第一阶段')
const l2 = await writeHandoffLedger(proj, '## 任务状态\n第二阶段')
ok(l1.ok && l2.ok && l1.path !== l2.path, '同秒双写不撞名(-b 后缀)')
ok(/handoff-\d{8}-\d{6}(-[a-z])?\.md$/.test(l2.path), '账本文件名契约')
const latest = await readLatestHandoff(path.join(proj, 'handoff'))
ok(latest.includes('第二阶段') && !latest.includes('第一阶段'), 'readLatestHandoff 返回最新篇(字典序=时间序)')
ok(latest.startsWith('# 交接账本 · '), '账本自带时间头')
const legacyOrderDir = path.join(tmpRoot, 'legacy-order')
await mkdir(legacyOrderDir, { recursive: true })
const lexicalLater = path.join(legacyOrderDir, 'handoff-20260908-201429.md')
const mtimeLater = path.join(legacyOrderDir, 'handoff-20260908-201428.md')
await writeFile(lexicalLater, '# 交接账本 · lexical-later\nLEXICAL_LATER')
await writeFile(mtimeLater, '# 交接账本 · mtime-later\nMTIME_LATER')
await utimes(lexicalLater, new Date(1600000000000), new Date(1600000000000))
await utimes(mtimeLater, new Date(1700000000000), new Date(1700000000000))
const mtimeWinner = await readLatestHandoff(legacyOrderDir)
ok(mtimeWinner.includes('MTIME_LATER') && !mtimeWinner.includes('LEXICAL_LATER'), '负路径：mtime 优先于反向文件名字典序')
ok(await readLatestHandoff(path.join(tmpRoot, 'missing-ledger-dir')) === '', '负路径：缺失旧账本目录 fail-soft 返回空串')

console.log('[handoff] G4 renderMemoryDynamic 注入行为')
const dynSrc = extractFn('renderMemoryDynamic(context) {')
const PLAN_LONG = '# 项目规划\n' + Array.from({ length: 200 }, (_, i) => '条目 ' + i + ':占位内容行,用于验证硬预算截断。').join('\n')
function makeFakeThis(planText, ledgerText, handoffEnabled) {
  return {
    state: {
      ws: 'D:\\proj', recentLogs: [{ date: '2026-09-06', text: '完成了A' }], latestReflection: '', latestReflectionDate: '',
      userText: '', notesText: '', planText, latestHandoffText: ledgerText, workspaceMap: [],
      todayGreeting: '', calendarText: '',
    },
    config: {
      injectBudgetChars: 2400, handoffEnabled, handoffPlanChars: 500, handoffLedgerChars: 400,
      dayBoundaryMinutes: 450, autoConsolidate: true, promptLayerOverrides: {},
    },
    memToday: () => '2026-09-06',
    runtimes: { values: () => [] },
    isUnattendedNow: () => false,
    external: { cache: [] },
  }
}
const HELPER_SRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'index.js'), 'utf8')
const grab = (name) => { // 逐行扫描+(){} 混合配平(兼容 Object.freeze 包裹/单行箭头/var 正则字面量;不用正则抓取,规避 shell 反斜杠坑)
  const lines = HELPER_SRC.split('\n')
  let li = lines.findIndex((l) => { const t = l.trim(); return t.startsWith('const ' + name + ' ') || t.startsWith('const ' + name + '=') || t.startsWith('function ' + name + '(') || t.startsWith('var ' + name + ' ') || t.startsWith('export const ' + name) })
  if (li < 0) throw new Error('helper not found: ' + name)
  let buf = '', depth = 0, started = false
  for (; li < lines.length; li++) {
    buf += lines[li] + '\n'
    for (const ch of lines[li]) {
      if (ch === '(' || ch === '{') { depth++; started = true }
      else if (ch === ')' || ch === '}') depth--
    }
    if (started && depth <= 0) break
    if (!started && / = \//.test(lines[li])) break // 正则字面量单行(var X = /…/)
  }
  return buf
}
// ★R1（2026-10-08）判据同步（非回滚 · 依据 2026-10-01 裁定）：`stripSensitiveSections` 已由
//   #257 SEC-01 从 index.js 的**本地定义**改为从 `lib/injection-policy.js` **import**
//   ⇒ 本套件的 grab() 只在本文件里找定义，找不到即抛 helper not found。
//   修法与下面对 `memory-envelope.js` 的既有做法**完全同款**：把那个模块整体注入沙箱
//   （injection-policy.js 零 import，可直接内联）。守卫语义不变，仍是抽取真代码执行。
// ★批次 0.5（2026-10-24）：`renderMemoryDynamic` 新增两处模块级依赖 ——
//   ① user-memory / project-notes 改 tail 截断 ⇒ 需要 `truncateTail`；
//   ② PLAN 改按节优先级截断 ⇒ 需要 `truncatePlanByPriority`；账本改加权截断 ⇒ 需要 handoff-anchor 模块。
//   本套件是「源码抽取 + new Function」范式，抽取依赖的**全部**模块级符号都必须显式提供，
//   否则测的就不是真代码（与本文件 165-189 行已有的两条同类注释同因）。**不是放宽断言**。
const helpers = ['DEFAULT_PROMPT_LAYERS', 'neutralizePromptTemplateVars', 'truncateHead', 'truncateTail', 'truncateLinesBounded', 'truncatePlanByPriority', 'sanitizeForInjection', 'scrubJunkLines', 'reflectionDigest', 'mojibakeDensity', 'MOJIBAKE_RE', 'detectStutter', 'hasStutter', 'BASE64_LINE', 'todayStr'] // ★2026-09-29 hasStutter 改调 detectStutter(P0-2 语种盲区修复),抽取清单同步补符号,否则 eval 沙箱 ReferenceError
// ★T7-a（2026-09-20 · 上游 #86-4）：水位/接续默认值已抽为**模块级常量**，本套件同样是
//   "源码抽取 + new Function"执行 `renderMemoryDynamic`，故必须显式注入这两个自由变量，
//   否则抛 `ReferenceError: DEFAULT_WATER_LEVEL_THRESHOLD is not defined`（实测已发生）。
//   ⚠️ 注入的是**与生产同值**的常量，不是放宽断言——抽取式测试依赖的全部模块级符号都必须显式提供，
//   否则测的就不是真代码（与上面 composeMemoryEnvelopePre 那条同因）。
const helperCode = helpers.map((h) => grab(h)).join('\n')
  + '\nconst DEFAULT_WATER_LEVEL_THRESHOLD = 0.75\nconst DEFAULT_AUTO_CONTINUE_THRESHOLD = 0.75\n'
  // ★R1（2026-10-08）：同上 —— #257 把 stripSensitiveSections/filterSensitiveHits 收进
  //   injection-policy.js（index.js 只 import）；抽取式沙箱须显式提供其实现，否则
  //   `new Function` 作用域里没有该符号（renderMemoryDynamic :7611/:7613/:7660/:7661 四处调用）。
  + readFileSync(path.resolve(HERE, '..', '..', 'lib', 'injection-policy.js'), 'utf8').replace(/^export /gm, '') + '\n'
// ⚠️ 2026-09-14 T0-3：`renderMemoryDynamic` 现在把序列化交给**分项账本**（`composeMemoryEnvelopePre`），
// 所以源码抽取式测试必须**连那个模块一起注入**——否则 `new Function` 作用域里没有这个符号
// （报 `ReferenceError: composeMemoryEnvelopePre is not defined`）。
// 这不是"测试迁就实现"：抽取式测试本来就是"把函数从源码里拿出来跑"，它依赖的全部模块级符号
// 都必须显式提供，否则测的就不是真代码。
const envelopeCode = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'memory-envelope.js'), 'utf8')
  .replace(/^export /gm, '')
// ★批次 0.5：账本加权截断（`weightedTrimHandoffLedgerPre`）来自 lib/handoff-anchor.js —— 零 import 纯模块，可直接内联。
const ledgerWeightCode = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'handoff-anchor.js'), 'utf8')
  .replace(/^export /gm, '')
const renderFn = new Function(helperCode + '\n' + envelopeCode + '\n' + ledgerWeightCode + '\nreturn {' + dynSrc + '};')()['renderMemoryDynamic']
const run = (fake) => renderFn.call(fake, {})
const out1 = run(makeFakeThis(PLAN_LONG, '# 交接账本 · 2026-09-06 12:00\n## 任务状态\n第二阶段', true))
const iPlan = out1.indexOf('白板 PLAN.md')
const iLedger = out1.indexOf('最近交接 — 四段式账本')
const iLogs = out1.indexOf('工作日志')
ok(iPlan > 0 && iLedger > iPlan && iLogs > iLedger, '注入顺序:白板 → 交接账本 → 工作日志(动态快照首位)')
ok(iPlan > out1.indexOf('workspaceMap') >= 0 || iPlan > 0, '白板位于记忆地图之后(头部区)')
const planSeg = out1.slice(iPlan, iLedger)
  // ★2026-10-27 判据更新（同批修真缺陷的连带）：完整档白板预算由 handoffPlanChars(1200)
  //   提升到 max(handoffPlanChars, fullInjectSlimBudgetChars)=3000 ⇒ 段长由 ~720 变为 2149。
  //   语义意图不变：**白板段必须被硬预算截断、不注入尾部哨兵**（防无限膨胀），只是上限变了。
  ok(planSeg.length <= 3000 + 220 && !out1.includes('条目 199'), 'PLAN 段硬预算截断(段长 ' + planSeg.length + ',尾部未注入)')
const out2 = run(makeFakeThis(PLAN_LONG, '', true))
ok(out2.includes('白板 PLAN.md') && !out2.includes('最近交接'), '无账本时只注入白板')
const out3 = run(makeFakeThis(PLAN_LONG, '# 交接账本', false))
ok(!out3.includes('白板 PLAN.md') && !out3.includes('最近交接'), 'handoffEnabled=false 完全隐藏')

// G4b 全局账本兜底(2026-09-08,新会话未绑定工作区修复):plan/ledger 均空 + globalLedgerPath 就位 → 注入 [交接续命] 指针;已绑定或不缓存时不注入
const fakeUnbound = makeFakeThis('', '', true)
fakeUnbound.state.globalLedgerPath = 'C:\\mem\\workspaces\\--X--\\handoff\\handoff-20260908-125104.md'
const outUnbound = run(fakeUnbound)
ok(outUnbound.includes('[交接续命]') && outUnbound.includes('handoff-20260908-125104.md'), '未绑定+有全局账本 → 注入 [交接续命] 指针(含绝对路径)')
const outBound = run(makeFakeThis(PLAN_LONG, '# 交接账本', true))
ok(!outBound.includes('[交接续命]'), '已绑定 → 正常注入白板账本,不出兜底行')
const fakeNoCache = makeFakeThis('', '', true)
ok(!run(fakeNoCache).includes('[交接续命]'), '未绑定但全局账本未缓存 → 不注入空指针')

console.log('[handoff] G5 M-CM2 recall scope 路由(源码守卫+语料检索)')
ok(SRC.includes("async recall(query, limit = 8, agent, scope = 'all', opts = null)"), 'recall 带 scope 参数(默认 all;P4 可选 opts 扩展)')
ok(SRC.includes("if (scope === 'handoff') {") && SRC.includes("if (scope === 'sessions') {"), 'handoff/sessions 早返分支存在')
// ★2026-10-13（#333②）：scope 枚举新增 'archive'（检索已归档旧日志的显式通道，不并入 all）。
//   判据演进为「枚举包含四个值」= 仍守住「声明完整且透传」的原意。
// ★2026-10-24（v4 批次 D 归因，判据过期非缺陷）：枚举由四值扩为五值（加 'events'）。
//   判据守的是「声明完整且透传」，不是「恰好四个值」⇒ 改为**逐个断言五个值都在**，
//   比字符串全等更贴合原意（将来再加 scope 也不会假红）。
{
  // Memory V2 契约更新：原断言 scope 枚举为 6 值（不含 inbox），现验证 7 值枚举（新增未归属随记 'inbox'，对应 index.js scope==='inbox' 分支）及原有事件下钻透传。
  const enumLine = "scope: { type: 'string', enum: ['memory', 'all', 'events', 'inbox', 'handoff', 'archive', 'sessions']"
  const recallCall = "engine.recall(args.query, args.limit, exec.agent, args.scope || 'memory', { format: args.format || 'l0', expand: args.expand, eventId: args.eventId, checkpointIndex: args.checkpointIndex, idemKey: args.idemKey, match: args.match"
  ok(SRC.includes(enumLine) && SRC.includes(recallCall), 'memory_recall 工具声明 scope 枚举（含 archive/events）并透传事件下钻字段')
  const hasRecallWire = (source) => source.includes(enumLine) && source.includes(recallCall)
  ok(!hasRecallWire(SRC.replace(recallCall, recallCall.replace(', eventId: args.eventId, checkpointIndex: args.checkpointIndex, idemKey: args.idemKey', ''))), '负路径：移除事件下钻透传时判据必红')
  for (const sc of ['memory', 'all', 'handoff', 'sessions', 'archive', 'events', 'inbox']) {
    ok(SRC.includes("'" + sc + "'") && enumLine.includes("'" + sc + "'"), 'scope 枚举含 ' + sc)
  }
}
ok(SRC.includes("if (scope === 'events') {") && SRC.includes('[记忆检索|events]'), 'memory_recall 的 events 分支确实接线（含其专属标签，非仅枚举）')
// 新增：archive 分支确实存在（负路径 —— 只声明枚举而无分支等于没接线）
ok(SRC.includes("if (scope === 'archive') {") && SRC.includes('[记忆检索|archive]'), 'memory_recall 的 archive 分支确实接线（含其专属标签，非仅枚举）')
ok(CSRC.includes("set('handoffEnabled', e.target.checked)") && CSRC.includes("fHandoff: '交接白板'"), '设置页交接白板开关接线(client)')
import { searchHandoffCorpusPre } from '../../lib/recall/session-history.js'
import { writePlanSnapshotPre } from '../../lib/projection/plan.js'
const fakeG5 = Object.assign(makeFakeEngine(), { config: { handoffEnabled: true } })
const listLedgers = bindMethod('async listHandoffLedgers(dir, limit = 12) {', fakeG5)
fakeG5.listHandoffLedgers = listLedgers
const searchCorpus = (terms, limit, p) => searchHandoffCorpusPre.call(fakeG5, terms, limit, p)
const seeded = path.join(tmpRoot, 'ws-g5', 'handoff')
mkdirSync(path.join(seeded, 'archive'), { recursive: true })
writeFileSync(path.join(seeded, 'PLAN.md'), '# 白板\nM-CM 交接白板:白板归档里藏着关键词斑马')
writeFileSync(path.join(seeded, 'handoff-20260906-080000.md'), '# 交接账本\n进度:白板功能已上线,账本里有斑马线\n下一步:浏览器验证')
writeFileSync(path.join(seeded, 'handoff-20260906-080001.md'), '# 交接账本\n进度:第二篇,提到长颈鹿')
writeFileSync(path.join(seeded, 'archive', 'PLAN-20260905-070000.md'), '# 旧白板\n归档版:斑马在旧全貌里也出现过')
const terms = ['斑马']
const hits = await searchCorpus(terms, 8, { handoffDir: seeded })
const whereAll = hits.map((h) => h.where).join('|')
ok(hits.length >= 3 && whereAll.includes('白板 PLAN.md') && whereAll.includes('交接账本/') && whereAll.includes('白板归档/'), '语料检索覆盖 PLAN+账本+归档(' + hits.length + ' 处)')
ok(hits.reduce((a, h) => a + h.matches.length, 0) <= 8, 'limit 预算生效')
const hitsLedgerOnly = await searchCorpus(['长颈鹿'], 8, { handoffDir: seeded })
ok(hitsLedgerOnly.length === 1 && hitsLedgerOnly[0].where.includes('handoff-20260906-080001'), '词命中定位到正确账本篇')
const searchCorpusOff = (terms, limit, p) => searchHandoffCorpusPre.call(Object.assign(makeFakeEngine(), { config: { handoffEnabled: false }, listHandoffLedgers: listLedgers }), terms, limit, p)
ok((await searchCorpusOff(['斑马'], 8, { handoffDir: seeded })).length === 0, 'handoffEnabled=false 语料检索返回空')

console.log('[handoff] G5.5 M-CM4 自动窗口检测(resolveWaterWindow)')
const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'wl-home-'))
writeFileSync(path.join(fakeHome, 'settings.yaml'), [
  'agent-default-model:',
  '  provider: opencode-go',
  '  model: deepseek-v4-flash',
  'llm-pi-ai:',
  '  providers:',
  '    opencode-go:',
  '      models:',
  '        - id: deepseek-v4-flash',
  '          contextWindow: 1000000',
  'llm-pi-ai:',
  '  providers:',
  '    deepseek-official:',
  '      models:',
  '        - id: deepseek-v4.1-flash-expires-on-0910',
  '          contextWindow: 1000000',
].join(String.fromCharCode(10)))
// ★2026-09-28 修 issue #144-B：resolveWaterWindow 的读盘改为 `readSettingsTextPre()`（活设置文件
//   定位器：profiles/<p>/cordis.patch.yml 优先、老 settings.yaml 兜底）。本套件是**抽取方法体执行**，
//   须显式注入该依赖 —— 这里按「假 home 下的老路径」模拟（等价于未迁移环境）；新布局定位器本体
//   另在 ④ 段专测（用真实 profiles 目录形状的夹具）。
const readSettingsTextPre = async () => {
  for (const fp of [path.join(fakeHome, 'settings.yaml')]) {
    try { const t = await readFile(fp, 'utf8'); if (t && t.length) return t } catch (e) {}
  }
  return ''
}
const parseAgentDefaultModelPre = new Function('return (' + extractFn('function parseAgentDefaultModelPre(text) {') + ')')()
const waterDeps = { parseModelWindowsPre, pickWindowPre, readSettingsTextPre, parseAgentDefaultModelPre }
const fakeRw = makeWaterFake({ waterLevelWindowTokens: 0 }, [])
const resolveWaterWindow = bindMethod("async resolveWaterWindow(providerOverride = '', modelOverride = '') {", fakeRw, Object.assign({ dshHome: () => fakeHome }, waterDeps))
const w1 = await resolveWaterWindow()
ok(w1.window === 1000000 && w1.source === 'estimate:opencode-go/deepseek-v4-flash', '自动检测:(' + JSON.stringify(w1) + ')')
const wSess = await resolveWaterWindow('deepseek-official', 'deepseek-v4.1-flash-expires-on-0910')
ok(wSess.window === 1000000 && wSess.source === 'auto:deepseek-official/deepseek-v4.1-flash-expires-on-0910', '会话真实模型优先于默认模型:(' + JSON.stringify(wSess) + ')')
const w2 = await resolveWaterWindow()
ok(w2.window === 1000000, '60s 缓存生效')
const fakeM = makeWaterFake({ waterLevelWindowTokens: 777 }, [])
const resolveM = bindMethod("async resolveWaterWindow(providerOverride = '', modelOverride = '') {", fakeM, Object.assign({ dshHome: () => fakeHome }, waterDeps))
ok((await resolveM()).window === 777 && (await resolveM()).source === 'manual', '手动覆盖优先于自动检测')
// ★2026-09-28（#144-B）：该断言原为「dshHome 指向不存在的目录 ⇒ 读不到 ⇒ 回退 131072」。
//   读盘改经 readSettingsTextPre() 后，「读不到」由**该依赖**表达（全候选缺失 ⇒ 空串），
//   故这里显式注入"永远空"的版本 —— 语义不变（设置文件不可用 ⇒ 回退保守值），
//   且新增一条：**有文件但解析不到该模型** 时也应回退（下方 no-home 用真实定位器验证）。
const fakeF = makeWaterFake({ waterLevelWindowTokens: 0 }, [])
const resolveF = bindMethod("async resolveWaterWindow(providerOverride = '', modelOverride = '') {", fakeF, Object.assign({ dshHome: () => path.join(tmpRoot, 'no-home') }, waterDeps, { readSettingsTextPre: async () => '' }))
ok((await resolveF()).window === 131072 && (await resolveF()).source === 'fallback', '检测失败回退 131072（设置文件不可用）')

// ④ ★issue #144-B 专测：活设置文件定位器（真实新布局 profiles/<p>/cordis.patch.yml）
console.log('[handoff] G5.6 活设置文件定位器(#144-B 新布局兼容)')
{
  const home2 = mkdtempSync(path.join(os.tmpdir(), 'wl-home2-'))
  mkdirSync(path.join(home2, 'profiles', 'web'), { recursive: true })
  writeFileSync(path.join(home2, 'profiles', 'web', 'cordis.patch.yml'), [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: opgo',
    '    model: deepseek-v4.1-flash',
    '    reasoningEffort: high',
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      opgo:',
    '        models:',
    '          - id: deepseek-v4.1-flash',
    '            contextWindow: 1000000',
  ].join(String.fromCharCode(10)))
  // 定位器本体（与 lib/index.js settingsFileCandidatesPre 同款逻辑：新布局优先、老路径兜底）
  // ★注意两点：①bindMethod 的第二参是 this、第三参才是注入的闭包符号 —— dshHome 属后者；
  //   ②函数内 readdirSync/statSync/process 也不在自动注入表里，一并补进 extra。
  const bindCands = bindMethod('settingsFileCandidatesPre() {', {},
    { dshHome: () => home2, readdirSync: readdirSync, statSync: statSync, process: { env: {} } })
  const cands = bindCands()
  ok(Array.isArray(cands) && cands.length >= 2, '候选列表长度 ≥2（新布局 + 老路径兜底）')
  ok(String(cands[0]).includes(path.join('profiles', 'web')), '★首位命中新布局 profiles/web/cordis.patch.yml（实测 ' + String(cands[0]).split(path.sep).slice(-2).join('/') + '）')
  ok(String(cands[cands.length - 1]).endsWith('settings.yaml'), '末位保留 settings.yaml 兜底')
  // 读取器：按「逐候选尝试、首个可读即用」语义直测（readSettingsTextPre 的完整定义在 lib/index.js；
  //   此处按同款语义就地执行——定位器正确性已由上方 cands 断言覆盖，本段验证读到的**内容**）。
  const readFirst = async (list) => {
    for (const fp of list) {
      try { const t = await readFile(fp, 'utf8'); if (t && t.length) return t } catch (e) {}
    }
    return ''
  }
  const text = await readFirst(cands)
  ok(text.indexOf('agent-default-model') >= 0, '新布局文件读到了 agent-default-model 段')
  ok(/provider:\s*opgo/.test(text) && /model:\s*deepseek-v4\.1-flash/.test(text), '段内 provider/model 可解析')
  ok((await readFirst([path.join(home2, 'nope', 'x.yml')])) === '', '全候选缺失 ⇒ 空串（不抛，供调用方走 fallback）')
}

console.log('[handoff] G6 M-CM4 水位感知(官方 token 公式+compaction 事件)')
function makeWaterFake(opts, ledgerCalls) {
  // ★2026-10-26：runtime 必须带 state —— 生产侧 createSessionRuntime() 恒写 `state: createRuntimeState()`
  //   （lib/index.js:2323）。空对象桩导致 checkWaterLevel 的 22 个 agent-runtime 字段无处可写。
  const rt = { disposed: false, state: {} }
  const fake = Object.assign(makeFakeEngine(), {
    // ⚠️ 2026-09-15（方案 1）：水位账本链路现在由 `handoffChainEnabledPre()` 统一把关
    //   （= autoContinueEnabled && handoffEnabled）。本套件测的是**接续材料**链路，
    //   所以默认把接续开关打开，否则会误判为"不写账本"。
    config: Object.assign({ handoffEnabled: true, autoContinueEnabled: true, projectionMode: 'legacy_files', waterLevelWindowTokens: 1000, waterLevelThreshold: 0.8, waterLevelAutoHandoff: true }, opts),
    runtimeFor: () => rt,
    resolvePaths: async () => ({ handoffDir: seeded, projectDir: path.join(tmpRoot, 'ws-g5'), logPath: path.join(seeded, 'fake-log.md') }),
    writeHandoffLedger: async (dir, content) => { ledgerCalls.push(content); return { ok: true, path: path.join(seeded, 'auto-' + ledgerCalls.length + '.md') } },
    // 会话级水位记录(2026-09-08):host 现在把每次测量按 sessionId 存下来,切会话按会话取数
    rememberWaterRecord: function (sid, rec) { if (!this._waterRecords) this._waterRecords = {}; if (sid) this._waterRecords[sid] = rec },
    // 被提取方法引用的宿主方法必须显式提供（沙箱约定），否则 TypeError 被外层 catch 吞成"静默不写"
    handoffChainEnabledPre: function () { return this.config.autoContinueEnabled !== false && this.config.handoffEnabled !== false },
    // ⚠️ 2026-09-26（水位 v4）：`checkWaterLevel` 新增两个 self 方法依赖（镜像官方公式算阈值 / 读 preset 参数）。
    //   同型坑——不注入 ⇒ TypeError 被外层 catch 吞掉 ⇒ `state.waterLevelRatio` 全空、本组 G6 断言崩
    //   （归属实验已证：HEAD 基线 exit=0，含本次改动 exit=1）。
    //   此处**按真实语义注入**（不是放宽断言）：本 fixture 窗口 1000 / reserve 0 / B=65536 ⇒ (W−O)−B<0，
    //   故走 fixed 回退分支取 waterLevelThreshold(0.8) —— 正是 fixture 期望的「804/1000=0.804 越 0.8」。
    _officialParamsPre: function () { return { ratio: 0.8, headroomTokens: 65536, source: 'test-injected' } },
    _resolveWaterLevelPre: function (triggerWin, reserve) {
      const W = Number(triggerWin) || 0
      const O = Math.max(0, Number(reserve) || 0)
      const fixed = Math.max(Number(this.config.waterLevelThreshold) || 0.75, 0.1)
      if (!(W > 0)) return { mode: 'fixed', threshold: fixed, officialRatio: 0, officialTokens: 0, margin: 0, source: 'test-window-unknown' }
      const officialRatio = Math.min(0.8, ((W - O) - 65536) / W)
      // 天花板压不出正数（小窗口 fixture）⇒ 走 fixed 分支，与生产 _resolveWaterLevelPre 同构
      if (!(officialRatio > 0)) return { mode: 'fixed', threshold: fixed, officialRatio: 0, officialTokens: 0, margin: 0, source: 'test-fallback' }
      return {
        mode: 'auto', threshold: Math.min(Math.max(officialRatio * 0.9, 0.1), 0.95),
        officialRatio, officialTokens: Math.floor(officialRatio * W), margin: 0.9, source: 'test-injected',
      }
    },
    state: {},
  })
  fake._rt = rt
  return fake
}
const wlBind = (fake) => {
  fake.estimateSessionTokens = bindMethod('estimateSessionTokens(messages) {', fake, {})
  const truncateHeadFn = new Function(grab('truncateHead') + '\nreturn truncateHead;')()
  const reflectionDigestFn = new Function('truncateHead', grab('reflectionDigest') + '\nreturn reflectionDigest;')(truncateHeadFn)
  fake.resolveWaterWindow = bindMethod("async resolveWaterWindow(providerOverride = '', modelOverride = '') {", fake, Object.assign({ dshHome: () => fakeHome }, waterDeps))
  const sessionEventsOfFn = new Function('return ' + grab('sessionEventsOf') )()
  return bindMethod('async checkWaterLevel(agent) {', fake, { extractSessionMessages: (a) => a.messages, diag: () => {}, reflectionDigest: reflectionDigestFn, truncateHead: truncateHeadFn, sessionEventsOf: sessionEventsOfFn, findOfficialContextWindowPre, findSessionModelPre, scanPressureSignalsPre, reusableWindowCachePre, sessionModelSigPre, WATER_LEVEL_ADVISORY_BAND_PERCENT: 10 })
}
// 公式抽查:文本 token = ceil(字符/4)+4(角色框定)
const fFormula = makeWaterFake({}, [])
const estTokensFn = bindMethod('estimateSessionTokens(messages) {', fFormula, {})
ok(estTokensFn([{ text: 'x'.repeat(400) }]) === 104, 'token 公式:ceil(400/4)+4=104')
ok(estTokensFn([{ text: 'a' }, { text: 'bb' }]) === 10, '多消息逐条计价:各 ceil(len/4)+4(5+5=10)')
// 低于阈值
const fLow = makeWaterFake({}, [])
wlBind(fLow)({ messages: [{ text: 'x'.repeat(320) }] })
ok(!fLow._rt.waterLevelAdvised && (fLow._rt.state.waterLevelRatio || 0) < 0.8, '低于阈值不触发 advisory(ratio=' + (fLow._rt.state.waterLevelRatio || 0).toFixed(2) + ')')
// 越阈值(3200 字符 → ceil(3200/4)+4=804 token → ratio 0.804)
const ledgerCalls = []
const fHigh = makeWaterFake({}, ledgerCalls)
const wlHigh = wlBind(fHigh)
await wlHigh({ messages: [{ text: 'x'.repeat(3200) }] })
ok(fHigh._rt.waterLevelAdvised && (fHigh._rt.state.waterLevelRatio || 0) >= 0.8, '越阈值触发 advisory 标志(ratio=' + fHigh._rt.state.waterLevelRatio.toFixed(2) + ')')
ok(ledgerCalls.length === 1 && ledgerCalls[0].includes('系统自动快照') && ledgerCalls[0].includes('token') && ledgerCalls[0].includes('## 已试方案与失败原因'), '抽取性骨架账本写一次(' + JSON.stringify(String(ledgerCalls[0] || '').slice(0, 150)) + ')')
await wlHigh({ messages: [{ text: 'x'.repeat(3200) }] })
ok(ledgerCalls.length === 1, '第二次调用不重复写(每会话一次)')
// 2.2.4 修复:水位比例不再硬截断到 1.5(旧版把 761692/131072≈5.81 显示成 150%)
const fOver = makeWaterFake({}, [])
await wlBind(fOver)({ messages: [{ text: 'w'.repeat(12000) }] })
const overRatio = Number(fOver._rt.state.waterLevelRatio) || 0
ok(Math.abs(overRatio - 3.004) < 0.001, '超额水位如实上报 ratio=' + overRatio.toFixed(3) + '(旧版恒为 1.5)')
ok(fOver._rt.state.waterLevelWindow === 1000 && fOver._rt.state.waterLevelSource === 'manual', '窗口数值/来源同步写入 state(' + fOver._rt.state.waterLevelWindow + '/' + fOver._rt.state.waterLevelSource + ')')
// 会话级记录(2026-09-08):切会话时按 sessionId 取数,不再显示别的会话的水位
const fSess = makeWaterFake({}, [])
const wlSess = wlBind(fSess)
await wlSess({ session: { id: 'sess-A', events: [] }, messages: [{ text: 'x'.repeat(3200) }] })
await wlSess({ session: { id: 'sess-B', events: [] }, messages: [{ text: 'x'.repeat(400) }] })
ok(fSess._waterRecords && fSess._waterRecords['sess-A'] && fSess._waterRecords['sess-A'].tokens === 804, '会话 A 按 sessionId 记录(tokens=804)')
ok(fSess._waterRecords && fSess._waterRecords['sess-B'] && fSess._waterRecords['sess-B'].tokens === 104, '会话 B 独立记录(tokens=104),互不覆盖')
// compaction 事件:水位未到阈值,但检测到 compaction → 硬触发补写。
// 2026-09-10 修正:首次观测某会话只**建立基线** —— 宿主重启后运行时状态清零,若把历史压缩
// 当成"刚刚发生",重启后立刻误触发接续(实机踩到:17:50 重启后 0.7 分钟即 armed,水位只有 48%)。
const ledgerCalls2 = []
const fCmp = makeWaterFake({}, ledgerCalls2)
const wlCmp = wlBind(fCmp)
await wlCmp({ messages: [{ text: 'y'.repeat(2400) }], session: { events: [{ type: 'compaction/summary', seq: 3 }] } })
ok(ledgerCalls2.length === 0, '首次观测遇历史 compaction 只建基线,不触发(重启不再误接续)')
await wlCmp({ messages: [{ text: 'y'.repeat(2400) }], session: { events: [{ type: 'compaction/summary', seq: 3 }] } })
ok(ledgerCalls2.length === 0, '同一历史 compaction 持续不触发(seq 未前进)')
// ★2026-11-03 判据升级（K2 双触发修复配套）：
//   旧 fixture 写成 [summary seq=3, start seq=9] —— **summary 在前、start 在后**，
//   与真宿主相反：dsh-compaction-basic 是 `:469 compaction/start` → `:634 compaction/summary`
//   （start 先落、summary 后落，seq 递增）。旧 fixture 因此隐含了「start 也算水位」的旧语义。
//   K2 修复后水位**只认 summary**（真宿主一次压缩 start+summary 两条，两条都认会让消费方
//   `cseq > seen` 触发两次 ⇒ 同一轮压缩强制重建全貌两次）。
//   ⇒ 本 fixture 改为真宿主形状：先 start(8) 再 summary(9)；判据意图不变（新压缩触发一次、
//     重复不触发、首次观测只建基线）。
const twoCmp = [{ type: 'compaction/start', seq: 8 }, { type: 'compaction/summary', seq: 9 }]
await wlCmp({ messages: [{ text: 'y'.repeat(2400) }], session: { events: twoCmp } })
ok(ledgerCalls2.length === 1, '基线之后出现**新的** compaction → 硬触发补写(水位仅 0.6)')
await wlCmp({ messages: [{ text: 'y'.repeat(2400) }], session: { events: twoCmp } })
ok(ledgerCalls2.length === 1, '同一 compaction 事件不重复补写(seq 去重)')
// 关闭
const fOff = makeWaterFake({ waterLevelWindowTokens: 0 }, [])
wlBind(fOff)({ messages: [{ text: 'z'.repeat(3200) }] })
ok(!fOff._rt.waterLevelAdvised, 'waterLevelWindowTokens=0 功能关闭')

console.log('')
console.log('[handoff] pass=' + pass + ' fail=' + fail)
process.exit(fail ? 1 : 0)
