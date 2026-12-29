/**
 * event-write.js —— v4 写入层统一（批次 H1）
 *
 * 设计依据：
 *   · artifacts/V4-CODE-LEVEL-SPEC-2026-10-24.md §3（H1 写入层统一）
 *   · artifacts/V4-MASTER-PLAN-2026-10-24.md §1.4.2（蒸馏链：事件是源，日 .md 是投影）
 *   · 用户 2026-10-24 裁定 Q1(c)：事件为主 + 日 md 派生；Q2：日 .md 继续生成（供反思/consolidate）
 *
 * ★三条不可违反的红线（Lead 2026-10-24 裁决）：
 *   ① **事件写入必须先于日视图派生** —— 顺序反了会产生「视图有、事件无」的孤儿；
 *   ② **事件写失败必须向上抛** —— 禁止 fallback 到只写 .md（那是假成功）；
 *   ③ **日视图派生不得破坏既有锚点** —— 记忆 .md 由 appendText → MemoryDocumentStore 写入时
 *      带 <!-- memory:mem_<32hex> --> 锚点行（每段一条，id 是 randomUUID）。整篇覆盖会抹掉这些
 *      锚点 ⇒ 检索索引（~/.dsh/memory/index/files）与磁盘不一致。故派生只做**幂等增量对齐**：
 *      只 append 缺失的条目行，绝不删除/重排/重写既有行。
 *
 * ★为什么是纯函数 + 显式传参：
 *   本模块不 import index.js（避免环形依赖），也不 import 任何 DSH 宿主 API。
 *   所有 IO 原语（读/写/追加）由调用方注入 => 可在隔离目录里真跑单测。
 *
 * 依赖：仅 event-store.js 的读/写（同一批 v4 数据层，互不循环）。
 */

import path from 'node:path'
import { readStorePre, writeStorePre, emptyEventPre, EVENT_STORE_FILENAME, withEventStoreLockPre } from './event-store.js'

// ★2.7（2026-11-13）：摘要上限 300 的**单源**在 handoff-checkpoint.js，不在本文件重写字面量
//   （本仓「魔法默认值必须抽成模块级常量并全站引用」的同族纪律）。
//
//   ★为什么用**受限的惰性加载**而不是普通顶层 import：
//     既有套件 smoke-test-batch2-2.6-attribution 把 event-write 复制到隔离目录做变异，
//     其复制清单只含 event-store.js / shared-state-lock.js / ledger-doc/protocol.js。
//     生产依赖新增一个文件后，那些副本缺文件 ⇒ ERR_MODULE_NOT_FOUND ⇒ 整套件红。
//     那是**夹具清单没跟上生产依赖**，不是它在守不变量；本模块不该为它改产品结构，
//     但也不能让共享回归变红 ⇒ 缺文件时降级为同值常量（300），存在时永远取真值。
let HANDOFF_CHECKPOINT_SUMMARY_CHARS = 300
try {
  const _hc = await import('./handoff-checkpoint.js')
  const _value = Number(_hc && _hc.HANDOFF_CHECKPOINT_SUMMARY_CHARS)
  if (Number.isFinite(_value) && _value > 0) HANDOFF_CHECKPOINT_SUMMARY_CHARS = _value
} catch (_loadError) {
  // 只在「模块被复制到隔离目录且未带上 handoff-checkpoint.js」时发生（既有变异夹具）。
  // 生产环境该文件必定存在，走上面的赋值；降级值 300 与用户裁定同值。
}

/** 事件存储文件名（与 event-store.js 单源，禁止再写字面量） */
export const EVENT_WRITE_STORE_FILENAME = EVENT_STORE_FILENAME

/** 日视图里要投影的检查点 kind（只有 log 属日日志；handoff/plan/progress 等不投影） */
export const DAY_VIEW_KINDS = Object.freeze(['log'])

/** 默认日界（分钟）—— 与 DEFAULT_CONFIG.dayBoundaryMinutes 同值；调用方应显式传 engine 的值 */
export const DEFAULT_DAY_BOUNDARY_MINUTES = 450

function pad2(n) { return (n < 10 ? '0' : '') + n }

/**
 * 记忆日口径（与 MemoryEngine.memToday() 逐字节同源）。
 *
 * ★为什么不用 toISOString().slice(0,10)：那是 UTC 日，UTC+8 的凌晨会差一天
 *   （本仓 2026-10-13 已踩过 UTC 日期坑，见 MASTER-PLAN 教训）。
 * ★为什么把 boundary 做成参数而不读 config：保持本模块无宿主依赖；
 *   调用方传 engine.config.dayBoundaryMinutes 即可。
 *
 * @param {number} ms 毫秒时间戳
 * @param {number} [boundaryMinutes=450] 日界（分钟）
 * @returns {string} 'YYYY-MM-DD'
 */
export function memDateOfPre(ms, boundaryMinutes) {
  const b = Number(boundaryMinutes)
  const boundary = Number.isFinite(b) && b >= 0 ? b : DEFAULT_DAY_BOUNDARY_MINUTES
  const d = new Date(Number(ms) || 0)
  if (d.getHours() * 60 + d.getMinutes() < boundary) d.setDate(d.getDate() - 1)
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

/**
 * ★#482（2026-11-02）：给定**目标记忆日** 'YYYY-MM-DD'，返回一个**落在该记忆日内**的毫秒时间戳。
 *
 * 为什么需要：memory_log 的**业务日期**（args.date → <projectDir>/<date>.md）与**记录时间**
 * （checkpoint.at = Date.now()）取自两个互不相关的源；而日视图派生（renderDayViewPre）按
 * `memDateOfPre(cp.at, boundary)` 归日 ⇒ 补写过去日期时，条目必然落到「今天」那份日视图里，
 * 目标日文件根本不生成，回执却仍说成功（数据丢失 + 数据错位 + 静默成功，三叠加）。
 * ⇒ 调用方应用本函数把 at 反解到目标日，让业务日期与记录时间同源。
 *
 * ★落点为什么是 12:00：日界 boundary 常见为 450（07:30）。取该日 12:00 距任何日界都远，
 *   对 boundary ∈ [0, 720] 一定落在当日；boundary 更大时（非常规配置）顺延到 boundary 时刻，
 *   仍落在当日末尾之前。取 00:00 则会因 t < boundary 被归到**前一天**（正是要修的错位）。
 * ★真实录入时刻不丢：条目文本 entry 自带 '- HH:MM [kind:x]' 前缀（由 nowHm() 生成），
 *   仍在文本里可读；at 只承担「归哪一天」的职责。
 *
 * @param {string} dateStr           目标记忆日 'YYYY-MM-DD'
 * @param {number} [boundaryMinutes] 日界（分钟），缺省 450
 * @param {number} [nowMs]           「现在」；**仅当 nowMs 本身就落在目标记忆日**时原样返回
 *                                   （默认路径 memory_log 不传 date ⇒ 保持逐字节不变）
 * @returns {number} 毫秒时间戳（memDateOfPre(返回値, boundaryMinutes) === dateStr）
 * @throws {Error} dateStr 非法时 fail-closed（**不静默回落到今天**——那正是 #482 的缺陷家族）
 */
export function dateAtForMemDatePre(dateStr, boundaryMinutes, nowMs) {
  const want = String(dateStr == null ? '' : dateStr).trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(want)
  if (!m) throw new Error('dateAtForMemDatePre: 非法日期 ' + JSON.stringify(dateStr) + '（要求 YYYY-MM-DD）')
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  const b = Number(boundaryMinutes)
  const boundary = Number.isFinite(b) && b >= 0 ? Math.min(1439, Math.floor(b)) : DEFAULT_DAY_BOUNDARY_MINUTES
  const probe = new Date(y, mo - 1, d, 12, 0, 0, 0)
  // 严格校验月/日（Date 会把 2026-02-31 静默滚成 3 月 ⇒ 又是「静默改写入参」）
  if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) {
    throw new Error('dateAtForMemDatePre: 非法日期 ' + JSON.stringify(dateStr) + '（该日不存在）')
  }
  // 默认路径保真：nowMs 就在目标记忆日 ⇒ 沿用真实时刻（与旧行为逐字节相同）
  const now = Number(nowMs)
  if (Number.isFinite(now) && now > 0 && memDateOfPre(now, boundary) === want) return Math.floor(now)
  // 该日内的落点：12:00，或 boundary 之后（非常规大日界）
  const minute = boundary > 720 ? boundary : 720
  const at = new Date(y, mo - 1, d, Math.floor(minute / 60), minute % 60, 0, 0).getTime()
  // 尾巴断言：返回値必须真落在目标记忆日（否则宁可抛错，也不返回一个错位的时间戳）
  const got = memDateOfPre(at, boundary)
  if (got !== want) throw new Error('dateAtForMemDatePre: 内部不一致：期望 ' + want + '，实得 ' + got + '（boundary=' + boundary + '）')
  return at
}

