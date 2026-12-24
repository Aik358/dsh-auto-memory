const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),path=require('path')
;(async()=>{
 const b=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await b.newPage({offline:true,viewport:{width:1536,height:880}})
 p.setDefaultTimeout(2500)
 const errors=[]
 p.on('pageerror',e=>(errors.push(e.message),console.log(e.message)))
 await p.goto(require('url').pathToFileURL('F-full.html').href)
 await p.click('#memory')
 const f=p.frame({name:'fresh'}),act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()

 const shot=async k=>{await p.waitForTimeout(300);await p.screenshot({path:path.join(process.env.DEMO_DIR,k+'.png')})}

 await p.click('#list');await act('route:allSettings')
 await f.click('[data-pref=engine]');const child=f
 await child.waitForSelector('.nativeBody')
 for(const width of [390,1280,1536]){
 await p.setViewportSize({width,height:850})
 for(const k of ['engine','window','capacity','skills','policy','handoff','auto','store','look','team','about','journal','schedule','sources']){
  await f.click('.prefBack');await f.click('[data-pref='+k+']')
  await p.waitForTimeout(125)
  assert.equal(await child.locator('.nativeBody').getAttribute('data-section'),k)
  assert(await child.evaluate(()=>document.querySelector('main').scrollWidth<=document.querySelector('main').clientWidth+1),k+' overflow '+width)
  assert.equal(await child.locator('[data-config-key=jsDecideCooldownRounds]:visible').count(),0)
 }
 }
 await f.click('.prefBack');await f.click('[data-pref=engine]')
 const cooldown='[data-id=fActivationDeliveryCooldown] input',minutes='[data-id=fActivationDeliveryCooldownMinutes] input[type=number]'
 assert(await f.isDisabled(minutes))
 await f.click(cooldown)
 assert.equal(await f.inputValue(minutes),'3')
 await f.fill(minutes,'5')
 await f.click(cooldown);await f.click(cooldown)
 assert.equal(await f.inputValue(minutes),'5')
 await f.click('#discardPrefs');await f.click(cooldown)
 assert.equal(await f.inputValue(minutes),'3')
 await f.fill(minutes,'4');await f.click('#savePrefs')
 await f.click(cooldown);await f.click('#savePrefs')
 assert.equal(await f.evaluate(()=>demoConfig.config.activationDeliveryCooldownMinutes),null)
 await f.click(cooldown)
 assert.equal(await f.inputValue(minutes),'4')
 await f.click('[data-id=semMode] [data-value=lexical]')
 assert.equal(await f.evaluate(()=>demoConfig.config.semanticEngineMode),'lexical')
 await f.click('.msg button')
 assert.equal(await f.evaluate(()=>demoConfig.config.semanticEngineMode),'auto')
 assert.equal(await f.inputValue(minutes),'4')
 await f.click('#discardPrefs')
 assert(await f.isDisabled(minutes))
 await f.click('[data-id=fEmitMode] [data-value=shadow]')
 assert.equal(await f.evaluate(()=>demoConfig.emit),'shadow')
 await f.click('.msg button')
 assert.equal(await f.evaluate(()=>demoConfig.emit),'canary-explicit')
 await f.click('[data-id=fAssocEngine] input')
 assert(await f.isDisabled('[data-id=fEmitMode] button[data-value=shadow]'))
 await f.click('#discardPrefs');assert(await f.isEnabled('[data-id=fEmitMode] button[data-value=shadow]'))
 await f.click('.prefBack');await f.click('[data-pref=window]')
 const toggle='[data-pref-key="prompt:calendar"]'
 assert.equal(await f.locator('#row-fWaterMode').count(),0)
 await f.uncheck(toggle);await f.click('#savePrefs')
 await f.click('.prefBack');await f.click('[data-pref=policy]')
 const scope=id=>f.innerText('[data-scope='+id+'] b')
 assert.equal(await scope('calendar'),'内容已关闭')
 assert.equal(await f.locator('[data-pref-key$=":calendar"]').count(),0)
 for(const k of ['human_slim','run_full','run_slim','human_full']){
  await f.click('[data-id=policyPreset] [data-value='+k+']')
  assert.equal(await scope('calendar'),'内容已关闭')
  assert(await f.isDisabled('#savePrefs'))
 }
 await shot('semantic-policy')
 await f.click('.scopeHead [data-pref=window]');await f.check(toggle)
 await f.click('.prefBack');assert.equal(await scope('calendar'),'允许')
 await f.click('#discardPrefs');assert.equal(await scope('calendar'),'内容已关闭')
 await f.click('.scopeHead [data-pref=window]');await f.uncheck('[data-id=fInject] input')
 await f.click('.prefBack');assert.equal(await scope('calendar'),'记忆使用已关')
 assert.equal(await f.locator('.prefChecks input:enabled').count(),0)
 await f.click('#discardPrefs')
 await f.click('.prefBack');await f.click('[data-pref=handoff]')
 const mode=f.locator('#row-fWaterMode')
 assert.equal(await mode.count(),1)
 await mode.locator('..').locator('summary').click()
 const amount='#row-fWaterThreshold input[type=number]'
 assert(await f.isDisabled(amount))
 await mode.locator('[data-value=fixed]').click()
 assert(await f.isEnabled(amount))
 await mode.locator('[data-value=auto]').click()
 assert(await f.isDisabled(amount))
 await f.uncheck('[data-id=fHandoff] input')
 await f.click('.prefBack');await f.click('[data-pref=policy]')
 assert.equal(await scope('plan'),'交接已关闭');assert.equal(await scope('handoff'),'交接已关闭')
 await f.click('.scopeHead [data-pref=handoff]');await f.click('#discardPrefs')
 await f.click('.prefBack');assert.equal(await scope('plan'),'允许')
 await f.click('.prefBack');await f.click('[data-pref=window]')
 await f.fill('[data-id=fDays] input[type=number]','4')
 await f.click('#savePrefs');await f.click('.prefBack');await f.click('[data-pref=window]')
 assert.equal(await f.inputValue('[data-id=fDays] input[type=number]'),'4')
 await act('moreTools');await act('appearance')
 for(const key of ['cyber','dark','light']){
  await f.click('[data-look=theme][value='+key+']')
  assert.equal(await f.locator('html').evaluate(el=>el.classList.contains('cyber')?'cyber':el.classList.contains('dark')?'dark':'light'),key)
 }
 await f.click('[data-art=on]');await f.click('[data-visible=graph]');await act('pathHome')
 assert(await f.isVisible('.resumeRow .art'));assert.equal(await f.locator('.mapMini').count(),0)
 await p.click('#settings');await act('toggle:developer');await act('apply')
 const fields=require('../release-data.cjs')(path.resolve('../../../../npm3410-extracted/package')).fields
 const missing=await f.evaluate(ids=>{
  const problems=[]
  for(const id of ids){
   document.querySelector('nav [data-a=directory], [data-a=directory]').click()
   const q=document.getElementById('dirQuery')
   q.value=id;q.dispatchEvent(new Event('input',{bubbles:true}))
   const result=document.querySelector('[data-a="route:field_'+id+'"]')
   if(!result){problems.push(id+' search');document.getElementById('dirBack').click();continue}
   result.click()
   const field=document.getElementById('row-'+id)||document.getElementById(id)
   if(!field||!field.getClientRects().length)problems.push(id+' hidden')
   if(document.querySelector('iframe,select'))problems.push(id+' nested UI')
  }
  return problems
 },Object.keys(fields))
 assert.deepEqual(missing,[])
 console.log('PASS search and destination visibility for '+Object.keys(fields).length+' mapped fields')
 assert.deepEqual(errors,[])
 console.log('PASS 14 preference sections at 3 widths')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
