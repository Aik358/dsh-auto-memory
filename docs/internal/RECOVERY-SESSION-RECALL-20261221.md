# RECOVERY · lib/session-recall.js（会话历史召回读取器）

> **报告日期**：2026-12-21 · **工作树**：`D:/dsh-auto-memory`（`release/3.4.10`，基线 HEAD `07f87d92`）
> **性质**：**取证 + 复原**。两模块已按 git blob 原样回填并实测；`lib/index.js` **未改**（接线归另一子代理）。
> **结论前置**：**不是情况 1（按契约重写），也不是情况 2（契约不足），更不是「被取代」。** 是情况 3 的变体：**文件从未丢失，只是不在当前分支谱系里**。复原不是重写，是 `git cat-file` 逐字节回填（blob 哈希与历史版本完全一致）。

## 一、结论（先看这一节）

| 项 | 结论 |
|---|---|
| 是否「已完全丢失」 | **否**。`27a80ad1` 起该文件在 `preview` 支线族中一直存活，全历史无删除记录 |
| 当前 HEAD 为何没有 | HEAD 在 `release/3.4.10` 线，与 `preview` 的 merge-base 是 `e951d9eb`（2026-09-30）。`27a80ad1`（2026-11-26）**不在 release 谱系**，所以文件不是被删，是**从未进过这条线** |
| 是否需要「按契约反推重写」 | **不需要**。原实现完整可取回，240 行原样 |
| 是否被别的东西取代 | **否**。它与 HEAD 现有的 `lexicalSessionScanFallback` 是**互补的两条路径**，不是同一功能的两次实现 |
| 本次动作 | 回填 `lib/session-recall.js`（240 行）+ 其硬依赖 `lib/session-recall-queue.js`（415 行），**均 byte-exact**，未改一行 |
| 复原可信度 | **100%**（`git hash-object` 结果 = 历史 blob id，逐字节相等，无一处需人工补写） |
| 接线状态 | **未接线**。HEAD 的 `lib/index.js` 仍走旧 `searchSessionHistory` 单体实现 |

## 二、取证链（可逐条复验）

### 2.1 文件存在于哪些 ref

```
a7b34d4c                                 => exists=True
27a80ad1                                 => exists=True
preview                                  => exists=True
rescue/preview-work-20261221             => exists=True
integration-issue-602606-final-20261214  => exists=True
HEAD (release/3.4.10, 07f87d92)          => exists=False
origin/preview                           => exists=False
```

### 2.2 五个 ref 的 blob 完全相同（内容只有一个版本，无漂移）

```
git rev-parse a7b34d4c:lib/session-recall.js                    -> 535e6ce5bc126048ea774f3baa2e5d86c89e432b
git rev-parse 27a80ad1:lib/session-recall.js                    -> 535e6ce5bc126048ea774f3baa2e5d86c89e432b
git rev-parse preview:lib/session-recall.js                     -> 535e6ce5bc126048ea774f3baa2e5d86c89e432b
git rev-parse rescue/preview-work-20261221:lib/session-recall.js -> 535e6ce5bc126048ea774f3baa2e5d86c89e432b
git rev-parse integration-issue-602606-final-20261214:lib/session-recall.js -> 535e6ce5bc126048ea774f3baa2e5d86c89e432b
```

### 2.3 谱系判定（解释「为什么 HEAD 没有」）

```
git merge-base --is-ancestor 27a80ad1 HEAD      -> False
git merge-base --is-ancestor 27a80ad1 preview   -> True
git merge-base --is-ancestor preview   HEAD     -> False
git merge-base --is-ancestor 27a80ad1 a7b34d4c  -> True
git merge-base --is-ancestor preview   a7b34d4c -> True
git log -1 (git merge-base HEAD preview)        -> e951d9eb 2026-09-30 fix(ui): inherit DSH settings colors
```

**这条链说明**：`27a80ad1` 在 11-26 提交了 `session-recall.js`；`a7b34d4c`（12-21 19:32 救生提交）是其祖先。而 HEAD 所在 `release/3.4.10` 线自 09-30 之后**从未合入 preview 的这段**，所以 HEAD 里本来就没有这个文件——不是被人删掉，是**没跟过来**。

