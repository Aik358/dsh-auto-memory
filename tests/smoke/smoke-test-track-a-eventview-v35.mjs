import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
  adaptStoreToPrototypePayload as adapt,
  adaptEventPre,
  ev4PayloadSigPre,
} from '../../lib/ev4-adapter.js'
import {
  EV4_PROTO_RUNTIME as runtime,
  EV4_PROTO_BODY_SHELL as shell,
} from '../../lib/ev4-prototype-blocks.js'

const now = Date.now()
const hash = 'ab17'.repeat(16)
const fixture = {
  id: 'task',
  name: 'Track A search',
  updatedAt: now,
  createdAt: now - 60000,
  kind: 'project',
  status: 'paused',
  pausedReason: 'waiting',
  sections: { next: 'publish' },
  members: Array.from({ length: 10 }, (_, i) => 'report-' + i + '.md'),
  skills: { touched: true, hitCount: 4, names: ['audit'] },
  outcomes: [{ text: 'green suite' }],
  checkpointCount: 1,
}
const full = adaptEventPre(
  {
    ...fixture,
    constraints: ['offline'],
    panelDigest: [{ text: 'digest' }],
    checkpoints: [
      {
        checkpointId: 'cp',
        phase: 'committed',
        sha256: hash,
        text: 'raw history',
        fallbackText: 'first',
        sourceRef: 'source.md',
        panels: [{ kind: 'log', text: 'one\ntwo\nthree\nfour' }],
      },
    ],
    userPercept: Array.from({ length: 6 }, (_, i) => ({ stage: 'accepted', text: 'memory-' + i })),
    agentTrace: [{ action: 'execute', result: 'failed', wasRefuted: true }],
    sharedGround: [{ claim: 'shared', confirmedBy: 'owner', correction: 'fixed' }],
    commitments: [{ promise: 'promise', boundary: 'local only', state: 'kept' }],
  },
  0,
)
for (const [input, status] of Object.entries({
  closed: 'done',
  archived: 'done',
  done: 'done',
  paused: 'paused',
  active: 'active',
  '': 'active',
  other: 'unknown',
})) {
  assert.equal(adaptEventPre({ status: input }, 0).status, status, input)
}
assert.equal(full.rawStatus, 'paused')
assert.equal(full.pausedReason, 'waiting')
assert.equal(full.createdAt, fixture.createdAt)
assert.deepEqual(full.constraints, ['offline'])
assert.equal(full.panelDigest[0].text, 'digest')
assert.equal(full.outcomes[0].text, 'green suite')
const [cp] = full.checkpoints
assert.deepEqual(cp.panels[0].items, ['one', 'two', 'three', 'four'])
assert.deepEqual(
  [cp.checkpointId, cp.phase, cp.sha256, cp.text, cp.fallbackText],
  ['cp', 'committed', hash, 'raw history', 'first'],
)
const events = [
  { id: 'other', name: 'snapshot', kind: 'planSnapshot', status: 'active', createdAt: now - 120000 },
  fixture,
]
const meta = { locale: 'zh', scope: 'active', totalAll: 3, unarchivedCount: 7 }
const payload = adapt({ events }, meta)
assert.deepEqual(payload.meta, meta)
assert.notEqual(
  ev4PayloadSigPre({ events }),
  ev4PayloadSigPre({ events: [events[0], { ...fixture, members: ['new'] }] }),
)

