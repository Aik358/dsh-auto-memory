# 语义唤回投递路线 · 全面调查报告

> 结论先行：**思路 A（子智能体）不可行；思路 B（后台任务/命令）可行，且不需要「后台任务」这个对象。**
> 真正可行的形态是「**自定义 source.kind + agent/pre-step 追加**」，有官方 time-context 作范式，纯插件 API，不碰宿主。

生成时间：2026-12-23 01:20 (Asia/Hong_Kong) · 宿主 DSH 0.3.0-rc.4 · 取证方式：asar 源码只读

---

## 0. 问题与判据

### 要解决的问题
`RuntimeContextProjection.project()`（`dsh-agent-loop/src/runtime-context.ts`）用 `deepEqualJson(previous, sections)` 比较**整个 sections 数组**。
任一 `systemPrompt.context()` 贡献变化 ⇒ 所有未变贡献随新快照重投（`surfaceOp:'append'`，旧快照累积到 compaction）。
本插件把「常量（记忆系统说明）」与「变量（语义唤回）」混在同一个 `dsh:auto-memory-pre` context 里 ⇒ 变量一变，整份 ~78,861 字符快照重发。

### 两条硬约束（用户裁定，不可违反）
1. **所有用户下载后都能自动应用补丁**
2. **补丁不影响升级 DeepSeek Harness**

这两条直接否决了「打宿主补丁」路线（详见 §5）。

---

## 1. 思路 A（子智能体）—— 不可行

### 1.1 决定性否证

```
dsh-subagent/src/manager.ts:1338
  this.sendWaking(parent, message, parent.status === 'idle' ? 'queue' : 'steer')
```

`notifySettlement` 里：
- `delivery === 'caller'` ⇒ **`:1324` 直接 return，根本不往 parent surface 写消息**
- `delivery === 'parent'` ⇒ 走 `:1338` `sendWaking` → `:859-860` `parent.steer()` / `parent.followup()`（wake=true）

**⇒ 「不唤醒 parent」与「结果进 parent surface」在同一 API 上互斥。** 没有第三条路。

### 1.2 成本实测

| 项 | 结论 |
|---|---|
| 一次 spawn | 新建 Session + 新 Agent（`manager.ts:888-899`），child 自跑 turn 到 idle |
| 每 step | 一次模型请求（`agent.ts:461-472`），工具循环则 ×N step |
| 回投 | 1 条 settlement user 消息 → **唤醒 parent 一个 turn** |
| **每次唤回总成本** | **≥2 次模型往返**（现方案 0 次） |

**额外放大**：子代理 `composeFrom(childCtx, parent.ctx)`（`child-agent.ts:196`）继承 parent 的插件组合；
本插件 `ctx.systemPrompt.context` 注册在根 ctx（`lib/index.js:24922`），`text()` 只判 `context.agent`，
**没有 `origin === 'subagent'` 守卫**（grep 0 命中）⇒ 子代理自己也渲染同一份 78,861 字符快照。
**成本不是 2 次往返，而是 2 份大 prompt。**

### 1.3 「伪造 agent message」契约上不合法

- **机制可写**：`session/src/validation.ts:308-312` 对 user/message 的 source 只校验 `kind` 是非空字符串
- **但归属被信任**：
  - `dsh-experimental-auto-review/src/index.ts:226-230` —— 仅当 `source.kind === 'agent-message'` **且** `senderSessionId === header.parentSession` 才当作「委派父代理的指令」
  - `dsh-client-ui-chat/.../turn-trigger.ts:53-56` —— `agent-message` 渲染为「Agent 消息」
- **规约**：`dsh-doc/references/practices.md:1/5/18/21` —— 日志是唯一真源、他版本会读你的数据、用最弱的机制、`appendPluginRecord` 保留给实验包

⇒ 第三方**可以**自定义 source.kind（time-context / plan-mode / goal 均如此），但**不得冒用别人的 kind + senderSessionId**。

### 1.4 两条硬约束同时不满足

