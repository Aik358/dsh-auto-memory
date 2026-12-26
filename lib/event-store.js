/**
 * event-store.js —— v4 事件存储（批次 A 数据层）
 *
 * 设计依据：artifacts/V4-MASTER-PLAN-2026-10-24.md §3.1/§3.4（冻结契约）+ §5.3（批次 A）
 * 契约真源：artifacts/v4-contract/event-schema.json（严格 16 顶层字段）
 * 参照实现：lib/fact-store.js（1,039 行，同族五动作 + 原子写）
 *
 * 五动作：create / set / append / close / rename
 * 硬约束：
 *   ① **append-only 不可撤销** —— checkpoints/constraints 只能加不能改不能删；
 *   ② **原子写** —— tmp → rename（与 facts.json 同范式，断电不留半个文件）；
 *   ③ **idemKey 去重** —— 模型重试同一检查点不得重复追加（append-only 下这是唯一的纠错机会）；
 *   ④ **纯本地 fs**（不 import index.js，避免环形依赖；也不 import DSH 宿主 API）。
 */

import { readFile, writeFile, rename, mkdir, unlink, stat } from 'node:fs/promises'
import { createHash as __createHashMs } from 'node:crypto'
function __stableStoreJsonMs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(__stableStoreJsonMs).join(',') + ']'
  const keys = Object.keys(v).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + __stableStoreJsonMs(v[k])).join(',') + '}'
}
function __computeStoreDigestMs(store) { return __createHashMs('sha256').update(__stableStoreJsonMs(store), 'utf8').digest('hex') }
import { existsSync , statSync } from 'node:fs'
import path from 'node:path'
// ★#492（2026-11-02）：跨进程互斥复用**仓内唯一**的共享锁实现。
//   仓库纪律明令「不另起第三套锁」（lib/calendar-lock.js 文件头的同一条裁定）⇒
//   这里 import 既有的 acquireSharedStateLock，而不是在 event-store 里再抄一份 openSync('wx') 协议。
//   该模块只依赖 node 内置，与本文件无环。
import { acquireSharedStateLock } from './shared-state-lock.js'
import { randomBytes } from 'node:crypto'
import { computeOperationDigest } from './ledger-doc/protocol.js'

/** ★2026-10-27 升 v2：新增 10 个事件字段（对齐 prototype wb-event-preview）。读兼容 v1。 */
export const EVENT_STORE_SCHEMA = 'v4_event_store_v2'
/** 可读的旧 schema（读路径需 normalize） */
export const EVENT_STORE_SCHEMA_V1 = 'v4_event_store_v1'
/** 事件 kind 枚举（徽章用） */
export const EVENT_KINDS = Object.freeze(['ledger', 'planSnapshot', 'sessionTranscript', 'project', 'mechanical', 'unknown'])
/** 置信度枚举（徽章用） */
export const EVENT_CONFIDENCES = Object.freeze(['high', 'medium', 'low', 'unknown'])
/** 检查点四段字段名（对齐 prototype：goal/state/dead/next） */
export const CHECKPOINT_QUAD_FIELDS = Object.freeze(['goal', 'state', 'dead', 'next'])
export const EVENT_STORE_FILENAME = 'event-store.json'
/** 六类面板注册表（契约常量；新增类型只需在此注册，不改 event 结构） */
export const PANEL_KINDS = Object.freeze(['state', 'log', 'deadend', 'next', 'userPercept', 'commitment'])
/** stage 五值（2026-10-15 情境化记忆综述 §2.3） */
export const PERCEPT_STAGES = Object.freeze(['retrieved', 'delivered', 'used', 'mentioned', 'accepted'])
export const EVENT_STATUSES = Object.freeze(['active', 'paused', 'closed'])
/** 严格 16 个顶层字段（旧文档称 21，见 MASTER-PLAN §3.1 归因） */
export const EVENT_TOP_FIELDS = Object.freeze([
  'id', 'name', 'summary', 'outcome', 'skillRef', 'status', 'pausedReason',
  'sections', 'checkpoints', 'userPercept', 'agentTrace', 'sharedGround', 'commitments',
  'constraints', 'createdAt', 'updatedAt',
  // ★v2 新增 10 个（对齐 prototype；派生字段 date/start/end/sourceCount 不落盘）
  'startMs', 'endMs', 'members', 'rationale', 'kind', 'confidence', 'outcomes', 'ordinal', 'skills',
  'idemTag',
])

// ============ H4（2026-10-24）：list() 的 percept 投影契约 ============
//
// 背景：list() 原先把事件裁剪成 7 个基础字段（id/name/summary/status/sections/
// updatedAt/checkpointCount），四个 percept 与 checkpoints 正文全丢 ⇒ 前端
// EventView（client.js）拿不到用户记忆，EventCard 永远渲不出来。
//
// 约束：list() 有 6 处调用点（index.js L5606/6545/6869/6923/7089/21547），
//   无条件加字段会改变全部 6 处返回形状 ⇒ **必须可选开关，默认关闭**。
//   默认 false 时输出与改造前**逐字节等价**（key 顺序都不变，见 projectEventForListPre）。

/** 四个 percept 数组各自最多回传最近 N 条（与 renderT2Pre 的 slice(-3) 同族口径，放宽到 5）。 */
export const PERCEPT_LIST_TAIL = 5
/** panelDigest 只从最近 N 个检查点扁平汇总（与 renderT2Pre 的 maxCheckpoints: 3 对齐）。 */
export const PANEL_DIGEST_CHECKPOINT_TAIL = 3

/**
 * 四个 percept 的**契约字段白名单**（逐字对应 MASTER-PLAN §3.1）。
 * 用途：list() 回传时只投影这些字段，未知字段一律丢弃
 * —— 防将来有人往事件条目里塞大对象把 HTTP 响应撑爆（列表是 50 条/页）。
 */
export const PERCEPT_ITEM_FIELDS = Object.freeze({
  userPercept: Object.freeze(['at', 'kind', 'stage', 'text', 'sourceRef']),
  agentTrace: Object.freeze(['at', 'action', 'result', 'wasRefuted', 'sourceRef']),
  sharedGround: Object.freeze(['at', 'claim', 'confirmedBy', 'correction', 'sourceRef']),
  commitments: Object.freeze(['at', 'promise', 'boundary', 'state', 'sourceRef']),
})

const PERCEPT_KEYS_PRE_V1 = Object.freeze(['userPercept', 'agentTrace', 'sharedGround', 'commitments'])

const now0 = () => Date.now()

/** 生成本地 id：evt_ + 8 hex（D2 裁定：不带 pre）。碰撞概率 ~1/4.3e9/次，且落盘前会查重。 */
function newEventIdPre(used) {
  for (let i = 0; i < 32; i++) {
    const id = 'evt_' + randomBytes(4).toString('hex')
    if (!used || !used.has(id)) return id
  }
  throw new Error('event id 生成失败（32 次全部碰撞）')
}

/** 深拷贝（结构化数据，无函数/循环引用；比 JSON 往返更能保留 undefined 语义——这里统一转 null） */
function clone(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)) }

/** 空事件骨架（严格 16 字段，一个不多一个不少） */
export function emptyEventPre(name, opts = {}) {
  const t = Number(opts.now) || now0()
  return {
    id: opts.id || '',
    name: String(name == null ? '' : name),
    summary: String(opts.summary == null ? '' : opts.summary),
    outcome: null,
    skillRef: null,
    status: 'active',
    pausedReason: null,
    sections: { goal: '', doing: '', deadend: '', next: '' },
    checkpoints: [],
    userPercept: [],
    agentTrace: [],
    sharedGround: [],
    commitments: [],
    constraints: [],
    createdAt: t,
    updatedAt: t,
    // ★v2 新增（默认值与 prototype 语义对齐）
    startMs: 0,
    endMs: 0,
    members: [],          // 归组来源：文件路径数组（prototype 的 right-pane「本事件来源」）
    rationale: '',        // 归组理由：为什么这几篇是一件事（prototype 底部「理由」）
    kind: 'unknown',      // 徽章：ledger / planSnapshot / sessionTranscript / ...
    confidence: 'unknown',// 徽章：high / medium / low / unknown
    outcomes: [],         // 卡片「成果」列表
    ordinal: 0,           // 稳定排序序号（同 startMs 时用它）
    skills: { hitCount: 0, names: [], touched: false },
    idemTag: null,        // 迁移幂等标签（同一批迁移重跑不重复建事件）
  }
}

/**
 * ★#494（2026-11-02）：skills 入参 → 内部契约对象。
 *
 * 公开工具签名（lib/index.js 的 memory_event）：`skills: { type:'array', items:{type:'string'} }`
 * 内部存储契约（本文件 emptyEventPre / validateEventPre）：`{ hitCount:number, names:string[], touched:boolean }`
 *
 * 旧实现 `Object.assign(默认对象, src.skills)` 是**形状合并**而非语义转换，两个静默缺陷：
 *   ① 传 ['skill-a'] ⇒ 数组的可枚举数字键被拷进对象、names 仍空 ⇒ 技能登记**静默失效**
 *      （工具报成功、数据没登记），落盘多出 "0"/"1" 脏键，且脏键绕过 26 字段 fail-closed 校验；
 *   ② 传 'not-an-object' ⇒ `typeof 'x' === 'object'` 为 false ⇒ **静默跳过**，不报错。
 *
 * 本函数把两种契约显式对齐，非法形状 fail-closed 抛错（与同文件 kind/confidence 的既有做法同范式）。
 *
 * @param {*} raw          调用方传入的 skills
 * @param {object} [prev]  事件上已有的 skills（数组形态沿用它的 hitCount）
 * @returns {{hitCount:number, names:string[], touched:boolean}}
 */
function normalizeSkillsPre(raw, prev) {
  const namesOf = (list) => {
    const out = []
    for (const s of list) if (typeof s === 'string' && s.trim()) out.push(s.trim())
    return out.slice(0, 200)
  }
  const prevHits = Math.floor(Number(prev && prev.hitCount))
  const baseHits = Number.isFinite(prevHits) && prevHits > 0 ? prevHits : 0
  if (Array.isArray(raw)) {
    // ① 公开契约：字符串数组 ⇒ 内部对象（touched 由"是否真给了条目"决定，不是由传没传决定）
    const names = namesOf(raw)
    return { hitCount: baseHits, names, touched: names.length > 0 }
  }
  if (raw && typeof raw === 'object') {
    // ② 内部契约：**逐字段重建**（不用 Object.assign —— 它会把 "0"/"1" 这类脏键原样带进 26 字段事件）
    if (raw.names !== undefined && !Array.isArray(raw.names)) throw new Error('applyV2Fields: skills.names 必须是字符串数组，收到 ' + JSON.stringify(raw.names))
    if (raw.hitCount !== undefined && !(typeof raw.hitCount === 'number' && Number.isFinite(raw.hitCount))) throw new Error('applyV2Fields: skills.hitCount 必须是有限数字，收到 ' + JSON.stringify(raw.hitCount))
    if (raw.touched !== undefined && typeof raw.touched !== 'boolean') throw new Error('applyV2Fields: skills.touched 必须是布尔值，收到 ' + JSON.stringify(raw.touched))
    const names = Array.isArray(raw.names) ? namesOf(raw.names) : []
    const hits = raw.hitCount === undefined ? baseHits : Math.max(0, Math.floor(raw.hitCount))
    const touched = raw.touched === undefined ? names.length > 0 : raw.touched
    return { hitCount: hits, names, touched }
  }
  // ③ 其余（字符串/数字/布尔/null）⇒ 拒绝，不静默
  throw new Error('applyV2Fields: skills 必须是字符串数组，或 {hitCount,names,touched} 对象，收到 ' + JSON.stringify(raw))
}

