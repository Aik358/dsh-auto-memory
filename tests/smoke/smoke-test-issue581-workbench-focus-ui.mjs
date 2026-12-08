import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..')
const source=fs.readFileSync(path.join(ROOT,'lib/client.js'),'utf8')
function getChecker(src){const start=src.indexOf('function checkWorkbenchPre(fromTour, options)'),end=src.indexOf('  /** 弹窗关闭后',start);assert.ok(start>=0&&end>start,'checker source seam');return src.slice(start,end).trim()}
function fixture(api){const opened=[],dismissed=[];const checker=vm.runInNewContext('('+getChecker(source)+')',{API:{workbench:'/workbench'},apiPost:api,wbExistsPre:s=>!!(s&&s.ready),openDialog:d=>opened.push(d),dismissWorkbenchSetupPre:()=>dismissed.push('dismiss')});return {checker,opened,dismissed}}
async function firstConsent(sourceVariant=source){
  let setupCalls=0;const status={ready:false,reason:'no-state',state:{consentGranted:false}}
  const f=fixture((path,body)=>{if(body.action==='setup'){setupCalls++;return Promise.resolve({ready:false,reason:'setup-failed'})}return Promise.resolve(status)})
  f.checker=vm.runInNewContext('('+getChecker(sourceVariant)+')',{API:{workbench:'/workbench'},apiPost:(path,body)=>{if(body.action==='setup'){setupCalls++;return Promise.resolve({ready:false,reason:'setup-failed'})}return Promise.resolve(status)},wbExistsPre:s=>!!(s&&s.ready),openDialog:d=>f.opened.push(d),dismissWorkbenchSetupPre:()=>f.dismissed.push('dismiss')})
  await f.checker()
  assert.equal(f.opened.length,1,'first unresolved setup shows one explicit consent offer')
  assert.equal(setupCalls,0,'no persisted consent means check does not create')
  for(let i=0;i<4;i++) await f.checker(false,{silent:true})
  assert.equal(f.opened.length,1,'repeated focus checks do not reopen the offer')
  assert.equal(f.dismissed.length,0,'silent focus checks do not close the visible consent modal')
  assert.equal(setupCalls,0,'focus without consent never posts setup')
  await f.checker(false,{manual:true})
  assert.equal(f.opened.length,2,'settings manual check can still open the current reason and explicit action')
}
await firstConsent()

{let setupCalls=0,dismissCount=0;const status={ready:false,reason:'cwd-mismatch',state:{consentGranted:true}};const repairs=[{ready:false,reason:'permission-mismatch'},{ready:true,reason:'ok'}];const f=fixture((path,body)=>body.action==='setup'?(setupCalls++,Promise.resolve(repairs.shift())):Promise.resolve(status));
  await f.checker(false,{silent:true});assert.equal(setupCalls,1);assert.equal(f.dismissed.length,0,'failed self-repair leaves any visible diagnosis alone');
  await f.checker(false,{silent:true});assert.equal(setupCalls,2);assert.equal(f.dismissed.length,1,'only a successful verified repair dismisses the window');console.log('PASS persisted consent quiet repair: failure retained, ready success dismissed')}
{let setupCalls=0;const status={ready:false,reason:'host-conflict',state:{consentGranted:true}};const f=fixture((path,body)=>{if(body.action==='setup')setupCalls++;return Promise.resolve(status)});
  await f.checker(false,{silent:true});assert.equal(setupCalls,0,'live writer conflict is never auto-taken over');assert.equal(f.opened.length,0);assert.equal(f.dismissed.length,0);
  await f.checker(false,{manual:true});assert.equal(f.opened.length,1,'host conflict remains manually actionable');console.log('PASS host-conflict consent remains manual')}
{const f=fixture(()=>Promise.reject(new Error('transient status failure')));await f.checker(false,{silent:true});assert.equal(f.opened.length,0);assert.equal(f.dismissed.length,0,'read failure cannot close an existing offer');console.log('PASS silent status failure leaves consent UI untouched')}
const mutant=source.replace("else if (!silent) openDialog({ kind: 'workbenchSetup', phase: 'offer', fromTour: false, status: st || {} })","else if (silent) dismissWorkbenchSetupPre()\n      else openDialog({ kind: 'workbenchSetup', phase: 'offer', fromTour: false, status: st || {} })")
assert.notEqual(mutant,source,'focus UI mutation anchor hit exactly at source')
await assert.rejects(firstConsent(mutant),/silent focus checks do not close the visible consent modal/,'removing silent no-op protection is detected')
console.log('PASS #581 focus/modal mutation: silent dismissal regression is detected')
