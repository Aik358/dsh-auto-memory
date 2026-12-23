const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
const html=require('fs').readFileSync(process.argv[2]||'F-full.html','utf8')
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
 await p.goto(require('node:url').pathToFileURL(process.argv[2]||'F-full.html').href);assert(await p.isHidden('#chatView'))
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
 const search=async(q,id)=>{await fresh.press('body','/');await fresh.fill('#find',q);await act('route:'+id)}
 const check=async t=>fresh.getByText(t,{exact:true}).filter({visible:true}).first().waitFor()
 const capture=async n=>{await p.waitForTimeout(280);await p.screenshot({path:'full-'+n+'.png'})}
 await act('menu');await fresh.fill('.navSearch','恢复归档');await fresh.press('.navSearch','Enter');await check('导航访谈');await act('home');await act('menu');await fresh.waitForSelector('nav button:visible');await capture('nav');await act('directory');await capture('all')
 await act('route:daily');await capture('daily');await act('doc:3');await act('back')
 await search('恢复归档','archive');await act('restore:0');await act('restored:0');await check('导航访谈');await act('back')
 await act('manage:transfer');await act('preview');await act('import');await act('importView');await act('back')
 await act('manage:index');await act('scan');await act('repair');await act('undoRepair')
 await search('审批','pending');await fresh.locator('.setting:visible').first().click()
 await act('skillFilter:已启用')
 await search('为什么想起','recall');await act('recFilter:预取');await capture('recall');await fresh.locator('.reviewRow:visible button').first().click()
 await search('添加日程','newEvent');await fresh.fill('#newTitle','确认原型');await act('addDay');await check('确认原型')
 await act('day:1');await act('day:-1');await check('确认原型')
 await search('团队','team');await check('林澄')
 await act('moreTools');await act('packs');await act('toggle:team');await act('apply')
 await search('团队','team');await act('toggle:team');await act('apply')
 await act('home');await capture('home')
 await search('团队','team');await check('林澄')
 await search('冷却','dev');await act('close')
 await search('计划','snapshot');await act('close')
 await search('功能包','packs');await act('close')
 await search('事件','board');await f('board').click('[data-choice=defer]');await f('board').click('#undo');await click('memory')
 const targets={browse:'library',daily:'library',prefs:'library',project:'library',reviews:'library',graph:'graph',recall:'recall',append:'library',reflect:'library',conflict:'library',summary:'home',handoff:'handoff',snapshot:'handoff',external:'handoff',calendar:'calendar',newEvent:'calendar',board:'board',pending:'skills',activeSkills:'skills',team:'team',stats:'storage',archive:'storage',backup:'storage',transfer:'storage',index:'storage',packs:'dialog',allSettings:'dialog',customize:'dialog',orderNav:'dialog',dev:'dialog'}
 for(const [key,target] of Object.entries(targets)){
 await act('home');await fresh.press('body','/')
 assert.equal(await fresh.locator('.taskIndex button').count(),Object.keys(targets).length)
 await act('route:'+key)
 if(target==='board'){await p.waitForSelector('#board');await click('memory');continue}
 if(target==='dialog'||['append','reflect','conflict','summary','snapshot','external','newEvent'].includes(key)){
 await fresh.waitForSelector('dialog[open]');await act('close')
 }
 if(target!=='dialog')assert.equal(await fresh.locator('body').getAttribute('data-page'),target,key)
 }
 console.log('verified',Object.keys(targets).length,'routes')
 await size(390,740);await act('menu');await act('directory');await capture('small');await act('route:browse');await act('doc:1');await act('back')
 await size(1603,949);await click('legacy')
 const old=f('old')
 for(const k of ['library','handoff','calendar','skills','recall','mindmap','storage','settings']){
 await old.click('[data-i5-nav='+k+']')
 await p.waitForTimeout(150)
 if(k==='library')await old.getByText('日志',{exact:true}).first().click()
 if(k==='skills')await old.getByText('观察与审批',{exact:true}).first().click()
 if(k==='handoff')await old.getByText('外部来源',{exact:true}).first().click()
 if(k==='storage')await old.getByText('重新扫描',{exact:true}).first().waitFor()
 }
 assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);console.log('PASS')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
