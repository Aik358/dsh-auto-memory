/**
 * recall-source-registry.js — 记忆源注册表核心（P1 契约）
 *
 * 契约要点：
 * - BUILTIN_SOURCE_DESCRIPTORS 登记全部 34 个 B3 库存源 ID（逐字取自 B3-sources-evidence.md 总表第 1 列，
 *   其中第 73/78/79 行 B3 原文 ID 本身含 " & ..." 复合标签，如 S-WB-CONFLICTS & R4 AUDIT DIRS）
 *   + 1 个逻辑投影源 S-EXPERIENCE（由事件 sharedGround/commitments 与经验投影派生，不落盘新文件），合计 35 个。
 * - defaultTier 计数精确为 memory: 14（13 B3 + S-EXPERIENCE）, explicit: 6, never: 15。
 * - recall 与自动唤回（injection/autoRecall）解耦 adapter 但共享源注册：描述符必须显式声明 injection/autoRecall，
 *   适配器未传 injection/autoRecall 时视为显式关闭（补 { mode: "none" }）。
 * - Tier III（never）15 个源绝不作为内容候选，但必须登记在注册表，且禁止被提升为 defaultTier: "memory"。
 * - 纯声明与 adapter 注入分离：内置描述符只含声明字段，readCatalog 等函数由 adapters 注入。
 */

export const RECALL_SOURCE_TIERS = Object.freeze({
  MEMORY: 'memory',
  EXPLICIT: 'explicit',
  NEVER: 'never',
  memory: 'memory',
  explicit: 'explicit',
  never: 'never',
})

const VALID_TIERS = new Set(['memory', 'explicit', 'never'])
const VALID_SCOPES = new Set(['memory', 'handoff', 'archive', 'external', 'sessions', 'dedicated-tool', 'calendar', 'none'])
const VALID_WORKSPACE_POLICIES = new Set(['all-workspace-memory', 'current-workspace', 'user-global', 'explicit-all', 'not-applicable'])
const VALID_MODES = new Set(['none', 'adapter'])

const ADAPTER_FN_FIELDS = [
  'readCatalog', 'itemIdOf', 'parentIdOf', 'statusOf', 'embedTextOf',
  'lexicalTextOf', 'renderL0', 'renderDetail', 'resolveItem',
]
const DESCRIPTOR_OVERRIDE_FIELDS = [
  'sourceVersion', 'storageIds', 'kind', 'layerGroup', 'defaultTier', 'scope', 'workspacePolicy',
  'injection', 'autoRecall', 'evidenceProofOf', 'recallMode', 'sensitivityPolicy',
]

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function makeDescriptor({ sourceId, kind, layerGroup, defaultTier, scope, workspacePolicy }) {
  return deepFreeze({
    sourceId,
    sourceVersion: 1,
    storageIds: [],
    kind,
    layerGroup,
    defaultTier,
    scope,
    workspacePolicy,
    injection: { mode: 'none' },
    autoRecall: { mode: 'none' },
    evidenceProofOf: null,
  })
}

