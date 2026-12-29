#!/usr/bin/env node
/**
 * smoke-test-c3-lifecycle-and-pools-fix.mjs
 * Regression guards for C3 fallback-to-C2 and Reinforce-zero-evidence root causes (2026-12-25 live findings).
 * Every assertion executes real functions / real worker processes and checks return values + negative paths.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const PY_CANDIDATES = [
  path.join(REPO, 'python', 'bench', '.venv', 'Scripts', 'python.exe'),
  process.env.PYTHON || 'python',
]
const PY = PY_CANDIDATES.find(p => p === 'python' || fs.existsSync(p))

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (e) { fail++; console.error('FAIL ' + name + '\n' + (e && e.stack ? e.stack : String(e))) }
}

const { sendIndexSyncPlanPre, buildIndexSyncPlansPre } = await import(pathToFileURL(path.join(REPO, 'lib', 'index-sync.js')).href)
const { createIndexSyncHostPre } = await import(pathToFileURL(path.join(REPO, 'lib', 'm7-index-sync-host.js')).href)
const { createRecallEmbedder } = await import(pathToFileURL(path.join(REPO, 'lib', 'recall-embedder.js')).href)
const { createRecallReinforceBridge } = await import(pathToFileURL(path.join(REPO, 'lib', 'recall-reinforce-bridge.js')).href)
const { createPythonSidecarClientPre } = await import(pathToFileURL(path.join(REPO, 'lib', 'python-sidecar-client.js')).href)
const { createReinforceStore } = await import(pathToFileURL(path.join(REPO, 'lib', 'reinforce-v2', 'store.js')).href)
const { reinforceScopeRefOf } = await import(pathToFileURL(path.join(REPO, 'lib', 'recall-unified.js')).href)

async function spawnHashWorker(home) {
  const cfgPath = path.join(home, 'embed-hash.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ provider: 'hash-pre-v1', dimension: 64 }))
  const workerPath = path.join(REPO, 'python', 'worker_semantic_v1.py')
  const proc = spawn(PY, ['-B', workerPath, '--expect-epoch', 'ep_test_c3', '--dsh-home', home], {
    env: { ...process.env, DSH_M7_EMBEDDING_CONFIG: cfgPath, PYTHONIOENCODING: 'utf-8' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buf = ''
  let stderrBuf = ''
  const pending = new Map()
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 1)
      if (!line.trim()) continue
      try {
        const fr = JSON.parse(line)
        if (fr.requestId && pending.has(fr.requestId)) { const r = pending.get(fr.requestId); pending.delete(fr.requestId); r(fr) }
      } catch {}
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (c) => { stderrBuf += c; if (stderrBuf.length > 200000) stderrBuf = stderrBuf.slice(-100000) })
  let seq = 0
  const send = (type, payload, fixedRequestId = '') => new Promise((resolve, reject) => {
    const requestId = fixedRequestId || ('req_t_' + (++seq))
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('timeout waiting ' + type)) }, 15000)
    pending.set(requestId, (fr) => { clearTimeout(timer); resolve(fr) })
    proc.stdin.write(JSON.stringify({ protocolVersion: 'm7_wire_pre_v1', frameId: 'frm_' + (++seq) + Math.random().toString(36).slice(2, 6), requestId, workerEpoch: 'ep_test_c3', type, payload, sentAt: Date.now() }) + '\n')
  })
  const close = () => new Promise((r) => { proc.once('exit', r); try { proc.kill() } catch {} setTimeout(r, 2000) })
  return { proc, send, close, stderr: () => stderrBuf }
}

function planFor(miv, wsDir, extraRec = false) {
  const records = [1, 2, 3, 4, 5].map(i => ({
    memoryId: 'mem_' + String(i).padStart(32, '0'),
    anchorId: 'anc_' + i, scope: 'Workspace', workspaceRef: '',
    sourceRef: 'workspace:MEMORY.md', sourceEpoch: 'e1', sourceVersion: 1,
    fileDigest: 'c'.repeat(64), recordDigest: String(i).repeat(64),
    heading: 'h' + i, text: 'reusable record body number ' + i + ' for cross restart reuse check',
    chunkId: 'chk_pre_' + i, chunkOrdinal: 0, chunkCount: 1,
  }))
  if (extraRec) records.push({ ...records[0], memoryId: 'mem_' + 'f'.repeat(32), recordDigest: 'e'.repeat(64), text: 'newly appended record body' })
  const snapshot = {
    memoryIndexVersion: miv,
    sources: [{ scope: 'Workspace', sourceRef: 'workspace:MEMORY.md', sourceEpoch: 'e1', sourceVersion: 1, fileDigest: 'c'.repeat(64) }],
    records,
  }
  const b = buildIndexSyncPlansPre({ snapshot, workspaceKey: wsDir })
  assert.equal(b.ok, true, 'plan build ok: ' + b.reason)
  return b.plans[0]
}

await test('C3F-1 cancel 立即释放 active_sync 槽，不同 key 无需等 150s 即可同步；未 cancel 时跨 key 仍严格互斥', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'c3f1-'))
  try {
    const w = await spawnHashWorker(home)
    try {
      const pa = planFor('idx_pre_' + '1'.repeat(32), 'D:/ws-c3f-a')
      const pb = planFor('idx_pre_' + '2'.repeat(32), 'D:/ws-c3f-b')
      const bA = await w.send('index_sync_begin', pa.begin, 'req_begin_A_cancel')
      assert.equal(bA.payload.accepted, true)
      const bBBlocked = await w.send('index_sync_begin', pb.begin)
      assert.equal(bBBlocked.payload.accepted, false)
      assert.equal(bBBlocked.payload.reason, 'sync-in-progress')
      // Cancel referencing unrelated requestId must NOT clear active_sync (negative gate)
      w.proc.stdin.write(JSON.stringify({ protocolVersion: 'm7_wire_pre_v1', frameId: 'frm_ntf_u', requestId: 'ntf_u1', workerEpoch: 'ep_test_c3', type: 'cancel', payload: { requestId: 'req_some_other_tool' }, sentAt: Date.now() }) + '\n')
      await w.send('health', {})
      const bBStillBlocked = await w.send('index_sync_begin', pb.begin)
      assert.equal(bBStillBlocked.payload.reason, 'sync-in-progress', '取消无关请求不得释放同步槽')
      w.proc.stdin.write(JSON.stringify({ protocolVersion: 'm7_wire_pre_v1', frameId: 'frm_ntf_m', requestId: 'ntf_m1', workerEpoch: 'ep_test_c3', type: 'cancel', payload: { requestId: 'req_begin_A_cancel' }, sentAt: Date.now() }) + '\n')
      await w.send('health', {})
      const bBAfter = await w.send('index_sync_begin', pb.begin)
      assert.equal(bBAfter.payload.accepted, true, '取消本同步帧后应立即释放槽位: ' + JSON.stringify(bBAfter.payload))
    } finally { await w.close() }
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

await test('C3F-2 跨进程重启向量增量复用：miv 变化但 chunkId 不变 ⇒ 复用 5 块只建 1 新块', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'c3f2-'))
  try {
    const wsA = 'D:/ws-c3f2-a', wsB = 'D:/ws-c3f2-b'
    const runPlan = async (w, plan) => sendIndexSyncPlanPre({ request: (t, p) => w.send(t, p).then(f => ({ ok: true, frame: f })) }, plan, { timeoutMs: 20000 })
    const w1 = await spawnHashWorker(home)
    try {
      const rA = await runPlan(w1, planFor('idx_pre_' + 'a'.repeat(32), wsA, false))
      assert.equal(rA.ok, true, JSON.stringify(rA))
      const rB = await runPlan(w1, planFor('idx_pre_' + 'b'.repeat(32), wsB, false))
      assert.equal(rB.ok, true)
    } finally { await w1.close() }
    const w2 = await spawnHashWorker(home)
    try {
      const rA2 = await runPlan(w2, planFor('idx_pre_' + 'c'.repeat(32), wsA, true))
      assert.equal(rA2.ok, true, JSON.stringify(rA2))
      await w2.send('health', {})
      const err = w2.stderr()
      assert.ok(/incremental-reuse: scope=Workspace built=1 reused=5/.test(err), '重启后应复用 5 块只建 1 块，stderr=' + err.slice(-800))
    } finally { await w2.close() }
    // Layer-isolated single-mutant probe: _reuse_index must not drop identity-matching vectors merely because entry.stale===true
    const { spawnSync: spSync } = await import('node:child_process')
    const pyCode = [
      "import sys, json",
      "sys.path.insert(0, " + JSON.stringify(path.join(REPO, 'python')) + ")",
      "import worker_semantic_v1 as W",
      "w = W.SemanticWorker('ep_iso', " + JSON.stringify(home.split(path.sep).join('/')) + ", {'provider': 'hash-pre-v1', 'dimension': 64})",
      "ws, scope = 'D:/iso-ws', 'Workspace'",
      "ident = W.emb.identity_block('hash-pre-v1', w.embedding_config)",
      "w.vectors[(ws, scope)] = {'identity': ident, 'memoryIndexVersion': 'idx_pre_old', 'chunks': [{'chunkId': 'chk_pre_abc'}], 'vectors': [[1.0]+[0.0]*63], 'stale': True}",
      "idx = w._reuse_index(ws, scope)",
      "print(json.dumps({'has': ('chk_pre_abc' in idx)}))",
    ].join('\n')
    const rIso = spSync(PY, ['-B', '-c', pyCode], { encoding: 'utf8', timeout: 30000 })
    assert.equal(rIso.status, 0, 'iso probe stderr: ' + rIso.stderr)
    const jIso = JSON.parse(rIso.stdout.trim())
    assert.equal(jIso.has, true, '_reuse_index 不得仅因 entry.stale(miv 变化) 而丢弃 identity 一致的向量')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

await test('C3F-3 worker handle_recall_embed 超长隔离：8 块含 1 超长只跳过该 1 块；单条超长仍严格拒 item-too-long', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'c3f3-'))
  try {
    const pyScript = [
      "import json, sys, os",
      "sys.path.insert(0, " + JSON.stringify(path.join(REPO, 'python')) + ")",
      "import worker_semantic_v1 as W",
      "home = " + JSON.stringify(home.replace(/\\/g, '/')),
      "w = W.SemanticWorker('ep1', home, {'provider': 'hash-pre-v1', 'dimension': 1024})",
      "class Tok:",
      "    def __call__(self, text, add_special_tokens=False): return {'input_ids': [1] * len(text)}",
      "class Emb1024:",
      "    tokenizer = Tok()",
      "    def encode_texts(self, ts): return [[1.0] + [0.0] * 1023 for _ in ts]",
      "    def encode_query(self, t): return [1.0] + [0.0] * 1023",
      "w.embedder = Emb1024()",
      "items = [{'itemId': 'it'+str(i), 'chunkId': 'ck'+str(i), 'text': ('长'*520 if i==3 else ('正常短文本 '+str(i)))} for i in range(8)]",
      "req1 = {'protocolVersion': 'm7_wire_pre_v1', 'frameId': 'f1', 'requestId': 'req1', 'workerEpoch': 'ep1', 'type': 'recall_embed', 'payload': {'schemaVersion': 1, 'requestId': 'r1', 'mode': 'passage', 'items': items}, 'sentAt': 1}",
      "out1 = w.handle_recall_embed(req1)[0]['payload']",
      "req2 = dict(req1, requestId='req2', payload={'schemaVersion': 1, 'requestId': 'r2', 'mode': 'passage', 'items': [items[3]]})",
      "out2 = w.handle_recall_embed(req2)[0]['payload']",
      "print(json.dumps({'out1': out1, 'out2': out2}))",
    ].join('\n')
    const { spawnSync } = await import('node:child_process')
    const r = spawnSync(PY, ['-B', '-c', pyScript], { encoding: 'utf8', timeout: 30000 })
    assert.equal(r.status, 0, 'python stderr: ' + r.stderr)
    const j = JSON.parse(r.stdout.trim())
    assert.equal(j.out1.ok, true)
    assert.equal(j.out1.items.length, 7, '7 个合法块必须成功返回向量，不被 1 个超长块毒丸')
    assert.equal(j.out1.errors.length, 1)
    assert.equal(j.out1.errors[0].chunkId, 'ck3')
    assert.equal(j.out2.ok, false)
    assert.equal(j.out2.errorCode, 'item-too-long')
    assert.equal(j.out2.items.length, 0)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

await test('C3F-4 JS sendIndexSyncPlanPre 对 sync-in-progress 有界退避重试', async () => {
  const fullPlan = planFor('idx_pre_' + '9'.repeat(32), 'D:/ws-retry')
  let calls = 0
  const flakyClient = {
    async request(type) {
      if (type === 'index_sync_begin') {
        calls++
        if (calls < 3) return { ok: true, frame: { payload: { accepted: false, phase: 'begin', reason: 'sync-in-progress' } } }
      }
      return { ok: true, frame: { payload: { accepted: true, phase: type.replace('index_sync_', '') } } }
    },
  }
  const okRes = await sendIndexSyncPlanPre(flakyClient, fullPlan, { syncInProgressRetries: 3, syncInProgressDelayMs: 20 })
  assert.equal(okRes.ok, true)
  assert.equal(calls, 3)
  calls = 0
  const failRes = await sendIndexSyncPlanPre(flakyClient, fullPlan, { syncInProgressRetries: 0 })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.reason, 'sync-in-progress')
})

await test('C3F-5 createIndexSyncHostPre 跨工作区并发 ensureIndexReady 严格串行，不并发撞 begin', async () => {
  let active = 0, maxActive = 0
  const fakeClient = {
    currentEpoch: () => 'ep_serial',
    async request(type) {
      if (type === 'index_sync_begin') {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(r => setTimeout(r, 30))
        active--
      }
      return { ok: true, frame: { payload: { accepted: true, phase: type.replace('index_sync_', '') } } }
    },
  }
  const engine = { config: { associativeMemoryEnabled: true, contextBridgeEnabled: true, pythonBackendEnabled: true, contextSinkMode: 'python' }, _pythonSidecar: fakeClient }
  const host = createIndexSyncHostPre({ engine })
  const mkSnap = (seed) => ({
    memoryIndexVersion: 'idx_pre_' + seed.repeat(32),
    sources: [{ scope: 'Workspace', sourceRef: 'workspace:a.md', sourceEpoch: 'e1', sourceVersion: 1, fileDigest: 'd'.repeat(64) }],
    records: [{ memoryId: 'mem_' + seed.repeat(32), anchorId: 'anc_' + seed.repeat(24), scope: 'Workspace', sourceRef: 'workspace:a.md', sourceEpoch: 'e1', sourceVersion: 1, fileDigest: 'd'.repeat(64), recordDigest: 'e'.repeat(64), heading: 'h', text: 'hello world' }],
  })
  const [r1, r2] = await Promise.all([
    host.ensureWorkspaceIndexReady(mkSnap('1'), { workspaceKey: 'D:/ws-one' }),
    host.ensureWorkspaceIndexReady(mkSnap('2'), { workspaceKey: 'D:/ws-two' }),
  ])
  assert.equal(r1.every(x => x.ready), true)
  assert.equal(r2.every(x => x.ready), true)
  assert.equal(maxActive, 1, '同一 worker 上并发 begin 串行执行，maxActive 必须为 1')
})

await test('C3F-6 createRecallEmbedder 对 worker errors[] 报告的超长块做部分救回，普通错误仍整批失败', async () => {
  const vec = Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))
  const emb = createRecallEmbedder({
    pythonSidecar: {
      async request(t, p) {
        return { ok: true, frame: { payload: { ok: true, dimension: 1024, items: p.items.filter(x => x.chunkId !== 'bad').map(x => ({ itemId: x.itemId, chunkId: x.chunkId, vector: vec })), errors: p.items.filter(x => x.chunkId === 'bad').map(x => ({ itemId: x.itemId, chunkId: x.chunkId, error: 'item-too-long' })) } } }
      },
    },
  })
  const rows = Array.from({ length: 8 }, (_, i) => ({ itemId: 'i' + i, chunkId: i === 2 ? 'bad' : 'c' + i, text: 't' + i }))
  const res = await emb.embedPassages('c3', rows)
  assert.equal(res.ok, true)
  assert.equal(res.results.length, 7)
  assert.ok(!res.results.some(r => r.chunkId === 'bad'))
  const embBad = createRecallEmbedder({ pythonSidecar: { async request() { return { ok: false, code: 'item-invalid' } } } })
  const resBad = await embBad.embedPassages('c3', rows)
  assert.equal(resBad.ok, false)
  assert.equal(resBad.code, 'item-invalid')
})

await test('C3F-7 看门狗：context_push 连续超时绝不误杀 worker，health 连续超时仍按阈值收尸', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c3f7-'))
  try {
    const script = path.join(dir, 'silent-worker.mjs')
    fs.writeFileSync(script, [
      'let gotHealth = false',
      'process.stdin.setEncoding("utf8")',
      'let b=""',
      'process.stdin.on("data", c => { b += c; let i; while((i=b.indexOf("\\n"))>=0){ const l=b.slice(0,i); b=b.slice(i+1); if(!l) continue; const f=JSON.parse(l); if(f.type==="health" && !gotHealth){ gotHealth=true; process.stdout.write(JSON.stringify({protocolVersion:f.protocolVersion,frameId:"fr"+f.requestId,requestId:f.requestId,workerEpoch:f.workerEpoch,type:"health_result",payload:{ok:true,embedding:{enabled:true,ready:true}},sentAt:Date.now()})+"\\n") } } })',
    ].join('\n'))
    const c = createPythonSidecarClientPre({ command: process.execPath, scriptPath: () => script, requestTimeoutMs: 80, watchdogStallThreshold: 3 })
    try {
      const h0 = await c.request('health', {}, { timeoutMs: 2000 })
      assert.equal(h0.ok, true)
      for (let i = 0; i < 4; i++) { const r = await c.request('context_push', { observationId: 'obs_' + i }); assert.equal(r.code, 'timeout') }
      assert.equal(c.debugView().watchdog.kills, 0, '4 次 context_push 超时不得触发看门狗击杀')
      assert.equal(c.debugView().breaker.open, false, 'context_push 超时不得拉闸全局熔断器')
      assert.equal(c.isStarted(), true)
      for (let i = 0; i < 3; i++) { await c.request('health', {}, { timeoutMs: 80 }) }
      assert.equal(c.debugView().watchdog.kills, 1, '3 次 health 超时必须触发看门狗击杀')
    } finally { await c.dispose('test-end') }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

await test('C3F-8 Reinforce 桥：真实字段与 PTC 投递可匹配；伪造/未投递内容不产证据', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c3f8-'))
  try {
    const bridge = createRecallReinforceBridge({ dshHome: root })
    const sid = 'ses-c3f8'
    const events = [{ type: 'turn/start', seq: 1, data: { turn: 1 } }]
    const s = { id: sid, header: { cwd: 'D:/ws-c3f8' }, snapshotEvents: () => events }
    const text1 = '记忆块 alpha-7741：多帧解码必须逐帧核验校验和，避免跨帧拼接脏字节。'
    const resultText = '[记忆检索|memory] 1. alpha-7741\n   ' + text1
    const hits = [{ id: 'evt_1111aaaa', item: { itemId: 'evt_1111aaaa', sourceId: 'S-EVENTS', embedText: text1, contentHash: 'b'.repeat(64) } }]

    bridge.onRecallToolExecuted({ exec: { callId: 'direct-c1', agent: { session: s } }, resultText, hits })
    bridge.onSessionEvent(s, { type: 'tool/result', seq: 3, data: { turn: 1, message: { toolCallId: 'direct-c1', source: { callId: 'direct-c1' }, content: [{ type: 'tool-result', toolCallId: 'direct-c1', content: [{ type: 'text', text: resultText }] }] } } })
    assert.equal(bridge._debugMaps.deliveredByCallId.size, 1, '真实 message.toolCallId / source.callId 字段必须匹配投递')
    bridge.onSessionEvent(s, { type: 'assistant/message', seq: 4, data: { turn: 1, message: { content: [{ type: 'text', text: '结论：alpha-7741 多帧解码必须逐帧核验校验和，避免跨帧拼接脏字节。' }] } } })
    assert.equal(bridge.stats.t2Produced, 1)
    await new Promise(r => setTimeout(r, 150))

    bridge.onRecallToolExecuted({ exec: { callId: 'sub-ptc-1', agent: { session: s } }, resultText, hits })
    bridge.onSessionEvent(s, { type: 'tool/ptc-dispatch', seq: 6, data: { rootCallId: 'root-1', subCallId: 'sub-ptc-1', name: 'memory_recall', isError: false, content: [{ type: 'text', text: resultText }] } })
    assert.equal(bridge.stats.matchedPtcDispatch, 1, 'PTC dispatch 事件应完成投递匹配')

    bridge.onRecallToolExecuted({ exec: { callId: 'sub-ptc-err', agent: { session: s } }, resultText, hits })
    bridge.onSessionEvent(s, { type: 'tool/ptc-dispatch', seq: 7, data: { rootCallId: 'root-1', subCallId: 'sub-ptc-err', name: 'memory_recall', isError: true, content: [{ type: 'text', text: resultText }] } })
    assert.ok(!bridge._debugMaps.deliveredByCallId.has(sid + '\0sub-ptc-err'))

    bridge.onRecallToolExecuted({ exec: { callId: 'direct-c2', agent: { session: s } }, resultText, hits })
    bridge.onSessionEvent(s, { type: 'tool/result', seq: 8, data: { turn: 1, message: { toolCallId: 'other-call', content: [{ type: 'text', text: resultText }] } } })
    assert.ok(!bridge._debugMaps.deliveredByCallId.has(sid + '\0direct-c2'), '非 run_code 外层且 callId 不符时绝不按文本乱认领')

    bridge.onSessionEvent(s, { type: 'tool/call', seq: 9, data: { turn: 1, callId: 'root-ptc-2', name: 'run_code' } })
    bridge.onRecallToolExecuted({ exec: { callId: 'sub-ptc-2', agent: { session: s } }, resultText, hits })
    bridge.onSessionEvent(s, { type: 'tool/result', seq: 10, data: { turn: 1, message: { toolCallId: 'root-ptc-2', content: [{ type: 'text', text: resultText }] } } })
    assert.ok(bridge._debugMaps.deliveredByCallId.has(sid + '\0sub-ptc-2'), '外层 run_code tool/result 含完整子调用结果时应认领投递')

    bridge.onSessionEvent(s, { type: 'user/message', seq: 11, data: { turn: 2, source: { kind: 'user' }, content: [{ type: 'text', text: '确认采纳这条结论' }] } })
    assert.ok(bridge.stats.t3Produced >= 1, '真人确认应产生 T3')
    await new Promise(r => setTimeout(r, 200))
    const store = createReinforceStore({ root })
    const loaded = store.load(reinforceScopeRefOf('D:/ws-c3f8'), { days: 365 })
    store.dispose()
    assert.ok(loaded.events.some(e => e.signal === 'grounded-use'), '磁盘 JSONL 含 grounded-use')
    assert.ok(loaded.events.some(e => e.signal === 'accepted'), '磁盘 JSONL 含 accepted')
    bridge.dispose()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

console.log('SUMMARY PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)