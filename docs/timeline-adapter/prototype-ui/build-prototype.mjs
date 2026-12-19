#!/usr/bin/env node
/**
 * 生成任务 C 只读并置原型单页（docs/timeline-adapter/prototype-ui/index.html）。
 *
 * 输入快照必须来自真实宿主联调：
 *   deepseek-harness/packages/experimental/timeline/tests/task-c-real-host.spec.ts
 *   在 TASK_C_SNAPSHOT_OUT=<path> 下运行后写入 { capturedAt, adapter, officialView }。
 *
 * 用法：
 *   node docs/timeline-adapter/prototype-ui/build-prototype.mjs <snapshot.json>
 *
 * 设计约束：
 *   - 只用 Node 内置模块，不引入依赖；
 *   - 快照 JSON 以 text of <script type="application/json"> 内嵌（转义 "<"），可 file:// 直接打开；
 *   - 只读展示，不改变生产客户端 lib/client.js，不新增路由/接口。
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const snapshotPath = process.argv[2]
if (!snapshotPath) {
  console.error('usage: node build-prototype.mjs <snapshot.json>')
  process.exit(2)
}
const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'))
if (!snapshot || !snapshot.adapter || snapshot.adapter.schema !== 'dsh_timeline_adapter_pre_v1') {
  throw new Error('snapshot.adapter.schema 不是 dsh_timeline_adapter_pre_v1，拒绝生成')
}
if (snapshot.adapter.enabled !== true) {
  throw new Error('snapshot.adapter.enabled !== true：原型页只展示开关开启时的只读快照')
}
const template = await readFile(path.join(here, 'template.html'), 'utf8')
const embedded = JSON.stringify(snapshot)
  .replace(/</g, '\\u003c')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029')
if (!template.includes('/*__SNAPSHOT_JSON__*/')) throw new Error('template.html 缺少 /*__SNAPSHOT_JSON__*/ 占位符')
const html = template.replace('/*__SNAPSHOT_JSON__*/', () => embedded)
const out = path.join(here, 'index.html')
await writeFile(out, html, 'utf8')
console.log('prototype written: ' + out + ' (' + Buffer.byteLength(html, 'utf8') + ' bytes)')
console.log('snapshot: trees=' + snapshot.adapter.coexistence.timelineTreeCount +
  ' tasks=' + snapshot.adapter.coexistence.timelineTaskCount +
  ' reports=' + snapshot.adapter.coexistence.timelineReportCount +
  ' annotations=' + snapshot.adapter.coexistence.timelineAnnotationCount +
  ' events=' + snapshot.adapter.coexistence.eventCount)