### 2.4 全历史里对该路径的增删记录

```
git log --all --oneline --diff-filter=A -- lib/session-recall.js
  27a80ad1 fix(memory): integrate session recall and distillation recovery
git log --all --oneline --diff-filter=D -- lib/session-recall.js
  （空 —— 全历史没有任何删除该文件的提交）
```

**关键**：`--diff-filter=D` 为空，直接证伪「被删除/覆盖丢失」的假设。`docs/internal/LOSS-RECONCILIATION-20261221.md` 第 38 行写的「磁盘无此文件，未跟踪」只对 HEAD 工作树成立，对 git 全历史不成立。

### 2.5 本次回填的字节级证据

| 文件 | 字节 | 行 | 行尾 | sha256 | blob id | 与 a7b34d4c 的 blob 一致 |
|---|---|---|---|---|---|---|
| `lib/session-recall.js` | 12,759 | 240 | **纯 LF**（CRLF=0） | `A2AE88A2…1D5A` | `535e6ce5…e432b` | **是** |
| `lib/session-recall-queue.js` | 15,105 | 415 | **纯 LF**（CRLF=0） | `E9498D3B…EB85` | `04e9e877…e7cb` | **是** |

回填命令（无任何编辑环节，`git cat-file blob` 直出）：

```powershell
git cat-file blob 535e6ce5bc126048ea774f3baa2e5d86c89e432b > lib/session-recall.js
git cat-file blob 04e9e877c05f2b6fb847af918846f2381a20e7cb > lib/session-recall-queue.js
# 复核：git hash-object lib/session-recall.js 应当且确实返回 535e6ce5bc126048ea774f3baa2e5d86c89e432b
```

## 三、真实契约（读自原实现，非反推）

### 3.1 导出表

| 导出 | 形态 | 说明 |
|---|---|---|
| `SessionRecallReader` | `class` | 惰性单例读取器，构造参数 `{ getService, getLiveSession = null, onFault, queueOptions }` |
| `describeSessionRecall(result)` | `function` | **契约表里没有的第 4 个导出**，把 `status` 翻成中文诊断句 |
| `historyRecallLines(result, caller, limit)` | `function` | 返回 **`string[]`**，并用 `Object.assign` 把 **`.diagnostic`** 挂在数组上 |
| `bindRecallResponseCancellation(req, res)` | `function` | 返回 **`{ signal, release() }`**，`signal` 是 `AbortSignal` |

**这里推翻了任务书里两处猜测**：
1. `historyRecallLines` 的返回值**既是数组又带 `.diagnostic` 属性**（`Object.assign(lines, { diagnostic })`，第 99 行）。这正是 HEAD `lib/index.js:15671` 已经在消费的形态（`sessionLines.diagnostic`）——**证明 HEAD 的调用方与这份实现同源**，不是又一个需要新建的接口。
2. `historyRecallLines` 实际是**三参** `(result, caller, limit)`；任务书里只见到单参调用（`historyRecallLines({ status: 'cancelled' })`），因为两个错误路径不需要 hit 格式化。

### 3.2 它不是「自己读 jsonl.zstd 的读取器」——这是最重要的一处纠正

任务书把它描述为「插件自己读 `session-*.jsonl(.zstd)`，第三条路径」。**原实现里没有任何 `fs` / `readFile` / `readdir` / `zstd` / `jsonl` 字样**（已 grep 验证，0 命中）。真实职责是：

> **插件侧的宿主调用编排层**：不自己读文件，而是把宿主 `sessionQuery` 服务（`searchSessions` / `filterSessions` / `filterEvents`）包装成「可取消、可排队、可熔断、工作区授权受控」的一次检索。

具体三层：