| 约束 | 是否满足 | 原因 |
|---|---|---|
| 装完自动生效 | ❌ | 需 provider 已注册（`index.ts:638-644`）、session persistence（`manager.ts:1566-1574`）、sessionQuery（`:1578-1587`）、精确存活 parent（`:283-285`） |
| 不影响升级 | ❌ | 只能靠伪造 `agent-message`/`subagent-settled` 归属才能绕开唤醒，而宿主已按归属做语义判定 |

**裁定：A 不可行。**

---

## 2. 思路 B（后台任务/命令）—— 可行，但形态被简化

### 2.1 你的五个疑点：在 pre-step 范式下全部不成立

| 你的疑问 | 裁定 | 依据 |
|---|---|---|
| 能否纯代码后台跑 | **根本不需要后台**——计算发生在 pre-step 内 | `agent.ts:335` |
| 常驻 vs 达阈值现开 | **都不需要**。真正要选的是「何时重算唤回」 | 见 §3.3 |
| 常驻任务能否不中断地回报 | **不需要**——「回报」就是 append 的那条消息 | `agent.ts:452-454` |
| 纯代码能否跑出后台任务 | **问题消失**。若仍要留后路：`ctx.llm.stream()` 有官方先例 | `compaction-basic/src/summarizer.ts:140` |
| 思维链监听 / 同工作区匹配 | **不需要**。hook payload 直接给 `agent`，`agent.session.id` 即当前会话 | `runtime-types.ts:351` |

### 2.2 地基：pre-step 追加的消息确实进入**当前**请求（已双重核实）

```
agent.ts:446-455
  for (const message of decision.messages) {
    if (message.source.kind === 'runtime-context') {
      ... snapshot 去重分支 ...
    } else {
      this.session.append('user/message', message, { surfaceOp: 'append' })   // ← :452-454
    }
  }
agent.ts:461   const request = this.buildRequest(...)      // ← append 在前
agent.ts:710   const boundaryMessages = session.deriveMessages()
```

`deriveMessages()` 的增量链路（`session-store/src/index.ts`）：
- `:481-494` `commit()` → `log.push(event)` + `surfaceManager.validateNext(event)`
- `:573-594` 按 `surface.contentGeneration` 与 `derivedNodes` **增量**扫描 `surface.nodes`
- `surface.ts:120-134` 直接返回 `user/message.data`

**⇒ append 发生在 `buildRequest()` 之前，`deriveMessages()` 会把它纳入 ⇒ 进入当前这次模型请求。**

> **第三方独立复核（GPT-6.2 Sol，DSH 0.3.0-rc.4，静态核实）**：
> 地基 #3/#4 **成立**。它给出的完整链路：
> `agent.ts:445–461` → `session-store/index.ts:367–379、481–494`（同步 `log.push`）→ `surface.ts:398–401、415–428`（同步追尾，append plan `:217–218、251–252`）→ `session-store/index.ts:573–598` → `session/surface.ts:120–134`（直接返回 `user/message.data`）→ `agent.ts:710–724`（填入当前请求）。
> 并指出：**实际导出的 `lib/index.js:871–879` 明确有非 runtime-context 的 `else append`**，可排除「旧调查称丢弃」的误差。
> 关于主张 #4：`custom kind` 只要求非空字符串；`runtime-context.ts:21–27、46–65` 只认保留 kind；`renderContextSections` 从 `assembly.contexts` 而非消息生成。
>
> ⚠️ 该复核者的完整报告**因 `PI_AI_ERROR` 中断**，上述为其中断前已交回的部分；compaction 边界、多插件注册顺序等项**仍属未证实**。

### 2.3 关键机制：自定义 kind 不进 sections 数组

`runtime-context.ts:21-27` 只认**保留 kind**；`renderContextSections()` 从 `assembly.contexts` 生成，**不是从消息生成**。
⇒ 自定义 `source.kind` 的消息**完全不触发** `project()` 的整数组 deepEqual。

**这就是「常量永不重投」的机制来源。**

### 2.4 官方范式：time-context（逐行对账）

