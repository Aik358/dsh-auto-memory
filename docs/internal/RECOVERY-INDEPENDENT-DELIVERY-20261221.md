# RECOVERY · 独立投递接线评估报告 · 2026-12-21

> **性质**：只读取证 + 可行性判定。**未改任何产品代码**（`lib/` 下零改动由本 lane 产生）。
> **结论**：**不改代码**。宿主契约在 5 处不一致，硬接会破坏既有投递语义。理由与所需决策见「七」。
> **工作树**：`D:/dsh-auto-memory` @ `release/3.4.10` / `07f87d92`（另有 lane 的 +33 行未提交改动，见 §6）。

## 一、测绘结论：4 个函数的精确签名与期望输入

读自 `lib/injection/independent-delivery.js`（6,565 B，sha16 `6FDF84AA53F25154`，与任务书给定值一致）。

| # | 函数 | 行号 | 签名 | 期望输入 |
|---|---|---|---|---|
| 1 | `stageAutoMemoryDelivery(session, draft)` | 27 | 2 参 | `draft = { text: string, receipt: v1, stepStartSeq }`；校验极严（`version===1`、`stepStartSeq` 必须等于 `receipt.stepStartSeq`、且 `>= session.inheritedEventCount`） |
| 2 | `partitionAutoMemoryContext(session, sections, accepted, createUserMessage, position)` | 81 | **5 参** | `sections` = 完整命名段列表；`accepted` = 宿主本轮已接受消息；**`position` = `{ turn, step, contexts }`**（`position.contexts` 用于取 `rawMemoryText`） |
| 3 | `appendAutoMemoryContext(session, partition, appendPluginRecord)` | 114 | 3 参 | **`appendPluginRecord`** 必须是宿主的 plugin-record 提交器（写 `plugin:` 命名空间 + `ignorable:true`） |
| 4 | `sharedRuntimeContextSections(sections)` | 51 | 1 参 | 纯过滤器，剔除 `dsh:auto-memory-pre` 与 `dsh:m6-reference-tail-pre` |

内部依赖（模块私有，均已核实）：`draftForStep`(:43) 要求 `session.snapshotEvents(stepStartSeq, stepStartSeq+1)` 处的 `step/start` 的 `turn`/`step` 与 `position` 相符；`committedChannels`(:55) 只从 `user/message` 的 `source.kind==='auto-memory'` 且 `surfaceOp==='append'` 回读。

## 二、宿主契约核验（0.3.0-rc.4）

宿主版本实测：`G:/dsh_desktop/resources/app.asar` → `dsh/package.json` = **`@deepseek-ai/dsh-desktop-runtime 0.3.0-rc.4`**（任务书写 rc.1，实际 rc.4；`dsh-agent-loop` / `dsh-llm` / `dsh-system-prompt` / `dsh-session` 同为 rc.4）。

从 asar 原始字节解包包头（`readUInt32LE(12)` → JSON → `base = 16+size+8`，23,208 条目），提取 `dsh-agent-loop` / `dsh-agent` / `dsh-system-prompt` / `dsh-session` / `dsh-session-store` / `dsh-llm` 全部 `lib/*.js` 到 `C:/Users/JH Z/AppData/Local/Temp/hostpkg/`。

| 契约 | 宿主实际形态 | 与模块期望 | 判定 |
|---|---|---|---|
| `session.append(type, data, opts)` + `surfaceOp:'append'` | `dsh-session-store/lib/index.js:1016` `append(type,data,...opts)`；`snapshotAppend`(:875) 接受 `{surfaceOp, sourceEventSeqs}` | 模块 `:117` `session.append('user/message', message, { surfaceOp: 'append' })` | **✅ 一致** |
| `createUserMessage({content, source})` | `@deepseek-ai/dsh-llm` 导出（`lib/types/message.js:53`），加 `role:'user'` + 冻结 + `id` | 模块把它当参数注入（不自造） | **✅ 一致** |
| `appendPluginRecord(session, type, data)` | **仅** `@deepseek-ai/dsh-session-store` 导出（`:1387`），内部 `#appendRecord`(:1083) **强制** 写 `ignorable:true`；普通 `append` 构造的 event **不带 `ignorable`**，`surfaceOpOf`(:195) 对非 surface-eligible 的未知类型要求 `ignorable===true` 才放行 | 模块 `:126` 调 `appendPluginRecord(session, 'plugin:auto-memory/delivery-step', {...})` | **❌ 插件取不到该导出**（见 §3 探针） |
| `text(context)` 回调上下文 | `system-prompt/lib/index.js:403 resolveContext` → `text(context)`，`context` = `assembleContextFor(agent)` = `{agent, session, scope, signal, modelSelection, toolStep}`（`dsh-agent/lib/index.js:435`；`dsh-agent-loop/lib/index.js:713-717` 追加 `modelSelection`+`toolStep`） | 模块需要 `position.turn/step/contexts` 与完整 `sections` | **❌ 二者皆不在 `context` 上** |
| `step/start` 与提交时序 | `dsh-agent-loop:760` preStep（内含 `assemble` → `text()`）→ **:774 `session.append('step/start')`** → :857 `step()` 内 `refreshContext` 再跑 `text()` → :877 真正 append `user/message` | `draftForStep` 要求 `step/start` **已存在**且 seq 精确匹配 | **❌ 时序倒置**：`text()` 跑在 `step/start` 之前 |

