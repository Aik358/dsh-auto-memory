window.todayAgenda=()=>available('calendar')?(days[18]||window.extraData.calendarItems).filter(x=>!window.extraData.state.calendar.done[x.id]):null
window.openToday=()=>{if(available('calendar')){day=18;go('calendar')}}
function overviewStatus(){
 const {reviews,quality}=parent.demo
 const pending=reviews.pending().length,q=quality.read()
 const count=x=>x.corrected+' / '+x.reviewed
 const config=window.demoConfig.config
 const usage=[config.injectEnabled===false?'对话背景已关闭':'',config.associativeMemoryEnabled===false?'主动查找已关闭':config.activationInboxEnabled===false?'唤回结果暂停提供':window.demoConfig.emit==='shadow'?'查找仅观察':''].filter(Boolean)
 const normal='今天 14:32 · 项目笔记'+(usage.length?' · '+usage.join(' · '):'')
 const detail=q?'已核对样本 · 本周更正 '+count(q.current)+'，上周 '+count(q.baseline):normal
 return `<div class="stateLine${q?' warning':''}"><span class="checkmark" aria-hidden="true">${q?'!':'✓'}</span><div><strong>${q?'纠错增多':'最近一次整理已完成'}</strong><small>${detail}</small>${q?'<small>今天 14:32 · 项目笔记整理完成</small>':''}</div>${pending?btn('reviewPending',pending+' 项待核对 · 去白板 ›','','bare'):''}</div>`
}
// Resolve current indexes at render time. An undone import or restore drops out.
let recentNotes=[]
function noteChanged(record,action,previous){
 recentNotes=[{record,action},...recentNotes.filter(x=>x.record!==previous&&x.record!==record&&docs.includes(x.record))]
}
function landing(){
 if(developerHome)return devPage()

 const d=docs[selected],cards=isReduced()?[]:[...packOrder.filter(k=>k!=='graph'&&k!=='developer'),'storage'].filter(shown)
 const seed=[['doc:0','更新了项目约定','14:32','note'],['doc:3','整理了窄屏阅读走查','10:32','calendar'],['doc:4','核对了笔记引用','09:46','library']]
 const changes=recentNotes.filter(x=>docs.includes(x.record)).slice(0,3).map(({record,action})=>
  ['doc:'+docs.indexOf(record),action+' · '+esc(record[0]),'刚刚',record[3]]
 ).concat(seed).slice(0,3)
 const updates=changes.map(([a,label,t,i])=>btn(a,'<span>'+label+'</span><time>'+t+'</time>',i,'bare updateRow')).join('')
 root.innerHTML=`<div class="overviewGrid">
 <section class="panel overviewState"><h2>星河笔记</h2>${overviewStatus()}
 <div class="taskIntro"><h3 style="margin-right:auto">最近变化</h3>${btn('summary','工作区总结 →','','bare')}</div>${updates}</section>
 ${shown('graph')?`<section class="panel mapMini">${icon('graph')}<h2>记忆关系</h2><small>3 个工作区 · 5 个主题</small>${btn('graph','查看关系图 →','','bare')}</section>`:''}
 </div><section class="panel resumeRow">${art}${icon('library')}<b>${esc(d[0])}</b>${btn('continue','继续阅读 →','','bare')}${btn('handoff','会话接续','','bare')}</section>
 ${cards.length?'<section class="packRow"><div>'+cards.map(k=>btn(k,'<span>'+names[k]+'<small>'+esc(k==='calendar'?'今天 · '+window.todayAgenda().length+' 项未完成':summaryFor(k))+'</small></span>',k,'bare')).join('')+'</div></section>':''}`
}
window.refreshOverview=()=>{if(!document.querySelector('#directoryPage')){if(page==='home')landing();else if(page==='developer')devPage()}}
