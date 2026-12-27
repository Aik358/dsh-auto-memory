// Unified recall pipeline (P1+P2 integration seam, owned exclusively by Lead).
// Orchestrates Memory Source Registry + source adapters + dual C2/C3 vector pools
// + lexical arm + Reinforce v2 factor + sectioned rendering + on-demand drilldown hints.
// Never touches host sessionQuery. Never auto-writes memory from retrieved text.
import fsSync from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { resolveDshHomePre, resolveDshHomeForEnginePre } from './dsh-home.js'
import { createHash } from 'node:crypto'
import {
  normalizeLifecycleModePre,
  normalizeFoldSidecarPre,
  foldSidecarPathPre,
  readFoldSidecarFilePre,
  buildFoldLexicalWindowsPre,
  matchFoldedCheckpointsPre,
  computeShadowTimeWeightPre,
  foldedCheckpointKeysPre,
  isCheckpointFoldedPre,
} from './event-lifecycle-fold.js'
import { normalizeColdRecallModePre, planColdAssistPre, appendColdAssistToRenderedPre } from './cold-recall-policy.js'
import {
  computeEmbeddedTextHashPre,
  verifyEmbeddedTextHashPre,
  resolveCheckpointStableKeyPre,
  shouldPruneVectorChunkPre,
} from './vector-identity.js'

const PROJECTION_VERSION = "recall-proj-v1"
const LIB_DIR_URL = new URL('./', import.meta.url).href
const sha256Hex = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const modUrl = (rel) => new URL(rel, LIB_DIR_URL).href

async function loadMod(rel) {
  return import(modUrl(rel))
}

function defaultDshHome() {
  return resolveDshHomePre()
}

// Identical to reinforce-v2/observe.js scopeRef rule for a raw cwd string.
export function reinforceScopeRefOf(cwd) {
  const raw = String(cwd || '').trim() || 'default'
  return 'wsr_' + sha256Hex(raw).slice(0, 32)
}

async function readR4LedgerChunksLive(engine, paths, scopeRef, handoffDir) {
  const out = []
  const errors = []
  if (engine.config?.ledgerDocEnabled !== true || typeof engine.ledgerDocSystemForPre !== 'function' || !handoffDir) {
    return { items: out, errors, complete: true, handled: false }
  }
  try {
    const system = engine.ledgerDocSystemForPre(handoffDir)
    const started = await system.start()
    if (!started || started.ok !== true) return { items: out, errors: [{ code: (started && started.error) || 'ledger-doc-start-failed' }], complete: false, handled: true }
    if (system.readSide && typeof system.readSide.chunks === 'function') {
      const res = await system.readSide.chunks()
      for (const er of (res && res.readErrors) || []) errors.push(er)
      for (const ch of (res && res.chunks) || []) {
        if (!ch || !ch.chunkId || !ch.text) continue
        out.push({
          itemId: ch.chunkId, sourceId: 'S-R4-DOC', kind: 'r4-chunk', layerGroup: '交接与白板',
          status: 'current', contentHash: sha256Hex(ch.text),
          embedText: ch.text, lexicalText: ch.text + '\n' + (ch.sectionTitle || ''),
          displayTitle: '维护文档 · ' + (ch.sectionTitle || ch.documentId || ''), displayText: ch.text,
          detailText: ch.text, revision: ch.revision, documentId: ch.documentId,
          sourceRef: ch.relativePath || ch.chunkId, lineStart: ch.lineStart || 1, lineEnd: ch.lineEnd || 1,
          scopeRef,
        })
      }
      return { items: out, errors, complete: errors.length === 0, handled: true }
    }
    return { items: out, errors, complete: true, handled: false }
  } catch (e) {
    return { items: out, errors: [{ code: (e && e.code) || 'r4-read-error' }], complete: false, handled: true }
  }
}

// Workspace-qualified internal entity key: pool item keys, chunkIds, lexical maps, parent keys and
// cache partitions are all isolated per workspace so two workspaces sharing an engine singleton
// never collide on evt:<id> or identical seg_ content.
export function workspaceEntityKey(scopeRef, sourceId, rawItemId) {
  return String(scopeRef || 'default') + '\u0000' + String(sourceId || '') + '\u0000' + String(rawItemId || '')
}

// ── C3 sidecar safety gate (strict: isStarted + debugView.started + health.lastEmbedderOk===true) ──
function c3WorkerReadyNow(sidecar) {
  if (!sidecar || typeof sidecar.request !== 'function') return { ready: false, reason: 'no-sidecar' }
  try {
    if (typeof sidecar.isStarted !== 'function' || sidecar.isStarted() !== true) return { ready: false, reason: 'sidecar-not-started' }
    if (typeof sidecar.debugView !== 'function') return { ready: false, reason: 'sidecar-state-unknown' }
    const v = sidecar.debugView()
    if (!v || v.started !== true) return { ready: false, reason: 'sidecar-not-started' }
    if (!v.health || v.health.lastEmbedderOk !== true) return { ready: false, reason: 'sidecar-embedder-not-ok' }
    return { ready: true }
  } catch (_) {
    return { ready: false, reason: 'sidecar-state-error' }
  }
}

function guardedSidecarForRecall(sidecar) {
  if (!sidecar || typeof sidecar.request !== 'function') return null
  return {
    async request(type, payload, opts) {
      const g = c3WorkerReadyNow(sidecar)
      if (!g.ready) return { ok: false, code: 'c3-not-warm', reason: g.reason }
      return sidecar.request(type, payload, opts)
    },
  }
}

// ── Per-engine unified context singleton ────────────────────────────────────
export async function ensureUnifiedRecallContext(engine, deps = {}) {
  if (!engine._recallUnifiedInitPromise) {
    engine._recallUnifiedInitPromise = (async () => {
      const [regMod, srcMod, chunkMod, poolMod, embMod, schedMod, rankMod, segMod] = await Promise.all([
        loadMod('./recall-source-registry.js'),
        loadMod('./recall-sources/index.js'),
        loadMod('./recall-chunker.js'),
        loadMod('./recall-vector-pools.js'),
        loadMod('./recall-embedder.js'),
        loadMod('./recall-scheduler.js'),
        loadMod('./recall-rank-v2.js'),
        loadMod('./recall-segments.js'),
      ])
      const adaptersList = srcMod.buildRecallSourceAdapters({ engine })
      const adaptersArr = Array.isArray(adaptersList) ? adaptersList : Object.values(adaptersList || {})
      const registry = regMod.createRecallSourceRegistry({ adapters: adaptersArr })
      const dshHome = deps.dshHome || (typeof engine.resolveDshHome === 'function' ? engine.resolveDshHome() : resolveDshHomeForEnginePre(engine))
      const cacheRoot = deps.cacheDir !== undefined ? deps.cacheDir : path.join(dshHome, 'memory', 'semantic', 'recall-v1')
      const c3EmbedderIds = { ...(deps.embedderIds || {}) }
      if (!c3EmbedderIds.c3 && deps.c3EmbedderIdOverride !== false) {
        try {
          const effEmb = typeof engine._effectiveEmbeddingForFingerprint === 'function' ? engine._effectiveEmbeddingForFingerprint() : readEmbeddingConfigForFingerprint(dshHome)
          const fp = modelFingerprintForPool(dshHome, effEmb)
          if (fp) c3EmbedderIds.c3 = 'bge-m3-onnx-int8-recall-v1@' + fp
        } catch (_) {}
      }
      const pools = poolMod.createRecallVectorPools({ cacheDir: cacheRoot, embedderIds: c3EmbedderIds })
      if (deps.loadFromDisk !== false && typeof pools.loadFromDisk === 'function') {
        try { await pools.loadFromDisk() } catch (_) {}
      }
      const c2Engine = deps.c2Engine || {
        embedQuery: async (t) => engine._jsSemantic.embedQuery(t),
        embedPassages: async (ts) => engine._jsSemantic.embedPassages(ts),
      }
      const rawSidecar = deps.pythonSidecar !== undefined ? deps.pythonSidecar : engine._pythonSidecar
      const embedder = embMod.createRecallEmbedder({
        c2Engine,
        pythonSidecar: guardedSidecarForRecall(rawSidecar),
      })
      const memoryCheck = () => ({ availableBytes: os.freemem(), workerRssBytes: 0 })
      const scheduler = schedMod.createRecallScheduler({ pools, embedder, memoryCheck, budgetConfig: { bgChunkBudget: { c2: 16, c3: 16 } } })
      return {
        engine, registry, pools, embedder, scheduler,
        rankMod, chunkMod, segMod, rawSidecar, c2Engine, dshHome,
        lastSaveAt: 0,
      }
    })().catch(err => {
      engine._recallUnifiedInitPromise = null
      throw err
    })
  }
  return engine._recallUnifiedInitPromise
}


async function readInboxCatalogLive(engine, paths, scopeRef, dshHome) {
  const out = []
  try {
    const projectDir = (paths && paths.projectDir) || ''
    if (!projectDir) return { items: out, complete: true }
    const { listInboxRecordsPre, inboxPathPre } = await loadMod('./memory-inbox.js')
    const ip = inboxPathPre(projectDir)
    if (!fsSync.existsSync(ip)) return { items: out, complete: true }
    const allRows = []
    let cursor = 0, complete = true
    for (let pg = 0; pg < 100; pg++) {
      const res = await listInboxRecordsPre(ip, { includeArchived: false, limit: 1000, cursor })
      allRows.push(...(res.items || []))
      if (res.nextCursor == null) break
      cursor = Number(res.nextCursor) || (cursor + 1000)
      if (pg === 99) complete = false
    }
    for (const r of allRows) {
      if (!r || !r.id || !r.text) continue
      const stLabel = r.status === 'claimed' ? '已关联 #' + r.linkedEventId : '待认领'
      const head = '[收件箱随记 ' + r.id + ' · ' + stLabel + ' · 记忆日 ' + (r.memDate || '') + ']\n'
      const text = head + r.text
      out.push({
        itemId: 'inbox:' + r.id, sourceId: 'S-INBOX', kind: 'inbox-record', layerGroup: '收件箱随记',
        status: 'current', statusLabel: stLabel, contentHash: sha256Hex(text),
        embedText: r.text, lexicalText: text, displayTitle: '收件箱随记 ' + r.id + '（' + stLabel + '）',
        displayText: r.text.slice(0, 500), detailText: text,
        sourceRef: 'inbox:' + r.id, lineStart: 1, lineEnd: 1, scopeRef,
      })
    }
    return { items: out, complete }
  } catch (_) {
    return { items: out, complete: false }
  }
}

