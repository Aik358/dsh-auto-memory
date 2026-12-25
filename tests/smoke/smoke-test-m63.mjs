// M6-3 Surface Adapter 测试(docs/M6-CONTRACT.md §7-§11,§14):
// capability/fake 注入/pre-step claim/渲染即投递/seen 接线/TTL/冷却/section 零动态/关闭零残留。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { canonicalSourcePath } from '../../lib/file-boundary.js'
process.on('uncaughtException', (e) => { console.error('[M63B-TEST] FATAL:', (e && (e.stack || e.message)) || e); process.exit(1) })
process.on('unhandledRejection', (r) => { console.error('[M63B-TEST] REJ:', r); process.exit(1) })
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex')
const { parseAnchors } = await import('../../lib/memory-anchor.js')
const A = await import('../../lib/activation-inbox.js')

let pass = 0; let fail = 0
function ok(cond, name) { if (cond) { pass++; console.log('  ok - ' + name) } else { fail++; console.error('  FAIL - ' + name) } }

async function setupHarness(opts = {}) {
  const ws1 = mkdtempSync(path.join(tmpdir(), 'dam-m63b-'))
  const home = path.join(ws1, '.dsh-home')
  const memoryRoot = path.join(ws1, 'mem')
  const wsA = path.join(ws1, 'wsA')
  mkdirSync(home, { recursive: true }); mkdirSync(memoryRoot, { recursive: true }); mkdirSync(wsA, { recursive: true })
  writeFileSync(path.join(home, 'dsh-auto-memory.json'), JSON.stringify({
    memoryRoot, userMemoryDir: path.join(ws1, 'user'), projectMemoryDir: '.project-memory',
    externalSources: {}, ...(opts.configPatch || {}) }), 'utf8')
  process.env.DSH_HOME = home
  const keyOf = (p) => '--' + p.replace(/[\\/:*?"<>|]/g, '-') + '--'
  const aaId = 'mem_' + 'aa'.repeat(16), bbId = 'mem_' + 'bb'.repeat(16)
  const md = '<!-- memory:' + aaId + ' -->\n## 用户偏好\n- 用户偏好中文回复与分步验证,部署流程使用 pnpm build\n\n' +
    '<!-- memory:' + bbId + ' -->\n## 部署流程\n- 登录模块部署流程使用 pnpm build 与 rsync'
  const wsFile = path.join(memoryRoot, keyOf(wsA), 'MEMORY.md')
  mkdirSync(path.dirname(wsFile), { recursive: true })
  writeFileSync(wsFile, md, 'utf8')
  const buf = readFileSync(wsFile)
  const p0 = parseAnchors(buf)
  const records = p0.records.filter((r) => r.kind === 'anchored').map((r) => ({
    memoryId: r.memoryId, anchorId: r.anchorId || null, anchorLine: r.anchorLine || null,
    anchorByteStart: r.markerByteStart, anchorByteEnd: r.markerByteEnd,
    heading: r.heading != null ? r.heading : null,
    lineStart: r.lineStart, lineEnd: r.lineEnd, byteStart: r.byteStart, byteEnd: r.byteEnd,
    bytes: r.bytes, recordDigest: r.recordDigest, sourceVersion: 1, fileDigest: sha256Hex(buf),
    scope: 'Workspace', sourceRef: 'workspace:MEMORY.md', sourceEpoch: '33333333-3333-4333-8333-333333333333',
    excerpt: '- 参考内容',
  }))
  const sideDir = path.join(home, 'memory', 'index', 'files')
  mkdirSync(sideDir, { recursive: true })
  const canon = canonicalSourcePath
  writeFileSync(path.join(sideDir, createHash('sha256').update(canon(wsFile), 'utf8').digest('hex') + '.json'),
    JSON.stringify({ schemaVersion: 1, namespace: 'dsh-auto-memory-pre', sourceFile: wsFile,
      sourceEpoch: '33333333-3333-4333-8333-333333333333', sourceVersion: 1, fileDigest: sha256Hex(buf),
      newline: 'lf', updatedAt: 1700000000000, records }, null, 2) + '\n', 'utf8')
  const tools = []; const routes = []; const handlers = new Map(); const effectSetups = []
  const promptComponents = []
  const ctx = {
    get() { return undefined }, on(n, h) { handlers.set(n, h); return () => {} },
    effect(fn) { if (typeof fn === 'function') effectSetups.push(fn); return () => {} },
    systemPrompt: {
      section(c) { promptComponents.push({ kind: 'section', ...c }); return () => {} },
      context(c) { promptComponents.push({ kind: 'context', ...c }); return () => {} },
    },
    tools: { register(d) { tools.push(d); return () => {} } },
    webServer: { register(r) { routes.push(r); return () => {} } },
  }
  const { apply } = await import('../../lib/index.js')
  apply(ctx, {})
  const fire = async (name, ...args) => { const h = handlers.get(name); if (typeof h !== 'function') throw new Error('handler missing ' + name); return Promise.resolve(h(...args)) }
  const dbg = async () => {
    const route = routes.find((r) => r.path === '/api/dsh-auto-memory/debug')
    let b; await route.handler({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' }, method: 'GET', url: '/debug' }, { writeHead() {}, end(x) { b = JSON.parse(x) } })
    return b.associativeMemory
  }
  const cfgPost = async (patch) => {
    const route = routes.find((r) => r.path === '/api/dsh-auto-memory/config')
    await route.handler({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' }, method: 'POST', url: '/config', [Symbol.asyncIterator]() { return (async function* () { yield Buffer.from(JSON.stringify(patch)) })() } }, { writeHead() {}, end() {} })
    await new Promise((r) => setTimeout(r, 150))
  }
  const actPost = async (payload) => {
    const route = routes.find((r) => r.path === '/api/dsh-auto-memory/activation-inbox')
    let out
    await route.handler({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' }, method: 'POST', url: '/activation-inbox', [Symbol.asyncIterator]() { return (async function* () { yield Buffer.from(JSON.stringify(payload)) })() } }, { writeHead() {}, end(x) { out = JSON.parse(x) } })
    return out
  }
  const agent = { id: 'a1', session: { id: 's1', header: { id: 's1', cwd: wsA } } }
  await fire('agent/session-start', { agent, source: 'fresh' })
  await new Promise((r) => setTimeout(r, 250))
  return { ws1, home, wsA, agent, records, aaId, bbId, fire, dbg, cfgPost, actPost, promptComponents,
    tailComponent: () => promptComponents.find((c) => c.name === 'dsh:m6-reference-tail-pre'),
    settle: async () => { for (const s of effectSetups) { try { const td = await s(); if (typeof td === 'function') await td() } catch (_) {} } },
    cleanup: () => { try { rmSync(ws1, { recursive: true, force: true }) } catch (_) {} } }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('[F1] 默认关闭零行为')
{
  const h = await setupHarness()
  globalThis.__h = h
  const am = await h.dbg()
  ok(am.activationInbox && am.activationInbox.enabled === false, 'F1 关闭态严格 {enabled:false}')
  const inj = await h.actPost({ action: 'inject', request: {} })
  ok(inj.ok === false || inj.reason === 'disabled' || inj.error !== undefined || inj.outcome === undefined, 'F1 关闭态注入被拒(disabled)')
  console.log('[F1] 默认关闭零行为')
}

console.log('[F2/F3] 开启矩阵 + capability 快照')
{
  const h = globalThis.__h
  await h.cfgPost({ associativeMemoryEnabled: true, activationInboxEnabled: false })
  let am = await h.dbg()
  ok(am.activationInbox.enabled === false, 'F2 assoc=T/inbox=F → disabled')
  await h.cfgPost({ associativeMemoryEnabled: false, activationInboxEnabled: true })
  am = await h.dbg()
  ok(am.activationInbox.enabled === false, 'F2 assoc=F/inbox=T → disabled(双门)')
  await h.cfgPost({ associativeMemoryEnabled: true, activationInboxEnabled: true })
  am = await h.dbg()
  ok(am.activationInbox.enabled === true, 'F2 双开 → enabled')
  eq(am.activationInbox.capability.packetPatch, 'pre-step', 'F3 capability=pre-step(独立消息通道,非 context 桶)')
  eq(am.activationInbox.capability.supportsDeliveryAck, true, 'F3 supportsDeliveryAck=true(context 返回非空=进入 messages)')
  eq(am.activationInbox.cooldownMinutes, null, 'F3 默认投递冷却=null（关闭）')
  console.log('[F2/F3] 开启矩阵 + capability')
}

console.log('[F4/F5] fake 注入 → pre-step claim → 渲染即投递')
let deliveredSeenCount = 0
{
  const h = globalThis.__h
  // 2026-08-27 默认 activationSource=js;F4/F5 测的是 fake 演示注入路由,须显式 fake
  await h.cfgPost({ associativeMemoryEnabled: true, activationInboxEnabled: true, activationSource: 'fake' })
  const A = await import('../../lib/activation-inbox.js')
  // 预热:先走一次 pre-step 让 activation host 加载 corpus 并缓存 miv
  await h.fire('agent/pre-step', { agent: h.agent, turn: 0, step: 0, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'warm' }] }] }))
  const amNow = await h.dbg()
  const liveCv = (amNow.runtimes.find((r) => r.sessionId === 's1') || {}).contextVersion || 0
  const liveMiv = amNow.activationInbox.memoryIndexVersion
  ok(!!liveMiv && String(liveMiv).startsWith('idx_pre_'), 'F4 状态接口暴露当前 miv(' + String(liveMiv).slice(0, 12) + '…)')
  const fakeReq = A.makeFakeActivationRequestPre({
    seed: 'live-1', sessionId: 's1', agentId: 'a1', workspaceKey: canonicalSourcePath(h.wsA),
    contextVersion: liveCv, memoryIndexVersion: liveMiv,
    ttlSteps: 5, now: Date.now(), records: h.records, maxItems: 2,
  })
  const inj = await h.actPost({ action: 'inject', request: fakeReq })
  ok(inj.ok === true, 'F4 fake 注入接受(outcome=' + (inj.outcome || inj.reason) + ')')
  const dup = await h.actPost({ action: 'inject', request: fakeReq })
  ok(dup.ok === false && String(dup.reason).startsWith('duplicate'), 'F4 同 activationId 重放拒绝')
  const tailDec = await h.fire('agent/pre-step', { agent: h.agent, turn: 1, step: 2, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }))
  const tc = { name: 'pre-step-tail', text: () => { const hit = (tailDec.messages || []).find(m => m?.source?.kind === 'auto-memory' && m?.source?.channel === 'dsh:m6-reference-tail-pre'); return hit ? String((hit.source.sections || []).find(s => s.name === 'dsh:m6-reference-tail-pre')?.text || '') : '' } }
  ok(!!tc && !h.tailComponent(), 'F4 专用尾注组件已改为 pre-step 独立消息投递（context 桶中不再注册 M6）')
  const out1 = tc.text()
  ok(out1.includes(A.TAIL_MARKER_LINE_PRE_V1), 'F5 渲染文本含固定边界标记行')
  ok(/Source: mem_[0-9a-f]{32} \/ Workspace \/ v/.test(out1), 'F5 Source 行含完整 provenance 身份')
  ok(out1.trim().endsWith(A.TAIL_VERIFY_LINE_PRE_V1), 'F5 Verify 收尾行结尾')
  const dupDec = await h.fire('agent/pre-step', { agent: h.agent, turn: 1, step: 2, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }))
  const out2 = String(((dupDec.messages || []).find(m => m?.source?.kind === 'auto-memory') || {}).content?.[0]?.text || '')
  eq(out2.includes(A.TAIL_MARKER_LINE_PRE_V1), false, 'F5 同一 (turn, step) 重复 pre-step 不重复 push 尾注（防重试双投）')
  const afterReplay = await h.dbg()
  eq(afterReplay.activationInbox.stats.delivered, 1, 'F5 重放不重复 markDelivered 记账')
  await sleep(500)
  const evDir = path.join(h.home, 'memory', 'evidence', 'events')
  let seenCount = 0
  if (existsSync(evDir)) {
    for (const f of readdirSync(evDir).filter((x) => x.endsWith('.jsonl'))) {
      for (const ln of readFileSync(path.join(evDir, f), 'utf8').split('\n')) if (ln.trim()) { const j = JSON.parse(ln); if (j.kind === 'seen') seenCount++ }
    }
  }
  deliveredSeenCount = seenCount
  ok(seenCount >= 1, 'F5 delivery ack 后创建 seen evidence(n=' + seenCount + ')')
  console.log('[F4/F5] 注入→claim→渲染投递→seen 接线')
}

console.log('[F6] 冷却门')
{
  const h = globalThis.__h
  const A = await import('../../lib/activation-inbox.js')
  const amNow2 = await h.dbg()
  const cv2 = (amNow2.runtimes.find((r) => r.sessionId === 's1') || {}).contextVersion || 0
  const miv2 = amNow2.activationInbox.memoryIndexVersion
  const req2 = A.makeFakeActivationRequestPre({ seed: 'live-2', sessionId: 's1', agentId: 'a1', workspaceKey: canonicalSourcePath(h.wsA), contextVersion: cv2, memoryIndexVersion: miv2, ttlSteps: 9, now: Date.now(), records: h.records })
  await h.actPost({ action: 'inject', request: req2 })
  const d6a = await h.fire('agent/pre-step', { agent: h.agent, turn: 2, step: 2, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }))
  const amC = await h.dbg()
  const deliveredNow = amC.activationInbox.stats.delivered
  ok(d6a.messages.some(m => m?.source?.kind === 'auto-memory') && d6a.messages.find(m => m?.source?.kind === 'auto-memory').content[0].text.includes(A.TAIL_MARKER_LINE_PRE_V1), 'F6 默认关闭投递冷却，下一 pre-step 非空批次可正常投递')
  eq(deliveredNow, 2, 'F6 无冷却时实际投递累计计数达到 2（本次新增 1）')
  console.log('[F6] 默认关闭投递冷却；1–5 分钟边界由 smoke-test-m62 E8 锁定')
}

console.log('[F6b] 设置值进入真实 ActivationHost claim / delivery ack')
{
  const h = globalThis.__h
  await h.cfgPost({ activationDeliveryCooldownMinutes: 5 })
  const before = await h.dbg()
  const cv = (before.runtimes.find((r) => r.sessionId === 's1') || {}).contextVersion || 0
  const miv = before.activationInbox.memoryIndexVersion
  const req = A.makeFakeActivationRequestPre({ seed: 'live-cooldown-5', sessionId: 's1', agentId: 'a1', workspaceKey: canonicalSourcePath(h.wsA), contextVersion: cv, memoryIndexVersion: miv, ttlSteps: 9, now: Date.now(), records: h.records })
  await h.actPost({ action: 'inject', request: req })
  const d6c = await h.fire('agent/pre-step', { agent: h.agent, turn: 3, step: 4, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }))
  const hit6c = (d6c.messages || []).find(m => m?.source?.kind === 'auto-memory' && m?.source?.channel === 'dsh:m6-reference-tail-pre')
  const tail = hit6c ? String(hit6c.content[0].text) : ''
  ok(tail.includes(A.TAIL_MARKER_LINE_PRE_V1), 'F6b with configured 5-minute cooldown still allows the first delivery')
  const delivered = await h.dbg()
  eq(delivered.activationInbox.cooldownMinutes, 5, 'F6b live activation host reports the configured 5-minute value')

  const nextCv = (delivered.runtimes.find((r) => r.sessionId === 's1') || {}).contextVersion || cv
  const nextReq = A.makeFakeActivationRequestPre({ seed: 'live-cooldown-blocked', sessionId: 's1', agentId: 'a1', workspaceKey: canonicalSourcePath(h.wsA), contextVersion: nextCv, memoryIndexVersion: miv, ttlSteps: 9, now: Date.now(), records: h.records })
  await h.actPost({ action: 'inject', request: nextReq })
  const blocked = await h.dbg()
  eq(blocked.activationInbox.stats.delivered, delivered.activationInbox.stats.delivered, 'F6b actual host does not acknowledge another delivery during cooldown')
  ok(blocked.activationInbox.recentEvents.some((event) => event.kind === 'pump' && event.reason === 'cooldown'), 'F6b actual host reports the cooldown claim decision')
}

