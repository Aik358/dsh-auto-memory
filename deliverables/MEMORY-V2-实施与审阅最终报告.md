# dsh-auto-memory 记忆架构 Memory V2 实施与多模型审阅最终报告

- **生成日期**：2026-12-26
- **仓库与分支**：`D:/dsh-auto-memory`，分支 `release/3.4.10`
- **改造前原始基线**：`58b0e887`（`fix(injection): M6 尾注 pre-step 独立投递...`）
- **最终代码检查点**：`fc9b9492`（及随后的报告归档 commit）（完整提交列表见第二章，均已本地提交，**从未 push**）
- **约束执行声明**：全程未 push 远端；未改动宿主 `app.asar`；未自动执行任何存量事件的批量暂停、关闭或删除；设置页提供一键切换与回滚面板。

---

## 一、执行摘要与总体结论

### 1. 我们解决了什么问题
原有记忆体系存在四个结构性痛点：
1. **多源写入各自为政**：`memory_log`（日报日志）、`memory_note`（项目笔记/时间戳交接账本/PLAN）、`memory_event`（事件库）同时承载状态，提示词还同时命令模型「每次必须写 memory_log」又「事件是唯一真相源」，导致模型双写、漏写、写冲突。
2. **时间戳账本泛滥与反向污染**：每次交接/水位越阈都新建一篇 `handoff-YYYYMMDD-HHMMSS.md`，真实工作区累积了 **927 篇以上**账本原件；手写 PLAN/账本又会反向覆盖事件四段，造成「文件说一套、事件说一套」。
3. **一键接续重且慢、易卡死**：旧 `legacy_ritual` 要先开旧窗口跑一轮 LLM「刷新仪式」写 PLAN 和账本，超时后还改不动旧窗口、跨窗口状态互相覆盖（例如 `saveConfig` 用内存旧值覆盖磁盘新值）。
4. **改动面大却无后悔药**：新路线一旦默认开启，老用户升级后若不喜欢无法一键切回，或者切回旧路线后新写的随记「隐身」找不到。

### 2. Memory V2 落地的核心架构
- **唯一真相源收敛到事件（Event Store）**：任务目标、当前进展、踩坑、下一步都归于事件的 `sections` 与 `checkpoints`；PLAN 白板、交接视图改为事件的**只读投影**。
- **新增「未归属随记收件箱」（Inbox）承接无明确归属的碎片记录**：`memory_log` 不带 `eventId` 时默认写入 `inbox/inbox-records.json`（返回 `recordId`），**不再自动新建空壳事件、不再污染日报**；确认归属后用 `memory_event(action="append", eventId, inboxRecordId)` **两阶段幂等认领**归入目标事件。
- **统一写入规则与工具描述（SSOT）**：`lib/memory-prompt-policy.js` 统一生成规则与工具描述；保存设置后**立即刷新**已注册工具的 `description`，无需重启宿主；切回 `legacy` 精确恢复原始内联字面量。
- **只读投影与短卡接续**：`projectionMode` 默认 `event_views`，交接直接写事件检查点（同时增量更新非空四段、约束和四类感知），不再批量制造时间戳账本；`continueDeliveryMode` 默认 `compact_card`，免旧刷新仪式、直接投递 ≤2400 字带一次性 token 的短卡到新窗口，且支持手动 `forceNew` 绕过 completed 闩。

### 3. 最终裁定（基于代码验证 + 多模型独立复审 + 隔离压测）
- **当前代码可以交付使用**，推荐默认路线（统一 V2 预案）在常规使用和回滚切换下表现稳定；同时**保留全部可切换开关**，用户任何时候都可以在设置页一键采用 V2 或切回旧路线。
- **老用户升级后再切回旧路线，数据会不会丢或隐身？**
  - **数据会不会被删除或覆盖？——不会（NO）。** 旧 `handoff-*.md` 账本原件零移动、零覆盖、零删除；Inbox 随记与事件检查点都是 append-only 持久化。正经 Astra 用 127 事件 + 930 篇历史账本逐字节比对，**930/930 原文完全一致**。
  - **正常切回旧路线后，新写的随记和新交接会不会找不到（隐身）？——不会（NO）。** 即使在全 `legacy` + 关闭 Inbox 提示下：① `memory_recall` 的统一检索与 legacy 词法检索（`memory`/`all`）**都会搜到 Inbox**，支持 `rec_xxx` / `inbox:rec_xxx` 下钻，10,001 条大基数下也能召回最老记录；② `legacy_files` 下 `refresh()` 和 `refreshEventStatePre()` 会把比旧账本新的事件交接**只读合并进内存快照 `latestHandoffText`**（不在磁盘新建垃圾账本）。
  - **必须诚实说明的边界（不是数据丢失，而是「文件不回填」的设计取舍）**：
    1. **切回旧路线不会立即重写磁盘上已有的 `PLAN.md` 和旧的 `handoff-*.md` 文件**。磁盘旧 `.md` 文件可能落后于事件的最新检查点。设置页回滚按钮已明确改名为「**一键切回旧路线（不回填文件）**」并加上提示，告知模型和用户「优先核对当前任务的最新检查点」。
    2. 回滚到 `legacy_ritual` 后，**下一次触发旧刷新仪式（或手动刷新）且模型执行成功时**才会生成新的时间戳账本文件；如果仪式超时或失败，内存合并仍保证 `latestHandoffText` 能看到事件里的最新交接，但磁盘时间戳 `.md` 本身不会凭空虚构。
    3. **切回 `legacy` 工具描述不等于降级安装旧版本插件二进制**。本次回滚是「本版本内切开关」，如果直接卸载/降级回完全不含 Memory V2 代码的旧版插件（如 `58b0e887`），旧二进制的检索器本身不认识 `inbox-records.json`，那种情况下的未认领 Inbox 记录需要通过 `scope="inbox"` 先导出再处理。**建议准备降级二进制前先导出或认领 Inbox 随记。**

---

## 二、改动面与具体改动内容清单

