# 前端与周边子系统差异审计：`preview` vs `release/3.4.10`

- 审计类型：**只读比对**（未修改任何代码；未执行 merge/cherry-pick/reset/stash/clean/建分支；未重启 DSH Desktop）
- 仓库：`D:/dsh-auto-memory`
- 审计员：`audit-frontend`（子代理）
- 时间：2026-12-21 / 2026-12-22
- 待解释对象：**32 文件 / +3,442 / −4,633**（`--ignore-cr-at-eol`）之间的前端与周边子系统部分

---

## 0. 先决结论：两棵树的方向（读这份报告前必须知道）

审计中最重要的发现不是差异内容，而是**差异方向**。所有「preview 有 / release 无」的判断都必须先归因到正确的版本线，否则会把「更旧」误读成「被删」。

| 判据 | `preview` | `release/3.4.10` |
|---|---|---|
| HEAD | `6b3d87aa` · **2026-12-04** | `4059aaff` → 现 `07f87d92` · **2026-12-21** |
| `package.json` version | **3.4.4** | **3.4.10** |
| `lib/client.js` 指纹行 | `client v3.4.4 fingerprint: dsh-0344-final` | `client v3.4.10 fingerprint: dsh-03410-patch` |
| CHANGELOG 最新条目 | `'3.4.4'` | `'3.4.10'`（另有 3.4.9/8/7/6/5） |
| merge-base | `e951d9eb` · 2026-09-30 | 同 |
| `4059aaff..preview` 提交数 | **651** | — |
| `4059aaff..release` 提交数 | — | **2** |

复算命令：
```bash
git log -1 --format='%H %ad %s' --date=iso preview 4059aaff release/3.4.10
git show preview:package.json | grep version
git show release/3.4.10:package.json | grep version
git merge-base preview release/3.4.10
git rev-list --count 4059aaff..preview; git rev-list --count 4059aaff..release/3.4.10
```

**结论：**任务书把 `4059aaff` 写成「基线」而非「旧版」——它其实是 **release 侧的祖先提交**（`git merge-base --is-ancestor 4059aaff release/3.4.10` ⇒ 真），而 `preview` 是 **3.4.4 开发线**，整体老于 release/3.4.10。

因此本报告对每处差异都标注归属：

- **`release 侧新`** = release 在某次发布（3.4.5…3.4.10）里加的，preview 从没拿到；**preview 落后，不是丢失**。
- **`preview 侧新`** = preview 分叉后独有的修复，release 没有；**这类才是真正「release 少了东西」**。

---

## 1. `subagent-compat.js`（release 有）vs `subagent-gc.js`（preview 有）

### 1.1 结论：**不是同一功能的演进**，是两件互不相干的事

| 维度 | `lib/subagent-compat.js`（release 独有，16,163 B） | `lib/subagent-gc.js`（preview 独有，26,923 B） |
|---|---|---|
| 文件头自述 | `Subagent host compatibility for DSH 0.2.x/0.3.x. Pure functions only: no IO, timers…` | 会话目录扫描 / 搬移 / 回收 |
| 导出 | `subagentDiagnosticTextPre`、`subagentResultReceiptPre`、`subagentStartErrorOutcomePre`、`subagentImplementationInventoryPre`、`selectSubagentImplementationPre`、`subagentOutcomeSummaryPre` | `scanPluginSubagentSessions`、`findPluginSubagentSession`、`recordCompletedSubagent`、`recycleSessions`、`purgeSubagentCatalog`、`decodeZstdFrames`… |
| 职责 | **子代理返回值/错误的规范化与回执**（错误码、可重试判定、密钥脱敏、实现名选择） | **子代理痕迹回收**（把一次性子代理会话移入 `~/.dsh/subagent-gc-backup`） |
| 有无 IO | 无（纯函数） | 有（readdir / rename / 写收据） |

复算命令：
```bash
git show release/3.4.10:lib/subagent-compat.js | head -5
git show release/3.4.10:lib/subagent-compat.js | grep -E 'export (function|const)'
git show preview:lib/subagent-gc.js | grep -E 'export (function|const)'
```

**判断依据：**两者导出名集合**零交集**（无一个同名导出）；文件头自述职责不同；一个纯函数、一个做文件搬移。⇒ **不存在「compat 被 gc 取代」的演进关系**。

### 1.2 preview 是否丢失子代理回收能力？—— 方向相反

