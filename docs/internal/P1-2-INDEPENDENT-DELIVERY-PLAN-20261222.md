# P1-2：记忆正文独立投递施工纲要（只读测绘）

- 工作树：`D:/dsh-auto-memory`，`release/3.4.10`，HEAD `6c1018ce`。参照树 `D:/dam-release-3.4.10` 未写入。
- 本稿是施工方案，不包含本次代码修改或测试执行。唯一产物是本 Markdown。
- 推荐目标：独立投递 main memory 与 M6 reference-tail channel；对已分区请求，admission render 不再把这两个 channel 放进 runtime-context。proposal render 继续为 pre-step 提供正文，未分区调用沿用现有正文行为。
- 不推荐 500 字哨兵。shared 是命名 section 数组，目标 fixture 的 shared 为 `[]`；把填充文字放回 runtime-context 只会让模型读到一份额外文本。

## Q1. `smoke-test-inject-frame-fidelity.mjs` 完整测绘

套件有 **21 个可执行断言调用点**。脚本自己用 `ok()` 累计 PASS/FAIL；第 15 行的 `ok` 是定义，不计作断言。T4 在源码中复用同一标签，下面分为 T4-a/T4-b 便于逐条说明。T6 与 T6-a 至 T6-d 分别是运行行为和静态守卫。

| 编号 | 断言内容与取值方式 | runtime-context 正文依赖 |
|---|---|---|
| T1-a | 第一次 proposal 的 `draftText` 为空；通过 fixture 的 `mainText(draftSections)` 取值。`tests/smoke/smoke-test-inject-frame-fidelity.mjs:31`：`ok(a.draftText === '', ...)` | 依赖 proposal section 不含旧正文；是 runtime-context 路径的负路径 |
| T1-b | 第一次准入投影是 full 且 first-post 与 retained bytes 相同。`:32`：`ok(isFull(a) && a.firstPostText === a.text, ...)` | 是；`text` 和 `firstPostText` 都从命名 context section 读 |
| T3e-a | 下一工具步 proposal 只读上一份已投主面。`:33`：`ok(b.draftText === a.text, ...)` | 是；比较的是两帧命名 section 文本 |
| T3e-b | 同 turn 非真人下一步为 run-slim 且没有 event marker。`:34`：`ok(b.kind === 'run-slim' && !b.text.includes(markers.event), ...)` | 是；`kind` 从 `mainText` 结果内的 marker 分类 |
| T2-a | 首次真人请求的 proposal 不提前消费完整版。`:38`：`ok(h1.draftText === '', ...)` | 是；检查 proposal section 当前为空 |
| T2-b | 首次真人准入投影含完整正文 marker。`:39`：`ok(isFull(h1) && h1.text.includes(markers.full), ...)` | 是 |
| T3-a | 第一条真人请求的准入文本与投影逐字节一致。`:40`：`ok(h1.firstPostText === h1.text, ...)` | 是 |
| T3-b | 第二条真人请求的 proposal 保留上一份完整正文。`:41`：`ok(h2.draftText === h1.text, ...)` | 是 |
| T3-c | 新请求的定稿不同于旧 proposal，且定稿与投影一致。`:42`：`ok(h2.firstPostText === h2.text && h2.text !== h2.draftText, ...)` | 是 |
| T3-d | 同 turn 相邻第二条真人请求为 human-slim 且含 event marker。`:43`：`ok(h2.kind === 'human-slim' && h2.text.includes(markers.event), ...)` | 是 |
| T4-a | 31 个请求中除规定的完整帧外，其他均为 run-slim。`:51`：`ok(unexpected.length === 0, ...)` | 是；`r.kind` 取自 main section 文本 |
| T4-b | 完整帧恰落在第 1/11/21/31 个请求。`:52`：`ok(fullAt.join(',') === '1,11,21,31', ...)` | 是 |
| T5-a | 稀疏模式的 proposal 保留旧正文，准入文本可复读。`:56`：`ok(slim.draftText === first.text && slim.firstPostText === slim.text, ...)` | 是 |
| T5-b | 实际准入为 slim。`:57`：`ok(slim.kind === 'run-slim' && slim.text.includes(markers.slim), ...)` | 是 |
| T6(run) | slim 实际正文含四个维护/检索工具名。`:59`：`ok(guideTools.every(n => slim.text.includes(n)), ...)` | 是 |
| T6-a | 源码有 `snapshotSlimMaintain` key。`:65`：`ok(/snapshotSlimMaintain/.test(SRC), ...)` | 否；直接搜索生产源码 |
| T6-b | 该 key 有真实文案。`:67`：`ok(!!keyM, ...)` | 否；直接读源码匹配 |
| T6-c | key 文案含全部四项维护指引。`:72`：`ok(miss.length === 0, ...)` | 否；读源码内的文案字面值 |
| T6-d | 该文案确实 push 进 slim 输出链。`:77`：`ok(pushed, ...)` | 否；源码结构守卫 |
| T7-a | 至少 8 个完整/精简出口共用 finalize，且存在 delegate。`:91`：`ok(wrapped >= 8 && delegates, ...)` | 否；抽取决策源码后作结构检查 |
| T7-b | 没有裸绕过 finalize 的 renderer 出口。`:92`：`ok(rawExits === 0, ...)` | 否；抽取决策源码后作结构检查 |

