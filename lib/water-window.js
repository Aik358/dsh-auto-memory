/** 上下文窗口解析(2.2.4,2026-09-08)。
 *
 * 背景:水位 = 当前上下文占用 / 模型窗口。占用取官方 tokenMeter(与聊天框 context ring 同源),
 * 窗口此前有三条来源:手动覆盖 > 官方 request/context 的 contextWindow > settings.yaml 解析 > fallback。
 * 实测发现两条路同时失效,导致窗口恒为 fallback 131072(真实模型 1M),水位被算成 150%+:
 *   1) 官方 request/context 只在会话早期追加(本会话 2999 个事件里仅 2 条),而旧代码只扫最近 256 条 → 永远扫不到;
 *   2) settings.yaml 的 llm-deepseek 段是 flow 风格 YAML(`{ models: [ { id: x, contextWindow: 1000000, ... } ] }`),
 *      旧解析器只认 block 风格(`- id: x` + 行尾纯数字),整段解析不出来。
 *
 * 本模块把「settings.yaml → 模型窗口映射」与「按 provider/model 选窗口」抽成纯函数,便于 smoke 覆盖。
 */

/**
 * 从 settings.yaml 文本解析 `模型 id → contextWindow` 映射。
 * 同时支持 block 风格(llm-pi-ai 那种 `- id: x` / `contextWindow: N`)与 flow 风格(llm-deepseek 那种 `id: x,` / `contextWindow: N,`)。
 * @param {string} text - settings.yaml 原文。
 * @returns {{byRoute:Record<string,number>,byModel:Record<string,number>}} byRoute 键为 provider/id,byModel 键为 id。
 */
