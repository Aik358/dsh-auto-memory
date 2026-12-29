# v3.4.5 工单核查与修复基线

记录于 2026-11-26（Asia/Hong_Kong）。10:18 的公开清单含 35 个 Issue 和 7 个 PR。核对关闭回执后、创建总工单前，清单中仍开放 28 个 Issue 和 4 个 PR。 [Issues](https://github.com/Aik358/dsh-auto-memory/issues) · [PRs](https://github.com/Aik358/dsh-auto-memory/pulls)

> 本批修复总工单 [#584](https://github.com/Aik358/dsh-auto-memory/issues/584) 已于 2026-11-26 13:50 建立，并读回确认处于开放状态。

## 发布引用与验证状态

- 公开 main、v3.4.5 和本地干净发布树同为提交 `32037488bbd435182f2ffd1c15da1b9048a9df98`，树对象为 `eab07042c3144b148eca2104b4e1c41c54bf41a7`。 [发布标签](https://github.com/Aik358/dsh-auto-memory/tree/v3.4.5) · [固定提交](https://github.com/Aik358/dsh-auto-memory/tree/32037488bbd435182f2ffd1c15da1b9048a9df98)

- 远端 preview 为 `c2dee7382288738c8c5abe2c5b0d537f5b47db6e`，v4-collaboration 为 `b14e8ea6522030f769fa0ad150a349aa6ed1c676`。本地开发树 preview 为 `35042f2a6bcd3db8cfd4708918b568259672d9b2`，含开发改动。 [远端 preview](https://github.com/Aik358/dsh-auto-memory/tree/c2dee7382288738c8c5abe2c5b0d537f5b47db6e) · [远端 v4-collaboration](https://github.com/Aik358/dsh-auto-memory/tree/b14e8ea6522030f769fa0ad150a349aa6ed1c676)

- v3.4.5 Windows 发布验收为 652 PASS / 0 FAIL / 0 TIMEOUT / 1 FLAKY，波动项单跑通过。另一组 GitHub Linux CI 记录为 636 PASS / 15 FAIL / 0 TIMEOUT / 2 FLAKY。两组使用各自的环境与回归口径。 [Windows 发布回执](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/CHANGELOG.md#L15-L20) · [GitHub Linux CI](https://github.com/Aik358/dsh-auto-memory/actions/runs/45534953728)

- #582 和 #550 的候选位于 `hotfix/hub-relay-fact-source`。该树基于稳定版提交，改动仍在工作树中，22 套定向回归全部通过。#582 使用官方 npm 调度组件和桩执行步骤做准入对照，真实 Desktop 和真实模型链路待验。#550 以真实 store、Hub 及隔离磁盘持久化通过定向验收。 [本地候选树](<D:/dam-hotfix-582-550-20261126>) · [上一轮验收账本](<C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--/handoff/handoff-20261126-105215.md>)

## Issues · 10:18 清单与最新处置

| 工单 | 状态 | v3.4.5 证据与剩余验收 |
| --- | --- | --- |
| [#545](https://github.com/Aik358/dsh-auto-memory/issues/545) | 已关闭 · completed | 接续超时测试改用可控时钟。复跑 32 PASS / 0 FAIL，用时 1.443 秒。 [超时回归](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/tests/smoke/smoke-test-v3314-continuation-timeout.mjs#L266) |
| [#547](https://github.com/Aik358/dsh-auto-memory/issues/547) | 已关闭 · completed | 锁内取备份。取锁失败且尚未写入时保留并发成功的检查点，隔离回归通过。 [回滚回归](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/tests/smoke/smoke-test-baseline-rollback-547.mjs#L3) |
| [#551](https://github.com/Aik358/dsh-auto-memory/issues/551) | 已关闭 · completed | 锚点追加、迁移和替换按组装后的最终字节拒绝超限，11 项通过。 [最终字节检查](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/memory-writer.js#L74) |
| [#552](https://github.com/Aik358/dsh-auto-memory/issues/552) | 已关闭 · completed | 在大小写敏感语义下按实际白名单项校验和落盘，隔离回归 43 PASS / 0 FAIL。 [工作区授权](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/hub-access.js#L85) |
| [#553](https://github.com/Aik358/dsh-auto-memory/issues/553) | 已关闭 · completed | 同一个 token 上发生覆盖才提示冲突，团队层优先。同键与不同键对照均通过。 [主题合成](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/skin-center.js#L193) |
| [#554](https://github.com/Aik358/dsh-auto-memory/issues/554) | 已关闭 · completed | 用逐区写入证据判定完成。零写入的子代理文本回复会保留对应失败状态。 [写入证据](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L12505) |
| [#561](https://github.com/Aik358/dsh-auto-memory/issues/561) | 已关闭 · completed | 冲突独立存储并按容量清理，带裁决入口，日期型日志摘要跳过误报。三套回归分别 15、19、9 项通过。 [冲突存储](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L22540) · [裁决入口](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L28863) |
| [#476](https://github.com/Aik358/dsh-auto-memory/issues/476) | 原缺陷已解决 · 待裁定 | 区分部署禁用、索引错误、空索引与无结果，48 PASS / 0 FAIL。待确认 eventFilters 是否单独立项后关闭原单。 [查询降级](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L6429) · [原讨论](https://github.com/Aik358/dsh-auto-memory/issues/476#issuecomment-6572838835) |
| [#580](https://github.com/Aik358/dsh-auto-memory/issues/580) | 已发布 · 待原环境复验 | 默认省略思考强度覆盖，失败状态带错误及逐区写入证据。稍后有效期 3 天，忽略提示按工作区保存。原报 DSH Desktop 0.2.2-rc.5 + apigoto/deepseek-flash 待真机复验。 [发布说明](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/CHANGELOG.md#L22-L25) |
| [#572](https://github.com/Aik358/dsh-auto-memory/issues/572) | 已发布 · 待原环境复验 | 子代理参数按 DSH 0.2.x 契约移至顶层，兼容回归 29 PASS / 0 FAIL。问候、总结、沉淀、蒸馏仍待在原宿主验收。 [启动适配](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L2972) |
| [#574](https://github.com/Aik358/dsh-auto-memory/issues/574) | 已发布 · 待原环境复验 | 缺 agent 时从 scope 解析身份，回顾页按 observationId 对照真实投递回执。 [身份回退](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L25397) |
| [#575](https://github.com/Aik358/dsh-auto-memory/issues/575) | 已发布 · 待原环境复验 | 按引用块计数，同一步重装配复放尾注并只计一次投递。补报的 363 帧来自 v3.3.17。 [重装配复放](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/activation-host.js#L480) |
| [#583](https://github.com/Aik358/dsh-auto-memory/issues/583) | 本批 · 待修 | 发布版隔离样本实际注入 6,980 字符，面板显示 2,279 / 4,000 且无告警。原报样本为 9,711 对 2,675。按实际渲染修正两处计量，同时保留个人与项目口径。 [当前计数](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L12748) · [实际输出](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L12960) |
| [#558](https://github.com/Aik358/dsh-auto-memory/issues/558) | 本批 · 待修 | 稳定版隔离测试中两个同名模型请求传递了模型 ID，HTTP 入口均漏传 provider。验证同名跨 provider 的实际派发路由，并保留已交付的模型和思考强度处理。 [整理路由](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L30041) |
| [#550](https://github.com/Aik358/dsh-auto-memory/issues/550) | 本批 · 本地候选待发布 | v3.4.5 的取代路径缺来源保护。本地候选在锁内读取有效事实，阻止自动推断撤销用户明确事实，允许用户纠正。专项 12 PASS / 0 FAIL，包含拒绝原因、旧记录、落盘失败及批事务。 [发布版取代路径](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/fact-store.js#L714) · [候选用例](<D:/dam-hotfix-582-550-20261126/tests/smoke/smoke-test-issue550-fact-supersede.mjs>) |
| [#559](https://github.com/Aik358/dsh-auto-memory/issues/559) | 待修 · 并发 | 同实例已单飞。两个实例共用状态文件时均进入派发，磁盘最终只保留一个任务 ID。验收跨实例唯一认领和失败后的重试。 [单实例保护](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L12125) |
| [#576](https://github.com/Aik358/dsh-auto-memory/issues/576) | 待修 · 规则归属 | 当前标题与旧报告有差异，完整档仍可能按约束词把项目描述带入规则段。验收显式用户规约的来源与范围。 [项目笔记分类](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/rules-layer.js#L320) |
| [#563](https://github.com/Aik358/dsh-auto-memory/issues/563) | 待修 · GPU 真机 | GPU 安装仍同时请求 CPU 和 GPU 两套 ONNX Runtime，且使用静默参数。真实 GPU 上的卡死和耗时待复验。 [依赖选择](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/python-setup.js#L251) |
| [#555](https://github.com/Aik358/dsh-auto-memory/issues/555) | 部分解决 · 待修 | 预检提前且取锁或备份失败有恢复分支。暂停同步后写入计划仍可提前退出，须按语义保留操作前的暂停状态。 [暂停与写入计划](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L11893) |
| [#571](https://github.com/Aik358/dsh-auto-memory/issues/571) | 部分解决 · 待复核 | 发布版已有持久防重与后继绑定。余项为迟到确认回执、权限继承和双宿主登记。 [持久防重](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7584) · [确认路径](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7988) |
| [#566](https://github.com/Aik358/dsh-auto-memory/issues/566) | 部分解决 · 待复核 | inspect 缺失已有 events/page 和材料指纹回退。余项为状态卡复弹、失败前已落盘的转写包、以及水位账本和自动接续的耦合。 [宿主读取适配](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/continuation.js#L41) · [接续总开关](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L14138) |
| [#460](https://github.com/Aik358/dsh-auto-memory/issues/460) | 部分解决 · 待修 | 已有 Python 覆盖率。Python 非空结果提前返回，旧日志等未覆盖来源仍缺 JS 补排。 [候选覆盖与返回](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L23168) |
| [#474](https://github.com/Aik358/dsh-auto-memory/issues/474) | 部分解决 · 保留参考 | 已发布目录长尾轮换与计数。预算紧时聚合摘要缺失，精简帧仍带自增标记。结合 PR #475 复核。 [聚合标注](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/tier0-catalog.js#L831) · [输出接线](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/tier-layer-inject.js#L685) |
| [#179](https://github.com/Aik358/dsh-auto-memory/issues/179) | 成立 · 维持挂起 | 工作区目录键仍可能碰撞。改键须先明确存量记忆归属、迁移与回退。 [工作区目录键](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L4646) |
| [#201](https://github.com/Aik358/dsh-auto-memory/issues/201) | 成立 · 维持挂起 | Python 文档输入仍双重包装特殊 token。修复与受影响索引的向量重建同步安排。 [INT8 编码](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/python/m7_embedding_v1.py#L292) |
| [#581](https://github.com/Aik358/dsh-auto-memory/issues/581) | 待复验 · 权限体验 | 工作台要求完全访问。窗口聚焦会重新检查，未就绪可能再弹窗。需在原环境区分插件设置窗与宿主审批窗。 [聚焦触发](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/client.js#L27464) · [工作台权限判据](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L17829) |
| [#562](https://github.com/Aik358/dsh-auto-memory/issues/562) | 独立架构需求 | 已有路径归属及迁移写入闸门。全入口的风险分级、授权和审计仍待逐个覆盖。 [写入边界](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L14221) |
| [#500](https://github.com/Aik358/dsh-auto-memory/issues/500) | 功能建议 | 统计卡仍为展示，完成及删除条目缺撤销动作。 [日程视图](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/client.js#L17407) · [日程写入](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L16910) |
| [#477](https://github.com/Aik358/dsh-auto-memory/issues/477) | 功能建议 | 旧日志按保留期蒸馏归档，超容量笔记会折叠或归档。按使用权重选择保留项仍待设计。 [日志维护](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L19800) · [容量整理](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L10104) |
| [#521](https://github.com/Aik358/dsh-auto-memory/issues/521) | 技术债总单 | 继续跟踪以下五项，归并时保留每项验收条件。 [技术债清单](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/docs/TECH-DEBT.md#L21) |
| [#465](https://github.com/Aik358/dsh-auto-memory/issues/465) | 技术债 | 宿主 87 条与客户端 78 条仍为两份 API 声明，已有差集及注册键守卫。 [路由守卫](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/tests/smoke/smoke-test-api-paths.mjs#L90) |
| [#466](https://github.com/Aik358/dsh-auto-memory/issues/466) | 技术债 | Handler 仍内联注册，独立路由层待拆。 [路由注册](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L30567) |
| [#467](https://github.com/Aik358/dsh-auto-memory/issues/467) | 技术债 | 布局模块已交付，旧路径拼装仍在引擎中。 [布局接口](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/datadir.js#L217) |
| [#468](https://github.com/Aik358/dsh-auto-memory/issues/468) | 技术债 | MemoryEngine 仍是大型单类，待按职责及生命周期拆分。 [引擎类](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L3475) |
| [#469](https://github.com/Aik358/dsh-auto-memory/issues/469) | 技术债 | 已有共用 harness，10 个 smoke 模块直接复用，存量仍有各自脚手架。 [测试 harness](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/tests/smoke/_harness.mjs#L1) |

## Pull requests · 10:18 清单与最新处置

| PR | 状态 | v3.4.5 证据与剩余验收 |
| --- | --- | --- |
| [#546](https://github.com/Aik358/dsh-auto-memory/pull/546) | 已吸收 · 已关闭 | 历史包显式确认贯通三组界面的六个请求，契约与接线分别复跑 37、40 项通过。署名 HY-pt。 [确认字段](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/client.js#L13458) · [关闭回执](https://github.com/Aik358/dsh-auto-memory/pull/546#issuecomment-7180854977) |
| [#522](https://github.com/Aik358/dsh-auto-memory/pull/522) | 已移植 · 已关闭 | 移植补丁与原补丁 patch-id 相同，发布版有界重试 16 项通过。署名 HY-pt。 [移植提交](https://github.com/Aik358/dsh-auto-memory/commit/6927b92224fd0f9c3cd895fcf01914a641e4ac3e) · [关闭回执](https://github.com/Aik358/dsh-auto-memory/pull/522#issuecomment-7180856288) |
| [#471](https://github.com/Aik358/dsh-auto-memory/pull/471) | 已吸收 · 已关闭 | 保存配置后重载 Python worker，原运行用例随版本交付，6 项通过。署名 gezerui888。 [重载出口](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L28563) · [关闭回执](https://github.com/Aik358/dsh-auto-memory/pull/471#issuecomment-7180857758) |
| [#475](https://github.com/Aik358/dsh-auto-memory/pull/475) | 开放 · 保留参考 | 与 #474 跟进。发布版吸收核心方向，紧预算的遗漏和热路径同步 I/O 待处理。 [原评审](https://github.com/Aik358/dsh-auto-memory/pull/475#issuecomment-6571511066) |
| [#582](https://github.com/Aik358/dsh-auto-memory/pull/582) | 开放 · 本地候选待发布 | 基线拒绝 DSH 0.2.3 中枢子代理的初始任务。独立候选复用宿主既有子代理身份判据，专项 15 PASS / 0 FAIL。用官方 0.2.3-alpha.2 组件隔离对照，初始 relay 恢复执行准入，中枢本体的结算通知仍被过滤。真实 Desktop 复验待办。 [原 PR](https://github.com/Aik358/dsh-auto-memory/pull/582) · [候选用例](<D:/dam-hotfix-582-550-20261126/tests/smoke/smoke-test-hub-reject-e2e.mjs>) |
| [#569](https://github.com/Aik358/dsh-auto-memory/pull/569) | 开放 · 技能库单独评审 | 已激活条目可在重复晋升中降回 validated。风险降级人工复核和原因码须随状态机评审。 [晋升实现](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/procedure-store.js#L417) |
| [#570](https://github.com/Aik358/dsh-auto-memory/pull/570) | 开放 · 技能库单独评审 | 相似度函数已有，工具和中枢写入仍待接线。评审同流程、近似但不同流程及阈值策略。 [中枢写入](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/memory-hub.js#L154) |

#546、#522 和 #471 的合并标记均为 `merged=false`，关闭评论已登记原作者。上一轮核对时两位作者尚未进入 GitHub Contributors。HY-pt 的移植提交保留原作者，移植提交和 gezerui888 的原提交均未进入默认分支历史。项目贡献者页可按原 PR 记录贡献。 [GitHub 统计规则](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-a-projects-contributors) · [项目贡献者页](https://aik358.github.io/dsh-auto-memory/CONTRIBUTORS.html)

## 补充审计 · 水位、交接和后台任务

报告现场运行的是 DSH Desktop 上的 v3.3.17 link 安装。报告另分析了标为 v3.4.5 的源码副本。本次以公开稳定树核对关键代码，现场日志、运行结果和关联解释沿用报告各自的证据等级。 [补充审计原文](<D:/Tencent Files/DSH-Auto-Memory-缺陷报告与改进方案-20261126.md>)

报告里的 qwen4-max 样本通过会话事件取得 100 万 token 判定窗，插件曾在 766,466 token 记录提醒。报告显示宿主峰值 800,227 token，后续剪枝回落至 777,580 token，最后由用户手动压缩。剪枝影响自动压缩的解释来自事件顺序。该样本当时关闭自动接续，D1 的通用 fallback 问题和 D2 的超窗样本待独立验收。 [原报告样本](<D:/Tencent Files/DSH-Auto-Memory-缺陷报告与改进方案-20261126.md:217>)

| 编号 | 状态与证据 | 发现 | 修复与验收边界 |
| --- | --- | --- | --- |
| D1 | 待修 · 两版源码与报告夹具 | 报告配置的 54 个模型条目有效窗口为 0。发布版解析器以固定缩进识别 provider，查表缺字段时返回 131,072 并可参与取大。 | 保留真实同路由声明的既有取大语义，标注 fallback 来源。有权威会话窗口时按实际同一模型取值。覆盖嵌套配置、有效 32K 自报、同名跨 provider、模型切换和手动覆盖。与已关闭 [#428](https://github.com/Aik358/dsh-auto-memory/issues/428) 的模型边界相关。 [解析](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/water-window.js#L19) · [窗口合并](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L6941) |
| D2 | 待真实样本 · 两版源码与报告推断 | 当前识别结构化 CONTEXT_WINDOW_EXCEEDED 和一类英文错误。原报告看到其他供应商的非溢出错误，实际超窗回包形态待采样。 | 以脱敏的真实超窗回执验证分类。无可靠数字时只记录压力，授权失败、额度与普通参数错误维持原类别。 [分类入口](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/water-window.js#L178-L216) |
| D3 | 待修 · 两版源码与报告夹具 | 官方压缩参数镜像只查旧 preset 目录。报告现场返回空扫描清单，回落 ratio 0.8 和 headroom 65,536。 | 覆盖当前 profile 补丁与旧 preset，核对字段继承、参数来源和多个候选策略。无实际覆盖时取宿主默认。 [镜像扫描](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/official-compaction.js#L135) |
| D4 | 历史已交付 · v3.3.17 → v3.4.5 | 旧安装树报告有 22 处状态写向 default runtime。v3.4.5 测量写入会话所属 runtime。 | 保留多会话隔离回归，把真实提醒余项跟 D5 验收。 [会话生效状态](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7057-L7069) · [会话比率写入](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7097-L7108) |
| D5 | 待修 · v3.4.5 源码复核 | 提醒用名义阈值，按会话查询丢弃生效阈值和官方参数，接续确认快照的 ring/wall 读默认状态。 | 一次对齐三处。用生效 0.455、名义 0.75 的异值夹具和两个会话，核对行动、UI 与快照的同源读数。 [提醒条件](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L13466) · [按会话查询](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L9195-L9242) · [确认快照](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7492-L7516) |
| D6 | 待修 · 报告现场与发布版源码 | 持续升水期间，记录提示和生成骨架材料靠一次性闩锁，压缩或溢出才允许再次触发。实际提醒注入另有阈值、新鲜度和无人值守门。 | 核对现有材料的刷新时机、同档冷却、重复测量和会话隔离。刷新策略和默认间隔在实施前裁定。 [日志与材料闩锁](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L7128-L7159) · [提醒注入](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L13466) |
| D7 | 待修 · 源码确认，现场观测到目录变动 | 保留宿主 sessionPersistence 定位为权威。磁盘兜底以目录首个命中返回，重复副本可能导致水位读到旧事件。 | 用同一会话两份合成副本反转遍历顺序做对照。验证所属身份，再按会话文件的新鲜度选择，身份无法确认时显式返回歧义。 [磁盘兜底](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L19177-L19201) |
| D8 | 待复现 · 旧安装版日志 | 报告的 v3.3.17 整理和蒸馏失败伴随配额错误和对 undefined 读 id 的 TypeError。稳定版启动结果及结果承诺已有判空分支。 | 在 v3.4.5 和候选上分别模拟无句柄、配额拒绝和超时，追查实际抛错来处。核对界面或诊断回执、在飞状态释放和可重试性。与 #558、PR #582 独立验收。 [runner 返回与错误处理](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/lib/index.js#L18723-L18757) |
| D9 | 待修 · v3.4.5 配置与文档 | README 仍写固定 0.95。插件负责水位提醒、交接材料和配置允许时的接续确认，压缩由宿主处理。 | 同步更正水位卡、设置与 README。验收 auto 生效阈值、fixed、阈值来源和接续开关状态。 [过期阈值文案](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/README.md#L381) · [插件职责](https://github.com/Aik358/dsh-auto-memory/blob/32037488bbd435182f2ffd1c15da1b9048a9df98/README.md#L429-L435) |

## 本批执行与验收

1. 优先交付 PR #582 和 #550。沿用已验的独立候选，发布后在真实宿主核对后台子代理执行、父会话 settle 过滤，以及事实冲突写入和人工纠正。

2. 接着处理 #558 和 #583，并推进 D1/D3 的数据来源和 D5/D9 的提醒、面板及文档一致性。先走隔离调用和双会话夹具。接线结束后一并验收设置与执行路径。

3. D2、D6、D7 和 D8 先完成各自的取证或范围裁定，再按上表的负路径验收。#559、#576、#555、#571、#566、#563、#460 和 #474/#475 均保留各自工单以追踪剩余问题。#580、#572、#574、#575 需要原报告环境确认，#581 需要原环境的弹窗归属证据。

4. 并行核查可按整理路由、规约计量、水位来源与展示分开。共享入口或生成区的写入由同一集成者串行归并。交付以定向运行验证、负向对照、冻结候选的回归和文档核验为门槛。真实宿主验收尽量合在一次加载候选后的会话里，原模型组合、GPU 和双宿主各自留证。

## 后续设计与上游依赖

补充报告的设计提案纳入跟踪范围。分级水位、子代理独立水位和交接材料刷新策略需要单独审阅默认值、配置迁移与会话生命周期。规则槽位、规则索引和注意力提醒、确定性检索及有效窗口系数属于后续设计。应先用对照集度量规则保持率、注入量、唤回和前缀缓存。 [分级与子代理方案](<D:/Tencent Files/DSH-Auto-Memory-缺陷报告与改进方案-20261126.md:234>) · [检索和注入方案](<D:/Tencent Files/DSH-Auto-Memory-缺陷报告与改进方案-20261126.md:308>)

宿主侧需评估模型与输出预留的只读元数据、结构化超窗错误、已生效的压缩参数和自定义路由的消息角色兼容。#179、#201 保留挂起。#562、#500、#477、#521 及其技术债子单按原范围跟踪。PR #569/#570 待技能库方案评审。 [上游诉求](<D:/Tencent Files/DSH-Auto-Memory-缺陷报告与改进方案-20261126.md:403>)
