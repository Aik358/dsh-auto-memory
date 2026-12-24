const hints={home:'继续阅读 · 待处理',library:'笔记 · 日志 · 反思',handoff:'计划 · 交接来源',calendar:'日期 · 待办',recall:'投递原因 · 反馈',skills:'审批 · 已启用',storage:'归档 · 导出 · 索引',team:'成员 · 分组',graph:'主题 · 工作区'}
const catalog=[
 ['查找记忆',[
 ['library','browse','浏览笔记','记忆库 搜索 全文 检索 路径 查找笔记'],
 ['library','daily','每日日志','工作记录 昨天的日志 找昨天的日志'],
 ['library','prefs','用户偏好','习惯 规则'],
 ['library','project','项目笔记','项目约定'],
 ['library','reviews','反思记录','复盘 查看反思'],
 ['graph','graph','记忆关系','工作区关系 图谱 联系 关系图'],
 ['recall','recall','唤回记录','AI为什么想起这条 为什么想起 为什么引用 为什么记住 为什么会想起 为什么AI会想起 找出处 召回 投递 预取 抑制 反馈 来源 唤起回顾 记忆回顾']]],
 ['处理工作',[
 ['library','append','追加笔记','新建 写笔记 添加笔记'],['library','reflect','撰写反思','生成反思 一键反思 复盘'],['library','conflict','偏好冲突','冲突处置 纠错 修正'],
 ['home','summary','工作区总结','工作摘要 跨工作区'],['handoff','handoff','会话接续','接着做 交接 上下文'],['handoff','snapshot','计划快照','当前任务 白板 PLAN'],['handoff','external','交接来源','外部来源 交接材料 引用原文'],['calendar','calendar','日程管理','日历 今天 待办'],['calendar','newEvent','添加日程','新建待办 提醒'],['board','board','白板看板','事件 核对 确认 否定 待定 备注 撤销']]],
 ['管理与维护',[
 ['skills','pending','技能审批','观察与审批 待批准'],['skills','activeSkills','已启用技能','已生效 停用'],['team','team','团队协作','成员 分组 分工'],
 ['storage','stats','用量统计','使用情况 空间 统计'],['storage','archive','恢复归档','找回 还原 旧日志 已归档'],['storage','backup','备份与清理','缓存 创建备份 清理缓存'],['storage','transfer','导入与导出','迁移 导出本工作区 预览差异 JSON'],['storage','index','检查索引','重新扫描 修复 stale 诊断']]],
 ['个性偏好',[
 ['settings','packs','功能包与模型','DSH 设置 插件 启用 关闭 本地模型 写入权限'],['home','customize','首页显示','自定义显示 皮肤 赛博朋克 主题'],['home','orderNav','编辑导航','排序 隐藏 显示 侧栏入口']]]
]
let fromTask=null,day=18,seq=0,skillView='全部',recallView='全部',maintenance='backup',repaired=false,scan=false,imported=false
const days={17:[{id:'y1',title:'核对笔记来源',time:'16:20'}],19:[{id:'t1',title:'确认阅读布局',time:'10:00'}]}
const archive=[['导航访谈','每日日志','12 月 14 日','calendar','daily/12-14.md',['访谈结论','让用户自己选择是否固定导航。']],['上周复盘','反思','12 月 13 日','skills','reviews/12-13.md',['改进','阅读时保持正文宽度稳定。']]]
const restored=new Set()
function matchesFor(value){
 const query=value.toLowerCase().replace(/[？?\s]/g,'')
 const terms=[query,query.replace(/我想|我要|帮我|一下|哪里|在哪|怎么|如何|查找|^查|^找|^看|的/g,'')].filter(Boolean)
 return catalog.map(([,rows])=>rows.filter(([key,id,label,words])=>!query||terms.some(t=>(label+' '+words+' '+(names[key]||'')).toLowerCase().replace(/\s/g,'').includes(t))).map(([key,id,label])=>{
 const desc=settingDestination(id)||(key==='settings'&&id!=='packs'?(id==='appearance'?'主题、布局与导航密度':'记忆偏好'):'')||(available(key)?(names[key]||(key==='board'?'DSH 页签':'DSH 设置')):'未启用 · 前往设置')
 return btn('route:'+id,'<span><b>'+label+'</b><em>'+desc+'</em></span>',key==='settings'?'advanced':key==='board'?'note':key,'bare')
 }).join(''))
}
const toolsRow=html=>'<div class="taskBar">'+html+'</div>'
function jumpTask(id){
 const [key]=catalog.flatMap(g=>g[1]).find(r=>r[1]===id)
 dialog.close();focus=false;fromMap=false;document.body.classList.remove('drawer');shell()
 if(!available(key))return settings(key)
 if(id==='board')return parent.document.getElementById('white').click()
 if(id==='dev')return developer()
 if(id==='packs')return settings()
 if(id==='orderNav')return orderNav()
 if(id==='customize')return customize()
 if(key==='handoff')handoffDetail=''
 if(key==='storage')maintenance=id
 if(key==='skills')skillView=id==='pending'?'待审批':'已启用'
 if(key==='library'){
 tab=({daily:'日志',reviews:'反思',prefs:'用户偏好',project:'项目笔记'})[id]||'全部'
 filter='';reading=false;listTop=articleTop=mainTop=0
 }
 if(key==='recall')recallView='全部'
 go(key)
 if(id==='newEvent')newEvent()
 else if(['snapshot','external','summary','reflect'].includes(id))extendedAction(id)
 else if(id==='conflict')conflict()
 else if(id==='append')$('header [data-a=append]').click()
}
function noteTools(){
 const bar=$('#noteTools')
 const toggle=$('header [data-a=actions]')
 if(bar)bar.remove()
 else root.insertAdjacentHTML('beforebegin','<div id="noteTools" class="taskBar">'+btn('reflect','撰写反思','recall','bare')+btn('conflict',resolved?'偏好已处理':'偏好冲突 · 1','','bare')+(enabled.has('graph')?btn('graph','记忆关系','graph','bare'):'')+'</div>')
 toggle.setAttribute('aria-expanded',String(!bar))
}
function newEvent(){openTask('newEvent')}
function showDays(){
 days[18]??=window.extraData.calendarItems
 const list=days[day]??=[], cal=window.extraData.state.calendar
 const count=list.filter(x=>cal.done[x.id]).length
 const start=Math.min(25,Math.max(1,day-3))
 const strip=Array.from({length:7},(_,i)=>{
  const n=start+i, tasks=days[n]||[], pending=tasks.filter(x=>!cal.done[x.id]).length
  return btn('pickDate:'+n,'<small>'+('日一二三四五六'[(n+1)%7])+'</small><b>'+n+'</b><i class="'+(pending?'due':tasks.length?'finished':'')+'"></i>','','bare','aria-pressed="'+(day===n)+'" aria-label="12 月 '+n+' 日，'+pending+' 项待办"')
 }).join('')
 const controls=btn('day:-1','‹','','bare','aria-label="前一天" '+(day===1?'disabled':''))+'<input type="date" aria-label="选择日期" id="pickDay" min="2026-12-01" max="2026-12-31" value="2026-12-'+String(day).padStart(2,'0')+'">'+btn('day:1','›','','bare','aria-label="后一天" '+(day===31?'disabled':''))+btn('day:0','今天','','bare')+btn('newEvent','添加日程','add','primary')
 const rows=list.map(x=>'<label class="agendaItem"><input type="checkbox" data-task="'+esc(x.id)+'" '+(cal.done[x.id]?'checked':'')+'><time>'+esc(x.time)+'</time><span>'+esc(x.title)+'</span></label>').join('')
 const undo=cal.previous?.day===day
 root.innerHTML='<div class="workFlow agendaPage">'+toolsRow(controls)+'<div class="weekDays" role="group" aria-label="选择日期，蓝点表示有待办">'+strip+'</div>'+
 flowPanel((day===18?'今天 · ':'')+'12 月 '+day+' 日',list.length?'<div class="agendaProgress"><small aria-live="polite">已完成 '+count+' / '+list.length+' 项</small>'+btn('finishDay',undo?'撤销全部完成':'全部完成','','bare',!undo&&count===list.length?'disabled':'')+'</div>'+rows:'<p class="deskHint">这一天没有日程。可用上方的「添加日程」安排任务。</p>')+'</div>'
 $('#pickDay').onchange=e=>{if(!e.target.value||!e.target.validity.valid)return;day=Number(e.target.value.slice(-2));showDays()}
 root.querySelectorAll('[data-task]').forEach(box=>box.onchange=()=>{
  cal.done[box.dataset.task]=box.checked;cal.previous=null
  showDays();root.querySelector('[data-task="'+box.dataset.task+'"]').focus({preventScroll:true})
 })
}
function finishDay(){
 const cal=window.extraData.state.calendar
 if(cal.previous?.day===day){Object.assign(cal.done,cal.previous.values);cal.previous=null}
 else{
  cal.previous={day,values:Object.fromEntries(days[day].map(x=>[x.id,!!cal.done[x.id]]))}
  days[day].forEach(x=>cal.done[x.id]=true)
 }
 showDays()
}
function tabs(id,arr,v){return toolsRow(arr.map(t=>btn(id+':'+t,t,'','bare','aria-pressed="'+(t===v)+'"')).join(''))}