export function parseModelWindowsPre(text) {
  const byRoute = Object.create(null)
  const byModel = Object.create(null)
  if (typeof text !== 'string') return { byRoute, byModel }
  const keys = []
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd()
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const field = line.trimStart().replace(/^[-{]\s*/, '')
    const id = field.match(/^id:\s*([A-Za-z0-9._:/-]+)\s*(?:,\s*|$)/)
    if (/^id:/.test(field)) {
      current = null
      while (keys.length && keys.at(-1).indent >= indent
        && !(keys.at(-1).key === 'models' && /^-\s/.test(line.trimStart()) && keys.at(-1).indent === indent)) keys.pop()
      if (!id) continue
      const modelsAt = keys.findLastIndex((entry) => entry.key === 'models')
      const providersAt = keys.findLastIndex((entry) => entry.key === 'providers')
      const legacyAt = keys.findLastIndex((entry) => entry.key === 'llm')
      const owner = providersAt >= 0 ? providersAt : legacyAt
      const provider = owner >= 0 && modelsAt > owner + 1 ? keys[owner + 1].key : ''
      current = { id: id[1], provider, indent }
      if (!Object.hasOwn(byModel, current.id)) byModel[current.id] = 0
    }
    const width = field.match(/(?:^|,\s*)contextWindow:\s*(\d+)\s*(?:[,}]|$)/)
    if (width && current && indent >= current.indent) {
      const value = Number(width[1])
      if (!Number.isSafeInteger(value) || value <= 0) continue
      if (!byModel[current.id]) byModel[current.id] = value
      if (current.provider) {
        const route = current.provider + '/' + current.id
        if (!Object.hasOwn(byRoute, route)) byRoute[route] = value
        else if (byRoute[route] !== value) byRoute[route] = 0
      }
      current = null
    }
    const key = line.match(/^\s*(?:["']([A-Za-z0-9_.-]+)["']|([A-Za-z0-9_.-]+)):\s*(?:[{[]\s*)?$/)
    if (key || (current && indent < current.indent)) {
      while (keys.length && keys.at(-1).indent >= indent) keys.pop()
      current = null
      if (key) keys.push({ key: key[1] || key[2], indent })
    }
  }
  return { byRoute, byModel }
}

/**
 * 按 provider/model 选窗口:先精确匹配 provider/model,再按 model 名全局兜底。
 * @param {{byRoute:Record<string,number>,byModel:Record<string,number>}} windows - parseModelWindowsPre 结果。
 * @param {string} provider - 路由 provider(可空)。
 * @param {string} model - 模型 id。
 * @returns {number} 窗口 token 数;未命中返回 0。
 */
export function pickWindowPre(windows, provider, model, exactOnly = false) {
  if (!windows || !model) return 0
  const byRoute = windows.byRoute || {}
  const byModel = windows.byModel || {}
  const exact = byRoute[(provider || '') + '/' + model]
  if (Number.isFinite(exact) && exact > 0) return exact
  if (exactOnly) return 0
  const direct = byModel[model]
  if (Number.isFinite(direct) && direct > 0) return direct
  // 后缀兜底:路由 id 可能带 provider 前缀或版本后缀差异
  for (const route of Object.keys(byRoute)) {
    if (route.endsWith('/' + model) && byRoute[route] > 0) return byRoute[route]
  }
  for (const id of Object.keys(byModel)) {
    if (id.endsWith('-' + model) && byModel[id] > 0) return byModel[id]
  }
  return 0
}

/** Track the latest contiguous provider/model segment. Old context records without
 * a route can follow their preceding header. A provider-less header is a new,
 * unverified segment and cannot inherit the preceding provider's measurements. */
function sessionModelSpanPre(events, floor = 0) {
  let first = floor
  let info = { provider: '', model: '', contextWindow: 0, maxTokens: 0 }
  for (let i = floor; i < events.length; i++) {
    const ev = events[i]
    if (ev?.type !== 'request/header' && ev?.type !== 'request/context') continue
    const data = ev.data || {}
    const config = data.header?.config || data.config || {}
    const model = String(config.model || data.model || '')
    const provider = String(config.provider || data.provider || '')
    if (model) {
      const routedProvider = provider || (ev.type === 'request/context' && model === info.model ? info.provider : '')
      if (routedProvider !== info.provider || model !== info.model) {
        first = i
        info = { provider: routedProvider, model, contextWindow: 0, maxTokens: 0 }
      }
    } else if (ev.type === 'request/header' && provider && provider !== info.provider) {
      first = i
      info = { provider, model: '', contextWindow: 0, maxTokens: 0 }
    } else if ((provider && provider !== info.provider) || (ev.type === 'request/header' && info.model)) {
      continue
    }
    const width = Number(data.contextWindow)
    const reserve = Number(config.maxTokens)
    if (Number.isSafeInteger(width) && width > 0) info.contextWindow = width
    if (config.maxTokens != null && Number.isSafeInteger(reserve) && reserve >= 0) info.maxTokens = reserve
  }
  return { first, info }
}

export function findSessionModelPre(events, maxScan = 0) {
  const list = Array.isArray(events) ? events : []
  const floor = maxScan > 0 ? Math.max(0, list.length - maxScan) : 0
  return sessionModelSpanPre(list, floor).info
}

/** Find the most recent replacement committed by a completed compaction. Old
 * id-less summaries are the marker available in legacy session logs. */
function lastCommittedCompactionPre(events) {
  const endings = new Map()
  const summaries = new Map()
  const replacements = new Map()
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    const data = ev?.data
    const id = data?.compactionId
    const sourceId = data?.source?.compactionId
    if (ev?.type === 'compaction/end' && id && !endings.has(id)) {
      endings.set(id, data.error == null ? i : -1)
    } else if (ev?.type === 'user/message' && ev.surfaceOp?.op === 'replace' && sourceId
      && Array.isArray(ev.sourceEventSeqs) && !replacements.has(sourceId)) {
      replacements.set(sourceId, ev.sourceEventSeqs)
    } else if (ev?.type === 'compaction/summary') {
      if (!id) return { seq: Number(ev.seq) || 0, first: i, end: i }
      const end = endings.get(id)
      if (end > i && replacements.get(id)?.includes(ev.seq)) summaries.set(id, { seq: Number(ev.seq) || 0, first: i, end })
    }
    if (ev?.type === 'compaction/start' && summaries.has(id)) return summaries.get(id)
  }
  return { seq: 0, first: -1, end: -1 }
}

function readOverflowPre(failure) {
  const code = String(failure?.code || '').toUpperCase()
  if (/QUOTA|BALANCE|AUTH|CREDENTIAL|RATE_LIMIT/.test(code) || [401, 403, 429].includes(Number(failure?.status))) return null
  const message = String(failure?.message || '')
  const window = message.match(/maximum context length is\s+([\d,]+)\s+tokens/i)
  const normalizedOverflow = code === 'CONTEXT_WINDOW_EXCEEDED' || code === 'CONTEXT_LENGTH_EXCEEDED'
  if (!normalizedOverflow && !window) return null
  const tokenCount = (match) => {
    const text = match?.[1] || ''
    const n = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) ? Number(text.replace(/,/g, '')) : 0
    return Number.isSafeInteger(n) && n > 0 ? n : 0
  }
  const requestedTokens = tokenCount(message.match(/you requested\s+([\d,]+)\s+tokens/i))
  const messageTokens = tokenCount(message.match(/\(([\d,]+)\s+in the messages/i))
  const completionTokens = tokenCount(message.match(/([\d,]+)\s+in the completion\)/i))
  const bound = tokenCount(window)
  const valid = bound && requestedTokens > bound
    && (!(messageTokens && completionTokens) || messageTokens + completionTokens === requestedTokens)
  if (!normalizedOverflow && !valid) return null
  return { windowTokens: valid ? bound : 0, requestedTokens, messageTokens, completionTokens, code: 'CONTEXT_WINDOW_EXCEEDED' }
}

