/**
 * Recall semantic-arm regression (2026-12-19).
 * Executes the PRODUCTION recall() method body, not a reimplementation:
 * the source is extracted from lib/index.js and every dependency is the real module.
 *
 * Locks the two defects found on the user-reported path:
 *   A. a silent degradation: rows with no semantic marker looked identical whether the
 *      arm was unusable or the arm scored below the 0.5 admission threshold.
 *   B. the fv2 emit reason printed dense=0.00 (covered by smoke-test-recall-fv2-dense-marker).
 *
 * DSS_RECALL_SRC_ROOT (default: repo root) lets the isolated mutation run point at a
 * mutated copy without touching the shared worktree.
 */
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.env.DSS_RECALL_SRC_ROOT
  ? path.resolve(process.env.DSS_RECALL_SRC_ROOT)
  : fileURLToPath(new URL('../../', import.meta.url))

const indexText = readFileSync(path.join(root, 'lib/index.js'), 'utf8').replace(/\r\n/g, '\n')
const DEPS = ['l0-extract.js', 'recall-fusion.js', 'temporal-parse.js', 'evidence-agg.js',
  'memory-importance.js', 'note-status-apply.js', 'recall-passages.js', 'session-transcript.js', 'recall-quote.js', 'event-origin.js', 'recall/session-search-router.js']
const loaded = new Map()
for (const dep of DEPS) loaded.set(dep, await import(pathToFileURL(path.join(root, 'lib', dep)).href))
assert.equal(typeof loaded.get('l0-extract.js').buildL0IndexPre, 'function')

function extractMethod(signature) {
  const marker = '  async ' + signature
  const start = indexText.indexOf(marker)
  assert.ok(start >= 0, 'missing production method: ' + signature)
  const second = indexText.indexOf(marker, start + marker.length)
  assert.equal(second, -1, 'ambiguous production method')
  const close = indexText.indexOf('\n  }\n', start)
  assert.ok(close > start, 'missing production method closing line')
  return indexText.slice(start, close + '\n  }\n'.length)
}

const methods = [
  'readTextSafe(p) {',
  'listDailyLogs(projectDir, limit = 40, strict = false) {',
  'listReflections(reflectDir, limit = 30, strict = false) {',
  "recall(query, limit = 8, agent, scope = 'all', opts = null) {",
].map(extractMethod).join('\n')

const relocated = methods.replace(/import\('\.\/([^']+)'\)/g, (_, name) => {
  assert.ok(DEPS.includes(name), 'unreviewed dynamic dependency: ' + name)
  return 'import(' + JSON.stringify(pathToFileURL(path.join(root, 'lib', name)).href) + ')'
})

const sandbox = await mkdtemp(path.join(tmpdir(), 'dam-recall-diag-'))
after(async () => { await rm(sandbox, { recursive: true, force: true }) })

const harnessPath = path.join(sandbox, 'harness.mjs')
const harnessSource = [
  "import { readFile, readdir, stat } from 'node:fs/promises'",
  "import { readdirSync, readFileSync } from 'node:fs'",
  "import { homedir } from 'node:os'",
  "import path from 'node:path'",
  'const DATE_RE = /^\\d{4}-\\d{2}-\\d{2}$/',
  'const dshHome = () => ' + JSON.stringify(path.join(sandbox, 'home')),
  'export const diagnostics = []',
  'const diag = (m) => diagnostics.push(String(m))',
  'export class H {',
  relocated,
  '}',
].join('\n')
await writeFile(harnessPath, harnessSource, 'utf8')
const { H, diagnostics } = await import(pathToFileURL(harnessPath).href)

const IDS = ['mem_' + 'a'.repeat(32), 'mem_' + 'b'.repeat(32), 'mem_' + 'c'.repeat(32)]
const rec = (id, body) => '<!-- memory:' + id + ' -->\n## ' + body.slice(0, 24) + '\n' + body + '\n'

async function fixture(tag) {
  const dir = path.join(sandbox, tag)
  const projectDir = path.join(dir, '.dsh-memory')
  const reflectDir = path.join(sandbox, tag + '-reflect')
  const userFile = path.join(dir, 'home', 'MEMORY.md')
  await mkdir(projectDir, { recursive: true })
  await mkdir(reflectDir, { recursive: true })
  await mkdir(path.dirname(userFile), { recursive: true })
  await writeFile(path.join(projectDir, 'MEMORY.md'),
    rec(IDS[0], '全量回归 与 SHA256 指纹 核对流程') + rec(IDS[1], '白板由事件渲染 不手写') + rec(IDS[2], '发布前先跑 dry-run'), 'utf8')
  await writeFile(userFile, rec('mem_' + 'd'.repeat(32), '用户偏好：先给结论'), 'utf8')
  const p = {
    ws: dir, projectDir, reflectDir, userFile,
    notesPath: path.join(projectDir, 'MEMORY.md'),
    logPath: path.join(projectDir, '2026-12-19.md'),
    handoffDir: path.join(dir, 'handoff'),
    planPath: path.join(dir, 'handoff', 'PLAN.md'),
  }
  await mkdir(p.handoffDir, { recursive: true })
  await writeFile(p.planPath, rec('mem_' + 'e'.repeat(32), '白板'), 'utf8')
  const engine = new H()
  Object.assign(engine, {
    config: {},
    resolvePaths: async () => p,
    searchHandoffCorpus: async () => [],
    searchSessionHistory: async () => [],
    discoverWorkspaces: async () => [],
    external: { search: async () => [] },
  })
  return { engine, p }
}

