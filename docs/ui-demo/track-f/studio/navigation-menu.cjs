// Run from track-f against the same self-contained file that reviewers download.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const path=require('node:path')

;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
  const p=await browser.newPage({offline:true,viewport:{width:1536,height:900}})
  p.setDefaultTimeout(3500)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
  await p.goto(pathToFileURL('F-full.html').href)
  await p.click('#memory')
  const f=p.frame({name:'fresh'})
  const click=s=>f.locator(s+':visible').first().click()
  const act=a=>click('[data-a="'+a+'"]')
  const density=v=>click('[data-look=rail][value='+v+']')
  const dock=v=>click('[data-dock='+v+']')
  const fold=()=>click('#foldRail')
  const active=()=>f.getAttribute('#memoryRail [aria-current=page]','data-a')
  const order=()=>f.locator('#navigation button').evaluateAll(bs=>bs.map(b=>b.dataset.a))
  const width=()=>f.locator('#memoryRail').evaluate(rail=>rail.offsetWidth)
  const focused=()=>f.evaluate(()=>document.activeElement.dataset.a)
  const shot=async name=>{
   if(!process.env.DEMO_DIR)return
   await p.mouse.move(2,2)
   await p.screenshot({path:path.join(process.env.DEMO_DIR,'rail-'+name+'.png'),animations:'disabled'})
  }
  const hitTest=async()=>{
   const missed=await f.evaluate(()=>{
    const targets=document.querySelectorAll('#top button,#memoryRail button')
    return [...targets].filter(b=>{
     const r=b.getBoundingClientRect(),y=r.top+r.height/2
     if(!r.width||!r.height)return false
     return [r.left+3,r.left+r.width/2,r.right-3].some(x=>!b.contains(document.elementFromPoint(x,y)))
    }).map(b=>b.dataset.a||b.id)
   })
   assert.deepEqual(missed,[])
  }
  const checkPalette=async (cols,size)=>{
   const geo=await f.evaluate(()=>{
    const box=s=>document.querySelector(s).getBoundingClientRect()
    const buttons=[...document.querySelectorAll('#navigation button')]
    const rail=box('#memoryRail'),foot=box('.navPrefs'),nav=box('#navigation')
    return {
     size:buttons.length,cols:new Set(buttons.map(b=>b.offsetLeft)).size,
     names:buttons.every(b=>b.getAttribute('aria-label')&&b.querySelector('span').clientHeight>0),
     inside:rail.left>=0&&rail.right<=innerWidth&&rail.bottom<=innerHeight&&nav.bottom<=foot.top,
     row:box('.navPrefs button').top===box('.navPrefs button:last-child').top
    }
   })
   assert.deepEqual(geo,{cols,size,names:true,inside:true,row:true})
   await hitTest()
  }
  const outsideClose=async()=>{
   const rect=await f.locator('main').boundingBox()
   await f.locator('main').click({position:{x:rect.width-40,y:Math.min(140,rect.height-20)}})
   assert(!await f.isVisible('#memoryRail'))
  }
  const look=async()=>{await act('moreTools');await act('appearance')}
  await look();await density('standard');await dock('fixed')
  await f.press('#railWidth','End')
  await act('library');await f.fill('#filter','走查')
  await hitTest();await fold()
  assert.equal(await width(),58)
  assert.equal(await active(),'library')
  assert.equal(await f.getAttribute('body','data-rail'),'standard')
  assert.equal(await f.inputValue('#filter'),'走查')
  await hitTest();await fold()
  assert.equal(await width(),248)
  await look();await click('#railReset');await density('compact')
  await f.press('#railWidth','Home')
  await fold();await fold()
  assert.equal(await width(),138)
  assert(!await f.isVisible('#navigation .navHint'))
  await density('standard');await act('library');await act('clear')
  await shot('expanded');await fold();await shot('collapsed')
  await act('directory');await f.fill('#dirQuery','日志')
  assert.equal(await active(),'directory')
  await fold();await act('orderNav')
  assert.equal(await active(),'orderNav')
  await click('[data-item=library] [data-step="-1"]')
  await click('#commitOrder')
  assert.equal(await active(),'directory')
  assert.equal(await f.inputValue('#dirQuery'),'日志')
  const saved=await order()
  assert.equal(saved[0],'library')
  await click('#dirBack')
  assert.equal(await active(),'library')
  await look();await density('icons')
  assert.equal(await width(),58)
  await fold()
  assert.equal(await width(),190)
  assert.equal(await f.getAttribute('body','data-rail'),'icons')
  await fold()
  assert.equal(await width(),58)
  await dock('floating')
  await act('pathHome');await act('menu')
  await checkPalette(3,9)
  assert.deepEqual(await order(),saved)
  await shot('nine')
  await p.keyboard.press('Home')
  await p.keyboard.press('ArrowDown')
  assert.equal(await focused(),saved[3])
  await p.keyboard.press('ArrowRight')
  assert.equal(await focused(),saved[4])
  await p.keyboard.press('End')
  assert.equal(await focused(),saved.at(-1))
  await p.keyboard.press('Escape')
  assert.equal(await focused(),'menu')
  assert(!await f.isVisible('aside'))
  await p.click('#settings');await act('toggle:developer');await act('apply')
  await act('menu')
  await act('directory');await f.fill('#dirQuery','开发者工具')
  await act('route:developer')
  await look();await density('icons');await dock('floating')
  await act('pathHome');await act('menu');await act('developer');await act('menu')
  await checkPalette(4,10)
  await shot('ten')
  assert.equal(await f.getAttribute('#memoryRail nav button[aria-current=page]','title'),'开发者工作台 · 召回 · 投递 · 性能')
  await outsideClose()
  assert.equal(await active(),'developer')
  assert(!await f.isVisible('aside'))
  for(const w of [820,390,320]){
   await p.setViewportSize({width:w,height:760})
   await f.waitForSelector('body:not(.floating)')
   await act('menu');await checkPalette(4,10)
   if(w===390)await shot('phone')
   await act('directory');await f.fill('#dirQuery','日志')
   await act('menu');await act('orderNav');await click('#cancelOrder')
   assert.equal(await f.inputValue('#dirQuery'),'日志')
   await click('#dirBack')
  }
  assert.deepEqual(errors,[])
  console.log('PASS rail folding, widths, hit targets, active panel, order, 3/4 columns, keyboard and return paths')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
