// Package switches belong to the simulated DSH host. Only its Save action
// changes availability. A directory visit survives both Save and Undo.
const packTitle=k=>k==='developer'?'开发者工具':names[k]
const descriptions={
 developer:'查看运行详情，按需调整高级参数',team:'按团队查看成员分工与在线状态',
 skills:'审批新技能，管理已启用的技能',recall:'查看记忆为何被引用，并提供反馈',
 graph:'从任意主题查看相邻笔记和工作区',calendar:'安排日程，跟进今天的待办'
}
function packageTile(key){
 const title=packTitle(key),hint=descriptions[key]||packs[key]
 return btn('enablePack:'+key,'<span><b>'+esc(title)+'</b><em>'+esc(hint)+'</em><small>未启用 · 去设置 ↗</small></span>',key,'bare lockedPack',
  'data-pack="'+key+'" aria-haspopup="dialog"')
}
function applyPackages(){
 if(!canLeaveEditor()||inSettings()&&!canLeave())return
 const previous={enabled,packOrder,layoutPack,deskMode,developerHome,confirm:policy.confirm}
 const rows=[...dialog.querySelectorAll('.packLine .switch')]
 const key=b=>b.dataset.a.split(':')[1]
 const next=new Set(rows.filter(b=>b.getAttribute('aria-checked')==='true').map(key))
 const added=[...next].filter(k=>!enabled.has(k)),removed=[...enabled].filter(k=>!next.has(k))
 const home=added.includes('developer')?!!dialog.querySelector('[data-home=dev][aria-pressed=true]'):developerHome
 const layout=$('#layoutPack').checked
 const state={enabled:next,packOrder:rows.map(key),layoutPack:layout,developerHome:home,
  deskMode:!layout&&deskMode==='我的布局'?'标准专业':deskMode,
  confirm:dialog.querySelector('[data-a=policy]').getAttribute('aria-checked')==='true'}
 const target=dialog.querySelector('.located .switch')
 const pack=target?key(target):added[0]||removed[0]
 dialog.close()
 const fromDirectory=!!$('#directoryPage')
 refreshPackages(state,pack,added.includes('developer')&&home)
 const changes=[]
 if(added.length)changes.push('已启用'+added.map(packTitle).join('、'))
 if(removed.length)changes.push('已停用'+removed.map(packTitle).join('、'))
 toast(changes.join('，')||'已保存本次演示设置',()=>{
  if(!canLeaveEditor()||inSettings()&&!canLeave())return false
  refreshPackages(previous,pack)
 },fromDirectory||developerHome&&added[0]==='developer'?undefined:added[0])
}
function refreshPackages(state,pack,replaceHome=false){
 const directory=$('#directoryPage')
 const resume=directory&&{pack,query:$('#dirQuery').value,scroll:$('.dirResults').scrollTop,text:preferText}
 if(directory)panelHistory.get(directory).back()
 $('#memoryTask')?.remove()
 const scroll=main.scrollTop,settingsY=inSettings()?settingsScroller().scrollTop:0
 remember()
 enabled=state.enabled;packOrder=state.packOrder;layoutPack=state.layoutPack;deskMode=state.deskMode
 policy.confirm=state.confirm;editingDesk=null;setHome(state.developerHome)
 if(replaceHome||!available(page)||page==='tuning'&&!available('developer'))go('home')
 else{
  render()
  main.scrollTop=scroll
  if(inSettings())settingsScroller().scrollTop=settingsY
 }
 if(resume)showDirectory(resume)
}
function settings(target){
 const rows=packOrder.map(k=>'<div class="line packLine"><span class="packGlyph">'+icon(k)+'</span><div class="grow"><strong>'+packTitle(k)+'</strong><small class="muted">'+esc(descriptions[k]||packs[k])+'</small></div>'+moves(k)+btn('toggle:'+k,'','','switch','role="switch" aria-label="'+packTitle(k)+'" aria-checked="'+enabled.has(k)+'"')+'</div>').join('')
 modal('DSH 设置','<div class="host packHost"><div class="hostRail"><small>插件设置</small><strong>'+icon('advanced')+' 自动记忆</strong></div>'+
 '<div class="hostContent"><div class="packHeading"><h2>自动记忆</h2><small>离线演示</small></div>'+
 '<p class="muted">记忆库、会话接续和备份维护已内置。按需开启其他功能包。</p>'+
 '<div class="packHeading"><h3>功能包 <small id="packCount" aria-live="polite"></small></h3><button type="button" class="bare" id="reorder" aria-pressed="false">调整顺序</button></div>'+
 '<div class="packRows">'+rows+'</div><div class="integrationState">'+unavailableRow()+'</div>'+
 '<h3>扩展与权限</h3><div class="packRows">'+
 line('自定义布局','在开发者工作台中自由排列卡片','<input aria-label="自定义布局" type="checkbox" id="layoutPack" '+(layoutPack?'checked':'')+'>')+
 line('写入前确认','每次写入记忆前提示核对',btn('policy','','','switch','role="switch" aria-label="写入前确认" aria-checked="'+policy.confirm+'"'))+
 line('本地模型','连接状态与功能包启用状态相互独立','<span class="tag">在线 · 示例</span>')+'</div></div></div>'+
 '<footer class="hostActions"><small id="packStatus" aria-live="polite">更改仅在本次演示生效</small>'+btn('close','取消')+btn('apply','保存设置','','primary')+'</footer>')
 const box=$('.packHost'),order=$('#reorder'),layout=$('#layoutPack')
 const toggle=$('[data-a="toggle:developer"]')
 const prompt=document.createElement('div')
 prompt.className='homePrompt'
 prompt.hidden=true
 prompt.innerHTML='<strong>要替换原来的记忆首页吗？</strong>'+homeChoices()+'<small>保存后生效，可在外观设置中改回。</small>'
 toggle.closest('.line').append(prompt)
 bindHomeChoices(prompt,false)
 function sync(changed){
  const switches=[...box.querySelectorAll('.packLine .switch')]
  const on=b=>b.getAttribute('aria-checked')==='true'
  $('#packCount').textContent='开启 '+switches.filter(on).length+' / '+switches.length
  layout.disabled=!on(toggle)
  layout.closest('.line').querySelector('.muted').textContent=layout.disabled?'启用开发者工具后可选':'在开发者工作台中自由排列卡片'
  prompt.hidden=available('developer')||!on(toggle)
  if(changed){box.dataset.dirty='true';$('#packStatus').textContent='待保存 · 保存后生效'}
 }
 order.onclick=()=>{
  const editing=box.classList.toggle('sorting')
  order.setAttribute('aria-pressed',editing)
  order.textContent=editing?'完成排序':'调整顺序'
 }
 box.addEventListener('click',e=>{
  if(!e.target.closest('.switch,.moves button,[data-home],#layoutPack'))return
  requestAnimationFrame(()=>{
   if(!box.isConnected)return
   sync(true)
   if(e.target.closest('.switch')===toggle&&!prompt.hidden)prompt.scrollIntoView({block:'nearest'})
  })
 })
 updateMoves();sync(false)
 if(target){
  const control=box.querySelector('[data-a="toggle:'+target+'"]')
  if(control){control.closest('.line').classList.add('located');control.focus({preventScroll:true});control.scrollIntoView({block:'center'})}
 }
}
