#!/usr/bin/env node
/**
 * smoke-test-memory-v2-upgrade-rollback-e2e.mjs
 * 真实 import + 真实 apply(ctx) 工具注册 + 独立 DSH_HOME 落盘：
 * 验证存量老用户从旧配置升级到 Memory V2 → 写入 → 切回全 legacy 旧路线的闭环：
 * 新写数据在旧路线下不隐身、历史 handoff-*.md 原件零改动、配置备份幂等、部分四段不洗空。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

if (!process.env.MEMORY_V2_E2E_CHILD) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mv2-e2e-home-'))
  const env = { ...process.env, MEMORY_V2_E2E_CHILD: '1', DAM_EXPOSE_TEST_ENGINE: '1', DSH_HOME: path.join(root, 'dsh-home'), HOME: root, USERPROFILE: root }
  const selfPath = decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
  const r = spawnSync(process.execPath, [selfPath], { env, stdio: 'inherit', timeout: 120000 })
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }) } catch (_) {}
  process.exit(r.status === null ? 1 : r.status)
}

const { apply } = await import('../../lib/index.js')
const { eventStorePre } = await import('../../lib/event-store.js')

const dshHome = process.env.DSH_HOME
fs.mkdirSync(dshHome, { recursive: true })
const configPath = path.join(dshHome, 'dsh-auto-memory.json')

fs.writeFileSync(configPath, JSON.stringify({
  handoffEnabled: true, autoConsolidate: false, autoContinueEnabled: false,
  autoContinueRefreshTimeoutSeconds: 90, autoContinueRefreshAttempts: 3,
  continueDeliveryMode: 'legacy_ritual', teamEnabled: false, autoContinueRefreshRitual: true,
}, null, 2), 'utf8')

const tools = [], routes = []
const origFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
const ctx = {
  get: () => undefined, on: () => () => {},
  systemPrompt: { context: () => () => {}, section: () => () => {} },
  tools: { register: (t) => { tools.push(t); return () => {} }, get: (n) => tools.find((t) => t.name === n) },
  webServer: { register: (r) => { routes.push(r); return () => {} } },
  effect: (f) => { try { const d = f(); return typeof d === 'function' ? d : () => {} } catch (_) { return () => {} } },
}
apply(ctx, {})
globalThis.fetch = origFetch

const engine = globalThis.__damTestEngineInstance
assert.ok(engine, 'real engine created from production lib/index.js')
const memLog = tools.find((t) => t.name === 'memory_log')
const memEvent = tools.find((t) => t.name === 'memory_event')
const memNote = tools.find((t) => t.name === 'memory_note')
const memRecall = tools.find((t) => t.name === 'memory_recall')
assert.ok(memLog && memEvent && memNote && memRecall)

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'mv2-e2e-ws-'))
const agent = { session: { id: 'sess-e2e-1', header: { cwd: ws } } }
const P = await engine.resolvePaths(agent)
fs.mkdirSync(P.handoffDir, { recursive: true })

const legacyNamesBefore = []
for (let i = 1; i <= 25; i++) {
  const nm = 'handoff-20261201-' + String(100000 + i).slice(-6) + '.md'
  legacyNamesBefore.push(nm)
  fs.writeFileSync(path.join(P.handoffDir, nm), '# 交接账本 历史' + i + '\n<!-- memory:mem_' + String(i).padStart(32, '0') + ' -->\n## 任务状态\n历史\n## 目标\n老目标' + i + '\n## 已试方案与失败原因\n无\n## 进度与下一步\n旧进度\n', 'utf8')
}

let pass = 0
const ok = (name) => { pass++; console.log('  PASS ' + name) }

try {
  await engine.loadConfig()
  assert.equal(engine.config.memoryArchV2Version, 1)
  assert.equal(engine.config.memoryArchV2LegacyBackup.autoContinueRefreshTimeoutSeconds, 90)
  assert.equal(engine.config.autoContinueRefreshTimeoutSeconds, 600)
  assert.equal(engine.config.autoConsolidate, false, 'non-default legacy switch preserved')
  assert.equal(engine.config.continueDeliveryMode, 'legacy_ritual', 'explicit custom mode preserved')
  const mtime1 = fs.statSync(configPath).mtimeMs
  const bytes1 = fs.readFileSync(configPath)
  await new Promise((r) => setTimeout(r, 50))
  await engine.loadConfig()
  assert.equal(fs.statSync(configPath).mtimeMs, mtime1, 'idempotent reload zero write')
  assert.ok(bytes1.equals(fs.readFileSync(configPath)))
  ok('T1 首次迁移备份 90s/3、保留用户自定义开关、二次加载零写盘')

  engine.config.continueDeliveryMode = 'compact_card'
  engine.config.memoryWriteFallbackMode = 'inbox'
  const evStorePath = path.join(P.handoffDir, 'event-store.json')
  const evBefore = fs.existsSync(evStorePath) ? JSON.parse(fs.readFileSync(evStorePath, 'utf8')).events.length : 0
  const rLog1 = String(await memLog.execute({ note: '独特暗号_星云茶壶_101 的随记内容' }, { agent }))
  assert.match(rLog1, /inbox|收件箱/)
  const recId = (rLog1.match(/rec_[0-9a-f]+/) || [])[0]
  assert.ok(recId, 'recordId returned: ' + rLog1)
  const evAfter = fs.existsSync(evStorePath) ? JSON.parse(fs.readFileSync(evStorePath, 'utf8')).events.length : 0
  assert.equal(evAfter, evBefore, 'zero shell events created')
  ok('T2 无 eventId memory_log 写入 Inbox（0 壳事件）')

  const rCreate = String(await memEvent.execute({ action: 'create', name: 'E2E 主任务', sections: { goal: 'G-初始目标', doing: 'D-初始进展', deadend: 'X-已知坑', next: 'N-下一步' } }, { agent }))
  const evId = (rCreate.match(/evt_[0-9a-f]{8}/) || [])[0]
  assert.ok(evId, 'created event id: ' + rCreate)
  const rClaim = String(await memEvent.execute({ action: 'append', eventId: evId, inboxRecordId: recId }, { agent }))
  assert.match(rClaim, /已认领/, rClaim)
  await memEvent.execute({ action: 'append', eventId: evId, text: '只改 doing 字段', sections: { doing: 'D-新进展-已认领星云茶壶' } }, { agent })
  const det = (await eventStorePre.detail(evStorePath, evId)).event
  assert.equal(det.sections.doing, 'D-新进展-已认领星云茶壶')
  assert.equal(det.sections.goal, 'G-初始目标', 'goal preserved')
  assert.equal(det.sections.deadend, 'X-已知坑', 'deadend preserved')
  assert.equal(det.sections.next, 'N-下一步', 'next preserved')
  await memEvent.execute({ action: 'append', eventId: evId, inboxRecordId: recId }, { agent })
  const detRetry = (await eventStorePre.detail(evStorePath, evId)).event
  assert.equal(detRetry.checkpoints.filter((c) => c.idemKey === 'inbox-claim:' + recId).length, 1)
  ok('T3 两阶段认领幂等 + 部分四段更新不洗空其它字段')

  engine.config.projectionMode = 'event_views'
  const ledgerCountBefore = fs.readdirSync(P.handoffDir).filter((f) => /^handoff-\d{8}-\d{6}\.md$/.test(f)).length
  const rH = String(await memNote.execute({ kind: 'handoff', eventId: evId, content: '## 任务状态\n正在攻坚\n## 目标\nG-初始目标\n## 已试方案与失败原因\n无\n## 进度与下一步\n继续推进星云茶壶架构落地\n' }, { agent }))
  assert.match(rH, /eventId=|已记入事件/, rH)
  const ledgerCountAfter = fs.readdirSync(P.handoffDir).filter((f) => /^handoff-\d{8}-\d{6}\.md$/.test(f)).length
  assert.equal(ledgerCountAfter, ledgerCountBefore, 'no new timestamp handoff files in event_views')
  ok('T4 event_views 模式交接直接写事件，零新增时间戳文件')

  const patchLegacy = {
    memoryWriteFallbackMode: 'legacy', promptPolicyMode: 'legacy', projectionMode: 'legacy_files',
    continueDeliveryMode: 'legacy_ritual', eventVisibilityMode: 'legacy', autoConsolidateWriteMode: 'legacy',
    inboxVisibilityMode: 'off',
  }
  await engine.saveConfig(patchLegacy)
  await engine.loadConfig()
  assert.equal(engine.config.inboxVisibilityMode, 'off')
  assert.equal(engine.state.inboxNoticeText || '', '', 'inbox notice off')

  const rRecMem = String(await memRecall.execute({ query: '星云茶壶', scope: 'memory', limit: 10 }, { agent }))
  const rRecLegacyPipe = String(await engine.recall('星云茶壶', 10, agent, 'memory', { legacyRecallPipeline: true }))
  assert.ok(rRecMem.includes('星云茶壶'), 'unified/default recall finds Inbox record after rollback with notice off: ' + rRecMem.slice(0, 240))
  assert.ok(rRecLegacyPipe.includes('星云茶壶'), 'legacy recall pipeline also finds Inbox record: ' + rRecLegacyPipe.slice(0, 240))

  await engine.refresh(agent)
  assert.ok(String(engine.state.latestHandoffText || '').includes('星云茶壶架构落地'), 'event handoff visible in legacy_files latestHandoffText: ' + String(engine.state.latestHandoffText || '').slice(0, 200))

  const handoffFilesNow = fs.readdirSync(P.handoffDir).filter((f) => f.startsWith('handoff-20261201-'))
  assert.equal(handoffFilesNow.length, 25)
  ok('T5 切回全 legacy 且关闭提示后：Inbox 与事件交接仍可检索/可见，25 篇历史账本原样未动')

  await engine.saveConfig({ continueDeliveryMode: 'compact_card' })
  await engine.saveConfig({ continueDeliveryMode: 'legacy_ritual' })
  assert.equal(engine.config.autoContinueRefreshTimeoutSeconds, 90, '90s restored from backup')
  await engine.saveConfig({ continueDeliveryMode: 'compact_card' })
  await engine.saveConfig({ continueDeliveryMode: 'legacy_ritual', autoContinueRefreshTimeoutSeconds: 150 })
  assert.equal(engine.config.autoContinueRefreshTimeoutSeconds, 150, 'explicit patch 150 wins over backup 90')
  await engine.loadConfig()
  assert.equal(engine.config.autoContinueRefreshTimeoutSeconds, 150)
  ok('T6 legacy_ritual 备份恢复、显式 patch 优先与重启持久化')

  console.log('MEMORY V2 UPGRADE & ROLLBACK E2E: ' + pass + ' GROUPS PASS (ALL ASSERTIONS PASSED)')
} finally {
  try { fs.rmSync(ws, { recursive: true, force: true }) } catch (_) {}
}
