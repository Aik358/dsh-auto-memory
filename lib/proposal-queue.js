/**
 * proposal-queue.js —— P1 用户级长期建议/规则提案审批队列（替代 PENDING-USER-MEMORY.md 死信箱）。
 *
 * 存储：由调用方显式注入绝对路径 queuePath（模块自身绝不猜测或硬编码用户主目录/C 盘路径）。
 * 写入方式：同目录 tmp + rename 原子替换；变更操作走「进程内同路径串行链 + 跨进程 lock 文件」保护读改写。
 *
 * 权限铁律（防模型自批）：
 *  - submitProposalPre 是模型/自动链路唯一写入入口：永远只创建或维持 pending，绝不写目标记忆文件，
 *    参数里的 status / approve / approvedAt 等字段一律忽略；
 *  - 只有外部显式调用 approveProposalPre / rejectProposalPre 才能改变 pending 状态；
 *  - approveProposalPre 先调用注入的 writeTargetFn(proposal) 真实写目标并确认成功（不抛错且返回 ok !== false），
 *    才把队列状态原子改为 approved；写目标失败则队列保持 pending 且队列文件字节不变（绝无假成功）；
 *  - 已 approved 的幂等重试绝不重复调用 writeTargetFn，并校验上次写入回执 appliedReceipt 存在。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const QUEUE_SCHEMA_PRE = 'proposal-queue-v1'
const DAY_MS_PRE = 86400000
const REJECT_COOLDOWN_DAYS_PRE = 30
const DEFAULT_REJECT_COOLDOWN_MS_PRE = REJECT_COOLDOWN_DAYS_PRE * DAY_MS_PRE
const TARGET_WHITELIST_PRE = Object.freeze(['user_rule', 'project_note', 'user_preference'])
const TARGET_ALIASES_PRE = Object.freeze({
  user_rule: 'user_rule',
  user_rule_candidate: 'user_rule',
  rule: 'user_rule',
  project_note: 'project_note',
  note: 'project_note',
  user_preference: 'user_preference',
  preference: 'user_preference',
})

const LOCK_STALE_MS_PRE = 60000
const LOCK_TIMEOUT_MS_PRE = 8000
let tmpSeqPre = 0

// 进程内按 queuePath 串行化写操作，避免同进程并发覆盖；跨进程由 <queuePath>.lock 互斥。
const chainsPre = new Map()
function enqueuePre(queuePath, fn) {
  const key = path.resolve(String(queuePath))
  const prev = chainsPre.get(key) || Promise.resolve()
  const runNext = prev.then(fn, fn)
  const tail = runNext.then(() => undefined, () => undefined)
  chainsPre.set(key, tail)
  return runNext.finally(() => {
    if (chainsPre.get(key) === tail) chainsPre.delete(key)
  })
}

const sleepPre = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sleepTinySyncPre(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch (_) {}
}

function isAbsPathPre(p) {
  return typeof p === 'string' && p.trim().length > 0 && path.isAbsolute(p)
}

function assertQueuePathPre(queuePath) {
  if (!isAbsPathPre(queuePath)) {
    throw new Error('proposal-queue: queuePath 必须是调用方显式注入的绝对路径，收到 ' + String(queuePath))
  }
  return path.resolve(queuePath)
}

async function acquireLockPre(lockPath, timeoutMs = LOCK_TIMEOUT_MS_PRE) {
  const deadline = Date.now() + timeoutMs
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  while (true) {
    let fd = null
    try {
      fd = fs.openSync(lockPath, 'wx')
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })) } catch (_) {}
      try { fs.closeSync(fd) } catch (_) {}
      let released = false
      return () => {
        if (released) return
        released = true
        try { fs.unlinkSync(lockPath) } catch (_) {}
      }
    } catch (e) {
      if (fd !== null) { try { fs.closeSync(fd) } catch (_) {} }
      if (!e || e.code !== 'EEXIST') throw e
      let stale = false
      try {
        const st = fs.statSync(lockPath)
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS_PRE) stale = true
      } catch (_) { continue }
      if (stale) {
        try { fs.unlinkSync(lockPath); continue } catch (_) {}
      }
      if (Date.now() >= deadline) {
        const err = new Error('proposal-queue: lock acquire timeout: ' + lockPath)
        err.code = 'proposal-queue-lock-timeout'
        throw err
      }
      await sleepPre(20)
    }
  }
}

function atomicWriteJsonPre(filePath, value) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + (++tmpSeqPre)
  const payload = JSON.stringify(value, null, 2) + '\n'
  try {
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', flag: 'wx' })
    let lastErr = null
    for (let attempt = 0; attempt < 5; attempt++) {
      try { fs.renameSync(tmp, filePath); return } catch (e) {
        lastErr = e
        const code = e && e.code
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e
        sleepTinySyncPre(15 * (attempt + 1))
      }
    }
    throw lastErr
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }) } catch (_) {}
    throw e
  }
}

function normalizeTargetPre(target) {
  if (target === undefined || target === null || String(target).trim() === '') return 'user_rule'
  const key = String(target).trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(TARGET_ALIASES_PRE, key) ? TARGET_ALIASES_PRE[key] : null
}

/** 规范化提案正文：统一换行、折叠连续空白、去首尾列表符号（哈希与判重的稳定身份口径）。 */
function normalizeProposalTextPre(text) {
  if (text === null || text === undefined) return ''
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/<!--\s*dsh-status:[^>]*-->/gi, '')
    .trim()
    .replace(/^[-*+]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function computeProposalIdPre(target, normText) {
  const digest = crypto.createHash('sha256').update(target + '\u0000' + normText, 'utf8').digest('hex')
  return 'prop_' + digest.slice(0, 24)
}

function emptyStorePre(nowMs) {
  return { schema: QUEUE_SCHEMA_PRE, version: 1, updatedAt: nowMs, proposals: [] }
}

function readQueueStorePre(queuePath, nowMs = Date.now()) {
  if (!fs.existsSync(queuePath)) return emptyStorePre(nowMs)
  const raw = fs.readFileSync(queuePath, 'utf8')
  if (!raw || !raw.trim()) return emptyStorePre(nowMs)
  const parsed = JSON.parse(raw)
  const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.proposals) ? parsed.proposals : [])
  const cleanList = list.filter((r) => r && typeof r === 'object' && !Array.isArray(r)).map((r) => ({ ...r }))
  return { schema: QUEUE_SCHEMA_PRE, version: 1, updatedAt: Number(nowMs) || Date.now(), proposals: cleanList }
}