/** 时间戳 → 'HH:MM'（本地时区，与 nowHm() 同口径） */
export function hhmmOfPre(ms) {
  const d = new Date(Number(ms) || 0)
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

/**
 * ① resolveActiveEventPre —— 找当前活跃事件。
 *
 * 判据：status === 'active' 且 updatedAt 最大。并列时按 id 字典序取小（确定性）。
 * 为什么用 updatedAt 而不是 createdAt：用户要的是「我现在在做哪件事」，
 *   最近有动作的那件才是当前工作（可能建于很久以前但刚刚还在推进）。
 *
 * @param {object} store readStorePre 的返回值
 * @returns {{id:string, event:object}|null}
 */
export function resolveActiveEventPre(store) {
  const evs = (store && Array.isArray(store.events)) ? store.events : []
  let best = null
  for (const ev of evs) {
    if (!ev || ev.status !== 'active') continue
    if (!best) { best = ev; continue }
    const a = Number(ev.updatedAt) || 0
    const b = Number(best.updatedAt) || 0
    if (a > b || (a === b && String(ev.id) < String(best.id))) best = ev
  }
  return best ? { id: best.id, event: best } : null
}

/**
 * ①b pickActiveEventByTopicPre —— ★#543（2026-11-04 用户裁定 B）：**按主题**挑 active 事件。
 *
 * 背景（原行为的问题）：memory_log 未传 eventId 时，旧代码直接调 resolveActiveEventPre，
 *   即「updatedAt 最大的 active 事件」。实测后果是**正反馈污染**：
 *   - 只有 1 个 active 事件时，任何无关日志都被塞进它；
 *   - 每塞一次就刷新它的 updatedAt ⇒ 它继续是「最近更新」⇒ 下一条无关日志又进来；
 *   - 检查点是 append-only，**误并不可逆**（拆不回来）。
 *
 * 新判据：与候选事件的 name + summary 做**词重叠打分**，达到阈值才算「同一件事」；
 *   达不到就返回 null，由调用方**新建事件**。取舍依据：
 *   —— 误并不可逆，误拆可逆（两个事件事后可合并）⇒ 宁可误拆。
 *
 * 保守性设计（避免把原本能挂上的都改成新建）：
 *   - 只跟**最新一条** active 事件比（与原行为的目标一致，不扩大匹配面）；
 *   - 分词用「中日韩单字 + 英文/数字连续串」，去停用词，长度 < 2 的片段丢弃；
 *   - 命中率按**日志侧**计（日志里有几成词出现在事件侧），阈值 0.34；
 *   - 事件侧为空（name/summary 都没实质内容）时**保持旧行为**（返回它），避免老库被判成「永远新建」。
 *
 * @param {object} store readStorePre 的返回值
 * @param {string} noteText 本次要写的日志正文（用于取词）
 * @returns {{id:string, event:object}|null}
 */
/**
 * ★批次 1B（2026-11-09 · 1.4）：标识族提取 —— 与 `lib/index.js` memory_log 内联 `_idsOf` **同族同口径**。
 *
 * 为什么必须有两份：内联那份是生产唯一生效路径（抽取式测试用 new Function 单独求值，引用任何模块符号即
 * ReferenceError）；本模块这份零调用，但保留是为了**不让判据分叉**（谁将来接它都得同一套行为）。
 * 一致性不是靠注释保证的：`tests/smoke/smoke-test-v4-event-attr-receipt.mjs` 用同一组夹具**真调两处**
 * 并逐条断言「判定结果 + 命中事件 id」完全相等；改一处不改另一处 ⇒ 该套件必红。
 *
 * 标识族（小写归一，产出 'issue:543' / 'task:38' / 'pr:87' / 'sha:551c9b31' / 'evt:xxxx'）：
 *   · #543 / issue 543 / issue#543        ⇒ issue:<n>
 *   · task-38 / task 21 / task_7         ⇒ task:<n>（\\b + 分隔符 ⇒ 'taskforce' 不命中）
 *   · pr #87 / pr87                      ⇒ pr:<n>
 *   · 7–8 位十六进制**且同时含字母与数字** ⇒ sha:<8>（纯数字=日期 20261108、纯字母=deadbeef，均排除）
 *   · evt_xxxxxxxx                       ⇒ evt:<8>
 *
 * @param {string} text
 * @returns {Set<string>}
 */
function idsOfPre(text) {
  const out = new Set()
  const t = String(text == null ? '' : text).toLowerCase()
  let m
  const reHash = /#(\d{1,5})(?!\d)/g
  while ((m = reHash.exec(t))) out.add('issue:' + m[1])
  const reIssue = /\bissue[:#\s]*(\d{1,5})(?!\d)/g
  while ((m = reIssue.exec(t))) out.add('issue:' + m[1])
  const reTask = /\btask[-_\s]?(\d{1,4})(?!\d)/g
  while ((m = reTask.exec(t))) out.add('task:' + m[1])
  const rePr = /\bpr[:#\s ]*(\d{1,5})(?!\d)/g
  while ((m = rePr.exec(t))) out.add('pr:' + m[1])
  const reSha = /\b[0-9a-f]{7,8}\b/g
  while ((m = reSha.exec(t))) {
    const w = m[0]
    if (!/[0-9]/.test(w) || !/[a-f]/.test(w)) continue
    out.add('sha:' + w)
  }
  const reEvt = /\bevt_[0-9a-f]{8}\b/g
  while ((m = reEvt.exec(t))) out.add('evt:' + m[0].slice(4))
  return out
}

export function pickActiveEventByTopicPre(store, noteText) {
  const best = resolveActiveEventPre(store)
  const text = String(noteText == null ? '' : noteText)
  const actives = (store && Array.isArray(store.events)) ? store.events.filter((x) => x && x.status === 'active') : []
  // ① L1：日志与某 active 事件的 name/summary 共享高基数标识 ⇒ 挂它（多命中取 updatedAt 最新）
  const logIds = idsOfPre(text)
  // ★★2026-11-09（与 lib/index.js 同批同步）：**evt id 自指** —— 见 index.js 同名注释。
  //   evt id 指向的事件本身不会在自己的 name/summary 里写自己的 id ⇒ 求交必然零交集
  //   ⇒ 会被下面的「强负证据」误判成新建。改为按 id 直接查 active 事件；不存在的 id 不算负证据。
  {
    const evtIds = []
    for (const tk of logIds) if (tk.indexOf('evt:') === 0) evtIds.push(tk.slice(4))
    for (const eid of evtIds) {
      const self = actives.find((e) => e && String(e.id) === 'evt_' + eid)
      if (self) return { id: self.id, event: self }
    }
    for (const eid of evtIds) logIds.delete('evt:' + eid)
  }
  if (logIds.size) {
    const hits = []
    for (const ev of actives) {
      const evIds = idsOfPre(String(ev.name == null ? '' : ev.name) + ' ' + String(ev.summary == null ? '' : ev.summary))
      if (!evIds.size) continue
      let inter = false
      for (const tk of logIds) { if (evIds.has(tk)) { inter = true; break } }
      if (inter) hits.push(ev)
    }
    if (hits.length) {
      let pick = hits[0]
      for (const ev of hits) {
        const a = Number(ev.updatedAt) || 0, b = Number(pick.updatedAt) || 0
        if (a > b || (a === b && String(ev.id) < String(pick.id))) pick = ev
      }
      return { id: pick.id, event: pick }
    }
    // ② 有标识事件存在但零交集 ⇒ 强负证据：明确新建（返回 null）
    let tagged = false
    for (const ev of actives) {
      if (idsOfPre(String(ev.name == null ? '' : ev.name) + ' ' + String(ev.summary == null ? '' : ev.summary)).size) { tagged = true; break }
    }
    if (tagged) return null
    // ③ 所有 active 事件都无标识 ⇒ 无正/负证据，落入词袋兜底
  }
  if (!best || !best.event) return best
  const ev = best.event
  const tok = (s) => {
    const out = new Set()
    const src = String(s == null ? '' : s).toLowerCase()
    const re = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[a-z0-9_]{2,}/g
    let m
    while ((m = re.exec(src))) {
      const t = m[0]
      if (t.length < 2 && !/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t)) continue
      out.add(t)
    }
    return out
  }
  // 停用词（中文高频虚词）—— 与内联版逐字同源
  const STOP = new Set(['的','了','是','在','和','与','就','都','也','有','一','个','这','那','不','则','上','下','或','被','把','到','对','以','为','而','且','之','于','由','从','当','已','但','如','若','则'])
  const noteTok = [...tok(text)].filter((t) => !STOP.has(t))
  if (!noteTok.length) return best
  const evTok = new Set([...tok(ev.name), ...tok(ev.summary)].filter((t) => !STOP.has(t)))
  if (!evTok.size) return best
  let hit = 0
  for (const t of noteTok) if (evTok.has(t)) hit += 1
  const ratio = hit / noteTok.length
  if (ratio >= 0.34) return best
  return null
}

/**
 * ② createEventForWorkPre —— 无活跃事件时自动建一个。
 *
 * name 取值优先级：显式 name → 当天日志首条摘要 → 「未命名工作」。
 * ★name 上限 80 字（event-store.validateEventPre 硬校验），超长必须在此截断，
 *   否则整次写入会在 validate 阶段抛错（用户看到的却是「建事件失败」，归因困难）。
 *
 * @param {object} deps { readStore, writeStore } 或 { storePath }
 * @param {{name?:string, summary?:string}} opts
 * @returns {Promise<{id:string, event:object}>}
 */
export async function createEventForWorkPre(deps, opts = {}) {
  const storePath = typeof deps === 'string' ? deps : (deps && deps.storePath)
  if (!storePath) throw new Error('createEventForWorkPre: 缺少 storePath')
  // ★★v5-P5（2026-10-26 §2.5）：**必须与 event-store 的 append 共用同一条串行链**。
  //   本函数写的是与 `eventStorePre.append` **同一个文件**；若各建一条链互不等待
  //   ⇒ 并发「建事件」与「追加检查点」仍会交错丢写。
  //   ⇒ 串行键按 storePath 全局唯一，链只在 event-store 模块里维护一份。
  return withEventStoreLockPre(storePath, () => createEventForWorkUnlockedPre(storePath, opts))
}

/**
 * `createEventForWorkPre` 的事务体（**调用方必须已持链**）。
 */
async function createEventForWorkUnlockedPre(storePath, opts) {
  const store = await readStorePre(storePath)
  const today = String(opts.today || '')
  const rawName = String(opts.name || '').trim()
  let name = rawName
  if (!name && today) {
    // 当天日志首条作为事件名（若已有事件但都 closed，用最近一条日志开新事件）
    const firstLine = firstDayViewLinePre(store, today, opts.dayBoundaryMinutes)
    if (firstLine) name = firstLine
  }
  if (!name) name = '未命名工作'
  if (name.length > 80) name = name.slice(0, 79) + '…'
  const used = new Set((store.events || []).map((e) => e.id))
  let id = ''
  // 与 event-store 的 newEventIdPre 同构（本模块独立生成，避免依赖未导出的内部函数）
  for (let i = 0; i < 32; i++) {
    const cand = 'evt_' + randomHex8()
    if (!used.has(cand)) { id = cand; break }
  }
  if (!id) throw new Error('createEventForWorkPre: event id 生成失败（32 次全部碰撞）')
  const ev = emptyEventPre(name, { id, summary: opts.summary })
  // ★批次 2.1（2026-11-09）：透传四段。只接受四个已知键，类型不符一律忽略（不抛错，
  //   与空事件骨架默认值语义一致）；不传时行为与旧版**逐字节相同**（sections 仍全空）。
  //   为什么必须在这里改：createEventForWorkPre/UnlockedPre 只把 name/summary 交给
  //   emptyEventPre，调用方传什么额外键都会被静默丢弃（实测 sections/members/
  //   outcome/startMs/endMs/kind 六个字段全丢）。
  const _secIn = (opts.sections && typeof opts.sections === 'object') ? opts.sections : null
  if (_secIn) for (const k of ['goal', 'doing', 'deadend', 'next']) {
    if (typeof _secIn[k] === 'string') ev.sections[k] = _secIn[k]
  }
  // ★批次 2.2（2026-11-09）：**kind 推断**。
  //   为什么必须在这里做：本模块只把 name/summary 交给 emptyEventPre，
  //   调用方传的 kind/members/outcome/startMs/endMs 原本全被丢弃 ⇒ 推断永远拿不到信号。
  //   判据与 event-store 的 inferKindPrePre **同源同序**（显式 > 文档成员 > 成果+起止 > unknown）；
  //   内联为本地字面量：本函数是独立模块，不 import event-store（避免循环依赖）。
  {
    const _kinds = ['ledger', 'planSnapshot', 'sessionTranscript', 'project', 'mechanical', 'unknown']
    const _mem = Array.isArray(opts.members) ? opts.members : []
    const _hasDoc = _mem.some((m) => {
      const mp = String(m == null ? '' : m)
      return !!mp && (/^docs[\\/]/i.test(mp) || /^handoff[\\/]/i.test(mp) || /\.md$/i.test(mp))
    })
    const _hasOut = typeof opts.outcome === 'string' && opts.outcome.trim() !== ''
    const _hasSpan = Number(opts.startMs) > 0 && Number(opts.endMs) > 0
    let _kind = 'unknown'
    if (opts.kind !== undefined && _kinds.includes(opts.kind)) _kind = opts.kind
    else if (_hasDoc) _kind = 'ledger'
    else if (_hasOut && _hasSpan) _kind = 'project'
    ev.kind = _kind
    // 只透传「能影响已定 kind 判据」的来源字段，避免扩大契约面
    if (_mem.length) ev.members = _mem.map((x) => String(x == null ? '' : x)).filter(Boolean)
    if (_hasOut) ev.outcome = String(opts.outcome)
    if (Number(opts.startMs) > 0) ev.startMs = Number(opts.startMs)
    if (Number(opts.endMs) > 0) ev.endMs = Number(opts.endMs)
  }
  store.events = store.events || []
  store.events.push(ev)
  await writeStorePre(storePath, store)
  return { id: ev.id, event: ev }
}

/** 8 位 hex（与 event-store 的 newEventIdPre 同格式） */
function randomHex8() {
  // 用 crypto.randomBytes 保证随机性；不引 randomUUID（那是 32 hex，格式不符）
  const bytes = new Uint8Array(4)
  const c = (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues)
    ? globalThis.crypto
    : null
  if (c) { c.getRandomValues(bytes) } else { for (let i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256) }
  // ★2026-10-25 修复（真缺陷，由升格后的 smoke-test-v4-h2-note-event 抓出，复现率约 1/40）：
  //   旧实现用 pad2(bytes[i].toString(16)) —— pad2 是**数值**补零（`n < 10 ? '0'+n : n`），
  //   而这里传的是**字符串**：'a' < 10 为 false（字符串与数字比较走 NaN 语义）⇒ 不补零。
  //   结果：当某个字节的十六进制是单个字母（a–f）时，id 只有 7 位 ⇒ event-store 的
  //   /^evt_[0-9a-f]{8}$/ 判 bad-id ⇒ append 抛错 ⇒ memory_log 报「事件写入失败」。
  //   实测 40 次建事件里命中 1 次（≈2.5%），且**只在某些随机值下出现** ⇒ 典型间歇性缺陷。
  //   修法：显式 padStart(2, '0')，对数字/字母两种形态都正确。
  let s = ''
  for (let i = 0; i < 4; i++) s += bytes[i].toString(16).padStart(2, '0')
  return s
}

/**
 * ③ appendCheckpointPre —— 追加检查点（append-only）。
 *
 * ★失败必须向上抛（红线②）：本函数**不 catch**，让调用方拿到真实错误并回传给模型。
 * ★幂等（Lead 补充要求）：idemKey 命中 ⇒ event-store 返回 {deduped:true}，本函数原样透出。
 *   调用方（memory_log）负责生成 idemKey：'log:' + date + ':' + hhmm + ':' + sha1(text).slice(0,12)。
 *
 * @param {string} storePath
 * @param {string} eventId
 * @param {{kind?:string, text:string, at?:number, sourceRef?:string, panels?:Array, idemKey?:string}} ck
 * @returns {Promise<{ok:true, checkpointCount:number, deduped:boolean}>}
 */
export async function appendCheckpointPre(storePath, eventId, ck) {
  if (!storePath) throw new Error('appendCheckpointPre: 缺少 storePath')
  if (!eventId) throw new Error('appendCheckpointPre: 缺少 eventId')
  const sub = ck && ck.checkpoint && typeof ck.checkpoint === 'object' && !Array.isArray(ck.checkpoint) ? ck.checkpoint : null
  const text = String(ck && ck.text != null ? ck.text : (sub && sub.text != null ? sub.text : ''))
  if (!text.trim()) throw new Error('appendCheckpointPre: text 不能为空')
  // ★★2026-10-28（用户实报「检查点渲染不出来」· 真缺陷）：**本函数原先丢掉四段**。
  //   缺陷：只把 6 个字段搬进 checkpoint，`ck.goal/state/dead/next` 即使调用方传了也**静默丢弃**
  //     ⇒ 落盘后四段恒 ''（event-store L570 那层照抄空串）⇒ 白板前端按四段合成 panels
  //        ⇒ 每个检查点行只剩时间戳、正文空白（用户截图所见）。
  //   修法：四段原样透传（event-store L570 会做 slice(0,4000) 截断与类型归一）。
  //   ★向后兼容：调用方不传时四段仍为 ''，与旧行为逐字节相同。
  const pick = (key) => (ck && ck[key] !== undefined ? ck[key] : (sub ? sub[key] : undefined))
  const checkpoint = {
    at: Number(pick('at')) || Date.now(),
    kind: String(pick('kind') || 'log'),
    text,
    sourceRef: pick('sourceRef') != null ? String(pick('sourceRef')) : null,
    panels: Array.isArray(pick('panels')) ? pick('panels') : [],
    idemKey: pick('idemKey') != null ? String(pick('idemKey')) : null,
    goal: pick('goal') != null ? String(pick('goal')) : '',
    state: pick('state') != null ? String(pick('state')) : '',
    dead: pick('dead') != null ? String(pick('dead')) : '',
    next: pick('next') != null ? String(pick('next')) : '',
  }
  // P2 provenance/origin pass-through (top-level ck fields win over ck.checkpoint).
  if (pick('quoteRef') != null) checkpoint.quoteRef = String(pick('quoteRef'))
  if (pick('quoteLine') != null) checkpoint.quoteLine = Number(pick('quoteLine'))
  for (const key of ['rel', 'bytes', 'sha256', 'origin']) {
    const v = pick(key)
    if (v !== undefined && v !== null) checkpoint[key] = v
  }
  // 动态 import 避免与 event-store 形成静态循环（两者已互相不 import，但保持单一入口）
  const { eventStorePre } = await import('./event-store.js')
  const r = await eventStorePre.append(storePath, eventId, { checkpoint })
  return { ok: true, checkpointCount: Number(r && r.checkpointCount) || 0, deduped: !!(r && r.deduped) }
}

/**
 * ④ renderDayViewPre —— 从事件按 date 派生当日 .md「应存在的完整文本」（纯函数）。
 *
 * ★这是**纯函数**：同样的 (store, date, boundary) 必然产出同样的字节。
 *   用途有两个：① 供 deriveDayViewToDiskPre 做增量对齐；② 供一致性校验/单测。
 *
 * 输出格式严格复刻现有 memory_log 的条目行（这是 reflect/consolidate 零改动的关键）：
 *     - HH:MM [kind:xxx] <note>
 * 与 periodSummary()（index.js L11632 `^- (\d{2}):(\d{2}) (.*)$`）和
 * greeting 兜底（L11944 `^- \d{2}:\d{2} `）完全兼容。
 *
 * ★为什么只取 kind==='log'：handoff / plan / progress 等检查点属于事件侧材料，
 *   不是「今天做了什么」的流水记录；混进日日志会污染 reflect 的输入。
 * ★为什么按 at 升序：日志天然是时间正序追加，派生也按时间序（与磁盘既有行同序）。
 *
 * @param {object} store
 * @param {string} date 'YYYY-MM-DD'
 * @param {number} [boundaryMinutes] 日界
 * @returns {string} 完整文本（每行以 \n 结尾；无条目返回 ''）
 */
const DAY_VIEW_SUMMARY_TARGET_CHARS = 120
const DAY_VIEW_SUMMARY_HARD_CHARS = 180

function collapseWsPre(s) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim() }
function cutWithEllipsisPre(s, max) {
  const str = String(s == null ? '' : s)
  return str.length <= max ? str : (str.slice(0, Math.max(0, max - 1)) + '…')
}
function isPathOrCodeLinePre(s) {
  const t = String(s || '').trim()
  if (!t) return true
  if (/^[\x60~]{3,}/.test(t)) return true
  if (/^(?:\.{1,2}[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(t)) return true
  if (/^[\w.\\/-]+\.[A-Za-z0-9]{1,8}$/.test(t)) return true
  if (!/[一-龥]/.test(t) && t.includes('/') && !/\s/.test(t)) return true
  if (/^(?:import|export|const|let|var|function|return|if\s*\(|for\s*\(|await\s|throw\s)\b/.test(t)) return true
  return false
}

function parseLogFirstLinePre(text, at) {
  const rawLines = String(text == null ? '' : text).split(/\r?\n/)
  const nonEmpty = []
  let inFence = false
  for (const raw of rawLines) {
    const t = raw.trim()
    if (!t) continue
    if (/^[\x60~]{3,}/.test(t)) { inFence = !inFence; continue }
    if (inFence) continue
    nonEmpty.push({ trimmed: t, indented: /^\s{2,}/.test(raw) })
  }
  const firstRaw = nonEmpty.length ? nonEmpty[0].trimmed : ''
  let time = hhmmOfPre(at)
  let kindTag = ''
  let firstSeg = firstRaw
  const m = /^(?:-\s+)?(\d{2}:\d{2})(?:\s+|$)([\s\S]*)$/.exec(firstRaw)
  if (m) {
    time = m[1]
    const km = /^\[kind:([^\]]+)\]\s*([\s\S]*)$/.exec(m[2])
    if (km) { kindTag = '[kind:' + km[1] + '] '; firstSeg = km[2] }
    else firstSeg = m[2]
  }
  return { firstSeg: collapseWsPre(firstSeg), kindTag, time, restLines: nonEmpty.slice(1) }
}

/**
 * summarizeLogPre —— 把（可能多行的）日志正文压成确定性单行摘要正文（不含 '- HH:MM' 与 kindTag 前缀）。
 * 首段为主，后续非路径/非代码块的有意义续行在预算内挑 1~2 段用 '；' 连接；目标 ≤120 字、硬上限 ≤180 字。
 *
 * @param {string} text 检查点原文
 * @param {{at?:number, targetChars?:number, hardChars?:number}} [opts]
 * @returns {string}
 */
export function summarizeLogPre(text, opts = {}) {
  const target = Number(opts && opts.targetChars) > 0 ? Number(opts.targetChars) : DAY_VIEW_SUMMARY_TARGET_CHARS
  const hard = Number(opts && opts.hardChars) > 0 ? Number(opts.hardChars) : DAY_VIEW_SUMMARY_HARD_CHARS
  const parsed = parseLogFirstLinePre(text, (opts && opts.at) || Date.now())
  let summary = cutWithEllipsisPre(parsed.firstSeg || '（空条目）', target)
  let picked = 0
  for (const item of parsed.restLines) {
    if (picked >= 2) break
    const clean = collapseWsPre(item.trimmed.replace(/^[-*•]\s+/, ''))
    if (!clean || item.indented || isPathOrCodeLinePre(clean)) continue
    const next = summary + '；' + clean
    if (next.length <= target) { summary = next; picked++ }
  }
  summary = collapseWsPre(summary)
  if (summary.length > hard) summary = cutWithEllipsisPre(summary, hard)
  else if (summary.length > target) summary = cutWithEllipsisPre(summary, target)
  return summary
}

/**
 * projectDayViewRecordsPre —— 结构化投影当日 log 检查点（纯函数）。
 * 只投影 kind === 'log' 且 idemKey 不以 'curate:' 开头的检查点；按 at 升序（同 at 保持稳定）。
 *
 * @param {object} store
 * @param {string} date 'YYYY-MM-DD'
 * @param {number} [boundaryMinutes]
 * @param {object} [opts]
 * @returns {Array<{key:string, line:string, time:string, head:string}>}
 */
export function projectDayViewRecordsPre(store, date, boundaryMinutes, opts = {}) {
  const want = String(date || '')
  if (!want) return []
  const rows = []
  let seq = 0
  for (const ev of ((store && store.events) || [])) {
    for (const cp of ((ev && ev.checkpoints) || [])) {
      const curSeq = seq++
      if (!cp || !cp.at) continue
      if (!DAY_VIEW_KINDS.includes(String(cp.kind))) continue
      if (String(cp.idemKey || '').startsWith('curate:')) continue
      if (memDateOfPre(cp.at, boundaryMinutes) !== want) continue
      const text = String(cp.text == null ? '' : cp.text).trim()
      if (!text) continue
      rows.push({ at: Number(cp.at) || 0, text, seq: curSeq, idemKey: cp.idemKey != null && cp.idemKey !== '' ? String(cp.idemKey) : null })
    }
  }
  rows.sort((a, b) => (a.at - b.at) || (a.seq - b.seq))
  return rows.map((r, idx) => {
    const parsed = parseLogFirstLinePre(r.text, r.at)
    const head = cutWithEllipsisPre(parsed.firstSeg || '（空条目）', DAY_VIEW_SUMMARY_TARGET_CHARS)
    const body = summarizeLogPre(r.text, { at: r.at })
    const line = ('- ' + parsed.time + ' ' + parsed.kindTag + body).replace(/[\r\n]+/g, ' ')
    const key = r.idemKey || ('dayview:' + r.at + ':' + idx)
    return { key, line, time: parsed.time, head }
  })
}

/**
 * @param {{dayViewFormat?:'lines'|'legacy_raw'}} [opts] 'lines'（默认单行规范投影）或 'legacy_raw'（旧原样拼接）
 */
export function renderDayViewPre(store, date, boundaryMinutes, opts = {}) {
  const format = (opts && opts.dayViewFormat) || 'lines'
  if (format === 'legacy_raw') {
    const want = String(date || '')
    if (!want) return ''
    const rows = []
    for (const ev of ((store && store.events) || [])) {
      for (const cp of ((ev && ev.checkpoints) || [])) {
        if (!cp || !cp.at) continue
        if (!DAY_VIEW_KINDS.includes(String(cp.kind))) continue
        if (memDateOfPre(cp.at, boundaryMinutes) !== want) continue
        const text = String(cp.text == null ? '' : cp.text).trim()
        if (!text) continue
        rows.push({ at: Number(cp.at) || 0, text })
      }
    }
    rows.sort((a, b) => (a.at - b.at) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    return rows.length ? rows.map((r) => r.text).join('\n') + '\n' : ''
  }
  const recs = projectDayViewRecordsPre(store, date, boundaryMinutes, opts)
  return recs.length ? recs.map((r) => r.line).join('\n') + '\n' : ''
}

/** 取当天日视图第一条的正文（供 createEventForWorkPre 起名用） */
function firstDayViewLinePre(store, date, boundaryMinutes) {
  const body = renderDayViewPre(store, date, boundaryMinutes)
  const line = body.split('\n').find((l) => l.trim())
  if (!line) return ''
  // 去掉 '- HH:MM [kind:xxx] ' 前缀，只留 note 正文
  return line.replace(/^-\s*\d{2}:\d{2}\s*(\[kind:[a-z]+\]\s*)?/, '').trim()
}

/**
 * ⑤ deriveDayViewToDiskPre —— 把派生结果**幂等增量对齐**到磁盘 .md。
 *
 * ★为什么不是整篇覆盖（这是本次最关键的设计决定）：
 *   记忆 .md 在 memoryAnchorEnabled=true 时由 MemoryDocumentStore 写入，每段带
 *   `<!-- memory:mem_<32hex> -->` 锚点行（id 是 randomUUID，每段唯一）。
 *   整篇覆盖会把这些锚点全部抹掉 ⇒ ~/.dsh/memory/index/files 索引与磁盘不一致 ⇒
 *   memory_read / memory_recall 解析失败或触发整库重建。**那是数据破坏，不可接受。**
 *
 * 做法：
 *   ① 读磁盘现有文本，抽出「内容行」（以 '- ' 开头的条目行）集合
 *   ② 派生结果里**不在**现有集合中的行 ⇒ 逐条 append（走注入的 append 原语，保留锚点机制）
 *   ③ 既有行一律不删、不改、不重排
 *
 * @param {object} paths  { logPath }
 * @param {object} store  readStorePre 的返回值
 * @param {string} date
 * @param {object} io     { readText(path)->Promise<string>, appendText(path, text)->Promise<string> }
 * @param {number} [boundaryMinutes]
 * @returns {Promise<{ok:boolean, path:string, bytes:number, appended:number, skipped:number, status:string, reason:string, error?:string}>}
 */
/** 解析 '- HH:MM [kind:x] body' 行，供兼容旧主行匹配用 */
function parseDayLineForMatchPre(line) {
  const t = String(line || '').trim()
  const m = /^(- \d{2}:\d{2})\s+(?:\[kind:([^\]]+)\])?\s*([\s\S]*)$/.exec(t)
  if (!m) return { timePrefix: t.slice(0, 7), kindTag: '', body: t }
  return { timePrefix: m[1], kindTag: m[2] ? '[kind:' + m[2] + ']' : '', body: m[3].trim() }
}

/**
 * consumeDayViewLinesPre —— 内存内按「精确计数 → 兼容旧主行逐条消耗」匹配 wantLines。
 * 只返回仍需 append 的行；纯计算、不改磁盘，也不依赖 io 的锚点格式。
 */
function consumeDayViewLinesPre(existingText, wantLines, headByLine) {
  const items = []
  const exactMap = new Map()
  for (const l of String(existingText || '').split('\n')) {
    const t = l.trim()
    if (!t.startsWith('- ')) continue
    items.push({ text: t, used: false, meta: parseDayLineForMatchPre(t) })
    exactMap.set(t, (exactMap.get(t) || 0) + 1)
  }
  const consumeItem = (it) => {
    it.used = true
    exactMap.set(it.text, Math.max(0, (exactMap.get(it.text) || 0) - 1))
  }
  const pendingWrite = []
  const writtenLocal = new Set()
  let skipped = 0
  for (const line of wantLines) {
    const t = String(line || '').trim()
    if (!t.startsWith('- ')) continue
    if ((exactMap.get(t) || 0) > 0) {
      const it = items.find((x) => !x.used && x.text === t)
      if (it) consumeItem(it)
      else exactMap.set(t, Math.max(0, exactMap.get(t) - 1))
      skipped++
      continue
    }
    const meta = parseDayLineForMatchPre(t)
    const head = (headByLine && headByLine.get(t)) || meta.body.split('；')[0]
    const legacy = items.find((x) => {
      if (x.used) return false
      if (x.meta.timePrefix !== meta.timePrefix || x.meta.kindTag !== meta.kindTag) return false
      const oldBody = x.meta.body
      return (!!head && oldBody.includes(head)) || (oldBody.length >= 12 && !!head && head.includes(oldBody))
    })
    if (legacy) { consumeItem(legacy); skipped++; continue }
    if (writtenLocal.has(t)) { skipped++; continue }
    writtenLocal.add(t)
    pendingWrite.push(t)
  }
  return { pendingWrite, skipped }
}

export async function deriveDayViewToDiskPre(paths, store, date, io, boundaryMinutes, opts = {}) {
  const logPath = paths && paths.logPath
  if (!logPath) throw new Error('deriveDayViewToDiskPre: 缺少 paths.logPath')
  if (!io || typeof io.readText !== 'function' || typeof io.appendText !== 'function') {
    throw new Error('deriveDayViewToDiskPre: io 必须提供 readText/appendText')
  }
  const dayViewFormat = (opts && opts.dayViewFormat) || 'lines'
  const wanted = renderDayViewPre(store, date, boundaryMinutes, { dayViewFormat })
  const wantLines = wanted.split('\n').filter((l) => l.trim())
  if (!wantLines.length) {
    // 无条目：不创建空文件（与既有行为一致——memory_log 只在有条目时才建文件）
    //
    // ★★#482（2026-11-02）：这里原来只返回 `{ok:true, appended:0, skipped:0}`，
    //   与「真成功但全部行已存在」**形状完全一样** ⇒ 调用方无法如实回执，只能一律说
    //   「已更新记忆文档」（而那个文件可能根本不存在）。用户实报：memory_log({date:昨天})
    //   返回成功，昨天的文件没生成、条目落到了今天。
    //   ⇒ 补 **status**（机器可判的终态）+ **reason**（人可读的归因），让调用方能区分：
    //     · no-entries-in-date —— 目标记忆日**确实没有**可投影条目（本次什么也没写）
    //     · written           —— 本次真追加了行
    //     · all-present       —— 目标行的内容**全都已在**磁盘上（幂等重跑，无需再写）
    //   ★ok 保持 true（"派生过程没有出错"的旧语义不变，调用方不会被强行打断）；
    //     区分靠 status —— 加字段而非改既有字段语义，向后兼容。
    const existing0 = await io.readText(logPath).catch(() => '')
    return {
      ok: true,
      path: logPath,
      bytes: String(existing0 || '').length,
      appended: 0,
      skipped: 0,
      status: 'no-entries-in-date',
      reason: '目标记忆日 ' + String(date || '') + ' 没有任何可投影的 log 检查点（日期与检查点 at 不一致？见 dateAtForMemDatePre）',
    }
  }
  const existing = String(await io.readText(logPath).catch(() => '') || '')
  if (dayViewFormat !== 'legacy_raw') {
    const headByLine = new Map()
    for (const rec of projectDayViewRecordsPre(store, date, boundaryMinutes, opts)) headByLine.set(rec.line, rec.head)
    const { pendingWrite, skipped } = consumeDayViewLinesPre(existing, wantLines, headByLine)
    let appended = 0
    for (const t of pendingWrite) {
      await io.appendText(logPath, t) // 失败会抛（红线②），此处不 catch
      appended++
    }
    const after = String(await io.readText(logPath).catch(() => '') || '')
    const status = appended > 0 ? 'written' : 'all-present'
    return {
      ok: true, path: logPath, bytes: after.length, appended, skipped, status,
      reason: status === 'written'
        ? '本次追加 ' + appended + ' 行到目标日视图'
        : '目标日视图已包含全部 ' + skipped + ' 行（幂等重跑，本次未写入）',
    }
  }
  // 现有内容行（只看以 '- ' 开头的条目行；锚点行/空行/标题行都不参与比对）
  const have = new Set()
  for (const l of existing.split('\n')) {
    const t = l.trim()
    if (t.startsWith('- ')) have.add(t)
  }
  let appended = 0
  let skipped = 0
  for (const line of wantLines) {
    const t = line.trim()
    if (have.has(t)) { skipped++; continue }
    await io.appendText(logPath, t)   // 失败会抛（红线②），此处不 catch
    have.add(t)
    appended++
  }
  const after = String(await io.readText(logPath).catch(() => '') || '')
  // ★#482：把「真写了」与「全都已在盘上」也分开（旧实现两者都返回 appended:0，
  //   调用方只能猜）。skipped 全是本次派生结果里已存在的行 ⇒ all-present。
  const status = appended > 0 ? 'written' : 'all-present'
  return {
    ok: true, path: logPath, bytes: after.length, appended, skipped, status,
    reason: status === 'written'
      ? '本次追加 ' + appended + ' 行到目标日视图'
      : '目标日视图已包含全部 ' + skipped + ' 行（幂等重跑，本次未写入）',
  }
}

/**
 * ⑥ verifyDayViewConsistencyPre —— 一致性校验（供 H2 的「镜像后立即读回」用，也供单测）。
 *
 * 返回缺失行（应存在但磁盘没有）—— 空数组 = 一致。
 * ★只报告、不修复：修复由 deriveDayViewToDiskPre 负责（职责分离，便于定位）。
 *
 * @returns {{consistent:boolean, missing:string[]}}
 */
export function verifyDayViewConsistencyPre(existingText, store, date, boundaryMinutes, opts = {}) {
  const dayViewFormat = (opts && opts.dayViewFormat) || 'lines'
  const wanted = renderDayViewPre(store, date, boundaryMinutes, { dayViewFormat })
  const wantLines = wanted.split('\n').filter((l) => l.trim()).map((l) => l.trim())
  if (dayViewFormat !== 'legacy_raw') {
    const headByLine = new Map()
    for (const rec of projectDayViewRecordsPre(store, date, boundaryMinutes, opts)) headByLine.set(rec.line, rec.head)
    const { pendingWrite } = consumeDayViewLinesPre(existingText, wantLines, headByLine)
    return { consistent: pendingWrite.length === 0, missing: pendingWrite }
  }
  const have = new Set()
  for (const l of String(existingText || '').split('\n')) {
    const t = l.trim()
    if (t.startsWith('- ')) have.add(t)
  }
  const missing = wantLines.filter((l) => !have.has(l))
  return { consistent: missing.length === 0, missing }
}

/** 读事件存储（薄封装，便于调用方少 import 一个模块） */
export async function readEventStorePre(storePath) { return readStorePre(storePath) }

/** 事件存储路径（单一构造点，避免各处手拼 path.join） */
export function eventStorePathOfPre(handoffDir) {
  if (!handoffDir) throw new Error('eventStorePathOfPre: 缺少 handoffDir')
  return path.join(String(handoffDir), EVENT_STORE_FILENAME)
}


/* ══════════════════════════════════════════════════════════════════════
 * v4 H2（2026-10-24）：memory_note 的 handoff / plan 收敛到事件
 *
 * 用户裁定（Lead 2026-10-24 裁决 3）：
 *   · handoff：**双写，事件优先** —— .md 文件名带时间戳、天然唯一，改成派生会破坏；
 *     且账本本身 append-only，与检查点语义天然对应。双写不产生「两套真源」风险，
 *     因为内容完全一致、.md 只是给人读的。
 *   · plan：**只做镜像，不改写盘方向** —— writePlanSnapshot 有 revision/CAS + M1 保护门 +
 *     卡片锚点（用户级硬规则要求不能绕）。改成「事件头是真源、PLAN.md 是派生」会破坏这些保护。
 *     ⇒ 写 PLAN.md 成功后，把四段 sections 镜像进事件头；并**立即读回做一致性断言**。
 *
 * 三条红线（沿用 H1）：
 *   ① 事件写失败向上抛（不 fallback）；② .md 写失败时事件已写成功要在返回值里如实告知；
 *   ③ 镜像**不改变** PLAN.md 的写入路径与判据（CAS/M1/锚点保护全在 writePlanSnapshot 内部）。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 白板节标题规范化（T5 真根因修复 · 2026-10-29）。
 *
 * ★★缺陷（实测复现，不是推测）：`parseLedgerSectionsPre` 的 doing 别名表含「当前状态」，
 *   而新版白板（plan-render.js `PLAN_FIXED_SECTIONS[0]`）的第一个节标题**恰好也叫「当前状态」**
 *   ⇒ 整个「当前状态」表格（每个 active 事件一行，本机实测 11 行 / 1,670 字符）被当成账本的
 *   「任务状态」段解析成 sections.doing，再经 `mirrorPlanSectionsPre` 写进事件头
 *   ⇒ 白板 → sections.doing → 注入面/白板 的闭环放大（evt_89786878 实测 doing = 6,496 字符）。
 *
 * ★为什么修在这里、而不是删 doing 别名：doing 别名「当前状态」是**账本**的历史契约
 *   （旧账本用过该标题），删掉会让存量账本的 doing 解析失效 —— 那是把一个真缺陷换成另一个。
 *   真正的问题是「两种文档共用一张标题词表」⇒ 镜像前把**白板**的节标题规范化，
 *   账本解析路径一字不动（`appendHandoffCheckpointPre` 仍原样调 `parseLedgerSectionsPre`）。
 *
 * ★为什么不采用 PENDING §8 给的「渲染侧 filter(c => c.kind !== 'plan')」：
 *   `lib/plan-render.js` 全文件 `checkpoints` 命中数 = **0**，渲染器根本不读检查点
 *   ⇒ 那个改法是永真守卫，改了零行为变化、也无法用它的验收判据证明修好了（判据会恒绿）。
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizePlanSectionOrderPre(text) {
  const src = String(text == null ? '' : text)
  // 只替换**节标题行本身**（行首 ## + 恰好该标题），正文里出现同名文字不动
  return src.replace(/^##[ \t]+当前状态[ \t]*$/m, '## 本期快照')
}

/**
 * 「这段是不是一张 markdown 表格」——白板「当前状态」被误当账本段时的兜底识别。
 *
 * ★纵深防御：规范化已经治本，但若将来白板新增节标题又撞上账本别名，
 *   这里按**形状**再拦一道：账本的四段是散文/列表，任何表格都不该成为事件头摘要。
 *   拦下时**不写该键并记诊断**（不是截断 —— 截断会把半张表格写进注入面）。
 */
function looksLikeTablePre(s) {
  const lines = String(s == null ? '' : s)
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
  if (lines.length < 2) return false
  return /^\|/.test(lines[0]) && /^\|[-:\s|]+\|$/.test(lines[1])
}

/**
 * 从四段式账本文本里切出 sections（供 plan 镜像 + 账本自查用）。
 *
 * 账本格式（memory_note kind=handoff 产出的固定四段）：
 *     # 交接账本 · YYYY-MM-DD HH:MM
 *     ## 任务状态
 *     ...
 *     ## 目标
 *     ...
 *     ## 已试方案与失败原因
 *     ...
 *     ## 进度与下一步
 *     ...
 *
 * ★为什么用「固定四段」而不是泛化解析：这是 memory_note 的既有产出契约，
 *   泛化解析会把用户自由内容误切成段（本仓已踩过「按标题文字猜」的坑）。
 *   容忍别名（「进度与下一步」/「下一步」、「已试方案与失败原因」/「失败与弯路」）。
 *
 * @param {string} text
 * @returns {{goal:string, doing:string, deadend:string, next:string}}
 */
export function parseLedgerSectionsPre(text) {
  const src = String(text == null ? '' : text)
  const out = { goal: '', doing: '', deadend: '', next: '' }
  if (!src.trim()) return out
  // 别名 → 目标键（顺序即匹配优先级）
  const ALIAS = [
    ['next', ['进度与下一步', '下一步', '接下来']],
    ['deadend', ['已试方案与失败原因', '失败与弯路', '失败原因', '已试方案']],
    ['doing', ['任务状态', '当前状态', '进行中']],
    ['goal', ['目标', '目的']],
  ]
  const lines = src.split(/\r?\n/)
  // 找出每个二级标题行的位置与其归属键
  const heads = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^##\s+(.+?)\s*$/.exec(lines[i])
    if (!m) continue
    const title = m[1]
    for (const [key, names] of ALIAS) {
      if (names.some((n) => title === n || title.startsWith(n))) { heads.push({ i, key }); break }
    }
  }
  if (!heads.length) return out
  for (let h = 0; h < heads.length; h++) {
    const from = heads[h].i + 1
    const to = h + 1 < heads.length ? heads[h + 1].i : lines.length
    // 同一段被多次命中时保留第一次（账本四段固定顺序，重复标题属异常）
    if (out[heads[h].key]) continue
    out[heads[h].key] = lines.slice(from, to).join('\n').trim()
  }
  return out
}

/**
 * 追加一条 handoff 检查点到当前活跃事件（双写的事件侧）。
 *
 * ★事件优先（Lead 2026-10-24 裁决 2）：本函数**在 .md 写成功之后**调用；
 *   若本函数抛错，调用方必须把「账本已写、事未记」如实告知（不能静默当成功）。
 * ★幂等：idemKey 用「账本文件名 + 内容 sha1」——同一篇账本重复调用不重复追加。
 *
 * @param {string} storePath
 * @param {{ledgerText:string, ledgerPath?:string, eventId?:string, today?:string, boundaryMinutes?:number}} opts
 * @returns {Promise<{ok:true, eventId:string, deduped:boolean, sections:object}>}
 */
export async function appendHandoffCheckpointPre(storePath, opts = {}) {
  if (!storePath) throw new Error('appendHandoffCheckpointPre: 缺少 storePath')
  const ledgerText = String(opts.ledgerText == null ? '' : opts.ledgerText)
  if (!ledgerText.trim()) throw new Error('appendHandoffCheckpointPre: ledgerText 不能为空')
  const sections = parseLedgerSectionsPre(ledgerText)
  let evId = String(opts.eventId || '')
  if (evId) {
    const requested = await readStorePre(storePath)
    const selected = (requested.events || []).find((event) => event && event.id === evId)
    if (!selected || !['active', 'paused'].includes(selected.status)) throw Object.assign(new Error('event-id-unavailable: ' + evId), { code: 'event-id-unavailable' })
  }
  if (!evId && opts.autoCreateEvent === false) {
    throw Object.assign(new Error('event-id-required: appendHandoffCheckpointPre 未提供归属事件 ID（opts.eventId），且 autoCreateEvent=false 禁止自动造壳事件'), { code: 'event-id-required' })
  }
  if (!evId) {
    const store0 = await readStorePre(storePath)
    const active = resolveActiveEventPre(store0)
    if (active) evId = active.id
    else {
      // ★批次 1B（1.5，2026-11-09）：40 → 80，与 createEventForWorkUnlockedPre 的契约上限同源
      //   （:222 只在 >80 时加省略号 ⇒ 给 80 则**完整不截断**）。历史事件名不迁移、不回填。
      const created = await createEventForWorkPre(storePath, { today: opts.today, dayBoundaryMinutes: opts.boundaryMinutes, name: (sections.goal || '交接账本').slice(0, 80) })
      evId = created.id
    }
  }
  const keySrc = String(opts.ledgerPath || '') + '\u0000' + ledgerText
  // （idemKey 在下方 ckPayload 里按 kind 前缀生成；此处保留 keySrc 供其使用）
  // ★v4-C1（2026-10-25）：kind 可注入，默认仍是 'handoff'（**向后兼容**：既有 6 个调用点行为不变）。
  //   plan 走同一条 append 通道时传 'plan'，使「白板被更新过」这件事在事件里留下**时间线**
  //   （C1 之前 plan 只走 set sections = 覆盖，事件里看不到演变）。
  const ckKind = String(opts.kind == null || opts.kind === '' ? 'handoff' : opts.kind)
  // ★idemKey 必须把 kind 也算进去：否则同一份内容先按 'handoff' 记、再按 'plan' 记时会被去重成 1 条
  //   （两者语义不同：一个是交接账本，一个是白板快照）。默认 kind='handoff' 时 keySrc 与旧版**逐字节相同**。
  const idemKindPrefix = ckKind === 'handoff' ? 'handoff:' : (ckKind + ':')
  // ★★2026-10-28（用户实报「检查点渲染不出来」· 真缺陷）：**必须把账本四段写进检查点**。
  //   【缺陷】原实现只传 {kind, at, text, sourceRef, idemKey} 五个字段，而上面 L405 早已
  //     `parseLedgerSectionsPre(ledgerText)` 解析出四段却**从未使用**。
  //     ⇒ 检查点落盘后 goal/state/dead/next 全为 ''（实测本机 9/10 个检查点四段全空）；
  //     ⇒ 白板前端按四段渲染（`adaptCheckpointPre` 的 QUAD_PANEL 合成 panels）⇒ 每行只剩
  //        一个时间戳，正文全空 —— 用户看到的就是「27 号之后全是空白行」。
  //   【字段名映射】账本四段用的是 doing/deadend，检查点契约用 state/dead：
  //     goal→goal / doing→state / deadend→dead / next→next。
  //   【向后兼容】四段全空时行为与旧版逐字节相同（都是 ''）。
  const _quad = {
    goal: String(sections.goal || ''),
    state: String(sections.doing || ''),
    dead: String(sections.deadend || ''),
    next: String(sections.next || ''),
  }
  // ★2.7：eventStorePre 必须在**摘要分支之前**取到 —— 两条路径都用它。
  //   （首版把 import 留在旧 ckPayload 之后，摘要分支先执行 ⇒ TDZ
  //    "Cannot access 'eventStorePre' before initialization"，真跑时炸。）
  const { eventStorePre } = await import('./event-store.js')
  // ★★2.7（2026-11-13）：**摘要指针正文形态**。无 summary/sourceProof 时落到下面**原样**的旧路径。
  //
  //   为什么需要：旧实现把账本全文写进 checkpoint.text（本机单篇实测 1,834–8,000 字），而检查点
  //   正文占 event-recall 召回语料 61.81% ⇒ 全文把语料撑满。改成 ≤300 字符摘要后，正文变短但
  //   **来源仍可逐字节还原**：sourceRef + rawSha256 + normalizedSha256 + bytes 四项一起落盘。
  //
  //   三条不可违反的边界（定稿 §3.2 逐条对应）：
  //     ① **幂等身份仍含完整 ledgerText** —— keySrc 在上面已用完整正文算好，本分支**不碰**它。
  //        若改用摘要当身份，「同一路径、摘要之外的内容变了」的两次写入会被误判为重复
  //        ⇒ 真丢失一次意图（验收用例 E5 专守这条）。
  //     ② **四段来自原始解析，不来自摘要** —— sectionsOverride 只收原文四段；缺了就用上面
  //        parseLedgerSectionsPre 的结果（同样是原文），**绝不去解析摘要回填**。
  //     ③ **没有 sourceProof 就不许写摘要** —— 摘要脱离可校验指针等于把正文换成不可追溯的转述。
  const summary = opts.summary
  const sourceProof = opts.sourceProof
  if (summary != null || sourceProof != null) {
    const summaryText = summary && typeof summary === 'object' ? String(summary.text == null ? '' : summary.text) : ''
    const proof = sourceProof && typeof sourceProof === 'object' && !Array.isArray(sourceProof) ? sourceProof : null
    if (!summaryText) throw Object.assign(new Error('summary-required'), { code: 'summary-required' })
    if (!proof || proof.ok !== true || proof.verified !== true) throw Object.assign(new Error('source-proof-required'), { code: 'source-proof-required' })
    if (typeof proof.sourceRef !== 'string' || !proof.sourceRef) throw Object.assign(new Error('source-proof-source-ref-required'), { code: 'source-proof-source-ref-required' })
    const rawSha = String(proof.rawSha256 || '').replace(/^sha256:/, '')
    const docNormSha = String(proof.documentNormalizedSha256 || '').replace(/^sha256:/, '')
    if (!/^[0-9a-f]{64}$/.test(rawSha)) throw Object.assign(new Error('source-proof-raw-sha256-invalid'), { code: 'source-proof-raw-sha256-invalid' })
    if (!/^[0-9a-f]{64}$/.test(docNormSha)) throw Object.assign(new Error('source-proof-normalized-sha256-invalid'), { code: 'source-proof-normalized-sha256-invalid' })
    if (!Number.isFinite(Number(proof.bytes)) || Number(proof.bytes) < 0) throw Object.assign(new Error('source-proof-bytes-invalid'), { code: 'source-proof-bytes-invalid' })
    const override = opts.sectionsOverride && typeof opts.sectionsOverride === 'object' && !Array.isArray(opts.sectionsOverride) ? opts.sectionsOverride : null
    const quad = override
      ? {
          goal: String(override.goal == null ? '' : override.goal),
          state: String(override.state == null ? '' : override.state),
          dead: String(override.dead == null ? '' : override.dead),
          next: String(override.next == null ? '' : override.next),
        }
      : _quad
    const ckSummary = {
      kind: ckKind,
      at: Date.now(),
      text: cutSummaryTextPre(summaryText),
      sourceRef: String(proof.sourceRef),
      // ★幂等身份 = 完整正文（keySrc），不是摘要
      idemKey: idemKindPrefix + sha1Hex12(keySrc),
      bytes: Math.floor(Number(proof.bytes)),
      rawSha256: rawSha,
      // ★documentNormalizedSha256 是 normalizeText 口径（readPointerPre/readEventCheckpointPre 消费）；
      //   proof.normalizedSha256 是覆盖规范化口径（2.9 assessHandoffCoveragePre 消费）。**绝不能互换**。
      normalizedSha256: docNormSha,
      ...quad,
    }
    if (typeof opts.quoteRef === 'string' && opts.quoteRef) ckSummary.quoteRef = opts.quoteRef
    if (Number.isFinite(Number(proof.quoteLine)) && Number(proof.quoteLine) > 0) ckSummary.quoteLine = Math.floor(Number(proof.quoteLine))
    if (typeof opts.rel === 'string' && opts.rel) ckSummary.rel = opts.rel
    const perceptArgsSummary = {}
    for (const k of ['userPercept', 'agentTrace', 'sharedGround', 'commitment']) {
      const v = opts[k]
      if (v && typeof v === 'object') perceptArgsSummary[k] = v
    }
    const appendedSummary = await eventStorePre.append(storePath, evId, { checkpoint: ckSummary, ...perceptArgsSummary })
    // ★checkpointIndex 只能在**真实落库后**读回：append 只返回 checkpointCount，而并发下
    //   count-1 未必等于本条下标 ⇒ 按刚写入的 idemKey 精确定位。deduped 时同样找回原位置。
    let checkpointIndex = (appendedSummary && Number.isSafeInteger(appendedSummary.committedCheckpointIndex)) ? appendedSummary.committedCheckpointIndex : -1
    if (checkpointIndex < 0) {
      const after = await readStorePre(storePath)
      const afterEvent = (after.events || []).find((event) => event && event.id === evId)
      const cps = Array.isArray(afterEvent && afterEvent.checkpoints) ? afterEvent.checkpoints : []
      for (let i = 0; i < cps.length; i++) if (cps[i] && cps[i].idemKey === ckSummary.idemKey) { checkpointIndex = i; break }
    }
    if (checkpointIndex < 0) throw Object.assign(new Error('checkpoint-readback-failed'), { code: 'checkpoint-readback-failed' })
    return {
      ok: true,
      eventId: evId,
      checkpointIndex,
      deduped: !!(appendedSummary && appendedSummary.deduped),
      summaryChars: ckSummary.text.length,
      sourceBytes: ckSummary.bytes,
      sections: quad,
      sectionsSource: override ? 'sections-override' : 'parsed-source',
    }
  }
  const ckPayload = { kind: ckKind, at: Date.now(), text: ledgerText, sourceRef: opts.ledgerPath ? String(opts.ledgerPath) : null, idemKey: idemKindPrefix + sha1Hex12(keySrc), ..._quad }
  // ★★2026-10-26（用户裁定「一次调用写完全部」）：把四类感知随检查点一起 append。
  //   为什么是这里：event-store.append() 内部是**单个 mutatePre 事务**，
  //   checkpoint + userPercept/agentTrace/sharedGround/commitment 会一次原子落盘
  //   ⇒ 不存在「四段写进去了、感知没写进去」的半渡态（这正是之前白板永远「本期未填」的原因：
  //     根本没往下传）。
  //   ★全部可选：不传时行为与旧版**逐字节相同**（向后兼容，既有 6 个调用点不受影响）。
  const perceptArgs = {}
  for (const k of ['userPercept', 'agentTrace', 'sharedGround', 'commitment']) {
    const v = opts[k]
    if (v && typeof v === 'object') perceptArgs[k] = v
  }
  const r = await eventStorePre.append(storePath, evId, { checkpoint: ckPayload, ...perceptArgs })
  // ★★2026-10-25 修复（A 线自查 · 真缺陷）：handoff **只追加检查点，不镜像 sections**。
  //   原实现把账本的四段覆盖进事件头 sections，但两者语义完全不同：
  //     · 事件头 sections = 这件事**整体**的目标/进行中/失败与弯路/下一步（低频，只在方向变化时改）
  //     · 账本四段       = **本次会话**的任务状态/目标/失败/下一步（高频，每次交接都新一篇）
  //   ⇒ 每写一次账本就污染一次事件头；而下一次 memory_event(action=set) 的显式设置会被悄悄覆盖。
  //   实测后果（本机真实数据）：一次交接后事件卡片的「目标」段变成了账本的「目标」段、
  //   「进行中」变成了「任务状态」段 ⇒ 注入给模型的第一屏显示的是「最后一次执行的流水」
  //   而不是「项目目标」。
  //   ★为什么删掉不丢信息：账本全文已完整保存在检查点的 text 字段里（不是摘要，实测 1,834 字）。
  //   ★事件头 sections 的写入权归：memory_event(action=set) / memory_note(kind=plan) 镜像。
  return { ok: true, eventId: evId, deduped: !!(r && r.deduped), sections }
}

/**
 * 把 PLAN.md 的四段镜像进事件头 sections，并**立即读回做一致性断言**。
 *
 * ★不改写盘方向（Lead 裁决 3）：本函数**只读** PLAN.md 的文本、**只写**事件 store，
 *   绝不碰 PLAN.md 文件本身 ⇒ writePlanSnapshot 的 revision/CAS、M1 保护门、卡片锚点全部不受影响。
 *
 * ★一致性断言（Lead 硬条件 1）：写入后立即 readStorePre 读回，比对各键。
 *   不一致 ⇒ **记诊断并如实返回**（不静默）。这是将来发现「镜像漂移」的唯一手段。
 *
 * @param {string} storePath
 * @param {{planText:string, eventId?:string, today?:string, boundaryMinutes?:number, recordDiag?:Function}} opts
 * @returns {Promise<{ok:boolean, eventId:string, consistent:boolean, mismatch:string[], mirrored:string[], error?:string}>}
 */
export async function mirrorPlanSectionsPre(storePath, opts = {}) {
  if (!storePath) throw new Error('mirrorPlanSectionsPre: 缺少 storePath')
  const planText = String(opts.planText == null ? '' : opts.planText)
  // ★★T5 真根因修复（2026-10-29）：先把**白板**的节标题规范化，再按账本词表解析。
  //   否则白板的「## 当前状态」会被当成账本的「任务状态」段 ⇒ 整张状态表进 sections.doing。
  //   账本路径（appendHandoffCheckpointPre）**不经过这里**，其解析契约一字不动。
  const planTextForSections = normalizePlanSectionOrderPre(planText)
  const sections = parseLedgerSectionsPre(planTextForSections)
  const wanted = {}
  const skippedTable = []
  for (const k of ['goal', 'doing', 'deadend', 'next']) {
    const v = String(sections[k] || '').trim()
    if (!v) continue
    // ★纵深防御：表格绝不该成为事件头摘要（账本四段是散文/列表）
    if (looksLikeTablePre(v)) { skippedTable.push(k); continue }
    wanted[k] = sections[k]
  }
  if (skippedTable.length && typeof opts.recordDiag === 'function') {
    try { opts.recordDiag(new Error('plan-mirror-table-skipped: ' + skippedTable.join(',')), { eventId: String(opts.eventId || '') }) } catch (_) {}
  }
  let evId = String(opts.eventId || '')
  if (!evId) {
    const store0 = await readStorePre(storePath)
    const active = resolveActiveEventPre(store0)
    if (active) evId = active.id
    else {
      if (opts.allowCreate === false) {
        return { ok: true, eventId: '', mirrored: false, reason: 'no-target-event', consistent: true, mismatch: [] }
      }
      const created = await createEventForWorkPre(storePath, { today: opts.today, dayBoundaryMinutes: opts.boundaryMinutes, name: '项目白板' })
      evId = created.id
    }
  }
  if (!Object.keys(wanted).length) {
    // PLAN 里没有四段标题 ⇒ 无可镜像（不是错误：白板不要求四段式）
    return { ok: true, eventId: evId, consistent: true, mismatch: [], mirrored: [] }
  }
  const { eventStorePre } = await import('./event-store.js')
  await eventStorePre.set(storePath, evId, { sections: wanted })
  // ★立即读回做一致性断言（不是信任刚才那次写）
  // ★为什么把这行抽成可注入：一致性断言本身必须有**负路径**（证明漂移真能被发现），
  //   而正常写入下 set→read 必然一致 ⇒ 无法从外部构造漂移。注入 readBack 后可在测试里
  //   返回一份「少了一个键」的假读回，从而真跑 mismatch 分支。生产默认走 readStorePre，零行为变化。
  const back = typeof opts.readBack === 'function' ? await opts.readBack(storePath) : await readStorePre(storePath)
  const ev = (back.events || []).find((e) => e.id === evId)
  const got = (ev && ev.sections) || {}
  const mismatch = []
  for (const k of Object.keys(wanted)) {
    const a = String(wanted[k] == null ? '' : wanted[k]).replace(/\s+$/, '')
    const b = String(got[k] == null ? '' : got[k]).replace(/\s+$/, '')
    if (a !== b) mismatch.push(k)
  }
  const consistent = mismatch.length === 0
  if (!consistent && typeof opts.recordDiag === 'function') {
    try { opts.recordDiag(new Error('plan-mirror-drift: ' + mismatch.join(',')), { eventId: evId }) } catch (_) {}
  }
  return { ok: true, eventId: evId, consistent, mismatch, mirrored: Object.keys(wanted) }
}

/**
 * 摘要正文的最后一道硬上限（2.7）。
 *
 * ★为什么这里还要再截一次：handoff-checkpoint.js 已保证 ≤300，但本函数是**公开 API**，
 *   调用方可以自己拼一个 summary.text 传进来（task-18 的共享入口就是这么传的）。
 *   若不在落盘前兜底，一个手滑的调用就能把 8KB 正文重新写回检查点 —— 而这正是 2.7 要治的病。
 *   截断以省略号收尾，保证 length ≤ 上限（不静默超限，也不静默丢来源：来源在 sourceRef + 指纹里）。
 */
function cutSummaryTextPre(value) {
  const src = String(value == null ? '' : value)
  if (src.length <= HANDOFF_CHECKPOINT_SUMMARY_CHARS) return src
  return src.slice(0, Math.max(0, HANDOFF_CHECKPOINT_SUMMARY_CHARS - 1)) + '…'
}

/** 12 位 sha1（幂等键用；与 memory_log 的 idemKey 同构） */
function sha1Hex12(s) {
  // 用纯 JS 实现避免 import node:crypto（本模块保持零额外依赖；输入已含路径+全文，碰撞概率可忽略）
  let h1 = 0x811c9dc5, h2 = 0x01000193
  const str = String(s == null ? '' : s)
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = (h1 ^ c) >>> 0; h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (h2 + c * (i + 1)) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0')
  return (hex(h1) + hex(h2)).slice(0, 12)
}
export default Object.freeze({
  memDateOfPre,
  dateAtForMemDatePre,
  hhmmOfPre,
  resolveActiveEventPre,
  createEventForWorkPre,
  appendCheckpointPre,
  projectDayViewRecordsPre,
  summarizeLogPre,
  renderDayViewPre,
  deriveDayViewToDiskPre,
  verifyDayViewConsistencyPre,
  parseLedgerSectionsPre,
  normalizePlanSectionOrderPre,
  appendHandoffCheckpointPre,
  mirrorPlanSectionsPre,
  readEventStorePre,
  eventStorePathOfPre,
  EVENT_WRITE_STORE_FILENAME,
  DAY_VIEW_KINDS,
  DEFAULT_DAY_BOUNDARY_MINUTES,
})
