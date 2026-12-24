// Optional, slower pass over all combinations of rail density, docking and window size.
const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await browser.newPage({offline:true,viewport:{width:1536,height:900}})
 p.setDefaultTimeout(3000)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
 await p.goto(require('url').pathToFileURL('F-full.html').href)
 await p.click('#memory')
 const f=p.frame({name:'fresh'}),act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()
 const clickSide=async a=>{
  if(await f.isVisible('#top [data-a=menu]'))await act('menu')
  await f.locator('aside .navPrefs [data-a="'+a+'"]').click()
 }
 const sizes=[[1536,900],[1366,768],[1280,610],[820,720],[390,760]]
 let count=0
 for(const mode of ['standard','compact','icons'])for(const dock of ['floating','auto','fixed']){
  await p.setViewportSize({width:1536,height:900})
  await act('moreTools');await act('appearance')
  await f.click('[data-look=rail][value='+mode+']')
  await f.click('[data-dock='+dock+']')
  await act('pathHome')
  for(const [width,height] of sizes){
   await p.setViewportSize({width,height})
   await f.waitForFunction(([density,mode])=>{
    const fixed=innerWidth>980&&(mode==='fixed'||mode==='auto'&&innerWidth>=1120)
    return document.body.dataset.rail===density&&document.body.classList.contains('overlay')===!fixed
     &&!!document.querySelector('#top [data-a=menu]')===!fixed
   },[mode,dock])
   await clickSide('directory');await f.fill('#dirQuery','项目')
   await clickSide('orderNav')
   assert.equal(await f.locator('#directoryPage').count(),0)
   await f.click('#commitOrder')
   assert.equal(await f.inputValue('#dirQuery'),'项目')
   await clickSide('orderNav')
   await f.click('#cancelOrder')
   assert.equal(await f.inputValue('#dirQuery'),'项目')
   await f.click('#dirBack')
   count++
  }
 }
 assert.equal(count,45)
 assert.deepEqual(errors,[])
 console.log('PASS save and cancel from the directory in',count,'navigation layouts')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
