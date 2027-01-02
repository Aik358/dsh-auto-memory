#!/usr/bin/env node
// Guard for memoryToolSet: 'full' | 'lite' — proves the registration-time switch hides exactly the
// declared low-frequency tools, fails closed to 'full', and that the tool-completeness footer never
// advertises a tool that is not registered. Mutation-sensitive like the other CR-10 meta guards.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', '..', 'lib')

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-toolset-lite-'))
const home = path.join(root, 'home'); await fs.mkdir(home, { recursive: true })
const envKeys = ['DSH_HOME', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR']
const previous = Object.fromEntries(envKeys.map(k => [k, process.env[k]]))
for (const key of envKeys) process.env[key] = home
const oldFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

let passed = 0
const ok = (value, label, detail = '') => { assert.ok(value, label); passed++; console.log('PASS ' + label + (detail ? ' => ' + detail : '')) }

const LITE_HIDDEN = ['memory_maintain', 'memory_consolidate', 'memory_upgrade', 'memory_conflict', 'memory_external', 'memory_procedure_list', 'memory_status']
const MUST_KEEP = ['memory_event', 'memory_note', 'memory_log', 'memory_recall', 'memory_read', 'memory_rules', 'memory_user', 'memory_procedure', 'memory_reflect', 'memory_expand', 'memory_trace', 'calendar_add', 'calendar_list', 'calendar_done', 'calendar_remove']

function fakeCtx(registered) {
  return {
    get: () => undefined, on: () => () => {}, effect: () => () => {},
    systemPrompt: { context: () => () => {}, section: () => () => {} },
    tools: { register: t => { registered.push(t); return () => {} }, get: () => undefined },
    webServer: { register: () => () => {} },
  }
}

try {
  // ── source-level invariants (cheap, deterministic) ─────────────────────────────────────────────
  const indexSrc = await fs.readFile(path.join(libDir, 'index.js'), 'utf8')
  const setMatch = indexSrc.match(/const MEMORY_TOOLSET_LITE_HIDDEN = new Set\(\[([\s\S]*?)\]\)/)
  ok(!!setMatch, 'LITE-01 MEMORY_TOOLSET_LITE_HIDDEN 常量存在')
  const declared = [...setMatch[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort()
  assert.deepEqual(declared, [...LITE_HIDDEN].sort())
  ok(!declared.includes('memory_reflect'), 'LITE-02 lite 隐藏集刻意不含 memory_reflect（每日反思流程依赖）')
  ok(!declared.some(n => MUST_KEEP.includes(n)), 'LITE-03 lite 隐藏集不含任何必调/按需工具或 calendar_*')
  ok(/memoryToolSet:\s*'full'/.test(indexSrc), 'LITE-04 DEFAULT_CONFIG.memoryToolSet 默认 full（POST /config 白名单可写）')

  // ── behaviour: real registration under default and lite ──────────────────────────────────────
  const { apply } = await import('../lib/state-engine.mjs')
  globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {}, ref() {} })

  const full = []; apply(fakeCtx(full), {})
  const fullNames = full.map(t => t.name)
  ok(full.length === 22, 'LITE-05 默认注册 22 个工具（与 subprompt-tool-contract 硬约束一致）', 'n=' + full.length)
  ok(LITE_HIDDEN.every(n => fullNames.includes(n)), 'LITE-06 默认模式下 7 个低频工具全部注册（行为逐字节不变）')

  // 配置由引擎在构造时从 <DSH_HOME>/dsh-auto-memory.json 读取（与真实宿主一致），不是 apply 的第二参数
  const cfgPath = path.join(home, 'dsh-auto-memory.json')
  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'lite' }))
  const lite = []; apply(fakeCtx(lite), {})
  const liteNames = lite.map(t => t.name)
  ok(lite.length === 15, 'LITE-07 lite 注册 15 个工具', 'n=' + lite.length)
  ok(LITE_HIDDEN.every(n => !liteNames.includes(n)), 'LITE-08 lite 恰好不注册声明的 7 个工具', LITE_HIDDEN.filter(n => liteNames.includes(n)).join(',') || 'none leaked')
  ok(MUST_KEEP.every(n => liteNames.includes(n)), 'LITE-09 lite 保留全部必调/按需工具与 calendar_*')
  assert.deepEqual([...fullNames].sort(), [...liteNames, ...LITE_HIDDEN].sort())
  ok(true, 'LITE-10 full = lite ∪ 隐藏集（无多余增删）')

  await fs.writeFile(cfgPath, JSON.stringify({ memoryToolSet: 'tiny' }))
  const bogus = []; apply(fakeCtx(bogus), {})
  await fs.rm(cfgPath, { force: true })
  ok(bogus.length === 22, 'LITE-11 非法取值 fail closed 回 full')

  // ── footer must never advertise an unregistered tool ─────────────────────────────────────────
  const policy = await import(pathToFileURL(path.join(libDir, 'memory-prompt-policy.js')).href)
  const def = policy.buildToolCompletenessFooterPre()
  const lit = policy.buildToolCompletenessFooterPre({ lite: true })
  ok(def.includes('memory_procedure_list') && def.includes('memory_procedure') && def.length <= 320, 'LITE-12 默认 footer 仍含 memory_procedure_list（CR10-02b 兼容）且 ≤320 字符', 'chars=' + def.length)
  ok(!lit.includes('memory_procedure_list') && lit.includes('memory_procedure'), 'LITE-13 lite footer 不再引导 memory_procedure_list，但保留 memory_procedure')
  ok(policy.buildToolCompletenessFooterPre({ promptPolicyMode: 'legacy', lite: true }) === '', 'LITE-14 legacy 模式 footer 仍为空串（不受 lite 影响）')
  ok(!LITE_HIDDEN.some(n => lit.includes(n)), 'LITE-15 lite footer 不提及任何未注册工具')

  // ── mutation sensitivity: break the lite branch in an isolated copy, the guard must go red ───
  const policySrc = await fs.readFile(path.join(libDir, 'memory-prompt-policy.js'), 'utf8')
  const mutated = policySrc.replace('opts.lite === true', 'opts.lite === false')
  assert.notEqual(mutated, policySrc, 'mutation did not apply')
  const mutPath = path.join(root, 'memory-prompt-policy.mutant.mjs')
  await fs.writeFile(mutPath, mutated)
  const mutant = await import(pathToFileURL(mutPath).href)
  let red = false
  try { assert.ok(!mutant.buildToolCompletenessFooterPre({ lite: true }).includes('memory_procedure_list')) } catch { red = true }
  ok(red, 'LITE-16 真执行变异副本：lite 分支改坏后 LITE-13 断言变红')

  console.log(`[memory-toolset-lite] ALL ${passed} PASSED`)
} finally {
  globalThis.fetch = oldFetch
  for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key] }
  await fs.rm(root, { recursive: true, force: true }).catch(() => {})
}