function persistStorePre(queuePath, store, nowMs) {
  store.schema = QUEUE_SCHEMA_PRE
  store.version = 1
  store.updatedAt = nowMs
  atomicWriteJsonPre(queuePath, store)
}

/** 对外结构化视图：显式挑选字段，绝不泄露内部临时字段或携带可变的内部引用。 */
function publicProposalViewPre(rec) {
  if (!rec || typeof rec !== 'object') return null
  const id = rec.proposalId || rec.id
  const out = {
    id,
    proposalId: id,
    target: rec.target,
    text: rec.text,
    reason: typeof rec.reason === 'string' ? rec.reason : '',
    sourceEventId: rec.sourceEventId != null ? String(rec.sourceEventId) : null,
    createdAt: rec.createdAt,
    lastSeenAt: rec.lastSeenAt != null ? rec.lastSeenAt : rec.createdAt,
    seenCount: Number.isFinite(rec.seenCount) ? rec.seenCount : 1,
    status: rec.status,
    originCwd: rec.originCwd != null && String(rec.originCwd).trim() ? String(rec.originCwd) : null,
    originNotesPath: rec.originNotesPath != null && String(rec.originNotesPath).trim() ? String(rec.originNotesPath) : null,
    originLabel: rec.originLabel != null && String(rec.originLabel).trim()
      ? String(rec.originLabel)
      : (rec.originCwd ? path.basename(String(rec.originCwd).replace(/[\\/]+$/, '')) : '未知/历史存量'),
    isLegacyMigration: typeof rec.reason === 'string' && rec.reason.startsWith('迁移自 PENDING-USER-MEMORY.md'),
  }
  if (rec.approvedAt != null) out.approvedAt = rec.approvedAt
  if (rec.rejectedAt != null) {
    out.rejectedAt = rec.rejectedAt
    out.rejectReason = typeof rec.rejectReason === 'string' ? rec.rejectReason : ''
  }
  if (rec.appliedReceipt) out.hasReceipt = true
  return out
}

