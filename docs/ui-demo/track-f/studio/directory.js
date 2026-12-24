// The directory and task editors share one main surface. Temporarily detach
// the caller so its live inputs, listeners and scroll position can be restored.
const panelHistory=new WeakMap()
const activePanel=()=>main.querySelector(':scope > :is(#directoryPage,#memoryTask)')
function closeNoteTools(){
 $('#noteTools')?.remove()
 $('header [data-a=actions]')?.setAttribute('aria-expanded','false')
}
function dismissFlyouts(){
 dismissMore()
 clearWritePrompt()
 document.body.classList.remove('drawer')
 syncMenu()
}
function focusCaller(prior){
 const target=prior?.getClientRects().length?prior:$('#top [data-a=menu]')||$('#top [data-a=home]')
 target?.focus({preventScroll:true})
}
function mountPanel(el){
 const previous=activePanel(),y=main.scrollTop,prior=document.activeElement
 const caller=prior?.closest('#noteTools')?$('header [data-a=actions]'):prior
 const offsets=previous?[...previous.querySelectorAll('.dirResults,.navStudio,textarea')].map(node=>[node,node.scrollTop]):[]
 closeNoteTools()
 previous?.remove()
 main.append(el)
 syncRailLocation()
 main.scrollTop=0
 const back=()=>{
  if(!el.isConnected)return
  clearWritePrompt()
  el.remove()
  if(previous)main.append(previous)
  syncRailLocation()
  for(const [node,top] of offsets)node.scrollTop=top
  main.scrollTop=y
  if(previous?.id==='directoryPage'&&!previous.contains(caller))$('#dirQuery').focus({preventScroll:true})
  else focusCaller(caller)
 }
 panelHistory.set(el,{previous,back})
 return back
}
function canLeaveEditor(all=true){
 for(let el=activePanel();el;el=all&&panelHistory.get(el)?.previous){
  if(el.dataset.dirty==='true')return confirm('放弃尚未保存的'+taskPages[el.dataset.kind].title+'修改？')
 }
 return true
}
function resumeCaller(id,kind){
 const current=activePanel(),entry=panelHistory.get(current)
 if(entry?.previous?.id!==id||entry.previous.dataset.kind!==kind)return false
 if(canLeaveEditor(false))entry.back()
 return true
}
let preferText=true
// One directory visit, scoped to its destination. Opening the directory
// manually always starts a new search. Back restores the previous one.
let directoryVisit=null,settingsOrigin=null
// Both history and maintenance are temporary visits from a settings task.
function visitFromSettings(dest,trigger){
 if(!inSettings()||!available(dest)||!canLeave())return
 settingsOrigin={dest,trigger,route:prefRoute,visit:directoryVisit,y:settingsScroller().scrollTop}
 if(dest==='storage')maintenance='backup'
 if(dest==='recall')recallView='全部'
 go(dest)
}
function backToSettings(){
 if(!settingsOrigin||settingsOrigin.dest!==page)return
 const {route,visit,y,trigger}=settingsOrigin
 settingsOrigin=null
 if(!canUseTask(route.key))return go('home')
 directoryVisit=visit
 prefRoute=route
 go(settingPage(route.key))
 settingsScroller().scrollTop=y
 root.querySelector('[data-a="'+trigger+'"]')?.focus({preventScroll:true})
}
function returnToDirectory(){
 if(!directoryVisit||inSettings()&&!canLeave())return
 const visit=directoryVisit
 directoryVisit=null
 if($('#memoryTask'))$('#memoryTask').remove()
 if(visit.readingState){
  const previous=visit.readingState
  ;({filter,tab,reading,selected,focus}=previous)
  fromTask=null;fromMap=false
 }
 if(visit.settingsRoute)prefRoute=visit.settingsRoute
 if(visit.origin!==page)go(visit.origin)
 else render()
 if(visit.readingState){
  ;({listTop,articleTop}=visit.readingState)
  if($('.items'))$('.items').scrollTop=listTop
  if($('.article'))$('.article').scrollTop=articleTop
 }
 if(inSettings())settingsScroller().scrollTop=visit.originY
 else main.scrollTop=visit.originY
 showDirectory(visit)
}
function directoryCrumb(){
 return directoryVisit?'<span aria-hidden="true">›</span>'+btn('directoryBack','全部功能','','bare','title="返回全部功能，保留搜索位置"'):''
}
function bindDirectoryTask(){
 const back=$('#memoryTask .taskBack')
 back.textContent='全部功能'
 back.onclick=()=>{if(canLeaveEditor(false))returnToDirectory()}
}
function showDirectory(resume){
 dismissFlyouts()
 if($('#directoryPage')){ $('#dirQuery').focus({preventScroll:true});return }
 if(!resume&&resumeCaller('directoryPage'))return
 const origin=resume?.origin||page
 const readingState=resume?.readingState||(page==='library'?{
  filter,tab,reading,selected,focus,listTop:$('.items')?.scrollTop||0,articleTop:$('.article')?.scrollTop||0
 }:null)
 const el=document.createElement('section')
 el.id='directoryPage';el.setAttribute('aria-label','全部功能')
 el.innerHTML='<div class="dirBody"><div class="dirTop"><button id="dirBack" class="bare">‹ 返回</button><strong>全部功能</strong><input id="dirQuery" type="search" aria-label="搜索功能和设置" placeholder="搜索功能或设置" autofocus><button id="dirNames"></button></div><div class="dirResults"></div></div>'
 const y=main.scrollTop
 const back=mountPanel(el)
 const field=$('#dirQuery'),area=$('.dirResults'),namesButton=$('#dirNames')
 function draw(){
  const results=matchesFor(field.value)
  const text=preferText||!!field.value
  area.classList.toggle('compact',!text)
  namesButton.textContent=text?'图标模式':'显示名称'
  namesButton.disabled=!!field.value
  area.innerHTML=catalog.map(([name],i)=>results[i]||i===2?'<section data-section="'+i+'"><h3>'+name+'</h3><div>'+results[i]+'</div></section>':'').join('')
  area.querySelectorAll('button').forEach(b=>{
   const [action,id]=b.dataset.a.split(':')
   const name=b.querySelector('b').textContent
   const hint=action==='enablePack'?' · 未启用，前往 DSH 设置中的功能包':''
   b.title=name+' · '+b.querySelector('em').textContent+hint;b.setAttribute('aria-label',b.title)
   const path=action==='route'&&taskGlyphs[id]
   if(path)b.querySelector('svg').innerHTML='<path d="'+path+'"/>'
  })
  const group=area.querySelector('[data-section="2"]')
  addUnavailableTile(group.querySelector('div'),field.value)
  if(!group.querySelector('button'))group.remove()
  if(!area.children.length)area.innerHTML='<p>没有匹配的功能，试试「日志」或「备份」。</p>'
  area.scrollTop=0
 }
 const close=()=>{
  back()
  if(!activePanel())window.refreshOverview()
 }

 $('#dirBack').onclick=close
 namesButton.onclick=()=>{preferText=!preferText;draw()}
 field.oninput=draw
 el.onkeydown=e=>{
  if(e.isComposing)return
  if(e.target===field&&e.key==='Enter'){
   e.preventDefault()
   const first=area.querySelector('button:enabled')
   if(first?.dataset.a.startsWith('route:'))first.click()
   else first?.focus()
  }
  if(e.key==='/'&&e.target!==field){e.preventDefault();field.focus()}
  e.stopPropagation()
 }
 area.onclick=e=>{
  const b=e.target.closest('button');if(!b||b.disabled)return
  e.stopPropagation()
  const [action,id]=b.dataset.a.split(':')
  if(action==='enablePack'){
   if(packOrder.includes(id)&&!available(id))settings(id)
   return
  }
  if(action!=='route')return
  if(id==='orderNav')return orderNav()
  if(!canLeaveEditor()||inSettings()&&!canLeave())return
  const settingsRoute=inSettings()?prefRoute:null
  const visit={id,origin,readingState,settingsRoute,originY:inSettings()?settingsScroller().scrollTop:y,query:field.value,scroll:area.scrollTop,text:preferText}
  el.remove();main.scrollTop=y
  directoryVisit=visit
  jumpTask(id)
  visit.page=page
  if($('#memoryTask'))bindDirectoryTask()
 }
 if(resume){preferText=resume.text;field.value=resume.query}
 draw()
 const last=resume&&Array.from(area.querySelectorAll('button:enabled')).find(b=>
  resume.pack?b.dataset.pack===resume.pack:b.dataset.a==='route:'+resume.id)
 if(resume)area.scrollTop=resume.scroll
 ;(last||field).focus({preventScroll:true})
 if(last&&resume.pack)last.scrollIntoView({block:'nearest'})
}
const taskGlyphs={
 devBudget:'M3 17a9 9 0 1 1 18 0H3zm9-3 5-5M6 12h1m5-5v1',
 devRetention:'M3 4h18v5H3zM5 9v12h14V9m-10 4h6',
 devSkill:'M12 2 3 6v5q0 6 9 11 9-5 9-11V6zM8 11l3 3 5-5',
 devHandoff:'M2 7h16l-4-4m4 4-4 4M22 17H6l4-4m-4 4 4 4',
 daily:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2M8 17h2',prefs:'M12 21 3 11C-1 4 8 1 12 7 16 1 25 4 21 11Z',
 project:'M2 6h8l3 3h9v12H2zM7 13h10m-10 4h6',reviews:'M4 11a8 8 0 1 1 2 7M4 4v7h7M12 8v5l4 2',
 append:'M12 4H4v16h16v-8M9 15l1-4L19 2l3 3-9 9z',reflect:'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
 conflict:'M12 3 2 21h20zM12 9v5m0 2v1',summary:'M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h4',
 recall:'M16 15l5 6M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M11 6v5l3 2',
 activeSkills:'M12 2l9 5v10l-9 5-9-5V7zM7 12l3 3 6-6',
 backup:'M4 9a8 8 0 1 1 1 9M3 4v6h6M12 17V9m-3 3 3-3 3 3',
 snapshot:'M3 7h5l2-3h4l2 3h5v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',external:'M12 5H4v15h15v-8M10 14 21 3m-8 0h8v8',
 newEvent:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M12 12v7m-3.5-3.5h7',board:'M2 4h20v16H2zM8 4v16m7-16v16M8 10h7',
 pending:'M12 2 3 6v6q0 6 9 10 9-4 9-10V6zM8 12l3 3 5-6',stats:'M4 20V9m8 11V3m8 17v-7',
 archive:'M2 4h20v4H2zM4 8v13h16V8M9 12h6',transfer:'M12 2v14m-5-5 5 5 5-5M4 15v6h16v-6',
 index:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6M7 10l2 2 4-4',
 packs:'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',customize:'M3 3h8v8H3zM15 3h6v8h-6zM3 15h8v6H3zM15 15h6v6h-6z',
 orderNav:'M5 5h15M5 12h11M5 19h7',dev:'M8 5l-6 7 6 7M16 5l6 7-6 7M14 3l-4 18'
}