### 1. 本地提交记录（`58b0e887` 之后，全部仅本地 commit、未 push）
| Commit | 内容概要 |
|---|---|
| `a2c3a31a` | 新增可切换预案底座模块（Prompt 政策 / Inbox / 写服务 / 只读视图 / 短卡接续 / 备份）与存储写放大及日报幂等修复 |
| `a4f55ebc` | 配置迁移多预案与回滚恢复模块（`memory-v2-migration.js`）及事件可见性三档选择器 |
| `76bd365a` | 修正可见性测试焦点场景夹具断言 |
| `98a56e3d` | 主控接线 config 多预案迁移、统一提示词政策、`memory_log` 三档路由、`memory_event` 同次改四段与 Inbox 认领、`projectionMode` 分流、自动沉淀分流、M2 自回流过滤 |
| `a84b0c24` | 设置页新增 V2 多预案切换面板并同步皮肤生成器（SYNC-OK），封禁危险旧 `regroup` 写入口 |
| `666fe820` | 合入接续三档 `compact_card`/`no_ritual_carry`/`legacy_ritual` 与短卡 transfer、Inbox A/B 兜底可见性、两阶段防冲突认领、五源蒸馏去重、迁移显式 patch 优先保护 |
| `b0b9a2eb` | 修复旧形状事件升级被拒、append 部分四段洗空、跨进程 Inbox 丢写、Windows 锁 EPERM、Inbox 接入统一检索 |
| `84c54bce` | 回滚旧路线新数据不隐身（`legacy_files` 合并事件交接视图 + 召回含 Inbox）、R4 显式 CAS 不被 V2 分支劫持、水位账本兜底门控、工具描述 SSOT |
| `3047dc7f` | 统一工具描述源码字面量与政策模块严格同步，补齐何时重写与感知示例 |
| `d38bf81e` | 增加 `DSH_HOME` 隔离防污染护栏、适配双组契约 smoke 测试、新增端到端升级回滚与防污染测试 |
| `b24580d2` | 闭环正经 Astra 第二轮复审 5 项 P1 与免费 Astra R5 剩余问题（详见下方「本轮追加关键修复」） |
| `d92a0a6` | 更新 `issue341-lockgate` 变异测试定位器适配带 `acquisition` 守卫的门回收调用（行为断言 27/27 不变，变异必红验证通过） |
| `0889636` | `issue588-water-evidence` 水位骨架账本测试显式启用 `legacy_files` 双组契约夹具 |
| `fc9b949` | 对齐 R4 开启时 `maintenanceTopic` 直达 R4、R4-off 拒绝文案与 `switch-decouple` 水位测试夹具（非基线 smoke 失败清零） |
| （最终报告提交） | 归档本审阅报告至 `deliverables/MEMORY-V2-实施与审阅最终报告.md` |

### 2. 模块级改动分类

#### P0：止血与防污染底座
- **封禁批量危险写入口**：
  - `/event-curate` 写盘默认返回 **410 `event-curate-write-retired`**（`op:'propose'` 只读预演仍可用；确需恢复须显式传 `allowLegacyCurateWrite=true` 走原 409 confirmToken 流程）。
  - `applyRegroupPre` 默认拒绝 `apply:true`（修复了 `dryRun:true` 绕过检查仍能写盘的漏洞），须显式 `allowLegacyRegroupWrite=true` 才放行。
- **禁止反向镜像污染**：`projectionMode !== 'legacy_files'` 时禁止 `mirrorPlanSectionsPre` 把旧 PLAN/账本文字反向覆盖事件 `sections.goal/status/next`。
- **事件幂等重放纯 no-op 契约**：相同 `idemKey` 重放命中时绝不回退改写 `sections`/`summary`（防止已 closed 或已推进事件被旧重放打回旧状态），回执如实告知「未改写四段，如需更新请用 `action=set`」。
- **事件库事务写串行与幂等零写放大**：相同 `idemKey` 重放**写盘 0 字节**（mtime 与 SHA256 完全不变）。

#### P1：统一写入口、Inbox 与跨进程可靠性
- **新增 `lib/memory-inbox.js`**：带跨进程文件锁 + 原子 rename 重试的随记存储；两阶段认领（`beginInboxClaimPre` 预绑定目标 `eventId` 和 `idemKey`，崩溃中断后只允许对原目标重试完成，**禁止隐式换目标造成双写**；显式改挂须传 `allowReassign:true`）。
- **新增 `lib/memory-write-service.js`**：`writeProgressPre` 统一按 `inbox`/`reject`/`legacy` 路由无归属写入。
- **新增 `lib/memory-v2-hooks.js`**：原子认领编排 `performInboxClaimPre`（预绑定 → 写全文检查点带 `sourceRecordId` → 读回核实 → 标 claimed，任何一步失败都在回执中如实区分「检查点已写但标记未完成」与「未写」）。
- **`memory_event` 能力增强**：
  - `append` 支持顶层 `text`、部分 `sections` 增量更新（传哪段改哪段，未传字段绝不洗空）、`summary` 与检查点**在同一事务原子提交**；支持 `inboxRecordId` 认领与 `allowReassign` 改挂。
  - 旧形状事件兼容：`upgradeLegacyEventFieldsPre` 在写入前补齐缺失的可空字段、归一化 `skills:[]` 格式；**非法枚举（如 `status:'archived'`、`kind:'task'`）依然 fail-closed 拒绝且原文件字节不变**。
  - 新增内部审计方法 `eventStorePre.appendAuditNote`：即使原认领事件 A **已经 closed**，改挂到 B 时也能向 A 追加一条 `[归属更正]` 指针提示（只追加 note，不改四段/outcome/status），避免 A 的历史读者被旧认领误导。
- **跨进程锁健壮性（`lib/shared-state-lock.js`）**：修复了 `claim` 遇到瞬时 `EPERM/EBUSY` 时清理自身 gate 不当导致留下「活主门」永久 `state-lock-timeout` 自锁的缺陷（统一交由 `finally` 释放自身 gate）；4 进程并发压测 **141/141 全成功、0 超时**。

#### P2：只读投影与短卡接续
- **新增 `lib/memory-views.js`**：`renderEventHandoffViewPre`、`renderDayLogMarkdownPre`（对改挂的随记去重，只在与当前 `linkedEventId` 一致的事件下显示一次正文）、`renderPlanFromEventsV2Pre`。
- **`memory_note` 在 `event_views` 下写事件**：`kind=handoff` 带 `eventId` 时走**单次原子 `eventStorePre.append`**（检查点 + 解析出的非空四段增量 + `constraint` + `userPercept`/`agentTrace`/`sharedGround`/`commitment` 四类感知全部透传，不再丢弃），`idemKey` 由正文 SHA256 派生保证幂等，零新建时间戳文件。
- **R4 CAS 与 projectionMode 清晰分流**：
  - 显式传 `documentId`/`expectedRevision`/`changeSet`/`createDocument` 时直达原 R4 CAS 协议（裸 `maintenanceTopic` 不豁免，走事件投影）。
  - `ledgerDocEnabled=false` 时，任何带 `expectedRevision`/`changeSet`/`createDocument` 的 handoff 请求**一律明确拒绝、零落盘**（不再静默变成新建时间戳账本）。
  - 修复了默认 `memoryRoot='~/.dsh/memory/workspaces'` 未展开 `~` 以及 Windows 8.3 短路径与 `realpath` 长路径比较不一致导致的 R4 首建 `document-root-invalid` / `event-store-sink-path-invalid`，并修复了 CAS 成功回执显示 `handoff/documents/.md` 空文件名的缺陷。