| 事实 | 证据 |
|---|---|
| `subagent-gc.js` 在分叉点 `e951d9eb` **已存在**（17,074 B） | `git cat-file -e e951d9eb:lib/subagent-gc.js` ⇒ 命中 |
| 它在 preview 加入于 `2e8d112a`（2026-09-08，v2.2.4） | `git log --diff-filter=A -- lib/subagent-gc.js preview` |
| **是 release 删掉了它**，于 `d72372b3`（2026-12-14） | `git log --diff-filter=D -- lib/subagent-gc.js release/3.4.10` |
| release 把回收改成**退役空实现** | `release/3.4.10:lib/index.js:19475` → `async recycleSubagentSession() { return { ok:false, retired:true, reason:'subagent-gc-retired' } }`；`:19867` → `async subagentGcSweep() { … recycled:0, catalogPurged:0 }` |
| 路由也退役 | `release/3.4.10:lib/index.js:29259` 直接回 `{ ok:false, retired:true, reason:'subagent-gc-retired', recycled:0, catalogPurged:0 }` |
| 退役是**有意为之**，并有回归测试守着 | `release/3.4.10:tests/smoke/smoke-test-subagent-gc.mjs:70,79` → `assert.equal(await exists(path.join(home,'subagent-gc-backup')), false)`；`tests/smoke/smoke-test-api-paths.mjs:25` 注释「退役兼容端点（只回 retired，不扫描、不搬移、不清 catalog）」 |
| 残留消费者仅是 `subagent-gc-backup` **只读**路径 | `release/3.4.10:tests/smoke/smoke-test-issue358-374-host-recovery.mjs:18`、`smoke-test-issue358-projcache-domains.mjs:27` |

复算命令：
```bash
git cat-file -e e951d9eb:lib/subagent-gc.js; git cat-file -s e951d9eb:lib/subagent-gc.js
git log --format='%h %ad %s' --date=short --diff-filter=A -- lib/subagent-gc.js preview
git log --format='%h %ad %s' --date=short --diff-filter=D -- lib/subagent-gc.js release/3.4.10
git grep -n 'subagent-gc-retired' release/3.4.10 -- lib tests
```

**结论：**

- release **不是丢**了子代理回收，而是**主动退役**了它，用 `retired:true` 空实现 + 两条回归测试固定住「不再搬移」这一契约。
- `index.js` 里**没有等价逻辑**——`recycleSubagentSession` / `subagentGcSweep` 都是桩；`git grep 'recycleSessions' release/3.4.10 -- lib` 无命中。
- **真正丢失的候选方向相反**：release 有 `subagent-compat.js`（子代理错误/回执规范化），而 preview **完全没有**任何等价实现（`git grep -E 'subagentResultReceiptPre|subagentDiagnosticTextPre|selectSubagentImplementationPre' preview -- lib` ⇒ **0 命中**）。但这是「preview 尚未移植的新模块」，不构成对 3.4.10 的回退。

---

## 2. `upgrade-job-state.js`（release 独有，55 行）在 preview 里对应什么？

### 2.1 结论：**不是「升级任务状态机」，而是「状态文件原子发布 + 跨进程归属判定」**。preview 有语义等价但**强度更弱**的手写实现。

### 2.2 release 侧（`release/3.4.10:lib/upgrade-job-state.js`）

| 导出 | 行 | 职责 |
|---|---|---|
| `readUpgradeJobState(file)` | 5–18 | 读 JSON；`ENOENT` ⇒ `{}`；非对象 ⇒ throw `invalid upgrade job state` |
| `publishUpgradeJobState(file, state)` | 21–32 | **写临时文件 `wx` → `renameSync`** 原子发布（注释原文：`Publish complete JSON for lock-free readers`） |
| `newUpgradeJobOwner()` | 34–36 | `{ host: hostname(), pid: process.pid, dispatch: 'unstarted' }` |
| `inspectUpgradeJobOwner(state, epoch, inflightJobs)` | 38–55 | 跨进程归属判定：`phase!=='running'` ⇒ `start`；缺 jobId/epoch ⇒ `inspect/identity-missing`；同 epoch 且在飞 ⇒ `reuse`；host/pid 不符 ⇒ `inspect/owner-unverified`；`kill(pid,0)` 成功 ⇒ `reuse`；`ESRCH` 且 dispatch ∈ {unstarted,local} ⇒ **`recover`**；否则 `inspect/execution-unverified` |

### 2.3 preview 侧（`preview:lib/index.js:11186–11240`）

| preview 实现 | 行 | 与 release 的差异 |
|---|---|---|
| `upgradeStatePathPre` | 11186 | **逐字相同**（同注释、同 `resolvePaths` → `this.state.userDir` 回退） |
| `readUpgradeStatePre` | 11205 | 语义等价但**手写**：`existsSync` + `readFileSync` + `JSON.parse` + 类型判定，损坏 ⇒ `{}` |
| `writeUpgradeStatePre` | 11224 | **非原子**：`writeFileSync(p, JSON.stringify(next,null,2))`，**无 temp+rename**；**无 `withSharedStateLock`**；**无 expected/CAS** |
| 归属判定 | 11929 | 换成 `judgeUpgradeJobRecoveryPre({diskPhase,diskJobId,diskEpoch,currentEpoch,inflightIds})`（`lib/team-baseline.js`），**纯函数、不保 PID 活性判据**；返回值 `reuse/restart/inspect`（release 用 `start/reuse/recover/inspect`） |

