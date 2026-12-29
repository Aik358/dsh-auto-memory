#!/usr/bin/env node
/**
 * smoke-test-consolidate-json-integration.mjs
 * 真 apply(ctx) 起完整 MemoryEngine（真 state/runtimeFor/resolvePaths），只 mock 子代理模型回包：
 * ①纯格式错触发至多 1 次修复重试且修复后 4 类 item 全部真落各自正确位置；
 * ②越权 eventId（canRetryFormat=false）零重试且整批零写入（inbox/笔记/事件均不出现）。
 * 全程捕获 console.error：只要出现 consolidateTurn failed 即判失败（防吞异常假绿）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/mv2-research-output/tmp/cons-json-full-e2e-' + process.pid
const workspace = path.join(root, 'ws')
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(workspace, { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_AUTO_MEMORY_CONFIG = path.join(root, 'cfg.json')
fs.writeFileSync(process.env.DSH_AUTO_MEMORY_CONFIG, JSON.stringify({
  memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'),
  handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {},
  autoConsolidate: true, autoConsolidateMinChars: 80, autoConsolidateWriteMode: 'inbox',
}), 'utf8')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

const { apply, MemoryEngine } = await import('../lib/state-engine.mjs')
const { eventStorePre } = await import('../../lib/event-store.js')

let engine = null
const interval = globalThis.setInterval, timeout = globalThis.setTimeout, fetch = globalThis.fetch
const load = MemoryEngine.prototype.loadConfigSync
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({
    get: () => undefined, on: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: () => () => {} },
    webServer: { register: () => () => {} },
    effect: (f) => { f() },
  }, {})
} finally {
  globalThis.setInterval = interval; globalThis.setTimeout = timeout; globalThis.fetch = fetch
  MemoryEngine.prototype.loadConfigSync = load
}
assert(engine, 'engine 未创建')
engine.configLoaded = true
// 配置根目录只由初始 cfg.json 提供，严禁运行时覆写内存 config.memoryRoot（防漂移保护会拒绝写）
engine.config.handoffEnabled = true
engine.config.autoConsolidate = true
engine.config.autoConsolidateMinChars = 80
engine.config.autoConsolidateWriteMode = 'inbox'
engine.config.consolidateJsonFormatRetry = true

let pass = 0, fail = 0
const origErr = console.error
const fatalLogs = []
console.error = (...a) => { if (String(a[0]).includes('consolidateTurn failed')) fatalLogs.push(a.map(String).join(' ')); origErr(...a) }
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m) } }
const makeAgent = (sid) => ({
  id: 'ag-' + sid,
  session: { id: sid, header: { cwd: workspace }, events: [
    { type: 'turn/start', data: { turn: 42 } },
    { type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: '完成严格JSON端到端验收测试并锁定所有边界参数配置方案，确认自动沉淀只写事件库不污染日报文件' }] } } },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已完成严格JSON端到端验收测试实现，验证事件写入与越权拦截均符合设计契约，决定固化JSON输出规范与防越权策略' }] } } },
    { type: 'turn/end', data: { turn: 42, reason: { kind: 'completed' } } },
  ] },
  ctx: { get() {} },
})
const walkFiles = (d) => {
  if (!fs.existsSync(d)) return []
  return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkFiles(path.join(d, e.name)) : [path.join(d, e.name)])
}
const readAllIn = (dir) => walkFiles(dir).filter(f => f.endsWith('.md') || f.endsWith('.json') || f.endsWith('.jsonl')).map(f => fs.readFileSync(f, 'utf8')).join('\n')

try {
  engine.state.ws = workspace
  try { await engine.refresh(undefined) } catch (_) {}
  const paths = await engine.resolvePaths(undefined)
  const storePath = path.join(paths.handoffDir, 'event-store.json')
  fs.mkdirSync(paths.handoffDir, { recursive: true })
  const ev = await eventStorePre.create(storePath, { name: 'JSON集成测试目标任务', summary: '验证event_progress真写入', sections: { goal: '验证', doing: '', deadend: '', next: '写入' } })

  // Case 1: pure format error -> 1 repair retry -> all 4 kinds land properly
  const ag1 = makeAgent('sess-cons-json-1')
  let calls1 = 0
  engine.runSubagentOutcomePre = async () => {
    calls1++
    if (calls1 === 1) return { kind: 'ok', text: '{"schemaVersion":1,"items":[{"kind":"inbox","text":123}]}' }
    return { kind: 'ok', text: JSON.stringify({ schemaVersion: 1, items: [
      { kind: 'event_progress', eventId: ev.id, text: '事件进展写入成功标记C1', sections: { doing: '正在做C1' } },
      { kind: 'inbox', text: '随记收件箱标记I1' },
      { kind: 'project_note', text: '项目笔记标记N1' },
      { kind: 'user_rule_candidate', text: '用户规则候选标记U1' },
    ] }) }
  }
  await engine.consolidateTurn(42, ag1)
  ok(calls1 === 2, '纯格式错恰好触发 1 次修复重试（实得 ' + calls1 + ' 次调用）')
  const det1 = await eventStorePre.detail(storePath, ev.id)
  ok(det1.event.checkpoints.some(cp => cp.text.includes('事件进展写入成功标记C1')), 'event_progress 真写入目标事件 checkpoints')
  ok(det1.event.sections.doing === '正在做C1', 'event_progress 的 sections 真同步更新（实得 ' + det1.event.sections.doing + '）')
  const allAfter1 = readAllIn(root) + '\n' + String(engine.state.notesText || '')
  ok(allAfter1.includes('随记收件箱标记I1'), 'inbox 条目真写入收件箱文件')
  const notesFile = paths.notesPath && fs.existsSync(paths.notesPath) ? fs.readFileSync(paths.notesPath, 'utf8') : String(engine.state.notesText || '')
  ok(notesFile.includes('项目笔记标记N1'), 'project_note 真写入项目 MEMORY.md')
  const propQueueFile = path.join(paths.userDir, 'proposals', 'pending-proposals.json')
  const propQueue = fs.existsSync(propQueueFile) ? JSON.parse(fs.readFileSync(propQueueFile, 'utf8')) : { proposals: [] }
  const uProp = (propQueue.proposals || []).find(p => p.text && p.text.includes('用户规则候选标记U1'))
  const userMemFile = path.join(paths.userDir, 'MEMORY.md')
  ok(!!uProp && uProp.status === 'pending'
    && !fs.existsSync(path.join(paths.userDir, 'PENDING-USER-MEMORY.md'))
    && (!fs.existsSync(userMemFile) || !fs.readFileSync(userMemFile, 'utf8').includes('用户规则候选标记U1')), 'user_rule_candidate 只写 proposal-queue 待审批队列、绝不写 PENDING 文件或全局 MEMORY.md')
  ok(fatalLogs.length === 0, 'Case 1 全程无 consolidateTurn failed 内部异常（' + fatalLogs.join(' | ') + '）')

  // Case 2: business/unauthorized error -> NO retry and ZERO partial writes
  const evBefore2 = (await eventStorePre.detail(storePath, ev.id)).event.checkpoints.length
  const ag2 = makeAgent('sess-cons-json-2')
  let calls2 = 0
  engine.runSubagentOutcomePre = async () => {
    calls2++
    return { kind: 'ok', text: JSON.stringify({ schemaVersion: 1, items: [
      { kind: 'inbox', text: '越权批次夹带随记B2绝不可写入' },
      { kind: 'project_note', text: '越权批次夹带笔记N2绝不可写入' },
      { kind: 'event_progress', eventId: 'evt_0000bad0', text: '越权写不存在事件' },
    ] }) }
  }
  await engine.consolidateTurn(42, ag2)
  const evAfter2 = (await eventStorePre.detail(storePath, ev.id)).event.checkpoints.length
  const allAfter2 = readAllIn(root)
  ok(calls2 === 1, '越权错误零重试（实得调用 ' + calls2 + ' 次）')
  ok(evAfter2 === evBefore2 && !allAfter2.includes('越权批次夹带随记B2') && !allAfter2.includes('越权批次夹带笔记N2'), '越权时整批原子拒绝，inbox/笔记/事件零部分写入')
  ok(fatalLogs.length === 0, 'Case 2 全程无 consolidateTurn failed 内部异常（' + fatalLogs.join(' | ') + '）')
} catch (e) {
  fail++
  console.log('  FATAL ' + (e && e.stack || e))
} finally {
  console.error = origErr
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)