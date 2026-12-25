// Local drafts survive panel switches but never leave the offline demo.
const noteDraft={title:'',text:''}
let reflectionDraft=null
const taskPages={
 append:{title:'追加笔记',render:writeNote},
 reflect:{title:'撰写反思',render:writeNote},
 summary:{title:'工作区总结',render:workspaceSummary},
 conflict:{title:'偏好冲突',render:comparePreferences},
 orderNav:{title:'编辑导航',render:editNavigation,model:taskModel.navigation},
 newEvent:{title:'添加日程',render:createEvent,model:taskModel.schedule},
 preview:{title:'导入预览',render:previewImport,model:taskModel.transfer}
}
function orderNav(){
 openTask('orderNav')
}
function conflict(){openTask('conflict')}
function openTask(kind){
 const spec=taskPages[kind]
 if(!spec)throw new Error('Unknown task '+kind)
 if(dialog.open)dialog.close()
 dismissFlyouts()
 const previous=activePanel()
 if(previous?.dataset.kind===kind){previous.querySelector('h1').focus({preventScroll:true});return}
 if(resumeCaller('memoryTask',kind))return
 const backLabel=previous?.id==='directoryPage'?'全部功能':taskPages[previous?.dataset.kind]?.title
 const panel=document.createElement('section')
 panel.id='memoryTask';panel.dataset.kind=kind
 panel.innerHTML='<div class="pagePath" role="navigation" aria-label="页面路径">'+
 (page==='home'?'':btn('pathHome',names.home,'','bare')+'<span>›</span>')+
 '<button type="button" class="bare taskBack">'+(backLabel||(page==='library'&&reading?'笔记正文':names[page]))+'</button><span>›</span><h1 tabindex="-1">'+spec.title+'</h1></div><div class="taskArea"></div>'
 const closeTask=mountPanel(panel)
 const area=panel.querySelector('.taskArea')
 panel.querySelector('.taskBack').onclick=()=>{if(canLeaveEditor(false))closeTask()}
 panel.querySelector('h1').focus({preventScroll:true})
 spec.render({kind,area,model:spec.model?.(),close:closeTask})
}
const action=(id,label)=>'<button type="button" class="primary" id="'+id+'">'+label+'</button>'
function comparePreferences({area}){
  const choices=[['自动收起','项目约定','PROJECT.md','窄窗口优先显示正文，需要导航时手动展开。'],['始终展开','用户偏好','MEMORY.md','保持导航可见，方便在笔记和日程之间切换。']]
  let choice=resolved
  area.innerHTML='<h2>窗口变窄时，导航应该怎么显示？</h2><p>两条示例偏好不同。选择只记录在本次演示中，不会改动原文或切换布局。</p>'+
   '<div class="choiceGrid">'+choices.map(([v,source,file,reason],i)=>'<label><span><input type="radio" name="prefChoice" value="'+v+'" '+(choice===v?'checked':'')+'>'+v+'</span><p>'+reason+'</p><small>'+source+' · '+file+'</small></label>').join('')+'</div>'+
   '<div class="taskFoot"><small role="status"></small><button id="undoChoice" class="bare">撤销选择</button>'+action('commitChoice','确认选择')+'</div>'
  function refresh(){
   $('#commitChoice').disabled=!choice||choice===resolved
   $('#undoChoice').hidden=!resolved
   area.querySelector('[role=status]').textContent=resolved?'已记录选择「'+resolved+'」':'尚未处理'
   const link=$('#noteTools [data-a=conflict]')
   if(link)link.textContent=resolved?'偏好已处理':'偏好冲突 · 1'
  }
  area.onchange=e=>{choice=e.target.value;refresh()}
  $('#commitChoice').onclick=()=>{resolved=choice;refresh()}
  $('#undoChoice').onclick=()=>{resolved=choice='';area.querySelectorAll('input').forEach(x=>x.checked=false);refresh()}
  refresh();return
 }
