// 统一记忆写入提示词政策模块（纯函数、零 IO、无副作用）。
// 作为 static 规则段、full 铭文、slim 铭文与 memory_event / memory_log 工具描述的唯一文案来源。

export const PROMPT_POLICY_MODES = Object.freeze(['unified', 'compat', 'legacy'])

const LEVELS_PRE = Object.freeze(['static', 'full', 'slim', 'tool'])
const FALLBACK_MODES_PRE = Object.freeze(['inbox', 'reject', 'legacy'])

export function normalizePromptPolicyModePre(v) {
  return PROMPT_POLICY_MODES.includes(v) ? v : 'unified'
}

function normalizeLevelPre(v) {
  return LEVELS_PRE.includes(v) ? v : 'static'
}

function normalizeFallbackModePre(v) {
  return FALLBACK_MODES_PRE.includes(v) ? v : 'inbox'
}

// 核心 7 条：static / full / slim 三档逐字共享，保证详略不同但核心规则完全一致。
export const POLICY_LINES_V2 = Object.freeze([
  '① 任务归属明确时，用 memory_event(action="append", eventId, checkpoint={kind,text,idemKey?}) 写事件进展；四段 sections 有变化可同次带上，也可用 action="set" 传 sections 更新（四段反映当前状态，不是历史累积）。',
  '② 归属未明时不瞎猜最近事件、不为了写随记新建空壳任务：先用 memory_recall(scope="events", query="...") 查任务 ID（查不到时可 query="" 枚举事件）；仍无归属时按系统当前设置走未归属收件箱或拒绝确认，由系统/用户后续归并。',
  '③ 日报、交接账本、PLAN 白板都是插件从事件自动生成的只读投影视图，模型不再手写它们（不写 memory_note(kind="handoff")，也不手写 memory_note(kind="plan") 正文）。',
  '④ 长期稳定的项目约定与可复用结论写 memory_note(kind="note")（项目笔记）；跨项目个人偏好/硬规则写 memory_user 或 memory_rules（改删前先 list 取 index/expect）。',
  '⑤ 来源与出处由系统自动记录（origin 由宿主写入）：模型无需手填 quoteLine/bytes/sha256/expectedRevision/documentId，也不要编造这些值；quoteRef/rel/sourceRef 仅在有明确参考时选填。',
  '⑥ 四类感知（userPercept/agentTrace/sharedGround/commitment）只在实质性进展、用户明确表态或作出承诺时顺手写，纯读取、纯等待、重复确认不写；可复用多步流程用 memory_procedure 写技能库。',
  '⑦ 调用任何记忆写工具（含 memory_event）后，在回复正文简短告知用户记到了哪件事（事件名/id 或落点），不只停在工具回执。'
])

// legacy 档：整理自原 renderMemoryStatic 写入段核心行，供一键切回旧提示词行为。
const LEGACY_WRITE_RULES_PRE = [
  '- 会话开始:若任务与历史工作/历史决策相关,先回顾以上记忆;遇到不熟悉的代码、领域或项目时,主动调用 memory_recall 检索本机所有 AI 工具的历史记忆,不要凭空猜测。',
  '- 完成实质性工作后立即调用 memory_log 追加今日日志(append-only,绝不覆盖):建/改应用、修 bug、写文档、重构、技术选型、用户约定或偏好。',
  '- progress 与 memory 一起写:写日志的同时,把有跨会话长期价值的内容一并写入记忆——跨项目规则 → memory_user,仅本项目 → memory_note。',
  '- **交接与白板(长任务续命)**:阶段产出或方向变化时,调用 memory_note(kind=handoff) 写四段式交接账本（任务状态/目标/已试方案与失败原因/进度与下一步）;白板 PLAN.md 在骨架或理解发生实质变化时用 memory_note(kind=plan) 重写,更新前先 memory_read(kind=plan) 并携带 expectedRevision。',
  '- **★情境化记忆(四类感知)——写事件时顺手填**:userPercept（stage=accepted/used，kind 含 preference/state/unfinished-goal/authorResponse）· sharedGround · commitment · agentTrace。只在实质性进展时写，纯读取/纯等待/重复确认不写。**不知道归属事件就 memory_event(action=create) 新建,宁建勿挂。**',
  '- **记忆操作必须在正文可见(摘要链)**:调用 memory_log/note/user/reflect 更新记忆后,必须把结果写进本轮回复的正文文本;用户明确要求长期记住:跨项目规则 → memory_user;仅本项目 → memory_note。'
].join('\n')

