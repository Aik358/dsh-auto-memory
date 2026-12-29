// 2026-10-14: + migrate-upload (#397) and python-setup/config (#411); the exact route count lock remains.
import { apply, name, inject, GUIDANCE } from '../../lib/index.js'
// 2026-08-16: 适配 section→context 迁移 —— 静态纪律在 section(稳定锚), 动态记忆在 context(user-role 快照)

// T0: 与 isolation 系列一致,stub 掉真实网络(update-check/notices),避免测试进程被挂起 socket 拖住。
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

// 审查修复轮2:插件在 apply() 内注册进程级 uncaughtException 兜底会吞掉断言异常并让 interval 存活,
// 测试必须先注册硬失败出口,保证任何断言失败都立刻 exit 1 而不是挂住进程。
process.on('uncaughtException', (e) => { console.error('\n[SMOKE] FATAL uncaughtException:', (e && (e.stack || e.message)) || e); process.exit(1) })
process.on('unhandledRejection', (r) => { console.error('\n[SMOKE] FATAL unhandledRejection:', (r && (r.stack || r.message)) || r); process.exit(1) })

// 审查修复轮2:集中记忆根与用户级目录显式覆盖到临时目录 ——
// '~' 按真实 homedir 展开,仅设 DSH_HOME 挡不住迁移/写入穿进真实用户记忆(复审轮已证实该泄漏)。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
const smkWs = mkdtempSync(path.join(tmpdir(), 'dam-smoke-'))
const smkHome = path.join(smkWs, '.dsh-home')
mkdirSync(smkHome, { recursive: true })
writeFileSync(path.join(smkHome, 'dsh-auto-memory.json'), JSON.stringify({
  memoryRoot: path.join(smkWs, '.memory-root'),
  userMemoryDir: path.join(smkWs, '.user-root'),
  projectMemoryDir: '.project-memory',
  externalSources: {},
  memoryWriteFallbackMode: 'legacy',
  projectionMode: 'legacy_files',
}), 'utf8')
process.env.DSH_HOME = smkHome
// 唯一标记:每次运行不同 nonce,使"真实文件不含本 run 写入"可被精确断言
const smkNonce = 'smk' + Date.now() + 'x'
const smkToday = (() => { const d = new Date(); if (d.getHours() * 60 + d.getMinutes() < 450) d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })() // 与引擎 memToday 同界(dayBoundaryMinutes=450,07:30 前归前一天;修复凌晨窗口 flake)
const realArkToday = path.join(homedir(), '.dsh', 'memory', 'workspaces', '--D--Ark9Tools--', smkToday)

const registeredTools = []
const registeredRoutes = []
const sections = []
const contexts = []
const effects = []
// T0: 收集 effect disposer, 测试结束统一执行 —— 否则插件 interval(retry/heartbeat/notices)会让进程无法自然退出。
const effectDisposers = []

const ctx = {
  get(service) { return undefined },
  on() { return () => {} },
  effect(fn, label) { effects.push(label); if (typeof fn === 'function') effectDisposers.push(fn); return () => {} },
  systemPrompt: {
    section(section) { sections.push(section); return () => {} },
    context(context) { contexts.push(context); return () => {} },
  },
  tools: { register(def) { registeredTools.push(def); return () => {} } },
  webServer: { register(route) { registeredRoutes.push(route); return () => {} } },
}

apply(ctx, {})

