#!/usr/bin/env node
/**
 * smoke-test-560-subagent-timeout.mjs —— #560「子代理等待上限 + 报错可区分」。
 *
 * ## 真因口径（比 issue 标题更准，已实测）
 *   issue 标题写「90 秒硬超时」，但 HEAD 上实测是**无上限**：
 *     旧写法 Math.max(_tRaw || 90000, 1000) 里的 90000 是**死代码** ——
 *     走到该分支时 _tRaw 必为「有限且 > 0」；_tRaw || 90000 只在 _tRaw === 0 时取 90000，
 *     而 0 已被 _noTimeout 拦走 ⇒ 永不取到 ⇒ 未传 timeoutMs 时根本不注册定时器。
 *   ⇒ 本批修的是**「报错可区分」**；subagentTimeoutSeconds 是**配套能力**（让用户能调），
 *     不是去修那个不存在的 90 秒。
 *
 * ## CR-10：全部真执行（不写「源码含某字符串」式恒真守卫）
 */
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'

const ROOT = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '..', '..')
const IDX_REL = process.env.MUT_IDX || 'lib/index.js'
const CLI_REL = process.env.MUT_CLI || 'lib/client.js'
const IDX = fs.readFileSync(path.join(ROOT, IDX_REL), 'utf8').replace(/\r\n/g, '\n')
const CLI = fs.readFileSync(path.join(ROOT, CLI_REL), 'utf8').replace(/\r\n/g, '\n')
console.log('被测: ' + IDX_REL + ' / ' + CLI_REL)

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ok   - ' + m) } else { fail++; console.log('  FAIL - ' + m) } }
const eq = (a, b, m) => { const g = String(a) === String(b); ok(g, m + (g ? '' : '（实测 ' + String(a) + ' ≠ 期望 ' + String(b) + '）')) }

function block (src, sig) {
  const s = src.indexOf(sig)
  if (s < 0) return null
  let i = src.indexOf('{', s), d = 0, e = -1
  for (; i < src.length; i++) { const ch = src[i]; if (ch === '{') d++; else if (ch === '}') { d--; if (d === 0) { e = i + 1; break } } }
  return e > s ? src.slice(s, e) : null
}

console.log('')
console.log('== A. 出厂默认与区间 ==')
function grabConst (name) {
  const re = new RegExp('const ' + name + ' = ([0-9]+)')
  const m = IDX.match(re)
  return m ? Number(m[1]) : null
}
const DEF = grabConst('DEFAULT_SUBAGENT_TIMEOUT_SECONDS')
const MIN = grabConst('SUBAGENT_TIMEOUT_MIN_SECONDS')
const MAX = grabConst('SUBAGENT_TIMEOUT_MAX_SECONDS')
// ★2026-12-19 判据过期重钉（非回归）：慢速本地模型 —— 默认 240→600、上限 900→7200。
//   正向反证保留在下面：MIN 仍 30、DEFAULT_CONFIG 仍引用常量、clamp 仍夹到**边界**而非回落默认。
eq(DEF, 600, '★★A1 DEFAULT_SUBAGENT_TIMEOUT_SECONDS = 600（2026-12-19 用户裁定 240→600）')
eq(MIN, 30, 'A2 MIN = 30')
eq(MAX, 7200, 'A3 MAX = 7200（2026-12-19 用户裁定 900→7200）')
{
  const dc = block(IDX, 'const DEFAULT_CONFIG = {')
  ok(!!dc, 'A4 能定位 DEFAULT_CONFIG 字面量')
  ok(dc && /subagentTimeoutSeconds\s*:\s*DEFAULT_SUBAGENT_TIMEOUT_SECONDS/.test(dc),
     '★★A5 DEFAULT_CONFIG 含 subagentTimeoutSeconds（= Object.keys 白名单，缺了设置页就是「界面在、能力不在」）')
}

console.log('')
console.log('== B. clamp 语义（真跑源码里的判定段） ==')
const onceBody = block(IDX, 'async _runSubagentOnce(')
ok(!!onceBody, 'B0 能抽出真实 _runSubagentOnce 函数体')
const HEAD = 'const _givenTimeout = timeoutMs !== undefined && timeoutMs !== null'
const TAIL = 'let timer'
const p0 = (onceBody || '').indexOf(HEAD)
const p1 = (onceBody || '').indexOf(TAIL)
ok(p0 > 0 && p1 > p0, 'B1 能定位真实 timeout 判定段')
const judgeSrc = (p0 > 0 && p1 > p0) ? onceBody.slice(p0, p1) : ''

