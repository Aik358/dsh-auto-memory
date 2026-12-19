# 任务 B · 事件语义分析页签：三路对比评测与只读边界记录

- 日期：2026-12-20
- 分支：`feat/task-b-event-semantic-tab-20261220`（基线 `origin/developer-preview` @ `64de09b0b8f6ddac88646bd4e92ea54ea931a6d1`）
- 复现命令：`node tools/event-semantic-experiment.mjs`（`--json` 输出结构化结果）
- 数据：本机 `~/.dsh/memory/workspaces/*/handoff/event-store.json` 的真实事件库（只读）

## 1. 评测对象与口径

| 路线 | 表示 | 说明 |
|---|---|---|
| A 规则/词法基线 | TF-IDF 字符二元 + 英文词 | 零模型依赖，仅关键词匹配；对应页签「未就绪/降级」时的 `mode:'lexical'` 路径 |
| B 现有语义召回（BGE-M3 真实实测） | 事件级 dense-only（**onnx-community/bge-m3-ONNX int8 q8，CLS pooling + L2 归一**，transformers.js 本地推理） | 即「现有 embedding 语义召回」的代表模型；Python sidecar 的 ColBERT/sparse 模式未测（本任务只用 dense） |
| C 新事件级表示（本任务） | 事件+阶段单元融合 `0.7·dense + 0.3·lexical`（e5-small q8） | 派生层 `lib/event-semantic.js`；阶段派生（检查点 goal/state/dead/next+text ± 时间窗内 userPercept/agentTrace/sharedGround/commitments），无检查点事件整事件 fallback |

- 单元：27 事件 → **63 单元**（27 事件级 + 36 阶段级；检查点 35 个，其中 31 个带 `goal/state/next` 派生信号）。
- 探针：30 条手写查询，全部来自真实事件内容，分两类：
  - `keyword` 17 条：贴近真实查询词面（标识符、端口、文件名、错误码）；
  - `paraphrase` 13 条：跨表述改写，刻意避开生僻标识符，考察语义召回。
- 弱标注：每条探针给出相关事件集合（允许同主题多事件），三条路线同口径比较；路线 C 为单元排序后按事件去重，再与 A/B 事件层对齐。
- 指标：P@5、R@5、MRR、Top5 误报数/漏报数、Top5 可解释率（命中项能给出共享关键词依据的比例）、Top5 平均共享关键词数。

## 2. 相关性（真实 27 事件 / 63 单元 / 30 探针）

| 路线 | P@5 | R@5 | MRR | Top5 误报 | Top5 漏报 | 可解释率@5 |
|---|---|---|---|---|---|---|
| A 规则/词法 | 0.3067 | 0.9667 | 1.0000 | 104 | 2 | 0.4867 |
| B 事件级 dense-only（**BGE-M3 q8 实测**） | 0.3000 | 0.9500 | 1.0000 | 105 | 3 | n/a |
| **C 事件+阶段融合** | **0.3133** | **0.9833** | **1.0000** | **103** | **1** | 0.4000 |

分类型（B 为 BGE-M3 实测）：

| 类型 | 路线 | P@5 | R@5 | MRR | 误报 | 漏报 | 可解释率@5 |
|---|---|---|---|---|---|---|---|
| keyword ×17 | A | 0.3059 | 1.0000 | 1.0 | 59 | 0 | 0.4706 |
| | B | 0.3059 | 1.0000 | 1.0 | 59 | 0 | n/a |
| | C | 0.3059 | 1.0000 | 1.0 | 59 | 0 | 0.4000 |
| paraphrase ×13 | A | 0.3077 | 0.9231 | 1.0 | 45 | 2 | 0.5077 |
| | B | 0.2923 | 0.8846 | 1.0 | 46 | 3 | n/a |
| | C | 0.3231 | 0.9615 | 1.0 | 44 | 1 | 0.4000 |

