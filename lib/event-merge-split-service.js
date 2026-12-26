/**
 * event-merge-split-service.js —— 事件合并/拆分两阶段（preview → confirm）与 consolidate JSON 解析服务编排。
 *
 * 设计纪律：
 * - 纯规划委托给 event-merge-split.js 与 consolidate-json-codec.js（本文件不重复实现业务规则）；
 * - preview 零写盘，签发服务端随机令牌（绑定 workspace storePath + store 签名 + proposal SHA-256 + TTL）；
 * - confirm 校验令牌后先做原子备份（隐藏目录 .event-store-backups/），再走 eventStorePre.applyMergeSplitPlan 锁内单事务；
 * - 令牌一次性消费，禁止重放或跨提案使用。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { eventStorePre, readStorePre } from './event-store.js'
import { planMergeSplitExecutionPre, validateMergeSplitProposalPre } from './event-merge-split.js'
import { parseAndValidateConsolidateOutputPre } from './consolidate-json-codec.js'

const TOKEN_TTL_MS = 5 * 60 * 1000
const MAX_TOKENS = 200
const MAX_BACKUPS = 20

function sha256Hex(text) { return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex') }
function stableStringifyPre(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableStringifyPre).join(',') + ']'
  const keys = Object.keys(v).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringifyPre(v[k])).join(',') + '}'
}
function tokenStoreFor(owner) {
  if (owner && typeof owner === 'object') {
    if (!owner._mergeSplitTokensPre || !(owner._mergeSplitTokensPre instanceof Map)) owner._mergeSplitTokensPre = new Map()
    return owner._mergeSplitTokensPre
  }
  return new Map()
}
function pruneTokens(tokens, nowMs) {
  for (const [k, item] of tokens) { if (!item || (Number(item.expiresAt) || 0) < nowMs) tokens.delete(k) }
  while (tokens.size > MAX_TOKENS) { const first = tokens.keys().next().value; tokens.delete(first) }
}
async function computeStoreDigestPre(storePath) {
  try {
    const store = await readStorePre(storePath)
    return { ok: true, digest: sha256Hex(stableStringifyPre(store)), store }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}
async function makeBackupPre(storePath, backupDir) {
  const dir = backupDir || path.join(path.dirname(storePath), '.event-store-backups')
  await fs.mkdir(dir, { recursive: true })
  let raw
  try { raw = await fs.readFile(storePath) } catch (e) { if (e && e.code === 'ENOENT') return { ok: true, skipped: true }; throw e }
  const file = path.join(dir, 'event-store-' + new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14) + '-' + crypto.randomBytes(4).toString('hex') + '.json')
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex')
  await fs.writeFile(tmp, raw, { mode: 0o600 })
  await fs.rename(tmp, file)
  try {
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('event-store-') && f.endsWith('.json')).sort()
    while (files.length > MAX_BACKUPS) { const victim = files.shift(); await fs.unlink(path.join(dir, victim)).catch(() => {}) }
  } catch (_) {}
  return { ok: true, file }
}

export function parseConsolidateJsonToPointsPre(rawText, opts = {}) {
  const r = parseAndValidateConsolidateOutputPre(rawText, opts)
  if (!r || r.ok !== true) return r
  const logPts = [], notePts = [], userPts = [], eventItems = []
  for (const it of r.items || []) {
    if (!it) continue
    if (it.kind === 'inbox') logPts.push(it.text)
    else if (it.kind === 'project_note') notePts.push(it.text)
    else if (it.kind === 'user_rule_candidate') userPts.push(it.text)
    else if (it.kind === 'event_progress') eventItems.push({ eventId: it.eventId, text: it.text, sections: it.sections || null })
  }
  return { ok: true, logPts, notePts, userPts, eventItems, canRetryFormat: false, errors: [] }
}

export async function previewMergeSplitPre(owner, input = {}) {
  const storePath = String(input.storePath || '').trim()
  if (!storePath) return { ok: false, code: 'no-store-path', error: '缺少 storePath' }
  const proposal = input.proposal
  const digestInfo = await computeStoreDigestPre(storePath)
  if (!digestInfo.ok) return { ok: false, code: 'store-read-failed', error: digestInfo.error }
  const plan = planMergeSplitExecutionPre(proposal, digestInfo.store, input.opts || {})
  if (!plan || plan.ok !== true) return { ok: false, code: (plan && plan.code) || 'plan-failed', error: (plan && plan.error) || '规划失败', noop: true }
  const tokens = tokenStoreFor(owner)
  const now = Date.now()
  pruneTokens(tokens, now)
  const token = crypto.randomBytes(24).toString('hex')
  tokens.set(token, {
    storePath: path.resolve(storePath),
    storeDigest: digestInfo.digest,
    proposalDigest: sha256Hex(stableStringifyPre(proposal)),
    proposal: JSON.parse(JSON.stringify(proposal)),
    opts: { ...(input.opts || {}) },
    expiresAt: now + TOKEN_TTL_MS,
  })
  return {
    ok: true, token, expiresAt: now + TOKEN_TTL_MS,
    noop: plan.noop === true, changes: Array.isArray(plan.changes) ? plan.changes : [],
    affectedIds: Array.isArray(plan.affectedIds) ? plan.affectedIds : [],
  }
}

export async function confirmMergeSplitPre(owner, input = {}) {
  const token = String(input.token || '').trim()
  if (!token) return { ok: false, code: 'no-token', error: '缺少确认令牌 confirmToken' }
  const tokens = tokenStoreFor(owner)
  const entry = tokens.get(token)
  if (!entry) return { ok: false, code: 'invalid-or-expired-token', error: '令牌不存在、已使用或已过期（请重新 preview）' }
  const now = Date.now()
  if (now > entry.expiresAt) { tokens.delete(token); return { ok: false, code: 'token-expired', error: '令牌已过期，请重新 preview' } }
  if (input.proposal !== undefined && sha256Hex(stableStringifyPre(input.proposal)) !== entry.proposalDigest) {
    return { ok: false, code: 'proposal-mismatch', error: '确认请求携带的提案与签发令牌时的提案不一致，已拒绝（未写盘）' }
  }
  const digestInfo = await computeStoreDigestPre(entry.storePath)
  if (!digestInfo.ok) return { ok: false, code: 'store-read-failed', error: digestInfo.error }
  if (digestInfo.digest !== entry.storeDigest) {
    tokens.delete(token)
    return { ok: false, code: 'store-changed-conflict', error: '事件库自 preview 后已发生变化（并发写入），请重新 preview 再确认（未写盘）' }
  }
  // Consume token immediately to prevent concurrent replay of same token
  tokens.delete(token)
  const backup = await makeBackupPre(entry.storePath, input.backupDir)
  if (!backup || backup.ok !== true) return { ok: false, code: 'backup-failed', error: '写盘前备份失败，已拒绝执行（未写盘）' }
  try {
    const res = await eventStorePre.applyMergeSplitPlan(entry.storePath, entry.proposal, { ...entry.opts, expectedStoreDigest: entry.storeDigest })
    return { ...(res || {}), backupFile: (backup && backup.file) || null }
  } catch (e) {
    return { ok: false, code: 'apply-exception', error: String((e && e.message) || e), backupFile: backup.file, noop: true }
  }
}

export default { previewMergeSplitPre, confirmMergeSplitPre, parseConsolidateJsonToPointsPre }