- **配置迁移与回滚保护（`lib/memory-v2-migration.js`）**：
  - 首次升级把旧配置备份到 `memoryArchV2LegacyBackup` 并写入 `memoryArchV2Version: 1`；重复加载幂等（`changed=false`）。
  - 从 `compact_card` 切回 `legacy_ritual` 时，自动从备份恢复 `autoContinueRefreshTimeoutSeconds`（如 90 秒）与重试次数；**同一 patch 里用户显式传入的值优先**；在 `no_ritual_carry` 之间切换绝不恢复仪式超时备份。

#### 本轮（最后收尾阶段）追加的关键修复（全部实测通过）
1. **接续材料不再张冠李戴**：`buildContinueCarry` 第 1.2 层只在 `withHandoff`（`handoffEnabled!==false`）开启时输出，且**只取 `carryEvent` 这一个事件自身**的 handoff 检查点与四段视图，绝不把已关闭事件 A 的旧交接拼到活跃事件 B 标题下；分层说明文案去掉误导性的「账本最新」。
2. **内存合并单一相干源**：`appendLiveHandoffForLegacyViewPre` 只合并**真正晚于旧账本且相干的那一个事件**的视图，不再出现「A 的旧 handoff 文本 + B 的进度」混拼。
3. **工具描述 9 组合全部名实相符**：`promptPolicyMode`（3 档）× `memoryWriteFallbackMode`（3 档）共 9 种组合下，`memory_log` 描述严格对应实际落点（写 Inbox / 拒绝 / 写日志归属），切回 `legacy` 且 fallback 为 `inbox/reject` 时也不再说谎。
4. **水位骨架账本双重门**：时间戳骨架账本仅在 `waterLevelAutoHandoff === true` **且** `projectionMode === 'legacy_files'` 同时满足时才写；`DEFAULT_CONFIG.waterLevelAutoHandoff` 默认改为 `false`；前端三套皮肤复选框同步为 `=== true`，回滚预设按钮也会把它重置为 `false`。
5. **R4 增量刷新对齐**：`legacy_files` + `ledgerDocEnabled=true` 时，`refreshEventStatePre` 增量刷新也会读维护文档作 base 并合并新事件交接（与完整 `refresh()` 一致）。
6. **万级 Inbox 检索不漏老记录**：修复了旧词法检索「前 2000 条含通用词记录先占满 `limit` 名额就 break」以及统一检索模糊分挤掉精确暗号的问题；改为按命中词比例与精确子串匹配打分排序，10,001 条 Inbox 中第 2,001 / 第 10,001 条独特暗号在 4 条检索路径下 **8/8 全命中**。
7. **跨源蒸馏去重防误删**：`dedupeConsolidationSourcesPre` 改为「移除已覆盖片段后，残余实质字符 < 6 才视为纯重复删除」，保留类似「但回滚演练失败，禁止上线」这样的新增限定语。

---

## 三、可切换预案全表与回滚指南

### 1. 设置面板位置与操作
- **入口**：设置页 →「把已有记忆交给 AI / window」分区 →「**记忆架构 V2 · 技术路线与回滚预案（多预案可切换）**」（`data-dam-arch-v2-panel`）。
- **覆盖范围**：手写 `SettingsPage`（经典皮肤）、v4/iter5 生成皮肤、`skins/legacy/iter5-325.js.frozen` 三套界面完全一致。
- **两个一键按钮**（改完后需点页面底部「保存」生效）：
  - 「**一键采用推荐新路线（统一V2）**」：恢复推荐 V2 组合。
  - 「**一键切回旧路线（不回填文件）**」：把下表前 8 项切回旧值、关闭水位骨架自动账本、Inbox 可见性恢复 `A`（保证旧路线仍能感知未认领随记）。按钮上方说明文字明确告知：**不回填已有 PLAN 和账本文件，磁盘文件可能落后于事件，应优先核对最新检查点**。

### 2. 11 个核心开关与附加开关全表
| 配置键 | V2 默认值 | 可选值 | 业务效果与切换说明 |
|---|---|---|---|
| `memoryWriteFallbackMode` | `'inbox'` | `inbox` / `reject` / `legacy` | `memory_log` 未传 `eventId` 时的去向：写收件箱（不建壳事件不写日报）/ 直接拒绝要求给 `eventId` / 旧标识+词袋自动归属 |
| `promptPolicyMode` | `'unified'` | `unified` / `compat` / `legacy` | 写入规则与工具描述文案：`unified` 统一事件真源；`compat` 折中保留 `memory_log` 指引；`legacy` 原样恢复内联旧文案 |
| `projectionMode` | `'event_views'` | `event_views` / `hybrid_views` / `legacy_files` | 交接/白板投影：`event_views` 只写事件不建时间戳账本；`hybrid_views` 写事件并导出只读视图；`legacy_files` 恢复旧时间戳账本并只读合并事件交接 |
| `continueDeliveryMode` | `'compact_card'` | `compact_card` / `no_ritual_carry` / `legacy_ritual` | 一键接续路线：`compact_card` 免仪式+≤2400字短卡；`no_ritual_carry` 免仪式+≤8000字完整材料；`legacy_ritual` 旧刷新仪式 |
| `eventVisibilityMode` | `'focus_first'` | `focus_first` / `no_paused_catalog` / `legacy` | 注入面事件卡选择策略：焦点事件优先 / 目录不列 paused / 旧版行为 |
| `eventUnarchivedNoticeEnabled` | `false` | `true` / `false` | 是否在注入中显示「存量未归档事件」提醒（`legacy_ritual` 配套） |
| `autoConsolidateWriteMode` | `'inbox'` | `inbox` / `bound_event` / `legacy` | 每轮结束「自动沉淀」的写入去向：Inbox / 绑定当前事件 / 旧日志文件路径 |
| `inboxVisibilityMode` | `'A'` | `'A'` / `'B'` / `'off'` | 未认领随记在动态注入中的可见性：`A` 常驻简短计数提示；`B` = A + 当日未认领并入内存今日日志段（不写盘）；`off` 关闭提示（**仅关提示，检索依然能搜到 Inbox**） |
| `consolidationCrossSourceDedup` | `true` | `true` / `false` | 五源蒸馏跨源去重开关；设 `false` 切回旧五源全量投喂 |
| `waterLevelAutoHandoff` | `false`（由 `true` 改默认） | `true` / `false` | 上下文水位越阈自动写骨架账本开关。V2 默认 `false` 防骨架污染；显式设 `true` 时还需 `projectionMode='legacy_files'` 才写时间戳账本文件，否则只写 `kind=water` 事件检查点 |
| `memoryArchV2Version` / `memoryArchV2LegacyBackup` | `0`（首迁后为 `1`）/ `{}` | 内部元数据 | 迁移版本戳与废弃/变更配置备份（首次迁移写入，供 `legacy_ritual` 恢复 90s 超时等原值，用户无需手改） |

