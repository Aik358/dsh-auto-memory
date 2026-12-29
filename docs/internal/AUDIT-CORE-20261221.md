# AUDIT-CORE-20261221 · preview vs release/3.4.10 —— 核心引擎与记忆投递子系统功能差异审计

> 只读审计。基线：`release/3.4.10` = `4059aaff`（审计开始时的工作树 HEAD 为 `07f87d92`/之后 `6b6bb9aa`，脚本统一对 `4059aaff` 与 `preview` 取 diff）、`preview` = `6b3d87aa`。
> 全程使用 `git diff --ignore-cr-at-eol`（release 侧纯 LF / preview 侧 CRLF）；不带该参数会得到约 6 万行假差异。

## 0. 基线与方法

```
git -C D:/dsh-auto-memory diff --numstat --ignore-cr-at-eol 4059aaff preview -- \
  lib/index.js lib/injection/request-scope.js lib/injection/unit-delivery.js \
  lib/injection/render-rules.js lib/recall-fusion.js lib/session-log.js \
  lib/session-recall.js lib/session-recall-queue.js
```

实测结果（本次亲自复算，与任务书的行数口径一致，但方向必须按 numstat 读）：

| 文件 | +（preview 侧新增） | −（release 侧独有） |
|---|---|---|
| `lib/index.js` | 1,655 | 2,443 |
| `lib/injection/render-rules.js` | 10 | 43 |
| `lib/injection/request-scope.js` | 0 | 65（整文件删除） |
| `lib/injection/unit-delivery.js` | 2 | 17 |
| `lib/recall-fusion.js` | 2 | 24 |
| `lib/session-log.js` | 0 | 105（整文件删除） |
| `lib/session-recall.js` | 240 | 0（整文件新增） |
| `lib/session-recall-queue.js` | 415 | 0（整文件新增） |

⚠️ **先纠正任务书里一处会误导判断的符号约定**：任务表把 `request-scope.js` 记作「−65（release 独有）」，`session-recall.js` 记作「+240（preview 独有）」——这两个符号是对的；但 `index.js` 的「4098 行变化」是 `1655+2443` 的**总变动量**，不是净增。**preview 的 `index.js` 比 release 少 772 行**（`29967` vs `30739`，`git show <rev>:lib/index.js | Measure-Object -Line`）。所以「preview 有而 release 没有」只能靠逐符号取证，不能靠行数。

关键历史事实（用 `git log --diff-filter=A -- lib/...` 与 `merge-base --is-ancestor` 取）：

- `merge-base 4059aaff preview` = `e951d9eb`（2026-09-30）。
- `lib/injection/request-scope.js` 由 `d062d702`（2026-11-25, v3.4.5）引入，**不是** merge-base 已有：`d062d702` 是 `4059aaff` 的祖先、**不是** `preview` 的祖先。
- `lib/session-log.js` 由 `d72372b3`（2026-12-13, `v3.4.10: port #602-#606 patch fixes onto public 3.4.9 baseline`）引入，release 线独有。
- `lib/session-recall.js` / `lib/session-recall-queue.js` 由 `27a80ad1`（2026-11-26, `fix(memory): integrate session recall and distillation recovery`）引入，preview 线独有；`subagent-gc.js` 更早（`2e8d112a` 2026-09-08）。

## 1. `session-log.js`（release）vs `session-recall.js` + `session-recall-queue.js`（preview）：**不是同一功能，是两条完全不同的能力**

### 1.1 职责取证

```
git -C D:/dsh-auto-memory show 4059aaff:lib/session-log.js | Select-String '^export'
git -C D:/dsh-auto-memory show preview:lib/session-recall.js | Select-String '^export'
git -C D:/dsh-auto-memory show preview:lib/session-recall-queue.js | Select-String '^export'
```

`release:lib/session-log.js`（105 行，4 个导出，全部是**纯解码**）：

- `scanZstdFrames(buf)` — 多帧 zstd 帧边界扫描（`lib/session-log.js:35`）
- `decodeZstdFrames(buf)` — 全量解压（`:48`）
- `decodeZstdFramesHead(buf, maxFrames, maxBytes, observation)` — 只解头部，避开 Node22 巨文件 zstd 崩溃（`:61`）
- `parseSessionHead(text)` — 取 `session` header 与 `subagent/descriptor`（`:89`）

`preview:lib/session-recall.js`（240 行）是**宿主会话检索的编排层**：`describeSessionRecall`、`historyRecallLines`、`SessionRecallReader`（`:177`）、`bindRecallResponseCancellation`（`:226`）；它内部调 `service.searchSessions/filterSessions/filterEvents`，并做工作区授权、FIFO、熔断、取消。`preview:lib/session-recall-queue.js`（415 行）是它的**串行队列+熔断器**（`SessionRecallQueue`，`:90`）。

**两者没有替代关系**：`session-recall*.js` 不导出任何 zstd 解码函数，`session-log.js` 不导出任何检索编排 API。

### 1.2 「谁在为 zstd 解码提供实现」——真正的替代关系在别处

preview 侧的 zstd 解码函数被放在 `lib/subagent-gc.js` 里（同名同职责）：

```
git -C D:/dsh-auto-memory show preview:lib/subagent-gc.js | Select-String '^export function (scanZstdFrames|decodeZstdFrames|decodeZstdFramesHead|parseSessionHead)'
```

- `preview:lib/subagent-gc.js:69` `scanZstdFrames`
- `preview:lib/subagent-gc.js:86` `decodeZstdFrames`
- `preview:lib/subagent-gc.js:108` `decodeZstdFramesHead`
- `preview:lib/subagent-gc.js:141` `parseSessionHead`

函数级归一化比对（去掉空行/注释/变量名差异后逐函数比）：`scanZstdFrames` 两侧 11 行**完全一致**；`decodeZstdFrames` 只有 catch 变量名差异；`decodeZstdFramesHead` 只有 catch 变量名差异（`error` vs `e`）；`parseSessionHead` 只有循环变量名与注释差异（`ln`/`ev` vs `line`/`event`）。可复算命令：

```powershell
# 见 C:/Users/JH Z/AppData/Local/Temp/dam-audit/fncmp.ps1 （本次实测输出：diff=0 / 2 / 4 / 14，全部是命名与注释）
```

