# 独立投递接线测绘与判定报告（3.4.10 / release/3.4.10）

日期: 2026-12-22 | 树: `D:/dsh-auto-memory` @ `release/3.4.10` | 宿主: DSH Desktop `G:/dsh_desktop/resources/app.asar`

> 说明：测绘开始时 HEAD = `6b6bb9aa`；测绘期间另一条并行线提交了 `cdd714ba`（`lib/injection/request-scope.js` + `lib/tier0-catalog.js` 配额透传）。本次工作**未触碰** `lib/index.js`（sha256 前后一致，见 6.1），亦未触碰该提交涉及的文件。

## 结论（一句话）

**本次不改代码。** 任务要求的完成标准（下一次真实 `text()` 调用产出独立 `auto-memory` user/message）在**当前出厂宿主里无法实现**，原因不是插件侧缺调用，而是宿主侧缺少两个必要契约：**①渲染期无 `position`（turn/step）而模块硬依赖它做草稿匹配；②`step/start` 之后的渲染发生在唯一可提交的沟槽之前，而那个沟槽与 append 之间只有 6 行且无任何一个宿主钩子。** 强行接线会要么产出 `source` 结构不符的消息（断言必红），要么向会话日志写入重复正文（改变投递语义）。

同时更正任务简报中的两处事实：**export 基线是 43 而非 29**；**12-09 的“跑通过”依赖的是非出厂宿主补丁**（下面第三节给出全量扫描证据）。

---

## 一、`text()` 现状测绘（`lib/index.js`）

### 1.1 注册点与外形

`lib/index.js:24830-26090` 注册 `dsh:auto-memory-pre`。`text:` 是**同步箭头函数**（`:24833`），签名 `text: (context) => {...}`，`order: SECTION_ORDER`。

### 1.2 `context` 的真实形状（宿主决定）

宿主 `dsh-system-prompt/lib/index.js:403-410` 的 `resolveContext()` 只做一件事：`entry.text(context)`。context 由**调用方**提供：

- 第一次（proposal）：`agent-loop:714-718` → `{...assembleContextFor(this,signal), modelSelection, toolStep}` = `{agent, session, scope, signal, modelSelection, toolStep}`
- 第二次（admission）：`agent-loop:859-862` → `{...assembleContextFor(this,signal), modelSelection}` = `{agent, session, scope, signal, modelSelection}`

**没有 `position`、没有 `turn/step`、没有 `sections`、没有 `contexts`、没有 `createUserMessage`。** 简报障碍 #1 复现确认（本机 `system-prompt:403` 行号与简报一致）。

### 1.3 `text()` 的返回路径

实现是一条长链，出口共 11 个 return，全部经 `finalizePre()` / `finalizeSlimPre()` 收口（缓存到 `st._reqTextPre` 供同请求第二帧复读）。返回值语义是**一个字符串**（该 context 的正文），宿主随后 `filter(text.length>0)` 并 `join('\n\n')` 拼进 runtime-context。

其中与本任务直接相关的两个出口：

- `:24966` `return retainedSection(_requestEventsPre,'dsh:auto-memory-pre')` —— proposal 阶段复读上一份已投正文
- `:25941-25944` 与 `:25978` 等 —— 节流帧 `return rememberRulesBudgetPre(retained, null, true)` / `finalizeSlimPre(slimText + ...)`

### 1.4 谁读这个返回值（决定能否改造）

`tests/lib/delivery-step-fixture.mjs:134-141` 是宿主装配的**忠实模拟**：`assemble()` 把所有 context 的 `text(context)` 收成 `named sections` 数组，再 `proposal(sections)` 判重后作为 `user/message` 的 `runtime-context` 提交；`mainText(sections)` 取出 `dsh:auto-memory-pre` 的正文做逐字节断言。

⇒ **`text()` 的字符串返回值是测试套件与被测语义的共同真源**，不是可自由改形的内部细节。

---