// ── Catalog collection (workspace-qualified keys, bounded cursor paging, explicit completeness) ──
async function collectCatalogItems(ctx, { scope, paths, workspaceCwd, config, userDir, handoffDir, dshHome }) {
  const descriptors = ctx.registry.listDescriptors({ tier: 'memory' })
  const scopeRef = reinforceScopeRefOf(workspaceCwd)
  const itemsById = new Map() // keyed by workspaceEntityKey (internal pool/lexical key)
  const itemsByPublic = new Map() // keyed by raw public itemId for this workspace
  const perSource = []
  const allItems = []
  const readCtx = {
    scope: scope === 'all' ? 'all' : 'memory',
    paths, userDir, handoffDir, workspaceCwd, config, dshHome,
  }
  const MAX_PAGES = 8
  const r4Live = await readR4LedgerChunksLive(ctx.engine, paths, scopeRef, handoffDir)
  if (r4Live.handled) {
    for (const raw of r4Live.items) {
      const eKey = workspaceEntityKey(scopeRef, raw.sourceId, raw.itemId)
      const normItem = { ...raw, rawItemId: raw.itemId, publicItemId: raw.itemId, itemId: eKey, parentId: null, rawParentId: null, scopeRef }
      itemsById.set(eKey, normItem)
      itemsByPublic.set(raw.itemId, normItem)
      allItems.push(normItem)
    }
    perSource.push({ sourceId: 'S-R4-DOC', layerGroup: '交接与白板', count: r4Live.items.length, complete: r4Live.complete, code: r4Live.complete ? '' : ((r4Live.errors[0] && r4Live.errors[0].code) || 'incomplete') })
  }
  try {
    const inboxLive = await readInboxCatalogLive(ctx.engine, paths, scopeRef, dshHome)
    for (const raw of inboxLive.items) {
      const eKey = workspaceEntityKey(scopeRef, raw.sourceId, raw.itemId)
      const normItem = { ...raw, rawItemId: raw.itemId, publicItemId: raw.itemId, itemId: eKey, parentId: null, rawParentId: null, scopeRef }
      itemsById.set(eKey, normItem)
      itemsByPublic.set(raw.itemId, normItem)
      allItems.push(normItem)
    }
    perSource.push({ sourceId: 'S-INBOX', layerGroup: '收件箱随记', count: inboxLive.items.length, complete: inboxLive.complete, code: inboxLive.complete ? '' : 'inbox-read-incomplete' })
  } catch (_) {}
  for (const desc of descriptors) {
    if (r4Live.handled && desc && desc.sourceId === 'S-R4-DOC') continue
    if (!desc || typeof desc.readCatalog !== 'function') {
      perSource.push({ sourceId: desc?.sourceId || '?', layerGroup: desc?.layerGroup || '', count: 0, complete: false, code: 'adapter-missing' })
      continue
    }
    try {
      const list = []
      const seenPublic = new Set()
      let cursor = undefined
      let lastComplete = false
      let lastCode = ''
      let pagesRead = 0
      do {
        const pageCtx = cursor !== undefined ? { ...readCtx, cursor } : readCtx
        const page = await desc.readCatalog(pageCtx)
        pagesRead++
        const arr = Array.isArray(page?.items) ? page.items : (Array.isArray(page) ? page : [])
        for (const it of arr) {
          if (!it || typeof it.itemId !== 'string' || !it.itemId || seenPublic.has(it.itemId)) continue
          seenPublic.add(it.itemId)
          list.push(it)
        }
        // Complete is explicit true only; absent/undefined complete is treated as incomplete.
        lastComplete = Array.isArray(page) ? true : page?.complete === true
        lastCode = (page && (page.code || (Array.isArray(page.diagnostics) && page.diagnostics.length ? page.diagnostics[0] : ''))) || ''
        cursor = page && (page.nextCursor || page.cursor)
      } while (cursor && pagesRead < MAX_PAGES)

      const isComplete = lastComplete && !cursor
      let added = 0
      for (const raw of list) {
        const publicItemId = raw.itemId
        const eKey = workspaceEntityKey(scopeRef, raw.sourceId || desc.sourceId, publicItemId)
        const publicParent = raw.parentId || null
        const eParentKey = publicParent ? workspaceEntityKey(scopeRef, raw.sourceId || desc.sourceId, publicParent) : null
        const normItem = {
          ...raw,
          rawItemId: publicItemId,
          publicItemId,
          itemId: eKey,
          parentId: eParentKey,
          rawParentId: publicParent,
          scopeRef,
          // Items with explicit non-recallable status flags keep status; statuses marked never-recompute remain tagged.
        }
        // Preserve non-enumerable checkpoint identity/hash metadata through the spread above.
        const stableMeta = raw.checkpointStableKey !== undefined ? raw.checkpointStableKey : raw.vectorIdentityKey
        const kindMeta = raw.vectorIdentityKind !== undefined ? raw.vectorIdentityKind : raw.identityKind
        if (typeof stableMeta === 'string' && stableMeta) {
          setNonEnum(normItem, 'checkpointStableKey', stableMeta)
          setNonEnum(normItem, 'vectorIdentityKey', stableMeta)
        }
        if (typeof kindMeta === 'string' && kindMeta) setNonEnum(normItem, 'vectorIdentityKind', kindMeta)
        if (typeof raw.embeddedTextHash === 'string' && raw.embeddedTextHash) setNonEnum(normItem, 'embeddedTextHash', raw.embeddedTextHash)
        itemsById.set(eKey, normItem)
        itemsByPublic.set(publicItemId, normItem)
        allItems.push(normItem)
        added++
      }
      perSource.push({
        sourceId: desc.sourceId, layerGroup: desc.layerGroup, count: added,
        complete: isComplete, code: isComplete ? '' : (lastCode || (cursor ? 'page-budget-exhausted' : 'incomplete-unmarked')),
        ...(cursor ? { nextCursor: String(cursor).slice(0, 120) } : {}),
      })
    } catch (e) {
      perSource.push({ sourceId: desc.sourceId, layerGroup: desc.layerGroup, count: 0, complete: false, code: (e && e.code) || 'read-error' })
    }
  }
  ctx.lastItemsByPublic = itemsByPublic
  return { itemsById, itemsByPublic, allItems, perSource, scopeRef }
}

// ── Expand / detail resolution for unified IDs ──────────────────────────────
export async function expandUnifiedItemPre(engine, expandId, opts = {}, deps = {}) {
  const ctx = await ensureUnifiedRecallContext(engine, deps)
  const id = String(expandId || '').trim()
  const agent = opts.agent || null
  const p = await engine.resolvePaths(agent)
  const workspaceCwd = String(agent?.session?.header?.cwd || p?.ws || '')

  // Plain evt_xxxx without checkpointIndex: canonical event catalog page via index.js expandEventRecordPre,
  // unless caller wants unified overview detail. Keep canonical expandEventRecordPre in index.js for evt_.
  const descriptors = ctx.registry.listDescriptors()
  const seenDesc = new Set()
  for (const desc of descriptors) {
    if (!desc || seenDesc.has(desc.sourceId) || typeof desc.resolveItem !== 'function') continue
    seenDesc.add(desc.sourceId)
    try {
      const it = await desc.resolveItem(id, {
        scope: desc.scope || 'memory',
        paths: p, userDir: ctx.dshHome ? path.join(ctx.dshHome, 'memory') : undefined,
        handoffDir: p && p.handoffDir, workspaceCwd,
        workspaceRef: reinforceScopeRefOf(workspaceCwd),
        config: engine.config, dshHome: ctx.dshHome,
      })
      if (it) {
        let body = (typeof desc.renderDetail === 'function' && desc.renderDetail(it)?.text) || it.detailText || it.lexicalText || it.embedText || ''
        let hint = '该段落已展示完整上下文；若需要当时对话原话，可用连续原话传 match="quote" 查出处。'
        if (it.foldGroup === true && Number.isInteger(it.startIndex) && Number.isInteger(it.endIndex) && it.eventId) {
          hint = '此为逻辑折叠区间 #' + it.startIndex + '–#' + it.endIndex + ' 摘要（物理检查点完整未删）。定位区间内的具体检查点原文请用 memory_recall(expand="' + it.eventId + '", checkpointIndex=<原下标 ' + it.startIndex + '..' + it.endIndex + '>) 逐条下钻。'
        }
        return renderDetailEnvelope({ title: it.displayTitle || id, sourceId: it.sourceId, layerGroup: it.layerGroup || desc.layerGroup, status: it.status, statusLabel: it.statusLabel, body, sourceRef: it.sourceRef, lineStart: it.lineStart, lineEnd: it.lineEnd, hint })
      }
    } catch (_) {}
  }
  // Fallback for seg_ items whose adapter lacks resolveItem: re-scan the item's own segment source in workspace.
  if (id.startsWith('seg_')) {
    try {
      const { itemsByPublic } = await collectCatalogItems(ctx, {
        scope: 'memory', paths: p, workspaceCwd, config: engine.config || {},
        userDir: pathsUserDir(p, ctx.dshHome), handoffDir: p?.handoffDir || path.join(workspaceCwd, 'handoff'), dshHome: ctx.dshHome,
      })
      const cached = itemsByPublic.get(id)
      if (cached) {
        return renderDetailEnvelope({ title: cached.displayTitle || id, sourceId: cached.sourceId, layerGroup: cached.layerGroup, status: cached.status, statusLabel: cached.statusLabel, body: cached.detailText || cached.lexicalText || cached.embedText, sourceRef: cached.sourceRef, lineStart: cached.lineStart, lineEnd: cached.lineEnd, hint: '若需要当时对话原话，可用连续原话传 match="quote" 查出处。' })
      }
    } catch (_) {}
  }
  return null
}

function pathsUserDir(p, dshHome) {
  return p?.userDir || (dshHome ? path.join(dshHome, 'memory') : path.join(defaultDshHome(), 'memory'))
}

function renderDetailEnvelope({ title, sourceId, layerGroup, status, statusLabel, body, sourceRef, lineStart, lineEnd, hint }) {
  const lines = ['[统一记忆展开] ' + (title || '')]
  lines.push('分节：' + (layerGroup || '') + ' | 源：' + (sourceId || '') + (statusLabel ? ' | 状态：' + statusLabel : (status && status !== 'current' ? ' | 状态：' + status : '')))
  if (sourceRef) lines.push('来源位置：' + sourceRef + (lineStart ? '（第 ' + lineStart + (lineEnd && lineEnd !== lineStart ? '–' + lineEnd : '') + ' 行）' : ''))
  if (status === 'superseded' || status === 'retracted') {
    lines.push('⚠ 注意：此条记忆已被标记为「' + (status === 'superseded' ? '已过时（已被后续结论取代）' : '已撤回（当时结论有误）') + '」，仅作历史参考，请勿当作当前有效结论执行。')
  }
  lines.push('')
  lines.push(String(body || ''))
  if (hint) lines.push('', hint)
  return lines.join('\n')
}

