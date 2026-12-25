// Keep the release UI's skin choice and settings private to its demo frame.
const store=new Map()
Object.defineProperty(window,'localStorage',{value:{
 getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,String(value)),
 removeItem:key=>store.delete(key),clear:()=>store.clear()
}})
window.__ModuleLoader__={load:({factory})=>window.am=factory(n=>n==='react'?React:ReactDOM)}
const reg=new Map(),reqs=window.reqs=[]
const events=FBoard.events.map((e,i)=>{
 const at=Date.UTC(2026,11,21-i,6), points=e.points.map((p,j)=>({at:at+j*60000,goal:e.goal,state:e.progress,dead:e.block,next:e.next,sourceRef:p.source||'',text:p.text}))
 return {id:e.id,name:e.title,kind:'ledger',status:e.status,createdAt:at,updatedAt:at,startMs:at,endMs:at+60000,members:points.map(p=>p.sourceRef),summary:e.progress,sections:{goal:e.goal,doing:e.progress,deadend:e.block,next:e.next},checkpointCount:points.length,checkpoints:points,checkpointQuad:points}
})
const content=d=>'# '+d[0]+'\n\n'+d.slice(5).map(([a,b])=>'## '+a+'\n'+b).join('\n\n')
const files=Object.fromEntries(samples.map(d=>['demo/'+d[4].split('/').pop(),content(d)]))
const cfg={locale:'zh',settingsEntryInDsSettings:true,settingsEntryInPluginsPage:true}
const state={userFile:'demo/MEMORY.md',notesPath:'demo/PROJECT.md',ws:'星河笔记',workspace:'星河笔记'}
const row=(i,date)=>({name:samples[i][4].split('/').pop(),date,size:content(samples[i]).length*3})
const list={projectDir:'demo',userSize:478,notesSize:612,logs:[row(3,'2026-12-18'),row(4,'2026-12-17')],reflections:[row(5,'2026-12-16')]}
const handoff={enabled:true,plan:'完成阅读布局，验证窄屏返回与来源显示。',files:[],waterLevel:{window:100000,ratio:.62,tokens:62000,used:62000,modelKnown:true}}
window.fetch=async(input,opt={})=>{
 const u=new URL(input,'https://demo.invalid'), k=u.pathname.split('/').pop(),q=Object.fromEntries(u.searchParams)
 const body=opt.body?JSON.parse(opt.body):{}
 reqs.push(k)
 const debug={host:{indexPath:'demo/',pid:0,version:'3.4.10',startTime:Date.now()},autoConsolidate:{stats:{count:0},pendingQueue:0},subagents:{available:false,providers:[]},toolRegistrationConflicts:[],duplicateHeadings:0,logs:[],memoryFiles:{user:{exists:true,size:478},notes:{exists:true,size:612},log:{exists:true,size:300}}}
 const workspaces=['星河笔记','设计规范','资料归档'].map((name,i)=>({name,path:'/demo/'+name,logCount:5-i,topics:['阅读布局','导航偏好','项目评审'].map(title=>({title,summary:'验证窄屏返回与来源显示。'}))}))
 const result={debug,workspaces:{workspaces,items:workspaces},state,list,config:cfg,'handoff-state':handoff,'event-list':{events,total:events.length},'event-detail':{event:events.find(e=>e.id===q.id)},'event-unarchived':{unarchived:0},file:{content:files[q.path?.replace('reflections/','')]||''}}
 if(k==='config'&&opt.body)Object.assign(cfg,body.config||body)
 if(k==='note')files[state.notesPath]+='\n'+(body.text||body.content||'')
 return Response.json({ok:true,...(result[k]||{items:[],rows:[],files:[],results:[],workspaces:[],skills:[],events:[]})})
}
function startDemo(){
 am.apply({on(){return ()=>{}},effect(f){f()},locale:{getLocale:()=>({active:'zh'})},slots:{inject:(k,f)=>f(),register(d,fn){const key=d.name+'|'+d.id;reg.set(key,{d,fn});return ()=>reg.delete(key)}}})
 const kind=window.name
 const item=[...reg.values()].find(x=>kind==='advanced'?x.d.name==='settings.section':x.d.id===(kind==='oldBoard'?'auto-memory-pre-kanban':'auto-memory-pre-panel'))
 ReactDOM.createRoot(document.getElementById('mount')).render(React.createElement(item.fn,{zh:true,sessionId:'demo',close:()=>parent.backDemo()}))
}
