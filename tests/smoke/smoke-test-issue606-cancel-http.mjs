import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// #606（3.4.10）· 取消入口验收：**只经受支持的 HTTP 路由**触发，不直接调用引擎内部方法。
// 判据（用户裁定）：取消后 upgrade-state 为 cancelled，且 PLAN 与归档零改动。

const root = await mkdtemp(path.join(tmpdir(), 'dam-606-cancel-http-'))
process.env.DSH_HOME = root
// 测试副本：仅额外把 apply() 创建的实例挂到全局（生产文件零改动），
//   用于让 fixture 与路由 handler 共用**同一个**引擎实例。
// 副本**现场生成**（不依赖仓库里任何未跟踪文件）：读 lib/index.js，在其原编译单元里注入
//   两处测试钩子后写到本套件自己的临时目录；套件结束时随 root 一并删除。干净克隆/CI 因此可复跑。
const libIndexPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'index.js')
const libSource = await readFile(libIndexPath, 'utf8')
const hookAnchor = '\n  engine = new MemoryEngine()\n'
const exportAnchor = 'export { SessionRuntimeStore }\n'
if (libSource.split(hookAnchor).length - 1 !== 1) throw new Error('fixture 自检：engine = new MemoryEngine() 锚点必须恰命中 1 次')
if (libSource.split(exportAnchor).length - 1 !== 1) throw new Error('fixture 自检：export { SessionRuntimeStore } 锚点必须恰命中 1 次')
const testCopySource = libSource
  .replace(hookAnchor, hookAnchor + '  try { globalThis.__DAM_TEST_ENGINE__ = engine } catch (_) {}\n')
  .replace(exportAnchor, exportAnchor + '\nexport const __testEngine = () => (typeof engine !== "undefined" ? engine : undefined)\n')
const testCopyPath = path.join(root, '__engine_testglobal.mjs')
await writeFile(testCopyPath, testCopySource, 'utf8')
process.env.DAM_AUDIT_ENGINE_SOURCE = testCopyPath
const { MemoryEngine, apply, API, flushDiagnostics } = await import('../lib/audit-engine.mjs')

let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + (error && error.stack ? error.stack : error)) }
}
const sha = (text) => createHash('sha256').update(text).digest('hex')
const manualPlan = '# 项目白板 · 手工夹具\n\n## 手工卡片\n<!-- memory:mem_0123456789abcdef0123456789abcdef -->\n手写结论必须保留。\n\n## 用户备注\n<!-- user -->\n用户原话：不要覆盖这段。\n<!-- /user -->\n'

// ── 真实宿主面：真 apply() 把全部路由挂起来（含 upgrade-cancel） ──
const routes = []
apply({
  effect() { return () => {} }, on() { return () => {} },
  get() {}, set() {}, provide() {}, consume() {},
  tools: { register() { return () => {} } },
  systemPrompt: { context() {}, section() {} },
  webServer: { register(route) { routes.push(route); return true } },
  log() {}, logger: { info() {}, warn() {}, error() {}, debug() {} }, config: {},
})

function httpCall(route, body, { method = 'POST', remote = '127.0.0.1', host = '127.0.0.1:19387' } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body || {}))])
  req.method = method
  req.headers = { host, 'content-type': 'application/json' }
  req.socket = { remoteAddress: remote }
  req.url = '/x'
  const res = { status: null, body: '', writeHead(s) { this.status = s }, setHeader() {}, end(chunk) { this.body += String(chunk || '') } }
  return route.handler(req, res).then(() => ({ status: res.status, json: safeJson(res.body) }))
}
function safeJson(text) { try { return JSON.parse(text) } catch (_) { return { raw: String(text) } } }

