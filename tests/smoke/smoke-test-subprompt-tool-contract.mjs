#!/usr/bin/env node
// CR-10 meta guard: audit real registered schemas against prompt tool calls and prove a fake field is caught.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'root-cure-subprompt-'))
const home=path.join(root,'home')
await fs.mkdir(home,{recursive:true})
const envKeys=['DSH_HOME','HOME','USERPROFILE','TEMP','TMP','TMPDIR']
const previous=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]))
for(const key of envKeys)process.env[key]=home
const oldTimeout=globalThis.setTimeout,oldInterval=globalThis.setInterval,oldFetch=globalThis.fetch
let passed=0
const ok=(value,label)=>{assert.ok(value,label);passed++;console.log('PASS '+label)}
function callEnd(text,open){let depth=1;for(let i=open+1;i<text.length;i++){const c=text[i];if(c==='\\'){i++;continue}if(c==='\"'||c==="'"||c==='`'){const q=c;for(i++;i<text.length;i++){if(text[i]==='\\'){i++;continue}if(text[i]===q)break}continue}if(c==='(')depth++;else if(c===')'&&--depth===0)return i}return -1}
function splitArgs(text){const out=[];let start=0,p=0,b=0,s=0;for(let i=0;i<text.length;i++){const c=text[i];if(c==='\"'||c==="'"||c==='`'){const q=c;for(i++;i<text.length;i++){if(text[i]==='\\'){i++;continue}if(text[i]===q)break}continue}if(c==='(')p++;else if(c===')')p--;else if(c==='{')b++;else if(c==='}')b--;else if(c==='[')s++;else if(c===']')s--;else if(c===','&&p===0&&b===0&&s===0){out.push(text.slice(start,i).trim());start=i+1}}out.push(text.slice(start).trim());return out}
function stripComments(text){return String(text).replace(/(^|\n)[ \t]*\/\/[^\n]*/g,'$1').replace(/\/\*[\s\S]*?\*\//g,'')}
function parseLiteral(value){const v=String(value||'').trim();const q=v[0];if((q==='\"'||q==="'")&&v.at(-1)===q)return v.slice(1,-1);if(/^[A-Za-z][A-Za-z0-9_-]*$/.test(v))return v;return null}
function scanCalls(text,contracts,sourceName){const violations=[];const re=/\b(memory_[a-z][a-z0-9_]*)\s*\(/g;for(const m of text.matchAll(re)){const open=text.indexOf('(',m.index),end=callEnd(text,open);if(end<0)continue;const contract=contracts.get(m[1]);if(!contract){violations.push({kind:'unknown-tool',tool:m[1],source:sourceName});continue}for(const raw of splitArgs(text.slice(open+1,end))){if(!raw||raw==='...')continue;const named=raw.match(/^([A-Za-z_$][\w$]*)\s*(=|:)\s*([\s\S]*)$/);if(named){const key=named[1];if(!contract.properties.has(key)){violations.push({kind:'unknown-parameter',tool:m[1],parameter:key,source:sourceName,call:text.slice(m.index,end+1)});continue}const val=parseLiteral(named[3]);const allowed=contract.enums.get(key);if(val&&allowed&&!allowed.includes(val))violations.push({kind:'illegal-enum',tool:m[1],parameter:key,value:val,allowed,source:sourceName});continue}const bare=raw.trim().match(/^([A-Za-z_$][\w$]*)$/);if(bare&&contract.properties.has(bare[1]))continue;if(bare&&['create','append','set','close','rename','list','resolve','approve','reject','proposals','activate','write','update'].includes(bare[1]))violations.push({kind:'bare-action',tool:m[1],value:bare[1],source:sourceName,call:text.slice(m.index,end+1)})}}return violations}
try{
  const {apply}=await import('../lib/state-engine.mjs')
  const registered=[]
  globalThis.setTimeout=globalThis.setInterval=()=>({unref(){},ref(){}})
  globalThis.fetch=async()=>({ok:false,status:503,json:async()=>({})})
  apply({get:()=>undefined,on:()=>()=>{},systemPrompt:{context:()=>()=>{},section:()=>()=>{}},tools:{register:t=>{registered.push(t);return()=>{}}},webServer:{register:()=>()=>{}},effect:()=>{}},{})
  assert.equal(registered.length,22)
  const contracts=new Map(registered.map(tool=>{const props=tool.parameters?.properties||{};return[tool.name,{properties:new Set(Object.keys(props)),enums:new Map(Object.entries(props).filter(([,v])=>Array.isArray(v.enum)).map(([k,v])=>[k,v.enum]))}]}))
  const need=(name,field,values)=>{const c=contracts.get(name);assert.ok(c,'missing tool '+name);assert.ok(c.properties.has(field),name+' missing schema field '+field);if(values)assert.deepEqual(c.enums.get(field),values,name+'.'+field+' enum')}
  need('memory_event','action',['create','set','append','close','rename']);need('memory_event','constraints');need('memory_event','idemTag')
  need('memory_recall','scope',['memory','all','events','inbox','handoff','archive','sessions']);need('memory_recall','workspaceScope',['current','all']);need('memory_recall','match',['quote'])
  need('memory_note','fromEvents');need('memory_note','expectedCardRevision');need('memory_note','maintenanceTopic');need('memory_note','idemKey');need('memory_note','sourceRef');need('memory_note','constraint')
  need('memory_read','kind',['overview','log','reflection','user','notes','calendar','plan','archive','summary'])
  need('memory_rules','op',['list','add','update','remove','proposals','approve','reject']);need('memory_rules','target',['user_rule','user_preference','project_note'])
  need('memory_procedure','action',['write','activate','update']);need('memory_procedure','riskLevel',['low','medium','high'])
  need('memory_conflict','action',['list','resolve']);need('memory_conflict','choice',['left','right'])
  for(const [name,prop] of [['calendar_add','quadrant'],['memory_log','kind']])assert.ok(contracts.get(name)?.enums.get(prop)?.length,name+'.'+prop+' enum exists')
  ok(true,'CR10-META-01 real registered schema contains 22 tools and critical parameter/action enums')
  const expectedLabels=['auto-memory-fold','auto-memory-smart-kw','auto-memory-smart-ans','auto-memory-ws-map','auto-memory-consolidate','auto-memory-consolidate-json-repair','auto-memory-consolidate-logs','auto-memory-distill','auto-memory-summarize','auto-memory-greet','auto-memory-upgrade','auto-memory-event-attr','auto-memory-subagent-probe']
  const lib=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..','lib')
  const files=['index.js','migration-prompt.js','upgrade/state-and-baseline.js','upgrade/job.js','upgrade-source-coverage.js','event-attribution/contract.js','consolidate-event-input.js','memory-prompt-policy.js','subagent-prompt-guard.js']
  const sources=[];for(const rel of files)sources.push({name:rel,text:await fs.readFile(path.join(lib,rel),'utf8')})
  const joined=sources.map(x=>x.text).join('\n')
  for(const label of expectedLabels)assert.ok(joined.includes(label),'missing internal label '+label)
  const gated=['greet','fold','summarize','consolidate','consolidate-logs','distill']
  const gateMatch=sources[0].text.match(/const WB_GATED_JOBS = \[(.*?)\]/s);assert.ok(gateMatch)
  for(const job of gated)assert.ok(gateMatch[1].includes("'"+job+"'"),'missing gated job '+job)
  assert.equal(gated.includes('upgrade'),false,'auto-memory-upgrade is not WB_GATED_JOBS and follows the upgrade job state gate')
  assert.ok(sources[0].text.includes('withSubagentGuardPre'),'all subagent prompts receive the shared guard')
  assert.ok(sources.at(-1).text.includes('允许并鼓励**用 memory_*'),'shared guard permits memory tools')
  const promptViolations=sources.flatMap(s=>scanCalls(stripComments(s.text),contracts,s.name))
  assert.deepEqual(promptViolations,[],'internal tool examples must reference real names, schema properties, and enum members: '+JSON.stringify(promptViolations))
  ok(true,'CR10-META-02 internal builder/tool references match registered schema; labels and WB gates are enumerated')
  const mutant=[...sources];mutant[0]={...mutant[0],text:mutant[0].text+'\nExample: memory_event(action=append,fakePromptField="x")'}
  const mutantHits=scanCalls(mutant[0].text,contracts,'mutant prompt')
  assert.ok(mutantHits.some(x=>x.kind==='unknown-parameter'&&x.parameter==='fakePromptField'),'fake prompt parameter must be rejected')
  ok(true,'CR10-META-03 isolated fake prompt field mutation is detected')
  console.log('[subprompt-tool-contract] ALL '+passed+' PASSED')
}finally{globalThis.setTimeout=oldTimeout;globalThis.setInterval=oldInterval;globalThis.fetch=oldFetch;for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v}await fs.rm(root,{recursive:true,force:true})}
