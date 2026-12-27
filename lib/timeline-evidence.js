// timeline-evidence.js —— 检查点四级证据分级与出处候选解析（纯逻辑，零直接 IO，不修改事件库、不回写 origin）。
//
// 设计依据：TIMELINE-SIDEBAR-FINAL.md §6.1/§6.2 与 TIMELINE-SIDEBAR-SUPPLEMENT.md §3.1/§3.2。
// 核心原则：
//   1. 证据等级描述「该对话/材料与这条检查点之间的可证关系」。文件已核验、随记存在 ≠ 对话已核验。
//   2. A 级硬门禁（缺一不可，绝不放水）：
//      ① opts.workspaceAuthorized === true；
//      ② cp.origin 合法 sessionId + 非空 seqs + 合法 sourceHash；
//      ③ opts.verifyResult.verified === true 且 partial !== true 且 missingSeqs 为空；
//      ④ allNonEmpty !== false 且 allTruncatedFree !== false，且 validateOriginTargetsStrictPre 独立复核通过：
//         每个目标 seq 都有对应消息、text.trim() 非空、truncated === false、sourceKind === 'user' 且 legacyUser === false；
//      ⑤ 按 origin-visible-v1 口径重算 sha256 指纹与 origin.sourceHash 完全一致，且 window.originVerified !== false。
//   3. 坐标存在但验证不全/未验证 → B（write-context，明示未核验）；哈希 mismatch → C（带「指纹未通过」警示，不升级 A/B 可信）；
//      工作区未授权（workspaceAuthorized === false）或会话未授权 → D（拒绝访问时不输出 sessionId/seqs/路径等坐标，防泄露）。

import { computeSessionWindowOriginDigest } from './session-transcript.js'

export const EVIDENCE_LEVELS_PRE = Object.freeze(['A', 'B', 'C', 'D'])
export const ORIGIN_MAX_MESSAGE_UNITS_PRE = 32 * 1024
const FULL_SHA256_RE = /^(?:sha256:)?[0-9a-f]{64}$/i
const MAX_INBOX_ID_LEN = 128

const KIND_LABELS_PRE = Object.freeze({
  'verified-dialogue': '已核验原话',
  'inbox-source': '查看原始随记',
  'file-source': '查看文件依据（已核验）',
  'write-context': '查看写入时上下文（未核验）',
  'water-context': '查看水位事件附近对话',
  'candidate-search': '查找可能相关的对话',
  'unresolved': '未定位出处',
})

function normalizeHexHash(v) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (!FULL_SHA256_RE.test(t)) return null
  return (t.startsWith('sha256:') ? t.slice(7) : t).toLowerCase()
}

function isValidSessionId(sid) {
  return typeof sid === 'string' && sid.trim().length > 0 && sid === sid.trim() &&
    sid.length <= 128 && !sid.startsWith('pending-') && !sid.includes('\0') && !/[\/\\]/.test(sid)
}

function isValidOriginSeqs(seqs) {
  if (!Array.isArray(seqs) || seqs.length < 1 || seqs.length > 50) return false
  for (let i = 0; i < seqs.length; i++) {
    const n = seqs[i]
    if (!Number.isSafeInteger(n) || n <= 0) return false
    if (i > 0 && seqs[i - 1] >= n) return false
  }
  return true
}

function normalizeSeqList(value) {
  if (!Array.isArray(value)) return null
  const out = []
  for (const v of value) {
    const n = Number(v)
    if (Number.isFinite(n)) out.push(Math.floor(n))
  }
  return out
}

/**
 * A 级目标消息独立严格复核（供 classifyCheckpointEvidencePre 与 Lead 修 event-origin.js 直接复用）。
 * 拦截补充报告 §3.1 的全部假 verified=true 漏洞：
 *   - [11,12] 只读到 [11]（missingSeqs=['12']，包括 requestedSeqsFound 漏项或 messages 缺项）；
 *   - 纯空白消息（text.trim() === ''）；
 *   - 单条截断（truncated !== false 或文本达到 32768 码元且未显式声明未截断/存在原始长度差）；
 *   - legacyUser / 缺明确来源（要求 m.sourceKind === 'user' && m.legacyUser === false && m.role === 'user'）；
 *   - partial=true、window.ok===false、originVerified===false、surfaceKnown===false；
 *   - 指纹不一致（用生产 computeSessionWindowOriginDigest 对目标消息重算并比对 origin.sourceHash）。
 *
 * 返回 { ok, reasons, missingSeqs, foundSeqs, warnings }。
 */
