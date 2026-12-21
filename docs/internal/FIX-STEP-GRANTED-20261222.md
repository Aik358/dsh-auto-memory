# `_stepGrantedRequestKey` → `_stepGrantedSeq` 回流评估（release/3.4.10）

- 日期：2026-12-22
- 分支/提交：`release/3.4.10`，评估起点 `cdd714ba`；写作时工作区 HEAD 为 `429c3689`（他人提交）
- 执行者：`fix-step-granted`（子代理）；**未修改 `lib/index.js`**，只新增一支测试套件
- 结论先给：**不建议按 preview 逐字回移**；按语义适配（seq 写入 + OR 判据）**行为中性、无缺陷收益**；
  真正残留的重复授予窗口在 `gap === 0` 与「帧间跨界」两处，**preview 与 release 同样存在**，属另一项修复。

---

## 1. 取证

### 1.1 符号分布（复核简报）

| 符号 | release/3.4.10 `cdd714ba` | preview `6b3d87aa` | 复核方式 |
|---|---|---|---|
| `_stepGrantedRequestKey` | **6 行**（25086 / 25434 / 25835 / 25861 / 25925 / 26004） | **0 行** | `git grep -c` |
| `_stepGrantedSeq` | **0 行** | **5 行**（24212 / 25022 / 25080 / 25145 / 25215） | `git show preview:lib/index.js \| Select-String` |

简报的两项计数**属实**。

### 1.2 preview 的判据（逐字）

`preview:lib/index.js:25076-25089`：

```js
const _grantSeqSaved = Number(stG2 && stG2._stepGrantedSeq)
const _stepSeqCur    = Number(stG2 && stG2._stepSeq)
const _seqSame = Number.isFinite(_grantSeqSaved) && Number.isFinite(_stepSeqCur)
  && _grantSeqSaved > 0 && _grantSeqSaved === _stepSeqCur
const _scopeSame = !!(scopeG2 && stG2 && stG2._stepGrantedScope === scopeG2)
if (stG2 && stG2._stepGrantedFp && (_scopeSame || _seqSame)) {
  tieredFullGranted = true
  diag('tiered inject: → 完整版（同一请求已授予·保真优先〔'
    + (_seqSame ? 'seq=' + _stepSeqCur : 'scope 相同') + '〕，宿主整串去重不重复投递）')
  return finalizePre(stG2._stepGrantedFp + engine.renderReflectionRequest())
}
```

preview 的三个授予点同时落 **scope + seq**（`preview:25022 / 25145 / 25215`）。

### 1.3 release 的判据（逐字，当前行号）

`lib/index.js:25981-25989`：

```js
// A matching step number can belong to a different request. Only the grant key authorizes replay.
const _grantRequestKeySaved = String(stG2 && stG2._stepGrantedRequestKey || '')
const _requestKeyCurrent = String(engine.requestIdPre(agent) || '')
const _sameRequestAlreadyGranted = !!(_grantRequestKeySaved && _requestKeyCurrent
  && _grantRequestKeySaved === _requestKeyCurrent)
if (stG2 && stG2._stepGrantedFp && _sameRequestAlreadyGranted) {
  tieredFullGranted = true
  diag('tiered inject: → 完整版（同一请求已授予·请求键=' + _requestKeyCurrent + '，宿主整串去重不重复投递）')
  return finalizePre(stG2._stepGrantedFp + engine.renderReflectionRequest())
}
```

授予点（**3 处**，与 preview 的 3 处一一对应）：`25955`（门槛授予）、`26045`（首次注入）、`26124`（间距已满足）；
清场点 1 处：`25554`；状态快照清单 1 处：`25206`。

### 1.4 关键上下文差异（决定能否逐字回移）

| 依赖 | release | preview |
|---|---|---|
| `stepScopeKeyPre()` 定义 | **不存在**（全仓只有 2 处注释提到，均在 25xxx） | `24606` 有定义 |
| `_stepGrantedSeq` 写入 | **0 处** | 3 处授予点各写一次 |
| `_stepGrantedScope` 写入 | **0 处** | 3 处授予点各写一次 |
| 授予以外的回放路径 | 有（`_reqTextKeyPre === _rqK` 整串幂等闸，`25424-25442`） | 有（同源） |

⇒ preview 的两条 OR 分支在 release 里**两条都会恒假**。

---

## 2. 判断：不逐字回移，也不做语义适配的「修复」

