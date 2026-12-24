window.demoConfig={emit:'canary-explicit'}
const devLinks=Object.fromEntries(advancedTasks.flatMap(([,rows])=>rows.map(([key,title,hint])=>[key,[title,hint]])))
function registerTools(){
 catalog.push(['开发者工具',[
  ['developer','developer','开发者工作台','开发者工具 运行详情 性能监控 调参 高级设置 开发者参数'],
  ...Object.entries(devLinks).map(([id,[label,hint]])=>['settings',id,label,'开发者参数 开发者工具 调参 高级设置 '+hint])
 ]])

 for(const group of catalog)group[1]=group[1].filter(r=>!['packs','board','customize'].includes(r[1]))
 catalog[3][1].unshift(['settings','appearance','外观设置','导航密度 导航宽度 侧栏宽度 固定侧栏 固定导航 取消固定 按需展开 随窗口 浮动 图标 紧凑 布局 预设 自定义显示 首页显示 皮肤 主题 插画 赛博朋克 深色'],['settings','allSettings','记忆偏好','全部设置 完整设置 所有设置 详细配置 原版参数 投递时机'])
}
function sortedRows(group,rows,query){
 const entries=[],locked=new Set()
 for(const row of rows){
  const [key,id]=row
  if(!available(key)){
   if(locked.has(key)||!packOrder.includes(key))continue
   locked.add(key)
   // One searchable package tile covers all its actions. Never expose raw
   // field names or render the professional forms until they are enabled.
   const aliases=rows.filter(r=>r[0]===key).map(r=>r.slice(2).join(' ')).join(' ')
   entries.push([key,key,packTitle(key),'未启用 功能包 开启 '+aliases+' '+descriptions[key]])
  }else if(!devLinks[id]||canUseTask(id))entries.push(row)
 }
 if(query&&['个性偏好','开发者工具'].includes(group)){
  const professional=group==='开发者工具'
  if(!professional)for(const task of Object.values(settingsTasks)){
   if(!task.professional&&canUseTask(task.key))entries.push(['settings','group_'+task.key,task.title,[group,task.hint,taskAliases[task.key]].join(' ')])
  }
  for(const [id,f] of Object.entries(fieldIndex)){
   const owner=ownerOf(id)
   if(!settingVisible(id)||settingsTasks[owner].professional!==professional)continue
   entries.push(['settings','field_'+id,settingLabel(id),[f.original,f.label,f.key,id,settingAliases[id]].join(' ')])
  }
 }
 const sorted=entries.filter(r=>r[0] in packs).sort((a,b)=>packOrder.indexOf(a[0])-packOrder.indexOf(b[0]))
 return entries.map(r=>r[0] in packs?sorted.shift():r)
}
function openExtraRoute(id){
 if(id==='appearance'){go('appearance');return true}
 if(id==='allSettings'){openControls('engine',false,null,true);return true}
 if(Object.hasOwn(devLinks,id)){openControls(id);return true}
 const [kind,k]=id.split('_')
 if(kind==='field'&&fieldIndex[k]){
  if(settingVisible(k))openControls(ownerOf(k),false,k)
  return true
 }
 if(kind==='group'&&settingsTasks[k]){openControls(k);return true}
 return false
}
function settingDestination(id){
 if(id.startsWith('field_')){
  const task=settingsTasks[ownerOf(id.slice(6))]
  return (task.professional?'开发者参数':'记忆偏好')+' · '+task.title
 }
 if(id.startsWith('group_'))return '记忆偏好'
 if(id==='allSettings')return '查找、记录和共享方式'
 if(id==='developer')return '运行详情与性能监控'
 return devLinks[id]?.[1]
}
function summaryFor(k){
 if(k==='calendar'){
 const list=days[18]||window.extraData.calendarItems
 return '今日 '+list.length+' 项'
 }
 if(k==='team')return window.demoConfig.config.teamEnabled?'分工示例':'团队共享已关闭'
 if(k==='recall'){
  const {recallItems,state}=window.extraData
  const votes=recallItems.filter(item=>state.recall.feedback[item.id]).length
  return '最近 '+recallItems.length+' 条'+(votes?' · 已反馈 '+votes+' 条':'')
 }
 if(k==='storage')return window.workSummary().storage.split(' · ').pop()
 return window.workSummary()[k]||hints[k]
}
function setupPacks(){
 const toggle=$('[data-a="toggle:developer"]')
 const prompt=document.createElement('div')
 prompt.className='homePrompt'
 prompt.hidden=true
 prompt.innerHTML='<strong>要替换原来的记忆首页吗？</strong>'+homeChoices()+'<small>保存后生效，以后可以在记忆页的外观设置中改回。</small>'
 toggle.closest('.line').querySelector('.grow').append(prompt)
 bindHomeChoices(prompt,false)
 toggle.addEventListener('click',()=>requestAnimationFrame(()=>{
  prompt.hidden=available('developer')||toggle.getAttribute('aria-checked')!=='true'
  if(!prompt.hidden)prompt.scrollIntoView({block:'nearest'})
 }))
 $('.hostContent').insertAdjacentHTML('beforeend',line('自定义布局','可选 · 开启开发者工具后可编排卡片','<input aria-label="自定义布局" type="checkbox" id="layoutPack" '+(layoutPack?'checked':'')+'>'))
 $('.hostContent h2').textContent='自动记忆 · 能力管理'
 $('.hostContent p').textContent='仅本次演示生效。投递和调参请前往「记忆 → 全部功能」。'
}
function canLeave(){
 if(!hasUnsavedSettings())return true
 if(!confirm('离开并放弃所有待保存的修改？即时生效的选择将保留。'))return false
 discardDraft()
 return true
}
function openControls(key,dev=false,field=null,index=false){
 if(dev)key='dev'
 if(!canUseTask(key))return
 if(inSettings()&&!canLeave())return
 prefRoute={key,index,field}
 names.tuning='开发者参数'
 go(settingPage(key))
 if(field)locateSetting(field)
}
function completeAction(a,k){
 if(a==='appearance')go('appearance')
 else if(a==='allSettings')openControls('engine',false,null,true)
 else if(a==='tuningIndex')openControls('dev',false,null,true)
 else if(a==='reduce'||a==='expandAll'){
  if(!canLeaveEditor())return true
  const before=reducedView
  reducedView=a==='reduce'
  render()
  toast(reducedView?'已临时精简首页和导航，全部功能仍可用':'已恢复你的首页和导航',()=>{
   reducedView=before;render()
  })
 }else return false
 return true
}