export function validateOriginTargetsStrictPre(origin, windowResInput) {
  // 兼容两种入参：readSessionWindow 结果（window 对象），或 verifyCheckpointOrigin 包装 { window, missingSeqs, partial, verified }
  const outerWrap = windowResInput && typeof windowResInput === 'object' && !Array.isArray(windowResInput) &&
    windowResInput.window && typeof windowResInput.window === 'object' ? windowResInput : null
  const windowRes = outerWrap ? windowResInput.window : windowResInput
  const outerPartial = !!(outerWrap && outerWrap.partial === true)
  const outerMissingArr = outerWrap && Array.isArray(outerWrap.missingSeqs) ? outerWrap.missingSeqs : null
  const reasons = []
  const warnings = []
  let missingSeqs = []
  let foundSeqs = []

  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) {
    return { ok: false, reasons: ['origin-missing'], missingSeqs, foundSeqs, warnings }
  }
  if (!isValidSessionId(origin.sessionId)) reasons.push('origin-session-invalid')
  if (!isValidOriginSeqs(origin.seqs)) reasons.push('origin-seqs-invalid')
  if (reasons.length) return { ok: false, reasons, missingSeqs, foundSeqs, warnings }

  if (origin.normalization != null && origin.normalization !== 'origin-visible-v1') {
    reasons.push('origin-normalization-unsupported')
  }
  const expectedHex = normalizeHexHash(origin.sourceHash)
  if (!expectedHex) reasons.push('origin-sourcehash-invalid')

  if (!windowRes || typeof windowRes !== 'object' || Array.isArray(windowRes)) {
    reasons.push('window-missing')
    missingSeqs = origin.seqs.slice()
    return { ok: false, reasons, missingSeqs, foundSeqs, warnings }
  }
  if (windowRes.ok === false) reasons.push('window-not-ok' + (windowRes.code ? ':' + String(windowRes.code) : ''))
  if (windowRes.partial === true || windowRes.aborted === true || outerPartial) reasons.push('window-partial')
  if (windowRes.surfaceKnown === false || windowRes.surfaceIncomplete === true) reasons.push('window-surface-unknown')
  if (windowRes.originVerified === false) reasons.push('fingerprint-mismatch')
  const combinedOuterMissing = [
    ...(Array.isArray(windowRes.missingSeqs) ? windowRes.missingSeqs : []),
    ...(outerMissingArr || []),
  ]
  if (combinedOuterMissing.length > 0) {
    missingSeqs = [...new Set(combinedOuterMissing.map((s) => Math.floor(Number(s))).filter(Number.isFinite))]
  }

  const allMessages = Array.isArray(windowRes.messages) ? windowRes.messages : []
  if (!Array.isArray(windowRes.messages)) reasons.push('window-messages-missing')
  const requested = origin.seqs
  const reqSet = new Set(requested)
  const reqFoundList = Array.isArray(windowRes.requestedSeqsFound) ? windowRes.requestedSeqsFound.map(Number) : null
  const reqFoundSet = reqFoundList ? new Set(reqFoundList) : null

  const targetBySeq = new Map()
  let duplicateTarget = false
  for (const m of allMessages) {
    if (!m || typeof m !== 'object' || !Number.isSafeInteger(m.seq) || !reqSet.has(m.seq)) continue
    if (targetBySeq.has(m.seq)) duplicateTarget = true
    else targetBySeq.set(m.seq, m)
  }
  if (duplicateTarget) reasons.push('duplicate-target-message')

  const windowMissing = new Set(missingSeqs)
  const computedMissing = requested.filter((seq) => !targetBySeq.has(seq) || (reqFoundSet !== null && !reqFoundSet.has(seq)))
  for (const s of computedMissing) windowMissing.add(s)
  missingSeqs = [...windowMissing].sort((a, b) => a - b)
  foundSeqs = requested.filter((seq) => targetBySeq.has(seq) && (reqFoundSet === null || reqFoundSet.has(seq)) && !windowMissing.has(seq))
  if (missingSeqs.length) {
    if (!reasons.includes('missing-target-seqs')) reasons.push('missing-target-seqs')
    warnings.push('锚点消息缺失：seq ' + missingSeqs.join(', ') + ' 未在窗口读回')
  }

  const targetMessagesForHash = []
  for (const seq of foundSeqs) {
    const m = targetBySeq.get(seq)
    if (m.role !== 'user') {
      reasons.push('target-role-not-user@' + seq)
    }
    if (typeof m.text !== 'string' || m.text.trim().length === 0) {
      reasons.push('target-text-empty@' + seq)
      warnings.push('目标消息文本为空（seq ' + seq + '）')
    }
    if (m.truncated !== false) {
      reasons.push('target-truncated-or-unflagged@' + seq)
      warnings.push('目标消息被截断或缺少 truncated=false 标记（seq ' + seq + '）')
    } else if (Number.isFinite(Number(m.originalLength)) && m.text.length < Number(m.originalLength)) {
      reasons.push('target-original-length-diff@' + seq)
      warnings.push('目标消息读回长度小于原始长度（seq ' + seq + '）')
    }
    if (m.sourceKind !== 'user' || m.legacyUser !== false) {
      reasons.push('target-source-not-explicit-human@' + seq)
      warnings.push('目标消息非明确真人来源 source.kind=user 或携带 legacyUser（seq ' + seq + '）')
    }
    if (m.surface === 'unknown') {
      reasons.push('target-surface-unknown@' + seq)
    } else if (m.surface === 'shadowed') {
      warnings.push('目标消息含已折叠历史（surface=shadowed，非当前模型上下文，仅作历史原文）@' + seq)
    }
    targetMessagesForHash.push({ seq: m.seq, role: 'user', text: typeof m.text === 'string' ? m.text : '' })
  }

  if (expectedHex) {
    let computed = null
    try {
      computed = computeSessionWindowOriginDigest(origin.sessionId, targetMessagesForHash, requested)
    } catch (_) {
      computed = null
    }
    if (computed !== expectedHex) {
      reasons.push('fingerprint-mismatch')
    }
  }

  return { ok: reasons.length === 0, reasons, missingSeqs, foundSeqs, warnings }
}

