#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const CLIENT = process.env.DAM_PROPOSAL_UI_CLIENT ? path.resolve(process.env.DAM_PROPOSAL_UI_CLIENT) : path.join(ROOT, 'lib', 'client.js')
const TMP_BASE = 'D:/mv2-research-output/astra-lanes/root-cure/tmp-frontend'
mkdirSync(TMP_BASE, { recursive: true })
for (const key of ['TEMP', 'TMP', 'TMPDIR', 'DSH_HOME']) process.env[key] = TMP_BASE
const NL = String.fromCharCode(10)
let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass += 1; console.log('  ok - ' + msg) } else { fail += 1; console.error('  FAIL - ' + msg) } }
const eq = (a, b, msg) => ok(Object.is(a, b), msg + ' (actual ' + JSON.stringify(a) + ')')

let states = [], effects = [], cursor = 0, exposed = null
const React = {
  Fragment: Symbol('Fragment'),
  Component: function Component(props) { this.props = props },
  createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
  cloneElement: (node, props) => ({ ...node, props: { ...node.props, ...props } }),
  useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
  useRef(initial) { return React.useState(() => ({ current: initial }))[0] },
  useReducer(fn, initial) { const p = React.useState(initial); return [p[0], action => p[1](old => fn(old, action))] },
  useEffect(fn, deps) { const i = cursor++; const old = states[i]; const changed = !old || !old.__effect || !deps || !old.deps || deps.some((d, n) => !Object.is(d, old.deps[n])); if (changed) { if (old && old.__effect && typeof old.cleanup === 'function') old.cleanup(); const record = { __effect: true, deps: deps ? deps.slice() : null, cleanup: null }; states[i] = record; effects.push(() => { record.cleanup = fn() }) } },
  useMemo(fn) { return fn() }, useCallback(fn) { return fn }, useContext() { return {} },
  createContext() { return { Provider: 'Provider', Consumer: 'Consumer' } }, memo(c) { return c }, forwardRef(f) { return f },
  Children: { map: (a, f) => (a || []).map(f) },
}
React.Component.prototype = { constructor: React.Component }
const storageMap = new Map()
const localStorage = { getItem: k => storageMap.has(k) ? storageMap.get(k) : null, setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k), clear: () => storageMap.clear(), key: i => Array.from(storageMap.keys())[i] || null, get length() { return storageMap.size } }
const noop = () => {}
const document = { head: { appendChild: noop }, body: { appendChild: noop, removeChild: noop }, documentElement: { style: { setProperty: noop }, classList: { contains: () => false } }, createElement: () => ({ style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, setAttribute: noop, appendChild: noop, remove: noop }), createElementNS: () => ({ style: {}, setAttribute: noop, appendChild: noop }), createTextNode: text => ({ textContent: text }), querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener: noop, removeEventListener: noop, readyState: 'complete', cookie: '', title: '' }
const navigator = { userAgent: 'node', language: 'zh-CN' }
const window = { localStorage, sessionStorage: localStorage, navigator, document, addEventListener: noop, removeEventListener: noop, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, location: { href: 'http://localhost/', origin: 'http://localhost', search: '', hash: '' }, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }), confirm: () => true, __ModuleLoader__: { load(def) { exposed = def.factory(name => name === 'react' ? React : name === 'react-dom' ? { createPortal: node => node } : {}) } } }
const context = vm.createContext({ window, document, localStorage, sessionStorage: localStorage, navigator, console, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, queueMicrotask, fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve('') }), AbortController, TextEncoder, TextDecoder, URL, URLSearchParams })
const source = readFileSync(CLIENT, 'utf8')
const marker = '    return module.exports'
const injection = ['    exports._proposalQueueTest = { ProposalQueuePanel: ProposalQueuePanel, SettingsPage: SettingsPage, RulesEditPanel: RulesEditPanel, API: API, transport: function (get, post) { apiGet = get; apiPost = post } }', '    return module.exports'].join(NL)
if (source.indexOf(marker) < 0) throw new Error('factory return marker not found')
vm.runInContext(source.replace(marker, injection), context, { filename: CLIENT })
const test = exposed && exposed._proposalQueueTest
ok(!!test && typeof test.ProposalQueuePanel === 'function', 'factory exposed ProposalQueuePanel')
ok(!!test && typeof test.SettingsPage === 'function', 'factory exposed SettingsPage')
ok(!!test && typeof test.RulesEditPanel === 'function', 'factory exposed RulesEditPanel')

