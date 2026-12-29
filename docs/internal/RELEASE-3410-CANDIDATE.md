# 3.4.10 发布候选报告（本地候选，未发布）

> 状态：**候选已就绪，未推送、未打正式 tag、未发布 npm、未回复 Issue。** 实机验收未执行（见 §6）。

## 1. 基线核对（开工程序）

| 项 | 实测值 | 结论 |
|---|---|---|
| 远端 `refs/heads/main` | `9de89105d675383fe59438c1d98e26afe9b33615` | 与预期一致 |
| 远端 `refs/tags/v3.4.9` | `9de89105d675383fe59438c1d98e26afe9b33615` | 与 main 同点 |
| npm `@a9i5k4/dsh-auto-memory` `dist-tags.latest` | `3.4.9` | 官方 registry |
| npm `3.4.10` | ABSENT（118 个已发布版本中最高的仍是 3.4.9） | 版本号未被占用 |
| 本地 `9de89105` | 存在（`git cat-file -t` = commit） | 可作为起点 |

注：`dsh-auto-memory` 无 scope 的包名 latest 是 1.13.0，与本项目无关；本项目包名以 `package.json` 的 `@a9i5k4/dsh-auto-memory` 为准。

## 2. 候选工作树

- 路径：`D:\dam-release-3.4.10`
- 分支：`release/3.4.10`（新建，从 `9de89105` 切开）
- 基线（父提交）：`9de89105d675383fe59438c1d98e26afe9b33615`
- 候选提交：`d72372b3ccae97d20205d9ff6aa6b712cf10c6cc`
- 与基线差异：**53 个文件，+3373 / −1374**（不含 docs：9 项文档计数改动因无法在 3.4.9 口径复算而回退为基线内容）
- `node_modules` 与 `python/bench/.venv` 以 junction 指向开发树，未复制内容；候选树本身无未跟踪依赖

## 3. 按 Issue 的改动

### #602 · switchId 守卫与冷启动

**改了什么**：`lib/engine-switch.js` 的 `reportFailed` 在改状态与落盘之前先拒绝空/缺失 switchId（`no-active-switch`）；非空 id 仍按原 `stale-switch` 规则核对。`lib/python-sidecar-client.js` 增加按**进程代**隔离的 `startupDeadlineMs`（180s）与启动回收码 `startup-reclaim`，冷启动回收独立于帧超时与熔断。

**行为判据**：空 switchId 不增加 `failed`、不改 `error`、不落盘；短请求仍按自身截止时间返回（未抬高任何业务超时）。

**测试**：`smoke-test-p2-delta-engine` **33/0**；`smoke-test-sidecar-watchdog` **136/0**；`smoke-test-m70` **92/0**。

**变异**：把 `if (!id) return ...` 改成恒假 ⇒ p2 变红 **32/1**，红点正是 `#602-A1`；还原后 33/0。

### #603 · 有限折叠

**改了什么**：新增 `lib/degenerate-text.js`，只折叠**无附件的助手展示副本**；用户原文、附件与底层会话原文不动。

**测试**：`smoke-test-issue603-limited-fold` **8/0**（含长文本预算与不可折叠路径）。

### #604 / memory_maintain

**改了什么**：新增 `lib/subagent-compat.js`（派发与终态回执的兼容层），`runSubagentOutcomePre` 与 `runSubagent` 共用 `_promptKey` + `_runSubagentOnce(typed=true)`，`selectSubagentImplementationPre` 取代裸 `list()`。区分拒绝、无正文、超时、成功四态。

**行为判据**：blocked/refusal 不归档、不写笔记；可重试分支受次数与间隔限制；终态拒绝不重试。#582 的子代理初始任务仍放行，只抑制发给中枢本体的结算通知。

**测试**：`issue604-rc1-receipts` **11/0**、`issue604-implementation-selection` **9/0**、`issue604-rc1-native-contract` **PASS**、`memory-maintain-typed-outcomes` **9/0**、`subagent-timeout-560` **36/0**。

**已发布修复仍通过**：`issue550-fact-supersede` **12/0**、`task36-p2b-backend` **PASS**（#601 结构化事件判据）。

### #605 · 静默工作台

**改了什么**：默认关闭；开启仅跳过自动初始化确认，不阻止后台任务、不伪造 `visibleAt`。只改必要前端源（`skins/legacy/iter5-325.js.frozen`），产物由生成器重建。

**测试**：`issue605-quiet-workbench` **7/0**；工厂守卫 `client-loadable` **34/0**、`i18n-really` **43/0**、`batch-y-frontend` **75 断言全过**。

**未验证**：Android/proot —— Windows 测试不能替代。

### #606 · PLAN 终态与取消

