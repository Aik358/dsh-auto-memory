# 任务 C 验证记录（VERIFICATION）

> 日期：2026-12-19（GMT+8）
> 环境：Windows / Git Bash；Node `v22.23.4`；npm `10.9.9`
> 仓库：`D:\Projects\dsh-auto-memory` 分支 `feat/task-c-timeline-adapter-20261219`（基线 `developer-preview` `64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`）
> 宿主源码：`D:\Projects\clonefile\deepseek-harness` `master@9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（`0.3.0-rc.4`，`@deepseek-ai/dsh-timeline@0.3.0-rc.4`）
> 测试声明：Auto Memory 专项/既有回归测试在临时 `DSH_HOME` 内执行，测试隔离配置把 `memoryRoot`/`userMemoryDir` 钉在临时目录；宿主机联调临时复制 spec 到宿主测试目录运行后立即删除，宿主工作树保持干净（无修改/新增留痕）。

---

## 1. 验收场景与结果总表

| 场景 | 用例 | 结果 | 关键证据 |
|---|---|---|---|
| 默认开关关闭 | A1 / C1 / C2 | **PASS** | `DEFAULT_CONFIG.timelineAdapterEnabled === false`；`GET /config` 回读 false；`POST /config "yes"` → 400（F4）；未带 `timelineAdapter` 的 `/state` 不含 `timelineAdapter` 键（C1）；关闭 + 显式参数返回 `enabled:false, reason:'timeline-adapter-disabled'` 且 `stateOf` 调用 0 次、损坏事件库不读取（C2） |
| 开关开启（真实开关写路径） | B1 | **PASS** | 真实 `POST /config {"timelineAdapterEnabled":true}` → 200；`GET /config`、`engine.config`、磁盘 `dsh-auto-memory.json` 回读 true |
| 开启后真实读取两侧 | B2 | **PASS** | `GET /state?timelineAdapter=1&sessionId=sess-task-c` → 200；`status={officialTimeline:'ready',autoMemoryEvents:'ready'}`；`trees=1/tasks=2/reports=1/annotations=1/events=2`；`Timeline.stateOf` 调用 1 次；事件摘要含真实 `event-store.json` 的 2 事件/检查点/四段；`append/edit` 调用 0 |
| 只读不变量 | B3 / H1 | **PASS** | 事件库读取前后 sha256 一致、解析对象一致；Timeline view JSON 前后一致；适配器模块无写盘路径；`append/edit` 计数 0；临时目录收尾删除 |
| Timeline 不可用 | D1 / D2 / D3 | **PASS** | 未加载 `ctx.timeline` → `available:false, reason:'timeline-service-unavailable'`，事件侧 `ready`；`stateOf` 抛错 → `reason:'timeline-state-read-failed'` + message；`ctx.get` 抛错 → `reason:'timeline-probe-failed'`；不崩溃 |
| Timeline 版本变化/结构不匹配 | E1 / E2 / E3 | **PASS** | 缺 `activeTreeId/error`/arrays → `compatible:false, reason:'timeline-view-shape-mismatch'` + `issues`；同步/异步 `stateOf` 兼容；直接返回 view 无 wrapper → `warning:'timeline-state-view-wrapper-missing'` 仍可读；坏条目计 `dropped` + `warnings`，未知状态保留原值、不携带未知字段；1000 坏任务 → `warnings=200, warningsOmitted=800` |
| 空数据 | F1 | **PASS** | 空 view + 无事件库：`ok:true, status.officialTimeline:'ready', autoMemoryEvents:'empty', exists:false, events:[], warnings:['event-store-missing']` |
| 数据字段缺失/损坏/不匹配 | F2 | **PASS** | 损坏 JSON → `event-store-corrupt` 原文件逐字节不变；`events` 非数组 → `event-store-shape-mismatch`；部分坏条目 → `ok:true, skipped=2, total=1, warnings 3 类, warningsOmitted=0`；无路径 → `event-store-path-unavailable`；超 `limit` → `truncated:true, returned=2, total=5`；1000 坏记录 → `warnings.length=200, warningsOmitted=800` |
| 错误路径 | F3 / F4 / F5 | **PASS** | `POST /state` → 405；非回环 → 403；无 `sessionId/ws` → 200 + `ok:false, reason:'all-read-sources-unavailable'` + 两侧显式 reason；未知会话 → `session-not-live` + `event-store-path-unresolved`；显式 `ws` 无 `sessionId` → 事件侧 ready、官方侧 `session-id-required`；非布尔开关值 → 400 + `fields.timelineAdapterEnabled`，原值保持 |
| Timeline 关闭时 Auto Memory 独立运行 | H1 | **PASS** | Timeline 未加载 + 开关关闭：常规 `GET /state?ws=…` 200 且无 `timelineAdapter` 键；`GET /event-list?sessionId=sess-task-c&all=1` 200、`total=2`、真实事件 id；事件库 sha256 不变；22 工具 / 88 路由仍注册 |
| **真实宿主插件联调** | 宿主 spec 4 用例 | **PASS 4/4** | 真实 `@deepseek-ai/dsh-timeline` 插件 + 真实 live Session + `ctx.get('timeline')` 探测成功；真实 `timeline_tree/timeline_tasks` 任务树、真实 `annotate` + `priority` 写入后由适配器读出；真实事件库并置 `coexistence.ready=true`；真实 `/timeline @file --copy` 导入（零模型请求）；委派 worker 无 timeline 工具且适配器读 worker `trees=0`；真实模型周期报告 `source='model'`、summary 非空；调用前后 session log 数、`plugin:timeline/*` 记录数、view JSON、事件库 sha256 全部不变 |
| **宿主服务端 Timeline 单测** | 19 spec | **PASS 240/240** | 含 `delegation / reports(68) / transfer / tools / pull / reminders / guidance / storage / projection / checkpoint` 等 |
| **版本兼容** | 0.2.x / 0.3.x | **PASS** | `dsh-v0.2.2-rc.5` 及更早无 Timeline 包（`git ls-tree | wc -l = 0`），旧 ctx 探测 → `timeline-service-unavailable` 显式回退；0.2.3-alpha.1 起有 Timeline，`stateVersion=9` 未变；alpha.1→HEAD 服务端差异仅 delegation/guidance 实现与两处 import 迁移（`0.2.3-alpha.4..HEAD` 服务端 src diff 为空） |
| **压测** | 5000 事件 / 50k 任务 | **PASS 5/5** | 3.42MB 事件库 limit 39ms / 全量 47ms；21.72MB 视图 50,000 任务归一化 60ms；1000 坏记录 `warnings=200, warningsOmitted=800`；关闭开关零读取 0ms |
| **只读并置原型页** | 离线单页 | **PASS** | `prototype-ui/index.html` 由真实联调快照生成（37,523 bytes，嵌入 JSON 校验 `schema=dsh_timeline_adapter_pre_v1, trees=1, tasks=3, annotations=1, events=2, matrix=15`，占位符已替换，无外部依赖） |
| **全量 smoke 对照** | 689 vs 基线 688 | **无新增回归** | 当前：`PASS 623 / FAIL 64 / TIMEOUT 2 / FLAKY 0`；干净基线：`PASS 620 / FAIL 65 / TIMEOUT 2 / FLAKY 1`；当前失败集合 ⊂ 基线失败集合，`current-only=∅`，`baseline-only=v5-p1-inject-throttle`；任务 C 新增测试全量中 PASS |

---

## 2. 执行的命令与结果

### 2.1 任务 C 专项测试

| 命令 | 结果 |
|---|---|
| `node --check lib/timeline-adapter.js && node --check lib/index.js && node --check lib/settings-safety.js && node --check tests/smoke/smoke-test-task-c-timeline-adapter.mjs && node --check tests/smoke/smoke-test-r26-cross-layer.mjs` | **exit 0** |
| `node tests/smoke/smoke-test-task-c-timeline-adapter.mjs` | **PASS 18 / FAIL 0**（15.3s；新增 warnings 上限断言） |
| `node tools/run-smoke.mjs --jobs=1 --timeout=90000 --filter=task-c-timeline-adapter` | **PASS 1 / FAIL 0** |

### 2.2 真实宿主联调 / 宿主单测 / 版本 / 压测（详见 `host-integration/README.md`）

| 命令 | 结果 |
|---|---|
| 复制 `host-integration/task-c-real-host.spec.ts` 到宿主 tests 后 `pnpm exec vitest run --config vitest.config.ts packages/experimental/timeline/tests/task-c-real-host.spec.ts` | **4/4 PASS**（`Test Files 1 passed (1), Tests 4 passed (4)`）；跑完删除临时 spec，宿主 `git status -sb` 干净 |
| 宿主服务端 19 个 `*.spec.ts`（排除 `*.client.*`）`vitest run` | **19 files / 240 tests PASS**（23.19s） |
| `git diff --stat dsh-v0.2.3-alpha.1..HEAD -- packages/experimental/timeline/src ':!.../client'`；`git ls-tree dsh-v0.2.2-rc.5 ... | wc -l` | 4 files changed（delegation 45、guidance 9、projection 2、storage 2）；旧 tag 0 文件；`stateVersion=9` 不变 |
| 旧版 ctx（`get()→undefined`）`probeTimelineServicePre` / `buildTimelineAdapterViewPre` | `available:false, reason:'timeline-service-unavailable'`；组合 `status.officialTimeline:'unavailable'` + fallbacks，不崩溃 |
| `node docs/timeline-adapter/host-integration/stress-test.mjs` | **ALL PASS count=5**（数据见 §1 与 README） |

### 2.3 相关既有回归（本分支当前状态）

以下套件在当前分支实测通过（`node tools/run-smoke.mjs --filter=<name>` 或直接运行）：

- `smoke-test-r26-cross-layer.mjs`：**PASS 27 / FAIL 0**（`lib/index.js` 长度/sha 锁已按实测重钉；`timelineAdapter` 服务端专用查询参数豁免；未新增路由/工具/导出）
- `smoke-test-client-loadable.mjs`：**PASS 34 / FAIL 0**（客户端文件未改动）
- `smoke-test-task36-p2b-backend.mjs`：**91 PASS / 0 FAIL**（路由数 88、API 表 88 保持）
- `smoke-test-team-routes.mjs`：**84 PASS / 0 FAIL**
- `smoke-test-settings-safety.mjs`、`smoke-test-settings-emit-effective-config.mjs`、`smoke-test-config-transactions.mjs`、`smoke-test-i335-settings-entry.mjs`、`smoke-test-iter5-skin.mjs`、`smoke-test-r27-timeline-card.mjs`、`smoke-test-settings-routes-safety.mjs`、`smoke-test-issue407-settings-expansion.mjs`、`smoke-test-issue376-startup-config.mjs`、`smoke-test-settings-sync.mjs`、`smoke-test-a25-procedure-correction-zero.mjs`、`smoke-test-v6-b1-event-store-v2.mjs`、`smoke-test-v4-event-store.mjs`、`smoke-test-doc-code-consistency.mjs`、`smoke-test-settings-parity.mjs`：**PASS**（`settings-safety` 全量并行时因沙箱 safe-delete shim 批量删除拦截失败，单独运行 PASS；`v6-b1` 全量并行时因固定路径锁超时失败，单独运行 PASS）

### 2.4 全量 smoke 与干净基线对照

```sh
# 当前分支（689 套件）
node tools/run-smoke.mjs --jobs=4 --timeout=90000 --exclude=la5-302-request-preservation
# PASS 623 / FAIL 64 / TIMEOUT 2 / FLAKY 0 (total 545.6s)

# 干净基线 worktree（origin/developer-preview@64de09b0，688 套件）
git worktree add <tmp-wt> origin/developer-preview
cd <tmp-wt> && node tools/run-smoke.mjs --jobs=4 --timeout=90000 --exclude=la5-302-request-preservation
# PASS 620 / FAIL 65 / TIMEOUT 2 / FLAKY 1 (total 560.3s)
```

- 失败集合 diff：**current-only 为空；baseline-only = `smoke-test-v5-p1-inject-throttle.mjs`**（基线 flaky/失败，本分支通过）。
- 64 个失败原因均为基线/环境因素：
  1. 沙箱 safe-delete shim：同一 turn 内测试清理临时文件累计 ≥50 次触发 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`（如 `settings-safety`、`handoff` 等）；单独运行即通过。
  2. 并行套件共享固定路径导致 `state-lock-timeout`（如 `v6-b1-event-store-v2`、`v5-p5-event-write-serial` 使用固定 `artifacts/_b1test`、`D:\dsh-auto-memory\artifacts` 路径）；单独运行通过。
  3. 基线既有失败：`smoke-test-api-paths.mjs`（宿主独有路径白名单缺 10 项，含 `upgrade-cancel`；干净基线 worktree 同样失败）、`smoke-test-delivery-settings-backend.mjs` test09（`Object.keys` 期望 41 实际 43；干净基线同样失败）。
  4. 基线挂起：`smoke-test-la5-302-request-preservation.mjs` 在 `[D] M2` 后不退出（当前与干净基线直接运行均超时 `exit=124`），两次全量统一 `--exclude` 并单独记录。

---

## 3. 证据强度说明（对照验收口径）

- **不是静态截图/字符串**：`smoke-test-task-c-timeline-adapter.mjs` 真实 `import` 适配模块与完整 `lib/index.js`，真实 `apply(ctx)` 注册 88 路由/22 工具；真实 `POST /config` 写配置落盘回读；真实 `GET /state` handler；真实事件库由 `event-store.js` 写 API 生成；`stateOf` 调用计数 1、`append/edit` 计数 0；读取前后 sha256/view JSON 一致。
- **真实宿主验证**：真实 `@deepseek-ai/dsh-timeline` 插件 + 真实 live Session + 真实工具/导入命令/委派/模型调度器，写入后由适配器真实读取；只读不变量逐项断言（session log 数、`plugin:timeline/*` 记录数、view JSON、事件库 sha256）。
- **开关行为可验证**：同一真实 `/state` 路由在 `timelineAdapterEnabled=false/true` 与是否带 `timelineAdapter=1` 下返回可断言的差异；关闭时对损坏事件库与 spy Timeline 均零读取；非布尔值 400 且原值保持。
- **Timeline 关闭独立运行**：宿主未加载 Timeline + 适配开关关闭时，常规 `/state` 正常、`/event-list` 真实读出 2 条事件（真实 id）、事件库 sha256 不变、22 工具/88 路由仍注册；`client.js` 未改动。
- **不崩溃、不静默吞错**：坏 JSON、shape mismatch、缺失字段、坏条目、超限截断、warning 超限（`warningsOmitted`）、无身份、未知会话、405/403/400 等错误路径均返回结构化显式字段并进入断言；原文件不被改写。

---

## 4. 仍未验证项清单（与 PR 对齐）

1. 真实 DSH Desktop/Web GUI 完整进程同时加载 `@deepseek-ai/dsh-timeline` 与本插件后的界面级联调（真实插件 + live Session 后端链路已验证；GUI 渲染/交互未验证，UI 原型为离线单页）。
2. 0.3.0-rc.4 之后的未来宿主版本（结构探测/异步/wrapper 分支已测，但无真实未来版本运行实测）。
3. 生产环境超大数据量内存 profile（本地压测 5000 事件 / 50,000 任务，未做长时内存曲线与极端并发）。
4. 真实多用户 `/timeline` 文件选择器交互与生产工作区中文路径/超大工作区（命令导入路径已实测，文件选择器 UI 未测）。
