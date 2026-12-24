/**
 * lib/recall-sources/structured.js — 事实库 / 情节库 / 流程技能只读源适配器（P1）。
 * 数据源（位于 <memory>/hub/ 或 <projectDir>/hub/）：
 * - S-FACTS:         hub/facts.json          -> facts[]
 * - S-EPISODES:      hub/episodes.json       -> episodes[]（绝不读 current 累加缓冲）
 * - S-PROCEDURES-G:  hub/procedures.json     -> procedures[]（scope !== 'workspace'）
 * - S-PROCEDURES-WS: <projectDir>/hub/procedures.json -> procedures[]（当前工作区或按 workspaceRef 匹配）
 * 只读纪律：只读 JSON 文件，绝不实例化会写盘的 store。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { detectNonTriplePre, FACT_EPISTEMIC_STATUSES_PRE_V1 } from '../fact-store.js'

const MAX_JSON_BYTES = 32 * 1024 * 1024
const HEX64_RE = /\b(?:sha256:)?[0-9a-f]{64}\b/gi

function sha256Hex(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

function cutSafe(s, max) {
  const str = String(s == null ? '' : s)
  if (str.length <= max) return str
  if (max <= 1) return '\u2026'
  return str.slice(0, max - 1) + '\u2026'
}

function s(val) {
  return typeof val === 'string' ? val.trim() : (val == null ? '' : String(val).trim())
}

function cleanEmbedText(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFC')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(HEX64_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function asStringList(val) {
  if (Array.isArray(val)) return val.map(s).filter(Boolean)
  if (typeof val === 'string' && val.trim()) return [val.trim()]
  return []
}

function readJsonSafe(filePath) {
  if (!filePath) return { ok: false, missing: true, data: null }
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return { ok: false, missing: true, data: null }
    if (st.size > MAX_JSON_BYTES) return { ok: false, missing: false, oversized: true, data: null, mtimeMs: st.mtimeMs }
    const raw = fs.readFileSync(filePath, 'utf8')
    const data = JSON.parse(raw)
    return { ok: true, data, mtimeMs: st.mtimeMs }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: false, missing: true, data: null }
    return { ok: false, missing: false, data: null }
  }
}

function canonicalWs(p) {
  if (!p) return ''
  const norm = path.resolve(String(p)).replace(/\\/g, '/')
  return process.platform === 'win32' ? norm.toLowerCase() : norm
}

function wsKeyOf(ws) {
  if (!ws) return ''
  return '--' + String(ws).replace(/[\\/:*?"<>|]/g, '-') + '--'
}

function resolveInfo(ctx = {}) {
  const p = (ctx && ctx.paths) || {}
  const userDir = ctx.userDir || p.userDir || ''
  const projectDir = p.projectDir || (p.notesPath ? path.dirname(p.notesPath) : '') || ''
  const ws = ctx.workspaceCwd || p.ws || projectDir || ''
  let dshHome = ctx.dshHome || p.dshHome || ''
  if (!dshHome && userDir) {
    if (path.basename(path.resolve(userDir)).toLowerCase() === 'memory') dshHome = path.dirname(path.resolve(userDir))
  }
  let memoryRoot = ''
  if (dshHome) memoryRoot = path.join(dshHome, 'memory')
  else if (userDir) memoryRoot = userDir
  else if (projectDir) memoryRoot = path.dirname(projectDir)

  const hubDirs = []
  if (memoryRoot) hubDirs.push(path.join(memoryRoot, 'hub'))
  const userHub = userDir ? path.join(userDir, 'hub') : ''
  if (userHub && !hubDirs.includes(userHub)) hubDirs.push(userHub)

  // 当前工作区 hub 目录（真实代码：<projectDir>/hub/procedures.json 或 workspaces/<wsKey>/hub/procedures.json）
  const wsHubDirs = []
  if (projectDir) wsHubDirs.push(path.join(projectDir, 'hub'))
  if (memoryRoot && ws) {
    const byKey = path.join(memoryRoot, 'workspaces', wsKeyOf(ws), 'hub')
    if (!wsHubDirs.includes(byKey)) wsHubDirs.push(byKey)
  }
  if (dshHome && ws) {
    const byHomeKey = path.join(dshHome, 'memory', 'workspaces', wsKeyOf(ws), 'hub')
    if (!wsHubDirs.includes(byHomeKey)) wsHubDirs.push(byHomeKey)
  }

  const wsRefs = new Set()
  if (ws) {
    wsRefs.add(ws)
    wsRefs.add(path.resolve(ws))
    wsRefs.add(wsKeyOf(ws))
    wsRefs.add(canonicalWs(ws))
  }
  if (projectDir) {
    wsRefs.add(projectDir)
    wsRefs.add(path.resolve(projectDir))
    wsRefs.add(wsKeyOf(projectDir))
    wsRefs.add(canonicalWs(projectDir))
  }
  if (projectDir) {
    // 目录名形如 --D--proj-- 时本身也是 wsKey 形式
    const base = path.basename(projectDir)
    if (base.startsWith('--') && base.endsWith('--')) wsRefs.add(base)
  }

  return { memoryRoot, hubDirs, wsHubDirs, wsRefs, ws, projectDir, userDir }
}

/** 读取聚合 JSON 数组字段：支持数组或 map；支持多个候选目录合并去重。 */
function readRowsFromDirs(dirs, fileName, keyField, idField) {
  const rows = []
  const seenIds = new Set()
  const diagnostics = []
  let parseFailed = 0
  for (const dir of dirs) {
    const fp = path.join(dir, fileName)
    const r = readJsonSafe(fp)
    if (!r.ok) {
      if (!r.missing) {
        parseFailed++
        diagnostics.push((r.oversized ? 'oversized:' : 'read-failed:') + fileName)
      }
      continue
    }
    const raw = r.data && r.data[keyField]
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : [])
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = s(idField ? item[idField] : (item.id || item[keyField + '_id']))
      const key = id || sha256Hex(JSON.stringify(item)).slice(0, 24)
      if (seenIds.has(key)) continue
      seenIds.add(key)
      rows.push({ item, updatedAt: Number(item.updatedAt || item.confirmedAt || item.consolidatedAt || r.mtimeMs || 0) || 0, sourceRef: path.basename(dir) + '/' + fileName })
    }
  }
  return { rows, diagnostics, readFailed: parseFailed > 0 }
}

