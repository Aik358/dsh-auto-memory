/**
 * ev4-adapter.js —— 数据适配层：把本插件的事件 store 转成**原型页面要的 payload**。
 *
 *   所以本文件必须：①纯函数 ②零 IO ③零依赖 ④可被 node 直接 import 做真函数测试（CR-10）。
 *
 * ★为什么 adapter 也要走「ESM 源 → 生成器内联」（见规格 §5-S3）：
 *   lib/client.js 是 CJS factory 闭包（0 import / 0 export / require 只有 react+react-dom），
 *   它既 import 不了本文件、也 require 不了相对路径（宿主 require.async 只认 /^client\.[\w.-]+\.js$/）。
 *   ⇒ 本文件是**单一真源**，由 tools/gen-ev4-blocks.mjs 序列化后内联进 client.js。
 *
 * ★payload schema 依据：规格 §3（从原型 index.html L714 反推）+ 原型消费点实测。
 */

/** 原型认的 panel.kind（注意：原型的 dead 对应我们的 deadend）。 */
const PANEL_KIND_MAP = { state: 'state', log: 'log', deadend: 'dead', next: 'next', userPercept: 'userPercept', commitment: 'commitment' }

/** 原型认的 panel.source —— ★坑①：log 面板的 source 必须是 quote（不是 log）。 */
const PANEL_SOURCE_MAP = { state: 'state', log: 'quote', deadend: 'dead', next: 'next', userPercept: 'userPercept', commitment: 'commitments' }

/** 四类 percept 字段名（原样，不改名）。 */
const PERCEPT_FIELDS = ['userPercept', 'agentTrace', 'sharedGround', 'commitments']

// ═══════════════════════════════════════════════════════════════════════════
// ★★2026-10-26 清洗层（审计 §2.1 修复）：sections / 检查点正文里的**元数据标记**必须在
//   进入注入文本与渲染之前剥掉，否则 `<!-- type=goal -->` 会被当成正文显示。
//
//   用户实报（2026-10-26）：白板事件卡右侧「理由」一整段开头是 `<!-- type=dead-end -->`，
//   卡片被撑到近 2000 字符，真正的教训被埋在元数据后面。
//
//   为什么必须在这里做（而不是渲染侧）：
//     · adapter 是**单一真源**（client.js 里那份是生成的）⇒ 在这改一次，两个渲染器都对；
//     · 同一份 sections 还被**注入文本**消费（buildTierLayerInjection 等）⇒ 在源头剥，注入侧也干净；
//     · 白板看板卡片那条路已有 wbStripComment（client.js L6246），但事件视图是**另一条通路**，
//       从未清洗 ⇒ 这是「同一缺陷两套渲染、只修了一半」的典型。
//
//   ★判据（smoke-test-wb-time-and-drawer E 组）：
//     ① adapter 输出的任何文本字段都不含 `<!--`；② 真数据端到端断言；③ 负路径（还原后必红）。
// ═══════════════════════════════════════════════════════════════════════════

/** 标题清洗：剥注释/前缀后压成单行（标题不该含换行）。 */
function titlePre(s) { return cleanSectionTextPre(s).split(/\r?\n/).map(function (l) { return l.trim() }).filter(Boolean).join(' ').slice(0, 120) }

/** 剥 HTML 注释（`<!-- memory:mem_xxx -->` 锚点行与 `<!-- type=goal -->` tag 行）。 */
function stripHtmlCommentsPre(s) { return String(s == null ? '' : s).replace(/<!--[\s\S]*?-->/g, '') }

/**
 * 剥**行首**元数据 tag 前缀，例如 `type=state ｜ …` / `tag:goal …` / 纯 `type:goal` 整行。
 * ★只剥行首：正文中间出现的 `type=xxx` 可能是真内容，不该动。
 * 整行只有 tag 的，剥完变空串，由调用方 filter 掉。
 */
function stripMetaPrefixPre(s) {
  return String(s == null ? '' : s)
    // 整行只是一个 tag（可带 type/tag/topic 前缀与 = 或 : 分隔）：直接清空
    .replace(/^\s*(?:tag|type|topic)?\s*[:：=]?\s*(?:goal|state|dead-?end|progress|todo|done|active|paused)\s*$/gim, '')
    // 行首 tag + 分隔符 + 正文：只保留正文
    .replace(/^\s*(?:tag|type|topic)\s*[:：=]\s*[\w\u4e00-\u9fff-]+\s*[｜|]?\s*/gim, '')
    .replace(/^\s*[｜|]\s*/gim, '')
}