**结论**：`session-log.js`（release）与 `subagent-gc.js`（preview，565 行）里的 zstd 解码部分是**同一功能的两次落位**，preview 把它并进了 `subagent-gc.js` 并额外包了子代理回收逻辑。`subagent-gc.js` 是 preview 独有文件（`2e8d112a` 2026-09-08 引入，早于 merge-base，但 release 线在 3.4.x 重构中把它换成了 `session-log.js` + `subagent-compat.js` 两文件）。

### 1.3 **release 侧是否因此丢失了会话读取能力？——是，但不是因为 `session-log.js` 消失**

这是本次审计最关键的一条，必须分开看：

1. **`session-log.js` 本身并没有被删**：release 侧 `lib/session-log.js` 在 `4059aaff` 存在，`lib/index.js:181` 有 `import { decodeZstdFramesHead } from './session-log.js'`。（preview 侧没有这个文件，`cat-file -e preview:lib/session-log.js` 返回「PREVIEW has NO session-log.js」——这是任务书里「release 独有」的正确来源。）
2. **preview 侧也没有丢掉解码能力**：能力在 `subagent-gc.js` 里，名字相同的四个函数逐函数比对等价（见 1.2）。
3. **真正被丢失的是「第三路径」——插件直读会话文件做历史检索**：
   - preview `lib/index.js:6266` 的 `searchSessionHistory(query, limit, agent, signal, allowStoredCaller)` 走 `SessionRecallReader` → 宿主 `searchSessions`，**没有**任何直接扫描 `~/.dsh/sessions` 的兜底。`git grep -n 'lexicalSessionScanFallback' preview -- lib/` 返回空。
   - release `lib/index.js:6419` 的 `searchSessionHistory(query, limit = 8)` 内含 `lexicalSessionScanFallback`（`:6549`）：宿主失败后**直接读 `~/.dsh/sessions` 的 `session*.jsonl(.zstd)` 文件**、用 `decodeZstdFramesHead` 解头部、按词法匹配（`:6637` 调用 `decodeZstdFramesHead(buf, DECODE_MAX_FRAMES, DECODE_MAX_BYTES, observation)`）。
   - 也就是说 **release 有「插件内词法兜底（直读磁盘）」这一路，preview 没有**；preview 只有「宿主 FTS」+ 队列/熔断，没有磁盘直读兜底。

**严重度：高。** 当宿主 `sessionQuery` 不可用或索引不可用时（本机实测 `SESSION_QUERY_PERSISTENCE_FAILED`），release 仍能通过词法兜底拿到结果；preview 只能返回 `unavailable`/`request-failed` 诊断。这一条直接反驳「preview 有历史会话召回功能」作为**更强**能力的说法——preview 的召回完全依赖宿主，宿主坏掉就整路失效。

**无法判定**：preview 的 `SessionRecallReader` 是否在别处（如 `lib/session-archive.js`）另有磁盘兜底。本次只在 `lib/` 范围内 grep 了 `lexicalSessionScanFallback` / `dshHome(), 'sessions'` / `searchSessions(` 三组符号，未发现 preview 有等价兜底；如需绝对结论，需要 grep `tests/` 与 `lib/client.js` 的全部调用链。

## 2. `injection/request-scope.js`（release 独有 65 行）：在 preview 里**被两个不同的东西各替代了一半，且第二半确实残缺**

### 2.1 release 侧该文件的四个导出与调用点

```
git -C D:/dsh-auto-memory show 4059aaff:lib/injection/request-scope.js | Select-String '^export function'
git -C D:/dsh-auto-memory grep -n 'deliveryRequestScope|claimedHuman|isUserInput|retainedSection' 4059aaff -- lib/index.js
```

| 导出 | 定义 | release 调用点 |
|---|---|---|
| `isUserInput(message)` | `:2` | `lib/index.js:24632`（pre-step 判真人消息） |
| `deliveryRequestScope(events)` | `:14` | `lib/index.js:11487`（`humanTurnSeqPre`）、`:11492`（`requestIdPre`）、`:11497`（`humanRequestObservedPre`）、`:24851`（注入钩子里的 `_scopePre`） |
| `claimedHuman(scope, claim)` | `:38` | `lib/index.js:24918` |
| `retainedSection(events, name)` | `:46` | `lib/index.js:24858`、`:25933` |

### 2.2 前半（请求身份 + 真人判定）：preview **有等价实现，但语义不同**

preview 把 `deliveryRequestScope` 的三个用途各自内联成独立方法（`git -C ... show preview:lib/index.js`）：

- `requestIdPre(agent)`（`preview:lib/index.js:11085`）：从尾部找 `step/end` 的 seq，返回 `'e:<seq>'`；找不到再找 `turn/start` 返回 `'t:<seq>'`，最后 `'t:-1'`。release 版本是 `deliveryRequestScope(...).key`，其 key 形态是 `'e:'/'t:'/'closed:'/'s:'` 四种（`request-scope.js:26-41`）。**preview 少了 `'closed:'`（turn/end）与 `'s:'`（step/start）两种前缀**。
- `humanTurnSeqPre(agent)`（`preview:lib/index.js:11034`）：在**当前 turn 内**（回退 400 条）向前扫 `user/message`，命中 `source.kind` 为 `user` 或缺失即返回该事件 seq；否则 `null`。release 版本是 `deliveryRequestScope(...).humanSeq`，其边界判定依赖 `step/end`/`turn/start`/`turn/end` 三类事件（`request-scope.js:23-30`），并且 `turn/end` 时显式把 `humanSeq` 置 null。**preview 版本没有 turn/end 的 null 语义**。
- `humanTurnObservedPre(agent)`（`preview:lib/index.js:11116`）：同样扫当前 turn 内的 `user/message`，返回布尔。release 版本是 `humanRequestObservedPre` = `claimedHuman(deliveryRequestScope(...), _deliveryClaimPre)`（`4059aaff:lib/index.js:11496-11498`）。

**语义差异是关键**：release 的 `claimedHuman` 会把 `_deliveryClaimPre`（pre-step 钩子写入的 `{key, position, human}`，`4059aaff:lib/index.js:24633`）与 scope 的 **phase / position / key** 三方比对，只在「同一请求边界、同一 (turn,step) 位置」时才认 claim；preview 完全没有 claim 对象：`_deliveryClaimPre` 在 preview 的 `lib/index.js` 里**零命中**（`git grep -n '_deliveryClaimPre' preview -- lib/` 返回空），preview 改用 `_humanPending`（布尔）+ `_humanConsumedKey`（请求键）两件套（`preview:lib/index.js:23786` / `24523` / `24828` / `24931`）。

