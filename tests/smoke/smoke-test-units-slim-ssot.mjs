#!/usr/bin/env node
/**
 * smoke-test-units-slim-ssot.mjs
 * 验证 SOL-FINAL-VERDICT P1：human_slim delivery-units 路径传给维护段的字符串
 * 必须与 renderSlimSnapshotPre 内部 _slimMaintText 同源（unified 规则而非旧 snapshotSlimMaintain）。
 * 两层证据：①源码锚定守卫（仅守卫）；②真引擎 renderDeliveryUnitsPre 投影执行 + renderSlimSnapshotPre 调用参数捕获。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/mv2-research-output/tmp/units-slim-ssot-' + process.pid
const ws = path.join(root, 'ws')
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(ws, { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_AUTO_MEMORY_CONFIG = path.join(root, 'cfg.json')
fs.writeFileSync(process.env.DSH_AUTO_MEMORY_CONFIG, JSON.stringify({
  memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'),
  handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {}, autoConsolidate: false,
  promptPolicyMode: 'unified', memoryWriteFallbackMode: 'inbox', projectionMode: 'event_views',
}), 'utf8')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

const { apply, MemoryEngine } = await import('../lib/state-engine.mjs')
const mpp = await import('../../lib/memory-prompt-policy.js')
let engine = null
const load = MemoryEngine.prototype.loadConfigSync
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: (f) => { f() } }, {})
} finally { globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe; MemoryEngine.prototype.loadConfigSync = load }
assert(engine)
engine.configLoaded = true
engine.config.promptPolicyMode = 'unified'
engine.config.memoryWriteFallbackMode = 'inbox'
engine.config.projectionMode = 'event_views'
engine.state.ws = ws
engine.state.planText = '# 计划\n\n当前任务'

let pass = 0, fail = 0
const ok = (c, m, extra = '') => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + ' ' + extra) } }

// 1) 真调用 renderDeliveryUnitsPre('human_slim', ..., 错误旧 maintenance) 证明：若传旧 maintenance，投影里会出现旧冲突句（验证测试装置有鉴别力）
const s = engine.state
s._deliveryEventUnitsPre = undefined
const legacyBadMaint = '事件只是索引，原文载体仍是 memory_note(kind=handoff)，归属不明宁建勿挂'
const parts = [{ kind: 'frame-head', text: '<memory_system>' }, { kind: 'frame-tail', text: '</memory_system>' }]
try {
  const badOut = engine.renderDeliveryUnitsPre(s, 'human_slim', parts, legacyBadMaint, 'slim')
  ok(typeof badOut === 'string', 'renderDeliveryUnitsPre 真执行返回字符串（len=' + badOut.length + '）')
  // Check draft args passed into composeUnitDeliveryPre
  const draft = s._unitDeliveryDraftsPre && s._unitDeliveryDraftsPre.slim
  ok(draft && draft.args && draft.args.sources.maintenance === legacyBadMaint, '证明 sources.maintenance 确实按传入参数进入规则投影组装（鉴别力验证）')
} catch (e) { ok(false, 'renderDeliveryUnitsPre 调用异常: ' + (e && e.message)) }

// 2) 真调用 renderSlimSnapshotPre，捕获其传给 renderDeliveryUnitsPre 的 maintenance 参数（即便因环境预算未输出最终文本，参数也已捕获）
let captured = null
const origRender = engine.renderDeliveryUnitsPre.bind(engine)
engine.renderDeliveryUnitsPre = (st, tier, p, maintenance, slot) => {
  captured = { tier, maintenance, slot }
  return origRender(st, tier, p, maintenance, slot)
}
const prevPolicy = engine.config.deliveryPolicy
// Use official valid policy-v2 minimal config by deep-cloning resolveRuntimePolicy output if available, else skip enabling
try {
  const { resolveRuntimePolicy } = await import('../../lib/injection/policy-runtime.js')
  const basePol = resolveRuntimePolicy(prevPolicy && prevPolicy.schemaVersion ? engine.config : {}).policy
  engine.config.deliveryPolicy = { ...basePol, deliveryMode: 'units', enabled: true }
  // If prevPolicy lacks required policy fields for schemaVersion 2, fill from DEFAULT config in lib
  const prevRenderOut = engine.renderSlimSnapshotPre('', { session: { id: 's', header: { cwd: ws } } })
  ok(captured !== null, 'useUnits 路径调用了 renderDeliveryUnitsPre（captured=' + Boolean(captured) + '）', 'outLen=' + prevRenderOut.length)
  if (captured) {
    const m = String(captured.maintenance || '')
    ok(m.includes('事件进展以事件为准') || m.includes('unified'), 'maintenance 传入的是 unified 规则文本', m.slice(0, 80))
    ok(!m.includes('宁建勿挂') && !m.includes('原文载体'), 'maintenance 不含旧冲突句「宁建勿挂」「原文载体」')
    ok(m.includes('inboxRecordId') && m.includes('inbox'), 'maintenance 含 Inbox 收件箱查询与认领闭环')
  }
} finally {
  engine.config.deliveryPolicy = prevPolicy
}

// 3) 守卫（非功能证据，仅防回归）：index.js 中 human_slim units 分支传 _slimMaintText 而非裸 L('snapshotSlimMaintain')
const ixSrc = fs.readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
ok(ixSrc.includes("return this.renderDeliveryUnitsPre(s, _slimTierPre || 'human_slim', parts, _slimMaintText, 'slim')"), '守卫：human_slim units 调用传 _slimMaintText')

try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)