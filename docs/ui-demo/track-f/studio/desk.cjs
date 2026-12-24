const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),path=require('path')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await b.newPage({offline:true,viewport:{width:1536,height:880}})
 p.setDefaultTimeout(2500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto(require('url').pathToFileURL('F-full.html').href)
 await p.click('#memory')
 const f=p.frame({name:'fresh'}),act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()
 await p.click('#settings');await act('toggle:developer');await act('apply')
 await act('menu');await act('pin')
 await act('developer')
 const shot=async k=>{await p.waitForTimeout(260);await p.screenshot({path:path.join(process.env.DEMO_DIR,k+'.png')})}
 const appearance=async()=>{await act('moreTools');await act('appearance')}
 const choose=async name=>{await appearance();await f.click('[data-look=desk][value="'+name+'"]');await f.click('.lookActions [data-a=developer]')}
 const edit=async()=>{await appearance();await f.click('#layoutEdit')}
 const tool=k=>f.click('[data-desk="'+k+'"]')
 assert.equal(await f.locator('[data-card]').count(),5);await p.mouse.move(1,1);await p.waitForTimeout(9200)
 await shot('desk-default')
 await act('directory');await act('route:dev');await f.fill('#fJsCooldown','11');await f.click('#savePrefs');await act('developer')
 for(const name of ['性能监控','深度调试','标准专业']){
  await choose(name)
  assert.equal(await f.locator('.deskGrid input').count(),0);await f.waitForSelector('[data-card=delivery]')
  if(name==='性能监控')await shot('desk-usage')
 }
 await appearance();await shot('appearance')
 await p.setViewportSize({width:390,height:750});await shot('appearance-phone')
 assert(await f.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
 await p.setViewportSize({width:1536,height:880});await p.waitForTimeout(300)
 assert.equal(await f.locator('#layoutEdit,select:visible').count(),0)
 await f.click('.lookActions [data-a=developer]')
 await p.click('#settings');await f.check('#layoutPack');await act('apply')
 await edit();await tool('hide:quality');await tool('add:latency');await tool('wide:delivery')
 await tool('up:latency')
 await f.dragAndDrop('[data-card=latency] header','[data-card=usage]')
 assert.equal(await f.locator('[data-card]').nth(2).getAttribute('data-card'),'latency')
 await shot('desk-edit')
 await tool('save')
 assert.equal(await f.locator('#fJsCooldown').count(),0)
 await act('directory');await f.fill('#dirQuery','冷却');await act('route:dev')
 assert.equal(await f.inputValue('#fJsCooldown'),'11')
 await choose('标准专业')
 await choose('我的布局')
 assert.equal(await f.locator('#fJsCooldown').count(),0)
 await edit();await tool('reset');await tool('save')
 for(const width of [390,800,1280,1536]){
  await p.setViewportSize({width,height:860})
  await p.waitForTimeout(300)
  assert(await f.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'overflow '+width)
 }
 await p.click('#inboxToggle');await shot('assistant')
 await p.click('[data-quick=today]');await f.waitForSelector('#pickDay')
 await p.click('#inboxToggle');await p.click('[data-quick=resume]')
 assert.match(await p.inputValue('.composer input'),/窄屏/)
 assert.deepEqual(errors,[])
 console.log('PASS presets, layout editing, hidden target, responsive, assistant')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
