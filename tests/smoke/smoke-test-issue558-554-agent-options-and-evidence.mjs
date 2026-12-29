#!/usr/bin/env node
/**
 * smoke-test-issue558-554-agent-options-and-evidence.mjs
 *
 * ★#558① 前端：向导「模型」下拉的 value 是 `provider + \u0001 + model`，
 *   选中值必须**原样保存整串**（旧实现 raw.slice(0, at) 只存 provider ⇒
 *   select value 不再等于任何 option value、且发出去的 model 是 provider 名）。
 *   ★#558② 后端：向导选的 model/effort 必须**真的下发到子代理**（旧实现只写
 *   upgrade-state.agentOptions，runSubagent 根本不读 ⇒ 走全局配置）。
 *
 * ★#554：`finishUpgradeJobPre` 不能因为「子代理返回了非空文字」就把 perWorkspace
 *   整批标 done；必须按**逐区落盘证据**（事件数 / 检查点数 / 白板内容摘要）判定。
 *
 * 验收纪律（CR-10）：真 import → 真构造 → 真调用 → 断言返回值；负路径 + 变异必红。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createHarness } from './_harness.mjs'
import { normalizeEffortPre, estimateUpgradeCostPre } from '../../lib/upgrade-estimate.js'
import { subagentResultErrorMessagePre } from '../../lib/subagent-compat.js'

const T = createHarness('issue558-554')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const damPath = (rel) => path.join(ROOT, rel)
const readSrc = (rel) => fs.readFileSync(damPath(rel), 'utf8')
/** ★本仓铁律：套件里做锚点匹配前必须先把源码归一成 LF（CRLF 下含 \n 的锚串恒不命中）。 */
const toLF = (s) => String(s).replace(/\r\n/g, '\n')
const IX = toLF(readSrc('lib/index.js')) + '\n' + fs.readFileSync(new URL('../../lib/upgrade/job.js', import.meta.url), 'utf8').replace(/export (?:async )?function ([A-Za-z0-9_$]+)ExternalPre/g, 'function $1')
const CLI = toLF(readSrc('lib/client.js'))

/* ══ 提取被测函数（源码抽取式：与生产同源，不抄实现） ══ */
/** 按**花括号配平**截取完整函数定义（不能用第一个 '\n}' 截断 —— 函数体里有嵌套块，
 *  截早会得到残缺源码，外面再包一层调用就 SyntaxError）。字符串/注释里的括号已在本项目
 *  被测函数中不存在（实测三段源码均无），故简单配平即可；配平失败直接抛，不静默。 */
function cutFn(src, header) {
  const i = src.indexOf(header)
  if (i < 0) throw new Error('未找到: ' + header)
  const start = src.indexOf('{', i)
  if (start < 0) throw new Error('未找到函数体: ' + header)
  let depth = 0
  for (let k = start; k < src.length; k++) {
    const ch = src[k]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(i, k + 1)
    }
  }
  throw new Error('花括号未配平: ' + header)
}
const normalizeEffortsSrc = cutFn(IX, 'function normalizeSubagentReasoningEffortsPre(')
const resolveEffortsSrc = cutFn(IX, 'async function resolveSubagentReasoningEffortsPre(')
const validateEffortSrc = cutFn(IX, 'function validateSubagentReasoningEffortPre(')
const resolveSrc = cutFn(IX, 'function resolveSubAgentOptionsPre(')
const judgeSrc = cutFn(IX, 'function judgeUpgradeEvidencePre(')
const subOptSrc = cutFn(IX, 'function subAgentOptions(config, lane) {')
const whitelistSrc = (IX.match(/const SUBAGENT_EFFORT_WHITELIST = [^\n]+/) || [''])[0]
if (!whitelistSrc) throw new Error('未找到 SUBAGENT_EFFORT_WHITELIST')
// 把 subAgentOptions 一起喂进作用域（resolve 依赖它）
const factoryBody = ['"use strict";', whitelistSrc, normalizeEffortsSrc, resolveEffortsSrc, validateEffortSrc, subOptSrc, resolveSrc, judgeSrc,
  'return { normalizeSubagentReasoningEffortsPre, resolveSubagentReasoningEffortsPre, validateSubagentReasoningEffortPre, resolveSubAgentOptionsPre, judgeUpgradeEvidencePre, subAgentOptions, SUBAGENT_EFFORT_WHITELIST };'].join('\n')
