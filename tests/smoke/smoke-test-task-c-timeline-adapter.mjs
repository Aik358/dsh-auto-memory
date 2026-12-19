// 任务 C：DSH 官方 Timeline 可选只读适配 —— 深测（真实模块 + 真实宿主 apply/状态路由 + 真实事件库文件）。
//
// 覆盖：
//   A 默认关闭（timelineAdapterEnabled=false）与开关可写入/回读（真实 POST /config）
//   B 开关开启 + 官方 Timeline 可用：真实通过 GET /state?timelineAdapter=1 读取只读投影与真实 event-store.json
//   C 开关关闭：不读任何数据；显式只读参数返回结构化 disabled；默认 /state 响应形状不变
//   D Timeline 服务不可用 / 抛错：显式回退，不崩溃；Auto Memory 事件只读照常
//   E 版本变化/结构不匹配/字段缺失：兼容探测 + 显式原因 + 跳过坏条目，不崩溃不静默
//   F 空数据 / 缺失事件库 / 损坏事件库 / 错误路径（405/403/非法开关值/未知会话）
//   G 只读不变量：源事件库与 timeline view 字节/结构前后一致，无写入方法被调用
//   H Timeline 关闭时 Auto Memory 独立运行：既有 event-list 路由仍真实返回事件库数据
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

let pass = 0
let fail = 0
const failures = []
async function check(name, fn) {
  try {
    await fn()
    pass++
    console.log('PASS ' + name)
  } catch (error) {
    fail++
    failures.push(name + ': ' + (error && error.stack ? error.stack : error))
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error))
  }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

const root = await mkdtemp(path.join(tmpdir(), 'dam-task-c-timeline-adapter-'))
process.env.DSH_HOME = root

// 先 import 纯模块（无宿主副作用），再 import 真实插件（DSH_HOME 已指向临时目录，绝不碰真实 ~/.dsh）。
const adapter = await import('../../lib/timeline-adapter.js')
const {
  TIMELINE_ADAPTER_SCHEMA,
  TIMELINE_ADAPTER_VERSION,
  TIMELINE_CAPABILITY_MATRIX,
  TIMELINE_KNOWN_BASELINE,
  probeTimelineServicePre,
  normalizeTimelineViewPre,
  readTimelineSnapshotPre,
  readAutoMemoryEventsPre,
  buildTimelineAdapterViewPre,
  describeTimelineAdapterPre,
} = adapter

const { eventStorePre } = await import('../../lib/event-store.js')
const { apply, API, getTestEngine } = await import('../lib/state-engine.mjs')

const ws = path.join(root, 'workspace')
await mkdir(ws, { recursive: true })

// 可变服务表：让同一 apply 实例在不同用例中体验「Timeline 未加载 / 可用 / 结构变化」。
const sessionObj = { id: 'sess-task-c', header: { cwd: ws, origin: 'main' } }
const sessionMap = new Map([['sess-task-c', sessionObj]])
const workspaceList = [{ path: ws, sessionIds: ['sess-task-c'] }]

// 可变服务表：让同一 apply 实例在不同用例中体验「Timeline 未加载 / 可用 / 结构变化」。
// sessions / workspaceRegistry 保持稳定对象引用（真实宿主服务是长生命周期单例），只改内部映射。
const services = {
  timeline: undefined,
  sessions: { get(id) { return sessionMap.get(id) } },
  workspaceRegistry: { list() { return workspaceList.map((item) => ({ path: item.path, sessionIds: [...item.sessionIds] })) } },
}

const registered = { tools: [], routes: [] }
const ctx = {
  get(name) { return services[name] },
  on() { return () => {} },
  effect() { return () => {} },
  tools: { register(tool) { registered.tools.push(tool); return () => {} } },
  systemPrompt: { context() { return () => {} }, section() { return () => {} } },
  webServer: { register(route) { registered.routes.push(route); return () => {} } },
}

apply(ctx, {})
const engine = getTestEngine()
assert.ok(engine, 'fixture: apply() 必须已创建真实 MemoryEngine 实例')
const stateRoute = registered.routes.find((route) => route && route.path === API.state)
assert.ok(stateRoute && typeof stateRoute.handler === 'function', 'fixture: 真实 /state 路由必须已注册')
const configRoute = registered.routes.find((route) => route && route.path === API.config)
assert.ok(configRoute && typeof configRoute.handler === 'function', 'fixture: 真实 /config 路由必须已注册')

function httpCall(route, { method = 'GET', query = '', body, remote = '127.0.0.1', host = '127.0.0.1:19387' } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.headers = { host, 'content-type': 'application/json' }
  req.socket = { remoteAddress: remote }
  req.url = route.path + (query ? '?' + query : '')
  const res = {
    status: null, body: '', writeHead(status) { this.status = status }, setHeader() {},
    end(chunk) { if (chunk !== undefined) this.body += String(chunk) },
  }
  return Promise.resolve(route.handler(req, res)).then(() => {
    let json = null
    try { json = JSON.parse(res.body) } catch (_) { json = null }
    return { status: res.status, body: res.body, json }
  })
}

