import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const markers = {
  full: 'fixture-history-full-body',
  card: 'fixture-full-card',
  event: 'fixture-human-slim-event',
  slim: 'fixture-slim-snapshot',
}
const dynamicName = 'dsh:auto-memory-pre'
const noop = () => {}

export function message(kind = 'user', text = 'synthetic input') {
  return { role: 'user', source: { kind }, content: [{ type: 'text', text }] }
}

export function kindOf(text) {
  if (text.includes(markers.slim)) return text.includes(markers.event) ? 'human-slim' : 'run-slim'
  if (text.includes(markers.full) || text.includes(markers.card)) return 'full'
  if (text.includes('<memory_system>') && text.includes('memory_recall')) return 'reminder'
  return text ? 'unrecognized' : 'absent'
}

// Load the entire plugin and call public apply(). The existing audit loader only exposes the
// constructor so the fixture can supply deterministic memory data and silence unrelated I/O.
// In particular, no tier decision, pre-step callback, or renderer is extracted or reimplemented.
export async function startDeliveryHost() {
  const base = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(base, 'dam-delivery-step-'))
  const oldCwd = process.cwd()
  const home = path.join(root, 'home')
  await fs.mkdir(home)
  const env = { DSH_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: root, TMP: root, TMPDIR: root }
  const original = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  process.chdir(root)
  const cleanup = []
  let flush = async () => {}
  const m6ByAgent = new WeakMap()
  let restoreActivationHost = () => {}
  const close = async () => {
    restoreActivationHost()
    try {
      for (const dispose of cleanup.reverse()) await dispose()
      await flush()
    } finally {
      process.chdir(oldCwd)
      try {
        const owned = await fs.realpath(root)
        assert.equal(path.dirname(owned), base)
        assert(path.basename(owned).startsWith('dam-delivery-step-'))
        await fs.rm(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } finally {
        for (const [key, previous] of Object.entries(original)) {
          if (previous === undefined) delete process.env[key]
          else process.env[key] = previous
        }
      }
    }
  }
  try {
    const { apply, MemoryEngine, flushDiagnostics } = await import('./audit-engine.mjs')
    flush = flushDiagnostics
    const contexts = new Map(), hooks = new Map(), registeredTools = [], routes = new Map()
    const defaults = { memoryRoot: path.join(home, 'memory'), userMemoryDir: path.join(home, 'user'),
      externalSources: {}, handoffEnabled: false, tier0CatalogEnabled: false, globalBriefEnabled: false,
      teamEnabled: false, autoConsolidate: false, activationInboxEnabled: false,
      contextBridgeEnabled: false, pythonBackendEnabled: false, rulesLayeringMode: 'off' }
    await fs.writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify(defaults))
    let engine
    const load = MemoryEngine.prototype.loadConfigSync
    const interval = globalThis.setInterval, timeout = globalThis.setTimeout
    try {
      MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
      // Registration is synchronous. Do not start unrelated periodic workers in the fixture.
      globalThis.setTimeout = globalThis.setInterval = () => ({ unref: noop })
      apply({ get: noop, on: (name, fn) => { hooks.set(name, fn); return noop },
        effect: setup => {
          const dispose = setup()
          if (typeof dispose === 'function') cleanup.push(dispose)
          return noop
        },
        systemPrompt: { context: def => { contexts.set(def.name, def); return noop }, section: () => noop },
        tools: { register: definition => { registeredTools.push(definition); return noop } },
        webServer: { register: route => { routes.set(route.path, route); return noop } } }, {})
    } finally {
      MemoryEngine.prototype.loadConfigSync = load
      globalThis.setTimeout = timeout; globalThis.setInterval = interval
    }
    // 2026-12-26：M6 尾注已脱离 systemPrompt.context，改由 agent/pre-step 独立消息投递（负向锁：绝不再出现在 context 桶）
    assert(engine && contexts.has(dynamicName) && !contexts.has('dsh:m6-reference-tail-pre') && hooks.has('agent/pre-step'))
    // Keep the real registered M6 context renderer, while allowing one request-local deterministic
    // tail to appear between the pre-step proposal and the model-admitted refresh.
    if (engine._activationHost && typeof engine._activationHost.renderTailFor === 'function') {
      const host = engine._activationHost
      const originalRender = host.renderTailFor
      const wrappedRender = agent => m6ByAgent.get(agent) || originalRender.call(host, agent)
      host.renderTailFor = wrappedRender
      restoreActivationHost = () => { if (host.renderTailFor === wrappedRender) host.renderTailFor = originalRender }
    }
    // The old developer probe appends to an absolute real checkout path. Disable it before any hook.
    engine._hubProbe = false
    engine._hubMsgReject = false
    engine.memToday = () => '2026-11-24'
    engine.checkWaterLevelAtStep = noop
    engine.refresh = async () => {}
    const baseConfig = { ...engine.config, ...defaults, fullInjectWaterPct: 'off',
      snapshotMinGapRounds: 40, slimEveryRounds: 15, snapshotTieredInject: true, runTierInjectEnabled: false,
      promptLayerOverrides: { snapshotSlimNote: markers.slim } }
    let n = 0
    function session(overrides = {}) {
      engine.config = { ...baseConfig, ...overrides }
      const events = [], id = 'fixture-session-' + ++n
      const workspace = path.join(root, 'workspace-' + n)
      // ★2026-12-22（P1-2 Step 2c）：真实宿主的 Session 同时提供 `snapshotEvents()` 与 `surface.nodes`，
      //   `partitionAutoMemoryContext` 两者都要读（它用 surface.nodes 判断某 channel 的上一份是否
      //   仍在模型可见面上，决定要不要再投一次）。此前 fixture 只有 snapshotEvents ⇒ 生产接线的
      //   能力检查会 fail-open 直接跳过 partition，于是这套 fixture 根本测不到新路径。
      //   这里补齐两个能力，让 fixture 与真实宿主的 session 形态等价。
      const surface = { nodes: [] }
      const agent = { id, session: { id, header: { id, cwd: workspace },
        snapshotEvents: () => events.slice(), surface } }
      const state = engine.stateFor(agent)
      Object.assign(state, { ws: workspace, loadedAt: Date.now(), userText: markers.full,
        eventCardsText: markers.card, slimEventT1: [{ line: markers.event }], slimEventTotal: 1 })
      const emit = (type, data) => {
        const ev = { seq: events.length + 1, type, time: Date.now(), data }
        events.push(ev)
        // surface.nodes 记录「仍在模型可见面上」的事件序号；宿主对 replace 型操作会 shadow 旧节点，
        // 本 fixture 不产生 replace，故 append 即可，等价于「只增不减」。
        try { surface.nodes.push(ev.seq) } catch (_) {}
        return ev
      }
      const toolDefinitions = new Map(registeredTools.map(definition => [definition.name, definition]))
      // Exact resolved ToolSet contract from dsh-tools@0.2.2-rc.5: disposable step selection
      // exposing view(scope) => Map<name, definition>. Passed only to the initial assemble;
      // DSH refreshContext deliberately resolves the admitted contexts without a toolSet arg.
      const resolveToolSet = () => {
        let open = true
        return Object.freeze({
          view: scope => new Map(open && scope === agent ? toolDefinitions : []),
          dispose: () => { open = false },
        })
      }
      const assemble = context => [...contexts.values()].sort((a, b) => a.order - b.order)
        .map(def => ({ name: def.name, text: def.text(context) })).filter(section => section.text)
      // The named section is the fallback, not the truth: once this channel is delivered as its
      // own auto-memory message, that newest snapshot carries the body. Reading the frames in the
      // opposite order would let a retained runtime-context section overwrite an explicit clear.
      const sectionText = sections => (Array.isArray(sections) ? sections : [])
        .find(s => s && s.name === dynamicName)?.text || ''
      const deliveredText = events => {
        for (let i = events.length - 1; i >= 0; i--) {
          const src = events[i]?.type === 'user/message' && events[i].data?.source
          if (!src || src.kind !== 'auto-memory' || src.form !== 'snapshot' || src.channel !== dynamicName) continue
          // A matching snapshot is authoritative even without this section: empty sections are
          // the explicit clear, and undefined must not fall through to the retained frame.
          const hit = (Array.isArray(src.sections) ? src.sections : []).find(s => s && s.name === dynamicName)
          return typeof hit?.text === 'string' ? hit.text : ''
        }
        return undefined
      }
      const mainText = (sections = [], events = []) => deliveredText(events) ?? sectionText(sections)
      let turn = 0, step = 0, retained = []
      const proposal = sections => isDeepStrictEqual(retained, sections) ? undefined : {
        role: 'user', source: { kind: 'runtime-context', form: 'snapshot', sections },
        content: [{ type: 'text', text: sections.map(s => s.text).join('\n\n') }],
      }
      async function request(messages = [], options = {}) {
        if (!turn || options.newTurn) {
          if (turn) emit('turn/end', { turn, reason: { kind: 'completed' } })
          turn++; step = 0; emit('turn/start', { turn })
        }
        step++
        if (options.compact) emit('compaction/summary', { turn })
        if ('water' in options) state.waterLevelRatio = options.water
        // Agent-loop proposes the first snapshot, then runs pre-step on the claimed inbox.
        // Only the projection after step/start is committed, and only when its named sections change.
        const toolSet = resolveToolSet()
        const context = { agent, scope: agent, signal: new AbortController().signal,
          modelSelection: { provider: 'synthetic', model: 'fixture' } }
        if (options.m6AtProposal) m6ByAgent.set(agent, options.m6AtProposal)
        // Real lifecycle: pendingReflection is persisted/loaded by refresh() before agent/pre-step runs.
        if (options.notificationBeforePreStep) state.pendingReflection = options.notificationBeforePreStep
        const draftSections = assemble({ ...context, toolSet })
        const draftText = mainText(draftSections, events)
        const draft = proposal(draftSections)
        const decision = await hooks.get('agent/pre-step')({ agent, turn, step, messages,
          signal: context.signal, modelSelection: context.modelSelection }, async () => {
          if (options.m6DuringPreStep) m6ByAgent.set(agent, options.m6DuringPreStep)
          return { kind: 'enter', messages: draft ? [...messages, draft] : messages }
        })
        assert.equal(decision.kind, 'enter')
        if (options.compactDuringPreStep) emit('compaction/summary', { turn })
        emit('step/start', { turn, step })
        options.beforeRefresh?.()
        if (options.m6DuringRefresh) m6ByAgent.set(agent, options.m6DuringRefresh)
        if (options.notificationDuringPreStep) state.pendingReflection = options.notificationDuringPreStep
        const final = assemble(context)
        if (options.repeat) assert.deepEqual(assemble(context), final, 'a repeated render of the same request must be byte-identical')
        const snapshot = proposal(final)
        let admitted = false
        for (const msg of decision.messages) {
          if (msg.source?.kind !== 'runtime-context') emit('user/message', msg)
          else if (snapshot && !admitted) { emit('user/message', snapshot); admitted = true }
        }
        if (snapshot && !admitted) emit('user/message', snapshot)
        if (snapshot) retained = snapshot.source.sections
        if (options.toolStep) {
          const id = 'fixture-read-' + turn + '-' + step
          const call = { type: 'tool-call', id, name: 'read', arguments: {} }
          emit('assistant/message', { turn, step, message: { role: 'assistant', source: { kind: 'model' }, content: [call] } })
          emit('tool/call', { turn, step, callId: id, name: 'read', arguments: {} })
          emit('tool/result', { turn, step, message: { role: 'user', source: { kind: 'tool', callId: id },
            content: [{ type: 'tool-result', toolCallId: id, content: [{ type: 'text', text: 'fixture result' }] }] } })
        }
        emit('step/end', { turn, step })
        toolSet.dispose()
        m6ByAgent.delete(agent)
        const text = mainText(retained, events)
        const firstPostText = mainText(final, events)
        // M6 现在作为独立 auto-memory 消息在 pre-step push 进 decision.messages，sections 保存未包裹的原文
        let m6Text = '', noticeText = ''
        for (const msg of (decision.messages || [])) {
          const src = msg && msg.source
          if (src && src.kind === 'auto-memory' && src.channel === 'dsh:m6-reference-tail-pre') {
            const hit = (src.sections || []).find(sec => sec && sec.name === 'dsh:m6-reference-tail-pre')
            if (hit && typeof hit.text === 'string') m6Text = hit.text
          } else if (src && src.kind === 'auto-memory' && src.channel === 'dsh:auto-memory-notice-pre') {
            const txt = Array.isArray(msg.content) ? msg.content.map(b => (b && b.text) || '').join('').replace(/^<system-reminder>\s*|\s*<\/system-reminder>$/g, '') : ''
            if (txt) noticeText += (noticeText ? '\n' : '') + txt
          }
        }
        return { kind: kindOf(text), text, draftText, draftSections, firstPostText, sections: retained,
          m6Text, noticeText, changed: Boolean(snapshot), mainText: sections => mainText(sections, events) }
      }
      // Session-level probe over the same event log the request probes read, so a suite can drive
      // one synthetic delivery and read the projection without opening a model request.
      return { request, emit, state, mainText: sections => mainText(sections, events) }
    }
    async function get(routePath) {
      const route = routes.get(routePath)
      assert(route, 'HTTP route must be registered: ' + routePath)
      const req = { method: 'GET', url: routePath, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }
      let status, body
      await route.handler(req, { writeHead: code => { status = code }, end: text => { body = JSON.parse(text) } })
      assert.equal(status, 200, JSON.stringify(body))
      return body
    }
    return { session, get, close,
      persistConfig: () => fs.writeFile(path.join(home, 'dsh-auto-memory.json'), JSON.stringify(engine.config)) }
  } catch (error) { await close(); throw error }
}