function resetHooks() { states = []; effects = []; cursor = 0 }
function frame(Comp, props) { cursor = 0; const tree = Comp(props || {}); const pending = effects; effects = []; pending.forEach(fn => fn()); return tree }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
async function settle(Comp, props, rounds) { let tree = frame(Comp, props); for (let i = 0; i < (rounds || 8); i += 1) { await tick(); tree = frame(Comp, props) } return tree }
function nodes(tree, predicate, out) { out = out || []; if (!tree || typeof tree !== 'object') return out; if (Array.isArray(tree)) { tree.forEach(item => nodes(item, predicate, out)); return out }; if (predicate(tree)) out.push(tree); nodes(tree.props && tree.props.children, predicate, out); nodes(tree.props && tree.props.title, predicate, out); return out }
function flatText(value) { if (typeof value === 'string' || typeof value === 'number') return String(value); if (Array.isArray(value)) return value.map(flatText).join(''); if (value && typeof value === 'object' && value.props) return flatText(value.props.children); return '' }
function byProp(tree, key, value) { return nodes(tree, n => n.props && n.props[key] === value)[0] || null }
const textOf = tree => flatText(tree)

const serverItems = [
  { proposalId: 'p1', target: 'user_rule', text: '必须先查事件再写入。', reason: '近期自动沉淀', status: 'pending', seenCount: 1, createdAt: 1730000000000, lastSeenAt: 1730000000000, sourceEventId: 'evt_p1', originCwd: 'D:/dsh-auto-memory', originNotesPath: null, originLabel: 'dsh-auto-memory', isLegacyMigration: false },
  { proposalId: 'p2', target: 'user_preference', text: '偏好短回执。', reason: '近期自动沉淀', status: 'pending', seenCount: 2, createdAt: 1730000001000, lastSeenAt: 1730000002000, sourceEventId: null, originCwd: 'D:/personal_issue', originNotesPath: null, originLabel: 'personal_issue', isLegacyMigration: false },
  { proposalId: 'p3', target: 'project_note', text: 'Magpie 配置导出内容。', reason: '迁移自 PENDING-USER-MEMORY.md（2026-10-11）', status: 'pending', seenCount: 3, createdAt: 1730000003000, lastSeenAt: 1730000003000, sourceEventId: 'evt_p3', originCwd: null, originNotesPath: null, originLabel: '未知/历史存量', isLegacyMigration: true },
]
const getCalls = [], postCalls = [], postQueue = []
const configFixture = { locale: 'zh', associativeMemoryEnabled: true, memoryAnchorEnabled: true, semanticEngineMode: 'lexical', settingsEntryInDsSettings: true, settingsEntryInPluginsPage: true }
function proposalFixture() { const items = serverItems.map(item => Object.assign({}, item)); const pending = items.filter(item => item.status === 'pending').length; const legacy = items.filter(item => item.status === 'pending' && item.isLegacyMigration).length; return { ok: true, view: 'proposals', total: items.length, pendingCount: pending, countsByTarget: { user_rule: 1, user_preference: 1, project_note: 1 }, countsByOrigin: { legacyMigration: legacy, autoConsolidate: 1, other: Math.max(0, pending - legacy - 1) }, items } }
async function apiGetImpl(url, params) { const call = { url: String(url), params: Object.assign({}, params || {}) }; getCalls.push(call); if (call.url.endsWith('/rules') && call.params.view === 'proposals') return proposalFixture(); if (call.url.endsWith('/rules')) return { path: 'D:/dsh-auto-memory/MEMORY.md', revision: 1, items: [{ text: 'legacy rule' }], preview: 'legacy rule' }; if (call.url.endsWith('/config')) return { config: Object.assign({}, configFixture) }; if (call.url.endsWith('/semantic-status')) return { loaded: true, ready: false, resolvedTier: 'c1' }; if (call.url.endsWith('/handoff-state')) return {}; if (call.url.endsWith('/python-setup/status')) return { pythonPaths: { ok: false } }; if (call.url.endsWith('/update-check')) return { current: '3.4.10', latest: '3.4.10', upToDate: true }; return {} }
function apiPostImpl(url, payload) { const call = { url: String(url), payload: Object.assign({}, payload) }; postCalls.push(call); let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); postQueue.push({ call, resolve, reject }); return promise }
test.transport(apiGetImpl, apiPostImpl)

