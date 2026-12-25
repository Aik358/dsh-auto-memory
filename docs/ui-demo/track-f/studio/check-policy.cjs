// Run against public fixture defaults, never the user's profile.
const assert=require('node:assert/strict')
const path=require('node:path')
const release=path.resolve(__dirname,'../../../../../npm3410-extracted/package')
const data=require('../release-data.cjs')(release)
const {legacyToPolicy,resolvePolicy}=require(path.join(release,'lib/injection/policy-v2.js'))
const {scenarios,links,needsHandoff}=require('./policy-preview.cjs')(release,data)
assert.deepEqual(Object.keys(links).sort(),['calendar','externalMemory','handoff','plan','rules','workspaceMap'])
const fields=Object.values(links)
let n=0
for(let bits=0;bits<2**fields.length;bits++){
 const promptSectionToggles=Object.fromEntries(fields.map((key,i)=>[key,!!(bits&(1<<i))]))
 for(const handoffEnabled of [true,false])for(const injectEnabled of [true,false]){
  const overrides=legacyToPolicy({...data.config,deliveryPolicy:null,handoffEnabled,injectEnabled,promptSectionToggles})
  for(const [tier,defaults] of Object.entries(scenarios)){
   const {policy}=resolvePolicy({tier,overrides})
   for(const [id,key] of Object.entries(links)){
    const enabled=injectEnabled&&promptSectionToggles[key]&&(handoffEnabled||!needsHandoff.includes(id))&&defaults[id]
    assert.equal(enabled,policy.enabled&&policy.modules[id].enabled,[bits,tier,id,injectEnabled,handoffEnabled].join(' '))
    n++
   }
  }
 }
}
console.log('PASS '+n+' content decisions against the 3.4.10 compatibility resolver')
