let fromMap=false,homeY=0,mapPos=[0,0,0],tuning=[0,15],draft
function saveMap(){const g=$('.graph'); mapPos=[g.scrollLeft,g.scrollTop,main.scrollTop]}
function landing(){
 const cards=['calendar','recall','skills','team','storage'].filter(shown)
 const d=docs[selected]
 const branches=[[100,40],[78,142],[207,180],[343,42],[403,129],[306,175]]
 const svg='<svg viewBox="0 0 480 210" aria-hidden="true">'+branches.map(([x,y],i)=>'<path d="M240 104 Q'+(x<240?170:310)+' '+(y<100?60:154)+' '+x+' '+y+'" fill="none" stroke="currentColor" opacity=".38" '+(i%3?'':'stroke-dasharray="4 4"')+'/><circle cx="'+x+'" cy="'+y+'" r="'+(i%2?6:4)+'" fill="currentColor"/>').join('')+'<circle cx="240" cy="104" r="30" fill="currentColor" opacity=".09"/><circle cx="240" cy="104" r="15" fill="currentColor"/></svg>'
 root.innerHTML='<div class="entry"><section class="lead"><small>继续阅读</small><h2>'+esc(d[0])+'</h2><p>'+esc(d[5][1])+'</p>'+btn('continue','打开笔记','library','primary')+'</section>'+
 (shown('graph')?btn('graph',svg+'<b>记忆关系　↗</b><small>3 个工作区 · 5 个主题</small>','','mapTile'):btn('library','浏览全部笔记','library'))+
 '</div><div class="digest">'+panel(line('待处理',resolved?'偏好冲突已处理':'窄屏下是否收起导航',btn('conflict',resolved?'查看':'核对','right','bare'))+line('会话接续','已准备好交接材料',btn('handoff','查看','right','bare')))+
 (cards.length?'<div class="packRow"><strong>工作区动态</strong><div>'+cards.map(k=>btn(k,names[k],k,'bare')).join('')+'</div></div>':'')+'</div>'
}
function focused(){
 if(page==='home')return true
 if(page==='graph'){
  $('header').insertAdjacentHTML('beforeend',btn('compare','对照视图','','bare'))
  return true
 }
 if(page!=='library')return false
 const h=$('header')
 h.querySelectorAll('[data-a=conflict],[data-a=graph]').forEach(b=>b.remove())
 h.insertAdjacentHTML('beforeend',btn('actions','•••','','bare','aria-label="更多操作"'))
 if(reading){
  const b=h.querySelector('[data-a=back]')
  b.textContent=fromMap?'返回关系图':'返回列表'
  b.classList.add('readBack')
  $('.split').classList.add('solo')
 }
 return true
}
function developer(){
 if(!dialog.open)settings()
 if($('.devPane'))return
 const before=dialog.scrollTop
 draft??=[...tuning]
 const pane=document.createElement('section');pane.className='devPane'
 const host=$('.host'),actions=$('.hostActions')
 host.style.display=actions.style.display='none'
 $('#heading').textContent='开发者工具'
 actions.before(pane)
 pane.innerHTML=btn('devBack','自动记忆','back','bare')+'<p class="muted">离线演示 · 返回后保存设置才会生效</p>'+
 [['唤回冷却','分钟',0,5,'限制连续投递。时间越长，越可能错过后续问题。'],['精简投递间隔','轮',1,50,'两次精简投递之间的请求间隔，不影响独立唤回。']].map(([name,unit,min,max,note],i)=>
 '<section class="tuneField"><div><strong>'+name+'</strong><label><input type="number" min="'+min+'" max="'+max+'" aria-label="'+name+'精确值"> <span>'+unit+'</span></label></div><input type="range" min="'+min+'" max="'+max+'" aria-label="'+name+'"><div><small>'+(min||'关闭')+'</small><small>'+max+' '+unit+'</small></div><p>'+note+'</p></section>').join('')+
 '<div class="row">'+btn('resetMeters','恢复默认')+btn('advanced','完整参数与诊断','right','bare')+btn('devBack','完成','','primary')+'</div>'
 dialog.scrollTop=0
 pane.querySelectorAll('.tuneField').forEach((el,i)=>{
 const [num,bar]=el.querySelectorAll('input'),unit=i?'轮':'分钟'
 function sync(v){bar.value=v;num.value=bar.value;draft[i]=+bar.value;el.querySelector('span').textContent=draft[i]?unit:'关闭';bar.setAttribute('aria-valuetext',draft[i]?draft[i]+unit:'关闭');bar.style.setProperty('--fill',100*(bar.value-bar.min)/(bar.max-bar.min)+'%')}
 bar.oninput=()=>sync(bar.value)
 num.onchange=()=>sync(num.value===''?draft[i]:num.value)
 num.onkeydown=e=>{if(e.key==='Enter')num.blur()}
 el.reset=()=>sync(i?15:0);sync(draft[i])
 })
 pane.leave=()=>{host.style.display=actions.style.display='';pane.remove();$('#heading').textContent='DSH 设置';dialog.scrollTop=before;$('.devLink').focus({preventScroll:true})}
 pane.querySelector('button').focus()
}
function special(a,k){
 if(a==='dev')developer()
 else if(a==='resetMeters')dialog.querySelectorAll('.tuneField').forEach(el=>el.reset())
 else if(a==='devBack')$('.devPane').leave()
 else if(a==='actions')modal('笔记操作',panel(line('生成反思','从最近日志整理',btn('reflect','生成'))+line('偏好冲突',resolved?'已处理':'1 条待核对',btn('conflict','查看'))+(enabled.has('graph')?line('记忆关系','跨工作区浏览',btn('graph','打开')):'')))
 else if(a==='compare')parent.openGraph()
 else if(a==='return'&&page==='graph'){go(graphOrigin);main.scrollTop=homeY}
 else if(a==='back'&&fromMap){
  focus=false;fromMap=false;page='graph';render()
  const g=$('.graph');g.scrollLeft=mapPos[0];g.scrollTop=mapPos[1];main.scrollTop=mapPos[2]
  $('.canvas .chosen')?.focus({preventScroll:true})
 }
 else if(a==='back'&&reading){focus=false;reading=false;render();main.scrollTop=mainTop}
 else return false
 return true
}
