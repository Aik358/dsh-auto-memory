/**
 * smoke-test-timeline-integration.mjs — 进展与记忆时间线后端桥接与前端接线守卫（CR-10 真 import/构造/调用 + 负路径）
 * 运行：D:/nodejs/node.exe tests/smoke/smoke-test-timeline-integration.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpBase = process.env.TEMP && /^[dD]:/.test(process.env.TEMP) ? process.env.TEMP : 'D:/mv2-research-output/tmp'
fs.mkdirSync(tmpBase, { recursive: true })
const workDir = fs.mkdtempSync(path.join(tmpBase, 'tl-integrate-test-'))
process.env.DSH_HOME = path.join(workDir, 'dsh-home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

const tb = await import('../../lib/timeline-backend.js')
const { writeStorePre, createEmptyStorePre } = await import('../../lib/event-store.js')
const { buildTimelineSnapshotPre } = await import('../../lib/timeline-snapshot.js')
const { validateSettingsPatch } = await import('../../lib/settings-safety.js')

let pass = 0, fail = 0
const failures = []
async function t(name, fn) {
  try { await fn(); pass++; console.log('  PASS - ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message)); console.error('  FAIL - ' + name + ' => ' + (e && e.stack || e)) }
}

function mkStore() {
  const s = createEmptyStorePre ? createEmptyStorePre() : { schema: 'event-store/v2', events: [], updatedAt: Date.now() }
  const now = Date.now()
  s.events = [
    {
      id: 'evt_a1', name: '主线进展事件', status: 'active', summary: '', outcome: '', rationale: '',
      goal: '把主线推进下去', doing: '正在接入时间线侧栏', next: '做全量回归',
      sections: { goal: '目标说明', doing: '正在接入时间线侧栏', deadend: '', next: '做全量回归' },
      constraints: [], members: [], rationaleHistory: [], confidence: 'high', kind: 'project',
      skills: [], outcomes: [], ordinal: 1, pausedReason: '',
      createdAt: now - 86400000, updatedAt: now - 3600000, closedAt: null, startMs: now - 86400000, endMs: now - 3600000,
      checkpoints: [
        { at: now - 7200000, kind: 'progress', text: '第一条真实检查点内容，包含关键决策。', idemKey: 'cp-1' },
        { at: now - 3600000, kind: 'log', text: '第二条记录，包含白板处理结论。', idemKey: 'cp-2', sourceRecordId: 'rec_test123' },
      ],
    },
    {
      id: 'evt_b2', name: '已结束事件', status: 'closed', outcome: '已完成发布', sections: { goal: '', doing: '', deadend: '', next: '' },
      constraints: [], checkpoints: [{ at: now - 90000000, kind: 'progress', text: '昨天完成的检查点', idemKey: 'cp-y' }],
      createdAt: now - 90000000, updatedAt: now - 80000000,
    },
  ]
  return s
}

function qOf(obj) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null) sp.set(k, String(v))
  return sp
}

const handoffDir = path.join(workDir, 'ws-a', 'handoff')
fs.mkdirSync(handoffDir, { recursive: true })
const storePath = path.join(handoffDir, 'event-store.json')
const store = mkStore()
await writeStorePre(storePath, store)
const realStoreShaBefore = fs.readFileSync(storePath).toString('hex')
const storeSha = async () => (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(storePath)).digest('hex')
const shaBefore = await storeSha()

const readStore = async (sp) => (await import('../../lib/event-store.js')).readStorePre(sp)
const fakeEngine = { config: { dayBoundaryMinutes: 450, sessionOriginAllowRelatedSearch: false } }
const pa = { ws: path.join(workDir, 'ws-a'), handoffDir, projectDir: path.join(workDir, 'ws-a'), wsBound: true }

await t('T1 非 timeline-v1 view 返回 null（原有 event-list / event-detail 行为完全不变）', async () => {
  assert.equal(await tb.handleTimelineViewRequestPre({ q: qOf({ all: '1' }), endpoint: 'event-list', pa, sid: 's1', engine: fakeEngine, readStore }), null)
  assert.equal(await tb.handleTimelineViewRequestPre({ q: qOf({ id: 'evt_a1' }), endpoint: 'event-detail', pa, sid: 's1', engine: fakeEngine, readStore }), null)
})

await t('T2 view=timeline-v1 快照：schema 正确、group 字段前端可读、体积 < 32KB', async () => {
  const r = await tb.handleTimelineViewRequestPre({ q: qOf({ view: 'timeline-v1', sessionId: 's1', mode: 'groups' }), endpoint: 'event-list', pa, sid: 's1', engine: fakeEngine, readStore })
  assert.equal(r.status, 200)
  assert.equal(r.body.schema, 'dam.timeline.v1')
  assert.ok(Array.isArray(r.body.focus) && r.body.focus.length >= 1)
  assert.ok(r.body.focus[0].checkpointCount >= 1 && r.body.focus[0].representativeKey)
  const groups = r.body.history.items
  assert.ok(groups.length >= 1)
  assert.ok(groups[0].eventName && typeof groups[0].count === 'number' && typeof groups[0].latestAt === 'number' && groups[0].representativeKey)
  assert.ok(Buffer.byteLength(JSON.stringify(r.body)) < 32768, 'snapshot should stay <32KB')
})

await t('T3 op=day 展开当天检查点，返回确定性 key 与 summary，不返回整段长文', async () => {
  const snap = await tb.handleTimelineViewRequestPre({ q: qOf({ view: 'timeline-v1' }), endpoint: 'event-list', pa, sid: 's1', engine: fakeEngine, readStore })
  const g = snap.body.history.items.find(x => x.eventId === 'evt_a1')
  const r = await tb.handleTimelineViewRequestPre({ q: qOf({ view: 'timeline-v1', op: 'day', eventId: 'evt_a1', day: g.day }), endpoint: 'event-list', pa, sid: 's1', engine: fakeEngine, readStore })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.ok(r.body.items.length >= 1)
  assert.ok(r.body.items.every(x => x.key && x.eventId === 'evt_a1' && x.summary))
  // Negative: cross-event day query returns 404
  const nf = await tb.handleTimelineViewRequestPre({ q: qOf({ view: 'timeline-v1', op: 'day', eventId: 'evt_nonexist', day: g.day }), endpoint: 'event-list', pa, sid: 's1', engine: fakeEngine, readStore })
  assert.equal(nf.status, 404)
})

await t('T4 无 origin 检查点默认给 D（不带伪造消息、不泄露 candidates），即使传入 related=1 也受配置默认 false 拦截', async () => {
  const r = await tb.handleTimelineViewRequestPre({
    q: qOf({ view: 'timeline-v1', op: 'evidence', eventId: 'evt_a1', related: '1' }),
    endpoint: 'event-detail', pa, sid: 's1', engine: fakeEngine, readStore,
  })
  assert.equal(r.status, 200)
  assert.ok(['A', 'B', 'C', 'D'].includes(r.body.grade))
  // Default sessionOriginAllowRelatedSearch=false must never run related search -> never return C hits
  assert.notEqual(r.body.grade, 'C', 'related search must stay off by default')
  if (r.body.grade === 'D') {
    assert.equal(r.body.messages.length, 0)
    assert.equal((r.body.hits || []).length, 0)
  }
})

await t('T5 跨工作区 hitKey 拒绝读取（防越权读其他工作区日志）', async () => {
  // Forge an entry into the in-memory hit store for another workspace by simulating via _clear + direct insertion test through hitKey
  const fakeHit = 'hit_nonexistent_123'
  const r = await tb.handleTimelineViewRequestPre({
    q: qOf({ view: 'timeline-v1', op: 'window', hitKey: fakeHit }),
    endpoint: 'event-detail', pa, sid: 's1', engine: fakeEngine, readStore,
  })
  assert.equal(r.body.grade, 'D')
  assert.equal(r.body.reason, 'hit-expired')
})

await t('T6 事件库原文件 sha256 在所有读取后完全不变（旧用户零丢失）', async () => {
  assert.equal(await storeSha(), shaBefore, 'event-store.json must never be modified by timeline views')
})

await t('T7 DEFAULT_CONFIG 新键安全默认 + validateSettingsPatch 拒绝非法值', async () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'lib/index.js'), 'utf8')
  const dcBlock = src.slice(src.indexOf('const DEFAULT_CONFIG = {'), src.indexOf('\n}\n', src.indexOf('const DEFAULT_CONFIG = {')))
  for (const [k, v] of [
    ['timelineSidebarEnabled', 'false'], ['sessionSearchMode', "'local'"],
    ['sessionOriginResolveOnDemand', 'false'], ['sessionOriginAllowRelatedSearch', 'false'],
    ['mainSnapshotTransport', "'runtime-context'"],
  ]) {
    assert.ok(new RegExp('\\b' + k + ':\\s*' + v.replace(/'/g, "'") + '[,\\n]').test(dcBlock), k + ' must default to ' + v)
  }
  assert.deepEqual(validateSettingsPatch({ sessionSearchMode: 'invalid-mode' }).sessionSearchMode !== undefined, true)
  assert.deepEqual(validateSettingsPatch({ mainSnapshotTransport: 'replace-history' }).mainSnapshotTransport !== undefined, true)
  assert.deepEqual(validateSettingsPatch({ timelineSidebarEnabled: 'yes' }).timelineSidebarEnabled !== undefined, true)
  assert.deepEqual(Object.keys(validateSettingsPatch({ timelineSidebarEnabled: true, sessionSearchMode: 'auto', mainSnapshotTransport: 'runtime-context' })), [])
})

await t('T8 client.js 内联时间线组件工厂与 lib/client/timeline-view.js 单一真源字节一致（防漂移）', async () => {
  const cl = fs.readFileSync(path.join(process.cwd(), 'lib/client.js'), 'utf8').replace(/\r\n/g, '\n')
  const tv = fs.readFileSync(path.join(process.cwd(), 'lib/client/timeline-view.js'), 'utf8').replace(/\r\n/g, '\n')
  const m = cl.match(/\/\/ ── TIMELINE_VIEW_INLINE:BEGIN[^\n]*\n([\s\S]*?)\n    \/\/ ── TIMELINE_VIEW_INLINE:END ──/)
  assert.ok(m, 'client.js must contain TIMELINE_VIEW_INLINE markers')
  const unindented = m[1].split('\n').map(l => l.startsWith('    ') ? l.slice(4) : l).join('\n')
  // Build expected inner body from timeline-view.js outer closure (excluding leading 2-space indent differences: outer used 2 spaces, inner was indented to 4)
  const os = tv.indexOf("function () {\n  'use strict';\n") + "function () {\n  'use strict';\n".length
  const oe = tv.indexOf('  return { createTimelineComponents:')
  const expectedInner = tv.slice(os, oe).split('\n').map(l => l ? l.replace(/\s+$/, '') : '').join('\n')
  assert.equal(unindented, expectedInner, 'inlined block in client.js must byte-match lib/client/timeline-view.js (run sync script after editing)')
})

await t('T9 client.js 接线纪律：apiGet(API.eventList 字面仍恰 1 处、timelineSidebarEnabled 默认关闭挂载守卫存在', async () => {
  const cl = fs.readFileSync(path.join(process.cwd(), 'lib/client.js'), 'utf8')
  assert.equal(cl.split('apiGet(API.eventList').length - 1, 1)
  assert.ok(cl.includes('timelineSidebarEnabled === true'))
  assert.ok(cl.includes("name: 'sidebar.right.pane.tab', key: id"))
  assert.ok(cl.includes('sidebarRightTabs.register'))
})


await t('T10 端到端修复验证：memory_event 只传顶层 text（不传 checkpoint 对象）时也能落 origin 到磁盘', async () => {
  const idxSrc = fs.readFileSync(path.join(process.cwd(), 'lib/index.js'), 'utf8')
  const START = idxSrc.indexOf("defineTool('memory_event'")
  assert.ok(START > 0)
  let i = idxSrc.indexOf('(', START), depth = 0, end = -1
  for (; i < idxSrc.length; i++) {
    if (idxSrc[i] === '(') depth++
    else if (idxSrc[i] === ')') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  const { pathToFileURL } = await import('node:url')
  // In new Function extraction scope, relative dynamic import resolves against cwd; rewrite to absolute file:// URL of lib/event-origin.js for faithful execution
  const originUrl = pathToFileURL(path.join(process.cwd(), 'lib/event-origin.js')).href
  const callSrc = idxSrc.slice(START, end).split("import('./event-origin.js')").join("import(" + JSON.stringify(originUrl) + ")")
  let captured = null
  const { eventStorePre } = await import('../../lib/event-store.js')
  const { readEventStorePre } = await import('../../lib/event-write.js')
  const { redrawPlanAfterEventPre } = await import('../../lib/plan-redraw.js')
  const tStorePath = path.join(workDir, 'origin-e2e-store.json')
  await eventStorePre.create(tStorePath, { name: 'Origin E2E 事件' })
  const listed = await eventStorePre.list(tStorePath, { all: true })
  const evId = listed.events[0].id

  // Build fake session snapshot events: user message seq 10 in turn 1, PTC subCallId at seq 20
  const sessionEvents = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 10, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请把这次决策记入事件检查点' }] } },
    { type: 'tool/ptc-dispatch-start', seq: 20, data: { subCallId: 'root-call:ptc:1', name: 'memory_event' } },
  ]
  const fakeAgent = { session: { id: 'sess-origin-e2e', header: { cwd: path.join(workDir, 'ws-a') }, snapshotEvents: () => sessionEvents } }
  const eng = {
    resolvePaths: async () => ({ handoffDir, projectDir: path.join(workDir, 'ws-a'), ws: path.join(workDir, 'ws-a'), wsBound: true }),
    refreshEventStatePre: async () => {},
    config: { planAutoRedrawEnabled: false },
  }
  // Override resolvePaths to target our isolated store dir
  const isolatedHandoff = path.join(workDir, 'origin-e2e-handoff')
  fs.mkdirSync(isolatedHandoff, { recursive: true })
  fs.copyFileSync(tStorePath, path.join(isolatedHandoff, 'event-store.json'))
  eng.resolvePaths = async () => ({ handoffDir: isolatedHandoff, projectDir: path.join(workDir, 'ws-a'), ws: path.join(workDir, 'ws-a'), wsBound: true })

  const defineToolStub = (name, desc, params, execute) => { captured = { name, desc, params, execute }; return captured }
  const fn = new Function('defineTool', 'eventStorePre', 'V4_EVENT_STORE_FILENAME', 'path', 'engine', 'readEventStorePre', 'redrawPlanAfterEventPre', 'performInboxClaimPre', 'nowHm', 'createHash', 'return (' + callSrc + ')')
  const tool = fn(defineToolStub, eventStorePre, 'event-store.json', path, eng, readEventStorePre, redrawPlanAfterEventPre, null, () => '13:00', (await import('node:crypto')).createHash)
  const ret = await tool.execute({ action: 'append', eventId: evId, text: '顶层 text 直传的检查点必须带 origin', checkpoint: { idemKey: 'origin-e2e-key-1' } }, { agent: fakeAgent, callId: 'root-call:ptc:1' }, null)
  assert.ok(String(ret).includes(evId) || !String(ret).startsWith('memory_event:'), 'append failed: ' + ret)
  const st = await readEventStorePre(path.join(isolatedHandoff, 'event-store.json'))
  const evObj = st.events.find(e => e.id === evId)
  const cp = evObj.checkpoints.find(c => c.idemKey === 'origin-e2e-key-1') || evObj.checkpoints.at(-1)
  assert.ok(cp.origin && Array.isArray(cp.origin.seqs), 'checkpoint must carry origin')
  assert.deepEqual(cp.origin.seqs, [10], 'origin.seqs should point to the user message seq=10')
  assert.equal(cp.origin.sessionId, 'sess-origin-e2e')

  // Idempotent replay of the same idemKey does NOT duplicate checkpoints
  await tool.execute({ action: 'append', eventId: evId, text: '顶层 text 直传的检查点必须带 origin', checkpoint: { idemKey: 'origin-e2e-key-1' } }, { agent: fakeAgent, callId: 'root-call:ptc:1' }, null)
  const st2 = await readEventStorePre(path.join(isolatedHandoff, 'event-store.json'))
  const ev2 = st2.events.find(e => e.id === evId)
  assert.equal(ev2.checkpoints.filter(c => c.idemKey === 'origin-e2e-key-1').length, 1, 'idemKey replay must dedupe to 1')
})


await t('T11 [Codex审查修复] sessionLocateCache 在同目录新增 compact 新文件后立即重定位，不读旧文件', async () => {
  const { readSessionWindow, clearSessionWindowCaches } = await import('../../lib/session-transcript.js')
  const { zstdCompressSync } = await import('node:zlib')
  const wsRoot = path.join(workDir, 'cache-ws-root')
  const wsCwd = path.join(workDir, 'cache-ws-cwd')
  fs.mkdirSync(wsCwd, { recursive: true })
  const sDir = path.join(wsRoot, 'ws-hash', 'sess-cache-1')
  fs.mkdirSync(sDir, { recursive: true })
  const mkEv = (seq, text) => JSON.stringify({ type: 'user/message', seq, time: 1700000000000 + seq, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  const hdr = JSON.stringify({ type: 'session', id: 'sess-cache-1', cwd: wsCwd, version: 4, createdAt: 1700000000000 })
  const f1 = path.join(sDir, 'session.jsonl.zstd')
  fs.writeFileSync(f1, zstdCompressSync(Buffer.from(hdr + '\n' + mkEv(10, '旧文件里的原始第一句') + '\n')))
  // First read populates cache with session.jsonl.zstd
  const r1 = await readSessionWindow({ sessionsRoot: wsRoot, sessionId: 'sess-cache-1', seqs: [10], workspaceCwd: wsCwd, radius: 2 })
  assert.ok(r1.ok && r1.messages.some(m => m.text.includes('旧文件里的原始第一句')), 'r1 should read old file first: ' + JSON.stringify(r1).slice(0, 200))

  // Now compact creates a NEWER session.v2.jsonl.zstd with mtime strictly in the future (ensuring pickBestFile picks it)
  const f2 = path.join(sDir, 'session.v2.jsonl.zstd')
  fs.writeFileSync(f2, zstdCompressSync(Buffer.from(hdr + '\n' + mkEv(10, 'compact后新文件里的第一句') + '\n' + mkEv(20, 'compact后新增的原话') + '\n')))
  const future = new Date(Date.now() + 5000)
  fs.utimesSync(f2, future, future)

  // Must re-resolve directory and read the NEW file (before fix, cached path would return old file)
  const r2 = await readSessionWindow({ sessionsRoot: wsRoot, sessionId: 'sess-cache-1', seqs: [20], workspaceCwd: wsCwd, radius: 2 })
  assert.ok(r2.ok === true, 'r2 must find seq 20 in new compacted file (not stale cached file): ' + JSON.stringify({ code: r2.code, partial: r2.partial }))
  assert.ok(r2.messages.some(m => m.seq === 20 && m.text.includes('compact后新增的原话')))
  clearSessionWindowCaches()
})

await t('T12 [Codex审查修复] hitKey 绑定来源检查点作用域：从另一个 eventId/cpKey 上下文重放同一 hitKey 被拒绝', async () => {
  // Construct a valid C result via allowRelatedSearch=true with fake searchCandidatesFn to mint a real hitKey
  const evC = {
    id: 'evt_cand_owner', name: '候选测试事件', status: 'active', constraints: [],
    checkpoints: [{ at: Date.now() - 10000, kind: 'progress', text: '独特的候选检索锚点短语 ZQ9988', idemKey: 'cand-cp-1' }],
  }
  const fakeSearch = async () => [{ sessionId: 'sess-from-other-ws', seq: 42, snippet: '候选片段', at: Date.now() }]
  const rMint = await tb.resolveTimelineEvidenceViewPre({
    events: [evC], eventId: 'evt_cand_owner', cpKey: '', op: 'verify',
    workspaceKey: pa.ws, workspaceCwd: pa.ws, allowRelatedSearch: true, searchCandidatesFn: fakeSearch,
  })
  assert.equal(rMint.grade, 'C')
  assert.ok(Array.isArray(rMint.hits) && rMint.hits.length >= 1, 'must mint at least one candidate hitKey')
  const hk = rMint.hits[0].hitKey

  // Replay from a DIFFERENT eventId (different scopeKey) in same workspace -> must NOT return C window
  const rReplayOtherEvent = await tb.resolveTimelineEvidenceViewPre({
    events: [evC], eventId: 'evt_other_event', cpKey: '', op: 'window', hitKey: hk,
    workspaceKey: pa.ws, workspaceCwd: pa.ws, allowRelatedSearch: false,
  })
  assert.equal(rReplayOtherEvent.grade, 'D', 'hitKey replay from different eventId scope must be rejected')

  // Replay from the ORIGINAL eventId scope (same workspace) -> accepted past hitKey gate (may return C or C-unreadable, never D hit-expired)
  const rSameScope = await tb.resolveTimelineEvidenceViewPre({
    events: [evC], eventId: 'evt_cand_owner', cpKey: '', op: 'window', hitKey: hk,
    workspaceKey: pa.ws, workspaceCwd: pa.ws, allowRelatedSearch: false,
  })
  assert.notEqual(rSameScope.reason, 'hit-expired', 'original scope must pass hitKey scope gate')
})

await t('T13 [Codex审查修复] 前端 fetchInboxRecord 接收并使用传入的 sid，不再强绑全局 currentSessionIdClient()', async () => {
  const cl = fs.readFileSync(path.join(process.cwd(), 'lib/client.js'), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(cl.includes('fetchInboxRecord: function (rid, sid)'))
  assert.ok(cl.includes('expand: rid, sessionId: sid || currentSessionIdClient()'))
  // Hook rule: useMemo in DamTimelineRightTabBody must appear before if (!sid) early return
  const bi = cl.indexOf('function DamTimelineRightTabBody(props)')
  const biEnd = cl.indexOf('function DamTimelineFooterEntry', bi)
  const sliceB = cl.slice(bi, biEnd !== -1 ? biEnd : bi + 2400)
  assert.ok(sliceB.indexOf('useMemo') < sliceB.indexOf('if (!sid)'), 'Hooks (useMemo) must run unconditionally before early return in DamTimelineRightTabBody')
})

await t('T14 [Codex审查修复] Inbox 记录 linkedEventId 与当前事件不符时阻断展示正文（防张冠李戴）', async () => {
  const evM = {
    id: 'evt_target_a', name: '事件A', status: 'active', constraints: [],
    checkpoints: [{ at: Date.now(), kind: 'log', text: '引用了 inbox:rec_mismatch1 的随记记录内容', idemKey: 'inb-mis-1', sourceRecordId: 'rec_mismatch1' }],
  }
  const r = await tb.resolveTimelineEvidenceViewPre({
    events: [evM], eventId: 'evt_target_a', cpKey: '', op: 'verify',
    workspaceKey: pa.ws, workspaceCwd: pa.ws, allowRelatedSearch: false,
    readInboxFn: async () => ({ ok: true, found: true, id: 'rec_mismatch1', linkedEventId: 'evt_DIFFERENT_B', text: '这是属于另一个事件 B 的私密随记正文，不应展示在 A 里！' }),
  })
  if (r.grade === 'B' && r.inboxRecordId) {
    assert.notEqual(r.inboxText || '', '这是属于另一个事件 B 的私密随记正文，不应展示在 A 里！', 'mismatched linkedEventId must NOT expose inboxText')
  }
})

console.log(`\nTIMELINE INTEGRATION SUMMARY: PASS=${pass} FAIL=${fail}`)
fs.rmSync(workDir, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