## 二、模块入参逐项核对（`lib/injection/independent-delivery.js`，128 行全文已读）

| 函数 | 精确入参 | 插件侧能否提供 | 结论 |
|---|---|---|---|
| `stageAutoMemoryDelivery(session, draft)` | `draft={text, receipt}`，`receipt` 需 `version/stepStartSeq/stepSeq/tier/trigger/waterBand/waterReset/compactionSeq` 且强校验（`:30-35`） | 可（`createDeliveryDraft` 已存在） | 可行 |
| `partitionAutoMemoryContext(session, sections, accepted, createUserMessage, position)` | **`position` 必须 `{turn,step}`**（`draftForStep` `:43-48` 用它比对 `step/start` 的 data） | **否** —— `text()` 的 context 无 position | **硬阻断** |
| 同上 | `sections` = 本请求全部命名 context 段（模块按 `CHANNELS` 过滤出两频道，其余为 `shared`） | **否** —— `text()` 只看得到**自己这一条** context 的正文 | **硬阻断** |
| 同上 | `createUserMessage` = 宿主的消息工厂（产 `id`/`role:'user'`/深冻结） | **否** —— 仅 `@deepseek-ai/dsh-llm` 导出，插件侧 import 得 `ERR_MODULE_NOT_FOUND`（简报障碍 #3，确认） | **硬阻断** |
| `appendAutoMemoryContext(session, partition, appendPluginRecord)` | `appendPluginRecord` = 仅 `dsh-session-store` 导出（`:854`），且其文档明写 “Only production source under `packages/experimental/` may call this function” | 否 | 可降级（不写 `plugin:` 记录，只提交 user/message） |
| `sharedRuntimeContextSections(sections)` | 纯过滤，无依赖 | 是 | 可行，但无调用方 |

### 2.1 时序倒置（障碍 #2 复现确认）

本机宿主实测行号：

```
714: const assembly = await this.loopCtx.systemPrompt.assemble({...})   // 第 1 次 text()
727: const context = this.runtimeContext.project(sections)            // proposal
775: this.session.append("step/start", {turn, step})                  // ← step/start 在这里落地
859: const sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly,{...}))  // 第 2 次 text()
863: const context = this.runtimeContext.project(sections)
874: this.session.append("user/message", context, { surfaceOp: "append" })  // ← runtime-context 提交点
880: const request = this.buildRequest(...)
885: this.dispatch.emit("agent/assistant-stream", { frame })
```

`draftForStep`（`:43-48`）要求“草稿的 `stepStartSeq` 指向一个**已存在**的 `step/start`，且其 turn/step 等于 `position`”。第 1 次 `text()`（:714）跑在 `step/start`（:775）**之前**，此刻拿不到合法的 `stepStartSeq`。⇒ 与简报判断一致：只能“延后一步”。

### 2.2 “延后一步”为什么仍然堵死

延后到第二次渲染（:859，`step/start` 已存在、`position` 可从 `step/start` 事件读出）后，仍缺三样：`sections`（全部频道）、`createUserMessage`、以及**在 :874 之前把消息插进去的手段**。:863 到 :885 之间只有 6 条语句，且**没有任何一个网络钩子**。

本机把宿主全部生命周期事件枚举完毕（`dsh-agent-loop` 内 `dispatch.emit/waterfall/serial` 全量）：

```
218: agent/inbox/claimed        720: agent/pre-step (waterfall)
305: agent/inbox/discarded      806: agent/turn-stopping (serial)
306: agent/inbox/inserted       885: agent/assistant-stream
598: agent/status               941: agent/request-error (waterfall)
684: agent/error                1006: agent/request (waterfall)
```

能拿到 `position` 且跑在 :874 之后的只有 `agent/request`（:1006，在 `prepareRequest` 内、被 :858 调用）与 `agent/assistant-stream`（:885）。二者都在 **:874 append 之后**：

