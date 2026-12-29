# 会话检索排队、熔断和索引读写分离

2026-11-26 · Auto Memory 与 DSH Desktop 0.2.2-rc.5 · 修复研究与验收规格

## 结论

先在 Auto Memory 修复历史会话分支的错误保真、有限排队和故障回执。再由 DSH 宿主提供读取已提交索引的能力，将建库和增量更新移到单写者后台队列。插件按宿主公开能力选择读取方式，旧宿主继续走受控的查询队列。两项可独立交付和回滚。

## 已复现的行为

- 插件通用 `withTimeout` 将异步拒绝和计时到期返回成同一个值。历史检索随后把两者都包装成超时，并在错误分类前写入共享失败时间。禁用、普通失败和真实超时因此可能触发相同的提示。同一时间戳也会让 HTTP `current` 回执误报历史通道故障。冷却结束时缺少在途探测闸门，三个重叠查询可以提交三个宿主任务。成功分类器返回字符串，调用处取 `.posture`，合法空页容易丢失真实状态。 [插件宿主调用](<D:/dsh-auto-memory/lib/index.js:6279>) · [超时包装](<D:/dsh-auto-memory/lib/index.js:19177>) · [通道尾注](<D:/dsh-auto-memory/lib/index.js:15217>) · [成功分类器](<D:/dsh-auto-memory/lib/diagnostic-error.js:156>)
- DSH 的 `searchSessions` 和 `searchEvents` 共用串行入口。每次执行先同步索引，再应用查询与过滤。合成空语料调用安装包内的真实引擎，一次正常查询读取持久化清单两次。会话查询占据队首时，排队的事件查询可用 `AbortSignal` 取消，返回 `SESSION_QUERY_ABORTED`。合成 `EBUSY` 被包装为 `SESSION_QUERY_PERSISTENCE_FAILED`，列表恢复后下一次调用成功。单看包装错误码无法判定引擎故障。 [查询入口](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query-sqlite/lib/index.js:537>) · [稳定性检查](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query-sqlite/lib/index.js:707>)
- 当前目录兜底扫描宿主会话目录并从原始记录行产生片段。正常宿主工具另有工作区授权与事件过滤。需要使用同一授权范围和可见消息投影，才能继续提供历史词法兜底。 [插件扫描](<D:/dsh-auto-memory/lib/index.js:6429>) · [宿主工具过滤](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-tool-session-query/lib/index.js:764>)
- 本机此前复读持久会话数与索引世代均为零。实际安装环境仍缺队列等待、枚举、解码、提交和 SQL 查询的分段记录。上面的隔离结果说明了故障分类和串行结构，现场耗时归因需要单独核实。

## 第一阶段 · Auto Memory

只让常规 `all` 和 `sessions` 的历史会话分支接入协调器。模型工具与面板的 `all` 共享同一个宿主协调器。引擎、调用入口和结果渲染各有独立测试。

| 场景 | 当前查询的回执 | 对其他查询的影响 |
| --- | --- | --- |
| 成功命中或成功空页 | 照常返回命中或未命中，空索引与索引未就绪分别显示 | 后续照常派发，恢复探测成功会清除故障状态 |
| 后端缺席、全文检索未启用、索引正常建立中 | 显示具体状态与当前覆盖，保留其他来源 | 后续按部署和就绪状态处理 |
| 非法查询、授权拒绝、取消、请求过期 | 给出请求级结果或取消回执。拒绝时禁止使用对应历史内容 | 后端健康状态保持原值 |
| 队列满、等待超时、单次运行超时、单次普通宿主拒绝 | 给本次查询可用结果与覆盖说明，宿主拒绝保留可公开错误码 | 队列超时与宿主拒绝都不增加已确认故障数。可用名额由真实请求释放 |
| 宿主确认的终止性故障，或独立观测确认运行任务阻塞 | 熔断该宿主的历史检索分支，返回允许的降级结果和排查指引 | 已入队的历史分支按故障回执结算。冷却后仅允许一个探测请求 |

### 调度与状态