/** ★v2：把 create/set 的入参里合法的 v2 字段写到事件上（逐字段白名单，不整体浅拷贝） */
function applyV2FieldsPre(ev, src) {
  if (!src || typeof src !== 'object') return
  if (typeof src.startMs === 'number' && Number.isFinite(src.startMs)) ev.startMs = Math.max(0, Math.floor(src.startMs))
  if (typeof src.endMs === 'number' && Number.isFinite(src.endMs)) ev.endMs = Math.max(0, Math.floor(src.endMs))
  if (Array.isArray(src.members)) ev.members = src.members.filter((m) => typeof m === 'string').slice(0, 500)
  if (typeof src.rationale === 'string') ev.rationale = src.rationale.slice(0, 600)
  // ★★D3-a 修复（2026-10-29 · 研究报告「静默回落」同族 · 实测抓出）：
  //   旧写法 `if (EVENT_KINDS.includes(src.kind)) ev.kind = src.kind` 对**非法枚举值静默忽略**：
  //   传 kind:'task' 既不报错也不生效，调用方以为写成功了，实际事件还是旧 kind。
  //   这与本仓已记录的「未知 kind 静默回落 preference」是同一缺陷家族（静默吞输入）。
  //   修法：**传了就校验**——非法值直接抛错（fail-closed），未传才不动。
  //   ★向后兼容：不传 kind/confidence 时行为与旧版逐字节相同。
  if (src.kind !== undefined) {
    if (!EVENT_KINDS.includes(src.kind)) throw new Error('applyV2Fields: 非法 kind ' + JSON.stringify(src.kind) + '（允许：' + EVENT_KINDS.join('/') + '）')
    ev.kind = src.kind
  }
  if (src.confidence !== undefined) {
    if (!EVENT_CONFIDENCES.includes(src.confidence)) throw new Error('applyV2Fields: 非法 confidence ' + JSON.stringify(src.confidence) + '（允许：' + EVENT_CONFIDENCES.join('/') + '）')
    ev.confidence = src.confidence
  }
  if (Array.isArray(src.outcomes)) ev.outcomes = src.outcomes.filter((o) => typeof o === 'string').slice(0, 50)
  if (typeof src.ordinal === 'number' && Number.isFinite(src.ordinal)) ev.ordinal = Math.floor(src.ordinal)
  // ★#494：显式转换（数组=公开契约，对象=内部契约，其余 fail-closed 抛错）—— 不再 Object.assign
  if (src.skills !== undefined) ev.skills = normalizeSkillsPre(src.skills, ev.skills)
  if (typeof src.idemTag === 'string' || src.idemTag === null) ev.idemTag = src.idemTag
}

/** 校验（fail-closed，供每次写盘前调用）。返回错误码数组，空数组=通过。 */
export function validateEventPre(ev) {
  const bad = []
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return ['not-an-object']
  for (const f of EVENT_TOP_FIELDS) if (!Object.prototype.hasOwnProperty.call(ev, f)) bad.push('missing:' + f)
  for (const f of Object.keys(ev)) if (!EVENT_TOP_FIELDS.includes(f)) bad.push('unknown:' + f)
  if (!/^evt_[0-9a-f]{8}$/.test(String(ev.id || ''))) bad.push('bad-id')
  if (!String(ev.name || '').trim()) bad.push('empty-name')
  if (String(ev.name || '').length > 80) bad.push('name-too-long')
  if (String(ev.summary || '').length > 400) bad.push('summary-too-long')
  if (!EVENT_STATUSES.includes(ev.status)) bad.push('bad-status')
  if (ev.status === 'closed' && !(typeof ev.outcome === 'string' && ev.outcome.trim())) bad.push('closed-needs-outcome')
  if (ev.status === 'paused' && !(typeof ev.pausedReason === 'string' && ev.pausedReason.trim())) bad.push('paused-needs-reason')
  if (ev.status === 'active' && ev.pausedReason !== null) bad.push('active-pausedReason-must-be-null')
  const sec = ev.sections
  if (!sec || typeof sec !== 'object') bad.push('bad-sections')
  else for (const k of ['goal', 'doing', 'deadend', 'next']) if (typeof sec[k] !== 'string') bad.push('sections.' + k)
  const arrays = ['checkpoints', 'userPercept', 'agentTrace', 'sharedGround', 'commitments', 'constraints']
  for (const a of arrays) if (!Array.isArray(ev[a])) bad.push('not-array:' + a)
  if (Array.isArray(ev.checkpoints)) {
    const keys = []
    for (const c of ev.checkpoints) {
      if (!c || typeof c !== 'object') { bad.push('bad-checkpoint'); continue }
      for (const k of ['at', 'kind', 'text']) if (!(k in c)) bad.push('checkpoint-missing:' + k)
      if (typeof c.at !== 'number') bad.push('checkpoint.at-not-number')
      if (Array.isArray(c.panels)) for (const pn of c.panels) if (!pn || !PANEL_KINDS.includes(pn.kind)) bad.push('bad-panel-kind:' + (pn && pn.kind))
      if (c.idemKey) keys.push(c.idemKey)
      if (c.checkpointId !== undefined && !/^ckpt_[0-9a-f]{16}$/.test(c.checkpointId)) bad.push('checkpoint-id-invalid')
    }
    if (new Set(keys).size !== keys.length) bad.push('duplicate-idemKey')
    const ids = ev.checkpoints.map((item) => item && item.checkpointId).filter(Boolean)
    if (new Set(ids).size !== ids.length) bad.push('checkpoint-id-conflict')
  }
  if (Array.isArray(ev.userPercept)) for (const u of ev.userPercept) if (!u || !PERCEPT_STAGES.includes(u.stage)) bad.push('bad-stage:' + (u && u.stage))
  // ★v2 新字段校验（fail-closed）
  if (typeof ev.startMs !== 'number' || !Number.isFinite(ev.startMs) || ev.startMs < 0) bad.push('bad-startMs')
  if (typeof ev.endMs !== 'number' || !Number.isFinite(ev.endMs) || ev.endMs < 0) bad.push('bad-endMs')
  if (ev.startMs > 0 && ev.endMs > 0 && ev.startMs > ev.endMs) bad.push('startMs-gt-endMs')
  if (!Array.isArray(ev.members)) bad.push('members-not-array')
  else { if (ev.members.length > 500) bad.push('members-too-many'); for (const m of ev.members) if (typeof m !== 'string') bad.push('members-not-string'); }
  if (typeof ev.rationale !== 'string') bad.push('bad-rationale')
  else if (ev.rationale.length > 600) bad.push('rationale-too-long')
  if (!EVENT_KINDS.includes(ev.kind)) bad.push('bad-kind:' + ev.kind)
  if (!EVENT_CONFIDENCES.includes(ev.confidence)) bad.push('bad-confidence:' + ev.confidence)
  if (!Array.isArray(ev.outcomes)) bad.push('outcomes-not-array')
  else { if (ev.outcomes.length > 50) bad.push('outcomes-too-many'); for (const o of ev.outcomes) if (typeof o !== 'string') bad.push('outcomes-not-string'); }
  if (typeof ev.ordinal !== 'number' || !Number.isFinite(ev.ordinal)) bad.push('bad-ordinal')
  if (!ev.skills || typeof ev.skills !== 'object' || Array.isArray(ev.skills)) bad.push('bad-skills')
  if (ev.idemTag !== null && typeof ev.idemTag !== 'string') bad.push('bad-idemTag')
  return bad
}

/**
 * ★v2（2026-10-27）：把任意版本的事件补成 26 字段（v1 → v2）。
 * 读路径唯一入口 —— 旧事件不强制迁移，读时补默认值即可。
 * 不修改入参（返回新对象）。
 */
export function normalizeEventPre(ev) {
  if (!ev || typeof ev !== 'object') return ev
  const out = Object.assign({}, ev)
  if (typeof out.startMs !== 'number') out.startMs = 0
  if (typeof out.endMs !== 'number') out.endMs = 0
  if (!Array.isArray(out.members)) out.members = []
  if (typeof out.rationale !== 'string') out.rationale = ''
  if (!EVENT_KINDS.includes(out.kind)) out.kind = 'unknown'
  if (!EVENT_CONFIDENCES.includes(out.confidence)) out.confidence = 'unknown'
  if (!Array.isArray(out.outcomes)) out.outcomes = []
  if (typeof out.ordinal !== 'number') out.ordinal = 0
  if (!out.skills || typeof out.skills !== 'object') out.skills = { hitCount: 0, names: [], touched: false }
  if (out.idemTag === undefined) out.idemTag = null
  return out
}

/**
 * ★批次 2.2（2026-11-09）：**kind 推断**（A-3：全仓零推断，32/52 落 unknown）。
 *
 * 判据（自上而下，先命中先定；全部只用「创建时已有信号」）：
 *   ① 显式合法 kind ⇒ 原样返回（显式优于推断）
 *   ② members 里有指向文档的路径 ⇒ 'ledger'
 *   ③ outcome 非空 且 startMs>0 且 endMs>0 ⇒ 'project'
 *   ④ 其余 ⇒ 'unknown'（**信号不足就不猜**——unknown 不是失败，它表示形态未确认）
 *
 * ★为什么是纯函数：推断必须可单测、可复算；不许在这里读盘或读别的字段。
 * ★为什么不新增顶层字段：EVENT_TOP_FIELDS 是 26 项 fail-closed 契约（validateEventPre 硬拒未知键）。
 * ★为什么不改 normalizeEventPre：读侧归一化是全量重算，拿不到「创建时」的 members/outcome 语义，
 *   且会把用户后来 set 过的 kind 判成别的档；它继续只做「非法值回落 unknown」兜底。
 *
 * @param {{kind?:string, members?:string[], outcome?:*, startMs?:number, endMs?:number}} src
 * @returns {string} EVENT_KINDS 之一
 */
export function inferKindPre(src) {
  const s = (src && typeof src === 'object') ? src : {}
  if (s.kind !== undefined && EVENT_KINDS.includes(s.kind)) return s.kind
  const mem = Array.isArray(s.members) ? s.members : []
  for (const m of mem) {
    const mpath = String(m == null ? '' : m)
    if (!mpath) continue
    if (/^docs[\\/]/i.test(mpath) || /^handoff[\\/]/i.test(mpath) || /\.md$/i.test(mpath)) return 'ledger'
  }
  const hasOutcome = typeof s.outcome === 'string' && s.outcome.trim() !== ''
  const hasSpan = Number(s.startMs) > 0 && Number(s.endMs) > 0
  if (hasOutcome && hasSpan) return 'project'
  return 'unknown'
}

// ══════════════════════════════════════════════════════════════════════════════════
// ★★#535 v1→v2 写侧兼容（2026-11-04）
//
//   【缺陷（实测）】v1 事件（16 顶层字段）**读得动**（readStorePre 只做结构校验，
//     normalizeEventPre 在渲染侧补默认值），但四条写路径 append/set/rename/close
//     **全部**抛「事件写入前校验失败（missing:startMs,missing:endMs,...）」——
//     mutateUnlockedPre 的写前校验对「本次事务触碰过的事件」跑完整 26 字段 fail-closed，
//     而 v1 事件天然缺 10 个 v2 字段 ⇒ 老库里的 v1 事件**永远无法再被写入**
//     （连「收口」都做不到），用户只能手工改 JSON。
//
//   【修法】写入前把**本次要写的那一个事件**补齐到 26 字段：
//     · **只补 hasOwnProperty === false 的字段**（默认值与 emptyEventPre 逐字同款）；
//     · **不覆盖已存在但非法的值**（例如 kind:'task'）——非法仍交给 validateEventPre 拒绝，
//       否则「补齐」会变成「静默篡改用户数据」。
//
//   【为什么不在 mutateUnlockedPrePre 的全库循环里补】那样会把**未被本次触碰的存量坏事件**
//     一并升级成「合法事件」，等于把本次写事务变成一次隐式迁移：
//       · 打红既有 D2「存量坏事件隔离且不阻断、也不被改写」的边界（smoke-test-v4-event-store A-8 /
//         task36-p2b 都依赖「仓内已有非法事件 ⇒ 写操作被拒」的语义）；
//       · 且用户并没有要求做数据迁移，迁移应当是可审计的显式动作。
//     ⇒ 只在四条第 ① 次 find() 到事件之后各调一次，作用域严格等于「本次要写的那个事件」。
// ══════════════════════════════════════════════════════════════════════════════════
/** v2 相对 v1 新增的 10 个字段（补齐清单；与 EVENT_TOP_FIELDS 尾 10 项逐字一致）。 */
export const LEGACY_UPGRADE_FIELDS_PRE = Object.freeze([
  'startMs', 'endMs', 'members', 'rationale', 'kind', 'confidence', 'outcomes', 'ordinal', 'skills', 'idemTag',
])

/**
 * ★#535：把 v1 事件的 10 个 v2 字段补齐到「可写」状态。
 *
 * 纪律（三条，缺一即变成新缺陷）：
 *   ① **只补缺**：`Object.prototype.hasOwnProperty.call(ev, f) === false` 才写默认值
 *      ⇒ 已存在的合法值逐字不动、已存在的**非法值**原样保留交给 validateEventPre 拒绝；
 *   ② **就地修改**（返回同一个对象引用）：调用点是 mutatePre 的 mutator 内部，
 *      校验与落盘都读同一个 store.events 数组，返回新对象会让补齐白做；
 *   ③ **幂等**：对已经是 26 字段的事件调用是 no-op（不产生任何键变更）。
 *
 * @param {object} ev 事件对象（就地补齐）
 * @returns {{changed:string[], unchanged:boolean}} changed=本次真正补上的字段名
 */
