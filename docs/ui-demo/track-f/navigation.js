let railMode,railDock='floating'
// Quick-fold is local to a docked rail. It never changes list density or saved widths.
let railSwapped=false,lastTextRail='standard'
const shortViewport=matchMedia('(max-height:619px)')
const wideViewport=matchMedia('(min-width:1120px)')
const railFixed=()=>!narrow.matches&&(railDock==='fixed'||railDock==='auto'&&wideViewport.matches)
const railSizes={
 standard:{min:172,max:248,normal:190},
 compact:{min:138,max:200,normal:146},
 icons:{normal:58}
}
const railWidths={}
function setRailMode(mode){
 railSwapped=false
 railMode=mode
 syncRailDensity()
}
function railBrand(overlay){
 const home=btn('home','<span class="logo">'+icon('packs')+'</span>Auto Memory','',
  overlay?'brand bare':'railHome bare','title="返回工作总览"')
 if(overlay)return home+btn('menu','','menu','bare navToggle','aria-controls="memoryRail" aria-label="展开导航"')
 return '<div class="brand">'+home+'<button type="button" id="foldRail" class="bare" aria-controls="navigation">'+
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m11 6-6 6 6 6m7-12-6 6 6 6"/></svg></button></div>'
}
function syncRailDensity(){
 const mode=railMode||(shortViewport.matches?'compact':'standard')
 if(mode!=='icons')lastTextRail=mode
 const swapped=railFixed()&&railSwapped
 const nav=swapped?(mode==='icons'?lastTextRail:'icons'):mode
 document.body.dataset.rail=mode
 document.body.dataset.nav=nav
 document.body.style.setProperty('--rail-width',(railWidths[nav]??railSizes[nav].normal)+'px')
 const fold=$('#foldRail')
 if(fold){
  fold.title=nav==='icons'?'展开侧栏文字':'收起为图标'
  fold.setAttribute('aria-label',fold.title)
  fold.setAttribute('aria-expanded',String(nav!=='icons'))
 }
 const slider=$('#railWidth')
 if(!slider)return
 for(const b of root.querySelectorAll('[data-look=rail]'))b.setAttribute('aria-pressed',String(b.value===mode))
 for(const b of root.querySelectorAll('[data-dock]'))b.setAttribute('aria-pressed',String(b.dataset.dock===railDock))
 $('#railMeasure').hidden=mode==='icons'
 $('#dockHint').textContent=swapped?'当前临时'+(nav==='icons'?'收起':'展开')+'，再点双箭头可还原。':
  railFixed()?'双箭头可临时切换图标与文字。窗口变窄时自动浮动。':
  mode==='icons'?'点 Auto Memory 旁的图标，打开快捷面板。':
  narrow.matches?'当前窗口较窄，导航会临时浮动。':
  railDock==='auto'?'窗口变宽时自动固定。':'点 Auto Memory 旁的图标展开，选好页面后收起。'
 if(mode!=='icons'){
  const size=railSizes[mode],width=railWidths[mode]??size.normal
  slider.min=size.min;slider.max=size.max;slider.value=width
  $('#railValue').textContent=width+' px'
  $('#railReset').disabled=width===size.normal
 }
}
function railControls(){
 return '<div class="railControls"><div class="dockRow"><b>导航方式</b><div role="group" aria-label="导航方式">'+
  [['floating','按需展开'],['auto','随窗口'],['fixed','固定侧栏']].map(([id,label])=>'<button type="button" data-dock="'+id+'">'+label+'</button>').join('')+
  '</div><small id="dockHint"></small></div>'+
  '<div id="railMeasure"><label for="railWidth">侧栏宽度</label><input type="range" id="railWidth" step="2"><output id="railValue" for="railWidth"></output><button type="button" class="bare" id="railReset">恢复默认</button></div></div>'
}
function bindRailControls(){
 for(const b of root.querySelectorAll('[data-dock]'))b.onclick=()=>{
  railSwapped=false
  railDock=b.dataset.dock
  document.body.classList.remove('drawer')
  shell()
 }
 $('#railWidth').oninput=e=>{railSwapped=false;railWidths[document.body.dataset.rail]=e.target.valueAsNumber;syncRailDensity()}
 $('#railReset').onclick=()=>{railSwapped=false;delete railWidths[document.body.dataset.rail];syncRailDensity();$('#railWidth').focus({preventScroll:true})}
 syncRailDensity()
}
shortViewport.addEventListener('change',syncRailDensity)
wideViewport.addEventListener('change',()=>{if(railDock==='auto')shell()})
function renderRail(entries){
 const side=$('aside')
 side.id='memoryRail'
 side.setAttribute('aria-label','记忆导航')
 // Prefer complete rows, then keep at most three rows for the default packs.
 const count=entries.length
 side.style.setProperty('--nav-cols',count>9||count%4===0?4:3)
 const items=entries.map(key=>{
  const name=names[key],hint=hints[key]||''
  return btn(key,'<span>'+name+'<em class="navHint">'+hint+'</em></span>',key,'',
   'aria-label="'+name+'" title="'+name+(hint?' · '+hint:'')+'"')
 }).join('')
 side.innerHTML=(narrow.matches?tool('menu','收起导航','close'):'')+
  '<nav id="navigation" aria-label="常用页面">'+items+'</nav>'+
  '<div class="navPrefs">'+
  btn('directory','<span>全部功能</span>','apps','bare','aria-label="全部功能" title="全部功能（/）"')+
  btn('orderNav','<span>编辑</span>','advanced','bare','title="编辑导航" aria-label="编辑导航"')+'</div>'
 const fold=$('#foldRail')
 if(fold)fold.onclick=()=>{
  railSwapped=!railSwapped
  syncRailDensity()
 }
 side.onkeydown=moveRailFocus
 syncRailDensity()
 syncRailLocation()
}
function syncRailLocation(){
 const panel=activePanel()
 const key=panel?.id==='directoryPage'?'directory':panel?.dataset.kind==='orderNav'?'orderNav':
  page==='graph'&&!$('#navigation [data-a=graph]')?'library':page
 for(const b of document.querySelectorAll('#memoryRail :is(nav,.navPrefs) button')){
  const current=b.dataset.a===key
  b.classList.toggle('on',current)
  if(current)b.setAttribute('aria-current','page')
  else b.removeAttribute('aria-current')
 }
}
function moveRailFocus(e){
 if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||!e.target.closest('nav'))return
 const buttons=[...$('#navigation').querySelectorAll('button')],i=buttons.indexOf(e.target)
 if(i<0)return
 const grid=document.body.matches('.overlay[data-nav=icons]')
 const cols=grid?Number(e.currentTarget.style.getPropertyValue('--nav-cols')):1
 const next={Home:0,End:buttons.length-1,ArrowUp:i-cols,ArrowDown:i+cols}
 if(grid){next.ArrowLeft=i-1;next.ArrowRight=i+1}
 if(!Object.hasOwn(next,e.key))return
 e.preventDefault()
 buttons[next[e.key]]?.focus()
}
function directory(){showDirectory()}
// Temporary display choice. The user's saved navigation and cards stay intact.
let reducedView=false
const isReduced=()=>reducedView&&!developerHome
let overviewScroll=0
main.addEventListener('scroll',()=>{if(page==='home'&&!activePanel())overviewScroll=main.scrollTop})
function pageTitle(){
 if(page==='home'&&directoryVisit?.id==='developer')return '<div class="pagePath grow">'+btn('directoryBack','全部功能','','bare')+'<span>›</span><h1>'+names.home+'</h1></div>'
 if(page==='home')return '<h1 class="grow">'+names.home+'</h1>'
 return '<div class="pagePath grow" role="navigation" aria-label="页面路径">'+
 (page==='graph'&&!directoryVisit?btn('return',names[originReading?.page||graphOrigin]||names.home,'','bare exitGraph','title="返回来源页面"'):btn('pathHome',names.home,'','bare','title="返回工作总览"' ))+directoryCrumb()+
 (settingsOrigin?.dest===page?'<span>›</span>'+btn(page==='storage'?'backAbout':'backSettings',settingsTasks[settingsOrigin.route.key].title,'','bare'):'')+
 '<span aria-hidden="true">›</span><h1 aria-current="page">'+names[page]+'</h1></div>'
}
function detailPath(title){
 if(page==='home'||!['添加日程','计划快照','外部来源','笔记操作','一键反思','导入预览'].includes(title))return title
 return '<span class="detailPath">'+btn('detailHome',names.home,'','bare')+' › '+btn('close',names[page],'','bare')+' › <strong>'+title+'</strong></span>'
}
function showMore(){
 const current=$('.toolsMenu')
 if(current){dismissMore();return}
 const more=$('[data-a=moreTools]')
 const pane=document.createElement('div')
 pane.className='toolsMenu'
 pane.innerHTML=(page==='home'&&!developerHome?btn(isReduced()?'expandAll':'reduce',isReduced()?'退出精简显示':'精简显示','menu','bare'):'')+



 (page==='appearance'?btn('pathHome',names.home,'home','bare'):btn('appearance','外观设置','advanced','bare'))
 more.setAttribute('aria-expanded','true')
 document.body.append(pane)
 pane.querySelector('button').focus({preventScroll:true})
}
function dismissMore(){
 $('.toolsMenu')?.remove()
 $('[data-a=moreTools]')?.setAttribute('aria-expanded','false')
}
document.addEventListener('click',e=>{
 const el=e.target.closest('button')
 if(!el?.matches('[data-a=moreTools]'))dismissMore()

})
document.addEventListener('keydown',e=>{
 if(dialog.open||e.isComposing)return
 if(e.key==='Escape'&&$('.toolsMenu')){
  e.stopImmediatePropagation();dismissMore();$('[data-a=moreTools]')?.focus();return
 }

 if(e.key==='Escape'&&!document.body.classList.contains('drawer')){
  if($('#directoryPage')){e.preventDefault();e.stopImmediatePropagation();$('#dirBack').click();return}
  if($('#noteTools')){e.stopImmediatePropagation();closeNoteTools();$('header [data-a=actions]')?.focus();return}
 }
 if(e.key==='/')dismissMore()
},true)
document.addEventListener('focusin',e=>{
 if($('.toolsMenu')&&!e.target.closest('.toolsMenu,[data-a=moreTools]'))dismissMore()
 if(document.body.matches('.drawer:is(.floating,[data-nav=icons])')&&!e.target.closest('#memoryRail,[data-a=menu]')){
  document.body.classList.remove('drawer')
  syncMenu()
 }
})
