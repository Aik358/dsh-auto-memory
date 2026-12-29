import assert from 'node:assert/strict'
import { createSessionSearchAdapterPre, _resetSessionSearchGateForTests } from '../../lib/recall/session-search-adapter.js'
import { searchSessionUnifiedPre } from '../../lib/recall/session-search-router.js'
import { zstdCompressSync } from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TMP_BASE = (process.env.TEMP && /^[dD]:/.test(process.env.TEMP)) ? process.env.TEMP : 'D:/mv2-research-output/tmp/p0search-work'
fs.mkdirSync(TMP_BASE, { recursive: true })
const tmpRoot = fs.mkdtempSync(path.join(TMP_BASE, 'p0-adapter-test-'))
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// Mock official service conforming to verified real contract: stream(query, { signal })
// items: { sessionId, cwd?, createdAt, match: { field, seq, time, snippet } }
function makeMockService(handler, opts = {}) {
  const calls = []
  let active = 0
  let maxActive = 0
  let startedRuns = 0
  const service = {
    capabilities() { return { enabled: opts.enabled !== false, indexedFields: ['prompt', 'response'], maxLimit: opts.maxLimit || 100 } },
    async *stream(queryObj, options = {}) {
      calls.push({ query: queryObj, options })
      startedRuns++
      active++
      if (active > maxActive) maxActive = active
      try {
        const out = await handler(queryObj, options)
        if (out && out.items && out.items.length) yield { type: 'matches', items: out.items }
        yield { type: 'done', hasMore: Boolean(out && out.hasMore), complete: !(out && out.complete === false), ...(out && out.progress ? { progress: out.progress } : {}) }
      } finally {
        active--
      }
    },
  }
  return { service, calls, getMaxActive: () => maxActive, getActive: () => active, getStartedRuns: () => startedRuns }
}

const mkItem = (sessionId, seq, snippet) => ({ sessionId, createdAt: 1700000000000, match: { field: 'prompt', seq, time: 1700000000000 + seq, snippet } })

// Search query old-chain counter: must NEVER be called anywhere in router/adapter.
let legacySearchSessionsCalls = 0
const sessionQueryLegacy = { searchSessions() { legacySearchSessionsCalls++; return Promise.resolve({ items: [] }) } }

