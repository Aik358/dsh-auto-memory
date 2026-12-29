import { runInNewContext } from 'node:vm'
import { createHarness } from './_harness.mjs'
import * as adapter from '../../lib/timeline-adapter.js'

const T = createHarness('timeline-adapter')
const {
  TIMELINE_ADAPTER_STATES, probeTimelineFace, normalizeTimelineView,
  projectTimelineCompanionModel, parsePortableTimelineJson, evaluateTimelineAdapterState: evaluate,
} = adapter

const now = 1797000000000
const week = 604800000
const context = { sessionId: 's1', nowMs: now }
const empty = { trees: [], annotations: [], activeTreeId: null, reports: [], error: null }
function task(id, status, extra = {}) {
  return { id, parent: null, title: id, description: '', note: '', details: '', status,
    done: status === 'done' ? [1, 1] : [0, 1], timeShare: 1, remaining: null, mode: 'serial',
    priority: null, history: [], createdAt: now - 100, updatedAt: now, ...extra }
}
function tree(id, tasks) {
  return { id, title: id, description: '', createdAt: now - 100, tasks }
}
function report(id, level, end, children = []) {
  return { id, level, start: end - 100, end, createdAt: end + 1, children, source: 'model',
    policy: 'test', toolCount: 2, covered: 2, contextSeq: 3,
    summary: { progress: [id], uncertainties: ['依赖未确认'], userActions: ['确认排期'] } }
}
const plan = tree('work', [
  task('group', 'active', { priority: 'P0', timeShare: 2 }),
  task('compile', 'done', { parent: 'group' }),
  task('qa', 'active', { parent: 'group', done: [1, 2] }),
  task('ship', 'blocked', { note: '等待审批', priority: 'P0' }),
  task('docs', 'pending', { priority: 'P1' }),
  task('old', 'retired'),
])
const raw = {
  trees: [tree('other', [task('qa', 'done')]), plan], activeTreeId: 'work',
  annotations: [{ id: 'note-0123456789abcdef', target: { kind: 'task', tree: 'work', task: 'qa' },
    text: '仅本会话', createdAt: now, reply: null }],
  reports: [report('old', 0, now - week - 1), report('edge', 0, now - week),
    report('base', 0, now - 1), report('rollup', 1, now - 1, ['base'])], error: null,
}
const saved = JSON.stringify(raw)
function sessionsFor(face, sessionId = 's1') {
  return { binding(sid) {
    if (sid !== 's1') return undefined
    return { session: { sessionId, projections: { faceOf(key) {
      if (key !== 'timeline') throw Error('wrong projection')
      return face
    } } } }
  } }
}
function run(sessions, extra = {}) {
  return evaluate({ enabled: true, ...context, sessions, ...extra })
}
function fail() { throw Error('private diagnostic') }

T.eq(Object.values(TIMELINE_ADAPTER_STATES).sort(),
  ['degraded', 'disabled', 'empty', 'host_unsupported', 'no_session', 'plugin_inactive', 'ready'], '七态契约')
let touches = 0
const poison = new Proxy({}, { get() { touches++; fail() } })
for (const enabled of [false, undefined, 1, 'true']) {
  T.eq(evaluate({ enabled, sessions: poison, get rawViewOverride() { touches++; fail() } }).state,
    'disabled', '只接受布尔 true')
}
T.eq(evaluate({ enabled: false, get sessions() { touches++; fail() } }).state, 'disabled', '关闭时不解构 sessions')
T.eq(touches, 0, '关闭零接触')
T.eq(evaluate(Object.create({ enabled: true, sessionId: 's1', sessions: poison })).state,
  'disabled', '原型属性不能开启适配')
