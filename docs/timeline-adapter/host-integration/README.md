# 任务 C · 真实宿主联调、版本对照、压测与全量回归记录

> 环境：Windows / Git Bash；Node `v22.23.4`；npm `10.9.9`
> 宿主：`D:\Projects\clonefile\deepseek-harness` `master@9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（`0.3.0-rc.4`，`@deepseek-ai/dsh-timeline@0.3.0-rc.4`）
> Auto Memory：`D:\Projects\dsh-auto-memory` 分支 `feat/task-c-timeline-adapter-20261219`（基线 `developer-preview@64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`）
> 宿主仓库仅临时复制 spec 运行后删除，工作树保持干净（`git status -sb` 无改动）。

---

## 1. 真实 Timeline 插件 + 真实 live Session 联调

文件：`docs/timeline-adapter/host-integration/task-c-real-host.spec.ts`
（运行前复制到 `deepseek-harness/packages/experimental/timeline/tests/`，跑完删除）

```sh
cp D:/Projects/dsh-auto-memory/docs/timeline-adapter/host-integration/task-c-real-host.spec.ts \
   D:/Projects/clonefile/deepseek-harness/packages/experimental/timeline/tests/
cd D:/Projects/clonefile/deepseek-harness
pnpm exec vitest run --config vitest.config.ts \
  packages/experimental/timeline/tests/task-c-real-host.spec.ts
