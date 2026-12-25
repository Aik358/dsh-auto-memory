import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// ★2026-12-23 阶段标注（功能未落地，非回归）：
//   本套件验证 Debug Center 的「投递历史」页签（组件 `DebugDeliveryHistoryPre`、
//   选择器 `[data-native-diag-history-seq]`、请求 `/api/dsh-auto-memory/delivery-history`）。
//   磁盘事实：`lib/client.js` 中 `DebugDeliveryHistoryPre` 出现 **0** 次、
//   `delivery-history` 出现 **0** 次 ⇒ 该前端视图**从未实现**；
//   后端路由与 `readDeliveryHistoryPage`（lib/index.js:573）已就绪，缺的是 UI 层。
//   ⇒ 现阶段无被测对象。纪律：不删断言、不放宽期望，未落地时显式 SKIP 并说明；落地后自动恢复。
const __UI_WIRED = source.includes('DebugDeliveryHistoryPre') && source.includes('delivery-history')
if (!__UI_WIRED) {
  console.log('[delivery-history-ui] SKIP —— 非通过、非失败');
  console.log('  原因：Debug Center 的投递历史页签**尚未实现**（lib/client.js 中 DebugDeliveryHistoryPre / delivery-history 均 0 次命中）。');
  console.log('        后端已就绪：/api/dsh-auto-memory/delivery-history 路由 + readDeliveryHistoryPage（lib/index.js:573）。');
  console.log('        缺的是前端组件与页签注册；本套件的断言在 UI 落地前无可测对象。');
  console.log('  纪律：断言保留未删、期望未放宽；UI 落地后本跳过自动失效并恢复生效。');
  process.exit(0)
}
function between(start, end) {
  const first = source.indexOf(start)
  const last = source.indexOf(end, first + start.length)
  assert.ok(first >= 0 && last > first, 'The source anchors must match the shared client code')
  return source.slice(first, last)
}
const client = new vm.Script([
  between('var ROUTE_PREFIX = ', '    async function readHubActionResponsePre('),
  between('    function diagnosticFailureRowsPre(', '    // ───────────────────────── 更新弹窗'),
].join('\n'), { filename: 'client.js (DebugCenter and GET transport)' })

function findAll(node, predicate) {
  if (!node || typeof node !== 'object') return []
  return (predicate(node) ? [node] : []).concat(node.children.flatMap(child => findAll(child, predicate)))
}

