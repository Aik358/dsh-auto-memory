// Optional offline runtime check. Resolve React 18 UMD and playwright-core from the test environment.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const missing = []
for (const name of ['react', 'react-dom', 'playwright-core']) {
  try { require.resolve(name + '/package.json') }
  catch (_) { missing.push(name) }
}
const browserPath = process.env.DSH_BROWSER && path.resolve(process.env.DSH_BROWSER)
if (!browserPath || !fs.existsSync(browserPath) || !fs.statSync(browserPath).isFile()) missing.push('DSH_BROWSER (path to a Chromium-based browser executable)')
if (missing.length) {
  console.error('Test environment prerequisite missing: ' + missing.join(', ') + '. See docs/architecture/f-frontend-test-environment.md.')
  process.exit(2)
}
for (const name of ['react', 'react-dom']) {
  const version = require(require.resolve(name + '/package.json')).version
  if (!/^18\./.test(version)) {
    console.error('Test environment prerequisite mismatch: ' + name + ' must be React 18, found ' + version + '.')
    process.exit(2)
  }
}
const {chromium} = require('playwright-core')
const umd = name => path.join(path.dirname(require.resolve(name+'/package.json')), 'umd', name+'.production.min.js')
const source = fs.readFileSync(path.join(__dirname,'../lib/client.js'),'utf8').replace('    return module.exports',`
    window.amCheck = {Iter5Page, Iter5Surface, Iter5Dialog, Iter5WorkspaceGraph, ITER5_CSS}
    Object.assign(amCheck,{ensureStyle,MemoryPanel,SidebarButton,controller,
      MemoryPageView,style:iter5SetStyle,
      prepare(){
        ensureStyle()
        damSkinEnsureCss()
        currentSessionIdClient=()=> 'fixture-id'
        const base=apiGet
        apiGet=async (url,params)=>{
          if(url===API.eventList){
            if(window.noEvents)throw Error('unavailable')
            window.eventQuery=params
            return {events:[{name:'核对日程'}]}
          }
          if(url===API.calendar)return {entries:[{date:iter5Date(new Date()),time:'09:00',title:'评审会'}]}
          if(url===API.handoffState)return {...await base(url,params),ws:window.fixtureWorkspace}
          return base(url,params)
        }
      }
    })
    window.readCalls = []
    window.feedbackWrites = []
    window.taskWrites = []
    window.calendarWrites = []
    window.fixtureWorkspace = 'fixture/星河笔记'
    currentWs = function(){return window.fixtureWorkspace}
    const hub={procedures:{pipeline:[
      {procedureId:'review',title:'发布前检查变更记录',scope:'workspace',stage:'validated',riskLevel:'high',requiresApproval:true,promotion:{decision:'ask'},evidence:{seen:5,success:4,sessions:3},steps:['对照变更清单和版本说明'],successCriteria:['变更项已核对']},
      {procedureId:'watch',title:'按日期整理阅读摘录',stage:'observed',observationOnly:true,promotion:{decision:'keep'},evidence:{seen:2,success:1,sessions:1}}],
      active:[{procedureId:'ready',title:'汇总项目周报',scope:'workspace',stage:'active',evidence:{seen:9,success:8,sessions:5}}]}}
    const corpus={counts:{total:2,ok:1,stale:1,unrepairable:0},
      sources:[{sourceRef:'项目笔记',file:'fixture/notes.md',status:'ok'},{sourceRef:'每日记录',file:'fixture/today.md',status:'stale',reasons:['内容已更新']}]}
    corpus.stale=corpus.sources.slice(1)
    window.fetch=async function(url,opts){
      if(url!==API.memoryHub && url!==API.storageManage) throw Error('Unexpected transport '+url)
      if(opts?.body){
        const body=JSON.parse(opts.body)
        taskWrites.push(body)
        return Response.json(body.action==='repair'?{ok:true,attempted:1,repaired:0,results:[{ok:false,reason:'missing'}]}:{ok:true})
      }
      readCalls.push(url)
      return Response.json(url===API.memoryHub?hub:corpus)
    }
    apiPost = async function(url,body){
      if(url===API.migrateInspect) return {ok:true,previewToken:'test-only',plan:{ok:true,fromPath:window.fixtureWorkspace,toPath:window.fixtureWorkspace,onConflict:body.onConflict,stats:{willWrite:1},additions:[{path:'notes.md',bytes:123}]}}
      if(url===API.calendar){
        window.calendarWrites.push(body)
        if(window.calendarMode==='pending') await new Promise(resolve=>{window.resolveCalendarWrite=resolve})
        if(window.calendarMode==='fail') return {ok:false,error:'fixture calendar write failure'}
        return {ok:true,result:'fixture calendar saved'}
      }
      if(url!==API.reviewFeedback) throw Error('Unexpected write')
      window.feedbackWrites.push(body)
      return {ok:true,queued:true}
    }
    apiGet = async function (url,params) {
      window.readCalls.push(url)
      if (url === API.memoryHub) return hub
      if (url === API.storageManage) return corpus
      if (url === API.shadowRecent) return {health:{delivered:1,noAgentSkips:0,scopeFallbacks:0},rows:[
        {observationId:'sample1',source:'js',ts:1798108200,decision:'emit',lane:'explicit',anchors:['note_001'],intentProb:.92,margin:.43,memoryRefCount:2,delivery:{count:2},reasonCodes:['explicit_request']},
        {observationId:'sample2',source:'python',ts:1798107900,decision:'prefetch',lane:'proactive',memoryRefCount:1},
        {observationId:'sample3',source:'js',ts:1798107600,decision:'suppress',lane:'proactive',memoryRefCount:0},
        {observationId:'sample4',source:'js',ts:1798107300,decision:'emit',lane:'explicit',memoryRefCount:3}]}
      if (url === API.reviewFeedback) return {queue:[],byChoice:{},hints:[]}
      if (url === API.teamState) return {enabled:false,configured:false}
      if (url === API.teamAttribution) return {attribution:{items:[]}}
      if (url === API.teamConflicts) return {conflicts:[]}
      if (url === API.teamSyncDebug) return {}
      if (url === API.handoffState && params?.file) return {text:'交接存档 · '+params.file}
      if (url === API.handoffState) return {wsBound:true,ws:'fixture/星河笔记',plan:'# 阅读布局优化\\n已完成侧栏收起。下一步验证窄屏阅读和返回位置。',ledgers:[{name:'ledger-20261224-143200.md'}],planVersions:[{name:'plan-20261223-093000.md'}],waterLevel:{window:10000,tokens:7800,ratio:0.78,threshold:0.8,source:'Test meter'}}
      if (url === API.semanticStatus) return {resolvedTier:'c3'}
      if (url === API.state) return {notesPath:'fixture/notes.md',userFile:window.testUser?'fixture/preferences.md':null}
      if (url === API.list) return {projectDir:'fixture',userSize:window.testUser?1400:0,notesSize:123,logs:[{name:'today.md',date:iter5Date(new Date()),size:112}],reflections:[{name:'review.md',date:iter5Date(new Date()),size:42}]}
      if (url === API.file && params.path.endsWith('preferences.md')) return {content:'## 阅读习惯\\n'+('长文滚动与位置检查。'.repeat(30)+'\\n').repeat(12)}
      if (url === API.file) return {content:params.path.endsWith('today.md')?'完成工作台导航走查':params.path.endsWith('review.md')?'保留筛选状态，减少重复查找':'阅读布局评审记录'}
      if (url === API.calendar) return {entries:[]}
      return {}
    }
    return module.exports`)
