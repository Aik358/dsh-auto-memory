/**
 * vector-identity.js —— P1 检查点稳定向量身份、去父可变标题嵌入文本与 embeddedTextHash 校验、向量回收守卫。
 *
 * 纯函数模块（零 IO、零副作用、不改传入对象）。
 * 依据 FINAL-P0-SPEC 二/21 行与 §06、substudy A2 §3.4 / §10.1：
 * - 检查点向量文本绝不拼父事件可变 name（父标题只用于概览、词法与展示），父事件改名只重嵌 1 个概览块。
 * - 稳定身份优先持久 checkpointId/uid，其次事件内唯一非空 idemKey（有歧义立即降级），兜底原数组下标 idx（永不 splice 改变）。
 * - 折叠隐藏块绝不回收（保证关折叠 0 重嵌回滚）；回收必须 complete===true、分区 scopeRef 精确匹配、非跨工作区、超宽限期。
 */
import crypto from 'node:crypto'

export const VECTOR_IDENTITY_KINDS_PRE = Object.freeze(['uid', 'idemKey', 'index'])
export const DEFAULT_PRUNE_GRACE_DAYS_PRE = 30
export const DAY_MS_PRE = 86400000

const HEX64_PREFIX_RE_PRE = /^(?:sha256:)?([0-9a-f]{64})$/i

