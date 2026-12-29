// Synthetic scope for offline UI tests. No host loader, model, files or transport.
module.exports = function sample(React) {
  const {createElement:h} = React
  const scope = {identity:'sample|notebook',sessionId:'sample',ws:'星河笔记'}
  const now = new Date()
  const today = [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-')
  const notes = { 'notes.md':'## 阅读体验\n保留筛选条件，从上次阅读的位置继续。', 'log.md':'检查移动端的阅读布局。', 'review.md':'调整标题和正文的间距。' }
  const pending = [{title:'阅读偏好',summary:'对照两条关于字体大小的偏好。'}]
  const queue = []
  const entries = [{id:'review',title:'评审阅读布局',date:today,time:'14:30'}]
  const rows = [['notes','notes.md','项目笔记'],['logs','log.md','阅读日志'],['reflections','review.md','布局反思']]
  const spaces = [
    {path:scope.ws,name:scope.ws,items:['阅读布局','笔记来源'],summary:'最近在核对笔记的阅读体验。'},
    {path:'设计规范',name:'设计规范',items:['导航偏好','阅读布局'],summary:'统一常用页面的导航。'}
  ]
  return {
    scope:()=>scope, current:s=>s.identity===scope.identity,
    catalog:()=>({ws:scope.ws,noteSessionId:scope.sessionId,notesPath:'notes.md',
      rows:rows.map(([kind,path,label])=>({kind,path,label,scope:'project',date:today,size:new TextEncoder().encode(notes[path]).length}))}),
    file:(_,path)=>({content:notes[path]}),
    conflicts:()=>({pendingCount:pending.length,pending}),
    semantic:()=>({resolvedTier:'c3'}),
    handoff:()=>({ws:scope.ws,wsBound:true,plan:'核对导航与编辑保护',waterLevel:{window:10000,tokens:6200,threshold:.8,ratio:.62}}),
    calendar:()=>({entries:[...entries]}),
    submitDraft:(_,kind,key,draft,body)=>{
      if (kind==='note' && body.expectedNotesPath==='notes.md') {
        notes['notes.md']+='\n'+body.content
      } else if (kind==='calendar' && body.operationId) {
        if (!entries.some(item=>item.id===body.operationId)) entries.push({...body,id:body.operationId})
      } else return {ok:false}
      return {ok:true,result:'已保存到本次预览'}
    },
    calendarChange:(_,body)=>{
      const i=entries.findIndex(item=>item.id===body.id)
      if(body.action==='restore') entries.push(body.item)
      else if(i<0) return {ok:false}
      else if(body.action==='remove') entries.splice(i,1)
      else entries[i]={...entries[i],done:body.action==='done'}
      return {ok:true}
    },
    recall:()=>({rows:[{observationId:'example',decision:'emit',lane:'explicit',ts:Math.floor(now.getTime()/1000),
      source:'js',memoryRefCount:2,reasonCodes:['explicit_request']}]}),
    review:()=>({queue:[...queue]}),
    feedback:(_,vote)=>{queue.push(vote);return {ok:true}},
    relationships:()=>({workspaces:spaces,graph:{links:[{from:scope.ws,to:spaces[1].path,label:'阅读布局'}]}}),
    skills:()=>({procedures:{pipeline:[{procedureId:'review',title:'发布前检查',stage:'validated',promotion:{decision:'ask'},requiresApproval:true}],
      active:[{procedureId:'weekly',title:'汇总项目周报',stage:'active',evidence:{seen:5,success:4}}]}}),
    storage:()=>({counts:{total:1,ok:1,stale:0,unrepairable:0},sources:[{sourceRef:'项目笔记',file:'notes.md',status:'ok'}]}),
    statistics:()=>({enabled:true,stats:{channels:{inject:{events:3},shadow:{events:7}}}}),
    views:{team:()=>h('p',null,'阅读小组 · 共享笔记 3 篇')}
  }
}