### 3. `continueDeliveryMode` 三档细节
- **`compact_card`（默认）**：跳过旧会话「刷新仪式」、不发旧会话退役通知；通过 `followup` 向新窗口投递 `source.kind='dsh-auto-memory-handoff'` 短卡（≤2400 字，含 `dam-transfer:` 一次性校验 token 与补缺帧 `_pendingTransferFramePre`）。手动 `forceNew` 默认允许绕过 completed 闩（分片锁内替换，失败恢复原闩）；`cancel` 抛错或会话仍在 `running` 时不另建新窗（除非 `force:true`）。M2 自回流已过滤 `dsh-auto-memory-handoff` 防止自己引用自己。
- **`no_ritual_carry`**：同样免仪式，但携带更完整的 carry 材料（上限约 8000 字，含 `buildContinueCarry` 中的白板节选、账本/事件交接视图与近期线程）。此模式下切来切去**不会**触发仪式超时备份恢复。
- **`legacy_ritual`**：完整恢复原「先让旧会话跑刷新仪式写 PLAN 和账本，再开新窗接续」逻辑；从 `compact_card` 切到此档会自动恢复迁移前备份的仪式超时（90s）与重试次数（除非本次 patch 显式传了其它值）。

---

## 四、前后端一致性核验

1. **三套皮肤设置面板一致**：`smoke-test-settings-parity.mjs` 通过（3 surfaces，每面 123 个设置键完全一致）；三套界面均含 `data-dam-arch-v2-panel` 与全部 8 个下拉框、`inboxVisibilityMode` 选择器和两个一键预设按钮。
2. **皮肤生成器零漂移**：`node tools/build-iter5-skin.mjs --check` 输出 **`SYNC-OK: sources × generator == lib/client.js`**；`smoke-test-iter5-skin.mjs` 与 `smoke-test-r26-cross-layer.mjs` 哈希锁已按各自套件管道重钉并通过。
3. **前端默认值与后端 `DEFAULT_CONFIG` 对齐**：
   - `waterLevelAutoHandoff` 后端默认 `false`，前端三处复选框均为 `cfg.waterLevelAutoHandoff === true`（不再默认勾选）。
   - `continueDeliveryMode` 前后端默认均为 `compact_card`，源码仅保留一处键定义。
4. **工具描述动态同步**：
   - 注册工具前先把原始 `defineTool` 内联描述保存为 `_t._inlineLegacyDescPre`；`_refreshToolDescs()` 按当前 `promptPolicyMode`、`memoryWriteFallbackMode`、`projectionMode` 生成描述。
   - `saveConfig` 保存成功落盘后**立即调用 `engine._refreshToolDescriptionsPre()`**，实测无需重启引擎、无需重新注册工具，`memory_log` / `memory_event` / `memory_note` 的 `description` 立即反映新去向。
   - 源码内联字面量与 `lib/memory-prompt-policy.js` 通过 `sync-desc3.mjs` 保持逐字同步，`smoke-test-v4-c4-tool-description`、`smoke-test-task33-percept-production`、`smoke-test-task31-p0p2`、`smoke-test-p0-prompt-close-shell`、`smoke-test-mpp-prompt-policy` 全绿。

---

## 五、升级兼容与回滚实测结论（老用户视角）

以下结论来自隔离环境实测（真实 `apply(ctx)` 注册工具、真实文件读写，非纯内存桩）与两位 Astra 独立复核：

| 场景 | 实测结果 | 证据与机制 |
|---|---|
| 升级前老配置带自定义 `autoContinueRefreshTimeoutSeconds: 90`、`ledgerDocEnabled: true` | 首次升级把废弃键原值（含 `ledgerDocEnabled:true` 与超时 `90`）完整备份到 `memoryArchV2LegacyBackup`；`ledgerDocEnabled` 运行值先重置为默认 `false`（转为只读兼容，既有维护文档只读可读不损坏）；切回 `legacy_ritual` 时自动从备份恢复仪式超时 `90`，显式传 `120` 时以 `120` 为准（若仍需 R4 CAS 写维护文档可单独把 `ledgerDocEnabled` 设回 `true`） | `smoke-test-mv2-migration` ④c 与 `smoke-test-memory-v2-upgrade-rollback-e2e` T6 PASS；正经 Astra 复核确认 |
| 迁移二次执行 / 高版本配置回读 / 非法枚举写入 | 二次加载 `changed=false` 幂等不改文件；未来版本戳（如 `version: 2`）不降级；非法枚举（如 `continueDeliveryMode: 'xxx'`）被拒绝 | 免费 Astra R5 A 组 22/22 PASS |
| `legacy_files` 下读旧 PLAN/账本内容时手写覆盖事件四段 | **反向镜像被拦截**，事件原 `goal`/`status`/`next` 保持不变 | 正经 Astra `PLAN 禁止反向镜像` 测试 PASS |
| `projectionMode: event_views` 写入新交接后切回 `legacy_files`（R4 关） | `refresh()` 和 `refreshEventStatePre()` 都能在 `latestHandoffText` 里同时看到旧账本与新事件交接；时间戳 `.md` 文件数不增加，旧文件 SHA 不变 | `smoke-test-memory-v2-upgrade-rollback-e2e` T5 PASS；正经 Astra 127 事件/930 账本验证通过 |
| `memory_log` 写 Inbox 后切到全 `legacy` 且 `inboxVisibilityMode='off'` | 统一检索与 legacy 词法检索（`memory` 和 `all`）**全部命中原 `rec_xxx`**；支持 `expand='rec_xxx'` 或 `'inbox:rec_xxx'` 展开原文 | 正经 Astra 实测 4 路 × 2 scope 全命中；10,001 条最老记录也能召回 |
| 改挂随记 A → B（含 A 已 closed 的情况） | 新事件 B 得到认领检查点；Inbox 记录标 `claimed` 指向 B；旧事件 A 保留原历史并追加 `[归属更正]` 提示；日视图只显示一次正文 | `smoke-test-mv2-final-boundaries.mjs` 第 3 项 PASS |
| 旧版本缺字段事件（缺 `outcome`/`summary`/`skills` 数组）写入 | 自动补齐缺失可空字段后正常 append/set/close；`status:'archived'` 等非法枚举拒绝且原字节不变 | 免费 Astra R5 B 组 24/24 PASS |
| R4 维护文档（`ledgerDocEnabled=true`）默认路径下首建与 CAS | 首建、CAS 更新、过期 revision 拒绝全部正常；回执含正确文件名 `handoff/documents/<id>.md` 与 revision；R4 关闭时带 CAS 参数明确拒绝零落盘 | `smoke-test-mv2-final-boundaries.mjs` 第 1、2 项 PASS |

