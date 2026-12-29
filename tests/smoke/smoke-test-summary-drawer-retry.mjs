// Execute the shipped drawer with deterministic hooks, clock and HTTP boundary.
// No network, DSH profile, model or additional runtime dependencies.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    var summaryFlights =')
const end = source.indexOf('    function PySetupWizard(', start)
assert.ok(start >= 0 && end > start)
let now = 0
let hooks = [], effects = [], cursor = 0, rendering = false
const calls = []
function useState(initial) {
  const index = cursor++
  const slots = hooks
  if (!(index in slots)) slots[index] = initial
  return [slots[index], update => {
    slots[index] = typeof update === 'function' ? update(slots[index]) : update
  }]
}
const render = runInNewContext(source.slice(start, end) + '\nGreetingCard', {
  useState, useRef: current => useState({ current })[0],
  useEffect: effect => effects.push(effect),
  Date: class extends Date { getHours() { return 10 } static now() { return now } },
  h: (type, props, ...children) => ({ type, props, children }),
  Card: 'card', AnimatedDisclosure: 'drawer', t: key => key,
  API: { summarize: 'mock' }, currentWs: () => 'test',
  apiPost: (_, payload) => {
    assert.equal(rendering, false)
    return new Promise((resolve, reject) => calls.push({ payload, resolve, reject }))
  },
})
function draw(nonce = 0, greeting = { greeting: 'hello', entries: [] }) {
  cursor = 0
  effects = []
  rendering = true
  const tree = render({ nonce, greeting, periodSummary: { groups: { 上午: ['a'], 早晨: ['b'] } } })
  rendering = false
  for (const effect of effects) effect()
  return tree
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return
  if (predicate(node)) return node
  for (const child of Array.isArray(node) ? node : node.children || []) {
    const hit = find(child, predicate)
    if (hit) return hit
  }
}
const flush = () => new Promise(resolve => setImmediate(resolve))
assert.equal(draw(0, null), null)
for (let i = 0; i < 30; i++) draw()
assert.equal(calls.length, 1)
hooks = [] // remount while pending
draw()
assert.equal(calls.length, 1)
calls[0].resolve({ summary: '', works: [], cached: false })
await flush()
for (let i = 0; i < 1040; i++) draw(i)
hooks = []
draw()
await flush()
assert.equal(calls.length, 1)
const retry = tree => find(tree, n => n.type === 'button' && n.props.type === 'button').props.onClick()
retry(draw())
retry(draw())
assert.equal(calls.length, 2)
assert.equal(calls[1].payload.force, true)
calls[1].reject(new Error('429'))
await flush()
draw()
assert.equal(calls.length, 2)
now += 300001
draw() // no automatic timer or render-driven retry
assert.equal(calls.length, 2)
hooks = []
const tree = draw()
assert.equal(calls.length, 3)
find(tree, n => n.type === 'button').props.onClick() // open morning as well
draw()
assert.equal(calls.length, 4)
calls[3].resolve({ cached: true, works: [], summary: '' })
calls[2].resolve({ summary: 'restored', works: [] })
await flush()
const content = JSON.stringify(draw())
assert.match(content, /restored/)
assert.match(content, /empty/)
assert.equal(calls.length, 4)
console.log('PASS drawer retry, remount, empty logs and concurrent periods')