T.eq(touches, 0, '原型属性不能触发宿主访问')
for (const sessions of [undefined, {}, { binding: () => ({ session: {} }) },
  { binding: () => ({ session: { projections: {} } }) }]) {
  T.eq(run(sessions).state, 'host_unsupported', '无投影能力')
}
T.eq(run(poison, { sessionId: ' ' }).state, 'no_session', '无当前会话')
T.eq(run({ binding: () => undefined }).state, 'no_session', '绑定缺失')
T.eq(run(sessionsFor(null)).state, 'plugin_inactive', '无 face')
T.eq(run(sessionsFor({ getSnapshot: () => undefined })).state, 'plugin_inactive', '官方空快照')
T.eq(run(sessionsFor({ getSnapshot: () => empty })).state, 'empty', '空会话投影')
T.eq(run(sessionsFor({ getSnapshot: fail }, 's2')).reason, 'session_mismatch', '会话错配先于读取')
T.eq(run(poison, { rawViewOverride: { ...raw, sessionId: 's2' } }).model, null, '拒绝旧会话快照')
for (const host of [poison, { binding: fail }, { binding: () => ({ get session() { fail() } }) },
  { binding: () => ({ session: { projections: { faceOf: fail } } }) },
  sessionsFor({}), sessionsFor({ getSnapshot: fail })]) {
  const result = run(host)
  T.eq(result.state, 'degraded', '宿主异常隔离')
  T.ok(result.reason && !JSON.stringify(result).includes('private diagnostic'), '只返回原因码')
}
let reads = 0
const face = Object.freeze({ getSnapshot() { reads++; return raw }, subscribe: fail })
const host = sessionsFor(face)
T.ok(probeTimelineFace(host, 's1').face === face && !reads, '探测不订阅、不读快照')
const result = run(host)
T.eq(result.state, 'ready', '官方 wire 快照可读')
T.eq(reads, 1, '只读取一次')
const card = result.model
T.eq(card.activeTree.id, 'work', '按 activeTreeId 选树')
T.eq(card.counts, { done: 1, active: 1, blocked: 1, pending: 1 }, '排除其他树、父节点与退役任务')
T.eq(card.progressPercent, 38, '分层加权 37.5% 四舍五入')
T.eq(card.topActive[0].id, 'qa', '进行中叶子')
T.eq(card.topBlocked[0].note, '等待审批', '阻塞原因')
T.eq(card.topP0.map(t => t.id), ['qa', 'ship'], '子项继承优先级')
T.eq(card.nextTask.id, 'qa', '阻塞不作为下一步')
T.eq(card.reports.map(r => r.id), ['rollup', 'base', 'edge'], '滚动七天含边界，同截止时间高层优先')
T.eq(card.reports[0].summary, { progress: ['rollup'], uncertainties: ['依赖未确认'], userActions: ['确认排期'] }, '保留报告三段')
T.eq(card.boundary, '仅当前会话只读参考 · 非 Auto Memory 事件账本', '来源边界')
T.ok(card.readOnly && card.sessionId === 's1' && !('checkpoints' in card), '会话隔离')
T.eq(run(poison, { rawViewOverride: raw }), result, '离线覆盖不接触宿主')
T.eq(JSON.stringify(raw), saved, '输入不变')
T.ok(card.topActive[0] !== plan.tasks[2] && card.reports[0].summary !== raw.reports[3].summary, '不泄漏宿主引用')

function withTasks(tasks) {
  return { ...empty, trees: [tree('a', tasks)], activeTreeId: 'a' }
}
const paused = projectTimelineCompanionModel(withTasks([task('pause', 'paused', { priority: 'P0' })]), context).model
T.eq([paused.counts.pending, paused.pausedCount, paused.nextTask], [1, 1, null], '暂停计入待办但不推荐')
const blocked = projectTimelineCompanionModel(withTasks([task('ship', 'blocked', { note: '等待' })]), context).model
T.eq([blocked.nextTask, blocked.topBlocked[0].note], [null, '等待'], '全阻塞时只展示原因')
const ranked = projectTimelineCompanionModel(withTasks([
  task('g', 'active', { priority: 'P0' }), task('low', 'active', { parent: 'g', priority: 'P3' }),
  task('high', 'pending', { parent: 'g' }),
]), context).model
T.eq([ranked.nextTask.id, ranked.topP0.map(t => t.id)], ['high', ['high']], '子优先级可覆盖继承值')
T.eq(projectTimelineCompanionModel(withTasks([task('x', 'active', { done: [999, 1000] })]), context)
  .model.progressPercent, 99, '未完成不显示 100%')
T.eq(projectTimelineCompanionModel({ ...raw, reports: [report('future', 0, now + 1)] }, context)
  .model.reports, [], '不显示未来报告')
T.eq(projectTimelineCompanionModel({ ...raw, reports: [report('stale', 0, now - week - 1)] }, context)
  .model.reports, [], '传入墙钟时清除陈旧报告')
T.eq(run(sessionsFor({ getSnapshot: () => ({ ...raw, activeTreeId: 'missing' }) })).model, null,
  '活动树缺失不能默认选第一棵')
const malformed = { ...raw.annotations[0], control: { action: 'delete' } }
T.eq(normalizeTimelineView({ ...raw, annotations: [malformed] }).state, 'degraded', '未知控制请求降级')
T.eq(normalizeTimelineView({ ...raw, reports: [{ ...raw.reports[0], ranges: [[1, 2]] }] }).state,
  'degraded', '工作区间不能超出报告范围')
