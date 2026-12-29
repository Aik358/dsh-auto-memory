import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {buildFrontend} from './build-f-frontend.mjs'
import {preview} from './preview-f-frontend.mjs'
const {chromium}=createRequire(import.meta.url)('playwright-core')
const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
try {
  const page=await browser.newPage({viewport:{width:1440,height:820},offline:true,colorScheme:'light'})
  const errors=[]
  page.setDefaultTimeout(3500)
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
  page.on('request',r=>errors.push(r.url().slice(0,30)))
  page.on('console',m=>{if(m.type()==='error') errors.push(m.text().slice(0,100))})
  const files=buildFrontend()
  await page.setContent(preview(files))
  const click=sel=>page.locator(sel).first().click()
  const go=async id=>{
    await click('.am-rail [data-am-open=directory]')
    assert.equal(await page.locator('[data-destination]').count(),12)
    await click('[data-destination='+id+']')
    await page.locator('[data-page='+id+']').waitFor()
  }
  const pages={
    home:'.am-home-status',library:'.am-note-row',handoff:'.am-meter',recall:'.am-recall',
    skills:'[data-skill]',storage:'.i5-storage-table',mindmap:'[data-native-map-node]',calendar:'.i5-event-card',
    team:'.i5-native-team',stats:'.am-flow-list',settings:'.fp-index',tuning:'.fp-index'
  }
  for (const [id,target] of Object.entries(pages)){
    await go(id)
    await page.locator(target).first().waitFor()
    assert.equal(await page.locator('main [role=alert]').count(),0,id)
    assert(await page.locator('[data-native-workbench]').evaluate(n=>getComputedStyle(n).display==='grid' && n.clientHeight>700))
    if(id==='library'){
      await click('[data-note-append]')
      await page.fill('.i5-note-form textarea','离线追加成功')
      await click('.i5-note-form [type=submit]')
      await page.locator('.am-reader',{hasText:'离线追加成功'}).waitFor()
      await click('[data-note-menu]')
      await click('[data-note-tool=conflicts]')
      await page.getByText('阅读偏好',{exact:true}).waitFor()
    }
    if(id==='calendar'){
      await click('.i5-day-agenda button')
      await page.locator('.i5-calendar-form input[type=text]').first().fill('检查日程回读')
      await click('.i5-calendar-form [type=submit]')
      await page.locator('.i5-event-card',{hasText:'检查日程回读'}).waitFor()
    }
    if(id==='storage') {
      assert(await page.isDisabled('[data-flow-tab=import]'))
      assert(await page.isDisabled('[data-flow-tab=backup]'))
    }
    if(id==='mindmap'){
      await page.selectOption('.i5-native-map-scope select','__all')
      await page.locator('[data-native-map-node=workspace]').last().click()
      await page.locator('.i5-map-detail h2',{hasText:'设计规范'}).waitFor()
    }
    if(process.env.DEMO_DIR) await page.screenshot({path:process.env.DEMO_DIR+'/f-'+id+'.png'})
  }
  console.log('PASS 12 destinations, conflict list, unavailable pack tools and graph focus')
  await click('.am-fold')
  await page.locator('[data-nav=icons]').waitFor()
  await click('[data-am-more]')
  await click('.am-more [data-am-open=appearance]')
  assert.equal(await page.getAttribute('[data-choice=size-icons]','aria-pressed'),'true')
  await click('[data-choice=theme-dark]')
  await page.locator('[data-native-workbench][data-deep=true]').waitFor()
  await click('[data-choice=size-standard]')
  await click('.am-rail [data-am-open=edit]')
  assert(await page.isDisabled('.railHome'))
  await click('[data-preview=library]')
  assert(await page.isVisible('[data-save-nav]'))
  await click('[data-save-nav]')
  console.log('PASS fold, appearance state, theme and edit protection')

  await page.evaluate(()=>{
    const host=document.createElement('section')
    host.style.height='760px'
    document.body.prepend(host)
    let n=0,notify,reads=0,subs=0
    const source={
      scope:()=>({identity:'scope-'+n,sessionId:'s',ws:'w'+n}),
      current:s=>s.identity==='scope-'+n,
      subscribeScope(cb){notify=cb;subs++;return ()=>{subs--;notify=null}},
      catalog(scope){
        reads++
        const value={ws:scope.ws,rows:[{label:scope.ws,path:'test.md',kind:'notes'}]}
        if(!n)return new Promise(resolve=>{window.old=()=>resolve(value)})
        return value
      },
      file:scope=>({content:'正文 '+scope.ws})
    }
    const keys=[]
    const storage={getItem:key=>{keys.push(key);return null},setItem:key=>keys.push(key)}
    const mount=()=>AutoMemoryF.mount(host,{React,ReactDOM,source,tab:'logs',storage,storageId:'check'})
    const a=mount()
    let duplicate=false
    try{mount()}catch{duplicate=true}
    window.probe={host,a,mount,duplicate,keys,stats:()=>[reads,subs],switch(){n++;notify()}}
  })
  await page.waitForFunction(()=>window.old && probe.stats()[1]===1)
  await page.evaluate(()=>probe.switch())
  await page.locator('body>section .am-reader',{hasText:'正文 w1'}).waitFor()
  await page.evaluate(()=>window.old())
  await click('body>section .am-fold')
  await click('body>section .am-fold')
  assert(await page.evaluate(()=>probe.keys.length>=6 && probe.keys.every(k=>k.startsWith('auto-memory.f.check.'))))
  await click('body>section [data-am-open=directory]')
  assert(await page.isDisabled('body>section [data-destination=settings]'))
  assert(await page.isDisabled('body>section [data-destination=tuning]'))
  assert.equal(await page.locator('body>section [data-native-workbench]').getAttribute('data-deep'),'false')
  assert.equal(await page.locator('#app [data-native-workbench]').getAttribute('data-deep'),'true')
  assert.deepEqual(await page.evaluate(()=>{
    const {a,host,mount,stats,duplicate}=probe
    a.unmount();a.unmount()
    const result=[duplicate,host.children.length,stats()[1]]
    const b=mount();a.unmount();result.push(host.children.length);b.unmount()
    return result
  }),[true,0,0,1])
  assert.deepEqual(errors,[])
  console.log('PASS minimal adapter, stale scope, independent mounts, cleanup and offline execution')
} finally {await browser.close()}
