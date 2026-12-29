/**
 * recall-freshness.js —— P0 业务时间资格派生纯函数（零 IO、零写盘、纯输入输出）。
 * 目的：统一「什么是项目的实质业务推进时间」，排除 merge/split 标记、审计 note、认领更正说明、plan 失败桩等非业务检查点。
 * 纪律：绝不从正文用正则/NLP 猜测「上周三」等日期；绝不写入或修改传入的 event / checkpoints。
 */
export const NON_BUSINESS_KINDS_PRE = new Set([
  'merge', 'split', 'audit', 'audit-note', 'note', 'plan', 'plan-write-failed',
  'handoff-write-failed', 'grouping', 'bucket', 'members', 'reassign-notice', 'system-audit',
])

const NON_BUSINESS_IDEM_PREFIXES_PRE = [
  'merge:', 'split:', 'audit-note:', 'inbox-reassign-notice:', 'audit:', 'grouping:', 'plan-stub:',
]

export function isNonBusinessCheckpointPre(cp) {
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) return true
  const kind = String(cp.kind == null ? '' : cp.kind).trim().toLowerCase()
  const key = typeof cp.idemKey === 'string' ? cp.idemKey : ''
  // 认领内容本身虽使用 progress kind，但属于用户真实随记，有原时间时按原时刻计；改挂通知 kind='note' 已在排除集
  if (NON_BUSINESS_KINDS_PRE.has(kind)) {
    // 兼容旧库极少数文本非空的 kind='note'？保守起见仍排除：note 表示非进展备注/审计记录
    return true
  }
  for (const p of NON_BUSINESS_IDEM_PREFIXES_PRE) { if (key.startsWith(p)) return true }
  return false
}

export function isTrustworthyEpochMsPre(v, nowMs) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && n <= (Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now())
}

/**
 * 派生一个事件的实质业务时间：
 *  - lastProgressAt（tBiz）：有效实质检查点 occurredAt 的最大值（无有效证据返回 null）。
 *    occurredAt 优先取显式可信 cp.occurredAt，其次 cp.at（认领检查点已在写入时保留原随记 at）。
 *  - overviewFreshnessAt（tOv）：min(max(tBiz, updatedAt), tBiz + 14d, nowMs) —— 概览新鲜度 14 天信用封顶，避免补 close 冒充刚推进。
 *  - 不写回对象、不修改数组顺序。
 */
export function deriveEventProgressTimesPre(event, nowMs = Date.now()) {
  const now = Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now()
  const empty = { lastProgressAt: null, tBiz: null, overviewFreshnessAt: null, tOv: null, businessCount: 0 }
  if (!event || typeof event !== 'object' || !Array.isArray(event.checkpoints)) return empty
  let tBiz = null
  let count = 0
  for (const cp of event.checkpoints) {
    if (isNonBusinessCheckpointPre(cp)) continue
    const rawT = cp && cp.occurredAt !== undefined && cp.occurredAt !== null ? cp.occurredAt : (cp && cp.at)
    if (!isTrustworthyEpochMsPre(rawT, now)) continue
    const t = Number(rawT)
    count++
    if (tBiz === null || t > tBiz) tBiz = t
  }
  if (tBiz === null) return { lastProgressAt: null, tBiz: null, overviewFreshnessAt: null, tOv: null, businessCount: 0 }
  const tUpd = isTrustworthyEpochMsPre(event.updatedAt, now) ? Number(event.updatedAt) : tBiz
  const creditMs = 14 * 86400000
  const tOv = Math.min(Math.max(tBiz, tUpd), tBiz + creditMs, now)
  return { lastProgressAt: tBiz, tBiz, overviewFreshnessAt: tOv, tOv, businessCount: count }
}