/** 从检查点提取收件箱原记录 ID（支持 sourceRecordId / inbox-claim:<rid> / inbox:<rid>） */
export function extractInboxRecordIdPre(cp) {
  if (!cp || typeof cp !== 'object') return null
  const clean = (v) => {
    if (v == null) return null
    const s = String(v).trim()
    if (!s || s.length > MAX_INBOX_ID_LEN || /\s|\0/.test(s)) return null
    return s
  }
  const direct = clean(cp.sourceRecordId)
  if (direct) return direct
  for (const field of [cp.idemKey, cp.sourceRef]) {
    if (typeof field !== 'string') continue
    const s = field.trim()
    const m = /^(?:inbox-claim:|inbox:)(rec_[A-Za-z0-9]+|[A-Za-z0-9_-]{3,})$/.exec(s)
    if (m) { const id = clean(m[1]); if (id) return id }
  }
  return null
}

/**
 * 解析生产水位检查点坐标（lib/continuation/water.js:366-372）：
 *   kind === 'water' 且 sourceRef === 'auto:water'，
 *   idemKey = water:<encodeURIComponent(sid)>:compact:<seq> 或 water:<encodeURIComponent(sid)>:overflow:<seq>。
 * water-band:<档位> 是档位后缀不是序号，绝不解析；普通文本或塞进 sourceRef 的 water-band-low 一律返回 null。
 */