// ───────────────────────── S-FACTS ─────────────────────────

function isFactEligible(f, now, conflictIds, conflictFactIds) {
  const id = s(f.factId || f.id)
  if (!id) return false
  if (f.revoked === true || f.revoked === 'true') return false
  if (f.revokedAt != null || f.revokeReason != null || f.supersededBy) return false
  if (f.status && /^(revoked|expired|conflict|deleted)$/i.test(String(f.status))) return false
  if (conflictIds.has(id) || conflictFactIds.has(id)) return false
  const ttl = Number(f.ttl || 0)
  const confirmedAt = Number(f.confirmedAt || 0)
  if (ttl > 0) {
    if (!confirmedAt || now >= confirmedAt + ttl) return false
  }
  if (conflictIds.size === 0 && Array.isArray(f.conflicts) && f.conflicts.length > 0) return false
  // provenance 非空（无来源未核实的不收）
  const prov = asStringList(f.provenance)
  if (!prov.length) return false
  // 认识论状态：未知显式非枚举值 fail-closed；未显式提供按 sourceKind 推断（兼容旧快照）
  const ep = s(f.epistemicStatus)
  if (ep && !FACT_EPISTEMIC_STATUSES_PRE_V1.includes(ep)) return false
  if (!ep && f.sourceKind !== 'explicit' && s(f.sourceClass) === 'semantic-candidate' && f.confidence === 0) return false
  // 非三元组垃圾（HTML 注释残留、纯日期、markdown 符号残留等）
  const triple = detectNonTriplePre({ subject: s(f.subject), predicate: s(f.predicate) })
  if (triple.notTriple) return false
  if (s(f.subject).startsWith('mem_')) {
    // 纯 mem_ id 充当 subject 的 relation 占位记录不含可读事实正文，跳过避免污染语义池
    if (/^mem_[0-9a-f]{16,32}$/.test(s(f.subject))) return false
  }
  return true
}