### 数据源和 harness

- 测试调用 `startDeliveryHost()`，再由 fixture 的 `assemble()` 调每个真实注册项的 `def.text(context)`；`mainText` 只按 section 名取值。`tests/lib/delivery-step-fixture.mjs:134-140`：`map(def => ({ name: def.name, text: def.text(context) })).filter(section => section.text)`、`sections.find(s => s.name === dynamicName)?.text || ''`。`dynamicName` 是 `dsh:auto-memory-pre`（fixture:13）。
- `draftText` 在 proposal assemble 后读 section（fixture:156-158）；`firstPostText` 与 retained text 在 step/start、重新 assemble 和消息事件发出后读（fixture:165-178、190-194）。因此既有 21 条的正文观察目前来自 runtime-context 的 named section；并非每条都直接调用 production callback。
- 行为 harness 没有用 `new Function` 重写决策或 renderer。fixture:27-29 写明加载整个插件并调用 public `apply()`；fixture:66 动态 import `tests/lib/audit-engine.mjs`；audit-engine:7-15 读取完整 `lib/index.js`、只把相对 import 改为原模块 URL、写临时 `.mjs` 并动态 import，audit-engine:17 导出真实 `apply`、`MemoryEngine`。fixture:81-94 传入的是模拟 Cordis ctx 并捕获真实注册项，fixture:159-162 调真实注册的 pre-step hook。
- 结论口径：真实插件 `apply()`、context renderer、pre-step callback 和生产模块被执行；Cordis/agent-loop/session event append 的外围调度由 fixture 模拟。只有 T7 的结构守卫对源码切片，不运行该片段。
- fixture 已有非 runtime-context 消息的事件分派：fixture:173-178 对 `source.kind !== 'runtime-context'` 的消息调用 `emit('user/message', msg)`。因此增加 auto-memory source event 可由现有事件日志观察。
- 已知回归 9 条原因为 `mainText` 仅读 named section；改成 source-only 后回退读消息时，这九个输出观测点是 T1-b、T3e-b、T2-b、T3-c、T3-d、T4-a、T4-b、T5-b、T6(run)，对应上表行。该回退需以当前 channel 的 source event 为优先，避免 retained section 让断言读到旧帧。

## Q2. 其他受影响 smoke 套件

计数口径：表中是断言调用点，排除 `ok/eq` helper 定义；包含裸 `assert(...)`。`delivery-request-scope` 有 21 个静态调用点，line 34 的 loop 每次执行 4 次，故一轮动态断言数为 24。batch3-cb 的 regex 会把 `function ok` 定义计入，24 命中中 23 个是可执行调用点；inj4/tiered/p6a 也按同口径列净调用点。