export function parseWaterCheckpointRefPre(cp) {
  if (!cp || typeof cp !== 'object') return null
  if (String(cp.kind || '').toLowerCase() !== 'water') return null
  if (String(cp.sourceRef == null ? '' : cp.sourceRef) !== 'auto:water') return null
  const key = typeof cp.idemKey === 'string' ? cp.idemKey : ''
  const m = /^water:([^:]+):(compact|overflow):([0-9]+)$/.exec(key)
  if (!m) return null
  let sid = ''
  try { sid = decodeURIComponent(m[1]) } catch (_) { return null }
  if (!sid || sid.length > 256 || sid.startsWith('pending-') || sid.includes('\0') || sid.trim() !== sid) return null
  const seq = Number(m[3])
  if (!Number.isSafeInteger(seq) || seq <= 0) return null
  return { sessionId: sid, seq, edge: m[2] }
}

/** 判断 sourceRef 是否是文档/文件路径形态（排除 URI 协议、inbox、auto:water 等） */
function looksLikeDocumentRefPre(sourceRef) {
  if (typeof sourceRef !== 'string') return false
  const s = sourceRef.trim()
  if (!s || s.length > 1024 || s.includes('\0')) return false
  if (/^(?:inbox|auto|water|mem):/i.test(s)) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[A-Za-z]:[\/\\]/.test(s)) return false
  if (s.startsWith('sha256:')) return false
  // 至少含扩展名（如 .md）或路径分隔符，且不是纯一句话摘要
  return /\.[A-Za-z0-9]{1,10}$/.test(s) || /[\/\\]/.test(s)
}

const SEARCH_STOPWORDS_PRE = new Set([
  'progress', 'checkpoint', 'checkpoints', 'memory', 'event', 'events', 'true', 'false', 'null', 'undefined',
  '已完成', '进行中', '下一步', '检查点', '已记入事件', '事件库', '记忆库', '项目', '任务', '验证', '通过', '实现', '修改', '完成', '结果',
])

