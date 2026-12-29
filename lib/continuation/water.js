/**
 * lib/continuation/water.js —— 会话上下文水位测量主流程模块（P2a 第二批共享外置）。
 *
 * 归属：水位测量与压缩检测是 V2 / legacy 共用的主流程能力（非 legacy），
 *   由 lib/index.js 顶部静态 import，并在 MemoryEngine.prototype 上保留 async checkWaterLevel 薄壳。
 * 契约：checkWaterLevelPre.call(engine, agent, deps) —— 内部 this 为引擎实例（测试 fake 亦可），方法体逐字保留。
 *   deps 由入口薄壳（或测试夹具）传入 index.js 私有纯助手：extractSessionMessages / reflectionDigest /
 *   truncateHead / sessionEventsOf / diag；底层 water-window.js / event-store.js / event-carry.js 直接静态 import。
 * 依赖：绝不 import lib/index.js（无循环依赖）。
 */

import path from 'node:path'
import {
  findOfficialContextWindowPre, findSessionModelPre, scanPressureSignalsPre,
  reusableWindowCachePre, sessionModelSigPre, shouldArmAutoContinuePre,
  detectProxyCompactionPre as detectProxyCompactionDefaultPre, resolveProxyUsagePre,
} from '../water-window.js'
import { eventStorePre, EVENT_STORE_FILENAME as V4_EVENT_STORE_FILENAME } from '../event-store.js'
import { pickCarryEventPre } from '../event-carry.js'

const WATER_LEVEL_ADVISORY_BAND_PERCENT = 10