const M = new Function(factoryBody)()
M.subagentResultErrorMessagePre = subagentResultErrorMessagePre
M.normalizeEffortPre = normalizeEffortPre
M.estimateUpgradeCostPre = estimateUpgradeCostPre
console.log('')
console.log('== A. #558②  agentOptions 覆盖通道（真调用）==')
const CFG = { subagentProvider: 'glob-prov', subagentModel: 'glob-model', subagentReasoningEffort: 'low' }

// A-1 不传 override ⇒ 逐字节等于旧路径
const a1 = M.resolveSubAgentOptionsPre(undefined, CFG, 'long')
const a1old = M.subAgentOptions(CFG, 'long')
T.eq(a1, { ok: true, value: a1old }, 'A-1 不传 override ⇒ 与旧 subAgentOptions 逐字段相等（旧行为不变）')
T.eq(a1old, { provider: 'glob-prov', model: 'glob-model', reasoningEffort: 'low' }, 'A-1b 旧路径确实取到全局三项')

// A-2 传 override ⇒ 以 override 为准
const a2 = M.resolveSubAgentOptionsPre({ model: 'user-model', reasoningEffort: 'max' }, CFG, 'long')
T.eq(a2.ok, true, 'A-2 合法 override ⇒ ok')
T.eq(a2.value.model, 'user-model', 'A-2b ★model 用用户选的（不是全局 glob-model）')
T.eq(a2.value.reasoningEffort, 'max', 'A-2c ★effort 用用户选的')
T.eq(a2.value.provider, 'glob-prov', 'A-2d override 没给 provider ⇒ 回落全局（三级优先级②）')
const a2p = M.resolveSubAgentOptionsPre({ provider: 'user-prov', model: 'user-model', reasoningEffort: 'max' }, CFG, 'long')
T.eq(a2p.value.provider, 'user-prov', 'A-2e 向导显式选择的 provider 进入真实 agentOptions')

// A-3 非法值 ⇒ 明确拒绝，不静默丢弃
const a3 = M.resolveSubAgentOptionsPre({ reasoningEffort: 'medium' }, CFG, 'long')
T.eq(a3.ok, false, 'A-3 ★★medium（宿主不认）⇒ 明确拒绝，不静默忽略')
T.eq(a3.code, 'bad-effort', 'A-3b 错误码 bad-effort')
T.eq(a3.detail.allowed, ['off', 'low', 'high', 'max'], 'A-3c 错误里带出宿主白名单（可判读）')
const a4 = M.resolveSubAgentOptionsPre({ reasoningEffort: 'turbo' }, CFG, 'long')
T.eq(a4.ok, false, 'A-4 任意非法值同样拒绝')