// Vector-pool item identity (distinct from public itemId and catalog join key normItem.itemId):
// only uid/idemKey-backed event-checkpoint items with an explicit vectorKey use a pool itemId derived
// from vectorKey (surviving checkpoint array index shifts). Index-fallback items (identityKind ===
// 'index'), fold digest items and non-checkpoint items keep 100% of their original itemId-derived
// workspace entityKey (identical to normItem.itemId in collectCatalogItems).
export function vectorPoolItemKeyOf(scopeRef, it) {
  if (!it || typeof it !== 'object') return ''
  const curId = it.itemId !== undefined && it.itemId !== null ? String(it.itemId) : ''
  const fallback = () => {
    if (curId.includes('\u0000')) return curId // already workspace-qualified internal itemId
    const sr = (it.scopeRef !== undefined && it.scopeRef !== null && String(it.scopeRef) !== '') ? it.scopeRef : (scopeRef || 'default')
    const rawId = (it.rawItemId || it.publicItemId || curId)
    return workspaceEntityKey(sr, it.sourceId || 'S-EVENTS', rawId)
  }
  if (it.kind !== 'event-checkpoint' || it.foldGroup === true) return fallback()
  const kind = it.identityKind !== undefined && it.identityKind !== null ? it.identityKind : it.vectorIdentityKind
  const vk = typeof it.vectorKey === 'string' ? it.vectorKey.trim() : ''
  if (!vk || (kind !== 'uid' && kind !== 'idemKey')) return fallback()
  const sr = (it.scopeRef !== undefined && it.scopeRef !== null && String(it.scopeRef) !== '') ? it.scopeRef : scopeRef
  return workspaceEntityKey(sr, it.sourceId || 'S-EVENTS', vk)
}

// Build the item view fed to chunkId computation / scheduler so pool rows are stored under vectorPoolItemKeyOf.
function toVectorPoolItem(it, scopeRef) {
  if (!it || typeof it !== 'object') return it
  const poolItemId = vectorPoolItemKeyOf(scopeRef, it)
  // Only checkpoint items with 64-hex contentHash get content-address correction; other sources keep it.contentHash 100% unchanged.
  const isHashBoundCp = it.kind === 'event-checkpoint' && /^[0-9a-f]{64}$/i.test(String(it.contentHash || ''))
  const textHash = (isHashBoundCp && it.embedText) ? computeEmbeddedTextHashPre(it.embedText) : ''
  const contentHash = (textHash && it.contentHash !== textHash) ? textHash : (it.contentHash || '')
  if (poolItemId === it.itemId && contentHash === (it.contentHash || '')) return it
  return { ...it, itemId: poolItemId, contentHash }
}

// Freshness guard: never use a vector whose recorded embeddedTextHash no longer matches current embedText.
function isItemEmbedTextFresh(it) {
  if (!it || typeof it !== 'object') return false
  const text = it.embedText || it.lexicalText || ''
  if (!text) return false
  const explicitHash = typeof it.embeddedTextHash === 'string' && it.embeddedTextHash.trim() ? it.embeddedTextHash.trim() : ''
  const hashToCheck = explicitHash || (it.kind === 'event-checkpoint' && /^[0-9a-f]{64}$/i.test(String(it.contentHash || '')) ? String(it.contentHash) : '')
  if (hashToCheck) {
    const v = verifyEmbeddedTextHashPre({ embeddedTextHash: hashToCheck }, text)
    if (!v.ok) return false
  }
  return true
}

// Remap pool score keys (vectorPoolItemKey) back to current catalog keys (normItem.itemId) BEFORE RRF
// fusion and itemsById lookup, so hits/bestCheckpoint/drilldown always resolve to the CURRENT idx.
function remapPoolScoresToCatalogKeys(poolScores, poolKeyToCatalogId) {
  const out = new Map()
  if (!poolScores || typeof poolScores.entries !== 'function') return out
  for (const [poolKey, val] of poolScores.entries()) {
    const catalogKey = poolKeyToCatalogId.get(String(poolKey))
    if (!catalogKey) continue // stale pool item absent from current catalog: never emit ghost scores
    const num = (val && typeof val === 'object') ? Number(val.score) : Number(val)
    if (!Number.isFinite(num)) continue
    if (!out.has(catalogKey)) out.set(catalogKey, val)
    else {
      const prev = out.get(catalogKey)
      const prevNum = (prev && typeof prev === 'object') ? Number(prev.score) : Number(prev)
      if (!(prevNum >= num)) out.set(catalogKey, val)
    }
  }
  return out
}

// Select top items for foreground chunk embedding bounded by BOTH item count and missing chunk count.
function selectForegroundChunkBounded(ctx, poolName, rankedItems, { maxItems, maxChunks }, scopeRef) {
  const out = []
  let chunksUsed = 0
  for (const rawIt of rankedItems) {
    if (out.length >= maxItems) break
    const it = toVectorPoolItem(rawIt, scopeRef)
    const text = it.embedText || it.lexicalText || ''
    if (!text) continue
    const res = poolName === 'c2' ? ctx.chunkMod.chunkForC2(text) : ctx.chunkMod.chunkForC3(text)
    const chunks = (res && res.chunks) || []
    if (!chunks.length) continue
    const missing = countMissingChunksForItem(ctx, poolName, it, chunks)
    if (missing === 0) continue // already warm, no foreground RPC needed
    if (out.length > 0 && chunksUsed + missing > maxChunks) continue
    if (chunksUsed >= maxChunks) break
    out.push(it)
    chunksUsed += Math.min(missing, maxChunks - chunksUsed)
  }
  return out
}

function poolPolicyVersion(poolName) {
  return poolName === 'c2' ? 'recall-e5-v1' : 'recall-bge-v1'
}
function poolEmbedderId(poolName, ctx) {
  const fromPools = ctx && ctx.pools && ctx.pools.embedderIds && ctx.pools.embedderIds[poolName]
  if (fromPools) return fromPools
  return poolName === 'c2' ? 'multilingual-e5-small-q8-recall-v1' : 'bge-m3-onnx-int8-recall-v1'
}

function readEmbeddingConfigForFingerprint(dshHome) {
  try {
    const fp = path.join(String(dshHome || ''), 'memory', 'semantic', 'embedding-config.json')
    const raw = fsSync.readFileSync(fp, 'utf8')
    const j = JSON.parse(raw)
    return j && typeof j === 'object' ? j : null
  } catch (_) { return null }
}

function modelFingerprintForPool(dshHome, effEmb) {
  try {
    if (!effEmb || !effEmb.modelDir) return ''
    const rawDir = String(effEmb.modelDir).trim()
    const relNorm = String(effEmb.onnxFile || 'onnx/model_int8.onnx').trim() || 'onnx/model_int8.onnx'
    const st = fsSync.statSync(path.join(rawDir, ...relNorm.split('/')))
    if (!st.isFile()) return ''
    const dirSlash = rawDir.split(String.fromCharCode(92)).join('/')
    const mtimeSec = Math.floor(Number(st.mtimeMs || 0) / 1000)
    const key = (dirSlash + '|' + relNorm + '|' + st.size + '|' + mtimeSec).toLowerCase()
    return 'fp:' + sha256Hex(key).slice(0, 16)
  } catch (_) { return '' }
}
// `poolIt` must already be projected via toVectorPoolItem so it.itemId IS the pool item key.
function expectedChunkIdsForPoolItem(ctx, poolName, poolIt, chunkTexts) {
  const policy = poolPolicyVersion(poolName)
  const embId = poolEmbedderId(poolName, ctx)
  return chunkTexts.map((chunkText) => ctx.chunkMod.computeChunkId({
    sourceId: poolIt.sourceId || '',
    itemId: poolIt.itemId, // pool item key (vectorPoolItemKey for stable checkpoints, else workspace entityKey)
    embedderId: embId,
    projectionVersion: PROJECTION_VERSION,
    chunkPolicyVersion: policy,
    contentHash: poolIt.contentHash || '',
    chunkTextHash: sha256Hex(chunkText),
  }))
}

export function expectedChunkIdsForItem(ctx, poolName, it, chunkTexts, scopeRef) {
  return expectedChunkIdsForPoolItem(ctx, poolName, toVectorPoolItem(it, scopeRef), chunkTexts)
}

function countMissingChunksForItem(ctx, poolName, poolIt, chunkTexts) {
  const ids = expectedChunkIdsForPoolItem(ctx, poolName, poolIt, chunkTexts)
  let missing = 0
  for (const cid of ids) { if (!ctx.pools.hasFresh(poolName, cid)) missing++ }
  return missing
}

// P0 增量/记忆化允许集合缓存：同一 (poolName, itemId, embedText/contentHash, modelFingerprint, policyVersion) 不重复切块。
// 默认开启（环境变量 DAM_DISABLE_RECALL_CATALOG_CACHE=1 可关）；有界容量 20,000 item 防内存无限增长。
const _expectedChunkMemoPre = new Map()
// Accepts catalog items + scopeRef; returns expected chunkIds for FRESH items keyed by vectorPoolItemKey.
export function buildExpectedChunkSet(ctx, poolName, allItems, scopeRef) {
  const ids = new Set()
  const useMemo = String(process.env.DAM_DISABLE_RECALL_CATALOG_CACHE || '') !== '1'
  const modelFp = String((ctx.embedder && (ctx.embedder.modelId?.[poolName] || ctx.embedder.modelId)) || poolName)
  for (const rawIt of allItems) {
    if (!isItemEmbedTextFresh(rawIt)) continue // stale embeddedTextHash: exclude from live allowlist, fall back to lexical until re-embedded
    const it = toVectorPoolItem(rawIt, scopeRef || rawIt.scopeRef)
    const text = it.embedText || it.lexicalText || ''
    if (!text) continue
    let _fnvH = 2166136261
    for (let _fi = 0; _fi < text.length; _fi++) { _fnvH ^= text.charCodeAt(_fi); _fnvH = Math.imul(_fnvH, 16777619) }
    const memoKey = poolName + '|' + modelFp + '|' + it.itemId + '|' + it.contentHash + '|' + text.length + '|' + (_fnvH >>> 0).toString(16)
    if (useMemo) {
      const hit = _expectedChunkMemoPre.get(memoKey)
      if (hit) { for (const cid of hit) ids.add(cid); continue }
    }
    try {
      const res = poolName === 'c2' ? ctx.chunkMod.chunkForC2(text) : ctx.chunkMod.chunkForC3(text)
      const chunkIds = expectedChunkIdsForPoolItem(ctx, poolName, it, res.chunks || [])
      if (useMemo) {
        _expectedChunkMemoPre.set(memoKey, chunkIds)
        if (_expectedChunkMemoPre.size > 20000) _expectedChunkMemoPre.delete(_expectedChunkMemoPre.keys().next().value)
      }
      for (const cid of chunkIds) ids.add(cid)
    } catch (_) {}
  }
  return ids
}

