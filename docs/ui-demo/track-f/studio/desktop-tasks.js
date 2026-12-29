function editNavigation({area,close,model}){
 let state=model.read()
 const original=model.rows(state),panel=area.closest('#memoryTask')
 area.innerHTML='<div class="taskIntro"><h2>侧栏入口</h2><button class="bare" id="resetOrder">恢复默认</button></div><p>'+(isReduced()?'这里编辑完整导航，保存后退出精简显示。':'隐藏入口后仍可通过「全部功能」访问。调整顺序不会停用功能包。')+'</p><div class="navStudio"><section class="navRows"></section><section class="navSample"><strong>侧栏预览</strong><div></div></section></div><div class="taskFoot"><small role="status"></small><button class="bare" id="cancelOrder">取消</button><button class="primary" id="commitOrder">保存导航</button></div>'
 const rows=area.querySelector('.navRows')
 function draw(){
  const entries=model.rows(state)
  panel.dataset.dirty=String(entries.some((entry,i)=>entry.id!==original[i].id||entry.shown!==original[i].shown))
  rows.innerHTML=entries.map(({id,title,fixed,shown},i)=>'<div class="navEditRow" data-item="'+id+'">'+icon(id)+'<strong>'+title+'</strong>'+
   (fixed?'<small>内置</small>':'<button type="button" class="switch" data-step="0" role="switch" aria-label="显示'+title+'" aria-checked="'+shown+'"></button>')+
   [-1,1].map(step=>'<button class="bare" data-step="'+step+'" aria-label="'+(step<0?'上移':'下移')+title+'" '+(!entries[i+step]?'disabled':'')+'>'+(step<0?'↑':'↓')+'</button>').join('')+'</div>').join('')
  const visible=entries.filter(x=>x.shown)
  area.querySelector('.navSample div').innerHTML=visible.map(x=>'<span>'+icon(x.id)+x.title+'</span>').join('')
  area.querySelector('[role=status]').textContent='显示 '+visible.length+' / '+entries.length+' 个入口'
 }
 rows.onclick=e=>{
  const b=e.target.closest('[data-step]');if(!b)return
  const key=b.closest('[data-item]').dataset.item,delta=+b.dataset.step
  if(delta){
   const keys=model.rows(state).map(x=>x.id),other=keys[keys.indexOf(key)+delta]
   const i=state.order.indexOf(key),j=state.order.indexOf(other)
   if(j<0)return
   state.order[i]=other;state.order[j]=key
  }else if(state.visible.has(key))state.visible.delete(key);else state.visible.add(key)
  draw()
  const row=rows.querySelector('[data-item="'+key+'"]')
  ;(row.querySelector('[data-step="'+delta+'"]:enabled')||row.querySelector('button:enabled')).focus()
 }
 area.querySelector('#resetOrder').onclick=()=>{state=model.read(true);draw()}
 area.querySelector('#cancelOrder').onclick=close
 area.querySelector('#commitOrder').onclick=()=>{const restoreCards=isReduced()&&page==='home',undo=model.save(state);close();if(restoreCards)landing();toast('已保存导航',undo)}
 draw()
}
function createEvent({area,close,model}){
 area.innerHTML='<div class="writeGrid"><form class="editor"><label>事项<input required maxlength="80" name="subject" placeholder="例如，核对项目笔记来源"></label><div class="eventWhen"><label>日期<input type="date" name="date" required min="2026-12-01" max="2026-12-31" value="'+model.initial+'"></label><label>时间<input type="time" name="time" required value="14:00"></label></div><div class="taskFoot"><small>演示范围为 2026 年 12 月</small><button class="primary" type="submit">添加日程</button></div></form><section class="writeInfo"><h3>当天安排</h3><div aria-live="polite"></div></section></div>'
 const form=area.querySelector('form'),{subject,date,time}=form.elements
 function sync(){
  const valid=date.validity.valid
  const list=valid?model.list(date.value):[]
  area.querySelector('.writeInfo div').innerHTML=!valid?'请选择 12 月的日期':list.map(x=>'<p><b>'+esc(x.time)+'</b>　'+esc(x.title)+'</p>').join('')||'<p>当天暂无日程</p>'
  form.querySelector('button').disabled=!subject.value.trim()||!form.checkValidity()
 }
 form.oninput=()=>{
  area.closest('#memoryTask').dataset.dirty=String(!!subject.value||date.value!==model.initial||time.value!=='14:00')
  sync()
 }
 form.onsubmit=e=>{
  e.preventDefault()
  if(!subject.value.trim()||!form.reportValidity())return
  const undo=model.add(date.value,time.value,subject.value.trim());close();toast('已添加日程',undo)
 }
 sync();subject.focus({preventScroll:true})
}
function previewImport({area,close,model}){
 const entries=model.inspect(),add=entries.filter(x=>!x.prior).length
 area.innerHTML='<div class="taskIntro"><h2>导入到星河笔记</h2><small>离线示例包</small></div><p>同名或相同路径的笔记会跳过，已有内容保持不变。</p>'+
 entries.map(({incoming,prior})=>'<section class="importLine"><div class="taskIntro"><h3>'+esc(incoming.title)+'</h3><small>'+(prior?'跳过 · 保留原文':'新增')+'</small></div><div class="importCompare"><div><small>示例包 · '+esc(incoming.path)+'</small><p>'+esc(incoming.excerpt)+'</p></div>'+(prior?'<div><small>记忆库 · '+esc(prior.path)+'</small><p>'+esc(prior.excerpt)+'</p></div>':'')+'</div></section>').join('')+
 '<div class="taskFoot"><small>新增 '+add+' 篇 · 跳过 '+(entries.length-add)+' 篇</small><button class="bare">取消</button><button class="primary" '+(!add?'disabled':'')+'>导入 '+add+' 篇</button></div>'
 area.querySelector('.bare').onclick=close
 area.querySelector('.primary').onclick=()=>{
  if(!confirmMemoryWrite(area.querySelector('.primary'),'导入 '+add+' 篇'))return
  const undo=model.commit()
  close()
  if(undo)toast('已导入 '+add+' 篇，跳过 '+(entries.length-add)+' 篇',undo)
 }
}