function parseNowPre(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : Date.now()
}

function isWriteResultSuccessPre(res) {
  // 不抛错且返回 ok!==false 即视为成功（支持无返回值的 async 写入函数 undefined）；
  // 显式返回 false / null 或 { ok:false } 一律视为失败。
  if (res === false || res === null) return false
  if (typeof res === 'object' && res.ok === false) return false
  return true
}

function safeReceiptValuePre(val) {
  try { return JSON.parse(JSON.stringify(val === undefined ? { ok: true } : val)) } catch (_) { return String(val) }
}

function parseSubmitArgsPre(arg1, arg2) {
  if (typeof arg1 === 'string') {
    const rest = (arg2 && typeof arg2 === 'object' && !Array.isArray(arg2)) ? arg2 : { text: arg2 }
    return { ...rest, queuePath: arg1 }
  }
  return (arg1 && typeof arg1 === 'object') ? { ...arg1 } : {}
}

/**
 * 模型/自动链路提交提案候选（永远只创建或更新 pending，绝不写目标记忆文件、绝不接受自批状态）。
 * 支持两种调用形式：
 *   submitProposalPre({ queuePath, text, target, reason, sourceEventId, now, ... })
 *   submitProposalPre(queuePath, { text, target, reason, sourceEventId, now, ... })
 *
 * 幂等规则（身份键 proposalId = sha256(target + 规范化文本)）：
 *  - 同内容已是 pending：不新增行，lastSeenAt=now、seenCount+1（reason/sourceEventId 若新值非空则补齐）；
 *  - 同内容已 approved：不新增行、不改文件，返回原已批准状态 alreadyApproved:true 与提示；
 *  - 同内容已 rejected 且在 30 天冷却期内：不新增行、不复活，返回 suppressedByRejection:true；
 *    超过 30 天冷却期后再次提案：重开该身份记录为 pending（reopenCount+1），保持 proposalId 唯一。
 *  - 参数中的 status='approved' / approve=true 等注入字段一律忽略，提交结果恒为 pending（新建/重开场景）。
 */