// 测试隔离：默认 memoryRoot='~/.dsh/memory/workspaces' 会按 ~ 展开到真实用户目录；
// 通过真实 POST /config 把记忆根/用户根钉在临时 DSH_HOME 内（并通过路径校验），
// 绝不向真实 ~/.dsh/memory 写任何测试文件。
const isolation = await httpCall(configRoute, {
  method: 'POST',
  body: { memoryRoot: path.join(root, 'memory-root'), userMemoryDir: path.join(root, 'user-memory') },
})
assert.equal(isolation.status, 200, 'fixture: 隔离配置必须被真实 /config 接受: ' + isolation.body.slice(0, 200))

// 真实路径解析（临时 memoryRoot 下）→ 创建真实事件库（经 event-store.js 正式写 API）。
const paths = await engine.resolvePaths({ session: { id: 'sess-task-c', header: { cwd: ws } } })
assert.ok(paths.handoffDir.startsWith(path.join(root, 'memory-root')), 'fixture: 测试事件库必须落在临时目录内，不得写真实 ~/.dsh/memory')
await mkdir(paths.handoffDir, { recursive: true })
const storePath = path.join(paths.handoffDir, 'event-store.json')
assert.equal((await engine.resolvePathsForSession('sess-task-c')).handoffDir, paths.handoffDir, 'fixture: 会话回退解析必须指向同一 handoffDir')

const ev1 = await eventStorePre.create(storePath, {
  name: '任务 C 官方 Timeline 只读适配',
  summary: '真实事件库数据（由 event-store 写 API 落盘）',
  sections: { goal: '完成只读契约测绘与原型', doing: '正在联调只读入口', deadend: '', next: '补测试与文档' },
  startMs: 1797600000000,
  endMs: 1797603600000,
  members: ['docs/timeline-adapter/SURVEY.zh-CN.md'],
  kind: 'ledger',
})
await eventStorePre.append(storePath, ev1.id, {
  checkpoint: { at: 1797601800000, kind: 'log', text: '检查点：真实写入 1 条', goal: 'G1', state: 'S1', dead: '', next: 'N1' },
})
const ev2 = await eventStorePre.create(storePath, {
  name: '白板看板与事件管理独立',
  summary: '第二个事件（暂停态）',
  sections: { goal: '保持自研独立可用', doing: '未改动', deadend: '', next: '验证独立运行' },
  startMs: 1797601000000,
  endMs: 0,
  kind: 'project',
})
await eventStorePre.append(storePath, ev2.id, {
  checkpoint: { at: 1797602000000, kind: 'log', text: '检查点：真实写入 2 条', goal: 'G2', state: 'S2', dead: 'D2', next: 'N2' },
})
await eventStorePre.set(storePath, ev2.id, { status: 'paused', pausedReason: '等待上游' })
const storeBytesBefore = await readFile(storePath)
const storeShaBefore = sha256(storeBytesBefore)
const storeParsedBefore = JSON.parse(storeBytesBefore.toString('utf8'))
console.log('EVIDENCE event-store: ' + storePath + ' events=' + storeParsedBefore.events.length + ' sha16=' + storeShaBefore.slice(0, 16))

function makeTimelineView() {
  return {
    trees: [
      {
        id: 'tree-1a2b3c4d5e6f7a8b',
        title: '任务 C · Timeline 适配',
        description: '官方 Timeline 任务树样本',
        createdAt: 1797600000000,
        lastTaskUpdate: 1797603000000,
        tasks: [
          {
            id: 'survey', parent: null, title: '契约测绘', description: '', status: 'done', done: [1, 1], timeShare: 1,
            remaining: 0, mode: 'serial', note: '已读源码', details: '', priority: 'P1', createdAt: 1797600000000,
            updatedAt: 1797601000000,
            history: [{ at: 1797601000000, title: '契约测绘', description: '', status: 'done', done: [1, 1], note: '已读源码', details: '', priority: 'P1', progress: 1, previousProgress: 0, weight: 1 }],
          },
          {
            id: 'proto', parent: null, title: '只读原型', description: '', status: 'active', done: [0, 2], timeShare: 2,
            remaining: null, mode: 'serial', note: '进行中', details: '', priority: 'P0', createdAt: 1797600000000,
            updatedAt: 1797603000000, history: [],
          },
        ],
      },
    ],
    annotations: [
      { id: 'note-0123456789abcdef', target: { kind: 'task', tree: 'tree-1a2b3c4d5e6f7a8b', task: 'proto' }, text: '只读展示即可', createdAt: 1797602000000, reply: null },
    ],
    activeTreeId: 'tree-1a2b3c4d5e6f7a8b',
    reports: [
      {
        id: 'report-abcdef0123456789', level: 0, start: 1797600000000, end: 1797606000000, createdAt: 1797606000000,
        policy: '[60000,4]', children: [], source: 'model', toolCount: 3, covered: 2, contextSeq: 12, workMs: 1800000,
        ranges: [[1797600000000, 1797606000000]], summary: { progress: ['契约测绘完成'], uncertainties: [], userActions: [] },
      },
    ],
    error: null,
  }
}
function makeFakeTimeline(viewFactory = makeTimelineView) {
  return {
    calls: { stateOf: 0, append: 0, edit: 0 },
    async stateOf(session) {
      this.calls.stateOf++
      if (!session || session.id !== 'sess-task-c') throw new Error('unexpected session')
      return { view: viewFactory(), activity: { start: 1797600000000, olderWorkMs: 0, ranges: [], open: null }, toolCount: 0, covered: 0, lastReportEnd: 1797606000000, inherited: 0, hasTurn: true, calls: [] }
    },
    append() { this.calls.append++; throw new Error('adapter must not write Timeline') },
    edit() { this.calls.edit++; throw new Error('adapter must not edit Timeline') },
  }
}

