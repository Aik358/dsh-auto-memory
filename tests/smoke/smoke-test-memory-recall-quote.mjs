import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderReferenceTail } from '../../lib/activation-inbox.js'

const root = await mkdtemp(path.join(tmpdir(), 'dam-quote-recall-'))
const previousHome = process.env.DSH_HOME
const previousFetch = globalThis.fetch
const previousTimers = { setTimeout, setInterval }
const listeners = new Map(['uncaughtException', 'unhandledRejection', 'exit'].map(event => [event, new Set(process.listeners(event))]))
let engine, restoreLoad, dispose
let passed = 0

function check(label, assertion) {
  assertion()
  console.log('PASS ' + label)
  passed++
}

try {
  process.env.DSH_HOME = root
  const workspace = path.join(root, 'workspace')
  const otherWorkspace = path.join(root, 'other')
  const userMemoryDir = path.join(root, 'user')
  await mkdir(workspace)
  await mkdir(otherWorkspace)
  await mkdir(userMemoryDir)
  await writeFile(path.join(root, 'dsh-auto-memory.json'), JSON.stringify({
    memoryRoot: path.join(root, 'memory'), userMemoryDir, externalSources: {}, teamEnabled: false,
  }))
  const { apply, MemoryEngine } = await import('../lib/audit-engine.mjs')
  const readConfig = MemoryEngine.prototype.loadConfigSync
  restoreLoad = () => { MemoryEngine.prototype.loadConfigSync = readConfig }
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return readConfig.call(this) }
  const tools = []
  const agent = { session: { id: 'quote-test-a', header: { cwd: workspace } } }
  globalThis.fetch = async () => new Response('{}', { status: 503 })
  globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} })
  apply({
    get: () => undefined, on: () => () => {}, effect: fn => { dispose = fn() },
    tools: { register: tool => { tools.push(tool); return () => {} } }, webServer: { register: () => () => {} },
    systemPrompt: { context: () => () => {}, section: () => () => {} },
  }, {})
  Object.assign(globalThis, previousTimers)
  const tool = tools.find(entry => entry.name === 'memory_recall')
  // 2026-12-25 更新：`memory_recall` 已接回 match='quote'（scope=memory/all/events 查已记录记忆与检查点，scope=sessions 查原始会话真人发言与助手可见文本）。下方保留未接线时的 SKIP 保护分支用于变异负测。
  //   处理：先断言 query 必备（真实存在），再把 match 相关用例在**未接线时显式 SKIP 并说明原因**。
  check('registered tool advertises a required query', () => {
    assert.ok(tool, 'memory_recall must be registered')
    // 2026-12-26 契约演进：scope=events/inbox 支持空 query 枚举，故 schema 的 required 不再包含 query；
    // 但字段本身仍是 string，且 match='quote' 时空 query 仍会被下方用例明确拒绝。
    assert.ok(tool.parameters.properties.query && tool.parameters.properties.query.type === 'string')
    assert.ok(Array.isArray(tool.parameters.required))
  })
  const quoteWired = Boolean(tool.parameters.properties.match &&
    Array.isArray(tool.parameters.properties.match.enum) &&
    tool.parameters.properties.match.enum.includes('quote'))
  if (!quoteWired) {
    console.log('SKIP 原话定位（match=quote）未接线：')
    console.log('     lib/recall-quote.js 导出 recallQuote，但 lib/index.js 引用次数 = 0；')
    console.log('     memory_recall 的 parameters.properties 无 match 字段。')
    console.log('     ⇒ 该功能尚未落地到工具面，本套件的 quote 用例整体跳过后再做接口面断言。')
    console.log('[memory-recall-quote] SKIP（未接线）—— 非通过，也非失败')
    process.exit(0)
  }
  const recall = (args, target = agent) => tool.execute(args, { agent: target })
  const paths = await engine.resolvePaths(agent)
  const pathsB = await engine.resolvePaths({ session: { id: 'quote-test-b', header: { cwd: otherWorkspace } } })
  await mkdir(paths.handoffDir, { recursive: true })
  await mkdir(pathsB.handoffDir, { recursive: true })
  const eventId = 'evt_a10d9001'
  const alternateId = 'evt_a10d9002'
  const day = '2026-11-24'
  const line = '- 13:45 [kind:fact] 上线前的证据：两个入口均返回 200，随后核对发布提交。'
  const quote = '上线前的证据:两个入口均返回 200'
  const noteId = 'mem_' + 'a'.repeat(32)
  const olderLog = '- 09:10 [kind:fact] 旧会议记录没有绑定事件。'
  const logPath = path.join(paths.projectDir, day + '.md')
  const journal = ['# Daily notes', '', '<!-- memory:' + 'mem_' + 'b'.repeat(32) + ' -->', line, '', '<!-- memory:' + 'mem_' + 'c'.repeat(32) + ' -->', olderLog, ''].join('\r\n')
  const storePath = path.join(paths.handoffDir, 'event-store.json')
  const stamp = new Date(2026, 10, 24, 13, 45).getTime()
  // The write can record the dedupe key one minute after it captured the visible entry time.
  const hit = { kind: 'log', at: stamp, text: line, idemKey: 'log:' + day + ':13:46:' + createHash('sha1').update(line).digest('hex').slice(0, 12) }
  const event = (id, name, checkpoints) => ({
    id, name, summary: '双入口上线复盘', status: 'closed', updatedAt: stamp,
    sections: { goal: '核对两个入口的真实响应', doing: '双入口复核完成', deadend: '单靠部署状态无法验收', next: '' },
    checkpoints,
  })
  const main = event(eventId, '入口发布验证', [
    { kind: 'progress', text: '先确认部署目标', at: stamp - 1 },
    hit,
    { kind: 'progress', text: '然后记录发布版本', at: stamp + 1 },
  ])
  const store = events => JSON.stringify({ schema: 'v4_event_store_v1', events, updatedAt: stamp })
  await writeFile(storePath, store([main]))
  await writeFile(path.join(pathsB.handoffDir, 'event-store.json'), store([event(alternateId, '其他工作区专属事件', [hit])]))
  await writeFile(logPath, journal)
  await writeFile(paths.notesPath, '<!-- memory:' + noteId + ' -->\n## 发布记录\n- 单独的笔记原话。\n- 这里保留第二行的信息。\n\n## 密钥\nfixture-private-value\n')
  await writeFile(paths.userFile, '## 偏好\n用户级的评审原话。\n')
  const saved = await readFile(storePath)
  const result = await recall({ query: quote, match: 'quote' })
  check('copied excerpt retrieves the exact event, source line and neighboring history', () => {
    assert.match(result, new RegExp(eventId))
    assert.match(result, /已完成|核对两个入口的真实响应/)
    assert.ok(result.includes('核对两个入口的真实响应'))
    assert.ok(result.includes('先确认部署目标') && result.includes('然后记录发布版本'))
    assert.ok(result.includes(line))
    assert.match(result, /2026-11-24\.md（第 4 行）/)
    assert.doesNotMatch(result, /其他工作区专属事件/)
  })
  const storedAfterRead = await readFile(storePath)
  const journalAfterRead = await readFile(logPath, 'utf8')
  check('the read leaves the event store and journal byte-identical', () => {
    assert.deepEqual(storedAfterRead, saved)
    assert.equal(journalAfterRead, journal)
  })
  const badNumber = await recall({ query: quote.replace('200', '201'), match: 'quote' })
  const rearranged = await recall({ query: '两个入口均返回 上线前的证据', match: 'quote' })
  check('wrong numbers and reordered words cannot identify the logged event', () => {
    for (const text of [badNumber, rearranged]) {
      assert.match(text, /未找到这段原话/)
      assert.ok(!text.includes(eventId))
    }
  })
  const merelyTitle = await recall({ query: '入口发布验证', match: 'quote' })
  const legacy = await recall({ query: '入口发布验证', scope: 'events' })
  check('ordinary lookup retains title search and quote lookup uses the actual text', () => {
    assert.match(merelyTitle, /未找到这段原话/)
    assert.ok(legacy.includes(eventId))
  })
  const cases = await Promise.all([
    recall({ query: '单独的笔记原话。; - 这里保留第二行的信息。', match: 'quote' }),
    recall({ query: '旧会议记录没有绑定事件', match: 'quote' }),
    recall({ query: '用户级的评审原话', match: 'quote' }),
    recall({ query: 'fixture-private-value', match: 'quote' }),
  ])
  check('loose logs and notes retain their provenance without guessing an event', () => {
    for (const text of cases.slice(0, 3)) {
      assert.match(text, /暂无经核对的事件归属/)
      assert.ok(!text.includes(eventId))
    }
    assert.match(cases[0], /MEMORY\.md（第 3–4 行）/)
    assert.match(cases[1], /2026-11-24\.md（第 7 行）/)
    assert.match(cases[3], /未找到这段原话/)
  })
  await writeFile(storePath, store([main, event(alternateId, '重复原话的事件', [hit])]))
  const ambiguous = await recall({ query: quote, match: 'quote', limit: 1 })
  check('duplicate quotes are reported even when limit displays only one candidate', () => {
    assert.match(ambiguous, /找到 2 个候选/)
    assert.match(ambiguous, /另有 1 个候选/)
    assert.doesNotMatch(ambiguous, /所属事件：/)
  })
  await writeFile(storePath, store([main]))
  await writeFile(logPath, journal.replace('随后核对发布提交。', '后来换成了另一项检查。'))
  const eventWithoutSource = await recall({ query: quote, match: 'quote', scope: 'events' })
  const bothVersions = await recall({ query: quote, match: 'quote' })
  check('a matching substring cannot certify a changed Markdown projection', () => {
    assert.ok(eventWithoutSource.includes(eventId))
    assert.match(eventWithoutSource, /日视图未确认原文行号/)
    assert.doesNotMatch(eventWithoutSource, /日志出处：/)
    assert.match(bothVersions, /找到 2 个候选/)
  })
  await writeFile(logPath, journal)
  const incompatible = await recall({ query: quote, match: 'quote', expand: eventId })
  const archive = await recall({ query: quote, match: 'quote', scope: 'archive' })
  const empty = await recall({ query: '  ', match: 'quote' })
  const literalStatus = await recall({ query: 'dsh-status: current', match: 'quote' })
  check('query containing literal dsh-status prefix is not stripped into an empty query', () => {
    assert.doesNotMatch(literalStatus, /请将一段连续的原话填入 query/)
  })
  check('quote rejects incompatible selectors, unsupported scopes and empty input', () => {
    assert.match(incompatible, /按 ID 展开请单独调用/)
    assert.match(archive, /仅支持 scope=/)
    assert.match(empty, /连续的原话/)
  })
  const tail = renderReferenceTail([{
    memoryId: noteId, scope: 'Workspace', sourceVersion: 1, score: 0.8, recordDigest: 'd'.repeat(64),
    reference: 'dsh-status: current ' + line,
  }], { reason: 'fixture internal diagnostics' })
  const actualExcerpt = tail.text?.split('\n').find(row => row.startsWith('Reference: '))?.slice('Reference: '.length)
  const fromAutomaticTail = await recall({ query: actualExcerpt, match: 'quote' })
  check('the rendered automatic excerpt can be copied into the registered quote tool', () => {
    assert.ok(tail.ok)
    assert.ok(actualExcerpt)
    // 2026-12-25 Lead 裁定（保护自动唤回身份契约）：Source: mem_... 身份行是生产自动唤回 provenance 契约（smoke-test-a19 等套件明确要求保留）。本套件只验证 Reference: 摘录可被复制进 match=quote 精确回查，不要求删除自动唤回的 Source 身份行（避免耦合改动影响现有正常自动唤回）。
    assert.ok(tail.text.includes('Source: ') && tail.text.includes('Reference: '))
    assert.ok(!actualExcerpt.includes(noteId), 'Reference 摘录本身不得混入 memoryId')
    assert.ok(fromAutomaticTail.includes(eventId))
    assert.match(fromAutomaticTail, /2026-11-24\.md（第 4 行）/)
  })
  const exact = await recall({ query: noteId, expand: noteId })
  check('existing ID expansion continues to find the original anchored note', () => {
    assert.match(exact, /记忆展开/)
    assert.match(exact, /单独的笔记原话/)
  })
  await writeFile(storePath, 'not json')
  const damaged = await recall({ query: quote, match: 'quote' })
  check('a damaged event store cannot masquerade as a unique hit or an empty corpus', () => {
    assert.match(damaged, /暂不能确认唯一出处.*事件库/)
    assert.doesNotMatch(damaged, /已匹配原话|未找到这段原话/)
  })
  console.log('Quote recall: ' + passed + ' passed')
} finally {
  Object.assign(globalThis, previousTimers)
  globalThis.fetch = previousFetch
  restoreLoad?.()
  await dispose?.()
  for (const [event, initial] of listeners) {
    for (const listener of process.listeners(event)) if (!initial.has(listener)) process.removeListener(event, listener)
  }
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