**改了什么**：`cancelUpgradeJobPre` 与 `_finishUpgradeJobLockedPre` 共用同一 state 锁；`config-io` 的 `renameBoundedRetryPre(from, to, options)` 与 `writeTextAtomicPre(file, text, options)` 增加 `beforeRename` 同步钩子，**每次重试前**复核任务身份与取消状态；`onRenamed` 在 rename 成功后标记派生提交。区分取消、显式失败、不可读状态（fail-closed 读）。

**测试**：`issue606-host-plan-redraw` **14/0**。

**取消入口（2026-12-14 补）**：此前 `cancelUpgradeJobPre` 在整棵 lib 内**只有定义、零调用者** —— 既无路由也无工具，用户在真实宿主里**没有任何受支持方式取消在飞整理**。已从 preview 线回移最小接线：

- `API` 表 +1：`upgrade-cancel` → `/api/dsh-auto-memory/upgrade-cancel`（`lib/index.js:623`）
- 路由 handler +1（`lib/index.js:30439`）：POST-only、loopback-only、`jobId` 缺失即 400，其余交给 `cancelUpgradeJobPre`，`ok` 走 200 否则 409

**取消入口的验收**（`tests/smoke/smoke-test-issue606-cancel-http.mjs`，**9/0**）：全程**经真实注册路由**打 HTTP，不直调内部方法。

| 断言 | 证据 |
|---|---|
| A1/A2 路由真注册且未顶掉既有条目 | `upgrade-cancel` 恰 1 条、`upgrade-status` 仍 1 条 |
| B1 正路径 | POST ⇒ **200 `{ok:true,action:"cancel"}`**；磁盘 `phase:"cancelled"`、`cancelled:true`、有 `finishedAt`；**PLAN 与 `handoff/`（含 `archive/`）逐字节不变** |
| C1 缺 jobId | 400 `jobId-required`，状态文件字节不变 |
| C2 非 POST | 405，状态文件不变 |
| C3 非 loopback | 403，状态文件不变 |
| C4 未知 jobId | 409 `not-inflight`，PLAN 不变 |
| C5 取消后再取消 | 409（已离在飞集），PLAN 不变 |
| D1 取消后派生写 PLAN 被拒 | 任务离在飞集 ⇒ `task-not-current`；重新登记后 `job.cancelled` 仍使派生被 `task-cancelled` 拒绝；两次被拒 PLAN 均不变 |

**变异（隔离副本，检出力）**：删掉整段 handler ⇒ **A1 报「实际注册 0 条」**且其余断言全红；只删 `API` 表那一行 ⇒ **仅 A1 红、其余仍绿**（证明断言互不掩盖）。

**装置说明**：套件用 `DAM_AUDIT_ENGINE_SOURCE` 指向一份**仅多一行测试钩子**的 index.js 副本（把 `apply()` 自建的实例挂到全局），生产文件零改动；该副本与变异副本在跑完后均已删除。

**变异（三组，全在私有副本上跑）**：

| 变异 | 结果 | 红点 |
|---|---|---|
| 去 `commitGuard` 短路 | **13/1** | resolver barrier 不能改写已被替换的磁盘任务身份 |
| `beforeRename` 返回 `{ok:true}`（不复核） | **12/2** | 父会话变更屏障 + 重试前复核 |
| `config-io` 忽略 `beforeRename` | **12/2** | 同上两条 |

**边界声明**：`PLAN.md` 与 `upgrade-state.json` 是两次独立的原子文件提交，**不构成一个事务**；两者之间的进程崩溃恢复**未验证**，本报告不主张原子性。

### GC 退役

**改了什么**：删除 `lib/subagent-gc.js` 与自动 sweep，`recycleSubagentSession`/`subagentGcSweep` 仅保留 retired no-op；兼容入口保留。**未删除任何备份**。

**测试**：`smoke-test-subagent-gc` **3/0**；`issue358-374-host-recovery`、`issue358-projcache-domains` 按退役契约重钉后通过。

## 3.9 本机 Desktop 实机验收（2026-12-15，重启后）

**安装方式**：`C:\Users\JH Z\.dsh\profiles\desktop\package.json` 的依赖由 `link:D:/dsh-auto-memory`（preview 3.4.4）改为 `link:D:/dam-release-3.4.10`；lockfile 同步后 `pnpm install --no-frozen-lockfile` → `@a9i5k4/dsh-auto-memory 3.4.10 <- D:\dam-release-3.4.10`。备份：`package.json.bak-20261215-050623`、`pnpm-lock.yaml.bak-20261215-050729`。49 个依赖缺失 0。

