const fs=require('fs'), path=require('path')
process.chdir(__dirname)
const read=f=>fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n')
const release=process.argv[2], deps=process.argv[3]
if(!release||!deps)throw Error('Pass absolute paths to 3.4.10 and node_modules with React 18.3.1')
const js=s=>'<script>'+s.replace(/<\/script/gi,'<\\/script')+'\n</script>'
const encode=s=>JSON.stringify(s).replace(/</g,'\\u003c')
let client=read(path.join(release,'lib/client.js')).replace(/^([ \t]*\/\/).*?[A-Z]:[\\/]+Users[\\/].*$/gim,'$1 [example omitted]')
.replace('function currentSessionIdClient() {',"function currentSessionIdClient() { return 'demo';")
.replace('function currentWs() {',"function currentWs() { return '/demo/星河笔记';")
 .replace('function skinAssetUrl(key, deep) {',"function skinAssetUrl(key, deep) { return '';")
const docs=read('workbench/app.js').split('const docs = ')[1].split(';\n')[0]
const react=['react','react-dom'].map(k=>js(read(path.join(deps,k,'umd',k+'.production.min.js')))).join('')
const licenses=[release,path.join(deps,'react'),path.join(deps,'react-dom')].map(k=>read(path.join(k,'LICENSE'))).join('\n')
const old='<!doctype html><html lang="zh-CN"><meta charset=utf-8><style>img:not([src]),img[src=""]{visibility:hidden}@media(min-width:1190px){body:has([data-i5-nav]){zoom:1.24}body:has([data-i5-nav]) #mount{height:80.645vh}}body{margin:0;font:14px system-ui;background:#fafbfe;color:#172646}#mount{display:flex;flex-direction:column;height:100vh}button,input,select{font:inherit;color:inherit}</style><div id="mount" data-conversation-scroll></div>'+react+js(read('state.js'))+js('window.samples='+docs+';\n'+read('fixtures.js'))+js(client)+js('startDemo()')+'</html>'
let fresh=read('F-workbench.html').replace("tool('inbox', '记忆收件箱', 'inbox') +","").replace('<span class="tag">离线演示</span>','').replace('function go(k) {','function go(k) { if(k==="graph" && available(k))return parent.openGraph();').replace('const savedFilters',()=>read('extend.js')+'\n const savedFilters')
.replace('function render() {','function render() {queueMicrotask(enhance);')
.replace('const commands = [','const commands = [ ...moreCommands,')
.replace("switch (a) {","if(extendedAction(a,k))return; switch (a) {")
.replace("$('#delivery').value = policy.delivery;", "$('#delivery').value = policy.delivery; addSettings();")
const graph=read('F-graph-compare.html').replace('data-review="yes"','data-review="no"').replace("innerWidth > 1030 ? 'split' : 'branch'","'branch'").replace('</head>','<style>header{display:none!important}body{grid-template-rows:1fr!important}</style></head>')
const board=read('F-board.html').replace('return root.localStorage || null;', 'return {getItem:()=>null,setItem:()=>{},removeItem:()=>{}};').replaceAll('仅在本地记录反馈','刷新后清除反馈').replaceAll('track-f:feedback:v1','track-f:desktop:v1')
fs.writeFileSync('F-suite.html',(read('desktop.html')+read('suite.html')).replace('/*SOURCES*/',()=> 'const source='+encode({old,fresh,graph,board})+';\n').replace('</body>',()=>'<template>'+licenses.replaceAll('<','&lt;')+'</template></body>'))
