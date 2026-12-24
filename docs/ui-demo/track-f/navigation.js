let railMode,railDock='floating'
const shortViewport=matchMedia('(max-height:619px)')
const wideViewport=matchMedia('(min-width:1120px)')
const railFixed=()=>!narrow.matches&&(railDock==='fixed'||railDock==='auto'&&wideViewport.matches)
const railSizes={
 standard:{min:172,max:248,normal:190},
 compact:{min:138,max:200,normal:146},
 icons:{normal:58}
}
const railWidths={}
function syncRailDensity(){
 const mode=railMode||(shortViewport.matches?'compact':'standard')
 const size=railSizes[mode],width=railWidths[mode]??size.normal
 document.body.dataset.rail=mode
 document.body.style.setProperty('--rail-width',width+'px')
 const slider=$('#railWidth')
 if(!slider)return
 for(const b of root.querySelectorAll('[data-look=rail]'))b.setAttribute('aria-pressed',String(b.value===mode))
 for(const b of root.querySelectorAll('[data-dock]'))b.setAttribute('aria-pressed',String(b.dataset.dock===railDock))
 $('#railMeasure').hidden=mode==='icons'
 $('#dockHint').textContent=narrow.matches?'当前窗口较窄，导航会临时浮动。':({
  floating:'点击 Auto Memory 旁的图标展开，选好页面后收起。',
  auto:railFixed()?'当前空间充足，侧栏已固定。窗口变窄时自动收起。':'当前空间有限，导航按需展开。窗口变宽时自动固定。',
  fixed:'侧栏常驻，标题栏隐藏展开键。窄窗口仍可临时展开。'
 })[railDock]
 if(mode!=='icons'){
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
  railDock=b.dataset.dock
  document.body.classList.remove('drawer')
  shell()
 }
 $('#railWidth').oninput=e=>{railWidths[document.body.dataset.rail]=e.target.valueAsNumber;syncRailDensity()}
 $('#railReset').onclick=()=>{delete railWidths[document.body.dataset.rail];syncRailDensity();$('#railWidth').focus({preventScroll:true})}
 syncRailDensity()
}
shortViewport.addEventListener('change',syncRailDensity)
wideViewport.addEventListener('change',()=>{if(railDock==='auto')shell()})
function navSearch(){
 const side=$('aside')
 syncRailDensity()
 side.querySelector('.navPrefs').innerHTML=
  btn('directory','<span>全部功能</span>','packs','bare','aria-label="全部功能" title="全部功能（/）"')+
  btn('orderNav','<span>编辑</span>','advanced','bare','title="编辑导航" aria-label="编辑导航"')
 for(const b of side.querySelectorAll('nav button')){
  const hint=b.querySelector('.navHint')
  if(hint?.textContent)b.title+=' · '+hint.textContent

 }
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
})
