# RECOVERY-DELIVERY-MODULES-20261221

- 日期：2026-12-21
- 工作树：`D:/dsh-auto-memory`（分支 `release/3.4.10`，HEAD `07f87d92`）
- 执行者：lane-delivery-mods
- 范围：把 `delivery-history.js` / `delivery-recovery.js` / `delivery-compaction.js` 接回 `lib/index.js`
- 禁令遵守：未触 `lib/injection/independent-delivery.js`、`lib/client.js`、`skins/iter5/*`；未碰 `D:/dam-release-3.4.10`；未做 merge/cherry-pick/reset/stash/clean/force push/建分支；未重启 DSH Desktop。

## 0. 一句话结论（先看这个）

任务假设「三个模块只是丢了 import」**不成立**。实测三个模块的函数调用点**全部随 index.js 一起消失**，且恢复源 `a7b34d4c` 属 preview 3.4.4 线、**不是 HEAD 的祖先**（`git merge-base --is-ancestor` 退出码 1）。因此这是**跨线移植**，不是恢复。

本轮只完成了**其中风险最低的一个模块**（delivery-history，6/6 通过 + 路由真注册）。另外两个模块的调用点位于投递主循环，且依赖 3.4.10 中**不存在**的宿主服务，**需按日志重建，本轮未接线**。

## 1. 测绘结论（带可复算证据）

### 1.1 三元组基线（改动前）

| 项 | 值 | 复算方式 |
|---|---|---|
| 行数 | 31328 | `(Get-Content lib/index.js).Count` |
| 字节数 | 2224491 | `(Get-Item lib/index.js).Length` |
| export 数 | **29** | `[regex]::Matches($src,'(?m)^export\s').Count` |
| 模块导出键数 | 43 | `Object.keys(await import('./lib/index.js'))` |
| CR / LF | **0 / 31328** | 逐字节扫描 0x0D / 0x0A |

> ⚠️ **与任务说明不符的一处**：任务说 `lib/index.js` 是 CRLF 大文件。**实测 CR=0，全文件 LF-only**（逐字节扫描 2,224,491 字节，0 个 0x0D）。因此我使用了**不含 `\r` 的锚点**。若按 CRLF 写锚点会全部匹配失败。此结论已复算两次（改动前后各一次）。

### 1.2 三个模块（均未改，内容完好）

| 模块 | 字节 | sha16（复算一致） | 导出 |
|---|---|---|---|
| `delivery-history.js` | 5271 | `E2D2A46E299D31C2` | `readDeliveryHistoryPage` |
| `delivery-recovery.js` | 8530 | `F9027BC134BCA1F7` | `createDeliveryDraft`, `readDeliveryCadence` |
| `delivery-compaction.js` | 4787 | `C5EA775CD10259A2` | `readDeliveryCompaction` |

依赖关系：`delivery-recovery.js:1` → `delivery-compaction.js`；`delivery-history.js:1` → `node:buffer`（无内部依赖）。`compaction-diagnostics.js`（1753B，`EB820E902F802C36`）依赖其导出 `createCompactionDiagnostics`。

### 1.3 原 import 行（`a7b34d4c:lib/index.js`，**该提交是唯一含这些接线的提交**）

```
L227: import { createDeliveryDraft, readDeliveryCadence } from './injection/delivery-recovery.js'
L228: import { readDeliveryHistoryPage } from './injection/delivery-history.js'
L229: import { readDeliveryCompaction } from './injection/delivery-compaction.js'
L230: import { createCompactionDiagnostics } from './injection/compaction-diagnostics.js'
```

### 1.4 原调用点 → 现状（**全部消失**）

| 函数 | 原调用点 | 现 `lib/index.js` 命中 |
|---|---|---|
| `readDeliveryHistoryPage` | `a7b34d4c:29626`（GET 路由 handler） | **0** |
| `createDeliveryDraft` | `a7b34d4c:24445` | **0** |
| `readDeliveryCadence` | `a7b34d4c:24416` | **0** |
| `readDeliveryCompaction` | `a7b34d4c:6788`、`24417` | **0** |
| `createCompactionDiagnostics` | `a7b34d4c:2677` | **0** |

