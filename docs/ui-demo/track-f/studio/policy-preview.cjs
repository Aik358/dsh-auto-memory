// Build-time adapter for the 3.4.10 compatibility path only. No saved policy.
const path=require('node:path')
module.exports=function policyPreview(release,{config,promptSections,deliveryPolicyCapabilities}){
 const {legacyToPolicy,resolvePolicy}=require(path.resolve(release,'lib/injection/policy-v2.js'))
 const compile=patch=>{
  const overrides=legacyToPolicy({...config,deliveryPolicy:null,...patch})
  return Object.fromEntries(Object.keys(deliveryPolicyCapabilities.presets).map(tier=>{
   const {policy}=resolvePolicy({tier,overrides})
   return [tier,Object.fromEntries(Object.entries(policy.modules).map(([key,m])=>[key,!!m.enabled]))]
  }))
 }
 const seed={handoffEnabled:true,injectEnabled:true,promptSectionToggles:{}}
 const scenarios=compile(seed)
 const affected=patch=>{
  const changed=compile({...seed,...patch})
  return Object.keys(scenarios.human_full).filter(id=>Object.keys(scenarios).some(k=>scenarios[k][id]&&!changed[k][id]))
 }
 const links={}
 for(const key of promptSections){
  for(const id of affected({promptSectionToggles:{[key]:false}})){
   if(links[id])throw Error('Ambiguous section source for '+id)
   links[id]=key
  }
 }
 return {scenarios,links,needsHandoff:affected({handoffEnabled:false})}
}
