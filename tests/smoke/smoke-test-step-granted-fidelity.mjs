#!/usr/bin/env node
/**
 * 同一模型请求内「完整版额度」的授予身份判据回归。
 *
 * 语义：宿主处理一个模型请求会调 text() 两次（装配帧被丢弃，准入帧才进模型）；
 *   两次之间宿主还可能追加 step/end + step/start。
 *   ⇒ 同一请求的第二、第三帧必须复读第一帧的字节，**不得再授予一次完整版**。
 *
 * 判据分两层：
 *   S 结构层 —— 授予身份必须在**每个授予点**同批落下、在清场点复位；闸门必须「两侧非空 + 精确相等」。
 *     这一层锁判据本身（端到端很难把三道防线同时绕过）。身份字段的载体两家实现不同
 *     （release 用 _stepGrantedRequestKey，preview 用 _stepGrantedSeq），故只锁语义、不锁字段名。
 *   G 行为层 —— 用真实事件顺序驱动抽取出的生产决策段，断言「一个请求只有一次授予」。
 *
 * 抽取方式与既有套件同源：决策段 = `let tieredFullGranted = false` 起、到最后一个 finalizePre 出口；
 * finalizePre 本体单独抽取；请求键来自生产模块 lib/injection/request-scope.js。
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { claimedHuman, deliveryRequestScope } from '../../lib/injection/request-scope.js'

const SRC = readFileSync(process.env.DAM_INDEX_JS || new URL('../../lib/index.js', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
const HEAD = 'let tieredFullGranted = false'
const TAIL = 'return finalizePre(snap + engine.renderReflectionRequest())'
const S0 = SRC.indexOf(HEAD)
const S1 = SRC.lastIndexOf(TAIL)
if (S0 < 0 || S1 <= S0) throw new Error('decision section not found')
const BODY = SRC.slice(S0, S1 + TAIL.length)
const FIN = (() => {
  const A = 'const finalizePre = (txt, hangGranted = false) => {'
  const i0 = SRC.indexOf(A)
  if (i0 < 0) throw new Error('finalizePre not found')
  let depth = 0
  for (let i = i0; i < SRC.length; i++) {
    const c = SRC[i]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return SRC.slice(i0, i + 1) + ';' }
  }
  throw new Error('finalizePre unbalanced')
})()
const grab = (name) => {
  const i0 = SRC.indexOf('  ' + name + '(agent) {')
  if (i0 < 0) throw new Error(name + ' not found')
  let depth = 0, end = -1
  for (let i = SRC.indexOf('{', i0); i < SRC.length; i++) {
    const c = SRC[i]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  return SRC.slice(i0, end).replace(name + '(agent) {', 'function (agent) {')
}
const callTurnKey = new Function('agent', 'sessionEventsOf', 'return (' + grab('turnBoundaryKeyPre') + ')(agent)')
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
  .split(/\r?\n/).map(l => l.replace(/\/\/[^\r\n]*/, '')).join('\n')
const CODE = stripComments(BODY)
const NL = String.fromCharCode(10)
const snapshot = (tag) => ['<memory_system>', '[最近 1 天工作日志(尾部)]', '[2026-10-05] ' + tag,
  '[白板 PLAN.md]', '</memory_system>'].join(NL)
const GRANTED = /→ 完整版（/
const REPLAYED = /复读|同一请求已授予/

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok - ' + msg) } else { fail++; console.log('  FAIL - ' + msg) } }
const notes = []