佐证（0 命中的连带概念，证明是整段拆除而非只删 import）：`autoMemoryDelivery`=0、`_deliveryCandidatePre`=0、`_deliveryFramePre`=0、`shadowedSeqs`=0、`sourceEventSeqs`=0、`compactionId`=0、`stepStartSeq`=0、`deliveryHistory`=0。

### 1.5 为什么不能「从 git 恢复」

```
$ git log --all --oneline -S "readDeliveryCadence" -- lib/index.js
a7b34d4c rescue: preview 3.4.4 工作树未提交改动（69 个已跟踪文件）
$ git merge-base --is-ancestor a7b34d4c HEAD ; echo $?
1        # 不是祖先
$ git ls-tree a7b34d4c -- lib/injection/request-scope.js
(空)     # 该文件在快照里根本不存在
```

三点硬证据说明 `a7b34d4c` 是**另一条架构线**：
1. 它**不是 HEAD 的祖先**（preview 3.4.4 线的 rescue 提交，父提交 `6b3d87aa`）。
2. 它传给 `retainedSection(...)` 的是**三个参数**（`retainedSection(events,'dsh:auto-memory-pre',compaction?.fullSeq)`），而当前 `request-scope.js:46` 只接受**两个**参数。照着拷会静默丢弃第三参。
3. 它的 `lib/injection/` 里**没有** `request-scope.js`、`delivery-*.js`、`independent-delivery.js`（这些在 HEAD 是 untracked 文件）。快照当年就带着 5 条悬空 import。

### 1.6 当前 3.4.10 的投递架构与所需前提（决定风险等级）

| 前提 | `a7b34d4c` 用法 | 3.4.10 现状 |
|---|---|---|
| `ctx.get('agentLoop').stageAutoMemoryDelivery` | 有 | **不存在**（`lib/` 全域仅 `independent-delivery.js:27` 定义过） |
| `retainedSection(events,name,compactionSeq)` | 3 参 | **2 参**（`request-scope.js:46`） |
| `readDeliveryCompaction` 作为压缩真源 | 是（L6788） | 已改 `scanPressureSignalsPre(...).compactionSeq`（`index.js:7072`） |
| 步数计数 | `readDeliveryCadence` 冷恢复 | `requestIdPre` 驱动运行时 `_stepSeq`（`index.js:25314`） |
| 可接入的收尾点 | 无 | `finalizePre` / `finalizeSlimPre`（`index.js:25206` / `25238`） |

结论：模块 2/3 的**函数本体是纯函数、可直接用**；但**调用点所依赖的宿主契约在 3.4.10 不存在**，接线等于二选一的架构抉择（见 §5），不属于「恢复」。

## 2. 已做的改动清单

改动总量：`lib/index.js` **+33 行 / +2058 字节**；两个测试硬计数锁各 +1 行注释、数字 +1。

### 2.1 模块 1：`delivery-history.js` —— **已接线**

| 位置 | 现状代码（改动前） | 目标代码（改动后） |
|---|---|---|
| `lib/index.js:224` 之后 | 无 | `import { readDeliveryHistoryPage } from './injection/delivery-history.js'`（L228） |
| `lib/index.js:229/230` 之后 | 无 | `import { createDeliveryDraft, readDeliveryCadence } from './injection/delivery-recovery.js'`（L229）<br>`import { readDeliveryCompaction } from './injection/delivery-compaction.js'`（L230）<br>—— **仅为让模块可加载/可测，其调用点尚未接线，见 §3** |
| `lib/index.js:547`（`deliveryPreview` 键后） | 无 | `deliveryHistory: '/api/dsh-auto-memory/delivery-history',`（L555） |
| `lib/index.js:30139`（`deliveryPreview` 路由前） | 直接是 `{ kind:'exact', path: API.deliveryPreview, ... }` | 新增 24 行 `{ kind:'exact', path: API.deliveryHistory, handler(req,res){...} }`（L30148–30174） |