/** Session water uses scoped and committed evidence. The original summary marker
 * remains available to existing delivery-cadence consumers. */
export function scanPressureSignalsPre(events, { currentRouteOnly = false, inheritedEventCount = 0 } = {}) {
  const out = { reservedTokens: 0, overflow: null, compactionSeq: 0 }
  if (!Array.isArray(events) || !events.length) return out
  const span = sessionModelSpanPre(events)
  out.reservedTokens = span.info.maxTokens
  let start = 0
  if (currentRouteOnly) {
    const compacted = lastCommittedCompactionPre(events)
    const ownedStart = Math.max(span.first, inheritedEventCount)
    if (compacted.first >= ownedStart) out.compactionSeq = compacted.seq
    start = Math.max(ownedStart, compacted.end + 1)
  }
  for (let i = events.length - 1; i >= start; i--) {
    const ev = events[i]
    if (!currentRouteOnly && !out.compactionSeq && ev?.type === 'compaction/summary') out.compactionSeq = Number(ev.seq) || 0
    if (out.overflow || ev?.type !== 'assistant/attempt' || !Array.isArray(ev.data?.stream)) continue
    for (const item of ev.data.stream) {
      if (item?.chunk?.type !== 'finish') continue
      const failure = item.chunk.reason?.failure
      const overflow = readOverflowPre(failure)
      if (overflow) { out.overflow = { seq: Number(ev.seq) || 0, ...overflow }; break }
      if (currentRouteOnly && Number(failure?.status) === 400 && /\b(?:context|input|prompt|tokens?)\b/i.test(String(failure.message || ''))) {
        out.unverifiedPressureSeq ??= Number(ev.seq) || 0
      }
    }
    if (currentRouteOnly && out.overflow) break
  }
  return out
}

/**
 * 从会话事件里取最近一条 request/context 的 contextWindow(路由权威值)。
 * 不限制扫描窗口:该事件只在请求头部变化时追加,长会话里往往只存在于开头。
 * @param {object[]} events - 会话事件数组。
 * @param {number} maxScan - 最多向前扫多少条(默认全部;设小值可限制开销)。
 * @returns {number} contextWindow;未找到返回 0。
 */
export function findOfficialContextWindowPre(events, maxScan = 0) {
  if (!Array.isArray(events) || !events.length) return 0
  const floor = maxScan > 0 ? Math.max(0, events.length - maxScan) : 0
  for (let i = events.length - 1; i >= floor; i--) {
    const ev = events[i]
    if (ev && ev.type === 'request/context') {
      const cw = Number(ev && ev.data && ev.data.contextWindow)
      return Number.isFinite(cw) && cw > 0 ? cw : 0
    }
  }
  return 0
}

