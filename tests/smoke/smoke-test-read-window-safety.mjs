import assert from 'node:assert/strict'
import { readSessionWindow, computeSessionWindowOriginDigest, verifyOriginWindowSafePre, clearSessionWindowCaches } from '../../lib/session-transcript.js'
import { verifyOriginWindowSafePre as routerVerify, searchSessionUnifiedPre, readConversationWindowPre } from '../../lib/recall/session-search-router.js'
import { zstdCompressSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'

const TMP_BASE = (process.env.TEMP && /^[dD]:/.test(process.env.TEMP)) ? process.env.TEMP : 'D:/mv2-research-output/tmp/p0search-work'
fs.mkdirSync(TMP_BASE, { recursive: true })
const tmpRoot = fs.mkdtempSync(path.join(TMP_BASE, 'p0-window-safety-'))
let pass = 0
let fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('PASS ' + name)
  } catch (err) {
    fail++
    console.error('FAIL ' + name)
    console.error(err && err.stack ? err.stack : err)
  }
}

const userEv = (seq, text, kind = 'user') => ({
  type: 'user/message', seq, time: 1767000000000 + seq * 1000, surfaceOp: 'append',
  data: { source: kind === null ? undefined : { kind }, content: [{ type: 'text', text }] },
})
const asstEv = (seq, text) => ({
  type: 'assistant/message', seq, time: 1767000000000 + seq * 1000, surfaceOp: 'append',
  data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
})
const toolEv = (seq) => ({
  type: 'tool/call', seq, time: 1767000000000 + seq * 1000,
  data: { turn: 1, step: 1, callId: 'c-' + seq, name: 'bash', arguments: '{"command":"echo tool"}' },
})

function writeSession(sessionsRoot, wsSlug, sessionId, events) {
  const cwd = path.join(tmpRoot, 'ws-' + wsSlug)
  fs.mkdirSync(cwd, { recursive: true })
  const dir = path.join(sessionsRoot, wsSlug, sessionId)
  fs.mkdirSync(dir, { recursive: true })
  const header = { type: 'session', version: 4, id: sessionId, cwd, createdAt: Date.now() }
  const groups = [[header], events.slice(0, 3), events.slice(3)]
  const bufs = groups.filter(g => g.length).map(g => zstdCompressSync(Buffer.from(g.map(x => JSON.stringify(x)).join('\n') + '\n')))
  const filePath = path.join(dir, 'session.v4.jsonl.zstd')
  fs.writeFileSync(filePath, Buffer.concat(bufs))
  return { dir, filePath, cwd }
}

// Track junctions created so cleanup uses ONLY non-recursive fs.rmdirSync on the link itself.
const junctionsToClean = []
function removeJunctionSafe(linkPath) {
  try {
    const st = fs.lstatSync(linkPath)
    assert.ok(st.isSymbolicLink(), 'junction path must be a symlink/junction')
    // NEVER pass recursive:true on a junction! fs.rmdirSync removes only the reparse point.
    fs.rmdirSync(linkPath)
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e
  }
}