async function fixture(name = 'a') {
  // ★只用 apply() 已创建的那个实例（路由 handler 绑定的就是它）—— 不 new。
  const e = globalThis.__DAM_TEST_ENGINE__
  assert(e, 'fixture 自检：apply() 必须已创建引擎实例')
  e._inflightUpgradeJobs = new Map()
  const memoryRoot = path.join(root, 'memory-' + name)
  e.config = { ...e.config, memoryRoot, userMemoryDir: path.join(root, 'user-' + name), projectMemoryDir: '.project-memory', planAutoRedrawEnabled: false, teamEnabled: false, subagentGcEnabled: false }
  e.configLoaded = true
  e._disposed = false
  e._settingsMigrationActive = false
  e._ctxRef = { get: () => undefined }
  e.replayUpgradePendingWritesPre = async () => ({ ok: true, replayed: 0, failed: 0, remaining: 0 })
  const cwd = path.join(path.parse(root).root, 'dam-606-cancel', name)
  const wsKey = e.wsKey(cwd)
  const wsPath = path.join(memoryRoot, wsKey)
  const handoffDir = path.join(wsPath, 'handoff')
  const planPath = path.join(handoffDir, 'PLAN.md')
  const archiveDir = path.join(handoffDir, 'archive')
  await mkdir(archiveDir, { recursive: true })
  await writeFile(planPath, manualPlan, 'utf8')
  await writeFile(path.join(archiveDir, 'PLAN-old.md'), '# 归档旧白板\n\n已归档内容不得被删除。\n', 'utf8')
  const parent = { id: 'hub-' + name, session: { id: 'hub-' + name, header: { cwd } }, ctx: { get() {} } }
  e._workbenchParent = parent
  e._lastAgent = parent
  e.state.ws = cwd
  e._workspaceRegistry = { list: () => [{ path: cwd }] }
  e.resolvePaths = async () => ({ ws: cwd, wsBound: true, projectDir: wsPath, handoffDir, planPath })
  const job = {
    id: 'upg_cancel_' + name, epoch: 'epoch-' + name, file: path.join(root, 'upgrade-' + name + '.json'),
    owner: { host: 'fixture', pid: process.pid, dispatch: 'local' }, executorSessionId: '',
    workspaces: [{ wsKey, wsPath }], parentAgent: parent, parentSessionId: parent.session.id,
    pendingWrites: new Set(), terminal: null, cancelled: false,
  }
  e._inflightUpgradeJobs.set(job.id, job)
  const state = { phase: 'running', jobId: job.id, epoch: job.epoch, cancelled: false, perWorkspace: [{ wsKey, phase: 'pending' }] }
  await writeFile(job.file, JSON.stringify(state, null, 2), 'utf8')
  return { engine: e, ws: { cwd, wsKey, wsPath, handoffDir, planPath, archiveDir, parent }, job, state }
}
async function dirDigest(dir) {
  const out = []
  async function walk(d, rel) {
    let entries = []
    try { entries = await readdir(d, { withFileTypes: true }) } catch (_) { return }
    for (const ent of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, ent.name); const r = rel ? rel + '/' + ent.name : ent.name
      if (ent.isDirectory()) await walk(p, r)
      else out.push(r + ':' + sha(await readFile(p, 'utf8')))
    }
  }
  await walk(dir, '')
  return out.join('|')
}