export function buildWriteRulesTextPre(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const mode = normalizePromptPolicyModePre(o.mode)
  const level = normalizeLevelPre(o.level)
  if (mode === 'legacy') {
    return '[记忆写入纪律 — legacy 回滚档]\n' + LEGACY_WRITE_RULES_PRE
  }
  if (mode === 'compat') {
    const core = [
      POLICY_LINES_V2[0],
      '② 归属判断：事件优先。已知归属显式传 eventId 调 memory_event(action="append") 或 memory_log(note, eventId) 记日志；拿不准归属可先用 memory_log(note, dryRun:true) 只读预检，或用 memory_recall(scope="events", query="...") 查任务 ID。仍无匹配且确认是独立新任务时才 memory_event(action="create")，不为每条随记新建空壳事件。',
      '③ 日报由事件自动派生；白板 PLAN.md 优先用 memory_note(kind="plan", fromEvents:true) 从事件渲染，不手写账本覆盖正文；阶段交接确有需要时按系统配置维护账本。',
      POLICY_LINES_V2[3],
      POLICY_LINES_V2[4],
      POLICY_LINES_V2[5],
      POLICY_LINES_V2[6],
    ]
    if (level === 'slim') return '[记忆写入规则 · compat]\n' + core.join('\n')
    const extra = level === 'full'
      ? [
          '· 补充（compat 全量）：检查点 checkpoint 建议写清 kind 与 text，并带 idemKey 防重试重复；checkpoint.goal/state/dead/next 可选填当前四段。',
          '· memory_log 适合补充一条简短日志原料（kind 取 rule/preference/fact/todo）；事件仍为主索引与真相源，事件写成功后不必重复写 memory_log。',
          '· 语体：客观陈述、第三人称中性句式，只留可复用事实/决策/规则/路径；不要递归列目录搜索记忆，查记忆走 memory_recall / memory_read。'
        ]
      : [
          '· 补充：checkpoint 带 idemKey 去重；跑通可复用流程用 memory_procedure；客观第三人称陈述，不记临时信息。'
        ]
    return '[记忆写入规则 · compat]\n' + core.join('\n') + '\n' + extra.join('\n')
  }
  // unified
  const head = '[记忆写入规则 · unified]（事件是唯一真相源，日报/账本/白板由事件自动投影）'
  const coreText = POLICY_LINES_V2.map((ln) => '- ' + ln).join('\n')
  if (level === 'slim') return head + '\n' + coreText
  if (level === 'tool') {
    return head + '\n' + coreText + '\n提示：工具调用前仍须核对参数约束（除 create 外均需 eventId；close 需非空 outcome；status=paused 需非空 pausedReason）。'
  }
  if (level === 'full') {
    const detail = [
      '· 字段要点：checkpoint={kind,text,idemKey?}，checkpoint 内 goal/state/dead/next 可选填；事件四段 sections={goal,doing,deadend,next} 更新用 action="set"（或写服务支持时随 append 同次携带）。',
      '· 感知形状：userPercept={stage:accepted|used|...,kind:preference|state|unfinished-goal|authorResponse,text}（只有 accepted/used 进画像）；sharedGround={claim,confirmedBy?}；commitment={promise,boundary?,state:open|kept|dropped}；agentTrace={action,result?,wasRefuted?}。',
      '· 值得记：代码/配置/文档改动且验证过、技术取舍、用户新裁定/偏好、踩坑根因、可复算验证结果；不值得记：纯读取、纯等待、寒暄、一次性搜索原文。',
      '· 语体与检索：客观第三人称陈述，不记密钥；不要用递归列目录/搜索文件系统找记忆，改用 memory_recall 与 memory_read。'
    ].join('\n')
    return head + '\n' + coreText + '\n' + detail
  }
  // static：比 full 短、比 slim 多一条价值与去重提示，核心 7 条逐字不变。
  return head + '\n' + coreText + '\n· 只记录有跨会话价值的进展（改动验证/决策/裁定/根因/可复算结果）；checkpoint 建议带 idemKey 去重，客观陈述、不记密钥。'
}

