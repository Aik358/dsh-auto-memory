/**
 * P2a legacy-compat/ritual.js —— 旧刷新仪式（continueDeliveryMode=legacy_ritual 回滚档专用）。
 *
 * 仅由 lib/compat-loader.js 的白名单字面量动态 import 加载；严禁 import 回 lib/index.js。
 * 依赖注入：DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS / DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS / diag
 * 由 index.js 门面注入（保证与 DEFAULT_CONFIG 单一真源一致）。
 */
import { randomUUID } from 'node:crypto'
import { continuationProbePre, continuationRitualEndPre, sessionTailPre } from '../continuation.js'

/** 同步纯函数：不依赖 engine 实例与模块级私有状态，可直接调用。 */
export function refreshRitualPrompt(retryHint) {
    return [
      // ★v4 批次 E-1（2026-10-24）：加**第 0 步「先读回我的 eventId」**。
      //   为什么必须加：v4 铭文已要求模型「开工先判任务归属」，但旧会话如果不把自己的 eventId
      //   交给新会话，新会话只能 create ⇒ **同一任务变成第二个事件**，旧事件永远停在 active
      //   （INJECTION-PLAN §3.0 的硬结论：不这样改就不能上事件）。
      //   判据取「事件存在性」（eventCarriesMaterialPre）：有 active 事件或有检查点的事件才算数。
      '[接续前刷新仪式] 即将把本会话交接给新会话。请在本轮内只做下面三件事,不要执行其他操作、不要推进任务:',
      '0. ★【先确认事件归属】调用 memory_recall(scope="events", query="") 枚举本工作区的全部事件（**query 传空串** —— 空串即"列出全部"，按 active→paused→closed、再按最近更新排序，一次拿全）。从中认领本会话正在做的那件事，记下它的 eventId —— 第 2 步的账本必须写上这个 eventId。若枚举结果里**确实没有**对应事件，才在第 2 步之后补一次 memory_event(action="create", name=<一句话事件名>, summary=<一段话总览>)，并把新 eventId 写进账本。\n★**不要用关键词去猜**：猜不中会反复换词，把本轮预算吃光（实测最多猜 6 次就超时）；而且猜中时只返回 1 条，反而遮蔽了其余事件 —— 「猜中」比「猜不中」更危险（静默挑错）。\n★**若这一次枚举调用本身失败或超时，重发同一个调用**（query="" 原样重发）即可；**不要改关键词、不要改用别的检索方式**。\n★**不要跳过这一步**（跳过会导致同一件事在新会话被建成第二个事件）。',
      // ★★T6（2026-10-29 · 根因修复）：第 1 步从「重写完整全貌」改为「只写增量摘要」。
      //   缺陷：旧文案要求模型把整份白板**重新生成一遍** ⇒ 输出量 O(白板长度)。
      //     实测本机白板 6,994 字符；6 tok/s 下光生成就 >19 分钟，叠加两轮工具调用必然超时
      //     （实测报 `✗ refresh ritual failed: timeout`，120 秒与 240 秒都不够）。
      //   修法：白板正文交给 plan-render.js 从事件库渲染（`fromEvents=true`，模型侧 0 字符输出），
      //     模型只需用 memory_event(action=set) 写**四段增量摘要**（每段 ≤5 行）。
      //   ⇒ 输出量与白板长度彻底解耦（白板 7KB 还是 70KB，模型都只写几百字）。
      //   ★前置：T5 已修（白板节标题不再冒充账本「任务状态」段），fromEvents 不再被 sections 污染。
      //   ★CAS 注意（必须先读 revision）：plan-store 的 CAS 判据是
      //     (current || expectedRevision !== undefined) && expectedRevision !== planRevisionPre(current)
      //     ⇒ 白板**已存在**且未传 expectedRevision 时恒判冲突（实测返回 plan-version-conflict）。
      //     所以第 1b 步必须先 memory_read(kind=plan) 拿 revision 再写，顺序不能省。
      //   ★★步骤 1 与 1b 顺序不可颠倒（否则渲染取到**旧** sections，白板刷了等于没刷）：
      //     a) 先写增量摘要 → b) 再渲染白板。旧文案把写与渲染合成一步，所以没有这个坑；
      //     拆成两步后，agent 只要图省事颠倒顺序就会静默刷出过期白板。
      '1. **只写增量摘要**（不要写整份白板）：memory_event(action=set, eventId=<第0步的 id>, sections={goal,doing,deadend,next})，每段 ≤5 行、只写**当前态**（不写历史、不写流水）；',
      '1b. **再渲染白板**：先 memory_read(kind=plan) 取 revision（白板已存在时不带 revision 会被 CAS 拒写），再调用 memory_note(kind=plan, fromEvents=true, expectedRevision=所读revision) —— **白板正文不要手写**，由事件库渲染，你输出零字节正文；',
      '2. 调用 memory_note(kind=handoff, content=<四段式交接账本:## 任务状态 / ## 目标 / ## 已试方案与失败原因 / ## 进度与下一步,每段≤5行,下一步必须是可以直接执行的第一步,带文件路径或命令；**账本首行必须写 eventId=<第0步拿到的事件 id>**，它是新会话认领这件事的唯一凭据>) 写一篇新账本。',
      '完成后只回复一句「已刷新」,不要再调用其他工具。',
      // ★重试时把上一轮的失败原因告诉模型：不说的话它会从头再做一遍，
      //   而账本是 append-only —— 重复写会留下第二篇同内容账本，反而污染交接材料。
      retryHint
        ? '★【第 2 次尝试】上一轮没有完成（' + retryHint + '）。请**只补齐尚未完成的部分**：事件四段已写过的不重写、白板已渲染的不重渲、账本已落盘的不再写第二篇；若已全部完成，直接回复「已刷新」。'
        : '',
    ].filter(Boolean).join(String.fromCharCode(10))
  }

