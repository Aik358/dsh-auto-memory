// Only local fixtures and the existing workspace state live on this side of the views.
const taskModel={
 navigation(){
  const permitted=k=>available(k)&&!(developerHome&&k==='developer')
  return {
   read:(reset=false)=>({order:[...(reset?defaultNav:navOrder)],visible:new Set(reset?defaultVisible:navVisible)}),
   rows:state=>state.order.filter(permitted).map(id=>({id,title:names[id],hint:hints[id],fixed:!(id in packs),shown:!(id in packs)||state.visible.has(id)})),
   save(state){
    const previous={order:navOrder,visible:navVisible,reduced:reducedView}
    reducedView=false
    navOrder=state.order.slice()
    navVisible=new Set(state.visible)
    shell()
    return ()=>{navOrder=previous.order;navVisible=previous.visible;reducedView=previous.reduced;render()}
   }
  }
 },
 schedule(){
  return {
   initial:'2026-12-'+String(day).padStart(2,'0'),
   list(date){
    const n=Number(date.slice(-2))
    return days[n]??(n===18?window.extraData.calendarItems:[])
   },
   add(date,time,title){
    const entries=this.list(date)
    const item={id:'add'+(++seq),title,time}
    day=Number(date.slice(-2));days[day]=entries
    window.extraData.state.calendar.previous=null
    entries.push(item);entries.sort((a,b)=>a.time.localeCompare(b.time))
    showDays()
    return ()=>{const i=entries.indexOf(item);if(i>=0)entries.splice(i,1);if(page==='calendar')showDays()}
   }
  }
 },
 transfer(){
  const sample=[
   ['跨端阅读约定','项目笔记','刚刚','note','demo/reading.md',['约定','设备间同步阅读位置，保留字号设置。']],
   ['星河笔记 · 项目约定','项目笔记','刚刚','note','PROJECT.md',['阅读体验','打开时显示全部项目笔记。']]
  ]
  const inspect=()=>sample.map(record=>{
   const prior=docs.find(d=>d[0].trim()===record[0]||d[4]===record[4])
   const describe=d=>({title:d[0],path:d[4],excerpt:d[5]?.[1]||''})
   return {incoming:describe(record),prior:prior&&describe(prior)}
  })
  return {inspect,commit(){
   const incoming=inspect().flatMap((x,i)=>x.prior?[]:[sample[i]])
   if(!incoming.length)return
   const added=incoming
   docs.push(...added);added.forEach(d=>noteChanged(d,'导入笔记'));importedDoc=added[0];imported=true;showMaintenance()
   return ()=>{for(const entry of added){const i=docs.indexOf(entry);if(i>=0)docs.splice(i,1)}imported=false;importedDoc=null;selected=Math.min(selected,docs.length-1);render()}
  }}
 }
}