function sPre(v) {
  if (v === undefined || v === null) return ''
  return String(v).replace(/<!--[\s\S]*?-->/g, ' ').normalize('NFC').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

function nonEmptyStrPre(v) {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

/** SHA-256 hex（64 位小写十六进制，无 sha256: 前缀）。 */
export function computeEmbeddedTextHashPre(text) {
  return crypto.createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex')
}

export function normalizeEmbeddedHashPre(v) {
  if (v == null) return ''
  const m = HEX64_PREFIX_RE_PRE.exec(String(v).trim())
  return m ? m[1].toLowerCase() : ''
}

function cpQuadOfPre(cp) {
  const q = cp && cp.quad && typeof cp.quad === 'object' ? cp.quad : {}
  const sec = cp && cp.sections && typeof cp.sections === 'object' ? cp.sections : {}
  const pick = (...vals) => { for (const v of vals) if (nonEmptyStrPre(v)) return sPre(v); return '' }
  return {
    goal: pick(cp && cp.goal, q.goal, sec.goal),
    state: pick(cp && cp.state, cp && cp.doing, q.state, q.doing, sec.state, sec.doing),
    dead: pick(cp && cp.dead, cp && cp.deadend, q.dead, q.deadend, sec.dead, sec.deadend),
    next: pick(cp && cp.next, q.next, sec.next),
  }
}

/**
 * 构造检查点嵌入文本：只含检查点自身 kind + 四段 + text（父事件 name 一律不进入）。
 * 与 event.js buildCheckpointItem 的四段去重规则同构（四段文本已被 text 包含时不重复拼接）。
 * text 与四段全空时返回 ''（调用方按现有契约跳过空检查点 item）。
 */
export function composeCheckpointEmbedTextPre(ev, cp, opts = {}) {
  void ev // 显式不读取 ev.name / ev.summary / ev.sections，保证父事件改名不影响检查点向量
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return ''
  const text = sPre(cp.text)
  const q = cpQuadOfPre(cp)
  const kind = sPre(cp.kind)
  if (!text && !q.goal && !q.state && !q.dead && !q.next) return ''
  const normText = text.replace(/\s+/g, '')
  const parts = []
  if (kind) parts.push('[检查点类型] ' + kind)
  const quads = [
    ['[目标] ', q.goal],
    ['[现状] ', q.state],
    ['[遇到的问题] ', q.dead],
    ['[下一步] ', q.next],
  ]
  for (const [label, val] of quads) {
    if (!val) continue
    const nv = val.replace(/\s+/g, '')
    if (normText && nv && normText.includes(nv)) continue
    parts.push(label + val)
  }
  if (text) parts.push('[记录] ' + text)
  let out = parts.join(' ').trim()
  if (opts.maxChars && Number.isFinite(Number(opts.maxChars)) && Number(opts.maxChars) > 0 && out.length > Number(opts.maxChars)) {
    out = out.slice(0, Math.floor(Number(opts.maxChars))).trim()
  }
  return out
}

/**
 * 解析检查点稳定身份键。
 * 返回 { key, stableKey, identityKind: 'uid'|'idemKey'|'index', eventId, checkpointIndex, idemKey, selector, rawItemId }。
 * 注意：公开下钻 itemId/rawItemId 保持 'evt:<evId>/cp/<idx>' 契约不变；stableKey 用作跨索引变更的稳定身份元数据。
 */
export function resolveCheckpointStableKeyPre(ev, cp, idx) {
  const evId = sPre(ev && ev.id)
  const n = Array.isArray(ev && ev.checkpoints) ? ev.checkpoints.length : (Number.isSafeInteger(idx) ? idx + 1 : 0)
  const safeIdx = Number.isSafeInteger(idx) && idx >= 0 ? idx : -1
  const c = cp && typeof cp === 'object' && !Array.isArray(cp) ? cp : {}

  const uidRaw = nonEmptyStrPre(c.checkpointId) ? String(c.checkpointId).trim() : (nonEmptyStrPre(c.uid) ? String(c.uid).trim() : '')
  let identityKind = 'index'
  let key = ''
  const idemRaw = nonEmptyStrPre(c.idemKey) ? String(c.idemKey).trim() : ''
  if (uidRaw) {
    identityKind = 'uid'
    key = 'ckpt:' + evId + ':uid:' + uidRaw
  } else {
    const _unused = 0
    void _unused
    let unique = false
    if (idemRaw && Array.isArray(ev && ev.checkpoints)) {
      let cnt = 0
      for (const other of ev.checkpoints) {
        if (other && typeof other === 'object' && nonEmptyStrPre(other.idemKey) && String(other.idemKey).trim() === idemRaw) cnt++
      }
      unique = cnt === 1
    }
    if (unique) {
      identityKind = 'idemKey'
      key = 'ckpt:' + evId + ':idem:' + encodeURIComponent(idemRaw)
    } else {
      identityKind = 'index'
      key = 'ckpt:' + evId + ':idx:' + String(safeIdx)
    }
  }
  void n
  const idemOut = nonEmptyStrPre(c.idemKey) ? String(c.idemKey).trim() : null
  const rawItemId = 'evt:' + evId + '/cp/' + String(safeIdx)
  return {
    key,
    stableKey: key,
    identityKind,
    eventId: evId,
    checkpointIndex: safeIdx,
    idemKey: identityKind === 'idemKey' ? idemRaw : (idemOut || null),
    selector: { eventId: evId, checkpointIndex: safeIdx },
    rawItemId,
    itemId: rawItemId,
  }
}

/** 校验嵌入向量时的实际输入文本与记录的 embeddedTextHash 是否一致（失配时调用方退词法并补嵌）。 */
export function verifyEmbeddedTextHashPre(meta, actualEmbedText) {
  const expected = normalizeEmbeddedHashPre(meta && (meta.embeddedTextHash !== undefined ? meta.embeddedTextHash : meta.contentHash))
  const actual = computeEmbeddedTextHashPre(actualEmbedText)
  const ok = expected !== '' && expected === actual
  return {
    ok,
    expectedHash: expected || null,
    actualHash: actual,
    code: ok ? 'ok' : (expected ? 'embedded-text-hash-mismatch' : 'missing-embedded-text-hash'),
    fallbackToLexical: !ok,
    needReembed: !ok,
  }
}

/** 校验向量行是否与当前期望文本/模型/策略匹配（用于白名单/新鲜度判定，失配不拿旧向量打分）。 */
export function isVectorChunkFreshForTextPre(meta, expectedEmbedText, opts = {}) {
  if (!meta || typeof meta !== 'object') return { fresh: false, reason: 'invalid-meta' }
  const v = verifyEmbeddedTextHashPre(meta, expectedEmbedText)
  if (!v.ok) return { fresh: false, reason: v.code, verify: v }
  if (opts.modelId !== undefined && meta.modelId !== undefined && String(opts.modelId) !== String(meta.modelId)) return { fresh: false, reason: 'model-changed', verify: v }
  if (opts.embedderId !== undefined && meta.embedderId !== undefined && String(opts.embedderId) !== String(meta.embedderId)) return { fresh: false, reason: 'embedder-changed', verify: v }
  if (opts.policyVersion !== undefined && meta.chunkPolicyVersion !== undefined && String(opts.policyVersion) !== String(meta.chunkPolicyVersion)) return { fresh: false, reason: 'policy-changed', verify: v }
  if (opts.projectionVersion !== undefined && meta.projectionVersion !== undefined && String(opts.projectionVersion) !== String(meta.projectionVersion)) return { fresh: false, reason: 'projection-changed', verify: v }
  return { fresh: true, reason: 'ok', verify: v }
}

function foldedKeysHasPre(foldedKeys, candidateStrs) {
  if (!foldedKeys) return false
  const has = (k) => {
    if (typeof k !== 'string' || !k) return false
    if (foldedKeys instanceof Set || (foldedKeys && typeof foldedKeys.has === 'function')) return foldedKeys.has(k)
    if (Array.isArray(foldedKeys)) return foldedKeys.includes(k)
    if (typeof foldedKeys === 'object') return Object.prototype.hasOwnProperty.call(foldedKeys, k) && Boolean(foldedKeys[k])
    return false
  }
  for (const s of candidateStrs) {
    if (has(s)) return true
    // workspaceEntityKey 形如 scopeRef\0sourceId\0rawItemId：逐段也查一次，防拼接形态漏判
    if (s.includes('\u0000')) {
      const segs = s.split('\u0000')
      for (const seg of segs) if (has(seg)) return true
      const tail = segs.slice(1).join('\u0000')
      if (has(tail)) return true
    }
    // 裸 '<evId>/cp/<idx>' 与 'evt:<evId>/cp/<idx>' 互认，以及 eventId:idx 形式互认
    if (/^evt_[0-9a-z]{4,}\/cp\/\d+$/i.test(s) && has('evt:' + s)) return true
    if (/^evt:evt_[0-9a-z]{4,}\/cp\/\d+$/i.test(s) && has(s.slice(4))) return true
  }
  return false
}

function explicitMissingSincePre(meta) {
  const candidates = [meta.missingSince, meta.absentSince, meta.firstMissingAt, meta.unseenSince, meta.orphanSince, meta.staleSince, meta.pruneEligibleSince, meta.removedFromCatalogAt]
  for (const v of candidates) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) > 0) return Number(v)
  }
  return null
}

