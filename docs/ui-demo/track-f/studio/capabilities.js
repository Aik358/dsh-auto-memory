// A mock of the display data returned by the host. No plugin discovery in the UI.
function unavailableModule(){
 const info=parent.modulePresentation('skillLibrary')
 return info?.state==='disabled'?info:null
}
function unavailableRow(){
 const info=unavailableModule()
 if(!info)return ''
 return '<div class="offlinePack" data-unavailable="skillLibrary"><div><b>'+esc(info.label)+'</b><small>'+esc(info.reason)+'</small></div><button type="button" disabled>未接入</button></div>'
}
function addUnavailableTile(section,query){
 const info=unavailableModule()
 if(!info||!section||!('外部技能库 管理技能'.includes(query.trim())))return
 const tile=document.createElement('button')
 tile.type='button';tile.className='bare offlineTile';tile.disabled=true;tile.dataset.unavailable='skillLibrary'
 tile.title=info.label+' · '+info.reason;tile.setAttribute('aria-label',tile.title)
 tile.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6"><path d="M3 3h6v18H3zM9 3h5v18H9zM14 5l5-1 3 16-5 1zM4 8h4"/></svg><span><b>'+esc(info.label)+'</b><em>未接入</em></span>'
 section.append(tile)
}
window.updateCapabilities=()=>{
 if($('.copyPoint')){
  for(const item of document.querySelectorAll('.copyPoint')){
   const button=item.querySelector('[data-unavailable=restoreBackup]')
   if(!parent.modulePresentation('restoreBackup'))button?.remove()
   else if(!button)item.insertAdjacentHTML('beforeend','<button data-unavailable="restoreBackup" disabled>整份还原未接入</button>')
  }
 }
 const field=$('#dirQuery')
 if(field)field.dispatchEvent(new Event('input'))
 if(page==='skills')showSkills()
 if(!field&&(page==='developer'||page==='home'&&developerHome))devPage()
 if(inSettings())syncSettingAvailability()
 const box=$('.hostContent .integrationState')
 if(box)box.innerHTML=unavailableRow()
}
