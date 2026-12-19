# 任务 C：DSH 官方 Timeline 可选只读适配测绘与第一阶段方案

> 分任务：C（DSH 官方 Timeline 可选适配）
> 基线：`Aik358/dsh-auto-memory` 目标分支 `developer-preview`，基线 SHA `64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`（plugin `3.4.10`）
> 宿主源码：`deepseek-harness` `master`，实测 commit `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（`@deepseek-ai/dsh-timeline@0.3.0-rc.4`，`packages/experimental/timeline`）
> 性质：第一阶段只读契约测绘 + 最小只读适配原型（默认关闭，不替换生产界面、不改写任何来源数据）。

---

## 0. 结论摘要（先看这里）

- **官方 Timeline 是实验性可选插件**（`packages/experimental/timeline`，配置内名 `timeline-experimental`），能力域是**任务树 + 进度条 + 定时周期报告 + 讨论/暂停继续/优先级 + checkpoint 导入导出**，数据写入 Session log 的 `plugin:timeline/*` 记录，通过 `timeline` 投影对外提供只读视图。
- **可直接复用的只有一件事**：宿主 `ctx.timeline.stateOf(session).view` 的只读投影（`TimelineView`）。它足够稳定、只读、不改数据。
- **可并置展示的有 3 类**：Auto Memory 事件库只读摘要、事件四段/检查点四段的只读近似展示、白板看板（PLAN/白板画布/事件卡片）独立页面并列。
- **其余能力均无法适配**：事件/状态生命周期迁移、交接账本映射为 IntervalReport、事件归属/语义重整/审计、语义分析/检索/嵌入/激活判定、三层记忆/自动沉淀/反思/蒸馏/注入、技能库、团队协作/外部记忆/迁移、把 Auto Memory 当官方 Timeline 的外部数据源写入、官方 checkpoint 导入导出、官方讨论/控制/提醒链路。原因主要是：数据模型/ID/状态机不同、写入需 live Session + durable persistence 且会改 Session log、官方没有第三方事件源注入/扩展点、语义/成本/需求域不同。证据见 §4、§6。
- **第一阶段原型**：纯只读模块 `lib/timeline-adapter.js` + 默认关闭配置项 `timelineAdapterEnabled`（`false`）+ 复用既有 `/state` 路由的显式只读入口 `GET /api/dsh-auto-memory/state?timelineAdapter=1&sessionId=<sid>`（或 `&ws=<ws>` 仅事件侧）。不新增路由/工具、不改生产客户端/`lib/client.js`，未带参数时 `/state` 响应与基线逐字节一致；开关关闭时零读取、零写盘；所有不可用/版本变化/数据不匹配都有显式 reason/fallbacks，不崩溃不静默。另提供离线只读并置原型页 `docs/timeline-adapter/prototype-ui/index.html`（由真实宿主联调快照生成，不接入生产界面）。
- **已完成的真实宿主验证**：真实 Timeline 插件 + 真实 live Session 联调 4/4 PASS（真实工具/批注/优先级、真实 `/timeline` 导入、委派隔离、真实模型周期报告、真实事件库并置、只读不变量）；宿主服务端 Timeline 既有单测 19 文件/240 测试 PASS；0.2.2-rc.5 及更早无 Timeline 包（显式回退），0.2.3-alpha.1→0.3.0-rc.4 服务端契约 `stateVersion=9` 未变；5000 事件库/50,000 任务视图压测通过并修复 warnings 无界增长（上限 200 + `warningsOmitted`）；全量 smoke 689 套与干净基线对照，失败集合为基线子集、无新增回归。详见 `docs/timeline-adapter/VERIFICATION.md` 与 `host-integration/README.md`。
- **仍未验证项**：真实 DSH Desktop GUI 同时加载两插件的完整进程 UI 联调（真实插件 + live Session 已由测试夹具验证）；0.3.0-rc.4 之后的未来宿主版本；生产环境超大数据量内存 profile。详见 §9。

---

## 1. 官方 Timeline 能力清单（交付 1）

证据来源：`packages/experimental/timeline/README.md`、`src/index.ts`、`src/tools.ts`、`src/reports.ts`、`src/reminders.ts`、`src/guidance.ts`、`src/client/index.ts`、`src/config.ts`、`src/command.ts`、`src/protocol.ts`、`src/checkpoint.ts`。

| 类别 | 能力 | 触发/入口 | 证据（宿主源码） |
|---|---|---|---|
| 任务规划 | `timeline_tree`（start/select 任务树） | 模型工具 | `src/tools.ts:46` |
| 任务规划 | `timeline_tasks`（批量 patch 任务：id/parent/title/description/status/done/weight/note/details/subtree） | 模型工具 | `src/tools.ts:124` |
| 任务规划 | `timeline_pull`（按优先级拉未完成工作） | 模型工具 | `src/tools.ts:271` |
| 任务规划 | `timeline_read`（读任务树/讨论详情） | 模型工具 | `src/tools.ts:352` |
| 任务规划 | `timeline_reply`（回复讨论） | 模型工具 | `src/tools.ts:502` |
| 进度追踪 | 加权进度（weight/timeShare + done tuple；叶子/组聚合；分段进度条；进度小数位 0–3） | 任务树更新时自动派生；客户端展示 | `README.md`、`src/tasks.ts:measureAll/patchTasks`、`src/config.ts` |
| 定时报告 | 周期报告调度（默认 15m、1h、4h；`intervalMs`/`rollupFactors`；level 0–4；空闲后回到工作补算；可关闭生成但保留旧报告） | 后台调度器（模型调用独立计费/限额） | `src/reports.ts:installReports`、`src/config.ts`、`src/records.ts#reportSchema` |
| 讨论与指挥 | 对 tree/task/report 的 annotation/discussion；task/tree 的 pause/resume control；投递状态与响应结果；任务优先级 P0–P3 | owner 客户端 RPC `/timeline` `edit` 等 | `src/storage.ts:edit`、`src/protocol.ts`、`src/records.ts#annotationSchema/prioritySchema` |
| 任务优先级 | P0–P3 优先级，进入/离开 P0 触发 `timeline/priority` 事件（750ms 防抖注入提醒） | 用户 RPC `priority` / agent 工具 | `src/storage.ts:changesUrgentPriority`、`src/reminders.ts:34` |
| 讨论与提醒 | 每轮迭代（非工具调用计数）连续 `reminderIterations`（默认 24）无有效更新时提醒；主 prompt 注入规划指导/当前状态 | `systemPrompt.section/context` | `src/guidance.ts:36`、`src/reminders.ts:34` |
| 导入导出 | 导出 `.timeline.json`（`dsh-timeline-tree` v1）；`/timeline @file [--continue] [--copy]` 或文件选择器导入；`/timeline` 命令打开侧栏 | 用户命令/UI | `src/command.ts:15`、`src/checkpoint.ts:Checkpoint`、`README.md` |
| 委派协作 | 子代理（worker）向父代理回报；`planningOwner` 选择最近安装者；worker 屏蔽规划工具；注入委派上下文 | 宿主 `subagents` 协作 | `src/delegation.ts:48/90` |
| 客户端 UI | 右侧栏 `timeline` 页签（任务/报告）；`conversation.input.dock` 进度条；`tool.call.toolview` TaskCard；`plugins.bundle.config` 设置；窄屏 `(width > 768px)` 自动开栏 | Web 客户端 slot | `src/client/index.ts:102/120/167/233/255`、`src/client/index.ts:36` |
| 持久化与投影 | Session log `plugin:timeline/*` 记录 + 投影 `timeline`（`stateVersion=9`）供客户端只读订阅 | `ctx.sessionProjections` | `src/projection.ts:90/91`、`src/records.ts:TimelineRecordMap` |
| RPC/配置 | RPC channel `/timeline`（`edit`/`locale`，仅 owner）；`Config`：`reportsEnabled`、`intervalMs`、`rollupFactors`、`language`、`progressDecimals`、`segmentedProgress`、`allowTodo`、`autoOpenSidebar`、`reminderIterations`、`maxTasks`(500)、`maxTrees`(30)、`maxConcurrent`(2)、`timeoutMs`(120000)、`maxResponseBytes`(65536)、`reportMaxTokens`(4096)、`taskPrompt`/`summaryPrompt`/`levelPrompts` | 宿主配置/RPC | `src/config.ts:81-164`、`src/storage.ts:78-106`、`src/policy.ts` |

> 非目标内说明：官方 Timeline 自身也会调用模型生成周期报告（`maxConcurrent`/`timeoutMs`/`reportMaxTokens`），并会改变模型请求前缀/上下文（`README.md` Model Experience），因此不能无成本地“全量迁移”Auto Memory。

---

## 2. 数据模型与生命周期（交付 2）

### 2.1 持久化记录（Session log `plugin:timeline/*`）

证据：`src/records.ts:253-316`（`PluginRecordMap` + `TimelineRecordMap`）。

| 记录类型 | 关键载荷 |
|---|---|
| `plugin:timeline/tree` | `{version:1, sessionId, callId, tree: Tree, receipt?: TaskReceipt|null}` |
| `plugin:timeline/import` / `import-ready` | `{version:1, sessionId, callId, tree, annotations[], prepared?, continuation?}` / `{version:1, sessionId, callId}` |
| `plugin:timeline/select` | `{version:1, sessionId, callId, treeId}` |
| `plugin:timeline/remove` | `{version:1, sessionId, treeId}` |
| `plugin:timeline/report` | `{version:1, sessionId, report: IntervalReport}` |
| `plugin:timeline/annotation` | `{version:1, sessionId, annotation: Annotation}` |
| `plugin:timeline/reply` | `{version:1, sessionId, id, text, createdAt}` |
| `plugin:timeline/delivery` | `{version:1, sessionId, id, delivery:'accepted'\|'unknown'}` |
| `plugin:timeline/priority` | `{version:1, sessionId, treeId, taskId, priority: Priority, createdAt}` |
| `plugin:timeline/request` | `{version:1, sessionId, id, contextSeq, prefixLength, request: StoredRequest}` |
| `plugin:timeline/failure` | `{version:1, sessionId, id, message}` |

### 2.2 读模型 `TimelineView`（客户端/第三方只读可见）

证据：`src/records.ts:68-200, 194-200`、`src/projection.ts:86-158`、`src/storage.ts:410-413`。

- `TimelineView = { trees: Tree[], annotations: Annotation[], activeTreeId: TreeId|null, reports: IntervalReport[], error: string|null }`。
- `Tree = { id, title, description, tasks: Task[], createdAt, lastTaskUpdate? }`。
- `Task = { id, parent: TaskId|null, title, description, status: pending|active|paused|blocked|done|retired, done:[completed,total], timeShare: number, remaining: number|null, mode:'serial'|'parallel', note, details, priority: P0|P1|P2|P3|null, createdAt, updatedAt, history: TaskRevision[] }`。
- `Annotation = { id, target: {kind:'tree',tree} | {kind:'task',tree,task} | {kind:'report',report}, text, createdAt, reply: {text,createdAt}|null, control?: {action:'pause'|'resume', delivery:'sending'|'accepted'|'unknown', outcome: {...}|null} }`；control 不允许指向 report（`records.ts:64` refine）。
- `IntervalReport = { id, level:0..4, start, end, createdAt?, policy, children: ReportId[], source:'model'|'no-activity', toolCount, covered, contextSeq, workMs?, ranges?: TimeRange[], summary: {progress[], uncertainties[], userActions[]} }`。
- 投影内部 state：`TimelineState` 还含 `activity`（turn 活动区间/olderWorkMs/open）、`toolCount`、`covered`、`lastReportEnd`、`calls`、`preparedImport`（`projection.ts:31-53`；仅 `view` 走 wire 暴露，`wire.summary:false`）。

### 2.3 生命周期

1. **安装/激活**（`src/index.ts:32-55`）：experimental 插件由 bundle patch 插入（`cordis.patch.yml`：`id: timeline-experimental`）；`inject` 为 `agents/sessions/sessionProjections/tools/llm/systemPrompt`；若同时启用独立包 `@magolor/dsh-timeline` 直接抛 `TIMELINE_PLUGIN_CONFLICT`。依次注册投影→构造 `TimelineStorage`（服务名 `timeline`）→工具→委派→命令→指引→提醒→报告。
2. **写入路径**：
   - 模型工具（`timeline_tree`/`timeline_tasks`/`timeline_pull`/`timeline_read`/`timeline_reply`）先 `ctx.sessions.flush(session)` 要求持久化；写 `plugin:timeline/tree` 等记录。
   - owner RPC `/timeline`（`edit`/`locale`，非 owner 拒绝 `timeline/forbidden`）；`storage.edit` 处理 import/remove/delivery/control/priority/annotate。
   - 通用写锁：`TimelineStorage.append` 用按 session 串行队列 `pending/enqueue`；`available(session)` 要求服务未关闭、`ctx.sessions.get(session.id) === session`、`ctx.sessionPersistence` 存在；记录 JSON 化后校验 schema，再由 `foldRecord` 验证能改变状态；`appendPluginRecord` 追加 Session log 后 `ctx.sessions.flush(session)`；`plugin:timeline/tree` 限 2 MiB（`CHECKPOINT_BYTES=2*1024*1024`）；annotation 上限 512；priority 变更可能触发 `timeline/priority` 事件。
3. **投影重放**（`src/projection.ts:86-158, 166-430`）：
   - `key:'timeline'`, `stateVersion:9`；`init(header, inherited)`；`apply(state,event)` 监听 `turn/start`、`turn/end`（记录活动区间）、`tool/call`、`agent/inbox/spliced` 以及 `plugin:timeline/*` 记录；`pluginRecordOf(event)` 过滤非 timeline 记录。
   - fork 继承：`event.seq < state.inherited` 时只重放 `plugin:timeline/*`（且忽略 report/failure）；`session/end-seed` 且 `inherited===true` 清空 `calls`/`preparedImport` 并保留未完成/已回答以外状态的注释。
   - 容量/保留：报告/活动展示窗口 7 天（`HISTORY_MS`）；报告列表最多 `5 * ceil(HISTORY_MS / MINUTE_MS)`（50,400）；超过 `MAX_ANNOTATIONS` 拒绝；导入受 `maxTrees`/`maxTasks` 限制。
4. **客户端订阅**：`src/client/index.ts` 注册右侧栏页签 (`sidebar.right.pane.tab`)、输入区 dock、任务卡 toolview、设置面板；用 `sessions.binding(sessionId)?.session.projections.faceOf('timeline')` 或 `useProjection('timeline')` 只读消费。
5. **关闭/不可用**：Timeline 是 experimental、默认关闭；未加载/禁用时 `ctx.timeline` 不存在，对应的 tools/命令/投影/页面都不存在；它不修改其他插件数据（只写自己的 `plugin:timeline/*` 记录）。

---

## 3. 稳定 ID、时间语义、事件关系、扩展点（交付 3）

### 3.1 稳定 ID

| 实体 | ID 形态/生成 | 稳定性与作用域 | 证据 |
|---|---|---|---|
| Tree | `tree-` + 16 hex（`newId('tree', hex)`）；工具启动用 `sha256(exec.callId)` 截 16；导入用 `sha256(checkpoint.toJson())` 截 16（`--copy` 用 `request.id`），重试同请求可复现同 id | 每 Session 内唯一；不同 Session 同名不冲突；ID 是分配引用，不是跨 Session 能力 | `records.ts:412-417`、`tools.ts:75`、`storage.ts:263-265` |
| Task | agent 指定，1–80 字符；树内唯一（`parent` 引用）；revision 历史按 task 记录 | 树内稳定；`retired` 不物理删除，作为墓碑保留；改名不影响 id | `records.ts:7-9, 68-96`、`tasks.ts:patchTasks/recordTaskHistory` |
| Report | `report-` + 16 hex（`newId('report')`，host 生成） | Session 内唯一；报告有 `level`/`children` 引用链路 | `records.ts:412-417`、`reports.ts:223/305` |
| Annotation | UUID 或 `note-<16hex>`（`annotationId`） | Session 内唯一；重复 id 复用须相同内容/control；control 修改受限 | `records.ts:31, 54-66`、`storage.ts:196-203` |
| Control delivery | annotation id + `delivery:'sending'|'accepted'|'unknown'` | 仅 task/tree 的 control annotation 才有；状态推进 | `records.ts:39-62`、`storage.ts:166-172` |
| Checkpoint file | `format:'dsh-timeline-tree', version:1`，含 `metadata.sourceTreeId/sourceSessionId` 等 | 跨插件版本可携带（README 版本独立说明）；文件导入不携带 live control 请求 | `checkpoint.ts:41-52, 114-155` |

> Auto Memory 事件 ID 是 `evt_<8hex>`（`event-store.js:newEventIdPre`），检查点 id 是 `ckpt_<16hex>`，白板卡片 anchor 是 `mem_<32hex>`；**与 Timeline 的 tree/task/report/note ID 命名空间、生成者、作用域和复用规则均不同**，不能直接互相引用或做无转换主键。

### 3.2 时间语义

- **时钟**：全部为 wall-clock 毫秒（`timestampSchema = z.number().nonnegative().max(8640000000000000)`，`records.ts:35`）；无时区字段/ISO 字符串持久化（`Checkpoint.metadata` 导出才转 ISO）；客户端用整分钟时钟（`client/index.ts:startMinuteClock/minuteAt`，`policy.ts:124-126`）。
- **活动区间**：`turn/start` 记录 `activity.open=event.time`；`turn/end` 关闭并合并到 `activity.ranges`；`activity.start`/`olderWorkMs` 保留 7 天窗口（`HISTORY_MS`），`projection.ts:127-142, retainActivity`；`periods.ts:activeRanges` 对打开 turn 按边界裁剪。
- **报告时间**：`start`/`end` 为覆盖区间；`createdAt` 可晚于 `end`（覆盖可先于生成，`records.ts:174` 注释、`projection.ts:353-385`）；`level 0` 报告按覆盖推进 `covered`/`lastReportEnd`；更高 level 由 `rollupBatch` 汇总未消费的子报告（`reports.ts:45-70`）；阈值是 minimum elapsed time（不小于配置 period），空闲 Session 在下次 turn 时补算（`reports.ts` 注释/调度器）。
- **提醒时间/节奏**：`reminderIterations` 统计 main-agent 迭代次数（非工具调用/报告请求）；`PRIORITY_DEBOUNCE_MS=750` 合并 P0 优先级通知（`reminders.ts`）。
- **任务修订时间**：`task.createdAt/updatedAt`、revision `at`、progress/previousProgress 记录每次变化；`applyTree` 以 `max(createdAt, ...updatedAt)` 作为事件时钟（`projection.ts:401-404`）。
- **Auto Memory 对照**：事件 `createdAt/updatedAt/startMs/endMs` 是 wall-clock ms，但语义为事件跨度（`startMs>0` 且 `endMs>0` 表示起止；检查点 `at` 是检查点时间）；检查点四段为 `goal/state/dead/next`，无报告 `level/children/coverage/contextSeq/ranges` 概念。

### 3.3 事件/记录关系

- **任务树**：`Tree.tasks[]` 通过 `parent` 形成树；组状态/进度由叶子 `done` 与 `timeShare` 派生（`tasks.ts:measureAll`）；tree 更新按整树 patch + `recordTaskHistory` 记录修订历史（`projection.ts:applyTree`）。
- **报告层级**：`IntervalReport.level 0..4`、`children: ReportId[]`；高 level 汇总低 level 未消费报告；`plugin:timeline/request` 引用 Session 消息前缀 `contextSeq/prefixLength`；`plugin:timeline/failure` 记录失败。
- **讨论/控制**：`Annotation.target` 指向 tree/task/report；control 是 `pause/resume` 请求，经 `delivery` 与 `outcome` 状态变化（`applied/completed/unavailable/answered/superseded`），`reconcileControl` 处理重叠请求；agent 用 `timeline_reply` 保存回复（`storage.ts:137-251, 358-408`）。
- **委派**：worker（`session.header.origin==='subagent'`）不拥有规划工具；仅父/管理 agent 能改树；`delegationContext` 只读引用 parent/plan owner/tree id，不跨 Session 授予能力（`delegation.ts:69-83`）。

### 3.4 扩展点（真实存在 vs 不存在）

**可用的只读/集成点**：

1. **宿主服务 `ctx.timeline`**（`TimelineStorage`，`storage.ts:62-460`）：`stateOf(session): TimelineState`（同步返回 `view` 等）；`available(session)`；`append`/`edit`（写路径，只应被 Timeline 自己或 owner 使用；本任务不调用）。服务在 `packages/experimental/README.md:89` 明确列为 `ctx.timeline`。
2. **Session 投影 `timeline`**：`ctx.sessionProjections` 注册 `key:'timeline'`；客户端通过 `faceOf('timeline')` 拿到 `wire.viewSchema` 验证过的 `TimelineView`；第三方如用投影需要宿主注入或读取 `ctx.timeline.stateOf`。
3. **事件 `timeline/priority`**：用户修改优先级导致 P0 进入/离开时 emit；用于提醒注入（`reminders.ts:41`）。**这是通知事件，不是数据注入扩展点。**
4. **事件 `timeline/installation`**：多安装共存时收集安装者以决定某 agent 的规划工具归属（`delegation.ts:36/48-60`）。**这是归属判定，不是数据适配扩展点。**
5. **owner RPC `/timeline`**（`edit`/`locale`）：仅 owner peer 可用（`storage.ts:79-106`）；写操作会写入 Session log。
6. **命令 `/timeline`**（导入 checkpoint）与工具 `timeline_*`（仅 agent 上下文）。
7. **客户端 slots**：`conversation.input.dock` / `sidebar.right.pane.tab` / `tool.call.toolview` / `plugins.bundle.config`（Timeline 自己的 UI）；没有给第三方挂“外部事件源/适配数据”的 slot。
8. **Checkpoint 格式**：`dsh-timeline-tree` v1 公开格式（title/description/elapsedMs/tasks/discussions/metadata）。

**不存在的扩展点（导致不可适配/不迁移）**：

- 没有“向官方 Timeline 注入外部事件/任务/报告”的注册表或插件接口；`append` 只接受 `TimelineRecordMap` 固定 record 类型（无自定义类型扩展），且写 Session log 并要求 live session + durable persistence。
- `TimelineView`/`Task`/`Tree`/`IntervalReport` 是固定 schema，无第三方自定义字段（`.strict()` Zod 校验）；不能塞 Auto Memory 的 26 字段事件、四类 percept、团队成员/来源路径/语义向量。
- 没有只读跨 Session 查询 API（无离线/历史 session 全局只读视图）；`stateOf(session)` 需要真实 live `Session` 对象。
- 没有报告/任务的外部数据源 adapter、语义检索/嵌入/过程记忆/团队同步/记忆文件扩展点。

---

## 4. Auto Memory 能力映射矩阵（交付 4）

分类定义：`可复用` = 直接读取官方只读接口/格式，不改造来源；`可并置` = 保持独立数据/界面，在只读适配视图并列展示，不建立写入映射；`无法适配` = 数据模型/生命周期/扩展点/范围不匹配，保留 Auto Memory 自研方案。

| # | Auto Memory 能力 / 场景 | 分类 | 原因 | 证据（源码/接口） |
|---:|---|---|---|---|
| 1 | 官方 Timeline 任务树/进度/报告/讨论只读投影 | **可复用** | `ctx.timeline.stateOf(session).view` 是现成只读视图；适配器只做归一化，不重算官方进度、不改 Timeline 状态 | `deepseek-harness/packages/experimental/timeline/src/storage.ts:410-413`（`stateOf`）、`src/projection.ts:89-93`（`key/stateVersion/wire`） |
| 2 | Auto Memory 事件库只读摘要（事件/检查点/四段/来源计数） | **可并置** | 直接只读 `handoff/event-store.json` 供适配视图并列展示；不写入 Timeline、不写回事件库 | `dsh-auto-memory/lib/event-store.js`（`EVENT_TOP_FIELDS`/`validateEventPre`/`readStorePre`）、`lib/event-write.js:402-445`（`appendCheckpointPre`）、`lib/timeline-adapter.js:readAutoMemoryEventsPre` |
| 3 | 事件四段/检查点四段只读展示（goal/doing/deadend/next ↔ goal/state/dead/next） | **可并置** | 语义近似，可只在适配视图并列展示并标 `mappingHint`；与 Timeline `Task/TaskRevision` 字段不等价（`done/timeShare/history/priority` 等不同），不伪装成官方任务字段 | `lib/event-store.js:35-36, 221-235`（`CHECKPOINT_QUAD_FIELDS`/校验）、`timeline/src/records.ts:68-96`（`taskStateSchema`/`taskRevisionSchema`） |
| 4 | 白板看板（PLAN.md 事件投影 / 白板画布 / 事件卡片页签） | **可并置** | 保留 Auto Memory 自己的 `conversation.view` 页面与 PLAN 写入/锚点/事件投影链路；只读适配视图仅可并列显示官方任务树/报告摘要，不替换、不改写 PLAN.md/`mem_` 锚点/用户区 | `lib/plan-render.js:122/212`（`planSectionsFromEventsPre`/`renderPlanFromEventsPre`）、`lib/wb-contract.js:97/118/462`（锚点/`parseWhiteboardPre`/保护区）、`lib/client.js`（`conversation.view` id `auto-memory-pre-kanban`） |
| 5 | 交接账本/历史交接（`handoff-*.md` / 四段账本 / handoff 检查点） | **无法适配**（映射为 Timeline `IntervalReport`） | Timeline 报告需要 `level/policy/children/contextSeq/coverage/summary{progress,uncertainties,userActions}`，由独立调度器额外调用模型生成并写 `plugin:timeline/report`；与 Auto Memory 四段文本账本语义、零额外模型调用边界不同，不能迁移/互相替代（只读事件摘要仍可在 #2 中展示） | `timeline/src/records.ts:167-192`（`reportSchema`）、`src/reports.ts:72`（`installReports`）、`lib/event-write.js:715`（`appendHandoffCheckpointPre`）、`lib/handoff-checkpoint.js` |
| 6 | 事件 ID/状态机/生命周期迁移为 Timeline 任务树 | **无法适配** | ID 命名空间/生成者不同；状态机不同（`active/paused/closed` vs `pending/active/paused/blocked/done/retired`）；写入必须 live Session+durable persistence 且会追加 `plugin:timeline/*` 到 Session log，违反只读优先；无外部数据源映射接口 | `lib/event-store.js:84-91`（`evt_`）、`EVENT_STATUSES`、`validateEventPre:203-251`；`timeline/src/records.ts:14-15/412-417`、`src/storage.ts:421-459`、`src/tools.ts:124` |
| 7 | 事件归属建议/异常提醒/语义化事件重整/审计 | **无法适配** | Timeline 只有任务修订 history、`timeline/priority` 事件、owner RPC；无事件归属/来源审计/语义重整扩展点 | `lib/event-attribution/index.js`、`lib/event-regroup.js`；`timeline/src/delegation.ts`、`src/storage.ts:33-44` |
| 8 | 语义分析/语义检索/嵌入/激活判定/召回融合（JS e5-small + 可选 Python sidecar） | **无法适配** | Timeline 不提供语义检索/嵌入/激活判定扩展点（模型侧只有任务/报告/讨论相关工具）；需保持 Auto Memory 自研语义链路独立 | `lib/semantic-js.js:248`（`createJsSemanticEnginePre`）、`lib/semantic-decide.js:202`（`decideActivationV2`）、`lib/python-sidecar-client.js`；`timeline/src/tools.ts:41-583` |
| 9 | 三层记忆/自动沉淀/反思/蒸馏/记忆注入（用户级/项目级/日志） | **无法适配** | Timeline 持久化仅覆盖 Session log 的 `plugin:timeline/*`；没有 Markdown 记忆、自动沉淀、反思、蒸馏、上下文注入扩展点；保留 Auto Memory 自研链路 | `lib/index.js`（`renderMemoryStatic`/`renderMemoryDynamic`/自动沉淀）、`lib/memory-writer.js`；`timeline/src/records.ts` |
| 10 | 技能库/过程记忆（procedure 生命周期） | **无法适配** | Timeline 任务是面向当前目标的任务树，不是跨会话可复用技能模型（无 procedure 身份/successCriteria/晋升/淘汰）；保留 `procedure-store` | `lib/procedure-store.js`（`observed→validated→active→deprecated`）；`timeline/src/records.ts:194-227` |
| 11 | 团队协作（outbox/sync/merge/presence）、外部记忆继承、迁移/升级/导入导出 | **无法适配** | Timeline checkpoint 只覆盖 `dsh-timeline-tree` v1（title/description/tasks/discussions/metadata），无团队元数据/外部会话/迁移包；Timeline 无团队同步扩展点 | `lib/team-sync.js`、`lib/index.js`（`externalSources`/团队装配）、`lib/upgrade-apply.js`；`timeline/src/checkpoint.ts:41-52` |
| 12 | 把 Auto Memory 事件作为外部数据源写入官方 Timeline 任务/报告 | **无法适配** | 官方没有第三方事件源注入/适配扩展点；写入只能走 `timeline_*` 工具、owner-only `/timeline` RPC 或内部 `ctx.timeline.append`，且会改 Session log；`timeline/installation` 是归属判定、`timeline/priority` 是通知事件，不是数据扩展点 | `timeline/src/tools.ts`、`src/storage.ts:78-106/421-459`、`src/delegation.ts:22-60`、`src/protocol.ts:19-23` |
| 13 | 官方 Timeline checkpoint 导入导出（`/timeline @plan.timeline.json`）承接 Auto Memory 数据 | **无法适配** | 格式仅任务树+discussions+elapsedMs/metadata，无事件/检查点四段/percept/来源计数/语义/团队字段；导入会在当前 Session 写入 `plugin:timeline/import` + import-ready 并可能触发 continuation；第一版严格只读，不做导入/导出写入 | `timeline/src/checkpoint.ts:18-52/114-184`、`src/command.ts:15-80`、`dsh-auto-memory/docs/timeline-adapter/SURVEY.zh-CN.md` |
| 14 | 官方讨论/暂停继续控制/优先级 ↔ Auto Memory 事件状态 | **无法适配** | Actor/入口不同：Timeline 讨论/control/priority 由 owner RPC 或 agent 工具写入，target 是 tree/task/report；Auto Memory 事件状态由 `memory_event` 工具/事件库写路径维护；无双向映射扩展点；只读视图可显示 annotations 但不等价 | `timeline/src/storage.ts:137-251`、`src/protocol.ts:28-97`；`lib/event-store.js:eventStorePre.set/append` |
| 15 | 官方系统提示词规划指引/提醒/委派工具屏蔽 | **无法适配** | 官方 `guidance.ts`/`reminders.ts`/`delegation.ts` 注入的规划指引与 Auto Memory 自有记忆注入/委派流程独立且会改变模型上下文/缓存；不迁移、不替代，仅在只读视图中读取结果 | `timeline/src/guidance.ts:36`、`src/reminders.ts:34`、`src/delegation.ts:90`；`lib/index.js`/`lib/tier-layer-inject.js` |

### 4.1 可复用 / 可并置 / 无法适配分类结论（交付 5）

- **可复用（1 项）**：官方 `TimelineView` 只读投影（`ctx.timeline.stateOf(session).view`）。这是整个适配原型唯一的官方数据入口，属于“只做数据映射/只读展示”。
- **可并置（3 项）**：Auto Memory 事件库只读摘要、事件/检查点四段只读近似展示、白板看板独立页面并列。共同原则是“两侧各自真源不变、只读输出并列”，不建立写入映射。
- **无法适配（11 项，含矩阵 #5–#15）**：核心原因归纳为：
  1. **无稳定数据注入/外部源扩展点**：官方只有固定 Schema 的 `plugin:timeline/*` 记录和写 Session log 的 `append`/`edit`/tools/RPC；不能注册外部数据源/自定义字段/自定义 record。
  2. **数据模型与生命周期异构**：ID、状态机、检查点四段、时间/报告模型、actor/owner 均不同；强行迁移会改写 Auto Memory 事件/检查点/来源数据，违反红线。
  3. **能力域不同**：语义分析、三层记忆、自动沉淀/反思/蒸馏、技能库、团队/外部记忆/迁移与 Timeline 任务规划/定时报告无交集。
  4. **成本与边界**：Timeline 周期报告会额外调用模型并改变上下文前缀；不能把 Auto Memory 的总结/注入/检索迁进去。
  5. **只读优先**：任何需要向 Session log 追加 `plugin:timeline/*` 或修改事件库/PLAN 的方案都不进入第一阶段。

---

## 5. 无法适配的具体原因（交付 6，源码/接口证据汇总）

| 原因类别 | 具体表现 | 证据 |
|---|---|---|
| 固定 Schema + 严格校验 | `taskSchema`/`treeSchema`/`annotationSchema`/`reportSchema` 均 `.strict()`；`plugin:timeline/*` 是封闭 `TimelineRecordMap`，不能附加自定义字段或自定义记录类型 | `timeline/src/records.ts:54-200, 253-316` |
| 写入耦合 Session log | `TimelineStorage.append` 要求 `available(session)`（live session + durable persistence），JSON 化→`foldRecord`→`appendPluginRecord`→`flush`；写失败抛 `TimelineError`；非只读 | `timeline/src/storage.ts:114-116, 421-459` |
| 写入入口受限 | 模型工具需 agent 上下文；RPC 仅 owner (`peer.principal.kind !== 'owner'` → `timeline/forbidden`)；`/timeline` 命令在 agent idle 下导入文件 | `timeline/src/storage.ts:79-86`、`src/tools.ts`、`src/command.ts:33-37` |
| 无外部扩展点 | 仅 `timeline/priority`（通知）、`timeline/installation`（归属判定）；不存在“外部事件源适配/注册”API；投影 `timeline` 只读且固定 | `timeline/src/delegation.ts:26-60`、`src/reminders.ts:41`、`src/projection.ts:86-158` |
| ID/关系异构 | Auto Memory `evt_<8hex>`/`ckpt_<16hex>`/`mem_<32hex>` vs Timeline `tree-<16hex>`/`task` 自由 id/`report-<16hex>`/`note-<16hex>`/UUID；Auto Memory 来源是 `members` 文件路径数组、感知四数组、constraints/commitments/outcomes/skills/rationale/ordinal/idemTag/rationale 等 26 字段；Timeline 无对应字段 | `lib/event-store.js:43-51, 84-91, 97-128, 203-251`；`timeline/src/records.ts:7-200, 412-417` |
| 状态机异构 | event: `active/paused/closed`（closed 需 outcome、paused 需 pausedReason、active 时 pausedReason 必为 null）；Timeline task: `pending/active/paused/blocked/done/retired` + `done` tuple/`timeShare`/`mode`/`history`/`priority` | `lib/event-store.js:42, 212-215`；`timeline/src/records.ts:68-96` |
| 报告模型/成本不同 | Timeline IntervalReport 需要 `level/policy/children/contextSeq/covered/toolCount/ranges/summary{progress,uncertainties,userActions}`，由 `installReports` 在独立调度器中调用模型生成（`timeoutMs/maxConcurrent/reportMaxTokens` 可配），并有失败记录/层级 rollup；Auto Memory 交接账本/检查点四段是本地文本/事件投影，不自带这类调度与模型成本 | `timeline/src/records.ts:167-192`、`src/reports.ts:72-...`、`src/config.ts:35-49`；`lib/event-write.js:402-445, 715+` |
| 语义分析/记忆/技能/团队无对应接口 | Timeline 没有 embedding/semantic 检索/激活判定/三层 Markdown 记忆/反思/蒸馏/技能库/团队/外部记忆/迁移包接口；模型工具只有 `timeline_*` 五个 | `lib/semantic-js.js`、`lib/semantic-decide.js`、`lib/procedure-store.js`、`lib/team-sync.js`、`lib/memory-writer.js`；`timeline/src/tools.ts:41-583` |
| 只读不变量 | 本原型禁止调用 `append/edit/tools/RPC`；实测过程中 `append`/`edit` 调用计数为 0，事件库 sha256 前后一致，Timeline view 对象前后一致（见 `VERIFICATION.md`） | `tests/smoke/smoke-test-task-c-timeline-adapter.mjs` B2/B3/H1 |

---

## 6. 最小只读适配原型（交付 7）

### 6.1 实现文件

- `lib/timeline-adapter.js`（新增，纯 Node，ESM，零第三方依赖，只读）：
  - `probeTimelineServicePre(ctx)`：软探测 `ctx.get('timeline')`（不加入插件 `inject`，Timeline 未启用不阻塞加载）。
  - `readTimelineSnapshotPre(opts)`：`await service.stateOf(session)`（兼容未来异步变化）→ 取 `view`（若直接返回 view 则加 warning 兼容）→ `normalizeTimelineViewPre` 结构校验与字段白名单归一化。
  - `normalizeTimelineViewPre(rawView)`：检查 `trees/annotations/reports/activeTreeId/error` 必需形状；逐条归一化树/任务/报告/讨论；坏条目计入 `dropped.*` 并写入 `warnings`，不崩溃不静默。
  - `readAutoMemoryEventsPre(storePath, {limit=200})`：只读 `handoff/event-store.json`；文件缺失按空数据；损坏 JSON/结构不匹配显式失败；坏事件跳过并 warnings；截断显式 `truncated`；不写盘；单次 warnings 上限 `MAX_ADAPTER_WARNINGS=200`，超出计数进 `warningsOmitted`（不静默丢告警）。
  - `buildTimelineAdapterViewPre(opts)`：组合官方只读视图 + Auto Memory 事件只读摘要 + `coexistence` 并置摘要 + `fallbacks/warnings/warningsOmitted`；`enabled=false` 时立即返回 disabled、零读取。
  - `TIMELINE_CAPABILITY_MATRIX`/`describeTimelineAdapterPre(ctx)`：在响应中提供能力分类矩阵摘要（与本文档 §4 同源）。
- `docs/timeline-adapter/prototype-ui/`：离线只读并置原型页（`template.html` + `build-prototype.mjs` + 生成的 `index.html`）；快照来自真实宿主联调（真实插件 + live Session + 真实事件库），`file://` 可直接打开，不改 `lib/client.js`、不新增路由。
- `lib/index.js`（最小接线）：
  - `DEFAULT_CONFIG` 新增 `timelineAdapterEnabled: false`（默认关闭；`POST /config` 白名单自动覆盖）。
  - `/state` handler：只有显式 `?timelineAdapter=1` 时才计算并附加 `timelineAdapter` 字段；未带参数时响应对象键/内容与基线逐字节一致。开启时按 `sessionId`（优先，走 `engine.resolvePathsForRequestPre`，`wsBound===false` 不拿全局冒充）或显式 `ws` 解析工作区 `handoff/event-store.json`；官方 Timeline 侧从 `engine._sessionsSvc` 绑定 live session 读取。
  - 不新增路由/工具/API 表项/客户端代码（路由数 88、工具数 22 不变）。
- `lib/settings-safety.js`：新增 `timelineAdapterEnabled` 布尔类型校验（非布尔 400，fail-closed）。

### 6.2 开关方式

| 项 | 值 |
|---|---|
| 配置键 | `timelineAdapterEnabled`（`DEFAULT_CONFIG` 默认 `false`） |
| 打开 | `POST /api/dsh-auto-memory/config` `{"timelineAdapterEnabled": true}`（loopback-only，与现有设置同一写出口）；或 `~/.dsh/dsh-auto-memory.json` 写布尔值后重启 |
| 关闭 | 同接口写回 `false`；关闭即不构造读取、`/state?timelineAdapter=1` 返回 `enabled:false, reason:'timeline-adapter-disabled', ok:false`，Auto Memory 原入口不受影响 |
| 只读入口 | `GET /api/dsh-auto-memory/state?timelineAdapter=1&sessionId=<sid>`（事件+官方）；或 `GET /api/dsh-auto-memory/state?timelineAdapter=1&ws=<workspace>`（仅事件只读摘要，官方需 live session） |
| 默认响应 | 不带 `timelineAdapter=1` 或开关关闭且未请求时，`/state` 响应不变；常规前端路径零感知 |

### 6.3 响应结构（只读 schema `dsh_timeline_adapter_pre_v1`）

- `enabled` / `ok` / `readOnly:true` / `writes:0` / `schema` / `adapterVersion` / `generatedAt` / `sessionId` / `capabilityMatrix`。
- `status: { officialTimeline: 'ready'|'unavailable'|'incompatible'|'disabled', autoMemoryEvents: 'ready'|'empty'|'error'|'disabled' }`。
- `officialTimeline`: `{available, compatible, reason?, message?, sessionId, baseline, view?, issues?, observedKeys?, warnings, dropped, fallback}`；`view = {trees, reports, annotations, activeTreeId, error}`（只读字段子集，未知字段不带入）。
- `autoMemoryEvents`: `{ok, exists, source, schema, total, storedTotal, returned, truncated, skipped, events[], warnings, warningsOmitted, reason?, message?, fallback?}`；每个事件摘要含 `id/name/summary/status/outcome/pausedReason/kind/confidence/createdAt/updatedAt/startMs/endMs/sections{goal,doing,deadend,next}/checkpointCount/latestCheckpoint{...}/membersCount/outcomesCount/mappingHint{readOnly,timelineStatusHint,equivalentToTimelineTask:false}`。
- `coexistence`: `{mode:'side-by-side-readonly', ready, timelineTreeCount, timelineTaskCount, timelineReportCount, timelineAnnotationCount, eventCount, note}`。
- `fallbacks[]` / `warnings[]` / `warningsOmitted`：每个降级/跳过/不匹配都显式列出 `code/level/scope/message` 或字符串；`warnings` 上限 200，超出的条数计入 `warningsOmitted`，不静默吞错。

### 6.4 选择依据与放弃的替代方案

**选择**：数据映射 + 可开关只读入口（复用 `/state` 显式查询参数），第一阶段不改生产界面/客户端。

**放弃的替代方案**：
1. **新增独立 HTTP 路由**（如 `/api/dsh-auto-memory/timeline-adapter`）：需要同时改宿主 API 表、客户端 API 表/白名单及多处精确路由计数锁（本仓有 `routes.length===88`、`API` 键数 88 等多套回归锁），改动面与风险更大；因此复用既有 `/state` 的显式只读查询参数（未带参数零变化），后续如评审要求再升级为独立路由。
2. **在生产客户端 `lib/client.js` 增加 `conversation.view` 只读页签/与白板看板并置**：需改 3MB `lib/client.js` 手写/生成混合 bundle，会触碰皮肤/生成区字节锁及 UI 回归；任务书明确“第一阶段不替换生产界面，不改变默认行为”，因此**替代为独立离线只读原型页** `docs/timeline-adapter/prototype-ui/index.html`（由真实联调快照生成，零生产客户端改动；只读 API 已可供未来 UI 接入）。
3. **把 Auto Memory 事件/检查点/白板写入官方 Timeline 任务树/报告**：违反只读红线且没有稳定外部数据源扩展点；会改 Session log、引入 ID/状态机转换歧义、增加模型调用成本。
4. **复用官方 Timeline 报告调度替代 Auto Memory 交接账本/总结**：报告 schema/调度/模型调用边界不同（`level/policy/contextSeq/summary` 等），无法承载 Auto Memory 四段账本与事件投影语义，且改变上下文/成本。
5. **把事件库迁到 `plugin:timeline/*`**：不可逆改写来源数据，违反“不对事件/检查点/来源数据做改写；只读优先”。

---

## 7. 版本变化、不可用、数据不匹配的回退方案（交付 8）

| 场景 | 探测/表现 | 回退行为 | 不静默/不崩溃保证 |
|---|---|---|---|
| 开关关闭（默认） | `timelineAdapterEnabled !== true` | 立即返回 `{enabled:false, ok:false, reason:'timeline-adapter-disabled', officialTimeline:null, autoMemoryEvents:null}`；不调用 `ctx.get('timeline')`/不读盘/不解析工作区 | 响应含 `fallbacks`；`/state` 未带参数完全不变；实测零 stateOf/零读盘 |
| 宿主未加载/禁用 Timeline | `ctx.get('timeline')` 为 `undefined` 或 `stateOf` 不存在 | `officialTimeline.available:false, compatible:false, reason:'timeline-service-unavailable'`（探测抛错→`timeline-probe-failed`；契约缺 `stateOf`→`timeline-service-contract-mismatch`）；事件只读摘要仍返回 | 显式 reason/message/fallback；Auto Memory 核心链路不依赖 Timeline（H1 真事件路由验证） |
| 无 live Session/无持久化 | `sessions.get(sessionId)` 拿不到/服务缺失 | `available:false, compatible:false, reason:'session-id-required'|'sessions-service-unavailable'|'session-not-live'`；事件路径可按显式 `ws` 独立读 | 不拿全局会话冒充；显式原因进 fallbacks |
| Timeline 读取抛错 | `stateOf(session)` 抛错 | `available:true, compatible:false, reason:'timeline-state-read-failed'`，错误文本截断写 `message`；事件侧照常 | try/catch 包裹；HTTP 仍 200 结构化结果，不崩溃 |
| 版本变化（返回包裹变化） | `stateOf` 返回对象无 `.view`（未来直接返回 view 或异步） | `await stateOf` 兼容同步/异步；无 `.view` 时把返回值视为 view 并记 warning `timeline-state-view-wrapper-missing`，再走形状校验 | 兼容分支有 warning；不假设固定版本号 |
| Timeline view 必需字段缺失/类型变化 | `trees/annotations/reports/activeTreeId/error` 缺失或非数组/非 string|null | `compatible:false, reason:'timeline-view-shape-mismatch'` + `issues[]` + `observedKeys`；拒绝猜测映射；事件侧独立返回 | `officialTimeline.view=null`、status=`incompatible`；不会把部分数据当完整数据 |
| Timeline 嵌套条目字段缺失/未知 | 坏 tree/task/report/annotation 或未知 enum | 坏条目跳过并 `dropped.*++`、`warnings`；未知 status 原值保留供诊断 + `task-status-unknown:` warning；未知字段丢弃；单条不匹配不拖垮整视图 | 有 `dropped/warnings` 计数，不静默；对象不崩溃 |
| 事件库路径不可解析/无身份 | 无 `sessionId` 且无显式 `ws`；或 `wsBound===false`；或路径解析抛错 | `autoMemoryEvents.ok:false, reason:'event-store-path-unavailable'`；`/state` handler 追加 `fallbacks: event-store-path-unresolved`（`workspace-unbound` / 解析错误摘要）；绝不回退到全局工作区 | 明示未取到数据而不是拿别的项目事件冒充 |
| 事件库缺失（新工作区） | `existsSync` false | 视为空数据：`ok:true, exists:false, total:0, events:[], warnings:['event-store-missing']`；不创建/不写文件 | 空状态可见，不报错不写盘 |
| 事件库损坏/结构不匹配 | 非法 JSON / 缺 `events` 数组 | `ok:false, reason:'event-store-corrupt'` / `'event-store-shape-mismatch'` + `message` + `fallback`；原文件不改写；Auto Memory 原入口照旧 | 显式报错，不崩溃；文件逐字节不变 |
| 事件部分条目坏/字段缺失 | events 含 null/缺 id/checkpoints 非数组/缺 sections | 跳过坏条目计数 `skipped`/`warnings`；部分合法时 `ok:true, reason:'event-records-partially-invalid'`；不写回 | 不静默丢数据：`storedTotal/total/skipped/warnings` 全量回报 |
| 事件量大 | 超过 `limit`（默认 200） | 返回前 `limit` 条：`returned/truncated:true` 显式标注，`storedTotal/total` 为全量 | 不静默截断 |
| 坏记录/坏条目极多 | 1000 条坏事件或坏任务 | `warnings` 上限 200 条，超出计入 `warningsOmitted`（如 1000 坏记录 → `warnings.length=200, warningsOmitted=800`）；`skipped/dropped` 仍为全量 | 不无限增长、不静默丢告警，专项测试断言 |
| `/state` 请求错误路径 | POST → 405；非 loopback → 403；开关非布尔 → 400 + `fields.timelineAdapterEnabled`；未知会话 → 200 但 `ok:false` + 明确 `fallbacks` | 不抛未捕获异常、不改配置/事件库；开关保持原值 | 测试 F3/F4 覆盖 |

**整体回退/卸载**：把 `timelineAdapterEnabled` 设回 `false`（或删除该配置键回落默认 false）即停止适配入口数据读取；彻底回滚只需 revert 本任务提交（不改事件/检查点/PLAN/Timeline log，无需数据迁移或备份回滚）。Timeline 关闭/卸载后 Auto Memory 原有白板看板、事件管理、语义分析、检索/注入链路全部不依赖它（H1 实测 event-list 真读 2 条事件成功；默认 `/state` 成功）。

---

## 8. 修改范围与未修改范围

**修改/新增（仅任务 C 相关）**：
- 新增 `lib/timeline-adapter.js`
- 修改 `lib/index.js`（import + `DEFAULT_CONFIG.timelineAdapterEnabled` + `/state` 显式只读分支）
- 修改 `lib/settings-safety.js`（新增开关布尔校验）
- 新增 `tests/smoke/smoke-test-task-c-timeline-adapter.mjs`
- 更新 `tests/smoke/smoke-test-r26-cross-layer.mjs`（`lib/index.js` 长度/sha 锁按实测重钉 + `timelineAdapter` 服务端专用参数豁免与说明；原 `BOARD_ONLY_PARAMS` 语义保持不变）
- 新增 `docs/timeline-adapter/SURVEY.zh-CN.md`、`docs/timeline-adapter/VERIFICATION.md`
- 新增 `docs/timeline-adapter/host-integration/`（`task-c-real-host.spec.ts` 真实宿主联调 spec、`stress-test.mjs` 压测脚本、`README.md` 结果记录）
- 新增 `docs/timeline-adapter/prototype-ui/`（`template.html`、`build-prototype.mjs`、生成的只读原型 `index.html`）

**未修改**：`lib/client.js` 及皮肤/生成区、白板看板（`plan-*`/`wb-*`/`kanban-*`）、事件存储/写入/重整/归属（`event-*`）、语义分析（`semantic-*`/`recall-*`/Python sidecar）、检索/注入/自动沉淀/反思/蒸馏链路、领域/团队/外部记忆/迁移模块、`package.json`、`cordis.patch.yml`、API 路由表与路由数、模型工具数。

---

## 9. 未验证项、偏差与阻塞诉求

**偏差记录（相对任务书原文）**：
- 任务书提到目标分支由 `teamwork/auto-memory-3410-recall-timeout-20261219` 重命名；实测 GitHub 远端 `origin/developer-preview` 的基线正是 `64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`（与任务书给出的基线 SHA 一致），本任务从该分支拉出个人分支 `feat/task-c-timeline-adapter-20261219`，基线无偏差。
- 任务书标注宿主测试不要替代本地 dsh；本机源码 `D:\Projects\clonefile\deepseek-harness` 已 `git fetch/pull --ff-only` 到 `master@9e7a095561`（`0.3.0-rc.4`），除源码级契约测绘外，还以**临时复制 spec 进宿主测试目录**的方式运行了真实 Timeline 插件 + 真实 live Session 联调（4/4 PASS）与宿主服务端 Timeline 全套单测（19 文件/240 测试 PASS）；宿主仓库跑完即删临时 spec、工作树保持干净。仍未启动真实 DSH Desktop GUI 完整进程 UI 联调。
- 第一阶段原型选择复用 `/state` 显式参数而不是新增路由；UI 并置采用独立离线只读原型页而不是改生产客户端，原因见 §6.4。

**已完成验证（对照早期版本已补齐）**：
1. 真实 `ctx.timeline`（真实 `@deepseek-ai/dsh-timeline` 插件）与真实 live Session 的端到端读取、真实工具任务树/批注/优先级、真实 `/timeline` checkpoint 导入、真实模型周期报告、委派 worker 隔离、真实 Auto Memory 事件库并置：`host-integration/task-c-real-host.spec.ts` 4/4 PASS；只读不变量（session log / plugin:timeline 记录 / view JSON / 事件库 sha256）逐项断言。
2. 宿主服务端 Timeline 既有单测 19 文件 / 240 测试 PASS（含真实多安装作用域 `timeline/installation`、报告 rollup/并发/失败、导出导入等）。
3. 版本兼容：0.2.2-rc.5 及更早无 Timeline 包（适配器显式回退 `timeline-service-unavailable`）；0.2.3-alpha.1 起有 Timeline，`stateVersion=9` 全程未变；alpha.1→HEAD 服务端差异仅 delegation/guidance 实现与两处 import 路径迁移；`0.2.3-alpha.4..HEAD` 服务端 src diff 为空；未来版本结构探测/异步/wrapper 缺失分支有测试覆盖。
4. UI 并置：独立离线只读原型页 `docs/timeline-adapter/prototype-ui/index.html` 已由真实联调快照生成并通过嵌入校验（不修改生产客户端）。
5. 压测：5000 事件库（3.42MB）默认 limit 39ms / 全量 47ms；50,000 任务视图（21.72MB）归一化 60ms；1000 坏记录触发 warning 上限修复（200 + `warningsOmitted=800`）。
6. 全量 smoke：当前分支 689 套件 `PASS 623 / FAIL 64 / TIMEOUT 2`；干净基线 688 套件 `PASS 620 / FAIL 65 / TIMEOUT 2 / FLAKY 1`；**当前失败集合 ⊂ 基线失败集合（无新增回归）**；失败归因于沙箱 safe-delete shim ≥50 次批量删除拦截、并行共享固定路径锁竞争及基线既有失败（`api-paths` 白名单 10 项、`delivery-settings-backend` 43 vs 41）；`la5-302-request-preservation` 在基线同样于 M2 后挂起（`exit=124`），两次全量统一 `--exclude` 并单独记录。

**仍未验证（如实列出）**：
1. 真实 DSH Desktop/Web GUI 完整进程同时加载 `@deepseek-ai/dsh-timeline` 与本插件后的界面级联调（真实插件 + live Session 后端链路已验证；GUI 渲染/交互未验证，UI 原型为离线单页）。
2. 0.3.0-rc.4 之后的未来宿主版本（结构探测/异步/wrapper 分支已测，但无真实未来版本运行实测）。
3. 生产环境超大数据量内存 profile（本地压测覆盖 5000 事件 / 50,000 任务，未做长时内存曲线与极端并发）。
4. 真实多用户的 `/timeline` 文件选择器交互与生产工作区中文路径/超大工作区数据（命令导入路径已实测，文件选择器 UI 未测）。

**需要其他任务配合的接口/写域边界**：
- 写域边界：本任务只写 `lib/timeline-adapter.js`、`lib/index.js` 的开关与 `/state` 分支、`lib/settings-safety.js` 的新键校验、任务 C 测试与文档；**不触碰**白板看板/事件管理/语义分析/检索写入链/客户端 bundle。
- 给后续 UI 或 A/B 的消费接口：`GET /api/dsh-auto-memory/state?timelineAdapter=1&sessionId=<sid>`（只读 JSON，schema `dsh_timeline_adapter_pre_v1`），配置键 `timelineAdapterEnabled`（默认 false）；模块导出 `lib/timeline-adapter.js` 的 `buildTimelineAdapterViewPre`/`describeTimelineAdapterPre`/`TIMELINE_CAPABILITY_MATRIX` 可供复用。
- 若 A/B 要在客户端接入只读页签：应只消费该只读入口并在开关为 false 时不渲染；不得让 Auto Memory 核心功能依赖 Timeline 或该适配器；不得写入事件/检查点/来源数据。
