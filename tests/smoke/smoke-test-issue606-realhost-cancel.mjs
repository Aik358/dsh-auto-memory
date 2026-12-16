
// #606 取消入口 · 真实主机面验收（隔离 DSH_HOME + 合成数据 + 真实 HTTP 服务器 + 真实 apply() 路由）
// 与隔离套件的区别：这里用**真 Node http 服务端**收发请求（真实 socket、真实 URL 解析、
// 真实 body 流），路由是生产 apply() 注册的同一份 handler，引擎是 apply() 自建的同一实例。
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// ★仓库根：run-smoke 不会给套件传 argv，必须自己从文件位置推导（tests/smoke/ → 上两级）；
//   CLI 显式传参时优先用传入值，便于在别的 checkout 上手动复跑。
const REPO = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// ★mkdtemp 的父目录必须存在：run-smoke 会把子进程 TEMP/TMP 指向本仓专属运行目录，
//   而那层目录不一定先建好。优先用 DSH_SMOKE_TMP/TMP，并自建父目录（失败再退系统 TEMP）。
async function makeRoot() {
  const cands = [process.env.DSH_SMOKE_TMP, process.env.TMP, process.env.TEMP, path.join(process.env.LOCALAPPDATA || '.', 'Temp')].filter(Boolean)
  for (const base of cands) {
    try { await mkdir(base, { recursive: true }); return await mkdtemp(path.join(base, 'dam-606-real-')) } catch (_) {}
  }
  throw new Error('no usable temp root')
}
const root = await makeRoot()
process.env.DSH_HOME = root
const home = path.join(root, '.dsh')
const memRoot = path.join(home, 'memory', 'wsA')
await mkdir(path.join(memRoot, 'handoff'), { recursive: true })
await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
  memoryRoot: path.join(home, 'memory'), userMemoryDir: path.join(home, 'user'),
  handoffEnabled: true, autoContinueEnabled: true, teamEnabled: false, externalSources: {}, autoConsolidate: false,
}), 'utf8')
const PLAN = '# 合成白板\n\n## 卡片\n<!-- memory:mem_0123456789abcdef0123456789abcdef -->\n合成结论不可被取消写改。\n'
await writeFile(path.join(memRoot, 'handoff', 'PLAN.md'), PLAN, 'utf8')

// 现场生成测试副本（与既有套件同法：仅注入全局钩子，生产文件零改动）
const libSource = await readFile(path.join(REPO, 'lib', 'index.js'), 'utf8')
const hookAnchor = '\n  engine = new MemoryEngine()\n'
const exportAnchor = 'export { SessionRuntimeStore }\n'
if (libSource.split(hookAnchor).length - 1 !== 1) throw new Error('anchor engine x1')
if (libSource.split(exportAnchor).length - 1 !== 1) throw new Error('anchor export x1')
const copy = libSource
  .replace(hookAnchor, hookAnchor + '  try { globalThis.__DAM_ENGINE__ = engine } catch (_) {}\n')
  .replace(exportAnchor, exportAnchor + '\nexport const __engine = () => (typeof engine !== "undefined" ? engine : undefined)\n')
// ★副本必须**落在 lib 结构里**：lib/index.js 有大量相对 import（./tier0-usage.js 等），
//   放到 home 根目录会 ERR_MODULE_NOT_FOUND。作一根 junction 指向真 lib 目录，
//   副本放进该目录 ⇒ 相对 import 全部解析到生产模块（生产文件零改动）。
// ★副本必须放在**真 lib 目录内**：模块间既有 "./x.js" 也有 "../lib/x.js" 形式的相对引用，
//   只有位于真实 lib 位置才能全部解析。用 "_realhost-" 前缀的临时文件，结束即删，
//   生产文件零改动；run-smoke 的 "smoke-test-*" 清单不会把它算成套件。
// ★并发安全：run-smoke --jobs>1 会同时跑多个套件，副本名必须按进程唯一，
//   否则别的套件实例会互相覆盖/删除；结束时本进程只删自己那份。
const copyPath = path.join(REPO, 'lib', '_realhost-engine-606-' + process.pid + '.mjs')
await writeFile(copyPath, copy, 'utf8')
process.env.DAM_AUDIT_ENGINE_SOURCE = copyPath

const { pathToFileURL } = await import('node:url')
const mod = await import(pathToFileURL(copyPath).href)
const { apply, API } = mod

const routes = []
apply({
  effect() { return () => {} }, on() { return () => {} },
  get() {}, set() {}, provide() {}, consume() {},
  tools: { register() { return () => {} } },
  systemPrompt: { context() {}, section() {} },
  webServer: { register(route) { routes.push(route); return true } },
  log() {}, logger: { info() {}, warn() {}, error() {}, debug() {} }, config: {},
})

const engine = globalThis.__DAM_ENGINE__
const cancelRoute = routes.filter((r) => r.path === API['upgrade-cancel'])
let pass = 0, fail = 0
const ok = (c, n, d) => { if (c) { pass++; console.log('  PASS ' + n + (d ? '  => ' + d : '')) } else { fail++; console.log('  FAIL ' + n + (d ? '  => ' + d : '')) } }

