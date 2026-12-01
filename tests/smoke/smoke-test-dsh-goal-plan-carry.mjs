/**
 * ★2026-12-01 用户要求：「接续要把被接会话的 DSH goal 对象 / plan 对象也带过去」。
 *
 * 事实基础（实测）：
 *   · 宿主把这两样存在 <dshHome>/storages/session_projcache/sessions/<会话id>.json 的
 *     record.rows.goal.val / record.rows.plan.val；会话 transcript 里**没有** goal 状态事件
 *     （扫 243 个会话、types 含 goal 的 0 个），所以只能读这个存储。
 *   · 真实结构（取自本机两个带 goal 的会话）：
 *       goal.val = { current: { goal: {id, revision, objective, phase, maxGoalRounds}, roundsStarted, createdAt, updatedAt },
 *                    seenGoalIds: [...], failure: null }
 *       plan.val = { active, wanted, running, activeAtLastHeader }
 *
 * 判据分层：
 *   A 行为：合法 projcache ⇒ 解出 goal（id/objective/phase/maxGoalRounds/roundsStarted）与 plan.active。
 *   B 不存在：文件缺失 ⇒ ok:false + reason=projcache-missing（**不许**静默返回 ok:true/goal:null）。
 *   C 损坏：非法 JSON / 结构不符 ⇒ ok:false 且 reason 可辨识。
 *   D 无 goal：goal.current=null ⇒ ok:true 但 goal=null（这是「真的没有」，与 B 必须可区分）。
 *   E 接线：buildContinueCarry 必须调用它，且把 goal/plan 写进 headParts（永不截断的指令区），
 *           读不到时必须 diag 留痕（carried WITHOUT it）。
 *   F 负控：把「文件缺失 ⇒ ok:false」改成 ok:true ⇒ B 段必红（证明「不许静默」这条判据有鉴别力）。
 */
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8').replace(/\r\n/g, '\n')
const MOD = readFileSync(path.join(ROOT, 'lib', 'dsh-session-state.js'), 'utf8')
let pass = 0, fail = 0
const t = (n, c, x) => { if (c) { pass++; console.log('  ok - ' + n) } else { fail++; console.log('  FAIL - ' + n + (x === undefined ? '' : '  <<< ' + String(x).slice(0, 260))) } }

const { readDshSessionGoalPlanPre } = await import('../../lib/dsh-session-state.js')

const tmp = mkdtempSync(path.join(tmpdir(), 'dam-goalcarry-'))
const home = path.join(tmp, 'home')
const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions')
mkdirSync(cacheDir, { recursive: true })

function writeCache(name, rows) {
  writeFileSync(path.join(cacheDir, name), JSON.stringify({ version: 6, record: { rows } }), 'utf8')
}
const activeGoalRows = {
  goal: { ver: 6, seq: 25, val: { current: { goal: { id: 'goal-abc', revision: 5, objective: '把 X 做完并验收', phase: 'paused', maxGoalRounds: 40 }, roundsStarted: 7 }, seenGoalIds: ['goal-abc'], failure: null } },
  plan: { ver: 2, seq: 9, val: { active: true, wanted: null, running: null, activeAtLastHeader: false } },
}
writeCache('aaaa1111-2222-3333-4444-555555555555.json', activeGoalRows)
writeCache('gw-bbbb1111-2222-3333-4444-555555555555.json', { goal: { val: { current: null } }, plan: { val: { active: false } } })
writeFileSync(path.join(cacheDir, 'cccc1111-2222-3333-4444-555555555555.json'), '{ not json', 'utf8')
// 结构不符：合法 JSON 但没有 record.rows（不能当成「没有 goal」）
writeFileSync(path.join(cacheDir, 'dddd1111-2222-3333-4444-555555555555.json'), JSON.stringify({ version: 6, record: { identity: {} } }), 'utf8')

console.log('[A] 行为：合法 projcache 能解出 goal / plan')
{
  const r = readDshSessionGoalPlanPre(home, 'session-aaaa1111-2222-3333-4444-555555555555')
  t('ok=true', r.ok === true, JSON.stringify(r).slice(0, 200))
  t('★goal.id', r.goal && r.goal.id === 'goal-abc', r.goal && r.goal.id)
  t('★goal.objective 完整带出', r.goal && r.goal.objective === '把 X 做完并验收', r.goal && r.goal.objective)
  t('★goal.phase=paused', r.goal && r.goal.phase === 'paused', r.goal && r.goal.phase)
  t('★goal.maxGoalRounds=40', r.goal && r.goal.maxGoalRounds === 40, r.goal && r.goal.maxGoalRounds)
  t('★goal.roundsStarted=7', r.goal && r.goal.roundsStarted === 7, r.goal && r.goal.roundsStarted)
  t('★plan.active=true', r.plan && r.plan.active === true, JSON.stringify(r.plan))
  const r2 = readDshSessionGoalPlanPre(home, 'bbbb1111-2222-3333-4444-555555555555')
  t('gw- 前缀文件也能命中', r2.ok === true && r2.goal === null, JSON.stringify({ ok: r2.ok, goal: r2.goal }))
}