// 审查修复轮2:先经 config 路由 await loadConfig,再执行任何工具调用,
// 消除"首个调用按默认 '~'(真实 homedir) 解析路径"的竞态(本测试污染真实记忆的根因)。
const configRouteEarly = registeredRoutes.find((r) => r.path === '/api/dsh-auto-memory/config')
let cfgBody
await configRouteEarly.handler({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' }, method: 'GET', url: '/api/dsh-auto-memory/config' }, { writeHead() {}, end(b) { cfgBody = JSON.parse(b) } })
if (cfgBody.config.memoryRoot.indexOf(smkWs) !== 0) throw new Error('memoryRoot not isolated to temp dir before execution: ' + cfgBody.config.memoryRoot)

console.log('name:', name, '| inject:', JSON.stringify(inject))
console.log('GUIDANCE head:', GUIDANCE.slice(0, 30) + '…')
console.log('sections:', sections.length, '| contexts:', contexts.length, '| effects:', JSON.stringify(effects))
console.log('tools:', registeredTools.map((t) => t.name).join(', '))
console.log('routes:', registeredRoutes.map((r) => r.path).join(', '))

// ★ T4（2026-09-19）：16 → 17 —— 新增 memory_procedure（procedure memory 的模型直写通路）。
//   该工具**无条件注册**（不像 expand/trace 受 boardMode=graph 闸门），故任何档位下都 +1。
if (registeredTools.length !== 22) throw new Error('expected 21 tools (… + v4-U6 memory_upgrade), got ' + registeredTools.length)
// ★ 召回统计（2026-09-22）：49 → 50 —— 新增只读路由 GET /recall-stats（面板「统计」页签的数据源）。
//   该路由**无条件注册**（不受任何开关闸门约束），故任何档位下都 +1。
// ★ 记忆工作台（2026-09-24）：54 → 55 —— 新增 POST /workbench（工作台三重校验诊断/修复；
//   前端居中弹窗向导的数据源）。同样**无条件注册**，故任何档位下都 +1。
// ★ Teamwork B10（2026-09-26）：56 → 57 —— 新增 GET /team-state（团队线状态快照；
//   前端「团队」页签唯一数据源）。同样**无条件注册**（teamEnabled=false 时也返回 200），故任何档位下都 +1。
//   判据（判据本身不变，只是计数随新增路由更新）：本文件 count 守卫 = 全量无条件路由条数。
// ★2026-09-27：65 → 66（/team-compliance 落线）
// ★2026-09-28 计数演进：67→68（新增 skin-library-fetch）。
// ★2026-10-02 计数演进：69→70（审计修复批 #174 新增 POST /team-control；loopback-only，
//   teamEnabled=false 时返回 409 但**仍无条件注册**，故任何档位下都 +1）。
// ★issue #211（2026-10-04）计数演进：70→71（新增 POST /python-setup/uninstall —— Python 引擎卸载，
//   loopback-only，pythonBackendEnabled=false 时也**无条件注册**并可用，故任何档位下都 +1）。
// ★R158（2026-10-31）：80 → 82（新增 team-pause / team-upgrade）。
if (registeredRoutes.length !== 89) throw new Error('expected 89 routes, got ' + registeredRoutes.length)
if (sections.length !== 1) throw new Error('expected 1 prompt section (static rules)')
// 2026-12-26：M6 尾注改由 agent/pre-step 独立消息投递（不再注册 dsh:m6-reference-tail-pre context 面）。
if (contexts.length !== 1) throw new Error('expected 1 dynamic context (memory snapshot; M6 recall tail moved to agent/pre-step), got ' + contexts.length)

// ---- tool shape ----
const log = registeredTools.find((t) => t.name === 'memory_log')
if (!log.parameters || log.parameters.type !== 'object' || !log.parameters.properties.note) throw new Error('memory_log parameters malformed')
if (typeof log.execute !== 'function' || typeof log.output.render !== 'function') throw new Error('memory_log contract broken')

// ---- execute memory_log:工作区键仍用真实 cwd 形态,但集中记忆根已隔离到临时目录(见文件头配置) ----
const agent = { session: { header: { cwd: 'D:\\Ark9Tools' } } }
const smkNote = '冒烟测试(' + smkNonce + '): 持久化插件包 host 半验证通过(apply/工具/注入契约全部正常)。'
const r1 = await log.execute({ note: smkNote }, { agent })
console.log('\nmemory_log →', r1)
// 第一组（Memory V2 默认契约）：显式切到 inbox 档时，无 eventId 的 memory_log 写 Inbox 返回 recordId，且不写今日 .md 日报。
{
  const cfgRoute = registeredRoutes.find((r) => r.path === '/api/dsh-auto-memory/config')
  const postCfg = async (patch) => {
    let b
    await cfgRoute.handler({
      socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
      method: 'POST', url: '/config',
      [Symbol.asyncIterator]() { return (async function* () { yield Buffer.from(JSON.stringify(patch)) })() },
    }, { writeHead() {}, end(x) { b = JSON.parse(x) } })
    return b
  }
  await postCfg({ memoryWriteFallbackMode: 'inbox' })
  await new Promise((r) => setTimeout(r, 150))
  const inboxNonce = smkNonce + '-inbox'
  const rInbox = await log.execute({ note: 'inbox 默认档探针 ' + inboxNonce }, { agent })
  if (!/recordId=rec_[0-9a-f]+/.test(String(rInbox))) throw new Error('inbox fallback must return recordId, got: ' + String(rInbox).slice(0, 200))
  const tempInboxFile = path.join(smkWs, '.memory-root', '--D--Ark9Tools--', 'inbox', 'inbox-records.json')
  if (!existsSync(tempInboxFile) || !readFileSync(tempInboxFile, 'utf8').includes(inboxNonce)) throw new Error('inbox-records.json missing inbox nonce')
  await postCfg({ memoryWriteFallbackMode: 'legacy' })
  await new Promise((r) => setTimeout(r, 150))
}

// ---- execute memory_status ----
const status = registeredTools.find((t) => t.name === 'memory_status')
const r2 = await status.execute({}, { agent })
console.log('\nmemory_status_pre →\n' + r2)

// ---- static rules section (byte-stable anchor) ----
const provider = sections[0].text
const staticA = provider()
const staticB = provider()
if (staticA !== staticB) throw new Error('static rules section must be byte-stable across calls')
if (!staticA.includes('[记忆写入纪律')) throw new Error('static section missing write discipline')
if (staticA.includes('<memory_system>')) throw new Error('static section must not carry dynamic <memory_system> block')
console.log('\nstatic section length:', staticA.length, '| byte-stable:', staticA === staticB)

// ---- dynamic memory context (user-role snapshot) ----
const ctxProvider = contexts[0].text
if (ctxProvider({}) !== '') throw new Error('context must be empty without agent')
const dyn = ctxProvider({ agent })
console.log('dynamic context length:', dyn.length)
console.log('dynamic context head:', dyn.slice(0, 120).replace(/\n/g, '⏎'))
if (!dyn.includes('<memory_system>')) throw new Error('dynamic context missing memory_system block')
if (!dyn.includes('自动记忆已启用')) throw new Error('dynamic context missing status line')
if (dyn.includes('[记忆写入纪律')) throw new Error('dynamic context must not duplicate static rules')

// 审查修复轮2:真实用户记忆零污染验证 —— 本 run 的 nonce 不得出现在真实集中记忆文件中,
// 且必须落在临时 memoryRoot 内(构造上隔离 + 结果双重验证,不受并发写入干扰)。
{
  if (existsSync(realArkToday)) {
    let realText = ''
    try { realText = readFileSync(realArkToday, 'utf8') } catch (e) {}
    if (realText.includes(smkNonce)) throw new Error('smoke test wrote into REAL user memory file: ' + realArkToday)
  }
  const tempCentral = path.join(smkWs, '.memory-root', '--D--Ark9Tools--', smkToday + '.md')
  if (!existsSync(tempCentral)) throw new Error('expected smoke log in temp memory root, missing: ' + tempCentral)
  if (!readFileSync(tempCentral, 'utf8').includes(smkNonce)) throw new Error('temp log missing nonce')
  // 真实 workspaces 根不得新增 dam-smoke-* 条目
  const realWsRoot = path.join(homedir(), '.dsh', 'memory', 'workspaces')
  if (existsSync(realWsRoot)) {
    const leaked = readdirSync(realWsRoot).filter((n) => n.includes('dam-smoke-'))
    if (leaked.length) throw new Error('smoke test leaked workspace dirs: ' + leaked.join(', '))
  }
}

// T0: 正式结算插件 effect —— effect(setup) 是工厂:调用后返回真正的 disposer 再执行。
for (const setup of effectDisposers) {
  try { const teardown = typeof setup === 'function' ? await setup() : undefined; if (typeof teardown === 'function') await teardown() } catch (e) {}
}
try { rmSync(smkWs, { recursive: true, force: true }) } catch (e) {}

console.log('\n✅ smoke test passed (isolated temp memory roots, real user memory untouched)')