| 套件 | 断言调用点 | 依赖方式 |
|---|---:|---|
| `smoke-test-batch3-cb.mjs` | 23 | 直接真实 apply 后调用 `memCtx.text({agent})`；验证长度、memory 标签、首尾、检索指引、同 callback 幂等、不同 session 不串味。核心证据：`tests/smoke/smoke-test-batch3-cb.mjs:69-95`，其中 `out = String(memCtx.text(...))` 与 `out.length > 500`；M1 变异在 :109-114。它没有 pre-step session-loop。 |
| `smoke-test-step-granted-fidelity.mjs` | 29 | 从生产决策段切片并用 `new Function` 执行，合成 session events，比较同请求两帧的 `text` 和 grant 数；:126-145 是 render/result harness，:160-234 是行为断言。不是直接读取真实 context callback。 |
| `smoke-test-tiered-cadence-runtime.mjs` | 20 | 源码抽取 tiered decision/helper，合成快照检查 full/slim cadence 与同 step 续帧；T8 原注释见 :169，行为断言 :172-184。 |
| `smoke-test-inj4-slim-throttle.mjs` | 15 | 抽取/运行主 renderer 决策，检查 full/slim节奏与 slim 输出；源码评论明确空串会形成零注入，:14-20；行为断言 :156-187。 |
| `smoke-test-independent-delivery.mjs` | 67 | 直接测 `independent-delivery.js` 的 carrier partition、user/message event、clear、redelivery、receipt；不是 live `text()` 读数。常量/调用见 :9、:52-61、:291-315。 |
| `smoke-test-delivery-recovery.mjs` | 101 | 直接测 staging、session event/recovery、同 step retry；用 `source.kind='auto-memory'` 构造 event。证据 :58、:142-168、:197-215。 |
| `smoke-test-delivery-history.mjs` | 31 | 直接测 history page：兼容 runtime-context 和 auto-memory，按 channel 识别 main/M6，读取 reason/receipt；证据 :26-47、:50-70。 |
| `smoke-test-delivery-compaction.mjs` | 39 | 直接测 compaction event fold 对 shared/dedicated channel 的保留与清除；证据 :1、:6-19、:68-74、:101-118。 |
| `smoke-test-delivery-request-scope.mjs` | 21 静态 / 24 动态 | 直接测 request boundary key、human input 分类、`retainedSection` 历史投影；当前测试的 snapshot 样例主要是 runtime-context。证据 :13-27、:30-49。 |
| `smoke-test-m63.mjs`（若按现有 helper 一并迁移 M6 channel） | 29 | 直接调用 M6 `tailComponent().text()`，锁 provenance/tail marker 和同一次 pre-step 字节复读；:148-154、:183-200、:225-250。若只迁 main，M6 保持现状，该 suite 只作回归。 |
| `smoke-test-p6a-rules-layer.mjs`（边界项） | 124 | 读的是独立的 `dsh:auto-memory-pre-rules` **section** callback，不是 main context；:390-395。只迁动态 main/M6 时应保持不变。 |

全 smoke 的精确搜索中，`dsh:auto-memory-pre` 另外命中 `smoke-test-g4-whiteboard.mjs` 的两条注释（:77、:113）与 `smoke-test-r26-cross-layer.mjs` 的注释/结构说明（:359、:566），未见运行时读取 main callback。`.text(` 搜索中，除 batch3 main context 与 p6a 的 rules section，其他大多是 UI tree/HTTP Response 文本或 M6 tail；其依赖要按实际迁移的 channel 判断。

## Q3. 断言读 source event 的具体做法

- `mainText` 目前只读 `sections.find(name===dynamicName)?.text`（fixture:136），这是失败根因。改成 event-aware projection：优先查当前 session 的最后一条 `user/message`，要求 `data.source.kind === 'auto-memory'`、`channel === dynamicName`、`form === 'snapshot'`，再取 `source.sections` 中同名 `section.text`；若当前请求尚无独立 event，才回退到 passed-in sections。必须区分“没有 matching event”和“有 explicit empty/clear event”，不能让旧 section 覆盖 clear。
- 可复用 `retainedSection(events,name)`：`lib/injection/request-scope.js:56-93`。它按 `source.form === 'snapshot'` 过滤（:67-69），auto-memory 分支匹配 channel/name 并返回同名 section（:71-75），runtime-context 分支可回退共享 section、同时遵守 dedicated channel 优先语义（:76-90）。该 helper 返回纯字符串；fixture 如需区分“无事件”和“明确清空”，另检查是否存在对应 auto-memory event。
- source body 不应从 `content[0].text` 反推 section：partition helper 会加 system-reminder wrapper 与 invalidation 说明（`lib/injection/independent-delivery.js:96-109`）。旧断言比较 section 的正文 marker，故应读 `source.sections[].text`。
- Marker 是 fixture 哨兵而非 production 字面常量：fixture:7-12 声明 `fixture-history-full-body`、`fixture-full-card`、`fixture-human-slim-event`、`fixture-slim-snapshot`；fixture:112 把 slim marker 放入 `snapshotSlimNote` override，fixture:120-121 把 full/card/event marker 放进 `state.userText/eventCardsText/slimEventT1`。生产 renderer 消费这些字段：`lib/index.js:11417-11427` 写 slim event 行；:11498 写 slim note；:13837 写 event-cards；:14208 写 user memory。source sections 保留 rendered text，故 marker 随正文进入 auto-memory source。
- 只改 `mainText` 的事件回退，可让 21 条现有断言的语义和字面保持，但它本身不能证明“本次确实发出一条 auto-memory 消息”。必须新增断言：source kind/channel/form、section text 等于 proposal renderer 正文、每 request/channel 最多一条、admission runtime-context 不再带这两个独立 channel。