路由 handler 要点（与 `a7b34d4c:29613` 语义一致，按 3.4.10 现状重写）：
- `isLoopbackRequest` 不过 → 403；非 GET → 405；其余异常一律 200 `unavailable`（不泄漏栈）。
- `engine.agentForSessionId(sid)?.session`，且必须 `session.id === sid`（防串会话）。
- `beforeSeq`/`afterSeq` 仅接受 `/^-?\d+$/`，否则 `undefined`。

### 2.2 测试硬计数锁（仓库既有约定，非我新造）

`API` 常量表有两处「条数 == 实际路由数」的锁，新增路由必须同步，否则必红：

| 文件 | 改动 |
|---|---|
| `tests/smoke/smoke-test-team-routes.mjs:93` | `88 === ` → `89 === `，并在注释补「RECOVERY 2026-12-21 +delivery-history」 |
| `tests/smoke/smoke-test-delivery-settings-backend.mjs:206` | `routes.length, 88` → `89` |

> 这两处改的是**计数锁的期望值**，不是放宽判据：`routes.length` 与 `Object.keys(API).length` 仍被严格比对，只是基线从 88 抬到 89。实测 89 与真实注册数、真实 API 键数三者一致。

## 3. 模块 2 / 3 —— **未接线，需按日志重建**

### 3.1 判定：调用点已彻底消失，且无法从 git 恢复

**「需按日志重建」**（任务要求的关键措辞）。依据见 §1.4 / §1.5。

### 3.2 从 12-03 日志提取到的重建依据

来源：`~/.dsh/memory/workspaces/--D--dsh-auto-memory--/2026-12-03.md`（我实读了该文件）。

| 日志条（时刻） | 提取到的重建事实 |
|---|---|
| 16:26 | 跨重启连续节奏需按同一会话的**正式投递记录**恢复「上次完整步数」与「已投水位档」；`reason=human-input` **只证明真人来源，不能指认水位已消费**。 |
| 16:39 | 授予真源 = **同一会话的实际追加**；另记「已知水位重置/计数」事实；分叉按 `inheritedEventCount` / `isOwnSeq` 排除父记录。方案隔离原型 12 项通过（含恢复后同档不重发、39/40 边界、真实回落重授、未知水位、取消与同一步重试、已完成压缩等待重建/重建仅一次、旧会话缺证据）。**「尚未接入正式判档」**。 |
| 17:13 | task-20：投递历史 GET 渲染**脱敏**的时间/步骤/频道/档位/触发/字节数，窗口上限 **75 行**，单页 **25 行**。 |
| 17:23 | task-21 接线完成：正式准入把 **v1 授档元数据**写进匹配的实际追加消息；未追加主帧的正式步用**宿主非正文事件**记账。验收：43.8% 领一次 25% 档；关闭恢复后同会话第 5 步交付 `human_slim`，前 12 条消息相等。 |
| 18:47 | 重启后正式验收：新 PID 72164；旧会话无历史水位凭据，首个真人请求新增一次 25% 授档（105611 字节，步序 757）；随后宿主实际压缩只新增一次重建（104393 字节，步序 758）。 |
| 19:48 / 19:56 / 20:05 | 小切（Live Compact）判据：仅**成功闭合且关联替换**的非 spine 压缩推进 `fullSeq`；小切用 `shadowedSeqs` + `sourceEventSeqs` **双证据**确认最近已提交主帧丢失；`spine-checkpoint` 保留主帧时只给正常短提醒。 |

### 3.3 若后续要接线，必须同时解决（缺一即不可上）

1. **宿主服务**：当前 `lib/index.js` 无 `ctx.get('agentLoop')`。需先确认真实 DSH 宿主是否导出该服务（本机 checkout 是打包 asar，`G:/dsh_desktop/...` 路径不可读，**我无法核实**）。若无，模块 2 的 `stageAutoMemoryDelivery` 调用无落点。
2. **`retainedSection` 签名**：3.4.10 是 2 参，`a7b34d4c` 调 3 参。必须明确新语义，不能照抄。
3. **压缩真源冲突**：3.4.10 用 `scanPressureSignalsPre().compactionSeq`（`index.js:7072`），模块 3 用「成功闭合 + 关联替换 + 双证据」判 `fullSeq`。两者并存会导致**重复重建**或**漏重建**，必须二选一并统一收口。
4. **`postCompactPending` 现有消费者**：`index.js:25063–25065` 已读该字段，接线时需保证语义一致，否则压缩后档位会错。