try {
  await test('A1 limit clamped to <=16 and scope/origins signal second-arg contract', async () => {
    const m = makeMockService(async () => ({ items: [mkItem('s-1', 10, 'memory_event 用法')] }))
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const res = await ad.searchCandidates({ query: 'memory_event', limit: 99, cwd: 'C:\\Work\\Proj', timeoutMs: 2000 })
    assert.equal(res.ok, true)
    assert.equal(m.calls.length, 1)
    assert.equal(m.calls[0].query.limit, 16)
    assert.deepEqual(m.calls[0].query.scope, { kind: 'workspace', paths: ['C:\\Work\\Proj'] })
    assert.deepEqual(m.calls[0].query.origins, [null])
    assert.ok(!m.calls[0].query.signal, 'signal must NOT be in query object')
    assert.ok(m.calls[0].options.signal instanceof AbortSignal, 'signal must be in second options arg')
    assert.equal(res.items[0].seq, 10, 'seq normalized from item.match.seq')
    assert.equal(res.items[0].snippet, 'memory_event 用法')
  })

  await test('A2 concurrency 1 single-flight: two simultaneous requests never overlap at service (maxActive===1)', async () => {
    _resetSessionSearchGateForTests()
    const m = makeMockService(async (q) => { await sleep(120); return { items: [mkItem('s-' + q.query, 1, q.query + ' 命中内容')] } })
    const ad1 = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const ad2 = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const [r1, r2] = await Promise.all([
      ad1.searchCandidates({ query: 'firstConcurrentKeyword', timeoutMs: 3000 }),
      ad2.searchCandidates({ query: 'secondConcurrentKeyword', timeoutMs: 3000 }),
    ])
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    assert.equal(m.getMaxActive(), 1, 'underlying maxActive must be 1, got ' + m.getMaxActive())
    assert.equal(m.getActive(), 0)
  })

  await test('A3 timeout keeps concurrency slot until underlying settles + 60s cooldown blocks new underlying calls', async () => {
    _resetSessionSearchGateForTests()
    let releaseSlow = null
    const slowGate = new Promise(r => { releaseSlow = r })
    let slowStarted = false
    const m = makeMockService(async (q) => {
      if (q.query === 'slowHangingQuery') {
        slowStarted = true
        // Ignore abort signal and only resolve when manually released after 450ms
        await Promise.race([slowGate, sleep(600)])
        return { items: [mkItem('s-slow', 1, 'slowHangingQuery')] }
      }
      return { items: [mkItem('s-after', 2, 'afterTimeoutQuery')] }
    })
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service, cooldownMs: 60000 })
    const r1 = await ad.searchCandidates({ query: 'slowHangingQuery', timeoutMs: 100 })
    assert.equal(r1.ok, false)
    assert.equal(r1.code, 'session-search-timeout')
    assert.ok(slowStarted)
    assert.equal(m.getActive(), 1, 'slow underlying still active right after caller timeout')
    // Immediately try a second query: cooldown blocks it before enqueueing, and even without cooldown the gate is still busy.
    const callsBefore = m.getStartedRuns()
    const r2 = await ad.searchCandidates({ query: 'afterTimeoutQuery', timeoutMs: 300 })
    assert.equal(r2.code, 'session-search-cooldown')
    assert.equal(m.getStartedRuns(), callsBefore, 'no new underlying call during cooldown')
    assert.equal(m.getMaxActive(), 1)
    // Wait for underlying to truly finish, then clear cooldown and confirm normal operation resumes with slot released.
    releaseSlow()
    await sleep(120)
    assert.equal(m.getActive(), 0, 'underlying settled after release')
    ad.resetCooldown()
    const r3 = await ad.searchCandidates({ query: 'afterTimeoutQuery', timeoutMs: 1000 })
    assert.equal(r3.ok, true)
    assert.equal(m.getMaxActive(), 1)
  })

  await test('A4 complete:false with indexing progress never triggers automatic retry', async () => {
    _resetSessionSearchGateForTests()
    const m = makeMockService(async () => ({
      items: [mkItem('s-inc', 5, '硬规则 相关片段')],
      complete: false,
      progress: { state: 'indexing', counts: { indexed: 120, total: 200 } },
    }))
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const res = await ad.searchCandidates({ query: '硬规则', timeoutMs: 2000 })
    assert.equal(res.ok, true)
    assert.equal(m.calls.length, 1, 'complete:false must NOT retry underlying query, calls=' + m.calls.length)
    assert.equal(res.coverage.complete, false)
    assert.match(res.coverage.note, /120\/200/)
    // Also test no-counts progress shape (dirty live buffer)
    const m2 = makeMockService(async () => ({ items: [], complete: false, progress: { state: 'indexing' } }))
    const ad2 = createSessionSearchAdapterPre({ sessionSearch: m2.service })
    const r2 = await ad2.searchCandidates({ query: '硬规则', timeoutMs: 2000 })
    assert.equal(m2.calls.length, 1)
    assert.match(r2.coverage.note, /不触发重试|不触发自动重试/)
  })

  await test('A5 short ASCII word "rc" short-circuited before service', async () => {
    const m = makeMockService(async () => ({ items: [mkItem('s-rc', 1, 'rc')] }))
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const res = await ad.searchCandidates({ query: 'rc', timeoutMs: 2000 })
    assert.equal(res.ok, true)
    assert.equal(res.skippedReason, 'short-token-scan-guard')
    assert.equal(m.calls.length, 0, 'rc must never be sent to service')
  })

  await test('A6 "白板 ai" recalls via anchor "白板" and verifies "ai" locally', async () => {
    const m = makeMockService(async (q) => {
      if (q.query !== '白板') return { items: [mkItem('s-wrong-q', 1, '不应出现')] }
      return {
        items: [
          mkItem('s-both', 11, '关于白板的布局讨论，里面也提到了 ai 生成配图'),
          mkItem('s-anchor-only', 12, '关于白板的布局讨论与纯排版调整方案'),
        ],
      }
    })
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const res = await ad.searchCandidates({ query: '白板 ai', timeoutMs: 2000 })
    assert.equal(res.ok, true)
    assert.equal(m.calls[0].query.query, '白板', 'service query must use strong anchor only, got ' + m.calls[0].query.query)
    assert.ok(!m.calls.some(c => /\bai\b/.test(c.query.query)), 'weak token ai must not be sent to service')
    assert.equal(res.guarded, true)
    assert.deepEqual(res.items.map(i => i.sessionId), ['s-both'])
  })

  await test('A7 multi-term low recall splits terms, merges OR candidates and dedupes by sessionId', async () => {
    const m = makeMockService(async (q) => {
      if (q.query === 'AlphaBetaGamma DeltaThetaOmega') {
        return { items: [mkItem('sess-a', 10, 'AlphaBetaGamma DeltaThetaOmega together')] }
      }
      if (q.query === 'AlphaBetaGamma') {
        return { items: [mkItem('sess-a', 12, 'AlphaBetaGamma solo match'), mkItem('sess-b', 20, 'AlphaBetaGamma only here')] }
      }
      if (q.query === 'DeltaThetaOmega') {
        return { items: [mkItem('sess-c', 30, 'DeltaThetaOmega elsewhere')] }
      }
      return { items: [] }
    })
    const ad = createSessionSearchAdapterPre({ sessionSearch: m.service })
    const res = await ad.searchCandidates({ query: 'AlphaBetaGamma DeltaThetaOmega', limit: 10, matchMode: 'auto', timeoutMs: 3000 })
    assert.equal(res.ok, true)
    assert.equal(res.expanded, true)
    const ids = res.items.map(i => i.sessionId)
    assert.deepEqual([...ids].sort(), ['sess-a', 'sess-b', 'sess-c'])
    assert.equal(new Set(ids).size, ids.length, 'deduped by sessionId')
    assert.equal(res.engine, 'official')
  })

  await test('R1 router: match=quote preserves local verbatim behavior (official only candidate supplement)', async () => {
    const sessionsRoot = path.join(tmpRoot, 'r1-sessions')
    const cwd = path.join(tmpRoot, 'r1-ws')
    fs.mkdirSync(cwd, { recursive: true })
    const quote = '凤凰涅槃在2026年冬天的那一天正式落地'
    const events = [
      { type: 'header', id: 's-quote-1', cwd, createdAt: Date.now() },
      { type: 'user/message', seq: 1, time: Date.now(), surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '今天聊一下架构' }] } },
      { type: 'user/message', seq: 2, time: Date.now(), surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: quote + '，用户拍板通过。' }] } },
    ]
    // header must be {type:"session",...} for probeSessionHeader
    events[0] = { type: 'session', version: 4, id: 's-quote-1', cwd, createdAt: Date.now() }
    const dir = path.join(sessionsRoot, 'ws-r1', 's-quote-1')
    fs.mkdirSync(dir, { recursive: true })
    const payload = events.map(e => JSON.stringify(e)).join('\n') + '\n'
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(payload)))

    const off = makeMockService(async () => ({
      items: [{ sessionId: 's-other-official', createdAt: Date.now(), match: { field: 'prompt', seq: 9, time: Date.now(), snippet: '凤凰涅槃 落地的相近话题但非连续原话' } }],
    }))
    const res = await searchSessionUnifiedPre({
      query: quote, cwd, limit: 8, mode: 'auto', match: 'quote', budgetMs: 4000,
      deps: { sessionSearch: off.service, sessionsRoot, sessionQuery: sessionQueryLegacy },
    })
    assert.equal(res.engine, 'local')
    assert.equal(res.results.length, 1, 'local quote exact result count, got ' + JSON.stringify(res.results))
    assert.ok(res.results[0].snippet.includes(quote) || (res.results[0].text || '').includes(quote))
    assert.ok(res.results.every(r => !r.sessionId || r.sessionId === 's-quote-1'), 'official non-verbatim candidate must not pollute quote results')
    assert.equal(res.officialCandidates.length, 1)
  })

  await test('R2 router: local default and auto official-first routing, coverage passthrough', async () => {
    const off = makeMockService(async () => ({
      items: [{ sessionId: 's-official-1', createdAt: 123, match: { field: 'prompt', seq: 77, time: 456, snippet: 'session-transcript.js 导出名变更' } }],
      complete: false, progress: { state: 'indexing' },
    }))
    const rOff = await searchSessionUnifiedPre({ query: 'session-transcript.js', cwd: 'D:\\nonexistent-ws-empty', limit: 8, mode: 'auto', budgetMs: 4000, deps: { sessionSearch: off.service, sessionQuery: sessionQueryLegacy } })
    assert.ok(rOff.results.length >= 1)
    assert.equal(rOff.results[0].engine, 'official')
    assert.equal(rOff.results[0].seq, 77)
    assert.equal(rOff.coverage.complete, false)
    assert.ok(typeof rOff.coverage.note === 'string' && rOff.coverage.note.length > 0)

    const rLocal = await searchSessionUnifiedPre({ query: '随便什么本地词', cwd: path.join(tmpRoot, 'empty-cwd'), mode: 'local', budgetMs: 1000, deps: { sessionsRoot: path.join(tmpRoot, 'no-such-sessions') } })
    assert.equal(rLocal.engine, 'local')
  })

  assert.equal(legacySearchSessionsCalls, 0, 'sessionQuery.searchSessions legacy chain must never be called')
  console.log('PASS legacy sessionQuery.searchSessions call count === 0')
  pass++
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
}
console.log(`\nADAPTER_ROUTER_TEST SUMMARY: PASS=${pass} FAIL=${fail}`)
process.exit(fail > 0 ? 1 : 0)