### 2.1 逐字回移 = 净回归（已用变异体实证）

把 preview 的判据整段替换进 release 判据位（变异体 `m10`，语法可通过 `node --check`）：
`stepScopeKeyPre` 未定义 ⇒ 内层 `try` 抛 ReferenceError 被 `catch (_) {}` 吞掉 ⇒ **整个保真闸静默失效**；
`_stepGrantedScope` / `_stepGrantedSeq` 从不写入 ⇒ 即使不抛错，`_scopeSame || _seqSame` 也恒假。

效果：把当前**可用**的请求键判据换掉，保真只剩那条整串幂等闸。实测证据：

```
$ env DAM_INDEX_JS=<m10> node tests/smoke/smoke-test-step-granted-fidelity.mjs
  FAIL - S2-a / S2-b / S2-c / S2-d    ← 判据整体消失
PASS 20 / FAIL 4                       ← 行为层仍绿（另有一条闸兜底，见 2.3）
```

### 2.2 语义适配（补 seq 写入 + OR）= 行为中性，无缺陷收益

变异体 `candidate.js`：3 个授予点补 `_stepGrantedSeq` 写入、清场点补 `= 0`、状态清单补登记、判据改 OR。
随机状态机（4000 步、681 次决策，含 turn/step/compact/真人混杂）下**逐帧**比较两种判据的真值：

```
release（现状）  frames=681 agreeSame=0  agreeDiff=659 XOR=22
candidate(seq-OR) frames=681 agreeSame=22 agreeDiff=659 XOR=0
preview          frames=681 agreeSame=0  agreeDiff=659 XOR=22
```

`candidate` 的 XOR=0 说明：**一旦两处判据都被正确接线，二者在任何可达状态上等价**。
（release / preview 的 XOR=22 都出在「只有一个字段被写过」的瞬时态，属接线不完整，不是判据差异。）

⇒ 语义适配**不减少任何一次重复授予**，只增加一个需要跟踪/回滚的状态字段（`_stepGrantedSeq` 必须同步进
`25206` 的 rejected-admission 回滚清单，否则传输被拒不通过时状态不回滚 ⇒ 引入新的隐性缺陷）。**收益为零、风险为正**。

### 2.3 简报所述缺陷在 release 上**复现不出来**（因为另有一条闸先兜住）

真实宿主顺序：装配帧 `text()`（丢弃）→ `step/start` → pre-step 钩子 → 准入帧 `text()`（进模型）。
用该顺序驱动生产决策段（release，`gap=40`）：

```
装配帧 key=t:1 seq=1 kind=FULL grants=1 :: → 完整版（human:2 · 真人在场）
准入帧 key=t:1 seq=1 kind=FULL grants=0 :: → 原样复读（本请求已定稿·逐字节幂等）
```

第二帧根本走不到授予分支：`25424-25442` 的整串幂等闸（`_reqTextKeyPre === _rqK && _hasDraft`）先命中并 return。
把该闸关掉（变异体 `m6`）仍然 grants=0，因为紧接着的 H2 真人复读（`25646-25650`）又兜了一次（`m8` 关两处后落到『精简版被节流』）。
**三道闸串联**，任一都能阻止同请求二次授予 ⇒「同一 request key 判定两次就烧两次 full frame」在本树上**不成立**。

### 2.4 真正残留的重复授予窗口（preview 也修不掉）

两处，**release 与 preview 表现完全一致**，因此不属「回流 preview 修复」范畴：

| 场景 | release 实测 | preview 实测 |
|---|---|---|
| `snapshotMinGapRounds: 0`（节流关闭）→ 走未记账兜底出口 | 帧①1 次 + 帧②1 次 = **2 次** | **2 次** |
| 帧间宿主追加 `step/end`+`step/start`（请求键 `t:1`→`e:4`），`gap=1` | 帧② **重新授予** = 2 次 | **2 次** |

```
$ node probe-double-grant.mjs <release lib/index.js>
gap=1   帧① grants=1 | 帧② grants=0（复读）| 帧③ grants=1（新键）  总授予=2
gap=40  帧① grants=1 | 帧② grants=0（复读）| 帧③ SLIM grants=0     总授予=1
```

根因不是判据用字符串还是连续量，而是 **`25978` 那个 `if (gap > 0 && snap && !tieredFullGranted)` 前置条件**：
`gap===0` 时整段保真闸被跳过；跨界时请求键与计数同时翻新，两条判据都判「新请求」，本来就该放行。

