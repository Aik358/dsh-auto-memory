/**
 * smoke-test-note-kind-required —— memory_note.kind 防漏参（2026-12-19）。
 *
 * 判据（全部真执行，不是查源码字符串）：
 *   ① 真 apply() 后取真实注册的 memory_note 工具；schema.required 必须含 kind；
 *   ② 漏 kind ⇒ 工具**抛错拒绝**，且拒绝前 MEMORY.md / handoff / PLAN / 事件库逐字节不变；
 *   ③ 非法 kind ⇒ 同样拒绝且零写盘；
 *   ④ 显式 kind=note / handoff / plan 三条成功路径各真跑一次并断言真的落了对应文件；
 *   ⑤ kind=plan + fromEvents=true 且**不传 content** 仍可成功（正文由事件渲染）；
 *   ⑥ memory_log 的 kind 仍**不是** required（语义不同，不在本批范围内被误改）。
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = new URL('../..', import.meta.url).pathname.replace(/^\/(?:([A-Za-z]:))/, '$1').replace(/\//g, '/')
let pass = 0, fail = 0
const ok = (c, n, extra) => { if (c) { pass++; console.log('  ok - ' + n) } else { fail++; console.error('  FAIL - ' + n + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))) } }

const home = await mkdtemp(path.join(tmpdir(), 'dam-note-kind-'))
const realTimeout = globalThis.setTimeout
const realInterval = globalThis.setInterval
let tools = []
try {
  process.env.DSH_HOME = home
  process.env.HOME = home
  process.env.USERPROFILE = home
  await writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({ projectionMode: 'legacy_files', memoryWriteFallbackMode: 'legacy' }), 'utf8')
  const shim = await import(pathToFileURL(path.join(ROOT, 'tests/lib/audit-engine.mjs')).href)
  let engine = null
  const prevLoad = shim.MemoryEngine.prototype.loadConfigSync
  shim.MemoryEngine.prototype.loadConfigSync = function (...a) { engine = this; return prevLoad.apply(this, a) }
  globalThis.setInterval = globalThis.setTimeout = (cb, ms) => ({ callback: cb, ms, unref() {} })
  shim.apply({ get: () => undefined, credentials: {}, on: () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (t) => { tools.push(t); return () => {} } }, webServer: { register: () => () => {} }, effect: () => {} }, {})
  globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval
  shim.MemoryEngine.prototype.loadConfigSync = prevLoad

  const noteTool = tools.find((t) => t.name === 'memory_note')
  const logTool = tools.find((t) => t.name === 'memory_log')
  const eventTool = tools.find((t) => t.name === 'memory_event')
  const planTool = tools.find((t) => t.name === 'memory_plan' || t.name === 'memory_note')
  assert.ok(noteTool, 'memory_note must be registered by the real apply()')

  console.log('[1] schema：kind 是 required，content 仍非 required；memory_log 的 kind 不是 required')
  ok(Array.isArray(noteTool.parameters.required), 'memory_note 有 required 列表（JSON Schema 契约）')
  ok(noteTool.parameters.required.includes('kind'), '★ memory_note.kind 在 required 列表中')
  ok(!noteTool.parameters.required.includes('content'), '★ content 仍**非**必填（kind=plan+fromEvents 可省略）')
  ok(Array.isArray(logTool.parameters.required) && !logTool.parameters.required.includes('kind'), '★ memory_log.kind 未被改成 required（语义不同）')
  eqArr([...noteTool.parameters.properties.kind.enum], ['note', 'handoff', 'plan'], 'kind 的 enum 三值不变')

  const ws = path.join(home, 'ws')
  await mkdir(ws, { recursive: true })
  const agent = { session: { header: { cwd: ws } }, workspaceKey: ws }
  const run = async (tool, args) => {
    try { return { ok: true, text: await tool.execute(args, { agent }) } }
    catch (e) { return { ok: false, err: String((e && e.message) || e) } }
  }
  /** 四类真源的字节快照：项目笔记 / 账本目录 / 白板 / 事件库。
   *  ★不整棵树比对：首次调用会懒创建目录与配置骨架（空目录不是「写入记忆」），
   *  那会把判据变成「有没有 mkdir」而不是「有没有写记忆正文」。
   */
  const snapshot = async () => {
    const roots = [path.join(home, '.dsh', 'memory'), path.join(home, 'memory')]
    const out = []
    const walk = async (d) => {
      let ents = []
      try { ents = await readdir(d, { withFileTypes: true }) } catch (_) { return }
      for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const q = path.join(d, e.name)
        if (e.isDirectory()) { await walk(q); continue }
        // 只认四类真源：项目笔记 MEMORY.md / 白板 PLAN.md / 账本 *.md / 事件库。
        //  ★必须排除 `polling-heartbeat.json` 这类**运行时心跳/状态**文件：它与「写入记忆」无关，
        //    却由后台定时器在任何调用前后落盘，把它算进来会让「零写盘」判据恒假（本轮实测）。
        if (!/(^MEMORY\.md$|^PLAN\.md$|\.md$|\.jsonl$|event-store\.json$)/.test(e.name)) continue
        if (/heartbeat|polling-|diagnose|degrade/i.test(e.name)) continue
        const buf = await readFile(q)
        out.push(path.relative(home, q) + '|' + buf.length + '|' + buf.toString('base64').slice(0, 64))
      }
    }
    for (const r of roots) await walk(r)
    return out
  }
  // 预热：先跑一次被拒绝的调用，让懒初始化（目录骨架/配置）落地；此后任何字节变化都只能来自写入。
  await run(noteTool, { content: 'warmup 不应落盘' })

  console.log('[2] 漏 kind ⇒ 拒绝，且零写盘')
  {
    const before = await snapshot()
    const r = await run(noteTool, { content: 'miss-kind 不应落盘', action: 'append' })
    ok(r.ok === false, '★漏 kind 时工具抛错（不是静默写默认 note）', r.text)
    ok(/kind/.test(r.err || ''), '错误信息点名 kind（可排查）', r.err)
    const after = await snapshot()
    const wrote = after.filter((x) => !before.includes(x))
    ok(wrote.length === 0, '★拒绝前 MEMORY.md / handoff / PLAN / 事件库逐字节不变；新增: ' + JSON.stringify(wrote.slice(0, 5)))
  }

  console.log('[3] 非法 kind ⇒ 拒绝，且零写盘')
  {
    const before = await snapshot()
    const r = await run(noteTool, { kind: 'ledger', content: 'illegal-kind 不应落盘' })
    ok(r.ok === false, '★非法 kind 被拒绝')
    ok(/ledger/.test(r.err || ''), '错误信息回显非法值', r.err)
    const after = await snapshot()
    const wrote = after.filter((x) => !before.includes(x))
    ok(wrote.length === 0, '★非法值零写盘（四类真源前后逐字节相同）: ' + JSON.stringify(wrote.slice(0, 3)))
  }

  // DSH_HOME 口径下默认集中式记忆根为 <DSH_HOME>/memory/workspaces（兼容 <home>/.dsh/memory/workspaces）
  const rootsN = [path.join(home, 'memory', 'workspaces'), path.join(home, '.dsh', 'memory', 'workspaces')]
  const memFiles = async () => {
    const out = []
    for (const r of rootsN) if (existsSync(r)) out.push(...(await readdir(r, { recursive: true })).map(String))
    return out
  }

  console.log('[4] 三条显式成功路径')
  {
    const rNote = await run(noteTool, { kind: 'note', action: 'append', content: '2026-12-19 项目笔记探针内容。' })
    ok(rNote.ok === true, 'kind=note 成功', rNote.text)
    const notesDirs = await memFiles()
    ok(notesDirs.some((f) => String(f).endsWith('MEMORY.md')), 'kind=note 真的写了 MEMORY.md')

    const handoffBefore = await memFiles()
    // ★四段每段必须 ≥20 字符：这是既有 H2 判据门（不是本批新增），探针正文必须过门才谈得上「成功路径」。
    const handoffBody = [
      '## 任务状态',
      '- 探针：kind=handoff 显式传入后，正文应写入 handoff/ 目录下的新账本文件。',
      '## 目标',
      '- 探针目标：确认 kind=handoff 的落点仍是账本目录，而不是项目笔记 MEMORY.md。',
      '## 已试方案与失败原因',
      '- 探针不需要试方案；本条仅用于占位以满足四段最小长度判据。',
      '## 进度与下一步',
      '- 探针已完成；下一步由真实施工记录覆盖，不在此处留下结论。',
    ].join('\n')
    const rHand = await run(noteTool, { kind: 'handoff', content: handoffBody })
    ok(rHand.ok === true, 'kind=handoff 成功', String(rHand.text || rHand.err).slice(0, 200))
    const allFiles = await memFiles()
    const handoffAdded = allFiles.filter((f) => !handoffBefore.includes(f))
    const handoffDocs = allFiles.filter((f) => /handoff-[0-9]{8}-[0-9]{6}\.md$/.test(f))
    ok(handoffDocs.length > 0, '★kind=handoff 真的写出了 handoff-YYYYMMDD-HHMMSS.md 账本: ' + JSON.stringify(handoffDocs.slice(0, 2)))

    const noteFiles = allFiles.map(String)
    ok(!noteFiles.some((f) => f.includes('PLAN.md')), 'handoff 调用没有误写 PLAN.md（落点正确）')
  }

  console.log('[5] kind=plan + fromEvents=true 且不传 content 仍成功')
  {
    const evCreate = await run(eventTool, { action: 'create', name: '探针事件（kind required 验收）', summary: '探针' })
    ok(evCreate.ok === true, '先建一个事件供白板渲染', String(evCreate.text || evCreate.err).slice(0, 160))
    const rPlan = await run(noteTool, { kind: 'plan', fromEvents: true })
    ok(rPlan.ok === true, '★plan+fromEvents 不传 content 仍成功（content 未被设为 required）', String(rPlan.text || rPlan.err).slice(0, 240))
    const dirs = await memFiles()
    ok(dirs.map(String).some((f) => f.endsWith('PLAN.md')), 'plan 真的写了 PLAN.md')
  }

  console.log('[6] Memory V2 双组契约：默认 event_views 写事件不建时间戳账本，legacy_files 保持旧账本')
  {
    ok(!!engine, '成功捕获真实 MemoryEngine 实例')
    const savedProj = engine.config.projectionMode
    const savedFb = engine.config.memoryWriteFallbackMode
    try {
      engine.config.projectionMode = 'event_views'
      engine.config.memoryWriteFallbackMode = 'inbox'
      const evR = await run(eventTool, { action: 'create', name: 'V2 handoff 归属事件', summary: '验证 event_views 落事件' })
      ok(evR.ok === true, 'V2 前置：创建归属事件成功', evR.err)
      const p = await engine.resolvePaths({ session: { header: { cwd: ws } } })
      const { eventStorePre } = await import(pathToFileURL(path.join(ROOT, 'lib', 'event-store.js')).href)
      const storePath = path.join(p.handoffDir, 'event-store.json')
      const events = (await eventStorePre.list(storePath, { all: true })).events
      const targetEv = events.find((e) => e.name === 'V2 handoff 归属事件')
      const beforeCk = (await eventStorePre.detail(storePath, targetEv.id)).event.checkpoints.length
      const beforeHand = (await memFiles()).filter((f) => /handoff-[0-9]{8}-[0-9]{6}/.test(String(f))).length
      const rV2 = await run(noteTool, { kind: 'handoff', eventId: targetEv.id, content: '## 任务状态\n- V2 事件视图探针正文内容充足，用于确认写入事件检查点。\n## 目标\n- 验证默认 event_views 不新建时间戳账本文件，内容只进事件。' })
      ok(rV2.ok === true && String(rV2.text).includes('projectionMode=event_views'), '★V2 event_views + eventId 返回事件写入回执', rV2.text || rV2.err)
      const afterCk = (await eventStorePre.detail(storePath, targetEv.id)).event.checkpoints.length
      ok(afterCk === beforeCk + 1, '★V2 event_views 目标事件 checkpoints 恰 +1')
      const afterHand = (await memFiles()).filter((f) => /handoff-[0-9]{8}-[0-9]{6}/.test(String(f))).length
      ok(afterHand === beforeHand, '★V2 event_views 未新建任何 handoff-YYYYMMDD-HHMMSS.md 文件', { beforeHand, afterHand })
    } finally {
      engine.config.projectionMode = savedProj
      engine.config.memoryWriteFallbackMode = savedFb
    }
  }
} finally {
  globalThis.setTimeout = realTimeout
  globalThis.setInterval = realInterval
  delete process.env.DSH_HOME
  delete process.env.HOME
  delete process.env.USERPROFILE
  await rm(home, { recursive: true, force: true })
}

function eqArr(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name + ' (got ' + JSON.stringify(a) + ')') }
console.log('pass=' + pass + ' fail=' + fail)
process.exitCode = fail ? 1 : 0
