# Python 后端与语义/嵌入子系统 — preview vs release/3.4.10 只读审计

| 项 | 值 |
|---|---|
| 审计者 | audit-python (子代理) |
| 日期 | 2026-12-21 |
| 模式 | **只读**, 未修改任何代码 |
| 审计对象 | `preview` @ `6b3d87aa` vs `release/3.4.10` @ `07f87d92` |
| 本报告范围 | 任务指定的 15 个 lib/ 文件 |

---

## 0. 结论速览 (先读这段)

### 0.1 拓扑前提被修正: preview 是**旧**的, release 是**新**的

任务书的框架默认 preview 是修复后的一侧 ("preview 是否包含 release 没有的…"、"哪边是修复后的")。实测拓扑与此相反:

```
merge-base(preview, HEAD) = e951d9eb   (2026-09-30)
HEAD (release/3.4.10)     = 07f87d92   (2026-12-21)   ← 晚 21 天, 已发布 v3.4.10
preview                   = 6b3d87aa   (2026-12-04)   ← 3.4.4 开发树, 已冻结
```

复算: `git merge-base preview HEAD` / `git log -1 --format=%ci HEAD` / `git log -1 --format=%ci preview`

两侧自 e951d9eb 分叉后**各自独立演进**: release 侧 265 个提交, preview 侧 651 个提交 (含大量上游回流)。所以"两边都有对方没有的改动"是常态, 必须**逐项按提交时间 + 语义**判定, 不能整体选边。

### 0.2 15 个文件的最终分布

| 归属 | 数量 | 文件 |
|---|---|---|
| **release 更新** (preview 相对落后) | 11 | water-window, fact-store, python-setup, python-sidecar-client, python-runtime, rules-layer, semantic-decide, official-compaction, config-io, plan-redraw, memory-hub, upgrade-links |
| **preview 更新** (release 真缺此修复) | 1 | **tier0-catalog** |
| **纯注释/零行为差异** (噪声) | 2 | hub-message-filter, session-archive |

> 注: 上表 release 行实际列了 12 个名字, 合并计为 11 类 (upgrade-links 属运营配置非代码, 见 §6)。

### 0.3 对任务书的直接影响

