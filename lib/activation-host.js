import { memoryDir } from './datadir.js'
/**
 * M6-3 Surface Adapter(docs/M6-CONTRACT.md §7-§11,§13 M6-3)。
 * 桥接 lib/index.js(pre-step 生命周期/systemPrompt surface/调试路由)与 M6-1/2 纯核心:
 *   - capability 快照(不按模型名硬编码):本 DSH 构建可证明进入下一请求 messages 的
 *     surface=systemPrompt.context(user-role 快照追加历史尾部);pre-step/user-message patch
 *     不存在 → capability='dynamic-context';连 context 都没有 → 'none'(降级 Shadow,不标 delivered)。
 *   - pre-step 时序(§8):bumpStep→setCursor→claim(四重门);claimed packet 缓存于 runtime 态。
 *   - 渲染即投递:专用 context 组件 'dsh:m6-reference-tail-pre' 的 text() 重渲染并校验 exactDigest,
 *     一致则返回尾注文本(=已实际进入 messages)并 markDelivered + 异步创建 seen evidence;
 *     systemPrompt.section 永不承载动态 tail。
 * 默认关闭(associativeMemoryEnabled ∧ activationInboxEnabled 双门);activationSource='fake' 为
 * 路由注入唯一入口;'python' 仅在 assoc∧inbox∧pythonBackend 三重门下经 offerExternalActivation
 * 接收 worker 帧并走现有 validator/inbox/pre-step claim(M7-1)。无 spawn/net/http;UTF-8 无 BOM。
 */
import {
  buildReferenceTailPacketPre, renderReferenceTail, computeExactDigest, TAIL_MARKER_LINE_PRE_V1,
  REFERENCE_TAIL_BUDGET_PRE_V1, ACTIVATION_POLICY_VERSION, deliveredRefsOfPre,
} from './activation-inbox.js'
import {
  createActivationInboxPre,
  ActivationInboxRegistry,
  normalizeActivationDeliveryCooldownMinutesPre,
} from './activation-inbox-state.js'
import { createAccessEvidencePre } from './context-bridge.js'
import path from 'node:path'
import { resolveDshHomeForEnginePre } from './dsh-home.js'
import { buildSourceCatalog, loadCorpusSnapshot, CorpusRegistry, canonicalize } from './m4-corpus.js'
import { resolveProcedureInjectEnabledPre } from './procedure-switch.js'

/** §11 capability 快照版本。 */
export const CAPABILITY_SNAPSHOT_PRE_V1 = 'capability_pre_v1'