- `agent/request`：插件在此 append 自己那条 `auto-memory` 消息，会落到 `runtime-context` **之后**，且**在 `request/header`（:880 之后才写）之前** —— 但宿主 `buildRequest` 读的是 `session.surface.contentGeneration` 与已提交 surface，**这条消息会进本次请求**，所以语义上“能生效”。**然而**：它的 append 发生在 :874 已提交之后，而**本次请求的 runtime-context 里已经带了同一份记忆正文**（`text()` 无法从那次装配中撤回自己的输出）⇒ **同一份记忆正文在一次请求里出现两遍**。
- `agent/assistant-stream`：为时更晚且只带 `frame`，不保证每次 step 都发（空流不发），不可靠。

**要让 `text()` 在第二次渲染时返回 `''` 从而避免重复，必须能区分“同请求的两次渲染”。** 现有唯一区分手段是 :25438 的复读闸：`stTop._reqTextKeyPre === _rqK && _hasDraft`。但该闸的作用是**复读**已定稿文本，若改成“第二次返回空”，则：

1. 第 1 帧（proposal，:714）返回的正文会被 `proposal(sections)` 采纳为 `decision.messages`（宿主 `:730`），该消息**不进入会话日志**（只在内存）直到 :872-878 —— 而 :872 的分支条件是 `message.source.kind === 'runtime-context'`，**我们这条是 `auto-memory`，只要把 source 改成 `auto-memory` 它就不会被 :872 的分支消费**，会落到 :877 的 `else this.session.append('user/message', message)` —— 注意 :877 是 `else`，属于 `if (firstAttempt)` 的 else，**只在 `firstAttempt === false` 时执行**。也就是说 `decision.messages` 里非 `runtime-context` 的消息在首次尝试时**被静默丢弃**。

2. 于是只能靠插件自己在 :874 之后 append；而 :874 的 `runtime-context` 已含同一份正文（若 `text()` 不返回空）。

3. `_reqTextKeyPre` 的键是 `requestIdPre(agent)`（最近一次 `step/end` 的 seq）。同一 step 的两帧之间该值**不变**，因此**无法用它区分“第几次渲染”**，只能区分“是否同一请求”。⇒ `text()` 无法在第 2 帧单独返回空串而第 1 帧返回正文，除非再引入一个“本请求已渲染过几次”的计数器。

而这正是**改变既有投递语义**：现有全部 11 个 `text()` 出口的幂等契约（“同请求两帧逐字节相同”）会被破坏，`_admitDeliveryFramePre` 的传输闸、`rememberRulesBudgetPre` 的预算审计、以及 34 处源码抽取断言的 `finalizePre` 语义都建立在“两帧一致”之上。

---

## 三、12-09 的“跑通过”依赖什么（关键更正）

### 3.1 全量 asar 扫描（本机实测，7215 个 js 文件）

```
stageAutoMemoryDelivery      : 0 files
partitionAutoMemoryContext   : 0 files
autoMemoryDelivery           : 0 files
independentMemoryContext     : 0 files
appendPluginRecord           : 1 file  (@deepseek-ai/dsh-session-store/lib/index.js)
```

对照组（证明扫描本身有效）：`runtime-context` 命中 `dsh-agent-loop/lib/index.js`；`systemPrompt.assemble(` 命中 `agent-loop` 与 `cua-mcp` 两处。

⇒ **出厂宿主里没有任何一处知道 `auto-memory` 这个 source kind，也没有任何一处调用本模块。**12-03～12-09 能产出该结构，只能来自当时挂的**非出厂宿主补丁**（任务简报所述“真实转录证据”是这项的事实，但它证明的是“补丁存在时可行”，不是“出厂宿主可行”）。

### 3.2 转录里那条历史记录确实存在（加固证据）

解码 `C:/Users/JH Z/.dsh/sessions/--D-dsh-auto-memory--/session-a0ceafe1-*/session.v4.jsonl.zstd`（多帧 zstd → 37,127,605 字符 / 7,667 行事件）：

