// 统一记忆写入提示词政策模块（纯函数、零 IO、无副作用）。
// 作为 static 规则段、full 铭文、slim 铭文与 memory_event / memory_log / memory_note 工具描述及帧规则的单一文案来源。

export const PROMPT_POLICY_MODES = Object.freeze(['unified', 'compat', 'legacy'])

const LEVELS_PRE = Object.freeze(['static', 'full', 'slim', 'tool'])
const FALLBACK_MODES_PRE = Object.freeze(['inbox', 'reject', 'legacy'])
const PROJECTION_MODES_PRE = Object.freeze(['event_views', 'hybrid_views', 'legacy_files'])

export function normalizePromptPolicyModePre(v) {
  return PROMPT_POLICY_MODES.includes(v) ? v : 'unified'
}

function normalizeLevelPre(v) {
  return LEVELS_PRE.includes(v) ? v : 'static'
}

function normalizeFallbackModePre(v) {
  return FALLBACK_MODES_PRE.includes(v) ? v : 'inbox'
}

function normalizeProjectionModePre(v) {
  return PROJECTION_MODES_PRE.includes(v) ? v : 'event_views'
}

function optsObjectPre(opts) {
  return opts && typeof opts === 'object' ? opts : {}
}

// 核心 7 条：static / full / slim（含 tool 与 compat）逐字共享，保证详略不同但核心规则完全一致。
export const POLICY_LINES_V2 = Object.freeze([
  '① 按上方五步顺序执行，任务归属明确时用 memory_event(action="append", eventId, checkpoint={kind,text,idemKey?}) 写事件进展（同一进展合成一条，重试复用 idemKey）；事件四段 sections={goal,doing,deadend,next}（goal 目标、doing 当前进展、deadend 已试失败方案与原因、next 下一步）反映当前状态而非历史累积，实质变化时用 action="set" 或随 append 只传变化字段更新，close 前检查 next 仍有未完成遗留事项则不关。',
  '② 归属未明时不瞎猜最近事件、不新建空壳任务，也不把正常任务进展丢进收件箱：先 memory_recall(scope="events", query="关键词") 查事件（query="" 枚举全部状态，返回条数受 limit 限制），独立新任务用 create 建卡后 append；查 Inbox 用 memory_recall(scope="inbox", query="")（单条原文 expand="rec_xxx"），认领用 memory_event(action="append", eventId, inboxRecordId="rec_xxx")（同一对 ID 重试幂等，绝不重调 memory_log）。',
  '③ 在 event_views/hybrid_views（非 legacy_files）下，日报、交接账本、PLAN 白板是从事件渲染的投影（文件按需派生、磁盘可能滞后），不要手写 memory_note(kind="handoff") 账本，也不手写覆盖 memory_note(kind="plan") 正文；projectionMode="legacy_files" 时 handoff 仍按当前配置走 R4 维护文档或旧账本，PLAN 的手写更新仍须按版本做 CAS。',
  '④ 长期稳定的项目约定与可复用结论写 memory_note(kind="note", action="append")（仅明确整体替换且已读原文时用 action="replace"）；跨项目个人偏好/硬规则在用户明确要求时写 memory_user 或 memory_rules（改/删前先 op="list" 取 index 和 expect）。',
  '⑤ 出处与溯源：origin 由宿主按可信信息自动记录（并非每条都有原话坐标），日常记事件无需手填 quoteLine/bytes/sha256；quoteRef/rel/sourceRef 仅在有依据时选填。需维护文档或手写更新白板时按契约使用真实 documentId 和相应 expectedRevision，不要编造。',
  '⑥ 四类感知（userPercept/agentTrace/sharedGround/commitment）只在实质性进展、用户明确表态或作出承诺时顺手写，纯读取、纯等待、重复确认不写（userPercept 只有 stage=accepted/used 进用户画像，authorResponse 是 kind 不是 stage）；可复用多步流程用 memory_procedure 写技能库。',
  '⑦ 以工具回执判断实际落点（未认领的收件箱随记不能说成已进事件；文件投影失败不重复追加事件检查点），调用任何记忆写工具（含 memory_event）后在回复正文简短告知用户记到了哪件事（事件名/id 或收件箱落点）。'
])