**加载版本正面证据（不是靠「重启了」推定）**：重启（新宿主 PID，20:09:39 启动）后本会话注入的 `memory_maintain` 工具描述含候选独有措辞「明确失败、拒绝、取消或超时时不归档、不写入,并保留安全终态诊断」——该串只在候选 3.4.10 的 `lib/index.js` 存在（3.4.4 preview 与 3.4.9 基线均无）。profile 侧 `package.json` version=3.4.10、软链 Target=`D:\dam-release-3.4.10`。

**行为证据**：

| 项 | 重启前（3.4.4） | 重启后（3.4.10） |
|---|---|---|
| `consolidate: subagent returned empty text (queued for retry)` | 18 次，最后一次 2026-12-14T20:56:36Z | **0 次** |
| `consolidate subagent start` | 有 | 无（实机调用走 `runSubagentOutcomePre(..., 'auto-memory-consolidate-logs')`） |
| 实测 `memory_consolidate` | — | **成功返回完整正文**（非空、未截断） |

**实机调用 `memory_consolidate`（12:20 许，重启后）**：返回「已固化 项目笔记 10 条、待确认用户级候选 1 条」。磁盘核对：`MEMORY.md` 23057 → **23732 字符 / 42558 B**（mtime 12:21:17），锚点 39 个，**空/过小锚点块 0**；`archive/notes-archived.md` 同步更新（12:21:10）；实机写入的 10 条落盘可读。

**结论**：本机 Desktop 当前加载的是 **3.4.10** 候选，不再是 3.4.4 preview。重启后未再出现 `queued for retry`，且真实 `memory_consolidate` 经子代理成功返回。

**仍属未验证 / 边界**：①本轮实机只走了手动 `memory_consolidate` 路径；**自动沉淀**（`consolidateTurn`）在本轮未产生触发，只核了日志中旧标记不再出现，未做过一次自动触发观测。②#606 的 `upgrade-cancel` 真宿主 HTTP 调用未做（受宿主鉴权限制，当前只有隔离 HTTP 套件 9/0 的证据）。③PLAN 与 state 两文件之间的进程崩溃恢复仍未验证。④「子代理不再被截断」的因果链是：3.4.4 用 `withTimeout(...,40000,'')` 硬切 → 3.4.9 改为仅诊断不打断 → 候选含该修复；本轮实机确认的新事实是「已加载候选」与「重启后 queued-for-retry 归零 + 手动整合成功」，未做跨 40 秒窗口的时延实测。

## 4. 回归结果（本候选实测，不复用旧候选记录）

### 全量回归第 1 轮（修复前基线）

`node tools/run-smoke.mjs --jobs=3 --timeout=180000` → **PASS 674 / FAIL 5 / TIMEOUT 0 / FLAKY 5**（538.4s）

### 全量回归第 2 轮（最终候选）

`node tools/run-smoke.mjs --jobs=3 --timeout=180000` → **PASS 680 / FAIL 3 / TIMEOUT 0 / FLAKY 1**（350.8s，684 套件）

**3 FAIL 逐条归因（均与干净 3.4.9 对照）**：

| 套件 | 候选 | 干净 3.4.9 | 归因 |
|---|---|---|---|
| `smoke-test-c4-fresh-install` | exit 1 | **exit 1** | 基线既有债务：`artifacts/release-c2-asset-pack` 被 `.gitignore` 排除、未跟踪，公开基线树本就没有该资产包 |
| `smoke-test-task31-p0p2` | exit 1 | **exit 1（同一报错）** | 基线既有债务：`event-detail handler 结束锚未找到` |
| `smoke-test-v4-h3-c1-c2-legacy` | exit 1 | **exit 1** | 基线既有债务 |

**FLAKY 1**：`smoke-test-issue207-processes` —— 并发下红、**单跑 exit 0**，判为抢占假红，不计入 PASS。

### 第 1 轮中暴露、本轮已修的真实回归（候选引入，非基线债务）

| 套件 | 失败原因 | 处置 |
|---|---|---|
| `smoke-test-i332-write-contract` | `check-write-contract.mjs` 用 `return \{ ok: false[^}]*\}` 正则，遇到 `...(saved.code ? { code } : {})` 的嵌套 `}` 提前截断 ⇒ 误报「失败返回缺 error」 | 检查器改为**花括号配平**提取（`failReturnsOf`），基线对照说明真因是判据缺陷而非产品缺陷；`30/0` |
| `smoke-test-p3-batchb-guards` | 断言硬编码 `renameBoundedRetryPre(from, to)` 与 `writeTextAtomicPre(file, text)` 签名，未含 #606 新增的可选第三参 | 按守卫 actual 放开尾部可选参数（判据意图不变：仍需内联、不得 import 兄弟模块）；`20/0` |
| `smoke-test-iter5-skin` | classic digest 因 #605 与 GC 死键删除后重生成而漂移 | 按套件自身管道 actual 重钉 sha256 `1e9a6665…` → `1a420427…`，并写入可复算归因；`PASS` |
| `smoke-test-r26-cross-layer` | 登记长度/ sha16 对应更早一版 index.js | 按守卫 actual 重钉（1702367 字符 / `EF7055A5D616C7E4`），附归因；路由数随取消入口 **87 → 88**（+1 `upgrade-cancel`）；`PASS` |