### 3.4 我实际做了的两件「半成品」及其**明确边界**

- 已加 `delivery-recovery.js` / `delivery-compaction.js` 的 **import**（L229/L230）。作用仅限：让模块进入模块图可被真实加载、可被 `node --check`/import 覆盖。**它们当前没有任何调用点**，运行时零行为变化（`no-unused` 不是本仓库的失败判据；实测 exports=43 不变、路由数不变）。
- **未**新增 `createCompactionDiagnostics` 的 import（`a7b34d4c:230` 有），因为它的调用点在 `a7b34d4c:2677`（水位诊断初始化）也已消失，加进去只会是一条纯死 import。

## 4. 验证结果（全部真执行，含退出码）

### 4.1 形式闸门（每次改动后都跑）

```
node --check lib/index.js                                    → exit 0
node -e "import('./lib/index.js').then(m=>...)"             → IMPORT_OK exports=43  exit 0
```

改动前 exports（模块键）= **43**，改动后 = **43**；顶层 `export` 行数 **29 → 29**。**导出数等于基线。**

### 4.2 单个模块跑（模块 1 接线后）

| 套件 | 改动前 | 改动后 | 判定 |
|---|---|---|---|
| `smoke-test-delivery-history.mjs` | exit 0，6/6 | **exit 0，6/6** | 纯模块，不受接线影响 |
| `smoke-test-team-routes.mjs` | exit 0，84 PASS/0 FAIL | **exit 0，84 PASS/0 FAIL** | 修计数锁后回到绿 |
| `smoke-test-delivery-settings-backend.mjs` | exit 1（基线既有 `43→41`） | exit 1，**只剩 `43→41`** | `89→88` 已由计数锁消除；余项为**基线既有** |
| `smoke-test-delivery-recovery.mjs` | exit 1，2/9 | exit 1，**2/9** | 略进（见 4.3），未达绿 |
| `smoke-test-delivery-history-ui.mjs` | exit 1 | exit 1，`context[component] is not a function` | **前端缺失**，见 §3/§4.4 |
| `smoke-test-delivery-compaction.mjs` | exit 0 | **exit 0** | 纯模块 |
| `smoke-test-compaction-diagnostics.mjs` | exit 0 | **exit 0** | 纯模块 |
| `smoke-test-r4-p5-history-probe.mjs` | exit 0 | **exit 0** | 无回归 |
| `smoke-test-v3313-water-projection.mjs` | exit 0 | **exit 0** | 无回归 |
| `smoke-test-water-pct-tier.mjs` | exit 0 | **exit 0** | 曾一次假红（并发抢占），重跑绿 |
| `smoke-test-issue588-water-evidence.mjs` | exit 0 | **exit 0** | 无回归 |

### 4.3 `smoke-test-delivery-recovery.mjs` 的**增量证据**（重要）

该套件是模块 2/3 的权威契约，它**失败点前移**即证明我的路由接线真的生效了：

| 阶段 | `history GET ...` 一条的失败形态 |
|---|---|
| 接线前 | `AssertionError: live GET route registered`（路由不存在，套件第 172 行） |
| 接线后 | 路由已注册、已返回 `rows.length===1`；断言推进到第 **447** 行 `assert.equal(result.body.rows[0].tier,'human_full')`，得 `undefined` |

`tier` 来自 `source.autoMemoryDelivery.version===1` 授档元数据，正是**模块 2 的产物**。也就是说：**路由层已通，剩下的是模块 2 未接线**。这与套件里其余 6 条（staging / 冷恢复 40-15 节奏 / 去重 / 小切恢复 / 硬拒 / F5 重建）同源——它们全部依赖 `stageAutoMemoryDelivery`，故同步为红。

### 4.4 反向验证（证明我的接线不是空壳）

真实 `apply()` + 假 ctx，比对「计数」：