// A-5 白名单边界：四档全部被接受
for (const ef of ['off', 'low', 'high', 'max']) {
  const r = M.resolveSubAgentOptionsPre({ reasoningEffort: ef }, CFG, 'long')
  T.eq(r.ok === true && r.value.reasoningEffort === ef, true, 'A-5 白名单档 ' + ef + ' 被接受')
}
// A-6 空 override ⇒ 回落全局（不把空串当下发值）
const a6 = M.resolveSubAgentOptionsPre({ model: '', reasoningEffort: '' }, CFG, 'long')
T.eq(a6.value.model, 'glob-model', 'A-6 空串 model ⇒ 回落全局（不是空串下发）')
T.eq(a6.value.reasoningEffort, 'low', 'A-6b 空串 effort ⇒ 回落全局')
const a7 = M.resolveSubAgentOptionsPre({ model: '', reasoningEffort: '', omitReasoningEffort: true }, CFG, 'long')
T.eq(a7.value, { provider: 'glob-prov', model: 'glob-model' }, 'A-7 向导默认显式省略强度（不继承全局档位）')
const mockLlm = {
  listProviders: () => [{ id: 'apigoto' }, { id: 'tokenbank' }],
  listModels: async (provider) => provider === 'apigoto'
    ? [{ id: 'deepseek-flash' }]
    : provider === 'tokenbank'
      ? [{ id: 'deepseek-flash', reasoningEfforts: { off: true, low: true, high: true, max: true } }]
      : [],
}
const apigotoCaps = await M.resolveSubagentReasoningEffortsPre(mockLlm, 'apigoto', 'deepseek-flash')
T.eq({ declared: apigotoCaps.declared, efforts: apigotoCaps.efforts }, { declared: false, efforts: [] }, 'A-8 provider 未声明能力时返回空档位')
const tokenbankCaps = await M.resolveSubagentReasoningEffortsPre(mockLlm, 'tokenbank', 'deepseek-flash')
T.eq(tokenbankCaps.efforts, ['off', 'low', 'high', 'max'], 'A-9 模型对象能力映射被归一为白名单')
T.eq(M.validateSubagentReasoningEffortPre(tokenbankCaps, 'max').ok, true, 'A-9b 已声明支持的强度通过后端能力门')
T.eq(M.validateSubagentReasoningEffortPre(apigotoCaps, 'max').ok, false, 'A-9c 未声明强度被后端能力门拒绝')
const mutatedEffortGate = validateEffortSrc.replace('if (caps.ok !== true || caps.declared !== true || supported.indexOf(normalized) < 0) {', 'if (false) {')
T.ok(mutatedEffortGate !== validateEffortSrc, 'A-9d 能命中能力拒绝判据的变异锚点')
const MutatedEffortGate = new Function(['"use strict";', whitelistSrc, normalizeEffortsSrc, mutatedEffortGate, 'return { validateSubagentReasoningEffortPre };'].join('\n'))()
T.eq(MutatedEffortGate.validateSubagentReasoningEffortPre(apigotoCaps, 'max').ok, true, 'A-9e 变异去掉能力判据后错误放行（反向验证有效）')
const unsupportedCap = await M.resolveSubagentReasoningEffortsPre(mockLlm, 'missing', 'deepseek-flash')
T.eq(unsupportedCap.ok, false, 'A-10 未知 provider 拒绝能力校验（不猜）')
const structuredError = M.subagentResultErrorMessagePre({ reason: { kind: 'error', error: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'provider apigoto rejected max' } } })
T.eq(structuredError, 'UNSUPPORTED_REASONING_EFFORT: provider apigoto rejected max', 'A-11 从宿主结构化 turn 错误保留 code/message')
T.eq(M.subagentResultErrorMessagePre({ output: [{ type: 'text', text: 'ok' }] }), '', 'A-12 正常文本结果不产生错误')

console.log('')
console.log('== B. #554  逐区证据判定（真调用）==')
const base = [
  { wsKey: 'k1', name: 'w1', dir: '/d/w1', ok: true, eventCount: 2, stableEventCount: 2, checkpointCount: 5, planDigest: 'aa' },
  { wsKey: 'k2', name: 'w2', dir: '/d/w2', ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '' },
]
// B-1 事件数增 ⇒ done
const b1 = M.judgeUpgradeEvidencePre(base, [
  { wsKey: 'k1', name: 'w1', dir: '/d/w1', ok: true, eventCount: 3, stableEventCount: 3, checkpointCount: 5, planDigest: 'aa' },
  { wsKey: 'k2', name: 'w2', dir: '/d/w2', ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '' },
])
T.eq(b1.rows[0].phase, 'done', 'B-1 ★真实结构化 event 增长 ⇒ done')
T.eq(b1.rows[1].phase, 'failed', 'B-1b 该区无变化 ⇒ failed（不是 done/partial）')
T.eq(b1.overall, 'partial', 'B-1c 部分有 ⇒ overall=partial')