## Q4. 生产接线和字段/幂等设计

### Host append 行为与 `text()` 返回选择

- 安装包 `G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js:871-877` 以 `message.source.kind === 'runtime-context'` 分路：runtime-context 只令 `contextAdmitted` 成立，Host 追加 `runtimeContext.project(sections)`；其他 source 直接 `session.append('user/message', message, { surfaceOp:'append' })`。两种路径之间没有正文/字节比较。index.js:879 随后 buildRequest。故直接同时保留正文并追加 auto-memory 会有两份正文；最坏 `injectBudgetChars=8000`（lib/index.js:976）额外 +8,000 字符，约 +100%。
- 丙方案不成立：`partitionAutoMemoryContext(...).shared` 是 array of sections，不能作为单 context 的 string 返回；Host admission 还会再 `refreshContext()`，并依据已注册 callbacks 重建 `context`（asar agent-loop:858-862）。fixture 只注册 main + M6 contexts，section callback 是 no-op（fixture:68、87、94）；CHANNELS 包含这两项（independent-delivery.js:4-6），故 shared 为 `[]`。`batch3-cb` 的 `out.length > 500` 按 JavaScript UTF-16 `String.length` 至少需要 501 code units；用无意义 501 字符哨兵会真实进入模型上下文，属于额外提示噪音，不采用。
- 推荐 source-only 条件接线。proposal render 保留正文，让 pre-step 从 `decision.messages` 的 runtime-context sections 调 partition；partition 成功后记录 request key。Host admission render 对已分区 channel 返回空串，让 runtime-context 不再带该正文；未分区请求走现有正文路径。空串只用于“当前 request 已 partition”的 admission 分支，不能常态返回空。
- Suppression gate 要在 main text callback 的 retainedSection proposal 分支之前（当前 branch `lib/index.js:24944-24950`）。proposal 执行时 key 尚未 partition，仍能读到当前/上一帧正文；pre-step 后的 admission render 才命中 gate。若 source 缺失、key 为空、decision 被 reject、partition 无法从 proposal 找到非空 current channel，则不写 gate、继续返回原文。这样不会形成两边都空。
- `retainedSection` 与 partition 不能互换：`:24950` 是 proposal 阶段读历史；`partitionAutoMemoryContext` 对 pre-step 收到的当前 sections 做分拆。`request-scope.js:50-55` 注释说明 dedicated message 之后共享帧只管它仍拥有的 channel，且 empty dedicated snapshot 表示 explicit clear。

### 既有独立 source schema

| 字段 | 语义与读者 | 证据 |
|---|---|---|
| `kind:'auto-memory'` | 专用 source namespace；读取端按它把该消息与 runtime-context 分开。 | `lib/injection/independent-delivery.js:7,105-109`；`delivery-history.js:31`；`request-scope.js:71` |
| `channel` | 要替换/读取的 named context，当前可为 main `dsh:auto-memory-pre` 或 M6 `dsh:m6-reference-tail-pre`；按 channel 分账，不串频道。 | `independent-delivery.js:4-6,88-90,106`；`request-scope.js:71-74`；`delivery-compaction.js:9-18`；`delivery-history.js:31-37` |
| `form:'snapshot'` | 指明 message carries one complete channel snapshot，而不是增量；empty `sections` 是 explicit clear。 | `independent-delivery.js:106`；`request-scope.js:68-74`；`delivery-history.js:29-37` |
| `sections:[{name,text}]` | 按 channel/name 存储渲染后的 section 正文；history、recovery、compaction 和 retainedSection 都从这里取值。 | `independent-delivery.js:89-109`；`request-scope.js:69-90`；`delivery-compaction.js:12-18` |
| `reason:'human-input'`（可选） | 仅 main channel 在本次 accepted messages 含真人输入时加；history reader 用来记 trigger。 | `independent-delivery.js:86,92-107`；`delivery-history.js:69-70` |
| `autoMemoryDelivery`（可选 receipt） | versioned cadence/compaction receipt：`version, stepStartSeq, stepSeq, tier, trigger, waterBand, waterReset, compactionSeq`；不参与正文，供恢复与 history 诊断。 | `independent-delivery.js:103-107,118-127`；`delivery-recovery.js:169-173`；`delivery-history.js:50-70` |
| message envelope `role/id/content` | `createUserMessage` 负责合法 user message envelope；content 是 reminder wrapper + sections body；source 仍保留上面字段。 | `independent-delivery.js:96-109`；fixture helper `tests/lib/delivery-step-fixture.mjs:16-17` |

