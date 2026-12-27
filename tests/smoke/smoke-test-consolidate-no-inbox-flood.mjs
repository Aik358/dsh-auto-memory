#!/usr/bin/env node
/**
 * CR-10: real MemoryEngine consolidateTurn + real route/proposal/inbox services.
 * All mutable test data is isolated under D:/mv2-research-output/tmp/r3-inbox-consol.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const TMP_BASE = 'D:/mv2-research-output/tmp/r3-inbox-consol'
fs.mkdirSync(TMP_BASE, { recursive: true })
const root = fs.mkdtempSync(path.join(TMP_BASE, 'no-inbox-flood-'))
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_AUTO_MEMORY_CONFIG = path.join(root, 'config.json')
process.env.TEMP = root
process.env.TMP = root
process.env.TMPDIR = root
fs.writeFileSync(process.env.DSH_AUTO_MEMORY_CONFIG, JSON.stringify({
  memoryRoot: path.join(root, 'memory', 'workspaces'), userMemoryDir: path.join(root, 'user'),
  handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {}, autoConsolidate: false,
}), 'utf8')

const hooksUrl = process.env.DAM_MEMORY_V2_HOOKS_SOURCE
  ? pathToFileURL(path.resolve(process.env.DAM_MEMORY_V2_HOOKS_SOURCE)).href
  : new URL('../../lib/memory-v2-hooks.js', import.meta.url).href
const hooks = await import(hooksUrl)
const { routeAutoConsolidateLogPointsPre } = hooks
const { inboxPathPre, listInboxRecordsPre } = await import('../../lib/memory-inbox.js')
const { listProposalsPre } = await import('../../lib/proposal-queue.js')
const { MemoryEngine, apply } = await import('../lib/state-engine.mjs')

let pass = 0, fail = 0
const test = async (name, fn) => {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (err) { fail++; console.error('FAIL ' + name + ': ' + String((err && err.stack) || err)) }
}

let engine = null
const loadConfigSync = MemoryEngine.prototype.loadConfigSync
const oldInterval = globalThis.setInterval
const oldTimeout = globalThis.setTimeout
const oldFetch = globalThis.fetch
const registered = new Map()
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return loadConfigSync.call(this) }
  apply({
    get: () => undefined,
    on: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: (tool) => { registered.set(tool.name, tool); return () => {} }, get: () => null },
    webServer: { register: () => () => {} },
    effect: (fn) => { fn() },
  }, {})
} finally {
  globalThis.setInterval = oldInterval
  globalThis.setTimeout = oldTimeout
  globalThis.fetch = oldFetch
  MemoryEngine.prototype.loadConfigSync = loadConfigSync
}
assert.ok(engine, 'apply must construct the real engine')
engine.configLoaded = true
engine.config.autoConsolidate = true
engine.config.autoConsolidateMinChars = 80
engine.config.autoConsolidateDailyMax = 50
engine.config.autoConsolidateWriteMode = 'bound_event'

const now = Date.now()
const sessionEvents = (turn, userText, assistantText) => [
  { type: 'turn/start', time: now - 50000, data: { turn } },
  { type: 'user/message', time: now - 49000, data: { message: { role: 'user', content: [{ type: 'text', text: userText }] } } },
  { type: 'assistant/message', time: now - 10000, data: { message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] } } },
  { type: 'turn/end', time: now - 5000, data: { turn, reason: { kind: 'completed' } } },
]

try {
  await test('子代理真实 consolidateTurn 在提炼调用前拦截，Inbox/proposal 均零增长', async () => {
    const childDir = path.join(root, 'child-workspace')
    fs.mkdirSync(childDir, { recursive: true })
    const child = { session: { id: 'child-session', header: { cwd: childDir, origin: 'subagent', delegationDepth: 1 }, events: sessionEvents(71, '子代理完成了较长的审计任务并给出可复核总结。'.repeat(3), '子代理已完成审计，关键边界经过检查并形成具体结论。'.repeat(3)) }, ctx: { get() {} } }
    const childPaths = await engine.resolvePaths(child)
    let runnerCalls = 0
    const originalRunner = engine.runSubagentOutcomePre
    engine.runSubagentOutcomePre = async () => {
      runnerCalls++
      return { kind: 'ok', text: JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: '子代理归纳内容不得进入用户 Inbox 或自动提案队列。' }] }) }
    }
    try { await engine.consolidateTurn(71, child) }
    finally { engine.runSubagentOutcomePre = originalRunner }
    assert.equal(runnerCalls, 0, '真实 consolidateTurn 必须在提炼调用前排除子代理 session')
    assert.equal(fs.existsSync(inboxPathPre(childPaths.projectDir)), false, '子代理不应产生 Inbox 文件')
    assert.equal(fs.existsSync(path.join(childPaths.userDir, 'proposals', 'pending-proposals.json')), false, '子代理不应写提案队列')
  })

  await test('主会话 bound_event 无焦点时自动沉淀进审批队列且 Inbox 0 增长', async () => {
    const mainDir = path.join(root, 'main-workspace')
    fs.mkdirSync(mainDir, { recursive: true })
    const main = { session: { id: 'main-session', header: { cwd: mainDir, delegationDepth: 0 }, events: sessionEvents(72, '请复核自动沉淀的边界行为并保存稳定结论。'.repeat(3), '已完成源码复核、对照路由行为与真实测试，结论可复现。'.repeat(3)) }, ctx: { get() {} } }
    const mainPaths = await engine.resolvePaths(main)
    const point = '已验证无活跃焦点事件时自动沉淀会形成待审批项目笔记提案，不会新增未认领 Inbox 记录。'
    const originalRunner = engine.runSubagentOutcomePre
    engine.runSubagentOutcomePre = async () => ({ kind: 'ok', text: JSON.stringify({ schemaVersion: 1, items: [{ kind: 'inbox', text: point }] }) })
    try { await engine.consolidateTurn(72, main) }
    finally { engine.runSubagentOutcomePre = originalRunner }
    const proposalPath = path.join(mainPaths.userDir, 'proposals', 'pending-proposals.json')
    const proposals = listProposalsPre(proposalPath, { status: 'pending', limit: 10 })
    assert.equal(proposals.length, 1, '无焦点自动沉淀必须持久保存在提案队列')
    assert.equal(proposals[0].target, 'project_note')
    assert.equal(proposals[0].text, point, '提案原文必须完整保留')
    assert.equal((await listInboxRecordsPre(inboxPathPre(mainPaths.projectDir), { status: 'unassigned' })).total, 0, 'Inbox 未认领记录数不得增长')
    assert.equal(fs.existsSync(inboxPathPre(mainPaths.projectDir)), false, '不得创建 Inbox 文件')
  })

  await test('proposal queue 不可用时返回跳过计数且绝不改投 Inbox', async () => {
    const projectDir = path.join(root, 'queue-failure-workspace')
    const result = await routeAutoConsolidateLogPointsPre({ projectDir, proposalQueuePath: '', mode: 'bound_event', today: '2026-12-28', logPoints: ['无可用审批队列时该点应记为跳过，并保持 Inbox 不变。'], sessionEventList: [] })
    assert.equal(result.handled, true)
    assert.equal(result.toInbox, 0, '服务失败也不得回落 Inbox')
    assert.equal(fs.existsSync(inboxPathPre(projectDir)), false)
    assert.equal(result.unboundSkipped, 1, '失败诊断计数必须准确')
  })

  await test('显式 memory_log 不带 eventId 仍按 memoryWriteFallbackMode=inbox 写入未归属 Inbox', async () => {
    const logDir = path.join(root, 'explicit-memory-log')
    fs.mkdirSync(logDir, { recursive: true })
    const agent = { session: { id: 'explicit-log-session', header: { cwd: logDir }, events: [] }, ctx: { get() {} } }
    const paths = await engine.resolvePaths(agent)
    engine.config.memoryWriteFallbackMode = 'inbox'
    const memoryLog = registered.get('memory_log')
    assert.ok(memoryLog && typeof memoryLog.execute === 'function', 'apply 必须注册真实 memory_log tool')
    const note = '显式 memory_log 无 eventId 的兼容契约仍写入收件箱，且不受自动沉淀路由变更影响。'
    const receipt = await memoryLog.execute({ note }, { agent })
    assert.match(String(receipt), /已写入未归属随记收件箱/)
    const records = await listInboxRecordsPre(inboxPathPre(paths.projectDir), { status: 'unassigned' })
    assert.equal(records.total, 1)
    assert.equal(records.items[0].text, note)
    assert.equal(records.items[0].origin, 'memory_log')
  })

  console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
  if (fail) process.exitCode = 1
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