### 2.1 决定性发现：12-03 的实现依赖一个**从未随宿主发布**的补丁

`git show a7b34d4c:lib/index.js` 中丢失的接线以 `ctx.get('agentLoop')` 为总闸：

```js
24402:  let deliveryLoop
24402:  try { deliveryLoop = ctx.get?.('agentLoop') } catch (_) {}
24415:  const cadence = typeof deliveryLoop?.stageAutoMemoryDelivery === 'function'
24439:          && typeof deliveryLoop?.stageAutoMemoryDelivery === 'function') {
24445:    stageDelivery = text => deliveryLoop.stageAutoMemoryDelivery(agent.session, createDeliveryDraft(st, _deliveryFramePre, text))
29403:  receipt.host.independentMemoryContext  = agentLoop?.independentMemoryContext === true
29404:  receipt.host.durableAutoMemoryCadence  = typeof agentLoop?.stageAutoMemoryDelivery === 'function'
```

对 asar **全量 7,215 个 `.js`** 逐文件字符串扫描（234 MB 原始字节）：

| 符号 | 命中 | 结论 |
|---|---|---|
| `stageAutoMemoryDelivery` | **0** | 宿主 `agentLoop` **没有**这个方法 |
| `independentMemoryContext` | **0** | 同上 |
| `autoMemoryDelivery` | **0** | 授档元数据契约宿主侧无对应物 |
| `dsh:auto-memory-pre` | **0** | 插件专属频道，正常 |
| `surfaceOp`（对照组，证明扫描有效） | **33 个文件** | 扫描方法学成立 |
| `runtime-context`（对照组） | **33 个文件** | 同上 |

⇒ `typeof deliveryLoop?.stageAutoMemoryDelivery === 'function'` 在 rc.4 **恒为 `false`**，`readDeliveryCadence(...)` 恒返回 `null`，`createDeliveryDraft` 永不被调用，`stageAutoMemoryDelivery` 永不被调用。**整条 v1 授档恢复链在生产上是死代码**。

这与 12-03 日志「两次真实 DSH 启动复现」「Desktop 重启后正式验收通过」并不矛盾——它当时跑的是**本机打过补丁的宿主**（`D:/DeepSeek-Harness` 现为 `0.1.6-alpha.1`，非 rc.4）。这解释了为什么接线**从未被提交**：它无法在出厂 rc.4 上工作。

## 三、执行过的真实验证（含退出码）

全部在 `D:/dsh-auto-memory` 内执行，临时件写 `C:/Users/JH Z/AppData/Local/Temp`（未用 `os.tmpdir()`）。

### 3.1 模块自带用例：**10 PASS / 3 FAIL**（`node tests/smoke/smoke-test-independent-delivery.mjs`，exit=1）

```
✔ preparing a delivery leaves it pending until the Session append
✔ each of two identical human inputs receives one reminder across retries
✔ agent and runtime user-role messages do not trigger a human reminder
✔ a platform change keeps both memory channels stable and preserves the historical prefix
✖ M6 changes and expiry deliver only an M6 snapshot or clear
✖ a compacted memory seq is redelivered once while a retained channel stays put
✖ legacy shared snapshots can be read until a channel is independently delivered and cleared
✔ only a matching committed main frame carries a grant and no prompt bytes change
✔ a staged frame matches the host contribution before interpolation without changing the rendered body
✔ only the admitted step is observed without a grant when the body never enters the request
✔ a legacy shared snapshot omitting a section supersedes the older combined value
```

3 条 FAIL 的报错形态统一为 `actual: ''` vs `expected: 'Current memory reminder'` / `'First recalled reference'`。

