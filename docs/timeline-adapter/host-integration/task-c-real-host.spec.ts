/**
 * 任务 C · 真实宿主 Timeline 集成验证（真实插件 + 真实 live Session + 真实 Auto Memory 事件库）。
 *
 * 该文件主副本保存在 dsh-auto-memory/docs/timeline-adapter/host-integration/，
 * 运行前临时复制到 deepseek-harness/packages/experimental/timeline/tests/，
 * 跑完即删，不修改也不提交宿主仓库。
 *
 * 运行示例：
 *   cp D:/Projects/dsh-auto-memory/docs/timeline-adapter/host-integration/task-c-real-host.spec.ts \
 *      D:/Projects/clonefile/deepseek-harness/packages/experimental/timeline/tests/
 *   cd D:/Projects/clonefile/deepseek-harness && pnpm exec vitest run --config vitest.config.ts \
 *      packages/experimental/timeline/tests/task-c-real-host.spec.ts
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import Commands from '@deepseek-ai/dsh-commands'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { Adapter, setup } from './fixture.ts'
import { executeTool } from './execute-tool.ts'

const AM_DIR = process.env.DSH_AUTO_MEMORY_DIR ?? 'D:/Projects/dsh-auto-memory'
const adapterModule = await import(
  /* @vite-ignore */ pathToFileURL(join(AM_DIR, 'lib/timeline-adapter.js')).href
)
const storeModule = await import(
  /* @vite-ignore */ pathToFileURL(join(AM_DIR, 'lib/event-store.js')).href
)
const {
  readTimelineSnapshotPre,
  buildTimelineAdapterViewPre,
  probeTimelineServicePre,
} = adapterModule
const eventStorePre = storeModule.eventStorePre ?? storeModule.default

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

const fixtures: Awaited<ReturnType<typeof setup>>[] = []
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close()
})

function toolCaller(f: Awaited<ReturnType<typeof setup>>) {
  let sequence = 0
  return (name: string, args: object = {}) =>
    executeTool(f.ctx, {
      name,
      arguments: args,
      callId: ToolCallId(`task-c-real-${sequence++}`),
      agent: f.agent,
      signal: new AbortController().signal,
    })
}

