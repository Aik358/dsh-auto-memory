# 任务 C 验证记录（VERIFICATION）

> 日期：2026-12-19（GMT+8）
> 环境：Windows / Git Bash；Node `v22.23.4`；npm `10.9.9`
> 仓库：`D:\Projects\dsh-auto-memory` 分支 `feat/task-c-timeline-adapter-20261219`（基线 `developer-preview` `64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`）
> 宿主源码：`D:\Projects\clonefile\deepseek-harness` `master` `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（`0.3.0-rc.4`，`@deepseek-ai/dsh-timeline@0.3.0-rc.4`）
> 测试声明：所有测试在临时 `DSH_HOME` 内执行，测试隔离配置把 `memoryRoot`/`userMemoryDir` 钉在临时目录，不写真实 `~/.dsh/memory`；`deepseek-harness` 仅拉取/运行既有测试，未修改其工作树（`git status -sb` 干净）。

---

## 1. 验收场景与结果总表

| 场景 | 用例 | 结果 | 关键证据 |
|---|---|---|---|
| 默认开关关闭 | A1 / C1 / C2 | **PASS** | `DEFAULT_CONFIG.timelineAdapterEnabled === false`；`GET /config` 回读 false；`POST /config "yes"` → 400（F4）；未带 `timelineAdapter` 的 `/state` 不含 `timelineAdapter` 键（C1）；关闭 + 显式参数返回 `enabled:false, reason:'timeline-adapter-disabled'` 且 `stateOf` 调用次数 0、损坏事件库不被读取（C2） |
| 开关开启（真实开关写路径） | B1 | **PASS** | 真实 `POST /config {"timelineAdapterEnabled":true}` → 200；`GET /config`、`engine.config`、磁盘 `dsh-auto-memory.json` 均回读 true |
| 开启后真实读取两侧 | B2 | **PASS** | `GET /state?timelineAdapter=1&sessionId=sess-task-c` → 200；`status={officialTimeline:'ready',autoMemoryEvents:'ready'}`；`timelineTreeCount=1/taskCount=2/reportCount=1/annotationCount=1/eventCount=2`；`Timeline.stateOf` 真实调用 1 次；事件摘要含真实 `event-store.json` 的 2 个事件及检查点/四段；`append/edit` 调用 0 |
| 只读不变量 | B3 / H1 | **PASS** | 事件库读取前后 sha256 一致、解析后对象 JSON 一致；时间线 view 对象 JSON 前后一致；适配器模块无写盘路径；`append`/`edit` 调用计数 0；测试收尾删临时目录 |
| Timeline 不可用 | D1 / D2 / D3 | **PASS** | 未加载 `ctx.timeline`：`officialTimeline.available:false, reason:'timeline-service-unavailable'`，事件侧 `ready` 总 2 条；`stateOf` 抛错 → `available:true, compatible:false, reason:'timeline-state-read-failed'` + message 透传；`ctx.get` 抛错 → `probe.reason:'timeline-probe-failed'`；全部不崩溃 |
| Timeline 版本变化/结构不匹配 | E1 / E2 / E3 | **PASS** | 缺 `activeTreeId/error`（以及缺 arrays）→ `compatible:false, reason:'timeline-view-shape-mismatch'`, `issues` 显式；`stateOf` 同步/异步均兼容，直接返回 view 无 wrapper 时 `warnings:['timeline-state-view-wrapper-missing']` 仍可读；坏树/任务/报告/annotations 计 `dropped` + `warnings`，未知状态保留原值供诊断但不带入未知字段 |
| 空数据 | F1 / F2 | **PASS** | 空 Timeline view + 新工作区无事件库：`ok:true, status.officialTimeline:'ready', status.autoMemoryEvents:'empty'`, `exists:false`, `events:[]`, `warnings:['event-store-missing']`；空库 `events:[]` 也能成功返回 0 条 |
| 数据字段缺失/损坏/不匹配 | F2 | **PASS** | 损坏 JSON → `ok:false, reason:'event-store-corrupt'`，原文件 `{broken` 逐字节不变；`events` 非数组 → `reason:'event-store-shape-mismatch'`；部分坏事件（null/缺 id/checkpoints 非数组）→ `ok:true, storedTotal=3, skipped=2, total=1, reason:'event-records-partially-invalid'` + 3 类 warnings；无路径 → `reason:'event-store-path-unavailable'`；超过 `limit` → `truncated:true, returned=2, total=5` |
| 错误路径 | F3 / F4 / F5 | **PASS** | `POST /state` → 405；非回环 IP → 403；无 `sessionId`/`ws` → 200 + `ok:false, reason:'all-read-sources-unavailable'`，官方 `session-id-required`、事件 `event-store-path-unavailable`；未知会话 → `session-not-live` + `event-store-path-unresolved` fallback；显式 `ws` 无 `sessionId` → 事件侧 `ready` 2 条、官方侧 `session-id-required`（F5）；非布尔开关值 → 400 + `fields.timelineAdapterEnabled`，已生效开关保持原值 |
| Timeline 关闭时 Auto Memory 独立运行 | H1 + 宿主测试 | **PASS** | Timeline 未加载 + 适配开关关闭：常规 `GET /state?ws=…` 200 且无 `timelineAdapter` 键；既有 `GET /api/dsh-auto-memory/event-list?sessionId=sess-task-c&all=1` 返回 200、`total=2`、包含真实事件 id；事件库 sha256 仍不变；独立测试中 `memory_event` 等 22 工具、88 路由仍注册 |

关键测试输出摘录（`node tests/smoke/smoke-test-task-c-timeline-adapter.mjs`）：

```
[dsh-auto-memory] ready: engine + 22 tools + injection + 88 routes (external memory: 13 sources)
EVIDENCE event-store: <TEMP>/memory-root/.../handoff/event-store.json events=2 sha16=...
EVIDENCE routes=88 tools=22 matrix=15
PASS A1 ... default false ...
PASS B1 真 POST /config 打开开关 ...
EVIDENCE adapter: {"enabled":true,"ok":true,"status":{"officialTimeline":"ready","autoMemoryEvents":"ready"},"reason":null,"trees":1,"tasks":2,"reports":1,"events":2,"stateOfCalls":1}
PASS B2 ...
PASS B3 ...
PASS C1 ... C2 ... D1 ... D2 ... D3 ... E1 ... E2 ... E3 ... F1 ... F2 ... F3 ... F4 ...
EVIDENCE independent event-list status=200 total=2 keys=ok,total,events,nextCursor,_resolved
PASS H1 ...
PASS 18 / FAIL 0
```

---

## 2. 执行的命令与结果

### 2.1 任务 C 专项测试

| 命令 | 结果 |
|---|---|
| `node --check lib/timeline-adapter.js && node --check lib/index.js && node --check lib/settings-safety.js && node --check tests/smoke/smoke-test-task-c-timeline-adapter.mjs && node --check tests/smoke/smoke-test-r26-cross-layer.mjs` | **exit 0**（`SYNTAX_OK`） |
| `node tests/smoke/smoke-test-task-c-timeline-adapter.mjs` | **PASS 18 / FAIL 0**（约 12.5s；`process exit code=0`） |
| `node tools/run-smoke.mjs --jobs=4 --timeout=90000 --filter=task-c-timeline-adapter` | **PASS 1 / FAIL 0**（12.5s） |

### 2.2 相关既有回归（全绿）

以下套件在本分支实测通过（`node tools/run-smoke.mjs --jobs=4 --timeout=90000 --filter=<name>` 或直接运行）：

- `smoke-test-r26-cross-layer.mjs`：**PASS 27 / FAIL 0**（已按实测重钉 `lib/index.js` LF 长度 `1709723 → 1713038`、sha16 `ECDAC27C94089D2C → 766CC63EA5E4DECA`；新增服务端专用查询参数 `timelineAdapter` 豁免说明；未新增路由/工具/导出）
- `smoke-test-client-loadable.mjs`：**PASS 34 / FAIL 0**（客户端文件未改动）
- `smoke-test-task36-p2b-backend.mjs`：**91 PASS / 0 FAIL**（路由数 88、API 表 88 保持）
- `smoke-test-team-routes.mjs`：**84 PASS / 0 FAIL**
- `smoke-test-settings-safety.mjs`：**PASS**
- `smoke-test-settings-emit-effective-config.mjs`：**PASS**
- `smoke-test-config-transactions.mjs`：**PASS**
- `smoke-test-i335-settings-entry.mjs`：**PASS**
- `smoke-test-iter5-skin.mjs`：**PASS**（客户端/皮肤字节锁不受影响）
- `smoke-test-r27-timeline-card.mjs`：**PASS**（既有 Auto Memory 自研时间轴卡片不受影响）
- `smoke-test-settings-routes-safety.mjs`：**PASS**
- `smoke-test-issue407-settings-expansion.mjs`：**PASS**
- `smoke-test-issue376-startup-config.mjs`：**PASS**
- `smoke-test-settings-sync.mjs`：**PASS**
- `smoke-test-a25-procedure-correction-zero.mjs`：**PASS**（含 `DEFAULT_CONFIG` 白名单与真宿主 `/config` 回归）
- `smoke-test-v6-b1-event-store-v2.mjs`：**PASS**
- `smoke-test-v4-event-store.mjs`：**PASS**
- `smoke-test-doc-code-consistency.mjs`：**PASS**

### 2.3 宿主 DSH 真实 Timeline 单测（验证测绘契约基于可执行源码）

命令（在 `D:\Projects\clonefile\deepseek-harness`，仅运行既有测试，未改源码）：

```sh
pnpm exec vitest run --config vitest.config.ts \
  packages/experimental/timeline/tests/checkpoint.spec.ts \
  packages/experimental/timeline/tests/projection.spec.ts
```

结果：

```
✓ packages/experimental/timeline/tests/checkpoint.spec.ts (14 tests)
✓ packages/experimental/timeline/tests/projection.spec.ts  (8 tests)
Test Files  2 passed (2)
     Tests  22 passed (22)
  Duration  3.42s
```

说明：该仓库 `master` 已 pull 到 `9e7a095561`（`0.3.0-rc.4`），与之前读到的 `0.3.0-rc.1` 相比 `packages/experimental/timeline/src` 无差异（仅 `package.json` 版本与 `docs/preview*.svg` 变化）。

### 2.4 基线既有失败（非本任务引入，未顺手改无关代码）

1. `node tests/smoke/smoke-test-api-paths.mjs` → **A2 失败**：宿主独有实际列表多 `/api/dsh-auto-memory/upgrade-cancel`，但白名单未登记。核实：基线 `origin/developer-preview:lib/index.js` 已含 `upgrade-cancel`（2 处），`lib/client.js` 无该路径（0 处）；本任务 diff 未改 `API` 表/客户端，属于基线已有漂移。
2. `node tests/smoke/smoke-test-delivery-settings-backend.mjs` → 13 项中 **12 pass / 1 fail**（test 09：`Object.keys(mod).length` 期望 41 实际 43）。核实：`git diff origin/developer-preview -- lib/index.js` 不含任何新增 `export` 行；当前与基线导出均为 43 个，属基线陈旧计数锁。
3. `node tools/run-smoke.mjs --filter=settings-parity` → 依赖外部路径 `file:///D:/dam-release-3.4.10/lib/index.js`（本机不存在该目录），属环境夹具依赖，非本任务改动导致。

> 上述三项均未修改（遵守“只动任务 C 相关模块，不顺手改无关代码/测试锁”的约束）；如实列在 PR 未验证/基线问题中。

---

## 3. 证据强度说明（对照验收口径）

- **不是静态截图/源码字符串**：`smoke-test-task-c-timeline-adapter.mjs` 真实 `import` 适配模块与测试副本完整 `lib/index.js`；真实 `apply(ctx)` 注册全部 88 条路由/22 个工具；通过真实 `POST /config` 写配置并落盘回读；通过真实 `GET /state` 路由调用 handler；真实读取由 `event-store.js` 写 API 生成的事件库文件（非硬编码响应）；实测 `Timeline.stateOf` 被调用 1 次、`append/edit` 调用 0 次；读取前后事件库 sha256 与 Timeline view JSON 完全一致。
- **开关行为可验证**：同一真实 `/state` 路由在 `timelineAdapterEnabled=false/true` 与是否带 `timelineAdapter=1` 下返回不同且可断言的 JSON 结构；关闭时对损坏事件库与 spy Timeline 均零读取。
- **Timeline 关闭时 Auto Memory 独立运行**：宿主未加载 Timeline（`services.timeline=undefined`）且适配开关关闭时，既有 `/state` 正常、既有 `/event-list` 真实读出事件库 2 条事件（含真实 event id）；不改客户端、不改事件/白板/语义模块。
- **不崩溃、不静默吞错**：坏 JSON、shape mismatch、缺失字段、坏条目、超限截断、无身份、未知会话、方法/回环/非法值错误路径均返回显式结构化字段并进入断言；原文件字节不被改写。

---

## 4. 未验证项清单（与 PR 对齐）

1. 真实 DSH Desktop/Web 进程同时启用 `@deepseek-ai/dsh-timeline` 与本插件后，真实 `ctx.timeline` 服务与真实 live Session 的端到端加载（本测试用按源码 schema 构造的服务 stub，宿主真实单测另跑验证契约）。
2. 真实多 Timeline 安装作用域（`timeline/installation` 归属选择）、真实子代理委派/工具屏蔽、真实 `/timeline` checkpoint 文件导入与真实模型周期报告链路。
3. 旧版宿主（0.2.x/更早，Timeline 可能缺失或 schema 不同）与未来版本（仅做结构探测与兼容分支，未逐版本实测）。
4. 客户端只读 UI 并置页面（明确不在第一阶段）。
5. 全量 smoke 回归未全部跑完（已跑上列直接相关套件；上述 3 项基线/环境失败已单独核实非本任务引入）。
6. 大数据量事件库性能/内存压测（仅小样本 + limit 截断逻辑测试）。