/**
 * 判断「会话模型扫描结果」缓存可否复用(2026-09-14)。
 *
 * checkWaterLevel 把事件扫描结果按会话缓存 5 分钟,但**空结果也被一并缓存**:
 *   `if (cached && cached.sid === sid && now - cached.at < 300000 && cached.info) { 复用 }`
 * `cached.info` 恒为对象(即使内容为空) ⇒ 空结果照样命中,并被锁死 5 分钟。
 *
 * 而 `request/header` / `request/context` 是**发起请求时**才追加的事件 —— 实测同一轮内
 * `turn/start`(seq=4) → `request/context`(seq=13) 仅相隔 58ms,而首轮 `agent/pre-step`
 * 的测量早于这两条(step/start 在 request/context 之前约 21ms)。所以首次扫描必然扫不到
 * `request/context`:只能从 `request/header` 拿到 provider/model,`contextWindow` 为 0。
 * 该结果随后被锁死 5 分钟,这 5 分钟里 `official-context`(路由权威口径)始终不可用,
 * 窗口只能靠 settings.yaml 查表;若该模型在 settings.yaml 里查不到(新模型 / 切到未配置的
 * provider),窗口即退化为 fallback 131072,水位被系统性放大。
 *
 * 复用规则:
 *  - **非空**(contextWindow > 0):TTL 内直接复用 —— `request/context` 只在会话开头追加、值稳定,
 *    且扫描是 O(n),长会话理应避免重复全量扫描。
 *  - **空**:仅在**事件数未增长**时复用 —— 事件数增长意味着可能有新事件写入,值得重扫一次;
 *    未增长则复用,不为每个 pre-step 付出一次 O(n) 扫描。
 *
 * 兼容性:`cached.events` 为本次新增字段,旧缓存对象取到 undefined ⇒ 与 eventsLen 不相等 ⇒
 * 不复用、走重扫 —— 安全降级。
 *
 * ★issue#349(2026-10-13):**模型身份同样参与复用判定**。旧实现只比 sid + TTL,
 * 而同会话切换模型(或改预留输出额度)后 `cached.info` 仍是**旧模型**的
 * {provider, model, contextWindow, maxTokens} —— 于是:
 *   ① 旧模型是大窗口、新模型是小窗口时,窗口被高估(水位虚低、不触发接续);
 *   ② 同模型改预留(maxTokens)时,硬墙判据 `estTokens + reserve > triggerWin` 用错预留;
 * 两者都会持续 TTL(5 分钟)甚至更久 —— 只要事件数不涨,空结果分支就永远命中。
 * 修法:调用点把**当前事件实时算出的模型签名**显式传入;签名与缓存时的签名不一致即失效。
 *
 * @param {{sid:string, at:number, info:object, events:number, modelSig?:string}|null|undefined} cached - 上次缓存(cached.events = 扫描时的事件数;cached.modelSig = 写入时的模型签名)。
 * @param {string} sid - 当前会话 id。
 * @param {number} eventsLen - 当前事件数组长度。
 * @param {number} now - 当前时间戳(ms)。
 * @param {number} [ttlMs=300000] - 缓存有效期。
 * @param {string} [modelSig] - **当前**事件实时算出的模型签名(sessionModelSigPre 的结果)。
 *   显式传入 `undefined`(老调用点/老缓存)**保持旧语义** —— 只比 sid/TTL/eventsLen,不做模型比对;
 *   传入任何字符串则必须与 `cached.modelSig` **逐字相等**才可复用;缓存缺 `modelSig` 字段
 *   (旧缓存对象)一律不复用,安全降级为重扫(与本函数既有的 `cached.events` 兼容策略一致)。
 * @returns {boolean} true 表示可复用 cached.info。
 */
export function reusableWindowCachePre(cached, sid, eventsLen, now, ttlMs = 300000, modelSig = undefined) {
  if (!cached || !sid) return false
  if (cached.sid !== sid) return false
  if (!(now - Number(cached.at || 0) < ttlMs)) return false
  const info = cached.info
  if (!info) return false
  if (modelSig !== undefined) {
    const cachedSig = cached.modelSig === undefined ? null : String(cached.modelSig)
    if (cachedSig === null || cachedSig !== String(modelSig)) return false
  }
  if (Number(info.contextWindow) > 0) return true
  return Number(cached.events) === Number(eventsLen)
}