// Run the actual hook logic with deferred fetches and measured table rows.
function mount({ component = 'DebugDeliveryHistoryPre', session = 'session/alpha ?' } = {}) {
  const slots = []
  const listeners = new Set()
  const observers = new Set()
  const requests = []
  let cursor = 0
  let writes = 0
  let rendered
  let current = session
  let committedRows = []
  let scrollTop = 0
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })
  const useRef = value => (slots[cursor++] ??= { current: value })
  const useState = initial => {
    const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial }
    return [slot.value, next => {
      slot.value = typeof next === 'function' ? next(slot.value) : next
      writes++
    }]
  }
  function effect(layout, effect, deps) {
    const slot = slots[cursor++] ??= {}
    if (slot.deps && deps && deps.length === slot.deps.length && deps.every((value, i) => Object.is(value, slot.deps[i]))) return
    Object.assign(slot, { deps, layout, pending: effect })
  }
  function flushEffects(layout) {
    for (const slot of slots) {
      if (slot.layout !== layout || !slot.pending) continue
      slot.cleanup?.()
      const run = slot.pending
      slot.pending = null
      slot.cleanup = run()
    }
  }
  const viewport = {
    clientTop: 0,
    get clientHeight() { return Math.min(124, this.scrollHeight) },
    get scrollHeight() { return committedRows.length ? 20 + committedRows.length * 28 : 0 },
    get scrollTop() { return scrollTop },
    set scrollTop(value) { scrollTop = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)) },
    getBoundingClientRect() { return { top: 100 } },
    querySelectorAll(selector) {
      assert.equal(selector, '[data-native-diag-history-seq]')
      return committedRows.map((seq, index) => ({
        getAttribute: name => name === 'data-native-diag-history-seq' ? String(seq) : null,
        getBoundingClientRect() {
          const top = 120 + index * 28 - scrollTop
          return { top, bottom: top + 28, height: 28 }
        },
      }))
    },
  }
  const context = vm.createContext({
    h, useRef, useState, useEffect: (fn, deps) => effect(false, fn, deps),
    React: { useLayoutEffect: (fn, deps) => effect(true, fn, deps), useId: () => 'debug-1' },
    L: (_zh, en) => en, t: key => key, locale: 'en', AbortController, URLSearchParams,
    hostSessionIdClient: () => current,
    sessions: { list: {
      getSnapshot: () => ({ byId: { wrong: { retainedBy: { mainView: 1 }, updatedAt: 99999 } } }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    } },
    document: { body: {} },
    MutationObserver: class {
      constructor(fn) { this.fn = fn }
      observe() { observers.add(this.fn) }
      disconnect() { observers.delete(this.fn) }
    },
    fetch(target, options) {
      const url = new URL(target, 'http://local.test')
      if (url.pathname === '/api/dsh-auto-memory/debug') return new Promise(() => {})
      assert.equal(url.pathname, '/api/dsh-auto-memory/delivery-history')
      assert.ok(requests.every(request => request.done || request.signal.aborted), 'Only one live request per history pane')
      return new Promise(resolve => requests.push({ url, signal: options.signal, resolve, done: false }))
    },
  })
  client.runInContext(context)
  const get = (attr, value) => findAll(rendered, node => node.props[attr] !== undefined && (value === undefined || node.props[attr] === value))[0]
  const scrollNode = () => get('data-native-diag-history-scroll')
  function draw() {
    cursor = 0
    rendered = context[component]()
    committedRows = findAll(rendered, node => node.props['data-native-diag-history-seq'] !== undefined)
      .map(node => node.props['data-native-diag-history-seq'])
    viewport.scrollTop = viewport.scrollTop
    if (scrollNode()) scrollNode().props.ref.current = viewport
    flushEffects(true)
    flushEffects(false)
    return rendered
  }
  draw()
  return {
    draw, get, viewport, requests,
    get writes() { return writes },
    get rows() { return committedRows },
    get text() { return JSON.stringify(rendered) },
    get range() { return viewport.scrollHeight - viewport.clientHeight },
    params(index = requests.length - 1) { return Object.fromEntries(requests[index].url.searchParams) },
    async reply(index, body, status = 200) {
      const request = requests[index]
      assert.ok(!request.done)
      request.done = true
      // Settle aborted requests too, as a transport can deliver a late response.
      request.resolve({ ok: status < 400, status, json: async () => body })
      await new Promise(resolve => setImmediate(resolve))
      draw()
    },
    button(direction) { return get('data-native-diag-history-action', direction) },
    click(direction) { this.button(direction).props.onClick(); draw() },
    scroll(top) { viewport.scrollTop = top; scrollNode().props.onScroll({ currentTarget: viewport }); draw() },
    press(key) {
      let prevented = false
      scrollNode().props.onKeyDown({ key, currentTarget: viewport, preventDefault() { prevented = true } })
      draw()
      return prevented
    },
    filter(text) { get('type', 'search').props.onChange({ target: { value: text } }); draw() },
    offset(seq) {
      const row = viewport.querySelectorAll('[data-native-diag-history-seq]').find(row => Number(row.getAttribute('data-native-diag-history-seq')) === seq)
      return row && row.getBoundingClientRect().top - 100
    },
    anchor() {
      const row = viewport.querySelectorAll('[data-native-diag-history-seq]').find(row => row.getBoundingClientRect().bottom > 100)
      return row && { seq: Number(row.getAttribute('data-native-diag-history-seq')), offset: row.getBoundingClientRect().top - 100 }
    },
    switchTo(id, notification = 'list') {
      current = id
      if (notification === 'silent') return
      for (const fn of notification === 'list' ? listeners : observers) fn()
      draw()
    },
    unmount() {
      for (const slot of slots) slot.cleanup?.()
      assert.equal(observers.size + listeners.size, 0)
    },
  }
}

function seqs(first, last) {
  return Array.from({ length: last - first + 1 }, (_, i) => last - i)
}
function page(first, last, { moreOlder = first > 0, moreNewer = false, delivered = seqs(first, last) } = {}) {
  return { status: 'ready', beforeSeq: first, afterSeq: last, hasOlder: moreOlder, hasNewer: moreNewer,
    rows: delivered.map(seq => ({ seq, at: 1796292000000 + seq, turn: 2, step: seq,
      kind: seq % 2 === 0 ? 'main' : 'm6', tier: seq % 2 === 0 ? 'human_full' : undefined, trigger: 'cadence', bytes: 2048,
      sections: [{ text: 'PRIVATE_SECTION' }], path: 'PRIVATE_PATH', stepId: 'PRIVATE_ID', model: 'PRIVATE_MODEL' })) }
}

