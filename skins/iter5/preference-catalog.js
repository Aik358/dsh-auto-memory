    // F V1.1 studio task map and field vocabulary. No legacy form or runtime HTML dependency.
    var iter5Preferences = (function () {
      const fieldIndex = {
        fAssocEngine:{"key":"associativeMemoryEnabled","label":"主动查找相关记忆","original":"启用自动记忆引擎","hint":"对话中寻找可能有用的旧记忆，可能消耗额外 token。是否交给 AI，还取决于下面的「找到后如何使用」。关闭并保存会清空观察数据，已保存的记忆正文保留。"},
        fAnchorIndex:{"key":"memoryAnchorEnabled","label":"启用记忆检查与修复","original":"记忆锚定索引(语料健康/存储管理)","hint":"需要在「存储管理」检查、修复索引或联动删除记忆时开启；普通记忆读写与检索不依赖它。"},
        fJsCooldown:{"key":"jsDecideCooldownRounds","label":"唤起判定冷却（分钟）","original":"唤起判定冷却(分钟)","min":0,"max":60,"hint":"配置键名中的 Rounds 是历史遗留；运行时单位为分钟，只限制 JS 再次判定，不控制实际投递。0 表示不冷却。"},
        fJsDelta:{"key":"jsDecideDeltaExp","label":"区分相似结果的严格程度","original":"唤起margin阈值(e5档)","min":0,"max":1,"step":0.005,"hint":"最相关的两条记忆得分太接近时不提供。调大更谨慎，调小更容易触发；0 关闭这项过滤。"},
        fJsExcerpt:{"key":"jsDecideExcerptChars","label":"每条回忆提供多少文字（字符）","original":"唤起注入内容长度(字符)","min":20,"max":480,"hint":"较短更省 token；较长能直接提供更多内容。AI 仍可按需读取全文。"},
        fEmitMode:{"key":"activationEmitMode","label":"找到后如何使用（立即生效）","original":"唤起注入模式","hint":"「只观察」不会把找到的记忆交给 AI；「明确要求时」用于你主动要求回忆；「主动提供」用于所有通过判定的结果。需要先开启主动查找。"},
        fInboxGate:{"key":"activationInboxEnabled","label":"记忆唤回总闸（收件箱）","original":"记忆唤回总闸（收件箱）"},
        fActivationDeliveryCooldown:{"key":"activationDeliveryCooldownMinutes","label":"启用投递后冷却","original":"启用投递后冷却","hint":"默认关闭。开启后默认 3 分钟，可拖动选择 1–5 分钟；只在 Reference Tail 确认进入模型消息后开始。"},
        fActivationDeliveryCooldownMinutes:{"key":"activationDeliveryCooldownMinutes","label":"冷却时长","original":"冷却时长","min":1,"max":5,"step":1,"hint":"拖动选择 1–5 分钟；当前值显示在滑块旁。"},
        fShadowRetrieval:{"key":"shadowRetrievalEnabled","label":"影子检索（主动唤起）","original":"影子检索（主动唤起）"},
        fContextBridge:{"key":"contextBridgeEnabled","label":"上下文桥","original":"上下文桥"},
        fL0Index:{"key":"l0IndexEnabled","label":"L0 向量索引","original":"L0 向量索引"},
        fCandScheme:{"key":"jsDecideCandidateScheme","label":"一次参考多少条候选记忆","original":"唤起候选方案","hint":"平衡：3 条，每条 40 字符；广泛：6 条，每条 20 字符。只在需要微调回忆效果时更改。"},
        fCandN:{"key":"jsDecideCandidatesN","label":"自定义候选数量（条）","original":"自定义候选条数","min":1,"max":8,"hint":"仅「自定义」方案使用，范围 1–8 条。"},
        semMode:{"key":"semanticEngineMode","label":"用什么方式查找","original":"检索模式","hint":"不确定时选「自动」。可用时按意思查找，否则按关键词查找；切换后立即保存，不用再点保存设置。"},
        fIncEmbed:{"key":"semanticEmbedIncremental","label":"只更新有变化的搜索索引","original":"增量嵌入(只重算变化的条目)","hint":"通常保持开启，减少重复计算；仅在排查索引问题时考虑关闭。"},
        fReasoning:{"key":"reasoningObserverEnabled","label":"将模型的思考内容用于记忆观察","original":"思维链监听","hint":"开启后也观察模型提供的思考内容；保存后需要重启才生效。"},
        fPromptSections:{"key":"promptSectionToggles","label":"选择交给 AI 的记忆内容类型","original":"高级：逐段注入控制…","hint":"通常保持全部开启；关闭某一段，会让 AI 缺少对应背景或规则。"},
        fInject:{"key":"injectEnabled","label":"让 AI 使用已有记忆","original":"注入记忆上下文","hint":"组装对话提示词时，把记忆内容作为背景交给 AI。开启会占用部分上下文和 token；这项本身不负责记录新内容。"},
        fBudget:{"key":"injectBudgetChars","label":"每轮提供多少记忆（字符）","original":"注入预算(字符)","min":400,"hint":"限制交给 AI 的记忆文字量，不是硬盘容量。调小更省 token，调大能带入更多背景；超出的内容会截短。"},
        fTier0Catalog:{"key":"tier0CatalogEnabled","label":"先给 AI 一份记忆目录","original":"目录层(Tier-0 摘要)","hint":"每轮提供条目名称和一句话摘要，方便 AI 再按需读取详情。关闭可减少这部分 token。"},
        fTier0Max:{"key":"tier0MaxTokens","label":"记忆目录长度上限（token）","original":"目录层 token 上限","min":100,"hint":"只限制目录摘要的长度，实际还受总记忆预算限制。token 是模型计算文本用量的单位。"},
        fRulesLayering:{"key":"rulesLayeringMode","label":"单独保留规则类记忆","original":"规则段分层","hint":"把规则独立放入每轮背景，避免和普通记忆一起被裁剪。通常保持开启。"},
        fDays:{"key":"recentDaysInjected","label":"带入最近几天的日志","original":"注入最近日志天数","min":1,"max":14,"hint":"会话开始时读取最近这些天的日志末尾。需要更多近期背景时增加。"},
        fExtBudget:{"key":"externalInjectionChars","label":"外部记忆文字上限（历史设置）","original":"外部记忆注入预算(字符)","hint":"当前无效（历史键）。仅显示保留的配置值。"},
        fSnapGap:{"key":"snapshotMinGapRounds","label":"完整版快照间隔（模型请求）","original":"完整版间隔(模型请求)","min":0,"max":50,"hint":"默认 40 次模型请求。填 0 表示每次请求都尝试，仍按内容去重。"},
        fInjectWaterPct:{"key":"fullInjectWaterPct","label":"水位到多少百分比时补发完整记忆（可填多个）"},
        fInjectSemanticChars:{"key":"fullInjectSemanticChars","label":"长期关系记忆段的长度（字符）","min":200,"max":4000,"hint":"「共同经历与情感」那一小段的字数上限，只在你说的话里出现。默认 800；调大能放下更多过往，但会占用上下文。"},
        fSlimEvery:{"key":"slimEveryRounds","label":"精简版间隔(轮)","original":"精简版间隔(轮)","min":1,"max":50},
        fReinjectOnCompact:{"key":"snapshotReinjectOnCompact","label":"对话被压缩后补回记忆","original":"压缩后立即重注入快照","hint":"对话太长而被压缩后，立即重新提供一次记忆背景。通常保持开启。"},
        fTier0Share:{"key":"tier0BudgetShare","label":"目录层预算占比","original":"目录层预算占比","min":0,"max":1,"step":0.05},
        fTieredInject:{"key":"snapshotTieredInject","label":"分级注入（精简/全量交替）","original":"分级注入（精简/全量交替）"},
        fWaterMode:{"key":"waterLevelThresholdMode","label":"水位阈值模式","original":"水位阈值模式"},
        fCompactionRatio:{"key":"officialCompactionRatio","label":"压缩触发比例","original":"压缩触发比例","min":0.1,"max":1,"step":0.05},
        fOfficialHeadroom:{"key":"officialHeadroomTokens","label":"官方压缩预留(token)","original":"官方压缩预留(token)","min":0,"max":1000000,"step":1024},
        fAutoMargin:{"key":"waterLevelAutoMargin","label":"水位自动余量","original":"水位自动余量","min":0.3,"max":1,"step":0.05},
        fPromptCustom:{"key":"promptLayers","label":"自定义给 AI 的记忆说明","original":"自定义记忆注入 prompt","hint":"进阶用途：改写各层记忆的提示词。不确定时保留原文，可在编辑器恢复默认。"},
        fChildObs:{"key":"contextBridgeObserveChildSessions","label":"也观察续接产生的分支会话","original":"分支会话观测","hint":"让跨天续接等分支会话也参与记忆观察。"},
        fEpisodicRet:{"key":"episodicRetention","label":"最多保留多少条经历","original":"经历保留上限(条)","min":16,"max":4096,"hint":"超过上限时淘汰最旧的经历记录。"},
        fFactRetention:{"key":"factRetentionMax","label":"最多保留多少条事实","original":"事实条数上限","min":10,"hint":"超过后优先淘汰已撤销、较旧的事实，重要内容最后淘汰。"},
        fNoteCap:{"key":"noteCapacityChars","label":"项目笔记容量（字符）","original":"项目笔记容量上限(字符)","min":500,"hint":"控制保存的笔记大小，和每轮交给 AI 的文字量不同。超出后压缩为要点，必要时将原文归档。"},
        fUserCap:{"key":"userCapacityChars","label":"跨项目记忆容量（字符）","original":"用户级记忆容量上限(字符)","min":500,"hint":"控制跨项目规则和偏好的文件大小；超出后整理或归档。"},
        fConsolidateMin:{"key":"autoConsolidateMinChars","label":"跳过过短的对话（字符）","original":"自动沉淀内容门槛(字符)","min":80,"hint":"本轮用户与 AI 的文字总量低于此值时不做自动记录，避免保存寒暄。"},
        fAutoConsolidate:{"key":"autoConsolidate","label":"自动记录对话要点","original":"自动沉淀(每轮对话结束AI评估)","hint":"对话结束后按间隔与每日额度调用 AI 评估，把值得保留的内容写入今日日志；会产生模型调用。"},
        fConsolidate:{"key":"autoConsolidateCooldownMinutes","label":"自动记录的最小间隔（分钟）","original":"自动沉淀间隔(分钟)","min":5,"hint":"两次自动记录之间至少等待多久。间隔越长，调用越少；非工作时间还会自动延长。"},
        fConsolidateMax:{"key":"autoConsolidateDailyMax","label":"每天最多自动记录几次","original":"自动沉淀每日额度(次)","min":1,"max":50,"hint":"达到额度后，当天停止自动记录。适合控制这项功能的模型调用次数。"},
        fMemFileIndex:{"key":"memoryFileIndexEnabled","label":"生成供外部工具读取的文件目录","original":"记忆文件索引快照","hint":"额外保存一份只读索引，会有少量磁盘读写；没有外部工具需要时可保持关闭。"},
        fMemoryHub:{"key":"memoryHubEnabled","label":"从经历中积累事实和流程","original":"启用记忆中枢","hint":"启用记忆中枢，整理经历、事实和可复用流程。关闭后保留已有内容，停止这部分新记忆积累。"},
        fEpisodicMin:{"key":"episodicMinSegments","label":"至少几段对话才形成经历记录","original":"经历最少对话段数","min":1,"max":16,"hint":"太少容易留下琐碎内容，太多可能跳过短对话。通常无需调整。"},
        fProcSessions:{"key":"procedureMinSessions","label":"至少在几个会话中验证过","original":"技能晋升跨会话数","min":1,"max":20,"hint":"同一流程在多个独立会话中出现后，才考虑收为可复用技能。"},
        fProcSuccess:{"key":"procedureMinSuccess","label":"至少成功几次","original":"技能晋升成功次数","min":1,"max":20,"hint":"流程达到这个成功次数，才满足收为技能的条件之一。"},
        fProcCorr:{"key":"procedureCorrectionCap","label":"允许的错误或纠正比例","original":"技能纠正容忍度","min":0,"max":1,"step":0.05,"hint":"例如 0.3 表示 30%；超过后继续观察，暂不收为技能。"},
        fProcRisk:{"key":"procedureHighRiskApproval","label":"高风险流程需你批准","original":"高风险流程需批准","hint":"涉及部署、删除等高风险流程，收为技能前需你批准；不会仅凭相似度自动执行。"},
        fProcInject:{"key":"procedureInjectEnabled","label":"记录并使用可复用流程","original":"流程记忆注入(总闸)","hint":"关闭后既不写入流程记忆，也不把流程交给 AI 参考。"},
        fProcLevel:{"key":"procedureActiveLevel","label":"给 AI 的流程说明有多详细","original":"技能注入形式","hint":"可提供完整步骤、摘要或仅提示参考；高风险流程只给参考提示。"},
        fHandoff:{"key":"handoffEnabled","label":"保存任务交接材料","original":"交接白板","hint":"用白板和交接记录保存计划、进展与下一步，方便长对话换窗口后继续。可在「白板」查看。"},
        fAutoContinue:{"key":"autoContinueEnabled","label":"对话快满时询问是否换新会话","original":"自动接续","hint":"达到阈值后显示确认卡；同意或无人值守倒计时结束后接续到新会话；沿用工作区、模型和思考档位。此功能仍在测试。"},
        fHandoffPlan:{"key":"handoffPlanChars","label":"白板长度（历史设置）","original":"白板注入预算(字符)","hint":"当前无效（历史键）。仅显示保留的配置值。"},
        fCriteriaGate:{"key":"criteriaGate","label":"检查交接内容是否达到要求","original":"账本判据门","hint":"白板和交接记录满足质量规则后才采纳，减少把未确认的推测保存为结论。"},
        fHandoffLedger:{"key":"handoffLedgerChars","label":"交给 AI 的交接记录长度（字符）","original":"账本注入预算(字符)","min":100,"hint":"限制最新一篇交接记录放进对话背景的长度。"},
        fWaterWindow:{"key":"waterLevelWindowTokens","label":"上下文估算窗口（token）","original":"水位估计窗口(token)","min":0,"hint":"用于估算对话空间；按所用模型调整，0 自动检测模型窗口。通常不必手动修改。"},
        fWaterThreshold:{"key":"waterLevelThreshold","label":"何时准备交接（占比）","original":"水位建议阈值","min":0.1,"max":1.5,"step":0.05,"hint":"例如 0.75 表示上下文使用达到 75% 时准备交接材料与建议。"},
        fWaterAdvisory:{"key":"waterLevelAdvisory","label":"提醒 AI 准备交接","original":"水位交接建议","hint":"对话空间超过阈值时，提醒 AI 更新白板和交接记录。"},
        fWaterAuto:{"key":"waterLevelAutoHandoff","label":"自动补一份基础交接记录","original":"水位自动骨架账本","hint":"超过阈值时每个会话自动写一次基础记录，避免遗漏交接材料。"},
        fWaterProxyCompat:{"key":"waterLevelProxyCompat","label":"兼容代理压缩插件","original":"兼容代理压缩插件","hint":"只在检测到 billion-context 代理型压缩插件时生效：该插件在服务端压缩历史却不写会话事件，官方计量因此恒判「估算」并让水位虚高。开启后改用 provider 回报的真实用量作分子；未安装该插件时本项完全无作用。"},
        fAutoPopup:{"key":"autoPopupEnabled","label":"回来时自动打开记忆面板","original":"自动弹出记忆窗口","hint":"离开一段时间再回来时自动显示记忆面板；关闭后仍可手动打开。"},
        fUnattended:{"key":"unattendedMode","label":"批量任务免打扰","original":"无人值守模式","hint":"适合夜间或批量运行：不提供欢迎语、行为提示和日历提醒，仍提供事实记忆。"},
        fUnattendedAuto:{"key":"unattendedAuto","label":"非工作时间自动免打扰","original":"夜间/非工作时间自动托管","hint":"在设定的非工作时间或检测到托管任务时自动进入免打扰；手动设置优先。"},
        fAutoContinueConfirm:{"key":"autoContinueConfirmSeconds","label":"接续确认等待(秒)","original":"接续确认等待(秒)","min":5,"max":600},
        fAutoContinueCooldown:{"key":"autoContinueCooldownMinutes","label":"接续冷却(分钟)","original":"接续冷却(分钟)","min":1,"max":1440},
        fArchiveCheckMin:{"key":"autoArchiveCheckMin","label":"归档巡检周期(分钟)","original":"归档巡检周期(分钟)","min":15,"max":1440},
        fWorkbenchLoopShort:{"key":"workbenchLoopShort","label":"工作台轮询·短轴(分钟)","original":"工作台轮询·短轴(分钟)","min":2,"step":1},
        fWorkbenchLoopLong:{"key":"workbenchLoopLong","label":"工作台轮询·长轴(小时)","original":"工作台轮询·长轴(小时)","min":2,"step":1},
        fWorkbenchRetryMs:{"key":"workbenchRetryMs","label":"工作台重试间隔(毫秒)","original":"工作台重试间隔(毫秒)","min":1000,"max":600000,"step":1000},
        fAway:{"key":"awayMinutes","label":"多久没操作算离开（分钟）","original":"暂离阈值(分钟)","min":0,"hint":"配合回归提示和自动弹窗使用。0 关闭离开检测与欢迎问候。"},
        fAutoSum:{"key":"autoSummaryTimes","label":"自动总结时间点(HH:MM,逗号分隔)","original":"自动总结时间点(HH:MM,逗号分隔)"},
        fConsSchedule:{"key":"consolidateScheduleEnabled","label":"每天提炼长期记忆","original":"定时做梦式固化","hint":"到点读取近期日志，将长期有用的内容整理到项目笔记或跨项目记忆；需宿主在线，会调用模型。"},
        fConsScheduleTime:{"key":"consolidateScheduleTime","label":"每天几点提炼（HH:MM）","original":"固化触发时间","hint":"例如 09:30；到点时 DSH 需要保持运行。"},
        fConsScheduleDays:{"key":"consolidateScheduleDays","label":"提炼最近几天的日志","original":"固化回看天数","min":1,"max":60,"hint":"只回看这些天的日志；天数越多，待处理内容通常越多。"},
        fMaintSchedule:{"key":"maintainScheduleEnabled","label":"每天整理超过 30 天的旧日志","original":"定时 30 天蒸馏","hint":"到点提炼并归档旧日志；没有符合条件的旧日志就跳过。"},
        fMaintScheduleTime:{"key":"maintainScheduleTime","label":"每天几点整理旧日志（HH:MM）","original":"蒸馏触发时间","hint":"例如 10:00；建议与长期记忆提炼时间错开，并保持 DSH 运行。"},
        fUserDir:{"key":"userMemoryDir","label":"跨项目规则与偏好的目录","original":"用户记忆目录","hint":"这里的记忆可跨项目使用；路径支持 ~，目录需要写入权限。"},
        fProjectDir:{"key":"projectMemoryDir","label":"工作区内的记忆目录名","original":"项目记忆目录","hint":"相对于工作区的目录名，例如 .dsh-memory；通常无需修改。"},
        fDayBoundary:{"key":"dayBoundaryMinutes","label":"每天从几点开始计日志（分钟）","original":"日界(分钟)","min":0,"max":1439,"hint":"450 表示 07:30，480 表示 08:00，0 表示午夜。此前的凌晨记录归到前一天。"},
        fReflect:{"key":"reflectEnabled","label":"每日反思","original":"每日反思"},
        fStyle:{"key":"reflectStyle","label":"反思风格","original":"反思风格"},
        fWsDiscover:{"key":"workspaceDiscoverMax","label":"最多扫描多少个工作区","original":"工作区发现上限","min":5,"max":2000,"hint":"按最近会话优先扫描；历史工作区很多、扫描较慢时可调小。"},
        fGlobalBrief:{"key":"globalBriefEnabled","label":"接续其他 Agent 记忆文档","original":"接续其他 Agent 记忆文档"},
        fGlobalBriefWatchMemory:{"key":"globalBriefWatchMemory","label":"盯本工作区记忆文件","original":"盯本工作区记忆文件"},
        fGlobalBriefWatchDocs:{"key":"globalBriefWatchDocs","label":"盯项目文档","original":"盯项目文档"},
        fGlobalBriefWatchExternal:{"key":"globalBriefWatchExternal","label":"盯外部 AI 工具记忆","original":"盯外部 AI 工具记忆"},
        fGlobalBriefWatchTeam:{"key":"globalBriefWatchTeam","label":"盯团队同步变更","original":"盯团队同步变更"},
        fGlobalBriefChars:{"key":"globalBriefChars","label":"简报注入预算(字符)","original":"简报注入预算(字符)","min":0},
        fGlobalBriefInstruction:{"key":"globalBriefInstruction","label":"行为指令强度","original":"行为指令强度"},
        fGlobalBriefUnattended:{"key":"globalBriefUnattended","label":"无人值守时保留简报","original":"无人值守时保留简报"},
        fLocale:{"key":"locale","label":"界面语言","original":"界面语言"},
        teamEnabled:{"key":"teamEnabled","label":"团队协作"},
        teamServerUrl:{"key":"teamServerUrl","label":"团队服务地址"},
        teamId:{"key":"teamId","label":"团队 ID"},
        teamProjectId:{"key":"teamProjectId","label":"团队项目 ID"},
        teamMemberName:{"key":"teamMemberName","label":"我的成员名"},
        teamInjectEnabled:{"key":"teamInjectEnabled","label":"注入团队快照"},
        teamConflictPolicy:{"key":"teamConflictPolicy","label":"冲突策略"},
        teamAuditEnabled:{"key":"teamAuditEnabled","label":"审计留痕"},
        teamShowMemberBadges:{"key":"teamShowMemberBadges","label":"显示成员徽章"},
        teamSyncTransport:{"key":"teamSyncTransport","label":"同步传输方式"},
        teamEndpoint:{"key":"teamEndpoint","label":"HTTP 端点"},
        teamBucket:{"key":"teamBucket","label":"存储桶"},
        teamRegion:{"key":"teamRegion","label":"区域"},
        teamAccessKeyId:{"key":"teamAccessKeyId","label":"访问密钥 ID"},
        teamSecretAccessKey:{"key":"teamSecretAccessKey","label":"访问密钥密文"},
        teamPathStyle:{"key":"teamPathStyle","label":"路径风格寻址"},
        teamSyncIntervalMs:{"key":"teamSyncIntervalMs","label":"同步间隔(毫秒)"},
        teamOutboxMaxItems:{"key":"teamOutboxMaxItems","label":"发件箱上限(条)"},
        teamPullPageLimit:{"key":"teamPullPageLimit","label":"单次拉取上限(条)"},
        teamPushPath:{"key":"teamPushPath","label":"上行端点路径"},
        teamMaxConflicts:{"key":"teamMaxConflicts","label":"冲突中心上限(条)"},
        teamE2E:{"key":"teamE2E","label":"端到端加密档位"},
        teamUsageReport:{"key":"teamUsageReport","label":"行为数据上报"},
        teamUsageLog:{"key":"teamUsageLog","label":"本机用量留痕路径"},
        teamDerivedDebounceMs:{"key":"teamDerivedDebounceMs","label":"派生重算防抖(毫秒)"},
        fExclude:{"key":"injectExcludeSources","label":"排除来源","hint":"每行一个记忆 ID 或分类。不会删除原文件。"}
      }
      const promptKeys = ["rules-section","tier0-catalog","whiteboard-plan","handoff-ledger","calendar","external-memory","external-sessions","workspace-map","welcome-title","welcome-body","plan-update-request","water-advisory","handoff-pointer"]
      const everydayTasks=[
       ['对话与回忆',[
        ['engine','查找与唤回','主动查找、提供时机和重复提醒','recall',
         ['查找相关记忆',['fAssocEngine','fInboxGate','semMode']],
         ['找到后怎么用',['fEmitMode','fCandScheme']],
         ['避免重复提供',['fActivationDeliveryCooldown','fActivationDeliveryCooldownMinutes']]],
        ['window','对话背景','带入哪些内容、排除哪些来源','library',
         ['使用已有记忆',['fInject','fDays','fTier0Catalog','fRulesLayering']],
         ['内容范围',['fPromptSections','fExclude']]],
        ['policy','按场景提供记忆','对比日常对话和后台任务的内容范围','advanced'],
        ['handoff','长对话接续','交接材料、切换会话与提醒时机','handoff',
         ['准备交接',['fHandoff','fWaterAdvisory','fWaterAuto']],
         ['交接时机',['fWaterMode','fWaterThreshold'],true],
         ['换到新会话',['fAutoContinue','fAutoContinueConfirm','fAutoContinueCooldown']]]]],
       ['记录与整理',[
        ['capacity','自动记录','记录哪些对话、每天最多几次','note',
         ['提取对话要点',['fAutoConsolidate','fConsolidate','fConsolidateMax','fConsolidateMin']],
         ['可用的对话内容',['fChildObs','fReasoning']]],
        ['journal','日志与反思','新一天的起点和反思风格','note',
         ['日志日期',['fDayBoundary']],['每日回顾',['fReflect','fStyle']]],
        ['schedule','定时整理','自动总结、长期记忆提炼与旧日志归档','calendar',
         ['提炼长期记忆',['fConsSchedule','fConsScheduleTime','fConsScheduleDays']],
         ['归档旧日志',['fMaintSchedule','fMaintScheduleTime']],['工作区总结',['fAutoSum']]],
        ['skills','经验与技能','积累经历、使用已验证的流程','skills',
         ['从对话中积累经验',['fMemoryHub','fEpisodicMin']],['给 AI 的流程提示',['fProcInject','fProcLevel']]]]],
       ['文件与共享',[
        ['store','保存位置','工作区目录、跨项目记忆和文件索引','storage',
         ['记忆文件',['fProjectDir','fUserDir']],['索引与维护',['fMemFileIndex','fAnchorIndex']]],
        ['sources','资料变更简报','跟踪项目文档与外部记忆的变化','graph',
         ['生成简报',['fGlobalBrief','fGlobalBriefUnattended']],
         ['关注哪些变化',['fGlobalBriefWatchMemory','fGlobalBriefWatchDocs','fGlobalBriefWatchExternal','fGlobalBriefWatchTeam']]],
        ['team','团队共享','成员身份、共享范围和冲突处理','team',
         ['参与共享',['teamEnabled']],
         ['成员与项目',['teamMemberName','teamId','teamProjectId'],'team'],
         ['使用范围与冲突',['teamInjectEnabled','teamShowMemberBadges','teamConflictPolicy','teamAuditEnabled'],'team'],
         ['本机记录',['teamUsageReport']]]]],
       ['提醒与应用',[
        ['auto','提醒与免打扰','回到工作区时的问候和批量任务提醒','inbox',
         ['回到工作区',['fAutoPopup','fAway']],['免打扰',['fUnattended','fUnattendedAuto']]],
        ['look','语言与引导','界面语言、重新查看使用方法','preferences',['界面语言',['fLocale']]],
        ['about','版本与维护','查看版本、前往备份维护','advanced']]]]
      const advancedTasks=[
       ['找出相关记忆',[
        ['dev','唤回判定','候选数量、摘要长度、相似度和冷却','recall',
         ['候选摘要',['fCandScheme','fCandN','fJsExcerpt']],['再次判定',['fJsCooldown','fJsDelta']]],
        ['devSearch','检索与索引','观察窗口、影子检索和向量更新','library',
         ['观察与检索',['fContextBridge','fShadowRetrieval']],['向量索引',['fL0Index','fIncEmbed']]]]],
       ['控制对话用量',[
        ['devBudget','注入预算','每轮字数、目录份额和简报长度','advanced',
         ['每轮背景',['fBudget','fTier0Share','fTier0Max']],['内容上限',['fInjectSemanticChars','fGlobalBriefChars']],
         ['简报与提示词',['fGlobalBriefInstruction','fPromptCustom'],true],['历史设置',['fExtBudget'],true]],
        ['devCadence','补发时机','完整快照、精简间隔与压缩后补发','calendar',
         ['补发完整背景',['fReinjectOnCompact','fSnapGap','fInjectWaterPct']],['交替补发',['fTieredInject','fSlimEvery']]],
        ['devHandoff','交接检查','接续条件、窗口估算与压缩余量','handoff',
         ['验收交接材料',['fCriteriaGate','fHandoffLedger']],['估算可用上下文',['fWaterWindow','fWaterProxyCompat']],
         ['自动阈值的计算依据',['fCompactionRatio','fOfficialHeadroom','fAutoMargin']],['历史设置',['fHandoffPlan'],true]]]],
       ['管理积累与维护',[
        ['devRetention','保留上限','经历与事实条数、笔记容量','storage',
         ['经历与事实',['fEpisodicRet','fFactRetention']],['笔记容量',['fNoteCap','fUserCap']]],
        ['devSkill','技能验证','会话数、成功次数和风险审批','skills',
         ['成为技能的条件',['fProcSessions','fProcSuccess','fProcCorr']],['高风险流程',['fProcRisk']]],
        ['devJobs','后台任务','工作台轮询、失败重试与归档巡检','advanced',
         ['工作台刷新',['fWorkbenchLoopShort','fWorkbenchLoopLong','fWorkbenchRetryMs']],
         ['文件巡检',['fArchiveCheckMin','fWsDiscover']]]]],
       ['连接团队服务',[
        ['devConnection','团队连接','工作区服务、对象存储与凭据状态','team',
         ['连接方式',['teamSyncTransport','teamServerUrl']],['对象存储',['teamBucket','teamRegion','teamPathStyle']],
         ['访问凭据与加密',['teamAccessKeyId','teamSecretAccessKey','teamE2E'],true],['保留的 HTTP 配置',['teamEndpoint','teamPushPath'],true]],
        ['devSync','同步队列','同步频率、收发上限和本机留痕','team',
         ['收发节奏',['teamSyncIntervalMs','teamDerivedDebounceMs']],['队列上限',['teamOutboxMaxItems','teamPullPageLimit','teamMaxConflicts']],
         ['本机用量记录',['teamUsageLog']]]]]]


      const readOnlySettings={
       fExtBudget:'旧版外部记忆上限，已停用',fHandoffPlan:'旧版白板长度，已停用',
       teamSyncTransport:'S3 对象存储 · 仅展示',teamAccessKeyId:'演示不接收凭据',teamSecretAccessKey:'演示不接收凭据',
       teamE2E:'演示未接入加密服务',teamEndpoint:'HTTP 未接入',teamPushPath:'HTTP 未接入'
      }

      const taskAliases={policy:'投递策略 投递范围'}
      const settingAliases={
       fCandScheme:'候选方案 参考范围 参考条数 平衡 广泛',fCandN:'候选数 候选条数 参考多少条',
       fJsExcerpt:'候选摘要 摘要字数 每条字数 摘要长度 候选字数',fEmitMode:'投递时机 何时提供 何时想起',
       fActivationDeliveryCooldownMinutes:'投递冷却 重复投递',fJsCooldown:'冷却轮次 判定间隔 再判定',
       fWorkbenchRetryMs:'重试间隔 失败重试',fWaterThreshold:'交接阈值 水位阈值',
       fGlobalBrief:'外部来源监听 外部资料',teamUsageReport:'本机用量留痕 行为数据上报',
       fDayBoundary:'日志日期 跨天',fStyle:'反思风格',fSnapGap:'快照间隔'
      }

      const prefOptions={
       fEmitMode:{shadow:'只观察','canary-explicit':'明确要求时提供',active:'主动提供'},
       semMode:{auto:'自动',lexical:'关键词',js:'本地语义',python:'Python'},
       fCandScheme:{balanced:'平衡',dense:'广泛',custom:'自定义'},
       fRulesLayering:{self:'单独保留',off:'关闭'},fWaterMode:{auto:'自动',fixed:'固定'},
       fProcLevel:{checklist:'完整步骤',excerpt:'摘要',hint:'仅提示'},
       fStyle:{auto:'自动',life:'生活',professional:'专业'},fGlobalBriefInstruction:{soft:'轻度提示',none:'仅通知'},
       fLocale:{system:'跟随系统',zh:'中文',en:'English',ja:'日本語'},
       teamConflictPolicy:{ask:'每次询问',mine:'保留本地',theirs:'使用云端',both:'都保留'},
       policyPreset:{human_full:'日常完整',human_slim:'日常精简',run_full:'自动化完整',run_slim:'自动化精简'}
      }
      const settingLabels={
       fAssocEngine:'主动查找相关记忆',fInboxGate:'允许将唤回结果交给 AI',semMode:'查找方式',fEmitMode:'提供时机',
       fCandScheme:'候选方案',fCandN:'候选数量（条）',fJsExcerpt:'每条摘要长度（字符）',
       fJsDelta:'前两条候选的最低分差',fJsCooldown:'再次判定间隔（分钟）',
       fActivationDeliveryCooldown:'提供后暂缓再次投递',fActivationDeliveryCooldownMinutes:'投递间隔（分钟）',
       fContextBridge:'观察会话上下文',fShadowRetrieval:'在后台试查相关记忆',fL0Index:'使用 L0 向量索引',
       fWaterMode:'阈值模式',fWaterThreshold:'固定阈值（占比）',fWaterWindow:'上下文窗口（token）',
       fOfficialHeadroom:'压缩预留（token）',fPromptSections:'允许带入的内容',fInject:'带入记忆背景',
       fInjectWaterPct:'补发时的上下文占用（%）',fTieredInject:'交替使用完整与精简背景',
       fBudget:'每轮记忆上限（字符）',fSnapGap:'完整快照最小间隔（次请求）',fTier0Share:'目录占总预算的比例',
       fWaterAuto:'到达阈值时补写交接记录',fAutoContinueConfirm:'确认等待（秒）',fAutoContinueCooldown:'接续间隔（分钟）',
       fDayBoundary:'新一天从几点开始',fReflect:'撰写每日反思',fAutoSum:'自动总结时间',fReasoning:'允许观察模型提供的思考内容',
       fAutoConsolidate:'自动记录对话要点',fConsolidate:'两次记录至少相隔（分钟）',fConsolidateMax:'每日记录上限（次）',
       fConsSchedule:'每天提炼长期记忆',fConsScheduleTime:'提炼时间',fMaintScheduleTime:'归档时间',
       fGlobalBrief:'汇总资料变化',fGlobalBriefWatchMemory:'工作区记忆文件',fGlobalBriefWatchDocs:'项目文档',
       fGlobalBriefWatchExternal:'其他 AI 工具的记忆',fGlobalBriefWatchTeam:'团队同步的变化',fGlobalBriefInstruction:'收到简报时',
       fGlobalBriefChars:'资料简报上限（字符）',fProcInject:'允许 AI 参考已启用的技能',
       fWorkbenchLoopShort:'短周期轮询（分钟）',fWorkbenchLoopLong:'长周期轮询（小时）',fWorkbenchRetryMs:'失败重试间隔（毫秒）',
       teamEnabled:'允许共享团队记忆',teamInjectEnabled:'把团队快照带入对话',teamMemberName:'我的显示名称',
       teamUsageReport:'在本机记录用量',teamUsageLog:'本机用量日志路径',teamAuditEnabled:'保留操作记录',
       teamConflictPolicy:'同一内容发生冲突时',teamSyncIntervalMs:'同步最小间隔（毫秒）',teamDerivedDebounceMs:'合并变更的等待时间（毫秒）'
      }

      const prefHints={
       fAssocEngine:'自动寻找与当前对话相关的内容，可能增加模型用量。',
       fInboxGate:'关闭后，找到的内容也不会通过唤回发给 AI。常规对话背景另行设置。',
       semMode:'自动优先按含义查找，不可用时按关键词查找。',
       fEmitMode:'只观察会记录结果。选择主动提供时，仍需通过相关性判断。',
       fCandScheme:'平衡保留较长摘要，广泛参考更多条目。数字依次为条数和每条字符数。',
       fCandN:'每次最多参考 1–8 条。',fJsExcerpt:'每条截取 20–480 个字符。',
       fJsCooldown:'按分钟计，Rounds 是旧键名。填 0 不等待。投递间隔另见「查找与唤回」。',
       fJsDelta:'前两条太接近时跳过。调高更谨慎，0 关闭过滤。',
       fActivationDeliveryCooldown:'从记忆实际进入对话后开始计时，首次开启为 3 分钟。',
       fActivationDeliveryCooldownMinutes:'可选 1–5 分钟，不影响查找或会话接续。',
       fPromptSections:'取消勾选会排除相应背景，保留原始记录。灰色项由宿主控制。',
       fInject:'影响常规对话背景，不会停止记录新记忆。',
       fDays:'会话开始时读取最近几天的日志末尾。',fRulesLayering:'减少规则和普通内容一起被截短的机会。',
       fInjectWaterPct:'填 1–100，多个触发点用逗号分隔，例如 25,50。填 off 或 0 关闭。',
       fWaterWindow:'填 0 由模型窗口自动估算。',fWaterProxyCompat:'仅在宿主检测到兼容的代理压缩插件时使用。',
       fWaterMode:'自动会按上下文空间估算。选固定后可指定占用比例。',
       fWaterThreshold:'0.75 表示用到 75% 时准备交接。',
       fCompactionRatio:'留空跟随宿主。',fOfficialHeadroom:'留空跟随宿主，填 0 表示不预留。',
       fAutoMargin:'自动模式会在预计压缩前预留余量。',fAutoContinue:'切换前先询问。无人值守时可能在倒计时结束后接续。',
       fDayBoundary:'此时间之前的记录计入前一天。',fAutoSum:'多个时间用逗号分隔，例如 09:00,18:00。留空不自动总结。',
       fPromptCustom:'仅保存本次演示的示例说明，不会写入宿主提示词。',
       fGlobalBrief:'按所选来源汇总变更。这里不会扫描或导入文件。',fGlobalBriefWatchTeam:'只关注已有的同步记录，不开启共享。',
       fProcInject:'控制流程提示，不会替你批准或执行技能。',fMemoryHub:'从经历提取事实和流程。关掉后保留已有内容。',
       fReasoning:'仅使用模型提供的内容。正式环境保存后需重启，本页不会读取对话。',
       fLocale:'仅记录语言偏好，演示界面保持中文。',fAutoConsolidate:'对话结束后用模型挑选值得写入日志的内容。',
       fStyle:'用于整理日志时的表达方式。',fConsSchedule:'从近期日志提取长期有用的内容，需要宿主在线并调用模型。',
       teamEnabled:'需要配置团队连接。演示不会联网，也不会上传资料。',teamUsageReport:'只在本机留痕，与共享开关相互独立。',
       teamSyncIntervalMs:'合并短时间内的同步请求，不会定时轮询。',teamPullPageLimit:'填 0 不指定单次拉取上限。',
       teamUsageLog:'只在启用本机用量记录后使用。请勿填写真实路径。',teamOutboxMaxItems:'超出上限时会丢弃最早的排队项目。',
       teamMaxConflicts:'超出上限时移除最早的冲突记录。',teamServerUrl:'只填写示例地址，不要包含凭据。正式连接设置需重启宿主。',
       fWorkbenchRetryMs:'两次重试之间的等待时间，不改变重试次数。'
      }
      const immediateFields=new Set(['fEmitMode','semMode'])
      const autoNumbers=new Set(['fCompactionRatio','fOfficialHeadroom'])
      const candidatePresets={balanced:[3,40],dense:[6,20]}

      const promptNames=['规则','记忆目录','白板计划','交接记录','日程','外部记忆','外部会话','工作区关系','欢迎标题','欢迎正文','计划更新请求','水位提醒','交接指引']
      const requiresOn={
       fConsScheduleTime:'fConsSchedule',fConsScheduleDays:'fConsSchedule',fMaintScheduleTime:'fMaintSchedule',
       fAutoContinueConfirm:'fAutoContinue',fAutoContinueCooldown:'fAutoContinue',fStyle:'fReflect',
       fConsolidate:'fAutoConsolidate',fConsolidateMax:'fAutoConsolidate',fConsolidateMin:'fAutoConsolidate',
       fSlimEvery:'fTieredInject',fProcLevel:'fProcInject',fGlobalBriefUnattended:'fGlobalBrief',
       fGlobalBriefWatchMemory:'fGlobalBrief',fGlobalBriefWatchDocs:'fGlobalBrief',fGlobalBriefWatchExternal:'fGlobalBrief',fGlobalBriefWatchTeam:'fGlobalBrief'
      }

      const relatedSettings={
       engine:['window','查看对话背景'],window:['policy','预览投递范围'],capacity:['devRetention','调整保留上限'],
       schedule:['devJobs','调整后台任务'],sources:['devBudget','调整简报预算'],skills:['devSkill','调整验证条件'],
       handoff:['devHandoff','查看交接检查'],team:['devConnection','查看团队连接'],devHandoff:['handoff','调整交接时机'],
       devBudget:['window','选择对话内容'],dev:['engine','查看投递时机'],devConnection:['team','调整共享范围'],
       devSync:['team','查看共享设置'],devSkill:['skills','查看技能偏好'],devSearch:['engine','查看查找方式']
      }

      const tasks = Object.create(null)
      const owners = Object.create(null)
      const catalogues = {settings:everydayTasks, tuning:advancedTasks}
      for (const [page, groups] of Object.entries(catalogues)) {
        for (const [, rows] of groups) for (const [key,title,hint,glyph,...blocks] of rows) {
          const pack = ({team:'team',skills:'skills',devSkill:'skills',devConnection:'team',devSync:'team'})[key]
          const ids = blocks.flatMap(block=>block[1])
          tasks[key] = {key,title,hint,glyph,blocks,ids,page,pack}
          for (const id of ids) {
            if (key==='engine' && id==='fCandScheme') continue
            if (!fieldIndex[id] || owners[id]) throw Error('Invalid preference field: '+id)
            owners[id]=key
          }
        }
      }
      function available(key) {
        const task=tasks[key]
        return !!task && iter5Available(task.page) && (!task.pack || iter5Services.preferenceAccess[task.pack]===true)
      }
      function owner(id) {
        return id==='fCandScheme' && !available('dev') ? 'engine' : owners[id]
      }
      function label(id) { return settingLabels[id] || fieldIndex[id].label }
      function search(query) {
        const hits=[]
        const exact=Object.keys(fieldIndex).find(id=>id.toLowerCase()===query)
        for (const task of Object.values(tasks)) {
          if (!available(task.key)) continue
          const fields=task.ids.filter(id=>owner(id)===task.key && (exact ? id===exact :
            [id,fieldIndex[id].key,fieldIndex[id].original,label(id),settingAliases[id]].join(' ').toLowerCase().includes(query)))
          if (fields.length) {
            for (const id of fields) hits.push({key:task.key,field:id,page:task.page,label:label(id),detail:task.title})
          } else if (!exact && [task.title,task.hint,taskAliases[task.key]].join(' ').includes(query)) {
            hits.push({key:task.key,page:task.page,label:task.title,detail:task.hint})
          }
        }
        return hits
      }
      return {fieldIndex,tasks,catalogues,available,owner,label,search,readOnlySettings,prefOptions,prefHints,
        immediateFields,autoNumbers,candidatePresets,promptKeys,promptNames,requiresOn,relatedSettings}
    })()