---

## 六、多模型 Swarm 协作与验证记录

本次重构严格执行了「多模型分工 + 交叉复审 + 多轮工具实测」的要求：

### 1. Kimi 团队（`max` 与 `high` 多档位专员）
| 子代理 | 模型档位 | 交付内容与结果 |
|---|---|---|
| `kimi-measure-616-618` / `kimi-fix-616` / `kimi-fix-618` / `kimi-hotfix-kit` 等前期专员 | Kimi | 前期事件库与存储写放大、四段状态机问题测量与修复底座 |
| `kimi-max-mlog` | `kimi-k3.2-flash` **max** | `memory_log` 写服务路由、Inbox 兜底与归属回执补丁（已合入） |
| `kimi-max-cont` | `kimi-k3.2-flash` **max** | 一键接续三档（`compact_card`/`no_ritual_carry`/`legacy_ritual`）21+1 个补丁与独立 `verify.mjs`（7/7 组全绿，已全部合入并做防污染适配） |
| `kimi-views` / `kimi-carry-backup` / `kimi-inbox-service` / `kimi-migration-cfg` / `kimi-visibility-sel` / `kimi-transfer` | Kimi | 只读视图、备份迁移、Inbox 服务、可见性选择与短卡传输独立模块（单测全绿） |
| `kimi-max-tfix-a` / `kimi-max-tfix-b` | **max** | 各负责一批旧 smoke 测试的双组契约适配（默认 V2 契约组 + 显式 `legacy` 组保留原断言），各自 **14/14 PASS** |
| `kimi-m2-testfix-c` / `kimi-m2-testfix-d` | **high** | 同样采用双组契约法修复剩余 22 个旧 smoke 测试，各自 **11/11 PASS** |

### 2. 免费 6.3 Astra（原生 Codex CLI，模型 `freepirten-6-3a250k/gpt-6.3-astra`）
- **多轮长会话工具实测（主会话 + R2 复审，thread `01a2b008-0b29-77f2-95e4-d9be499983c7`）**：
  - 同一会话内完成 ≥2 轮有效用户提问，累计 shell 工具调用 **>90 次**、助手 commentary 消息 **>25 条**（满足工具交互轮次要求）；报告见 `C:/Temp/astra-upgrade-lab/report-round1.md`、`report-round2.md`。
  - R3 继续深挖时撞到该免费站「单会话累计 100 次模型 API 请求」的硬上限而退出，属外部站点配额限制，非代码故障。
- **R5 独立升级/回滚验证会话**（工作目录 `C:/Temp/astra-codex-r5-work`，交付摘要 `final-r5.md`）：
  - 因启动时未显式指定 `--sandbox workspace-write`，沙箱为 `read-only`，Astra 遵守不提权原则在进程内内存文件系统上跑了 **144 项断言（131 PASS / 13 FAIL，0 执行异常）**；磁盘并发缺口由下面专门的磁盘压测会话补齐。
  - 抓出的真实问题（均已在本轮修复并实测）：
    ① 万级 Inbox 第 2,001 / 10,001 条在筛选前被固定窗口截断；
    ② 默认 `~/.dsh/memory/workspaces` 下 R4 首建报 `document-root-invalid`；
    ③ `promptPolicyMode='legacy'` 但 `fallbackMode='inbox'` 时工具描述仍提示写日报（9 组合失真）；
    ④ 跨源蒸馏把「包含旧短句但带新约束」的长行整行误删；
    ⑤ 回执 `.md` 文件名缺失（已修）。
- **磁盘压测专项会话**（工作目录 `C:/Temp/astra-disk-bench-work`，带 `--sandbox workspace-write --cd`，报告 `report-disk-bench.md`）：在 Windows 真实磁盘上完成 6.1MB 库多进程并发、Inbox 并发、幂等重放与快照恢复压测（详见第七章）。