```

结果（`Test Files 1 passed (1)` / `Tests 4 passed (4)` / `Duration 4.55s`，复跑 14.31s）：

```
✓ reads a real task tree, annotation and priority through ctx.timeline; coexists with a real Auto Memory event store without writes
✓ reads a tree imported through the real /timeline command and checkpoint pipeline
✓ isolates delegated worker sessions: worker sees no Timeline tools/trees while adapter still reads both sessions
✓ reads a model-generated periodic report produced by the real Timeline scheduler loop
```

覆盖与断言：

1. **真实插件/服务**：`setup()` 挂载真实 `@deepseek-ai/dsh-timeline` 插件（`ctx.timeline` 真实服务），`probeTimelineServicePre(ctx)` 走 `ctx.get('timeline')` 返回 `available:true`；`readTimelineSnapshotPre({ctx, sessionId})` 走真实 `ctx.sessions.get` + `ctx.timeline.stateOf(liveSession)`。
2. **真实写入工具**：`timeline_tree(start)` + `timeline_tasks` 建 1 树 3 任务；`ctx.timeline.edit(annotate)` 写真实批注；`ctx.timeline.edit(priority)` 写真实 `P0`。适配器读出 `trees=1, tasks=3, proto.status='active', proto.priority='P0', proto.done=[0,2], annotations=1(text='只读适配验证批注', target.task='proto')`。
3. **真实 Auto Memory 事件库**：经 `event-store.js` 正式写 API（`eventStorePre.create/append`）落盘 2 条事件 + 检查点；`buildTimelineAdapterViewPre({enabled:true, ctx, sessionId, storePath})` 返回 `ok:true, status={officialTimeline:'ready',autoMemoryEvents:'ready'}, coexistence={treeCount:1,taskCount:3,annotationCount:1,eventCount:2,ready:true}`，事件名称与最新检查点文本一致。
4. **只读不变量**：适配调用前后 `session.snapshotEvents().length`、宿主 `plugin:timeline/*` 记录数、`ctx.timeline.stateOf(session).view` JSON、事件库 sha256 全部不变；适配器 `writes=0`。
5. **真实 `/timeline` 导入**：挂载真实 `Commands` + `FsLocal`，执行 `ctx.commands.execute(agent, '/timeline @"<file>" --copy', ...)` 成功导入 `checkpoint.timeline.json`，模型请求数 `adapter.main.length === 0`；适配器读出与原始 view 相同的 tree id/title/task 数。
6. **委派隔离**：创建 `origin:'subagent'` worker，worker 工具表无任何 `timeline_*` 工具；适配器读主会话 `trees=1`，读 worker 会话 `available:true, compatible:true, trees=0`（不崩溃、不冒充主树）。
7. **真实模型周期报告**：`intervalMs:60000` + fake timers 驱动真实调度器，`waitRecords('plugin:timeline/report', 1)` 后适配器读出 `reports=1, source='model', summary.progress.length>0`。

真实联调快照（`TASK_C_SNAPSHOT_OUT=<path>` 可选写入）：`trees=1, tasks=3, annotations=1, events=2`，用于生成只读并置原型页。

---

## 2. 宿主服务端 Timeline 全套既有单测

```sh
cd D:/Projects/clonefile/deepseek-harness
files=$(ls packages/experimental/timeline/tests/*.spec.ts | grep -v '\.client\.' | tr '\n' ' ')
pnpm exec vitest run --config vitest.config.ts $files
```

结果：

```
Test Files  19 passed (19)
     Tests  240 passed (240)
  Duration  23.19s
```

覆盖 `checkpoint / config / controls / delegation / feedback / history / periods / persistence / projection / prompt / pull / receipts / reminders / reports(68) / storage / summary / tasks / tools / transfer`，包含真实多安装作用域（`timeline/installation`）、委派、`/timeline` 命令导入导出、真实模型周期报告、报告 rollup 并发/失败路径等。

---

## 3. 旧版 / 未来版本契约核验

```sh
cd D:/Projects/clonefile/deepseek-harness
# 0.2.2-rc.5 无 Timeline 包
git ls-tree -r --name-only dsh-v0.2.2-rc.5 -- packages/experimental/timeline | wc -l   # 0
# 最早包含 Timeline 的 tag
git tag --contains d997173e45...  # dsh-v0.2.3-alpha.1 起
# 0.2.3-alpha.1 服务端源码 vs HEAD
git diff --stat dsh-v0.2.3-alpha.1..HEAD -- packages/experimental/timeline/src ':!packages/experimental/timeline/src/client'
#  delegation.ts | 45 ++++---; guidance.ts | 9 +-; projection.ts | 2 +- (仅 import 路径); storage.ts | 2 +- (仅 import 路径)
# 4 files changed, 39 insertions(+), 19 deletions(-)
git show dsh-v0.2.3-alpha.1:packages/experimental/timeline/src/projection.ts | grep stateVersion  # 9
grep stateVersion packages/experimental/timeline/src/projection.ts                                 # 9
# 0.2.3-alpha.4..HEAD 服务端 src diff 为空（上述差异全部发生在 alpha.1→alpha.4 之间）
```

结论：

- **0.2.2-rc.5 及更早**：宿主无 `@deepseek-ai/dsh-timeline` 包/服务。适配器软探测 `ctx.get('timeline')` 返回 `available:false, reason:'timeline-service-unavailable'`，组合视图输出 `status.officialTimeline:'unavailable'` + 显式 fallback，事件侧独立返回；不崩溃、不阻塞 Auto Memory（实测输出见下）。
- **0.2.3-alpha.1 → 0.3.0-rc.4**：Timeline 存在且 `TimelineView` 契约（`stateVersion=9`）未变；服务端差异仅 delegation 作用域归属实现重构（`timeline/installation` 事件 + `scopeChain`）与 guidance mask 条件简化，以及两处 import 从 `dsh-session` 迁到 `dsh-session-store`；不改 `TimelineView` 字段/ID/时间语义，适配器读取路径兼容。
- **未来版本**：适配器不绑版本号；已有用例覆盖 `stateOf` 同步/异步、无 `view` 包裹（直接返回 view，warning `timeline-state-view-wrapper-missing`）、`trees/annotations/reports/activeTreeId/error` 缺失（`compatible:false` + `issues` + `observedKeys`）、嵌套坏条目跳过与 warning 上限。

旧版无 Timeline 上下文实测：

```json
{
  "probe": { "available": false, "reason": "timeline-service-unavailable" },
  "build": {
    "status": { "officialTimeline": "unavailable", "autoMemoryEvents": "error" },
    "reason": "all-read-sources-unavailable",
    "officialReason": "timeline-service-unavailable",
    "eventsReason": "event-store-path-unavailable",
    "fallbacks": ["timeline-service-unavailable", "event-store-path-unavailable"]
  }
}
```

---

## 4. 压测（`stress-test.mjs`）

```sh
cd D:/Projects/dsh-auto-memory
node docs/timeline-adapter/host-integration/stress-test.mjs
```

结果（`ALL PASS count=5`）：

```
events:default-limit        39ms  {"storeMB":3.42,"total":5000,"returned":200,"truncated":true,"skipped":0}
events:limit-5000           47ms  {"returned":5000,"truncated":false,"latestCheckpointAt":1797600204999}
timeline:normalize-50k-tasks 60ms {"viewMB":21.72,"compatible":true,"trees":100,"tasks":50000,"warnings":0,"dropped":{"trees":0,"tasks":0,"reports":0,"annotations":0}}
events:1000-invalid          0ms  {"ok":true,"skipped":1000,"returned":0,"warningsLen":200,"warningsOmitted":800,"reason":"event-records-partially-invalid"}
adapter:disabled-no-read     0ms  {"ok":false,"reason":"timeline-adapter-disabled","enabled":false}
```

压测暴露并修复的真实问题：坏记录 warnings 原实现只对合法事件循环内的告警截断，跳过的坏条目 `continue` 早于截断点，1000 条坏记录会产生 1000 条 warnings（无界增长）。已修复为 `MAX_ADAPTER_WARNINGS = 200` 上限 + `warningsOmitted` 计数（事件读取、Timeline 归一化、组合视图三处统一），不静默丢告警；专项 smoke 测试同步加断言。

---

## 5. 全量 smoke 回归与干净基线对照

当前分支（含任务 C 新增测试，689 套件）：

```sh
node tools/run-smoke.mjs --jobs=4 --timeout=90000 --exclude=la5-302-request-preservation
# PASS 623 / FAIL 64 / TIMEOUT 2 / FLAKY 0 (total 545.6s), EXIT=1
```

干净基线 worktree（`origin/developer-preview@64de09b0`，688 套件，无任务 C 测试）：

```sh
git worktree add <tmp-wt> origin/developer-preview
node tools/run-smoke.mjs --jobs=4 --timeout=90000 --exclude=la5-302-request-preservation
# PASS 620 / FAIL 65 / TIMEOUT 2 / FLAKY 1 (total 560.3s), EXIT=1
```

失败集合对照：**当前分支失败集合 ⊂ 基线失败集合**；`current-only = 空`；`baseline-only = smoke-test-v5-p1-inject-throttle.mjs`（基线 flaky/失败 1 个，本分支该套件通过）。任务 C 新增 `smoke-test-task-c-timeline-adapter.mjs` 在全量运行中 **PASS**；相关套件 `r26-cross-layer`、`client-loadable`、`task36-p2b-backend`、`team-routes`、`settings-parity`、`config-transactions`、`iter5-skin`、`r27-timeline-card`、`a25-procedure-correction-zero`、`v6-b1-event-store-v2`（单独运行）均 PASS。

全量中的 64 个失败归类（均为基线/运行环境因素，非本任务引入）：

- **沙箱 safe-delete shim 拦截**：`[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]`（同一 turn 内测试清理临时文件 ≥50 次触发），如 `settings-safety` 等；单独运行即 PASS。
- **并行套件共享固定路径锁竞争**：`state-lock-timeout`（如 `v6-b1-event-store-v2`、`v5-p5-event-write-serial` 使用固定 `artifacts/_b1test`、`D:\dsh-auto-memory\artifacts` 路径）；单独运行 PASS。
- **基线既有失败**：`smoke-test-api-paths.mjs`（宿主独有路径白名单缺 10 项，含 `upgrade-cancel`，基线同样失败）、`smoke-test-delivery-settings-backend.mjs` test09（`Object.keys` 期望 41 实际 43，基线同样失败）、`smoke-test-v5-p5-event-write-serial` 等。
- **基线挂起**：`smoke-test-la5-302-request-preservation.mjs` 在 `[D]` M2 后不退出（当前与基线均实测超时 `exit=124`），故两次全量均 `--exclude` 该套件并单独记录。

---

## 6. 只读并置 UI 原型（离线单页，不改生产客户端）

- 模板：`docs/timeline-adapter/prototype-ui/template.html`
- 生成器：`docs/timeline-adapter/prototype-ui/build-prototype.mjs`
- 产物：`docs/timeline-adapter/prototype-ui/index.html`（37,523 bytes）

```sh
TASK_C_SNAPSHOT_OUT=D:/Projects/.workbuddy/task-c-real-snapshot.json \
  pnpm exec vitest run --config vitest.config.ts packages/experimental/timeline/tests/task-c-real-host.spec.ts
node docs/timeline-adapter/prototype-ui/build-prototype.mjs D:/Projects/.workbuddy/task-c-real-snapshot.json
```

页面内容：状态徽标（只读 / 开关开启 / 官方 ready / 事件库 ready）、元信息条、左侧官方 Timeline 只读投影（任务树进度近似、任务状态/优先级/done、展开详情、批注/报告区块）、右侧 Auto Memory 事件只读摘要（四段、最新检查点、筛选/只看 active）、回退与告警、15 行能力映射矩阵（可复用/可并置/无法适配 + 原因 + 证据）。快照来自真实宿主联调（`schema=dsh_timeline_adapter_pre_v1, enabled=true, trees=1, tasks=3, annotations=1, events=2, matrix=15`），纯离线单页，`file://` 可直接打开。