// A small DOM boundary for the iframe, with real listeners, selection and child replacement.
class Element {
  constructor(tag) {
    this.tagName = tag
    this.style = {}
    this.dataset = {}
    this.children = []
    this.listeners = {}
    this.className = this.value = this.text = ''
    this.scrollTop = this.offsetTop = 0
    this.clientWidth = 1440
    this.classList = {
      contains: (k) => this.className.split(' ').includes(k),
      add: (k) => {
        if (!this.classList.contains(k)) this.className += ' ' + k
      },
      remove: (...keys) => {
        this.className = this.className
          .split(' ')
          .filter((k) => !keys.includes(k))
          .join(' ')
      },
      toggle: (k, value = !this.classList.contains(k)) =>
        value ? this.classList.add(k) : this.classList.remove(k),
    }
  }
  get firstChild() {
    return this.children[0]
  }
  get lastChild() {
    return this.children.at(-1)
  }
  get textContent() {
    return (
      this.text +
      this.children
        .filter((n) => !n.hidden)
        .map((n) => n.textContent)
        .join(' ')
    )
  }
  set textContent(t) {
    this.children = []
    this.text = String(t)
  }
  append(...nodes) {
    for (const n of nodes) {
      n.parent = this
      this.children.push(n)
    }
  }
  appendChild(n) {
    this.append(n)
    return n
  }
  remove() {
    this.parent.children = this.parent.children.filter((x) => x !== this)
  }
  replaceChildren(...nodes) {
    this.textContent = ''
    this.append(...nodes)
  }
  setAttribute(k, v) {
    if (k === 'data-id') this.dataset.id = v
    else this[k] = v
  }
  querySelectorAll(s) {
    return this.children.flatMap((n) => [
      ...((s === '[data-id]' ? n.dataset.id : n.classList.contains(s.slice(1))) ? [n] : []),
      ...n.querySelectorAll(s),
    ])
  }
  querySelector(s) {
    return this.querySelectorAll(s)[0]
  }
  addEventListener(type, fn) {
    this.listeners[type] = fn
  }
  click() {
    return this.listeners.click()
  }
  getBoundingClientRect() {
    return { top: 1, bottom: 500 }
  }
  focus() {}
  blur() {}
  scrollIntoView() {}
  closest() {
    return null
  }
}

function mount(data) {
  const sent = [],
    storage = new Map(),
    handlers = {}
  const ids = Object.fromEntries(
    [...shell.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]),
  )
  ids.payload = { textContent: JSON.stringify(data) }
  ids['meta-theme'] = new Element('meta')
  const document = {
    body: new Element('body'),
    documentElement: new Element('html'),
    getElementById: (id) => ids[id],
    createElement: (t) => new Element(t),
    createElementNS: (_, t) => new Element(t),
    querySelectorAll: (s) => Object.values(ids).flatMap((n) => n.querySelectorAll?.(s) || []),
  }
  const window = {
    parent: { postMessage: (m) => sent.push(m) },
    matchMedia: (q) => ({ matches: q.includes('reduced-motion') }),
    addEventListener: (k, f) => {
      handlers[k] = f
    },
  }
  vm.runInNewContext(
    runtime,
    {
      document,
      window,
      navigator: {},
      requestAnimationFrame: (f) => f(),
      localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      setTimeout: () => 1,
      clearTimeout: () => {},
    },
    { timeout: 3000 },
  )
  return {
    ids,
    sent,
    storage,
    send: (msg, source = window.parent) =>
      handlers.message({ source, data: { channel: 'dam-ev4', ...msg } }),
    search: (text) => {
      ids.q.value = text
      ids.q.listeners.input()
    },
    tab: (key) => ids.views.children.find((n) => n.dataset.view === key).click(),
  }
}
const { ids, sent, storage, send, search, tab } = mount(payload)
const body = ids['mid-body'],
  detail = ids.detail
