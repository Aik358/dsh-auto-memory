const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),path=require('path')
const dest=process.env.DEMO_DIR
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await browser.newPage({offline:true,viewport:{width:1280,height:610}})
 const errors=[]
 p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)})
 p.setDefaultTimeout(3000)
 for(const before of [true,false]){
 await p.goto(require('url').pathToFileURL(before?path.join(dest,'before.html'):'F-full.html').href)
 if(before)await p.selectOption('#scenario','decline');else await p.click('#scenario [value=decline]')
 await p.click('#memory')
 const f=p.frame({name:'fresh'}),act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()
 if(before){await act('menu');await act('pin')}else await require('./set-dock.cjs')(f)
 for(const [w,h,key] of (before?[[1280,610,'before']]:[[1280,610,'after'],[1600,950,'wide'],[1366,768,'laptop'],[1160,600,'medium'],[580,670,'narrow'],[390,750,'phone'],[1280,610,'pinned']])){
 await p.setViewportSize({width:w,height:h});await p.mouse.move(2,2);await p.waitForTimeout(130)
 const data=await f.evaluate(()=>{
 const rect=k=>document.querySelector(k).getBoundingClientRect(),nav=document.querySelector('nav')
 return {inner:[innerWidth,innerHeight],rail:rect('aside').width,navScroll:nav.scrollHeight-nav.clientHeight,resume:rect('.resumeRow').bottom,pack:rect('.packRow').bottom,overflow:document.querySelector('main').scrollWidth-document.querySelector('main').clientWidth}
 })
 console.log(key,data)
 await p.screenshot({path:path.join(dest,key+'.png')})
 if(!before){assert(data.overflow<=1);if(key==='after')assert(data.resume<=data.inner[1]&&data.navScroll<2)}
 }
 if(!before){
 const shot=async key=>{await p.waitForTimeout(310);await p.screenshot({path:path.join(dest,key+'.png')})}
 for(const mode of ['fixed','floating']){
 if(mode==='floating'){await require('./set-dock.cjs')(f,'floating');await act('menu');await shot('drawer')}
 assert.equal(await f.locator('aside input,aside .navModes').count(),0)
 const tops=await f.locator('.navPrefs button').evaluateAll(bs=>bs.map(b=>b.getBoundingClientRect().top))
 assert.equal(tops.length,2);assert.equal(tops[0],tops[1])
 await act('orderNav');await f.click('.taskBack')
 if(!await f.isVisible('.navPrefs'))await act('menu')
 await act('directory');await f.fill('#dirQuery','日志');await act('route:daily')
 await act('pathHome')
 }
 for(const key of ['calendar','skills','recall','team','storage']){
 await f.click('.packRow [data-a='+key+']');await shot('path-'+key)
 if(key==='calendar'){
  await act('newEvent');await shot('detail');await f.click('.taskBack')
  await act('newEvent');await f.click('#memoryTask [data-a=pathHome]')
 }else await act('pathHome')
 assert.equal(await f.locator('body').getAttribute('data-page'),'home')
 }
 await p.click('#settings');await act('toggle:developer');await act('apply')
 await p.click('#list');await f.locator('.dirResults section').last().scrollIntoViewIfNeeded();await shot('dev-group');await f.fill('#dirQuery','冷却');await act('route:dev');await f.waitForSelector('.devFields')
 await shot('developer')
 const slider=f.locator('.devRow input[type=range]:enabled').first()
 await slider.press('ArrowRight')
 assert.equal(await slider.inputValue(),await slider.locator('..').locator('input[type=number]').inputValue())
 await p.setViewportSize({width:390,height:750});await shot('developer-phone')
 }
 }
 assert.deepEqual(errors,[])
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