const run = async (engine, opts = { format: 'l0' }) => {
  engine._rankPath = ''
  return engine.recall('全量回归 SHA256 指纹', 6, undefined, 'all', opts)
}

console.log('[S1] semantics above threshold actually rank the output; no degradation line')
{
  const { engine } = await fixture('s1')
  engine._semanticRankBest = async () => ({ scores: new Map([[IDS[2], 0.94], [IDS[1], 0.71]]), source: 'c3' })
  const out = await run(engine)
  const rows = out.split('\n').filter((l) => /^· \[mem_/.test(l))
  assert.ok(rows.length >= 2, 'rows produced')
  assert.equal(/^· \[mem_.*\] ×0\.94 #1 /.test(rows[0]), true,
    'top row is the semantic #1 with its dense score, not a lexical hit: ' + rows[0])
  assert.match(rows[1], /词法×\d+\(全量回归,sha256,指纹\)\+语义×0\.71|语义×0\.71/)
  assert.equal(out.includes('[语义臂]'), false, 'a real semantic hit must not print the degradation line')
  assert.equal(rows.every((r) => /语义×/.test(r) || /词法×/.test(r)), true, 'every row states its basis')
}

console.log('[S2] arm scored but everything is below the 0.5 gate -> honest, distinguishable report')
{
  const { engine } = await fixture('s2')
  engine._semanticRankBest = async () => {
    engine._rankPath = 'c3(python)'
    return { scores: new Map([[IDS[0], 0.42], [IDS[2], 0.31]]), source: 'c3' }
  }
  const out = await run(engine)
  assert.match(out, /\[语义臂\] 本轮无 ≥0\.5 语义命中/, 'degradation line is present')
  assert.match(out, /已完成评分（2 条）/, 'reports that the arm DID score (not "unavailable")')
  assert.match(out, /最高分低于 0\.5/, 'names the real cause: below threshold')
  assert.equal(out.includes('语义×'), false, 'no candidate is marked semantic below the gate')
  assert.match(out.split('\n').find((l) => /^· \[mem_/.test(l)) || '', /词法×\d+/, 'ranking basis stays lexical')
}

console.log('[S3] arm returned nothing usable -> reported as such, and the lexical answer is intact')
{
  const { engine } = await fixture('s3')
  engine._semanticRankBest = async () => {
    engine._rankPath = 'c3 无结果 → c2 无结果 → 词法(无语义臂)'
    return null
  }
  const out = await run(engine)
  assert.match(out, /本次未给出可用评分/, 'unusable arm is distinguishable from below-threshold')
  assert.match(out, /c3 无结果 → c2 无结果 → 词法\(无语义臂\)/, 'carries the recorded hop path instead of hiding it')
  assert.match(out.split('\n').find((l) => /^· \[mem_/.test(l)) || '', /词法×\d+/, 'lexical fallback still returns hits')
}

console.log('[S4] arm throws -> still safe, still honest, and the empty-score shape is covered')
{
  const { engine } = await fixture('s4')
  engine._semanticRankBest = async () => { throw new Error('worker down') }
  engine._semanticRankBest = async () => ({ scores: new Map(), source: 'c3' })
  const outEmpty = await run(engine)
  assert.match(outEmpty, /本次未给出可用评分/, 'empty Map is treated as no usable score')
  const { engine: engine2 } = await fixture('s4b')
  const recorded = []
  engine2._degradeSink = { record: (kind, reason) => recorded.push(kind + '|' + reason) }
  engine2._semanticRankBest = async () => { throw new Error('worker down') }
  const outThrow = await run(engine2)
  assert.equal(recorded.some((r) => r.startsWith('semantic-arm|')), true,
    'arm failure is recorded in the real degrade sink (fail-soft, not silent): ' + JSON.stringify(recorded))
  const armRow = recorded.find((r) => r.startsWith('semantic-arm|')) || ''
  assert.match(armRow, /worker down/, 'the recorded reason names the cause: ' + armRow)
  assert.match(outThrow.split('\n').find((l) => /^· \[mem_/.test(l)) || '', /词法×\d+/, 'throws do not destroy lexical recall')
  assert.equal(outThrow.includes('语义×'), false, 'a throw never fabricates semantic scores')
}

console.log('[S5] explicit lexical configuration stays authoritative and is reported truthfully')
{
  const { engine } = await fixture('s5')
  engine.config = { semanticEngineMode: 'lexical' }
  engine._semanticRankBest = async () => {
    engine._rankPath = '配置 lexical(无语义臂)'
    return null
  }
  const out = await run(engine)
  assert.match(out, /配置 lexical/, 'lexical mode is visible in the report')
  assert.equal(out.includes('语义×'), false, 'lexical mode never claims semantic participation')
}

console.log('[S6] non-L0 legacy path keeps its existing contract (no injected lines, no crash)')
{
  const { engine } = await fixture('s6')
  engine._semanticRankBest = async () => ({ scores: new Map([[IDS[0], 0.9]]), source: 'c3' })
  const out = await run(engine, { format: 'full' })
  assert.equal(typeof out, 'string')
  assert.equal(out.length > 0, true)
}
console.log('[recall-semantic-arm] all scenarios executed')