复算命令：
```bash
git show release/3.4.10:lib/upgrade-job-state.js
git show release/3.4.10:lib/index.js | sed -n '11558,11640p'
git show preview:lib/index.js | sed -n '11186,11250p'
git show preview:lib/index.js | sed -n '11920,11975p'
```

### 2.4 用户可见影响

| 能力 | preview | release/3.4.10 |
|---|---|---|
| 状态文件**原子**发布（崩溃不留半截 JSON） | ✗ 直接覆盖写 | ✓ temp + `wx` + rename |
| 跨进程 CAS（`upgrade-state-changed` 丢弃过期写） | ✗ | ✓ `writeUpgradeStatePre` 带 `expected` 与 `withSharedStateLock` |
| 僵尸任务识别（进程已死的 running） | 部分：靠 epoch + inflight 集合，**进程重启后**判 `restart` | 更强：`kill(pid,0)` + `ESRCH` + dispatch 三态，能区分「已死可恢复」与「归属不明」 |
| 多机语义 | 只比 epoch | 比对 `hostname()`，跨机不误认领 |

**结论：**preview **有**升级向导状态机（`startUpgradeJobPre` / `finishUpgradeJobPre` / `writeUpgradeStatePre` 都在，**向导不会失效**）；缺的是 3.4.10 期间加固的三层保证：**原子发布、文件锁 CAS、PID 级归属复核**。风险面是崩溃/并发下可能读到半写状态或覆盖他人写入，属**可靠性缺口而非功能缺失**。

---

## 3. `degenerate-text.js`（release 独有，110 行）是干什么的？

### 3.1 结论：**重复文本折叠（防模型复读刷屏）**，只在**展示副本**上生效。preview **完全没有等价实现**。

```js
// release/3.4.10:lib/degenerate-text.js:1
// Bounded repetition folding for continuation display copies only.
// Pure functions: no IO, timers, environment reads, or session mutation.
export const DEGENERATE_TEXT_VERSION = 'memory_degenerate_text_pre_v1'
export const REPEAT_COLLAPSED_MARK = '…（同一段重复 '
export const REPEAT_DEFAULTS = { minRepeats:3, minPeriod:6, maxPeriod:400, minCoverage:0.55, minUnitDistinct:2, maxScanChars:20000, maxComparisons:2000000 }
export function isStructuredUnitPre(unit)              // CJK/换行才算「结构化单元」
export function isProtectedRepetitionTextPre(text)    // 代码块 / 缩进块 / 引用 / 行内 code 一律不折叠
export function findRepeatCyclePre(text, opts)
export function collapseRepetitionPre(text, opts)     // → { text, collapsed, … }
```

**两个调用点（release 侧）**，都是「显示副本」：

| 调用点 | 作用 |
|---|---|
| `release/3.4.10:lib/index.js:2367`（在 `slimTranscriptPre` 内） | 旧会话转写瘦身时，`role==='assistant'` 且**无附件**才折叠 |
| `release/3.4.10:lib/index.js:8729`（在 `buildPrevSessionPack` 内） | 「第2层 · 近期线程」最近 20 条的展示文本折叠，并累计 `degCollapsed` |

复算命令：
```bash
git grep -n 'collapseRepetitionPre' release/3.4.10 -- lib
git grep -nE 'collapseRepetition|REPEAT_COLLAPSED|findRepeatCycle|isProtectedRepetitionText' preview -- lib tests   # ⇒ 0 命中
```

### 3.2 preview 侧有无等价实现：**没有**

preview 有 `slimTranscriptPre`（`preview:lib/index.js:2321`）和 `buildPrevSessionPack`（`preview:lib/index.js:8095`），但**没有任何折叠逻辑**，也**没有 `degCollapsed` 字段**：

- `git grep -n 'slimTranscriptPre\|degCollapsed\|buildPrevSessionPack' preview -- lib` ⇒ 前两者与后者都在，但 `degCollapsed` **只在 release 出现**。
- preview 的接续材料里不会有「已折叠 N 段完整复读」这句提示——`release/3.4.10:lib/index.js:8875` 的 `Number(pack.degCollapsed) > 0` 分支在 preview 不存在。

**用户可见影响：**当模型陷入复读（长重复段）时，**release 的接续交接材料会压成「…（同一段重复 N 次）」**，preview 则把原始重复文本整段塞进第2层/转写，**挤占上下文预算**。这是 preview 的**质量缺口**，不是 release 的丢失。

---

## 4. `client.js` 的 634 行差异按 UI 功能归类

命令（必须带 `--ignore-cr-at-eol`，否则 6 万行假差异）：
```bash
git diff --ignore-cr-at-eol -U4 4059aaff preview -- lib/client.js > /tmp/client.diff.txt
# 84 个 hunk；diff 内 181 行新增 / 453 行删除
```