T.eq(normalizeTimelineView({ ...raw, error: 'private diagnostic' }).view.error, 'timeline_error', '不返回宿主错误原文')
for (const value of [undefined, null, {}, poison, { ...raw, future: 1 }, { ...raw, trees: {} },
  { ...raw, activeTreeId: 'missing' }, { ...raw, annotations: [null] }, { ...raw, reports: [{ summary: [] }] },
  { ...raw, error: 'private diagnostic' }, withTasks([task('invalid', 'mystery')]),
  withTasks([task('a', 'active', { parent: 'b' }), task('b', 'active', { parent: 'a' })]),
  withTasks([task('x', 'active', { parent: 'missing' })]), withTasks([task('a', 'active'), task('a', 'done')]),
  withTasks([task('a', 'active', { done: [1, 0] })]), withTasks([task('b', 'done', { future: true })])]) {
  const normalized = normalizeTimelineView(value)
  T.ok(normalized.state === 'degraded' && normalized.warnings.length > 0, '畸形或漂移有告警')
}
for (const bad of [0, -1, NaN, Infinity, '123']) {
  const view = withTasks([task('bad', 'active', { updatedAt: bad })])
  const normalized = normalizeTimelineView({ ...view, reports: [report('invalid', 0, bad)] })
  T.eq(normalized.view.trees[0].tasks[0].updatedAt, null, '无有效时间不造日期')
  T.eq(normalized.view.reports, [], '丢弃无效覆盖区间')
}
const huge = Array.from({ length: 1001 }, (_, i) => task(String(i), 'pending', {
  title: i === 0 ? '长'.repeat(500) : String(i), parent: i ? String(i - 1) : null,
}))
const large = normalizeTimelineView(withTasks(huge))
T.eq([large.state, large.truncated, large.view.trees[0].tasks.length, large.view.trees[0].tasks[0].title.length],
  ['degraded', true, 1000, 120], '限制长标题和深树')
T.eq(projectTimelineCompanionModel(withTasks(huge), context).model.progressPercent, null, '截断不冒充全树进度')
T.eq(normalizeTimelineView(withTasks(huge), { maxTasks: 2 }).view.trees[0].tasks.length, 2, '可下调上限')
T.eq(projectTimelineCompanionModel(withTasks([task('__proto__', 'done')]), context).model.counts.done, 1, 'ID 不写对象原型')
T.eq(normalizeTimelineView(Object.create(raw)).state, 'degraded', '拒绝继承字段')

const portable = { format: 'dsh-timeline-tree', version: 1, title: '测试',
  tasks: [{ id: 'g', title: '父' }, { id: 'a', title: '子', parent: 'g', weight: 2, priority: 'P0' }],
  discussions: [{ task: 'a', text: '问题', reply: { text: '回复' } }],
  metadata: JSON.parse('{"n":[null,2,{"ok":true}],"__proto__":{"polluted":true}}') }
const encoded = JSON.stringify(portable)
const parsed = parsePortableTimelineJson(encoded)
T.ok(parsed.ok, '可移植 v1')
T.eq(parsed.data, portable, 'metadata 无损保留')
T.ok(!({}).polluted && !parsed.data.metadata.polluted, '扩展数据不合并')
const limit = 2 * 1024 * 1024
const exact = encoded + ' '.repeat(limit - Buffer.byteLength(encoded))
T.ok(parsePortableTimelineJson(exact).ok, '恰好 2 MiB')
T.eq(parsePortableTimelineJson(exact + ' ').reason, 'too_large', '超过一字节')
T.eq(parsePortableTimelineJson(exact + ' ', { maxBytes: limit + 1 }).reason, 'too_large', '不可绕过硬上限')
T.eq(parsePortableTimelineJson(encoded, { maxBytes: 10 }).reason, 'too_large', '允许收紧上限')
T.eq(parsePortableTimelineJson('界'.repeat(700000)).reason, 'too_large', '按 UTF-8 字节而非字符计')
T.eq(parsePortableTimelineJson('{').reason, 'invalid_json', '非法 JSON')
for (const patch of [{ format: 'other' }, { version: 2 }, { tasks: null }, { metadata: [] },
  { tasks: [{ id: 'a', parent: 'a', title: '循环' }] }, { discussions: [{ task: 'missing', text: 'x' }] },
  { tasks: [{ id: 'a', title: 'x', weight: -1 }] }, { future: 1 }]) {
  T.ok(!parsePortableTimelineJson(JSON.stringify({ ...portable, ...patch })).ok, '拒绝非 v1 契约')
}

// Execute serialized declarations in isolation, just as a client factory would.
const declarations = Object.values(adapter).filter(v => typeof v === 'function').map(String).join('\n')
const inline = runInNewContext('const TIMELINE_ADAPTER_STATES = ' + JSON.stringify(TIMELINE_ADAPTER_STATES) +
  '\n' + declarations + '\n;({ evaluateTimelineAdapterState, parsePortableTimelineJson })', { TextEncoder })
T.eq(inline.evaluateTimelineAdapterState({ ...context, enabled: true, sessions: host }), result, '内联执行无隐式闭包')
T.eq(inline.parsePortableTimelineJson(encoded), parsed, '内联文件解析')
T.done()