读法：
- 真实语料仅 27 个事件且主题彼此差异大，P@5 上限约 0.31（相关集多数为 1–2 个事件），三路 P@5 差异不显著；区分度主要在 **R@5 / 漏报**：三路 MRR 均 1.0，B（真实 BGE-M3）在 3 条多事件弱标注的跨表述探针上各漏 1 个相关事件（R@5 0.8846），C 的 R@5 0.9833 为三路最高。
- 有趣的是：单看 dense 召回，e5-small（C 的 dense 分）在生僻标识符型查询上并不弱于 BGE-M3-large —— 本语料查询与事件文本同源（同一工作流产出），词面重叠度高，模型容量优势被压缩；BGE-M3 的优势预期出现在更大语料与更远距表述的场景。
- C 的阶段级单元让「阶段细节类」查询（如「阶段 1 把宏改纯公式」「在表单保存时自动补全物料」）可以命中事件内阶段单元并去重到事件，R@5 0.9833 为三路最高。
- C 的 Top5 可解释率 0.40 低于词法 A 的 0.49，因为融合把少量纯 dense 命中推到 Top5（无共享关键词）；但所有候选卡都同时给出「词法依据 / 来源字段 / 相似度分项」，单条展开可解释率为 100%（每条候选均含关键词依据、来源 `event/stage`、相似度构成）。

## 3. 稳定性

| 项 | 结果 |
|---|---|
| 同一查询重复 embedding | 30/30 逐字节相同 |
| 同一查询重复排序 | 确定性排序（`score desc, unitId asc` 破平），30/30 相同 |
| 事件输入随机打乱后 Top5 事件集合 | 30/30 相同 |
| 冷启动（含 embedding）vs 缓存命中载荷的 units 与 2D 坐标 | 完全一致 |
| 2D 语义空间投影 | 幂迭代 PCA 确定性（同一向量集坐标逐位一致，单测覆盖） |

## 4. 纠正与撤回（派生层只读）

| 项 | 结果 |
|---|---|
| 事件库文件字节在构建载荷前后 | 未变化（只读） |
| 修改某个检查点文本后重算 | 新文本立即反映到阶段单元与关键词 |
| 事件被移除后重算 | 该事件的单元与候选全部消失 |
| 编辑后受影响的 embedding 缓存条目 | 仅缺失项重算（实测 misses=1），旧条目按 key（`sha256(model+text)`）自然失效 |
| 回写事件/归属/检索/上下文 | 无（派生层无写入接口） |

## 5. 延迟、内存与磁盘

| 指标 | 实测（Windows / Node v22.23.4 / e5-small q8） |
|---|---|
| 全量 63 单元首跑 embedding（冷） | ~4.8 s（首次加载模型+推理） |
| 仅 27 事件级单元 embedding | ~1.8 s |
| 单条查询 embedding 均值 | ~10 ms |
| 完整载荷 HTTP 冷启动（/state?eventSemantic=1） | ~3.2 s |
| 完整载荷缓存命中 | ~108 ms |
| 零模型降级（纯词法，63 单元） | ~55 ms |
| BGE-M3（route B）：加载 / 27 事件 embedding / 单条查询均值 | 2.5 s / 15.7 s / ~40 ms（transformers.js ONNX q8 本地推理） |
| 路线 A 单查询平均 | ~1.7 ms |
| 路线 C 单查询平均（embedding 缓存命中后） | ~1.8 ms |
| 路线 C 语义不可用时单查询平均 | ~1.5 ms |
| 进程 RSS 增量（构建载荷后） | ~21 MB（heapUsed ~190 MB，含两个模型） |
| 磁盘缓存 `memory/semantic/event-semantic-cache.json` | 233,352 B，64 条目（上限 2048 条，按 `at` 裁剪） |
| 单次载荷 JSON | 205,491 B（63 单元 + 关键词图 + 100 条候选 + 坐标） |
| 未就绪/空/错 | 显式 `semantic.ready=false, degraded=true, reason`；`candidates.mode:'lexical'`；`space.ready=false, coords:null`；空库返回 `units:[]`；未知 session 返回 400；事件库损坏返回 500 |

## 6. 页面候选卡（单元↔单元，与上面事件级召回口径不同）

| 项 | 实测 |
|---|---|
| 模式 | `fused`（0.7 dense + 0.3 lexical），阈值 0.72 |
| 候选总数 | 100 条（63 单元，平均 1.59 条/单元） |
| 带共享关键词依据的候选比例 | 99% |
| 真实数据 dense 余弦分布 | min 0.928 / median 0.9583 / max 0.9817（e5-small 在短事件文本上整体偏高，故阈值需配词法分与绝对门槛） |

说明：真实语料事件主题差异大，dense 余弦普遍 >0.92；阈值 0.72 对应 100 条候选，阈值 0.65 时 285 条、几乎每单元满载。页面候选设计为「只读线索」，每条展示融合分构成、共享关键词、来源与相似度分项。