/**
 * 只读回收守卫适配（不执行任何删除）：针对「按池内 itemId 组织的向量候选」筛选可回收项。
 * 强制规则：
 *  1) complete===true 完整扫描门（partial/截断时一个都不清）；
 *  2) 当前 sidecar 中折叠隐藏的检查点（无论其 vectorKey 还是历史 idx itemId）永不回收，关折叠 0 重嵌；
 *  3) 委托 lib/vector-identity.js 的 shouldPruneVectorChunkPre 执行 30 天宽限期、missingSince 已知、scopeRef 精确匹配等守卫。
 */
export function selectPrunablePoolChunksPre(entries, opts = {}) {
  const list = Array.isArray(entries) ? entries : []
  const scopeRef = opts.scopeRef !== undefined && opts.scopeRef !== null ? String(opts.scopeRef) : null
  if (!scopeRef) return [] // fail-closed: pruning requires an explicit current-workspace scopeRef
  const now = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : null
  const complete = opts.complete === true
  const foldedVectorKeys = new Set()
  const foldedKeys = new Set(opts.foldedKeys || [])

  let sidecar = opts.sidecar && typeof opts.sidecar === 'object' ? normalizeFoldSidecarPre(opts.sidecar) : null
  if (!sidecar && opts.handoffDir) {
    try {
      const res = readFoldSidecarFilePre(foldSidecarPathPre(opts.handoffDir))
      if (res && res.sidecar) sidecar = normalizeFoldSidecarPre(res.sidecar)
    } catch (_) {}
  }
  if (sidecar) {
    for (const k of foldedCheckpointKeysPre(sidecar)) foldedKeys.add(k)
    const evs = Array.isArray(opts.events) ? opts.events : []
    for (const ev of evs) {
      if (!ev || !Array.isArray(ev.checkpoints)) continue
      const evId = String(ev.id || '')
      for (let idx = 0; idx < ev.checkpoints.length; idx++) {
        const cp = ev.checkpoints[idx]
        if (!isCheckpointFoldedPre(sidecar, evId, cp, idx)) continue
        const st = resolveCheckpointStableKeyPre(ev, cp, idx)
        const kind = st.identityKind
        foldedKeys.add('evt:' + evId + '/cp/' + String(idx))
        if ((kind === 'uid' || kind === 'idemKey') && st.key) {
          foldedVectorKeys.add(workspaceEntityKey(scopeRef || '', 'S-EVENTS', st.key))
          foldedKeys.add(st.key)
        }
      }
    }
  }

  const prunable = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const rawItemId = String(row.rawItemId || row.itemId || row.poolItemId || '')
    const segs = rawItemId.split('\u0000')
    const meta = {
      ...row,
      itemId: row.itemId || row.poolItemId,
      scopeRef: row.scopeRef !== undefined ? row.scopeRef : (segs.length === 3 ? segs[0] : undefined),
      inCurrentCatalog: row.inCurrentCatalog === true || row.inCatalog === true,
    }
    if (segs.length === 3) meta.itemId = rawItemId
    if (meta.scopeRef === undefined || meta.scopeRef === null || meta.scopeRef === '') {
      if (segs.length === 3) meta.scopeRef = segs[0]
      else if (meta.scopeRef === undefined) delete meta.scopeRef
    }
    // Fold protection by stable pool key OR foldedKeys OR explicit fold flags: never prune.
    if (foldedVectorKeys.has(rawItemId) || (row.vectorKey && foldedVectorKeys.has(workspaceEntityKey(meta.scopeRef || scopeRef || '', 'S-EVENTS', String(row.vectorKey))))) continue
    if (shouldPruneVectorChunkPre(meta, {
      complete,
      scopeRef: scopeRef || undefined,
      now,
      ...(opts.graceDays !== undefined ? { graceDays: opts.graceDays } : {}),
      foldedKeys,
    })) {
      prunable.push(row.chunkId || rawItemId)
    }
  }
  return prunable
}

// ── P1 fold refinement & cold assist helpers (read-only; never touch hot items/_outHits) ──
function isFoldCatalogActive(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  return normalizeLifecycleModePre(cfg.lifecycleMode) === 'apply' && cfg.eventFoldEnabled === true
}

function setNonEnum(obj, key, value) {
  if (!obj || typeof obj !== 'object') return
  try { Object.defineProperty(obj, key, { value, enumerable: false, configurable: true, writable: true }) } catch (_) {}
}

async function readEventsForFoldRefine(handoffDir) {
  try {
    const { readStorePre } = await import('./event-store.js')
    const st = await readStorePre(path.join(handoffDir, 'event-store.json'))
    return Array.isArray(st?.events) ? st.events : []
  } catch (_) { return [] }
}

/**
 * 读取本区旁挂折叠 sidecar 并做区间 sourceHash 校验，为每个含有效折叠组的事件构建无损词法窗口。
 * 只返回 sourceHash 与当前物理 ev.checkpoints[s..e] 完全匹配的组；防脏 sidecar 误导定位。
 */
function buildValidatedFoldCtxMap(handoffDir, evList) {
  const out = new Map()
  if (!handoffDir || !Array.isArray(evList) || !evList.length) return out
  let sidecar = null
  try {
    const res = readFoldSidecarFilePre(foldSidecarPathPre(handoffDir))
    if (!res || res.ok === false || !res.sidecar) return out
    sidecar = normalizeFoldSidecarPre(res.sidecar)
  } catch (_) { return out }
  if (!sidecar.groups || !Object.keys(sidecar.groups).length) return out

  for (const ev of evList) {
    if (!ev || !ev.id || !Array.isArray(ev.checkpoints)) continue
    const evId = String(ev.id)
    const cps = ev.checkpoints
    const groups = {}
    for (const [gk, g] of Object.entries(sidecar.groups)) {
      if (!g || String(g.eventId) !== evId) continue
      if (!Number.isInteger(g.startIndex) || !Number.isInteger(g.endIndex)) continue
      if (g.startIndex < 0 || g.endIndex >= cps.length || g.startIndex > g.endIndex) continue
      const actualHash = sha256Hex(JSON.stringify(cps.slice(g.startIndex, g.endIndex + 1)))
      if (typeof g.sourceHash !== 'string' || (g.sourceHash !== actualHash && g.sourceHash !== 'sha256:' + actualHash)) continue
      const normG = { ...g, groupId: g.groupId || gk || ('evt:' + evId + '/fold/' + g.startIndex) }
      groups[normG.groupId] = normG
    }
    if (!Object.keys(groups).length) continue
    const cleanSidecar = { schemaVersion: 1, entries: {}, groups }
    out.set(evId, {
      ev, evId, cps,
      sidecar: cleanSidecar,
      windows: buildFoldLexicalWindowsPre(ev, cleanSidecar),
      groupList: Object.values(groups),
    })
  }
  return out
}

function scanFoldCtxForQuery(fctx, query, lexicalScoreOf, vectorHitGroupIds = null, limitN = 3) {
  if (!fctx || !query) return { matched: false, checkpoints: [] }
  const scoreFn = (item, q, terms) => {
    let sc = Number(lexicalScoreOf(item, q, terms)) || 0
    const qLow = String(q || '').toLowerCase().trim()
    if (sc > 0 && qLow && qLow.length >= 3 && String(item.lexicalText || '').toLowerCase().includes(qLow)) sc += 1000
    return sc
  }
  return matchFoldedCheckpointsPre({
    event: fctx.ev,
    sidecar: fctx.sidecar,
    query,
    limit: limitN,
    lexicalScoreOf: scoreFn,
    lexicalWindows: fctx.windows,
    ...(vectorHitGroupIds ? { vectorHitGroupIds } : {}),
  })
}

function buildOrigCpBestCheckpoint(fctx, rec) {
  const idx = rec && Number.isInteger(rec.checkpointIndex) ? rec.checkpointIndex : -1
  if (idx < 0 || idx >= fctx.cps.length) return null
  const cp = fctx.cps[idx] || {}
  const evName = String(fctx.ev.name || fctx.evId)
  const rawText = String(cp.text || '')
  const displayText = rawText ? rawText.slice(0, 300) : String(cp.state || cp.goal || rec.preview || '').slice(0, 300)
  const detailText = '事件：' + evName + '\n检查点 #' + idx + (cp.kind ? '（' + cp.kind + '）' : '') + '\n记录：' + rawText
  return {
    itemId: 'evt:' + fctx.evId + '/cp/' + idx,
    checkpointIndex: idx,
    ...(cp.idemKey ? { idemKey: String(cp.idemKey) } : {}),
    eventId: fctx.evId,
    displayText,
    detailText,
    score: Number.isFinite(Number(rec.score)) ? Number(rec.score) : 0,
    groupId: rec.groupId || undefined,
  }
}

function cleanBestCheckpointView(bc) {
  if (!bc) return null
  return {
    itemId: bc.rawItemId || bc.itemId || undefined,
    checkpointIndex: bc.checkpointIndex,
    idemKey: bc.idemKey,
    eventId: bc.eventId,
    displayText: bc.displayText,
    detailText: bc.detailText,
    score: bc.score,
  }
}

/**
 * 融合前词法预筛：折叠组在目录里只暴露短 digest+terms，组内未进摘要的稀有词会导致折叠组词法分为 0 而漏召回。
 * 用完整无损窗口对 q 做两阶段精扫；命中某折叠组时给【该折叠组 item 的 entityKey】写入精扫词法分（仅补分，不新增 item、不进 allItems/allowedC2）。
 * 返回 { fctxMap, boostedGroupKeys } 供融合后的 refine 复用，零重复读盘。
 */