// 写记忆五步顺序 SOP（用户裁定：「给它写个一二三四的待办，让它按顺序办」）。
// 所有非 legacy 写入规则统一置于 POLICY_LINES_V2 之前的最显眼位置；纯函数、零 IO。
export const WRITE_SOP_STEPS_V1 = Object.freeze([
  '第 1 步 · 定归属拿 eventId：先看注入事件卡的 #evt_xxx，没有就 memory_recall(scope="events", query="任务关键词") 查（或 query="" 枚举）。三选一：(a) 属于已有任务 → 拿 eventId 进第 2 步；(b) 确认是独立新任务且查不到 → memory_event(action="create", name="≤80字", summary="≤400字", sections={goal,doing,deadend,next})，从回执「事件已建立: evt_xxx」拿新 ID 进第 2 步；(c) 仅确实不属于任何具体任务的零散琐事、或查两轮仍无法判断归属，才走第 4 步兜底；禁止把正常任务进展丢进收件箱。',
  '第 2 步 · 写检查点 append：调 memory_event(action="append", eventId="evt_xxx", checkpoint={kind:"progress", text:"完成了什么+验证结果/文件路径/数字", idemKey:"会话内唯一短串"})（或顶层 text）。踩坑写 kind:"deadend"（方案→失败原因+关键报错词）；用户拍板/纠正可顺手带 userPercept 或 agentTrace（仅实质进展写）。写完 memory_event 不要再补写一遍 memory_log。',
  '第 3 步 · 同步四段与状态：做到哪了/卡点/下一步变了时，在第 2 步 append 顺带传 sections:{doing,deadend,next}（只传变化字段），或 action="set" 改 sections/summary（结论变了更新 summary ≤400字）。next 还有未完成事项绝不 close；目标真达成或用户叫停才 action="close"（先更 summary 并带非空 outcome）。',
  '第 4 步 · 长期沉淀与兜底分流（只写跨会话价值）：长期约定/架构决策 → memory_note(kind="note", action="append")；跨项目硬规则/用户明确要求记住的偏好 → memory_rules(op="add", content)（改删先 op="list" 拿 index+expect）；可复用流程 → memory_procedure（默认 write 进审批）。',
  '第 5 步 · 核对回执并正文告知：回执确认写进事件（evt_xxx / 已追加）才算「已记入事件」；若进了收件箱必须如实告知「进了收件箱待认领」并附 rec_xxx。在回复正文末尾一行说明记到哪（如「已记入事件 #evt_xxx」）。',
]);

export function buildWriteSopTextPre(opts = {}) {
  const o = optsObjectPre(opts);
  const pm = normalizeProjectionModePre(o.projectionMode);
  const fb = normalizeFallbackModePre(o.fallbackMode);
  const projLine = pm === 'legacy_files'
    ? '当前 projectionMode="legacy_files"：handoff 按 R4 维护文档或旧账本契约写，PLAN 带 expectedRevision 更新。'
    : 'projectionMode=' + pm + ' 下禁止手写 memory_note(kind="handoff") 账本、禁覆盖 memory_note(kind="plan") 正文（由事件投影）；刷新白板用 memory_note(kind="plan", fromEvents=true)。';
  const fbLine = fb === 'reject'
    ? '兜底（fallbackMode=reject，仅确实无归属非新任务）：不写盘，先问用户归属。'
    : fb === 'legacy'
      ? '兜底（fallbackMode=legacy，仅确实无归属非新任务）：memory_log(note, dryRun:true) 预检归属。'
      : '兜底（fallbackMode=inbox，仅确实无归属非新任务）：memory_log(note) 进收件箱后拿 rec_xxx 当场用 memory_event(action="append", eventId, inboxRecordId) 认领，绝不丢着不管。';
  return [
    '写记忆五步顺序（严格按 1→2→3→4→5 执行，不要跳步）：',
    WRITE_SOP_STEPS_V1[0],
    WRITE_SOP_STEPS_V1[1],
    WRITE_SOP_STEPS_V1[2],
    WRITE_SOP_STEPS_V1[3] + projLine + fbLine,
    WRITE_SOP_STEPS_V1[4],
  ].join('\n');
}

// legacy 档：整理自原 renderMemoryStatic 写入段核心行，供一键切回旧提示词行为。
const LEGACY_WRITE_RULES_PRE = [
  '- 会话开始:若任务与历史工作/历史决策相关,先回顾以上记忆;遇到不熟悉的代码、领域或项目时,主动调用 memory_recall 检索本机所有 AI 工具的历史记忆,不要凭空猜测。',
  '- 完成实质性工作后立即调用 memory_log 追加今日日志(append-only,绝不覆盖):建/改应用、修 bug、写文档、重构、技术选型、用户约定或偏好。',
  '- progress 与 memory 一起写:写日志的同时,把有跨会话长期价值的内容一并写入记忆——跨项目规则 → memory_user,仅本项目 → memory_note。',
  '- **交接与白板(长任务续命)**:阶段产出或方向变化时,调用 memory_note(kind=handoff) 写四段式交接账本（任务状态/目标/已试方案与失败原因/进度与下一步）;白板 PLAN.md 在骨架或理解发生实质变化时用 memory_note(kind=plan) 重写,更新前先 memory_read(kind=plan) 并携带 expectedRevision。',
  '- **★情境化记忆(四类感知)——写事件时顺手填**:userPercept（stage=accepted/used，kind 含 preference/state/unfinished-goal/authorResponse）· sharedGround · commitment · agentTrace。只在实质性进展时写，纯读取/纯等待/重复确认不写。**不知道归属事件就 memory_event(action=create) 新建,宁建勿挂。**',
  '- **记忆操作必须在正文可见(摘要链)**:调用 memory_log/note/user/reflect 更新记忆后,必须把结果写进本轮回复的正文文本;用户明确要求长期记住:跨项目规则 → memory_user;仅本项目 → memory_note。'
].join('\n')