async function main() {
  const {compileAppearance} = await import('./iter5-appearance.mjs')
  const profile = JSON.parse(fs.readFileSync(path.join(__dirname,'../skins/iter5/appearance.json'),'utf8'))
  const skin = compileAppearance({id:'probe',pattern:'dots',metrics:{controlHeight:40,gutter:22,edgeWidth:3},light:{graphNode:'#123456',graphEdge:'#245678'}})
  const browser = await chromium.launch({executablePath:browserPath,headless:true})
  try {
    await require('./check-iter5-entry.cjs')(browser,umd,assert)
    const p = await browser.newPage({viewport:{width:1280,height:760}})
    p.setDefaultTimeout(4000)
    const errors = []
    p.on('pageerror', e=>{errors.push(e.message); console.error(e.stack?.slice(0,460))})
    await p.route('**/*', r=> r.request().isNavigationRequest()
      ? r.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0}</style><div id="root" style="height:700px"></div><div id="graph"></div><div id="dialog"></div>'})
      : r.abort())
    await p.goto('http://localhost/')
    for (const name of ['react','react-dom']) await p.addScriptTag({path:umd(name)})
    await p.evaluate(()=>{
      localStorage.setItem('dam-skin','classic')
      localStorage.setItem('dsh-auto-memory.home-view.v1','original')
      localStorage.setItem('dam-skin-style','legacy')
      localStorage.setItem('dsh-auto-memory.presentation.v1','instrument')
      window.__ModuleLoader__ = {load(def){def.factory(name=>{
        if(name==='react')return React
        if(name==='react-dom')return ReactDOM
        throw Error('Unavailable: '+name)
      })}}
    })
    await p.addScriptTag({content:source})
    await p.evaluate(()=>amCheck.prepare())
    await p.evaluate(()=>{
      const {Iter5Page,Iter5Surface} = amCheck
      const h=React.createElement
      const app = ReactDOM.createRoot(document.querySelector('#root'))
      window.mountCheck = key=>app.render(h(Iter5Surface,{kind:'page'},h(amCheck.MemoryPageView,{key})))
      mountCheck(0)
    })
    const root = p.locator('[data-native-workbench]')
    await root.waitFor()
    await root.locator('[data-home-view=daily]').waitFor()
    assert.equal(await p.locator('[data-am-frontend=f]').count(),1)
    await p.evaluate(()=>{window.initialWorkbench=document.querySelector('[data-native-workbench]')})
    const id = await root.getAttribute('data-am-skin')
    assert.equal(id,profile.id)
    const box = () => root.evaluate(el=>{
      const rail=el.querySelector('.am-top'), main=el.querySelector('.i5-main')
      const rr=rail.getBoundingClientRect(), mr=main.getBoundingClientRect()
      return {width:el.clientWidth,overflow:el.scrollWidth-el.clientWidth,main:mr.height,overlap:rr.bottom-mr.top,buttons:el.querySelectorAll('[data-i5-nav]').length}
    })
    for(const width of [1440,1100,780,520]){
      await p.setViewportSize({width,height:760})
      await p.waitForFunction(w=>document.querySelector('[data-native-workbench]').dataset.narrow===String(w<900),width)
      const b=await box()
      console.log(b)
      assert.ok(b.main>400 && b.overlap<=1 && b.overflow<=1 && b.buttons===9)
    }
    await root.locator('.am-fold').click()
    await root.locator('.am-nav').waitFor()
    await capture('narrow')
    await p.keyboard.press('Escape')
    assert.ok(await root.locator('.am-nav').isHidden())
    await p.setViewportSize({width:1280,height:760})
    // Keep the desktop viewport fixed while the host sidebar changes the available width.
    for (const width of [930,740,1080]) {
      await p.locator('#root').evaluate((el,w)=>el.style.width=w+'px',width)
      await p.waitForFunction(w=>document.querySelector('[data-native-workbench]').dataset.narrow===String(w<900),width)
      const b=await box()
      assert.ok(b.width===width && b.overflow<=1 && b.overlap<=1 && b.main>400,JSON.stringify(b))
    }
    await p.locator('#root').evaluate(el=>el.style.removeProperty('width'))
    await p.locator('.am-home .i5-native-recent button').first().waitFor()
    async function capture(name) {
      if(process.env.AM_LAYOUT_SHOTS) await root.screenshot({path:path.join(process.env.AM_LAYOUT_SHOTS,name+'.png')})
    }
    assert.equal(await root.locator('.am-home-week li').count(),7)
    assert.equal(await root.locator('.am-home-week li:last-child span').textContent(),'2')
    assert.ok(await root.locator('.i5-daily-card').evaluate(el=>el.clientHeight<100))
    async function chooseHome(name) {
      await root.locator('[data-am-more]').click()
      await root.locator('.am-more [data-choice=home-'+name+']').click()
    }
    assert.equal(await root.locator('h1,h2').filter({hasText:'工作总览'}).count(),1)
    await p.mouse.move(700,600)
    await root.locator('.i5-main').click({position:{x:12,y:14}})
    await capture('daily')
    async function checkRail(){
      const m=await root.evaluate(el=>{
        const rect=s=>el.querySelector(s).getBoundingClientRect()
        const brand=rect('.brand'), rail=rect('.am-rail'), fold=rect('.am-fold'), home=rect('.railHome')
        return {width:rail.width, brand:brand.width, offset:brand.right-rail.right,overlap:home.right-fold.left,
          clipped:el.querySelector('.railHome').scrollWidth-home.width}
      })
      assert.ok(Math.abs(m.offset)<1 && m.overlap<=1 && m.clipped<=1,JSON.stringify(m))
    }
    await checkRail()
    const flowTab=id=>root.locator('[data-flow-tab="'+id+'"]')
    const atStart=await p.evaluate(()=>readCalls.length)
    await root.locator('[data-i5-nav=skills]').click()
    const review=root.locator('[data-skill=review]')
    await review.waitFor()
    await p.mouse.move(800,640)
    await capture('skills')
    assert.equal(await review.locator('[data-skill-action=activate]').count(),0)
    assert.equal(await root.locator('[data-skill=watch] [data-skill-action=promote]').count(),0)
    await flowTab('active').click()
    assert.equal(await root.locator('[data-skill]').count(),1)
    await flowTab('pending').click()
    await root.locator('.am-skill-tools input').fill('发布')
    await review.locator('summary').first().click()
    await review.getByText('对照变更清单和版本说明').waitFor()
    assert.equal(await p.evaluate(()=>readCalls.length),atStart+1)
    p.once('dialog',d=>d.dismiss())
    await review.locator('[data-skill-action=approve]').click()
    assert.deepEqual(await p.evaluate(()=>taskWrites),[])
    p.once('dialog',d=>d.accept())
    await review.locator('[data-skill-action=approve]').click()
    await root.locator('.am-skills [role=status]').waitFor()
    assert.deepEqual(await p.evaluate(()=>taskWrites),[{procedureId:'review',action:'approve'}])
    await review.waitFor()
    const beforeStorage=await p.evaluate(()=>readCalls.length)
    await root.locator('[data-i5-nav=storage]').click()
    await root.locator('.i5-migration-export').waitFor()
    await capture('storage')
    assert.ok(await root.locator('.i5-migration-export .i5-primary').isEnabled())
    assert.equal(await p.evaluate(()=>readCalls.length),beforeStorage)
    await flowTab('import').click()
    const pack=root.locator('.i5-migration-import input:not([type=checkbox])').first()
    await pack.fill('fixture/backup.dam-pack')
    await root.locator('.i5-migration-import .i5-toolbar button').last().click()
    await root.locator('.i5-migration-preview').waitFor()
    await capture('storage-import')
    await pack.fill('fixture/second.dam-pack')
    assert.equal(await root.locator('.i5-migration-preview').count(),0)
    await flowTab('index').click()
    await root.locator('.i5-storage-table').waitFor()
    assert.equal(await p.evaluate(()=>readCalls.length),beforeStorage+1)
    await capture('storage-index')
    const repair=root.locator('.i5-storage-table button:enabled').first()
    p.once('dialog',d=>d.dismiss())
    await repair.click()
    assert.equal(await p.evaluate(()=>taskWrites.length),1)
    p.once('dialog',d=>d.accept())
    await repair.click()
    await root.getByText(/0\/1 已修复/).waitFor()
    assert.deepEqual(await p.evaluate(()=>taskWrites[1]),{action:'repair',items:[{file:'fixture/today.md',sourceRef:'每日记录'}]})
    for(const page of ['storage','skills']){
      if(page==='skills') await root.locator('[data-i5-nav=skills]').click()
      await p.setViewportSize({width:520,height:760})
      await root.locator(page==='skills'?'[data-skill=review]':'.i5-storage-table').waitFor()
      await capture(page+'-narrow')
      assert.ok(await root.locator('.i5-main').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await p.setViewportSize({width:1280,height:760})
      await p.waitForFunction(()=>document.querySelector('[data-native-workbench]').dataset.narrow==='false')
    }
    console.log('PASS skills gates, confirmation, local filtering, lazy index, pack invalidation and repair receipt')
    for (const page of ['handoff','recall']) {
      const start = await p.evaluate(()=>readCalls.length)
      await root.locator('[data-i5-nav='+page+']').click()
      await root.locator(page==='handoff'?'.am-next-step textarea':'.am-review-row').first().waitFor()
      await p.mouse.move(790,610)
      await capture(page)
      const reads=await p.evaluate(n=>readCalls.slice(n),start)
      console.log(page,reads)
      if(page==='handoff'){
        assert.equal(reads.length,1)
        const draft=root.locator('.am-next-step textarea')
        await draft.fill('核对工作区的交接材料')
        await root.locator('[data-part=plan]').click()
        await root.locator('.am-part-body .i5-document').waitFor()
        await root.locator('[data-part=history]').click()
        assert.equal(await p.evaluate(()=>readCalls.length),start+1)
        await root.locator('[data-material]').first().click()
        await root.locator('.am-part-body .i5-document').getByText(/交接存档/).waitFor()
        await root.locator('[data-part=external]').click()
        await root.locator('.i5-external-view').waitFor()
        await root.locator('[data-flow-action=back]').click()
        assert.equal(await draft.inputValue(),'核对工作区的交接材料')
        await root.locator('[data-part=board]').click()
        await root.locator('[data-flow-action=back]').click()
        await root.locator('[data-part=notes]').click()
        await root.locator('.am-related .am-flow-row').first().waitFor()
        p.once('dialog',d=>d.dismiss())
        await root.locator('.railHome').click()
        assert.equal(await draft.inputValue(),'核对工作区的交接材料')
        await draft.fill('')
      }else{
        assert.equal(reads.length,2)
        await root.locator('[data-filter=emit]').click()
        assert.equal(await root.locator('.am-review-row').count(),2)
        assert.match(await root.locator('.am-review-row').last().innerText(),/暂无直接回执/)
        await root.locator('.am-review-row').first().locator('summary').first().click()
        await root.getByText(/note_001/).waitFor()
        assert.equal(await p.evaluate(()=>readCalls.length),start+2)
        await root.locator('[data-vote=A]').first().click()
        await root.locator('.am-review-row [role=status]').waitFor()
        assert.deepEqual(await p.evaluate(()=>feedbackWrites),[{observationId:'sample1',choice:'A'}])
        await root.locator('[data-filter=all]').click()
        await capture('recall-feedback')
      }
      await p.setViewportSize({width:520,height:760})
      await root.locator('.am-rail').waitFor({state:'hidden'})
      assert.ok(await root.locator('.i5-main').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await capture(page+'-narrow')
      await p.setViewportSize({width:1280,height:760})
      await root.locator('.am-rail').waitFor()
    }
    await root.locator('[data-i5-nav=home]').click()
    async function appearance() {
      await root.locator('[data-am-more]').click()
      await root.locator('.am-more [data-am-open=appearance]').click()
    }
    await appearance()
    for(const size of ['compact','standard']){
      await root.locator('[data-choice=size-'+size+']').click()
      const slider=root.locator('.am-appearance input[type=range]')
      const initial=await slider.inputValue()
      for(const key of ['Home','End']){
        await slider.press(key)
        await checkRail()
      }
      await slider.fill(initial)
      await checkRail()
      if(size==='compact')await capture('rail-compact')
    }
    await root.locator('.am-fold').click()
    await checkRail()
    await root.locator('[data-choice=size-icons][aria-pressed=true]').waitFor()
    assert.equal(await root.locator('.brandName').isVisible(),false)
    await root.locator('.i5-main').click({position:{x:12,y:14}})
    await capture('icons')
    await root.locator('[data-choice=dock-floating]').click()
    await root.locator('.am-fold').click()
    assert.equal(await root.locator('.am-nav').evaluate(el=>getComputedStyle(el).display),'grid')
    await p.keyboard.press('Escape')
    await root.locator('[data-choice=dock-auto]').click()
    await root.locator('[data-choice=size-standard]').click()
    await root.locator('.am-rail [data-am-open=directory]').click()
    await capture('directory')
    await root.locator('.am-directory input').fill('记忆库')
    await root.locator('[data-destination=library]').click()
    await root.locator('.am-path button').last().click()
    assert.equal(await root.locator('.am-directory input').inputValue(),'记忆库')
    await root.locator('.am-rail [data-am-open=edit]').click()
    await root.locator('[data-show=team]').click()
    assert.ok(await root.locator('.railHome').isDisabled())
    assert.equal(await root.locator('[data-i5-nav]').count(),0)
    await root.locator('[data-preview=library] .navDragGrip').dragTo(root.locator('[data-preview=home]'))
    assert.equal(await root.locator('[data-preview]').first().getAttribute('data-preview'),'library')
    await capture('edit')
    await root.locator('[data-save-nav]').click()
    assert.equal(await root.locator('[data-i5-nav=team]').count(),0)
    await root.locator('.am-rail [data-am-open=edit]').click()
    await root.locator('[data-show=team]').click()
    p.once('dialog', d=>d.dismiss())
    await p.keyboard.press('Escape')
    assert.ok(await root.locator('[data-save-nav]').isVisible())
    p.once('dialog', d=>d.accept())
    await p.keyboard.press('Escape')
    await root.locator('.am-directory input').waitFor()
    assert.equal(await root.locator('[data-i5-nav=team]').count(),0)
    assert.equal(await root.locator('.am-directory input').inputValue(),'记忆库')
    assert.equal(await root.locator('[data-i5-nav]').first().getAttribute('data-i5-nav'),'library')
    await root.locator('[data-i5-nav=home]').click()
    await p.locator('.am-home .i5-native-recent button').first().waitFor()
    const before = await p.evaluate(()=>readCalls.length)
    await chooseHome('diagnostics')
    await p.locator('[data-home-view=diagnostics]').waitFor()
    assert.equal(await p.locator('.am-home .i5-native-recent').count(),0)
    const metrics = await p.locator('.am-home').innerText()
    assert.ok(metrics.includes('Test meter') && metrics.includes('78%') && metrics.includes('80%'),metrics)
    assert.equal(await p.locator('.am-home-status').getAttribute('data-warning'),'false')
    await capture('diagnostics')
    assert.equal(await p.evaluate(()=>readCalls.length),before)
    await chooseHome('daily')
    await p.locator('.am-home .i5-native-recent button').first().click()
    await p.locator('[data-page=library]').waitFor()
    await p.locator('.am-rail [data-i5-nav=home]').click()
    assert.equal(await root.locator('[data-choice=home-original]').count(),0)
    await appearance()
    for(const style of ['editorial','water','instrument']){
      await root.locator('[data-choice=skin-'+style+']').click()
      await p.locator('[data-native-workbench][data-i5-style='+style+']').waitFor()
      assert.equal(await root.evaluate(el=>el===window.initialWorkbench),true)
      assert.deepEqual(await p.evaluate(()=>[localStorage.getItem('dam-skin'),localStorage.getItem('dam-skin-style')]),['classic','legacy'])
      const b=await box()
      assert.ok(b.main>400 && b.overlap<=1 && b.overflow<=1)
    }
    await root.locator('.railHome').click()
    await chooseHome('diagnostics')
    const readsAtEntry = await p.evaluate(()=>readCalls.length)
    await p.locator('.am-rail [data-i5-nav=library]').click()
    await p.locator('[data-page=library]').waitFor()
    await root.locator('.i5-document').waitFor()
    const libraryBox = await root.evaluate(el=>{
      const rect = sel=>el.querySelector(sel).getBoundingClientRect()
      const view = rect('.i5-main'), reader = rect('article.am-reader')
      return {height:view.height,readerHeight:reader.height,readerWidth:reader.width,top:reader.top-view.top,
        overflow:el.querySelector('.i5-main').scrollHeight-view.height}
    })
    const entryReads = await p.evaluate(n=>readCalls.slice(n),readsAtEntry)
    console.log('Library', libraryBox,entryReads)
    assert.equal(libraryBox.overflow,0)
    assert.equal(libraryBox.readerHeight,libraryBox.height)
    assert.equal(libraryBox.top,0)
    assert.equal(entryReads.filter(url=>url.endsWith('/file')).length,1)
    assert.equal(await root.locator('.am-shelf select,.am-shelf .i5-panel').count(),0)
    assert.equal(await root.locator('.am-top [data-note-append]').count(),1)
    await checkRail()
    await capture('library')
    const field=root.locator('.queryBox input')
    const filesRead=()=>p.evaluate(()=>readCalls.filter(url=>url.endsWith('/file')).length)
    const startReads=await filesRead()
    await field.fill('today')
    assert.equal(await root.locator('.am-note-row').count(),1)
    await field.fill('unmatched')
    assert.equal(await root.locator('.am-note-row').count(),0)
    await field.fill('today')
    assert.equal(await filesRead(),startReads)
    await root.locator('.am-note-row').first().click()
    await root.locator('.am-reader .i5-document').getByText('完成工作台导航走查').waitFor()
    assert.equal(await filesRead(),startReads+1)
    await root.locator('[data-note-menu]').click()
    await root.locator('[data-note-tool=search]').click()
    await root.locator('.am-to-shelf').click()
    assert.equal(await field.inputValue(),'today')
    assert.equal(await filesRead(),startReads+1)
    await root.locator('[data-note-append]').click()
    await root.locator('.i5-note-form textarea').fill('unsaved')
    p.once('dialog',d=>d.dismiss())
    await root.locator('.railHome').click()
    assert.equal(await root.locator('.i5-note-form textarea').inputValue(),'unsaved')
    p.once('dialog',d=>d.accept())
    await root.locator('.i5-note-form button[type=button]').click()
    assert.equal(await field.inputValue(),'today')
    await root.locator('.matchInfo button').last().click()
    await root.locator('[data-kind=reflections]').click()
    await root.locator('.am-reader .i5-document').getByText('保留筛选状态，减少重复查找').waitFor()
    await p.setViewportSize({width:520,height:760})
    await root.locator('.catalogPane').waitFor()
    await root.locator('.am-note-row').first().click()
    await root.locator('.am-reader').waitFor()
    assert.equal(await field.isVisible(),false)
    const smallBox=await box()
    assert.ok(smallBox.overflow<=1,JSON.stringify(smallBox))
    assert.ok(await root.locator('.am-path').evaluate(path=>{
      const title=path.querySelector('h1')
      return title.scrollWidth<=title.clientWidth+1 && Array.from(path.querySelectorAll('button')).every(el=>
        el.getBoundingClientRect().right<=title.getBoundingClientRect().left && el.scrollWidth<=el.clientWidth+1)
    }),'Crumbs and title fit without clipping')
    await capture('library-narrow')
    await root.locator('.am-back-list').click()
    await root.locator('[data-kind=reflections][aria-pressed=true]').waitFor()
    await p.setViewportSize({width:1280,height:760})
    await root.locator('.am-reader').waitFor()
    await p.evaluate(()=>{window.testUser=true})
    await root.locator('.i5-page-actions button').nth(1).click()
    await root.locator('[data-kind=user]').click()
    await root.locator('.am-reader h3').waitFor()
    const reader=root.locator('.am-reader')
    assert.ok(await reader.evaluate(el=>{
      el.scrollTop=200
      return el.scrollTop===200 && el.closest('.i5-main').scrollTop===0
    }))
    await root.locator('[data-note-menu]').click()
    await root.locator('[data-note-tool=reflections]').click()
    await root.locator('.i5-history').waitFor()
    await root.locator('.am-to-shelf').click()
    assert.equal(await reader.evaluate(el=>el.scrollTop),200)
    await root.locator('.matchInfo button').first().click()
    assert.equal(await root.locator('.am-note-row').count(),3)
    await root.locator('[data-note-menu]').click()
    await p.keyboard.press('Escape')
    assert.equal(await root.locator('.am-note-menu').count(),0)
    await appearance()
    await root.locator('[data-choice=theme-dark]').click()
    await p.locator('[data-native-workbench][data-deep=true]').waitFor()
    await p.evaluate(()=>{
      const h=React.createElement, d=ReactDOM.createRoot(document.querySelector('#dialog'))
      d.render(h(amCheck.Iter5Dialog,{title:'Check',onClose:()=>d.unmount()},h('button',{className:'i5-primary'},'Save')))
    })
    const dialog=p.locator('.i5-overlay-root')
    await dialog.waitFor()
    assert.equal(await dialog.getAttribute('data-am-skin'),id)
    assert.equal(await dialog.getAttribute('data-deep'),'true')
    assert.equal(await dialog.locator('[role=dialog]').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
    if (profile.dark?.button) {
      const rgb = profile.dark.button.slice(1).match(/../g).map(v=>parseInt(v,16)).join(', ')
      assert.equal(await dialog.locator('.i5-primary').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb('+rgb+')')
    }
    await p.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
    await p.addStyleTag({content:skin.css})
    await p.evaluate(()=>{
      const h=React.createElement
      amCheck.ensureStyle()
      ReactDOM.createRoot(document.querySelector('#graph')).render(h('div',{'data-iter5':'','data-am-skin':'probe','data-deep':'false'},
        h('div',{style:{width:'100%'}},h(amCheck.Iter5WorkspaceGraph,{workspaces:[{name:'Sample',path:'demo',graphTopics:['A','B']}]}))))
    })
    const edge=p.locator('#graph [data-dam-network-link] path').first()
    await edge.waitFor({state:'attached'})
    assert.ok(await edge.evaluate(el=>el.getTotalLength()>0 && el.getBoundingClientRect().height>0))
    assert.equal(await p.locator('#graph [data-dam-network-link]').count(),2)
    assert.deepEqual(await edge.evaluate(el=>[getComputedStyle(el).stroke,getComputedStyle(el).strokeWidth]),['rgb(36, 86, 120)','3px'])
    const map=p.locator('#graph')
    const topic=map.locator('[data-native-map-node=topic]').first()
    assert.ok(await map.locator('.am-graph-point').evaluateAll(nodes=>nodes.length===3 && nodes.every(node=>{
      const box=node.getBoundingClientRect()
      return Array.from(node.children).every(child=>{
        const r=child.getBoundingClientRect()
        return r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.right<=box.right+1
      })
    })),'node icon, title and detail fit in each card')
    await topic.focus()
    await p.keyboard.press('Enter')
    assert.equal(await map.locator('[aria-pressed=true][data-native-map-node=topic]').count(),1)
    await map.getByText('语义生长',{exact:true}).click()
    await map.locator('[data-layout=growth]').waitFor()
    await map.getByText('上一步',{exact:true}).click()
    assert.equal(await map.locator('[data-dam-network-link]').count(),2)
    await root.locator('[data-choice=theme-light]').click()
    await root.locator('[data-i5-nav=library]').click()
    await root.locator('[data-i5-nav=home]').click()
    await root.evaluate(el=>el.dataset.amSkin='probe')
    assert.ok(await root.locator('.i5-main').evaluate(el=>getComputedStyle(el).backgroundImage.includes('18px') || getComputedStyle(el).backgroundSize.includes('18px')))
    assert.equal(await root.locator('.i5-main').evaluate(el=>getComputedStyle(el).paddingLeft),'22px')
    assert.equal(await root.locator('.i5-page-actions button').first().evaluate(el=>getComputedStyle(el).minHeight),'40px')
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).getPropertyValue('--am-gap')),'')
    await p.locator('.am-rail [data-i5-nav=home]').click()
    await p.locator('[data-page=home]').waitFor()
    await p.locator('[data-home-view=diagnostics]').waitFor()
    assert.equal(await p.locator('#dam-shared-ui-style').count(),1)
    await p.evaluate(()=>window.mountCheck(1))
    await root.locator('.am-rail:not([hidden])').waitFor()
    assert.equal(await root.locator('[data-i5-nav=team]').count(),0)
    assert.equal(await root.locator('[data-i5-nav]').first().getAttribute('data-i5-nav'),'library')
    await root.locator('[data-am-open=directory]').click()
    // The host has not supplied the F preferences contract. Only the offline fixture enables these two routes.
    const unavailable=await root.locator('[data-destination]:disabled').evaluateAll(els=>els.map(el=>el.dataset.destination).sort())
    assert.deepEqual(unavailable,['settings','tuning'],'no fallback to the old workbench form')
    const routes=await root.locator('[data-destination]:enabled').evaluateAll(els=>els.map(el=>el.dataset.destination))
    for(const id of routes) {
      await root.locator('[data-destination='+id+']').click()
      await p.locator('[data-native-workbench][data-page='+id+']').waitFor()
      if(id==='team'){
        await root.locator('.i5-team-heading').waitFor()
        await root.locator('.i5-native-team > [data-dam-team=tab]').waitFor()
        assert.equal(await root.locator('.i5-native-team > .i5-secondary-details').count(),0,'Team page has no nested collapsed legacy panel')
        assert.equal(await root.locator('.i5-native-team > [data-dam-team=tab]').count(),1,'Team backend surface is composed once')
      }
      const pageBox=await box()
      assert.ok(pageBox.overflow<=1 && pageBox.overlap<=1,id+' frame: '+JSON.stringify(pageBox))
      await root.locator('.am-path button').last().click()
      await root.locator('.am-directory').waitFor()
    }
    console.log('Checked routes:',routes.join(', '))
    await root.locator('[data-i5-nav=calendar]').click()
    await root.locator('.i5-calendar-view').waitFor()
    await root.locator('.i5-day-agenda button').first().click()
    const calendarDialog=p.locator('.i5-overlay-root [role=dialog]')
    await calendarDialog.waitFor()
    const calendarTitle=calendarDialog.locator('input[type=text]').first()
    await calendarTitle.fill('保留取消保护')
    p.once('dialog',d=>d.dismiss())
    await calendarDialog.locator('button[type=button]').last().click()
    assert.equal(await calendarTitle.inputValue(),'保留取消保护','cancel confirmation keeps the calendar draft')
    p.once('dialog',d=>d.accept())
    await calendarDialog.locator('button[type=button]').last().click()
    await calendarDialog.waitFor({state:'detached'})
    await root.locator('.i5-day-agenda button').first().click()
    const retryDialog=p.locator('.i5-overlay-root [role=dialog]')
    await retryDialog.waitFor()
    await retryDialog.locator('input[type=text]').first().fill('隔离写入回归')
    await p.evaluate(()=>{window.calendarMode='fail'})
    await retryDialog.locator('button[type=submit]').click()
    await retryDialog.getByText('fixture calendar write failure').waitFor()
    assert.equal(await retryDialog.locator('input[type=text]').first().inputValue(),'隔离写入回归','failed write keeps the draft editable')
    assert.equal(await p.evaluate(()=>calendarWrites.length),1)
    await p.evaluate(()=>{window.calendarMode='pending'})
    await retryDialog.locator('button[type=submit]').click()
    await retryDialog.locator('button[type=submit][disabled]').waitFor()
    assert.equal(await p.evaluate(()=>calendarWrites.length),2,'busy guard blocks duplicate submission')
    await p.evaluate(()=>window.resolveCalendarWrite())
    await retryDialog.waitFor({state:'detached'})
    await root.locator('.i5-calendar-view [role=status]').getByText('fixture calendar saved').waitFor()
    const savedCalendar=await p.evaluate(()=>calendarWrites[1])
    assert.match(savedCalendar.date,/^\d{4}-\d{2}-\d{2}$/)
    assert.deepEqual({time:savedCalendar.time,quadrant:savedCalendar.quadrant,title:savedCalendar.title,note:savedCalendar.note},
      {time:'09:00',quadrant:'重要不紧急',title:'隔离写入回归',note:''})
    console.log('PASS calendar draft cancel, failed write retention, duplicate guard and success receipt (mock API)')
    await require('./check-iter5-assistant.cjs')(p,root,assert,routes)
    assert.deepEqual(errors,[])
    console.log('PASS generated client layout, navigation, portal, theme, skin and graph')
  } finally { await browser.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