```
基线      : routes=88  api=88   exports=43  hasHistory=false
接线后    : routes=89  api=89   exports=43  hasHistory=true   stray=[] dup=[]
```

## 5. 未验证项（诚实边界）

1. **模块 2/3 的运行时行为完全未验证**。它们没有调用点，`delivery-recovery` 套件 7/9 仍红。
2. **投递历史前端未接**：`lib/client.js` 里 `DebugDeliveryHistoryPre`、`data-native-diag-history-seq/-scroll`、`ROUTE_PREFIX` 中的 `delivery-history` **全部 0 命中**，`smoke-test-delivery-history-ui.mjs` 因此报 `context[component] is not a function`（333 行套件、306 行上下文抽取不到组件）。**这是缺失的前端，不是我能改的**（禁改 `lib/client.js`）。路由虽已 200，**GUI 上看不到「投递历史」面板**。
3. **未重启 DSH Desktop**（禁令）。因此真实宿主进程里的路由注册与 `agentForSessionId` 行为**未在活进程验证**。见 §7。
4. **宿主 `agentLoop` 服务是否存在，我无法核实**（asar 不可读）。这直接决定模块 2 能否接线。
5. `smoke-test-delivery-settings-backend.mjs` 的 `43→41` 是**基线既有失败**（A/B 双侧 actual 都是 43），与本次改动无关，我**未擅自改**它——它锁的是模块导出键数，改它等于掩盖别的丢改动。
6. 未做全量回归（≈685 套件）。只跑了 11 个相关套件。

## 6. 风险与回滚

**风险**：
- 低：模块 1 是**纯新增**（一条 import + 一条 API 键 + 一条独立路由），不改任何既有分支；实测无回归。
- 低：routes 88→89 会让任何**未更新**的硬编码 88 计数锁变红。本仓库我找到并更新了 2 处；若还有第 3 处未跑到的锁，会在下次全量回归暴露，属可预期、可机械修复。
- 中：`delivery-recovery.js` / `delivery-compaction.js` 的 import 目前是**死 import**（无调用点）。若有人误以为「接线已完成」而依赖它们，会踩空。已在 §3.4 明示。

**回滚**（全部为定点、可逆）：
```
# 1) 只回滚 index.js（最彻底）
Copy-Item "C:/Users/JH Z/AppData/Local/Temp/index.js.bak-20261221-215133" lib/index.js -Force
# 2) 或只回滚测试计数锁
git checkout -- tests/smoke/smoke-test-team-routes.mjs tests/smoke/smoke-test-delivery-settings-backend.mjs
```
- 基线 sha256：`ECDAC27C94089D2CF0C513D958917AA00AB04E5A8A45FA8019120CAF7E89AC1E`
- 改动后 sha256：`2C1A640C0B0EA1995ACE7BCD406E3D29BF27C6516B4D8F91810E901395C23AC2`
- 备份：`C:/Users/JH Z/AppData/Local/Temp/index.js.bak-20261221-215133`（2,224,491 字节，与基线同）

## 7. 待重启验证

1. 冷启动后 `GET /api/dsh-auto-memory/delivery-history?sessionId=<真实会话>&afterSeq=-1` 返回 200 且 `status:'ready'`。
2. 确认注册日志路由数由 88 变 **89**（启动行 `... + 89 routes ...`）。
3. 若有会话已含 v1 授档元数据，确认 `rows[i].tier/trigger/waterBand` 有值（而非本次实测的 `undefined`）。

## 8. 附：过程中我自己引入并修掉的两个缺陷（留痕）

1. 首次 `apply_patch` 把 3 行上下文重复插入 ⇒ `node --check` exit 1（`Unexpected token '{'`）。**已用锚定 edit 精确回退并重做**，未留下残迹（当前 check exit 0）。
2. 重做时 `edit` 的替换文本以 `{` 开头，导致在路由数组里留下**一个无 `path` 的畸形对象**（实测 `routes=90`、`stray=[null]`）。**已修**；最终 `stray=[]`、`routes=89`。

> 这两处说明：`routes` 计数必须靠**真 `apply()` 探针**判定，不能只看 `node --check`（畸形对象是合法 JS，check 会绿）。