/** 组合：剥注释 → 剥行首 tag → 丢空行 → 收尾。用于所有面向人/模型的文本字段。 */
function cleanSectionTextPre(s) {
  return stripMetaPrefixPre(stripHtmlCommentsPre(s))
    .split(/\r?\n/)
    .map(function (l) { return l.replace(/\s+$/, '') })
    .filter(function (l) { return l.trim() })
    .join('\n')
    .trim()
}

// ═══════════════════════════════════════════════════════════════════════════
// 小工具（纯函数）
// ═══════════════════════════════════════════════════════════════════════════

/** 2 位补零。 */
function p2(n) { return (n < 10 ? "0" : "") + n }

/**
 * ms → { at: "YYYY-MM-DD HH:mm", date, time }（★坑④：at 必须是这个精确格式，cpRow 直接输出）
 * ★本地时区，不用 UTC —— 事件时间是用户本地语义，转 UTC 会差 8 小时。
 */
function fmtAtPre(ms) {
  const n = Number(ms)
  if (!isFinite(n)) return { at: "", date: "", time: "" }
  const d = new Date(n)
  const date = d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate())
  const time = p2(d.getHours()) + ":" + p2(d.getMinutes())
  return { at: date + " " + time, date: date, time: time }
}

/** 取字符串（null/undefined → ""，其余 String()）。 */
function sPre(v) { return v == null ? "" : String(v) }

/** 数组化（非数组 → []）。 */
function arrPre(v) { return Array.isArray(v) ? v : [] }

/** 稳定字符串签名用：把值压成短串（对象走 JSON，长度截断防爆）。 */
function sigVal(v) {
  if (v == null) return ""
  if (typeof v === "object") {
    try { const j = JSON.stringify(v); return j.length > 400 ? j.slice(0, 400) + "#" + j.length : j } catch (e) { return "?" }
  }
  return String(v)
}

// ═══════════════════════════════════════════════════════════════════════════
// Checkpoint 适配
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 把本插件的 checkpoint 转成原型 cpRow() 能读的形状。
 *
 * ★四个坑全部在这里处理：
 *   ① panel.source：log → quote（不是 log）
 *   ② panel.kind：deadend → dead
 *   ③ cp.ms：必须给（gapsOf 用它算空档；缺了「搁置 N 小时」永远不显示）
 *   ④ at：必须是 "YYYY-MM-DD HH:mm"
 */
/** ★v6：检查点四段字段 → 原型的 string[] 形状（原型按行数组消费） */
function quadLinesPre(v) {
  const t = cleanSectionTextPre(v)
  if (!t) return []
  return String(t).split(/\s*\/\s*|\n+/).map(function (x) { return x.trim() }).filter(Boolean)
}

