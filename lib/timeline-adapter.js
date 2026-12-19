/**
 * timeline-adapter.js —— 任务 C：DSH 官方 Timeline 可选只读适配（第一阶段 · 最小只读原型）
 *
 * 目标与红线（不可协商）：
 *   ① 官方 Timeline（@deepseek-ai/dsh-timeline）只做适配，不替代 Auto Memory；
 *   ② Auto Memory 自己的白板看板、事件管理、语义分析保持独立、完整、可用；
 *   ③ Timeline 必须可开关；关闭后核心功能不得依赖 Timeline；
 *   ④ 第一阶段不替换生产界面、不改变默认行为；本模块只读，不改写事件/检查点/来源数据。
 *
 * 本模块只做「数据映射 + 只读视图」：
 *   - 官方侧：通过宿主可选服务 ctx.timeline 的只读方法 stateOf(session) 读取投影视图
 *     （TimelineView = { trees, annotations, activeTreeId, reports, error }），逐字段归一化。
 *   - Auto Memory 侧：只读读取工作区 handoff/event-store.json（事件/检查点/四段/来源计数），
 *     产出只读摘要，不改写文件、不写回 Timeline、不产生新的 Timeline 记录。
 *   - 两侧互不阻断：任一侧不可用/版本变化/字段不匹配时，输出显式 reason/fallback 并保留另一侧。
 *
 * 实现边界（与测绘文档 docs/timeline-adapter/SURVEY.zh-CN.md 同源）：
 *   - 稳定读取入口只有宿主 Timeline 服务 stateOf(session).view；官方 Timeline 未开放
 *     「第三方事件源注入任务树/报告」的扩展点，因此本原型不尝试写入 Timeline。
 *   - 官方 Timeline 处于 experimental（host 0.3.0-rc.4 中 @deepseek-ai/dsh-timeline@0.3.0-rc.4，
 *     projection stateVersion=9），兼容性以结构探测 + 字段容错为准，不绑定单一版本号。
 */

import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'

/** 只读适配输出 schema 版本（与记录的官方版本无关；变化时只影响本适配器输出形状）。 */
export const TIMELINE_ADAPTER_SCHEMA = 'dsh_timeline_adapter_pre_v1'
/** 适配器版本。 */
export const TIMELINE_ADAPTER_VERSION = 'pre_v1'
/** 官方 Timeline 在 SessionProjectionMap 中的投影键。 */
export const TIMELINE_PROJECTION_KEY = 'timeline'
/** 官方 Timeline 包名。 */
export const TIMELINE_PACKAGE_NAME = '@deepseek-ai/dsh-timeline'
/** 测绘基线（仅作诊断/文档对照，不作为兼容性硬判据）。 */
export const TIMELINE_KNOWN_BASELINE = Object.freeze({
  packageVersion: '0.3.0-rc.4',
  projectionStateVersion: 9,
  recordVersion: 1,
  checkpointFormat: 'dsh-timeline-tree',
  checkpointVersion: 1,
})

/** Auto Memory 事件库读出的默认上限（显式截断并回报 truncated，不静默丢数据）。 */
export const DEFAULT_EVENT_READ_LIMIT = 200
/** 单次读取/归一化最多保留的 warnings 条数；超出计数进 warningsOmitted（不静默丢告警）。 */
export const MAX_ADAPTER_WARNINGS = 200

/**
 * Auto Memory 能力 → 官方 Timeline 适配分类（与测绘文档矩阵一一对应）。
 * disposition: reuse=可复用 / coexist=可并置 / unsupported=无法适配
 */