### 3. 唯一 1 位正经 6.3 Astra（`sub-vankit/gpt-6.3-astra`，high，子代理 `astra-vankit-review`）
- 全程严格保持**只有 1 位**正经 `sub-vankit` Astra，通过初审 → 多轮交互复审 → 终轮 P1 定向复测连续跟进：
  - **Round 1 初审**（`C:/Temp/astra-review-v2/UPGRADE-REVIEW.md`）：抓出「切回旧路线后新写 Inbox 和事件交接隐身」的两项 **P0** 以及若干 P1——我们据此实现了 `legacy_files` 只读内存合并与默认召回包含 Inbox。
  - **多轮代码与隔离实测复审**：接连帮我们抓出并修复：① 锁 `gate` 遇 EPERM 残留导致自锁；② 已 closed 事件用旧 `idemKey` 重放会回退 `sections`；③ 裸 `maintenanceTopic` 豁免误放；④ 10,001 条 Inbox 检索截断；⑤ `_legacyDescOrig` 缓存了改后描述导致切不回原文；⑥ `buildContinueCarry` 未包含事件实时交接且混入其他事件旧 handoff；⑦ `saveConfig` 用内存旧值覆盖磁盘 `continueDeliveryMode`；⑧ R4-off 带 `expectedRevision`+`maintenanceTopic` 绕过 CAS；⑨ 改挂已 closed 旧事件无更正提示；⑩ 水位骨架门控漏 `legacy_files`。
  - **Round 2 复审报告**（`C:/Temp/astra-review-v2/REVIEW-ROUND2.md`）：确认原两项 P0 常规路径已通过、930/930 历史账本原文不变、无数据物理丢失；列出剩余 5 项边界 P1（我们已全部修复并新增 `smoke-test-mv2-final-boundaries.mjs` 固化验证）。
  - **最终定向复测结论**：已完成最终定向复测：**5/5 PASS，原 5 项 P1 全部关闭**（报告原文 `C:/Temp/astra-review-v2/FINAL-P1-RECHECK.md`；测试起始于 `d38bf81e` 工作树、结束于 HEAD `b24580d2`，四个关键 blob 哈希一致、`lib/` 零未提交差异）。逐项结论：
- **P1-1 接续来源**：PASS。A 已 closed 且含历史交接、B 活跃（B 有/无自身交接 × 交接开关 on/off 共 4 例），全部只含 B 自身内容、无 STALE-A；`handoffEnabled=false` 时第 1.2 层完全不出现。
- **P1-2 R4 关闭拒绝 CAS**：PASS。带 `maintenanceTopic` 在三种投影模式下分别给过期版本、空版本、`changeSet`、`createDocument:true` 共 **12/12** 明确拒绝且目录文件字节不变；R4 开启后默认 `~` 根与含空格临时路径真实首建成功，回执含完整 `.md` 文件名与 revision。
- **P1-3 水位双门**：PASS。90% 水位下仅 `waterLevelAutoHandoff===true` + `projectionMode==='legacy_files'` 才写时间戳骨架账本，其余 5 种组合 0 新增文件；三套皮肤回滚按钮均重置 `false`。
- **P1-4 closed 旧事件改挂**：PASS。先认领 A → 关闭 A → 改挂 B 并重试，A 仅增加一条含原 `rec` 与目标 B 的 `[归属更正]` note；原检查点及 `status`/`outcome`/`summary`/`sections` 完全未变，Inbox 归属 B。
- **P1-5 R4 开启时增量刷新**：PASS。真实 R4 维护文档与旧时间戳账本并存时，新增事件交接后清空缓存，`refreshEventStatePre` 和 `_doRefresh` 结果均同时含 R4 文档标记与最新事件标记、不含被取代的旧文件标记。
- **Astra 诚实边界声明**：其复测在显式隔离 `DSH_HOME` 与 Node 限写临时目录下完成；Windows 8.3 短别名 native realpath 因 Node `--permission` 读取范围限制仅做了代码静态归一核对（未计入其 5/5 实测项），但我们在自有非 `--permission` 隔离测试中已通过默认 `~` 路径真实 R4 首建与 CAS（`smoke-test-mv2-final-boundaries.mjs` 第 2 项）。

---

## 七、压测与回归测试数据

### 1. Windows 真实磁盘压测（免费 Astra 磁盘专项报告 `report-disk-bench.md`）
环境：Windows 11 (10.0.26300) x64，Node v24.18.0，AMD Ryzen 7 9700X，31.14 GiB 内存；合成库 **6.105 MB**（130 个事件，含 40 个壳事件、15 个 paused、5 个 closed 等）。

| 工作负载 | 成功率（回执 vs 磁盘核对） | 墙钟耗时 | 吞吐 | 延迟 p50 / p95 / max | 结论 |
|---|---|---|---|---|
| **4 进程并发写事件库**（各 30 次 append，共 120 条不同 idemKey） | **120/120 成功**，磁盘实际 120 个唯一键，0 丢失、0 假成功、0 EPERM、0 锁超时 | 17.439 s | 6.88 次/s | p50 **218.39 ms** / p95 **1682.44 ms** / max **4015.57 ms** | 并发正确性可靠；尾部延迟受「每次全量重写 6MB + 锁排队」影响明显 |
| **4 进程并发写 Inbox**（各 40 条，共 160 条） | **160/160 成功**，磁盘 160 个唯一键，0 丢失、0 EPERM | 3.581 s | 44.69 次/s | p50 **46.60 ms** / p95 **283.31 ms** / max **394.51 ms** | Inbox 小文件写入非常轻快可靠 |
| 单进程对照（1×30 事件 append） | 30/30 成功 | 2.316 s | 12.95 次/s | p50 72.52 ms / p95 101.95 ms | 说明多进程并发尾延迟主要来自文件锁等待 |
| **同 `idemKey` 幂等重放 10 次** | 10/10 成功，库里仅 1 个副本 | — | — | 均值约 **72 ms**（每次仍读全库 6MB） | **写放大为 0 B**：10 次后文件 mtime、大小、SHA-256 与第 1 次完全一致 |

- **写放大说明（诚实告知）**：当前 `event-store.json` 采用整库原子重写，6.1MB 库上累计写盘字节约为净增正文的数千倍（压测 120 次累计写约 741MB vs 净增约 148KB，放大比约 5020×）。优点是单事件无部分写坏风险、实现简单；代价是大库高并发追加时 p95 延迟可达秒级。**优化建议（后续可选，不在本轮强行改存储引擎）**：对于 500+ 事件的大库，可考虑分片或 WAL 追加段 + 定期快照压缩，但需另行严格验证崩溃恢复。
- **快照与回滚**：压测会话另测快照生成 8.10 ms、回滚 68.33 ms，回滚前后 SHA-256 一致；9 项瞬时错误注入全部通过；11 月 13 日真实快照 53 个事件补齐字段修复后均可正常写入。