/**
 * ★issue#349:把「会话真实模型身份」压成一个**确定性签名**,供 `reusableWindowCachePre` 比对。
 *
 * 覆盖 4 个字段,**任一变化签名即变**:provider / model / contextWindow / maxTokens。
 *  - provider、model:模型切换;
 *  - contextWindow:同一模型的路由声明窗口变化(换 provider 端点/改配置);
 *  - maxTokens:预留输出预算变化 —— 硬墙判据 `estTokens + reserve > triggerWin` 直接用它,
 *    而 `scanPressureSignalsPre().reservedTokens` 是它的兜底,故这一项也必须参与失效。
 *
 * 归一化:字符串 trim 后原样;数值取 0 表示「未知」(与 findSessionModelPre 的 0 语义一致,
 * 避免 `undefined`/`0`/`'0'` 三种写法产生三个不同签名而误判为「模型变了」)。
 * 编码用 `JSON.stringify([...])` 而**不是**分隔符拼接:字段内容若含分隔符,拼接会产生跨字段
 * 碰撞(如 provider=`a\u0000b`+model=`c` 与 provider=`a`+model=`b\u0000c` 拼出同一串)。
 * JSON 转义保证数组→字符串是单射,签名才能作为「模型身份」的判等依据。
 *
 * 纯函数、无副作用、无隐式状态:签名由**调用点**从当前事件显式算出后传入,便于测试注入与负路径构造。
 *
 * @param {{provider?:string, model?:string, contextWindow?:number, maxTokens?:number}|null|undefined} info - findSessionModelPre 的结果。
 * @returns {string} 稳定签名;入参非对象时返回空串(仍是一个确定的签名,不会误等于任意真实模型)。
 */
export function sessionModelSigPre(info) {
  if (!info || typeof info !== 'object') return ''
  const s = (v) => String(v == null ? '' : v).trim()
  const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? String(x) : '0' }
  return JSON.stringify([s(info.provider), s(info.model), n(info.contextWindow), n(info.maxTokens)])
}

/**
 * 判断是否具备「按水位比例触发自动接续」的资格(2026-09-14)。
 *
 * 背景:窗口来源优先级为 手动覆盖 > 官方 request/context > settings.yaml 按「会话真实模型」查表
 * > fallback 131072。而「会话真实模型」只能从会话事件 `request/header` / `request/context` 读取 ——
 * DSH 的 sessionApi 只提供 `selectModel`(只写不读),没有任何查询会话当前模型的接口。
 *
 * 这两个事件都是**发起请求时**才追加的:实测首轮 `turn/start` → `request/header` 之间不存在任何
 * 模型信息,即在 **新会话首轮 `agent/pre-step`** 的测量点上,`findSessionModelPre` 返回
 * `{provider:'',model:'',contextWindow:0,maxTokens:0}` —— **全空**。此时窗口与预留额度只能用
 * settings.yaml 的 `agent-default-model` 推算,而它与会话实际模型可以完全不同
 * (实测同一台机器上 `agent-default-model` 是 `command-code/deepseek-v4.1-flash`,
 * 而某个会话实际跑的是 `deepseek-official/deepseek-flash`,连 `maxTokens` 都不一致)。
 *
 * 用推算出来的分母按比例触发「建新会话 + 注入交接材料 + 切走窗口」这类重动作,风险不对称:
 * 分母偏小会让水位虚高数倍(实测 1,000,000 被当 131,072,放大 7.63 倍),未达阈值即误弹接续卡。
 * 因此模型未知时**只放行硬信号**(`compaction` / `overflow` / 撞硬墙 —— 均为真实事件,不依赖窗口估算);
 * 纯比例判据推迟到轮末再判 —— 届时 `request/header` 已写入,模型已知,判定链条完整。
 *
 * `wl.modelKnown !== true` 采用 fail-closed(2026-09-14 审查修正):字段缺失(undefined/null/0)一律
 * 视为「未知」,只放行硬信号。原先 `=== false` 显式判等本意是让未传字段的旧调用点行为不变,但
 * checkWaterLevel 存在早退路径(handoff 关闭 / win<=0 / 测量中途异常),此时 rt.waterLevelModelKnown
 * 为 undefined → 闸被静默绕过(变异验证:直调 {ratio:0.99, modelKnown:undefined, hard:false} 放行)。
 * fail-closed 后该路径收口为「不按比例 arm」—— 漏判优于误判,与本函数的整体取舍一致;两个 in-repo
 * 调用点都以 `!!(...)` 写入真布尔,正常测量路径行为不变。
 *
 * @param {{ratio:number, modelKnown?:boolean, hard?:boolean}|null|undefined} wl - 水位快照。
 * @returns {boolean} true 表示允许按比例 arm。
 */