export const TIMELINE_CAPABILITY_MATRIX = Object.freeze([
  {
    id: 'official-view-readonly',
    capability: '官方 Timeline 任务树/进度/报告/讨论只读投影',
    disposition: 'reuse',
    reason: '宿主 ctx.timeline.stateOf(session).view 是现成的只读投影视图；适配器直接读取并归一化，不重算官方进度、不修改原始状态。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#TimelineStorage.stateOf',
      'deepseek-harness/packages/experimental/timeline/src/projection.ts#createProjection/viewSchema',
    ],
  },
  {
    id: 'event-readonly-side-by-side',
    capability: '事件库只读摘要（事件/检查点/四段/来源计数）',
    disposition: 'coexist',
    reason: '事件头、checkpoints 四段与 events 列表可只读并置到适配视图；不写入官方 Timeline，也不把 Timeline 数据写回 Auto Memory。',
    evidence: [
      'dsh-auto-memory/lib/event-store.js#EVENT_TOP_FIELDS/validateEventPre',
      'dsh-auto-memory/lib/event-write.js#appendCheckpointPre',
      'dsh-auto-memory/lib/timeline-adapter.js#readAutoMemoryEventsPre',
    ],
  },
  {
    id: 'event-to-timeline-task-ids-status',
    capability: '事件 ID/状态机/生命周期迁移为 Timeline 任务树',
    disposition: 'unsupported',
    reason: 'ID 体系不同（evt_<8hex> vs host 分配 tree-/report-/note- 与 agent 指定 task id）；状态机不同（active/paused/closed vs pending/active/paused/blocked/done/retired）；且官方 Timeline 写入需 live Session + durable persistence 并会追加 plugin:timeline/* 到 Session log，违反只读优先。',
    evidence: [
      'dsh-auto-memory/lib/event-store.js#newEventIdPre/EVENT_STATUSES/validateEventPre',
      'deepseek-harness/packages/experimental/timeline/src/records.ts#newId/taskStateSchema.statuses',
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#TimelineStorage.append/available',
    ],
  },
  {
    id: 'checkpoint-quad-side-by-side',
    capability: '检查点四段（goal/state/dead/next）与事件四段（goal/doing/deadend/next）',
    disposition: 'coexist',
    reason: '文案语义相近，可只读并置展示（附 statusHint 提示）；但与 Timeline Task（title/description/note/details/history/done/timeShare/priority）字段不等价，不伪装为官方任务字段。',
    evidence: [
      'dsh-auto-memory/lib/event-store.js#CHECKPOINT_QUAD_FIELDS',
      'deepseek-harness/packages/experimental/timeline/src/records.ts#taskStateSchema/taskRevisionSchema',
    ],
  },
  {
    id: 'whiteboard-kanban-side-by-side',
    capability: '白板看板（PLAN.md 投影 / 白板画布 / 事件卡片）',
    disposition: 'coexist',
    reason: '保持 Auto Memory 独立页面与投影写路径不变；只读适配视图可与其并置展示官方任务树/报告摘要，不替换、不改写 PLAN.md/卡片锚点。',
    evidence: [
      'dsh-auto-memory/lib/plan-render.js#renderPlan',
      'dsh-auto-memory/lib/wb-contract.js#parseWhiteboardPre',
      'dsh-auto-memory/lib/client.js#conversation.view auto-memory-pre-kanban',
    ],
  },
  {
    id: 'handoff-ledger-vs-interval-reports',
    capability: '交接账本/历史交接 → 官方 Timeline 定时报告（IntervalReport）',
    disposition: 'unsupported',
    reason: 'Timeline 报告需要 policy/level/children/coverage/contextSeq/summary{progress,uncertainties,userActions}，由独立调度器调用模型生成并写 plugin:timeline/report；与 Auto Memory 交接账本的四段文本/检查点语义及零额外模型调用边界不同，不能直接迁移或互相替代。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/records.ts#reportSchema',
      'deepseek-harness/packages/experimental/timeline/src/reports.ts#installReports',
      'dsh-auto-memory/lib/event-write.js#appendHandoffCheckpointPre',
    ],
  },
  {
    id: 'event-attribution-regroup',
    capability: '事件归属建议/异常提醒/语义化事件重整/审计',
    disposition: 'unsupported',
    reason: '官方 Timeline 只有任务修订 history、timeline/priority 事件与 owner RPC；没有事件归属、来源审计或语义重整扩展点，无法在不硬造接口的前提下接入。',
    evidence: [
      'dsh-auto-memory/lib/event-attribution/index.js',
      'dsh-auto-memory/lib/event-regroup.js',
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#timeline/priority',
    ],
  },
  {
    id: 'semantic-analysis-recall',
    capability: '语义分析/语义检索/嵌入/召回融合（JS/Python sidecar）',
    disposition: 'unsupported',
    reason: '官方 Timeline 不提供语义检索/嵌入/激活判定扩展点（模型可见工具仅任务/报告/讨论相关）；该能力域保持 Auto Memory 自研，不依赖 Timeline。',
    evidence: [
      'dsh-auto-memory/lib/semantic-js.js#createJsSemanticEnginePre',
      'dsh-auto-memory/lib/semantic-decide.js#decideActivation',
      'deepseek-harness/packages/experimental/timeline/src/tools.ts#installTools',
    ],
  },
  {
    id: 'three-layer-memory-consolidation',
    capability: '三层记忆写入/自动沉淀/反思/蒸馏/注入召回',
    disposition: 'unsupported',
    reason: '官方 Timeline 持久化只覆盖 Session log 的 plugin:timeline/* 记录；没有用户级/项目级/日志 Markdown 记忆、反思、蒸馏与上下文注入扩展点。Auto Memory 保留自研链路。',
    evidence: [
      'dsh-auto-memory/lib/index.js#renderMemoryStatic/renderMemoryDynamic',
      'dsh-auto-memory/lib/memory-writer.js#MemoryDocumentStore',
      'deepseek-harness/packages/experimental/timeline/src/records.ts#TimelineRecordMap',
    ],
  },
  {
    id: 'procedural-skills',
    capability: '技能库/过程记忆（procedure 生命周期）',
    disposition: 'unsupported',
    reason: 'Timeline 任务树不是可复用技能/流程模型（无 procedure 身份、successCriteria、跨会话采用统计）；无法适配，保留 procedure-store。',
    evidence: [
      'dsh-auto-memory/lib/procedure-store.js#ProceduralStore',
      'deepseek-harness/packages/experimental/timeline/src/records.ts#TimelineView',
    ],
  },
  {
    id: 'team-external-migration',
    capability: '团队协作、外部记忆继承、迁移/升级导入导出',
    disposition: 'unsupported',
    reason: 'Timeline 的 checkpoint 只覆盖 dsh-timeline-tree v1（title/description/tasks/discussions/metadata），不含团队元数据/外部工具会话/迁移包，也没有团队同步扩展点。',
    evidence: [
      'dsh-auto-memory/lib/team-sync.js',
      'dsh-auto-memory/lib/upgrade-apply.js',
      'deepseek-harness/packages/experimental/timeline/src/checkpoint.ts#Checkpoint.fromString/toJson',
    ],
  },
  {
    id: 'timeline-external-injection',
    capability: '把 Auto Memory 事件作为官方 Timeline 任务/报告的外部数据源写入',
    disposition: 'unsupported',
    reason: '官方 Timeline 未提供第三方事件源注入/适配扩展点：写入只通过 timeline_* agent 工具（timeline_tasks 等）、owner-only RPC /timeline(edit) 或内部 ctx.timeline.append；timeline/installation 是安装归属判定事件、timeline/priority 是通知事件，均非数据注入扩展点；且写入会改 Session log，违反「只读优先」。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/tools.ts#installTools',
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#TimelineStorage.edit',
      'deepseek-harness/packages/experimental/timeline/src/delegation.ts#planningOwner/installDelegation',
    ],
  },
  {
    id: 'official-checkpoint-import-export',
    capability: '官方 Timeline checkpoint 导入导出（/timeline @file）承接 Auto Memory 数据',
    disposition: 'unsupported',
    reason: 'dsh-timeline-tree v1 只含 title/description/elapsedMs/tasks/discussions/metadata，无事件/检查点四段/percept/来源/语义/团队字段；导入会在当前 Session 写入 plugin:timeline/import + import-ready 并可能触发 continuation，违反只读优先。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/checkpoint.ts#Checkpoint.fromString/toJson',
      'deepseek-harness/packages/experimental/timeline/src/command.ts#installCommand',
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#TimelineStorage.transfer',
    ],
  },
  {
    id: 'timeline-discussion-control',
    capability: '官方讨论/暂停继续控制/优先级 ↔ Auto Memory 事件状态',
    disposition: 'unsupported',
    reason: 'Actor 与入口不同：Timeline 讨论/control/priority 由 owner RPC 或 agent 工具写入，target 是 tree/task/report；Auto Memory 事件状态由事件库写路径维护；无双向映射扩展点，只读视图可显示 annotations 但不等价。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/storage.ts#TimelineStorage.edit/control',
      'deepseek-harness/packages/experimental/timeline/src/protocol.ts#editRequestSchema',
      'dsh-auto-memory/lib/event-store.js#eventStorePre.set/append',
    ],
  },
  {
    id: 'guidance-reminders-delegation',
    capability: '官方系统提示词规划指引/提醒/委派工具屏蔽',
    disposition: 'unsupported',
    reason: 'Timeline guidance/reminders/delegation 注入规划指引、迭代提醒与 worker 工具屏蔽，会改变模型上下文/前缀缓存并与 Auto Memory 自有注入/委派流程独立；不能互相替代，仅在只读视图中读取结果。',
    evidence: [
      'deepseek-harness/packages/experimental/timeline/src/guidance.ts#installGuidance',
      'deepseek-harness/packages/experimental/timeline/src/reminders.ts#installReminders',
      'deepseek-harness/packages/experimental/timeline/src/delegation.ts#installDelegation',
    ],
  },
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function safeText(value, max = 4000) {
  if (typeof value !== 'string') return ''
  return value.length > max ? value.slice(0, max) : value
}