async function prefillFoldLexicalScores({ allItems, q, handoffDir, workspaceCwd, lexicalScores, lexicalScoreOf }) {
  const result = { fctxMap: new Map(), boostedGroupKeys: new Set(), groupKeyToId: new Map() }
  if (!q || !handoffDir || !Array.isArray(allItems)) return result
  const scopeRef = reinforceScopeRefOf(workspaceCwd)
  const foldItemsByEv = new Map() // evId -> Array<{ groupId, eKey }>
  for (const it of allItems) {
    if (!it || it.foldGroup !== true || !it.eventId) continue
    const rawId = String(it.rawItemId || it.publicItemId || '')
    const gid = rawId.startsWith('evt:') ? rawId : ('evt:' + it.eventId + '/fold/' + it.startIndex)
    const eKey = it.itemId && String(it.itemId).includes('\u0000') ? it.itemId : workspaceEntityKey(scopeRef, it.sourceId || 'S-EVENTS', gid)
    const evId = String(it.eventId)
    if (!foldItemsByEv.has(evId)) foldItemsByEv.set(evId, [])
    foldItemsByEv.get(evId).push({ groupId: gid, startIndex: it.startIndex, eKey })
    result.groupKeyToId.set(gid, eKey)
  }
  if (!foldItemsByEv.size) return result
  const allEvs = await readEventsForFoldRefine(handoffDir)
  const targetEvs = allEvs.filter((ev) => ev && foldItemsByEv.has(String(ev.id)))
  const fctxMap = buildValidatedFoldCtxMap(handoffDir, targetEvs)
  result.fctxMap = fctxMap
  for (const [evId, fctx] of fctxMap) {
    const res = scanFoldCtxForQuery(fctx, q, lexicalScoreOf, null, 5)
    if (!res.matched || !res.checkpoints.length) continue
    const itemsForEv = foldItemsByEv.get(evId) || []
    for (const r of res.checkpoints) {
      const gObj = fctx.groupList.find((gg) => (gg.groupId || ('evt:' + evId + '/fold/' + gg.startIndex)) === r.groupId)
      const target = itemsForEv.find((x) => x.groupId === r.groupId)
        || (gObj ? itemsForEv.find((x) => Number.isInteger(x.startIndex) && x.startIndex === gObj.startIndex) : null)
      if (!target) continue
      const prev = Number(lexicalScores.get(target.eKey)) || 0
      if (r.score > prev) lexicalScores.set(target.eKey, r.score)
      result.boostedGroupKeys.add(target.groupId)
    }
  }
  return result
}

async function computeFoldRefinementsAsync(rawHits, q, handoffDir, fctxMap, lexicalScoreOf, scopeRef, lexicalScores = new Map(), c2Scores = new Map(), c3Scores = new Map()) {
  const out = new Map() // rawHits index -> { bc, retainSelectors, exactSourceCheckpoint }
  if (!q || !Array.isArray(rawHits) || !rawHits.length || !fctxMap || !fctxMap.size) return out

  rawHits.forEach((h, i) => {
    const item = h?.item || {}
    const rawId = String(item.rawItemId || item.itemId || h.id || '')
    const evId = item.eventId || rawId.replace(/^evt:/, '').split('/')[0]
    const fctx = fctxMap.get(String(evId))
    if (!fctx) return
    // 收集该事件下被词法或向量臂命中的折叠组 ID（fold digest item 的 workspace entityKey）
    const hitGroupIds = new Set()
    for (const g of fctx.groupList) {
      const gRawId = g.groupId || ('evt:' + fctx.evId + '/fold/' + g.startIndex)
      const eKey = workspaceEntityKey(scopeRef, 'S-EVENTS', gRawId)
      if (lexicalScores.has(eKey) || c2Scores.has(eKey) || c3Scores.has(eKey)) hitGroupIds.add(gRawId)
    }
    const repIsFoldItem = item.foldGroup === true || rawId.includes('/fold/')
    const bcRawId = String(h.bestCheckpoint?.rawItemId || h.bestCheckpoint?.itemId || '')
    const bcIsFoldItem = bcRawId.includes('/fold/')
    if (!repIsFoldItem && !bcIsFoldItem && hitGroupIds.size === 0) return

    const res = scanFoldCtxForQuery(fctx, q, lexicalScoreOf, hitGroupIds.size ? hitGroupIds : null, 3)
    if (!res.matched || !res.checkpoints.length) return
    const best = buildOrigCpBestCheckpoint(fctx, res.checkpoints[0])
    if (!best) return
    const retainSelectors = res.checkpoints.slice(0, 2).map((r) => {
      const cp = fctx.cps[r.checkpointIndex] || {}
      return { eventId: String(fctx.evId), checkpointIndex: r.checkpointIndex, ...(cp.idemKey ? { idemKey: String(cp.idemKey) } : {}) }
    })
    const idx = best.checkpointIndex
    const expandInstruction = 'memory_recall(expand="' + fctx.evId + '", checkpointIndex=' + idx + ')'
    out.set(i, {
      bestCheckpoint: best,
      retainSelectors,
      exactSourceCheckpoint: {
        eventId: String(fctx.evId),
        checkpointIndex: idx,
        ...(best.idemKey ? { idemKey: best.idemKey } : {}),
        ...(res.checkpoints[0].groupId ? { groupId: res.checkpoints[0].groupId } : {}),
        text: String(fctx.cps[idx]?.text || ''),
        displayText: best.displayText,
        expandInstruction,
        source: 'fold-group-lexical-refine',
      },
    })
  })
  return out
}

/**
 * 冷归档 assist：只在 mode==='assist' + 手动 memory_recall 渠道 + scope memory/all + 非 expand + 非 match='quote' + query 非空时运行。
 * 冷源复用现有显式只读适配器 S-ARCHIVE（<projectDir>/archive/*.md）与可选 cold-index.json；
 * 绝不把冷候选放进 allItems / itemsById / allowedC2 / c2Scores / hits / _outHits，绝不参与热排序或 Reinforce。
 */
async function computeColdAssistPlan({ engine, ctx, q, hits, limitClamped, scope, handoffDir, paths, workspaceCwd, dshHome, o, deps }) {
  try {
    const modeC = normalizeColdRecallModePre(engine?.config?.coldRecallMode)
    if (modeC !== 'assist') return null
    const channel = o.channel || (o.__execCallId ? 'memory_recall' : 'internal')
    const baseArgs = {
      mode: modeC,
      query: q,
      limit: limitClamped,
      hotHits: hits,
      hotMinCount: 3,
      channel,
      scope,
      match: o.match,
      expand: o.expand,
      manual: o.manual !== false,
      autoInject: o.autoInject === true || o.isAutoRecall === true || o.inject === true,
      legacyRecallPipeline: o.legacyRecallPipeline === true,
      hotSourceFailed: o.hotSourceFailed === true,
      coldHits: [],
    }
    const probe = planColdAssistPre(baseArgs)
    const blocked = new Set([
      'strict-mode', 'off-mode', 'non-manual-channel', 'empty-query',
      'match-restricted', 'expand-drilldown', 'scope-not-memory-all',
      'legacy-pipeline', 'hot-source-failed',
    ])
    if (blocked.has(probe.reason)) return null

    const remainingSlots = Math.max(0, limitClamped - Math.min(limitClamped, hits.length))
    const hotDeficient = hits.length < 3
    // 热已占满 limit 且热条数 >= 3：不读冷源正文，若需提示仅给一行 archive 入口提示（由 planColdAssistPre 决定，这里无冷候选即零输出）
    if (remainingSlots === 0 && !hotDeficient) {
      return planColdAssistPre({ ...baseArgs, coldHits: [] })
    }

    // 1) 允许调用方注入 loadAuthorizedColdIndexPre（说明书第 4 节标准注入口）
    let coldCandidates = []
    if (typeof deps.loadAuthorizedColdIndexPre === 'function') {
      try {
        const loaded = await deps.loadAuthorizedColdIndexPre({ paths, handoffDir, workspaceCwd, query: q, hotCount: hits.length })
        if (Array.isArray(loaded)) coldCandidates.push(...loaded.filter((x) => x && typeof x === 'object'))
      } catch (_) {}
    }

    // 2) 若存在 cold-index.json（KB 级旁车索引，非热库文件）则只读读取（限制 <= 4MiB 防爆内存）
    const coldIdxPaths = [
      handoffDir ? path.join(handoffDir, 'archive', 'events', 'cold-index.json') : '',
      handoffDir ? path.join(handoffDir, 'cold-index.json') : '',
    ].filter(Boolean)
    for (const fp of coldIdxPaths) {
      try {
        if (!fsSync.existsSync(fp)) continue
        const st = fsSync.statSync(fp)
        if (!st.isFile() || st.size > 4 * 1024 * 1024) continue
        const parsed = JSON.parse(fsSync.readFileSync(fp, 'utf8'))
        const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : [])
        for (const c of arr) {
          if (c && typeof c === 'object' && !c.eventId && !c.itemId && c.kind !== 'markdown-archive' && !c.archiveName) {
            // 无明确归属的普通对象跳过，防误标 coldKind
          }
          if (c && typeof c === 'object') coldCandidates.push(c)
        }
      } catch (_) {}
    }

    // 3) 复用注册表中现成的显式冷源适配器 S-ARCHIVE（<projectDir>/archive/*.md，scope='archive' 只读）
    //    仅热不足（H < 3）时扫全量归档段落找普通词法命中；热足时只扫强精确候选（此处热足只做强精确检测，planColdAssistPre 会二次把关）。
    let archiveDesc = null
    try { archiveDesc = typeof ctx.registry.get === 'function' ? ctx.registry.get('S-ARCHIVE') : null } catch (_) {}
    if (archiveDesc && typeof archiveDesc.readCatalog === 'function') {
      try {
        const archCtx = {
          scope: 'archive',
          paths,
          handoffDir,
          workspaceCwd,
          userDir: paths?.userDir || (dshHome ? path.join(dshHome, 'memory') : undefined),
          workspaceRef: workspaceCwd,
          config: engine.config || {},
          dshHome,
        }
        const page = await archiveDesc.readCatalog(archCtx)
        const items = Array.isArray(page?.items) ? page.items : []
        const scored = []
        for (const it of items) {
          if (!it || typeof it !== 'object') continue
          const bare = path.basename(String(it.sourceRef || '').replace(/\\/g, '/'))
          if (!bare || !bare.toLowerCase().endsWith('.md')) continue
          const sc = Number(ctx.rankMod.lexicalScoreOf(it, q)) || 0
          const cand = {
            ...it,
            coldKind: 'markdown-archive',
            archiveName: bare,
            fileName: bare,
            score: sc,
          }
          if (hotDeficient && sc > 0) scored.push(cand)
          else if (!hotDeficient) {
            // 热足时只把含潜在精确锚点（错误码/文件名/长引号短语/完整 query 子串）的条目交给策略层判强命中
            if (sc > 0) scored.push(cand)
          }
        }
        scored.sort((a, b) => b.score - a.score)
        coldCandidates.push(...scored.slice(0, 40))
      } catch (_) {}
    }

    return planColdAssistPre({
      ...baseArgs,
      coldHits: coldCandidates,
      coldIndexMayHaveStrongHit: false,
    })
  } catch (_) {
    return null
  }
}