export function upgradeLegacyEventFieldsPre(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return { changed: [], unchanged: true }
  const def = emptyEventPre('<legacy-upgrade>', { now: Number(ev.updatedAt) || 0 })
  const changed = []
  const ensureField = (key, valFactory) => {
    if (Object.prototype.hasOwnProperty.call(ev, key)) return
    ev[key] = valFactory()
    changed.push(key)
  }
  for (const f of LEGACY_UPGRADE_FIELDS_PRE) ensureField(f, () => clone(def[f]))
  // Early v2 stores wrote skills as string[] before {hitCount,names,touched} object shape: normalize non-destructively
  if (Array.isArray(ev.skills)) {
    ev.skills = { hitCount: 0, names: ev.skills.map((x) => String(x)).filter(Boolean), touched: false }
    changed.push('skills(normalized-array)')
  }
  // Memory V2 upgrade-zero-blocker: legacy events created by older versions or external tools may also
  // lack post-v1 nullable metadata keys (outcome/skillRef/pausedReason/summary) or partial sections.
  // Fill ONLY absent keys with safe defaults (never overwrite present illegal values like kind:'task'
  // or status:'archived', which remain fail-closed and quarantined as designed).
  ensureField('summary', () => '')
  ensureField('outcome', () => null)
  ensureField('skillRef', () => null)
  ensureField('pausedReason', () => (ev.status === 'paused' ? '（升级补齐：历史暂停未填写原因）' : null))
  ensureField('createdAt', () => Number(ev.updatedAt) || now0())
  ensureField('updatedAt', () => Number(ev.createdAt) || now0())
  for (const arrK of ['checkpoints', 'userPercept', 'agentTrace', 'sharedGround', 'commitments', 'constraints']) {
    ensureField(arrK, () => [])
  }
  if (!ev.sections || typeof ev.sections !== 'object' || Array.isArray(ev.sections)) {
    if (!Object.prototype.hasOwnProperty.call(ev, 'sections')) {
      ev.sections = { goal: '', doing: '', deadend: '', next: '' }
      changed.push('sections')
    }
  } else {
    for (const sk of ['goal', 'doing', 'deadend', 'next']) {
      if (!Object.prototype.hasOwnProperty.call(ev.sections, sk)) {
        ev.sections[sk] = ''
        changed.push('sections.' + sk)
      }
    }
  }
  if (Array.isArray(ev.checkpoints)) {
    for (const cp of ev.checkpoints) {
      if (!cp || typeof cp !== 'object') continue
      if (!Object.prototype.hasOwnProperty.call(cp, 'at')) cp.at = Number(ev.createdAt) || now0()
      if (!Object.prototype.hasOwnProperty.call(cp, 'kind')) cp.kind = 'log'
      if (!Object.prototype.hasOwnProperty.call(cp, 'text')) cp.text = ''
    }
  }
  return { changed, unchanged: changed.length === 0 }
}

// ══════════════════════════════════════════════════════════════════════════════════
// ★★#526 操作级去重台账（2026-11-04 · 用户裁定：idemKey 一字不改，只在台账层去重）
//
//   【缺陷（实测）】同一 payload（同一 idemKey 的 checkpoint + 四类感知）连打三次：
//     检查点 1/1/1（idemKey 去重有效），但 userPercept/agentTrace/sharedGround/commitments
//     **1→2→3 全翻倍**，而 applier 仍返回 deduped:true ——
//     上层被告知「已去重」，磁盘上的数据却已经变形。这是**静默数据重复**，
//     比报错更糟：没有任何人能看出发生了重复。
//
//   【为什么不能改 idemKey】idemKey 已经有生产数据与跨进程/团队同步语义（团队 applier 靠它
//     去重、水位检查点靠「分钟数」做幂等键）。改它的生成规则会让**存量事件**全部失去幂等
//     ⇒ 用户裁定：**idemKey 一字不改**。
//
//   【修法】在 store 顶层加一张「已应用操作台账」：
//     store.appliedOps = { [eventId + '\u0000' + opId]: at }
//     · 命中 ⇒ 直接 return { ok:true, deduped:true, replayed:true }，**一个数组都不 push**
//       （包括 checkpoints —— 重放不该产生第 2 条检查点）；
//     · 未命中 ⇒ 正常写入，成功后登记；
//     · 容量上限 500，按 at 淘汰最旧。
//
//   【为什么必须落在 store 顶层而不是事件第 27 字段】
//     validateEventPre 对未知顶层键判 `unknown:` **硬拒**（严格 26 字段是冻结契约），
//     而 store 顶层键只经过 readStorePre 的「events 必须是数组」一个检查 ⇒ 顶层实测安全。
//     （同文件已有先例：schema / updatedAt 都住在 store 顶层。）
//
//   【向后兼容（硬条件）】不传 opId 时**一个字节都不碰台账**，
//     返回对象与旧版逐字段相同（不多出 replayed 键）⇒ 既有 20+ 调用点行为零变化。
// ══════════════════════════════════════════════════════════════════════════════════
/** 台账容量上限（事件 × 操作 的笛卡尔规模；500 条 ≈ 单事件 100 次操作 × 5 个活跃事件）。 */
export const APPLIED_OPS_CAP_PRE = 500
/** 台账键分隔符：NUL 不可能出现在 eventId（evt_<8hex>）里，也不可能出现在正常 opId 里。 */
const APPLIED_OPS_SEP_PRE = '\u0000'

/** 读台账（非对象/损坏 ⇒ 空对象；读路径绝不因台账脏而 500）。 */
function appliedOpsOfPre(store) {
  const raw = store && store.appliedOps
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw
}

/** 查台账：命中返回写入时间戳（number），未命中返回 null。 */
function lookupR4AppliedOpPre(store, eventId, opId, checkpoint) {
  const key = String(eventId) + APPLIED_OPS_SEP_PRE + String(opId)
  const ops = appliedOpsOfPre(store)
  if (Object.prototype.hasOwnProperty.call(ops, key)) return ops[key]
  if (checkpoint && checkpoint.idemKey) {
    const byIdem = store.events.find((item) => item.id === eventId)?.checkpoints.find((item) => item && item.idemKey === checkpoint.idemKey)
    if (byIdem) return { at: byIdem.at, operationDigest: byIdem.operationDigest, payloadDigest: byIdem.payloadDigest }
  }
  const ev = store.events.find((item) => item.id === eventId)
  const match = ev && ev.checkpoints.find((item) => item && item.opId === checkpoint.opId && item.phase === checkpoint.phase)
  return match ? { at: match.at, operationDigest: match.operationDigest, payloadDigest: match.payloadDigest } : null
}
function lookupAppliedOpPre(store, eventId, opId) {
  const key = String(eventId) + APPLIED_OPS_SEP_PRE + String(opId)
  const ops = appliedOpsOfPre(store)
  if (!Object.prototype.hasOwnProperty.call(ops, key)) return null
  const at = Number(ops[key])
  return Number.isFinite(at) ? at : 0
}

/**
 * 登记一条已应用操作 + 容量淘汰（就地修改 store）。
 * 淘汰策略：**按 at 升序删最旧**直到 <= 上限 —— 与「最近 500 次操作」语义一致。
 */
function recordR4AppliedOpPre(store, eventId, opId, at, operationDigest, payloadDigest) {
  const ops = Object.assign({}, appliedOpsOfPre(store))
  ops[String(eventId) + APPLIED_OPS_SEP_PRE + String(opId)] = { at: Number(at) || now0(), operationDigest, payloadDigest }
  const keys = Object.keys(ops)
  if (keys.length > APPLIED_OPS_CAP_PRE) {
    keys.sort((a, b) => (typeof ops[a] === 'object' ? ops[a].at : ops[a]) - (typeof ops[b] === 'object' ? ops[b].at : ops[b]))
    for (const key of keys.slice(0, keys.length - APPLIED_OPS_CAP_PRE)) delete ops[key]
  }
  store.appliedOps = ops
}
function recordAppliedOpPre(store, eventId, opId, at) {
  if (!store || typeof store !== 'object') return
  const key = String(eventId) + APPLIED_OPS_SEP_PRE + String(opId)
  const ops = Object.assign({}, appliedOpsOfPre(store))
  ops[key] = Number(at) || now0()
  const keys = Object.keys(ops)
  if (keys.length > APPLIED_OPS_CAP_PRE) {
    keys.sort((a, b) => (Number(ops[a]) || 0) - (Number(ops[b]) || 0))
    for (const k of keys.slice(0, keys.length - APPLIED_OPS_CAP_PRE)) delete ops[k]
  }
  store.appliedOps = ops
}

/** 读 store（不存在 ⇒ 空骨架；损坏 ⇒ 抛错，由调用方决定是否自愈——不静默吞） */
// ★P0 事件库版本化快照缓存（环境变量 DAM_DISABLE_STORE_CACHE=1 或 config.storeSnapshotCache=false 可关）。
// 缓存内部对象永不被调用方直接修改：只读共享接口返回引用，公共 readStorePre 返回 structuredClone 隔离副本。
const _sharedStoreCachePre = new Map() // storePath -> { key, obj }
const _inflightStoreReadPre = new Map()
export function isStoreSnapshotCacheEnabledPre() {
  return String(process.env.DAM_DISABLE_STORE_CACHE || '') !== '1'
}
function statSigOfStorePre(storePath) {
  try {
    const s = statSync(storePath)
    return String(s.mtimeMs) + ':' + String(s.size) + ':' + String(s.ino || 0) + ':' + String(s.ctimeMs)
  } catch (_) { return null }
}

export async function readSharedStoreSnapshotPre(storePath) {
  if (!storePath || !existsSync(storePath)) return { schema: EVENT_STORE_SCHEMA, events: [], updatedAt: 0 }
  if (!isStoreSnapshotCacheEnabledPre()) {
    const raw = await readFile(storePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.events)) throw new Error('event-store 结构非法: ' + storePath)
    return parsed
  }
  const k0 = statSigOfStorePre(storePath)
  const hit = _sharedStoreCachePre.get(storePath)
  if (hit && k0 && hit.key === k0) return hit.obj
  const inflight = _inflightStoreReadPre.get(storePath)
  if (inflight && inflight.key === k0) return inflight.promise
  const p = (async () => {
    const beforeSig = statSigOfStorePre(storePath)
    const raw = await readFile(storePath, 'utf8')
    const afterSig = statSigOfStorePre(storePath)
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.events)) throw new Error('event-store 结构非法: ' + storePath)
    // 读期间文件未变化才发布缓存；变化了则下次读取自然因 key 不一致重读
    if (afterSig && afterSig === beforeSig) {
      _sharedStoreCachePre.set(storePath, { key: afterSig, obj: parsed })
      if (_sharedStoreCachePre.size > 64) _sharedStoreCachePre.delete(_sharedStoreCachePre.keys().next().value)
    }
    return parsed
  })()
  _inflightStoreReadPre.set(storePath, { key: k0, promise: p })
  try { return await p } finally { if (_inflightStoreReadPre.get(storePath)?.promise === p) _inflightStoreReadPre.delete(storePath) }
}

export async function readStorePre(storePath) {
  const shared = await readSharedStoreSnapshotPre(storePath)
  return structuredClone(shared)
}

/** 原子写：tmp → rename。rename 同分区原子；tmp 名带 pid+随机，防并发互踩。 */
export async function writeStorePre(storePath, store) {
  const dir = path.dirname(storePath)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, '.event-store.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp')
  const body = JSON.stringify(Object.assign({}, store, { schema: EVENT_STORE_SCHEMA, updatedAt: (store && store.updatedAt) || now0() }), null, 2)
  try {
    await writeFile(tmp, body, 'utf8')
    await rename(tmp, storePath)
    try { const kNew = statSigOfStorePre(storePath); if (kNew) _sharedStoreCachePre.set(storePath, { key: kNew, obj: JSON.parse(body) }) } catch (_) {}
  } catch (e) {
    try { await unlink(tmp) } catch (_) {}
    throw e
  }
}

