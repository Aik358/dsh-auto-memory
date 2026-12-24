// Shared state for the two memory-tab editors. Nothing writes into the DSH settings window.
let prefDraft={},savedCooldown=3,draftCooldown=null,previewScenario='human_full',customCandidateDraft=null
const settingsScroller=()=>root.querySelector('.prefScroll')||main
const inSettings=()=>page==='preferences'||page==='tuning'
const savedSetting=k=>k==='activationEmitMode'?window.demoConfig.emit:window.demoConfig.config[k]
const draftValue=k=>Object.hasOwn(prefDraft,k)?prefDraft[k]:savedSetting(k)
const settingValue=id=>draftValue(fieldIndex[id].key)
const settingDefaults={...window.demoConfig.config}
const hasUnsavedSettings=()=>Object.keys(prefDraft).length>0||!!root.querySelector('.nativePrefs input:invalid')
function discardDraft(){
 prefDraft={};draftCooldown=null;customCandidateDraft=null
 for(const el of root.querySelectorAll('.nativePrefs input:invalid')){
  el.setCustomValidity('');el.value=el.defaultValue
 }
}
function chooseCandidateScheme(v){
 const prior=settingValue('fCandScheme')
 if(prior===v)return
 if(prior==='custom'){
  customCandidateDraft=[settingValue('fCandN'),settingValue('fJsExcerpt')]
  delete prefDraft.jsDecideCandidatesN;delete prefDraft.jsDecideExcerptChars
 }
 if(v==='custom'&&customCandidateDraft){
  stageSetting('jsDecideCandidatesN',customCandidateDraft[0])
  stageSetting('jsDecideExcerptChars',customCandidateDraft[1])
 }
 stageSetting('jsDecideCandidateScheme',v)
}
function stageSetting(k,v){
 if(JSON.stringify(savedSetting(k))===JSON.stringify(v))delete prefDraft[k]
 else prefDraft[k]=v
}
function locateSetting(id){
 const row=document.getElementById('row-'+id)
 if(!row||row.hidden)return
 const fold=row.closest('details')
 if(fold)fold.open=true
 row.tabIndex=-1
 const target=row.querySelector('input:not([type=range]):enabled, textarea:enabled, [aria-pressed=true]:enabled')||row
 target.focus({preventScroll:true})
 row.scrollIntoView({block:'center'})
 row.classList.add('locatedSetting')
}
function syncSettingAvailability(){
 for(const row of root.querySelectorAll('[data-inactive]'))row.hidden=!settingVisible(row.dataset.id)
 for(const block of root.querySelectorAll('.settingsBlock'))block.hidden=!block.querySelector('.nativeRow:not([hidden]),.prefJump')
}
function taskHint(key){
 const value=settingValue
 switch(key){
 case 'engine':
  if(!value('fAssocEngine'))return '主动查找已关闭'
  if(!value('fInboxGate'))return '查找已开，暂停提供结果'
  return prefOptions.fEmitMode[value('fEmitMode')]
 case 'window':return value('fInject')?'带入近 '+value('fDays')+' 天的日志':'背景已关闭'
 case 'handoff':return value('fHandoff')?'交接已开启':'交接已关闭'
 case 'capacity':return value('fAutoConsolidate')?'每天最多 '+value('fConsolidateMax')+' 次':'自动记录已关闭'
 case 'team':return value('teamEnabled')?'已选共享 · 未联网':'共享已关闭'
 case 'journal':return value('fReflect')?'每日反思已开':'每日反思已关'
 case 'auto':return value('fUnattended')?'免打扰':value('fUnattendedAuto')?'自动免打扰':'正常提醒'
 case 'look':return prefOptions.fLocale[value('fLocale')]
 case 'sources':return value('fGlobalBrief')?'已开启':'已关闭'
 case 'schedule':return [value('fConsSchedule')&&value('fConsScheduleTime'),value('fMaintSchedule')&&value('fMaintScheduleTime')].filter(Boolean).join(' · ')
 case 'skills':return value('fMemoryHub')?'积累已开启':'积累已关闭'
 case 'dev':{const {n,size}=candidatePlan();return n+' 条 × '+size+' 字符'}
 case 'devBudget':return value('fBudget')+' 字符 / 轮'
 case 'devHandoff':return value('fWaterMode')==='auto'?'自动估算':'固定 '+Math.round(value('fWaterThreshold')*100)+'%'
 default:return ''
 }
}
function settingsIndex(professional){
 const tasks=professional?advancedTasks:everydayTasks
 return '<div class="prefIndex">'+tasks.map(([name,rows])=>{
  const links=rows.filter(([key])=>canUseTask(key)).map(([key,title,hint,glyph])=>{
   const summary=taskHint(key)
   const changed=settingsTasks[key].blocks.some(([,ids])=>ids.some(id=>ownerOf(id)===key&&Object.hasOwn(prefDraft,fieldIndex[id].key)))
   return '<button type="button" data-pref="'+key+'">'+icon(glyph)+'<span><b>'+title+'</b><small>'+hint+'</small></span>'+
    '<span class="prefValue">'+(changed?'待保存':summary)+'</span><span aria-hidden="true">›</span></button>'
  }).join('')
  return links?'<section><h2>'+name+'</h2>'+links+'</section>':''
 }).join('')+'</div>'
}
function prefJump(key,label){
 return canUseTask(key)?'<button type="button" class="bare prefJump" data-pref="'+key+'">'+label+' →</button>':''
}
function candidateSummary(){
 const {n,size,scheme}=candidatePlan()
 return prefOptions.fCandScheme[scheme]+' · '+n+' 条 × '+size+' 字符'
}
function recallCondition(){
 const off=[]
 if(!settingValue('fAssocEngine'))off.push('主动查找')
 if(!settingValue('fInboxGate'))off.push('允许将唤回结果交给 AI')
 if(off.length)return '「'+off.join('」和「')+'」已关闭，暂停提供唤回结果。'
 const mode=settingValue('fEmitMode')
 if(mode==='shadow')return '只观察，记录判断结果，不交给 AI。'
 if(mode==='canary-explicit')return '仅在你明确要求回忆时，才向 AI 提供相关结果。'
 return '主动提供通过相关性判断的结果。'
}
function settingsReadout(section){
 const v=settingValue
 switch(section){
 case 'engine':return recallCondition()
 case 'dev':{
  const {n,size,scheme}=candidatePlan()
  return recallCondition()+'候选摘要最多 '+n+' × '+size+' = '+n*size+' 字符。'+(scheme==='custom'?'实际提供量取决于命中结果。':'选「自定义」可同时调整条数和长度。')
 }
 case 'devHandoff':return v('fWaterMode')==='fixed'?'交接阈值固定为 '+Math.round(v('fWaterThreshold')*100)+'%。自动估算参数暂不参与计算。':'按可用窗口自动估算交接时机。压缩参数留空时沿用宿主设置。'
 case 'window':return v('fInject')?'下方选择决定哪些背景可以进入对话，实际内容还取决于场景。':'对话背景已关闭。保留下面的选择，重新开启后再使用。'
 case 'team':return v('teamEnabled')?'已选择共享。演示不会连接服务器或同步资料。':'共享已关闭。可以预先配置成员和冲突处理，本机用量记录独立控制。'
 case 'devSync':case 'devConnection':return taskHint('team')+'。仅使用虚构数据，演示不会连接团队服务。'
 default:return ''
 }
}
const relatedSettings={
 engine:['window','查看对话背景'],window:['policy','预览投递范围'],capacity:['devRetention','调整保留上限'],
 schedule:['devJobs','调整后台任务'],sources:['devBudget','调整简报预算'],skills:['devSkill','调整验证条件'],
 handoff:['devHandoff','查看交接检查'],team:['devConnection','查看团队连接'],devHandoff:['handoff','调整交接时机'],
 devBudget:['window','选择对话内容'],dev:['engine','查看投递时机'],devConnection:['team','调整共享范围'],
 devSync:['team','查看共享设置'],devSkill:['skills','查看技能偏好'],devSearch:['engine','查看查找方式']
}
function settingsContent(task){
 const {key,professional}=task
 if(key==='about')return '<h3>Auto Memory · F 线离线原型</h3><p>参数参考 3.4.10。此处不会下载、更新或读取本机数据。</p>'+btn('aboutStorage','打开备份维护 →','','bare','type="button"')
 if(key==='policy')return deliveryScope(draftValue,choices,prefCheck)
 const readout=settingsReadout(key)
 const intro=readout?'<div class="prefOutcome" role="status">'+readout+'</div>':''
 const group=([title,ids,fold])=>{
  const fields=ids.map(id=>{
   if(id==='fCandScheme'&&!professional&&available('developer')){
    return '<div class="schemeLink"><span>候选方案 · '+candidateSummary()+'</span>'+prefJump('dev','调整候选摘要')+'</div>'
   }
   return settingControl(id,professional)
  }).join('')
  if(fold)return '<details class="settingsBlock extraPrefs" '+(fold==='team'?'data-sharing '+(settingValue('teamEnabled')?'open':''):'')+'><summary>'+title+'</summary>'+fields+'</details>'
  return '<section class="settingsBlock"><h3>'+title+'</h3>'+fields+'</section>'
 }
 const guide=key==='look'?'<details class="extraPrefs"><summary>重看使用引导</summary><p>在工作总览查看最近变化。按 / 搜索功能或设置。在白板看板展开事件，核对来源和记忆建议。</p></details>':''
 const receipt=(key==='engine'||key==='dev')&&available('recall')?
  '<div class="receipt"><span>历史示例 · '+recallSummary()+'（不随设置更新）</span>'+btn('settingsRecall','查看唤回记录 →','','bare','type="button"')+'</div>':''
 return intro+task.blocks.map(group).join('')+receipt+guide
}
// Settings links keep the originating task, scroll position and one draft.
// Leaving the editor for other operations uses the ordinary leave guard.
function moveSetting(target){
 const dest=settingPage(target.key)
 if(directoryVisit)directoryVisit.page=dest
 prefRoute=target
 if(page!==dest){page=dest;render()}
 else preferenceForm(target)
 settingsScroller().scrollTop=target.y||0
 const anchor=target.focusKey&&root.querySelector('[data-pref="'+target.focusKey+'"]')
 ;(anchor||root.querySelector('.nativeTitle h2'))?.focus({preventScroll:true})
}
function preferenceForm(target){
 const professional=page==='tuning'
 if(professional&&!available('developer'))return go('home')
 if(!canUseTask(target.key)||page!==settingPage(target.key)){
  target=prefRoute={key:professional?'dev':'engine',index:true}
 }
 const task=settingsTasks[target.key],section=task.key
 const index=target.index,back=target.from
 const toIndex=professional?'参数目录':'偏好目录'
 const backName=back&&!back.index?settingsTasks[back.key].title:toIndex
 const link=back?.key===relatedSettings[section]?.[0]&&!back?.index?null:relatedSettings[section]
 const reset=professional?'<button type="button" class="bare resetSettings" hidden>恢复本页默认</button>':''
 const head='<div class="nativeTitle"><button type="button" class="bare prefBack">‹ '+backName+'</button>'+
  '<h2 tabindex="-1">'+task.title+'</h2>'+reset+(link?prefJump(...link):'')+'</div>'
 const detail=()=>head+'<section class="nativeBody panel'+(professional?' devFields':'')+'" data-section="'+section+'">'+settingsContent(task)+'</section>'
 const bar='<div class="nativeActions" hidden><span role="status"></span><button type="button" id="discardPrefs">放弃待保存项</button><button class="primary" type="submit" id="savePrefs">保存修改</button></div>'
 const desk=professional&&!developerHome?btn('developer','返回开发者工作台','','bare','type="button"'):''
 root.innerHTML='<form class="nativePrefs" autocomplete="off"><div class="prefScroll">'+(index?settingsIndex(professional):detail())+(index&&desk?'<div class="prefFoot">'+desk+'</div>':'')+'</div>'+bar+'</form>'
 const form=root.querySelector('form')
 syncSettingAvailability()
 const defaults=task.blocks.flatMap(([,ids])=>ids).filter(id=>!readOnlySettings[id]).map(id=>fieldIndex[id].key)
 const update=()=>{
  for(const row of form.querySelectorAll('.nativeRow')){
   row.querySelector('fieldset').disabled=lockedSetting(row.dataset.id)
   row.classList.toggle('changed',Object.hasOwn(prefDraft,row.dataset.configKey))
  }
  const n=Object.keys(prefDraft).length,bad=!!form.querySelector('input:invalid')
  const resetButton=form.querySelector('.resetSettings')
  if(resetButton)resetButton.hidden=!bad&&!defaults.some(k=>draftValue(k)!==settingDefaults[k])
  const actions=form.querySelector('.nativeActions')
  actions.hidden=!n&&!bad
  const owners=new Set(Object.keys(prefDraft).map(k=>k.startsWith('module:')?'policy':ownerOf(Object.keys(fieldIndex).find(id=>fieldIndex[id].key===k))))
  const title=[...owners].map(k=>settingsTasks[k].title).join('、')
  actions.querySelector('span').textContent=bad?'请先修正标出的输入':n+' 项待保存 · '+title+' · 仅本次演示'+(professional?'，不改变历史记录':'')
  form.querySelector('#savePrefs').disabled=bad||!n
  form.querySelector('#discardPrefs').disabled=!bad&&!n
  const result=form.querySelector('.prefOutcome')
  if(result)result.textContent=bad?'请先修正参数，再查看预览。':settingsReadout(section)
 }
 function refresh(){
  const y=settingsScroller().scrollTop,opened=[...form.querySelectorAll('details')].map(d=>d.open)
  const focused=document.activeElement.closest('[data-id]')?.dataset.id
  preferenceForm(target)
  root.querySelectorAll('details').forEach((d,i)=>d.open=opened[i])
  if(focused)root.querySelector('[data-id="'+focused+'"] :is([aria-pressed=true],input:enabled)')?.focus({preventScroll:true})
  settingsScroller().scrollTop=y
 }
 for(const box of form.querySelectorAll('.nativeRow')){
  const id=box.dataset.id,key=box.dataset.configKey
  for(const el of box.querySelectorAll('input:not([data-pref-key]),textarea')){
   el.setAttribute('aria-label',settingLabel(id)+(el.type==='range'?'滑杆':''))
   if(box.querySelector('small'))el.setAttribute('aria-describedby','hint-'+id)
   if(el.type==='text'||el.type==='time')el.value=draftValue(key)??''
   if(id==='fDayBoundary')el.value=[Math.floor(draftValue(key)/60),draftValue(key)%60].map(n=>String(n).padStart(2,'0')).join(':')
   el.oninput=()=>{
    el.setCustomValidity('')
    if(el.type==='checkbox'&&!el.checked){
     const invalid=[...form.querySelectorAll('input:invalid')].find(input=>{
      const child=input.closest('.nativeRow')?.dataset.id
      return requiresOn[child]===id||(id==='fActivationDeliveryCooldown'&&child==='fActivationDeliveryCooldownMinutes')
     })
     if(invalid){el.checked=true;invalid.reportValidity();return}
    }
    let v=el.type==='checkbox'?el.checked:['range','number'].includes(el.type)?(el.value===''?undefined:el.valueAsNumber):el.value
    if(id==='fAutoSum'){
     v=el.value.split(/[,，]/).map(x=>x.trim()).filter(Boolean)
     if(v.some(t=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)))el.setCustomValidity('请使用 24 小时时间，例如 09:00,18:00。')
    }
    if(id==='fInjectWaterPct'){
     v=el.value.trim().replaceAll('，',',')
     if(v!=='0'&&v.split(/[,;\s]+/).some(x=>!(Number(x)>=1&&Number(x)<=100)))el.setCustomValidity('输入 1–100 的百分比，或填 0 关闭。')
    }
    let error=box.querySelector('.fieldError')
    if(!el.validity.valid){
     if(!error){error=document.createElement('small');error.className='fieldError';error.setAttribute('role','alert');box.querySelector('.fieldText').append(error)}
     error.textContent=el.type==='number'?'请输入 '+el.min+(el.max?'–'+el.max:' 或更大')+'，步长 '+el.step+'。':el.validationMessage
     el.setAttribute('aria-invalid','true')
     update();return
    }
    error?.remove()
    for(const peer of box.querySelectorAll('input')){peer.removeAttribute('aria-invalid');if(peer!==el)peer.value=el.value}
    if(id==='fDayBoundary')v=el.valueAsNumber/60000
    if(id==='fActivationDeliveryCooldown'){
     if(!el.checked)draftCooldown=draftValue(key)
     v=el.checked?(draftCooldown??savedSetting(key)??savedCooldown):null
    }
    if(id==='fExclude')v=el.value.split(/\r?\n/).filter(Boolean)
    if(id==='teamEnabled')for(const fold of form.querySelectorAll('[data-sharing]'))fold.open=v
    stageSetting(key,v)
    if(id==='fActivationDeliveryCooldown'&&!form.querySelector('input:invalid'))refresh()
    else update()
   }
  }
 }
 form.onchange=e=>{
  const k=e.target.dataset.prefKey
  if(!k)return
  if(k.startsWith('prompt:')){
   const next={...draftValue('promptSectionToggles')},name=k.slice(7)
   const saved=savedSetting('promptSectionToggles')||{}
   if(e.target.checked&&!Object.hasOwn(saved,name))delete next[name]
   else next[name]=e.target.checked
   stageSetting('promptSectionToggles',next)
  }else{
   const [,preset,module]=k.split(':')
   if(!Object.hasOwn(window.demoConfig.config,k)&&e.target.checked===policySamples.scenarios[preset][module])delete prefDraft[k]
   else stageSetting(k,e.target.checked)
  }
  update()
 }
 form.onclick=e=>{
  const b=e.target.closest('button')
  if(!b)return
  if(b.id==='discardPrefs'){discardDraft();refresh();return}
  if(b.classList.contains('resetSettings')){
   if(section==='dev')customCandidateDraft=null
   for(const key of defaults)stageSetting(key,settingDefaults[key])
   refresh();return
  }
  if(!b.dataset.pref&&!b.dataset.value&&!b.classList.contains('prefBack'))return
  if(!form.reportValidity())return
  if(b.dataset.pref){
   const next=b.dataset.pref
   if(back&&back.key===next&&!back.index)return moveSetting(back)
   return moveSetting({key:next,from:{...target,y:settingsScroller().scrollTop,focusKey:next}})
  }
  if(b.classList.contains('prefBack'))return moveSetting(back||{key:section,index:true,focusKey:section})
  const id=b.closest('[data-id]').dataset.id,v=b.dataset.value
  if(id==='policyPreset'){previewScenario=v;refresh();return}
  if(immediateFields.has(id)){
   const holder=id==='fEmitMode'?window.demoConfig:window.demoConfig.config
   const key=id==='fEmitMode'?'emit':'semanticEngineMode',prior=holder[key]
   if(prior===v)return
   holder[key]=v
   toast((id==='fEmitMode'?'提供时机':'查找方式')+'已即时生效',()=>{
    holder[key]=prior
    if(inSettings())preferenceForm(prefRoute)
   })
  }else if(id==='fCandScheme')chooseCandidateScheme(v)
  else stageSetting(fieldIndex[id].key,v)
  refresh()
 }
 form.onsubmit=e=>{
  e.preventDefault()
  if(!form.reportValidity()||!Object.keys(prefDraft).length)return
  const cfg=window.demoConfig.config
  Object.assign(cfg,prefDraft)
  savedCooldown=cfg.activationDeliveryCooldownMinutes??draftCooldown??savedCooldown
  discardDraft();refresh();toast('修改已保存到本次演示')
 }
 update()
}

