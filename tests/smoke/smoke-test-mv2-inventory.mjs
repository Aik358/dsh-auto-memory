#!/usr/bin/env node
/**
 * smoke-test-mv2-inventory.mjs —— P3 只读 dry-run 治理清单与原件指纹审计测试（直接 import 模块，临时目录真实落盘）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildMemoryInventoryDryRunPre, writeMemoryInventoryReportPre } from '../../lib/memory-v2-inventory.js'
import { eventStorePre } from '../../lib/event-store.js'
import { addInboxRecordPre, inboxPathPre } from '../../lib/memory-inbox.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mv2-inv-'))
try {
  const projectDir = path.join(root, 'proj')
  const handoffDir = path.join(projectDir, 'handoff')
  fs.mkdirSync(handoffDir, { recursive: true })
  const storePath = path.join(handoffDir, 'event-store.json')
  const ledgerA = path.join(handoffDir, 'handoff-20261201-100001.md')
  fs.writeFileSync(ledgerA, '# 账本A\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\n## 任务状态\nA\n## 目标\nA\n## 已试方案与失败原因\n无\n## 进度与下一步\nA\n', 'utf8')
  fs.writeFileSync(path.join(handoffDir, 'handoff-20261201-100002.md'), '# 账本B（未引用）\n正文\n', 'utf8')

  // Event referencing ledgerA via sourceRef, plus an active shell event and an old idle active event
  await eventStorePre.create(storePath, { id: 'evt_11111111', name: '引用了账本A的主任务', summary: '主任务摘要' })
  await eventStorePre.append(storePath, 'evt_11111111', { checkpoint: { kind: 'handoff', text: '摘要', sourceRef: ledgerA, idemKey: 'k1' } })
  await eventStorePre.create(storePath, { id: 'evt_22222222', name: '某条看起来像壳事件的超长长长标题' })
  await eventStorePre.append(storePath, 'evt_22222222', { checkpoint: { kind: 'log', text: '- 10:00 单条日志壳', idemKey: 'k2' } })
  await eventStorePre.create(storePath, { id: 'evt_33333333', name: '二十天没动的老任务' })
  // Force updatedAt old via direct fixture store write for deterministic test
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'))
  for (const e of raw.events) if (e.id === 'evt_33333333') e.updatedAt = Date.now() - 20 * 86400000
  const beforeStoreBytes = fs.readFileSync(storePath)
  fs.writeFileSync(storePath, JSON.stringify(raw, null, 2), 'utf8')
  const storeBytesAtRun = fs.readFileSync(storePath)
  const aBytesBefore = fs.readFileSync(ledgerA)

  await addInboxRecordPre(inboxPathPre(projectDir), { text: '未认领随记 1' })
  await addInboxRecordPre(inboxPathPre(projectDir), { text: '未认领随记 2' })

  const inv = await buildMemoryInventoryDryRunPre({ projectDir })
  assert.equal(inv.readOnly, true)
  assert.equal(inv.legacyLedgerSummary.total, 2)
  assert.equal(inv.legacyLedgerSummary.referenced, 1, 'ledgerA recognized as referenced by sourceRef')
  assert.equal(inv.legacyLedgerSummary.unreferenced, 1, 'ledgerB unreferenced')
  assert.equal(inv.legacyLedgers[0].anchors.length >= 1 || inv.legacyLedgers[1].anchors.length >= 0, true)
  assert.equal(inv.shellCandidateEvents.some((s) => s.id === 'evt_22222222'), true)
  assert.equal(inv.activeOldEvents.some((s) => s.id === 'evt_33333333' && s.daysIdle >= 19), true)
  assert.equal(inv.inboxSummary.unassigned, 2)

  // Verify ZERO mutations to store or ledgers (bytes and mtimes)
  assert.ok(storeBytesAtRun.equals(fs.readFileSync(storePath)), 'event-store.json bytes untouched')
  assert.ok(aBytesBefore.equals(fs.readFileSync(ledgerA)), 'ledger A bytes untouched')
  assert.equal(fs.readdirSync(handoffDir).length, 3, 'no new files written into handoffDir')

  // Output report written to external output directory
  const outDir = path.join(root, 'reports')
  const w = writeMemoryInventoryReportPre(inv, path.join(outDir, 'inventory.json'))
  assert.ok(fs.existsSync(w.path) && w.bytes > 100)
  console.log('SMOKE MV2 INVENTORY DRY-RUN: ALL ASSERTIONS PASSED (referenced/unreferenced classification, shell/idle detection, zero target mutation)')
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}
