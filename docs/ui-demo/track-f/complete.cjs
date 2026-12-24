// Import field metadata and fixtures. Only the independent comparison uses the release UI.
module.exports=function complete({src,read,sub,range,data}){
 const js=x=>'<script>'+x+'\n</script>'
 const fieldIndex=JSON.stringify(data.fields)
 let old=src.old
 const change=(a,b)=>{if(!old.includes(a))throw Error(a);old=old.replace(a,()=>b)}
 change("const cfg={locale:'zh',settingsEntryInDsSettings:true,settingsEntryInPluginsPage:true}",
  'const releaseDemo='+JSON.stringify(data)+'\n'+read('demo-state.js'))
 change('const result={debug,','const result={...mockSettings(k,body,opt),debug,')
 change(',state,list,config:cfg,',',state,list,')
 change("if(k==='config'&&opt.body)Object.assign(cfg,body.config||body)",'')
 // Scope save feedback to the controls that require confirmation.
 old=old.replaceAll('切换后立即保存，不用再点保存设置。','仅此项切换即保存，其他修改请点底部保存。')
  .replaceAll(' 个分区有未保存修改',' 个分区待保存（不含即时项）')
 src.old=old
 sub("const defaults = ['graph', 'calendar', 'skills', 'recall'];","const defaults = Object.keys(packs);")
 sub("const defaultVisible = ['calendar','recall','skills'];","const defaultVisible = defaults;")
 sub("const hints=",'const fieldIndex='+fieldIndex+'\n'+read('studio/settings-map.js')+'\n'+read('complete.js')+'\nconst hints=')
 sub('</head>','<style>'+read('complete.css')+'</style></head>')
 sub("const cards=['calendar','recall','skills','team','storage'].filter(shown)","const cards=[...packOrder.filter(k=>k!=='graph'),'storage'].filter(shown)")
 sub("cards.map(k=>btn(k,names[k],k,'bare'))","cards.map(k=>btn(k,'<span>'+names[k]+'<small>'+esc(summaryFor(k))+'</small></span>',k,'bare'))")


 sub("if(runTask(a,k))","if(completeAction(a,k)||runTask(a,k))")
 sub("function addSettings(){","function addSettings(){setupPacks();")
 sub("$('.hostContent').insertAdjacentHTML('beforeend',btn('dev','开发者工具','advanced','bare devLink'))","")
 range("function developer(){","function special(a,k){","function developer(){openControls('engine',true)}")
 sub("else if(a==='resetMeters')dialog.querySelectorAll('.tuneField').forEach(el=>el.reset())\n else if(a==='devBack')$('.devPane').leave()","")
 range(' <h3>记录与投递</h3>', ' </div></div><footer class="hostActions">', ' <h3>写入权限</h3>${panel(line("写入前确认","正式写入前提示核对",btn("policy","","","switch",`role="switch" aria-label="写入前确认" aria-checked="${policy.confirm}"`)))}')
 sub("$('#delivery').value = policy.delivery; addSettings();","addSettings();")
 sub("policy.delivery = $('#delivery').value;","")
 sub("confirm: true, delivery: '明确要求时'", "confirm: true")
 sub("return catalog.map(([,rows])=>rows.filter","return catalog.map(([group,rows])=>sortedRows(group,rows,query).filter")
 sub("const [key]=catalog.flatMap", "if(openExtraRoute(id))return;const [key]=catalog.flatMap")
 sub('function matchesFor(value){',read('navigation.js')+'\nfunction matchesFor(value){')
 range("tool('find', '查找功能', 'search')","const nav = (keys) =>", `btn('moreTools','•••','','bare moreTools','title="更多操作与设置" aria-label="更多操作" aria-expanded="false"');`)
 sub("menu.title = open ? '收起导航' : '展开导航';", "menu.title = open ? '收起导航' : '导航与功能搜索（/）';")
 sub("if(completeAction(a,k)","if(a==='moreTools'){showMore();return true}if(completeAction(a,k)")
 sub("if (document.body.matches('.floating.drawer') && !e.target.closest('aside,dialog,[data-a=menu]'))","if (document.body.matches('.floating.drawer') && !e.target.closest('aside,dialog,[data-a=menu],[data-a=pin]'))")

 sub("(page === 'home' ? btn('customize', '自定义显示', 'advanced', 'bare') : '') +","")
 sub("h.insertAdjacentHTML('beforeend',btn('actions','•••','','bare','aria-label=\"更多操作\"'))","")
 sub("if(k==='graph'&&page!=='graph'){homeY=", "if(k==='graph'&&page!=='graph'){remember();homeY=")
 sub("tool('return', '返回', 'back')","page==='graph'?btn('return','退出图谱','back','bare exitGraph'):tool('return', '返回', 'back')")
 sub("$('header').insertAdjacentHTML('beforeend',btn('compare','其他布局','','bare'))","")
 sub("if (a in names) { focus=false;", "if (a in names) { if(a!=='graph')focus=false;")
 sub("const moreCommands=", "registerTools();\nconst moreCommands=")
 return ''
}
