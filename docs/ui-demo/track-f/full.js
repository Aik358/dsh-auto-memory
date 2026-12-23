const hints={home:'继续阅读 · 待处理',library:'笔记 · 日志 · 反思',handoff:'计划 · 外部来源',calendar:'日期 · 待办',recall:'投递原因 · 反馈',skills:'审批 · 已启用',storage:'归档 · 导出 · 索引',team:'成员 · 分组',graph:'主题 · 工作区'}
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
 ['library','append','追加笔记','新建 写笔记 添加笔记'],['library','reflect','生成反思','一键反思 复盘'],['library','conflict','偏好冲突','冲突处置 纠错 修正'],
 ['home','summary','工作区总结','工作摘要 跨工作区'],['handoff','handoff','会话接续','接着做 交接 上下文'],['handoff','snapshot','计划快照','当前任务 白板 PLAN'],['handoff','external','外部来源','外部记忆 接入'],['calendar','calendar','日程管理','日历 今天 待办'],['calendar','newEvent','添加日程','新建待办 提醒'],['board','board','白板看板','事件 核对 确认 否定 待定 备注 撤销']]],
 ['管理与维护',[
 ['skills','pending','技能审批','观察与审批 待批准'],['skills','activeSkills','已启用技能','已生效 停用'],['team','team','团队协作','成员 分组 权限'],
 ['storage','stats','用量统计','使用情况 空间 统计'],['storage','archive','恢复归档','找回 还原 旧日志 已归档'],['storage','backup','备份与清理','缓存 创建备份 清理缓存'],['storage','transfer','导入与导出','迁移 导出本工作区 预览差异 dam-pack'],['storage','index','检查索引','重新扫描 修复 stale 诊断']]],
 ['设置与显示',[
 ['settings','packs','功能包与模型','设置 插件 启用 关闭 本地模型 写入 投递时机'],['home','customize','首页显示','自定义显示 皮肤 赛博朋克 主题'],['home','orderNav','编辑导航','排序 固定 侧栏'],['settings','dev','开发者工具','调试 调参 冷却 注入预算 精简间隔 索引 高级设置']]]
]
let fromTask=null,day=18,seq=0,skillView='全部',recallView='全部',maintenance='stats',repaired=false,scan=false,imported=false
const days={17:[{id:'y1',title:'核对笔记来源',time:'16:20'}],19:[{id:'t1',title:'确认阅读布局',time:'10:00'}]}
const archive=[['导航访谈','每日日志','12 月 14 日','calendar','daily/12-14.md',['访谈结论','让用户自己选择是否固定导航。']],['上周复盘','反思','12 月 13 日','skills','reviews/12-13.md',['改进','阅读时保持正文宽度稳定。']]]
const restored=new Set()
function matchesFor(value){
 const query=value.toLowerCase().replace(/[？?\s]/g,'')
 const terms=[query,query.replace(/我想|我要|帮我|一下|哪里|在哪|怎么|如何|查找|^查|^找|^看|的/g,'')].filter(Boolean)
 return catalog.map(([,rows])=>rows.filter(([key,id,label,words])=>!query||terms.some(t=>(label+' '+words+' '+(names[key]||'')).toLowerCase().replace(/\s/g,'').includes(t))).map(([key,id,label])=>{
 const desc=available(key)?(names[key]|| (key==='board'?'DSH 页签':'DSH 设置')):'未启用 · 前往设置'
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
function newEvent(){
 modal('添加日程','<label>事项<input id="newTitle" maxlength="80" placeholder="填写待办事项"></label><div class="row"><label>日期<input type="date" id="newDate" min="2026-12-01" max="2026-12-31" value="2026-12-'+String(day).padStart(2,'0')+'"></label><label>时间<input type="time" value="14:00" id="newTime"></label></div><p id="warn" role="alert">演示范围为 2026 年 12 月</p>'+btn('addDay','添加','','primary'))
}
function showDays(){
 days[18]??=window.extraData.calendarItems
 window.setDay(days[day]??=[])
 window.extras('calendar',root)
 root.insertAdjacentHTML('afterbegin',toolsRow(btn('day:-1','‹','','','aria-label="前一天" '+(day===1?'disabled':''))+'<input type="date" aria-label="选择日期" id="pickDay" min="2026-12-01" max="2026-12-31" value="2026-12-'+String(day).padStart(2,'0')+'">'+btn('day:1','›','','','aria-label="后一天" '+(day===31?'disabled':''))+btn('day:0','今天')+btn('newEvent','添加日程','add','primary')))
 $('#pickDay').onchange=e=>{if(!e.target.value||!e.target.validity.valid)return;day=Number(e.target.value.slice(-2));showDays()}
 if(!days[day].length)root.lastElementChild.innerHTML='<p class="pad muted">这一天没有日程。</p>'
}
function tabs(id,arr,v){return toolsRow(arr.map(t=>btn(id+':'+t,t,'','bare','aria-pressed="'+(t===v)+'"')).join(''))}
function showSkills(){
 window.extras('skills',root)
 const st=window.extraData.state.skills.enabled
 let count=0
 root.querySelectorAll('.setting').forEach((b,i)=>{
 const it=window.extraData.skillItems[i],on=st[it.id],row=b.closest('.line')
 const show=skillView==='全部'||(skillView==='已启用'?on:!on)
 row.style.display=show?'flex':'none'
 if(show)count++
 b.textContent=on?'停用':skillView==='待审批'?'批准启用':'启用'
 b.onclick=()=>{showSkills();toast(it.name+(st[it.id]?'已启用':'已停用'),()=>{st[it.id]=on;if(page==='skills')showSkills()})}
 })
 root.insertAdjacentHTML('afterbegin',tabs('skillFilter',['全部','待审批','已启用'],skillView))
 if(!count)root.insertAdjacentHTML('beforeend','<p>当前没有匹配的技能。</p>')
}
window.updateRecall=()=>{
 if(page!=='recall')return
 const info=[['投递','当前提问与导航偏好匹配，已提供给 AI。'],['预取','已找到相关摘要，等待明确请求，尚未提供给 AI。'],['抑制','原文依据不足，本次没有提供给 AI。']]
 $('.recallBar')?.remove()
 root.insertAdjacentHTML('afterbegin','<div class="recallBar">'+tabs('recFilter',['全部','投递','预取','抑制'],recallView)+'</div>')
 root.querySelectorAll('.reviewRow').forEach((row,i)=>{
 const [type,reason]=info[i]
 row.style.display=recallView==='全部'||recallView===type?'flex':'none'
 if(!row.querySelector('.why'))row.firstElementChild.insertAdjacentHTML('afterbegin','<div class="why"><b>'+type+'</b> '+reason+'</div>')
 })
}
