// Local offline regression. Supply the self-contained F preview or use the fixture harness.
const {chromium}=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const fixture=require('./iter5-preference-fixture.cjs')

async function run(){
  const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
  try {
    const page=await browser.newPage({viewport:{width:1440,height:820},offline:true})
    page.setDefaultTimeout(3500)
    const errors=[]
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
    page.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url().slice(0,40))})
    const click=s=>page.locator(s).first().click()
    const shot=async name=>{
      if(process.env.DEMO_DIR) await page.screenshot({path:path.join(process.env.DEMO_DIR,name+'.png')})
    }
    const menu=async id=>{await click('[data-am-more]');await click('.am-more [data-am-open='+id+']')}
    const task=id=>click('[data-pref='+id+']')
    const pick=(id,v)=>click('[data-id='+id+'] [data-value="'+v+'"]')
    const toggle=id=>click('[data-id='+id+'] [role=switch]')
    const number=id=>page.locator('[data-id='+id+'] input[type=number]')
    const button=text=>page.getByRole('button',{name:text,exact:true})
    const save=async()=>{await button('保存修改').click();await button('保存修改').waitFor({state:'hidden'})}
    const back=()=>click('.fp-back')
    const directory=()=>click('.am-rail [data-am-open=directory]')
    const ready=()=>page.locator('.fp-index').waitFor()
    const sections={settings:14,tuning:10}
    const filename=process.argv[2]
    const catalog=fs.readFileSync(path.join(__dirname,'../skins/iter5/preference-catalog.js'),'utf8')
    const ids=Object.keys(require('node:vm').runInNewContext(catalog+';iter5Preferences.fieldIndex'))
    async function load(){
      if(filename) return page.goto(require('node:url').pathToFileURL(filename).href)
      await page.setContent('<style>body{margin:0}</style><div id="root" style="height:100vh"></div>')
      for(const name of ['react','react-dom']) await page.addScriptTag({path:path.join(path.dirname(require.resolve(name+'/package.json')),'umd',name+'.production.min.js')})
      await page.evaluate(()=>{window.__ModuleLoader__={load(def){def.factory(n=>n==='react'?React:ReactDOM)}}})
      const src=fixture.addPreferences(fs.readFileSync(path.join(__dirname,'../lib/client.js'),'utf8'))
      await page.addScriptTag({content:src.replace('    return module.exports',[
        "    currentWs=()=> 'sample';currentSessionIdClient=()=> 'local';",
        "    apiGet=async()=>({});apiPost=async()=>{throw Error('Unexpected legacy settings write')};",
        "    window.mountPrefs=()=>{ensureStyle();damSkinEnsureCss();ReactDOM.createRoot(document.getElementById('root')).render(h(Iter5Surface,{kind:'page'},h(MemoryPageView)))}",
        "    window.fixtureOps=iter5Ops",
        "    return module.exports"].join('\n'))})
      await page.evaluate(()=>window.mountPrefs())
    }
    await load()
    for(const [route,total] of Object.entries(sections)){
      await menu(route);await ready();await shot('v12-'+route)
      const ids=await page.locator('.fp-index [data-pref]').evaluateAll(nodes=>nodes.map(el=>el.dataset.pref))
      assert.equal(ids.length,total)
      for(const id of ids){
        await task(id)
        await page.locator('[data-section='+id+']').waitFor()
        assert.equal(await page.locator('main select,main iframe').count(),0)
        assert(await page.locator('.fp-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1),id+' overflow')
        if(['engine','dev','policy'].includes(id)) await shot('v12-'+id)
        await back()
      }
    }
    console.log('PASS 14 daily and 10 developer tasks')
    await menu('settings');await task('schedule')
    const times=page.locator('[data-id=fAutoSum] input')
    await times.pressSequentially('08:30,16:45')
    assert.equal(await times.inputValue(),'08:30,16:45')
    await save()
    await back();await task('schedule')
    assert.equal(await times.inputValue(),'08:30,16:45')
    await back();await task('engine')
    for (const id of ['fInboxGate','fAssocEngine']){
      await toggle(id)
      assert(await page.isDisabled('[data-id=fEmitMode] button'))
      assert.match(await page.innerText('.fp-outcome'),/暂停提供/)
      await toggle(id)
    }
    await toggle('fActivationDeliveryCooldown')
    const minutes=number('fActivationDeliveryCooldownMinutes')
    assert.equal(await minutes.inputValue(),'3')
    await minutes.fill('5');await toggle('fActivationDeliveryCooldown');await toggle('fActivationDeliveryCooldown')
    assert.equal(await minutes.inputValue(),'5')
    await pick('semMode','lexical');await button('撤销').click()
    assert.equal(await page.getAttribute('[data-value=auto]','aria-pressed'),'true')
    await pick('fEmitMode','shadow');await button('撤销').click()
    assert.equal(await minutes.inputValue(),'5')
    await task('dev')
    await pick('fCandScheme','dense')
    assert.equal(await number('fCandN').inputValue(),'6')
    assert(await number('fCandN').isDisabled())
    await pick('fCandScheme','custom');await number('fCandN').fill('9')
    assert(await button('保存修改').isDisabled())
    await number('fCandN').fill('7');await number('fJsExcerpt').fill('55')
    await pick('fCandScheme','balanced');await pick('fCandScheme','custom')
    assert.match(await page.innerText('.fp-outcome'),/385/)
    await back()
    assert.equal(await minutes.inputValue(),'5')
    let dialogs=0
    page.once('dialog',d=>{dialogs++;d.dismiss()})
    await directory()
    assert.equal(dialogs,1)
    await save()
    await menu('tuning');await task('dev')
    assert.equal(await number('fCandN').inputValue(),'7')
    await button('恢复本页默认').click()
    assert.equal(await number('fCandN').inputValue(),'3')
    await button('放弃待保存项').click()
    assert.equal(await number('fCandN').inputValue(),'7')
    await menu('settings');await task('engine')
    assert.equal(await minutes.inputValue(),'5')
    await back();await task('window')
    await click('[data-pref-key="prompt:calendar"]')
    await task('policy')
    for(const v of ['human_full','human_slim','run_full','run_slim']){
      await pick('policyPreset',v)
      assert.equal(await page.innerText('[data-scope=calendar] b'),'内容已关闭')
    }
    await button('放弃待保存项').click()
    await pick('policyPreset','human_full')
    assert.equal(await page.innerText('[data-scope=calendar] b'),'允许')
    await directory()
    await page.fill('.am-directory input','候选条数')
    await click('[data-pref-hit=dev]')
    await page.locator('[data-id=fCandN]:focus').waitFor()
    await page.locator('.am-path button').last().click()
    assert.equal(await page.inputValue('.am-directory input'),'候选条数')
    console.log('PASS gates, undo, presets, validation, draft, save, restore, policy and return')
    if(filename) {
      for(const id of ids) {
        await page.fill('.am-directory input',id)
        await page.locator('[data-pref-hit]').click()
        await page.locator('[data-id='+id+']:focus').waitFor()
        await page.locator('.am-path button').last().click()
      }
      console.log('PASS exact search and focus for '+ids.length+' fields')
      await page.reload();await menu('tuning');await task('dev')
      assert.equal(await number('fCandN').inputValue(),'3')
    } else {
      await menu('settings');await task('engine')
      await page.evaluate(()=>{window.fixtureOps.savePreferences=async()=>({ok:false})})
      await toggle('fInboxGate');await button('保存修改').click()
      await page.locator('.fp [role=alert]').waitFor()
      assert(await button('保存修改').isEnabled())
    }
    assert.deepEqual(errors,[])
    console.log('PASS offline',filename?'preview reset':'failed receipt preserves draft')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
