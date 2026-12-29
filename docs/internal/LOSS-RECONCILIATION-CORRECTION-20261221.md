# 对账报告订正 · 2026-12-21

> 订正对象：`docs/internal/LOSS-RECONCILIATION-20261221.md`（提交 `8bd5f6cf`）
> 订正原因：子代理独立取证推翻了三处前提。以下每条都给出可复算命令。

## 一、`session-recall.js` 并未丢失（原判 ≈40% 需重建 → 实为 100% 可取回）

**证伪依据**：

```
git log --all --diff-filter=D -- lib/session-recall.js        → 空（无任何提交删过它）
git cat-file -e preview:lib/session-recall.js                  → 存在
git cat-file -e 4059aaff:lib/session-recall.js                 → 不存在
git merge-base --is-ancestor 27a80ad1 release/3.4.10           → 退出码 1（从未进 release 谱系）
git merge-base --is-ancestor 27a80ad1 preview                  → 退出码 0
git rev-parse preview:lib/session-recall.js                    → 535e6ce5bc12
git rev-parse 27a80ad1:lib/session-recall.js                   → 535e6ce5bc12（同一 blob）
```

**根因**：`release/3.4.10` 与 `preview` 的 merge-base 停在 `e951d9eb`（2026-09-30），引入该模块的 `27a80ad1`（11-26）在此之后 ⇒ 它**从未进入 release 谱系**。这是**分支分叉**，不是「改了没提交」。

**已执行的取回**（`git cat-file blob` 直出，无编辑环节，`git hash-object` 复核等于原 blob）：

| 文件 | 字节 | 行 | 行尾 | blob |
|---|---|---|---|---|
| `lib/session-recall.js` | 12,759 | 240 | 纯 LF | `535e6ce5` |
| `lib/session-recall-queue.js` | 15,105 | 415 | 纯 LF | `04e9e877` |

`session-recall-queue.js` 是硬依赖（`session-recall.js:2` 直接 import），不一起回填则无法 import。

**职责订正**（原报告说它「自读 jsonl.zstd」是错的）：源码内 `fs`/`readFile`/`readdir`/`zstd`/`jsonl` **零命中**。它实际是**宿主 `sessionQuery` 的编排层**（把 `searchSessions`/`filterSessions`/`filterEvents` 包成可取消 + 可排队 + 可熔断 + 工作区授权受控）。真正读会话文件的是 `lib/index.js:6557` 的 `lexicalSessionScanFallback`。

`historyRecallLines` 是**三参** `(result, caller, limit)`，返回 `string[]` 并挂 `.diagnostic` 属性——这正是 HEAD `index.js:15671` 已消费的形态，说明**调用方与实现同源**。另有第 4 个导出 `describeSessionRecall`。

## 二、`lib/index.js` 是纯 LF，不是 CRLF

```
逐字节扫描 2,226,549 B → CR=0, LF=31,361  ⇒ 纯 LF
lib/client.js           → CR=0, LF=28,137   ⇒ 纯 LF
```

**影响**：任务书里「锚点带 `\r`」的指令对任何按它执行的 lane 都会**全部匹配失败**。本轮 `lane-delivery-mods` 独立实测发现并改用无 `\r` 锚点，才完成接线。

## 三、第 1–5 项「模块从未进 git」的结论成立，但需补一条口径

**我第一版矩阵有测量缺陷**：用 `release/3.4.10` 这个 ref 去测，而该 ref 在测之前已被我自己的两个提交（`8bd5f6cf` 报告 / `07f87d92` 恢复模块）前移，于是「有」是本轮刚加的，**不是历史事实**。

用**提交前 ref `4059aaff`** 复测：

```
模块                                4059aaff(before)   preview   v3.4.9   a7b34d4c
independent-delivery.js                   —              —         —        —
delivery-history.js                       —              —         —        —
delivery-recovery.js                      —              —         —        —
delivery-compaction.js                    —              —         —        —
compaction-diagnostics.js                 —              —         —        —
```