/** §11 capability 检测:按宿主提供的 surface 形状决定 packetPatch,禁止按模型名硬编码。 */
export function detectPacketCapabilityPre(ctxLike) {
  // 2026-12-26：M6 尾注改走官方原生 agent/pre-step 独立消息（不再走 systemPrompt.context）。
  const hasPreStep = !!(ctxLike && typeof ctxLike.on === 'function')
  return {
    capabilityVersion: CAPABILITY_SNAPSHOT_PRE_V1,
    packetPatch: hasPreStep ? 'pre-step' : 'none',
    includeRuntimeContext: false,
    maxPacketBytes: REFERENCE_TAIL_BUDGET_PRE_V1.maxPacketBytes,
    supportsDeliveryAck: true, // pre-step 准入守卫通过后 push 进非空 decision.messages 并同步 markDelivered
  }
}
export function createActivationHost(opts = {}) {
  const engine = opts.engine
  if (!engine) throw new Error('activation-host: engine required')
  const registry = new ActivationInboxRegistry()
  const corpusRegistry = new CorpusRegistry({ sidecarDir: path.join(memoryDir('index', dshHome), 'files') })
  const runtimeState = new Map() // runtime.key → {step, claimed:{packet, inbox}|null, identity:{sessionId,workspaceKey}|null}
  // ★多工作区适配(2026-09-17):以下两处此前是**单槽**(一个变量只装"最后写入者")。
  // 症状:会话 A 投递 → 槽里是 A;会话 B(或用户点开另一个工作区触发 B)投递 → 槽里变 B;
  // A 下一轮来取 ⇒ 身份不匹配 ⇒ 降级"投影来自其它会话/工作区" ⇒ A **永远不下探 Tier-1**。
  // 现改为按身份分片:投影按 sessionId、miv 按 wsRef。**只增 key 维度,不改任何判定口径**。
  const mivCacheByWs = new Map()   // wsRef -> miv(每个工作区各记一份,不再互相踢)
  const pathsByKey = new Map()
  const recentDeliveries = []
  const RECENT_DELIVERIES_MAX_PRE_V2 = 24
  // ★#84（2026-09-20）：`≤16 最小投影` —— 原实现在超出上限时**静默 shift**，
  //   于是「诊断面看不到最近事件」没有任何痕迹；排查时会误判成「压根没产生事件」。
  //   现补 `volatileDropped` 计数并具名化上限。
  const volatileEvents = [] // ≤16 最小投影
  let volatileDropped = 0
  const VOLATILE_MAX_PRE_V1 = 16
  const stats = { injected: 0, injectedAccepted: 0, injectedRejected: 0, claims: 0, claimFails: 0, rendered: 0, delivered: 0, seenCreated: 0, seenSkippedNoProv: 0, errors: 0 }

  function effectiveEnabled() {
    return engine.config.associativeMemoryEnabled === true && engine.config.activationInboxEnabled === true
  }
  function deliveryCooldownMinutes() {
    return normalizeActivationDeliveryCooldownMinutesPre(engine.config && engine.config.activationDeliveryCooldownMinutes)
  }
  /** M7-1 三重门(PYTHON-SIDECAR-CONTRACT §13.1):默认 fake 时恒不走 python 分支。 */
  function pythonGate() {
    return engine.config.associativeMemoryEnabled === true &&
      engine.config.activationInboxEnabled === true &&
      engine.config.pythonBackendEnabled === true
  }
  function sourceMode() {
    const s = String(engine.config.activationSource || 'fake')
    if (s === 'fake') return 'fake'
    if (s === 'js') return 'js' // 2026-08-27 JS 判定来源(C2 检索 + JS 判定核,独立于 Python)
    if (s === 'python' && pythonGate()) return 'python'
    return 'invalid'
  }
  function dshHome() {
    // ★#86-3：统一口径。原实现全失败时返回 '.'（**与其余站点不同**）；
    //   __homedirFn 注入点由 resolveDshHomeForEnginePre 保留，测试兼容。
    return resolveDshHomeForEnginePre(engine)
  }
  function pushEvent(entry) {
    volatileEvents.push({ at: Date.now(), ...entry })
    if (volatileEvents.length > VOLATILE_MAX_PRE_V1) {
      volatileEvents.shift()
      // ★#84：丢弃必须留痕（否则「看不到事件」无法区分「没产生」与「被挤掉」）
      volatileDropped++
    }
  }
  function capturePaths(runtimeKey, p) {
    pathsByKey.set(String(runtimeKey || ''), {
      workspaceKey: canonicalize(p.ws),
      // 批次 X(拆取自 PR#212 claim 7③改造):procedure 归属 ref 用现行 canonicalize,
      // 不引入 PR 的 lib/workspace-key.js 哈希重键(#179 决策领地,明确排除)。
      procedureWorkspaceRef: canonicalize(p.ws),
      userMemoryPath: p.userDir ? path.join(p.userDir, 'MEMORY.md') : undefined,
      workspaceMemoryPath: p.notesPath,
      todayLogPath: p.logPath,
    })
  }


  /** 当前 workspace 的 memoryIndexVersion(自有 CorpusRegistry 懒加载;失败 null 并清缓存)。
   *  ★多工作区适配(2026-09-17):缓存**按 wsRef 分片**。旧实现是单变量 `mivCache`,只认最后一个
   *  wsRef —— 用户点开另一个工作区、或另一会话投递时就会把前一个的缓存踢掉,于是两个工作区
   *  来回切换时每次 `currentMiv` 都必然 miss、每次都重算语料快照,并进一步放大 P0-4e
   *  ("持续变更 ⇒ 索引永远不就绪")。分片后各工作区各记一份,互不干扰。 */
  function currentMiv(workspaceKey) {
    const ws = canonicalize(workspaceKey)
    for (const [, v] of pathsByKey) {
      if (v.workspaceKey !== ws) continue
      try {
        const catalog = buildSourceCatalog({
          workspaceKey: v.workspaceKey,
          userMemoryPath: v.userMemoryPath,
          workspaceMemoryPath: v.workspaceMemoryPath,
          todayLogPath: v.todayLogPath,
        })
        const res = corpusRegistry.get(catalog)
        if (res && res.ok) {
          mivCacheByWs.set(ws, res.snapshot.memoryIndexVersion)
          return res.snapshot.memoryIndexVersion
        }
      } catch (_) {}
      break
    }
    return mivCacheByWs.get(ws) || null
  }
  function setMiv(workspaceKey, miv) { mivCacheByWs.set(canonicalize(workspaceKey), miv) }
  /** 取某工作区最近一次已知 miv(无则 null)。供上层投影/诊断读取,不再假设"全局只有一个"。 */
  function mivFor(workspaceKey) {
    const ws = canonicalize(workspaceKey)
    return mivCacheByWs.get(ws) || null
  }
  /** 最近写入的一份 miv(兼容投影:给既有诊断面板/老调用方用;多工作区语义请用 mivFor)。 */
  function latestMiv() {
    let last = null
    for (const v of mivCacheByWs.values()) last = v
    return last
  }

  function identityFor(runtime) {
    const sessionId = runtime.sessionId || ''
    const p = pathsByKey.get(String(runtime.key || '')) || null
    const workspaceKey = p ? p.workspaceKey : (engine.state && engine.state.ws ? canonicalize(engine.state.ws) : '')
    if (!sessionId || !workspaceKey) return null
    return { sessionId, agentId: runtime.agentId || '', workspaceKey }
  }

  /** fake/python 注入入口(路由/未来 sink 共用)。返回 offer 结果。 */
  function injectActivation(request) {
    try {
      if (!effectiveEnabled()) return { ok: false, reason: 'disabled' }
      if (sourceMode() !== 'fake') return { ok: false, reason: 'source-not-fake' }
      stats.injected++
      const rv = validateRequestShape(request)
      if (!rv.ok) { stats.injectedRejected++; return rv }
      const req = rv.request
      const box = registry.get(req.sessionId, req.workspaceKey)
      if (!box) {
        const created = registry.forRuntime(req.sessionId, req.workspaceKey, { contextVersion: req.contextVersion, memoryIndexVersion: req.memoryIndexVersion, agentId: req.agentId })
        if (!created) { stats.injectedRejected++; return { ok: false, reason: 'identity-mismatch' } }
        return finishInject(created, req)
      }
      if (!box.identity.agentId && req.agentId) box.identity.agentId = String(req.agentId)
      return finishInject(box, req)
    } catch (e) { stats.errors++; return { ok: false, reason: 'internal-error' } }
  }
  /**
   * C5 闸门输入(2026-09-14 三层契约 §5):把本轮语义命中压成**轻量投影**挂到 engine,
   * 供注入层决定"要不要下探 Tier-1/Tier-2"(未命中就只给 Tier-0 目录层 = 省 token 的关键)。
   * 只存 memoryId/score/摘要/layer/status —— 不复制 packet,不做任何 IO,零 LLM(S9)。
   *
   * T0-2(2026-09-14 P0):**必须同时存版本四元组** `contextVersion / miv / observationId / requestKey`。
   * 旧实现在注入侧只用 `Date.now() - gh.at < 30*60000` 判复用 —— **只查时间不查版本**,
   * 于是「A 快照产生的候选到 B 快照才准备输出」时 A 的正文会进 B 的注入(违反契约 I6「三层同一快照」)。
   * 这里补齐投影字段,判定与 fail-closed 语义在 `lib/tier-layer-inject.js:selectReusableTierHitsPre`。
   * `workspaceKey` 同时补齐:身份门需要它证明投影归属(旧实现压根没存工作区)。
   */
  function recordTierGateHits(req) {
    try {
      if (!engine || typeof engine !== 'object') return
      const sid = String(req.sessionId || '')
      const lq = engine._lastTierQuery || null
      const q = (lq && Date.now() - (Number(lq.at) || 0) < 120000 && String(lq.sessionId || '') === sid)
        ? String(lq.text || '') : String(req.triggerText || '')
      const projection = {
        sessionId: sid,
        agentId: String(req.agentId || ''),
        workspaceKey: String(req.workspaceKey || ''),
        at: Date.now(),
        question: q.slice(0, 1200),
        // —— T0-2 版本四元组（复用前必须逐项比对；缺任一项下游 fail closed 不复用）——
        contextVersion: Number.isInteger(req.contextVersion) ? req.contextVersion : undefined,
        miv: String(req.memoryIndexVersion || '') || undefined,
        observationId: String(req.observationId || '') || undefined,
        requestKey: String(req.requestKey || '') || undefined,
        // 状态过滤（I5/C8）在注入侧做（见 tier-layer-inject-pre 的 filterCurrentHitsPre），
        // 这里**照原样保留 status**：投影是审计面，过滤是准入面，两者不混。
        hits: (Array.isArray(req.candidates) ? req.candidates : []).slice(0, 8).map((c) => ({
          memoryId: String((c && c.memoryId) || ''),
          score: Number(c && c.score),
          excerpt: String((c && c.excerpt) || ''),
          layer: (c && c.layer) || 'log',
          status: (c && c.status) || 'current',
          sourceRef: String((c && c.sourceRef) || ''),
          scope: String((c && c.scope) || ''),
        })),
      }
      // ★多工作区适配(2026-09-17)：投影**按会话分片**存放，读取侧按当前会话取。
      // 旧实现是单槽 `engine._tierGateHits = {...}`：会话 A 投递后被 B 覆盖，A 下一轮取到的
      // 是 B 的投影 ⇒ 身份门判 session-mismatch ⇒ A **永远不下探 Tier-1**（"谁也没法注入"）。
      // 分片后 A/B 各存各的，互不覆盖；仍然**逐项比对四元组**，判定口径一字未改。
      if (!engine._tierGateHitsBySession || typeof engine._tierGateHitsBySession.set !== 'function') {
        engine._tierGateHitsBySession = new Map()
      }
      // ★2026-09-20 移植（issue #94⑤ / PR #100）：Map.set 对既有键**不刷新插入序** ⇒
      //   keys().next() 淘汰的是「最老创建」而非「最久未用」，最活跃会话反被逐出。
      engine._tierGateHitsBySession.delete(sid)
      engine._tierGateHitsBySession.set(sid, projection)
      // 兼容投影：保留旧字段指向"最近一次投递"，供旧诊断面板/测试继续可读（只增不改语义）。
      engine._tierGateHits = projection
      // 有界：最多保留 32 个会话的投影，避免长时间运行后 Map 无限增长。
      if (engine._tierGateHitsBySession.size > 32) {
        const oldest = engine._tierGateHitsBySession.keys().next().value
        engine._tierGateHitsBySession.delete(oldest)
      }
    } catch (_) {}
  }
  function finishInject(box, req) {
    box.setCursor({ contextVersion: req.contextVersion, memoryIndexVersion: req.memoryIndexVersion })
    const r = box.offerActivation(req, { nowStep: stepFor(req.sessionId, req.workspaceKey), currentMemoryIndexVersion: req.memoryIndexVersion })
    if (r.ok) {
      stats.injectedAccepted++
      recordTierGateHits(req)
      // fake 来源「注入即泵」：立刻以请求自声明版本过四重门 claim，并把 claimed 挂到
      // 目标 runtime 态——下一次该 session 的自然 compose 会渲染尾注并 markDelivered(+seen)。
      pumpClaimed(box, req)
    } else stats.injectedRejected++
    pushEvent({ kind: 'inject', ok: !!r.ok, outcome: r.outcome || r.reason })
    return r
  }
  /**
   * 注入即泵(2026-08-28 自 fake 提取共享):offer 成功后立刻以请求自声明版本过四重门 claim,
   * claimed 挂到目标 runtime 态 → 下一次自然 compose 渲染尾注并 markDelivered(+seen)。
   * 动机(live 实证):DSH 会话 cv 每段自增 + TTL=3 步 < 多步回合长度,回合中途 offer 的
   * packet 活不到下一次 pre-step 自然 claim(claimFails 全 none-pending)。fake 与 JS 判定
   * 来源共用;Python 保持 pre-step 自然 claim(冻结契约,待 Python live 按证据另议)。
   */
  function pumpClaimed(box, req) {
    const c2 = box.claim({
      // ★ issue #75 CC-11 修复：用**只读**步号，不再自增。
      //   pump 总是紧跟在同键 `stepFor`（offer 时）之后同步调用 ⇒ 读到的就是刚烘焙 TTL 的那个步。
      //   旧实现此处再 `stepFor` 一次 ⇒ 同一步内凭空消耗 2 步 TTL（见 currentStepOf 注释）。
      nowStep: currentStepOf(req.sessionId, req.workspaceKey),
      currentContextVersion: req.contextVersion,
      currentMemoryIndexVersion: req.memoryIndexVersion,
      nowMs: Date.now(),
      cooldownMinutes: deliveryCooldownMinutes(),
    })
    if (c2.ok) {
      stats.claims++
      let target = null
      for (const rt of engine.runtimes.values()) { if (rt.sessionId === req.sessionId && !rt.disposed) { target = rt; break } }
      if (target) {
        let st = runtimeState.get(target.key)
        if (!st) { st = { step: 0, claimed: null }; runtimeState.set(target.key, st) }
        st.claimed = { packet: c2.packet, inbox: box }
        pushEvent({ kind: 'pump', packetId: c2.packet.packetId, runtimeKey: String(target.key).slice(0, 24) })
      } else {
        box.rollbackClaim()
        pushEvent({ kind: 'pump', reason: 'no-runtime' })
      }
    } else {
      pushEvent({ kind: 'pump', reason: c2.reason })
    }
  }
  /**
   * M7-1 python 来源入口(worker activation_request 帧):JS 硬校验+身份/重复/抑制/cursor/index 门后入箱。
   * 与 fake 的注入即泵不同——真实 Python 推送不做 pump,走 pre-step 自然 claim(§8 时序保留;M6-4 偏差仅限 fake)。
   */
  function offerExternalActivation(request) {
    try {
      if (!effectiveEnabled()) return { ok: false, reason: 'disabled' }
      const sm = sourceMode()
      if (sm !== 'python' && sm !== 'js') return { ok: false, reason: 'source-not-python' }
      stats.injected++
      const rv = validateRequestShape(request)
      if (!rv.ok) { stats.injectedRejected++; return rv }
      const req = rv.request
      // P0:skill 段附着。JS 档已用 query 匹配到技能时保留其结果;否则(典型=Python 档
      // 无 query)退回候选∩sourceMemoryIds 匹配。技能段非法会在 M6 校验器被拒(fail-closed)。
      try {
        if (!req.skill) {
          const sk = matchSkillByCandidates(req)
          if (sk) req.skill = sk
        }
      } catch (_) {}
      let box = registry.get(req.sessionId, req.workspaceKey)
      if (!box) {
        box = registry.forRuntime(req.sessionId, req.workspaceKey, { contextVersion: req.contextVersion, memoryIndexVersion: req.memoryIndexVersion, agentId: req.agentId })
        if (!box) { stats.injectedRejected++; return { ok: false, reason: 'identity-mismatch' } }
      }
      if (!box.identity.agentId && req.agentId) box.identity.agentId = String(req.agentId)
      const miv = currentMiv(req.workspaceKey)
      const r = box.offerActivation(req, { nowStep: stepFor(req.sessionId, req.workspaceKey), currentMemoryIndexVersion: miv === null ? undefined : miv })
      pushEvent({ kind: 'python-offer', ok: !!r.ok, outcome: r.outcome || r.reason })
      if (r.ok) {
        stats.injectedAccepted++
        // 2026-08-30:注入即泵扩展到 Python 来源——canary 实证(JS 档 08-28)自然 claim
        // 在回合中段必死(cv 每段自增+TTL3 步),Python emit 的时序机制完全相同,同一证据
        // 同一修法。泵是 M6 投递侧机制,不耦合任何语义档(JS/Python 各自独立可用)。
        pumpClaimed(box, req)
        recordTierGateHits(req) // C5 闸门输入(与 fake 档同一投影)
      } else stats.injectedRejected++
      return r
    } catch (e) { stats.errors++; return { ok: false, reason: 'internal-error' } }
  }
  /**
   * M9 act.skill 附着(2026-08-30 P0):Python 档 emit 帧到站时,JS 侧拿不到 query 文本
   * (query 在 worker 内部,帧只带 candidates/score/identity),因此 JS 档那套「C2 稠密/词法
   * 匹配技能标题」在 Python 档无解 → 改用**候选 ∩ 技能 sourceMemoryIds 求交集**匹配:
   * 被唤起的记忆本身若正是某 active 技能的来源记忆,则该技能的 checklist 与本轮上下文相关。
   *
   * 语义分工(不可互相覆盖):
   *   - JS 档(context-host.js)仍走 query 匹配,命中后请求自带 skill → 此处不覆盖;
   *   - Python 档无 query → 走本函数的候选交集匹配。
   * 纯增强:任何异常静默返回 null(无技能段),绝不阻断投递主链路。
   */
  function matchSkillByCandidates(req) {
    try {
      const hub = engine._memoryHub
      if (!hub || !hub.stores || !hub.stores.procedures) return null
      if (engine.config.memoryHubEnabled !== true) return null
      // B-2：旧键 procedurePromotionEnabled 是**语义错配的兼容别名**（键名写的是「技能固化与晋升」，
      // 实际控制的是「主动唤起」这条臂是否开启），统一交给接口契约模块 lib/procedure-switch.js
      // 解析：新键 procedureInjectEnabled 优先，缺省回退旧键，两键都缺省按开启处理；
      // 显式关闭过总闸的仍然在此短路。此处只替换开关解析口径，不新增任何前置条件。
      if (!resolveProcedureInjectEnabledPre(engine.config)) return null
      // 批次 X(拆取自 PR#212 claim 7①):激活注入前先做**工作区绑定校验**——
      // 按 sessionId 找到发起 runtime 的捕获路径,要求其工作区与请求工作区一致,
      // 且 procedure 库只在该工作区范围内检索(旧写法全库 activeProcedures(),
      // 跨工作区会话能唤起别的工作区的技能)。
      const runtime = engine.runtimes && [...engine.runtimes.values()].find(rt => rt.sessionId === req.sessionId)
      const captured = runtime && pathsByKey.get(String(runtime.key || ''))
      if (!captured || captured.workspaceKey !== canonicalize(req.workspaceKey)) return null
      const actives = hub.stores.procedures.activeProcedures({ workspaceRef: captured.procedureWorkspaceRef })
      if (!actives.length) return null
      const candIds = new Set()
      for (const c of Array.isArray(req.candidates) ? req.candidates : []) {
        if (c && typeof c.memoryId === 'string' && c.memoryId) candIds.add(c.memoryId)
      }
      if (!candIds.size) return null
      // 命中数最多者胜;平局取 store 顺序首个(过程确定,同输入同输出)
      let best = null
      let bestHits = 0
      for (const p of actives) {
        if (!p || !Array.isArray(p.sourceMemoryIds)) continue
        let hits = 0
        for (const id of p.sourceMemoryIds) if (candIds.has(id)) hits++
        if (hits > bestHits) { bestHits = hits; best = p }
      }
      if (!best) return null
      const cl = hub.stores.procedures.renderChecklist(best.procedureId)
      if (!cl || !cl.text) return null
      try { hub.stores.procedures.touch(best.procedureId) } catch (_) {} // Hermes:last_used 时钟
      return {
        procedureId: String(best.procedureId),
        title: String((cl && cl.title) || best.title || ''),
        level: String((cl && cl.level) || 'checklist'),
        text: String(cl.text).slice(0, 1200),
      }
    } catch (_) { return null }
  }

  function validateRequestShape(request) {
    if (!request || typeof request !== 'object') return { ok: false, reason: 'not-object' }
    if (typeof request.activationId !== 'string' || !request.activationId) return { ok: false, reason: 'no-activation-id' }
    return { ok: true, request }
  }
  const stepsByRuntime = new Map()
  /**
   * 步进计数器的**唯一键格式**（issue#58 修复，2026-09-19）。
   * 旧实现：写入侧用 `sessionId + '|ws:' + workspaceKey`，而删除侧 `disposeRuntime` 用
   * `String(runtimeKey)`（= `session:<sid>`）⇒ **两个键空间永不相交** ⇒ 删除是空操作，
   * `stepsByRuntime` 只增不减（「会话×工作区」一条，进程内永不回收）。
   * 现在格式收敛到这一处，写入与删除共用，杜绝再次漂移。
   */
  function stepKeyOf(sessionId, workspaceKey) {
    return String(sessionId || '') + '|ws:' + String(workspaceKey || '')
  }
  function stepFor(sessionId, workspaceKey) {
    const key = stepKeyOf(sessionId, workspaceKey)
    const n = (stepsByRuntime.get(key) || 0) + 1
    stepsByRuntime.set(key, n)
    return n
  }
  /**
   * ★ issue #75 CC-11 修复（2026-09-19）：**只读**当前步（不自增）。
   *
   * 动机：`stepFor` 是自增器（+1 写回）。而「注入即泵」路径是
   * `finishInject` 先 `offerActivation({nowStep: stepFor(...)})` 烘焙 TTL 起点，
   * 紧接着**同一同步块内** `pumpClaimed` 又调一次 `stepFor` 去 claim
   * ⇒ **offer 与 pump 各消耗 1 步而零时间流逝** ⇒ `expiresAtStep` 按第一次烘焙、
   * 判定却用第二次 ⇒ TTL 窗口凭空少 1 步（实测 ttl=3 的自然投递窗由 2 次机会缩为 1；
   * ttl=2 的 rollback 场景整包必死）。
   *
   * 语义上「同步 offer + pump」是**同一步内**的投递动作，不该消耗 2 步 TTL。
   * 因此给 pump 侧提供只读版本：它总是紧跟在同键的 `stepFor` 之后调用，
   * 读到的必然是刚自增过的那个值（≥1），不会读到 0。
   */
  function currentStepOf(sessionId, workspaceKey) {
    return stepsByRuntime.get(stepKeyOf(sessionId, workspaceKey)) || 0
  }

  /**
   * agent/pre-step(§8):先校验当前 cursor/index/TTL 再 claim;claimed packet 存 runtime 态,
   * 等待渲染面(text())消费。cursor/miv 取自 runtime 与 corpus 快照。
   */
  function onPreStep(agent) {
    try {
      if (!effectiveEnabled()) return
      const runtime = engine.runtimeFor(agent)
      if (!runtime || runtime.disposed) return
      const identity = identityFor(runtime)
      if (!identity) { pushEvent({ kind: 'prestep', reason: 'no-identity' }); return }
      const box = registry.forRuntime(identity.sessionId, identity.workspaceKey, { contextVersion: runtime.contextVersion })
      if (!box) return
      const miv = currentMiv(identity.workspaceKey)
      box.setCursor({ contextVersion: runtime.contextVersion, memoryIndexVersion: miv || undefined })
      const nowStep = stepFor(identity.sessionId, identity.workspaceKey)
      // issue#58:把步进键登记进 runtime 态,供 disposeRuntime 精确回收(否则计数器只增不减)。
      const stepKeyHere = stepKeyOf(identity.sessionId, identity.workspaceKey)
      const c = box.claim({
        nowStep,
        currentContextVersion: runtime.contextVersion,
        currentMemoryIndexVersion: miv === null ? undefined : miv,
        nowMs: Date.now(),
        cooldownMinutes: deliveryCooldownMinutes(),
      })
      let st = runtimeState.get(runtime.key)
      if (!st) { st = { step: 0, claimed: null }; runtimeState.set(runtime.key, st) }
      st.step = nowStep
      st.stepKey = stepKeyHere
      if (c.ok) { st.claimed = { packet: c.packet, inbox: box }; stats.claims++ }
      else {
        // 2026-08-28 浏览器实测修复:claim 失败(none-pending 等)不得清掉已存在的 claimed——
        // 注入即泵挂上的包在 pending 里已不存在,下一次 pre-step 的 none-pending 失败会把
        // 它擦掉,导致 rendered 永远为 0。仅在无 claimed 时保持空位。
        if (['stale-index', 'stale-context', 'expired'].includes(c.reason) ||
            (st.claimed && ['dropped', 'expired'].includes(st.claimed.packet.deliveryState))) st.claimed = null
        stats.claimFails++; pushEvent({ kind: 'claim', reason: c.reason })
        if (process.env.DSH_ACT_DEBUG) console.error('[act-diag] claim fail ' + c.reason + ' runtimeCv=' + runtime.contextVersion + ' miv=' + miv)
      }
    } catch (e) { stats.errors++ }
  }

  /**
   * 专用渲染面(dsh:m6-reference-tail-pre 的 text()):重渲染 claimed packet 并校验 exactDigest,
   * 一致 → 返回尾注文本 + markDelivered + 异步 seen;不一致/未声明 → 返回空串(零注入)。
   */
  function renderTailFor(agent) {
    try {
      if (!effectiveEnabled()) return ''
      const runtime = engine.runtimeFor(agent)
      if (!runtime) return ''
      const st = runtimeState.get(runtime.key)
      if (!st) return ''
      // DSH may call the same context text() twice within one pre-step. Replay the exact
      // result for that step so the second assembly sees the bytes already acknowledged.
      if (st.lastRenderedStep === st.step && typeof st.lastRenderedText === 'string') return st.lastRenderedText
      if (!st.claimed) {
        if (st.step > 0) { st.lastRenderedStep = st.step; st.lastRenderedText = '' }
        return ''
      }
      const { packet, inbox } = st.claimed
      // skill 必须与 packet 构建时同源传入:渲染器据此复现逐字节一致的文本,exactDigest 才对得上
      const re = renderReferenceTail(packet.references, { reason: packet.triggerReason, budgetBytes: REFERENCE_TAIL_BUDGET_PRE_V1.maxPacketBytes, skill: packet.skill })
      if (!re.ok || computeExactDigest(re.text) !== packet.exactDigest) {
        stats.errors++
        pushEvent({ kind: 'render', reason: 'digest-mismatch' })
        st.claimed = null
        return ''
      }
      const ack = inbox.markDelivered(packet.packetId, {
        nowStep: st.step,
        nowMs: Date.now(),
        cooldownMinutes: deliveryCooldownMinutes(),
      })
      st.claimed = null
      if (!ack.ok) return ''
      stats.rendered++
      stats.delivered++
      const referenceCount = deliveredRefsOfPre(packet).length
      const receipt = {
        observationId: typeof packet.observationId === 'string' ? packet.observationId : '',
        at: Date.now(),
        referenceCount,
        skill: !!(packet && packet.skill),
      }
      st.lastRenderedStep = st.step
      st.lastRenderedText = re.text
      recentDeliveries.push(receipt)
      if (recentDeliveries.length > RECENT_DELIVERIES_MAX_PRE_V2) recentDeliveries.shift()
      // G-02:渲染结果可观测——skill 字段让 /activation status 端点直接证明技能段进了 tail
      // ★#439：`refs` 语义变为**实际投递**的引用数（原为候选全量）；候选总量另存 offeredRefs，语义变化可见。
      pushEvent({ kind: 'render', ...receipt, refs: referenceCount, offeredRefs: Array.isArray(packet && packet.references) ? packet.references.length : 0, packetId: packet.packetId })
      void createSeenEvidences(runtime, packet)
      return re.text
    } catch (e) { stats.errors++; return '' }
  }

  /** delivery ack → M5 seen evidence(provenance 从 corpus 补全;查不到则跳过,fail closed)。 */
  async function createSeenEvidences(runtime, packet) {
    try {
      const ch = engine._contextHost
      const identity = identityFor(runtime)
      // ★#439：只按**实际投递**的引用建 seen / 累加无 provenance 计数（原按候选全量 ⇒ 多记）。
      const deliveredRefs = deliveredRefsOfPre(packet)
      if (!ch || !identity) { stats.seenSkippedNoProv += deliveredRefs.length; return }
      const evidences = []
      for (const ref of deliveredRefs) {
        const prov = ch.findProvenance(identity.workspaceKey, ref.memoryId, ref.recordDigest)
        if (!prov) { stats.seenSkippedNoProv++; continue }
        const ev = createAccessEvidencePre({
          kind: 'seen', memoryId: prov.memoryId, anchorId: prov.anchorId, scope: prov.scope,
          workspaceKey: identity.workspaceKey, sessionId: identity.sessionId,
          eventSeq: runtime.eventCursor | 0, nativeSeq: undefined, contextVersion: packet.contextVersion,
          ts: Date.now(),
          sourceRef: prov.sourceRef, sourceEpoch: prov.sourceEpoch, sourceVersion: prov.sourceVersion,
          fileDigest: prov.fileDigest, recordDigest: prov.recordDigest,
        })
        if (ev.ok) evidences.push(ev.evidence)
      }
      if (evidences.length) {
        await ch.appendEvidence(evidences)
        stats.seenCreated += evidences.length
      }
    } catch (e) { stats.errors++ }
  }

  /** §11 capability(按当前宿主形状);Host 无 ctx 引用,由 index.js 注入一次。 */
  let capability = null
  function initCapability(ctxLike) { capability = detectPacketCapabilityPre(ctxLike); return capability }
  function getCapability() { return capability || { capabilityVersion: CAPABILITY_SNAPSHOT_PRE_V1, packetPatch: 'none', supportsDeliveryAck: false } }

  function debugView() {
    if (!effectiveEnabled()) return { enabled: false }
    const cap = getCapability()
    return {
      enabled: true,
      activationPolicyVersion: ACTIVATION_POLICY_VERSION,
      cooldownMinutes: deliveryCooldownMinutes(),
      capability: cap,
      sourceMode: sourceMode(),
      // 多工作区适配(2026-09-17):不再返回"最后一个写入者"的 miv,而是按工作区分片的映射。
      // 同时保留旧字段 `memoryIndexVersion` 作为**兼容投影**(取最近写入的那一份),供既有
      // 诊断面板/测试继续工作 —— 只增字段不改语义,避免开关耦合。
      memoryIndexVersion: latestMiv() || null,
      mivByWorkspace: Object.fromEntries(mivCacheByWs),
      inboxCount: registry.size,
      stats: { ...stats },
      recentEvents: volatileEvents.slice(-4),
      recentDeliveries: recentDeliveries.slice(),
    }
  }

  /**
   * M10 存储管理级联清理(2026-08-30 P3):一条记忆被删除后,清掉三处在途/在册痕迹,
   * 避免「已删除的记忆又被投递一次」:
   *   ①每个 inbox:进抑制名单 + 丢弃含它的 pending 包(见 inbox.purgeMemoryId)
   *   ②已挂到 runtime 态的 claimed 包(注入即泵挂上的):含它则丢弃 → 下一轮渲染为空
   *   ③already-delivered 的 seen 证据不动(seen 语义冻结:已发生的事实不改写)
   * 纯内存操作,零 IO;不影响 validator/Reference Tail 固定边界/seen 语义。
   */
  function purgeMemory(memoryId) {
    const id = String(memoryId || '')
    if (!id) return { ok: false, reason: 'no-memory-id' }
    let inboxCount = 0
    let droppedPending = 0
    let droppedClaimed = 0
    try {
      for (const box of registry.boxes()) {
        inboxCount++
        const r = box.purgeMemoryId(id)
        if (r && r.droppedPending) droppedPending++
      }
      for (const [key, st] of runtimeState) {
        if (!st || !st.claimed) continue
        const refs = st.claimed.packet && Array.isArray(st.claimed.packet.references) ? st.claimed.packet.references : []
        if (refs.some((r) => r && r.memoryId === id)) { st.claimed = null; droppedClaimed++ }
        void key
      }
      pushEvent({ kind: 'purge', memoryId: id, inboxCount, droppedPending, droppedClaimed })
      return { ok: true, inboxCount, droppedPending, droppedClaimed }
    } catch (e) { stats.errors++; return { ok: false, reason: 'internal-error' } }
  }

  /**
   * 单 runtime 清理。issue#58 修复（2026-09-19）：**必须清掉步进计数器**。
   * 旧实现 `stepsByRuntime.delete(String(runtimeKey))` 是坏键（见 `stepKeyOf` 注释）⇒ 空操作。
   * 现在优先用创建时登记的 `stepKey`；同时保留 runtimeKey 形态的删除，
   * 兼容「调用方直接传 step-key」的情况（两条都删，代价为零）。
   */
  function disposeRuntime(runtimeKey) {
    const k = String(runtimeKey)
    const st = runtimeState.get(k)
    runtimeState.delete(k)
    if (st && st.stepKey) stepsByRuntime.delete(st.stepKey)
    stepsByRuntime.delete(k)
  }
  function disposeAll(reason) {
    runtimeState.clear()
    stepsByRuntime.clear()
    registry.disposeAll(reason)
    volatileEvents.length = 0
  }
  function disposeSession(sessionId, workspaceKey) { registry.disposeSession(sessionId, workspaceKey) }

  return {
    initCapability,
    getCapability,
    // ★#435（2026-10-17）：语料缓存失效出口 —— repair 重建 sidecar 后正文一字不动，
    //   CorpusRegistry 的 size:mtimeMs 指纹因此**永不变化**⇒ 缓存永不失效。
    //   本出口把 registry 的 Map 清空；下次 get() 时 cached=undefined ⇒ 每个源都判 changed ⇒ 整体重载。
    invalidateCorpus: () => { try { corpusRegistry.invalidate() } catch (_) {} },
    capturePaths,
    effectiveEnabled,
    injectActivation,
    offerExternalActivation,
    purgeMemory,
    onPreStep,
    renderTailFor,
    debugView,
    disposeRuntime,
    disposeAll,
    disposeSession,
    _statsForTest: stats,
  }
}
