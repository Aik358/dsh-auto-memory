import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const read = (name) =>
  readFileSync(new URL('../../lib/' + name + '.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const src = read('client')
const original = read('timeline-adapter')
const begin = '// ===== TIMELINE-ADAPTER-INLINE:BEGIN =====\n'
const end = '\n// ===== TIMELINE-ADAPTER-INLINE:END ====='
assert.equal(src.split(begin).length, 2, 'missing or duplicate inline block')
assert.equal(src.split(end).length, 2)
assert.equal(
  src.split(begin)[1].split(end)[0],
  original
    .slice(
      original.indexOf('export const TIMELINE_ADAPTER_STATES'),
      original.indexOf('/** Validate a portable'),
    )
    .trimEnd()
    .replace(/^export /gm, ''),
)

// Single mounted instance, including effect disposal before a dependency change.
const noop = () => {}
let cursor,
  jobs,
  entry,
  tree,
  probes = 0,
  subscriptions = 0,
  cleanups = 0,
  update
const slots = [],
  storage = new Map(),
  messages = [],
  requests = [],
  copied = []
const events = Array.from({ length: 45 }, (_, i) => ({
  id: 'e' + i,
  name: 'event ' + i,
  status: 'active',
  members: ['common', 'file' + i],
  updatedAt: Date.now() - i * 1000,
}))
events.push({ id: 'closed', status: 'closed', name: 'hidden' })
const listeners = new Set()
const frame = {
  postMessage(m) {
    messages.push(m)
  },
}
function changed(i, deps) {
  return !slots[i] || !deps || deps.some((x, k) => x !== slots[i].deps[k])
}
const react = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(Infinity) }
  },
  createContext: () => ({}),
  memo: (f) => f,
  forwardRef: (f) => f,
  useState(initial) {
    const i = cursor++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [
      slots[i],
      (v) => {
        slots[i] = typeof v === 'function' ? v(slots[i]) : v
      },
    ]
  },
  useRef(v) {
    return (slots[cursor++] ??= { current: v })
  },
  useMemo(f, deps) {
    const i = cursor++
    if (changed(i, deps)) slots[i] = { deps, v: f() }
    return slots[i].v
  },
  useEffect(f, deps) {
    const i = cursor++
    if (changed(i, deps))
      jobs.push(() => {
        slots[i]?.cleanup?.()
        slots[i] = { deps, cleanup: f() }
      })
  },
  useCallback: (f) => f,
}
const localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
}
const navigator = { language: 'zh', clipboard: { writeText: async (t) => copied.push(t) } }
const window = {
  __ModuleLoader__: {
    load: (e) => {
      entry = e
    },
  },
  localStorage,
  navigator,
  addEventListener(k, f) {
    if (k === 'message') listeners.add(f)
  },
  removeEventListener(k, f) {
    if (k === 'message') listeners.delete(f)
  },
  location: { origin: 'http://localhost', search: '' },
  matchMedia: () => ({ matches: false }),
}
const document = {
  addEventListener: noop,
  removeEventListener: noop,
  visibilityState: 'visible',
  getElementById: () => null,
}
const sandbox = {
  window,
  document,
  console,
  localStorage,
  navigator,
  URL,
  URLSearchParams,
  AbortController,
  setInterval: noop,
  clearInterval: noop,
  setTimeout,
  clearTimeout,
  requestAnimationFrame: noop,
  fetch: async (url) => {
    requests.push(url)
    const id = new URL(url, 'http://localhost').searchParams.get('id')
    const data = url.includes('event-list')
      ? { events }
      : url.includes('event-detail')
        ? { event: { ...events.find((ev) => ev.id === id), checkpoints: [{ text: 'full-' + id }] } }
        : { unarchived: 6 }
    return { ok: true, status: 200, json: async () => ({ ok: true, ...data }) }
  },
}
runInNewContext(
  src.replace(
    '    exports.apply = apply',
    '    exports.view = EventView; exports.host = value => { sessions = value }\n    exports.apply = apply',
  ),
  sandbox,
)
const api = entry.factory((name) => (name === 'react' ? react : {}))
function nodes(n = tree) {
  return n && typeof n === 'object' ? [n, ...n.children.flatMap(nodes)] : []
}
const find = (attr) => nodes().find((n) => attr in n.props)
const content = (n) => (typeof n === 'object' ? n?.children.map(content).join(' ') : String(n ?? ''))
const iframe = () => find('data-dam-ev4-iframe')
async function render() {
  for (let i = 0; i < 3; i++) {
    jobs = []
    cursor = 0
    tree = api.view({ sessionId: 's1', zh: true, limit: 10 })
    if (iframe()) iframe().props.ref.current = { contentWindow: frame }
    jobs.forEach((job) => job())
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.ok(iframe()?.props.srcDoc.includes('event 44'), 'board remains mounted')
}
const key = 'dam.timelineAdapter.enabled'
const toggle = () => find('data-dam-timeline-toggle').props.onClick()
const state = () => find('data-dam-timeline-companion')?.props['data-dam-timeline-state'] ?? 'disabled'
const empty = { trees: [], reports: [], annotations: [], activeTreeId: null, error: null }
let snapshot = empty
const face = {
  getSnapshot() {
    return snapshot
  },
  subscribe(f) {
    subscriptions++
    update = f
    return () => {
      cleanups++
    }
  },
}
const host = {
  binding(id) {
    probes++
    assert.equal(id, 's1')
    return { session: { id, projections: { faceOf: (k) => (k === 'timeline' ? face : null) } } }
  },
}
api.host(host)
await render()
assert.equal(probes, 0)
assert.equal(subscriptions, 0)
assert.equal(state(), 'disabled')
assert.match(iframe().props.srcDoc.slice(0, 200000), /文档 <b>46<\/b>/)
function send(data, source = frame) {
  for (const f of listeners) f({ source, data: { channel: 'dam-ev4', ...data } })
}
send({ type: 'select', eventId: 'e1' }, {})
send({ type: 'select', eventId: 'closed' })
await render()
assert.ok(!requests.some((s) => s.includes('event-detail')))
send({ type: 'ready', curId: 'e44' })
await render()
assert.ok(messages.some((m) => m.type === 'meta' && m.unarchivedCount === 6))
assert.ok(messages.some((m) => m.type === 'detail' && m.event?.checkpoints[0].text === 'full-e44'))
assert.ok(content(find('data-dam-docs-strip')).includes('file44'))
send({ type: 'select', eventId: 'e1' })
send({ type: 'copy', reqId: 'r', text: 'file1' })
await render()
assert.ok(content(find('data-dam-docs-strip')).includes('file1'))
assert.deepEqual(copied, ['file1'])
assert.ok(messages.some((m) => m.type === 'copy-result' && m.ok && m.reqId === 'r'))
send({ type: 'request-scope', scope: 'all' })
await render()
assert.ok(
  iframe().props.srcDoc.includes('"name":"hidden"') ||
    iframe().props.srcDoc.includes('"title":"hidden"'),
)

for (const [input, expected] of [
  [{}, 'host_unsupported'],
  [{ binding: () => null }, 'no_session'],
  [{ binding: () => ({ session: { projections: { faceOf: () => null } } }) }, 'plugin_inactive'],
  [
    {
      binding() {
        throw Error('private host message')
      },
    },
    'degraded',
  ],
]) {
  api.host(input)
  toggle()
  await render()
  assert.equal(storage.get(key), '1')
  assert.equal(state(), expected)
  assert.ok(!content(tree).includes('private host message'))
  toggle()
  await render()
  assert.equal(state(), 'disabled')
  assert.equal(storage.get(key), '0')
}
api.host(host)
toggle()
await render()
assert.equal(state(), 'empty')
assert.equal(subscriptions, 1)
const now = Date.now()
const task = {
  id: 'verify',
  title: 'Review',
  parent: null,
  description: '',
  note: '',
  details: '',
  priority: 'P0',
  done: [1, 2],
  status: 'active',
  timeShare: 1,
  remaining: null,
  mode: 'serial',
  history: [],
  createdAt: now,
  updatedAt: now,
}
snapshot = {
  ...empty,
  activeTreeId: 't',
  trees: [{ id: 't', title: 'Release', createdAt: now, description: '', tasks: [task] }],
}
update()
await render()
assert.equal(state(), 'ready')
assert.match(content(tree), /50%/)
assert.match(content(tree), /Review/)
snapshot.trees[0].tasks.push({ ...task, id: 'orphan', parent: 'missing' })
update()
await render()
assert.equal(state(), 'degraded')
assert.match(content(tree), /部分数据/)
assert.doesNotMatch(content(tree), /NaN%|\b0%/)
toggle()
await render()
assert.equal(cleanups, 1)
const saved = probes
update()
await render()
assert.equal(probes, saved)
toggle()
await render()
slots.forEach((slot) => slot?.cleanup?.())
assert.equal(subscriptions, 2)
assert.equal(cleanups, 2)
assert.equal(listeners.size, 0)
console.log('PASS timeline-client-bridge | inline, 7 states, subscription lifecycle, iframe bridge')
