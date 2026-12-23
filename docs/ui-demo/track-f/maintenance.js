function showMaintenance(){
 const links=[['stats','用量统计'],['backup','备份清理'],['archive','归档恢复'],['transfer','导入导出'],['index','索引检查']]
 root.innerHTML=toolsRow(links.map(([key,t])=>btn('manage:'+key,t,'','bare','aria-pressed="'+(maintenance===key)+'"')).join(''))+'<div id="managePane"></div>'
 const el=$('#managePane')
 if(maintenance==='stats'||maintenance==='backup')window.extras(maintenance==='stats'?'stats':'storage',el)
 else if(maintenance==='archive')el.innerHTML=panel(archive.map((d,i)=>line(d[0],d[2]+' · '+d[1],restored.has(i)?btn('restored:'+i,'打开笔记','right'):btn('restore:'+i,'恢复'))).join(''))
 else if(maintenance==='transfer')el.innerHTML=panel(line('导出本工作区','仅导出本次演示的 '+docs.length+' 篇笔记，格式为 JSON。',btn('download','导出笔记'))+line('导入示例包',imported?'已加入 1 篇新笔记':'预览新增项和同名记录，保留已有笔记。',imported?btn('importView','打开笔记'):btn('preview','预览差异','','primary')))
 else el.innerHTML=panel(line('索引状态',scan?'已扫描 '+docs.length+' 篇笔记':'上次扫描为昨天',btn('scan','重新扫描'))+(scan?line('失效引用',repaired?'已修复，没有未处理项':'1 条路径已变更 · 原文保留',repaired?btn('undoRepair','撤销'):btn('repair','修复引用','','primary')):'')+line('高级诊断','查看投递间隔和完整参数',btn('dev','开发者工具')))
}
let importedDoc
function decorate(){
 if(page==='calendar'){showDays();return true}
 if(page==='skills'){showSkills();return true}
 if(page==='recall'){window.updateRecall();return true}
 if(page==='storage'){showMaintenance();return true}
 if(page==='library'&&reading&&fromTask){
 const b=$('header [data-a=back]');b.textContent='返回'+fromTask.label;b.classList.add('readBack')
 $('.split').classList.add('solo');$('header [data-a=conflict]')?.remove();$('header [data-a=graph]')?.remove();return true
 }
 if(page==='home'){
 const slot=$('.digest .panel')
 if(slot)slot.insertAdjacentHTML('beforeend',line('工作区总结','星河笔记 · 设计规范 · 资料归档',btn('summary','查看','right','bare')))
 }
 return false
}
function runTask(a,k){
 if(a==='directory'){directory();return true}
 if(a==='route'){jumpTask(k);return true}
 if(a==='back'&&fromTask){const target=fromTask;fromTask=null;focus=false;go(target.key);main.scrollTop=target.y;return true}
 if(['continue','doc','save','keepReflection'].includes(a))fromTask=null
 if(a==='manage'){maintenance=k;showMaintenance()}
 else if(a==='day'){day=+k?Math.max(1,Math.min(31,day+Number(k))):18;showDays()}
 else if(a==='newEvent')newEvent()
 else if(a==='addDay'){
 const title=$('#newTitle').value.trim(),time=$('#newTime').value,d=$('#newDate')
 if(!title||!time||!d.value||!d.validity.valid){$('#warn').textContent='请填写事项、12 月的日期和时间。';return true}
 day=+d.value.slice(-2);const list=days[day]??=[],item={title,time,id:'add'+(++seq)}
 list.push(item);list.sort((a,b)=>a.time.localeCompare(b.time));dialog.close();showDays()
 toast('已添加日程',()=>{list.splice(list.indexOf(item),1);if(page==='calendar')showDays()})
 }
 else if(a==='skillFilter'){skillView=k;showSkills()}
 else if(a==='recFilter'){recallView=k;window.updateRecall()}
 else if(a==='restore'){
 const i=Number(k),d=archive[i]
 if(restored.has(i))return true
 docs.push(d);restored.add(i);showMaintenance()
 toast('已恢复到记忆库',()=>{restored.delete(i);docs.splice(docs.indexOf(d),1);selected=Math.min(selected,docs.length-1);render()})
 }
 else if(a==='restored'||a==='importView'){
 fromTask={key:'storage',label:a==='restored'?'归档':'导入',y:main.scrollTop}
 openDoc(docs.indexOf(a==='restored'?archive[+k]:importedDoc))
 }
 else if(a==='scan'){scan=true;showMaintenance()}
 else if(a==='repair'||a==='undoRepair'){repaired=a==='repair';showMaintenance()}
 else if(a==='preview')modal('导入预览',panel(line('跨端阅读约定','新增 · 项目笔记','<span class="tag">导入</span>')+line('星河笔记 · 项目约定','已有同名笔记，保留当前内容','<span class="muted">跳过</span>'))+'<p class="muted">示例包 · 仅保留到刷新</p>'+btn('import','导入 1 篇','','primary'))
 else if(a==='import'){
 importedDoc=['跨端阅读约定','项目笔记','刚刚','note','demo/reading.md',['约定','设备间同步阅读位置，保留字号设置。']]
 docs.push(importedDoc);imported=true;dialog.close();showMaintenance()
 toast('已导入 1 篇，跳过 1 篇',()=>{docs.splice(docs.indexOf(importedDoc),1);imported=false;selected=Math.min(selected,docs.length-1);render()})
 }
 else if(a==='download'){
 const l=document.createElement('a');l.href=URL.createObjectURL(new Blob([JSON.stringify(docs,null,2)],{type:'application/json'}));l.download='星河笔记-演示.json';l.click();setTimeout(()=>URL.revokeObjectURL(l.href),2000)
 }
 else return false
 return true
}