function buildFactsCatalog(ctx, nowFn) {
  const info = resolveInfo(ctx)
  const now = nowFn()
  // 读取 conflicts 集合（用于排除冲突双方事实）——只读取，不返回 conflicts 作为条目
  const conflictIds = new Set()
  const conflictFactIds = new Set()
  for (const dir of info.hubDirs) {
    const cr = readJsonSafe(path.join(dir, 'facts-conflicts.json'))
    if (cr.ok && cr.data && Array.isArray(cr.data.conflicts)) {
      for (const c of cr.data.conflicts) {
        if (!c || typeof c !== 'object') continue
        for (const side of [c.left, c.right]) {
          if (side && s(side.factId || side.id)) conflictFactIds.add(s(side.factId || side.id))
        }
        if (s(c.id)) conflictIds.add(s(c.id))
      }
    }
  }

  const { rows, diagnostics } = readRowsFromDirs(info.hubDirs, 'facts.json', 'facts', 'factId')
  const items = []
  const seenIds = new Set()
  for (const { item: f, updatedAt } of rows) {
    if (!isFactEligible(f, now, new Set(), conflictFactIds)) continue
    const id = s(f.factId || f.id)
    if (seenIds.has('fact:' + id)) continue
    seenIds.add('fact:' + id)
    const subject = s(f.subject)
    const predicate = s(f.predicate)
    const obj = f.object == null ? '' : s(f.object)
    const epistemic = s(f.epistemicStatus) || (f.sourceKind === 'explicit' ? 'fact' : 'observation')
    const epLabel = epistemic === 'fact' ? '明确事实' : (epistemic === 'directive' ? '行为指令' : '观察推断')
    const tripleText = [subject, predicate, obj].filter(Boolean).join(' · ')
    const embedText = cleanEmbedText(tripleText)
    if (!embedText) continue
    const scope = s(f.scope) || 'Workspace'
    const conf = typeof f.confidence === 'number' && Number.isFinite(f.confidence) ? f.confidence : null
    const lexParts = [subject, predicate, obj, epLabel, scope].filter(Boolean)
    const detailParts = [
      '事实：' + tripleText,
      '类型：' + epLabel + '（' + epistemic + '）',
      '范围：' + scope,
    ]
    if (conf !== null) detailParts.push('置信度：' + conf)
    const sourceClass = s(f.sourceClass)
    if (sourceClass) detailParts.push('来源类别：' + sourceClass)
    items.push({
      itemId: 'fact:' + id,
      sourceId: 'S-FACTS',
      kind: 'fact',
      layerGroup: '事实库',
      parentId: null,
      workspaceRef: scope.toLowerCase() === 'user' ? 'user' : info.ws,
      status: 'current',
      statusLabel: null,
      sourceRef: 'hub/facts.json#' + id,
      lineStart: 0,
      lineEnd: 0,
      embedText,
      lexicalText: lexParts.join('\n'),
      displayTitle: cutSafe(subject + ' · ' + predicate + (obj ? ' · ' + obj : ''), 140),
      displayText: cutSafe(tripleText + '（' + epLabel + (conf !== null ? '，置信度 ' + conf.toFixed(2) : '') + '）', 400),
      detailText: cutSafe(detailParts.join('\n'), 4000),
      contentHash: sha256Hex(embedText),
      updatedAt,
    })
  }
  return { items, complete: true, skippedCount: 0, diagnostics }
}

// ───────────────────────── S-EPISODES ─────────────────────────

function isEpisodeEligible(ep) {
  const intent = s(ep.intent)
  const actions = asStringList(ep.actions)
  const entities = asStringList(ep.entities)
  const unresolved = asStringList(ep.unresolved)
  const outcome = s(ep.outcome)
  const content = intent || actions.length || entities.length || outcome || unresolved.length
  if (!content) return false
  return true
}