const eventListRoute = registered.routes.find((route) => route && route.path === API['event-list'])

try {
  // ── A. 固定契约与默认开关 ─────────────────────────────────────────────
  await check('A1 技能矩阵/基线自描述与默认开关 false（真实 /config 回读）', async () => {
    assert.equal(TIMELINE_ADAPTER_SCHEMA, 'dsh_timeline_adapter_pre_v1')
    assert.equal(TIMELINE_ADAPTER_VERSION, 'pre_v1')
    assert.equal(TIMELINE_KNOWN_BASELINE.projectionStateVersion, 9)
    assert.ok(TIMELINE_CAPABILITY_MATRIX.length >= 15)
    const dispositions = new Set(TIMELINE_CAPABILITY_MATRIX.map((item) => item.disposition))
    assert.ok(dispositions.has('reuse') && dispositions.has('coexist') && dispositions.has('unsupported'))
    for (const item of TIMELINE_CAPABILITY_MATRIX) {
      assert.ok(item.capability && item.reason && Array.isArray(item.evidence) && item.evidence.length > 0, '矩阵项必须含原因与证据: ' + item.id)
    }
    const desc = describeTimelineAdapterPre(ctx)
    assert.equal(desc.defaultEnabled, false)
    assert.equal(desc.readOnly, true)
    assert.equal(engine.config.timelineAdapterEnabled, false)
    const got = await httpCall(configRoute, { method: 'GET' })
    assert.equal(got.status, 200)
    assert.equal(got.json.config.timelineAdapterEnabled, false)
    // 不新增路由、不新增模型工具（工具数/路由数守恒）
    assert.equal(registered.routes.some((route) => String(route && route.path || '').includes('timeline-adapter')), false, '不得新增 timeline-adapter 路由')
    console.log('EVIDENCE routes=' + registered.routes.length + ' tools=' + registered.tools.length + ' matrix=' + TIMELINE_CAPABILITY_MATRIX.length)
  })

  // ── B. 开关开启 + 真实读取（官方 Timeline 投影 + 真实事件库） ────────────
  const fakeTimeline = makeFakeTimeline()
  const timelineViewBefore = JSON.stringify(fakeTimeline.stateOf(sessionObj) && { view: makeTimelineView() })
  fakeTimeline.calls.stateOf = 0
  services.timeline = fakeTimeline

  await check('B1 真 POST /config 打开开关（白名单放行 + 落盘回读）', async () => {
    const post = await httpCall(configRoute, { method: 'POST', body: { timelineAdapterEnabled: true } })
    assert.equal(post.status, 200, 'POST /config 应 200: ' + post.body.slice(0, 200))
    assert.equal(post.json.config.timelineAdapterEnabled, true)
    const get = await httpCall(configRoute, { method: 'GET' })
    assert.equal(get.json.config.timelineAdapterEnabled, true)
    assert.equal(engine.config.timelineAdapterEnabled, true)
    const onDisk = JSON.parse(await readFile(engine._configPath, 'utf8'))
    assert.equal(onDisk.timelineAdapterEnabled, true)
  })

  await check('B2 GET /state?timelineAdapter=1&sessionId=… 真实读取两侧，输出只读并置视图', async () => {
    const before = fakeTimeline.calls.stateOf
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c' })
    assert.equal(out.status, 200, '状态路由应保持 200: ' + out.body.slice(0, 200))
    const ta = out.json && out.json.timelineAdapter
    assert.ok(ta, '响应必须含 timelineAdapter 字段')
    console.log('EVIDENCE adapter: ' + JSON.stringify({
      enabled: ta.enabled, ok: ta.ok, status: ta.status, reason: ta.reason || null,
      trees: ta.coexistence && ta.coexistence.timelineTreeCount,
      tasks: ta.coexistence && ta.coexistence.timelineTaskCount,
      reports: ta.coexistence && ta.coexistence.timelineReportCount,
      events: ta.coexistence && ta.coexistence.eventCount,
      stateOfCalls: fakeTimeline.calls.stateOf - before,
    }))
    assert.equal(ta.schema, TIMELINE_ADAPTER_SCHEMA)
    assert.equal(ta.enabled, true)
    assert.equal(ta.ok, true)
    assert.equal(ta.readOnly, true)
    assert.equal(ta.writes, 0)
    assert.equal(ta.status.officialTimeline, 'ready')
    assert.equal(ta.status.autoMemoryEvents, 'ready')
    assert.equal(fakeTimeline.calls.stateOf - before, 1, '必须真实调用一次 Timeline.stateOf 只读读取')
    assert.equal(fakeTimeline.calls.append, 0, '不得写 Timeline')
    assert.equal(fakeTimeline.calls.edit, 0, '不得改 Timeline')

    // 官方侧归一化
    const official = ta.officialTimeline
    assert.equal(official.available, true)
    assert.equal(official.compatible, true)
    assert.equal(official.view.trees.length, 1)
    assert.equal(official.view.trees[0].id, 'tree-1a2b3c4d5e6f7a8b')
    assert.equal(official.view.trees[0].taskCount, 2)
    assert.equal(official.view.trees[0].tasks[0].status, 'done')
    assert.equal(official.view.trees[0].tasks[1].priority, 'P0')
    assert.equal(official.view.reports.length, 1)
    assert.deepEqual(official.view.reports[0].summary.progress, ['契约测绘完成'])
    assert.equal(official.view.annotations.length, 1)
    assert.equal(official.view.activeTreeId, 'tree-1a2b3c4d5e6f7a8b')

    // Auto Memory 侧只读摘要（来自真实 event-store.json）
    const evs = ta.autoMemoryEvents
    assert.equal(evs.ok, true)
    assert.equal(evs.exists, true)
    assert.equal(evs.source, storePath)
    assert.equal(evs.schema, 'v4_event_store_v2')
    assert.equal(evs.total, 2)
    assert.equal(evs.returned, 2)
    assert.equal(evs.truncated, false)
    const first = evs.events.find((event) => event.id === ev1.id)
    const second = evs.events.find((event) => event.id === ev2.id)
    assert.ok(first && second)
    assert.equal(first.checkpointCount, 1)
    assert.equal(first.latestCheckpoint.text, '检查点：真实写入 1 条')
    assert.equal(first.sections.next, '补测试与文档')
    assert.equal(first.mappingHint.readOnly, true)
    assert.equal(first.mappingHint.equivalentToTimelineTask, false)
    assert.equal(second.status, 'paused')
    assert.equal(second.pausedReason, '等待上游')
    assert.equal(second.mappingHint.timelineStatusHint, 'paused')

    // 并置摘要
    assert.equal(ta.coexistence.mode, 'side-by-side-readonly')
    assert.equal(ta.coexistence.ready, true)
    assert.equal(ta.coexistence.timelineTreeCount, 1)
    assert.equal(ta.coexistence.timelineTaskCount, 2)
    assert.equal(ta.coexistence.timelineReportCount, 1)
    assert.equal(ta.coexistence.timelineAnnotationCount, 1)
    assert.equal(ta.coexistence.eventCount, 2)
    assert.deepEqual(ta.fallbacks, [])
  })

  await check('B3 只读不变量：事件库与 Timeline view 前后字节/结构不变，无写盘', async () => {
    const after = await readFile(storePath)
    assert.equal(sha256(after), storeShaBefore, 'event-store.json 必须逐字节不变')
    assert.equal(JSON.stringify(JSON.parse(after.toString('utf8'))), JSON.stringify(storeParsedBefore))
    const fresh = makeFakeTimeline()
    const snap = { view: makeTimelineView(), activity: { start: 0, olderWorkMs: 0, ranges: [], open: null }, toolCount: 0, covered: 0, lastReportEnd: 0, inherited: 0, hasTurn: true, calls: [] }
    const before = JSON.stringify(snap)
    const svc = { stateOf: () => snap, append: () => { throw new Error('no write') }, edit: () => { throw new Error('no edit') } }
    const result = await buildTimelineAdapterViewPre({ enabled: true, timelineService: svc, sessions: services.sessions, sessionId: 'sess-task-c', storePath })
    assert.equal(result.ok, true)
    assert.equal(result.enabled, true)
    assert.equal(JSON.stringify(snap), before, '官方 Timeline state 对象不得被适配器修改')
    assert.ok(result.coexistence.ready)
    void fresh
    void timelineViewBefore
  })

  // ── C. 开关关闭 & 默认响应不变 ─────────────────────────────────────────
  await check('C1 开关开启但未带 timelineAdapter 参数：/state 不附加任何适配字段（默认形状不变）', async () => {
    const out = await httpCall(stateRoute, { query: 'sessionId=sess-task-c' })
    assert.equal(out.status, 200)
    assert.equal(Object.hasOwn(out.json, 'timelineAdapter'), false, '未请求时绝不出现在 /state 响应')
    assert.ok(Object.hasOwn(out.json, 'layoutConfig') && Object.hasOwn(out.json, 'skinCenter'))
  })

  await check('C2 开关关闭（POST /config false）+ 显式请求：返回结构化 disabled，且零读取', async () => {
    const post = await httpCall(configRoute, { method: 'POST', body: { timelineAdapterEnabled: false } })
    assert.equal(post.status, 200)
    assert.equal(post.json.config.timelineAdapterEnabled, false)
    const callsBefore = fakeTimeline.calls.stateOf
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c' })
    assert.equal(out.status, 200)
    const ta = out.json.timelineAdapter
    assert.equal(ta.enabled, false)
    assert.equal(ta.ok, false)
    assert.equal(ta.readOnly, true)
    assert.equal(ta.writes, 0)
    assert.equal(ta.reason, 'timeline-adapter-disabled')
    assert.equal(ta.officialTimeline, null)
    assert.equal(ta.autoMemoryEvents, null)
    assert.equal(fakeTimeline.calls.stateOf, callsBefore, '开关关闭时不得读取 Timeline')
    // 模块级：即使给损坏事件库与假 timeline，也不读取
    const corruptPath = path.join(root, 'should-not-be-read.json')
    await writeFile(corruptPath, '{not json', 'utf8')
    let called = 0
    const modOut = await buildTimelineAdapterViewPre({
      enabled: false,
      timelineService: { stateOf() { called++; return { view: {} } } },
      sessions: services.sessions,
      sessionId: 'sess-task-c',
      storePath: corruptPath,
    })
    assert.equal(modOut.enabled, false)
    assert.equal(modOut.reason, 'timeline-adapter-disabled')
    assert.equal(called, 0, '模块级关闭时不得调用 stateOf')
  })

  // ── D. Timeline 不可用 / 抛错 回退 ─────────────────────────────────────
  await check('D1 开关开启但 Timeline 未加载：显式 unavailable，事件只读照常，不崩溃', async () => {
    await httpCall(configRoute, { method: 'POST', body: { timelineAdapterEnabled: true } })
    services.timeline = undefined
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c' })
    assert.equal(out.status, 200)
    const ta = out.json.timelineAdapter
    assert.equal(ta.ok, true)
    assert.equal(ta.enabled, true)
    assert.equal(ta.status.officialTimeline, 'unavailable')
    assert.equal(ta.status.autoMemoryEvents, 'ready')
    assert.equal(ta.officialTimeline.available, false)
    assert.equal(ta.officialTimeline.compatible, false)
    assert.equal(ta.officialTimeline.reason, 'timeline-service-unavailable')
    assert.ok(ta.officialTimeline.fallback && ta.officialTimeline.fallback.length > 0)
    assert.equal(ta.autoMemoryEvents.ok, true)
    assert.equal(ta.autoMemoryEvents.total, 2)
    assert.equal(ta.coexistence.ready, false)
    assert.ok(ta.fallbacks.some((item) => item.code === 'timeline-service-unavailable' && item.scope === 'officialTimeline'))
  })

  await check('D2 Timeline.stateOf 抛错：捕获并显式读出原因，事件侧照常', async () => {
    services.timeline = { stateOf() { throw new Error('projection exploded') }, append() { throw new Error('no') }, edit() { throw new Error('no') } }
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c' })
    assert.equal(out.status, 200)
    const ta = out.json.timelineAdapter
    assert.equal(ta.ok, true)
    assert.equal(ta.status.officialTimeline, 'incompatible')
    assert.equal(ta.officialTimeline.available, true)
    assert.equal(ta.officialTimeline.compatible, false)
    assert.equal(ta.officialTimeline.reason, 'timeline-state-read-failed')
    assert.match(ta.officialTimeline.message, /projection exploded/)
    assert.equal(ta.autoMemoryEvents.ok, true)
    assert.equal(ta.autoMemoryEvents.total, 2)
  })

  await check('D3 ctx.get 探针抛错：probe 归为 timeline-probe-failed（不崩溃）', async () => {
    const probe = probeTimelineServicePre({ get() { throw new Error('ctx dead') } })
    assert.equal(probe.available, false)
    assert.equal(probe.reason, 'timeline-probe-failed')
    services.timeline = { stateOf() { return { view: makeTimelineView() } } }
  })

  // ── E. 版本变化 / 结构不匹配 / 字段缺失 ────────────────────────────────
  await check('E1 Timeline view 缺字段（版本变化）：compatible=false + issues 显式，事件照常', async () => {
    services.timeline = makeFakeTimeline(() => ({ trees: [], reports: [], annotations: [] })) // 缺 activeTreeId / error
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c' })
    const ta = out.json.timelineAdapter
    assert.equal(out.status, 200)
    assert.equal(ta.ok, true)
    assert.equal(ta.status.officialTimeline, 'incompatible')
    assert.equal(ta.officialTimeline.compatible, false)
    assert.equal(ta.officialTimeline.reason, 'timeline-view-shape-mismatch')
    assert.deepEqual(ta.officialTimeline.issues.sort(), ['activeTreeId', 'error'])
    assert.ok(Array.isArray(ta.officialTimeline.observedKeys))
    assert.equal(ta.autoMemoryEvents.ok, true)
    assert.equal(ta.coexistence.timelineTreeCount, 0)
    assert.equal(ta.coexistence.eventCount, 2)
  })

  await check('E2 stateOf 直接返回 view（无 state.view 包裹）：兼容分支 + warning', async () => {
    services.timeline = { stateOf: () => makeTimelineView() }
    const snap = await readTimelineSnapshotPre({ timelineService: services.timeline, sessions: services.sessions, sessionId: 'sess-task-c' })
    assert.equal(snap.available, true)
    assert.equal(snap.compatible, true)
    assert.ok(snap.warnings.includes('timeline-state-view-wrapper-missing'))
    assert.equal(snap.view.trees.length, 1)
  })

  await check('E3 任务/树/报告坏条目与未知状态：跳过坏条目并 warnings，不崩溃不静默', async () => {
    const raw = {
      trees: [
        { id: '', title: '缺 id 树', tasks: [] },
        {
          id: 'tree-x', title: '含坏任务', createdAt: 1, lastTaskUpdate: 2,
          tasks: [
            null,
            { id: 't-unknown', title: '未知状态任务', status: 'future-status', done: [1, 2], timeShare: 2, mode: 'future-mode', unknownExtra: 'drop-me' },
          ],
        },
      ],
      annotations: [null, { id: 'a1', target: { kind: 'unknown', tree: 'tree-x' }, text: 'bad target' }],
      reports: [{ id: '', level: 0 }],
      activeTreeId: 'tree-x',
      error: 'previous failure message',
    }
    const norm = normalizeTimelineViewPre(raw)
    assert.equal(norm.compatible, true)
    assert.equal(norm.dropped.trees, 1)
    assert.equal(norm.dropped.tasks, 1)
    assert.equal(norm.dropped.annotations, 2)
    assert.equal(norm.dropped.reports, 1)
    assert.equal(norm.view.trees.length, 1)
    assert.equal(norm.view.trees[0].tasks.length, 1)
    const task = norm.view.trees[0].tasks[0]
    assert.equal(task.status, 'future-status', '未知状态保留原值供诊断（不伪造成合法枚举）')
    assert.equal(task.mode, 'unknown')
    assert.equal(Object.hasOwn(task, 'unknownExtra'), false, '未知字段不得带入输出')
    assert.equal(norm.view.error, 'previous failure message')
    assert.ok(norm.warnings.some((w) => w.startsWith('tree-invalid@0')))
    assert.ok(norm.warnings.some((w) => w.startsWith('task-invalid:tree-x@0')))
    assert.ok(norm.warnings.some((w) => w.startsWith('task-status-unknown:tree-x/t-unknown=')))
    assert.ok(norm.warnings.some((w) => w.startsWith('annotation-target-invalid@1')))
    // 非对象 view
    const bad = normalizeTimelineViewPre(null)
    assert.equal(bad.compatible, false)
    assert.equal(bad.reason, 'timeline-view-not-object')
    // warnings 上限：大量坏条目时不无限增长，也不静默丢告警（warningsOmitted 计数）
    const hugeBad = normalizeTimelineViewPre({
      trees: [{ id: 'tree-big', title: '坏条目压力', tasks: new Array(1000).fill(null) }],
      annotations: [], reports: [], activeTreeId: 'tree-big', error: null,
    })
    assert.equal(hugeBad.compatible, true)
    assert.equal(hugeBad.dropped.tasks, 1000)
    assert.equal(hugeBad.warnings.length, 200)
    assert.equal(hugeBad.warningsOmitted, 800)
  })

  // ── F. 空数据 / 损坏 / 缺失 / 错误路径 ─────────────────────────────────
  await check('F1 空数据与缺失事件库：不崩溃，明确空状态', async () => {
    const emptyView = { trees: [], annotations: [], activeTreeId: null, reports: [], error: null }
    services.timeline = { stateOf: () => ({ view: emptyView }) }
    // 无事件库的新工作区
    const ws2 = path.join(root, 'workspace-empty')
    await mkdir(ws2, { recursive: true })
    sessionMap.set('sess-empty', { id: 'sess-empty', header: { cwd: ws2 } })
    workspaceList.push({ path: ws2, sessionIds: ['sess-empty'] })
    const emptyPaths = await engine.resolvePaths({ session: { id: 'sess-empty', header: { cwd: ws2 } } })
    assert.equal(await stat(path.join(emptyPaths.handoffDir, 'event-store.json')).then(() => true, () => false), false)
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-empty' })
    const ta = out.json.timelineAdapter
    assert.equal(out.status, 200)
    assert.equal(ta.ok, true, '双侧都成功读取（空数据不是错误）: ' + JSON.stringify(ta.fallbacks))
    assert.equal(ta.status.officialTimeline, 'ready')
    assert.equal(ta.status.autoMemoryEvents, 'empty')
    assert.equal(ta.coexistence.timelineTreeCount, 0)
    assert.equal(ta.coexistence.eventCount, 0)
    assert.equal(ta.autoMemoryEvents.ok, true)
    assert.equal(ta.autoMemoryEvents.exists, false)
    assert.deepEqual(ta.autoMemoryEvents.events, [])
    assert.ok(ta.autoMemoryEvents.warnings.includes('event-store-missing'))
  })

  await check('F2 损坏事件库 / 结构不匹配 / 坏事件条目：显式错误或 warnings，原文件不改写', async () => {
    const dir = path.join(root, 'bad-stores')
    await mkdir(dir, { recursive: true })
    // 损坏 JSON
    const corruptPath = path.join(dir, 'corrupt.json')
    await writeFile(corruptPath, '{broken', 'utf8')
    const corrupt = await readAutoMemoryEventsPre(corruptPath)
    assert.equal(corrupt.ok, false)
    assert.equal(corrupt.exists, true)
    assert.equal(corrupt.reason, 'event-store-corrupt')
    assert.match(corrupt.message, /JSON/)
    assert.ok(corrupt.fallback)
    assert.equal(await readFile(corruptPath, 'utf8'), '{broken', '损坏文件不得被改写')
    // 结构不匹配
    const wrongShapePath = path.join(dir, 'wrong-shape.json')
    await writeFile(wrongShapePath, JSON.stringify({ schema: 'x', events: 'not-array' }), 'utf8')
    const wrong = await readAutoMemoryEventsPre(wrongShapePath)
    assert.equal(wrong.ok, false)
    assert.equal(wrong.reason, 'event-store-shape-mismatch')
    // 部分坏条目
    const partialPath = path.join(dir, 'partial.json')
    const partialRaw = JSON.stringify({
      schema: 'v4_event_store_v2',
      events: [
        null,
        { name: '缺 id' },
        { id: 'evt_12345678', name: '正常事件', summary: '', status: 'active', sections: {}, checkpoints: 'bad' },
      ],
    })
    await writeFile(partialPath, partialRaw, 'utf8')
    const partial = await readAutoMemoryEventsPre(partialPath)
    assert.equal(partial.ok, true)
    assert.equal(partial.storedTotal, 3)
    assert.equal(partial.skipped, 2)
    assert.equal(partial.total, 1)
    assert.equal(partial.returned, 1)
    assert.equal(partial.reason, 'event-records-partially-invalid')
    assert.ok(partial.warnings.some((w) => w.startsWith('event-invalid@0')))
    assert.ok(partial.warnings.some((w) => w.startsWith('event-missing-id@1')))
    assert.ok(partial.warnings.some((w) => w.startsWith('event-checkpoints-not-array:evt_12345678')))
    assert.equal(partial.events[0].checkpointCount, 0)
    assert.equal(partial.warningsOmitted, 0)
    // 无路径
    const noPath = await readAutoMemoryEventsPre('')
    assert.equal(noPath.ok, false)
    assert.equal(noPath.reason, 'event-store-path-unavailable')
    // 截断显式回报
    const many = path.join(dir, 'many.json')
    await writeFile(many, JSON.stringify({
      schema: 'v4_event_store_v2',
      events: [1, 2, 3, 4, 5].map((n) => ({ id: 'evt_0000000' + n, name: 'E' + n, status: 'active', sections: {}, checkpoints: [] })),
    }), 'utf8')
    const limited = await readAutoMemoryEventsPre(many, { limit: 2 })
    assert.equal(limited.ok, true)
    assert.equal(limited.storedTotal, 5)
    assert.equal(limited.total, 5)
    assert.equal(limited.returned, 2)
    assert.equal(limited.truncated, true)
    assert.equal(limited.events.length, 2)
    // warnings 上限：1000 条坏记录不无限增长、不静默吞错（上限 200 + warningsOmitted 800）
    const overflow = path.join(dir, 'overflow.json')
    await writeFile(overflow, JSON.stringify({ schema: 'v4_event_store_v2', events: new Array(1000).fill(null) }), 'utf8')
    const capped = await readAutoMemoryEventsPre(overflow)
    assert.equal(capped.ok, true)
    assert.equal(capped.skipped, 1000)
    assert.equal(capped.returned, 0)
    assert.equal(capped.reason, 'event-records-partially-invalid')
    assert.equal(capped.warnings.length, 200)
    assert.equal(capped.warningsOmitted, 800)
  })

  await check('F3 HTTP 错误路径：POST /state→405、非回环→403、无身份→显式原因、未知会话→不冒充工作区', async () => {
    services.timeline = makeFakeTimeline()
    const badMethod = await httpCall(stateRoute, { method: 'POST', query: 'timelineAdapter=1&sessionId=sess-task-c', body: { a: 1 } })
    assert.equal(badMethod.status, 405)
    const nonLoop = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-task-c', remote: '10.0.0.9' })
    assert.equal(nonLoop.status, 403)
    // 缺 sessionId/ws
    const noId = await httpCall(stateRoute, { query: 'timelineAdapter=1' })
    assert.equal(noId.status, 200)
    assert.equal(noId.json.timelineAdapter.ok, false)
    assert.equal(noId.json.timelineAdapter.officialTimeline.reason, 'session-id-required')
    assert.equal(noId.json.timelineAdapter.autoMemoryEvents.reason, 'event-store-path-unavailable')
    assert.equal(noId.json.timelineAdapter.reason, 'all-read-sources-unavailable')
    // 未知会话（未绑定工作区）
    const unknown = await httpCall(stateRoute, { query: 'timelineAdapter=1&sessionId=sess-unknown' })
    assert.equal(unknown.status, 200)
    const ua = unknown.json.timelineAdapter
    assert.equal(ua.ok, false)
    assert.equal(ua.officialTimeline.reason, 'session-not-live')
    assert.equal(ua.autoMemoryEvents.reason, 'event-store-path-unavailable')
    assert.ok(ua.fallbacks.some((item) => item.code === 'event-store-path-unresolved'))
  })

  await check('F4 开关值校验：POST /config 非布尔值被拒（400，原值保持）', async () => {
    const post = await httpCall(configRoute, { method: 'POST', body: { timelineAdapterEnabled: 'yes' } })
    assert.equal(post.status, 400)
    assert.ok(post.json.fields && post.json.fields.timelineAdapterEnabled)
    assert.equal(engine.config.timelineAdapterEnabled, true, '被拒请求不得改变已生效开关')
  })

  await check('F5 显式 ws（无 sessionId）：事件侧只读成功，官方侧显式 session-id-required', async () => {
    services.timeline = makeFakeTimeline()
    const out = await httpCall(stateRoute, { query: 'timelineAdapter=1&ws=' + encodeURIComponent(ws) })
    assert.equal(out.status, 200)
    const ta = out.json.timelineAdapter
    assert.equal(ta.enabled, true)
    assert.equal(ta.ok, true)
    assert.equal(ta.status.officialTimeline, 'unavailable')
    assert.equal(ta.officialTimeline.reason, 'session-id-required')
    assert.equal(ta.status.autoMemoryEvents, 'ready')
    assert.equal(ta.autoMemoryEvents.total, 2)
    assert.equal(ta.coexistence.eventCount, 2)
    assert.equal(ta.coexistence.timelineTreeCount, 0)
  })

  // ── H. Timeline 关闭时 Auto Memory 独立运行 ─────────────────────────────
  await check('H1 Timeline 未加载 + 适配开关关闭：Auto Memory 既有入口真实可用（event-list 真读事件库）', async () => {
    // 关掉适配开关，并确保宿主没有 Timeline 服务
    const off = await httpCall(configRoute, { method: 'POST', body: { timelineAdapterEnabled: false } })
    assert.equal(off.status, 200)
    services.timeline = undefined
    // 1) 常规 /state（无适配参数）正常返回
    const st = await httpCall(stateRoute, { query: 'ws=' + encodeURIComponent(ws) })
    assert.equal(st.status, 200)
    assert.equal(Object.hasOwn(st.json, 'timelineAdapter'), false)
    // 2) 既有事件读取路由（真实 event-store.json）
    assert.ok(eventListRoute, 'fixture: 必须存在 event-list 路由')
    const list = await httpCall(eventListRoute, { query: 'sessionId=sess-task-c&all=1' })
    console.log('EVIDENCE independent event-list status=' + list.status + ' total=' + (list.json && list.json.total) + ' keys=' + Object.keys(list.json || {}).slice(0, 8).join(','))
    assert.equal(list.status, 200, 'event-list 应 200: ' + list.body.slice(0, 200))
    assert.ok(JSON.stringify(list.json).includes(ev1.id), '事件路由必须真实返回事件库中的事件 id')
    assert.equal(ta_ok_still(), true)
    // 3) 事件库依旧逐字节不变
    assert.equal(sha256(await readFile(storePath)), storeShaBefore)
  })
} finally {
  try { await rm(root, { recursive: true, force: true }) } catch (_) {}
}

function ta_ok_still() {
  return engine.config.timelineAdapterEnabled === false
}

console.log('PASS ' + pass + ' / FAIL ' + fail)
failures.forEach((line) => console.error('FAIL_DETAIL ' + line))
process.exit(fail ? 1 : 0)