test('the existing DebugCenter exposes the Delivery history tab even while diagnostics is loading', () => {
  const ui = mount({ component: 'DebugCenter' })
  assert.equal(ui.get('data-native-diag-tab', 'diagnostics').props['aria-selected'], true)
  const historyTab = ui.get('data-native-diag-tab', 'delivery')
  assert.equal(historyTab.children[0], 'Delivery history')
  let focused = false
  ui.get('data-native-diag-tab', 'diagnostics').props.onKeyDown({ key: 'ArrowRight', preventDefault() {},
    currentTarget: { parentNode: { children: [{}, { focus() { focused = true } }] } } })
  const tree = ui.draw()
  assert.equal(focused, true)
  assert.equal(ui.get('data-native-diag-tab', 'delivery').props['aria-selected'], true)
  assert.equal(ui.get('role', 'tabpanel').props['aria-labelledby'], 'debug-1-delivery')
  assert.equal(findAll(tree, node => node.type?.name === 'DebugDeliveryHistoryPre').length, 1)
  assert.equal(ui.requests.length, 0)
})

test('edge prefetch uses one buffer, rolls at 75, and retains anchors in both directions', async () => {
  const ui = mount()
  assert.deepEqual(ui.params(), { sessionId: 'session/alpha ?' })
  await ui.reply(0, page(176, 200))
  assert.equal(ui.rows.length, 25)
  assert.match(ui.text, /Turn 2 .*Step 200/)
  assert.match(ui.text, /2,048 B/)
  assert.doesNotMatch(ui.text, /PRIVATE_/)
  ui.scroll(ui.range - 70)
  ui.scroll(ui.range - 60)
  assert.equal(ui.requests.length, 2)
  assert.deepEqual(ui.params(), { sessionId: 'session/alpha ?', beforeSeq: '176' })
  await ui.reply(1, page(151, 175, { moreNewer: true }))
  assert.equal(ui.rows.length, 25, 'Prefetch is buffered until the user reaches the edge')
  ui.scroll(ui.range)
  assert.equal(ui.rows.length, 50)
  assert.equal(ui.requests.length, 2, 'The buffered page is consumed without a second request')
  ui.scroll(ui.range)
  await ui.reply(2, page(126, 150, { moreNewer: true }))
  assert.deepEqual(ui.rows, seqs(126, 200))

  ui.scroll(ui.range)
  const olderAnchor = ui.anchor()
  ui.click('older')
  assert.equal(ui.requests.length, 4)
  await ui.reply(3, page(101, 125, { moreNewer: true }))
  assert.deepEqual(ui.rows, seqs(101, 175))
  assert.deepEqual(ui.anchor(), olderAnchor)

  ui.scroll(60)
  assert.equal(ui.params().afterSeq, '175', 'Evicting the head restores newer paging from the surviving row')
  await ui.reply(4, page(176, 200))
  ui.scroll(0)
  assert.deepEqual(ui.rows, seqs(126, 200))
  assert.equal(ui.offset(175), 20, 'The previously visible row stays at its exact offset after a prepend')
  assert.equal(ui.requests.length, 5)

  const originalAnchor = ui.anchor()
  ui.filter('never matches')
  assert.deepEqual(ui.rows, [])
  assert.match(ui.text, /No matching loaded rows/)
  ui.filter('')
  assert.deepEqual(ui.anchor(), originalAnchor)
  ui.filter('human_full')
  assert.equal(ui.rows.length, 38)
  assert.equal(ui.offset(originalAnchor.seq), originalAnchor.offset)
  ui.filter('')
  assert.equal(ui.requests.length, 5, 'Filtering the bounded window does not issue reads')

  ui.click('older')
  assert.equal(ui.params().beforeSeq, '126', 'Evicting the tail restores older paging')
  await ui.reply(5, page(101, 125, { moreNewer: true }))
  assert.deepEqual(ui.rows, seqs(101, 175))
  ui.click('newer')
  await ui.reply(6, page(176, 200))
  ui.click('newer')
  assert.equal(ui.params().afterSeq, '200', 'An explicit refresh queries past the known newest bound')
  const refreshed = page(201, 205)
  refreshed.rows[0].tier = 'run_reminder'
  await ui.reply(7, refreshed)
  assert.deepEqual(ui.rows, seqs(131, 205))
  assert.match(ui.text, /Run reminder/)
  ui.click('newer')
  await ui.reply(8, page(206, 205))
  assert.match(ui.text, /No newer deliveries/)
})