function buildEpisodesCatalog(ctx) {
  const info = resolveInfo(ctx)
  const { rows, diagnostics } = readRowsFromDirs(info.hubDirs, 'episodes.json', 'episodes', 'episodeId')
  const items = []
  const seenIds = new Set()
  for (const { item: ep, updatedAt } of rows) {
    if (!isEpisodeEligible(ep)) continue
    const id = s(ep.episodeId || ep.id) || sha256Hex(JSON.stringify(ep)).slice(0, 24)
    const itemId = 'episode:' + id
    if (seenIds.has(itemId)) continue
    seenIds.add(itemId)
    const intent = s(ep.intent)
    const outcome = s(ep.outcome)
    const success = ep.success === true
    const status = success ? 'closed' : (outcome && outcome !== 'success' ? 'current' : 'current')
    const actions = asStringList(ep.actions)
    const entities = asStringList(ep.entities)
    const unresolved = asStringList(ep.unresolved)
    const parts = ['[共同经历·事件片段]']
    if (intent) parts.push(' 意图：' + intent)
    if (outcome) parts.push(' 结果：' + outcome)
    if (entities.length) parts.push(' 关键实体：' + entities.slice(0, 20).join('、'))
    if (actions.length) parts.push(' 动作类型：' + [...new Set(actions)].slice(0, 12).join('、'))
    if (unresolved.length) parts.push(' 未决事项：' + unresolved.slice(0, 6).join('；'))
    const embedText = cleanEmbedText(parts.join(''))
    if (!embedText) continue
    const detailLines = [
      '意图：' + (intent || '（未提取）'),
      '结果：' + (outcome || '（未提取）') + '（success=' + String(success) + '）',
    ]
    if (actions.length) detailLines.push('动作：' + [...new Set(actions)].join(', '))
    if (entities.length) detailLines.push('实体：' + entities.join(', '))
    if (unresolved.length) detailLines.push('未决事项：' + unresolved.join('；'))
    items.push({
      itemId,
      sourceId: 'S-EPISODES',
      kind: 'episode',
      layerGroup: '共同经历',
      parentId: null,
      workspaceRef: info.ws,
      status,
      statusLabel: success ? '已巩固' : (unresolved.length ? '有未决事项' : null),
      sourceRef: 'hub/episodes.json#' + id,
      lineStart: 0,
      lineEnd: 0,
      embedText,
      lexicalText: [intent, outcome, entities.join(' '), unresolved.join(' ')].filter(Boolean).join('\n'),
      displayTitle: cutSafe((intent || outcome || id), 140),
      displayText: cutSafe(embedText, 400),
      detailText: cutSafe(detailLines.join('\n'), 4000),
      contentHash: sha256Hex(embedText),
      updatedAt: Number(ep.consolidatedAt || ep.startedAt || updatedAt) || 0,
    })
  }
  return { items, complete: true, skippedCount: 0, diagnostics }
}

// ───────────────────────── S-PROCEDURES-G / WS ─────────────────────────

function isProcedureEligible(p, scopeMode) {
  if (scopeMode === 'global' && p.scope === 'workspace') return false
  const stage = s(p.stage)
  const eligibleStage = stage === 'active' || (stage === 'validated' && p.approved === true)
  if (!eligibleStage) return false
  if (stage === 'deprecated' || p.stage === 'deprecated') return false
  if (p.requiresApproval === true && p.approved !== true) return false
  if (p.approvalPending === true) return false
  // 排除纯观察草稿（无 steps 或 kind === 'observation' 或 observationOnly）
  const steps = asStringList(p.steps)
  if (!steps.length) return false
  if (p.kind === 'observation' || p.observationOnly === true) return false
  const title = s(p.title)
  if (!title) return false
  return true
}