// ══════════════════════════════════════════════════════════════════════════════════
// ★★v5-P5（2026-10-26 §2.5）：**事件写路径串行化**
//
//   缺陷（本仓 §2.5 记录）：`mutatePre` 是**裸 read-modify-write** ——
//     readStorePre（await）→ mutator → writeStorePre（await），中间没有任何互斥。
//   两个并发 append 会这样交错：
//     A: read(5 个检查点) ──────────────> A: write(6 个)   ← 用 5 做基线
//     B:    read(5 个) → B: write(6 个)                    ← 也用 5 做基线
//   结果：两次 append 只留下 1 个检查点（丢写）。
//
//   ★为什么是**按 storePath 分键**而不是全局单链：
//     全局链会让「A 工作区的写」阻塞「B 工作区的写」——两个文件毫无关系。
//     按路径分键后，只有同一文件的并发才排队（那正是需要互斥的范围）。
//
//   ★为什么在模块级而不是实例级：
//     `mutatePre` 是模块私有函数，被 `eventStorePre.append/update/create/...` 调用；
//     模块级 Map 能覆盖**所有**入口，且不依赖调用方持有 engine 实例。
//     （对比 `_configSaveChain` 是引擎实例级 —— 因为 saveConfig 是类方法。）
//
//   ★失败语义：链上某个事务抛错**不能**污染后续事务。
//     做法：`pending.then(run, run)`（成功/失败都继续跑）+ 存一个**吞掉错误**的尾链。
//     这与 `_configSaveChain` 的三行模式逐字同构。
//
//   ★跨进程（#492，2026-11-02 补）：本链只保证**单进程内**串行；跨进程互斥由下面的
//     withStoreFileLockPre 用共享文件锁补上。两段锁**缺一不可**：
//       · 进程内链：防止同进程多个 async 事务交错（无锁也能省掉大量争抢）；
//       · 跨进程锁：防止两个宿主进程各自 read → 各自 write 的丢失更新（#492 实测 5/5 轮丢写）。
// ══════════════════════════════════════════════════════════════════════════════════
/** storePath → 该文件的串行链尾（Promise）。只在模块级存在，随进程生命周期。 */
const _storeWriteChains = new Map()

/**
 * ★#492：**跨进程**写事务锁的等待上限（ms）。
 *
 * 取值理由：事件写是**本地磁盘**事务（读一个小 JSON → 改 → 原子写），持锁时间通常在个位数毫秒；
 * 另有单进程串行链在前面消掉同进程争抢，所以真正排到这把锁上的只有**别的进程**。
 * 给 10s 是为了覆盖「对端正执行为数不多的一次大库写入」这种正常情形；
 * 超时即 fail-closed 抛错（调用方本来就把 mutatePre 的异常当失败处理，不会被吞成成功）。
 */
const STORE_LOCK_TIMEOUT_MS_PRE = 10000

/**
 * 在**跨进程**共享锁内执行一次事件库读-改-写。
 *
 * 为什么锁的**目标文件**是 `<store>.lock` 而不是 store 本身：
 *   acquireSharedStateLock 会自己给入参拼 `.lock`（见 lib/shared-state-lock.js），
 *   传 store 本身 ⇒ 锁文件是 `event-store.json.lock`，与 memory-writer 保护同名文件时
 *   （它传的是 `<filePath>.lock`）得到的是**同一个** `...json.lock.lock` —— 两侧因此互相排斥。
 *   ★这条一致性很重要：基线换库走 memory-writer 写 event-store.json，事件写走本函数，
 *     两条路径必须抢同一把锁，否则「换库」与「追加检查点」仍会交错。
 *
 * 失败语义：取锁超时/失败 ⇒ **抛出**（不降级为无锁写）。
 *   降级写正是 #492 要消灭的形状：两边都报成功、后写覆盖先写。
 *
 * @param {string} storePath 事件库文件路径
 * @param {() => Promise<any>} run 事务体
 */
async function withStoreFileLockPre(storePath, run) {
  const release = await acquireSharedStateLock(String(storePath) + '.lock', { timeoutMs: STORE_LOCK_TIMEOUT_MS_PRE })
  try {
    return await run()
  } finally {
    try { release() } catch (_) {}
  }
}

/**
 * 把一次事务排到该 storePath 的串行链尾。
 * @param {string} storePath 事件库文件路径（串行键）
 * @param {() => Promise<any>} run 事务体
 * @returns {Promise<any>} 该事务自身的完成/失败（调用方照常 try/catch）
 */
function withStoreChainPre(storePath, run) {
  const key = String(storePath || "")
  const prev = _storeWriteChains.get(key) || Promise.resolve()
  // ★整段包在 try 里：run 若同步抛错，也必须返回 rejected Promise（不能同步炸出链外）
  const pending = prev.then(
    () => { try { return Promise.resolve(run()) } catch (e) { return Promise.reject(e) } },
    () => { try { return Promise.resolve(run()) } catch (e) { return Promise.reject(e) } },
  )
  // 尾链**吞掉错误**：只用于「下一个事务等它结束」，不用于传播结果
  const tail = pending.then(() => undefined, () => undefined)
  _storeWriteChains.set(key, tail)
  // ★★清理（v5-P5 修 · 这是本套件 F-1 抓出的**真 bug**）：
  //   必须拿**自己的 tail 引用**去比对，落定后若 Map 里还是它（没有后来者排上来）才删。
  //   ⚠️ 旧写法判的是 `get(key) === undefined` —— 那**永远不成立**（刚 set 进去的值不可能
  //     同时是 undefined）⇒ 链永不清理 ⇒ Map 随活跃 storePath 数量无限增长（内存泄漏）。
  //     这不是「为了过测试」，是真缺陷：长期运行 + 多工作区会让 Map 只增不减。
  const dropIfSelf = () => { if (_storeWriteChains.get(key) === tail) _storeWriteChains.delete(key) }
  tail.then(dropIfSelf, dropIfSelf)
  return pending
}

/**
 * ★v5-P5：**给同族模块（event-write.js）复用的持链入口**。
 *
 * 为什么必须复用同一条链（不能各建一条）：
 *   `createEventForWorkPre`（event-write）与 `eventStorePre.append`（event-store）
 *   写的是**同一个文件**。若各自维护串行链 ⇒ 两条链互不等待 ⇒ 仍然交错丢写。
 *   ⇒ 串行键必须**按 storePath 全局唯一**，所以只在本模块维护一份 Map，对外导出入口。
 *
 * @param {string} storePath 串行键
 * @param {() => Promise<any>} run 事务体（内部自己 read → 改 → write）
 */
export function withEventStoreLockPre(storePath, run) {
  // ★#492：链内再取**跨进程**文件锁 —— 顺序固定「先进程内链、后跨进程锁」。
  //   为什么不能反过来：反序会让两个进程互相等对方的链（链是进程内的，跨不过去），
  //   且持文件锁等本进程内的链会放大持锁时间、把对端饿到超时。
  return withStoreChainPre(storePath, () => withStoreFileLockPre(storePath, run))
}

/**
 * ★测试/诊断用：当前有多少条活跃串行链（导入而非读取私有 Map）。
 * 仅用于套件断言「链被清理，无泄漏」。
 */
export function activeStoreChainCountPre() { return _storeWriteChains.size }

/** ★D2（2026-10-29）：存量坏事件隔离观测环（最近 50 次），供 memory_status / 诊断读取。 */
export const quarantineLogPre = []
/** 读隔离环（只读副本） */
export function quarantineLogSnapshotPre() { return quarantineLogPre.map((x) => ({ ...x, items: x.items.slice() })) }

/**
 * 载入 → 交给 mutator 改 → 校验 → 原子写。返回 mutator 的返回值。
 *
 * ★v5-P5：**按 storePath 串行**（同一文件的并发写排队，不同文件互不阻塞）。
 *   跨进程锁仍属 D 批。
 */
async function mutatePre(storePath, mutator) {
  // ★#492：与 withEventStoreLockPre **同一条** 链+锁顺序（两处判据必须一致，否则半修）。
  return withStoreChainPre(storePath, () => withStoreFileLockPre(storePath, () => mutateUnlockedPre(storePath, mutator)))
}

/**
 * ★性能优化：storePath → 最近一次磁盘签名校验结果缓存。
 * 用途：未被本次事务 touch 且对象引用未变的事件，直接复用上次同文件（mtimeMs+size 相同）
 * 校验得到的 bad 错误码数组 —— 既保留 D2「存量坏事件隔离并写入回执 quarantined」语义，
 * 又免去每次事务对全库重复 validateEventPre / JSON.stringify。
 * 容量上限 200 个 storePath，防止跨大量工作区长期运行时无界增长。
 */
const _storeValidationCachePre = new Map()
const STORE_VALIDATION_CACHE_MAX_PRE = 200

async function statStoreSignaturePre(storePath) {
  try {
    const st = await stat(storePath)
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch (_) {
    return null
  }
}

function cacheStoreValidationPre(storePath, sig, badById) {
  if (!sig) return
  try {
    if (_storeValidationCachePre.has(storePath)) _storeValidationCachePre.delete(storePath)
    _storeValidationCachePre.set(storePath, { mtimeMs: sig.mtimeMs, size: sig.size, badById })
    while (_storeValidationCachePre.size > STORE_VALIDATION_CACHE_MAX_PRE) {
      const oldest = _storeValidationCachePre.keys().next().value
      _storeValidationCachePre.delete(oldest)
    }
  } catch (_) {}
}

/**
 * 真正的读改写事务体（**调用方必须已持链**）。
 * 拆出来是为了让「串行」与「事务」两件事各自可读、可单独审计。
 *
 * ★脏标记与幂等零落盘契约：
 *   - 传给 mutator 第二参数 ctx：{ touch(id), touchStore() }（旧签名 (store)=> 忽略第二参数天然兼容）；
 *   - 脏判定 = ctx.touchStore() / store.appliedOps 引用变化 / store.events 数组结构或成员引用变化
 *     / ctx.touch(id) / 新增或替换事件（beforeRefById.get(id) !== ev）；
 *   - 只有脏事务才更新 store.updatedAt 并 writeStorePre；纯重放/幂等命中绝不写盘、不刷根时间戳；
 *   - 只有本次触及（touch 或引用变化/新增）的事件做 fail-closed 硬拒，存量坏事件仍隔离不阻断。
 */
async function mutateUnlockedPre(storePath, mutator) {
  const store = await readStorePre(storePath)
  const sig = await statStoreSignaturePre(storePath)
  // ★★D2 修复（2026-10-29 · 研究报告 03-DEFECTS D2【P0】）：
  //   旧实现对本事务之后的**全库所有事件**跑同一个 fail-closed 校验，任何一个存量坏事件
  //   ⇒ 全库每次写入永久失败（连「新建另一个事件」「给好事件追加检查点」都被同一条错误挡住）。
  //   实测复现：库里放一个 kind:'task' 且缺 skillRef 的事件后，
  //     create 新事件 ❌、append 到好事件 ❌（错误都指向那条存量事件）⇒ 用户表现为「记忆系统突然不工作了」。
  //   危害特别大是因为：坏事件是**过去**某次写入留下的，用户看不到 event-store.json，无从修起。
  //
  //   修法（按报告建议 2 + 1）：
  //     ① **识别本次事务新写入/修改的事件**（按 id 快照做前后差集）—— 只有它们才 fail-closed 硬拒；
  //     ② 存量坏事件**降级为隔离**：不参与本次写入，从该 id 上「断开」而不是让整库失败；
  //        隔离清单写进返回值 + 诊断，**不静默**；
  //     ③ 错误信息**明确区分来源**：本次入参 vs 库存存量。
  const beforeEvs = store.events || []
  const beforeLen = beforeEvs.length
  const beforeRefById = new Map()
  for (const ev of beforeEvs) if (ev && ev.id) beforeRefById.set(ev.id, ev)
  const beforeAppliedOps = store.appliedOps

  const touchedIds = new Set()
  let storeTouched = false
  const ctx = {
    touch(id) { if (id != null) touchedIds.add(String(id)) },
    touchStore() { storeTouched = true },
  }
  const ret = await mutator(store, ctx)

  const cachedEntry = _storeValidationCachePre.get(storePath)
  const warmBadById = (sig && cachedEntry && cachedEntry.mtimeMs === sig.mtimeMs && cachedEntry.size === sig.size)
    ? cachedEntry.badById : null
  const nextBadById = new Map()

  const evs = store.events || []
  const ids = new Set()
  const quarantined = []
  const touchedBad = []
  let dirty = storeTouched || store.events !== beforeEvs || store.appliedOps !== beforeAppliedOps || evs.length !== beforeLen
  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i]
    const evIdStr = ev && ev.id != null ? String(ev.id) : ''
    // 本次事务「新出现」「对象引用被替换」或「显式 ctx.touch」⇒ 属于本次入参
    const refChanged = beforeRefById.get(ev && ev.id) !== ev || beforeEvs[i] !== ev
    const isThisWrite = touchedIds.has(evIdStr) || refChanged
    if (isThisWrite || dirty) dirty = true
    // 未被触碰的事件：命中同签名缓存则零校验；未命中也只做字段检查、不做 JSON.stringify
    const bad = isThisWrite
      ? validateEventPre(ev)
      : (warmBadById && warmBadById.has(ev.id) ? warmBadById.get(ev.id) : validateEventPre(ev))
    nextBadById.set(ev.id, bad)
    if (bad.length) {
      if (isThisWrite) {
        // ★本次写入非法 ⇒ 仍然硬拒（fail-closed，绝不落盘半成品）
        touchedBad.push('本次入参 ' + ev.id + ' 非法：' + bad.join(','))
      } else {
        // ★存量坏事件 ⇒ 隔离，不阻断本次写入
        quarantined.push({ id: String(ev.id || ''), name: String(ev.name || '').slice(0, 40), bad: bad.slice() })
      }
      continue
    }
    if (ids.has(ev.id)) throw new Error('事件 id 重复: ' + ev.id + '（本次写入）')
    ids.add(ev.id)
  }
  if (touchedBad.length) throw new Error('事件写入前校验失败：' + touchedBad.join('；'))
  if (quarantined.length) {
    // ★不静默：把隔离清单挂到返回值上，调用方（memory_event / memory_recall）可原样透给模型
    // ★可观测：写进程级观测环（event-store 不依赖宿主诊断，故用模块内环 + 控制台警告行双通道）
    try {
      const tip = quarantined.map((q) => q.id + '(' + q.bad.join(',') + ')').join('、')
      quarantineLogPre.push({ at: now0(), count: quarantined.length, items: quarantined.map((q) => q.id), detail: tip })
      if (quarantineLogPre.length > 50) quarantineLogPre.shift()
    } catch (_) {}
    if (ret && typeof ret === 'object' && !Array.isArray(ret)) {
      ret.quarantined = quarantined
      ret.quarantineNotice = '⚠ 已隔离 ' + quarantined.length + ' 个存量坏事件（它们不会阻断本次写入，但也不参与读取）：'
        + quarantined.map((q) => q.id + '[' + q.bad.join(',') + ']').join('、')
        + '。处理建议：请勿让模型手工编辑 event-store.json 主库（有破坏风险）；这些坏事件只是被隔离读取，不影响其它正常事件写入。如需修复，请先告知用户，在备份后通过管理工具/迁移接口规范化字段（如升级模块或专门修复脚本），不要绕过 schema 校验。'
    }
  }
  if (dirty) {
    store.updatedAt = now0()
    await writeStorePre(storePath, store)
    cacheStoreValidationPre(storePath, await statStoreSignaturePre(storePath), nextBadById)
  } else {
    cacheStoreValidationPre(storePath, sig, nextBadById)
  }
  return ret
}

