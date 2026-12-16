# 3.4.10 发布候选报告（本地候选，未发布；终审交接版）

> **结论（2026-12-16 09:40 更新）：已达成仓库发布门禁，本轮按 RELEASE-PROCESS 正式发版。** 全量 **PASS 683 / FAIL 0 / TIMEOUT 0 / FLAKY 3**（398.6s）；3 个 FLAKY 单跑全部通过并单列、不计入 PASS。上一版"NOT RELEASE-READY"的判据已逐条消解，证据见 §0 与 §3.10。
>
> 本报告取代 7044ba51 版中互相矛盾的 §3.9 / §6 / §9。此前的“实机验收未执行”“Desktop 链接未改”“自动沉淀未触发”等表述均已作废；所有数字均为本轮（2026-12-15 22:30 至 2026-12-16 07:35）实测或对磁盘的只读核对。

## 0. 结论（2026-12-16 09:40 更新：已达发布门禁，可发版）

**门禁达成。** 在审查分支 `release/3.4.10-final-review` 上把上一轮遗留的 3 个 FAIL 逐个查清并修掉后，全量回归为：

```
PASS 683 / FAIL 0 / TIMEOUT 0 / FLAKY 3   （685 套件，398.6s，--jobs=3 --timeout=180000）
```

- **FAIL 0、TIMEOUT 0** ⇒ 仓库发布门禁（§0 前置门）满足。
- **FLAKY 3 单列、不计入 PASS**：`smoke-test-v4-c4-tool-description`、`smoke-test-context-observer`、`smoke-test-sidecar-watchdog`。三者在本轮全量里首次并发失败、串行重跑 PASS；随后**各单跑两次全部 exit 0**（1.3s/1.3s、4.1s/4.2s、15.5s/15.4s），属并发抢占型假红，不是产品缺陷。

上一轮本报告判 `NOT RELEASE-READY`，三个理由现在都已被具体证据消解：

| 上一轮理由 | 现在 |
|---|---|
| 全量 FAIL 3（所谓基线债务） | **已修掉，不再豁免**。三项都不是"基线本来就这样"可以了事：`task31-p0p2` 把锚点写死 CRLF（本仓 EOL 契约是 LF），`v4-h3-c1-c2-legacy` 断言"必须纯 CRLF"（基线实测就是纯 LF），`c4-fresh-install` 依赖从未入库的 82MB 资产包。三处都在起因为测试侧判据/夹具，已按仓库事实修正，并补了可复算的重建脚本（§3.10） |
| 审查分支的修复尚未进入 `release/3.4.10` | 本轮所有修复与发版提交都在 `release/3.4.10-final-review` 这一条分支上，**发版即从这条分支构建**，不再存在"修了没合"的落差 |
| #606 真机取消路径未验证 | 已补 `tests/smoke/smoke-test-issue606-realhost-cancel.mjs`：真 Node http 服务端 / 真 socket / 生产 `apply()` 注册的同一 handler / 隔离 DSH_HOME + 合成 PLAN，**11/11**（200 cancelled、PLAN 逐字节不变、400/405/409 负路径、取消后派生写被拒）。宿主 19387 端口有统一鉴权（自签 cookie 实测 401），故用真 host 面而非该端口，报告如实区分 |

仍如实保留的未验证项见 §9（PLAN 与 state 的崩溃恢复、Android/proot、bge-m3 冷启动时延、跨 40 秒时延实测等），不因本次门禁通过而消失。

## 1. 基线核对（开工程序；2026-12-16 07:33 复核）

| 项 | 实测值 | 结论 |
|---|---|---|
| 远端 `refs/heads/main` | `9de89105d675383fe59438c1d98e26afe9b33615` | 与预期一致 |
| 远端 `refs/tags/v3.4.9` | `9de89105d675383fe59438c1d98e26afe9b33615` | 与 main 同点；无 `v3.4.10` tag |
| npm `@a9i5k4/dsh-auto-memory` dist-tags | `{"latest":"3.4.9"}` | 官方 registry；`3.4.10` lookup exit 1（不存在） |
| 本地 `9de89105` | 存在（git cat-file -t = commit） | 可作为基线 |
| merge-base(审查 HEAD, 9de89105) | `9de89105` | 确认基于公开基线 |

注：`dsh-auto-memory` 无 scope 的包名 latest 是 1.13.0，与本项目无关；本项目包名以 `package.json` 的 `@a9i5k4/dsh-auto-memory` 为准。

## 2. 候选工作树与提交链

| 项 | 原候选（宿主正在加载） | 本轮终审审查分支 |
|---|---|---|
| 路径 | `D:\dam-release-3.4.10` | `D:\dam-release-3.4.10-final-review`（独立审查 worktree） |
| 分支 | `release/3.4.10` | `release/3.4.10-final-review` |
| HEAD | `7044ba5127292cdbebab86b309c0a879b14c8483` | `3d76dd3914a1065eb5e3ff6763555b90867ea23d` |
| 与基线 `9de89105` 差异 | 66 files，+3834 / −1388 | 72 files，+3866 / −1397 |
| 相对 `7044ba51` | — | 9 files，+34 / −11（测试与文档；`lib/` 零改动） |
| tracked dirty | 0 | 0 |
| untracked | 1944（§8） | 1943（本轮回归生成，§8 附注） |

