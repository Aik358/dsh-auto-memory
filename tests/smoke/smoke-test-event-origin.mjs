import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  ORIGIN_SCHEMA_VERSION,
  ORIGIN_NORMALIZATION,
  originForMemoryWrite,
  validateAndNormalizeOrigin,
  stripOriginForDigest,
  verifyCheckpointOrigin,
} from '../../lib/event-origin.js'
import { computeSessionWindowOriginDigest, readSessionWindow } from '../../lib/session-transcript.js'
import { eventStorePre, readStorePre } from '../../lib/event-store.js'
import { appendCheckpointPre } from '../../lib/event-write.js'
import { readEventCheckpointPre, formatEventCheckpointPre } from '../../lib/event-drilldown.js'
import { computeOperationDigest, normalizeText } from '../../lib/ledger-doc/protocol.js'
import { EventStoreLedgerSink } from '../../lib/ledger-doc/event-store-sink.js'

let pass = 0
let fail = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('  PASS - ' + name)
  } catch (err) {
    fail++
    failures.push({ name, error: err && err.stack ? err.stack : String(err) })
    console.log('  FAIL - ' + name + '\n' + (err && err.stack ? err.stack : String(err)))
  }
}

const tempBase = fs.existsSync('C:/Windows/Temp') ? 'C:/Windows/Temp' : os.tmpdir()
const root = fs.mkdtempSync(path.join(tempBase, 'dsh-p2-origin-'))
const shaHex = (buf) => createHash('sha256').update(buf).digest('hex')

const baseEvents = () => [
  { type: 'turn/start', seq: 10, time: 1700000000001, data: { turn: 1 } },
  { type: 'user/message', seq: 11, time: 1700000000002, surfaceOp: 'append', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '插件注入上下文' }] } },
  { type: 'user/message', seq: 12, time: 1700000000003, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真人问题A' }] } },
  { type: 'user/message', seq: 13, time: 1700000000004, surfaceOp: 'append', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '运行时上下文' }] } },
  { type: 'user/message', seq: 14, time: 1700000000005, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真人补充B\n\n## 敏感凭据\nTOKEN_SHOULD_BE_STRIPPED\n\n## 普通段落\n结尾可见' }, { type: 'image', data: 'ignored' }, { type: 'text', text: '第二段文本' }] } },
  { type: 'assistant/message', seq: 15, time: 1700000000006, surfaceOp: 'append', data: { message: { content: [{ type: 'text', text: '助手回复' }] } } },
  { type: 'tool/call', seq: 16, time: 1700000000007, data: { callId: 'call-abc', name: 'memory_log', arguments: '{}' } },
]

const fakeAgent = (events, id = 'session-real-123') => ({
  session: { id, seq: 999, snapshotEvents: () => events },
})

