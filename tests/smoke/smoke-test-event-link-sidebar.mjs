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
function runClientWithMockHost (srcCode) {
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
    sidebarRight: { openTab: (kind, options) => { openTabCalls.push({ kind, options }); return 'tab-test-1' } },
    effect: (fn) => { try { const c = fn(); if (typeof c === 'function') effectCleanups.push(c) } catch (_) {} return () => {} },
    inject: (deps, fn) => {
      // Make timeline tab effect run with scope providing slots/sidebarRightTabs/effect
      if (Array.isArray(deps) && deps.includes('sidebarRightTabs')) {
        try { fn(ctxStub) } catch (_) {}
      }
      return { dispose: noop }
    },
    get: (k) => (k === 'sidebarRight' ? ctxStub.sidebarRight : undefined),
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
console.log('')
console.log('[event-link-sidebar] PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) process.exit(1)