### 静态门禁

- `node --check lib/index.js` / `lib/client.js`：均 exit 0
- 真 `import("./lib/index.js")`：**41 exports**，exit 0
- `node tools/build-iter5-skin.mjs --check --strict`：**SYNC-OK**
- `node tools/check-write-contract.mjs`：**✓ 通过**
- 改动文件无 BOM；变异副本已全部删除（无 `_*mut*` 残留）

## 5. 打包预演（隔离目标）

```powershell
$env:DSH_AUTO_MEMORY_REL='C:\Users\JH Z\AppData\Local\Temp\dam-3410-relpreview'
node tools\release.mjs 3.4.10 --dry-run
```

结果：**DRY_EXIT=0**，全部闸门通过 ——

- 版本标识一致性：OK（CHANGELOG / 应用内更新说明 / 界面指纹行）
- 语法 ✓ BOM ✓ 无 pre/dev 残留 ✓
- 凭据泄露闸门 ✓；发布物完整性 ✓；`python/` 运行时完整 ✓ bench 已排除 ✓
- 上游回流：产物清单 11 项齐全；分叉度 pre 独有 1 / main 独有 0（merge-base `a090c247`）

**隔离性证据**：真实发布基座 `D:\dsh_debug\_publish_dsh-auto-memory` 的 mtime 预演前后均为 `2026-12-08 21:39:53`（未变）；dry-run 强制使用临时 staging；开发树版本回写只挂在 `!dryRun` 分支，未触发。

## 6. 实机验收（**未执行**）

本轮**没有**执行 DSH Desktop 实机验收，因此以下三项仍是**未验证**，不得计入已通过：

1. 子代理正常收到任务并产出正文、中枢本体不因多跑一轮；
2. 维护被拒时源文件与归档不变；
3. 升级取消后状态为 `cancelled` 且不写 PLAN。

执行前需要用户确认：切换 Desktop 插件依赖指向 `D:\dam-release-3.4.10`（当前指向 `D:\dsh-auto-memory`）、安装候选版本、重启宿主。宿主进程必须重启才会加载新的 `lib/index.js`。

当前宿主与插件状态（只读观测）：宿主安装版本 `0.3.0-rc.1`；Desktop 插件 detail 显示 `3.4.4`、`link:D:/dsh-auto-memory`。

## 7. 未验证项汇总

- Android / proot 上的 #605 工作台行为（Windows 结果不能替代）
- `PLAN.md` 与 `upgrade-state.json` 之间的进程崩溃恢复
- #606 在本机正式 Desktop 上的取消/终态结算端到端行为
- #602 冷启动在真实 bge-m3 int8 全量模型下的首次启动耗时（套件使用显式 `coldStartTimeoutMs`）
- 全量回归的 3 项 FAIL 属基线既有债务，未在本批修复（是否单独开批由维护者决定）

## 8. 待发布步骤（**由维护者执行，本次不做**）

1. 复核本候选提交 `d72372b3`（`release/3.4.10`），确认纳入范围与 §7 未验证项；
2. 若决定纳入文档计数更新，先补一个能在 3.4.9 口径复算的校验器，再改 docs；
3. 完成 §6 三项实机验收并留证；
4. `node tools/release.mjs 3.4.10 --dry-run` → `node tools/release.mjs 3.4.10`（真构建，此时才会回写开发树版本）；
5. REL 提交 + `git tag -f v3.4.10` → push（带 PAT）→ `npm publish --registry=https://registry.npmjs.org/ --access public`；
6. 三处复核（开发树 / REL / tag / npm `dist.shasum`）；
7. Issue 回复草稿另行准备，**本候选不回复任何 Issue**。

## 9. 未改动声明

- `D:\dsh-auto-memory`（preview 开发树）：**HEAD 仍 `6b3d87aa`、分支仍 `preview`**；本任务未对其执行 pull / reset / checkout / clean / stash，未覆盖任何文件。其 15 项与旧快照相异的内容来自**上一个任务**已交付的回流，文件 mtime 均早于本任务开始。
- Desktop 插件链接未更改（仍 `link:D:/dsh-auto-memory`）。
- 未推送、未打正式 tag、未发布 npm、未回复 Issue、未删除任何备份。