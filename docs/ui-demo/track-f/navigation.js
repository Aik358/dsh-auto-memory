// The same surface handles mouse navigation, / and host search.
function navSearch(){
 const side=$('aside')
 side.classList.remove('browsing')
 const toolbar=document.createElement('div')
 toolbar.className='navTools'
 toolbar.innerHTML='<input type="search" id="find" class="navSearch" aria-label="搜索页面、操作和设置" placeholder="搜索功能或设置　/">'+
 '<div class="navModes">'+btn('usual','常用页面','','bare','aria-pressed="true"')+btn('directory','全部功能','','bare','aria-pressed="false"')+'</div>'
 const output=document.createElement('div');output.className='taskIndex';output.hidden=true
 side.querySelector('nav').before(toolbar,output)
 const input=toolbar.querySelector('input')
 let allTasks=false
 side.draw=mode=>{
  if(mode!=null){allTasks=mode;input.value=''}
  const active=!!input.value.trim()||allTasks
  side.classList.toggle('browsing',active)
  output.hidden=!active
  for(const b of toolbar.querySelectorAll('button'))b.setAttribute('aria-pressed',String((b.dataset.a==='directory')===active))
  if(active){
   const results=matchesFor(input.value)
   output.innerHTML=catalog.map(([name],i)=>results[i]?'<section><h3>'+name+'</h3><div>'+results[i]+'</div></section>':'').join('')||
   '<p class="muted">未找到操作。要搜笔记内容？</p>'+btn('route:browse','打开记忆浏览')
   output.scrollTop=0
  }else output.replaceChildren()
 }
 input.oninput=()=>side.draw()
 input.onkeydown=e=>{
  if(e.isComposing)return
  if(e.key==='Enter'||e.key==='ArrowDown'){
   const first=output.querySelector('button')
   if(first){e.preventDefault();e.key==='Enter'?first.click():first.focus()}
  }
 }
 side.onkeydown=e=>{
  if(!e.target.matches('.taskIndex button')||!['ArrowDown','ArrowUp'].includes(e.key))return
  e.preventDefault()
  const options=[...output.querySelectorAll('button')],n=options.indexOf(e.target)+(e.key==='ArrowDown'?1:-1)
  if(n<0)input.focus();else options[n]?.focus()
 }
}
function directory(allTasks=true){
 if(focus){focus=false;shell()}
 if(document.body.classList.contains('overlay'))document.body.classList.add('drawer')
 syncMenu()
 $('aside').draw(allTasks)
 $('.navSearch').focus({preventScroll:true})
}
function showMore(){
 const current=$('.toolsMenu')
 if(current){dismissMore();return}
 const more=$('[data-a=moreTools]')
 const pane=document.createElement('div')
 pane.className='toolsMenu'
 pane.innerHTML=(page==='home'?btn('customize','自定义显示','advanced','bare')+btn('simplify','精简显示','menu','bare'):'')+
 (page==='graph'?btn('compare','其他布局','graph','bare'):'')+
 (page==='library'?btn('actions','笔记操作','note','bare'):'')+
 (modules[page]?btn('module:'+page,'完整操作','packs','bare'):'')+
 btn('theme',document.documentElement.matches('.dark,.cyber')?'切换浅色':'切换深色','theme','bare')+
 btn('packs','DSH 设置','advanced','bare')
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
 if(el?.matches('[data-a=menu]')&&document.body.matches('.drawer')){
  $('aside').draw(false);$('.navSearch').focus({preventScroll:true})
 }
})
document.addEventListener('keydown',e=>{
 if(dialog.open)return
 if(e.key==='Escape'&&$('.toolsMenu')){
  e.stopImmediatePropagation();dismissMore();$('[data-a=moreTools]')?.focus();return
 }
 if(e.key==='Escape'&&$('aside.browsing')&&$('aside').contains(document.activeElement)){
  e.stopImmediatePropagation();$('aside').draw(false);$('.navSearch').focus();return
 }
 if(e.key==='/')dismissMore()
},true)
document.addEventListener('focusin',e=>{
 if($('.toolsMenu')&&!e.target.closest('.toolsMenu,[data-a=moreTools]'))dismissMore()
})