| 要素 | 行号 | 说明 |
|---|---|---|
| 不注册 systemPrompt | 全程 `systemPrompt` **0 次** | 不进 sections |
| 节流 | `:193-198` | `refreshIntervalMs` 默认 600,000；未到间隔 `return decision` 原样返回 |
| 改写 messages | `:214-224` | `{...decision, messages: [...decision.messages, createUserMessage({...})]}` |
| 注册方式 | `:183-186, :225` | `ctx.on('agent/pre-step', ..., { prepend: true })` |
| 投影回读 | `:142-181, :192` | `sessionProjections.register` + `apply(state, event)` 纯事件流回放 |
| `inject` | `:47` | `['agents', 'sessionProjections']` |

**第二例交叉验证**：`dsh-latest-reminder/src/index.ts:86-93` 同为 `prepend:true` 形态。

### 2.5 route A 的「零往返通道」结论与本方案一致

eval-route-a 独立指出：零往返的合法通道是 **自定义 source.kind + `agent.inject()`**（`runtime-types.ts:263-271`；`agent.ts:185-187` → `send(input,'next-step',false)`），
**不是子代理**。这与本方案同源——只是我们选择在 pre-step 里直接 append（比 inject 更确定，因为 inject 在 pre-step 内会排到**下一个** step，claim 早于 hook）。

---

## 3. 施工方案

### 3.1 建议架构

```
ctx.interval（后台，纯代码，不阻塞请求）
    → 算语义唤回 → 写内存缓存 { version, text }

agent/pre-step（每 step，prepend: true）
    → 读缓存
    → version 未变 ⇒ return decision（零 append）
    → version 变了 ⇒ 追加一条 user/message（自定义 source.kind）
```

### 3.2 三条必须遵守的约束

**① 必做内容级节流（硬性，否则必翻车）**
`agent.ts:332-335` 的 `while(true)` **每 step 调一次** `preStep`。无节流 ⇒ 每 step append 一条 ⇒ 日志线性膨胀。
节流键建议用 `(memoryVersion, turnId)` 或内容 hash。time-context 的 `:193-198` 就是先例。

**② 无自动 supersede —— 这是本方案的主要已知缺陷**
`project()` 只认 `kind === 'runtime-context'` ⇒ 自定义 kind 的旧唤回消息**不会被自动替换**，
历史里会累积 N 条旧唤回，只能依赖 compaction 回收。**必须提前向用户说明这一成本。**

**③ GUI 渲染已有显式兜底（已证实可行）**
`dsh-client-ui-chat/src/client/chat/turn-trigger.ts:44-88` 的 `switch(kind)`，
**`:83-85` `default:` 分支注释原文：「Custom sources remain visible without attributing unrecorded identity or success.」**
⇒ 自定义 kind 不会消失、也不会被错误归因。

### 3.3 「常驻 vs 达阈值现开」的真实权衡

| 方案 | 优点 | 缺点 |
|---|---|---|
| **A. ctx.interval 后台预计算**（推荐） | 不把检索延迟压进请求关键路径 | 常驻占资源；`ctx.interval` **全仓无 in-tree 消费方**（契约存在但无先例可抄） |
| B. pre-step 内同步计算 | 实现最简 | 检索延迟直接加在每次模型请求前 |
| C. 达阈值时现开（`agent.runMaintenance`） | 有 in-tree 消费方（`agent.ts:201-222`，idle 时跑，不产生模型调用） | 时机控制复杂 |

**建议 A**：`ctx.interval` 只做「算 → 写缓存」，pre-step 只做「读缓存 + 判定 + append」，两者解耦。

### 3.4 compaction 之后的失效模式（我自行查证）

**这是最需要警惕的一条。**

- `surface.replaceGeneration`（`surface.ts:258`）在 replace 时变化
- replace 必须用 `sourceEventSeqs` **覆盖全部被 shadowed 节点**，否则 `:350` 抛错
- `compaction-basic/src/index.ts:252/262/280` 用 `replaceGeneration` 判断是否已替换

**风险**：旧唤回消息被 compaction 压缩掉后，插件的本地缓存若「以为已投过」就不再投 ⇒ 模型这一轮拿不到唤回。

### ✅ 已查证：这个问题**有解**，且是官方 API