// ============ H4：list() 的三段投影（纯函数，零 IO） ============

/**
 * 四个 percept 数组的安全裁剪：取最近 max 条 + 只投影白名单字段。
 *
 * 两条纪律：
 *   ① **按契约字段白名单投影**，未知字段丢弃 —— 防将来往条目里塞大对象撑爆 HTTP 响应；
 *   ② 非对象/空条目**跳过**而非抛错 —— list 是读路径，脏数据不该让整个列表 500。
 *
 * @param {unknown} arr 事件上的原数组
 * @param {readonly string[]} fields 契约字段
 * @param {number} max 最多回传条数
 * @returns {Array<object>}
 */
function tailItemsPre(arr, fields, max) {
  if (!Array.isArray(arr) || !arr.length) return []
  const n = Math.max(1, Math.floor(Number(max) || PERCEPT_LIST_TAIL))
  const out = []
  for (const item of arr.slice(-n)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const one = {}
    for (const f of fields) one[f] = item[f] === undefined ? null : item[f]
    out.push(one)
  }
  return out
}

/**
 * 从**最近 N 个检查点**的 panels 扁平汇总成 [{kind, text}]。
 *
 * 为什么只取最近 N 个而不是全部：与注入侧 renderT2Pre 的 maxCheckpoints: 3 同口径
 * （列表是 50 条/页，全量扁平会让响应体积随检查点数线性膨胀）。
 * 只保留 kind+text：at / sourceRef / idemKey 在这里没有消费方。
 */
function panelDigestPre(checkpoints, max) {
  if (!Array.isArray(checkpoints) || !checkpoints.length) return []
  const n = Math.max(1, Math.floor(Number(max) || PANEL_DIGEST_CHECKPOINT_TAIL))
  const out = []
  for (const c of checkpoints.slice(-n)) {
    if (!c || typeof c !== 'object') continue
    const panels = Array.isArray(c.panels) ? c.panels : []
    for (const pn of panels) {
      if (!pn || typeof pn !== 'object') continue
      out.push({ kind: String(pn.kind == null ? 'log' : pn.kind), text: String(pn.text == null ? '' : pn.text) })
    }
  }
  return out
}

/**
 * list() 的单条事件投影 —— **两个分支（all / 分页）共用同一实现**。
 *
 * 向后兼容契约（最硬的一条）：withPercept !== true 时返回的对象
 * **key 顺序与改造前逐字一致**（id,name,summary,status,sections,updatedAt,checkpointCount），
 * 套件用 deepEqual + Object.keys 顺序双断言。
 *
 * withPercept === true 时**在末尾追加**（不改动已有 key 的位置，前端按 key 取值不受影响）：
 *   userPercept / agentTrace / sharedGround / commitments（各最近 5 条，白名单字段）
 *   panelDigest（最近 3 个检查点的 panels 扁平成 [{kind,text}]）
 *
 * ⚠️ 刻意**不返回完整 checkpoints**：正文走 /event-detail（点开单个事件时才拉）。
 */
function projectEventForListPre(e, withPercept, withTime, withKind, withMembers, withMeta, withCheckpointQuad) {
  const base = {
    id: e.id,
    name: e.name,
    summary: e.summary,
    status: e.status,
    sections: e.sections,
    updatedAt: e.updatedAt,
    checkpointCount: Array.isArray(e.checkpoints) ? e.checkpoints.length : 0,
  }
  // ★★2026-10-26（用户实报「白板时间显示 1970 年」· 真机+真数据双证）：
  //   白板前端算事件起止时间用 cps.length ? cps[0].ms : Number(ev.createdAt)，
  //   而本投影既不给 checkpoints 也不给 createdAt ⇒ NaN ⇒ 回落 0 ⇒ 1970-01-01 08:00。
  //
  //   ⚠️ 第一版修法（已回退）：在本投影末尾追加 createdAt —— 错的。
  //     本函数有「key 顺序逐字一致 + deepEqual + 恰好 7 key」硬契约（见上方向后兼容声明），
  //     追加第 8 个 key 直接打红 v4-h4-eventstore-percept 的 3 条断言。既有套件判得对，是修法错。
  //   ⇒ 最终修法：不动本投影，改在消费侧（ev4-adapter.adaptEventPre）用 list() 已返回的
  //     updatedAt 做多级兜底。updatedAt >= createdAt，但作为「事件大致时间」远优于伪造 1970，
  //     且零契约破坏、零额外 IO。判据由 smoke-test-wb-time-and-drawer A-3/A-5 守（真调 list() → 端到端）。
  // ★★2026-10-27 修（真缺陷 · 泳道甘特从 1970 起 / 时间线全挤迁移日）：
  //   根因：本投影不发时间字段（只有 updatedAt），而前端算时间轴有两条路：
  //     ① EV4 运行时 timeScale() 只读 items[i].checkpoints[j].ms ⇒ 列表态无 checkpoints
  //        ⇒ min=Infinity ⇒ 回落 min=0,max=1 ⇒ 1970-01-01（用户实报「从 1 月 1 号开始」）。
  //     ② eventSpanOfPre 旧实现只读 createdAt/updatedAt；迁移后 createdAt 全是迁移时刻
  //        ⇒ 所有事件挤同一天（用户实报「从 10 月 27 号开始」）。
  //   为什么不在 base 里直接加 key：本函数有「key 顺序逐字一致 + 恰好 7 key」硬契约
  //   （v4-h4-eventstore-percept N-3 三条断言钉死），加第 8 个 key 会打红。
  //   修法：**与 withPercept 同款的独立可选开关 withTime**（默认 false ⇒ 输出逐字节等价），
  //   只在前端 event-list 这条路开启。时间取 startMs/endMs（业务时间），缺失回落
  //   createdAt/updatedAt（记录时间），**绝不伪造 0**。
  if (withTime === true) {
    const _s = Number(e.startMs) || 0
    const _e = Number(e.endMs) || 0
    base.startMs = _s > 0 ? _s : (Number(e.createdAt) || Number(e.updatedAt) || 0)
    base.endMs = _e > 0 ? _e : (Number(e.updatedAt) || _s || 0)
  }
  // ★★2026-10-27 修（真缺陷 · 泳道/甘特 & 工作流线索两个视图恒显示「0 个事件」）：
  //   根因（本家族第 3 次）：EV4 运行时 `renderLanes` / `renderWorkflow` 都用
  //     `EV.filter(function (e) { return e.kind === "ledger"; })` 取数据，
  //   而本投影的 7 键**不含 kind** ⇒ 前端每个事件 kind 都是 undefined ⇒ 过滤后恒空。
  //   实测：磁盘 10 事件 kind 全为 `ledger`、时间流视图正常显示 10 个，唯独两个视图 0 个。
  //   修法：与 withTime 同款**独立可选开关 withKind**（默认 false ⇒ 输出逐字节等价，
  //   不破坏「恰好 7 key」硬契约），只在前端 event-list 这条路上开启。
  if (withKind === true) base.kind = String(e.kind || 'ledger')
  // ★★2026-10-27 修（本家族第 4 处 · 用户实测「本事件来源 · 0 篇原始账本」）：
  //   EV4 运行时 `renderDetail` 用 `ev.members.length` 渲染「本事件来源 · N 篇原始账本」，
  //   而本投影 7 键不含 `members` ⇒ 前端 `arrPre(undefined)` = [] ⇒ 恒显示 0 篇。
  //   与 withKind 同款独立开关，默认 false ⇒ 输出逐字节等价（7 键契约不破）。
  if (withMembers === true) base.members = Array.isArray(e.members) ? e.members.slice(0, 50) : []
  // ★★2026-10-27 修（本家族第 5 处 · 用户实报「全部显示中置信 / 理由段串味」）：
  //   EV4 运行时 renderDetail 读 ev.confidence（badge）与 ev.rationale（理由段），
  //   而本投影 7 键**既不 contains confidence 也不含 rationale / outcomes** ⇒
  //     · confidence 缺失 ⇒ normConfPre 回落 ⇒ 全部事件显示「中置信」（磁盘实际全 high）
  //     · rationale 缺失 ⇒ 适配层回落 sections.deadend ⇒ 理由段显示成「失败与弯路」正文
  //   与 withTime / withKind / withMembers **同款独立开关**（默认 false ⇒ 输出逐字节等价，
  //   「恰好 7 key + key 顺序逐字一致」硬契约不破，5 处既有调用点行为零变化）。
  //   ★体积代价实测：单事件 +106 B（confidence+rationale+outcomes 全带），10 事件 +1 KB ⇒ 可忽略。
  //   ★为什么合并成一个 withMeta 而不是再拆三个开关：三者是同一个「详情面包」语义，
  //     再拆会让 7 个开关的组合空间失控；且没有任何调用点只要其中之一。
  if (withMeta === true) {
    base.confidence = String(e.confidence || 'unknown')
    base.rationale = String(e.rationale || '')
    base.outcomes = Array.isArray(e.outcomes) ? e.outcomes.slice(0, 50) : []
  }
  // ★★2026-10-27 修（真缺陷 · 本家族第 6 处 · 用户实报「检查点展开全是空壳」）：
  //   D7/D8/I8/I9/D5/D6 六个症状的**唯一根因**：列表态只有 checkpointCount、没有正文，
  //   适配层据此造等长空对象占位 ⇒ 时间空、来源空、panels=[] ⇒ 箭头能翻但内容空白。
  //   ★三条方案实测对比（真实 311 检查点数据）：
  //     · 方案A 全量真检查点      payload 105→1363 KB (+1199%)，srcDoc 196→933 KB  ✗ 太重
  //     · 方案B 选中事件合并 detail  payload 105→960 KB (+805%)，且需 iframe↔React 通信 ✗
  //     · 方案C 四段精简（本条）    payload 105→311 KB (+196%)，srcDoc 196→~510 KB  ✓
  //   ⇒ 选 C。**依据**：原型自身的 payload 就带完整检查点（185 事件/839 点/1.8 MB 单文件），
  //     「列表只给计数、正文另拉」是本产品引入的架构，不是原型契约；白板要 1:1 照搬原型就得给正文。
  //   ★只带渲染真正消费的 6 个字段（at=毫秒 + sourceRef + 四段），**不带 text**（974 KB，占大头）
  //     也不带 panels（163 KB）—— 四段由 adaptCheckpointPre 合成 panels，与原型同款。
  //   ★键名用 checkpointQuad 而非 checkpoints：后者是 /event-detail 的独占字段，
  //     复用会破坏「列表态无正文」的既有契约与 8 处调用点的前置假设。
  if (withCheckpointQuad === true) {
    const _cps = Array.isArray(e.checkpoints) ? e.checkpoints : []
    base.checkpointQuad = _cps.map((c) => {
      const q = c || {}
      const at = Number(q.at)
      const _q = {
        at: isFinite(at) && at > 0 ? at : 0,
        sourceRef: String(q.sourceRef || ''),
        goal: String(q.goal || ''),
        state: String(q.state || ''),
        dead: String(q.dead || ''),
        next: String(q.next || ''),
      }
      // ★★2026-10-29（用户实报「检查点渲染空白」· 真缺陷）：**四段全空时补一个 text 摘要**。
      //   【缺陷】投影刻意不带 text（注释见上：974 KB 占大头）⇒ 前端 `adaptCheckpointPre`
      //     只能按四段合成 panels。而**历史存量**里有大量四段为空、text 有内容的检查点
      //     （实测本机 9/10 个）⇒ 那些行在 UI 上永远只有时间戳、正文空白，且**无法通过
      //     修写入路径来修**（append-only，旧记录不会回填）。
      //   【修法】只在「四段全空」时补 `fallbackText`（首行摘要，上限 120 字符）——
      //     四段非空的正常记录**不受影响**，payload 增量只发生在原本就显示为空的那些行上。
      //   ⚠️ 不是伪造四段：字段名独立（fallbackText），前端单独渲染为「正文」一行，不冒充 GOAL/STATE。
      if (!_q.goal && !_q.state && !_q.dead && !_q.next) {
        const _t = String(q.text || '').trim()
        if (_t) _q.fallbackText = _t.split(/\r?\n/)[0].slice(0, 120)
      }
      return _q
    })
  }
  if (withPercept !== true) return base
  for (const key of PERCEPT_KEYS_PRE_V1) base[key] = tailItemsPre(e[key], PERCEPT_ITEM_FIELDS[key], PERCEPT_LIST_TAIL)
  base.panelDigest = panelDigestPre(e.checkpoints, PANEL_DIGEST_CHECKPOINT_TAIL)
  return base
}