// slim 骨架：归属闭环、Inbox 查/认领、三种 fallbackMode 去向、不写手写账本/覆盖 PLAN、感知时机。
const RULES_COMMON_SLIM_PRE = [
  '· 归属与 Inbox 骨架：先按五步顺序定 eventId（归属不明先 memory_recall(scope="events") 查，独立新任务 create）；收件箱非日常主路径，查收件箱用 memory_recall(scope="inbox", query="")，认领用 memory_event(action="append", eventId, inboxRecordId="rec_xxx")，不要重发 memory_log。仅确实无归属时按 memoryWriteFallbackMode 处理：inbox 调 memory_log(note) 并当场认领（核对语义候选建议）、reject 不写并先向用户确认归属、legacy 走旧归属兜底。四类感知只在实质进展写（纯读取/纯等待/重复确认不写），close 需非空 outcome。',
  '· 精简底线：在 event_views/hybrid_views 下不写 memory_note(kind="handoff") 手写账本、不覆盖 memory_note(kind="plan") 白板正文，close 前确认 next 无未完成遗留。'
].join('\n')

// static 补充段：在 slim 骨架上展开字段与项目知识维护要点。
const RULES_STATIC_DETAIL_PRE = [
  '· 事件四段与总览：sections={goal,doing,deadend,next} 是当前状态（goal 目标、doing 当前进展、deadend 失败方案与原因、next 可执行下一步），用 action="set" 只传变化字段或在支持的实现里随 append 同次携带；checkpoint 内 goal/state/dead/next 可选填当次快照。summary（≤400字）代表 L0 总览，目标或结论变化时同步更新。',
  '· Inbox 闭环细节：未归属随记进收件箱后插件给出语义候选建议，核对正确再认领；认领只配 eventId 与 inboxRecordId（同一次认领重试沿用同一对 ID），已认领记录不会重复入箱；查随记原文用 memory_recall(scope="inbox") 按返回的记录 ID 展开（expand="rec_xxx"），query 可省。',
  '· 项目笔记与规则维护：memory_note(kind="note") 默认 append，replace 前须已读完整原文；结论失效用 supersedes（有后继）或 retract+retractReason（撤回错误）、误标用 restore。memory_rules 改/删先 op="list" 拿当前 index 与 expect 防误删。'
].join('\n')

// full 补充段：完整展开归属/兜底、事件 close/暂停、投影与 legacy_files 分流、感知形状与语体。
const RULES_FULL_DETAIL_PRE = [
  '· 归属与 Inbox 全流程：先 memory_recall(scope="events", query="关键词") 查事件（query="" 枚举全部状态，返回条数受 limit 限制），确认真实 eventId 再 append；确实找不到对应任务才按 fallbackMode 走：inbox 下 memory_log(note) 暂存进收件箱（附语义候选建议，不自动建事件、不写日报文件），拿到 rec_xxx 核对后用 memory_event(action="append", eventId, inboxRecordId="rec_xxx") 认领（重试同一对 ID 幂等，绝不重调 memory_log 重发原文）；reject 下不写任何文件，先向用户确认归属，只有确认是独立任务才 create；legacy 下按标识层与词袋兜底匹配并回执归属结果（可先 dryRun:true 只读预检）。',
  '· 事件状态与收口：action="create" 仅在确认独立新任务时用（name ≤80字）；append/set/close 除 create 外均须真实 eventId，closed 事件不能再 append。status="paused" 时需非空 pausedReason；close 需非空 outcome，close 前先 set 最终 summary 把成果写进总览，并检查 next 是否还有未完成或待移交事项（有则不 close）。',
  '· 投影与文件分流：projectionMode 为 event_views（事件视图）或 hybrid_views（事件为主、另导出只读视图，视图保存失败不重复写事件）时，日报/账本/白板以事件为准、文件可能滞后，不手写账本或覆盖 PLAN；确需刷新白板投影可用 memory_note(kind="plan", fromEvents=true) 由事件渲染。projectionMode === "legacy_files" 时，R4 开启时 handoff 走维护文档（传真实 documentId+expectedRevision 更新，首建用 documentId+createDocument:true+eventId；也可由 maintenanceTopic 确定文档身份）；R4 关闭时 handoff 按旧账本契约追加。plan 手写须先 memory_read(kind="plan") 取 expectedRevision 并保留原有卡片锚点注释。',
  '· 感知形状：userPercept={stage:retrieved|delivered|used|mentioned|accepted, kind:preference|state|unfinished-goal|authorResponse, text}（只有 accepted/used 进画像，其余是噪声）；agentTrace={action,result?,wasRefuted?}；sharedGround={claim,confirmedBy?,correction?}（双方真对齐才写）；commitment={promise,boundary?,state:open|kept|dropped}。',
  '· 值得记与语体：代码/配置/文档改动且验证过、技术取舍、用户新裁定/偏好、踩坑根因、可复算验证结果值得记；纯读取、纯等待、寒暄、一次性搜索结果原文不值得记。客观第三人称陈述、不记密钥；不要用递归列目录/搜索文件系统找记忆，查记忆走 memory_recall 与 memory_read，多步任务先 memory_procedure_list 查技能库。'
].join('\n')