## 7. 复现与脚本

- 评测脚本：`tools/event-semantic-experiment.mjs`（只读真实事件库；如需改副本，传入 `EVENT_SEMANTIC_STORE_ROOT` 环境变量指向复制的 `memory/workspaces` 目录）。route B 自动加载真实 BGE-M3（需 `@huggingface/transformers` 与 `~/.cache/dsh-bge-m3` 模型缓存；不可用时回退 e5-small dense 代理并在 JSON `environment.bgeM3.error` 标注）。
- 单测：`node tests/smoke/smoke-test-task-b-event-semantic.mjs`
- 真实 API 集成（真实 apply 插件桩 + 真实 e5-small）：`node tests/smoke/smoke-test-task-b-event-semantic-api.mjs`
- 客户端运行时（工厂真加载 + 渲染 + 切换/展开/降级）：`node tests/smoke/smoke-test-task-b-event-semantic-ui.mjs`

## 8. 局限与未验证项

1. **BGE-M3 仅 dense 模式**：路线 B 为真实 BGE-M3（`onnx-community/bge-m3-ONNX` int8 q8，CLS pooling，transformers.js 本地推理）；Python sidecar 的 ColBERT 多向量与 sparse 模式未测（页面与派生层只用 dense）。模型缓存默认位于 `~/.cache/dsh-bge-m3`，可用 `DAM_HF_CACHE`/`DAM_BGE_M3_MODEL` 覆盖；加载失败自动回退 e5-small dense 代理并在结果里标注。
2. 语料规模小（27 事件 / 63 单元），P@5 区分度有限；探针弱标注由开发者按事件内容手写，存在标注偏差。
3. 浅色主题已在真实宿主切换实测（05/06 两图）；录屏以 WebM 交互演示代替逐帧验收（`screenshots/task-b-demo.webm`，暗→亮主题、关键词图↔语义空间、候选依据展开、窄屏折叠）。

## 9. 真实宿主界面验证

- 方式：`dsh --profile web --no-open` 启动真实宿主（隔离 `DSH_HOME`，profile 的 `node_modules/@a9i5k4/dsh-auto-memory` 指向本仓库工作树以加载本分支代码；事件库为真实事件库的副本）。未改动本机真实 profile 的已安装插件。
- 打开真实会话后，`conversation.view` 页签栏呈现：`对话 | 轨迹 | 记忆 | 白板看板 | 语义分析`（本页签独立注册为最后一项，未挤占既有页签）。
- 点击「语义分析」后：`GET /event-list?all=1` 返回 5 个事件（当前会话所在工作区），`GET /state?eventSemantic=1` 返回 `14 单元`、`语义链 · 就绪`、`关键词图`、`只读候选 2` 条（融合分 0.83 / 0.74，含语义分、词法分、共享关键词与「查看依据 / 设为当前单元」）。
- 截图（`docs/event-semantic/screenshots/`）：
  - `01-keyword-graph.png`：真实宿主暗色主题，默认关键词图 + 左侧时间范围/事件与阶段 + 右侧只读候选卡；
  - `02-semantic-space.png`：切换到语义空间（2D PCA 坐标轴、说明「2D PCA 仅用于展示，相似度以原始向量余弦为准」）；
  - `03-candidate-basis.png`：展开「查看依据」（关键词依据权重、相似度构成公式、来源字段）；
  - `04-narrow-900.png`：900px 窄视口（侧栏收为图标栏，左右列折叠，图与候选仍可用）；
  - `05-light-keyword-graph.png` / `06-light-semantic-space.png`：**浅色主题**（宿主外观档切换为浅色实测；页面底色、卡片、候选与图配色随 iter5 浅色 token 正常翻转）；
  - `task-b-demo.webm`：真实宿主交互录屏（WebM/VP9，暗→浅主题切换、页签进入、关键词图↔语义空间、候选「查看依据」展开、900px 窄屏折叠/还原）。
- 修复记录：首版浅色截图发现页签头部出现深色横带（宿主全局 `header{}` 玻璃底样式命中了我们的 `<header>`，且页面根未铺 `--i5-bg`）；已改为 `div` + `.dam-es-page{background:var(--i5-bg)}`，浅/暗双主题复验通过（05/06 为修复后重摄）。
- 空工作区路径亦在真实宿主中观察到：`/event-list 0 · 0 单元` + 显式空态文案，不崩溃、不伪造数据。
