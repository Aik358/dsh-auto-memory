// Labels describe a decision. Configuration names are retained as search aliases.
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
const settingLabel=id=>settingLabels[id]||fieldIndex[id].label
const prefHints={
 fAssocEngine:'自动寻找与当前对话相关的内容，可能增加模型用量。关闭并保存会清空观察数据，保留记忆原文。',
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
 fInjectWaterPct:'填 1–100，多个触发点用逗号分隔，例如 25,50。填 0 关闭。',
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
function candidatePlan(){
 const scheme=settingValue('fCandScheme')
 const [n,size]=candidatePresets[scheme]||[settingValue('fCandN'),settingValue('fJsExcerpt')]
 return {scheme,n,size}
}
function choices(label,opts,v){
 return '<div class="prefChoices" role="group" aria-label="'+label+'">'+Object.entries(opts).map(([id,name])=>
  '<button type="button" data-value="'+id+'" aria-pressed="'+(id===v)+'">'+name+'</button>'
 ).join('')+'</div>'
}
function prefCheck(k,name,v,off=false){
 return '<label class="checkItem"><input type="checkbox" data-pref-key="'+k+'" '+(v?'checked ':'')+(off?'disabled':'')+'>'+name+'</label>'
}
const promptNames=['规则','记忆目录','白板计划','交接记录','日程','外部记忆','外部会话','工作区关系','欢迎标题','欢迎正文','计划更新请求','水位提醒','交接指引']
const requiresOn={
 fConsScheduleTime:'fConsSchedule',fConsScheduleDays:'fConsSchedule',fMaintScheduleTime:'fMaintSchedule',
 fAutoContinueConfirm:'fAutoContinue',fAutoContinueCooldown:'fAutoContinue',fStyle:'fReflect',
 fConsolidate:'fAutoConsolidate',fConsolidateMax:'fAutoConsolidate',fConsolidateMin:'fAutoConsolidate',
 fSlimEvery:'fTieredInject',fProcLevel:'fProcInject',fGlobalBriefUnattended:'fGlobalBrief',
 fGlobalBriefWatchMemory:'fGlobalBrief',fGlobalBriefWatchDocs:'fGlobalBrief',fGlobalBriefWatchExternal:'fGlobalBrief',fGlobalBriefWatchTeam:'fGlobalBrief'
}
function lockedSetting(id){
 if(id==='fEmitMode')return !settingValue('fAssocEngine')||!settingValue('fInboxGate')
 if(id==='fCandN'||id==='fJsExcerpt')return settingValue('fCandScheme')!=='custom'
 if(id==='fWaterThreshold')return settingValue('fWaterMode')!=='fixed'
 if(id==='fActivationDeliveryCooldownMinutes')return settingValue(id)==null
 if(requiresOn[id])return !settingValue(requiresOn[id])
 return false
}
function numericSetting(id,v){
 const f=fieldIndex[id]
 const min=f.min??0,max=f.max,step=f.step||1
 const attrs=' min="'+min+'" step="'+step+'" '+(max!=null?'max="'+max+'" ':'')+'value="'+(v??'')+'"'
 const range=max!=null&&v!=null&&!autoNumbers.has(id)
 const hint=autoNumbers.has(id)?'placeholder="自动"':v!=null?'required':'placeholder="关闭"'
 return (range?'<input type="range" aria-label="'+settingLabel(id)+'滑杆"'+attrs+'>':'')+
  '<input type="number" id="'+id+'" '+attrs+' '+hint+'>'
}
function settingControl(id,professional){
 const field=fieldIndex[id],label=settingLabel(id)
 const v=settingValue(id),disabled=lockedSetting(id)
 const hint=prefHints[id]??field.hint??''
 let control
 if(readOnlySettings[id]){
  const historical=id==='fExtBudget'||id==='fHandoffPlan'
  control='<small>'+(historical?esc(v)+' 字符 · ':'')+readOnlySettings[id]+'</small>'
 }else if(id==='fDayBoundary')control='<input id="'+id+'" type="time" required>'
 else if(id==='fPromptSections')control='<div class="prefChecks">'+promptKeys.map((key,i)=>prefCheck('prompt:'+key,promptNames[i],v?.[key]!==false,[10,11].includes(i))).join('')+'</div>'
 else if(prefOptions[id]){
  const opts={...prefOptions[id]}
  if(id==='fCandScheme'){
   opts.balanced='平衡 · 3 × 40';opts.dense='广泛 · 6 × 20'
   if(!professional){
    if(savedSetting(field.key)!=='custom')delete opts.custom
    else opts.custom='已存的自定义方案'
   }
  }
  control=choices(label,opts,v)
 }else if(id==='fActivationDeliveryCooldown'||typeof v==='boolean'){
  control='<input id="'+id+'" type="checkbox" role="switch" '+((id==='fActivationDeliveryCooldown'?v!=null:v)?'checked':'')+'>'
 }else if(id==='fPromptCustom'||id==='fExclude'){
  control='<textarea id="'+id+'" rows="3">'+esc(Array.isArray(v)?v.join('\n'):typeof v==='string'?v:'')+'</textarea>'
 }else if(typeof v==='number'||field.min!=null||id==='fActivationDeliveryCooldownMinutes'){
  const amount=disabled&&id==='fCandN'?candidatePlan().n:disabled&&id==='fJsExcerpt'?candidatePlan().size:v
  control=numericSetting(id,amount)
 }else control='<input id="'+id+'" autocomplete="off" '+(id.endsWith('Time')?'type="time" required':'type="text"')+'>'
 const bounds=field.min!=null?' · '+field.min+(field.max!=null?'–'+field.max:' 起'):''
 const caption=professional?'<code>'+field.key+bounds+'</code>':''
 const flag=immediateFields.has(id)?'<span class="liveChoice">即时生效 · 可撤销</span>':''
 const title='<b id="label-'+id+'">'+esc(label)+'</b>'+flag
 const description=hint&&!readOnlySettings[id]?'<small id="hint-'+id+'">'+esc(hint)+'</small>':''
 return '<div class="nativeRow'+(professional?' devRow':'')+'" id="row-'+id+'" data-id="'+id+'" data-config-key="'+field.key+'"'+
  (readOnlySettings[id]?' data-inactive aria-disabled="true"':'')+'><div class="fieldText">'+title+description+caption+
  '</div><fieldset aria-labelledby="label-'+id+'" '+(disabled?'disabled':'')+'>'+control+'</fieldset></div>'
}
