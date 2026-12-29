function library(){
 const types=['全部','项目笔记','日志','反思','用户偏好']
 root.innerHTML='<div class="collection"><div class="split shelf '+(reading?'reading':'')+'">'+
 '<section class="catalogPane" aria-label="笔记目录"><label class="queryBox">'+icon('search')+'<input type="search" id="filter" aria-label="搜索笔记标题、正文或路径" placeholder="搜索标题、正文或路径"></label>'+
 '<div class="kindBar" role="group" aria-label="笔记类型">'+types.map(t=>btn('type:'+t,t,'','bare','aria-pressed="'+(tab===t)+'"')).join('')+'</div>'+
 '<div class="items"></div><div class="matchInfo"><small aria-live="polite" id="matches"></small>'+btn('clear','重置','','bare')+'</div></section>'+
 '<article class="article" tabindex="0" aria-label="笔记正文"></article></div></div>'
 const field=$('#filter')
 field.value=filter
 field.oninput=()=>{filter=field.value;listTop=articleTop=0;items()}
 items()
}
function noteHighlighter(q){
 return function highlight(t){
  if(!q)return esc(t)
  const pos=t.toLowerCase().indexOf(q)
  return pos<0?esc(t):esc(t.slice(0,pos))+'<mark>'+esc(t.slice(pos,pos+q.length))+'</mark>'+esc(t.slice(pos+q.length))
 }
}
function selectNote(trigger,i){
 // Only the visible two-pane catalog supports in-place selection.
 const list=trigger.closest('.catalogPane .items')
 if(!list||!$('.collection .article')?.getClientRects().length)return false
 if(selected===i)return true
 const prior=list.querySelector('.on')
 prior?.classList.remove('on')
 prior?.setAttribute('aria-pressed','false')
 trigger.classList.add('on')
 trigger.setAttribute('aria-pressed','true')
 selected=i
 listTop=list.scrollTop
 articleTop=0
 showNote(filter.trim().toLowerCase())
 return true
}
function items(){
 const q=filter.trim().toLowerCase(),highlight=noteHighlighter(q)
 $('.catalogPane').classList.toggle('searching',!!q)
 const results=[]
 docs.forEach(([title,type,date,sym,path,...blocks],i)=>{
  if(tab!=='全部'&&type!==(tab==='日志'?'每日日志':tab))return
  const hit=[title,path,...blocks.flat()].find(t=>t.toLowerCase().includes(q))
  if(hit==null)return
  const preview=q&&hit!==title?hit:blocks[0]?.[1]||path
  const start=q?Math.max(0,preview.toLowerCase().indexOf(q)-7):0
  results.push({title,type,date,sym,i,excerpt:(start?'…':'')+highlight(preview.slice(start,start+Math.max(54,q.length+12)))})
 })
 if(results.length&&!results.some(x=>x.i===selected)){selected=results[0].i;articleTop=0}
 $('#matches').textContent=(q?'找到 ':'共 ')+results.length+' 篇'+(tab==='全部'?'':' · '+tab)
 $('.matchInfo button').hidden=!filter&&tab==='全部'
 const list=$('.items'),article=$('.article')
 list.innerHTML=results.map(({title,type,date,sym,i,excerpt})=>btn('doc:'+i,
  '<span class="noteTitle"><b>'+highlight(title)+'</b><time>'+esc(date)+'</time></span>'+
  '<span class="entryMeta">'+icon(sym)+esc(type)+'<span class="snippet">'+excerpt+'</span></span>',
  '',i===selected?'on':'','aria-pressed="'+(i===selected)+'"')).join('')||'<p class="deskHint">没有找到笔记。换个关键词，或重置筛选。</p>'
 list.scrollTop=listTop
 $('header [data-a=focus]').disabled=!results.length
 if(!results.length){article.innerHTML='<p class="deskHint">暂无可预览的内容</p>';return}
 showNote(q)
}
function showNote(q){
 const article=$('.article'),highlight=noteHighlighter(q)
 // Keep a pair of short sentences together when each fits a line.
 // Keep sentence boundaries stable as search highlighting changes.
 function paragraph(t){
  const pair=t.match(/^([^。！？\n]{8,27}[。！？])([^。！？\n]{8,27}[。！？])$/u)
  if(!pair||q&&t.toLowerCase().includes(q)&&!pair.slice(1).some(s=>s.toLowerCase().includes(q)))return highlight(t)
  return pair.slice(1).map(s=>'<span class="shortSentence">'+highlight(s)+'</span>').join('')
 }
 const [title,type,date,sym,path,...blocks]=docs[selected]
 article.innerHTML='<div class="paperText"><h2><span>'+highlight(title)+'</span></h2><div class="entryMeta">'+icon(sym)+esc(type)+'<time>'+esc(date)+' 更新</time></div>'+
 blocks.map(([h,t])=>'<h3>'+highlight(h)+'</h3><p>'+paragraph(t)+'</p>').join('')+
 '<footer>文件来源　'+highlight(path)+'</footer></div>'
 article.scrollTop=articleTop
}
