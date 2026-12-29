// From repository root, run with Node 24.18+ and the isolated D-drive environment in FINAL-P0-SPEC.md.
// This test never patches the event filters or changes repository files.
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'

const root = path.join('D:/mv2-research-output/tmp', 'p0-recall-fallback-selftest-' + process.pid)
for (const sub of ['', '/tmp', '/dsh-home', '/profile']) fs.mkdirSync(path.join(root, sub), { recursive: true })
for (const [key, val] of Object.entries({
  TEMP: path.join(root, 'tmp'), TMP: path.join(root, 'tmp'), TMPDIR: path.join(root, 'tmp'),
  DSH_HOME: path.join(root, 'dsh-home'), USERPROFILE: path.join(root, 'profile'),
})) { process.env[key] = val }
const ix = pathToFileURL(path.resolve('lib/index.js')).href
const unified = new URL('./recall-unified.js', ix).href
const hook = registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (url === ix) return { ...result, source: String(result.source) + '\nexport { MemoryEngine };\n' }
    if (url !== unified) return result
    const source = String(result.source)
    const decl = 'export async function recallMemoryUnifiedMain('
    assert.equal(source.split(decl).length, 2)
    return { ...result, source: source.replace(decl, 'async function originalRecall(') +
      '\nexport async function recallMemoryUnifiedMain(engine) {\n' +
      '  engine.forcedFailures++\n  throw new Error("forced-unified-failure")\n}\n' }
  }
})
let MemoryEngine
try { ({ MemoryEngine } = await import(ix)) } finally { hook.deregister() }

const tmp = path.join(root, 'fixture-store')
const handoffDir = path.join(tmp, 'handoff')
const file = path.join(handoffDir, 'event-store.json')
const id = 'evt_f00d1010'
const token = 'quartzvega937'
const failures = []
try {
  fs.mkdirSync(handoffDir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ schema: 1, events: [{
    id, name: 'fixture', status: 'active', sections: {}, updatedAt: 1700000000000,
    checkpoints: [{ kind: 'progress', at: 1700000000000, text: 'evidence ' + token }]
  }] }), { flag: 'wx' })
  for (const scope of ['memory', 'all']) for (const format of ['l0', 'full']) {
    const engine = Object.create(MemoryEngine.prototype)
    const calls = { workspaces: 0, external: 0, sessions: 0 }
    const empty = async () => []
    const spy = key => async () => { calls[key]++; return [] }
    Object.defineProperty(engine, 'state', { value: { ws: tmp } })
    Object.assign(engine, {
      config: { ledgerDocEnabled: false, handoffEnabled: false, autoRecallEnabled: false },
      configLoaded: true, forcedFailures: 0, _recallStats: null,
      _semanticRankBest: null, _jsSemanticRank: null,
      resolvePaths: async () => ({
        ws: tmp, projectDir: tmp, handoffDir, reflectDir: tmp,
        notesPath: path.join(tmp, 'MEMORY.md'), userFile: path.join(tmp, 'user.md')
      }),
      listDailyLogs: empty, listReflections: empty, searchHandoffCorpus: empty,
      discoverWorkspaces: spy('workspaces'), searchSessionHistory: spy('sessions'),
      external: { search: spy('external') }
    })
    const agent = { session: { id: 'isolated', header: { cwd: tmp } } }
    const output = await engine.recall(token, 8, agent, scope, { format })
    // The query is echoed even for misses. Assert the actual event ID in a result row.
    const hit = output.includes(format === 'l0' ? '[' + id + ']' : 'event://' + id)
    const marked = output.includes('[降级]')
    console.log((hit && marked && engine.forcedFailures === 1 && !Object.values(calls).some(Boolean) ? '  PASS ' : '  FAIL ') + scope + '/' + format + ' 保留事件命中且只读本地、带降级标志'); console.log('    ' + JSON.stringify({ forced: engine.forcedFailures, hit, marked, ...calls }))
    if (engine.forcedFailures !== 1 || !hit || !marked || Object.values(calls).some(Boolean)) {
      failures.push(scope + '/' + format)
    }
  }
  assert.deepEqual(failures, [], 'Unified failure must preserve local events and scope')
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