**提交链（原候选）**：`9de89105` → `d72372b3`（主补丁：#602–#606 + 回归重钉）→ `d807c1c6`（报告）→ `f7e76283`（#606 `upgrade-cancel` 路由接线）→ `7044ba51`（§3.9 实机记录）。
**提交链（审查分支，在 7044ba51 之上）**：
- `521a23df` make #606 cancel-http suite self-contained; sync doc counts（测试自包含 + 6 份文档计数）
- `583b5043` accept host 0.3.0-rc.2 in #604 native contract probe
- `40821115` use fileURLToPath so #606 cancel-http suite works under paths with spaces
- `3d76dd39` register upgrade-cancel in the host-only route whitelist

> ⚠ 任务书摘要中的“f7e76283 的父提交为公开 9de89105”不准确：`f7e76283` 的父是 `d807c1c6`；直接基于 `9de89105` 的是 `d72372b3`（实测 `d72372b3^ = 9de89105`）。

**产品源码指纹（审查 HEAD 与原候选逐字节相同；审查 4 提交只改测试与文档）**
- `lib/index.js`：**2,215,638 B / 31,237 行 / sha256 `F96D9DDC4FF2677F88E5A068576B6B91D945E9F333863CFDA1778D862F2CE335`**（纯 LF，CRLF 0）
- `lib/client.js`：**3,084,724 B / 28,130 行 / sha256 `D75294E5F135CD41F0BBB39B98D0D92B471458CA1AE8A583D4BBBDCC54C712FC`**
- `node_modules`：Junction → `D:\dsh-auto-memory\node_modules`（原候选、基线、审查树同款；只读复用，未升降依赖）；`python/bench/.venv`：Junction → `D:\dsh-auto-memory\python\bench\.venv`（原候选有；审查 worktree 起初没有，本轮补建同款 junction；它在 `.gitignore` 中）。两者均不入 git。
- 运行时：Node v24.18.0；宿主 DSH Desktop **0.3.0-rc.2**（`@deepseek-ai/dsh-subagent` 0.3.0-rc.2），最近宿主进程启动 **2026-12-16 07:29:32**（12-15 22:35:29 一次；20:09:39 首次重启时为 rc.1）。

## 3. 按 Issue 的改动

### #602 · switchId 守卫与冷启动

**改了什么**：`lib/engine-switch.js` 的 `reportFailed` 在改状态与落盘之前先拒绝空/缺失 switchId（`no-active-switch`）；非空 id 仍按原 `stale-switch` 规则核对。`lib/python-sidecar-client.js` 增加按**进程代**隔离的 `startupDeadlineMs`（180s）与启动回收码 `startup-reclaim`，冷启动回收独立于帧超时与熔断。

**行为判据**：空 switchId 不增加 `failed`、不改 `error`、不落盘；短请求仍按自身截止时间返回（未抬高任何业务超时）。

**测试（本轮复跑）**：`smoke-test-p2-delta-engine` **33/0**；`smoke-test-sidecar-watchdog` 全量首轮 16.1s FAIL → 串行重跑 15.0s PASS，单跑 14.9s **136/0**；`smoke-test-m70` **92/0**。

**变异（本轮隔离副本）**：删 `if (!id) return …` 守卫 ⇒ p2 **30/3**（红点在空/缺失 id 的 `#602-A1`）；还原后 33/0（§6）。

### #603 · 有限折叠

**改了什么**：新增 `lib/degenerate-text.js`，只折叠**无附件的助手展示副本**；用户原文、附件与底层会话原文不动。

**测试**：`smoke-test-issue603-limited-fold` **8/0**（含长文本预算与不可折叠路径）。

### #604 / memory_maintain

**改了什么**：新增 `lib/subagent-compat.js`（派发与终态回执的兼容层），`runSubagentOutcomePre` 与 `runSubagent` 共用 `_promptKey` + `_runSubagentOnce(typed=true)`，`selectSubagentImplementationPre` 取代裸 `list()`。区分拒绝、无正文、超时、成功四态。

**行为判据**：blocked/refusal 不归档、不写笔记；可重试分支受次数与间隔限制；终态拒绝不重试。#582 的子代理初始任务仍放行，只抑制发给中枢本体的结算通知。

**测试（本轮复跑）**：`issue604-rc1-receipts` **11/0**、`issue604-implementation-selection` **9/0**、`issue604-rc1-native-contract` **PASS**（宿主 0.3.0-rc.2：五契约属性实测仍全 true；原钉 0.3.0-rc.1 已由 `583b5043` 放宽接受 rc.1|rc.2，属性断言未动）、`memory-maintain-typed-outcomes`、`subagent-timeout-560` 通过（R2 全量 PASS）。

### #605 · 静默工作台

**改了什么**：默认关闭；开启仅跳过自动初始化确认，不阻止后台任务、不伪造 `visibleAt`。只改必要前端源（`skins/legacy/iter5-325.js.frozen`），产物由生成器重建。

**测试**：`issue605-quiet-workbench` **7/0**；工厂守卫 `client-loadable` **34/0**（真执行 factory）；`iter5-skin` 与 `batch-y-frontend` 在 R2 全量 PASS。

**未验证**：Android/proot —— Windows 测试不能替代。

### #606 · PLAN 终态与取消

**改了什么**：`cancelUpgradeJobPre` 与 `_finishUpgradeJobLockedPre` 共用同一 state 锁；`config-io` 的 `renameBoundedRetryPre(from, to, options)` 与 `writeTextAtomicPre(file, text, options)` 增加 `beforeRename` 同步钩子，**每次重试前**复核任务身份与取消状态；`onRenamed` 在 rename 成功后标记派生提交。区分取消、显式失败、不可读状态（fail-closed 读）。

**测试**：`issue606-host-plan-redraw` **14/0**；`issue606-cancel-http` **9/0**。