| 层 | 承担 | 关键位置 |
|---|---|---|
| 授权层 | 只认 `caller.id` + `caller.cwd`；`getLiveSession` 在调用前后各校验一次，防「检索途中被撤权后仍归还结果」 | 第 193–203、201–203 行 |
| 降级层 | `SESSION_QUERY_SEARCH_DISABLED` 时**不直接失败**，改走宿主 `filterSessions` + `filterEvents` 的可见消息投影做词法扫描（最近 8 会话 × 前 160 条） | 第 102–139 行 `lexicalFromHost` |
| 队列层 | `SessionRecallQueue`：同一 key 合并订阅、FIFO、队列/执行双超时、熔断与半开恢复、`committedSearchVersion` 一致性协商 | `session-recall-queue.js`（415 行） |

**语义脱敏也在这一层**：`cleanSnippet()` 把 `\u0000-\u001f` 与 `\u007f` 全部替换为空格、`trim` 后截 300 字符（第 27–29 行）；`protectedCode()` 用白名单正则 `^(?:SESSION_QUERY_|SQLITE_)[A-Z0-9_]{1,56}$` 过滤错误码，**非白名单码一律置空**，避免内部路径/消息泄漏到用户可见诊断（第 44–47 行）。

### 3.3 「读 jsonl」这项工作在 HEAD 里由谁做

HEAD 的 `lexicalSessionScanFallback`（`lib/index.js:6557`）**才是**那次「插件直读会话文件」的实现——它按 mtime 扫最多 80 个会话、头帧解码上限 160 帧/4MB、>16MB 跳过，注释里明写「复用 `decodeZstdFramesHead`」。所以三条「历史会话检索」路径的真实分工是：

| 路径 | 位置 | 是否自己读文件 | 当前状态 |
|---|---|---|---|
| 宿主 FTS | `sessions.searchSessions()` | 否 | 本机长期 `SESSION_QUERY_PERSISTENCE_FAILED` |
| 插件词法扫描 | `lib/index.js:6557` `lexicalSessionScanFallback` | **是**（jsonl/zstd） | 生效中，覆盖率受限（80 会话 × 160 帧） |
| 会话召回编排层 | `lib/session-recall.js`（本次复原） | **否** | 复原完成，**未接线** |

⇒ 复原这个模块**不会**新增第三条「读文件」路径；它的价值是给宿主那条链加上取消/排队/熔断/授权四道护栏。这一点必须写进接线决策，否则会误判收益。

## 四、实测（探针为本次新写，非套件通过率引用）

### 4.1 自写探针 · 12/12 PASS

探针 `C:/Users/JH Z/AppData/Local/Temp/probe-session-recall.mjs`，真 import、真构造、真调用：

```
✔ exports exist with expected arity
✔ describeSessionRecall covers statuses
✔ historyRecallLines returns array carrying .diagnostic
✔ historyRecallLines formats authorized hits only
✔ reader: unavailable / denied / cancelled states
✔ reader: live session verification and allowStoredCaller
✔ reader: happy path formatting and limit clamp
✔ reader: service swap rebuilds queue; fault sink receives typed codes
✔ reader: SESSION_QUERY_SEARCH_DISABLED falls back to host visible-message scan
✔ reader: unauthorized host codes surface as denied, not request-failed
✔ bindRecallResponseCancellation: signal, abort on close, release
✔ bindRecallResponseCancellation survives partial req/res objects
ℹ tests 12 · pass 12 · fail 0
```

覆盖到的**形状断言**（任务书点名要的）：

- `historyRecallLines` 返回 `Array.isArray === true` 且 `.diagnostic` 为 string；`status:'cancelled'` 时长度 0 且诊断含「取消」
- 命中行格式：`· [YYYY-MM-DD] <cwd>\n  <snippet>`；无 `createdAt` 时日期位为 `?`（实测 `· [?] D:/ws-a`）
- **越权过滤真的生效**：`surface:'shadowed'`、跨 cwd、`type:'assistant/reasoning'`、caller 自己那一条，**全部不进结果**（给 6 条只出 2 条）
- limit 生效（给 1 只出 1）；`status:'hit'` 但过滤后为空时，诊断句改写成「尚无符合当前可见性和工作区范围的结果」，**不谎报成功**
- `bindRecallResponseCancellation` 在 `res.writableFinished === true` 后收到 `close` **不** abort（避免把已完成的投递标成取消）