console.log('== proposal queue initial render ==')
resetHooks()
let tree = await settle(test.ProposalQueuePanel, {}, 10)
ok(getCalls.some(call => call.url.endsWith('/rules') && call.params.view === 'proposals' && call.params.status === 'pending' && call.params.limit === 200), 'proposal GET uses view=proposals, pending and limit=200')
eq(textOf(byProp(tree, 'data-dam-proposal-pending-count', '')), '待审批 3', 'initial pending badge shows 3')
ok(textOf(tree).includes('必须先查事件再写入。') && textOf(tree).includes('Magpie 配置导出内容。'), 'initial render shows all 3 pending proposal texts')
ok(textOf(tree).includes('来源项目：dsh-auto-memory') && textOf(tree).includes('来源项目：personal_issue'), 'source project labels are prominent in each row')
ok(textOf(tree).includes('来源项目未知') && textOf(tree).includes('防止误写进当前项目笔记'), 'unknown project_note warning is visible')
ok(textOf(tree).includes('批准后将写入该项目：'), 'project_note row explains approval write target')
const approve1 = byProp(tree, 'data-dam-proposal-approve', 'p1')
ok(!!approve1, 'first proposal approve button is rendered')
approve1.props.onClick()
tree = frame(test.ProposalQueuePanel, {})
eq(textOf(byProp(tree, 'data-dam-proposal-status', 'p1')), '处理中…', 'approve click immediately changes row status to working')
eq(byProp(tree, 'data-dam-proposal-approve', 'p1').props.disabled, true, 'working row approve button is disabled immediately')
eq(postCalls.length, 1, 'approve click emits one POST')
eq(postCalls[0].payload.op, 'approve-proposal', 'approve POST op is exact')
eq(postCalls[0].payload.proposalId, 'p1', 'approve POST proposalId is exact')
ok(!Object.prototype.hasOwnProperty.call(postCalls[0].payload, 'revision'), 'approve POST has no revision')
serverItems[0] = Object.assign({}, serverItems[0], { status: 'approved' })
postQueue.shift().resolve({ ok: true, status: 'approved', proposal: serverItems[0], remainingPendingCount: 2 })
await tick(); tree = frame(test.ProposalQueuePanel, {})
eq(textOf(byProp(tree, 'data-dam-proposal-status', 'p1')), '✓ 已批准', 'approve success updates row label')
eq(textOf(byProp(tree, 'data-dam-proposal-pending-count', '')), '待审批 2', 'approve success updates pending badge')
const reject2 = byProp(tree, 'data-dam-proposal-reject', 'p2')
ok(!!reject2, 'second proposal reject button is rendered')
reject2.props.onClick()
tree = frame(test.ProposalQueuePanel, {})
eq(textOf(byProp(tree, 'data-dam-proposal-status', 'p2')), '处理中…', 'reject click immediately changes row status to working')
serverItems[1] = Object.assign({}, serverItems[1], { status: 'rejected' })
postQueue.shift().resolve({ ok: true, status: 'rejected', proposal: serverItems[1], remainingPendingCount: 1 })
await tick(); tree = frame(test.ProposalQueuePanel, {})
eq(textOf(byProp(tree, 'data-dam-proposal-status', 'p2')), '✕ 已拒绝', 'reject success updates row label')
eq(textOf(byProp(tree, 'data-dam-proposal-pending-count', '')), '待审批 1', 'reject success updates pending badge')
const approve3 = byProp(tree, 'data-dam-proposal-approve', 'p3')
approve3.props.onClick()
tree = frame(test.ProposalQueuePanel, {})
eq(textOf(byProp(tree, 'data-dam-proposal-status', 'p3')), '处理中…', 'unknown project approval enters working state immediately')
postQueue.shift().reject(Object.assign(new Error('origin-workspace-unknown'), { response: { message: '无法确认来源项目，已取消写入。' } }))
await tick(); tree = frame(test.ProposalQueuePanel, {})
const status3 = textOf(byProp(tree, 'data-dam-proposal-status', 'p3'))
ok(status3.includes('失败') || status3.includes('待审批'), 'unknown project failure does not become approved')
ok(textOf(tree).includes('无法确认来源项目，已取消写入。'), 'backend response.message is shown as friendly row error')
eq(textOf(byProp(tree, 'data-dam-proposal-pending-count', '')), '待审批 1', 'failed operation preserves pending count')
const batchButton = byProp(tree, 'data-dam-proposal-batch-btn', '')
ok(!!batchButton, 'legacy batch reject button is rendered')
const postsBeforeBatch = postCalls.length
batchButton.props.onClick(); tree = frame(test.ProposalQueuePanel, {})
eq(postCalls.length, postsBeforeBatch, 'first batch click only opens confirmation and emits no POST')
const confirmButton = byProp(tree, 'data-dam-proposal-batch-confirm', '')
ok(!!confirmButton, 'batch confirmation control is rendered')
confirmButton.props.onClick(); tree = frame(test.ProposalQueuePanel, {})
eq(postCalls.length, postsBeforeBatch + 1, 'confirmed batch click emits exactly one POST')
eq(postCalls[postCalls.length - 1].payload.op, 'reject-proposals-batch', 'batch POST op is exact')
eq(postCalls[postCalls.length - 1].payload.legacyMigrationOnly, true, 'batch POST legacyMigrationOnly=true')
eq(postCalls[postCalls.length - 1].payload.confirmText, 'REJECT_LEGACY', 'batch POST confirmText is exact')
serverItems[2] = Object.assign({}, serverItems[2], { status: 'rejected' })
postQueue.shift().resolve({ ok: true, rejectedCount: 1, failedCount: 0, remainingPendingCount: 0 })
await tick(); tree = await settle(test.ProposalQueuePanel, {}, 6)
eq(textOf(byProp(tree, 'data-dam-proposal-pending-count', '')), '待审批 0', 'batch success updates pending badge after refresh')