console.log('=== S 结构层：授予身份必须与「已授予」标记同批落盘，且闸门是精确比较 ===')
{
  const fpGrant = CODE.match(/_stepGrantedFp\s*=\s*snap/g) || []
  // 身份取值必须与授予点**同源**：`_rqK`（已解出的请求键）或直接 `engine.requestIdPre(agent)`。
  //   两者都指向同一个量，字面不必一致 —— 断言的是语义同一，不是文本同一。
  const paired = CODE.match(/_stepGrantedFp\s*=\s*snap[\s\S]{0,320}?(?:_stepGrantedRequestKey\s*=\s*(?:_rqK|String\(engine\.requestIdPre\(agent\)\s*\|\|\s*'')|_stepGrantedSeq\s*=\s*Number\()/g) || []
  const clears = CODE.match(/stTop\._stepGrantedFp\s*=\s*''/g) || []
  const clearsIdentity = /stTop\._stepGranted(RequestKey\s*=\s*''|Seq\s*=\s*0)/.test(CODE)
  // 授予点分两类：①三处**决策点**（在判据分支里决定给完整版）；
  //   ②一处**兜底出口记账**（:26168 之后的 gap=0 出口，此时已经决定给完整版，只是补记身份）。
  //   后者是 2026-12-22 为「gap=0 时同一请求两次完整注入」补的，它不是新的决策点 ——
  //   若把它算作决策点，S1-a 的语义（「授予决策恰 3 处」）就失真。
  const tailGrant = CODE.match(/diag\('tiered inject: → 完整版（兜底）'\)[\s\S]{0,900}?_stepGrantedFp\s*=\s*snap/g) || []
  ok(tailGrant.length === 1,
    'S1-a0 ★兜底出口（gap=0）必须同批落下授予身份 —— 否则该请求第二帧会再给一次完整版（实测 ' + tailGrant.length + ' 处）')
  // 2026-12-26 判据计数订正：4 个决策点（_grantByGap 主授予 + 同请求 _stepGrantedFp 幂等复读 + _postCompactPending 压缩旁路
  //   + st._snapFp===undefined 首次注入落点）+ 1 个兜底出口记账 = 5（此前注释写「3 决策点」漏算了压缩旁路那一处）。
  ok(fpGrant.length === 5,
    'S1-a1 授予身份落点 = 4 决策点 + 1 兜底出口记账（实测 ' + fpGrant.length + '）')
  ok(paired.length === fpGrant.length,
    'S1-b ★每个落点都同批落下授予身份（配对 ' + paired.length + ' / 落点 ' + fpGrant.length + '）')
  ok(clears.length >= 1 && clearsIdentity,
    'S1-c 回滚/清场点同时复位标记与授予身份（实测 ' + clears.length + ' 处）')
  // 判据必须是「两侧都非空 && 精确相等」。放宽成 || 或 substring 会把跨请求误判成同请求，
  //   而「恒真」会让完整版在整个会话里被无限续命。
  const saved = /const _grantRequestKeySaved = String\(stG2 && stG2\._stepGrantedRequestKey \|\| ''\)/.test(CODE)
  const current = /const _requestKeyCurrent = String\(engine\.requestIdPre\(agent\) \|\| ''\)/.test(CODE)
  const exact = /const _sameRequestAlreadyGranted = !!\(_grantRequestKeySaved && _requestKeyCurrent[\s\S]{0,80}_grantRequestKeySaved === _requestKeyCurrent\)/.test(CODE)
  const gated = /if \(stG2 && stG2\._stepGrantedFp && _sameRequestAlreadyGranted\) \{/.test(CODE)
  ok(saved, 'S2-a 判据先取「授予时身份」（缺省空串，不得用 undefined 参与比较）')
  ok(current, 'S2-b 判据再取「当前请求身份」，与授予点同源（engine.requestIdPre）')
  ok(exact, 'S2-c ★判据是两条非空 + 精确相等（不是 ||、不是 substring、不是恒真）')
  ok(gated, 'S2-d 保真闸同时要求「本请求已授予过完整版」与「身份相同」')
  // 反向纪律：授予身份必须是**请求级**，不得换成 step 号 / turn 号字符串。
  ok(!/_stepGrantedRequestKey\s*=\s*[^\n]*stepScopeKeyPre/.test(CODE),
    'S3-a ★授予身份不得取自 step 键（step 号在同一请求内会变 ⇒ 保真失效、完整版被次帧覆盖）')
  ok(!/_stepGrantedRequestKey\s*=\s*(tkEff|turnKey)/.test(CODE),
    'S3-b 授予身份不得取自 turn 键（同 turn 多请求会恒等 ⇒ 完整版被无限续命）')
  ok(!/_stepGrantedRequestKey\s*=\s*(stepSeqNow|stepKeyTop|_stepSeqKey)/.test(CODE),
    'S3-c 授予身份不得取自计数器/键名本身（计数推进时机与请求边界不同源）')
}

console.log('')
console.log('=== G 行为层：真实事件顺序（装配帧 → step/start → 准入帧）驱动生产决策段 ===')

function host(opts = {}) {
  const gap = opts.gap === undefined ? 40 : opts.gap
  const st = { _slimStep: 0, _slimCount: 0, _humanFullKey: undefined, _snapFp: undefined,
    _snapLogFp: '', _snapRound: 0, _snapLastRound: 0 }
  if (opts.humanPending) { st._humanPending = true; st._humanConsumedKey = 'prior-request' }
  // 2026-12-26：普通间隔补发由 fullGapFullEnabled 显式布尔开启（默认 false）。本组测「按间隔重新授予」节奏，显式开启之。
  const config = { fullGapFullEnabled: true, snapshotMinGapRounds: gap, snapshotTieredInject: true, slimEveryRounds: 15,
    snapshotReinjectOnCompact: true }
  const events = [], agent = { session: { events } }
  const scope = () => deliveryRequestScope(events)
  const engine = {
    stateFor: () => st, runtimeFor: () => ({ contextVersion: 0 }),
    turnBoundaryKeyPre: a => callTurnKey(a, s => s.events),
    humanTurnSeqPre: () => scope().humanSeq ?? null,
    requestIdPre: () => scope().key,
    renderReflectionRequest: () => '', config,
  }
  const render = new Function('engine', 'agent', 'gap', 'snap', 'slimText', 'diag', 'createHash',
    'parseGapRoundsPre', '_currentHumanRequestPre', FIN + NL + BODY)
  const emit = (type, data) => events.push({ seq: events.length + 1, type, data })
  emit('turn/start', { turn: 1 })
  emit('user/message', { source: { kind: 'user' } })
  const claim = { key: scope().key, position: '1:1', human: true }
  st._deliveryClaimPre = claim
  let lines = []
  const diag = (m) => lines.push(String(m))
  const frame = (tag) => {
    lines = []
    const text = render(engine, agent, gap, snapshot(tag), '<memory_system>SLIM</memory_system>', diag,
      createHash, (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : fallback,
      () => claim.human)
    const tier = lines.filter(l => /tiered inject/.test(l))
    return { tag, text, key: scope().key, seq: st._stepSeq, tier,
      kind: text.includes('<memory_system>SLIM</memory_system>') ? 'slim'
        : text.includes('[白板 PLAN.md]') ? 'full' : 'empty',
      grants: tier.filter(l => GRANTED.test(l) && !REPLAYED.test(l)).length,
      replays: tier.filter(l => REPLAYED.test(l)).length }
  }
  return { st, emit, frame, scope }
}

console.log('=== G0 节流关闭（gap=0）时同一请求仍只授予一次（兜底出口记账）===')
{
  // gap=0 会让 :25941/:25956/:26104/:26144 等全部 `gap > 0 && …` 分支整段跳过，
  // 直接落到「完整版（兜底）」出口。该出口 2026-12-22 之前不记授予身份 ⇒
  // 同一请求的第二帧回来时 tieredFullGranted 仍为 false，重新判一遍又给一次完整版。
  // 这条用例真执行生产决策段：只断言运行时行为，不看源码里有没有那几行。
  const H = host({ gap: 0 })
  const a = H.frame('A')
  H.emit('step/start', { turn: 1, step: 1 })
  const b = H.frame('B')
  ok(a.kind === 'full', 'G0-a gap=0 时装配帧给完整版（kind=' + a.kind + '）')
  ok(a.key === b.key, 'G0-b 两帧同请求键（' + a.key + '）')
  ok(b.grants === 0, 'G0-c ★gap=0 时准入帧不得再授予（grants=' + b.grants + '；若为 1 则兜底出口漏记授予身份）')
  ok(b.text === a.text, 'G0-d 准入帧逐字节复读装配帧')
}

console.log('=== G1 同一请求两帧：准入帧不得再授予，且字节与装配帧相同 ===')
{
  const H = host({ gap: 40 })
  const a = H.frame('A')
  H.emit('step/start', { turn: 1, step: 1 })
  const b = H.frame('B')
  ok(a.kind === 'full' && a.grants === 1, 'G1-a 装配帧授予一次完整版（grants=' + a.grants + '）')
  ok(a.key === b.key, 'G1-b 两帧同请求键（' + a.key + '）')
  ok(b.grants === 0, 'G1-c ★准入帧不再授予（grants=' + b.grants + '）')
  ok(b.text === a.text, 'G1-d 准入帧逐字节复读装配帧（宿主整串去重，不重复投递）')
}

console.log('')
console.log('=== G2 帧间快照变化（日志追加一行）：仍须复读，不得换成新授予 ===')
{
  const H = host({ gap: 40 })
  const a = H.frame('A')
  H.emit('step/start', { turn: 1, step: 1 })
  const b = H.frame('B')
  ok(b.grants === 0, 'G2-a ★快照变化后准入帧仍不授予（grants=' + b.grants + '）')
  ok(b.text === a.text, 'G2-b 准入帧仍是上一份完整帧（字节相同 ⇒ 不新增注入面）')
}

console.log('')
console.log('=== G3 真人待办在场（pre-step 已置 _humanPending）：同一请求仍只授予一次 ===')
{
  const H = host({ gap: 40, humanPending: true })
  const a = H.frame('A')
  H.emit('step/start', { turn: 1, step: 1 })
  const b = H.frame('B')
  ok(a.grants === 1, 'G3-a 装配帧授予（grants=' + a.grants + '）')
  ok(b.grants === 0, 'G3-b ★真人待办在场时准入帧也不重复授予（grants=' + b.grants + '）')
}

console.log('')
console.log('=== G4 新请求（宿主已 append step/end）：允许重新授予，且只授一次 ===')
{
  const H = host({ gap: 1 })
  H.frame('A'); H.emit('step/start', { turn: 1, step: 1 }); H.frame('B')
  H.emit('step/end', { turn: 1, step: 1 })
  H.emit('step/start', { turn: 1, step: 2 })
  const c = H.frame('C')
  const d = H.frame('D')
  ok(c.grants === 1, 'G4-a 新请求可重新授予（grants=' + c.grants + '，key=' + c.key + '）')
  ok(d.grants === 0, 'G4-b 该请求第二帧不重复授予（grants=' + d.grants + '，key=' + d.key + '）')
}

console.log('')
console.log('=== G5 已知边界（只留证据，不判红）：gap=0 时保真闸整段被 gap>0 跳过 ===')
{
  const H = host({ gap: 0 })
  const a = H.frame('A')
  H.emit('step/start', { turn: 1, step: 1 })
  const b = H.frame('B')
  notes.push('gap=0：装配帧 kind=' + a.kind + '/grants=' + a.grants
    + '，准入帧 kind=' + b.kind + '/grants=' + b.grants
    + '，两帧字节相同=' + (b.text === a.text))
  ok(a.grants === 1, 'G5-a gap=0 下装配帧走的是未记账兜底出口（grants=' + a.grants + '）')
  ok(/gap > 0 && snap && !tieredFullGranted/.test(CODE),
    'G5-b 保真闸仍以 gap>0 为前提（该边界与 preview 同形，非本批回归）')
}

console.log('')
console.log('=== G6 单帧授予次数上限 ===')
{
  const H = host({ gap: 40 })
  const b = H.frame('A')
  ok(/^[ts]:\d+$/.test(H.scope().key), 'G6-a 请求键取自边界事件（' + JSON.stringify(H.scope().key) + '）')
  ok(b.grants <= 1, 'G6-b 单帧授予次数 ≤ 1（grants=' + b.grants + '）')
}

for (const n of notes) console.log('  note - ' + n)
console.log('')
console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)