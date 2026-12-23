const groups={
 engine:'查找与回忆',window:'记忆注入',capacity:'记录与归档',skills:'技能积累',policy:'投递策略',
 handoff:'长会话接续',auto:'自动化与免打扰',store:'存储与外部记忆',look:'外观与交互',skin:'皮肤素材',team:'团队设置',about:'关于与维护'
}
const modules={home:'工作统计与回顾',library:'冲突、检索与日志',handoff:'接续与交接账本',calendar:'日历与提醒',skills:'技能观察与审批',recall:'唤起回顾与审查',mindmap:'工作区关系',storage:'存储与迁移',team:'团队同步与冲突',stats:'详细统计'}
const modes={'仅观察':'shadow','明确要求时':'canary-explicit','主动提供':'active'}
window.demoConfig={emit:'canary-explicit'}
const deliveryLabel=()=>Object.keys(modes).find(k=>modes[k]===window.demoConfig.emit)
function setDelivery(label){window.demoConfig.emit=modes[label]}
function registerTools(){
 catalog[3][1].splice(1,0,['settings','allSettings','全部设置','完整设置 所有设置 详细配置 原版参数 开发者工具'])
}
function sortedRows(group,rows,query){
 const entries=[...rows]
 if(group==='设置与显示'&&query){
  entries.push(...Object.entries(groups).map(([k,label])=>['settings','group_'+k,label,group]))
  for(const [id,f] of Object.entries(fieldIndex))entries.push(['settings','field_'+id,f.label,[f.original,f.key,id].join(' ')])
 }
 if(group==='管理与维护'&&query)entries.push(...Object.entries(modules).map(([k,t])=>[k==='mindmap'?'graph':k,'module_'+k,t,'完整操作']))
 const sorted=entries.filter(r=>r[0] in packs).sort((a,b)=>packOrder.indexOf(a[0])-packOrder.indexOf(b[0]))
 return entries.map(r=>r[0] in packs?sorted.shift():r)
}
function openExtraRoute(id){
 const [kind,k]=id.split('_')
 if(!['group','module','field','allSettings'].includes(kind))return false
 document.body.classList.remove('drawer');syncMenu()
 if(kind==='module')openModule(k)
 else if(kind==='field'){const field=fieldIndex[k];openControls(field.section,false,field)}
 else openControls(k||'engine')
 return true
}
function summaryFor(k){
 if(k==='calendar'){
 const list=days[18]||window.extraData.calendarItems
 return '今日 '+list.length+' 项'
 }
 return window.workSummary()[k]||hints[k]
}
function setupPacks(){
 const rail=$('.hostRail')
 const links=btn('allSettings','全部设置','advanced','bare')+btn('dev','开发者工具','','bare devLink')
 rail.insertAdjacentHTML('beforeend',links)
 $('.hostContent h2').insertAdjacentHTML('afterend','<div class="smallLinks">'+links+'</div>')
 $('.hostContent h3').insertAdjacentHTML('afterend','<small>首次展示全部五项。仅想少看几项，可在工作总览选择「精简显示」。</small>')
}
function canLeave(){
 const doc=$('#suiteSection')?.contentDocument
 return !doc?.querySelector('[data-i5-dirty=true],[data-f-dirty]')||confirm('放弃未保存的参数修改？')
}
function surface(title,kind,target){
 const fromPacks=!!$('.host')&&dialog.open
 if(fromPacks){
  $('.host').hidden=true;$('.hostActions').hidden=true
  $('#heading').textContent=title
 }else modal(title,'')
 const panel=document.createElement('section')
 panel.className='fullPanel'
 const choices=kind==='module'?modules:groups
 panel.innerHTML='<div class="surfaceBar">'+(fromPacks?btn('devBack','功能包','back','bare'):'')+
 '<select id="sectionPick" aria-label="选择功能">'+Object.entries(choices).map(([key,text])=>'<option value="'+key+'">'+text+'</option>').join('')+'</select>'+
 '<small>离线示例 · 请勿填写真实信息</small></div><iframe id="suiteSection" title="'+title+'" name="'+kind+'"></iframe>'
 dialog.append(panel)
 const frame=$('#suiteSection'),pick=$('#sectionPick')
 pick.value=target.key
 frame.route=target
 frame.srcdoc=parent.demoSource()
 pick.onchange=()=>{
  if(kind==='controls')frame.contentWindow.selectSection?.(pick.value)
  else if(canLeave()){frame.route={key:pick.value};frame.srcdoc=parent.demoSource()}
  else pick.value=frame.route.key
 }
 panel.leave=()=>{
  if(!canLeave())return
  if(!fromPacks){dialog.close();panel.remove();return}
  panel.remove();$('.host').hidden=$('.hostActions').hidden=false
  $('#heading').textContent='DSH 设置'
  if(!$('#delivery').dataset.edited)$('#delivery').value=deliveryLabel()
  $('.host button[data-a=allSettings]')?.focus()
 }
 dialog.scrollTop=0
}
function openModule(key){
 const pack=key==='mindmap'?'graph':key
 if(!available(pack))return settings(pack)
 surface('完整操作','module',{key})
}
function openControls(key,dev=false,field=null){
 surface('自动记忆 · 全部设置','controls',{key,dev,field})
}
dialog.addEventListener('cancel',e=>{if($('.fullPanel')){e.preventDefault();$('.fullPanel').leave()}})
dialog.addEventListener('change',e=>{if(e.target.id==='delivery')e.target.dataset.edited='1'})
function completeAction(a,k){
 if(a==='allSettings')openControls('engine')
 else if(a==='module')openModule(k)
 else if(a==='devBack'||(a==='close'&&$('.fullPanel')))$('.fullPanel').leave()
 else if(a==='simplify'){
  modal('精简显示','<p>保留工作总览、记忆浏览、会话接续和备份维护。首页保留记忆关系，其他扩展可通过「全部功能」找到。功能包和设置保持不变。</p><div class="row">'+btn('close','取消')+btn('expandAll','显示全部')+btn('reduce','只看常用','','primary')+'</div>')
 }else if(a==='reduce'||a==='expandAll'){
  const before=[new Set(navVisible),[...hidden]]
  navVisible=new Set(a==='reduce'?[]:defaults)
  hidden.clear()
  if(a==='reduce')for(const k of ['calendar','team','skills','recall','storage'])hidden.add(k)
  dialog.close();render()
  toast(a==='reduce'?'已精简首页和导航，功能仍可搜索':'已显示全部已启用功能',()=>{
   navVisible=before[0];hidden.clear();before[1].forEach(k=>hidden.add(k));render()
  })
 }else return false
 return true
}