1. `4099aaff` **不存在**; 基线提交是 `4059aaff`。
2. 基线可复算, 且与任务书给的数字吻合 (见 §1)。
3. **不建议**把 preview 的改动整体反向移植到 release — 那样会把 release 的两个高危修复回退掉 (water-window 的 #588、fact-store 的显式事实保护)。

---

## 1. 基线与可复算命令

```bash
cd D:/dsh-auto-memory

# 任务书给的 32 文件 / 基线 — 在 lib/ 作用域复算得到同一数量级
git diff --ignore-cr-at-eol --shortstat preview 4059aaff -- lib/
#  => 32 files changed, 4631 insertions(+), 3440 deletions(-)

# 本报告 15 个文件
git diff --ignore-cr-at-eol --shortstat preview 4059aaff -- <15 个文件>
#  => 15 files changed, 897 insertions(+), 369 deletions(-)

# 关键: 4059aaff..HEAD 对本范围**零改动** (两个端点结果逐字节一致)
git diff --ignore-cr-at-eol --shortstat preview HEAD -- <15 个文件>
#  => 15 files changed, 897 insertions(+), 369 deletions(-)   ← 同上
```

**判断依据**: `4059aaff` 是 HEAD 之前的文档提交; 其后的 `07f87d92` (rescue) 只新增 5 个 `lib/injection/*` 文件, 不触及本范围 (`git show --name-only --pretty=format: 07f87d92`)。故本报告结论对两个端点都成立。

**硬约束遵守**: 全程 `--ignore-cr-at-eol` (release 侧 LF / preview 侧 CRLF)。为便于比对, 两版源码已导出到 `C:/Users/JH Z/AppData/Local/Temp/audit-py/{prev,rel}/`。

---

## 2. water-window.js — 307 行差异 (投递节奏核心)

### 2.1 哪边更新

**release 更新, 且是完整的重写。** preview 不包含。

```bash
git log --format='%h %ad %s' --date=short -S'lastCommittedCompactionPre' HEAD -- lib/water-window.js
#  => c3d86dff 2026-12-03 release: prepare v3.4.7 reliability fixes
git log --format='%h %ad %s' --date=short -S'currentRouteOnly' preview -- lib/water-window.js
#  => (空)  → preview 从未有过这组符号
```

`c3d86dff` (12-03) 晚于 preview 在本文件的最后一笔 `e338473f` (11-05) 近一个月。

### 2.2 判定逻辑的真实差异 (4 组, 全部是 release 更强)

| # | 功能 | preview 状态 | release 状态 | 依据 |
|---|---|---|---|---|
| 1 | 水位硬信号只认「已提交压缩」 | 任意 `compaction/summary` 即推水位 (含被中止/未替换的) | `lastCommittedCompactionPre()` 要求 summary 的 seq 同时出现在 `compaction/end`(无 error) 且被 `user/message surfaceOp=replace` 的 `sourceEventSeqs` 覆盖 | release `lib/water-window.js:196-231`; 回归 `tests/smoke/smoke-test-issue588-water-evidence.mjs:82-88` |
| 2 | 280 行差异的主因: 路由作用域 | `scanPressureSignalsPre(events)` 全量扫, 会借到**上一个模型/继承来的**事件 | `scanPressureSignalsPre(events, { currentRouteOnly, inheritedEventCount })`, 从 `max(span.first, inheritedEventCount)` 起扫 | release `:284-296` vs preview `:178-215` |
| 3 | overflow 错误解析 | 只接受 `CONTEXT_WINDOW_EXCEEDED` 或 `maximum context length` 字面量, 且 `d+` 不容忍千分位 | `readOverflowPre()`: 排除 QUOTA/AUTH/RATE_LIMIT/401/403/429 误判, 容错千分位, 校验 `message+completion==requested` 才认 | release `:242-263` vs preview `:304-330` |
| 4 | 模型边界亲和 (#428) 与 YAML 解析 | `findSessionModelPre` 两遍倒序 | `sessionModelSpanPre` 正向单遍; `parseModelWindowsPre` 改为缩进感知 + `Object.create(null)` + 重复冲突置 0 | release `:148-201`, `:19-72` vs preview `:118-175` |

**要点**: preview 的 `scanPressureSignalsPre` 仍保留 K2 注释里的"只认 summary"(preview `:315`), 但那只解决"一次压缩双触发"。release 进一步解决了**"压缩被中止/未真正替换上下文却推了水位"** —— 这是 preview 没有的语义。

### 2.3 严重度: **高**

这两个函数决定"何时弹接续卡 / 何时强制压缩"。反向移植 preview 版本 = 回退 #588 修复, 并丢失 `currentRouteOnly`/`inheritedEventCount`; 而 release 的 `lib/index.js:7000` 与 `:6720` 正是按新签名调用 (`pickWindowPre(..., true)`), 签名回退会**直接破编译期链接**。

---

## 3. fact-store.js — 144 行差异 (事实存储与冲突检测)

### 3.1 直接回答: preview 是否包含 release 没有的冲突检测逻辑?

**不是。反而相反。** 冲突/取代相关的**防护**全部是 release 独有:

```bash
git grep -n 'explicit-fact-protected\|hasUserFact\|supersedePersistFailure\|restoreFactStats\|isActiveTuple\|factsOnly' HEAD -- lib/fact-store.js
#   => 全部命中
git grep -n 'explicit-fact-protected\|hasUserFact\|supersedePersistFailure\|restoreFactStats' preview -- lib/fact-store.js
#   => 全部无命中 (退出码 1)
```

| 功能 | preview 状态 | release 状态 | 依据 |
|---|---|---|---|
| 推断事实不得覆盖用户事实 (#550) | 无: `supersede` 直接撤销 `active[0]` | `hasUserFact && sourceKind!=='explicit'` ⇒ `supersede-blocked/explicit-fact-protected`; 同值则 `inference-blocked` | release `lib/fact-store.js:745-753` |
| 多元组歧义保护 | 无 | `replacing && active.length>1` ⇒ `supersede-blocked/ambiguous-active-facts` | release `:755-757` |
| supersede 原子化 | 先改存活态再 upsert, 失败不回滚 | 克隆-暂存-回滚: `facts=facts.map(cloneFact)` + `finally { if(!committed) 还原 stats/lastPrune }` | release `:497-505`, `:762-786` |
| 批内只落事实快照 | 每次 flush 都写冲突集 | `persist({ factsOnly })` + `batchFactsOnly` 合取 | release `:478`, `:1027-1034`, `:1266-1271` |
| 落盘失败必须可重试 | `seen.add(key)` 先占位 ⇒ 失败后再也不重试 | `retryable = persisted===false` ⇒ **不**占位, 回执带 `retryable:true` | release `ingestJudgementRows` (`:1360+`) |

### 3.2 preview 侧确有的内容 (但已被 release 以更强形式覆盖)

preview 的 11-08/11-09 三项 1.2 工作 (`7974d930`/`231e67ff`/`594b37c2`: 冲突集迁出 `hub/facts-conflicts.json`、冲突可能性分层、`resolveConflict` 留痕) **在 release 存在同名导出** (`CONFLICT_LIKELIHOOD_PRE_V1` `:384`, `classifyConflictLikelihoodPre` `:395`, 两侧行号一致), 说明这部分**已被 release 吸收**; 本文件 144 行差异里不含丢失。

### 3.3 严重度: **高** (数据安全)

缺失 #550 ⇒ 一条推断事实就能覆盖用户显式声明; 缺失 `retryable` ⇒ 一次落盘失败让该行永久不再入库。同文件 `memory-hub.js:142` 在 release 侧已配套 `r.persisted !== false` 守卫, 见 §6.4。

---

## 4. python-setup.js — 381 行差异 (+ python-runtime.js 89 行)

### 4.1 直接回答任务书的 #602 疑问

**#602 冷启动修复不在 `python-setup.js`, 在 `python-sidecar-client.js`。** 两者容易混: 前者是"装 Python 环境", 后者是"起 Python 侧车进程并判它是否活着"。

`python-setup.js` 的 381 行来自另一个提交 `c3d86dff` (v3.4.7 reliability), 与 #602 属同一批但职责不同。

### 4.2 release 多了什么 (全部为 release 独有, preview 从未有过)

```bash
git log --format='%h %ad %s' --date=short -S'runInstallCommand' HEAD -- lib/python-setup.js lib/python-runtime.js
#  => c3d86dff 2026-12-03 release: prepare v3.4.7 reliability fixes
git log --format='%h %ad %s' --date=short -S'runInstallCommand' preview -- lib/python-setup.js lib/python-runtime.js
#  => (空)
```

| 功能 | preview 状态 | release 状态 | 依据 |
|---|---|---|---|
| 安装即建**候选 venv** 再原子发布 | 直接装进 `.venv`(装坏即污染正式环境) | `venv-<24hex>` 候选目录装好→验证→把 id 写进 `managedPythonVenv` 才算发布 | release `lib/python-setup.js:445`, `:482` |
| 取消/超时可真正回收 | 无 (只有 900s 硬超时) | `runInstallCommand()`: 有界 tail、Unix 进程组 SIGKILL、Windows `taskkill /T /F`、`cleanupSafe` 才允许删候选 | release `:37-96` |
| 跨进程安装互斥 | 无 | `installLockPath() = engineRoot()+'.install'`, 装在锁外以免卸载误删 | release `:151`, `:165`; `:521`(uninstall 侧 `acquireSharedStateLockSync`) |
| 发布前并发改配置检测 | 无 | `saveEmbeddingConfig(..., beforeSave)` 比对 `managedPythonVenv/gpu/4 个 model key` 未变, 否则"安装期间引擎配置已改变" | release `:251`, `:482-487` |
| 探针真跑推理并校验两块 EP | `import ...; print("deps-ok")` | `PY_MANAGED_DEPS_PROBE_SCRIPT`: 装 ONNX Add 图真跑、`disable_fallback`、CUDA 时校验 BGE session、拒绝两版 onnxruntime 并存 | release `lib/python-runtime.js:34-73` |
| 只认托管 venv 身份 | 无 (恒 `.venv`) | `isManagedPythonVenvPre` / `activeSetupPythonPre` | release `lib/python-runtime.js:91`, `:96` |

### 4.3 preview 多了什么

**相对旧基线** preview 有一笔 `d04d7772` (10-17, 吸收社区 settings-fixes: Python 身份初始化 + 设置页生效链)。**相对 release, preview 未多出任何装装逻辑** —— release 用整条新管线覆盖了它, 并保留 "显式身份优先" 口径 (`withSetupIdentity`, release `:246-250`)。

### 4.4 严重度: **中-高**

release 的模型是"装坏不影响在用环境"。回退到 preview = 恢复"pip 直接装进正式 venv, 中途失败即半成品"。

---

## 5. rules-layer.js — 64 行差异 (规约预算)

### 5.1 直接回答: 这**不是**预算问题

注入预算的实现两侧**逐字节相同**, 连常量都一样:

```bash
git grep -n 'RULES_BUDGET_FALLBACK_PRE_V1' HEAD   -- lib/rules-layer.js   # :600 = { user: 4000, project: 6000 }
git grep -n 'RULES_BUDGET_FALLBACK_PRE_V1' preview -- lib/rules-layer.js   # :600 = 同一行, 相同字面量
```

两侧 `:514-548` 的 `_budgetOf/_audit/userBudget/projBudget` 完全一致。**134 条硬约束的超预算行为在两侧没有差异。**

### 5.2 64 行的真实内容: #601 迁移判据

| 功能 | preview 状态 | release 状态 | 依据 |
|---|---|---|---|
| 单工作区 legacy 判定 | 仅有 `!anchors` 硬判据 (#520) | 新增 `legacyScope:'workspace'` + `hasStableEventizedContentPre()`, 空壳 event 不得豁免旧笔记 | release `lib/rules-layer.js:680-700`, `:708`, `:756` |
| 稳定事件化证据 | 无 | `stableEventized` 与 `eventized`(raw>0) 分家, 新理由码 `event-store-incomplete` | release `:735`, `:760`, `:766` |
| projected 文本范围 | 恒 `user+notes` | workspace 模式只读 project notes (锚点/长条目口径同步) | release `:744`, `:749` |

```bash
git grep -n 'stableEventized\|legacyScope\|event-store-incomplete' HEAD    -- lib/rules-layer.js   # 命中
git grep -n 'stableEventized\|legacyScope\|event-store-incomplete' preview -- lib/rules-layer.js   # 无命中 (退出码 1)
```

### 5.3 严重度: **中**

只影响"是否提示迁移"的判定, 不影响预算与注入内容。release 更新。

---

## 6. semantic-decide.js — 8 行: 修复, 不是回退

### 6.1 这 8 行改了什么

preview `:223`: `snap = { intentProb, dialogueAct, taskNeed, echoRisk, completeness, lane, margin }`  
release `:224-229`: 同一对象**追加** `denseTop` 与 `containment` (均 `Number.isFinite` 归一化)。

release 侧源码注释自证 (`lib/semantic-decide.js:221-223`):

> `// 2026-12-19: same shape as python/m7_activation_features_v2.py finish() -- the`  
> `// snapshot reports the dense raw value so the emit reason can print dense= honestly.`  
> `// Reporting only: the decision still reads features.denseTop.`

### 6.2 判定: **修复 (纯诊断增强), 非回退**

| 维度 | 结论 | 依据 |
|---|---|---|
| 是否改变判定 | **否** | 注释显式 "Reporting only"; `decideActivationV2` 的选道逻辑未动 |
| 是否只影响可观测性 | **是** | 让 emit 理由能打印真实 `dense=` 而不再是 0 |
| 是否与 Python 侧对齐 | 是 | 对齐 `python/m7_activation_features_v2.py` 的 `snapshot` 形状 |
| 提交 | `64de09b0` (12-19) | 晚于 preview 全部内容 |

唯一需留意: `snap` 是打进诊断包的 JSON 形状, **若有夹具逐字断言 snapshot 键集合会红**。此项属"需要跑回归确认", 不是逻辑风险。严重度 **低**。

---

## 7. 零散小改动逐条判定

| 文件 | 行数 | 改了什么 | 哪边更新 | 性质 | 严重度 | 依据 |
|---|---|---|---|---|---|---|
| **tier0-catalog.js** | 2 | `renderCatalogLinePre(rec)` → `renderCatalogLinePre(rec, cfg)` 第三轮回填路径 | **preview** | **真修复, release 缺失** | **中** | preview `5642f48b` (12-01) "retain truncation notes and title-only refill"; preview `:667`; release `:667` 少 `, cfg` |
| config-io.js | 24 | `writeTextAtomicPre(file,text,options)` + `beforeRename` 同步闸门 + `rename` 注入 + `code` 透传 | release (`d72372b3`, 12-14) | 修复 (#602 取消/提交线性化点) | 中 | release `lib/config-io.js:129-131` |
| plan-redraw.js | 9 | 透传 `beforeCommit/rename/onCommitted` 给 PLAN 写锁 | release (`d72372b3`) | 修复 (#602 取消安全) | 中 | release `lib/plan-redraw.js:10`, `:29-31` |
| memory-hub.js | 3 | `accepted = r.ok!==false && r.persisted!==false`; 回执带 `storeReason` | release (`b93f3989`, 11-26) | 修复 (拒收不再被记成 consumed) | 中 | release `lib/memory-hub.js:142`, `:147` |
| official-compaction.js | 52 | `pickOfficialParamsPre(..., triggerTokens)` 改为"按实际窗口算最早触发线", 返回 `{...picked}`; 头部注释换成"新版宿主提供 compaction 服务" | release | 设计演进 (release 更晚且更通用) | 低-中 | release `lib/official-compaction.js:191`; `lib/index.js:6921` 已按新签名调用 |
| upgrade-links.js | 2 | relay `api.dshapi.icu` → `api1.dshapi.icu` | release (`64de09b0`, 12-19) | 运营配置, 非代码 | 低 | release `lib/upgrade-links.js:14` |
| hub-message-filter.js | 7 | **纯 JSDoc**: 删"唯一入口/subagent-settled"段, 换成"调用方须先判收件人" | release (`b93f3989`) | **噪声 (零行为差异)** | 无 | `git diff -U0` 仅注释行; `isHubNoiseMessagePre` 在两侧均存在 |
| session-archive.js | 2 | **纯注释**: `lib/subagent-gc.js` → `通用 session-log 解码模块` | release (`d72372b3`) | **噪声** | 无 | `git diff -U0 preview HEAD -- lib/session-archive.js` 只 1 行注释 |

### 7.1 唯一真正的"preview 有 / release 缺": tier0-catalog

```bash
git grep -n 'renderCatalogLinePre(' HEAD    -- lib/tier0-catalog.js
#  :618 (rec, cfg) / :631 (rec, cfg) / :667 (rec)  ← 缺 cfg / :805 (rec, cfg)
git grep -n 'renderCatalogLinePre(' preview -- lib/tier0-catalog.js
#  四处全部 (rec, cfg)
```

`renderCatalogLinePre(item, opts)` 的 `opts.titleOnly` 会省略结论首句 (`lib/tier0-catalog.js:475-478`)。release 在**第三轮配额回填**这条路径上丢了它 ⇒ 回填时按完整行(含结论)估 token ⇒ 同样预算装下的条目更少。preview 的 `5642f48b` 正是修此处, 并配了断言 (`tests/smoke/smoke-test-c5-tier-inject.mjs:106-108`), 而 **release 侧该断言不存在** (`git grep titleOnly HEAD -- tests/smoke/smoke-test-c5-tier-inject.mjs` 无命中)。

这是本范围**唯一**建议从 preview 单独挑出来的补丁 (2 行 + 1 条测试)。

---

## 8. 汇总判定表

| 功能名 | preview 状态 | release 状态 | 哪边更新 | 差异性质 | 严重度 | 依据 (文件:行) |
|---|---|---|---|---|---|---|
| 水位硬信号(压缩提交证据) | 任意 summary 即推水位 | 只认已提交+已替换的压缩 | **release** | 修复 (#588) | 高 | water-window.js:196-231 |
| 水位路由作用域 | 全量扫, 可串模型 | `currentRouteOnly`+`inheritedEventCount` | **release** | 修复 | 高 | water-window.js:284-296 |
| overflow 错误解析 | 字面量强匹配 | 排除额度/鉴权误解 + 千分位 + 和校验 | **release** | 修复 | 中 | water-window.js:242-263 |
| 模型窗口 YAML 解析 | 正则逐行 | 缩进感知 + null-proto + 冲突置0 | **release** | 修复 | 中 | water-window.js:19-72 |
| 显式事实保护 (#550) | 无 | `explicit-fact-protected` | **release** | 修复 | 高 | fact-store.js:745-753 |
| supersede 原子性 | 无回滚 | 克隆+回滚 | **release** | 修复 | 高 | fact-store.js:762-786 |
| 落盘失败可重试 | 失败即永久占位 | `retryable` 不占位 | **release** | 修复 | 中 | fact-store.js:1360+ |
| Python 安装原子化 | 直装正式 venv | 候选 venv + 原子发布 + 锁 | **release** | 重构修复 | 中-高 | python-setup.js:445,482 |
| Python 取消/回收 | 无 | 进程树回收 + cleanupSafe | **release** | 修复 | 中 | python-setup.js:37-96 |
| 依赖探针真实性 | 仅 import | ONNX 真跑 + EP 校验 | **release** | 修复 | 中 | python-runtime.js:34-73 |
| 侧车冷启动时限 (#602 卡B) | 无 | 独立 180s 启动时限 + 冷启不熔断 | **release** | 修复 | 高 | python-sidecar-client.js:55,484,501 |
| 规约预算 (4000/6000) | 一致 | 一致 | — | 无差异 | 无 | rules-layer.js:600,514-548 |
| 迁移判据 (#601) | 仅 `!anchors` | + `legacyScope`/`stableEventized` | **release** | 修复 | 中 | rules-layer.js:680-766 |
| 语义诊断字段 | 7 键 | +denseTop/containment | **release** | 修复(仅诊断) | 低 | semantic-decide.js:224-229 |
| 官方压缩参数选取 | 元组最小 + ambiguous | 按实际窗口取最早触发线 | **release** | 设计演进 | 低-中 | official-compaction.js:191 |
| 原子写取消闸门 | 无 | `beforeRename` 同步闸门 | **release** | 修复 | 中 | config-io.js:129-131 |
| PLAN 写锁取消钩子 | 无 | `beforeCommit/onCommitted` | **release** | 修复 | 中 | plan-redraw.js:10,29-31 |
| hub 语义拒收口径 | 拒收记成 consumed | `persisted!==false` 守卫 | **release** | 修复 | 中 | memory-hub.js:142 |
| **Tier-0 回填 titleOnly** | **已修** | **缺 `, cfg`** | **preview** | **真漏洞** | **中** | tier0-catalog.js:667 |
| hub 消息过滤 | 行为相同 | 行为相同 | — | 纯注释 | 无 | hub-message-filter.js:98-101 |
| 会话归档 | 行为相同 | 行为相同 | — | 纯注释 | 无 | session-archive.js:17 |
| 升级链接 relay | `api.` | `api1.` | release | 运营 | 低 | upgrade-links.js:14 |

---

## 9. 建议 (只读审计结论, 未执行任何改动)

1. **不要把 preview 反向 merge/移植进 release。** 15 个文件里 11 类 release 更新、2 类纯注释, 只有 1 项 (tier0) 值得挑。整体移植会回退 #588 / #550 / #602 三组高危修复, 并因 `pickWindowPre`/`pickPressureSignalsPre`/`pickOfficialParamsPre` 签名变化**直接打断 `lib/index.js` 的调用点**。
2. **唯一建议挑出的补丁**: `lib/tier0-catalog.js:667` 的 `renderCatalogLinePre(rec)` → `(rec, cfg)` (preview `5642f48b`),连同 `tests/smoke/smoke-test-c5-tier-inject.mjs` 的 titleOnly 断言。2 行 + 1 测试, 无签名风险。
3. **需跑回归确认而非改代码的一项**: `semantic-decide.js` 的 `snap` 新增 2 键 — 若有夹具逐字断言 snapshot 键集合会红。
4. **preview 侧可作为"历史资产"归档**, 不要作为修复来源; 其 1.2 冲突分档工作已被 release 吸收 (§3.2)。

---

## 10. 复算命令汇总

```bash
cd D:/dsh-auto-memory

# 拓扑
git merge-base preview HEAD; git rev-list --count preview..HEAD; git rev-list --count HEAD..preview

# 每文件提交史 (定方向)
git log --format='%h %ad %s' --date=short e951d9eb..HEAD    -- lib/water-window.js
git log --format='%h %ad %s' --date=short e951d9eb..preview -- lib/water-window.js

# 某符号由谁引入 (最硬的"哪边先有")
git log --format='%h %ad %s' --date=short -S'lastCommittedCompactionPre' HEAD -- lib/water-window.js
git log --format='%h %ad %s' --date=short -S'runInstallCommand' HEAD -- lib/python-setup.js lib/python-runtime.js

# 差异 (必须带 --ignore-cr-at-eol)
git diff --ignore-cr-at-eol -U3 preview HEAD -- lib/<file>.js

# 调用点/导出一致性
git grep -n 'pickWindowPre\|scanPressureSignalsPre' HEAD -- lib/index.js
git grep -n '^export ' HEAD -- lib/fact-store.js
```

---

*本报告为只读审计产物。审计期间未修改仓库任何代码, 未执行 merge/cherry-pick/reset/stash/clean/push, 未重启 DSH Desktop。临时产物仅写 `C:/Users/JH Z/AppData/Local/Temp/audit-py/`。*