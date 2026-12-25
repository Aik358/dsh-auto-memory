// Generate a public, in-memory example from the release constants, never from a user's config.
const fs=require('node:fs'),path=require('node:path')
module.exports=function releaseData(dir){
 const read=f=>fs.readFileSync(path.join(dir,f),'utf8').replace(/\r\n/g,'\n')
 if(JSON.parse(read('package.json')).version!=='3.4.10')throw Error('Expected 3.4.10')
 const source=read('lib/index.js')
 const defaults=source.split('const DEFAULT_CONFIG = {')[1].split('\n}')[0]
 const config={}
 for(const [,key,value] of defaults.matchAll(/^  (\w+): (true|false|null|-?[\d.]+|'[^'\n]*'|\[\]|\{\}|[A-Z_]+)\s*,/gm)){
  const v=/^[A-Z]/.test(value)?source.match(new RegExp('const '+value+" = (['\\w.]+)"))?.[1]:value
  if(v&&/^(true|false|null|-?[\d.]+|'[^']*'|\[\]|\{\})$/.test(v))config[key]=v.startsWith("'")?v.slice(1,-1):JSON.parse(v)
 }
 Object.assign(config,{locale:'zh',memoryRoot:'/demo/workspaces',userMemoryDir:'/demo/preferences',associativeMemoryEnabled:true})
 const {PRESETS,MODULE_REGISTRY,SECTION_KEYS,legacyToPolicy}=require(path.resolve(dir,'lib/injection/policy-v2.js'))
 const fields={}
 const client=read('lib/client.js')
 const part=client.slice(client.lastIndexOf('function Iter5Settings(props)'),client.lastIndexOf('function Iter5Storage(props)'))
 let section
 for (const line of part.split('\n')){
  section=line.match(/section\('(\w+)', sectionLabels/)?.[1]||section
  const id=line.match(/field\(t\('(\w+)'\)/)?.[1]
  if(!id)continue
  const key=line.match(/\bset\('(\w+)'/)?.[1]||line.match(/cfg\.(\w+)/)?.[1]||({fEmitMode:'activationEmitMode',semMode:'semanticEngineMode',fPromptSections:'promptSectionToggles',fPromptCustom:'promptLayers'})[id]
  const label=client.match(new RegExp('^        '+id+": \\['([^']+)'",'m'))?.[1]
  const original=client.match(new RegExp('\\b'+id+": '([^']+)'"))?.[1]
  if(key&&!fields[id])fields[id]={key,section,label:label||original||key,original}
 }
 for(const [,key] of client.split('function renderTeamSettings(ctx)')[1].split('] \n')[0].slice(0,1500).matchAll(/\['(team\w+)', '/g)){
  const label=client.match(new RegExp('\\b'+key+": '([^']+)'"))?.[1]||key
  fields[key]={key,section:'team',label}
 }
 for(const [id,f] of Object.entries(fields)){
  const row=part.split("field(t('"+id+"')")[1]?.split('\n')[0]||''
  for(const attr of ['min','max','step']){
   const n=row.match(new RegExp('\\b'+attr+': ([0-9.]+)'))?.[1]
   if(n)f[attr]=Number(n)
  }
  const translation=client.split('        '+id+": ['")[1]?.split('\n')[0]
  const hint=translation?.split("', '")[2]
  if(hint&&hint.length<115&&!hint.includes('<'))f.hint=hint
 }
 fields.fExclude={key:'injectExcludeSources',section:'window',label:'排除来源',hint:'每行一个记忆 ID 或分类。不会删除原文件。'}
 if(!fields.fAssocEngine||!config.injectBudgetChars)throw Error('Release settings not found')
 return {fields,config,promptSections:SECTION_KEYS,promptSectionMust:['plan-update-request','water-advisory'],
 deliveryPolicy:legacyToPolicy(config),deliveryPolicyCapabilities:{schemaVersion:2,presets:PRESETS,modules:MODULE_REGISTRY,previewPartial:true}}
}
