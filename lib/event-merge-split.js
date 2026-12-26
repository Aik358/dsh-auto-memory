/**
 * event-merge-split.js —— 事件合并 / 拆分安全事务纯计划模块。
 *
 * 纯函数、零 IO：绝不读写磁盘文件，绝不修改入参 proposal / store / opts，
 * 所有返回的 store 与事件/检查点均为新建深拷贝。
 *
 * 核心纪律：
 *  1) 状态只认 active / paused / closed，绝不写 archived，绝不产生 memberLedgers / archivedAt 等非法顶层键；
 *  2) 检查点 append-only：源事件原有 checkpoints 全部保留不删；
 *     merge 将源检查点深拷贝追加到 target（idemKey 确定性、checkpointId 确定性重派防撞），
 *     非 closed 源 close 收口并指向 target；已 closed 源保留 closed、保留原 outcome 并补充归并去向；
 *     split 按 checkpointIndices 把源检查点深拷贝分配到各新子事件（守恒：不重不漏不越界），
 *     原 source 保留全部原检查点并 close 收口、outcome 列出全部新子事件 id；
 *  3) 幂等：重放同一 operationId 命中完整完成标记时返回 noop:true，nextStore 为原 store 深拷贝，
 *     不重复追加检查点、不重复新建事件、不二次 close；部分/不完整重放痕迹则 fail-closed 拒绝；
 *  4) 落盘前强校验：对本次所有 touched/created 事件（先只补缺升级 v1 缺省字段）逐个跑 validateEventPre(ev)，
 *     任一 bad 非空或本次新增 archived ⇒ schema-validation-failed，绝不返回 nextStore。
 *     未触碰的存量事件原样深拷贝保留（与 event-store.js #535 隔离存量坏事件语义一致）。
 */

import { createHash } from 'node:crypto'
import { emptyEventPre, validateEventPre, upgradeLegacyEventFieldsPre } from './event-store.js'

const MERGE_FIELDS = Object.freeze(['operationId', 'action', 'targetEventId', 'sourceEventIds', 'reason'])
const SPLIT_FIELDS = Object.freeze(['operationId', 'action', 'sourceEventId', 'newEvents'])
const NEW_EVENT_FIELDS = Object.freeze(['name', 'summary', 'checkpointIndices', 'sections'])
const SECTION_KEYS = Object.freeze(['goal', 'doing', 'deadend', 'next'])
const OPERATION_ID_RE = /^[A-Za-z0-9_-]{4,80}$/
const CKPT_ID_RE = /^ckpt_[0-9a-f]{16}$/

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** 递归深拷贝为普通可写对象/数组（兼容深冻结入参；undefined 属性省略）。 */
function deepClone(v) {
  if (v === null || typeof v !== 'object') return v === undefined ? null : v
  if (Array.isArray(v)) return v.map(deepClone)
  const out = {}
  for (const k of Object.keys(v)) {
    if (v[k] !== undefined) out[k] = deepClone(v[k])
  }
  return out
}

function invalid(code, error) {
  return { ok: false, code, error, noop: true, errors: [error] }
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

/** Stable JSON for proposal binding: object key order is irrelevant; array order remains meaningful. */
function stableJson(v) {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']'
  if (isPlainObject(v)) {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort()
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}'
  }
  const encoded = JSON.stringify(v)
  return encoded === undefined ? 'null' : encoded
}

function proposalDigest(proposal) { return sha256Hex(stableJson(proposal)) }

