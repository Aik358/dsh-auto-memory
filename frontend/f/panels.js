// Host-specific panels can be supplied as views. The default renders only
// adapter results and never accesses files, credentials or a debug console.
function ReadPanel({load,children}) {
  const result = useIter5Data(load,[])
  if (result.loading) return h(Loading)
  if (result.error || !result.data || result.data.ok===false)
    return h(Iter5Error,{error:result.error || result.data?.error || '暂时无法读取',retry:result.retry})
  return children(result.data)
}
function Iter5Conflicts() {
  return h(ReadPanel,{load:iter5Ops.conflicts},data=>{
    const pending = data.pending || []
    return iter5FlowPanel('偏好冲突',pending.length ? pending.map((item,i)=>
      iter5FlowRow(item.title || item.key || '待核对偏好',item.summary || item.reason || '',null,{key:item.id || i}))
      : h('p',null,'没有待核对的偏好'))
  })
}
function Iter5Stats() {
  return h(ReadPanel,{load:()=>iter5Ops.statistics(false)},data=>{
    const channels = data.stats?.channels || {}
    const names = {model:'模型调用',inject:'记忆投递',shadow:'唤回观察'}
    const rows = Object.entries(channels).map(([id,channel])=>
      iter5FlowRow(channel.label || names[id] || id,channel.hint,
        h('strong',null,Number.isFinite(channel.events) ? channel.events+' 次' : '—'),{key:id}))
    return iter5FlowPanel('用量统计',data.enabled===false ? '未启用统计' :
      rows.length ? rows : '暂无统计记录')
  })
}

function renderIter5Maintenance(props,state,indexHealth,tabs) {
  const views = {backup:'exportPack',import:'importPack',diagnostics:'diagnostics'}
  const Panel = iter5Services.view(views[state.mode])
  return h('div',{className:'am-flow am-maintenance'},
    iter5Available('stats') && iter5FlowAction(props.actionHost,'用量统计',()=>props.onNav('stats'),'stats'),
    h('div',{className:'am-recall-bar',role:'group','aria-label':'备份维护'},
      tabs.map(([id,text])=>h('button',{key:id,'data-flow-tab':id,'aria-pressed':state.mode===id,
        disabled:state.busy || (id!=='index' && !iter5Services.view(views[id])),
        onClick:()=>state.choose(id)},text))),
    state.msg && h('p',{role:'status'},state.msg),
    state.mode==='index' ? indexHealth() : Panel && h(Panel,{key:state.mode,scope:iter5Services.scope()}))
}
function Iter5Storage(props) {
  const [mode,choose] = useState('index')
  const [file,setDelFile] = useState(''), [id,setDelId] = useState('')
  const [msg,report] = useState(''), [busy,setBusy] = useState(false)
  const lock = useRef(false)
  const scan = useIter5Data(()=>mode==='index'?iter5Reads.storage():null,[mode])
  async function act(action,input,done) {
    if (lock.current || !iter5Ops.supports('indexChange')) return
    if (action==='delete' && !window.confirm('确认删除 '+input.memoryId+'？此操作无法撤销。')) return
    lock.current=true
    setBusy(true)
    report('')
    try {
      const result = await iter5Ops.indexChange({...input,action})
      if (result?.ok!==true || result.error || result.results?.some(row=>!row.ok))
        throw Error(result?.error || '操作未全部完成，请核对索引状态。')
      done?.()
      report('已完成')
      scan.retry()
    } catch (e) {report(e.message)}
    finally {lock.current=false;setBusy(false)}
  }
  return iter5Maintenance(props,{
    mode,scan,act,busy,msg,delFile:file,setDelFile,delId:id,setDelId,
    choose(next) {if (!lock.current) {choose(next);report('');setDelId('');setDelFile('')}}
  })
}