---

## 3. 若仍要修：方案（未落盘，只给改法）

### 方案 A（推荐，最小）— 去掉保真闸的 `gap > 0` 前置

- 文件：`lib/index.js`，**第 25978 行**
- 前：`if (gap > 0 && snap && !tieredFullGranted) {`
- 后：`if (snap && !tieredFullGranted) {`
- 为什么：保真是「本请求已授予 ⇒ 复读」的语义，与「完整版间隔」无关；`gap===0` 时第二帧本应复读，
  现在却落到 `26104` 的兜底出口，每一帧都算一次完整版授予。
- 风险：**已实测到回归** —— 用 `cand2` 变异体验证：`tests/smoke/smoke-test-step-granted-fidelity.mjs` 24/0、
  `smoke-test-tiered-branches` 26/0、`smoke-test-inject-frame-fidelity` 21/0、`smoke-test-inj5-step-cadence` 15/0、
  `smoke-test-inj4-slim-throttle` 15/0 **全绿**，但 `smoke-test-delivery-request-tier` **0 pass / 17 fail**、
  `smoke-test-delivery-policy-runtime` **4 pass / 13 fail** ⇒ 该前置条件被下游契约依赖，**不能单独删**。
- 结论：方案 A 需要连同那两个套件一起重新设计（它们断言的是「同请求第二帧仍可换档」这种当前语义），
  属独立任务，不建议塞进本轮回流。

### 方案 B（不推荐）— 语义适配 seq-OR

改动 5 处（`25955 / 26045 / 26124` 各补一行 seq 写入；`25554` 补 `= 0`；`25206` 补字段名；判据 OR）。
收益 0（见 2.2），代价：新增状态字段 + 回滚清单同步义务。**不建议**。

### 方案 C（可选，零行为变化）— 只补注释说明

在 `25981` 判据上方补一段说明「为什么这里用请求键而非连续量」，把 preview 的推理链留档，
避免下一轮审计再把它当成「字符串判据 = 缺陷」。纯注释、零行为，但会移动 `smoke-test-r26-cross-layer.mjs`
的 `IX.length` 登记值（该套件会红），故本轮**也没做**。

---

## 4. 本轮实际交付

### 4.1 新增测试套件（唯一落盘改动）

- 文件：`tests/smoke/smoke-test-step-granted-fidelity.mjs`
- 大小：11,490 B / 214 行；sha256 `ffec417e9ca7985e37cd4cdd4e7f3cd029141812ddf8ea186c223b8384ea0a90`
- 组成：
  - **S 结构层**（S1-a…S3-c，10 条）：授予身份必须与 `_stepGrantedFp = snap` 同批落盘（3/3 配对）、
    清场点成组复位、判据必须是「两侧非空 + 精确相等」、身份必须请求级（不得取自 step 键 / turn 键 / 计数器）。
    身份字段名**不做断言**（release 用 `_stepGrantedRequestKey`，preview 用 `_stepGrantedSeq`），只锁语义。
  - **G 行为层**（G1…G6，14 条）：真实事件顺序（装配帧 → `step/start` → 准入帧）驱动抽取的生产决策段，
    断言第二帧零授予且逐字节复读；含「帧间快照变化」「真人待办在场」「跨界新请求」「`gap=0` 已知边界」四个场景。
- 运行：`node tests/smoke/smoke-test-step-granted-fidelity.mjs` → **PASS 24 / FAIL 0**（当前树）。

### 4.2 变异验证（证明套件测的是真判据）

| 变异体 | 改动 | 套件结果 | 命中断言 |
|---|---|---|---|
| `m1` | 三个授予点只写指纹、不写身份 | 23/1 | S1-b |
| `m2` | 判据改 `A \|\| B`（宽松） | 23/1 | S2-c |
| `m3` | 身份取自 step 计数而非 `requestIdPre` | 23/1 | S2-b |
| `m4` | 闸门只看指纹、不看身份 | 23/1 | S2-d |
| `m5` | 三个授予点漏写一处 | 23/1 | S1-b |
| `m10` | 逐字回移 preview 判据 | 20/4 | S2-a/b/c/d |
| `preview`（真树） | — | 18/6 | S1-b/S1-c/S2-a/b/c/d |

### 4.3 相关套件（当前树，未改 `lib/index.js`）

