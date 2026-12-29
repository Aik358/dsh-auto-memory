import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const indexUrl = new URL('../../lib/index.js', import.meta.url)
// Keep the complete production scope; expose internals only in this test copy.
// ★P1-2（2026-12-22）：临时副本放在 mkdtemp 目录里，裸包名按**临时目录**向上找 node_modules，
//   找不到本仓库的 @deepseek-ai/dsh-llm。这里把裸包名也改写成**从本文件真实解析出来的绝对 URL**：
//   解析走 Node 自带 resolver（import.meta.resolve），包不在/入口坏了就当场抛错 ⇒ 不是「永远绿」的假守卫；
//   它等价于生产环境里 lib/index.js 自己解析同名 specifier 的结果。相对路径改写保持不变。
const rewriteBare = (specifier) => {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) return null
  try { return import.meta.resolve(specifier) } catch { return null }
}
const source = (await readFile(process.env.DAM_AUDIT_ENGINE_SOURCE || indexUrl, 'utf8')).replace(/from '(\.\/[^']+)'/g,
  (_, relative) => 'from ' + JSON.stringify(new URL(relative, indexUrl).href))
  .replace(/import\('(\.\/[^']+)'\)/g, (_, relative) => 'import(' + JSON.stringify(new URL(relative, indexUrl).href) + ')')
  .replace(/from '([^'.:][^']*)'/g, (match, bare) => {
    if (bare.includes('://')) return match
    const url = rewriteBare(bare)
    return url === null ? match : 'from ' + JSON.stringify(url)
  })
const dir = await mkdtemp(path.join(tmpdir(), 'dam-audit-module-'))
let internals
try {
  const file = path.join(dir, 'engine.mjs')
  await writeFile(file, source + '\nexport { MemoryEngine, diag }; export const flushDiagnostics = () => _diagChain;')
  internals = await import(pathToFileURL(file).href)
} finally { await rm(dir, { recursive: true, force: true }) }
export const { MemoryEngine, diag, flushDiagnostics, apply, API, createLedgerDocSystemPre } = internals