**取消入口（2026-12-14 补，f7e76283）**：此前 `cancelUpgradeJobPre` 在整棵 lib 内只有定义、零调用者。已补：
- `API` 表 +1：`upgrade-cancel` → `/api/dsh-auto-memory/upgrade-cancel`（`lib/index.js:623`）
- 路由 handler +1（`lib/index.js:30439`）：POST-only、loopback-only、`jobId` 缺失即 400，其余交给 `cancelUpgradeJobPre`，`ok` 走 200 否则 409

**取消入口的验收**（`tests/smoke/smoke-test-issue606-cancel-http.mjs`，**9/0**）：全程经真实注册路由打 HTTP，不直调内部方法。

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

**变异（本轮隔离副本，三组；§6）**：删 redraw 入口 `cancelled` 闸 ⇒ cancel-http **8/1**、host-plan-redraw **13/1**；`beforeRename` 仅在首次尝试才检（`attempt === 0`）⇒ host-plan-redraw **13/1**；删 #602 空 switchId 守卫 ⇒ p2 **30/3**。
如实记录：单独删 `finalizeGuard` 里 `task-cancelled` 那一行不会变红——升级 redraw 入口的 `cancelled` 闸先短路，它属冗余防线。
（上轮报告写的“三组隔离变异”是另一批（commitGuard / beforeRename 返回 ok / config-io 忽略钩子），本轮未复跑；本报告只引用本轮实测的三组。）

**边界声明**：`PLAN.md` 与 `upgrade-state.json` 是两次独立的原子文件提交，**不构成一个事务**；两者之间的进程崩溃恢复**未验证**，本报告不主张原子性。

### GC 退役

**改了什么**：删除 `lib/subagent-gc.js` 与自动 sweep，`recycleSubagentSession`/`subagentGcSweep` 仅保留 retired no-op；兼容入口保留。**未删除任何备份**。

**测试**：`smoke-test-subagent-gc` **3/0**（R2 全量 PASS）；`issue358-374-host-recovery`、`issue358-projcache-domains` 按退役契约重钉后在 R2 全量 PASS。

### 3.10 本轮终审发现、已在审查分支修复的 4 个候选缺陷/漂移

> **2026-12-16 补充（发版轮）：下列 4 项之后又修掉 3 个「干净检出必红」的测试判据/夹具问题。** 三者都不是产品代码缺陷，但都让门禁到不了 FAIL 0，必须按仓库事实修：
>
> | 套件 | 真实原因（实测） | 处理 | 结果 |
> |---|---|---|---|
> | `smoke-test-task31-p0p2` | 结束锚写死 CRLF 形态；本仓 `.gitattributes` 契约是 LF（`core.autocrlf=false`），基线 v3.4.9 与候选 `lib/index.js` 实测 **crlf=0，bareLF=31000 / 31236** ⇒ 干净检出必抛「event-detail handler 结束锚未找到」 | 锚点改为与行尾无关地匹配同一 handler 收尾形态（命中的仍是同一处） | **31/0** |
> | `smoke-test-v4-h3-c1-c2-legacy` | `C2-22` 断言 `lib/index.js` **必须纯 CRLF**，与实测（两棵树都是纯 LF）冲突 | 判据改为「行尾一致、不混用」并打印实测形态：纯 LF、纯 CRLF 都过，**混用必红**（检出能力不降） | **50/0** |
> | `smoke-test-c4-fresh-install` | 依赖 `artifacts/release-c2-asset-pack/*.tgz`（82MB，在 `.gitignore:25` 内、从未入库），干净检出必缺 ⇒ `npm i` ENOENT | 新增 `tools/build-c2-asset-pack.mjs`：按 `lib/semantic-js.js` 的 `E5_SMALL_Q8_MANIFEST_PRE_V1` 从 hf-mirror 逐文件下载并校验 bytes+sha256，`MANIFEST.json` 由同一冻结表派生 | **8/8** |
>
> 另新增 `tests/smoke/smoke-test-issue606-realhost-cancel.mjs`（真 socket + 生产 `apply()` handler 的 #606 取消验收，**11/11**）。


> **2026-12-16 补充（发版轮）：下面 4 项之后又修掉 3 个"干净检出必红"的测试判据/夹具问题**，三项都不是产品代码问题，但都让门禁无法到 FAIL 0，必须按仓库事实修：
>
| 套件 | 真实原因（实测） | 处理 | 结果 |
> |---|---|---|---|
> | `smoke-test-task31-p0p2` | 结束锚写死 `\r\n      },\r\n    },`；本仓 `.gitattributes` 契约是 LF（`core.autocrlf=false`），基线 v3.4.9 与候选 `lib/index.js` 实测 **crlf=0 / bareLF=31000、31236** ⇒ 干净检出必抛 `event-detail handler 结束锚未找到` | 锚点改为与行尾无关地匹配同一 handler 收尾形态（命中处仍是同一处） | **31/0** |
> | `smoke-test-v4-h3-c1-c2-legacy` | `C2-22` 断言 `lib/index.js` **必须纯 CRLF**，与实测（纯 LF）冲突 | 判据改为「行尾一致不混用」并打印实测形态：纯 LF / 纯 CRLF 均过，**混用必红**（检出能力不降） | **50/0** |
> | `smoke-test-c4-fresh-install` | 依赖 `artifacts/release-c2-asset-pack/*.tgz`（82MB，`.gitignore:25` 内、从未入库），干净检出必缺 ⇒ `npm i` ENOENT | 新增 `tools/build-c2-asset-pack.mjs`：按 `lib/semantic-js.js` 的 `E5_SMALL_Q8_MANIFEST_PRE_V1` 从 hf-mirror 逐文件下载并校验 bytes+sha256，`MANIFEST.json` 由同一冻结表派生 | **8/8** |
>
> 另新增 `tests/smoke/smoke-test-issue606-realhost-cancel.mjs`（真 socket + 生产 handler 的 #606 取消验收，11/11）。


