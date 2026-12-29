const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
const html=require('fs').readFileSync(process.argv[2]||'F-focus.html','utf8')
;(async()=>{
 const b=await chromium.launch(process.env.DSH_BROWSER ? {executablePath:process.env.DSH_BROWSER} : {})
 try{
 const p=await b.newPage({offline:true,viewport:{width:1296,height:610}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,170))})
 p.setDefaultTimeout(3200)
 assert(!/[A-Z]:[\\/]+Users[\\/]|\/(?:home|Users)\/[a-z0-9._-]+\/|sk-[A-Za-z0-9_-]{24,}|ghp_[a-zA-Z0-9]{30,}/i.test(html),'private marker')
 const remote=[]
 p.on('request',r=>{if(/^https?:/.test(r.url()))remote.push(r.url())})
 await p.goto(require('node:url').pathToFileURL(process.argv[2]||'F-focus.html').href);assert(await p.isHidden('#chatView'))
 const click=id=>p.click('#'+id),f=k=>p.frame({name:k})
 const fresh=f('fresh'), act=a=>fresh.locator('[data-a="'+a+'"]:visible').first().click()
 async function size(w,h){
 await p.setViewportSize({width:w,height:h})
 const box=await p.locator('#fresh').boundingBox()
 assert.equal(box.height+box.y,h)
 assert.equal(box.width+box.x,w)
 console.log('viewport',w,h,box)
 }
 await size(1603,949)
 const shot=async n=>{await p.waitForTimeout(320);await p.screenshot({path:'focus-'+n+'.png'})}
 p.on('pageerror',e=>console.log(e.message))
 await shot('home')
 await act('graph');await act('plus');await act('node:1')
 const pos=()=>fresh.locator('.graph').evaluate(g=>[g.scrollLeft,g.scrollTop])
 const before=await pos()
 await act('doc:3');await fresh.waitForSelector('.solo');await shot('read');await act('back')
 assert.deepEqual(await pos(),before)
 await act('return')
 await click('settings');await act('toggle:team');await act('dev')
 const slider=fresh.locator('.tuneField input[type=range]').first()
 await slider.press('ArrowRight')
 assert.equal(await slider.inputValue(),'1')
 await shot('dev')
 await act('devBack');await act('apply');await click('settings');await act('dev')
 assert.equal(await slider.inputValue(),'1')
  await size(390,740)
 const num=fresh.locator('.tuneField input[type=number]').last()
 await num.fill('32');await num.press('Enter')
 assert.equal(await fresh.locator('.tuneField input[type=range]').last().inputValue(),'32')
 assert(await fresh.locator('.tuneField').first().evaluate(el=>el.clientHeight>115 && el.scrollWidth<=el.clientWidth+1))
 await shot('dev-small')
 await act('resetMeters');await act('devBack');await act('close')
 await size(390,740);await shot('small')
 await act('continue');await act('back');await act('actions');await act('reflect');await act('keepReflection')
 assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);console.log('PASS')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})