export async function submitProposalPre(arg1, arg2) {
  const opts = parseSubmitArgsPre(arg1, arg2)
  const queuePath = assertQueuePathPre(opts.queuePath)
  const target = normalizeTargetPre(opts.target !== undefined ? opts.target : opts.kind)
  if (!target) {
    return { ok: false, code: 'invalid-target', error: 'target 必须是 user_rule / project_note / user_preference 之一，收到 ' + String(opts.target) }
  }
  const normText = normalizeProposalTextPre(opts.text)
  if (!normText) {
    return { ok: false, code: 'empty-text', error: '提案 text 不能为空或全空白' }
  }
  const nowMs = parseNowPre(opts.now)
  const reason = typeof opts.reason === 'string' ? opts.reason.trim() : ''
  const sourceEventId = opts.sourceEventId != null && String(opts.sourceEventId).trim() !== '' ? String(opts.sourceEventId).trim() : null
  const originCwd = opts.originCwd != null && String(opts.originCwd).trim() !== '' ? String(opts.originCwd).trim() : null
  const originWorkspaceKey = opts.originWorkspaceKey != null && String(opts.originWorkspaceKey).trim() !== '' ? String(opts.originWorkspaceKey).trim() : null
  const originNotesPath = opts.originNotesPath != null && String(opts.originNotesPath).trim() !== '' ? String(opts.originNotesPath).trim() : null
  const originLabel = opts.originLabel != null && String(opts.originLabel).trim() !== '' ? String(opts.originLabel).trim() : (originCwd ? path.basename(originCwd.replace(/[\\/]+$/, '')) : null)
  const proposalId = computeProposalIdPre(target, normText)

  return enqueuePre(queuePath, async () => {
    let release = null
    try {
      release = await acquireLockPre(queuePath + '.lock')
      const store = readQueueStorePre(queuePath, nowMs)
      const idx = store.proposals.findIndex((r) => (r.proposalId || r.id) === proposalId)
      if (idx === -1) {
        const rec = {
          proposalId,
          id: proposalId,
          target,
          text: normText,
          reason,
          sourceEventId,
          originCwd,
          originWorkspaceKey,
          originNotesPath,
          originLabel,
          status: 'pending',
          seenCount: 1,
          createdAt: nowMs,
          lastSeenAt: nowMs,
          updatedAt: nowMs,
          approvedAt: null,
          appliedReceipt: null,
          rejectedAt: null,
          rejectReason: '',
          reopenCount: 0,
          history: [{ at: nowMs, action: 'submit', status: 'pending' }],
        }
        store.proposals.push(rec)
        persistStorePre(queuePath, store, nowMs)
        return {
          ok: true, created: true, deduped: false, status: 'pending',
          proposalId, id: proposalId, proposal: publicProposalViewPre(rec),
        }
      }

      const rec = store.proposals[idx]
      const curStatus = rec.status || 'pending'

      if (curStatus === 'approved') {
        // 已批准：绝不新建、不重复触发任何目标写入，明确告知已生效
        return {
          ok: true, created: false, deduped: true, alreadyApproved: true, effective: true,
          code: 'already-approved',
          message: '相同提案此前已批准并写入目标，当前已生效，无需重复提交。',
          status: 'approved', proposalId, id: proposalId, proposal: publicProposalViewPre(rec),
        }
      }

      if (curStatus === 'rejected') {
        const rejectedAt = Number(rec.rejectedAt) || Number(rec.updatedAt) || Number(rec.createdAt) || 0
        // 固定 30 天冷却期，不接受模型提交入参覆盖，防止模型传 cooldownMs=0 绕过拒绝记忆
        const cooldownMs = DEFAULT_REJECT_COOLDOWN_MS_PRE
        if (nowMs - rejectedAt < cooldownMs) {
          return {
            ok: true, created: false, deduped: true, suppressedByRejection: true,
            code: 'recently-rejected',
            message: '相同提案在 30 天拒绝冷却期内，不再重复入库以避免重复打扰用户。',
            status: 'rejected', proposalId, id: proposalId, proposal: publicProposalViewPre(rec),
          }
        }
        // 冷却期已过：重开原记录为 pending（保持 proposalId 唯一）
        rec.status = 'pending'
        rec.text = normText
        if (reason) rec.reason = reason
        if (sourceEventId) rec.sourceEventId = sourceEventId
        if (originCwd && !rec.originCwd) rec.originCwd = originCwd
        if (originWorkspaceKey && !rec.originWorkspaceKey) rec.originWorkspaceKey = originWorkspaceKey
        if (originNotesPath && !rec.originNotesPath) rec.originNotesPath = originNotesPath
        if (originLabel && !rec.originLabel) rec.originLabel = originLabel
        rec.lastSeenAt = nowMs
        rec.updatedAt = nowMs
        rec.seenCount = (Number(rec.seenCount) || 1) + 1
        rec.reopenCount = (Number(rec.reopenCount) || 0) + 1
        rec.rejectedAt = null
        rec.rejectReason = ''
        rec.history = Array.isArray(rec.history) ? rec.history.slice(-19) : []
        rec.history.push({ at: nowMs, action: 'reopen-after-cooldown', status: 'pending' })
        persistStorePre(queuePath, store, nowMs)
        return {
          ok: true, created: false, reopened: true, deduped: false, status: 'pending',
          proposalId, id: proposalId, proposal: publicProposalViewPre(rec),
        }
      }

      // 当前为 pending：更新 lastSeenAt 与 seenCount，不新增重复行，强制保持 pending
      rec.status = 'pending'
      rec.lastSeenAt = nowMs
      rec.updatedAt = nowMs
      rec.seenCount = (Number(rec.seenCount) || 1) + 1
      if (reason && !rec.reason) rec.reason = reason
      if (sourceEventId && !rec.sourceEventId) rec.sourceEventId = sourceEventId
      if (originCwd && !rec.originCwd) rec.originCwd = originCwd
      if (originWorkspaceKey && !rec.originWorkspaceKey) rec.originWorkspaceKey = originWorkspaceKey
      if (originNotesPath && !rec.originNotesPath) rec.originNotesPath = originNotesPath
      if (originLabel && !rec.originLabel) rec.originLabel = originLabel
      rec.history = Array.isArray(rec.history) ? rec.history.slice(-19) : []
      rec.history.push({ at: nowMs, action: 'resubmit-dedup', status: 'pending' })
      persistStorePre(queuePath, store, nowMs)
      return {
        ok: true, created: false, deduped: true, status: 'pending',
        proposalId, id: proposalId, proposal: publicProposalViewPre(rec),
      }
    } catch (e) {
      return { ok: false, code: (e && e.code) || 'queue-write-failed', error: String((e && e.message) || e), proposalId }
    } finally {
      if (release) { try { release() } catch (_) {} }
    }
  })
}

