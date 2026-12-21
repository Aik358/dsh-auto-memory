import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const indexUrl = new URL('../../lib/index.js', import.meta.url)
// Keep the complete production scope; expose internals only in this test copy.
// ★P1-2（2026-12-22）：与 audit-engine.mjs 同因 —— 临时副本在 mkdtemp 目录里按临时目录向上找
//   node_modules，解析不到本仓库的裸 peer（@deepseek-ai/dsh-llm）。这里把裸包名改写成从本文件
//   真实解析出的绝对 URL；包缺失/入口坏则当场 ERR_MODULE_NOT_FOUND，不构成「永远绿」假守卫。
const rewriteBare = (specifier) => {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) return null
  try { return import.meta.resolve(specifier) } catch { return null }
}
const rawSource = await readFile(process.env.DAM_STATE_ENGINE_SOURCE || indexUrl, 'utf8')
const source = rawSource.replace(/from '(\.\/[^']+)'/g,
  (_, relative) => 'from ' + JSON.stringify(new URL(relative, indexUrl).href))
  .replace(/from '([^'.:][^']*)'/g, (match, bare) => {
    if (bare.includes('://')) return match
    const url = rewriteBare(bare)
    return url === null ? match : 'from ' + JSON.stringify(url)
  })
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