console.log('[F7/F8] section 字节稳定 / 尾注不进 section / 关闭恢复')
{
  const h = globalThis.__h
  const sectionComp = h.promptComponents.find((c) => c.kind === 'section')
  const ctxComps = h.promptComponents.filter((c) => c.kind === 'context')
  // ★同 m53-C8：断言「命名空间齐一」而不是「必须带 -pre」（发布线裸名 / pre 树 -pre，由转换表统一改写）
  {
    const names = [sectionComp, ...ctxComps].map((c) => String((c && c.name) || ''))
    const withPre = names.filter((n) => n.includes('-pre')).length
    ok(names.every(Boolean) && (withPre === 0 || withPre === names.length),
      'F7 section/context 组件命名空间齐一（实得 ' + withPre + '/' + names.length + ' 带 -pre）')
  }
  const secBefore = String(sectionComp.text({}))
  await h.cfgPost({ activationInboxEnabled: false, associativeMemoryEnabled: false })
  const am = await h.dbg()
  ok(am.activationInbox.enabled === false, 'F7 关闭后严格 {enabled:false}')
  const secAfter = String(sectionComp.text({}))
  eq(secBefore, secAfter, 'F7 section 输出逐字节不变(prompt 零变化)')
  const ctxTexts = ctxComps.map((c) => ({ name: c.name, t: String(c.text({ agent: h.agent })) }))
  ok(ctxTexts.every((x) => !x.t.includes(A.TAIL_MARKER_LINE_PRE_V1)), 'F7 关闭后任何组件零尾注')
  console.log('[F7/F8] section 稳定与关闭恢复')
}