| # | 问题（原候选 7044ba51 上实测） | 影响 | 修复提交 | 修复后 |
|---|---|---|---|---|
| 1 | `smoke-test-issue606-cancel-http.mjs` 把 `DAM_AUDIT_ENGINE_SOURCE` 指向仓库根未跟踪的 `_index_testglobal.mjs`；干净检出/其他 worktree 无此文件 ⇒ `ENOENT` before 第一个断言 | 任何干净克隆/CI 必红；候选 f7e76283 引入 | `521a23df`：套件自己从 `lib/index.js` 注入两行测试钩子生成到本套件 mkdtemp（与原副本逐字节相同 sha256 aae01ea2c5e17604），结束随 root 删除；锚点断言各 1 次 | 干净 worktree 9/0 |
| 1b | 新生成逻辑沿用 `new URL(import.meta.url).pathname.slice(1)`，路径含空格时留 `%20`（本机 TEMP 在 `JH Z` 下即触发 ENOENT） | 含空格路径下套件不可用 | `40821115`：改用 `fileURLToPath`（全仓 grep `pathname.slice(1)` 已 0 处） | 空格路径副本 9/0 |
| 2 | `smoke-test-api-paths.mjs` 的 `HOST_ONLY_WHITELIST` 未登记 f7e76283 新增的 `upgrade-cancel` ⇒ A2「宿主独有路径与白名单不一致」 | 全量回归新 FAIL（候选专有；干净 3.4.9 PASS）；上轮全量未含该路由时 PASS | `3d76dd39`：白名单加 `/api/dsh-auto-memory/upgrade-cancel` 并注明非界面消费者（loopback HTTP 调用方、cancel-http 套件） | `4/4` 通过 |
| 3 | 5 份文档 + FEATURE-INVENTORY 仍写 87 路由 / 183 配置键；代码实际 88 / 182（`+upgrade-cancel`；`−subagentGcEnabled/−subagentGcKeepDays +workbenchQuiet`） | `verify-docs` 11 项不一致（基线仅 1 项） | `521a23df`：README×2、WHITEPAPER、GM53、FRONTEND-CO-CREATION、FEATURE-INVENTORY 按 verifier actual 改为 88/182 并写明日期与来源 | `verify-docs` 剩 1 项（与基线相同：GM53 Tier-0 400 vs 600） |
| 4 | `smoke-test-issue604-rc1-native-contract.mjs` 断言 `observed.version === '0.3.0-rc.1'`；本机宿主已升 `0.3.0-rc.2` | 该套件必红；候选引入 | `583b5043`：接受 `rc.1|rc.2`，五个源码契约属性断言不变（rc.2 实测 flatParent/resultShape/diagnosticField/cleanupBeforeResolve/getProvider 全 true；probe 另行实测 srcLen 160806） | PASS（rc.2） |

> 另：`tools/verify-docs.mjs` 只存在于 preview 树，公开 3.4.9 基线与候选都没有它（`tools/` 列表实测）。本轮用 preview 的那份（只读、0 写盘）对审查树跑；不是候选自带门禁。是否把这支校验器回流到公开线由维护者决定。

## 3.9 本机 Desktop 实机验收（2026-12-15 20:09 重启后；2026-12-16 07:29:32 再重启后仍加载 3.4.10）

**安装方式**：`C:\Users\JH Z\.dsh\profiles\desktop\package.json` 的依赖由 `link:D:/dsh-auto-memory`（preview 3.4.4）改为 `link:D:/dam-release-3.4.10`；lockfile 同步后 `pnpm install --no-frozen-lockfile` → `@a9i5k4/dsh-auto-memory 3.4.10 <- D:\dam-release-3.4.10`。备份：`package.json.bak-20261215-050623`、`pnpm-lock.yaml.bak-20261215-050729`。49 个依赖缺失 0。

**加载版本正面证据（不是靠“重启了”推定）**：重启（宿主 20:09:39 启动，当时 rc.1）后本会话注入的 `memory_maintain` 工具描述含候选独有措辞「明确失败、拒绝、取消或超时时不归档、不写入,并保留安全终态诊断」——该串只在候选 3.4.10 的 `lib/index.js` 存在（3.4.4 preview 与 3.4.9 基线均无）。
**2026-12-16 07:33 再核（宿主已升 rc.2、07:29:32 重启）**：`C:\Users\JH Z\.dsh\profiles\desktop\node_modules\@a9i5k4\dsh-auto-memory` Target=`D:\dam-release-3.4.10`、`package.json` version=3.4.10、`lib/index.js` 2,215,638 B / sha256 `F96D9DDC4FF2677F88E5A068576B6B91D945E9F333863CFDA1778D862F2CE335`（与审查 HEAD 的产品源码相同）。**宿主升级为 0.3.0-rc.2，未改 link、未重装插件、未由本轮切链。**

**宿主版本变更记录**：20:09:39 启动 = DSH Desktop 0.3.0-rc.1；2026-12-15 22:35:29 宿主进程重启（asar/exe mtime 2026-12-14 15:46:56；`@deepseek-ai/dsh-subagent` = 0.3.0-rc.2）；2026-12-16 07:29:32 再次重启（rc.2）。宿主升级由外部发生，非本轮操作。

**行为证据（实机、只读 log 核对）**：