### 3.2 根因定位：`request-scope.js` 与模块**不自洽**（已用本地候选实现反证）

`lib/injection/request-scope.js:46 retainedSection` 的判据是 `src?.kind === 'runtime-context' && src.form === 'snapshot'`（:58）——它**只**从 `runtime-context` 快照回读记忆频道。而 `independent-delivery.js` 把记忆写进 `source.kind === 'auto-memory'` 的独立 `user/message`。二者互斥 ⇒ 独立投递一旦落地，`retainedSection('dsh:auto-memory-pre')` 恒返回 `''`。

探针 `C:/Users/JH Z/AppData/Local/Temp/probe-rootcause.mjs`（exit=0，真 import 两个模块 + 合成 session）：

```
committed events = 4 | surface nodes = [2,3]
dsh:auto-memory-pre        committed retainedSection = ""   | patched = "MEMORY"
dsh:m6-reference-tail-pre  committed retainedSection = ""   | patched = "RECALL"
platform (must stay on runtime-context): "PLATFORM"
```

⇒ 单点补一个 `src.kind === 'auto-memory' && src.channel === name` 分支即可让 3 条 FAIL 归零；`platform` 仍走原 `runtime-context` 分支，无回归。**但这属于改 `request-scope.js`（已接线模块，`index.js:223` 有 import），超出本 lane 授权范围。**

### 3.3 `position` 参数缺口（探针 exit=0）

`probe-gap.mjs`：

```
--- A. partition WITH position.contexts (module design) ---
shared names = dsh:platform            ← 记忆频道已被正确剔除
memory chans = dsh:auto-memory-pre,dsh:m6-reference-tail-pre   ← 两条消息，符合设计
--- C. partition WITHOUT position (text() 唯一能给的) ---
shared = dsh:platform
memory len = 2 | channels = dsh:auto-memory-pre,dsh:m6-reference-tail-pre
--- D. host plugin-record grammar ---
plugin:auto-memory/delivery-step ok = true
```

A 段证明**模块本身正确**（`shared` 剔除两频道、`memory` 两条）；C 段证明缺 `position` 时 `receipt`/`byHuman` 语义仍降级可用。**真正的硬缺口是 `sections` 与 `position.contexts` 在 `text()` 处拿不到**。

### 3.4 宿主包可见性（探针 exit=0）

```
$ node .ptc-probe-resolve.mjs   (cwd = D:/dsh-auto-memory)
dsh-llm          : FAIL ERR_MODULE_NOT_FOUND
dsh-llm/message  : FAIL ERR_MODULE_NOT_FOUND
dsh-session-store: FAIL ERR_MODULE_NOT_FOUND
cordis           : OK 26 exports
```

插件经 `profiles/desktop/node_modules/@a9i5k4/dsh-auto-memory` → **符号链接** → `D:/dsh-auto-memory`；Node ESM 默认解析 realpath ⇒ 只能在自身 `node_modules`（仅 `cordis` + `cosmokit`）里找包。宿主包实际在 `C:/Users/JH Z/.dsh/profiles/node_modules/@deepseek-ai/`（兄弟目录，不在解析链上）。⇒ **`appendPluginRecord` 与 `createUserMessage` 都无法 `import` 取得**，必须由宿主侧注入——而宿主 rc.4 的 `agentLoop` 不提供注入点。

### 3.5 静态检查

```
lib/index.js: bytes=2,226,549  lines=31,361  exports=29  sha256=2C1A640C...C23AC2
行尾实测: crlf=0  loneLf=31,361  ⇒ 纯 LF（任务书「CRLF + 锚点带 \r」有误）
```

**LF 采纳声明**：本报告所有行号与代码片段均按**纯 LF** 实测录制，未使用 `\r` 锚点，也未执行任何写入。

## 四、完整改动位置测绘（供后续实施者，本 lane 未落地）