该 schema 是**生产代码里已实现、但当前未接线**的内部契约，不是只有 smoke 测试手工想出来的形状：partition 生产函数在 `lib/injection/independent-delivery.js:81-112`，实际 `createUserMessage` 调用在 :105-109；五个 delivery suite 对它做单元测试。当前 `lib/index.js` import 列表:228-240 未导入 `independent-delivery.js`；`lib/` 搜索 `kind:'auto-memory'` 的生产产出点为 0。新接线应沿用 schema，不要改为裸 text。

### 模块复用判断

| 模块 | 复用结论 | 依据/限制 |
|---|---|---|
| `independent-delivery.js` | 作为消息构造与 channel partition 基础复用；把 `partition.memory` 放入 `decision.messages`。 | `partitionAutoMemoryContext` :81-112 会复用 source shape、human reason、clear 和 visible-channel dedupe。它要求完整 `sections`、`accepted`、`createUserMessage`、`position`，且 `draftForStep` 只有在对应 step/start 已存在时才附 receipt（:43-48、:83、:103-109）。`appendAutoMemoryContext` :114-128 直接 `session.append`，pre-step 不应再自行 append，交给 Host 根据返回 decision 写事件。 |
| `request-scope.js` | 复用 request key 与历史 projection。 | 已在 index.js:233 导入；`engine.requestIdPre(agent)` :11583-84 委托 `deliveryRequestScope`。该 key 是独立消息幂等 key 的来源；不要直接借用 `_stepGrantedRequestKey`。 |
| `delivery-history.js` | 复用 read-side history/receipt 展示。 | index.js:238 导入，history route 在 :30286 调用。它不是消息构造器。 |
| `delivery-recovery.js` | 复用 cadence/receipt validator；当前导入存在，完整集成调用仍须核验。 | index.js:239 导入 `createDeliveryDraft/readDeliveryCadence`；本次全文件搜索只命中 import，没有实际调用点。receipt 定义在 module:143-173。 |
| `delivery-compaction.js` | 复用 compaction state read-side。 | index.js:240 导入；本次全文件搜索没有发现 `readDeliveryCompaction` 的其他调用点；module:6-20 支持 auto-memory source channel。它不是 producer。 |

### admission suppression 标记和负路径

1. 字段命名定为 **`st._autoMemoryPartitionKeyPre`**，放在 per-agent `engine.stateFor(agent)`。值为 `String(engine.requestIdPre(agent) || '')`。它表示 channel 已 partition 的 request；`_stepGrantedRequestKey` 表示 full snapshot grant replay（lib/index.js:25950-59），两者语义不同，不能共用。只在可靠 session、非 reject decision、key 非空、partition 消息/clear 处理成功后写入。
2. admission context callback 在 retainedSection 与正常 renderer 前比较当前 `requestIdPre(agent)` 和该字段。相等且 channel 已分出去时返回 `''`；不等或 key 为空时走现有返回路径。**插点为 `lib/index.js:24943` 后、:24944 的 proposal/retainedSection 条件之前**：此时 `st`、`_requestEventsPre`、`_scopePre` 已可用。这个 guard 必须位于 `injectEnabled` 总闸 `:24931-24933` 之后；总闸关闭时应直接返回 `''`，不读取/改写 partition state，以保留“单一开关只关这一条通路”的纪律（:24923-33）。request key 在同一 proposal/admission 两帧不变、跨 boundary 变化：request-scope.js:12-35；step-granted suite 对 `a.key === b.key` 作断言（:161、:173）。
3. 不在第一帧 suppression 后清除；多次 admission refresh 同一 key 都应继续为空。下一请求 key 改变后自然失效，单字段覆盖；agent dispose 跟随 runtime 清理。
4. 负路径用真实 fixture 构造未 partition/partition 失败与 reject decision：同 key 下 admission text 仍含 full marker，events 中没有 auto-memory source。正路径同一 key 的二次 hook/render 最多一条 source event。source message 创建失败时 fail-open，不能先写 suppression key。
5. 两边不空的证明：proposal 先于 pre-step，旧 key 不匹配，renderer 保留当前/上一正文；partition 成功后产生 source message 并写 key；admission gate 在 `retainedSection()` 前截断 shared channel。对 empty current section，应让 partition 生成显式 clear；对非空 current section，只有 source message 已在 returned decision.messages 或相同 channel 已保留且 visible 时才可写 key。

