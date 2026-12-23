// Reuse the release's controls in the new shell. Keep the comparison copy independent.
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
 change("kind==='advanced'?","(kind==='advanced'||kind==='controls')?")
 change('startDemo()\n</script>',
   'startDemo()\n</script>'+js(read('surface.js')))
 // Add a range next to each bounded numeric input, using the exact React handler and limits.
 const start=old.lastIndexOf('function Iter5Settings(props)')
 const i=old.indexOf("return h('div', { 'data-dam-settings-row': '', 'data-i5-field': label }",start)
 if(i<start)throw Error('3.4.10 field renderer missing')
 old=old.slice(0,i)+read('bounded.js')+'\n        '+old.slice(i)
 change('aliases: [row.getAttribute(\'data-i5-field\'), fieldKey]',"aliases: [row.getAttribute('data-i5-field'), fieldKey, row.dataset.configKey]")
 change('props.onSelect(entry.key, entry.page)',"props.onSelect(entry.key, entry.page);window.selectSection?.(entry.key,entry.target)")
 change('<div id="mount"','<style>'+read('surface.css')+'</style><div id="mount"')
 src.old=old
 sub("const defaults = ['graph', 'calendar', 'skills', 'recall'];","const defaults = Object.keys(packs);")
 sub("const defaultVisible = ['calendar','recall','skills'];","const defaultVisible = defaults;")
 sub("const hints=",'const fieldIndex='+fieldIndex+'\n'+read('complete.js')+'\nconst hints=')
 sub('</head>','<style>'+read('complete.css')+'</style></head>')
 sub("const cards=['calendar','recall','skills','team','storage'].filter(shown)","const cards=[...packOrder.filter(k=>k!=='graph'),'storage'].filter(shown)")
 sub("cards.map(k=>btn(k,names[k],k,'bare'))","cards.map(k=>btn(k,'<span>'+names[k]+'<small>'+esc(summaryFor(k))+'</small></span>',k,'bare'))")


 sub("if(runTask(a,k))","if(completeAction(a,k)||runTask(a,k))")
 sub("function addSettings(){","function addSettings(){setupPacks();")
 sub("$('.hostContent').insertAdjacentHTML('beforeend',btn('dev','开发者工具','advanced','bare devLink'))","")
 range("function developer(){","function special(a,k){","function developer(){openControls('engine',true)}")
 sub("else if(a==='resetMeters')dialog.querySelectorAll('.tuneField').forEach(el=>el.reset())\n else if(a==='devBack')$('.devPane').leave()","")
 sub("policy.delivery = $('#delivery').value;","policy.delivery = $('#delivery').value;setDelivery(policy.delivery);")
 sub("Object.assign(policy, previous.policy);","Object.assign(policy, previous.policy);setDelivery(policy.delivery);")
 sub("function settings(target) {","function settings(target) { policy.delivery=deliveryLabel();")
 sub("return catalog.map(([,rows])=>rows.filter","return catalog.map(([group,rows])=>sortedRows(group,rows,query).filter")
 sub("const [key]=catalog.flatMap", "if(openExtraRoute(id))return;const [key]=catalog.flatMap")
 sub('function matchesFor(value){',read('navigation.js')+'\nfunction matchesFor(value){')
 range("tool('find', '查找功能', 'search')","const nav = (keys) =>", `btn('moreTools','•••','','bare moreTools','title="更多操作与设置" aria-label="更多操作" aria-expanded="false"');`)
 sub("menu.title = open ? '收起导航' : '展开导航';", "menu.title = open ? '收起导航' : '导航与功能搜索（/）';")
 sub("if(completeAction(a,k)","if(a==='moreTools'){showMore();return true}if(a==='usual'){directory(false);return true}if(completeAction(a,k)")
 sub("if (document.body.matches('.floating.drawer') && !e.target.closest('aside,dialog,[data-a=menu]'))","if (document.body.matches('.floating.drawer') && !e.target.closest('aside,dialog,[data-a=menu],[data-a=pin]'))")
 sub("if(openExtraRoute(id))return;", "if(openExtraRoute(id)){$('aside').draw(false);return}")

 sub("(page === 'home' ? btn('customize', '自定义显示', 'advanced', 'bare') : '') +","")
 sub("h.insertAdjacentHTML('beforeend',btn('actions','•••','','bare','aria-label=\"更多操作\"'))","")
 sub("if(k==='graph'&&page!=='graph'){homeY=", "if(k==='graph'&&page!=='graph'){remember();homeY=")
 sub("tool('return', '返回', 'back')","page==='graph'?btn('return','退出图谱','back','bare exitGraph'):tool('return', '返回', 'back')")
 sub("$('header').insertAdjacentHTML('beforeend',btn('compare','其他布局','','bare'))","")
 sub("if (a in names) { focus=false;", "if (a in names) { if(a!=='graph')focus=false;")
 sub("const moreCommands=", "registerTools();\nconst moreCommands=")
 return 'function demoSource(){return source.old}\n'
}