| 套件 | 结果 |
|---|---|
| `smoke-test-step-granted-fidelity.mjs`（新） | PASS 24 / FAIL 0 |
| `smoke-test-tiered-branches.mjs` | PASS 26 / FAIL 0 |
| `smoke-test-inject-frame-fidelity.mjs` | PASS 21 / FAIL 0 |
| `smoke-test-inj5-step-cadence.mjs` | PASS 15 / FAIL 0 |
| `smoke-test-inj4-slim-throttle.mjs` | pass=15 fail=0 |
| `smoke-test-delivery-request-tier.mjs` | ℹ pass 17 / fail 0 |
| `smoke-test-delivery-policy-runtime.mjs` | ℹ pass 17 / fail 0 |
| `smoke-test-r26-cross-layer.mjs` | PASS 23 / FAIL 3（**与本批无关**：`IX.length` 登记值 vs 工作区他人未提交改动） |

### 4.4 语法与真 import

```
$ node --check lib/index.js            → exit 0
$ node -e "import('./lib/index.js')…"  → IMPORT_OK
```

### 4.5 三元组（未改动，供 Lead 核对）

写作时刻 `lib/index.js`：**31,489 行 / 2,233,691 B / CR=0（纯 LF）/ export 30**。
本次评估**未写过** `lib/index.js`（`git status -- lib/index.js` 的 `M` 来自其他子代理，非本线）。

---

## 5. 未验证项（不得当成已验证）

1. **没有在真实 DSH 宿主上跑过**（禁令：不重启 DSH Desktop）。所有行为证据来自「抽取生产决策段 + 真实事件顺序」的进程内驱动，
   以及 `tests/lib/delivery-step-fixture.mjs` 的合成宿主。真实宿主的 `text()` 调用次数与时序未在本轮重新实测。
2. **没有验证生产的诊断日志是否仍出现「距上次完整版 0 个模型请求」这类指纹**。只读扫了 `~/.dsh/dsh-auto-memory-diagnose.log`
   （17,225 行）：`→ 完整版` 149 条、`同一请求已授予` **0 条**、`原样复读` 30 条。0 条可能是因为该日志没覆盖到该分支，
   **不能据此断定保真分支在生产从未执行**（日志是滚动覆盖的，且判定点打点与否未审计）。
3. **没有** 对 `S2/S3` 结构断言做「换实现也要绿」的普适化验证：本套件是 **release 线** 的守卫，
   直接拿它去跑 preview 会红 6 条（预期行为，已在 4.2 记录）；若将来两条线要共用一支套件，需先把 S2/S3 抽象成「实现可插拔」的形式。
4. **没有** 评估 `gap===0` 场景在真实用户配置中的占比（只知它是「节流关闭」这一合法设置）。
5. `probe-*` 脚本、变异体、preview 源码副本全部落在 `C:/Users/JH Z/AppData/Local/Temp/dam-probe/` 与 `…/prev-index.js`，**未入库**；
   需要复算时按本报告的脚本名重建即可（脚本内容已在正文引用）。

---

## 6. 回滚方式

```bash
# lib/index.js 未改动 ⇒ 无需回滚。若他线误改了本区间，用：
git -C D:/dsh-auto-memory diff -- lib/index.js   # 先看 hunk 是否落在 25xxx–26xxx

# 唯一落盘改动是新增测试套件，回滚 = 删除该文件：
Remove-Item -LiteralPath 'D:/dsh-auto-memory/tests/smoke/smoke-test-step-granted-fidelity.mjs'

# 本报告：
Remove-Item -LiteralPath 'D:/dsh-auto-memory/docs/internal/FIX-STEP-GRANTED-20261222.md'
```

---

## 7. 给 Lead 的一句话结论

简报里的「字符串判据 ⇒ 重复授予」在本树上**不成立**：同请求第二帧被整串幂等闸先兜住（实测 grants=0）；
preview 的 `_stepGrantedSeq` 与本树的 `_stepGrantedRequestKey` 在接线完整时**逐帧等价**（XOR=0），逐字回移反而
把可用判据换成死代码。真正残留的两次授予在 `gap===0` 与「帧间跨界」两处，两条线都有，需连同
`smoke-test-delivery-request-tier` / `smoke-test-delivery-policy-runtime` 的语义一起改，属独立任务。
本轮只落了一支 24 条的守卫套件，`lib/index.js` **未改**。