function safeNullableText(value, max = 400) {
  if (value === null || value === undefined) return null
  return safeText(value, max)
}

function safeError(error) {
  return String((error && error.message) || error || 'unknown-error').slice(0, 400)
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

/**
 * 软探测宿主 Timeline 服务。
 * 绝不把 timeline 加入 Auto Memory 的 inject（可选适配，Timeline 未启用时不得阻塞插件加载）。
 *
 * @param {object} [ctx] 插件上下文（cordis Context 风格，提供 get(name)）。
 * @returns {{available:boolean, service:object|null, reason:string|null, message:string|null}}
 */
export function probeTimelineServicePre(ctx) {
  let service
  try {
    if (ctx && typeof ctx.get === 'function') service = ctx.get(TIMELINE_PROJECTION_KEY)
    if (service === undefined && ctx && ctx.timeline !== undefined) service = ctx.timeline
  } catch (error) {
    return {
      available: false,
      service: null,
      reason: 'timeline-probe-failed',
      message: '探测 ctx.timeline 服务失败: ' + safeError(error),
    }
  }
  if (!service || typeof service.stateOf !== 'function') {
    return {
      available: false,
      service: null,
      reason: 'timeline-service-unavailable',
      message: '宿主未加载/未启用官方 Timeline（ctx.timeline 不可用）；适配视图省略官方区块，Auto Memory 自研能力独立可用。',
    }
  }
  return { available: true, service, reason: null, message: null }
}

/**
 * 找到宿主 Session 对象（官方 TimelineStorage.stateOf 需要真实 live Session）。
 * 只做只读查询；拿不到返回 null，不抛。
 */
function resolveSessionPre(options = {}) {
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''
  if (!sessionId) return { session: null, sessionId: null, reason: 'session-id-required' }
  if (options.session && typeof options.session === 'object') return { session: options.session, sessionId, reason: null }
  let sessions = options.sessions
  if (!sessions && options.ctx && typeof options.ctx.get === 'function') {
    try { sessions = options.ctx.get('sessions') } catch (_) { sessions = undefined }
  }
  if (!sessions && options.ctx && options.ctx.sessions) sessions = options.ctx.sessions
  if (!sessions || typeof sessions.get !== 'function') {
    return { session: null, sessionId, reason: 'sessions-service-unavailable' }
  }
  try {
    const session = sessions.get(sessionId)
    if (!session) return { session: null, sessionId, reason: 'session-not-live' }
    return { session, sessionId, reason: null }
  } catch (error) {
    return { session: null, sessionId, reason: 'session-lookup-failed: ' + safeError(error) }
  }
}

const TASK_STATUSES = Object.freeze(['pending', 'active', 'paused', 'blocked', 'done', 'retired'])
const TASK_MODES = Object.freeze(['serial', 'parallel'])
const PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3'])
const REPORT_SOURCES = Object.freeze(['model', 'no-activity'])
const TARGET_KINDS = Object.freeze(['tree', 'task', 'report'])

/** 归一化单个 Timeline Task（严格按已知 schema 字段读取；未知/非法字段丢弃并计入 warnings）。 */
function normalizeTaskPre(raw, treeId, index, warnings, dropped) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id.trim()) {
    dropped.tasks++
    warnings.push('task-invalid:' + treeId + '@' + index)
    return null
  }
  const statusRaw = typeof raw.status === 'string' ? raw.status : ''
  if (statusRaw && !TASK_STATUSES.includes(statusRaw)) warnings.push('task-status-unknown:' + treeId + '/' + raw.id + '=' + statusRaw)
  const done = Array.isArray(raw.done) && raw.done.length === 2 && finiteNumber(raw.done[0]) && finiteNumber(raw.done[1])
    ? [raw.done[0], raw.done[1]]
    : null
  const history = Array.isArray(raw.history)
    ? raw.history.filter((item) => isPlainObject(item)).slice(0, 50).map((item) => ({
        at: finiteNumber(item.at) ? item.at : null,
        title: safeText(item.title, 120),
        status: safeText(item.status, 20),
        note: safeText(item.note, 400),
        progress: finiteNumber(item.progress) ? item.progress : null,
        previousProgress: finiteNumber(item.previousProgress) ? item.previousProgress : null,
      }))
    : []
  return {
    id: raw.id,
    parent: typeof raw.parent === 'string' ? raw.parent : null,
    title: safeText(raw.title, 120),
    description: safeText(raw.description, 320),
    status: pickEnum(statusRaw, TASK_STATUSES, statusRaw || 'unknown'),
    done,
    timeShare: finiteNumber(raw.timeShare) ? raw.timeShare : null,
    remaining: finiteNumber(raw.remaining) ? raw.remaining : null,
    mode: pickEnum(raw.mode, TASK_MODES, 'unknown'),
    note: safeText(raw.note, 400),
    details: safeText(raw.details, 4000),
    priority: raw.priority === null || raw.priority === undefined ? null : (PRIORITIES.includes(raw.priority) ? raw.priority : safeText(raw.priority, 8)),
    createdAt: finiteNumber(raw.createdAt) ? raw.createdAt : null,
    updatedAt: finiteNumber(raw.updatedAt) ? raw.updatedAt : null,
    historyCount: Array.isArray(raw.history) ? raw.history.length : 0,
    history,
  }
}