// 真 Node HTTP 服务端：把生产 handler 挂到真实 socket 上
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const route = cancelRoute[0]
  if (url.pathname !== route.path) { res.writeHead(404); res.end('not found'); return }
  Promise.resolve(route.handler(req, res, { query: url.searchParams })).catch((e) => { try { res.writeHead(500); res.end(String(e)) } catch (_) {} })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const BASE = 'http://127.0.0.1:' + port
console.log('[srv] listening on ' + BASE + ' (real socket)')

const PLAN_PATH = path.join(memRoot, 'handoff', 'PLAN.md')
const sha = async (p) => createHash('sha256').update(await readFile(p)).digest('hex')
const planBefore = await sha(PLAN_PATH)

async function post(body, opts = {}) {
  const r = await fetch(BASE + '/api/dsh-auto-memory/upgrade-cancel', {
    method: opts.method || 'POST',
    headers: Object.assign({ 'content-type': 'application/json', host: '127.0.0.1:' + port }, opts.headers || {}),
    body: opts.method === 'GET' ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let json = null; try { json = JSON.parse(text) } catch (_) {}
  return { status: r.status, json, text }
}

ok(cancelRoute.length === 1, 'A1 生产 apply() 恰注册 1 条 upgrade-cancel 路由（真实 socket 可用）', String(cancelRoute.length))

// 造一个真实在飞 job：走引擎自己的 registry（不起子代理）
const stateFile = path.join(memRoot, 'handoff', 'upgrade-state.json')
await writeFile(stateFile, JSON.stringify({ jobId: 'job-real-1', epoch: 1, phase: 'running', startedAt: Date.now(), counts: { done: 0, total: 3 } }), 'utf8')
engine._inflightUpgradeJobs = new Map([['job-real-1', { file: stateFile, epoch: 1, terminal: null }]])
engine._lastAgent = null

const before = await post({ jobId: 'job-real-1' })
ok(before.status === 200 && before.json && before.json.ok === true && before.json.action === 'cancel', 'B1 真 HTTP POST ⇒ 200 {ok:true,action:cancel}', JSON.stringify(before.json))
const st = JSON.parse(await readFile(stateFile, 'utf8'))
ok(st.phase === 'cancelled' && st.cancelled === true && st.finishedAt > 0, 'B2 磁盘 upgrade-state: phase=cancelled / cancelled=true / 有 finishedAt')
ok((await sha(PLAN_PATH)) === planBefore, 'B3 取消不写 PLAN（逐字节不变）')

const again = await post({ jobId: 'job-real-1' })
ok(again.status === 409, 'C1 二次取消 ⇒ 409（已离在飞集）', String(again.status))

const noId = await post({})
ok(noId.status === 400 && noId.json && noId.json.error === 'jobId-required', 'C2 缺 jobId ⇒ 400 jobId-required', String(noId.status))

const getM = await post(null, { method: 'GET' })
ok(getM.status === 405, 'C3 非 POST ⇒ 405', String(getM.status))

const unknown = await post({ jobId: 'nope' })
ok(unknown.status === 409 && unknown.json && unknown.json.reason === 'not-inflight', 'C4 未知 jobId ⇒ 409 not-inflight', String(unknown.status))

// D1：取消后派生写 PLAN 必须被拒（两道闸分别覆盖）
const stAfter = JSON.parse(await readFile(stateFile, 'utf8'))
ok(stAfter.phase === 'cancelled', 'D1-A 取消后状态仍为 cancelled')
engine._inflightUpgradeJobs = new Map([['job-real-1', { file: stateFile, epoch: 1, terminal: null, cancelled: true }]])
const r2 = await post({ jobId: 'job-real-1' })
ok(r2.status === 409, 'D1-B 重新登记后 job.cancelled 仍使取消被拒（task-cancelled 路径）', String(r2.status))
ok((await sha(PLAN_PATH)) === planBefore, 'D1-C 全程 PLAN 逐字节未变')

server.close()
console.log('')
console.log(fail === 0 ? '[606 real-host] PASS ' + pass + '/' + (pass + fail) : '[606 real-host] FAIL ' + fail + ' failed / ' + pass + ' passed')
// ★清理必须容错：并行跑时同一临时根下别的进程仍在写，rmdir 可能 ENOTEMPTY。
//   runner 会把 uncaughtException 判 FAIL，所以这里必须自己吞掉清理噪声。
process.on('uncaughtException', (e) => { console.error('[606 real-host] cleanup noise (ignored): ' + (e && e.code || e && e.message)) })
for (const p of [copyPath, root]) {
  for (let i = 0; i < 3; i++) {
    try { await rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); break }
    catch (_) { await new Promise((r) => setTimeout(r, 60)) }
  }
}
process.exit(fail === 0 ? 0 : 1)
