#! /usr/bin/env node
/** [consolidation-reasoning-filter] 自动沉淀专用抽取器：剔除 reasoning、不误伤正文。
 *  判据纪律：本套件**真执行**抽取出来的生产函数（源码花括号配平 + new Function），
 *  不是「源码含某字符串」的静态断言。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')
const WATER_SRC = readFileSync(new URL('../../lib/continuation/water.js', import.meta.url), 'utf8')

// 从源码花括号配平抽取 async 薄壳方法（供真执行验证委托链路）
function extractAsyncMethod(src, anchor) {
  const i = src.indexOf(anchor)
  if (i < 0) throw new Error('not found method: ' + anchor)
  const bodyOpen = src.indexOf('{', src.indexOf(')', i))
  let d = 0, j = i
  for (j = bodyOpen; j < src.length; j++) {
    const c = src[j]
    if (c === '{') d++
    else if (c === '}') { d--; if (d === 0) { j++; break } }
  }
  return src.slice(i, j).replace(/^async\s+/, 'async function ')
}

function extractFn(anchor) {
  const i = SRC.indexOf(anchor)
  if (i < 0) throw new Error('not found: ' + anchor)
  let d = 0, j = i
  for (; j < SRC.length; j++) {
    const c = SRC[j]
    if (c === '{') d++
    else if (c === '}') { d--; if (d === 0) { j++; break } }
  }
  return SRC.slice(i, j)
}

const constLine = SRC.split('\n').find(l => l.includes('const CONSOLIDATION_REASONING_TYPES'))
if (!constLine) throw new Error('not found: CONSOLIDATION_REASONING_TYPES')
const fnSrc = extractFn('function textOfContentForConsolidation(content) {')
const typed = new Function(constLine + '\n' + fnSrc + '\n return textOfContentForConsolidation;')()

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ok - ' + name) }
  else { fail++; console.log('  FAIL - ' + name + (extra ? '  ' + extra : '')) }
}

console.log('[R1] 过滤生效：reasoning 整块跳过（含其嵌套无 type 子块）')
{
  const content = [
    { type: 'text', text: 'Q' },
    { type: 'reasoning', text: 'COT_SECRET', content: [{ text: 'NESTED_COT' }] },
    { type: 'thinking', text: 'THINK_SECRET' },
    { type: 'reasoning_content', text: 'RC_SECRET' },
    { type: 'text', text: 'A' },
  ]
  const got = typed(content)
  ok('只剩可见正文 QA', got === 'QA', 'got=' + JSON.stringify(got))
  ok('COT_SECRET 不在结果里', !got.includes('COT_SECRET'))
  ok('NESTED_COT 不在结果里（整块跳过，不递归进 reasoning）', !got.includes('NESTED_COT'))
  ok('thinking 别名被滤', !got.includes('THINK_SECRET'))
  ok('reasoning_content 别名被滤', !got.includes('RC_SECRET'))
}

console.log('[R2] 不误伤：text / 无 type / input_text / 嵌套正文都保留')
{
  ok('type=text 保留', typed([{ type: 'text', text: 'body' }]) === 'body')
  ok('无 type 但有 text 保留', typed([{ text: 'notype' }]) === 'notype')
  ok('无 type 但有 input_text 保留', typed([{ input_text: 'inp' }]) === 'inp')
  ok('type=text 里的嵌套 content 递归保留', typed([{ type: 'text', content: [{ text: 'nested' }] }]) === 'nested')
  ok('纯字符串 content 保留', typed('plain') === 'plain')
  ok('数组嵌套字符串保留', typed(['a', ['b']]) === 'ab')
}

console.log('[R3] 判据不越界：只看自身显式 type，绝不 type||role、不看 kind')
{
  ok('role=reasoning 但无 type ⇒ 保留（证明没写 type||role）', typed([{ role: 'reasoning', text: 'roleonly' }]) === 'roleonly')
  ok('kind=reasoning 但无 type ⇒ 保留（证明没看 kind）', typed([{ kind: 'reasoning', text: 'kindonly' }]) === 'kindonly')
  ok('type=assistant 不属排除集 ⇒ 保留', typed([{ type: 'assistant', text: 'asst' }]) === 'asst')
  ok('大小写归一：TYPE=REASONING 也滤', typed([{ type: 'REASONING', text: 'up' }]) === '')
}

console.log('[R4] tool-call 的 arguments 不被混入（与旧 textOfContent 口径一致）')
{
  const content = [
    { type: 'text', text: '前' },
    { type: 'tool-call', id: 't1', name: 'read', arguments: '{"p":1}' },
    { type: 'text', text: '后' },
  ]
  const got = typed(content)
  ok('结果恰为 前后', got === '前后', 'got=' + JSON.stringify(got))
  ok('不含 tool-call 参数', !got.includes('"p"'))
}

console.log('[R5] 结构性守卫：原函数与两处调用点未被破坏')
{
  ok('extractSessionMessages 原始函数头仍在', SRC.includes('function extractSessionMessages(agent) {'))
  ok('水位调用点仍用原函数（已迁至 lib/continuation/water.js）', WATER_SRC.includes('const messages = extractSessionMessages(agent) || []'))
  ok('沉淀调用点已切专用函数（带 turn 限窗）', SRC.includes('const messages = extractConsolidationSessionMessages(agent, turn)'))
  ok('不存在 type || role 的判据写法（index.js 与 water.js 双查）',
    !/v\.type\s*\|\|\s*v\.role/.test(SRC) && !/v\.type\s*\|\|\s*v\.role/.test(WATER_SRC))
  ok('正向反证①：index.js 静态 import checkWaterLevelPre 且 async checkWaterLevel 薄壳委托',
    SRC.includes("import { checkWaterLevelPre } from './continuation/water.js'") &&
    /async checkWaterLevel\(agent\)\s*\{\s*return checkWaterLevelPre\.call\(this, agent,/.test(SRC))
}

console.log('[R5b] 正向反证②：真执行 index.js 抽出的 checkWaterLevel 薄壳，验证真实委托 checkWaterLevelPre')
{
  const shellSrc = extractAsyncMethod(SRC, 'async checkWaterLevel(agent) {')
  const calls = []
  const sentinel = { ratio: 0.42, marker: 'WATER_SHELL_DELEGATED' }
  const fakeThis = { marker: 'ENGINE_THIS' }
  const fakeAgent = { session: { id: 'agent-water-1' } }
  const shellFn = new Function(
    'checkWaterLevelPre', 'extractSessionMessages', 'reflectionDigest', 'truncateHead', 'sessionEventsOf', 'diag',
    shellSrc + '\n return checkWaterLevel;'
  )(
    function (agent, deps) { calls.push({ thisArg: this, agent, depsKeys: Object.keys(deps || {}).sort() }); return Promise.resolve(sentinel) },
    function extractSessionMessages() {}, function reflectionDigest() {}, function truncateHead() {}, function sessionEventsOf() {}, function diag() {}
  )
  const out = await shellFn.call(fakeThis, fakeAgent)
  ok('薄壳真调用委托 checkWaterLevelPre.call(this, agent, deps) 并原样返回其结果',
    calls.length === 1 && calls[0].thisArg === fakeThis && calls[0].agent === fakeAgent && out === sentinel,
    'calls=' + JSON.stringify(calls.map(c => ({ sameAgent: c.agent === fakeAgent, sameThis: c.thisArg === fakeThis }))))
  ok('薄壳向 checkWaterLevelPre 注入 index.js 私有助手 extractSessionMessages 等 5 项依赖',
    JSON.stringify(calls[0] && calls[0].depsKeys) === JSON.stringify(['diag', 'extractSessionMessages', 'reflectionDigest', 'sessionEventsOf', 'truncateHead']),
    'keys=' + JSON.stringify(calls[0] && calls[0].depsKeys))
}

console.log('[R6] 真执行 extractConsolidationSessionMessages：只取本轮窗口且剔除 reasoning')
{
  const messageOfEvent = new Function(extractFn('function messageOfEvent(ev) {') + '\n return messageOfEvent;')()
  const diags = []
  const extract = new Function(
    'sessionEventsOf', 'messageOfEvent', 'diag', 'textOfContentForConsolidation',
    extractFn('function extractConsolidationSessionMessages(agent, turn) {') + '\n return extractConsolidationSessionMessages;'
  )((s) => (s && Array.isArray(s.events) ? s.events : []), messageOfEvent, (m) => diags.push(String(m)), typed)

  const userEv = (text, kind) => ({ type: 'user/message', data: { role: 'user', content: [{ type: 'text', text }], ...(kind !== undefined ? { source: { kind } } : {}) } })
  const asstEv = (parts) => ({ type: 'assistant/message', data: { turn: 0, message: { role: 'assistant', content: parts } } })
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    userEv('Q1_REAL_TURN_ONE', 'user'),
    { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'SECRET_COT_TURN1', content: [{ text: 'NESTED_COT_T1' }] }, { type: 'text', text: 'A1_VISIBLE_BODY' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    userEv('Time sampled while preparing turn 2: T2_TIME_CONTEXT_TEXT', 'time-context'),
    { type: 'assistant/message', data: { turn: 2, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'SECRET_COT_TURN2' }, { type: 'text', text: 'A2_VISIBLE_BODY' }] } } },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    userEv('AFTER_TURN_END_STRAY_TEXT'),
    { type: 'turn/start', data: { turn: 3 } },
    userEv('Q3_NEXT_TURN_MUST_NOT_LEAK'),
  ]
  const agent = { session: { id: 'r6', events } }

  const t2 = extract(agent, 2)
  ok('turn=2 只返回本轮窗口内的 2 条消息（不含 turn1、不含 turn/end 之后与 turn3 内容）',
    t2.length === 2 && t2.every(m => !String(m.text).includes('Q1_REAL') && !String(m.text).includes('AFTER_TURN_END') && !String(m.text).includes('Q3_NEXT')),
    'got=' + JSON.stringify(t2))
  ok('turn=2 的 sourceKind 透传（time-context）且 assistant 剔除 reasoning',
    t2[0].role === 'user' && t2[0].sourceKind === 'time-context' && t2[0].eventType === 'user/message' &&
    t2[1].text === 'A2_VISIBLE_BODY' && !t2[1].text.includes('SECRET_COT_TURN2'),
    'got=' + JSON.stringify(t2))

  const t1 = extract(agent, 1)
  ok('turn=1 assistant 正文为 A1_VISIBLE_BODY，不夹带 COT/NESTED_COT',
    t1.length === 2 && t1[0].text === 'Q1_REAL_TURN_ONE' && t1[0].sourceKind === 'user' &&
    t1[1].text === 'A1_VISIBLE_BODY' && !JSON.stringify(t1).includes('SECRET_COT') && !JSON.stringify(t1).includes('NESTED_COT'),
    'got=' + JSON.stringify(t1))

  const t99 = extract(agent, 99)
  ok('不存在的 turn=99 返回空数组并写诊断（绝不回退全会话）',
    Array.isArray(t99) && t99.length === 0 && diags.some(d => d.includes('turn-boundary-unavailable')),
    'got=' + JSON.stringify(t99) + ' diags=' + JSON.stringify(diags))

  const compat = extract(agent, undefined)
  ok('turn 未传时保留原全会话兼容行为（含尾部消息）',
    compat.some(m => String(m.text).includes('Q3_NEXT_TURN_MUST_NOT_LEAK')) && !JSON.stringify(compat).includes('SECRET_COT'),
    'got=' + JSON.stringify(compat))
}

console.log('')
console.log('[consolidation-reasoning-filter] 结果: pass=' + pass + ' fail=' + fail)
process.exit(fail ? 1 : 0)