### 4.1 全局结论：**没有「preview 有而 release 无」的整块面板**

- 两边 `ITER5_PAGES` **逐字相同**（9 页）：`home / library / handoff / calendar / skills / recall / mindmap / storage / settings`
  - `preview:lib/client.js:16892`；`release/3.4.10:lib/client.js:17066`
- 两边经典版页签列表 `[['overview'…['team'…]]` 相同（`preview:15383` / `release:16682`）。
- 顶层组件名集合差异**只有 15 个名字**，且清一色是**局部 helper 或重命名**（见 4.3），**无一个 UI 页面/面板组件**。

### 4.2 用户可见功能对照表

| 功能 / 面板 | preview 状态 | release 状态 | 哪边更新 | 差异性质 | 严重度 | 依据（文件:行号） |
|---|---|---|---|---|---|---|
| **日程「完成/删除可撤销」** | ✗ 无 | ✓ 有 | **release** | release 新增能力 | **高（用户可见功能缺失）** | `release:lib/client.js:17591-17602`（经典版 `completeEvent/removeEvent/undoRemoved/renderEventCard`）、`:20359-20362`（Iter5 版）、`:15171 undoRemovedCalendar`、`:15271-15272` 撤销条；preview `git grep 'undoRemoved\|renderEventCard\|removeCalendarEntry\|completeEvent' -- lib/client.js` ⇒ **0 命中** |
| **日程统计「按范围筛选」** | ✗ 无 | ✓ 有 | **release** | release 新增能力 | **高** | `release:lib/client.js:15095-15097` 四张可点统计卡（`role='group'`、`aria-pressed`、`setCalendarScope` 在 `:15026/15097/15120`）；preview **无此渲染**（`Select-String 'calendarCounts'` 在 preview ⇒ **0 命中**，`setCalendarScope` ⇒ **0 命中**） |
| **日程列表 scope 切换（day/pending/today/done/month）** | ✗ 无 | ✓ 有 | **release** | release 新增能力 | 中 | `release:lib/client.js:20339 chooseScope`、`:20331-20333 scopedEntries/scopeTitle`（`scopeTitle` 另见 `:17572/17624/20338/20385`）；preview `scopedEntries`/`chooseScope`/`scopeTitle` ⇒ **0 命中** |
| **日程操作语义与宿主对齐** | ✗ **丢数据风险** | ✓ 正确 | **release** | release 修复 bug | **高（正确性）** | release 宿主支持四动作：`release:lib/index.js:31030-31033` `done/undone/remove/restore`。preview 宿主只支持两动作：`preview:lib/index.js:30236-30237` `done/remove` ⇒ **preview 点「撤销完成」发的是 `action:'remove'`**（`preview:lib/client.js:15003` → `action: en.done ? 'remove' : 'done'`）——**撤销完成被实现成删除** |
| **升级向导「思考强度」档位** | ⚠ 默认值可能不生效 | ✓ 正确 | **release（#580）** | 两线方案交错过 | 中 | preview 默认 `useState('high')` 并对所有模型显示四档（`preview:lib/client.js:9061`，注释在 `:9059-9060`「#558①」；四档渲染在 `:9646-9655`）；release 默认 `useState('')`（`release:lib/client.js:9136`，注释在 `:9135`「#580」）+ 只显示模型声明支持档位（`supportedEfforts` 在 `:9701`/`:9755`）。preview 的 `high` 对不支持的模型会触发 `UNSUPPORTED_REASONING_EFFORT` 熔断 |
| **「静默后台模式」开关（workbenchQuiet）** | ✗ 无开关（行为固定） | ✓ 有开关，默认关 | **release（#605）** | release 把控制权交给用户 | 中 | release 设置页新增：`release:lib/client.js:24079-24085`；preview 无此 UI（`git grep 'workbenchQuiet' preview -- lib` ⇒ 0 命中），且 `checkWorkbenchPre` 行为固定（`preview:3869-3888` vs `release:3938-3965`） |
| **工作台「检查 / 手动处理」按钮** | ✗ **无** | ✓ 有（3 处） | **release** | release 新增（修正前稿：这是**先前判断错误**，实测 preview 该按钮与 `manual:true` 调用**完全不存在**） | 低 | release 有按钮文案与调用：`release:lib/client.js:19016-19017`、`:24078-24079`、`:27427-27428`（`checkWorkbenchPre(false,{manual:true})`）；preview 对「检查 / 手动处理」文案 `Select-String` ⇒ **0 命中**，`checkWorkbenchPre(false` ⇒ **0 命中**（preview 的 `manual: true` 只属于 `welcomeTour`，`preview:3839`） |
| **自动接续确认卡竞态防护** | ✗ 弱 | ✓ 强 | **release** | release 加固 | **中高**（可致跨会话误判） | release `applyDecision/applyCancel` 双重校验（`release:26408/26457`，校验 `sessionId`+`edgeAt`+`currentSessionIdClient()`）；preview 无（`preview:26161-26181` 直接 `apiPost(...).then`） |
| **自动接续：硬信号 arm 的卡不被吞（#285）** | ✓ 有 | ✗ 无 | **preview** | preview 侧更新 | 中 | `preview:lib/client.js:26090` 起（`armNow.hard` 判据，hunk `-26261`）与 `:26143`（`if (arm && (arm.hard \|\| arm.ratio >= thr))`）；release 侧 `var armActive = !!armNow` 在 `release:26316`（无 `hard` 判据） |
| **团队基准应用结果带「同步仍暂停」提示** | ✗ 无 | ✓ 有 | **release** | release 增强 | 低 | `release:8270 pauseMessage()` + 三处调用 `:8284,8291,8293`；preview 无（宿主恒回 `teamPaused`：`release:lib/index.js:12175`） |
| **规则预算读数 `_rulesBudget` 透传** | ✗ 无 | ✓ 有 | **release** | release 增强 | 低 | release `configOf(d)` 合并 `d.rulesBudget` → `_rulesBudget`（`release:lib/client.js:4341-4345`）；preview `configOf` 只回 `d.config`（`preview:lib/client.js:4275`，单行 `function configOf(d) { return (d && d.config) || {} }`） |
| **统计卡可访问性（role/aria-pressed/键盘）** | ✗ 弱 | ✓ 强 | **release** | release 加固 | 低 | release `keyActivate`（`17444`/`20270`）、`role='group'`+`aria-label`（`15093`）、`aria-pressed`（`15095`）；preview 无 |
| **Python 引擎卸载入口（#211）** | ✓ 有 | ✓ 有 | 平手 | 仅措辞差异 | 无 | 两侧都有卸载按钮；差异仅注释措辞（diff hunk `-12544,+12436`） |
| **`Iter5Recall`（唤起回顾页）** | ✓ 完整 | ✓ 完整 | **等价** | **无差异** | 无 | `preview:17439` vs `release:17631`，函数体**逐字相同**（含 `send/choices/sent/busy/alive/identity` 全部逻辑）；页签 `['recall','唤起回顾','Recall review','purple','refine']` 两侧同 |
| **`deliveryHistory` / 投递历史面板** | **不存在** | **不存在** | — | **三线均无此组件** | — | `git grep -c 'deliveryHistory\|DeliveryHistory\|deliveryLog\|deliveryPanel'` 在 **preview / release / 4059aaff** 上**全为 0** |