/** 归一化单个 interval report。 */
function normalizeReportPre(raw, index, warnings, dropped) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id.trim()) {
    dropped.reports++
    warnings.push('report-invalid@' + index)
    return null
  }
  const sourceRaw = typeof raw.source === 'string' ? raw.source : ''
  if (sourceRaw && !REPORT_SOURCES.includes(sourceRaw)) warnings.push('report-source-unknown:' + raw.id + '=' + sourceRaw)
  const summary = isPlainObject(raw.summary)
    ? {
        progress: Array.isArray(raw.summary.progress) ? raw.summary.progress.map((v) => safeText(v, 600)).slice(0, 4) : [],
        uncertainties: Array.isArray(raw.summary.uncertainties) ? raw.summary.uncertainties.map((v) => safeText(v, 600)).slice(0, 5) : [],
        userActions: Array.isArray(raw.summary.userActions) ? raw.summary.userActions.map((v) => safeText(v, 600)).slice(0, 5) : [],
      }
    : null
  return {
    id: raw.id,
    level: finiteNumber(raw.level) ? raw.level : null,
    start: finiteNumber(raw.start) ? raw.start : null,
    end: finiteNumber(raw.end) ? raw.end : null,
    createdAt: finiteNumber(raw.createdAt) ? raw.createdAt : null,
    policy: safeText(raw.policy, 200),
    children: Array.isArray(raw.children) ? raw.children.filter((v) => typeof v === 'string').slice(0, 64) : [],
    source: pickEnum(sourceRaw, REPORT_SOURCES, sourceRaw || 'unknown'),
    toolCount: finiteNumber(raw.toolCount) ? raw.toolCount : null,
    covered: finiteNumber(raw.covered) ? raw.covered : null,
    contextSeq: finiteNumber(raw.contextSeq) ? raw.contextSeq : null,
    workMs: finiteNumber(raw.workMs) ? raw.workMs : undefined,
    ranges: Array.isArray(raw.ranges) ? raw.ranges.filter((r) => Array.isArray(r) && r.length === 2).slice(0, 128).map((r) => [Number(r[0]), Number(r[1])]) : undefined,
    summary,
  }
}

/** 归一化单个 annotation（讨论/控制请求）。 */
function normalizeAnnotationPre(raw, index, warnings, dropped) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !isPlainObject(raw.target)) {
    dropped.annotations++
    warnings.push('annotation-invalid@' + index)
    return null
  }
  const targetRaw = raw.target
  const kind = typeof targetRaw.kind === 'string' ? targetRaw.kind : ''
  if (!TARGET_KINDS.includes(kind)) {
    dropped.annotations++
    warnings.push('annotation-target-invalid@' + index + '=' + kind)
    return null
  }
  const target = { kind, tree: typeof targetRaw.tree === 'string' ? targetRaw.tree : null }
  if (typeof targetRaw.task === 'string') target.task = targetRaw.task
  if (typeof targetRaw.report === 'string') target.report = targetRaw.report
  const reply = isPlainObject(raw.reply)
    ? { text: safeText(raw.reply.text, 4000), createdAt: finiteNumber(raw.reply.createdAt) ? raw.reply.createdAt : null }
    : null
  const control = isPlainObject(raw.control)
    ? {
        action: safeText(raw.control.action, 16),
        delivery: safeText(raw.control.delivery, 16),
        outcome: isPlainObject(raw.control.outcome)
          ? { status: safeText(raw.control.outcome.status, 24), at: finiteNumber(raw.control.outcome.at) ? raw.control.outcome.at : null }
          : null,
      }
    : undefined
  return {
    id: raw.id,
    target,
    text: safeText(raw.text, 4000),
    createdAt: finiteNumber(raw.createdAt) ? raw.createdAt : null,
    reply,
    ...(control === undefined ? {} : { control }),
  }
}

