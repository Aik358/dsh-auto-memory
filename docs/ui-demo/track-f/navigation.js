let railMode
const shortViewport=matchMedia('(max-height:619px)')
function syncRailDensity(){
 document.body.dataset.rail=railMode||(shortViewport.matches?'compact':'standard')
}
shortViewport.addEventListener('change',syncRailDensity)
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