判定：**preview 的请求身份与真人判定是「重写简化版」，不是等价实现**。release 的 claim 机制能区分「本请求第①帧提出的 claim」与「第②帧投影时的 scope」，preview 靠请求键 `_rqK` + 布尔标记近似，且缺 `turn/end` / `step/start` 两种边界键。**这一条是本子系统最实质的行为差异**，严重度中—高（影响「真人轮必得完整版」的判定精确度，但不至于完全失效）。

### 2.3 后半（`retainedSection` + proposal 帧短路）：preview **确实残缺**

release 的注入钩子开头有一段 preview 完全没有的逻辑（`git diff --ignore-cr-at-eol 4059aaff preview -- lib/index.js`，hunk `@@ -24836,10 +23991,7 @@` 与 `@@ -24847,28 +23999,9 @@`）：

```js
// release:lib/index.js:24851-24859
const _requestEventsPre = sessionEventsOf(agent.session)
const _scopePre = deliveryRequestScope(_requestEventsPre)
if (context.toolSet !== undefined || (_scopePre.phase === 'proposal' && !_scopePre.human)) {
  if (st._compactSeqSeenPre === undefined) {
    st._compactSeqSeenPre = Number(scanPressureSignalsPre(_requestEventsPre).compactionSeq) || 0
  }
  return retainedSection(_requestEventsPre, 'dsh:auto-memory-pre')
}
```

preview 同名位置只剩（`preview:lib/index.js:23975-24005` 起）：`const rejected = ...`，没有 `_requestEventsPre` / `_scopePre` / `retainedSection`。`git grep -nE 'retainedSection|deliveryRequestScope|claimedHuman|isUserInput' preview -- lib/` 返回空。

这段逻辑解决的是**宿主「第①帧 propose / 第②帧投影」双调用**问题：宿主的 `systemPrompt.context().text()` 在每个 step 里被调用两次（①`preStep` 的 assemble 结果被结构性丢弃，②`step()` 的 `refreshContext` 才进模型）。release 用一个廉价短路在①帧**返回上次已准入的原文**（`retainedSection`），从而：①不花 token 重新渲染、②不引入主段变化（宿主的 `project()` 只在 `retained.text === snapshot` 时不追加）、③历史压缩后能正确失效（`compaction/summary` → 返回 `''`）。

preview 没有这个短路。preview 的应对方式是**「幂等定稿」**：`finalizePre`（`preview:lib/index.js:24322`）把任何档位的输出写入 `_reqTextKeyPre`/`_reqTextPre`，后续帧同键原样复读（`preview:lib/index.js:24545-24549`）。**两者不等价**：

- release 的短路在**①帧**返回「上一份已准入文本」，preview 的复读只在**同请求已经有定稿**之后才生效；①帧之前没有任何定稿 ⇒ preview 的①帧仍然要完整走一遍渲染（含 `renderSlimSnapshotPre` / `renderMemoryStatic`），release 直接返回缓存文本。
- `retainedSection` 对历史压缩的处理（`compaction/summary` ⇒ `''`、`surfaceOp:'replace'` ⇒ 失效）在 preview 完全没有对应物（preview 只有 `scanPressureSignalsPre(...).compactionSeq` 档位判定，见 `preview:lib/index.js:24186-24194`）。

**严重度：中—高。** 功能上不影响「记忆是否被注入」，但影响①帧的开销与①帧对「已准入文本」的复用；release 独有的 `retainedSection` 属于「注入预算/开销」性质的修复。**这一条写「preview 侧某功能残缺」是成立的。**

## 3. `index.js` 的 4098 行差异：按功能归类

先把 253 个 hunk 按「release 侧行号区间 → 所属函数」聚类（脚本见 `C:/Users/JH Z/AppData/Local/Temp/dam-audit/owners.ps1`，输出 `hunk-owners.tsv`），再按主题分段。下面每段的 `+/-` 是该段内所有 hunk 的**行数合计**（不是净增）。

| 段 | 主题 | release 行区间 | +（preview 有） | −（release 有） |
|---|---|---|---|---|
| A | 导入/常量/默认配置（超时、子代理 GC 开关、水线建议带） | 117–1177 | 14 | 51 |
| B | 会话/日志/转录折叠/升级证据 | 2361–3059 | 20 | 101 |
| C | 调度账本/配置写入/工作区回退 | 3437–5097 | 17 | 17 |
| D | 白板写入 + 回执提交守卫（`derivedFinalization`） | 5409–5741 | 5 | 43 |
| E | 会话历史检索（`searchSessionHistory` + 词法兜底） | 6415–6741 | 50 | 313 |
| F | 水位/自动接续/刷新仪式/接续携带 | 6838–9000 | 250 | 275 |
| G | 面板/日志尾/事件状态 | 9351–11500 | 143 | 53 |
| H | 请求身份/真人判定（`turnBoundaryKeyPre` 区域） | 11482–11553 | 24 | 73 |
| I | 整理作业（upgrade-state/job/取消/基线应用） | 11554–13100 | 244 | 446 |
| J | 注入渲染（分档/节流/保真） | 13144–14750 | 22 | 28 |
| K | 检索 `recall` 主体 | 14912–16000 | 33 | 106 |
| L | 诊断 `debugInfo` | 16619–17200 | 44 | 24 |
| M | 工作台/路由/子代理 | 17300–19700 | 297 | 389 |
| N | 归档/整合/维护 | 19753–20700 | 155 | 187 |
| O | 尾部 surface/探针预算 | 22400–24450 | 23 | 96 |
| P | `context` 注入钩子（`disposeContext`） | 24700–26100 | 182 | 110 |
| Q | 工具定义 | 26149–27500 | 20 | 39 |
| R | 路由/设置/心跳 | 28333–31330 | 102 | 86 |

> 说明：这是按 253 个 hunk 的 release 行号区间粗聚类的**规模分布**，用于定位「哪段值得细看」；单行归属以 `hunk-owners.tsv` 为准。合计 `+1655/−2443`，与 numstat 一致。

### 3.1 **release 有而 preview 没有**（逐条取证）

