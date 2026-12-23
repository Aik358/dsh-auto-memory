const integrated=['controls','module'].includes(window.name)
const offline=integrated?parent.demoConfig:{config:{...releaseDemo.config},emit:'canary-explicit'}
const cfg=offline.config??={...releaseDemo.config}
function mockSettings(k,body,opt){
 const now=Date.now(),today=new Date(now-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10)
 const entries=offline.calendar??=[{id:'review',date:today,title:'核对笔记来源',time:'14:00',done:false}]
 if(k==='calendar'&&opt.body){
  const index=entries.findIndex(x=>x.id===body.id)
  if(body.action==='add')entries.push({...body,id:String(now),done:false})
  else if(body.action==='restore'&&body.item)entries.push(body.item)
  else if(index>=0&&body.action==='remove')entries.splice(index,1)
  else if(index>=0)entries[index].done=body.action==='done'
 }
 if(k==='recall-stats'&&opt.method==='POST')offline.reset=true
 const skills=offline.skills??=[{procedureId:'notes',title:'来源核验',stage:'active',evidence:{success:3,sessions:2}},{procedureId:'read',title:'阅读回顾',stage:'candidate',evidence:{success:1,sessions:1}}]
 if(k==='memory-hub'&&opt.body){
  const id=body.procedureId,skill=skills.find(x=>x.procedureId===id)
  if(skill){
   if(body.action==='pin')skill.pinned=!skill.pinned
   else if(body.action==='deprecate')skills.splice(skills.indexOf(skill),1)
   else skill.stage='active'
  }
 }
 if(k==='config'&&opt.body)Object.assign(cfg,body.config||body)
 if(k==='semantic-emit')offline.emit=body.mode
 return {
  calendar:{entries},
  'team-state':{enabled:!!cfg.teamEnabled,configured:false,outbox:{size:0},sync:{},pull:{}},
  'team-attribution':{attribution:{items:[{key:'项目约定',memberName:'林澄',op:'追加',at:now}]}},
  'team-conflicts':{conflicts:[]},'team-sync-debug':{pending:[]},
  'shadow-recent':{rows:['emit','prefetch','suppress'].map((decision,i)=>({observationId:'demo'+i,decision,ts:Math.floor(now/1000)-60*i,lane:'explicit',anchors:[],reasonCodes:['示例判定']}))},
  'memory-hub':{procedures:{pipeline:skills,active:skills.filter(s=>s.stage==='active')},results:[{ok:true}]},
  'recall-stats':{enabled:true,stats:{since:now-3600000,channelIds:['model','inject','shadow'],channels:offline.reset?{}:{model:{events:3,hits:2,distinct:2,zeroHit:1},inject:{events:2,hits:2,distinct:1},shadow:{events:3,hits:1,distinct:1,zeroHit:2}}}},
  config:{config:cfg,promptSections:releaseDemo.promptSections,promptSectionMust:releaseDemo.promptSectionMust,
   deliveryPolicy:cfg.deliveryPolicy||releaseDemo.deliveryPolicy,deliveryPolicyCapabilities:releaseDemo.deliveryPolicyCapabilities},
  'semantic-status':{activationEmitMode:offline.emit,resolvedTier:'c2',ready:true,mode:cfg.semanticEngineMode||'auto'},
  'semantic-emit':{mode:offline.emit}
 }
}
// Never navigate away from the offline walkthrough for external resources.
document.addEventListener('click',e=>{
 if(e.target.closest('a[href^="http"]')){e.preventDefault();window.alert('离线演示不打开外部链接。')}
},true)