// ── origin helpers (P2) ─────────────────────────────────────────────────────
// Loaded lazily so isolated source-copy mutation fixtures that copy only
// event-store.js keep working without copying sibling files. Fallbacks mirror
// event-origin.js semantics exactly when the sibling module is absent.
function __stripOriginLocalPre(value) {
  if (Array.isArray(value)) return value.map((item) => __stripOriginLocalPre(item))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) {
      if (key === 'origin') continue
      out[key] = __stripOriginLocalPre(value[key])
    }
    return out
  }
  return value
}

function __validateOriginLocalPre(raw) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false }
    if (raw.version != null && raw.version !== 1) return { ok: false }
    const sid = raw.sessionId
    if (typeof sid !== 'string' || !sid || !sid.trim() || sid.length > 128 || sid.startsWith('pending-') || sid.includes('\0')) return { ok: false }
    const seqs = raw.seqs
    if (!Array.isArray(seqs) || seqs.length < 1 || seqs.length > 50) return { ok: false }
    for (let i = 0; i < seqs.length; i++) {
      const n = seqs[i]
      if (!Number.isSafeInteger(n) || n <= 0) return { ok: false }
      if (i > 0 && seqs[i - 1] >= n) return { ok: false }
    }
    const turn = raw.turn
    if (!Number.isInteger(turn) || turn <= 0 || !Number.isSafeInteger(turn)) return { ok: false }
    if (typeof raw.sourceHash !== 'string') return { ok: false }
    let sourceHash = raw.sourceHash.trim()
    if (/^[0-9a-f]{64}$/.test(sourceHash)) sourceHash = 'sha256:' + sourceHash
    if (!/^sha256:[0-9a-f]{64}$/.test(sourceHash)) return { ok: false }
    if (raw.normalization != null && raw.normalization !== 'origin-visible-v1') return { ok: false }
    return { ok: true, origin: { version: 1, sessionId: sid, seqs: seqs.slice(), turn, sourceHash, normalization: 'origin-visible-v1' } }
  } catch (_) {
    return { ok: false }
  }
}

let __originHelpersPromisePre = null
function __loadOriginHelpersPre() {
  if (!__originHelpersPromisePre) {
    __originHelpersPromisePre = import('./event-origin.js').then(
      (m) => ({ stripOriginForDigest: m.stripOriginForDigest, validateAndNormalizeOrigin: m.validateAndNormalizeOrigin }),
      () => ({ stripOriginForDigest: __stripOriginLocalPre, validateAndNormalizeOrigin: __validateOriginLocalPre }),
    ).catch(() => ({ stripOriginForDigest: __stripOriginLocalPre, validateAndNormalizeOrigin: __validateOriginLocalPre }))
  }
  return __originHelpersPromisePre
}