### 4.3 顶层函数名集合差异（15 个，逐一归因）

复算命令：
```bash
git show release/3.4.10:lib/client.js > client.rel.js; git show preview:lib/client.js > client.prev.js
# 对两文件提取 '^\s*(export )?function NAME' 后比对
```

| 名字 | 出现于 | 性质 |
|---|---|---|
| `renderEventCard` `completeEvent` `removeEvent` `undoRemoved` | release（各 2 处：经典版 + Iter5 版） | **真功能**（日程撤销），preview 无 |
| `chooseScope` | release | **真功能**（日程范围筛选），preview 无 |
| `removeCalendarEntry` `undoRemovedCalendar` | release | **真功能**（经典版日程删除/撤销），preview 无 |
| `applyDecision` `applyCancel` | release | **真功能**（自动接续竞态防护），preview 无 |
| `keyActivate` | release | a11y 键盘激活 helper |
| `pauseMessage` | release | 「同步仍暂停」文案 helper |
| `upgradeWizardDismissedForWorkspacePre` / `upgradeWizardMarkDismissedForWorkspacePre` | release | 「不再提示此工作区」**按工作区**记忆 |
| `upgradeWizardDismissedInSessionPre` / `upgradeWizardMarkDismissedPre` | **preview** | 同功能但**按会话**记忆（粒度不同） |

### 4.4 纯文案/常量差异（不构成功能差异，列举以说明 634 行的构成）

- **版本徽标与 CHANGELOG**：preview 删掉 `'3.4.10'…'3.4.5'` 共 6 个版本块（diff hunk `-2736,62`，54 行删除）——因为 preview 就是 3.4.4。
- **超时默认值**：preview `autoContinueRefreshTimeout` 默认 240s/上限 900、`probeTimeout` 60s/上限 300、`subagentTimeout` 240s/上限 900；release 分别 600s/14400、120s/3600、600s/7200（`release:398-404`）——3.4.10 为慢模型放宽了区间。
- **上下文水位文案**：preview 缺 `waterEstimateSrc/waterProviderBoundSrc/waterHostAutoOff` 三个键（diff hunk `-650`/`-1000`）。
- **Python 向导文案**：体积说明措辞不同（diff hunk `-341`）。
- **`reasoningEfforts` 读取**：release 有 1 处，preview 无。

