/**
 * smoke-test-timeout-settings-parity —— 慢速本地模型超时设置三方一致性（2026-12-19）。
 *
 * 判据（真执行，不是查源码字符串）：
 *   ① 宿主真实夹取：真构造 engine → 真跑 _runSubagentOnce，抓它向全局 setTimeout 请求的毫秒数，
 *      对同一批输入（合法 / 越界 / 空 / 负数 / 非数值）得到宿主侧实际生效值。
 *   ② 设置页真实夹取：从 lib/client.js 与 skins/legacy/iter5-325.js.frozen 抽出那三行的 onChange
 *      表达式**构造函数真调用**，拿到 UI 侧写进配置的值。
 *   ③ 两侧逐输入相等 ⇒ 「前端 min/max/clamp 与后端完全一致」。
 *   ④ 默认值：engine.config（真构造）与 UI 的 undefined 兜底相等，且等于模块级默认常量。
 *   ⑤ 已有配置值优先：把用户现值 240/90/60 放进配置，宿主实际生效值必须是配置值而不被新默认覆盖。
 *   ⑥ 上界：越界输入两侧都不得越过宿主常量（越界即回落/夹取，不留无限等待）。
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = new URL('../..', import.meta.url).pathname.replace(/^\/(?:([A-Za-z]:))/, '$1').replace(/\//g, '/')
const mod = await import(pathToFileURL(path.join(ROOT, 'lib/index.js')).href)
// 真构造路径：用与 la-audit/560 同款的 shim（它额外暴露 MemoryEngine 类）
const shy = await import(pathToFileURL(path.join(ROOT, 'tests/lib/audit-engine.mjs')).href)
assert.equal(typeof shy.MemoryEngine, 'function', 'audit shim must expose MemoryEngine')
const clientSrc = readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8')
const frozenSrc = readFileSync(path.join(ROOT, 'skins/legacy/iter5-325.js.frozen'), 'utf8')

let pass = 0, fail = 0
const ok = (c, n, extra) => { if (c) { pass++; console.log('  ok - ' + n) } else { fail++; console.error('  FAIL - ' + n + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))) } }
const eq = (a, b, n) => ok(JSON.stringify(a) === JSON.stringify(b), n + ' (got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b) + ')')

/** 从某一面（client.js / frozen）抽出一整行 field(...)，返回 min/max/默认/夹取函数。 */
function settingsRow(src, label, key) {
  const marker = "field(t('" + label + "'), h('input',"
  const start = src.indexOf(marker)
  assert.ok(start >= 0, 'missing settings row for ' + label)
  const end = src.indexOf(')),', start)
  const row = src.slice(start, end + 4)
  const nums = [...row.matchAll(/min: (\d+), max: (\d+)/g)][0]
  const def = [...row.matchAll(/=== undefined \? (\d+) :/g)][0]
  const clampSrc = row.slice(row.indexOf('onChange: function (e) {'))
  const body = clampSrc.slice(clampSrc.indexOf('{') + 1, clampSrc.indexOf('} }'))
  const fn = new Function('e', 'set', body.replace(/^\s*/, ''))
  const apply = (v) => {
    let written = null
    fn({ target: { value: v } }, (k, val) => { written = val })
    return written
  }
  return { min: Number(nums[1]), max: Number(nums[2]), def: Number(def[1]), apply, row }
}