// 原 memory_event 工具描述（legacy 回滚用）
const LEGACY_EVENT_DESC_PRE = '事件记忆（v4）：把一段工作按「事件」容器记录，而不是散落的日志行。★事件是 append-only：checkpoints 只能追加、不能改不能删；只有 name/summary/outcome/skillRef/status/pausedReason/sections 这 7 个字段可 set。★写完检查点后不必再写一遍 memory_log（事件已承载）。\naction 五选一：\n· create：建事件。必填 name（≤80字）；可选 summary（≤400字）、sections{goal,doing,deadend,next}、constraints。返回 evt_xxxxxxxx。\n· append：加检查点/约束/四类感知。checkpoint={at?,kind(如 progress/deadend/state),text(必填),sourceRef?,panels([{kind,text}]，kind 取 state|log|deadend|next|userPercept|commitment),idemKey(强建议，防重试重复)}。\n· set：改可变字段（name/summary/outcome/skillRef/status/pausedReason/sections）。★四段每次变动必重写（反映当前，非历史累积）。\n· close：收口事件，必填 outcome（成果是什么）。close 前先 set 一次 summary 把成果写进总览；只在事情真的结束（目标达成/用户叫停/确认放弃）时 close，仍有未完成项或下一步不要 close。\n· rename：只改标题，id 不变。\n★id 形如 evt_<8hex>。除 create 外均需 eventId。closed 事件不能再 append。★不确定事件归属时先 create 新事件，不要硬塞进旧事件。\n★append 可填四类感知 userPercept/agentTrace/sharedGround/commitment（只在实质性进展时写）；溯源字段 quoteRef/quoteLine 等可选。'