// ── Main unified recall ─────────────────────────────────────────────────────
export async function recallMemoryUnifiedMain(engine, query, limit = 8, agent, scope = 'memory', opts = {}, deps = {}) {
  const t0 = Date.now()
  const o = opts && typeof opts === 'object' ? opts : {}
  const q = String(query == null ? '' : query).trim()
  const limitClamped = Math.max(1, Math.min(50, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 8))
  const ctx = await ensureUnifiedRecallContext(engine, deps)
  const paths = await engine.resolvePaths(agent)
  const workspaceCwd = String(agent?.session?.header?.cwd || paths?.ws || '')
  const dshHome = ctx.dshHome || defaultDshHome()
  // Canonical R4 chunk identity passed as query (legacy callers do engine.recall(chunk.chunkId)): direct drilldown.
  if (q.startsWith('ledger-doc:')) {
    if (engine.config?.ledgerDocEnabled === true && typeof engine.ledgerDocSystemForPre === 'function' && handoffDir) {
      try {
        const sys = engine.ledgerDocSystemForPre(handoffDir)
        await sys.start()
        if (sys.readSide && typeof sys.readSide.readChunk === 'function') {
          const rc = await sys.readSide.readChunk(q)
          if (rc && rc.ok && rc.chunk) {
            return '[维护文档展开] ' + rc.document.documentId + ' revision=' + rc.document.revision + ' section=' + rc.chunk.sectionId + '\n' + rc.chunk.text
          }
          return '[维护文档展开] ' + ((rc && rc.error) || 'document-chunk-not-found')
        }
      } catch (_) {}
    }
    if (typeof engine.expandMemoryRecordPre === 'function') return engine.expandMemoryRecordPre(q, agent)
  }
  const userDir = paths?.userDir || path.join(dshHome, 'memory')
  const handoffDir = paths?.handoffDir || (paths?.projectDir ? path.join(paths.projectDir, 'handoff') : path.join(workspaceCwd, 'handoff'))

  const { allItems, itemsById, perSource } = await collectCatalogItems(ctx, {
    scope, paths, workspaceCwd, config: engine.config || {}, userDir, handoffDir, dshHome,
  })

  // Lexical arm over workspace-qualified keys
  const lexicalScores = new Map()
  const qExactLow = String(q || '').trim().toLowerCase()
  for (const it of allItems) {
    let s = ctx.rankMod.lexicalScoreOf(it, q)
    // Exact substring or id match (especially for Inbox records) must never be buried below partial-token neighbors
    if (s > 0 && qExactLow && qExactLow.length >= 3 && String(it.lexicalText || it.embedText || '').toLowerCase().includes(qExactLow)) {
      s += 1000
    }
    if (s > 0) lexicalScores.set(it.itemId, s)
  }

  // P1 折叠模式词法预筛：目录折叠激活（apply && eventFoldEnabled===true）时，用无损原文窗口把组内词法命中的折叠组补入候选
  const foldModeActive = isFoldCatalogActive(engine?.config)
  let foldPrefill = { fctxMap: new Map(), boostedGroupKeys: new Set(), groupKeyToId: new Map() }
  if (foldModeActive) {
    try {
      foldPrefill = await prefillFoldLexicalScores({ allItems, q, handoffDir, workspaceCwd, lexicalScores, lexicalScoreOf: ctx.rankMod.lexicalScoreOf })
    } catch (_) {}
  }

  // Expected current-catalog chunk IDs (allowlist): stale chunks from deleted/edited items are ignored.
  // ★P0：C3 worker 离线时根本不参与打分，跳过 C3 重切块与 allowedC3 构建（传空 Set 而非 null 防白名单失效）。
  const c3Gate = c3WorkerReadyNow(ctx.rawSidecar)
  const recallScopeRef = reinforceScopeRefOf(workspaceCwd)
  const allowedC2 = buildExpectedChunkSet(ctx, 'c2', allItems, recallScopeRef)
  const allowedC3 = c3Gate.ready ? buildExpectedChunkSet(ctx, 'c3', allItems, recallScopeRef) : new Set()
  // Pool items use vectorPoolItemKey as their pool itemId for stable checkpoints; keep mapping back to
  // current catalog item.itemId so vector hits always join the current (latest-idx) catalog item.
  const poolItemsAll = allItems
    .filter((it) => isItemEmbedTextFresh(it))
    .map((it) => toVectorPoolItem(it, recallScopeRef))
  const poolKeyToCatalogId = new Map()
  const poolKeyToLexScore = new Map()
  for (const it of allItems) {
    if (!isItemEmbedTextFresh(it)) continue
    poolKeyToCatalogId.set(vectorPoolItemKeyOf(recallScopeRef, it), it.itemId)
    poolKeyToLexScore.set(vectorPoolItemKeyOf(recallScopeRef, it), lexicalScores.get(it.itemId) || 0)
  }

  const canonicalQ = ctx.chunkMod.buildQueryCanonical(q)
  const qText = canonicalQ && typeof canonicalQ === 'object' ? canonicalQ.text : String(canonicalQ || q)

  // Query foreground priority: pause scheduler background pump while query embedding + top foreground chunks run.
  // Background enqueue happens AFTER query embedding so query RPC never queues behind background batch RPCs.
  if (typeof ctx.scheduler.pauseBackground === 'function') ctx.scheduler.pauseBackground()
  let c2Ready = false, c3Ready = false, c3SkipReason = ''
  let qC2 = null, qC3 = null
  try {
    if (qText) {
      const c2Qp = ctx.embedder.embedQuery('c2', qText, { signal: o.signal, timeoutMs: 2500 }).then(r => {
        if (r && r.ok && r.vector) { qC2 = r.vector; c2Ready = true }
      }).catch(() => {})
      let c3Qp = Promise.resolve()
      if (c3Gate.ready) {
        c3Qp = ctx.embedder.embedQuery('c3', qText, { signal: o.signal, timeoutMs: 4000 }).then(r => {
          if (r && r.ok && r.vector) { qC3 = r.vector; c3Ready = true } else { c3SkipReason = (r && r.code) || 'c3-query-failed' }
        }).catch(() => { c3SkipReason = 'c3-query-error' })
      } else {
        c3SkipReason = c3Gate.reason
      }
      await Promise.all([c2Qp, c3Qp])

      // Foreground chunk budgets: C2 <= 32 chunks, C3 <= 8 chunks (counted in chunks, not items).
      const rankedByLex = allItems
        .filter(it => lexicalScores.has(it.itemId))
        .sort((a, b) => lexicalScores.get(b.itemId) - lexicalScores.get(a.itemId))
      const rankedByLexFresh = rankedByLex.filter((it) => isItemEmbedTextFresh(it))
      const fgC2Items = selectForegroundChunkBounded(ctx, 'c2', rankedByLexFresh, { maxItems: 32, maxChunks: 32 }, recallScopeRef)
      const fgC3Items = c3Gate.ready ? selectForegroundChunkBounded(ctx, 'c3', rankedByLexFresh, { maxItems: 8, maxChunks: 8 }, recallScopeRef) : []
      const fgTasks = []
      if (fgC2Items.length) {
        fgTasks.push(Promise.race([
          ctx.scheduler.ensureForeground('c2', fgC2Items, { maxItems: fgC2Items.length, maxChunks: 32, signal: o.signal, timeoutMs: 900 }),
          new Promise(r => { const t = setTimeout(r, 1000); if (typeof t.unref === 'function') t.unref() }),
        ]).catch(() => {}))
      }
      if (fgC3Items.length) {
        fgTasks.push(Promise.race([
          ctx.scheduler.ensureForeground('c3', fgC3Items, { maxItems: fgC3Items.length, maxChunks: 8, signal: o.signal, timeoutMs: 2800 }),
          new Promise(r => { const t = setTimeout(r, 3000); if (typeof t.unref === 'function') t.unref() }),
        ]).catch(() => {}))
      }
      if (fgTasks.length) await Promise.all(fgTasks)
      // Outer foreground window closed: drop any still-queued foreground passage tasks so they never
      // block the next recall's query RPC or run long after the caller stopped waiting.
      if (typeof ctx.scheduler.cancelQueuedForeground === 'function') ctx.scheduler.cancelQueuedForeground()
    }
  } finally {
    if (typeof ctx.scheduler.resumeBackground === 'function') ctx.scheduler.resumeBackground()
  }

  // Enqueue background backfill after query + foreground priority window (debounced 250ms so burst recalls coalesce).
  if (poolItemsAll.length) {
    const orderedForBg = [...poolItemsAll].sort((a, b) => {
      return (poolKeyToLexScore.get(a.itemId) || 0) - (poolKeyToLexScore.get(b.itemId) || 0)
    })
    const timer = setTimeout(() => {
      try {
        ctx.scheduler.enqueueBackground('c2', orderedForBg)
        if (c3WorkerReadyNow(ctx.rawSidecar).ready) ctx.scheduler.enqueueBackground('c3', orderedForBg)
      } catch (_) {}
    }, 250)
    if (typeof timer.unref === 'function') timer.unref()
  }

  const c2ScoresRaw = qC2 ? ctx.pools.scorePool('c2', qC2, { allowChunkIds: allowedC2 }) : new Map()
  const c3ScoresRaw = qC3 ? ctx.pools.scorePool('c3', qC3, { allowChunkIds: allowedC3 }) : new Map()
  const c2Scores = remapPoolScoresToCatalogKeys(c2ScoresRaw, poolKeyToCatalogId)
  const c3Scores = remapPoolScoresToCatalogKeys(c3ScoresRaw, poolKeyToCatalogId)
  const c2Coverage = ctx.pools.coverageOf('c2', Array.from(allowedC2))
  const c3Coverage = ctx.pools.coverageOf('c3', Array.from(allowedC3))

  // Reinforce v2 factor keyed by PUBLIC itemId + sourceId + contentHash + scopeRef (matches bridge persistence).
  let learnedFactorOf = null
  let reinforceLoaded = false
  try {
    const rMod = await loadMod('./reinforce-v2/index.js')
    const rStore = rMod.createReinforceStore({ root: dshHome })
    const scopeRef = reinforceScopeRefOf(workspaceCwd)
    const loaded = await rStore.load(scopeRef, { days: 365 })
    if (loaded && Array.isArray(loaded.events)) {
      const agg = rMod.aggregateReinforceV2(loaded.events, { now: Date.now(), registry: ctx.registry })
      learnedFactorOf = (itemId, item) => {
        const pubId = (item && item.rawItemId) || itemId
        const key = rMod.targetKeyOf({ sourceId: (item && item.sourceId) || '', itemId: pubId, contentHash: (item && item.contentHash) || '' })
        const a = agg.get(key)
        if (!a) return 1
        const f = rMod.computeReinforceFactorV2(a, (item && item.status) || 'current')
        return typeof f.factor === 'number' && Number.isFinite(f.factor) ? f.factor : 1
      }
      reinforceLoaded = true
    }
    if (typeof rStore.dispose === 'function') rStore.dispose()
  } catch (_) {}

  // P1 recallSecondCheckpointWeight：显式配置且非 0 时才传给 rankMod（默认 0 / 未配置时与基线逐字一致）
  const secondCkWeightRaw = Number(engine?.config?.recallSecondCheckpointWeight)
  const fuseWeights = (Number.isFinite(secondCkWeightRaw) && secondCkWeightRaw > 0)
    ? { secondCheckpointWeight: secondCkWeightRaw }
    : undefined;

  const fused = ctx.rankMod.fuseRecallResults({
    lexicalScores, c2Scores, c3Scores, itemsById,
    limit: limitClamped, learnedFactorOf: learnedFactorOf || undefined,
    ...(fuseWeights ? { weights: fuseWeights } : {}),
  })
  let rawHits = Array.isArray(fused?.hits) ? fused.hits : (Array.isArray(fused) ? fused : [])
  const incompleteSources = perSource.filter(s => s.complete === false)
  const scopeRef = reinforceScopeRefOf(workspaceCwd)

  // P1 折叠模式（仅 lifecycleMode==='apply' 且 eventFoldEnabled===true）：对折叠组命中做组内原 idx 词法精扫，
  // 回填真实原 checkpointIndex 的 bestCheckpoint / retainSelectors / exactSourceCheckpoint，绝不影响未折叠簇排序与分数。
  let foldRefinements = new Map()
  if (foldModeActive) {
    try {
      foldRefinements = await computeFoldRefinementsAsync(rawHits, q, handoffDir, foldPrefill.fctxMap, ctx.rankMod.lexicalScoreOf, scopeRef, lexicalScores, c2Scores, c3Scores)
      if (foldRefinements.size) {
        rawHits = rawHits.map((h, i) => {
          const r = foldRefinements.get(i)
          if (!r) return h
          return { ...h, bestCheckpoint: { ...r.bestCheckpoint }, retainSelectors: r.retainSelectors.map(s => ({ ...s })), __foldExactSource: r.exactSourceCheckpoint }
        })
      }
    } catch (_) {}
  }

  // Normalize display hits: expose public IDs to user/renderer while keeping internal entityKey on a private field.
  const hits = rawHits.map(h => {
    const it = h.item || {}
    const pubId = it.rawItemId || h.id
    const bcRaw = h.bestCheckpoint
      ? { ...h.bestCheckpoint, internalItemId: h.bestCheckpoint.itemId, itemId: undefined, rawItemId: String(h.bestCheckpoint.rawItemId || h.bestCheckpoint.itemId || '').split('\u0000')[2] || (h.__foldExactSource ? h.bestCheckpoint.itemId : undefined) }
      : null
    const cleanBc = bcRaw ? { ...bcRaw, displayText: bcRaw.displayText, checkpointIndex: bcRaw.checkpointIndex, idemKey: bcRaw.idemKey, eventId: bcRaw.eventId, detailText: bcRaw.detailText, score: bcRaw.score } : null
    const outHit = {
      ...h,
      id: pubId,
      internalId: h.id,
      item: { ...it, itemId: pubId, parentId: it.rawParentId || null },
      bestCheckpoint: cleanBc,
    }
    if (h.__foldExactSource) {
      const ex = h.__foldExactSource
      const expandInstruction = ex.expandInstruction || ('memory_recall(expand="' + ex.eventId + '", checkpointIndex=' + ex.checkpointIndex + ')')
      setNonEnum(outHit, 'bestCheckpoint', cleanBc)
      setNonEnum(outHit, 'exactSourceCheckpoint', {
        ...ex,
        expandInstruction,
      })
      setNonEnum(outHit, 'foldGroupRefine', {
        checkpointIndex: ex.checkpointIndex,
        bestCheckpointIndex: ex.checkpointIndex,
        eventId: ex.eventId,
        expandInstruction,
      })
      setNonEnum(outHit.item, 'expandInstruction', expandInstruction)
      setNonEnum(outHit.item, 'bestCheckpointIndex', ex.checkpointIndex)
    }
    delete outHit.__foldExactSource
    return outHit
  })

  // P1 时间影子权重对照（recallFreshnessShadowEnabled 默认 false）：只记录影子 Top-8 差异，绝不改主 hits 顺序或分数
  if (engine?.config?.recallFreshnessShadowEnabled === true) {
    try {
      const shadowNow = Date.now()
      const shadowItems = hits.map((h) => ({
        id: h.id,
        mainScore: h.score,
        shadowScore: computeShadowTimeWeightPre({ baseScore: h.score, tBiz: Number(h.item?.updatedAt) || shadowNow, now: shadowNow, alpha: 0.15, halfLifeDays: 45 }).V,
      }))
      const shadowTop8 = shadowItems.slice().sort((a, b) => (b.shadowScore - a.shadowScore) || String(a.id).localeCompare(String(b.id))).slice(0, 8).map(x => x.id)
      setNonEnum(ctx, 'lastShadowFreshnessDiagnostic', { generatedAt: shadowNow, shadowTop8, mainTop8: hits.slice(0, 8).map(h => h.id), shadowItems })
    } catch (_) {}
  }

  if (Array.isArray(o.hits)) {
    for (const h of hits) {
      const it = h.item || {}
      o.hits.push({
        sourceId: it.sourceId, layerGroup: it.layerGroup || h.layerGroup,
        memoryId: /^mem_[0-9a-f]{32}$/.test(it.itemId) ? it.itemId : undefined,
        itemId: it.itemId || h.id, where: it.sourceRef || '', sourcePath: it.sourceRef || '',
        lineStart: it.lineStart, lineEnd: it.lineEnd, score: h.score,
        text: it.displayText || it.embedText || '',
      })
    }
  }

  // Persist vector pools periodically (throttled to once per 30s, non-blocking).
  const now = Date.now()
  if (now - (ctx.lastSaveAt || 0) > 30000) {
    ctx.lastSaveAt = now
    Promise.resolve(ctx.pools.saveToDisk()).catch(() => {})
  }

  const sourcesComplete = incompleteSources.length === 0
  const c2Partial = c2Coverage.embedded < c2Coverage.total
  const coverage = {
    lexical: { candidates: lexicalScores.size, complete: sourcesComplete },
    c2: { ready: c2Ready || c2Coverage.embedded > 0, embedded: c2Coverage.embedded, total: c2Coverage.total, percent: c2Coverage.percent },
    c3: { ready: c3Ready, embedded: c3Coverage.embedded, total: c3Coverage.total, percent: c3Coverage.percent, scoredChunks: c3Scores.size, skipReason: c3SkipReason || (c3Coverage.embedded === 0 && !c3Gate.ready ? c3Gate.reason : '') },
    partial: c2Partial || !sourcesComplete,
    sourcesComplete,
    incompleteSources: incompleteSources.map(s => ({ sourceId: s.sourceId, code: s.code || 'incomplete' })),
  }

  // Render first, then hand exact delivered resultText + public-item mapping to trusted Reinforce bridge
  // (if wired by host executor via engine._recallReinforceBridge) — never mint receipts inside render with fake callIds.
  const rendered = renderUnifiedResult({
    query: q, scope, limit: limitClamped, hits, perSource, coverage,
    format: o.format || 'l0', elapsedMs: Date.now() - t0, reinforceLoaded,
  })

  // Stash last retrieval hits on a short-lived non-enumerable symbol keyed by nothing global — instead return
  // hits via optional o._outHits (internal bridge use only).
  if (Array.isArray(o._outHits)) o._outHits.push(...hits)

  if (typeof deps.onRecallDelivered === 'function') {
    try { deps.onRecallDelivered({ hits, query: q, resultText: rendered, agent, opts: o }) } catch (_) {}
  }
  let finalText = rendered
  if (scope === 'all' && typeof engine.discoverWorkspaces === 'function') {
    try {
      const cwds = await engine.discoverWorkspaces()
      const notice = cwds && cwds.discoveryMeta && cwds.discoveryMeta.notice
      if (notice && !finalText.includes('[降级]')) finalText += '\n' + String(notice)
    } catch (_) {}
  }
  // P1 coldRecallMode='assist'：仅在末尾拼接冷补充小节；hits / _outHits / onRecallDelivered 已在此之前用纯热结果完成，绝不污染 Reinforce。
  if (normalizeColdRecallModePre(engine?.config?.coldRecallMode) === 'assist') {
    const coldPlan = await computeColdAssistPlan({
      engine, ctx, q, hits, limitClamped, scope, handoffDir, paths, workspaceCwd, dshHome, o, deps,
    })
    if (coldPlan) {
      finalText = appendColdAssistToRenderedPre(finalText, coldPlan)
      setNonEnum(ctx, 'lastColdAssistPlan', {
        mode: coldPlan.mode, applied: coldPlan.applied, reason: coldPlan.reason,
        appendedCount: coldPlan.appendedCount, coldKinds: (coldPlan.coldResults || []).map(c => c.coldKind),
      })
    }
  }
  return finalText
}

