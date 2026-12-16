import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'

const root = await fs.mkdtemp(path.join(tmpdir(), 'dam-358-retired-'))
const prior = process.env.DSH_HOME
process.env.DSH_HOME = root
try {
  const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
  const engine = new MemoryEngine()
  engine.config = { subagentGcEnabled: true, subagentGcKeepDays: 3 }
  engine.configLoaded = true
  const storageRoot = path.join(root, 'storages')
  const file = path.join(storageRoot, 'session_projcache_archive_manager_v2', 'sessions', 'session_hash.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  const doc = { record: { rows: { subagentCatalog: { val: { head: { values: [{ childId: 'gone' }, { childId: 'live' }] } } } } } }
  const before = JSON.stringify(doc)
  await fs.writeFile(file, before)
  const swept = await engine.subagentGcSweep(true)
  assert.equal(swept.retired, true)
  assert.equal(swept.recycled, 0)
  assert.equal(swept.catalogPurged, 0)
  const recycled = await engine.recycleSubagentSession({ childId: 'gone', messageId: 'm', result: Promise.resolve({ stopReason: 'completed', output: [] }) }, {})
  assert.equal(recycled.retired, true)
  assert.equal(await fs.readFile(file, 'utf8'), before)
  await assert.rejects(fs.stat(path.join(root, 'subagent-gc-backup')), { code: 'ENOENT' })
  await flushDiagnostics()
  const diag = await fs.readFile(path.join(root, 'dsh-auto-memory-diagnose.log'), 'utf8').catch(() => '')
  assert.ok(!diag.includes('subagent gc: recycled session'))
  assert.ok(!diag.includes('subagent gc sweep:'))
  console.log('PASS retired GC preserves projection catalogs and emits no recycle diagnostics')
} finally {
  if (prior === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = prior
  await fs.rm(root, { recursive: true, force: true })
}
