// Offline views share the same sample objects as the overview.
const flowRow=(title,detail,controls='')=>'<article class="flowRow"><div><strong>'+title+'</strong><p>'+detail+'</p></div><div class="flowActions">'+controls+'</div></article>'
const flowPanel=(title,rows)=>'<section class="panel flowList"><h2>'+title+'</h2>'+rows+'</section>'
const handoff=parent.demo.handoff
let handoffDetail=''
function handoffPart(id,title,hint,body){
 const open=handoffDetail===id
 return '<div class="handoffPart">'+flowRow(title,hint,btn(id,open?'收起':id==='snapshot'?'查看计划':'查看来源','','bare','aria-expanded="'+open+'" aria-controls="'+id+'Info"'))+'<div class="partBody" id="'+id+'Info" '+(open?'':'hidden')+'>'+body+'</div></div>'
}
function showHandoff(){
 root.innerHTML='<div class="workFlow"><div class="handoffGrid">'+flowPanel('阅读布局优化',
  '<p class="deskHint">星河笔记 · 今天 14:32　已完成侧栏收起，下一步验证窄屏阅读。</p>'+
  '<label for="nextDraft">接下来要做什么</label><textarea id="nextDraft" maxlength="1500" rows="3">'+esc(handoff.draft)+'</textarea>'+
  '<div class="draftFoot"><small>仅预填到对话，不自动发送。</small>'+btn('fillChat','带到对话','handoff','primary')+'</div>')+
  '<div class="handoffRefs">'+flowPanel('交接材料',handoffPart('snapshot','当前计划','已完成的步骤与待验证事项','<strong>已完成</strong><p>收起侧栏，保留阅读位置。</p><strong>待验证</strong><p>检查窄屏换行、返回位置和来源显示。</p>')+
  handoffPart('external','交接来源','查看这次交接引用的项目笔记','<strong>PROJECT.md</strong><p>星河笔记 · 项目约定 / 下一步</p>'+btn('doc:0','阅读原文','right','bare'))+
  '<div class="diagLine"><span>会话上下文</span><b>62% · 演示</b></div><progress max="100" value="62" aria-label="会话上下文"></progress>')+
  flowPanel('相关笔记',docs.slice(0,3).map((d,i)=>flowRow(esc(d[0]),esc(d[1])+' · '+esc(d[2]),btn('sourceNote:'+i,'阅读','right','bare'))).join(''))+'</div></div></div>'
 const draft=$('#nextDraft')
 draft.oninput=()=>{handoff.draft=draft.value;$('[data-a=fillChat]').disabled=!draft.value.trim()}
 draft.oninput()
}
const responsibilities={lin:'整理用户反馈',zhou:'核对项目约定',chen:'验证窄屏阅读',xu:'检查来源引用',su:'评审导航布局',gu:'校对图标与配色'}
function showTeam(){
 const {members,teamFilters,state}=window.extraData
 const filter=state.team.filter
 const rows=members.filter(m=>filter==='all'||filter===m.team)
 const online=rows.filter(m=>m.status==='在线').length
 root.innerHTML='<div class="workFlow">'+toolsRow(teamFilters.map(t=>btn('crew:'+t.id,t.label,'','bare','aria-pressed="'+(t.id===filter)+'"')).join(''))+
 flowPanel('当前分工 · '+rows.length+' 人','<p class="deskHint">'+(window.demoConfig.config.teamEnabled?'团队共享已选 · 演示未联网':'团队共享已关闭')+'。下方为示例分工，模拟在线 '+online+' 人。</p>'+
 rows.map(m=>'<article class="memberRow"><span class="memberBadge" aria-hidden="true">'+esc(m.name[0])+'</span><div><strong>'+esc(m.name)+'</strong><small>'+m.role+'</small></div><div class="assignment">'+esc(responsibilities[m.id]||'尚未分配')+'</div><span class="skillState '+(m.status==='在线'?'active':'')+'">'+m.status+'</span></article>').join(''))+'</div>'
}
const snapshots=[]
function showMaintenance(){
 const {state,statsData}=window.extraData
 const disk=state.storage
 const links=[['backup','备份清理'],['archive','归档恢复'],['transfer','导入导出'],['index','索引检查'],['stats','用量统计']]
 const nav=toolsRow(links.map(([key,t])=>btn('manage:'+key,t,'','bare','aria-pressed="'+(maintenance===key)+'"')).join(''))
 let body=''
 if(maintenance==='backup'){
  const used=(1.24-(128-disk.cacheMB)/1024).toFixed(2)
  body=flowPanel('笔记备份',flowRow(snapshots.length?'最新备份 · #'+disk.backupCount:'尚未创建备份','当前有 '+docs.length+' 篇笔记。演示备份只在本页保留，刷新后清空。',btn('makeCopy','创建演示备份','','primary'))+
  snapshots.map((copy,i)=>'<details class="copyPoint"><summary>备份 #'+(snapshots.length-i)+' · '+copy.length+' 篇笔记</summary>'+copy.map(d=>'<p>'+esc(d[0])+'</p>').join('')+(parent.modulePresentation('restoreBackup')?'<button data-unavailable="restoreBackup" disabled>整份还原未接入</button>':'')+'</details>').join(''))+
  '<div class="workPair">'+flowPanel('归档笔记',flowRow((archive.length-restored.size)+' 篇可以恢复','逐篇放回记忆库，保留原文。',btn('manage:archive','查看归档 →','','bare')))+
  flowPanel('演示存储',flowRow(used+' GB / 5 GB','缓存 '+disk.cacheMB+' MB · 清理不影响笔记。',btn('clearDemo',disk.cacheMB?'清理缓存':'撤销清理'))+'<progress max="5" value="'+used+'" aria-label="存储用量"></progress>')+'</div>'
 }else if(maintenance==='stats'){
  const data=statsData[state.stats.period]
  body=flowPanel('用量统计','<div class="switchPair">'+Object.entries(statsData).map(([id,d])=>btn('period:'+id,d.label,'','bare','data-id="'+id+'" aria-pressed="'+(state.stats.period===id)+'"')).join('')+'</div>'+
  '<div class="metrics">'+[['新增记忆',data.memories+' 条'],['完成任务',data.tasks+' 项'],['唤回有效率','暂无数据']].map(([label,v])=>'<div class="metric"><small>'+label+'</small><strong>'+v+'</strong></div>').join('')+'</div><p class="deskHint">新增记忆与完成任务为周期示例。唤回有效率缺少样本和计算规则，暂不显示百分比。</p>')
 }else if(maintenance==='archive')body=flowPanel('归档恢复',archive.map((d,i)=>flowRow(esc(d[0]),d[2]+' · '+esc(d[5][1]),restored.has(i)?btn('restored:'+i,'打开笔记','right'):btn('restore:'+i,'恢复到记忆库'))).join(''))
 else if(maintenance==='transfer')body=flowPanel('笔记迁移',flowRow('导出本工作区','将 '+docs.length+' 篇演示笔记下载为 JSON。',btn('download','导出笔记'))+flowRow('导入示例包',imported?'已加入 1 篇新笔记，跳过同名记录。':'先核对差异，同名记录不会覆盖。',imported?btn('importView','打开笔记'):btn('preview','预览差异','','primary')))
 else body=flowPanel('索引检查',flowRow(scan?'已扫描 '+docs.length+' 篇笔记':'暂未检查今天的笔记','上次扫描在昨天。重新扫描可查找失效引用，保留笔记原文。',btn('scan','重新扫描'))+(scan?flowRow('失效引用',repaired?'已修复，没有未处理项':'1 条路径已变更',repaired?btn('undoRepair','撤销'):btn('repair','修复引用','','primary')):''))
 root.innerHTML=nav+'<div class="workFlow" id="managePane">'+body+'</div>'
}
function flowAction(a,k){
 if(a==='snapshot'||a==='external'){
  handoffDetail=handoffDetail===a?'':a
  showHandoff()
  const target=root.querySelector('[data-a="'+a+'"]')
  target.focus({preventScroll:true})
  target.closest('.handoffPart').scrollIntoView({block:'nearest'})
 }else if(a==='crew'){window.extraData.state.team.filter=k;showTeam()}
 else if(a==='period'){window.extraData.state.stats.period=k;showMaintenance()}
 else if(a==='makeCopy'){
  snapshots.unshift(structuredClone(docs))
  const disk=window.extraData.state.storage
  disk.lastBackup='刚刚 · #'+(++disk.backupCount)
  showMaintenance()
 }else if(a==='clearDemo'){
  const disk=window.extraData.state.storage
  disk.cacheMB=disk.cacheMB?0:128
  showMaintenance()
 }else if(a==='sourceNote'||(page==='handoff'&&a==='doc')){
  if(dialog.open)dialog.close()
  fromTask={key:'handoff',label:'接续',y:main.scrollTop}
  openDoc(+k)
 }else if(a==='fillChat')parent.prefillResume()
 else return false
 return true
}