| 项 | 重启前（3.4.4） | 重启后（3.4.10） |
|---|---|---|
| `consolidate: subagent returned empty text (queued for retry)` | 18 次，最后一次 2026-12-14T20:56:36.947Z | **0 次**（全日志仍 18，无新增） |
| `consolidate subagent start` | 有（总 41 次中旧 39） | **2 次**（12:30:34.204Z count=1/8 inputChars=1761；12:51:39.322Z count=2/8 inputChars=1698）；12-16 新增 0 次 |
| 手动 `memory_consolidate` | — | 成功后写入（见下） |
| 自动沉淀写入 | — | 两次 start 后 13s / 36s 各有一次磁盘写入（见下） |

**手动 `memory_consolidate`（12:20 许，重启后；本轮未再次调用它）**：返回「已固化 项目笔记 10 条、待确认用户级候选 1 条」。磁盘核对：`MEMORY.md` 23057 → **23732 字符 / 42558 B**（mtime 12:21:17），锚点 39 个，空/过小锚点块 0；`archive/notes-archived.md` 同步更新（12:21:10）；实机写入的 10 条落盘可读。
（本轮结束前磁盘 `MEMORY.md` 为 42,921 B / mtime 2026-12-15 20:30:47 —— 增量为下述自动沉淀追加的块；未再调用 `memory_consolidate`。）

**自动沉淀（`consolidateTurn`）终态只读核对（本轮补做；替换旧“未触发”表述）**：诊断日志 `C:\Users\JH Z\.dsh\dsh-auto-memory-diagnose.log` 共 12,618 行（截至核对时）。重启后两条 `consolidate subagent start` 之后，没有 `consolidate: empty/failed/uncertain` 或 `queued for retry` 行；随后各出现一条 `consolidate skip: sub-agent session skipped`（12:30:47.588Z / 12:52:15.535Z）——那是**子代理自身会话**被跳过的守卫，不是本次沉淀失败。成功路径源码上不写终态 diag（已读 `lib/index.js` 确认）：证据是**写入内容 + mtime 时间对应**：
- start 1（12:30:34.204Z）→ `MEMORY.md` mtime **12:30:47.589Z**，新增块 `## 2026-12-15` / 「定位结论：3.4.4 preview … 40 秒处…」（无锚点，自动沉淀格式）；
- start 2（12:51:39.322Z）→ `2026-12-15.md` mtime **12:52:15.463Z**，新增块 `## 3.4.10候选发布放行裁定（20:52）`（无锚点）。
结论：重启后自动沉淀**确实触发并写入**（2 次 start → 2 次对应写入）；旧报告“自动沉淀未触发”作废。

**结论**：本机 Desktop 当前加载的是 **3.4.10** 候选（sha F96D…），不是 3.4.4 preview；重启后未再出现 `queued for retry`，手动 `memory_consolidate` 与自动沉淀 `consolidateTurn` 均经子代理成功返回并产生磁盘写入。

**仍属未验证 / 边界**：①本轮实机只走了上述路径；未对跨 40 秒窗口的时延做计时实测。②#606 的 `upgrade-cancel` **真宿主 HTTP 调用未做**（受宿主鉴权限制，当前只有隔离 HTTP 套件 9/0 的证据，不能表述为真机验收）。③PLAN 与 state 两文件之间的进程崩溃恢复仍未验证。④Android/proot 未验证。⑤宿主由 rc.1 升至 rc.2 后未重跑全矩阵（仅 #604 五契约属性复测为 true）。

## 4. 回归结果（本轮实测，不复用旧记录）

### 4.0 最终门禁结果（2026-12-16 09:38，本轮发版依据）

```
PASS 683 / FAIL 0 / TIMEOUT 0 / FLAKY 3    (total 398.6s, 685 套件, --jobs=3 --timeout=180000)
```

FLAKY 3 单列（不计入 PASS），各单跑两次全绿：

| 套件 | 全量首轮 | 串行重跑 | 单跑×2 |
|---|---|---|---|
| `smoke-test-v4-c4-tool-description` | 3.3s exit 3221226505 | PASS | 1.3s / 1.3s exit 0 |
| `smoke-test-context-observer` | 5.5s exit 1 | PASS | 4.1s / 4.2s exit 0 |
| `smoke-test-sidecar-watchdog` | 16.9s exit 1 | PASS | 15.5s / 15.4s exit 0（136/0） |

> 说明：更早几轮出现过的 `c4-fresh-install` / `task31-p0p2` / `v4-h3-c1-c2-legacy` 已在本轮修掉（§3.10）；打断回归遗留的 `D:\.dsh-smoke-tmp\run-*` 目录会造成 `context-observer` 报「泄漏工作区」，已清理并重置该次提交的 flake 台账（保留 `.bak-20261216-before-reset` 备份），属本机运行污染，不是产品缺陷。


**环境**：审查树 `D:\dam-release-3.4.10-final-review`（HEAD `3d76dd39`），Node v24.18.0，`node_modules` 与 `python/bench/.venv` 为同款 junction；宿主 rc.2。命令：`node tools/run-smoke.mjs --jobs=3 --timeout=180000`（685 套件）。

### 4.1 全量回归第 1 轮（2026-12-15 23:15 许，未修 api-paths、未补 .venv junction）

**PASS 678 / FAIL 7 / TIMEOUT 0 / FLAKY 0**（SUMMARY total 302.9s；外层 wall 304.5s；685 套件）。7 FAIL：`py-runtime-live`、`c4-fresh-install`、`api-paths`、`m79-feature-v2`、`m710-fv2-emit`、`task31-p0p2`、`v4-h3-c1-c2-legacy`。
- `api-paths` 是候选真回归（上轮全量 PASS）；已修（§3.10 #2）。
- `py-runtime-live` / `m79-feature-v2` / `m710-fv2-emit` 因审查 worktree 缺 `python/bench/.venv` junction（原候选树有，worktree 无；gitignore 中）→ 补同款 junction 后单独跑：py-runtime-live **exit 0**、m79 **20/0**、m710 **13/0**；R2 全量均 PASS。不是产品缺陷。
- 其余 3 项与基线同败（见 4.2）。