const skillDecisions={review:'候选',summary:'已停用'}
function showSkills(){
 const {skillItems,state}=window.extraData
 const enabled=state.skills.enabled
 const status=id=>enabled[id]?'已启用':skillDecisions[id]||'已停用'
 const pending=skillItems.filter(x=>status(x.id)==='候选')
 const managed=skillItems.filter(x=>status(x.id)!=='候选'&&(skillView==='全部'||status(x.id)===skillView))
 function item(it,candidate){
  const active=enabled[it.id]
  return '<article class="flowRow"><div><strong>'+esc(it.name)+'</strong> <span class="skillState '+(active?'active':'')+'">'+(candidate?'待审批':status(it.id))+'</span><p>'+esc(it.desc)+'</p>'+
   (candidate?'<small>来自 3 次会话的重复操作 · 批准后在本工作区启用，不自动修改记忆。</small>':'')+'</div><div class="flowActions">'+
   (candidate?'<button data-skill="skip" data-key="'+it.id+'">不采用</button><button class="primary" data-skill="approve" data-key="'+it.id+'">批准启用</button>':
   '<button class="setting" data-skill="toggle" data-key="'+it.id+'">'+(active?'停用':'启用')+'</button>')+'</div></article>'
 }
 root.innerHTML=tabs('skillFilter',['全部','待审批','已启用','已停用','未采用'],skillView)+
 (['全部','待审批'].includes(skillView)?'<section class="panel flowList"><h2>待审批 · '+pending.length+'</h2>'+(pending.map(it=>item(it,true)).join('')||'<p>没有待审批的新技能。</p>')+'</section>':'')+
 (skillView!=='待审批'?'<section class="panel flowList"><h2>技能列表 · '+managed.length+'</h2>'+(managed.map(it=>item(it,false)).join('')||'<p>此分类暂无技能。</p>')+'</section>':'')+unavailableRow()
 for(const b of root.querySelectorAll('[data-skill]'))b.onclick=()=>{
  const id=b.dataset.key,prev=skillDecisions[id],was=enabled[id]
  enabled[id]=b.dataset.skill==='skip'?false:!was
  skillDecisions[id]=b.dataset.skill==='skip'?'未采用':'已停用'
  showSkills()
  toast(skillItems.find(x=>x.id===id).name+' · '+status(id),()=>{
   enabled[id]=was;skillDecisions[id]=prev
   if(page==='skills')showSkills()
  })
 }
}
const recallOutcomes=[
 ['投递','已提供给 AI','当前提问与导航偏好匹配。',['有帮助','不相关','内容有误']],
 ['预取','已找到，尚未提供','等待你明确要求回忆。',['应该提供','保持现状']],
 ['抑制','本轮未提供','当前问题与这段记录的关联较弱。',['判断合理','应该提供']]]