// B-2 检查点数增（事件数不变）⇒ done —— 证明②独立成立
const b2 = M.judgeUpgradeEvidencePre(base, [
  { wsKey: 'k1', name: 'w1', dir: '/d/w1', ok: true, eventCount: 2, stableEventCount: 2, checkpointCount: 6, planDigest: 'aa' },
  { wsKey: 'k2', name: 'w2', dir: '/d/w2', ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '' },
])
T.eq(b2.rows[0].phase, 'done', 'B-2 ★checkpointCount 增（事件数不变）⇒ done')
T.eq(b2.rows[0].evidence.dCheckpoint, 1, 'B-2b 差值算对')

// B-3 白板摘要变（事件/检查点都不变）⇒ done
const b3 = M.judgeUpgradeEvidencePre(base, [
  { wsKey: 'k1', name: 'w1', dir: '/d/w1', ok: true, eventCount: 2, stableEventCount: 2, checkpointCount: 5, planDigest: 'bb' },
  { wsKey: 'k2', name: 'w2', dir: '/d/w2', ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '' },
])
T.eq(b3.rows[0].phase, 'done', 'B-3 ★planDigest 变 ⇒ done（白板比内容摘要）')
T.eq(b3.rows[0].evidence.planChanged, true, 'B-3b planChanged 标记正确')

// B-4 #601 幂等正例：已有事件、计数与 PLAN 全稳定 ⇒ 已事件化，不重复写仍算完成
const stableBase = [Object.assign({}, base[0])]; const stableAfter = stableBase.map((x) => Object.assign({}, x))
const b4 = M.judgeUpgradeEvidencePre(stableBase, stableAfter)
T.eq(b4.rows[0].phase, 'done', 'B-4 ★既有事件库稳定重跑 ⇒ 幂等 done')
T.eq(b4.rows[0].evidence.alreadyEventized, true, 'B-4b 返回 alreadyEventized 证据')
T.eq(b4.overall, 'done', 'B-4c 单 workspace 幂等完成 ⇒ overall=done')
T.eq(b4.verifiable, true, 'B-4d 幂等完成快照可核实')
T.eq(b4.allUnknown, false, 'B-4e 幂等完成不冒充 unknown')
const emptyBase = [{ wsKey: 'empty', ok: true, eventCount: 0, stableEventCount: 0, checkpointCount: 0, planDigest: '' }]
const emptyAfter = emptyBase.map((x) => Object.assign({}, x))
const b4empty = M.judgeUpgradeEvidencePre(emptyBase, emptyAfter)
T.eq(b4empty.rows[0].phase, 'failed', 'B-4f 真空事件库零增量仍 failed')
T.eq(b4empty.rows[0].evidence.alreadyEventized, false, 'B-4g 空事件库不得取得幂等豁免')
const shellBase=[{wsKey:'shell',ok:true,eventCount:1,stableEventCount:0,checkpointCount:0,planDigest:'old-plan'}]
const shellAfter=shellBase.map(x=>({...x}))
const shellReplay=M.judgeUpgradeEvidencePre(shellBase,shellAfter)
T.eq(shellReplay.rows[0].phase,'failed','B-4g2 已存在但无结构内容的 shell event 不能幂等成功')
T.eq(shellReplay.rows[0].evidence.alreadyEventized,false,'B-4g3 shell events 不置 alreadyEventized')
const shellFirst=M.judgeUpgradeEvidencePre([{wsKey:'new-shell',ok:true,eventCount:0,stableEventCount:0,checkpointCount:0,planDigest:''}],[{wsKey:'new-shell',ok:true,eventCount:1,stableEventCount:0,checkpointCount:0,planDigest:''}])
T.eq(shellFirst.rows[0].phase,'failed','B-4g4 zero-to-one empty event shell is not successful migration evidence')
const shellCountMutantSrc=judgeSrc.replace('const hasEvidence = dStable > 0 || dCp > 0 || planChanged','const hasEvidence = dEv > 0 || dCp > 0 || planChanged')
T.ok(shellCountMutantSrc!==judgeSrc,'B-4g4a stable-count mutation anchor present')
const ShellCountMutant=new Function(['"use strict";',shellCountMutantSrc,'return {judgeUpgradeEvidencePre};'].join('\n'))()
T.eq(ShellCountMutant.judgeUpgradeEvidencePre([{wsKey:'new-shell',ok:true,eventCount:0,stableEventCount:0,checkpointCount:0,planDigest:''}],[{wsKey:'new-shell',ok:true,eventCount:1,stableEventCount:0,checkpointCount:0,planDigest:''}]).rows[0].phase,'done','B-4g4b restoring raw-eventCount as positive evidence is detected as unsafe')
const meaningfulFirst=M.judgeUpgradeEvidencePre([{wsKey:'new-stable',ok:true,eventCount:0,stableEventCount:0,checkpointCount:0,planDigest:''}],[{wsKey:'new-stable',ok:true,eventCount:1,stableEventCount:1,checkpointCount:0,planDigest:''}])
T.eq(meaningfulFirst.rows[0].phase,'done','B-4g5 first meaningful structured event is positive evidence')
const regressed = M.judgeUpgradeEvidencePre(stableBase, [{ ...stableBase[0], eventCount: 1 }])
T.eq(regressed.rows[0].phase, 'failed', 'B-4h 事件数倒退不得当作幂等成功')
const alreadyGate = 'const alreadyEventized = !!(base && Number(base.stableEventCount) > 0 && Number(cur.stableEventCount) > 0 && dStable === 0 && dEv === 0 && dCp === 0 && !planChanged)'
T.eq((judgeSrc.match(/const alreadyEventized =/g) || []).length, 1, 'B-4i 幂等判据源码锚唯一')
const MutatedAlready = new Function(['"use strict";', judgeSrc.replace(alreadyGate, 'const alreadyEventized = false;'), 'return { judgeUpgradeEvidencePre };'].join('\n'))()
T.eq(MutatedAlready.judgeUpgradeEvidencePre(stableBase, stableAfter).rows[0].phase, 'failed', 'B-4j 去掉 alreadyEventized 判据后幂等场景转红')
// ★★关键区分：同一份输入若**读不到磁盘**（ok:false），结论必须变成「不可核实」而不是 failed
const b4u = M.judgeUpgradeEvidencePre(base, base.map((x) => Object.assign({}, x, { ok: false, reason: 'plan-unreadable' })))
T.eq(b4u.verifiable, false, 'B-4k ★★读不到磁盘 ⇒ verifiable=false（不可核实，不等于失败）')
T.eq(b4u.allUnknown, true, 'B-4l allUnknown=true')
T.eq(b4.verifiable !== b4u.verifiable, true, 'B-4m ★两者必须可区分（防「一律 failed」或「一律 unknown」的恒真判据）')