describe('Task C adapter against real DSH Timeline plugin', () => {
  it('reads a real task tree, annotation and priority through ctx.timeline; coexists with a real Auto Memory event store without writes', async () => {
    const f = await setup({ intervalMs: 86400000 })
    fixtures.push(f)
    const { agent, ctx } = f
    const call = toolCaller(f)
    const session = agent.session

    await call('timeline_tree', { action: 'start', title: '任务 C 真实宿主验证' })
    await call('timeline_tasks', {
      tasks: [
        { id: 'survey', title: '契约测绘', status: 'done', done: [1, 1], note: '已确认契约' },
        { id: 'proto', title: '只读原型', status: 'active', done: [0, 2], note: '联调中' },
        { id: 'verify', title: '真实宿主验证', status: 'pending', done: [0, 1], note: '待开始' },
      ],
    })
    const rawViewBefore = structuredClone(ctx.timeline.stateOf(session).view)
    const treeId = rawViewBefore.trees[0]!.id
    await ctx.timeline.edit({
      action: 'annotate',
      sessionId: session.id,
      target: { kind: 'task', tree: treeId, task: 'proto' as never },
      id: 'note-0123456789abcdef' as never,
      text: '只读适配验证批注',
    })
    await ctx.timeline.edit({
      action: 'priority',
      sessionId: session.id,
      tree: treeId,
      task: 'proto' as never,
      priority: 'P0',
    })

    // 真实 Auto Memory 事件库（经 event-store.js 正式写 API 落盘到临时目录）。
    const storeDir = await mkdtemp(join(tmpdir(), 'task-c-real-store-'))
    const storePath = join(storeDir, 'event-store.json')
    try {
      const ev1 = await eventStorePre.create(storePath, {
        name: '任务 C 真实宿主联调事件',
        summary: '真实事件库数据',
        sections: { goal: '联调只读适配', doing: '调用真实 Timeline 插件', deadend: '', next: '核对只读不变量' },
        startMs: 1797600000000,
        endMs: 1797603600000,
        members: ['docs/timeline-adapter/SURVEY.zh-CN.md'],
        kind: 'ledger',
      })
      await eventStorePre.append(storePath, ev1.id, {
        checkpoint: { at: 1797601800000, kind: 'log', text: '真实宿主联调检查点', goal: 'G1', state: 'S1', dead: '', next: 'N1' },
      })
      await eventStorePre.create(storePath, {
        name: '第二个事件（暂停）',
        summary: '保持并置独立',
        sections: { goal: '独立可用', doing: '未改写', deadend: '', next: '验证' },
        startMs: 1797601000000,
        endMs: 0,
        kind: 'project',
      })
      const storeBytesBefore = await readFile(storePath)
      const storeShaBefore = sha256(storeBytesBefore)

      const viewBefore = JSON.stringify(ctx.timeline.stateOf(session).view)
      const eventsBefore = session.snapshotEvents().length
      const recordsBefore = f.records.length

      // 1) 探测路径（不显式注入 timelineService，走 ctx.get('timeline')）
      const probe = probeTimelineServicePre(ctx)
      expect(probe.available).toBe(true)
      const snapshot = await readTimelineSnapshotPre({ ctx, sessionId: session.id })
      expect(snapshot.available).toBe(true)
      expect(snapshot.compatible).toBe(true)
      expect(snapshot.view.trees).toHaveLength(1)
      expect(snapshot.view.trees[0].title).toBe('任务 C 真实宿主验证')
      expect(snapshot.view.trees[0].tasks).toHaveLength(3)
      const proto = snapshot.view.trees[0].tasks.find((task: { id: string }) => task.id === 'proto')
      expect(proto.status).toBe('active')
      expect(proto.priority).toBe('P0')
      expect(proto.done).toEqual([0, 2])
      expect(snapshot.view.annotations).toHaveLength(1)
      expect(snapshot.view.annotations[0].text).toBe('只读适配验证批注')
      expect(snapshot.view.annotations[0].target.task).toBe('proto')

      // 2) 组合视图：官方只读投影 + Auto Memory 事件只读摘要并置
      const combined = await buildTimelineAdapterViewPre({
        enabled: true,
        ctx,
        sessionId: session.id,
        storePath,
      })
      expect(combined.ok).toBe(true)
      expect(combined.status).toEqual({ officialTimeline: 'ready', autoMemoryEvents: 'ready' })
      expect(combined.coexistence.timelineTreeCount).toBe(1)
      expect(combined.coexistence.timelineTaskCount).toBe(3)
      expect(combined.coexistence.timelineAnnotationCount).toBe(1)
      expect(combined.coexistence.eventCount).toBe(2)
      expect(combined.coexistence.ready).toBe(true)
      expect(combined.autoMemoryEvents.events.map((event: { name: string }) => event.name)).toContain('任务 C 真实宿主联调事件')
      expect(combined.autoMemoryEvents.events[0].latestCheckpoint.text).toBe('真实宿主联调检查点')
      if (process.env.TASK_C_SNAPSHOT_OUT) {
        await writeFile(
          process.env.TASK_C_SNAPSHOT_OUT,
          JSON.stringify({ capturedAt: Date.now(), adapter: combined, officialView: snapshot.view }, null, 2),
        )
      }

      // 3) 只读不变量：适配调用前后 session log / timeline 记录 / 原始 view / 事件库字节全部不变
      expect(JSON.stringify(ctx.timeline.stateOf(session).view)).toBe(viewBefore)
      expect(session.snapshotEvents().length).toBe(eventsBefore)
      expect(f.records.length).toBe(recordsBefore)
      expect(sha256(await readFile(storePath))).toBe(storeShaBefore)
    } finally {
      await rm(storeDir, { recursive: true, force: true })
    }
  }, 30000)

  it('reads a tree imported through the real /timeline command and checkpoint pipeline', async () => {
    const f = await setup({ intervalMs: 86400000 })
    fixtures.push(f)
    await f.ctx.plugin(Commands)
    await f.ctx.plugin(FsLocal, { cwd: f.root })
    const checkpoint = await readFile(new URL('./checkpoint.timeline.json', import.meta.url), 'utf8')
    const path = join(f.root, 'task-c-import.timeline.json')
    await writeFile(path, checkpoint)
    const result = await f.ctx.commands.execute(
      f.agent,
      `/timeline @"${path}" --copy`,
      [],
      new AbortController().signal,
    )
    expect(result?.result.kind).toBe('success')
    expect(f.adapter.main).toHaveLength(0)
    const raw = f.ctx.timeline.stateOf(f.agent.session).view
    expect(raw.trees).toHaveLength(1)

    const snapshot = await readTimelineSnapshotPre({ ctx: f.ctx, sessionId: f.agent.session.id })
    expect(snapshot.available).toBe(true)
    expect(snapshot.compatible).toBe(true)
    expect(snapshot.view.trees).toHaveLength(1)
    expect(snapshot.view.trees[0].id).toBe(raw.trees[0]!.id)
    expect(snapshot.view.trees[0].title).toBe(raw.trees[0]!.title)
    expect(snapshot.view.trees[0].taskCount).toBe(raw.trees[0]!.tasks.length)
  }, 30000)

  it('isolates delegated worker sessions: worker sees no Timeline tools/trees while adapter still reads both sessions', async () => {
    const f = await setup({ intervalMs: 86400000 })
    fixtures.push(f)
    const call = toolCaller(f)
    await call('timeline_tree', { action: 'start', title: '主会话计划' })
    await call('timeline_tasks', {
      tasks: [{ id: 'main-task', title: '主任务', status: 'active', done: [0, 1], note: '进行中' }],
    })
    const worker = (
      await f.ctx.agents.create({
        sessionId: SessionId('task-c-real-worker'),
        meta: { origin: 'subagent', parentSession: f.agent.session.id },
        agentOptions: { provider: 'fixture', model: 'timeline' },
      })
    ).agent
    expect(f.ctx.tools.getAll(worker).some((tool: { name: string }) => tool.name.startsWith('timeline_'))).toBe(false)

    const main = await readTimelineSnapshotPre({ ctx: f.ctx, sessionId: f.agent.session.id })
    const child = await readTimelineSnapshotPre({ ctx: f.ctx, sessionId: worker.session.id })
    expect(main.compatible).toBe(true)
    expect(main.view.trees).toHaveLength(1)
    expect(child.available).toBe(true)
    expect(child.compatible).toBe(true)
    expect(child.view.trees).toHaveLength(0)
  }, 30000)

  it('reads a model-generated periodic report produced by the real Timeline scheduler loop', async () => {
    const adapter = new Adapter()
    const f = await setup({ intervalMs: 60000, rollupFactors: [] }, adapter)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    try {
      const call = toolCaller(f)
      await call('timeline_tree', { action: 'start', title: '周期报告验证' })
      await call('timeline_tasks', {
        tasks: [{ id: 'work', title: '推进工作', status: 'active', done: [0, 1], note: '进行中' }],
      })
      f.start()
      await adapter.ready.promise
      await vi.advanceTimersByTimeAsync(60000)
      await f.waitRecords('plugin:timeline/report', 1)

      const snapshot = await readTimelineSnapshotPre({ ctx: f.ctx, sessionId: f.agent.session.id })
      expect(snapshot.available).toBe(true)
      expect(snapshot.compatible).toBe(true)
      expect(snapshot.view.reports).toHaveLength(1)
      expect(snapshot.view.reports[0].source).toBe('model')
      expect(snapshot.view.reports[0].summary).not.toBeNull()
      expect(snapshot.view.reports[0].summary.progress.length).toBeGreaterThan(0)
    } finally {
      await f.close()
      vi.useRealTimers()
    }
  }, 30000)
})