| # | 功能 | release 取证 | preview 取证 | 差异性质 | 严重度 |
|---|---|---|---|---|---|
| R-1 | 会话历史检索的**插件内词法兜底**（直读 `~/.dsh/sessions`） | `4059aaff:lib/index.js:6549` `lexicalSessionScanFallback`；`:6637` 用 `decodeZstdFramesHead` 解头部；常量 `:703`/`:724` | `grep 'lexicalSessionScanFallback' preview` 空；`preview:lib/index.js:6266` 只走宿主 | 删除（能力回退） | **高** |
| R-2 | `retainedSection` proposal 帧短路 + 压缩失效 | `4059aaff:lib/index.js:24858`、`:25933`；`injection/request-scope.js:46` | 无（`grep` 空） | 删除 | **中—高** |
| R-3 | `claim` 式真人判定（`claimedHuman` 三方比对） | `request-scope.js:38`；`index.js:24633`、`:24918` | `_deliveryClaimPre` 零命中；改 `_humanPending`+`_humanConsumedKey` | 重构（语义弱化） | 中 |
| R-4 | 请求键的 `'closed:'`（turn/end）与 `'s:'`（step/start）边界 | `request-scope.js:26-41` | `preview:lib/index.js:11085-11113` 只有 `'e:'`/`'t:'` | 删除（边界覆盖变窄） | 中 |
| R-5 | 规约预算的**逐层字符数**与「已准入文本」审计链 | `render-rules.js:64` `rulesBudgetViewPre`、`:191` `byLayer[it.layer] += ...`、`:217` `chars:{text,...byLayer}`；`unit-delivery.js:308` `ruleSourceLayer`、`:473-488` `rulesBudget`；`4059aaff:lib/index.js:24860` `rememberRulesBudgetPre`、`:14327` `_rulesBudgetDraftPre` | `render-rules.js` 只保留 `chars:{text}`（`preview:lib/injection/render-rules.js:150`/`:184`）；`unit-delivery.js:307-309` 无 `ruleSourceLayer`；`index.js` 无 `rememberRulesBudgetPre`/`_admittedRulesBudgetPre`/`_rulesBudgetDraftPre` | 删除（审计面变薄） | 中 |
| R-6 | 单位投递里规则的**「用户规约 / 项目规约」来源标签** | `unit-delivery.js:316` `const title = source \|\| TITLE_BY_KIND[...]` | `unit-delivery.js:308` 无 `source`，只剩 `TITLE_BY_KIND` | 删除 | 中 |
| R-7 | 规约 note 前缀「剥一次再加一次」→「只在缺失时补」 | `4059aaff:lib/injection/render-rules.js:108-110`（`if (isNote && body.startsWith(NOTE_PREFIX)) body = body.slice(...)` 再 `(isNote ? NOTE_PREFIX : '')`） | `preview:lib/injection/render-rules.js:85-86`（`stillNeedPrefix`） | **重构，输出等价**（见 §4.2，非修复） | 低 |
| R-8 | C2/C3 混合稠密排名（`rankRecallDensePre` + `c2Ids`） | `recall-fusion.js:41` `rankRecallDensePre`、`:121-122` `opts.c2Ids ? ... : rankArm('dense')`；`index.js:15385-15524` 全套 `c2Ids` 透传 | `recall-fusion.js` 无 `rankRecallDensePre`（`preview:lib/recall-fusion.js:101` 只有 `rankArm('dense')`）；`grep 'c2Ids' preview` 空 | 删除（语义降级） | **高**（影响召回的 C2 补排） |
| R-9 | 反思待生成的**文件完整性校验**（`lstat` 非普通文件 ⇒ blocked、空文件 digest、`strict` 抛错） | `index.js:9771-9800` `detectPendingReflection(..., {strict})`；`expectedDigest` 参与 `writeFull` CAS | `preview:lib/index.js:9323` 退化为「列出日期文件 ⇒ 有日志无反思」，`try/catch` 全吞（`:9324-9342`） | 降级（重构过头） | 中 |
| R-10 | 水位读数用 `measuredRatio`（实测比） | `4059aaff:lib/index.js:9354` `Number(rec.measuredRatio ?? rec.ratio)`；`:9391` `this.state.waterLevelSample?.measuredRatio ?? ...`；另 `:7157` 写入 `measuredRatio`、`:7562`/`:8039`/`:13866` 透传 | `preview:lib/index.js:8914` `Number(rec.ratio)`；`:8945` `Number(this.state.waterLevelRatio)`；preview 的 `:7159` 只写 `ratio`，无 `measuredRatio` | 回退（去掉实测口径） | 中 |
| R-11 | 水位窗口用 `info.contextWindow` 优先且带 `exactRoute` 判据 | `waterWindowForSession`：`window: reported ? info.contextWindow : ...`，`source:'estimate:session-log'` | `preview`：`window: info.contextWindow > 0 ? info.contextWindow : ...`，`source:'official-context'` | 分叉（两侧各有一套口径，**无法判定**哪边更正确，需真机对拍） | 中 |
| R-12 | `upgrade-cancel` HTTP 路由（#606）与 `upgradeJobStatusPre` / `writeOwnedUpgradeStatePre` / `upgrade-job-state.js` 所有权检查 | `index.js` `API['upgrade-cancel']`（diff 中 `@@ -619` 删除）、路由 handler（`@@ -30526` 删除）、`:11576` `writeUpgradeStatePre(agent, patch, options)` 带 `expected` CAS、`:11596` `writeOwnedUpgradeStatePre` | `preview:lib/index.js:11224` `writeUpgradeStatePre(agent, patch)` 无 CAS；`writeOwnedUpgradeStatePre` 零命中；`upgrade-cancel` 零命中 | 删除（无并发写保护 + 无取消入口） | **高** |
| R-13 | 白板写入的 `derivedFinalization` 提交守卫（`beforeCommit`/`onCommitted`/`discardDerivedArchives`） | `index.js:5512-5673`，`plan-redraw.js:28-31` 传 `beforeCommit`/`onCommitted` | `preview` 无 `beforeCommit`/`onCommitted`（`grep` 空），`plan-redraw.js` 只传 `derivedFromEvents: true` | 删除（派生写入中途失败会留半成品归档） | **高** |
| R-14 | 基线应用的「暂停 owner / 锁内备份 / applied-only 回滚」 | `index.js:12071` `let releaseApply`、`:12151` `_baselinePauseOwner`、`:12157-12178` `finish(...)` 带 `pauseSkipped` | `preview:lib/index.js:11745` `_resumeSyncPre`、`:11829` `applied.length===0` 直接返回；**去掉了 `acquireSharedStateLock`、`checksum-changed` 第二道校验、`_baselinePauseOwner`** | 重构（**preview 更激进，可能有新缺陷**：`checksum-changed` 只保留第一道，见 `preview:lib/index.js:11688-11693`） | 中—高 |
| R-15 | 基线包 checksum **第二道**校验（解包前再比 `pkg.checksum`） | `index.js:12100` `if (String(pkg.checksum \|\| '') !== _expSum) return {ok:false, reason:'checksum-changed'...}` | `preview` 无此行（diff `@@ -12097` 删除） | 删除（TOCTOU 窗口） | 中 |
| R-16 | `memory_note` 的 `kind` 标 `required`（漏传当场拒绝） | `4059aaff:lib/index.js:26704` `kind: { type:'string', required: true, enum:['note','handoff','plan'], ...}` | `preview:lib/index.js:25915` 同 schema **无 `required`** | 删除（回归到静默默认 note） | 中 |
| R-17 | 慢速本地模型的超时上界（`AUTO_CONTINUE_REFRESH_TIMEOUT_MAX_SECONDS=14400`、`PROBE_TIMEOUT_MAX=3600`、`SUBFAGENT_TIMEOUT_MAX=7200`、默认 600/120） | `index.js:744`/`:751`/`:752`/`:765`/`:767`/`:768`/`:1144`/`:1150`；区间判据 `:8406`/`:8412` | `preview:lib/index.js:722`/`:731`/`:733`/`:734`；区间 `:7969`/`:7974` 是 15–900 / 10–300 | 回退（默认值更低、上界更窄） | 中 |
| R-18 | `restrictions`/`waterLevelAdvisoryBand` 等常量与 `#605 workbenchQuiet` | `index.js` `@@ -788`/`@@ -881`/`@@ -1139` 删除项 | `preview` 无（`workbenchQuiet` 零命中） | 删除 | 低—中 |