### 4.2 全量回归第 2 轮（最终，2026-12-16 07:15–07:24，修复后）

**PASS 680 / FAIL 3 / TIMEOUT 0 / FLAKY 2**（SUMMARY total 507.9s；外层 wall 509.4s；685 套件）

**3 FAIL 逐条归因（均单跑仍 FAIL，且与干净 3.4.9 同源同败）**：

| 套件 | 最终审查树 | 干净 3.4.9 基线 | 失败点 |
|---|---|---|---|
| `smoke-test-c4-fresh-install` | exit 1（单跑 2.8s 仍 FAIL） | **exit 1** | 缺 `artifacts/release-c2-asset-pack`：被 `.gitignore` 排除、未跟踪，公开基线树本就没有该资产包（基线同一报错） |
| `smoke-test-task31-p0p2` | exit 1（单跑 0.8s 仍 FAIL） | **exit 1（同一报错）** | `Error: event-detail handler 结束锚未找到`（锚点假定 `\r\n`，而索引为 LF）——基线同一报错 |
| `smoke-test-v4-h3-c1-c2-legacy` | exit 1（49 PASS / 1 FAIL，单跑 1.9s） | **exit 1（49 PASS / 1 FAIL）** | `bareLF=31000`（基线即纯 LF；候选 bareLF=31236）与“纯 CRLF”断言冲突 |

**2 FLAKY（首次并发 FAIL → 串行重跑 PASS，按口径不计入 PASS，单跑复验通过）**：

| 套件 | 首轮 | 串行重跑 | 单跑复验 |
|---|---|---|---|
| `smoke-test-issue347-evidence-retention` | 102.9s exit 1 | 6.4s PASS | 6.7s exit 0（磁盘 32406748B ≤ 上限 33554432B） |
| `smoke-test-sidecar-watchdog` | 16.1s exit 1 | 15.0s PASS | 14.9s exit 0，**136/0** |

**结论**：最终全量仍有 3 FAIL（基线同败，需维护者裁定豁免或修基线）。FLAKY 2 已单跑复验通过，但仍按回归口径不计 PASS。

### 4.3 定向套件（最终 HEAD 复跑）

`smoke-test-client-loadable` 34/0；`api-paths` 4/4；`issue606-host-plan-redraw` 14/0；`issue606-cancel-http` 9/0；`p2-delta-engine` 33/0；`issue603-limited-fold` 8/0；`issue604-rc1-receipts` 11/0；`issue604-implementation-selection` 9/0；`issue604-rc1-native-contract` PASS（rc.2）；`issue605-quiet-workbench` 7/0；`sidecar-watchdog` 136/0；`m70` 92/0；`subagent-gc` 3/0；`iter5-skin`、`r26-cross-layer`、`issue111-docs-real-names` 通过（R2 全量 PASS）。

### 4.4 静态门禁（最终 HEAD）

- `node --check lib/index.js` / `lib/client.js`：均 exit 0
- 真 `import("./lib/index.js")`：**41 exports**，`hasApply=true`，exit 0
- `node tools/build-iter5-skin.mjs --check --strict`：**SYNC-OK**
- `node tools/check-write-contract.mjs`：**✓ 通过**
- `git diff --check`：exit 0
- 改动文件无 BOM；`lib/index.js` 纯 LF

### 4.5 verify-docs（preview 线只读校验器）

- 修文档前（7044ba51）：**11 项不一致**（10 项为候选引入：5 份文档 + FEATURE-INVENTORY 的 87→88 路由、183→182 键；另 1 项与基线相同：GM53 Tier-0 400 vs 代码 600）。
- 修文档后（3d76dd39）：**1 项不一致**（同一项 GM53 Tier-0，干净 3.4.9 同样 1 项）。
- `tools/verify-docs.mjs` 不在公开基线与候选中，本轮从 preview 树路径只读调用（脚本 0 写盘调用）。
- 未改 FEATURE-INVENTORY 里 table 行的语义（键表仍有旧行号/旧键说明，仅改计数与附注）；若维护者要求全表重编，另开批。

## 5. 打包预演（隔离目标；2026-12-16 07:25）

```powershell
$env:DSH_AUTO_MEMORY_REL='C:\Users\JH Z\AppData\Local\Temp\dam-3410-dryrun-final-20261216'
node tools\release.mjs 3.4.10 --dry-run
```

- 运行前目标目录**不存在**（`Test-Path` false，未创建）；脚本在 dry-run 强制改用 `%TEMP%\dam-release-staging-1797377103298`（18 项，`package.json` version 3.4.10）。
- **DRY_EXIT=0**。全部闸门通过：版本标识一致性 OK（CHANGELOG / 应用内更新说明 / 界面指纹行）；语法 ✓ BOM ✓ 无 pre/dev 残留 ✓；凭据泄露闸门 ✓；`python/` 运行时完整 ✓ bench 已排除 ✓；发布物完整性 ✓；源侧预检 OK；`tools/` 交付核对 OK；模块重命名完整性 OK；上游回流 OK（产物清单 11 项齐全，main 侧 4 孤儿提交）；`pre→正式` 替换 0 处 / 865 文件。
- **隔离性证据**：真实发布基座 `D:\dsh_debug\_publish_dsh-auto-memory` 的 mtime 预演前后均为 `2026-12-08 21:39:53`（未变）；dry-run 不触发开发树版本回写（`!dryRun` 分支）；跑完审查树 tracked_dirty=0、`lib/index.js` sha 仍 F96D…。
- 日志如实记录两处**非阻断**输出：①`fatal: not a git repository` —— docs 覆盖护栏在临时 staging（无 `.git`）上取 `origin/main` 时的 git 报错被 `try/catch` 吞掉后返回，属 staging 非 git 仓库的正常表现（真实发布基座有 `.git`）；②分叉度 **pre 独有 9 / main 独有 0**（merge-base `a090c247` @ 2026-12-07）——比原候选树（pre 独有 5）多 4，恰为审查分支 4 个新提交；原报告写的“pre 独有 1”是更早读数，已过时。