`dsh-session/src/surface.ts:251-261` 公开暴露 `SessionSurface`：

```ts
export interface SessionSurface {
  /** Current surface event sequences in model-visible order. */
  readonly nodes: readonly SessionSeq[]          // ← :254  模型可见序列
  readonly systemNodes: readonly SystemSurfaceNode[]
  /** Monotonic count of committed positional replacements. */
  readonly replaceGeneration: number             // ← :258  每次 replace 递增
  /** Monotonic count of committed replacements and plugin-owned message changes. */
  readonly contentGeneration: number             // ← :260  replace + 插件消息变更
}
```

**⇒ 插件可以自己判断，不需要任何额外记账：**

```js
// 在 pre-step 里，判定「我上次投的那条消息还在不在」
const surface = agent.session.surface
const stillVisible = surface.nodes.includes(lastInjectedSeq)
// 若 false ⇒ 已被 compaction 吃掉 ⇒ 必须重投
```

`nodes` 是 **`readonly SessionSeq[]`**（`:254`），注释原文是「Current surface event sequences **in model-visible order**」——
它**只含当前可见**的节点，被 replace shadow 掉的 seq 不在其中。这正是判定依据。

**这条机制同时解释了 `runtime-context.ts:57-65` 压缩后清 `retained` 的行为**：
官方自己也是用「还在不在 surface 上」来决定要不要重投，而不是靠本地计数器。

### 第三方独立印证（GPT-6.2 Sol，DSH 0.3.0-rc.4）

复核者给出三条结论，与我的判断**完全一致**，并补上了我漏掉的**官方先例**：

1. **`surface.nodes.includes(seq)` 可用于判定** —— `nodes` 是当前模型可见事件序号，无专用单序号查询方法；
   实际替换代码 `dsh-session-store/lib/index.js:156–165` 用 `state.nodes.splice(...)` 移除旧序号并插入新序号。
2. **`sessionProjections.apply()` 能看到 replace 事件** —— `dsh-session-data/lib/index.js:135–159` 把已提交事件**原样**交给 `apply(state, event)`，**不按消息类型筛选**；
   且 **`replace` 不是独立事件类型**，而是携带 `surfaceOp: { op: 'replace', ... }` 的普通事件。
3. **★ 官方自己就是这么做的**（这是我此前未找到的关键先例）：
   `dsh-agent-loop/lib/index.js:337–356` —— 官方 runtime-context 恢复时用 **`new Set(session.surface.nodes)`** 核对自己的 `event.seq`；
   运行中监听替换事件，若 `sourceEventSeqs` 包含保留的序号，就**清空 `retained`**。

**⇒ 本方案要实现的「消息还在不在」判定，与官方 runtime-context 的做法**逐行同构**。**
这大幅降低了实现风险：不是发明新机制，而是复制官方已在生产使用的机制。

**复核者的可操作建议（采纳）**：
> 保存 `session.append(...)` 返回的 `event.seq`，在决定是否重投时直接查 `surface.nodes.includes(seq)`；
> **不要仅凭 generation 变化判定这条消息已被替换**。

**注意边界（复核者明确）**：`includes(seq)` 只能判断消息**是否仍在 surface 上**，
**不能判断压缩摘要是否保留了原文语义** —— 若需要语义保真，得另做（但这超出本方案范围）。

---

**⇒ §3.2 的约束②（无自动 supersede）实际上比原先判断的轻**：
旧唤回消息确实会累积（只能靠 compaction 回收），
但插件**完全能感知**自己的消息是否还活着，从而正确决定是否重投。
误判风险由此消除。

---

## 4. 与既有工作的一致性核对

| 既有结论 | 本报告 |
|---|---|
| P1-2 五条通道证伪（text()/patch/inject/空串/子代理） | ✅ 一致。本方案是**第六条**，不在那五条之内 |
| 「子代理会唤醒 parent 且一次完整往返」 | ✅ 一致，且补充了「子代理也渲染同一份大快照」 |
| `systemPrompt.section()` 是唯一按名去重通道 | ✅ 一致，但**不适合**本场景（进 system prompt 会击穿前缀缓存） |
| pull-only 是唯一 O(1)/帧 | ⚠️ **需修订**：pre-step + 自定义 kind 也是 O(1)/帧（未调用帧 append 为 0），且保留了自动唤回能力 |