/**
 * 把官方 TimelineView 归一化为只读适配模型。
 * 结构不匹配时返回 compatible:false + issues（不崩溃、不静默吞错）。
 *
 * @param {unknown} rawView 官方 Timeline 投影视图（TimelineView）。
 * @returns {object} { compatible, reason?, issues?, observedKeys?, view?, warnings, dropped }
 */
export function normalizeTimelineViewPre(rawView) {
  const warnings = []
  let warningsOmitted = 0
  const warningSink = {
    push(text) {
      if (warnings.length < MAX_ADAPTER_WARNINGS) warnings.push(text)
      else warningsOmitted++
    },
  }
  const dropped = { trees: 0, tasks: 0, reports: 0, annotations: 0 }
  if (!isPlainObject(rawView)) {
    return {
      compatible: false,
      reason: 'timeline-view-not-object',
      issues: ['view'],
      observedKeys: [],
      view: null,
      warnings,
      warningsOmitted,
      dropped,
    }
  }
  const issues = []
  if (!Array.isArray(rawView.trees)) issues.push('trees')
  if (!Array.isArray(rawView.annotations)) issues.push('annotations')
  if (!Array.isArray(rawView.reports)) issues.push('reports')
  if (!(rawView.activeTreeId === null || typeof rawView.activeTreeId === 'string')) issues.push('activeTreeId')
  if (!(rawView.error === null || typeof rawView.error === 'string')) issues.push('error')
  if (issues.length > 0) {
    return {
      compatible: false,
      reason: 'timeline-view-shape-mismatch',
      issues,
      observedKeys: Object.keys(rawView).slice(0, 40),
      view: null,
      warnings,
      warningsOmitted,
      dropped,
    }
  }

  const trees = []
  for (let i = 0; i < rawView.trees.length; i++) {
    const rawTree = rawView.trees[i]
    if (!isPlainObject(rawTree) || typeof rawTree.id !== 'string' || !rawTree.id.trim()) {
      dropped.trees++
      warningSink.push('tree-invalid@' + i)
      continue
    }
    const rawTasks = Array.isArray(rawTree.tasks) ? rawTree.tasks : []
    if (!Array.isArray(rawTree.tasks)) warningSink.push('tree-tasks-invalid:' + rawTree.id)
    const tasks = []
    for (let t = 0; t < rawTasks.length; t++) {
      const task = normalizeTaskPre(rawTasks[t], rawTree.id, t, warningSink, dropped)
      if (task) tasks.push(task)
    }
    trees.push({
      id: rawTree.id,
      title: safeText(rawTree.title, 120),
      description: safeText(rawTree.description, 320),
      createdAt: finiteNumber(rawTree.createdAt) ? rawTree.createdAt : null,
      lastTaskUpdate: finiteNumber(rawTree.lastTaskUpdate) ? rawTree.lastTaskUpdate : null,
      taskCount: tasks.length,
      tasks,
    })
  }

  const reports = []
  for (let i = 0; i < rawView.reports.length; i++) {
    const report = normalizeReportPre(rawView.reports[i], i, warningSink, dropped)
    if (report) reports.push(report)
  }

  const annotations = []
  for (let i = 0; i < rawView.annotations.length; i++) {
    const annotation = normalizeAnnotationPre(rawView.annotations[i], i, warningSink, dropped)
    if (annotation) annotations.push(annotation)
  }

  return {
    compatible: true,
    view: {
      trees,
      reports,
      annotations,
      activeTreeId: rawView.activeTreeId,
      error: rawView.error,
    },
    warnings,
    warningsOmitted,
    dropped,
  }
}

/**
 * 读取官方 Timeline 只读视图（不写入、不改动原对象）。
 *
 * @param {object} [options]
 * @param {object} [options.ctx] 插件上下文（软探测 ctx.timeline / ctx.sessions）。
 * @param {object} [options.timelineService] 直接注入 Timeline 服务（测试/调用方）。
 * @param {object} [options.sessions] 直接注入 sessions 服务（测试/调用方）。
 * @param {object} [options.session] 直接注入 live Session 对象（测试/调用方）。
 * @param {string} [options.sessionId] 会话标识。
 * @returns {Promise<object>} 结构化结果（永不抛；任何异常进 reason/message）。
 */
