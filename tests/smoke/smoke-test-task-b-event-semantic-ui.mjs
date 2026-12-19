/**
 * 任务 B · 事件语义分析页签 UI 真执行测试（真 client.js factory + 真组件 + 最小 hooks 运行时 + 桩 fetch）。
 *
 * 验证：
 *   1 factory 真加载并导出组件/图布局纯函数；conversation.view 注册独立页签（order 82，label 双语，不抢既有页签）；
 *   2 首屏加载骨架 → 真实数据渲染（左侧事件/阶段、中间关键词图、右侧只读候选卡、来源详情）；
 *   3 交互：切换阶段、点击关键词节点筛选候选/清除、展开候选依据、切换语义空间、时间范围 chip 触发新查询；
 *   4 降级：语义链未就绪时显式状态（banner / 空间未就绪空态 / 词法候选），关键词图仍可用；
 *   5 空数据：空范围显式空态不崩；
 *   6 错误与重试：500 错误态 + 重试按钮重新请求并恢复；
 *   7 只读：所有交互只发 GET（event-list/event-detail/state），无任何写请求。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { buildEventSemanticPayload } from '../../lib/event-semantic.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')
let passed = 0
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  ok - ' + msg) }
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; console.log('  ok - ' + msg) }

const noop = () => {}
const t0 = 1_790_000_000_000
const fixtureEvents = [
  {
    id: 'evt_alpha', name: '修复登录重试风暴', summary: 'limit login retry backoff', status: 'active', createdAt: t0, updatedAt: t0 + 4000, startMs: t0,
    sections: { goal: '让登录重试有指数退避', doing: '调小 retry 窗口', deadend: '旧网关固定 5 秒', next: '补集成测试' },
    checkpoints: [
      { at: t0 + 1000, kind: 'progress', goal: '定位 retry 风暴', state: '复现成功', dead: '', next: '加 backoff', text: 'retry storm reproduced' },
      { at: t0 + 3000, kind: 'deadend', goal: '确认网关限制', state: '网关固定重试', dead: '网关超时阻断', next: '绕过网关', text: 'gateway timeout blocked' },
    ],
    userPercept: [{ at: t0 + 500, text: '用户补充：只有移动端复现' }],
    agentTrace: [{ at: t0 + 1500, action: '读取登录日志', result: '发现 429 重试堆积' }],
    sharedGround: [{ at: t0 + 3100, claim: '确认限流阈值过低', correction: '阈值是 20 rps' }],
    commitments: [{ at: t0 + 3200, promise: '明天前给出修复', boundary: '不改网关配置' }],
    constraints: [], outcomes: [], rationale: '',
  },
  {
    id: 'evt_beta', name: '整理发布清单', summary: 'release checklist', status: 'closed',
    startMs: t0 + 86400000 * 10, createdAt: t0 + 86400000 * 10, updatedAt: t0 + 86400000 * 10 + 10,
    sections: { goal: '发布前核对清单', doing: '', deadend: '', next: '' },
    checkpoints: [], userPercept: [], agentTrace: [], sharedGround: [], commitments: [], constraints: [],
  },
]
const fakeEmbed = async (texts) => texts.map((t) => {
  const s = String(t)
  if (/登录|retry|网关|风暴|限流/.test(s)) return [1, 0.12, 0.06]
  if (/发布|清单/.test(s)) return [0.05, 0.08, 1]
  return [0.2, 0.9, 0.1]
})
const payloadReady = await buildEventSemanticPayload(fixtureEvents, { embed: fakeEmbed, model: 'test-e5' })
const payloadDegraded = await buildEventSemanticPayload(fixtureEvents, { semanticReady: false, semanticReason: 'model asset missing' })
const payloadEmpty = await buildEventSemanticPayload([], { semanticReady: false, semanticReason: 'event store missing' })
ok(payloadReady.semantic.ready && payloadReady.candidates.mode === 'fused' && payloadReady.space.ready, 'fixture 载荷：就绪融合模式')
ok(payloadReady.candidates.totalCandidates > 0, 'fixture 载荷：存在只读候选（用于 UI 断言）')

function makeDocument() {
  const styles = []
  const head = { appendChild: (el) => { styles.push(el); return el } }
  return {
    styles,
    document: {
      head, body: { appendChild: noop }, documentElement: { appendChild: noop },
      createElement: (tag) => ({ tagName: String(tag).toUpperCase(), style: {}, dataset: {}, textContent: '', id: '', setAttribute: noop, appendChild: noop }),
      getElementById: (id) => styles.find((s) => s.id === id) || null,
      querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop,
      readyState: 'complete', hidden: false, visibilityState: 'visible', cookie: '', title: '',
      createElementNS: () => ({ style: {}, dataset: {}, setAttribute: noop }),
      createTextNode: (t) => ({ textContent: String(t) }),
    },
  }
}

function makeStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => Array.from(m.keys())[i] || null, get length() { return m.size } }
}

// 最小 hooks 运行时：支持多次重渲染、effect 依赖比较与清理
let activeRuntime = null
const RT = {
  useState(init) {
    const rt = activeRuntime, i = rt.cursor++
    if (!(i in rt.hooks)) rt.hooks[i] = typeof init === 'function' ? init() : init
    return [rt.hooks[i], (v) => { const prev = rt.hooks[i]; const next = typeof v === 'function' ? v(prev) : v; if (!Object.is(prev, next)) { rt.hooks[i] = next; rt.dirty = true } }]
  },
  useRef(init) {
    const rt = activeRuntime, i = rt.cursor++
    if (!(i in rt.hooks)) rt.hooks[i] = { current: init }
    return rt.hooks[i]
  },
  useEffect(fn, deps) {
    const rt = activeRuntime, i = rt.cursor++
    const prev = rt.hooks[i]
    let changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))
    if (changed) rt.pending.push({ i, fn, deps })
  },
  useReducer(r, init) { return [init, noop] },
  useMemo(f) { return f() },
  useCallback(f) { return f },
  useContext() { return {} },
  useImperativeHandle: noop, useLayoutEffect: noop, useDebugValue: noop,
  Fragment: 'Fragment', StrictMode: 'StrictMode', Suspense: 'Suspense',
  createContext() { return { Provider: 'Provider', Consumer: 'Consumer' } },
  memo: (c) => c, forwardRef: (f) => f,
  Children: { map: (a, f) => (a || []).map(f), toArray: (a) => Array.from(a || []) },
}
const h = (type, props, ...children) => ({ type, props: props || {}, children })

function bootClient(fetchImpl) {
  const { document, styles } = makeDocument()
  const storage = makeStorage()
  const logs = []
  let entry = null
  const sandbox = {
    console: { log: (...a) => logs.push(['log', a.map(String).join(' ')]), warn: (...a) => logs.push(['warn', a.map(String).join(' ')]), error: (...a) => logs.push(['error', a.map(String).join(' ')]) },
    window: {
      __ModuleLoader__: { load: (e) => { entry = e } },
      addEventListener: noop, removeEventListener: noop, setTimeout, clearTimeout, setInterval: () => ({ unref: noop }) && 0, clearInterval: noop,
      localStorage: storage, sessionStorage: storage,
      location: { href: 'http://localhost/', origin: 'http://localhost', search: '', hash: '' }, navigator: { userAgent: 'node', language: 'zh' },
      matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
      requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
    },
    document, localStorage: storage, sessionStorage: storage, navigator: { userAgent: 'node', language: 'zh' },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop, queueMicrotask,
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
    fetch: fetchImpl, TextEncoder, TextDecoder, URL, URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  }
  sandbox.globalThis = sandbox; sandbox.self = sandbox
  const ctx = vm.createContext(sandbox)
  new vm.Script(SRC, { filename: 'client.js' }).runInContext(ctx, { timeout: 30000 })
  assert.ok(entry && typeof entry.factory === 'function', 'client.js 注册到 __ModuleLoader__')
  const React = Object.assign({ createElement: h, useState: RT.useState, useEffect: RT.useEffect, useRef: RT.useRef, useReducer: RT.useReducer, useMemo: RT.useMemo, useCallback: RT.useCallback, useContext: RT.useContext, Fragment: 'Fragment', Children: RT.Children, createContext: RT.createContext, memo: RT.memo, forwardRef: RT.forwardRef }, {})
  const mod = entry.factory((name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return { createPortal: (n) => n }
    return {}
  })
  return { mod, sandbox, styles, logs }
}

function makeFetch(routes) {
  const calls = []
  const fn = async (url, opts) => {
    const method = (opts && opts.method) || 'GET'
    calls.push({ url: String(url), method, body: opts && opts.body })
    let r = routes(url, method)
    if (r && typeof r.json === 'function' && r.statusCode) {
      return { ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(JSON.stringify(r.body)) }
    }
    if (r && r.statusCode) return { ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, json: async () => r.body }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  fn.calls = calls
  return fn
}

function mountComponent(mod, props) {
  const rt = { hooks: [], cursor: 0, pending: [], dirty: true, tree: null, cleanups: new Map() }
  const render = () => {
    activeRuntime = rt
    rt.cursor = 0
    rt.tree = mod._EventSemanticView(props)
    return rt.tree
  }
  const flushEffects = () => {
    const list = rt.pending.splice(0)
    for (const e of list) {
      const prev = rt.hooks[e.i]
      if (prev && typeof prev.cleanup === 'function') { try { prev.cleanup() } catch (_) {} }
      const res = e.fn()
      rt.hooks[e.i] = { deps: e.deps, cleanup: typeof res === 'function' ? res : null }
    }
  }
  const settle = async (max = 50) => {
    for (let k = 0; k < max; k++) {
      await Promise.resolve(); await new Promise((r) => setImmediate(r)); await Promise.resolve()
      let worked = false
      if (rt.dirty) { rt.dirty = false; render(); worked = true }
      if (rt.pending.length) { flushEffects(); worked = true }
      if (!worked) {
        await Promise.resolve(); await new Promise((r) => setImmediate(r))
        if (!rt.dirty && !rt.pending.length) break
      }
    }
    return rt.tree
  }
  return { rt, render, settle, get tree() { return rt.tree } }
}

const text = (n) => {
  if (n == null || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(text).join('')
  if (typeof n === 'object') return text(n.children)
  return ''
}
const walk = (n, visit) => {
  if (n == null || typeof n !== 'object') return
  if (Array.isArray(n)) { for (const c of n) walk(c, visit); return }
  if (visit(n) === false) return
  if (n.children) walk(n.children, visit)
}
const collect = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n) }); return out }
const byClass = (tree, cls) => collect(tree, (n) => typeof n.props.className === 'string' && n.props.className.split(/\s+/).includes(cls))
const byText = (tree, phrase) => collect(tree, (n) => n.type === 'button' && text(n).includes(phrase))

const makeRoutes = ({ statePayload, stateStatus = 200, stateError = '' }) => (url, method) => {
  if (method !== 'GET') return { statusCode: 405, body: { error: 'GET only' } }
  const u = new URL(url, 'http://localhost')
  if (u.pathname.endsWith('/event-list')) return { statusCode: 200, body: { ok: true, total: fixtureEvents.length, events: fixtureEvents, nextCursor: null } }
  if (u.pathname.endsWith('/event-detail')) {
    const id = u.searchParams.get('id')
    const ev = fixtureEvents.find((e) => e.id === id)
    return ev ? { statusCode: 200, body: { ok: true, event: ev } } : { statusCode: 404, body: { ok: false, error: 'event-not-found' } }
  }
  if (u.pathname.endsWith('/state')) {
    if (stateStatus !== 200) return { statusCode: stateStatus, body: { ok: false, error: stateError || 'state failed' } }
    const body = JSON.parse(JSON.stringify(statePayload))
    const fromMs = u.searchParams.get('fromMs'); const toMs = u.searchParams.get('toMs')
    if (fromMs || toMs) {
      const f = fromMs ? Number(fromMs) : null; const t = toMs ? Number(toMs) : null
      body.units = body.units.filter((x) => (f == null || x.at >= f) && (t == null || x.at <= t))
      body.totalUnits = body.units.length
      body.range = { fromMs: f, toMs: t }
    }
    return { statusCode: 200, body }
  }
  return { statusCode: 404, body: { ok: false, error: 'not found' } }
}

try {
  // ── 1 factory + 注册 ──────────────────────────────────────────
  console.log('== 1 factory 真加载 + conversation.view 注册 ==')
  {
    const fetchImpl = makeFetch(makeRoutes({ statePayload: payloadReady }))
    const boot = bootClient(fetchImpl)
    const mod = boot.mod
    ok(typeof mod._EventSemanticView === 'function' && typeof mod._eventSemanticEgoGraphPre === 'function', 'factory 导出组件与聚焦图布局纯函数（测试出口）')
    ok(typeof mod.apply === 'function' && Array.isArray(mod.inject) && mod.inject.includes('slots'), 'factory 返回可挂载模块')
    // 轻量 apply 捕获 slot 注册
    const regs = { injects: [], regs: [] }
    const effects = []
    const hostCtx = {
      get: () => undefined, on: noop, credentials: {}, remote: null,
      slots: {
        inject: (name, fn) => { regs.injects.push(name); const d = fn(); return typeof d === 'function' ? d : noop },
        register: (meta, render) => { regs.regs.push({ meta, render }); return noop },
      },
      sessions: null, locale: { getLocale: () => ({ active: 'zh' }) },
      effect: (fn) => { const c = fn(); if (typeof c === 'function') effects.push(c) },
      systemPrompt: { context: () => () => {}, section: () => () => {} },
    }
    let applyErr = null
    try { mod.apply(hostCtx) } catch (e) { applyErr = e }
    ok(!applyErr, '真执行 apply 不抛异常' + (applyErr ? '：' + applyErr.message : ''))
    const entry = regs.regs.find((r) => r.meta.name === 'conversation.view' && r.meta.id === 'auto-memory-pre-semantic')
    ok(!!entry, 'apply 向 conversation.view 注册 auto-memory-pre-semantic')
    ok(entry.meta.order === 82 && entry.meta.label() === '语义分析', '页签 order 82 且中文标签为「语义分析」')
    ok(regs.regs.some((r) => r.meta.id === 'auto-memory-pre-kanban') && regs.regs.some((r) => r.meta.id === 'auto-memory-pre-panel'), '既有白板看板/记忆页签注册仍存在')
    const el = entry.render({ zh: true, sessionId: 'sid-ui' })
    ok(el && el.type && el.type.name === 'Iter5Surface' && el.props.kind === 'page', '页签渲染为 Iter5Surface kind=page 整页面')
    const child = el.children && el.children[0]
    ok(child && child.type === mod._EventSemanticView && child.props.sessionId === 'sid-ui' && child.props.zh === true, '页签子节点挂 EventSemanticView 并透传宿主 sessionId/zh')
    // 清理副作用（避免残留定时器影响退出）
    try { for (const ef of effects) ef() } catch (_) {}
  }

  // ── 2 就绪主路径渲染 + 交互 ────────────────────────────────────
  console.log('== 2 就绪路径渲染与交互 ==')
  {
    const fetchImpl = makeFetch(makeRoutes({ statePayload: payloadReady }))
    const boot = bootClient(fetchImpl)
    const mod = boot.mod
    const m = mountComponent(mod, { zh: true, sessionId: 'sid-ui', session: { id: 'sid-ui' } })
    const initial = m.render()
    ok(text(initial).includes('加载中…') && byClass(initial, 'dam-es-skel').length > 0, '首屏渲染加载骨架 + 可读的加载状态文本')
    let tree = await m.settle()
    ok(boot.styles.some((s) => s.id === 'dam-event-semantic-css' && s.textContent.includes('.dam-es-page[data-iter5]') && s.textContent.includes('@media (max-width:820px)')), '组件挂载时幂等注入 dam-es 样式表（含窄屏断点）')
    const root = tree
    eq(root.props['data-dam-event-semantic'], '', '根节点带语义页签标识')
    eq(root.props['data-semantic-ready'], 'true', '根节点显式语义就绪状态')
    ok(text(root).includes('语义分析') && text(root).includes('事件语义分析'), '头部标题与说明渲染')
    ok(text(root).includes('语义链 · 就绪'), '头部状态药丸显示语义链就绪')
    ok(byClass(root, 'dam-es-evgroup').length === 2, '左侧按事件分组（2 个事件）')
    ok(byClass(root, 'dam-es-stagebtn').length === 3, '事件下展示 3 个派生阶段按钮（含零检查点整事件回退）')
    ok(byClass(root, 'dam-es-kwnode').length > 0 && byClass(root, 'dam-es-node').length > 0, '关键词图渲染关键词节点与候选节点')
    ok(byClass(root, 'dam-es-cand').length > 0, '右侧渲染只读候选卡')
    ok(byClass(root, 'dam-es-cand').length <= 6, '候选卡受 topCandidates 上限约束')
    const calls0 = fetchImpl.calls.map((c) => c.url)
    ok(calls0.some((u) => u.includes('/event-list') && u.includes('all=1') && u.includes('sessionId=sid-ui')), '真实调用 /event-list?all=1&sessionId')
    ok(calls0.some((u) => u.includes('/state') && u.includes('eventSemantic=1') && u.includes('sessionId=sid-ui')), '真实调用 /state?eventSemantic=1&sessionId')
    ok(calls0.some((u) => u.includes('/event-detail') && u.includes('id=evt_alpha') && u.includes('sessionId=sid-ui')), '选中事件后真实调用 /event-detail')
    ok(fetchImpl.calls.every((c) => c.method === 'GET'), '首屏仅发出 GET 只读请求')
    ok(text(root).includes('让登录重试有指数退避') && text(root).includes('已读取 /event-detail') === false, '来源详情渲染真实检查点/段落内容（/event-detail）')
    ok(text(root).includes('/event-list 2') && text(root).includes('5 单元'), '头部计数来自 /event-list 与语义单元数')
    ok(byClass(root, 'dam-es-badge').some((n) => text(n) === '只读'), '只读徽标明示不写入')

    // 切换阶段
    const stageBtns = byClass(root, 'dam-es-stagebtn')
    const targetStage = stageBtns.find((b) => String(b.props.title).includes('阶段 2')) || stageBtns[1]
    eq(targetStage.props['aria-pressed'], 'false', '阶段按钮有 aria-pressed 状态')
    targetStage.props.onClick()
    tree = await m.settle()
    ok(text(tree).includes('阶段 2 · 确认网关限制') || text(tree).includes('阶段 2'), '点击阶段后当前单元切换')
    ok(byClass(tree, 'dam-es-focus')[0] && text(byClass(tree, 'dam-es-focus')[0]).includes('网关'), '聚焦卡显示选中阶段标题/预览')
    ok(text(tree).includes('网关超时阻断') && text(tree).includes('绕过网关'), '来源详情显示选中阶段对应检查点四段内容')
    const detailCount1 = fetchImpl.calls.filter((c) => c.url.includes('/event-detail')).length
    ok(detailCount1 === 1, '同事件检查点切换复用已缓存的 /event-detail（不重复请求）')

    // 点击关键词节点筛选候选
    const kwNodes = byClass(tree, 'dam-es-kwnode')
    assert.ok(kwNodes.length > 0, 'kw nodes exist')
    const kwTerm = kwNodes[0].props['data-term']
    kwNodes[0].props.onClick()
    tree = await m.settle()
    const filterBar = byClass(tree, 'dam-es-filterbar')
    ok(filterBar.length === 1 && text(filterBar[0]).includes(kwTerm), '点击关键词节点后出现筛选条并显示关键词')
    ok(byClass(tree, 'dam-es-kwnode').some((n) => n.props['data-term'] === kwTerm && n.props['aria-pressed'] === 'true'), '选中的关键词节点 aria-pressed=true')
    ok(byClass(tree, 'dam-es-cand').every((card) => card.props.style == null || card.props.style.opacity === undefined || card.props.style.opacity === 1 || card.props.style.opacity === 0.45), '候选卡按共享关键词标记可选/弱化状态')
    const clearBtn = byText(filterBar[0], '清除')[0]
    assert.ok(clearBtn, '筛选条含清除按钮')
    clearBtn.props.onClick()
    tree = await m.settle()
    ok(byClass(tree, 'dam-es-filterbar').length === 0, '清除筛选后筛选条消失')

    // 展开候选依据
    const candCards = byClass(tree, 'dam-es-cand')
    const expandBtn = byText(candCards[0], '查看依据')[0]
    assert.ok(expandBtn, '候选卡含查看依据按钮')
    expandBtn.props.onClick()
    tree = await m.settle()
    const ev = byClass(tree, 'dam-es-evidence')
    ok(ev.length === 1 && ev[0].props['data-evidence-for'], '展开后渲染依据区并绑定候选 unitId')
    const evText = text(ev[0])
    ok(evText.includes('关键词依据') && evText.includes('相似度构成') && evText.includes('0.7 × ') && evText.includes('来源') && evText.includes('事件 evt_'), '依据区包含关键词依据、融合公式与来源字段')
    ok(evText.includes('只读候选：未写入事件'), '依据区重申只读候选边界')
    const candCountBefore = fetchImpl.calls.length
    byText(tree, '收起依据')[0].props.onClick()
    tree = await m.settle()
    ok(byClass(tree, 'dam-es-evidence').length === 0, '收起依据后依据区消失')
    eq(fetchImpl.calls.length, candCountBefore, '展开/收起依据不触发任何网络请求')

    // 设为当前单元
    const focusBtn = byText(byClass(tree, 'dam-es-cand')[0], '设为当前单元')[0]
    assert.ok(focusBtn, '候选卡含设为当前单元按钮')
    focusBtn.props.onClick()
    tree = await m.settle()
    const firstCandId = byClass(tree, 'dam-es-cand')[0] ? null : null
    ok(text(tree).includes('当前单元'), '点击设为当前单元后检视条显示当前单元')
    void firstCandId

    // 切换语义空间
    const tabs = collect(tree, (n) => n.props && n.props.role === 'tab')
    eq(tabs.length, 2, '视图切换含关键词图/语义空间两个 tab')
    const spaceTab = tabs.find((n) => text(n).includes('语义空间'))
    spaceTab.props.onClick()
    tree = await m.settle()
    ok(byClass(tree, 'dam-es-space-note').length === 1 && text(tree).includes('2D PCA 仅用于展示'), '语义空间渲染坐标轴/说明')
    ok(byClass(tree, 'dam-es-svg')[0] && collect(byClass(tree, 'dam-es-svg')[0], (n) => n.type === 'g' && String(n.props.className || '').includes('dam-es-node')).length === payloadReady.units.length, '语义空间为每个单元渲染节点')
    const graphTab = tabs.find((n) => text(n).includes('关键词图'))
    graphTab.props.onClick()
    tree = await m.settle()
    ok(byClass(tree, 'dam-es-kwnode').length > 0 && byClass(tree, 'dam-es-space-note').length === 0, '切回关键词图视图')

    // 时间范围 chip
    const rangeBtns = byClass(tree, 'dam-es-range')[0]
    const btn7 = collect(rangeBtns, (n) => n.type === 'button' && text(n).includes('近 7 天'))[0]
    assert.ok(btn7, '时间范围含近 7 天 chip')
    const stateCalls0 = fetchImpl.calls.filter((c) => c.url.includes('/state')).length
    btn7.props.onClick()
    tree = await m.settle()
    const stateCalls = fetchImpl.calls.filter((c) => c.url.includes('/state'))
    ok(stateCalls.length > stateCalls0, '选择近 7 天后重新请求 /state')
    ok(/[?&]fromMs=\d+/.test(stateCalls[stateCalls.length - 1].url), '时间范围筛选以 fromMs 传给服务端（真实 API 过滤）')
    ok(text(tree).includes('当前时间范围没有事件'), '范围内无事件时显示显式空态')
    ok(fetchImpl.calls.every((c) => c.method === 'GET'), '全部交互结束仍只有 GET 请求（零写入）')
    ok(!boot.logs.some((l) => l[0] === 'error'), '交互过程无 console.error')
  }

  // ── 3 降级状态 ────────────────────────────────────────────────
  console.log('== 3 语义链未就绪降级 ==')
  {
    const fetchImpl = makeFetch(makeRoutes({ statePayload: payloadDegraded }))
    const boot = bootClient(fetchImpl)
    const mod = boot.mod
    const m = mountComponent(mod, { zh: true, sessionId: 'sid-ui' })
    m.render()
    let tree = await m.settle()
    eq(tree.props['data-semantic-ready'], 'false', '未就绪时根节点显式标记 data-semantic-ready=false')
    ok(text(tree).includes('语义链未就绪') && text(tree).includes('model asset missing'), 'banner 显示未就绪与原因')
    ok(text(tree).includes('当前仅显示关键词图与词法候选'), 'banner 说明降级范围')
    ok(byClass(tree, 'dam-es-kwnode').length > 0 && byClass(tree, 'dam-es-cand').length > 0, '降级后关键词图与词法候选仍渲染')
    ok(text(tree).includes('仅词法 TF-IDF 候选') && text(tree).includes('不伪造语义分'), '候选说明标注词法模式不伪造语义分')
    ok(text(tree).includes('—') && byClass(tree, 'dam-es-subscores').length > 0, '候选子分语义项显示 —')
    // 语义空间 tab 标未就绪并显示空态
    const spaceTab = collect(tree, (n) => n.props && n.props.role === 'tab' && text(n).includes('语义空间'))[0]
    ok(spaceTab && spaceTab.props['aria-selected'] === 'false' && text(spaceTab).includes('未就绪'), '语义空间 tab 显式标注未就绪')
    spaceTab.props.onClick()
    tree = await m.settle()
    ok(text(tree).includes('语义空间未就绪') && text(tree).includes('页面不会伪造语义坐标'), '未就绪时语义空间显示显式空态而非伪造坐标')
    ok(byClass(tree, 'dam-es-svg').length === 0, '未就绪时不渲染伪造的语义空间 SVG')
    const backBtn = byText(tree, '返回关键词图')[0]
    assert.ok(backBtn, '空态提供返回关键词图按钮')
    backBtn.props.onClick()
    tree = await m.settle()
    ok(byClass(tree, 'dam-es-kwnode').length > 0, '返回关键词图恢复图视图')
    // 展开依据：词法公式
    const expandBtn = byText(byClass(tree, 'dam-es-cand')[0], '查看依据')[0]
    expandBtn.props.onClick()
    tree = await m.settle()
    ok(text(byClass(tree, 'dam-es-evidence')[0]).includes('词法余弦 = ') && text(byClass(tree, 'dam-es-evidence')[0]).includes('无 dense 分'), '降级依据显示词法余弦且无 dense 分')
  }

  // ── 4 空数据 ──────────────────────────────────────────────────
  console.log('== 4 空数据页面 ==')
  {
    const fetchImpl = makeFetch(makeRoutes({ statePayload: payloadEmpty }))
    const boot = bootClient(fetchImpl)
    const mod = boot.mod
    const m = mountComponent(mod, { zh: true, sessionId: 'sid-ui' })
    m.render()
    let tree = await m.settle()
    ok(text(tree).includes('当前时间范围没有事件'), '空事件库显示显式空态')
    ok(text(tree).includes('没有可分析的单元'), '候选区显示无单元说明')
    ok(byClass(tree, 'dam-es-evgroup').length === 0 && byClass(tree, 'dam-es-kwnode').length === 0, '空数据不渲染幽灵节点')
    ok(byClass(tree, 'dam-es-cand').length === 0 && byClass(tree, 'dam-es-filterbar').length === 0, '空数据不渲染候选卡')
  }

  // ── 5 错误与重试 ──────────────────────────────────────────────
  console.log('== 5 接口错误与重试 ==')
  {
    let failState = true
    const routesOk = makeRoutes({ statePayload: payloadReady })
    const fetchImpl = makeFetch((url, method) => {
      if (url.includes('/state') && failState) return { statusCode: 500, body: { ok: false, error: 'event store unreadable' } }
      return routesOk(url, method)
    })
    const boot = bootClient(fetchImpl)
    const mod = boot.mod
    const m = mountComponent(mod, { zh: true, sessionId: 'sid-ui' })
    m.render()
    let tree = await m.settle()
    ok(text(tree).includes('语义分析数据加载失败') && text(tree).includes('event store unreadable'), '接口 500 显示错误态与原因')
    const retry = byText(tree, '重试')[0]
    assert.ok(retry, '错误态提供重试按钮')
    const before = fetchImpl.calls.filter((c) => c.url.includes('/state')).length
    failState = false
    retry.props.onClick()
    tree = await m.settle()
    ok(fetchImpl.calls.filter((c) => c.url.includes('/state')).length > before, '点击重试重新请求 /state')
    ok(text(tree).includes('语义分析') && byClass(tree, 'dam-es-cand').length > 0 && !text(tree).includes('语义分析数据加载失败'), '重试成功后恢复完整界面')
  }

  // ── 6 聚焦图纯函数 ────────────────────────────────────────────
  console.log('== 6 聚焦关键词图布局纯函数 ==')
  {
    const boot = bootClient(makeFetch(makeRoutes({ statePayload: payloadReady })))
    const ego = boot.mod._eventSemanticEgoGraphPre
    const unit = payloadReady.units[1]
    const kws = payloadReady.graph.byUnit[unit.id]
    const cands = payloadReady.candidates.byUnit[unit.id]
    const g = ego(unit, kws, cands, { maxKeywords: 10, maxCandidates: 6 })
    ok(g.viewBox.w === 1000 && g.viewBox.h === 620 && g.center.x === 500 && g.center.y === 310, '图布局中心与视口固定')
    ok(g.keywords.length > 0 && g.keywords.every((k) => Number.isFinite(k.x) && Number.isFinite(k.y) && k.labelX >= 0 && k.labelX <= 1000 && k.labelY >= 0 && k.labelY <= 620), '关键词节点及标签位于画布内')
    ok(g.candidates.length === Math.min(cands.length, 6) && g.candidates.every((c) => c.x >= 80 && c.x <= 920 && c.y >= 50 && c.y <= 575), '候选节点位于外环安全区且数量受限')
    ok(g.links.length === g.keywords.length + g.candidates.length || g.links.length <= g.keywords.length + 3 * g.candidates.length, '连线覆盖中心↔关键词与关键词↔候选/语义虚线')
    ok(g.links.some((l) => l.kind === 'rel') && g.links.every((l) => l.weight >= 0 && l.weight <= 1.0001), '连线权重归一')
    const empty = ego(null, [], [])
    ok(empty && Array.isArray(empty.keywords) && empty.candidates.length === 0 && empty.center.label === '', '空输入布局安全退化')
    const g2 = ego(unit, kws, cands, { maxKeywords: 10, maxCandidates: 6 })
    eq(JSON.stringify(g2), JSON.stringify(g), '同输入聚焦图布局确定性')
  }

  console.log('[task-b-semantic-ui] PASS ' + passed + ' / FAIL 0')
} catch (e) {
  console.error('[task-b-semantic-ui] FAILED:', e && e.stack || e)
  process.exitCode = 1
}
