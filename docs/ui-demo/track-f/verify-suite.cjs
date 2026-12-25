const {chromium}=require('playwright-core'),assert=require('node:assert/strict')
const html=require('fs').readFileSync(process.argv[2]||'F-suite.html','utf8')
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
 await p.goto(require('node:url').pathToFileURL(process.argv[2]||'F-suite.html').href);assert(await p.isHidden('#chatView'))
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
 await click('chat')
 await p.screenshot({path:'desktop-chat.png'})
 await click('legacy');assert(await p.isVisible('#chatView'));assert(await p.isHidden('#old'));await click('inboxToggle')
 await p.click('[data-n="1"]');await p.click('[data-n="0"]')
 await p.screenshot({path:'desktop-quick.png'})
 await click('full')
 await f('old').waitForSelector('[data-i5-nav=library]')
 await p.waitForTimeout(350)
 await p.screenshot({path:'desktop-old.png'})
 await click('modern')
 await p.screenshot({path:'desktop-new.png'})
 await size(1296,610)
 await click('inboxToggle')
 await p.screenshot({path:'suite-preview.png'})
 for(let i of [1,0,2]){
 if(i!==1)await click('inboxToggle')
 await p.click('[data-row="'+i+'"]')
 if(i===1){await fresh.getByText('自动收起',{exact:true}).first().click()}
 if(!i)await fresh.locator('#filter').fill('窄屏')
 if(i===2)await fresh.getByRole('heading',{name:'记忆回顾'}).first().waitFor()
 }
 assert(await p.isHidden('#inboxBadge'))
 await p.locator('#home').scrollIntoViewIfNeeded();await click('home');await act('graph');await p.waitForSelector('#graph')
 await f('graph').getByText('适应',{exact:true}).first().click()
 await click('back');await click('settings');await act('toggle:team');await act('apply')
 await click('settings');await act('advanced');await p.waitForSelector('#advanced')
 await f('advanced').getByText('记录与使用',{exact:true}).first().click()
 await click('back');await act('close')
 await click('white');await p.waitForSelector('#board')
 const board=f('board')
 await p.screenshot({path:'desktop-board.png'});await board.click('[data-choice=confirm]');await board.click('#undo')
 await board.click('[data-tab=history]');await board.click('[data-tab=current]')
 await click('legacy')
 await p.waitForFunction(()=>document.querySelector('#oldBoard')?.contentDocument.querySelector('iframe')?.contentDocument?.body?.innerText.includes('记忆面板导航优化'))
 await click('memory')
 const old=f('old')
 for(const k of ['library','handoff','calendar','skills','recall','mindmap','storage','settings']){
 await old.click('[data-i5-nav='+k+']')
 await p.waitForTimeout(180)
 console.log(k,(await old.locator('body').innerText()).slice(78,100))
 }
 await click('modern');await size(1000,650);await size(390,740)
 await click('collapse');await click('inboxToggle');await click('inboxClose');await click('collapse')
 await click('white');await board.click('[data-choice=defer]');await board.click('#undo')
 assert.deepEqual(errors,[]);assert.deepEqual(remote,[])
 console.log('PASS')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})