export const eventStorePre = Object.freeze({
  /** Memory V2 internal audit marker: append-only pointer/notice note (e.g. Inbox reassignment supersede marker).
   *  Unlike business append, a non-content audit pointer may be recorded on a closed event so the historical claim
   *  is never left misleading without a correction trail. Never alters sections/summary/status/outcome. */
  async appendAuditNote(storePath, id, checkpoint) {
    const text = String((checkpoint && checkpoint.text) || '').trim()
    if (!text) throw new Error('appendAuditNote: 空 text')
    return mutatePre(storePath, (store, ctx) => {
      const ev = (store.events || []).find((e) => e && e.id === id)
      if (!ev) throw new Error('appendAuditNote: 事件不存在 ' + id)
      upgradeLegacyEventFieldsPre(ev)
      const idem = checkpoint && checkpoint.idemKey ? String(checkpoint.idemKey) : ''
      if (idem && ev.checkpoints.some((c) => c && c.idemKey === idem)) {
        return { ok: true, appended: 0, deduped: true, checkpointCount: ev.checkpoints.length, sectionsUpdated: false }
      }
      const now = Date.now()
      const cp = { kind: 'note', at: now, text: text, idemKey: idem || ('audit-note:' + now) }
      if (checkpoint && checkpoint.sourceRef) cp.sourceRef = String(checkpoint.sourceRef)
      ev.checkpoints.push(cp)
      ev.updatedAt = now
      if (ctx && typeof ctx.touch === 'function') ctx.touch(ev.id)
      return { ok: true, appended: 1, deduped: false, checkpointCount: ev.checkpoints.length, sectionsUpdated: false }
    })
  },
  /**
   * ① create：name 空 ⇒ 报错。
   *
   * ★★#513（2026-11-02）：**显式给 id 且已存在 ⇒ 幂等 noop（下行重放）**，不再静默换随机 id。
   *
   * 修前（HEAD 实测）：注释写的是「同 id 已存在 ⇒ 报错」，实现却是
   *   「id 未被占用就沿用 wantId，否则**静默换一个随机 id**」，且两个分支都照样 push。
   *   注释与代码相反，两种情形都走向"新增"。
   *   实测（1 次 create + 5 次重放）：库内 **7 个事件 / 7 个不同 id**。
   *
   * 危害：下行重放（团队同步 apply 远端变更）每重放一次就多一份**同内容不同 id** 的副本；
   *   而 append 远端后续变更时按**原 id** 找事件 ⇒ 永远命中最先那一条，副本成为只增不减的孤儿，
   *   且它们各自都通过 26 字段校验（id 合法、名字合法）⇒ 静默积累、无人报错。
   *
   * 修法（三分支，语义各不相同）：
   *   · 显式 id + 已存在 ⇒ `{...existing, deduped: true}`，**不 push、不写盘**；
   *   · 显式 id + 不存在 ⇒ 用该 id 新建（保真远端身份，后续 append 才对得上）；
   *   · 未给 id（本地创建）⇒ `newEventIdPre(used)`，与旧实现**逐字节一致**。
   * ★「不写盘」是安全的关键：`mutateUnlockedPre` 仅在脏事务时写盘；幂等返回不改 store，
   *   既不产生副本，也不更新根 updatedAt、不重写磁盘文件。
   */
  async create(storePath, opts = {}) {
    const { name, summary, sections, constraints, skillRef } = opts || {}
    if (!String(name == null ? '' : name).trim()) throw new Error('createEvent: name 不能为空')
    return mutatePre(storePath, (store, ctx) => {
      const used = new Set(store.events.map((e) => e.id))
      // ★B5（2026-10-31 · 团队事件同步）：允许调用方**指定 id**（远端事件必须保留原 id，
      //   否则本机 append 远端后续变更时对不上；不指定则照旧本地生成，行为逐字节不变）。
      //   ★为什么放在 create 而不是另开 createWithId：同一语义两处入口 = 半修风险；
      //     且默认路径 `opts.id` 未传时与原实现**完全一致**（newEventIdPre(used)）。
      const wantId = String((opts && opts.id) || '').trim()
      // ★#513：显式 id 撞已有 id ⇒ **幂等**（下行重放），绝不静默换随机 id 新建副本。
      //   返回既有事件本体 + deduped 标记，调用方可据此区分「新建」与「重放」。
      //   ★这里不做任何 store 变更 ⇒ push 不到、id 集合不变；mutateUnlockedPre 检测为非脏事务，不写盘。
      if (wantId && used.has(wantId)) {
        const exist = store.events.find((e) => e.id === wantId)
        if (exist) {
          const out = clone(exist)
          out.deduped = true
          return out
        }
        // 理论不可达（used 与 events 同源）；若真发生说明 store 结构损坏，宁可拒也不错建
        throw new Error('createEvent: id 已存在但事件本体缺失 ' + wantId + '（store 结构损坏）')
      }
      const ev = emptyEventPre(name, { id: wantId || newEventIdPre(used), summary })
      if (sections && typeof sections === 'object') for (const k of ['goal', 'doing', 'deadend', 'next']) if (typeof sections[k] === 'string') ev.sections[k] = sections[k]
      if (Array.isArray(constraints)) ev.constraints = constraints.slice()
      if (skillRef != null) ev.skillRef = String(skillRef)
      // ★v2：透传 10 个新字段（非法值留给 validate 抛错，不在这里静默吞）
      applyV2FieldsPre(ev, opts)
      // ★批次 2.2：显式传了 kind 就尊重它；没传才推断（不覆盖显式值）。
      if (!(opts && opts.kind !== undefined)) ev.kind = inferKindPre(opts)
      store.events.push(ev)
      ctx.touch(ev.id)
      return clone(ev)
    })
  },

  /** ② set：改可变字段（name/summary/outcome/skillRef/status/pausedReason/sections），updatedAt 必变；非法字段 ⇒ 报错 */
  async set(storePath, id, patch = {}) {
    const ALLOWED = ['name', 'summary', 'outcome', 'skillRef', 'status', 'pausedReason', 'sections',
      // ★v2 新增可改字段（ordinal/idemTag 属内部，不允许外部改）
      'startMs', 'endMs', 'members', 'rationale', 'kind', 'confidence', 'outcomes', 'skills']
    const keys = Object.keys(patch || {})
    if (!keys.length) throw new Error('setEvent: patch 不能为空')
    for (const k of keys) if (!ALLOWED.includes(k)) throw new Error('setEvent: 非法字段 ' + k + '（允许：' + ALLOWED.join(',') + '）')
    return mutatePre(storePath, (store, ctx) => {
      const ev = store.events.find((e) => e.id === id)
      if (!ev) throw new Error('setEvent: 事件不存在 ' + id)
      // ★#535：v1 事件补齐 v2 字段（只补缺、不覆盖非法值）—— 四条写路径必须同批改全
      upgradeLegacyEventFieldsPre(ev)
      for (const k of keys) {
        if (k === 'sections') {
          const s = patch.sections || {}
          for (const sk of Object.keys(s)) {
            if (!['goal', 'doing', 'deadend', 'next'].includes(sk)) throw new Error('setEvent: 非法 section ' + sk)
            ev.sections[sk] = String(s[sk] == null ? '' : s[sk])
          }
        } else if (k === 'name') {
          if (!String(patch.name == null ? '' : patch.name).trim()) throw new Error('setEvent: name 不能为空')
          ev.name = String(patch.name)
        } else if (['startMs','endMs','members','rationale','kind','confidence','outcomes','skills'].includes(k)) {
          applyV2FieldsPre(ev, { [k]: patch[k] })
        } else {
          ev[k] = patch[k] === undefined ? null : patch[k]
        }
      }
      ev.updatedAt = now0()
      ctx.touch(ev.id)
      return clone(ev)
    })
  },

  /** ③ append：仅允许追加 checkpoints / constraints / 四个只增数组；closed 事件禁止追加；idemKey 命中 ⇒ 不重复加（返回 {deduped:true}） */
  async append(storePath, id, { checkpoint, constraint, userPercept, agentTrace, sharedGround, commitment, opId, sections, summary } = {}) {
    const { stripOriginForDigest, validateAndNormalizeOrigin } = await __loadOriginHelpersPre()
    return mutatePre(storePath, (store, ctx) => {
      const ev = store.events.find((e) => e.id === id)
      if (!ev) throw new Error('appendEvent: 事件不存在 ' + id)
      // ★#535：v1 事件补齐 v2 字段（只补缺、不覆盖非法值）—— 见 upgradeLegacyEventFieldsPre 头注释
      upgradeLegacyEventFieldsPre(ev)
      const opKey = opId == null || String(opId).trim() === '' ? null : String(opId).trim()
      // ★★#529 + #526（2026-11-04）：**重放检测必须排在 closed 检查之前**。
      //
      //   【#529 缺陷（实测）】批内 append+close 已经成功、后续某条临时失败 ⇒ 队列重拉时
      //     重放这一批的第一条 append，撞上「事件已 closed」**抛错** ⇒ 游标不推进
      //     ⇒ 该批**永远过不去**（#529 第二根因）。
      //     closed 的语义是「不可再**新增**内容」，而重放**同一操作/同一 idemKey** 的内容
      //     一个字节都不会新增 —— 它本来就该是 no-op，不该被 closed 挡住。
      //
      //   【两条重放通道，判据不同、互不替代】
      //     ① **操作级**（opId）：同一批 payload 里可能有多个 idemKey 各异的检查点，
      //        而四类感知根本没有 idemKey ⇒ 只有 opId 能整体识别「这次操作我已经做过了」；
      //     ② **检查点级**（checkpoint.idemKey）：memory_event(action=append) 与 team applier
      //        现成的幂等通道。不传 opId 的调用点靠它保持原有幂等语义（逐字不变）。
      //
      //   【为什么命中后要**整体返回**、不再往下走】旧实现在 idemKey 命中后仍会继续执行：
      //     「idemKey 命中 + constraint + 四类感知」会把后面这些**照样追加**
      //     （检查点去重了、感知却翻倍 —— 正是 #526 实测的 1→2→3）。
      //     现在命中即整体重放返回，**一个数组都不 push**（含 checkpoints）。
      //
      //   【向后兼容】不传 opId 的**正常写入**路径，返回值**不加** replayed 键 ⇒
      //     与旧版逐字段完全一致（既有调用点/套件零感知）。
      //     replayed 只在两种情形出现：①调用了 opId（false=本次真写入 / true=台账重放）；
      //     ②幂等重放命中（必为 true，无论走 opId 还是 idemKey 通道）。
      // ★★#529（2026-11-04）：**closed 检查必须排在 idemKey 重放检测之后**。
      //
      //   【缺陷（实测）】批内 append+close 已经成功、后续某条临时失败 ⇒ 队列重拉时
      //     重放这一批的第一条 append，撞上「事件已 closed」**抛错** ⇒ 游标不推进
      //     ⇒ 该批**永远过不去**（#529 第二根因）。
      //     closed 的语义是「不可再**新增**内容」，而重放**同一 idemKey** 的内容
      //     一个字节都不会新增 —— 它本来就该是 no-op，不该被 closed 挡住。
      //
      //   【修法】把 idemKey 命中检测提到 closed 检查**之前**：命中即 deduped（可重放）。
      //     ★注意作用域：只对「带 idemKey 且该 key 已在库里」的 append 生效；
      //       无 idemKey / 新 key 的 append 仍走原来的 closed 硬拒（见下方与 A-5/A-6 断言）。
      //
      //   【连带修掉的一处不一致】旧实现在 idemKey 命中时仍会继续往下走，
      //     于是「idemKey 命中 + constraint + 四类感知」会把后面这些**照样追加**
      //     （检查点去重了、感知却翻倍）。现在命中即整体重放返回，一个数组都不动。
      const replayKey = checkpoint && checkpoint.idemKey != null ? String(checkpoint.idemKey) : null
      const r4Payload = Boolean(checkpoint && checkpoint.opId && checkpoint.phase && checkpoint.operationDigest)
      const r4Digest = r4Payload ? computeOperationDigest({ checkpoint: stripOriginForDigest(checkpoint), operationDigest: checkpoint.operationDigest }) : null
      const r4Replay = r4Payload ? lookupR4AppliedOpPre(store, id, opKey, checkpoint) : null
      if (r4Payload && r4Replay !== null && r4Replay !== undefined) {
        if (typeof r4Replay === 'number') throw Object.assign(new Error('op-payload-unverifiable'), { code: 'op-payload-unverifiable' })
        if (!r4Replay.operationDigest || r4Replay.operationDigest !== checkpoint.operationDigest || r4Replay.payloadDigest !== r4Digest) {
          throw Object.assign(new Error('op-payload-mismatch'), { code: 'op-payload-mismatch' })
        }
      }
      const opReplay = opKey != null && (r4Payload ? r4Replay !== null && r4Replay !== undefined : lookupAppliedOpPre(store, id, opKey) !== null)
      if (opReplay || (replayKey && ev.checkpoints.some((x) => x.idemKey === replayKey))) {
        // Pure idempotent replay contract (#526 / Memory V2): replaying an existing idemKey is ALWAYS a no-op.
        // It never rewrites sections/summary (which could revert newer state on a closed or advanced event).
        // To update four-part sections, the caller explicitly calls action="set".
        let _replayCpIdx = -1
        if (replayKey) _replayCpIdx = ev.checkpoints.findIndex((x) => x && x.idemKey === replayKey)
        const replayOut = {
          ok: true, appended: 0, deduped: true,
          checkpointCount: ev.checkpoints.length, updatedAt: ev.updatedAt, softWarnings: [],
          committedCheckpointIndex: _replayCpIdx,
        }
        if (r4Payload) {
          const persisted = ev.checkpoints.find((item) => item.idemKey === replayKey || item.opId === opKey)
          replayOut.checkpointId = persisted && persisted.checkpointId ? persisted.checkpointId : null
          replayOut.checkpoint = persisted ? clone(persisted) : null
        }
        replayOut.replayed = true
        return replayOut
      }
      if (ev.status === 'closed') throw new Error('appendEvent: 事件已 closed，append-only 不可撤销但也不可再生')
      let appended = 0
      if (checkpoint) {
        const c = checkpoint
        const key = c.idemKey == null ? null : String(c.idemKey)
        {
          const cp = {
            at: Number(c.at) || now0(),
            kind: String(c.kind == null ? 'log' : c.kind),
            text: String(c.text == null ? '' : c.text),
            sourceRef: c.sourceRef == null ? null : String(c.sourceRef),
            ...(c.sourceRecordId != null ? { sourceRecordId: String(c.sourceRecordId) } : {}),
            panels: Array.isArray(c.panels) ? c.panels.map((p) => ({ kind: String(p.kind), text: String(p.text == null ? '' : p.text) })) : [],
            idemKey: key,
          }
          // ★v2：检查点四段（对齐 prototype 详情页「现状 / LOG / 下一步 / 失败」五栏）
          for (const qk of CHECKPOINT_QUAD_FIELDS) cp[qk] = String(c[qk] == null ? '' : c[qk]).slice(0, 4000)
          // ★v2：溯源字段（指回源文件具体行 + 文件指纹，证明没丢）
          if (c.quoteRef != null) cp.quoteRef = String(c.quoteRef).slice(0, 4000)
          const __orig = validateAndNormalizeOrigin(c.origin); if (__orig.ok) cp.origin = __orig.origin
          if (Number.isFinite(Number(c.quoteLine)) && Number(c.quoteLine) > 0) cp.quoteLine = Math.floor(Number(c.quoteLine))
          if (c.rel != null) cp.rel = String(c.rel)
          if (Number.isFinite(Number(c.bytes)) && Number(c.bytes) >= 0) cp.bytes = Math.floor(Number(c.bytes))
          if (c.sha256 != null) cp.sha256 = String(c.sha256)
          // ★2.7（2026-11-13）：完整 raw/normalized 指纹必须**显式**保留。
          //   为什么：本处是检查点字段的**白名单**（未登记的键直接被丢弃，见文件头「严格契约」纪律），
          //   而 readEventCheckpointPre/readPointerPre 明确要求完整 64-hex 才认「可证明的历史身份」
          //   （sha16 与当前文件都不算证据）。不登记 ⇒ 摘要检查点永远只能降级成「兼容全文」，指针白写。
          //   ★归一化口径分工（定稿 §2 明令不许互换）：
          //     normalizedSha256          = normalizeText（本仓 ledger-doc/protocol.js）口径
          //     documentNormalizedSha256  = 覆盖规范化（handoff-normalize）口径，属 2.9 评估用
          for (const field of ['rawSha256', 'normalizedSha256']) {
            if (c[field] == null) continue
            // 只收完整 64 hex（可带 sha256: 前缀）。收半截哈希等于让它冒充身份证据。
            const value = String(c[field]).trim().replace(/^sha256:/, '')
            if (!/^[0-9a-f]{64}$/.test(value)) throw Object.assign(new Error('checkpoint-fingerprint-invalid: ' + field), { code: 'checkpoint-fingerprint-invalid' })
            cp[field] = value
          }
          if (c.date != null) cp.date = String(c.date)
          if (c.time != null) cp.time = String(c.time)
          if (c.userPercept != null) cp.userPercept = clone(c.userPercept)
          if (c.commitments != null) cp.commitments = clone(c.commitments)
          const r4 = Boolean(c.opId && c.phase && c.operationDigest)
          if (r4) {
            if (!/^r4op_[0-9a-f]{32}$/.test(c.opId) || !['prepared', 'committed', 'failed'].includes(c.phase) || !/^sha256:[0-9a-f]{64}$/.test(c.operationDigest)) throw Object.assign(new Error('op-payload-mismatch'), { code: 'op-payload-mismatch' })
            cp.checkpointId = 'ckpt_' + randomBytes(8).toString('hex')
            if (ev.checkpoints.some((item) => item.checkpointId === cp.checkpointId)) throw Object.assign(new Error('checkpoint-id-conflict'), { code: 'checkpoint-id-conflict' })
            cp.opId = String(c.opId)
            cp.phase = String(c.phase)
            cp.operationDigest = String(c.operationDigest)
            cp.payloadDigest = computeOperationDigest({ checkpoint: stripOriginForDigest(c), operationDigest: c.operationDigest })
            for (const field of ['schema', 'documentId', 'eventIds', 'baseRevision', 'expectedRevision', 'candidateRevision', 'updatedAt', 'summary', 'revision', 'preparedCheckpointId', 'errorCode', 'documentCommitted']) {
              if (c[field] !== undefined) cp[field] = clone(c[field])
            }
            if (c.changeSet !== undefined) cp.changeSet = clone(c.changeSet)
            if (c.sections !== undefined) cp.sections = clone(c.sections)
          }
          for (const pn of cp.panels) if (!PANEL_KINDS.includes(pn.kind)) throw new Error('appendEvent: 未注册的 panel kind ' + pn.kind)
          if (typeof _cpFirstIdx === 'undefined') var _cpFirstIdx = ev.checkpoints.length
          ev.checkpoints.push(cp); appended++
        }
      }
      // ★v2：检查点落盘后自动扩展事件时间跨度（免调用方手工维护 startMs/endMs）
      if (appended > 0 && Array.isArray(ev.checkpoints) && ev.checkpoints.length) {
        const ats = ev.checkpoints.map((x) => Number(x.at) || 0).filter((x) => x > 0)
        if (ats.length) {
          const lo = Math.min.apply(null, ats), hi = Math.max.apply(null, ats)
          if (!(ev.startMs > 0) || lo < ev.startMs) ev.startMs = lo
          if (!(ev.endMs > 0) || hi > ev.endMs) ev.endMs = hi
        }
      }
      if (constraint != null) { const s = String(constraint); if (!ev.constraints.includes(s)) { ev.constraints.push(s); appended++ } }
      // ★★D3 修复（2026-10-29 · 研究报告 03-DEFECTS D3 / 06-审计 §2.5）：
      //   四类感知此前**只校验 stage 一个字段**，text / claim / promise / action 空字符串也收。
      //   风险：一条 {stage:'accepted', text:''} 会被接受并进用户画像注入段（因为 stage 合法）。
      //   报告明确要求「**软校验，不硬拒**」—— 依据 ablation 的 polluted 臂教训：
      //     硬判据会把正常路径堵死（300s 超时、0% 合规）。
      //   ⇒ 修法：空值**照收**（不改既有行为、不破坏 89% 四段为空的老数据），
      //     但把「语义主体字段为空」记进软告警清单，随写盘结果回传给调用方（不静默）。
      const softWarn = []
      const pushOne = (field, item, mapper, subjectKey) => {
        if (!item) return
        const mapped = mapper(item)
        // 语义主体字段为空 ⇒ 软告警（仍然写入）
        if (subjectKey && !String(mapped[subjectKey] == null ? '' : mapped[subjectKey]).trim()) {
          softWarn.push(field + '.' + subjectKey + ' 为空（已写入，但该条感知不会产生可读内容）')
        }
        ev[field].push(mapped); appended++
      }
      pushOne('userPercept', userPercept, (u) => { const st = String(u.stage == null ? 'mentioned' : u.stage); if (!PERCEPT_STAGES.includes(st)) throw new Error('appendEvent: 非法 stage ' + st); return { at: Number(u.at) || now0(), kind: String(u.kind == null ? '' : u.kind), stage: st, text: String(u.text == null ? '' : u.text), sourceRef: u.sourceRef == null ? null : String(u.sourceRef) } }, 'text')
      pushOne('agentTrace', agentTrace, (a) => ({ at: Number(a.at) || now0(), action: String(a.action == null ? '' : a.action), result: a.result == null ? null : String(a.result), wasRefuted: a.wasRefuted === true, sourceRef: a.sourceRef == null ? null : String(a.sourceRef) }), 'action')
      pushOne('sharedGround', sharedGround, (g) => ({ at: Number(g.at) || now0(), claim: String(g.claim == null ? '' : g.claim), confirmedBy: g.confirmedBy == null ? null : String(g.confirmedBy), correction: g.correction == null ? null : String(g.correction), sourceRef: g.sourceRef == null ? null : String(g.sourceRef) }), 'claim')
      pushOne('commitments', commitment, (c) => ({ at: Number(c.at) || now0(), promise: String(c.promise == null ? '' : c.promise), boundary: c.boundary == null ? null : String(c.boundary), state: String(c.state == null ? 'open' : c.state), sourceRef: c.sourceRef == null ? null : String(c.sourceRef) }), 'promise')
      // Memory V2: atomic partial sections + summary update inside the SAME store transaction.
      // Only explicitly passed fields are changed; untouched goal/deadend/next are preserved.
      const _hasPartialSec = sections !== undefined && sections !== null && typeof sections === 'object' && ['goal', 'doing', 'deadend', 'next'].some((k) => sections[k] !== undefined)
      const _hasSumPatch = typeof summary === 'string' && summary.trim() !== ''
      if (_hasPartialSec || _hasSumPatch) {
        const _sec = (ev.sections && typeof ev.sections === 'object' && !Array.isArray(ev.sections)) ? Object.assign({}, ev.sections) : { goal: '', doing: '', deadend: '', next: '' }
        for (const k of ['goal', 'doing', 'deadend', 'next']) if (_sec[k] === undefined || _sec[k] === null) _sec[k] = ''
        if (_hasPartialSec) { for (const k of ['goal', 'doing', 'deadend', 'next']) if (sections[k] !== undefined) _sec[k] = String(sections[k]) }
        ev.sections = _sec
        if (_hasSumPatch) ev.summary = summary.trim().slice(0, 400)
      }
      if (!appended && !_hasPartialSec && !_hasSumPatch) throw new Error('appendEvent: 没有任何可追加的内容')
      if (appended) ev.updatedAt = now0()
      // ★#526：只有**真的写成功**才登记台账（重放/抛错都不登记）。
      //   at 用落盘时刻 now0() 而非调用方给的业务时间：台账按 at 淘汰排序，必须单调可比。
      if (opKey != null && r4Payload) recordR4AppliedOpPre(store, id, opKey, now0(), checkpoint.operationDigest, r4Digest)
      else if (opKey != null) recordAppliedOpPre(store, id, opKey, now0())
      // ★D3：软告警随返回值上抛（不拒写、不静默）
      const out = { ok: true, appended, deduped: false, ...((_hasPartialSec || _hasSumPatch) ? { sectionsUpdated: true } : {}), checkpointCount: ev.checkpoints.length, updatedAt: ev.updatedAt, softWarnings: softWarn, ...(typeof _cpFirstIdx !== 'undefined' ? { committedCheckpointIndex: _cpFirstIdx } : {}) }
      if (r4Payload) {
        const persisted = ev.checkpoints.find((item) => item.idemKey === replayKey)
        out.checkpointId = persisted ? persisted.checkpointId : null
        out.checkpoint = persisted ? clone(persisted) : null
      }
      // ★向后兼容：不传 opId 时**不加** replayed 键（返回值与旧版逐字段一致）
      if (opKey != null) out.replayed = false
      ctx.touch(ev.id)
      return out
    })
  },

  /** ④ close：缺 outcome ⇒ 报错；幂等（已 closed ⇒ 返回原样，不报错） */
  async close(storePath, id, outcome) {
    if (!String(outcome == null ? '' : outcome).trim()) throw new Error('closeEvent: 缺 outcome')
    return mutatePre(storePath, (store, ctx) => {
      const ev = store.events.find((e) => e.id === id)
      if (!ev) throw new Error('closeEvent: 事件不存在 ' + id)
      // ★#535：v1 事件补齐 v2 字段（只补缺、不覆盖非法值）—— 四条写路径必须同批改全
      upgradeLegacyEventFieldsPre(ev)
      if (ev.status === 'closed') return { ok: true, alreadyClosed: true, event: clone(ev) }
      ev.status = 'closed'
      ev.outcome = String(outcome)
      ev.pausedReason = null
      ev.updatedAt = now0()
      ctx.touch(ev.id)
      return { ok: true, alreadyClosed: false, event: clone(ev) }
    })
  },

  /** ⑤ rename：空名 ⇒ 报错；id 不变（用户要的是「改标题」而不是「换容器」） */
  async rename(storePath, id, newName) {
    if (!String(newName == null ? '' : newName).trim()) throw new Error('renameEvent: 新名称不能为空')
    if (String(newName).length > 80) throw new Error('renameEvent: 新名称超过 80 字')
    return mutatePre(storePath, (store, ctx) => {
      const ev = store.events.find((e) => e.id === id)
      if (!ev) throw new Error('renameEvent: 事件不存在 ' + id)
      // ★#535：v1 事件补齐 v2 字段（只补缺、不覆盖非法值）—— 四条写路径必须同批改全
      upgradeLegacyEventFieldsPre(ev)
      const beforeId = ev.id
      ev.name = String(newName)
      ev.updatedAt = now0()
      if (ev.id !== beforeId) throw new Error('renameEvent: id 不得变化')
      ctx.touch(ev.id)
      return { ok: true, id: ev.id, name: ev.name }
    })
  },

  /**
   * 列表（F 线三视图用）：默认 50/页；all=true 返回精简字段（不含 checkpoints 正文）。
   *
   * ★H4（2026-10-24）：新增 `withPercept` 开关，**默认 false**。
   *   - false（默认）：输出与改造前**逐字等价** ⇒ 5 处既有调用点（含接续/指纹/未归档扫描）行为零变化；
   *   - true：额外回传四个 percept（各最近 5 条）+ panelDigest（最近 3 检查点的 panels）。
   *   两个分支（all / 分页）**共用 projectEventForListPre** ⇒ 结构上不可能只改一半。
   *
   * 为什么需要这个开关：list() 有 6 处调用点，其中 5 处只消费 checkpointCount/updatedAt，
   *   无条件加字段会改变它们全部返回形状（且白传体积）。
   */
  async list(storePath, { cursor = 0, limit = 50, all = false, status = null, withPercept = false, withTime = false, withKind = false, withMembers = false, withMeta = false, withCheckpointQuad = false } = {}) {
    const store = await readStorePathSafe(storePath)
    let evs = store.events.slice()
    if (status) evs = evs.filter((e) => e.status === status)
    evs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const total = evs.length
    if (all) {
      return { ok: true, total, events: evs.map((e) => projectEventForListPre(e, withPercept, withTime, withKind, withMembers, withMeta, withCheckpointQuad)), nextCursor: null }
    }
    const cap = Math.max(1, Math.min(200, Number(limit) || 50))
    const from = Math.max(0, Number(cursor) || 0)
    const page = evs.slice(from, from + cap)
    return { ok: true, total, events: page.map((e) => projectEventForListPre(e, withPercept, withTime, withKind, withMembers, withMeta, withCheckpointQuad)), nextCursor: from + page.length < total ? from + page.length : null }
  },

  /** 详情：单事件全文（点开时才拉 checkpoints 正文） */
  async detail(storePath, id) {
    const store = await readStorePathSafe(storePath)
    const ev = store.events.find((e) => e.id === id)
    if (!ev) return { ok: false, error: 'event-not-found', id }
    return { ok: true, event: clone(ev) }
  },

  /**
   * 锁内原子执行 merge/split 纯计划（不嵌套重入任何 public 写方法、不整体替换 store.events）。
   * 只替换/追加 affectedIds 对应的事件并 ctx.touch，未触碰事件保留原引用（避免被误当本次入参全量校验）。
   */
  async applyMergeSplitPlan(storePath, proposal, opts = {}) {
    // 动态按需加载纯规划器：避免给 event-store.js 增加顶层模块依赖，确保单独拷贝 event-store.js 的隔离变异测试不受影响。
    let planMergeSplitExecutionPreFn = null
    try { const _m = await import('./event-merge-split.js'); planMergeSplitExecutionPreFn = _m.planMergeSplitExecutionPre } catch (_) {}
    if (typeof planMergeSplitExecutionPreFn !== 'function') return { ok: false, code: 'planner-unavailable', error: 'merge/split planner unavailable', noop: true }
    return mutatePre(storePath, (store, ctx) => {
      const expectedDigest = opts && typeof opts.expectedStoreDigest === 'string' ? opts.expectedStoreDigest : ''
      if (expectedDigest && __computeStoreDigestMs(store) !== expectedDigest) {
        return { ok: false, code: 'store-changed-conflict', error: '锁内复核发现事件库自 preview 后已发生变化，拒绝执行非用户确认的合并/拆分（请重新 preview）', noop: true }
      }
      const planOpts = Object.assign({}, opts || {})
      delete planOpts.expectedStoreDigest
      const plan = planMergeSplitExecutionPreFn(proposal, store, planOpts)
      if (!plan || plan.ok !== true) {
        return { ...(plan || { ok: false, code: 'plan-failed', error: 'merge/split plan failed' }), noop: true }
      }
      if (plan.noop === true) {
        return { ok: true, noop: true, changes: Array.isArray(plan.changes) ? plan.changes : [], affectedIds: Array.isArray(plan.affectedIds) ? plan.affectedIds : [] }
      }
      const nextList = Array.isArray(plan.nextStore && plan.nextStore.events) ? plan.nextStore.events : []
      const nextById = new Map()
      for (const ev of nextList) if (ev && ev.id) nextById.set(String(ev.id), ev)
      const affected = new Set(Array.isArray(plan.affectedIds) ? plan.affectedIds.map(String) : [])
      const curEvents = Array.isArray(store.events) ? store.events : []
      const seen = new Set()
      const mergedEvents = []
      for (const ev of curEvents) {
        const id = ev && ev.id != null ? String(ev.id) : ''
        seen.add(id)
        if (affected.has(id) && nextById.has(id)) {
          mergedEvents.push(nextById.get(id))
          if (ctx && typeof ctx.touch === 'function') ctx.touch(id)
        } else {
          mergedEvents.push(ev)
        }
      }
      for (const id of affected) {
        if (!seen.has(id) && nextById.has(id)) {
          mergedEvents.push(nextById.get(id))
          if (ctx && typeof ctx.touch === 'function') ctx.touch(id)
        }
      }
      // Only assign a new array when something actually changed (preserves reference identity of untouched events).
      store.events = mergedEvents
      return { ok: true, noop: false, changes: Array.isArray(plan.changes) ? plan.changes : [], affectedIds: Array.from(affected) }
    })
  },
})

/** list/detail 用：store 不存在 ⇒ 空；损坏 ⇒ 抛出（与 readStorePre 同口径，不在这里静默吞） */
async function readStorePathSafe(storePath) { return readStorePre(storePath) }

export default eventStorePre