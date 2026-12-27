#!/usr/bin/env node
/**
 * CR-10 guard for the disabled pre-step transport and read-only delivery diagnostics.
 * True imports and calls only; no disk, network, or session-message writes.
 */
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const delivery = await import(pathToFileURL(path.join(REPO, 'lib/injection/main-snapshot-delivery.js')).href)
const { retainedSection } = await import(pathToFileURL(path.join(REPO, 'lib/injection/request-scope.js')).href)
const { validateSettingsPatch } = await import(pathToFileURL(path.join(REPO, 'lib/settings-safety.js')).href)

let passed = 0
function ok(condition, name) { assert.ok(condition, name); passed++; console.log('PASS ' + name) }
function runtimeMessage(seq, name, text) {
  return { type: 'user/message', seq, surfaceOp: 'append', data: {
    role: 'user', content: [{ type: 'text', text }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name, text }] },
  } }
}

// The published setting remains backward-compatible, but is not wired to append pointers.
const defaults = delivery.normalizeMainSnapshotOptionsPre(undefined)
ok(defaults.mainSnapshotTransport === 'runtime-context', 'D1 default transport remains runtime-context')
ok(Object.keys(validateSettingsPatch({ mainSnapshotTransport: 'pre-step' })).length === 0, 'D2 legacy pre-step enum stays valid for existing configs')
ok(!!validateSettingsPatch({ mainSnapshotTransport: 'unsafe-replace' }).mainSnapshotTransport, 'D3 unknown transport remains rejected')
ok(Object.keys(validateSettingsPatch({ memoryDeliveryDiagnostics: true })).length === 0, 'D4 diagnostics boolean is accepted')

// A real auto-memory pointer would be a separate appended user message; it outranks later shared frames.
const pointerText = '中文指针'
const pointer = delivery.buildPointerMessagePre({ text: pointerText, receipt: { version: 1, turn: 1, step: 2, compactionSeq: 0, snapshotDigest: 'd1', trigger: 'cooldown-changed' } })
const events = [
  runtimeMessage(1, delivery.MAIN_SNAPSHOT_CHANNEL_PRE, 'é'),
  { type: 'user/message', seq: 2, surfaceOp: 'append', data: pointer },
  runtimeMessage(3, delivery.MAIN_SNAPSHOT_CHANNEL_PRE, 'new'),
  runtimeMessage(4, 'timeline:state', 'timeline-only'),
  { type: 'user/message', seq: 5, surfaceOp: 'append', data: {
    role: 'user', content: [{ type: 'text', text: 'm6' }],
    source: { kind: 'auto-memory', channel: 'dsh:m6-reference-tail-pre', form: 'snapshot', sections: [{ name: 'dsh:m6-reference-tail-pre', text: 'm6' }] },
  } },
  { type: 'user/message', seq: 6, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, data: runtimeMessage(6, delivery.MAIN_SNAPSHOT_CHANNEL_PRE, 'replacement').data },
]
ok(pointer.role === 'user' && pointer.source.kind === 'auto-memory' && pointer.source.channel === delivery.MAIN_SNAPSHOT_CHANNEL_PRE, 'D5 pointer contract is appendable auto-memory on its own channel')
ok(retainedSection(events, delivery.MAIN_SNAPSHOT_CHANNEL_PRE) === pointerText, 'D6 retainedSection reproduces stale-pointer precedence after later runtime-context')

const report = delivery.summarizeMainSnapshotDeliveryPre(events, { recentLimit: 2 })
ok(report.available && report.frames === 3 && report.runtimeContextFrames === 2 && report.preStepPointerFrames === 1, 'D7 true history scan counts only main-channel appended snapshot frames')
ok(report.runtimeContextResent === true && report.runtimeContextRedeliveries === 1, 'D8 runtime-context re-send state is explicit')
ok(report.totalAppendedBytes === 2 + Buffer.byteLength(pointerText, 'utf8') + 3, 'D9 frame bytes use UTF-8 measurement')
ok(report.replayBytesEstimate === Buffer.byteLength(pointerText, 'utf8') + 3 && report.recentBytesEstimate === Buffer.byteLength(pointerText, 'utf8') + 3, 'D10 replay and recent-N byte estimates match admitted frames')
ok(report.recentFrames.length === 2 && !JSON.stringify(report).includes(pointerText), 'D11 bounded diagnostic omits snapshot text')
ok(delivery.summarizeMainSnapshotDeliveryPre(null).available === false, 'D12 missing history fails soft with unavailable status')

const defaultPlan = delivery.planMainSnapshotDeliveryPre({
  transport: 'runtime-context', sessionEvents: events, currentTurn: 1, currentStep: 22,
  decisionMessages: [{ role: 'user', content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }],
})
ok(defaultPlan.action === 'keep-runtime-context' && defaultPlan.shouldDeliver === false, 'D13 default runtime-context path performs no pointer delivery')

console.log('[main-snapshot-safety-boundary] ALL ' + passed + ' PASSED')