### 3.2 **preview 有而 release 没有**（逐条取证）

| # | 功能 | preview 取证 | release 取证 | 差异性质 | 严重度 |
|---|---|---|---|---|
| P-1 | 会话召回的**串行队列 + 熔断器 + 取消 + 授权校验**（`SessionRecallQueue` / `SessionRecallReader` / `bindRecallResponseCancellation`） | `preview:lib/session-recall.js:177`、`:226`；`preview:lib/session-recall-queue.js:90`；`preview:lib/index.js:121` import、`:6268` 实例化、`:29027` 用 `bindRecallResponseCancellation` | `release` 只有内联的 `withTimeout` + TTL 熔断（`index.js:6458-6466`），无队列/无 aborter 绑定/无 `authorizedLexical` 覆盖说明 | **新增功能** | **高** |
| P-2 | 子代理痕迹回收的**可复用实现**（`scanPluginSubagentSessions`/`recycleSessions`/`purgeSubagentCatalog`/`recordCompletedSubagent`） | `preview:lib/subagent-gc.js` 导出 11 个（`grep '^export'`）；`preview:lib/index.js:18683` `recycleSubagentSession(activation, identity)`、`:19064` `recycleSessions(...)`、`:19080` `purgeSubagentCatalog(...)` | `release` 该类方法全部退化为 no-op：`index.js:19867-19869` `subagentGcSweep()` 返回 `{ok:false, retired:true, reason:'subagent-gc-retired'}`，`:29259` 路由同样 | **新增功能**（release 主动停用） | 中 |
| P-3 | `subagentGcEnabled`/`subagentGcKeepDays` 两个配置键 | `preview:lib/index.js:1138`/`:1140` | `release` 零命中 | **新增配置** | 低 |
| P-4 | 整理子代理的**专用超时通道**（`withinMaintainDeadline` / `_maintainDistillSessions` / 自调用拒绝） | `preview:lib/index.js:18493-18494`、`:18594`、`:18606`、`:18621`；`grep '_maintainDistillSessions' preview` 1 处 | `release` 零命中（用共享 `withTimeout`） | **新增功能** | 中 |
| P-5 | 规约 note 前缀改「只在缺失时补」 | `preview:lib/injection/render-rules.js:85-86` | `4059aaff:lib/injection/render-rules.js:108-110` 等价实现 | **重构（输出等价，非新增能力）** | 低 |
| P-6 | 折叠重复文本（`degenerate-text.js` 的 `collapseRepetitionPre`）接入 `slimTranscriptPre` | `4059aaff:lib/index.js:2363-2369`（`slimTranscriptPre` 内对 assistant 文本做 `collapseRepetitionPre` 折叠，`attachments` 非空时跳过）；`lib/degenerate-text.js` 110 行 7 个导出 | preview 无该文件、无 `collapseRepetitionPre`（`git grep` 两个符号在 preview 的 `lib/` 均空）；`preview:lib/index.js:2330` 起 `slimTranscriptPre` 直接 `const text = String(m.text)` | 删除（preview 缺） | 中 |

> P-6 需要澄清：`lib/degenerate-text.js`（110 行）**只在 release 侧存在**，preview 没有。`git grep -n 'collapseRepetitionPre' preview -- lib/` 返回空，`git grep -n 'degenerate-text' preview -- lib/` 返回空。所以这是 **release 有、preview 无**（已并入 R-8 之外的删除项）。任务书把它列在「纯删除（release 独有）」是对的。

### 3.3 两侧**分叉**（不是谁更新，而是两套不同实现，需对拍）