console.log('[F9] TTL 过期(live)')
{
  const h = globalThis.__h
  // 2026-08-27 默认 activationSource=js;F4 测的是 fake 演示注入路由,须显式 fake
  await h.cfgPost({ associativeMemoryEnabled: true, activationInboxEnabled: true, activationSource: 'fake' })
  const A = await import('../../lib/activation-inbox.js')
  const amNow3 = await h.dbg()
  const cv3 = (amNow3.runtimes.find((r) => r.sessionId === 's1') || {}).contextVersion || 0
  const miv3 = amNow3.activationInbox.memoryIndexVersion
  const shortReq = A.makeFakeActivationRequestPre({ seed: 'short', sessionId: 's1', agentId: 'a1', workspaceKey: canonicalSourcePath(h.wsA), contextVersion: cv3, memoryIndexVersion: miv3, ttlSteps: 1, now: Date.now(), records: h.records })
  await h.actPost({ action: 'inject', request: shortReq })
  await h.fire('agent/pre-step', { agent: h.agent, turn: 3, step: 3 }, () => {})
  await h.fire('agent/pre-step', { agent: h.agent, turn: 3, step: 4 }, () => {})
  const dF9 = await h.fire('agent/pre-step', { agent: h.agent, turn: 4, step: 1, signal: { aborted: false } }, () => ({ kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] }))
  ok(!(dF9.messages || []).some(m => m?.source?.kind === 'auto-memory'), 'F9 TTL=1 步后 pre-step 尾注为空(expired)')
  console.log('[F9] TTL 过期(live)')
}

{
  const h = globalThis.__h
  try { await h.cfgPost({ associativeMemoryEnabled: false, activationInboxEnabled: false, contextBridgeEnabled: false, shadowRetrievalEnabled: false, memoryAnchorEnabled: false, contextSinkMode: 'null', activationSource: 'fake' }) } catch (_) {}
  await sleep(300)
  await h.settle()
  h.cleanup()
}

function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name + (JSON.stringify(a) === JSON.stringify(b) ? '' : ' got=' + JSON.stringify(a))) }
void deliveredSeenCount
console.log('\n[M6-3] ' + pass + ' passed, ' + fail + ' failed')
if (fail > 0) process.exitCode = 1