export function buildWriteRulesTextPre(opts = {}) {
  const o = optsObjectPre(opts)
  const mode = normalizePromptPolicyModePre(o.mode)
  const level = normalizeLevelPre(o.level)
  // ★PR #630 review 补丁：lite 工具集下 memory_procedure_list 未注册，
  // 写入规则文案不得引导模型调用它（默认 lite 未传/false 时输出逐字节不变）。
  const lite = o.lite === true
  if (mode === 'legacy') {
    return '[记忆写入纪律 — legacy 回滚档]\n' + LEGACY_WRITE_RULES_PRE
  }
  const head = mode === 'compat'
    ? '[记忆写入规则 · compat]（事件优先，同时保留 memory_log 日志入口）'
    : '[记忆写入规则 · unified]（事件进展以事件为准，文件按当前投影配置处理）'
  const coreText = POLICY_LINES_V2.map((ln) => ln).join('\n')
  const compatCommon = mode === 'compat'
    ? '\n· 兼容日志路径：已知归属也可调 memory_log(note, eventId) 记一条日志原料（kind 取 rule/preference/fact/todo），拿不准归属可先 memory_log(note, dryRun:true) 只读预检；事件仍是主索引，事件写成功后不必再补同文日志。'
    : ''
  let optsExtra = ''
  if (normalizeProjectionModePre(o.projectionMode) === 'legacy_files') {
    optsExtra += '\n· 当前显式指定 projectionMode="legacy_files"：文件按旧档维护：R4 开启时 handoff 依维护文档 CAS 契约写入；R4 关闭时按旧账本契约追加。手写 PLAN 先读当前 revision，传 expectedRevision 并保留原有卡片锚点注释。'
  }
  if (FALLBACK_MODES_PRE.includes(o.fallbackMode)) {
    const fbNow = o.fallbackMode
    const fbLine = fbNow === 'inbox'
      ? 'inbox（未归属 memory_log(note) 暂存收件箱，附语义候选建议，核对后用 inboxRecordId 认领）'
      : fbNow === 'reject'
        ? 'reject（未归属不写入、不落盘，先向用户确认归属 eventId）'
        : 'legacy（未归属走旧标识/词袋兜底归属并回执结果，可先 dryRun:true 预检）'
    optsExtra += '\n· 当前 memoryWriteFallbackMode=' + fbLine + '。'
  }
  const sopText = buildWriteSopTextPre({ projectionMode: o.projectionMode, fallbackMode: o.fallbackMode })
  const slimText = head + '\n' + sopText + '\n' + coreText + '\n' + RULES_COMMON_SLIM_PRE + compatCommon
  let outText
  if (level === 'slim') outText = slimText + optsExtra
  else {
    const staticText = slimText + '\n' + RULES_STATIC_DETAIL_PRE + (optsExtra ? '\n' + optsExtra.replace(/^\n/, '') : '')
    if (level === 'static') outText = staticText
    else if (level === 'tool') outText = staticText + '\n提示：工具调用前核对参数约束（除 create 外均需真实 eventId；close 需非空 outcome；status=paused 需非空 pausedReason；可用 memory_log(note, dryRun:true) 只读预检归属）。'
    else outText = staticText + '\n' + RULES_FULL_DETAIL_PRE
  }
  // ★lite 条件化放在**最终文本**上：memory_procedure_list 引导句位于 RULES_FULL_DETAIL_PRE（full 档才拼装），
  // 放在 slimText 上会漏。默认（lite 未传/false）不做任何替换，输出逐字节不变。
  if (lite) {
    outText = outText.replace('多步任务先 memory_procedure_list 查技能库。', '多步任务跑通后直接 memory_procedure 写入技能库。')
  }
  return outText
}