export async function readTimelineSnapshotPre(options = {}) {
  const sessionId = typeof options.sessionId === 'string' && options.sessionId.trim() ? options.sessionId.trim() : null
  const fallbackText = '官方 Timeline 不可用或版本不匹配：仅省略官方区块；Auto Memory 自研事件/白板/语义能力独立可用（未读取或改写任何 Timeline 数据）。'
  if (sessionId === null && options.session === undefined) {
    return {
      available: false,
      compatible: false,
      reason: 'session-id-required',
      message: '读取官方 Timeline 投影需要显式 sessionId（不拿全局当前会话冒充）。',
      sessionId: null,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [],
      dropped: null,
      fallback: fallbackText,
    }
  }
  let service = options.timelineService
  if (!service) {
    const probe = probeTimelineServicePre(options.ctx)
    if (!probe.available) {
      return {
        available: false,
        compatible: false,
        reason: probe.reason,
        message: probe.message,
        sessionId,
        baseline: TIMELINE_KNOWN_BASELINE,
        view: null,
        warnings: [],
        dropped: null,
        fallback: fallbackText,
      }
    }
    service = probe.service
  }
  if (!service || typeof service.stateOf !== 'function') {
    return {
      available: false,
      compatible: false,
      reason: 'timeline-service-contract-mismatch',
      message: 'Timeline 服务缺少只读 stateOf(session) 方法（版本/契约变化）；未尝试任何写入。',
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [],
      dropped: null,
      fallback: fallbackText,
    }
  }
  const resolved = resolveSessionPre({ ...options, sessionId })
  if (!resolved.session) {
    return {
      available: false,
      compatible: false,
      reason: resolved.reason,
      message: '官方 Timeline 需要 live Session 才能读取投影视图（当前拿不到 session=' + String(sessionId || '') + '）。',
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [],
      dropped: null,
      fallback: fallbackText,
    }
  }

  let state
  try {
    // 官方 TimelineStorage.stateOf 当前为同步；这里 await 兼容未来变为异步的版本变化。
    state = await service.stateOf(resolved.session)
  } catch (error) {
    return {
      available: true,
      compatible: false,
      reason: 'timeline-state-read-failed',
      message: '读取官方 Timeline 投影失败: ' + safeError(error),
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [],
      dropped: null,
      fallback: fallbackText,
    }
  }

  // 当前（stateVersion=9）state 为 TimelineState，含 view 字段；若未来 stateOf 直接返回 view，
  // 则把 state 本身当 view 尝试结构探测（并在 warnings 标明兼容分支）。
  let rawView
  const warnings = []
  if (isPlainObject(state) && 'view' in state) rawView = state.view
  else {
    rawView = state
    warnings.push('timeline-state-view-wrapper-missing')
  }
  let normalized
  try {
    normalized = normalizeTimelineViewPre(rawView)
  } catch (error) {
    return {
      available: true,
      compatible: false,
      reason: 'timeline-view-normalize-failed',
      message: '归一化官方 Timeline 视图失败: ' + safeError(error),
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [...warnings],
      dropped: null,
      fallback: fallbackText,
    }
  }
  if (!normalized.compatible) {
    return {
      available: true,
      compatible: false,
      reason: normalized.reason,
      message: '官方 Timeline 视图结构不匹配（缺/错字段: ' + normalized.issues.join(',') + '），已拒绝猜测映射。',
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      issues: normalized.issues,
      observedKeys: normalized.observedKeys,
      view: null,
      warnings: [...warnings, ...normalized.warnings],
      warningsOmitted: normalized.warningsOmitted,
      dropped: normalized.dropped,
      fallback: fallbackText,
    }
  }
  return {
    available: true,
    compatible: true,
    reason: null,
    message: null,
    sessionId,
    baseline: TIMELINE_KNOWN_BASELINE,
    view: normalized.view,
    warnings: [...warnings, ...normalized.warnings],
    warningsOmitted: normalized.warningsOmitted,
    dropped: normalized.dropped,
    fallback: null,
  }
}

const EVENT_STATUS_HINT = Object.freeze({
  active: 'active',
  paused: 'paused',
  closed: 'done',
})

/**
 * 只读读取 Auto Memory 事件库（handoff/event-store.json），产出适配用只读摘要。
 * 绝不写盘；缺文件按空库处理；损坏/结构不匹配显式报错；坏条目跳过并计 warnings。
 *
 * @param {string} storePath 事件库绝对路径。
 * @param {object} [options]
 * @param {number} [options.limit] 最多返回事件条数（默认 200，截断显式回报）。
 * @returns {Promise<object>}
 */
