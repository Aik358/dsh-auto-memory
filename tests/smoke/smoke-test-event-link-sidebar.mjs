#!/usr/bin/env node
/**
 * CR-10 功能验收：memory_event 回执「侧栏直达格式」+ 点击 dam-event: 链接展开右侧栏定位事件。
 * 纪律：真 import / 真构造 / 真执行 factory 与工具 execute / 断言返回值与副作用 + 负路径 + 变异反向验证。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { eventStorePre } from '../../lib/event-store.js'
import { readEventStorePre } from '../../lib/event-write.js'
import { redrawPlanAfterEventPre } from '../../lib/plan-redraw.js'
import { buildTimelineSingleEventViewPre, handleTimelineViewRequestPre } from '../../lib/timeline-backend.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const tmpBase = process.env.TEMP && /^[dD]:/.test(process.env.TEMP) ? process.env.TEMP : 'D:/mv2-research-output/tmp'
mkdirSync(tmpBase, { recursive: true })
const workDir = mkdtempSync(path.join(tmpBase, 'dam-event-link-test-'))
process.env.DSH_HOME = path.join(workDir, 'dsh-home')
mkdirSync(process.env.DSH_HOME, { recursive: true })

const noop = () => {}
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg) }
}

// ── 1. 真执行 memory_event create & append，验证回执里的「侧栏直达格式」可直接照抄 ──
const IDX = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
function extractMemoryEventTool (srcOverride) {
  const src = srcOverride || IDX
  const start = src.indexOf("defineTool('memory_event'")
  if (start < 0) throw new Error('memory_event definition not found')
  let i = src.indexOf('(', start), depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  const callSrc = src.slice(start, end)
  let captured = null
  const defineToolStub = (name, desc, params, execute) => { captured = { name, desc, params, execute }; return captured }
  const engineStub = {
    resolvePaths: async () => ({ handoffDir: null, projectDir: null, ws: null }),
    refreshEventStatePre: async () => {},
    enqueueEventChangePre: () => {},
    config: { planAutoRedrawEnabled: false },
  }
  const factory = new Function('defineTool', 'eventStorePre', 'V4_EVENT_STORE_FILENAME', 'path', 'engine', 'readEventStorePre', 'redrawPlanAfterEventPre', 'return (' + callSrc + ')')
  const tool = factory(defineToolStub, eventStorePre, 'event-store.json', path, engineStub, readEventStorePre, redrawPlanAfterEventPre)
  const handoffDir = path.join(workDir, 'handoff-' + Math.random().toString(16).slice(2))
  mkdirSync(handoffDir, { recursive: true })
  engineStub.resolvePaths = async () => ({ handoffDir, projectDir: workDir, ws: workDir })
  return { tool, handoffDir, call: (args) => tool.execute(args, { agent: { session: { id: 's-link-test', header: { cwd: workDir } } } }) }
}

// Host sanitizeUrl rule (verified from dsh-client-ui-primitives/lib/client.js): only blocks javascript/vbscript/data/blob and non-parseable URLs
function hostSanitizeUrl (url) {
  try {
    switch (new URL(url).protocol) {
      case 'javascript:': case 'vbscript:': case 'data:': case 'blob:': return ''
      default: return url
    }
  } catch { return '' }
}

async function runToolLinkChecks (label, mutator) {
  const src = mutator ? mutator(IDX) : IDX
  const env = extractMemoryEventTool(src)
  const c1 = await env.call({ action: 'create', name: '点击直达侧栏验收事件', summary: '测试 create 回执链接规范', sections: { goal: '测试链接直达' } })
  const mId = /evt_[0-9a-f]{8}/.exec(c1)
  ok(!!mId, label + ' create 返回含真实 evt_id')
  if (!mId) return
  const eid = mId[0]
  const expectedMd = '[#' + eid + '](dam-event:' + eid + ')'
  ok(c1.includes(expectedMd) && c1.includes('[侧栏直达格式]'), label + ' create 回执含可直接复制的 Markdown 链接 ' + expectedMd)
  const mdHrefMatch = /\]\((dam-event:[^)]+)\)/.exec(c1)
  ok(!!mdHrefMatch && hostSanitizeUrl(mdHrefMatch[1]) === mdHrefMatch[1], label + ' 链接 href 通过宿主 sanitizeUrl 校验（不会被过滤成空）')
  const urlObj = new URL(mdHrefMatch ? mdHrefMatch[1] : 'dam-event:invalid')
  ok(urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:', label + ' 协议非 http/https（宿主 MarkdownAnchor 不会走外部浏览器打开）')

  const a1 = await env.call({ action: 'append', eventId: eid, checkpoint: { kind: 'progress', text: '追加检查点以验证 append 回执链接规范', idemKey: 'link-test-cp-1' } })
  ok(a1.includes(expectedMd) && a1.includes('[侧栏直达格式]'), label + ' append 回执同样含该事件的 Markdown 链接 ' + expectedMd)
  // Verify persistence side effect is real
  const storeOnDisk = JSON.parse(readFileSync(path.join(env.handoffDir, 'event-store.json'), 'utf8'))
  ok(storeOnDisk.events.length === 1 && storeOnDisk.events[0].id === eid, label + ' 事件真实落盘且 ID 与回执链接一致')
  return { eid, handoffDir: env.handoffDir }
}

const realToolRes = await runToolLinkChecks('[正路径]')
// Negative path: nonexistent eventId append must NOT emit a fake success link
const negEnv = extractMemoryEventTool(IDX)
const negRet = await negEnv.call({ action: 'append', eventId: 'evt_0000dead', checkpoint: { text: 'should fail', idemKey: 'neg-1' } })
ok(!negRet.includes('(dam-event:evt_0000dead)') && !negRet.includes('[侧栏直达格式]'), '[负路径] append 到不存在的事件时不伪造可点击直达链接')

// ── 2. 后端单事件详情（op=event）真调用 + 跨事件 404 负路径 ──
const evForBackend = {
  id: 'evt_ab12cd34', name: '后端单事件定位测试', status: 'active', summary: '摘要内容',
  sections: { goal: '目标A', doing: '在做B', deadend: '坑C', next: '下一步D' },
  checkpoints: [
    { at: Date.now() - 60000, kind: 'progress', text: '第一条业务检查点', idemKey: 'k1' },
    { at: Date.now(), kind: 'progress', text: '第二条业务检查点', idemKey: 'k2' },
  ],
}
const single = buildTimelineSingleEventViewPre({ events: [evForBackend], eventId: 'evt_ab12cd34' })
ok(single.ok === true && single.eventId === 'evt_ab12cd34' && single.name === '后端单事件定位测试', 'buildTimelineSingleEventViewPre 返回目标事件详情')
ok(Array.isArray(single.items) && single.items.length === 2 && single.sections.next === '下一步D', '单事件详情包含 2 条检查点与四段 next')
const single404 = buildTimelineSingleEventViewPre({ events: [evForBackend], eventId: 'evt_notexist' })
ok(single404.status === 404 && single404.ok === false, '[负路径] 不存在或跨工作区的 eventId 返回 404 不泄露')

// ── 3. 真执行 client.js factory → apply(ctx) → 真触发 document click 监听 → 断言 openTab 与组件 focusEventId ──
function runClientWithMockHost (srcCode, opts) {
  const o = opts || {}
  const loaded = []
  const docListeners = {} // type -> [fn]
  const openTabCalls = []
  const slotsRegistered = []
  const effectCleanups = []
  const noop = () => {}
  const mkEl = () => ({
    style: { setProperty: noop, cssText: '' }, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: (c) => c, removeChild: noop, setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
    addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    insertBefore: noop, contains: () => false, focus: noop, blur: noop, click: noop,
    firstChild: null, parentNode: null, children: [], textContent: '', innerHTML: '', value: '',
  })
  const store = new Map()
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
  const documentStub = {
    head: Object.assign(mkEl(), { querySelector: () => null }), body: mkEl(), documentElement: mkEl(),
    createElement: mkEl, createElementNS: mkEl, createTextNode: () => mkEl(),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (type, fn, cap) => { (docListeners[type] = docListeners[type] || []).push(fn) },
    removeEventListener: (type, fn) => { docListeners[type] = (docListeners[type] || []).filter(f => f !== fn) },
    readyState: 'complete', cookie: '', title: '',
  }
  // Minimal React hook runtime with real useState/useEffect behavior for component call
  function makeHookRunner () {
    let states = [], effects = [], cursor = 0, cleanups = []
    const React = {
      createElement: (type, props, ...kids) => ({ type, props: props || {}, children: kids }),
      useState: (init) => {
        const idx = cursor++
        if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init
        const setS = (v) => { states[idx] = typeof v === 'function' ? v(states[idx]) : v }
        return [states[idx], setS]
      },
      useEffect: (fn, deps) => { effects.push(fn); cursor++ },
      useMemo: (f) => f(),
      useRef: (v) => ({ current: v }),
      useCallback: (f) => f,
      useSyncExternalStore: (_sub, get) => get(),
      Fragment: 'Fragment',
    }
    return {
      React,
      render (Comp, props) { cursor = 0; effects = []; return Comp(props) },
      flushEffects () { for (const f of effects) { try { const c = f(); if (typeof c === 'function') cleanups.push(c) } catch (_) {} } effects = [] },
    }
  }
  const hookRt = makeHookRunner()
  const React = hookRt.React
  const sandbox = {
    console: { log: noop, warn: noop, error: noop },
    window: {
      __ModuleLoader__: { load: (entry) => loaded.push(entry) },
      addEventListener: noop, removeEventListener: noop, setTimeout, clearTimeout, setInterval, clearInterval,
      localStorage: storage, sessionStorage: storage,
      location: { href: 'http://127.0.0.1:19387/', origin: 'http://127.0.0.1:19387', search: '', hash: '' },
      navigator: { userAgent: 'node', language: 'zh-CN' },
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
      requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
      innerWidth: 1440, innerHeight: 900,
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    },
    document: documentStub, localStorage: storage, sessionStorage: storage,
    navigator: { userAgent: 'node', language: 'zh-CN' },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
    fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, items: [], groups: [], snapshot: {} }), text: () => Promise.resolve('{}') }),
    TextEncoder, TextDecoder, URL, URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  }
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  const vctx = vm.createContext(sandbox)
  new vm.Script(srcCode, { filename: 'client-link-test.js' }).runInContext(vctx, { timeout: 30000 })
  const entry = loaded[loaded.length - 1]
  const ex = entry.factory((name) => (name === 'react' ? React : {}))
  const ctxStub = {
    slots: {
      inject: (_name, fn) => { try { fn() } catch (_) {} return () => {} },
      register: (opts, Comp) => { slotsRegistered.push({ opts, Comp }); return () => {} },
    },
    sidebarRightTabs: { register: () => () => {} },
    get sidebarRight () { return o.omitSidebarRightProp ? undefined : { openTab: (kind, options) => { openTabCalls.push({ kind, options }); return 'tab-test-1' } } },
    get reflect () { return { get: (k) => (k === 'sidebarRight' && !o.omitSidebarRightProp ? (o.omitSidebarRightProp ? undefined : { openTab: (kind, options) => { openTabCalls.push({ kind, options }); return 'tab-test-1' } }) : undefined) } },
    effect: (fn) => { try { const c = fn(); if (typeof c === 'function') effectCleanups.push(c) } catch (_) {} return () => {} },
    inject: (deps, fn) => {
      // Make timeline tab effect run with scope providing slots/sidebarRightTabs/effect
      if (Array.isArray(deps) && deps.includes('sidebarRightTabs')) {
        try { fn(ctxStub) } catch (_) {}
      }
      return { dispose: noop }
    },
    get: (k) => (k === 'sidebarRight' && !o.omitSidebarRightProp ? ctxStub.sidebarRight : undefined),
    on: () => () => {},
    emit: noop,
  }
  let applyErr = null
  try { ex.apply(ctxStub) } catch (e) { applyErr = e }
  return { ex, ctxStub, openTabCalls, slotsRegistered, docListeners, hookRt, applyErr, cleanup: () => { for (const c of effectCleanups) { try { c() } catch (_) {} } } }
}

const CL_SRC = readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')
const hostRun = runClientWithMockHost(CL_SRC)
ok(!hostRun.applyErr, 'client.js 真执行 apply(ctx) 不抛异常' + (hostRun.applyErr ? ': ' + hostRun.applyErr.message : ''))

const footerReg = hostRun.slotsRegistered.find(r => r.opts && r.opts.name === 'sidebar.footer.action')
ok(!!footerReg, '左下角 sidebar.footer.action 已常驻注册「进展」按钮（无需配置开关即可见）')
// 懒挂载断言移到点击之后

// 3a. Click capture listener is registered on document
const clickHandlers = hostRun.docListeners.click || []
ok(clickHandlers.length > 0, 'document 上已挂载捕获阶段 click 监听')

if (clickHandlers.length > 0) {
  const before = hostRun.openTabCalls.length
  let prevented = false, stopped = false
  const fakeAnchor = { getAttribute: (n) => (n === 'href' ? 'dam-event:evt_ab12cd34' : null) }
  const fakeEvt = {
    button: 0,
    target: { closest: (sel) => (String(sel).includes('a[href^="dam-event:"]') ? fakeAnchor : null) },
    preventDefault: () => { prevented = true },
    stopPropagation: () => { stopped = true },
  }
  for (const h of clickHandlers) h(fakeEvt)
  const newCalls = hostRun.openTabCalls.slice(before)
  ok(prevented && stopped, '点击 a[href^=dam-event:] 时 preventDefault + stopPropagation（不触发浏览器跳转）')
  ok(newCalls.length === 1 && newCalls[0].options && newCalls[0].options.params && newCalls[0].options.params.eventId === 'evt_ab12cd34', '点击事件链接真实调用 sidebarRight.openTab 并携带 eventId=evt_ab12cd34（实际调用次数 ' + newCalls.length + '）')
  const paneRegAfterClick = hostRun.slotsRegistered.find(r => r.opts && r.opts.name === 'sidebar.right.pane.tab' && typeof r.opts.inject === 'function')
  ok(!!paneRegAfterClick, '默认 timelineSidebarEnabled=false 下首次点击链接会自动懒注册 sidebar.right.pane.tab 页签（无需先开配置开关）')

  // 3b. Negative: click normal https link -> must NOT preventDefault, must NOT openTab
  const before2 = hostRun.openTabCalls.length
  let prevented2 = false
  const normalEvt = {
    button: 0,
    target: { closest: () => null },
    preventDefault: () => { prevented2 = true },
    stopPropagation: noop,
  }
  for (const h of clickHandlers) h(normalEvt)
  ok(!prevented2 && hostRun.openTabCalls.length === before2, '[负路径] 点击普通外部链接不被劫持、不展开时间线')

  // 3c. Negative: forged malformed dam-event href -> must NOT openTab
  const before3 = hostRun.openTabCalls.length
  const badAnchor = { getAttribute: () => 'dam-event:javascript:alert(1)' }
  const badEvt = { button: 0, target: { closest: () => badAnchor }, preventDefault: noop, stopPropagation: noop }
  for (const h of clickHandlers) h(badEvt)
  ok(hostRun.openTabCalls.length === before3, '[负路径] 非法 dam-event 载荷（非 evt_xxxx）不会触发 openTab')
}

// 3d. Verify DamTimelineRightTabBody passes focusEventId from official useTabInfo().tab.navigation.params AND from click notify
const paneRegFinal = hostRun.slotsRegistered.find(r => r.opts && r.opts.name === 'sidebar.right.pane.tab' && typeof r.opts.inject === 'function')
if (paneRegFinal && paneRegFinal.Comp) {
  const TabBody = paneRegFinal.Comp
  const focusPropsSeen = []
  // Extract damTimelineComps.TimelineBody via rendering output tree
  const out1 = hostRun.hookRt.render(TabBody, {
    tabSessionId: 's-tab-1',
    useTabInfo: () => ({ tab: { sessionId: 's-tab-1', visible: true, navigation: { params: { eventId: 'evt_ab12cd34' } } } }),
  })
  ok(out1 && out1.props && out1.props.focusEventId === 'evt_ab12cd34' && out1.props.sessionId === 's-tab-1', 'DamTimelineRightTabBody 从官方 useTabInfo().tab.navigation.params 读取 focusEventId 并传给 TimelineBody（实测 ' + JSON.stringify(out1 && out1.props && { focusEventId: out1.props.focusEventId, sessionId: out1.props.sessionId }) + '）')
  ok(out1.props && out1.props.api && typeof out1.props.api.fetchEvent === 'function', 'TimelineBody 收到的 api 含 fetchEvent（走 op=event 详情接口）')
  // Simulate clicking another link while tab is already mounted -> damTimelineNotifyFocus updates focusEventId
  const out2 = hostRun.hookRt.render(TabBody, { tabSessionId: 's-tab-1' })
  hostRun.hookRt.flushEffects()
  // trigger click on another event
  const fakeAnchor2 = { getAttribute: () => 'dam-event:evt_deadbeef' }
  for (const h of clickHandlers) h({ button: 0, target: { closest: () => fakeAnchor2 }, preventDefault: noop, stopPropagation: noop })
  const out3 = hostRun.hookRt.render(TabBody, { tabSessionId: 's-tab-1' })
  ok(out3 && out3.props && out3.props.focusEventId === 'evt_deadbeef', '页签已挂载时再点另一个事件链接，focusEventId 通过监听通知切换为 evt_deadbeef（实测 ' + (out3 && out3.props && out3.props.focusEventId) + '）')
}


// ── 3e. Logo 三落点 + 直达详情视图 + focusSeq 重触发 + 返回时间线（真执行，非字符串断言）──
async function runDirectDetailAndLogoTests() {
  function walkTree(n, out = []) {
    if (n === null || n === undefined || typeof n !== 'object') return out
    if (Array.isArray(n)) { for (const k of n) walkTree(k, out); return out }
    out.push(n)
    if (Array.isArray(n.children)) for (const k of n.children) walkTree(k, out)
    if (n.props && n.props.children !== undefined && !Array.isArray(n.props.children)) walkTree(n.props.children, out)
    return out
  }
  function createElementImpl(type, p, ...kids) {
    const flat = []
    const pushK = (k) => { if (Array.isArray(k)) k.forEach(pushK); else if (k !== null && k !== undefined && k !== false && k !== true) flat.push(k) }
    if (p && p.children !== undefined) pushK(p.children)
    kids.forEach(pushK)
    return { type, props: p || {}, children: flat }
  }
  const expectedLogoSrc = 'data:image/svg+xml;base64,' + readFileSync(path.join(ROOT, 'icon.svg')).toString('base64')

  // (A) Footer button Logo <img>
  const footerTree = footerReg.Comp({ wide: true })
  const footerImgs = walkTree(footerTree).filter(n => n.type === 'img')
  ok(footerImgs.length === 1 && footerImgs[0].props.src === expectedLogoSrc && footerImgs[0].props.width === 16, '左下角「进展」按钮已带插件中心 icon.svg Logo（16x16 <img>，src 为 icon.svg 精确 base64）')

  // (B) Tab title Logo registered in sidebar.right.pane.tab.title
  const titleReg = hostRun.slotsRegistered.find(r => r.opts && r.opts.name === 'sidebar.right.pane.tab.title' && r.opts.key)
  ok(!!titleReg, '已注册 sidebar.right.pane.tab.title 自定义页签标题（带 Logo + 标题文字）')
  if (titleReg) {
    const titleTree = titleReg.Comp({})
    const titleImgs = walkTree(titleTree).filter(n => n.type === 'img')
    ok(titleImgs.length === 1 && titleImgs[0].props.src === expectedLogoSrc, '右侧栏页签标题 Logo src 精确等于插件中心 icon.svg base64')
  }

  // (C) Mount TimelineBody with a self-contained deps-aware hook runner (state preserved per hook index across renders)
  function mountComponent(Component, initialProps, ReactObj) {
    let states = [], refs = [], memos = [], effects = [], pending = [], cursor = 0
    let props = initialProps, tree = null
    function eqDeps(a, b) { if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false; return true }
    const R = {
      createElement: createElementImpl,
      Fragment: 'Fragment',
      useState: (init) => { const i = cursor++; if (!(i in states)) states[i] = typeof init === 'function' ? init() : init; const s = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v }; return [states[i], s] },
      useRef: (v) => { const i = cursor++; if (!refs[i]) refs[i] = { current: v }; return refs[i] },
      useMemo: (f, d) => { const i = cursor++; if (memos[i] && eqDeps(memos[i].d, d)) return memos[i].v; const v = f(); memos[i] = { d: d ? d.slice() : d, v }; return v },
      useEffect: (f, d) => { const i = cursor++; const prev = effects[i]; if (!prev || !eqDeps(prev.d, d)) pending.push({ i, f, d: d ? d.slice() : d }) },
      useCallback: (f) => f,
      useSyncExternalStore: (_s, g) => g(),
    }
    // Bind ReactObj hooks to this component's stateful instance so createTimelineComponents' internal hooks route here
    void ReactObj
    function collectAndRender(node) {
      if (node === null || node === undefined || typeof node !== 'object') return node
      if (Array.isArray(node)) return node.map(collectAndRender).filter(x => x !== null && x !== undefined)
      if (typeof node.type === 'function') {
        try { return collectAndRender(node.type(node.props || {})) } catch (_) { return null }
      }
      const p = Object.assign({}, node.props)
      if (p.children !== undefined) p.children = collectAndRender(p.children)
      return { type: node.type, props: p, children: (node.children || []).map(collectAndRender).filter(x => x !== null && x !== undefined), key: node.key || (node.props && node.props.key) }
    }
    function doRender() {
      cursor = 0; pending = []
      // Swap hook functions on shared hookCtx object referenced by createTimelineComponents deps
      activeHooks.useState = R.useState; activeHooks.useRef = R.useRef; activeHooks.useMemo = R.useMemo; activeHooks.useEffect = R.useEffect
      const raw = Component(props)
      tree = collectAndRender(raw)
      const todo = pending.slice(); pending = []
      for (const e of todo) {
        if (effects[e.i] && typeof effects[e.i].cleanup === 'function') { try { effects[e.i].cleanup() } catch (_) {} }
        let cleanup = null
        try { cleanup = e.f() } catch (_) {}
        effects[e.i] = { d: e.d, cleanup }
      }
      return tree
    }
    tree = doRender()
    return {
      get tree() { return tree },
      rerender(nextProps) { if (nextProps) props = Object.assign({}, props, nextProps); return doRender() },
      findAll(pred) { return walkTree(tree).filter(pred) },
      textContent() {
        const parts = []
        function tx(n) {
          if (n === null || n === undefined || typeof n === 'boolean') return
          if (typeof n === 'string' || typeof n === 'number') { parts.push(String(n)); return }
          if (Array.isArray(n)) { n.forEach(tx); return }
          if (typeof n === 'object') { if (Array.isArray(n.children)) n.children.forEach(tx); else if (n.props && n.props.children !== undefined) tx(n.props.children) }
        }
        tx(tree)
        return parts.join(' ')
      },
      unmount() { for (const e of effects) if (e && typeof e.cleanup === 'function') { try { e.cleanup() } catch (_) {} } },
    }
  }

  const activeHooks = { useState: null, useRef: null, useMemo: null, useEffect: null }
  const ReactFacade = {
    createElement: createElementImpl,
    useState: (...a) => activeHooks.useState(...a),
    useRef: (...a) => activeHooks.useRef(...a),
    useMemo: (...a) => activeHooks.useMemo(...a),
    useEffect: (...a) => activeHooks.useEffect(...a),
  }
  const tlModSrc = readFileSync(path.join(ROOT, 'lib', 'client', 'timeline-view.js'), 'utf8')
  function loadTLFromSource(src) {
    const sb = { module: { exports: {} }, globalThis: null, console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, Intl, Date, Number, String, Array, Object, Math, JSON, RegExp, Error }
    sb.globalThis = sb
    vm.runInNewContext(src, sb, { filename: 'timeline-view-test.js' })
    return sb.module.exports.createTimelineComponents({ h: createElementImpl, React: ReactFacade, useState: ReactFacade.useState, useRef: ReactFacade.useRef, useMemo: ReactFacade.useMemo, useEffect: ReactFacade.useEffect })
  }

  const REAL_DETAIL = {
    ok: true, eventId: 'evt_ab12cd34', name: 'Memory V2 直达验收测试事件', status: 'active',
    summary: '这是一条用于验证点击链接直达详情的真实事件摘要。', outcome: '',
    sections: { goal: '验证直达打开事件本体', doing: '正在验证整面板详情渲染', deadend: '旧版只显示时间线小卡', next: '用户点击链接后应直接看到本页' },
    totalCheckpoints: 2,
    items: [
      { key: 'cp-2', eventId: 'evt_ab12cd34', at: Date.now(), day: '2026-12-27', kind: 'progress', summary: '第二条检查点内容' },
      { key: 'cp-1', eventId: 'evt_ab12cd34', at: Date.now() - 60000, day: '2026-12-27', kind: 'progress', summary: '第一条检查点内容' },
    ],
  }
  const tlComps = loadTLFromSource(tlModSrc)
  let fetchEventCalls = []
  const apiMock = {
    fetchEvent: (o) => { fetchEventCalls.push(o); return Promise.resolve(REAL_DETAIL) },
    fetchSnapshot: () => Promise.resolve({ schema: 'dam.timeline.v1', focus: [], history: { items: [] }, timeBasis: { dayBoundaryMinutes: 450 }, groups: [] }),
    fetchEvidence: (o) => Promise.resolve({ grade: 'A', eventId: o.eventId, cpKey: o.cpKey, quote: '原话内容' }),
  }
  const m = mountComponent(tlComps.TimelineBody, { sessionId: 's-tab-1', api: apiMock, visible: false, focusEventId: '' }, ReactFacade)
  await new Promise(r => setTimeout(r, 20))
  m.rerender({})
  ok(m.findAll(n => n.type === 'div' && n.props && n.props.className === 'dam-tl-timeline').length === 1, '初始无 focusEventId 时显示通用时间线容器')

  m.rerender({ focusEventId: 'evt_ab12cd34', focusSeq: 1 })
  await new Promise(r => setTimeout(r, 25))
  m.rerender({})
  ok(fetchEventCalls.length === 1 && fetchEventCalls[0].eventId === 'evt_ab12cd34', '点链接后真实调用 api.fetchEvent 拉取该事件详情（调用 ' + fetchEventCalls.length + ' 次）')
  ok(m.findAll(n => n.type === 'div' && n.props && n.props['data-dam-event-detail'] === 'evt_ab12cd34').length === 1, '点击后整面板渲染 data-dam-event-detail 详情视图（不是时间线小卡）')
  ok(m.findAll(n => n.type === 'div' && n.props && n.props.className === 'dam-tl-timeline').length === 0, '直达详情打开时不显示下方通用时间线干扰区（专注事件本体）')
  const detailText = m.textContent()
  ok(detailText.includes('Memory V2 直达验收测试事件') && detailText.includes('这是一条用于验证点击链接直达详情的真实事件摘要。') && detailText.includes('验证直达打开事件本体') && detailText.includes('用户点击链接后应直接看到本页'), '详情视图展示事件名称、摘要、目标与下一步等四段内容')
  ok(detailText.includes('第二条检查点内容') && detailText.includes('第一条检查点内容') && detailText.includes('查看原话'), '详情视图展示完整检查点列表与「查看原话」入口')
  ok(m.findAll(n => n.type === 'img' && n.props && n.props.src === expectedLogoSrc).length >= 1, '事件详情视图头部显示插件中心 Logo')

  m.rerender({ focusEventId: 'evt_ab12cd34', focusSeq: 2 })
  await new Promise(r => setTimeout(r, 25))
  m.rerender({})
  ok(fetchEventCalls.length === 2, '连点同一个事件链接（focusEventId 不变、focusSeq 递增）重新触发 fetchEvent（实测 ' + fetchEventCalls.length + ' 次）')

  const backBtns = m.findAll(n => n.type === 'button' && n.props && n.props['data-dam-back-timeline'] === '1')
  ok(backBtns.length === 1, '详情顶部存在「返回进展时间线」按钮')
  if (backBtns.length === 1) {
    backBtns[0].props.onClick()
    m.rerender({ focusEventId: '', focusSeq: 2 })
    ok(m.findAll(n => n.type === 'div' && n.props && n.props['data-dam-event-detail']).length === 0 && m.findAll(n => n.type === 'div' && n.props && n.props.className === 'dam-tl-timeline').length === 1, '点击「返回进展时间线」后切回通用时间线视图')
  }
  m.unmount()

  // Negative: 404 from fetchEvent -> error box + back button present, no crash
  const mErr = mountComponent(tlComps.TimelineBody, { sessionId: 's-tab-1', visible: false, focusEventId: 'evt_99999999', focusSeq: 1, api: { fetchEvent: () => Promise.reject(new Error('HTTP 404 当前工作区未找到事件')), fetchSnapshot: () => Promise.resolve({}) } }, ReactFacade)
  await new Promise(r => setTimeout(r, 25))
  mErr.rerender({})
  ok(mErr.findAll(n => n.props && n.props['data-dam-detail-error'] === '1').length === 1 && mErr.findAll(n => n.type === 'button' && n.props && n.props['data-dam-back-timeline'] === '1').length === 1, '[负路径] 事件不存在/接口 404 时详情视图显示错误提示与返回按钮，不白屏不崩溃')
  mErr.unmount()

  // Mutation: remove focusSeq from effect deps -> repeated-click assertion must go red
  const targetDep = '}, [focusEvId, focusSeq, sessionId, typeof api.fetchEvent === "function"]);'
  const mutTv = tlModSrc.split(targetDep).length === 2 ? tlModSrc.replace(targetDep, '}, [focusEvId, sessionId, typeof api.fetchEvent === "function"]);') : tlModSrc
  ok(mutTv !== tlModSrc, '[变异验证] focusSeq 依赖锚串恰命中 1 次')
  if (mutTv !== tlModSrc) {
    const mComps = loadTLFromSource(mutTv)
    let mCalls = 0
    const mm = mountComponent(mComps.TimelineBody, { sessionId: 's-tab-1', visible: false, focusEventId: 'evt_ab12cd34', focusSeq: 1, api: { fetchEvent: () => { mCalls++; return Promise.resolve(REAL_DETAIL) } } }, ReactFacade)
    await new Promise(r => setTimeout(r, 20))
    mm.rerender({ focusSeq: 2 })
    await new Promise(r => setTimeout(r, 20))
    mm.rerender({})
    ok(mCalls === 1, '[变异验证] 去掉 focusSeq 依赖后连点同一事件不再重新拉取（mCalls=' + mCalls + '，证明重触发断言非恒真）')
    mm.unmount()
  }
}

try {
  await runDirectDetailAndLogoTests()
} catch (eTL) {
  fail++
  console.log('  FAIL 扩展详情测试抛异常: ' + ((eTL && eTL.stack) || eTL))
}
hostRun.cleanup()

// ── 4. 变异反向验证：把点击监听里的 openDamTimelineInSidebar 调用去掉，上面断言必须变红 ──
const mutSrc = CL_SRC.replace("if (/^evt_[0-9a-f]{4,}$/i.test(eid)) openDamTimelineInSidebar({ eventId: eid })", "if (/^evt_[0-9a-f]{4,}$/i.test(eid)) { /* mutated away */ }")
ok(mutSrc !== CL_SRC, '变异副本构造成功（锚串命中 1 次）')
if (mutSrc !== CL_SRC) {
  const mutRun = runClientWithMockHost(mutSrc)
  const mBefore = mutRun.openTabCalls.length
  let mPrevented = false
  const fakeAnchor = { getAttribute: () => 'dam-event:evt_ab12cd34' }
  for (const h of (mutRun.docListeners.click || [])) h({ button: 0, target: { closest: () => fakeAnchor }, preventDefault: () => { mPrevented = true }, stopPropagation: noop })
  ok(mutRun.openTabCalls.length === mBefore, '[变异验证] 移除 openDamTimelineInSidebar 调用后，点击链接不再触发 openTab（证明正路径断言非恒真）')
  mutRun.cleanup()
}

