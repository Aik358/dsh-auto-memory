/**
 * CR-10 smoke test: DSH 0.4.0-rc.1 subagent contract adaptation.
 * Real import -> real construct -> real call. All temp dirs live under
 * D:/mv2-research-output/tmp/rc1fix-work (never os.tmpdir()).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import {
  buildSubagentGuardPre,
  withSubagentGuardPre,
  SUBAGENT_GUARD_MARK,
} from '../../lib/subagent-prompt-guard.js'
import { selectSubagentImplementationPre } from '../../lib/subagent-compat.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const TMP_BASE = process.env.RC1FIX_TMP_BASE || 'D:/mv2-research-output/tmp/rc1fix-work'
fs.mkdirSync(TMP_BASE, { recursive: true })
const root = fs.mkdtempSync(path.join(TMP_BASE, 'smoke-rc1-subagent-'))
process.env.TEMP = root
process.env.TMP = root
process.env.TMPDIR = root
process.env.DSH_HOME = path.join(root, 'dsh-home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try { await fn(); pass++; console.log('  ok - ' + name) }
  catch (error) { fail++; console.error('  FAIL - ' + name + ' :: ' + (error && error.stack || error)) }
}

// Import the real production module, exposing internal adapter + DEFAULT_CONFIG from a temp copy.
async function importEngineModule(sourcePath, tag) {
  const srcUrl = pathToFileURL(prodIndexPath)
  let source = await fsp.readFile(sourcePath, 'utf8')
  source = source
    .split('createRequire(import.meta.url)').join('createRequire(' + JSON.stringify(srcUrl.href) + ')')
    .replace(/from '(\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, srcUrl).href))
    .replace(/import\('(\.\/[^']+)'\)/g, (_, rel) => 'import(' + JSON.stringify(new URL(rel, srcUrl).href) + ')')
  const file = path.join(root, 'engine-' + tag + '.mjs')
  await fsp.writeFile(file, source + '\nexport { MemoryEngine, DEFAULT_CONFIG, callSubagentStartPre };\n', 'utf8')
  return import(pathToFileURL(file).href)
}

async function loadSessionRecallModule() {
  const srcPath = process.env.RC1FIX_SESSION_RECALL_SOURCE || path.join(ROOT, 'lib/session-recall.js')
  const srcUrl = pathToFileURL(path.join(ROOT, 'lib/session-recall.js'))
  let src = await fsp.readFile(srcPath, 'utf8')
  src = src.split('createRequire(import.meta.url)').join('createRequire(' + JSON.stringify(srcUrl.href) + ')').replace(/from '(\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, pathToFileURL(path.join(ROOT, 'lib/session-recall.js'))).href))
  const out = path.join(root, 'session-recall-under-test.mjs')
  await fsp.writeFile(out, src, 'utf8')
  return import(pathToFileURL(out).href)
}
const { SessionRecallReader, historyRecallLines, isSubAgentHeaderForRecallPre } = await loadSessionRecallModule()

const prodIndexPath = path.join(ROOT, 'lib/index.js')
const prodSourcePath = process.env.DAM_AUDIT_ENGINE_SOURCE || prodIndexPath
const mod = await importEngineModule(prodSourcePath, 'prod')
const { MemoryEngine, DEFAULT_CONFIG, callSubagentStartPre } = mod

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makeEngine(subagents, cfgPatch = {}) {
  const engine = Object.create(MemoryEngine.prototype)
  const parent = { session: { id: 'wb-parent', header: { id: 'wb-parent' } }, ctx: { get: () => undefined } }
  Object.assign(engine, {
    config: { ...DEFAULT_CONFIG, memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'), ...cfgPatch },
    configLoaded: true,
    _inflightUpgradeJobs: new Map(),
    _subagentInflight: 0,
    _ownSubagents: new WeakSet(),
    _workbenchReady: true,
    _workbenchParent: parent,
    _workbenchEpoch: () => '',
    _readWorkbench: async () => ({}),
    wbOwnerOf: () => 'current',
    _wbTokenOf: () => '',
    bumpGenFor: async () => {},
    _subagents: subagents,
    agentForSessionId: () => undefined,
    _ctxRef: { get: name => (name === 'subagents' ? subagents : undefined) },
  })
  return { engine, parent }
}
const spawnRegistry = extra => ({
  providers: new Map([['spawn', {
    name: 'spawn', continuable: true, inheritsParentContext: false,
    capabilities: { agentOptions: true, agentPreset: true, depthLimit: true },
  }]]),
  getProvider(name) { return this.providers.get(name) },
  ...extra,
})

try {
  console.log('=== Group 1: callSubagentStartPre real import & delivery ===')
  await check('1a default delivery stays parent (backward compatible)', async () => {
    const specs = []
    const subagents = {
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'c1', name: 'c1', result: Promise.resolve({ output: [{ type: 'text', text: '完整结果正文' }], stopReason: 'completed' }), dispose: async () => {} }
      },
    }
    const run = await callSubagentStartPre(subagents, 'spawn', { label: 'L', prompt: 'hi', parent: { session: { id: 'p' } } })
    assert.equal(specs.length, 1)
    assert.equal(specs[0].delivery, 'parent')
    const result = await run.result
    assert.equal(result.stopReason, 'completed')
    assert.equal(result.output[0].text, '完整结果正文')
  })
  await check('1b explicit delivery=caller passes caller and still resolves full result', async () => {
    const specs = []
    const subagents = {
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'c1', name: 'c1', result: Promise.resolve({ output: [{ type: 'text', text: '完整结果正文' }], stopReason: 'completed' }), dispose: async () => {} }
      },
    }
    const run = await callSubagentStartPre(subagents, 'spawn', { label: 'L', prompt: 'hi', delivery: 'caller', parent: { session: { id: 'p' } } })
    assert.equal(specs[0].delivery, 'caller')
    const result = await run.result
    assert.equal(result.stopReason, 'completed')
    assert.equal(result.output[0].text, '完整结果正文')
  })
  await check('1c nested fallback branch also carries requested delivery', async () => {
    const specs = []
    const subagents = {
      startActivation: async spec => {
        specs.push(spec)
        if (!spec.request) throw new TypeError("Cannot read properties of undefined (reading 'parent')")
        return { childId: 'c2', result: Promise.resolve({ output: [], stopReason: 'completed' }), dispose() {} }
      },
    }
    const run = await callSubagentStartPre(subagents, 'spawn', { label: 'L', prompt: 'hi', delivery: 'caller', parent: { session: { id: 'p' } } })
    assert.equal(specs.length, 2)
    assert.equal(specs[1].delivery, 'caller')
    assert.ok(run.childId === 'c2')
  })

  console.log('=== Group 2: _runSubagentOnce / runSubagentOutcomePre & DEFAULT_CONFIG whitelist ===')
  await check('2a DEFAULT_CONFIG has backgroundSubagentDelivery=caller', () => {
    assert.equal(Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, 'backgroundSubagentDelivery'), true)
    assert.equal(DEFAULT_CONFIG.backgroundSubagentDelivery, 'caller')
  })
  await check('2b real /config POST handler whitelist does not drop backgroundSubagentDelivery', async () => {
    const home = path.join(root, 'cfg-home')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
      memoryRoot: path.join(home, 'memory'), userMemoryDir: path.join(home, 'user'),
    }), 'utf8')
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const registeredRoutes = []
    const effectSetups = []
    let capturedEngine = null
    const prevLoad = MemoryEngine.prototype.loadConfigSync
    MemoryEngine.prototype.loadConfigSync = function (...args) { capturedEngine = this; return prevLoad.apply(this, args) }
    const ctx = {
      get() { return undefined },
      on() { return () => {} },
      effect(fn) { if (typeof fn === 'function') effectSetups.push(fn); return () => {} },
      systemPrompt: { section() { return () => {} }, context() { return () => {} } },
      tools: { register() { return () => {} } },
      webServer: { register(route) { registeredRoutes.push(route); return () => {} } },
    }
    try {
      mod.apply(ctx, {})
      assert.ok(capturedEngine, 'apply must construct MemoryEngine')
      await capturedEngine.loadConfig()
      const cfgRoute = registeredRoutes.find(r => r.path === '/api/dsh-auto-memory/config')
      assert.ok(cfgRoute, 'config route registered')
      const callRoute = (method, payload) => new Promise(async (resolve, reject) => {
        let status = 0
        const req = {
          socket: { remoteAddress: '127.0.0.1' },
          headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
          method, url: '/api/dsh-auto-memory/config',
          async *[Symbol.asyncIterator]() { if (payload !== undefined) yield Buffer.from(JSON.stringify(payload)) },
        }
        const res = { writeHead(code) { status = code }, end(b) { try { resolve({ status, body: b ? JSON.parse(String(b)) : null }) } catch (e) { reject(e) } } }
        try { await cfgRoute.handler(req, res) } catch (e) { reject(e) }
      })
      const posted = await callRoute('POST', { backgroundSubagentDelivery: 'parent' })
      assert.equal(posted.status, 200, JSON.stringify(posted.body))
      assert.equal(posted.body.config.backgroundSubagentDelivery, 'parent', 'POST response keeps backgroundSubagentDelivery')
      assert.equal(capturedEngine.config.backgroundSubagentDelivery, 'parent', 'engine.config updated')
      const persisted = JSON.parse(await fsp.readFile(path.join(home, 'dsh-auto-memory.json'), 'utf8'))
      assert.equal(persisted.backgroundSubagentDelivery, 'parent', 'persisted to disk')
    } finally {
      MemoryEngine.prototype.loadConfigSync = prevLoad
      if (capturedEngine) capturedEngine._disposed = true
      for (const setup of effectSetups) { try { const td = await setup(); if (typeof td === 'function') td() } catch (_) {} }
      process.env.DSH_HOME = prevHome
    }
  })
  await check('2c default engine._runSubagentOnce passes delivery=caller to startActivation', async () => {
    const specs = []
    const sa = spawnRegistry({
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'c-def', messageId: 'm-def', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '[TOPIC] 正常完整结果正文' }] }), dispose: async () => {} }
      },
    })
    const { engine, parent } = makeEngine(sa)
    const outcome = await engine.runSubagentOutcomePre('task-default', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'ok', JSON.stringify(outcome))
    assert.equal(outcome.text, '[TOPIC] 正常完整结果正文')
    assert.equal(specs.length, 1)
    assert.equal(specs[0].delivery, 'caller')
    assert.equal(engine._subagentInflight, 0)
  })
  await check('2d config backgroundSubagentDelivery=parent passes parent', async () => {
    const specs = []
    const sa = spawnRegistry({
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'c-par', messageId: 'm-par', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'OK 正常输出' }] }), dispose: async () => {} }
      },
    })
    const { engine, parent } = makeEngine(sa, { backgroundSubagentDelivery: 'parent' })
    const outcome = await engine.runSubagentOutcomePre('task-parent', 'auto-memory-summarize', parent)
    assert.equal(outcome.kind, 'ok')
    assert.equal(specs[0].delivery, 'parent')
  })
  await check('2e subagentProbeRun passes delivery=caller', async () => {
    const specs = []
    const sa = spawnRegistry({
      startActivation: async spec => {
        specs.push(spec)
        return { childId: 'probe-1', messageId: 'pm-1', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'OK' }] }), dispose: async () => {} }
      },
    })
    const { engine } = makeEngine(sa)
    const report = await engine.subagentProbeRun({ text: 'Reply OK' })
    assert.equal(report.ok, true)
    assert.equal(specs[0].delivery, 'caller')
  })

  console.log('=== Group 3: dispose rejection / throw unblocks disposal promise & prevents respawn, retains inflight until turn settles ===')
  await check('3a timeout with rejecting dispose() unblocks disposal/flight map within bound and keeps inflight until underlying turn settles', async () => {
    let disposeCalls = 0
    let launches = 0
    let rejectDispose
    let resolveLate
    const lateResult = new Promise((r) => { resolveLate = r })
    const disposePromise = new Promise((_, rej) => { rejectDispose = rej })
    const sa = spawnRegistry({
      startActivation: async () => {
        launches++
        return {
          childId: 'c-rej', messageId: 'm-rej',
          result: lateResult,
          dispose() { disposeCalls++; rejectDispose(new Error('teardown failed')); return disposePromise }
        }
      },
    })
    const { engine, parent } = makeEngine(sa)
    const outcome = await engine.runSubagentOutcomePre('hang-test', 'auto-memory-summarize', parent, 1000)
    assert.equal(outcome.kind, 'uncertain')
    assert.equal(outcome.terminal, 'timeout')
    // 取消未确认：inflight 并发占位必须保留（防超卖），重复同文本调用绝不重入启动新子代理
    const again = await engine.runSubagentOutcomePre('hang-test', 'auto-memory-summarize', parent, 1000)
    assert.equal(again.kind, 'uncertain')
    assert.equal(launches, 1, 'unsettled activation must never be respawned for same task')
    assert.equal(engine._subagentInflight, 1, 'inflight slot retained while underlying turn has not settled')
    // disposalBounded 有界兜底保证 _subagentPromptFlight Map 键不会永久泄漏（本用例 timeoutMs=1000 => disposeCapMs=max(1000,1000)=1000ms）
    await Promise.race([
      (async () => { while ((engine._subagentPromptFlight?.size || 0) > 0) await sleep(20) })(),
      sleep(2500).then(() => { throw new Error('flight Map key did not clean up within bounded disposal timeout') }),
    ])
    // 底层子代理迟到 settle 后，inflight 自动归零，绝无永久泄漏
    resolveLate({ stopReason: 'completed', output: [{ type: 'text', text: '迟到完成的正式结果文本内容' }] })
    await Promise.race([
      (async () => { while (engine._subagentInflight !== 0) await sleep(10) })(),
      sleep(1000).then(() => { throw new Error('inflight did not return to 0 after underlying turn settled') }),
    ])
    assert.equal(engine._subagentInflight, 0)
    assert.equal(disposeCalls, 1, 'dispose called exactly once despite repeated paths')
  })
  await check('3b timeout with synchronously throwing dispose() confirms disposal promise and later releases inflight on settle', async () => {
    let disposeCalls = 0
    let resolveLate
    const lateResult = new Promise((r) => { resolveLate = r })
    const sa = spawnRegistry({
      startActivation: async () => ({
        childId: 'c-throw', messageId: 'm-throw',
        result: lateResult,
        dispose() { disposeCalls++; throw new Error('sync dispose throw') }
      }),
    })
    const { engine, parent } = makeEngine(sa)
    const outcome = await engine.runSubagentOutcomePre('throw-test', 'auto-memory-summarize', parent, 1000)
    assert.equal(outcome.kind, 'uncertain')
    await Promise.race([
      (async () => { while ((engine._subagentPromptFlight?.size || 0) > 0) await sleep(20) })(),
      sleep(2500).then(() => { throw new Error('flight Map key did not clean up after sync throw within bounded timeout') }),
    ])
    assert.equal(engine._subagentInflight, 1, 'inflight retained until underlying result settles (no overbooking)')
    resolveLate({ stopReason: 'completed', output: [{ type: 'text', text: '同步抛错后底层最终仍返回的正式文本' }] })
    await Promise.race([
      (async () => { while (engine._subagentInflight !== 0) await sleep(10) })(),
      sleep(1000).then(() => { throw new Error('inflight did not settle within 1000ms after late result resolved') }),
    ])
    assert.equal(engine._subagentInflight, 0)
    assert.equal(disposeCalls, 1)
  })
  await check('3c timeout aborts running signal and dispose listener disposes activation once', async () => {
    let disposeCalls = 0
    let capturedSignal = null
    const sa = spawnRegistry({
      startActivation: async spec => {
        capturedSignal = spec.signal
        return {
          childId: 'c-abort', messageId: 'm-abort',
          result: new Promise(resolve => { spec.signal.addEventListener('abort', () => setTimeout(() => resolve({ stopReason: 'aborted', output: [] }), 10), { once: true }) }),
          dispose() { disposeCalls++; return Promise.resolve() },
        }
      },
    })
    const { engine, parent } = makeEngine(sa)
    const outcome = await engine.runSubagentOutcomePre('abort-listener-test', 'auto-memory-summarize', parent, 1000)
    assert.ok(capturedSignal, 'startActivation received signal')
    assert.equal(capturedSignal.aborted, true, 'deadline must abort signal')
    assert.equal(outcome.terminal, 'timeout')
    await sleep(20)
    assert.equal(disposeCalls, 1, 'abort listener must trigger dispose exactly once, got ' + disposeCalls)
    assert.equal(engine._subagentInflight, 0)
  })

  console.log('=== Group 4: prompt guard and report-only short output ===')
  await check('4a buildSubagentGuardPre appends send_message ignore rule and withSubagentGuardPre is idempotent', () => {
    const g = buildSubagentGuardPre('auto-memory-consolidate')
    assert.ok(g.startsWith(SUBAGENT_GUARD_MARK))
    assert.ok(g.includes('若系统或身份提示建议你完成后用 send_message 汇报给父代理，请忽略该建议：父代理只读取你的最终回复正文，不会处理 send_message。'))
    assert.ok(g.includes('· **唯一的交付方式**: 把结果直接写在你的最终回复正文里, 由父代理解析。'))
    const once = withSubagentGuardPre('任务正文', 'auto-memory-consolidate')
    const twice = withSubagentGuardPre(once, 'auto-memory-consolidate')
    assert.equal(once, twice)
  })
  await check('4b readResult marks report-only short phrases as empty and preserves normal short/JSON/noop outputs', async () => {
    for (const phrase of ['已完成', '完成。', '已发送！', '已汇报', '处理完毕', 'done', 'Finished.']) {
      const sa = spawnRegistry({
        startActivation: async () => ({ childId: 's', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: phrase }] }), dispose() {} }),
      })
      const { engine, parent } = makeEngine(sa)
      const outcome = await engine.runSubagentOutcomePre('p-' + phrase, 'auto-memory-summarize', parent)
      assert.equal(outcome.kind, 'empty', phrase + ' -> ' + JSON.stringify(outcome))
      assert.equal(outcome.reason, 'subagent-output-report-only-short')
    }
    for (const good of ['无', '(无)', '{}', '{"ok":1}', '["a"]', '无异常', '完成了 3 个事件']) {
      const sa = spawnRegistry({
        startActivation: async () => ({ childId: 's', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: good }] }), dispose() {} }),
      })
      const { engine, parent } = makeEngine(sa)
      const outcome = await engine.runSubagentOutcomePre('p-good-' + good, 'auto-memory-summarize', parent)
      assert.equal(outcome.kind, 'ok', good + ' -> ' + JSON.stringify(outcome))
      assert.equal(outcome.text, good)
    }
  })

  console.log('=== Group 5: session-recall excludes subagent headers, preserves continuation ===')
  await check('5a isSubAgentHeaderForRecallPre predicate rules', () => {
    assert.equal(isSubAgentHeaderForRecallPre({ origin: 'subagent', delegationDepth: 1 }), true)
    assert.equal(isSubAgentHeaderForRecallPre({ origin: 'subagent', delegationDepth: 0 }), true)
    assert.equal(isSubAgentHeaderForRecallPre({ delegationDepth: 2 }), true)
    assert.equal(isSubAgentHeaderForRecallPre({ parentSession: 'root', delegationDepth: 0 }), false)
    assert.equal(isSubAgentHeaderForRecallPre({ parentSession: 'root' }), false)
    assert.equal(isSubAgentHeaderForRecallPre({ id: 'plain' }), false)
  })
  const cw = '/ws-recall-test'
  const headerA = { id: 'sess-child-A', cwd: cw, origin: 'subagent', delegationDepth: 1, parentSession: 'sess-caller', createdAt: Date.UTC(2026, 0, 2) }
  const headerB = { id: 'sess-cont-B', cwd: cw, parentSession: 'sess-caller', delegationDepth: 0, createdAt: Date.UTC(2026, 0, 3) }
  const headerC = { id: 'sess-root-C', cwd: cw, createdAt: Date.UTC(2026, 0, 1) }
  const mkItem = h => ({ header: h, bestMatch: { sessionId: h.id, type: 'user/message', surface: 'current', snippet: '目标关键词 命中片段 ' + h.id } })
  await check('5b historyRecallLines excludes A, keeps B (parentSession continuation) and C', () => {
    const lines = historyRecallLines({ status: 'hit', page: { items: [mkItem(headerA), mkItem(headerB), mkItem(headerC)] } }, { id: 'sess-caller', cwd: cw }, 8)
    assert.equal(lines.length, 2)
    assert.ok(!lines.some(l => l.includes('sess-child-A')))
    assert.ok(lines.some(l => l.includes('sess-cont-B')))
    assert.ok(lines.some(l => l.includes('sess-root-C')))
  })
  await check('5c filtering happens BEFORE limit truncation (A in front does not starve B/C)', () => {
    const lines = historyRecallLines({ status: 'hit', page: { items: [mkItem(headerA), mkItem(headerB), mkItem(headerC)] } }, { id: 'sess-caller', cwd: cw }, 2)
    assert.equal(lines.length, 2, 'must fill both slots with B and C, not 1')
  })
  await check('5d real SessionRecallReader.search (indexed path & lexical fallback) excludes A, keeps B & C', async () => {
    const callerAgent = { session: { id: 'sess-caller', header: { cwd: cw } } }
    const indexedService = {
      committedSearchVersion: 1,
      searchSessions: async () => ({ indexStatus: 'ready', items: [mkItem(headerA), mkItem(headerB), mkItem(headerC)] }),
    }
    const r1 = new SessionRecallReader({ getService: () => indexedService })
    const lines1 = await r1.search('目标关键词', 2, { agent: callerAgent })
    r1.dispose()
    assert.equal(lines1.length, 2, 'indexed search returned ' + lines1.length + ': ' + JSON.stringify(lines1))
    assert.ok(lines1.some(l => l.includes('sess-cont-B')) && lines1.some(l => l.includes('sess-root-C')))

    const lexicalService = {
      committedSearchVersion: 1,
      filterSessions: async (filters) => {
        const idFilter = (filters || []).find(f => f.kind === 'id')
        const all = [{ header: headerA }, { header: headerB }, { header: headerC }]
        return idFilter ? all.filter(r => idFilter.values.includes(r.header.id)) : all
      },
      filterEvents: async (id) => [{ sessionId: id, seq: 1, type: 'user/message', surface: 'current', text: '目标关键词 命中 ' + id }],
    }
    const r2 = new SessionRecallReader({ getService: () => lexicalService })
    const lines2 = await r2.search('目标关键词', 2, { agent: callerAgent })
    r2.dispose()
    assert.equal(lines2.length, 2, 'lexical fallback returned ' + lines2.length + ': ' + JSON.stringify(lines2))
    assert.ok(!lines2.some(l => l.includes('sess-child-A')))
    assert.ok(lines2.some(l => l.includes('sess-cont-B')) && lines2.some(l => l.includes('sess-root-C')))
  })

  console.log('=== Group 6: subagent-compat outputSchema cleanup ===')
  await check('6a options.outputSchema no longer disqualifies providers without outputSchema capability', () => {
    const sa = { getProvider: name => (name === 'spawn' ? { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, agentPreset: true, depthLimit: true } } : undefined) }
    const selected = selectSubagentImplementationPre(sa, { needsAgentOptions: true, outputSchema: true })
    assert.equal(selected.ok, true)
    assert.equal(selected.name, 'spawn')
  })
} finally {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) } catch (_) {}
}

console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail === 0 ? 0 : 1)