const BUILTIN_SPECS = [
  // ── Tier I（defaultTier: "memory"，13 个 B3 源） ──
  { sourceId: 'S-USER', kind: 'user_memory_md', layerGroup: '用户记忆', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global' },
  { sourceId: 'S-PROJ-NOTES', kind: 'project_memory_md', layerGroup: '项目笔记', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-LOG', kind: 'daily_log_md', layerGroup: '日志与反思', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-REFLECT', kind: 'daily_reflection_md', layerGroup: '日志与反思', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-PLAN', kind: 'whiteboard_plan_md', layerGroup: '交接与白板', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-HANDOFF-LEDGER', kind: 'handoff_ledger_md', layerGroup: '交接与白板', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-R4-DOC', kind: 'r4_ledger_document', layerGroup: '交接与白板', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-EVENTS', kind: 'event_record', layerGroup: '事件与检查点', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-PERSON', kind: 'person_portrait_event', layerGroup: '用户画像', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global' },
  { sourceId: 'S-FACTS', kind: 'semantic_fact_triple', layerGroup: '事实库', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global' },
  { sourceId: 'S-EPISODES', kind: 'episodic_episode', layerGroup: '共同经历', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global' },
  { sourceId: 'S-PROCEDURES-G', kind: 'skill_procedure_global', layerGroup: '技能与流程', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'user-global' },
  { sourceId: 'S-PROCEDURES-WS', kind: 'skill_procedure_workspace', layerGroup: '技能与流程', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },
  // S-EXPERIENCE 是逻辑投影源（非独立磁盘库存，由 episode + 事件 sharedGround/commitments 派生），使总数 = 34 + 1 = 35。
  { sourceId: 'S-EXPERIENCE', kind: 'shared_experience_projection', layerGroup: '共同经历', defaultTier: 'memory', scope: 'memory', workspacePolicy: 'current-workspace' },

  // ── Tier II（defaultTier: "explicit"，6 个） ──
  { sourceId: 'S-ARCHIVE', kind: 'archived_log_md', layerGroup: '归档', defaultTier: 'explicit', scope: 'archive', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-HANDOFF-ARCHIVE', kind: 'handoff_archive_md', layerGroup: '交接与续接', defaultTier: 'explicit', scope: 'handoff', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-HANDOFF-PREV', kind: 'prev_session_transcript_md', layerGroup: '交接与续接', defaultTier: 'explicit', scope: 'handoff', workspacePolicy: 'current-workspace' },
  { sourceId: 'S-CALENDAR', kind: 'calendar_event_item', layerGroup: '日程', defaultTier: 'explicit', scope: 'dedicated-tool', workspacePolicy: 'user-global' },
  { sourceId: 'S-EXTERNAL', kind: 'external_memory_md', layerGroup: '外部记忆', defaultTier: 'explicit', scope: 'external', workspacePolicy: 'explicit-all' },
  { sourceId: 'S-HOST-SESSIONS', kind: 'host_session_history', layerGroup: '原始会话', defaultTier: 'explicit', scope: 'sessions', workspacePolicy: 'current-workspace' },

  // ── Tier III（defaultTier: "never"，15 个；绝不作为内容候选，但必须登记） ──
  { sourceId: 'S-FACTS-CONFLICTS', kind: 'fact_conflict_pair', layerGroup: '内部冲突与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-CONFLICT-REMINDERS', kind: 'reminder_dedup_state', layerGroup: '内部冲突与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-EVIDENCE-EVENTS', kind: 'access_evidence_event', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-EVIDENCE-AGG', kind: 'evidence_aggregate_snapshot', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-M4-INDEX-SIDECAR', kind: 'm4_anchor_sidecar', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-SEMANTIC-DERIVED', kind: 'm4_derived_vector_corpus', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-SEMANTIC-L0-IDX', kind: 'l0_vector_index_file', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-WB-SIDECAR', kind: 'whiteboard_tag_index', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  // 以下 3 个 ID 按 B3 报告总表与蓝图 Tier III 表原文逐字登记（含 " & ..." 后缀标签）
  { sourceId: 'S-WB-CONFLICTS & R4 AUDIT DIRS', kind: 'conflict_or_audit_artifact', layerGroup: '内部冲突与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-SEMANTIC-SHADOW', kind: 'shadow_or_engine_state', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-RETRIEVAL-AUDIT', kind: 'shadow_retrieval_audit', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-RECALL-STATS', kind: 'recall_channel_counter', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-TIER0-USAGE', kind: 'tier0_usage_counter', layerGroup: '证据与遥测（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-GLOBAL-BRIEF & OPS CACHES', kind: 'ops_cache_or_exported_skill', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
  { sourceId: 'S-TEAM-SYNC & MIGRATION PACKS', kind: 'sync_or_backup_envelope', layerGroup: '内部索引与状态（不投递）', defaultTier: 'never', scope: 'none', workspacePolicy: 'not-applicable' },
]

export const BUILTIN_SOURCE_DESCRIPTORS = Object.freeze(BUILTIN_SPECS.map(makeDescriptor))

const TIER3_NEVER_IDS = new Set(BUILTIN_SOURCE_DESCRIPTORS.filter(d => d.defaultTier === 'never').map(d => d.sourceId))

/**
 * B3 报告中 3 个复合标签库存 ID 的短前缀别名 -> 规范 B3 库存 ID 映射。
 * 仅作输入归一（adapter sourceId 归一与 get/has 查询兼容），不改变 BUILTIN_SOURCE_DESCRIPTORS 的 35 个规范 ID。
 */
export const B3_SOURCE_ID_ALIASES = Object.freeze({
  'S-WB-CONFLICTS': 'S-WB-CONFLICTS & R4 AUDIT DIRS',
  'S-GLOBAL-BRIEF': 'S-GLOBAL-BRIEF & OPS CACHES',
  'S-TEAM-SYNC': 'S-TEAM-SYNC & MIGRATION PACKS',
})

function canonicalSourceId(id) {
  return Object.prototype.hasOwnProperty.call(B3_SOURCE_ID_ALIASES, id) ? B3_SOURCE_ID_ALIASES[id] : id
}

function normalizePolicyObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { mode: 'none' }
  const mode = value.mode === undefined ? 'none' : value.mode
  if (!VALID_MODES.has(mode)) return { ...value }
  return { ...value, mode }
}

function checkPolicyObject(value, fieldName, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(fieldName + ' must be an object with mode (none|adapter)')
    return
  }
  if (typeof value.mode !== 'string' || !VALID_MODES.has(value.mode)) {
    errors.push(fieldName + '.mode must be one of none|adapter (got ' + String(value.mode) + ')')
  }
}

/**
 * validateSourceDescriptor(d) -> { ok: boolean, errors: string[] }
 * 校验必填声明字段齐全、layerGroup 非空非纯空白、defaultTier/scope 合法、injection/autoRecall 为含合法 mode 的对象。
 */
export function validateSourceDescriptor(d) {
  const errors = []
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    return { ok: false, errors: ['descriptor must be a non-null plain object'] }
  }
  if (typeof d.sourceId !== 'string' || d.sourceId.trim() === '') {
    errors.push('sourceId must be a non-empty non-whitespace string')
  }
  if (d.sourceVersion !== undefined && (typeof d.sourceVersion !== 'number' || !Number.isFinite(d.sourceVersion) || d.sourceVersion <= 0)) {
    errors.push('sourceVersion must be a positive number when present')
  }
  if (d.storageIds !== undefined && !Array.isArray(d.storageIds)) errors.push('storageIds must be an array when present')
  if (d.kind !== undefined && (typeof d.kind !== 'string' || d.kind.trim() === '')) {
    errors.push('kind must be a non-empty string when present')
  }
  if (typeof d.layerGroup !== 'string' || d.layerGroup.trim() === '') {
    errors.push('layerGroup must be a non-empty non-whitespace string')
  }
  if (!VALID_TIERS.has(d.defaultTier)) {
    errors.push('defaultTier must be one of memory|explicit|never (got ' + String(d.defaultTier) + ')')
  }
  if (!VALID_SCOPES.has(d.scope)) {
    errors.push('scope is invalid (got ' + String(d.scope) + ')')
  }
  if (d.workspacePolicy !== undefined && !VALID_WORKSPACE_POLICIES.has(d.workspacePolicy)) {
    errors.push('workspacePolicy is invalid (got ' + String(d.workspacePolicy) + ')')
  }
  checkPolicyObject(d.injection, 'injection', errors)
  checkPolicyObject(d.autoRecall, 'autoRecall', errors)
  return { ok: errors.length === 0, errors }
}

function normalizeAdapterList(input) {
  const list = []
  if (!input) return list
  if (Array.isArray(input)) {
    for (const item of input) if (item && typeof item === 'object') list.push(item)
    return list
  }
  if (typeof input === 'object') {
    for (const key of Object.keys(input)) {
      const item = input[key]
      if (!item || typeof item !== 'object') continue
      // 对象映射 { S_EVENTS: desc } 未显式写 sourceId 时把下划线键名归一化为 S-EVENTS 形式
      const inferredKey = key.startsWith('S_') ? 'S-' + key.slice(2).replace(/_/g, '-') : key
      const resolvedId = canonicalSourceId(item.sourceId || inferredKey)
      list.push(resolvedId === item.sourceId ? item : { ...item, sourceId: resolvedId })
    }
  }
  return list
}

function mergeDescriptor(baseDesc, adapter, errors, reportMissingPolicy) {
  const out = {
    ...baseDesc,
    storageIds: Array.isArray(baseDesc.storageIds) ? baseDesc.storageIds.slice() : [],
    injection: { ...(baseDesc.injection || { mode: 'none' }) },
    autoRecall: { ...(baseDesc.autoRecall || { mode: 'none' }) },
  }
  const isNeverBuiltin = baseDesc && TIER3_NEVER_IDS.has(baseDesc.sourceId)
  if (reportMissingPolicy) {
    if (adapter.injection !== undefined && adapter.injection === null) errors.push('injection must be an object for ' + baseDesc.sourceId)
    if (adapter.autoRecall !== undefined && adapter.autoRecall === null) errors.push('autoRecall must be an object for ' + baseDesc.sourceId)
  }
  for (const key of DESCRIPTOR_OVERRIDE_FIELDS) {
    if (adapter[key] === undefined) continue
    if (isNeverBuiltin && key === 'defaultTier' && adapter.defaultTier === 'memory') {
      errors.push('forbidden tier promotion: never source ' + baseDesc.sourceId + ' cannot be promoted to defaultTier "memory"')
      continue
    }
    if ((key === 'injection' || key === 'autoRecall') && adapter[key] !== null) {
      out[key] = normalizePolicyObject(adapter[key])
    } else {
      out[key] = adapter[key]
    }
  }
  for (const key of ADAPTER_FN_FIELDS) {
    if (typeof adapter[key] === 'function') out[key] = adapter[key]
  }
  if (adapter.evidenceProofOf !== undefined && typeof adapter.evidenceProofOf !== 'function' && adapter.evidenceProofOf !== null) {
    errors.push('evidenceProofOf must be a function or null for ' + out.sourceId)
  }
  if (adapter.readCatalog !== undefined && typeof adapter.readCatalog !== 'function') {
    errors.push('readCatalog must be a function for ' + out.sourceId)
  }
  const v = validateSourceDescriptor(out)
  if (!v.ok) {
    for (const err of v.errors) errors.push(out.sourceId + ': ' + err)
  }
  return out
}

/**
 * createRecallSourceRegistry(options = {})
 * options.adapters: Array<descriptor & fns> | Record<string, descriptor & fns>
 * options.requireAdapters: boolean (default false)
 * options.builtins: 可注入替代的内置声明数组（仅用于测试 missingBuiltin 负路径；默认 BUILTIN_SOURCE_DESCRIPTORS）
 */
export function createRecallSourceRegistry(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const requireAdapters = opts.requireAdapters === true
  const builtinList = Array.isArray(opts.builtins) ? opts.builtins : BUILTIN_SOURCE_DESCRIPTORS
  const expectedBuiltinIds = BUILTIN_SOURCE_DESCRIPTORS.map(d => d.sourceId)

  const entries = new Map()
  const dynamicIds = new Set()
  const mountErrors = []
  const builtinDeclarationIds = new Set()

  for (const b of builtinList) {
    if (b && typeof b.sourceId === 'string') builtinDeclarationIds.add(b.sourceId)
  }

  const adapterList = normalizeAdapterList(opts.adapters)
  const adapterMap = new Map()
  for (const raw of adapterList) {
    if (typeof raw.sourceId !== 'string' || raw.sourceId.trim() === '') {
      mountErrors.push('adapter missing non-empty sourceId')
      continue
    }
    const canonicalId = canonicalSourceId(raw.sourceId)
    const normalizedRaw = canonicalId === raw.sourceId ? raw : { ...raw, sourceId: canonicalId }
    if (adapterMap.has(canonicalId)) mountErrors.push('duplicate adapter for sourceId: ' + canonicalId)
    adapterMap.set(canonicalId, normalizedRaw)
  }

  for (const b of builtinList) {
    if (!b || typeof b.sourceId !== 'string') {
      mountErrors.push('invalid builtin descriptor entry')
      continue
    }
    const ad = adapterMap.get(b.sourceId)
    const merged = ad ? mergeDescriptor(b, ad, mountErrors, true) : { ...b, storageIds: b.storageIds.slice(), injection: { ...b.injection }, autoRecall: { ...b.autoRecall } }
    entries.set(b.sourceId, merged)
  }

  // 动态扩展口：不在 BUILTIN_SOURCE_DESCRIPTORS 中的新 sourceId，只要声明通过校验即可注册
  for (const [id, ad] of adapterMap) {
    if (entries.has(id)) continue
    const base = {
      sourceId: id,
      sourceVersion: 1,
      storageIds: Array.isArray(ad.storageIds) ? ad.storageIds : [],
      kind: typeof ad.kind === 'string' && ad.kind.trim() !== '' ? ad.kind : 'custom_source',
      layerGroup: ad.layerGroup,
      defaultTier: ad.defaultTier,
      scope: ad.scope,
      workspacePolicy: ad.workspacePolicy,
      injection: ad.injection === undefined ? { mode: 'none' } : ad.injection,
      autoRecall: ad.autoRecall === undefined ? { mode: 'none' } : ad.autoRecall,
      evidenceProofOf: null,
    }
    const merged = mergeDescriptor(base, ad, mountErrors, false)
    if (validateSourceDescriptor(merged).ok) {
      entries.set(id, merged)
      dynamicIds.add(id)
    } else {
      mountErrors.push('dynamic source rejected by validateSourceDescriptor: ' + id)
    }
  }

  return {
    get(sourceId) {
      if (typeof sourceId !== 'string') return undefined
      return entries.get(canonicalSourceId(sourceId))
    },
    has(sourceId) {
      if (typeof sourceId !== 'string') return false
      return entries.has(canonicalSourceId(sourceId))
    },
    isKnownSource(sourceId) {
      if (typeof sourceId !== 'string') return false
      return entries.has(canonicalSourceId(sourceId))
    },
    listDescriptors({ tier } = {}) {
      const all = Array.from(entries.values())
      if (tier === undefined || tier === null) return all.slice()
      return all.filter(d => d.defaultTier === tier)
    },
    dynamicList() {
      return Array.from(dynamicIds).map(id => entries.get(id)).filter(Boolean)
    },
    async readCatalog(sourceId, ctx) {
      const resolvedId = typeof sourceId === 'string' ? canonicalSourceId(sourceId) : sourceId
      const desc = entries.get(resolvedId)
      if (!desc) throw new Error('unknown recall source: ' + String(sourceId))
      if (desc.defaultTier === 'never') {
        throw new Error('source is Tier III never-recall and must not return content candidates: ' + resolvedId)
      }
      if (typeof desc.readCatalog !== 'function') {
        throw new Error('readCatalog adapter not registered for source: ' + sourceId)
      }
      return await desc.readCatalog(ctx)
    },
    audit() {
      const missingBuiltin = expectedBuiltinIds.filter(id => !builtinDeclarationIds.has(id))
      const missingAdaptersForMemory = []
      const errors = mountErrors.slice()
      if (missingBuiltin.length) {
        errors.push('missing builtin descriptors: ' + missingBuiltin.join(', '))
      }
      for (const [id, desc] of entries) {
        const v = validateSourceDescriptor(desc)
        if (!v.ok) {
          for (const e of v.errors) errors.push(id + ': ' + e)
        }
        if (TIER3_NEVER_IDS.has(id) && desc.defaultTier === 'memory') {
          errors.push('Tier III source promoted to memory: ' + id)
        }
        if (desc.defaultTier === 'memory' && requireAdapters) {
          if (typeof desc.readCatalog !== 'function') missingAdaptersForMemory.push(id)
        }
      }
      if (missingAdaptersForMemory.length) {
        errors.push('missing readCatalog adapters for Tier I memory sources: ' + missingAdaptersForMemory.join(', '))
      }
      const all = Array.from(entries.values())
      let memory = 0, explicit = 0, never = 0
      for (const d of all) {
        if (d.defaultTier === 'memory') memory++
        else if (d.defaultTier === 'explicit') explicit++
        else if (d.defaultTier === 'never') never++
      }
      return {
        ok: missingBuiltin.length === 0 && missingAdaptersForMemory.length === 0 && errors.length === 0,
        missingBuiltin,
        missingAdaptersForMemory,
        errors,
        counts: {
          total: all.length,
          builtinCount: BUILTIN_SOURCE_DESCRIPTORS.length,
          memory,
          explicit,
          never,
          registered: all.length,
        },
      }
    },
  }
}

/** 独立纯函数：若传入带 .audit() 的实例则委托之，否则视为 options 构造后执行 audit。 */
export function auditRecallSourceRegistry(registryOrOptions) {
  if (registryOrOptions && typeof registryOrOptions.audit === 'function') {
    return registryOrOptions.audit()
  }
  return createRecallSourceRegistry(registryOrOptions || {}).audit()
}