### 4.5 关于「用户在 GUI 上看到一个面板」的定位

请把这三条**互斥**候选交给用户确认，避免猜错：

| 候选 | 对应组件 | 两侧都在？ | 定位锚点 |
|---|---|---|---|
| ① **唤起回顾**（最近判定/投递判定/反馈投票） | `Iter5Recall` | **是（等价）** | `ITER5_PAGES` 第 6 项 `['recall','唤起回顾','Recall review','purple','refine']`；经典版 `RefineTab`（`release:12683` / `preview:12559`） |
| ② **预览与回执**（投递预览 + 配额回执） | 投递策略设置子页 | **是** | `{ id:'preview', label:'预览与回执', search:'预览投递 配额回执' }`（`release:22102` / `preview:21888`） |
| ③ **投递记录匹配**（「匹配到投递记录」呼叫框） | `Iter5Recall` 内 `i5-info-callout` | **是** | `release:17669` / `preview:17477` → `chosen.delivery ? L('匹配到投递记录','Matched delivery') : L('未匹配到投递记录','No delivery matched')` |

**明确否定：**没有任何叫 `deliveryHistory`（或「投递历史」）的面板——**两边都没有**，也不是被删掉的。

---

## 5. `activation-inbox.js` / `settings-safety.js` 各删 1 行——是什么？是不是关键守卫？

### 5.1 `lib/settings-safety.js`（−1 行）：**是守卫，但方向是 release 侧「放宽」，不是 preview 丢守卫**

```diff
// release/3.4.10 有、preview 无：
-      if (real === realHome && key === 'workbenchRoot') continue
       if (real === realHome || !inside(realHome, real)) throw Error('Directory resolves outside DSH_HOME.')
```

| 项 | 内容 |
|---|---|
| 位置 | `release:lib/settings-safety.js:75`（该行在 preview 不存在）；函数 `validateSettingsPaths`（`release:68`） |
| 语义 | **允许 `workbenchRoot` 恰好等于 `DSH_HOME` 本身**（放行）；其余键/其余路径仍必须 `inside(realHome, real)` |
| 归属 | **release 侧新增**：引入行 `9de89105`（2026-12-08，3.4.9）；`git log -S"real === realHome && key === 'workbenchRoot'" -- lib/settings-safety.js` |
| 是不是关键守卫 | **是**——但它放开的是「把工作台根设为 DSH_HOME」这一**受限合法**场景（配套文案 `release:24081`：「设为 DSH 本体目录本身可改用 workspace-write，其 sandbox 覆盖整个 DSH_HOME」）。preview 的严格版会**拒绝**该配置 |

**结论：preview 更严格，release 更宽松且有意为之**。这不是 preview 丢了守卫；若担心安全面，这是 **release 的已知面扩大**，值得单独评估，但**不能记成「preview 丢失校验」**。

### 5.2 `lib/activation-inbox.js`（−1 行）：**不是守卫，是冗余诊断字段；方向仍是 release 新增**

```diff
 const packet = {
   packetSchemaVersion: PACKET_SCHEMA_VERSION,
   namespace: NAMESPACE,
   packetId: buildPacketId(...),
-  observationId: req.observationId,   // ← release 有、preview 无
   activationId: req.activationId,
```

| 项 | 内容 |
|---|---|
| 位置 | `release:lib/activation-inbox.js:409`（diff 上下文 `@@ -401,13 +401,12 @@`），函数 `buildReferenceTailPacketPre` 返回的 packet |
| 归属 | **release 侧新增**：引入行 `c3d86dff`（2026-12-03，v3.4.7 可靠性修复）；`git log -S'observationId: req.observationId' -- lib/activation-inbox.js` |
| 是不是关键守卫 | **不是**。`observationId` 是**溯源/诊断字段**；packet 的幂等身份由 `packetId = buildPacketId(activationId, contextVersion, memoryIndexVersion, exactDigest)` 决定，**不含 observationId** ⇒ 缺它不改变身份、不改变投递判定 |
| preview 侧计数 | `git grep -c observationId preview -- lib/activation-inbox.js` ⇒ **3**（release 4）——其余 3 处仍在，只是不写进 packet |

**结论：非关键守卫**，仅少一个可追溯字段；不影响唤起包正确性。

### 5.3 附带两个任务书未列、但同批出现的差异（审计时一并发现）