export function shouldArmAutoContinuePre(wl) {
  if (!wl) return false
  if (wl.modelKnown !== true && !wl.hard) return false
  return true
}

/**
 * ★issue #451（2026-10-19）：探测「代理层压缩」插件（billion-context 代理型）。
 *
 * 背景：billion-context 的**代理型**发行版（包名 billion-context，而非 billion-context-dsh）
 * 在**服务端**压缩历史，并主动关掉宿主原生 compaction（bundle patch auto:false +
 * internal/config 中间件把 preset 的 compaction 行标 disabled:true）。它**不往会话事件流写**
 * surfaceOp / compaction 事件，于是 dsh-token-meter 的 anchor.nodes 永远是**未压缩全量**：
 *
 *   baseline = usageTokens(usage) >= estimatedAnchorTokens ? 'usage' : 'estimated'
 *               ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^        ^^^^^^^^^^^
 *               恒假（估算 217 万 vs provider 实收 16 万）       => 永久停在 estimated
 *
 * 后果不只是日志噪音：hardWall = estTokens + reserve > triggerWin 恒真 => 每轮 hard 触发
 * => 每轮写骨架账本 + arm 自动接续。**这是本适配要解决的唯一问题。**
 *
 * 探测面（关键设计）：bili 自己在源码里用 Symbol.for 在 globalThis 上登记了身份，
 * 且注释明确说明这是为**跨插件共存**设计的协调面（其 #1410/#3394）：
 *   · Symbol.for('billion-context.native-fetch-intercept')  —— install 时置 true
 *   · Symbol.for('billion-context.native-intercept-state')  —— apply 时绑定，context 释放时清空
 * 因此这里**只读一个全局标记**：零成本、零副作用、不抓 fetch、不解析日志、不猜 env。
 *
 * **fail-open 语义（普通用户零影响的结构性保证）**：标记不存在 => 返回 false => 调用方
 * 连一行新逻辑都不执行。bili 未来改名/卸载 => 自动退回原路径（损失兜底，不产生破坏）。
 *
 * @param {object} [g] - 全局对象（默认 globalThis）；测试可注入假对象构造正/负路径。
 * @returns {{ detected: boolean, reason: string }} detected=本进程确有 bili 代理型在 compression lane 上。
 */
export function detectProxyCompactionPre(g) {
  try {
    const root = g === undefined ? (typeof globalThis !== 'undefined' ? globalThis : undefined) : g
    if (!root || (typeof root !== 'object' && typeof root !== 'function')) return { detected: false, reason: 'no-global' }
    let symIntercept, symState
    try {
      symIntercept = Symbol.for('billion-context.native-fetch-intercept')
      symState = Symbol.for('billion-context.native-intercept-state')
    } catch (eSym) { return { detected: false, reason: 'no-symbol' } }
    // 两个标记任一为真即认定（不同版本置位时机不同：chain 已装但 state 槽可能已释放，或反过来）。
    if (root[symIntercept] === true) return { detected: true, reason: 'fetch-intercept' }
    if (root[symState] !== undefined && root[symState] !== null) return { detected: true, reason: 'live-state' }
    return { detected: false, reason: 'absent' }
  } catch (e) { return { detected: false, reason: 'exception' } }
}

