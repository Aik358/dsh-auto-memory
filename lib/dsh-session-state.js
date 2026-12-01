/**
 * ★2026-12-01（用户要求「接续要把被接会话的 DSH goal 对象 / plan 对象也带过去」）：
 * 从宿主自己的 **session projcache** 里读源会话的 goal / plan 状态。
 *
 * 为什么读这里而不是读会话事件：
 *   · 实测扫过 243 个会话的 transcript，`tool/call` 里只有模型**主动调用** create_goal 的记录，
 *     且 goal 的**最新状态**（phase / roundsStarted / revision）只存在于宿主的状态存储；
 *   · 宿主把它落在 `<dshHome>/storages/session_projcache/sessions/<会话id>.json`
 *     的 `record.rows.goal.val` 与 `record.rows.plan.val`（实测结构：
 *     goal.val = { current: { goal: {id, revision, objective, phase, maxGoalRounds}, roundsStarted, createdAt, updatedAt }, seenGoalIds, failure },
 *     plan.val = { active, wanted, running, activeAtLastHeader }）。
 *
 * 纪律：**只读、fail-soft、绝不推断**。文件缺失/损坏/结构不符 ⇒ 返回 null 并由调用方留痕（diag），
 *   不允许「读不到就当作没有 goal」的静默姿态（那会让目标悄悄断掉且无人知道）。
 */
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

function bareId(sid) {
  return String(sid || '').replace(/^session-/, '')
}

function candidateFiles(dshHomeDir, sid) {
  const dir = path.join(String(dshHomeDir || ''), 'storages', 'session_projcache', 'sessions')
  const b = bareId(sid)
  const list = []
  if (!b) return list
  list.push(path.join(dir, b + '.json'))
  list.push(path.join(dir, 'gw-' + b + '.json'))
  list.push(path.join(dir, String(sid) + '.json'))
  return list
}

/**
 * @param {string} dshHomeDir 宿主 home（`dshHome()`）
 * @param {string} sessionId 源会话 id（可带或不带 `session-` 前缀）
 * @returns {{ok:boolean, path:string, goal:(null|{id,objective,phase,maxGoalRounds,roundsStarted,revision}), plan:(null|{active:boolean}), reason?:string}}
 */
export function readDshSessionGoalPlanPre(dshHomeDir, sessionId) {
  const cands = candidateFiles(dshHomeDir, sessionId)
  if (!cands.length) return { ok: false, path: '', goal: null, plan: null, reason: 'invalid-session-id' }
  let file = ''
  for (const c of cands) { try { if (existsSync(c)) { file = c; break } } catch (_) {} }
  if (!file) return { ok: false, path: cands[0], goal: null, plan: null, reason: 'projcache-missing' }
  let rows
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    rows = (j && j.record && j.record.rows) || null
  } catch (e) {
    return { ok: false, path: file, goal: null, plan: null, reason: 'projcache-unreadable: ' + ((e && e.message) || e) }
  }
  if (!rows) return { ok: false, path: file, goal: null, plan: null, reason: 'projcache-shape-unknown' }
  const gv = rows.goal && rows.goal.val
  const pv = rows.plan && rows.plan.val
  let goal = null
  try {
    const cur = gv && gv.current
    const g = cur && cur.goal
    if (g && typeof g === 'object' && typeof g.objective === 'string' && g.objective.trim()) {
      goal = {
        id: String(g.id || ''),
        objective: g.objective.trim(),
        phase: String(g.phase || ''),
        maxGoalRounds: Number.isFinite(Number(g.maxGoalRounds)) ? Number(g.maxGoalRounds) : null,
        roundsStarted: Number.isFinite(Number(cur.roundsStarted)) ? Number(cur.roundsStarted) : null,
        revision: Number.isFinite(Number(g.revision)) ? Number(g.revision) : null,
      }
    }
  } catch (_) { goal = null }
  let plan = null
  try {
    if (pv && typeof pv === 'object') plan = { active: pv.active === true }
  } catch (_) { plan = null }
  return { ok: true, path: file, goal: goal, plan: plan }
}
