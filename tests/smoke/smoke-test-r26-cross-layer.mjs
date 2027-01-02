/** R26 · 跨层对账审计：includeArchive 缺口收官（真 import + 真调用 + 负路径）。 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const { foldCardsPre, buildByTagPre } = await import(new URL('../../lib/wb-sidecar.js', import.meta.url).href)
import { fileURLToPath } from 'node:url'
import { stripGeneratedSkin } from '../lib/skin-bundle.mjs'

/** 平台无关行尾守恒：存在 CRLF 时不得有裸 LF；全 LF 合法（CI/Linux 检出态）。
 *  ★2026-09-28：原断言写作 cnt(NL)===cnt(CRNL)（即"必须全 CRLF"），在 Linux CI 上必红——
 *  索引里是 LF，本机 core.autocrlf=true 才检出 CRLF。守的语义不变：文件不得混合行尾。 */
const damNoMixedEol = (s) => {
  const crlf = (s.match(/\r\n/g) || []).length
  const lf = (s.match(/\n/g) || []).length
  if (crlf === 0) return true      // 全 LF：合法（CI 检出态）
  return crlf === lf               // 有 CRLF 则不得再有裸 LF
}
const damPath = (rel) => fileURLToPath(new URL('../../' + rel, import.meta.url))
// ★2026-09-28（集成 iter5 皮肤）：本套件断言的是**经典档契约**（全仓计数/唯一性），
//   而生成区把若干经典组件派生了一份新皮肤版本（SettingsPage→Iter5Settings 等）⇒ 计数翻倍假红。
//   故此处剥离生成区再断言 —— 不是放宽判据，而是把作用域限定到它真正该守的经典档。
//   皮肤自身由 smoke-test-iter5-skin.mjs 验收（含「剥离后与基线逐字节一致」的守恒断言）。
const SRC = stripGeneratedSkin(readFileSync(damPath('lib/client.js'), 'utf8'))
const IX = readFileSync(damPath('lib/index.js'), 'utf8').replace(/\r\n/g, '\n')
let p = 0, f = 0; const fails = []
const ok = (c, m) => { if (c) p++; else { f++; fails.push(m) } }
const eq = (a, b, m) => ok(Object.is(a, b), m + ' [got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b) + ']')
const cnt = (s, x) => s.split(x).length - 1