function procedureMatchesWs(p, wsRefs) {
  if (p.scope !== 'workspace') {
    // 位于工作区 procedures.json 中或显式 scope=global：文件位于 wsHubDirs 的由调用方先按文件筛选
    return true
  }
  const ref = s(p.workspaceRef)
  if (!ref) return false
  if (wsRefs.has(ref)) return true
  if (canonicalWs(ref) && wsRefs.has(canonicalWs(ref))) return true
  return false
}

function buildProceduresCatalog(ctx, mode) {
  const info = resolveInfo(ctx)
  // 按文件路径精确读取以判定 workspace 归属
  const files = []
  const seenFiles = new Set()
  const pushFile = (fp) => {
    const k = path.resolve(fp)
    if (!seenFiles.has(k)) { seenFiles.add(k); files.push(k) }
  }
  if (mode === 'global') {
    for (const d of info.hubDirs) pushFile(path.join(d, 'procedures.json'))
  } else {
    for (const d of info.wsHubDirs) pushFile(path.join(d, 'procedures.json'))
    for (const d of info.hubDirs) pushFile(path.join(d, 'procedures.json'))
  }
  const mergedRows = []
  const seenProcKey = new Set()
  for (const fp of files) {
    const r = readJsonSafe(fp)
    if (!r.ok) continue
    const raw = r.data && r.data.procedures
    const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : [])
    for (const p of list) {
      if (!p || typeof p !== 'object') continue
      const id = s(p.procedureId || p.id) || sha256Hex(JSON.stringify(p)).slice(0, 24)
      if (seenProcKey.has(id)) continue
      const isWsFile = info.wsHubDirs.some((d) => path.resolve(d) === path.resolve(path.dirname(fp)))
      if (mode === 'global') {
        if (isWsFile || p.scope === 'workspace') continue
      } else {
        // workspace 模式：当前工作区 hub 文件里的非 global 条目直接归属当前工作区；
        // 全局文件里的条目须 scope==='workspace' 且 workspaceRef 匹配当前工作区。
        if (isWsFile) {
          if (p.scope === 'global') continue
        } else {
          if (p.scope !== 'workspace' || !procedureMatchesWs(p, info.wsRefs)) continue
        }
      }
      seenProcKey.add(id)
      mergedRows.push({ item: p, updatedAt: Number(p.updatedAt || r.mtimeMs || 0) || 0 })
    }
  }

  const outItems = []
  const seenItemIds = new Set()
  for (const { item: p, updatedAt } of mergedRows) {
    if (!isProcedureEligible(p, mode === 'global' ? 'global' : 'workspace')) continue
    const id = s(p.procedureId || p.id) || sha256Hex(JSON.stringify(p)).slice(0, 24)
    const itemId = 'proc:' + id
    if (seenItemIds.has(itemId)) continue
    seenItemIds.add(itemId)
    const title = s(p.title)
    const preconditions = asStringList(p.preconditions)
    const steps = asStringList(p.steps)
    const checks = asStringList(p.checks)
    const successCriteria = asStringList(p.successCriteria)
    const rollback = asStringList(p.rollback)

    // embedText 严格按契约：title + preconditions + steps + checks + successCriteria（不含 evidence 计数器、不含 session/路径）
    const embedParts = [title]
    if (preconditions.length) embedParts.push('前置条件：' + preconditions.join('; '))
    embedParts.push('步骤：' + steps.join('; '))
    if (checks.length) embedParts.push('检查：' + checks.join('; '))
    if (successCriteria.length) embedParts.push('完成标准：' + successCriteria.join('; '))
    const embedText = cleanEmbedText(embedParts.join('\n'))
    if (!embedText) continue

    const sourceRef = 'procedures/' + id
    const detailLines = ['流程：' + title]
    if (preconditions.length) detailLines.push('前置条件：' + preconditions.join('；'))
    detailLines.push('步骤：\n' + steps.map((st, i) => (i + 1) + '. ' + st).join('\n'))
    if (checks.length) detailLines.push('检查：' + checks.join('；'))
    if (successCriteria.length) detailLines.push('完成标准：' + successCriteria.join('；'))
    if (rollback.length) detailLines.push('回滚：' + rollback.join('；'))

    outItems.push({
      itemId,
      sourceId: mode === 'global' ? 'S-PROCEDURES-G' : 'S-PROCEDURES-WS',
      kind: 'procedure',
      layerGroup: '技能与流程',
      parentId: null,
      workspaceRef: mode === 'global' ? 'user' : (s(p.workspaceRef) || info.ws),
      status: 'current',
      statusLabel: null,
      sourceRef,
      lineStart: 0,
      lineEnd: 0,
      embedText,
      lexicalText: [title, preconditions.join(' '), steps.join(' '), checks.join(' '), successCriteria.join(' ')].filter(Boolean).join('\n'),
      displayTitle: cutSafe(title, 140),
      displayText: cutSafe(steps.slice(0, 3).join(' → ') || title, 400),
      detailText: cutSafe(detailLines.join('\n'), 4000),
      contentHash: sha256Hex(embedText),
      updatedAt,
    })
  }
  return { items: outItems, complete: true, skippedCount: 0, diagnostics: [] }
}

