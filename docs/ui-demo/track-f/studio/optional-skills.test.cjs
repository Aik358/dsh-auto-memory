// Isolated contract experiment. No Cordis runtime or actual plugin is loaded.
// DSH snapshot shape is modelled here. The open action is a proposal.
const assert = require('node:assert/strict')
function connect({getCatalog,getManager,allowed,deadline=300}) {
 let current
 async function locate(scope,ref) {
  current?.abort()
  const ctl=current=new AbortController()
  const {signal}=ctl
  let timer
  try {
   if(!allowed(scope))return 'forbidden'
   const catalog=getCatalog(),manager=getManager()
   if(!catalog?.snapshot||manager?.version!==1||typeof manager.open!=='function')return 'unavailable'
   const task=async()=>{
    const view=await catalog.snapshot({...scope.lookup,signal})
    if(signal.aborted)return 'cancelled'
    if(!view.complete)return 'incomplete'
    const hits=view.skills.filter(x=>x.provider===ref.provider&&x.name===ref.name)
    if(hits.length!==1)return 'unresolved'
    if(manager!==getManager()||catalog!==getCatalog()||!allowed(scope))return 'unavailable'
    const result=await manager.open({workspace:scope.key,skill:{provider:ref.provider,name:ref.name}},signal)
    return signal.aborted?'cancelled':result==='opened'?'opened':'unavailable'
   }
   const stop=new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve(signal.reason==='timeout'?'timeout':'cancelled'),{once:true})
    timer=setTimeout(()=>ctl.abort('timeout'),deadline)
   })
   return await Promise.race([stop,task()])
  } catch {return 'unavailable'}
  finally {clearTimeout(timer);if(current===ctl)current=null}
 }
 return {locate,dispose:()=>current?.abort()}
}
async function test(){
 const ref={provider:'sample',name:'reading'},scope={key:'demo',lookup:{cwd:'fictional'}}
 const data={complete:true,skills:[{...ref,path:'private',description:'private'}]}
 const calls=[]
 let catalog,manager,canRead=true,reads=0
 const bridge=connect({getCatalog:()=>catalog,getManager:()=>manager,allowed:()=>canRead,deadline:30})
 const check=async expected=>assert.equal(await bridge.locate(scope,ref),expected)
 await check('unavailable')
 const normal=async()=>{reads++;return data}
 catalog={snapshot:normal}
 manager={version:2,open:async body=>{calls.push(body);return 'opened'}}
 await check('unavailable');canRead=false;manager.version=1;await check('forbidden')
 assert.equal(reads,0);canRead=true
 await check('opened');assert.deepEqual(calls,[{workspace:'demo',skill:ref}])
 catalog.snapshot=async()=>({...data,complete:false});await check('incomplete')
 catalog.snapshot=async()=>({...data,skills:[{...ref,provider:'foreign'}]});await check('unresolved')
 catalog.snapshot=async()=>({...data,skills:[ref,ref]});await check('unresolved')
 catalog.snapshot=async()=>{throw Error('offline')};await check('unavailable')
 let release
 catalog.snapshot=()=>new Promise(r=>{release=r})
 await check('timeout');release(data)
 const pending=bridge.locate(scope,ref);bridge.dispose();release(data)
 assert.equal(await pending,'cancelled')
 const stale=bridge.locate(scope,ref);manager=null;release(data)
 assert.equal(await stale,'unavailable');assert.equal(calls.length,1)
 console.log('PASS 11 simulated outcomes, 1 open, no automatic retries')
}
test().catch(e=>{console.error(e);process.exitCode=1})