console.log('== legacy RulesEditPanel request isolation ==')
resetHooks()
await settle(test.RulesEditPanel, {}, 4)
const legacyRulesCalls = getCalls.filter(call => call.url.endsWith('/rules'))
ok(legacyRulesCalls.some(call => !Object.prototype.hasOwnProperty.call(call.params, 'view')), 'RulesEditPanel GET /rules has no view parameter')

console.log('== SettingsPage proposals section ==')
resetHooks()
let settingsTree = await settle(test.SettingsPage, {}, 10)
const proposalNodes = nodes(settingsTree, node => node.type === test.ProposalQueuePanel)
ok(proposalNodes.length >= 1, 'SettingsPage renders ProposalQueuePanel element')
let proposalNav = nodes(settingsTree, node => node.type === 'button' && flatText(node.props && node.props.children).includes('提案审批'))[0]
ok(!!proposalNav, 'SettingsPage exposes 提案审批 navigation button')
if (proposalNav) { proposalNav.props.onClick(); settingsTree = frame(test.SettingsPage, {}); proposalNav = nodes(settingsTree, node => node.type === 'button' && flatText(node.props && node.props.children).includes('提案审批'))[0]; ok(proposalNav && proposalNav.props['data-active'] === 'true', 'clicking 提案审批 switches settingsSection to proposals') }

if (!process.env.DAM_PROPOSAL_UI_SKIP_MUTATION) {
  console.log('== mutation must turn immediate-working assertion red ==')
  const anchor = ['        setRowStates(function (prev) {', '          var next = Object.assign({}, prev)', "          next[pid] = { busy: true, status: 'working', failed: false, error: '' }", '          return next', '        })'].join(NL)
  const mutant = path.join(TMP_BASE, 'client-proposal-ui-mutant.js')
  const mutantSource = source.replace(anchor, '        /* mutation: immediate row state removed */')
  ok(mutantSource !== source, 'mutation anchor for immediate working state is unique')
  if (mutantSource !== source) {
    writeFileSync(mutant, mutantSource, 'utf8')
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { cwd: ROOT, env: Object.assign({}, process.env, { DAM_PROPOSAL_UI_CLIENT: mutant, DAM_PROPOSAL_UI_SKIP_MUTATION: '1' }), encoding: 'utf8' })
    ok(child.status !== 0, 'mutated client makes behavior test fail (negative path)')
    if (child.status === 0) console.error(child.stdout || child.stderr || '')
  }
}

console.log('[proposal-queue-ui] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)