function hasOperationMarker(store, operationId) {
  const mergePrefix = 'merge:' + operationId + ':'
  const splitPrefix = 'split:' + operationId + ':'
  const mergeToken = '[merge:' + operationId + ':'
  const splitToken = '[split:' + operationId + ':'
  return store.events.some((ev) => {
    if (!ev || typeof ev !== 'object') return false
    if ((typeof ev.rationale === 'string' && (ev.rationale.includes(mergeToken) || ev.rationale.includes(splitToken))) ||
        (typeof ev.outcome === 'string' && (ev.outcome.includes(mergeToken) || ev.outcome.includes(splitToken)))) return true
    return Array.isArray(ev.checkpoints) && ev.checkpoints.some((cp) => {
      const key = cp && cp.idemKey
      return typeof key === 'string' && (key.startsWith(mergePrefix) || key.startsWith(splitPrefix))
    })
  })
}

function allocCheckpointId(seed, usedSet) {
  for (let salt = 0; salt < 10000; salt++) {
    const h = sha256Hex(salt === 0 ? seed : seed + ':salt:' + salt).slice(0, 16)
    const id = 'ckpt_' + h
    if (!usedSet.has(id)) { usedSet.add(id); return id }
  }
  throw new Error('checkpointId 确定性分配冲突耗尽: ' + seed)
}

function allocEventId(operationId, idx, usedSet) {
  const base = operationId + ':' + idx
  for (let salt = 0; salt < 100000; salt++) {
    const id = 'evt_' + sha256Hex(salt === 0 ? base : base + ':salt:' + salt).slice(0, 8)
    if (!usedSet.has(id)) { usedSet.add(id); return id }
  }
  throw new Error('event id 确定性分配冲突耗尽: ' + base)
}

/** 源/目标事件原有检查点形状前置检查（防止 null/标量元素进入复制循环抛未捕获 TypeError）。 */
function findInvalidCheckpointIndex(cps) {
  if (!Array.isArray(cps)) return -1
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]
    if (!c || typeof c !== 'object' || Array.isArray(c)) return i
    if (c.text !== undefined && typeof c.text !== 'string') return i
  }
  return -1
}

/** 清理复制检查点中的单次 R4 预写事务态字段（避免复制件冒充原事务 op），保留其余溯源字段。 */
function sanitizeCopiedCheckpoint(cp, fallbackNow) {
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return null
  const out = deepClone(cp)
  for (const k of ['opId', 'phase', 'operationDigest', 'payloadDigest']) delete out[k]
  if (typeof out.at !== 'number' || !Number.isFinite(out.at)) out.at = fallbackNow
  if (out.kind === undefined || out.kind === null) out.kind = 'log'
  if (typeof out.text !== 'string') out.text = out.text == null ? '' : String(out.text)
  return out
}

function normalizeSections(base, override) {
  const out = { goal: '', doing: '', deadend: '', next: '' }
  for (const src of [base, override]) {
    if (!isPlainObject(src)) continue
    for (const k of SECTION_KEYS) if (typeof src[k] === 'string') out[k] = String(src[k])
  }
  return out
}

function mergeRationale(prev, token) {
  const cur = typeof prev === 'string' ? prev : ''
  if (cur.includes(token)) return cur.slice(0, 600)
  const sep = cur ? ' | ' : ''
  const keep = Math.max(0, 600 - token.length - sep.length)
  return (cur.slice(0, keep) + sep + token).slice(0, 600)
}

function indexStore(store) {
  const byId = new Map()
  for (const ev of store.events) if (ev && typeof ev === 'object' && typeof ev.id === 'string' && !byId.has(ev.id)) byId.set(ev.id, ev)
  return byId
}

/**
 * 纯校验合并/拆分提案（零副作用、不变异入参）。
 * @param {object} proposal
 * @param {object} store
 * @param {object} [opts]
 * @returns {{ok: boolean, noop: boolean, code: string, error: string, errors: string[]}}
 */
