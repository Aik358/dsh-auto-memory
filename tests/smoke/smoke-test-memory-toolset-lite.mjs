#!/usr/bin/env node
// Guard for memoryToolSet: 'full' | 'lite' — proves the registration-time switch hides exactly the
// declared low-frequency tools, fails closed to 'full', and that the tool-completeness footer never
// advertises a tool that is not registered. Mutation-sensitive like the other CR-10 meta guards.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', '..', 'lib')

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-toolset-lite-'))
const home = path.join(root, 'home'); await fs.mkdir(home, { recursive: true })
const envKeys = ['DSH_HOME', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR']
const previous = Object.fromEntries(envKeys.map(k => [k, process.env[k]]))
for (const key of envKeys) process.env[key] = home
const oldFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

let passed = 0
const ok = (value, label, detail = '') => { assert.ok(value, label); passed++; console.log('PASS ' + label + (detail ? ' => ' + detail : '')) }

const LITE_HIDDEN = ['memory_maintain', 'memory_consolidate', 'memory_upgrade', 'memory_conflict', 'memory_external', 'memory_procedure_list', 'memory_status']
const MUST_KEEP = ['memory_event', 'memory_note', 'memory_log', 'memory_recall', 'memory_read', 'memory_rules', 'memory_user', 'memory_procedure', 'memory_reflect', 'memory_expand', 'memory_trace', 'calendar_add', 'calendar_list', 'calendar_done', 'calendar_remove']

function fakeCtx(registered) {
  return {
    get: () => undefined, on: () => () => {}, effect: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: t => { registered.push(t); return () => {} }, get: () => undefined },
    webServer: { register: () => () => {} },
  }
}