// 原 memory_event 工具描述（legacy 回滚用）
const LEGACY_EVENT_DESC_PRE = '事件记忆（v4）：把一段工作按「事件」容器记录，而不是散落的日志行。★事件是 append-only：checkpoints 只能追加、不能改不能删；只有 name/summary/outcome/skillRef/status/pausedReason/sections 这 7 个字段可 set。★写完检查点后不必再写一遍 memory_log（事件已承载）。\naction 五选一：\n· create：建事件。必填 name（≤80字）；可选 summary（≤400字）、sections{goal,doing,deadend,next}、constraints。返回 evt_xxxxxxxx。\n· append：加检查点/约束/四类感知。checkpoint={at?,kind(如 progress/deadend/state),text(必填),sourceRef?,panels([{kind,text}]，kind 取 state|log|deadend|next|userPercept|commitment),idemKey(强建议，防重试重复)}。\n· set：改可变字段（name/summary/outcome/skillRef/status/pausedReason/sections）。★四段每次变动必重写（反映当前，非历史累积）。\n· close：收口事件，必填 outcome（成果是什么）。close 前先 set 一次 summary 把成果写进总览；只在事情真的结束（目标达成/用户叫停/确认放弃）时 close，仍有未完成项或下一步不要 close。\n· rename：只改标题，id 不变。\n★id 形如 evt_<8hex>。除 create 外均需 eventId。closed 事件不能再 append。★不确定事件归属时先 create 新事件，不要硬塞进旧事件。\n★append 可填四类感知 userPercept/agentTrace/sharedGround/commitment（只在实质性进展时写）；溯源字段 quoteRef/quoteLine 等可选。'

export function buildMemoryEventDescriptionPre(mode = 'unified') {
  const m = normalizePromptPolicyModePre(mode)
  if (m === 'legacy') return LEGACY_EVENT_DESC_PRE
  const lines = [
    '事件记忆（进展与四段真相源）：checkpoints 为 append-only（只能追加）；事件头字段用 set 更新；append 可顺带更新 summary、sections。id 形如 evt_xxxxxxxx（8 位 hex），写完不必重复 memory_log。',
    'action 五选一（除 create 外都须传真实 eventId，closed 事件不能再 append）：',
    '· create：确认独立新任务才建（归属不明先查，不建空壳），必填 name（≤80字），建议给 summary（≤400字）与 sections={goal,doing,deadend,next}；可选 constraints 字符串数组，idemTag 通常仅用于稳定导入幂等。',
    '· append：向 eventId 追加检查点或感知，传顶层 text 或 checkpoint={kind,text,idemKey?,panels?}（建议 idemKey 去重）；也支持顶层 summary（≤400字）与 sections={doing,...} 增量更新（只改所给字段）。checkpoint 内 goal/state/dead/next 是当次快照（选填），当前四段优先用 sections。',
    '· 认领 Inbox：只配 eventId + inboxRecordId="rec_xxx"（不带 text/checkpoint），重试沿用同一对 ID 幂等，不要重调 memory_log。',
    '· set：改可变字段（name/summary/outcome/skillRef/status/pausedReason/sections 等，至少一项）。status 设为 paused 时必须提供非空 pausedReason；四段反映当前状态，何时重写由实质变化决定，summary 可随时改、随时加。',
    '· close：收口事件，必须提供非空 outcome（成果是什么），先 set 最终 summary；close 前检查 next，仍有遗留或未完任务【不要 close】，只在目标达成/用户叫停/确认放弃时用。',
    '· rename：只改标题（需 eventId 与非空 name），id 不变。',
    '归属与溯源：用 memory_recall(scope="events", query="") 枚举或关键词查任务，不猜最近事件。origin 由宿主按可信信息记录，quoteRef/quoteLine/rel 选填，不必手填 sha256/bytes。',
    '四类感知（仅在实质性进展时顺手带：算=新结论落地/验收结果/交付物落盘/用户裁定，不算=纯读取/纯等待/重复确认）：',
    '· userPercept 人类侧观察 {stage,kind,text}：stage 取 retrieved（被检索到）/delivered（已投递）/used（真用上）/mentioned（被提到）/accepted（用户确认），只有 accepted/used 会进用户画像段（其余是噪声）；kind 取 preference/state/unfinished-goal/authorResponse（作者回应，含同意/否定/纠正/补充/拍板，是 kind 不是 stage）。示例1：{stage:"accepted",kind:"preference",text:"反对长候选清单"}',
    '· agentTrace 你做了什么 {action,result,wasRefuted}：示例2：{action:"改锁重试",result:"压测全过",wasRefuted:false}（被推翻时标 wasRefuted:true）',
    '· sharedGround 共识 {claim,confirmedBy,correction}（双方真对齐才写）；commitment 承诺 {promise,boundary,state}，state 取 open/kept/dropped。例 {promise:"不推远端",state:"open"}',
  ]
  if (m === 'compat') {
    lines.push('兼容提示：拿不准 eventId 可先 memory_recall(scope="events") 查，或用 memory_log(note, dryRun:true) 只读预检。')
  } else {
    lines.push('正文转述：调用后请在回复正文简短说明记到了哪个事件（含 #eventId）。')
  }
  return lines.join('\n')
}