| # | 功能 | release 口径 | preview 口径 | 判定 |
|---|---|---|---|---|
| F-1 | 注入保真判据 | `_stepGrantedRequestKey` + `requestIdPre` 字符串相等（`index.js:25853-25858`） | `_stepGrantedScope` **或** `_stepGrantedSeq` 连续量相等（`preview:lib/index.js:25080-25085`） | **preview 更新**（release 侧缺 `_stepGrantedSeq` 读取点），见 §3.4 |
| F-2 | 规约预算投影 | `rulesBudgetViewPre` 走 `_lastRulesAudit` + `config.userRulesWarnChars`（`render-rules.js:64`） | 内联在 `debugInfo`/路由里算（`preview:lib/index.js:16269`/`:29423`），**算法重复了两份** | 分叉（preview 有两份算法，违反「同一语义一处分判」） |
| F-3 | 压缩后是否强制重注入 | 受 `snapshotReinjectOnCompact !== false` 控制，**两处**都用：档位判定（`4059aaff:lib/index.js:25056` 与 `:25063` 清 pending）与渲染段（`:13237`） | 只剩**渲染段**一处（`preview:lib/index.js:12649`）；**档位判定两处判据被删**（diff `@@ -25528` 与对应块：`- if (engine.config.snapshotReinjectOnCompact !== false && _tierGuess !== ...)`、`- if (engine.config.snapshotReinjectOnCompact === false) _stTier._postCompactPending = false`）⇒ 关掉开关后 preview 仍会标 POST_COMPACT 档并烧一次完整版，只是段正文不出现 | **preview 半残**（同一开关两处语义分叉） |
| F-4 | 投递档位回放 | `if (replay) st._injectTierPre = st._reqTextTierPre ?? null`（`index.js:25120`）+ `stF._reqTextTierPre = stF._injectTierPre = txt ? selectedDeliveryTier : null`（`:25209-25211`） | 无 `_reqTextTierPre`/`selectedDeliveryTier`（`grep` 空） | **release 有、preview 无**（已并入 R 系列） |

### 3.4 一条必须点明的**方向相反**的修复：注入保真

任务背景假设「preview 更早，release 更新」，但**在注入保真这条判据上，preview 的实现是更新的一版**：

- `preview:lib/index.js:25080-25085`（`git blame` 归属 `432829e7` 2026-10-28 `fix(inject-tier): 注入档位体系三轮修复`）：
  ```js
  const _grantSeqSaved = Number(stG2 && stG2._stepGrantedSeq)
  const _stepSeqCur = Number(stG2 && stG2._stepSeq)
  const _seqSame = Number.isFinite(_grantSeqSaved) && Number.isFinite(_stepSeqCur) && _grantSeqSaved > 0 && _grantSeqSaved === _stepSeqCur
  const _scopeSame = !!(scopeG2 && stG2 && stG2._stepGrantedScope === scopeG2)
  if (stG2 && stG2._stepGrantedFp && (_scopeSame || _seqSame)) { ... }
  ```
- `release:4059aaff:lib/index.js:25853-25858`（`git blame` 归属 `9de89105` 2026-12-08 `release: dsh-auto-memory 3.4.9`）：只比 `_stepGrantedRequestKey` 字符串；`git grep -n '_stepGrantedSeq' 4059aaff -- lib/index.js` **零命中**（读取点不存在，写入点也不存在）。

也就是说：preview 在 2026-10-28 就修掉了「宿主在两帧之间 append `step/start` 导致 scope 失配 ⇒ 同一请求被授予两次完整版」的缺陷（preview 注释 `L25062-25079` 有完整实证：566 次授予中 26 次同请求重复授予），而 release 线在 3.4.9 重构里退回到只看请求键字符串——**这个缺陷在 release 上仍然存在**。

复算命令：

```bash
git -C D:/dsh-auto-memory grep -n '_stepGrantedSeq' 4059aaff -- lib/index.js   # 空
git -C D:/dsh-auto-memory grep -n '_stepGrantedRequestKey' preview -- lib/index.js   # 空
git -C D:/dsh-auto-memory blame -L 25080,25085 preview -- lib/index.js
git -C D:/dsh-auto-memory blame -L 25853,25858 4059aaff -- lib/index.js
```

**严重度：高。** 这条是「release 反而更旧」的实证，直接反驳「release 更新所以 preview 全旧」的假设。

## 4. `unit-delivery.js`（2+/17−）与 `render-rules.js`（10+/43−）：逐行看，**都不是关键修复**

### 4.1 `unit-delivery.js` 的 19 行

```
git -C D:/dsh-auto-memory diff --ignore-cr-at-eol 4059aaff preview -- lib/injection/unit-delivery.js
```

三处删除，全部指向「单位投递里的规约来源分层」：

1. `-import { ruleSourceLabelPre } from './render-rules.js'`（release `:8`）——preview 不再 import。
2. `function ruleSourceLayer(sourceRef)`（release `:308-311`）：把 `rules:user:` / `rules:project:` 映射成 `user`/`project` 层；preview 整段删除。
3. `labeled()`（release `:314-317`）：
   ```js
   const source = raw.moduleId === 'rules' && ruleSourceLabelPre(ruleSourceLayer(raw.sourceRef))
   const title = source || (TITLE_BY_KIND[raw.unitKind] ?? (raw.forcePointer ? '来源指针' : ''))
   ```
   preview 变 `const title = TITLE_BY_KIND[raw.unitKind] ?? (raw.forcePointer ? '来源指针' : '')`（`preview:lib/injection/unit-delivery.js:307-309`）。**后果：单位投递模式下，规则单元的标题不再区分「用户规约 / 项目规约」**，两种硬约束混成一个 `TITLE_BY_KIND` 标题。
4. `safeReceipt()` 里 `rulesBudget`（release `:473-488`）：逐层累计字符数后写进回执 `receipt.rulesBudget`；preview 删除（`preview:...:473` 只剩 `counts`）。**后果：单位投递的预算回执不再带逐层字符数。**

**判定**：不是关键修复，是**功能回退**（release 有、preview 无）。严重度中——只有当 `deliveryMode === 'units'` 时才生效（`policy-v2.js` `DEFAULT_DELIVERY_MODE = 'eventView'`），默认配置下不触发；但一旦用户切到 units 模式，preview 的规约标签就丢了。

### 4.2 `render-rules.js` 的 53 行

```
git -C D:/dsh-auto-memory diff --ignore-cr-at-eol 4059aaff preview -- lib/injection/render-rules.js
```

四项变化，**方向相反的两组**：

**(a) 回退项（release 有、preview 无）**：
- `rulesBudgetViewPre(audit, config)`（release `:64-79`）：把 `_lastRulesAudit` 的 `user`/`project`/`totalChars` 与配置预算（`userRulesWarnChars`/`projectRulesWarnChars`）算成 `{chars,budget,over,pct,overBudget}`。preview 删除该导出；等价计算被**内联复制**到 `preview:lib/index.js:16269-16278` 与 `:29423-29440` 两处（`git grep 'rulesBudget' preview -- lib/injection/` 返回空）。
- `ruleSourceLabelPre(layer)`（release `:92-96`）：返回「用户规约」/「项目规约」。preview 删除（同时导致 4.1 的标签丢失）。
- `chars` 逐层统计：release 版 `chars: Object.freeze({ text: text.length, user, project })`（`:217`）与 `{ text: finalText.length, user: 0, project: 0 }`（`:174`）；preview 只剩 `chars: { text: ... }`（`preview:...:150`/`:184`）。