try {
  // ── source-level invariants (cheap, deterministic) ─────────────────────────────────────────────
  const indexSrc = await fs.readFile(path.join(libDir, 'index.js'), 'utf8')
  const setMatch = indexSrc.match(/const MEMORY_TOOLSET_LITE_HIDDEN = new Set\(\[([\s\S]*?)\]\)/)
  ok(!!setMatch, 'LITE-01 MEMORY_TOOLSET_LITE_HIDDEN 常量存在')
  const declared = [...setMatch[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort()
  assert.deepEqual(declared, [...LITE_HIDDEN].sort())
  ok(!declared.includes('memory_reflect'), 'LITE-02 lite 隐藏集刻意不含 memory_reflect（每日反思流程依赖）')
  ok(!declared.some(n => MUST_KEEP.includes(n)), 'LITE-03 lite 隐藏集不含任何必调/按需工具或 calendar_*')
  ok(/memoryToolSet:\s*'full'/.test(indexSrc), 'LITE-04 DEFAULT_CONFIG.memoryToolSet 默认 full（POST /config 白名单可写）')

  // ── behaviour: real registration under default and lite ──────────────────────────────────────
  const { apply, getTestEngine } = await import('../lib/state-engine.mjs')
  globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {}, ref() {} })

  const full = []; apply(fakeCtx(full), {})
  const fullNames = full.map(t => t.name)
  ok(full.length === 22, 'LITE-05 默认注册 22 个工具（与 subprompt-tool-contract 硬约束一致）', 'n=' + full.length)
  ok(LITE_HIDDEN.every(n => fullNames.includes(n)), 'LITE-06 默认模式下 7 个低频工具全部注册（行为逐字节不变）')

  // 配置由引擎在构造时从 <DSH_HOME>/dsh-auto-memory.json 读取（与真实宿主一致），不是 apply 的第二参数
  const cfgPath = path.join(home, 'dsh-auto-memory.json')
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite' }))
  const lite = []; apply(fakeCtx(lite), {})
  const liteNames = lite.map(t => t.name)
  ok(lite.length === 15, 'LITE-07 lite 注册 15 个工具', 'n=' + lite.length)
  ok(LITE_HIDDEN.every(n => !liteNames.includes(n)), 'LITE-08 lite 恰好不注册声明的 7 个工具', LITE_HIDDEN.filter(n => liteNames.includes(n)).join(',') || 'none leaked')
  ok(MUST_KEEP.every(n => liteNames.includes(n)), 'LITE-09 lite 保留全部必调/按需工具与 calendar_*')
  assert.deepEqual([...fullNames].sort(), [...liteNames, ...LITE_HIDDEN].sort())
  ok(true, 'LITE-10 full = lite ∪ 隐藏集（无多余增删）')

  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'tiny' }))
  const bogus = []; apply(fakeCtx(bogus), {})
  await fs.rm(cfgPath, { force: true })
  ok(bogus.length === 22, 'LITE-11 非法取值 fail closed 回 full')

  // ── footer must never advertise an unregistered tool ─────────────────────────────────────────
  const policy = await import(pathToFileURL(path.join(libDir, 'memory-prompt-policy.js')).href)
  const def = policy.buildToolCompletenessFooterPre()
  const lit = policy.buildToolCompletenessFooterPre({ lite: true })
  ok(def.includes('memory_procedure_list') && def.includes('memory_procedure') && def.length <= 320, 'LITE-12 默认 footer 仍含 memory_procedure_list（CR10-02b 兼容）且 ≤320 字符', 'chars=' + def.length)
  ok(!lit.includes('memory_procedure_list') && lit.includes('memory_procedure'), 'LITE-13 lite footer 不再引导 memory_procedure_list，但保留 memory_procedure')
  ok(policy.buildToolCompletenessFooterPre({ promptPolicyMode: 'legacy', lite: true }) === '', 'LITE-14 legacy 模式 footer 仍为空串（不受 lite 影响）')
  ok(!LITE_HIDDEN.some(n => lit.includes(n)), 'LITE-15 lite footer 不提及任何未注册工具')

  // ── mutation sensitivity: break the lite branch in an isolated copy, the guard must go red ───
  const policySrc = await fs.readFile(path.join(libDir, 'memory-prompt-policy.js'), 'utf8')
  const mutated = policySrc.replace('opts.lite === true', 'opts.lite === false')
  assert.notEqual(mutated, policySrc, 'mutation did not apply')
  const mutPath = path.join(root, 'memory-prompt-policy.mutant.mjs')
  await fs.writeFile(mutPath, mutated)
  const mutant = await import(pathToFileURL(mutPath).href)
  let red = false
  try { assert.ok(!mutant.buildToolCompletenessFooterPre({ lite: true }).includes('memory_procedure_list')) } catch { red = true }
  ok(red, 'LITE-16 真执行变异副本：lite 分支改坏后 LITE-13 断言变红')

  // ══════════════════════════════════════════════════════════════════════════════════════════
  // ★PR #630 review 补丁守卫（LITE-17 起）：lite 下**所有模型可见出口**不得引导未注册工具。
  //   主体是**实际渲染产物**（真引擎 + 真配置 + 真渲染函数）；仅 4 处测试中拿不到稳定产物的
  //   出口退化为源码级断言（LITE-29 组内逐条注明）。另有 DEFAULT-REGRESS 组锁默认模式原文。
  // ══════════════════════════════════════════════════════════════════════════════════════════
  const hasHidden = (txt) => LITE_HIDDEN.filter(n => String(txt).includes(n))
  const OLD_NOTES = '## 2026-08-14\n- 无锚点的 legacy 条目\n'

  // lite 配置（默认 promptPolicyMode=unified）：静态纪律与统一写入分支都走生产主路径。
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite' }))
  const liteP = []; apply(fakeCtx(liteP), {})
  const engineL = getTestEngine()
  ok(!!engineL && engineL.config && engineL.config.memoryToolSet === 'lite', 'LITE-17 引擎读到 lite 配置（真配置链）')

  // ① renderMemoryStatic 实际渲染：不含任何隐藏工具名；蒸馏表述与事件视图改写行均 lite 化
  const staticLite = String(engineL.renderMemoryStatic() || '')
  ok(staticLite.length > 500, 'LITE-18a renderMemoryStatic 输出非空', 'chars=' + staticLite.length)
  ok(!hasHidden(staticLite).length, 'LITE-18 renderMemoryStatic（lite）不含 7 个隐藏工具名', hasHidden(staticLite).join(',') || 'clean')
  ok(!staticLite.includes('定期调用 memory_maintain 做 30 天蒸馏'), 'LITE-19 lite 静态纪律：原「定期调用 memory_maintain」引导行已移除')
  ok(staticLite.includes('30 天蒸馏说明：事件视图下仅做只读清点') && !staticLite.includes('memory_maintain 在事件视图下仅做只读清点'), 'LITE-20 lite 事件视图改写行无 memory_maintain（治理策略承担表述）')

  // ② buildWriteRulesTextPre 的 lite 参数（纯函数直调）
  const wrLite = policy.buildWriteRulesTextPre({ mode: 'unified', level: 'full', fallbackMode: 'inbox', projectionMode: 'event_views', lite: true })
  ok(!hasHidden(wrLite).length, 'LITE-21 buildWriteRulesTextPre(lite:true) 不含隐藏工具名', hasHidden(wrLite).join(',') || 'clean')
  ok(wrLite.includes('memory_procedure'), 'LITE-22 lite 写入规则保留已注册的 memory_procedure')

  // ③ renderMemoryDynamic 实际渲染（legacy 笔记 ⇒ 升级提醒段；注入层文本；统一写入指引）。
  //   切 promptPolicyMode=legacy 仅为了让 snapshotInscription 直接进 frame-inscription
  //   （unified 档该层被 buildWriteRulesTextPre 替换，其 lite 化由 LITE-21 单独覆盖）。
  //   ★文件写入后再直接赋值 config 字段：连续 apply 时配置锁忙会降级读**快照缓存**（可能滞后），
  //     文件链的真配置加载已由 LITE-07/11/17 证明；这里只保证渲染读到的 config 与文件一致。
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite', promptPolicyMode: 'legacy' }))
  apply(fakeCtx([]), {})
  engineL.config = Object.assign({}, engineL.config, { memoryToolSet: 'lite', promptPolicyMode: 'legacy' })
  const wsL = path.join(root, 'ws-lite'); await fs.mkdir(wsL, { recursive: true })
  engineL.state.ws = wsL
  const pL = await engineL.resolvePaths(undefined)
  await fs.mkdir(pL.userDir, { recursive: true })
  await fs.mkdir(pL.projectDir, { recursive: true })
  await fs.mkdir(pL.handoffDir, { recursive: true })
  await fs.writeFile(pL.notesPath, OLD_NOTES, 'utf8')
  const agentL = { session: { id: 'sl', header: { cwd: wsL } } }
  await engineL.refresh(agentL)
  const dynLite = String(engineL.renderMemoryDynamic({}) || '')
  ok(dynLite.length > 200, 'LITE-23a renderMemoryDynamic 输出非空', 'chars=' + dynLite.length)
  ok(!hasHidden(dynLite).length, 'LITE-23 renderMemoryDynamic（lite）不含 7 个隐藏工具名', hasHidden(dynLite).join(',') || 'clean')
  ok(dynLite.includes('检测记忆格式 / 能否更新') && dynLite.includes('记忆整理向导') && !dynLite.includes('memory_status({op:"upgrade-plan"})') && !dynLite.includes('派出子代理') && !dynLite.includes('派子代理'), 'LITE-24 lite 升级提醒用真实入口（设置 → 自动记忆 →「检测记忆格式 / 能否更新」→「记忆整理向导」），无白板按钮/工具入口')
  ok(dynLite.includes('① 先定归属'), 'LITE-25 lite 注入层文本（snapshotInscription）已渲染（③ 子句 lite 化由 LITE-23 的隐藏名扫描覆盖）')

  // ③b ★评审 B：renderSlimSnapshotPre 真渲染（legacy 政策档 ⇒ 维护块走 L('snapshotSlimMaintain')）
  //     —— human_slim 档的维护块需规则层非空才渲染，不稳定；精简快照是评审给出的等价触发点。
  const slimOut = String(engineL.renderSlimSnapshotPre(wsL, agentL) || '')
  ok(slimOut.length > 100 && slimOut.includes('查状态用 memory_read(kind="overview")。') && !slimOut.includes('查状态用 memory_status。'), 'LITE-25b slim 快照真渲染：memory_status 引导已 lite 化', 'len=' + slimOut.length)
  ok(slimOut.includes('多步任务跑通后直接 memory_procedure 写入技能库；') && !hasHidden(slimOut).length, 'LITE-25c slim 快照真渲染无隐藏工具名且 procedure_list 引导已 lite 化', hasHidden(slimOut).join(',') || 'clean')

  // ③c ★评审 D：注册期置位优先 —— apply 后热改 config.memoryToolSet 不影响文案出口（与实际注册对齐）
  engineL.config = Object.assign({}, engineL.config, { memoryToolSet: 'full' })
  const staticHot = String(engineL.renderMemoryStatic() || '')
  engineL.config = Object.assign({}, engineL.config, { memoryToolSet: 'lite', promptPolicyMode: 'legacy' })
  ok(!hasHidden(staticHot).length && staticHot.includes('30 天蒸馏由定时任务自动执行'), 'LITE-25d 热改 config 为 full 后文案仍按注册期 lite 输出（isLiteToolSetPre 注册期优先）')

  // ④ upgrade done/failed 提醒（构造 upgradeState，ack 引导不得再出现）
  // ★评审 E2：lite 下向导/GUI 仍可发起升级 ⇒ done/failed 照旧渲染（保留 summary/error 与汇报纪律），
  //   只去掉 memory_upgrade ack 死胡同句。
  engineL.state.upgradeState = { phase: 'done', notified: false, summary: '整理了 3 条' }
  const dynDone = String(engineL.renderMemoryDynamic({}) || '')
  ok(dynDone.includes('[★记忆整理完成]') && dynDone.includes('请向用户汇报成果') && dynDone.includes('整理了 3 条') && !dynDone.includes('memory_upgrade') && dynDone.includes('lite 工具集无 ack 入口'), 'LITE-26 lite done 提醒保留汇报纪律与摘要，ack 句为诚实说明（无 ack 入口，提醒会重复）')
  engineL.state.upgradeState = { phase: 'failed', notified: false, error: 'x' }
  const dynFailed = String(engineL.renderMemoryDynamic({}) || '')
  ok(dynFailed.includes('[★记忆整理失败]') && dynFailed.includes('请告知用户') && !dynFailed.includes('memory_upgrade') && dynFailed.includes('lite 工具集无 ack 入口') && !dynFailed.includes('可重新 start') && dynFailed.includes('可在记忆整理向导中重新发起'), 'LITE-27 lite failed 提醒保留汇报纪律，去掉 start/ack 隐藏工具词，给出向导内重发起路径')
  engineL.state.upgradeState = null

  // ⑤ memory_recall scope=archive 空文案 —— **源码级**：engine.recall 内部用动态
  //   import('./recall-passages.js')，state-engine 的临时副本目录解析不到该相对模块
  //   （实测 ERR_MODULE_NOT_FOUND），真调用不可达 ⇒ 锁 lite/默认双分支文案都在。
  const srcArch = await fs.readFile(path.join(libDir, 'index.js'), 'utf8')
  ok(srcArch.includes('暂无归档文件（历史不足 30 天）。') && srcArch.includes('暂无归档文件（尚未跑过 memory_maintain，或本工作区历史不足）。'), 'LITE-28 recall archive 空文案 lite/默认双分支都在（源码级，动态 import 致真调用不可达）')

  // ⑥ 源码级断言（测试中拿不到稳定渲染产物的 4 处，注明原因）：
  //   a. memory_read kind=archive 空目录文案 —— 在 defineTool 闭包内，execute 依赖 exec 上下文，
  //      本套件 fakeCtx 下不稳定 ⇒ 源码级锁 lite 分支存在且默认分支原文保留；
  //   b. attachConflictReminderPre 冲突裁决提示 —— 模块内函数未导出（state-engine 只导出 apply 等）；
  //   c. memory_event 旧形状提示 —— 在工具 handler 闭包内，触发需要构造旧形状事件盘状态；
  //   d. archive-dump HTML 注释 —— 文件写入侧（笔记压缩溢出路径），非提示渲染函数。
  const srcLite = await fs.readFile(path.join(libDir, 'index.js'), 'utf8')
  ok(srcLite.includes("'(历史不足 30 天)'") && srcLite.includes("'(尚未跑过 memory_maintain,或本工作区历史不足 30 天)'"), 'LITE-29a 源码级：memory_read archive 空文案 lite/默认双分支都在')
  ok(srcLite.includes('冲突请在『记忆』面板的『冲突处置』页签裁定') && srcLite.includes('用 memory_conflict(action=resolve, choice 选右侧)'), 'LITE-29b 源码级：冲突裁决提示 lite/默认双分支都在（lite 走『记忆』面板的『冲突处置』页签）')
  ok(srcLite.includes('请先在设置 → 自动记忆 点「检测记忆格式 / 能否更新」打开「记忆整理向导」完成记忆基座升级') && srcLite.includes('请先用 memory_upgrade（action:start）'), 'LITE-29c 源码级：memory_event 旧形状提示 lite/默认双分支都在')
  ok(srcLite.includes('恢复前请用 memory_read 人工核对') && srcLite.includes('恢复前请用 memory_status 或 read 人工核对'), 'LITE-29d 源码级：archive-dump 注释 lite/默认双分支都在')
  // ★评审 H：精确调用点计数 —— 去整行注释、去函数定义行后，liteAdaptPromptLayerTextPre 的调用行必须恰为 6 处
  const adaptCallLines = srcLite.split('\n').filter((ln) => {
    const t = ln.trim()
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false
    if (!ln.includes('liteAdaptPromptLayerTextPre')) return false
    if (ln.includes('function liteAdaptPromptLayerTextPre')) return false
    return true
  }).length
  ok(adaptCallLines === 6, 'LITE-29e 源码级：liteAdaptPromptLayerTextPre 调用点精确 6 处（去注释/定义后）', 'n=' + adaptCallLines)
  // ★终审：done/failed lite 诚实句与默认 ack 原文双分支都在（源码级）
  ok(srcLite.split('lite 工具集无 ack 入口，本提醒会重复出现；如需关闭，切回 full 工具集（重启生效）后 ack。').length - 1 === 2 && srcLite.includes('汇报后调用 memory_upgrade({ action: "ack" }) 关闭本提醒。') && srcLite.includes("'可重新 start'"), 'LITE-33 源码级：done/failed lite 诚实句×2 + 默认 ack/start 原文都在')
  // ★评审 C：memory_procedure（注册工具）失败文案 lite/默认双分支
  ok(srcLite.includes('lite 工具集下无浏览入口，请向用户确认后直接指定 procedureId。') && srcLite.includes('可先用 memory_procedure_list 查 id。') && srcLite.includes('可先用 memory_procedure_list 浏览现有条目。'), 'LITE-29f 源码级：memory_procedure 失败文案 lite/默认双分支都在')
  // ★评审 F：unit-delivery READ_POINTER lite 化（源码级双分支 + 注册循环调用点）
  const udSrc = await fs.readFile(path.join(libDir, 'injection', 'unit-delivery.js'), 'utf8')
  ok(udSrc.includes('READ_POINTER.externalMemory = lite === true ? \'memory_read(kind="overview")\' : \'memory_external\'') && udSrc.includes("externalMemory: 'memory_external'") && srcLite.includes('setUnitDeliveryLitePre(_toolSetMode === \'lite\')'), 'LITE-29g 源码级：unit-delivery pointer lite 双分支（kind 必填全形态）+ 注册循环调用点都在')

  // ── DEFAULT-REGRESS：默认模式（无配置文件）原文字节不变（上游测试锁的三条 + 本补丁新增出口）──
  // ★连续 apply 可能因配置锁忙读到滞后快照 ⇒ 重试至多 3 次直到恢复 full（22 工具）。
  let fullR = []
  for (let attempt = 0; attempt < 3; attempt++) {
    await fs.rm(cfgPath, { force: true })
    fullR = []; apply(fakeCtx(fullR), {})
    if (fullR.length === 22) break
  }
  ok(fullR.length === 22, 'DEFAULT-REGRESS-0 默认模式恢复注册 22 个工具')
  // 防御性对齐内存配置到默认值（文件链已由 REGRESS-0 工具数证明；防锁忙快照路径残留上一节的直接赋值）。
  engineL.config = Object.assign({}, engineL.config, { memoryToolSet: 'full', promptPolicyMode: 'unified' })
  const staticDef = String(engineL.renderMemoryStatic() || '')
  ok(staticDef.includes('memory_maintain 在事件视图下仅做只读清点'), 'DEFAULT-REGRESS-1 默认静态文案「memory_maintain 在事件视图下仅做只读清点」字节不变')
  ok(staticDef.includes('也可调用 memory_external 查看并接入外部记忆') && staticDef.includes('也可调用 memory_consolidate 让 AI 读日志发散提炼长期要点'), 'DEFAULT-REGRESS-2 默认静态文案 memory_external/memory_consolidate 引导字节不变')
  const dynDef = String(engineL.renderMemoryDynamic({}) || '')
  ok(dynDef.includes('memory_status({op:"upgrade-plan"})'), 'DEFAULT-REGRESS-3 默认升级提醒仍含 memory_status({op:"upgrade-plan"}) 工具入口')
  ok(srcLite.includes('③ 多步先 memory_procedure_list，按 successCriteria 验收。'), 'DEFAULT-REGRESS-4 DEFAULT_PROMPT_LAYERS 常量未改（client.js 逐键镜像契约）')
  const wrDef = policy.buildWriteRulesTextPre({ mode: 'unified', level: 'full', fallbackMode: 'inbox', projectionMode: 'event_views' })
  ok(wrDef.includes('多步任务先 memory_procedure_list 查技能库。'), 'DEFAULT-REGRESS-5 buildWriteRulesTextPre 默认输出仍含 memory_procedure_list 引导')
  // ★评审 E（默认侧）：done/failed 提醒在默认模式照旧渲染且保留 ack 引导原文
  engineL.state.upgradeState = { phase: 'done', notified: false, summary: 's' }
  const dynDefDone = String(engineL.renderMemoryDynamic({}) || '')
  engineL.state.upgradeState = { phase: 'failed', notified: false, error: 'e' }
  const dynDefFailed = String(engineL.renderMemoryDynamic({}) || '')
  engineL.state.upgradeState = null
  ok(dynDefDone.includes('[★记忆整理完成]') && dynDefDone.includes('memory_upgrade({ action: "ack" })') && dynDefFailed.includes('[★记忆整理失败]') && dynDefFailed.includes('memory_upgrade({ action: "ack" })'), 'DEFAULT-REGRESS-6 默认模式 done/failed 提醒与 ack 引导原文不变')
  // ★评审 H：默认注入层常量锁（snapshotSlimMaintain 两处引导 + snapshotInscription ③ 子句原文）
  ok(srcLite.includes('多步任务前先 memory_procedure_list 查技能库；') && srcLite.includes('查状态用 memory_status。'), 'DEFAULT-REGRESS-7 snapshotSlimMaintain 常量原文未改（memory_procedure_list / memory_status 引导保留）')
  // ★评审 H：默认渲染产物哈希/长度锁（write-sop-flow.mjs:103-108 同款写法）——
  //   本补丁系列任何触碰默认输出的改动都必须同步更新这两个锁，属有意为之。
  ok(crypto.createHash('sha256').update(staticDef, 'utf8').digest('hex') === 'fe1bec14468881c945b18933070918d71a642ea11d8fd460015bbf871ec51169', 'DEFAULT-REGRESS-8 默认 renderMemoryStatic 输出 SHA256 锁')
    // ★评审 H2：tmp 路径长度随机 ⇒ 先把 ws 路径归一化为定长占位再锁长度（REGRESS-8 静态 SHA 不含路径，保留）。
  const dynDefNorm = dynDef.split(wsL).join('<WS>')
  ok(dynDefNorm.length === 7565, 'DEFAULT-REGRESS-9 默认 renderMemoryDynamic 输出长度锁（ws 归一化）', 'len=' + dynDefNorm.length)

  // ── 变异敏感：隔离副本改坏 isLiteToolSetPre ⇒ LITE-18 / LITE-23 断言必须变红 ──────────────
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite' }))
  // ★评审 D 后 lite 判定以注册期置位为准 ⇒ 变异目标改为注册循环的置位行（改坏后文案出口退回默认）
  assert.notEqual(srcLite.includes("_memoryToolSetLiteActive = _toolSetMode === 'lite'"), false, '变异锚点存在')
  const mutSrc = srcLite.replace("_memoryToolSetLiteActive = _toolSetMode === 'lite'", "_memoryToolSetLiteActive = false")
  assert.notEqual(mutSrc, srcLite, 'index mutation did not apply')
  const mutIndexPath = path.join(root, 'index.mutant.js')
  await fs.writeFile(mutIndexPath, mutSrc)
  process.env.DAM_STATE_ENGINE_SOURCE = mutIndexPath
  let seMutant
  try {
    seMutant = await import(pathToFileURL(path.join(here, '..', 'lib', 'state-engine.mjs')).href + '?mut-lite-prompt')
  } finally { delete process.env.DAM_STATE_ENGINE_SOURCE }
  const mutTools = []; seMutant.apply(fakeCtx(mutTools), {})
  const engineM = seMutant.getTestEngine()
  ok(engineM.config && engineM.config.memoryToolSet === 'lite' && mutTools.length === 15, 'LITE-30a 变异引擎仍正确读到 lite 配置并注册 15 工具（注册链不依赖被测判定）')
  const staticMut = String(engineM.renderMemoryStatic() || '')
  ok(hasHidden(staticMut).length > 0, 'LITE-30 变异敏感：isLiteToolSetPre 改坏后 lite 静态文本重现隐藏工具名（LITE-18 必红）', hasHidden(staticMut).slice(0, 3).join(','))
  let dynMut = ''
  try { dynMut = String(engineM.renderMemoryDynamic({}) || '') } catch (e) { dynMut = 'THREW: ' + (e && e.message) }
  ok(hasHidden(dynMut).length > 0, 'LITE-31 变异敏感：改坏后 lite 动态注入重现 memory_procedure_list 引导（LITE-23 必红）', hasHidden(dynMut).slice(0, 3).join(',') || dynMut.slice(0, 60))

  // ★终审变异敏感：隔离副本里删掉 done 段 lite 诚实句 ⇒ LITE-26 正向断言必红
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite' }))
  const ackSentence = 'lite 工具集无 ack 入口，本提醒会重复出现；如需关闭，切回 full 工具集（重启生效）后 ack。'
  assert.notEqual(srcLite.includes(ackSentence), false, 'E2 变异锚点存在')
  const mutSrc2 = srcLite.replace(ackSentence, '')
  assert.notEqual(mutSrc2, srcLite, 'E2 mutation did not apply')
  const mutPath2 = path.join(root, 'index.mutant-e2.js')
  await fs.writeFile(mutPath2, mutSrc2)
  process.env.DAM_STATE_ENGINE_SOURCE = mutPath2
  let seMut2
  try {
    seMut2 = await import(pathToFileURL(path.join(here, '..', 'lib', 'state-engine.mjs')).href + '?mut-e2')
  } finally { delete process.env.DAM_STATE_ENGINE_SOURCE }
  seMut2.apply(fakeCtx([]), {})
  const engineM2 = seMut2.getTestEngine()
  engineM2.state.upgradeState = { phase: 'done', notified: false, summary: 's' }
  let dynMut2 = ''
  try { dynMut2 = String(engineM2.renderMemoryDynamic({}) || '') } catch (e) { dynMut2 = 'THREW: ' + (e && e.message) }
  ok(dynMut2.includes('[★记忆整理完成]') && !dynMut2.includes('lite 工具集无 ack 入口'), 'LITE-32 变异敏感：删掉 done 段 lite 诚实句后 LITE-26 正向断言变红', dynMut2.slice(0, 50))

  console.log(`[memory-toolset-lite] ALL ${passed} PASSED`)
} finally {
  globalThis.fetch = oldFetch
  for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key] }
  await fs.rm(root, { recursive: true, force: true }).catch(() => {})
}