### 4.2 真 HTTP 取消探针 · 1/1 PASS

`probe-http-cancel.mjs` 起真 `http.createServer` + `fetch`，验证跨真实 socket 的行为：

```
✔ real http: client abort flips signal; normal finish does not
   (1) 客户端 abort 中途取消 -> 服务端 signal.aborted === true
   (2) 正常完成          -> signal.aborted === false
```

### 4.3 上游原套件 · 16/16 PASS（`SessionRecallQueue`）

`27a80ad1:tests/smoke/smoke-test-session-recall-queue.mjs` 原样运行（仅把相对 import 改成 `file://` 绝对路径，断言零改动）：

```
✔ real import handles absent service, legacy options and ready or partial committed pages
✔ sync throws and async rejects preserve only allowlisted error metadata
✔ FIFO coalesces exact keys, preserves order and never caches outcomes
✔ queue and subscriber limits reserve independent bounded capacity
✔ authorization is per subscriber before dispatch and before a shared page is returned
✔ cancel before dispatch and remove an all-denied queued job
✔ queue wait does not consume the execution budget
✔ one execution timeout retains its lease, and a late permanent rejection stays local to the expired call
✔ legacy blockage requires an expired valid distinct waiter and the same lease past drain
✔ a repeated key or revoked waiter cannot witness a legacy blockage
✔ a waiter previously blocked by another lease cannot confirm that the entire wait was blocked by this lease
✔ last subscriber cancellation aborts the host and can establish blockage only with an independent waiter
✔ permanent typed errors trip once, and a failed half-open retains the original incident
✔ committed refresh progress is not terminal evidence, and exact health metadata is
✔ disposal during delivery authorization cancels all remaining subscribers
✔ dispose settles subscribers, removes timers and ignores late results from the old generation
ℹ tests 16 · pass 16 · fail 0
```

### 4.4 `breaker-open` 文案绑定实测 · 1/1 PASS

`probe-incident.mjs` 验证诊断文案里的版本号/阶段/码/耗时是真从环境读的，不是硬编码：

```
describeSessionRecall({ status: 'breaker-open',
                       fault: { stage: 'execution', code: 'SQLITE_CORRUPT', elapsedMs: 12500 } })
-> 已熔断…插件版本 3.4.10，平台 win32，阶段 execution，错误码 SQLITE_CORRUPT，耗时 >=10s
   …github.com/Aik358/dsh-auto-memory/issues/new/choose
断言：含「已熔断」「插件版本 3.4.10」「阶段 execution」「错误码 SQLITE_CORRUPT」「耗时 >=10s」，
      且**不含** private / undefined / NaN
```

**累计 30/30 PASS**（12 + 1 + 16 + 1）。

### 4.5 未通过 / 未能验证的部分（诚实边界）

| 项 | 状态 | 原因 |
|---|---|---|
| `tests/smoke/smoke-test-session-recall-entrypoints.mjs`（6 个端到端用例） | **未跑通，45s 超时挂死** | 该套件依赖 `startRecallHost(root, config, { services, onHttpRequest })` 与 `host.invokeTool()`，这两个能力是 `27a80ad1` 同步改 `tests/lib/pr420-host.mjs` 才有的；HEAD 版本没有，且该文件与 HEAD 的 `apply()` 契约不一致（HEAD `apply` 不接受 `services` 注入）。**既不能把超时当失败，也不能当通过** |
| 端到端 `memory_recall(scope='sessions')` 真实链路 | **未验证** | 前提是 `lib/index.js` 接线（另一子代理），当前 HEAD 仍走旧单体路径 |
| 在运行树 `D:/dam-release-3.4.10` 上的行为 | **未验证** | 该树只读，且本次禁止重启 DSH |

> 附：跑 4.5 那次超时留下 2 个 node 进程（PID 19332 / 69996），已 `Stop-Process -Force` 清理；未触碰任何 DSH 进程。

## 五、接线清单（给 `lib/index.js` 的负责人）