## Q5. 风险清单

**前置条件（已定解法，不作为未解风险）**：Host 安装的 `@deepseek-ai/dsh-llm@0.3.0-rc.4` root named export 包含 `createUserMessage`（asar `lib/index.js:2488`）；package manifest 暴露 root 与 `./message`（asar `package.json:16-27`），message 子入口定义 `export function createUserMessage`（asar `lib/types/message.js:53-57`）。当前插件 `package.json:55-60` 只列 cordis peer；步骤 2a 补精确 peer dependency，并让 audit-engine 临时副本解析该 peer，不 mock message factory。import smoke 通过后才做行为接线。

| 风险：可能怎么坏 | 提前判据 |
|---|---|
| 双投递：auto-memory 命中 Host agent-loop 的非 runtime-context append，runtime-context 仍由 context project append；模型读两遍正文。 | 目标 Host 原文:871-877 按 source 分路且不比较内容；fixture/event assertion 按 request+channel 统计 appended message，source-only 路径每个 moved channel 恰一条，runtime context 不含该 channel。预算上限由 index.js:976 的 8000 chars 给出。 |
| 注意力权重被重复正文扰动：同一 section 以 runtime-context 与 auto-memory wrapper 两种 source 连续出现，Host 没有“这两条是同一份”的提示。 | Host 原文:871-877 只按 `source.kind` 分路；source-level assertion 确认每个 request/channel 只在 auto-memory 出现一次，built request 字符计数不超该 channel 的一次预算。当前仓库未取得双份导致/未导致模型投诉的直接记录。 |
| proposal 缺正文：pre-step partition 只拿到旧/空 section，若仍设 suppression key，admission 也返回空，造成全丢。 | fixture 分别覆盖首个 human、run-slim、M6、空 clear；非空 source.sections 必含对应 marker；partition 找不到 current section时不设 key。fixture proposal/final 时序见 :156-178，main branch :24944-50。 |
| admission suppression 顺序错误：先执行 retainedSection，可能把 auto-memory 历史正文重新放回 runtime context；或 `requestIdPre` 两帧键不同，gate 漏掉。 | gate 必须排在 index.js:24944-50 的 retainedSection 分支前；双帧 key 相同、下一 request key 翻新（request-scope.js:12-35；step-granted suite :161/:173）。 |
| `shared` 误作 string：数组拼接/复用可能把别的 section 重复一次，或在 fixture 产出空串。 | assert `Array.isArray(partition.shared)`；fixture 仅注册 main/M6 且两者都在 CHANNELS，shared length 必须为 0（fixture:68,87,94；module:4-6,51-53）。不以 shared 字符数通过 batch3。 |
| auto-memory message shape 少字段：history/clear/channel routing 失效。 | 每条 event 检查 `source.kind/channel/form/sections`；channel 与 section.name 相同；M6/main 各自匹配。schema 读者在 request-scope.js:67-90、delivery-history.js:26-47、delivery-compaction.js:6-18。 |
| 误把 auto-memory 当真人输入，导致 human cadence/grant 变化。 | `isUserInput` 只将 source.kind user 当真人（request-scope.js:2-6）；新增测试确认 auto-memory、runtime-context 都不算真人。 |
| clear 丢失：current sections 为空但不投 clear，旧 event 仍被 retainedSection 当现值。 | 对已存在 channel 的 empty current 要发 `sections:[]` snapshot；随后 `retainedSection` 返回空。request-scope.js:71-75；delivery-history.js:35。 |
| 同请求重复 source：并发 waterfall/重试或多次 pre-step 重放导致两个独立消息。 | per-agent key gate + 对 decision.messages 同 channel 扫描；fixture 在相同 key 重放两次仅 count=1，边界 key 变化后新 request count=1。`_stepGrantedRequestKey` 是另一个 grant 语义，index.js:25951-59。 |
| receipt 缺失/错配，full/slim cadence 在重启后读错。pre-step 早于 step/start 时 `draftForStep` 找不到未来 start event，receipt 可能省略。 | 先断言 basic source 交付；receipt 只在合法 `stepStartSeq` 存在时附加。针对 `post_compact/cadence/human_slim` 分别验证 delivery-recovery/history；不要把 `appendAutoMemoryContext` 的手动 session append 搬进 pre-step。`independent-delivery.js:43-48,103-109`。 |
| M6 channel 被只搬一半：helper 已创建 M6 source，但 M6 context callback仍返回 tail，或遗漏 M63 回归。 | 若复用现有 CHANNELS（含 main/M6），两者都要在 admission suppression gate内；m63 29 个 callback assertions standalone继续绿，并增加 source event integration assertions。M6 provider：index.js:26217-26261。 |
| text() 改空导致直接 callback 守卫失去区分力。 | standalone `batch3-cb` 保持 out>500、memory tag、尾行、两次一致；真实 host fixture另验 source event。batch3证据 :78-95、:109-114。 |
| LF/exports 面被热路径改动破坏。 | 文件无 CR、runtime exports仍43、`^export `行仍29；在同一 smoke step 执行静态检查。基线由用户给定；full module/package入口见 package.json:6-12。 |
| 历史双投递被误称为无害。 | artifact 中 `stageDelivery(text)` 仍 `return text`（:25578-82）；WIRING record 记有 seq12 runtime-context、seq14 auto-memory、seq15 request/header（WIRING doc:126-136），但未逐字比正文；仓库未找到双投诉或无害验收，handoff/目录不存在。不要用缺少投诉记录代替单份验收。 |

