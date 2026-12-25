if(integrated){
  document.body.classList.add(window.name==='controls'?'controls':'moduleView')
 const target=frameElement.route
 const $=q=>document.querySelector(q)
 const each=(q,cb)=>document.querySelectorAll(q).forEach(cb)
 const pick=parent.document.getElementById('sectionPick')
 const groupMap={engine:'engine',window:'memory',capacity:'memory',skills:'memory',policy:'behavior',handoff:'behavior',auto:'behavior',team:'behavior',about:'behavior',store:'appearance',look:'appearance',skin:'appearance'}
 const section=k=>$('[id$="-section-'+k+'"]')
 function mark(){
  each('[data-i5-field]',row=>{
   const raw=row.dataset.i5Field,label=row.querySelector('label')?.textContent
   const info=Object.values(releaseDemo.fields).find(f=>f.original===raw||f.label===label)
   if(info){row.dataset.configKey=info.key;if(target.excluded?.includes(info.key))row.style.setProperty("display","none","important")}
  })
 }
 function reveal(el){
  if(!el)return
  for(let p=el.parentElement;p;p=p.parentElement)if(p.matches('details'))p.open=true
  el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'center'})
 }
 window.selectSection=(key,match)=>{
  if(!groupMap[key]||!section(key))return
  pick.value=key
  const tab=$('[id$="-tab-'+groupMap[key]+'"]')
  if(tab?.getAttribute('aria-selected')!=='true')tab?.click()
  each('[data-dam-settings-content]>[id]',el=>el.classList.toggle('currentSection',el===section(key)))
  document.body.dataset.section=key
  const box=$('[data-dam-settings-content]');box.scrollTop=0
  const panel=section(key)
  requestAnimationFrame(()=>{
   mark()
   if(match?.nodeType)reveal(match)
   else if(match){
    const field=[...panel.querySelectorAll('[data-i5-field]')].find(r=>r.dataset.i5Field===match.original||r.querySelector('label')?.textContent===match.label)
    if(field)reveal(field)
    else if(match.key==='jsDecideCandidatesN'){
     reveal(panel.querySelector('[data-config-key=jsDecideCandidateScheme]'))
     parent.document.querySelector('.surfaceBar small').textContent='选择「自定义」后可调整候选数量'
    }
   }
  })
 }
 function ready(){
  if(window.name==='module'){
   const nav=$('[data-i5-nav="'+target.key+'"]')||[...document.querySelectorAll('.i5-side-tools button')].find(el=>el.textContent===(target.key==='team'?'团队':'统计'))
   if(!nav)return false
   nav.click()
   return true
  }
  if(!section('engine'))return false
  mark()
  each('details.i5-settings-advanced>summary',s=>{
   if(!s.closest('.i5-setup-card'))s.textContent='更多偏好'
  })
  window.selectSection(target.key,target.field)
  if(target.dev&&!target.field){
   const field=section('engine').querySelector('details:not(.i5-setup-card).i5-settings-advanced [data-i5-field]')
   reveal(field)
   field?.closest('details').scrollIntoView({block:'start'})
  }
  return true
 }
 const observer=new MutationObserver(()=>{if(ready())observer.disconnect()})
 if(!ready())observer.observe(document.getElementById('mount'),{childList:true,subtree:true})
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.defaultPrevented&&!$('.i5-overlay-root,.i5-dialog')&&!e.target.matches('input[type=search]'))parent.document.querySelector('.fullPanel')?.leave()
 })
}