// Reuse the initiating control, never open a second modal. Edits invalidate approval.
function confirmMemoryWrite(button,label){
 if(!policy.confirm)return true
 if(button.dataset.verifyWrite){clearWritePrompt();return true}
 clearWritePrompt()
 const original=button.innerHTML
 button.dataset.verifyWrite='true'
 button.textContent='确认'+label
 const cancel=document.createElement('button')
 cancel.className='bare cancelWrite';cancel.type='button';cancel.textContent='取消'
 button.after(cancel)
 const reset=()=>{
  button.innerHTML=original
  delete button.dataset.verifyWrite
  cancel.remove()
  document.removeEventListener('input',reset,true)
  document.removeEventListener('click',outside,true)
  clearWritePrompt=()=>{}
 }
 const outside=e=>{if(!button.contains(e.target))reset()}
 document.addEventListener('input',reset,true)
 document.addEventListener('click',outside,true)
 clearWritePrompt=reset
 return false
}
let clearWritePrompt=()=>{}
function workspaceSummary({area}){
  const groups=[['星河笔记','阅读与导航','完成窄屏阅读走查，保留列表筛选和返回位置。','验证长笔记换行，确认引用可追溯。',0],['设计规范','导航表达','统一导航名称与图标，保留紧凑模式。','核对不同窗口下的文字和图标。',2],['资料归档','来源整理','核对项目笔记中的引用，保留已有原文。','补齐缺少依据的笔记来源。',4]]
  area.innerHTML='<div class="taskIntro"><h2>最近的工作进展</h2><small>3 个工作区 · 演示摘要</small></div><div class="workspaceGrid">'+groups.map(([name,title,progress,next,i])=>'<section><small>'+name+'</small><h3>'+title+'</h3><p>'+progress+'</p><strong>下一步</strong><p>'+next+'</p><details><summary>相关笔记</summary><b>'+esc(docs[i][0])+'</b><p>'+esc(docs[i][5][1])+'</p></details></section>').join('')+'</div>'
  area.querySelectorAll('details').forEach((detail,n)=>{
   const i=groups[n][4]
   detail.insertAdjacentHTML('beforeend',btn('doc:'+i,'阅读笔记','right','bare'))
   detail.querySelector('button').onclick=e=>{
    e.stopPropagation()
    const y=main.scrollTop
    openDoc(i)
    fromTask={key:'home',label:'工作区总结',summary:n,y}
   }
  })
  return
 }
function writeNote({kind,area}){
 const reflect=kind==='reflect'
 const logs=docs.filter(d=>d[1]==='每日日志').slice(0,2)
 const existing=docs.find(d=>d[4]==='reviews/demo.md')
 if(reflect)reflectionDraft??={title:'阅读与来源走查',text:existing?.[5][1]||'窄屏下优先显示笔记列表，阅读结束后返回原位置。引用缺少依据时，只保留已有摘要。'}
 const model=reflect?reflectionDraft:noteDraft
 const refs=reflect?logs:[]
 area.innerHTML='<div class="writeGrid"><section class="editor">'+
 '<label>标题<input id="title" maxlength="60" placeholder="给笔记起个名字"></label>'+
 '<label>'+(reflect?'反思草稿':'笔记内容')+'<textarea id="text" placeholder="记录需要保留的内容"></textarea></label>'+
 '<div class="taskFoot"><small id="writeState" role="status"></small>'+action('saveEntry',reflect?(existing?'更新反思':'保存反思'):'保存笔记')+'</div></section>'+
 (reflect?'<section class="writeInfo"><h3>参考日志</h3>'+
 '<p>这里是预填的示例草稿。可对照两篇日志修改，演示不会调用模型。</p>'+refs.map(d=>'<details><summary>'+esc(d[0])+'</summary><small>'+esc(d[2])+'</small><p>'+esc(d[5][1])+'</p></details>').join('')+
 '<small>草稿与保存内容仅在本次演示保留，刷新后清空。</small></section>':'')+'</div>'
 if(!reflect){

  area.querySelector('.editor').insertAdjacentHTML('afterbegin','<div class="writeLocation"><strong>星河笔记 · 项目笔记</strong><small>仅保存在本次演示，刷新后清空</small></div>')
 }
 function sync(){
  $('#saveEntry').disabled=!model.title.trim()||!model.text.trim()
  $('#writeState').textContent=model.text.trim().length+' 字'+(!model.title.trim()?' · 请填写标题':!model.text.trim()?' · 请填写内容':'')
 }
 for(const id of ['title','text']){
  const input=area.querySelector('#'+id)
  input.value=model[id]
  input.oninput=()=>{model[id]=input.value;sync()}
 }
 sync()
 $('#saveEntry').onclick=()=>{
  if(!confirmMemoryWrite($('#saveEntry'),reflect?'保存反思':'保存笔记'))return
  const record=[model.title.trim(),reflect?'反思':'项目笔记','刚刚',reflect?'skills':'note',reflect?'reviews/demo.md':'演示草稿',[reflect?'结论':'笔记内容',model.text.trim()]]
  const i=existing&&reflect?docs.indexOf(existing):docs.length
  noteChanged(record,reflect?(existing?'更新反思':'保存反思'):'追加笔记',docs[i])
  docs[i]=record
  if(!reflect)noteDraft.title=noteDraft.text=''
  tab='全部';filter='';fromTask=null
  openDoc(i)
  toast((reflect?'反思':'项目笔记')+'已保存到本次演示')
 }
}
