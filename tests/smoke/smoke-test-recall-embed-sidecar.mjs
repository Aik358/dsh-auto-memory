#!/usr/bin/env node
/**
 * Host-side test for recall_embed over createPythonSidecarClientPre (m7_wire_pre_v1).
 * Uses node:module.registerHooks to substitute node:child_process.spawn with an
 * in-process fake child (PassThrough stdin/stdout/stderr). No real Python spawned.
 * Run: D:/nodejs/node.exe tests/smoke/smoke-test-recall-embed-sidecar.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLIENT_PATH = path.join(ROOT, 'lib', 'python-sidecar-client.js')

let pass = 0
let fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log("  ok - " + label) }
  else { fail++; console.error("  FAIL - " + label + (extra === undefined ? "" : " << " + String(extra))) }
}
function eq(a, b, label) {
  try { assert.deepEqual(a, b); ok(true, label) }
  catch (e) { ok(false, label, "got=" + JSON.stringify(a) + " want=" + JSON.stringify(b)) }
}
const tick = () => new Promise((r) => setTimeout(r, 25))

const spawnCalls = []
const fakeChildren = []

function makeFakeChild() {
  const ee = new EventEmitter()
  ee.stdin = new PassThrough()
  ee.stdout = new PassThrough()
  ee.stderr = new PassThrough()
  ee.stdin.setEncoding("utf8")
  ee.killed = false
  ee.exitCode = null
  ee.signalCode = null
  ee.stdinLines = []
  let pendingBuf = ""
  ee.stdin.on("data", (chunk) => {
    pendingBuf += chunk
    let idx
    while ((idx = pendingBuf.indexOf("\n")) >= 0) {
      const line = pendingBuf.slice(0, idx)
      pendingBuf = pendingBuf.slice(idx + 1)
      if (line.trim()) ee.stdinLines.push(JSON.parse(line))
    }
  })
  ee.kill = () => {
    if (!ee.killed) {
      ee.killed = true
      ee.signalCode = "SIGTERM"
      queueMicrotask(() => ee.emit("exit", null, "SIGTERM"))
    }
  }
  return ee
}

globalThis[Symbol.for('dam.recallEmbed.mockSpawn')] = (command, args, opts) => {
  const c = makeFakeChild()
  spawnCalls.push({ command, args, opts, child: c })
  fakeChildren.push(c)
  return c
}

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier === "node:child_process" || specifier === "child_process")
        && context.parentURL && context.parentURL.includes("python-sidecar-client.js")) {
      return { url: "mock:dam-recall-embed-cp", shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === "mock:dam-recall-embed-cp") {
      return {
        format: "module",
        source: "export const spawn = (...a) => globalThis[Symbol.for(\"dam.recallEmbed.mockSpawn\")](...a); export default { spawn };",
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})

async function waitFor(cond, ms = 2000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return cond()
}

function makeVector(seed = 1) {
  const v = new Array(1024)
  let norm = 0
  for (let i = 0; i < 1024; i++) { const x = Math.sin(i * 0.01 + seed); v[i] = x; norm += x * x }
  norm = Math.sqrt(norm)
  return v.map((x) => x / norm)
}

let client = null
try {
  console.log("[1] wire layer mapping and direction gates (lib/m7-wire.js)")
  const wire = await import(pathToFileURL(path.join(ROOT, "lib", "m7-wire.js")).href)
  eq(wire.RESPONSE_TYPE_FOR_PRE_V1.recall_embed, "recall_embed_result", "RESPONSE_TYPE_FOR_PRE_V1.recall_embed mapping")
  ok(wire.JS_FRAME_TYPES_PRE_V1.includes("recall_embed"), "JS_FRAME_TYPES_PRE_V1 contains recall_embed")
  ok(wire.PY_FRAME_TYPES_PRE_V1.includes("recall_embed_result"), "PY_FRAME_TYPES_PRE_V1 contains recall_embed_result")
  ok(Object.isFrozen(wire.M7_TRANSPORT_BUDGET_PRE_V1) && wire.M7_TRANSPORT_BUDGET_PRE_V1.maxLineBytes === 256 * 1024,
     "maxLineBytes budget unchanged at 256 KiB (>= 180 KiB requirement)")
  const mk = wire.makeRequestFramePre({
    type: "recall_embed",
    requestId: "req_wire_1",
    workerEpoch: "wk_wire_ep",
    sentAt: 123456,
    payload: { schemaVersion: 1, mode: "passage", items: [{ itemId: "a", chunkId: "c1", text: "你好" }] },
  })
  ok(mk.ok && mk.frame.type === "recall_embed", "makeRequestFramePre accepts recall_embed")
  ok(wire.validateTransportFramePre(mk.frame, { direction: "out" }).ok, "validateTransportFramePre direction=out accepts recall_embed")
  ok(!wire.validateTransportFramePre(mk.frame, { direction: "in" }).ok, "direction=in rejects recall_embed (direction gate intact)")

  console.log("[2] sidecar client recall_embed round-trip with fake child stdio")
  const clientMod = await import(pathToFileURL(CLIENT_PATH).href)
  client = clientMod.createPythonSidecarClientPre({
    command: () => "fake-node",
    scriptPath: () => "fake.py",
    dshHome: "",
    requestTimeoutMs: 3000,
    startupDeadlineMs: 15000,
    breakerFailureThreshold: 50,
  })

  // Negative guard: unknown type still rejected as unsupported-frame (proves recall_embed allowance is specific)
  const unsupported = await client.request("unknown_rpc_type_xyz", {}, { timeoutMs: 300 })
  eq(unsupported.code, "unsupported-frame", "unknown type still returns unsupported-frame")
  eq(spawnCalls.length, 0, "unsupported request does not spawn child")

  const reqPayload = {
    schemaVersion: 1,
    mode: "passage",
    items: [{ itemId: "a", chunkId: "c1", text: "你好" }],
  }
  const p1 = client.request("recall_embed", reqPayload, { timeoutMs: 3000 })
  ok(await waitFor(() => fakeChildren.length === 1 && fakeChildren[0].stdinLines.length >= 1), "request reached fake child stdin")
  const child = fakeChildren[0]
  const sent1 = child.stdinLines.find((f) => f.type === "recall_embed")
  ok(!!sent1, "sent stdin frame type === recall_embed (not unsupported-frame / not rewritten)")
  ok(sent1 && sent1.protocolVersion === "m7_wire_pre_v1" && typeof sent1.requestId === "string" && sent1.requestId.length > 0,
     "sent frame has protocolVersion and requestId")
  ok(sent1 && typeof sent1.workerEpoch === "string" && sent1.workerEpoch.length > 0 && typeof sent1.frameId === "string" && sent1.frameId.length > 0,
     "sent frame has workerEpoch and frameId")
  eq(sent1 && sent1.payload, reqPayload, "sent payload forwarded verbatim")
  eq(spawnCalls[0] && spawnCalls[0].command, "fake-node", "spawn invoked with configured command fake-node")
  ok(spawnCalls[0] && Array.isArray(spawnCalls[0].args) && spawnCalls[0].args[0].endsWith("fake.py"), "spawn args[0] is fake.py scriptPath")

  // Negative guard: wrong response type for recall_embed request must be dropped as typeMismatch
  child.stdout.write(Buffer.from(JSON.stringify({
    protocolVersion: "m7_wire_pre_v1",
    frameId: "f_wrong_type",
    requestId: sent1.requestId,
    workerEpoch: sent1.workerEpoch,
    type: "health_result",
    payload: { ok: true },
    sentAt: Date.now(),
  }) + "\n", "utf8"))
  await tick()
  eq(client._statsForTest.dropped.typeMismatch, 1, "mismatched response type dropped by expectedType gate")

  // Negative guard: wrong workerEpoch frame must be dropped as staleEpoch
  const vec1 = makeVector(3)
  child.stdout.write(Buffer.from(JSON.stringify({
    protocolVersion: "m7_wire_pre_v1",
    frameId: "f_stale_epoch",
    requestId: sent1.requestId,
    workerEpoch: "wk_pre_WRONG_EPOCH",
    type: "recall_embed_result",
    payload: { ok: true, schemaVersion: 1, items: [{ itemId: "a", chunkId: "c1", vector: makeVector(99) }] },
    sentAt: Date.now(),
  }) + "\n", "utf8"))
  await tick()
  eq(client._statsForTest.dropped.staleEpoch, 1, "wrong-epoch recall_embed_result dropped by fail-closed epoch gate")

  // Valid recall_embed_result response
  const goodPayload = {
    ok: true, schemaVersion: 1, requestId: "biz-host-1",
    provider: "bge-m3-onnx-int8-pre-v1", modelId: "bge-m3-onnx-int8-pre-v1",
    dimension: 1024, dtype: "float32", normalization: "l2", mode: "passage",
    items: [{ itemId: "a", chunkId: "c1", vector: vec1 }],
    errors: [], elapsedMs: 12,
  }
  child.stdout.write(Buffer.from(JSON.stringify({
    protocolVersion: "m7_wire_pre_v1",
    frameId: "f_resp_" + sent1.requestId,
    requestId: sent1.requestId,
    workerEpoch: sent1.workerEpoch,
    type: "recall_embed_result",
    payload: goodPayload,
    sentAt: sent1.sentAt,
  }) + "\n", "utf8"))
  const r1 = await p1
  ok(r1.ok !== false && r1.code !== "unsupported-frame", "client.request(recall_embed) resolves without unsupported-frame", JSON.stringify(r1))
  eq(r1.ok, true, "client.request resolves { ok: true }")
  eq(r1.frame && r1.frame.type, "recall_embed_result", "resolved frame.type === recall_embed_result")
  eq(r1.frame && r1.frame.payload && r1.frame.payload.ok, true, "resolved frame.payload.ok === true")
  eq(r1.frame && r1.frame.payload && r1.frame.payload.items[0].itemId, "a", "resolved vector itemId preserved")
  eq(r1.frame && r1.frame.payload && r1.frame.payload.items[0].vector.length, 1024, "resolved vector length === 1024")
  eq(r1.frame && r1.frame.payload && r1.frame.payload.items[0].vector, vec1, "resolved vector values exact match")

  console.log("[3] business ok:false response resolves cleanly (not timeout / not worker-error)")
  const p2 = client.request("recall_embed", {
    schemaVersion: 1, mode: "query",
    items: [{ itemId: "q1", chunkId: "c1", text: "x" }, { itemId: "q2", chunkId: "c2", text: "y" }],
  }, { timeoutMs: 3000 })
  ok(await waitFor(() => child.stdinLines.filter((f) => f.type === "recall_embed").length >= 2), "second recall_embed written to stdin")
  const sent2 = child.stdinLines.filter((f) => f.type === "recall_embed")[1]
  child.stdout.write(Buffer.from(JSON.stringify({
    protocolVersion: "m7_wire_pre_v1",
    frameId: "f_resp2",
    requestId: sent2.requestId,
    workerEpoch: sent2.workerEpoch,
    type: "recall_embed_result",
    payload: { ok: false, schemaVersion: 1, requestId: "biz-2", errorCode: "batch-too-large", errors: [], items: [] },
    sentAt: sent2.sentAt,
  }) + "\n", "utf8"))
  const r2 = await p2
  eq(r2.ok, true, "transport ok:true for business failure frame (type matches recall_embed_result)")
  eq(r2.frame && r2.frame.payload && r2.frame.payload.ok, false, "business payload.ok === false preserved")
  eq(r2.frame && r2.frame.payload && r2.frame.payload.errorCode, "batch-too-large", "business errorCode=batch-too-large preserved")

  console.log("[4] large payload (8 x 1800 CJK chars, ~43 KiB UTF-8) fits 256 KiB line budget")
  const bigItems = Array.from({ length: 8 }, (_, i) => ({ itemId: "it-" + i, chunkId: "ck-" + i, text: "汉".repeat(1800) }))
  const p3 = client.request("recall_embed", { schemaVersion: 1, mode: "passage", items: bigItems }, { timeoutMs: 3000 })
  ok(await waitFor(() => child.stdinLines.filter((f) => f.type === "recall_embed").length >= 3), "large recall_embed written to stdin")
  const sent3 = child.stdinLines.filter((f) => f.type === "recall_embed")[2]
  ok(Buffer.byteLength(JSON.stringify(sent3) + "\n", "utf8") > 30 * 1024, "large request frame > 30 KiB")
  child.stdout.write(Buffer.from(JSON.stringify({
    protocolVersion: "m7_wire_pre_v1",
    frameId: "f_resp3",
    requestId: sent3.requestId,
    workerEpoch: sent3.workerEpoch,
    type: "recall_embed_result",
    payload: { ok: true, schemaVersion: 1, mode: "passage", items: bigItems.map((it) => ({ itemId: it.itemId, chunkId: it.chunkId, vector: makeVector(1) })), errors: [], elapsedMs: 30 },
    sentAt: sent3.sentAt,
  }) + "\n", "utf8"))
  const r3 = await p3
  eq(r3.ok, true, "large request resolved ok:true")
  eq(r3.frame && r3.frame.payload.items.length, 8, "large response returns 8 vectors")

  console.log("[5] cleanup and timer disposal")
} finally {
  if (client) client.dispose("test-done")
  hook.deregister()
}
await tick()
const finalClient = client
ok(finalClient.debugView().pending === 0, "no pending requests after dispose")
ok(finalClient.debugView().startup.armed === false, "startup deadline timer cleared after dispose")
for (const c of fakeChildren) ok(c.killed === true, "fake child killed on dispose (no leaked child)")

console.log("SUMMARY PASS=" + pass + " FAIL=" + fail)
if (fail > 0) process.exit(1)