// ══════════ 夹具：真构造 engine（与 #560 套件同款）══════════
const home = await mkdtemp(path.join(tmpdir(), 'dam-timeout-parity-'))
const realTimeout = globalThis.setTimeout
const realInterval = globalThis.setInterval
let engine = null
try {
  process.env.DSH_HOME = home
  await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({ memoryRoot: path.join(home, 'memory') }))
  const prevLoad = shy.MemoryEngine.prototype.loadConfigSync
  shy.MemoryEngine.prototype.loadConfigSync = function () { engine = this; return prevLoad.call(this) }
  globalThis.setInterval = globalThis.setTimeout = (cb, ms) => ({ callback: cb, ms, unref() {} })
  // ★必须用 shim 自己的 apply：apply 内部 `new MemoryEngine()` 用的是**同一模块实例**的类，
  //   混用两个模块实例时钩到的原型根本不参与构造（本轮实测踩到，engine 恒 null）。
  shy.apply({ get: () => undefined, credentials: {}, on: () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: () => {} }, {})
  globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval
  shy.MemoryEngine.prototype.loadConfigSync = prevLoad
  assert.ok(engine, 'engine must be constructed during apply()')

  engine._subagents = {
    list: () => ['spawn'],
    startActivation: async () => ({ childId: 'c', messageId: 'm', dispose: () => {}, result: Promise.resolve({ output: [{ type: 'text', text: 'x' }], stopReason: 'completed' }) }),
  }
  engine._workbenchReady = true
  engine._readWorkbench = async () => ({})
  engine.wbOwnerOf = () => 'current'
  engine._wbTokenOf = () => ''
  engine._workbenchParent = { session: { id: 'sid' }, ctx: { get: () => undefined } }
  engine._subagentCircuit = null
  engine.config.subagentGcEnabled = false

  /** 宿主侧真实生效值：真跑 _runSubagentOnce，返回它请求的**长定时器**毫秒（>=1000）。 */
  const hostEffectiveMs = async (cfgSec) => {
    const requested = []
    engine.config.subagentTimeoutSeconds = cfgSec
    engine._subagentInflight = 0
    engine._subagentCircuit = null
    globalThis.setTimeout = (cb, ms, ...a) => { requested.push(ms); return realTimeout(cb, ms, ...a) }
    try {
      await Promise.race([engine._runSubagentOnce('probe', 'auto-memory-consolidate-logs', null, undefined), new Promise((r) => realTimeout(r, 400))])
    } finally { globalThis.setTimeout = realTimeout }
    // ★取「最长的一条长定时器」= 本次等待上限（30s 也是合法上限，**不得**排除：
    //   实测排除 30000 会把 clamp 到 30s 的两个用例误判成 null）。短定时器是退避/去抖，与本判据无关。
    const long = requested.filter((ms) => ms >= 1000)
    return long.length ? Math.max(...long) : null
  }

  console.log('[1] 三键默认值：真构造 engine.config 与设置页 undefined 兜底一致（含单位「秒」）')
  const rows = {
    subagent: { client: settingsRow(clientSrc, 'fSubagentTimeout', 'subagentTimeoutSeconds'), frozen: settingsRow(frozenSrc, 'fSubagentTimeout', 'subagentTimeoutSeconds') },
    refresh: { client: settingsRow(clientSrc, 'fAutoContinueRefreshTimeout', 'autoContinueRefreshTimeoutSeconds'), frozen: settingsRow(frozenSrc, 'fAutoContinueRefreshTimeout', 'autoContinueRefreshTimeoutSeconds') },
    probe: { client: settingsRow(clientSrc, 'fAutoContinueProbeTimeout', 'autoContinueProbeTimeoutSeconds'), frozen: settingsRow(frozenSrc, 'fAutoContinueProbeTimeout', 'autoContinueProbeTimeoutSeconds') },
  }
  eq(engine.config.subagentTimeoutSeconds, rows.subagent.client.def, '① subagent 默认：engine.config == 设置页兜底')
  eq(engine.config.autoContinueRefreshTimeoutSeconds, rows.refresh.client.def, '② refresh 默认：engine.config == 设置页兜底')
  eq(engine.config.autoContinueProbeTimeoutSeconds, rows.probe.client.def, '③ probe 默认：engine.config == 设置页兜底')
  eq(engine.config.subagentTimeoutSeconds, 600, '④ subagent 保守默认 = 600 秒（不是 7200）')
  eq(engine.config.autoContinueRefreshTimeoutSeconds, 600, '⑤ refresh 保守默认 = 600 秒')
  eq(engine.config.autoContinueProbeTimeoutSeconds, 120, '⑥ probe 保守默认 = 120 秒')
  eq(mod.DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS, 600, '⑦ 模块级默认常量与配置一致（单一真源）')
  eq(mod.AUTO_CONTINUE_REFRESH_TIMEOUT_MAX_SECONDS, 14400, '⑧ refresh 上界常量 = 14400')
  eq(mod.AUTO_CONTINUE_PROBE_TIMEOUT_MAX_SECONDS, 3600, '⑨ probe 上界常量 = 3600')
  eq([rows.subagent.client.max], [7200], '⑩ subagent 设置页上界 = 7200（与宿主常量一致）')
  eq([rows.refresh.client.max], [mod.AUTO_CONTINUE_REFRESH_TIMEOUT_MAX_SECONDS], '⑪ refresh 设置页上界 == 宿主常量')
  eq([rows.probe.client.max], [mod.AUTO_CONTINUE_PROBE_TIMEOUT_MAX_SECONDS], '⑫ probe 设置页上界 == 宿主常量')
  eq([rows.subagent.client.min, rows.refresh.client.min, rows.probe.client.min], [30, 15, 10], '⑬ 三键下界 = 30 / 15 / 10')

  console.log('[2] 三个面同源：client.js 生成产物 与 frozen 生成源逐字同形')
  for (const k of ['subagent', 'refresh', 'probe']) {
    eq([rows[k].client.min, rows[k].client.max, rows[k].client.def], [rows[k].frozen.min, rows[k].frozen.max, rows[k].frozen.def], '两面对拍 ' + k)
  }

  console.log('[3] 宿主真实夹取（越界夹到边界 / 0 与空串与非数值回落默认）')
  // ★输入集与 [4] 的 UI 用例**同一个数组**：两侧对拍必须逐输入同值，不能各用各的样本。
  const CLAMP_CASES = [600, 1500, 7200, 99999, 1, -5, 0, NaN, undefined, null, '']
  // 期望口径 = 设置页表达式 `Math.max(min, Math.min(max, Number(v) || def))` 的逐条语义：
  //   区间内原样；越界夹到边界；0 / 空串 / null / 非数值 ⇒ 回落默认（600）。
  const wantSec = (v) => {
    const n = Number(v)
    const x = Number.isFinite(n) && n !== 0 ? n : 600
    return Math.min(7200, Math.max(30, x))
  }
  const hostResults = []
  for (const v of CLAMP_CASES) hostResults.push(await hostEffectiveMs(v))
  CLAMP_CASES.forEach((v, i) => eq(hostResults[i], wantSec(v) * 1000, '宿主夹取 input=' + JSON.stringify(v) + ' ⇒ ' + wantSec(v) + 's'))

  console.log('[4] 设置页真实夹取：同一批输入与宿主逐条相等')
  const uiResults = CLAMP_CASES.map((v) => rows.subagent.client.apply(v))
  eq(uiResults.slice(0, 3), [600, 1500, 7200], 'UI 区间内原样写入')
  eq(uiResults.slice(3, 6), [7200, 30, 30], 'UI 越界夹到边界（上 7200 / 下 30）')
  eq(uiResults.slice(6), [600, 600, 600, 600, 600], 'UI 0 / NaN / undefined / null / 空串 ⇒ 回落默认 600')
  CLAMP_CASES.forEach((v, i) => eq(uiResults[i], hostResults[i] / 1000, '★同输入两侧相等 input=' + JSON.stringify(v)))

  console.log('[5] 用户已有配置值优先：新默认不得覆盖现值')
  const saved = { subagentTimeoutSeconds: 240, autoContinueRefreshTimeoutSeconds: 90, autoContinueProbeTimeoutSeconds: 60 }
  await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({ memoryRoot: path.join(home, 'memory'), ...saved }))
  const fresh = new shy.MemoryEngine()
  await fresh.loadConfig()
  eq(fresh.config.subagentTimeoutSeconds, 240, '⑥a 已存 subagentTimeoutSeconds=240 未被默认 600 覆盖')
  // Memory V2 迁移契约：首次升级时废弃键 autoContinueRefreshTimeoutSeconds 被备份到 memoryArchV2LegacyBackup
  // 并重置为默认 600；显式切回 legacy_ritual 时从备份恢复 90；之后在 legacy_ritual 下改成 120 重启仍为 120。
  eq(fresh.config.memoryArchV2Version, 1, '⑥b-1 首次加载完成 Memory V2 迁移版本标记')
  eq(fresh.config.autoContinueRefreshTimeoutSeconds, 600, '⑥b-2 首次迁移将 refresh 废弃键重置为默认 600')
  eq(fresh.config.memoryArchV2LegacyBackup?.autoContinueRefreshTimeoutSeconds, 90, '⑥b-3 原 refresh=90 已备份进 memoryArchV2LegacyBackup')
  eq(fresh.config.autoContinueProbeTimeoutSeconds, 60, '⑥c 已存 probe=60 未被默认 120 覆盖')
  const eff = await hostEffectiveMs(240)
  eq(eff, 240 * 1000, '⑥d 240 秒在宿主侧真实生效（读配置而非默认）')
  await fresh.saveConfig({ continueDeliveryMode: 'legacy_ritual' })
  eq(fresh.config.autoContinueRefreshTimeoutSeconds, 90, '⑥b-4 切回 legacy_ritual 从备份恢复原 refresh=90')
  await fresh.saveConfig({ autoContinueRefreshTimeoutSeconds: 120 })
  const fresh2 = new shy.MemoryEngine()
  await fresh2.loadConfig()
  eq(fresh2.config.autoContinueRefreshTimeoutSeconds, 120, '⑥b-5 legacy_ritual 下改为 120 后重启仍为 120（不被备份二次覆盖）')

  console.log('[6] 上界不越界：把配置写进宿主的越界值不会变成无限等待')
  const overMax = await hostEffectiveMs(999999)
  eq(overMax, 7200 * 1000, '⑦配置 999999 ⇒ 宿主夹到 7200 秒（有界，不是无限）')
} finally {
  globalThis.setTimeout = realTimeout
  globalThis.setInterval = realInterval
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
console.log('pass=' + pass + ' fail=' + fail)
process.exitCode = fail ? 1 : 0