const LEGACY_LOG_DESC_PRE = '向**本项目记忆目录**（集中式，默认 `~/.dsh/memory/workspaces/<工作区>/`）的今日日志 `YYYY-MM-DD.md` 追加一条工作记录(append-only,自动建目录/文件)。★不要去工作区下的 `.dsh-memory/` 找文件。完成实质性工作(改代码/修 bug/写文档/重构/技术选型/用户偏好约定)后必须调用;有跨会话长期价值的内容在同一轮内一并写入记忆(memory_note 项目/ memory_user 跨项目)。若本次工作让白板或账本所述与现状不符，可顺带调用 memory_note(kind=plan/handoff)。调用后必须在本轮回复正文中向用户转述一句。归属判据：已知 eventId 显式传（注入面事件卡/目录里的 #evt_xxx）；不传时按 L1 标识层（issue/task/PR/sha/evt）与词袋兜底自动判定归属并在回执三态回告（已挂/已新建/未自动归属）；拿不准先 memory_log(dryRun:true) 只读预检。参数：note 必填（≤2000 字），date 缺省今天，kind 取 rule/preference/fact/todo，eventId 可选（传了不存在或已 closed 报错），dryRun=true 只预检归属不写盘。'

export function buildMemoryLogDescriptionPre(mode = 'unified', fallbackMode) {
  const m = normalizePromptPolicyModePre(mode)
  const fb = normalizeFallbackModePre(fallbackMode)
  if (m === 'legacy' && (fallbackMode === undefined || fb === 'legacy')) return LEGACY_LOG_DESC_PRE
  const head = '兼容/兜底入口（不是写事件进展的首选，append-only）：写任务进展请按五步顺序优先用 memory_event(action="create") 或 memory_event(action="append",eventId=...) 写事件。本工具 memory_log 仅在两种场景使用：①已确认属于某事件、想顺手记一条简短补充时显式传 eventId 调用（目标事件存在且未 closed 才会写入该事件，写失败绝不降级改投他处，事件已写后不要再用本工具补同文）；②确实无归属且非新任务的零散随记按下方 fallbackMode 兜底。参数：note 必填（简短一句话），date/kind 可选（kind 取 rule/preference/fact/todo），eventId 可选，dryRun=true 只读预检不写盘。'
  let noIdText = ''
  if (fb === 'inbox') {
    noIdText = '未传 eventId 时（当前 fallbackMode=inbox）：仅限确实无归属且非新任务的随记——写入未归属随记收件箱（unassigned 记录），不自动新建事件、不挂到最近事件、也不写日报/日志文件；有匹配时附带语义候选归属建议供核对。正常任务进展禁止走这里，应先 memory_recall(scope="events", query="...") 查 eventId 或 create 建卡后走 memory_event。若确需暂存收件箱，拿到回执 rec_xxx 与目标 eventId 后应当场用 memory_event(action="append", eventId, inboxRecordId="rec_xxx") 认领（同一次认领重试沿用同一 rec_xxx 与 eventId），不要重调 memory_log 重复写入。'
  } else if (fb === 'reject') {
    noIdText = '未传 eventId 时（当前 fallbackMode=reject）：直接拒绝写入，不落盘任何文件并提示需要 eventId。请先用 memory_recall(scope="events", query="...") 查到归属事件 ID 后重试；若确认是一件独立新任务，再用 memory_event(action="create", name=...) 创建事件后传 eventId。'
  } else {
    noIdText = '未传 eventId 时（当前 fallbackMode=legacy）：走旧版日志归属兜底——按标识层（issue/task/PR/commit sha/evt id）与主题词袋相似度在 active 事件中匹配，匹配不上会新建事件，并在回执中说明归属结果（已挂/已新建/未自动归属）；仍建议显式传 eventId 避免误归属。'
  }
  const r4Hint = '交接维护文档说明（memory_note kind=handoff）：R4 开启时维护文档有两种写法（①传 documentId + expectedRevision 做 CAS 就地更新；②传 documentId + createDocument:true + eventId 首建，绝不覆盖；未给 documentId 时用 maintenanceTopic 走确定性路径）；documentId 只能用注入面/面板实际给出的 id，不要编造。'
  return head + '\n' + noIdText + '\n' + r4Hint + '\n写入成功后请在回复正文简短告知用户记到了哪里（事件或收件箱）。'
}