export async function readAutoMemoryEventsPre(storePath, options = {}) {
  const source = typeof storePath === 'string' ? storePath : ''
  const limitRaw = finiteNumber(options.limit) ? Math.floor(options.limit) : DEFAULT_EVENT_READ_LIMIT
  const limit = limitRaw > 0 ? limitRaw : DEFAULT_EVENT_READ_LIMIT
  const base = {
    ok: false,
    exists: false,
    source: source || null,
    schema: null,
    total: 0,
    storedTotal: 0,
    returned: 0,
    truncated: false,
    skipped: 0,
    events: [],
    warnings: [],
    warningsOmitted: 0,
    reason: null,
    message: null,
    fallback: null,
  }
  if (!source) {
    return {
      ...base,
      reason: 'event-store-path-unavailable',
      message: '未解析到本会话工作区事件库路径（sessionId/ws 未提供或工作区未绑定）；不拿全局工作区冒充。',
      fallback: 'Auto Memory 原有事件/白板/语义入口不受影响；适配视图省略 Auto Memory 事件区块。',
    }
  }
  if (!existsSync(source)) {
    return {
      ...base,
      ok: true,
      exists: false,
      warnings: ['event-store-missing'],
      message: '事件库文件尚不存在（空数据，非错误）。',
    }
  }
  let raw
  try {
    raw = await readFile(source, 'utf8')
  } catch (error) {
    return {
      ...base,
      exists: true,
      reason: 'event-store-read-failed',
      message: '读取事件库失败: ' + safeError(error),
      fallback: 'Auto Memory 原有事件/白板/语义入口不受影响；适配视图省略该区块。',
    }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      ...base,
      exists: true,
      reason: 'event-store-corrupt',
      message: 'event-store.json 不是合法 JSON: ' + safeError(error),
      fallback: '保留原文件不改写；Auto Memory 原有入口照常工作；适配视图显式报告损坏。',
    }
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.events)) {
    return {
      ...base,
      exists: true,
      reason: 'event-store-shape-mismatch',
      message: 'event-store.json 缺少 events 数组或结构非法（字段不匹配）。',
      fallback: '不猜测迁移；Auto Memory 原有入口照常工作；适配视图显式报告不匹配。',
    }
  }

  const warnings = []
  let warningsOmitted = 0
  const pushWarning = (text) => {
    if (warnings.length < MAX_ADAPTER_WARNINGS) warnings.push(text)
    else warningsOmitted++
  }
  let skipped = 0
  const events = []
  const storedTotal = parsed.events.length
  for (let i = 0; i < parsed.events.length; i++) {
    if (events.length >= limit) break
    const ev = parsed.events[i]
    if (!isPlainObject(ev)) {
      skipped++
      pushWarning('event-invalid@' + i)
      continue
    }
    if (typeof ev.id !== 'string' || !ev.id.trim()) {
      skipped++
      pushWarning('event-missing-id@' + i)
      continue
    }
    const checkpoints = Array.isArray(ev.checkpoints) ? ev.checkpoints : null
    if (checkpoints === null && ev.checkpoints !== undefined) pushWarning('event-checkpoints-not-array:' + ev.id)
    const cps = checkpoints || []
    const lastCp = cps.length > 0 && isPlainObject(cps[cps.length - 1]) ? cps[cps.length - 1] : null
    const sections = isPlainObject(ev.sections) ? ev.sections : {}
    if (!isPlainObject(ev.sections) && ev.sections !== undefined) pushWarning('event-sections-invalid:' + ev.id)
    const statusRaw = typeof ev.status === 'string' ? ev.status : 'unknown'
    events.push({
      id: ev.id,
      name: safeText(ev.name, 120),
      summary: safeText(ev.summary, 400),
      status: statusRaw,
      outcome: safeNullableText(ev.outcome, 400),
      pausedReason: safeNullableText(ev.pausedReason, 400),
      kind: safeText(ev.kind, 40) || 'unknown',
      confidence: safeText(ev.confidence, 20) || 'unknown',
      createdAt: finiteNumber(ev.createdAt) ? ev.createdAt : 0,
      updatedAt: finiteNumber(ev.updatedAt) ? ev.updatedAt : 0,
      startMs: finiteNumber(ev.startMs) ? ev.startMs : 0,
      endMs: finiteNumber(ev.endMs) ? ev.endMs : 0,
      sections: {
        goal: safeText(sections.goal, 4000),
        doing: safeText(sections.doing, 4000),
        deadend: safeText(sections.deadend, 4000),
        next: safeText(sections.next, 4000),
      },
      checkpointCount: cps.length,
      latestCheckpoint: lastCp
        ? {
            at: finiteNumber(lastCp.at) ? lastCp.at : null,
            kind: safeText(lastCp.kind, 40),
            text: safeText(lastCp.text, 1000),
            goal: safeText(lastCp.goal, 400),
            state: safeText(lastCp.state, 400),
            dead: safeText(lastCp.dead, 400),
            next: safeText(lastCp.next, 400),
          }
        : null,
      membersCount: Array.isArray(ev.members) ? ev.members.length : 0,
      outcomesCount: Array.isArray(ev.outcomes) ? ev.outcomes.length : 0,
      // 只读提示：仅用于并置展示，不产生 Timeline 任务对象、不写回任何存储。
      mappingHint: {
        readOnly: true,
        timelineStatusHint: EVENT_STATUS_HINT[statusRaw] || 'unknown',
        equivalentToTimelineTask: false,
      },
    })
  }
  const returned = events.length
  const truncated = returned < storedTotal - skipped
  return {
    ok: true,
    exists: true,
    source,
    schema: typeof parsed.schema === 'string' ? parsed.schema : null,
    total: storedTotal - skipped,
    storedTotal,
    returned,
    truncated,
    skipped,
    events,
    warnings,
    warningsOmitted,
    reason: skipped > 0 ? 'event-records-partially-invalid' : null,
    message: skipped > 0 ? ('事件库中有 ' + skipped + ' 条记录结构不合法/缺 id，已跳过并在 warnings 记录。') : null,
    fallback: null,
  }
}

/**
 * 组合适配视图：官方 Timeline 只读投影 + Auto Memory 事件只读摘要（并置）。
 * 开关关闭时立即返回 disabled，不读取任何数据、不触碰任何服务。
 *
 * @param {object} [options]
 * @param {boolean} [options.enabled] 开关（配置项 timelineAdapterEnabled）。
 * @param {object} [options.ctx] 宿主插件上下文。
 * @param {string} [options.sessionId] 会话 id。
 * @param {string} [options.storePath] 已解析的事件库路径（handoff/event-store.json）。
 * @param {number} [options.limit] 事件摘要返回上限。
 * @param {number} [options.now] 生成时间（测试可控）。
 * @param {object} [options.timelineService] 注入 Timeline 服务（直接调用/测试）。
 * @param {object} [options.sessions] 注入 sessions 服务（直接调用/测试）。
 * @param {object} [options.session] 注入 live Session（直接调用/测试）。
 * @returns {Promise<object>}
 */