// ── Sectioned renderer with on-demand drilldown reminders ───────────────────
function renderUnifiedResult({ query, scope, limit, hits, perSource, coverage, format, elapsedMs, reinforceLoaded }) {
  const scopeLabel = scope === 'all' ? 'all（memory 兼容别名，不含原始会话）' : 'memory'
  const lines = []
  lines.push('[记忆检索|' + scopeLabel + '] 命中 ' + hits.length + ' 条（耗时 ' + elapsedMs + ' ms）。')
  const c2Pct = Math.round((coverage.c2.percent || 0) * 100)
  const c3Pct = Math.round((coverage.c3.percent || 0) * 100)
  const c3Scored = Number(coverage.c3.scoredChunks || 0)
  lines.push('语义索引覆盖：词法臂检索当前已读取条目；C2 向量池已嵌入当前块 ' + c2Pct + '%，C3 向量池 ' + (coverage.c3.skipReason && !coverage.c3.ready ? '本轮未参与实时查询（' + (coverage.c3.skipReason === 'sidecar-not-started' || coverage.c3.skipReason === 'no-sidecar' ? 'C3 常驻引擎未运行，由 C2 向量+词法承担语义检索' : 'C3 引擎未就绪/忙：' + coverage.c3.skipReason) + '）' : (c3Scored > 0 ? ('本轮已参与混合排序（C3 已嵌入当前块约 ' + c3Pct + '%，本轮实际打分命中 ' + c3Scored + ' 块）') : ('C3 引擎在线、向量池铺设中（当前已嵌入约 ' + c3Pct + '%，尚未有本轮块向量，本轮暂由 C2+词法承担语义排序）'))) + '。')

  const anySourceErrors = perSource.filter(s => s.complete === false)
  if (!hits.length) {
    lines.push('', '查询 "' + query + '" 在已检索的记忆源中未找到匹配条目（不含原始会话与注入文本）。')
    if (anySourceErrors.length) {
      lines.push('⚠ [部分结果 partial] 以下记忆源本次读取未完整完成，「未命中」结论受限：' + anySourceErrors.slice(0, 6).map(s => s.sourceId + '(' + (s.code || 'incomplete') + ')').join('、'))
    }
    if (coverage.c2 && coverage.c2.total > coverage.c2.embedded) {
      lines.push('提示：语义向量池仍在后台铺设（当前 C2 覆盖 ' + Math.round(coverage.c2.percent * 100) + '%），部分同义表达稍后重查可能召回更多结果。')
    }
    lines.push('建议下一步（不要凭模糊印象回答）：')
    lines.push('1. 若记得某段确切原话或其中几个字，可用 memory_recall(query="<连续原话>", match="quote") 在已记录的记忆原文中定位出处。')
    lines.push('2. 若确信以前讨论过但未沉淀成记忆（可能被压缩折叠），显式调用 memory_recall(scope="sessions", query="<2~6字关键词或原话>") 扫描当前工作区原始会话。')
    lines.push('3. 若怀疑在归档日志或历史交接账本里，可显式传 scope="archive" 或 scope="handoff"。')
    return lines.join('\n')
  }

  if (anySourceErrors.length) {
    lines.push('⚠ [部分结果 partial] 以下记忆源本次未完整读取（命中已正常返回，但完整性受限）：' + anySourceErrors.slice(0, 6).map(s => s.sourceId + '(' + (s.code || 'incomplete') + ')').join('、'))
  }

  const SECTION_ORDER = ['事件与检查点', '用户记忆', '项目笔记', '日志与反思', '交接与白板', '用户画像', '共同经历', '事实库', '技能与流程']
  const groups = new Map()
  for (const h of hits) {
    const g = h.layerGroup || h.item?.layerGroup || '其它记忆'
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push(h)
  }
  const orderedGroups = [...groups.keys()].sort((a, b) => {
    const ia = SECTION_ORDER.indexOf(a), ib = SECTION_ORDER.indexOf(b)
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || String(a).localeCompare(String(b))
  })

  const drilldownReminders = []
  for (const gName of orderedGroups) {
    lines.push('', '## ' + gName)
    const arr = groups.get(gName)
    arr.forEach((h, idx) => {
      const it = h.item || {}
      const stVal = it.status || h.status || ''
      const showLabel = stVal && stVal !== 'current' && stVal !== 'active' && stVal !== 'closed' ? (h.statusLabel || statusLabelCn(stVal)) : (stVal === 'closed' && (it.kind === 'event-overview' || h.kind === 'event-cluster') ? '已完成' : '')
      const statusTag = showLabel ? ' [' + showLabel + ']' : ''
      const title = String(h.displayTitle || it.displayTitle || h.title || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      const rawItemId = it.itemId || h.id || ''
      const isFoldDigestItem = it.foldGroup === true || (typeof rawItemId === 'string' && rawItemId.includes('/fold/'))
      const isEventCluster = h.kind === 'event-cluster' || (it.kind === 'event-overview') || (typeof rawItemId === 'string' && rawItemId.startsWith('evt:') && !rawItemId.includes('/cp/') && !rawItemId.includes('/fold/'))
      if (isEventCluster) {
        const evIdBare = it.eventId || String(rawItemId || '').replace(/^evt:/, '').split('/')[0]
        lines.push((idx + 1) + '. ' + (title || evIdBare) + statusTag + ' [expand: "' + evIdBare + '"]')
        const snippet = String(it.displayText || it.embedText || '').replace(/\s+/g, ' ').trim().slice(0, 260)
        if (snippet) lines.push('   摘要：' + snippet)
        const goalText = String(it.goalText || it.goal || '').trim()
        const goalFromDetail = !goalText ? (String(it.detailText || '').match(/(?:^|\n)目标：([^\n]+)/)?.[1] || '').trim() : goalText
        if (goalFromDetail && !snippet.includes(goalFromDetail)) lines.push('   目标：' + goalFromDetail.slice(0, 200))
        if (h.bestCheckpoint) {
          const bc = h.bestCheckpoint
          const foldRefine = h.foldGroupRefine || (h.item && h.item.foldGroupRefine) || (h.item && h.item.foldGroup === true && bc.checkpointIndex != null ? { checkpointIndex: bc.checkpointIndex, bestCheckpointIndex: bc.checkpointIndex, eventId: bc.eventId || evIdBare, expandInstruction: (h.item.expandInstruction || ('memory_recall(expand="' + evIdBare + '", checkpointIndex=' + bc.checkpointIndex + ')')) } : null)
          const snippetCap = foldRefine ? (format === 'full' ? 1200 : 260) : 260
          const cpSnippet = String(bc.displayText || bc.embedText || '').replace(/\[([^\]]{1,8})\]\s*[:：]?\s*/g, '$1：').replace(/\s+/g, ' ').trim().slice(0, snippetCap)
          lines.push('   命中相关检查点 #' + (bc.checkpointIndex == null ? '?' : bc.checkpointIndex) + '：' + cpSnippet)
          if (foldRefine && bc.checkpointIndex != null) {
            const fEvId = foldRefine.eventId || evIdBare
            lines.push('   折叠组内原检查点定位：bestCheckpointIndex=' + foldRefine.bestCheckpointIndex + '，checkpointIndex=' + bc.checkpointIndex + '（下钻读原文：expand="' + fEvId + '", checkpointIndex=' + bc.checkpointIndex + '）')
            drilldownReminders.push('事件「' + (title || evIdBare).slice(0, 30) + '」命中折叠区间，组内精确定位到原检查点：expand="' + fEvId + '", checkpointIndex=' + bc.checkpointIndex + ' 直接读取未删改原文。')
          } else {
            drilldownReminders.push('事件「' + (title || evIdBare).slice(0, 30) + '」若需核对完整记录或当时原话：expand="' + evIdBare + '", checkpointIndex=' + bc.checkpointIndex + '（有坐标可加 withOrigin=true）；或 match="quote" 查原话出处。')
          }
        } else {
          drilldownReminders.push('事件（expand="' + evIdBare + '"）当前展示的是概览摘要；若涉及具体参数、命令或过程细节，请先展开检查点目录再下钻。')
        }
      } else {
        const isMem = /^mem_[0-9a-f]{32}$/.test(rawItemId)
        const titleShow = title || String(it.displayText || '').slice(0, 50)
        const idLine = rawItemId.startsWith('ledger-doc:')
          ? ('   [' + rawItemId + ']')
          : ('   [expand: "' + rawItemId + '"]')
        const snippetFull = String(it.displayText || it.embedText || it.lexicalText || '').replace(/\s+/g, ' ').trim().slice(0, format === 'full' ? 1200 : 320)
        const hasRealTitle = title && !snippetFull.startsWith(title.replace(/[.。…]+$/, ''))
        if (hasRealTitle) {
          lines.push((idx + 1) + '. ' + titleShow + statusTag + (it.sourceRef ? '（' + String(it.sourceRef).slice(0, 80) + (it.lineStart && it.lineStart > 0 ? ':L' + it.lineStart : '') + '）' : '') + '\n' + idLine)
          if (snippetFull) lines.push('   ' + snippetFull)
        } else {
          lines.push((idx + 1) + '. ' + (snippetFull || rawItemId) + statusTag + (it.sourceRef ? '（' + String(it.sourceRef).slice(0, 80) + (it.lineStart && it.lineStart > 0 ? ':L' + it.lineStart : '') + '）' : '') + '\n' + idLine)
        }
        if (!isMem && (it.lexicalText || '').length > snippetFull.length + 40) {
          drilldownReminders.push('部分无锚点段落只展示了摘录，可用对应 [expand: "..."] ID 调 memory_recall 读取完整段落（或用 match="quote" 定位原话）。')
        }
      }
      if ((h.status === 'superseded' || h.status === 'retracted') || it.status === 'superseded' || it.status === 'retracted') {
        const st = h.status === 'superseded' || it.status === 'superseded' ? 'superseded' : 'retracted'
        lines.push('   ⚠ 此条记忆已标记为「' + (st === 'superseded' ? '已过时' : '已撤回') + '」，请勿当作当前有效结论执行。')
      }
    })
  }

  if (drilldownReminders.length) {
    lines.push('', '[按需下探提醒] 若下面信息不足以支撑确切结论（涉及具体命令/参数/决定/用户原话），请先下钻再回答，不要泛泛而谈：')
    for (const r of drilldownReminders.slice(0, 4)) lines.push('- ' + r)
    lines.push('- 若记忆层只有模糊线索或需要用户当时的原话：可调用 memory_recall(query="<连续原话>", match="quote") 或显式 memory_recall(scope="sessions", query="<关键词>") 查原始会话。')
  }
  return lines.join('\n')
}

function statusLabelCn(st) {
  return ({ closed: '已完成', paused: '已暂停', active: '进行中', superseded: '已过时', retracted: '已撤回' })[st] || String(st)
}