1. 每个实际 `sessionQuery` 服务实例和配置世代持有一个有界 FIFO。初版同时派发一个宿主请求。仅对同一授权主体、工作区或明确准许的范围、可见面、相同实际查询参数和索引读取模式合并在途请求。出队前与呈现结果前核对仍适用的授权。共享返回值只用于本次在途请求。
2. 分别记录入队、派发、宿主观察到开始和完成。等待预算与执行预算分别归因，并受上层工具或 HTTP 的总时限约束。队满、排队超时和调用方取消有明确回执。取消一个订阅者后，其余订阅者继续。全部取消就移除等待项或向执行中任务传递 `AbortSignal`。模型工具使用执行参数的取消信号。HTTP 同时观察请求中止和响应完成前的连接关闭，正常响应完成后清理监听。旧宿主无法确认真正开始时，按调用等待来报，健康判断需要独立证据。
3. 为历史检索使用专用计时包装，保留同步异常与异步拒绝的原始稳定码和预期取消语义。公用 `withTimeout` 服务其他调用者，沿用原契约。历史分支等待到期可先返回此次的局部结果。占用直到宿主 Promise 实际结束或确认取消且不再工作才释放。迟到结果不可覆盖已经发出的回执或影响新服务世代。
4. 以可信证据打开熔断。可直接确认的例子是宿主明确提供的索引库损坏或不受支持的库格式。阻塞要求独立于同一请求队列的健康通道观测到任务已执行、积压存在且进度在预算内持续不前。预算按真实分段数据制定。大批量建库只要仍有进度就回执建立中。包装错误码、单次超时和每个订阅者重复读到同一异常都不足以确认故障。旧宿主缺少独立证据时维持调用级降级或繁忙回执。如果取消超过宽限后原宿主调用仍占槽，且随后独立入队的有效请求被该占用阻塞，记录可复核的通道阻塞事实。回执描述取消未收束，不猜测 SQLite 或文件损坏。阈值与证据去重须在隔离 Desktop 上验证。
5. 冷却后仅放行一次恢复探测。旧工作尚未结束时保持容量限制。探测用同一能力和权限契约，成功空页和可读的索引建立状态均可以恢复服务。失败延长下一次探测间隔。配置关闭、实例卸载或重挂载后按新配置世代处理。冷却期间展示同一事件，降级台账只新增一次故障记录。
6. 按本次历史分支返回的状态生成回执，正文截断后仍保留状态和覆盖范围。`all` 保留本地笔记、日志、事件、跨工作区与外部来源的既有范围。`sessions` 保留历史专用返回契约。`current`、`events`、`archive`、`handoff`、原话查询、按 ID 展开、智能检索和自动注入直接走各自路径。工具继续默认 `all/l0` 及附加冲突提醒。HTTP 继续默认 `current/full` 并返回 `{result,hits}`。 [模型工具入口](<D:/dsh-auto-memory/lib/index.js:26489>) · [HTTP 入口](<D:/dsh-auto-memory/lib/index.js:28961>)
7. 历史兜底的范围用当前授权的会话清单、正规会话读取接口、可见消息投影和预算限制确定。部署只关闭 FTS 且仍允许读取授权会话时，可保留受限词法搜索。拒绝访问、用户关闭历史来源或无法验证范围时，只返回其他可用来源与覆盖提示。词法兼容器继续支持现有合法的文件世代，命中只呈现用户和助手的可见消息。

### 给模型和用户的回执

> [历史会话检索] 已确认索引引擎阻塞，历史会话通道已熔断。本次结果仅覆盖已返回的可用来源。请排查相关记忆引擎的问题。