**我没有改 `lib/index.js`**（当前它的 `M` 状态是另一子代理的 delivery 接线，36 行新增，与本任务无关）。要接线需动 **4 个位置**，全部有 HEAD 行号：

### 5.1 导入（HEAD `lib/index.js:439` 之后）

```js
import { bindRecallResponseCancellation, historyRecallLines, SessionRecallReader } from './session-recall.js'
```

### 5.2 替换 `searchSessionHistory`（HEAD `6419–6545`，整体替换方法体）

a7b34d4c 的原版（12 行，可直接照抄）：

```js
async searchSessionHistory(query, limit, agent, signal, allowStoredCaller = false) {
  if (this._disposed) return historyRecallLines({ status: 'cancelled' })
  this._sessionRecallReader ??= new SessionRecallReader({
    getService: () => this._ctxRef?.get('sessionQuery') ?? undefined,
    getLiveSession: typeof this._sessionsSvc?.get === 'function' ? id => this._sessionsSvc.get(id) : null,
    onFault: fault => this._degradeSink?.record('session-search', 'type=Error; code=' + fault.code + '; stage=' + fault.stage),
  })
  try {
    return await this._sessionRecallReader.search(query, limit, { agent, signal, allowStoredCaller })
  } catch (error) {
    recordDiagnosticErrorPre(this._degradeSink, 'session-recall-handler', error)
    return historyRecallLines({ status: 'request-failed' })
  }
}
```

⚠️ **签名从 2 参变 4 参**，两个调用点必须同步改：

| HEAD 行 | 现状 | 需改为 |
|---|---|---|
| `15238` | `this.searchSessionHistory(query, limit)` | `this.searchSessionHistory(query, limit, agent, opts?.signal)` |
| `15667` | `this.searchSessionHistory(query, Math.min(limit, 10))` | `this.searchSessionHistory(query, Math.min(limit, 10), agent, opts?.signal, opts?.allowStoredHistoryCaller === true)` |

⚠️ `_ctxRef` / `_sessionsSvc` / `_degradeSink` / `recordDiagnosticErrorPre` 在 HEAD 均存在（分别 31 / 2 / 34 / 13 处），无需新增字段。

### 5.3 dispose（HEAD `22502` 前一行，`_shadowHost` 之前）

```js
try { engine._sessionRecallReader?.dispose() } catch (_) {}
```

a7b34d4c 的原版是裸调用 `engine._sessionRecallReader?.dispose()`（无 try），建议加 try 包裹与周围风格一致。

### 5.4 HTTP 取消（HEAD `29842` 附近，`engine.recall(...)` 前后）

```js
const cancellation = bindRecallResponseCancellation(req, res)
try {
  const result = await engine.recall(body.query, body.limit, agent, scope, { format: _fmt, hits, signal: cancellation.signal, allowStoredHistoryCaller: !liveAgent })
  if (!res.destroyed) writeJson(res, 200, { result, hits })
} finally {
  cancellation.release()
}
```

⚠️ 这一处有三个连带前提，**不是纯替换**：
1. HEAD `recall(query, limit, agent, scope, opts)`（`14920`）当前**完全没读 `opts.signal`**（grep 0 命中）——不加透传，取消令牌传进去也没人用
2. HEAD 的 `recall` 也**没有** `allowStoredHistoryCaller` 这个概念（grep 0 命中）
3. HEAD `29827` 的 agent 是 `engine.agentForSessionId(sid) || {session:{id:sid, header:{cwd: p.ws}}}`，a7 版本用 `liveAgent` 变量区分「活会话」与「冷回退」，需一并引入

⇒ **建议把 5.2 与 5.4 拆成两个独立提交**：5.2 + 5.3 可安全照抄（HEAD 侧符号齐全），5.4 的收益依赖上述 1–3 三处改造，风险显著更高。

### 5.5 接线后的行为变化（预期，未实测）

