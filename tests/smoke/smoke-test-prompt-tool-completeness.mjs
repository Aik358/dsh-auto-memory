#!/usr/bin/env node
/** CR-10: execute the production prompt renderers and prove footer delivery is mutation-sensitive. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildToolCompletenessFooterPre } from '../../lib/memory-prompt-policy.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TMP_BASE = 'D:/mv2-research-output/tmp'
fs.mkdirSync(TMP_BASE, { recursive: true })
const ROOT = fs.mkdtempSync(path.join(TMP_BASE, 'prompt-tool-completeness-'))
const HOME = path.join(ROOT, 'home')
fs.mkdirSync(HOME, { recursive: true })
for (const key of ['DSH_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) process.env[key] = HOME
for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = ROOT
let passed = 0
const ok = (condition, label, detail = '') => { assert.ok(condition, label); passed++; console.log('PASS ' + label + (detail ? ' => ' + detail : '')) }
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex')
const noop = () => {}
const FOOTER_TOKENS = ['memory_procedure', 'memory_procedure_list', 'calendar_add', 'calendar_list', 'memory_event', 'memory_recall', 'memory_rules', 'memory_note', 'memory_read']

async function createHost(name, mutateFooter = false) {
  const root = path.join(ROOT, name)
  const lib = path.join(root, 'lib')
  fs.mkdirSync(root, { recursive: true })
  fs.cpSync(path.join(REPO, 'lib'), lib, { recursive: true, filter: src => !/\.bak(?:$|[.-])/.test(src) })
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(root, 'package.json'))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'), 'junction')
  if (mutateFooter) {
    const policyPath = path.join(lib, 'memory-prompt-policy.js')
    const source = fs.readFileSync(policyPath, 'utf8')
    const begin = source.indexOf('export function buildToolCompletenessFooterPre(opts = {}) {')
    const end = source.indexOf('\n}', begin)
    if (begin < 0 || end < 0) throw new Error('footer function not found in isolated mutation copy')
    const fn = source.slice(begin, end + 2)
    const at = fn.indexOf('memory_event')
    if (at < 0) throw new Error('memory_event not found in isolated footer mutation copy')
    const changed = fn.slice(0, at) + 'event_tool' + fn.slice(at + 'memory_event'.length)
    fs.writeFileSync(policyPath, source.slice(0, begin) + changed + source.slice(end + 2), 'utf8')
  }
  fs.appendFileSync(path.join(lib, 'index.js'), '\nexport { MemoryEngine as __TestMemoryEngine }\n', 'utf8')
  const mod = await import(pathToFileURL(path.join(lib, 'index.js')).href + '?cr10=' + name)
  let engine
  const loadConfigSync = mod.__TestMemoryEngine.prototype.loadConfigSync
  mod.__TestMemoryEngine.prototype.loadConfigSync = function (...args) { engine = this; return loadConfigSync.apply(this, args) }
  const contexts = new Map(), sections = new Map(), hooks = new Map(), tools = []
  const ctx = {
    log: { info: noop, warn: noop, error: noop, debug: noop }, get: noop, set: noop, provide: noop, consume: noop,
    effect(fn) { try { const dispose = fn(); return typeof dispose === 'function' ? dispose : noop } catch { return noop } },
    on(name, fn) { hooks.set(name, fn); return noop },
    systemPrompt: { context(def) { contexts.set(def.name, def); return noop }, section(def) { sections.set(def.name, def); return noop } },
    tools: { register(def) { tools.push(def); return noop } }, webServer: { register: noop }, router: { get: noop, post: noop },
  }
  const oldTimeout = globalThis.setTimeout, oldInterval = globalThis.setInterval, oldFetch = globalThis.fetch
  try {
    globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {}, ref() {} })
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
    await mod.apply(ctx, {})
  } finally {
    mod.__TestMemoryEngine.prototype.loadConfigSync = loadConfigSync
    globalThis.setTimeout = oldTimeout; globalThis.setInterval = oldInterval; globalThis.fetch = oldFetch
  }
  assert.ok(engine, 'real apply captured MemoryEngine')
  engine._hubProbe = false; engine._hubMsgReject = false
  engine.memToday = () => '2026-12-28'; engine.checkWaterLevelAtStep = noop; engine.refresh = async () => {}
  engine.hasReliableSessionIdentity = () => true; engine.capturePathsFor = noop
  engine.config = { ...engine.config, promptPolicyMode: 'unified', projectionMode: 'event_views', memoryWriteFallbackMode: 'inbox',
    runTierInjectEnabled: false, snapshotTieredInject: true, fullGapFullEnabled: false, fullInjectWaterPct: 'off',
    rulesLayeringMode: 'off', injectBudgetChars: 8000, fullInjectSlimBudgetChars: 3000, tier0CatalogEnabled: false,
    globalBriefEnabled: false, teamEnabled: false, teamInjectEnabled: false, promptLayerOverrides: {} }
  const ws = path.join(root, 'workspace')
  fs.mkdirSync(ws, { recursive: true })
  const events = []
  const agent = { id: 'cr10-' + name, session: { id: 'cr10-session-' + name, header: { id: 'cr10-session-' + name, cwd: ws }, snapshotEvents: () => events.slice(), surface: { nodes: [] } } }
  const state = engine.stateFor(agent)
  Object.assign(state, { ws, loadedAt: Date.now(), userText: '', notesText: '', calendarText: '', planText: '', latestHandoffText: '', recentLogs: [], slimEventT1: [], slimEventTotal: 0 })
  return { engine, contexts, sections, hooks, tools, agent, state }
}

async function renderChannels(host) {
  const { engine, sections, contexts, hooks, agent } = host
  const secDef = sections.get('dsh:auto-memory-pre-rules')
  if (!secDef || typeof secDef.text !== 'function') throw new Error('real systemPrompt.section callback not registered')
  const staticText = String(secDef.text() || '')
  const staticAgain = String(secDef.text() || '')
  const renderTier = async tier => await engine.withAgent(agent, () => {
    const state = engine.stateFor(agent)
    state._injectTierPre = tier
    return String(engine.renderMemoryDynamic({ agent }) || '')
  })
  const slim = await renderTier('run_slim')
  const slimAgain = await renderTier('run_slim')
  const full = await renderTier('human_full')
  const pre = hooks.get('agent/pre-step')
  if (typeof pre !== 'function') throw new Error('real agent/pre-step hook not registered')
  await pre({ agent, turn: 1, step: 1, messages: [{ role: 'user', source: { kind: 'tool' }, content: [{ type: 'text', text: 'CR-10 reminder probe' }] }], signal: { aborted: false }, modelSelection: { provider: 'probe', model: 'probe' } }, async () => ({ kind: 'enter', messages: [] }))
  const context = contexts.get('dsh:auto-memory-pre')
  if (!context || typeof context.text !== 'function') throw new Error('real dynamic context callback not registered')
  const reminder = String(context.text({ agent, messages: [] }) || '')
  return { staticText, staticAgain, slim, slimAgain, full, reminder }
}

try {
  const footer = buildToolCompletenessFooterPre()
  ok(typeof footer === 'string' && footer.length <= 320, 'CR10-01 静态 footer 长度不超过 320 字符', 'chars=' + footer.length)
  ok(footer === buildToolCompletenessFooterPre(), 'CR10-02 footer 同输入字节稳定')
  ok(FOOTER_TOKENS.every(token => footer.includes(token)), 'CR10-02b footer 覆盖流程、日历、事件、归属、审批、笔记读取 L1/L2 工具', FOOTER_TOKENS.join(', '))
  ok(buildToolCompletenessFooterPre({ promptPolicyMode: 'legacy' }) === '', 'CR10-02c legacy 模式 footer 保持空串')
  const host = await createHost('positive')
  const outputs = await renderChannels(host)
  ok(FOOTER_TOKENS.every(token => outputs.staticText.includes(token)), 'CR10-03 真渲染 renderMemoryStatic 含全部 footer L1/L2 工具')
  ok(outputs.staticText.slice(-600).includes('memory_procedure') && outputs.staticText.slice(-600).includes('calendar_add'), 'CR10-04a 静态段 renderMemoryStatic 末尾 600 字符含双工具')
  ok(FOOTER_TOKENS.every(token => outputs.reminder.slice(-700).includes(token)), 'CR10-04b 真实 systemPrompt.context 回调输出末尾含全部 footer L1/L2 工具（finalizePre 统一出口生效）', 'chars=' + outputs.reminder.length)
  ok(outputs.reminder.includes('memory_procedure') && outputs.reminder.includes('calendar_add'), 'CR10-05 真渲染运行提醒含 procedure/calendar 指引')
  ok(sha256(outputs.staticText) === sha256(outputs.staticAgain), 'CR10-06 renderMemoryStatic 连续渲染 SHA-256 相同', sha256(outputs.staticText).slice(0, 16))
  ok(sha256(outputs.slim) === sha256(outputs.slimAgain), 'CR10-07 renderMemoryDynamic(slim) 连续渲染 SHA-256 相同', sha256(outputs.slim).slice(0, 16))
  console.log('CR10-MATRIX ' + JSON.stringify(Object.fromEntries(Object.entries({ static: outputs.staticText, dynamic_slim: outputs.slim, dynamic_full: outputs.full, run_reminder: outputs.reminder }).map(([name, text]) => [name, { length: text.length, coverage: Object.fromEntries(FOOTER_TOKENS.map(token => [token, text.includes(token)])) }]))) )

  const mutantHost = await createHost('mutant', true)
  const mutant = await renderChannels(mutantHost)
  let mutantWasRed = false
  try { assert.ok(mutant.staticText.includes('memory_event(action=create/append,eventId)'), 'mutated renderer must fail the event binding footer assertion') }
  catch (error) { mutantWasRed = error && error.code === 'ERR_ASSERTION' }
  ok(mutantWasRed, 'CR10-08 真执行变异副本：抹掉 footer memory_event 后渲染断言变红')
  console.log('[prompt-tool-completeness] ALL ' + passed + ' PASSED')
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true })
}