/**
 * 向量池回收守卫：返回 { prune: boolean, reason: string }。
 * shouldPruneVectorChunkPre 直接返回布尔值（便于 Array.filter / 回收循环调用）。
 */
export function explainPruneVectorChunkPre(meta, ctx = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {}
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { prune: false, reason: 'invalid-meta' }

  // 1. 完整扫描铁门：complete 必须严格 === true（防 64MiB 截断 / 部分源失败 / 取消时误清）
  if (c.complete !== true || meta.complete === false) return { prune: false, reason: 'incomplete-scan' }

  // 2. 折叠隐藏保护铁门：折叠隐藏的原始 cp 向量一律绝不回收（关折叠 0 重嵌回滚）
  if (meta.folded === true || meta.foldHidden === true || meta.logicallyFolded === true || meta.hiddenByFold === true || meta.eventFoldHidden === true) {
    return { prune: false, reason: 'fold-hidden-flag' }
  }
  const rawItemIdFromMeta = (() => {
    const raw = nonEmptyStrPre(meta.rawItemId) ? String(meta.rawItemId) : (nonEmptyStrPre(meta.itemId) ? String(meta.itemId) : '')
    if (raw.includes('\u0000')) { const segs = raw.split('\u0000'); return segs[segs.length - 1] || raw }
    return raw
  })()
  const evId = nonEmptyStrPre(meta.eventId) ? String(meta.eventId) : ''
  const idx = Number.isInteger(meta.checkpointIndex) ? meta.checkpointIndex : null
  const candidateKeys = [
    meta.itemId, meta.rawItemId, meta.stableKey, meta.checkpointStableKey,
    meta.key, meta.foldKey, meta.chunkItemKey,
  ].filter((x) => typeof x === 'string' && x.length > 0)
  if (evId && idx !== null) {
    candidateKeys.push('evt:' + evId + '/cp/' + String(idx))
    candidateKeys.push(evId + ':' + String(idx))
    candidateKeys.push(evId + ':' + String(idx) + ':cp')
  }
  if (nonEmptyStrPre(meta.checkpointUid)) candidateKeys.push(String(meta.checkpointUid))
  if (nonEmptyStrPre(meta.uid)) candidateKeys.push(String(meta.uid))
  if (nonEmptyStrPre(meta.checkpointId)) candidateKeys.push(String(meta.checkpointId))
  if (foldedKeysHasPre(c.foldedKeys, candidateKeys)) return { prune: false, reason: 'in-folded-keys' }
  // 若 meta 自带父级 foldGroup 引用且 foldedKeys 含该 foldGroup，也不误删组本身
  if (nonEmptyStrPre(meta.foldGroupId) && foldedKeysHasPre(c.foldedKeys, [String(meta.foldGroupId)])) return { prune: false, reason: 'fold-group-key' }

  // 3. 分区匹配与跨工作区守卫
  const expectedScopeRef = c.scopeRef !== undefined && c.scopeRef !== null && String(c.scopeRef) !== '' ? String(c.scopeRef) : null
  const metaScopeRef = nonEmptyStrPre(meta.scopeRef) ? String(meta.scopeRef) : ''
  // 检查 meta.itemId 内嵌的 workspaceEntityKey 前缀（scopeRef\0sourceId\0rawId）
  let embeddedScopeRef = ''
  if (typeof meta.itemId === 'string' && meta.itemId.includes('\u0000')) embeddedScopeRef = meta.itemId.split('\u0000')[0]
  const effectiveMetaScope = metaScopeRef || embeddedScopeRef
  if (meta.crossWorkspace === true || meta.isCrossWorkspace === true || meta.crossWorkspaceChunk === true || meta.fromOtherWorkspace === true) {
    return { prune: false, reason: 'cross-workspace-flag' }
  }
  if (expectedScopeRef) {
    // meta.scopeRef 被显式提供但为空串/null 时 fail-closed，绝不悄悄借用 itemId 前缀兜底
    if (meta.scopeRef !== undefined && !metaScopeRef) return { prune: false, reason: 'empty-explicit-scope-ref' }
    if (!effectiveMetaScope) return { prune: false, reason: 'missing-scope-ref' }
    if (effectiveMetaScope !== expectedScopeRef) return { prune: false, reason: 'scope-ref-mismatch' }
    if (metaScopeRef && embeddedScopeRef && metaScopeRef !== embeddedScopeRef) return { prune: false, reason: 'embedded-scope-mismatch' }
  }
  // 来源工作区字段若明确指向其它工作区，同样拒绝
  const metaWs = nonEmptyStrPre(meta.workspaceRef) ? String(meta.workspaceRef) : (nonEmptyStrPre(meta.sourceWorkspace) ? String(meta.sourceWorkspace) : '')
  if (c.workspaceRef !== undefined && c.workspaceRef !== null && String(c.workspaceRef) !== '' && metaWs && metaWs !== String(c.workspaceRef)) {
    return { prune: false, reason: 'workspace-ref-mismatch' }
  }

  // 4. 仍在当前目录中的条目绝不作为孤儿回收
  if (meta.inCurrentCatalog === true || meta.inCatalog === true) return { prune: false, reason: 'still-in-catalog' }

  // 5. 宽限期（默认 30 天）：必须存在明确的「从目录消失起点」时间戳，未知起点宁可保留绝不误删
  const now = (typeof c.now === 'number' && Number.isFinite(c.now) && c.now > 0) ? c.now : null
  if (now === null) return { prune: false, reason: 'invalid-now' }
  const graceDays = c.graceDays === undefined || c.graceDays === null ? DEFAULT_PRUNE_GRACE_DAYS_PRE : Number(c.graceDays)
  if (!Number.isFinite(graceDays) || graceDays < 0) return { prune: false, reason: 'invalid-grace-days' }
  const since = explicitMissingSincePre(meta)
  if (since === null) return { prune: false, reason: 'missing-since-unknown' }
  if (since > now) return { prune: false, reason: 'future-since' }
  const graceMs = graceDays * DAY_MS_PRE
  if (now - since < graceMs) return { prune: false, reason: 'within-grace-period', ageMs: now - since, graceMs }

  void rawItemIdFromMeta
  return { prune: true, reason: 'eligible', ageMs: now - since, graceMs }
}