| 文件 | 差异 | 方向 | 严重度 | 依据 |
|---|---|---|---|---|
| `lib/engine-switch.js` (−6) | preview **无** `#602` 守卫：`if (!id) return { ok:false, reason:'no-active-switch' }` | **release 侧新增**（`d72372b3` 2026-12-14） | 中 | `reportFailed` 先拒空 `switchId`；否则每次索引同步失败都记进「不存在的切换」⇒ `failed` 无界增长且每次落盘。preview 只保留 `state.switchId !== switchId`，而 idle 时两侧同为 `''` ⇒ **恒通过** |
| `lib/tier-layer-inject.js` (+3) | preview 多 `tier0-truncated` 降级条目 | **preview 侧更全** | 低（信息完整性） | `preview:lib/tier-layer-inject.js:421-423`：`catalog.truncationNote && !catalog.truncationInlined` ⇒ 上报 `tier0-truncated`；release **完全没有**（`git grep truncationNote release -- lib/tier-layer-inject.js` 0 命中），而 `tier0-catalog.js` 两边都产生该字段（`:792-856`）⇒ **release 丢了一处降级可见性** |

---

## 6. 汇总

### 6.1 结论速查

| # | 问题 | 结论 |
|---|---|---|
| 1 | compat vs gc 是同一功能演进？ | **否**。零导出交集、职责相反（错误回执 vs 痕迹回收）。release **主动退役** gc（`retired:true` 桩 + 回归测试），不是丢失；`index.js` **无等价回收逻辑**。preview 缺 compat 属「未移植新模块」 |
| 2 | `upgrade-job-state.js` 在 preview 对应什么？ | 对应 `preview:lib/index.js:11186-11240` 的**手写**实现 + `team-baseline.js` 的 `judgeUpgradeJobRecoveryPre`。**向导不会失效**；缺原子发布、文件锁 CAS、PID 级归属复核三项加固 |
| 3 | `degenerate-text.js` 是什么？preview 有无等价？ | **复读折叠（仅展示副本）**。preview **无任何等价实现**，也没有 `degCollapsed`；后果是接续材料不折叠、重复文本挤占预算 |
| 4 | client.js 634 行按 UI 归类 | **无「preview 有而 release 无」的整块面板**（9 页导航两侧逐字相同）。**release 多 4 组用户可见能力**（日程撤销 / 日程范围筛选 / 静默模式开关 / 接续竞态防护）；**preview 多 1 处修复**（#285 硬信号卡不被吞） |
| 4a | `Iter5Recall` 两边等价？ | **完全等价**，函数体逐字相同（`preview:17439` / `release:17631`） |
| 4b | 有 `deliveryHistory` 面板吗？ | **没有**，三线全 0 命中。用户所说的面板应属 `Iter5Recall` 或「预览与回执」子页，需用户确认 |
| 5 | 两处 −1 行是关键守卫？ | `settings-safety` **是守卫**但方向是 **release 放宽**（允许 workbenchRoot==DSH_HOME），preview 更严；`activation-inbox` **不是守卫**，缺的是诊断字段 `observationId`（不进 `packetId` 身份）；另发现 `engine-switch`（release 新增 #602 守卫）与 `tier-layer-inject`（**preview 更全**，release 缺 `tier0-truncated`） |

### 6.2 必须提前告知编排者的方向性警告

> 任务书把 `4059aaff` 称为「基线」并按「preview 相对 release 增减」读差异，但 `4059aaff` 是 **release 侧祖先**，而 `preview` 是 **3.4.4 开发线（更旧）**。因此 `-413 / -110 / -55` 这些「release 独有」**绝大多数不是 preview 的丢失，而是 preview 尚未获得新版本**。本批审计范围内**真正「release 少了东西」的只有 `tier-layer-inject.js` 的 `tier0-truncated` 一处**。

### 6.3 若后续要补 parity 的优先序（仅供参考；本审计未改任何代码）

| 优先级 | 项目 | 理由 |
|---|---|---|
| P0 | preview 日程「撤销完成 ⇒ 实际删除」 | `preview:lib/client.js:15003` 发 `remove`，宿主 `preview:lib/index.js:30236-30237` 无 `undone`/`restore` ⇒ **撤销=删除，数据损失** |
| P1 | `degenerate-text.js` 未移植 | 复读会挤占接续上下文预算 |
| P1 | `upgrade-job-state.js` 未移植 | 崩溃/并发下状态文件可能半写或被覆盖 |
| P2 | `#285` 硬信号 arm 修复未回 release | release 会把已 armed 的接续卡按 ratio 吞掉（用户可见） |
| P2 | `tier0-truncated` 未回 release | 裁剪信息在 release 不可见 |
| P3 | `engine-switch` `#602` 空 switchId 守卫未回 preview | `failed` 计数无界增长 |

---

## 7. 可复算命令清单

