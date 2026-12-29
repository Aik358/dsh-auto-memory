// Undirected, illustrative relations. No query, score or persistent workspace switch.
const points = [
 ['星河笔记','当前工作区','packs',0],
 ['阅读布局','窄屏阅读走查','library',3],
 ['笔记来源','整理笔记来源','note',4],
 ['导航偏好','默认展开的取舍','advanced',5],
 ['设计规范','关联工作区','skills',null],
 ['资料归档','关联工作区','storage',null],
 ['项目评审','首页交互评审','team',2],
 ['写作习惯','我的写作偏好','heart',1]
]
// Kind, display label, and the basis for the relation.
const ties=[
 [0,1,'source','项目约定','项目约定记录了窄屏阅读时的目录行为。'],
 [0,2,'source','项目日志','本项目的整理日志记录了笔记引用检查。'],
 [0,3,'source','项目反思','导航的默认展开方式来自本项目的反思记录。'],
 [0,6,'source','评审记录','首页交互评审归入星河笔记。'],
 [0,7,'shared','用户偏好','写作偏好适用于多个项目，包括星河笔记。'],
 [1,4,'shared','布局规范','设计规范和窄屏走查都涉及单栏阅读。'],
 [2,4,'shared','引用规范','设计规范说明如何展示缺失来源。'],
 [3,5,'shared','访谈存档','归档的导航访谈讨论过手动固定侧栏。'],
 [6,5,'shared','评审存档','资料归档中留有首页评审记录。'],
 [1,3,'near','窄屏导航','两篇记录都讨论了阅读时如何收起导航。'],
 [1,6,'near','阅读入口','首页评审和阅读走查都提到了继续阅读的入口。'],
 [2,7,'near','表达依据','来源说明和写作偏好都涉及如何呈现依据。'],
 [3,6,'near','入口取舍','导航反思和首页评审都关心低频功能的位置。']
]
let growing=false
let trail=[],semantic=true,edgeDetail=null,originReading=null
const snapshotMap=()=>({id:graphNode,all,zoom,semantic,edgeDetail,x:$('.graph')?.scrollLeft||0,y:$('.graph')?.scrollTop||0})
function visibleTies(id){
 return ties.filter(([a,b,kind])=>(a===id||b===id)&&(all||points[a][3]!=null&&points[b][3]!=null)&&(semantic||kind!=='near'))
}
function pointTo(id){
 if(id===graphNode)return
 const prev=snapshotMap()
 trail.push(prev)
 graphNode=id
 edgeDetail=prev.id
 graph(true)
}
function restoreMap(index){
 const s=trail[index]
 if(!s)return
 trail.splice(index)
 graphNode=s.id;all=s.all;zoom=s.zoom;semantic=s.semantic;edgeDetail=s.edgeDetail
 graph(true,s)
}
function graphAction(a,k){
 if(page!=='graph')return false
 if(a==='node')pointTo(+k)
 else if(a==='mapUndo')restoreMap(trail.length-1)
 else if(a==='visit')restoreMap(+k)
 else if(a==='mapRoot'){if(graphNode!==0)pointTo(0);else{zoom=1;graph()}}
 else if(a==='semantics'){semantic=!semantic;graph()}
 else if(a==='explain'){edgeDetail=+k;renderExplanation();$('.relationDetail').scrollIntoView({block:'nearest'})}
 else if(['fit','minus','plus'].includes(a)){zoom=a==='fit'?1:Math.max(.75,Math.min(2,zoom+(a==='plus'?.25:-.25)));graph()}
 else return false
 return true
}
function renderExplanation(){
 const row=visibleTies(graphNode).find(([a,b])=>a===edgeDetail||b===edgeDetail)
 const detail=$('.relationDetail')
 if(!detail)return
 const [name,, ,doc]=points[graphNode]
 detail.innerHTML='<div class="grow">'+(row?'<strong>'+name+' · '+points[edgeDetail][0]+'</strong><p>'+ (row[2]==='near'?'候选关联 · ':'')+row[4]+'</p>':'<strong>'+name+'</strong><p>选择节点切换中心，选择连线上的文字查看依据。</p>')+'</div>'+
 (row&&points[edgeDetail][3]!=null?btn('doc:'+points[edgeDetail][3],'读「'+points[edgeDetail][0]+'」','library'):'')+
 (doc!=null?btn('doc:'+doc,'读「'+name+'」','library','primary'):'')
 root.querySelectorAll('.edgeTag').forEach(el=>el.setAttribute('aria-pressed',!!row&&+el.dataset.id===edgeDetail))
}
function graph(animate=false,restore=null){
 const old=new Map([...root.querySelectorAll('.point')].map(n=>[n.dataset.id,n.getBoundingClientRect()]))
 const current=points[graphNode]
 const edges=visibleTies(graphNode)
 const around=edges.map(([a,b])=>a===graphNode?b:a)
 const previous=trail.slice(-2).map((s,i)=>btn('visit:'+(Math.max(0,trail.length-2)+i),points[s.id][0],'','bare')).join('<i>›</i>')
 const top=toolsRow(btn('mapUndo','','back','bare','aria-label="上一步" title="上一步" '+(!trail.length?'disabled':''))+
 '<div class="switchPair" role="group" aria-label="查看范围"><button data-area="all" aria-pressed="'+all+'">全部工作区</button><button data-area="local" aria-pressed="'+!all+'">当前</button></div>'+
 '<div class="switchPair" role="group" aria-label="关系图布局"><button data-layout="network" aria-pressed="'+!growing+'">神经网络</button><button data-layout="growth" aria-pressed="'+growing+'">语义生长</button></div>'+
 btn('semantics','相似主题','','bare','aria-pressed="'+semantic+'" title="显示或隐藏语义相似候选"')+
 '<span class="grow"></span>'+btn('mapRoot','回到项目','home','bare')+
 '<div class="mapZoom">'+btn('minus','−','','bare','aria-label="缩小" '+(zoom<=.75?'disabled':''))+btn('fit',Math.round(zoom*100)+'%','','bare','aria-label="适应窗口" title="适应窗口"')+btn('plus','＋','','bare','aria-label="放大" '+(zoom>=2?'disabled':''))+'</div>')
 const crumb='<div class="journey">'+(previous?previous+'<i>›</i>':'')+'<strong aria-live="polite">'+current[0]+'</strong><span class="mapTip">'+(growing?'沿分支探索相似主题':'围绕中心查看相邻主题')+' · 选节点换中心，选连线标签看依据</span><small>'+edges.length+' 条关系</small></div>'
 root.innerHTML='<section class="mapPanel panel">'+top+crumb+'<div class="graph explore"><div class="constellation"></div></div><div class="keyRow"><span>来源</span><span>跨区共享</span><span>相似候选</span><small>示例数据</small></div><div class="relationDetail" aria-live="polite"></div></section>'
 const area=$('.explore'),canvas=$('.constellation')
 const narrowMap=area.clientWidth<650
 const positions=growing?around.map((id,i)=>{
  const t=(i+.5)/around.length
  return [76+10*Math.sin(Math.PI*t),t*94+3]
 }):{
  1:[[84,50]],
  2:[[15,36],[85,64]],
  3:[[15,28],[15,75],[85,46]],
  4:[[15,26],[15,74],[85,26],[85,74]],
  5:[[15,19],[15,50],[15,81],[85,26],[85,74]]
 }[around.length]||[]
 const scale=Math.max(.75,zoom)
 const w=Math.max(area.clientWidth*scale,narrowMap?260:624),h=Math.max(area.clientHeight*scale,growing?Math.max(340,around.length*(narrowMap?62:82)):narrowMap?290:342)
 canvas.style.cssText='width:'+w+'px;height:'+h+'px;top:'+Math.max(0,(area.clientHeight-h)/2)+'px;--pointScale:'+Math.min(1.15,Math.max(.85,scale))
 canvas.classList.toggle('vertical',narrowMap)
 canvas.classList.toggle('growth',growing)
 const cx=growing?(narrowMap?19:17):50,cy=50
 let lines='',labels='',buttons=''
 function point(id,x,y,kind){
  const [name,caption,glyph]=points[id],center=id===graphNode
  return btn('node:'+id,icon(glyph)+'<span><b>'+name+'</b><small>'+caption+'</small></span>','',
   'point '+kind+(center?' chosen':''),'data-id="'+id+'" style="left:'+x+'%;top:'+y+'%" aria-label="'+name+(center?'，当前中心':'，切换中心')+'" aria-pressed="'+center+'"')
 }
 around.forEach((id,i)=>{
  const [, ,kind,label,desc]=edges[i]
  let [x,y]=positions[i]
  if(narrowMap&&!growing){[x,y]=[y,x<50?12:88]}
  if(narrowMap&&growing)x=81
  const dx=x-50,dy=y-50,midX=50+dx*.54,midY=50+dy*.54
  if(growing){
   const elbow=cx+(x-cx)*.51
   const start=narrowMap?cx+10:elbow,end=narrowMap?cx+12:elbow-5
   const t=narrowMap?.705:.60,u=1-t
   const lx=u**3*cx+3*u*u*t*start+3*u*t*t*end+t**3*x,ly=50+dy*t*t*(3-2*t)
   lines+='<path class="'+kind+'" d="M'+cx+' 50 C'+start+' 50 '+end+' '+y+' '+x+' '+y+'" vector-effect="non-scaling-stroke"/>'
   labels+=btn('explain:'+id,label,'','edgeTag '+kind,'data-id="'+id+'" title="'+desc+'" aria-label="'+points[id][0]+' · '+label+'，查看依据" style="left:'+lx+'%;top:'+ly+'%"')
   buttons+=point(id,x,y,kind)
   return
  }
  const path=narrowMap?'M50 50 C50 '+midY+' '+x+' '+midY+' '+x+' '+y:'M50 50 C'+midX+' 50 '+midX+' '+y+' '+x+' '+y
  lines+='<path class="'+kind+'" d="'+path+'" vector-effect="non-scaling-stroke"/>'
  // Position tags at a point on the same cubic curve as the connector.
  const t=narrowMap?.67:.54,flat=t*t*(3-2*t),bend=3*.54*t*(1-t)+t*t*t
  labels+=btn('explain:'+id,label,'','edgeTag '+kind,'data-id="'+id+'" title="'+desc+'" aria-label="'+points[id][0]+' · '+label+'，查看依据" style="left:'+(50+dx*(narrowMap?flat:bend))+'%;top:'+(50+dy*(narrowMap?bend:flat))+'%"')
  buttons+=point(id,x,y,kind)
 })
 canvas.innerHTML='<svg class="wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">'+lines+'</svg>'+labels+buttons+point(graphNode,cx,cy,'center')
 // The host's .source is a document footer with a top margin.
 for(const item of canvas.querySelectorAll('.source'))item.classList.replace('source','fromNote')
 area.scrollLeft=restore?.x??(canvas.offsetWidth-area.clientWidth)/2
 area.scrollTop=restore?.y??(canvas.offsetHeight-area.clientHeight)/2
 for(const b of root.querySelectorAll('[data-layout]'))b.onclick=()=>{
  growing=b.dataset.layout==='growth';graph(true);$('[data-layout][aria-pressed=true]').focus({preventScroll:true})
 }
 for(const b of root.querySelectorAll('[data-area]'))b.onclick=()=>{
   const local=b.dataset.area==='local'
   if(local&&points[graphNode][3]==null){trail.push(snapshotMap());graphNode=0;edgeDetail=null}
   all=!local
   if(!visibleTies(graphNode).some(([a,b])=>a===edgeDetail||b===edgeDetail))edgeDetail=null
   graph();$('[data-area][aria-pressed=true]').focus({preventScroll:true})
 }
 renderExplanation()
 if(animate){
  $('.point.center').focus({preventScroll:true})
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
   for(const el of root.querySelectorAll('.point')){
    const before=old.get(el.dataset.id),after=el.getBoundingClientRect()
    const start=before?{translate:(before.x+before.width/2-after.x-after.width/2)+'px '+(before.y+before.height/2-after.y-after.height/2)+'px'}:{opacity:0,scale:.92}
    el.animate([start,{translate:'0px 0px',opacity:1,scale:1}],{duration:270,easing:'cubic-bezier(.2,.75,.28,1)'})
   }
  }
 }
 mapResize.disconnect()
 let size=area.clientWidth+'x'+area.clientHeight
 mapResize.observe(area)
 area.onresizeMap=()=>{if(area.clientWidth>0&&size!==area.clientWidth+'x'+area.clientHeight)graph()}
}
const mapResize=new ResizeObserver(entries=>{for(const {target} of entries)if(page==='graph'&&target.isConnected)target.onresizeMap?.()})