---

## 5. 为什么仍不走「打宿主补丁」

本机 exist 的实证：
```
~/.dsh/profiles/desktop/package.json:
  "@deepseek-ai/dsh-agent-loop": "file:.../cadence-v1-1a06d459"
实测：该目录**空**（无 package.json）
签名：原生 asar sha256 = 0fd3fdba…  vs  补丁期望 f09f6081…  ⇒ 不匹配 ⇒ 静默回落原生
```
**宿主一升级，补丁就失效且不报错。**对分发给很多人的社区插件不可接受。

而本方案（pre-step + 自定义 kind）**只依赖纯插件 API**，不碰宿主代码 ⇒**两条硬约束同时满足**。

---

## 6. 待定 / 未证实

| 项 | 状态 |
|---|---|
| 地基：pre-step append 进入当前请求 | ✅ **已双重核实**（我与 Sol 各自读码，链路一致） |
| 自定义 kind 不进 sections | ✅ **已核实**（`runtime-context.ts:21-27` + `renderContextSections` 从 assembly.contexts 生成） |
| GUI 渲染自定义 kind | ✅ **已核实有显式兜底**（`turn-trigger.ts:83-85` `default:` 注释） |
| compaction 后「我的消息还在不在」 | ✅ **已核实有解，且有官方先例**：`surface.nodes.includes(seq)`（`surface.ts:254`）；官方 runtime-context 自己就用 `new Set(session.surface.nodes)`（`agent-loop/lib/index.js:337-356`） |
| `ctx.interval` 在插件的实际可用性 | ⚠️ 契约存在（`cordis-plugin-timer`，`dsh-base/cordis.patch.yml:24-25` 默认装配），但**全仓无 in-tree 消费方**，需实测 |
| 前缀缓存是否真的不被尾部 append 击穿 | ⚠️ 理论成立，**需按 adapter 实测**（不同 provider 行为可能不同） |
| 多插件同时注册 pre-step（`prepend` 顺序） | ⚠️ 未查证（已知官方 time-context 与 latest-reminder 都用 `prepend: true`） |
| 四项 Session 原型断言 | ✅ **已实测**（真实 Session API PASS=9/0）；完整 Agent `buildRequest()` 仍未覆盖 |

---

## 7. 建议的下一步

1. **四项 Session 断言原型已完成**：见 §8；完整 Agent `buildRequest()` 路径仍待单独验证。
2. **验证 `ctx.interval` 可用性**（架构 A 的前提；若不可用则退回 pre-step 内同步计算）。
3. **实测前缀缓存**（选一个 adapter，对比尾部 append 前后的 cache hit）。
4. 根据这两项结果再定正式施工方案，届时再决定是否改动 `lib/index.js`。

**本报告只出方案，未改任何产品代码。**


## 8. 原型实验结果

> 状态：**已验证**。执行者 GPT-6.2 Sol（`sol-experiment`），Lead 出规格与验收。

### 8.1 实验规格（Lead 定，Sol 执行）

测试文件：`tests/smoke/smoke-test-pp-prestep-independent-kind.mjs`（**新建**，不改任何已有文件）

| # | 已验证断言 | 负路径（实测） |
|---|---|---|
| 1 | 自定义 kind 消息出现在真实 `session.deriveMessages()`；`source.kind` 保留 | 空 session 不派生该消息 |
| 2 | 同版本连续调用时第二次真实 `append()` 调用数为 0 | 版本变化后 append 调用数增加 1 |
| 3 | 真实 `append()` 返回的 seq 位于真实 `surface.nodes` | 未知 seq 不在 nodes 中 |
| 4 | 真实 replace 并以 `sourceEventSeqs` 覆盖旧 seq 后，旧 seq 不在 nodes 中 | replace 前 includes 为 true，replace 后为 false