export function shouldPruneVectorChunkPre(meta, ctx = {}) {
  return explainPruneVectorChunkPre(meta, ctx).prune === true
}

/** 批量筛选可回收 chunk key（纯函数，不修改入参）。 */
export function selectPrunableVectorChunksPre(entries, ctx = {}) {
  const out = []
  const list = Array.isArray(entries) ? entries : (entries && typeof entries === 'object' ? Object.entries(entries).map(([k, v]) => ({ key: k, ...(v && typeof v === 'object' ? v : {}) })) : [])
  for (const e of list) {
    const m = e && e.meta && typeof e.meta === 'object' ? { ...e.meta, itemId: e.meta.itemId || e.itemId || e.key } : e
    const key = e && (e.chunkId || e.key) ? String(e.chunkId || e.key) : String(m && m.itemId || '')
    if (shouldPruneVectorChunkPre(m, ctx)) out.push(key)
  }
  return out
}

/**
 * P1 向量有效覆盖统计（纯函数）：
 * 只统计「当前目录期望块（expectedChunkIds）」中已嵌入且内容哈希/模型/策略仍然新鲜（freshChunkIds）的块占比；
 * 绝不把池里残留的旧孤儿向量计入覆盖率，也绝不因池里有残留向量而虚报覆盖。
 * 当 complete=false（部分扫描/64MiB 截断）或 poolReady=false 时，返回 unknown=true，调用方不得显示误导性的 0%（或把覆盖未知当成已覆盖 100%）。
 */
export function computeEffectiveCoveragePre(input = {}) {
  const expected = input.expectedChunkIds instanceof Set ? input.expectedChunkIds : new Set(Array.isArray(input.expectedChunkIds) ? input.expectedChunkIds : [])
  const fresh = input.freshChunkIds instanceof Set ? input.freshChunkIds : new Set(Array.isArray(input.freshChunkIds) ? input.freshChunkIds : [])
  const pool = input.poolChunkIds ? (input.poolChunkIds instanceof Set ? input.poolChunkIds : new Set(input.poolChunkIds)) : null
  const complete = input.complete !== false
  const poolReady = input.poolReady !== false
  let embedded = 0
  for (const id of expected) { if (fresh.has(id)) embedded++ }
  const total = expected.size
  const stalePoolRows = pool ? Math.max(0, pool.size - embedded) : null
  const unknown = !complete || !poolReady
  return {
    total,
    embedded,
    missing: Math.max(0, total - embedded),
    percent: total === 0 ? (unknown ? null : 1) : (embedded / total),
    effectivePercentText: unknown ? '未知（覆盖不完整）' : (Math.round((total === 0 ? 1 : embedded / total) * 100) + '%'),
    unknown,
    complete,
    poolReady,
    stalePoolRows,
  }
}
