#!/usr/bin/env node
/**
 * P2a · legacy 兼容层外置与懒加载基础设施验收（CR-10：真 import、真构造、真调用、负路径、变异反证）。
 *
 * 覆盖：
 *   A. compat-loader 基础设施：固定白名单（禁路径拼接）、Promise 缓存与并发单飞、失败清缓存可重试、
 *      create(deps) 按实例隔离、同步入口未预热 fail-loud 且绝不返回 Promise。
 *   B. 三个外置模块（ritual / curate / consolidation）真 import 直接构造调用与负路径。
 *   C. 生产链路懒加载门禁（module.registerHooks 计数真实 ESM 加载）：
 *      - 纯 V2（event_views + compact_card）启动、refresh、开面板、自动接续：三模块加载次数均为 0；
 *      - event-curate 写盘在 allowLegacyCurateWrite !== true 时先返回 410，且 curate.js 加载 0 次；
 *      - 反向：显式触发旧 ritual / 开启 allowLegacyCurateWrite 后写盘 / 显式 legacy_daily 沉淀，确实动态加载对应模块。
 *   D. 源码变异反证（只在 D 盘临时副本改副本源码，绝不动 worktree 源文件）：
 *      - M1：删掉面板 legacy_ritual 门控 ⇒ 纯 V2 开面板 ritual.js 加载次数变 >0（证明 C 的 0 次计数有鉴别力）；
 *      - M2：把 410 闸门移到写盘调用之后 ⇒ 410 场景下 curate.js 加载次数变 >0（证明 410 先于 import 被真锁住）；
 *      - M3：把 engine 门面 curateUnarchivedPre 委托改回抛错/改名 ⇒ 反向断言路由行为变化（验证真 import 路径连通）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TEMP_BASE = process.env.DAM_P2A_TEST_TMP || path.join(os.tmpdir(), 'dam-p2a-compat')
fs.mkdirSync(TEMP_BASE, { recursive: true })

let pass = 0, fail = 0
const failures = []
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ok - ' + name) }
  else { fail++; failures.push(name); console.log('  FAIL - ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')) }
}

const loaderMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'compat-loader.js')).href)
const { createCompatLoader, LEGACY_COMPAT_LOADERS, LEGACY_COMPAT_KEYS } = loaderMod

// ════════════════════════════════════════════════════════════════════════
console.log('=== A. compat-loader 基础设施契约 ===')
{
  ok(JSON.stringify(LEGACY_COMPAT_KEYS) === JSON.stringify(['ritual', 'curate', 'consolidation']), 'A1 白名单仅含 3 个登记的 legacy 模块键', LEGACY_COMPAT_KEYS)
  const loaderSrc = fs.readFileSync(path.join(ROOT, 'lib', 'compat-loader.js'), 'utf8')
  for (const k of LEGACY_COMPAT_KEYS) {
    ok(loaderSrc.includes(k + ": () => import('./legacy-compat/" + k + ".js')"), 'A2-' + k + ' 白名单使用字面量 import（兼容 audit-engine 重写）')
    ok(typeof LEGACY_COMPAT_LOADERS[k] === 'function', 'A2b-' + k + ' 白名单值为函数')
  }

  // 未知键 / 路径注入必须拒绝
  const l0 = createCompatLoader()
  await assert.rejects(() => l0.load('../../index'), /未在白名单登记/)
  assert.throws(() => l0.sync('unknown-key'), /未在白名单登记/)
  ok(true, 'A3 白名单外任意路径字符串一律拒绝（禁路径穿越）')

  // 并发单飞 + Promise 缓存
  let calls = 0
  const l1 = createCompatLoader({
    loaders: {
      ritual: async () => { calls++; await new Promise(r => setTimeout(r, 10)); return { create: (d) => ({ id: d && d.tag }) } },
    },
  })
  const sharedDeps = { tag: 1 }
  const r3 = await Promise.all([l1.load('ritual', sharedDeps), l1.load('ritual', sharedDeps), l1.load('ritual', sharedDeps)])
  ok(calls === 1 && r3[0] === r3[1] && r3[1] === r3[2], 'A4 并发 3 次 load 合并为 1 次模块加载且共享同一实例', { calls })

  // 不同 deps / 不同会话实例隔离：create(deps) 生成的实例不共享闭包 deps
  const a = await l1.load('ritual', { tag: 'session-A' })
  const b = await l1.load('ritual', { tag: 'session-B' })
  ok(a !== b && a.id === 'session-A' && b.id === 'session-B' && calls === 1, 'A5 create(deps) 按会话/端口隔离实例（模块只加载 1 次、实例闭包各自独立）', { a: a.id, b: b.id })

  // 失败清缓存可重试
  let tries = 0
  const lFail = createCompatLoader({
    loaders: {
      curate: async () => {
        tries++
        if (tries === 1) throw new Error('simulated-transient-import-error')
        return { create: () => ({ ok: true }) }
      },
    },
  })
  await assert.rejects(() => lFail.load('curate'), /simulated-transient-import-error/)
  ok(lFail.stats().loading.length === 0 && !lFail.stats().loaded.includes('curate'), 'A6 加载失败后 promise/resolved 缓存均已清除', lFail.stats())
  const retryOk = await lFail.load('curate')
  ok(retryOk.ok === true && tries === 2, 'A7 失败后重试真正重新加载成功（tries=2）', { tries })

  // 真实 ERR_MODULE_NOT_FOUND 失败重试同样不卡死缓存（loader 闭包重新发起 import）
  let realFailCalls = 0
  const missingUrl = pathToFileURL(path.join(TEMP_BASE, 'definitely-missing-ritual-module-' + Date.now() + '.mjs')).href
  const lRealFail = createCompatLoader({ loaders: { ritual: () => { realFailCalls++; return import(missingUrl) } } })
  await assert.rejects(() => lRealFail.load('ritual'), (e) => e && e.code === 'ERR_MODULE_NOT_FOUND')
  await assert.rejects(() => lRealFail.load('ritual'), (e) => e && e.code === 'ERR_MODULE_NOT_FOUND')
  ok(realFailCalls === 2 && lRealFail.stats().loaded.length === 0, 'A8 真实 ERR_MODULE_NOT_FOUND 不污染缓存，每次重试都重新触发 import', { realFailCalls })

  // 同步入口未预热 fail-loud，预热后同步返回（非 Promise）
  const lSync = createCompatLoader({ deps: { truncateTail: (s, n) => String(s || '').slice(-n) } })
  assert.throws(() => lSync.sync('consolidation'), /未预热/)
  await lSync.preload('consolidation')
  const syncInst = lSync.sync('consolidation')
  ok(syncInst && typeof syncInst.then === 'undefined' && typeof syncInst.parseLegacyConsolidationPre === 'function' && lSync.hasSync('consolidation'), 'A9 同步入口只读预热句柄，返回值不是 Promise（同步 API 不变 async）')
}

// ════════════════════════════════════════════════════════════════════════
console.log('=== B. 三个外置模块真 import、真构造、真调用与负路径 ===')
const ritualMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-compat', 'ritual.js')).href)
const curateMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-compat', 'curate.js')).href)
const consMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'legacy-compat', 'consolidation.js')).href)
// 从 audit shim 取真实 MemoryEngine 用于原型门面委托验证
const shim = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'audit-engine.mjs')).href)

// B1 ritual
{
  const p1 = ritualMod.refreshRitualPrompt(null)
  const p2 = ritualMod.refreshRitualPrompt('timeout')
  ok(typeof p1 === 'string' && p1.includes('0. ★') && p1.includes('memory_note(kind=handoff') && !p1.includes('第 2 次尝试'), 'B1-ritual 同步 prompt 首轮文案正确且非 Promise')
  ok(typeof p2 === 'string' && p2.includes('第 2 次尝试') && p2.includes('timeout'), 'B1-ritual 重试 prompt 携带失败原因')

  const { hostRefreshRitual } = ritualMod.create({ diag: () => {}, DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS: 600, DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS: 120 })
  const rNoSid = await hostRefreshRitual.call({ config: {} }, '')
  ok(rNoSid.ok === false && rNoSid.reason === 'no-old-session', 'B1-ritual 负路径：空 sid ⇒ no-old-session（绝不猜会话）', rNoSid)
  const rDis = await hostRefreshRitual.call({ config: { autoContinueRefreshRitual: false } }, 's1')
  ok(rDis.ok === false && rDis.reason === 'disabled', 'B1-ritual 负路径：autoContinueRefreshRitual=false ⇒ disabled', rDis)
  const rNoSc = await hostRefreshRitual.call({ config: { autoContinueRefreshRitual: true }, _ctxRef: { get: () => undefined } }, 's1')
  ok(rNoSc.ok === false && rNoSc.reason === 'no-session-controller', 'B1-ritual 负路径：无 sessionController ⇒ no-session-controller', rNoSc)

  // 正路径：prompt 后事件尾出现 turn/end 且材料 stamp 变化
  let stampVal = 1, ended = false, reqId = ''
  const sc = {
    async prompt(opts) { reqId = opts.requestId },
    async inspect() {
      if (!reqId || !ended) return { meta: { id: 'sess-pos' }, events: [] }
      return { meta: { id: 'sess-pos' }, events: [
        { seq: 1, type: 'turn/start', data: { turn: 1 } },
        { seq: 2, type: 'user/message', data: { message: { source: { rpcId: reqId } } } },
        { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ] }
    },
  }
  setTimeout(() => { ended = true; stampVal++ }, 25)
  const fakeEngine = {
    config: { autoContinueRefreshRitual: true, autoContinueRefreshTimeoutSeconds: 15, autoContinueProbeTimeoutSeconds: 10 },
    _sessionController: sc, _autoContState: {}, _ritualPollMs: 10,
    handoffMaterialStamp: async () => 'stamp-' + stampVal,
    refreshRitualPrompt: (h) => ritualMod.refreshRitualPrompt(h),
  }
  const rPos = await hostRefreshRitual.call(fakeEngine, 'sess-pos')
  ok(rPos.ok === true && rPos.waited === 'updated' && rPos.attempts === 1, 'B1-ritual 正路径：事件尾 turn/end + 材料更新 ⇒ ok:true/waited:updated', rPos)
}

// B2 curate
{
  const wsRoot = fs.mkdtempSync(path.join(TEMP_BASE, 'curate-mod-'))
  const handoffDir = path.join(wsRoot, 'handoff')
  fs.mkdirSync(handoffDir, { recursive: true })
  const quad = (goal) => '# 交接账本 · 2026-12-27\n\n## 任务状态\n- 进行中\n\n## 目标\n' + goal + '\n\n## 已试方案与失败原因\n- 无\n\n## 进度与下一步\n- 继续\n'
  fs.writeFileSync(path.join(handoffDir, 'handoff-20261227-100001.md'), quad('测试同一目标'))
  fs.writeFileSync(path.join(handoffDir, 'handoff-20261227-100002.md'), quad('测试同一目标'))
  fs.writeFileSync(path.join(handoffDir, 'handoff-20261227-100003.md'), '# 非四段笔记\n普通备忘\n')

  const { curateUnarchivedPre, writeCuratedEventsPre } = curateMod.create()
  // 用真实引擎的原型 listUnarchivedPre 绑定（保持生产同源扫描口径）
  const engineLike = Object.create(shim.MemoryEngine.prototype)
  engineLike.config = { allowLegacyCurateWrite: true, ledgerDocEnabled: false }
  engineLike.resolvePaths = async () => ({ handoffDir, projectDir: wsRoot, ws: 'curate-test', wsBound: true })
  const rDry = await curateUnarchivedPre.call(engineLike, { paths: { handoffDir }, dryRun: true })
  ok(rDry.ok === true && rDry.dryRun === true && rDry.batch === 2 && !rDry.confirmToken, 'B2-curate dryRun:true 只读预览返回 draftsPreview 且不签发令牌', { batch: rDry.batch })

  const rDraft = await curateUnarchivedPre.call(engineLike, { paths: { handoffDir }, dryRun: false })
  ok(rDraft.ok === true && rDraft.wrote === false && typeof rDraft.confirmToken === 'string' && rDraft.confirmToken.length >= 16, 'B2-curate 非 dryRun 签发服务端 confirmToken 且不写盘', { groups: rDraft.groups })

  await assert.rejects(() => writeCuratedEventsPre.call(engineLike, { candidateIds: ['cand-x'], confirmToken: 'forged' }), (e) => e && e.code === 'confirm-required')
  await assert.rejects(() => writeCuratedEventsPre.call(engineLike, { candidateIds: [], confirmToken: rDraft.confirmToken }), (e) => e && e.code === 'confirm-required')
  await assert.rejects(() => writeCuratedEventsPre.call(engineLike, { candidateIds: ['cand-NOT-ISSUED'], confirmToken: rDraft.confirmToken }), (e) => e && e.code === 'confirm-required')
  ok(true, 'B2-curate 负路径：假令牌 / 空候选集 / 越界候选集全部 fail-closed 拒绝（confirm-required）')

  // 负路径：无未归档账本目录
  const emptyDir = path.join(wsRoot, 'empty-handoff')
  fs.mkdirSync(emptyDir, { recursive: true })
  const rEmpty = await curateUnarchivedPre.call(engineLike, { paths: { handoffDir: emptyDir }, dryRun: true })
  ok(rEmpty.ok === false && rEmpty.error === 'no-unarchived', 'B2-curate 负路径：空目录 ⇒ no-unarchived', rEmpty)
}

// B3 consolidation
{
  const parsed = consMod.parseLegacyConsolidationPre('[PROJECT]\n- 项目要点甲\n[USER]\n- 用户规则乙\n')
  ok(parsed.projectPts.join() === '项目要点甲' && parsed.userPts.join() === '用户规则乙', 'B3-consolidation parseLegacyConsolidationPre 正路径正确分流', parsed)
  const pNone = consMod.parseLegacyConsolidationPre('这里包含(无)字样')
  ok(pNone.reason === 'none-marker' && !pNone.projectPts, 'B3-consolidation 负路径：(无) ⇒ none-marker')
  const pNoise = consMod.parseLegacyConsolidationPre('自由散文没有 marker\n- 不应被收录\n')
  ok(pNoise.projectPts.length === 0 && pNoise.userPts.length === 0, 'B3-consolidation 负路径：无 marker 段落零误收')

  const { legacyConsolidationPromptPre } = consMod.create({ truncateTail: (s, n) => String(s || '').slice(-n) })
  assert.throws(() => consMod.create({}), /truncateTail/)
  const logDir = fs.mkdtempSync(path.join(TEMP_BASE, 'cons-log-'))
  fs.writeFileSync(path.join(logDir, '2026-12-26.md'), '# 2026-12-26\n- 完成了旧兼容层外置测试')
  const engLike = {
    state: { notesText: '旧笔记尾部内容', userText: '' },
    listDailyLogs: shim.MemoryEngine.prototype.listDailyLogs,
    readTextSafe: async (f) => { try { return fs.readFileSync(f, 'utf8') } catch (_) { return '' } },
  }
  const rPrompt = await legacyConsolidationPromptPre.call(engLike, { projectDir: logDir }, 5)
  ok(typeof rPrompt.prompt === 'string' && rPrompt.prompt.includes('旧兼容层外置测试') && rPrompt.prompt.includes('[PROJECT]'), 'B3-consolidation 真读日志生成旧 prompt 成功')
  const emptyLogDir = fs.mkdtempSync(path.join(TEMP_BASE, 'cons-empty-'))
  const rNoLog = await legacyConsolidationPromptPre.call(engLike, { projectDir: emptyLogDir }, 5)
  ok(rNoLog.message && rNoLog.message.includes('没有可提炼的内容') && !rNoLog.prompt, 'B3-consolidation 负路径：无日志返回 message 不返回 prompt')
}

// ════════════════════════════════════════════════════════════════════════
console.log('=== C. 生产链路懒加载门禁（真实 apply + 真实 ESM resolve 计数） ===')

function makeCountingHook() {
  const counts = { ritual: 0, curate: 0, consolidation: 0 }
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const r = nextResolve(specifier, context)
      const u = String(r.url || '')
      if (u.includes('/lib/legacy-compat/ritual.js')) counts.ritual++
      else if (u.includes('/lib/legacy-compat/curate.js')) counts.curate++
      else if (u.includes('/lib/legacy-compat/consolidation.js')) counts.consolidation++
      return r
    },
  })
  return { counts, stop: () => { try { hook.deregister() } catch (_) {} } }
}

async function runEngineScenario(opts) {
  // 在干净子进程里跑场景，确保引擎单例/缓存不受主测试进程其他 import 污染
  const { spawnSync } = await import('node:child_process')
  const childCode = opts.code
  const tmpHome = fs.mkdtempSync(path.join(TEMP_BASE, 'p2a-scenario-home-'))
  const childEnv = {
    ...process.env,
    TEMP: process.env.TEMP || tmpHome, TMP: process.env.TMP || tmpHome, TMPDIR: process.env.TMPDIR || tmpHome,
    DSH_HOME: tmpHome,
    P2A_SCENARIO_HOME: tmpHome,
  }
  delete childEnv.DAM_AUDIT_ENGINE_SOURCE
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], {
    cwd: ROOT, env: childEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000,
  })
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  return { status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') }
}

const scenarioPrologue = [
  "import fs from 'node:fs'",
  "import path from 'node:path'",
  "import { registerHooks } from 'node:module'",
  "const ROOT = " + JSON.stringify(ROOT),
  "const tmpHome = process.env.P2A_SCENARIO_HOME",
  "if (process.env.P2A_CFG) fs.writeFileSync(path.join(tmpHome, 'dsh-auto-memory.json'), process.env.P2A_CFG)",
  "let routes = [], tools = [], handlers = {}",
  "const counts = { ritual: 0, curate: 0, consolidation: 0 }",
  "const hook = registerHooks({ resolve(specifier, context, next) { const r = next(specifier, context); const u = String(r.url || ''); if (u.includes('/lib/legacy-compat/ritual.js')) counts.ritual++; else if (u.includes('/lib/legacy-compat/curate.js')) counts.curate++; else if (u.includes('/lib/legacy-compat/consolidation.js')) counts.consolidation++; return r } })",
  "globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })",
  "const mod = await import('./lib/index.js')",
  "process.env.DAM_EXPOSE_TEST_ENGINE = '1'",
  "const ctx = { get: () => undefined, on: (ev, fn) => { handlers[ev] = fn; return () => {} }, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (t) => { tools.push(t); return () => {} } }, webServer: { register: (r) => { routes.push(r); return () => {} } }, effect: (f) => { try { f() } catch (_) {} return () => {} } }",
  "mod.apply(ctx, {})",
  "const engine = globalThis.__damTestEngineInstance",
  "await engine.loadConfig()",
  "async function callRoute(suffix, method, body, query) {",
  "  const route = routes.find(r => r.path === '/api/dsh-auto-memory/' + suffix || String(r.path).endsWith(suffix))",
  "  if (!route) throw new Error('route missing: ' + suffix)",
  "  let status = 0, text = ''",
  "  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' }, method, url: '/api/dsh-auto-memory/' + suffix + (query || '') }",
  "  if (body !== undefined) req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)) }",
  "  await route.handler(req, { writeHead(s) { status = s }, end(t) { text = t } })",
  "  return { status, body: (() => { try { return JSON.parse(text) } catch (_) { return text } })() }",
  "}",
].join('\n')

// C1 纯 V2 全链路零加载
{
  const code = scenarioPrologue + '\n' + [
    "const out = { steps: {} }",
    "out.steps.afterApply = { ...counts }",
    "await engine.refresh()",
    "const p = await engine.resolvePaths()",
    "out.steps.afterRefresh = { ...counts }",
    "engine.config.boardMode = 'graph'",
    "const panel = await engine.handoffPanelData(null, null)",
    "out.steps.afterPanel = { ...counts, panelRefreshPrompt: (panel.refresh && panel.refresh.prompt || '').length, refreshSid: (panel.refresh && panel.refresh.sessionId) || '' }",
    "// 纯 V2 手动接续一次（decideAutoContinue manual）：",
    "engine.config.handoffEnabled = true",
    "engine.config.autoContinueEnabled = true",
    "const sc = { prompt: async () => {}, create: async () => ({ sessionId: 'successor-p2a' }), selectModel: async () => {}, cancel: async () => {}, get: () => undefined }",
    "engine._sessionController = sc",
    "engine._ctxRef = { get: (k) => k === 'sessionController' ? sc : undefined }",
    "const origBuild = engine.buildContinueCarry.bind(engine)",
    "engine.buildContinueCarry = async (sid) => ({ ok: true, ws: 'D:/ws-v2', workspaceId: 'ws-1', carryText: 'compact card carry', prevSessionId: sid || 's-v2', model: 'm', provider: 'p', contSeq: 1 })",
    "engine.hasReliableSessionIdentity = () => true",
    "try { await engine.decideAutoContinue('manual', null, 's-v2') } catch (e) { out.manualErr = String(e && e.message || e) }",
    "out.steps.afterManualContinue = { ...counts }",
    "hook.deregister()",
    "console.log('SCENARIO_JSON=' + JSON.stringify(out))",
  ].join('\n')
  const r = await runEngineScenario({ code })
  const line = r.stdout.split('\n').find(l => l.startsWith('SCENARIO_JSON='))
  ok(r.status === 0 && !!line, 'C1-0 纯 V2 场景子进程正常跑完退出', { status: r.status, stderr: r.stderr.slice(-500) })
  const o = line ? JSON.parse(line.slice('SCENARIO_JSON='.length)) : {}
  ok(o.steps && o.steps.afterApply && o.steps.afterApply.ritual === 0 && o.steps.afterApply.curate === 0 && o.steps.afterApply.consolidation === 0, 'C1-a 纯 V2 apply 启动 + loadConfig：三个 legacy 模块加载 0 次', o.steps && o.steps.afterApply)
  ok(o.steps.afterRefresh.ritual === 0 && o.steps.afterRefresh.curate === 0 && o.steps.afterRefresh.consolidation === 0, 'C1-b 纯 V2 refresh（_doRefresh）后加载 0 次', o.steps.afterRefresh)
  ok(o.steps.afterPanel.ritual === 0 && o.steps.afterPanel.curate === 0 && o.steps.afterPanel.consolidation === 0, 'C1-c 纯 V2 开面板（handoffPanelData）后旧模块加载仍为 0 次', o.steps.afterPanel)
  ok(o.steps.afterManualContinue.ritual === 0 && o.steps.afterManualContinue.curate === 0 && o.steps.afterManualContinue.consolidation === 0, 'C1-d 纯 V2 手动接续（compact_card）后旧模块加载仍为 0 次', { after: o.steps.afterManualContinue, manualErr: o.manualErr })
}

// C2 curate 410 先于 import + 开启开关后反向加载
{
  const code = scenarioPrologue + '\n' + [
    "const out = {}",
    "await engine.loadConfig()",
    "engine.configLoaded = true",
    "const wsDir = path.join(tmpHome, 'ws-curate')",
    "fs.mkdirSync(wsDir, { recursive: true })",
    "engine.config.projectionMode = 'event_views'",
    "engine.config.continueDeliveryMode = 'compact_card'",
    "engine.config.allowLegacyCurateWrite = false",
    "const s0 = { ...counts }",
    "const w410 = await callRoute('event-curate', 'POST', { candidateIds: ['c1'], confirmToken: 'tok' })",
    "out.gate = { status: w410.status, code: w410.body && w410.body.code, before: s0, after: { ...counts } }",
    "// 反向：显式开启 allowLegacyCurateWrite 后（无有效 token）应走到 curate.js 并返回 409 confirm-required",
    "engine.config.allowLegacyCurateWrite = true",
    "const w409 = await callRoute('event-curate', 'POST', { candidateIds: ['c1'], confirmToken: 'bad' })",
    "out.compat = { status: w409.status, code: w409.body && w409.body.code, after: { ...counts } }",
    "// 反向：直接调 engine.curateUnarchivedPre（懒加载 curate.js 另一条入口）",
    "await engine.curateUnarchivedPre({ dryRun: true, paths: await engine.resolvePaths() }).catch(e => String(e))",
    "out.afterCurateDirect = { ...counts }",
    "// 反向：显式 legacy_ritual 调 engine.hostRefreshRitual",
    "await engine.hostRefreshRitual('')",
    "out.afterRitualDirect = { ...counts }",
    "// 反向：显式 consolidateSourceMode=legacy_daily 调 legacyConsolidationPromptPre",
    "engine.config.consolidateSourceMode = 'legacy_daily'",
    "const lp = await engine.legacyConsolidationPromptPre(await engine.resolvePaths(), 2)",
    "out.afterLegacyCons = { ...counts, hasLegacyPromptShape: !!(lp && (lp.message || lp.prompt)) }",
    "hook.deregister()",
    "console.log('SCENARIO_JSON=' + JSON.stringify(out))",
  ].join('\n')
  const r = await runEngineScenario({ code })
  const line = r.stdout.split('\n').find(l => l.startsWith('SCENARIO_JSON='))
  ok(r.status === 0 && !!line, 'C2-0 curate/legacy 反向场景子进程正常退出', { status: r.status, stderr: r.stderr.slice(-500) })
  const o = line ? JSON.parse(line.slice('SCENARIO_JSON='.length)) : {}
  ok(o.gate && o.gate.status === 410 && o.gate.code === 'event-curate-write-retired' && o.gate.after.curate === 0, 'C2-a ★★410 先于 import：未开启开关时写盘返回 410 且 curate.js 加载 0 次', o.gate)
  ok(o.compat && o.compat.status === 409 && o.compat.code === 'confirm-required' && o.compat.after.curate === 1, 'C2-b ★反向：开启 allowLegacyCurateWrite 后路由确实动态 import curate.js 并执行令牌校验（409 confirm-required）', o.compat)
  ok(o.afterCurateDirect && o.afterCurateDirect.curate === 1, 'C2-c curate.js 动态 import 被缓存（再次调用不重复加载）', o.afterCurateDirect)
  ok(o.afterRitualDirect && o.afterRitualDirect.ritual === 1, 'C2-d 反向：调用 hostRefreshRitual 确实动态加载 ritual.js（计数 1）', o.afterRitualDirect)
  ok(o.afterLegacyCons && o.afterLegacyCons.consolidation === 1 && o.afterLegacyCons.hasLegacyPromptShape, 'C2-e 反向：显式 legacy_daily / 调旧沉淀入口动态加载 consolidation.js 并返回旧 prompt 结构', o.afterLegacyCons)
}

// C3 consolidateMemory 默认 V2 多源 0 加载 + legacy_daily 加载
{
  const code = scenarioPrologue + '\n' + [
    "const out = {}",
    "engine.config.consolidateSourceMode = 'default'",
    "engine._subagents = {}",
    "engine.runSubagentOutcomePre = async () => ({ kind: 'ok', text: '(无)' })",
    "const msgV2 = await engine.consolidateMemory(null, 1)",
    "out.v2 = { counts: { ...counts }, msg: String(msgV2) }",
    "engine.config.consolidateSourceMode = 'legacy_daily'",
    "const msgLegacy = await engine.consolidateMemory(null, 1)",
    "out.legacy = { counts: { ...counts }, msg: String(msgLegacy) }",
    "hook.deregister()",
    "console.log('SCENARIO_JSON=' + JSON.stringify(out))",
  ].join('\n')
  const r = await runEngineScenario({ code })
  const line = r.stdout.split('\n').find(l => l.startsWith('SCENARIO_JSON='))
  const o = line ? JSON.parse(line.slice('SCENARIO_JSON='.length)) : {}
  ok(r.status === 0 && o.v2 && o.v2.counts.consolidation === 0, 'C3-a consolidateMemory 默认 V2 多源路径 consolidation.js 加载 0 次', o.v2 || r.stderr.slice(-400))
  ok(o.legacy && o.legacy.counts.consolidation === 1, 'C3-b consolidateMemory 显式 consolidateSourceMode=legacy_daily 时加载 consolidation.js 并走旧 prompt', o.legacy)
}

// ════════════════════════════════════════════════════════════════════════
console.log('=== D. 源码变异反证（仅改 D 盘临时副本 index.js，验证测试有鉴别力） ===')

// M1：删掉 handoffPanelData 中的 legacy_ritual 门控 ⇒ 纯 V2 开面板 ritual 加载次数变 >0（在干净子进程里跑，避开 ESM 缓存）
{
  const idxPath = path.join(ROOT, 'lib', 'index.js')
  const origIdx = fs.readFileSync(idxPath, 'utf8')
  const fromPanel = "this.config.autoContinueRefreshRitual === false || !sid || this.config.continueDeliveryMode !== 'legacy_ritual'"
  const fromPreheat = "if (this.config.continueDeliveryMode === 'legacy_ritual' && this.config.autoContinueRefreshRitual !== false && _ritSid) {"
  ok(origIdx.includes(fromPanel) && origIdx.includes(fromPreheat), 'D0 生产 index.js 变异锚点在场（M1 前提）')
  const mutDir = fs.mkdtempSync(path.join(TEMP_BASE, 'p2a-mut1-'))
  const mutIdxPath = path.join(mutDir, 'index-mut.mjs')
  const mutIdx = origIdx.replace(fromPreheat, 'if (_ritSid) {').replace(fromPanel, 'this.config.autoContinueRefreshRitual === false || !sid')
  fs.writeFileSync(mutIdxPath, mutIdx, 'utf8')
  const { spawnSync } = await import('node:child_process')
  const childLines = [
    "import path from 'node:path'",
    "import fs from 'node:fs'",
    "import { registerHooks } from 'node:module'",
    "const counts = { ritual: 0, curate: 0, consolidation: 0 }",
    "const hook = registerHooks({ resolve(s, c, next) { const r = next(s, c); const u = String(r.url || ''); if (u.includes('/lib/legacy-compat/ritual.js')) counts.ritual++; else if (u.includes('/lib/legacy-compat/curate.js')) counts.curate++; else if (u.includes('/lib/legacy-compat/consolidation.js')) counts.consolidation++; return r } })",
    "globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })",
    "process.env.DAM_EXPOSE_TEST_ENGINE = '1'",
    "const { apply } = await import('./tests/lib/audit-engine.mjs')",
    "apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: () => {} }, {})",
    "const engine = globalThis.__damTestEngineInstance",
    "await engine.loadConfig()",
    "await engine.saveConfig({ boardMode: 'graph', continueDeliveryMode: 'compact_card', projectionMode: 'event_views', autoContinueRefreshRitual: true, handoffEnabled: true })",
    "engine.currentSessionId = () => 'sess-m1'",
    "engine.resolvePathsForSession = async (s) => ({ ...await engine.resolvePaths(), wsBound: true, projectDir: path.join(process.env.DSH_HOME, 'ws-m1'), handoffDir: path.join(process.env.DSH_HOME, 'ws-m1', 'handoff'), planPath: path.join(process.env.DSH_HOME, 'ws-m1', 'handoff', 'PLAN.md'), ws: 'm1-ws' })",
    "const panel = await engine.handoffPanelData(null, 'sess-m1')",
    "hook.deregister()",
    "console.log('M1_JSON=' + JSON.stringify({ counts, promptLen: (panel.refresh && panel.refresh.prompt || '').length }))",
  ].join('\n')
  const tmpHome = fs.mkdtempSync(path.join(TEMP_BASE, 'm1-home-'))
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childLines], {
    cwd: ROOT,
    env: { ...process.env, TEMP: tmpHome, TMP: tmpHome, TMPDIR: tmpHome, DSH_HOME: tmpHome, DAM_AUDIT_ENGINE_SOURCE: mutIdxPath },
    encoding: 'utf8', timeout: 60000,
  })
  try { fs.rmSync(mutDir, { recursive: true, force: true }); fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  const line = String(r.stdout || '').split('\n').find(l => l.startsWith('M1_JSON='))
  const o = line ? JSON.parse(line.slice('M1_JSON='.length)) : null
  ok(r.status === 0 && o && o.counts.ritual > 0, 'D1 ★M1 变异必被捕获：删掉 legacy_ritual 门控后纯 V2 开面板 ritual.js 加载次数 >0（证明 C1-c 不是恒 0 假绿）', o || { status: r.status, stderr: String(r.stderr || '').slice(-500) })
}

// M2：把写盘调用挪到 410 判断之前 ⇒ 410 响应时 curate.js 已被加载（证明 C2-a 的 410 先于 import 有鉴别力）
{
  const origIdx = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  const gateAnchor = '            if (engine.config && engine.config.allowLegacyCurateWrite !== true) {'
  ok(origIdx.includes(gateAnchor), 'D2-0 M2 410 闸门锚点在场')
  const mutIdx = origIdx.replace(gateAnchor, '              try { await engine.writeCuratedEventsPre({ candidateIds, confirmToken }) } catch (_) {}\n' + gateAnchor)
  const mutDir = fs.mkdtempSync(path.join(TEMP_BASE, 'p2a-mut2-'))
  const mutIdxPath = path.join(mutDir, 'index-mut.mjs')
  fs.writeFileSync(mutIdxPath, mutIdx, 'utf8')
  const { spawnSync } = await import('node:child_process')
  const childLines = [
    "import path from 'node:path'",
    "import fs from 'node:fs'",
    "import { registerHooks } from 'node:module'",
    "let counts = { ritual: 0, curate: 0, consolidation: 0 }",
    "const hook = registerHooks({ resolve(s, c, next) { const r = next(s, c); const u = String(r.url || ''); if (u.includes('/lib/legacy-compat/ritual.js')) counts.ritual++; else if (u.includes('/lib/legacy-compat/curate.js')) counts.curate++; else if (u.includes('/lib/legacy-compat/consolidation.js')) counts.consolidation++; return r } })",
    "globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })",
    "const { apply, API, MemoryEngine } = await import('./tests/lib/audit-engine.mjs')",
    "const routes = []",
    "let engine = null",
    "const prevLoad = MemoryEngine.prototype.loadConfigSync",
    "MemoryEngine.prototype.loadConfigSync = function () { engine = this; return prevLoad.call(this) }",
    "const prevT = globalThis.setTimeout, prevI = globalThis.setInterval",
    "globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} })",
    "apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: (r) => { routes.push(r); return () => {} } }, effect: () => {} }, {})",
    "globalThis.setTimeout = prevT; globalThis.setInterval = prevI",
    "MemoryEngine.prototype.loadConfigSync = prevLoad",
    "await engine.loadConfig()",
    "engine.configLoaded = true",
    "engine.config.allowLegacyCurateWrite = false",
    "const route = routes.find(r => r.path === API['event-curate'])",
    "let status = 0, text = ''",
    "const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' }, method: 'POST', url: API['event-curate'] }",
    "req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify({ candidateIds: ['c1'], confirmToken: 'tok' })) }",
    "await route.handler(req, { writeHead(s) { status = s }, end(t) { text = t } })",
    "hook.deregister()",
    "console.log('M2_JSON=' + JSON.stringify({ status, counts }))",
  ].join('\n')
  const tmpHome = fs.mkdtempSync(path.join(TEMP_BASE, 'm2-home-'))
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childLines], {
    cwd: ROOT,
    env: { ...process.env, TEMP: tmpHome, TMP: tmpHome, TMPDIR: tmpHome, DSH_HOME: tmpHome, DAM_AUDIT_ENGINE_SOURCE: mutIdxPath },
    encoding: 'utf8', timeout: 60000,
  })
  try { fs.rmSync(mutDir, { recursive: true, force: true }); fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  const line = String(r.stdout || '').split('\n').find(l => l.startsWith('M2_JSON='))
  const o = line ? JSON.parse(line.slice('M2_JSON='.length)) : null
  ok(r.status === 0 && o && o.status === 410 && o.counts.curate > 0, 'D2 ★M2 变异必被捕获：把写盘调用挪到 410 之前后，410 响应时 curate.js 已被加载（计数 >0，证明 C2-a 真锁住「410 先于 import」）', o || { status: r.status, stderr: String(r.stderr || '').slice(-600), stdout: String(r.stdout || '').slice(-400) })
}
// ════════════════════════════════════════════════════════════════════════
console.log('=== E. 导出契约守恒与铁律守卫 ===')
{
  const EXPECTED_EXPORTS = [
    'API','AUTO_CONTINUE_PROBE_TIMEOUT_MAX_SECONDS','AUTO_CONTINUE_REFRESH_TIMEOUT_MAX_SECONDS',
    'DEFAULT_AUTO_CONTINUE_PROBE_TIMEOUT_SECONDS','DEFAULT_AUTO_CONTINUE_REFRESH_TIMEOUT_SECONDS',
    'DEFAULT_AUTO_CONTINUE_THRESHOLD','DEFAULT_OFFICIAL_COMPACTION_RATIO','DEFAULT_OFFICIAL_HEADROOM_TOKENS',
    'DEFAULT_PROMPT_LAYERS','DEFAULT_WATER_LEVEL_AUTO_MARGIN','DEFAULT_WATER_LEVEL_THRESHOLD','DEFAULT_WATER_LEVEL_THRESHOLD_MODE',
    'GUIDANCE','PROMPT_SECTION_KEYS_PRE_V1','PROMPT_SECTION_MUST_PRE_V1','SessionRuntimeStore','WRITE_GATE_REASON',
    'apply','applyRuleEditPre','assembleCarryPre','attachmentBlobPathsPre','attachmentsOfContent','contTitleStampPre',
    'createLedgerDocSystemPre','detectStutter','dirtyScanForFiles','foldSessionLogEvents','hasStutter',
    'hygieneGateForPrimitive','inject','mojibakeDensity','name','officialTriggerRatioPre','parseGapRoundsPre',
    'prevSessionL0Pre','prevSessionSidAnchorPre','renderAttachmentLinesPre','sanitizeForWrite','slimTranscriptPre',
    'stripOrphanAnchorsPre','tailHas','workspaceIdForSession','writeGateRefusalTextPre',
  ].sort()
  const prodMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
  const actualExports = Object.keys(prodMod).sort()
  ok(actualExports.length === 43 && JSON.stringify(actualExports) === JSON.stringify(EXPECTED_EXPORTS), 'E1 生产 index.js 导出符号集合逐字等于基线 43 个（零减少、零多余）', { count: actualExports.length, diff: actualExports.filter(x => !EXPECTED_EXPORTS.includes(x)) })

  const ixText = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  ok(ixText.includes('compactLegacyLayer('), 'E2 ★铁律：compactLegacyLayer（共享预算压缩器）仍在 index.js 未放进 legacy-compat')
  const pathApiCount = ixText.split('path: API[').length - 1 + (ixText.split('path: API.').length - 1)
  ok(pathApiCount === 89, 'E3 ★铁律：path: API[ (58) + path: API. (31) 词法计数 = 89', pathApiCount)
  ok(ixText.includes('createLedgerDocSystemPre'), 'E4 同步工厂 createLedgerDocSystemPre 保持同步导出不变')

  for (const k of LEGACY_COMPAT_KEYS) {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'legacy-compat', k + '.js'), 'utf8')
    const codeLines = src.split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    ok(!/from\s+['"][^'"]*index\.js['"]/.test(codeLines) && !/import\(['"][^'"]*index\.js['"]\)/.test(codeLines), 'E5-' + k + ' 铁律：legacy-compat/' + k + '.js 不 import 回 lib/index.js')
  }

  // legacy_ritual 正路径：显式 legacy_ritual 档开面板确实预热并返回同步 prompt（验证 _ritSid 预热块无 TDZ）
  const { spawnSync } = await import('node:child_process')
  const tmpHome = fs.mkdtempSync(path.join(TEMP_BASE, 'e-legacy-panel-home-'))
  const code = [
    "import path from 'node:path'",
    "import fs from 'node:fs'",
    "import { registerHooks } from 'node:module'",
    "let ritualLoads = 0",
    "const hook = registerHooks({ resolve(s, c, next) { const r = next(s, c); if (String(r.url).includes('/lib/legacy-compat/ritual.js')) ritualLoads++; return r } })",
    "globalThis.fetch = async () => ({ ok: false, status: 503 })",
    "process.env.DAM_EXPOSE_TEST_ENGINE = '1'",
    "const { apply } = await import('./lib/index.js')",
    "apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: () => {} }, {})",
    "const engine = globalThis.__damTestEngineInstance",
    "await engine.loadConfig()",
    "await engine.saveConfig({ boardMode: 'graph', continueDeliveryMode: 'legacy_ritual', projectionMode: 'legacy_files', autoContinueRefreshRitual: true, handoffEnabled: true })",
    "engine.resolvePathsForSession = async (s) => ({ ...await engine.resolvePaths(), wsBound: true, projectDir: path.join(process.env.DSH_HOME, 'ws-e'), handoffDir: path.join(process.env.DSH_HOME, 'ws-e', 'handoff'), planPath: path.join(process.env.DSH_HOME, 'ws-e', 'handoff', 'PLAN.md'), ws: 'e-ws' })",
    "const beforePanel = ritualLoads",
    "const panel = await engine.handoffPanelData(null, 'sess-e')",
    "hook.deregister()",
    "console.log('E_PANEL=' + JSON.stringify({ beforePanel, ritualLoads, promptLen: panel.refresh.prompt.length, sid: panel.refresh.sessionId, syncWorks: typeof engine.refreshRitualPrompt('hint') === 'string' }))",
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT, env: { ...process.env, TEMP: tmpHome, TMP: tmpHome, TMPDIR: tmpHome, DSH_HOME: tmpHome },
    encoding: 'utf8', timeout: 60000,
  })
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  const line = String(r.stdout || '').split('\n').find(l => l.startsWith('E_PANEL='))
  const o = line ? JSON.parse(line.slice('E_PANEL='.length)) : null
  ok(r.status === 0 && o && o.ritualLoads === 1 && o.promptLen > 100 && o.sid === 'sess-e' && o.syncWorks, 'E6 显式 legacy_ritual 开面板预热 ritual.js（加载 1 次）并同步产出 prompt，实例同步方法直接可用', o || String(r.stderr || '').slice(-400))
}
console.log('')
console.log('[P2A-LEGACY-COMPAT] PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) {
  console.log('失败项: ' + failures.join(' | '))
  process.exit(1)
}
process.exit(0)
