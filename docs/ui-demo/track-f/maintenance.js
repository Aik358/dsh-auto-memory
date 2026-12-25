let importedDoc
function decorate(){
 if(page==='team'){showTeam();return true}
 if(page==='handoff'){showHandoff();return true}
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
 if(a==='aboutStorage'||a==='settingsRecall'){visitFromSettings(a==='aboutStorage'?'storage':'recall',a);return true}
 if(a==='backAbout'||a==='backSettings'){backToSettings();return true}
 if(flowAction(a,k))return true
 if(a==='directory'){directory();return true}
 if(a==='route'){jumpTask(k);return true}
 if(a==='back'&&fromTask){const target=fromTask;fromTask=null;focus=false;go(target.key)
 if(target.summary!=null){
  openTask('summary')
  const item=document.querySelectorAll('.workspaceGrid details')[target.summary]
  item.open=true;item.querySelector('button').focus({preventScroll:true})
  if(directoryVisit?.id==='summary')bindDirectoryTask()
 }
 main.scrollTop=target.y;return true}
 if(['continue','doc','save','keepReflection'].includes(a))fromTask=null
 if(a==='manage'){maintenance=k;showMaintenance()}
 else if(a==='pickDate'){day=Number(k);showDays()}
 else if(a==='finishDay')finishDay()
 else if(a==='day'){day=+k?Math.max(1,Math.min(31,day+Number(k))):18;showDays()}
 else if(a==='newEvent')newEvent()
 else if(a==='skillFilter'){skillView=k;showSkills()}
 else if(a==='recFilter'){recallView=k;window.updateRecall()}
 else if(a==='restore'){
 const i=Number(k),d=archive[i]
 if(restored.has(i)||!confirmMemoryWrite(document.querySelector('[data-a="restore:'+i+'"]'),'恢复'))return true
 docs.push(d);noteChanged(d,'恢复笔记');restored.add(i);showMaintenance()
 toast('已恢复到记忆库',()=>{restored.delete(i);docs.splice(docs.indexOf(d),1);selected=Math.min(selected,docs.length-1);render()})
 }
 else if(a==='restored'||a==='importView'){
 fromTask={key:'storage',label:a==='restored'?'归档':'导入',y:main.scrollTop}
 openDoc(docs.indexOf(a==='restored'?archive[+k]:importedDoc))
 }
 else if(a==='scan'){scan=true;showMaintenance()}
 else if(a==='repair'||a==='undoRepair'){repaired=a==='repair';showMaintenance()}
 else if(a==='preview')openTask('preview')
 else if(a==='download'){
 const l=document.createElement('a');l.href=URL.createObjectURL(new Blob([JSON.stringify(docs,null,2)],{type:'application/json'}));l.download='星河笔记-演示.json';l.click();setTimeout(()=>URL.revokeObjectURL(l.href),2000)
 }
 else return false
 return true
}
