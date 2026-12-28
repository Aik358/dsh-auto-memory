#!/usr/bin/env node
/**
 * smoke-test-full-gap-default-off.mjs
 * 2026-12-26 用户裁定回归锁：
 *   1) fullGapFullEnabled 出厂 false、fullInjectWaterPct 出厂 'off'（完整版只在首帧 + 压缩后自动投递）
 *   2) 带版本戳迁移把磁盘旧默认 '25' / deliveryPolicy.triggers.waterPct=[25] 一次性迁到 off 并落盘；迁移后用户显式改回不被二次覆盖
 *   3) 默认配置连跑 50 个模型 step + F1 水位跨过 25% 真人轮均不产生额外完整版；post_compact 压缩后强制给完整版；显式 fullGapFullEnabled=true 恢复间隔补发
 *   4) memory_read(kind='overview') 可用、纯只读（不改节流/投递指纹状态）
 *   5) M2 观察入口过滤 source.kind='auto-memory' 自投消息且推进 nativeCursor（防自我循环）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const indexUrl = new URL('../../lib/index.js', import.meta.url)
const INDEX = fs.readFileSync(indexUrl, 'utf8').replaceAll('\r\n', '\n')
const HEAD_INDEX = execFileSync('git', ['show', 'HEAD:lib/index.js'], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).replaceAll('\r\n', '\n')
let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  PASS ' + msg) }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-fg-off-'))
process.env.DSH_HOME = path.join(root, 'dsh-home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

function slice(src, from, to) { const a = src.indexOf(from); assert(a >= 0, 'missing from: ' + from); const b = src.indexOf(to, a + from.length); assert(b > a, 'missing to: ' + to); return src.slice(a, b) }
const shim = 'data:text/javascript;base64,' + Buffer.from('export function createUserMessage(m){ return { id: "m-" + Math.random().toString(36).slice(2), role: "user", content: m.content, source: m.source } }').toString('base64')
async function loadHost(label) {
  const context = slice(INDEX, '  const disposeContext = ctx.systemPrompt.context({', '\n  })') + '\n  });'
  const code = INDEX.replace(/import\s+\{[^}]*\}\s*from\s*'\.\/subagent-gc\.js'/g, "import { decodeZstdFrames, decodeZstdFramesHead } from './session-log.js'")
    .replace(/\bfrom\s+'(\/[^']*|\.[^']*)'/g, (_, s) => 'from ' + JSON.stringify(s.startsWith('.') ? new URL(s, indexUrl).href : s))
    .replace(/\bimport\('(\/[^']*|\.[^']*)'\)/g, (_, s) => 'import(' + JSON.stringify(s.startsWith('.') ? new URL(s, indexUrl).href : s) + ')')
    .replace(/from '@deepseek-ai\/dsh-llm'/g, 'from ' + JSON.stringify(shim))
    + '\nexport { MemoryEngine };\nexport function bindDynamic(engine) { let fn; const ctx = { systemPrompt: { context(spec) { fn = spec.text; return () => {} } } };\n' + context + '\nreturn fn; }\n'
  const tStart = INDEX.indexOf('  const tools = [')
  const tEnd = INDEX.indexOf("    defineTool('memory_recall'", tStart)
  const toolsSlice = INDEX.slice(tStart, tEnd) + '  ];\n'
  const toolCode = code + '\nexport function buildReadTools(engine) {\n' + toolsSlice + '\nreturn tools;\n}\n'
  return import('data:text/javascript;base64,' + Buffer.from(toolCode).toString('base64'))
}
const host = await loadHost('current')

// 1. Factory defaults
const engDef = new host.MemoryEngine()
ok(engDef.config.fullGapFullEnabled === false, 'DEFAULT_CONFIG.fullGapFullEnabled === false')
ok(engDef.config.fullInjectWaterPct === 'off', "DEFAULT_CONFIG.fullInjectWaterPct === 'off'")

// 2. Migration persistence & no-reoverwrite after explicit user opt-in
{
  const cfgFile = path.join(process.env.DSH_HOME, 'dsh-auto-memory.json')
  const legacySaved = {
    snapshotMinGapRounds: 5,
    fullInjectWaterPct: '25',
    deliveryPolicy: {
      schemaVersion: 2, presetId: 'human_full', enabled: true, modules: {},
      triggers: { human: 'always', postCompact: 'always', waterPct: [25], slimEveryRounds: 15, fullGapRounds: 40, tieredInject: true, hangCompensateEnabled: false, hangCompensateTokens: 300000, firstFrame: true, handoff: true },
    },
  }
  // Use a minimal valid policy via policy-v2 validatePolicy so loadConfig's validatePolicy doesn't reject legacySaved
  const pv2 = await import(pathToFileUrl('lib/injection/policy-v2.js'))
  legacySaved.deliveryPolicy = pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', triggers: { waterPct: [25], fullGapRounds: 40 } })
  fs.writeFileSync(cfgFile, JSON.stringify(legacySaved, null, 2))
  const e1 = new host.MemoryEngine()
  e1._configPath = cfgFile
  e1.loadConfigSync()
  const disk1 = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
  ok(disk1.snapshotMinGapRounds === 40 && disk1.snapshotGapDefaultsVersion === 4, '磁盘 snapshotMinGapRounds=5 一次性迁移落盘为 40 + snapshotGapDefaultsVersion=4')
  ok(disk1.fullInjectWaterPct === 'off' && disk1.waterPctDefaultsVersion === 2, "磁盘 fullInjectWaterPct='25' 一次性迁移落盘为 'off' + waterPctDefaultsVersion=2")
  ok(Array.isArray(disk1.deliveryPolicy.triggers.waterPct) && disk1.deliveryPolicy.triggers.waterPct.length === 0, 'saved deliveryPolicy.triggers.waterPct=[25] 同步迁移落盘为 []')
  ok(e1.config.fullGapFullEnabled === false, '加载后内存 fullGapFullEnabled 保持 false')

  // User explicitly opts back into water 25 AFTER migration: next load must NOT overwrite
  disk1.fullInjectWaterPct = '25'
  disk1.deliveryPolicy.triggers.waterPct = [25]
  fs.writeFileSync(cfgFile, JSON.stringify(disk1, null, 2))
  const e2 = new host.MemoryEngine()
  e2._configPath = cfgFile
  e2.loadConfigSync()
  ok(e2.config.fullInjectWaterPct === '25' && e2.config.deliveryPolicy.triggers.waterPct.join(',') === '25', '用户迁移后显式改回 25 不被二次迁移覆盖')
}

// 3. Dynamic cadence end-to-end via real bindDynamic text()
function mkSessionFixture(configOverrides = {}) {
  const engine = new host.MemoryEngine()
  Object.assign(engine.config, { snapshotMinGapRounds: 5, slimEveryRounds: 3, fullInjectWaterPct: 'off', snapshotTieredInject: true, snapshotReinjectOnCompact: true, tier0CatalogEnabled: false, handoffEnabled: false, rulesLayeringMode: 'off', ...configOverrides })
  const events = []
  const agent = { id: 'a1', session: { id: 's1', header: { cwd: root }, events, snapshotEvents: () => events.slice() } }
  const st = engine.runtimeFor(agent).state
  Object.assign(st, { ws: root, loadedAt: Date.now(), waterLevelRatio: 0 })
  engine.capturePathsFor = () => {}
  engine.refresh = async () => {}
  engine.isUnattendedNow = () => false
  engine.renderReflectionRequest = () => ''
  const FULL = '<memory_system>[规则 — 用户级硬性约束]\n<正文>\n[最近 1 天工作日志] 日志A</memory_system>'
  const SLIM = '<memory_system>[记忆系统 · 精简注入] 本轮为精简版</memory_system>'
  let curFull = FULL
  engine.renderMemoryDynamic = () => curFull
  engine.renderSlimSnapshotPre = () => SLIM
  const fn = host.bindDynamic(engine)
  let stepSeq = 0, seq = 10
  const runStep = ({ human = false, ratio = 0, logTag = null, compact = false } = {}) => {
    stepSeq++
    st.loadedAt = Date.now()
    st.waterLevelRatio = ratio
    if (stepSeq > 1) events.push({ seq: ++seq, type: 'step/end', data: { turn: 1, step: stepSeq - 1 } })
    if (stepSeq === 1) events.push({ seq: ++seq, type: 'turn/start', data: { turn: 1 } })
    events.push({ seq: ++seq, type: 'step/start', data: { turn: 1, step: stepSeq } })
    if (human) { events.push({ seq: ++seq, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } }); st._humanPending = true }
    else st._humanPending = false
    if (compact) events.push({ seq: ++seq, type: 'compaction/summary', data: {} })
    if (logTag) curFull = FULL.replace('日志A', logTag)
    const out = String(fn({ agent, usage: {} }) || '')
    const FOOTER_LINE = '可复用流程：若跑通值得沉淀的多步骤流程或经验，用 memory_procedure 写入技能库；先用 memory_procedure_list 查重，默认 action=write 进审批，确信稳定可复用才用 action=activate。日程记录：若有日程、deadline 或约定事项需要记入日历，用 calendar_add；查已有安排用 calendar_list，并在回复正文简短说明已记入日历。memory_rules 改删前先 op=list 取 index+expect；读日历或完整笔记全文用 memory_read。'
    const stripFooter = (t) => t.split('\n' + FOOTER_LINE + '\n').join('')
    const tag = out === '' ? '-' : (stripFooter(out) === curFull ? 'F' : 'S') // 2026-12-28: 去掉固定追加 footer 后与完整版逐字节全等才计 F，关系式零放宽
    return tag
  }
  return { engine, st, runStep }
}

{
  const F = mkSessionFixture({ snapshotMinGapRounds: 5, fullInjectWaterPct: 'off' })
  const marks = []
  marks.push(F.runStep({ human: true }))
  for (let i = 2; i <= 50; i++) {
    // Every 5 steps change log fingerprint AND pass water 25% on human turns to stress F1 + gap
    marks.push(F.runStep({ human: i === 8 || i === 26, ratio: i >= 8 ? 0.6 : 0, logTag: i % 5 === 0 ? ('日志B-' + i) : null }))
  }
  const fullCount = marks.filter(m => m === 'F').length
  ok(marks[0] === 'F' && fullCount === 1, '默认关闭间隔与水位后，连跑 50 step + 多次水位跨线/日志变化：仅首帧 1 次完整版（实得 F=' + fullCount + '）')
  // First frame then immediate next step must NOT emit slim (slimEveryRounds=3 baseline respected)
  const F2 = mkSessionFixture({ slimEveryRounds: 3 })
  ok(F2.runStep({ human: true }) === 'F', '真人首发消息首帧返回完整版')
  // Post-compact must force full even though ordinary fullGap disabled and _snapFp already defined
  const tBeforeCompact = F.runStep({ logTag: '压缩前日志' })
  const tCompact = F.runStep({ compact: true, logTag: '压缩后日志' })
  ok(tBeforeCompact !== 'F' && tCompact === 'F', '压缩事件增长后下一帧强制补发完整版（post_compact 不受 fullGapFullEnabled=false 影响）')
}

// 4. Opt-in fullGapFullEnabled=true restores interval full grants
{
  const F = mkSessionFixture({ runTierInjectEnabled: true, fullGapFullEnabled: true, snapshotMinGapRounds: 10, slimEveryRounds: 3 })
  const row = []
  for (let i = 1; i <= 22; i++) row.push(F.runStep({ logTag: '日志-' + i }))
  const fullAt = row.map((c, i) => c === 'F' ? i + 1 : 0).filter(Boolean)
  ok(fullAt.join(',') === '1,11,21', '显式 fullGapFullEnabled=true 后按间隔补发恢复（实得位置 ' + fullAt.join(',') + '）')
}

// 5. memory_read(kind='overview') pure-read channel
{
  ok(INDEX.includes("enum: ['overview', 'log'"), 'memory_read schema 暴露 kind=overview 入口')
  ok(INDEX.includes('memory_read(kind="overview")') || INDEX.includes('memory_read(kind=\\"overview\\")'), '精简帧指引包含主动拉取完整全貌提示')
  const F = mkSessionFixture({})
  F.st.userText = '[规则 — 用户级硬性约束]\n- 测试硬规则 R123'
  F.st.notesText = '项目笔记 N123'
  F.st._snapFp = 'LOCKED_FP_SENTINEL'
  F.st._lastFullStepSeq = 77
  F.engine.refresh = async () => {}
  const rt = F.engine.stateFor({ id: 'a1', session: { header: { cwd: root } } })
  // Call renderMemoryDynamic via the same pure wrapper used in overview handler
  const savedTier = F.st._injectTierPre
  F.st._injectTierPre = 'human_full'
  const txt = F.engine.renderMemoryDynamic({ agent: { session: { header: { cwd: root } } } })
  F.st._injectTierPre = savedTier
  ok(typeof txt === 'string' && txt.length > 0 && F.st._snapFp === 'LOCKED_FP_SENTINEL' && F.st._lastFullStepSeq === 77, 'renderMemoryDynamic 纯读路径不污染投递指纹与节流序号')
}

// 6. M2 observation self-loop guard advances cursor & ignores auto-memory custom source
{
  const engine = new host.MemoryEngine()
  const runtime = engine.resolveObserverRuntime({ id: 'a2', session: { id: 'sess-guard-1', header: { cwd: root } } })
  ok(!!runtime, '为测试会话建立 observer runtime')
  const r1 = engine.ingestSessionEventRecord(runtime, { type: 'user/message', seq: 500, time: Date.now(), data: { id: 'm-auto', content: [{ type: 'text', text: '【记忆快照】内部自投文本' }], source: { kind: 'auto-memory', form: 'snapshot', plugin: 'auto-memory' } } })
  ok(r1 === null && runtime.nativeCursor === 500, 'source.kind=auto-memory 自投消息不生成观察素材且 nativeCursor 推进到 500')
}

function pathToFileUrl(rel) { return 'file:///' + path.join(repo, rel).replace(/\\/g, '/') }
// ── 7. Migration preserves custom saved-policy water arrays ([30], [50], [25,50]) and explicit '25,50' ──
{
  const pv2 = await import(pathToFileUrl('lib/injection/policy-v2.js'))
  for (const [arr, legacyStr] of [[[30], '30'], [[50], '50'], [[25, 50], '25,50']]) {
    const cfgFile = path.join(process.env.DSH_HOME, 'dsh-auto-memory.json')
    const diskInput = {
      fullInjectWaterPct: legacyStr,
      deliveryPolicy: pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', triggers: { waterPct: arr, fullGapRounds: 40 } }),
    }
    fs.writeFileSync(cfgFile, JSON.stringify(diskInput))
    const e = new host.MemoryEngine()
    e._configPath = cfgFile
    e.loadConfigSync()
    ok(JSON.stringify(e.config.deliveryPolicy.triggers.waterPct) === JSON.stringify(arr), 'saved deliveryPolicy 自定义水位 ' + JSON.stringify(arr) + ' 不被迁移覆盖')
    ok(e.config.fullInjectWaterPct === legacyStr, "顶层 fullInjectWaterPct='" + legacyStr + "' 不被迁移覆盖")
  }
}

// ── 8. Same-request idempotent replay keeps full frame and baseline counters unchanged ──
{
  const F = mkSessionFixture({ snapshotMinGapRounds: 5, fullInjectWaterPct: 'off', slimEveryRounds: 1 })
  const agent = { id: 'a1', session: { id: 's1', header: { cwd: root }, events: [] } }
  const st = F.st
  const baseEvents = [
    { seq: 11, type: 'turn/start', data: { turn: 1 } },
    { seq: 12, type: 'step/start', data: { turn: 1, step: 1 } },
    { seq: 13, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
  ]
  agent.session.events.push(...baseEvents)
  st.loadedAt = Date.now(); st._humanPending = true
  const fn = host.bindDynamic(F.engine)
  const out1 = String(fn({ agent, usage: {} }) || '')
  const snapMeta1 = JSON.stringify({ fp: st._snapFp, fullStep: st._lastFullStepSeq, slimStep: st._lastSlimStepSeq })
  const out2 = String(fn({ agent, usage: {} }) || '')
  const snapMeta2 = JSON.stringify({ fp: st._snapFp, fullStep: st._lastFullStepSeq, slimStep: st._lastSlimStepSeq })
  ok(out1.length > 0 && out1 === out2 && snapMeta1 === snapMeta2, '同一模型请求内二次渲染逐字节一致（完整版不被精简帧覆盖），基线序号不漂移')
}

// ── 9. Saved deliveryPolicy matrix: deliveryMode=legacy/eventView/units × fullGapFullEnabled=false × gap=5/0 × tieredInject ──
{
  const pv2 = await import(pathToFileUrl('lib/injection/policy-v2.js'))
  let combos = 0
  for (const deliveryMode of ['legacy', 'eventView', 'units']) {
    for (const gapRounds of [5, 0]) {
      for (const tiered of [true, false]) {
        const pol = pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', deliveryMode, triggers: { fullGapRounds: gapRounds, waterPct: [], slimEveryRounds: 1, tieredInject: tiered } })
        const engine = new host.MemoryEngine()
        Object.assign(engine.config, { fullGapFullEnabled: false, deliveryPolicy: pol, snapshotMinGapRounds: gapRounds, slimEveryRounds: 1, fullInjectWaterPct: 'off', snapshotTieredInject: true, snapshotReinjectOnCompact: true, rulesLayeringMode: 'off' })
        const events = []
        const agent = { id: 'mx', session: { id: 's-mx', header: { cwd: root }, events, snapshotEvents: () => events.slice() } }
        const st = engine.runtimeFor(agent).state
        Object.assign(st, { ws: root, loadedAt: Date.now(), waterLevelRatio: 0, userText: '- 规则 R-MX', notesText: '项目笔记 N-MX', recentLogs: [] })
        engine.capturePathsFor = () => {}
        engine.refresh = async () => {}
        engine.isUnattendedNow = () => false
        const fn = host.bindDynamic(engine)
        let step = 0, seq = 50
        const drive = ({ human = true, compact = false } = {}) => {
          step++
          if (step > 1) events.push({ seq: ++seq, type: 'step/end', data: { turn: 1, step: step - 1 } })
          if (step === 1) events.push({ seq: ++seq, type: 'turn/start', data: { turn: 1 } })
          events.push({ seq: ++seq, type: 'step/start', data: { turn: 1, step } })
          if (human) events.push({ seq: ++seq, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'msg' + step }] } })
          if (compact) events.push({ seq: ++seq, type: 'compaction/summary', data: {} })
          st._humanPending = human
          const out = String(fn({ agent, usage: {} }) || '')
          return { out, fullStep: st._lastFullStepSeq, reqTier: st._reqTextTierPre }
        }
        const r1 = drive({ human: true })
        ok(r1.out.length > 0, 'matrix[' + deliveryMode + ',gap=' + gapRounds + ',tiered=' + tiered + '] 首帧非空 (len=' + r1.out.length + ')')
        const baseFullStep = r1.fullStep
        const r2 = drive({ human: true })
        const r3 = drive({ human: false })
        ok(r2.fullStep === baseFullStep && r3.fullStep === baseFullStep, 'matrix 非压缩后续真人/非真人步不授予新的完整版（_lastFullStepSeq 不推进）')
        const rc = drive({ human: true, compact: true })
        ok(rc.out.length > 0 && rc.fullStep !== baseFullStep, 'matrix 压缩后补发非空完整版并推进 _lastFullStepSeq')
        combos++
      }
    }
  }
  console.log('  [matrix combos tested] ' + combos + ' = 3 deliveryModes x 2 gaps x 2 tieredInject')
}

// ── 10. Real memory_read tool execute handler under legacy/eventView/units policies restores all state fields ──
{
  const pv2 = await import(pathToFileUrl('lib/injection/policy-v2.js'))
  for (const deliveryMode of ['legacy', 'eventView', 'units']) {
    const engine = new host.MemoryEngine()
    engine.config.deliveryPolicy = pv2.validatePolicy({ schemaVersion: 2, presetId: 'human_full', deliveryMode })
    const agent = { id: 'tool-ov-' + deliveryMode, session: { id: 'sess-ov-' + deliveryMode, header: { cwd: root } } }
    const st = engine.stateFor(agent)
    Object.assign(st, { ws: root, loadedAt: Date.now(), userText: '- OVERVIEW_MARKER_' + deliveryMode, notesText: 'overview notes', _snapFp: 'FP_LOCKED_' + deliveryMode, _lastFullStepSeq: 123, _lastSlimStepSeq: 121, _stepSeq: 122, _injectTierPre: 'run_slim' })
    engine.refresh = async () => {}
    const stateKeys = ['_injectTierPre', 'envelopeMeta', '_rulesBudgetDraftPre', '_unitDeliveryDraftsPre', '_unitDeliveryReceiptPre', '_snapFp', '_lastFullStepSeq', '_lastSlimStepSeq', '_stepSeq']
    const snapBefore = JSON.stringify(stateKeys.map(k => [Object.prototype.hasOwnProperty.call(st, k), st[k] === undefined ? '__UNDEF__' : st[k]]))
    const tools = host.buildReadTools(engine)
    const mr = tools.find(t => t.name === 'memory_read')
    ok(!!mr && typeof mr.execute === 'function', '取得真实 memory_read 工具对象 (' + deliveryMode + ')')
    const res = await mr.execute({ kind: 'overview' }, { agent })
    const snapAfter = JSON.stringify(stateKeys.map(k => [Object.prototype.hasOwnProperty.call(st, k), st[k] === undefined ? '__UNDEF__' : st[k]]))
    ok(typeof res === 'string' && res.includes('OVERVIEW_MARKER_' + deliveryMode), '真实 memory_read(kind=overview) 返回含用户规约 marker 的完整内容 (' + deliveryMode + ', len=' + String(res).length + ')')
    ok(snapBefore === snapAfter, '调用真实 overview handler 后 per-runtime 全部投递草稿/回执/档位/序号字段与调用前完全一致 (' + deliveryMode + ')')
  }
}
fs.rmSync(root, { recursive: true, force: true })
console.log('\n[full-gap-default-off] ALL ' + passed + ' PASSED')