const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),path=require('node:path')
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await browser.newPage({offline:true,viewport:{width:1536,height:900}})
 p.setDefaultTimeout(3500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto(require('url').pathToFileURL('F-full.html').href)
 let f=p.frame({name:'fresh'}),b=p.frame({name:'board'})
 const act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()
 const route=async id=>{await p.click('#list');await act('route:'+id)}
 let n=0
 const shot=async (name,frame=f)=>{
  await p.mouse.move(5,5);await p.waitForTimeout(125)
  const size=await frame.evaluate(()=>{const m=document.querySelector('main');return [document.documentElement.scrollWidth-innerWidth,m.scrollWidth-m.clientWidth]})
  if(size.some(x=>x>1))errors.push([name,size])
  if(frame===f){
   const result=await f.evaluate(()=>{
    const bar=document.querySelector('#memoryTask>.pagePath')||document.querySelector('main>header')
    if(!bar.offsetWidth)return null
    const r=bar.getBoundingClientRect(),top=document.querySelector('#top').getBoundingClientRect()
    return [Math.round(r.top),Math.round(r.bottom-top.bottom),bar.scrollWidth-bar.clientWidth,Math.max(0,r.right-document.querySelector('.moreTools').getBoundingClientRect().left)]
   })
   if(result?.some(x=>Math.abs(x)>1))errors.push([name,'bar',result])
  }
  await p.screenshot({path:path.join(process.env.DEMO_DIR,'review-'+String(n++).padStart(2,'0')+'-'+name+'.png'),animations:'disabled'})
 }
 for(let i=0;i<4;i++){await b.click('[data-do="view:'+i+'"]');await shot('board'+i,b)}
 await b.click('[data-do="view:0"]');await p.click('#scenario [value=decline]');await shot('decline',b)
 await p.click('#memory');f=p.frame({name:'fresh'});await shot('quality')
 assert.match(await f.innerText('.stateLine.warning'),/9 *\/ *42.*3 *\/ *40/)
 await act('reviewPending');await b.waitForSelector('#statement');assert(await p.isHidden('#inboxPanel'))
 await b.click('[data-do=memory]');await p.click('#scenario [value=normal]');await shot('home')
 assert.equal(await f.locator('.stateLine.warning').count(),0)
 await act('graph');await act('node:1');await act('mapUndo');await act('return')
 await f.waitForSelector('.overviewState')
 await act('continue');await act('actions');await act('graph');await act('return')
 assert.equal(await f.getAttribute('body','data-page'),'library')
 await act('pathHome')
 await p.click('#inboxToggle');await shot('inbox');await p.click('#inboxClose')
 await p.click('#list');await shot('directory');await f.click('#dirBack')
 for(const id of ['browse','append','reflect','conflict','summary','handoff','calendar','newEvent','team','pending','recall','backup','archive','index','stats','transfer','graph','appearance','orderNav','allSettings']){
  await route(id);await shot(id)
  if(id==='transfer'){await act('preview');await shot('import')}
  if(id==='graph'){await f.click('[data-layout=growth]');await shot('growth')}
  if(await f.isVisible('.taskBack')){await f.click('.taskBack');if(await f.isVisible('#dirBack'))await f.click('#dirBack')}
 }
 for(const k of await f.locator('[data-pref]').evaluateAll(els=>els.map(e=>e.dataset.pref))){
  await f.click('[data-pref='+k+']');await shot('pref-'+k)
  assert(await f.evaluate(()=>parseFloat(getComputedStyle(document.querySelector('main>header')).marginTop)<2),k)
  if(await f.isVisible('.nativeActions'))assert(await f.evaluate(()=>document.querySelector('.nativeActions').getBoundingClientRect().top>=document.querySelector('.nativeBody').getBoundingClientRect().bottom),k)
  await f.click('.prefBack')
 }
 await act('pathHome');await p.click('#settings');await shot('settings')
 assert(await f.evaluate(()=>{
  const r=document.querySelector('[data-a="toggle:developer"]').getBoundingClientRect()
  return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('[data-a="toggle:developer"]')!=null
 }))
 await act('toggle:developer')
 await f.click('.homePrompt [data-home=dev]');await act('apply');await shot('developer')
 for(const id of ['dev','devBudget','devRetention','devSkill','devHandoff','devSearch','devCadence','devJobs','devConnection','devSync']){await route(id);await shot(id)}
 for(const id of ['snapshot','external','activeSkills','daily','reviews','prefs','project']){await route(id);await shot(id)}
 await require('./set-dock.cjs')(f);await act('library');await shot('pinned')
 assert.deepEqual(errors,[])
 console.log('PASS desktop views',n)
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
