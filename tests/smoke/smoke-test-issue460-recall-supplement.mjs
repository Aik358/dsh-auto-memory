import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { startRecallHost } from '../lib/pr420-host.mjs'
import { MemoryDocumentStore } from '../../lib/memory-writer.js'

const root = await fs.mkdtemp(path.join(tmpdir(), 'dam-460-'))
let fixture, sidecar
try {
  fixture = await startRecallHost(root, { semanticEngineMode: 'python' })
  const { engine, agent, paths } = fixture
  engine.discoverWorkspaces = async () => []
  engine.external = { search: async () => [], discover: async () => [] }
  const memoryId = n => 'mem_' + n.toString(16).padStart(32, '0')
  const [first, second, covered, absent, user, old, reflection, foreign] = Array.from({ length: 8 }, (_, i) => memoryId(i + 1))
  const entry = (id, title) => '<!-- memory:' + id + ' -->\n## ' + title + '\nA synthetic fixture body.\n'
  const write = async (file, body) => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, body)
  }
  const earlier = days => new Date(Date.parse(path.basename(paths.logPath, '.md') + 'T12:00:00Z') - days * 86400000).toISOString().slice(0, 10) + '.md'
  const oldFile = path.join(paths.projectDir, earlier(5))
  const refFile = path.join(paths.reflectDir, earlier(9))
  await write(paths.logPath, entry(first, 'First observation') + entry(second, 'Second observation') + entry(covered, 'In the index below top K'))
  await write(paths.notesPath, entry(absent, 'In the catalog with no sidecar'))
  await write(paths.userFile, entry(user, 'Authorized user guidance'))
  const oldText = entry(old, 'Historic decision with distinct wording') + entry(covered, 'Duplicate of an indexed anchor')
  await write(oldFile, oldText)
  await write(refFile, entry(reflection, 'A separate perspective'))
  const writer = new MemoryDocumentStore({ sidecarDir: path.join(root, 'memory', 'index', 'files') })
  for (const file of [paths.logPath, paths.userFile]) assert.equal((await writer.rebuildSidecar(file)).ok, true)

  sidecar = engine._pythonSidecar
  let emptyC3 = false
  let confirmedVersion = true
  const workerScopes = new Set()
  engine._pythonSidecar = { currentEpoch: () => 'fixture', request: async (type, request) => {
    if (type !== 'recall_rank') return { ok: true, frame: { payload: { accepted: true } } }
    workerScopes.add(request.scope)
    const scores = emptyC3 ? [] : [{ memoryId: foreign, score: 1 }]
    if (!emptyC3 && request.scope === 'Workspace') scores.push({ memoryId: first, score: 0.78 }, { memoryId: second, score: 0.69 })
    return { ok: true, frame: { payload: { scores, miv: confirmedVersion ? request.miv : 'unknown-version' } } }
  } }
  engine._pythonModelReady = async () => true
  engine.preparePythonRecallPre = async () => true
  engine.pythonRuntimeCached = () => ({ chosen: 'fixture' })
  engine.resolveSemanticTier = async () => 'c3'
  engine.semanticAssetProbe = async () => ({ ready: true, filesReady: true })
  const requests = []
  let rankC2 = snapshot => ({ scores: new Map([
    ...snapshot.records.map(record => [record.memoryId, record.memoryId === old ? 0.99 : 0.2]),
    [covered, 1], [absent, 1], [foreign, 1],
  ]) })
  engine._jsSemantic.rank = async snapshot => { requests.push(snapshot); return rankC2(snapshot) }
  const query = 'nonlexical-fixture-query'
  const l0 = (options = {}) => engine.recall(query, 2, agent, 'current', { format: 'l0', ...options })
  const full = () => fixture.request('recall', { query, limit: 2, scope: 'current', sessionId: agent.session.id })
  const expectedMiv = records => 'idx_pre_' + createHash('sha256').update(JSON.stringify(records.map(r => [r.memoryId, r.text]).sort((a, b) => a[0].localeCompare(b[0])))).digest('hex').slice(0, 32)

  const response = await full()
  assert.equal(response.status, 200)
  assert.deepEqual(response.data.hits.map(hit => [hit.memoryId, hit.semanticSource, hit.semanticRank]), [[first, 'c3', 1], [old, 'c2', 2]])
  const oldHit = response.data.hits[1]
  assert.equal(oldHit.score, 0.99)
  assert.equal(oldHit.sourcePath, oldFile)
  assert.ok(oldHit.lineStart > 0 && oldHit.lineEnd >= oldHit.lineStart)
  assert.match(response.data.result, /#2（C2 补排）/)
  assert.deepEqual(requests[0].records.map(record => record.memoryId), [old, reflection])
  assert.equal(requests[0].memoryIndexVersion, expectedMiv(requests[0].records))
  assert.deepEqual([...workerScopes].sort(), ['User', 'Workspace'])
  assert.equal(engine._rankCoverage.c3Covered, 4)
  assert.equal(engine._rankCoverage.c3Scored, 2)
  assert.equal(engine._rankCoverage.c2Scored, 2)
  assert.equal(engine._rankCoverage.partial, true, 'the unproven record does not count as covered')
  assert.equal(engine._rankPath, 'c3(python)')

  const mixed = await l0()
  assert.match(mixed, new RegExp(first + '\\] ×0.78 #1'))
  assert.match(mixed, new RegExp(old + '\\] ×0.99 #2 .*C2 补排'))
  const legacy = await l0({ fusion: 'legacy' })
  assert.ok(legacy.includes(old) && legacy.indexOf(first) < legacy.indexOf(old), 'legacy breaks lexical ties by dense rank')
  assert.ok(!mixed.includes(second) && !mixed.includes(covered) && !mixed.includes(absent) && !mixed.includes(foreign))

  const count = requests.length
  confirmedVersion = false
  const pure = await l0()
  assert.match(pure, new RegExp(first))
  assert.ok(pure.includes(second) && !pure.includes(old) && !pure.includes('补排'))
  assert.equal(requests.length, count, 'an unconfirmed version cannot prove a supplement candidate')
  confirmedVersion = true
  const healthyC2 = rankC2
  rankC2 = () => null
  assert.equal(await l0(), pure, 'unavailable C2 preserves the pure C3 result')
  rankC2 = snapshot => ({ scores: new Map(snapshot.records.map(record => [record.memoryId, 0.1])) })
  assert.equal(await l0(), pure, 'scores below the existing threshold preserve the pure C3 result')
  rankC2 = healthyC2

  await write(oldFile, oldText + Array.from({ length: 85 }, (_, i) => entry(memoryId(i + 100), 'Extra record ' + i)).join(''))
  await l0()
  const bounded = requests.at(-1)
  assert.equal(bounded.records.length, 64)
  assert.equal(bounded.records[1].memoryId, reflection, 'take one record from the next file before filling the batch')
  assert.equal(engine._rankCoverage.c2Eligible, 87)
  assert.equal(engine._rankCoverage.c2Attempted, 64)
  await l0()
  assert.deepEqual(requests.at(-1), bounded, 'the same inputs select the same bounded snapshot and version')

  const realTimeout = engine.withTimeout.bind(engine)
  engine.withTimeout = (pending, ms, fallback) => realTimeout(pending, ms === 3000 ? 5 : ms, fallback)
  let resolveC2
  rankC2 = () => new Promise(resolve => { resolveC2 = resolve })
  assert.equal(await l0(), pure, 'an actual deadline preserves C3')
  const pending = engine._c2RecallSupplement
  const before = requests.length
  assert.equal(await l0(), pure)
  assert.equal(requests.length, before, 'do not queue more supplements while the timed-out one is running')
  resolveC2(healthyC2(bounded))
  await pending
  engine.withTimeout = realTimeout
  rankC2 = healthyC2

  emptyC3 = true
  rankC2 = () => ({ scores: new Map([[old, 0.99]]) })
  assert.match(await l0(), new RegExp(old))
  assert.ok(requests.at(-1).records.some(record => record.memoryId === absent), 'empty C3 retains the existing full C2 fallback')
  assert.equal(engine._rankCoverage, null)
  emptyC3 = false
  engine.config.ledgerDocEnabled = true
  const chunk = {
    chunkId: 'maintenance-fixture', relativePath: 'handoff/fixture.md',
    sourcePath: path.join(paths.handoffDir, 'fixture.md'),
    lineStart: 3, lineEnd: 4, text: 'A maintenance entry mentioning ' + query,
  }
  engine.readLedgerDocForPre = async () => ({ chunks: [chunk], readErrors: [] })
  const withMaintenance = await full()
  assert.match(withMaintenance.data.result, /A maintenance entry mentioning/)
  assert.ok(withMaintenance.data.hits.some(hit => hit.memoryId === old && hit.semanticSource === 'c2'),
    'a matching authorized maintenance chunk must not suppress the regular semantic arm')
  engine.config.ledgerDocEnabled = false
  const countBeforeScopeChecks = requests.length
  for (const scope of ['archive', 'handoff', 'sessions', 'events']) {
    await engine.recall(query, 8, agent, scope, { format: 'full' })
  }
  engine.config.semanticEngineMode = 'lexical'
  const lexical = await engine.recall('distinct', 8, agent, 'current', { format: 'l0' })
  assert.match(lexical, new RegExp(old))
  assert.equal(requests.length, countBeforeScopeChecks)
  console.log('PASS #460 full and L0 recall, rank separation, measured membership, budget, timeout, and scope controls')
} finally {
  if (fixture) {
    fixture.engine._pythonSidecar = sidecar
    await fixture.close()
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