function makeDescriptor({ sourceId, kind, layerGroup, storageIds, catalogFn, idPrefix }) {
  return {
    sourceId,
    sourceVersion: 1,
    storageIds,
    kind,
    layerGroup,
    defaultTier: 'memory',
    scope: 'memory',
    workspacePolicy: sourceId === 'S-PROCEDURES-G' || sourceId === 'S-FACTS' ? 'user-global' : 'current-workspace',
    readCatalog: async (ctx = {}) => catalogFn(ctx),
    itemIdOf: (it) => it.itemId,
    parentIdOf: (it) => it.parentId || null,
    statusOf: (it) => it.status,
    embedTextOf: (it) => it.embedText,
    lexicalTextOf: (it) => [it.lexicalText],
    renderL0: (it) => ({
      id: it.itemId, title: it.displayTitle, excerpt: it.displayText, layerGroup: it.layerGroup,
      sourceId: it.sourceId, status: it.status, statusLabel: it.statusLabel,
    }),
    renderDetail: (it) => ({ text: it.detailText || it.lexicalText }),
    resolveItem: async (itemId, ctx = {}) => {
      if (typeof itemId !== 'string' || !itemId.startsWith(idPrefix)) return null
      const res = await catalogFn(ctx)
      return res.items.find((it) => it.itemId === itemId) || null
    },
    injection: { mode: 'none' },
    autoRecall: { mode: 'none' },
  }
}

/**
 * 构建 S-FACTS / S-EPISODES / S-PROCEDURES-G / S-PROCEDURES-WS 四个源描述符。
 * @returns {Array<object>}
 */
export function buildStructuredSourceDescriptors() {
  const nowFn = () => Date.now()
  return [
    makeDescriptor({
      sourceId: 'S-FACTS', kind: 'fact', layerGroup: '事实库', storageIds: ['S-FACTS'],
      catalogFn: (ctx) => buildFactsCatalog(ctx, nowFn), idPrefix: 'fact:',
    }),
    makeDescriptor({
      sourceId: 'S-EPISODES', kind: 'episode', layerGroup: '共同经历', storageIds: ['S-EPISODES'],
      catalogFn: buildEpisodesCatalog, idPrefix: 'episode:',
    }),
    makeDescriptor({
      sourceId: 'S-PROCEDURES-G', kind: 'procedure', layerGroup: '技能与流程', storageIds: ['S-PROCEDURES-G'],
      catalogFn: (ctx) => buildProceduresCatalog(ctx, 'global'), idPrefix: 'proc:',
    }),
    makeDescriptor({
      sourceId: 'S-PROCEDURES-WS', kind: 'procedure', layerGroup: '技能与流程', storageIds: ['S-PROCEDURES-WS'],
      catalogFn: (ctx) => buildProceduresCatalog(ctx, 'workspace'), idPrefix: 'proc:',
    }),
  ]
}
