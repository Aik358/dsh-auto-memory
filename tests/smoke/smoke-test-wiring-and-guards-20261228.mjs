#!/usr/bin/env node
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { zstdCompressSync } from "node:zlib"

const runRoot = path.resolve("D:/mv2-research-output/tmp/wiring-and-guards-" + process.pid + "-" + Date.now())
const dshHome = path.join(runRoot, "dsh-home")
const tempRoot = path.join(runRoot, "tmp")
const workspace = path.join(runRoot, "workspace")
const sessionsRoot = path.join(dshHome, "sessions")
for (const dir of [runRoot, dshHome, tempRoot, workspace, sessionsRoot]) fs.mkdirSync(dir, { recursive: true })
process.env.DSH_HOME = dshHome
process.env.TEMP = tempRoot
process.env.TMP = tempRoot
process.env.TMPDIR = tempRoot
process.env.USERPROFILE = dshHome
process.env.HOME = dshHome
process.env.DAM_EXPOSE_TEST_ENGINE = "1"

const newline = String.fromCharCode(10)
const registeredTools = []
const disposers = []
let pass = 0
let fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log("PASS " + name) }
  catch (err) { fail++; console.error("FAIL " + name + " -> " + String((err && err.stack) || err)) }
}
function writeSession(sessionId, headerExtra, text, seq) {
  const dir = path.join(sessionsRoot, "workspace-a", sessionId)
  fs.mkdirSync(dir, { recursive: true })
  const header = Object.assign({ type: "session", version: 4, id: sessionId, cwd: workspace, createdAt: Date.now() }, headerExtra || {})
  const event = { type: "user/message", seq: seq || 10, time: Date.now(), surfaceOp: "append", data: { source: { kind: "user" }, content: [{ type: "text", text }] } }
  const file = path.join(dir, "session.v4.jsonl.zstd")
  const payload = [JSON.stringify(header), JSON.stringify(event), ""].join(newline)
  fs.writeFileSync(file, zstdCompressSync(Buffer.from(payload, "utf8")))
  return file
}
function makeSearchService(calls) {
  return {
    capabilities() { return { enabled: true, indexedFields: ["prompt", "response"], maxLimit: 100 } },
    async *stream(query, options) {
      calls.push({ query, options })
      const count = Math.max(1, Number(query.limit) || 1)
      const items = Array.from({ length: count }, (_, i) => ({ sessionId: "official-candidate-" + i, cwd: workspace, createdAt: Date.now(), match: { field: "prompt", seq: i + 1, time: Date.now(), snippet: "官方候选未经原句核验 " + i } }))
      yield { type: "matches", items }
      yield { type: "done", hasMore: false, complete: true }
    },
  }
}

const oldFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
let engine = null
let sessionTranscript = null
let timelineBackend = null
let originResolver = null
let personDescriptors = null
try {
  const index = await import("../../lib/index.js")
  sessionTranscript = await import("../../lib/session-transcript.js")
  timelineBackend = await import("../../lib/timeline-backend.js")
  originResolver = await import("../../lib/recall/origin-resolver.js")
  const personModule = await import("../../lib/recall-sources/person.js")
  personDescriptors = personModule.buildPersonSourceDescriptors()
  index.apply({
    get: () => undefined,
    on: () => () => {},
    effect(fn) { disposers.push(fn); return () => {} },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    tools: { register(tool) { registeredTools.push(tool); return () => {} }, get: (name) => registeredTools.find(t => t.name === name) },
    webServer: { register: () => () => {} },
  }, {})
  engine = globalThis.__damTestEngineInstance
  assert.ok(engine, "apply exposes the real MemoryEngine in this isolated child")
  engine.configLoaded = true
  engine.config.ws = workspace
  engine.config.sessionSearchMode = "auto"
  engine.config.sessionSearchOfficialLimit = 3
  engine.config.sessionSearchTimeoutMs = 1200
  const searchCalls = []
  engine._sessionSearchSvc = makeSearchService(searchCalls)
  const agent = { session: { id: "wire-root", header: { cwd: workspace } } }

  await test("R1 official limit uses config only when user omitted limit; explicit limit wins", async () => {
    searchCalls.length = 0
    await engine.recall("session-transcript.js", undefined, agent, "sessions", { workspaceScope: "current" })
    assert.equal(searchCalls.length, 1)
    assert.equal(searchCalls[0].query.limit, 3, "default user limit must not mask sessionSearchOfficialLimit")
    searchCalls.length = 0
    await engine.recall("session-transcript.js", 2, agent, "sessions", { workspaceScope: "current" })
    assert.equal(searchCalls.length, 1)
    assert.equal(searchCalls[0].query.limit, 2, "explicit user limit takes precedence")
  })

  const quote = "凤凰涅槃在2026年冬天的那一天正式落地"
  const searchAnchor = "按需反查功能样本锚点"
  writeSession("sess-quote-wire", {}, "今天聊架构。" + quote + "，用户拍板通过。", 20)
  await test("R2 auto match=quote routes through official candidates but returns only exact local quote hits", async () => {
    searchCalls.length = 0
    const out = await engine.recall(quote, undefined, agent, "sessions", { match: "quote", workspaceScope: "current" })
    assert.equal(searchCalls.length, 1, "auto quote must consult official candidate router")
    assert.ok(out.includes(quote), "verified contiguous local quote is returned")
    assert.ok(!out.includes("官方候选未经原句核验"), "unverified official candidates must not leak into quote output")
  })
  await test("R3 local quote mode keeps the old direct behavior and does not call official service", async () => {
    engine.config.sessionSearchMode = "local"
    searchCalls.length = 0
    const out = await engine.recall(quote, undefined, agent, "sessions", { match: "quote", workspaceScope: "current" })
    assert.ok(out.includes(quote))
    assert.equal(searchCalls.length, 0)
    engine.config.sessionSearchMode = "auto"
  })


  writeSession("sess-on-demand-wire", {}, "原始会话包含锚点 " + searchAnchor, 30)
  const evidenceEvent = { id: "evt_wire002", name: "evidence gate", checkpoints: [{ at: Date.now(), kind: "progress", text: searchAnchor }] }
  const evidencePa = { ws: workspace, projectDir: workspace, handoffDir: path.join(workspace, "handoff") }
  const qFor = (op) => { const q = new URLSearchParams({ view: "timeline-v1", op, eventId: evidenceEvent.id }); q.set("related", "1"); return q }
  const requestEvidence = (op, config) => timelineBackend.handleTimelineViewRequestPre({ q: qFor(op), endpoint: "event-detail", pa: evidencePa, sid: "wire-root", engine: { config }, readStore: async () => ({ events: [evidenceEvent] }) })
  await test("R4 verify is direct-only by default, on-demand enables reverse candidates, explicit search remains separate", async () => {
    const directSearch = await sessionTranscript.searchSessionTranscript({ query: searchAnchor, currentCwd: workspace, workspaceScope: "current", sessionsRoot, limit: 5, budgetMs: 3000 })
    assert.ok((directSearch.hits || []).some(x => String(x.snippet || x.excerpt || x.text || "").includes(searchAnchor)), "candidate fixture must be searchable: " + JSON.stringify(directSearch.coverage))
    const safeVerify = await requestEvidence("verify", { sessionOriginResolveOnDemand: false, sessionOriginAllowRelatedSearch: true })
    assert.equal(safeVerify.body.grade, "D", "related=1 must not bypass disabled on-demand verification")
    const onDemandVerify = await requestEvidence("verify", { sessionOriginResolveOnDemand: true, sessionOriginAllowRelatedSearch: false })
    assert.equal(onDemandVerify.body.grade, "C", "enabled on-demand verify should surface candidate evidence: " + JSON.stringify(onDemandVerify.body).slice(0, 800))
    assert.ok(Array.isArray(onDemandVerify.body.hits) && onDemandVerify.body.hits.length > 0, "verified config must return a candidate hit key")
    const explicitSearch = await requestEvidence("search", { sessionOriginResolveOnDemand: false, sessionOriginAllowRelatedSearch: true })
    assert.equal(explicitSearch.body.grade, "C", "explicit candidate search uses its own setting")
  })
  await test("R5 existing origin verification remains available while related search is disabled", async () => {
    let relatedCalls = 0
    const origin = { version: 1, sessionId: "sess-direct-origin", seqs: [41], turn: 1, sourceHash: "sha256:" + "a".repeat(64) }
    const exactWindow = { partial: false, requestedSeqsFound: [41], missingSeqs: [], messages: [{ seq: 41, text: "direct verified original", truncated: false, legacyUser: false, sourceKind: "user" }] }
    const resolved = await originResolver.resolveCheckpointEvidencePre({
      event: { id: "evt_direct_origin" }, cp: { text: "direct verified original", origin }, workspaceCwd: workspace,
      deps: { readWindowFn: async () => ({ window: exactWindow, originVerified: true }), hashCheckFn: () => true, searchCandidatesFn: async () => { relatedCalls++; return [] } },
      options: { allowRelatedSearch: false },
    })
    assert.equal(resolved.level, "A")
    assert.equal(relatedCalls, 0)
  })

  const cursorQuery = "分页过滤守卫样本"
  const validIds = ["real-no-meta-a", "real-depth-zero", "real-no-meta-b", "real-zero-string", "real-no-meta-c"]
  for (const [i, id] of validIds.entries()) {
    const extra = id === "real-depth-zero" ? { delegationDepth: 0 } : (id === "real-zero-string" ? { delegationDepth: "0" } : {})
    const file = writeSession(id, extra, cursorQuery + " " + id, 100 + i)
    const future = new Date(Date.now() + (i + 1) * 2000)
    fs.utimesSync(file, future, future)
  }
  writeSession("subagent-origin", { origin: "subagent" }, cursorQuery + " subagent-origin", 200)
  writeSession("subagent-depth", { delegationDepth: "2" }, cursorQuery + " subagent-depth", 201)
  await test("R6 local streaming excludes subagents, keeps zero/unknown metadata and cursor pages all real sessions", async () => {
    const search = (cursor) => sessionTranscript.searchSessionTranscript({ query: cursorQuery, match: "quote", currentCwd: workspace, workspaceScope: "current", sessionsRoot, limit: 1, budgetMs: 4000, ...(cursor ? { cursor } : {}) })
    const ids = []
    let page = await search("")
    assert.equal(page.coverage.filesTotal, validIds.length + 2, "filtered target set excludes two known subagents while counting earlier eligible fixtures")
    let pageCount = 0
    while (true) {
      const hits = Array.isArray(page.hits) ? page.hits : (page.results || [])
      ids.push(...hits.map(hit => hit.sessionId))
      const cursor = page.coverage && page.coverage.cursor
      if (!cursor) break
      pageCount++
      assert.ok(pageCount <= 8, "cursor must advance without loops")
      page = await search(cursor)
    }
    assert.equal(new Set(ids).size, ids.length, "cursor does not repeat real sessions")
    assert.deepEqual(ids.slice().sort(), validIds.slice().sort(), "all five legal sessions must be found: " + JSON.stringify({ ids, firstCoverage: page.coverage, pageCount }).slice(0, 1000))
    assert.ok(!ids.includes("subagent-origin") && !ids.includes("subagent-depth"))
  })

  await test("R7 person-source soft-cap reports incomplete before loading and preserves smaller source items", async () => {
    const personSource = personDescriptors.find(x => x.sourceId === "S-PERSON")
    const experienceSource = personDescriptors.find(x => x.sourceId === "S-EXPERIENCE")
    const sourceHome = path.join(runRoot, "person-home")
    const sourceWs = path.join(runRoot, "person-workspace")
    const sourceHandoff = path.join(sourceWs, "handoff")
    const globalStore = path.join(sourceHome, "memory", "person", "event-store.json")
    fs.mkdirSync(path.dirname(globalStore), { recursive: true })
    fs.writeFileSync(globalStore, "{}", "utf8")
    fs.truncateSync(globalStore, 64 * 1024 * 1024 + 1)
    fs.mkdirSync(sourceHandoff, { recursive: true })
    const smallEvent = { id: "evt_small_source", name: "small source", updatedAt: Date.now(), userPercept: [{ stage: "accepted", kind: "preference", text: "small person item survives over-cap" }], sharedGround: [{ claim: "small experience item survives over-cap" }], outcome: "small source complete" }
    fs.writeFileSync(path.join(sourceHandoff, "event-store.json"), JSON.stringify({ events: [smallEvent] }), "utf8")
    const sourceCtx = { dshHome: sourceHome, userDir: path.join(sourceHome, "memory"), projectDir: sourceWs, handoffDir: sourceHandoff, workspaceCwd: sourceWs }
    const personResult = await personSource.readCatalog(sourceCtx)
    assert.equal(personResult.complete, false)
    assert.equal(personResult.reason, "person-source-over-soft-cap")
    assert.ok(personResult.items.some(item => item.displayText.includes("small person item survives over-cap")))
    const experienceResult = await experienceSource.readCatalog(sourceCtx)
    assert.equal(experienceResult.complete, true, "small workspace event source remains independently complete")
    assert.ok(experienceResult.items.some(item => item.displayText.includes("small source complete")))
    const hugeWorkspace = path.join(runRoot, "huge-experience-workspace")
    const hugeHandoff = path.join(hugeWorkspace, "handoff")
    const hugeStore = path.join(hugeHandoff, "event-store.json")
    fs.mkdirSync(hugeHandoff, { recursive: true })
    fs.writeFileSync(hugeStore, "{}", "utf8")
    fs.truncateSync(hugeStore, 64 * 1024 * 1024 + 1)
    const hugeExperience = await experienceSource.readCatalog({ dshHome: sourceHome, projectDir: hugeWorkspace, handoffDir: hugeHandoff, workspaceCwd: hugeWorkspace })
    assert.equal(hugeExperience.complete, false)
    assert.equal(hugeExperience.reason, "person-source-over-soft-cap")
  })
} finally {
  for (const dispose of disposers.reverse()) { try { await dispose() } catch (_) {} }
  globalThis.fetch = oldFetch
  try { fs.rmSync(runRoot, { recursive: true, force: true }) } catch (_) {}
}
console.log("SUMMARY PASS=" + pass + " FAIL=" + fail)
if (fail > 0) process.exitCode = 1