/**
 * 列出结构化提案列表（只读，绝不写盘）。
 * 返回值为数组（每项含 id、proposalId、target、text、reason、sourceEventId、createdAt、lastSeenAt、seenCount、status），
 * 同时非枚举挂载 .items / .proposals 引用与 .total，方便不同调用方取用。
 */
export function listProposalsPre(queuePath, { status = 'pending', target = '', limit = 50 } = {}) {
  const qp = assertQueuePathPre(queuePath)
  const store = readQueueStorePre(qp)
  const wantStatus = status === undefined || status === null || status === '' ? 'pending' : String(status)
  const wantTarget = target == null ? '' : String(target).trim()
  let rows = store.proposals.filter((r) => (wantStatus === 'all' || String(r.status) === wantStatus) && (!wantTarget || String(r.target || '') === wantTarget))
  rows.sort((a, b) => {
    const ta = Number(a.lastSeenAt || a.createdAt) || 0
    const tb = Number(b.lastSeenAt || b.createdAt) || 0
    if (tb !== ta) return tb - ta
    return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
  })
  const totalMatched = rows.length
  const lim = Number.isFinite(Number(limit)) && Number(limit) >= 0 ? Math.floor(Number(limit)) : 50
  const out = rows.slice(0, lim).map(publicProposalViewPre)
  Object.defineProperty(out, 'items', { value: out, enumerable: false })
  Object.defineProperty(out, 'proposals', { value: out, enumerable: false })
  Object.defineProperty(out, 'total', { value: totalMatched, enumerable: false })
  return out
}

/**
 * 人类/外部显式批准提案：先真实写目标（writeTargetFn），成功后才把状态原子改为 approved。
 *  - proposalId 不存在 → { ok:false, code:'proposal-not-found' }
 *  - 已是 approved → 幂等返回 { ok:true, alreadyApproved:true, idempotent:true }（不调 writeTargetFn），并校验上次 appliedReceipt 存在
 *  - 是 rejected → { ok:false, code:'proposal-rejected' }
 *  - pending → 调用 writeTargetFn(proposal)（同步/异步皆可）；只有不抛错且返回 ok!==false 才标 approved；
 *    若抛错或返回 {ok:false} / false / null，队列保持 pending 且文件字节不变，返回 { ok:false, code:'proposal-apply-failed' }。
 */