export async function checkWaterLevelPre(agent, deps = {}) {
  const extractSessionMessages = deps.extractSessionMessages
  const reflectionDigest = deps.reflectionDigest
  const truncateHead = deps.truncateHead
  const sessionEventsOf = deps.sessionEventsOf
  const diag = typeof deps.diag === 'function' ? deps.diag : () => {}
  const detectProxyCompactionPre = deps.detectProxyCompactionPre || detectProxyCompactionDefaultPre

    let sample
    let measuredRuntime
    let materialRuntime
    let materialWritten = false
    try {
      // ═══════════════════════════════════════════════════════════════════════
      // ★★2026-10-26 修（审计 B 问题 1 · 「混用 this.state 与 stateFor(agent)」**第 6 次复现**）：
      //
      //   缺陷：本函数有 agent 参数、且函数开头已正确捕获 `const rtOwn = this.runtimeFor(agent)`，
      //   但 22 个水位字段**全写 this.state**（= currentRuntime().state）。
      //   在**无 ALS 上下文**（心跳 / 路由 handler / turn-stopping / pre-step 的真实调用点）下，
      //   currentRuntime 落到 default runtime ⇒ 全写进了 default。
      //   而读取点 renderMemoryDynamic 在 withAgent 内读**该 agent 的** runtime ⇒ 恒 undefined。
      //   实测证据（审计 B，真引擎）：agent.waterLevelRatio=undefined / default=0.9；
      //   water-advisory 段在三档注入下**全部 false** ⇒ 该段是**纯死段**，
      //   用户「上下文将满」的软提醒从未送达，只能靠硬触发 arm。
      //
      //   修法：函数体内 this.state.waterLevel* → **rtOwn.state.waterLevel***（共 22 处）。
      //   用 rtOwn（而不是重新 runtimeFor(agent)）—— 因为上面 5411-5416 已论证：
      //     await 之后重新取会**复活已 dispose 的 runtime**（P3f 实证）。一次捕获、全程复用。
      //   ★注意 rt.waterLevelHardTrigger 那行（原 this.state.waterLevelHardTrigger）也已随之修正：
      //     它此前读的是 default 的旧值，跨会话会给出错的/空的原因（#285 注释正是为此）。
      // ═══════════════════════════════════════════════════════════════════════
      // 2026-09-14 解耦:水位**测量**不再受 handoffEnabled 约束。旧实现此处 `if (this.config.handoffEnabled === false) return`
      // 使水位永不测量 ⇒ rt.waterLevelModelKnown 永不写入 ⇒ shouldArmAutoContinuePre 的 fail-closed 闸
      // (!== true && !hard)永远拒绝 arm —— 关白板会把自动接续一并静默关掉(实证:确认卡永不出现)。
      // 测量本身是只读的;产物(骨架账本/白板)仍由下方 handoffEnabled 单独把关(见骨架账本写入口)。
      // 会话真实模型 + 官方容量:同一份事件扫描结果按会话缓存 5 分钟
      // (该事件只在请求头变化时追加,实测 2999 条事件里仅 2 条且位于会话开头,旧实现只扫最近 256 条 → 长会话永远扫不到)。
      // 2026-09-14(解耦配套):runtime 句柄在**测量一开始**捕获 —— 下面有多处 await(窗口解析/文件 IO),
      // 旧实现在 await 之后才 this.runtimeFor(agent):若期间该 agent 已被 dispose(会话关闭/被回收),
      // runtimeFor 会**新建**一个 runtime,等于让已销毁的会话复活(实证:smoke-test-context-observer 的
      // P3f「runtime B survived dispose」在解耦后转红 —— 白板关闭时 pre-step 才第一次真正走到测量)。
      // 语义:一次捕获、全程复用;句柄已销毁则放弃本次写入(不复活、不写脏)。
      const rtOwn = this.runtimeFor(agent)
      const session = agent?.session
      const sid = String(session?.id || session?.header?.id || '')
      const eventsForModel = sessionEventsOf(session)
      const eventCount = eventsForModel.length
      const lastEvent = eventsForModel.at(-1)
      const authModel = findSessionModelPre(eventsForModel)
      const modelSrcSig = sessionModelSigPre(authModel)
      const cached = this._officialWindowCache
      let sessModel = authModel
      if (reusableWindowCachePre(cached, sid, eventsForModel.length, Date.now(), undefined, modelSrcSig)) {
        sessModel = cached.info
      } else {
        this._officialWindowCache = { sid, at: Date.now(), info: sessModel, events: eventsForModel.length, modelSig: modelSrcSig }
      }
      const winInfo = await this.resolveWaterWindow(sessModel.provider, sessModel.model)
      const rt = rtOwn
      if (rt.disposed || agent?.session !== session) return
      const latest = sessionEventsOf(session)
      if (latest.length !== eventCount || latest.at(-1) !== lastEvent) {
        if (modelSrcSig !== sessionModelSigPre(findSessionModelPre(latest))) return
      }
      const events = latest
      const routeKnown = !!(sessModel.provider && sessModel.model)
      let win = Number(winInfo.window) || 0
      let winSource = winInfo.source || ''
      const reported = Number(sessModel.contextWindow) || 0
      let windowVerified = winSource === 'manual' || winInfo.exactRoute === true
      if (winSource !== 'manual' && reported > 0) {
        // Compare the two declarations only when both belong to this exact route.
        if (!windowVerified || reported >= win) {
          win = reported
          winSource = routeKnown ? 'official-context' : 'estimate:legacy-context'
          windowVerified = routeKnown
        }
      }
      if (win <= 0) return
      const sig = scanPressureSignalsPre(events, { currentRouteOnly: true, inheritedEventCount: Number(session?.inheritedEventCount) || 0 })
      const reserve = Number(sessModel.maxTokens) || Number(sig.reservedTokens) || 0
      const hardWin = Number(sig.overflow?.windowTokens) || 0
      if (sig.unverifiedPressureSeq > (rt.lastUnverifiedPressureSeen || 0)) {
        rt.lastUnverifiedPressureSeen = sig.unverifiedPressureSeq
        diag('unverified water pressure response: seq=' + sig.unverifiedPressureSeq)
      }
      const triggerWin = hardWin > 0 ? (windowVerified ? Math.min(win, hardWin) : hardWin) : win
      if (hardWin > 0 && (!windowVerified || hardWin < win)) winSource = 'provider-overflow'
      windowVerified = windowVerified || hardWin > 0
      let estTokens = 0
      let meterLayer = 'heuristic'
      let proxyUsage = null
      try {
        const meter = agent && agent.ctx && typeof agent.ctx.get === 'function' ? agent.ctx.get('tokenMeter') : null
        if (meter && typeof meter.measure === 'function' && agent && agent.session) {
          const m = meter.measure(agent.session)
          const t = Number(m && m.totalTokens)
          if (Number.isFinite(t) && t >= 0 && m && m.baseline && m.baseline.kind !== 'none') {
            estTokens = t
            meterLayer = 'official:' + (m.baseline.kind || 'estimated')
            // ★issue #451（2026-10-19）：代理层压缩兼容兜底。四道闸全部通过才替换分子，
            // 任一不通过**逐字节走原路径**（这是「普通用户零影响」的结构性保证，不靠测试保证）：
            //   ① baseline 必须是 estimated —— 正常链路 91% 是 usage，只有被上游守卫挡住才落 estimated;
            //   ② 进程内必须探测到 billion-context **代理型**身份 —— 没装该插件的用户恒假，直接退出;
            //   ③ usage 形状可精确校验（四桶齐全且和 == totalTokens）—— 不认识的口径一律不用;
            //   ④ 最后一条 usage 之后**无** compaction 事件 —— 排除原生压缩（否则会反向高估）。
            // 分子口径与既有 usage 路径同坐标系：usageTokens + surfaceDelta(meter.total - baseline)。
            if (this.config.waterLevelProxyCompat !== false) {
              let proxyHit = null
              try { proxyHit = detectProxyCompactionPre() } catch (eDet) { proxyHit = null }
              if (proxyHit && proxyHit.detected === true) {
                const resolved = resolveProxyUsagePre({
                  events,
                  baselineKind: m.baseline.kind,
                  baselineTokens: Number(m.baseline.tokens) || 0,
                  meterTotal: t,
                  proxyDetected: true,
                })
                if (resolved && resolved.ok === true) {
                  proxyUsage = resolved
                  estTokens = resolved.tokens
                  meterLayer = 'official:proxyUsage'
                  resolved.estimated = t // 留证：走兜底前的官方估算值（未压缩全量），用于双数对照
                }
                // 留证：无论兜底是否生效都记一行，便于用户/维护者核对「到底走没走兜底」。
                try {
                  this._proxyCompatLast = {
                    detected: true, reason: String(proxyHit.reason || ''), applied: !!(resolved && resolved.ok === true),
                    why: resolved && resolved.ok === true ? 'applied' : String((resolved && resolved.reason) || 'unknown'),
                    estimated: t, proxyUsage: resolved && resolved.ok === true ? resolved.tokens : 0,
                    configOn: true, at: Date.now(),
                  }
                } catch (eRec) {}
              }
            }
          }
        }
      } catch (eMeter) {}
      if (meterLayer === 'heuristic') {
        const messages = extractSessionMessages(agent) || []
        estTokens = this.estimateSessionTokens(messages)
      }
      // ⚠️ 2026-09-10 更正:先前这里加过「本地计量偏乐观 2×」的校准系数 —— **判错了,已撤除**。
      // 证据:压缩前最后一条 usage 的 totalTokens=660,728,而 provider 8 秒后报 "666044 in the messages",
      // 两者差 0.8% —— 本地取数(usage / tokenMeter)本来就是准的。先前看到的 316,610 是**压缩之后**的值。
      // 真正不可达的只有阈值:0.75 × 1,000,000 = 750,000 > 消息实上限 664,576(= 1,048,576 − 预留 384,000)。
      // compaction / 溢出事件感知:harness 刚压缩过、或 provider 刚报窗口超限 → 无论比例多少,立即补写材料并接续
      let compacted = false
      let overflowed = false
      try {
        const sid0 = sid
        const cseq = Number(sig.compactionSeq) || 0
        const oseq = sig.overflow ? Number(sig.overflow.seq) || 0 : 0
        // 首次观测该会话(含宿主刚重启、或插件刚挂到既有会话)只**建立基线**:把启动前就已经存在的
        // compaction/溢出记为「已见」。否则每次 dsh web 重启都会把历史压缩当成刚发生 →
        // 硬触发立刻 armed 并接续(2026-09-10 实机踩到:17:50 重启后 0.7 分钟即 armed,而水位只有 48%)。
        if (rt.waterCompactBaselineSid !== sid0) {
          rt.waterCompactBaselineSid = sid0
          rt.lastCompactionSeen = cseq
          rt.lastOverflowSeen = oseq
        } else {
          if (cseq > (Number(rt.lastCompactionSeen) || 0)) { compacted = true; rt.lastCompactionSeen = cseq }
          if (oseq > (Number(rt.lastOverflowSeen) || 0)) { overflowed = true; rt.lastOverflowSeen = oseq }
        }
      } catch (e) {}
      // 旧实现硬截断到 1.5 → 任何超额水位都显示成 150%,掩盖真实占用(用户实测 761692/131072 被显示为 150%)。
      // 现在如实上报,仅做防溢出的 99 倍上限。
      const ratio = triggerWin > 0 && Number.isFinite(estTokens) ? Math.min(estTokens / triggerWin, 99) : 0
      // ★水位 v4（2026-09-26 · 用户指令「按官方公式动态推算」）：阈值不再写死，改为镜像官方压缩触发点。
      // 官方 rc.2 `resolveCompactSpec`：thresholdTokens = floor(min(W × ratio, (W−O)−B))
      //   W=triggerWin（同坐标系）、O=reserve（该路由预留输出）、B=headroomTokens
      //   ratio/B 由 official-compaction.js 从**本机 preset** 自适应读取（客户机模型各异，不能写死）。
      // 生效阈值 = 官方触发点 × waterLevelAutoMargin（默认 0.9 ⇒ 保证**先于**官方压缩发出交接建议）。
      // 本机实测：W=1e6 / O=256e3 / B=65536 ⇒ 官方 67.8%，插件 61.0%（旧固定值 0.75 永远晚于官方）。
      const wlResolved = this._resolveWaterLevelPre(triggerWin, reserve, sessModel, agent)
      const threshold = wlResolved.threshold
      rt.waterLevelOfficialRatio = wlResolved.officialRatio
      rt.waterLevelOfficialTokens = wlResolved.officialTokens
      rt.waterLevelThresholdMode = wlResolved.mode
      rt.waterLevelThresholdSource = wlResolved.source
      // ★水位 v4：state 上暴露**生效阈值**（动态推算值）而非配置里的名义值 ——
      // 否则 UI 会显示 0.75 而实际闸值是 0.61（半修：显示与实际不一致）。
      rtOwn.state.waterLevelThreshold = threshold
      rtOwn.state.waterLevelOfficialRatio = wlResolved.officialRatio
      rtOwn.state.waterLevelOfficialTokens = wlResolved.officialTokens
      rtOwn.state.waterLevelThresholdMode = wlResolved.mode
      rtOwn.state.waterLevelParamSource = wlResolved.source
      // 硬触发:官方已经压缩过/已撞过窗口墙 —— 这一刻必须接续,不依赖比例是否算得准。
      // 2026-09-13 增加预测性硬墙:estTokens + reserve > 判定窗 ⇒ 下一次请求必被 provider 拒绝
      // (消息实占 + 预留输出 > 上限,v2.4.1 之前的 400 事故就是这个等式)。
      const hardWall = estTokens > 0 && (estTokens + reserve > triggerWin) && windowVerified && meterLayer !== 'heuristic'
      const hard = compacted || overflowed || hardWall
      const armRatio = hard ? Math.max(ratio, threshold) : ratio
      rt.waterLevel = armRatio
      rt.waterLevelTokens = estTokens
      // 2026-09-10:pre-step 的 arm 走的是 runtime 字段(见 checkWaterLevelAtStep → armAutoContinue),
      // 这里只写了 ratio/tokens、漏写 window/source,于是确认卡显示「512,311 / 0 token」(实测)。
      // 与 state 同源同值,一处漏写两处都缺 —— 必须成对维护。
      rt.waterLevelWindow = triggerWin
      rt.waterLevelSource = winSource
      // 2026-09-14:会话真实模型是否已知 + 本次是否由硬信号触发。首轮 pre-step 时
      // request/header 尚未写入会话 ⇒ provider/model 全空,窗口只能用 agent-default-model 推算;
      // arm 侧据此判断能否按比例触发(见 shouldArmAutoContinuePre)。
      // 只落在 runtime:arm 从 runtime 读整份快照(tokens/window/source 同处),而 UI 不消费
      // 这两个值 —— 与 state 上那对(window/source,由水位卡片读取)不同,无需成对维护。
      // 注:硬触发**原因**(state.waterLevelHardTrigger:compaction/overflow/wall)仅供日志展示,
      // 这里判定只需要一个布尔。
      rt.waterLevelModelKnown = routeKnown && windowVerified
      rt.waterLevelHard = hard
      // ★#285（2026-10-08）：原因**同时落到 runtime 快照**（与 rt.waterLevelHard 同处、同源同值）。
      //   理由：arm 的两条调用路径（pre-step / turn-stopping）都从 runtime 读整份快照
      //   （见 :5070 与 :15528），而 `state.waterLevelHardTrigger` 是**全局单值**、可能被
      //   别的会话的水位测量覆盖 ⇒ 只读 state 会在跨会话时给出错的/空的原因。
      //   快照内自洽（与 hard 同一次测量）才是对的判据。
      rtOwn.state.waterLevelRatio = armRatio
      rtOwn.state.waterLevelTokens = estTokens
      rtOwn.state.waterLevelWindow = triggerWin
      rtOwn.state.waterLevelSource = winSource
      rtOwn.state.waterLevelMeter = meterLayer
      // ★issue #451：代理压缩兼容兜底的本步结果（供面板/诊断展示；未探测到该插件时恒为 null）。
      //   applied=false 时 estimated 就是走了原路径的那个值，前端据此如实展示「未启用」。
      rtOwn.state.waterLevelProxyCompat = proxyUsage ? { applied: true, estimated: proxyUsage.estimated, proxyUsage: proxyUsage.tokens } : (this._proxyCompatLast ? { applied: false, reason: String(this._proxyCompatLast.why || '') } : null)
      rtOwn.state.waterLevelModel = sessModel.model || winInfo.model || ''
      rtOwn.state.waterLevelAt = Date.now()
      rtOwn.state.waterLevelMeasuredTokens = estTokens
      rtOwn.state.waterLevelReserve = reserve
      // 双口径(2026-09-13 起):水位/触发/ring 同用一个分母(判定窗 = 官方声明窗口,provider 自报过硬限时取 min)。
      // 旧「可用额度 vs 声明窗口」双口径随 reserve 退出分母而消失;保留的第二个数是「距硬墙余量」(hardWin − reserve,
      // 只有撞过 400 的会话才有 hardWin)。ring 与 ratio 同分母:硬限未知的普通会话里 ring 就等于官方小圈读数。
      rtOwn.state.waterLevelRing = (triggerWin > 0 && Number.isFinite(estTokens)) ? (estTokens / triggerWin) : 0
      // provider 自报的硬上限只有撞过墙(400 文本)才拿得到;拿得到就把「真实可写上限」也算出来,
      // 让界面能显示「距硬墙还剩多少 token」(本机 = 1,048,576 − 384,000 = 664,576)。
      rtOwn.state.waterLevelWall = hardWin > 0 ? Math.max(0, hardWin - reserve) : 0
      rtOwn.state.waterLevelHardTrigger = hard ? (compacted ? 'compaction' : overflowed ? 'overflow' : 'wall') : ''
      rt.waterLevelHardTrigger = rtOwn.state.waterLevelHardTrigger
      sample = {
        ratio, decisionRatio: armRatio, measuredRatio: ratio, tokens: estTokens, measuredTokens: estTokens, window: triggerWin,
        windowRaw: win, reserve, source: winSource, meter: meterLayer, model: rtOwn.state.waterLevelModel || '',
        meterViaProxy: !!proxyUsage,
        estimatedTokens: proxyUsage ? proxyUsage.estimated : estTokens,
        realUsageTokens: proxyUsage ? proxyUsage.tokens : 0,
        threshold, thresholdMode: wlResolved.mode, paramSource: wlResolved.source,
        officialRatio: wlResolved.officialRatio, officialTokens: wlResolved.officialTokens,
        ring: rtOwn.state.waterLevelRing, wall: rtOwn.state.waterLevelWall,
        modelKnown: rt.waterLevelModelKnown, windowVerified, hard,
        hardTrigger: rtOwn.state.waterLevelHardTrigger, at: rtOwn.state.waterLevelAt, live: true,
      }
      measuredRuntime = rtOwn
      rtOwn.state.waterLevelSample = sample
      this.rememberWaterRecord(sid, sample)
      const over = armRatio >= threshold && (hard || windowVerified)
      if (!over) return sample
      // Repeated pruning can defer native compaction while pressure still grows.
      // Refresh advisory/material once per new 10-point water band; prune itself
      // remains distinct from the host's compact/overflow signals.
      const waterLevelBand = Math.floor(Math.round(armRatio * 100) / WATER_LEVEL_ADVISORY_BAND_PERCENT)
      const lastWaterLevelBand = Number(rt.waterLevelAdvisedBand)
      const waterLevelBandAdvanced = !Number.isFinite(lastWaterLevelBand) || waterLevelBand > lastWaterLevelBand
      if (!rt.waterLevelAdvised || compacted || overflowed || waterLevelBandAdvanced) {
        rt.waterLevelAdvised = true
        rt.waterLevelAdvisedBand = waterLevelBand
        // ★2026-09-15（用户裁定）：水位越阈 / compaction 时**置位"待更新白板与账本"**。
      // 这是"轮次间长期运行时也要强制更新白板/账本"的注入侧开关；
      // 骨架账本（下面的自动写入）只是**兜底产物**，而模型**主动重写**才是正途 ——
      // 两者的差别是"能读的降级稿"与"完整的接续材料"。
      if (this.handoffChainEnabledPre()) {
        // ★v4 批次 E-5（2026-10-24，**实跑确认后**才改）：置位必须写到**该 agent 的 runtime**。
        //   根因：`get state()` = `currentRuntime().state`，而 currentRuntime 在**无 ALS 上下文**
        //   （心跳 / 路由 handler）下落到 `runtimes.get(undefined)` = default runtime；
        //   读取点 renderPlanUpdateRequest 在 withAgent 内 ⇒ 读的是**该 agent 的** runtime。
        //   ⇒ 两者不是同一个对象，写入的待办**永远不会被读到**（已用 vm 真执行 + 无 ALS 场景确认）。
        //   修法：写点显式取 runtimeFor(agent).state；agent 缺失/异常时退回旧口径（行为不变）。
        rtOwn.state.planUpdatePending = {
          reason: compacted ? 'compact' : (overflowed ? 'overflow' : 'water'),
          at: Date.now(),
        }
      }
      diag('water level advisory: ratio=' + ratio.toFixed(2) + (hard ? '→' + armRatio.toFixed(2) + '(hard:' + rtOwn.state.waterLevelHardTrigger + ')' : '') +
          ' tokens=' + estTokens + '/' + triggerWin + '(win=' + win + ' reserve=' + reserve + (hardWin > 0 ? ' hardWin=' + hardWin : '') + ')' +
          ' src=' + (winSource || '?') + ' meter=' + meterLayer + (compacted ? ' compaction-detected' : '') +
          (proxyUsage ? ' proxyCompat=on estimated=' + proxyUsage.estimated + ' usage=' + proxyUsage.tokens : (this._proxyCompatLast ? ' proxyCompat=detected-but-skipped(' + String(this._proxyCompatLast.why || '') + ')' : '')))
      }
      // 2026-09-14 解耦的镜像保护:测量放行后,这条**产物**写入必须由 handoffEnabled 单独把关,
      // 否则「白板关 + 水位越阈」会照样写交接账本并覆盖快照里的 latestHandoffText(反向耦合)。
      if (this.handoffChainEnabledPre() && this.config.waterLevelAutoHandoff !== false
        && (!rt.waterLevelAutoHandoffDone || compacted || overflowed || waterLevelBandAdvanced) && !rt.waterLevelAutoHandoffInFlight
        && (!rt.waterLevelAutoHandoffFailedAt || sample.at - rt.waterLevelAutoHandoffFailedAt >= 60000)) {
        materialRuntime = rt
        rt.waterLevelAutoHandoffInFlight = true
        const p = await this.resolvePaths(agent)
        // 骨架 v2:抽取性压缩——只从「已策展源」取材(沉淀子代理提炼过的今日日志尾部+反思摘要+项目笔记头部),去重限行,不做原始转储
        const NL = String.fromCharCode(10)
        const dedupe = (lines) => { const seen = new Set(); const out = []; for (const l of lines) { const k = String(l).trim().toLowerCase(); if (!k || seen.has(k)) continue; seen.add(k); out.push(l) } return out }
        const logLines = (await this.readTextSafe(p.logPath)).split(NL).filter((l) => l.trim()).slice(-16)
        const failLines = dedupe(logLines.filter((l) => /失败|报错|回滚|错误|fix|bug|error|fail/i.test(l))).slice(0, 4)
        const refDigest = String(reflectionDigest(rtOwn.state.latestReflection || '') || '').split(NL).filter((l) => l.trim()).slice(0, 4)
        // ★2026-09-15 修复：旧写法 `notesLines = 项目 MEMORY.md 前 6 行` 是**提取性压缩的脏输出** ——
        // 实测把「## 2026-09-15 · 分级注入…」这类**日期小节标题与正文**当成了「## 目标」的内容写进账本
        // （现场证据：handoff-20260915-161408.md 的「## 目标」段是 MEMORY.md 开头原文）。
        // 现在改为**按语义找目标小节**（`## 当前目标` / `## 目标` / `## 项目目标`），
        // 找不到就**如实说明**并给出下钻方式 —— 宁可空着说清楚，也不塞一坨看起来像目标的东西。
        const notesAll = (await this.readTextSafe(p.notesPath)).split(NL)
        const goalLines = (() => {
          const iHead = notesAll.findIndex((l) => /^#{1,3}\s*(当前)?(项目)?目标/.test(String(l).trim()))
          if (iHead < 0) return []
          const out = []
          for (let i = iHead + 1; i < notesAll.length && out.length < 5; i++) {
            const t = String(notesAll[i]).trim()
            if (/^#{1,3}\s/.test(t)) break // 撞到下一个标题即止（不越界搬别的小节）
            if (t) out.push(notesAll[i])
          }
          return out
        })()
        const notesLines = goalLines.length
          ? goalLines
          : ['(本项目笔记里没有可识别的「目标」小节 · 需原文请用 memory_read(kind=notes) 或 memory_recall)']
        const pct = Math.round(ratio * 100)
        const _waterPlanHint = (() => {
          try {
            const _wCfg = this.config || {}
            if (String(_wCfg.promptPolicyMode || 'unified') !== 'legacy' && String(_wCfg.projectionMode || 'event_views') !== 'legacy_files') {
              return '请用 memory_event 更新对应事件四段/检查点（白板由事件自动渲染，需重绘时用 memory_note(kind="plan", fromEvents=true)）'
            }
          } catch (_) {}
          return '模型应尽快用 memory_note(kind=plan) 重写白板全貌'
        })()
        const skeleton = dedupe([
          '## 任务状态', '(系统自动快照 · 估算 ' + estTokens + ' token ≈ 水位 ' + pct + '%' + (compacted ? ' · 检测到 compaction' : '') + ';' + _waterPlanHint + ')', '',
          '## 目标', ...notesLines, '',
          '## 已试方案与失败原因', ...(failLines.length ? failLines : ['(最近日志未记录明显失败项)']), '',
          '## 进度与下一步', ...dedupe([...logLines.slice(-6), ...refDigest]),
        ]).join(NL).slice(0, 4000)
        // ★v4 批次 E-4（2026-10-24）：水位骨架**优先写进事件的 checkpoints**（kind='water'），
        //   不再只产出「四段骨架账本」—— 那是「最新账本」的主要污染源（INJECTION-PLAN §3.1 #4）。
        //   ★为什么保留账本兜底：事件不存在（未迁移的老工作区 / 刚建的会话）时，骨架账本仍是
        //     接续材料的最后保障（I4 绝不阻塞接续）。⇒ 事件优先、账本兜底，两者不互斥。
        if (rt.disposed) return
        try {
          const _evStore = path.join(p.handoffDir, V4_EVENT_STORE_FILENAME)
          const _evL = await eventStorePre.list(_evStore, { all: true })
          const _evs = (_evL && Array.isArray(_evL.events)) ? _evL.events : []
          const _target = pickCarryEventPre(_evs.map((e) => Object.assign({}, e, { checkpoints: new Array(Math.max(0, Number(e.checkpointCount) || 0)) })))
          if (_target && sid && !rt.disposed) {
            const edge = compacted ? 'compact:' + sig.compactionSeq : overflowed ? 'overflow:' + sig.overflow.seq : 'water-band:' + waterLevelBand
            const receipt = await eventStorePre.append(_evStore, _target.id, {
              checkpoint: {
                at: Date.now(), kind: 'water',
                text: '水位 ' + pct + '%' + (compacted ? ' · 检测到 compaction' : '') + '（系统自动检查点；' + _waterPlanHint + '）',
                sourceRef: 'auto:water',
                idemKey: 'water:' + encodeURIComponent(sid) + ':' + edge,
              },
            })
            materialWritten = receipt?.ok === true && (receipt.appended > 0 || receipt.replayed === true)
            if (materialWritten) diag('water level checkpoint committed to event ' + _target.id)
          }
        } catch (eWaterEv) { /* fail-soft：事件不可用 ⇒ 走账本兜底，绝不阻塞 */ }
        // Memory V2: write timestamp skeleton ledger only when user explicitly enabled waterLevelAutoHandoff===true in config
        // (default DEFAULT_CONFIG has it false; non-explicit fallback never creates timestamp files in event_views modes).
        const _allowWaterLedger = this.config.waterLevelAutoHandoff === true && String(this.config.projectionMode || 'event_views') === 'legacy_files'
        const r = (materialWritten || rt.disposed || !_allowWaterLedger) ? null : await this.writeHandoffLedger(p.projectDir, skeleton)
        if (r && r.ok) {
          materialWritten = true
          rtOwn.state.latestHandoffText = await this.readTextSafe(r.path)
          rtOwn.state.loadedAt = Date.now()
          diag('water level auto-handoff written: ' + r.path)
        } else if (r && r.gate === 'criteria' && !rt.disposed) {
          // A6 预授权默认值（用户可覆盖）：水位骨架的硬判据失败策略 = **照写 + 警示行**。
          // 理由：骨架存在的意义是"保证接续材料存在"（I4 绝不阻塞接续）；素材为空时骨架天然
          // 可能不满足 H2/S2/S3，硬拒会让**即将被压缩的会话失去最后的交接材料**。
          // 但"照写"不等于"静默"，也**不等于可以跳过共同保护**：这里只跳过**判据门**
          // （可选质量门），丢卡/用户区/重复 id 三条保护仍会跑（ROUND3 §3.7 第 4 条）。
          diag('water level auto-handoff skipped criteria gate: ' + String(r.error || '').slice(0, 200))
          const warned = '> [降级] 本骨架由水位触发自动写入，未通过判据门（素材不足）。'
            + '请下一个窗口优先用 memory_note(kind=plan) 重写白板全貌，并补一篇合格账本。\n\n'
            + skeleton
          const r2 = await this.writeHandoffLedger(p.projectDir, warned, { skipCriteria: true })
          if (r2 && r2.ok) {
            materialWritten = true
            rtOwn.state.latestHandoffText = await this.readTextSafe(r2.path)
            rtOwn.state.loadedAt = Date.now()
            diag('water level auto-handoff written (degraded, criteria skipped): ' + r2.path)
          } else {
            diag('water level auto-handoff degraded write failed: ' + String((r2 && r2.error) || 'unknown').slice(0, 200))
          }
        } else if (r && r.gate === 'mutation') {
          // 保护门拒绝 = 真丢了东西 ⇒ **绝不绕过**（A6 只覆盖判据门）。留痕并放弃本次写入。
          diag('water level auto-handoff REJECTED by mutation gate (not bypassed): ' + String(r.error || '').slice(0, 200))
        }
      }
    } catch (e) { diag('checkWaterLevel error: ' + (e && e.message)) }
    finally {
      if (materialRuntime) {
        materialRuntime.waterLevelAutoHandoffInFlight = false
        if (materialWritten) {
          materialRuntime.waterLevelAutoHandoffDone = true
          materialRuntime.waterLevelAutoHandoffFailedAt = 0
        } else {
          materialRuntime.waterLevelAutoHandoffFailedAt = Date.now()
          diag('water level auto-handoff did not commit')
        }
      }
    }
    return measuredRuntime?.state.waterLevelSample === sample && !measuredRuntime?.disposed ? sample : undefined
  }
