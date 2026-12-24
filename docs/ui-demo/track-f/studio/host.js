const demo=window.demo=createDemo(projected)
// The host would supply an authorized capability list. This fixture has no working external library.
const mockModules={restoreBackup:{state:'disabled',label:'整份还原',reason:'尚未接入备份还原'},pluginUsage:{state:'disabled',label:'插件上下文占用',reason:'尚未接入插件用量统计'},skillLibrary:{state:'disabled',label:'外部技能库',reason:'尚未接入，仍可审批自动记忆发现的技能。'}}
const userView=$('userView')
window.hideUnavailableSettings=()=>userView.checked
window.modulePresentation=id=>{
 const item=mockModules[id]
 if(!item||item.state==='forbidden'||(userView.checked&&item.state!=='ready'))return null
 return item
}
userView.onchange=()=>$('fresh')?.contentWindow.updateCapabilities?.()
const review=demo.reviews
const picker=$('scenario')
let inboxMode='all',boardOrigin=null
function updateHost(){
 const count=review.unread().length
 $('inboxBadge').hidden=old||!count
 $('inboxBadge').textContent=count
 $('inboxToggle').title=old?'打开旧版浮窗':'打开记忆助手'
 $('inboxToggle').setAttribute('aria-label',old?'旧版记忆':'记忆助手，'+count+' 条未读')
 $('fresh')?.contentWindow.refreshOverview?.()
 if(!$('inboxPanel').hidden)renderInbox()
}
function renderInbox(){
 const s=demo.state(),count=review.unread().length
 document.querySelector('.panelFoot span').textContent=count?count+' 条未读':'全部已读'
 $('readAll').disabled=!count
 const rows=review.pending().filter(c=>inboxMode==='pending'||!s.ignored.has(c.id))
 const frame=$('fresh')?.contentWindow
 const tasks=frame?.todayAgenda?frame.todayAgenda():todaySeed
 const priority=review.priority().length
 const task=tasks?.find(t=>t.time>='14:32')||tasks?.[0]
 const quick=inboxMode==='all'?`<section class="quickNow"><small>下午好 · 星河笔记</small><strong>阅读布局优化</strong><p></p><button data-quick="resume">${demo.handoff.draft.trim()?'继续上次工作':'填写接续内容'} →</button></section>`+
 (tasks?'<button class="quickDay" data-quick="today"><b>今日日程 · '+tasks.length+' 项未完成</b><span></span></button>':''):''
 $('inboxRows').innerHTML=quick+`<div class="mailTabs"><button data-filter="all" aria-pressed="${inboxMode==='all'}">${priority?'纠错增多 · ':''}提醒</button><button data-filter="pending" aria-pressed="${inboxMode==='pending'}">待处理 · ${review.pending().length}</button></div>`+
 (rows.map(c=>`<div class="mail"><button class="inboxRow ${s.seen.has(c.id)?'read':''}" data-review="${c.id}"><span class="dot"></span><span><strong>${c.title}</strong><small>${c.statement}</small><small>与来源核对 · 前往白板 →</small></span></button>${s.ignored.has(c.id)?'':`<button class="ignore" data-ignore="${c.id}">忽略提醒</button>`}</div>`).join('')||'<p class="emptyMail">'+(review.pending().length?'暂无提醒，已忽略的项目仍在待处理中。':'没有待处理的记忆。')+'</p>')
 const preview=$('inboxRows').querySelector('.quickNow p')
 if(preview)preview.textContent=demo.handoff.draft.trim()||'接续草稿为空，可前往会话接续填写。'
 const next=$('inboxRows').querySelector('.quickDay span')
 if(next)next.textContent=task?task.time+'  '+task.title:'今天的安排已完成'
}
function openInbox(mode='all'){
 closePop();inboxMode=mode;renderInbox();$('inboxPanel').hidden=false
 $('inboxPanel').scrollTop=0; $('inboxClose').focus({preventScroll:true})
}
window.openInbox=openInbox
function openBoard(id){
 chatOpen=old=false;board=true;backDemo()
 const f=$('board'),enter=()=>f.contentWindow.enterBoard(id)
 if(f.contentWindow.enterBoard)enter()
 else f.addEventListener('load',enter,{once:true})
}
$('inboxRows').onclick=e=>{
 const b=e.target.closest('button');if(!b)return
 if(b.dataset.quick==='resume'){
  if(demo.handoff.draft.trim())window.prefillResume()
  else route('handoff')
  return
 }
 if(b.dataset.quick==='today'){route('today');return}
 const {filter,ignore,review:id}=b.dataset
 if(filter){inboxMode=filter;renderInbox();return}
 if(ignore){demo.state().seen.add(ignore);demo.state().ignored.add(ignore);updateHost();return}
 if(id){
   boardOrigin={kind:'mail',title:'助手',id,mode:inboxMode,top:$('inboxPanel').scrollTop}
   demo.state().seen.add(id);updateHost();openBoard(id)
 }
}
window.getBoardOrigin=()=>boardOrigin
window.returnFromBoard=()=>{
 if(!boardOrigin)return
 const {kind,id,mode,top}=boardOrigin
 boardOrigin=null
 if(kind==='memory'){
  $('memory').click()
  const doc=$('fresh').contentDocument
  doc.querySelector('main').scrollTop=top
  const target=doc.querySelector('[data-a=reviewPending]')||doc.querySelector('main h1')||doc.querySelector('main')
  if(!target.matches('button'))target.tabIndex=-1
  target.focus({preventScroll:true})
  return
 }
 openInbox(mode);$('inboxPanel').scrollTop=top
 const found=document.querySelector('[data-review="'+id+'"]')||document.querySelector('[data-review]')
 found?.focus({preventScroll:true})
}
window.notifyFeedback=updateHost
window.openPendingReview=(title,top)=>{
 const candidate=review.priority()[0]||review.pending()[0]
 if(!candidate){updateHost();return}
 boardOrigin={kind:'memory',title,top}
 demo.state().seen.add(candidate.id)
 updateHost()
 openBoard(candidate.id)
}
window.showBoard=()=>{boardOrigin=null;openBoard()}
picker.onclick=e=>{
 const value=e.target.value
 if(!value)return
 if(value==='reset')demo.reset()
 else demo.select(value)
 for(const b of picker.children)if(b.value!=='reset')b.setAttribute('aria-pressed',String(b.value===demo.scene()))
 boardOrigin=null;updateHost()
 if($('board')?.contentWindow.changeScene)$('board').contentWindow.changeScene(board&&!old&&!chatOpen)
 if(board||old||chatOpen)openBoard()
}
function route(action){
 chatOpen=false
 if(old&&action==='settings'){advanced();return}
 old=board=false;boardOrigin=null;backDemo()
 const f=$('fresh')
 if(f.contentDocument?.getElementById('directoryPage'))f.contentDocument.getElementById('dirBack').click()
 const enter=()=>action==='today'?f.contentWindow.openToday():f.contentWindow.hostAction(action)
 if(f.contentWindow.hostAction)enter()
 else f.addEventListener('load',enter,{once:true})
}

// Replace only our own unchanged prefill. Keep any unrelated composer text.
let lastResume=null
window.prefillResume=()=>{
 const text=demo.handoff.draft.trim().replace(/[\r\n]+/g,' ')
 if(!text.trim())return
 $('chat').click()
 $('thread').hidden=false
 const prior=lastResume?.result===input.value?lastResume.prior:input.value
 const result=prior.trim()?prior+' '+text:text
 input.value=result
 lastResume={prior,result}
 input.focus()
}