**(b) `renderItem` 的改写：是「剥一次再加一次」→「只在缺失时补」，**输出等价，不是修复**：
- release（`4059aaff:lib/injection/render-rules.js:104-110`）：
  ```js
  const isNote = String(item.kind || '') === 'note'
  let body = opts.full ? String(item.text).trim() : firstLineOf(item.text)
  body = body.replace(/^[-*+]\s+/, '')
  if (isNote && body.startsWith(NOTE_PREFIX)) body = body.slice(NOTE_PREFIX.length)
  const source = ruleSourceLabelPre(item.layer)
  return '- ' + (isNote ? NOTE_PREFIX : '') + (source ? '[' + source + '] ' : '') + body.replace(/\n/g, '\n  ')
  ```
- preview（`preview:lib/injection/render-rules.js:76-86`）：
  ```js
  const stillNeedPrefix = isNote && !body.startsWith(NOTE_PREFIX)
  return '- ' + (stillNeedPrefix ? NOTE_PREFIX : '') + body.replace(/\n/g, '\n  ')
  ```
- **穷举两种输入即证等价**（`NOTE_PREFIX = '（说明）'`，`rules-layer.js:233` 两侧一致）：
  - `body = 'A'`（isNote）：release ⇒ `- （说明）A`；preview ⇒ `stillNeedPrefix=true` ⇒ `- （说明）A`。**相同**。
  - `body = '（说明）A'`（isNote）：release ⇒ 剥成 `'A'` 再加 ⇒ `- （说明）A`；preview ⇒ `stillNeedPrefix=false` ⇒ `- （说明）A`。**相同**。
  ⇒ 两条路径逐字节同输出。preview 的注释宣称「若再无条件加一次会渲染成（说明）（说明）」，但 release 的 `slice` 已经把那次重复消掉了，**注释描述的缺陷在 release 代码里不成立**。
- 唯一残留差异是 **release 多一个 `const source = ruleSourceLabelPre(item.layer)` 与 `'[' + source + '] '` 前缀**（见 R-6），删掉它才是真正的行为变化，不是注释里说的前缀重复。

**判定**：`render-rules.js` 的 53 行是「三个删除（预算视图、来源标签、逐层字符数）+ 一个输出等价的重构」，**没有任何一项是关键修复**。

## 5. 附加发现：`recall-fusion.js`（2+/24−）与「C2 补排」的整条链被 release 移除

```
git -C D:/dsh-auto-memory diff --ignore-cr-at-eol 4059aaff preview -- lib/recall-fusion.js
```

release 侧独有 `rankRecallDensePre(entries, c2Ids)`（`4059aaff:lib/recall-fusion.js:41-63`），它把稠密排序拆成 `primary`（非 C2 命中）与 `supplement`（C2 命中）两组**交错**排名，避免 C2 补排条目压过 C3 主线；`rankFusionRRFPre` 的 `opts.c2Ids` 分支（`:121-122`）用它。preview 侧整段删除，只剩 `rankArm('dense')`（`preview:lib/recall-fusion.js:101`）。

关联链（必须一起看，否则会漏）：`git grep -n 'c2Ids' 4059aaff -- lib/` 有 10 处（`index.js:15385`/`:15401`/`:15437`/`:15508`/`:15510`/`:15522`/`:15524`/`:15723`/`:15724`/`:15733`，外加 `recall-fusion.js:41`/`:48`/`:65`/`:121`/`:122`），preview 侧 `grep` **全空**。也就是说 preview 连「哪些命中来自 C2 补排」这个元信息都不再产出（`semanticSource`/`semanticRank` 在 release `index.js:15733` 有，preview 无）。

**严重度：高。** 这不是「26 行小改动」，而是一整条**语义臂降级**：C2（JS 内置语义）与 C3（Python sidecar）混合召回时，preview 会把两臂的稠密分直接排在一起，C2 补排的条目可能压过 C3 主线。

## 6. 结论

1. **不是一条线替代另一条线**。`session-log.js`（release）↔ `subagent-gc.js` 里的四个解码函数（preview）是同一功能的两次落位；`session-recall*.js`（preview）是**新增的另一个功能**（宿主召回编排）。
2. **release 侧没有丢失会话读取能力**：解码函数仍在 `session-log.js`；preview 侧的解码能力在 `subagent-gc.js` 里且逐函数等价。但 release **多**一路「插件内词法兜底（直读磁盘）」，preview 没有——**preview 的召回完全依赖宿主**。
3. **`request-scope.js` 在 preview 被重写成两半**：请求身份/真人判定变成 `requestIdPre`+`humanTurnSeqPre`+`humanTurnObservedPre`（内联、语义弱化）；`retainedSection` proposal 帧短路**完全消失**（残缺，§2.3）。
4. **`index.js` 的方向是双向的**：preview 有而 release 无的**真实新功能**只有 3 项（会话召回队列+熔断+取消、子代理 GC 的可复用实现、整理子代理专用超时通道；`note 前缀去重` 经穷举证明是等价重构，不算新功能）；release 有而 preview 无的高严重度项有 8 项（词法兜底、`retainedSection`、C2 补排、规约预算审计链、白板提交守卫、`upgrade-cancel`+CAS、基线 checksum 第二道、`memory_note.kind` required）。
5. **存在 release 反而更旧的实证**：注入保真判据（`_stepGrantedSeq` 连续量）在 preview 2026-10-28 就有，release 3.4.9 重写后退回只看请求键字符串（§3.4）。
6. **`unit-delivery.js` 与 `render-rules.js` 的小幅差异不是关键修复**：前者是纯回退（规约来源分层 + 预算回执，仅 `deliveryMode==='units'` 时生效）；后者是「三个回退（预算视图、来源标签、逐层字符数）+ 一个输出等价的重构（note 前缀）」。

## 7. 无法判定（缺证据）