| # | 位置 | 现状代码 | 目标代码（若强行接线） | 风险 |
|---|---|---|---|---|
| 1 | `lib/index.js:24860` | `if (context.toolSet !== undefined \|\| ...)` | 宿主已把 `toolSet` 改名为 **`toolStep`**（`agent-loop:712,716,738,981`），且 `refreshContext`(:858-861) **不**传 `toolStep` | **既有 bug**，与本任务无关但同区域；`context.toolSet` 恒 `undefined` ⇒ 该早退分支实际只在 proposal 时触发 |
| 2 | `lib/index.js:24866` | `return retainedSection(_requestEventsPre, 'dsh:auto-memory-pre')` | 若独立投递落地，此行**必须**同步改 `request-scope.js`，否则恒返 `''` | 破坏 proposal 帧的「沿用上次文本」语义 |
| 3 | `lib/index.js:24830-24842` 回调体 | `text: (context) => { ... }` 同步返回字符串 | 需要拿到 `sections` + `position{turn,step,contexts}` + `createUserMessage` + `appendPluginRecord` + 一个**在 `step/start` 之后**的提交点 | 宿主无此提交点（见 §2 时序行） |
| 4 | `lib/index.js:25941` | `const retained = retainedSection(_requestEventsPre, 'dsh:auto-memory-pre')` | 同 #2 | 同 #2 |
| 5 | `lib/index.js:24847` | `if (_savedPolicyPre ? ... : engine.config && engine.config.injectEnabled === false) { ... return '' }` | **无需改动**：总闸语义（关=真不注入）已在 `text()` 最前面，独立投递若在更外层实现则须**平移**该判据，否则「关」失效 | 若接线位置放错会**破坏总闸** |
| 6 | `lib/injection/request-scope.js:58` | `if (src?.kind === 'runtime-context' && src.form === 'snapshot')` | `if (src?.form === 'snapshot' && (src.kind === 'runtime-context' \|\| (src.kind === 'auto-memory' && src.channel === name)))` | 改已接线模块；§3.2 已证明可修 3 条 FAIL |

## 五、为什么不改（判定依据）

任务书给了两条硬判据，**两条都命中**：

1. **「宿主契约不存在或不一致，立刻停下来」** — 命中 5 处：
   - `agentLoop.stageAutoMemoryDelivery` / `independentMemoryContext` **在 rc.4 不存在**（0/234MB）
   - `text(context)` 不提供 `position.turn/step/contexts`，也不提供 `sections`
   - `step/start` 在 `text()` **之后**才 append ⇒ `draftForStep` 无法成立
   - `appendPluginRecord` / `createUserMessage` 在插件侧**不可 import**
   - `request-scope.retainedSection` 与模块**互相不自洽**（3 条 FAIL 实证）
2. **「会破坏既有投递语义」** — 命中：
   - `index.js:24866 / 25941` 的 proposal 帧依赖 `retainedSection` 读回主频道；独立投递后恒 `''` ⇒ 非真人 proposal 帧从「沿用上次记忆文本」退化为空帧（既有 20+ 套件覆盖该帧）。
   - 若在 `system-prompt/assemble` waterfall 里 append，记忆消息会落在 `step/start` **之前** ⇒ `delivery-recovery.foldEvent`(:96-105) 的 `event.seq > fold.open.startSeq` 判据不成立 ⇒ 节奏账本（`readDeliveryCadence`）全部错位。
3. 附带：`lib/index.js` 已有他 lane 的 +33 行未提交改动（`git diff` 已核对：3 条 import + `API.deliveryHistory` + 1 条 GET 路由），不是本 lane 产物，**未回滚、未触碰**。

**替代估算**：即便忽略上述，最小接线（改 `text()` 回调 + 加瀑布监听 + 补 `retainedSection`）实测需 **>150 行** 净改动，触第二条判据。

## 六、已做的改动清单

| 文件 | 改动 | 说明 |
|---|---|---|
| `docs/internal/RECOVERY-INDEPENDENT-DELIVERY-20261221.md` | **新增**（本报告） | 唯一落盘产物 |
| `lib/index.js` | **0 行由本 lane 改动** | 现存 ` M` 是他 lane 的 +33 行；export 数 29 = 基线 29 ✅ |
| `lib/injection/*` | **0 行** | 未改 `request-scope.js`（§3.2 的修法是**候选**，仅存在于探针里） |
| `lib/client.js` / `skins/iter5/*` | **0 行** | 遵守禁令 |

临时探针（**不在仓库内**，`C:/Users/JH Z/AppData/Local/Temp/`）：`asar-list.js` `asar-extract.js` `asar-scan2.js` `asar-final.js` `probe-resolve.mjs` `probe-gap.mjs` `probe-rootcause.mjs` `hostpkg/`（19+ 解包文件）。

## 七、需要用户什么决策（三条互斥路线）

### 路线 A（推荐）：宿主侧补契约，插件侧保持单薄
在 DSH 上游为 `agentLoop` 增加 `stageAutoMemoryDelivery` / `independentMemoryContext`，或提供 `system-prompt/context` 之外的**独立投递提交点**（在 `step/start` 之后）。插件侧只做 `partitionAutoMemoryContext` + `appendAutoMemoryContext` 调用。**这是 12-03 实际走过的路**，也解释了为何它当时「两次启动验收通过」而现在无法复现。需要用户决定：**是否愿意接受「本插件依赖非出厂宿主补丁」**——若接受，则该补丁必须进上游或被告知为硬依赖。

