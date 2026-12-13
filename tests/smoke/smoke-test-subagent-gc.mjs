#!/usr/bin/env node
/** Retired subagent-trace GC behavior plus generic session-log decoding. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { scanZstdFrames, decodeZstdFrames, decodeZstdFramesHead, parseSessionHead } from '../../lib/session-log.js'

const root = await mkdtemp(path.join(tmpdir(), 'dam-subagent-gc-retired-'))
const prior = process.env.DSH_HOME
process.env.DSH_HOME = root
let pass = 0, fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (error) { fail++; console.error('FAIL ' + name + ': ' + error.stack) }
}
const exists = file => stat(file).then(() => true, () => false)

try {
  await check('generic session-log decoding still reads multi-frame v4 logs', async () => {
    const header = { type: 'session', version: 4, id: 'child-1', origin: 'subagent', parentSession: 'parent-1', cwd: root }
    const descriptor = { type: 'subagent/descriptor', data: { label: 'auto-memory-summarize', mode: 'continuable' } }
    const raw = Buffer.concat([header, descriptor].map(event => zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n'))))
    assert.equal(scanZstdFrames(raw).length, 2)
    const text = decodeZstdFrames(raw)
    const head = parseSessionHead(text)
    assert.equal(head.header.id, 'child-1')
    assert.equal(head.descriptor.label, 'auto-memory-summarize')
    assert.equal(decodeZstdFramesHead(raw, 1), JSON.stringify(header) + '\n')
  })

  await check('legacy config true cannot move a completed child or purge its catalog', async () => {
    const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
    const home = root
    const ws = 'workspace'
    const childId = 'child-retired'
    const sessionDir = path.join(home, 'sessions', ws, childId)
    await mkdir(sessionDir, { recursive: true })
    const sessionFile = path.join(sessionDir, 'session.v4.jsonl.zstd')
    const header = { type: 'session', version: 4, id: childId, origin: 'subagent', parentSession: 'parent-1', cwd: home }
    const descriptor = { type: 'subagent/descriptor', data: { label: 'auto-memory-summarize', mode: 'continuable' } }
    await writeFile(sessionFile, Buffer.concat([header, descriptor].map(event => zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n')))))
    const catalogFile = path.join(home, 'storages', 'session_projcache', 'sessions', 'parent.json')
    await mkdir(path.dirname(catalogFile), { recursive: true })
    const catalog = JSON.stringify({ record: { rows: { subagentCatalog: { val: { head: { values: [{ childId }] } } } } } })
    await writeFile(catalogFile, catalog)
    const parent = { session: { id: 'parent-1', header: { cwd: home } }, ctx: { get() {} } }
    const provider = { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true } }
    const subagents = {
      providers: new Map([['spawn', provider]]),
      getProvider(name) { return this.providers.get(name) },
      async startActivation() { return { childId, messageId: 'message-1', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] }), dispose() {} } },
    }
    const engine = new MemoryEngine()
    engine.config = { subagentGcEnabled: true, subagentGcKeepDays: 3, subagentTimeoutSeconds: 240 }
    engine.configLoaded = true
    engine._disposed = false
    engine._workbenchReady = true
    engine._workbenchParent = parent
    engine._readWorkbench = async () => ({})
    engine.wbOwnerOf = () => 'current'
    engine._wbTokenOf = () => ''
    engine.bumpGenFor = async () => {}
    engine._subagents = subagents
    engine._ctxRef = { get: name => name === 'subagents' ? subagents : undefined }
    assert.equal(await engine.runSubagent('fixture', 'auto-memory-summarize', parent), 'done')
    assert.equal(await exists(sessionFile), true)
    assert.equal(await readFile(catalogFile, 'utf8'), catalog)
    assert.equal(await exists(path.join(home, 'subagent-gc-backup')), false)
    const direct = await engine.recycleSubagentSession({ childId, messageId: 'message-1' }, {})
    assert.equal(direct.retired, true)
    const swept = await engine.subagentGcSweep(true)
    assert.equal(swept.retired, true)
    assert.equal(swept.recycled, 0)
    assert.equal(swept.catalogPurged, 0)
    assert.equal(await exists(sessionFile), true)
    assert.equal(await readFile(catalogFile, 'utf8'), catalog)
    assert.equal(await exists(path.join(home, 'subagent-gc-backup')), false)
    await flushDiagnostics()
    const diag = await readFile(path.join(home, 'dsh-auto-memory-diagnose.log'), 'utf8').catch(() => '')
    assert.ok(!diag.includes('subagent gc: recycled session'))
    assert.ok(!diag.includes('subagent gc sweep:'))
  })

  await check('legacy config false remains a no-op and preserves existing backup data', async () => {
    const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
    const home = root
    const backupFile = path.join(home, 'subagent-gc-backup', 'workspace', 'old-child', 'session.v4.jsonl.zstd')
    await mkdir(path.dirname(backupFile), { recursive: true })
    await writeFile(backupFile, 'existing-backup')
    const engine = new MemoryEngine()
    engine.config = { subagentGcEnabled: false, subagentGcKeepDays: 3 }
    engine.configLoaded = true
    const swept = await engine.subagentGcSweep(true)
    assert.equal(swept.retired, true)
    assert.equal(await readFile(backupFile, 'utf8'), 'existing-backup')
    assert.deepEqual(await readdir(path.dirname(backupFile)), ['session.v4.jsonl.zstd'])
    await flushDiagnostics()
  })
} finally {
  if (prior === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = prior
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log(pass + ' PASS / ' + fail + ' FAIL')
if (fail) process.exitCode = 1
