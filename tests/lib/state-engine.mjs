import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const indexUrl = new URL('../../lib/index.js', import.meta.url)
// Keep the complete production scope; expose internals only in this test copy.
const rawSource = await readFile(process.env.DAM_STATE_ENGINE_SOURCE || indexUrl, 'utf8')
const source = rawSource.replace(/from '(\.\/[^']+)'/g,
  (_, relative) => 'from ' + JSON.stringify(new URL(relative, indexUrl).href))
const engineInit = /^([ \t]*)engine = new MemoryEngine\(\)\r?$/gm
if ([...source.matchAll(engineInit)].length !== 1) throw new Error('test engine init anchor must occur exactly once')
const testSource = source.replace(engineInit, '$1engine = (__testEngine = new MemoryEngine())')
const dir = await mkdtemp(path.join(tmpdir(), 'dam-audit-module-'))
let internals
try {
  const file = path.join(dir, 'engine.mjs')
  await writeFile(file, 'let __testEngine\n' + testSource + '\nexport { MemoryEngine, diag }; export const flushDiagnostics = () => _diagChain; export const getTestEngine = () => __testEngine;')
  internals = await import(pathToFileURL(file).href)
} finally { await rm(dir, { recursive: true, force: true }) }
export const { MemoryEngine, diag, flushDiagnostics, getTestEngine, apply, API } = internals