try {
  // ── A · 路由确实被产品注册（受支持入口存在），且路径正确 ──
  await check('A1 产品注册了 upgrade-cancel 路由（POST, 与 API 表同源）', async () => {
    const cancelRoutes = routes.filter((r) => r && r.path === API['upgrade-cancel'])
    assert.equal(cancelRoutes.length, 1, 'upgrade-cancel 路由必须恰好注册 1 条，实际 ' + cancelRoutes.length)
    assert.equal(typeof cancelRoutes[0].handler, 'function', 'upgrade-cancel 必须有 handler')
    assert.equal(API['upgrade-cancel'], '/api/dsh-auto-memory/upgrade-cancel')
  })

  await check('A2 upgrade-status 路由仍在（未因新增路由顶掉既有条目）', async () => {
    assert.equal(routes.filter((r) => r && r.path === API['upgrade-status']).length, 1)
  })

  // ── B · 正路径：经 HTTP 取消后 upgrade-state = cancelled，且 PLAN/归档零改动 ──
  await check('B1 POST upgrade-cancel ⇒ 200 ok；state=cancelled；PLAN 与归档字节不变', async () => {
    const { ws, job } = await fixture('happy')
    const planBefore = await readFile(ws.planPath, 'utf8')
    const handoffBefore = await dirDigest(ws.handoffDir)
    const stateBefore = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(stateBefore.phase, 'running')

    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, { jobId: job.id, reason: 'user-cancelled' })
    assert.equal(out.status, 200, '应返回 200，实际 ' + out.status + ' ' + JSON.stringify(out.json))
    assert.equal(out.json.ok, true)
    assert.equal(out.json.action, 'cancel')

    const stateAfter = JSON.parse(await readFile(job.file, 'utf8'))
    assert.equal(stateAfter.phase, 'cancelled', '磁盘终态必须是 cancelled')
    assert.equal(stateAfter.cancelled, true)
    assert.equal(stateAfter.finishedAt != null, true, 'cancelled 必须带 finishedAt')
    assert.equal(await readFile(ws.planPath, 'utf8'), planBefore, 'PLAN 必须逐字节不变')
    assert.equal(await dirDigest(ws.handoffDir), handoffBefore, 'handoff/（含 archive/）必须逐字节不变')
  })

  // ── C · 负路径：缺 jobId / 方法错 / 非 loopback 均不写状态 ──
  await check('C1 缺 jobId ⇒ 400 jobId-required，且 state 仍 running（不写盘）', async () => {
    const { job } = await fixture('nojob')
    const before = await readFile(job.file, 'utf8')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, {})
    assert.equal(out.status, 400)
    assert.equal(out.json.error, 'jobId-required')
    assert.equal(await readFile(job.file, 'utf8'), before, '拒绝路径不得改状态文件')
  })

  await check('C2 非 POST ⇒ 405，且 state 不变', async () => {
    const { job } = await fixture('method')
    const before = await readFile(job.file, 'utf8')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, { jobId: job.id }, { method: 'GET' })
    assert.equal(out.status, 405)
    assert.equal(await readFile(job.file, 'utf8'), before)
  })

  await check('C3 非 loopback ⇒ 403，且 state 不变', async () => {
    const { job } = await fixture('lo')
    const before = await readFile(job.file, 'utf8')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, { jobId: job.id }, { remote: '10.0.0.9' })
    assert.equal(out.status, 403)
    assert.equal(await readFile(job.file, 'utf8'), before)
  })

  await check('C4 未知 jobId ⇒ 409 not-inflight，且 PLAN 不变', async () => {
    const { ws } = await fixture('unknown')
    const planBefore = await readFile(ws.planPath, 'utf8')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, { jobId: 'upg_does_not_exist' })
    assert.equal(out.status, 409)
    assert.equal(out.json.ok, false)
    assert.equal(await readFile(ws.planPath, 'utf8'), planBefore)
  })

  await check('C5 已终态（cancelled 后再取消）⇒ 409，PLAN 不变', async () => {
    const { ws, job } = await fixture('twice')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const first = await httpCall(route, { jobId: job.id })
    assert.equal(first.status, 200)
    const planBefore = await readFile(ws.planPath, 'utf8')
    const second = await httpCall(route, { jobId: job.id })
    assert.equal(second.status, 409, '第二次取消必须被拒（已在飞集删除）')
    assert.equal(second.json.ok, false)
    assert.equal(await readFile(ws.planPath, 'utf8'), planBefore)
  })

  // ── D · 取消后派生写 PLAN 必须被 task-cancelled 拒绝（取消 → 不写白板 的机制证据） ──
  await check('D1 取消后派生写 PLAN 必须被拒（取消 → 不写白板 的机制证据）', async () => {
    const { engine: e, ws, job } = await fixture('derive')
    const route = routes.find((r) => r && r.path === API['upgrade-cancel'])
    const out = await httpCall(route, { jobId: job.id })
    assert.equal(out.status, 200)
    // 取消后任务已离开在飞集 ⇒ 重绘查不到「当前任务」，这是正确的第一道闸（task-not-current）。
    assert.equal(e._inflightUpgradeJobs.has(job.id), false, '取消后任务必须离开在飞集')
    const planBefore = await readFile(ws.planPath, 'utf8')
    const cur = { jobId: job.id, epoch: job.epoch, phase: 'running', perWorkspace: [{ wsKey: ws.wsKey, phase: 'done' }] }
    const verdict = { overall: 'done', verifiable: true, rows: [{ wsKey: ws.wsKey, name: 'derive', phase: 'done', evidence: { dStableEvent: 1, eventCount: 1, stableEventCount: 1, checkpointCount: 1, alreadyEventized: false } }] }
    // ① 真实终态路径：任务不在飞 ⇒ task-not-current（第一道闸）
    const resOut = await e.redrawUpgradePlansPre(ws.parent, job, cur, { phase: 'done', perWorkspace: cur.perWorkspace }, verdict)
    assert.equal(resOut.rows[0].reason, 'task-not-current', '取消后派生必须被拒，实际 ' + resOut.rows[0].reason)
    // ② cancelled 闸：即使任务被重新登记，job.cancelled 仍使派生被 task-cancelled 拒绝
    job.terminal = null; job.cancelled = true
    e._inflightUpgradeJobs.set(job.id, job)
    const resCancel = await e.redrawUpgradePlansPre(ws.parent, job, cur, { phase: 'done', perWorkspace: cur.perWorkspace }, verdict)
    assert.equal(resCancel.rows[0].reason, 'task-cancelled', 'cancelled 闸必须独立生效，实际 ' + resCancel.rows[0].reason)
    assert.equal(await readFile(ws.planPath, 'utf8'), planBefore, '两次被拒后 PLAN 都必须不变')
  })
} finally {
  try { flushDiagnostics() } catch (_) {}
  try { await rm(root, { recursive: true, force: true }) } catch (_) {}
}

console.log('')
console.log('[issue606-cancel-http] ' + pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
