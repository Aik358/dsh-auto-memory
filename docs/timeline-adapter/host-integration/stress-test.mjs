#!/usr/bin/env node
/**
 * 任务 C · 大数据量只读压测（本机可重复运行）。
 *
 * 覆盖：
 *   1) 大事件库（5000 事件 + 检查点 + 四段）读取与 limit 截断；
 *   2) 大 Timeline 视图（100 树 × 500 任务 = 50,000 任务）归一化；
 *   3) 大量坏记录 warning 上限与 dropped 计数（不崩溃、不静默吞错）。
 *
 * 用法：node docs/timeline-adapter/host-integration/stress-test.mjs
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  readAutoMemoryEventsPre,
  normalizeTimelineViewPre,
  buildTimelineAdapterViewPre,
} from '../../../lib/timeline-adapter.js'

const results = []
function record(name, ms, detail) {
  results.push({ name, ms: Math.round(ms * 10) / 10, detail })
  console.log('[STRESS] ' + name + ': ' + Math.round(ms) + 'ms ' + JSON.stringify(detail))
}

const dir = await mkdtemp(path.join(tmpdir(), 'task-c-stress-'))
try {
  // 1) 5000 事件大库
  const events = []
  for (let i = 0; i < 5000; i++) {
    events.push({
      id: 'evt_' + String(i).padStart(8, '0'),
      name: '压力事件 ' + i,
      summary: '压力测试摘要 ' + i + ' ' + 'x'.repeat(80),
      status: i % 3 === 0 ? 'active' : (i % 3 === 1 ? 'paused' : 'closed'),
      kind: i % 2 === 0 ? 'ledger' : 'project',
      confidence: 'high',
      createdAt: 1797600000000 + i * 1000,
      updatedAt: 1797600500000 + i * 1000,
      startMs: 1797600000000 + i * 1000,
      endMs: 1797600500000 + i * 1000,
      sections: { goal: '目标 ' + i, doing: '进行 ' + i, deadend: '', next: '下一步 ' + i },
      checkpoints: [
        { at: 1797600100000 + i, kind: 'log', text: '检查点文本 ' + i, goal: 'G' + i, state: 'S' + i, dead: '', next: 'N' + i },
        { at: 1797600200000 + i, kind: 'log', text: '检查点文本二 ' + i, goal: 'G' + i, state: 'S' + i, dead: '', next: 'N' + i },
      ],
      members: ['m1', 'm2', 'm3'],
      outcomes: ['o1', 'o2'],
    })
  }
  const storePath = path.join(dir, 'event-store.json')
  const storeRaw = JSON.stringify({ schema: 'v4_event_store_v2', events })
  await writeFile(storePath, storeRaw)
  const storeMB = Buffer.byteLength(storeRaw) / 1024 / 1024

  let t0 = performance.now()
  const limited = await readAutoMemoryEventsPre(storePath)
  record('events:default-limit', performance.now() - t0, {
    storeMB: Number(storeMB.toFixed(2)),
    total: limited.total,
    returned: limited.returned,
    truncated: limited.truncated,
    skipped: limited.skipped,
  })
  if (limited.total !== 5000 || limited.returned !== 200 || limited.truncated !== true) {
    throw new Error('default limit assertion failed: ' + JSON.stringify({ total: limited.total, returned: limited.returned, truncated: limited.truncated }))
  }

  t0 = performance.now()
  const full = await readAutoMemoryEventsPre(storePath, { limit: 5000 })
  record('events:limit-5000', performance.now() - t0, {
    returned: full.returned,
    truncated: full.truncated,
    latestCheckpointAt: full.events[4999].latestCheckpoint.at,
  })
  if (full.returned !== 5000 || full.truncated !== false) throw new Error('limit-5000 assertion failed')

  // 2) 50,000 任务的大 Timeline 视图
  const trees = []
  for (let t = 0; t < 100; t++) {
    const tasks = []
    for (let k = 0; k < 500; k++) {
      tasks.push({
        id: 'task-' + t + '-' + k,
        parent: null,
        title: '任务 ' + t + '-' + k,
        description: '描述',
        status: k % 6 === 0 ? 'done' : 'active',
        done: k % 1 === 0 ? [k % 5, 5] : [0, 1],
        timeShare: 1,
        remaining: null,
        mode: 'serial',
        note: '备注 ' + k,
        details: '细节 ' + k,
        priority: 'P1',
        createdAt: 1797600000000 + k,
        updatedAt: 1797600000000 + k + 1,
        history: [{ at: 1797600000000, title: '任务 ' + k, description: '', status: 'active', done: [0, 1], note: '', details: '', priority: 'P1', progress: 0, previousProgress: 0, weight: 1 }],
      })
    }
    trees.push({ id: 'tree-' + t, title: '树 ' + t, description: '', createdAt: 1797600000000, lastTaskUpdate: 1797600999999, tasks })
  }
  const bigView = { trees, annotations: [], activeTreeId: 'tree-0', reports: [], error: null }
  const viewBytes = Buffer.byteLength(JSON.stringify(bigView))

  t0 = performance.now()
  const norm = normalizeTimelineViewPre(bigView)
  record('timeline:normalize-50k-tasks', performance.now() - t0, {
    viewMB: Number((viewBytes / 1024 / 1024).toFixed(2)),
    compatible: norm.compatible,
    trees: norm.view.trees.length,
    tasks: norm.view.trees.reduce((sum, tree) => sum + tree.taskCount, 0),
    warnings: norm.warnings.length,
    dropped: norm.dropped,
  })
  if (!norm.compatible || norm.view.trees.length !== 100 || norm.view.trees[0].taskCount !== 500) {
    throw new Error('large normalize assertion failed')
  }

  // 3) 大量坏记录：warning 上限 + dropped 计数；不崩溃、不静默吞错
  const badEvents = []
  for (let i = 0; i < 1000; i++) badEvents.push(i % 3 === 0 ? null : { id: '', name: 'bad' })
  const badStorePath = path.join(dir, 'bad-store.json')
  await writeFile(badStorePath, JSON.stringify({ events: badEvents }))
  const badRead = await readAutoMemoryEventsPre(badStorePath)
  record('events:1000-invalid', 0, {
    ok: badRead.ok,
    skipped: badRead.skipped,
    returned: badRead.returned,
    warningsLen: badRead.warnings.length,
    warningsOmitted: badRead.warningsOmitted,
    reason: badRead.reason,
  })
  if (!badRead.ok || badRead.skipped !== 1000 || badRead.warnings.length !== 200 || badRead.warningsOmitted !== 800 || badRead.reason !== 'event-records-partially-invalid') {
    throw new Error('bad records assertion failed: ' + JSON.stringify({ warnings: badRead.warnings.length, omitted: badRead.warningsOmitted }))
  }

  // 4) 关闭开关时大库/大视图均零读取（只验证 build 入口直接返回 disabled）
  t0 = performance.now()
  const disabled = await buildTimelineAdapterViewPre({ enabled: false, storePath })
  record('adapter:disabled-no-read', performance.now() - t0, {
    ok: disabled.ok,
    reason: disabled.reason,
    enabled: disabled.enabled,
  })
  if (disabled.reason !== 'timeline-adapter-disabled') throw new Error('disabled assertion failed')

  console.log('[STRESS] ALL PASS count=' + results.length)
} finally {
  await rm(dir, { recursive: true, force: true })
}