function adaptCheckpointPre(cp, ev, j) {
  const c = cp || {}
  // ★cp.ms：优先用原字段；没有就退到 at（本插件 at 是毫秒数）
  let ms = Number(c.ms)
  if (!isFinite(ms) || ms <= 0) ms = Number(c.at)
  // ★★2026-10-27 修（真缺陷 · 我上一版占位检查点引入的回归，CUA 实测当场看到）：
  //   原先 `if (!isFinite(ms)) ms = 0` ⇒ 占位检查点（只有 checkpointCount、没有真时间）
  //   全部拿到 0 ⇒ `fmtAtPre(0)` = 1970-01-01 08:00 ⇒ 右栏检查点列表出现 7 行 1970。
  //   ⇒ 改为 **NaN**（不伪造），fmtAtPre(NaN) 返回空串，UI 显示空而不是假年份。
  // ★★2026-10-27 修（真缺陷 · P9 修复无效 · 本家族第 5 处，根因在**我自己的上一版修法**）：
  //   上一版把无时间的 ms 设成 NaN，以为「不伪造」。但产物要经过 JSON 序列化（服务端 → 前端），
  //   而 **JSON.stringify(NaN) 产出 `null`**（不是 NaN、也不是丢键）⇒ 前端拿到 null。
  //   前端 timeScale 写的是 `if (ms < min) min = ms`，而 `null < Infinity` 在 JS 里为 **true**
  //   （null 被 ToNumber 成 0）⇒ `min = null` ⇒ `isFinite(null) === true` ⇒
  //   **我加的 `if (!isFinite(min))` 兜底永远不触发** ⇒ 轴起点 = 1970-01-01 08:00。
  //   实测坐实：轴刻度 1/1 08:00 / 09:30 / 11:00 / 12:30 / 14:00 = 起点 0 + 6h 等分（正是 max=min+6h 的兜底宽度）。
  //   ⇒ 改为 **undefined**：JSON.stringify 会**直接丢掉该键**，前端读到 `undefined`，
  //   `undefined < min` 为 false（NaN 比较恒 false）⇒ 不会污染 min/max ⇒ 我的兜底正常触发。
  if (!isFinite(ms) || ms <= 0) ms = undefined
  const t = fmtAtPre(ms)
  // ★★2026-10-27 修（真缺陷 · 白板详情页永远空白）：
  //   原型 renderPanels() 只遍历 **cp.panels**，而产品四段存在 cp.goal/state/dead/next ⇒
  //   两者之间**没有任何映射**，panels 恒为 [] ⇒ 详情页四栏永远显示「（本期未填）」。
  //   修法：panels 为空时，用四段合成 4 条 panel（kind 必须是 state/log/dead/next，
  //   这是原型 countsOf() 的白名单；label 用中文，与原型一致）。
  let panels = arrPre(c.panels).map(function (p) {
    const q = p || {}
    const k0 = sPre(q.kind)
    const k = PANEL_KIND_MAP[k0] || k0 || "log"
    const src = PANEL_SOURCE_MAP[k0] || sPre(q.source) || "state"
    const out = { kind: k, label: sPre(q.label), source: src }
    if (Array.isArray(q.items)) out.items = q.items.map(function (x) { return cleanSectionTextPre(x && typeof x === 'object' ? x.text : x) })
    else out.items = cleanSectionTextPre(q.text).split(/\r?\n/).filter(Boolean)
    return out
  })
  // ★★2026-10-27 修（真缺陷 · 白板详情页永远空白）：
  //   原型 renderPanels() 只遍历 cp.panels；产品四段在 cp.goal/state/dead/next ⇒ 无映射则恒空。
  if (!panels.length) {
    const QUAD_PANEL = [
      { key: "goal", kind: "state", label: "目标 · GOAL" },
      { key: "state", kind: "log", label: "现状 · STATE" },
      { key: "dead", kind: "dead", label: "失败 · DEAD" },
      { key: "next", kind: "next", label: "下一步 · NEXT" },
    ]
    for (const qp of QUAD_PANEL) {
      const items = quadLinesPre(c[qp.key])
      if (items.length) panels.push({ kind: qp.kind, label: qp.label, source: "state", items: items })
    }
    // ★★2026-10-29（用户实报「检查点渲染空白」）：**四段全空时回落到正文摘要**。
    //   【背景】存量数据里有大量四段空、text 有内容的检查点（实测本机 9/10 个）。
    //     它们是 append-only 的，不会因修复写入路径而回填 ⇒ 那些行会永远空白。
    //   【来源】后端 `projectEventForListPre` 在四段全空时补的 `fallbackText`（首行 120 字符）；
    //     详情态（/event-detail）另走 `text` 全量。
    //   ⚠️ **不冒充四段**：label 用「正文」而不是 GOAL/STATE/DEAD/NEXT，
    //     因为这段内容不是四段中的任何一段，硬塞进去会误导读的人。
    if (!panels.length) {
      const _fb = sPre(c.fallbackText)
      if (_fb) panels.push({ kind: "log", label: "正文", source: "state", items: [_fb] })
    }
  }
  return {
    id: sPre(c.id) || ("cp-" + sPre(ev && ev.id) + "-" + j),
    at: t.at, date: t.date, time: t.time,
    ms: ms,
    sha256: sPre(c.sha256),
    text: sPre(c.text),
    sourceRef: sPre(c.sourceRef),
    checkpointId: sPre(c.checkpointId),
    phase: sPre(c.phase),
    fallbackText: sPre(c.fallbackText),
    rel: sPre(c.sourceRef) || sPre(c.kind),
    bytes: sPre(c.text).length,
    // ★v6（2026-10-27）：检查点四段从产品字段读（原来写死空数组 ⇒ 前端五栏永远空）
    goal: quadLinesPre(c.goal),
    state: quadLinesPre(c.state),
    dead: quadLinesPre(c.dead),
    next: quadLinesPre(c.next),
    quoteRef: sPre(c.sourceRef),
    // ★★2026-10-26：检查点正文同样要过清洗 —— 历史交接账本原文里带 `<!-- type:xxx -->` 锚点，
    //   不清就从「引用行」漏进渲染（真数据实测 events[0].checkpoints[23..] 全是这种）。
    quoteLine: cleanSectionTextPre(c.text),
    userPercept: [],
    commitments: [],
    panels: panels,
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Event 适配
// ═══════════════════════════════════════════════════════════════════════════

/** 账本终态为 closed，未知状态不能计入进行中。 */
function normStatusPre(st) {
  const v = sPre(st)
  if (v === "closed" || v === "archived" || v === "done") return "done"
  if (v === "paused") return v
  return v === "active" || !v ? "active" : "unknown"
}

/** 置信度归一（原型只认 high/medium/low）。 */
function normConfPre(v) {
  const x = sPre(v)
  if (x === "high" || x === "medium" || x === "low") return x
  // ★★2026-10-27 修（真缺陷 · D2「全部显示中置信」）：
  //   原来未知值一律回落 "medium" ⇒ 投影缺字段时（confidence 不在 7 键里）
  //   全部事件都伪装成「中置信」，而磁盘上 10 条事件**全是 high**。
  //   ⇒ 不伪造：缺失就是缺失，交给原型 confLabel() 走 b-low 分支显示「待人工」，
  //      语义是「这条没标置信度」，比谎报「中置信」诚实。
  //   ★配套：event-store.js 的 withMeta 开关把真 confidence 送过来（本修法只负责不再造假）。
  return "unknown"
}

/**
 * 把本插件的事件转成原型要的 Event。
 * ★字段名从本插件的 name → 原型的 title（原型读 ev.title）。
 */
function adaptEventPre(e, i) {
  const ev = e || {}
  const sec = ev.sections || {}
  // ★★2026-10-27 修（真缺陷 · 用户实测「白板每个事件都显示 0 个检查点」）：
  //   根因是**两模块契约断层**（同「1970 时间」家族第 2 次）：
  //     · `event-store.list()` **刻意不返回 checkpoints**（7 键硬契约），只给 `checkpointCount: number`；
  //       正文走 `/event-detail` 单取。
  //     · 而本函数只认 `ev.checkpoints` ⇒ `arrPre(undefined)` = [] ⇒ `cps.length` 恒 0，
  //       而原型运行时用 `ev.checkpoints.length` 渲染「N 个检查点 / N 点」，于是全显示 0。
  //   实测证据：磁盘 311 个检查点、路由 checkpointCount 正确、UI 全 0。
  //   修法：列表态**按 checkpointCount 生成等长的轻量占位检查点**（只为让计数/宽窄/甘特正确），
  //   正文仍由 /event-detail 补齐；detail 路径本来就带真 checkpoints，走第一分支不受影响。
  const _realCps = arrPre(ev.checkpoints)
  const _quadCps = arrPre(ev.checkpointQuad)
  const _ckCount = Math.max(0, Math.floor(Number(ev.checkpointCount) || 0))
  // ★★2026-10-27 修（真缺陷 · 本家族第 6 处 · D7/D8/I8/I9/D5/D6 六个症状同一根因）：
  //   第三级原来是 `Array.from({length:_ckCount}, () => ({}))` —— **造等长空对象顶数**：
  //   数量对了（「156 个检查点」正确），但 cp.at 空、cp.rel 空、cp.panels=[] ⇒
  //   时间列空白、来源列空白、点开箭头变 ▼ 但展开区什么都不显示（renderPanels 遍历空数组）。
  //   ⇒ 改为消费列表态下发的 checkpointQuad（四段+时间+来源，见 event-store.js withCheckpointQuad），
  //     四段经 adaptCheckpointPre 的 QUAD_PANEL 合成为 panels ⇒ 展开即有四栏内容，与详情态一致。
  //   ★第三级仍保留空对象占位（仅当后端是老版本、不下发 checkpointQuad 时）：
  //     降级契约 = 计数正确但正文空白，绝不白屏、绝不崩。
  const _cpsSrc = _realCps.length ? _realCps
    : (_quadCps.length ? _quadCps
      : (_ckCount > 0 ? Array.from({ length: _ckCount }, function () { return {} }) : []))
  const cps = _cpsSrc.map(function (cp, j) { return adaptCheckpointPre(cp, ev, j) })
  // 起止时间：用首末检查点；无检查点则退到 createdAt/updatedAt/startMs。
  // ★★2026-10-26（用户实报「白板时间显示 1970 年」·真机复现）：
  //   原先 `isFinite(first) ? first : 0` —— 拿不到时间就伪造 `0`，而 `new Date(0)` 是合法日期
  //   ⇒ 静默渲染成 `1970-01-01 08:00`，既不报错也不降级，用户只能看到一个假年份。
  //   更隐蔽的是：`list()` 接口**刻意不返回 checkpoints**（正文走 /event-detail），
  //   所以前端在列表态**永远**走 `Number(ev.createdAt)` 这条分支 ⇒ 只要 createdAt 缺失就必然 1970。
  //   ⇒ 两级修：①`event-store.list()` 投影补 `createdAt`（已修，见 event-store.js）；
  //     ②本函数改成**多级兜底 + 不伪造 0**：真拿不到就返回空串（前端渲染为「时间未知」），绝不冒充 1970。
  function pickMsPre() {
    for (let ai = 0; ai < arguments.length; ai += 1) {
      const v = Number(arguments[ai])
      if (isFinite(v) && v > 0) return v
    }
    return NaN
  }
  // ★★2026-10-27 二次修（我上一版引入的回归，被 A-3/A-4 守卫当场拦下）：
  //   占位检查点（由 checkpointCount 生成）**没有真实时间** ⇒ `cps[0].ms` 恒 0
  //   ⇒ `pickMsPre` 虽会跳过 0，但 `cps.length ? cps[0].ms : ...` 的分支**根本不进 pickMsPre**
  //   ⇒ 时间又回到 1970。修法：只有当**真检查点**存在时才用首末 cps 的时间；
  //   否则一律走 createdAt/updatedAt/startMs/endMs 多级兜底。
  // ★★2026-10-27 同步修：checkpointQuad 也带真实毫秒时间（at），
  //   因此「有真时间」的判据必须同时认它，否则事件起止时间仍走 createdAt 兜底 ⇒ 时间线挤同一天。
  const _hasRealTimes = _realCps.length > 0 || _quadCps.length > 0
  const first = _hasRealTimes && cps[0].ms ? cps[0].ms : pickMsPre(ev.createdAt, ev.updatedAt, ev.startMs)
  const lastMs = _hasRealTimes && cps[cps.length - 1].ms ? cps[cps.length - 1].ms : pickMsPre(ev.updatedAt, ev.createdAt, ev.endMs)
  // ★★2026-10-27 修（P9 第二处 · 同一个 NaN→null 陷阱）：
  //   `? : NaN` 经 JSON 序列化变 **null** ⇒ 前端 `Number(items[k].startMs)` = 0
  //   ⇒ 我 timeScale 兜底里的 `s0 > 0` 判据为 false ⇒ 兜底整段跳过 ⇒ 轴仍是 1970。
  //   与 cps[].ms 同修法：用 undefined（JSON 丢键 ⇒ Number(undefined)=NaN ⇒ 判据自然排除）。
  const startMs = isFinite(first) ? first : undefined
  const endMs = isFinite(lastMs) ? lastMs : startMs
  // ★fmtAtPre(NaN) 返回 { at:'', date:'', time:'' } ⇒ 前端显示空而非 1970
  const st = fmtAtPre(startMs), en = fmtAtPre(endMs)
  // 成果：本插件是单数 outcome 字符串 ⇒ 原型要 outcomes:[{text}]
  const outcomes = []
  // ★v6：产品 outcomes 数组优先（迁移时按事件归组的成果列表）
  const ocList = arrPre(ev.outcomes)
  if (ocList.length) {
    for (const item of ocList) {
      const text = cleanSectionTextPre(item && typeof item === 'object' ? item.text : item)
      if (text) outcomes.push({ text })
    }
  }
  if (!outcomes.length) {
    const oc = sPre(ev.outcome)
    if (oc) outcomes.push({ text: oc })
  }
  return {
    id: sPre(ev.id) || ("ev-" + i),
    ordinal: i + 1,
    // ★v6：用产品 kind（ledger/planSnapshot/...）；无则回落 event
    kind: sPre(ev.kind) || "event",
    // ★★2026-10-26（审计 §2.1 修复）：所有面向人/模型的文本字段统一过 cleanSectionTextPre，
    //   剥掉 `<!-- type=xxx -->` / `<!-- memory:mem_xxx -->` 等元数据标记。
    //   用户实报：事件卡「理由」开头是 `<!-- type=dead-end -->`，整卡被撑到近 2000 字符。
    title: titlePre(ev.name) || "(未命名事件)",
    summary: cleanSectionTextPre(ev.summary),
    // ★v6：优先用产品 rationale（归组理由）；旧事件无该字段时回落 pausedReason
    // ★★2026-10-27 修（真缺陷 · D10「理由段串味」）：
    //   原写法第三级回落 `sec.deadend` —— 这是**语义错位**，不是兜底：
    //     · sections.deadend = 「失败与弯路」正文，动辄上千字
    //     · rationale        = 「为什么这几个检查点属于同一件事」的归组理由，一句话
    //   实测后果（真实数据）：磁盘 rationale=「由白板章节与同主题日志归并为同一件事。」(21 字)，
    //   但因 list() 投影**不含 rationale** ⇒ 落到 sec.deadend ⇒ 右栏「理由」显示
    //   「- **★GUIDANCE 是单行单引号长字符串，绝不能改成模板字符串/多行**…」（一段失败记录）。
    //   两处同时修：①投影补 withMeta（见 event-store.js）②本条不再拿 deadend 冒充 rationale。
    //   ★为什么保留 pausedReason：它是同义兜底（「为什么搁置」也是理由），语义不错位。
    rationale: cleanSectionTextPre(ev.rationale) || cleanSectionTextPre(ev.pausedReason),
    // sections 四段也一并清洗（供详情页/注入消费）
    sections: {
      goal: cleanSectionTextPre(sec.goal),
      doing: cleanSectionTextPre(sec.doing),
      deadend: cleanSectionTextPre(sec.deadend),
      next: cleanSectionTextPre(sec.next),
    },
    confidence: normConfPre(ev.confidence),
    status: normStatusPre(ev.status),
    rawStatus: sPre(ev.status),
    pausedReason: sPre(ev.pausedReason),
    outcome: sPre(ev.outcome),
    constraints: arrPre(ev.constraints),
    panelDigest: arrPre(ev.panelDigest),
    updatedAt: ev.updatedAt,
    createdAt: ev.createdAt,
    date: st.date,
    // ★★2026-10-26 修（用户实报时间显示 `08:0 年 0 月`）：
    //   原型 EV4_PROTO_RUNTIME 把 `ev.start` 当**完整时间戳 'YYYY-MM-DD HH:mm'** 消费，共 18 处：
    //     monthLabel `slice(0,7)` 取年月 / 日期分组 `slice(0,10)` / 时刻 `slice(11,16)` / relLabel 亦然；
    //   原型自己的 demo 生成器（runtime L89）亦为 `start: cps[0].at`（at 是完整串）⇒ 双证。
    //   旧代码给 `st.time`（仅 'HH:mm'）⇒ `'08:00'.slice(0,7)`='08:00' ⇒ `Number('')`=0 ⇒ '08:0 年 0 月'。
    //   ⚠ 本文件是**源**，lib/client.js 里那份由 tools/gen-ev4-blocks.mjs 生成；
    //     只改 client.js 会被下次生成覆盖（本次实测：改了 client.js ⇒ gen --check 立刻报 STALE）。
    start: st.at,
    end: en.at,
    startMs: startMs,
    endMs: endMs,
    members: arrPre(ev.members).map(function (m) { return sPre(m) }),
    checkpoints: cps,
    outcomes: outcomes,
    // ★#494（2026-11-02）：原型 skill 面板按 ev.skills.{touched,names} 消费（见 EV4_PROTO_RUNTIME
    //   `ev.skills.touched ? (ev.skills.names.length ? "命中 "+ev.skills.names.join(" / ") …)`），
    //   旧实现硬编码 `skills: []` ⇒ 数据侧的技能登记就算修好，事件卡「SKILL 状态」栏也永远显示
    //   「本事件未涉及技能库」。这里读事件上真实的 skills 对象；缺字段时回落与 event-store 默认值同形。
    skills: {
      hitCount: Math.max(0, Math.floor(Number(ev.skills && ev.skills.hitCount) || 0)),
      names: arrPre(ev.skills && ev.skills.names).filter(function (s) { return typeof s === 'string' }),
      touched: !!(ev.skills && ev.skills.touched),
    },
    userPercept: arrPre(ev.userPercept),
    agentTrace: arrPre(ev.agentTrace),
    sharedGround: arrPre(ev.sharedGround),
    commitments: arrPre(ev.commitments),
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// stats / payload / sig
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 顶栏 chips 的数据源（★必须是真实数字，原型写死的 839/127 会被 patchShellStatsPre 替换）。
 * singleCpPct = 只有 1 个检查点的事件占比（原型显示「单检查点 62.3%」这类）。
 */
function computeStatsPre(events, extra) {
  const list = arrPre(events)
  const x = extra || {}
  let checkpoints = 0, maxEvent = 0, single = 0
  for (let i = 0; i < list.length; i += 1) {
    const n = arrPre(list[i] && list[i].checkpoints).length
    checkpoints += n
    if (n > maxEvent) maxEvent = n
    if (n === 1) single += 1
  }
  const singleCpPct = list.length ? Math.round((single / list.length) * 1000) / 10 : 0
  return {
    docs: x.docs != null ? x.docs : 0,
    events: list.length,
    checkpoints: checkpoints,
    maxEvent: maxEvent,
    singleCpPct: singleCpPct,
  }
}

/**
 * store → 原型 payload。
 * ★opts: { docs, generatedBy, params }
 */
function adaptStoreToPrototypePayload(store, opts) {
  const st = store || {}
  const o = opts || {}
  // ★★2026-10-27 修（真缺陷 · R6「● 最新 指向最旧」+ 时间流倒挂 + 空档全错 · 一个根因三个症状）：
  //   原型运行时**硬假设 EV 是升序**（源码注释逐字：「EV 升序：EV[0] 最早、EV[N-1] 最新」），
  //   并据此做三件事：
  //     ① 「● 最新」锚 = items[items.length-1]            （renderRail / renderStream 的 end-mark）
  //     ② renderStream 从 EV[0] 往 EV[N-1] 画 ⇒ 上早下新     （倒叙由「锚点+窗口」实现，不改数组）
  //     ③ idleBefore(i) = EV[i].startMs - EV[i-1].endMs     （左轨「空档 N h」断口）
  //   而 /event-list 返回的是 **updatedAt 降序**（event-store.js L611 明确 sort）。
  //   两者方向相反 ⇒ 实测（真实数据）：「● 最新」指向 2026-10-24 22:23（最旧），
  //   真正最新是 2026-10-27 12:00；且相邻事件间隔恒为负 ⇒ idleBefore 恒 0 ⇒ 空档断口永不出现。
  //   ★为什么在适配层排而不是改后端：后端 updatedAt 降序是「最近改动优先」的合理语义，
  //     与白板取数无关；排序方向是**原型渲染契约**，应由适配层对齐（用户裁定：后端架构不动）。
  //   ★排序键用 startMs（业务时间）而非 updatedAt：白板展示的是「事情发生在什么时候」。
  //   ★稳定排序：startMs 相同则退到更新者在前，避免同一天的事件随机换位。
  const srcEvents = arrPre(st.events).slice().sort(function (a, b) {
    const sa = Number(a && (a.startMs != null ? a.startMs : a.createdAt)) || 0
    const sb = Number(b && (b.startMs != null ? b.startMs : b.createdAt)) || 0
    if (sa !== sb) return sa - sb
    return (Number(b && b.updatedAt) || 0) - (Number(a && a.updatedAt) || 0)
  })
  const events = srcEvents.map(function (e, i) { return adaptEventPre(e, i) })
  return {
    schema: 'wb-event-preview/2',
    generatedBy: sPre(o.generatedBy) || "dsh-auto-memory/ev4-adapter",
    params: o.params || {},
    fixture: {},
    demo: { events: [] },
    judge: {},
    perceptFields: PERCEPT_FIELDS.slice(),
    stats: computeStatsPre(events, o),
    meta: {
      locale: o.locale === 'en' ? 'en' : 'zh',
      unarchivedCount: Math.max(0, Number(o.unarchivedCount) || 0),
      scope: o.scope === 'active' ? 'active' : 'all',
      totalAll: Math.max(events.length, Number(o.totalAll) || 0),
    },
    events: events,
  }
}

/**
 * 稳定签名：供 client.js 的 useMemo 做依赖（★不能用 [data]，data 引用每次 refresh 都变）。
 *
 * 判据（规格 §5-S3）：
 *   · 覆盖所有影响渲染的字段：id/status/title/summary/checkpointCount/updatedAt
 *   · 检查点**内部内容**也要进签名（否则改了文字但 count 不变 ⇒ iframe 不刷新）
 *   · 签名相同 ⇒ payload 输出必须逐字节相同（套件做变异反向验证）
 */
function ev4PayloadSigPre(store) {
  const st = store || {}
  const list = arrPre(st.events)
  // 列表已是轻量投影。按完整内容签名，同长度正文及来源路径变化也必须刷新。
  const joined = JSON.stringify([list, st.updatedAt])
  // FNV-1a 32bit：纯 JS、零依赖、够快（12 万字符级输入的签名开销可忽略）
  let h = 0x811c9dc5
  for (let i = 0; i < joined.length; i += 1) {
    h ^= joined.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return "ev4-" + list.length + "-" + joined.length + "-" + h.toString(16)
}

// ═══════════════════════════════════════════════════════════════════════════
// ★srcdoc 安全包装（规格 §5.0-③ 硬要求）
// ═══════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════
// ★patchShellStatsPre 不在这里实现（2026-10-25 Lead 裁决 A 方案）
//
// 原型模块里那份是**内部函数**（不 export），但它是纯函数、纯文本可抽。
// ⇒ 由 tools/gen-ev4-blocks.mjs 从 lib/ev4-prototype-blocks.js 的**源码文本**里
//    配平抽取后内联（单一真源，无两份实现、无漂移）。
// ★本文件里**故意没有** patchShellStatsPre —— 别再加回来。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ★★buildEv4IframeHtmlSafePre —— 安全版拼装（规格 §5.0-③）。
 *
 * 【为什么必须存在】原型模块的 buildEv4IframeHtmlPre 直接 JSON.stringify(payload) 拼进
 *   `<script type="application/json" id="payload">…</script>`。
 *   payload 里的**用户文案不受控**（事件标题/检查点正文都可能是用户写的），
 *   一旦含 `</script>` ⇒ HTML 解析器提前关闭脚本块 ⇒ **整页白屏**，
 *   而 node --check / 所有静态断言**全绿**（这是最危险的一类静默故障）。
 *
 * 【修法】JSON 是合法 JS 表达式，把 `</` 转义成 `<\/` 不改变 JSON.parse 的结果，
 *   但不会让 HTML 解析器看到结束标签。
 *   ★这只处理 `</script`，不动其它字符 —— 保证 payload 原文语义零改变。
 */
function escapeScriptJsonPre(json) {
  return String(json).replace(/<\/(script)/gi, "<\\/$1");
}

/**
 * 与原型 buildEv4IframeHtmlPre **同序拼装**，但 payload 做 </script> 转义。
 * ★五块顺序必须与 EV4_PROTO_PART_ORDER 一致（套件断言）。
 * @param {object} payload
 * @param {object} parts 五块常量 { HEAD, THEME_SCRIPT, CSS, BODY_SHELL, RUNTIME }
 */
function buildEv4IframeHtmlSafePre(payload, parts) {
  const p = payload && typeof payload === "object" ? payload : { events: [] }
  const P = parts || {}
  const json = escapeScriptJsonPre(JSON.stringify(p));
  const shell = patchShellStatsPre(P.BODY_SHELL, p.stats);
  return [
    P.HEAD,
    P.THEME_SCRIPT,
    P.CSS,
    shell,
    '<script type="application/json" id="payload">' + json + '</script>',
    '<script>' + P.RUNTIME + '</script>',
    '</body></html>',
  ].join('\n')
}

export {
  adaptStoreToPrototypePayload,
  adaptEventPre,
  adaptCheckpointPre,
  computeStatsPre,
  ev4PayloadSigPre,
  escapeScriptJsonPre,
  buildEv4IframeHtmlSafePre,
  // ★★2026-10-26 白屏事故：清洗层必须 export，否则 gen 工具取不到 ⇒ 内联不进 client.js
  //   ⇒ adaptEventPre 在真机里调用未定义函数 ⇒ ReferenceError ⇒ EventView 崩 ⇒ 白板空白。
  stripHtmlCommentsPre,
  stripMetaPrefixPre,
  cleanSectionTextPre,
  titlePre,
}