export async function approveProposalPre({ queuePath, proposalId, writeTargetFn, now } = {}) {
  const qp = assertQueuePathPre(queuePath)
  const pid = String(proposalId == null ? '' : proposalId).trim()
  if (!pid) return { ok: false, code: 'proposal-not-found', error: 'proposalId 不能为空' }
  const nowMs = parseNowPre(now)

  return enqueuePre(qp, async () => {
    let release = null
    try {
      release = await acquireLockPre(qp + '.lock')
      const store = readQueueStorePre(qp, nowMs)
      const rec = store.proposals.find((r) => (r.proposalId || r.id) === pid)
      if (!rec) return { ok: false, code: 'proposal-not-found', proposalId: pid }

      if (rec.status === 'approved') {
        if (!rec.appliedReceipt || typeof rec.appliedReceipt !== 'object' || rec.appliedReceipt.ok !== true) {
          return {
            ok: false, code: 'approved-receipt-missing', proposalId: pid, status: 'approved',
            error: '该提案标记为 approved，但缺少上次目标写入成功回执（appliedReceipt），拒绝空回执幂等放行',
          }
        }
        return {
          ok: true, alreadyApproved: true, idempotent: true, status: 'approved',
          proposalId: pid, proposal: publicProposalViewPre(rec), receipt: safeReceiptValuePre(rec.appliedReceipt),
          targetPath: rec.appliedReceipt && rec.appliedReceipt.result && (rec.appliedReceipt.result.path || rec.appliedReceipt.result.targetPath) || null,
        }
      }

      if (rec.status === 'rejected') {
        return { ok: false, code: 'proposal-rejected', proposalId: pid, status: 'rejected' }
      }

      if (typeof writeTargetFn !== 'function') {
        return { ok: false, code: 'write-target-required', proposalId: pid, status: 'pending', error: 'approveProposalPre 必须提供 writeTargetFn 真实写入目标，未写入则拒绝标 approved' }
      }

      // 先写目标：期间持锁串行化同一队列，保证并发 approve 也只写一次目标
      const candidate = publicProposalViewPre({ ...rec, status: 'pending' })
      let applyRes = null
      try {
        applyRes = await writeTargetFn(candidate)
      } catch (eWrite) {
        return {
          ok: false, code: 'proposal-apply-failed', proposalId: pid, status: 'pending',
          error: 'writeTargetFn 抛错：' + String((eWrite && eWrite.message) || eWrite),
        }
      }
      if (!isWriteResultSuccessPre(applyRes)) {
        const applyCode = applyRes && ['origin-workspace-unknown', 'proposal-apply-failed'].includes(String(applyRes.code || ''))
          ? String(applyRes.code) : 'proposal-apply-failed'
        return {
          ok: false, code: applyCode, proposalId: pid, status: 'pending',
          error: 'writeTargetFn 返回失败结果：' + String((applyRes && applyRes.error) || JSON.stringify(safeReceiptValuePre(applyRes))).slice(0, 300),
        }
      }

      // 只有确认写入目标成功后，才改队列状态并原子落盘
      rec.status = 'approved'
      rec.approvedAt = nowMs
      rec.updatedAt = nowMs
      rec.appliedReceipt = { ok: true, at: nowMs, result: safeReceiptValuePre(applyRes) }
      rec.history = Array.isArray(rec.history) ? rec.history.slice(-19) : []
      rec.history.push({ at: nowMs, action: 'approve', status: 'approved' })
      persistStorePre(qp, store, nowMs)
      return {
        ok: true, status: 'approved', proposalId: pid, applied: true,
        proposal: publicProposalViewPre(rec), receipt: safeReceiptValuePre(rec.appliedReceipt),
        targetPath: applyRes && (applyRes.path || applyRes.targetPath) || null,
      }
    } catch (e) {
      return { ok: false, code: (e && e.code) || 'proposal-approve-error', error: String((e && e.message) || e), proposalId: pid }
    } finally {
      if (release) { try { release() } catch (_) {} }
    }
  })
}

