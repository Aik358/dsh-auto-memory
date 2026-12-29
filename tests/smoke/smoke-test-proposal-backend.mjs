#!/usr/bin/env node
// CR-10 proposal backend: run the production rules routes and cross-workspace writer against isolated files.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { submitProposalPre, listProposalsPre } from '../../lib/proposal-queue.js'
import { eventStorePre } from '../../lib/event-store.js'
import { buildProposalQueueGrowthNoticePre } from '../../lib/proposal-notice.js'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-cure-proposal-'))
const home = path.join(root, 'home')
const temp = path.join(root, 'tmp')
const prev = Object.fromEntries(['DSH_HOME','HOME','USERPROFILE','TEMP','TMP','TMPDIR'].map(k => [k, process.env[k]]))
for (const dir of [home,temp]) await fs.mkdir(dir,{recursive:true})
process.env.DSH_HOME=home; process.env.HOME=home; process.env.USERPROFILE=home
process.env.TEMP=temp; process.env.TMP=temp; process.env.TMPDIR=temp
let timer = globalThis.setTimeout, interval = globalThis.setInterval, fetch = globalThis.fetch
try {
  const { apply, API, getTestEngine } = await import('../lib/state-engine.mjs')
  await fs.writeFile(path.join(home,'dsh-auto-memory.json'),JSON.stringify({memoryRoot:path.join(home,'memory','workspaces'),userMemoryDir:path.join(home,'memory'),teamEnabled:false,globalBriefEnabled:false,externalSources:{}}))
  const routes=[], tools=[]
  const noop=()=>{}
  const oldTimeout=globalThis.setTimeout, oldInterval=globalThis.setInterval, oldFetch=globalThis.fetch
  try {
    globalThis.setTimeout=globalThis.setInterval=()=>({unref(){},ref(){}})
    globalThis.fetch=async()=>({ok:false,status:503,json:async()=>({})})
    apply({get:()=>undefined,on:()=>noop,systemPrompt:{context:()=>noop,section:()=>noop},tools:{register:t=>{tools.push(t);return noop}},webServer:{register:r=>{routes.push(r);return noop}},effect:()=>noop},{})
  } finally {globalThis.setTimeout=oldTimeout;globalThis.setInterval=oldInterval;globalThis.fetch=oldFetch}
  const engine=getTestEngine()
  assert.ok(engine)
  assert.equal(tools.length,22,'22 tools stay registered')
  assert.equal(routes.length,89,'89 routes stay registered')
  const wsA=path.join(root,'project-A'), wsB=path.join(root,'project-B')
  await fs.mkdir(wsA,{recursive:true}); await fs.mkdir(wsB,{recursive:true})
  const projectA=engine.projectDirOf(wsA), projectB=engine.projectDirOf(wsB)
  await fs.mkdir(projectA,{recursive:true}); await fs.mkdir(projectB,{recursive:true})
  const notesA=path.join(projectA,'MEMORY.md'), notesB=path.join(projectB,'MEMORY.md')
  await fs.writeFile(notesA,'# Project A\n'); await fs.writeFile(notesB,'# Project B\n')
  engine.state.ws=wsB; engine.state.notesPath=notesB; engine.state.notesText='workspace B active cache sentinel'
  const cacheBefore=engine.state.notesText
  const paths=await engine.resolvePaths(undefined)
  const queuePath=path.join(paths.userDir,'proposals','pending-proposals.json')
  const routeFor=key=>{const r=routes.find(x=>x.path===API[key]);assert.ok(r,'missing '+key);return r}
  const call=async(key,{method='GET',query='',body=null}={})=>{
    const req=Readable.from(body===null?[]:[Buffer.from(JSON.stringify(body))])
    Object.assign(req,{method,url:API[key]+query,socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1',origin:'http://127.0.0.1'}})
    let status=0,raw='',payload=null
    await routeFor(key).handler(req,{writeHead:s=>{status=s},end:text=>{raw=String(text||'');try{payload=JSON.parse(raw)}catch{payload=raw}},setHeader:noop})
    return {status,raw,payload}
  }
  const legacy=await call('rules-list')
  assert.equal(legacy.status,200); assert.deepEqual(Object.keys(legacy.payload).sort(),['injectedCount','items','path','preview','projectCount','retiredCount','revision'].sort())
  assert.equal(Object.hasOwn(legacy.payload,'view'),false,'no-view response stays on legacy shape')
  const baseA=await fs.readFile(notesA,'utf8'),baseB=await fs.readFile(notesB,'utf8')
  const source=await submitProposalPre({queuePath,target:'project_note',text:'approved source workspace A note',reason:'test',originCwd:wsA,originNotesPath:notesA,originLabel:'project-A'})
  const routeApproved=await call('rules-apply',{method:'POST',body:{op:'approve-proposal',proposalId:source.proposalId}})
  assert.equal(routeApproved.status,200);assert.equal(routeApproved.payload.ok,true);assert.equal(routeApproved.payload.result,'approve-proposal ok');assert.equal(routeApproved.payload.status,'approved')
  for(const key of ['proposalId','targetPath','warning','proposal','remainingPendingCount'])assert.ok(Object.hasOwn(routeApproved.payload,key),'approve response missing '+key)
  assert.equal(routeApproved.payload.targetPath,notesA)
  assert.match(await fs.readFile(notesA,'utf8'),/approved source workspace A note/)
  assert.equal(await fs.readFile(notesB,'utf8'),baseB,'workspace B remains unchanged')
  assert.equal(engine.state.notesText,cacheBefore,'workspace B engine.state.notesText remains unchanged')
  const notesAAfterApprove=await fs.readFile(notesA,'utf8')
  console.log('PASS route approve writes to proposal source project; other project file remains unchanged')
  const unknown=await submitProposalPre({queuePath,target:'project_note',text:'must reject unknown origin',reason:'test'})
  const unknownRoute=await call('rules-apply',{method:'POST',body:{op:'approve-proposal',proposalId:unknown.proposalId}})
  assert.equal(unknownRoute.status,400);assert.equal(unknownRoute.payload.ok,false);assert.equal(unknownRoute.payload.error,'origin-workspace-unknown');assert.equal(typeof unknownRoute.payload.message,'string')
  assert.equal(await fs.readFile(notesA,'utf8'),notesAAfterApprove);assert.equal(await fs.readFile(notesB,'utf8'),baseB)
  console.log('PASS unknown-origin project_note is rejected without writing either project')
  const noticeResponse=await call('notices')
  assert.equal(noticeResponse.status,200)
  const proposalNotice=noticeResponse.payload.notices.find(x=>String(x.id||'').startsWith('proposal-queue-growth-'))
  assert.ok(proposalNotice);assert.equal(proposalNotice.level,'info');assert.match(proposalNotice.message,/1 条待审批提案/)
  const noticeAgain=await call('notices')
  assert.equal(noticeAgain.payload.notices.some(x=>String(x.id||'').startsWith('proposal-queue-growth-')),false,'same count is not re-announced')
  console.log('PASS existing /notices endpoint carries one dismissible proposal reminder and suppresses repeats')
  const eventPath=path.join(projectA,'handoff','event-store.json')
  await fs.mkdir(path.dirname(eventPath),{recursive:true})
  const sourceEvent=await eventStorePre.create(eventPath,{name:'Source A historical event'})
  const backref=await submitProposalPre({queuePath,target:'project_note',text:'note resolved from unique event id',reason:'legacy event-only source',sourceEventId:sourceEvent.id})
  const backrefResponse=await call('rules-apply',{method:'POST',body:{op:'approve-proposal',proposalId:backref.proposalId}})
  assert.equal(backrefResponse.status,200);assert.equal(backrefResponse.payload.targetPath,notesA)
  assert.match(await fs.readFile(notesA,'utf8'),/note resolved from unique event id/)
  console.log('PASS legacy sourceEventId uniquely resolves the original project note target')
  const legacyProposal=await submitProposalPre({queuePath,target:'user_rule',text:'legacy candidate only',reason:'迁移自 PENDING-USER-MEMORY.md（2026-12-20）'})
  const freshProposal=await submitProposalPre({queuePath,target:'user_rule',text:'fresh candidate must remain',reason:'新候选'})
  const missingConfirm=await call('rules-apply',{method:'POST',body:{op:'reject-proposals-batch',legacyMigrationOnly:true}})
  assert.equal(missingConfirm.status,400);assert.equal(missingConfirm.payload.error,'confirm-required')
  const batch=await call('rules-apply',{method:'POST',body:{op:'reject-proposals-batch',legacyMigrationOnly:true,confirmText:'REJECT_LEGACY',target:'user_rule'}})
  assert.equal(batch.status,200);assert.equal(batch.payload.result,'reject-proposals-batch ok');assert.equal(batch.payload.rejectedCount,1);assert.equal(batch.payload.failedCount,0)
  assert.equal(listProposalsPre(queuePath,{status:'rejected'}).find(x=>x.proposalId===legacyProposal.proposalId)?.status,'rejected')
  assert.equal(listProposalsPre(queuePath,{status:'pending'}).some(x=>x.proposalId===freshProposal.proposalId),true,'batch leaves new proposal pending')
  const rejected=await call('rules-apply',{method:'POST',body:{op:'reject-proposal',proposalId:freshProposal.proposalId,reason:'human rejected'}})
  assert.equal(rejected.status,200);assert.equal(rejected.payload.status,'rejected');assert.ok(rejected.payload.proposal);assert.ok(Number.isFinite(rejected.payload.remainingPendingCount))
  const listed=await call('rules-list',{query:'?view=proposals&status=all&limit=200'})
  assert.equal(listed.status,200);assert.equal(listed.payload.ok,true);assert.equal(listed.payload.view,'proposals');assert.ok(Number.isFinite(listed.payload.total));assert.ok(Number.isFinite(listed.payload.pendingCount))
  for(const key of ['countsByTarget','countsByOrigin','items'])assert.ok(Object.hasOwn(listed.payload,key))
  assert.ok(listed.payload.items.some(x=>x.proposalId===legacyProposal.proposalId&&x.isLegacyMigration===true))
  const wrongStatus=await call('rules-list',{query:'?view=proposals&status=bad'})
  assert.equal(wrongStatus.status,400);assert.equal(wrongStatus.payload.ok,false);assert.equal(typeof wrongStatus.payload.message,'string')
  const wrongOp=await call('rules-apply',{method:'POST',body:{op:'bad'}})
  assert.equal(wrongOp.status,400);assert.equal(wrongOp.payload.ok,false);assert.equal(wrongOp.payload.error,'invalid-op');assert.equal(typeof wrongOp.payload.message,'string')
  console.log('PASS list/approve/reject/batch response contract and legacy-only confirmation guard')
  const noticePath=path.join(root,'notice','proposal-notice-state.json'),day=24*60*60*1000,now=Date.now()
  const firstNotice=await buildProposalQueueGrowthNoticePre({statePath:noticePath,pendingCount:3,now})
  assert.ok(firstNotice);assert.equal(firstNotice.level,'info');assert.match(firstNotice.message,/3 条待审批提案/)
  assert.equal(await buildProposalQueueGrowthNoticePre({statePath:noticePath,pendingCount:3,now:now+day/2}),null,'same count stays quiet')
  assert.equal(await buildProposalQueueGrowthNoticePre({statePath:noticePath,pendingCount:4,now:now+day/2}),null,'growth is throttled before 24h')
  const nextNotice=await buildProposalQueueGrowthNoticePre({statePath:noticePath,pendingCount:4,now:now+day+1})
  assert.ok(nextNotice);assert.notEqual(nextNotice.id,firstNotice.id)
  assert.equal(await buildProposalQueueGrowthNoticePre({statePath:noticePath,pendingCount:4,now:now+2*day}),null)
  console.log('PASS notice is persisted, nonurgent, count-growth based, and throttled for 24h')
  console.log('smoke-test-proposal-backend: PASS')
} finally {
  globalThis.setTimeout=timer;globalThis.setInterval=interval;globalThis.fetch=fetch
  for(const [key,value] of Object.entries(prev)){if(value===undefined)delete process.env[key];else process.env[key]=value}
  await fs.rm(root,{recursive:true,force:true})
}
