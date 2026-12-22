# 官方 Timeline 与 Auto Memory 的只读契约

适用范围为 DSH `0.3.0-rc.1` 至 `0.3.0-rc.4` 的官方实验包，以及 Auto Memory 的 `v4_event_store_v2`。当前分支已交付[适配内核](../lib/timeline-adapter.js)、[内核测试](../tests/smoke/smoke-test-timeline-adapter.mjs)以及默认关闭的[客户端只读伴随卡接线](../lib/client.js)与[接线回归测试](../tests/smoke/smoke-test-timeline-client-bridge.mjs)。白板、事件管理、语义分析始终从 Auto Memory 取数，关闭伴随卡无需迁移或恢复数据。

## 1. 官方能力与核对范围

四个 RC 的 `packages/experimental/timeline/src` Git 树均为 `050fa21fb1da48d04578c71028224f6578b96c06`。下文引用 rc.4，版本间的包清单有变化。官方将 [`@deepseek-ai/dsh-timeline` 列为默认关闭的可选包](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/util/official-bundles/src/bundles.ts#L59-L69)，实验能力没有跨版本稳定性保证。

- 每个会话可创建、选择、编辑和移除多棵任务树。树内有父子层级、完成量、权重、串并行模式、剩余量、优先级、备注及修订历史。
- 官方客户端提供任务与区间报告视图、时间缩放、工具回执、讨论与回复。树和任务支持优先级管理或暂停、恢复请求，报告可供讨论。
- [五个 Agent 工具](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/tools.ts)分别为 `timeline_tree` 建树或选树、`timeline_tasks` 批量编辑、`timeline_pull` 检查下一步与阻塞、`timeline_read` 读取计划和讨论或报告、`timeline_reply` 回复讨论。官方还安装规划引导、委派和提醒。
- [命令](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/command.ts) `/timeline @plan.timeline.json [--continue] [--copy]` 用于导入，可请求继续工作或创建副本。官方另提供单树导出、定时模型报告与分层汇总。适配器不调用上述工具、命令或模型。

## 2. 数据模型与生命周期

1. [Host 安装](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/index.ts#L32-L55)先检查冲突，再注册 SessionProjection 和 [TimelineStorage](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/storage.ts)。Host 可通过 `ctx.timeline` 或 `ctx.get('timeline')` 获得服务。服务的 `available(session)` 检查会话仍在线且具备持久化能力，`stateOf(session)` 读取投影。内部 `TimelineReader` 只要求后者。
2. [投影](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/projection.ts#L86-L157)使用 `key: 'timeline'`、`stateVersion: 9`。恢复态含 sessionId、活动区间、工具计数、待发布导入和回执。Client 只接收 `state.view`，初始值为 `{ trees: [], annotations: [], activeTreeId: null, reports: [], error: null }`。分叉回放继承切点上的计划，跳过继承段的报告和失败，清理未决请求与重试上下文。
3. [会话记录](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/records.ts#L253-L312)按序折叠。下表列全 12 个 `plugin:timeline/` 后缀，记录的 `version: 1`、恢复态版本和便携文件版本各自独立。

| 后缀 | 用途 |
| --- | --- |
| `tree`、`select`、`remove` | 保存整树及调用回执、切换活动树、移除树及关联讨论 |
| `import`、`import-ready` | 导入树与讨论。带 prepared 标记时等持久化完成，再按 callId 发布 |
| `annotation`、`reply`、`delivery` | 写入讨论或控制请求、回复、确认控制请求投递结果 |
| `priority` | 调整指定树中任务的优先级 |
| `request`、`report`、`failure` | 记录报告请求及上下文引用、写入区间结果、记录失败。成功报告可清除错误 |

4. [调度器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/reports.ts)按活动与覆盖度生成基础报告，有活动时可调用 LLM，无活动可标为 `no-activity`。[默认策略](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/policy.ts#L4-L12)为 15 分钟基础间隔、两级 4 倍汇总。报告层级允许 0 至 4，`children` 引用子报告。三段 `summary.progress / uncertainties / userActions` 都是字符串数组。七天窗口约束报告和活动历史，任务树不按七天自动过期。
5. [便携文件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/checkpoint.ts)为 UTF-8 JSON，最多 2 MiB。根必需 `format: "dsh-timeline-tree"`、`version: 1`、`title`、`tasks`，可选 `description / elapsedMs / discussions / metadata`。最多 1,000 项任务和 10,000 条普通讨论，权重字段名为 `weight`。文件不携带报告或实时控制请求。官方恢复时生成新树和讨论身份，原 active 叶子等待继续。内核仅解析文本，绝不恢复计划。

## 3. 身份、时间、关系与扩展点

- [树与任务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/records.ts#L7-L117)用非空、最长 80 字符的 ID。宿主常生成 `tree-`、`report-`、`note-` 加 16 位十六进制的标识，讨论还支持 UUID。任务 ID 由 Agent 在树内分配。关联键使用 `(sessionId, treeId, taskId)`，禁止按标题、时间或裸 taskId 跨会话合并。导出的 `metadata.sourceSessionId / sourceTreeId` 仅供说明。
- `parent: null` 表示根级，其他值指向同树父项。层级表达工作分解，不能据此推断依赖、事件因果或检查点链。讨论目标为 tree、task 或 report，reply 挂在讨论下。报告范围属于整个会话，没有任务树外键。
- `createdAt / updatedAt / lastTaskUpdate / start / end` 使用 Unix 毫秒。报告的覆盖结束时间可早于生成时间，筛选时用 `end`。官方按最新覆盖点保留历史，伴随卡按传入的 `nowMs` 过滤最近七天。展示用时间必须有限且为正，未知值为 `null`，不渲染纪元日期。文件中的 `elapsedMs` 是时长。
- [Auto Memory 客户端](../lib/client.js)已注入 `sessions`。按[官方客户端读法](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/client/index.ts#L185-L219)，用 `sessions.binding(sid)?.session.projections.faceOf('timeline')` 找到 face，再调用 `getSnapshot()`。官方[投影存储](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/api/session-controller/src/client/sessions/projection-store.ts#L85-L114)可为缺失键返回稳定 face 和 undefined 快照。拿到 face 并不能证明插件已启用。
- 不导入官方包，不注册同名投影。独立包 `@magolor/dsh-timeline` 与官方实验包同时开启会触发 `TIMELINE_PLUGIN_CONFLICT`。由用户在宿主中选择其一，适配层不改插件配置，也不从空快照推断冲突。

## 4. 五维映射矩阵

Auto Memory 一侧依据 [event-store](../lib/event-store.js) 的 `EVENT_STORE_SCHEMA`、`emptyEventPre`、`PERCEPT_ITEM_FIELDS` 和检查点追加校验。

| 维度 | 官方 Timeline | Auto Memory | 适配结论 |
| --- | --- | --- | --- |
| 范围与持久性 | 当前会话、多树、七天报告窗口 | 工作区跨会话长期事件账本 | 并置，保留各自范围 |
| 身份与关系 | 树、父子任务、上下级报告、讨论目标 | 事件 ID、成员文件、追加式检查点和来源 | 复用官方 ID 在卡内定位，不合并身份 |
| 状态与进度 | 六态任务、完成量、权重与继承优先级 | active / paused / closed、pausedReason、检查点 | 复用叶子汇总，禁止将 blocked 转为事件暂停 |
| 语义与协作 | 定时三段报告、备注与讨论 | goal / doing / deadend / next，四类 percept | 并置提示，保留原始事件语义 |
| 溯源与迁移 | 单树文件、自由 metadata、修订记录 | 成员文件、检查点指针、完整 64-hex 文件指纹 | 仅预览文件，不生成证据或迁移记录 |

## 5. 能力取舍

- **可复用**。读取活动树标题、叶子状态、有效优先级、进度、阻塞备注和报告摘要。离线解析便携树，原样保留 metadata JSON 值。
- **可并置**。官方的下一步建议与白板 next、近期不确定项与历史弯路、用户待办与承诺可分区查看。每块都保留来源和时间范围。
- **无法等价适配**。跨会话归组、事件改名或关闭、检查点追加与回放、四类感知、文件身份复验和语义索引全部留在 Auto Memory。

## 6. 为什么不能自动转换

报告会滚动过期，父子区间会重叠。将两级报告追加成检查点会重复计入工作量，且无法复原丢失区间。模型的不确定项没有记录已尝试且失败的方案，不能填入 `deadend`。普通讨论没有 `userPercept`、`agentTrace`、`sharedGround`、`commitments` 所需的来源、反驳、确认与履约语义。自由 metadata 可以被编辑，不能证明文件原始内容或归一化内容的身份。Auto Memory 的 `rawSha256 / normalizedSha256` 要求完整 64 位十六进制，任务 ID 和短摘要均不足以替代。

## 7. 只读伴随卡契约

独立开关（`localStorage['dam.timelineAdapter.enabled']`）默认关闭。`EventView` 只在明确启用时读取宿主 `sessions` 引用，按当前会话生成只读伴随卡，切换会话或关闭时立即退订并清空旧快照：

```js
const result = enabled === true
  ? evaluateTimelineAdapterState({ enabled, sessions: ctx.sessions, sessionId: sid, nowMs: Date.now() })
  : evaluateTimelineAdapterState({ enabled: false })
```

| 导出 | 返回值及约束 |
| --- | --- |
| `TIMELINE_ADAPTER_STATES` | 冻结的七态枚举，键为大写，值见下表 |
| `probeTimelineFace(sessions, sessionId)` | `{ state, reason, face? }`。ready 只表示可读，不读快照、不订阅 |
| `normalizeTimelineView(rawView, opts?)` | `{ state, reason, warnings, truncated, view }`。仅复制展示字段，丢弃不可解析的节点，严重错误时 view 为 null |
| `projectTimelineCompanionModel(rawView, context?)` | `{ state, reason, warnings, truncated, model }`。context 可传 sessionId、nowMs 和归一化上限 |
| `evaluateTimelineAdapterState({ enabled, sessions, sessionId, nowMs?, rawViewOverride? })` | 同上。只有自身属性 enabled 严格等于 true 才继续。覆盖快照仅供离线测试，提供时绕过宿主 |
| `parsePortableTimelineJson(input, opts?)` | 输入 JSON 文本，返回 `{ ok, reason, data }`。maxBytes 只能收紧上限。metadata 只作为数据保留，不能合并到配置、样式或对象原型 |
| `timelineContractGuards()` | 内联所需的共享校验与非递归拓扑遍历助手，无宿主状态 |

**展示口径**

- 卡片标明 **仅当前会话只读参考 · 非 Auto Memory 事件账本**。读取 `model.source / sessionId / readOnly / boundary`。只将内容作为文本渲染。宿主 face 和原始对象不进入 iframe、事件库、检索或日志。
- `activeTree` 仅取 activeTreeId 精确匹配的树。按[官方任务语义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/timeline/src/tasks.ts#L265-L320)排除 retired，`counts` 只统计 done、active、blocked、pending 叶子，paused 计入 pending 并另报 `pausedCount`。叶子进度用 done 二元组，兄弟按 timeShare 加权，逐层汇总。未全部完成最高显示 99%。无可计量任务或图不完整时 `progressPercent` 为 null。
- `topActive / topBlocked / topP0` 各最多三项。子优先级覆盖继承值，同优先级优先 active。`nextTask` 仅从 active 或 pending 选取，阻塞原因看 topBlocked 的 note。图不完整时不推荐下一步。
- `reports` 保留最近五条区间及其三段 summary，按 end 降序，同结束时间高层优先。保留 level、children 和 source，不将多级报告累加。内核不取系统时间，省略 nowMs 时用最新报告 end 作为离线回放基准。实时界面须传当前毫秒数，避免长期静默会话显示旧报告。
- `maxTrees / maxTasks / maxReports / maxAnnotations` 的默认值和硬上限分别为 16 棵、每树 1,000 项、末尾 1,024 份、末尾 512 条。标题最多 120 个 UTF-16 单元。超限标记 truncated 和 degraded，部分计数须标为不完整。图遍历按节点线性处理，不递归追溯父链。
- 未来内联需将枚举及全部具名函数一起序列化。测试实际执行这一组声明。内核不注册监听器，生产接入由独立组件管理 `face.subscribe` 与取消订阅，不能把伴随卡状态作为白板加载条件。

## 8. 降级与复验

前四类展示提示为关闭、宿主不支持、官方投影不可用、当前没有任务树。切换会话时单列等待绑定态。成功和异常各有独立状态，避免将数据损坏解释为空。

| 状态 | 条件与处理 |
| --- | --- |
| `disabled` | 默认或显式关闭，不读取 sessions、覆盖快照或宿主属性，隐藏卡片 |
| `host_unsupported` | 0.2.x 等旧宿主缺少 sessions、binding、projections 或 faceOf，保留 Auto Memory 原有界面 |
| `plugin_inactive` | 0.3.0+ 无 face 或快照尚不可用，提示检查官方插件或等待投影，不能据此断言卸载 |
| `no_session` | sid 为空或没有绑定，清空旧卡，等新绑定 |
| `empty` | 合法投影没有树，无需创建默认树 |
| `ready` | 显示当前会话伴随卡，不写回 |
| `degraded` | 访问抛错、投影错误、身份错配、字段漂移、截断或非法图。只显示原因码与可验证的部分，model 为 null 时隐藏内容 |

宿主升级时按能力探测，不能用版本号推断可用性。未来未知字段进入 warnings，未知文件版本直接拒绝。切换 sid 时先取消旧订阅并撤下旧卡，再绑定新 face。回调须核对捕获的 sid 和绑定代次，丢弃迟到结果。官方 wire 本身不含 sessionId，内核只能核对绑定及显式附带的身份，无法从无标记的离线快照反推来源。

在仓库根目录执行以下命令，语法检查应成功，冒烟测试应报告 ALL PASS。

```sh
node --check lib/timeline-adapter.js
node tests/smoke/smoke-test-timeline-adapter.mjs
node tests/smoke/smoke-test-timeline-client-bridge.mjs
```

测试通过抛错 Proxy、属性访问计数、冻结 face、合成 wire 数据与 VM 真渲染 `EventView` 验证了禁用零接触、默认关闭零探测、七态降级、订阅推送与切会话退订清理，以及内联块与 [lib/timeline-adapter.js](../lib/timeline-adapter.js) 逐字节一致。尚未验证在真实升级至 DSH `0.3.0-rc.1+` 的线上桌面宿主中开启实验包后的端到端联调（隔离靶场与 VM 已模拟全态）。回退时保持默认关闭即可，无需数据回滚。
