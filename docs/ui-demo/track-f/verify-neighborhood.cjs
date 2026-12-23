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
 const center=async id=>{
 await fresh.waitForSelector('.point.center[data-id="'+id+'"]')
 await p.waitForTimeout(315)
 const info=await fresh.evaluate(()=>{
 const nodes=[...document.querySelectorAll('.constellation button')],boxes=nodes.map(n=>n.getBoundingClientRect())
 const overlaps=[]
 for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){
 const a=boxes[i],b=boxes[j]
 if(a.right>b.left&&a.left<b.right&&a.bottom>b.top&&a.top<b.bottom)overlaps.push([nodes[i].innerText,nodes[j].innerText])
 }
 const g=document.querySelector('.graph'),b=g.getBoundingClientRect(),c=document.querySelector('.center.point').getBoundingClientRect()
 return {overlaps,center:Math.abs(c.x+c.width/2-b.x-g.clientWidth/2)<12&&Math.abs(c.y+c.height/2-b.y-g.clientHeight/2)<12,
 overflow:document.querySelector('main').scrollWidth-document.querySelector('main').clientWidth}
 })
 if(info.overlaps.length||!info.center||info.overflow>1)console.log('fail',id,info)
 return info
 }
 const bad=[]
 async function inspect(id){const x=await center(id);if(x.overlaps.length||!x.center||x.overflow>1)bad.push(id)}
 await act('graph');await inspect(0);await shot('overview')
 await act('node:1');await inspect(1);await shot('layout')
 await act('explain:3');assert((await fresh.innerText('.relationDetail')).includes('如何收起导航'))
 await act('doc:5');await fresh.waitForSelector('.solo');await act('back');await inspect(1)
 await act('plus');await act('doc:3');await fresh.waitForSelector('.solo');await act('back')
 await inspect(1);assert.equal(await fresh.innerText('[data-a=fit]'),'125%')
 await act('fit');await act('node:4');await inspect(4);await shot('design')
 assert.equal(await fresh.locator('.point').count(),3)
 await act('node:2');await inspect(2);await act('node:7');await inspect(7)
 await act('semantics');assert.equal(await fresh.locator('.point').count(),2)
 await act('mapUndo');await inspect(2);assert.equal(await fresh.locator('.point').count(),4)
 await act('mapRoot');await inspect(0)
 await act('moreTools');await act('theme');await act('node:3');await inspect(3);await shot('dark')
 await act('node:5');await inspect(5);await fresh.selectOption('#scope','local');await inspect(0)
 assert.equal(await fresh.locator('[data-a="node:5"]').count(),0)
 await act('node:6');await inspect(6)
 await fresh.selectOption('#scope','all')
 await act('mapRoot');await act('moreTools');await act('theme')
 for(const [w,h] of [[1296,610],[1000,650],[850,690],[390,740],[350,680]]){
 await size(w,h);await inspect(0);await act('minus');await inspect(0);await act('fit');await act('node:1');await inspect(1)
 if(w===390){
  await shot('mobile')
  const r=await fresh.locator('.point').evaluateAll(xs=>Math.max(...xs.map(x=>x.getBoundingClientRect().bottom))-innerHeight)
  assert(r<=0,'neighbors extend below the first screen')
 }
 await fresh.press('.point.center','Escape');await inspect(0)
 }
 assert.deepEqual(bad,[]);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);console.log('PASS')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