export function validateMergeSplitProposalPre(proposal, store, opts = {}) {
  if (!store || typeof store !== 'object' || !Array.isArray(store.events)) {
    return invalid('invalid-store', 'store 结构非法：必须是包含 events 数组的对象')
  }
  if (!isPlainObject(proposal)) return invalid('invalid-proposal', 'proposal 必须是普通对象')
  const action = proposal.action
  if (action !== 'merge' && action !== 'split') {
    return invalid('invalid-action', 'action 必须是 merge 或 split，收到 ' + JSON.stringify(action))
  }
  const opId = proposal.operationId
  if (typeof opId !== 'string' || !OPERATION_ID_RE.test(opId)) {
    return invalid('invalid-operation-id', 'operationId 必须匹配 ^[A-Za-z0-9_-]{4,80}$，收到 ' + JSON.stringify(opId))
  }
  const fields = action === 'merge' ? MERGE_FIELDS : SPLIT_FIELDS
  for (const k of Object.keys(proposal)) {
    if (!fields.includes(k)) return invalid('unknown-proposal-field', 'proposal 含未知字段 "' + k + '"')
  }
  if (action === 'merge' && proposal.reason !== undefined && typeof proposal.reason !== 'string') {
    return invalid('invalid-reason', 'reason 若提供必须是字符串')
  }
  const byId = indexStore(store)

  if (action === 'merge') {
    const targetId = proposal.targetEventId
    if (typeof targetId !== 'string' || !targetId.trim()) return invalid('invalid-target-event-id', 'targetEventId 必须是非空字符串')
    const srcIds = proposal.sourceEventIds
    if (!Array.isArray(srcIds) || srcIds.length < 1) return invalid('invalid-source-event-ids', 'sourceEventIds 必须是至少含 1 个元素的数组')
    const seen = new Set()
    for (const sid of srcIds) {
      if (typeof sid !== 'string' || !sid.trim()) return invalid('invalid-source-event-ids', 'sourceEventIds 每项必须是非空字符串')
      if (sid === targetId) return invalid('source-equals-target', 'sourceEventIds 不能包含 targetEventId（' + targetId + '）')
      if (seen.has(sid)) return invalid('duplicate-source-event-id', 'sourceEventIds 内存在重复源事件 ' + sid)
      seen.add(sid)
    }
    const target = byId.get(targetId)
    if (!target) return invalid('target-not-found', '合并目标事件不存在：' + targetId)

    const digest = proposalDigest(proposal)
    const token = '[merge:' + opId + ':' + digest + ']'
    const sourceEvents = srcIds.map((sid) => byId.get(sid))
    // 幂等真源只取 append-only 检查点凭证（源侧 marker idemKey + sourceRef 精确绑定提案 digest 与 targetId；
    // 目标侧逐条 merge: 复制检查点的确定性 idemKey），不依赖可截断/可后续编辑的 rationale 或 outcome 文本，也不额外占用目标检查点条数。
    const targetKeys = new Set(Array.isArray(target.checkpoints) ? target.checkpoints.filter((c) => c && typeof c === 'object').map((c) => c.idemKey).filter(Boolean) : [])
    let sourceMarkersComplete = sourceEvents.every((src) => {
      if (!src || src.status !== 'closed' || !Array.isArray(src.checkpoints)) return false
      const idx = srcIds.indexOf(src.id)
      if (idx === -1) return false
      const sid = srcIds[idx]
      const markerKey = 'merge:' + opId + ':source:' + sid + ':' + digest
      return src.checkpoints.some((c) => c && c.idemKey === markerKey && c.sourceRef === 'merge-target:' + targetId + ':' + digest)
    })
    let copiesComplete = sourceMarkersComplete
    if (copiesComplete) {
      for (let i = 0; i < sourceEvents.length && copiesComplete; i++) {
        const src = sourceEvents[i]
        const cps = Array.isArray(src.checkpoints) ? src.checkpoints : []
        for (let idx = 0; idx < cps.length; idx++) {
          const cp = cps[idx]
          if (!cp || typeof cp !== 'object') { copiesComplete = false; break }
          if (cp.idemKey === 'merge:' + opId + ':source:' + src.id + ':' + digest) continue
          if (!targetKeys.has('merge:' + opId + ':' + src.id + ':' + idx)) { copiesComplete = false; break }
        }
      }
    }
    // 重放时目标事件后续可能已被正常 close（属合法生命周期推进），只要目标仍存在即认可幂等完成。
    if (sourceMarkersComplete && copiesComplete && (target.status === 'active' || target.status === 'paused' || target.status === 'closed')) {
      return { ok: true, noop: true, code: 'ok', error: '', errors: [] }
    }
    if (hasOperationMarker(store, opId)) {
      return invalid('operation-replay-incomplete', 'operationId=' + opId + ' 已有写入标记，但本次提案摘要/目标/来源检查点未与原操作完整匹配，拒绝盲目重放')
    }

    if (target.status !== 'active' && target.status !== 'paused') {
      return invalid('target-status-invalid', '合并目标事件 ' + targetId + ' 的 status=' + JSON.stringify(target.status) + ' 不合法（仅允许 active 或 paused，closed/archived 不可作为目标）')
    }
    if (findInvalidCheckpointIndex(target.checkpoints) !== -1) {
      return invalid('target-checkpoint-invalid', '合并目标事件 ' + targetId + ' 含非对象或非法结构的历史检查点（索引 ' + findInvalidCheckpointIndex(target.checkpoints) + '），拒绝合并以免崩溃')
    }
    for (const sid of srcIds) {
      const src = byId.get(sid)
      if (!src) return invalid('source-not-found', '合并源事件不存在：' + sid)
      if (src.status !== 'active' && src.status !== 'paused' && src.status !== 'closed') {
        return invalid('source-status-invalid', '合并源事件 ' + sid + ' 的 status=' + JSON.stringify(src.status) + ' 不合法（仅允许 active/paused/closed）')
      }
      const badIdx = findInvalidCheckpointIndex(src.checkpoints)
      if (badIdx !== -1) {
        return invalid('source-checkpoint-invalid', '合并源事件 ' + sid + ' 含非对象或非法结构的历史检查点（索引 ' + badIdx + '），拒绝合并以免崩溃')
      }
    }
    return { ok: true, noop: false, code: 'ok', error: '', errors: [] }
  }

  // action === 'split'
  const srcId = proposal.sourceEventId
  if (typeof srcId !== 'string' || !srcId.trim()) return invalid('invalid-source-event-id', 'sourceEventId 必须是非空字符串')
  const src = byId.get(srcId)
  if (!src) return invalid('source-not-found', '拆分源事件不存在：' + srcId)

  const newEvents = proposal.newEvents
  if (!Array.isArray(newEvents) || newEvents.length < 2) return invalid('invalid-new-events-count', 'newEvents 至少需要 2 项（重放也必须提供原提案以核验幂等摘要）')
  const maxNew = Number.isInteger(opts && opts.maxNewEvents) && opts.maxNewEvents >= 2 ? Math.min(50, opts.maxNewEvents) : 50
  if (newEvents.length > maxNew) return invalid('invalid-new-events-count', 'newEvents 数量 ' + newEvents.length + ' 超过上限 ' + maxNew)
  const digest = proposalDigest(proposal)
  const splitToken = '[split:' + opId + ':' + digest + ']'
  const srcMarkerKey = 'split:' + opId + ':source:' + srcId + ':' + digest
  const sourceMarker = Array.isArray(src.checkpoints) && src.checkpoints.find((c) => c && c.idemKey === srcMarkerKey)
  if (hasOperationMarker(store, opId)) {
    if (!sourceMarker || src.status !== 'closed') {
      return invalid('operation-replay-incomplete', 'operationId=' + opId + ' 已有写入标记，但本次 split 提案摘要未匹配原操作，拒绝盲目重放')
    }
    let childIds = []
    let complete = false
    let orphaned = false
    // 子事件 id 列表与提案摘要绑定在 append-only 的 sourceMarker.sourceRef 上（rationale/outcome 后续可被正常编辑，不作为幂等真源）。
    const mRef = typeof (sourceMarker && sourceMarker.sourceRef) === 'string'
      ? sourceMarker.sourceRef.match(/^split-children:((?:evt_[0-9a-f]{8},?)+):([0-9a-f]{64})$/)
      : null
    if (mRef && mRef[2] === digest) {
      childIds = mRef[1].split(',')
      complete = childIds.length === newEvents.length
      const byIdAll = indexStore(store)
      for (let j = 0; j < newEvents.length; j++) {
        const cid = childIds[j]
        const child = byIdAll.get(cid)
        if (!child || child.id === srcId) { complete = false; orphaned = true; continue }
        if (!isPlainObject(newEvents[j]) || !Array.isArray(newEvents[j].checkpointIndices) || newEvents[j].checkpointIndices.length === 0) { complete = false; continue }
        if (!Array.isArray(child.checkpoints) || newEvents[j].checkpointIndices.some((idx) => !Number.isInteger(idx) || idx < 0 || !child.checkpoints.some((cp) => cp && cp.idemKey === 'split:' + opId + ':' + srcId + ':' + idx))) complete = false
      }
    }
    if (complete) return { ok: true, noop: true, code: 'ok', error: '', errors: [] }
    return invalid(orphaned ? 'operation-replay-orphan' : 'operation-replay-incomplete', 'operationId=' + opId + ' 已有写入标记，但本次 split 提案摘要/子事件映射未完整匹配，拒绝盲目重放')
  }

  if (src.status !== 'active' && src.status !== 'paused') {
    return invalid('source-status-invalid', '拆分源事件 ' + srcId + ' 的 status=' + JSON.stringify(src.status) + ' 不合法（仅允许 active 或 paused，已 closed 不能再 split）')
  }
  if (!Array.isArray(src.checkpoints) || src.checkpoints.length === 0) {
    return invalid('empty-source-checkpoints', '拆分源事件 ' + srcId + ' 的 checkpoints 为空，无可拆分检查点')
  }
  const badSplitCpIdx = findInvalidCheckpointIndex(src.checkpoints)
  if (badSplitCpIdx !== -1) {
    return invalid('source-checkpoint-invalid', '拆分源事件 ' + srcId + ' 含非对象或非法结构的历史检查点（索引 ' + badSplitCpIdx + '），拒绝拆分以免崩溃')
  }
  const n = src.checkpoints.length

  const allIndices = []
  for (let j = 0; j < newEvents.length; j++) {
    const item = newEvents[j]
    if (!isPlainObject(item)) return invalid('invalid-new-event-item', 'newEvents[' + j + '] 必须是普通对象')
    for (const k of Object.keys(item)) {
      if (!NEW_EVENT_FIELDS.includes(k)) return invalid('unknown-new-event-field', 'newEvents[' + j + '] 含未知字段 "' + k + '"')
    }
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 80) {
      return invalid('invalid-new-event-name', 'newEvents[' + j + '].name 必须 trim 后非空且不超过 80 字')
    }
    if (item.summary !== undefined && (typeof item.summary !== 'string' || item.summary.length > 400)) {
      return invalid('invalid-new-event-summary', 'newEvents[' + j + '].summary 若提供必须是长度不超过 400 字的字符串')
    }
    const idxs = item.checkpointIndices
    if (!Array.isArray(idxs) || idxs.length === 0) return invalid('empty-checkpoint-indices', 'newEvents[' + j + '].checkpointIndices 必须是非空整数数组（每个新子事件至少分到 1 条检查点）')
    for (const x of idxs) {
      if (!Number.isInteger(x) || x < 0 || x >= n) {
        return invalid('checkpoint-index-out-of-range', 'newEvents[' + j + '].checkpointIndices 含非法或越界索引 ' + JSON.stringify(x) + '（合法范围 0..' + (n - 1) + '）')
      }
      allIndices.push(x)
    }
    if (item.sections !== undefined) {
      if (!isPlainObject(item.sections)) return invalid('invalid-sections', 'newEvents[' + j + '].sections 必须是普通对象')
      for (const sk of Object.keys(item.sections)) {
        if (!SECTION_KEYS.includes(sk)) return invalid('invalid-sections', 'newEvents[' + j + '].sections 含非法字段 "' + sk + '"')
      }
      for (const sk of SECTION_KEYS) {
        if (item.sections[sk] !== undefined && typeof item.sections[sk] !== 'string') return invalid('invalid-sections', 'newEvents[' + j + '].sections.' + sk + ' 必须是字符串')
      }
    }
  }
  const uniqueSet = new Set(allIndices)
  if (uniqueSet.size !== allIndices.length) return invalid('duplicate-checkpoint-index', 'checkpointIndices 拼合后存在重复索引（总数 ' + allIndices.length + '，去重后 ' + uniqueSet.size + '）')
  if (allIndices.length !== n || uniqueSet.size !== n) {
    return invalid('checkpoint-index-not-conserved', 'checkpointIndices 拼合后必须不重不漏覆盖 0..' + (n - 1) + '（当前覆盖 ' + uniqueSet.size + '/' + n + ' 项）')
  }
  return { ok: true, noop: false, code: 'ok', error: '', errors: [] }
}