/**
 * 从一条 provider usage 记录算出「提示侧 + 输出」token 数，口径与 dsh-token-meter 的
 * usageTokens() **逐字对齐**：
 *
 *   usageTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
 *
 * 为什么含 output：token-meter 的 baseline.kind='usage' 分支用的就是这个和，兜底路径必须与
 * 之同坐标系，否则「修好之后」与「本来就好」的链路会得出两套数字。
 *
 * **形状校验（force fail-open）**：必需桶必须都是有限非负数，且（若有 totalTokens）与四桶
 * 之和**精确相等**。本机实测 560/560 条 assistant/message 成立（555 条带 cache 桶）。
 * 任一不成立 => 返回 null => 调用方放弃兜底、逐字节走原路径。这条闸保证「不认识的 usage
 * 形状不会把水位变成乱码」。
 *
 * @param {object|null|undefined} usage - provider 报告的 usage 对象。
 * @returns {number|null} token 数；形状不可信时 null。
 */
export function usageShapeTokensPre(usage) {
  if (!usage || typeof usage !== 'object') return null
  const num = (v) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  // inputTokens / outputTokens 为必需（provider 协议必带）；cache 两桶缺省按 0 —— 与
  // token-meter 的 cacheReadTokens ?? 0 同语义，属对齐而非放宽。
  const input = num(usage.inputTokens)
  const output = num(usage.outputTokens)
  if (input === null || output === null) return null
  const cacheRead = usage.cacheReadTokens === undefined || usage.cacheReadTokens === null ? 0 : num(usage.cacheReadTokens)
  const cacheWrite = usage.cacheWriteTokens === undefined || usage.cacheWriteTokens === null ? 0 : num(usage.cacheWriteTokens)
  if (cacheRead === null || cacheWrite === null) return null
  const sum = input + cacheRead + cacheWrite + output
  // totalTokens 若存在必须与四桶之和精确相等；不等说明该 provider 口径不同 => 不敢用。
  if (usage.totalTokens !== undefined && usage.totalTokens !== null) {
    const total = num(usage.totalTokens)
    if (total === null || total !== sum) return null
  }
  return sum > 0 ? sum : null
}

/**
 * 在会话事件里找**最近一条可校验的真实 usage**（issue #451 兜底的数据来源）。
 *
 * 两个事件形态，与 dsh-token-meter 的 usageOf() 同源：
 *   ① assistant/message => event.data.usage（权威；本机实测 527/527 条都带）
 *   ② assistant/attempt => event.data.stream[] 里 record.type==='chunk' &&
 *      record.chunk.type==='usage' 的最后一条（次级）
 *
 * 逆序扫描 + 命中即返回：正常调用方只在 estimated 分支才调它，且通常在尾部几十条内命中。
 *
 * @param {Array} events - 会话事件数组（可空/垃圾）。
 * @returns {{tokens:number, seq:number}|null} 最近一条可信 usage；没有则 null。
 */
export function findLastUsagePre(events) {
  if (!Array.isArray(events) || !events.length) return null
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const t = ev.type
    if (t !== 'assistant/message' && t !== 'assistant/attempt') continue
    const data = ev.data
    if (!data || typeof data !== 'object') continue
    if (t === 'assistant/message') {
      const tokens = usageShapeTokensPre(data.usage)
      if (tokens !== null) return { tokens, seq: Number(ev.seq) || 0 }
      continue
    }
    // assistant/attempt：stream 记录里最后一条 chunk.type==='usage'
    const stream = data.stream
    if (!Array.isArray(stream)) continue
    for (let j = stream.length - 1; j >= 0; j--) {
      const rec = stream[j]
      if (!rec || rec.type !== 'chunk' || !rec.chunk || rec.chunk.type !== 'usage') continue
      const tokens = usageShapeTokensPre(rec.chunk.usage)
      if (tokens !== null) return { tokens, seq: Number(ev.seq) || 0 }
      break // 该 attempt 的最后一条 usage 不可信就不再往前翻（更早的已被它取代）
    }
  }
  return null
}