// B-5 ★白板「字节相同但内容不同」必须能区分 —— 用摘要而不是字节数
const b5 = M.judgeUpgradeEvidencePre(
  [{ wsKey: 'k1', name: 'w1', dir: '/d', ok: true, eventCount: 1, stableEventCount: 1, checkpointCount: 1, planDigest: 'aaaa' }],
  [{ wsKey: 'k1', name: 'w1', dir: '/d', ok: true, eventCount: 1, stableEventCount: 1, checkpointCount: 1, planDigest: 'bbbb' }],
)
T.eq(b5.rows[0].phase, 'done', 'B-5 ★同长不同内容的白板（摘要不同）也判 done')

// B-6 快照读不到 ⇒ unknown（不假装成功也不假装失败）
const b6 = M.judgeUpgradeEvidencePre(base, [
  { wsKey: 'k1', name: 'w1', dir: '/d/w1', ok: false, reason: 'event-store-unreadable', eventCount: 0, checkpointCount: 0, planDigest: '' },
])
T.eq(b6.rows[0].phase, 'unknown', 'B-6 ★快照读不到 ⇒ unknown')
T.eq(b6.overall, 'unknown', 'B-6b overall=unknown')

// B-7 全部区都有证据 ⇒ done
const b7 = M.judgeUpgradeEvidencePre(
  [{ wsKey: 'k1', ok: true, eventCount: 1, stableEventCount: 1, checkpointCount: 1, planDigest: 'a' }, { wsKey: 'k2', ok: true, eventCount: 1, stableEventCount: 1, checkpointCount: 1, planDigest: 'b' }],
  [{ wsKey: 'k1', ok: true, eventCount: 2, stableEventCount: 2, checkpointCount: 1, planDigest: 'a' }, { wsKey: 'k2', ok: true, eventCount: 1, stableEventCount: 1, checkpointCount: 2, planDigest: 'b' }],
)
T.eq(b7.overall, 'done', 'B-7 全部区都有证据 ⇒ overall=done')