/**
 * 纯计划 merge/split 执行事务（不读不写磁盘、不变异入参、深拷贝返回 nextStore）。
 * @param {object} proposal
 * @param {object} store
 * @param {{now?: number, maxNewEvents?: number}} [opts]
 * @returns {object}
 */
export function planMergeSplitExecutionPre(proposal, store, opts = {}) {
  const v = validateMergeSplitProposalPre(proposal, store, opts)
  if (!v.ok) return { ok: false, code: v.code, error: v.error, noop: true }

  const nextStore = deepClone(store)
  const nowRaw = opts && Number(opts.now)
  const now = Number.isFinite(nowRaw) && nowRaw > 0 ? Math.floor(nowRaw) : Date.now()
  const findEv = (id) => nextStore.events.find((e) => e && e.id === id)

  if (v.noop) {
    return { ok: true, noop: true, nextStore, changes: ['幂等重放 noop：operationId=' + proposal.operationId + ' 已完成过，本次零写入'], affectedIds: [] }
  }

  const opId = proposal.operationId
  const digest = proposalDigest(proposal)
  const changes = []
  const touchedIds = new Set()
  const createdIds = new Set()
  const affectedIds = []
  const pushAffected = (id) => { if (!affectedIds.includes(id)) affectedIds.push(id) }

  if (proposal.action === 'merge') {
    const target = findEv(proposal.targetEventId)
    upgradeLegacyEventFieldsPre(target)
    const srcIds = proposal.sourceEventIds.slice()
    const token = '[merge:' + opId + ':' + digest + ']'
    for (const srcId of srcIds) {
      const src = findEv(srcId)
      const orig = (store.events || []).find((e) => e && e.id === srcId)
      upgradeLegacyEventFieldsPre(src)
      const wasClosed = orig && orig.status === 'closed'
      const srcCps = Array.isArray(src.checkpoints) ? src.checkpoints : []
      const existingKeys = new Set(target.checkpoints.map((c) => c && c.idemKey).filter(Boolean))
      const usedCkptIds = new Set(target.checkpoints.map((c) => c && c.checkpointId).filter(Boolean))
      let added = 0
      for (let idx = 0; idx < srcCps.length; idx++) {
        const idemKey = 'merge:' + opId + ':' + srcId + ':' + idx
        if (existingKeys.has(idemKey)) continue
        const copied = sanitizeCopiedCheckpoint(srcCps[idx], now)
        copied.idemKey = idemKey
        copied.checkpointId = allocCheckpointId(idemKey, usedCkptIds)
        copied.sourceRef = (typeof copied.sourceRef === 'string' && copied.sourceRef ? copied.sourceRef + ' | ' : '') + 'merge-from:' + srcId + '#' + idx
        target.checkpoints.push(copied)
        existingKeys.add(idemKey)
        added++
      }
      target.rationale = mergeRationale(target.rationale, token)
      const srcMarkerKey = 'merge:' + opId + ':source:' + srcId + ':' + digest
      if (!src.checkpoints.some((c) => c && c.idemKey === srcMarkerKey)) {
        src.checkpoints.push({
          at: now,
          kind: 'merge',
          text: '本事件已归并至目标事件 ' + target.id + '（' + token + '），原有检查点全部保留未删除。',
          idemKey: srcMarkerKey,
          sourceRef: 'merge-target:' + target.id + ':' + digest,
        })
      }
      if (!wasClosed) {
        src.status = 'closed'
        src.outcome = ('已合并入事件 ' + target.id + '（' + token + '）' + (proposal.reason ? '；归并理由：' + proposal.reason.trim().slice(0, 120) : '')).slice(0, 1000)
        src.pausedReason = null
      } else {
        const curOutcome = typeof src.outcome === 'string' && src.outcome.trim() ? src.outcome : (src.name || src.id)
        src.outcome = (curOutcome.includes(token) ? curOutcome : curOutcome + '；已归并至事件 ' + target.id + ' ' + token).slice(0, 2000)
      }
      if (now > (Number(src.endMs) || 0)) src.endMs = now
      src.updatedAt = now
      touchedIds.add(src.id)
      pushAffected(srcId)
      changes.push(wasClosed
        ? 'merge: 已 closed 源事件 ' + srcId + ' 保留 closed 与原检查点，补充归并至 ' + target.id + ' 说明（复制 ' + added + ' 条）'
        : 'merge: 源事件 ' + srcId + ' 复制 ' + added + ' 条检查点入目标，原检查点全部保留并 close 收口指向 ' + target.id)
    }
    const tAts = target.checkpoints.map((c) => Number(c && c.at) || 0).filter((x) => x > 0)
    if (tAts.length) {
      const lo = Math.min.apply(null, tAts), hi = Math.max.apply(null, tAts)
      if (!(target.startMs > 0) || lo < target.startMs) target.startMs = lo
      if (!(target.endMs > 0) || hi > target.endMs) target.endMs = hi
    }
    if (now > (Number(target.endMs) || 0)) target.endMs = now
    target.updatedAt = now
    touchedIds.add(target.id)
    pushAffected(target.id)
  } else {
    const src = findEv(proposal.sourceEventId)
    upgradeLegacyEventFieldsPre(src)
    const origCpCount = src.checkpoints.length
    const usedEventIds = new Set(nextStore.events.map((e) => e && e.id).filter(Boolean))
    const newChildIds = []
    for (let j = 0; j < proposal.newEvents.length; j++) {
      const item = proposal.newEvents[j]
      const childId = allocEventId(opId, j, usedEventIds)
      const rawSummary = typeof item.summary === 'string' ? item.summary.trim() : String(src.summary || '').trim()
      const summary = (rawSummary || ('拆分自 ' + src.name)).slice(0, 400)
      const child = emptyEventPre(item.name.trim(), { id: childId, now, summary })
      child.status = 'active'
      child.pausedReason = null
      child.outcome = null
      child.rationale = ('拆分自事件 ' + src.id + ' [split:' + opId + ':' + digest + ':child:' + j + ']').slice(0, 600)
      child.sections = normalizeSections(src.sections, item.sections)
      child.members = Array.isArray(src.members) ? src.members.filter((m) => typeof m === 'string').slice(0, 500) : []
      if (src.skills && typeof src.skills === 'object' && !Array.isArray(src.skills)) child.skills = deepClone(src.skills)
      child.ordinal = Number.isFinite(src.ordinal) ? src.ordinal : 0

      const usedCkptIds = new Set()
      const ats = []
      for (const idx of item.checkpointIndices) {
        const cc = sanitizeCopiedCheckpoint(src.checkpoints[idx], now)
        cc.idemKey = 'split:' + opId + ':' + src.id + ':' + idx
        if (typeof cc.checkpointId !== 'string' || !CKPT_ID_RE.test(cc.checkpointId) || usedCkptIds.has(cc.checkpointId)) {
          cc.checkpointId = allocCheckpointId(cc.idemKey + ':child:' + j, usedCkptIds)
        } else {
          usedCkptIds.add(cc.checkpointId)
        }
        cc.sourceRef = (typeof cc.sourceRef === 'string' && cc.sourceRef ? cc.sourceRef + ' | ' : '') + 'split-from:' + src.id + '#' + idx
        child.checkpoints.push(cc)
        if (Number.isFinite(cc.at) && cc.at > 0) ats.push(cc.at)
      }
      if (ats.length) {
        child.startMs = Math.min.apply(null, ats)
        child.endMs = Math.max.apply(null, ats)
      }
      child.createdAt = now
      child.updatedAt = now
      nextStore.events.push(child)
      createdIds.add(childId)
      newChildIds.push(childId)
      changes.push('split: 新建子事件 ' + childId + '（' + child.name + '），分配 ' + item.checkpointIndices.length + ' 条检查点，通过 26 字段契约')
    }

    const splitToken = '[split:' + opId + ':' + digest + ']'
    const srcMarkerKey = 'split:' + opId + ':source:' + src.id + ':' + digest
    if (!src.checkpoints.some((c) => c && c.idemKey === srcMarkerKey)) {
      src.checkpoints.push({
        at: now,
        kind: 'split',
        text: '本事件已拆分为 ' + newChildIds.length + ' 个新事件：' + newChildIds.join(', ') + '（' + splitToken + '），原有检查点全部保留未删除。',
        idemKey: srcMarkerKey,
        sourceRef: 'split-children:' + newChildIds.join(',') + ':' + digest,
      })
    }
    src.status = 'closed'
    src.outcome = ('已拆分为事件：' + newChildIds.join(', ') + ' ' + splitToken).slice(0, 4000)
    src.pausedReason = null
    if (now > (Number(src.endMs) || 0)) src.endMs = now
    src.updatedAt = now
    touchedIds.add(src.id)
    pushAffected(src.id)
    for (const cid of newChildIds) pushAffected(cid)
    changes.unshift('split: 源事件 ' + src.id + ' 原有 ' + origCpCount + ' 条检查点全部保留不删，追加拆分去向说明后 close 收口')
  }

  nextStore.updatedAt = now

  // 落盘前强校验：本次所有 touched/created 事件逐个 validateEventPre（先只补缺升级 v1 缺省字段）。
  const badDetails = []
  const allTouched = new Set([...touchedIds, ...createdIds])
  for (const ev of nextStore.events) {
    if (!ev || !allTouched.has(ev.id)) continue
    upgradeLegacyEventFieldsPre(ev)
    const bad = validateEventPre(ev)
    if (ev.status === 'archived') bad.push('forbidden-status-archived')
    if (bad.length) badDetails.push(ev.id + ': ' + bad.join(','))
  }
  const archivedBefore = (Array.isArray(store.events) ? store.events : []).filter((e) => e && e.status === 'archived').length
  const archivedAfter = nextStore.events.filter((e) => e && e.status === 'archived').length
  if (archivedAfter > archivedBefore) badDetails.push('本次新增了 archived 状态事件（禁止）')
  if (badDetails.length) {
    return { ok: false, code: 'schema-validation-failed', error: 'merge/split 计划落盘前 schema 强校验失败：' + badDetails.join('；'), noop: true, bad: badDetails }
  }

  return { ok: true, noop: false, nextStore, changes, affectedIds }
}