⇒ 这 5 个模块**在任何支线都从未被跟踪**，只存在于未跟踪的工作树文件。原结论「从未进 git」成立。

**教训（可复用判据）**：`ls-tree -e <branch>:<path>` 类存在性检查**不能用会被自己提交前移的分支名**，必须钉到提交前的 SHA，否则测的是自己刚写的东西。

## 四、`a7b34d4c` 不是 HEAD 的祖先 —— 这是跨线移植，不是恢复

```
git merge-base --is-ancestor a7b34d4c HEAD  → 退出码 1
a7b34d4c 的父提交 = 6b3d87aa（preview 3.4.4 线）
```

它是**全仓唯一**含 `delivery-history` / `delivery-recovery` / `delivery-compaction` 接线的提交，属另一条架构线。三条硬证据：

1. 它调用 `retainedSection(events, 'dsh:auto-memory-pre', compactionSeq)` 传 **3 个参数**，当前 `lib/injection/request-scope.js:46` 只接受 **2 个** ⇒ 照抄会静默丢参。
2. 它的 `lib/injection/` 里**没有** `request-scope.js`，也没有任何 `delivery-*.js` ⇒ 快照当年就带 5 条悬空 import。
3. 它依赖 `ctx.get('agentLoop').stageAutoMemoryDelivery`，而 3.4.10 的 `lib/` 全域 `ctx.get(` **0 命中**、`stageAutoMemoryDelivery` 仅 1 处（在 `independent-delivery.js` 自身的函数定义）。

⇒ 三个模块的调用点**随 index.js 一起消失**，恢复需**按 12-03 日志重建**，不是补 import。

## 五、宿主契约探测结果（决定独立投递能否接线）

扫描宿主 `G:/dsh_desktop/resources/app.asar`（234 MB）原始字节：

| 符号 | 命中次数 | 含义 |
|---|---|---|
| `surfaceOp` | **608** | 宿主 session append 的表面操作契约**存在** |
| `createUserMessage` | **246** | 独立来源消息构造契约**存在** |
| `agentLoop` | 59 | 存在，但需确认是否经 `ctx.get` 暴露 |
| `stageAutoMemoryDelivery` | **0** | 插件侧专属，宿主不认识（正常） |
| `autoMemoryDelivery` | **0** | 同上 |

⇒ **`surfaceOp` + `createUserMessage` 两条关键契约在宿主侧存在**，独立投递的接线具备基础。但插件侧 `ctx.get(` 零命中，说明 `agentLoop` 服务的获取方式需另找（可能走 `inject = [...]` 声明，而非 `ctx.get`）。

## 六、分支分叉的真实规模（比「丢了几项」更严重）

```
preview 有、release 无（A）：3 个文件
  + lib/session-recall.js
  + lib/session-recall-queue.js
  + lib/subagent-gc.js
release 有、preview 无（D）：5 个文件
  - lib/degenerate-text.js
  - lib/injection/request-scope.js
  - lib/session-log.js
  - lib/subagent-compat.js
  - lib/upgrade-job-state.js
两边都有但内容不同（M）：29 个文件
提交量：preview 独有 651 个 / release 独有 263 个
```

⇒ 这不是「几项改动丢失」，而是**两条线已实质分叉**。`session-recall.js` 只是第一个被发现的。完整对账必须按**功能**逐项核（不能只看文件名，因为很多改动在 `M` 类同文件内部）。

## 七、本订正未覆盖 / 仍未知

- 只对账了 `lib/`，未查 `skins/` / `tools/` / `tests/` / `docs/`
- `M` 类 29 个文件**未逐行比对**内容，只知「不同」不知「差异是什么功能」
- 宿主 `agentLoop` 的暴露方式仍未确认（asar 命中 59 次但插件侧无 `ctx.get`）
- 未验证端到端：所有结论都基于静态取证，**未重启宿主、未做活进程验证**