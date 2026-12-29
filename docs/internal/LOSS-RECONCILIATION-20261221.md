# 丢失改动系统对账报告 · 2026-12-21

> **⚠️ 本报告已被 `docs/internal/LOSS-RECONCILIATION-CORRECTION-20261221.md` 订正。**
> 三处错误：①`session-recall.js` **未丢失**，一直在 `preview` 支线（`release/3.4.10` 与 `preview` 的 merge-base 停在 `e951d9eb`/2026-09-30，故从未进 release 谱系）；
> ②`lib/index.js` 实为**纯 LF**（实测 CR=0 / LF=31,361），本报告与任务书里的「CRLF」说法错误；
> ③「复现概率」表格：第 1–5 项的模块**确实从未进 git**（用提交前 ref `4059aaff` 复测确认，此点成立），但原第 6 项 `session-recall.js` 应改为「从 `27a80ad1` 逐字节取回原件」，概率 100%，非 40%。

> **性质**：只读取证。未改任何产品代码。
> **方法**：以 `~/.dsh/memory/workspaces/--D--dsh-auto-memory--` 的日志与 handoff 账本为「声称清单」来源，提取可验证标识，在 git 全历史、69 个 worktree、untracked 文件三处交叉验证。
> **触发**：用户发现 runtime-context 占上下文约 40%，且 `lib/injection/independent-delivery.js` 虽在磁盘但零引用。

## 一、对账口径与规模

| 项 | 数值 |
|---|---|
| 扫描的日志/账本单位 | 12-01 至 12-21 全部日志 + 12-01 后 handoff 账本 |
| 提取到的「已完成」声称 | **44 条**（12-03 占 15 条，最密集） |
| 从中提取的可验证标识 | **40 个** |
| 当前工作树存在（已落地） | **28 个** |
| 仅历史存在、当前缺失 | **5 个** |
| 完全不存在（多为描述性词/外部文件名） | **7 个** |

## 二、确认丢失清单（`import` 级证据）

