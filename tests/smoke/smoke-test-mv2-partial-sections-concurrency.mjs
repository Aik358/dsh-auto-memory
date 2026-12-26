import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { eventStorePre } from '../../lib/event-store.js'

// Test atomic partial sections update inside eventStorePre.append
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mv2-partial-sec-'))
let pass = 0
try {
  const sp = path.join(root, 'event-store.json')
  const ev = await eventStorePre.create(sp, { name: '四段保护测试任务', summary: '初始摘要', sections: { goal: '原始目标A', doing: '初始进展B', deadend: '坑C', next: '下一步D' } })
  const id = ev.id
  // 1. Partial sections update: only doing
  const r1 = await eventStorePre.append(sp, id, { checkpoint: { kind: 'progress', text: '推进了一步', idemKey: 'p1' }, sections: { doing: '新进展B2' } })
  assert.equal(r1.ok, true)
  const d1 = (await eventStorePre.detail(sp, id)).event
  assert.equal(d1.sections.doing, '新进展B2')
  assert.equal(d1.sections.goal, '原始目标A', 'P0 guard: goal must NOT be wiped by partial sections update!')
  assert.equal(d1.sections.deadend, '坑C', 'P0 guard: deadend must NOT be wiped!')
  assert.equal(d1.sections.next, '下一步D', 'P0 guard: next must NOT be wiped!')
  assert.equal(d1.summary, '初始摘要')
  pass++; console.log('PASS 1 partial sections.doing preserves goal/deadend/next and summary')

  // 2. Partial sections + summary together
  await eventStorePre.append(sp, id, { checkpoint: { kind: 'progress', text: '再推一步', idemKey: 'p2' }, sections: { next: '新下一步E' }, summary: '新摘要F' })
  const d2 = (await eventStorePre.detail(sp, id)).event
  assert.equal(d2.sections.next, '新下一步E')
  assert.equal(d2.sections.goal, '原始目标A')
  assert.equal(d2.sections.doing, '新进展B2')
  assert.equal(d2.summary, '新摘要F')
  pass++; console.log('PASS 2 partial next + summary atomic update works')

  // 3. Pure sections update with empty text checkpoint (model passes only sections with append)
  await eventStorePre.append(sp, id, { sections: { deadend: '新坑G' } })
  const d3 = (await eventStorePre.detail(sp, id)).event
  assert.equal(d3.sections.deadend, '新坑G')
  assert.equal(d3.sections.goal, '原始目标A')
  assert.equal(d3.sections.doing, '新进展B2')
  pass++; console.log('PASS 3 sections-only append updates deadend without touching others')

  // 4. Multi-process concurrency on event-store (4 processes x 25 appends) -> expect 0 EPERM errors, 0 lost writes
  const workerFile = path.join(root, 'worker.mjs')
  fs.writeFileSync(workerFile, [
    'import { eventStorePre } from \'file:///D:/dsh-auto-memory/lib/event-store.js\'',
    'const [,, sp, eid, tag] = process.argv',
    'for (let i = 0; i < 25; i++) {',
      '  await eventStorePre.append(sp, eid, { checkpoint: { kind: "log", text: tag + "-" + i, idemKey: tag + "-" + i } })',
    '}',
    'process.exit(0)',
  ].join('\n'))
  await Promise.all([0, 1, 2, 3].map((k) => new Promise((res, rej) => {
    const c = spawn(process.execPath, [workerFile, sp, id, 'w' + k], { stdio: 'pipe' })
    let errBuf = ''
    c.stderr.on('data', (d) => { errBuf += String(d) })
    c.on('exit', (code) => { if (code !== 0) rej(new Error('worker ' + k + ' failed exit=' + code + ': ' + errBuf.slice(0, 500))); else res() })
  })))
  const d4 = (await eventStorePre.detail(sp, id)).event
  const ids = new Set(d4.checkpoints.map((c) => c.idemKey))
  assert.ok(ids.has('w0-0') && ids.has('w3-24'), 'all workers checkpoints present')
  assert.equal(d4.checkpoints.filter((c) => /^w\d-\d+$/.test(String(c.idemKey || ''))).length, 100, 'all 100 concurrent checkpoints persisted without lost writes')
  pass++; console.log('PASS 4 multi-process concurrent eventStorePre.append: 100/100 persisted, 0 EPERM failures')
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
console.log('SMOKE V2 PARTIAL SECTIONS + CONCURRENCY: ' + pass + ' PASS / 0 FAIL')