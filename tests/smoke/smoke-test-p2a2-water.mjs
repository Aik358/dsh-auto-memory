#!/usr/bin/env node
/** smoke-test-p2a2-water.mjs —— P2a 第二批第 4 组：lib/continuation/water.js 外置验收（真 import + 变异反证）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkWaterLevelPre } from '../../lib/continuation/water.js'
import { findOfficialContextWindowPre, findSessionModelPre, scanPressureSignalsPre, reusableWindowCachePre, sessionModelSigPre, detectProxyCompactionPre, resolveProxyUsagePre } from '../../lib/water-window.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MOD_URL = pathToFileURL(path.join(ROOT, 'lib', 'continuation', 'water.js')).href
const MOD_SRC = fs.readFileSync(new URL(MOD_URL), 'utf8')
const IX_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

let pass = 0, fail = 0
const ok = (c, n, extra) => { if (c) { pass++; console.log('  ok - ' + n + (extra === undefined ? '' : ' (' + extra + ')')) } else { fail++; console.error('  FAIL - ' + n + (extra === undefined ? '' : ' | ' + JSON.stringify(extra))) } }
let mutSeq = 0
async function importMut(needle, repl, label) {
  assert.ok(MOD_SRC.includes(needle), '变异锚存在: ' + label)
  const src = MOD_SRC.replace(needle, repl)
  const rewritten = src.replace(/from '(\.\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, MOD_URL).href))
  return import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64') + '#' + label + '-' + (mutSeq++))
}

try {
  console.log('=== A. 导出与依赖契约 ===')
  ok(typeof checkWaterLevelPre === 'function' && checkWaterLevelPre.constructor.name === 'AsyncFunction', 'A1 checkWaterLevelPre 导出为 async 函数')
  const codeOnly = MOD_SRC.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  ok(!/from\s+['"][^'"]*index\.js['"]/.test(codeOnly), 'A2 water.js 零 import index.js（无循环依赖）')
  ok(IX_SRC.includes("from './continuation/water.js'") && IX_SRC.includes('return checkWaterLevelPre.call(this, agent,'), 'A3 index.js 静态 import 并保留 async 薄壳')
  ok(!/effectiveWin|reserve < win \* 0\.9|calibration|pressured/.test(MOD_SRC), 'A4 无废弃 win−reserve 分母与本地校准系数')

  console.log('=== B. 水位测量真 import 行为（分母=官方判定窗，硬触发抬升 armRatio，白板开关镜像保护） ===')
  const sessionEventsOf = (s) => Array.isArray(s?.events) ? s.events : []
  const mkFake = (cfg, ledgerCalls) => {
    const rt = { disposed: false, state: {} }
    return {
      config: cfg, state: {}, _rt: rt, runtimeFor: () => rt,
      estimateSessionTokens: (msgs) => msgs.reduce((a, m) => a + Math.ceil(String(m.text || '').length / 4) + 4, 0),
      resolveWaterWindow: async () => ({ window: cfg.waterLevelWindowTokens || 1000, source: 'manual' }),
      _officialParamsPre: () => ({ ratio: 0.8, headroomTokens: 65536, source: 'test' }),
      _resolveWaterLevelPre: (W) => ({ mode: 'fixed', threshold: 0.8, officialRatio: 0, officialTokens: 0, margin: 0, source: W > 0 ? 'fixed' : 'unknown' }),
      handoffChainEnabledPre() { return this.config.autoContinueEnabled !== false && this.config.handoffEnabled !== false },
      rememberWaterRecord() {}, writeHandoffLedger: async (_d, c) => { ledgerCalls.push(c); return { ok: true, path: path.join(tmp, 'auto.md') } },
      resolvePaths: async () => ({ handoffDir: tmp, projectDir: tmp }), readTextSafe: async () => '',
    }
  }
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || ROOT, 'p2a2-water-'))
  try {
    const deps = { extractSessionMessages: (a) => a.messages || [], reflectionDigest: () => '', truncateHead: (s) => s, sessionEventsOf, diag: () => {} }
    const callsOn = []
    const fakeOn = mkFake({ handoffEnabled: true, autoContinueEnabled: true, waterLevelWindowTokens: 1000, waterLevelThreshold: 0.8, waterLevelAutoHandoff: true, projectionMode: 'legacy_files' }, callsOn)
    const rOn = await checkWaterLevelPre.call(fakeOn, { session: { id: 's-on', events: [] }, messages: [{ text: 'x'.repeat(3200) }] }, deps)
    ok(rOn && rOn.ratio >= 0.8 && fakeOn._rt.state.waterLevelWindow === 1000 && fakeOn._rt.waterLevelAdvised === true,
      'B1 越阈值测量成功且分母取官方判定窗 1000', rOn && { ratio: rOn.ratio, win: rOn.window })
    ok(callsOn.length === 1, 'B2 同时开启接续+白板+legacy_files+waterLevelAutoHandoff 时写 1 次骨架账本')

    const callsOff = []
    const fakeOff = mkFake({ handoffEnabled: false, autoContinueEnabled: true, waterLevelWindowTokens: 1000, waterLevelThreshold: 0.8, waterLevelAutoHandoff: true, projectionMode: 'legacy_files' }, callsOff)
    const rOff = await checkWaterLevelPre.call(fakeOff, { session: { id: 's-off', events: [] }, messages: [{ text: 'x'.repeat(3200) }] }, deps)
    ok(rOff && rOff.ratio >= 0.8 && callsOff.length === 0, 'B3 白板关镜像保护：照测水位但不写账本')

    // 变异 M1：把判据门控 `this.handoffChainEnabledPre()` 改成 `true`（绕过镜像保护）⇒ B3 判据必红
    const mut = await importMut('if (this.handoffChainEnabledPre() && this.config.waterLevelAutoHandoff !== false', 'if (true && this.config.waterLevelAutoHandoff !== false', 'M1-chain-gate-bypass')
    const callsMut = []
    const fakeMut = mkFake({ handoffEnabled: false, autoContinueEnabled: true, waterLevelWindowTokens: 1000, waterLevelThreshold: 0.8, waterLevelAutoHandoff: true, projectionMode: 'legacy_files' }, callsMut)
    await mut.checkWaterLevelPre.call(fakeMut, { session: { id: 's-mut', events: [] }, messages: [{ text: 'x'.repeat(3200) }] }, deps)
    ok(callsMut.length > 0, 'B4 ★变异反证：绕过 handoffChainEnabledPre 后变异体在白板关时也写了账本 ⇒ B3 判据必红', callsMut.length)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
} catch (e) { console.error(e); fail++ }
console.log('\n[P2A2-WATER] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)