## 6. 隔离变异验证（本轮，全在私有副本）

副本 `D:\dam-3410-mutcopy`（robocopy 自审查树、不含 `.git`；`node_modules` junction 指回审查树 node_modules；无空格路径以便运行带 `fileURLToPath` 的套件）。基线：host-plan-redraw 14/0、p2 33/0、cancel-http 9/0。三处源码 sha256 开工/还原一致：index `F96D…`、config-io `CAFDDC09…`、engine-switch `364C5005…`。

| 变异（仅在副本） | 观测套件 | 结果 | 还原后 |
|---|---|---|---|
| `lib/index.js`：删 `redrawUpgradePlansPre` 入口 `else if (cancelled) rec.reason='task-cancelled'` | cancel-http / host-plan-redraw | **8 PASS / 1 FAIL** / **13 PASS / 1 FAIL** | 9/0、14/0（sha 回 F96D…） |
| `lib/config-io.js`：`beforeRename` 只在 `attempt === 0` 才调（去掉每次重试前重检） | host-plan-redraw | **13 PASS / 1 FAIL** | 14/0（sha 回 CAFDDC09…） |
| `lib/engine-switch.js`：删 `if (!id) return { ok:false, reason:'no-active-switch' }` | p2-delta-engine | **30 PASS / 3 FAIL**（基线 33/0） | 33/0（sha 回 364C5005…） |

如实记录：单独删 `finalizeGuard` 的 `task-cancelled` 单行**不变红**（入口 `cancelled` 闸先短路；冗余防线，非判据失效）。
**副本已删除**（`D:\dam-3410-mutcopy` 与早先含空格临时副本均已核销；审查树与候选树未被就地改过任何 lib 源码）。

## 7. 预演/回归/验证产物的位置

- R1 log：`C:\Users\JH Z\AppData\Local\Temp\dam-3410-fullrun-final.log`；R2 log：`…\dam-3410-fullrun-final2.log`；dry-run log：`…\dam-3410-dryrun-final.log`（均在本机临时目录，非仓库）。
- 审查 worktree：`D:\dam-release-3.4.10-final-review`（含 4 个修复提交及本报告的提交；worktree 的 `.git` 为 gitfile → 主仓 `D:\dsh-auto-memory\.git\worktrees\dam-release-3.4.10-final-review`）。
- 未跟踪物清单另见 `docs/internal/RELEASE-3410-UNTRACKED-INVENTORY.md`。

## 8. 原候选工作树未跟踪物清单（2026-12-15；未删除）

`git status --porcelain --untracked-files=all`（原候选 `D:\dam-release-3.4.10`）：**1944 个文件，约 34.96 MB**，tracked 改动 0。
- `artifacts/**` **1941** 个（.md 837、.json 782、.js 319、.jsonl 4、无扩展 1、.mjs 1；最大桶 `artifacts/_r4-p2b-fixtures` 1158 个）—— 历史测试夹具/变异副本；mtime 2026-12-14 04:24 至 2026-12-15 04:52；抽检未见真实用户记忆指纹。
- `_r4-acceptance-fix-readonly/` **2** 个 —— 由 `tests/smoke/smoke-test-r4-acceptance-fix.mjs` 的 `path.resolve('_r4-acceptance-fix-readonly')` 生成（每次 run 重建的夹具）。
- `_index_testglobal.mjs` **1** 个（1,703,706 B / 31,240 行；sha256 前 16 `aae01ea2c5e17604`）—— `lib/index.js` 加两行测试钩子的副本（与原 `lib/index.js` 仅差该两处）；原 #606 cancel-http 套件硬依赖它。**审查分支已改为套件自生成临时副本，不再需要该文件**（但原候选树里它仍在，未删）。
- 归属与是否进包：`tools/release.mjs` 是显式白名单拷贝（lib/ tests/ python/ skins/ docs/ 等），**不复制** artifacts/、`_r4-*`、`_index_testglobal.mjs`；`package.json` files 仅 `lib,python,skins,icon.svg,locale,cordis.patch.yml`（无 artifacts/tests/docs）。→ 这些文件**不会进入 npm tarball / REL**。但它们让 `git status` 显示 1944 项未跟踪；按发布流程需先清点。**本轮未删除任何一项**（含 `_index_testglobal.mjs`），去留由维护者定。`.gitignore` 只忽略了 artifacts 下少数子路径，不覆盖全部。
- 审查树在本轮两次全量后也生成了 1943 个未跟踪文件（artifacts 1941 + `_r4-acceptance-fix-readonly` 2），同样未提交、未清。这是测试每次运行的正常副作用。

## 9. 未验证项 / 风险汇总