assert.equal(sent[0].type, 'ready')
assert.equal(sent[0].curId, 'task')
assert.equal(ids.now.querySelector('.focus-card').dataset.id, 'task')
assert.match(ids.now.textContent, /waiting.*publish/)
assert.match(ids.now.textContent, /未归档账本 7/)
ids.now.querySelector('.now-title').click()
assert.equal(storage.get('wbEvt.nowOpen'), 'false')
assert.match(body.textContent, /green suite/)
assert.match(body.textContent, /命中 4 次.*audit/)
assert.doesNotMatch(body.textContent, /\[object Object\]/)
tab('workflow')
assert.match(body.textContent, /Track A/)
assert.match(body.textContent, /snapshot/)
assert.equal(body.querySelectorAll('.stage').length, 2)
tab('lanes')
assert.equal(body.querySelectorAll('.lrow').length, 2)
tab('stream')
for (const word of ['report-9.md', 'audit', 'publish', 'green suite', 'track a']) {
  search(word)
  assert.equal(body.querySelectorAll('.card').length, 1, word)
}
search('missing')
assert.equal(body.querySelectorAll('.card').length, 0)
body.querySelector('.rescue').click()
assert.equal(sent.at(-1).type, 'request-scope')
assert.equal(sent.at(-1).scope, 'all')
ids.clear.click()
const blocked = ids.filters.querySelectorAll('.pill').find((n) => n.dataset.value === 'blocked')
blocked.click()
assert.equal(body.querySelectorAll('.card').length, 1)
body.querySelector('.card').click()
assert.equal(sent.at(-1).eventId, 'task')
const message = { type: 'detail', eventId: 'task', ok: true, event: full }
send(message, {})
send({ ...message, eventId: 'other' })
assert.doesNotMatch(detail.textContent, /memory-5/)
send(message)
for (const word of [
  '完整详情',
  '已确认',
  'memory-5',
  'execute',
  '已证伪',
  'shared',
  'owner',
  'fixed',
  'promise',
  'local only',
  '已履行',
  'source.md',
  hash.slice(0, 12),
]) {
  assert.ok(detail.textContent.includes(word), word)
}
assert.doesNotMatch(detail.textContent, /memory-0/)
detail.querySelector('.percept').querySelector('.more').click()
assert.match(detail.textContent, /memory-0/)
assert.doesNotMatch(detail.querySelector('.panels').textContent, /four/)
detail.querySelector('.panels').querySelector('.more').click()
assert.match(detail.querySelector('.panels').textContent, /four/)
const sources = detail.querySelector('.srcs')
assert.equal(sources.querySelectorAll('.row').length, 8)
sources.querySelector('.more').click()
assert.equal(sources.querySelectorAll('.row').length, 10)
await sources.querySelectorAll('.row')[9].querySelector('.icon-btn').click()
assert.equal(sent.at(-1).text, 'report-9.md')
await detail.querySelector('.foot').querySelector('.icon-btn').click()
assert.equal(sent.at(-1).text, hash)
send({ type: 'copy-result', reqId: sent.at(-1).reqId, ok: true })
assert.equal(ids.toast.textContent, '已复制')
for (const word of ['raw history', 'memory-5', 'execute', 'shared', 'promise', 'four']) {
  search(word)
  assert.equal(body.querySelectorAll('.card').length, 1, word)
}
send({ ...meta, type: 'meta', locale: 'en' })
assert.match(ids.views.textContent, /Stream.*Tracks.*Timeline/)
assert.match(detail.textContent, /Refuted/)
assert.match(detail.textContent, /Full details/)
send({ type: 'detail', eventId: 'task', ok: false })
assert.match(detail.textContent, /List summary/)
const long = mount(
  adapt({
    events: Array.from({ length: 65 }, (_, i) => ({
      id: String(i),
      name: 'P1 work ' + i,
      createdAt: now + i,
    })),
  }),
)
const list = long.ids['mid-body']
assert.equal(list.querySelectorAll('.card').length, 36)
list.querySelector('.load-next').click()
assert.equal(list.querySelectorAll('.card').length, 60)
long.tab('workflow')
assert.equal(list.querySelectorAll('.stage').length, 8)
list.querySelector('.more').click()
assert.equal(list.querySelectorAll('.stage').length, 65)
console.log(
  'PASS EventView v3.5 | adapter, Now, Tracks, lanes, filters, details, copying, locale, lazy window',
)