console.log('')
console.log('== C. #558①  前端 model value（源码锚点 + 真调用抽取函数）==')
// C-1 value 拼接用分隔符
T.ok(CLI.indexOf("var val = String(p.id || '') + '\\u0001' + String(m.id || '')") >= 0, 'C-1 选项 value = provider + 分隔符 + model')
// C-2 onChange 必须整串存（不得 slice(0, at)）
const onChangeBlock = (function () {
  const i = CLI.indexOf("'data-dam-wizard-model'")
  return i < 0 ? '' : CLI.slice(i, i + 600)
})()
T.ok(onChangeBlock.length > 0, 'C-2 找到模型 select 代码块')
T.ok(onChangeBlock.indexOf('setModelSel(raw)') >= 0, 'C-2b ★★onChange 保存**整串**（与 option value 同源）')
T.ok(!/setModelSel\(at >= 0 \? raw\.slice\(0, at\)/.test(onChangeBlock), 'C-2c ★旧写法（只存 provider）已不存在')
// C-3 发送时拆分
T.ok(CLI.indexOf('var _mdlProvider = _atM >= 0 ? _mdl.slice(0, _atM) : \'\'') >= 0, 'C-3 ★发送时把整串拆成 provider')
T.ok(CLI.indexOf('model: _mdlId, provider: _mdlProvider') >= 0, 'C-3b ★payload 发 model=模型 id + provider 分开')
// C-4 真执行：模拟 onChange + 发送时的拆分
const splitModel = new Function('modelSel', [
  'var _mdl = String(modelSel || "")',
  'var _atM = _mdl.indexOf(String.fromCharCode(1))',
  'var _mdlProvider = _atM >= 0 ? _mdl.slice(0, _atM) : ""',
  'var _mdlId = _atM >= 0 ? _mdl.slice(_atM + 1) : _mdl',
  'return { model: _mdlId, provider: _mdlProvider }',
].join('\n'))
T.eq(splitModel('provA' + String.fromCharCode(1) + 'modelX'), { model: 'modelX', provider: 'provA' }, 'C-4 ★真执行：整串正确拆成 model/provider')
T.eq(splitModel(''), { model: '', provider: '' }, 'C-4b 空值 ⇒ 两项都空（不抛）')

console.log('')
console.log('== D. #558①  档位口径同源（前端 = 后端 = 估算表）==')
T.ok(CLI.indexOf("useState('medium')") < 0, 'D-1 ★默认档位不再是 medium（宿主不认）')
T.ok(CLI.indexOf("var effortPair = useState('')") >= 0, 'D-1b 默认强度为空（跟随模型默认）')
T.ok(CLI.includes('omitReasoningEffort: !effort'), 'D-1c 默认 payload 要求后端不下发 reasoningEffort')
for (const ef of ['off', 'low', 'high', 'max']) {
  T.ok(CLI.indexOf("['" + ef + "', T(") >= 0, 'D-2 前端定义档位文案 ' + ef)
  T.ok(CLI.includes("supportedEfforts.indexOf(choices[ci][0]) >= 0"), 'D-2b 档位按模型声明能力过滤')
}
T.ok(CLI.indexOf("effortOpt('medium'") < 0, 'D-3 ★前端不再提供 medium')
T.ok(CLI.indexOf('data-dam-wizard-effort-hint') >= 0, 'D-4 ★显示实际生效值（effort-hint 带 data 属性）')
T.ok(/实际以账单为准|the bill is authoritative/.test(CLI), 'D-5 ★文案写明「实际以账单为准」')
T.ok(/max 按 high 上界估算|max is estimated at the high upper bound/.test(CLI), 'D-6 ★文案写明「max 按 high 上界估算」')

console.log('')
console.log('== E. ★变异必红（改回旧实现 ⇒ 断言必红）==')
// E-1 变异 resolveSubAgentOptionsPre：不校验白名单（静默接受 medium）
const mut1 = resolveSrc.replace("if (oEffort && SUBAGENT_EFFORT_WHITELIST.indexOf(oEffort) < 0) {", 'if (false) {')
T.ok(mut1 !== resolveSrc, 'E-1a 变异体已生成（锚串命中）')
const M1 = new Function(['"use strict";', whitelistSrc, subOptSrc, mut1, 'return { resolveSubAgentOptionsPre };'].join('\n'))()
const m1 = M1.resolveSubAgentOptionsPre({ reasoningEffort: 'medium' }, CFG, 'long')
T.eq(m1.ok, true, 'E-1b 变异体静默接受 medium（证明 A-3 的拒绝是真判据，不是恒真）')

// E-2 变异 judge：只要有快照就判 done（回到「不看证据」）
const mut2 = judgeSrc.replace('const hasEvidence = dStable > 0 || dCp > 0 || planChanged', 'const hasEvidence = true')
T.ok(mut2 !== judgeSrc, 'E-2a 变异体已生成')
const M2 = new Function(['"use strict";', mut2, 'return { judgeUpgradeEvidencePre };'].join('\n'))()
const m2 = M2.judgeUpgradeEvidencePre(emptyBase, emptyAfter)
T.eq(m2.rows.every((r) => r.phase === 'done'), true, 'E-2b 变异体把零写入判成 done（证明 B-4 有区分力）')

// E-3 变异判定：白板改回「比字节数」的等价形态（这里用「永远认为没变」模拟）
const mut3 = judgeSrc.replace('const planChanged = prevDigest !== curDigest', 'const planChanged = false')
const M3 = new Function(['"use strict";', mut3, 'return { judgeUpgradeEvidencePre };'].join('\n'))()
const m3 = M3.judgeUpgradeEvidencePre(
  [{ wsKey: 'k1', ok: true, eventCount: 0, checkpointCount: 0, planDigest: 'aa' }],
  [{ wsKey: 'k1', ok: true, eventCount: 0, checkpointCount: 0, planDigest: 'bb' }],
)
T.eq(m3.rows[0].phase, 'failed', 'E-3 变异体看不到白板变化 ⇒ 判 failed（证明 B-3 有区分力）')

console.log('')
console.log('== F. [守卫·非功能证据] 接线在位（可证伪，但不算功能验收）==')
T.ok(IX.indexOf('resolveSubAgentOptionsPre(override, this.config, lane)') >= 0, 'F-1 runSubagent 内部真解析 override')
T.ok(IX.includes('run = await start(_ao && _ao.ok ? _ao.value : undefined)') && /await callSubagentStartPre\([\s\S]{0,400}\.\.\.\(agentOptions \? \{ agentOptions \} : \{\}\)/.test(IX), 'F-2 主路径经共用启动器下发解析后的 agentOptions')
T.ok(IX.indexOf('agentOptions: subAgentOptions({ ...this.config, subagentModel: fbModel') < 0, 'F-3 回退路径已不再「只跑全局」（半修防线）')
T.ok(IX.indexOf('_aoCommit.override') >= 0, 'F-4 startUpgradeJobPre 把 override 传给 runSubagent')
T.ok(IX.indexOf('evidenceBaseline') >= 0, 'F-5 start 落写前证据快照')
T.ok(IX.indexOf('judgeUpgradeEvidencePre(_base, _after)') >= 0, 'F-6 finish 用证据判定终态')
T.ok(IX.indexOf('evidence-insufficient') >= 0, 'F-7 证据不足时写入可判读的 error')
T.ok(IX.includes('omitReasoningEffort: _omitReasoningEffort'), 'F-8 upgrade start 将默认强度标为显式省略')
T.ok(IX.includes('resolveSubagentReasoningEffortsPre(this._llm'), 'F-9 显式强度按后端模型能力核验')
T.eq(M.subagentResultErrorMessagePre({ output: [{ type: 'text', text: 'partial must not win' }], reason: { kind: 'error', error: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'provider rejected max' } } }), 'UNSUPPORTED_REASONING_EFFORT: provider rejected max', 'F-10 已返回的结构化错误优先于正文')
T.ok(IX.includes('error.subagentOutcome = outcome.kind') && IX.includes('return engineRef.finishUpgradeJobPre(agent, jobId, {'),
  'F-11 升级入口将执行失败送到原任务的终态提交，结算不明单独保留')
T.eq((IX.match(/legacyScope: 'workspace'/g) || []).length, 3, 'F-12 refresh、upgrade prompt、upgrade-status 三条路径都用 workspace-local legacy scope')

console.log('')
console.log('== G. ★Lead 裁决三条（2026-11-08）==')
// ① 存量 effort=medium 必须能续跑
T.eq(M.normalizeEffortPre('medium'), { ok: true, effort: 'medium' }, 'G-1 ★★存量 effort=medium 归一不报错（老 run 记录可续跑）')
T.eq(M.estimateUpgradeCostPre({ chars: 1000, effort: 'medium' }).ok, true, 'G-1b 存量 medium 仍能估算（表里有比例，不报 no-ratio）')
T.ok(/LEGACY_EFFORT_ALIAS_PRE\s*=\s*Object\.freeze\(\{\s*medium:\s*'high'\s*\}\)/.test(IX), 'G-1c ★start 入口有 legacy 别名表（medium→high，不拒绝老任务）')
T.ok(/_aoRaw0[\s\S]{0,500}LEGACY_EFFORT_ALIAS_PRE/.test(IX), 'G-1d ★该别名在 resolveSubAgentOptionsPre **之前**生效（不是事后补救）')
T.ok(IX.indexOf('legacy effort mapped') >= 0, 'G-1e 映射时记 diag 留痕（不静默）')

// ② evidenceNote / evidenceVerdict 必须能被前端读到
T.ok(/evidenceNote:\s*String\(\(st && st\.evidenceNote\)/.test(IX), 'G-2 ★★status 路由回显 evidenceNote（不只在 state 里躺着）')
T.ok(/evidenceVerdict:\s*\(st && st\.evidenceVerdict\)/.test(IX), 'G-2b ★status 路由回显 evidenceVerdict（逐区明细）')
T.ok(CLI.indexOf('data-dam-progress-count') >= 0 && CLI.indexOf("'unverified'") >= 0, 'G-2c ★前端有 unverified 计数槽（data-dam-progress-count=unverified）')
T.ok(CLI.indexOf('data-dam-wizard-evidence-note') >= 0, 'G-2d ★前端渲染 evidenceNote 原文（data-dam-wizard-evidence-note）')
T.ok(/其中未核实|unverified /.test(CLI), 'G-2e ★文案写明「其中未核实 N」而不是只给一个干净数字')
T.ok(/不代表未写入|does not mean nothing was written/.test(CLI), 'G-2f ★文案说明「不代表未写入」（不误导用户）')

// ③ perWorkspace 不存 dir 的决策必须写在注释里
T.ok(/故意不在 perWorkspace 里存 dir/.test(IX), 'G-3 ★注释写明「故意不在 perWorkspace 存 dir」')
T.ok(/evidenceBaseline\[wsKey\]\.dir|evidenceBaseline 的 dir/.test(IX), 'G-3b ★注释写明反查通道（evidenceBaseline.dir）')
T.ok(/memoryRoot\/wsKey/.test(IX), 'G-3c ★注释写明第二反查通道（memoryRoot/wsKey）')
T.ok(/schema 变更/.test(IX), 'G-3d ★注释写明动机（避免 schema 变更）')

T.done()
