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
 await p.click('#memory')
 f=p.frame({name:'fresh'})
 await p.click('#list')
 await f.fill('#dirQuery','日志')
 await act('route:daily')
 await act('directoryBack')
 assert.equal(await f.inputValue('#dirQuery'),'日志')
 assert.equal(await f.evaluate(()=>document.activeElement.dataset.a),'route:daily')
 await f.click('#dirBack')
 assert.equal(await f.getAttribute('body','data-page'),'home')
 await p.click('#list')
 await f.fill('#dirQuery','追加')
 await act('route:append')
 await f.click('.taskBack')
 assert.equal(await f.inputValue('#dirQuery'),'追加')
 await f.click('#dirBack')
 await p.setViewportSize({width:1366,height:768})
 await p.click('#list')
 const tile=f.locator('[data-a="route:allSettings"]')
 await tile.scrollIntoViewIfNeeded()
 const y=await f.evaluate(()=>document.querySelector('.dirResults').scrollTop)
 assert(y>0)
 await tile.click()
 await p.keyboard.press('Escape')
 await f.waitForSelector('#dirQuery')
 assert(Math.abs(y-await f.evaluate(()=>document.querySelector('.dirResults').scrollTop))<2)
 await f.click('#dirBack')
 await route('browse')
 await require('./set-dock.cjs')(f)
 await p.setViewportSize({width:1600,height:750})
 await f.waitForSelector('body[data-rail=compact]')
 await act('moreTools');await act('appearance')
 await f.click('[data-look=rail][value=standard]')
 await route('browse')
 for(const [width,height] of [[1600,750],[1536,900],[1366,768],[1280,720]]){
  await p.setViewportSize({width,height})
  await p.waitForTimeout(240)
  assert.equal(await f.getAttribute('body','data-rail'),'standard')
  const size=await f.evaluate(()=>{
   const rect=x=>document.querySelector(x).getBoundingClientRect()
   const bar=rect('main>header'),start=rect('#top'),shelf=rect('.shelf')
   return {width:innerWidth,height:innerHeight,gain:shelf.height-(innerHeight-164),gap:shelf.y-start.bottom,end:innerHeight-shelf.bottom,over:rect('[data-a=append]').right-rect('.moreTools').left,wrap:bar.bottom-start.bottom}
  })
  console.log(width,size)
  assert(Math.abs(size.gap)<2&&Math.abs(size.end)<2&&size.over<0&&size.wrap<=1)
  const reading=await f.evaluate(()=>{
   const get=s=>document.querySelector(s)
   return {catalog:get('.catalogPane').offsetWidth,article:get('.article').offsetWidth,
    overflow:['.shelf','.catalogPane','.article','.paperText','.kindBar','.items'].filter(s=>get(s).scrollWidth>get(s).clientWidth+1)}
  })
  console.log('reading',reading)
  assert.deepEqual(reading.overflow,[])
  assert(reading.article>reading.catalog)
  if(width===1600){
   const geometry=()=>f.evaluate(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect()
    const center=s=>rect(s).top+rect(s).height/2
    return {
     brand:rect('.brand').right-rect('aside').right,
     top:center('.queryBox')-center('.paperText h2'),
     meta:rect('.kindBar').bottom-rect('.paperText .entryMeta').bottom,
     source:rect('.matchInfo').top-rect('.paperText footer').top,
     nav:rect('.navPrefs').top-rect('.matchInfo').top,
     x:rect('.paperText h2').left,
     y:rect('.items').top,
     query:rect('.queryBox').left
    }
   })
   const start=await geometry()
   for(const k of ['brand','top','meta','source','nav'])assert(Math.abs(start[k])<1,k)
   await act('doc:3');await p.mouse.move(0,0)
   assert.equal(await f.innerText('.paperText h2'),'窄屏阅读走查')
   assert.equal(await f.evaluate(()=>document.activeElement.dataset.a),'doc:3')
   assert.deepEqual(await geometry(),start)
   assert.equal(await f.locator('.items [aria-pressed=true]').count(),1)
   assert(await f.isVisible('.catalogPane'))
   await p.screenshot({path:path.join(process.env.DEMO_DIR,'desktop-library-test.png'),animations:'disabled'})
   await f.fill('#filter','原始依据')
   assert.deepEqual(await geometry(),start)
   assert.equal(await f.evaluate(()=>document.activeElement.id),'filter')
   await f.fill('#filter','无结果000')
   assert(await f.isDisabled('[data-a=focus]'))
   await act('clear')
   await act('doc:0');await p.mouse.move(0,0)
   assert.equal(await f.locator('.paperText h3').count(),3)
   await p.screenshot({path:path.join(process.env.DEMO_DIR,'desktop-library-project.png'),animations:'disabled'})
   await f.locator('.items').evaluate(el=>el.scrollTop=el.scrollHeight)
   const scroll=()=>f.locator('.items').evaluate(el=>el.scrollTop)
   const offset=await scroll()
   await f.press('[data-a="doc:3"]','Enter')
   assert.equal(await scroll(),offset)
   assert.equal(await f.innerText('.paperText h2'),'窄屏阅读走查')
   await act('focus')
   assert(!await f.isVisible('.catalogPane'))
   await p.keyboard.press('Escape')
   assert(await f.isVisible('.catalogPane'))
   assert.equal(await scroll(),offset)
   assert.deepEqual(await geometry(),start)
   await act('doc:0')
  }
 }
 await act('append');await f.click('.taskBack');assert(await f.isVisible('#filter'))
 await f.fill('#filter','评审')
 await route('daily');await act('directoryBack');await f.click('#dirBack')
 assert.equal(await f.inputValue('#filter'),'评审')
 await act('pathHome');await act('continue')
 assert.equal(await f.locator('[data-a=directoryBack]').count(),0)
 await route('allSettings');await f.click('[data-pref=about]');await act('aboutStorage');await act('backAbout')
 assert(await f.isVisible('[data-section=about]'));await act('directoryBack');await f.click('#dirBack')
 await route('summary')
 for(let i=0;i<3;i++){
  const line=f.locator('.workspaceGrid details').nth(i)
  await line.locator('summary').click()
  await line.locator('button').click()
  await f.click('.readBack')
  assert(await line.locator('button').isVisible())
 }
 await f.click('.taskBack');await f.click('#dirBack')
 await route('append');await f.fill('#title','演示');await f.fill('#text','草稿');await f.click('#saveEntry')
 assert(await f.isVisible('.cancelWrite'));await f.click('.cancelWrite')
 assert.equal(await f.inputValue('#text'),'草稿')
 await f.click('#saveEntry');await f.fill('#text','新草稿');assert.equal(await f.locator('[data-verify-write]').count(),0)
 await f.click('.taskBack');await f.click('#dirBack')
 await p.click('#settings');await act('policy');await act('apply')
 await route('append');await f.click('#saveEntry');await f.waitForSelector('.article h2')
 assert.equal(await f.innerText('.article h2'),'演示')
 assert.deepEqual(errors,[])
 console.log('PASS directory context, pinned reading and task return')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
