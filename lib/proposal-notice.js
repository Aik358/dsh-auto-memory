import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'

const DAY_MS = 24 * 60 * 60 * 1000

/** Emit one persisted, dismissible notice when the pending count grows past the last reminder. */
export async function buildProposalQueueGrowthNoticePre({ statePath, pendingCount, now = Date.now(), throttleMs = DAY_MS } = {}) {
  const file = String(statePath || '').trim()
  const count = Number.isFinite(Number(pendingCount)) ? Math.max(0, Math.floor(Number(pendingCount))) : 0
  const stamp = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  if (!file || count < 1) return null
  let state = { lastReminderCount: 0, lastReminderAt: 0 }
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) state = {
      lastReminderCount: Math.max(0, Math.floor(Number(parsed.lastReminderCount) || 0)),
      lastReminderAt: Math.max(0, Number(parsed.lastReminderAt) || 0),
    }
  } catch (_) {}
  if (count <= state.lastReminderCount || stamp - state.lastReminderAt < Math.max(0, Number(throttleMs) || DAY_MS)) return null
  const notice = {
    id: 'proposal-queue-growth-' + count + '-' + Math.floor(stamp / DAY_MS),
    level: 'info',
    title: '有新的记忆提案待审批',
    message: '当前有 ' + count + ' 条待审批提案。可在用户规则/提案审批处查看；批准项目笔记会写入提案来源项目。',
    titleEn: 'New memory proposals are waiting for review',
    messageEn: count + ' proposals are pending. Open User Rules / Proposal Review to inspect them; approved project notes go to their source project.',
  }
  const next = { schemaVersion: 1, lastReminderCount: count, lastReminderAt: stamp }
  const temp = file + '.tmp-' + process.pid
  try {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(temp, JSON.stringify(next) + '\n', 'utf8')
    await rename(temp, file)
    return notice
  } catch (_) {
    try { await rm(temp, { force: true }) } catch (_) {}
    return null
  }
}