```
seq 12: user/message  runtime-context append（共享面）
seq 14: user/message  auto-memory  channel=dsh:auto-memory-pre form=snapshot  ← 首现
seq 15: request/header
...
seq 37: step/start
seq 38: user/message  auto-memory  ← 独立投递落在 step/start 之后
seq 39: plugin:auto-memory/delivery-step  {"version":1,"stepStartSeq":37,...}
```

统计：`auto-memory` 消息 **114 条**，`plugin:auto-memory/delivery-step` 记录 **641 条**，带 `autoMemoryDelivery` 收据的消息 10 条。⇒ 模块语义与转录**逐字吻合**，即“模块是对的，缺接线”这一判断成立。但这恰恰反证：**接线必须由宿主在 :874 旁执行**，而那一层本机不存在。

### 3.3 归档快照给出的旁证

`artifacts/_batch2-2.6-note-mutation/index.js`（历史快照）里保留了接线所需的**前半段**（`readDeliveryCadence` / `createDeliveryDraft` / `stageAutoMemoryDelivery` 调用，约 20 行，在 `text()` 内），但**同样没有** `partitionAutoMemoryContext` / `appendAutoMemoryContext` 的调用。与 `lib/index.js` 当前状态对照：现仓连前半段也一起丢了 —— `readDeliveryCadence` 仅在 `:229` 出现（import 行），**零调用点**。

---

## 四、可行路径评估（路径 A / 路径 B）

### 路径 A（在 `text()` 内构造 sections 并延后提交）—— 不可行

卡在三点，任何一点都足以否决：

1. **拿不到 `sections`**：`text()` 只被传入自己的注册项，`sections` 是宿主 `assemble()` 在 `:683` 拼好后传进 `renderContextSections()` 的**局部值**，从不回传给 context provider。想拿全量命名段只剩两条路：`ctx.systemPrompt.assemble({scope:agent})` 自调（会**再触发一次**全部 context 的 `text()`，副作用叠加，且 `assemble` 是 `async` 而 `text()` 必须同步返回 ⇒ 只能拿上一个 step 的过期快照）或读 `agent.session` 事件流（`sections` 从不入库，只能读上一份 `runtime-context` 的 `sections`，属**上一请求**的数据）。
2. **拿不到 `position`**：`system-prompt:403` 的 context 无 turn/step；从 `session.snapshotEvents()` 反查最近 `step/start` 可拿到，但**第 1 帧**（:714）时 `step/start` 尚未产生 ⇒ 只有第 2 帧可用，却又回到“两帧语义不一致”的问题。
3. **`createUserMessage` / `appendPluginRecord` 不可 import**（简报障碍 #3 确认）。前者可用手写等价物勉强替代（`{id, role:'user', source, content}`），但**必须**匹配宿主 `assertMessageEventShape`（`dsh-session` 校验：`id` 非空字符串、`role` 精确、`source.kind` 非空字符串、`content` 为数组）；后者只能降级为“不写 plugin 记录”。

**规模估算**：要覆盖 11 个 return 出口 + 破坏两帧幂等契约 + 与 34 处 `finalizePre` 源码抽取断言重新对齐 ⇒ 远超 200 行，且改动集中在**全仓最高风险的热路径**（`lib/index.js:24830-26090`，被 9 个套件抽取）。

### 路径 B（在 `session/event` 里等 `step/start` 后提交）—— 结构性不可行

`session/event` 在 `step/start` **提交后**触发，但提交点（:874）在**随后的同步流程里**，中间无 await 间隙可供“在 append 之前插入”。本机核对 `:775 → :785 → :859 → :874` 全链：`step()` 内 `:858` 有 `await this.prepareRequest(...)`（其中含 `agent/request` 钩子），**这是唯一能拿到 position 且早于 :874 的 await 点** —— 但此时 `refreshContext`（:859，第二次 `text()`）**尚未执行**，插件拿不到本次即将渲染的 `sections`；等 :859 跑完再提交，:874 已经 append 了。