// 原 memory_note 经典工具描述（legacy 回滚用，逐字取自原内联文案）
const LEGACY_NOTE_DESC_PRE = "更新当前项目长期笔记 —— **本项目记忆目录**（集中式，默认 `~/.dsh/memory/workspaces/<工作区>/`）下的 `MEMORY.md`(本项目专属的约定、决策、架构要点),或写交接白板。kind=note(默认):action=append 追加一段(自动带日期标题)/action=replace 整体替换(需先基于注入内容或 memory_recall 结果给出完整新内容),本项目笔记有**容量上限**(字符,设置项 noteCapacityChars,默认 24000);**超出时的行为**(你不需要自己控制长度,写就是):①先把较早内容交给 AI 折叠成要点(同一层 10 分钟内只整理一次);②整理失败则**整条原文**归档到本项目记忆目录下的 `archive/`(信息不丢);③整理后仍超才拒绝(正常不会发生)。kind=handoff:写一篇四段式交接账本(任务状态/目标/已试方案与失败原因/进度与下一步)到 handoff/,阶段产出或方向变化时用,给下一个上下文窗口续命;**账本/白板内容要落进面板看板泳道,须在标题或正文写 tag**:type:goal / type:state / type:dead-end / type:progress。kind=plan:先 memory_read(kind=plan) 获取版本再写入共享白板 PLAN.md(人能读的项目全貌规划图)。**首建亦可**——工作区若还没有白板,宿主已自动落了一版骨架,你理解全貌后直接整体重写成真内容即可;对项目全貌的理解发生实质变化时同样重写。旧版自动归档。**别把骨架留在那里当白板**。★白板判据 P-H1(硬性):重写后的 PLAN 必须含**至少 1 个 `## ` 顶层节、且该节正文 ≥20 个非空白字符**——只写标题+引言(没有任何成段的 ## 节)会被判据门拒绝。**结论失效时的两个通道(不要混用)**:supersedes=被更新结论取代(有后继);retract=**当时就做错了、直接撤回**(无后继,本身即教训)。**调用后必须在本轮回复正文中向用户转述:更新了什么**。\n★**kind=handoff 时可以「一次调用写完全部」**：四段账本 + 四类感知在**同一个原子事务**里落盘（不必再单独调 memory_event）。四个可选参数（见下）——**判断该写什么**：\n· **userPercept 用户侧观察**（写「这个人是什么样/在意什么/正处在什么情境」）：{stage,kind,text}。stage=retrieved(被检索)/delivered(被投递)/used(真用上)/mentioned(被提到)/accepted(用户确认)；kind=preference(偏好)/state(当前状态)/unfinished-goal(未完成目标)/authorResponse(作者回应：同意/否定/纠正/补充/质疑/拍板)。★只有 accepted/used 会进「用户画像」注入段，其余是噪声。**只在实质性进展时写**（新裁定、纠正、验收结果），纯读取/纯等待/重复确认不写。\n· **agentTrace 我做了什么**：{action,result,wasRefuted}。**只写有后续价值的动作**（改了什么、结果如何、是否被推翻），不写例行读取。\n· **sharedGround 已达成的共识**：{claim,confirmedBy,correction}。**只在双方真的对齐时写**（用户确认/拍板），单向陈述不算。\n· **commitment 我对用户的承诺**：{promise,boundary,state}。state=open/kept/dropped。**只写真的答应过的事**，不写计划或意图。\n★四者都**可选**：本次没有值得记的就都不传，不要为了填满而编。★与四段的区别：四段答「这件事到哪了」（工作状态），四类感知答「人/我/共识/承诺」（关系与情境）——两者互补，别互相复述。"

export function buildMemoryNoteDescriptionPre(opts = {}) {
  const o = optsObjectPre(opts)
  const mode = normalizePromptPolicyModePre(o.mode)
  if (mode === 'legacy') return LEGACY_NOTE_DESC_PRE
  const pm = normalizeProjectionModePre(o.projectionMode)
  const fb = normalizeFallbackModePre(o.fallbackMode)
  const r4On = o.ledgerDocEnabled === true
  const notePart = 'kind 必传。kind="note"：写项目长期笔记（MEMORY.md 稳定约定与可复用结论），content 必填，默认 action="append" 追加，仅在已读原文且明确整体替换时用 action="replace"（supersedes/retract 处理失效结论）。日常进展优先 memory_event。'
  let handoffPart = ''
  if (pm === 'legacy_files') {
    handoffPart = r4On
      ? 'kind="handoff"：projectionMode="legacy_files" 且 R4 开启（ledgerDocEnabled=true），走维护文档 CAS（handoff/documents/ 下）：更新带真实 documentId+expectedRevision，首建带 documentId+createDocument:true+真实 eventId（或 maintenanceTopic），id 不要编造。'
      : 'kind="handoff"：projectionMode="legacy_files"（R4 未开启），按旧路径新写四段时间戳账本（append-only，建议带真实 eventId，不传 CAS 参数）。'
  } else {
    const viewNote = pm === 'hybrid_views' ? '并另导出只读视图（可能滞后）' : '不新建时间戳账本文件'
    const noIdNote = fb === 'inbox'
      ? '无 eventId 按 inbox 档进收件箱，核对后用 memory_event(action="append", eventId, inboxRecordId) 认领。'
      : '无 eventId 按当前 ' + fb + ' 档不写文件，先确认 eventId。'
    const r4Note = r4On
      ? '带 documentId 等 R4 身份参数则走维护文档 CAS（首建 createDocument:true+真实 eventId，更新带 expectedRevision，勿编造）。'
      : 'ledgerDocEnabled=false（R4 关闭）时勿传 documentId/expectedRevision 等 CAS 参数（会被拒且不写入）。'
    handoffPart = 'kind="handoff"：projectionMode="' + pm + '" 下实际追加到 eventId 对应事件检查点（' + viewNote + '）。' + noIdNote + '带 eventId 可选给 idemKey/sourceRef/constraint。' + r4Note
  }
  const planPart = 'kind="plan"：fromEvents=true 从事件库重绘白板（无需 content 与 memory_read，服务端自动取当前 revision 做 CAS）。手写 content 覆盖只建议在 legacy_files 或用户明确要求时进行，须带 expectedRevision 并保留原有卡片锚点注释。回复正文简短说明更新结果。'
  return [notePart, handoffPart, planPart].join('\n')
}