console.log('')
console.log('[B] 文件缺失 ⇒ ok:false（不许静默当成「没有目标」）')
{
  const r = readDshSessionGoalPlanPre(home, 'session-ffff0000-0000-0000-0000-000000000000')
  t('★ok=false', r.ok === false, JSON.stringify(r).slice(0, 160))
  t('★reason=projcache-missing', r.reason === 'projcache-missing', r.reason)
}

console.log('')
console.log('[C] 损坏/结构不符 ⇒ ok:false 且原因可辨识')
{
  const r = readDshSessionGoalPlanPre(home, 'session-cccc1111-2222-3333-4444-555555555555')
  t('★非法 JSON ⇒ ok=false + projcache-unreadable', r.ok === false && /^projcache-unreadable/.test(String(r.reason)), r.reason)
  const r2 = readDshSessionGoalPlanPre(home, 'session-dddd1111-2222-3333-4444-555555555555')
  t('★缺 record.rows ⇒ ok=false + projcache-shape-unknown', r2.ok === false && r2.reason === 'projcache-shape-unknown', r2.reason)
}

console.log('')
console.log('[D] 真的没有 goal（current=null）⇒ ok:true 但 goal=null（与 B 可区分）')
{
  const r = readDshSessionGoalPlanPre(home, 'session-bbbb1111-2222-3333-4444-555555555555')
  t('★ok=true 且 goal=null', r.ok === true && r.goal === null, JSON.stringify({ ok: r.ok, goal: r.goal }))
  t('★plan.active=false 如实反映', r.plan && r.plan.active === false, JSON.stringify(r.plan))
}

console.log('')
console.log('[E] 接线：buildContinueCarry 调用它，并写进 headParts（永不截断）')
{
  t('import dsh-session-state', SRC.includes("from './dsh-session-state.js'"))
  t('★buildContinueCarry 调用 readDshSessionGoalPlanPre', SRC.includes('readDshSessionGoalPlanPre(dshHome(), gpSid)'))
  t('★目标进 headParts', /headParts\.push\('【上一会话的 DSH 目标】/.test(SRC))
  t('★plan 进 headParts', /headParts\.push\('【上一会话的 plan 状态】/.test(SRC))
  t('★明示「未自动继承」，要求 create_goal 复刻', SRC.includes('**未自动继承**') && SRC.includes('create_goal 复刻同一 objective'))
  t('★读不到时 diag 留痕（carried WITHOUT it）', SRC.includes('carried WITHOUT it'))
  // headParts 在 assembleCarryPre 里属于「永不截断」的指令区 —— 用既有契约断言，防有人把它挪进 bulk。
  // ★2026-12-01：定位必须**限定在 buildContinueCarry 函数体内**。全文件 indexOf 会命中别的函数里
  //   同名的 `const navParts = []`（本仓至少两处）⇒ 断言里的「在 nav 之前」会假红。
  // ★2026-12-01：判据从「位置在 nav 声明之前」改为**推送目标必须是 headParts**。
  //   为什么改：navParts/bulkParts 常量在函数里本就先声明（carryEvent 绑定块也在其后 push head），
  //   「位置在前」不是真正的不变量 —— 真正要不被截断，只需要**推给 headParts**。
  //   （上一版按全文件 indexOf 定位，还会命中别的函数里的同名常量 ⇒ 假红；本条同时修掉那个口径。）
  const fnStart = SRC.indexOf('async buildContinueCarry(')
  const fnEnd = SRC.indexOf('async buildPrevSessionPack(', fnStart) > 0 ? SRC.indexOf('async buildPrevSessionPack(', fnStart) : SRC.length
  const FN = fnStart >= 0 ? SRC.slice(fnStart, fnEnd) : ''
  t('★目标段推给 headParts（不是 nav/bulk）', FN.includes("headParts.push('【上一会话的 DSH 目标】") && !/bulkParts\.push\('【上一会话的 DSH 目标】/.test(FN) && !/navParts\.push\('【上一会话的 DSH 目标】/.test(FN))
  t('★plan 段同样推给 headParts', FN.includes("headParts.push('【上一会话的 plan 状态】") && !/bulkParts\.push\('【上一会话的 plan 状态】/.test(FN))
}

console.log('')
console.log('[F] 负控：把「缺失 ⇒ ok:false」改成 ok:true ⇒ B 必红')
{
  const OLD = "  if (!file) return { ok: false, path: cands[0], goal: null, plan: null, reason: 'projcache-missing' }"
  t('负控锚点存在', MOD.includes(OLD))
  const mut = MOD.replace(OLD, "  if (!file) return { ok: true, path: cands[0], goal: null, plan: null, reason: 'projcache-missing' }")
  t('负控变异真应用', mut !== MOD)
  const mutFile = path.join(tmp, 'mut-dsh-session-state.mjs')
  writeFileSync(mutFile, mut, 'utf8')
  const m = await import('file:///' + mutFile.replace(/\\/g, '/').replace(/^\//, ''))
  const r = m.readDshSessionGoalPlanPre(home, 'session-ffff0000-0000-0000-0000-000000000000')
  t('★变异体 ok=true ⇒ B 段「ok=false」判据必然不成立（有鉴别力）', r.ok === true, JSON.stringify(r).slice(0, 140))
}

try { rmSync(tmp, { recursive: true, force: true }) } catch (_) {}
console.log('')
console.log('[dsh-goal-plan-carry] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
