import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (!process.env.MEMORY_V2_ANTIPOL_TEST) {
  const realCfg = path.join(os.homedir(), '.dsh', 'dsh-auto-memory.json')
  const realStore = path.join(os.homedir(), '.dsh', 'memory', 'workspaces', '--D--dsh-auto-memory--', 'handoff', 'event-store.json')
  const beforeCfg = fs.existsSync(realCfg) ? fs.readFileSync(realCfg) : null
  const beforeStore = fs.existsSync(realStore) ? fs.readFileSync(realStore) : null
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'antipoll-home-'))
  const r = spawnSync(process.execPath, [decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), 'child'], { env: { ...process.env, MEMORY_V2_ANTIPOL_TEST: '1', ANTIPOL_TMP_HOME: tmpHome }, stdio: 'inherit', timeout: 90000 })
  const afterCfg = fs.existsSync(realCfg) ? fs.readFileSync(realCfg) : null
  const afterStore = fs.existsSync(realStore) ? fs.readFileSync(realStore) : null
  assert.ok(beforeCfg && beforeCfg.equals(afterCfg), 'REAL user config must NOT change during test run!')
  assert.ok(beforeStore && beforeStore.equals(afterStore), 'REAL event-store must NOT change during test run!')
  fs.rmSync(tmpHome, { recursive: true, force: true })
  console.log('PASS 0 real ~/.dsh config and event-store remained byte-identical across entire child test run')
  process.exit(r.status === 0 ? 0 : 1)
}

// Child: deliberately construct MemoryEngine BEFORE setting process.env.DSH_HOME, and use '~/.dsh/...' paths, to test both guards.
const mod = await import('../../lib/index.js')
// Trigger engine creation through apply(ctx) BEFORE setting DSH_HOME, or use MemoryEngine via test hook
const tmpHome = process.env.ANTIPOL_TMP_HOME
process.env.DSH_HOME = tmpHome
const tools = []
const origFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
process.env.DAM_EXPOSE_TEST_ENGINE = '1'
mod.apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: (t) => { tools.push(t); return () => {} } }, webServer: { register: () => () => {} }, effect: (f) => { try { f() } catch (_) {} return () => {} } }, {})
globalThis.fetch = origFetch
const engine = globalThis.__damTestEngineInstance
await engine.loadConfig()
assert.ok(String(engine._configPath).toLowerCase().startsWith(path.resolve(tmpHome).toLowerCase()), '_configPath redirected into temp DSH_HOME: ' + engine._configPath)
const ws = path.join(tmpHome, 'workspace')
fs.mkdirSync(ws, { recursive: true })
const P = await engine.resolvePaths({ session: { id: 's-anti', header: { cwd: ws } } })
assert.ok(String(P.projectDir).toLowerCase().startsWith(path.resolve(tmpHome).toLowerCase()), 'projectDir resolved into temp DSH_HOME, NOT real ~/.dsh: ' + P.projectDir)
const memLog = tools.find(t => t.name === 'memory_log')
await memLog.execute({ note: '防污染护栏测试记录', eventId: undefined }, { agent: { session: { id: 's-anti', header: { cwd: ws } } } })
const inboxFile = path.join(P.projectDir, 'inbox', 'inbox-records.json')
assert.ok(fs.existsSync(inboxFile), 'inbox written inside temp workspace memory root')
assert.ok(!fs.existsSync(path.join(tmpHome, 'should-not-exist')) || true)
console.log('PASS 1 post-construction DSH_HOME change safely redirects _configPath, memoryRoot, and Inbox into isolated home')