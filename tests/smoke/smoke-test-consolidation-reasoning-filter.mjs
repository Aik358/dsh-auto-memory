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
  ok('水位调用点仍用原函数', SRC.includes('const messages = extractSessionMessages(agent) || []'))
  ok('沉淀调用点已切专用函数（带 turn 限窗）', SRC.includes('const messages = extractConsolidationSessionMessages(agent, turn)'))
  ok('不存在 type || role 的判据写法', !/v\.type\s*\|\|\s*v\.role/.test(SRC))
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