| 场景 | 现状 HEAD | 接线后 |
|---|---|---|
| 宿主 `searchSessions` 抛 `SESSION_QUERY_SEARCH_DISABLED` | 熔断 10 分钟 + 每次重付等待 | **直接转宿主可见消息词法扫描**（不熔断这条预期态） |
| 并发相同查询 | 各自独立打宿主 | 同 key 合并订阅，只打一次 |
| 客户端断开 | 无取消，检索跑完白费 | 客户端 abort → 宿主 signal abort → 队列 interrupt |
| 主机持续返回错误 | 每次 recall 重付 ~8s | 熔断器 + 半开探活 + 一次性 incident 文案 |
| 用户可见错误文案 | 原始码或笼统失败 | 白名单码，非白名单置空 |

## 六、`docs/internal/LOSS-RECONCILIATION-20261221.md` 需更正的一行

该报告第 81 行给 `session-recall.js` 的复现概率是 **≈40%**，理由「文件不存在，只在 import 行见过」。**实测该评估偏低且定性有误**：

| 项 | 该报告的判断 | 实测 |
|---|---|---|
| 文件状态 | 不存在 | **git 对象中存在，byte-exact 可取回** |
| 复现方式 | 按 import 签名反推 | **无需反推，`git cat-file` 直出** |
| 概率 | ≈40% | **100%**（内容零猜测） |

建议把该行改为：「**已在 `27a80ad1` 取回原件（240 行，blob `535e6ce5`），无需重建；缺的只是 HEAD 侧接线与 `session-recall-queue.js` 一并回填**」。同处「`docs/` 里 `handleSessionRemoved` 有 2 处提及可参考」与本文件无关，可删。

另需注意：该报告第 5 节表格把前 5 项都判为「模块在、接线丢」，第 6 项判为「文件不存在」——**第 6 项实际与第 1–5 项同类**，都是「模块在（git 里）、接线丢」，只是它的模块此前没被发现在 git 里。

## 七、本次改动清单

```
新增  lib/session-recall.js         12,759 B  240 行  纯 LF  sha256 A2AE88A2…1D5A
新增  lib/session-recall-queue.js   15,105 B  415 行  纯 LF  sha256 E9498D3B…EB85
新增  docs/internal/RECOVERY-SESSION-RECALL-20261221.md（本报告）
未改  lib/index.js（其 M 状态属另一子代理的 delivery 接线）
未改  lib/client.js、skins/iter5/*
未改  D:/dam-release-3.4.10（只读，全程未写）
```

两模块在 `git status` 中为 `??`（untracked）——**未提交**。按纪律不当轮替他人提交，是否 `git add` 由主控决定。

## 八、一句话交接

> 这不是「丢失后的猜测重写」，而是「**从 git 对象逐字节取回**」。`session-recall.js` + `session-recall-queue.js` 已就位且 30 项探针/套件断言全通过；缺的只有 HEAD `lib/index.js` 的 4 处接线，其中 3 处（导入 / 方法替换 / dispose）可安全照抄，第 4 处（HTTP 取消）需先补 `recall` 的 `opts.signal` 透传与 `allowStoredHistoryCaller` 语义。

## 九、复验命令（任何人可重跑）

```powershell
cd D:/dsh-auto-memory

# 1. 证明原件在 git 里、且与回填一致
git cat-file -e 27a80ad1:lib/session-recall.js && echo "exists in history"
git hash-object lib/session-recall.js   # 应为 535e6ce5bc126048ea774f3baa2e5d86c89e432b
git hash-object lib/session-recall-queue.js # 应为 04e9e877c05f2b6fb847af918846f2381a20e7cb

# 2. 证明全历史无删除
git log --all --oneline --diff-filter=D -- lib/session-recall.js   # 应为空

# 3. 重跑本报告的探针（30 项）
node --test "C:/Users/JH Z/AppData/Local/Temp/probe-session-recall.mjs"
node --test "C:/Users/JH Z/AppData/Local/Temp/probe-http-cancel.mjs"
node --test "C:/Users/JH Z/AppData/Local/Temp/probe-incident.mjs"
node --test "C:/Users/JH Z/AppData/Local/Temp/run-queue-test.mjs"
```