### 2. 全量 Smoke 测试与回归测试
- **第一轮隔离全量扫描**（738 个 smoke 脚本，隔离临时 `DSH_HOME`）：**718 PASS / 20 FAIL（97.3%）**。
- 随后对非基线失败逐项定位：大部分为 4 进程并发扫描时的瞬时锁/导入竞争（如 `v4-h1a` 报 `ERR_MODULE_NOT_FOUND` 指向真实存在的文件、单独串行即过）或本次修复后已通过的项。
- **最终干净全量扫描**（代码含全部 V2 修复与新增回归测试，并发降为 2，每个测试独立临时 `DSH_HOME`）：
  - 全量扫描直出：**total = 739，PASS = 725，FAIL = 14**（通过率 **98.1%**，耗时 685 秒）。
  - 对扫描中 14 个 FAIL 逐一排查与串行复跑结果：
    - **其中 5 个为非基线新增项，已全部修复并在最终工作树单独跑通**：
      - `smoke-test-issue341-lockgate`：行为断言 27/27 本来就全过，仅「变异定位器」按旧缩进匹配源码失败；已更新匹配模式，单独重跑 PASS（commit `d92a0a6`）；
      - `smoke-test-issue588-water-evidence`：旧水位骨架账本测试未显式设 `projectionMode:'legacy_files'`；已改为双组契约夹具，单独重跑 PASS（commit `0889636`）；
      - `smoke-test-r4-p6-a1-write`：裸 `maintenanceTopic` 在 R4 开启时未直达 R4、R4-off 拒绝文案少了固定短语；已调整产品代码兼顾（R4 开时直达 R4，R4 关时裸 topic 走投影、带 CAS 参数拒绝），单独重跑 **25/25 PASS**（commit `fc9b949`）；
      - `smoke-test-switch-decouple`：水位对照夹具补 `legacy_files` + 显式开关后 **54/54 PASS**（commit `fc9b949`）；
      - `smoke-test-py-runtime-live`：属 2 进程并发扫描下的瞬时资源竞争误报，单独串行重跑 **PASS（exit 0）**（未改代码）。
    - **扣除这 5 个已修复/复跑通过项后，最终真实未通过项只剩 9 个——且这 9 个正是下面经原始 `58b0e887` 基线对拍证实的历史既有失败（非本次改动引入）**。即：**本次 Memory V2 改造引入的新增失败为 0**。
- **已确认在改造前基线 `58b0e887` 上就失败的历史/环境项（非本次改动引入）**：
  1. `smoke-test-baseline-rollback-547`（抢用户目录锁超时）
  2. `smoke-test-batch3-ca-adapter`
  3. `smoke-test-batch3-closure-ev`（`git show` 引用仓库中不存在的历史 commit）
  4. `smoke-test-batch3-rp-adapter`
  5. `smoke-test-batch4-summary-read`
  6. `smoke-test-delivery-policy-runtime`（`git show` 引用不存在 commit）
  7. `smoke-test-p0p1-20261019`
  8. `smoke-test-v4-b2-zone-registry`
  9. `smoke-test-v5-p1-inject-throttle`

### 3. 本次新增的永久性回归测试（已纳入 `tests/smoke/`）
- `smoke-test-memory-v2-upgrade-rollback-e2e.mjs`：6 组端到端升级→写入→切回旧路线→重启持久化测试。
- `smoke-test-mv2-partial-sections-concurrency.mjs`：部分四段更新不洗空 + 多进程并发 append 测试。
- `smoke-test-mv2-r2-regressions.mjs`：锁 EPERM 注入不自锁、幂等重放不回退四段、改挂日视图去重、4 进程 100/100 并发持久化。
- `smoke-test-mv2-no-real-home-pollution.mjs`：子进程跑测试前后真实 `~/.dsh` 配置与事件库 SHA-256 字节级不变。
- `smoke-test-mv2-inventory.mjs`：P3 只读治理清单 dry-run 测试（零写库验证）。
- `smoke-test-mv2-final-boundaries.mjs`：本轮闭环的 6 大边界（R4-off CAS 拒绝、默认 `~` 路径 R4 首建/CAS 与回执文件名、closed 事件改挂更正且不破坏 outcome/四段、蒸馏保留新限定语、9 组合工具描述与实际落点一致、carry 第 1.2 层不跨事件混拼且受 `handoffEnabled` 门控）。
- `smoke-test-mv2-inbox-10k-recall.mjs`：10,001 条 Inbox 下第 2,001 / 10,001 条独特暗号在统一/词法 × `memory`/`all` 下 **8/8 召回**。

---

## 八、测试污染事故透明披露与数据恢复报告（重要，请务必阅读）

**本节如实披露本次开发过程中发生的一起真实用户数据污染事故、恢复过程、现存差异边界，以及为防止复发所做的护栏。绝不隐瞒。**

### 1. 事故经过（今天上午约 09:40–10:41）
- 我在主会话直接执行了子代理交付的验收脚本 `C:/Temp/arch-impl-v1/incoming/cont-patch/verify.mjs`，以及部分未隔离 `DSH_HOME` 的测试。
- 该脚本内部 `writeEventStore` 的 `resolvePathsForSession` 回退到了**真实工作区 `D:/dsh-auto-memory`**，导致测试夹具事件（含 `evt_only_closed` 等假事件）**覆盖写入了真实用户的事件库**：
  `C:\Users\JH Z\.dsh\memory\workspaces\--D--dsh-auto-memory--\handoff\event-store.json`。
- 同期测试还将真实用户配置文件 `C:\Users\JH Z\.dsh\dsh-auto-memory.json` 触发成了迁移后状态（例如仪式超时 `autoContinueRefreshTimeoutSeconds` 从 `90` 被改成了 `600`）。

### 2. 数据恢复过程与结果
发现事故后，我立即停止直接跑非隔离测试，并执行了完整的数据恢复：
1. **保留事故现场与全部中间备份**：污染版事件库、污染版配置、各阶段快照与恢复产物统一保存在 **`C:/Temp/recovery-incident-20261226/`**（含 `event-store-contaminated-1041.json`、`dsh-auto-memory.json.contaminated-1013`、`backups-before-restore/`、`snapshots/` 等），用户随时可以查看或比对。
2. **从历史会话日志完整重放真实记忆写入**：
   - 解压解码了本机 **1,434 个** `session.v4.jsonl.zstd` 历史会话日志，提取出所有真实的 `tool/ptc-dispatch` 工具调用参数与回执（`ptc-dispatch-events.jsonl`）。
   - 按时间顺序离线重放真实的 `memory_event` / `memory_log` / `memory_note` / `memory_recall` 写入，并与 **11 月 13 日真实全量快照**（`snap-20261113-full.json`）及今早子代理新写的合法记忆记录合并。