// Also mutation on tool return hint: removing link spec makes create receipt lose the dam-event link
const mutToolSrc = IDX.split("dam-event:").join("mutated-scheme:")
if (mutToolSrc !== IDX) {
  const mutEnv = extractMemoryEventTool(mutToolSrc)
  const mutC = await mutEnv.call({ action: 'create', name: '变异测试事件', summary: 's' })
  ok(!mutC.includes('dam-event:evt_') && mutC.includes('事件已建立:'), '[变异验证] 去掉 create 回执链接提示后回执不再含 dam-event 链接（证明回执断言非恒真）')
} else {
  ok(false, '工具回执提示变异锚串未命中')
}

try { rmSync(workDir, { recursive: true, force: true }) } catch (_) {}
// ── 3f. 真机契约回归：exports.inject 必须声明 sidebarRight，且解析器不能只依赖 ctx.get ──
{
  // (1) 生产 client.js 的 inject 列表必须包含官方服务名 sidebarRight（宿主通过 ctx.reflect.provide 注册，未声明则 ctx.sidebarRight 恒 undefined）
  const injectM = CL_SRC.match(/exports\.inject\s*=\s*\[([^\]]*)\]/)
  ok(!!injectM, '客户端导出 inject 列表可定位')
  const injectList = injectM ? injectM[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : []
  ok(injectList.includes('sidebarRight'), '★ inject 列表显式声明 sidebarRight（根因回归：漏声明导致 ctx.sidebarRight 恒为 undefined、点击链接无法打开页签）（实测 ' + JSON.stringify(injectList) + '）')

  // (2) 解析器必须存在且按 ctx.sidebarRight 优先（真机路径），ctx.get 仅兜底
  ok(/function damResolveSidebarRight\(ctx\)/.test(CL_SRC), '存在统一解析器 damResolveSidebarRight')
  const resolverStart = CL_SRC.indexOf('function damResolveSidebarRight(ctx)')
  const resolverBody = resolverStart < 0 ? '' : CL_SRC.slice(resolverStart, resolverStart + 800)
  const iFirstSidebar = resolverBody.indexOf('ctx.sidebarRight')
  const iReflect = resolverBody.indexOf('ctx.reflect')
  const iGet = resolverBody.indexOf("ctx.get('sidebarRight')")
  ok(iFirstSidebar >= 0 && iFirstSidebar < iReflect && iReflect < iGet, '解析器顺序为 ctx.sidebarRight → ctx.reflect.get → ctx.get 兜底（实测 ' + JSON.stringify({ iFirstSidebar, iReflect, iGet }) + '）')

  // (3) ★负路径：模拟真实宿主（ctx 上没有 sidebarRight 属性、也没有 ctx.get）时，点击链接必须调用 openTab 失败并告警，绝不静默
  const spy = []
  const sandboxReal = runClientWithMockHost(CL_SRC, { omitSidebarRightProp: true })
  ok(!sandboxReal.applyErr, '真实宿主形态（ctx 无 sidebarRight 属性）下 client.js 仍可装配不抛异常' + (sandboxReal.applyErr ? ': ' + sandboxReal.applyErr.message : ''))
  const realHandlers = sandboxReal.docListeners.click || []
  const beforeReal = sandboxReal.openTabCalls.length
  for (const h of realHandlers) h({ button: 0, target: { closest: () => ({ getAttribute: () => 'dam-event:evt_ab12cd34' }) }, preventDefault: () => {}, stopPropagation: () => {} })
  ok(sandboxReal.openTabCalls.length === beforeReal, '★[负路径] 宿主未提供 sidebarRight 服务时不得凭空调用 openTab（证明断言测的是真实服务获取路径）')
  sandboxReal.cleanup()
}
console.log('')
console.log('[event-link-sidebar] PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) process.exit(1)