export async function buildTimelineAdapterViewPre(options = {}) {
  const now = finiteNumber(options.now) ? options.now : Date.now()
  const enabled = options.enabled === true
  const sessionId = typeof options.sessionId === 'string' && options.sessionId.trim() ? options.sessionId.trim() : null
  const base = {
    schema: TIMELINE_ADAPTER_SCHEMA,
    adapterVersion: TIMELINE_ADAPTER_VERSION,
    readOnly: true,
    writes: 0,
    generatedAt: now,
    sessionId,
    capabilityMatrix: TIMELINE_CAPABILITY_MATRIX,
  }
  if (!enabled) {
    return {
      ...base,
      ok: false,
      enabled: false,
      status: { officialTimeline: 'disabled', autoMemoryEvents: 'disabled' },
      reason: 'timeline-adapter-disabled',
      message: 'timelineAdapterEnabled=false（默认）：未构造适配器、未读取官方 Timeline/事件库；Auto Memory 独立运行。',
      officialTimeline: null,
      autoMemoryEvents: null,
      coexistence: null,
      fallbacks: [{ code: 'timeline-adapter-disabled', level: 'info', scope: 'adapter', message: '开关关闭，保持基线行为。' }],
      warnings: [],
      warningsOmitted: 0,
    }
  }

  const fallbacks = []
  const warnings = []
  let official
  let events
  try {
    official = await readTimelineSnapshotPre({
      ctx: options.ctx,
      timelineService: options.timelineService,
      sessions: options.sessions,
      session: options.session,
      sessionId,
    })
  } catch (error) {
    official = {
      available: false,
      compatible: false,
      reason: 'timeline-snapshot-unexpected-error',
      message: safeError(error),
      sessionId,
      baseline: TIMELINE_KNOWN_BASELINE,
      view: null,
      warnings: [],
      dropped: null,
      fallback: '官方 Timeline 读取异常已隔离；Auto Memory 自研能力独立可用。',
    }
  }
  try {
    events = await readAutoMemoryEventsPre(options.storePath, { limit: options.limit })
  } catch (error) {
    events = {
      ok: false,
      exists: false,
      source: typeof options.storePath === 'string' ? options.storePath : null,
      schema: null,
      total: 0,
      storedTotal: 0,
      returned: 0,
      truncated: false,
      skipped: 0,
      events: [],
      warnings: [],
      reason: 'event-store-unexpected-error',
      message: safeError(error),
      fallback: 'Auto Memory 事件读取异常已隔离；原事件库不被改写。',
    }
  }

  if (!official.available || !official.compatible) {
    fallbacks.push({
      code: official.reason || 'official-timeline-unavailable',
      level: official.available ? 'warn' : 'info',
      scope: 'officialTimeline',
      message: official.message || official.fallback || '官方 Timeline 不可用。',
    })
  }
  if (!events.ok || events.reason) {
    fallbacks.push({
      code: events.reason || 'auto-memory-events-degraded',
      level: events.ok ? 'warn' : 'warn',
      scope: 'autoMemoryEvents',
      message: events.message || 'Auto Memory 事件只读摘要降级。',
    })
  }
  let warningsOmitted = (official.warningsOmitted || 0) + (events.warningsOmitted || 0)
  if (Array.isArray(official.warnings)) {
    for (const text of official.warnings) {
      if (warnings.length < MAX_ADAPTER_WARNINGS) warnings.push('official:' + text)
      else warningsOmitted++
    }
  }
  if (Array.isArray(events.warnings)) {
    for (const text of events.warnings) {
      if (warnings.length < MAX_ADAPTER_WARNINGS) warnings.push('events:' + text)
      else warningsOmitted++
    }
  }

  const officialStatus = !official.available
    ? 'unavailable'
    : official.compatible
      ? 'ready'
      : 'incompatible'
  const eventStatus = events.ok
    ? (events.exists ? 'ready' : 'empty')
    : 'error'
  const ok = official.available || events.ok

  return {
    ...base,
    ok,
    enabled: true,
    status: { officialTimeline: officialStatus, autoMemoryEvents: eventStatus },
    reason: !ok ? 'all-read-sources-unavailable' : null,
    message: !ok ? '官方 Timeline 与 Auto Memory 事件库均未能读取；已显式列出原因，Auto Memory 原有入口不受影响。' : null,
    officialTimeline: official,
    autoMemoryEvents: events,
    coexistence: {
      mode: 'side-by-side-readonly',
      ready: officialStatus === 'ready' && events.ok,
      timelineTreeCount: official.compatible && official.view ? official.view.trees.length : 0,
      timelineTaskCount: official.compatible && official.view ? official.view.trees.reduce((sum, tree) => sum + tree.taskCount, 0) : 0,
      timelineReportCount: official.compatible && official.view ? official.view.reports.length : 0,
      timelineAnnotationCount: official.compatible && official.view ? official.view.annotations.length : 0,
      eventCount: events.ok ? events.total : 0,
      note: '只读并置：官方 Timeline 数据与 Auto Memory 事件摘要并列展示；不建立写入映射，不改写双方任何源数据。',
    },
    fallbacks,
    warnings,
    warningsOmitted,
  }
}

/**
 * 只读自描述（供诊断/接口契约核对，不触发任何 IO）。
 */
export function describeTimelineAdapterPre(ctx) {
  const probe = probeTimelineServicePre(ctx)
  return {
    schema: TIMELINE_ADAPTER_SCHEMA,
    adapterVersion: TIMELINE_ADAPTER_VERSION,
    readOnly: true,
    switchKey: 'timelineAdapterEnabled',
    defaultEnabled: false,
    route: '/api/dsh-auto-memory/state?timelineAdapter=1',
    baseline: TIMELINE_KNOWN_BASELINE,
    timelineService: { available: probe.available, reason: probe.reason },
    capabilityMatrix: TIMELINE_CAPABILITY_MATRIX,
  }
}

export default Object.freeze({
  TIMELINE_ADAPTER_SCHEMA,
  TIMELINE_ADAPTER_VERSION,
  TIMELINE_PROJECTION_KEY,
  TIMELINE_PACKAGE_NAME,
  TIMELINE_KNOWN_BASELINE,
  DEFAULT_EVENT_READ_LIMIT,
  TIMELINE_CAPABILITY_MATRIX,
  probeTimelineServicePre,
  normalizeTimelineViewPre,
  readTimelineSnapshotPre,
  readAutoMemoryEventsPre,
  buildTimelineAdapterViewPre,
  describeTimelineAdapterPre,
})