3. **恢复结果校验（写回真实库前与写回后均验证）**：
   - 恢复产物：`C:/Temp/recovery-incident-20261226/event-store-recovered-final.json`，随后已原子写回真实 `event-store.json`。
   - 当前真实 `event-store.json` 实测状态：**132 个事件（117 active / 14 closed / 1 paused）、共 1,928 条检查点，100% 通过生产环境 `validateEventPre` 严格 schema 校验（0 非法事件）**，且已通过生产 `eventStorePre` 隔离副本 append/close 实测。
   - 与污染前今早 07:40 取证基线对比高度吻合：基线为 127 事件、14 closed、1 paused（随后上午新增了 5 个真实事件）；log 检查点基线 879 条 vs 恢复 882 条（差 3 条为今天上午基线取证后新产生的正常记录）。
   - **真实配置文件已恢复原状**：`C:\Users\JH Z\.dsh\dsh-auto-memory.json` 已恢复为迁移前的原始键值（`autoContinueRefreshTimeoutSeconds` 恢复为 **90**，不含任何 V2 新键，也不会因为宿主当前进程仍在运行旧配置而被污染——插件下次重启加载时仍是干净的 90 秒配置）。

### 3. 诚实说明恢复后可能存在的细微差异（非业务正文丢失）
- 恢复的**事件业务正文、检查点 `text`、时间戳 `at`、`status`（closed/paused/active）与 `outcome` 结论**均来自真实历史调用与快照，未编造；
- 但由于离线重放是按工具调用参数重建的，**极个别检查点的派生字段**（例如未显式传 `idemKey` 时系统按内容哈希生成的 `idemKey` 后缀、或某次 append 当刻的四段历史快照措辞与最终快照合并时的细微先后差）可能与事故前磁盘上的字节级哈希值存在轻微差别；这不影响检索、展示、接续或后续状态更新。
- 恢复前、恢复后所有中间文件均保留在 `C:/Temp/recovery-incident-20261226/` 供核查。

### 4. 防复发护栏（已写入生产代码并测试通过）
为防止任何测试进程再次写穿真实用户目录，`lib/index.js` 已加入两道硬护栏：
1. **`expandUserPath` 自动重定向**：当 `DSH_HOME`（经统一入口 `resolveDshHomePre()` 读取，符合 T9 规范）显式指向非默认 `~/.dsh` 目录时，任何 `~` 开头的默认路径（包括 `~/.dsh/memory/workspaces`）都会自动重定向到该隔离 `DSH_HOME` 下，与 `lib/datadir.js` 的 `memoryDir` 口径完全一致。
2. **`_configPath` 动态跟随 `DSH_HOME`**：`_refreshConfigPathForDshHomePre()` 在 `_loadConfigSyncLocked` / `_loadConfigLocked` 开头运行——即使测试在 `new MemoryEngine()` **之后**才修改 `process.env.DSH_HOME`，只要 `_configPath` 没被测试显式改成别的文件名，也会自动重定向到新 `DSH_HOME/dsh-auto-memory.json`。
- **回归测试保证**：`smoke-test-mv2-no-real-home-pollution.mjs` 已纳入常规测试集，实测子进程测试前后真实配置文件与真实事件库 **SHA-256 完全不变**；重新跑当初的肇事脚本 `cont-patch/verify.mjs` 也实测真实文件 SHA-256 不变。

---

## 九、P3 存量治理建议（只读预演已完成，绝不自动执行）

### 1. 已完成的工作（严格只读）
- 新增 `lib/memory-v2-inventory.js`（`memory-v2-inventory-dry-run`）：**零写库、零移动文件、零修改事件状态**，扫描当前工作区的事件与历史时间戳账本，输出分类清单和 SHA-256 审计。
- 已对真实工作区（`--D--dsh-auto-memory--`）跑过一次只读预演，报告保存在 `C:/Temp/arch-impl-v1/real-workspace-inventory-dry-run.json`：
  - 扫描时点上 `handoff/` 目录下共有 **927 篇**历史 `handoff-*.md` 账本原件（当前恢复后目录下含历史及恢复期间备份衍生共 931 篇 `.md`），**原件全部完好、未移动、未覆盖**；
  - 清单将这 927 篇标记为 `unreferenced`（在事件字段中未被直接引用路径）供后续人工核对，而不是直接判定为垃圾；
  - 当时事件库中筛出 2 个低信息壳候选事件（`shellCandidateEvents: 2`），**仅作提示，未做任何 close/pause/delete 操作**。

### 2. 给用户的治理建议（需你明确拍板后才执行）
1. **不要批量关闭或暂停存量 active 事件**：当前真实库中 117 个 active 事件里，有不少只是你近期持续跟进的工作流，误关会破坏看板和接续。面板默认已按用户此前裁定筛选 `active`（含 `paused`）。
2. **历史 900+ 篇时间戳账本无需删除**：它们作为历史档案保留在磁盘上完全无害——默认 `event_views` 不再新增这类文件，且只读合并只取与当前任务相干的那一个最新事件视图，不会被旧账本淹没。
3. **如希望清理「最近事件卡太满」的观感**：
   - 优先用设置面板调整 `eventVisibilityMode`（默认 `focus_first` 已把焦点任务排在最前）；
   - 或者你指定某几个明确已完结的 `evt_xxx` 事件 ID，我可以逐个用 `memory_event(action='close', outcome=...)` 正规收口（每次都有审计检查点，不删历史正文）。

---

## 十、给用户的最终使用建议（TL;DR）

1. **保持默认推荐（统一 V2）即可开箱使用**：新任务进展直接用 `memory_event` 记事件，随手一句无归属记录进 Inbox 不占任务卡片，一键接续秒开新窗免等旧仪式。
2. **想回旧体验**：打开「设置 → 记忆架构 V2 · 技术路线与回滚预案」，点「**一键切回旧路线（不回填文件）**」→ 保存，立即生效（工具描述也会即时切回）。
3. **切回后看进度以事件最新检查点为准**：回滚不会改写磁盘上旧的 `PLAN.md` 和旧 `handoff-*.md`，磁盘文件可能滞后；但插件内部快照和检索仍能看到事件交接与 Inbox 随记。
4. **如果计划把插件二进制整体降级回旧版本**（卸载本版本装回 `58b0e887` 之类）：请先通过 `memory_recall(scope='inbox')` 检查并把未认领的 Inbox 随记认领进事件，避免旧二进制不认识 Inbox 格式。
5. **你的真实记忆数据已恢复并通过严格校验**，所有备份和事故过程记录在第八章与 `C:/Temp/recovery-incident-20261226/` 中完全公开可查。
