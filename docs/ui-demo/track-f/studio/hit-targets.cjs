// Pointer hit testing, including action feedback that can cover unrelated fields.
const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),path=require('node:path')
;(async()=>{
 const browser=await chromium.launch({executablePath:process.env.DSH_BROWSER})
 try{
 const p=await browser.newPage({offline:true,viewport:{width:1536,height:900}})
 p.setDefaultTimeout(3000)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto(require('url').pathToFileURL('F-full.html').href)
 await p.click('#memory')
 const f=p.frame({name:'fresh'}),act=a=>f.locator('[data-a="'+a+'"]:visible').first().click()


 const blocked=()=>{const check=[];let tested=0
  const names=el=>el?.dataset.a||el?.id||el?.getAttribute('aria-label')||[el?.tagName,el?.className,el?.textContent?.slice(0,8)].join('-')
  const root=document.querySelector('dialog[open]')||document
  for(const el of root.querySelectorAll('button:enabled, input:enabled, summary, textarea:enabled')){
    const r=el.getBoundingClientRect(),x=r.left+r.width*.5,y=r.top+r.height*.5
    if(el.closest('details:not([open])')&&!el.matches('summary'))continue
    if(!r.width||!r.height||x<0||y<0||x>=innerWidth||y>=innerHeight||getComputedStyle(el).visibility==='hidden'||el.closest('[inert]'))continue
    let clipped=false
    for(let par=el.parentElement;par&&par!==document.body;par=par.parentElement){
     const style=getComputedStyle(par),rect=par.getBoundingClientRect()
     if(style.overflowY!=='visible'&&(y<rect.top||y>=rect.bottom)||style.overflowX!=='visible'&&(x<rect.left||x>=rect.right)){clipped=true;break}
     if(style.position==='fixed')break
    }
    if(clipped)continue
    tested++
    const target=document.elementFromPoint(x,y)
    if(target&&!el.contains(target)&&!target.closest('label')?.contains(el))check.push([names(el),names(target.closest('button,.msg,header,.taskFoot,.dirTop')||target)])
  }
  return {check,tested}
 }
 let views=0,hits=0
 const scan=async(id,frame=f)=>{
  const {check,tested}=await frame.evaluate(blocked)
  views++;hits+=tested
  if(check.length)errors.push([id,check])
 }
 await p.click('#settings');await act('toggle:developer');await act('apply')
 await act('menu');await act('pin')
 for(const width of [1366,1536,1280,820,390]){
  await p.setViewportSize({width,height:width===1536?900:width===1280?610:750})
  await p.click('#list')
  const keys=await f.locator('.dirResults button[data-a]').evaluateAll(arr=>arr.map(b=>b.dataset.a))
  for(const a of keys){
   if(!await f.isVisible('#dirBack'))await p.click('#list')
   await act(a)
   await scan([width,a])
   if(a==='route:transfer'){await act('preview');await scan([width,'preview'])}
   if(a==='route:orderNav'){await f.click('#commitOrder');await scan([width,'afterSave'])}
  }
  if(!await p.isVisible('#settings'))await p.click('#collapse')
  await p.click('#settings');await scan([width,'modal']);await act('close')
  await p.click('#white')
  const b=p.frame({name:'board'})
  for(const i of [0,1,2,3]){
   await b.click('[data-do="view:'+i+'"]')
   await scan([width,'board',i],b)
  }
  await p.click('#memory')
 }
 console.log('Checked',hits,'visible target centers across',views,'views')

 assert.deepEqual(errors,[])
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