/**
 * 人类/外部显式拒绝提案：状态置 rejected 并记录拒绝原因，绝不调用任何 writeTargetFn。
 */
export async function rejectProposalPre({ queuePath, proposalId, reason = '', now } = {}) {
  const qp = assertQueuePathPre(queuePath)
  const pid = String(proposalId == null ? '' : proposalId).trim()
  if (!pid) return { ok: false, code: 'proposal-not-found', error: 'proposalId 不能为空' }
  const nowMs = parseNowPre(now)
  const why = typeof reason === 'string' ? reason.trim() : String(reason == null ? '' : reason)

  return enqueuePre(qp, async () => {
    let release = null
    try {
      release = await acquireLockPre(qp + '.lock')
      const store = readQueueStorePre(qp, nowMs)
      const rec = store.proposals.find((r) => (r.proposalId || r.id) === pid)
      if (!rec) return { ok: false, code: 'proposal-not-found', proposalId: pid }

      if (rec.status === 'approved') {
        return { ok: false, code: 'proposal-already-approved', proposalId: pid, status: 'approved', error: '已批准生效的提案不能直接 reject' }
      }
      if (rec.status === 'rejected') {
        if (why && why !== rec.rejectReason) {
          rec.rejectReason = why
          rec.updatedAt = nowMs
          persistStorePre(qp, store, nowMs)
        }
        return { ok: true, alreadyRejected: true, idempotent: true, status: 'rejected', proposalId: pid, proposal: publicProposalViewPre(rec) }
      }

      rec.status = 'rejected'
      rec.rejectedAt = nowMs
      rec.rejectReason = why
      rec.updatedAt = nowMs
      rec.history = Array.isArray(rec.history) ? rec.history.slice(-19) : []
      rec.history.push({ at: nowMs, action: 'reject', status: 'rejected', reason: why.slice(0, 200) })
      persistStorePre(qp, store, nowMs)
      return { ok: true, status: 'rejected', proposalId: pid, proposal: publicProposalViewPre(rec) }
    } catch (e) {
      return { ok: false, code: (e && e.code) || 'proposal-reject-error', error: String((e && e.message) || e), proposalId: pid }
    } finally {
      if (release) { try { release() } catch (_) {} }
    }
  })
}

const PENDING_SECTION_DATE_RE_PRE = /(20\d{2}-\d{2}-\d{2})/
const LEADING_DATE_RE_PRE = /^(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)\s*(?:[-—:：·]|\s)\s*/
const STATUS_TAG_RE_PRE = /^(?:\[(?:待确认|待审|待审批|pending|approved|approved!)\]|【(?:待确认|待审批|候选|自动沉淀候选|做梦式固化候选|规则候选|偏好候选)】|\((?:待确认|待审批|pending)\))\s*/i

function cleanCandidateLinePre(rawLine) {
  let s = String(rawLine == null ? '' : rawLine).replace(/\r/g, '').trim()
  if (!s) return ''
  // 去掉行首列表标记
  const m = s.match(/^[-*+]\s+(.*)$/) || s.match(/^\d{1,3}[.)]\s+(.*)$/)
  if (!m) return '' // 非列表项（标题、注释、空行、正文说明）一律不当候选
  s = m[1].trim()
  // 去掉 HTML 注释（如 <!-- memory:mem_xxx -->、<!-- dsh-status: ... -->）
  s = s.replace(/<!--[\s\S]*?-->/g, ' ').trim()
  if (!s) return ''
  // 循环剥离开头日期与状态标记
  for (let pass = 0; pass < 4; pass++) {
    const before = s
    s = s.replace(LEADING_DATE_RE_PRE, '').trim()
    s = s.replace(STATUS_TAG_RE_PRE, '').trim()
    if (s === before) break
  }
  // 剥离尾部包裹的状态标记
  s = s.replace(/\s*[—-]?\s*[（(](?:待人工确认|待确认|待审批|pending)[）)]\s*$/i, '').trim()
  s = s.replace(/^(?:~{2})/, '').replace(/~{2}$/, '').trim()
  if (!s || /^(?:（?无）?|\(无\)|暂无|待补充)$/i.test(s)) return ''
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * 只读解析旧 PENDING-USER-MEMORY.md 文本，提取候选条目（纯字符串，不修改入参、不读写任何文件）。
 * 返回值为去重后的字符串数组（每个元素为剥掉列表符/日期/状态标记/锚点注释后的候选正文），
 * 并在非枚举属性 details 上附带与数组下标一一对应的 { text, dateSection, sourceWorkspace } 元数据。
 */