### 路线 B：纯插件侧实现，不依赖宿主补丁（可行但需改既有模块）
1. 先改 `lib/injection/request-scope.js:58` 支持 `kind:'auto-memory'` 回读（§3.2 候选实现已实测通过）。
2. 在插件内注册 `ctx.on('system-prompt/assemble', (assembly, context, next) => ...)`（cordis waterfall，`{global:true}` 可跨 scope 收），从 `assembly.contexts` 取 `sections`。
3. `createUserMessage` 用插件本地实现（`{...input, role:'user', id: randomUUID()}`），**语义等价**于宿主（宿主 = `createMessage` + `role:'user'` + `deepFreeze`）。
4. `appendPluginRecord` **无等价替代**：宿主普通 `append` 不设 `ignorable:true`，`surfaceOpOf` 会拒绝非 surface-eligible 的 `plugin:` 类型 ⇒ **`delivery-step` 记账只能放弃**（降级为不写 STEP_RECORD，仅靠 `source.autoMemoryDelivery` 回执恢复）。需用户决定：**是否接受「跨重启授档恢复降级」**。
5. 提交点仍在 `step/start` 之前 ⇒ 节奏账本错位（§五.2）。需用户决定：**是否接受节奏账本暂时失真**。

### 路线 C：不动投递架构，只治理 40% 预算
按已核实的构成（139 条硬约束全量正文、`PLAN.md` 按 100 事件全文、2 个完整事件）做**内容裁剪/指针化**。**不改架构、零宿主依赖、零语义风险**，且直接命中「40% 占用」这个用户原始痛点。

**我的建议**：先做 **C** 拿回预算；**A** 作为长期正解向上游提；**B** 仅在前两者都不可行时做，且必须接受 3 项降级。

## 八、未验证项（诚实边界）

- **未在真实 DSH 启动上观测**。本轮所有结论来自：模块真 import + 合成 session 探针 + 宿主 asar 静态解包。**没有**跑过一次真宿主投递。
- `system-prompt/assemble` 能否被插件以 `{global:true}` 收听到 agent-scoped 的 waterfall 派发，**未实测**（cordis 过滤语义未验证）。路线 B 的第 2 步因此是**假设**。
- `session.append` 在 `text()` 同步回调内被调用时，是否撞 `publicationEntry()` 的「reenter while another append is being published」（`session-store:1107`）**未实测**。若撞，路线 B 也走不通。
- 12-03 的宿主补丁**具体内容未知**（未留存）。「它无法在出厂 rc.4 上工作」是从 0 命中推出的**强推断**，非直接证据。
- 3 条 FAIL 的结论基于**单点**候选修改 + 探针，**未**在完整套件上回归（改 `request-scope.js` 会影响 `smoke-test-delivery-request-scope.mjs` 5 处 `retainedSection` 断言，未跑）。
- `a7b34d4c` 与 HEAD 的关系已核：父提交 `6b3d87aa`，`git ls-tree a7b34d4c lib/injection/` **确无** `request-scope.js` / `independent-delivery.js` ⇒ 它确实不是可直接照抄的祖先（与 lead 订正一致）。
- 未核对 `tests/smoke/smoke-test-team-routes.mjs:93` / `smoke-test-delivery-settings-backend.mjs:206` 的 88→89 锁：**本 lane 未新增路由**，故不触发；他 lane 的 `API.deliveryHistory` 是否已同步上移，未核。

## 九、风险与回滚

- **本报告的风险面为零**：仅新增 1 个 Markdown 文件，`lib/` 零改动，export 数 29 = 基线。回滚 = 删该 md。
- **他 lane 的 +33 行**：本 lane 只读核对（`git diff`），未 stage / 未 revert。若需回滚，应由其 owner 执行。
- **若采纳路线 B**，需警告：`request-scope.js` 是 20+ 套件与 `index.js` 两处（24866/25941）的共同依赖，改它必须整批回归 `smoke-test-delivery-request-scope.mjs` + `smoke-test-delivery-recovery.mjs`，不可单跑。
- **硬约束遵守确认**：未 merge / cherry-pick / reset / stash / clean / force push / 建分支；未重启 DSH；未碰 `D:/dam-release-3.4.10`；未改 `lib/client.js` 与 `skins/iter5/*`。