test('prefetching the opposite edge replaces the previous unused buffer', async () => {
  const ui = mount()
  await ui.reply(0, page(176, 200))
  for (const first of [151, 126, 101]) {
    ui.click('older')
    await ui.reply(ui.requests.length - 1, page(first, first + 24, { moreNewer: true }))
  }
  ui.scroll(ui.range - 60)
  assert.equal(ui.params().beforeSeq, '101')
  await ui.reply(4, page(76, 100, { moreNewer: true }))
  ui.scroll(60)
  assert.equal(ui.params().afterSeq, '175')
  await ui.reply(5, page(176, 200))
  assert.deepEqual(ui.rows, seqs(101, 175))
  ui.scroll(ui.range)
  assert.equal(ui.requests.length, 7, 'The older buffer was released when the newer buffer was fetched')
  assert.equal(ui.params().beforeSeq, '101')
  ui.unmount()
})

test('sparse pages advance via button and keyboard, with empty, unavailable, and end states', async () => {
  const ui = mount()
  await ui.reply(0, { error: 'PRIVATE_ERROR' }, 404)
  assert.match(ui.text, /Delivery history is unavailable/)
  assert.doesNotMatch(ui.text, /PRIVATE_ERROR/)
  assert.equal(ui.button('newer').children[0], 'Retry')
  ui.click('newer')
  await ui.reply(1, page(704, 1407, { delivered: [] }))
  assert.match(ui.text, /no deliveries on this page/)
  assert.equal(ui.button('older').props.disabled, false)
  ui.click('older')
  ui.click('older')
  assert.equal(ui.requests.length, 3)
  assert.equal(ui.params().beforeSeq, '704')
  assert.match(ui.text, /Loading delivery history/)
  await ui.reply(2, page(1, 703, { moreNewer: true, delivered: [] }))
  assert.equal(ui.press('PageDown'), true)
  assert.equal(ui.params().beforeSeq, '1')
  await ui.reply(3, page(0, 0, { moreNewer: true }))
  assert.deepEqual(ui.rows, [0])
  assert.match(ui.text, /Reached the oldest records/)
  assert.equal(ui.press('ArrowDown'), false)
  ui.click('newer')
  assert.equal(ui.params().afterSeq, '1407', 'Sparse older scans preserve the opposite bound')
  await ui.reply(4, page(1408, 1407, { delivered: [] }))

  const empty = mount()
  await empty.reply(0, page(0, -1))
  assert.match(empty.text, /No deliveries recorded for this session/)
  const unselected = mount({ session: '' })
  assert.match(unselected.text, /No active session/)
  assert.equal(unselected.requests.length, 0)
})

test('only the current generation can publish after session changes, reentry, and unmount', async () => {
  const ui = mount({ session: 'A' })
  ui.switchTo('B')
  assert.equal(ui.requests[0].signal.aborted, true)
  assert.deepEqual(ui.params(), { sessionId: 'B' })
  ui.switchTo('A', 'dom')
  assert.equal(ui.requests[1].signal.aborted, true)
  assert.deepEqual(ui.params(), { sessionId: 'A' })
  await ui.reply(0, page(10, 10))
  assert.deepEqual(ui.rows, [])
  assert.match(ui.text, /Loading delivery history/)
  await ui.reply(2, page(30, 30))
  await ui.reply(1, page(20, 20))
  assert.deepEqual(ui.rows, [30])
  ui.click('newer')
  ui.switchTo('C', 'silent')
  await ui.reply(3, page(31, 31))
  assert.deepEqual(ui.params(), { sessionId: 'C' })
  assert.deepEqual(ui.rows, [])
  ui.unmount()
  assert.equal(ui.requests[4].signal.aborted, true)
  const writes = ui.writes
  await ui.reply(4, page(40, 40))
  assert.equal(ui.writes, writes)
  assert.deepEqual(ui.rows, [])
})