export function buildMemoryEventDescriptionPre(mode = 'unified') {
  const m = normalizePromptPolicyModePre(mode)
  if (m === 'legacy') return LEGACY_EVENT_DESC_PRE
  const lines = [
    '事件记忆（任务进展与四段的真相源）：事件 checkpoints 是 append-only（只能追加不能删改）；事件头字段（name/summary/outcome/skillRef/status/pausedReason/sections）可用 set 改，或在 append 时顺带增量改 sections（传了哪个字段改哪个，未传保持原值）。id 格式 evt_xxxxxxxx（8 位 hex），写完事件不必重复 memory_log。',
    'action 五选一（除 create 外都须传 eventId）：',
    '· create：新建独立新任务事件，必填 name（≤80字），建议同时给 summary、sections={goal,doing,deadend,next}。',
    '· append：向指定 eventId 追加检查点或感知。日常一句话可传顶层 text（或 checkpoint={kind,text,idemKey?,panels?}，建议带 idemKey 去重）；可同次传 sections={doing,...} 只更新变化的四段字段。认领收件箱随记传 inboxRecordId（只配 eventId+inboxRecordId，重试传同一 eventId）。',
    '· set：改可变字段（name/summary/outcome/skillRef/status/pausedReason/sections 等，至少一项）。action=set 将 status 设为 paused 时必须提供非空 pausedReason（不能为空）。四段反映当前状态，何时重写由内容实质变化决定，你觉得标题该改时可以随时改、随时加。',
    '· close：收口事件，必须提供非空 outcome（成果是什么）。只在「这件事真的结束」（目标达成/用户叫停/确认放弃）时用——写完本轮账本不等于结束，next 还有遗留或未完任务【不要 close】；close 前先 set 一次 summary。',
    '· rename：只改标题（需 eventId 与非空 name），id 不变。',
    '归属与溯源纪律：append/set/close 必须显式 eventId（用 memory_recall(scope="events", query="") 枚举确认），不确定归属先查任务，绝不猜最近事件或乱建壳事件。origin 由系统自动采集，quoteRef/quoteLine/rel 选填，不必手填 sha256/bytes。',
    '四类感知（仅在实质性进展时顺手带：算=新结论落地/验收结果/交付物落盘/用户裁定，不算=纯读取/纯等待/重复确认）：',
    '· userPercept 人类侧观察 {stage,kind,text}：stage 取 retrieved（被检索到）/delivered（已投递）/used（真用上）/mentioned（被提到）/accepted（用户确认），只有 accepted/used 会进用户画像段（其余是噪声）；kind 取 preference/state/unfinished-goal/authorResponse（作者回应，含同意/否定/纠正/补充/拍板）。示例1：{stage:"accepted",kind:"preference",text:"反对长候选清单"}',
    '· agentTrace 你做了什么 {action,result,wasRefuted}：示例2：{action:"改锁重试",result:"压测全过",wasRefuted:false}（被推翻时标 wasRefuted:true）',
    '· sharedGround 已达成的共识 {claim,confirmedBy,correction}（双方真对齐才写）；commitment 你对用户的承诺 {promise,boundary,state}，state 取 open/kept/dropped。例 {promise:"不推远端",state:"open"}',
  ]
  if (m === 'compat') {
    lines.push('兼容提示：拿不准 eventId 可先 memory_recall(scope="events") 查，或用 memory_log(note, dryRun:true) 预检；工具表每轮加载，描述总长控制在预算内。')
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
  const head = m === 'compat'
    ? '向项目记忆写入一条日志/进展记录（兼容档：事件优先，同时允许用 memory_log 记日志原料）。参数：note 必填（简短一句话），date 可选（YYYY-MM-DD，缺省今天），kind 可选 rule/preference/fact/todo，eventId 可选，dryRun=true 只读预检归属不写盘。已知归属建议显式传 eventId（如 memory_log(note, eventId)）；调用后在回复正文简短告知结果。'
    : '写入一条进展/随记记录（兼容旧日志入口）。日常任务进展优先用 memory_event(action="append", eventId, ...)；确需调用本工具时，已知归属请显式传 eventId（存在且未 closed 才会写入对应事件，写失败绝不降级改投他处）。参数：note 必填（简短一句话），date/kind 可选，eventId 可选，dryRun=true 只读预检不写盘。'
  let noIdText = ''
  if (fb === 'inbox') {
    noIdText = '未传 eventId 时（当前 fallbackMode=inbox）：写入未归属随记收件箱（unassigned 记录），不自动新建事件、不挂到最近事件、也不写日报/日志文件；后续确认归属后再归入对应事件。因此请尽量先用 memory_recall(scope="events", query="...") 查到 eventId 再写。'
  } else if (fb === 'reject') {
    noIdText = '未传 eventId 时（当前 fallbackMode=reject）：直接拒绝写入，不落盘任何文件并提示需要 eventId。请先用 memory_recall(scope="events", query="...") 查到归属事件 ID 后重试；若确认是一件独立新任务，再用 memory_event(action="create", name=...) 创建事件后传 eventId。'
  } else {
    noIdText = '未传 eventId 时（当前 fallbackMode=legacy）：走旧版日志归属兜底——按标识层（issue/task/PR/commit sha/evt id）与主题词袋相似度在 active 事件中匹配，匹配不上会新建事件，并在回执中说明归属结果（已挂/已新建/未自动归属）；仍建议显式传 eventId 避免误归属。'
  }
  const r4Hint = '交接维护文档说明（memory_note kind=handoff）：R4 开启时维护文档有两种写法（①传 documentId + expectedRevision 做 CAS 就地更新；②传 documentId + createDocument:true + eventId 首建，绝不覆盖；未给 documentId 时用 maintenanceTopic 走确定性路径）；documentId 只能用注入面/面板实际给出的 id，不要编造。'
  return head + '\n' + noIdText + '\n' + r4Hint + '\n写入成功后请在回复正文简短告知用户记到了哪里（事件或收件箱）。'
}