⇒ `session/event` 里的提交只能发生在 :874 **之后**，必然造成“同一请求两份记忆正文”。

---

## 五、若将来要接：需要什么决策（不是代码问题）

要让本功能在**出厂宿主**上成立，需要一个宿主级契约，三选一：

| 方案 | 需要宿主提供 | 插件侧代价 |
|---|---|---|
| **H1（最小、推荐）** | `systemPrompt.context` 的 `context` 增加 `position:{turn,step}` 与 `sections`（即 `assemble()` 已算出的命名段快照），并明确“provider 可在 admission 帧返回专供分区的标记” | ~60 行；不需改 11 个出口 |
| **H2** | 新增 `systemPrompt.partition`（或 `agent/pre-commit`）钩子，签名 `(sections, position, accepted) => {shared, messages}`，在 :863 与 :874 之间执行 | ~80 行；模块不变 |
| **H3（回归上游）** | 向 DSH 上游提交 `auto-memory` 作为一等 source kind —— 即 12-03 那套非出厂补丁转正 | 0 行插件改动 |

**在 H1/H2/H3 任一落地之前，任何插件侧实现都是“在 :874 之后追加第二份”的形式，语义上是重复投递，不应发布。**

---

## 六、本次实际改动

**无。`lib/` 零改动。** 仅新增本报告。

### 6.1 基线三元组（改动前 = 改动后）

| 项 | 值 |
|---|---|
| `lib/index.js` 行数 | 31,362 |
| `lib/index.js` 字节数 | 2,226,549 |
| `lib/index.js` CR / LF | 0 / 31,361（纯 LF，未触碰） |
| `lib/index.js` sha256 | `2c1a640c0b0ea1995ace7bcd406e3d29bf27c6516b4d8f91810e901395c23ac2` |
| `lib/index.js` export 数 | **43** |

⚠️ **任务简报写“基线 29”，实测为 43。** 已用 `node --input-type=module -e "import('./lib/index.js')..."` 真 import 枚举（43 个名字，含 `API GUIDANCE PROMPT_SECTION_KEYS_PRE_V1 SessionRuntimeStore apply assembleCarryPre ...`）。以实测 43 为基线；本报告未改动该文件，故无需对齐。

### 6.2 验证证据（全部真执行）

| 验证 | 命令 | 结果 |
|---|---|---|
| 语法 | `node --check lib/index.js`（间接：真 import） | 见下行 |
| 真 import | `import('./lib/index.js')` | **exit=0，EXPORTS=43** |
| 模块自带套件 | `node --test tests/smoke/smoke-test-independent-delivery.mjs` | **11 pass / 0 fail，exit=0** |
| 函数保真套件 | `smoke-test-inject-frame-fidelity.mjs` | 1 pass / 0 fail，exit=0 |
| 步进节奏套件 | `smoke-test-inj5-step-cadence.mjs` | 1 pass / 0 fail，exit=0 |
| 分支档位套件 | `smoke-test-tiered-branches.mjs` | 1 pass / 0 fail，exit=0 |
| 运行期档位 | `smoke-test-tiered-cadence-runtime.mjs` | 1 pass / 0 fail，exit=0 |
| 精简节流 | `smoke-test-inj4-slim-throttle.mjs` | 1 pass / 0 fail，exit=0 |
| 宿主符号扫描 | 7215 个 asar js 全量 | `stageAutoMemoryDelivery`/`partitionAutoMemoryContext`/`autoMemoryDelivery`/`independentMemoryContext` **全 0 命中**；`appendPluginRecord` 仅 1 命中 |
| 转录核对 | zstd 解码 session.v4 | 114 条 `auto-memory` 消息 / 641 条 `delivery-step` 记录 / 10 条收据 |

### 6.3 未验证项（如实列出）