/** 提取非敏感、高区分度的候选检索词建议（不返回原始工具参数、路径或整段日志） */
export function buildTimelineSearchHintsPre(cp, opts = {}) {
  const terms = []
  const targeted = []
  const text = cp && typeof cp.text === 'string' ? cp.text : ''
  // 优先抽取引号/反引号包裹的短语
  const quoted = []
  const qre = /「([^\n「」]{4,16})」|「?"([^"\n]{4,16})"|`([^`\n]{4,32})`/g
  let qm
  while ((qm = qre.exec(text)) !== null && quoted.length < 4) {
    quoted.push(qm[1] || qm[2] || qm[3] || '')
  }
  const tokens = text.split(/[\s，。、；：！？,.!?;（）()【】\[\]《》「」“”‘’"'{}<>|~^+=]+/).filter(Boolean)
  const candidates = [...quoted, ...tokens]
  const seen = new Set()
  for (const raw of candidates) {
    const tok = raw.replace(/^[`'"“”‘’]+|[`'"“”‘’]+$/g, '').trim()
    const len = tok.length
    if (len < 4 || len > 16) continue
    if (/^\d+([.:/_-]\d+)*$/.test(tok)) continue
    if (/^(?:sha256|password|passwd|token|secret|apikey|api_key|authorization|cookie|bearer|sk-)/i.test(tok)) continue
    if (/[=:]/.test(tok) && /(?:pass|pwd|token|secret|key|auth|cookie|cred)/i.test(tok)) continue
    if (/(?:password|passwd|secret|apikey|api_key|bearer|credential)/i.test(tok)) continue
    if (/^[A-Za-z0-9_-]{20,}$/.test(tok) && /[0-9]/.test(tok) && /[A-Za-z]/.test(tok)) continue
    if (/[\\/]/.test(tok) && (tok.includes('Users') || tok.includes('C:') || tok.includes('.dsh'))) continue
    if (SEARCH_STOPWORDS_PRE.has(tok.toLowerCase()) || SEARCH_STOPWORDS_PRE.has(tok)) continue
    const low = tok.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    terms.push(tok)
    if (terms.length >= 6) break
  }
  const eventId = opts.eventId != null ? String(opts.eventId).trim() : ''
  if (eventId && /^[A-Za-z0-9_-]{4,64}$/.test(eventId)) targeted.push({ field: 'tool-call', term: eventId })
  if (cp && cp.checkpointId != null) {
    const cid = String(cp.checkpointId).trim()
    if (/^ckpt_[0-9a-f]{8,32}$/i.test(cid)) targeted.push({ field: 'tool-call', term: cid })
  }
  if (cp && cp.idemKey != null) {
    const ik = String(cp.idemKey).trim()
    if (ik && ik.length <= 96 && !/[\s\0]/.test(ik) && !/^(?:inbox|water):/i.test(ik)) {
      targeted.push({ field: 'tool-call', term: ik })
    }
  }
  return {
    terms,
    targeted,
    targetFields: ['tool-call', 'prompt', 'response'],
    timeAnchorAt: Number.isFinite(Number(cp && cp.at)) ? Number(cp.at) : null,
  }
}

function isFileVerifiedPre(opts) {
  if (opts.fileVerified === true) return true
  if (opts.fileVerified && typeof opts.fileVerified === 'object' && opts.fileVerified.verified === true) return true
  if (opts.fileVerifyResult && typeof opts.fileVerifyResult === 'object' && opts.fileVerifyResult.verified === true) return true
  return false
}

function makeResultPre(level, kindLabel, label, actions, reasons, warnings, extra = {}) {
  return { level, kindLabel, label: label || KIND_LABELS_PRE[kindLabel] || '', actions, reasons, warnings, ...extra }
}

/**
 * 单条检查点四级证据分级（纯函数；verify / 文件核验 / inbox 记录 / 权限结果由调用方注入 opts）。
 *
 * @param {object} cp 检查点对象
 * @param {object} [opts]
 * @param {boolean} [opts.workspaceAuthorized=false] 当前工作区是否获准访问来源会话（A 级必须显式 true）
 * @param {object} [opts.verifyResult] verifyCheckpointOrigin 返回值 { verified, code, window }
 * @param {object} [opts.windowResult] 可选直接传入的窗口读取结果（verifyResult.window 优先）
 * @param {object|null} [opts.inboxRecord] getInboxRecordPre 读回的原始随记记录
 * @param {boolean|object} [opts.fileVerified] 文件 raw/normalized 指纹已核验标志（或 {verified:true}）
 * @param {object} [opts.fileVerifyResult] readEventCheckpointPre 结果
 * @param {boolean} [opts.sessionAuthorized] 水位上下文会话是否获准访问
 * @param {string} [opts.eventId] 当前检查点所属事件 ID（用于校验随记 linkedEventId 与检索线索）
 * @param {boolean} [opts.allowCandidateSearch=true] 是否提供 C 级主动检索入口
 * @param {boolean} [opts.accessDenied=false] 访问被拒（返回 D 且不泄露坐标）
 */
export function classifyCheckpointEvidencePre(cp, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const c = cp && typeof cp === 'object' ? cp : {}
  const reasons = []
  const warnings = []

  if (o.accessDenied === true || o.workspaceAuthorized === false) {
    warnings.push(o.workspaceAuthorized === false ? '当前工作区未获来源访问授权，已拒绝读取坐标' : '访问受限，出处不可用')
    return makeResultPre('D', 'unresolved', '出处不可用', [], ['access-denied'], warnings)
  }

  const origin = c.origin && typeof c.origin === 'object' && !Array.isArray(c.origin) ? c.origin : null
  if (origin) {
    const hasCoords = isValidSessionId(origin.sessionId) && Array.isArray(origin.seqs) && origin.seqs.length > 0
    if (!hasCoords) {
      warnings.push('origin 坐标结构非法（缺合法 sessionId 或 seqs），不升级为已核验出处')
      reasons.push('origin-invalid')
      // 坐标非法后仍可回落到 inbox / file / candidate 线索
    } else {
      const verifyResult = o.verifyResult && typeof o.verifyResult === 'object' ? o.verifyResult : null
      const windowRes = (verifyResult && verifyResult.window && typeof verifyResult.window === 'object')
        ? verifyResult.window
        : (o.windowResult && typeof o.windowResult === 'object' ? o.windowResult : null)
      const strict = validateOriginTargetsStrictPre(origin, windowRes)

      const workspaceAuthorized = o.workspaceAuthorized === true
      const aBlockedByFlags = !workspaceAuthorized ||
        !verifyResult || verifyResult.verified !== true ||
        verifyResult.partial === true ||
        (Array.isArray(verifyResult.missingSeqs) && verifyResult.missingSeqs.length > 0) ||
        verifyResult.allNonEmpty === false ||
        verifyResult.allTruncatedFree === false ||
        verifyResult.missingAll === true ||
        (verifyResult.originVerified === false)

      const hashMismatch = originHashMismatchCode(verifyResult) || strict.reasons.includes('fingerprint-mismatch')

      if (!aBlockedByFlags && strict.ok) {
        const actions = [
          { id: 'viewVerified', label: '查看原话', sessionId: origin.sessionId, seqs: origin.seqs.slice() },
          { id: 'openSourceSession', label: '打开来源会话', sessionId: origin.sessionId },
        ]
        if (origin.turn != null) { /* turn 仅作提示，原话定位以 seqs 为准 */ }
        return makeResultPre(
          'A',
          'verified-dialogue',
          '已核验原话',
          actions,
          ['origin-hash-and-strict-integrity-verified'],
          strict.warnings.slice(),
          {
            source: {
              sessionId: origin.sessionId,
              seqs: origin.seqs.slice(),
              ...(Number.isSafeInteger(Number(origin.turn)) && Number(origin.turn) > 0 ? { turn: Number(origin.turn) } : {}),
            },
            surfaceNote: strict.warnings.some((w) => w.includes('shadowed')) ? '目标含已折叠历史，仅表示历史原文已核验，不表示当前模型可见' : undefined,
          },
        )
      }

      // 非 A 分支：收集具体未通过原因（不含原文）
      const reasonCodes = []
      if (!workspaceAuthorized) reasonCodes.push('workspace-authorization-unconfirmed')
      if (!verifyResult) reasonCodes.push('verify-not-run')
      else if (verifyResult.verified !== true) reasonCodes.push('verify-failed:' + String(verifyResult.code || 'unverified'))
      if (verifyResult && verifyResult.partial === true) reasonCodes.push('verify-partial')
      if (verifyResult && Array.isArray(verifyResult.missingSeqs) && verifyResult.missingSeqs.length) reasonCodes.push('verify-missing-seqs')
      if (verifyResult && verifyResult.allNonEmpty === false) reasonCodes.push('allNonEmpty-false')
      if (verifyResult && verifyResult.allTruncatedFree === false) reasonCodes.push('allTruncatedFree-false')
      for (const r of strict.reasons) if (!reasonCodes.includes(r)) reasonCodes.push(r)

      if (hashMismatch) {
        // 指纹不匹配：绝不升级 A，也不标 B 已可信上下文；保留 C 级附近未核验上下文（用户主动点击）并明确标红核验失败
        const warn = ['出处核验失败：指纹未通过（origin-hash-mismatch）', '锚点不完整或指纹未通过，未升级为已核验出处']
        const acts = [
          { id: 'viewNearbyUnverified', label: '查看写入时上下文（未核验，指纹不符）', sessionId: origin.sessionId, seqs: origin.seqs.slice(), unverified: true, hashMismatch: true },
          { id: 'openSourceSession', label: '打开来源会话', sessionId: origin.sessionId },
        ]
        return makeResultPre('C', 'write-context', '出处核验失败（指纹未通过）', acts, reasonCodes, warn, {
          source: { sessionId: origin.sessionId, seqs: origin.seqs.slice() },
          state: 'mismatch',
        })
      }

      const warn = ['锚点不完整或指纹未通过，未升级为已核验出处', ...strict.warnings.filter((w) => !w.startsWith('目标消息含已折叠历史'))]
      const acts = [
        { id: 'viewNearbyUnverified', label: '查看写入时上下文（未核验）', sessionId: origin.sessionId, seqs: origin.seqs.slice(), unverified: true },
        { id: 'openSourceSession', label: '打开来源会话', sessionId: origin.sessionId },
      ]
      if (o.allowCandidateSearch !== false) acts.push({ id: 'searchCandidates', label: '查找可能相关的对话' })
      return makeResultPre('B', 'write-context', '查看写入时上下文（未核验）', acts, reasonCodes, warn, {
        source: { sessionId: origin.sessionId, seqs: origin.seqs.slice() },
        state: strict.missingSeqs.length ? 'partial' : (windowRes ? 'unavailable' : 'unverified'),
      })
    }
  }

  // ── 无可用 origin（或 origin 非法）时，按非对话线索优先级解析 ──

  // 1. Inbox 原随记依据
  const inboxId = extractInboxRecordIdPre(c)
  if (inboxId) {
    const r = ['inbox-record-pointer-present']
    const w = ['原始随记是写入时的文本依据；随记本身与对话的关系未核验，对话出处不因此升级 A/B']
    if (o.inboxRecord && typeof o.inboxRecord === 'object') {
      const rec = o.inboxRecord
      const linked = rec.linkedEventId != null && o.eventId != null && String(rec.linkedEventId) === String(o.eventId)
      const pendingTarget = rec.claimTargetEventId != null && o.eventId != null && String(rec.claimTargetEventId) === String(o.eventId)
      if (linked) r.push('inbox-linked-to-this-event')
      else if (rec.linkedEventId != null) {
        w.push('随记 linkedEventId=' + String(rec.linkedEventId) + ' 与当前事件不一致（可能已改派或跨事件引用）')
      } else if (pendingTarget) {
        r.push('inbox-claim-pending-target-matches')
      }
      if (rec.status === 'archived') w.push('原随记已归档，读取时以后端受控接口返回状态为准')
      const acts = [
        { id: 'viewInboxRecord', label: '查看原始随记', inboxRecordId: inboxId },
      ]
      if (o.allowCandidateSearch !== false) acts.push({ id: 'searchCandidates', label: '查找可能相关的对话' })
      return makeResultPre('B', 'inbox-source', '查看原始随记', acts, r, w, {
        inboxRecordId: inboxId,
        inboxMeta: { id: inboxId, status: rec.status != null ? String(rec.status) : null, linkedEventId: rec.linkedEventId != null ? String(rec.linkedEventId) : null, linkedToThisEvent: linked },
      })
    }
    if (o.inboxRecord === null && o.inboxChecked === true) {
      w.push('后端未找到对应原随记（可能已删除或路径不符），仅保留检查点本地文本')
      r.push('inbox-record-missing')
    }
    const acts = [{ id: 'viewInboxRecord', label: '查看原始随记', inboxRecordId: inboxId }]
    if (o.allowCandidateSearch !== false) acts.push({ id: 'searchCandidates', label: '查找可能相关的对话' })
    return makeResultPre('B', 'inbox-source', '查看原始随记', acts, r, w, { inboxRecordId: inboxId })
  }

  // 2. 水位/压缩上下文（sourceRef='auto:water' + idemKey water:<编码会话>:compact|overflow:<seq>）
  const water = parseWaterCheckpointRefPre(c)
  if (water) {
    if (o.sessionAuthorized === true) {
      const acts = [
        { id: 'viewWaterContext', label: '查看水位事件附近对话', sessionId: water.sessionId, aroundSeq: water.seq, edge: water.edge, unverified: true },
        { id: 'openSourceSession', label: '打开来源会话', sessionId: water.sessionId },
      ]
      return makeResultPre('B', 'water-context', '查看水位事件附近对话', acts,
        ['water-system-key-verified-shape', 'session-authorized'],
        ['水位 seq 对应压缩/溢出系统事件而非用户原话，仅定位附近上下文，最高 B 级'],
        { water: { sessionId: water.sessionId, seq: water.seq, edge: water.edge }, source: { sessionId: water.sessionId, seqs: [water.seq] } })
    }
    return makeResultPre('D', 'unresolved', '未定位出处', [],
      ['water-coordinate-present', 'session-not-authorized'],
      ['水位检查点含会话线索，但会话访问未获授权（sessionAuthorized!==true），已降级且不回传会话坐标'])
  }
  if (String(c.kind || '').toLowerCase() === 'water') {
    reasons.push(c.sourceRef === 'auto:water' ? 'water-band-or-nonseq-idem-key' : 'water-kind-non-auto-source')
    warnings.push('水位档位（water-band）或无标准 compact/overflow 键不提供精确事件序号，不按序号定位')
  }

  // 3. 文件依据（只有完整 raw/normalized 指纹核验通过才给 B file-source）
  const filePath = typeof c.sourceRef === 'string' ? c.sourceRef.trim() : ''
  if (isFileVerifiedPre(o)) {
    if (!looksLikeDocumentRefPre(filePath)) {
      warnings.push('fileVerified 标志对应的 sourceRef 不是可信文档路径形态，拒绝生成文件导航')
    } else {
      const qn = Number(c.quoteLine)
      const hasLine = c.quoteLine !== undefined && c.quoteLine !== null && c.quoteLine !== '' && Number.isSafeInteger(qn) && qn >= 1 && qn <= 10000000
      const acts = [{ id: 'viewFileEvidence', label: '查看文件依据', filePath: filePath, ...(hasLine ? { line: qn } : {}) }]
      if (hasLine) acts.push({ id: 'openFileLine', label: '打开文件到第 ' + qn + ' 行', filePath: filePath, line: qn })
      if (o.allowCandidateSearch !== false) acts.push({ id: 'searchCandidates', label: '查找可能相关的对话' })
      const extra = {
        file: { filePath },
        filePath,
        ...(hasLine ? { line: qn, openFile: { filePath, line: qn } } : {}),
      }
      return makeResultPre('B', 'file-source', '查看文件依据（已核验）', acts,
        ['trusted-handoff-raw-and-normalized-sha256-verified'],
        ['文件证据已核验，但文件依据与对话出处分开：不代表对话原话已核验'],
        extra)
    }
  } else if (looksLikeDocumentRefPre(filePath) || (c.quoteRef != null && String(c.quoteRef).trim())) {
    reasons.push('file-pointer-unverified')
    warnings.push('文件指针缺少完整 raw/normalized 指纹核验（或仅有文件名/quoteLine），不直接打开不可信文件')
  }

  // 4. 候选检索（C）或未定位（D）
  const hints = buildTimelineSearchHintsPre(c, { eventId: o.eventId })
  const hasSearchClue = hints.terms.length > 0 || hints.targeted.length > 0 || (typeof c.quoteRef === 'string' && c.quoteRef.trim().length >= 4)
  if (o.allowCandidateSearch !== false && o.sessionDeleted !== true && hasSearchClue) {
    const r = reasons.length ? reasons : ['no-verified-origin-coordinates']
    r.push('candidate-search-available')
    const acts = [{ id: 'searchCandidates', label: '查找可能相关的对话' }]
    // 注意：searchHints 中的 terms 仅作检索词建议，命中后仍保持 C 级
    return makeResultPre('C', 'candidate-search', '查找可能相关的对话', acts, r,
      ['候选检索命中后仍为 C 级（未核验），不能自动升级为原话'],
      { searchHints: hints })
  }

  const dReasons = reasons.length ? reasons : ['no-usable-origin-or-search-clue']
  if (o.sessionDeleted === true) dReasons.push('session-deleted')
  return makeResultPre('D', 'unresolved', '未定位出处', [], dReasons,
    warnings.length ? warnings : ['仅有检查点本地文本，暂无足够出处线索（找不到不等于从未发生）'])
}

function originHashMismatchCode(verifyResult) {
  if (!verifyResult) return false
  const code = String(verifyResult.code || '')
  return code === 'origin-hash-mismatch' || code === 'fingerprint-mismatch' || verifyResult.originVerified === false
}

export { KIND_LABELS_PRE as TIMELINE_EVIDENCE_LABELS_PRE }