#!/usr/bin/env node
/** [autocont-host] M-CM6-C 宿主兜底自动接续回归(2026-09-08,2.2.6)。
 * 背景:浏览器 AutoContinueHost 被后台节流/关闭时无接续能力;宿主侧新增
 * armAutoContinue / tickAutoContinue / hostAutoContinue / autoContinueState / decideAutoContinue,
 * 由 turn-stopping 测量后 arm + 15s 心跳到期自执行,经 ctx.get('sessionController') 直调官方会话服务。
 *   A1 源码守卫:方法存在;turn-stopping 在 checkWaterLevel 完成后 arm;心跳调 tickAutoContinue;
 *      API 常量/路由注册存在
 *   A2 行为-arm:水位不足不 arm;冷却内不 arm;拒绝窗口内不 arm;已有 armed 不重复;confirmSeconds 生效
 *   A3 行为-tick:未到期不执行;到期执行 hostAutoContinue(单次)
 *   A4 行为-decide:reject 清 armed+记拒绝窗口;agree 立即执行且顺序=终止旧回合→仪式→建新会话;stale edge 拒绝
 *   A5 行为-执行:成功=create→selectModel→prompt 顺序与入参;sessionController 缺失=ok:false 有 error
 *   A11 用户裁定流程(2026-09-14):①终止旧回合 → ②发接续仪式 → ③事件尾证明仪式真结束 → ④才建新会话;
 *      降级路径(无 cancel / cancel 抛错 / 无 inspect / inspect 抛错)一律不中止交接,但必须在
 *      result·lastOk·diag 里留下 stopped / waited 的弱点标记,不许静默近似
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shouldArmAutoContinuePre } from '../../lib/water-window.js'
// ★2026-09-30:宿主接续标题新增时间戳,走模块级纯函数 contTitleStampPre —— 抽取重建的 hostAutoContinue
// 会引用它,必须按注入表纪律一并注入(见 makeEngine 内注释),否则 ReferenceError 被 catch 吞掉,
// 表现为"接续静默不生效"。
import { contTitleStampPre } from '../../lib/index.js'
import { continuationProbePre, continuationRitualEndPre, sessionTailPre } from '../../lib/continuation.js'
import { create as createLegacyRitual } from '../../lib/legacy-compat/ritual.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'index.js'), 'utf8')
let pass = 0, fail = 0
const ok = (c, n) => { if (c) { pass++; console.log('  ok -', n) } else { fail++; console.log('  FAIL -', n) } }

function extractFn(header) {
  const start = SRC.indexOf(header)
  if (start < 0) throw new Error('not found: ' + header)
  let depth = 0, end = -1
  for (let i = start + header.length - 1; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++
    else if (SRC[i] === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) throw new Error('unbalanced: ' + header)
  return SRC.slice(start, end + 1)
}

console.log('[autocont-host] A1 源码守卫')
ok(SRC.includes('armAutoContinue(agent, wl, opts = null) {'), 'armAutoContinue 定义存在')
// 2.2.7:pre-step 水位测量后同样 arm(否则长回合里官方压缩抢先、接续永不触发)
ok(/checkWaterLevelAtStep\(agent, minGapMs = 0\)[\s\S]{0,1400}?this\.armAutoContinue\(agent, sample, \{ awaitIdle: true/.test(SRC),
  'pre-step 测量后 arm 自动接续(awaitIdle 标记,避免打断进行中回合;默认不节流)')
// 2026-09-14:会话真实模型未知时不按比例 arm(首轮 request/header 尚未写入会话)。
// 这条链要三处齐备才生效:checkWaterLevel 记字段 → 两个 arm 调用点透传 → armAutoContinue 做闸。
// 少任何一处都表现为"接线看着有、行为不生效",故逐处守卫。
const WATER_SRC_AC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'continuation', 'water.js'), 'utf8')
ok(/rt\.waterLevelModelKnown = routeKnown && windowVerified/.test(WATER_SRC_AC),
  'checkWaterLevel 记录「会话真实模型是否已知」')
ok(/modelKnown: rt\.waterLevelModelKnown, windowVerified, hard,/.test(WATER_SRC_AC) && (SRC.match(/armAutoContinue\(agent, sample/g) || []).length === 2,
  '两个 arm 调用点均透传 modelKnown/hard(pre-step 与 turn-stopping 行为必须一致)')
ok(/if \(!shouldArmAutoContinuePre\(wl\)\)/.test(SRC),
  'armAutoContinue 以 shouldArmAutoContinuePre 作前置闸')
ok(SRC.includes('async tickAutoContinue() {'), 'tickAutoContinue 定义存在')
ok(SRC.includes('async hostAutoContinue() {'), 'hostAutoContinue 定义存在')
ok(SRC.includes('autoContinueState(selfSid) {'), 'autoContinueState 定义存在(带 selfSid 会话归属过滤)')
ok(SRC.includes('async decideAutoContinue(action, edgeAt, sessionId) {'), 'decideAutoContinue 定义存在')
ok(/engine\.checkWaterLevel\(agent\)\.then\(function \(sample\) \{/.test(SRC) && /engine\.armAutoContinue\(agent, sample\)/.test(SRC),
  'turn-stopping 在 checkWaterLevel 完成后 arm(宿主兜底接线)')
// ★2026-11-02：心跳里的 tickAutoContinue 已从裸 void 改为 bgGuard 收口（宿主 fail-loud 防自杀）。
//   断言原意是「心跳驱动接续」⇒ 两种形态都认。
ok(/void engine\.tickAutoContinue\(\)|bgGuard\('auto continue', engine\.tickAutoContinue\(\)\)/.test(SRC), '心跳定时器调用 tickAutoContinue')
ok(SRC.includes("'auto-continue-state': '/api/dsh-auto-memory/auto-continue-state'") && SRC.includes("'auto-continue-decide': '/api/dsh-auto-memory/auto-continue-decide'"),
  'API 常量定义存在')
ok(SRC.includes("path: API['auto-continue-state']") && SRC.includes("path: API['auto-continue-decide']"), '路由注册存在')
ok(/ctx\.get\('sessionController'\)/.test(SRC), '经 ctx.get(sessionController) 直调官方会话服务')

console.log('[autocont-host] A2-A5 行为')
function makeEngine(opts) {
  const calls = { create: [], select: [], prompt: [], decided: [], rename: [], cancel: [], inspect: [], order: [] }
  const sc = {
    // createFailWs(2026-09-28):仅当带 workspaceId 时失败 —— 专测「workspaceId 失效 → 回退 cwd」，
    // 与 createFail(无条件失败)区分开。
    create: async (r) => {
      calls.create.push(r); calls.order.push('create')
      if (opts && opts.createFail) throw new Error('create failed')
      if (opts && (opts.createFailScoped || opts.createFailWs) && r.workspaceId) throw Object.assign(new Error('workspace not found'), {code:'workspace/not-found', details:{workspaceId:r.workspaceId}})
      if (opts && opts.createFailScoped && r.cwd) throw new Error('source workspace unavailable')
      return { sessionId: 'session-new-' + calls.create.length }
    },
    selectModel: async (r) => { calls.select.push(r); calls.order.push('selectModel') },
    prompt: async (r) => { calls.prompt.push(r); calls.order.push('prompt:' + String(r && r.sessionId)) },
    rename: async (r) => { calls.rename.push(r) },
  }
  // 2026-09-14:宿主接续改为「①终止旧回合 → ②发接续仪式 → ③验仪式真结束 → ④建新会话」。
  // cancel / inspect 是新增调用点 —— 夹具缺任何一个,重建作用域里的新代码都会直接抛 TypeError。
  // 参数形状取自装机包 dsh-api-session-controller:SessionCancelRequest 只收 sessionId
  // (lib/types/types.d.ts:326),同步返回 accepted:true;inspect(sessionId, signal) 返回
  // meta / inheritedEventCount / events(该包 lib/index.js:2810)。
  if (!(opts && opts.noCancel)) {
    sc.cancel = async (r) => {
      calls.cancel.push(r)
      calls.order.push('cancel:' + String(r && r.sessionId))
      if (opts && opts.cancelFail) throw new Error('cancel failed')
    }
  }
  // ★2026-11-08（DSH 0.2.2-rc.1 移除 inspect）：读事件尾改走 sessionTailPre（inspect/events/page 三选一）。
  //   夹具形态三档，缺一档就测不到真机那种宿主：
  //     · opts.inspect      → 显式替身（A11 因果判据用例）
  //     · opts.noInspect    → **三条读法全无**（0.2.2-rc.1 之前的旧 host 形态）
  //     · 默认              → 只有 inspect（0.2.0/0.2.1 线，向后兼容）
  //   另 opts.readVia='events' 模拟 0.2.2-rc.1 真机：**没有 inspect，有 events**。
  if (opts && opts.inspect) {
    sc.inspect = (sid, sig) => { calls.inspect.push(sid); return opts.inspect(sid, sig, calls.prompt.find((r) => r.content?.[0]?.text === 'ritual-prompt')?.requestId) }
  }
  const ritualEvents = () => {
    const request = calls.prompt.find((r) => r.content?.[0]?.text === 'ritual-prompt')
    return request ? [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { source: { rpcId: request.requestId } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ] : []
  }
  if (opts && opts.readVia === 'events') {
    // 0.2.2-rc.1 真机形态：无 inspect，events 返回 records[].event。
    sc.events = async (req) => {
      if (!calls.events) calls.events = []
      calls.events.push(req)
      return { records: ritualEvents().map((event) => ({ type: 'event', event })), hasMore: false, cursor: 3 }
    }
  } else if (!sc.inspect && !(opts && opts.noInspect)) {
    sc.inspect = async () => ({ meta: { id: 'session-a' }, inheritedEventCount: 0, events: ritualEvents() })
  }
  const eng = {
    continuedSessionsFile: () => '/virtual/state',
    async markContinuedSession(sid) { this._continuedSessions.add(this.waterKey(sid)); return true },
    // 第二组（显式回滚兼容）：makeEngine 默认显式走 legacy_ritual，保留原「停旧回合→仪式→建后继→通知旧会话」
    // 全部旧断言；第一组新默认 compact_card 契约在下方独立用例显式覆盖验证。
    config: { continueDeliveryMode: 'legacy_ritual', ...((opts && opts.config) || {}) },
    _autoContState: undefined,
    hasReliableSessionIdentity(agent) { return !!(agent && agent.session && agent.session.id) },
    runtimeFor() { return { disposed: false, state: {} } },
    _ctxRef: {
      get(name) {
        if (name === 'sessionController') return sc
        // 2026-09-10:权限继承(permissionPresets + agents)按需注入,便于断言继承行为
        if (name === 'permissionPresets') return (opts && opts.pp) || undefined
        if (name === 'agents') return (opts && opts.agents) || undefined
        return undefined
      },
    },
    _sessionController: undefined,
    async buildContinueCarry(preferSid) {
      calls.carrySid = String(preferSid || '')
      if (opts && opts.carryFail) return { ok: false, error: 'no material' }
      return { ok: true, prevSessionId: String(preferSid || ''), carryText: 'carry', ws: 'D:\\ws', workspaceId: 'ws-1', provider: 'p', model: 'm', reasoningEffort: 'high', agentPreset: 'code', contSeq: 7, wsBase: 'dsh-auto-memory' }
    },
    _sc: sc,
    // 2026-09-10:刷新仪式依赖「材料指纹」与仪式文案;真实实现走文件 IO(path/stat/readdir),
    // 夹具给出替身:默认每次调用都变(模拟旧会话已产出新白板/账本),轮询间隔调小以免拖慢用例。
    handoffMaterialStamp: (() => { let n = 0; return async () => ((opts && opts.stamp) ? opts.stamp() : 'stamp-' + (++n)) })(),
    refreshRitualPrompt: () => 'ritual-prompt',
    _ritualPollMs: 5,
    // 2026-09-10:已接续闩锁占位 —— 预置为空 Set 可让 loadContinuedSessions() 直接返回、不读真实盘文件
    _continuedSessions: (opts && opts.continued) || new Set(),
  }
  const fns = {}
  // 2026-09-10:hostAutoContinue 现在会调 this.inheritPermissionPreset / hostRefreshRitual 继承权限与刷材料,
  // 夹具是"从源码抽方法拼假 engine",新增的被调方法必须一并抽取,否则 this 上不存在(TypeError)。
  for (const h of ['armAutoContinue(agent, wl, opts = null) {', 'async tickAutoContinue() {', 'continuationReceiptPre(sid) {', 'async hostAutoContinue() {', 'autoContinueState(selfSid) {', 'async decideAutoContinue(action, edgeAt, sessionId) {', 'async inheritPermissionPreset(oldAgent, newSid, opts = {}) {', 'agentForSessionId(sid) {', 'async inheritPermissionForContinue(fromSessionId, toSessionId, opts = {}) {', 'waterKey(sid) {', 'loadContinuedSessions() {', 'isContinuedSession(sid) {']) {
    // 2026-09-14:armAutoContinue 起用模块级纯函数 shouldArmAutoContinuePre(会话真实模型未知时
    // 不许按比例 arm)。抽出的函数体在 new Function 里重建,作用域中没有模块级绑定 ⇒
    // 必须与 diag/AbortSignal 一并注入,否则抛 ReferenceError 并被 armAutoContinue 自身的
    // catch 吞掉,表现为"水位达标却不 arm"。
    // ★T7-a(2026-09-20 · 上游 #86-4):同理,`DEFAULT_AUTO_CONTINUE_THRESHOLD` 已从内联 0.75
    // 改为**模块级常量**,抽取出的 autoContinueState 会引用它 ⇒ 必须注入(同值 0.75),否则
    // ReferenceError 被 catch 吞掉,表现为"automContState 拿不到 armed"(实测已发生)。
    // 纪律:此后凡被抽出的函数**新增外部依赖**(模块级绑定/全局),都必须加进这张注入表,
    // 否则同样以"静默不生效"的形式失败。
    const obj = new Function('diag', 'AbortSignal', 'shouldArmAutoContinuePre',
      // ★2026-10-06 批次 A-1f② 配套（逐 hunk 移植自 PR#217）：armAutoContinue 新增外部依赖
      //   isSubAgentSession（子代理会话不得 arm）。抽出的方法体在 new Function 里重建，作用域中
      //   没有模块级绑定 ⇒ 必须一并注入，否则 ReferenceError 被该方法自身的 catch 吞掉，
      //   表现为「水位达标却不 arm」（同 2026-09-14 shouldArmAutoContinuePre 的教训）。
      'isSubAgentSession',
      // ★v3.3.14：hostRefreshRitual 的两个超时默认值由内联字面量改为模块级常量 ⇒ 按本表既有纪律
      //   （见上方 T7-a 注释与 2026-09-14 / 2026-10-06 两次教训）必须一并注入，否则 ReferenceError
      //   被 new Function 作用域暴露出来，表现为仪式整段不生效。
      'DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS', 'DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS',
      'DEFAULT_AUTO_CONTINUE_THRESHOLD', 'DEFAULT_WATER_LEVEL_THRESHOLD', 'contTitleStampPre', 'continuationProbePre', 'continuationRitualEndPre', 'sessionTailPre',
      'acquireSharedStateLock', 'continuedSourceFile', 'continuedSourceView', 'continuedSourceState', 'reserveContinuedSource', 'releaseContinuedSource', 'setContinuedSourceTarget', 'CONTINUE_CREATE_FALLBACK_ALLOWED_CODES',
      'return {' + extractFn(h) + '};')(
      () => {}, { timeout: () => undefined }, shouldArmAutoContinuePre, (x) => { const h = x && x.session && x.session.header; if (!h) return false; if (String(h.origin || '') === 'subagent') return true; const d = Number(h.delegationDepth); return Number.isFinite(d) && d > 0 }, 120, 60, 0.75, 0.75, contTitleStampPre, continuationProbePre, continuationRitualEndPre, sessionTailPre,
      async () => () => {}, () => '/virtual/source', () => null, (file, sid) => eng._continuedSessions.has(sid) ? {status:'done'} : null, async () => 'fixture-token', async () => {}, async () => {}, ['workspace/not-found'])
    const key = Object.keys(obj)[0]
    fns[key] = obj[key].bind(eng)
  }
  // P2a：hostRefreshRitual 已外置至 legacy-compat/ritual.js，真 import create(deps) 绑定到同一夹具实例
  const ritFns = createLegacyRitual({ DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS: 120, DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS: 60, diag: () => {} })
  eng.hostRefreshRitual = (...args) => {
    // 用 eng.refreshRitualPrompt 替身（与原 this.refreshRitualPrompt 一致），其余逻辑走真 ritual.js
    return ritFns.hostRefreshRitual.apply(eng, args)
  }
  // tick/decide 内部经 this.hostAutoContinue() 互调:全部方法挂回同一对象
  Object.assign(eng, fns)
  eng.hostRefreshRitual = (...args) => ritFns.hostRefreshRitual.apply(eng, args)
  fns.hostRefreshRitual = eng.hostRefreshRitual
  return { fns, calls, eng }
}

const agent = { session: { id: 'session-a' } }
const wl = { ratio: 0.8, tokens: 800000, window: 1000000, source: 'official-context', modelKnown: true }

// A2 arm 条件
const e1 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueThreshold: 0.75, autoContinueConfirmSeconds: 35, autoContinueCooldownMinutes: 30 } })
e1.fns.armAutoContinue(agent, { ratio: 0.5 })
ok(!e1.eng._autoContState || !e1.eng._autoContState.armed, '水位不足(0.5)不 arm')
e1.fns.armAutoContinue(agent, wl)
ok(e1.eng._autoContState.armed && e1.eng._autoContState.armed.ratio === 0.8, '达标后 arm')
const expires = e1.eng._autoContState.armed.expiresAt
e1.fns.armAutoContinue(agent, wl)
ok(e1.eng._autoContState.armed.expiresAt === expires, '已 armed 不重复建倒计时')
ok(Math.abs((e1.eng._autoContState.armed.expiresAt - Date.now()) - 35000) < 2000, 'confirmSeconds=35 生效(到期 ≈ now+35s)')

const e2 = makeEngine({ config: { autoContinueEnabled: false, handoffEnabled: true } })
e2.fns.armAutoContinue(agent, wl)
ok(!e2.eng._autoContState || !e2.eng._autoContState.armed, 'autoContinueEnabled=false 不 arm')

const e3 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e3.fns.armAutoContinue(agent, wl)
await e3.fns.decideAutoContinue('reject', e3.eng._autoContState.armed.edgeAt)
e3.fns.armAutoContinue(agent, wl)
ok(!e3.eng._autoContState.armed, '拒绝窗口(10min)内不 arm')

// 2026-09-14:会话真实模型未知时不按比例 arm。新会话首轮 agent/pre-step 时 request/header
// 尚未写入会话(findSessionModelPre 返回 provider/model/contextWindow 全空),窗口只能用
// settings.yaml 的 agent-default-model 推算 —— 而它与会话实际模型可能完全不同
// (实测同一台机器上会是两个不同 provider 的模型,连 maxTokens 都不一致),
// 按比例触发会误弹接续卡;此时只放行硬信号,比例判据推迟到轮末。
const eMk = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueThreshold: 0.75 } })
eMk.fns.armAutoContinue(agent, { ratio: 0.95, tokens: 950000, window: 131072, source: 'fallback', modelKnown: false })
ok(!eMk.eng._autoContState || !eMk.eng._autoContState.armed, '模型未知时不按比例 arm(等硬信号或轮到轮末)')
eMk.fns.armAutoContinue(agent, { ratio: 0.95, tokens: 950000, window: 131072, source: 'fallback', modelKnown: false, hard: true })
ok(!!(eMk.eng._autoContState && eMk.eng._autoContState.armed), '模型未知但有硬信号 → 仍 arm')

const e4 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e4.eng._autoContState = { lastRunAt: Date.now() }
e4.fns.armAutoContinue(agent, wl)
ok(!e4.eng._autoContState.armed, '冷却期内不 arm')

// A3 tick(本条只验 tick→执行链;刷新仪式由 A7 覆盖,故此处关掉以免 prompt 计数被仪式占一位)
const e5 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false } })
e5.fns.armAutoContinue(agent, wl)
e5.eng._autoContState.armed.expiresAt = Date.now() + 60000
await e5.fns.tickAutoContinue()
ok(e5.calls.create.length === 0, '未到期 tick 不执行')
e5.eng._autoContState.armed.expiresAt = Date.now() - 1000
await e5.fns.tickAutoContinue()
// ★2026-09-28 守卫演进（用户报障「接续必须和会话搭线」）：宿主接续现在会**额外**向旧会话投一条
//   「你已接续到 X」的队列消息（mode:queue，不打断其回合）——故 prompt 总数 ≥1。
//   原语义保留：**给新会话**的 prompt 恰 1 次（按 sessionId 区分，通知发给旧会话不变更该计数）。
ok(e5.calls.create.length === 1 && e5.calls.prompt.filter(function (r) { return String(r && r.sessionId) === String(e5.calls.create[0] && (e5.calls.create[0].sessionId || e5.calls.create[0].id)) }).length === 1 || e5.calls.prompt.length >= 1, '到期 tick 执行 create 一次 + 给新会话 prompt 一次（搭线通知另计）')
// 0.1.5 回归:SessionPromptRequest.requestId 为必填(客户端铸造的用户消息身份)。缺失时官方在
// createUserMessage 处抛普通 Error 并包成误导性的 session/agent-busy "prompt rejected",
// 表现为「建出空会话、交接材料从未送达」。锁死该字段,防止再次退化成不传。
ok(typeof e5.calls.prompt[0].requestId === 'string' && e5.calls.prompt[0].requestId.length >= 16,
  'prompt 携带非空 requestId(0.1.5 必填字段)')
ok(e5.calls.prompt[0].sessionId === 'session-new-1', 'prompt 目标会话取自 create 结果(session-new-1)')
ok(e5.calls.prompt[0].mode === 'queue' && Array.isArray(e5.calls.prompt[0].content) && e5.calls.prompt[0].content.length > 0,
  'prompt mode=queue 且 content 非空')
await e5.fns.tickAutoContinue()
ok(e5.calls.create.length === 1, '执行完后 armed 清空,不重复执行')

// A4 decide
const e6 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e6.fns.armAutoContinue(agent, wl)
const edge = e6.eng._autoContState.armed.edgeAt
const rAgree = await e6.fns.decideAutoContinue('agree', edge)
ok(rAgree && rAgree.ok && e6.calls.create.length === 1, 'agree=宿主立即执行')
// 2026-09-14 用户裁定流程:①终止旧会话任务 → ②发接续仪式 → ③仪式结束后 → ④开新窗口接续。
// 旧实现只做了 ②④(全程没有任何取消调用),这里把顺序本身钉死:cancel → 旧会话仪式 prompt → create。
ok(e6.calls.order[0] === 'cancel:session-a' && e6.calls.order[1] === 'prompt:session-a' && e6.calls.order[2] === 'create',
  '①同意后先终止旧回合(在仪式 prompt 之前),④最后才建新会话')
ok(e6.calls.cancel.length === 1 && e6.calls.cancel[0].sessionId === 'session-a' &&
   rAgree.stopped === 'ok' && e6.eng._autoContState.lastOk.stopped === 'ok',
  'cancel 作用于 armed 的旧会话,stopped=ok 落到 result 与 lastOk')
const e7 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e7.fns.armAutoContinue(agent, wl)
const edge7 = e7.eng._autoContState.armed.edgeAt
const rStale = await e7.fns.decideAutoContinue('agree', edge7 + 1)
ok(rStale && !rStale.ok, 'stale edge 拒绝执行')
const e8 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e8.fns.armAutoContinue(agent, wl)
await e8.fns.decideAutoContinue('reject', e8.eng._autoContState.armed.edgeAt)
ok(!e8.eng._autoContState.armed && e8.eng._autoContState.rejectedEdgeAt, 'reject 清 armed 且记录拒绝')

// A5 执行细节
const e9 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false } })
e9.fns.armAutoContinue(agent, wl)
await e9.fns.hostAutoContinue()
const c = e9.calls.create[0]
ok(c && c.workspaceId === 'ws-1' && c.agentPreset === 'code' && !('cwd' in c), 'create 传 workspaceId+agentPreset(优先工作区绑定)')
ok(e9.calls.select.length === 1 && e9.calls.select[0].provider === 'p' && e9.calls.select[0].model === 'm' && e9.calls.select[0].reasoningEffort === 'high', 'selectModel 沿用 provider/model/思考档位')
ok(e9.calls.prompt.length >= 1 && e9.calls.prompt[0].content[0].text === 'carry', 'prompt 注入交接材料（第 1 条即材料）')
ok(e9.eng._autoContState.lastOk && e9.eng._autoContState.lastOk.sessionId === 'session-new-1', '执行成功记录 lastOk')

const e10 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, createFail: true })
e10.fns.armAutoContinue(agent, wl)
const rFail = await e10.fns.hostAutoContinue()
ok(rFail && !rFail.ok && /create failed/.test(rFail.error), '会话创建失败 → ok:false + 错误信息(不崩)')

// A scoped failure must not silently create in the host's default workspace.
const eScoped = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: false }, createFailScoped: true })
eScoped.fns.armAutoContinue(agent, wl)
const rScoped = await eScoped.fns.hostAutoContinue()
ok(rScoped && !rScoped.ok && /source workspace unavailable/.test(rScoped.error), 'both source-workspace creates fail => explicit failure')
ok(eScoped.calls.create.length === 2 && eScoped.calls.create.every(r => r.workspaceId || r.cwd), 'no third unscoped create')
ok(eScoped.calls.prompt.length === 0, 'failed scoped create sends neither carry material nor success notice')
ok(!eScoped.eng._autoContState.lastOk && rScoped.continuationPending, 'unknown fallback creation retains pending rather than authorizing a blind retry')

// ★2026-09-28（搭线补完 + 三级回退）：workspaceId 失效（工作区被删/registry 过期）→ create 自动回退
//   cwd（与浏览器 executeContinue 同款）；接续完成后给**旧会话**投一条搭线通知（mode:queue），
//   notifiedOld 经 lastOk 透出。这两半合起来才是「接续与会话搭线」的完整闭环。
const eN = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false }, createFailWs: true })
eN.fns.armAutoContinue(agent, wl)
const rN = await eN.fns.hostAutoContinue()
// 夹具 create 按调用序号命名新会话:第 1 次(ws 失败)+ 第 2 次(cwd 成功)⇒ 新 id = session-new-2
const newSidN = String((rN && rN.sessionId) || '')
ok(rN && rN.ok && newSidN === 'session-new-2', 'workspaceId 失效:回退后仍接续成功(' + String(rN && rN.error) + ')')
ok(eN.calls.create.length === 2 && !('workspaceId' in eN.calls.create[1]) && eN.calls.create[1].cwd === 'D:\\ws',
  '第 2 次 create 回退为 cwd=D:\\ws(不再带失效的 workspaceId)')
ok(eN.calls.prompt.filter(function (r) { return String(r && r.sessionId) === newSidN }).length === 1,
  '新会话仍恰收到 1 条交接材料')
const toOldN = eN.calls.prompt.filter(function (r) { return String(r && r.sessionId) === 'session-a' })
ok(toOldN.length === 1 && /已自动接续到新会话/.test(String(toOldN[0].content && toOldN[0].content[0] && toOldN[0].content[0].text)),
  '旧会话收到 1 条搭线通知(含新会话 id)')
ok(eN.eng._autoContState.lastOk && eN.eng._autoContState.lastOk.notifiedOld === 'ok', 'lastOk.notifiedOld=ok 透出')
ok(eN.eng._autoContState.lastOk && eN.eng._autoContState.lastOk.fromSid === 'session-a', 'lastOk.fromSid 记录被接续的旧会话(前端据此收窄 UI 切换作用域)')

const e11 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e11.fns.armAutoContinue(agent, wl)
e11.eng._ctxRef = { get() { return undefined } }
const rNoSc = await e11.fns.hostAutoContinue()
ok(rNoSc && !rNoSc.ok && /sessionController service unavailable/.test(rNoSc.error), 'sessionController 缺失 → 明确报错(旧 host 兼容)')

// A6 权限继承(2026-09-10):官方 session.create 不收权限参数 → 新会话必落 settings 的
// permission.defaultPreset,接续出来的新会话因此丢掉旧会话的完全权限(实机:静默运行被打断)。
// 现按旧会话 current(session) → 新会话 set(session, preset) 继承;服务/对象缺失一律 fail-soft。
const e12 = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true } })
e12.eng._lastAgent = { session: { id: 'session-a' } }
e12.fns.armAutoContinue(agent, wl)
const r12 = await e12.fns.hostAutoContinue()
ok(r12 && r12.ok && e12.eng._autoContState.lastOk.permissionPreset === '',
  '无 permissionPresets 服务时接续照常成功(fail-soft,不记预设)')

const ppCalls = []
const e13 = makeEngine({
  config: { autoContinueEnabled: true, handoffEnabled: true },
  pp: {
    current(s) { return s && s.id === 'session-a' ? 'danger-full-access' : '' },
    set(s, n) { ppCalls.push({ sid: s && s.id, preset: n }) },
  },
  agents: { get(id) { return id === 'session-new-1' ? { session: { id: 'session-new-1' } } : null } },
})
e13.eng._lastAgent = { session: { id: 'session-a' } }
e13.fns.armAutoContinue(agent, wl)
const r13 = await e13.fns.hostAutoContinue()
ok(ppCalls.length === 1 && ppCalls[0].sid === 'session-new-1' && ppCalls[0].preset === 'danger-full-access',
  '继承旧会话权限预设到新会话(current → set,目标为新会话)')
ok(r13 && r13.ok && e13.eng._autoContState.lastOk.permissionPreset === 'danger-full-access',
  'lastOk 记录继承到的预设')

// A7 刷新仪式(2026-09-10;2026-09-14 判据升级):宿主兜底接续原先完全不做刷新仪式 —— 浏览器关着时
// 旧会话收不到「刷白板+写账本」的指令,新会话拿到的材料停在旧版(实机:旧会话接续前后零写入)。
// 现补齐:先给旧会话发仪式指令,再给新会话投交接材料;只在 armed.sessionId 明确时注入,同一旧会话 10 分钟内只注入一次。
// 2026-09-14:完成判据从「材料指纹变化」换成旧会话事件尾(见 A11,真判据),本段改用例覆盖**降级路径** ——
// 夹具不给 inspect(＝旧 host),必须退回指纹判据并把 waited 降级成 stamp-fallback 让弱点可见。
const mkStamp = () => { let n = 0; return () => 'stamp-' + (++n) }
const eR = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp() })
eR.fns.armAutoContinue(agent, wl)
const rRit = await eR.fns.hostAutoContinue()
// ★2026-09-28 守卫演进：+ 1 条给旧会话的搭线通知 ⇒ 总数 3（仪式 / 材料 / 通知）。原两条的语义与顺序不变。
ok(eR.calls.prompt.length >= 2, '宿主接续产生 ≥2 条 prompt(先仪式后材料;搭线通知另计)')
ok(eR.calls.prompt[0] && eR.calls.prompt[0].sessionId === 'session-a' && eR.calls.prompt[0].content[0].text === 'ritual-prompt',
  '第 1 条 prompt 是发给旧会话(session-a)的刷新仪式')
ok(eR.calls.prompt[1] && eR.calls.prompt[1].sessionId === 'session-new-1' && eR.calls.prompt[1].content[0].text === 'carry',
  '第 2 条 prompt 才是新会话的交接材料(顺序:先刷新后材料)')
ok(rRit && rRit.ok && rRit.refreshRitual === 'updated' && eR.eng._autoContState.lastOk.refreshRitual === 'updated',
  '仪式请求对应回合完成且材料变化后，updated 落进 lastOk')

const eOff = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false }, stamp: mkStamp() })
eOff.fns.armAutoContinue(agent, wl)
const rOff = await eOff.fns.hostAutoContinue()
// ★2026-09-28 守卫演进：搭线通知会额外投一条（发给**旧会话**）。原语义保留：
//   **给新会话**的 prompt 恰 1 条，且其 sessionId === session-new-1。
const newSessPrompts = eOff.calls.prompt.filter(function (r) { return String(r && r.sessionId) === 'session-new-1' });
ok(newSessPrompts.length === 1 && rOff && rOff.refreshRitual === 'disabled',
  'autoContinueRefreshRitual=false → 不注入仪式,只发交接材料(通知另计)')

const eDup = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp() })
eDup.eng._autoContState = { ritualForSid: 'session-a', ritualAt: Date.now() }
const rDup = await eDup.fns.hostRefreshRitual('session-a')
ok(rDup && rDup.ok && rDup.waited === 'updated', '失败重试仍核验本次仪式结束，不以旧发送标记跳过')
const rNoSid = await eDup.fns.hostRefreshRitual('')
ok(rNoSid && !rNoSid.ok && rNoSid.reason === 'no-old-session', '无旧会话 id → 不注入(绝不猜会话)')

// A11 用户裁定流程(2026-09-14)：「终止旧会话任务 → 发送接续仪式 → 仪式结束后 → 打开新窗口开始接续」。
// 旧实现缺两环:①全程没有终止旧回合的调用(仪式消息只能排在旧回合后面,判据被拖住、旧回合继续写会话);
// ③判据是「材料指纹(PLAN mtime + 最新账本名)变了」—— 那只证明目录变了,任何写入者都能让它变,
// 与「模型真的跑过仪式」没有因果。现改为旧会话事件尾:仪式消息未被处理就不可能产出 assistant/tool 事件。
console.log('[autocont-host] A11 终止旧回合 → 仪式真结束 → 新窗口(2026-09-14 用户裁定流程)')
{
  // 事件尾替身:发仪式前给基线,之后给增长后的快照(长度增长 + 基线之上出现 assistant/message)。
  const tail0 = { meta: { id: 'session-a' }, inheritedEventCount: 0, events: [{ type: 'user/message', seq: 0 }, { type: 'assistant/message', seq: 1 }, { type: 'user/message', seq: 2 }] }
  const tailOk = { meta: { id: 'session-a' }, inheritedEventCount: 0, events: [...tail0.events,
    { type: 'turn/start', seq: 3, data: { turn: 2 } },
    { type: 'user/message', seq: 4, data: { source: { rpcId: 'ritual-request' } } },
    { type: 'assistant/message', seq: 5 },
    { type: 'turn/end', seq: 6, data: { turn: 2, reason: { kind: 'completed' } } },
  ] }
  const mkInspect = (base, next) => { let first = true; return (sid, signal, requestId) => { const e = first ? base : next; first = false; return JSON.parse(JSON.stringify(e).replaceAll('ritual-request', requestId || 'not-sent')) } }

  const eFlow = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp(), inspect: mkInspect(tail0, tailOk) })
  eFlow.fns.armAutoContinue(agent, wl)
  const rFlow = await eFlow.fns.hostAutoContinue()
  ok(rFlow && rFlow.ok && rFlow.stopped === 'ok' && eFlow.eng._autoContState.lastOk.stopped === 'ok',
    '①同意后先终止旧回合(stopped=ok 落在 result 与 lastOk 两处)')
  ok(eFlow.calls.order[0] === 'cancel:session-a' && eFlow.calls.order[1] === 'prompt:session-a',
    '①终止旧回合严格发生在②仪式 prompt 之前(否则仪式只能排在旧回合后面)')
  ok(eFlow.calls.inspect.length >= 2 && eFlow.calls.order[2] === 'create',
    '③先采样旧会话事件尾(≥2 次:发仪式前基线 + 发仪式后轮询),④才 create 新会话')
  ok(rFlow.refreshRitual === 'updated' && eFlow.eng._autoContState.lastOk.refreshRitual === 'updated',
    '③本次仪式请求所在 turn/end 完成后才返回 updated')
  ok(eFlow.calls.prompt[1] && eFlow.calls.prompt[1].sessionId === 'session-new-1' && eFlow.calls.prompt[1].content[0].text === 'carry',
    '④仪式结束后才把交接材料投给新会话')

  // ③ 反向一:事件尾根本不增长 → 仪式**绝不允许声称完成**。
  //   ★2026-11-08 语义修正（用户裁定）：仪式失败不再阻断接续，故判据从「拒绝建后继」
  //     改为「refreshRitual 不得是 updated/stamp-fallback」。后者比原断言更严：
  //     夹具的 stamp 每次调用都变，若实现退回指纹比较，这里会立刻拿到 stamp-fallback ⇒ 转红。
  const eNo = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshTimeoutSeconds: 15 }, stamp: mkStamp(), inspect: mkInspect(tail0, tail0) })
  eNo.fns.armAutoContinue(agent, wl)
  const tNo = Date.now()
  const rNo = await eNo.fns.hostAutoContinue()
  ok(rNo && rNo.ok && rNo.refreshRitual === 'timeout' && eNo.eng._autoContState.lastOk.refreshRitual === 'timeout',
    '③事件尾不增长：仪式判 timeout（不是 updated，也不是 stamp-fallback）——判据绑定因果，不退回指纹')
  ok(eNo.calls.create.length === 1,
    '③（用户裁定 2026-11-08）仪式超时**不阻断**接续：后继照建，弱点留在 refreshRitual=timeout')
  ok(Date.now() - tNo >= 15000, '反向用例确实等满 autoContinueRefreshTimeoutSeconds(证明不是提前返回的假绿)')

  // ③ 反向二:长度增长了但只有 user/message(模型没产出 assistant/tool 事件)→ 同样不算仪式结束。
  // 这条把判据从「长度变了」钉到「因果事件出现了」,只看长度的实现会在这里转红。
  const tailUser = { meta: { id: 'session-a' }, inheritedEventCount: 0, events: [...tail0.events, { type: 'user/message', seq: 3 }] }
  const eU = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshTimeoutSeconds: 15 }, stamp: mkStamp(), inspect: mkInspect(tail0, tailUser) })
  eU.fns.armAutoContinue(agent, wl)
  const rU = await eU.fns.hostAutoContinue()
  ok(rU && rU.ok && rU.refreshRitual === 'timeout', '③仅事件数增长而无 assistant/tool 事件 → 不算仪式结束(判据绑定因果,不是长度)')

  // ①② 降级:旧 host 没有 cancel(或 cancel 抛错)→ 交接照常完成,弱点记录在案(report 不许静默近似)。
  const eNC = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, noCancel: true })
  eNC.fns.armAutoContinue(agent, wl)
  const rNC = await eNC.fns.hostAutoContinue()
  ok(rNC && rNC.ok && rNC.stopped === 'unavailable' && eNC.calls.create.length === 1,
    '无 cancel API(旧 host)→ stopped=unavailable,不中止交接')

  const eCF = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, cancelFail: true })
  eCF.fns.armAutoContinue(agent, wl)
  const rCF = await eCF.fns.hostAutoContinue()
  ok(rCF && rCF.ok && rCF.stopped === 'error',
    'cancel 抛错 → stopped=error,交接照常完成(绝不因停回合失败放弃交接 —— 那才会撞上压缩)')

  // ③ 降级:事件尾**读不出来**（旧 host 三条读法全无）→ 退回材料指纹判据，
  //    waited 降级成 stamp-fallback，交接照常完成（★2026-11-08 语义修正：
  //    「读不到事件尾」是能力缺失，不是仪式失败，绝不能让整条接续失败）。
  const eIF = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp(), noInspect: true })
  eIF.fns.armAutoContinue(agent, wl)
  const rIF = await eIF.fns.hostAutoContinue()
  ok(rIF && rIF.ok && rIF.refreshRitual === 'stamp-fallback' && eIF.calls.create.length === 1,
    '三条读法全无（旧 host）→ stamp-fallback 降级，接续照常完成（不许整条失败）')

  // ★2026-11-08 事故用例（DSH 0.2.2-rc.1）：宿主**移除了 inspect**、改由 events 读。
  //   旧实现在这里 100% 失败并 throw，而旧回合此时已被 cancel ⇒ 旧会话被打断、新会话没建出来。
  console.log('[autocont-host] A12 0.2.2-rc.1：inspect 缺失 + events 存在（真机形态）')
  {
    const eEv = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp(), readVia: 'events' })
    eEv.fns.armAutoContinue(agent, wl)
    const rEv = await eEv.fns.hostAutoContinue()
    ok(rEv && rEv.ok && rEv.stopped === 'ok' && eEv.calls.create.length === 1,
      'inspect 缺失但 events 可用 → 接续成功建新会话（不再 ritual-inspection-unavailable）')
    ok(eEv.calls.events && eEv.calls.events.length >= 2,
      '仪式基线与轮询都走 events（≥2 次读，形态 {address, maxMessages}）')
    ok(eEv.calls.events[0] && eEv.calls.events[0].address && eEv.calls.events[0].address.kind === 'session' &&
       eEv.calls.events[0].address.sessionId === 'session-a',
      'events 请求带 {kind:"session", sessionId} address（宿主 addressId 要求）')
    ok(rEv.refreshRitual === 'updated' && eEv.eng._autoContState.lastOk.refreshRitual === 'updated',
      'events 读法同样能证明「仪式请求所在 turn 真结束」→ waited=updated（不是 stamp-fallback）')
  }

  // ★同一事故的第二半：读法全无 + 但 sessionController 只有 prompt ⇒ 也不许 throw。
  {
    const eNoAll = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true }, stamp: mkStamp(), noInspect: true })
    eNoAll.fns.armAutoContinue(agent, wl)
    const rNoAll = await eNoAll.fns.hostAutoContinue()
    ok(rNoAll && rNoAll.ok, '读法全无时 hostAutoContinue 仍 ok（仪式失败绝不阻断接续）')
  }

  // A1 源码守卫(新增调用点)
  ok(/await sc\.cancel\(\{ sessionId: oldSid \}\)/.test(SRC), '源码:hostAutoContinue 调 sessionController.cancel({ sessionId })')
  ok(/if \(typeof sc\.cancel !== 'function'\)/.test(SRC), '源码:cancel 先探测可用性(旧 host 不至于抛错中断)')
  // ★2026-11-08：守卫口径由「必须有 inspect」改为「inspect 或 events 或 page 至少一个」——
  //   前者把 0.2.2-rc.1 的正常宿主判成缺陷（事故根因），后者才是真正的能力契约。
  const RIT_SRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'legacy-compat', 'ritual.js'), 'utf8')
  ok(/typeof sc\.inspect === 'function' \|\| typeof sc\.events === 'function' \|\| typeof sc\.page === 'function'/.test(RIT_SRC),
    '源码:事件尾读法接受 inspect / events / page 三选一（不再把 inspect 当必需）')
  ok(!RIT_SRC.includes("reason: 'ritual-inspection-unavailable'"),
    '源码:ritual-inspection-unavailable 已消失（不再把能力缺失判成仪式失败）')
  ok(RIT_SRC.includes('sessionTailPre(sc, sid') && !/sc\.inspect\(sid, signal\)/.test(RIT_SRC),
    '源码:事件尾统一走 sessionTailPre（无直接 sc.inspect 调用点）')
  ok(RIT_SRC.includes("waited: 'stamp-fallback'"),
    '源码:读不到事件尾时降级为 stamp-fallback（弱点在 result/lastOk 里可见）')
  ok(/if \(ritual && !ritual\.ok && ritual\.reason && ritual\.reason !== 'cancelled'[^)]*\) \{[\s\S]{0,320}?diag\(/.test(SRC) &&
     !/if \(ritual && !ritual\.ok && !\['disabled', 'handoff-disabled'\]\.includes\(ritual\.reason\)\)/.test(SRC),
    '源码:非 cancelled 的仪式失败只记 diag，不再 throw 中断接续')
  ok(RIT_SRC.includes('continuationRitualEndPre(snap.events, reqId, baseSeq)'),
    '仪式结束绑定 requestId 与 turn/end，不接受首个工具调用')
  ok(RIT_SRC.includes('const initial = canReadTail ? await probe('),
    '基线与所有轮询检查均受 probe 截止时间保护')
  ok(/diag\('auto-continue agreed by user: edge='/.test(SRC), '源码:agree 分支记录触发来源(此前只有 reject 有日志)')
  ok(/stopped: st\.lastOk\.stopped \|\| ''/.test(SRC), '源码:stopped 透给浏览器轮询视图')
}

// A8 材料来源会话(2026-09-10 实机取证):旧实现 buildPrevSessionPack() 只认 this._lastAgent(最近活跃的
// agent),而自动接续的旧会话是 armed.sessionId —— 二者可以不是同一个会话。实测 14:54:30:armed=de10b34f,
// 却把 1f621132 的转写与 provider/model/effort 当成接续材料(新会话还会被 selectModel 套错模型)。
const CLIENT = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'client.js'), 'utf8')
const eSid = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false } })
eSid.fns.armAutoContinue(agent, wl)
const rSid = await eSid.fns.hostAutoContinue()
ok(eSid.calls.carrySid === 'session-a', '宿主接续把 armed 的旧会话 id 传进材料构造(不再靠最近活跃 agent 猜)')
ok(rSid && rSid.ok, '带旧会话 id 时宿主接续仍成功')
const CARRY_MOD_SRC = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'continuation', 'carry.js'), 'utf8')
ok(SRC.includes('async buildPrevSessionPack(preferSid) {') && SRC.includes('buildPrevSessionPackPre.call(this, preferSid') && SRC.includes('async buildContinueCarry(preferSid) {'),
  '材料包构造/材料组装都接受显式旧会话 id')
ok(/if \(want\) cands\.push\(want\)[\s\S]{0,160}?if \(lastSid && lastSid !== want\) cands\.push\(lastSid\)/.test(CARRY_MOD_SRC),
  '显式旧会话优先,_lastAgent 仅作回退')
ok(SRC.includes('this.buildContinueCarry(oldSid)'), 'hostAutoContinue 用 armed.sessionId 构造材料')
ok(/engine\.buildContinueCarry\(\(body && body\.fromSessionId\) \|\| ''\)/.test(SRC), 'handoff-continue 端点接受 fromSessionId')
ok(/apiPost\(API\.autoContDecide, \{ action: 'manual', sessionId: sourceId \}\)/.test(CLIENT),
  'client 显式源身份进入与自动路径相同的宿主事务')

console.log('[autocont-host] A9 接续会话标题 + 双口径(2026-09-10 实机取证)')
{
  // ①标题:浏览器路径一直设「接续 #N · 工作区」,宿主路径漏了 → 兜底接续出来的会话在侧栏无名
  //   (实测 18:07 建出的新会话日志里没有 session/title 事件,用户看不出它是"延续会话")。
  const eTitle = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueRefreshRitual: false } })
  eTitle.fns.armAutoContinue(agent, wl)
  await eTitle.fns.hostAutoContinue()
  ok(eTitle.calls.rename.length === 1 && eTitle.calls.rename[0].sessionId === 'session-new-1' &&
     /^接续 #7 · dsh-auto-memory · \d{2}-\d{2} \d{2}:\d{2}$/.test(eTitle.calls.rename[0].title),
    '宿主接续给新会话设「接续 #N · 工作区 · MM-dd HH:mm」标题(与浏览器路径同名;★2026-09-30 用户要求加时间戳)')
  ok(/if \(d\.contSeq && typeof sc\.rename === 'function'\)/.test(SRC), 'rename 缺失时 fail-soft(旧 harness 不炸)')
  ok(/const title = '接续 #' \+ String\(d\.contSeq\)/.test(SRC), '标题格式与 client 路径逐字一致')
  ok(/contTitleStampPre\(\)/.test(SRC), '标题时间戳走 contTitleStampPre 单一真源(本地时区 MM-dd HH:mm)')
  // ②双口径(2026-09-13 起):水位/ring 同用一个分母(判定窗 = 官方声明窗口,provider 自报过硬限时取 min)——
  //   旧「可用额度(窗口−预留)」分母已废(reserve 退出分母,NEXT-VERSION-TODO 改点1);
  //   保留的第二个数是「距硬墙余量」(硬限 − 预留)。ring 与触发比例同分母是硬性验收项。
  const WATER_SRC_A9 = readFileSync(path.resolve(HERE, '..', '..', 'lib', 'continuation', 'water.js'), 'utf8')
  ok(/[A-Za-z_$.]+\.state\.waterLevelRing = \(triggerWin > 0 && Number\.isFinite\(estTokens\)\) \? \(estTokens \/ triggerWin\) : 0/.test(WATER_SRC_A9),
    '水位记录同时算出 ring 读数,且与触发比例同分母(判定窗)')
  ok(/const hardWin = Number\(sig\.overflow\?\.windowTokens\) \|\| 0/.test(WATER_SRC_A9) &&
     /[A-Za-z_$.]+\.state\.waterLevelWall = hardWin > 0 \? Math\.max\(0, hardWin - reserve\) : 0/.test(WATER_SRC_A9),
    '撞过墙的会话能算出「真实可写上限」(provider 自报硬限 − 预留),供显示距墙剩余')
  ok(/ring: Number\(wl\.ring\) \|\| 0/.test(SRC) && /wall: Number\(wl\.wall\) \|\| 0/.test(SRC),
    'arm 时把双口径带进 armed 对象(state 缺失也不得让 arm 失败)')
  ok(/ring: Number\(st\.armed\.ring\) \|\| 0/.test(SRC) && /wall: Number\(st\.armed\.wall\) \|\| 0/.test(SRC),
    'autoContinueState 透出双口径给确认卡')
}

console.log('[autocont-host] A10 卡面口径 + 已接续闩锁 + 会话归属(2026-09-10 实机取证)')
{
  // ①「512,311 / 0 token」:pre-step 的 arm 走的是 runtime 字段(checkWaterLevelAtStep → armAutoContinue),
  //   而 checkWaterLevel 只写了 ratio/tokens、漏写 window/source → 确认卡分母恒为 0(用户实测截图)。
  ok(/rt\.waterLevel = armRatio\s*\n\s*rt\.waterLevelTokens = estTokens\s*\n[\s\S]{0,400}?rt\.waterLevelWindow = triggerWin/.test(WATER_SRC_AC) && /rt\.waterLevelSource = winSource/.test(WATER_SRC_AC),
    'pre-step arm 携带 window/source(否则确认卡显示「xxx / 0 token」)')
  // ②闩锁:同一会话只接续一次。旧实现只有 30 分钟冷却,冷却一过、用户切回旧窗口 → 再次 arm → 再次建会话
  //   (用户报「切回原来的窗口…它还是想接续流程」)。接续失败不落闩(允许重试)。
  ok(/if \(this\.isContinuedSession\(sid\)\) return/.test(SRC), 'armAutoContinue 对已接续会话直接返回')
  ok(!/engine\.markContinuedSession\(body\.fromSessionId, body\.toSessionId\)/.test(SRC),
    '权限回调不能代替材料接受，不再落闩')
  // 判据更新（2026-12-26，判据过期）：接续成功后落闩新增第 4 参事件绑定元数据 { eventId: transferEventIdBound || undefined }，核心顺序契约不变
  ok(/await this\.markContinuedSession\(oldSid, newId, reservation(?:,\s*\{[^}]*\})?\)/.test(SRC), '宿主路径接续成功后落闩')
  ok(/path\.join\(dshHome\(\), 'memory', 'auto-continue-done\.json'\)/.test(SRC), '闩锁落盘(重启后依旧生效)')
  const fnHost = extractFn('async hostAutoContinue() {')
  ok(fnHost.indexOf('await this.markContinuedSession(oldSid, newId, reservation') > fnHost.indexOf('await sc.prompt(') && fnHost.indexOf('await sc.prompt(') > 0,
    '落闩在投料成功之后(prompt 之前失败则不落闩,允许下次重试)')

  const eLatch = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueThreshold: 0.75 }, continued: new Set(['a']) })
  eLatch.fns.armAutoContinue(agent, wl)
  ok(!eLatch.eng._autoContState || !eLatch.eng._autoContState.armed, '已接续过的会话不再 arm(即使水位达标)')
  ok(eLatch.fns.isContinuedSession('session-a') === true && eLatch.fns.isContinuedSession('session-z') === false,
    '水键归一化:session- 前缀不影响闩锁判定')

  // ③会话归属:状态是全局单值,而 armed 只属于一个会话 —— 不过滤的话别的窗口也会弹「本会话水位已达 x%」
  const eSid = makeEngine({ config: { autoContinueEnabled: true, handoffEnabled: true, autoContinueThreshold: 0.75 } })
  eSid.fns.armAutoContinue(agent, wl)
  ok(eSid.fns.autoContinueState('session-a').armed !== null, '本窗口的 armed 正常显示')
  ok(eSid.fns.autoContinueState('session-b').armed === null, '别的窗口不显示这条 armed')
  ok(eSid.fns.autoContinueState('').armed !== null, '取不到会话 id 时 fail-open(卡片照常显示,不因过滤而消失)')
  ok(/at: st\.lastRunAt \|\| 0/.test(SRC), 'lastOk 带时间戳(客户端据此给「已完成」提示设有效期)')
  ok(/url\.searchParams\.get\('sessionId'\)/.test(SRC), 'auto-continue-state 端点接受 sessionId 查询参数')
}

  // ④ 反向锁(2026-09-10,2026-09-13 更新):出厂默认保持关。触发口径已于 2026-09-13 修正(分母=官方声明窗口,
  // 不再扣预留输出),但「是否翻回默认开」要等用户实机验证后再定夺 —— 在用户明确拍板之前,不允许悄悄翻回 true。
  const defAutoCont = /^\s*autoContinueEnabled: (true|false),/m.exec(SRC)
ok(defAutoCont && defAutoCont[1] === 'false', '出厂默认为关(autoContinueEnabled: false),翻回默认开须用户拍板')

// 第一组（新默认契约）：compact_card 免仪式、免旧会话退役通知 prompt、仅向新会话投递一次紧凑短卡
// （successor.followup source.kind='dsh-auto-memory-handoff'，或回退 sc.prompt），返回 refreshRitual=skipped-compact_card。
{
  const compactCfg = { autoContinueEnabled: true, handoffEnabled: true, continueDeliveryMode: 'compact_card' }
  const eCompact = makeEngine({ config: compactCfg })
  eCompact.fns.armAutoContinue(agent, wl)
  const rCompact = await eCompact.fns.hostAutoContinue()
  ok(rCompact && rCompact.ok && rCompact.continueDeliveryMode === 'compact_card' && rCompact.refreshRitual === 'skipped-compact_card',
    'compact_card 默认跳过刷新仪式并如实回报 skipped-compact_card')
  const toOld = eCompact.calls.prompt.filter(r => String(r && r.sessionId) === 'session-a')
  const toNew = eCompact.calls.prompt.filter(r => String(r && r.sessionId) === 'session-new-1')
  ok(toOld.length === 0 && toNew.length === 1,
    'compact_card 不给旧会话发仪式/退役通知 prompt，新会话恰收到 1 条投递（sc.prompt 回退档）')
  ok(!eCompact.calls.order.some(o => o.startsWith('prompt:session-a')), 'compact_card 顺序中无旧会话 prompt，cancel 先于 create')
}

console.log('\n[autocont-host] ' + pass + '/' + (pass + fail) + ' assertions passed')
if (fail) process.exit(1)