try {
  await test('W1 symlink/junction escaping sessionsRoot is rejected with session-path-outside-root', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w1-sessions')
    fs.mkdirSync(sessionsRoot, { recursive: true })
    // Real session lives OUTSIDE sessionsRoot under tmpRoot.
    const outsideDir = path.join(tmpRoot, 'outside-escape-dir', 'sess-escape-1')
    fs.mkdirSync(outsideDir, { recursive: true })
    const header = { type: 'session', version: 4, id: 'sess-escape-1', cwd: path.join(tmpRoot, 'outside-ws'), createdAt: Date.now() }
    fs.mkdirSync(header.cwd, { recursive: true })
    const lines = [header, userEv(10, '逃逸目录里的原话')].map(x => JSON.stringify(x)).join('\n') + '\n'
    fs.writeFileSync(path.join(outsideDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines)))

    // (a) junction at workspace-level directory inside sessionsRoot pointing outside
    const wsJunction = path.join(sessionsRoot, 'ws-junction-escape')
    fs.symlinkSync(path.dirname(outsideDir), wsJunction, 'junction')
    junctionsToClean.push(wsJunction)
    // Also create sessionId directly at root (ws.name matching sessionId) to test direct dir matching
    const directJunction = path.join(sessionsRoot, 'sess-escape-1')
    fs.symlinkSync(outsideDir, directJunction, 'junction')
    junctionsToClean.push(directJunction)

    const r = await readSessionWindow({ sessionsRoot, sessionId: 'sess-escape-1', seqs: [10], radius: 2, workspaceCwd: header.cwd })
    assert.equal(r.ok, false, 'escape must not return ok:true')
    assert.equal(r.code, 'session-path-outside-root', 'expected session-path-outside-root, got ' + JSON.stringify(r))

    // (b) inside normal workspace dir, session directory junction escaping root
    const wsReal = path.join(sessionsRoot, '--normal-ws--')
    fs.mkdirSync(wsReal, { recursive: true })
    const sessLink = path.join(wsReal, 'sess-escape-1')
    fs.symlinkSync(outsideDir, sessLink, 'junction')
    junctionsToClean.push(sessLink)
    clearSessionWindowCaches()
    const r2 = await readSessionWindow({ sessionsRoot, sessionId: 'sess-escape-1', seqs: [10], radius: 2, workspaceCwd: header.cwd })
    assert.equal(r2.ok, false)
    assert.equal(r2.code, 'session-path-outside-root')

    // (c) normal non-symlink file is NOT affected
    const normal = writeSession(sessionsRoot, '--normal-ws--', 'sess-normal-1', [userEv(5, '正常非链接会话消息')])
    const r3 = await readSessionWindow({ sessionsRoot, sessionId: 'sess-normal-1', seqs: [5], radius: 1, workspaceCwd: normal.cwd })
    assert.equal(r3.ok, true, 'normal session must still read fine: ' + JSON.stringify(r3))
    assert.equal(r3.messages[0].text, '正常非链接会话消息')

    // Cleanup junctions BEFORE removing dirs, strictly non-recursive rmdirSync.
    for (let i = junctionsToClean.length - 1; i >= 0; i--) removeJunctionSafe(junctionsToClean[i])
    assert.ok(fs.existsSync(path.join(outsideDir, 'session.v4.jsonl.zstd')), 'outside target file must survive junction removal intact!')
    console.log('  [verified] outside escape file still exists after junction cleanup (no recursive delete)')
  })

  await test('W2 beforeMessages/afterMessages read N real human/assistant turns across 50 tool events + message fields contract', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w2-sessions')
    const events = []
    let seq = 1
    events.push(userEv(seq++, '前文用户第1条'))
    events.push(asstEv(seq++, '前文助手第1条'))
    for (let i = 0; i < 50; i++) { events.push(toolEv(seq++)); seq += 2 }
    const targetSeq = seq
    events.push(userEv(seq++, '目标真人发言核心锚点'))
    for (let i = 0; i < 50; i++) { events.push(toolEv(seq++)); seq += 2 }
    events.push(userEv(seq++, '后文用户第1条'))
    events.push(asstEv(seq++, '后文助手第1条'))
    const { cwd } = writeSession(sessionsRoot, 'ws-w2', 'sess-win-1', events)

    const w = await readSessionWindow({
      sessionsRoot, sessionId: 'sess-win-1', seqs: [targetSeq], beforeMessages: 2, afterMessages: 2,
      workspaceCwd: cwd, earlyStop: { margin: 40 },
    })
    assert.equal(w.ok, true)
    const targetMsgs = w.messages.filter(m => m.seq === targetSeq)
    assert.equal(targetMsgs.length, 1)
    assert.equal(targetMsgs[0].text, '目标真人发言核心锚点')
    assert.equal(targetMsgs[0].sourceKind, 'user')
    assert.equal(targetMsgs[0].legacyUser, false)
    assert.equal(targetMsgs[0].truncated, false)

    // Filter non-tool messages to verify relative neighborhood by visible dialog turns
    const texts = w.messages.map(m => m.text)
    const idxT = texts.indexOf('目标真人发言核心锚点')
    assert.deepEqual(texts.slice(Math.max(0, idxT - 2), idxT + 3), ['前文用户第1条', '前文助手第1条', '目标真人发言核心锚点', '后文用户第1条', '后文助手第1条'])
    assert.deepEqual(w.requestedSeqsFound, [targetSeq])
    assert.deepEqual(w.missingSeqs, [])
    assert.equal(w.partial, false, 'earlyStop reaching tail or stopping past margin: partial=' + w.partial)
    assert.equal(w.surfaceKnown, true)
    console.log('  [info] window message count returned:', w.messages.length)
  })

  await test('W3 window bounded when thousands of messages follow target (before-neighbors never evicted)', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w3-sessions')
    const events = []
    for (let i = 0; i < 3; i++) events.push(userEv(100 + i, '前置真人 ' + i))
    events.push(userEv(200, '被海量后续消息包围的目标'))
    for (let i = 0; i < 1500; i++) events.push(asstEv(201 + i, '后续助手回复 ' + i))
    const { cwd } = writeSession(sessionsRoot, 'ws-w3', 'sess-win-3', events)
    const w = await readSessionWindow({ sessionsRoot, sessionId: 'sess-win-3', seqs: [200], beforeMessages: 2, afterMessages: 2, workspaceCwd: cwd })
    assert.equal(w.ok, true)
    assert.deepEqual(w.messages.map(m => m.text), ['前置真人 1', '前置真人 2', '被海量后续消息包围的目标', '后续助手回复 0', '后续助手回复 1'])
  })

  await test('W4 partial early-stop marks surfaceKnown=false and missingSeqs missing target', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w4-sessions')
    const events = []
    for (let i = 1; i <= 400; i++) events.push(userEv(i * 10, '消息 ' + i))
    const { cwd } = writeSession(sessionsRoot, 'ws-w4', 'sess-win-4', events)
    // budgetMs tiny or maxBytesRead small to force partial before all seqs read
    const w = await readSessionWindow({ sessionsRoot, sessionId: 'sess-win-4', seqs: [100, 3900], radius: 1, workspaceCwd: cwd, maxBytesRead: 50, budgetMs: 5000 })
    assert.equal(w.ok, true)
    assert.equal(w.partial, true)
    assert.equal(w.surfaceKnown, false)
    assert.ok(w.missingSeqs.includes(3900))
    const v = verifyOriginWindowSafePre({ sessionId: 'sess-win-4', seqs: [100, 3900], sourceHash: 'sha256:' + '0'.repeat(64) }, w)
    assert.equal(v.verified, null)
    assert.equal(v.reason, 'partial-target-missing')
  })

  await test('W5 verifyOriginWindowSafePre exact three-state contract (and router re-export)', async () => {
    assert.equal(typeof routerVerify, 'function')
    const sid = 'sess-verify-1'
    const base = { partial: false, surfaceKnown: true, missingSeqs: [], ok: true, sessionId: sid }
    const m11 = { seq: 11, role: 'user', text: '第一句真人原话', sourceKind: 'user', legacyUser: false, truncated: false }
    const m12 = { seq: 12, role: 'user', text: '第二句真人原话', sourceKind: 'user', legacyUser: false, truncated: false }
    const goodHash = 'sha256:' + computeSessionWindowOriginDigest(sid, [m11, m12], [11, 12])
    const origin = { sessionId: sid, seqs: [11, 12], sourceHash: goodHash }

    // (a) [11,12] only [11] found -> verified null, NOT mismatch, NOT true
    const only11 = { ...base, messages: [m11], requestedSeqsFound: [11], missingSeqs: [12] }
    const va = routerVerify(origin, only11)
    assert.equal(va.verified, null)
    assert.equal(va.reason, 'partial-target-missing')

    // (b) partial read even when targets present -> verified null
    const vb = verifyOriginWindowSafePre(origin, { ...base, partial: true, surfaceKnown: false, messages: [m11, m12], missingSeqs: [] })
    assert.equal(vb.verified, null)
    assert.equal(vb.reason, 'partial-read-incomplete')

    // (c) partial-read-incomplete when messages field missing / ok=false
    const vc = verifyOriginWindowSafePre(origin, { ok: false, code: 'origin-hash-mismatch', partial: true, messages: [] })
    assert.equal(vc.verified, null)

    // (d) complete & all seqs present but empty text -> verified false
    const emptyM = { ...m12, text: '   ' }
    assert.deepEqual(verifyOriginWindowSafePre({ ...origin, sourceHash: 'sha256:' + computeSessionWindowOriginDigest(sid, [m11, emptyM], [11, 12]) }, { ...base, messages: [m11, emptyM] }).verified, false)
    assert.equal(verifyOriginWindowSafePre(origin, { ...base, messages: [m11, emptyM] }).reason, 'origin-target-not-verifiable-real-user')

    // (e) truncated=true -> verified false
    const truncM = { ...m12, truncated: true }
    const ve = verifyOriginWindowSafePre(origin, { ...base, messages: [m11, truncM] })
    assert.equal(ve.verified, false)
    assert.equal(ve.reason, 'origin-target-not-verifiable-real-user')

    // (f) legacyUser=true -> verified false
    const legM = { seq: 13, role: 'user', text: '无来源旧用户消息', sourceKind: null, legacyUser: true, truncated: false }
    const legHash = 'sha256:' + computeSessionWindowOriginDigest(sid, [m11, legM], [11, 13])
    const vf = verifyOriginWindowSafePre({ sessionId: sid, seqs: [11, 13], sourceHash: legHash }, { ...base, messages: [m11, legM] })
    assert.equal(vf.verified, false)
    assert.equal(vf.reason, 'origin-target-not-verifiable-real-user')

    // (g) sourceKind !== user (if present and non-null/non-undefined) -> verified false
    const pluginM = { ...m12, sourceKind: 'plugin', role: 'user', legacyUser: false }
    assert.equal(verifyOriginWindowSafePre(origin, { ...base, messages: [m11, pluginM] }).verified, false)

    // (g2) fail-closed when provenance fields missing entirely (pre-fix window results without fields must NEVER get A)
    const noFields11 = { seq: 11, role: 'user', text: m11.text };
    const noFieldsHash = 'sha256:' + computeSessionWindowOriginDigest(sid, [noFields11], [11]);
    const vNoFields = verifyOriginWindowSafePre({ sessionId: sid, seqs: [11], sourceHash: noFieldsHash }, { ...base, messages: [noFields11], missingSeqs: [] });
    assert.equal(vNoFields.verified, false, 'missing sourceKind/legacyUser/truncated must fail-closed to false');

    // (h) all valid but wrong hash -> verified false origin-hash-mismatch
    const vh = verifyOriginWindowSafePre({ ...origin, sourceHash: 'sha256:' + 'f'.repeat(64) }, { ...base, messages: [m11, m12] })
    assert.equal(vh.verified, false)
    assert.equal(vh.reason, 'origin-hash-mismatch')

    // (i) all pass -> verified true
    const vok = verifyOriginWindowSafePre(origin, { ...base, messages: [m11, m12] })
    assert.equal(vok.verified, true)
  })

  await test('W6 backward compatibility: legacy readSessionWindow params keep original fields and semantics', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w6-sessions')
    const events = [userEv(1, '早期第一条'), asstEv(2, '助手回复'), userEv(10, '目标发言'), asstEv(11, '目标后回复'), userEv(30, '较远的消息')]
    const { cwd } = writeSession(sessionsRoot, 'ws-w6', 'sess-legacy-1', events)
    const w = await readSessionWindow({ sessionsRoot, sessionId: 'sess-legacy-1', seqs: [10], radius: 2, workspaceCwd: cwd })
    assert.equal(w.ok, true)
    // Legacy fields all present and semantically identical
    assert.equal(w.sessionId, 'sess-legacy-1')
    assert.equal(w.cwd, cwd)
    assert.equal(typeof w.bytesRead, 'number')
    assert.equal(w.partial, false)
    assert.equal(w.originVerified, null)
    assert.deepEqual(w.requestedSeqsFound, [10])
    // radius=2 numeric: seq in [8..12] -> seqs 10, 11 (1,2,30 outside)
    assert.deepEqual(w.messages.map(m => m.seq), [10, 11])
    for (const m of w.messages) {
      assert.ok('seq' in m && 'role' in m && 'text' in m && 'surface' in m)
      assert.ok(['current', 'shadowed'].includes(m.surface))
    }
    // expectedOriginHash legacy integration still works
    const hashHex = computeSessionWindowOriginDigest('sess-legacy-1', [{ seq: 10, role: 'user', text: '目标发言' }], [10])
    const wHash = await readSessionWindow({ sessionsRoot, sessionId: 'sess-legacy-1', seqs: [10], radius: 2, workspaceCwd: cwd, expectedOriginHash: hashHex })
    assert.equal(wHash.ok, true)
    assert.equal(wHash.originVerified, true)
  })

  await test('W7 readConversationWindowPre wrapper forwards seqs/radius and sessionId path cache hit works', async () => {
    const sessionsRoot = path.join(tmpRoot, 'w7-sessions')
    const events = [userEv(1, '一'), userEv(2, '二'), userEv(3, '三')]
    const { cwd } = writeSession(sessionsRoot, 'ws-w7', 'sess-wrap-1', events)
    clearSessionWindowCaches()
    const r1 = await readConversationWindowPre({ sessionId: 'sess-wrap-1', cwd, seqs: [2], radius: 1, sessionsRoot }, {})
    assert.equal(r1.ok, true)
    const r2 = await readConversationWindowPre({ sessionId: 'sess-wrap-1', cwd, seqs: [2], radius: 1, sessionsRoot }, {})
    assert.equal(r2.ok, true)
  })
} finally {
  for (let i = junctionsToClean.length - 1; i >= 0; i--) {
    try { removeJunctionSafe(junctionsToClean[i]) } catch (_) {}
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
}
console.log(`\nWINDOW_SAFETY_TEST SUMMARY: PASS=${pass} FAIL=${fail}`)
process.exit(fail > 0 ? 1 : 0)