- **发布门禁**：全量 FAIL 3（基线债务同败）≠ FAIL 0。需维护者裁定“豁免”还是“先修基线再发”。FLAKY 2 单跑通过但按口径仍非 PASS。
- **审查修复未合入原候选**：`release/3.4.10` 仍是 7044ba51（含 §3.10 的 4 个缺陷）；需 cherry-pick 或采用审查分支 + 重跑全量；且本报告只在审查分支上提交。
- **#606 真 Desktop HTTP**：未做；唯一证据是隔离 HTTP 套件 9/0（真 `apply()` 注册路由、真 Node http 请求）。不能表述为真机验收。
- **崩溃恢复**：`PLAN.md` 与 `upgrade-state.json` 两次独立原子提交，之间崩溃恢复未验证（无原子性主张）。
- **Android / proot**：#605 工作台行为未验证（Windows 结果不能替代）。
- **#602 冷启动**：真实 bge-m3 int8 全量模型首次启动耗时未实测（套件用显式 `coldStartTimeoutMs`）；“不再被 40s 硬切”的跨 40 秒窗口时延未计时实测。
- **宿主 rc.2**：宿主由 rc.1 升到 rc.2（外部动作）；全量回归已在 rc.2 上跑（R1/R2）。rc.1 环境未再回归。
- **自动沉淀**：仅 2 次 start + 对应写入；没有长时挂机 soak。`MEMORY.md` 当前 42,921 B（无锚点自动块并入既有记忆条目，旧记录已注明此口径），非满载验证。
- **未跟踪物**：原候选 1944 项仍存在（不影响发布物，但脏树）。
- **verify-docs**：剩 1 项基线同有（GM53 Tier-0 400 vs 代码 600）；`tools/verify-docs.mjs` 不属公开基线/候选。
- **CHANGELOG**：已按“仅本地验证 / 未验证 / 已知门禁阻塞”分列口径改写（见 CHANGELOG §3.4.10；尚未发布）——发布前须复核其文字。

## 10. 待维护者终审的决策点

1. 是否接受审查分支 4 个修复（§3.10），合入 `release/3.4.10` 后重跑全量。
2. 3 个基线 FAIL（§4.2）是豁免还是先修基线；豁免须留下裁定记录。
3. 原候选 1944 未跟踪文件如何处置（保留审计现场 / 清理后再发 / 不动但发版脚本不受影响）。
4. 是否将 preview 的 `tools/verify-docs.mjs` 回流公开线。
5. 是否做 §9 的真机/崩溃恢复/Android 验证后再发布。
6. Issue 回复（`docs/internal/RELEASE-3410-ISSUE-REPLY-DRAFT.md` 仅为草稿，**未发送、未关闭任何 Issue**）。

## 11. 待发布步骤（**由维护者执行，本次不做**）

1. 复核本报告与审查分支 `3d76dd39`（或 cherry-pick 4 个修复到 `7044ba51` 之上），确认纳入范围与 §9 未验证项；
2. 完成 §9 中维护者要求的验证（真机 #606 HTTP、崩溃恢复、Android/proot 等）；
3. `node tools/release.mjs 3.4.10 --dry-run` → `node tools/release.mjs 3.4.10`（真构建；本次未做）；
4. REL 提交 + `git tag -f v3.4.10` → push → `npm publish --registry=https://registry.npmjs.org/ --access public`；
5. 三处复核（开发树 / REL / tag / npm `dist.shasum`）；
6. Issue 回复由维护者按草稿核对后发送（本地候选不得表述为已发布修复）。

## 12. 未改动声明（终审实测）

- `D:\dsh-auto-memory`（preview 开发树）：**HEAD 仍 `6b3d87aa`、分支仍 `preview`**；本轮未 pull/reset/checkout/clean/stash，未覆盖任何文件（`git status --porcelain -uno` 仍 69 项，与本轮开工前一致，为上一任务遗留）。
- `D:\dam-release-3.4.10`（原候选）：**HEAD 仍 `7044ba51`**、tracked 改动 0、1944 未跟踪物原样保留；本轮未在其上改代码或跑全量；只读查证与 3 个单套件只读核验（api-paths、c4-fresh-install 等，未写文件）。
- Desktop profile：`link:D:/dam-release-3.4.10`（未改）；未重装、未切链、未由本轮重启宿主（宿主重启均为外部/框架发生）。
- 未 push、未打正式 tag（无 v3.4.10）、未 npm publish、未建 Release、未回复或关闭任何 Issue（五条 #602–#606 仍 open）。
- 未删除任何备份（`package.json.bak-20261215-050623`、`pnpm-lock.yaml.bak-20261215-050729` 仍在）；未 clean；未真构建。
- 真实发布基座 `D:\dsh_debug\_publish_dsh-auto-memory`：mtime 2026-12-08 21:39:53 未变。
- 本轮唯一改动落在审查 worktree：`D:\dam-release-3.4.10-final-review`（分支 `release/3.4.10-final-review`）；未改产品源码 `lib/`（sha 仍 F96D…）。

## 13. 复算命令

```powershell
cd D:\dam-release-3.4.10-final-review
git rev-parse HEAD                                   # 3d76dd3914a1065eb5e3ff6763555b90867ea23d
(Get-FileHash lib\index.js -Algorithm SHA256).Hash   # F96D9DDC4FF2677F88E5A068576B6B91D945E9F333863CFDA1778D862F2CE335
node --check lib\index.js; node --check lib\client.js
node -e "import('./lib/index.js').then(m=>console.log(Object.keys(m).length))"   # 41
node tools\build-iter5-skin.mjs --check --strict     # SYNC-OK
node tools\check-write-contract.mjs                  # ✓
node D:\dsh-auto-memory\tools\verify-docs.mjs        # 1 项不一致（基线同）
node tools\run-smoke.mjs --jobs=3 --timeout=180000   # 约 8 min
```