try {
  console.log('=== 1. originForMemoryWrite 区间算法与负路径 ===')
  await test('精确区间: seqs=[12,14], turn=1, sha256:<64hex>', () => {
    assert.equal(ORIGIN_SCHEMA_VERSION, 1)
    assert.equal(ORIGIN_NORMALIZATION, 'origin-visible-v1')
    const o = originForMemoryWrite({ agent: fakeAgent(baseEvents()), callId: 'call-abc', isReplay: false })
    assert.deepEqual(o.seqs, [12, 14])
    assert.equal(o.turn, 1)
    assert.equal(o.sessionId, 'session-real-123')
    assert.equal(o.version, 1)
    assert.equal(o.normalization, 'origin-visible-v1')
    assert.match(o.sourceHash, /^sha256:[0-9a-f]{64}$/)
  })

  await test('负路径全部返回 undefined 且不抛异常', () => {
    const evs = baseEvents()
    const cases = [
      ['isReplay=true', { agent: fakeAgent(evs), callId: 'call-abc', isReplay: true }],
      ['无 turn/start', { agent: fakeAgent(evs.filter(e => e.type !== 'turn/start')), callId: 'call-abc' }],
      ['turn 内只有 plugin 消息', { agent: fakeAgent(evs.filter(e => !(e.type === 'user/message' && e.data.source.kind === 'user'))), callId: 'call-abc' }],
      ['agent 为空', { agent: null, callId: 'call-abc' }],
      ['参数为空', {}],
      ['只有 events 属性无 snapshotEvents', { agent: { session: { id: 'session-real-123', events: evs } }, callId: 'call-abc' }],
      ['绝不读 exec.session（agent 缺 session）', { agent: { session: undefined }, callId: 'call-abc' }],
      ['callId 不存在', { agent: fakeAgent(evs), callId: 'missing-call' }],
      ['callId 为空', { agent: fakeAgent(evs), callId: '' }],
      ['session.id 为 pending- 前缀', { agent: fakeAgent(evs, 'pending-xyz'), callId: 'call-abc' }],
      ['session.id 超长 (>128)', { agent: fakeAgent(evs, 's'.repeat(129)), callId: 'call-abc' }],
      ['call.seq 非安全整数', { agent: fakeAgent(evs.map(e => e.type === 'tool/call' ? { ...e, seq: '16' } : e)), callId: 'call-abc' }],
      ['turn 号非正整数', { agent: fakeAgent(evs.map(e => e.type === 'turn/start' ? { ...e, data: { turn: 0 } } : e)), callId: 'call-abc' }],
    ]
    for (const [label, input] of cases) {
      assert.equal(originForMemoryWrite(input), undefined, label + ' 应返回 undefined')
    }
    assert.doesNotThrow(() => originForMemoryWrite({ agent: { get session() { throw new Error('boom') } }, callId: 'call-abc' }))
    assert.equal(originForMemoryWrite({ agent: { session: { id: 's', get snapshotEvents() { throw new Error('x') } } }, callId: 'call-abc' }), undefined)
  })

  await test('区间严格限定在 [turnStart.seq, call.seq) 内且 >50 条拒绝', () => {
    const evs = [
      { type: 'user/message', seq: 5, data: { source: { kind: 'user' }, content: '上一轮问题' } },
      { type: 'turn/start', seq: 10, data: { turn: 1 } },
      { type: 'turn/start', seq: 20, data: { turn: 2 } },
      { type: 'user/message', seq: 21, data: { source: { kind: 'user' }, content: '本轮问题' } },
      { type: 'user/message', seq: 25, data: { source: { kind: 'user' }, content: '本轮补充' } },
      { type: 'user/message', seq: 25, data: { source: { kind: 'user' }, content: '重复seq' } },
      { type: 'tool/call', seq: 30, data: { callId: 'c30' } },
      { type: 'user/message', seq: 31, data: { source: { kind: 'user' }, content: 'call之后的消息' } },
    ]
    const o = originForMemoryWrite({ agent: fakeAgent(evs), callId: 'c30' })
    assert.deepEqual(o.seqs, [21, 25])
    assert.equal(o.turn, 2)
    const many = [{ type: 'turn/start', seq: 1, data: { turn: 1 } }]
    for (let i = 0; i < 51; i++) many.push({ type: 'user/message', seq: 2 + i, data: { source: { kind: 'user' }, content: 'm' + i } })
    many.push({ type: 'tool/call', seq: 100, data: { callId: 'cmany' } })
    assert.equal(originForMemoryWrite({ agent: fakeAgent(many), callId: 'cmany' }), undefined)
    many.splice(51, 1)
    assert.equal(originForMemoryWrite({ agent: fakeAgent(many), callId: 'cmany' }).seqs.length, 50)
  })

  await test('PTC 模式 tool/ptc-dispatch-start 按 subCallId 匹配', () => {
    const evs = [
      { type: 'turn/start', seq: 1, data: { turn: 3 } },
      { type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'PTC提问' }] } },
      { type: 'tool/ptc-dispatch-start', seq: 3, data: { subCallId: 'sub-1', parentCallId: 'parent-1' } },
    ]
    const o = originForMemoryWrite({ agent: fakeAgent(evs), callId: 'sub-1' })
    assert.ok(o)
    assert.deepEqual(o.seqs, [2])
    assert.equal(o.turn, 3)
  })

  await test('validateAndNormalizeOrigin 规范化与负路径', () => {
    const hex = 'a'.repeat(64)
    const raw = { sessionId: 'sess-1', seqs: [1, 3, 7], turn: 2, sourceHash: hex, extraField: 'drop-me' }
    const v = validateAndNormalizeOrigin(raw)
    assert.equal(v.ok, true)
    assert.deepEqual(Object.keys(v.origin).sort(), ['normalization', 'seqs', 'sessionId', 'sourceHash', 'turn', 'version'])
    assert.equal(v.origin.version, 1)
    assert.equal(v.origin.sourceHash, 'sha256:' + hex)
    assert.equal(v.origin.normalization, 'origin-visible-v1')
    assert.equal(v.origin.extraField, undefined)
    assert.equal(validateAndNormalizeOrigin({ ...raw, sourceHash: 'sha256:' + hex, normalization: 'origin-visible-v1' }).ok, true)

    const bad = [
      null, undefined, 42, 'str', [],
      { ...raw, version: 99 },
      { ...raw, sessionId: '' },
      { ...raw, sessionId: '   ' },
      { ...raw, sessionId: 'bad\0id' },
      { ...raw, sessionId: 'pending-abc' },
      { ...raw, sessionId: 'x'.repeat(129) },
      { ...raw, seqs: [] },
      { ...raw, seqs: Array.from({ length: 51 }, (_, i) => i + 1) },
      { ...raw, seqs: [1.5] },
      { ...raw, seqs: [0] },
      { ...raw, seqs: [-1] },
      { ...raw, seqs: [5, 3] },
      { ...raw, seqs: [3, 3] },
      { ...raw, seqs: 'not-array' },
      { ...raw, turn: 0 },
      { ...raw, turn: -1 },
      { ...raw, turn: 1.5 },
      { ...raw, turn: '2' },
      { ...raw, sourceHash: 'sha256:' + hex.slice(0, 63) },
      { ...raw, sourceHash: 'SHA256:' + hex },
      { ...raw, normalization: 'other-v2' },
    ]
    for (const item of bad) assert.deepEqual(validateAndNormalizeOrigin(item), { ok: false })
  })

  await test('stripOriginForDigest 递归剔除且不改原对象', () => {
    const input = { origin: { a: 1 }, originId: 'keep', originator: 'keep2', nested: [{ origin: 1, x: [ { origin: 2, y: 3 } ] }] }
    const out = stripOriginForDigest(input)
    assert.deepEqual(out, { originId: 'keep', originator: 'keep2', nested: [{ x: [{ y: 3 }] }] })
    assert.ok('origin' in input)
    assert.deepEqual(stripOriginForDigest(null), null)
    assert.deepEqual(stripOriginForDigest('str'), 'str')
  })

  console.log('=== 2. 真 readSessionWindow 哈希一致性与 verifyCheckpointOrigin ===')
  const sid = 'session-real-123'
  const wsCwd = path.join(root, 'ws-main')
  fs.mkdirSync(wsCwd, { recursive: true })
  const sessionsRoot = path.join(root, 'sessions')
  const sessDir = path.join(sessionsRoot, '--ws-main--', sid)
  fs.mkdirSync(sessDir, { recursive: true })
  const zstdPath = path.join(sessDir, 'session.v4.jsonl.zstd')

  const writeTranscript = (events, cwd = wsCwd) => {
    const header = { type: 'session', id: sid, cwd, version: 4, createdAt: 1700000000000 }
    const body = [header, ...events].map(e => JSON.stringify(e)).join('\n') + '\n'
    fs.writeFileSync(zstdPath, zstdCompressSync(Buffer.from(body, 'utf8')))
  }
  writeTranscript(baseEvents())
  const validOrigin = originForMemoryWrite({ agent: fakeAgent(baseEvents(), sid), callId: 'call-abc' })

  await test('origin.sourceHash 与真实 zstd 日志 readSessionWindow 再计算逐字节相等（含 >32768 截断与敏感段剥离）', async () => {
    const longText = '开头原文\n' + '长'.repeat(40000) + '\n## password\nDO_NOT_LEAK\n\n## 末尾\nTAIL_SHOULD_BE_TRUNCATED'
    const seqFixed = [
      { type: 'turn/start', seq: 10, time: 1700000000001, data: { turn: 1 } },
      { type: 'user/message', seq: 11, time: 1700000000002, surfaceOp: 'append', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: '插件注入' }] } },
      { type: 'user/message', seq: 12, time: 1700000000003, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真人问题A' }] } },
      { type: 'user/message', seq: 13, time: 17000000000045, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: longText }] } },
      { type: 'user/message', seq: 14, time: 1700000000005, surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真人补充B\n## 敏感\n秘密\n\n## 普通\n可见结尾' }] } },
      { type: 'tool/call', seq: 16, time: 1700000000007, data: { callId: 'call-long' } },
    ]
    writeTranscript(seqFixed)
    const o = originForMemoryWrite({ agent: fakeAgent(seqFixed, sid), callId: 'call-long' })
    assert.deepEqual(o.seqs, [12, 13, 14])
    const w = await readSessionWindow({ sessionId: sid, expectedSessionId: sid, seqs: o.seqs, workspaceCwd: wsCwd, sessionsRoot, radius: 2 })
    assert.equal(w.ok, true)
    const recomputed = computeSessionWindowOriginDigest(sid, w.messages, o.seqs)
    assert.equal(o.sourceHash.slice(7), recomputed)
    const vr = await verifyCheckpointOrigin({ origin: o, workspaceCwd: wsCwd, sessionsRoot })
    assert.equal(vr.verified, true)
    assert.equal(vr.window.originVerified, true)
  })

  await test('verifyCheckpointOrigin 正路径、篡改负路径、跨工作区负路径', async () => {
    writeTranscript(baseEvents())
    const vrOk = await verifyCheckpointOrigin({ origin: validOrigin, workspaceCwd: wsCwd, sessionsRoot })
    assert.equal(vrOk.verified, true)
    assert.equal(vrOk.window.originVerified, true)

    const tampered = baseEvents().map(e => e.seq === 12 ? { ...e, data: { ...e.data, content: [{ type: 'text', text: '真人问题B' }] } } : e)
    writeTranscript(tampered)
    const vrBad = await verifyCheckpointOrigin({ origin: validOrigin, workspaceCwd: wsCwd, sessionsRoot })
    assert.equal(vrBad.verified, false)
    assert.equal(vrBad.code, 'origin-hash-mismatch')

    writeTranscript(baseEvents())
    const vrOther = await verifyCheckpointOrigin({ origin: validOrigin, workspaceCwd: '/tmp/other-ws', sessionsRoot })
    assert.equal(vrOther.verified, false)

    assert.deepEqual(await verifyCheckpointOrigin({ origin: null, workspaceCwd: wsCwd, sessionsRoot }), { verified: false, code: 'origin-missing' })
    assert.deepEqual(await verifyCheckpointOrigin({ origin: validOrigin, workspaceCwd: '', sessionsRoot }), { verified: false, code: 'workspace-unavailable' })
    assert.equal((await verifyCheckpointOrigin({ origin: { ...validOrigin, sourceHash: 'sha256:' + '0'.repeat(64) }, workspaceCwd: wsCwd, sessionsRoot })).verified, false)
  })

  console.log('=== 3. event-store 持久化、R4 摘要排除、appendCheckpointPre 与 sink ===')
  await test('普通 checkpoint 持久化 origin；畸形 origin 静默省略不阻断写入', async () => {
    const sp = path.join(root, 'store-basic', 'event-store.json')
    const ev = await eventStorePre.create(sp, { name: 'origin-persist' })
    const r = await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'progress', text: '带origin落盘', origin: validOrigin, quoteRef: '引用原文', quoteLine: 42, idemKey: 'k-orig-1' } })
    assert.equal(r.ok, true)
    const raw = JSON.parse(fs.readFileSync(sp, 'utf8'))
    const cp1 = raw.events[0].checkpoints[0]
    assert.deepEqual(cp1.origin, validOrigin)
    assert.equal(cp1.quoteRef, '引用原文')
    assert.equal(cp1.quoteLine, 42)

    const r2 = await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'progress', text: '畸形origin', origin: { version: 99 }, idemKey: 'k-bad-orig' } })
    assert.equal(r2.ok, true)
    const raw2 = await readStorePre(sp)
    const cp2 = raw2.events[0].checkpoints.find(c => c.idemKey === 'k-bad-orig')
    assert.ok(cp2)
    assert.equal('origin' in cp2, false)

    // Non-R4 idemKey replay with a different origin must dedupe cleanly.
    const otherOrigin = { ...validOrigin, seqs: [12], sourceHash: 'sha256:' + 'b'.repeat(64) }
    const r3 = await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'progress', text: '带origin落盘', origin: otherOrigin, idemKey: 'k-orig-1' } })
    assert.equal(r3.deduped, true)
  })

  await test('R4 operationDigest/payloadDigest 排除 origin，同 opId 不同 origin 重放命中 R4 且不报 mismatch', async () => {
    const sp = path.join(root, 'store-r4', 'event-store.json')
    const ev = await eventStorePre.create(sp, { name: 'r4-origin' })
    const opId = 'r4op_' + '0123456789abcdef'.repeat(2)
    const storageOpId = opId + ':prepared'
    const operationDigest = computeOperationDigest({ schema: 'r4-ledger-wal-v1', documentId: 'doc-origin-1', changeSet: [{ regionId: 'content', afterText: 'A' }] })
    assert.match(opId, /^r4op_[0-9a-f]{32}$/)
    assert.match(operationDigest, /^sha256:[0-9a-f]{64}$/)

    const baseCk = {
      kind: 'handoff', text: 'R4检查点正文', idemKey: 'r4-idem-origin-1',
      opId, phase: 'prepared', operationDigest,
      documentId: 'doc-origin-1', baseRevision: 'sha256:' + '1'.repeat(64), expectedRevision: 'sha256:' + '1'.repeat(64), candidateRevision: 'sha256:' + '2'.repeat(64),
      goal: 'g', state: 's', dead: '', next: 'n',
    }
    const ckWithOrigin = { ...baseCk, origin: validOrigin }
    assert.equal(
      computeOperationDigest({ checkpoint: stripOriginForDigest(ckWithOrigin), operationDigest }),
      computeOperationDigest({ checkpoint: stripOriginForDigest(baseCk), operationDigest }),
    )

    const first = await eventStorePre.append(sp, ev.id, { checkpoint: ckWithOrigin, opId: storageOpId })
    assert.equal(first.ok, true)
    assert.equal(first.replayed, false)
    assert.ok(first.checkpointId)
    const saved = (await readStorePre(sp)).events[0].checkpoints[0]
    assert.deepEqual(saved.origin, validOrigin)
    assert.equal(saved.payloadDigest, computeOperationDigest({ checkpoint: stripOriginForDigest(baseCk), operationDigest }))

    // Retry 1: without origin (top-level opId same, checkpoint.opId same, operationDigest same)
    const retryNoOrigin = await eventStorePre.append(sp, ev.id, { checkpoint: { ...baseCk, origin: undefined }, opId: storageOpId })
    assert.equal(retryNoOrigin.ok, true)
    assert.equal(retryNoOrigin.replayed, true, '必须命中 R4 重放分支 (replayed=true)')
    assert.equal(retryNoOrigin.appended, 0)
    assert.equal(retryNoOrigin.checkpointId, first.checkpointId)

    // Retry 2: with a DIFFERENT origin
    const diffOrigin = { ...validOrigin, sessionId: 'other-session-999', seqs: [99], turn: 4, sourceHash: 'sha256:' + 'c'.repeat(64) }
    const retryDiffOrigin = await eventStorePre.append(sp, ev.id, { checkpoint: { ...baseCk, origin: diffOrigin }, opId: storageOpId })
    assert.equal(retryDiffOrigin.ok, true)
    assert.equal(retryDiffOrigin.replayed, true)
    assert.equal(retryDiffOrigin.appended, 0)

    // Negative control: changing real payload text with same opId MUST still throw op-payload-mismatch.
    await assert.rejects(
      () => eventStorePre.append(sp, ev.id, { checkpoint: { ...baseCk, text: '被篡改的正文' }, opId: storageOpId }),
      (e) => e && e.code === 'op-payload-mismatch',
    )
    // Negative control: different operationDigest for same opId MUST throw op-payload-mismatch.
    await assert.rejects(
      () => eventStorePre.append(sp, ev.id, { checkpoint: { ...baseCk, operationDigest: computeOperationDigest({ other: true }) }, opId: storageOpId }),
      (e) => e && e.code === 'op-payload-mismatch',
    )
    // Invalid R4 shape also rejected
    await assert.rejects(
      () => eventStorePre.append(sp, ev.id, { checkpoint: { ...baseCk, idemKey: 'bad-r4', opId: 'not-r4', origin: validOrigin } }),
      (e) => e && e.code === 'op-payload-mismatch',
    )
  })

  await test('appendCheckpointPre 透传 origin 与 quoteRef/quoteLine（顶层与 checkpoint 子对象两种形态）', async () => {
    const sp = path.join(root, 'store-write-pre', 'event-store.json')
    const ev = await eventStorePre.create(sp, { name: 'write-pre' })
    const r1 = await appendCheckpointPre(sp, ev.id, { kind: 'log', text: '透传测试1', origin: validOrigin, quoteRef: 'Q_REF_TOP', quoteLine: 77, idemKey: 'wp-1' })
    assert.equal(r1.ok, true)
    const r2 = await appendCheckpointPre(sp, ev.id, { checkpoint: { kind: 'log', text: '透传测试2', origin: validOrigin, quoteRef: 'Q_REF_SUB', quoteLine: 88 }, idemKey: 'wp-2' })
    assert.equal(r2.ok, true)
    const cps = (await readStorePre(sp)).events[0].checkpoints
    assert.deepEqual(cps[0].origin, validOrigin)
    assert.equal(cps[0].quoteRef, 'Q_REF_TOP')
    assert.equal(cps[0].quoteLine, 77)
    assert.deepEqual(cps[1].origin, validOrigin)
    assert.equal(cps[1].quoteRef, 'Q_REF_SUB')
    assert.equal(cps[1].quoteLine, 88)
    await assert.rejects(() => appendCheckpointPre(sp, ev.id, { text: '   ' }), /text 不能为空/)
  })

  await test('EventStoreLedgerSink idemKey 排除 origin 且落盘保留 origin', async () => {
    const sinkDir = path.join(root, 'sink-scope')
    fs.mkdirSync(path.join(sinkDir, 'handoff'), { recursive: true })
    const sp = path.join(sinkDir, 'handoff', 'event-store.json')
    const ev = await eventStorePre.create(sp, { name: 'sink-origin' })
    const sink = new EventStoreLedgerSink(sinkDir, sp, { trustedMemoryRoot: sinkDir })
    const opId = 'r4op_' + 'f'.repeat(32)
    const operationDigest = computeOperationDigest({ schema: 'sink-test', opId })
    const r1 = await sink.append(ev.id, { phase: 'prepared', opId, operationDigest, checkpoint: { text: 'sink-p1', origin: validOrigin } })
    assert.equal(r1.ok, true, JSON.stringify(r1))
    assert.ok(r1.checkpoint.origin, 'sink 落盘保留合法 origin')
    // Retry with different origin: idemKey must be identical so it dedupes instead of appending.
    const r2 = await sink.append(ev.id, { phase: 'prepared', opId, operationDigest, checkpoint: { text: 'sink-p1' } })
    assert.equal(r2.ok, true, JSON.stringify(r2))
    assert.equal(r2.appended, 0, 'origin 不同不应生成新 idemKey 导致重复追加')
  })

  console.log('=== 4. event-drilldown 真源失效本地正文兜底 ===')
  await test('真源哈希不匹配时 formatEventCheckpointPre 输出本地持久化正文与四段且不冒充真源', async () => {
    const handoffDir = path.join(root, 'drilldown', 'handoff')
    fs.mkdirSync(handoffDir, { recursive: true })
    const sp = path.join(handoffDir, 'event-store.json')
    const ev = await eventStorePre.create(sp, { id: 'evt_1234abcd', name: 'drilldown-origin' })
    const srcName = 'handoff-test-origin.md'
    const srcPath = path.join(handoffDir, srcName)
    const origText = '# 原始真源\n\n## 任务状态\n\n本地正文保底标记ABC\n'
    fs.writeFileSync(srcPath, origText, 'utf8')
    const cpInput = {
      kind: 'handoff', text: '本地正文保底标记ABC', sourceRef: srcName,
      rawSha256: shaHex(Buffer.from(origText, 'utf8')), normalizedSha256: shaHex(normalizeText(origText)),
      goal: '本地目标G', state: '本地现状S', dead: '本地卡点D', next: '本地下一步N',
      quoteRef: '本地引用Q', idemKey: 'dd-cp-1', at: Date.now(),
    }
    await eventStorePre.append(sp, ev.id, { checkpoint: cpInput })
    // Tamper source file so raw & normalized sha mismatch.
    const tamperedContent = '# 被篡改后的假内容\nTAMPERED_FAKE_BODY_XYZ\n'
    fs.writeFileSync(srcPath, tamperedContent, 'utf8')

    const store = await readStorePre(sp)
    // Call exactly as lib/index.js:15080-15082 does:
    const result = await readEventCheckpointPre({ store, eventId: ev.id, checkpointIndex: 0, handoffDir })
    assert.equal(result.ok, false)
    const formatted = formatEventCheckpointPre(result)
    assert.ok(formatted.startsWith('[检查点展开] pointer-read-failed'), '保留旧锚点前缀: ' + formatted.slice(0, 80))
    assert.ok(formatted.includes('本地正文保底标记ABC'), '必须包含本地正文')
    assert.ok(formatted.includes('本地目标G') && formatted.includes('本地现状S') && formatted.includes('本地卡点D') && formatted.includes('本地下一步N'), '必须包含四段')
    assert.ok(formatted.includes('quoteRef: 本地引用Q'))
    assert.ok(formatted.includes('未核对真源') && formatted.includes('本地持久化'), '明确标注本地持久化未核对真源')
    assert.ok(!formatted.includes('TAMPERED_FAKE_BODY_XYZ'), '绝不输出篡改后的当前文件内容')
    assert.ok(!formatted.includes('# 原始真源'), '绝不拿真源文件冒充已核验通过')

    // Also verify by idemKey path & missing file path
    await fsp.rename(srcPath, srcPath + '.moved')
    const missingRes = await readEventCheckpointPre({ store, eventId: ev.id, idemKey: 'dd-cp-1', handoffDir })
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.code, 'pointer-missing')
    const fmtMissing = formatEventCheckpointPre(missingRes)
    assert.ok(fmtMissing.includes('本地正文保底标记ABC'))

    // When localCheckpoint absent (or selection itself fails), legacy output byte-identical.
    const legacyFail = { ok: false, code: 'pointer-drift', error: 'some error' }
    assert.equal(formatEventCheckpointPre(legacyFail), '[检查点展开] pointer-drift: some error')
    const selFail = await readEventCheckpointPre({ store, eventId: 'evt_ffffffff', checkpointIndex: 0, handoffDir })
    assert.equal(selFail.localCheckpoint, undefined)
    assert.ok(formatEventCheckpointPre(selFail).startsWith('[检查点展开] event-not-found'))
  })

  console.log('=== 5. 回归套件真跑 (D:/nodejs/node.exe) ===')
  const regressionSuites = [
    'tests/smoke/smoke-test-batch2-2.7-drilldown.mjs',
    'tests/smoke/smoke-test-batch2-2.7-pointer.mjs',
    'tests/smoke/smoke-test-batch2-2.7-checkpoint.mjs',
    'tests/smoke/smoke-test-batch2-2.6-attribution.mjs',
    'tests/smoke/smoke-test-r4-event-store-sink.mjs',
    'tests/smoke/smoke-test-r4-system.mjs',
    'tests/smoke/smoke-test-v4-h2-note-event.mjs',
    'tests/smoke/smoke-test-v4-percept-onecall.mjs',
    'tests/smoke/smoke-test-r4-wal.mjs',
    'tests/smoke/smoke-test-r4-ledger-doc.mjs',
  ]
  for (const suite of regressionSuites) {
    await test('回归套件 ' + suite, () => {
      let out = ''
      try {
        out = execFileSync('D:/nodejs/node.exe', [suite], { cwd: path.resolve('.'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 32 * 1024 * 1024 })
      } catch (e) {
        throw new Error(suite + ' 退出码非0:\n' + String(e.stdout || '').slice(-3000) + '\n' + String(e.stderr || '').slice(-3000))
      }
      const tail = out.trim().split('\n').slice(-3).join(' | ')
      console.log('      ↳ ' + tail)
    })
  }
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (e) { console.error('清理临时目录失败:', e.message) }
}

console.log('\nSUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) {
  for (const f of failures) console.log('FAILED: ' + f.name)
  process.exit(1)
}
process.exit(0)
