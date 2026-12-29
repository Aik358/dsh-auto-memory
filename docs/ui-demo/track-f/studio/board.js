'use strict'
const {events,reviews:R,quality,state}=parent.demo
const rows=events.list().slice().sort((a,b)=>b.endMs-a.endMs)
const $=s=>document.querySelector(s)
const escapeText=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const button=(action,label,cls='',attr='')=>`<button type="button" data-do="${action}" class="${cls}" ${attr}>${label}</button>`
const tabs=['事件概览','主线进度','泳道甘特','时间流']
const forEvent=e=>R.list().find(c=>c.eventId===e.id)
const status=e=>e.status==='done'?'已完成':e.sections.deadend?'有阻塞':'进行中'
const phase=e=>`<span class="phase phase-${e.status==='done'?2:e.sections.deadend?1:0}">${status(e)}</span>`
const titleIcon='<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><path fill="#a2c8ff" d="M1 22l15-8 15 8-15 8z"/><path fill="#609cff" d="M1 16l15-8 15 8-15 8z"/><path fill="#215eff" d="M1 10l15-8 15 8-15 8z"/><path stroke="white" fill="none" stroke-width="1.5" d="m11 10 4 3 6-6"/></svg>'
const query=$('#query'), scope=$('#scope'), output=$('#output')
let view=0,selected='read',reviewId='',mode='',filter='',previous,showInfo=false,completed='',lastClick=-Infinity
const current=()=>R.list().find(c=>c.id===reviewId)
const scene=()=>parent.demo.scene()
const time=e=>e.end.slice(5).replace('-',' / ')
const counts=()=>['待定','已核对'].map(k=>R.list().filter(c=>k==='待定'?R.feedback(c)?.choice===k:['确认','否定'].includes(R.feedback(c)?.choice)).length)
function matches(e){
 const c=forEvent(e),q=query.value.trim().toLowerCase()
 if(scope.value==='active'&&e.status==='done'||scope.value==='blocked'&&!e.sections.deadend)return false
 if(filter==='pending'&&!R.pending().includes(c))return false
 return !q||[e.title,events.track(e),...Object.values(e.sections),...e.checkpoints.flatMap(p=>[p.rel,p.quoteLine,...p.state])].join(' ').toLowerCase().includes(q)
}
function header(){
 const [later,done]=counts(),origin=parent.getBoardOrigin()
 $('#title').innerHTML=titleIcon+'<h1>白板看板</h1><span class="region">星河笔记</span><div class="fill"></div>'+
 (origin?button(origin.kind,'‹ 返回'+escapeText(origin.title),'text'):'')+
 (later?button('later','待定 · '+later,'ghost'):'')+(done?button('records','反馈记录 · '+done,'ghost'):'')+
 (state().stack.length?button('undo','↶ 撤销','text'):'')
 $('#tabs').innerHTML=tabs.map((t,i)=>button('view:'+i,t,'','aria-pressed="'+(view===i)+'"')).join('')
}
function evidence(e){
 return `<details class="checks"><summary>检查点 <span>${e.checkpoints.length}</span></summary>${e.checkpoints.slice().reverse().map(p=>`<div class="check" tabindex="-1" data-at="${p.ms}"><time>${p.at.slice(5)}</time><div><b>${escapeText(p.state.join(' '))}</b><p>${escapeText(p.quoteLine)}</p><small>来源 · ${escapeText(p.rel)}</small></div></div>`).join('')}</details>`
}
function progress(e){
 const s=e.sections
 return `<dl>${[['目标',s.goal],['当前进展',s.doing],['阻塞与弯路',s.deadend||'暂无记录'],['下一步',s.next||'暂无安排']].map(([k,v])=>`<dt>${k}</dt><dd>${escapeText(v)}</dd>`).join('')}</dl>`
}
function vote(c){
 const p=c.checkpoint,rec=R.feedback(c),note=state().drafts.get(c.id)??rec?.note??''
 return `<div class="decision">
 <div class="line"><span class="topic">${rec?'上次选择 · '+rec.choice:'请核对这条理解'}</span><span class="fill"></span>${button('stop','返回进展','quiet')}</div>
 <h2 id="statement" tabindex="-1">${c.statement}</h2>
 <blockquote>“${escapeText(p.quoteLine)}”<cite>${escapeText(p.rel)}　${p.at}</cite></blockquote>
 <details class="memo" ${note?'open':''}><summary>添加备注</summary><textarea rows="2" maxlength="400" placeholder="可以补充适用条件或更正内容" aria-label="反馈备注">${escapeText(note)}</textarea></details>
 <div class="choices">${['否定','待定','确认'].map((k,i)=>button('vote:'+k,`<i aria-hidden="true">${['×','◷','✓'][i]}</i>${k}`,'choice c'+i)).join('')}</div>
 <small>仅在本次演示中记录反馈，不改写原文或改变召回。</small>
 </div>`
}
function eventCard(e){
 const c=forEvent(e),rec=c&&R.feedback(c),open=selected===e.id,ask=c&&c.id===reviewId
 const label=rec?rec.choice:'待核对'
 return `<article class="event ${open?'expanded':''}" id="ev-${e.id}">
 <div class="eventLine">${button('select:'+e.id,'<span class="chev" aria-hidden="true">'+(open?'⌄':'›')+'</span><strong>'+e.title+'</strong>'+phase(e),'eventTitle','aria-expanded="'+open+'"')}
 ${!open&&c&&!rec?button('review:'+c.id,label,'tag'):''}<time>${time(e)}</time></div>
 ${open?`<div class="detail">${ask?vote(c)+'<details class="original"><summary>查看事件进展</summary>'+progress(e)+'</details>':progress(e)}
 <div class="below">${evidence(e)}${c&&!ask?button('review:'+c.id,rec?'已选'+label+' · 改判':'核对这条理解 →','text reviewLink'):''}</div></div>`:''}</article>`
}
function timeline(items){
 return '<div class="stream">'+items.flatMap(e=>e.checkpoints.map(p=>({p,e}))).sort((a,b)=>b.p.ms-a.p.ms).map(({p,e})=>
 button('jump:'+e.id,`<time>${p.at.slice(5)}</time><i></i><span><b>${escapeText(p.state.join(' '))}</b><small>${e.title} · ${escapeText(p.rel)}</small></span><span class="fill"></span>›`,'point','data-check-at="'+p.ms+'"')).join('')+'</div>'
}
function gantt(items){
 return '<section class="gantt"><div class="ruler"><b>12 月</b>'+[17,18,19,20,21,22,23].map(n=>'<span>'+n+'</span>').join('')+'</div>'+
 items.map(e=>{
   const from=+e.start.slice(8,10)-17,to=+e.end.slice(8,10)-17
   return button('jump:'+e.id,`<b>${e.title}</b><span class="scale"><i class="bar ${e.status}" style="left:${from*100/7}%;width:${(to-from+1)*100/7}%">${e.checkpoints.map(p=>`<u style="left:${(+p.date.slice(8)-17-from+.5)*100/(to-from+1)}%"></u>`).join('')}</i></span>`,'lane')
 }).join('')+'<small>色带表示已记录的时间范围，圆点为检查点。选择事件查看详情。</small></section>'
}
function tracks(items){
 return [...new Set(items.map(events.track))].map(t=>`<section class="track"><h2>${t}</h2>${items.filter(e=>events.track(e)===t).map(e=>button('jump:'+e.id,`<span><b>${e.title}</b><small>${escapeText(e.sections.doing)}</small></span>${phase(e)}<span>›</span>`,'trackItem')).join('')}</section>`).join('')
}
function reason(){
 const q=quality.read()
 if(!q||!R.priority().length||view||query.value||filter||scope.value!=='all')return ''
 return `<div class="reason"><div class="line"><b>ⓘ　${q.reason}</b><span>${R.priority().length} 项待核对</span>${button('why',showInfo?'收起依据':'为什么？','why','aria-expanded="'+showInfo+'"')}<span class="fill"></span>${button('snooze','稍后再看','quiet')}</div>
 ${showInfo?`<p>模拟样本 · ${q.category}。最近一周核对的 ${q.current.reviewed} 条里有 ${q.current.corrected} 条更正，前一周 ${q.baseline.reviewed} 条里有 ${q.baseline.corrected} 条。仅反映已核对样本，不能代表全部记忆。此处使用预设信号，无自动检测。</p>`:''}</div>`
}
function render(){
 header()
 const items=rows.filter(matches)
 const pending=R.pending().length
 const summary=filter?button('clear','← 全部事件','text'):`<span><b>${items.filter(e=>e.status==='active').length}</b> 进行中</span><span>其中 <b>${items.filter(e=>e.sections.deadend).length}</b> 有阻塞</span>`
 $('#summary').innerHTML=summary+(pending?button('queue',pending+' 项待核对 →','text'):'')+'<span class="fill"></span><small>'+items.length+' 个事件</small>'
 const hero=reason()
 $('#summary').hidden=!!hero
 output.innerHTML=(previous?button('back','← 返回'+tabs[previous.view],'text'):'')+hero+(completed?`<div role="status" class="notice">${completed}</div>`:'')+
 (!items.length?'<section class="empty">没有匹配的事件。'+button('clear','清除筛选','text')+'</section>':
 view===0?items.map(eventCard).join(''):view===1?tracks(items):view===2?gantt(items):timeline(items))
}
function setScope(value){
 scope.value=value
 for(const b of scope.children)b.setAttribute('aria-pressed',String(b.value===value))
}
function resetFilter(){filter='';setScope('all');query.value=''}
function startReview(c,kind){
 if(!c)return
 resetFilter();view=0;mode=kind;selected=c.eventId;reviewId=c.id
}
function openOverview(){
 view=0;reviewId=mode=completed='';selected='read';showInfo=false;resetFilter()
 if(R.priority().length)startReview(R.priority()[0],'auto')
}
function focusTarget(){
 const el=$('#statement')||$('#ev-'+selected+' button')
 if(el){el.focus({preventScroll:true});el.closest('.event').scrollIntoView({block:'nearest'})}
}
window.changeScene=(keepView=false)=>{
 $('dialog').close();previous=null;lastClick=-Infinity
 if(keepView&&view){showInfo=false;reviewId=mode=completed=filter='';render();return}
 openOverview();render();window.scrollTo(0,0)
}
window.enterBoard=id=>{
 if(id){
   const c=R.list().find(c=>c.id===id)
   if(c){previous=null;completed='';startReview(c,'direct');render();focusTarget()}
 }else render()
}
function showList(k){
 const deferred=k==='later'
 $('#recordTitle').textContent=deferred?'待定':'反馈记录'
 $('#recordList').innerHTML=R.list().filter(c=>R.feedback(c)&&(R.feedback(c).choice==='待定')===deferred).map(c=>
 button('review:'+c.id,`<span><b>${c.statement}</b><small>${c.title} · ${R.feedback(c).choice}</small>${R.feedback(c).note?'<small>'+escapeText(R.feedback(c).note)+'</small>':''}</span>›`,'trackItem')).join('')
 $('dialog').showModal()
}
function filtered(){
 reviewId=mode=completed=''
 if(!rows.filter(matches).some(e=>e.id===selected))selected=rows.filter(matches)[0]?.id||''
 render()
}
setScope('all')
scope.onclick=e=>{if(e.target.value){setScope(e.target.value);filtered()}}
query.oninput=filtered
document.addEventListener('input',e=>{if(e.target.matches('textarea')&&reviewId)state().drafts.set(reviewId,e.target.value)})
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-do]')
 if(!el)return
 const [a,k]=el.dataset.do.split(':')
 if(a==='mail'||a==='memory'){parent.returnFromBoard();header();return}
 if(a==='close')return $('dialog').close()
 if(['later','records'].includes(a))return showList(a)
 if(a==='why'){showInfo=!showInfo;$('.reason').outerHTML=reason();return}
 completed=''
 if(a==='view'){
  view=+k;reviewId=mode='';previous=null
  if(!view&&!filter&&!query.value&&scope.value==='all'&&R.priority().length)startReview(R.priority()[0],'auto')
 }else if(a==='clear'){resetFilter();reviewId=mode='';previous=null}
 else if(a==='select'){selected=selected===k?'':k;reviewId=mode=''}
 else if(a==='jump'){previous={view,y:window.scrollY};selected=k;view=0;reviewId=mode=''}
 else if(a==='back'){view=previous.view;const y=previous.y;previous=null;render();window.scrollTo(0,y);return}
 else if(a==='review'){
  $('dialog').close();startReview(R.list().find(c=>c.id===k),'direct')
 }else if(a==='queue'){startReview(R.pending()[0],'queue');filter='pending'}
 else if(a==='snooze'||a==='stop'){
  // Closing the editor must not mute the quality signal for the whole scene.
  if(a==='snooze')state().later=true
  reviewId=mode=filter='';showInfo=false
 }
 else if(a==='vote'&&current()){
  if(e.detail>1||performance.now()-lastClick<330)return
  lastClick=performance.now()
  const c=current()
  R.submit(c,k,state().drafts.get(c.id)??R.feedback(c)?.note??'')
  const next=mode==='auto'?R.priority()[0]:mode==='queue'?R.pending()[0]:null
  completed=`已记录「${k}」${k==='待定'?'，可从顶部“待定”找回。':!R.pending().length?'，本轮核对已完成。':'。'}`
  if(next){const follow=mode;startReview(next,follow);if(follow==='queue')filter='pending'}
  else{reviewId=mode=filter='';showInfo=false}
  parent.notifyFeedback()
 }else if(a==='undo'){
  const c=R.undo();if(!c)return
  startReview(c,'direct');completed='已恢复上一次判断。';parent.notifyFeedback()
 }
 render()
 if(a==='jump'&&el.dataset.checkAt){
  const point=$('#ev-'+selected+' .check[data-at="'+el.dataset.checkAt+'"]')
  if(point){
   point.closest('details').open=true
   point.focus({preventScroll:true})
   point.scrollIntoView({block:'center'})
   return
  }
 }
 if(['review','jump','queue','vote','undo'].includes(a))focusTarget()
 else if(a==='view')$('#tabs [aria-pressed=true]').focus({preventScroll:true})
 else if(a==='select'||a==='stop'||a==='snooze')$('#ev-'+(a==='select'?k:selected)+' button')?.focus({preventScroll:true})
})
document.onkeydown=e=>{
 if($('dialog').open||e.target.matches('textarea,input,select'))return
 if(e.key==='Escape'&&reviewId)$('[data-do=stop]')?.click()
 else if(e.key==='Escape'&&previous)$('[data-do=back]')?.click()
 else if(e.key==='/'){e.preventDefault();query.focus()}
}
window.changeScene()