/* ── A. ★★审计的方法本身：宿主每个 query 参数都要有前端消费者 ── */
const PARAMS = [...new Set([...IX.matchAll(/searchParams\.get\('([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]))]
ok(PARAMS.length >= 10, 'A1 宿主接参 ≥10 种（实测 ' + PARAMS.length + '）')
// ★★前端消费判定必须容忍**带后缀写法**（如 API.recallStats + '?reset=1'）—— 首轮审计用整串匹配漏检了 reset。
const consumed = (name) => SRC.indexOf("'" + name + "'") >= 0 || SRC.indexOf('"' + name + '"') >= 0 || SRC.indexOf(name + '=') >= 0 || new RegExp('\\b' + name + '\\s*[:\)]').test(SRC)
// ★D14（2026-10-24 用户裁定）：看板退出白板页签 ⇒ 看板专属的折叠参数（foldDays / includeArchive）
//   前端已无消费者，属**预期**（宿主侧能力保留，事件视图不用它）。
//   原意 = 「宿主暴露的参数不得被前端悄悄遗忘」——保留，但把看板专属参数列入**合法的无消费者名单**。
const BOARD_ONLY_PARAMS = ['foldDays', 'includeArchive']
const missing = PARAMS.filter((x) => !consumed(x) && BOARD_ONLY_PARAMS.indexOf(x) < 0)
eq(missing.length, 0, 'A2 ★★零「宿主有参数、前端无消费者」（看板专属两参已按 D14 豁免；缺：' + (missing.join(',') || '无') + '）')
ok(PARAMS.filter((x) => BOARD_ONLY_PARAMS.indexOf(x) >= 0).length === 2, 'A2b ★看板专属两参仍在宿主参数表内（能力保留，只是前端不用）')
ok(PARAMS.includes('includeArchive'), 'A3 includeArchive 确在宿主参数表内')
ok(PARAMS.includes('foldDays'), 'A4 foldDays 确在宿主参数表内')

/* ── B. 宿主侧能力（★真 import 真调用，证明两参数语义正交） ── */
const D = 86400000, now = Date.now()
const cards = [0, 1, 2, 20, 30].map((d, i) => ({ id: 'c' + i, title: 't' + i, mtime: now - d * D, kind: i === 4 ? 'archive' : 'state' }))
const r7 = foldCardsPre(cards, { now, foldDays: 7 })
const r0 = foldCardsPre(cards, { now, foldDays: 0 })
eq(r7.visible.some((c) => c.kind === 'archive'), false, 'B1 ★★★负路径：7 天态归档卡**不可见**（46 卷 §四 B2 症状复现）')
eq(r0.visible.some((c) => c.kind === 'archive'), true, 'B2 ★★0 天态归档卡可见')
ok(r7.hasMore === true && r0.hasMore === false, 'B3 ★两参数语义正交：foldDays 管折叠、includeArchive 管读盘范围')
ok(cnt(IX, "searchParams.get('includeArchive')") === 1, 'B4 宿主路由接 includeArchive 恰 1 处')
ok((IX + '\n' + readFileSync(new URL('../../lib/projection/whiteboard.js', import.meta.url), 'utf8')).includes("String((this.config || {}).boardArchive || '') === 'on'"), 'B5 宿主保留 boardArchive 配置回退（解耦，未被绕过；kanbanBoardData 实现外置 projection/whiteboard.js）')
ok(IX.includes('includeArchive: true })') || IX.includes('{ includeArchive: true }'), 'B6 宿主内部展开全文路径仍恒传 true（不受本改动影响）')

/* ── C. 前端接线（R26 补的两参数同传） ── */
// ★D14：看板前端消费点已随组件删除 ⇒ 原来「真传恰 1 处」的正向断言不再成立。
//   原意 = 「折叠参数不得只接不用」—— 看板退场后该语义自然消失；改为守**负路径**：
//   前端**不得**再出现 foldDays 的传参（残留即死代码，说明有人删组件漏了取数）。
eq(cnt(SRC, 'foldDays: foldOpen.days'), 0, 'C1 ★负：foldDays 前端传参已随看板退场（D14）')
eq(cnt(SRC, 'foldDays: 0'), 0, 'C1b ★负：折叠条展开态的 foldDays:0 传参已退场（D14）')
// ★D14：看板前端消费点已随组件删除 ⇒ 三条「真传」正向断言不再成立。
//   原意 = 「两参数必须被**同时**传（只传一个是 R26 修的半修）」——看板退场后该语义消失；
//   改为守**负路径**：前端不得再出现 includeArchive 的传参（残留即删组件漏了取数）。
eq(cnt(SRC, 'includeArchive: foldOpen.days === 0 ?'), 0, 'C2 ★负：includeArchive 前端传参已随看板退场（D14）')
eq(cnt(SRC, "includeArchive: '1'"), 0, 'C2b ★负：展开态 includeArchive 传参已退场（D14）')
ok(!/includeArchive: foldOpen\.days === 0 \? '1' : '0'/.test(SRC), 'C3 ★负：条件式两参同传写法已不存在（D14）')
// ★修正（本轮自查）：原写死 `=== 2` 是「凭直觉写死期望值」第 7 次 —— 实测 3 处（rail / 画布 / L5613）。
//   改为**由源码派生**：断言「恰好 1 处带 foldDays」，其余不带（画布与另一处不受扩散）。
// ★R38 口径同步：3 → 4。新增的第 4 处是 KanbanBoardRail 展开时带 foldDays:0 + includeArchive:'1' 的取数
//   （R26 定的两条语义此前只在 KanbanView 里传过；rail 这条是 R25/R26 缺口在**面板承载面**上的补齐）。
//   计数锁是**守卫**不是功能证据；被守语义「取数点集合已知且不变为意外」未变，故同步新值。
// ★D14（2026-10-24 用户裁定）：白板页签改为事件视图，看板取数点全部退场。
//   本条原意 = 「跨层调用点数量守恒（防有人悄悄删掉某处取数/新增未登记的取数）」——
//   不变量本体保留，对象换成事件视图的取数点：现在**必须恰好 1 处**，且看板取数必须为 0。
eq(cnt(SRC, 'apiGet(API.eventList'), 1, 'C4a（守卫）eventList 取数点恰 1 处（D14 后事件视图是白板页签唯一数据源）')
eq(SRC.split('apiGet(API.eventList').length - 1, 1, 'C4b 同源复核')
// C4c 的准确判据：**PlanTab 内**不得有看板取数（Kanban 组件自身内部的取数随组件一起被删除）。
//   首版写成「全文件 0 处」⇒ 误判：3 处都在尚未删除的 kanban 组件内部，属预期。
const planTabStart = SRC.indexOf('function PlanTab()')
const planTabEnd = planTabStart < 0 ? -1 : SRC.indexOf('function ', SRC.indexOf('return h(\'div\', { \'data-dam-slot\': \'timeline\'', planTabStart))
const planTabBody = (planTabStart >= 0 && planTabEnd > planTabStart) ? SRC.slice(planTabStart, planTabEnd) : ''
eq(planTabBody.length > 1000 ? cnt(planTabBody, 'apiGet(API.kanbanBoard') : -1, 0, 'C4c ★负：PlanTab 内看板取数必须为 0（D14 后不得残留双事实源）')
ok(!/includeArchive/.test(SRC.slice(SRC.indexOf('function WhiteboardGraphView'), SRC.indexOf('function WhiteboardGraphView') + 3000)), 'C5 ★画布视图不传 includeArchive（口径不被扩散）')

/* ── D. 与 46 卷 §四 B2 的判据对拍 ── */
const V46 = readFileSync(damPath('docs/teamwork-impl/46-看板排布优化prompt.md'), 'utf8')
ok(/includeArchive/.test(V46) && /结构性死泳道|恒空/.test(V46), 'D1 ★权威卷 46 §四 B2 确以 includeArchive 定性该缺陷')

/* ── E. 守恒 ── */
eq((SRC.match(/(?<!function )MEMORY_TABS\(\)/g) || []).length, 2, 'E1 计数锁不变')
ok(damNoMixedEol(SRC), 'E2 纯 CRLF')
// ★修正（本轮自查）：原 E3 是 `eq(cnt(IX,X), cnt(IX,X))` —— **自比恒真哨兵**，等于没测。
//   改为真断言：宿主**本轮零改动**（sha16 与基线一致）+ 路由数守恒。
// ★基线演进（2026-09-28，用户点名「先加在旧版上」）：R25→R44 唯一有意变更 = index.js DEFAULT_CONFIG
//   补 `teamShowMemberBadges: true`（4 行）——该键此前只有设置控件、不在白名单，写了被 /config 丢弃
//   （死开关，P0-7 同类缺口）。守卫语义保留：除本条外 index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-28 基线演进 R44→R46：新增 skin-library-fetch 路由（用户第 1 大点·皮肤库机制，见 HANDBOOK §5.1）。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-28 基线演进 R47→R48：修「一键接续漂到别的工作区」——handoffPanelData 的刷新目标不再跨工作区
//   磁盘回退（原 recentSessionIdFallback 会返回别的工作区的会话，致新会话落到错误 Workspace）。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-28 基线演进 R50→R51：修「工作目录不正确」（用户报障，2.2.1 起即错）——buildContinueCarry /
//   buildPrevSessionPack 的材料读取与转写包落盘从 resolvePaths(undefined)（插件当前工作区）改为
//   resolvePathsForSession（源会话工作区）。真机实证：aik 会话 f49ace38 的转写包落进
//   --D--dsh-auto-memory-- 桶（包内「工作区:」与落盘桶自相矛盾）；回归守卫 = continue-host H10。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-28 基线演进 R51→R52：宿主兜底接续补 create 三级回退（workspaceId 失效 → cwd → 裸
//   agentPreset），与浏览器 executeContinue 同款（旧实现 create 一抛整单失败，无人值守无人可救）；
//   lastOk 增 fromSid（被接续旧会话 id），前端把 sessions.open 收窄为只切「正看着旧会话」的窗口。
//   回归守卫 = autocont-host 101 断言 + continue-chain G15。语义保留：除本条与 E4 计数外，
//   index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-28 基线演进 R52→R53（去 pre 收官）：源码树不再有 pre 文件，发布退化为纯拷贝。
//   本批 index.js 变更 = 策略工件路径改裸名（`*_pre_*.json` → `*_v*.json`）。旧代码两条候选路径
//   全落空（包内只有裸名）⇒ `loadAndVerifyPolicy` 抛错被 catch 吞掉 ⇒ JS 语义臂静默拿不到策略
//   （默认 auto 档也受影响）。语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-29 基线演进 R54→R55（3.2.3 发版批，增量归因）：① sessions 检索兜底
//   （searchSessionHistory 捕获宿主 SESSION_QUERY_PERSISTENCE_FAILED 后走词法兜底扫描
//   lexicalSessionScanFallback——宿主迁移器只认 subagent/descriptor v3，39 个 8 月旧会话毒死整通道）；
//   ② 写入门 P0：detectStutter 两层判据（CJK 语种盲区修复 + 周期性 verbatim 循环仍拦，
//   捕获集 ⊆ 旧判据）+ writeGateRefusalTextPre 六入口按原因分派带触发证据 + 两道闸门挂 detail；
//   ③ memory_rules 列表行字面 \n 修真换行。全量回归绿 + 全库 1342 文件实测零新增误报后放行。
// ★2026-09-29 基线演进 R55→R56（回收链路修复批，增量归因）：
//   ① 真根因修复：sessionArchiveSweep / locateSessionDir 原以 `this.ctx` 取宿主服务，
//      而本文件对「引擎点 ctx」**全仓零写入点**（引擎实际只写 `engine._ctxRef = ctx`）
//      ⇒ reg 恒 null ⇒ 归档分支整段跳过、删除分支无 archivedAt 可依 ⇒ 归档/删除自
//      2026-09-26 落地起**静默空转从未生效**（42 天诊断日志 0 条 session archive 为证）。
//      现新增 `_engineCtx()` 统一取上下文，取不到时 diagThrottled 留痕（根治零日志静默）。
//   ② 作用域收窄（用户硬约束「只回收记忆中枢工作区的这些内容，不要把用户其他子代理
//      有用的东西全部删掉」）：新增 `_hubProjectDirs(index)`，把 rows / childIds / 删除目标
//      三处全部限定为工作台会话所在的项目目录；解析不出即 fail-closed 整体跳过
//      （`reason: 'hub-unresolved'`），绝不退化成全盘扫描。
//   真机实测（只读预演）：中枢 = 248 会话/22.9MB；其他 11 个工作区 337 会话/911.7MB
//      **0 触碰**；删除目标 0（首轮无归档时间 ⇒ 只归档不删除）。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-29 基线演进 R57→R58（C2 增量嵌入批，增量归因；同批已**撤销** R57 引入的读盘捷径）：
//   ① 撤销：R57 的 `recallL0CachedRank` + `l0RecallFromIndex` 经真机判死——
//      recall 语料 1111 条 vs 落盘索引 630 条（覆盖率 56.7%，两侧来源集不同：recall 扫 40 日志
//      +30 反思+PLAN+账本，sync 只落 14+14），且 5 分钟节流窗与召回完整性结构性冲突
//      ⇒ 覆盖判定恒失败、捷径为死代码（撤销理由留在 _semanticRankBest 原处注释）。
//   ② 新增（正确修法）：`config.semanticEmbedIncremental`（默认 true）+ 引擎构造处
//      `get incremental()` 接线 + semantic-js `buildIndexIfStale` 改为按 **sha256(编码输入)**
//      复用向量池（与 l0-index.js 的 l0Hash 两级复用同源）。语义等价（真机 cosine 1.000000），
//      纯省 CPU：1111 条语料实测全量重嵌 ≈0.9s，追加一行日志 hash 复用率 100% ⇒ 增量 ≈0–16ms。
// ★2026-09-29 基线演进 R58→R59（「去 pre」死链自愈批，增量归因）：
//   真机事故：用户配置 pythonBackendWorkerPath 仍是去 pre 前的 `worker_semantic_pre_v1.py`
//   （磁盘只有裸名 worker_semantic_v1.py）⇒ spawn ENOENT ⇒ sidecar 恒 unavailable ⇒
//   C3 语义臂静默失效 8 天、engineSwitch.failed 累到 4112，用户表现为 recall 超时。
//   成因：配置名迁移器（2026-09-23）判据是**逐键补齐**，救不了"键在但值是死链"。
//   本批：① python-sidecar-client 新增 resolveWorkerScriptPathPre（严格形态判定，只在
//   「不存在 + 历史命名」时纠正，合法自定义路径与真缺失一律原样透传）；
//   ② spawn 路径改经该函数；③ loadConfig 汇聚点补**取值级自愈**（纠正后原子落盘）；
//   ④ 新增守卫 smoke-test-depre-residue（16 条，含反例）。
// ★2026-09-30 基线演进 R59→R60（Python 运行时"真跑通"判据批，增量归因）：
//   用户三条原则：①判据=真跑通（有反馈才算就绪）；②健壮降级（失败了也继续、把报错摆出来）；
//   ③开发值显式识别。本批：
//     ① 新模块 lib/python-runtime.js —— 解释器候选链（配置值→用户位 venv→开发树 venv→系统
//        PATH）+ deps 实测（import transformers/onnxruntime/numpy）+ isDev 标记；
//     ② index.js 新增 engine.probePythonRuntime（带缓存/单飞行）与 engine._probeWorkerHealthOnce
//        （短命 worker 发 health 帧读 embedding 视图 = 真跑通反馈）；resolvedPythonCommand 接入
//        sidecar 的 command；
//     ③ semanticDeepDetect 与 resolveSemanticTier 的 Python 判据由「模型文件存在」改为
//        「模型在 **且** 解释器 deps 通过」（真机事故：文件在但解释器缺依赖时面板显示就绪、
//        实际全程词法兜底）；新增 pythonRuntime 字段下发前端；
//     ④ worker health 判据修正：不把 `embedding.ready` 当跑通（它=非 stale 向量数>0，
//        stale 是常态）——改看 `enabled && !error`（embedder 真加载成功）。
// ★2026-09-30 基线演进 R60→R61（真跑通判据矛盾修复批，增量归因；用户截图三矛盾）：
//   ① Bug1 修复：_probeWorkerHealthOnce 用了 makeRequestFramePre 但漏导入 ⇒ ReferenceError
//      被 fail-soft 捕获，面板显示"makeRequestFramePre is not defined"（补 ./m7-wire.js 导入）；
//   ② probePythonRuntime 重构：state 五态（verified-ok/ready-unverified/start-failed/deps-failed/
//      no-files）+ usable 汇总 + worker 判定独立缓存（10min，withWorker 才重测）；
//      pythonRuntimeCached 只读访问器（recall 热路径零阻塞）；
//   ③ resolveSemanticTier 与面板**同源同判**：有 worker 反馈以反馈为准（修「面板 ⚠ 未能启动
//      vs 档位 C3」同屏矛盾）；无缓存文件乐观 + 后台补探测；
//   ④ semantic-status 的 pythonInt8Present 同步升级为 usable 语义 + 下发 pythonRuntime；
//   ⑤ deepDetect 走 withWorker:true（面板是显式动作，值得付 19s 拿真反馈）；
//   ⑥ 前端三态以后端 state 为准 + mode-aware 文案（修「未安装、当前模式不受影响」在
//      Python 档下的错误措辞）。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-30 基线演进 R61→R62（接续工作区漂移修复批，增量归因；用户报障「A区点击接续，新会话在B区」）：
//   三条漂移通道全修：
//   ① buildPrevSessionPack：want 显式给出但无持久化文件时，**不再静默改用 _lastAgent**（最近活跃
//      会话）的转写包顶替 —— 旧实现把 cwd/模型/转写整体换成别的会话，且 pack.cwd 存在 ⇒
//      wsFallback 警告都不触发（多窗口下=「A 区点接续，新会话在 B 区」的直接来源）；
//      现诚实降级 {sessionId: want}，工作区仍走 registry/持久化头反查（行为级守卫=continue-host H11）；
//   ② buildContinueCarry：pack=null 时 prevSid 沿用显式 preferSid（旧实现落全局 currentSessionId()）；
//      prevSessionId 回传同样补 preferSid 兜底（前端权限继承不因转写包缺失而断）；
//   ③ hostAutoContinue 接续标题加时间戳（contTitleStampPre，本地时区 MM-dd HH:mm，用户要求）；
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-30 基线演进 R62→R63（GitHub 三 issue 修复批 #147/#148/#149，增量归因）：
//   ① #147 rules 条目删除：新增导出纯函数 stripOrphanAnchorsPre（按权威判据 parseAnchors 找
//      orphan-anchor 空卡、连锚点行一起剥）；applyRuleEditPre 删除分支接线 + removedAnchors 透出
//      （GUI 与 memory_rules(op=remove) 共用唯一写盘口，独占锚点卡条目不再「整篇拒写删不掉」）；
//      顺带 import MARKER_RE（双保险校验锚点行身份）；
//   ② #148 L0 标题：extractL0Pre ①heading ②firstSentence 两分支复用 rules-layer 的
//      LOG_KIND_TAG_RE_PRE_V1 剥行内 [kind:*] 元数据标记（l0-extract 新增一条对 rules-layer 的
//      单向 import，无环）——带 kind 的日志不再以 `kind:fact · …` 占 Tier-0 常驻目录；
//   ③ #149 面板统计：客户端 StatsTab 先解包 data.stats 再读 channels/channelIds/since（服务端
//      形状 {enabled, stats: snapshot()} 不动）——三通路恒 0 + 空态文案的口径错位修正；
//   守卫演进：recall-stats S4g2/S4g3 旧判据（「data.channels 恰好 1 次」「StatsTab 内 data.stats=0」）
//   焊死的是 bug 本身，已带归因改写；p9 注入表 +5 绑定、新增 #147 行为段；l0-extract +5 例。
// ★2026-09-30 基线演进 R63→R64（PR #150 三套皮肤移植批，增量归因）：
//   本批=Minervaowl7 的三套蓝白皮肤（仪器/编辑/活水）移植到 3.2.5/S64 之上；index.js 侧唯一改动=
//   skinAssetRelOfPre/skinAbsPathOfPre 增加 deep 参数（路由按 ?deep=1 选 fileDark 暗色素材）——与 3.2.5 的
//   #147（stripOrphanAnchorsPre + MARKER_RE import）及接续修复正交，两者共存。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-30 基线演进 R65→R66（D1 批：5 个团队键补入 DEFAULT_CONFIG，修「UI 渲染了但被写入门静默丢弃」）：
//   放行内容 = 新增 teamServerUrl / teamId / teamMemberName / teamConflictPolicy（默认 ask）/ teamAuditEnabled 五键。
//   为什么必须进白名单：POST /config 只接受 Object.keys(DEFAULT_CONFIG)，其余静默丢弃 ——
//   这 5 键此前已被 renderTeamSettings 渲染成控件，用户改了界面翻面、配置永远写不进去且无报错。
//   零行为变更之外的放行：不改任何既有默认值、不改读取语义，仅让既有控件真正可写。
//   三面同步守卫 smoke-test-settings-parity 已加「UI 团队键 ⊆ DEFAULT_CONFIG」判据（含负路径）。
// ★2026-09-30 基线演进 R64→R65（PR #155 运行时修复批，增量归因；与 PR #150 皮肤批合并后的基线）：
//   ① #152 增量开关：semantic-js 每次重建起始读取 getter（旧实现构造时常量化 ⇒ 
//      设置里关闭后不生效）；
//   ② #153 默认模型回退：共用新版列表项/旧版 block 解析器，回退保留原实现名、成对替换 provider/model；
//   ③ #154 接续创建：workspaceId → 源 cwd → 显式失败（不再无工作区创建并继续投料）。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
//   语义保留：除本条与 E4 计数外，index.js 任何其他改动仍会被本锁抓住。
// ★2026-09-30 基线演进 R66→R67（F 批：语义唤回三闸门默认改开 + 设置面/皮肤三修，增量归因）：
//   ① 用户裁定「L0 向量索引这些的语义唤回应当默认打开」⇒ DEFAULT_CONFIG 三键 false→true：
//      activationInboxEnabled（唤回总闸，关着时 activation-host 三处早退、结果永不投递）、
//      shadowRetrievalEnabled（影子检索）、contextBridgeEnabled（上下文桥）。
//      存量用户迁移另有一次性升级器（只升一次，显式设过 false 者不动）。
//   ② lib/semantic-js.js 与 lib/python-runtime.js 属 E 批（C2 的 devTreeRoot 多基探测 /
//      C3 的探测超时归因 + 一次重试），不属本文件，故本基线只反映 ①。
//      ★口径纠正：初版本条声称「存量用户迁移另有一次性升级器」——**该升级器并不存在**
//      （全仓无 upgradeActivationDefaults* ）。实况：从未动过该键的用户盘上**没有这个键**，
//      新默认直接生效；显式关过的用户盘上是 false，保持关。⇒ 本就无需迁移，属注释不实。
// ★2026-09-30 基线再演 R67→R68（G 批 · 发射闸单钥匙化，增量归因）：
//   用户裁定「另一把闸也要做好联动，用户确定要开自动唤回就一定能开，Python 和 js 都要」。
//   实测根因：发射闸共**三处**读数、却只有**两把钥匙**——activationEmitMode（JS 判定臂
//   context-host:495 + Python fv2 车道 worker:1261 都读它，有 UI 写入面）与
//   activationPolicy.mode（Python **v1 通道** worker:956 单独读它）。后者在用户面**零写入点**
//   （设置页/新手向导/semantic-emit 端点三处全只写前者）⇒ 用户把「记忆唤起」开成 active，
//   v1 通道恒 shadow：判定照跑、shadow 行照写，但 activation_request 帧永不发出。
//   ① index.js：semantic-emit 端点写入时把两键**对齐**（active⇒两把全开，其余档⇒两把全关），
//      磁盘状态自洽；诊断块新增 activationPolicyModeLive 回显第二把闸，便于核对两闸一致。
//   ② python/worker_semantic_v1.py（不属本文件，另由 G 批测试覆盖）：v1 通道判定改为
//      「activationEmitMode==active 放行，或 activationPolicy.mode==active 显式放行」；
//      并对同 observation 的双车道帧按 activationId **保序去重**（两车道 id 同源，会双帧）。
//   ⚠️ 非引擎联动：JS 与 Python 两套语义引擎的选择逻辑完全不动（语义引擎铁律不变）。
//   判据守恒：路由数 68 不变；配置键 143 不变（activationPolicy 属 embedding-config，不在 DEFAULT_CONFIG）；
//   依赖面 {} 不变。本基线只反映 index.js 的 ①。
//   判据守恒：路由数 68 不变、配置键 143 不变、依赖面 {} 不变；仅默认值与注释演进。
// 2026-10-02 #164 收口: 白板 CAS/修订版身份接线（plan-store CAS + withCalendarLock + 原子提交 + 归档命名 -<uuid>）——宿主 lib/index.js 有意演进，基线按新哈希重钉。
// ★2026-10-02 基线演 R72→R73（审计修复批 #182/#178/#205，增量归因）：
//   ① #182/F06+F31：共享日历三条写 API 改「锁内读盘最新原文 → 单条修改 → 原子写回」，
//      新增 _calendarTransactionPre，并给 writeFullRaw 的 CALENDAR.md 分支接 writeTextAtomicPre；
//      同时 parseCalendar 与 migrate-pack.calendarMergePre 的正则补 `--:--`（原会把合法无时限条目静默丢掉）。
//   ② #178/F01：compactLegacyLayer 的归档提到回写量护栏之前，且归档「全部」被移除段
//      （原实现只归档 while 循环移出的前缀段，单老段场景零归档后被护栏清空）。
//   ③ #205/F30：saveConfig 用户记忆目录迁移补 mkdir + 失败回滚 + 原子写（失败不再静默切真源）。
//   判据守恒：路由数 69 不变（#205 只改迁移语义，未新增路由；本批新增的 /team-control 在下一段落地后再计）、
//      依赖面 {} 不变。**守卫语义不变**：仍锁「index.js 一经改动即被本锁抓住」。
// 2026-10-03 批次 C（审计修复 #186..#204 + R01/R02）：宿主 lib/index.js 有意演进（E4 路由数仍为 69 不变）；E3 固化哈希按最终字节重钉。
// ★2026-10-03 基线演 R73→R74（审计 §G1/G2 批次 G，增量归因）：
//   ① #167/P0：自动沉淀 [USER] 一律不再直写全局用户级 MEMORY.md，改落待确认区
//      PENDING-USER-MEMORY.md；**同一语义的第二处直写点**（consolidateMemory 做梦式固化）
//      同轮改齐，否则只改一处＝半修。
//   ② #167/P1：解析层新增**确定性过滤**（filterPointsPre，纯函数零随机/时钟）——
//      拦空壳变体/过程叙述开头/过短/重复，三档 log/note/user 各过滤一次。
//   ③ #207：三处「读→改→裸 writeFileSync」改按路径串行 + tmp→rename 原子写
//      （cont-seq.json / continued-sessions.json / 归档账本），并删除自建的第二套按文件链
//      （统一复用 lib/path-write-queue.js，不另起第三套锁）；归档账本读取端改
//      readJsonQuarantinePreSync（损坏先隔离，不再静默丢史）。
//   ④ #207-4：新增 DEFAULT_CONFIG.localWasmPaths（auto 默认 / off）+ 以 getter 惰性读取，
//      供 semantic-js-worker 把 onnxruntime-web 的 wasm 路径本地化。
//   判据守恒：路由数 70 不变（本批零新增路由）；依赖面 {} 不变。
//   **守卫语义不变**：仍锁「index.js 一经改动即被本锁抓住」。
// ★2026-10-04 issue #211：宿主新增 py-setup-uninstall 路由（Python 引擎卸载）⇒ 基线按最终字节重钉，
//   路由数 70→71（同批 E4 判据同步）。守卫语义不变：仍锁「index.js 一经改动即被本锁抓住」。
// ★2026-10-05 工作台路径归一（社区报告 Android 符号链接）：基线按最终字节重钉。守卫语义不变。
//   R76 = R75 + 2026-10-05 社区报告（Android `/data/user/0` ↔ `/data/data` 符号链接别名恒 cwd-mismatch）：
//   ①新增 _canonPath（realpathSync.native → realpathSync → 父目录+basename 兜底 → resolve；win32 剥 \\?\ 扩展前缀）；
//   ②_workbenchCwd 返回值与包含判定、_verifyWorkbench 第①项 cwd 比较、工作区登记比较四处改走 realpath 归一；
//   ③新建熔断 _wbCreateFailStreak：同 (epoch, 失败原因) 连续 3 次 verify-after-create 失败即停新建只报 needPrompt（成功清零、换因重计）。
// ★2026-10-05 批次 W（PR#210 拆取）：基线按最终字节重钉。守卫语义不变：仍锁「index.js 一经改动即被本锁抓住」。
//   R77 = R76 + 2026-10-05 批次 W（PR#210 拆取）：cont-seq 锁内持久预留/失败不发号 + 冷扫放开 120（leaf 跳过/目录拒绝指路/SQLite seed 门槛）+
//   回滚变 no-op（允许空洞、永不回收，用户裁定）+ 锁与 calendar-lock 物理合一；接续闩分片 auto-continue-done.d + (mtime,size) 缓存；
//   pending 三段持久化 + 两入口拦截 + 恢复 CLI；归档账本锁内 delta 合并 + 提交失败外显并跳过删除；W5 创建门类型化回退放行单。
// ★2026-10-05 批次 X（PR#212 拆取）：基线按最终字节重钉。守卫语义不变：仍锁「index.js 一经改动即被本锁抓住」。
//   R78 = R77 + 2026-10-05 批次 X（PR#212「Fix seven residual data-safety and ownership issues」后端拆取，只取 #1/#2/#3/#4/#7 五项）：
//   ①X1 删除 CAS：storage-manage.deleteMemory 对实际读到的 buf 算 sha256 无条件传 expectedDigest（GUI 免 digest 请求也进 CAS），冲突 conflict-external-edit。
//   ②X2 note 绑定服务端：/note 路由 sessionId+expectedNotesPath 必填、resolvePathsForSession+wsBound 判定、目的地漂移 409、去重读目标盘而非全局 notesText 缓存、写成功仅当 state 指向同工作区同文件才更新缓存。
//   ③X3 JSON 路径重写：migrate-pack 新增 rewriteJsonPathsPre（.json/.jsonl 逐行 parse 验证 → 字符串 token 解码重写重编码，未触及 token 字面保留），rewritePackForTargetPre 按扩展名分派。
//   ④X4 procedure 证据五子项：①owner 限定（consolidate success 块 owner=sessionId+canonicalize(ws) 双归属，直接 addEvidence 改为先落盘后由 persistEvidence 按 appended 喂统计；context-host/activation-host 注入按捕获工作区 ref 检索 + activation-host 加 runtime 工作区绑定校验）；②recentEvidenceForSuccess 加 owner 过滤与 success-exclusion（5 分钟窗同源身份不重复计）；③procedureWorkspaceRef 用现行 canonicalize（m4-corpus canonicalWorkspaceKey），不引入 PR 的 workspace-key.js（#179 领地）；④procedure-store normalizeSessions 统一 sessionRefOf 同盐同长哈希身份（sessionIdentityVersion=2，≥24 字符遗留截断保留 _legacySessions 不计数）；⑤evidence-store loadEvents 加 strict（ledger-read-failed/ledger-corrupt fail closed，display 保持容忍），strict 读加 30s 指纹校验进程内缓存（读失败不缓存、append 失效）消 IO 放大。
//   ⑤X5 导入安全：_readExistingWorkspaceFiles 全量占用名清单（>8MB 带 {kind,bytes,digest}、目录/特殊文件占位、除根 ENOENT 外错误上抛）；inspect/import 两处 catch(_){} 改 fail closed（target-inspection-failed）；migrationPreviewToken 覆盖全部占用名；commit 前逐文件 lstat+digest 复核（PLAN too-large 用流式摘要作期望版本）；additions 弃用 PR 的 wx+link()（网络盘 EPERM 风险）改 lstat 确认空闲+原子写+成功才 recordCommit；逐文件套 withCalendarLock；backup 名加 randomUUID 防同秒撞名。
// ★2026-10-05 批次 Z（PR#213 拆取）：基线按最终字节重钉。守卫语义不变：仍锁「index.js 一经改动即被本锁抓住」。
//   R79 = R78 + 2026-10-05 批次 Z（PR#213「Fix settings persistence, scoped drafts and runtime control feedback」后端拆取）：
//   ①Z1 新 lib/settings-safety.js 全文（readSettingsForSave 保存期严格读——损坏配置拒绝保存，绝不把默认写回真源，与启动期 config-io quarantine 分工；validateSettingsPatch 字段级校验（HH:MM/数组/整数域/枚举）；validateSettingsPaths 祖先 realpath 防 symlink 逃逸；migrateSettingsTree 所有权日志迁移器——dev/ino+sha256 回执 ⇒ 回滚只删自己拷的、重试安全、首扫+复扫 TOCTOU 拦截）。
//   ②Z2 saveConfig 事务体重放 _saveConfigChecked：仍走 R01 的 _configSaveChain 单一串行队列（不另设 PR 的 _settingsSaveQueue 第二套）；迁移失败回滚并回滚已拷文件、原子写失败回滚迁移（pendingCommit 日志成功才清理）、refresh 失败转 warning（持久化已成功不谎报）；#205 用户记忆迁移 mkdir 语义保留。
//   ③Z3 /config 路由字段级 400 all-or-nothing（error+fields 带字段名；#117/S1 路径闸语义由 validateSettingsPaths 接管且更强；injectExcludeSources 校验通过后仍 trim+去空）。
//   ④Z4 迁移过滤精确化：copyDir 逐文件 COPYFILE_EXCL + retained 回执；只滤普通文件 .lock/.lock.acquire/.tmp[-.N] 数字链（.tmp. 持久名与 .lock 目录不误伤）；user 级 level-0 白名单 MEMORY/CALENDAR/PENDING-USER-MEMORY.md + summaries/greetings 子目录；migrateSettingsTree 首扫+复扫按 entry types。
//   ⑤Z5 /note 迁移协调（迁移中 409 settings-migration-active + _settingsNoteFlights drain + per-notesPath 串行队列 _noteRouteQueues）+ 白板迁移屏障（ensurePlanBoardPre/ensurePlanBoardForAgentPre/writePlanSnapshot 的 migration-active/root-changed 门 + _settingsPlanFlights drain + memory_note 工具 plan 分支 projectDir 复验）+ /semantic-emit 损坏配置原样保留 + 原子写失败显式 500。
//   ⑥Z6 writePlanSnapshot 挂 _settingsPlanFlights，#164 CAS（expectedRevision + latest!==existing 冲突判据）原样保留不回退。
// ★2026-10-05 上下文节省修复（调查 3 · 注入节奏未生效）：基线按最终字节重钉。守卫语义不变：仍锁「index.js 一经改动即被本锁抓住」。
//   R80 = R79 + 2026-10-05 分级注入收口（renderMemoryDynamic 的 4 个返回路径共用一份「本轮是否获授完整版」判据）：
//   ①旧实现的两个下游兜底返回点恒给 snap（完整版）：日志指纹未变时整段节流被跳过 ⇒ 直接落到函数末尾返回全文，
//     即「每轮都灌 4000+ 字完整版」。诊断日志里「精简版 3545 / 完整版 35」是假账——那条 diag 打在真实返回之前，
//     且 fullEverySlims 门槛命中 0 次（_slimCount 只在极少走的节流分支里自增）。
//   ②新增函数级 tieredFullGranted（获授标志）与 countTieredSlim()（精简计数助手，两个返回路径共用）。
//   ③降级条件（R80 当时）= gap>0 && snap && tieredNewTurn && !tieredFullGranted && slimText —— 只有「新 turn 且未获授」才给精简版；
//     同 turn 内的后续注入保持完整版（文本逐字节相同，宿主 project() 去重，不额外投递；降级会破坏 context-observer 的 prompt 不变契约）。
//   ④首次注入（st._snapFp===undefined）与 gap=0 / snapshotTieredInject=false 三条既有语义原样保留，均给完整版。
//   ⑤收口修正（同日复核）：降级条件曾收窄为「新 turn 且未获授」—— 该收窄已被 R81 推翻（见下），此处保留历史记录。
//     破坏 context-observer 的 prompt 逐字节不变契约；同时恢复两个下游分支的完整版语义：
//     首次注入、内容已变且间距已满足、暂缓放行三个分支均给完整版（它们的语义本就是「该给的时候给足」），
//     仅「新 turn 且未获授」时才降级为精简版。
//   ★R81 = R80 + 2026-10-05 二次修复（第一轮修复无效，真根因在指纹正则）：
//   ①真根因：日志段指纹前瞻 (?=\n\[|...) 里的「换行+左方括号」会命中日志**正文**中以 [YYYY-MM-DD] 开头的行
//     ⇒ 惰性 [\s\S]*? 立刻收尾。实测匹配结果就是 [最近 1 天工作日志(尾部)] 共 **16 字符**，
//     而该段真实长约 **769 字符**（覆盖仅 2%）⇒ 标题行是常量 ⇒ logFp 恒等 ⇒ 不等判据永假
//     ⇒ 节流整段被跳过 ⇒ 每轮都落到函数尾返回完整版。修法：前瞻加 (?!\d{4}-) 排除日期行，
//     并把该逻辑收敛为单一助手 snapshotLogFpPre（原两处各自内联，改了一处会留半修）。
//   ②第二层：尾部守卫原要求 tieredNewTurn（仅新 turn 首次降级），于是同 turn 内每个 step 都返回完整版。
//     实测基线（本会话真实投递 131 次）：完整版 118 / 精简版 13，累计投递 2,431,806 字节。
//     现改为「本轮未获授完整版即降级」；唯一例外是快照与上次注入逐字节相同（返回全文交宿主 project() 去重）。
//     修复后同一回放：完整版 18 / 精简版 114，累计 370,857 字节 ⇒ **降 85%**。
//   ③同一步内重复调用的**逐字节一致性**（context-observer / m53 契约）：尾部例外分支条件是"快照与此前已注入的那份相同"，
//     与是否新 turn 无关。写成「新 turn 且快照相同」会让同一步第二次调用返回精简版 ⇒ prompt 在同一步内变化 ⇒ 两套件红。
//   ⑤计量盲区一并修掉：原 diag 打在**所有 return 之前**，「日志显示精简版」≠ 真返回精简版。现改为在每个真实返回点就近打点（共 7 处）。
//   ④判据纪律：上一轮用**合成夹具**验证，日志正文是普通行 ⇒ 漏掉真根因（假绿）。
//     本轮改为「含日期行的真实结构夹具」，并对旧正则做**变异反向验证**（旧正则下 T1-d/T4/T4-b 三红，还原复绿）。
// ★2026-10-06 批次 V2-1 重钉（R82 → R83）：lib/index.js 有意演进 —— 路径安全统一修（AUDIT §3.0 铁律 2 / §3.4，五项同根）：
//   ①**落 lib/file-boundary.js 为路径边界判据的单一来源**（canonPath / pathKey / withinRoot / fileWithinRoots，
//     判据=物理归一 + path.relative 四联；后三者逐字承接 PR#230 的 fileWithinRoots 语义，含 allowMissing 与悬空链接拒）；
//   ②_canonPath / _pathKey 由「自带函数体」改为**委托**该模块（消除全仓最后一份重复 realpath 判据），调用点与行为逐字不变；
//   ③#228：isUnderMemoryTree 由纯词法 resolve+startsWith 改双侧物理归一，并新增 memoryTreePathOf 返回**被校验过的物理路径**——
//     /file 路由改为「判定与读取同一物理路径」（原先「校验词法路径、按原路径读盘」⇒ 树内 junction 越界读 200）；
//     handoffPanelData.fileQ 与 skinAbsPathOfPre 两个同族面一并接线；
//   ④#236：m4-corpus.canonicalScopeGuard 的 real.startsWith(declaredRoot) 改组件级 withinRoot（相邻同前缀目录不再漏检）；
//   ⑤#233：settings-safety.validateSettingsPaths 删去 realpath 之前的未归一词法 inside 闸，位置判定全部走 canonicalDirectory（与 migrateSettingsTree 同函数）；
//   ⑥#222：_saveConfigChecked 的迁移判据由展开后**字符串**比较改物理同根（rootChanged 单一判据，两处使用），物理同根跳过迁移照常原子写；
//   ⑦#229：皮肤名正则首字符限 [A-Za-z0-9_] 且显式拒纯点，另加**两处**落点物理归属校验（请求级 + 每文件写盘前）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-06 批次 C-1 重钉（R81 → R82）：lib/index.js 有意演进 —— C-1b（PR#237 后端拆取，AUDIT §3.6）：
//   ①_canonPath 由「realpath(自身) → realpath(父目录)+basename → resolve」改为**循环向上找最近存在祖先 + 完整缺失后缀**
//     （DeepCode 自定义多层新目录在 mkdir 前也必须保持同一物理路径；旧实现只回拼一层 basename）；
//   ②新增 _pathKey（= _canonPath + win32 小写化），把原先 5 处各写一份的「去尾斜杠 + toLowerCase」判据收敛为单一 helper
//     （_verifyWorkbench 登记比较 / _pruneStaleWorkbenchWorkspaces / 第①项 cwd 比较 / resolveWorkspaceIdForSession / 补登记查重）；
//   ③_workbenchCwd 的 rel 越界判据由**前缀匹配**改为**组件级**（rel === '..' 或 '..' + path.sep 开头），
//     消除「同级的 `..foo` 目录被误判越界」；同批 C-1a 另接 python-setup verifyArtifact（不改本文件）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-06 批次 B-1 重钉（R80 → R81）：lib/index.js 有意演进 —— 落地 #218 跨进程配置事务
// ★2026-10-06 批次 B-1 重钉（R80 → R81）：lib/index.js 有意演进 —— 落地 #218 跨进程配置事务
//   （新增 lib/config-lock.js；loadConfigSync/loadConfig/saveConfig 三入口进锁 + _configReadOnly 抑制
//   启动期两处裸写 + ★容量迁移两处写点纳入同一事务并锁内新鲜读合并 + loadConfigSync 拆为薄壳/_loadConfigSyncLocked）
//   与 #225（compactAnchoredLayer 快照 CAS + 冲突重读重算重试 + 归档改走 store 串行队列）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-06 批次 A-1 重钉（R79 → R80）：lib/index.js 有意演进 —— A-1a/A-1b（hub-io save 失败可见化 + procedure-store 六处落盘结果传播）、A-1c（rollbackBoth 四修）、A-1d（team-attribution 解包按 ok 门控）、A-1e（#234 导出适用项目改用调用会话项目）、A-1f（defineTool items 透传 + armAutoContinue 子代理守卫）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-06 批次 INJ-1 重钉（R83 → R84）：lib/index.js 有意演进 —— 注入分级三修（DESIGN-20261006-INJECTION-ASYMMETRY-FIX §B.4）：
//   ①S1：`renderMemoryDynamic` 的「本面与此前已注入的那份逐字节相同」分支**不再作为返回完整版的判据**（该判据假设
//     「本面不变 ⇒ 宿主 project() 会抑制本次投递」，而宿主去重粒度是**全部 context 面拼接后的整串**，唤回面一变即失效）；
//     该分支改为与其它未获授路径一致：先计一次精简投递再返回精简版，「本面未变」事实仅保留用于 diag 留痕。
//   ②S2：`DEFAULT_CONFIG.fullEverySlims` 3 → 10；计数口径由「`_slimStep` 每满 `slimEveryRounds` 步折算一次」改为
//     **每次实际返回精简版即 +1**（`_slimCount` = 精简版投递次数；`_slimStep` 降级为纯诊断计数，不参与门控）。
//   ③S3：该 `text()` 回调所有 return 路径收口 —— 返完整版的分支一律不计数，返精简版的分支一律计数；
//     末尾兜底新增「未获授且本可给精简版 ⇒ 给精简版」护栏，杜绝退回「每轮灌全文」。
//   判据守恒：路由数 71 不变、依赖面 {} 不变。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-06 批次 INJ-2 重钉（R84 → R85）：lib/index.js 有意演进 —— 完整版门槛出厂默认的**一次性迁移**
//   （本批新增，与 2026-09-18 的容量默认迁移同型同根因）：
//   ①常量区三联：`DEFAULT_FULL_EVERY_SLIMS = 10`（唯一真源）/ `DEFAULT_FULL_EVERY_SLIMS_PREV = 3`（迁移判据）
//     / `FULL_EVERY_SLIM_DEFAULTS_VERSION = 1`（只升一次的档位守门）；`DEFAULT_CONFIG.fullEverySlims`
//     改引常量，并新增同风格的版本号键 `fullEverySlimsDefaultsVersion`。
//   ②新增方法 `upgradeFullEverySlimsDefaultPre(rawCfg)`：仅在配置里**恰好**还是上一版默认(3)时才抬到 10
//     （用户自设值如 5/20 一律不动），异常一律吞掉（fail-soft）。
//   ③接线：`_loadConfigSyncLocked` 与 `_loadConfigLocked` **两条加载路径**都把该迁移并入既有 bumped 数组，
//     并**同样传磁盘原文 `parsed`** —— 合并结果里版本号恒等于当前值，拿它当守卫会结构性恒真。
//   回归守卫 = 新增套件 smoke-test-inj2-full-every-slims-migrate（13 条，含正/负/陷阱回归/幂等/fail-soft 与真磁盘副作用）。
//   判据守恒：路由数 71 不变、依赖面 {} 不变、既有 capacityDefaultsVersion 键与两条容量迁移调用点均未动。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
// ★2026-10-08 批次 A1 重钉（R85 → R86）：lib/index.js **有意演进** —— A1 三项修复：
//   ①#248 C01：applyNoteStatusPre 的快照 digest 入 CAS（writeFull 传 expectedDigest），
//     compactLegacyLayer 改读磁盘快照 + 回写带 CAS、冲突转结构化拒绝（conflict-retry-exhausted）；
//   ②#249 C02：新增 lib/memory-mutation-transaction.js，生产写通道统一 admission
//     （迁移窗口内新写 409 SETTINGS_MIGRATION_ACTIVE；已受理的写照常完成由既有 drain 拷入新根）；
//   ③#251 RL-01：apply 的资源所有权前移（disposeSurfaces 幂等 + sources effect 提前登记 + 异常回滚），
//     hub feed/boot 计时器改挂 surfaces disposer 栈，dispose 后不再有迟到心跳写盘。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 4C9E0A6B2C750A84 由**本套件自身的剥离表达式**复算得出。）
// ★2026-10-08 批次 L-A 重钉（R86 → R87）：lib/index.js **有意演进** —— L-A 车道六项 + 一处跨车道接线：
//   ①#253 RL-03：SessionRuntimeStore.dispose/disposeAll 收口 Context Host per-runtime 态
//     （`contextHost.disposeRuntime` 此前**全仓零调用方** ⇒ pathsByKey 陈旧快照 + sink 侧会话态不回收），
//     并在 apply 的 host 装配段把 `runtimes._contextHost` 与既有两处**成对回填**；
//   ②#257 SEC-01：敏感段策略收敛为 lib/injection-policy.js 单一来源（同文件内联版删除），
//     Tier-0 常驻目录的来源正文与命中投影**双双过过滤**（旧实现两处都绕开 ⇒ 密钥进 prompt）；
//   ③#258 SEC-02：新增 lib/team-policy.js 并接线（配置写门 / 白板 / 日历 / 四个写盘原语 / 发送出口），
//     `_assertTeamActionPre` 调用点 0 → 9；HTTP 侧补 statusCode 映射（403 而非 500）；
//   ④#260 OBS-01：轮转检查移入写队列、每次按「已落字节+本行」判定 + 单行 8192B 上限
//     （旧实现首次轮转成功即永久跳过）；
//   ⑤#264 OCR-02：python-setup 加 isLive 准入（exclusive 包装 + uninstall），index.js 注入 `!engine._disposed`；
//   ⑥#269：健康探测挂 child/stdin/stdout/stderr 四处 error 监听、轮询首查即结束并回填 error 码，
//     新增 `_healthProbeSpawn` 接缝（**默认实参即产线 cpSpawn**，无「测试模式」分支）；
//   ⑦跨车道接线（L-B #250）：`rehydrateProcedureScopes` 改调 `io.load({ pendingSnapshot, authoritativeIds })`，
//     删掉本文件内手写的「磁盘∪内存」并集（同一语义两份实现）。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（均为**代数性**改动，未新增/删除路由）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 686CF32DEA5B0521 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 R2 重钉（R88 → R89）：lib/index.js **有意演进** —— C 类 #254 MAINT-01（用户裁定方案 B'「缩进续行」）：
//   ①parseCalendar 增加**缩进续行**识别（多行备注不再在解析阶段丢行）；②renderCalendar 对含 \n 的 note 按缩进续行输出；
//   ③孪生路径 lib/migrate-pack.js 的 calendarMergePre 同步（同一条缺陷的第二个出口：旧实现把 note 拼回单行）。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 1BBD701335E01BCA 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写；
//     同口径复算 HEAD(5245e4a 侧) = 70C221D02149DF15 ⇒ 旧锁当时自洽，本次属有意演进。）
// ★2026-10-08 R3 重钉（R89 → R90）：lib/index.js **有意演进** —— P1 #281 孤立代理（会话级不可自救）：
//   truncateHead / truncateLinesBounded / truncateTail 此前按 **UTF-16 code unit** 切串，切点落在代理对
//   中间时产出**孤立代理**（实测 truncateHead('abc'+U+1F4D6+'def', 4) ⇒ 末位 code unit = U+D83D）⇒ 随注入
//   快照进 prompt ⇒ API 400 INVALID_REQUEST ⇒ 该会话每轮都失败且无法自救（注入每轮发生，新开会话复发）。
//   现三处切点仅在「恰落在对中间」时挪动 1 位（head 左移 / tail 右移），其余情形输出**逐字节不变**
//   （由专项套件 tests/smoke/smoke-test-issue281-surrogate-truncate.mjs 断言全等，含负路径变异必红）。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 3EAC76EE1B072D25 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写；
//     专项套件以自身表达式独立复算同值，两处口径一致。）
// ★2026-10-08 L-A2 重钉（R91 → R92）：lib/index.js **有意演进** —— #259 SEC-03 迁移导出的物理边界：
//   `migrateExport` 打包时**跟随 symlink**，把记忆根之外的文件内容打进导出包（实测复现：
//   根内 `outside.md` → 根外机密，旧实现下 `pack.files` 出现 `outside.md` 且带根外正文）。
//   修法：打包边界改用 lib/file-boundary.js 的 `fileWithinRoots`（组件级物理边界，**本仓判据单一来源**），
//   并**读被校验过的物理路径**；目录侧 `allowMissing:false`、文件侧 `strict:true`，越界条目拒绝并计入 `skipped`
//   （不静默丢）。用户级 `CALENDAR.md` 同样收在用户根的物理边界内。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 2757E6FC00782277 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 L-E 重钉（R92 → R93）：lib/index.js **有意演进** —— #261（OBS-02）定时固化/维护的失败可观测性：
//   旧实现「**开始就写当日 Done 标记** + `catch(() => {})` 空吞」⇒ 一次失败即占住当日名额：
//   用户既看不到失败（无诊断回执），也没有任何补救机会（当日 tick 恒被 Done 挡住；tickTime 每 15s 一次）。
//   修法：改为「**成功才写 Done**」，新增模块级有界重试台账（上限 3 次、最小间隔 60s），
//   失败写类型化诊断回执（只留 `type=`/`code=`，不放 message/stack/路径），并新增只读投影
//   `debugInfo().associativeMemory.schedule`（计数/时间戳/安全错误码，最小投影纪律）。
//   ★间隔为何必需：触发窗口 `hhmm === 计划时刻` **只有 1 分钟宽**；若只限次数不限间隔，
//     3 次额度会在 ~45s 内烧光（tick 15s）⇒ 一次瞬时故障丢掉整天。故重试跨出该分钟继续，并强制 ≥60s。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅调度段与投影追加）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   ★同日 L-E 追加（R93 内二次重钉，非新 R）：R93 首落后又并入 **autoSummary 第三实例**
//     （同型调度根因：标记先写 + 被调方空 `catch` ⇒ 失败无回执、当日不再跑；且相比固化/维护
//     **零人工工具入口**，故更彻底），投影相应扩出 `schedule.autoSummary` ⇒ 锁值按最终字节更新。
//   （重钉值 6BAF2F63C7517E17 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写；
//     另以独立探针同表达式复算同值，两处口径一致。）
// ★2026-10-08 L-A3 重钉（R93 → R94）：lib/index.js **有意演进** —— 批 A-1 后端接续判据两条：
//   ①#285（前后端资格判据不同源）：硬信号可 arm，但前端确认卡按普通比例门过滤 ⇒ 已 armed 却无入口。
//     本道只做**后端协议透出**：`st.armed` 补 `hard` / `hardReason` / `hardAt`（原因取自既有信号
//     `state.waterLevelHardTrigger`，并**同时落到 runtime 快照** `rt.waterLevelHardTrigger` —— 因为 arm 的
//     两条调用路径都从 runtime 读整份快照，而 state 是全局单值、跨会话可能被覆盖），
//     `autoContinueState` 的 armed 投影一并带出。非硬信号路径 `hard=false` ⇒ 前端仍走原比例门（行为不变）。
//   ②#286（忙闲判据用跨会话 30s 全局活动窗）：`awaitIdle` 原读 `_globalLastActiveAt`（任意会话活动即刷新）
//     ⇒ 静默 35s 的长工具被误判空闲、源回合被 cancel；且**其它会话的活动反而挡住本会话**。
//     现改读宿主**按会话**权威状态 `ctx.agents.get(sid).status`（`AgentStatus = 'idle' | 'running'`，
//     见 @deepseek-ai/dsh-agent runtime-types.d.ts:90/147；与 restoreLastAgent 同一 `_agentSvc` 调用形态），
//     取不到/非已知值 ⇒ unknown ⇒ **继续等待**（保守侧），保留 5 次×20s 有界封顶。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 2070A07D0424D4B4 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 L-A4 重钉（R94 → R95）：lib/index.js **有意演进** —— 批 B #291 转写包文件名冲突：
//   旧命名 `prev-session-` + `sid.slice(0,8)` + 秒级 HHMMSS + `.md` ⇒ 同工作区、同秒、前 8 字符相同的
//   两个来源落到**同一路径**，后写**静默覆盖**前一份；先返回的 transcriptPath 仍指向该路径 ⇒
//   新会话按第 3 层读到时读到的是**别的来源**的任务。
//   收口：① 身份改 `sha256(sid)` 前 16 位 hex（64 bit，生日界远超实机会话量级，且不暴露原始 id）；
//   ② 并入 `contSeq`（同源多次生成可区分 —— 为此把 `allocContSeq` 提前到 outPath 计算**之前**）；
//   ③ stamp 由秒级 HHMMSS 改为 `replace(/[-:.TZ]/g,'')`（含日期 + 毫秒）；
//   ④ 写入改 `{ encoding:'utf8', flag:'wx' }`（已存在即拒绝而非覆盖），EEXIST 明确 diag 不静默。
//   命名三段均为 [\w-] ⇒ 仍匹配既有 lister 正则 `/^prev-session-[\w-]+\.md$/`（:4266），无需改正则。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 2B0EBDD4B0B79166 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 L-A5 重钉（R95 → R96）：lib/index.js **有意演进** —— #302 长用户请求跨接续保全：
//   缺陷：单条用户消息 > PER_MSG(2000) 被 slimTranscriptPre 截断，且第 2 层近期线程用的是**同一份已截断**的
//   msgs（`m.text.slice(0,700)`）⇒ 目标位于 2,000 之后的请求在**所有层**都拿不到，却报告接续成功。
//   收口（按已批准契约 docs/internal/DESIGN-20261008-CONTINUE-USER-REQUEST-PRESERVATION.md）：
//   ① 新增 handoffDir/prev-req-<sha256(sid)16hex>-<stamp17>-s<contSeq>.md（与 #291 转写**同族**：
//      复用同一次已预留 contSeq、同一份 stamp、同一 sha256 身份段）；**不用** prev-session- 前缀
//      ⇒ 不落进 /^prev-session-[\w-]+\.md$/，不挤占 8 篇转写配额、不污染账本/白板血缘；
//   ② **仅当**存在 role==='user' && text.length > PER_MSG 的消息才写（短请求零影响、carry 逐字节不变）；
//   ③ 写入 `{flag:'wx'}` 拒绝覆盖；上限 512 KB（保留最新、从旧到新省略并如实标注条数与字符数）；
//   ④ **写失败必须中止本次接续**：与转写写失败同一套 catch 语义（同一份 rollback + 高水位不回退），
//      并用既有 `stateError()` 工厂（lib/continuation-state.js:13）标记 statePersistence 以穿透两处 fail-soft catch。
//      顺序安全性：hostAutoContinue 先 `await buildContinueCarry`(:5396)、后才 `sc.cancel`(:5415)。
//   ⑤ 读取路径入**永不截断**的 navParts（assembleCarryPre 契约），紧跟转写路径一行。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 DE327ACEBA2D8C58 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 L-A6 重钉（R96 → R97）：lib/index.js **有意演进** —— 批 D #290 模型继承失败静默降级：
//   旧实现 `try { await sc.selectModel(...) } catch (eM) { diag(...) }` 只 diag（异常被吞），
//   且 `st.lastOk.model` / 返回体**无条件复制请求值** d.model ⇒ 实测「delivered=宿主默认，reported=源模型」、
//   error 空、completed=true（用户以为模型沿用了，实际没有，且无任何可观测迹象）。
//   用户裁定（2026-10-08）：**允许降级，但必须如实标注**（依据：停旧回合 sc.cancel :5415 先于模型继承
//   :5492 ⇒「继承失败即拒绝投递」会把用户晾在「旧回合已停、新会话未投递」的半路状态）。
//   收口：① 失败留痕 modelDegraded/modelDegradeReason（取 code 优先）；② 回执改报**已确认的实际模型**
//      （复用既有范式 agentForSessionId → sessionEventsOf → findSessionModelPre 真读回会话日志），
//      读不回来 ⇒ model:'' + modelConfirmed:false（**不用请求值冒充**）；③ 保留 modelRequested 供前端说明原请求。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 3129DD367094B658 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 L-A9 重钉（R98 → R99）：lib/index.js **有意演进** —— 「如实标注」全覆盖（补批 D 可见性缺口）：
//   缺口：批 D 只在 `selectModel` **抛错**时留痕；而条件是「三与」`d.provider && d.model && typeof sc.selectModel`，
//   不成立时整段被跳过 ⇒ `modelDegraded` 不设、`modelRequested` 空串 ⇒ 前端两条标注分支都不触发 ⇒
//   用户看到「✓ 已自动接续」却不知道模型没沿用（L-A8 负路径实测挖出）。
//   收口：把「继承**未能进行**」也按降级如实标注，原因码分开 —— `source-model-unknown`（源会话无模型信息，
//     属合法情形，只标注不拒绝）/ `selectModel-unavailable`（宿主老版本无 selectModel，论证：对用户的客观
//     结果同样是跑在宿主默认模型上，故**也算降级**）；返回体补 `modelRequested`（批 D 只放进了 lastOk）。
//   ★纯补可见性：不触碰任何判定/开关/流程（是否调用 selectModel、是否建会话、是否投递全部原样）。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由，仅函数体语义修正）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 3B746E839FC79413 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-10-08 #304/#305 重钉（R93 → R94）：lib/index.js **有意演进**（并发一致性家族修复）：
//   · #304：maintain 的「读源 → 双摘要校验 → 删除」整段进入**跨进程物理路径文档锁**
//     （新增 _withDocumentLockPre 助手；与 MemoryDocumentStore 的写事务锁同名同路径 `file + '.lock'` ⇒ 追加插不进该窗口）；
//   · #305：新增 mutation flight 的登记/有界 drain（迁移前等待**普通写通道**落盘），
//     并在提交边界复核持久配置根未变（变了 ⇒ 409 SETTINGS_ROOT_CHANGED，不再静默成功落旧根）。
//   判据守恒：路由数不变、依赖面不变（未新增/删除路由）；E3 仍锁「归一化 LF 后 sha256 前 16 位大写」这一基线常量，
//   仅按**本套件自身表达式**复算后的新字节值重钉（2026-10-01 裁定：判据随有意演进上移，不回滚成果）。
//   （重钉值 93178A3940DE9796 由本文件第 23 行 IX 的 sha256 前 16 位大写复算得出；IX 实测 966,870 字符。）
// ★2026-10-12 判据重钉（#335 第二批，判据过期非缺陷）：本轮又**有意改动 lib/index.js 三处** ——
//   ① procedure-store.js 新增 update() 原语（仅内容字段可改，身份/生命周期字段拒绝）；
//   ② 宿主 memory_procedure 工具接 action=update（enum + procedureId 参数 + update 分支 + 两个 id 解析助手）；
//   ③ 尾部铭文（snapshotInscription）补 action=update/activate 提示（服务端/客户端镜像逐字一致）。
//   判据意图不变（宿主哈希不得无痕漂移），以本套件自身剥离表达式复算后重钉
//   FE0DB6F7A53DD185 → **6D2FF5503FD177DA**（982318 字符）。
// ★2026-10-12 判据重钉（#335，判据过期非缺陷）：本批有意改动 lib/index.js 一处 ——
//   DEFAULT_CONFIG 新增两键（settingsEntryInDsSettings / settingsEntryInPluginsPage，均默认 true），
//   供「设置入口是否暴露在 DSH 设置页 / 插件页」开关使用（用户裁定「都放 + 可关」）。
//   写入侧自动放行（POST /config 白名单 = Object.keys(DEFAULT_CONFIG)），故无路由/依赖面变化（E4 路由数 71 不变）。
//   判据意图不变（宿主哈希不得无痕漂移），按 2026-10-01 裁定以本套件自身剥离表达式复算后重钉
//   EB27EB035A20E385 → **FE0DB6F7A53DD185**（977,082 字符）。
// ★2026-10-10 判据重钉（#330，判据过期非缺陷）：本批有意改动 lib/index.js 四处 ——
//   ① resolveAgent 错误码带出（`resolveError`）；② 同意门覆盖 host-conflict（writer-held）；
//   ③ workbench.json 写入宿主身份；④ 心跳改记全部实例。判据意图不变，按 2026-10-01 裁定以
//   **本套件自身表达式**复算后重钉 93178A3940DE9796 → 47701D38BD436B02 → **DF95A88C2D6F749C**。
// ★2026-10-09 判据重钉（round-2，判据过期非缺陷）：本批有意改动 lib/index.js 两处 ——
//   · #319 归档发布段接入 `_withDocumentLockPre`（多一层缩进 + 注释）；
//   · #320 迁移 drain 未收敛改 fail-closed（抛 SETTINGS_MIGRATION_PENDING_WRITES，不再只记 diag）。
//   二者都是「宿主有意演进」，E3 的**判据意图不变**（宿主哈希不得无痕漂移），按本仓 2026-10-01 裁定
//   「判据过期改判据、不回滚成果」重钉常量。重钉值由**本套件自身的剥离表达式**（第 23 行 IX 的
//   `replace(/\\r\\n/g,'\\n')` 后 sha256 前 16 位大写）复算得出，未手工拼装。
// 2026-10-14 R110: 吸收 PR#420 落盘后，宿主 lib/index.js **有意演进** —— 逐块移植社区修复进开发树；
//   并在其中补一个真实缺陷（createOnly 命中已存在文件时什么都不写，却清空 engine._jsConfigurationError ⇒
//   凭空抹掉真实配置错误；现改为未写时返回 __unchangedByCreateOnly、调用点据此才清），
//   同时把 ok 诊断行恢复为含 created=/emit=/policy=（对齐 #421 报障者引用的证据口径）。
//   判据意图不变（宿主哈希不得无痕漂移），按本仓 2026-10-01 裁定以**本套件自身表达式**复算后重钉：
//   DE3AFB3747F0F1BC → 3C375E3D8D9E34BD（1,019,370 字符，IX = lib/index.js 归一化 LF）。
// 2026-10-14 R109: reviewed scoped host fixes for #359-#419; full source-byte lock retained.
// PR420: reviewed calendar identity, recall selector/source projection and bounded interpreter preparation.
// 2026-10-15: four settings fixes change live store wiring and effective embedding configuration; retain the exact source lock.
// 2026-10-17 R111: A01–A24 修复批（23 条 issue / 11 批 / 前后端同批）。lib/index.js **有意演进** ——
//   新增的接线全在「既有函数体内补判据或补回执」，无新路由（E4 路由数守恒仍 = 73）：
//   #425 迁移导入祖先物理归属（copyDir 第3参 + 写入链两验 + userFiles 边界）、#431/#432 Tier-0 目录双闸、
//   #433 注入段字符记账、#434 白板卡 id 唯一性落盘闸、#435 repair 后语料缓存失效钩子、#437 vectors 就绪判定、
//   #440 蒸馏成功分支容量门、#441 reset 落盘失败 500、#442 外部源代次+消费面过滤（含 listAllPre）、
//   #423 团队 GET 读权、#426 activate 批准不变量与 hub 回执、#424 弃用后 SKILL.md 退休、
//   #422 Python 健康缓存过期发布。判据意图不变（宿主哈希不得无痕漂移），按 2026-10-01 裁定以
//   **本套件自身表达式**（第 23 行 IX 的 sha256 前 16 位大写）复算后重钉：
//   5CADFA670222D5F0 → DB20F1C83B625138（1,042,402 字符；改前 1,019,404 ⇒ 净 +22,998）。
//   ★2026-10-18 R114 重钉（DB20F1C83B625138 → 4BFB80682552BBB1，**等长**替换，文件仍 1,064,352 字符）：
//   本批为用户报「所有上下文注入都没用了」的归因修复，lib/index.js 改动共 3 处：
//     ① 节流分支 `return engine.renderReflectionRequest()`（空串）→ `return slimText + ...`：
//        三处，消除「节流帧整面为空 ⇒ 被宿主 .filter(text.length>0) 丢弃 ⇒ 零注入」。
//        顺序为等长改写（原 3 处 return 各有对应新 return，注释净增被等长替换抵消）。
//     ② 语义：节流仍生效（不调 markSlimEmitPre/countTieredSlim）⇒ fullEverySlims 口径不变。
//   判据意图不变（宿主 index.js 不得无痕漂移），本批属**有意演进**，按 2026-10-01 裁定
//   以本套件自身表达式复算重钉。取证：node --check OK / INDEX-IMPORT-OK / exports 38 守恒。
//   ★2026-10-18 R125 重钉（AA7F4B3C5E6ECDEA → ED4E086654ED922F）：修「真人说话但注入被覆盖」——
//     同 step 保真判据由「快照逐字节相等」改为「本 step 已授予过即保真」。
//     根因：宿主同一模型请求内多次调用 text() 且只投影最后一次；两次之间快照常微变
//     ⇒ 旧判据失配 ⇒ 落到节流分支返回精简版 ⇒ 覆盖掉刚授予的完整版。
//     生产实测 09:14:28 先「完整版（human:11636）」、0.1s 后「精简版被节流」；
//     会话转录核对：连续 6 条真人消息之前零注入。
//     判据意图不变，按本仓 2026-10-01 裁定复算重钉。
//   ★2026-10-18 R123 同批再重钉（CC76A49BE9CEDC1D → AA7F4B3C5E6ECDEA，净 +409 字符）：
//   修**日志描述**缺陷（不影响任何门控）：完整版授予分支里 `_lastFullStepSeq = stepSeqNow` 先于
//   diag 执行，而 diag 又从该字段读回算差值 ⇒ 恒减出 0。实测生产日志全是
//   「距上次完整版 0 个模型请求 / 门槛 10」，即使真实间隔是 10 轮 —— 直接误导排障（本轮排查踩过）。
//   修法：覆写前先算 _gapSinceFull，diag 改读它。真执行验证：现输出 1 / 10 / 10（间隔真实）。
//   判据意图不变，按本仓 2026-10-01 裁定复算重钉。
//   ★2026-10-18 R122 重钉（08D649F6FD37BF78 → CC76A49BE9CEDC1D，文件 1,065,520 → 1,058,802 字符，净 −6,718）：
//   用户报「上下文注入功能失效」，取证后**根因在宿主 0.2.1 API 换代**：
//     决策段两处 step 键解析写成 `Array.isArray(a.session.events) ? a.session.events : null`，
//     而宿主 0.2.1 的 Session 已无 `.events` 成员（只有 `snapshotEvents()`）⇒ evs 恒 null
//     ⇒ 取不到 step 号 ⇒ stepKeyTop 恒空串 ⇒ `_stepSeq` 永不推进（实测 undefined）
//     ⇒ 完整版间隔判定退化，节奏失控。
//   修法：两处读者改为「`.events` 优先，其次 `snapshotEvents()`」，与模块级 sessionEventsOf 同口径。
//   验收（真执行生产代码段，非静态断言）：修复前 _stepSeq=undefined、25 个模型请求全给完整版；
//     修复后 _stepSeq=25、完整版精确落在第 1/11/21 个（间隔恰 10）。变异验证：还原旧代码 ⇒ 必红。
//   判据意图不变（宿主 index.js 不得无痕漂移），属**有意演进**，按本仓 2026-10-01 裁定复算重钉。
//   ★归因：HEAD 版本用本套件自身表达式复算 = 08D649F6FD37BF78（与旧锁逐字节相等），
//     证明本次漂移 100% 来自本批修改，无历史漂移混入。
//   配套：lib/client.js 同批改文案 ⇒ iter5-skin / settings-archive-interval 两锁同步重钉。
//   ★2026-10-18 R116 重钉（4BFB80682552BBB1 → 08D649F6FD37BF78，文件 1,064,352 → 1,065,520 字符，净 +1,168）：
//   修「人说话不给完整版」—— 未授予时不得登记授予去重键。改动点：
//     · index.js 16939-16950：`if (firstOfTurn) _humanFullKey = turnKey`（原 16934）
//       改为 `if (firstOfTurn) _tieredSeenTurnKey = turnKey`，并附完整归因注释块。
//     根因：宿主固定序 turn/start → step/start(首帧渲染) → user/message ⇒ 首帧 isHuman=false
//       不授予（正确），但旧代码仍写 _humanFullKey ⇒ 真人消息落地时 _upgradeFromFallback=true
//       ⇒ firstOfTurn=false ⇒ 授予被吞。实测复现：帧1=FULL 帧2=SLIM(被吞) 帧3=SLIM。
//   判据意图不变（宿主 index.js 不得无痕漂移），属**有意演进**，按 2026-10-01 裁定复算重钉。
//   配套：smoke-test-inj3-same-turn-dedup T1 期望 FSS → FFS（同批，含归因）。
// ★2026-10-19 重钉（D9362D96… → 2EE473FB…）：本轮在 lib/index.js 的 memory_procedure 工具内新增
//   技能库**机械查重闸门**（proceduresNormalizePre / proceduresFindDuplicatePre / legitMergePre 放行判定 +
//   拒绝回执文案），属**行为代码新增**（非文案漂移）；判据意图不变（宿主 index.js 不得无痕漂移）。
//   ★归因（实测复算）：改前 HEAD 4a2ffd8 的 lib/index.js 按本套件自身归一（CRLF→LF）复算 = D9362D96…（与旧锁逐字节相等）；
//   本轮改后复算 = 2EE473FB… ⇒ 漂移全部来自本批新代码，无历史内容混入。
// ★2026-10-19 R124 重钉（CACF2298F6B24C75 → 2CB9C82142ACB217）：issue #451 代理压缩适配批，属**行为代码新增**——
//   ① lib/index.js 新增配置键 waterLevelProxyCompat（DEFAULT_CONFIG 155→156，白名单=Object.keys 自动放行）；
//   ② checkWaterLevel 的 tokenMeter 分支新增四闸兜底（探测代理插件 → 用 provider 真实 usage 换分子）；
//   ③ 新增 `_proxyCompatProbeNow` / `_proxyCompatView` 两个方法与 debugInfo 的 proxyCompaction 投影；
//   ④ state 暴露 waterLevelProxyCompat*，water record 加 meterViaProxy/estimatedTokens/realUsageTokens，
//      并**在 handoff-state 的两条投影里都透出**（重启后实测发现的半修：只写记录、两条投影都不读 ⇒ 面板看不到）；
//   ★归因（实测复算）：本批开工基线 HEAD 865a1af 的 lib/index.js 按本套件自身归一（CRLF→LF）= 1,099,940 字符 / CACF2298F6B24C75（与旧锁逐字节相等）；
//   本批改后 = 1,106,459 字符 / 55A407E3CFD09ED5（含上述投影补线 + debugInfo fail-soft）⇒ 漂移全部来自本批新代码，无历史内容混入。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★2026-10-24 R130 重钉（FAA74739CB711060 → 1C0ABE415ADB8467）：R0 唤回可用性修复，属行为代码新增——
//   ① 新增模块级常量 R0_SESSION_QUERY_FAIL_TTL_MS（10min 熔断 TTL）与 R0_SESSION_QUERY_RETRY_MS（60s 半开探活）；
//   ② searchSessionHistory 加「失败熔断 + 半开重试 + 超时哨兵（withTimeout 6000ms，超时≠未命中）」；
//   ③ recall 的跨工作区扫描改为复用 refresh() 的 _wsCache（5min TTL），不再每次全盘重扫；
//   ④ recall 尾部新增 [通道状态] 说明段（熔断期内告诉模型「不含会话转录」）。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与旧锁逐字节相等，证明改前无历史漂移）；改后 = 1,129,700 字符 / 1C0ABE415ADB8467，净 +5,037 字符
//     ⇒ 漂移 100% 来自本批新代码，无历史内容混入。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-r0-recall-availability.mjs（27 PASS，含熔断/半开/超时/缓存四组真行为 + 变异负路径）。
// ★2026-10-24 R131 重钉（1C0ABE415ADB8467 → 2A63E9EAC2396163）：P0-2/P0-3 输出体积与条数治理，属行为代码新增——
//   ① 新增常量 R0_RECALL_MAX_LIMIT = 50（条数硬上限）、R0_RECALL_MAX_OUTPUT_CHARS = 60000（输出字符硬上限）；
//   ② recall() 入口统一夹紧 limit（收敛为唯一一处，下游三处 slice 拿到的已是合法值）+ 夹紧时如实写 [参数] 说明；
//   ③ 输出超 60k 时截断并附 [输出已截断] + 拿全指引（不静默）；
//   ④ HTTP /recall 路由不再硬编码 format=full，改为尊重 body.format（默认仍 full，因 result+hits 双通道契约依赖它）。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与原始锁逐字节相等，证明改前无历史漂移）；本轮累计改后 = 1,132,369 字符 / 2A63E9EAC2396163，净 +7,706 字符
//     （其中 R131 增量 = +3,706，前次 R130 已锁 +5,037）⇒ 漂移 100% 来自本批新代码，无历史内容混入。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★2026-10-24 R132 重钉（2A63E9EAC2396163 → 60271F140669C859）：**v4 批次 0.5 截断方向修正**，属行为代码新增——
//   ① 新增模块级 helper `truncatePlanByPriority`（按节优先级截白板）+ 正则 `PLAN_SECTION_PRIORITY_RE`；
//   ② 新增静态 import `weightedTrimHandoffLedgerPre` from handoff-anchor.js（原仅 buildContinueCarry 动态 import）；
//   ③ `part()` 新增第 7 参 `direction`（默认 head = 旧行为逐字节不变），user-memory / project-notes 传 tail；
//   ④ PLAN / 账本两段从位置截断改为按节优先级 / 按段权重截断；两处调用点均带 fail-closed 回落。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与原始锁逐字节相等）；本轮累计改后 = 1,136,455 字符 / 60271F140669C859，净 +11,792
//     （R132 增量 +4,086；前次 R131 +3,706、R130 +5,037 已分别锁定）⇒ 漂移 100% 来自本批新代码。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-b05-truncation-direction.mjs（26 PASS，4 组真执行 + 3 条变异负路径）；
//   smoke-test-handoff / a13-inject-seg-chars 的抽取沙箱同步注入 truncateTail / truncatePlanByPriority / handoff-anchor。
// ★2026-10-24 R133 重钉（60271F140669C859 → DDB8C4B8D4075A92）：**v4 批次 A 数据层**，属行为代码新增——
//   ① 新增三个独立模块 lib/event-store.js（五动作+原子写+idemKey 去重）、lib/event-render.js（T0/T1/T2 三档）、
//      lib/event-plan.js（未归档四段账本扫描+分页+候选分组）；
//   ② index.js 新增静态 import 三项 + 模块级 helper readStoreForInjectPre；
//   ③ 新增方法 refreshEventStatePre()（事件层**唯一** IO 点，产出 eventCardsText/eventCatalogText/eventUnarchivedCount/eventActiveCount）；
//   ④ refresh() 尾部接线 await this.refreshEventStatePre(agent)（renderMemoryDynamic 体内保持零 IO，仍可被 47 套件抽取执行）；
//   ⑤ DEFAULT_CONFIG 新增 3 个事件面配置键（160 → 163），5 处文档同步。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与原始锁逐字节相等）；本轮累计改后 = 1,140,831 字符 / DDB8C4B8D4075A92，净 +16,168
//     （R133 增量 +4,376；R132 +4,086 / R131 +3,706 / R130 +5,037 已分别锁定）⇒ 漂移 100% 来自本批新代码。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 3 个套件（event-store 59 PASS / event-render-plan 56 PASS / batchA-wiring 26 PASS，全部真 import→真调用）。
// ★2026-10-24 R134 重钉（DDB8C4B8D4075A92 → 2FB5F3E505D32EBD）：**v4 批次 B 工具层**，属行为代码新增——
//   ① 注册 `memory_event` 工具（19→20），action 五值枚举；checkpoint 只声明 type: object
//      （defineTool 只透传 type/description/enum/items/required，嵌套 properties 会被静默丢弃）；
//   ② 把 eventStorePre / V4_EVENT_STORE_FILENAME / path / engine 作为闭包依赖使用；
//   ③ 每次写成功后调 refreshEventStatePre 立刻刷新注入面缓存（不等 15s TTL）。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与原始锁逐字节相等）；本轮累计改后 = 1,147,291 字符 / 2FB5F3E505D32EBD，净 +22,628
//     （R134 增量 +6,460；R133 +4,376 / R132 +4,086 / R131 +3,706 / R130 +5,037 已分别锁定）⇒ 漂移 100% 来自本批新代码。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-v4-memory-event-tool.mjs（37 PASS，五动作真调用 + 负路径）。
//   工具计数锁 4 处已同步（smoke-test / m3b3 / context-observer / graph-mode / p23-wb-sidecar），5 处文档已同步。
// ★2026-10-24 R135 重钉（2FB5F3E505D32EBD → B0EA819709A3B861）：**v4 批次 C-3 注入面（两个新段）**，属行为代码新增——
//   ① 新增 `event-cards` 段（T2，priority=normal）：紧跟 handoff-ledger **之后、且独立于 handoff 分支**
//      —— 首版误放进 `handoffEnabled && (planText||latestHandoffText)` 块内，变异测试发现「无白板/账本时事件卡
//      不注入」的真缺陷，已移出并加结构性负路径断言；
//   ② 新增 `event-unarchived` 段（≤200，priority=low）：计数>0 才出现，无存量整段零字节；
//   ③ 两个新 locale 标题 `snapshotEventCardsTitle` / `snapshotEventUnarchivedTitle`；
//   ④ 两段**不进 PROMPT_SECTION_KEYS_PRE_V1**（前端文案表未同步，按用户裁定「前端到时重新测绘再动工」，留 F 批）。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e 的 lib/index.js = 1,124,663 字符 / FAA74739CB711060
//     （与原始锁逐字节相等）；本轮累计改后 = 1,149,244 字符 / B0EA819709A3B861，净 +24,581
//     （R135 增量 +1,953；R134 +6,460 / R133 +4,376 / R132 +4,086 / R131 +3,706 / R130 +5,037 已分别锁定）⇒ 漂移 100% 来自本批新代码。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-v4-c3-inject-segments.mjs（22 PASS，真抽取 renderMemoryDynamic 真执行；5 条变异必红）。
// ★2026-10-24 R135b 重钉（B0EA819709A3B861 → 09C941DFE7AFF8D0）：**批次 C-3 收尾修正**——
//   首版把两个新段标题放进 DEFAULT_PROMPT_LAYERS ⇒ 服务端 29 层 / 客户端 27 层，
//   smoke-test-g4-whiteboard 的 G4-6d（客户端逐键镜像硬锁）立刻红。
//   修正：两个标题改为**内联字面量**（不进镜像表），层数回到 27；并补一条回归守卫。
//   ★归因：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,149,049 字符 / 09C941DFE7AFF8D0，累计 +24,386（R135b −195，因去掉两个 layer 键）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★2026-10-24 R136 重钉（09C941DFE7AFF8D0 → A885B7348A3351CE）：**批次 C-1 一框三区**，属行为代码新增——
//   ① 新增 lib/injection-zones.js（纯函数：三区映射 + 通道区≤300 限额 + 合规区稳定性判据 + 分区账本）；
//   ② index.js 静态 import + 在**中和之后、envelope 之前**插入通道区限额（先中和再分区 —— 否则两本账差 6 字符）；
//   ③ `zoneReport` 挂进 state.envelopeMeta.zones（可审计，不进注入文本）；
//   ④ 两处 typeof fail-soft 兜底：renderMemoryDynamic 被 9 个 smoke 用 new Function 抽取执行，模块级 import 不可见。
//   ★归因（实测复算，本套件自身归一 CRLF→LF）：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,150,759 字符 / A885B7348A3351CE，累计 +26,096（R136 增量 +1,710）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-v4-c1-zones.mjs（57 PASS，真 import + 真抽取渲染；3 条变异必红）。
// ★2026-10-24 R137 重钉（A885B7348A3351CE → EF063FB840943700）：**批次 C-2 P2/P3 铭文改造**——
//   ① snapshotSlimMaintain：新增第 7 项 memory_event（建事件/加检查点），「六项」→「七项」；
//   ② snapshotSlimGuide：加「当前在做什么 → 先看事件卡片」入口，白板/账本语义改为四段式；
//   ③ **服务端 index.js 与客户端 client.js 同步改**（G4-6b/G4-6d 硬锁逐键逐字一致）。
//   ④ P1（snapshotInscription 整段重写）**未做**：文档未给新版正文，且会改变模型每轮行为 ⇒ 待用户裁定。
//   ★归因：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,150,871 字符 / EF063FB840943700，累计 +26,208（R137 增量 +112）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-v4-c2-inscription.mjs（23 PASS；回退 P2/P3 ⇒ 7 FAIL）。
// ★2026-10-24 R144 重钉（A87F85BE… → 0A8FA7CC…）：**F 批 event 档假承诺防线**——
//   ① 后端 kanbanBoardData 档位闸门由「是不是 graph」改为读 `_bm`，event 档回**专属**
//      `reason:'event-mode'`（此前复用 'legacy-mode' ⇒ 前端显示「白板未启用」，假承诺）；
//   ② 前端 3 处 reason 消费点加 event-mode 分支；三语新增 planEventMode 文案。
//   改后 = 1,171,104 字符 / 734908559343F61E（R144 增量 +328）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★2026-10-24 R143 重钉（2A8EF8B0… → A87F85BE…）：**批次 G 配置收尾 + F 批前置**——
//   ① F 批前置：`lib/client.js` 的 API 表补 4 个事件键（eventUnarchived/eventCurate/eventList/eventDetail），
//      D2 的 4 条路由前端此前 **0 处引用**（不补就没法取事件数据，任何 F 方案都要做）；
//      ⇒ 连带 `api-paths` 的 HOST_ONLY_WHITELIST **移除**这 4 条（前端已有键则不再是「宿主独有」）。
//   ② G 批：`slimPlanChars`/`slimLedgerChars` 标注废弃（实测全仓 0 处读取；键保留不删，
//      避免老配置的键被当未知键剔除）。配置键仍 163。
//   ③ 事件配置键审计：3 个 event* 键「已定义且被读取」全部对齐（0 个读了没定义、0 个定义了没人读）。
//   改后 = 1,170,776 字符 / 734908559343F61E（R143 增量 +162）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★2026-10-24 R142 重钉（992118DA… → 2A8EF8B0…）：**批次 D2 存量未归档三件套**——
//   ① API 表 +4 键：event-unarchived / event-curate / event-list / event-detail；
//   ② 新增 4 条路由（全部 loopback-only；curate 缺 confirmToken ⇒ 409 后端门）；
//   ③ 引擎新增 listUnarchivedPre / curateUnarchivedPre（口径 A 只算四段账本，只产草案不写盘）。
//   ④ 路由计数 73 → 77（连带同步 4 处计数锁 + 5 份文档 + HANDBOOK §5.1）。
//   ★归因（含两处**我自己引入的真缺陷**，均已修）：
//     a) 往 API 对象尾部插键时用 lastIndexOf('\n') 截断再拼，**覆盖掉了 migrate-upload** ⇒
//        API['migrate-upload'] 变 undefined 而 handler 仍在引用（run-time 才炸）。已补回 + 注明教训。
//     b) 插入的那 7 行用了裸 \n ⇒ CRLF 22003/bareLF 7 行尾混用（la-audit-fixes 红）。已归一化。
//   改后 = 1,170,614 字符 / 734908559343F61E（R142 增量 +8,337）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 smoke-test-v4-d2-unarchived.mjs（35 PASS / 4 条变异必红）。
// ★2026-10-24 R141 重钉（7AF0AA8B… → 992118DA…）：**批次 E 接续链**——
//   ① refreshRitualPrompt 加第 0 步（读回 eventId）+ 账本必须带 eventId；
//   ② handoffMaterialStamp 加事件维度（updatedAt + checkpointCount）+ 修掉读错工作区的 TODO；
//   ③ buildContinueCarry 加事件绑定块（进 head 区）+ 返回 eventId/eventName + 事件存在性硬门；
//   ④ 水位骨架优先写进事件 checkpoints（kind=water/sourceRef=auto:water/idemKey 幂等），账本降兜底；
//   ⑤ planUpdatePending 两处置位改写到目标 runtime（实跑确认的既有 bug：无 ALS 时落 default runtime）。
//   ★归因：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,162,277 字符 / 734908559343F61E，累计 +37,614（R141 增量 +6,841）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 lib/event-carry.js + smoke-test-v4-e-continuation.mjs（61 PASS）。
// ★2026-10-24 R140 重钉（C64A91FB… → 7AF0AA8B…）：**批次 C-2 的 P1 铭文定稿**——
//   ① 铭文 ② 追加事件归属与四动作（memory_event create/append/set/close + 宁建勿挂）；
//   ② 新增 ⑧ 存量未归档指引（不写死段标题，避开 C-3 负路径）；
//   ③ ⑦ archive 层压缩 221→159（两条命令与「不在 all 里」全保留）；
//   ④ memory_search 假承诺从精简版删除（该工具从未注册）；
//   ⑤ GUIDANCE 补入事件记忆 + 日历四工具（补齐三条通路的暴露缺口）。
//   ★归因：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,155,436 字符 / 734908559343F61E，累计 +30,773（R140 增量 +600）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 smoke-test-v4-p1-exposure（45 PASS）；C-2 套件升至 27 PASS。
// ★2026-10-24 R139 重钉（EF063FB840943700 → 734908559343F61E）：**批次 D 检索**——
//   ① memory_recall 新增 scope='events' 分支（读 event-store，按 name/summary/sections/checkpoints 词法匹配，
//      复用既有 recallPassagesPre 打分，按命中词总分 + updatedAt 降序排序）；
//   ② memory_recall 的 scope 枚举 4→5 值（加 events）；
//   ③ P3 铭文把 scope="events" 写回（C-2 时是假承诺、D 批补上后端条款后才合法）。
//   ★归因：本批开工基线 HEAD a53560e = 1,124,663 字符 / FAA74739CB711060（逐字节相等）；
//     改后 = 1,154,836 字符 / 734908559343F61E，累计 +30,173（R139 增量 +3,965）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   配套：新增 tests/smoke/smoke-test-v4-d-events-recall.mjs（22 PASS；3 条变异必红）。
// ★R167 重钉（2026-10-29）：sha16 → 0361E661209905CC / length → 1357812。
//   归因（可复算，已实测）：本轮两条真缺陷修复 —— ① **T5**：白板节标题「## 当前状态」撞上账本 doing 别名表
//   ⇒ 整张状态表被解析成 sections.doing（本机 evt_89786878 实测 6,496 字符）⇒ 修在 event-write.js
//   （normalizePlanSectionOrderPre + 表格形状兜底），**不改 lib/index.js**；
//   ② **T6**：刷新仪式第 1 步由「重写完整全貌」改为「先写四段增量摘要 → 再 fromEvents 渲染」，
//   并放开 memory_note.content 的 required（fromEvents 时正文由渲染器产出）。
//   ⇒ index.js 净增 30045 字符全部来自 T6（H5 仪式块 + H15 content 描述 + H16 守卫注释），
//   其中 H1–H3（240 秒）与 H8–H10（D1 枚举入口）是**上一会话已落盘未提交**的部分，同在本次重钉内。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R184（2026-11-07 · alpha.7 P2b 提示词分层 · task-29）：sha16 6ED7DBB53A4D06EC -> FA6D5A9FEC2CF5C1。
//   归因（可复算，唯一漂移源）：S2 两处渲染器保义截断 + S3 精简帧 [硬约束] 指针行 +
//   refreshEventStatePre 的 _slimRuleCountPre + S7 注释修正，全部落在 lib/index.js 手写区；
//   LF 归一化长度 1484917 -> 1489649（同批 R153_CHARS 已按实测重钉）。判据意图不变（宿主 index.js 不得无痕漂移）。
// ★R183（2026-11-07 · alpha.7 P0-1 #547）：sha16 01DA21F90E47A40C -> 6ED7DBB53A4D06EC。
//   归因（可复算，唯一漂移源）：applyBaselineOfferPre 的 #547 修复全部落在 lib/index.js 手写区，
//   LF 归一化长度 1483159 -> 1484917（同批 R153_CHARS 已按实测重钉）。判据意图不变（宿主 index.js 不得无痕漂移）。
// ★R185（2026-11-07 · alpha.7 · lib/index.js 三小修 task-31 / task-30 / task-24）：
//   sha16 FA6D5A9FEC2CF5C1 -> 1594BC7A8EBEFAD8（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   归因（可复算，唯一漂移源 = 本批三处手写区改动，全在 lib/index.js）：
//     ① task-31：refreshEventStatePre 的画像去重 try 把裸 `s` / `cfg` 绑回 `this.state` / `this.config`
//        （原写法每次 ReferenceError 被 catch 吞掉 ⇒ excludedByRules 恒 0）；
//        该 catch 补 diagThrottled；并把重复抽取硬约束条数的第二个 try 收成「上一段缺席才兜底」；
//     ② task-30：memory_event 的 members 参数描述补「施工文档挂路径」一句；create/set/append
//        三处返回文案在**缺来源时才**追加一行提示（有 members / 有 rel·quoteRef 时不出现）；
//     ③ task-24：listHandoffLedgers 后缀由单个 `[a-z]` 放宽为多段 `[a-z]+(-[a-z]+)*`
//        （真实归档 324→327 篇可召回，补回 3 篇 122,671 B）。
//   LF 归一化长度 1489649 -> 1491636（同批 R153_CHARS 已按实测重钉）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R186（2026-11-07 · alpha.7 · cherry-pick 上游 PR #522「接续仪式改为有界重试」）：
//   sha16 1594BC7A8EBEFAD8 -> 6865BAD51C032545（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   归因（可复算，唯一漂移源）：c6f5fdd7（作者 HY-pt）把 lib/index.js 的接续仪式从「一次失败即中断」
//   改为有界重试，净 +65/-24 行，全部落在手写区；本仓库此前未包含该提交，属**外部贡献首次并入**。
//   LF 归一化长度 1491636 -> 1494034（同批 R153_CHARS 已按实测重钉）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R187（2026-11-07 · alpha.7 · #522 的「终止进程」子项）：
//   sha16 6865BAD51C032545 -> 0B6332E6D046320F（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   归因（可复算，唯一漂移源 = 本批四处手写区改动，全在 lib/index.js）：
//     ① hostRefreshRitual 的 for 循环开头新增 _ritualAbort 检查（按 waterKey(sid) 精度，命中即 return cancelled）；
//     ② hostAutoContinue 新增 'cancelled' 专属分支 —— **不抛错**，落 lastOk 后安静返回；
//     ③ decideAutoContinue 新增 action='cancel'（清 armed + 置 ritualAbort + 写 lastCancel，幂等）；
//     ④ autoContinueState 透出 lastCancel（前端据此显示「已终止」，不是静默消失）。
//   LF 归一化长度 1494034 -> 1496462（同批 R153_CHARS 已按实测重钉）。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R188（2026-11-08 · preview · DSH 0.2.2-rc.1 移除 `sessionController.inspect()`）：
//   sha16 41227B24A2381584 -> 97A8CC5D4BD73BBE（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   事故本体：桌面宿主 0.2.2-rc.1 把 inspect 拆成 events/page/state ⇒ 我们的仪式把 inspect 当必需
//   契约 ⇒ 恒 reason='ritual-inspection-unavailable' ⇒ 调用方 throw ⇒ **旧回合已被 cancel 后整条
//   接续失败**（实测日志两条相隔 8ms）。归因（可复算，唯一漂移源 = 本批改动，全在 lib/index.js）：
//     ① hostRefreshRitual 的能力闸由「必须有 inspect」改为「prompt + (inspect|events|page 任一)」；
//     ② 事件尾统一走 sessionTailPre（新增于 lib/continuation.js，三路降级，**不改本文件长度**）；
//     ③ 读不到事件尾时降级为材料指纹并返回 waited='stamp-fallback'（弱点仍可见）；
//     ④ hostAutoContinue 的白名单扩到「一切非 cancelled 失败」—— 仪式失败只记 diag，不再中断接续；
//     ⑤ 超时类错误统一归到 'timeout'（原样返回的 'continuation probe timed out' 无法归类）。
//   LF 归一化长度 1540464 -> 1543266（同批 R153_CHARS 已按实测重钉）。
//   ★2026-11-08（#475 收尾）：1543266 -> 1543353（Δ **+87**）。归因（可复算，唯一漂移源 = #475 新增两行）：
//     ① `import { tier0MarkUsedPre } from './tier0-usage.js'`（56 字符 + 换行）
//     ② `            tier0MarkUsedPre(args)`（31 字符 + 换行）
//     逐行 diff 实测新增合计 87，与 Δ 精确相等；判据意图不变（宿主 index.js 不得无痕漂移）。
//   ★取证口径：本值在「HEAD + 本批」的干净 worktree 上复算，**不含**同期其他在飞的 tier0 改动。
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// R4 P0/P4-1 (2026-11-11): isolated EventStoreLedgerSink export and opt-in ledger read paths; IX length and sha16 recomputed with this suite's own CRLF-to-LF pipeline.
// R4 acceptance fix (2026-11-11): stable chunk dedupe, handoff HTTP scope, bounded observation, and readOnly factory decoupling; recomputed with this suite's own CRLF-to-LF pipeline.
// ★B3-RP-AD1（2026-11-17）：生产规则出口薄适配 —— sha16 A93D2EAA39017564 -> 3D1F9F7A23738AB2;//   LF 归一化长度 1625870 -> 1629675（Δ **+3805**，同批 R153_CHARS 已按实测重钉）。//   归因（可复算，唯一漂移源 = 本次三处，全在 lib/index.js 手写区）：//     ① `import { renderRulesForTierPre } from './injection/render-rules.js'` + 3 行说明注释；//     ② 规则出口改为**纯委托** renderRulesForTierPre（typeof 兜底 + 既有路径作 else 分支，非双实现）；//     ③ 出口注释说明档位映射与维护块来源。//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。// ★Delivery P1（2026-11-17）：本套件的 IX 管道实测从 1,635,484 增至 1,642,735 字符（+7,251）；新增 delivery-preview 路由令总数从 86 增至 87。保留 SHA16 + E3c 长度双锁。
// ★P3-A1（2026-11-18）：仅 index.js 的节奏、整帧准入、账本选段和回滚接线改变本锁。
// ★v3.4.5/#580：lib/index.js 有意新增 reasoning-effort 能力校验、结构化错误回传和零证据失败态；按本批套件 actual 重钉全文锁。
// ★2026-12-19 综合修复批（有意演进，值取本套件自身 actual）：
//   sha16 F96D9DDC4FF2677F -> ECDAC27C94089D2C；LF 归一化长度 1703555 -> 1709723（Δ +6168）。
//   归因（可复算，唯一漂移源全在 lib/index.js 手写区；client.js / skins 不在本套件的 IX 管道内）：
//     ① recall() 语义臂：_semArmNote 声明 + 「本轮无 ≥0.5 语义命中」如实回报行（三态措辞）与其说明注释；
//     ② memory_note：kind 标 required + 工具内第二道 kind 守卫（写在写盘之前）；
//     ③ 超时：DEFAULT_SUBAGENT_TIMEOUT_SECONDS 240→600、MAX 900→7200、PROBE 默认 60→120、
//        REFRESH 默认 240→600 与两条上界常量 14400/3600，以及 ws-map 由写死 30s 改为读配置；
//     ④ 上述各处配套说明注释与 clamp 口径（0/空串按「未配置」回落默认）。
//   判据意图不变（宿主 index.js 不得无痕漂移）；本批不改 0.5 语义阈值、不改默认语义档位、不删词法回退。
// ★2026-12-25 P0 分层止血重钉：IX sha16 2E5453A6AEFEC887 -> F7D3BF5A5DF355D0（prior 2E5453A6AEFEC887），LF 长度 1732258 -> 1735893（Δ +3635）。归因：recall 入口 match=quote/sessions 宽容原话早分流、all 默认不隐式调宿主 searchSessionHistory、evt 仅 eventId 时走事件页、memory 记忆层语料对齐、三处注入引导与 memory_recall schema 更新。
// 2026-12-25 P0 二次重钉：Sol 复核后 match/expand 互斥提示与 expand 省略 eventId 自动补齐。
// 2026-12-25 P1/P2 集成重钉：接入 recall-unified 统一记忆管线、expand 派生 ID 与 withOrigin 坐标直读、memory_event/memory_log origin 落盘、Reinforce v2 可信观察器。
// 2026-12-25 P1/P2 集成重钉：接入 recall-unified 统一记忆管线、expand 派生 ID 与 withOrigin 坐标直读、memory_event/memory_log origin 落盘、Reinforce v2 可信观察器。
// 2026-12-25 P1/P2 集成重钉：接入 recall-unified 统一记忆管线、expand 派生 ID 与 withOrigin 坐标直读、memory_event/memory_log origin 落盘、Reinforce v2 可信观察器。
// 2026-12-25 P1/P2 集成重钉：接入 recall-unified 统一记忆管线、expand 派生 ID 与 withOrigin 坐标直读、memory_event/memory_log origin 落盘、Reinforce v2 可信观察器。
// 2026-12-25 P1/P2 集成重钉：接入 recall-unified 统一记忆管线、expand 派生 ID 与 withOrigin 坐标直读、memory_event/memory_log origin 落盘、Reinforce v2 可信观察器。
// 2026-12-25 评审修复重钉：saveConfig 双写局部回滚 + applyPythonPathsInputPre 按字段独立校验 + modelRevision 权重指纹；值取本套件 actual（sha16 DBFB878B5A21ADCF，LF 1764055）。
// V2 更新（2026-12-26）：原 sha16 D5A0335513563490（长度 1,782,115），现更新为 '927F911E2FFA6447'（长度 1,840,781）。
// Memory V2 契约更新：Memory V2 主控接线（commit 98a56e3d）与接续三档/短卡接续合入（commit 666fe820）对 lib/index.js 的已提交演进；
// 值取自本套件自身 IX 口径（lib/index.js LF 归一化后 sha256 前 16 位大写），判据意图不变（宿主 index.js 不得无痕漂移）。
// 2026-12-27 write-sop-fix 重钉：五步顺序 SOP、bound_event 焦点绑定路由、Inbox 待办提醒升级、静态段旧句清理与 [硬约束] 计数口径统一（用户裁定新契约）。
// 值取本套件自身 IX 口径（lib/index.js LF 归一化后 sha256 前 16 位大写）：927F911E2FFA6447 -> 96774D9E6E56E934。
// 2026-12-28 round3 C 重钉：只接 debugInfo 的 opt-in 只读主快照统计与安全忽略标记，不改投递内容。
//   LF-normalized index.js：sha16 C71366186C99A47D -> B9BBF81125C89212；长度 1742461 -> 1743362（Δ +901）。
// 2026-12-29 root-cure backend：sha16/length actual 以本次 proposal backend/notice、22-tool schema、footer/prompt guidance 与 CR-10 wiring 有意变更重钉；导出/路由关系式保持不变。
// 重钉：memoryToolSet lite 提示词条件化（PR #630）—— lite 下所有模型可见文案不再引导未注册工具；
//   386ABE87FFB5A7B5 -> 8C1E6794D5EF2C8A（长度 1767228 -> 1776908，Δ +9680；本套件自身 IX 口径复算）。
eq(createHash('sha256').update(IX).digest('hex').slice(0, 16).toUpperCase(), 'A20B886C611C0061', '2027-01-02 PR #630 lite prompt conditionalization + E2 honest ack wording re-stamp; exports/routes unchanged')
// 2026-12-27 P1 consolidate 提案审批闭环接线重钉：E42A8CCF6030438D -> D06AC32F5F17969C（长度 1782929 -> 1800221）。归因：userPts 非 legacy 落 proposal-queue、memory_rules 增 proposals/approve/reject、consolidateMemory 拼事件库检查点增量材料、DEFAULT_CONFIG 补 5 个召回/生命周期默认键。
// ★★2026-10-25 E3c（Lead 二次裁决：**删掉 E3b**）：
//
//   【为什么删 E3b】原 E3b 是 `eq(R132_CHARS - R131_CHARS, R132_DELTA)` ——
//   **三个常量都是人手填的**，`1183841 - 1181477 === 2364` 永远不会错 ⇒ **恒真断言**。
//   它只能抓「填错了算术」，抓不到任何真实问题。而「强制注意力」的价值靠注释里的归因就够了，
//   不需要一条恒真断言来假装守（Lead 原话）。
//
//   【保留 E3c，它有效】`eq(IX.length, R132_CHARS)` **真的读了文件** ——
//   能抓「锁定了一个陈旧读数」（改完代码但读旧文件算哈希/长度）这类真错误。
//
//   【考虑过但否掉的方案 Y】从 `git show HEAD:` 解析上一版长度来算增量 ——
//   引入 git 依赖，套件在非 git 环境会挂；而 E3c 已覆盖「长度被悄悄改」的主要风险。
//
//   诚实边界（Lead）：「没有任何锁能区分合理演进与随手重钉」。E3 系列不是正确性检查，
//   只是把「重钉」动作强制多花 30 秒核对。
// ★2026-10-25 R135 重钉（R134 → R135）：lib/index.js **有意演进** —— v4-H10-b（/event-curate 二次确认真写盘）。
//   归因（实测复算）：本批开工基线 = R134 锁定值 1,187,050 字符 / sha16 `C440233482FAE153`；
//   本批改后 = **1,195,853 字符 / `2D958C33AAF469FF`**（Δ **+8,803 字符**）。逐项溯源：
//     ① `curateUnarchivedPre` 签发服务端确认令牌（+1,025）：token = sha1(候选集+日期+进程随机盐)，
//        存 `this._curateToken = {token, ids, at, drafts}`；返回体加 `confirmToken`。
//     ② 新增模块级常量 `CURATE_TOKEN_SALT`（进程级随机盐）+ `CURATE_TOKEN_TTL_MS`（10 分钟）+ 注释（+371）。
//     ③ 新增 `writeCuratedEventsPre`（+4,302）：令牌校验/候选集子集校验/TTL、逐条建事件+追加检查点、
//        **sourceRef 必须是 `handoff/<文件名>`**（写成 `auto:` 会被 listUnarchivedPre 跳过 ⇒ 永远归档不完）、
//        fail-closed 不吞错、幂等（先算 archivedNames 再判候选是否已全部归档，避免重放又建事件）。
//     ④ event-curate 路由 handler 重写（+1,151）：删「客户端 confirmToken===expectToken」自证式守卫，
//        改为按 body 分发（带 candidateIds ⇒ 写盘分支；否则 ⇒ 出草案），409 响应体带 `code` 字段。
//     ⑤ 幂等修复（+1,252）：`await import('./event-store.js')` → **顶层静态导入 eventStorePre** ——
//        本文件在测试里被「源码抽取 + new Function」执行，动态 import 相对路径会解析到临时目录 ⇒
//        ERR_MODULE_NOT_FOUND ⇒ 被 catch 吞掉 ⇒ archivedNames 恒空 ⇒ 幂等静默失效（实测抓出）。
//     ⑥ 其余为注释与空白。
//   ⇒ 判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
//   ★受影响的公共契约：`/event-curate` 出草案**不再需要令牌**（只读预览），写盘必须带服务端签发的真令牌；
//     响应体 409 固定带 `code: "confirm-required"`。
// ★R151 = R150 + 2026-10-26 审计施工 §2.2（用户裁定「保留在用户规约 / 预算线放大且可审计可压缩可灵活调整 /
//   画像=emotional 需在 prompt 说清楚」）：
//   ① index.js DEFAULT_CONFIG 新增 userRulesWarnChars(4000) / projectRulesWarnChars(6000) 两键 ⇒ 配置键 163→165；
//   ② rulesSection 调用点透传两键；rules-layer 预算改为 opts 驱动 + 超限提示含「当前/预算/占比/超出量」四项可审计数；
//   ③ 画像侧新增 excludeIfInRules 去重（已在规约层的偏好不再进画像）+ excludedByRules 计数挂 state；
//   ④ 新增 THREE_LAYER_SEMANTICS_GUIDE_PRE_V1（rules-layer）并拼进**注入文本**，讲清规约=rational / 画像=emotional。
//   ★归因可复算：本轮改动全部落在 lib/index.js 手写区（+1,405 字符），无生成区改动 ⇒ gen-ev4-blocks OK / skin SYNC-OK。
//   判据意图不变（宿主 index.js 不得无痕漂移）。重钉值 = 实测。
// ★R168（2026-10-29）：1357812 → 1361127（Δ+3315）。归因（可复算）：研究报告 D1–D6 全量落地 ——
//   ① D6：静态纪律新增「禁止递归搜文件系统 + 空 query 枚举」一条（本批最大块）；
//   ② D5：新增两个可配置层键 + 静态纪律的层解析器；
//   ③ D4：日历 date/time 软校验接线（dateWarn/timeWarn + 回执拼接）；
//   ④ 其余为注释。判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R168（2026-10-30）：1361127 → 1361942（Δ+815）。归因（可复算）：注入档位 T1–T4 收口 ——
//   ① T1：删 isPlanFullTierPre 的 LEGACY 档（与生产内联对齐）+ 补 6 行判据注释；
//   ② T2：post-compact-notice 增加 cfg.snapshotReinjectOnCompact 读取（接线）；
//   ③ T3：删除死键 fullInjectOnCompact 及其 JSDoc，注释引用改写；
//   ④ T4 只改 .verify-tmp 脚本，不涉及本文件。
// ★★R169 重钉（2026-10-31 · 团队共享线 B1–B6 完成后）：1361942 → 1373324（Δ **+11382**），sha16 0356236255C40784 → 0875EB814E9D21A9。
//   归因（可复算，三段取证）：
//     ① `git show HEAD:lib/index.js` 跑本文件同款管道（CRLF→LF）⇒ **1349421 字符 / CD3B56FF87308325**，
//        即**旧锁 1361942 在本批开工前就已不等于 HEAD**（比 HEAD 大 12521）⇒ 不是本轮单方面引入；
//     ② 本批实际改动：B1/B2/B3/B4 的 team-pause / team-upgrade 两条路由 + `teamResumeGatePre` + 升级驱动器 +
//        `teamPaused`/`teamPausedReason`/`teamUpgradePhase` 三个配置键 + B5 的 `event` applier 与 `requestKinds` 扩项；
//     ③ 交叉佐证：`node --check lib/index.js` 通过、`build-iter5-skin --check --strict` = SYNC-OK、
//        team 相关 16 个套件全绿 ⇒ 是**有意演进**，不是意外污染。
//   ④ 补登：本批两条新路由补进 `API` 常量表并改用 `API.teamPause/teamUpgrade` 常量引用（task36-1c 要求「常量表条数 == 路由数」，此前是**真缺陷**：路由存在但常量表漏登）。
//   ⑤ **B5 上行接线**（2026-10-31）：新增 engine.enqueueEventChangePre + memory_event 四条写路径各加一次入队调用。
//   判据意图不变（index.js 不得无痕漂移）。依据 2026-10-01 用户裁定重钉，不作回滚。
// ★R170（2026-11-04 preview bug 修复批）：1433565 -> 1465339（Δ **+31774**）。
// ★归因（可复算，两段分开算清楚）：
//   ① 本次增量 **+4848** 全部来自 lib/index.js 手写区 8 处：#540 subagentGcEnabled 默认 false；
//      #527 rename 补上行入队；#528 applier set 白名单补 outcomes/skills 且 create 双向补这两个字段；
//      #526 opId 进 payload 本体 + applier 透传（idemKey 一字未改）；#543 memory_log 兜底改内联 IIFE。
//   ② 剩余 **+26926** **不是本次的**：它是工作树既有的未提交 WIP（上轮 P9），本次未追改其来源。
//   核算法：HEAD(b989a5f9) IX.length = 1433565（与旧登记值一致）；workspace = 1465339；差 31774。
//   ⇒ 判据意图不变（index.js 不得无痕漂移），仅把登记值对齐到当前实测。
// ★R180（2026-11-05）：1472713 -> 1472709（Δ **-4**）。★归因（可复算，唯一漂移源）：
//   #523 修复把 lib/index.js:10919 的 `inflightJobIds:` 改为 `inflightIds:`（少 3 字符），
//   另 1 字符来自同一行的对齐空格调整；`team-baseline.js` 读取侧本来就用 `inflightIds`，未改。
//   ⇒ 判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R181（2026-11-06）：1472710 -> 1474299（Δ **+1589**）。★归因（可复算，唯一漂移源）：
//   S1 零额度迁移把 searchHandoffCorpus 的归档召回窗口由「最近 20 篇」改为「全量 + 8 路限量并发」，
//   并补两条确定性纪律（结果按原序号重排、limit 后置截断）。逐字节核对：HEAD 版本 IX.length 恰为
//   1472710 / sha16=C73BE8AAFC38590C（与旧登记值逐字相等）⇒ 差值全部来自本批改动，非陈旧读数。
//   ⇒ 判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R182（2026-11-07 · alpha.7 P0-1 #547）：1483159 -> 1484917（Δ **+1758**）。★归因（可复算，唯一漂移源）：
//   applyBaselineOfferPre 把「备份（mkdir + copyFileSync）」从锁外搬进 withEventStoreLockPre 回调最前段；
//   写入阶段累加 applied，失败回滚只作用于 applied（空集 ⇒ 直接 write-not-started，零回滚、备份保留）；
//   失败分支改走既有 teamResumeGatePre 恢复并回执 resumed / teamPaused（写了半截则保持 paused）；
//   声称「备份/写入/回滚三者都在锁内」的旧注释改成与实现一致。
//   核算法：本批开工前 LF 归一化实测 1483159（与旧登记值逐字相等），改动后 1484917，差 1758 = 本批 index.js 手写区增量。
//   ⇒ 判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R184（2026-11-07 · alpha.7 P2b 提示词分层 · task-29）：1484917 -> 1489649（Δ **+4732**）。★归因（可复算，全部漂移源）：
//   ① S2 保义截断（两处渲染器：模块级 renderRulesSlimPre + renderMemoryDynamic 内联版）—— 单行上限 60→240，
//      「定长硬切 + …」改为「保留到首个句末标点 + （全文 memory_rules op=list）指针」，并加说明类「（说明）」前缀；
//   ② S3 精简帧插一行 `[硬约束] 共 N 条 · 用 memory_rules op=list 取全文`（N 动态取数）+ 其归因注释；
//   ③ refreshEventStatePre 新增 state._slimRuleCountPre（产品代码自产规则条数，供 S3 取数）；
//   ④ S7 修 :22241 失真注释（原文声称精简版仍含规则段，与 :10062 裁定矛盾 ⇒ 改为「无规则段」）。
//   核算法：本批开工前 LF 归一化实测 1484917（与旧登记值逐字相等），改动后 1489649，差 4732 = 本批 index.js 手写区增量。
//   ⚠️ S1/S6 全在 lib/rules-layer.js，不影响本锁（本锁只锁 index.js）。
//   ⇒ 判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R185（2026-11-07 · alpha.7 · 同批 R185 三小修）：1489649 -> 1491823（Δ **+3174**）。
//   核算法：本批开工前 LF 归一化实测 1489649（与旧登记值逐字相等），改动后 1491636，
//   差 3174 = 本批 index.js 手写区增量（task-31 净 +113 字符：删掉重复抽取段、补两段归因注释与 _ruleFetchOk 标记；
//   task-30 +1748；task-24 +1313，含 13 行归因注释）。
//   ⇒ 判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R186 同批重钉（2026-11-07）：R153_CHARS 1491636 -> 1494034（Δ +2398）。
//   归因（可复算）：PR #522 的接续仪式有界重试落在 lib/index.js 手写区；
//   本批开工前 LF 归一化实测 1491636（与旧登记值逐字相等），合入后 1494034，差值与本提交净增行数一致。
//   判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R189（2026-11-07 · **#560 子代理等待上限（subagentTimeoutSeconds）**）：R153_CHARS 1,497,506 → **1,500,304**（Δ **+2,798**），
//   sha16 CCFEC8A6A5D67748 → 4493881C8364A039（口径不变 = IX，LF 归一化后的全文）。
//   归因四段（可复算）：
//     ① DEFAULT_CONFIG 新增 1 键 subagentTimeoutSeconds（240）+ 模块级常量三行（DEFAULT/MIN/MAX）与归因注释；
//     ② _runSubagentOnce 把「未显式给 timeoutMs」这一支改为读配置并夹到 30–900（显式分支语义不变）；
//     ③ memory_consolidate 报错拆为「超时」与「模型未出正文」两条；
//     ④ 全部落在 lib/index.js 手写区，本批未改生成区（lib/index.js 无生成块）；值取自本套件自身实测 actual。
//   ⑤ **同批第二次重钉**（1,500,304 → **1,500,606**，Δ +302；sha16 4493881C8364A039 → 2435E7E5F093CC1E）：
//      新增 _markTimeout 与每次派发前的标记复位。★原因是一次**修复标记 ≠ 已修**的自查：
//      首版注释写「标记由 abort 定时器真正触发时置位」，但**代码里没有任何地方置位**。
//      现已真实实现，并在套件 F0a/F0b/F0c 里**真执行验证**该因果。
//   ⑥ **同批第三/四次重钉**（1,500,606 → 1,500,767 → 1500748；sha16 2435E7E5F093CC1E → A569426831DF8FCE → 921F1EB96FB67DC1）：
//      回归修复。★我的第二次自查：把 30/900 写成模块级常量后，
//      smoke-test-default-model-fallback 与 smoke-test-infinity-timeout **都变红了**——因为该常量在 vm 抽出的
//      函数体**之外**，vm 里 ReferenceError 被 catch 吞成空结果。现已改为函数内**内联字面量**。
//      这是「本仓固有约束」：被 vm 抽取求值的函数不得引用切片外符号（既有先例：#503 写入目标守卫）。
//   判据意图不变（宿主 index.js 不得无痕漂移）。
// ★R188 同批重钉（2026-11-07 · **#522 第三子项 接续进度面**）：R153_CHARS 1496462 -> 1497506（Δ **+1044**）。
//   sha16 0B6332E6D046320F -> CCFEC8A6A5D67748（口径不变 = IX，LF 归一化后的全文）。
//   归因四段（可复算）：
//     ① 改动全部落在 lib/index.js 的**仪式态透出**两处：
//        · hostRefreshRitual：进循环前 `st.ritualMax = maxAttempts`，每次尝试开头 `st.ritualTry = attempt`
//          （★写 st 而不是只写局部 attemptsMade —— 那个值函数返回时才确定，前端在**进行中**轮询取不到）；
//        · autoContinueState：新增 `ritualTry` / `ritualMax` 两个只读字段，且**只在 executing 期间透出**
//          （非执行态一律 0，防过期的 N/M 残留到下一轮）。
//     ② 无生成区改动（lib/index.js 无生成块）；本批未跑 build-iter5-skin 之外的重建。
//     ③ 值取自本套件自身实测（E3c 打印的 actual），非手工推算：1497506 / CCFEC8A6A5D67748。
//     ④ 判据意图不变（宿主 index.js 不得无痕漂移），依据 2026-10-01 裁定「判据有问题就更新判据」。
// ★R187 同批重钉（2026-11-07）：R153_CHARS 1494034 -> 1496462（Δ +2428）。
//   归因（可复算）：#522「终止进程」四处改动全在 lib/index.js 手写区；
//   本批开工前 LF 归一化实测 1494034（与旧登记值逐字相等），改后 1496462。
//   判据意图不变（锁 index.js 总长防无痕漂移），按实测重钉。
// ★R191 重钉（2026-11-07 · **P0-2 / #548 + #549 + #556**）：R153_CHARS 1,505,054 → **1,520,139**（Δ **+15,085**），
//   sha16 9F813E4C287BB5C2 → DD26A0660A3BF690（口径不变 = IX，LF 归一化后的全文，与 E3c 同源；用本套件自身管道复算）。
//   归因（可复算，全部在 lib/index.js 手写区；每步都单独记过 IX.length）：
//     ① #548① 身份白名单：新增 CROSS_WS_ALLOWED_LABELS 常量 + _crossWsSubagentSessionIds 字段 + hubSessionIdsPre 改走 hubAccessIdsPre
//     ② #548② 落点解析：resolveWriteTargetPre 改为 resolvePendingTargetPre（**不再把存储目录当 cwd 再编码**）+ 新增 wsPathByKeyMapPre 反查表
//     ③ #548③ 写闸：upgradeWriteGatePre 接 upgradeGateVerdictPre（区分整理执行者与并发写者）
//     ④ #549 补写队列：registerUpgradeExecutorSessionPre / replayUpgradePendingWritesPre / _applyPendingEntryPre 三个新方法
//     ⑤ #549 接线：finishUpgradeJobPre 终态触发 replay + 启动恢复 bgGuard + _toolRawExec 句柄登记
// ★R192 同批重钉（2026-11-07 · 同上）：1,520,139 → **1,520,393**（Δ **+254**），DD26A0660A3BF690 → 03A618876C3E738B。
//   归因：smoke-test-gate-atomicity 的判据 D 要求「每个非释放形态占位都配同名字段闸门」——
//   单飞锁原先把判定写成读局部 guard，被该套件判为孤立占位；改为直接判 this._pendingReplayInflight
//   （判据本身正确，改实现而不是放宽判据）⇒ 该套件闸门 3→4 / 占位 5→6，本锁随之 +254 字符。
// ★R193 同批重钉（2026-11-07 · Lead 复核后补两条要求）：1,520,393 → **1,521,905**（Δ **+1,512**），03A618876C3E738B → F021005E99503F60。
//   归因：① 壳 agent 路径失败改为点名 shell-agent-missing-ctx（+964 字符，注释为主）；
//        ② 无行为改动之外的余量来自同段注释与错误文案。判据意图不变（锁 index.js 总长防无痕漂移）。
//     ⑥ #556 写入口径：manifest 文本表与写入口径段改为「每次写都显式传 workspace」
//   判据意图不变（锁 index.js 总长防无痕漂移）；三条 issue 的验收见 smoke-test-issue548-549-hub-and-queue.mjs。
// ★R195 重钉（2026-11-08 · P0-3 / #558② + #554）：R153_CHARS 1,523,143 → 1,536,208（Δ **+13065**），
//   sha16 DD71C544F81B79C3 → 01E15529A8EAFAFC（口径不变 = IX，LF 归一化后的全文，与 E3c 同源；用本套件自身管道复算）。
//   归因（可复算）：① #558② runSubagent 加第 5 参 override + resolveSubAgentOptionsPre + 两处下发口改造；
//     ② #554 逐区证据快照（snapshotUpgradeEvidencePre）+ 判定纯函数（judgeUpgradeEvidencePre）+ start/finish 接线。
//   全部落在 lib/index.js 手写区；build-iter5-skin --check = SYNC-OK。判据意图不变。
// ★R195 重钉（2026-11-08 · P0-3 / #558② + #554）：R153_CHARS 1,536,208 → 1,538,160（Δ **+1952**），
//   sha16 01E15529A8EAFAFC → 34976748F2541C55（口径不变 = IX，LF 归一化后的全文，与 E3c 同源；用本套件自身管道复算）。
//   归因（可复算）：① #558② runSubagent 加第 5 参 override + resolveSubAgentOptionsPre + 两处下发口改造；
//     ② #554 逐区证据快照（snapshotUpgradeEvidencePre）+ 判定纯函数（judgeUpgradeEvidencePre）+ start/finish 接线。
//   全部落在 lib/index.js 手写区；build-iter5-skin --check = SYNC-OK。判据意图不变。
// ★R195 重钉（2026-11-08 · P0-3 / #558② + #554）：R153_CHARS 1,538,160 → 1,540,267（Δ **+2107**），
//   sha16 34976748F2541C55 → D890EC5E5DAD31D7（口径不变 = IX，LF 归一化后的全文，与 E3c 同源；用本套件自身管道复算）。
//   归因（可复算）：① #558② runSubagent 加第 5 参 override + resolveSubAgentOptionsPre + 两处下发口改造；
//     ② #554 逐区证据快照（snapshotUpgradeEvidencePre）+ 判定纯函数（judgeUpgradeEvidencePre）+ start/finish 接线。
//   全部落在 lib/index.js 手写区；build-iter5-skin --check = SYNC-OK。判据意图不变。
// ★R197 重钉（2026-11-08 · PR #471 gezerui0124）：R153_CHARS 1,540,267 → **1,540,464**（Δ **+197**），
//   sha16 D890EC5E5DAD31D7 → 41227B24A2381584。归因：lib/index.js 单点 +5 行 —— 语义 emit 保存成功后
//   调 engine.invalidatePythonRuntime('activation-mode-saved')（worker 启动时读 activationEmitMode，
//   不失效旧运行时就会带着旧配置继续跑，#458）。旧值已用本套件自身管道复算并证明 == 登记值。
// ★R194 重钉（2026-11-07 · task-37 B-1 规约按层编辑 + A-2 规则面板三字段）：R153_CHARS 1521032 -> 1523143（Δ **+2111**）。
//   sha16 A2B78A441CF407CC -> DD71C544F81B79C3（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   核算法（用**本套件自身管道** `readFileSync(damPath('lib/index.js')).replace(/\r\n/g,'\n')` 复算，非手写推算）：
//     ① 开工前 `git show HEAD:lib/index.js`（HEAD = d0105ea0）⇒ 1521032 / A2B78A441CF407CC，
//        与 R192 旧登记值**逐字相等** ⇒ 旧锁在开工前是绿的，不是陈旧读数。
//     ② 改完工作区 ⇒ 1523143 / DD71C544F81B79C3 ⇒ Δ+2111 **全部来自本批**。
//   漂移源（全部在 lib/index.js 手写区，导出符号数 23 → 23 守恒，裸 LF 仍为 0）：
//     ① applyRuleEditPre 增 layer 参数（单函数+分支，缺省 'user'）：路径/读/写/回读/revision 锁键五处跟层
//     ② rules-list 响应体纯追加 retiredCount / injectedCount / projectCount（前端缺字段即不渲染）
//     ③ rules-apply 路由透传 body.layer
//   判据意图不变（宿主 index.js 不得无痕漂移），按 2026-10-01 裁定复算重钉。
// ★R190 重钉（2026-11-07 · task-38 / #557 整理向导当前区识别）：R153_CHARS 1500748 -> 1505054（Δ **+4306**）。
//   sha16 921F1EB96FB67DC1 -> 9F813E4C287BB5C2（口径 = IX，即 LF 归一化后的全文，与 E3c 同源）。
//   核算法：本批开工前 LF 归一化实测 1500748 / 921F1EB96FB67DC1（与旧登记值**逐字相等**），改后 1505054 ⇒ 差值全部来自本批。
//   漂移源（全部在 lib/index.js **手写区**，build-iter5-skin --check = SYNC-OK 证明未动生成区）：
//     ① resolveUpgradeScopeRowsPre 增 unmatched 信号（current 未命中 ⇒ true，其余恒 false；fail-open 行为**不变**）
//     ② buildUpgradeWorkspacesPre 接收 opts.ws、每行增 matchedWsKey、返回体增 unmatched
//     ③ /upgrade-workspaces 路由：scope 白名单 400 + resolvePathsForRequestPre 解析当前区 + unmatched 400
//     ④ startUpgradeJobPre 优先 opts.ws、回退 resolvePaths(agent)
//     ⑤ /memory-upgrade：scope 白名单 400 + body.ws 必须真实存在（不再非空即伪造 wsBound:true）+ _opts 带 ws
//     ⑥ manifest 文本表每行标「★当前」（第 5 个易漏点）
// ★R188（2026-11-08）：1540464 -> 1543266（Δ **+2802**）。归因见上方 sha16 那条（DSH 0.2.2-rc.1
//   移除 inspect ⇒ 三路事件尾读法 + 降级语义 + 失败不再中断接续）。判据意图不变。
// ★2026-11-09（1.2 第1步 冲突集迁出 facts.json）：R153_CHARS 1,543,353 → **1,543,920**（Δ **+567**），
//   sha16 FC3156244B5D87B9 → AA404657DDF9A5BE（口径不变 = IX，LF 归一化后的全文，与 E3c 同源；用本套件自身管道复算）。
//   归因：仅 index.js 的 factStore 创建处从单行改为多行并加入 conflictsIo/config.maxConflicts。
// ★1B 批次重钉（2026-11-09 · 1.4 归属判据 + 1.5 事件名 40→80 + 1.6 注入面 evt id）：
//   R153_CHARS 1553245 -> **1566823**（Δ **+13578**），sha16 CC1D044B9E531D07 -> AE03CEC3916F8B6F。
//   ★追加（同日 · 1.4 真实会话接驳验证抓到并修复的 P1 缺陷 A）：R153_CHARS 1,568,763 → **1570100**（Δ **+1337**），
//     sha16 78C9E9E6EEF01F02 → **B950E713234096F9**。漂移源（手写区，导出 23 守恒）：
//     日志正文写 evt_xxx 时，L1 只与各事件 name∪summary 求交，而该 id 指向的事件自身当然不含自己的 id
//     ⇒ 零交集 + 库里有大量带标识 active 事件 ⇒ 强负证据成立 ⇒ 一律判「标识冲突⇒新建」。
//     修法：evt: 型标识改为**按 id 直查**（命中即 attach；不存在则从证据集剔除、降级走词袋），
//     孪生 lib/event-write.js 同批同步（+12 行，导出 19 守恒）。
//   ★追加（同日 · 两处产品真缺陷修复）：R153_CHARS 1,567,033 → **1,568,786**（Δ **+1753**），
//     sha16 B611627220DDD504 → **56FBE1A9DFD25353**。漂移源（都在 lib/index.js 手写区，导出 23 守恒）：
//     ① conflictReminders 块级 const 作用域泄漏 ⇒ 6 处块外消费点 ReferenceError（memory_recall 整体失效、
//        冲突面板与裁定路由 500）；改为挂 engine._conflictReminders（+6 行注释）。
//     ② fromEvents 重绘白板每次误触 M1「丢 34 张卡」：渲染器不产出锚点，属语义错配 ⇒ 显式把 before 卡集合
//        并入 archivedIds（有留痕的合法消失），M1 判据与手写路径保护一字未动（+20 行）。
//   ★追加（同日 · 铭文护栏 1500→1700 + 15 条判据进铭文）：R153_CHARS 1,566,823 → **1,567,033**（Δ **+210**），
//     sha16 AE03CEC3916F8B6F → **B611627220DDD504**。漂移源：snapshotInscription +1 行（15 条归属判据精简版）
//     与已有判据行改写；lib/client.js 29 层镜像同批同步（G4-6b/G4-6d 逐键逐字一致）。
//   核算法：用**本套件自身管道**复算（readFileSync(…index.js).replace(/\r\n/g,'\n') 后取 length 与 sha256 前 16 位），
//   非手写推算；开工前 HEAD 值与原登记值逐字相等 ⇒ 旧锁开工前是绿的。
//   漂移源（全部在 lib/index.js 手写区；导出符号数 23 → 23 守恒；路由 86 / 配置键 179 不变）：
//     ① memory_log 参数表：eventId 描述改写（主路径=显式传）+ 新增 dryRun（写前预检，只读）
//     ② 归属决策由「最近 active + 0.34 词袋」升级为「L1 标识层 → 强负证据新建 → 0.34 词袋兜底」
//        （+179 行内联 IIFE；含 issue/task/PR/commit-sha/evt-id 五族标识与反例约束）
//     ③ L2 语义候选排序（e5-small；仅提示不判定；引擎未预热/降级时零成本跳过，回执注明）
//     ④ 回执三态（已挂/已新建/未自动归属）+ 候选与纠正路径；显式 eventId 不再误报「未传」
//     ⑤ 1.5：新建事件名 slice 40→80（内联字面量，与 event-write.js 契约 80 同源）
//     ⑥ 1.6：生产注入点 renderEventCatalogPre 传 withId:true（目录行 #evt_xxx）
//     ⑦ 铭文 +4 字符（在用户设定的 ≤1500 成本护栏内压缩腾挪）+ memory_log 工具描述追加 15 条规则精简版
//     ⑧ 回归抓到并修掉一处**真缺陷**：semantic-emit 保存路径重复调用 invalidatePythonRuntime（PR#471 适配时
//        与既有带守卫的 'semantic-emit' 调用重复）⇒ 每次保存 worker 换代两次；删除重复块（-3 行 / +6 行注释）
//   lib/client.js 的 29 层提示词镜像同批同步（G4-6b/G4-6d 逐键逐字一致），本套件只打印其指纹、无锁。
// ★R205（2026-11-16 · 2.3 事件归属建议与异常提醒 · task-28）：1,616,211 → **1621507**（Δ **+5296**），sha16 C1BC1369686A2BCC → D9FC8BE2B16723CE。归因（**本套件自身管道复算** IX = readFileSync 后 replace(/\r\n/g,'\n')）：lib/index.js 只增 3 处内容锚定接线 —— ①新增 `import { createEventAttributionService as ..., createHostModelPort as ... } from './event-attribution/index.js'`（+8 行含注释）；②memory_log 的 dryRun 分支追加归属复核（只读，取不到 facade 即跳过）；③memory_log 真实写入回执尾部追加 `_eaTail`（try/catch 兜底，失败则空串）与 memory_note 的 `attributionReview` 只读分支（参数 +1、提前返回块）。**业务逻辑全部落在新模块 lib/event-attribution/（9 文件），本文件只做参数适配与文本追加**。判据意图不变：仍锁「宿主 index.js 归一化 LF 后不得无痕漂移」。导出数/路由数/配置键三项守恒（E4 判据不变）。
// ★R206（2026-11-16 · task-29 返工）：1,621,507 → **1626312**（Δ **+4805**），sha16 D9FC8BE2B16723CE → 426001898BEAD5FC。归因（**本套件自身管道复算** IX = readFileSync 后 replace(/\r\n/g,'\n')）：lib/index.js 增 2 处内容锚定接线 —— ①`engine.proposeRegroupPre(opts)` 只读提案方法（真调 R1/R2/R3 + facade，**零写/无令牌/不调 apply**）；②既有 `event-curate` 路由内新增 `op='propose'` 分流（**未新增路由**，86 守恒）。业务逻辑仍在 lib/event-attribution/ 模块层，本文件只做装配与路由适配。判据意图不变。
const R153_CHARS = 1635484  // ★B3-CA-AD1：旧锁过期，按本套件LF归一化管道重钉；其他基线不变  // ★2026-11-12 · 批次2 2.5–2.8：LF 归一化 IX=1,613,855，sha16=686CF32DEA5B0521。新增旧plan显式归属/预检、事件检查点受信handoff下钻、默认关闭事件后重绘与锁内继承；A1 create顶层revision投影补齐。导出/路由不变，planAutoRedrawEnabled默认false。  // ★R205（2026-11-13 · 批次2 2.9 真实接线 · task-18 终稿）：1,613,855 -> **1,621,211**（Δ **+7,356**），
//   sha16 686CF32DEA5B0521 -> **C1BC1369686A2BCC**。归因（**用本套件自身管道复算** IX = readFileSync 后 replace(/\r\n/g,'\n')）：
//   ① 新增 `import { appendStoredHandoffCheckpointPre } from './handoff-write.js'`（+2 行含注释）；
//   ② Phase 1（事件优先·先写全文检查点）**整体移除**（-1,686 字符），改为文档落盘后的 Phase 1'（+1,341 字符）；
//   ③ Phase 3 收窄为「仅当 walEventId 非空才补偿」（+3 行注释与条件），因为文档先失败时不再存在「前一检查点」。
//   ★语义变化是有意的（定稿 §4）：真实来源证明只能从已落盘文件取得 ⇒ 事件检查点必须延后。
//   ★导出数 23 守恒、路由数 86 守恒（E4 判据不变）。
// ★R204（2026-11-12 · R4 P6/P7 A1）：1,596,673 → **1,603,179**（Δ **+6,506**），sha16 123190137DD479DD → 39C81F8F96025886。归因（本套件自身管道复算 IX = LF 归一化全文）：① 新增 `lib/legacy-handoff-compat.js`（独立模块，不在本文件内）+ 本文件 1 行 import；② memory_note 参数表新增 documentId / expectedRevision / changeSet（与既有 17 键并存，旧键语义不变）；③ handoff 分支新增 Phase 2a —— documentId 存在且 ledgerDocEnabled=true 时走 LedgerDocSystem.upsertDocument（CAS + WAL + changeset-base-match），beforeText 一律取当前文档真实文本；④ 新增 `ledgerDocWriteSystemForPre`（可写门面，不复用只读缓存，带 EventStoreLedgerSink + WAL）；⑤ 成功回执区分「维护文档已更新」与「交接账本已写入」；⑥ 两处提示词按真实接口改写（给了 documentId ⇒ 就地更新；没给 ⇒ 旧路径）。既有 8 键 ledgerDoc / historyProbe / writePlanSnapshot / writeFullRaw / sidecar 全部未动。★原注：★R203b（2026-11-12 · R4 P5-2 · Lead 复核两项）：1,594,012 → **1,596,673**（Δ **+2,661**），sha16 A533BCD355062B96 → 123190137DD479DD。归因（本套件自身管道复算 IX = LF 归一化全文）：① 提示词两处改为「当前唯一可执行路径=新开一篇 handoff-*.md」，并**明写 memory_note 暂无 documentId/expectedRevision/changeSet 参数、工具层无法就地改维护文档、不要编造这些参数**（消除对不存在工具参数的诱导；旧措辞「目标态是就地更新」+「只使用实际给出的 documentId」会诱导模型去传不存在的参数）；② debugInfo() 新增 `historyProbe` 独立字段 —— 复用已缓存的只读门面**真调用** LedgerDocSystem.queryHistory（窗口 now±1d、limit=5），只回 total/count/truncated/readErrors/latestRevision/revisionKind/elapsedMs，未启用或无缓存项时 attempted:false+reason，异常只落 errorCode。既有 8 键 ledgerDoc 原样不动（P5H-02 仍断 8 键），historyProbe 是并列新键。★归因（原 R203）：1,592,471 → **1,594,012**（Δ **+1,541**），sha16 FEE5CE42FF7B9225 → A533BCD355062B96。归因（本套件自身管道复算 IX = lib/index.js LF 归一化全文）：① GUIDANCE 与 memory_log 工具描述两处「交接账本=新开一篇」改为「目标态=就地更新维护文档；ledgerDocEnabled=false 时仍走旧路径新开 handoff-*.md，且只使用实际给出的 documentId，无则按旧路径、不得编造」；② debugInfo 尾部新增只读观测投影 ledgerDoc{available,enabled,cachedSystems,historyEntryPoint,historyEntryPointKind,hostRoute,lastCommittedRevision,lastCommittedDocumentId}（只含聚合/布尔/revision，绝不含正文；fail-soft）。生成区/导出面零变化，路由数 86 守恒。原注 ★R202（2026-11-11 · R4 P4-3）：1,588,514 → **1,592,471**（Δ **+3,957**），sha16 4AAAD82D862B7AEA → FEE5CE42FF7B9225。归因（本套件自身管道复算）：维护文档 revision 接入既有水位指纹、简报元数据与 event-unarchived 独立清单；legacy 扫描只在 R4 开启时追加物理 readErrors，默认关闭形状不变。
// ★R201（2026-11-11 · R4 P4-2）：1,583,258 → **1,588,514**（Δ **+5,256**），sha16 CDB46E9D8590DAD5 → 4AAAD82D862B7AEA。归因（本套件自身管道复算 IX = lib/index.js LF 归一化全文）：lib/index.js 只增 5 处内容锚定小补丁 —— ① protocol 的 validateDocumentId 预校验 import；② ledgerDocSystemForPre 抽层 + 维护文档清单/单文档读侧两个面板 helper（物理根包含、document-id 形状、读失败与未命中分离）；③ legacy 分支在 R4 开启时附带 maintenanceDocuments（默认关闭路径逐字节不变）；④ graph 分支 fileQ 先走维护文档白名单；⑤ payload 尾部挂 ledgerDocumentsEnabled/maintenanceDocuments/maintenanceReadErrors。生成区/导出面零变化。判据意图不变（宿主 index.js 不得无痕漂移）。原注：★R188b（2026-11-08 #475 收尾）：1543266 -> 1543353（Δ +87，tier0-usage 接线两行）。原注：★R169（2026-11-02）：1395847 -> 1399494（Δ **+3647**）。★归因（可复算，两处唯一漂移源）：① #478 真缺陷 —— `debugInfo()` 里 `degrade: this._degradeViewSnapshot({ readOnly: true })` 的 `readOnly:true` 使 `if (!opts.readOnly) persisted = this._persistObservabilityPre(...)` **恒假** ⇒ 降级台账生产环境从未落盘（实盘 latest.json 停在 2026-10-03、停更 30 天）；去掉该参数 + 9 行归因注释（+622）。② #497 真缺陷 —— 接续仪式第 0 步一直是 `query="<本会话关键词>"`，实测 alpha.2 tag 与 HEAD 逐字相同、`grep "枚举本工作区的全部事件"` 与 `git log --all -S` 均 0 命中（作者把本地实验当成了上游代码）；改为空串枚举 + 禁猜词 + 失败重发同调用（+233）。③ #495 真缺陷 —— memory_event 的 close 说明缺「何时**才允许** close」的否定式边界，实测模型把「本轮写完了」当成「事结束了」，两次都提前结案并清空 active 候选池；补边界说明（+198）。④ #496 真缺陷 —— 事件枚举输出对「四段与总览同时为空」的空壳条目无任何标注，而排序是 active+最近更新 ⇒ 空壳常居第一位被误选；加 ⚠空壳 标注 + 尾句排除（+1042）。⑤ #473 真缺陷 —— `/list` handler 用 `resolvePaths(undefined)` ⇒ 落全局 `state.ws`，而客户端流程是 `/state?ws=X` → `/list`（无参）→ 比对，多会话并发时 B 的 `/state` 插进 A 的两次调用之间 ⇒ A 的比对必然失败（工作台「部分数据暂不可用」）；改为按请求解析（`?ws=`/`?sessionId=`）+ 回显 ws/wsBound + `wsBound===false` 时 409（+1569）。判据意图不变（降级必须留痕、接续第 0 步不得靠猜、close 只在真结束、空壳不得当任务、工作区解析不得用全局槽）。★原注：★R168（2026-11-02）：1392599 -> 1395847（Δ **+3248**）。★归因（可复算）：桌面端「真机崩溃 P0」—— dsh 0.2.1-rc.5 的 profile-boot 带 fail-loud，任何 unhandledRejection 会 dispose 整棵插件树并退出；本文件三处后台浮空 Promise 补 catch 收口：① hub 喂数批 `void (async…)()` 加 `.catch`（+约 900 字符注释与降级留痕）；② 5 分钟重试里的 consolidateTurn 加 `.catch`；③ 15s 心跳五个后台任务改走新增的 `engineBg()` 收口（+函数体与说明），另修注入热路径 `void engine.refresh(agent)`、turn-stopping 的`try { void … }` 假兜底、checkUpdate / external.discover 两处裸 void。判据意图不变（index.js 不得无痕漂移）。原注：★方案A（2026-10-31）：1377064 -> 1392493（Δ **+15429**）。★归因（可复算）：团队「记忆基线」发布/订阅全链落地 —— ① `lib/team-baseline.js` 新增（纯函数模块，不在本文件内）+ 本文件 `import { packBaselinePre, unpackBaselinePre, baselineSamePre }`；② pull appliers 新增 `baseline` 分支（收到远端基线只落 baseline-offer.json，不换库）；③ 三个引擎方法 `uploadBaselinePre` / `readBaselineOfferPre` / `applyBaselineOfferPre` + `resolvePathsSyncForBaseline`；④ 新增 1 条路由 `API.teamBaseline`（单路由 + body.action，刻意不拆 4 条）；⑤ 装配层 `requestKinds` 加 `'baseline'`（不扩则 supportedKinds 过滤掉 baseline ⇒ 远端基线永远拉不到）。判据意图不变（index.js 不得无痕漂移）。★原注 R166（2026-10-28）：1331095 -> 1338513（Δ+7418）。★归因（可复算）：注入档位 P0/P1/P2 批量修复 —— ①D1 保真判据加 _stepGrantedSeq；②D4 完整档白板预算改 injectBudgetChars；③D5 规则段按档位裁剪（isRulesFullTierPre 重定义 + 内联接线 + 删单档硬编码）；④D6 renderSlimSnapshotPre 改 stateFor；⑤D10 三处 gap fallback 统一常量。★R162（2026-10-28）：1328912 -> 1331095（Δ+2183）。★归因：探针从「被 if(stP && okNum(turn) && okNum(step)) 三层条件包裹」上移到 **handler 最外层**，无条件记录。用户重启后 R161 探针仍无输出，定位为三层条件任一不满足即静默不写盘。真执行验收：vm 抽片段跑通（payloadKeys/turn/step/msgsLen/cwdKeyEqual 均正常）。★R161（2026-10-28）：1328963 -> 1328912（Δ-51）。★归因：R160 探针用了 `require('node:fs')`，但 package.json type=module ⇒ **ESM 无 require** ⇒ 抛 ReferenceError 被外层空 catch 吞掉 ⇒ 探针永不写文件（用户重启后 artifacts 无该文件，实证）。改为模块顶部已导入的 `appendFileSync`。真执行验收：vm 抽片段+假 agent 跑通，写出 cwdKeyEqual/rows 正常。★R160（2026-10-28）：1326552 -> 1328963（Δ+2411）。★归因（可复算）：把 R159 的「原地过滤块」换成「只读诊断探针」—— 因实测原地改 payload.messages 无效（宿主用 decision.messages），需先取证 pre-step 内真实 cwd 与 source 形状，再改 reject 方案。纯诊断、无行为变化。★R159（2026-10-28）：1324701 -> 1326552（Δ+1851）。★归因（可复算）：①新 import ./hub-message-filter.js（+2 行）；②pre-step 内新增记忆中枢 agent-message 过滤块（约 +1,600 字符含注释）；③上一版临时探针块替换为正式接线（净变小）。还原 ①② ⇒ 精确回到 1324701。★R158（2026-10-28）：1323664 -> 1324701（Δ+1037）。★归因（可复算）：①lib/index.js 新 import ./subagent-prompt-guard.js（+3 行）；②_runSubagentOnce 两条启动路径（主路径 + UNKNOWN_MODEL 回退路径）各把 `text` 换成 `_guardedText` 并加护栏注释。还原这两处 ⇒ 精确回到 1323664。★R157（2026-10-28）：1317893 -> 1323664（Δ+5771）。★归因（可复算）：①P0 静态纪律补两节（四类感知何时写 Δ+1910 + 值得记正向判据）；②D1 sharedExperienceText 口径重写（userPercept.accepted/used → 事件 name+成果/doing，含表格头与标题行过滤）；③D3 新增 emotionalText 预计算（commitments+sharedGround）；④D3 消费端把 emotionalText 接进 _semParts。判据意图不变。原注：★R156（2026-10-27）：1317461 -> 1317893（Δ+432）。★归因（可复算，已验证）：把本次改动的那段（withMeta/withCheckpointQuad 开关 + 5 行说明注释）替换回原一行 `withMembers: true })` ⇒ IX.length 精确回到 1317461，Δ 100% 来自本批，无本次之外的漂移。判据意图不变（宿主 index.js 不得无痕漂移）。   // ★R155（2026-10-27）：1304358 -> 1317461（Δ+667）。归因见上一条 eq 描述（R5 注入接线 + recentClosedDays 配置键）。   // ★R154（2026-10-27）：1296924 -> 1304358（Δ+7434）。归因：白板/规则内联 + legacy 截流 + 文案。   // R153（2026-10-26 v5-P4）：1289548 -> 1296924（Δ+7376）。归因：内容档位化收尾 —— 规则段档位化（renderRulesSlimPre + F4 走摘要）+ 画像段档位化（运行档/LEGACY 不投）+ F7 挂机代位补偿（decideHangCompensatePre 纯函数 + 累计 token 判定 + 授予分支 + 外层档位接线）   // R152（2026-10-26 v5-P3）：1277242 -> 1289548（Δ+12306）。归因：按档位差异化内容 —— 新增 INJECT_TIERS 枚举 + LEGACY 档 + decideInjectTierPre/planSpecForTierPre 两纯函数 + 渲染层内联 _T/_planSpec + semantic-recall 段 + fullInjectSemanticChars 键 + sharedExperienceText 预计算   // ★R151（2026-10-26 v5-P2）：1269644 → 1277242（Δ+7598）。归因：F1 口径由 250k 累计改为水位百分比阈值（25/50）—— 删 fullInjectTokenGap、加 fullInjectWaterPct、新增 parseWaterPctThresholdsPre + decideWaterPctFirePre 两纯函数、注入侧接入水位判定、设置页三面加控件与三语文案。原注释：R150   // ★R150（2026-10-26 v5-P1）：1263158 → 1269644（Δ+6486）。归因：T2 六配置键 + T4 两键（含设计注释）+ truncatePlanBySections 新函数（约 2400 字符）+ 调用点改造。原注释：R138（本版）lib/index.js **归一化 LF 长度**（登记值，= readFileSync().replace(/\r\n/g,'\n') 之后的字符数，NOT 文件字节数）；R138 = v4-C2 真缺陷修复（slimEventT1）+ i332 产品侧删 3 处冗余 resolvePaths
// ★2026-11-21: the prior U3a-2 registration was stale before this cooldown update.
//   HEAD measured 1,652,347 chars / 6A01ADFE83DE9512; current is 1,652,400 / 8DFC4449DF6F5F1A.
//   The +53 delta is the delivery-cooldown config key and clarified decision-cooldown comments in DEFAULT_CONFIG.
// ★2026-11-22 B3-EV: 1,652,400 / 8DFC4449DF6F5F1A → 1,653,539 / 1355F758DB6D182A (this suite's actual).
// ★2026-11-22 B3-CO: 1,653,539 / 1355F758DB6D182A → 1,654,767 / 0961A35399610918 (this suite's actual).
// ★2026-11-22 U3b: 1,654,767 / 0961A35399610918 → 1,659,893 / B7EA2D44AC5558E7 (this suite's actual).
// Batch 4.4: diagnostic summary directory and real byte count, measured by this suite.
// Batch 4.2: scope routed through the procedure writer, measured by this suite.
// Batch 4.1: person portrait sources, measured by this suite.
// D4-1: global summary read tool, measured by this suite.
// ★2026-11-23 Batch 5 B: 1,661,993 / 51FE1E5B7EDC927C → 1,665,509 / 969B3A6FFC4F390C → 1,667,663 / 69103175A5221C57 (corrective wording, workspace and frame boundary).
// 2026-11-23：迁移执行者身份、范围与补写接线。其余锁定项不变。
// #582 changes pre-step recipient handling. E3c measured 1665606 normalized characters.
// ★R202（2026-12-13 · 3.4.10 发布候选重钉）：sha16 4375E969C5BFD29A -> EF7055A5D616C7E4；
//   登记长度 1699276 -> 1702367（Δ +3091）。归因（可复算，唯一漂移源全在 lib/index.js 手写区）：
//   ① #606 取消/终态结算共用 state 锁：_finishUpgradeJobLockedPre 的 fail-closed 读 + identityGuard/finalizeGuard + commitGuard，
//      cancelUpgradeJobPre 同锁；本树路由数仍 87（upgrade-cancel 属 preview 线，发布候选未引入）；
//   ② #604 typed 结算：runSubagentOutcomePre 与 runSubagent 共用 _promptKey + _runSubagentOnce(typed=true)；
//   ③ #603 有限折叠 + #605 静默工作台 + #602-A 空 switchId 守卫。判据意图不变（宿主 index.js 不得无痕漂移）。
//   复算命令见 docs/internal/RELEASE-3410-CANDIDATE.md
// 2026-12-13 round-two candidate; suite LF-normalized IX reader actual = 1699276.
// Delta is the reviewed P0 adapter/probe plus host plan-redraw, bounded continuation-fold and quiet-workbench wiring in lib/index.js.
// ★2026-12-19 同批重钉（与上方 sha16 同源同批）：1703555 -> 1709723（Δ +6168）。
// ★2026-12-23 重钉（DSH 0.4 workspace path 回归修复）：1720299 -> 1721846（Δ +1547）。归因：workspaceDirOf + _workspaceDirOf 与 8 处调用点接入（含注释），字符数由本守卫 actual 读出。
// ★2026-12-24 重钉（#616/#618，含 GPT 终审严格 turn/end 闭合、recall 覆盖告警前置与根目录单次 readdir）：1721846 -> 1732258（Δ +10412），字符数由本守卫 actual 读出（IX = lib/index.js LF 归一化）。
// 2026-12-26 重钉：去静态 dsh-llm 裸依赖（发布包普通用户安装零 ERR_MODULE_NOT_FOUND）+ 一次性唤回条数/待办提醒移出主快照（改走 pre-step 独立 auto-memory 消息），消除精简帧 2424↔2514 横跳重发。
// V2 更新（2026-12-26）：原长度 1782115，现更新为 1869318（Memory V2 主控 + 接续三档合入后 LF 归一化实测长度，与上方 sha16 同源同批）。
// ★2026-12-28 round3 C 重钉：debugInfo 仅在 memoryDeliveryDiagnostics=true 时读取 Session append 计数；主快照链不变。
//   本套件 IX 复算：1742461 -> 1743362（Δ +901），sha16=CE01100E8D0976C8；含 dormant-field 兼容说明，导出/工具/路由锁保持原值。
const BASELINE_DEBT_R153_CHARS = 1777056 // 重钉：memoryToolSet lite 提示词条件化（PR #630）+ E2 诚实 ack 文案（按 E3c actual，本套件 IX 口径复算 1776908 -> 1777056）
eq(IX.length, BASELINE_DEBT_R153_CHARS,
  'E3c ★实际长度必须等于登记长度（防「锁定了一个陈旧读数」）：实际 ' + IX.length + ' 应 = ' + BASELINE_DEBT_R153_CHARS)
// ★2026-10-08 R1 重钉（R87 → R88）：lib/index.js **有意演进** —— R1 收口修 issue #174：
//   #258 的发送出口包装（`engine._teamFetch = async (...) => ...`）是个**裸箭头函数**，
//   把原 teamFetch 的属性面 `dispose/describe/readToken` 全部丢掉 ⇒ 卸载路径的
//   `typeof engine._teamFetch.dispose === 'function'` 恒假、在途请求的 AbortController 永不
//   abort（issue174 的 dispose 断言实测抓到）。改为把这三个属性从 rawFetch 搬到包装体上。
//   判据守恒：路由数 71 不变、依赖面 {} 不变（未新增/删除路由）。
//   守卫语义不变：仍锁「宿主 lib/index.js 归一化 LF 后的 sha256 前 16 位大写」这一基线常量，只更新被锁的字节值。
//   （重钉值 70C221D02149DF15 由**本套件自身的剥离表达式**复算得出：本文件第 23 行 IX 的 sha256 前 16 位大写。）
// ★2026-09-28 计数演进：67→68（新增 skin-library-fetch，见 E3 同批）。语义保留：仍锁路由数不漂移。
// ★E4 重钉（2026-11-04 preview bug 修复批）：83 -> 84（Δ +1）。
// ★归因（已实测，不是产品缺陷）：新增的是 API['upgrade-workspaces'] 路由 ——
//   它在 git diff 里显示为 `+`，属**工作树既有 WIP**（上轮 P9 记忆整理向导），
//   不是本批修复引入（本批 lib/index.js 的 8 处改动全部不碰路由注册表）。
//   核算法：HEAD(b989a5f9) 计数 = 83；workspace = 84；差 1 = 唯一新增 key 'upgrade-workspaces'。
//   ⇒ 判据意图不变（路由总数不得无痕漂移），仅按实测重钉。
eq(cnt(IX, "path: API[") + cnt(IX, 'path: API.'), 89, 'E4 ★路由数守恒 = 89（旧基线 86 + P1 delivery-preview 1 + #606 upgrade-cancel 1 + delivery-history 1）')
console.log('lib/client.js ' + Buffer.byteLength(SRC, 'utf8') + 'B / CRLF ' + (SRC.match(/\r\n/g) || []).length + ' / sha16 ' + createHash('sha256').update(SRC).digest('hex').slice(0, 16).toUpperCase())
console.log('PASS ' + p + ' / FAIL ' + f)
fails.forEach((x) => console.log('  FAIL: ' + x))
process.exit(f === 0 ? 0 : 1)