验收命令：`node tools/run-smoke.mjs --filter=pp-prestep`

### 8.2 已由 Lead 独立核实的前置（供对账）

| 项 | 证据 |
|---|---|
| `append()` 返回含 `seq` | `dsh-session/src/session.ts:155` 注释原文「@returns the logged event — its assigned `seq`/`time` plus the SNAPSHOT」 |
| `surface.nodes` 是模型可见序列 | `surface.ts:252-261`，注释「Current surface event sequences in model-visible order」 |
| replace 用 `splice` 移旧插新 | `dsh-session-store/lib/index.js:156-165`（Sol 复核确认） |
| 官方自己就这么做 | `dsh-agent-loop/lib/index.js:337-356`，`new Set(session.surface.nodes)` |

### 8.3 实验前基线（Lead 记录，用于判定 Sol 是否越界改动）

```
lib/index.js    bytes=2,236,713  lines=31,499  sha256=99d5b7cb238f820752899341d569e3194fa601016309efb93143547c4cf71c8c
本报告 doc      bytes=17,812     lines=308     sha256=bd568614f7a53a682561574115802c4328a9558da5376ffbec9dc6b0bf9b6ab8  （实验开始时；本文件本身允许追加，不作为越界判据）
lib/ 已跟踪文件  零改动（git status --short -- lib/ 无非 ?? 行）
```

**判定规则**：实验结束后 `lib/index.js` 的 sha256 必须**逐字节等于**上述基线；否则视为越界改动，实验作废。

### 8.4 结果

测试文件：`tests/smoke/smoke-test-pp-prestep-independent-kind.mjs`。使用已编译的 DSH 0.3.0-rc.4 Session 包，实例由 `new SS.Session(data, 'create', [])` 构造。若固定 Temp 解包目录不存在，测试会运行 `node tools/extract-asar-libs.mjs` 生成依赖。四条主张均通过真实 Session API 执行，且每条均有负路径。

实测断言输出：**PASS=9 FAIL=0**（包括 custom kind 消息进入派生消息、kind 保留、空消息负路径、同版本二次 append=0、版本变化重新 append、seq 可见性正负路径、replace 前后可见性）。

复算命令：`node tools/run-smoke.mjs --filter=pp-prestep`。runner 汇总 **PASS 1 / FAIL 0 / TIMEOUT 0 / FLAKY 0**，exit code **0**。

实验没有证伪前置调查的四条主张。它未覆盖完整 Agent `buildRequest()` 路径。`ctx.interval` 的实际可用性/生命周期，以及尾部 append 对具体 adapter 前缀缓存命中率的影响，仍未证实。

### 8.5 新增工具：`tools/extract-asar-libs.mjs`

为了让普通 Node 进程能 import 宿主已编译的真实包（普通 Node **不支持 asar 虚拟路径**），新增了提取器：

| 项 | 值 |
|---|---|
| 输入 | `G:/dsh_desktop/resources/app.asar`（只读） |
| 输出 | `C:/Users/JH Z/AppData/Local/Temp/dam-asar-extract/node_modules/`（可清理） |
| 范围 | 顶层 `node_modules` **与** `dsh/node_modules` 两处（依赖分散） |
| 产物 | **8,905 文件 / 129.7 MB** |
| 只读纪律 | 只读 asar，只写临时目录，**不碰仓库任何文件** |

验证：`@deepseek-ai/dsh-session/lib/index.js` → 27 exports；`@deepseek-ai/dsh-session-store/lib/index.js` → 10 exports（含 `Session`）。

测试套件内置了「若临时目录不存在则自动调用该提取器」的前置（`tests/smoke/smoke-test-pp-prestep-independent-kind.mjs:10-13`），换机器可复现。

---

### 8.5 关于 `lib/recall-quote.js` 的澄清（避免误判为越界）

`git status` 里有一条 `?? lib/recall-quote.js`。经查：**mtime = 2026-11-24 14:34，是历史遗留的未跟踪文件**（内容为「原话定位」模块，`lib/index.js` 中 0 引用），
**不是本次实验产生的**。记录在此以免后续被误判为 Sol 越界改动。

