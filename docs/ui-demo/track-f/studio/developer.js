let prefRoute={key:'engine'}
const deskPresets={
 '标准专业':['quality','delivery','trace','usage','jobs'],
 '性能监控':['usage','latency','jobs','delivery'],
 '深度调试':['trace','delivery','quality','latency','jobs']
}
const deskNames={
 quality:['','记忆质量','当前工作区'],
 delivery:['','投递判定','最近一次请求'],
 trace:['','召回追踪','阅读布局优化 · 14:32'],
 usage:['','上下文用量','当前会话 · 演示'],
 jobs:['','后台任务','最近一次整理'],
 latency:['','耗时分布','单次请求 · 86 ms']
}
let developerHome=false
function homeChoices(){
 return '<div class="homeChoice" role="group" aria-label="记忆首页"><button type="button" data-home="daily" aria-pressed="'+!developerHome+'"><b>保留日常总览</b><small>看最近变化、日程和接续</small></button><button type="button" data-home="dev" aria-pressed="'+developerHome+'"><b>换成开发者工作台</b><small>直接查看召回、投递与性能</small></button></div>'
}
function bindHomeChoices(el,apply){
 for(const b of el.querySelectorAll('[data-home]'))b.onclick=()=>{
  for(const peer of b.parentElement.children)peer.setAttribute('aria-pressed',String(b===peer))
  if(apply){setHome(b.dataset.home==='dev');shell();appearancePage()}
 }
}
function setHome(on){
 developerHome=on&&available('developer')
 names.home=developerHome?'开发者工作台':'工作总览'
 hints.home=developerHome?'召回 · 投递 · 性能':'继续阅读 · 待处理'
}
let layoutPack=false,deskMode='标准专业',savedDesk=null,editingDesk=null
function deskLayout(){
 if(deskMode==='我的布局'&&layoutPack)return savedDesk
 const ids=deskPresets[deskMode]||deskPresets['标准专业']
 return ids.map(id=>({id,wide:id==='trace'}))
}
function deskCard(id){
 const {quality,reviews}=parent.demo
 const q=quality.read()
 const metric=(v,t)=>'<div class="diagMetric"><strong>'+v+'</strong><span>'+t+'</span></div>'
 const line=(k,v)=>'<div class="diagLine"><span>'+k+'</span><b>'+v+'</b></div>'
 const ratio=x=>x.corrected+' / '+x.reviewed+'（'+Math.round(x.corrected/x.reviewed*100)+'%）'
 switch(id){
 case 'quality':return metric(q?'纠错增多':'暂无可比较样本',reviews.pending().length+' 项待核对')+
  (q?line('本期纠错',ratio(q.current))+line('上期纠错',ratio(q.baseline)):line('监测范围','阅读与写作')+line('近期变化','暂无法判断'))+
  (reviews.pending().length?btn('reviewPending','查看待核对事项 →','','bare'):'')
 case 'delivery':return metric('未投递','命中 3 条 · 采用 0 条')+line('项目约定','与上轮重复')+line('另外 2 条','相关性不足')+(available('recall')?btn('recall','查看唤回记录 →','','bare'):'')
 case 'trace':return '<div class="diagFlow">'+[['检索','12 条候选'],['相关性筛选','3 条命中'],['去重与判定','0 条投递']].map(([k,v])=>'<div><small>'+k+'</small><strong>'+v+'</strong></div>').join('')+'</div><details><summary>查看判定依据</summary>'+line('项目约定 · 0.91','上轮已提供')+line('阅读偏好 · 0.62','低于本轮阈值 0.75')+line('评审日志 · 0.43','低于本轮阈值 0.75')+'</details>'
 case 'usage':{
  const module=parent.modulePresentation('pluginUsage')
  const placeholder=module?'<div class="pendingUsage" aria-disabled="true" data-unavailable="pluginUsage"><strong>'+module.label+'</strong><small>未接入</small>'+line('本轮注入','—')+line('当前留存','—')+'</div>':''
  return placeholder+line('会话总用量','62,000 / 100,000 tokens')+'<progress aria-label="会话上下文占用" max="100" value="62"></progress>'
 }
 case 'jobs':return metric('整理完成','今天 14:32')+line('索引更新','3 条完成')+line('等待执行','0 项')+line('失败重试','0 次')
 case 'latency':return [['检索',50],['筛选',24],['去重与判定',12]].map(([k,v])=>line(k,v+' ms')+'<progress aria-label="'+k+'" max="86" value="'+v+'"></progress>').join('')
 }
}
function appearancePage(){
 if(editingDesk&&layoutPack&&available('developer'))return devPage()
 const choices=(group,list,current)=>'<div class="lookChoices">'+list.map(([value,label,hint,style])=>
  '<button data-look="'+group+'" value="'+value+'" aria-pressed="'+(current===value)+'"><span class="lookPreview '+style+'" aria-hidden="true"><i></i><i></i><i></i><i></i></span><b>'+label+'</b><small>'+hint+'</small></button>'
 ).join('')+'</div>'
 const rail=[['standard','标准','名称和用途说明','sampleStandard'],['compact','紧凑','侧栏保留名称，笔记与功能包列表更紧凑','sampleCompact'],['icons','仅图标','留出更多阅读空间','sampleIcons']]
 const layouts=[['标准专业','标准专业','质量、投递与后台状态',''],['性能监控','性能监控','上下文用量与耗时分布','sampleUsage'],['深度调试','深度调试','优先展示召回追踪','sampleTrace']]
 if(savedDesk&&layoutPack)layouts.push(['我的布局','我的布局',savedDesk.length+' 个自选模块','sampleCustom'])
 const theme=document.documentElement.classList
 const palette=theme.contains('cyber')?'cyber':theme.contains('dark')?'dark':'light'
 const themes=[['light','浅色','明亮蓝白','paletteLight'],['dark','深色','低亮度阅读','paletteDark'],['cyber','赛博朋克','深蓝与霓虹青','paletteCyber']]
 const cards=['graph','calendar','recall','skills','team','storage'].filter(available)
 const daily='<h2>日常首页内容</h2><p class="deskHint" id="dailyHint">'+(isReduced()?'正在精简显示。调整首页内容将退出精简显示。':'隐藏后仍可从全部功能进入。')+'</p><div class="cardChoices">'+cards.map(k=>'<button data-visible="'+k+'" aria-pressed="'+!hidden.has(k)+'">'+names[k]+'</button>').join('')+'</div>'
 root.innerHTML='<div class="appearance">'+(available('developer')?'<h2>记忆首页</h2>'+homeChoices():'')+'<h2>导航与列表</h2>'+choices('rail',rail,railMode||document.body.dataset.rail)+railControls()+
 (available('developer')?'<h2>专业布局</h2>'+choices('desk',layouts,deskMode)+
 '<div class="lookActions">'+(layoutPack?'<button id="layoutEdit">编辑布局</button>':'')+btn('developer','查看工作台 →','','bare')+'</div>':'')+
 '<h2>记忆页主题</h2>'+choices('theme',themes,palette)+
 (developerHome?'':daily+'<h2>接续卡片插画</h2><div class="cardChoices"><button data-art="off" aria-pressed="'+!theme.contains('ridgeArt')+'">无插画</button><button data-art="on" aria-pressed="'+theme.contains('ridgeArt')+'">远山</button></div>')+
 '<p class="deskHint">选中即生效，仅保留到本次演示结束。</p></div>'
 bindHomeChoices(root,true)
 bindRailControls()
 for(const b of root.querySelectorAll('[data-visible]'))b.onclick=()=>{
  const k=b.dataset.visible
  if(isReduced()){
   reducedView=false;shell()
   $('#dailyHint').textContent='已退出精简显示，隐藏的功能仍可从全部功能进入。'
  }
  if(hidden.has(k))hidden.delete(k);else hidden.add(k)
  b.setAttribute('aria-pressed',String(!hidden.has(k)))
 }
 for(const b of root.querySelectorAll('[data-art]'))b.onclick=()=>{
  theme.toggle('ridgeArt',b.dataset.art==='on')
  for(const c of b.parentElement.children)c.setAttribute('aria-pressed',String(c===b))
 }
 for(const b of root.querySelectorAll('[data-look]'))b.onclick=()=>{
  if(b.dataset.look==='rail'){railMode=b.value;syncRailDensity()}
  else if(b.dataset.look==='theme'){theme.toggle('dark',b.value==='dark');theme.toggle('cyber',b.value==='cyber')}
  else deskMode=b.value
  for(const option of b.parentElement.children)option.setAttribute('aria-pressed',String(option===b))
 }
 const edit=root.querySelector('#layoutEdit')
 if(edit)edit.onclick=()=>{editingDesk=deskLayout().map(x=>({...x}));devPage();main.scrollTop=0}
}
function devPage(){
 const layout=editingDesk||deskLayout()
 const action=(key,label,off=false)=>'<button type="button" data-desk="'+key+'" '+(off?'disabled':'')+'>'+label+'</button>'
 const toolbar=editingDesk?'<b>编辑布局</b>'+action('reset','恢复标准')+action('cancel','取消')+action('save','保存布局'):''
 const add=editingDesk?Object.keys(deskNames).filter(id=>!layout.some(x=>x.id===id)).map(id=>action('add:'+id,'＋ '+deskNames[id][1])).join(''):''
 root.innerHTML=(toolbar?'<div class="deskBar">'+toolbar+'</div>':'')+ '<p class="deskHint">'+(editingDesk?'拖动标题或使用箭头排序。宽度随面板空间调整。':'演示快照 · 14:32')+(editingDesk?'':btn('tuningIndex','开发者参数','advanced','tuneLink'))+'</p>'+(add?'<div class="deskBar">'+add+'</div>':'')+
 '<div class="deskGrid">'+layout.map(({id,wide},i)=>{
 const [,label,hint]=deskNames[id]
 const tools=editingDesk?'<div class="deskBar">'+action('up:'+id,'上移',!i)+action('down:'+id,'下移',i===layout.length-1)+action('wide:'+id,wide?'半宽':'整行')+action('hide:'+id,'移除',layout.length===1)+'</div>':''
 return '<section class="panel devFields '+(wide?'deskWide':'')+'" data-card="'+id+'"><header draggable="'+!!editingDesk+'"><h2>'+label+'</h2><small>'+hint+'</small></header>'+tools+(editingDesk?'':deskCard(id))+'</section>'
 }).join('')+'</div>'
 const move=(a,b)=>{editingDesk.splice(b,0,editingDesk.splice(a,1)[0]);devPage()}
 for(const b of root.querySelectorAll('[data-desk]'))b.onclick=()=>{
  const [op,id]=b.dataset.desk.split(':'),i=editingDesk?.findIndex(x=>x.id===id)
  if(op==='reset')editingDesk=deskPresets['标准专业'].map(id=>({id,wide:id==='trace'}))
  if(op==='cancel'){editingDesk=null;return appearancePage()}
  if(op==='save'){savedDesk=editingDesk;editingDesk=null;deskMode='我的布局';go('developer');return}
  if(op==='add')editingDesk.push({id,wide:false})
  if(op==='hide')editingDesk.splice(i,1)
  if(op==='wide')editingDesk[i].wide=!editingDesk[i].wide
  if(op==='up'||op==='down')return move(i,i+(op==='up'?-1:1))
  devPage()
 }
 if(editingDesk){
  let from
  root.querySelectorAll('[data-card]').forEach((card,i)=>{
   card.ondragstart=e=>{from=i;e.dataTransfer.setData('text/plain',card.dataset.card)}
   card.ondragover=e=>e.preventDefault()
   card.ondrop=e=>{e.preventDefault();if(from!=null)move(from,i)}
   card.ondragend=()=>{from=null}
  })
 }
}