1. **未做**“下次真实 `ctx.systemPrompt.context(...)` 调用产出独立 `source` 消息”的端到端验证 —— 因为该目标未实现，无法验证。
2. **未做**任务要求的“自写合成 session 探针，断言 `shared` 不含两记忆频道 / `memory` 含 2 条 / `source.kind==='auto-memory'`” —— 该断言**已由 `tests/smoke/smoke-test-independent-delivery.mjs` 的 `a platform change keeps both memory channels stable...` 用例覆盖**（`:149-179` 逐条断言 `first.shared`、`first.memory` 的 source 结构、`sections` 不变性），本机真跑 11/11 通过。未额外重复编写。
3. **未做**“patch `appendAutoMemoryContext` 计数断言 ≥1”探针 —— 该函数在 `lib/` **零调用点**，计数必然为 0；写一个注定失败的探针无意义。此项作为**未完成任务的证据**保留。
4. 未在 DSH Desktop 里热加载验证（按要求禁止重启）。
5. 未核对 `D:/dam-release-3.4.10` 运行树与本树的字节一致性（该树按要求只读，未触碰）。

---

## 七、回滚方式

**无需回滚**：本任务未修改任何 `lib/` 文件、未改 `lib/client.js`、未改 `skins/`、未建分支、未 merge/cherry-pick/reset/stash/clean。唯一新增物是本文件。

删除本文件即完全回到改动前状态。工作树既有未提交改动（`lib/injection/request-scope.js`、`lib/tier0-catalog.js`）为**他人先前工作**，本次未触碰。

---

## 八、建议下一步（按优先级）

1. **不要**把本任务标记为“已修复”。正确状态是：**阻塞在宿主契约**。
2. 若要继续，先落地第五节 H1（最小）—— 需要改宿主 `dsh-system-prompt`，属于**宿主补丁/上游贡献**范畴，需用户拍板是否走非出厂补丁路线（12-03 那条已被证明可行）。
3. 若决定暂不走宿主补丁：应把 `lib/injection/independent-delivery.js` 及其 3 个伴生模块（`delivery-recovery.js` / `delivery-history.js` / `delivery-compaction.js`）标注为**「待宿主契约」的 dormant 模块**，避免下一个人再次把它当成“接线 bug”反复调查。本报告第三节的扫描证据可直接作为该标注的依据。
4. 更正任务简报的基线：export = **43**（非 29）。

---

## 附：本报告引用的宿主行号（本机 asar 实测，非 0.3.0-rc.4 简报行号）

| 位置 | 行号 | 内容 |
|---|---|---|
| `dsh-system-prompt/lib/index.js` | 403-410 | `resolveContext()`：只调 `entry.text(context)` |
| 同上 | 356-359 | `joinContextSections()`：runtime-context 整串拼装 |
| 同上 | 371-376 | `renderContextSections()`：命名段在此产生，**不回传 provider** |
| 同上 | 598-724 | `assemble()`：第 683 行拼 `contexts` |
| 同上 | 565-587 | `refreshContext()`：admission 帧重解析 context |
| `dsh-agent-loop/lib/index.js` | 436-443 (`dsh-agent`) | `assembleContextFor()`：**context 全部来源** |
| 同上 | 714-718 | 第 1 次 `text()` |
| 同上 | 727 | proposal `project()` |
| 同上 | 775-778 | `step/start` 提交 |
| 同上 | 859-862 | 第 2 次 `text()` |
| 同上 | 874 / 878 | runtime-context 提交点 |
| 同上 | 880-883 | `buildRequest` |
| 同上 | 885 | `agent/assistant-stream`（:874 之后最近钩子） |
| 同上 | 1006-1010 | `agent/request` waterfall（:874 之后、:880 之前） |
| `dsh-session/lib/index.js` | 519-531 | `assertMessageEventShape`：plugin 自建消息必过此校验 |
| `dsh-session-store/lib/index.js` | 854-856 | `appendPluginRecord`（仅此包导出，文档限定 experimental 调用） |
| `dsh-llm/lib/index.js` | 289-294 | `createUserMessage`（深冻结，不可事后改 `source`——实测 `TypeError`） |

（完）