export function buildRuntimeFrameRulesPre(opts = {}) {
  const o = optsObjectPre(opts)
  const mode = normalizePromptPolicyModePre(o.mode)
  if (mode === 'legacy') return ''
  const fb = normalizeFallbackModePre(o.fallbackMode)
  let fbText = ''
  if (fb === 'inbox') {
    fbText = 'inbox：仅确实无归属才 memory_log(note) 进收件箱，并当场用 inboxRecordId 认领（不补写原文）'
  } else if (fb === 'reject') {
    fbText = 'reject：未归属不落盘，先向用户确认归属或真实 eventId'
  } else {
    fbText = 'legacy：未归属走旧词袋兜底，可先 memory_log(note, dryRun:true) 预检'
  }
  return [
    '[收尾铭文 · 五步顺序] ①定归属：先看事件卡 #evt_xxx 或 memory_recall(scope="events") 查 eventId，独立新任务才 create；正常进展别丢收件箱。②写检查点：有实质进展/根因用 memory_event(action="append", eventId, ...) 并带 idemKey，不补写 memory_log。③同步四段：顺带更新 sections 的 doing/next/deadend，close 需非空 outcome 且 next 无遗留。纯读取、纯等待、重复确认不写。④分流：不写手写账本、不覆盖 PLAN 正文（由事件投影）；无归属按 fallbackMode（' + fbText + '）。⑤告知：按回执在正文说明记到 #evt_xxx 还是收件箱 rec_xxx。',
  ].join('\n')
}

export function buildWatermarkAdvisoryBodyPre(opts = {}) {
  const o = optsObjectPre(opts)
  const mode = normalizePromptPolicyModePre(o.mode)
  const pm = normalizeProjectionModePre(o.projectionMode)
  if (mode === 'legacy' || pm === 'legacy_files') return null
  return '上下文水位约 {pct}%(估算4字符≈1 token)。事件视图先用 memory_event(action="append",eventId,...) 写已验证进展/裁定/未决，四段只更变化、next 可执行；归属不明先 memory_recall(scope="events")。确认写入后「一键接续」到新会话：默认 compact_card 从关联活跃/暂停事件与最近用户原话预载短卡，免手写账本/旧仪式；no_ritual_carry 免仪式、用完整 carry(最多8000字)；仅 legacy_ritual 刷新旧账本/PLAN。独立子任务优先派子代理。'
}

export function buildPlanUpdateRequestBodyPre(opts = {}) {
  const o = optsObjectPre(opts)
  const mode = normalizePromptPolicyModePre(o.mode)
  const pm = normalizeProjectionModePre(o.projectionMode)
  if (mode === 'legacy' || pm === 'legacy_files') return null
  return '白板（PLAN.md）由事件自动投影，无需手写或覆盖正文。若项目目标/当前状态/下一步有实质变化，请用 memory_event 更新对应事件：memory_event(action="set", eventId, sections={...}) 只改变化的 goal/doing/deadend/next，或 memory_event(action="append", eventId, ...) 追加关键进展检查点；归属不明先 memory_recall(scope="events") 核对 eventId，无需手写 PLAN.md 或交接账本。'
}

// 每个提示注入通道共享的静态工具完整性收尾；不得放入日期、计数或会话态。
export function buildToolCompletenessFooterPre(opts = {}) {
  if (normalizePromptPolicyModePre(opts.promptPolicyMode) === 'legacy') return ''
  // lite 工具集下 memory_procedure_list 未注册，提示词不得引导模型调用不存在的工具。
  const procedureFlow = opts.lite === true
    ? '流程：memory_procedure 写入（默认 write 待批，成熟后 activate）。'
    : '流程：memory_procedure_list 查重；memory_procedure 写入（默认 write 待批，成熟后 activate）。'
  return procedureFlow + '日程：calendar_add 添加、calendar_list 查询。记事件：memory_event(action=create,name=...) 或 memory_event(action=append,eventId=...)；归属不明先 memory_recall(scope=events)。提案 memory_rules(op=proposals) 审批；规则改删前 op=list 带 index+expect。笔记 memory_note；详情 memory_read。'
}