## Q6. 分步验收顺序

每个代码阶段都是一组可单独提交的文件；失败时回退该阶段 commit，不跨阶段改写 `lib/index.js` 整文件。没有任何步骤要求触碰参照树。下面是施工建议，本次未执行命令。

| 步骤 | 修改文件 | 命令 | 验收判据/回退边界 |
|---|---|---|---|
| 1. 建立可验证的 source-event 读回 | `tests/lib/delivery-step-fixture.mjs`；`tests/smoke/smoke-test-inject-frame-fidelity.mjs`。让 `mainText` 优先从 session event 读匹配的 auto-memory `sections[].text`，并保留 legacy sections fallback。增加明确的合成用例：先给 fallback section `fallback-body`，再 `emit` 一条 channel/form 正确、section text 为 `event-body` 的 auto-memory event；断言读取结果是 `event-body`，并增加 wrong-channel/form 和 clear 负路径。 | `node tests/smoke/smoke-test-inject-frame-fidelity.mjs`；`node tests/smoke/smoke-test-independent-delivery.mjs` | 该 step 不是“只因旧测试没变红”：`event-body !== fallback-body` 的断言必须实际执行并 PASS；旧 21 条仍绿。测试-only commit，可单独回退。 |
| 2a. 准备 message factory 依赖 | `package.json` 增加 `@deepseek-ai/dsh-llm: 0.3.0-rc.4` peer dependency；`lib/index.js` 增加 `createUserMessage` 与 `partitionAutoMemoryContext` import 但暂不改变行为；`tests/lib/audit-engine.mjs` 让临时完整模块能解析真实 peer factory。 | 在支持 DSH peer 的环境运行 `node --input-type=module -e "import {createUserMessage} from '@deepseek-ai/dsh-llm'; const m=createUserMessage({source:{kind:'auto-memory',channel:'dsh:auto-memory-pre',form:'snapshot',sections:[]},content:[{type:'text',text:'probe'}]}); if(m.role!=='user'||!m.id) process.exit(1)"`；再运行 `node tests/smoke/smoke-test-inject-frame-fidelity.mjs` | 新 import/factory envelope 可解析且 role/id/content/source 合法；既有行为不变、测试全绿。单独 dependency/import commit，失败只回退此 commit。 |
| 2b+2c. 原子接入 partition 与 admission suppression | `lib/index.js` 在现有 pre-step 中 `await next()` 后 partition；保留其它 messages，把 `partition.memory` 放入 `decision.messages`；同一 commit 加 `st._autoMemoryPartitionKeyPre` 与 admission gate。gate 精确在总闸 `:24931-33` 后、state/scope `:24940-43` 后、retainedSection branch `:24944` 前。fixture/suite 加真实 hook integration case。 | `node tests/smoke/smoke-test-inject-frame-fidelity.mjs`；`node tests/smoke/smoke-test-batch3-cb.mjs`；`node tests/smoke/smoke-test-m63.mjs` | 首个 human/run-slim request 的 auto-message section 与 proposal body 一致；source main/M6 每 channel 最多一条；admission context 不含已分区 channel；same-key 两帧不重复。未 partition/reject 负路径断言 full marker 保留且无 auto-memory event；batch3-cb 的 24 个正/负检查位置（23 个调用点）和 M63 standalone callback 原样通过。**2b 与 2c 不拆成两个可执行 commit**：单独 2b 会在 Host 继续 append runtime-context 时新增 auto-memory message，形成已证实的双投递；若需要 staged review，可在同一 commit 内分两个小 patch，不发布也不保留可运行的双投中间 commit。失败整组回退。 |
| 3. 加固历史/schema/read-side 回归 | 按实际变更补 `tests/smoke/smoke-test-independent-delivery.mjs`、`smoke-test-delivery-recovery.mjs`、`smoke-test-delivery-history.mjs`、`smoke-test-delivery-compaction.mjs`、`smoke-test-delivery-request-scope.mjs`；必要时只调整测试。 | 逐个 `node tests/smoke/smoke-test-independent-delivery.mjs`、`...delivery-recovery.mjs`、`...delivery-history.mjs`、`...delivery-compaction.mjs`、`...delivery-request-scope.mjs` | 正常、same-channel clear、replace/compaction、legacy runtime-context、M6/main channel、receipt present/absent 都符合既有 helper 语义；事件正文无串频道；每个测试失败可单独回退。 |
| 4. cadence/section 兼容检查 | 不必改 `step-granted-fidelity`、`tiered-cadence-runtime`、`inj4-slim-throttle` 或 `p6a-rules-layer`，若源码引用守卫仍成立；若 gate 改到它们抽取的代码区，再把对应修正纳入单独 commit。 | `node tests/smoke/smoke-test-step-granted-fidelity.mjs`；`node tests/smoke/smoke-test-tiered-cadence-runtime.mjs`；`node tests/smoke/smoke-test-inj4-slim-throttle.mjs`；`node tests/smoke/smoke-test-p6a-rules-layer.mjs` | 完整/精简算法与规则 section 未退化；same-request renderer grant 不重复；直接 renderer 输出仍可审计。每个 suite 只改其必要守卫。 |
| 5. 文件不变量和整树验收 | 不改文件；检查 `lib/index.js` export/行尾、运行完整 smoke。 | `node --input-type=module -e "import * as api from './lib/index.js'; import {readFileSync} from 'node:fs'; const s=readFileSync('lib/index.js','utf8'); if(Object.keys(api).length!==43 || (s.match(/^export /gm)||[]).length!==29 || s.includes('\r')) process.exit(1)"`；`node tools/run-smoke.mjs --jobs=1` | 43 runtime exports、29 个 `^export ` 行、纯 LF；整树无 FAIL/TIMEOUT。runner 用法和每套件过滤/超时说明见 `tools/run-smoke.mjs:5-9`，`--jobs=1` 见 :44-45。整树失败按套件回退对应 commit，不把未相关的既有失败混入本批。 |

## 只读取证摘要与限制

- Host dedupe 取证来自实际安装包 `@deepseek-ai/dsh-agent-loop/lib/index.js:871-879`：runtime-context 聚合追加与非 runtime-context message append 分支不同，后者不会与前者逐字节比较。
- 历史 artifact `artifacts/_batch2-2.6-note-mutation/index.js:25578-25582` 证明 stageDelivery 旁路不清除 `text()` 返回值。仓库内 WIRING 记录 `docs/internal/WIRING-INDEPENDENT-DELIVERY-20261222.md:126-136` 报告旧会话同一请求附近出现 runtime-context 和 auto-memory 两种 user/message，但未提供两 section 正文逐字节比较。对“当年没有用户投诉/双份无害”的证据未取得。
- `D:/dsh-auto-memory/handoff/` 不存在；读取工具返回系统找不到该目录。tests 精确搜索未发现 12-09/stageDelivery 的历史验收用例。
- 当前 proposal/final admission 的实际 renderer 内容与 event fixture 中的 source sections 对齐，是接线的首要验收；若第一 proposal 不包含本次 current body，不能设置 suppression key，应先解决 body staging，再启用 source-only admission。