/** 实例工厂：每次 create(deps) 返回独立绑定的函数集，不跨会话共享闭包状态。 */
export function create(deps = {}) {
  const {
    DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS = 600,
    DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS = 120,
    diag = () => {},
    continuationProbePre: probeImpl = continuationProbePre,
  } = deps || {}

  async function hostRefreshRitual(oldSid) {
      const sid = String(oldSid || '')
      if (!sid) return { ok: false, reason: 'no-old-session' }
      if (this.config.autoContinueRefreshRitual === false) return { ok: false, reason: 'disabled' }
      const st = this._autoContState || (this._autoContState = {})
      let sc = this._sessionController
      if (!sc) { try { sc = this._ctxRef?.get?.('sessionController') } catch (e) {} }
      // ★2026-11-08（DSH 0.2.2-rc.1）：`sessionController.inspect()` **已被官方移除**（拆成
      //   events / page / state）。此处只要求「能把仪式发出去」(prompt) + 「能读回事件尾」
      //   （inspect 或 events 或 page 任一）——后者由 sessionTailPre 在运行时按能力选择，
      //   绝不再把某一种具体方法名当成宿主的必需契约（那是把上游实现细节焊进我们的判据）。
      //   两者都缺时才降级到材料指纹（见下方 canReadTail），**不再返回失败**：仪式不该让接续失败。
      if (!sc || typeof sc.prompt !== 'function') return { ok: false, reason: 'no-session-controller' }
      const canReadTail = typeof sc.inspect === 'function' || typeof sc.events === 'function' || typeof sc.page === 'function'
      // ★2026-12-19（用户裁定 · 慢速本地模型）：刷新仪式总超时上限 900s→**14400s**、单次 probe 300s→**3600s**；
      //   默认 240→**600**（probe 60→**120**）。慢速本地模型跑完四步刷新仪式（认领/四段/白板/账本）常要十几分钟。
      //   口径不变：**越界回落默认**（不是夹到边界），非数值同样回落；用户已保存的合法值优先。
      //   ★★区间必须**字面量内联**（15 / 14400）：本方法会被多个套件用 new Function 抽出单独求值，
      //     那里没有模块级绑定 —— 引用 AUTO_CONTINUE_*_MAX_SECONDS 会当场 ReferenceError，整段仪式静默失效
      //     （实测：ritual-retry / autocont-host 全部用例变成 `{}`）。
      //     字面量与模块级常量的一致性由 smoke-test-timeout-settings-parity 逐值对拍，不靠人眼。
      const sec = Number(this.config.autoContinueRefreshTimeoutSeconds)
      const timeoutMs = (sec >= 15 && sec <= 14400 ? sec : DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS) * 1000
      const deadline = Date.now() + timeoutMs
      // ★v3.3.14：单次 probe 上限改为可配置（原 Math.min(30000, ...) 写死）。
      //   仍然与剩余预算取 min ⇒ 抬高它不会突破总超时；下限 1ms 防负数。
      const probeSec = Number(this.config.autoContinueProbeTimeoutSeconds)
      //   ★同一条纪律：区间字面量内联（10 / 3600），不得引用模块级常量。
      const probeCapMs = (probeSec >= 10 && probeSec <= 3600 ? probeSec : DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS) * 1000
      const probe = (fn) => probeImpl(fn, Math.min(probeCapMs, Math.max(1, deadline - Date.now())))
      // ★#524（2026-11-03）：接续仪式改为**有界重试**。
      //   缺陷：原实现一次 prompt 定生死 —— turn 报 failed/aborted 或轮询超时即 return ok:false，
      //   调用方见 !ok 直接 throw，**整个接续流程中断**，用户只在原会话被压缩，且不知道发生过什么。
      //   而仪式是 4 步串联（0 认领 / 1 四段 / 1b 白板 / 2 账本），任一环失手都要从头再来。
      //   修法：同一条 prompt 最多发 maxAttempts 次（默认 2，可用 autoContinueRefreshAttempts 调），
      //   **共享同一个 deadline**（总预算不翻倍），每次重取 baseSeq 与新 reqId ——
      //   不重取的话 continuationRitualEndPre 会拿旧 reqId 去匹配上一轮的事件，立刻误判结束。
      const cancelled = () => st.active?.sessionId === sid && st.active.cancelRequested
      let attemptsMade = 0
      let lastReason = 'unknown'
      try {
        const maxAttempts = Math.max(1, Math.min(3, Number(this.config.autoContinueRefreshAttempts) || 2))
        // ★#522 第三子项（2026-11-07）：把「正在尝试 N/M」**实时**透出给前端。
        //   ★为什么不能只靠返回值里的 attemptsMade：那个值在**函数返回时**才确定，
        //     而前端是在仪式**进行中**轮询的（executing=true 期间）⇒ 返回前永远是旧值。
        //     所以必须在这里（进循环前后）就把当前进度写进 st。
        //   ★口径：ritualTry = 当前正在进行的第几次（1 基）；ritualMax = 本轮最多几次。
        //     两者都只在 executing 期间有意义，仪式结束在 autoContinueState 里按 executing 收窄。
        st.ritualMax = maxAttempts
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (cancelled()) return { ok: false, reason: 'cancelled', attempts: attemptsMade }
          if (Date.now() >= deadline) { lastReason = 'timeout'; break }
          attemptsMade = attempt
          // ★#522：实时更新「正在尝试第几次」（前端轮询读它，见 autoContinueState）。
          st.ritualTry = attempt
          const before = await probe(() => this.handoffMaterialStamp(sid))
          // ★2026-11-08：三条读法等价（inspect / events / page），由 sessionTailPre 运行时选择。
          //   读不出来（旧 host 三条全无 / 单条抛错 / probe 超时）⇒ initial=null ⇒ 走**材料指纹兜底**，
          //   而不是让整条接续失败（旧实现正是在这里恒失败：0.2.2-rc.1 无 inspect 却把它当必需）。
          //   ★readTail 自带 try/catch：一次读失败不等于会话不存在，也不该中断仪式（更不该中断接续）。
          //   ★probe 的 signal 必须**透传**下去：宿主侧 inspect/events 都接收取消信号，
          //     不透传的话 probe 超时只是我们不等了，宿主那次读却会一直挂着（夹具也会因此看不到 signal）。
          const readTail = async (signal) => {
            try { return await sessionTailPre(sc, sid, signal) } catch (e) { return null }
          }
          const initial = canReadTail ? await probe((signal) => readTail(signal)) : null
          if (cancelled()) return { ok: false, reason: 'cancelled', attempts: attemptsMade }
          if (initial?.meta?.id && initial.meta.id !== sid) throw new Error('ritual inspection source mismatch')
          const baseSeq = ((initial && initial.events) || []).reduce((seq, ev) => Math.max(seq, Number(ev.seq) || 0), -1)
          const reqId = typeof randomUUID === 'function' ? randomUUID() : 'dam-r-' + Date.now() + '-' + Math.random().toString(36).slice(2)
          await probe((signal) => sc.prompt({ sessionId: sid, requestId: reqId, content: [{ type: 'text', text: this.refreshRitualPrompt(attempt > 1 ? lastReason : null) }], mode: 'queue' }, signal))
          st.ritualForSid = sid
          st.ritualAt = Date.now()
          let ending = null
          let stampSeen = false
          while (Date.now() < deadline) {
            const pollMs = Number(this._ritualPollMs) > 0 ? Number(this._ritualPollMs) : 2500
            await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))))
            if (cancelled()) return { ok: false, reason: 'cancelled', attempts: attemptsMade }
            if (Date.now() >= deadline) break
            const snap = initial ? await probe((signal) => readTail(signal)) : null
            if (snap) {
              if (snap.meta?.id && snap.meta.id !== sid) throw new Error('ritual inspection source mismatch')
              const endKind = continuationRitualEndPre(snap.events, reqId, baseSeq)
              if (!endKind) continue
              ending = endKind
              break
            }
            // ★降级判据（事件尾读不到）：材料指纹变了就算「想过办法」，但 waited 降级成
            //   stamp-fallback，让弱点在 result/lastOk/diag 里可见（v3.2.6 之前的语义；
            //   `docs/internal/ACCEPT-35-LIVE.md` 判据 3 要求这个弱点必须可见）。
            const cur = await probe(() => this.handoffMaterialStamp(sid))
            if (cur && cur !== before) { stampSeen = true; break }
          }
          if (stampSeen) return { ok: true, waited: 'stamp-fallback', attempts: attemptsMade }
          // 用户/宿主主动中断 ⇒ 重发只会再被中断一次，且可能覆盖用户的手动操作，直接返回。
          if (ending === 'aborted') return { ok: false, reason: 'ritual-aborted', attempts: attemptsMade }
          if (ending === 'completed') {
            // ★turn「正常结束」≠「事情做完」：模型可能只回一句「已刷新」而一个字节没写。
            //   原实现把这种判成 ok:true（waited='turn-ended'），是**假成功** ——
            //   交接材料是空的，新会话照样接不上。这里用材料指纹复核，没变就走重试。
            const cur = await probe(() => this.handoffMaterialStamp(sid))
            if (cur && cur !== before) return { ok: true, waited: 'updated', attempts: attemptsMade }
            lastReason = 'no-material'
          } else {
            lastReason = ending ? 'ritual-' + ending : 'timeout'
          }
          if (attempt < maxAttempts && Date.now() < deadline) {
            diag('auto-continue: refresh ritual attempt ' + attempt + '/' + maxAttempts + ' 未完成（' + lastReason + '），重试')
            continue
          }
          break
        }
        // 两次都「turn 结束但材料没动」⇒ 不再重试，但仍返回 ok:true（保持原语义，不阻断接续），
        // 用 partial 标记让调用方与日志能看出这是一次空交接。
        if (lastReason === 'no-material') return { ok: true, waited: 'turn-ended', attempts: attemptsMade, partial: true }
        return { ok: false, reason: lastReason, attempts: attemptsMade }
      } catch (e) {
        diag('host refresh ritual failed: ' + ((e && e.message) || e))
        // ★2026-11-08：超时类错误统一归到 'timeout'（原样返回的 `'continuation probe timed out'`
        //   与另一条路径的 `'timeout'` 是两个字符串，前端/日志无法当同一类失败统计）。
        const msg = String((e && e.message) || e)
        const timedOut = Date.now() >= deadline || /timed out|timeout/i.test(msg)
        return { ok: false, reason: timedOut ? 'timeout' : msg, attempts: attemptsMade }
      }
    }

  return Object.freeze({ hostRefreshRitual, refreshRitualPrompt })
}
