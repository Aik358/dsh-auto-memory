#!/usr/bin/env node
/**
 * smoke-test-prestep-stable-delivery.mjs
 * 2026-12-26 回归锁：
 *   1) 普通用户全新安装（发布包无 node_modules、peerDependencies 仅 cordis、磁盘无 @deepseek-ai/dsh-llm）时，
 *      lib/index.js 必须能正常 import 并完成 apply() 挂载；pre-step 消息工厂在宿主工厂不可解析时用等价本地工厂兜底。
 *   2) 纯出厂默认配置（不写任何配置文件）下：M6 唤回尾注只作为独立 source.kind='auto-memory' 消息投递（不进主快照）；
 *      一次性唤回条数附在该 M6 消息内；昨日反思等一次性待办走独立 notice 消息，绝不污染主快照字节。
 *   3) 非授予模型请求里主快照字节不变 ⇒ 模拟官方 RuntimeContextProjection deepEqual 后 runtime-context 零重发。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
let passed = 0
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; console.log('  PASS ' + msg) }

// 1. Simulate an installed release package in an isolated directory with NO node_modules anywhere upward.
const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-clean-install-'))
const pkgDir = path.join(isolatedRoot, 'a', 'b', 'node_modules', '@a9i5k4', 'dsh-auto-memory')
fs.mkdirSync(pkgDir, { recursive: true })
// Copy only lib/ + package.json (mimics npm pack / release files list for JS runtime; strip static bare peer import check).
fs.cpSync(path.join(REPO, 'lib'), path.join(pkgDir, 'lib'), {
  recursive: true,
  filter: (src) => !/\.bak/.test(src) && !/\.js\.[A-Za-z0-9_-]+$/.test(src),
})
const srcPkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'))
// Release packaging manifest per tools/release.mjs (peerDependencies only cordis, no node_modules shipped):
const relPkg = { name: srcPkg.name, version: srcPkg.version, type: 'module', main: 'lib/index.js', peerDependencies: { '@deepseek-ai/cordis': '^4.0.1' } }
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(relPkg, null, 2))
ok(!fs.existsSync(path.join(isolatedRoot, 'node_modules')), '1a 隔离模拟环境上级无 node_modules，发布包内也无 node_modules')
assert.ok(!fs.existsSync(path.join(pkgDir, 'lib', 'index.js')) === false)
const libCode = fs.readFileSync(path.join(pkgDir, 'lib', 'index.js'), 'utf8')
ok(!/^import\s+[^\n]*from\s*'@deepseek-ai\/dsh-llm'/m.test(libCode), '1b lib/index.js 不再含顶层静态 import \'@deepseek-ai/dsh-llm\'（消除全新安装 ERR_MODULE_NOT_FOUND）')

// Isolate HOME so zero-config load uses pure factory defaults and never touches real user memory/config.
const home = path.join(isolatedRoot, 'home')
fs.mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home
process.env.HOME = home
process.env.USERPROFILE = home
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
const origT = globalThis.setTimeout, origI = globalThis.setInterval
globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {}, ref() {} })

const contexts = new Map(), sections = new Map(), handlers = new Map(), tools = []
const ctxMock = {
  get: () => undefined, set: () => {}, provide: () => {}, consume: () => {},
  on(name, fn) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); return () => {} },
  effect(fn) { try { const r = fn(); return typeof r === 'function' ? r : () => {} } catch (_) { return () => {} } },
  systemPrompt: { context(d) { contexts.set(d.name, d); return () => {} }, section(d) { sections.set(d.name, d); return () => {} } },
  tools: { register(t) { tools.push(t); return () => {} } },
  webServer: { register() { return () => {} } },
}

// For harness inspection of engine state, load a separate in-memory-equivalent copy that appends one named export;
// production module itself (lib/index.js unmodified) is also imported directly to prove bare import succeeds.
const prodMod = await import(pathToFileURL(path.join(pkgDir, 'lib', 'index.js')).href)
ok(typeof prodMod.apply === 'function', '1c 无任何 dsh-llm 包环境下 import lib/index.js 直接成功（走本地等价 message 工厂兜底）')

fs.appendFileSync(path.join(pkgDir, 'lib', 'index.js'), '\nexport { MemoryEngine as __TestMemoryEngine }\n')
const hmod = await import(pathToFileURL(path.join(pkgDir, 'lib', 'index.js')).href + '?harness=1')
let engine = null
const origLoad = hmod.__TestMemoryEngine.prototype.loadConfigSync
hmod.__TestMemoryEngine.prototype.loadConfigSync = function () { engine = this; return origLoad.call(this) }
try { hmod.apply(ctxMock, {}) } finally { hmod.__TestMemoryEngine.prototype.loadConfigSync = origLoad; globalThis.setTimeout = origT; globalThis.setInterval = origI }
ok(!!engine && tools.length === 22 && (handlers.get('agent/pre-step') || []).length >= 1, '1d 在纯发布包上 apply() 挂载成功：22 个工具 + pre-step 监听器就位')
ok(contexts.size === 1 && contexts.has('dsh:auto-memory-pre'), '2a systemPrompt.context 只注册主快照 dsh:auto-memory-pre，无 M6 context 桶')

const cfg = engine.config
ok(cfg.fullGapFullEnabled === false && cfg.runTierInjectEnabled === false && cfg.snapshotTieredInject === true && cfg.fullInjectWaterPct === 'off',
  '2b 零配置文件时纯出厂默认：fullGapFullEnabled=false / runTierInjectEnabled=false / fullInjectWaterPct=off')
ok(cfg.mainSnapshotTransport === 'runtime-context' && cfg.memoryDeliveryDiagnostics === false, '2c DEFAULT_CONFIG transport=runtime-context / diagnostics=false')

// 3. Simulate official host RuntimeContextProjection + pre-step waterfall.
const ws = path.join(isolatedRoot, 'proj')
fs.mkdirSync(ws, { recursive: true })
const events = [], surface = []
const session = {
  id: 'fresh-sess', header: { id: 'fresh-sess', cwd: ws },
  get seq() { return events.length + 1 },
  snapshotEvents: () => events.slice(),
  surface: { get nodes() { return surface.slice() } },
  append(type, data) {
    const ev = { seq: events.length + 1, type, time: Date.now(), data, surfaceOp: type === 'user/message' ? { op: 'append' } : undefined }
    events.push(ev); surface.push(ev.seq)
    if (type === 'user/message' && data && data.source && data.source.kind === 'runtime-context') retained = { seq: ev.seq, sections: data.source.sections }
    return ev
  },
}
let retained
function project(sectionsIn) {
  const prev = retained && retained.sections
  if (retained === undefined && sectionsIn.length === 0) return undefined
  if (prev !== undefined && isDeepStrictEqual(prev, sectionsIn)) return undefined
  const body = sectionsIn.map(s => s.text).join('\n\n')
  return { role: 'user', source: { kind: 'runtime-context', form: 'snapshot', sections: sectionsIn }, content: [{ type: 'text', text: body }] }
}
const agent = { id: 'a-fresh', session, header: session.header }
engine.hasReliableSessionIdentity = () => true
engine._hubProbe = false; engine._hubMsgReject = false
engine.checkWaterLevelAtStep = () => {}
engine.refresh = async () => {}
engine.capturePathsFor = () => {}

let pendingTail = ''
engine._activationHost = { onPreStep() {}, renderTailFor() { const t = pendingTail; pendingTail = ''; return t }, debugView() { return { enabled: true } } }
const st = engine.stateFor(agent)
Object.assign(st, { ws, loadedAt: Date.now(), userText: '- 测试用户规约 R1', slimEventT1: [{ line: '事件卡 E1' }], slimEventTotal: 1 })
// Pending reflection for yesterday (stable plugin-date string in past)
st.pendingReflection = { date: '2026-12-20', text: 'TEST-REFLECTION-ONESHOT-MARKER 完成了登录重构' }

const renderAll = (proposal) => [...contexts.values()].map(c => ({ name: c.name, text: c.text({ agent, scope: agent, ...(proposal ? { toolSet: {} } : {}) }) })).filter(s => s.text)
async function stepOnce(turn, step, inbox) {
  const propSecs = renderAll(true)
  const propMsg = project(propSecs)
  const claimed = inbox.slice()
  const preList = handlers.get('agent/pre-step') || []
  const runWaterfall = (idx) => idx >= preList.length
    ? Promise.resolve({ kind: 'enter', messages: propMsg ? [...claimed, propMsg] : [...claimed] })
    : preList[idx]({ agent, turn, step, messages: claimed, signal: { aborted: false }, modelSelection: { provider: 'p', model: 'm' } }, () => runWaterfall(idx + 1))
  const dec = await runWaterfall(0)
  assert.equal(dec.kind, 'enter')
  session.append('step/start', { turn, step })
  const curSecs = renderAll(false)
  const ctxMsg = project(curSecs)
  const admitted = []
  for (const m of dec.messages) {
    if (m.source && m.source.kind === 'runtime-context') { if (ctxMsg) { session.append('user/message', ctxMsg); admitted.push(ctxMsg) } }
    else { session.append('user/message', m); admitted.push(m) }
  }
  if (ctxMsg) { session.append('user/message', ctxMsg); admitted.push(ctxMsg) }
  session.append('step/end', { turn, step })
  const main = (curSecs.find(s => s.name === 'dsh:auto-memory-pre') || { text: '' }).text
  return { admitted, main, rtcCount: admitted.filter(m => m.source && m.source.kind === 'runtime-context').length }
}

const humanMsg = (t) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: t }] })
const toolMsg = (t) => ({ role: 'user', source: { kind: 'tool' }, content: [{ type: 'text', text: t }] })
const all = []
const r1 = await stepOnce(1, 1, [humanMsg('first task')])
all.push(r1)
let m6StepMainLen = -1, m6AfterRtc = 0
const tailSample = 'Source: mem_test_1 / Workspace / v1\nReference: 用户要求先验证后交付\nVerify before done.'
for (let s = 2; s <= 22; s++) {
  if (s === 5) pendingTail = tailSample
  const r = await stepOnce(1, s, [toolMsg('result ' + s)])
  all.push(r)
  if (r.admitted.some(m => m.source && m.source.channel === 'dsh:m6-reference-tail-pre')) m6StepMainLen = r.main.length
  if (s > 5) m6AfterRtc += r.rtcCount
}
ok(r1.rtcCount === 1, '3a 新会话首帧投递 1 次 runtime-context 主快照')
const m6Msgs = all.flatMap(r => r.admitted).filter(m => m.source && m.source.kind === 'auto-memory' && m.source.channel === 'dsh:m6-reference-tail-pre')
ok(m6Msgs.length === 1, '3b M6 尾注作为独立 source.kind=auto-memory 消息精确投递 1 次')
ok(m6Msgs[0].source.form === 'snapshot' && m6Msgs[0].source.sections[0].name === 'dsh:m6-reference-tail-pre', '3c M6 消息 source 带 form=snapshot + channel + sections（供投递历史/回放识别）')
ok(m6Msgs[0].content[0].text.includes(tailSample), '3d 独立 M6 消息原样携带唤回正文（不进主快照，也不污染尾注自身收尾契约）')
const noticeMsgs = all.flatMap(r => r.admitted).filter(m => m.source && m.source.kind === 'auto-memory' && m.source.channel === 'dsh:auto-memory-notice-pre')
ok(noticeMsgs.length === 1 && noticeMsgs[0].source.form === 'notice' && noticeMsgs[0].content[0].text.includes('TEST-REFLECTION-ONESHOT-MARKER'), '3e 昨日反思一次性提醒通过独立 notice 消息投递 1 次')
ok(!all.some(r => r.main.includes('TEST-REFLECTION-ONESHOT-MARKER')), '3f 昨日反思一次性文本从未出现在主快照里（杜绝主快照一次性块横跳）')
ok(m6AfterRtc === 0, '3g M6 投递后后续 17 个工具 step 主快照 0 次 runtime-context 重发（实得 ' + m6AfterRtc + '）')

// 4. Consecutive slim frames: byte-identical => project() deduplicates (changed=false).
const h2a = await stepOnce(2, 1, [humanMsg('second human message')])
const h2b = await stepOnce(2, 2, [humanMsg('third human message same turn shape')])
ok(h2a.main === h2b.main && h2b.rtcCount === 0, '4 连续同形态精简帧字节一致，第二次 runtime-context 重发次数 = 0（实得 ' + h2b.rtcCount + '）')

// 5. Real debugInfo integration is strictly opt-in and never appends a Session message.
engine._lastAgent = agent
const eventCountBeforeDiagnostics = events.length
const defaultMainSnapshotAtDiagnostics = renderAll(false).find(s => s.name === 'dsh:auto-memory-pre')?.text || ''
const mainSha256BeforeDiagnostics = createHash('sha256').update(defaultMainSnapshotAtDiagnostics, 'utf8').digest('hex')
engine.config.memoryDeliveryDiagnostics = false
const debugOff = await engine.debugInfo()
const mainWhenDiagnosticsOff = renderAll(false).find(s => s.name === 'dsh:auto-memory-pre')?.text || ''
ok(!Object.hasOwn(debugOff, 'mainSnapshotDelivery'), '5a diagnostics=false omits the optional projection and does not scan history')
ok(createHash('sha256').update(mainWhenDiagnosticsOff, 'utf8').digest('hex') === mainSha256BeforeDiagnostics, '5b diagnostics=false SHA-256 equals the pre-diagnostic main snapshot bytes')
ok(events.length === eventCountBeforeDiagnostics, '5c diagnostics=false performs no Session append')

engine.config.memoryDeliveryDiagnostics = true
engine.config.mainSnapshotTransport = 'pre-step'
const debugOn = await engine.debugInfo()
const mainWhenDiagnosticsOn = renderAll(false).find(s => s.name === 'dsh:auto-memory-pre')?.text || ''
const expectedMainFrames = events.filter(ev => ev.type === 'user/message' && ev.data?.source?.kind === 'runtime-context'
  && Array.isArray(ev.data.source.sections) && ev.data.source.sections.some(section => section.name === 'dsh:auto-memory-pre')).length
ok(debugOn.mainSnapshotTransportIgnored === true, '5d legacy pre-step config is reported as ignored by the current host')
ok(debugOn.mainSnapshotDelivery?.available === true && debugOn.mainSnapshotDelivery.runtimeContextFrames === expectedMainFrames
  && Number.isSafeInteger(debugOn.mainSnapshotDelivery.totalAppendedBytes)
  && Number.isSafeInteger(debugOn.mainSnapshotDelivery.recentBytesEstimate)
  && typeof debugOn.mainSnapshotDelivery.runtimeContextResent === 'boolean', '5e diagnostics=true reads real frame/re-send/byte counters')
ok(createHash('sha256').update(mainWhenDiagnosticsOn, 'utf8').digest('hex') === mainSha256BeforeDiagnostics, '5f diagnostics=true SHA-256 equals the default main snapshot bytes exactly')
ok(events.length === eventCountBeforeDiagnostics, '5g diagnostics=true remains read-only and performs no Session append')
console.log('[main snapshot] chars=' + defaultMainSnapshotAtDiagnostics.length + ' runtimeContextFrames=' + expectedMainFrames
  + ' appendedBytes=' + debugOn.mainSnapshotDelivery.totalAppendedBytes
  + ' replayBytesEstimate=' + debugOn.mainSnapshotDelivery.replayBytesEstimate
  + ' recent20Bytes=' + debugOn.mainSnapshotDelivery.recentBytesEstimate
  + ' SHA256=' + mainSha256BeforeDiagnostics + ' (diagnostics=false/true identical)')

try { fs.rmSync(isolatedRoot, { recursive: true, force: true }) } catch (_) {}
console.log('\n[prestep-stable-delivery] ALL ' + passed + ' PASSED')
