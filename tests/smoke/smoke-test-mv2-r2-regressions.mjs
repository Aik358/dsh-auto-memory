import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (!process.env.MV2_R2_TEST_CHILD) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mv2-r2-home-'))
  const env = { ...process.env, MV2_R2_TEST_CHILD: '1', DSH_HOME: tmpHome }
  const r = spawnSync(process.execPath, [decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')], { env, stdio: 'inherit', timeout: 90000 })
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
  process.exit(r.status === 0 ? 0 : 1)
}

import { acquireSharedStateLockSync, acquireSharedStateLock } from '../../lib/shared-state-lock.js'
import { eventStorePre } from '../../lib/event-store.js'
import { renderDayLogMarkdownPre } from '../../lib/memory-views.js'
import { addInboxRecordPre, beginInboxClaimPre, claimInboxRecordPre, inboxPathPre } from '../../lib/memory-inbox.js'

const root = process.env.DSH_HOME
let pass = 0

// Test 1: EPERM injection on claimSync(lock) must NOT leak gate
// We simulate by intercepting fs.openSync to throw EPERM once when opening a path ending '.lock' (not '.lock.acquire')
import fsMod from 'node:fs'
const origOpenSync = fsMod.openSync.bind(fsMod)
let injected = 0
// Patch via Module syncBuiltinESMExports
import { syncBuiltinESMExports } from 'node:module'
const fsSyncObj = fsMod
fsSyncObj.openSync = (p, flags, mode) => {
  if (injected < 1 && String(p).endsWith('.lock') && !String(p).endsWith('.acquire')) { injected++; const e = new Error('EPERM: injected'); e.code = 'EPERM'; throw e }
  return origOpenSync(p, flags, mode)
}
syncBuiltinESMExports()
const lockTarget = path.join(root, 'lk-test')
try {
  const rel = acquireSharedStateLockSync(lockTarget + '.lock', { timeoutMs: 5000 })
  rel()
} finally {
  fsSyncObj.openSync = origOpenSync
  syncBuiltinESMExports()
}
assert.ok(injected === 1, 'injected EPERM triggered once')
assert.ok(!fs.existsSync(lockTarget + '.lock.lock') && !fs.existsSync(lockTarget + '.lock.lock.acquire'), 'neither lock nor gate remains on disk after release')
// Subsequent acquisition without injection must succeed immediately
const rel2 = acquireSharedStateLockSync(lockTarget + '.lock', { timeoutMs: 3000 })
rel2()
pass++; console.log('PASS 1 EPERM injection on lock acquisition leaves zero gate residue and never self-deadlocks')

// Test 2: idempotent replay on closed/advanced event never reverts sections
const sp = path.join(root, 'es.json')
const ev = await eventStorePre.create(sp, { name: '状态机测试', sections: { goal: 'initial', doing: 'initial', deadend: '', next: '' } })
await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'log', text: '第一次进展', idemKey: 'dup-1' }, sections: { next: 'next-v1' } })
await eventStorePre.set(sp, ev.id, { sections: { goal: 'G2', doing: 'D2', deadend: 'X2', next: 'next-v2-newer' } })
const replayRes = await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'log', text: '第一次进展', idemKey: 'dup-1' }, sections: { next: 'next-v1' } })
assert.equal(replayRes.deduped, true)
assert.equal(replayRes.appended, 0)
const afterReplay = (await eventStorePre.detail(sp, ev.id)).event
assert.equal(afterReplay.sections.next, 'next-v2-newer', 'replay must NOT revert newer sections!')
assert.equal(afterReplay.sections.goal, 'G2')
pass++; console.log('PASS 2 idempotent replay is pure no-op (never reverts newer sections)')

// Test 3: renderDayLogMarkdownPre after reassignment shows body only once (on destination event only)
const projDir = path.join(root, 'proj')
fs.mkdirSync(projDir, { recursive: true })
const ip = inboxPathPre(projDir)
const rec = (await addInboxRecordPre(ip, { text: '改派正文只显示一次测试', memDate: new Date().toISOString().slice(0, 10) })).record
await beginInboxClaimPre(ip, rec.id, ev.id)
await eventStorePre.append(sp, ev.id, { checkpoint: { kind: 'progress', text: '[认领自未归属随记 ' + rec.id + '] 改派正文只显示一次测试', idemKey: 'inbox-claim:' + rec.id, sourceRecordId: rec.id } })
await claimInboxRecordPre(ip, rec.id, ev.id)
const evB = await eventStorePre.create(sp, { name: '目标B任务' })
await beginInboxClaimPre(ip, rec.id, evB.id, { allowReassign: true })
await eventStorePre.append(sp, evB.id, { checkpoint: { kind: 'progress', text: '[认领自未归属随记 ' + rec.id + '] 改派正文只显示一次测试', idemKey: 'inbox-claim:' + rec.id, sourceRecordId: rec.id } })
await claimInboxRecordPre(ip, rec.id, evB.id, { allowReassign: true })
const stNow = JSON.parse(fs.readFileSync(sp, 'utf8'))
const today = new Date().toISOString().slice(0, 10)
const dayMd = renderDayLogMarkdownPre({ date: today, events: stNow.events, inboxRecords: (await import('../../lib/memory-inbox.js')).listInboxRecordsPre ? [] : [] })
// Pass full inbox list including claimed record:
const allInbox = await (await import('../../lib/memory-inbox.js')).listInboxRecordsPre(ip, { includeArchived: true })
const dayMd2 = renderDayLogMarkdownPre({ date: today, events: stNow.events, inboxRecords: allInbox.items })
const bodyOccurrences = (dayMd2.match(/改派正文只显示一次测试/g) || []).length
assert.equal(bodyOccurrences, 1, 'in renderDayLogMarkdownPre body should appear exactly once, got ' + bodyOccurrences + ':\n' + dayMd2)
pass++; console.log('PASS 3 renderDayLogMarkdownPre renders reassigned inbox record body exactly once')

console.log('MV2 ROUND2 REGRESSION TESTS: ' + pass + ' PASS / 0 FAIL')