const moreCommands=[['advanced','详细设置','高级配置 投递策略 记录与使用 外观与目录 查找与回忆 接续与维护','advanced'],['reflect','一键反思','生成反思','recall'],['summary','工作区总结','跨工作区','graph']]
window.hostAction=a=>{
 if(dialog.open)dialog.close()
 if(a==='settings')return settings()
 if(a==='find')return find()
 if(a==='note'){tab='全部';filter='';return openDoc(0)}
 if(a==='conflict'){go('library');return conflict()}
 if(!available(a))return settings(a)
 go(a)
}
function enhance(){
 if(page==='home')root.insertAdjacentHTML('beforeend',panel(line('工作区总结','星河笔记 · 设计规范 · 资料归档',btn('summary','查看总结'))))
 if(page==='library')$('.types').insertAdjacentHTML('beforeend',btn('reflect','一键反思'))
 if(page==='handoff')root.insertAdjacentHTML('beforeend',panel(line('计划快照','星河笔记 · 今天 14:32',btn('snapshot','查看计划'))+line('外部来源','示例交接文件',btn('external','查看来源'))))
}
function extendedAction(a,k){
 if(a==='doc'&&dialog.open)dialog.close()
 if(a==='advanced')parent.advanced()
 else if(a==='summary')modal('工作区总结',panel(line('星河笔记','阅读与导航走查已完成，待核对笔记来源。',btn('doc:0','阅读'))+line('设计规范','统一导航名称和图标。')+line('资料归档','整理历史记录，保留原文。')))
 else if(a==='reflect')modal('一键反思',panel(line('根据最近两篇日志生成 · 模拟','窄屏时先显示目录，阅读后返回原位置。来源缺失时保留摘要。'))+btn('keepReflection','保存到反思','','primary'))
 else if(a==='keepReflection'){
  dialog.close()
  if(!docs.some(d=>d[4]==='reviews/demo.md'))docs.push(['阅读与来源走查','反思','刚刚','skills','reviews/demo.md',['结论','窄屏时先显示目录，阅读后返回原位置。来源缺失时保留摘要。']])
  tab='全部';filter='';openDoc(docs.findIndex(d=>d[4]==='reviews/demo.md'))
 }
 else if(a==='snapshot')modal('计划快照',panel(line('已完成','记忆阅读布局与导航收起')+line('待验证','窄屏返回位置与来源显示')))
 else if(a==='external')modal('外部来源',panel(line('PROJECT.md','来自星河笔记的交接材料',btn('doc:0','查看原文'))))
 else return false
 return true
}
function addSettings(){
 $('.hostContent h2').insertAdjacentHTML('afterend',btn('advanced','详细设置与配置搜索','advanced'))
}