function judgeReal (timeoutMs, cfgSec) {
  const ctx = vm.createContext({
    timeoutMs: timeoutMs,
    Number: Number, Math: Math, isFinite: Number.isFinite,
    DEFAULT_SUBAGENT_TIMEOUT_SECONDS: DEF,
    SUBAGENT_TIMEOUT_MIN_SECONDS: MIN,
    SUBAGENT_TIMEOUT_MAX_SECONDS: MAX,
    __cfgObj: { subagentTimeoutSeconds: cfgSec },
  })
  const body = judgeSrc.replace(/this\.config/g, '__cfgObj')
    + 'globalThis.__r = { tMs: tMs, noTimeout: _noTimeout, effMs: _effMs, cfgSec: _cfgSec };'
  vm.runInContext(body, ctx)
  return ctx.__r
}
try {
  eq(judgeReal(undefined, 99999).tMs, 7200000, '★★B2 [负路径] cfg=99999 越界 ⇒ 夹到 7200 ⇒ 7200000ms')
  eq(judgeReal(undefined, 10).tMs, 30000, '★★B3 [负路径] cfg=10 越界 ⇒ 夹到 30 ⇒ 30000ms')
  eq(judgeReal(undefined, 'abc').tMs, 600000, '★★B4 [负路径] cfg 非数值 ⇒ 回落 600 ⇒ 600000ms')
  eq(judgeReal(undefined, NaN).tMs, 600000, 'B5 [负路径] cfg=NaN ⇒ 回落 600')
  eq(judgeReal(undefined, 240).tMs, 240000, 'B6 cfg 合法 240 ⇒ 原样')
  eq(judgeReal(undefined, 30).tMs, 30000, 'B7 cfg=30 下边界 ⇒ 30')
  eq(judgeReal(undefined, 7200).tMs, 7200000, 'B8 cfg=7200 上边界 ⇒ 7200')
  const inf = judgeReal(Infinity, 600)
  eq(inf.noTimeout, true, '★★B9 [关键负路径] 显式 Infinity ⇒ _noTimeout=true（不得被 clamp 成 900）')
  eq(inf.tMs, 0, '★★B10 [关键负路径] 显式 Infinity ⇒ tMs=0（不注册定时器）')
  eq(judgeReal(-1, 600).noTimeout, true, 'B11 显式 -1 ⇒ _noTimeout=true')
  eq(judgeReal(0, 600).noTimeout, true, 'B12 显式 0 ⇒ _noTimeout=true')
  eq(judgeReal(12345, 5000).tMs, 12345, '★★B13 [语义] 显式给值 ⇒ 完全忽略配置（不被 clamp）')
} catch (e) {
  fail++
  console.log('  FAIL - B 组执行异常: ' + (e && e.message))
}

console.log('')
console.log('== C. 设置页（解析生成产物，不看源码串） ==')
{
  const at = CLI.indexOf("t('fSubagentTimeout')");
  ok(at > 0, 'C1 生成产物里有 fSubagentTimeout 设置项')
  const seg = at > 0 ? CLI.slice(at, at + 900) : ''
  eq((seg.match(/min:\s*([0-9]+)/) || [])[1], '30', '★★C2 设置页 min = 30')
  eq((seg.match(/max:\s*([0-9]+)/) || [])[1], '7200', '★★C3 设置页 max = 7200')
  eq((seg.match(/subagentTimeoutSeconds === undefined \? ([0-9]+)/) || [])[1], '600', '★★C4 设置页默认 = 600')
  ok(/set\('subagentTimeoutSeconds'/.test(seg), 'C5 写的是 subagentTimeoutSeconds');
  const at2 = CLI.indexOf("t('fAutoContinueRefreshTimeout')");
  const seg2 = at2 > 0 ? CLI.slice(at2, at2 + 700) : ''
  eq((seg2.match(/min:\s*([0-9]+)/) || [])[1], '15', '★★C6 [回归] 刷新仪式超时 min 仍 = 15')
  eq((seg2.match(/max:\s*([0-9]+)/) || [])[1], '14400', '★★C7 刷新仪式超时 max = 14400（2026-12-19 用户裁定 900→14400）')
  eq((seg2.match(/autoContinueRefreshTimeoutSeconds === undefined \? ([0-9]+)/) || [])[1], '600', '★★C8 刷新仪式超时默认 = 600（2026-12-19 用户裁定 240→600）')
}

console.log('')
console.log('== D. i18n ==')
{
  ok(/fSubagentTimeout:\s*'子代理等待上限/.test(CLI), 'D1 zh fSubagentTimeout')
  ok(/fSubagentTimeout:\s*"Subagent wait limit/.test(CLI), 'D2 en fSubagentTimeout')
  ok(/fSubagentTimeoutHint:\s*'派给/.test(CLI), 'D3 zh hint')
  ok(/fSubagentTimeoutHint:\s*"Per-call/.test(CLI), 'D4 en hint')
}

console.log('')
console.log('== E. 按次结果和硬截止边界 ==')
const options = IDX.indexOf("const outcome = await this.runSubagentOutcomePre(prompt, 'auto-memory-consolidate-logs', agent)")
const textStart = IDX.indexOf("    if (outcome.kind === 'uncertain' && outcome.timeoutMs) {", options)
const textEnd = IDX.indexOf('    const text = outcome.text', textStart)
ok(options >= 0 && textStart > options && textEnd > textStart, 'E0 定位真实结果文案')
const render = new Function('outcome', 'result', IDX.slice(textStart, textEnd))
const timedOut = render({ kind: 'uncertain', timeoutMs: 240000 }, (_outcome, message) => message)
const empty = render({ kind: 'empty' }, (_outcome, message) => message)
const unknown = render({ kind: 'uncertain' }, (_outcome, message) => message)
ok(/超时/.test(timedOut) && /subagentTimeoutSeconds/.test(timedOut), 'E1 截止文案指向既有配置')
ok(/没有正文/.test(empty) && !/已等待/.test(empty), 'E2 真空结果与超时分开')
ok(/缺少可信/.test(unknown) && !/没有正文/.test(unknown), 'E3 缺回执与真空分开')
ok(/const deadline = _noTimeout \? null : new Promise/.test(onceBody), 'F1 Infinity 不注册定时器')
ok(/kind: 'uncertain', reason: 'subagent-deadline'/.test(onceBody), 'F2 硬截止是结果不确定')
ok(!IDX.includes('this._subagentLastTimeout'), 'F3 不使用跨执行共享的超时布尔值')

console.log('[560] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
