# Changelog

All notable changes to dsh-auto-memory.

---

## [3.4.11] — 2026-12-29 · Memory V2 事件库与分层检索、0.4 RC.1 兼容、投递独立性与提案审批闭环

> 本版本是 3.4.10 之后的跨阶段大版本：相对 `v3.4.10`（`bd21eae2`）累计 110+ 个提交、约 422 个文件变动（+67,800 / −5,289 行），新增 75 个后端模块。涵盖 DSH 0.4.0-rc.1 宿主适配、Memory V2 事件库与多预案配置底座、分层语义检索、省 token 注入与独立投递、官方 sessionSearch 检索、右侧栏时间线视图、提案审批 UI 闭环与自动沉淀流水线修复。

### 一、已确认修复（代码与自动化测试已验证）

#### 1. DSH 0.4.0-rc.1 兼容与依赖稳定性（适配 0.4 RC 用户）
- **适配 DSH 0.4 工作区目录迁移**：`#604`/`#606`/`#607` 相关升级会话与工作区目录识别适配新版 workspaceId 模型，修复工作台因目录口径漂移触发熔断的问题（`81c39ad1`）。
- **RC.1 子代理与工具面适配**（`dd2cd5cf`、`76e56939`、`bc1` 兼容套件）：修复 `subagent` 调用方默认身份缺失、`dispose` 拒绝或抛错时 Promise 永久悬挂与并发占位（`inflight`）不释放/防超卖平衡问题，新增子代理回收竞态守卫。
- **`transformers` 依赖精确锁定 `4.3.2`（#617）**：修复 `@huggingface/transformers` 依赖范围导致的 `sharp` 版本 hoist 冲突（与 `dsh-vision-router` 的 `sharp >=0.35.3` 冲突），锁定为无 `^` 的精确版本 `4.3.2` 并保证发版脚本一致（`222c6c54`、`evt_b668e353` 验收记录）。
- **#616 注入抢占与跨轮串话、#618 首帧读取与单飞发现**：修复事件注入抢占意图、跨轮串话、巨型会话日志首帧读取慢与重复发现的问题（`222c6c54`）；补强测试隔离护栏 `DSH_HOME` 防止测试写穿真实用户目录（`d38bf81e`）。
- **Python 解释器与模型路径可移植性**：修复非标准安装路径下解释器探测链（配置 / 用户 venv / 开发 venv / 系统四级回退与归因）与模型目录解析，新增路径设置卡（`dbbda3be`）。

#### 2. Memory V2 事件库、Inbox 与投影一致性（P0–P2 演进）
- **事件库正确性与存储性能**：修复旧形状事件升级后 append/close 被拒、append 部分四段被洗空、跨进程 Inbox 丢写与 Windows 锁 EPERM 问题；接入版本化内存快照缓存（返回深拷贝隔离、写后原子发布、append 返回锁内 `committedCheckpointIndex` 免全库读回）与业务时间资格派生（排除 merge/审计/plan 桩，`tBiz` 与 `tOv` 分离，Python 缺失时间 recency 中性 0.5）（`b0b9a2eb`、`08a59d9d`、`686510e6`）。
- **白板 `fromEvents` 与目录折叠修复**：修复 `fromEvents` 与 `event_views` 渲染白板误用 7 键 list 投影导致关键约束恒为空的问题，改用完整事件库并按最近活跃时间排序（`b4be6455`、`6356a080`）；64MiB 超线目录改为有界保留 active/paused + 近期 closed 并标 `partial`（不再整源失明），消除 `listUnarchivedPre` N+1 全量解析（`6efc6b2c`）；`PLAN.md` 派生预算收敛保护人工块（`0ae34972`）。
- **用户硬规则防自动压缩保护**：保护用户硬规则禁止被自动压缩剪除或折叠回写冒充，新增一次性存量超容短规则宽限，修复首锚点前头插规则假成功与超长截断（`9be69d9f`）。
- **Inbox 两阶段认领与可见性兜底**：新增 `Inbox` 独立记录层（`memory-inbox.js`）、语义归属建议（`inbox-semantic-suggest.js` 候选池 32→128）与两阶段防冲突认领；统一建议回执标题为「【Inbox 归属核对】」；修复 Inbox 前 80/50 字截断撞键与 `deduped` 虚报 `written`、认领保留原随记时间（`af21acd5`、`0305ab5b`）。
- **回滚兼容与多预案迁移**：新增 `memory-v2-migration.js`（多预案切换与回滚恢复）与 `projectionMode`（`event_views` / `hybrid_views` / `legacy_files`）分流；回滚旧路线时历史事件数据不隐身（`legacy_files` 合并事件交接视图、默认召回含 Inbox），R4 显式 `documentId`/CAS 不被 V2 分支劫持，水位账本兜底仅在 `legacy_files` 写文件；`event_views` 下 `memory_maintain` 改为只读报告并停用定时模型蒸馏（`84c54bce`、`0305ab5b`）。

#### 3. 分层语义检索（BM25/向量/事件双池/原话溯源）
- **统一召回管线与双池向量**：新增 `recall-unified.js` 与事件/规则双池向量（`recall-vector-pools.js`、稳定 `vectorKey` 向量身份 `vector-identity.js`）；修复统一召回异常降级丢失事件库命中的问题——降级时本地 L0/full 均检索事件、禁止降级顺带触发跨区与外部记忆搜索并显式输出降级说明（`15d6681f`、`ee8d386b`、`234c9a65`）。
- **会话原话直读与官方 sessionSearch 接入**：新增 `session-transcript.js`（流式多帧 zstd 容错解码、`surfaceOp` 区间合并 shadowed 追踪、真人/助手文本抽取、紧凑游标续扫）与 `event-origin.js`（严格 origin 三态校验），接入官方 `sessionSearch` 适配器/路由器（`session-search-adapter.js`、`session-search-router.js`）与会话检索排队/取消（`session-recall-queue.js`）（`8c6d7a4b`、`b08a56de`、`40d0dded`）。
- **折叠召回与冷归档检索**：接入折叠目录投影、去父标题检查点嵌入、折叠组内精扫定位与 `coldRecallMode` 冷归档补充（`e76760d6`）。

#### 4. 注入瘦身、独立投递与防重发（省 token 专项，见下方原 Unreleased 完整迁移说明）
- 修复投递档位横跳、普通用户全新安装因 `@deepseek-ai/dsh-llm` 顶层静态导入导致的 `ERR_MODULE_NOT_FOUND`（改为运行时动态 import + 本地等价工厂兜底，`58b0e887`）。
- 修复 `human_slim` delivery-units 误传旧 `snapshotSlimMaintain` 维护段问题；`main-snapshot` 短指针准入与恢复、一次性提醒独立 pre-step 投递、`_hubProbe` 默认关闭防硬编码写盘（`fd7444e7`、`62a4af8f`、`f63c2fbb`）。

#### 5. 提案审批闭环、自动沉淀流水线与 PTC 兼容（本轮核心治病根修复）
- **审批提案队列全链路上线（后端 + 设置页/用户规则页双入口 UI）**：
  - 新增提案队列 `lib/proposal-queue.js` 与共享批准写入器 `lib/proposal-apply.js`；修复原先在任意项目会话批准 `project_note` 提案都会误写进**当前会话项目** `MEMORY.md` 的跨工作区误写 bug——现在 `project_note` 只写入提案记录的**来源项目**（通过 `originNotesPath`/`originCwd` 校验或 `sourceEventId` 跨工作区唯一反查），来源不明一律拒绝写入并返回 `origin-workspace-unknown`（不污染当前会话缓存或文件）。
  - **0 新增路由**扩展既有 `/rules`（`?view=proposals` 只读列表）与 `/rules/apply`（`approve-proposal` / `reject-proposal` / `reject-proposals-batch`）接口，路由总数保持 **89** 硬锁不变；原有规则增删改接口行为与响应保持不变。
  - 前端新增 `ProposalQueuePanel` 组件，在**设置页新增「提案审批」分区**和**用户记忆页 `RulesEditPanel` 旁**双入口呈现：显示来源项目醒目标签（区分不同项目的提案）、历史迁移存量构成、批准/拒绝按钮（点击后同步立即更新行状态为「处理中…」并禁用按钮，成功后更新状态标签与待批计数，失败展示友好原因如「来源项目未知，已保护性取消写入」）；**批量拒绝历史迁移存量**必须经过内联二次确认，且服务端强制要求 `legacyMigrationOnly=true` + `confirmText=REJECT_LEGACY`，绝不误拒近期新提案，绝不删改原 `PENDING-USER-MEMORY.md` 文件。
  - 新增 `lib/proposal-notice.js`：通过既有 `/notices` 通道在待审批提案数量增长时发出非紧急通知（状态文件记录上次提醒数量与 24 小时节流，同一数量不重复提醒）。
- **修复 PTC（`run_code`）会话焦点事件失明（自动沉淀上线以来 `acons:` 事件写入为 0 的根因）**：`resolveBoundFocusEventIdPre` 原先只认顶层 `tool/call` 的 `memory_event`/`memory_log`，而 PTC 模式下顶层调用名全是 `run_code`（嵌套调用在 `tool/ptc-dispatch` 完成回执里），导致模型刚写入事件不到 5 分钟也被判「无焦点」。现已兼容 `tool/ptc-dispatch`（以非错误 `isError !== true` 完成回执为准、`subCallId` 去重、支持 `create` 回执提取新事件 ID，并设二级回退窗口），未发生真实记忆写入的会话仍不盲绑。
- **修复 `consolidateTurn` Prompt/解析自相矛盾死代码**：原 Prompt 教模型输出 `[LOG]/[NOTE]/[USER]`，但解析器只认 `{` 开头的 JSON 导致 `eventProgressItems` 恒空。现已接通严格 JSON 4-kind Prompt（`buildConsolidatePromptFromMaterialsPre`）与 `parseAndValidateConsolidateOutputPre`（候选事件 `validEventIds` 白名单），`event_progress` 以 `cons-json:v2:` 幂等键真实写入事件库；修复 JSON `kind='inbox'` 被误塞进 `logPts` 再次转提案队列的死循环——现在 `inbox` 直接写入 Inbox；空 prompt 兜底不再发起空子代理调用。
- **修复 `consolidateMemory`（`memory_consolidate` 工具）与提案绑定防洪**：五源 prompt 之外接入事件库增量材料与严格 JSON 解析（保留 `[PROJECT]`/`[NOTE]` 兼容）；修正「绑不上焦点即洪泛 Inbox」的旧逻辑（默认 `bound_event` 下无焦点转提案而非灌 Inbox）；修正 `memory_consolidate` 工具描述中「每轮框架会自动帮你写进事件」的误导表述。

#### 6. 工具 Schema 补齐与提示词/子代理工程同步（找回丢失的 function）
- **补齐 handler 已实现但 schema 漏声明、导致模型无法合法传参的工具参数**：`memory_note` 补齐 `idemKey`、`sourceRef`、`constraint`、`maintenanceTopic`；`memory_event` 补齐 `constraints`（create 约束字符串数组）与 `idemTag`（稳定迁移幂等标签）；`memory_conflict` 明确 `action`/`choice` 枚举。保持注册工具总数 **22** 硬锁不变，并新增「22 工具 schema 与 handler 属性对账」守卫（缺失数 0）。
- **外层工具完整性提示 footer（`buildToolCompletenessFooterPre`）**：在外层出口（`systemPrompt.section` 与 `finalizePre`）统一追加固定静态提示（覆盖 `memory_procedure`/`memory_procedure_list`/`calendar_add`/`calendar_list`/`memory_rules`/`memory_event`/`memory_recall` 等 9 个高频工具及提案审批提醒），`legacy` 档位返回空串逐字节不变，预算按 `footerReserveChars/Bytes` 预留不挤压既有内容；提示文本位于 `</memory_system>` 内部收尾前。
- **主会话铭文与后台子代理提示词现代化（用户裁定：更新过时的，保留有用的）**：
  - 写入指引由「先写 `memory_log` 日志 / 事件只是索引原文载体仍是 `kind=handoff` 账本 / 必带 sha256 与 quoteRef 溯源 / 宁建勿挂」更新为「显式 `memory_event` 写事件检查点为主、按 `projectionMode` 分流（`event_views` 不手写账本或覆盖 PLAN，`legacy_files` 按配置维护）」，同时**保留**了 `memory_log` 的 `rule=/preference=/fact=/todo=` 四分类、`supersedes/retract/restore` 三态、白板骨架「先把它重写成真内容 / 不要停在骨架」提醒与 `L0 总览，要由你按时重写` 指引。
  - 清理 `snapshotWaterBody`（含 `lib/index.js` 默认字典与 `client.js` 手写镜像）及迁移/升级/summary 内部子代理提示词中的过时内容：移除「122 个工具」「指定 `win_bash`」「`memory_read(workspace=...)`」「窗口满了必须 `memory_note(kind=handoff)` 写账本、刷新白板、不要跳过账本」等旧指令，对齐当前 `compact_card`（默认免仪式、提取活跃/暂停事件与最近用户原话组装紧凑短卡）与 `no_ritual_carry` / `legacy_ritual` 分流契约；同步更新前端 `continueCardHint`、`autoContHint`、`autoContConfirm` 与接续状态提示文案。
- **新增元守卫测试**：`smoke-test-subprompt-tool-contract.mjs` 从真实 22 工具 schema 提取合法工具名/参数名/枚举，校验内部子代理 prompt 不教不存在的工具参数或 action；`smoke-test-prompt-tool-completeness.mjs` 扩展覆盖矩阵与真实变异必红测试。

### 二、新增功能与体验改进
- **右侧栏时间线（Timeline）原生视图与事件直达**：新增 `lib/client/timeline-view.js` 与后端纯模块 `timeline-history.js` / `timeline-evidence.js` / `timeline-snapshot.js` / `timeline-backend.js`；在宿主右侧栏声明并注入时间线视图，支持点击事件链接直接打开该事件的详情视图，新增插件图标 Logo；应用独立审计修复（locate 缓存新鲜度、Inbox 不匹配守卫、`hitKey` 作用域绑定、`sessionId` 透传、Hooks 顺序与折叠预算）（`20349454`、`aa5f9fc4`、`71cf431e`、`1690da65`、`203f0211`）。
- **一键接续多路线（`continueDeliveryMode`）**：新增 `compact_card`（默认：免旧会话刷新仪式 + 紧凑短卡）、`no_ritual_carry`（免仪式 + 完整 carry）与 `legacy_ritual`（旧刷新仪式全流程），配套接续防唤醒护栏 `continuation-wake-guard.js` 与短卡转写 `continuation-transfer.js`（`666fe820`）。
- **设置页记忆架构 V2 多预案切换面板**：设置页新增 Memory V2 预案切换与回滚面板（同步所有皮肤生成源 `SYNC-OK`），封禁危险旧 regroup 重建写入口，升级来源覆盖审计 `upgrade-source-coverage.js`（覆盖 `MEMORY.md`、旧账本与 symlink 防护）（`a84b0c24`、`73256b97`）。
- **事件合并/拆分与逻辑折叠**：新增 `event-merge-split.js`、`event-lifecycle-fold.js`、`cold-recall-policy.js` 核心模块与两阶段事务接口（`39a33bb2`、`b9e44ddb`）。

### 三、内部重构（不改变外部行为或经回归锁定）
- **`lib/index.js` 瘦身与外置模块化**：将水位测量（`lib/continuation/water.js`）、接续 carry（`lib/continuation/carry.js`）、白板/PLAN 投影（`lib/projection/whiteboard.js`、`plan.js`）、历史会话检索（`lib/recall/session-history.js`）、legacy 旧兼容模块（`lib/legacy-compat/ritual.js`、`curate.js`、`consolidation.js`，白名单懒加载 `compat-loader.js`）以及 23 个 upgrade 方法（`lib/upgrade/job.js`、`state-and-baseline.js`）外置为独立模块，`lib/index.js` 保留静态薄壳委托以保证测试兼容与导出面稳定。

### 四、验证与测试记录（可复算）
- 全量回归：`tools/run-smoke.mjs --jobs=8 --timeout=180000`（Node v24.18.0，Windows，补充完整 PATH 与模型路径环境）实测 **792 个套件全部验证通过（首轮 PASS 788，唯一隔离环境模型路径失败的 `py-runtime-live` 在真实模型环境下单跑 PASS，另有 3 个并发抢占套件经 runner 串行复验 PASS；最终有效 FAIL=0 / TIMEOUT=0）**。
- 新增 CR-10 验收套件：`smoke-test-proposal-queue-ui.mjs`（前端 vm 真执行 factory + hook 状态运行时：同步点击即切「处理中…」、成功更新标签与计数、400 来源未知不误判成功、批量拒绝二次确认、SettingsPage 分区真实渲染、变异副本必红）、`smoke-test-proposal-backend.mjs`（真调路由与批准器：22 工具/89 路由锁、A→B 跨项目写隔离、缓存不污染、来源不明拒写、`sourceEventId` 反查、批量拒绝安全门、通知节流）、`smoke-test-subprompt-tool-contract.mjs`（子代理 prompt 工具契约）。
- 前端加载与皮肤守卫：`smoke-test-client-loadable.mjs` 真执行 `factory()` PASS 34 / FAIL 0；`tools/build-iter5-skin.mjs --check --strict` = `SYNC-OK`；`smoke-test-iter5-skin.mjs` 通过。
- 底层不变量硬锁：注册工具 **22** 个、后端路由 **89** 条、`lib/index.js` 导出面 43、`function SettingsPage(props)` 恰 1 处、纯 LF 零 BOM。

### 五、仍在问题中 / 未真机复测项（请用户注意）
- **宿主实机复测边界**：自动化回归与前端 vm 模拟已全绿，且重启宿主后插件正常加载（22 工具与工具描述已生效）；但**自动沉淀端到端在 PTC 长会话中的实际写入效果、提案通知弹窗频次体感、审批面板在真实浏览器点击交互的完整视觉体验**仍需日常使用观察（重启后可在设置页「提案审批」分区直接查看当前存量提案并逐条试批/试拒验证）。
- **历史存量提案**：当前全局队列中仍有约 189 条自旧 `PENDING-USER-MEMORY.md`（2026-10-06 ~ 12-26）迁移来的历史 `user_rule` 提案与少量早期 `project_note` 提案（早期存量无来源字段，受跨项目写保护限制不能直接批准，但可放心使用「批量拒绝历史迁移存量」或逐条「拒绝」处理；原文件不会被删除）。
- **事件自动唤回（事件库接入 M4）**：经实验审计，当前自动唤回仍主要检索用户 `MEMORY.md` 与项目 `MEMORY.md`；事件库直接并入 M4 会触发 `miv` 版本狂变与 Python `index_sync` 全量重同步（已证实为真实协议障碍），事件旁路唤回开关 `eventAutoRecallMode` **尚未在本版本默认开启**（列入后续版本）。
- **MoE 专家路由 / 3D 空间可视化**：目前仅停留在离线研究阶段，**未并入本版本生产代码**。
- **特殊环境未复测**：Android/proot 上的工作台与 Python 侧车行为、macOS/Linux 实机安装（本次全量回归在 Windows 11 上执行）。

#### 附：省 token 默认项迁移与尾注独立投递专项细则（原 Unreleased 段，已并入本版）

### ⚠️ 升级配置变更与迁移规则（省 token 专项，请老用户阅读）

本次升级对**出厂默认值**做了一次性带版本戳的配置迁移，原则是：**「仍是默认值的选项 → 覆盖为新默认（帮你省 token）；已改成非默认值的选项 → 视为你的明确自定义，一律保留不动」**。

- **普通间隔补发完整记忆（`fullGapFullEnabled` / `snapshotMinGapRounds` / `deliveryPolicy.triggers.fullGapRounds`）**
  - 新增总开关 `fullGapFullEnabled`，出厂默认 **`false`（关闭，设置页标注「默认关闭 · 不推荐开启」）**。普通间隔不再自动重发 60KB 级完整记忆快照；完整版只在**新对话首帧一次**与**上下文压缩后（`post_compact`）一次**自动投递（`handoff_carry` 交接档保留）。
  - 注意：旧语义中 `snapshotMinGapRounds = 0` 表示「每个模型请求 step 都尝试发完整版」而不是「关闭」，因此关闭功能用 `fullGapFullEnabled: false` 表达；显式设为 `0` 的用户配置在本次迁移中保留原值。
  - 迁移规则（按磁盘版本戳区分是否已迁过旧默认）：对**尚未跑过旧 v3 强制迁移**（`snapshotGapDefaultsVersion` < 3 或缺省）的配置，仅当 `snapshotMinGapRounds` 是历史出厂默认值 **5、10、20、40**（或缺省）时迁移为新默认 **40**；非默认值（0、7、30 等）保留。对**已经跑过旧 v3 强制迁移**（版本戳 ≥ 3）的用户，此后出现的任何非 40 值都视为你手动选择的值，**一律保留**。`deliveryPolicy.triggers.fullGapRounds` 同理（仅对普通对象 triggers 中的历史默认值 5/10/20/40 迁为 40）。单位均为**模型请求 step 数（不是对话轮数）**。
  - 版本戳：`snapshotGapDefaultsVersion` 升至 `4`，`policyTriggerDefaultsVersion` 新增为 `1`。只迁移一次——迁移完成后你若手动改回 5 或任何旧值，绝不再被覆盖。
- **精简记忆注入间隔（`slimEveryRounds` / `deliveryPolicy.triggers.slimEveryRounds`）**
  - **尚未跑过旧 v2 强制迁移**（`slimEveryDefaultsVersion` < 2 或缺省）的配置中，历史出厂默认 **3、8、15**（或缺省）统一迁移为当前新默认 **15**。
  - **已跑过旧 v2 强制迁移后的手动设置保留**：若你的磁盘版本戳已 ≥ 2（旧迁移已执行过），此后手动改回的 **3、8** 等值会被识别为显式偏好而**保留不动**；同理 `1、2、5、20` 等非默认值也绝不覆盖。
  - 版本戳：`slimEveryDefaultsVersion` 升至 `3`，独立守卫，不与其他迁移共用版本号。
- **F1 上下文水位阈值补发完整记忆（`fullInjectWaterPct` / `deliveryPolicy.triggers.waterPct`）**
  - 出厂默认改为 **`off`（关闭，`waterPct: []`）**，不再默认在 25% 水位跨线时补发完整快照。
  - 迁移规则：顶层 `fullInjectWaterPct` 仅当原值为 **`"25"` 或缺省**时迁移为 `"off"`；显式列表 **`"25,50"`、`"50"`、`"30"` 等自定义档位保留不变**。持久化 `deliveryPolicy.triggers.waterPct` 仅当精确等于旧默认 **`[25]`**（或缺省）时迁为 **`[]`**；**`[30]`、`[50]`、`[25,50]` 等自定义数组保留不变**。
  - 版本戳：`waterPctDefaultsVersion` 升至 `2`，迁移一次后显式改回 `"25"` 不会被二次覆盖。
- **配置卫生与文档说明清理**
  - 清理代码注释与模型精简提示中残留的「默认 5 / fallback 20 / 每 N 轮给一次完整版」过时措辞；精简帧提示如实说明「完整记忆快照仅在新对话首帧与上下文压缩后自动给出」，并指引模型需要全貌时主动调用 `memory_read(kind="overview")`。

### 核心行为变化

- **M6 唤回尾注改为 `agent/pre-step` 独立消息投递（根治「尾注乒乓连带主快照重发」）**
  - 移除 `systemPrompt.context` 中的 `dsh:m6-reference-tail-pre` 注册（尾注不再拼进主快照 sections），改在 `agent/pre-step` 瀑布末端向非空 `decision.messages` 追加 `createUserMessage`，与官方 `dsh-time-context` 同机制。该机制为官方宿主原生能力，**无需修改宿主本体**。
  - 原理：官方 `RuntimeContextProjection` 只认 `source.kind === "runtime-context"`；尾注使用 `source: { kind: "auto-memory", plugin: "auto-memory", channel: "dsh:m6-reference-tail-pre", form: "snapshot", sections: [...] }`，主快照内容保持不变时宿主自动去重、不再整包重发。
  - 界面显示：官方前端对 `source.kind !== "user"` 的消息统一渲染为「**上下文注入 · auto-memory**」上下文卡片（绿色「上下文」标签），**不会显示为用户消息气泡**；插件「投递历史」面板原生识别 `m6` 通道记录。
  - 安全守卫：仅在 `decision.kind === "enter"`、**`decision.messages.length > 0`（空批次绝不 push，防止循环终止步落盘却不入当次模型请求）**、非子代理会话、未 abort 且同一 `(turn, step)` 未投递过时调用 `renderTailFor`；空批次不提前消耗 `markDelivered`。
  - 防自我回流：M2 观察器在 `ingestSessionEventRecord` 中推进 `nativeCursor` 后跳过 `source.kind === "auto-memory"` 或 `source.plugin` 含 `auto-memory` 的消息，不生成观察素材。
- **主快照去一次性变动源（消除同形态精简帧 2,424 ↔ 2,514 横跳重发）**
  - 移除精简版 `renderSlimSnapshotPre` 里只出现一帧的一次性「本轮已自动想起 N 条」动态行（保留静态唤回声明 `snapshotSlimRecallNote`）；M6 尾注正文保持 `renderTailFor` 原样输出（不附加尾行，严格保留 packet 的固定 Verify 收尾契约），由独立消息自身完整呈现。
  - 移除 `renderMemoryDynamic` 里一次性消费 `planUpdatePending` 的白板待更新块，改由 `pre-step` 投递独立的一次性提醒消息（`source.kind='auto-memory'`, `channel='dsh:auto-memory-notice-pre'`, `form='notice'`，官方 UI 同样显示为「上下文注入 · auto-memory」卡片）。同时投递前备份、异常回滚 `planUpdatePending` / `reflectionShownSession` 一次性消费状态，保证绝不静默漏投，且尊重 `promptSectionToggles['plan-update-request']` 开关。
  - 结果：非授予步骨架提醒与精简版各自字节恒定，宿主 `RuntimeContextProjection` 自动去重，不再因一次性块出现/消失而整包重发。
- **消除发布包对 `@deepseek-ai/dsh-llm` 顶层静态裸导入的安装风险**
  - 官方 profile 默认 `autoInstallPeers: false`，且 `tools/release.mjs` 生成的发布包 `peerDependencies` 仅含 `@deepseek-ai/cordis`、不携带 `node_modules`。此前 `lib/index.js` 顶层静态 `import { createUserMessage } from '@deepseek-ai/dsh-llm'` 在未映射该包的安装环境下会直接导致插件加载阶段抛 `ERR_MODULE_NOT_FOUND`。
  - 改为运行时优先动态 `import()` 获取宿主工厂，失败时使用与宿主 `createMessage` 完全一致（字段顺序、`role`、深冻结、`randomUUID()` id）的本地实现兜底。新增 `tests/smoke/smoke-test-prestep-stable-delivery.mjs` 锁定全新安装与投递不变量。
- **新增主动查看完整记忆全貌入口 `memory_read(kind="overview")`**
  - AI 可随时调用一次拉取等同完整记忆包的用户规约 / 项目笔记 / 交接白板 / 账本 / 事件 / 画像全文；自取工作区路径（不依赖注入时 `state.ws` 是否就绪），纯只读：完整保存并恢复运行时投递草稿、回执、档位、序号与 `_recallStats` 计量，不影响自动投递节流。
- **`independent-delivery.js` 明确标注为预留接口**
  - 在文件头与 import 处注明「预留给官方团队未来原生适配，未适配前严禁接线、不要删除」，逻辑代码未改动。


## [3.4.10] — 2026-12-13 · Patch: subagent settlement, limited fold, quiet workbench, PLAN finalization

Baseline: public tag `v3.4.9` (`9de89105`). This patch contains only #602–#606 and the regression/adaptation changes they require. Development-branch work (delivery policy changes, workbench UI beyond #605, and other in-progress lines) is deliberately excluded.

### Verified locally (see Verification below)

- **#602 switch guard**: an empty or missing switch id no longer increments the failure counter, overwrites the stored error, or persists state. Only a real, matching switch id is recorded (#602-A). Regression：`smoke-test-p2-delta-engine` 33/0, with the isolation mutation removing the guard failing exactly on `#602-A1`.
- **#602 cold start**: the Python sidecar acquires an independent per-generation startup allowance, so a slow first start (ONNX model load) is no longer reclaimed by the frame watchdog. Normal short requests still answer on their own deadline; the fix does not raise any business timeout. Regression：`smoke-test-sidecar-watchdog` 136/0 and `smoke-test-m70` 92/0.
- **#603 limited fold**: only attachment-free assistant display copies are folded. The user original, attachments, and the underlying session log are unchanged; long-text budget and non-foldable paths are covered. Regression：`smoke-test-issue603-limited-fold` 8/0.
- **#604 / memory_maintain**: typed settlement receipts are preserved on RC1, and refusal, empty body, timeout and success are distinguished. A blocked or refused run does not archive and does not write notes; retryable branches remain bounded by count and interval, and terminal refusals are not retried. `#582` still admits the delegated subagent task while suppressing settlement notices addressed to the hub itself. Regression：`smoke-test-issue604-rc1-receipts` 11/0, `smoke-test-issue604-implementation-selection` 9/0, `smoke-test-memory-maintain-typed-outcomes` 9/0, `smoke-test-issue604-rc1-native-contract` PASS.
- **#605 quiet workbench**: defaults to off. When enabled it only skips the automatic initialization confirmation; it does not suppress background work and does not fabricate `visibleAt`. Only the required frontend sources changed and the bundle was regenerated (`--check --strict` SYNC-OK). Regression：`smoke-test-issue605-quiet-workbench` 7/0.
- **#606 PLAN finalization**: cancellation and terminal settlement share one state lock, and every rename retry re-checks task identity and cancellation state synchronously immediately before the rename call. Cancel, explicit failure and unreadable state are distinguished. Regression：`smoke-test-issue606-host-plan-redraw` 14/0, with three isolation mutations (removing the commit guard, the pre-rename guard, or the config-io hook) each failing on the matching assertion.
- **GC retirement**: only the confirmed scope is removed — the subagent trace GC module and its automatic sweep. Existing user backups are untouched and compatibility entry points are retained. Regression：`smoke-test-subagent-gc` 3/0.

### Still awaiting real-host verification

- **#605 on Android / proot**: Windows test runs do not substitute for Android/proot acceptance. Not verified in this release.
- **#606 crash recovery**: PLAN writing and `upgrade-state.json` publishing are two separate atomic file commits, not a single transaction. Process-crash recovery between them is not verified, and no atomicity is claimed for the pair.
- **Live Desktop run**: the isolated-data checks (subagent receives its task and returns a body while the hub does not run an extra turn; refusal leaves sources and archives unchanged; a cancelled upgrade ends `cancelled` and does not write PLAN) are recorded separately in the host acceptance report. Anything not executed there stays unverified.

### Verification

- Full regression on this candidate: see `docs/internal/RELEASE-3410-CANDIDATE.md` for the executed command, PASS/FAIL/TIMEOUT/FLAKY counts and per-suite attribution of every failure.
- Static gates: `node --check` on `lib/index.js` and `lib/client.js`, real `import()` of the engine module, and `node tools/build-iter5-skin.mjs --check --strict` (SYNC-OK).
- Isolation mutations were run on private copies only; the shared tree was never mutated in place, and every mutation was reverted before the final run.

## [3.4.9] — 2026-12-08 · Migration reliability, workbench permissions, and calendar controls

### Implemented and regression-tested locally

- Upgrade completion now requires stable structured event evidence; empty shells cannot hide visible legacy notes, and explicit subagent failures remain failed (#601).
- Workbench permission/focus handling and calendar scope filtering with undo for completion/deletion are covered by targeted regressions (#581, #500).
- Existing user/project source labels remain intact; legacy project-rule classification and stored data are unchanged (#576).

### Still awaiting original-environment verification

- Verify #581 on a real DSH Desktop session: workspace-write setup, cross-directory write denial, background migration, focus recovery, and auto-continue permission inheritance.
- Host compaction deferral and the proposed #589 water thresholds were audited but not changed; #477 retention-weighting work remains measurement-only.

### Verification

- Full smoke on the final candidate: `node tools/run-smoke.mjs --jobs=2 --heavy-jobs=2 --timeout=180000` — 677 PASS / 0 FAIL / 0 TIMEOUT / 0 FLAKY.
- Release conversion preflight: `node tools/release.mjs 3.4.9 --dry-run` passed staging checks; it did not publish.

## [3.4.8] — 2026-12-07 · Session routing and migration recovery

### Implemented and regression-tested

- Workbench provider/model routing is validated and applied to the workbench Session only. It no longer calls the host API that also writes the deployment-wide default model (#594).
- A water-level crossing into a higher 10-point band refreshes advisory and handoff material while preserving native compaction and overflow as separate hard signals (#595).
- DSH 0.2.2-rc.1 receives one narrowly scoped retry using its nested subagent request shape when the flat call fails specifically with a missing request.parent TypeError. Other authorization and parent validation errors are not retried (#597).
- Upgrade failures with stopReason=error include the child Session turn/end.reason.error code and message in the migration status. Provider selection through the wizard was already present in v3.4.7; the original #596 report used v3.4.6.
- Correct the current Tier-0 default in the public whitepaper and homepage material to 600 tokens (B0 hard cap 800), and add a value-consistency regression.

### Still awaiting original-environment verification

- Verify on DSH Desktop 0.2.2-rc.5 that workbench model changes leave the global agent-default-model profile untouched (#594).
- Verify handoff refresh under a long-running session where native compaction is repeatedly deferred by pruning; this release does not change host pruning/compaction policy (#595).
- Verify subagent migration on the reporter's DSH Go 0.2.2-rc.1 build and on rc.3+ (#597).
- Re-test the #596 v3.4.6 migration failure on v3.4.8 and report whether the wizard provider route and detailed error status resolve it.

---

## [3.4.7] — 2026-12-03 · Startup, background work, and retrieval reliability

### Verified on an isolated DSH host

- A confirmed global tool-name collision leaves the existing tool owner intact and keeps Auto Memory's settings and diagnostics reachable (#586).
- Reflection reminders check the selected log date directly. An existing reflection stays out of the pending list, and an unreflected day remains eligible (#593).

### Implemented and tested in isolation

- Background consolidation keeps the original activation through a slow response. Cross-process job claims are serialized, completed output is attributed to its original turn, and an uncertain result still prevents duplicate dispatch (#585, #559).
- Preserve manual team pauses during recovery. Continuation reserves the source session before preparing materials, returns the recorded successor on replay, and uses the source session to scope confirmation and cancellation (#555, #571, #566).
- Water-level displays use the active route evidence and the measured session values. Pressure detection, background outcome reporting, and damaged or ambiguous old-session lookups retain their safeguards (#588).
- Settings and diagnostics count admitted rule text. Rows identify user and project sources. Recall supplements eligible coverage gaps with bounded work and preserves a disabled search status (#583, #576, #460, #476).
- Python setup verifies the selected ONNX Runtime distribution and provider before switching the active environment. A failed or canceled install preserves the previous environment (#563).
- The earlier fixes for provider selection and disabled-tier snapshot retention are included (#558, #587). The recall diagnostic preserves the observation identifier (#574).

### Remaining environment verification

- The CUDA success path, supplier-specific overflow replies, and permission inheritance and registration across two real Desktop hosts remain to be verified in those environments. The patch retains existing rule classification and search visibility policies.

## [3.4.6] — 2026-11-26 · Hub task delivery and explicit fact protection

### Verified in the fact store

- Automatic inference can no longer replace a current fact that the user explicitly recorded. Users can still correct their own facts. The store checks provenance under the write lock and reports a protected-fact refusal. Regression tests cover legacy provenance, batch commit and rollback, and retry after a failed write. [#550](https://github.com/Aik358/dsh-auto-memory/issues/550)

### Implemented and tested in isolation

- The hub admits the first delegated task on DSH 0.2.3 using the host's subagent identity fields. The filter still drops settlement notices addressed to the workbench. The official DSH 0.2.3-alpha.2 components admitted the delegated task in an isolated dispatch check with a stubbed execution step. A live Desktop run of background jobs is pending. Thanks to [@nohappiness](https://github.com/nohappiness). [PR #582](https://github.com/Aik358/dsh-auto-memory/pull/582)

### Contributor credits for changes shipped in v3.4.5

- [@HY-pt](https://github.com/HY-pt) contributed per-package confirmation for historical migration and bounded retry for the continuation ritual. [PR #546](https://github.com/Aik358/dsh-auto-memory/pull/546#issuecomment-7180854977) · [PR #522](https://github.com/Aik358/dsh-auto-memory/pull/522#issuecomment-7180856288)
- [@gezerui888](https://github.com/gezerui888) contributed Python worker reload after saving the activation mode and its regression coverage. [PR #471](https://github.com/Aik358/dsh-auto-memory/pull/471#issuecomment-7180857758)

The remaining follow-ups and original-environment checks are tracked in [#584](https://github.com/Aik358/dsh-auto-memory/issues/584).

## [3.4.5] — 2026-11-25 · Correct memory delivery during tool runs

### Verified fixes

- Memory delivery now classifies each model request using the messages received for that request. An earlier user message can no longer make a later tool step use the user delivery tier when unattended delivery is off.
- The preliminary assembly preserves the currently retained memory section. Only the assembly used for the model request can consume a delivery grant, and it can reuse the full frame only for that request.
- A desktop restart test ran with unattended delivery off. The user request received a full snapshot, the next tool request switched to the run reminder, and subsequent tool requests retained that reminder. Local regressions also cover a user message during a tool run, 45 tool continuations in one turn, watermarks, and compaction.

### Test maintenance

- Repaired seven existing regression tests that had been blocking clean-checkout validation: two line-ending guards now accept the repository's LF format; EV4 and migration tests use checked-in fixtures; the EV4 generator is delivered when its guard suite is shipped; and the browser test discovers Chrome or reports an explicit environment skip (CI requires Chrome). The release docs-overwrite guard now parses NUL-delimited Git paths, preserving Unicode filenames. These are test/tooling corrections, not changes to EV4 or migration behavior.
- Full regression filters: `node tools/run-smoke.mjs --jobs=4 --timeout=180000 --exclude=-live --exclude=m79-feature-v2 --exclude=m710-fv2-emit --exclude=c4-fresh-install` (653 runnable entries; 9 explicit exclusions). Because an isolated candidate worktree has no project whiteboard data, only `smoke-test-v5-p5-tier-plan-real.mjs` used the real workspace cwd; all other suites used the candidate cwd.
- Final candidate result: 652 PASS / 0 FAIL / 0 TIMEOUT / 1 FLAKY in 295.3 seconds. The FLAKY suite (`smoke-test-py-runtime-chain.mjs`) passed its serial retry (4.5s). The 9 excluded suites are the six live integrations matched by `-live`, the two M7 model/venv suites, and C4 fresh-install requiring its local packed model artifact.
- Targeted checks: browser DOM/CSS and three mutations PASS 15/0; release delivery and Unicode documentation-path guard PASS 31/0; migration prompt PASS 100/0. Environment: Windows x64, Node.js v24.18.0, Google Chrome 158.0.8127.36.

### Implemented locally; target environment not yet verified

- Issue #580: the upgrade wizard now omits reasoning-effort overrides by default, only offers model-declared options, and validates explicit choices before spawning. Provider errors are carried into the failed upgrade state, and workspaces with no write evidence are counted as failed. “Later” uses the server-reported snooze window; “Do not ask again for this workspace” persists across restarts.
- Local runtime and UI regressions cover these paths, but the reported DSH Desktop 0.2.2-rc.5 + apigoto/deepseek-flash combination has not been re-tested with a live model. This is not claimed as target-environment verification.

### Known behavior and verification limits

- The Run-off reminder still includes maintenance guidance. Changes to the associative recall section can cause the host to resend the whole context snapshot.
- Desktop verification used the default event-view mode. The release notes record the test environment, regression command, and results for the packaged candidate.

## [3.4.4] — 2026-11-24 · 修复版

> 自 `3.4.0-alpha.6`（2026-11-05）以来累计 **203 个提交**，主线为「记忆单元从流水账迁到事件」的收尾三批：
> **批次3**（事件视图 EV / 归并 CO / 三态投递 U3b）、**批次4**（五项投递与画像能力）、**批次5**（铭文升级 + 运行档默认关闭）。
>
> 下面按仓规把「**已确认**」与「**未验证 / 已知限制**」**分开列，不混写**。
>
> ⚠️ 本版**未做真实模型对照实验**：铭文是提示词，其行为效果只有真实模型能验证；所有行为结论均归入「未验证」组。

### 已确认 · 批次 3 收尾（2026-11-22）

- **事件视图（EV）** `4e69a3b1`：四段/检查点/目录/来源指针与「最新优先」预览；与帧计量统一联验。
- **归并（CO）** `c6c32c21`：五类来源、`days` 过滤；「独立（无）」与「未知」状态不写。
- **三态投递开关（U3b）** `82c89d9c`：`deliveryPolicy.deliveryMode` = `legacy` / `eventView` / `units`，缺省 `eventView`。
  **兼容纪律**：`off` 与改前**逐字节相同**（`legacy` == `decdeccf` 基线、`eventView` == 批次 A 基线，各三场景验证）。

### 已确认 · 批次 4（2026-11-23）

- **4.1 画像读取 person 库** `0880b650`：`accepted` / `used` 及白名单内 `authorResponse` 可进画像；`retrieved` / `delivered` 仍被过滤。三种投递模式均用实际引擎渲染验证，专项 8/0。
- **4.2 技能按范围保存** `3a4d5d0c`：`scope=workspace` 写当前工作区库，省略 `scope` 继续写全局库；同名技能合并读互不覆盖，专项 8/0。
- **4.3 回读最新全局时段总结** `88ea88a9`：`memory_read(kind="summary")`；**这是全局总结不是工作区总结**；排序按 `generatedAt` 降序 → mtime → 文件名降序，专项 7/0。
- **4.4 全局总结目录字节数** `9ee1076d`：诊断读数等于 `MEM/summaries` 真实字节，专项 3/0。
- **4.5 按单位组装去重** `ba8c41b2`：仅 `units` 生效，账本完整段原位保留、检查点省去同文字段；差一字符两份均保留，专项 19/0。
- **设置页三态选择器** `886caa09`：设置页可切换 `deliveryMode`，交付设置套件 30/0（现已 32/0）。

### 已确认 · #577 工具描述的记忆路径为旧版布局（2026-11-24）

**现象**（issue #577）：集中式存储改造后，项目记忆实际落在 `~/.dsh/memory/workspaces/<key>/`，但 4 个工具描述仍写 `.dsh-memory/`（旧版分散布局）⇒ 模型按描述去工作区找文件会落空，进而误判「记忆没写进去」或重复建目录，排查时也被误导。

**核实**（逐条对照代码，非采信描述）：
- `projectDirOf()` → `workspaceStorageDirPre(wsKey(ws))` → `path.join(memoryRoot, wsKey)`；`.dsh-memory` 仅作**旧版迁移来源**与绝对路径兼容，**当前不写入**。
- 用户级压缩归档的真实落点是**单个文件** `~/.dsh/memory/archived-user.md`，不是 `archive/` 目录 —— issue 未提、但我一并查明并修正（`memory_user` 描述同样写错）。
- `reflectionShownSession` 记已提示日期 ⇒ 「漏落盘」的真实后果是**本会话内不再提醒 + 下个新会话再提醒且内容丢失**，原描述「后续轮次重复出现」与实现不符。

**修复**：
- `memory_log` / `memory_note` / `memory_maintain` / `memory_reflect` 四段描述统一改为**「本项目记忆目录（集中式，默认 `~/.dsh/memory/workspaces/<工作区>/`）」**，并给出相对子目录（`archive/`、`reflections/`、`handoff/`）。
- `memory_log` 额外加一条**显式警示**：不要在工作区下的 `.dsh-memory/` 找文件（那是旧版布局）—— 把曾经的错误认知反转成防错提示。
- `memory_user` 归档落点改为 `~/.dsh/memory/archived-user.md`（按真实实现）。
- `GUIDANCE` 常量同步改为集中式口径。
- 反思提示语改为准确后果：**本会话（当前 runtime）内不会再次提醒；下一个新会话仍会再提示，且反思内容丢失**。

**验收**：新套件 `smoke-test-issue577-tool-desc-memory-path.mjs` **33 PASS / 0 FAIL** —— 含 4 个工具描述 + GUIDANCE 口径断言、`projectDirOf`/`workspaceStorageDirPre` **功能锚**（代码事实，防文案再次漂移）、反思后果与实现一致性、以及 **5 条变异反向验证**。
### 已确认 · #578 旧格式升级向导死锁（2026-11-24）

**现象**（issue #578，macOS 用户报，含宿主默认工作区）：第 1 页点「开始整理」恒报「当前工作区不在工作区清单内，请在第 2 页改选」，而**范围选择器只在第 2 页**、进第 2 页的校验又在该情形直接 `return` ⇒ 永远进不了第 2 页 = **死锁**。

**根因（三处，前两处是真正第一因）**：
1. **`apiGet` 的 sessionId 白名单漏了 `upgradeWorkspaces`**（只列 `external`/`file`/`eventList`/`upgradeStatus`）⇒ 清单请求不带会话身份 ⇒ 后端解析不出当前工作区 ⇒ 所有行 `matchedWsKey=null` ⇒ 前端误判「不在清单」。
2. `ensureInventory` 未携带弹窗已知的 `ws` ⇒ 即使会话解析失败也无兜底。
3. `onGoP2` 在未匹配时直接 `return`，把出口（第 2 页选择器）挡在执行之后。

**修复**：
- **白名单补齐**：`API.upgradeWorkspaces` 纳入 `apiGet` 的带 sid 名单（与 `event-*` / `upgrade-status` 同源）。
- **双保险**：`ensureInventory` 同时携带 `ws: wsNow`；后端新增显式 `ws` 入参并**优先于**会话解析结果。
- **死锁解除**：判定抽成纯函数 `upgradeWizardGoP2GatePre`，`allow` 恒 `true`（第 1 页不再可能被挡住），改为**进第 2 页并显式告警**；仍**不替用户改范围**（保 #557：范围失效时拒绝执行，但不得卡死入口）。
- **语义纠偏**：区分两种成因——`wsNow` 为空 ⇒「**无法确定**当前工作区」（能力缺口）；`wsNow` 非空且未匹配 ⇒「清单里**没有匹配到**」（事实判定）。文案改为指引「**本页**改选」，不再指向用户此刻不可达的第 2 页。
- **附带观察**（issue 同报）：工作区关系页「已发现工作区」实为**活跃度前 8**（AI 总结有成本，故截尾）。后端 payload 新增 `sampleLimit` / `discoveredTotal`，两处标签改为「活跃前 N（共发现 M 个目录，按活跃度排序）」，不再让用户误读为全量。

**验收**：新套件 `smoke-test-issue578-upgrade-wizard-deadlock.mjs` **33 PASS / 0 FAIL** —— 含**真执行** `apiGet`（fetch 桩捕捉真实 URL）、**真调用**两个纯函数、8 条成因区分正反例、6 条接线结构守卫、**4 条变异反向验证**。
### 已确认 · 安全修复（2026-11-24）

- **一键更新路由的 shell 注入**（外部安全报告 `update-route-rce`，已独立复现）：
  - **缺陷**：`lib/index.js` 更新 handler 把 registry 的 `dist-tags.latest`（**网络输入**）直接拼进 `child_process.exec` 命令串；`exec` 走 shell ⇒ `&` 可串联任意命令。实测 `target = "3.4.3 & echo INJECTED > PWNED.txt & rem"` 后半段照常执行。
  - **定性**：已发布的**本地提权 + 供应链投毒放大器**，**不是**远程未授权 RCE（需点「一键更新」且过 4 道前置门槛）。根因是输入端跨了信任边界。
  - **三层防御**：
    ① **信任边界**：新增 `lib/release-spec.js`（纯函数，无副作用）——`validateReleaseVersionPre` 严格 semver 白名单 + 长度上限 64 + 片段级检查；`buildInstallSpecPre` 非法即不产出规格串，**绝不降级成 `@latest` 静默继续**。
    ② **不经过 shell**：安装改用 `execFile(bin, args, { shell: <仅 Windows> })` + 参数数组，元字符只是普通实参。Windows 上经 shell 但**已无网络值**（spec 已过白名单）。
    ③ **纵深**：`checkUpdate` 取数处即校验，非法值不进 `result.latest`，并置 `latestUntrusted` + `latestRejectReason`，让所有消费方拿不到裸串。
  - **可观测**：拦截时记 `update-route-unsafe-version` 诊断（只记长度与类型类别，**不记原文**——原文可能是构造串，记下来等于把日志变成注入面）。
  - **验收**：新套件 `smoke-test-update-route-rce.mjs` **44 PASS / 0 FAIL**，含 8 条恶意串负路径、8 条合法串正路径、5 条源码结构守卫、4 条**变异反向验证**、3 条端到端语义。
### 已确认 · 迁移与在飞任务修复（2026-11-23）

- **在飞任务身份改用作业表** `2ca5d2bf` 之后：子代理会话登记从 `_crossWsSubagentSessionIds`（WeakSet）改为 `_inflightUpgradeJobs`（Map）+ `upgradeExecutorJobPre()` 反查。
  - **旧机制的问题**：WeakSet 不可枚举，白名单合成必须另记一份；进程重启即清空，身份不跨重启。
  - **新机制**：作业表同时承载 `executorSessionId`，会话→作业可双向反查；`runSubagent` 末尾新增可选 `upgradeJobId`。
- **#523 在跑任务被判孤儿并重启**：调用方传 `inflightJobIds`、`team-baseline.js` 读 `inflightIds` ⇒ `ids` 恒 `[]` ⇒ 同世代在跑任务也判 orphan，每点一次「立即整理」就重启新任务。修法统一为 `inflightIds`。
  - **验收含 5 条变异反向验证**：MUT-523c（第二次返回不同 jobId）· MUT-523d（误判 orphan 并写标记）· MUT-523d2（起了第二个子代理）· MUT-523e（产品源文件全程未被改动）。
- **工作区清单可按已选范围传入**：`buildWorkspaceManifestPre(scope, workspaceKeys, currentWs, scopedInventory)` 新增第 4 参，避免重复构建清单。
- **`missing-target` 诊断保留定性**：`条目缺 target` 仍标注「（旧版条目的已知缺陷）」，不因文案精简而弱化归因。
### 已确认 · 批次 5（2026-11-23）

- **铭文升级** `9b2ec568` + `262c354f`：采纳用户逐字审批的版本，修正工具调用契约缺陷（`memory_recall` 归档/事件检索补必填 `query`、`memory_log` 预检补 `note`、R4 文档定位参数、`kind=plan` 正文要求），补入**用户画像生成条件**（`stage=accepted/used`、`kind=authorResponse`）。
  - **存储布局**：`snapshotInscription` 1,671 字符 + `snapshotInscriptionArchive` 117 字符；**渲染 1,792 / 加前导 LF 1,793**，UTF-8 2,887 字节，渲染 SHA256 前缀 `42f6e31b25ecd241`。
  - **消除既有缺陷**：生产原先存在**两个 ⑦**（模板内嵌一条 + 归档层一条），本版归并为唯一一条。
  - **护栏**：G4-6 三条断言上限统一 **1,900**（原 1,700），并修掉一条**更严的相对断言**（`total+1 <= 1700`，它会把真实生效上限压回 1,699，使放宽形同虚设）。
- **运行档默认关闭** `c7ee3b10` + `262c354f`：新增专用开关 `runTierInjectEnabled`（缺省 **false**），`run_full` / `run_slim` 默认不注入，可在设置页搜索「无人值守投递」手动开启。
  - **不复用旧总闸** `snapshotTieredInject`：否则会连坐关闭 `human_slim` / `post_compact` / `handoff_carry`。
  - **关闭后仍有记忆骨架**：保留 `<memory_system>` 开合、当前工作区、检索指引、维护块，铭文置于闭合标签前；仅省去白板/账本/事件卡/画像等大段正文。
  - 四档（`human_full` / `human_slim` / `post_compact` / `handoff_carry`）逐档验证未受影响。

### 验证

- **全量回归**：`PASS 653 / FAIL 0 / TIMEOUT 0 / FLAKY 2`（344.1s，`--jobs=8 --timeout=180000`）。
  - 两条 FLAKY（`upgrade-apply`、`v4-u6-memory-upgrade`）经**串行单跑验证全绿**（97/0、37/0）⇒ 并发抢占，非本版改动。
  - **口径说明**：`run-smoke.mjs` 的 FLAKY 为「并发抢占 + 串行重跑通过」，**不计入 PASS**。
- **专项**：运行档专项 17/0；G4 白板守卫 11/0（含客户端/服务端逐字镜像）；r26 跨层 26/0；交付设置 32/0；范围过滤 57/0。
- **接口计数**：`verify-docs` 全部一致 —— **22 工具 / 87 路由 / 183 设置键**。
- **生成器**：`build-iter5-skin --check` = `SYNC-OK`（源 × 生成器 == `lib/client.js`）。

### 未验证 / 已知限制

- **真实模型对照实验未执行**（本版最大验证缺口）。铭文是提示词，其**行为效果**（模型是否按新措辞顺序调用工具、是否正确跳过、画像入选是否命中）**只有真实模型能验证**。已给出的替代证据仅限：①静态契约比对（工具名/枚举/必填项与 schema 一致）②`t7bcd` 纠偏措辞守卫 ③单元与集成套件。**这些都不构成行为证据。**
- **运行档关闭后的实际体验未经真实长任务验证**：关闭时非真人帧只保留骨架 + 铭文，长工具循环中模型是否会「忘记」账本/事件要求、收尾时才补，**未在真实模型上观察**。
- **`eventView` / `legacy` 的重复投递**：账本段落与检查点字段规范化后逐字节相等且同帧时，这两档仍可能各投递两份。精确去重仅在 `units` 生效（字符路径无字段边界元数据，改动会破坏上述等价基线）。**本工作区抽样：75 事件 / 3,457 条检查点正文 vs 最近 5 份账本 25 段，命中 0（0.0%）**；同文夹具 `units` 去重后单帧 4,466 B → 4,417 B（−49 B / 1.1%）。
- **遥测、真实 HOST 与发版链路**：本版未新增网络请求（插件仍为零遥测）；`r26` 等基线锁已按守卫报出的 actual 重钉，但**跨机、跨 Node 版本的一致性未验证**。
- **迁移路径**：`runTierInjectEnabled` 缺省 `false` 对**已装用户**的迁移行为（只在不存在的键上补 `false`、不覆盖用户已手开的 `true`）已在代码中落实，但**未在升级后的真实 profile 上验证**。
## [3.4.0-alpha.6] — 2026-11-05

> 本版为 **preview 修 bug 版**，主线为「跨工作区升级向导补齐 + 回归防线加固」。
> 下面把「已确认修复」与「未验证 / 已知限制」**分开列**，不混写。

### 已确认修复

**1. 测试收尾抛异常却 exit 0（#536）—— 回归防线现在能抓假绿了**

- **现象**：套件主测试体全绿，但收尾阶段抛异常被插件的 `uncaughtException` 处理器吞掉，进程仍 `exit 0` ⇒ 回归显示通过，实际每次都在抛。
- **根因**：① 变量名不匹配（`const interval/timeout/fetch` 存了引用，清理时却写 `globalThis.setInterval = iv`，`iv` 从未定义）；② 插件级 `uncaughtException` 处理器吞掉异常，进程正常退出。
- **修法（两层职责分离）**：
  - **测试侧护栏** `tests/smoke/_exit-guard.mjs`：**再挂一个** `uncaughtException` 监听器（**不摘插件那个**，实测两层可共存），记账 + stderr 打 `[smoke-fatal]`，并在 `process.on('exit')` 里置 `process.exitCode = 1` —— 实测**能压过套件末尾显式的 `process.exit(0)`**。
  - **运行器边界** `tools/run-smoke.mjs`：子进程 `code === 0` 但 **stderr** 出现致命标记 ⇒ 判 **FAIL**，对全部套件生效，无需改造历史套件。只看 stderr（插件与护栏都写 stderr；连 stdout 一起扫会把「套件 echo 证据」误判，实测踩过）。
  - **豁免机制**：不用「按套件名白名单」（那等于让该套件永久脱离防线），改为**显式标记 + 按行信用抵扣** —— 标记行 +1 信用、致命行 -1，信用不足即违规。豁免粒度是「那一次异常」，无法整段洗白。白名单代码已彻底移除。
- **验收**：主测试体抛错 ⇒ 非零；finally/清理抛错 ⇒ 非零且后续清理仍执行；新增套件 37 PASS / 0 FAIL / 0 SKIP。
- **★这条修复的连锁价值**：防线一上线，全量回归立刻暴露出 **6 个「一直绿着、实际每次都在抛」的既有套件**。

**2. 上述防线揭穿的 6 个既有假绿套件 —— 逐个定性后全部修好，0 个真产品缺陷**

| 套件 | 定性 | 真实原因 |
|---|---|---|
| `isolation` | 判据过期 | 注入面按设计分档（首帧完整 / 次帧精简），断言「两帧逐字节相等」恒假 |
| `reflect` | 判据过期 | 同上（精简版不含反思段）；另有泄漏断言扫到七周前的历史残留目录 |
| `task33-percept-production` | 判据过期 | #543 给 `memory_log` 加了话题归属，不传 `eventId` 且主题不匹配就会新建事件 |
| `v4-u6-memory-upgrade` | 夹具缺依赖 | `ctx.get:()=>undefined` ⇒ `subagents-unavailable` 短路，后台链不启动 |
| `consolidate-isolation` | 夹具缺依赖 | mock 了旧 `start()` 而产线先走 `startActivation`；且缺工作台归属致 E2 门判 `owner=orphan` |
| `la-audit-fixes` | 防线假阳性 | stderr 来自它**自己设计的负路径**（故意摘掉监听器验证「异常无人接管」），`spawn python ENOENT` 是夹具自造字符串，**未实际执行 spawn** |

全部已修，6 个套件单跑均 EXIT=0、SKIP=0；关键判据做了变异验证（改坏⇒红、还原⇒绿）。

**3. `shadow-host.replayFromFile` 调用未定义函数（#539）**

`lib/shadow-host.js:399` 调用 `replay(fixture)`，但该文件只 import 了 `replay as replayCore` ⇒ `ReferenceError`。改为 `replayCore(fixture)`。

**4. `inflightJobIds` 参数名不一致致在跑任务被判孤儿重启（#523）**

`lib/index.js` 写侧用 `inflightJobIds:`，读侧（`lib/team-baseline.js:490`）读 `inflightIds` ⇒ 在跑任务永远读不到 ⇒ 被判孤儿并**重启**。改写侧为 `inflightIds`，与 JSDoc 及读侧对齐。

**5. 摘入社区贡献的真执行测试（PR #471）**

该 PR 的 lib 修复已在主线且更完整（`typeof` 守卫 + `try/catch` + `diag`，reason `'semantic-emit'`），但其测试有独立价值：新增 52 行真执行测试（真起 worker 子进程，1381ms），**6 tests / 6 pass / 0 fail / 0 skip**。

**6. 其余后端修复**：#528 团队同步字段双向对称、#529 append 重放检测顺序、#531 握手验签收窄、#534 响应体流式读取、#535 v1 事件写侧兼容、#538 report/diag 鉴权收窄、#543 memory_log 话题归属、#544 白板范围条抽出。

**7. 前端映射修复**：身份轮询签名修正（旧版把字符串当函数调用 ⇒ TypeError 被 try/catch 静默吞掉，setter 实际 0 次、页面停在旧工作区数据）。

### 未验证 / 已知限制

- **本版全部修复未随任何已发布版本经过真实用户实机反馈**：只有自动化套件与本机手工验证。按发版纪律一并归入本组。
- **`--jobs=8` 并行回归存在并发假红**：本机实测同一提交下，`--jobs=8` 会不稳定地出现 1 条失败（两次分别命中 `issue207-processes` 与 `v4-u6-memory-upgrade`，两者单跑各 3 次均 EXIT=0）。**`--jobs=4` 稳定全绿（568 PASS / 0 FAIL / 0 TIMEOUT，161.9s）**。这是运行器层面的既有问题，非本版引入；重负载套件的降并行分组尚未做。
- **`v3314-continuation-timeout` 单跑 161s**，直接决定全量回归墙钟下限（161.9s）。它是在测超时，慢属设计使然，本版未优化。
- **`artifacts/e8-visual/` 有约 5 万个未跟踪文件**（含 Chromium profile 缓存 `.cdp-*/`），本版未清理，留待后续单独处理。
- **PR #522（接续仪式有界重试）与 PR #475（tier0 观测）未进本版**，已裁定延至 alpha.7。

---

## [未发布] — 团队线迁移引导与记忆投递（草稿，未发版）

> 本文是**草稿**，尚未随任何版本发布，也未经用户实机验证。发布时请并入对应版本号段落。

### 已确认修复

**1. 升级向导的「范围选择」此前是空壳，现已真正生效**

- **现象**：界面上选「仅当前工作区」，后端仍会整理**全部**工作区。界面显示「已选 1 区」，实际处理 3 个区。
- **根因（四处同时成立）**：① 前端把 `scope` / `workspaceKeys` 写进请求，但后端**零读取** `workspaceKeys`；② `buildWorkspaceManifestPre()` 签名无参，清单恒为全部工作区；③ `perWorkspace` 恒为空数组，逐区状态无从显示；④ 提示词写死「只处理上表这 N 个工作区，一个不许漏」——即使拿到窄清单，子代理也会以为漏扫而**自行补扫**。
- **修法**：新增 `resolveUpgradeScopeRowsPre` 作为范围过滤的**唯一实现**（清单生成与逐区状态初始化共用同一判据）；清单签名改为三参；提示词按实际生效范围分支（收窄时明写「其余 N 个区不在本次范围，不要去扫、不要报成遗漏」）；`perWorkspace` 按所选范围初始化并在终态整批标注。
- **一处必须知道的实现坑**：不能用 `want instanceof Array`（跨 realm 恒为 false —— vm 抽取/沙箱/worker 场景下 subset 会静默退化成「按字符串全等匹配一个数组」⇒ 恒 0 命中 ⇒ fail-open 回全量 ⇒ 范围选择又变假），已改显式布尔标记。

**2. 团队模式 + 旧格式库时「两个弹窗同时弹」**

- **现象**：团队卡片（`canUpgrade`）与三页向导（触发闸）在「团队 + 旧格式库」时条件完全重合 ⇒ 两个 `fixed inset:0` 遮罩同时挂载、卡片重叠。
- **修法**：新增 `upgradeSurfaceOwnerPre` 作为**前台权唯一裁决**，两个组件都按它决定是否渲染；团队卡片降为「发布/订阅」动作面板。
- **穷举验证抓到的一个真缺陷**：卡片知道自身 `sticky`（#524 终态不卸载），而向导每轮只看服务端状态 ⇒ 团队 + legacy + done 时**仍然重合**（32 组状态穷举出 8 组重叠）。补共享事实位 `__upgradeSurfaceTeamSticky` 后降到 2 组（`running + sticky`），再把 `running` 提到 `sticky` 之前 ⇒ **0 组重叠**。
- **#524 未被推翻**：`phase` 仍是 `done` 时 `sticky` 依然压过 `legacy`；只有**重新开跑**（`phase` 回到 `running`）才让位 —— 因为此时卡片展示的是上一轮的过期结果，用户要看的是这一次的进度。

**3. 团队基线上传前缺少「范围是否覆盖当前区」的把关**

- **现象**：整理**可以**多区，但 `uploadBaselinePre` 只打包**一个**工作区（outbox key 固定 `baseline:current`）。若当前区不在所选范围，整理完点上传，发出去的是该区**整理前**的旧内容 —— 与 #481「整理没完成就打包」同族，只是换了一个维度（空间而非时间）。
- **修法**：新增 `upgradeTeamPublishGatePre` 前置门，拒绝时**不发请求**并说清原因；新增 `upgradeUploadScopeNoticePre` 在**选范围时就提示**后果（不等用户到发布页才发现），并给出两个出路。

### 已确认功能 · 批次 4 与投递设置

- **4.1 画像读取 person 库（`0880b650`）**。`accepted` 或 `used` 记录及既有白名单内的 `authorResponse` 可进入画像。`retrieved` 和 `delivered` 仍被过滤。三种投递模式均用实际引擎渲染验证，专项 8/0。
- **4.2 技能按范围保存（`3a4d5d0c`）**。`scope=workspace` 写到当前工作区库，省略 `scope` 继续写全局库。实际工具调用验证同名技能在合并读时各自保留，跨区隔离和非法范围校验通过，专项 8/0。
- **4.3 回读最新全局时段总结（`88ea88a9`）**。`memory_read(kind="summary")` 返回跨工作区汇总记录，按有效 `generatedAt` 降序，缺少有效值时用 mtime，仍相同时按文件名降序。反向 mtime 夹具验证主键优先，响应的 203 B 正文与磁盘 SHA256 一致，专项 7/0。
- **4.4 全局总结目录字节数（`9ee1076d`）**。诊断以 `MEM/summaries` 内的文件为准。实际 `/debug` 返回 171 B，等于夹具的 17 + 41 + 113 B。缺少主目录时显示不存在，专项 3/0。
- **4.5 按单位组装时去重（`ba8c41b2`）**。`units` 中完整账本段在原位保留，检查点省去与它相同的字段。差一个字符时两份均保留。实际组装验证同文由两份减为一份，无同文的三场景输出逐字节一致，专项 19/0。
- **投递模式选择器（`886caa09`）**。设置页可切换 `deliveryPolicy.deliveryMode` 的 `legacy`、`eventView`、`units`，缺省为 `eventView`。独立宿主验证切换、保存回读和删除回滚，交付时的设置套件 30/0。

### 文档与口径

- 「整理可多区、上传恒单区」已写入用户手册第 9.5 节（中英双语）。
- 费用口径已写进界面：打包/搜索/上传/应用**不消耗模型调用**因此恒 ¥0 —— 不是「免费额度」，也不是隐藏收费。

### 验证

- 全量回归 **PASS 564 / FAIL 0 / TIMEOUT 0**（162.4s）；套件 563 个。
- 新增守卫套件 3 个：`upgrade-scope-wiring`（38/0）、`team-upgrade-capability`（64/0）、`upgrade-surface-arbitration`（36/0）、`upgrade-batch3-ui`（40/0）。
- 变异负路径：删 `workspaceKeys` 读取 ⇒ 范围收窄断言必红；去掉 owner 收窄 ⇒ 两组件重合必现；发布门短路 ⇒ 「未发请求」断言必红。
- `verify-docs` 单独跑：**全部一致**。

### 仍在问题中

- **账本与检查点同文**。账本段落与检查点字段去掉首尾空白、统一 CRLF 为 LF 后逐字节相等，且出现在同一帧时，默认 `eventView` 和回滚档 `legacy` 可能各投递两份。本工作区抽样比对 75 个事件的 3,457 条检查点正文与最近 5 份账本的 25 段，命中 0（样本 0.0%）。同文夹具启用 `units` 去重后由 4,466 B 降至 4,417 B，单帧少 49 B（1.1%）。字符组装路径缺少字段边界元数据，在这两档去重会改变 D30B-14 的兼容字节基线。
- **逐区进度仍是「清单级」不是「真逐区」**：`perWorkspace` 写的是「纳入范围的区 + 整批终态」，**没有**逐区完成时间。一个子代理顺序处理全部区，不存在天然逐区时序。UI 文案不得暗示实时逐区进度。真逐区需要「每区一个子代理」（成本 ×N）或 P7 草案文件信道，均未做。
- **范围与上传的耦合仍是设计约束不是能力**：上传恒单区沿用既有团队同步契约，本批只做「提前说清 + 拦住错误上传」，没有做多区上传。
- **`upgradeSurfaceOwnerPre` 的总线（「去发布 →」/「← 返回向导」）尚未接线**：批3 只接了纯判据，互达按钮仍待做。**注意**：请求位若做成常驻值会成为新缺陷（一旦置成 `team-card` 就永久压过向导），必须做成「显式动作 + 一次性消费」。

### 未验证

- 上述变更尚未随版本发布，缺少真实用户实机反馈。4.1–4.5 已在实际引擎或已注册路由及工具上完成对应专项，完整 DSH 宿主和真实模型轮尚未复测。
- 团队卡片「范围不含当前区 ⇒ 上传被拒」的**真实团队环境端到端**未验证（本机无第二台节点）。

---

## [3.4.0-alpha.5] — 2026-11-02 · 抢先预览版 · 第 5 次（Preview / Research Build）

### alpha.5（2026-11-02）· 只修 1 条高危缺陷

**#503 写入目标被会话绑定钉死，静默污染其他工作区**

- **现象**：在中枢工作区派出的整理子代理，按迁移清单去处理别的 12 个工作区。它能**读**任意路径，但 `memory_event` / `memory_note` / `memory_log` 的落点全部由 `resolvePaths(agent.session.header.cwd)` 决定 ⇒ 写入**永远**落在会话绑定的那个工作区，`working_directory` 切 cwd 不改变它。
- **后果**：13 个工作区只有中枢 1 个能写，其余 12 个的「渲染新白板」全部到不了；更糟的是执行者以为已写到目标目录，**实际静默落进中枢事件库**（用户实测已产生一条同源重复事件，只能事后人工 rename + close 留痕）。
- **修法**：三个写工具各加一道**完全自包含**的守卫 —— 目标与会话绑定不一致 ⇒ 明确拒绝，并在返回里写清「会话绑定是哪个」「你这次要写的是哪个」「切 cwd 为什么无效」「正确做法是什么」。
- **为什么是拒绝而不是自动改写到目标**：记忆的物理边界就是工作区（`wsKey` / `projectDirOf` 都按 ws 算），自动改写等于让一次调用隐式创建任意工作区目录 —— 那不是修 bug，是加一个新的污染面。
- **三条不误伤**：① 调用方显式传 `workspace` ⇒ 有意为之，放行；② `wsBound !== true`（冷会话/宿主重启）⇒ 拿全局 `state.ws` 兜底是既有契约，不拦；③ 取不到 `session.header.cwd` ⇒ 不拦。路径比较走 `realpathSync.native`，避免 junction/symlink 别名误判。
- **提示词层**：迁移清单新增「★写入口径」小节 —— 明确本子代理运行在中枢、表中其他路径只作**读取来源**；第 5 步只对中枢做，其余工作区**跳过并在报告里标注「未渲染（受会话写入边界限制）」**，不反复重试。

**一个必须记住的实现约束（本批踩了两次）**：这段守卫**不能**写成 `MemoryEngine` 的实例方法，也**不能**写成模块级函数 —— `tests/smoke/smoke-test-v4-h1b-memory-log` 与 `smoke-test-v4-memory-event-tool` 用 `new Function` 抽取工具代码体求值，它们的注入作用域里既没有实例方法也没有模块级符号，两种形态都会当场 `ReferenceError`（两种都实测踩中过）。它必须是一段**不引用任何外部符号的内联块**。

### alpha.5 · 仍在问题中 / 未验证

- `memory_event` / `memory_note` 的显式 `workspace` 参数**尚未开放**（用户建议档 2）—— 它会把「记忆只能落在会话工作区」这一边界改成可跨越，需要连同白名单与边界校验一起设计，单列跟进
- 守卫只覆盖三个**写**工具；只读工具（`memory_recall` / `memory_read` 等）的跨工作区读取本就允许，不在本条范围

### alpha.5 · 验证

- 全量回归 **PASS 550 / FAIL 0 / TIMEOUT 0**（162.0s）
- 验收探针 **37 项全过**，含两条变异负路径：① 删掉比对分支 ⇒ 不一致也放行（回归到修复前「静默写错库」）；② 去掉 `realpath` 归一 ⇒ 别名场景复发
- 判据重钉 2 处：`r26` `1,428,461 → 1,433,565` / sha16 `341D90E6 → 1EDBA6D1`（净 +5,104 字符，全落手写区）；`iter5-skin` classicLF `1,429,664 → 1,432,538` / sha256 `2218102e93 → 95d87784bc`（Δ +2,874，全部来自应用内 CHANGELOG 字典条目）
- `build-iter5-skin --check --strict` = **SYNC-OK**；`gen-ev4-blocks --check` = **OK**（137,085 字符）；`verify-docs` 全部一致；`client-loadable` PASS 34 / FAIL 0
- CRLF/LF 纪律：`lib/index.js` 26,818 行纯 CRLF / 裸 LF 0；`lib/client.js` 23,913 处 CRLF / 裸 LF 0

---

## [3.4.0-alpha.4] — 2026-11-02 · 抢先预览版 · 第 4 次（Preview / Research Build）

> 只发 GitHub，不上 npm。本版修 alpha.3 发布后外部开发者新报的 **12 条**缺陷，并对其中属于「上批半修」的部分补齐另一半。

### 已确认修复（Verified fixed）

**会导致数据永久丢失 / 功能完全不可用的（4 条）**

- **#510 上传播链 100% 不可用（alpha.3 引入的回归）**：`uploadBaselinePre` 的方法体读 `o.ws`，但签名是无参、模块作用域里没有 `o` ⇒ 首句即 `ReferenceError`，被最外层 `catch` 吞成 `upload-threw`。「自己整理并上传」整条链**当前完全打不出包**。已统一参数契约（对象与裸字符串两种形态都接受）。**变异回退能精确复现原报错**。
- **#511 + #512 上行丢变更（与 #489 同族半修）**：`makeSender` 的 `idemKey` 回退成 `kind|key`，而 `entry.eventId` 恒为空 ⇒ 同一事件的 create / append A / append B 共用同一键，服务端按 idemKey UPSERT 会互相覆盖；且「操作身份」用的是 `hash(payload)`，`set X→Y→X` 的第三次会被当成第一次的重试直接丢弃。实测 3 条不同操作 idemKey 全等、`set X→Y→X` 只剩 2 条。现改为**操作实例 ID**并持久化到磁盘（不落盘的话重启后退回内容哈希，#512 当场复发），旧队列文件缺失该字段时逐字回退、向前兼容。
- **#513 下行 create 重放积累副本**：`create()` 注释写「同 id 已存在 ⇒ 报错」，实现却是**静默换随机 ID 并照样新增** ⇒ 1 次 create + 5 次重放得到 **7 个事件、7 个不同 ID**，而远端后续 append 打的是原 ID ⇒ 原事件永远收不到检查点。现改为幂等返回既有事件 + `deduped:true`；下游 applier 的 `created` 判据同步改为看 `deduped`。
- **#519 基线换库绕过事件写锁**：`event-store.js` 的注释早已写明「两条路径必须抢同一把锁」，但基线用的是 `writeTextAtomicPreSync`（只有 tmp+rename，不取锁）。实测持锁期间正常事件写**等满 5016ms 超时被挡**，而基线**立即成功**并把原事件整条冲掉（`eventLost=true`）。现把**整批**写入（备份/写入/回滚三集合）纳入 `withEventStoreLockPre`——不是逐文件取锁，逐文件仍会让在途写插进两个文件之间。

**团队基线按钮链（3 条，必须同批）**

- **#516 应用未绑定 checksum**：引擎判据是 `if (_expSum && ...)` —— 空串直接短路成「通过」，前端又从来不传 ⇒ **「不传」这条路把整道校验跳过去了**（实测：造真 offer + 不传 expected，一路走到 unpack-failed）。现引擎层缺参即拒、路由层缺参 400、前端新增 `offerSum` state 并在缺失时自拦。**三层同批**——只上后端会把按钮从「静默应用错库」变成「完全不可用」。
- **#517 把「没问过」说成「远端没有」**：`else if (reason === "no-offer")` 是**死分支**（`readBaselineOfferPre` 无文件时返回 `{ok:true, offer:null}`，从不返回 `no-offer`），于是「本地没缓存」被判成「搜索失败」；且 `_attempted` 是无条件置 true 的。现按真实情况分流 `not-attempted` / `search-failed` / `no-offer` 三态，并显式回传 `source` 与 `remoteDiscoveryAvailable`。**不改 `readBaselineOfferPre` 的返回形状**（那是 GET 分支的既定契约），改的是调用方的解释。
- **#518 等整理完成后无人续传**：门判据本身是对的（只有 `done` 放行），但 `wait:true` 之后**没有任何东西承接** —— 弹窗全生命周期只调 1 次 `upgrade-status`，`setInterval` 命中 0。现 `onStart` 返回 Promise + 回传 `jobId`，新增 `pollUpgradeThen`（3s×60、**校验 sameJob**、世代号防旧回调、卸载清理），上传绑定点击瞬间的工作区快照。**历史那次 done 不会被当成本次成功。**

**记忆层 / 注入 / 检索（3 条）**

- **#506 两处 must 段被缺省 2000 硬顶钉死**：`sanitizeForInjection` 的缺省不是「不截断」而是「截到 2000」，两处调用都没传第二参数 ⇒ 先把整段砍到文件**开头** 2000 字，再对这段取尾 ⇒ 实际注入的是「文件最开端 2000 字的尾巴」，与 `tail` 方向**相反**。实测把预算从 12000 调到 80000，两段恒 **2080** 字符。现显式传足够大的上限，让 `part()` 成为唯一截断点。⚠ 只放开上限、不加方向参数会得到 **19,955 字符的前段窗口，比修前更糟** —— 这条已作为独立负路径固定下来。
- **#508 智能检索与 `memory_recall` 不同源**：`collectHits` 不读事件库、也不读 PLAN ⇒ 同一份内容 `memory_recall` 命中而智能检索 0 命中。现纳入 PLAN / 最近账本 / **事件库正文**（带 `evt_` id 供下钻），并保持 fail-soft（事件库损坏不拖垮检索）。
- **#509 `evt_` ID 读取链断裂**：L0 默认返回 `evt_` id，提示语却统一写「传 `expand="mem_xxx"`」⇒ 按提示传回必被 `mem_` 正则拒绝。且 Tier-0 标题写「要原文用 memory_read」，而 `memory_read` 的 kind 枚举里没有 event。现新增事件下钻分支 `expandEventRecordPre`，两处提示语分流。

**可移植性 / 平台（2 条）**

- **#507 CI 21 条红全部来自测试自身**：17 条写死维护者本机路径（**不是 16 条**，作者漏了 `v5-p6-r6-regroup-apply`）、3 条依赖本机真实记忆数据、1 条基线锁依赖被 `.gitignore:55` 排除的未跟踪 `.bak`。已在非仓库位置 `git worktree` 实测 **17/17 exit=0**，变异用**不可达路径**验证鉴别力（改回真实本机路径不会红，那是无效判据）。假绿 8 条集中在 1 个套件（`F-5×3` 最危险：产品规则段真坏它们照样绿）。
- **Windows `rename` 平台缺陷**：状态文件落盘用 `renameSync`，而 Windows 在目标被占用时返回 **EPERM/EBUSY**（POSIX 是原子可覆盖）⇒ `cont-seq.json` 随机写入失败。现加有界重试（仅这三个 code，2s 上限）。**这是产品侧缺陷，Windows 用户同样会撞。**
- **测试并行污染**：`issue341-lockgate` 把变异文件写进**真实 `lib/`** 再 finally 删 ⇒ 与 `a2-hub-transactions` / `generator-guard` / `generator-idempotent` / `c4-fresh-install` / `depre-residue` 并行时随机 ENOENT、或被 `cpSync(lib)` 带进副本。已改为专属临时 lib 目录，实测运行期间 `lib/__mut-*` = **0**。

### 仍在问题中 / 未验证（Known issues / Not verified）

- **#514** 端到端下行需真实团队服务 ⇒ 本次只做到「applier 解析落点 + 映射函数」的协议层验证：**协议层已验证，真实团队服务未验证**
- **#508** 完整 `smartRecall`（含模型扩词）需 `runSubagent`/真模型 ⇒ **协议层已验证，真实模型未验证**
- **#519** 双进程 `append + apply` 的端到端交错**未联调**，只做到锁互斥 + 整批入锁的接线与单边取证
- **#507** 用 `git worktree` 跨目录 + 空 `HOME`/`USERPROFILE` 模拟 CI，**未在真 Ubuntu 上跑**
- **#516** 前端请求体按 `apiPost` 字面参数 + `client-loadable` 真执行验证，**未跑宿主 UI 抓包**
- **#516 附带竞态**：`applyBaselineOfferPre` 对同一份 `baseline-offer.json` **读了两次**，中间可被替换 ⇒ 「比对用的 A」与「解包用的 B」仍可不同。**刻意未与主修混在一个 patch**（否则验收无法区分），单列待办
- **#487** 驱动器判据已修，但装配层未接线 ⇒ 产线 fail-closed 停在 `pulling`
- **#457** 相似度函数已交付，查重接线未做
- **#460** 只加了覆盖比标注，按源补排需改库结构
- **#503** 写入目标 guard 未实现
- **#458 / #463 / #501** 部分验收只到协议层，真实 int8 模型与真实网络未验证
- **`sidecar-watchdog`** 是既有不稳定用例（单跑 5 次有 1 次失败），本批未修
- 架构 #465–#469、建议 #474 #477 #500、PR #475 #471、Hold #179 #201 均不在本版

### 验证（Verification）

- 全量回归 **连续多次 PASS 550 / FAIL 0 / TIMEOUT 0**（161.9s），与动手前基线逐项一致
- `build-iter5-skin --check --strict` = **SYNC-OK**；`gen-ev4-blocks --check` = **OK**（137,085 字符）
- `verify-docs` = **全部一致**；`client-loadable`（真执行 factory）= **PASS 34 / FAIL 0**
- `node --check` × 8 个改动文件全绿；CRLF/LF 无双字节混用
- 新增 5 份验收探针，全部带**变异负路径**：#510（正 5 + 变异 1）· #506（5 组，含方向负路径）· #511/#512（21/0，两条变异分别红在不同层）· #513（18/0）· #514（39/0 + 变异 1）
- 判据重钉 7 处，每处写明「为什么红、为什么这样钉」；其中 r38 抬上界时**额外加了一条「上界+1 必红」的鉴别力断言**——否则抬上界等于把检出能力悄悄调没

---
## [3.4.0-alpha.3] — 2026-11-02 · 抢先预览版 · 第 3 次（Preview / Research Build）

> **这不是正式版。** 不上 npm，只发 GitHub。
> 本版是一次**大规模缺陷修复批**：对仓库 48 条 open issue 做全量三录后按根因家族修复，
> 共**关闭 21 条**，open 从 48 降至 17（剩余为架构建议、PR、Hold 与三项有明确未完成项的）。

### 已确认修复（Fixed）

**后端 · 团队同步（数据安全类）**
- **#489 上行增量被吞** — outbox 身份键是 `kind+key`，同一事件连写三条增量只剩 1 条，前两条**永久不丢上行且无报错**。改为「操作内容哈希」身份键，11 处链路全改；磁盘格式零变化。实测队列 3→1 的丢失已修。
- **#493 + #490 事件下行双双失效** — `applyOneEx` 同步函数拿到 Promise 不 await（失败被记成成功并推进游标）；且 applier 读的 `_eventStorePath` 全仓零赋值（恒 `no-event-store`）。两条必须同窗口修，只修一条是半修。
- **#492 跨进程丢写** — event-store 只有进程内串行链。真双进程实测 **5/5 丢写**，修复后 **0/5**；摘掉跨进程锁可复现回归。锁与 `memory-writer` 抢同一把。
- **#479 基线应用只备份事件库** — 包里带 `PLAN.md` / `MEMORY.*` 时写入侧静默跳过、回滚侧也只还原事件库 ⇒ 其它记忆文件被覆盖无法恢复。改为备份/写入/回滚共用同一份计划。
- **#480 基线可能作用于另一个项目** — 路径解析读的全仓零赋值的私有字段，只剩全局槽位。改为绑定请求工作区，未给就明确拒绝。
- **#485 应用绑定 checksum** — 展示与执行之间 offer 被换掉会「应用 B 而不是 A」且不报错。现在要求带 `expectedChecksum`。
- **#481 / #486 / #491** — 点击即打包（整理未完成也发）；暂停期间把「没问」当「远端没有」；磁盘写着 running 就复用（进程重启后是僵尸，且旧任务迟到的 Promise 会覆盖新任务）。

**后端 · 记忆层**
- **#478 降级台账停更 30 天** — `_degradeViewSnapshot` 唯一生产调用点硬编码 `readOnly:true`，使落盘分支恒假。
- **#482 补写过去日期的日志错位** — 检查点 `at` 恒为 `Date.now()`，昨天那份 `.md` 一条都派生不出、今天那份被污染，而回执照样说成功。
- **#483 日志归属靠猜** — `memory_log` 新增显式 `eventId`；「最近更新的 active 事件」降为兜底。
- **#494 技能字段契约不一致** — 公开是字符串数组、内部是对象，`Object.assign` 把 `["a"]` 落成 `{"0":"a"}`；且事件卡 SKILL 栏硬编码空数组。
- **#472 白板永久冻结** — 读侧 `sha256(raw)` 与写侧 `sha256(healed)` 两套口径，含重复锚点的白板恒报 `plan-version-conflict`。
- **#495 / #496 / #497** — close 缺「何时才允许」边界；空壳事件常居枚举第一；第 0 步用检索题问法导致模型猜关键词。
- **#498 Tier-0 配额** — `floorRatio` 名义保下限、实际因富余预算不回灌而变成上限；user 层 2→5 条。

**后端 · Python 链路**
- **#458 / #461 / #462 / #463 / #501** — 保存后不生效；异步期间换配置仍启动旧 worker；单槽并发互相顶掉；超限后状态卡住；增量复用不对等。
- **#464 两端空白解释不一致** — 跨语言五档实测全对齐。
- **#459 检测与 spawn 优先级矛盾** — 删除 `existsSync` 捷径，显式配置降为候选链第一位但仍需过同一套依赖验证。
- **#488 基线解压炸弹** — 192 MiB 包解压峰值 **+379.9 MiB → +59.9 MiB**。

**后端 · 工作区解析**
- **#473 并发下误报「工作区数据正在切换」** — `/list` 读全局槽位，多会话并发是确定性互踩。改为按请求解析 + 回显 + 明确 409。

**前端**
- **#505 四处** — Markdown 复选框残留 `]`（进 carry 永不截断的 head 区）；未完成项与事件名两处截断切坏 emoji 产生孤立高位代理；画像「前后 24 字」双端锚定误杀（静默丢用户偏好）+ 早返回缺 `truncated` 键。
- **#473 前端** — `/list` 两处调用带身份。

### 仍在问题中 / 未验证（Known issues）

- **#487** — 驱动器判据已修，但装配层尚未注入 `pullDiscovery` 与 `pendingItems` 生产者 ⇒ 产线 fail-closed 停在 `pulling`，功能未真正可用。
- **#457** — `procedureSimilarityPre`（阈值 0.62）已交付，`proceduresFindDuplicatePre` 接线未做。
- **#460** — C3 只覆盖 3/6 源；本版只加了覆盖比标注（`_rankCoverage`），按源补排需改库结构，未做。
- **#476** — 缺陷部分已修（四态可区分、部署态不再落台账）；`eventFilters` 实测**从未存在**，属新增特性，未做。
- **#503** — 迁移子代理写入目标 guard 尚未实现。
- **#458 / #463 / #501** — 部分验收只到**协议层**（假 worker / 假 fetchImpl / hash provider）；真实 int8 模型与真实网络下的行为**未验证**。
- **#492** — 未在真实宿主验证吞吐，也未在「IDE + 桌面壳同开」的真实双进程场景跑过。
- 架构类 #465–#469、建议类 #474 #477 #500、PR #475 #471、Hold #179 #201 均不在本版。

### 验证

- 全量回归 **PASS 550 / FAIL 0 / TIMEOUT 0**（161.5s）
- 生成器 `gen-ev4-blocks --check` = OK；`build-iter5-skin --check --strict` = SYNC-OK
- `verify-docs` 全一致（配置键 177 / 路由 83 / 工具 21 / 页签 12）
- `client-loadable` PASS 34 / FAIL 0（真执行 factory）
- 新增套件 **13 个**，全部带变异负路径（改回缺陷必红、还原必绿）

---

## [3.4.0-alpha.2] — 2026-10-31 · 抢先预览版 · 第 2 次（Preview / Research Build）

> **这不是正式版。** 不上 npm，只发 GitHub。alpha.1 之后的**两项用户实报缺陷**修复版。

### 已确认修复（Fixed）

| # | 症状（用户实报） | 根因 | 修复 |
|---|---|---|---|
| ① | 白板看板内容被压成约 150px，下方大片空白 | 高度链在 `div[data-dam-event-surface]` 这层断开（该层无任何高度规则）⇒ `[data-dam-fullpage-host]{height:100%}` 相对 `auto` 父解析为 `auto` ⇒ `iframe` 回落 HTML 规范默认 150px。旧路径靠 `surfaces.js` 的 `fit()` 写 inline 高度兜住，但 `fit()` 的三道闸门（`closest` 到 `[data-conversation-scroll]` 非空 / `area.clientHeight > 0` / `elLooksVisible()`）在白板改挂 `conversation.view` 后全部不满足且均为静默 return ⇒ 从未写入 | **C 方案：解除循环依赖**。在 `[data-dam-page]` 作用域内给中间层补 `flex:1` / `min-height:0` / `display:flex`，使高度只依赖祖先 `[data-dam-page]`、不再依赖 `fit()` 的 inline 高度。有 `fit()` 也无害，没有也撑满 |
| ② | 升级弹窗「稍后 / 关闭 / 立即派子代理整理」按钮点击无反应 | `pointer-events` 是**可继承属性**。遮罩 `[data-dam-upgrade-mask]` 设 `pointerEvents:none` 后，其后代（整张卡片 + 三个按钮）**全部继承 `none`** ⇒ 点击穿透、`onClick` 永不触发。该写法源于 2026-10-26 修「点了白板就切不走」，意图正确但把「遮罩本身不挡」与「卡片不挡」混成一条 | 遮罩保持 `none`，卡片显式 `pointerEvents:auto` 掰回继承值（子节点显式值优先）⇒ 背景可穿透、卡片可点两者兼得 |

### 验证（可复算）

- 全量回归 **PASS 535 / FAIL 0 / TIMEOUT 0**（161.5s）
- `node --check lib/client.js` 通过；行数 23,658 / CRLF 23,657 / 裸 LF **0**
- `tools/build-iter5-skin.mjs --check --strict` = **SYNC-OK**（生成区未被触碰）
- `smoke-test-client-loadable` = **PASS 34 / FAIL 0**（真执行 factory）
- `smoke-test-iter5-skin` 基线锁按实测 actual 重钉至 **R155**（两处均为有意演进，归因已写入锁说明）
- 高度链守卫 3/3 + 内存变异负路径判据有鉴别力；弹窗可点判据 3/3 + 负路径有鉴别力

### 仍在问题中 / 未验证（与 alpha.1 相同，未变）

- 团队同步服务端仍未真机验证（`teamEnabled=false`），需 `node tools/probe-team-baseline.mjs` 探测
- B3 升级驱动器 `upgradeLocal` / `verify` 仍故意 fail-closed
- 注入档位续修 T1（legacy 漂移）待确认

---

## [3.4.0-alpha.1] — 2026-10-31 · 抢先预览版（Preview / Research Build）

> **这不是正式版。** 不上 npm，只发 GitHub。目的是**让社区先跑起来做核验与研究**，
> 而不是让普通用户升级。请按 `docs/PREVIEW-3.4.md` 的清单逐项验证。

### 这一版是什么

v3.3.x 是「流水账式记忆 + 注入档位」的成熟形态；v3.4 是**记忆单元从流水账迁到「事件」**
的一次底层重构。改动量大、牵涉面广，**必然存在遗漏与缺陷**，这也是先发预览版的原因。

### 新增（Added）

- **事件记忆模型（v4）**：长期记忆以「事件」为单位，一件事一个容器，可跨天中断再捡起。
  事件内含四段状态（目标/做到哪/卡在哪/下一步）+ 五类只增不改的感知
  （检查点 / 用户感知 / Agent 轨迹 / 共识 / 承诺）。
- **白板改为事件的投影**：`PLAN.md` 由事件渲染（`memory_note(kind=plan, fromEvents=true)`），
  不再手写正文，避免手写丢卡片锚点。
- **团队基线同步（方案 A）**：一台机器整理并上传基线，其他机器直接下载该基线，
  不必各自重跑整理。载荷 brotli+base64 压缩到约 322 KB。下载侧七步安全闸门，
  **绝不静默替换记忆库**，必须用户点「下载并应用」。
- **注入档位体系收口**：8 档枚举真正可达（含 post_compact），档位名单四处口径统一。
- **三形态头像**：图片 / 首字母圆形 / 用户名，显式 `avatarStyle` 优先，未指定时降级。

### 修复（Fixed）

- 修复白板 sections 被整张状态表污染（节标题「当前状态」撞账本 doing 别名表）。
- 修复 `requestKinds` 装配层硬编码导致新增同步 kind 被静默过滤（applier 注册了却拉不到）。
- 修复计划预算（planCap）与白板预算脱节，完整档白板曾被裁成 0 字节。
- 修复欢迎向导步骤索引硬编码 —— 新增步骤后「下载卡」定位失效（改为动态定位）。
- 修复 `fullInjectOnCompact` 死键（配置项存在但无消费者）。

### 已知问题 / 未验证（Known issues — 请重点排查）

- **团队同步的服务端未被真机验证**：本机 `teamEnabled=false`、`teamServerUrl` 为空，
  「服务端是否接受未知 kind」「能否承载 322 KB 请求体」均**未证伪**。
  需用 `node tools/probe-team-baseline.mjs` 探测。
- **B3 升级驱动器的 `upgradeLocal` / `verify` 仍故意未实现**（fail-closed），
  即「本地整理并上传」路径在部分分支下会明确失败而不是假装成功。
- **`artifacts/` 目录体积偏大**（仓库内约 1.16 GB 被追踪）：建议浅克隆 `--depth=1`。
- 注入档位续修的 T1（legacy 漂移）仍需确认。

### 反馈方式

- **功能正确性** → 用 label `preview function`
- **代码运行正确性 / 逻辑缺陷** → 用 label `preview bug report`
- 也可在 QQ 群直接 @ 作者

### 安装 / 试跑

```bash
git clone --depth=1 --branch main https://github.com/Aik358/dsh-auto-memory.git
cd dsh-auto-memory
node tools/run-smoke.mjs --jobs=8 --timeout=180000   # 全量回归
```

---

## [3.3.17] — 2026-10-23 · 自动沉淀「每日额度」落盘，跨宿主重启延续

> **一句话**：`autoConsolidateDailyMax` 的计数此前只存内存、只有「日期变化」一个清零条件，宿主重启即归零 ⇒ 设成「每天 8 次」实际是「**每次启动** 8 次」。本版把计数按记忆日落盘，并对配置注释里从未实现过的单例承诺按实际行为改写。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/index.js` · `MemoryEngine` | 新增 `autoCallStatePath()` / `_loadAutoCallState()` / `_saveAutoCallState()`：状态落盘于 `~/.dsh/memory/auto-consolidate-state.json`（`{date, count, lastAt}`），构造期加载，累加后**立即**原子写（`config-io` 的 `writeTextAtomicPreSync`，tmp+rename） |
| ② | `lib/index.js` · `consolidateTurn` | 额度判定前把 `_autoCallDate` 对齐到 `today`，累加后落盘。日期口径用 `memToday()`（记忆日、`dayBoundaryMinutes`），**不用** `toISOString()`（UTC 日，UTC+8 凌晨会差一天） |
| ③ | `lib/index.js` · `_loadAutoCallState` | 跨日 / 损坏 / 脏值 / 缺字段 ⇒ **显式归零**并回写 `_autoCallDate=today`，不依赖「构造期内存恰好为 0」。文件读不到一律 fail-soft，绝不阻塞插件加载 |
| ④ | `lib/index.js` · `DEFAULT_CONFIG` | `autoConsolidateDailyMax` 注释按实际行为改写：删掉「跨插件实例应只保留一个实例」（该机制**从未实现**，全仓无实例锁/PID 文件），改为如实描述「额度不跨进程共享」，并说明若要跨进程去重是独立需求 |

### 口径边界（如实说明）

- **冷却（`lastConsolidateAt`）仍是内存态**（`SessionRuntimeStore`，per-session）。本次**不**持久化，理由：每日计数已落盘，冷却即便重启失效最多也只多跑 1 次（下一次就被 `dailyMax` 挡住）；而按 `sessionId` 落盘需处理「接续会话 id 会变」与「文件按会话增长」两个清理问题，收益不成比例。
- **额度不跨进程共享**：同时开两个 DSH 会各算各的上限。本版不做跨进程去重（行为变更较大：第二个实例将完全不能自动沉淀），如需另开需求。

### 归因说明（重要）

这与 **2026-09-23 修过的 A-11b 是同根同因**：当时 `lib/recall-stats.js` 的 `observe()` 只置 `dirty = true`、**全仓零调用 `save()`**，导致重启后统计全清零；那次只修了那一个模块，`autoConsolidateDailyMax` 这处**漏了**。本次按「同族缺陷全仓普查」纪律一并处理。

### 测试

- 新增 `tests/smoke/smoke-test-issue456-consolidate-quota.mjs`：**28 断言**，真 import 生产 `MemoryEngine` → 真构造 → 真调 `_load`/`_save`，断言**磁盘文件内容**与实例字段。
- 含 **2 条负控**：`_loadAutoCallState` 置空 ⇒ 重启延续判据必红；`_saveAutoCallState` 置空 ⇒ 落盘判据必红（还原后复绿）——证明断言有鉴别力，不是恒真守卫。

---
## [3.3.16] — 2026-10-22 · 面板支持局域网/远程访问 + 技能查重面扩至磁盘

> **一句话**：`dsh web --host <LAN-IP>` 部署下面板所有接口 403（守卫硬要求「来源回环 + Host=localhost」）；本版把守卫扩为两档，未配置白名单时行为逐字节不变。同时把技能查重面扩到磁盘已有的 `SKILL.md`，并折叠审批面里结构上无法晋升的观察行。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/index.js` · `isLoopbackRequest` | 由「回环且 Host=localhost」单档扩为**两档**：①回环档（旧行为，未配置也生效）②白名单档（仅当白名单非空：私有/链路本地来源 + Host 命中白名单 + 非 `sec-fetch-site: cross-site` + 有 Origin 时必须同源）。公网来源、`0.0.0.0`、解析不出的形态一律 fail closed |
| ② | `lib/index.js` | `DEFAULT_CONFIG` 新增 `panelAllowedHosts`（**159→160**），支持环境变量 `DSH_AUTO_MEMORY_ALLOWED_HOSTS` 覆盖；**73 处**面板守卫统一改调同一份已解析白名单（在 `apply` 内解析一次，避免 73 份判据漂移） |
| ③ | `lib/index.js` | 面板 403 响应体从只回 `loopback-only` 扩为带**判定现场**：`reason` / `remoteAddress` / `host` / `allowlistConfigured` / `hint`。只告知「有没有配、几条」，**不回显白名单条目本身**（防主机名探测） |
| ④ | `lib/skill-export-host.js` | 新增 `listLocalSkillsPre`：**全量**列举 `~/.dsh/skills/` 下所有可解析 `SKILL.md`（含用户手写、其它工具带来、孤儿导出），`title` 取正文 `# ` 标题而非 ASCII `name`（中文技能才查得出重复） |
| ⑤ | `lib/index.js` · `proceduresFindDuplicatePre` | 查重加**第二路**：除 procedure store 外，还比对磁盘技能目录，标题归一化相等即命中并拒写（回传 `skillDir` 与来源标注）。**只认精确相等、不做模糊匹配**（避免误伤相似但不同的流程）；磁盘列举失败不阻塞 store 那一路 |
| ⑥ | `lib/index.js` · `memory_procedure_list` | 默认**折叠**「`observationOnly` 或 缺 `successCriteria`」的低质量观察行（结构上无法晋升），结尾**如实报出折叠条数**并给 `includeNoise=true` 查看全量。**不删、不隐藏** |

### 归因说明（重要）

第 ⑥ 项**不是**在阻止新的污染。核查确认：机械切片产生源已于 **2026-09-23** 结构性删除（`memory-hub.js` 的 `crossFeed()` 循环体为空，`hubMechanicalProcedureFeedEnabled` 开关连同设置项、getter 同轮移除；`procedureCandidateFromRow` 另补「无真标题即拒收」）。

本机实测 103 条中 26 条低质量行：**26/26 全部为机械派生**，创建时间**全部早于 2026-09-23**；2026-10 新建的 27 条**零低质量**。⇒ 折叠处理的是**历史存量**的观感，不是防回归。

### 配置键计数联动

`DEFAULT_CONFIG` 159 → **160**，已同步 `README.md` / `README.zh-CN.md` / `docs/WHITEPAPER.md` / `docs/FRONTEND-CO-CREATION.md` / `docs/HOMEPAGE-CONTENT-FOR-GM53.md` 共 6 处，`tools/verify-docs.mjs` 全部一致。

### 已知限制 / 未验证

- **GUI 设置页暂无 `panelAllowedHosts` 输入框**：前端字段表是手写的（108 个可写键里无此键），当前启用方式只有环境变量或直接编辑 `~/.dsh/dsh-auto-memory.json` 后重启。此前 403 提示里写「在插件设置里填」是**假承诺**，已改为如实描述。设置页入口留待后续版本。
- 未对齐宿主 `--trusted-host`：宿主未把该信任列表暴露给插件（本仓 0 处接入点），故只能自建白名单。
- 存量 26 条低质量行**未物理删除**（按「技能库条目删除须用户批准」的规矩，待裁定）。
- 宿主侧改动需**重启 dsh web** 生效（路由守卫在 `apply` 期解析一次）；前端半边刷新页面即可。

### 验证

- **全量回归 PASS 442 / FAIL 0 / TIMEOUT 0**（161.8s）。
- 新增套件 `tests/smoke/smoke-test-issue454-panel-lan.mjs`：**61 断言**全绿，变异捕获 **6/6**（含「401 体不得回显白名单条目」的变异验证）。
- 新增套件 `tests/smoke/smoke-test-issue453-procedure-dedupe.mjs`：**30 断言**全绿，变异捕获 **3/3**。
- **回环档等价性差分**：修复前（HEAD）与修复后实现抽出，在 **1584 个输入组合**（16 来源地址 × 11 Host × 9 header 组合）上逐例比对 ⇒ **0 处差异**（36 例 true / 1548 例 false），证明「未配置白名单时行为不变」。
- `tools/verify-docs.mjs` 0 红项（工具 19 · 路由 73 · 配置键 160）。

---
## [3.3.15] — 2026-10-21 · 前端超时区间对齐后端 + 根治 docs 整树覆盖隐患

> **一句话**：上一版把超时开放成配置，但**前端仍按 600 秒封顶**——用户把设置调到 900，后端等 900、前端 600 就放弃并报超时。本版把两端区间与默认值对齐，并给发布脚本加一道 docs 覆盖护栏。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/client.js` · `waitForRefresh` | 轮询区间 `15–600` → **`15–900`**、默认 `90000` → **`120000` 毫秒**，与后端 `DEFAULT_CONFIG` 同源。修复「用户把刷新仪式超时设到 600 以上时前端提前放弃」 |
| ② | `docs/landing/news/index.html` | dev 与 main 的「征集 / 协作征集」措辞**对齐**（dev 侧改为「协作征集」），使 `docs/` 整树覆盖不再产生线上回退 |
| ③ | `tools/release.mjs` | 新增 **docs 覆盖护栏**：复制完 `docs/` 后，把 REL 工作区与 `origin/main` 逐文件比对（两侧均归一化 CRLF→LF），列出**实质内容有差异**的文件并告警。**不阻断构建**（dev 领先 main 属正常发版路径），但让「本次会覆盖线上哪些文件」在 push 前可见 |

### 为什么是「告警」而不是「阻断」

`docs/` 覆盖本身是**正向路径**（dev 是唯一发布源，dev 领先 main 是常态）。粗暴 fail-closed 会让每次正常发版都崩。真正的风险只在于「**某处改动是在 main 上做的、dev 没同步**」，这只能由人判断，故只做机械比对 + 显式清单。

### 仍在问题中 / 未验证

- 护栏在 **dry-run 模式下会跳过**（staging 目录不是 git 仓库，走 fail-soft 分支），只在真实构建时生效。这是刻意设计（dry-run 不该依赖 REL 的 git 状态），但也意味着**dry-run 全绿不代表护栏跑过**。
- 护栏只覆盖 `docs/`；`skins/`、`locale/`、`.github/` 等其他整树拷贝项**仍未加同类护栏**。

### 验证

- **串行全量回归 PASS 440 / FAIL 0 / TIMEOUT 0**。
- 护栏以独立脚本对真实 REL 实测：识别出 `docs/` 下 3 个**实质内容差异**文件（`FRONTEND-CO-CREATION.md` / `HOMEPAGE-CONTENT-FOR-GM53.md` / `WHITEPAPER.md`，即上一版 158→159 的计数改动），且**未被行尾差异干扰**（dev 是 CRLF、main 是 LF）。
- `docs/landing/news/index.html` 归一化后与 `origin/main` **逐字节一致**（sha16 `d3c8e02c94c0689d`）。

---
## [3.3.14] — 2026-10-21 · 接续刷新仪式超时可配（本地/慢速模型诉求）

> **一句话**：本地模型（实测 6 tok/s）在默认 90 秒内跑不完接续刷新仪式，而「单次探测超时」写死 30 秒、设置页也找不到任何可调项。本版把三层超时中的两处打开成配置项，默认值各抬高。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/index.js` | **总超时默认 90 → 120 秒**（+30 秒，按用户要求「拉大一点点」）；允许区间 15–600 → **15–900**，越界回落模块级常量 |
| ② | `lib/index.js` | **单次 probe 上限由写死 `Math.min(30000, …)` 改为可配置**：新增 `autoContinueProbeTimeoutSeconds`（默认 **60** 秒，允许 10–300），仍与剩余预算取 `min`，故抬高它不会突破总超时 |
| ③ | `lib/client.js` + `skins/legacy/iter5-325.js.frozen` | 两个设置项**三面同步开放**（经典档手写区 / iter5 生成区 / 冻结档），各 +2 个数字控件 |
| ④ | `lib/client.js` | i18n zh/en 各 +4 键（标签 + 说明）；ja 走 zh 兜底（与该表既有惯例一致，`L10N.ja` 不含任何 `f*` 字段键） |

### 为什么这是「真配置」而不是加个按钮

原代码两处都在**函数内部写死**：
```js
const timeoutMs = (sec >= 15 && sec <= 600 ? sec : 90) * 1000        // 上限 600、越界静默回 90
const probe = (fn) => continuationProbePre(fn, Math.min(30000, …))   // 30 秒写死，无从调整
```
现在改为读配置 + 模块级常量兜底，并保留 `min` 关系。**行为对未改配置的用户：默认值从 90/30 变为 120/60，仅更宽松，不会更早超时。**

### 仍在问题中 / 未验证

- **未在真实 6 tok/s 本地模型上验证**：本机无该规模的本地推理环境，本批以「注入永不 resolve 的 inspect + 缩小的超时值」验证超时机制与配置驱动关系（B/C 组实测耗时随配置 10s→20s 翻倍），**不是真实慢模型的端到端实测**。
- 前端等待循环（`client.js` 的 `waitForRefresh`）仍写死 90 秒、未并入本次配置；它走的是同一配置键但上限不同，**这是已知的不一致**，留作后续统一。

### 验证

- **串行全量回归 PASS 440 / FAIL 0 / TIMEOUT 0**（`--jobs=1 --timeout=180000`，761.7s，440/440 套件）。
- 新增套件 `tests/smoke/smoke-test-v3314-continuation-timeout.mjs`（**22 断言**，真构造 engine + 真跑 `hostRefreshRitual`）：
  - **A 组**真构造 MemoryEngine 后读 `engine.config`（不是读源码字符串）断言默认值 120 / 60；
  - **B 组**注入永不 resolve 的 `inspect`，断言按时 fail-soft 而非挂死，耗时 ≈ probe 值；
  - **C 组**同一逻辑两组配置（probe 10s vs 20s）⇒ 实测耗时显著不同，证明**上限真由配置驱动**；
  - **D 组**负路径：probe 越界 9999 / 总超时越界 9999 均回落默认，且 `min` 关系成立；仪式关闭立即返回 `disabled`；
  - **E 组变异必红**：**M1** probe 退回写死 30000 → `fail=1`；**M2** 默认退回 90 → `fail=1`。
- ★**过程中发现并修掉两个「假绿」**：
  1. 变异子进程原本用 `status !== 0` 判红，会把「被 spawnSync 超时杀掉（status=null）」也当成红 ⇒ 收紧为 `status === 1`；
  2. **B 组原配置对 M1 变异没有鉴别力**：总超时给 15s 时，`min(写死30000, 15000)` 仍是 15s ⇒ 变异照样绿。已把 B 组总超时放宽到 900s，只让 probe 决定耗时，M1 才真正变红。
- 三把基线锁按实测重钉：`r26` E3 `F84BC89E…`→`D5FCCE5A…`（1,109,579 字符）、`iter5-skin` `9caf68af…`→`e87766a7…`、`settings-archive-interval` `6f21c2ad…`→`02442ef9…`。
- 判据过期修正（非缺陷）：`smoke-test-continuation-transaction` 的 C11 原断言 `ms <= 30000`（「上限恒为 30s」时代）⇒ 改为 `ms <= 300000`（新上界），判据意图不变（不受理的 inspection 必须有界）。
- 两个靠 `new Function` 抽源码求值的套件（`autocont-host` / `continuation-transaction`）按**其自身既有注入表纪律**补入两个新常量，否则 `ReferenceError` 会被 `catch` 吞掉、表现为「仪式整段不生效」。

---
## [3.3.13] — 2026-10-21 · 补 issue #451 的「半修」：水位三字段投影不全 + 前端从未消费

> **一句话**：v3.3.11 声称「水位透出三字段、面板可核对走没走兜底」，实测**两处都没做完**。本版补齐。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/index.js` · `handoff-state` else 分支 | **三个 `waterLevel` 投影构造点里只有一个漏字段**：有 `sessionId` 但该会话尚无水位记录时走 else 分支，该分支**没有** `meterViaProxy` / `estimatedTokens` / `realUsageTokens` ⇒ 调用方恰好走到此分支就拿到 `undefined`，而另两个分支正常 —— 典型的「半修」，故障难复现。现补齐三键（取值语义 = 未走兜底：`false` / `0` / `0`） |
| ② | `lib/client.js` · 经典档水位卡 | **承诺的「面板可核对」从未兑现**：`client.js` 对这三个字段引用 **0 次**（对照 `officialRatio`/`thresholdMode` 都有消费点）⇒ v3.3.11 的 CHANGELOG 那句是空头支票。现新增「代理压缩双数对照」行，显示「官方估算 X token / provider 实测 Y token」 |
| ③ | `lib/client.js` · i18n | `waterProxyPair` 三语（zh/en/ja）各 +1 键，不硬编码文案 |

### 对普通用户的影响：零

新行受 `wl.meterViaProxy === true` **门控** —— 未使用 billion-context 代理压缩的用户永远为 `false`，**不渲染任何新节点**，界面与 3.3.12 逐字节等价。

### 仍在问题中 / 未验证

- **真实链路仍未本机验证**：本机未安装 billion-context 代理型插件，`meterViaProxy` 恒为 `false`。本批以「预置 `state.waterLevelProxyCompat` 后真跑 `handoff-state`」验证真值传播（A6/A7：`900000` / `420000`），**未在真有该插件的机器上跑过**。
- `paramSource` 字段仍是「后端投影、前端未消费」—— 但它不属于 #451 的承诺范围（同批字段里多投影的一个），本次**未改**，留作后续清理。

### 验证

- 新增套件 `tests/smoke/smoke-test-v3313-water-projection.mjs`（**29 断言**，含 2 组变异必红）：
  A 组真跑 `handoff-state` 三分支（全局视图 / else 分支 / 带兜底状态），逐分支断言三键齐全与取值语义；
  B 组断言前端真的消费（渲染锚点 + 门控 + 两数都被读取 + 三语齐备）；
  C 组负路径（门控串可被替换，证明断言有鉴别力）；
  D 组结构判据（三个构造点全部带三键）；
  E 组变异必红（**M1** 删掉 else 分支三字段 → `fail=1`；**M2** 去掉前端门控 → `fail=2`）。
- ★D 组首次实现对变异**不敏感**（硬编码读真实文件，注入路径未生效 → M1 变异仍绿）。已修为读可注入路径，M1 才真正变红 —— 这条本身也是「守卫没鉴别力」的实例。
- **串行全量回归 PASS 439 / FAIL 0 / TIMEOUT 0**（`--jobs=1 --timeout=180000`，618.7s，439/439 套件）。
- 三把基线锁按实测重钉：`r26` E3 `72C0DA04…`→`F84BC89E…`（1,108,534 字符）、`iter5-skin` `127db190…`→`9caf68af…`、`settings-archive-interval` `ec132f81…`→`6f21c2ad…`。
- **a30 判据修正**：`D6b` 原把「记录 1 处 + 两条投影各 1 处 = 3」写死，而 `handoff-state` 实际有 **3 个**水位构造点 ⇒ 正是这条过期判据让 v3.3.11 的 else 分支漏字段**没有变红**。现改为跟着实际构造点数走（`waterCtorCount + 1`），a30 从 82 → **83 断言**。

---
## [3.3.12] — 2026-10-21 · 团队同步「游标卡死 / 无幂等键 / 响应无上限」根治（线上 records 12GB 事故）

> **一句话**：服务端记录只增不减 + 客户端每 5 秒重取全史，最终把服务端撑到 12GB 文件 / 29GB 常驻。本版修客户端侧五处、新增 2 个配置键、附一份服务端处置手册。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/team-sync.js` | **推送体没有幂等键**（实测顶层仅 `[kind,key,at,payload,member]`，`eventId`/`idemKey`/`op` 全无）⇒ 服务端结构上无法去重或覆盖，只能 append，这是记录单调增长的直接原因。现补 `idemKey`（取 outbox 已持久化的 `eventId`，缺失回退 `kind｜key`）并另带一份 `eventId` 兼容老服务端；重试时推送体逐字节相同 |
| ② | `lib/team-pull.js` · 新增 `normalizeCursorPre` | **游标只认数字**：契约（04 卷 §3.3）里 cursor 是 `c_0001250` 这种不透明字符串，旧实现用 `Number.isFinite` 判定 ⇒ 恒假 ⇒ `since` 永远 0 ⇒ **每 5 秒重取全史**。现数字与安全字符短串都接受，`NaN`/`Infinity`/空串明确拒收 |
| ③ | `lib/team-pull.js` + `lib/index.js` | **游标只在内存**：进程一重启归零，叠加 ② 就是「每次启动重拉全史」。现通过注入 `loadCursor`/`saveCursor` 落到 `~/.dsh/memory/team/pull-cursor.json`（原子写 + 隔离开读），`reset()` 同样落盘；本模块仍然**不 import fs**（结构上无法直接写盘） |
| ④ | `lib/team-pull.js` · `applyOneEx` | **no-applier 活锁**：我方唯一生产者推的是 `kind:'handoff'`，而 appliers 只注册了 `fact`；服务端按文档忽略 `kinds` 参数回抛时，旧实现判 `transient:true` ⇒ 游标永久不前进 ⇒ 每 tick 重复 deferred。现按「是否本次 `requestKinds` 的 kind」分流：请求内缺失仍 transient（保留 #364 语义），请求外按 business 前进 |
| ⑤ | `lib/team-auth.js` | **响应体无字节上限**（只有 `await response.text()`）⇒ 服务端一次返回整个变更史时客户端先把内存吃光。现加 32MB 硬上限：`content-length` 预检（超限**不读体**）+ 实测兜底，超限返回 `response-too-large` |
| ⑥ | `lib/team-pull.js` + `lib/team-sync.js` | 请求带 `&limit=`（服务端可忽略，老服务端零影响）；上行端点可由 `teamPushPath` 覆盖（默认值**不变**，已按旧名实现的服务端零影响）—— 顺带解决文档写 `/v1/apply`、代码是 `api/team/sync/push` 的契约漂移 |
| ⑦ | `lib/index.js` · 新增键 `teamPushPath` / `teamPullPageLimit` | 两个修复旋钮（`DEFAULT_CONFIG` 156 → 158）；设置页三面同步新增两行（zh/en 标签 + 键表 + 字段表，`fk === kk` 守恒断言仍成立） |

### 新增

- `docs/TEAM-SYNC-INCIDENT-PLAYBOOK.md`：止血顺序、客户端升级、服务端三处必改（UPSERT / 认 since / 别全量载入内存）、存量数据压缩脚本、四条验收判据、回退路径。
- `tests/smoke/smoke-test-team-sync-livelock.mjs`（**71 断言**，5 组变异必红）。

### 仍在问题中 / 未验证

- **服务端代码不在本仓库**，也无法在本机找到（D:/E:/C: 全盘搜 `team-server` 目录与 `records.jsonl` 均 0 命中，git 全史 `-S records.jsonl` 0 命中）⇒ 「全量载入内存导致 29GB」只能按其行为推断（12GB × 2.4 ≈ 29GB，与 `JSON.parse` 后 JS 对象膨胀量级吻合），**未在真实服务端上验证**。
- **真实链路未端到端验证**：本机 `teamEnabled=false`、未装该服务端；所有断言基于真构造 + 真调用 + 假服务端注入，未跑过一次真实的两机同步。
- **存量数据不会自动缩小**：本批只止住增长。已有的 12GB 文件需按手册 §4 主动压缩或换库。

### 验证

- 串行全量回归 **PASS 438 / FAIL 0 / TIMEOUT 0**（`--jobs=1 --timeout=180000`，596.5s，438/438 套件）。
- 新增套件 `smoke-test-team-sync-livelock` **PASS 71 / FAIL 0**（含 5 组变异必红：幂等键回退 / 游标只认数字 / 游标不落盘 / no-applier 一律 transient / 响应上限失效）。
- 注：`smoke-test-external` 单跑实测 66.5s，超过 runner 默认 60s 阈值；`--jobs=1` 会绕过双车道（`run-smoke.mjs:437`）故只能拿到默认阈值 ⇒ 本次统一用 `--timeout=180000` 跑，该套件实测 PASS。
- 既有团队套件全绿：`issue343` 46/0、`issue364` PASS、`issue370` PASS、`team-identity-seam` 17/0、`settings-parity` PASS、`iter5-skin` PASS。
- 基线锁按实测重钉并附归因：`r26-cross-layer` E3 `55A407E3…` → `72C0DA04…`（1,108,249 字符）；`iter5-skin` `08aa7ef7…` → `d4ed8a23…`（★归因取证：删掉本批 8 行后复算 = `08aa7ef7…` 与旧锁逐字节相等）。
- `verify-docs` 全部一致（配置键 156 → 158 已同步 6 处文档）；`build-iter5-skin --check --strict` = `SYNC-OK`。

---
## [3.3.11] — 2026-10-20 · 适配 billion-context 代理压缩（水位虚高）+ Python 语义侧车静默残废根治

> **一句话**：修复 issue #451 与语义侧车「进程活着但从不干活」两个问题；新增 1 个配置键，默认值保证未装相关插件的用户**行为不变**（fail-open）。

### 已确认修复

| # | 位置 | 修复 |
|---|---|---|
| ① | `lib/water-window.js` + `lib/index.js` · `checkWaterLevel` | **issue #451**：billion-context **代理型**压缩插件在服务端压缩历史、却不写会话事件流，导致官方 `dsh-token-meter` 的「估算 ≥ 实测才采纳实测」守卫恒假 ⇒ `baseline` 永久停在 `estimated`、上下文水位恒虚高约 13 倍（实测 2,177,730 vs 16 万）⇒ 每轮误判硬触发（写骨架账本 + arm 自动接续）。现改为：四道闸全部通过才用 provider 真实 `usage` 替换分子，任一不通过**逐字节走原路径** |
| ② | `lib/index.js` · 新增键 `waterLevelProxyCompat` | 该兼容模式的开关（默认 `true`）。**未安装该插件的用户无任何行为变化**：探测不到插件身份 ⇒ 整段兜底逻辑不执行 |
| ③ | `lib/index.js` · `handoff-state` 两条投影 | 透出 `meterViaProxy` / `estimatedTokens` / `realUsageTokens`，面板可核对「走没走兜底、两个数差多少」 |
| ④ | `lib/python-sidecar-client.js` + `lib/index.js` + `lib/context-host.js` | **语义侧车静默残废**：活跃进程 `stats.starts=1 / exits=0 / exitKinds` 全 0（从未崩过），但从不产出结果。根因是解释器解析、健康巡检、stderr 落盘、诊断日志轮转四处缺失；现补 fail-closed 的 `interpreter-unverified`、长驻进程健康巡检（区分短命探针）、2MB 诊断日志轮转与 dispose 清理 |
| ⑤ | 5 份文档 | 配置键计数 157 → 156 的既有漂移修正（`verify-docs` 此前长期红） |

### 新增兼容模式（用户可见）

| 位置 | 行为 |
|---|---|
| 设置页（经典档 / 变体档 / 冻结基线档三面同步） | 「兼容代理压缩插件」开关，随时可改 |
| 检测到 billion-context 代理型插件时 | 一次性询问弹窗「是否开启兼容模式」，三个动作：开启 / 稍后（7 天后再问）/ 不再提醒；用户已手动关闭则不打扰 |
| 水位卡 | 走兜底时 meter 显示「官方计量(代理压缩实测)」 |

### 仍在问题中 / 未验证

- **上游缺陷未修**：根因在 `@deepseek-ai/dsh-token-meter` 的守卫判据（用未压缩的 anchor 估算去比较压缩后的真实用量），本版只是插件侧防御。已确认 npm `0.2.1-rc.2` 与 `0.2.1-alpha.5` 两版均未修，建议上报上游。
- **真实链路未本机验证**：本机未安装 billion-context 代理，兜底逻辑以合成事件验证（a30 套件 82 断言 + 5 组变异必红）。有该插件的用户需实测 `water level advisory` 行的 `proxyCompat=on estimated=… usage=…` 双数。
- **`billion-context-dsh`（后端型）无需适配**：它作为 `CompactionEngine` 后端会写 `surfaceOp`/`compaction/*`，token-meter 本来就能正确跟随；本版对它无副作用。

### 验证

- **全量回归 `PASS 429 / FAIL 0 / TIMEOUT 0`**（`--jobs=1` 串行，506.1s，429/429 套件）。
- 新增 `tests/smoke/smoke-test-a30-proxy-compaction-compat.mjs`（**82 断言**）：纯函数真 import 正负路径、完整 `checkWaterLevel` 真调用六场景（含「无插件零影响」）、5 组变异必红、14 条接线守卫。
- 新增 `tests/smoke/smoke-test-a29-python-sidecar-rootfix.mjs`（37 断言）。
- `node --check` 双入口通过、无 BOM；`build-iter5-skin --check --strict` = `SYNC-OK`；`verify-docs` 全部一致。
- 四把基线锁按有意演进重钉：`r26` `CACF2298F6B24C75`→`55A407E3CFD09ED5`、`iter5-skin` `5bb3923d…`→`6031ed74…`、`settings-archive-interval` `f6f1c6b2…`→`3d9862ae…`、`switch-decouple` 注入表补两符号。
- 重启后实测（宿主 50144）：`proxyCompaction = {"enabled":true,"detected":false,"reason":"absent"}`、`config.waterLevelProxyCompat=true`、水位 `ratio=0.43 / meter=official:usage` ⇒ **普通用户路径与 3.3.10 完全一致**。

---
## [3.3.10] — 2026-10-19 · 注入提示词改为「技能库优先」

> **一句话**：纯提示词（prompt）变更，无代码逻辑改动、无配置变更、无需迁移。
> 目的是让模型在动手做多步任务之前先查技能库，而不是做完才写回。

### 变更内容

| # | 位置 | 变更 |
|---|---|---|
| ① | 服务端 `lib/index.js` · 铭文 ③ | 「长期记忆判断（三个去处）」改为 **「技能库优先——动手前先查，不是做完才写」**：做发版/批量修 issue/跑回归/迁移/生成产物等多步流程前，先 `memory_procedure_list` 查有无现成流程，命中就照它做并按 `successCriteria` 验收；做完再写回 |
| ② | 服务端 `lib/index.js` · 精简版底线 | 首句由「有实质产出 → memory_log」改为 **「多步任务/固定流程开工前先查技能库，有现成流程就照它做」**；条目数由五项改为六项 |
| ③ | 客户端 `lib/client.js` · 铭文镜像 + 精简版镜像 | 与 ①② 逐字一致（服务端/客户端双镜像纪律） |
| ④ | 三套回归基线锁 | `r26-cross-layer`、`iter5-skin`、`settings-archive-interval` 的指纹按本次提示词文本重钉（有意演进） |

### 验证

- `node --check lib/client.js` 通过；`lib/index.js` 以 ESM 方式真检通过；两文件均无 BOM。
- `node tools/build-iter5-skin.mjs --check --strict` → `SYNC-OK`（生成源 × 生成器 × client.js 三态一致）。
- 四把守卫复跑全绿：`r26-cross-layer` PASS 23/0、`iter5-skin` 通过、`settings-archive-interval` 通过、`g4-whiteboard` 11/11。
- 本次未跑全量回归：改动为纯提示词文本 + 锁值重钉，其覆盖已由上述四把守卫锁定；全量回归在 3.3.9 发布时为 PASS 433 / FAIL 1（唯一红为已知 flaky）。

### 备注

- 3.3.9 的发布包**不含**本变更：那批改动写入工作区的时间晚于 3.3.9 的构建时刻（构建 03:24，改动 03:40+），而 `npm publish` 复用既有构建产物、不重新构建。本版将其正式纳入。
## [3.3.9] — 2026-10-19 · 稳定性补丁批：蒸馏不丢要点、归档不可误恢复、修匿名 runtime 泄漏

> **一句话**：修 3 个真缺陷（含一个 v3.3.6 起的匿名 runtime 泄漏）+ 更新 2 条过期判据，
> 无用户可见的配置变更，不需迁移。

### 已确认修复（均有实测证据）

| # | 缺陷 | 症状 | 修法 |
|---|---|---|---|
| ① | 蒸馏要点被丢弃 | 笔记满时 `memory_maintain` 的蒸馏结果只留归档指针，**要点本身丢掉**；而笔记越满、蒸馏越白跑（互为因果） | 降级写入**当日日志**：不占注入窗口、下次蒸馏重新纳入语料，要点不丢。对外「未写入」契约保留，其后追加降级说明 |
| ② | 归档可被误当笔记恢复 | `archive/notes-archived.md` 是**追加式转储**（实测 23 组重复锚点），整份写回 `MEMORY.md` 会触发 dirty-file ⇒ 压缩链 fail-closed ⇒ **笔记永久写不进** | 归档首次创建时写自描述头 `<!-- dsh-auto-memory:archive-dump v1 -->`；`readArchivePre` 返回 `isNoteDump`/`restoreWarning`，`memory_read(kind=archive)` 透传警告 |
| ③ | **匿名 runtime 泄漏（P0，v3.3.6 引入）** | `agent/pre-step` 里的 `engine.stateFor(agent)` 位于两个身份守卫**之前**；`stateFor → runtimeFor` 对匿名 agent 会落到 default runtime 并**登记新条目** ⇒ 每个无身份 agent 泄漏一个 runtime | 与本文件既有纪律同源：身份不可靠时不碰 `state`/`runtime`。该段**必须**留在子代理早退之前（v3.3.6 为适配 DSH 0.2.1 子代理规则刻意如此），故只加身份判定、不移动位置 |

③ 的定位过程（可复算）：`git show <commit>:lib/index.js` 逐版本替换后跑 `smoke-test-context-observer`，
`a6061ad` 通过、`e564a9c`（v3.3.6）起失败，稳定复现。

### 判据更新（属有意演进，非放松）

- **`context-observer` 确定性断言**：v3.3.8 起 `slimGrantMarkPre()` 给放行帧追加自增的 `[精简快照 · 第 N 次]`
  （目的是穿透宿主整串去重，是节流生效的前提），与「关闭观察器后无时钟/随机漂移」语义正交。
  判据改为**剥离该计数器后逐字节比对**，并加**变异反向验证**：人为注入时钟漂移必须仍红（证明不是恒真守卫）。
- **`a20-distill` 断言**：改为按**目标文件**判定（笔记不得被追加 / 降级落点至多一次），
  不再用 `append` 调用总数——那会把 ① 的合法降级写日志误判为缺陷复现。
- `r26` E3 基线重钉 `F54998DE75E22EFC`。

### 回归

- 全量 **PASS 431 / FAIL 3 / TIMEOUT 0**（149.0s，并发满载；基线 78.6s ⇒ 机器被占满）。
- 三红全部单跑 **exit=0**：`js-semantic-host-recovery`、`issue207-processes`、`c307-308-team-outbox`。
- 关键套件单跑全绿：`r26` 23/0、`a20` 32/0、`context-observer` 全通过、`p0p1` 26/0。

### 已知未验证 / 仍待处理

1. `isSubAgentSession` 判据为「`origin === subagent` **或** `delegationDepth > 0`」，官方 0.2.1 口径是**单用 `origin`**。
   该「或」属**安全侧兜底**（`origin` 缺失时才靠 depth），且该函数只用于 6 处**排除/跳过**，**不参与** `ctx.subagents` 创建路径 ⇒ 不会导致无法新建子代理。
   若要严格对齐官方可去掉 depth 支（本批未改，等用户裁定）。
2. 本项目笔记曾因人工误恢复涨到 939KB，已重建为 22KB 并保留 `.full-backup-20261019-0215` 全量原文。
3. 本轮**未**推送、未发版。

---
## [3.3.8] — 2026-10-19 · 注入节奏降频：完整版 10→20、精简版 3→8（省 token / 省上下文）

> **一句话**：按用户实测反馈下调节奏——完整版每 **20** 个模型请求一次、精简版每 **8** 个一次，
> 两者**强制覆盖所有已有用户**（含自设值），并在设置页与 CHANGELOG 说明。

### 背景（实测数据，非估算）

对一台真实会话（2,386 个 step / 451 次注入面）解包统计：

| 项 | 实测 |
|---|---|
| 完整版（FULL） | 113 次，均 **20,874 字符** |
| 精简版（SLIM） | 332 次，均 **1,712 字符** |
| FULL 间隔（step） | 中位 **10**（= 旧默认值，符合预期） |
| FULL 间隔（时间） | 中位 **158 秒**（<60 秒的占 4.4%） |
| SLIM 间隔（step） | 中位 **2**（远超设计意图，过密） |

用户判断：「10 个 step 太快了，搜几个文件就重新投递一次完整版，一分钟能投两三次」。
统计支持该判断（存在 42 秒、181 秒的短间隔样本），且 SLIM 实测中位仅 **2** 个 step。

### 改动

- **完整版间隔** `snapshotMinGapRounds` 默认 **10 → 20**
  （`DEFAULT_SNAPSHOT_MIN_GAP_ROUNDS`，唯一真源）。
- **精简版间隔** `slimEveryRounds` 默认 **3 → 8**
  （新增唯一真源常量 `DEFAULT_SLIM_EVERY_ROUNDS`；此前该回落值在三处硬编码为 3）。
- **强制覆盖迁移**：`SNAPSHOT_GAP_DEFAULTS_VERSION` 1 → 2，
  `upgradeSnapshotGapDefaultPre()` 现在**同时**覆盖两个键 ——
  与`snapshotMinGapRounds` 同型问题：`saveConfig` 落整个合并 config，老用户磁盘上钉着旧默认，
  只改 `DEFAULT_CONFIG` 对他们完全无效。
  **保留的例外**：显式设为 `0`（完整版）/ `1`（精简版）=「每次都发」是明确意图，不被覆盖。
- **前端三套皮肤**（classic / iter5 / modern）输入框默认值与 `normalizeGapRounds` 回落值同步为 8；
  生成源 `skins/legacy/iter5-325.js.frozen` 同步，`build-iter5-skin.mjs --check` **SYNC-OK**。
- **设置页文案**（zh/en）说明新默认值与改动理由；日文沿用旧句（未同步翻译，见「已知未验证」）。

### 影响（按上述实测外推）

- 完整版投递次数约减半（113 → 约 57），省约 **117 万字符/会话**；
- 精简版投递次数约降至 1/3（332 → 约 110），省约 **40 万字符/会话**；
- 合计约 **157 万字符/长会话**，对应上下文占用与 token 成本同步下降。

### 已知未验证

1. 日文（ja）设置文案未同步改写，仍描述旧默认 3（仅文案，不影响行为）。
2. 上述「节省字符数」是按单会话实测外推，未在 10+ 个真实长会话上复算分布。
3. 「真人发言必给完整版」的硬规则**未改动**——每发一条消息仍会立刻投递一次完整版，
   这是设计上的优先权，不受本次降频影响。

---

## [3.3.7] — 2026-10-18 · 修 #449 三条回归 + #450 兜底（社区贡献者报告）

> **一句话**：3.3.5 的三处安全修复各引入了一个**存量数据**层面的新回归——
> #445 的复核方法是「原代码是否仍原样存在」，没覆盖「修完之后存量数据会怎样」。
> 三条全部实测成立，本版修好；同时给 #450 的宿主侧缺陷补了插件侧降级。

### ★ 回归修复（#449，贡献者 Xu3Zhen1 报告）

- **历史迁移包被一律拒绝**。`userFiles` 自 **v3.1.3** 就在包里，而 `sha256+userFiles-v2` 算法自 **v3.3.5** 才引入 ⇒ 3.1.3–3.3.4 产出的**所有含日历的历史包**都会命中 `userfiles-unproven-by-checksum` 守卫，等于把在野历史包全判死；反向也不兼容（新包在旧版判 `checksum-mismatch`）。
  现改为**默认仍拒**（fail-closed 的安全意图保留）+ 调用方显式传 `allowUnprovenUserFiles: true` 才放行，且放行时**仍按 v1 口径校验 files 摘要**并追加 warning 留痕。

- **自指目录环挂死进程**。#425 把「根内目录链接」改成按物理路径递归，但没有 `visited` 集合、也没有深度上限。而 `mklink /J handoff\archive handoff` 一条免管理员命令就能造出该形状 ⇒ 递归永不收敛，导入/备份挂死（实测 >90s 超时）。
  现加 **realpath 集合**防环（junction 的书写形式与物理路径不同，用字符串路径去重会漏判），回执新增 `cycleSkipped` 供观测。
  **实测**：修复前 15s 未返回被强杀；修复后 **26ms** 返回 `{copied:1, retained:0, cycleSkipped:1}`。

- **存量白板永久写不进**。#434 在落盘前加了「重复卡片 id 即拒」的闸门，但 `anchoredPlanPre` **原样保留**已有锚点、不去重不重排 ⇒ 磁盘上已经存在的重复会被每次重写原样重建 ⇒ 闸门**每次都命中**，且不再留恢复文件。
  现改为**先自愈、失败才拒**：保留每颗 id 的首次出现、移除后续重复锚点，让下游按 `(ws, path, title, ordinal)` 重新分配新 id；自愈后仍有重复才真拒（真缺陷仍拦得住）。

### ★ 另外两条同类问题（贡献者同批发现）

- **精简版节流净效果为零**。上一版为治「零注入」让节流帧也返回 `slimText`，导致节流帧与放行帧**逐字节相同** ⇒ 宿主 `project()` 整串去重 ⇒ 实际投递次数不变，`slimEveryRounds` 只影响诊断计数器，节奏完全没生效。
  现放行帧追加一段轮次标记，两帧内容真正不同 ⇒ 节流真正生效。

- **`stepScopeKeyPre` 跨 turn 假命中**。turn 已切换、本 turn 的 `step/start` 尚未落地的窗口里，旧实现会借到**上一个 turn** 的 step 号。现只认**本 turn 内**的 `step/start`（按事件里的 turn 号比对），取不到即返回空串让调用方回落正常节流。

### ★ 宿主侧缺陷的插件侧降级（#450，贡献者 HY-pt 报告）

- 根因在宿主 `@deepseek-ai/dsh-permission-presets`：其构造器先 `super(ctx, "permissionPresets")` 注册服务，**之后**才做 `shell.sandboxMode` 检查并可能 throw ⇒ HMR recompose 级联里 effect disposer 把服务摘掉、直到实例重启才回来。插件的 `_verifyWorkbench` 因此恒返回 `no-permission-service`，记忆中枢不可用、所有记忆工具失败。
  插件侧新增降级：**服务缺失时回退到 `workbench.json` 持久化的 `permission`**（epoch 一致性已在前面校验过，走到这里说明 epoch 是新的）⇒ 不再硬失败，且记 `ok-degraded-no-service` 便于观测。

### 测试

- 新增 `tests/smoke/smoke-test-issue449-regressions.mjs`：**19 断言全绿**，全部真执行（真 import → 真构造 → 真调用 → 断言返回值/副作用），每条都带负路径。
- **变异验证**：把 copyDir 的防环判据短路 ⇒ 15s 未返回被强杀；还原 ⇒ 26ms 返回且 `cycleSkipped=1`。
- 全量回归 **PASS 427 / FAIL 6**；6 个红**全部单独复跑通过**（机器负载导致的并发干扰，墙钟 224s ≈ 正常两倍）。

### 已知未验证

- `copyDir` 防环在 **Linux/macOS 的 symlink 环** 上未实测（本机只在 Windows junction 上验证过）。
- 白板自愈在多卡大面积重复（例如 10+ 张同 id）时未做压力验证。
- `permissionPresets` 降级路径未在真实 HMR recompose 场景下端到端复现（本机仅验证了「服务缺失时能走降级分支」）。

---
## [3.3.6] — 2026-10-18 · 上下文注入「从不能用」到「能用」

> **一句话**：3.3.5 之后，上下文注入在部分环境下**完全不出内容**——面板上开关是开的，
> 日志也一直在刷「完整版」，但模型那边一条注入都没收到。本版修掉了这条链路上最致命的几处断点。
>
> 作者从 10 月 17 日下午 4 点改到现在（10 月 18 日下午），中间经历十几次「以为修好了、实测又不对」的反复。
> 这一版仍然**不是终点**：注入节奏（尤其「精简版多少次一次」）还在打磨，**但已经从未能使用，变成可以使用**。

### ★ 关键缺陷修复

- **注入决策段引用了一个从未定义的变量**（`_humanDone`）。它每帧抛 `ReferenceError`，又被外层 `catch` 静默吞掉，导致**幂等闸与「真人必给完整版」旁路整段失效**。
  这是本轮「日志一直判完整版、实际一条都不进会话」的直接原因。实测证据：诊断日志 86 次判定「完整版」，同期会话转录新增注入面 **0 条**。
  现补上真实定义（读本请求键比对），并同步写入消费键。

- **「真人说话必给完整版」的判定时机错位**。宿主每个模型请求会调用 `context()` 两次（preStep 的装配结果被准入逻辑结构性丢弃，只有 step() 那次进模型），而二者之间宿主会追加 `step/start`。旧实现用 step 序号当「同一请求」的判据，两次必然不同号 ⇒ 判定永远落在被丢弃的那一帧上。现改用 pre-step 的 `(turn, step)` 之外的稳定信号（最近一次 `step/end` 的 seq），两帧恒定、每请求翻新。

- **精简版缺少「记忆维护底线」提示**。完整版本来带铭文，但完整版不是每轮都出；精简轮里模型不知道自己该维护哪些记忆文件。现于精简版补一段固定提示：有产出 → `memory_log`；改过 `lib/` 或测试 → `memory_note(kind="handoff")`；白板与事实不符 → `memory_note(kind="plan")`；跑通可复用流程 → `memory_procedure`；需要历史事实 → `memory_recall`。客户端提示词镜像同步补至 27 层。

- **完整版节奏口径修正**。旧实现按「对话轮」计数，而一个 turn 的中位 step 数是 10、均值 18.2、最大实测 150 ⇒ 长任务里几乎拿不到完整版。现统一按**模型请求次数（step）**计，实测完整版精确落在第 1 / 11 / 21 / 31 个请求上。

- **完整版授予后未推进精简基线**，导致完整版之后紧邻的下一个请求立刻又投精简版（`F` 紧跟 `S`）。现授予时同步推进基线。

### 已知仍在打磨

- 「精简版每 3 次左右一次」的节奏尚未完全达标：部分窗口内精简版偏少。判定逻辑已定位并修正，仍需真机多轮验证。
- 注入节奏的边界场景（长任务、多会话并行）持续观察中。

### ⚠️ 本版已知问题与未验证项（如实说明）

**已确认修复**
1. 注入决策段引用了**从未定义的变量** `_humanDone`——它每帧抛 `ReferenceError`，又被外层空 `catch` 静默吞掉，导致**幂等闸与「真人必给完整版」旁路整段失效**。这是「日志一直判完整版、实际一条都没进会话」的直接原因（实测：86 次判定 vs 0 条注入）。本版已补上真实定义。
2. 「真人说话必给完整版」的判定时机错位（宿主每个模型请求调 `context()` 两次，前一次结果被结构性丢弃）。已改用稳定请求键。
3. 精简版补上「记忆维护底线」提示（原先精简轮里模型不知道该维护哪些记忆文件）。
4. 完整版节奏由「对话轮」改为「模型请求次数（step）」计数。
5. 完整版授予后未推进精简基线，导致 `F` 紧跟 `S`。已修。

**仍在问题中 / 未验证（请社区帮忙验证）**
1. **「精简版每 3 次左右一次」的节奏尚未达标**。修复前的实测分布是「30 个完整版窗口里 29 个只含 1 条精简版」。本版改了节流基线，但**还没有在真机上复测过这一项**。
2. **本版所有验证均在「注入决策代码层」完成**，覆盖：帧序专项 19/19、节奏 15/15、节流 15/15、真人授权 10/10、冷启动 15/15、提示词层 30/30。但这些都**没有覆盖「真实用户在真实会话里连续使用」的完整链路**。
3. **多会话并行 / 长任务（单 turn 数十 step）/ 宿主重启后首轮** 这三种场景，本轮**未做端到端验证**。
4. 已知 `smoke-test-a1-mutation-admission` 在**本机 HEAD 上就存在基线失败**（与本版改动无关，属既有问题），未在本版处理。

**如果你遇到问题，请这样反馈**

本版最需要的是**真实环境下的行为反馈**。如遇注入缺失、节奏不对、内容错乱，请提供：
- DSH 版本、操作系统
- 复现步骤
- 如果可能，附上 `~/.dsh/dsh-auto-memory-diagnose.log` 的相关片段

> 判断依据提示：想确认「模型到底收到了什么」，请以**会话转录**里 `user/message` 中 `source.kind === "runtime-context"` 的条目为准（看它的长度与是否为完整版），不要只看诊断日志——日志写「完整版」不等于真的投递成功。

---
### 诚邀社区一起看

这套注入链路横跨宿主调度、事件流时序、插件状态机三层，**仅靠静态检查和单元测试很难覆盖**——本轮最关键的两个缺陷都是「`node --check` 全绿、断言全过，但真机一条都不出」。

如果你在自己的环境里观察到任何异常（注入缺失、节奏不对、内容错乱、某类会话突然不工作），非常欢迎：

- 提 **Issue**（附上环境、复现步骤、以及最好能有会话转录或诊断日志片段）
- 提 **Pull Request**
- 或者直接在 **QQ 群**里找我

判断为正确的改动、或确有价值的排查线索，作者会**发放 token 额度**作为答谢。

---
## [3.3.5] — 2026-10-18 · 修复 DSH 0.2.1 上「注入节奏失效 / 子代理不可用」的兼容性回归

> **一条主线**：DSH 0.2.1 换代后，本插件有两处按旧宿主 API 写的代码**静默失效**——
> 上层的 `catch` 把错误吞成空串，界面上看不出任何异常，但注入节奏与子代理调用实际已经坏掉。
> 本版按 0.2.1 的真实 API 修好，并把「注入节奏」的日志描述一并纠正。

### ★ 缺陷修复（DSH 0.2.1 兼容）

- **上下文注入的「每 10 个模型请求给一次完整版」实际失效**。根因是宿主 0.2.1 的 `Session` 已**移除 `.events` 成员**（改为只提供 `snapshotEvents()`），而注入决策段有两处按 `.events` 读取事件数组：取不到 ⇒ step 号恒为空 ⇒ `_stepSeq` **永不推进**（实测为 `undefined`）。
  后果是「完整版间隔」判定退化——实测 25 个模型请求**全部**返回完整版，节流分支一次都不触发。
  现改为「`.events` 优先，其次 `snapshotEvents()`」，与模块级事件读取函数同口径。
  **修后实测**：`_stepSeq` 推进到 25，完整版精确落在第 **1 / 11 / 21** 个模型请求上（间隔恰为 10）；真人插话时该请求立即得完整版并从该点重新计时。
- **子代理调用在 0.2.1 上不可用**（上一版 3.3.4 之前遗留）：`subagents.start()` 已被 `startActivation()` 取代，旧调用会抛 `subagents.start is not a function`。本版经 `callSubagentStartPre` 适配层统一新旧两代，并把返回值归一成旧 `run` 形状；**子代理的模型与思考强度设置原样透传**（`agentOptions.provider/model/reasoningEffort` 实测生效）。

### ★ 描述纠正（会直接误导排障）

- **「距上次完整版 N 个模型请求」恒显示 0**。原因是该日志在覆写 `_lastFullStepSeq` **之后**才读它求差，等于用自己减自己。现改为覆写前先算好，实测恢复为 `1 / 10 / 10`（真实间隔）。纯描述缺陷，不影响任何门控。
- **设置页三处开关文案与代码事实不符**（已按 `DEFAULT_CONFIG` 真值逐条对齐）：
  - 「影子检索」与「上下文桥」原写「默认关」，**实际默认开**；
  - 「影子检索」原写「只记录候选、不投递」，**实际关掉后整条通道停摆**（不判定、不记录）——它不是「只不投递」；
  - 「唤起注入模式」补上**生效时机**：JS 判定链 5 秒内生效，但 **Python 侧要重启 dsh web 才生效**（此前只改这里不重启，面板显示新档位而 Python 仍按旧档位发射）。中/英/日三语同步。

### 质量

- **全量回归 431 PASS / 0 FAIL / 0 TIMEOUT**。
- 新增守卫 `smoke-test-inj5-step-cadence` 的 **T7**：用 0.2.1 的真实 `Session` 形状（无 `.events`）驱动生产代码段，断言节奏仍为 `F+9S+F+9S+F`、计数器推进到 25。**变异验证**：还原旧写法 ⇒ 该三项必红。
- 基线锁按**套件自身表达式**复算重钉（r26 E3 / iter5-skin / settings-archive-interval），每处附归因；**HEAD 版本用同一表达式复算与旧锁逐字节相等** ⇒ 证明漂移全部来自本批，无历史漂移混入。
- 生成器 `--check` = **SYNC-OK**；`frozen-mirror` **37/0**；运行时 factory 守卫通过；`node --check` 双入口 OK；改动文件 **0 个 BOM**；行尾无混用。

## [3.3.4] — 2026-10-14 · 吸收社区 60 项修复（#359–#419）；修「启动自检误清配置错误」

> **一条主线**：把 Minervaowl7 的两个 PR（#394 / #420，共 73 个提交、处理 60 项 issue）按可机器复核的
> **三分桶整文件法**移植进开发树，并在移植中修掉一个会让「配置错误被静默抹掉」的真实缺陷。
> 同时把公开 `main` 的合并历史**保留**下来（不再被强推覆盖）。

### ★ 社区贡献（#357 承诺的落实）

- **已合并**：`main` `054942b5` → `394fdbe2`，两个 **merge commit**（`7e379262` + `394fdbe2`），他的 73 个提交成为 `main` 祖先。
  两个 PR 的描述与 73 条 commit message 里 `fix #N`/`closes #N` 计数为 **0**，因此**没有触发任何 issue 自动关闭**（#359–#419 共 60 项全部保持 open，逐项评论已发出）。
- **并为此开启 `main` 分支保护**（禁止强推 / 禁止删除 / 对管理员同样生效）。原因：旧推送命令带 `--force`，已把 **PR#240 / #243 / #279 / #280** 四个**已合并** PR 从 `main` 世界线抹掉（GitHub 仍显示 Merged，但 merge commit 已非 `main` 祖先）。
- **为什么不是照搬**：开发树与 `main` 历史分叉且行尾不同（开发树 CRLF / 仓库历史 LF / `.gitattributes` 未声明 `eol`）⇒ 直接三方合并实测 **790 冲突**；`merge.renormalize` 只能降到 372 且会改变结果树 ⇒ 改用**三分桶整文件法**：
  - A = **84**（开发树该文件 ≡ `main` ⇒ 整文件取 PR 版，等价于一次干净三方合并的结果）
  - B = **56**（开发树中不存在 ⇒ 新增）
  - C = **2**（需判断：`.gitattributes` 与 `tools/check-write-contract.mjs`）
  - **守恒 A+B+C = 142 = PR 变更路径总数**（无未分类项，偏差 0）
  - **EOL 全程不翻转**：17 个 CRLF 保持 CRLF、67 个 LF 保持 LF、53 个新增按 LF、3 个二进制逐字节。

### ★ 缺陷修复

- **启动自检会静默抹掉真实的配置错误**（本次移植中发现；与 #376/#421 同族症状）：`updateEmbeddingConfigPre` 命中已存在文件时（`createOnly`）**一个字节都不写**，却返回与「真写过」同形的对象 ⇒ 调用点 `engine._jsConfigurationError = ''` 凭空清掉一条真实错误。客户端启动约 16s 后跑一次该自检 ⇒ **用户重启后面板显示「正常」，而配置其实仍是坏的**。现让「未写」可区分（返回 `__unchangedByCreateOnly`），调用点据此才清空。
- **覆盖 `#421`（`lujfsd` 报：唤起注入模式改成 canary-explicit 后重启被重写回 shadow）**：该 PR 已引入启动自检 `createOnly: true` 的修法（本版包含），叠加上述修复后，启动路径**既不覆盖用户档位、也不误清错误状态**。

### 移植中的判断（可复核）

- **`.gitattributes` 保留开发树版**（未取 PR 版）：开发树 6 条有效规则是他的 1 条的真超集，取 PR 版会丢 m3b1 夹具 `eol=crlf`、`.github/**/*.js|*.mjs eol=lf`、`scf_bootstrap eol=lf`、`*.zip binary` 共 5 条 ⇒ CI 在 Linux 上必红。
- **`tools/check-write-contract.mjs` 同名异物 ⇒ 重命名共存**：他的查「写入调用是否 `await`/`return`」→ 改名 `check-write-contract-await.mjs`（并改 `smoke-test-issue368-write-contract-negative.mjs` 指向新名）；开发树既有的（#332：`ok`/`committed`/`indexStale`/`revision`/`error` 契约 + 4 条变异对照）保留原名。两套并存、实测双绿。
- **诊断证据口径恢复**：`semantic-emit: ok ...` 补回 `created=`/`emit=`/`policy=` —— 因为 #421 报障者引用的正是这三个字段（少了它们，下一位用户看不出「文件是被改写的还是本来就那样」）。他的失败路径留痕全部保留。

### 质量

- **全量回归 399 PASS / 1 FAIL / 0 TIMEOUT / 208.6s**。
- 唯一 FAIL `smoke-test-a1-mutation-admission` 为**既有间歇缺陷**（吸收后 solo 8 次 2 红 = 25%；**吸收前备份树**独立 worktree @ `c904814` solo 5 次 1 红 = 20%）⇒ 与本次吸收无关，失败率无变化。
- `r26` 基线锁属**判据过期**（宿主 `lib/index.js` 有意演进），按本仓 2026-10-01 裁定以**套件自身表达式**复算重钉 `DE3AFB3747F0F1BC` → `3C375E3D8D9E34BD`（R110，1,019,370 字符）。
- 生成器 `--check` = **SYNC-OK**；运行时 factory 守卫 **9/9 PASS**；`node --check` 五入口 OK；改动文件 **0 个 BOM**。
- 本轮**未吸收项如实登记**：#390 / #400 / #405 有修复代码但在开发树回归中**找不到对应套件**（其余 57 项都有），已在各 issue 评论中回报并建议并入相邻组；未替贡献者补测试。

### 流程

- **发布推送不再使用 `--force`**：`main` 已开分支保护，强推会被 GitHub 拒绝。REL 树改为 `git merge --ff-only origin/main` 对齐，**保留已接收的社区 merge 历史**（这正是 §0.5 事故的机制化修法）。

## [3.3.3] — 2026-10-14 · 修复「JS 档用户开关不可用」；工作区关系图集成补全；回归提速 1.79×

> **一条主线**：把升级用户与新下载用户点开关就报 `Invalid semantic configuration` 的现场修掉；
> 顺带补完工作区关系图的默认入口与共享样式（PR #355 逐块移植），
> 并把全量回归的并行假红根治、墙钟从 276s 压到 147s。

### ★ 缺陷修复

- **只装 JS 档的用户，语义开关永久不可用**（用户现场：点开关报 `Invalid semantic configuration`）。根因是 `semantic-emit` 端点把「配置文件不存在」与「配置文件真损坏」当成同一种情况处理 —— 对全新安装/刚切换引擎的用户，配置本就还没建，却被判为损坏并直接抛错。现在**区分 ENOENT 与真损坏**：缺失时按引擎身份**首建**配置，只有真损坏才报错（错误文案与判定保持原样，未放宽）。
- **模型刚下好、还没重开面板的窗口期**：下载完成后**立即补建引擎配置**，不再要求用户重开面板才能点开关。
- **工作区关系图移植不完整**（PR #355 / issue #354）：默认档、经典档与小窗此前仍走旧固定尺寸 SVG，且缺共享卡片/标题/工具栏样式 ⇒ 小窗内容横向溢出、点击节点无可见反馈。现在补齐手写入口适配器与共享 CSS，节点点击展开摘要并在挂载后滚动到可视区。
- **该端点补六处诊断留痕**：此前用户现场「报保存失败但盘上零痕迹」，支持端无从归因。现在 MISSING / CORRUPT / 原子写失败 / 成功 / catch 兜底各自留痕，且**损坏与缺失必须可区分**（不得把损坏误报成缺失）。

### 质量

- **全量回归 354 PASS / 0 FAIL / 0 TIMEOUT / 147.3s**；`verify-docs.mjs` 全部一致；生成器 `--check` = SYNC-OK。
- **并行假红根治，回归提速 1.79×**：旧默认（`--jobs=4` + 60s 阈值）为 276.4s 且 1 TIMEOUT + 1 并发假红。实测根因两条：①最长套件 `smoke-test-external` 真扫本机外部记忆**单跑即 67.8s**，本身已超 60s 阈值；②重负载套件在并发下墙钟被拉长 1.2~2.6 倍。★关键反证：12 个最重套件串行 389s 却只耗 **16.5 CPU 秒（≈4%）** ⇒ 不是 CPU 密集而是等 IO，故并发近线性收益。改为**重/轻双车道**：重车道 49 个 >5s 套件 ×8 并发 + 独立 240s 阈值，轻车道 305 个 ×4 并发 + 60s 阈值。反例留档：合计取满 16 路会把 `py-runtime-live`/`m73` 挤成假红，故留余量。
- 新增永久套件 2 个（均真执行被测逻辑）：`smoke-test-i356-js-only-embedding-config.mjs`（**49/0**，含「损坏不得误报缺失」负路径）、`smoke-test-workspace-network-integration.mjs`。
- 判据更新 1 处、**属判据过期而非缺陷**：`t7bcd` T7c-4 原钉死实现字面量 `Math.min(jobs, suites.length)`，实现重构为可复用的 `runPool(list, width)` 后该字面量不复存在 ⇒ 改为断言语义不变量（游标 + `min(宽度,队列长度)` 限流 + 禁无界扇出），并新增 T7c-5 钉双车道与 `--lanes=off` 回退；5 条变异全部验红。

### 文档与站点

- **宣传主页/技术报告上线 GitHub Pages**：`https://aik358.github.io/dsh-auto-memory/`（入口跳转 `landing/`）。README 两份顶部链接由第三方代理 `htmlpreview.github.io` 换成正式站点；技术报告索引为改版定稿（旧版留存 `news/index.prev.html`）。
- 站点随 `main` 自动发布（`.github/workflows/pages.yml`，仅 main 触发 + 入口自检 + 断链自检）。

## [3.3.2] — 2026-10-13 · 注入节奏修正：完整版默认间隔 5→10 轮、精简版节流真正生效

> **一条主线**：把「记忆快照的注入节奏」调到你实际的理想态 —— **人说话时注入一次完整版；agent 自己跑的时候每 10 轮一次完整版；其余时候给精简版**。
> 本版修掉两个让节奏偏离的根因，其中一个是**沉寂了 7 天的死键**。

### ★ 缺陷修复

- **精简版完全没有节流（`slimEveryRounds` 是死键）**：该键 2026-10-06 起**全仓没有任何判据读取**，导致「精简版」在每个 step 都重新投递一次。实测单轮 35 个 step 里 **30+ 个是同一份 6.2 KB 的精简版（约 190 KB/轮）**。现在按 **turn 边界**真正门控（默认每 3 轮一次）；取不到 turn 键时 **fail-open**（宁可多发一帧，绝不静默停止注入）。实测单轮精简版 **211 KB → 6 KB**。
- **完整版的默认间隔过密**：`snapshotMinGapRounds` 默认 5 轮，叠加门槛后实测**每 2 轮**就发一次完整版。现改为 **10 轮**，并按你的要求**强制覆盖所有用户**的一次性迁移（`upgradeSnapshotGapDefaultPre`）—— 老配置里钉着的旧默认会被抬到 10，幂等（只跑一次，此后你手动改不会被再次覆盖）。**显式设为 0 的保持不变**（那是文档写明的「每轮都发」语义，属于明确意图而非旧默认残留）。
- **同轮重复授予完整版**：同一轮内 `turnKey` 在 `turn 号` 与 `真人序号` 两种形态间翻转，导致 `firstOfTurn` 二次为真、一轮内发两次完整版（实测 60 轮中 32 次，占完整版字节 36.8%）。现叠加「键降级不重复」精判据，同时**保留** 2026-10-05 的「turn 边界滞后保护」（新的真人消息到了仍给完整版）。
- **gap 计数器单位错配**：`_snapRound` 原按**注入次数**推进，而配置键名是「轮」⇒ 同一轮内日志变化几次就满足间隔。现改为**按 turn 推进**。

### 设置界面

- 「快照最小间隔(轮)」的默认值 5 → 10，中/英/日三语文案同步更新；精简版间隔的说明改为反映「该键现已真正生效」。

### 质量

- **全量回归 352 PASS / 0 FAIL / 0 TIMEOUT**；`verify-docs.mjs` 全部一致。
- 新增永久套件 2 个，均为**真执行**被测函数：`smoke-test-inj3-same-turn-dedup.mjs`（8/0）、`smoke-test-inj4-slim-throttle.mjs`（**15/0**，含节流关闭的负路径对照 + fail-open + 5 项防回退守卫）。
- **变异反向验证**：把节流判据短路 ⇒ **7 条红**；还原 ⇒ 15/0 复绿。
- 判据锁重钉 3 处（均为**判据过期、非缺陷**）：iter5-skin 经典档基线 R97→R98、r26 跨层基线 R104→R105、`p6a` / `m9-e2e` / `gap-rounds-three-surface` 随默认值更新。
- 皮肤生成器 `--check` = SYNC-OK（本次前端改动**先进生成源再重跑生成器**，未做任何整块替换）。

---
## [3.3.1] — 2026-10-12 · 设置区块补到「插件管理页的插件详情页」

> **一条主线**：3.3.0 把设置入口注册到了 `settings.plugins.tab` —— 按宿主契约那是**「设置 → 插件」分区内的一页**，
> 而用户实际查看的是**左侧栏「插件」的插件管理页 / 详情页**（带「卸载」「检查更新」的那一页）。两者是**完全不同的界面**，
> 所以用户在插件详情页里看不到任何设置。本版把同一份设置组件补注册到该页的官方扩展点。

### ★ 缺陷修复

- **插件详情页缺少「记忆设置」区块**：宿主对插件管理页声明了三个扩展点，设置区块对应 **`plugins.detail.section`**（`{ kind:'list', scope:'root' }`，在该页自身内容之下渲染，即「包含的组件」之后）。现在向其注册同一份 `Iter5HostSettings` —— 与另外两处**共用同一配置、同一写出口**。
  - **按包名认领**：仅当 `subject.kind === 'bundle' && subject.pkg.name === '@a9i5k4/dsh-auto-memory'` 时才渲染；
  - **其余 subject 一律返回 `null`**（宿主契约硬要求 *"An entry renders null for a subject it has nothing for"*）⇒ 不会污染其它插件的详情页；
  - 包名取自本文件 `__ModuleLoader__.load({ id })`，并与宿主 half 及 `package.json` 三处交叉核对一致（无硬编码猜测）。

### 质量

- 认领逻辑以**真执行**验收（不是源码字符串断言）：从产线源码抽出该渲染函数求值，用哨兵替身区分「返回 null」与「进入渲染分支」，覆盖 **1 条正路径 + 4 条负路径**（item 形态 / 他包 / row 形态 / 无 subject）。
- 永久套件 `smoke-test-i335-settings-entry.mjs` 扩到 **30 PASS / 0 FAIL**。
- **全量回归：334 PASS / 0 FAIL / 0 TIMEOUT**；`--check --strict` = SYNC-OK；`verify-docs.mjs` 全部一致。
- 判据重钉 1 处（**判据过期、非缺陷**）：`iter5-skin` 经典档基线 **R94→R95**（本次只在手写区新增该注册）。

> **皮肤生成器**：`tools/build-iter5-skin.mjs --check --strict` 报 SYNC-OK；本版对 `client.js` 的改动位于生成区之外（手写区）。

---

## [3.3.0] — 2026-10-12 · 技能库「原地修订」+ 设置入口可关 + 工作区关系图布局重排

> **一条主线**：吸收上一批（#331–#335、PR #334）并补齐缺口，其中两项是**本批新造的洞**：
> ①技能库过去只有「写」和「晋升」，**改一条已存在的技能只能再写一版 + 删旧的**（实测直接产生两条同名技能与两个 SKILL.md 导出目录）；
> ②设置原先只在官方设置页出现一处，用户无法决定它出现在哪里。
> 本版补齐这两条，并把「提醒模型在收尾位主动维护记忆」的尾部铭文补上 **update / activate** 两条通路与**双库边界**。

### ★ 新增行为

- **技能库支持原地修订（`memory_procedure` 新增 `action=update`）**：过去改一条既有技能只能「再写一版 + 删旧的」，实测会产生**两条同名技能**与**两个 SKILL.md 导出目录**。现在按 `procedureId`（支持回执里给的 20 位短码，前缀歧义即拒绝）**原地改内容**：
  - 可改字段仅 **7 个**（title / steps / successCriteria / preconditions / checks / rollback / riskLevel）；
  - **身份与生命周期字段整次拒绝**（procedureId / stage / evidence / approved / createdAt / scope 等 19 个键）—— 晋升仍必须走 promote/activate 专用门禁，`update` 绕不过去；
  - 未知字段名**拒绝而非静默忽略**（防拼错被吞）；空数组视为「不改」（防把条目改成无步骤空壳）；与现值相同也判「无实际改动」，不产生虚假的「已修订」回执；
  - **失败零副作用**：改为「副本预演 → 全量校验 → 一次性提交」，拒绝路径**保证不改内存**（见下方缺陷修复）；
  - 已激活条目修订后**同步刷新 SKILL.md**，避免磁盘副本与真源脱节（这正是重复条目的直接成因）。
- **设置入口可分别关闭（#335）**：DSH 设置页入口与 DSH「插件」页入口**各自可关**（开关在「设置 → 外观与目录」），记忆面板「设置」页签**常驻不可关**；三处**共用同一份配置**，改任一处其余自动跟随。两个都关时**强制回到都开**（否则用户在 DSH 侧一个设置入口都找不到）。

### ★ 缺陷修复

- **技能库修订的原子性（本批自检修出）**：`update()` 原实现**边循环边写对象**，多字段 patch 中后面的字段非法时（如 `bad-riskLevel` / 类型不对），**前面的字段已经落笔** —— 函数返回 `ok:false`，调用方以为「没改动」，但内存已被改脏，而内存态是权威 ⇒ 会被后续任意一次落盘**写进磁盘**。现改为副本预演 + 一次性提交，拒绝路径**零副作用**；派生字段 `requiresApproval` 随 `riskLevel` 同步提交（否则会出现「风险已升为 high，晋级门还按旧值」的不一致）。
- **归档回灌与界面追加不查容量（#333）**：两处会绕过容量上限把项目笔记写爆 —— ①`maintain` 在「AI 蒸馏不可用」时**无条件把已归档全文回灌**且不查容量；②界面手动追加只查单条与末尾重复、**不查总量**；而正常 `memory_note` 明确走 `ensureBudget`，两处口径不一致。现统一补同一道容量门。**硬约束**：修容量**不得删除唯一副本**（归档副本已落盘并回读校验）。
- **会话检索索引的过期判定（#331）**：候选选择补上**结构性识别**（mtime 新者优先；mtime 相同 ⇒ 版本号高者胜 v3>v2>旧名），结构性识别一个都没命中（含目录读不到）才回退固定候选表，**行为与历史一致**。
- **设置入口开关在高频广播下反复发请求（本批自检修出）**：开关缓存订阅的是**全量广播总线**（`emit()` 有 27 个调用点，含**拖动面板 / 缩放**这类高频路径），原实现每次广播都打一次 `/config` HTTP 并**重注册全部 slot** ⇒ 拖动窗口时会持续发请求 + 反复重建。现改为**单飞去重** + **仅在开关有效值真的变化时才重注册**。

### ★ 内部重构与流程

- **`procedure-store.js`** 新增 `update(procedureId, patch)` 原语并导出；宿主 `memory_procedure` 工具接 `action=update`（enum + `procedureId` 参数 + update 分支 + 两个 id 解析助手）。
- **尾部铭文（对话末尾的收尾提醒）**补 **update / activate** 两条通路与**双库边界**：技能库分「工作区库 / 通用库」，而**写接口没有 `scope` 参数 ⇒ 模型直写恒入通用库**（要进工作区库须在面板显式声明），`memory_procedure_list`（读）才能看「属哪个库、为何未晋升」。铭文长度 1181 → **1244**，其**字符上限由 1200 提到 1400**（该段走 `systemPrompt.context()`，**不击穿前缀缓存**，边际成本即该段本身）。
- **PR #334 有限移植**：工作区关系图布局重排（父节点居中 + 按容器宽 1–4 列 + **卡片宽下限 208px**），逐块移植并配 `vm` 真执行测试，**未**做三方合并/整块替换。
- **开发期契约检查 + 确定性测试（#332）**：零运行时变化。

### 质量

- 新增 5 个永久套件：`smoke-test-i335-procedure-update.mjs`（**47 PASS / 0 FAIL**：真 import → 真构造 → 真调用 `update()`，负路径含**原子性**与**派生字段同步**）、`smoke-test-i335-settings-entry.mjs`（20 PASS）、`smoke-test-i332-write-contract.mjs`、`smoke-test-i333-capacity.mjs`、`smoke-test-workspace-network.mjs`（**vm 真执行** `native-map.js`，覆盖 248–1560px × 0–40 主题、卡片宽下限 208、边界内、不重叠）。
- **全量回归：334 PASS / 0 FAIL / 0 TIMEOUT**（334 套件，约 95 秒）。
- 判据重钉（**判据过期、非缺陷**，依 2026-10-01 裁定「判据随有意演进上移、不回滚成果」）：`iter5-skin` 经典档基线 **R90→R93**、`r26-cross-layer` E3 宿主哈希 **R98→R100**、`g4-whiteboard` 铭文上限 **1200→1400**（并同步 `smoke-test-i335-procedure-update.mjs` 内的同名常量）。

> **皮肤生成器**：`tools/build-iter5-skin.mjs --check --strict` 报 SYNC-OK；本版对 `client.js` 的改动**全部位于生成区之外**（手写区），重跑生成器不会丢失。

---

## [3.2.15] — 2026-10-10 · 多宿主共用 DSH_HOME 时的「记忆中枢」争抢（#330）

> **一条主线**：`workbench.json` 按 `DSH_HOME` 共享，却**不记录任何宿主归属信息**。两个 DSH 实例（例如桌面端 + Web 端）同时运行时必然认领**同一个**持久会话，而宿主侧的持久会话**只允许一个写者** ⇒ 后到的一方 `resolveAgent` 恒得 `session/writer-held`。
> **本版把它从「静默不可用」变成「可诊断 + 可操作」**，并明确多宿主是**受支持的使用方式**而非异常。

### ★ 缺陷修复（P1）

- **多宿主持写锁时，插件把它当成「尚未加载」并无限等待（#330）**：`_verifyWorkbench` 拿到 `resolveAgent` 的失败码后**用完即弃**，`writer-held`（另一活进程持锁，**永不自愈**）与 `gateway/internal`（服务异常）在日志与设置面板上**完全无法区分**；随后该分支在**同意门之前**提前 `return`，于是用户点「同意并建立」是**空操作**（无写入、无报错），而承诺的「30 秒内自动恢复」对 `writer-held` **永不成立**。
  - ① **失败可见**：错误码经 `resolveError` 原样带出并写入诊断日志，`writer-held` 与其它失败从此**可区分**。
  - ② **同意门覆盖**：`session-not-loaded` 不再是铁板一块 —— 仅当错误码确为 `writer-held` **且**用户显式同意时才放行到新建分支；`gateway/internal` / `agent-busy` / 无错误码一律**仍早退**，**完整保留**「宿主每次重启不会多建一个记忆中枢」的既有保护（D2），`_wbCreateFailStreak` 熔断不变。
  - ③ **归属可见**：`workbench.json` 写入宿主身份（pid + 进程启动时刻 + 实例 id + 插件版本，每进程**只钉一次**）；**心跳文件改为记录全部实例**（按 `pid:startedAt` 累积、90 秒无心跳自动剔除），多宿主一眼可见；顶层旧字段保持原样，旧采样脚本不受影响。
  - ④ **界面可操作**：新增原因码 `host-conflict` 与中英双语文案，明示「正被另一个 DSH 实例占用」并给出「本机接管」按钮。**相位归属与按钮语义严格对应** —— 该原因走 `offer` 相位（按钮 = 建立/接管），而「尚未加载」走 `exists` 相位（插件会自愈，按钮 = 关闭）；两者不可互换，否则按钮会退化成「只关窗、什么都不发生」，正是本 issue 的症状。

### 质量

- 新增 `tests/smoke/smoke-test-issue330-host-conflict.mjs`：**34 PASS / 0 FAIL**，覆盖四条修复路径**及其负路径**（非 `writer-held` 不得越门、`host-conflict` 不得并入 `exists` 相位等）；心跳部分**真执行**从 `lib/index.js` 抽取的产线代码片段并断言真实文件副作用。
- 4 组变异反向验证全部有鉴别力（回退任一条修复 ⇒ 断言必红；还原 ⇒ 复绿）。
- 判据重钉 3 处（**判据过期、非缺陷**，依 2026-10-01 裁定「判据随有意演进上移、不回滚成果」）：`r26-cross-layer` E3 宿主哈希、`workbench-gaps` D9 同意门守卫（由钉字面量改为钉**判据意图**）、`iter5-skin` 经典档基线。
- 全量回归：**329 PASS / 0 FAIL / 0 TIMEOUT**（329 套件）。

> **皮肤生成器**：`tools/build-iter5-skin.mjs --check --strict` 报 SYNC-OK（生成器产物与 `lib/client.js` 逐字节一致）；本版对 `client.js` 的 5 处改动**全部位于生成区之外**，重跑生成器不会丢失。

---

## [3.2.14] — 2026-10-09 · 并发一致性家族**残留批**（七条旁路缺口）+ 全路径普查

> **一条主线**：上游在 **3.2.13 上逐条复验**本家族，指出上一批修复的**旁路缺口** —— 同一个根因**在另一条路径上的复现**。七条（#319–#325）**全部经源码逐条核实成立**。
> **本轮的方法论收获**：上一批只做「主路径 + 变异验证」收口，**未做同根因全路径普查**；本轮把它补上并固化进流程 —— 实证 **#321** 的同一写错（是否携带快照摘要）在 `append` / `replace` / `replaceSingle` / `applyPlan` **四处各写一份**，只改一处会留**半修**状态：某些入口拒绝外部编辑、另一些静默覆盖。发布口径：npm/registry 由 3.2.13 → **3.2.14**。

### ★ 数据安全（P1）

- **归档发布段仍不在源文档队列内，旧维护者会覆盖较新归档（#319）**：3.2.13 只把**删除段**接进了文档锁，而**归档发布段**（读源 → `writeFull` → 回读校验）虽包在 `_withMemoryMutationPre` 里，但该边界**只做迁移窗口 admission，本身不排队也不取锁** ⇒ 确定性交错成立：维护者 A 读旧源后暂停 → 独立进程追加唯一记录成功 → 维护者 B 跑真实 maintain（归档含新记录的源并删源）→ 恢复 A ⇒ **A 的旧快照覆盖 B 的新归档**，那条成功追加的记录最终不在源 / 归档 / 笔记任何一处。修复：归档发布整段纳入**同一把**文档锁（`_withDocumentLockPre`，锁名 `<源文档路径>.lock`，与写入器 `_withDocLock`、以及删除段**逐字同名**）⇒ 追加 / 删除 / 归档发布三者互斥；事务内只 readFile + writeFull（归档为不同文件）⇒ 无嵌套自等。
- **默认锚点 append 不携带快照摘要，会覆盖一次外部编辑（#321）**：提交前若发生一次**不参与文档锁**的外部文件编辑（人工编辑 / 其它工具 / 另一程序），默认 append 仍按**旧快照**渲染并覆盖，且回报成功。根因是那处条件式只在调用方**显式传** `expectedDigest` 时才带上摘要。修复：**默认携带本次真正读到的 `state.fileDigest`**；并按「同一语义多处判据必须一次改全」把 `replace` / `replaceSingle` / `applyPlan` **三处同类写法一并升级**（只改 `append` 会留半修）。**边界诚实性**：这只在**提交前**检出「读之后、提交之前」发生的编辑，**不声称**能让任意外部编辑器参与原子事务 —— 文档锁管并发写者、摘要管锁外编辑，二者互补。
- **同一物理文档经目录别名走两条队列，同步锁等待会阻塞持锁者（#325）**：进程内队列键原先用**词法**路径（`path.resolve` + win32 小写），于是同一物理文档经**真实目录**与**指向它的 junction** 两条路径进入**不同队列**；随后两个任务去抢同一把跨进程锁，而同步取锁（`Atomics.wait`）会**阻塞事件循环** ⇒ 前一个任务计划的释放回调没机会跑，后一个白白等到超时（实测：预定约 10ms 释放，仍在约 160ms 后报 `state-lock-timeout`）。修复：新增 `_queueKeyOf`，键改用 **canonical 物理父目录 + 文件名**（复用本文件既有的 `physicalDirOfPre` 口径，不引入第三套归一）⇒ 两条别名路径**同键**、排同一条队列。**刻意不改 `memoryWriteLockKey` 本身**：它的输出还喂 `lib/index.js` 的规则草稿 revision，且 `issue48` 直接钉了它的词法语义（别名共享键 / POSIX 大小写敏感）。
- **迁移 drain 超时后仍继续发布新根（#320）**：3.2.13 的 drain 在**未收敛**时只记一条 diag，然后**照常往下复制/发布**。报告人实测三种残留形态：①迁移窗口内存在一条**无关** note flight 时，新的普通 `appendText` 仍被受理并写旧根；②另一 Node 进程切根完成后，已暂停的写恢复并**报告成功**，而记录只在旧根；③单进程已受理写超过 drain 预算时，迁移**仍报告成功并发布新根**，随后该写才报 `SETTINGS_ROOT_CHANGED` —— 旧根已写入、新根缺失。修复：把「drain 未收敛」从**忽略**升级为**迁移失败**（fail-closed）—— 抛 `SETTINGS_MIGRATION_PENDING_WRITES`（409），走既有回滚路径：**保留旧配置、不发布新根**。drain 仍保持**有界**（不无限等，避免本仓既有「互等不落地」教训）。
- **出站队列 flush 用旧缓存且无锁确认，会删掉其他实例的新事件（#322）**：3.2.13 只把**入队**做成持锁重读，**flush 路径**仍用 `queue.slice()` 旧缓存、且确认删除走**无锁** `writeNowPre` ⇒ ①空闲实例永远发不出**别人**入队的事件；②发送期间另一实例入队或替换同 key 版本，发送完成后旧实例无锁写回 ⇒ 新事件/版本消失；③锁竞争时降级为未持锁写入。修复（`lib/team-outbox.js`，四段，全部复用既有同步锁原语）：`snapshotLockedPre()` **锁内**重读磁盘 → 合并 → 提交内存，返回此刻真正待发的快照；`flush()` 快照取自磁盘，`await sender()` **全程锁外**（持锁等网络会让别的进程入队全部超时）；`ackLockedPre()` 锁内重读 → 按「键 + **版本身份**」剔除本次已发出的 → 提交，**锁拿不到就返回 `state-lock-busy` 且不删任何东西**（绝不超时后无锁写盘），身份判据用 `sameVersionPre(payload + eventId)`，天然覆盖 ABA 与 eventId 更新；`commitPre()` **先写盘、成功才提交内存**（写失败时内存与磁盘双双不动）。保留 #308 持久重试行为。
- **发布源输入无效时仍先清空已有发布目标（#323）**：源是普通文件 / 缺必需目录 / 缺必需工具 / 缺 Python 运行时文件时，脚本**先删掉 REL 里的旧内容**，到了后面的拷贝/校验步骤才报错退出 ⇒「一次失败的发布」把**上一版发布基座**毁掉。修复：新增 **§2.0 源侧预检**，位于 `mkdirSync(REL)` 与清空循环**之前** —— 必需目录（`lib`/`tests`/`python`，含可读性）、必需文件（含 `cordis.patch.yml`/`CHANGELOG.md`/各 `tools/*.mjs`）、Python 运行时四件套（**按需**判据：`python/` 无 `.py` 视为最小夹具不强制；一旦有 `.py` 就要求齐全）。**强度按损害模型分级**：非 dry-run（目标是真实发布基座、清空不可逆）⇒ **fail closed 且不碰目标**；dry-run（REL 已被改写为新建 tmp staging，无真实损害）⇒ 只告警，以免把既有用**故意不完整夹具**驱动后续相位的 dry-run 套件打红。**真实发布路径是 fail-closed**。
- **QQ 反馈持久化失败仍回 200，且去重缓存挡住同实例重试（#324）**：去重标记（`seen.add` / `recentByContent.set`）写在 `await gistAppend` **之前**，而收集失败的 catch **只记 lastError 仍继续往下走** ⇒ 首次回调照常回 **HTTP 200**；恢复存储后同一回调再回 200 但被自己刚落下的去重标记挡住 ⇒ **只尝试过一次写入，事件永久未保存**。修复：去重标记统一收口到唯一发布口 `publishSeen(id, dedupKey, nowMs)`（含 500 条裁剪）；入口**只查而不记**；收集失败 ⇒ `throw`（`e.feedbackPersistence = true`）冒泡到 HTTP 层回 **503 + `feedback_persistence_failed`**（可重试）；`publishSeen` 移到 try/catch **之后** ⇒ 只有「无需收集」或「收集已落盘」才发布标记。保留上游 CAS 机制（If-Match / 412 重读重算 / 回读确认）、400 条保留策略与消费端；**同步源码与部署 ZIP**（`index.zip` 重打包，zip 内 `index.js` 与源**逐字节一致**）。

### ★ 内部机制（把惯例变成机制）

- **§2.0 源侧预检的强度分级**：不是「一刀切严格」，也不是不查 —— **损害可能发生的地方严格，不可能发生的地方告警**，两侧都如实留痕。与 §2「产物侧交付核对」分工不同、二者都要留：前者是**源能不能用**，后者是**产物有没有交出来**。
- **队列键归一复用既有口径**：`_queueKeyOf` 复用 `physicalDirOfPre`（与 #263 的别名基准同口径），避免再引入第三套路径归一；目录暂时不可解析时**回落词法键**，行为与接线前一致，不新增错误面。

### ★ 流程（本轮固化）

- **同根因全路径普查（新增硬判据，已写进技能库 v2）**：每修一条，立刻全仓检索该缺陷的**写法模式**，命中处**一次改全** —— 本批 #321 即靠此把 3 处漏网点一并改掉。**判据：修完 grep 该条件式，命中即并入本批。**
- **判 PR 可采纳性必须用 GitHub 权威 `.diff`**（`Accept: application/vnd.github.v3.diff`）：用 `merge-base` 生成补丁会得到上百个**分叉噪声文件**从而误判「全冲突」（本仓与 `main` 自 `e951d9eb` 分叉，实测 128 个文件）。draft PR 转 ready 只能走 GraphQL `markPullRequestReadyForReview`（REST 端点恒 404）。
- **子代理自述必须由 Lead 独立复核**：本批实证 —— 子代理简报称「`cordis.patch.yml`/`CHANGELOG.md` 未纳入预检」，读源码发现**已在必需清单内**；其「无法覆盖」的结论同样需自己验一遍。

### ★ 验证

- **全量回归：328 PASS / 0 FAIL / 0 TIMEOUT**（开工基线 324；口径 `node tools/run-smoke.mjs --timeout=120000 --exclude=-live --exclude=m79-feature-v2 --exclude=m710-fv2-emit --exclude=c4-fresh-install`，默认并行 ×4）。
- **新增 4 个套件**（全部真 import → 真构造 → 真调用 → 断言返回值/副作用）：
  - `tests/smoke/smoke-test-round2-residual-20261009.mjs` —— **13 PASS / 0 FAIL**（#321 四处默认 CAS + #325 别名队列键 + #320 drain 有界 fail-closed 信号）
  - `tests/smoke/smoke-test-issue322-team-outbox-flush.mjs` —— **47 PASS / 0 FAIL**
  - `tests/smoke/smoke-test-issue323-release-preflight.mjs` —— **41 PASS / 0 FAIL**
  - `tests/smoke/smoke-test-issue324-webhook-feedback-retry.mjs` —— **79 PASS / 0 FAIL**
- **变异反向验证**（回退修复 ⇒ 必红；还原 ⇒ 必绿，两次数值）：#321 append 回退 ⇒ 10/3；#321 三处普查回退 ⇒ 8/5；#325 退回词法键 ⇒ 11/2；#322 两处回退 ⇒ 各 34/3；#323 去掉拒绝分支 ⇒ 25/11；#324 去重标记回退 ⇒ 52/6、503 改回 200 ⇒ 52/6。
- **独立复算（Lead 亲自做，非子代理自述）**：#323 构造「源不完整 + 目标含哨兵文件」跑**非 dry-run** ⇒ 退出码 1、输出「未创建/未清空发布目标」，**哨兵文件与其内容逐字节保住**。
- **判据重钉 3 处（均属判据过期、非缺陷，按 2026-10-01 裁定改判据不回滚成果）**：`r26-cross-layer` E3 `93178A3940DE9796` → **`47701D38BD436B02`**（#319/#320 有意改 `lib/index.js`，按套件自身剥离表达式复算）；`smoke-test-m3b2` D13 由「按次数定位篡改点」改为「按**语义阶段**（rename 之后）定位」；`smoke-test-c310-gist-cas` 「无版本号 ⇒ 仍回 200」改为 **503 + `feedback_persistence_failed`**（#324 有意收紧语义，同块其余三条负路径断言语义未变）。

---

## [3.2.13] — 2026-10-08 · 并发一致性家族（九条）+ 发布自毁护栏 + 判据补钉

> **一条主线**：上游集中报告的 9 条缺陷（#304–#312）**同属一个家族** —— 根因是「**已报告成功的写，其实没落盘**」：调用方拿到成功回执，而内容或落在旧根、或已被人覆盖、或刚被删掉。另含一条**发布自毁护栏**（源目录位于发布目标内部时会先被清空）。九条**全部经源码逐条核实成立**，且**均非 3.2.12 引入**（更早的 `c1c3a1d` / `6d15322` / `3acab0f`），是长期缺口被集中报出。发布口径：npm/registry 由 3.2.12 → **3.2.13**。

### ★ 数据安全（P1）

- **维护删除会把「刚刚追加成功」的内容物理删掉（#304）**：`_withMemoryMutationPre` **只做迁移窗口 admission，既不排队也不取锁** ⇒ 在「已读到旧字节」与 `rm` 之间存在窗口，一次 `appendText` 可在其中成功落盘，而删除路径仍拿**读到的旧字节**算摘要、照样通过 ⇒ 把已追加成功的内容删掉，且调用方已收到成功回执（源 / 归档 / 笔记三处都查不到）。修复：maintain 的「读源 → 双摘要校验 → 删除」整段进入**跨进程物理路径文档锁**（新增 `_withDocumentLockPre`，`lib/index.js`），锁与写入器**同名同路径**（`<文档路径>.lock`）⇒ 追加只能发生在删除之前或之后，**插不进该窗口**。
- **跨进程并发追加会丢更新（#306）**：`_locks` 是**进程内** Map，跨进程无互斥；且 `append` 缺省不带 `expectedDigest` ⇒ 两个 Node 进程先读同一旧文件、各自提交，后写覆盖先写（报告者实测 A 的记录消失）。修复：把**整个读改写事务**（读 → 渲染 → 校验 → 原子替换 → 回读 → sidecar）包进**物理路径跨进程锁**（`_withDocLock`，复用既有 `lib/shared-state-lock.js`，不另起第三套锁语义）。获取失败 **fail closed**，绝不「拿不到锁就直接写」。
- **不同目录的并行写会互相污染别名基准（#311）**：队列按键**按文件**分离，而 alias guard 存成**单个实例字段** ⇒ A/B 两目录并行写时 B 的 guard 覆盖 A，A 拿自己的路径比 B 的目录 ⇒ **无任何别名改动却报 `MEMORY_PATH_ESCAPED`**；**对称面更危险** —— 基准被摘掉后，A 在「读盘/备份期间被改指」不再被拦。修复：guard 改用 **AsyncLocalStorage 按任务隔离**（`_rootGuardCtx.run`），并发任务彼此不可见，并随 async 传播到 `_commit → atomicReplace → beforeRename` 的嵌套 await。保留 getter/setter 兼容旧式显式赋值。
- **目录迁移不等待普通记忆写入（#305）**：迁移前只 drain `/note` 与白板**两条路由各自**的 flight；普通 `appendText`（memory_log / 沉淀 / 维护 / UI note）的 admission **不登记任何 flight** ⇒ 已受理的追加没人等、写落在**旧根**，调用方收到成功回执而活动新根没有该内容。修复：受理时刻**为每次写登记真实 mutation flight**（由 mutation 边界自动登记，调用方无需配合 ⇒ 不存在「忘了登记」的通道）+ 迁移前 **有界** drain（默认 5s，超时返回 `{settled:false}` 并记 diag —— 本仓既有教训：把通用 flight **无界**并入迁移 drain 会出现「互等不落地」）+ **提交边界复核持久配置根**（根变了 ⇒ 409 `SETTINGS_ROOT_CHANGED`，绝不给出「成功但内容在旧根」的回执）。
- **迁移失败仍缓存已处理（#312）**：`migrated.add(key)` 写在复制**之前** ⇒ 首次 `copyFileSync` 失败虽正确回退 `<name>-pre`，但**失败已被缓存**，第二次调用命中缓存直接返回**从未复制过任何文件**的新目录 ⇒ 同进程后续读不到历史数据。修复：**成功之后才记** `migrated`；失败路径不登记，允许重试，重试仍失败继续回退旧目录。
- **发布源位于发布目标内部时会先被清空删除（#309）**：`sameDir` 只做**字符串相等** ⇒ 显式配置 `DEV = REL/source` 时放行，而第 3 步「清空 REL」的循环会**先把源目录整个删掉**，随后复制因源不存在而失败（夹具实测 `marker.txt` 被删除、进程退出 1）。修复：判据升级为**真实物理路径 + 组件级包含关系** —— ①相等 ②`DEV` 在 `REL` 之内 ③`REL` 在 `DEV` 之内，三者任一即 **fail closed**；两侧都做 realpath（含 **junction/symlink** 解析，否则「REL 是指向 DEV 的 junction」会绕过相等判据），`REL` 尚不存在时以**最近存在祖先**为基准解析。
- **同目录多个出站队列实例互相覆盖（#307）**：`writeNowPre` 用**实例内 queue 整份替换磁盘**，无 read-modify-write 保护 ⇒ 两实例各自 load 空队列后分别入队，都返回 `ok:true`，重启只剩后者（原子 rename 只保证「读到的字节完整落盘」，**不防旧快照覆盖**）。修复：持**同步**共享锁 → **重读磁盘** → 按复合键合并 → 落盘 → 释放（`writeLockedPre`）；锁协议与 `lib/shared-state-lock.js` **同形**（同一 `<canonical>.lock` / `openSync(lock,'wx')` 认领 / 同主机+pid ESRCH 死主回收 / `Atomics.wait` 真睡眠）。**不复用该模块本体**的原因：它是 async-only，会让 `enqueue` 变 async、破坏本仓「**同步**入队（5ms 预算）」契约 —— 这一点在开发过程中被两个既有套件当场抓到。
- **入队落盘失败后重试被误报为成功（#308）**：首次 `enqueue` 落盘失败后仍保留 `queue`/`seen`；重试同条目时 dup 分支直接短路返回 `ok:true`、**不再写盘** ⇒ 磁盘仍缺失，重启恢复 0 条。修复：引入 `persisted` 状态跟踪 —— **成功才置位**，dup 短路加 `persisted === true` 前置，未持久则**重试写盘**（内容相同回 `dup:true`，变了回 `updated:true`）。落盘失败**不回滚内存**（回滚会把待重试条目挤掉，正是本缺陷的反面）。
- **并发群反馈用旧 Gist 快照互相覆写（#310）**：`gistAppend` 每次 GET 后 PATCH **整份**反馈文件、无并发协调 ⇒ 两个调用（两个云函数实例 / 冷启动期的并发请求）从同一空快照出发各自 PATCH，后写者把先写者的行**整行抹掉**。**单实例 Promise 队列治不了它**（实例间无共享内存，文件锁也落不到别人的容器里）。修复：协调交给**服务端版本号**（条件请求 CAS）—— PATCH 带 `If-Match: <ETag>`（缺失回退 `If-Unmodified-Since`）→ 遇 **412** 重读最新内容 → **重算** → 有界重试（5 次退避）→ 写完**回读确认**本行确实落地；重试耗尽**显式抛错，绝不盲写**（盲写即用旧快照覆盖别人的新行）。「读 → 追加 → 400 行截断 → 写」**整段**放进 CAS 的 mutate 闭包（412 后必须用新内容重算，否则只是把覆盖延后一轮）。

### ★ 内部机制（把惯例变成机制）

- **`enqueue` 的同步契约立成不可破坏项**：outbox 内部需要跨进程锁时，**不得**复用 async-only 的锁模块（会让 `enqueue` 返回 Promise，而调用方按同步值读 `.ok` ⇒ 静默变成 `undefined`，两个既有套件当场变红）。判据：真 import 后断言 `enqueue()` 返回值**不是 Promise**。
- **并发用例必须有延迟注入**：只靠概率撞交错会得到**假绿**（本轮实测：关掉跨进程锁后仍 2 条记录 —— 窗口太窄没撞上）。正确做法是在**被测进程内**给关键 IO 注入延迟，撑开「已读到旧内容、尚未提交」窗口，使变异**必红**。
- **跨进程锁的锁文件命名必须与既有写入器逐字一致**（`<文档路径>.lock`），否则「同名锁」其实不互斥。

### ★ 工程债（不影响用户可见行为）

- **`index.zip` 漂移锁**：`.github/cloud/qq-webhook/index.zip` 已按源重新打包并**回读校验逐字节一致**，并新增漂移锁（源改而未重打包即红）。
- **Windows ESM 动态导入**：`import(path.join(ROOT, …))` 报 `ERR_UNSUPPORTED_ESM_URL_SCHEME` ⇒ 一律用 `new URL(…, import.meta.url).href`（子进程 worker 生成的源码同理）。

### ★ 验证

- 全量回归 **PASS 324 / FAIL 0 / TIMEOUT 0**（默认并行 ×4，99.5 s）。
- 新增套件：`smoke-test-concurrency-durability-20261008.mjs`（**19/0**：#311 不同目录并行写、#306 **真两个 OS 进程**并发追加、#312 真故障注入（同名文件占位使迁移必失败）、#305 flight 登记 / 有界 drain / 提交边界复核 / 迁移窗口 409 语义未变）、`smoke-test-c307-308-team-outbox.mjs`（**42/0**，含跨模块互斥实证：真 `shared-state-lock` 持锁 ⇒ 本模块 `enqueue` 被挡 ≈200ms）、`smoke-test-c310-gist-cas.mjs`（**25/0**，本机起**真 HTTP 假 GitHub**（ETag / If-Match / 412 语义 + GET 侧 25ms 延迟固定交错），真 spawn 云函数本体并发两次签名请求 ⇒ 两行都在，且服务端**实测回了 1 次 412** ⇒ 证明是靠重读重试收敛而非碰巧没撞上）。
- **变异反向验证（必红 → 还原复绿，两次数值）**：#306 关锁 ⇒ `markers 2→1`、A 的记录消失（FAIL）；#311 guard 退回实例字段 ⇒ 10/2；#312 失败分支恢复 `migrated.add` ⇒ 10/2；#307 去掉重读合并 ⇒ 30/2；#308 dup 不看 `persisted` ⇒ 30/2；#310 PATCH 不带条件头 ⇒ 14/6；六者还原后分别复绿。
- **基线锁重钉**：`r26 E3` `3B746E839FC79413` → **`93178A3940DE9796`**（因 #304/#305 有意改动 `lib/index.js`；IX 归一化 LF 后实测 966,870 字符）；`iter5-skin` `5fa2dc97…` → **`c224996b…`**（**补钉 934bca0 / v3.2.12 的遗留漏钉**：该提交改了 `lib/client.js` 却未同步重钉）。另 `issue256-release-delivery` 两条钉旧 `sameDir` **源码形态**的守卫按 #309 意图改钉**包含关系**判据（判据过期非缺陷，按 2026-10-01 裁定重钉、不回滚成果）。
- **#310 的 ETag 支持已补证**：真实 GitHub API **只读**核验 —— `GET /gists` 返回 `ETag` 头，带 `If-None-Match` 的同请求实测回 **304** ⇒ 服务端确实执行条件请求语义。（未对真实 gist 做写入验证，以免污染线上数据；即便某路径退回「无版本号」，实现也是 **fail-loud 拒绝盲写**，不静默丢行。）
- ⚠️ **勘误**：3.2.12 的 CHANGELOG 与其应用内文案写「回归 321 套件全绿」，与当时实测（**320/1**，唯一红即 `iter5-skin` 的遗留漏钉）**不符**；本轮补钉后才真正成立。此前版本号文字未回改（前端入口受保护），此处如实记录。
## [3.2.12] — 2026-10-08 · 经典档浮层可用性 + 记忆页铺满 + 冒烟测试工程债

> **一条主线**：承接 3.2.11，本轮把「经典档（legacy/classic）」上因**缺令牌定义**而看不清的原生浮层修到可读、把两个浮层的**重叠**改成自动避让，并让会话页在记忆/看板标签下**铺满右侧**、隐去输入栏。另修两处工程债：**经典档兜底规矩**立成机制（注释+守卫+文档三处），以及**冒烟测试临时副本把系统盘写满**的根因。发布口径：npm/registry 由 3.2.11 → **3.2.12**。

### ★ 界面可用性（经典档 / legacy · classic）

- **「欢迎回来」卡片的「打开记忆」按钮看不清（P1）**：经典档下该按钮的 `background/color` 取 `--dsw-alias-brand-primary` 与 `--dsw-alias-fg-on-accent`，而这两个令牌**在冻结经典表里定义数 = 0** ⇒ 双双落到兜底、对比度仅 **3.71:1**（低于 WCAG AA 4.5:1），叠在浮层卡片上就是「看不清」。改为取**经典档自己已定义**的令牌：`background: var(--i5-blue, #2563EB)` + `color: var(--i5-surface, #FFFFFF)`（浅档 5.17:1 / 深档 7.78:1，两档均过 AA）。
- **兜底链指向别的皮肤体系**：一并清洗同类问题 —— 把兜底链里**非本档白名单**的令牌（`--dsw-alias-border-l1` / `--dsw-alias-bg-layer-2` / `--dsw-alias-brand-primary` / `--dsw-alias-fg-on-accent`）换成经典档自有令牌或字面量。判据由守卫断言拦截（见下）。
- **接续卡与「欢迎回来」卡重叠**：两者都固定在右下角、`z-index` 又相同 ⇒ 后挂载者压住前者。改为**上下错开**：接续卡恒在「欢迎回来」卡**上方**；两卡**同时存在**时由 `body:has(...)` 自动避让，不同时存在时各自回到原位（位置与原先**逐字节一致**）。给欢迎卡设高度上界（`max-height: calc(224px * var(--dam-scale, 1))`），避让位取「上界 + 28px」⇒ **不相交是证明而非估计**：欢迎卡顶边恒在 `[16, 16+MAX]`，接续卡底边恒在 `MAX+28`，**与视口高、文案长度、语言、深浅档全部无关**；超上界只出现卡内滚动条，上界性质仍成立。
- **记忆页 / 白板看板页未铺满**：会话页此前被底部输入栏挤占。改为：`kind=page` 的会话页**可见**期间给 `body` 打 `data-dam-fullpage` 标记（用 `IntersectionObserver` 按**真实可见性**置位/摘除，而非只在挂载时置位 —— 宿主可能保留非活动视图的 DOM），据此隐藏宿主发送栏并复位滚动区内边距。**切回「对话」标签页标记自动摘除，输入栏原样恢复**（零副作用）。

### ★ 内部机制（把惯例变成机制）

- **经典档兜底规矩立成三处硬约束**（2026-10-08 用户裁定）：①**禁止任何自定义属性「定义」**（`--x:` 形式）—— 经典档变量外泄会让**所有页面**被染上底色；②遇未定义令牌，兜底一律取**经典档自己的形态**（蓝底实心 + 白字，即 `var(--i5-blue, #2563EB)` + `var(--i5-surface, #FFFFFF)`）；③新浮层样式必须同时满足 ①②。落点：CSS 文件头**强制注释** + 回归套件**断言 A–E** + `docs/internal/FRONTEND-REDLINE-CLASSIC-FALLBACK.md`（含判据、违反案例与守卫脚本路径闭环）。
  ⚠️ 守据要点：原判据「无兜底才报错」**恒绿无效**（该文件 33 处 `var()` 全部带兜底）。真正病根是「有兜底，但兜底链指向**非本档白名单**令牌」⇒ 判据改为「**兜底链不得落到白名单外令牌**」（白名单运行时从冻结经典表解析，不写死以免过期），改后**当场抓出 3 处真实违规**。

### ★ 工程债（不影响用户可见行为）

- **冒烟测试临时副本写满系统盘（P1）**：`tests/smoke` 有 **112 个套件**用 `os.tmpdir() + mkdtempSync` 做**整树副本**，其中 **89 个只排除 `.git`/`node_modules`** ⇒ 连 `python/`（10.3 GB）与 `artifacts/`（2.2 GB）一起复制；而副本只在**正常路径**才 `rmSync`，断言失败或被强杀即**永久残留**（实测系统盘临时目录累积 **24,238 个**副本目录）。改为**运行器一处收口**（不动 112 个套件）：给子进程重定向 `TEMP`/`TMP` 到**运行专属目录**，该目录**必须放在仓库树之外**（放仓库内会让 Node 模块解析向上走到仓库 `node_modules`，破坏「隔离树里解析不到 peer」类套件的前提 —— 实测曾因此造成假红）；启动时清扫上次遗留（保留 10 分钟内的，避免误杀并发运行），**退出 / 未捕获异常 / 信号**三条路径一律整目录删除。效果：全量墙钟 **341.9s → 98.8s**，残留 **0**。
- **两处套件「环境耦合」纠正**：①`smoke-test-peer-probe` 把被测 `lib` 指向**真实仓库** ⇒ 只要本机装过 `@huggingface/transformers`，「无 extraDirs 应 miss」的断言就**必然失败**（断言退化为「依赖本机没装 peer」）⇒ 改为把 `lib` 复制到**一次性隔离树**（peer 不可达），断言与机器环境解耦；②`iter5-skin` 基线锁按判据过期重钉（见验证）。

### ★ 文档

- `docs/ARCHITECTURE.md` 登记**专业版架构总览图**（中文/英文）与生成脚本：图由 `tools/arch-overview-pro.py` **直接消费 `docs/architecture/system-map.json`**（21 组件 / 21 条依赖关系 / 3 处进程与维护边界，每节点固定上游提交的源码行号）生成 ⇒ 与源码同步、可复跑，且**不新增任何推断关系**。

### ★ 验证

- 全量回归 **PASS 321 / FAIL 0 / TIMEOUT 0**（串行复验 `--jobs=1`；并行 ×4 下曾各出现 1 例偶发红 —— `la4-291` / `issue207-processes`，两者**单独跑均全绿**，判定为并发竞争而非真缺陷）。
- 新增套件：`smoke-test-fullpage-composer`（9/0，真执行组件 + 受控可见性驱动 + 卸载清理）、`smoke-test-fullpage-negative`（5/0，4 组真变异必红、还原复绿）、`smoke-test-lb1-classic-fallback`（11/0）、`smoke-test-lb1-welcomeback-render`（9/0，真渲染 + 真 CSS 解析 + 对比度实算）、`smoke-test-lb2-overlay-avoidance`（14/0，几何不相交实算）、`smoke-test-lb1-negative`（19/0，6 组变异全红、还原复绿）。
- 基线锁重钉：`iter5-skin` `1c6763a7…` → **`5fa2dc97…`**（归因实验：还原 `HEAD` 产物后该套件 exit=0 全绿 ⇒ 判据过期而非真缺陷，按 2026-10-01 既有裁定重钉、不回滚成果）。
- `lib/client.js` 经生成器重建（`--check` = SYNC-OK），CRLF 守恒（18,841 行，裸 LF = 0），`node --check` 通过。
## [3.2.11] — 2026-10-08 · 上游开放报告第二轮修复 + 崩溃报告核查

> **一条主线**：承接 3.2.10 的上游核查，本轮把**剩余开放条目**里确认成立的全部修完（#259 / #261），并对一份用户提交的前端崩溃报告做了**只读调查**（结论：报告给出的因果链不成立，已逐条取证）。发布口径：npm/registry 由 3.2.10 → **3.2.11**。

### ★ 数据安全（P1）

- **迁移导出带出记忆根之外的文件（#259 / SEC-03）**：`migrateExport` 枚举文件时走**词法路径**（`path.join(q, en.name)` + `stat()` 跟随链接 + `readFile(abs)`），**全程无物理边界校验** ⇒ 记忆根内一个指向根外的符号链接，会把**根外文件内容**打进导出包（真 fixture 复现：根外机密出现在 `pack.files` 里）。改为复用 `lib/file-boundary.js` 的 `fileWithinRoots`：目录侧整棵子树校验、文件侧 `strict` 解析后**读取返回的物理路径**；越界条目**拒绝并计入 `skipped`**（不静默丢弃，导出面可提示用户）。用户级 `CALENDAR.md` 同口径收在用户根内。

### ★ 可观测性 / 定时任务（P1）

- **定时固化·维护·时段总结失败被静默吞掉，且当日标记阻止重试（#261 / OBS-02）**：三个定时任务（consolidate / maintain / **autoSummary**）都是「**先写当日完成标记、再派活**」，失败又被空 `catch` 吞掉 ⇒ 用户既看不到失败、又占住当日名额、当天不再重试。其中 `autoSummary` 连人工工具入口都没有（更彻底）。三条统一改为：**成功才写 Done** + **有界重试**（上限 3 次、最小间隔 60s，允许跨出计划分钟）+ **失败必留回执**（`diag` 记类型化错误码、不回显原始 message）+ 额度用尽写 Done 停试并留「GAVE UP + 人工入口」回执；`triggerAutoSummary` 的内部空 catch 改为上抛。新增只读投影 `debugInfo().associativeMemory.schedule`。
  ⚠️ 设计要点：触发窗口只有 1 分钟宽，**只加次数上限不加间隔等于没加**（3 次额度约 45s 烧光）⇒ 上限与间隔必须成对。

### ★ 文档

- README / USER-GUIDE / HANDBOOK / WHITEPAPER 同步到 3.2.10 版身份：去掉已废弃的 `(pre)` 线术语与 `*_pre` 源码名、补架构图链接；`tools/verify-docs.mjs` 相应放宽两处正则（锚定口径随文档措辞更新）。

### ★ 核查（只读，不随包发布）

- **用户提交的崩溃报告**（三槽位崩溃 + 后端高 CPU）逐条取证：**A（`#130` 组件 undefined / ESM-CJS 互操作）不成立**（v3.2.10 上 `h(X)` 首参标识符 **113/114 全部有定义**，真执行 factory 8/8 PASS，且该 bundle 只 require react / react-dom、本地 require 与 ESM import 均为 0）；**B 行号成立**（对 v3.2.10 精确）；**C `shell.overlay` 三次注入属实但为设计**（三个不同 id + order 5/6/7，宿主按条目独立错误边界，单条崩溃不连坐）；**D 500ms 轮询无实害**（React 同值 setState 短路，实测 20 次同值仅渲染 1 次）；**E deep-detect 无周期调用点**、worker 为独立子进程。报告最可能的误读起点：把源码里**注释记载的历史修复**（issue #145）当成了**现存缺陷**。交付：`docs/internal/INVESTIGATION-20261008-CRASH-REPORT.md`。

### ★ 验证

- 全量回归 **PASS 305 / FAIL 0 / TIMEOUT 0**（默认并行 ×4）。
- 新增守卫：`smoke-test-la2-259-export-boundary`（25）、`smoke-test-le-261-schedule-failure`（57），均「真执行产线 + 变异必红 + 还原复绿」；`r26 E3` 基线锁按套件自身表达式重钉至 `6BAF2F63C7517E17`。

## [3.2.10] — 2026-10-06 · 上游 25 条报告核查闭环 + 前端 V4-1 三项

> **一条主线**：对上游 20 条 open issue + 10 条 open PR 做了一次**全量只读核查**（25 项逐条裁决：成立 15 / 需采纳 PR 7 / 诉求合理 1 / 误报 1 / 组合特有 1），确认成立的全部修复入库；同时完成前端 V4-1 三项（#238 浮窗 / #223 侧栏入口 / #226 异常监听）。回归 **299 套件全绿**。

### ★ 数据安全（P1）

- **配置并发丢更新（#218）**：保存队列原为**实例级**，而配置写入共 8 处、其中 4 处绕过队列同步裸写 ⇒ 多进程场景实测 20 次丢 17 次。新增跨进程文件锁 `lib/config-lock.js`（wx 独占创建 + host/pid/ino 死锁回收 + AsyncLocalStorage 可重入），**8 处写点一次改全**。A/B 实证：裸写 20/20 丢 → 加锁 0/20 丢。
- **笔记压缩覆盖新记录（#225）**：compactAnchoredLayer 读快照后直接 replace，未传 expectedDigest ⇒ 等待折叠期间成功追加的记录被旧快照整体盖掉。改为写回时带摘要，冲突则重读重算重试一次，仍冲突明确失败绝不覆盖。
- **迁移回滚用空库覆盖原件（#231）**：rollbackBoth() 对损坏库 save 空壳 ⇒ 不可逆覆盖。改为：只回滚本次真改过的库；corrupt 库拒绝回滚并保留原件字节（如实返回 rollbackRefused）；回滚前额外留存原件。
- **技能写盘失败仍返回 ok（#227）**：根治在下一层——hub-io.js 的 save() 吞错，使上层失败侦测**恒为 0**。改为收集 failures[] 并据其判定，抽出受保护的单一写路径 writeLibGuarded（拒写 corrupt + dirty 集作回滚凭据）；procedure-store 9 处 void persist() 改收返回值。
- **团队作者索引首写覆盖（#232）**：字段契约错位（读侧返回 {ok,value}，调用点用 ?? 兜底）⇒ 载入 0 条、首写覆盖历史，每次启动命中。改为按 ok 门控（不加兜底，否则损坏分支的包装对象照样被当有效数据载入）。

### ★ 路径安全（P1，同根统一修）

- **同根判据**：一切「词法路径运算 vs 物理文件系统别名」之争。新增 `lib/file-boundary.js` 作为**唯一判据来源**（canonPath 最深存在祖先 realpath + 缺失后缀回拼 / pathKey / withinRoot 组件级 relative 四联 / fileWithinRoots 返回被校验过的物理路径），弃用 startsWith。
- **本地文件接口 junction 越界读（#228）**、**语料守卫相邻同前缀目录越界（#236）**、**皮肤名 .. 越界写（#229）**、**DSH_HOME 别名被 400 误拒（#233，批次 Z 回归）**、**同一物理目录别名被误判迁移（#222）** 五项一并修复。

### ★ 功能与正确性

- **defineTool 丢失 items（#216）**：产物级实测确认为 spec 键中唯一被丢的键（全仓仅 memory_note 声明过它）⇒ Gemini/Vertex 会话每轮 HTTP 400。补透传；同批修 armAutoContinue 缺 isSubAgentSession() 门禁。
- **Python 向导误报 ready（#235）**：verifyArtifact 能力完整但零调用点。:260 后接线（精确 size / sha256 回读 / JSON 解析），tokenizer 按件传 kind=json；sha256 为空时状态面如实标「仅校验 size」。初始化路径接入 verifyArtifactsOnDisk()。
- **自动导出技能用宿主 cwd 标项目（#234）**：两处 process.cwd() 改用会话项目；来源未知时不再拿 cwd 冒充。

### ★ 前端（V4-1）与注入

- **#238 浮窗消失**：梦幻皮肤把 [data-dam-panel] 误标 composer 并注入普通特异性 position:relative，压过无 !important 的 fixed ⇒ 浮窗被挤进文档流。浮窗加 inline position:fixed（同优先级压过外部普通规则）+ role=dialog/aria-label（命中 composer 候选排除条件，治本）。
- **#223 侧栏入口与承载面同源**：该按钮唯一行为是 toggle 左下角浮层，而浮层只在承载面含 bottom-left 时渲染 ⇒ 旧实现无条件注册，切「会话页」时按钮点了无反应（空按钮）。判据由 boardMode 更正为 panelPos；顺带去掉两处 label 里过期的 (pre)（pre 线术语已废弃）。
- **#226 异常监听**（⚠️ 行为契约变更）：监听具名化 + 卸载时 removeListener + 复位两个进程级 guard 标志。原实现匿名箭头无法注销，且 guard 恒真导致重装时连日志都不再记（幽灵监听）；run-smoke 按退出码判定 ⇒ 数十支套件假绿。
- **注入分级三修 + 门槛默认迁移**：完整版门槛出厂默认 3→10，并加一次性迁移（仅当配置恰为旧默认 3 时抬升，用户自设值不动，fail-soft、走配置锁）。
- **发布包缺陷**：tools/release.mjs 拷贝清单缺 smoke-impact.mjs ⇒ 发布包一跑 smoke 即 ERR_MODULE_NOT_FOUND。

### ★ 测试

- 新增 smoke-test-inj2-full-every-slims-migrate（13 断言：正/负/陷阱/幂等/fail-soft + 真磁盘副作用）、smoke-test-config-transactions 等；#216 附产物级反证测试（实测 spec 键全集）。
- 基线锁随批重钉并声明「守卫语义不变」：r26 E3 → 3B2B988A0E1FE2EB；iter5-skin → R79 26b00133…。

### ★ 流程

- 上游 30 条（20 issue + 10 PR）逐条回执；10 条 PR 做礼貌性合并（保留贡献者提交记录与署名，不引入其伴随 diff——实质修复已按 hunk 逐项拆取落地）。

---

## [3.2.9] — 2026-10-05 · 工作台符号链接路径归一（Android 修复）+ 新建熔断

> **一条主线**：社区用户真机报告（Android/DSH 移动壳）：工作台三重校验恒判 `cwd-mismatch`——`DSH_HOME` 环境变量给的是 `/data/user/0` 写法，而宿主把会话 `header.cwd` 与工作区登记归一成 realpath（`/data/data`），两者是符号链接别名、`path.resolve` 字面比较永不相等 ⇒ 工作台建不起来、9 类后台记忆任务静默停摆、且每次重试都新建一个「记忆中枢」会话（真机 16 个）。回归 **268 套件全绿**。

### ★ 修复

- **路径归一（四处比较点）**：新增 `_canonPath`（realpath 自身 → realpath 父目录+basename 兜底 → resolve 兜底），`_verifyWorkbench` 第①项 cwd 比较、工作区登记比较、`_workbenchCwd` 返回值与包含判定全部改走归一；`_workbenchCwd` 返回 realpath 形态，使 mkdir / 工作区登记 / workbench.json 落盘与宿主写入口径一致（治本）。macOS `/var→/private/var` 同类别名一并覆盖。
- **主流平台行为不变（硬约束）**：无符号链接时 `_canonPath` 为恒等映射（逐字节相等），新增 parity 套件以真实引擎方法逐断言对照新旧产出；win32 剥离旧版 libuv 可能返回的 `\\?\` 扩展前缀（裸 UNC 不误伤）。
- **同族缺陷顺带修复**：显式 `workbenchRoot` 写成另一种路径别名时，旧代码会判"逃出 dshHome"并**静默丢弃**配置退回默认——归一后包含判定按真实位置判定；Windows 8.3 短名与长名混用（TEMP/宿主两侧写法不一）同属此缺陷类，一并治愈。
- **新建熔断**：同一 (期号， 失败原因) 连续 3 次 verify-after-create 失败即停止新建、只回报原因码——任何未来不能自愈的失败都不会再无限堆「记忆中枢」会话；成功清零、换因重计、重启清零；未经同意绝不新建的既有不变式不受影响。

### ★ 测试

- 新增 `smoke-test-workbench-canon`（31 断言：主流 parity 逐字节对照 + junction 真实复现符号链接场景）与 `smoke-test-workbench-create-breaker`（16 断言行为级：同意门不误伤 / 3 败熔断 / 换因重计 / 成功清零）；workbench-gaps S1 守卫随源码演进同步；E3 宿主基线重钉 R76、iter5-skin 基线重钉 R77。

## [3.2.8] — 2026-10-04 · 社区审计 40+ 项全量闭环 + 生成器两条铁律 + 团队端到端接线

> **一条主线**：社区贡献者（Minervaowl7 等，AI 辅助）对本仓做了一次全量审计（39 项 issue + 4 条 PR），逐条核查后 36 项确认成立并全部修复入库；同时给前端生成器立了两条铁律（**R1 源产物一致才放行 / R2 失配即停机**），终结了 3.2.5→3.2.6 期间"生成器覆盖修复"的事故模式。回归 **266 套件全绿**。

### ★ 数据安全（审计批 P1）

- **共享日历**：`--:--` 无时间条目可解析（写读不对称曾致"写后即失"）；新增 `lib/calendar-lock.js` 跨进程文件锁，三个写 API 与导入合并改为"锁内读盘最新原文 → 单条修改 → 原子写回"（#182/F06/F31）。
- **事实撤销时序**：supersede 先过事实性闸门再撤销旧事实，拒绝路径不再误杀有效事实（#183/F07）。
- **纠正归因**：限同会话+同工作区，显式目标存在时跳过隐式归因——不再按"全局最近"误伤另一条记忆（#181/F05）。
- **折叠归档**：容量护栏清空前旧文整体先入归档，归档失败不覆盖主文件（#178/F01）。
- **配置保存**：原子写 + 失败回滚 + `_configSaveChain` 串行化；用户记忆迁移先 mkdir、失败不再切真源（R01/#205/F30）。
- **BOM 错位**：语料正文提取与校验面统一坐标系（#171）；**hub-io** 批末落盘失败如实记账（#172）。
- **原子写扫荡**：cont-seq 计数器 / 接续闩 / 归档账本三处裸写改原子写 + 按路径串行队列（#207）；PLAN 写入全程文件锁。

### ★ 修复（均带回归，commit 见对应 issue 回执）

- 接线/路由类：transfer-scope TDZ（#187）、存储管理路径字段（#188）、更新路由 this.readTextSafe（#198）、**团队端到端接线**（#174）、TeamOutbox 磁盘队列恢复（#185）、发布过滤误删 lib/assets|policies（#170）、Tier-0 锚点切分错位（#177）、语义索引并发重建串 corpus（#189）、Tier 复用 miv 域错位（#190）、expand 缺 PLAN/账本来源（#191）、stale-index 包仍投递（#192）、外部 JSONL 跨块丢失（#200）、反馈同步事件名（#204）、全局简报装配五缺口（#186）、日文七个函数键（#194）、Python 健康判定（#197）、新装 workbenchStatus null（#199）、GPU provider（#202）、sidecar 倒排重建（#203）、调试中心挂载自动 POST（#184）。
- 前端：normalizeGapRounds 作用域（#169）、皮肤家族切换即时生效（#196）、白板全文缓存（#195）、硬溢出接续/官方参数 preset 遮蔽（#193）。
- 测试假红/假绿：diagnostic-integrity 时间戳误报（#175）、三处夹具空转（#176）。

### ★ 新能力

- **共享 PLAN 版本保护**：memory_read(kind=plan) 返回 revision；memory_note(kind=plan) 支持整篇与单卡 CAS，冲突双方落 `handoff/conflicts/` 并给恢复指引，拒绝 LWW（#164）。
- **团队模式端到端可用**：配置按请求注入、pull 定时器、/team-control（暂停/两步确认重置游标）、前端四路由真数据与真回调。
- **Python 引擎卸载**：设置页"卸载并回收磁盘"（二次确认），README 记载手动命令；向导披露合计体积 ≈850MB（#211）。
- **wasm 本地化**：semantic-js-worker 固定本地 wasm 路径 + `localWasmPaths` 开关——离线/内网语义层不再退化词法（#207）。

### ★ 前端与生成器

- **生成器两条铁律**：`--check` 输出 SYNC-OK；约 25 处静默 replace 全部响亮化、orphanedLines 默认停机（--force 逃生门）；恢复幂等验收 + 新增 frozen 镜像守卫。
- 注入口径统一：README/设置面与代码默认 8000 对齐，并记录 3.2.6 收窄后的实际节奏（#211）。
- 死壳摘除（DamSkinV4 族约 440 行）与本地 debris 清扫。

### ★ 发布卫生

- npm 包移出 docs/（staging 实测 33MB，此前源侧 docs 约 177MB）；备份文件进 .gitignore；三个已入库杂物清除（#211）。

### ★ 内部

- 新增 14 个守卫套件（issue164/170/174/177 + audit-* + generator-idempotent + frozen-mirror 等），回归 266/0。
- 作业模式固化：编排者 + 串行子代理 + 亲自闸门 + 小回执（`docs/internal/REPAIR-ORCHESTRATION-SOP.md`）。

---

## [3.2.7] — 2026-10-01 · 发布卫生：修 issue #166（npm 包内含 7 份 client.js 调试残留，约 15 MB）

> **一条主线**：3.2.6 的 npm 包内混进 **7 份 `client.js` 调试残留**（`.GOOD-1533` / `.PRE-GEN-1556` / `.badcss` / `.curtest` / `.headtest` / `.pregen-1522` / `.scratch`），未压缩约 **14.97 MB** ⇒ 包体从 49.7 MB 涨到 **71.7 MB**、文件数 646 → 716。本版把它们从仓库删除，并把过滤口径从「枚举命名」升级为「结构性白名单」，杜绝同类再次发生。

### ★ 修复：发布包内的 7 份 client.js 调试残留（issue #166）

- **从 `main` 删除** 这 7 个文件（它们自 `e64271f` 之后以 `added` 身份进入主线）。
- **成因**：过滤规则一直靠**枚举命名**——`release.mjs` 用 `copyDirExcluding(lib, /bak/i)`，`package.json` 用 `!**/*.bak*` 与 `!lib/*.m8b*bak*`。而这 7 个命名**一个都不含 `bak`** ⇒ 三道闸门全部漏过（源侧照拷 → REL 提交进 main → npm 打包含入）。
- **新口径（结构性白名单）**：`lib/` 下只放行真源码扩展名（`.js / .mjs / .cjs / .json / .md / .txt / .css`），其余一律排除；并显式剔除「主名之后还有第二个点」的副本形态（`client.js.scratch`）。判据一句话可述，**不再需要维护命名清单**。
- **双保险**：①`release.mjs` 拷后按结构清理（并在构建日志里列出被排除的文件名与数量）；②`package.json` / `release.mjs` 的 `files` 同步加 `!lib/*.*.*`，npm 侧也不选。
- 实测：开发树 `lib/` 共 500 项 → 排除 **405** 个残留、保留 95 个真源码；issue 点名的 7 个 **7/7 全中**，真源码 **0 误伤**。

### 验证

- 全量回归：**PASS 251 / FAIL 0**。
- `release.mjs --dry-run` 七项闸门全过；staging 的 `lib/` 只剩 **1 份 `client.js`**，残留 **0**。
- 本版只改发布线与 `package.json` 的 `files` 声明，**不改任何运行时行为**；无需重启宿主即可生效（`lib/` 无运行时改动）。

## [3.2.6] — 2026-10-01 · #161 规则草稿身份（宿主 revision CAS + 前端草稿绑定）+ 接续开关默认开 + 精简模式入口收回

> **三条主线**：①上游 #161「规则草稿身份」完整移植（宿主侧 revision 版本身份 + requireRevision CAS，前端草稿绑定与在途请求去重）；②「读取外部记忆」开关**默认打开**（用户裁定：新装即生效，不必先翻设置）；③面板「轻量概览」入口收回（该视图样式只存在于变体块，经典/旧款档拿到的是冻结表、无对应规则 ⇒ 渲染出来零样式，先收回入口，待正式修法落地再放开）。

### ★ 新增：规则草稿身份（#161 · 宿主侧）

规则编辑从「改完就写」升级为**带版本身份的 CAS 写入**：

- **revision 版本身份**：每次规则读回都携带一个由「文件锁键 + 全文摘要」派生的 revision；面板/接口提交时回传该 revision，宿主比对一致才落盘。并发窗口里文件被别的进程改过 ⇒ 直接拒写并回 `preview-stale`，不再静默覆盖。
- **requireRevision 闸**：可选的强制 revison 校验位，调用方声明「必须是我看过的那一版」，缺省行为不变（向后兼容）。
- **rawDocStore 直读口**：规则正文的原文读取不再绕经解析层，避免「读到已归一化文本 → 回写把原格式抹平」。
- **migrationPreviewToken TOCTOU 闸**：迁移预览到确认落盘之间若文件已变，token 失效并拒写（此前是「预览 A 版、写 B 版」的静默竞态）。
- **`rules-list` / `rules-apply` 路由返回 revision**，前端据此建立草稿绑定。

### ★ 新增：规则草稿身份（#161 · 前端）

- **草稿绑定原条目**：草稿记录提交时的 `index` / `expect` / `revision`，落盘前逐项校验——列表刷新或别处改过之后，残留的点击回调不再把「别人的条目」改掉。
- **在途请求去重**：提交期间按钮进入 busy 态，重复点击不重复发请求。
- **取消草稿 = 回到权威快照**：取消后重新拉取列表，而不是在本地拼一份可能已经过期的状态。

### ★ 变更：读取外部记忆的开关默认打开

新装（或配置里没有该键）时 `globalBriefEnabled` 默认为 **true** —— 出厂即带全局动态简报，不需要先去设置页打开。已显式关过的用户不受影响（显式 false 仍是 false）。

### ★ 修复：面板「轻量概览」入口收回

该精简视图的样式类（`.i5-quick-*` / `.i5-native-quick`）只存在于**变体块**样式表；当前档位（经典 / 旧款）拿到的是冻结表，里面没有这些规则 ⇒ 面板**渲染出来却一条样式都没有**（普通视图用 `dam-*` 类，所以一直正常）。

本次**先收回入口**（按钮置为短路不渲染，视图代码与双态逻辑全部保留），待正式修法落地后一行放开。

### ★ 内部：测试与守卫

- 移除 7 个与上游逐字节相同的社区 UI 保护用例（其断言对象是社区侧实现，本仓不采用）。
- 全量回归：**PASS 249 / FAIL 0**（本轮起点 253 / 3，两条红均为哈希基线锁，随本版代码演进同步上移）。

### 验证

- 前端入口运行时守卫（真执行 `__ModuleLoader__.factory`）：17 / 0。
- 皮肤共享样式表矩阵：6 / 6（任何档位组合都不得产出空表）。
- 生成器守卫：16 / 0，且 `build-iter5-skin.mjs --check` = up to date（生成区与源一致）。
- 本版含宿主侧改动（`lib/index.js`），需**重启 dsh web** 后生效。

## [3.2.5] — 2026-09-30 · 接续工作区漂移三通道全修 + 接续标题时间戳 + 三项面板/规则修复

> **五条主线**：①一键/自动接续的新会话**工作区漂移**三通道全修（「A 区点接续、新会话建到 B 区」的完整根因链）；②接续新会话**标题加时间戳**（两条路径同款）；③规则条目删除「独占锚点卡删不掉」修复（#147）；④面板「统计」页恒 0 修复（#149，3.2.3 起即错）；⑤L0 标题漏剥 `[kind:*]` 修复（#148）。本版为 bug 修复版，升级后无需任何操作。

### ★ 修复：接续的新会话漂到别的工作区（「A 区点击接续，新会话在 B 区」）

三条静默通道全部关闭：

- **宿主侧静默顶替**：源会话的转写包找不到时，旧实现会**静默改用「最近活跃会话」**的转写包——工作目录/模型/对话记录整体换成别的会话，且因材料齐全连「工作区定位不到」的警告都不触发。现在显式传入源会话时只认它；找不到就诚实降级为无转写包形态，工作区仍走注册表反查。
- **刷新仪式等待期身份漂移**：源会话身份原本在刷新仪式（最长 90 秒+）结束**之后**才确认，而确认方式是「最近更新的会话」启发式——等待期间任何别的会话一活跃（例如另一个窗口里慢模型的流式输出）就会抢走身份，材料/工作区/模型全部跟错。现在**点击瞬间钉死**，之后不再重取；实在取不到也会显式提示，不再无声落全局。
- **材料彻底缺失时落全局**：转写包不存在时源会话 id 会退回全局「最近活跃会话」，同样修掉。

自动接续（宿主兜底路径）与一键接续共用取材链，同批受益。守卫含「暂存修复跑旧代码 7/9 断言红」的真阳性验证（旧实现下接续来源直接变成别的会话 id）。

### ★ 变更：接续出的新会话标题加时间戳

「接续 #12 · 项目名 · 09-30 14:05」（本地时区；一键接续与宿主自动接续两条路径同款）。侧栏里多个接续会话一眼区分创建时刻，也是「是否被自动接续偷偷建了会话」的第一判据。历史序号解析只认「接续 #N」前缀，旧数据兼容不受影响。

### ★ 修复：规则条目删除——独占锚点卡的条目删不掉（#147）

报 `memory-anchor-replace-failed:conflict:orphan-anchor@N`：删规则只删了正文行、留下空锚点卡，写盘校验按 orphan-anchor **fail closed 整篇拒写**——GUI 面板与 `memory_rules(op=remove)` 同时失效，只能手编文件绕过。现在删除在唯一写盘口按权威判据（parseAnchors）把空锚点卡连同锚点行一并剥掉，被剥的 memoryId 经 `removedAnchors` 透出（「一次写入事务＝一个 memoryId」契约不破）；与其它条目共用锚点卡的场景行为不变。

### ★ 修复：面板「统计」页三条通路恒为 0（#149，3.2.3 起即错）

宿主返回 `{ enabled, stats: snapshot() }`，channels/channelIds/since 嵌在 stats 一层之下；客户端直读顶层恒为 undefined ⇒ 全 0 + 空态文案（而 recall-stats.json 里明明有真实计数）。现在客户端先解包再读（兼容旧扁平形状），服务端形状不动。

### ★ 修复：L0 标题漏剥行内 [kind:*] 标记（#148）

memory_log 打的 `[kind:fact]` 属元数据，但 L0 标题抽取只剥时间戳不剥 kind ⇒ 每条带 kind 的日志以 `kind:fact · …` 形态进 Tier-0 常驻目录（每轮注入、不参与裁剪，等于用固定 prompt 预算长期展示插件自己的前缀）。现在标题与首句两处都复用 rules-layer 的权威正则剥净（不造第三份口径）；纯 kind 标题会跳过并下探取真实正文。

---

## [3.2.4] — 2026-09-30 · 插件图标与本地化元数据 + Python 档「真跑通」判据 + C2 增量嵌入

> **三条主线**：①插件图标与本地化元数据（纯打包/元数据改动）；②Python 高级引擎「静默失效」链路修复 + 运行时「真跑通」判据（判据=真反馈，不再拿文件存在性冒充就绪）；③C2 内置语义引擎增量嵌入（纯省 CPU，检索结果逐条一致）。本版含宿主侧改动，需**重启 dsh web** 后生效。

### ★ 新增：插件行图标

- **机制（宿主新接口）**：宿主新增插件元数据读取（`@deepseek-ai/dsh-app-boot` 的 `readPluginMeta` / `iconOf` / `dictionariesOf`）——插件在自己的 `package.json` 里声明 `icon`（相对包目录的路径），宿主读盘后转成 data URL 渲染到设置页的插件行。这就是其他插件陆续有图标的原因。
- **契约（宿主定的，已逐条对齐）**：必须**相对路径**（绝对路径 / `file:` / `data:` 一律拒绝）；仅 `.svg / .png / .jpg / .jpeg / .webp`；**≤ 256 KiB**；必须留在 package.json 所在目录内（realpath 校验，防 `..` 逃逸）。
- **本插件图标**：圆角菱形 + 中心微光（36×36 viewBox，与官方插件图标同规格；形状语言与「新款」皮肤的视觉同源），900 字节。

### ★ 新增：中英双语标题与描述

`locale/zh.json` + `locale/en.json` 提供 `meta.title` / `meta.description`，随界面语言切换：中文「主动联想记忆 / 未问先答：说话前就把相关记忆注入上下文；交接账本、白板与水位感知让上下文跨窗口续命」，英文 Proactive Recall。

### ★ 修复：Python 高级引擎「静默失效」整条链路（真机事故：连续 8 天 4126 次失败）

三层问题叠加，面板却始终显示「就绪」：

- **worker 脚本死链**：「去 pre」改名后（`worker_semantic_pre_v1.py` → `worker_semantic_v1.py`），配置里的旧路径成为死链 ⇒ spawn ENOENT 被 `unavailable` 这个合法降级码吞掉（与「用户没配 Python」无法区分）。
- **解释器配置丢失**：配置文件名迁移只做「逐键补齐」，救不了「键在但值已失效」；解释器回落到缺依赖的系统 Python。
- **判据过浅**：检测面板只查 `model_int8.onnx` 是否存在——文件在就报「就绪」，实际每次检索都在词法兜底。

修复：解释器与 worker 路径均有**探测链自愈**（配置值 → 用户位 venv → 开发树 venv → 系统 PATH，逐个实测依赖；严格形态判定，绝不覆盖合法自定义路径）。

### ★ 新增：Python 档「真跑通」判据（用户三原则：判据=真反馈 · 健壮降级 · 开发值识别）

- **判据升级**：解释器逐候选实测依赖（`import transformers/onnxruntime/numpy`），并起短命 worker 发 health 帧读回 **embedding 真实加载状态**——「有没有获得反馈、有没有跑通」才决定就绪，模型文件存在只算资产层。
- **三态面板**：`✓ 就绪（已实测启动）` / `⚠ 有文件但未能启动`（附具体报错）/ `✗ 未安装`；档位解析与面板**同源同判**（worker 反馈失败时档位诚实降为 C1，不再出现「面板 ⚠ 未能启动 vs 档位 C3」同屏矛盾）。
- **健壮降级**：探测链逐候选往下试、失败不中止，全失败也返回结构化结果；「一切就绪」绿灯需运行时真值放行。
- **开发值识别**：命中开发树路径（bench venv 等）时提示「检测到开发值，欢迎开发者」。
- **判据修正（真机取证）**：worker 的 `embedding.ready` = 非 stale 向量数 > 0，而 stale 是常态（等下一次 index_sync 重建）——健康 worker 也会 ready=false；改看 embedder 是否真加载成功（`enabled && !error`），向量新鲜度另列如实报告。

### ★ 新增：C2 内置语义引擎增量嵌入

语料变化时只重新计算**输入文本变了**的条目（按内容哈希复用向量池，与 l0-index 同源的两级复用）。同输入必得同向量，检索结果与全量重算**逐条一致**，纯省 CPU：实测追加一行日志时复用率 100%（0 条重算），全量重算约 0.9 秒 → 增量约 0–16 毫秒。设置页可关（`semanticEmbedIncremental`，默认开）。

### 打包与构建线（这才是图标真能生效的前提）

- `package.json`：补 `icon` 字段、`exports` 放行 `./locale/*.json`、`files` 白名单补 `icon.svg` 与 `locale`（npm 只打包白名单，漏了等于没做）。
- `tools/release.mjs`：补两处漏网 —— 文件复制清单（`icon.svg` / `locale`）与**发布包 package.json 模板**（该模板是重建而非拷贝，不补则发布包里仍无 `icon` 字段与 locale 出口）。
- `tests/smoke/smoke-test-plugin-icon.mjs`：新增 33 条契约锁，逐条复刻宿主判据（相对路径 / 格式白名单 / 体积上限 / 目录内 / base64 往返 / 词典文件名与字段 / files 与 exports 接线），防将来重构静默打破（宿主侧判据不符会抛错 ⇒ 图标直接消失）。
- 新增守卫：`smoke-test-depre-residue.mjs`（去 pre 残留六面扫描 + 死链自愈反例）、`smoke-test-embed-incremental.mjs`（增量等价性红线）、`smoke-test-py-runtime-probe.mjs`（真跑通判据 + 三态 + 开发值）。

---

## [3.2.3] — 2026-09-29 · sessions 检索兜底 + 写入门语种盲区修复 + 报错可诊断化

> **本版改动含宿主（`lib/index.js`）：需重启 dsh web 后生效**（只刷新页面不够）。

### ★ 修复：「记忆检索 (sessions)」整通道被历史会话毒死

- **现象**：检索历史会话时报 `session-search persistence observation failed: subagent/descriptor 5 uses unsupported descriptor version 2`，且该工作区**所有** sessions 检索全部失败。
- **根因（在宿主，非本插件）**：宿主会话索引器的 v0→v1 格式迁移器只接受 `subagent/descriptor` v3；早期版本（2026-08-19~23）写出的会话是 v2。任何一个这样的冷会话触发重索引失败，**整轮观测**就以 `SESSION_QUERY_PERSISTENCE_FAILED` 失败——一个毒会话毒死整个通道。本机实测 164 个 v0 会话中 39 个含 v2 描述符（形状与 v3 逐字段同构，仅版本常量旧）。
- **修法（插件侧兜底）**：`searchSessionHistory` 捕获宿主索引抛错后，改走插件内**词法兜底扫描**——自己多帧 zstd 解码会话日志（按 mtime 新→旧最多 80 个、单文件头 160 帧 / 4MB 预算、原始超 16MB 跳过，避开 Node 22 巨文件 zstd 崩溃红线），逐词计分排序返回命中；全程只读、不写盘、结果尾部如实标注兜底口径与覆盖范围。上游兼容性缺陷报告草稿见 `docs/internal/DSH-DESCRIPTOR-V2-REPORT.md`（待向宿主仓库提交）。

### ★ 修复：写入门「复读退化」判据的语种盲区

- **现象**：在中文正文里写「课程规定使用 AI 辅助须声明，AI 痕迹留档，AI 终稿提交，AI 原始稿留存」被拒，理由是「疑似复读退化」；`DOI`×4、`RQ`×4 同样被拦，同样的词在纯英文句里出现 4–5 次反而通过。
- **根因**：JS 的 `\w` 只等于 `[A-Za-z0-9_]`，汉字与全角标点全落 `[^\w]` ⇒ 旧判据把「中文正文里反复出现的英文缩写」与真复读（`Run. Run. Run. Run.`）判为形式同构。中文技术/学术写作缩写天然高频，英文用户几乎碰不到——语种相关的系统性误伤。
- **修法（两层判据）**：① 词间隔为**纯空白/标点**的重复 ⇒ 复读（原判据收窄）；② 同词重复 ≥4 次且相邻间隔**逐字相同** ⇒ 复读，无论间隔是标点还是汉字——`AI 的 AI 的 AI 的`、`AI 辅助须声明，AI 辅助须声明，…` 这类 verbatim 周期循环是朊病毒的真实形态，**照样拦**；③ 只有间隔含汉字且**各不相同**的正常行文放行。新判据的捕获集是旧判据的**子集**（构造性保证不漏真复读），并经全库 1342 个真实记忆文件实测零新增误报。

### ★ 改进：写入门拒绝文案可诊断化 + 判据前置明示

- 旧文案 6 个入口共用一句「请改写为客观陈述后重试」，对 6 种原因里的 5 种是无法收敛的方向（用户原文本来就是客观陈述），实测导致 ~12 次工具调用的连环盲试。现按原因分派并附**触发证据**：哪个词、重复几次、阈值多少、第几行；stutter 另显式声明「与内容是否客观无关」。
- 白板硬判据（至少 1 个 `## ` 顶层节且该节正文 ≥20 非空白字符）写进 `memory_note` 工具描述——约束在写入前可见，不再靠被拒一次学会；白板拒绝文案带节差值（「本次全文共 N 个 `## ` 节，均不达标」）。
- `memory_rules` 超长截断外显（`(内容超 2000 字上限,已截断)`）；规则列表的换行此前是字面 `\n` 文本，修为真换行。

### ★ 哈希值/编号写入防线：核实未动 + 加回归锁

外部画像 JSON（哈希在 `"uid":` 字段）、正文内嵌锚点字符串、整行合法锚点三类形态固化为冒烟锁——外部画像仍拦、内嵌锚点改写为解析器不可见的豁免形式、合法锚点原样保留。另如实记录：base64 线的 200 字符行阈值系既有设计，本轮未动。

### 其他

- 开发树入库：新款皮肤源码（`skins/iter5/`）与其再生成器（`tools/build-iter5-skin.mjs`）、前端线施工与验证工具（`tools/b12-*` 等）、团队协作线后端批次（outbox/sync/merge/identity/board/inject/derived/attribution/pull 全链）、皮肤对比动画与截图（`docs/skin-figures/`）。

---

## [3.2.2] — 2026-09-29 · 新版 UI 接入 + 去 pre 收官 + CI 门禁转绿 + 子代理 provider 修复

> **本版把 3.2.1 的内容一并带上**（见下方 **[3.2.1]** 小节）。
> 另合入两条**原计划随 3.2.2 发布、但 3.2.2 从未发布**的修复 —— 子代理「跨 provider 选模型」必失败、DSH 0.1.7 设置迁移后的两处静默降级（见下）。
> **本版改动含宿主（`lib/index.js`）：需重启 dsh web 后生效**（只刷新页面不够）。

### ★ 新增：新款前端（皮肤系统）接入 —— 由社区作者 [@Minervaowl7](https://github.com/Minervaowl7) 负责

- **内容**：参考图风格记忆工作台 —— **九页主导航**（工作台 / 记忆库 / 接续 / 日程 / 技能 / 唤起回顾 / 工作区关系 / 存储与维护 / 设置）、列表与详情分栏、**四组设置分区**（引擎 / 记忆 / 外观与目录 / 行为与维护，带**未保存脏标记**与「取消修改」）、**专注查看**（全屏工作台，Escape 返回）、**深色适配**、**窄屏（390px）布局**。
- **入口**：记忆面板头部的皮肤切换按钮（经典 ⇄ **新款**），或设置页「皮肤选择中心」。经典皮肤**逐字节零改动**，随时可切回。
- **署名**：皮肤选择中心的卡片与悬停提示均标明负责人（鼠标移到「新款」卡片上即见）。
- **实现方式（这是皮肤体系的基础）**：不是改 CSS，而是用**生成器**（`tools/build-iter5-skin.mjs`）把 `skins/iter5/` 的手写源码嵌入 `lib/client.js` 的受控区间，并**从经典组件派生**新皮肤版本（`SettingsPage`→`Iter5Settings` 等）。生成器的每个变换点要求**唯一匹配**——上游结构变了就明确报错，而不是悄悄生成错界面。后来者可在 `skins/iter5/` 之上继续换装。
- **诚实数据纪律**（随皮肤一并采用）：统计只来自宿主数据；文件数标「文件」，不冒充记忆条目数；水位环不冒充健康评分；缺字段显示「—」；启发式关联明确标注。

### ★ 新增：新款皮肤的主题跟随与动效（本仓在作者皮肤之上的补做）

- **主题读取修复（真因）**：皮肤原先「不跟系统、只跟到一次」。挖出宿主自己的主题实现（`@deepseek-ai/dsh-client-ui-layout` 的 `ThemePresenter`，逐字核对编译产物）后确认：宿主只往**三处**写主题 —— `html` 的 `style.colorScheme`、`html[data-ds-theme-source]`、`body[data-ds-dark-theme]`；而皮肤的观察器盯的是 `html` 的 `class` / `data-theme` / `data-dsh-theme` —— **宿主一条都不写** ⇒ 观察器永不触发，主题在挂载那一刻读一次就**冻结**（真机表象：切系统主题没反应、且停在启动瞬间那一档）。现按宿主权威判据重排优先级（body 属性 → colorScheme → theme-source → 历史标记 → 系统偏好），并把观察面改到 **html + body 两个节点**、`style` 属性进 filter，另直接监听 `prefers-color-scheme`（`data-ds-theme-source` 为 `system` 时按系统解析）。
- **恢复三态开关**：合并作者版本时，本仓原有的「跟随系统 / 亮色 / 暗色」开关被覆盖丢失，只剩被动跟随、**用户看不到也改不了档位**。现恢复到工作台顶栏（默认「跟随系统」）。三态只覆盖传给 `data-deep` 的布尔值，配色仍 100% 由 `[data-deep=true]` 驱动 —— 不新增任何配色分支。
- **动效**：皮肤此前**一条动效都没有** —— 作者留了一条 `[data-iter5] .i5-card,.i5-stat{animation:none}`，本意是挡经典动效渗入皮肤内嵌的经典分区，却把**皮肤自己的**卡片一并封死。改为按经典属性选择器（`[data-dam-card]` 等）收口，只封经典、不封皮肤；在此之上按「出现频次 → 目的」逐条定档补动效：换页与内容块错峰入场（220ms / 40ms 步进）、按钮按下反馈（0.97 / 120ms，此前完全没有按下态）、悬停换色（160ms，**不做位移型悬停**，列表不会看起来在抖）、弹窗与移动端抽屉（340ms，抽屉走 iOS 曲线）、水位环与未保存点（只补间一次，不引循环动画）。刻度全部落成命名 token，不写字面量。
- **`prefers-reduced-motion` 由「全部清零」改为「减弱而非清零」**：去掉位移与缩放（前庭敏感者会致晕），**保留**换色过渡（有助理解状态变化）。
- **覆盖层归属**：宿主自己渲染的轻面板与首次向导**不在**皮肤主题开关范围内，它们继续跟随宿主主题并使用自带玻璃样式（上一轮已验证不可强改：强改会导致面板内文字失效）。
- **一处需要说明的取舍**：皮肤带位移的入场返工过一次 —— 第一版让页头与内容包装都做位移，而它们的子块也位移，两层叠加起点位移约 14px，观感发飘；现在位移只由内容块那一层承担。

### ★ 修复：欢迎向导「重看即崩」（React #310）

- **现象**：**重新打开**欢迎向导（设置里点「重看引导」）会崩溃。
- **根因**：向导首屏写作 `tourStep === 0 ? h(SkinHero, { deep: useDeepTheme() }) : null` —— **hook 写在了三元表达式里**，只有首屏才执行 ⇒ 翻到第 2 步时 hook 数量变化 ⇒ React #310（"rendered more hooks than expected"）。宿主在 slot 边界接住，其余 UI 不受影响。
- **修复**：把该 hook 提到无条件调用区。与社区作者在 PR #146 中的修法一致（同一处缺陷）。
- **附带**：新增守卫 **K5**（三元/逻辑表达式里的 hook 调用），带**双向自证**——真实缺陷形态会被拦、合法写法不误报。

### ★ 修复：issue #145 —— 启动时 `shell.overlay` 槽位条目崩溃（React #300）

- **现象**：报告者（[@JIE42393](https://github.com/JIE42393)）观测到每次启动都有一个 `shell.overlay` 槽位条目崩溃（`Minified React error #300`），日志只报槽位、不报注册 id。
- **根因**：`GreetingCard`（由 `MemoryPanel` 的概览页渲染）把 `if (!g) return null` 放在 4 个 hook **之前**。调用方状态初值为 `null`（等接口回填）⇒ **首渲染走早退（0 个 hook）、数据到达后二次渲染执行 4 个 hook** ⇒ hook 数量变化 ⇒ #300。
- **修复**：hook 全部提到早退之前（早退只决定"渲染什么"，不改变 hook 序列）。
- **附带**：新增守卫 **K4**（组件级早退之后不得再有 hook 调用），已用注入旧 bug 的方式反向验证有效。

### ★ 修复：接续与会话「搭线」+ 新会话工具集不对（用户报障）

- **现象**：①自动接续后**发件人仍在给旧会话发消息**，导致旧会话被反复激活、再次撞水位、再次接续（无休止接续）；②接续出的**新会话没有正确的工具权限**。
- **根因**：①宿主兜底接续只在插件内部落闩，**旧会话及其发件人不知道"我已接续走了"**，而浏览器路径有 `sessions.open(newId)` 切换 UI、宿主路径没有这一步；②`foldSessionLogEvents` 只读会话头部的 `agentPreset`（是初始值），而用户真实选择只存在于 `agent-preset/selected` 事件里（实证：header=`ptc`、事件=`liangshen`，接续出的新会话 0 次工具调用，父会话 391 次）。
- **修复**：①宿主补两半——接续后向旧会话投一条队列通知（告知后继在哪）+ 前端在轮询到接续成功时把 UI 切过去（**作用域收窄为"正看着旧会话"的窗口**，不打扰其他标签页）；②`agent-preset/selected` 事件覆盖头部值。

### ★ 修复：「工作目录不正确」（用户报障，**自 2.2.1 起即错**）

- **现象**：多工作区时，接续材料（白板 / 账本 / 转写包）会串到**别的工作区**。
- **根因**：`buildContinueCarry` / `buildPrevSessionPack` 用 `resolvePaths(undefined)` 解析路径 —— 无会话身份 ⇒ 落到"插件当前工作区"而非"源会话的工作区"。真机实证：某会话的转写包落进了另一个工作区的记忆桶，而**包内自己写着的工作区路径与落盘位置自相矛盾**。
- **修复**：两处改用 `resolvePathsForSession`（按源会话解析；活会话走 `header.cwd`，冷会话走 registry / 持久化头反查，全失才回退全局）。旧客户端不传 `fromSessionId` 时行为与改前完全一致。
- **附带**：新增跨工作区回归 H10，并做反向验证（把修复 stash 掉，旧代码确实被抓出 4 处失败）。

### ★ 修复：宿主兜底接续补 create 三级回退

- 工作区被删 / registry 过期时，`workspaceId` 会失效，而宿主路径的 `create` 一抛就**整单失败**（无人值守场景无人可救）。现补同款三级回退（`workspaceId` → `cwd` → 裸 `agentPreset`），与浏览器路径一致。

### ★ 内部重构：源码树去 pre 收官（发布退化为**纯拷贝**）

- **背景**：早期为避免发布版装不上、方便调试，源码树里保留了 `*_pre_*` 命名的文件，由发布线改名后发布。**该需求已消失**。
- **发现的问题**：发布线的"改名"与"改引用"两半**不同步** —— 文件被改名成裸名，而代码里 **20 处引用仍指向不存在的 `*_pre_*` 文件**。后果：**已发布的 3.2.1 包内**，Python sidecar 默认路径是死链（`spawn ENOENT` → 静默降级为不可用），且 JS 语义臂的策略文件两条候选路径全落空（异常被 catch 吞掉 ⇒ **静默拿不到策略**）。本机因手填了 worker 路径 + 开发树软链而"看起来正常"，其他用户则会遇到静默降级。
- **处理**：以**已发布包为地面真值**验证转换规则（四个 python 文件按规则改名后与发布包**逐字节一致**），据此把 pre 内容固化为裸名；删除 pre 文件与策略工件；**重算策略 `configHash`**（`policyVersion` 参与哈希，改名不重算会被 Python 侧 fail-closed 拒绝加载）；清除全部引用（lib / python / tests）。
- **发布线**：删除改名逻辑，换成**哨兵**——将来若 pre 文件意外回流，构建时直接报错而不是悄悄改名。
- **刻意保留**：`bge-m3-onnx-int8-pre-v1` 这个 provider 标识 **不改** —— 它与已落盘的用户配置严格等值比较，改了会让老用户被判"模型未就绪"。

### ★ 修复：CI 全量门禁转绿（Linux 专属红，三类根因）

此前 GitHub Actions 上 30 个套件红（本机全绿），根因有三类，**全部与平台耦合有关，非真实功能缺陷**：

- **硬编码 Windows 路径**（`D:/dsh-auto-memory/...`）：在 ubuntu runner 上必然 `MODULE_NOT_FOUND` / `ENOENT`。→ 改为相对 `import.meta.url` 解析。
- **CRLF 平台断言**：13 处断言写作「必须是纯 CRLF」，但**索引里存的是 LF** —— 本机因 `core.autocrlf=true` 检出为 CRLF 所以通过，Linux 检出即 LF 所以必红。→ 改为**平台无关的不变量**「文件不得混合行尾」（有 CRLF 时裸 LF 必须为 0；全 LF 合法），守的语义不变。
- **缺失的脚本文件**：`tools/lib/appearance-scan.mjs` 此前从未入库（白皮书验收纪律第 1 步引用它），第三方照做即失败。→ 纳入版本控制；`tools/release.mjs` 补拷 `tools/lib/`（此前发布树里从来没有它）。

### ★ 修复：子代理「跨 provider 选模型」必然失败（UNKNOWN_MODEL）

- **现象**：在设置里把「子代理模型」选成**与当前会话不同 provider** 的模型（例如会话 provider 是 A，子代理模型属于 provider B），任何触发子代理的功能（**自动沉淀 / 时段总结 / 提炼**）都会失败，报 `pi-ai provider "..." has no configured model "..."`，并触发 **30 分钟熔断**。
- **根因**：下发给子代理的 `agentOptions` 只带 `model` 与 `reasoningEffort`，**从不带 `provider`** ⇒ 宿主用**父会话的 provider** 去找这个模型，而该 provider 的模型目录里没有它。另有一处历史代码把「LLM provider 名」与「子代理实现名」（如 `spawn`）混在同一判断里，导致配置的 provider 从未生效。
- **修复**：`agentOptions` 补上 `provider`；移除上述命名空间混用的判断（子代理实现名仍按原逻辑选择）。
- **验证**：从源码抽函数体实跑 **10 项断言全过** —— 跨 provider 场景现正确下发 `{provider, model}`；只配 model 时不下发 provider（不误改路由默认）。**用户报告者（issue #144）的触发场景修复**。

### ★ 修复：DSH 0.1.7 设置迁移后两处功能静默降级

- **现象**：在 DSH 0.1.7（设置已从 `settings.yaml` 迁到 `profiles/<profile>/cordis.patch.yml`，旧文件改名为 `settings.yaml.imported`）上 —— ① 子代理的 UNKNOWN_MODEL **自保回退失效**（回退等于不存在）；② **上下文水位**感知解析不到模型窗口，回退保守值 **131072**，对 1M 上下文的模型会**过早**触发水位提醒与骨架账本。
- **根因**：插件两处仍按老路径 `<dshHome>/settings.yaml` 读设置，读失败被 catch 静默吞掉。
- **修复**：新增「**活设置文件定位器**」—— `profiles/<活跃 profile>/cordis.patch.yml` 优先（环境变量 `DSH_PROFILE` > profiles 下最近修改者），老 `settings.yaml` 兜底（未迁移环境完全兼容）；解析器同时兼容老的 block 格式与新文件里的列表项格式。
- **验证**：真实 profile 解析出正确的 provider/model；新老两种格式回归全过。**同一份用户报告的另一项**。

### ★ 文档

- **`docs/SKIN-GUIDE.md`（皮肤白皮书）以 PR #146 的实现方式为准重写**：明确标注旧描述的"运行时挂载外部皮肤目录"**从未实装**；新增生成器机制的完整说明、端点对照表扩充至 **55 个全量端点**（标注哪些是"用户看不到的读数"）、屏分发结构、请求身份守卫（防"切了工作区被旧响应覆盖"）、验收纪律（含 CI 基线核对），并附 **7 张真机截图**。
- **贡献者署名**：`docs/CONTRIBUTORS.html` 与两份 README 增加 [@Minervaowl7](https://github.com/Minervaowl7) 的「**负责新款前端（皮肤系统）的完整开发**」条目；署名顺序按其身份调整（人类作者在 AI 工具之前）；新增 **DeepSeek Harness** 条目，说明本项目多数功能是**在 Harness 里与 DeepSeek V4 一起自进化出来的**——是「Harness 自我迭代、自我开发」的实例。
- **发版流程改为对话内亲自执行**：`docs/internal/RELEASE-PROCESS.md` 与 `docs/prompts/*-AGENT.md` 删除「派发执行子代理」的操作要求（实践表明子代理会引入读不到上下文、误判现状等额外风险，而发版是单向门）。

### 验证

- 全量回归 **228 套件 PASS / 0 FAIL**（含新增守卫 K4 / K5 / F1–F5 / H10，以及本轮新增的皮肤主题 / 动效守卫）。
- **主题判据 14 例回放**（独立探针，不共用套件垫片）：宿主三种标记各自的优先级、`data-ds-theme-source=system` 按系统解析、标记全缺回落系统、旧宿主标记、无 `document` 等边界逐条通过。
- **观察面覆盖宿主三处写入**（负向自证：把 filter 改窄即变红）—— 这条守的正是本次的真因，防止将来有人又把观察面改窄而无人自知。
- **动效红线四条负向自证**：入场改成 `scale(0)`、加 `transition: all`、摘掉按下反馈、断掉档位回显 —— 四条判据均当场变红后恢复。
- **主题按钮真渲染**：从工作台根节点实取 `data-i5-theme` / `data-deep`，确认档位写在 DOM 上（用户「看不到档位」的正面判据）。
- **皮肤测试的断言形态更换（需说明）**：原先用「剥离生成区后整个文件的 sha256 等于基线」守「经典档不被皮肤污染」。该判据对**任何**正当改动都会变红、每轮都要重算基线，而它想守的红线其实很具体。现改成直接断言不变量：生成区存在、皮肤标识不得出现在生成区之外、三条必需接缝各命中一次、皮肤渲染与样式注入仍受 `damSkinActive()` 约束、向导 hook 不得回到三元表达式里。顺带修掉旧写法的一处缺陷：`replace` 未命中会**静默放过**，现在改为显式断言。
- **CI 等价环境实测**：用 `git archive` 导出纯 LF 副本（等同 runner 检出态）跑此前必红的 6 个套件 → 全过。
- **去 pre 端到端**：用构建产物的真实 `lib` 加载真实 Python worker → `health` 往返成功；semantic worker 启动正常；策略加载 `LOADER_OK` 且三个版本号均为裸名、`configHash` 自洽。
- dry-run 构建显示 **`pre→正式 替换: 0 处`**（发布已是纯拷贝）。

---

## [3.2.1] — 2026-09-28 · 日文界面支持 + 修「一键接续落到别的工作区」（本版内容 = 3.2.0 全部内容 + 下列两项）

> **本版是 3.2.0 的增量版**：功能内容与 **3.2.0 完全一致**（逐字沿用，见下方 **[3.2.0]** 小节），另加**日文界面支持**与**一个接续缺陷修复**。
> 因此本版**不需要重复阅读 3.2.0 的说明**。
> **本版改动同时含宿主（`lib/index.js`）与前端：需重启 dsh web 后生效**（只刷新页面不够）。

### ★ 本版修复：「一键接续」把新会话建到别的工作区

- **现象**：**自动接续**（水位到点）正常，但**手动点「一键接续」**时，新会话会被建到**别的工作区**去。
- **根因（两处耦合）**：
  1. 宿主取「刷新仪式的目标会话」时，会回退到**跨所有工作区**扫盘取「全局最近活跃会话」，而那个回退**只返回会话 id、不带工作区** ⇒ 可能指到别的工作区的会话。
  2. 前端拿到该 id 后**无条件采信**，并把它排在**自己准确的会话 id 之前** ⇒ 新会话的工作区按它解析。
  - 这解释了「自动正常、手动作坏」：自动接续走宿主内部路径，源会话就是刚跑完的那一个，不经过这条取值链。
- **修复**：刷新仪式改为**带上自己的会话 id** 取数；取回后**严格校核**（与本次会话不一致就不采信）；**优先级翻转**为「自己的会话 id 优先」；宿主在拿不到会话 id 时**不再跨工作区猜**，而是如实返回空、由前端明确提示。

### ★ 本版新增：日文界面（日本語）

- **界面语言增加「日本語」**：设置页「语言」下拉在「跟随系统 / 中文 / English」之外新增 **日本語**；选「跟随系统」时，系统语言为日文（如 `ja-JP`）会自动切到日文。
- **覆盖范围**：记忆面板、设置页、时间线、看板、团队页、皮肤中心等**全部界面文案** —— 覆盖 **602 条内联文案 + 583 条词典条目**。
- **按需回落，不会出现空白**：某条日文若缺失，会**自动回落到英文**，再回落中文 —— 不会显示成键名或空白。
- **★ 架构（为后续语言铺路）**：界面文案改为**字典查表式** —— `L(中文, English)` 两参调用，第三语言在词典里按**中文原串**查表。⇒ **以后新增一门语言只需加一份词典，不需要改动任何调用点**；后续语言会按同一方式接入。
- **刻意不译的部分**：**模型侧提示词模板**保持中文原样（它们面向模型而非用户，改动会改变模型行为）。
- **中文 / English 行为不变**：既有两种语言的显示与默认值一字未动。

### 本版其余内容

与 **[3.2.0]** 小节**完全一致、逐字沿用**（皮肤选择中心与皮肤库 / 团队协作线 / 归档删除自持 / 工作台轮换门 / 归档保护面 / 白板看板读感 / CI 门禁），此处不再抄写一遍。

---
## [3.2.0] — 2026-09-28 · 皮肤选择中心与皮肤库 + 团队协作线 + 归档删除自持 + 工作台轮换门

> **本版必须重启 dsh web 才生效** —— 改动集中在宿主加载期代码（心跳巡检）与前端设置页。
> **默认行为已按用户口径设定：子代理工作完成后「保留」→ 每 2 天自动归档 → 归档后 7 天自动删除。**
> 升级后无需任何手动操作；如需调整，去 **设置页 → 自动维护（auto）分区底部**。

### 破坏性变更 / 一次性副作用（升级前请读）

**① 轮换周期口径由「两周 / 一个月」改为「天数」，默认 2 天**

- 设置页原「工作台轮换周期」**下拉（两周 / 一个月）**已替换为 **「工作台轮换周期（天）」数字输入框**，默认 **2**，区间 1–3650。
- 配置键随之变更：`workbenchPeriod: 'biweekly' | 'monthly'` → **`workbenchPeriodDays: number`**。旧键不再读取（不影响任何其他配置项）。
- 期号算法：`'W' + floor(weeks / 2)` → **`'B' + floor(days / periodDays)`**，基准沿用 `Date.UTC(1970, 0, 5)`。前缀由 `W` 换成 `B`，**新旧期号不会撞号**。
- **★一次性副作用（重要）**：升级并重启后，期号立即变化 ⇒ **马上触发一次工作台轮换**，你会看到「记忆中枢」多出一个会话。这是**预期行为**，不是故障。
- **为什么改**：旧工作台会话要被自动归档，前提是它「不再有子代理挂上去 ⇒ 最后活动时间不再刷新」；而挂在工作台下的子代理会持续刷新它。轮换周期越长，这条「轮换 → 静默 → 归档 → 删除」的链条被拖得越久。**2 天一期让整条链按设计节奏走** —— 与本版引入的「2 天归档 / 7 天删除」配套。
- **可调**：周期设得比归档阈值大很多，会让旧工作台会话长期滞留；想更快回收可设为 1。

**② 修复新手引导里的一个「假开关」**

- 引导第 4 步曾把「工作台轮换周期」显示成一个**开关**。它是字符串型配置（周期天数），而该控件的判据是「值是否非空」⇒ **永远显示为「开」**，点击还会把布尔值写进配置、覆盖真实值。**本版已把该控件从引导中移除**（周期改由设置页数字输入框承载）。
- **同型问题尚未处置**：「工作台工作区」（目录路径，同样字符串键）仍是引导里的开关，行为同样不正确 —— 见文末「已知遗留」。

### 新功能

**① 归档与删除改为本插件自持，不再依赖外部插件**

此前「归档 / 删除」被当作外挂插件（`@linxin666/dsh-session-archive`）的职责。但**客户机器不一定装那个插件**，所以这次把能力搬进本插件：

- 新增模块 `lib/session-archive.js`（零依赖纯逻辑，24 项导出），归档候选筛选、家族闭包、删除计划、路径闸、`node:sqlite` 会话库与 projcache 标题读取全部自持。
- 移植自 `@linxin666/dsh-session-archive` v0.4.1（**Apache-2.0**），已在模块头保留版权与许可声明，并按要求**显著标注「已修改」**。
- `dsh-session-archive` 降级为**可选并存** —— 装了不冲突，本插件不再依赖它。

**② 设置页新增 5 个控件（本插件设置页，非外部插件）**

位于既有「自动维护」分区末尾，纯追加，不影响任何既有控件：

| 控件 | 默认 | 说明 |
|---|---|---|
| `sessionArchiveEnabled` | 开 | 总开关 |
| `autoArchiveEnabled` | 开 | 自动归档 |
| `autoArchiveDays` | **2 天** | 多久没活动即归档 |
| `autoDeleteEnabled` | 开 | 自动删除 |
| `autoDeleteDays` | **7 天** | 归档后再过多久删除 |

天数校验区间 1–3650；巡检间隔下限 15 分钟（默认 60 分钟，跟随既有心跳节流）。

**③ 生命周期口径（用户拍板）**

子代理工作完成 → **保留** → 每 **2 天**自动归档 → 归档后 **7 天**自动删除。**归档不是删除**：归档后的会话仍可被官方 UI 的「显示已归档」找回。

### 皮肤层与皮肤选择中心（新）

- 设置页「皮肤素材」升格为**皮肤选择中心**：正式版（经典）/ 开发版（v4）/ 用户安装皮肤三源切换，并可**从 GitHub 皮肤库列出与安装**皮肤（默认仓库 `Aik358/dsh-auto-memory`）。
- 新增 `lib/skin-center.js`（纯逻辑，可单测）：三层主题（**团队 > 用户 > 内置**）解析与合成、token 白名单、`schemaVersion` 校验、皮肤 CSS 的 `@import`/外链**整段拒绝**。
- 皮肤库以**仓库 `skins/` 目录**为货架：本版把 `skins/classic/`（出厂基线）与 `skins/v4/`（开发版）随仓库发布，`skins/README.md` 为投稿指南（PR 流程 + 安全边界）。**构建清单已补 `skins`**（此前 `release.mjs` 不拷该目录 ⇒ 发布后 GitHub 上没有皮肤目录，「列出」必返空库）。
- 宿主新增路由 `skin-library-fetch`：loopback-only + 仓库坐标/皮肤名**双正则** + 仅取 3 个固定文件名 + 单文件 **256KB** 上限 + 原子写（临时文件 + rename）。
- 字号默认 `lg(1.15)` → **`md(1.0)`**，与记忆窗格一致（用户反馈「太大」）；四档保留，**已保存的偏好不受影响**。

### 团队协作线（新）

- 团队页**白屏**修复（拼接事故：`var team = tt.team` 被吞 ⇒ `ReferenceError`，整页不渲染）。
- **单机模式可用**：未启用团队时不再抛错/进入死胡同，改为展示本机记录 + 说明条。
- TeamTab 归属行改为按信封 `items[]` 消费（原按 `Object.keys(信封)` 遍历 ⇒ 三行空壳）；成员行补头像（actorId 哈希）、标记与「谁改动」摘要；`teamShowMemberBadges` 死开关进 `DEFAULT_CONFIG` 白名单后**真正生效**（此前写了会被 `/config` 丢弃）。
- 新增 `docs/TEAMWORK-GUIDE.md` 团队协作白皮书（16 配置键 + 10 路由 + 数据流 + 单机行为 + 未实装清单）。

### 白板看板读感（修复）

- 修「全是交接账本 · 时间戳空壳卡」：文档级 `type:*` 标记行不再被切成**无内容卡片**（曾占 103 卡里的 54 张）。
- 修「时间轴塌成一行」：归并键**加日期维度**，322 篇账本的同名小节不再被并成一张。
- 卡片加**来源徽章**（白板/账本/归档）；纯时间戳标题取正文首行语义化；preview 剔除 `type:*` 机器标记（整行 + 行内前缀两型）。

### 归档保护面（修复 #142）

- `childIds` 原为**硬编码 `[]`** ⇒ 家族保护从不生效；现读会话头 `parentSession` 建**真实父子图**。
- `_liveSessionIds` 原为**只读不写**（全仓无写入点）⇒ 运行中保护恒为空集；现从磁盘索引取 mtime 落在 `liveWindowMs`（sweep 间隔两倍，≥15min）内的会话为 live。
- 新增 `_sessionHeaderOfDir` 辅助（前 8KB 读头，fail-closed）。**只补保护，不动归档/删除策略**。实盘验证：552 个真实会话被索引，180min 窗口 3 个 / 1440min 窗口 79 个会被保护。

### 皮肤白皮书与文档

- 新增 `docs/SKIN-GUIDE.md`：三层 key + token 全表 + 读数↔接口对照表 + 验收纪律。
- README 双语导航条与项目文档表并入上述两份白皮书。
- 数字对账（与代码逐字核对）：**路由 67 → 68**、**设置键 → 137**。

### 守卫与 CI（修复）

- **CI 死模式**：`--exclude=-live-` → **`--exclude=-live`**。现存套件名是 `*-live.mjs`，带尾横线的模式匹配不上任何文件 ⇒ 三套需外网的 live 测试在 CI 里**从未被排除**。
- 新增 `.gitattributes`：只对 `tests/m3b1-fixtures/*.md` 声明 `text eol=crlf`（该目录是**换行探测夹具**，Linux 检出为 LF 必红），刻意**不写** `* text=auto`，以免重规范化近千个文件。
- 三个 workbench 套件把仓库根**硬编码**为 `D:/dsh-auto-memory`：本机恰好存在该目录 ⇒ 恒绿；CI 在 `/home/runner/work/...` 下 `ENOENT` ⇒ 必红。改为由 `import.meta.url` 推导。
- `m70` 的 G2 partial 断言改为**零 worker 纯分帧**：原断言依赖「真实 python worker 在 60ms 内不回 health」的时序假设，Windows 冷启动慢 ⇒ 恒绿、Linux 快 ⇒ 必红（该断言迭代三版、前两版均被 CI 推翻，过程已留痕）。
- 路由计数演进 67 → 68（5 处）；`r26` E3 宿主基线 → **R47**。

### 工作台轮换门本体（E1–E4 · 2026-09-25）

> 这一段是「周期口径」之上真正的**机制**。全部改动都在宿主加载期代码（`lib/index.js`），**必须重启 dsh web 才生效**。

**E1 · 工作台状态文件升到 v2（期号 + 相位）**

- `workbench.json` 由「单值会话 id」升为**相位形状 v2**：`{version:2, epoch, epochToken, phase, current:{sessionId,openedAt}, previous:{sessionId,sealedAt}, drainStartedAt, consentGranted, …}`。
- 新增 **期牌 `epochToken`** = `sha256(epoch + '|' + sessionId)` 前 16 位。一个字段同时编码「期号 + 会话」⇒ 归属判据由「查两个 id」简化为「比一个 token」，且以后改期号口径不影响判据形式。
- 新增**唯一读入口** `_wbStateOf(st)`：把旧形状与新相位形状归一成同一份语义，旧装升级后**不必手工迁移**，下次真实写盘即自动收敛到 v2。
- `workbench` 路由新增 `phase` / `epochTokenNow` / `wbCurrent` 三个回传字段，便于自查。

**E2 · 归属门：上一期的子代理不得再写本期记忆**

- 六个写路径（greet / fold / summarize / consolidate / consolidate-logs / distill）在开工前统一过一次门：`wbOwnerOf(sid, st)` 必须为 `current`，且 `epochToken` 必须与当前期一致。
- **迁移态放行**：期牌为**空**时视为未迁移 ⇒ 放行（否则老进程永远补不上牌、门恒拒 ⇒ 全部后台任务停摆）。
- 门自身异常 **fail-open**（宁可漏拦，不停摆）。

**E3 · 轮换门：主判据是「全部子代理静止」**

- 相位机 `active → draining → sealing → active(新期)`。**唯一写者** `_wbRotateTick()` 挂在既有 15 秒心跳上。
- **主判据**：① `_subagentInflight === 0` ② 工作台 catalog 中的子代理会话（**仅看在磁盘上还有目录的**）最大 mtime 已静止 2 分钟。空 catalog ⇒ 静止；全是幽灵条目 ⇒ 静止（并记诊断）。
- **30 分钟超时只是纯防御**，**不做强制切换**；异常一律判「**不**静止」（保守侧）。
- 轮换窗口内**旧期仍然权威**（`_verifyWorkbench` 判旧期有效）⇒ 记忆功能不停摆。

**E4 · 每期只激活一次 + 父缓存绑定期牌**

- 「只激活一次」由既有幂等闸保证：`_ensureWorkbenchVisible` 记 `visibleAt`，发过即跳过 ⇒ 每期只发一条初始化消息，之后该会话零 turn。
- `_workbenchParent`（子代理父会话缓存）**绑定期牌**：期号一翻，缓存即判为未就绪，走既有刷新（自愈）。防的是「换代后子代理继续挂到上一期工作台 ⇒ 旧会话永不静默、新会话永远空」。
- 与 E3 相容：轮换窗口内标签收敛到**当前**期号 ⇒ 「旧期仍权威」与「父缓存不挂旧期」两条同时成立。

### 验证（E 线追加）

- **全量回归升到 180 套**（新增 `tests/smoke/smoke-test-workbench-v2-shape.mjs`）—— 立此守卫的原因：`epochToken` / `_wbStateOf` / `wbOwnerOf` / `_wbTokenOf` / `version:2` 在 `tests/` 下**原本零命中**，v2 相位面的验证只在 `artifacts/` 探针里、不在回归内。
- 新守卫 **39 PASS / 0 FAIL**；五支行为探针 E1 **32/0**、E1-fix **27/0**、E2 **16/0**、E3 **29/0**、E4 **19/0**；迁移守卫 **54/0**、缺口守卫 **51/0**。
- 真机复核（宿主重启后）**8 PASS / 0 FAIL**：`phase="active"`、`epochTokenNow` 与落盘期牌一致、`setup` 未被触发。
- **期间修复的真实缺陷**：E1 的期牌落盘缺口（`epochToken` 未随写盘收敛）、E3 的 `sealing` 节流读取了归一化结果里**不存在**的字段 ⇒ 节流形同虚设（改为读原始落盘对象，且**未**扩大 `_wbStateOf` 的语义面契约）。

### 安全边界（重要）

这套删除能力**刻意做得很保守**，四条硬约束：

- **归档时刻未知的会话，永不自动删除。** 为记住「什么时候归档的」，新增自持账本 `~/.dsh/auto-memory-archive-ledger.json`。
  ⇒ **启用本功能之前的历史归档永远不会被自动删除**（它们的归档时刻没被记录过）。
- **与本次巡检查同一时刻归档的会话不删**（必须至少经过一轮，避免边界竞态）。
- **家族内任一成员受保护 ⇒ 整族跳过**（记为 `family-protected`），绝不做「半删」。
- **工作台会话与运行中会话始终受保护**，物理删除只走受控入口 `removeSessionDir(dir, root)`（realpath 必须落在 sessions 根内，拒绝逃逸软链）。

### 配套改动

**④ 子代理回收系统（GC）已停用 —— 用户裁定 + 独立取证**

用户原话：「我发现现在删掉、回收掉以后，它依然会有这个渲染，只是会显示失败，所以这个渲染负担不会减小」「我原来做的这个回收功能已经彻底过时，都废纸了」。

独立取证与用户判断吻合：`dsh-api-session-controller` 的 `handleSessionRemoved` 对 `origin === 'subagent'` 的条目**只降级状态、不删投影 store**，前端仍渲染那些行、只是显示为失败。**删目录达不到减轻渲染负担的目的，只制造幽灵条目。**

⇒ `subagentGcEnabled` 置 `false`，`purgeSubagentCatalog` 一并退役。

**⑤ 守卫 ⑰ 已改写（守卫语义未变，判据升级为可真正判定）**

旧的 ⑰ 把「不得删除工作台会话」编码成一个**代理判据**：「一条删除调用都不许有」，且只在 `ensureWorkbench` 起 6600 字符的**切片内**匹配。而新增的删除能力落在另一个函数里 ⇒ 两者**物理不重叠**，旧断言会继续 PASS，**却什么都没守**（范围性运气绿）。

改写后：**保留**原两条不变量（轮换切片内无删除调用、子代理 GC 段不触碰工作台），**新增四条全仓行为判定**——工作台会话必须进受保护集合且传给删除计划、受保护理由须覆盖 `workbench` 与 `live`、物理删除必经受控入口、无可删项时提前返回且不写账本。

已附**变异红证明**：故意移除「工作台进受保护集合」一行 ⇒ 断言必红；还原后文件 SHA256 逐字节一致。

### 内部修复（不面向用户，但值得记录）

- **跨子系统的 `reason` 字面量撞哨兵**：本插件巡检曾返回 `reason:'throttled'`，与「记忆预算链路」守卫所盯的同一字面量相撞（该守卫以「全仓该字面量 === 0」钉死分支）⇒ 全量回归出红。**判定：守卫真语义未打破 ⇒ 改本插件命名、守卫零改动**，改为 `reason:'interval-not-elapsed'`。

### 验证

- 新增模块自测 **54 通过 / 0 失败**；行为证明 **17 通过 / 0 失败**（临时 `DSH_HOME` 隔离，**真实 `~/.dsh` 零接触**）。
- 守卫 ⑰ 改写：**变异红证明 5 通过 / 0 失败**。
- 全量回归 **180 PASS / 0 FAIL / TIMEOUT 0**（新增 v2 形状守卫 1 套；E 线追加见下）。
- 轮换周期口径变更的额外验证：**行为探针真跑期号算法**（基准日 `B0` / +1 天 `B0` / +2 天 `B1`；非法配置回落 2 天且不抛；旧 `W1479` → 新 `B` 前缀确认构成一次性轮换），并在 **UTC / Asia/Shanghai / America/Los_Angeles 三个时区**分别验证 —— 期间打出一个**静态守卫查不出、只有真跑才暴露**的缺陷（日桶用了本地午夜 ⇒ 非 UTC 时区下 `floor` 整体少一天），已修复并加防回归判据。

### 已知遗留（本版未处置）

- **新手引导里的「工作台工作区」仍是开关形态**，与上面已修的「轮换周期」属同一类缺陷（字符串键被当布尔开关渲染：恒显示为「开」，点击会写坏配置）。之所以本版未连带修：它同时被缺口守卫 `tests/smoke/smoke-test-workbench-gaps.mjs:71` 以 `key: 'workbenchRoot'` 字面量锁定，直接移除会误伤无关守卫，需要一次专门的「守卫改判据 + UI 改形态」批次。
- ~~**工作台轮换门本体（E1–E4）尚未开工**~~ ⇒ **已于 2026-09-25 全部落地**（见上「工作台轮换门本体」段）。当前**仅余 E6 收尾**（文档勘误批量修正 + 本 CHANGELOG）。原「尚未开工」的记载已作废。

---

## [3.1.7] — 2026-09-23 · 三个用户报告的缺陷：接续落到错误工作区、白板锚点空格被吃掉、水位卡不显示

> **补丁版（patch）。** 无破坏性改动；**本版必须重启 dsh web 才生效** —— 三处修复都在宿主加载期代码里。
> 升级后无需任何手动操作；下面三个症状会直接消失。

### 缺陷修复

**① 一键接续把子代理当成源会话 ⇒ 新会话落到错误的工作区（且不报错）**

- 根因是 **`_lastAgent` 两处写入者的守卫不对称**：`restoreLastAgent` 路径有 `isSubAgentSession` 守卫，
  而 `agent/session-start` 路径只判「id 是否存在」—— 子代理同样有 id，于是它一启动就顶掉 `_lastAgent`。
  本插件每轮自动沉淀会 spawn 子代理，而该子代理会话随后被 `subagentGcSweep` 搬进备份目录，
  于是接续时源会话「找不到」⇒ 工作区静默退化成「插件此刻当前态」。
  （同文件注释本来就写着「判据请统一用 `isSubAgentSession()`」—— 纪律写了但没落到每一处。）
- 修法：① 给该写入点补 `isSubAgentSession` 守卫；② `currentSessionId()` 显式排除子代理；
  ③ 工作区兜底改为按源会话 id 反查，真查不到才退回并**留痕**；④ 前端据此明确提示用户，不再静默。
- **为什么日常很难遇到**：一键接续默认先跑「刷新仪式」，它已把源会话校准成宿主给出的正确值，
  通常走不到这条路径；触发需「子代理恰为最近会话 ∧ 其记录已被回收 ∧ 正好此时接续」三条件同时成立。

**② 写白板时锚点空格被吃掉 ⇒ 卡片识别失败**

- 根因：写入前置的保留语法中和做**无差别全局替换**（`<!-- memory:` → `<!--memory:`），
  分不清「正文里引用的字面串」（该改）与「锚点行本体」（绝不能改）。
  而锚点解析侧的正则写死了空格 ⇒ 被改写的行不再被认作锚点，整份白板退化成无锚点内容。
- 修法：**整行就是合法锚点行时原样保留**，其余照旧改写（既治本，又不丢原有的防误写保护）。

**③ 面板里不显示水位**

- 根因：水位卡的渲染条件是「已测出窗口大小」，而窗口读不到时该值为 0 ⇒ **整张卡不渲染**；
  更糟的是「本会话尚未测量」这句提示本来就在同一个条件里 ⇒ **该提示结构上不可能出现**，
  用户只看到一片空白、得不到任何解释。
- 修法：放宽渲染门，未测出时如实说明原因并给出下一步（发送一轮消息，或手动填写窗口），
  同时不再画出会误导的 0% 进度条。

### 验证

- 全量回归 **177 通过 / 0 失败 / 0 超时**（新增两支守卫套件：接续源 9 项、本批两缺陷 20 项）。
- 两入口 `node --check` 通过、无 BOM；回归含端到端断言（真调解析器验证锚点条目数）。
## [3.1.6] — 2026-09-23 · 紧急修复：配置迁移从未执行（用户的记忆设置会被静默重置）+「删净 pre」全量落地

> **补丁版（patch）。** 无破坏性改动；**但本版必须重启 dsh web 才生效** —— 修的是宿主加载期代码。
> ⚠️ **升级到 3.1.6 后，你此前保存过的设置（注入预算、记忆根目录、看板模式、容量上限等）会从旧配置文件自动补回来**，
> 无需手动重配；若你从未改过设置则无感。

### 紧急修复（本版存在的唯一理由）

- **★ 配置迁移自 3.1.0 起从未真正执行**：宿主每次加载都抛 `ReferenceError: fsMod is not defined`，
  而该异常被 fail-soft 的 `catch` 吞掉 —— **不报错、不写盘、静默什么都不做**。
  症状是「升级后记忆设置全变回默认值」，且日志里从无异常提示，排查时极易误判成"用户自己没配"。
  - 根因：迁移代码写在构造函数里，引用了 `fsMod` —— 而 `fsMod` 只是**若干 async 块内的局部 `const`**
    （`const fsMod = await import('node:fs')`），**模块作用域根本不存在**这个绑定。
  - 修法：迁移改到 `_mergeConfigPre`（**六条 load 路径的唯一汇聚点**，一处覆盖 ok/missing/corrupted 全分支），
    并改用模块级具名导入与 `readJsonQuarantinePreSync`（配置读一律走损坏隔离读，符合 #82 契约）。
  - 实证：修复后真实 profile 上 `config: merged 97 key(s)`，配置 **5 键 → 102 键**，
    且新名里已有的值**不被旧值覆盖**（`boardMode=graph` / `injectBudgetChars=8000` 等原样保留）。
- **数据目录迁移同型缺陷**：原判据是「新目录不存在才整树复制」，会被**预先存在的空壳目录**击穿 ——
  `~/.dsh/memory/hub/` 早在 09-01 就被建成含 3 个空 JSON 的空壳，导致 **56 条技能 + 9.3 MB 事实**
  在重启后不可见（实测已按「目标缺失**或**目标为空壳才复制，绝不覆盖真实数据」修复，重启后 56 条已到位）。

### 「删净 pre」全量落地（开发发布机制层）

- 源码名即发布名：`lib/*.js`、`tests/smoke/*.mjs`、`tools/release.mjs`、`docs/*` 全部去掉 `-pre` 后缀；
  19 个模型工具名一并去掉 `_pre`（共 722 处 / 112 文件）。
- 发布脚本的两张改名表（`transforms` / `residual`）**整段删除**，构建退化为**纯复制 + 身份变换**：
  dry-run 实测 `pre→正式 替换: 0 处 / 259 文件`。
- 配置文件名 `dsh-auto-memory-pre.json` → `dsh-auto-memory.json`（**旧名兼容读 + 逐键补齐**，见上）；
  数据目录 `hub-pre/` → `hub/` 等**逐文件语义补齐**；前端 localStorage 键改名并**首次读取时迁移**
  （主题 / 字体 / 面板几何 / 引导进度不丢）。

### 构建线连带修复（回归测不到，只有真跑构建才暴露）

- **★ 构建会把过渡垫片覆盖到真实模块上**：改名表仍登记 7 个 246 字节的 re-export 垫片，
  而构建逻辑是 `cpSync(垫片, 裸名)` ⇒ 发布物里 `context-host.js` 等会退化成 re-export（**整包报废**），
  而全量回归仍全绿。已加垫片排除（判据：同时存在同名裸文件），垫片亦已全部删除。
- 上游回流对账清单（`tools/reconcile-upstream.mjs`）仍写 `-pre` 文件名 ⇒ 闸门 fail-closed 拒绝构建；已改裸名。
- 残留闸门引用了**已删除的 `residual` 变量** ⇒ 每次构建 `ReferenceError` 崩溃；已重写为只闸真会破坏包的三类
  （`import/require` 指向 `-pre.js`、端点前缀、工具名），并**刻意不闸**注释里的历史说明、旧名兼容读、只写元数据。
- `tests/smoke/smoke-test-m9-e2e.mjs` 补注入迁移新依赖（`dshHome` / `diag`），并让它只在临时目录找旧配置。

### 验证

- 全量回归 **175 通过 / 0 失败 / 0 超时**（宿主入口 + 浏览器入口 `node --check` 通过）。
- dry-run 与真构建七道闸门全过：版本标识一致性 / 语法 / BOM / 无 pre 残留 / 凭据泄露 / python 运行时完整 / bench 已排除。
- 生产实证（真实 profile，非夹具）：配置 `5 键 → 102 键` 且原值不被覆盖；`hub/procedures.json` 56 条到位。


## [3.1.5] — 2026-09-22 · 记忆尾注双花括号中和（issue #132）+ 站点动效体系

> **补丁版（patch）。** 无破坏性改动、无默认值回退；老用户已落盘的配置全部沿用。
> 本次**只动 `-pre` 模块**（尾注渲染器），`lib/index.js` 一行未改 ⇒ **不需要重启 dsh web**；重启后即生效（不重启则内存里仍是旧代码，注入路径与行为不变）。
> ⚠️ **行为变化（用户可见）**：记忆正文里出现的半角双花括号会被替换成同形全角字符再渲染 —— 这是修复本身的代价：`{{ count }}` 在尾注里会显示为 `｛｛ count ｝｝`，换来的是「不再让整条会话的模型请求全崩」。

### 修复

- **记忆尾注里的 `{{ … }}` 会让整条会话的模型请求全部失败（issue #132）**：尾注走的是**独立渲染链**，`sanitizeTailText`（guard v1）只做控制符剔除／注释剥离／空格折叠／换行折叠 —— **不碰双花括号**；而宿主 `dsh-system-prompt` 对注入文本做严格插值，命中后要么判 `malformed prompt variable reference`、要么判 `unknown prompt variable`，**两条都直接 throw**。用户侧表现：只要有一条记忆／反思／日记正文里写了 `{{ count }}`（例如记录「Vue 模板用 `{{ count }}` 做插值」），该会话**之后每一次模型请求都失败**。
  修法：guard **v1 → v2**，与 `lib/index.js` 的 `neutralizePromptTemplateVars` **逐字同口径**（半角 `{{`/`}}` → 全角等长替换）。
  - **★两阶段修复：第一版漏了「字段级穿透」（本版最重要的教训）**。第一版只中和 `reference` 正文，**漏掉 `Source:` 身份行** —— 该行是 `'Source: ' + memoryId + ' / ' + scope + ' / v' + sourceVersion + ' / ' + recordDigest` 裸拼接，`skill.procedureId` / `skill.level` 同理，**任一带 `{{ }}` 就照样穿透**；且 `validateReferenceTailPacketPre` **不校验 `scope`**，外部 packet 通道能把毒字段直接送进渲染器。
    第二版改为在**渲染器唯一出口**对整段渲染结果中和一次：一次性兜住所有既有与未来新增字段，**不再依赖「记得净化每一个字段」**。
  - **为什么放在渲染器内部、而不是外层 `renderItemBlock`**：`exactDigest` 是渲染文本的 sha256，构建与重渲染两侧必须同口径；放外层会让两侧 digest 不一致，`renderTailFor` 静默降级为空注入 —— 记忆看不见，却**不报错**。
  - **为什么取「无差别双花括号」而非「成对形态」**：宿主 `GROUP_AT` 的正则字符类不容嵌套花括号，成对替换会漏掉 `{{ a {b} c }}` 这类真实 malformed 输入。
- **落地页首屏「安装」按钮点一次就毁容**：它是富按钮（1 个 SVG + 2 段文字），而复制反馈用 `btn.textContent` 整体替换 ⇒ 图标与两段文字被永久摧毁（`old` 存的是纯文本，还原不回来）。改为存取/还原 `innerHTML`。

### 站点

- **落地页 `docs/landing/index.html` 按模板整体重写**：浅色为基准、中文默认（深色与英文为切换项）；十节结构 = 英雄区／是什么／十二个能力／三件可交互演示／运行时分层／安装／版本历程／界面／对比／FAQ。
- **动效体系按「用途」对齐 token 刻度**（语料取自本地 transitions-motion skill 的 43 条）：统一 `--duration-*` / `--ease-*` / `--distance-*` / `--blur-*`；**11 处 `transition: all` 全部收口为具名属性**；`.reveal` 900ms → 500ms、位移 40px → 12px；导航下划线与阈值条由 `width` 动画改 `transform: scaleX`；补齐按压反馈（独立 `scale` 属性，避开磁吸按钮写在内联样式上的 `transform`）、悬停指针闸门 `@media (hover:hover)`、reduced-motion 归零。
- **贡献者页 `docs/CONTRIBUTORS.html` 补动效层**（纯内联、零外部依赖）。

### 新增守卫

- `tests/smoke/smoke-test-issue132-tail-brace-pre.mjs` —— **44 断言**，优先用**真实宿主插值器**跑（取不到时退化为结构性不变量）；含 **G2b「9 个字段逐个投毒 ⇒ 出口已中和」**、G3「真实宿主插值不抛错」、G4「`exactDigest` 往返一致」、G5「与主快照中和口径逐字一致」，以及「宿主 `GROUP_AT` 命中形态零出现」「固定边界行完好」。

### 回归

- pre 开发线全量 smoke **174/174 通过**（基线 173，+1 即本套件）。

---

## [3.1.4] — 2026-09-22 · CI 门禁回补 + 发布线兼容 + 迁移搬包安全导入

> **补丁版（patch）。** 无破坏性改动、无默认值回退；老用户已落盘的配置全部沿用。
> 宿主侧有改动（迁移搬包引擎、交接账本读取）⇒ **升级后建议重启 dsh web**；界面半边刷新页面即可。

### 修复

- **迁移·导入不再覆盖既有备份**：改名从 `.from-pack` 起按序号避让（`.from-pack-2` / `-3`），且预留集 = 本机已有文件 ∪ 整包原始文件名 —— 此前逐个改名会撞上并覆盖已存在的备份。
- **迁移·路径重写只做字面量替换**：路径全部转义后单趟匹配，且只扫描原文一次。此前按「长度排序 + 下标」配对变体（路径深度会打乱配对），逐形态 `split/join` 还会二次扫描刚插入的文本、把目标里的 `$&` / `$1` 当成替换引用。
- **交接账本读取稳定化**：`readLatestHandoff` 在 mtime 相同时改用「文件名时间戳 + 同秒后缀」决胜 —— 此前判据是 `mt >= bestMt`，同秒多篇的结果取决于目录遍历顺序。
- **修掉文档守卫的伪转换对**：`tools/release.mjs` 注释里的一处成对短字样例被全文扫描当成**第一条**转换对、且先于真表生效，导致 `relName()` 把每个 `a` 换成 `b`（`/api/dsh-auto-memory/` → `/bpi/dsh-buto-memory-pre/`），issue111 八条断言集体假红。现扫描面收窄到转换表表体，并新增「不含 pre 标记的字符串不得被转换表改动」的哨兵断言。

### 回补

- **CI 回归门禁重新入库**：`.github/workflows/tests.yml` 回归，`tools/run-smoke.mjs` 与 `tools/release.mjs` 随发布包一并入库（`release.mjs` 现在会把这两份工具过滤拷进发布基座）。v3.1.0 的发布线把门禁连同 runner 一起丢了 ⇒ 红测试静默积累两周无人察觉；这两个文件入库后，测试里对发布工具的登记检查才真正生效。
- **发布线兼容**：issue110 / t7e / p9-rules-lifecycle 三支守卫里「拿自己的字面量去比对 `release.mjs` 源文本」的 5 条断言改为运行时拼名或只取基名 —— 发布构建会改写测试自身的字面量而 `release.mjs` 是原样入包，此前这 5 条在发布线恒假。
- **新增 44 断言套件** `smoke-test-migrate-pack-safe-import-pre.mjs`（纯引擎、零 IO 零网络）。

### 回归

- pre 开发线全量 smoke **173/173 通过**（50.3s）。

---

## [3.1.3] — 2026-09-22 · 会话名去硬编码 + 日历进包 + 引导改版 + 推广入口

> **补丁版（patch）。** 无破坏性改动、无默认值回退；老用户已落盘的配置全部沿用。
> 宿主侧有改动（会话文件解析、日历进包、`injectEnabled` 接线），**升级后建议重启 dsh web**；界面半边刷新页面即可。
> ⚠️ **行为变化（用户可见）**：① 关掉「周期记忆快照」开关**现在真的会停注入**（此前是死开关，界面翻面但行为不变）；
> ② 关掉新手引导后弹出的更新说明**跟随当前版本**（此前恒为 2.1.0）。

### 修复

- **宿主下次改会话文件名时，五条功能链会集体静默降级 —— 已从根上拆掉这颗雷。**
  - 根因：会话文件路径此前用**固定候选表**（`session.v3.jsonl.zstd` / `session.jsonl.zstd` …）匹配。实盘两代命名并存（旧名 164 个、新名 104 个），而代码注释自述该名已随宿主改过一次、靠人工追加候选名跟上 —— 若宿主改成 `session.v4.*`，解析返回空，**水位窗口 / 巡检 / 接续材料 / sid 回退 / 子代理清扫五条链同时退化且不报错**。
  - 现在改为**按结构识别**（`session.` 前缀 + 含 `.jsonl`，可带 `.zstd`）：版本号高者优先（v4 > v3 > 无版本）、非压缩优先、mtime 新者优先，并排除备份/调试产物。三处调用点一次改全。
- **迁移搬包的范围从「只带工作区」扩到「含日历」**（`CALENDAR.md`）。
  - 日历在**用户级目录**、跨工作区共享，所以导入按 **merge 不覆盖**：按 `日期|时间|标题` 去重，**本机已完成的条目不被打回**，同包重导不重复。
  - 包格式新增 `userFiles` 字段；**老包没有该字段 ⇒ 行为逐字节不变**（向后兼容）。
- **「周期记忆快照」开关此前是死开关 —— 已接线。** 键在配置白名单内、界面能翻面能落盘，但**全代码零读取点** ⇒ 用户关掉后记忆照旧每轮注入（界面骗人）。现在它是动态快照的真总闸：关 = 真不注入。
  - **解耦（用户硬性要求）**：只关这一条通路；静态规则段、M6 tail surface、记忆写入与检索**一律不受影响**（关注入 ≠ 关记忆）。
- **引导里的过时文案与错指引**（6 条，中英双语）：
  - 「思维链监听」原写「默认关」，真值是 **开** —— 方向反了，且涉及敏感 CoT，会误导隐私判断。
  - 「技能固化与注入」原说晋升审批在「记忆中枢」页 —— 实际在「**唤起回顾**」页，且该开关只管「附不附」、不控晋升（两个机制被耦成一句）。
  - 白板空态原指向「设置 → 自动化」—— `handoffEnabled` 实际在「**长会话接续**」。
  - 两处指引原指向已不存在的分区名「自动记忆引擎」—— 实名「**语义记忆总开关**」。
- **设置页补上「机械流程切片」控件**：该键功能本来是通的，但此前**只有向导里有** ⇒ 用户在向导关掉后无处回改。

### 新增

- **引导末页新增两个入口**（不破坏原有结构，仅追加一行）：**贡献者与赞助** / **DSH API 中转站**。
  - 附一句短注，无图片、无大色块；文案跟随界面语言。
- **跟随最新版本的更新说明**：关闭新手引导后弹出的更新卡，从此**动态取当前版本**（此前硬编码 2.1.0，无论装哪版都弹老卡）。
- **云盘 / 远端同步目录探测接口**（`syncDirProbe`）：判断该目录是否可用（存在 / 可写），并给出人话诊断。
  - **只把它当普通目录** —— OneDrive / 坚果云 / Dropbox / iCloud / 网络盘 / U 盘一律同等对待：不嗅探客户端、不依赖专有 API、不假设路径形态。

### 文档

- README（中英）与贡献者页的 DSH API 链接统一带上推广参数。

---

## [3.1.2] — 2026-09-22 · 四项热修（随 3.1.3 一并交付）

> 本版本未单独发布，改动并入 3.1.3。

- **迁移「导出 ✗ missing-ws」三层根因**：① 前端三处调用从不传工作区；② 宿主回退链第二段是死码（权威口径是 `session.header.cwd`）；③ 补 ws 后仍崩 —— 用了 `os.hostname()` 却只 `import { homedir }`（`ReferenceError: os is not defined`）。
- **一键更新「报成功但版本没变」**：pnpm 11 默认 1 天 Minimum Release Age 会**静默跳过**新版本；路由还无条件回 `ok:true`。现在命令钉死目标版本 + 关闭该门槛，且**装后读真实版本比对，不符即报失败**。
- **开发机版本感知**：profile 以 `link:` 挂载时读的是开发树版本，与线上恒等 ⇒ 永远显示「已是最新」。现在补 `devVersion`，显示「开发树 vX → 线上 vY」。
- **目录选择器不可用**：原调用形态不符合 DSH 内核契约（用了 `ctx.directoryPicker.capability()`，内核标准是 `await ctx.remote.directoryPicker.pick()` → `{ok,value}`）⇒ 恒返回「不可用」。现在**双路径兼容**：内核契约优先、旧形态回退、都不可用才提示手动填写。
- **白板看板载荷瘦身**：实测单次 **2.66 MB / 1178 张卡**（`lanes` 与 `matrix` 双份完整文本 + 每卡全文最长 6000 字符，而面板默认只渲染 ≤400 字符的摘要）。现在全文**按需获取**（新增单卡路由 + 前端缓存 + 失败回退摘要），归档目录默认不进看板。合成基准 40 张 3000 字符卡：载荷 **149.6 KB → 32.0 KB（−79%）**。

---

## [3.1.1] — 2026-09-22 · 记忆搬包（跨机迁移） + 控制台静默 + 诊断日志入面板

> **补丁版（patch）。** 无破坏性改动、无默认值回退；老用户已落盘的配置全部沿用。
> 宿主侧有新增路由与日志行为改动，**升级后建议重启 dsh web**；界面半边刷新页面即可。
> ⚠️ **行为变化（用户可见）**：自动记忆不再往控制台/PowerShell 打印诊断行 —— 它们照旧落盘，改为在面板里看。

### 新增

- **记忆搬包：把某个工作区的记忆整体搬到另一台机器。**
  - 入口在 **存储管理** 页签新增的「迁移搬包」卡片：**导出本工作区** → 得到 `.dam-pack`；到新机器 **导入包**。
  - **三步向导（导入不可逆，所以必须能先看）**：① 选包 → ② **预览差异**（只读，不动任何文件）→ ③ 确认导入。预览列出：路径是否变化、新增/覆盖各几个（含旧→新字节数）、内部引用将重写多少处、合计将写入多少文件。
  - **换机器自动重写内部路径**：包内指向旧路径/旧 slug 的引用（含正文里的路径字样）按 **4 种写法**（Windows 反斜杠、正斜杠、`file:///` URL、JSON 转义）逐一替换成新机器真实路径。**路径相同则一个字都不改。**
  - **冲突默认保留本机**：同名文件默认**不覆盖**；也可显式选「用包内版本覆盖」或「改名为 `.from-pack` 另存」。
  - **四道安全底线**：① 导入前把目标目录**整体备份**，失败即中止、不写任何文件；② 带 **sha256 校验和**，校验不过直接拒绝；③ 包内只接受相对路径且**拒绝路径穿越**；④ `workspaces-summary.json` 走**合并**而非替换（里面还有你其它工作区的记录）。
  - **不带语义索引**（体量大且换机器必然要重建），导入后按需重建；**不碰 `~/.dsh/sessions/`**（DSH 宿主自己的数据）。
  - **两台机器同步**：本轮只做「一次性搬包」，不发明私有同步协议 —— 把导出目录指到你的云盘（OneDrive / Dropbox / 坚果云等），靠包内校验和 + 显式导入对齐即可。
- **诊断日志可在面板里查了，并告诉你崩溃时去哪找。**
  - **设置 → 诊断** 页签新增「诊断日志」一行：显示日志文件**完整路径**（可选中复制）、大小、行数、历史文件大小，并附「崩溃/异常时请把这个文件附给维护者」。
  - 只读投影：**面板只显示路径与体积统计，不显示日志正文**（正文可能含工作区内容）。

### 修复

- **PowerShell / 控制台不再被自动记忆的日志刷屏。**
  - 根因：诊断输出函数在落盘之后**又打了一遍控制台**，而它是全插件唯一「每轮对话、每次动作都会调用」的日志出口。
  - 现在诊断行**只落盘、不上控制台**；其它一次性/异常路径的控制台输出（启动横幅、配置迁移、压缩提示等）保持不变。
- **诊断日志不再无限增长。**
  - 之前**没有任何轮转机制**：实测单文件已累积到 **11 MB / 11.2 万行**。
  - 现在超过 2 MB 自动轮转（改名 `.1`，只保留当前 + 1 份历史）。轮转失败不影响落盘本身。

### 内部重构

- 诊断日志路径收敛为**单一来源**（`diagLogFile()`）：落盘、轮转、面板投影三处共用同一拼法，避免三份实现各自漂移。
- 日志轮转全程 try/catch（fail-soft）：轮转出错绝不影响日志写入，与既有落盘链同一纪律。
- **上游回流 PR #124**（issue #110 剩余缺口）：把「批内合并落盘」的批语义从宿主的喂数定时循环**下沉到拥有这批行的那一层**（`ingestJudgementRows` 收 `opts.batch`）。此前批控制只挂在宿主的喂数循环上，其它批量入口——HTTP `/memory-hub` 的 `action=feed`（面板/外部重放器一次喂一整批判据）——仍是 **N 行 = N 次整份快照写盘**（写放大）。现在任何批量入口都自动只落一次；外层若已自己开批，`beginBatch` 的 depth 计数保证内层 `end` 不会提前落盘。
  - 一并回流其守卫 `smoke-test-issue110-hub-batch-entry-pre.mjs`（**19 断言**，含真行为记账桩：批调用序列、外层已开批时 deferred 不落盘、异常时批末仍必落）。
  - **为什么必须回流**：发布包从 pre 线构建，不回流就会被下次 `--force` push 静默抹掉（#103/#104/#105 的事故形状，已固化为 `RELEASE-PROCESS.md` §0.5）。

### 验证

- 全量回归：**PASS 167 / FAIL 0 / TIMEOUT 0**（46.3s）；`node --check` 双入口通过。
- 新增守卫 `smoke-test-migrate-pack-pre.mjs`（**52 断言**，真行为为主：路径重写 4 形态、同路径零改写、校验和跨机一致且对键序不敏感、坏包/路径穿越/空包被拒、冲突三策略、内容相同不计覆盖、summary 合并**不覆盖其它工作区**、引擎零写盘零依赖）。
- 新增守卫 `smoke-test-issue110-hub-batch-entry-pre.mjs`（**19 断言**）。
- `smoke-test-api-paths-pre.mjs` 的 A2（宿主独有端点必须接上界面）**由红转绿** —— 迁移三端点已接进存储管理页签。
- 文档同步：`docs/HANDBOOK.md` §5.1 端点表补三条迁移端点、端点计数 50 → **53**。

---

## [3.1.0] — 2026-09-22 · 功能批（人工越权晋升 / 设置页 9 分区 / 大屏版式）

> **小版本（minor），功能批。** 无破坏性改动、无默认值回退；老用户已落盘的配置全部沿用。宿主侧（记忆中枢判定链）有改动，**升级后建议重启 dsh web** 让其生效；界面半边刷新页面即可。

### 新增

- **记忆中枢「人工越权晋升」**：给被「证据还没攒够」挡住的自沉淀条目一个**真正可用**的人工通道。
  - 两类门被明确区分：**统计门**（跨会话数 / 成功次数没攒够）＝ 内容没问题、只是证据不足 ⇒ **给按钮**，人工可越过；**结构门**（已弃用 / 只是观察线索 / 有纠正记录 / 没写「怎么算成功」/ 高风险未批准）＝ 内容本身还不构成技能 ⇒ **不给按钮**，并直接写明为什么。这样界面上不会再出现「点了没反应」的假通道。
  - 越权过的条目会留下 `authorizedBy: user` 痕迹，可审计；条目上的原因是人话，不再只甩机器码。
- **设置页按用途重排为 9 个分区**：语义记忆总开关 / 记忆窗口（注入什么）/ 记忆容量与归档 / 自动沉淀成技能 / 长会话接续 / 自动化与免打扰 / 存储与外部记忆 / 外观与交互 / 关于与诊断。**控件一字未改**，只是搬进对应分区并改了分组标题——此前「记忆中枢的判定参数」和「注入配置」混在同一个分区里，找东西全靠翻。
- **大屏版式**：宽屏下卡片流转为多列，记忆页改为左侧分区导航 + 右侧内容区（窄屏自动回到顶部横排），顶栏与浮层两种承载面**出厂即共存**（更新后直接在会话页顶栏就能看到记忆入口）。

### 修复

- **「手动晋升的通道被关掉了」的真相**：判定函数对线上 30 条自沉淀条目**全部**返回「不晋升」（原因分布：跨会话数不足 13、已弃用 8、只是观察线索 8、成功次数不足 1），而按钮此前只在「判定=可晋升」时出现 ⇒ 一条也点不亮。现已按上面的语义重做。
- **更深一层的源头（本轮只缓解、未根治）**：证据里的「跨会话数」恒为 0——唯一写入方依赖一个默认关闭的桥接开关，所以证据永远攒不够。本轮的人工通道解决了「攒不够时能不能人工放行」，**没有**解决「证据永不累积」本身，已在交接账本里列为单独立项。
- **日志列顺序**：「硬性约束（每轮必注入）」与「用户笔记」提到最上面，原每日日志折进可展开的折叠区。

### 内部

- 新增**只读投影** `promotionOverrideView()`：它复用既有判定函数的原因码来推导「是否可人工越过」，**不重复实现门限**，因此判定与按钮门控在结构上不可能漂移。
- 新增守卫套件 `tests/smoke/smoke-test-promotion-override-pre.mjs`（39 项）：只读投影语义、统计门可越 / 结构门恒拦、写痕正确、三处接线在位。

### 验证

- 全量 smoke 回归 **158 套件 PASS / FAIL 0 / TIMEOUT 0**（单进程独占）。
- `node --check` 通过；`lib/client.js` 纯 CRLF、无 BOM。

---
## [3.0.1] — 2026-09-21 · 修复批（宿主刷屏 / 日历丢事项 / 白板标题）

> **小版本，纯修复 + 展示层优化。** 无默认值变化、无数据结构变化、无破坏性改动；老用户已落盘的配置一律沿用。升级后建议重启宿主，让宿主侧修复生效。

### 缺陷修复

- **「接续会话」被误判成子代理 → 会话恢复失效 + 控制台无限刷屏**（本轮用户在实机上首先报出）。
  - **症状**：宿主控制台每 15 秒输出一条 `restoreLastAgent: candidate rejected`，打开后停不下来；`_lastAgent` 永久恢复不了，进而刷新仪式 / 自动接续的兜底路径失效。
  - **根因（两层，均有代码与磁盘证据）**：
    1. **原判据过宽**：`restoreLastAgent()` 与另外三处（自动沉淀、工作区刷新）都用「`header.parentSession` 非空 ⇒ 子代理，一律排除」。但实测**带 `parentSession` 的会话分两类**：
       - **子代理**：`origin: 'subagent'`、`delegationDepth: 1`
       - **接续会话**：`origin` 缺省、`delegationDepth: 0` —— **这是用户真实在用的会话**，由「一键接续 / 自动接续」从旧会话派生。
       ⇒ 接续会话被当成子代理拒掉。当 `sessions.list()` 里只有它一个时，`best` 恒为 `null`，`tickTime` 每 15 秒重试一次 ⇒ **刷屏**。
    2. **为何现在才暴露**：诊断日志显示 `candidate rejected` **首次出现于 2026-09-20 17:16**，正是接续会话 `session-85e2b7e8` 的创建时刻（其 `createdAt` 与之吻合）。此前用户一直使用无 `parent` 的顶层会话，从未触发 ⇒ 不是回归，是新形态第一次撞上过宽判据。
  - **修法（判据统一为「只认明确是子代理」，其余放行）**：新增 `isSubAgentSession()`，**看 `origin` / `delegationDepth`，不看 `parentSession` 有无**；四处调用点全部换用：
    - `restoreLastAgent()`：选 `best` 与接受判定（并输出 `kind=continuation|top`、`depth`、`origin` 便于事后核对）
    - 自动沉淀入口：**原判据会导致「接续会话里的对话永不自动沉淀」** —— 一并修正
    - 工作区状态刷新：原判据导致接续会话的工作区永不刷新 —— 一并修正
    - `recentSessionIdFallback()`：核查后确认其 `session-` 前缀规则**仍然成立**（子代理均为裸 uuid），仅补充注释澄清「接续会话也带该前缀」，避免后人误改成 `parentSession` 判据。
  - **安全取向**：字段缺失一律**不算**子代理（宁可放行）。漏判子代理的代价是少一次恢复（退化为旧行为）；误拒用户会话的代价是功能失效 + 刷屏 —— 两害相权取轻。
  - **新增回归套件** `tests/smoke/smoke-test-session-kind-pre.mjs`（15 项）：用**真实会话头部样本**断言三类归属，含**反例守卫**（显式断言旧判据会误判接续会话，防止有人"简化"回去），并自检 `lib/index.js` 内实现片段与其一致。
  - **元教训**：本 bug 是**纯逻辑判据错误**，此前的全量回归 141 全绿完全没抓到 —— 因为没有一条断言覆盖「接续会话 vs 子代理」的区分。已按此补齐。
- **宿主控制台刷屏的止血措施**：新增 `diagThrottled(key, msg, windowMs)` —— 同一诊断 5 分钟内只输出一条。根因修复后本不该再触发，但**任何「每 tick 都失败且都打日志」的分支都应在源头设限**，避免下次再有类似路径以 tick 频率灌满控制台。
- **日历「当天」视图静默丢弃 23:59 截止的事项**：日视图时段轴写死 `for (var hourSlot = 7; hourSlot <= 22; hourSlot++)`，凡小时落在 07–22 之外、或 `time` 无法解析的条目**永远不会渲染**（实测用户课表中 7 条 `23:59` 截止项全部受影响）。
  - **修法**：改为**数据驱动**——扫当天实际事项的小时取 min/max（无事项时才回落到 7–22）；新增「未定时」段落兜住解析不出时间的条目。

### 新增

- 日历当天视图支持**前后翻天**，并在标题显示 **ISO-8601 周序号**。

### 优化 · 白板展示层（**后端与数据文件零改动**）

- **卡片标题不再是小节名**。原先标题取 `## ` 小节名，实测 868 张卡只产出 195 个不同标题，「目标」一节重复出现 **109 次** ⇒ 标题没有信息量。
  - 现在：**标题 = 正文首行**，小节名降为卡片顶部的小标签（kicker），其余行作正文；并自动剥除 `<!-- ... -->` 注释与 `- type:xxx ｜ ` 前缀、行内 markup。
  - 实现为渲染层清洗（6 个纯函数），`lib/wb-sidecar-pre.js` / `lib/wb-contract-pre.js` 与磁盘上的白板/账本字节**完全未受影响**。

### 说明 · 未随本版发布

- **白板「节点图画布」默认隐藏**。该形态依赖 `/kanban-board` 能否在当前会话下解析出正确工作区；实测 `sessionId` 解析失败时接口仍返回 `enabled: true` 但 `ws` 为空且 **0 张卡**，画布即显示「暂无内容」。代码完整保留在插件内（隐藏开关，一个字符即可开启），待工作区解析路径稳定后再放出。
  - 原「白板看板」泳道视图、侧边面板看板**均不受影响**。

### 发布工程

- **`tools/release.mjs` 补齐 8 个未登记模块**：`config-io-pre.js` / `degrade-pre.js` / `dsh-home-pre.js` / `note-status-pre.js` / `note-status-apply-pre.js` / `rules-edit-pre.js` / `skill-export-pre.js` / `skill-export-host-pre.js`。这些是 R7 规则编辑、T4 技能导出、P6B 结论生命周期与若干基础模块的源文件，**此前从未登记** —— 干跑时被「模块重命名完整性自检」拦下；若不登记，它们会以 `*-pre.js` 原名进入发布包，残留闸门必然拒绝构建。登记后共 **61 个 `-pre.js` 模块**全部覆盖。

---

## [3.0.0] — 2026-09-17 · 底层重建收官（大版本）

> **这是大版本。** 3.0 线把插件的检索、注入、容量、并发四条底层全部重建，并把「白板/看板」从实验特性提升为出厂形态。
> **升级须知（三条默认值变化，都可显式改回）**：①**白板默认开启**（`handoffEnabled: true`，原为 false）②**白板默认新版看板**（`boardMode: 'graph'`，旧版文字白板保留为兼容档，工具数 14→16）③**自动接续仍默认关闭**（`autoContinueEnabled: false`，本次特意维持——判据尚未实机验证到位）。老用户已落盘的显式设置**不受影响**，只有从未设过该键的用户吃这组新默认。

### 变更 · 白板线（兼并 dsh-graph，含可视化）

- **`boardMode` 默认翻为 `graph`**：出厂即启用新版看板——结构化 sidecar（`handoff/index.json`：条目/标签倒排/线索索引/版本链）+ 列式泳道矩阵（行=日期分组，列=5 泳道）+ 两个遍历工具（`memory_expand` 按 tag 展开、`memory_trace` 按 id 回溯）。**`legacy` 完整保留**：显式设置即回到字节级旧行为（文字白板、14 工具）。
- **可视化长在本插件自己身上**，不并列挂第二个插件：不新增 profile bundle、不新增存储、不新增工具命名空间。
- **`handoffEnabled` 默认翻为 `true`**：白板（PLAN.md 项目全貌）+ 四段式交接账本是 3.0 的招牌能力，出厂关着等于新用户看不到它；且 README/用户手册早已对外声称「交接默认开启」，此项现在与文档一致。
- 面板新增看板路由与两处一键切换按钮（白板页 / 设置页），切换即时回显并落盘。

### 缺陷修复 · 语义索引永久不就绪（记忆唤回全程降级的真因）

- **症状**：`memory_recall` 的语义臂长期不可用，每轮降级为「词法命中 + Tier-0 常驻目录」，只出目录层、不下探 Tier-1/Tier-2。诊断日志 `index-not-ready` 累计 **22,945** 行，自 2026-08-26 起持续；**worker 重启后仍继续产生**（实测重启后仍增 1,593 行）⇒ 重启只是暂时缓解。
- **根因（代码级）**：JS 侧契约是「新 miv latest-wins；旧 in-flight sync abort/cancel」，但 `abort()` 只作用于 JS 的 fetch，**Python 从不收到取消帧**；而 worker 的 `active_sync` 原先只在「主动拒绝」与「commit 成功」两处清零 ⇒ 一次「begin 之后没收 page/commit」的同步会把槽**永久占住**，此后每次 `index_begin` 都被回 `sync-in-progress`，索引再也建不起来（`engine-switch-state.json` 记 `failed:2527`）。
- **修复**：给 `index_begin` 补两条「**可证已死**」的接管出口——①同 key（同 workspaceRef+scope）但 syncId 变了（= JS 已按 per-key latest-wins 放弃旧的）②距**最后一次活动**超过 150s 仍无进展（> JS 侧 syncTimeoutMs 120s，保证 JS 先放弃、worker 后回收）。按「最后活动」而非「开始时间」计时，避免误夺正在推进的长同步（BGE 加载+全量建库可能很久）。
- **未放宽拒绝矩阵**：同 key 同 syncId 重复 begin 仍拒 `sync-in-progress`；**跨工作区并发仍按原样拒绝**（worker 只有一个槽、而 JS 的 abort 是按 (wsRef,scope) 的，故不能一律让新 syncId 抢占，否则工作区 B 会踩掉 A）。协议帧格式零改动。

### 缺陷修复 · 其他

- **升级弹窗看不到本版说明**（`lib/client.js`）：`bigKey` 原为硬编码 `'2.1.0'` ⇒ 老用户升级到 3.0.0 时弹的仍是 2.1.0 的说明卡。改为**动态取当前版本**（本版有条目就弹本版），以后每个大版本自动正确。
- **多工作区/多会话适配（4 处「单槽」）**：同时跑两个会话时「谁也没法注入」；点进不同工作区时语义模型跟着走。根因是引擎里 4 处状态写成单槽变量（`engine._tierGateHits` 整体覆盖、`mivCache` 只认最后一个 wsRef、`lastIndexDegrade` 读方只判 10 分钟窗、`_lastTierQuery` 无条件覆盖），A/B 交替时互相覆盖。现按会话/工作区分片；旧字段保留为兼容投影，老读取方不受影响。
- 外部贡献者 PR 合并：**#36 / #44 / #46 / #49 / #50 / #53 / #37**（procedure 观测标记、容量计费与原子替换、欢迎向导配置闸、recall 记录截断、原子 rename 重试、白板概览日期匹配、接续 idle 门讨论）。对应 issue **#30 / #35 / #38 / #40 / #45 / #48 / #51 / #52 / #54** 全部处理完毕。

### 内部重构 · 3.0 底层重建八阶段（全部结项）

- **P0** 写入门 + 判据账本 + 注入表达 ｜ **P6A** 注入节奏与措辞 ｜ **P1** 状态提交 + miv 单源 + 并发原子写 ｜ **P6B** `kind` 持久化 + 撤回 + 迁移。
- **P2** 真增量（embedded 真实输入数/复用顺序/引擎身份门）+ 引擎身份与切换状态机。
- **P3** 共同检索融合决策：R1 双显示（绝对分 + #N finalRank；`opts.fusion:'legacy'` 可回滚）+ 词法臂独立。
- **P4** 精排多级 + 有界异步窗口：档位门、入队起算到期不续命、LRU≤16、busy 门、审计。
- **P5** 验收清单（`lib/acceptance-pre.js`：7 必需项 + U1 兼容门 + release-ready 门）。
- **三层注入（C5）**：Tier-0 常驻目录（指引层）＋ Tier-1 下探 ＋ Tier-2 证据；索引未就绪时**显式降级不静默丢弃**。

### 流程

- 发版固定流程四件套：`docs/internal/RELEASE-PROCESS.md`（检查表）＋ `docs/prompts/RELEASE-AGENT.md` 等四份子代理任务书 ＋ `tools/release.mjs`（pre→发布线转换与三道版本标识闸门）。
- README 与用户手册双语按大版本标准改写（for-the-badge 徽章、技术段、3.0 章）。

### 验证

- 全量回归 **106 套件 / FAIL 0 / TIMEOUT 0（182.8s）**（3.0 基线 105 套件；本版新增「索引同步卡死自愈」套件 9 断言）。
- 变异演示：把索引接管分支改回「恒拒绝」⇒ 新套件真红 **PASS 7 / FAIL 2**（T2 实测 `sync-in-progress`、T4 实测 `unknown-sync` + `transport:worker-error`），且 T1/T3/T5 保持绿（证明钉的不是同一件事）；变异后按 SHA256 逐字节还原并复跑 9/9。
- `node --check` 双文件通过；改动文件无 BOM；`py_compile` 双 worker 通过。

---

## [2.5.3] — 2026-09-14 · 水位虚高修复（PR #31，外部贡献者）

- **修复：`provider/id` 前缀式模型 id 的窗口被静默丢弃导致水位虚高**（贡献者 Minervaowl7，PR #31，已合并）。`parseModelWindowsPre` 的 id 字符类不含 `/`，而 `deepseek/deepseek-v4.1-flash`、`z-ai/glm-5.3-flash` 这类 provider 前缀写法很常见 ⇒ 整条 id 行匹配失败、其 `contextWindow` 被丢弃，窗口退化为 fallback 131072。实测真实窗口 1,000,000 的会话被按 131,072 当分母，**水位放大 7.63 倍（12.8% 显示成 98%）**，未达阈值即误弹接续确认卡。
- 配套补齐 PR #31 第二半：id 行存在但格式仍不被识别（带引号/含空格/中文等）时**重置 `currentId`**，避免紧随其后的 `contextWindow` 被记到上一条模型头上——静默错配比"读不到"更危险（读不到只退化为 fallback，错配会给出偏小的窗口使水位漏报）。

---

### 缺陷修复

- **开启「无人值守模式」的用户切工作区整个失灵**（面板恒显示启动目录、今日日志 0、注入报"当前会话未绑定工作区"）：`resolvePaths` 的防漂移锁是**全局**的——`state.ws` 一旦确立就被永久钉死，所有会话的解析都被拉回首个工作区（终端用户只读诊断实证，判 C 类）。现改为**按会话锁定**：每个会话首次解析出有会话身份依据的工作区时记入本会话运行时，只防**本会话内**的 cwd 漂移（设计本意保留），不再跨会话污染；未开启该模式的用户行为不变。
- **面板白板/账本恒显示「最近活跃会话」的工作区**：`handoffPanelData` 收到 sessionId 却只用于水位，白板/账本/归档全部取全局单值。现按 sessionId 解析——查看哪个会话就显示哪个会话的白板。
- **会话经 workspaceId 创建时 header.cwd 缺失，静默回退到 dsh 启动目录**：新增按会话身份的回退链（workspaceRegistry 的 sessionIds 反查 → 持久化会话日志首行 cwd，头帧解码防 Node 22 崩溃，带缓存零热路径开销）；全部落空时如实返回 `wsBound:false`，面板显示「当前会话未绑定工作区」而不是错误路径下的空内容。
- **宿主刚重启、面板先于任何会话活动打开时误报「白板未启用」**：`handoffPanelData` 补配置加载守卫（`handoffEnabled` 出厂默认 false，未加载配置时按默认值误判）。

### 验证

- 新增 `smoke-test-wsfix-pre.mjs` **16 断言**：双实例（无人值守开/关）对照——按会话解析互不污染、会话内漂移保护保留、registry/持久化头两级回退、未绑定诚实返回、无 sessionId 全局调用方兼容、默认配置零影响。
- 全量回归 71 套件 0 失败；`node --check` 双文件通过；无 BOM。

---

## [2.5.1] — 2026-09-13 · Node 22 巨型会话文件宿主崩溃修复（PR #29）

### 缺陷修复

- **DSH Desktop 0.5.10（Electron 内置 Node 22.22.1）下，装上本插件后 dsh web 启动 60–155 秒必崩**：每日兜底巡检 `scanPluginSubagentSessions` 会对 `~/.dsh/sessions` 下每个会话**全量解压** zstd，Node 22 的实验性 zstd 在解压巨型会话文件（数 MB 压缩、数万帧）时直接令宿主进程崩溃（crashpad 报 `not connected`，无 JS 异常可捕获）；同样文件在 Node 24 下正常。社区贡献者 **fei009009**（PR #29，已合并）定位并修复：新增 `decodeZstdFramesHead`（只解前 8 帧 / 4MB 即停），扫描判定只需首帧附近的 header 与 subagent descriptor；全量解码保留给确需全文的路径。
- **同类全量解压路径一并加固**：`waterWindowForSession`（切会话时从磁盘推导模型/窗口）改为头帧解码（前 32 帧 / 8MB——request/header 与 request/context 都在会话开头），与巡检扫描同防（PR 作者在遗留建议中指出）。

### 验证

- `smoke-test-subagent-gc-pre.mjs` 新增 **G13**：帧数在上限内头帧解码=全量解码 / `maxFrames=1` 只解首帧 / 前 2 帧即可完成扫描判定；`smoke-test-water-hard-trigger-pre.mjs` 新增源码反向锁（`waterWindowForSession` 不得回退全量解压）。全量回归 70 套件 0 失败。

---

## [2.5.0] — 2026-09-13 · 水位口径对齐官方压缩 · 接续序号持久计数器

> 覆盖：v2.4.2 遗留的两项判据修正（NEXT-VERSION-TODO 改点 1/2）+ 发版流程外包（改点 3，纯文档）。水位触发不再"刚过半就接续"；接续序号不再错乱。**`autoContinueEnabled` 出厂默认仍为关**——等实机验证新口径后再决定是否翻回。

### 变更 · 水位判据口径（改点 1）

- **正常触发线与官方压缩同坐标系**：分母改为**官方声明窗口**（provider 自报过硬限时取二者较小值），不再把「预留输出」（本机 384,000）从分母里扣掉。阈值 0.75 的触发点从 ≈46 万 token 后移到 ≈78.6 万（1,048,576 窗口），与官方"约 80% 才压缩"站在同一条线上。
- **新增预测性硬墙判据**：`estTokens + reserve > 判定窗`（下一次请求必被 provider 拒绝，即实测 400 事故的复现边界）时**立即硬触发**，不等比例线；compaction / CONTEXT_WINDOW_EXCEEDED 两个既有硬触发不变。
- **reserve 退出分母**，只保留两个职责：「距硬墙余量」展示（硬限 − 预留）与上面这条硬判据。水位 / ring / 触发比例三者同分母，确认卡与面板不再各说各话；反向锁（`water-hard-trigger` 套件）断言"不得把 reserve 计入分母"。
- 大预留路由说明：本机这类 reserve=36.6% 窗口的路由，硬墙点（≈66.5 万）会先于 0.75 比例线（≈78.6 万）到达——那是"下一步必 400"的最后一格，不是浪费；常规路由（reserve < 25% 窗口）仍由比例线先行。
- 设置页阈值提示与接续确认卡文案同步改为官方窗口口径（中英双语）。

### 变更 · 接续序号（改点 2）

- **`contSeq` 改持久计数器** `~/.dsh/memory/cont-seq.json`：全局单调递增，**换工作区接续不重复已有序号**（byWorkspace 记账）。旧口径（数 handoff 目录里 prev-session 包文件数 +1）在落盘失败 / 跨工作区 / carry 复用时会重复、跳号或为空——为空即 rename 被跳过、新会话标题退回自动生成（实机两次观察到）。
- **分配与落盘成序**：先分配序号、再写转写包；**包落盘失败回滚计数器，不跳号**。
- **兜底链**：包已分配 → 持久计数器 → 计数器缺失时从历史「接续 #N / Cont.#N」标题解析最大值（兼容老数据）→ 旧文件数口径 → 1。`contSeq` 恒非空，宿主与浏览器两条 rename 路径都不再被跳过；浏览器路径 rename 失败不再静默（console.warn 可见）。

### 流程（改点 3，纯文档）

- 发版流程外包子代理固化：`docs/internal/RELEASE-PROCESS.md` 顶部新增**角色分工**（主对话=决策者，只做开闸/放行/处置；子代理=执行者，出错即停，回报 `{ ok, version, pre_sha, rel_sha, tag, npm_latest, failed_step, error_tail }`）。
- 新增任务书：`docs/prompts/RELEASE-AGENT.md`（发版执行）、`REGRESSION-AGENT.md`（全量回归）、`DOCS-AUDIT-AGENT.md`（双语对账）、`TRACE-PATROL-AGENT.md`（痕迹巡检）。

### 验证

- 全量 smoke **70 文件 0 失败**（新增 `smoke-test-contseq-pre.mjs`：持久化 / 跨工作区不重号 / 落盘失败回滚不跳号 / 标题扫描兜底 / 重启后递增，20 断言）；`water-hard-trigger` / `water-window` / `water-step` / `autocont-host` / `continue-host` / `continue-chain` / `handoff-anchor` 全绿；`node --check` 双文件通过；改动文件无 BOM。

---

## [2.4.2] — 2026-09-10 · 自动接续改为出厂默认关闭

> 一行默认值变更 + 一把反向锁。目的：在触发判据尚未与官方压缩口径对齐之前，不让公开用户被过早接续白白消耗 token。

### 变更

- **`autoContinueEnabled` 出厂默认 `true` → `false`**。原因：现有水位判据把该路由的**预留输出**从分母里扣掉（`effectiveWin = win − reserve`，本机 1,048,576 − 384,000 = 664,576），实测「上下文刚过半」即触发，而官方约在 80% 才压缩 —— 早约 45%。想用的人可在「白板 / 接续」页签手动打开。
- **老用户已落盘的显式值不受影响**（只改默认值，不改已有配置）。
- 新增**反向锁**：`smoke-test-autocont-host-pre.mjs` 断言出厂默认必须为 `false`，防止在判据修好之前被悄悄翻回。

### 待办（下一版，本版不含）

- 水位判据口径（改为与官方压缩同坐标系、`reserve` 只用于"距硬墙余量"与硬触发）与接续序号（改持久计数器）两项，已记录在 `docs/internal/NEXT-VERSION-TODO.md`。

### 验证

- 全量 smoke 69 文件 0 失败；`autocont-host` **71/71**（含新增反向锁）。

---

## [2.4.1] — 2026-09-10 · 接续闩锁 · 面板状态修复 · 界面路径表锁 · 版本标识同步

> 覆盖：自动接续重复建会话（闩锁）、接续确认卡状态残留、水位双口径渲染缺失、界面侧内部重构（路径表一致性锁 + 写配置单一出口 + 语义刷新去重）、发版流程固化两笔（CHANGELOG 与软件内版本标识必改）。

### 缺陷修复

- **已接续的会话被再次接续（重复建窗口）**：旧实现只有 30 分钟冷却，冷却一过、水位仍高即再次 arm。新增**已接续闩锁**（`~/.dsh/memory/auto-continue-done.json`，以 session id 为键、落盘、重启有效）：宿主路径在交接材料投料成功后落闩，浏览器路径在新会话真建成后落闩，**失败不落闩**以便重试；并按 diag 证据预置一条既有记录。
- **确认卡状态残留**：宿主已完成接续后，卡片仍停在「同意接续 / 拒绝」并与「✓ 已自动接续到新会话」并存 —— 两个分支先清 `acConfirm` / `acCd`；`lastOk` 加 10 分钟有效期（宿主状态是全局单值，不设期限会挂到每个窗口）。
- **水位双口径那一行永不渲染**：客户端漏拷贝 `ring` / `wall`，已补。
- **armed 串窗口**：`autoContinueState` 改为按 `sessionId` 过滤（取不到 id 时 fail-open），不再在别的窗口弹「本会话水位已达 x%」。

### 内部重构（界面半边，功能零变化）

- 路径表引入唯一前缀常量 + **一致性锁** `tests/smoke/smoke-test-api-paths-pre.mjs`（客户端路径 ⊆ 宿主路径、宿主独有仅白名单两条、表外零裸字面量、注册键在表内）。
- 写配置 4 条路径收敛为单一出口 `saveConfigPatch()`；10 处逐字重复的语义状态刷新收敛为 `refreshSem()`。
- 修掉 `smoke-test-m53-pre.mjs` 的顺序敏感 flake（固定 `sleep(900)` → 有界轮询，断言口径不变）。

### 流程（本次固化）

- **发版必改 CHANGELOG**；**发版必同步软件内版本标识**（应用内更新说明字典、界面指纹行、`package.json.version`）。
- `tools/release.mjs` 增加校验：以上任一项与新版本号不一致即**拒绝构建**——避免检测更新时仍拿旧版本号去比对。

### 验证

- 全量 smoke 69 文件 0 失败；`autocont-host` 70/70、`continue-chain` 63/63；改动文件 `node --check` 通过、无 BOM。

---

## [2.4.0] — 2026-09-10 · DSH 0.1.5 实机核验修复 · 水位按路由额度 · 记忆容量口径重做

> 覆盖：0.1.5 三项实机缺陷、记忆容量口径重做（字符/文件上限）、Python 引擎贯通修复与向导常驻、接续体验与权限继承、**水位判据按「该会话当前模型」的预留额度自适应**、压缩/溢出即接续、接续材料认会话。

### 缺陷修复（实测于 0.1.5-rc.1 的 live 宿主）

- **自动接续静默失效（严重）**：0.1.5 起 `SessionPromptRequest.requestId` 为必填（客户端铸造的用户消息身份，落到 `source.rpcId`）。宿主侧兜底接续漏传该字段时，官方在 `createUserMessage` 处抛普通 `Error`，并被包装成**误导性的** `session/agent-busy / "prompt rejected"` —— 现象是**新会话建出来了、但交接材料从未送达**（实测 14:02 接入生成的会话只有 314 字节头部即停更）。现补传 `randomUUID()`，并透出官方藏在 `details.reason` 里的真实原因，避免再出现无法排查的一句 "prompt rejected"。
- **`_agentSvc` 恒为空 → `restoreLastAgent` 永久失效**：0.1.5 移除了单数服务键 `ctx.agent`，Agent 注册表改名为 **`ctx.agents`**（`AgentRegistry`）。旧写法使定时兜底每小时刷 `restoreLastAgent: svc missing … agent=false` 且永不恢复。现先取新键、保留旧键兜底以兼容 0.1.4 及更早。
- **诊断日志被会话回放刷屏**：DSH 载入/观测历史会话时会对每段历史都走一次 accept，而这些 runtime 从未 `capturePaths` → 同一原因一次性刷出上百行（实测单次回放 288 行；最近 6000 行日志里 2976 行是 drop，占近半）。现在同一 drop 原因按 30 秒窗口限流：窗口内只写首条并附 `runtime key`（可定位是哪个会话），其余仅计数。

### 记忆容量与水位检测（第二轮实机修正）

- **整理后复查改为"按实际文件大小迭代、有界重试"**：旧实现只压一轮就复查，而单轮缺口是按"容纳本次写入"估算的 —— 折叠产物、`## 日期` 标题行开销会让实际结果偏小，于是出现"压缩确实成功（折叠块已写入）、复查却不过、工具还把**成功标识** `folded` 当成失败原因报出来"的怪象（实机踩到）。现在每轮都用**重新测量的实际文件大小**算缺口，复查不过就再来一轮（最多 3 轮）；失败时返回**真实**原因（`still-over-capacity` / `compact-made-no-progress`），不再复用成功标识。
- **容量检查计入追加开销**：`capacityCheck` 现在把 `'\n## YYYY-MM-DD\n'` 标题行（约 15 字符）计入，此前会低估导致边界判断偏移。
- **取消 pre-step 水位检查的 5 秒节流（默认 `minGapMs` 5000 → 0）**：旧默认使"两次 pre-step 间隔 <5 秒即整段跳过"（不测量、不 arm），而官方自动压缩挂在**每个** `agent/pre-step` 上、没有任何节流。**模型越快、单步越短，被跳过的概率越高** —— 实测 DeepSeek-V41-Flash 下单步常低于 5 秒，于是官方永远抢先压缩、自动接续从不触发。本函数开销很小（`tokenMeter.measure()` + 最近 64 条会话事件扫描），省这点开销不划算；`minGapMs` 仅保留给测试注入。

### 子代理模型与思考强度（0.1.5 agent 自定义）

- 设置页「子代理模型 / 思考强度」：模型与推理档位（`off` / `low` / `high` / `max`）统一经 0.1.5 的 `SubagentStartRequest.agentOptions` 下发给子代理（时段总结 / 问候 / 自动沉淀 / 蒸馏），**不影响主对话**；留空跟随路由与模型默认。
- 服务端对强度做白名单过滤（DeepSeek 适配器口径 `off|low|high|max`，默认 `high`），非法值直接不下发，避免 `UNSUPPORTED_REASONING_EFFORT` 触发子代理 30 分钟熔断。
- 补回归锁：`prompt` 必带非空 `requestId`（`smoke-test-autocont-host-pre.mjs`）。

### 记忆容量口径重做（新记忆不再被堵在外面）

- **写入预算由「当日写入量」改为「文件容量上限」**：旧口径下"当天写得多"就会撞墙——而压缩对象只有"今天之前"的记录，当天记录被无条件保留，于是可回收集合为空、直接拒绝写入，**必须跨天才自解**（实测：一天写入 8 条约 8,700 字符即触发）。现在只看"写入后总字符数是否超过上限"，超出先自动整理腾位，整理后仍超才拒绝。
- **单位统一为字符**：旧实现记账用字符（`String.length`）、压缩配额用字节（`rec.byteEnd - rec.markerByteStart`），同一个 3000 在中文内容下差约 1.44 倍；且 legacy 文本路径用字符、anchor 路径用字节，开不开 anchor 有效配额还会跳变。现已全部统一为字符。
- **整理改为"先折叠、后退归档"**：超出容量时先把较早内容交给 AI 折叠成要点留在主文件（原文同时归档），AI 不可用才退回整条归档。**要点留在语料里**——不再像纯归档那样"移出索引即被遗忘"。
- **保护窗口 + 硬底线**：最近写入的 2000 字符不参与回收；硬底线是"至少保留最新 1 条"。旧实现"今天记录无条件保留"正是堵死的根因，已移除。
- **节流只限制 AI 折叠，不阻止整条归档**：否则短时间内反复超容量时仍会拒绝写入。节流按层独立（旧实现是单变量，压过用户级会连带节流项目级）。
- **修复重复实现**：`compactAnchoredLayer` 原有 **3 份逐字节相同的实现**（类体同名方法后者覆盖前者，只有最后一份生效），改前两份会静默无效。已合并为一份。
- **报错不再含糊**：旧文案把三种不同原因压成"（刚压缩过或 AI 不可用）"，实测会把使用者直接带偏。现在区分「锚点文件脏 / 无可回收内容 / 折叠与归档都失败」并给出相应处置建议。
- **新增设置项** `noteCapacityChars` / `userCapacityChars`（默认各 12000 字符）——与「注入预算」`injectBudgetChars` 是两回事：前者管文件本体大小，后者管每轮往上下文注入多少摘要。

### Python 引擎「装了用不了」贯通修复

- **配置写错位置（致命）**：向导把 `embedding-config.json` 写到 `<dsh-home>/memory/semantic/`，而本线 worker 读的是 `<dsh-home>/memory/semantic-pre/`（`worker_semantic_pre_v1.load_embedding_config_from_env`）—— 文件写进了**引擎从不读取的目录**，等于没有配置。现写规范路径（发布构建统一把 `semantic-pre` 折成 `semantic`，两线同源）。
- **配置缺 `provider` / `modelDir`（致命）**：向导原先只写 `gpu` 一个键。`load_embedder` 对未知 provider 直接抛 `unknown embedding provider`，int8 分支还强制读 `config['modelDir']`（缺失即 `KeyError`）。现模型下齐后回写 `provider`（`bge-m3-onnx-int8-pre-v1`）、`modelDir`、`onnxFile`、`dimension`，并与既有键做 read-modify-write，不覆盖引擎自管的 `search` / `activationPolicy` / `activationEmitMode`。
- **onnx 落位与 worker 默认路径错配**：向导下载是平铺的 `models/model_int8.onnx`，而 worker 默认按 `modelDir/onnx/model_int8.onnx` 找。现显式写入 `onnxFile: 'model_int8.onnx'` 对齐平铺布局（tokenizer 五件同在该目录根，`AutoTokenizer.from_pretrained(modelDir)` 因此可用）。
- **`depsOk` 探针与安装清单不同口径（致命）**：探针 `import transformers, onnxruntime, torch`，而 `PIP_DEPS_CPU` 从不安装 torch —— `depsOk` 恒为 false，UI 的"全部就绪"**永不出现**。现探针与 int8 档真实依赖同口径（`transformers` + `onnxruntime` + `numpy`，numpy 随 onnxruntime 装入）。
- **就绪判定新增 `configOk`（消除假绿）**：引导卡此前只看 onnx/tokenizer 是否下载齐全，配置坏掉也照常显示完成。现要求配置里的 `provider` / `modelDir` / `onnxFile` 指向磁盘上真实存在的模型与 tokenizer（按实际可加载口径 —— fast 路径有 `tokenizer.json` 即可，缺 `sentencepiece.bpe.model` 不算坏），"全部就绪"才亮起；模型在而配置没指过去时给出可操作提示。
- **安装向导入口常驻**：向导原先只在"资产未就绪"时自动弹出 —— 已经装好的用户反而**无处可点**（想重装、想换模型布局都进不去）。现设置页语义引擎区块常驻一个「🧩 安装向导」开关，随时可开可收；已就绪时打开复用同一套下载/校验步骤。

### 接续体验与权限继承（实机取证修复）

- **刷新仪式不再静默**：接续前的「刷新白板/账本」由浏览器侧执行，此前 `skipped` / 抛错一律被吞掉 —— 用户看到的现象是"点了接续什么也没发生、旧会话毫无动静"。现跳过、失败、超时都回报一句原因，接续本身照常继续（fail-soft 但**可见**）。
- **宿主重启后会话 id 可回退**：刷新仪式用的 `refresh.sessionId` 取自纯内存的 `_lastAgent`，宿主重启后要等下一次 pre-step 才重建；窗口期内它为空串 → 仪式被静默跳过（实测：旧会话在接续前后**零写入**，全文检索无 `[接续前刷新仪式]`）。现内存态为空时按会话日志 mtime 回退取最近活跃会话（5 秒缓存，优先普通会话目录），重启后立刻接续也能刷到最新材料。
- **接续继承旧会话的权限预设**：官方 `session.create` 入参只有 `{workspaceId, cwd, sessionId, agentPreset}`，**没有权限字段** —— 新会话一律走 `PermissionPresetService.pinInitialPermission()` 落 settings 的 `permission.defaultPreset`。于是接续出来的新会话丢掉旧会话的完全权限，静默运行每一步都要批准（实测：旧会话开局 41 秒后即升到完整权限，新会话则回落 `workspace-write + ask`）。现在建会话后按延迟重试取到该会话的 Agent，用 `current(session)` / `set(session, name)` 把旧预设套上去；拿不到就 fail-soft 并记诊断。
- **两条接续路径的行为对齐**：一键接续（浏览器侧建会话）与宿主兜底接续（浏览器关着时宿主直调官方会话服务）此前**行为不同** —— 宿主路径既不做刷新仪式，也不继承权限。现宿主路径补上刷新仪式（先让旧会话刷 PLAN/账本、轮询材料指纹变化或超时，再组装交接材料；只在 `armed.sessionId` 明确时注入，同一旧会话 10 分钟内只注入一次），并改为**按会话 id 从 agents 注册表取旧会话**（`_lastAgent` 重启后可能为空）；浏览器路径补上权限继承（新增 `handoff-permission` 端点，投料前先试一次、投料后再重试，尽量让新会话**首轮**就已继承）。
- **回退只认普通会话目录**：刷新仪式的会话 id 磁盘回退原本可能选中裸 uuid 目录（子代理会话），把仪式注进子代理等于白做还会污染它的上下文。现只认 `session-` 前缀目录，取不到就返回空串、由上层明确报"无刷新目标"。

### 水位口径重做：按路由预留额度算水位 + 压缩即接续 + 接续材料认会话（实机取证）

**现象**：官方压缩又一次抢在 75% 接续之前；同时在另一条路由上「自动接续」明明 armed 过，却从没真正跑完，用户侧的观感是「接续从来没有发生过」。

**取证一 · 阈值不可达（deepseek 路由）**（会话 `session-40727a84…` 的 v3 日志）：`assistant/attempt` 里存着 provider 的 400 原文 ——
`This model's maximum context length is 1048576 tokens. However, you requested 1050044 tokens (666044 in the messages, 384000 in the completion).`
即 **请求里含路由预留的输出预算 384,000**，消息实际只能用到约 **664,576**（= 1,048,576 − 384,000）。而旧阈值 `0.75 × 1,000,000 = 750,000` 比它**还高 85,424** ⇒ 这条路由上**永远不可达**；官方自己的 80% 线（800,000）同样不可达，只能靠 400 溢出兜底触发压缩。

**取证二 · 预留额度随路由变，「能不能摸到 75%」也随之变**（逐会话扫描 `request/header.config.maxTokens`）：

| 路由 | 预留输出 | 消息可用上限 | 官方小圈理论上限 |
| --- | --- | --- | --- |
| glm-5.3-flash | 128,000 | 920,576 | 92% |
| deepseek-v4.1-flash-expires-on-0910 | 256,000 | 792,576 | 79% |
| deepseek-v4-flash / deepseek-flash | 384,000 | 664,576 | **66%** |

实测印证：`session-de10b34f` 走 glm 时小圈确实爬到 **80.1%**（`input 5,262 + cacheRead 796,160 = 801,422`），紧接着就被官方压缩（0.8 × 1e6 = 800,000 线）；而走 deepseek 的 `session-40727a84` 小圈**卡在 64~66%** 就撞 400。**这解释了「以前见过 75%、80%，现在只有 66%」——不是计量漂移，而是路由换了、额度天花板换了。**

**取证三 · 接续触发了，但死在 prompt 上**（诊断日志，今日）：`14:01:16 water level advisory: ratio=0.75 tokens=752959/1000000` → `auto-continue armed` → `14:02:06 deadline reached, executing host-side` → **`hostAutoContinue error: prompt rejected`**；`14:51:17` 再来一次（`0.76`，`759034`），同样下场。所以「接续从来没有发生过」的真因是 0.1.5 的 `requestId` 必填（见上文缺陷修复）——**与阈值是两条叠加的独立缺陷**，不是同一件事。

**修复**：
- **分母**改为「窗口 − 预留输出」，预留取自**该会话自己的**请求头 `config.maxTokens`（随路由变动，不再假定 384,000）＝消息真实额度；取不到预留的会话原样用窗口。
- **分子不做任何系数修正**（**更正**：曾一度加入「本地计量偏乐观 2×」的校准系数并落盘，**判错了、已撤除**）。实测压缩前最后一条 `usage.totalTokens = 660,728`，而 provider 8 秒后报 `666044 in the messages` —— 差 0.8%，**本地取数与官方小圈/dsh-context 同源且本来是准的**；先前看到的 `316,610` 是**压缩之后**的读数（被误当作压缩前）。
- **判别算式**：旧阈值 `0.75 × 1,000,000 = 750,000` 比消息实上限 `664,576` 还高 **85,424** ⇒ 永不触发；新阈值随路由为 `0.75 × (1,000,000 − 预留)`（deepseek 384,000 → 462,000；glm 128,000 → 654,000），都落在各自硬墙之前。
- **压缩/溢出即接续**：`compaction/*` 事件与 `CONTEXT_WINDOW_EXCEEDED` 都升级为**硬触发** —— 命中即触发接续（按 seq 去重避免重复触发），同时补写交接账本。
- **接续材料认「被接续的那个会话」**：`buildPrevSessionPack()` 原先只认 `this._lastAgent`（最近活跃的 agent），而自动接续要交接的是 `armed.sessionId` —— 二者可以不是同一个会话。实测 `14:54:30`：armed 是 `de10b34f`，却把 `1f621132` 的转写、provider、model、思考档位当成接续材料（新会话还会被 `selectModel` 套错模型）。现改为**显式旧会话优先、`_lastAgent` 仅作回退**；宿主路径传 `armed.sessionId`，一键接续把来源会话 id 经 `handoff-continue` 端点传入。
- **重启不再把历史压缩当成「刚刚发生」（实机事故修复）**：硬触发的去重状态（`lastCompactionSeen` / `lastOverflowSeen`）原本只存在内存里，宿主一重启就归零 —— 于是**每次重启都会把会话里那条历史 compaction 当成新事件**，在完全不到阈值的水位下武装自动接续（实测 17:50 重启后 0.7 分钟即 `armed`，当时水位只有 48%，还顺手写了一份空壳账本）。现改为：每个会话在**本进程内首次被观测时只建立基线**（把启动前已存在的 compaction/溢出 seq 记为「已见」），其后才按 seq 前进判定。
- 水位记录新增 `measuredRatio / reserve / windowRaw / hardTrigger`，面板与 diag 都能看出「比例是算出来的还是撞出来的」「分母扣掉了多少预留」。

**回归**：新增 `tests/smoke/smoke-test-water-hard-trigger-pre.mjs`（27 条：真实错误文本解析、请求头预留额度、compaction 全历史扫描、源码守卫、空/畸形事件不抛错）；`smoke-test-autocont-host-pre.mjs` 增补 **A8**（7 条：材料来源会话的行为锁 + 「显式旧会话优先于最近活跃 agent」的反向锁）。

## [2.3.1] — 2026-09-10 · 适配 DSH 0.1.5 会话数据格式 V3

### 兼容性修复

- **会话日志 V3 适配**：DSH 0.1.5 起会话持久化迁移到 `session.v3.jsonl.zstd`（旧 `session.jsonl.zstd` 保留但停止更新）。水位推导（模型/窗口/contextWindow 取数）与子代理痕迹回收改为**按修改时间择新解析**，两代命名共存兼容 —— 修复前会读到停在迁移时刻的旧快照，0.1.5 之后新建的会话更会直接读不到。
- 解析器实测兼容 V3：1835 行 0 失败；V3 已消除流式 chunk 事件（旧格式 2400+ 条），解析更轻。

### 体验修复

- 反思提示强化：明确要求「呈现后**必须**调用 `memory_reflect` 落盘」，避免只呈现不落盘导致提示在后续轮次重复出现。

---

## [2.3.0] — 2026-09-10 · 分层语义唤回 · 时间臂 · C3 召回 · M8 默认启用

> 覆盖：分层语义检索、时间检索臂、C3 语义召回、主动联想截断修复、四层接续、M8 三层记忆默认启用、证据链修复、子代理生命周期与自动接续稳定性修复。

### 稳定性修复

- **子代理生命周期**：宿主 context 卸载（重启/禁用）后，残留定时器与面板请求不再尝试创建子代理 —— 消除 `cannot create effect on inactive context` 报错刷屏；同类竞态只记一条诊断日志。
- **自动接续提前布线**：水位在 pre-step 测量后即挂接续倒计时（此前只在轮末 arm，长回合中官方压缩先触发导致接续从不触发）；倒计时到期若回合仍活跃则自动推迟，不打断进行中的对话。
- **子代理回收抗占用**：Windows 下会话目录被占用导致 `rename` 失败时改为退避重试，仍失败则跳过留待下次，不再刷屏。
- **Python 引擎安装**：修正 BGE-M3 模型仓库名（原仓库不存在导致 HTTP 401），补齐 tokenizer 5 件，就绪判定改为模型与 tokenizer 全齐。

### 记忆检索 · 分层语义唤回（OpenViking 式）

- **L0 摘要与索引**：每条记忆生成约 93 字符摘要（压缩约 1:7），检索默认只返回 L0 列表（含 id/score/match_reason），按 `expand="mem_xxx"` 按需展开原文，不串条。
- **语义臂接入 recall**：C2 内置语义引擎（e5-small q8，约 130MB）对 L0 摘要编码——修复此前"全文进 embedding 超 512 token 被截断"的有损问题。
- **rank-space 融合（RRF，k=60）**：词法 + 语义 + 时间 三臂并行倒数排名融合，取代旧的 minmax 归一化（旧方案分数随候选集漂移、候选 ≤1 时退化为常数、矮子里拔将军）。
- **时间检索臂**：支持「上周 / 三天前 / 上个月 / 最近 N 天」等中文时间表达，软性提升命中时间范围的记忆；查询不含时间词时零行为变更。
- **C3/Python 档语义召回**：暴露 Python worker 已有的 `dense_search` 为召回入口，C3 档（BGE-M3）同样参与召回排序；`auto` 档择优（Python 可用则 C3，否则 C2）。

### 主动联想 · 决策层

- **修复 QueryPlan 词项截断**：从"按字典序截断"改为"按来源权重降序保留（trigger 1.0 ＞ user 0.8 ＞ tool-result 0.6 …）"，高权重词不再被低权重词挤掉，主动联想召回更准。

### 跨窗口接续

- **四层交接材料**：白板 / 账本 / 近期线程 / 完整转写（按需 read），改为「按需取用而非通读」，不再要求"接续前先 read 转写"。
- **账本权重化截断**：四段赋权（失败原因 .35 ＞ 下一步 .30 ＞ 目标 .20 ＞ 状态 .15），预算不足时从最低权重段起截，避免高价值段被整段截掉。
- **写入侧修复**：账本双标题重复、白板退化为日志（老化处理）。
- **接续阈值 0.75**：抢在官方压缩阈值 0.80 之前完成交接，水位测量在 pre-step。

### M8 三层记忆（默认启用）

- fact（事实）/ episodic（经历）/ procedure（技能）三层 store，配「记忆中枢」页签。
- **Fact 元数据**：时间三价（occurredAt / mentionedAt / ingestedAt）+ 认识论状态（fact / observation / directive）+ 趋势（new→stable→stale），向后兼容旧数据。
- **记忆重要性权重**：由证据聚合（跨会话重现度、成功/复用、纠正率）生成，作为加权因子接入检索排序。

### 证据链

- 六类 evidence（seen / read / cite / reuse / success / correction）落盘与聚合。
- **修复 correction 归因**：从"需用户消息含完整 32 位 memoryId"（几乎不可触发）改为"归因到最近被 cite/read 的记忆"，单条归因、保留 cite。
- **修复 success 时间戳缺陷**：事件时间戳在 `event.ts`（顶层无 `ts`/`createdAt`），旧写法恒为 0 → success 证据链结构性断裂（恒为 0）；改为与选择器同口径取值。

### 修复

- **P0 静默失效**：`readdirSync` 未导入 → importance 管道全程失效且被静默 catch 吞掉；补导入 + 降级加 diag。
- **设置页「自动记忆引擎」分区标题空白**：`sectionLabels.secSemantic` 键名错误 → 改为 `sectionLabels.semantic`。
- **bge-m3 仓库名**（issue #27，原 `-int8` 仓库不存在 → HF 401）；**tokenizer 五件套补齐**（issue #28）。
- **子代理兼容**（DSH 0.1.2 in-process 用 `localAgent` 而非 `agent`）+ `withTimeout` 兜底（防 result 卡死泄漏）。

### 已知限制（本版仍存在）

- 词法检索为全量扫描，无倒排索引（记忆上千条后才需优化）。
- C3/Python 召回需先在设置页安装 BGE-M3 模型（约 563MB）。
- `autoConsolidateCooldownMinutes = 0` 会回退为 30（`0 || 30`），与直觉不符，后续版本处理。