```bash
# 方向判定
git log -1 --format='%H %ad %s' --date=iso preview 4059aaff release/3.4.10
git show preview:package.json | grep '"version"'; git show release/3.4.10:package.json | grep '"version"'
git merge-base preview release/3.4.10   # e951d9eb

# 模块归属
git cat-file -e e951d9eb:lib/subagent-gc.js && echo present-at-merge-base
git log --diff-filter=A -- lib/subagent-gc.js preview           # 2e8d112a 2026-09-08
git log --diff-filter=D -- lib/subagent-gc.js release/3.4.10    # d72372b3 2026-12-14
git grep -n 'subagent-gc-retired' release/3.4.10 -- lib tests
git grep -nE 'subagentResultReceiptPre|subagentDiagnosticTextPre' preview -- lib   # 0 hits

# 升级状态 / 复读折叠
git show release/3.4.10:lib/upgrade-job-state.js
git show preview:lib/index.js | sed -n '11205,11245p'
git grep -n 'collapseRepetitionPre' release/3.4.10 -- lib
git grep -nE 'collapseRepetition|degCollapsed|REPEAT_COLLAPSED' preview -- lib tests   # 0 hits

# 前端
git diff --ignore-cr-at-eol -U4 4059aaff preview -- lib/client.js | grep -c '^@@'    # 84 hunks
git diff --ignore-cr-at-eol --numstat 4059aaff preview -- lib/client.js            # 181 / 453
git show release/3.4.10:lib/client.js | grep -n 'ITER5_PAGES' ; git show preview:lib/client.js | grep -n 'ITER5_PAGES'
git grep -n 'undoRemoved\|renderEventCard\|chooseScope' release/3.4.10 -- lib/client.js
git grep -n 'undoRemoved\|renderEventCard\|chooseScope' preview -- lib/client.js   # 0 hits
git grep -nc 'deliveryHistory\|deliveryLog\|deliveryPanel' preview -- lib   # 0

# 小文件
git diff --ignore-cr-at-eol -U6 4059aaff preview -- lib/settings-safety.js lib/activation-inbox.js lib/engine-switch.js lib/tier-layer-inject.js
git log -S"real === realHome && key === 'workbenchRoot'" -- lib/settings-safety.js
git log -S'observationId: req.observationId' -- lib/activation-inbox.js
git grep -n 'tier0-truncated' preview -- lib/tier-layer-inject.js ; git grep -n 'truncationNote' release/3.4.10 -- lib/tier-layer-inject.js
```

---

## 9. 勘误记录（本报告自审）

第二稿在定稿前对**每一条引用行号**做了 `node` 逐条回查（脚本：`Select-String`/`includes` 定位后打印上下文），发现并修正如下；读者应以本节的修正后数值为准：

| 原稿写法 | 实测值 | 处理 |
|---|---|---|
| 工作台「检查 / 手动处理」按钮 **preview 有、release 无** | **反了**：release 有（`19016-19017`/`24078-24079`/`27427-27428`），preview 文案与 `checkWorkbenchPre(false` 调用 **0 命中**（preview 的 `manual: true` 只属 `welcomeTour`，`preview:3839`） | **已改正**（§4.2 该行）；§6.1 相应由「preview 多 2 处」改为「preview 多 1 处」 |
| preview 撤销完成发 `remove` 在 `:14957` | `:15003` | 已改正（§4.2 与 §6.3） |
| release 无 `hard` 判据写作 `release:9145` | `release:26316`（`var armActive = !!armNow`）；preview 侧为 `26090`/`26143` | 已改正 |
| `configOf` 写作 `release:4271-4275` / `preview:4274` | `release:4341-4345` / `preview:4275` | 已改正 |
| 向导档位默认写作 `preview:9128` / `release:9131` | `preview:9061`（注释 `9059-9060`）/ `release:9136`（注释 `9135`）；`supportedEfforts` 在 `9701`/`9755` | 已改正 |
| 日历统计卡写作 `release:15091-15097`，preview「只读数字 `15085-15088`」 | `release:15095-15097`；**preview 侧 `calendarCounts` 与 `setCalendarScope` 均 0 命中**（不是「只读数字」，是**整块统计卡都没有**） | 已改正并加强 |

**方法论教训（对其它 lane 同样适用）：**`client.js` 是 2.8 万行的生成式文件，**多次重新生成导致行号在 hunk 之间来回漂移**；任何基于「函数名在文件中的第 N 行」的结论都必须**当场用 `Select-String`/`includes` 回查上下文**再看，不能沿用 `git diff` hunk 头里的行号——hunk 头给的是**旧/新两侧的起始行**，不是你要引用那一行的行号。

---

## 8. 本审计的边界与未做的事

- **未运行任何测试**（只读审计；`tests/smoke/*` 判据仅用于**引证契约意图**，未执行）。
- **未打开 GUI 实证**（禁止重启 DSH Desktop）——§4.5 的面板归属需用户/编排者实机确认。
- **未审 `lib/index.js` 的全量差异**（超出本任务文件清单）；§2 对 `index.js` 的引用仅限 `upgradeStatePathPre` / `writeUpgradeStatePre` / `judgeUpgradeJobRecoveryPre` 三处。
- `vendor/dsh-graph/**`、`artifacts/**` 内的 `client.js` 副本**未纳入**（属 24092 文件大 diff 的另一部分）。