/**
 * seq 之后是否出现过 compaction 事件（issue #451 判别闸 ④）。
 *
 * 为什么必须查这一条：**原生压缩**会自己往事件流写 compaction/start|summary|end 并做
 * surfaceOp:replace（token-meter 的 surface fold 会跟随），此时 lastUsage 是**压缩前**的数、
 * 而 baseline 已经是压缩后的 —— 拿旧 usage 替换会**反向高估**。只有「没有压缩事件却有巨大
 * 落差」才是外部（代理层）压缩。
 *
 * @param {Array} events - 会话事件数组。
 * @param {number} seq - 基准 seq（通常是 lastUsage.seq）。<=0 时视为「无基准」=> 返回 false。
 * @returns {boolean} true 表示该 seq 之后有压缩事件。
 */
export function hasCompactionAfterPre(events, seq) {
  const base = Number(seq) || 0
  if (!Array.isArray(events) || !events.length || base <= 0) return false
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const s = Number(ev.seq) || 0
    if (s && s <= base) break // 已扫过基准点，往后都是更早的事件
    const t = ev.type
    if (t === 'compaction/start' || t === 'compaction/summary' || t === 'compaction/end') return true
  }
  return false
}

/**
 * ★issue #451：把「是否采用代理压缩兜底」的全部判据收成一个纯函数（便于真执行测试）。
 *
 * 四道闸**全部通过**才返回可用结果；任一不通过返回 {ok:false, reason}，调用方必须逐字节走
 * 原路径（**这条 fail-open 是「普通用户零影响」的结构性保证**，不是靠测试保证的）：
 *
 *   ① baselineKind === 'estimated' —— 正常链路 91% 是 usage（本机 61/67 条告警），
 *      只有被守卫挡住的情况才落 estimated；
 *   ② proxyDetected —— 本进程确有 bili 代理型（探不到 => 普通用户，直接退出）；
 *   ③ usage 形状可精确校验 —— 见 usageShapeTokensPre；
 *   ④ 最后一条 usage 之后**无** compaction 事件 —— 排除原生压缩，见 hasCompactionAfterPre。
 *
 * 分子口径（与既有 usage 路径同坐标系）：
 *   tokens = usageTokens + surfaceDelta
 * 其中 surfaceDelta = meterTotal - baselineTokens —— 直接取自 token-meter 自己的
 * totalTokens = baseline.tokens + surfaceDeltaTokens，无需另算（漏掉它就会少算最近一步增长）。
 *
 * @param {{events?:Array, baselineKind?:string, baselineTokens?:number, meterTotal?:number,
 *          proxyDetected?:boolean}} input - 全部入参显式传入，无隐式状态。
 * @returns {{ok:true, tokens:number, usageTokens:number, surfaceDelta:number, usageSeq:number}
 *          | {ok:false, reason:string}} 判定结果。
 */
export function resolveProxyUsagePre(input) {
  try {
    const src = input && typeof input === 'object' ? input : {}
    if (String(src.baselineKind || '') !== 'estimated') return { ok: false, reason: 'not-estimated' }
    if (src.proxyDetected !== true) return { ok: false, reason: 'no-proxy-plugin' }
    const events = Array.isArray(src.events) ? src.events : []
    const last = findLastUsagePre(events)
    if (!last) return { ok: false, reason: 'no-usable-usage' }
    if (hasCompactionAfterPre(events, last.seq)) return { ok: false, reason: 'native-compaction-after-usage' }
    const baselineTokens = Number(src.baselineTokens) || 0
    const meterTotal = Number(src.meterTotal) || 0
    // surfaceDelta 只认「meter 比 baseline 大」的部分；负数说明 metric 语义变了 => 不敢用
    const surfaceDelta = meterTotal > baselineTokens ? (meterTotal - baselineTokens) : 0
    const tokens = last.tokens + surfaceDelta
    if (!(tokens > 0)) return { ok: false, reason: 'non-positive-tokens' }
    return { ok: true, tokens, usageTokens: last.tokens, surfaceDelta, usageSeq: last.seq }
  } catch (e) {
    return { ok: false, reason: 'exception' }
  }
}