- **`context.toolSet` 这个字段在当前宿主里是否仍然存在**：release 用 `context.toolSet !== undefined` 判「第①帧 propose」，我无法读宿主 `dsh-agent-loop` 源码（`G:/dsh_desktop/resources/app.asar` 是 244MB 单文件 asar，未解包；`D:/1/1` 下也无 agent-loop 源码）。release 自己的测试夹具 `tests/lib/delivery-step-fixture.mjs:126-130` 明确写了「Passed only to the initial assemble; DSH refreshContext deliberately resolves the admitted contexts without a toolSet arg」，可作为**间接**证据，但不是宿主源码。preview 侧完全不依赖该字段（`grep 'toolSet' preview -- lib/index.js` 空），所以「preview 缺这个短路」本身不受该字段是否存在影响。
- **preview 的 `SessionRecallReader` 是否在别处另有磁盘兜底**：本次只 grep 了 `lib/`，未覆盖 `lib/client.js` 与 `tests/`；`preview:lib/index.js` 侧确认无 `lexicalSessionScanFallback`。
- **`waterWindowForSession` 两侧口径哪个更正确**：release 用 `reported ? info.contextWindow : wi.window` 且带 `exactRoute` 判据；preview 用 `info.contextWindow > 0 ? ...` 且 `source:'official-context'`。两边都是可运行实现，需真机拿同一会话对拍才能定论。
- **`index.js` 的 253 个 hunk 里，L/M/N/O 段（工作台/子代理/归档/尾部 surface）只做了规模聚类与抽样，未逐 hunk 定性**：本报告对这三段的结论仅限「+/- 规模」与抽样 hunk（`_runSubagentOnce` 的 `withinMaintainDeadline`、`subagentProbeRun` 的 API 契约变化、`plan-redraw` 的提交守卫）——如需逐条定性，需要另一个 agent 把 `hunk-owners.tsv` 里的 M/N/O 段全部过一遍。

## 8. 复算脚本位置

- `C:/Users/JH Z/AppData/Local/Temp/dam-audit/d-index.txt` — `git diff --ignore-cr-at-eol 4059aaff preview -- lib/index.js` 全文（6390 行）
- `d-request-scope.txt` / `d-unit-delivery.txt` / `d-render-rules.txt` / `d-recall-fusion.txt` / `d-session-log.txt` — 其余五个文件的 diff
- `hunks.txt` / `hunk-owners.tsv` — 253 个 hunk 的 `R行号 +A/-D` 与「所属函数」映射（`owners.ps1` 生成）
- `fncmp.ps1` — 四个 zstd 解码函数的归一化逐函数比对（输出 diff=0/2/4/14 全部是命名/注释差异）
- `shas2.ps1` — 归一化 SHA256 比对（证明 preview 的 `session-recall*.js` 与 `27a80ad1` 逐字节一致；同一脚本证明 `request-scope.js` 在 `4059aaff` 与当前 `HEAD` 一致）

归一化 SHA256 实测（`--ignore-cr-at-eol` 等价口径：去 CR + 去行尾空白）：

```
lib/injection/request-scope.js  4059aaff = 1aa55b92210a147253e063e6c26fe2821d0efc0e54d20bb3739d10efe3f43ba6
lib/injection/request-scope.js  HEAD     = 1aa55b92210a147253e063e6c26fe2821d0efc0e54d20bb3739d10efe3f43ba6
lib/session-recall.js           27a80ad1 = 1c76a5976a231b5fc38804510c38d0f44a2e99298cb291ae0f300a74db6f6d56
lib/session-recall.js           HEAD     = 1c76a5976a231b5fc38804510c38d0f44a2e99298cb291ae0f300a74db6f6d56
lib/session-recall.js           preview  = 1c76a5976a231b5fc38804510c38d0f44a2e99298cb291ae0f300a74db6f6d56
lib/session-recall-queue.js     preview  = 0eb3ec4ba387763924f1c2e8cb2d19c744f1e7ce1d654904c69e27de046b0824
lib/session-recall-queue.js     HEAD     = 0eb3ec4ba387763924f1c2e8cb2d19c744f1e7ce1d654904c69e27de046b0824
```

## 9. 与当前 `HEAD`（`6b6bb9aa`）的对账（只读，不改代码）

审计进行期间仓库 HEAD 前进了三个提交：`8bd5f6cf`（loss reconciliation）→ `07f87d92`（rescue 6 个投递模块）→ `398714f9`（wire delivery-history）→ `f413bcc5`（restore 两个召回模块）→ `6b6bb9aa`（docs）。因此需要说明本报告的结论对当前 HEAD 是否仍成立：

- **`session-recall*.js` 已回到 release 线**（`f413bcc5`），且归一化 SHA256 与 `27a80ad1` 逐字节一致 ⇒ **本报告 P-1 在 HEAD 上已被补上**。但 `git show HEAD:lib/index.js | Select-String 'SessionRecallReader|session-recall'` 只命中 `async searchSessionHistory(query, limit = 8)`（`HEAD:lib/index.js:6427`）——**即当前 HEAD 只是把文件放回来了，`lib/index.js` 仍未改成 preview 的 `SessionRecallReader` 调用方式**，`searchSessionHistory` 仍是 release 的 `lexicalSessionScanFallback` 版本。所以「preview 的队列/熔断能力」在 HEAD 上**存在文件但未接线**。
- **`request-scope.js` 已回到 release 线**（`07f87d92`），`git show HEAD:lib/index.js` 有 10 处调用点（`:223` import、`:11495`、`:11500`、`:11505`、`:24640`、`:24859`、`:24866`、`:24926`、`:25941`）⇒ **本报告 R-2/R-3/R-4 在 HEAD 上已被补回**（HEAD 与 `4059aaff` 在该文件上归一化 SHA 一致）。
- **`index.js` 其余差异仍未被吸收**：`git show HEAD:lib/index.js` 仍是 `finalizeSlimPre`（`HEAD:...:25238`）、`_stepGrantedRequestKey`（`HEAD:...:25835`/`:25861`/`:25925`/`:26004`）——**即 §3.4 的注入保真缺陷在 HEAD 上仍在**；`_reqTextTierPre` 零命中、`selectedDeliveryTier` 零命中 ⇒ **F-4 档位回放仍缺**。

因此本报告的结论应这样读：**「preview vs 4059aaff」是两条线的功能差异快照；其中一部分差异在今天的 HEAD 上已被 rescue 提交补回（模块级），但 `lib/index.js` 的接线与注入保真判据仍未补。**

---

审计范围：仅上表 8 个文件 + 为定性而抽样的 `subagent-gc.js` / `upgrade-job-state.js` / `subagent-compat.js` / `degenerate-text.js`。未改任何代码（`lib/`、`tests/`、`client.js`、`skins/` 全程只读）。