普通失败、排队到期和索引建立中各自有简短回执，排查指引只随已确认故障出现。确认故障的回执携带发生阶段、允许公开的稳定码、覆盖范围与脱敏草稿入口。非维护者可通过 [Auto Memory 新建 Issue](https://github.com/Aik358/dsh-auto-memory/issues/new/choose) 提交。草稿默认只包含宿主与插件版本、平台、故障阶段、错误码、耗时分桶、已返回来源和可复现步骤，不包含查询词、对话、日志原文、会话 ID、路径或凭据。

可用反馈权限和用户授权独立于召回流程。外部提交前查同类 Issue，已有同一问题时提供其链接。提交成功后核对目标仓库、Issue 编号与 URL，再返回 `#编号 + 链接`。权限不足返回可复制草稿并标注未提交。发出后回执不确定时查重核验，避免再次创建。插件内的 recall 只生成回执数据。这个研究的 GitHub 查询使用有维护权限的仓库上下文，相关公开记录可供查重。 [#476](https://github.com/Aik358/dsh-auto-memory/issues/476) · [#478](https://github.com/Aik358/dsh-auto-memory/issues/478)

### 脱敏 Issue 草稿

**Title** · History lookup rejection can be reported as a timeout and suppress subsequent recalls

**Environment** · DSH Desktop 0.2.2-rc.5 on Windows. Verified against the current Auto Memory source using synthetic inputs.

**Reproduction** · Run one history recall against a test provider that asynchronously rejects with `SESSION_QUERY_SEARCH_DISABLED` or a temporary storage error, then call recall again within the cooldown. For the storage check, let the provider recover between the two requests.

**Observed** · The first rejection is rendered as a timeout. The next recall can skip the provider even after it has recovered. The installed index engine can wrap temporary `EBUSY` as `SESSION_QUERY_PERSISTENCE_FAILED` and serve the next query after storage becomes available.

**Expected** · Preserve the cause and degrade the affected request. Use a shared breaker after confirmed engine failure or sustained blocking, and return the model-facing diagnostic and a safe feedback entry.

## 第二阶段 · DSH 宿主

1. 由会话索引服务持有一个单写者后台工作队列。首次建库扫描当前可见的持久源，其后用 `(persistenceEpoch, sessionId, revision)` 去重并合并，纳入活动会话变动、删除与服务重挂载。短时间内同一会话的多个变更以最后一版为准。现有持久化清单是无序全量接口，revision 是不可排序的标识。事件驱动需要宿主提供变更通知，旧接口使用有界频率的清单对账。首版按变化的会话重建全文，后续只有在旧前缀和可见面不变时才使用追加读取。准备和写入按批执行。同步解码及可能长跑的 SQLite 查询交给 worker，避免占住宿主事件循环。
2. 提交前核对持久服务身份和会话修订。一次事务同步会话元数据、FTS 记录、删除、来源修订、处理进度和世代标记。失败、取消或观察不稳定时不开启事务或整批回滚，保留上一份已提交结果。首次全量构建或重建按批准备，再一次发布完整基线。有上一代则继续读上一代，无上一代则明确显示建立中。持续失败的单个记录在授权语义允许时标记为覆盖缺口，避免长期阻塞其他可验证会话。权限撤销、删除或切换持久服务要立即影响可见性，旧索引必须经过当前授权和删除标记过滤。旧任务禁止提交到新世代。
3. 提供版本化的已提交索引读取能力及独立健康观测。读取固定在同一提交世代，直接运行查询并回传 `ready/building/stale/unavailable` 与覆盖状态。索引未建立与覆盖不全明确回执，空结果不能代替完整检索的未命中。完整原生搜索保留强新鲜度契约，通过同一后台工作请求等待适用的索引水位，兼容现有查询、事件检索、排序和游标；部署可逐步启用新的读取模式。
4. 默认持久文件 WAL 可以使用独立写连接与读连接。`temp.live_sessions` 与 `temp.live_docs` 绑定单个连接，直接新开只读连接会漏掉活动会话。首个版本可保留有界的独立 reader ownership 并显式投影活跃会话覆盖层，或使用同一连接在短发布事务之间读取。活动层继续覆盖同 ID 的持久命中，离开活动态再按当前授权回退到持久层。持久索引和活动覆盖层共同标识已发布视图，允许每个会话采用可核验的观察切面。读取页结果、目标会话头与游标世代必须处于同一读取事务。分页绑定服务身份、授权、请求指纹与世代。会话列表校验全局世代，事件分页校验目标会话世代。活动覆盖层更新或持久服务换代导致相关游标失效时返回 `SESSION_QUERY_STALE_CURSOR`。索引路径仍由单个宿主服务拥有。对 `:memory:` 与非 WAL 模式单独验证并发能力。 [宿主单所有者约束](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query-sqlite/README.md:143>) [提交事务](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query-sqlite/lib/index.js:676>) · [活动会话遮盖规则](<G:/dsh_desktop/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query-sqlite/lib/index.js:936>)
5. `openAt: never` 保持现有 opt-in 语义，`first-search` 在第一次合规访问才调度，`startup` 按宿主配置启动。关闭与重载时停止收新工作、取消或收束在途任务并安全关闭连接。观测端只读最近进度和健康状态，不能排在被观测的队列之后。记录队列、枚举、解码、提交、查询各段耗时以及取消、重试和覆盖的聚合计数。

旧版本没有已提交索引 API 时，插件仍使用第一阶段的受控调用和单次降级。宿主索引库内部版本、临时表、访问检查和游标都由宿主拥有，已提交索引读取通过正式接口提供。

## 验收和交付闸门

| 层面 | 发版前功能验收 |
| --- | --- |
| 路由与兼容 | 从真实模型工具和 HTTP 入口并发触发。核对 `l0/full`、`{result,hits}`、冲突提醒、输出上限、归档和事件检索，以及智能检索和自动注入。只有历史分支能访问新队列与故障状态。 |
| 并发 | 同权限同请求合并、不同工作区/可见面/参数不合并。检查 FIFO、等待到期不调用宿主、取消一个订阅者不打断其他订阅者、所有订阅者取消可终止工作、忽略取消的任务不会释放占用、迟到结果不可写入新世代。 |
| 故障 | 同步与异步 disabled 和权限拒绝、正常空页、索引正在建立、`EBUSY`、普通拒绝、首个慢请求均不得熔断。真实损坏或独立探测证实阻塞触发一次故障与模型指引。健康恢复仅一项探测，并证明恢复后下一次能走宿主。 |
| 数据边界 | 真实多工作区夹具和可见、非可见事件夹具。测待执行时撤权、查询时删除、活动与持久源相同会话，以及旧游标遇到提交。对外回执检查允许字段、脱敏、未提交和已确认编号、返回体异常及重复上报。 |
| 宿主索引 | 同一合成冷库对照，索引同步故意挂起时查询仍能返回提交快照。首批提交可见、失败批不可见、进度能继续、更新和删除可见、重启能续建。测 WAL、`:memory:`、非 WAL、持续活跃会话、持久服务换代和关闭。原生搜索结果与分页合同按现有基线对照。 |
| 性能和上线 | 隔离 Desktop 使用冷、暖索引及故障注入，在同一个固定语料上记录 p50/p95 和各段耗时，并对照命中覆盖、队列长度、取消占用和故障计数。分别跑插件与宿主的目标回归，合并前复验真实桌面。插件热重载能力和宿主替换方式另按实际部署核对，宿主联调可合并到一次隔离 Desktop 重启。 |

现有 R0、#476、#162 及 fallback 测试提供兼容基线。R0 和 #476 的当前桩没有串起生产的 Promise 拒绝、分类与熔断。更新一次失败即熔断和 `EACCES` 后直接扫盘的旧断言，保留脱敏、失败计数和覆盖限制的功能断言。 [R0 烟测](<D:/dsh-auto-memory/tests/smoke/smoke-test-r0-recall-availability.mjs:56>) · [#476 烟测](<D:/dsh-auto-memory/tests/smoke/smoke-test-issue476-session-posture.mjs:93>) · [#162 烟测](<D:/dsh-auto-memory/tests/smoke/smoke-test-issue162-diagnostic-integrity.mjs:121>)

隔离验证脚本使用可控时钟与合成宿主验证插件策略，以真实 SQLite WAL 和 FTS5 验证提交可见性。10 项通过。分别移除可信故障校验、执行取消、合并键中的工作区，三份临时变体均被对应功能断言拦下。已安装引擎另用内存库和合成持久化服务实跑。脚本中的时长是测试值。完整的产品集成、现场性能和发布验收仍在待实现阶段。 [可复跑验证脚本](<D:/dsh-auto-memory/artifacts/verify-recall-session-query-20261126.mjs>)

```powershell
node --test artifacts/verify-recall-session-query-20261126.mjs
```