function recallSummary(){
 const counts=new Map()
 window.extraData.recallItems.forEach((_,i)=>{
  const type=recallOutcomes[i]?.[0]
  if(type)counts.set(type,(counts.get(type)||0)+1)
 })
 return Array.from(counts,([type,n])=>type+' '+n+' 条').join('、')||'暂无记录'
}
window.updateRecall=()=>{
 if(page!=='recall')return
 const {recallItems,state}=window.extraData
 const feedback=state.recall.feedback
 const cards=recallItems.map((it,i)=>{
  const [type,outcome,why,actions]=recallOutcomes[i]
  if(recallView!=='全部'&&recallView!==type)return ''
  const vote=feedback[it.id]
  return '<article class="flowRow reviewRow" data-kind="'+type+'"><div><div class="why"><b>'+type+'</b>'+outcome+'</div><strong>'+esc(it.title)+'</strong><p>'+why+'</p><details><summary>查看依据</summary><p>'+esc(it.text)+'</p><small>'+esc(it.source)+'</small></details></div><div class="flowActions">'+
  (vote?'<span role="status">已反馈 · '+esc(vote)+'</span><button data-vote="" data-key="'+it.id+'">撤销</button>':actions.map(t=>'<button data-vote="'+t+'" data-key="'+it.id+'">'+t+'</button>').join(''))+'</div></article>'
 }).join('')
 root.innerHTML='<div class="recallBar">'+tabs('recFilter',['全部','投递','预取','抑制'],recallView)+(settingsOrigin?'':btn('route:field_fEmitMode','投递时机','','bare deliveryLink'))+'</div><p class="deskHint">投递表示已交给 AI，预取表示暂存待用，抑制表示本轮未采用。反馈只记录你的判断，不会补发内容或修改白板。</p><section class="panel flowList">'+cards+'</section>'
 for(const b of root.querySelectorAll('[data-vote]'))b.onclick=()=>{
  const {key,vote}=b.dataset
  if(vote)feedback[key]=vote
  else delete feedback[key]
  window.updateRecall()
  root.querySelector('[data-key="'+key+'"]')?.focus({preventScroll:true})
 }
}