export function parsePendingUserMemoryMarkdownPre(markdownText) {
  const out = []
  const details = []
  if (typeof markdownText !== 'string' || !markdownText.trim()) return out
  const seen = new Set()
  let curDate = ''
  let curWs = ''
  const lines = markdownText.split('\n')
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('#')) {
      const dm = trimmed.match(PENDING_SECTION_DATE_RE_PRE)
      if (dm) curDate = dm[1]
      curWs = ''
      continue
    }
    const wsMatch = trimmed.match(/<!--\s*来自工作区:\s*([\s\S]*?)\s*-->/)
    if (wsMatch) { curWs = wsMatch[1].trim(); continue }
    if (trimmed.startsWith('<!--')) continue
    const candidate = cleanCandidateLinePre(trimmed)
    if (!candidate) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
    details.push({ text: candidate, dateSection: curDate || null, sourceWorkspace: curWs || null })
  }
  Object.defineProperty(out, 'details', { value: details, enumerable: false })
  return out
}

/**
 * 一次性迁移导入旧 PENDING-USER-MEMORY.md 候选到提案队列（全部作为 pending 提交、按身份哈希去重）。
 * ★只读源内容：绝不修改、清空、删除或重命名原 PENDING-USER-MEMORY.md！
 * 支持传入 { queuePath, markdownText } 或 { queuePath, markdownPath }（后者仅 fs.readFileSync 只读读取）。
 */
export async function importLegacyPendingMarkdownPre({ queuePath, markdownText, markdownPath, target = 'user_rule', now } = {}) {
  const qp = assertQueuePathPre(queuePath)
  let md = typeof markdownText === 'string' ? markdownText : ''
  if (!md && typeof markdownPath === 'string' && markdownPath.trim()) {
    md = fs.readFileSync(markdownPath, 'utf8') // 严格只读，绝不写回源文件
  }
  const items = parsePendingUserMemoryMarkdownPre(md)
  const details = Array.isArray(items.details) ? items.details : items.map((text) => ({ text, dateSection: null }))
  const nowMs = parseNowPre(now)

  let created = 0, dedupedPending = 0, skippedApproved = 0, skippedRejected = 0, failed = 0, reopened = 0
  const proposalIds = []
  const results = []
  for (let i = 0; i < items.length; i++) {
    const d = details[i] || { dateSection: null }
    const reason = '迁移自 PENDING-USER-MEMORY.md' + (d.dateSection ? '（' + d.dateSection + '）' : '')
    const r = await submitProposalPre({
      queuePath: qp,
      text: items[i],
      target,
      reason,
      sourceEventId: null,
      now: nowMs,
    })
    results.push(r)
    if (!r || r.ok !== true) { failed++; continue }
    proposalIds.push(r.proposalId)
    if (r.created) created++
    else if (r.reopened) reopened++
    else if (r.alreadyApproved) skippedApproved++
    else if (r.suppressedByRejection) skippedRejected++
    else if (r.deduped) dedupedPending++
  }
  return {
    ok: failed === 0,
    totalCandidates: items.length,
    imported: created + reopened,
    created,
    reopened,
    dedupedPending,
    skippedApproved,
    skippedRejected,
    failed,
    proposalIds,
    results,
  }
}

export const PROPOSAL_TARGETS_PRE = TARGET_WHITELIST_PRE
export const PROPOSAL_REJECT_COOLDOWN_DAYS_PRE = 30