// Each common content type has a single editing location. The scenario
// displays its effective scope and explains the first exclusion that applies.
function deliveryScope(value,options,check){
 const labels={rules:'规则',plan:'白板计划',handoff:'交接记录',events:'事件',portrait:'用户画像',semantic:'语义记忆',calendar:'日程',externalMemory:'外部记忆',workspaceMap:'工作区关系',recentLogs:'近期日志',reflection:'反思',diagnostics:'诊断'}
 const {scenarios,links,needsHandoff}=policySamples
 const preset=previewScenario,defaults=scenarios[preset]
 const allow=value('injectEnabled')!==false,sections=value('promptSectionToggles')||{}
 const handoff=value('handoffEnabled')!==false
 const inherited=Object.entries(links).map(([id,key])=>{
  const reason=!allow?'记忆使用已关':sections[key]===false?'内容已关闭':!handoff&&needsHandoff.includes(id)?'交接已关闭':!defaults[id]?'本场景省略':'允许'
  return '<div data-scope="'+id+'"><span>'+labels[id]+'</span><b>'+reason+'</b></div>'
 }).join('')
 const other=Object.entries(defaults).filter(([id])=>!links[id]).map(([id,on])=>{
  const k='module:'+preset+':'+id
  return check(k,labels[id]||id,allow&&(value(k)??on),!allow)
 }).join('')
 return '<div data-id="policyPreset">'+options('预览场景',prefOptions.policyPreset,preset)+'</div>'+
  '<p>切换场景只改变预览。日常对应对话，自动化对应后台任务。允许使用的内容仍需按需选取。</p>'+
  '<div class="scopeHead"><h3>沿用对话设置</h3><button type="button" class="bare" data-pref="window">调整内容范围 →</button>'+
  (!handoff?'<button type="button" class="bare" data-pref="handoff">查看交接设置 →</button>':'')+'</div>'+
  '<div class="scopeReadout">'+inherited+'</div>'+
  '<h3 class="prefGroup">本场景的补充内容</h3><div class="prefChecks">'+other+'</div>'+
  '<p>'+(allow?'补充选择仅保留在本次演示。这里展示兼容配置，不读取工作区已保存的独立策略。':'已关闭「带入记忆背景」。重新开启后恢复原有选择。')+'</p>'
}