对比 **救生提交 `a7b34d4c`**（12-04 preview 工作树快照）与 **当前 HEAD `release/3.4.10``** 的 `lib/index.js` import 表：

- 救生提交 import 数 **140**，当前 HEAD **135**
- 救生提交有、HEAD 没有的 import：**12 条**
- 其中 **8 条是同一功能的新旧签名差异**（如 `classificationSessionSearchErrorPre` 后来新增），非丢失
- **真正丢失的 4 条**：

| # | 丢失的 import | 指向文件 | 磁盘现状 | git 跟踪 |
|---|---|---|---|---|
| 1 | `readDeliveryHistoryPage` from `./injection/delivery-history.js` | `lib/injection/delivery-history.js` | **存在** 5,271 B | **未跟踪** |
| 2 | `createDeliveryDraft, readDeliveryCadence` from `./injection/delivery-recovery.js` | `lib/injection/delivery-recovery.js` | **存在** 8,530 B | **未跟踪** |
| 3 | `readDeliveryCompaction` from `./injection/delivery-compaction.js` | `lib/injection/delivery-compaction.js` | **存在** 4,787 B | **未跟踪** |
| 4 | `createCompactionDiagnostics` from `./injection/compaction-diagnostics.js` | `lib/injection/compaction-diagnostics.js` | **存在** 1,753 B | **未跟踪** |

外加 1 项**模块整体缺失**：

| # | 项 | 现状 |
|---|---|---|
| 5 | `lib/session-recall.js`（`SessionRecallReader` 等） | **磁盘无此文件**，未跟踪；`index.js` 曾 import，现在没有 |

## 三、版本存在性矩阵（关键判据）

在已发布版本里逐版本搜功能标识：

| 功能标识 | v3.4.4 | v3.4.8 | v3.4.9 | HEAD | a7b34d4c |
|---|---|---|---|---|---|
| `session-recall.js` | — | — | — | — | **有** |
| `createDeliveryDraft` | — | — | — | — | **有** |
| `readDeliveryHistoryPage` | — | — | — | — | **有** |
| `readDeliveryCompaction` | — | — | — | — | **有** |
| `createCompactionDiagnostics` | — | — | — | — | **有** |
| `hasStableEventizedContentPre` | — | — | 有 | 有 | — |
| `judgeUpgradeJobRecoveryPre` | 有 | 有 | 有 | 有 | 有 |

**结论**：这 5 项在 **v3.4.4 / v3.4.8 / v3.4.9 全部不存在**，只在 `a7b34d4c`（preview 12-04 工作树快照）里出现。

## 四、独立投递的专项结论

**你的记忆正确，我上一轮「设计未完成」的判断错误。**

| 证据 | 数值 |
|---|---|
| `2026-12-03.md:28`（17:23） | 「可恢复独立投递与调试中心历史**已完成接线**」+「**最终源码两次独立 DSH 启动复现**」 |
| `2026-12-03.md:32`（18:47） | 「Desktop 重启后的**正式验收通过**。新 PID 72164，独立投递和耐久节奏标记均启用」 |
| `lib/injection/independent-delivery.js` | 6,565 B，4 个导出函数齐全（`partitionAutoMemoryContext` / `appendAutoMemoryContext` / `sharedRuntimeContextSections` / `stageAutoMemoryDelivery`） |
| 全历史搜 `partitionAutoMemoryContext` | **0**（400 提交） |
| 全历史搜 `autoMemoryDelivery` | **0** |
| 全历史搜 `sharedRuntimeContextSections` | **0** |
| 69 个 worktree 扫 `surfaceOp` | **0** |

**真因**：接线代码（`index.js` 的调用点）当时只存在于工作树，从未 `git add`，随后被覆盖。只有 4 个 `lib/injection/*.js` 因路径独立而幸存（12-03 17:00–20:01 写入，至今 untracked）。

## 五、复现可行性评估

| # | 项 | 复现概率 | 依据 | 需重写部分 |
|---|---|---|---|---|
| 1 | **独立投递接线** | **≈85%** | `independent-delivery.js` 完好；`request-scope.js` 完好且在链路中；12-03 记录了完整设计意图与验收判据（4 个导出函数职责清晰） | `index.js` 里的 3 处调用点（partition → append → 剔 shared section），约 50–100 行 |
| 2 | `delivery-history`（调试中心投递历史） | **≈90%** | 模块完好 5,271 B；日志 12-03 17:13 记录了接口语义（75 行窗口、25 行分页、脱敏字段清单） | 路由 + 前端渲染接线 |
| 3 | `delivery-recovery`（跨重启授档恢复） | **≈80%** | 模块完好 8,530 B；日志记录了 v1 授档元数据契约与 `inheritedEventCount`/`isOwnSeq` 语义 | `index.js` 调用点 + 与 `session/event` 的对接 |
| 4 | `delivery-compaction`（按会话增量判读压缩） | **≈85%** | 模块完好 4,787 B；日志 12-03 19:56 记录了判据（`shadowedSeqs` + `sourceEventSeqs` 双证据） | `index.js` 调用点 |
| 5 | `compaction-diagnostics`（压缩诊断限流） | **≈95%** | 模块完好 1,753 B；判据简单（60 秒 8 行、按会话对象去重） | 极小，仅调用点 |
| 6 | `session-recall.js`（会话召回读取器） | **≈40%** | **文件不存在**，只在 `index.js` 的 import 行见过；`docs/` 里 `handleSessionRemoved` 有 2 处提及可参考 | 需按 import 签名反推类接口（`SessionRecallReader`、`historyRecallLines`、`bindRecallResponseCancellation`），工作量中等 |

**整体判断**：前 5 项**都是「模块在、接线丢」**的局面 —— 相当于「零件全在，装配图丢了」。而 12-03 的日志恰好把装配关系和验收判据都记下来了，所以复现概率高。

## 六、外部证据可用性（提升复现概率的资产）

| 资产 | 路径 | 价值 |
|---|---|---|
| 12-03 完整实施日志 | `~/.dsh/memory/workspaces/--D--dsh-auto-memory--/2026-12-03.md` | 含 15 条完成声称、验收数据、PID 与字节数 |
| preview 工作树快照 | git 提交 `a7b34d4c` | 含 12 条丢失 import 的完整签名 |
| issue 集成备份 | `D:\dam-issue-integration-20261203-0UekzE\` | 含 `issue-reliability.patch`（651,785 B）+ 8 份 diff + 5 份 tap |
| 相关分支 | `fix/issue-reliability-20261203` 等 10 个 | 已核对：**不含**独立投递接线（0 命中） |
| 上游性能参考 | `docs/internal/REF-RHINELAB-WEB-PERF-20261221.md`（本轮新增，`4059aaff`） | 与本对账无关，但是 UI 优化资产 |

## 七、建议路线

**阶段一（先做，风险最低）**：
1. 把 4 个 untracked 模块 + `session-recall.js` 的缺失**登记为待办**，并先提交现有 4 个模块（避免再次丢失）
2. 逐模块按 12-03 日志重建 `index.js` 调用点，每模块独立提交
3. 每步跑定向回归，禁止一次性大改

**阶段二（架构级）**：
4. 独立投递重新接线后，重启验证「注入行不再有 runtime-context 里的记忆正文」
5. 同步把 139 条硬约束改指针、白板改摘要（预算治理，独立于接线）

**阶段三（防复发）**：
6. 建立「本机树有未跟踪改动」的日常检查（`git status --porcelain` 非空即告警）
7. 关键改动必须当轮提交，不得跨轮积压

## 八、本报告未覆盖的部分（诚实边界）

- 只对账了 **12-01 之后**的声称；更早期的丢失未查
- 44 条声称中提取到 40 个可验证标识，剩余条目的标识提取失败（多为纯数字/外部文件名），未验证
- 「复现概率」是基于「模块是否完好 + 设计记录是否充分」的主观评级，非实测
- `session-recall.js` 的 40% 是基于「文件完全不存在」的最低估计，实际可能更低
