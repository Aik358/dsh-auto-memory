// F owns the task order. The release only supplies field names, limits and sample values.
// [id, title, purpose, icon, [group title, fields, optional disclosure]...]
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

const settingsTasks={},fieldOwners={}
for(const [catalogue,professional] of [[everydayTasks,false],[advancedTasks,true]]){
 for(const [,rows] of catalogue)for(const [key,title,hint,glyph,...blocks] of rows){
  const pack=({team:'team',skills:'skills',devSkill:'skills',devConnection:'team',devSync:'team'})[key]
  settingsTasks[key]={key,title,hint,glyph,blocks,professional,pack}
  for(const [,ids] of blocks)for(const id of ids){
   // The basic preset picker is replaced by a readout and a link when tuning is available.
   if(id==='fCandScheme'&&!professional)continue
   if(!fieldIndex[id]||fieldOwners[id])throw Error('Invalid field assignment: '+id)
   fieldOwners[id]=key
  }
 }
}
for(const id of Object.keys(fieldIndex))if(!fieldOwners[id])throw Error('Unassigned setting: '+id)
const canUseTask=key=>{
 const task=settingsTasks[key]
 return !!task&&(!task.professional||available('developer'))&&(!task.pack||available(task.pack))
}
const ownerOf=id=>id==='fCandScheme'&&!available('developer')?'engine':fieldOwners[id]
const settingPage=key=>settingsTasks[key]?.professional?'tuning':'preferences'
const readOnlySettings={
 fExtBudget:'旧版外部记忆上限，已停用',fHandoffPlan:'旧版白板长度，已停用',
 teamSyncTransport:'S3 对象存储 · 仅展示',teamAccessKeyId:'演示不接收凭据',teamSecretAccessKey:'演示不接收凭据',
 teamE2E:'演示未接入加密服务',teamEndpoint:'HTTP 未接入',teamPushPath:'HTTP 未接入'
}
const settingVisible=id=>canUseTask(ownerOf(id))&&(!readOnlySettings[id]||!parent.hideUnavailableSettings())
const taskAliases={policy:'投递策略 投递范围'}
const settingAliases={
 fCandScheme:'候选方案 参考范围 参考条数 平衡 广泛',fCandN:'候选数 候选条数 参考多少条',
 fJsExcerpt:'候选摘要 摘要字数 每条字数 摘要长度 候选字数',fEmitMode:'投递时机 何时提供 何时想起',
 fActivationDeliveryCooldownMinutes:'投递冷却 重复投递',fJsCooldown:'冷却轮次 判定间隔 再判定',
 fWorkbenchRetryMs:'重试间隔 失败重试',fWaterThreshold:'交接阈值 水位阈值',
 fGlobalBrief:'外部来源监听 外部资料',teamUsageReport:'本机用量留痕 行为数据上报',
 fDayBoundary:'日志日期 跨天',fStyle:'反思风格',fSnapGap:'快照间隔'
}
