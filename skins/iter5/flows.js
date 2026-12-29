    // F V1.1 studio/workflows.js and full.js. Shared row, panel and page actions.
    function iter5FlowPanel(title, body, extra) {
      return h('section',{className:'am-flow-list'},
        h('header',null,h('h2',null,title),extra),body)
    }
    function iter5FlowRow(title, detail, actions, props) {
      return h('div',Object.assign({className:'am-flow-row'},props),
        h('div',null,h('strong',null,title),detail && h('p',null,detail)),
        actions && h('div',{className:'am-flow-actions'},actions))
    }
    function iter5FlowTabs(title, entries, selected, choose, disabled) {
      return h('div',{className:'am-recall-bar',role:'group','aria-label':title},
        entries.map(function(pair){
          return h('button',{key:pair[0],'data-flow-tab':pair[0],disabled:!!disabled,
            'aria-pressed':selected===pair[0],onClick:function(){choose(pair[0])}},pair[1])
        }))
    }
    function iter5FlowAction(host, text, onClick, id) {
      var action = h('button',{'data-flow-action':id,onClick:onClick},text)
      return host && createPortal ? createPortal(action,host) : action
    }
    function Iter5Continue(props) {
      var external = controller.panelTab()==='connect' && iter5Ops.supports('sources')
      var view = useState(external?'external':'task'), started = useState(!external)
      var part = useState(''), chosen = useState(''), draft = useState(''), copied = useState('')
      var status = useState(''), running = useState(false), failure = useState('')
      var lock = useRef(false), alive = useRef(true), identity = iter5Identity()
      var result = useIter5Data(function(){return started[0]?iter5Reads.handoff():null},[started[0],props.nonce])
      var data = result.data || {}, water = data.waterLevel
      var known = water && water.modelKnown!==false && water.window>0 && Number.isFinite(water.ratio) && water.ratio>=0
      var plan = String(data.plan || '').trim()
      var heading = /^#{1,3}\s+(.+)$/m.exec(plan)
      var ledgers = data.ledgers || [], versions = data.planVersions || []
      var file = useIter5Data(function(){return chosen[0]?iter5Reads.handoff(chosen[0]):null},[chosen[0],props.nonce])
      var notes = useIter5Data(function(){return part[0]==='notes'?iter5Reads.library():null},[part[0]==='notes',props.nonce])
      useEffect(function(){alive.current=true;return function(){alive.current=false}},[])
      function current() { return alive.current && identity===iter5Identity() }
      function progress(message){if(current())status[1](message)}
      function switchView(next){
        if(lock.current) return
        if(next==='task') started[1](true)
        view[1](next)
      }
      async function copyDraft() {
        var text=draft[0]
        try {
          await navigator.clipboard.writeText(text)
          if(current())copied[1](text)
        } catch(e) {
          if(current())copied[1](null)
        }
      }
      async function continueNow() {
        if(lock.current) return
        if(draft[0].trim() && draft[0]!==copied[0] && !window.confirm(L('草稿不会随接续发送。仍要新建会话吗？','Your draft will not be sent. Create a session anyway?'))) return
        lock.current=true; running[1](true); failure[1](''); status[1]('')
        try {
          var answer=await iter5Ops.continueSession({onProgress:progress})
          if(!answer || answer.ok===false) throw Error(answer && answer.error || L('接续未完成','Continuation incomplete'))
          if(answer.sessionId && !answer.wsFallback) progress(L('已接续，可在会话列表查看。','Continuation available in your session list.'))
        } catch(e){if(current()){status[1]('');failure[1](e.message)}}
        finally{lock.current=false;if(current())running[1](false)}
      }
      var pending = !!draft[0].trim() && draft[0]!==copied[0]
      if(view[0]!=='task') {
        return h('div',{className:'am-flow am-subtask','data-i5-dirty':String(pending)},
          iter5FlowAction(props.actionHost,L('‹ 返回接续','‹ Back to handoff'),function(){switchView('task')},'back'),
          view[0]==='external' ? h(Iter5External,{nonce:props.nonce}) : h(iter5Services.view('plan'),{nonce:props.nonce}))
      }
      if(result.error) return h(Iter5Error,{error:result.error,retry:result.retry})
      if(!result.data) return h(Loading)
      function expand(key) {
        part[1](part[0]===key?'':key)
        chosen[1]('')
      }
      function disclosure(key,title,summary,body) {
        var open = part[0]===key
        return h('div',{className:'am-flow-part'},
          iter5FlowRow(title,summary,h('button',{'data-part':key,'aria-expanded':open,onClick:function(){expand(key)}},
            open?L('收起','Close'):L('查看','View'))),
          open && h('div',{className:'am-part-body'},body))
      }
      function records(group,kind) {
        return group.map(function(item){
          var active=chosen[0]===item.name
          return h('div',{key:kind+item.name},
            h('button',{'data-material':item.name,'aria-expanded':active,onClick:function(){chosen[1](active?'':item.name)}},
              kind,' · ',iter5LedgerTitle(item.name)),
            active && (file.error ? h(Iter5Error,{error:file.error,retry:file.retry}) : file.loading ? h(Loading) :
              h(Iter5Document,{text:file.data && file.data.text || L('暂无正文','No content')})))
        })
      }
      var materialCount = ledgers.length + versions.length
      var workspace = data.ws ? pathName(data.ws) : data.wsBound===false ? L('会话未绑定工作区','No workspace bound') : L('当前工作区','Current workspace')
      var summary = plan.replace(/^#{1,3}\s+.*$/m,'').trim().split('\n')[0].replace(/^[-*] /,'')
      var next = h('div',{'data-i5-dirty':String(pending)},
        h('p',{className:'am-flow-hint'},workspace,summary?' · '+summary.slice(0,110)+(summary.length>110?'…':''):''),
        h('label',{className:'am-next-step'},L('接下来要做什么','What comes next?'),
          h('textarea',{rows:4,maxLength:1500,value:draft[0],placeholder:L('写下下一步，复制后粘贴到对话。','Write the next step, then copy it into chat.'),
            onChange:function(e){draft[1](e.target.value);if(copied[0]===null)copied[1]('')}})),
        h('div',{className:'am-draft-foot'},
          h('small',{role:'status'},copied[0]===null?L('复制失败，请选中文字手动复制。','Select and copy the draft manually.'):
            copied[0] && copied[0]===draft[0]?L('已复制，可粘贴到对话。','Copied. Paste into chat.'):L('草稿只在本页保留，不自动发送。','Local draft only. Nothing is sent.')),
          h('button',{'data-copy-draft':'',disabled:!draft[0].trim(),onClick:copyDraft},L('复制草稿','Copy draft'))),
        iter5FlowRow(L('新会话接续','Continue in a new session'),L('停止当前回合，新建会话并投递交接材料，不含草稿。','Stops this turn and sends handoff material to a new session. Excludes your draft.'),
          h('button',{className:'i5-primary','data-continue':'',disabled:running[0] || !iter5Ops.supports('continueSession'),onClick:continueNow},running[0]?L('接续中…','Continuing…'):L('一键接续','Continue'))),
        status[0] && h('p',{role:'status'},status[0]),failure[0] && h(Iter5Error,{error:failure[0]}))
      var refs = h('div',null,
        plan ? disclosure('plan',L('当前计划','Current plan'),L('查看完整白板原文','Read the full plan'),h(Iter5Document,{text:plan})) :
          iter5FlowRow(L('当前计划','Current plan'),L('暂无计划，仍可手动整理下一步。','No plan yet. You can still draft your next step.')),
        materialCount>0 && disclosure('history',L('交接记录','Handoff history'),
          L(ledgers.length+' 份账本 · '+versions.length+' 份历史计划',ledgers.length+' ledgers · '+versions.length+' plans'),
          h(React.Fragment,null,records(ledgers,L('账本','Ledger')),records(versions,L('计划','Plan')))),
        iter5FlowRow(L('外部来源','External sources'),L('接入其他工具的记忆与简报','Manage external memory and briefs'),
          h('button',{'data-part':'external',disabled:running[0] || !iter5Ops.supports('sources'),onClick:function(){switchView('external')}},L('管理','Manage'))),
        h('div',{className:'am-meter'},L('会话上下文','Context usage'),h('strong',null,known?Math.round(water.ratio*100)+'%':L('暂无计量','Not measured'))),
        known && h('progress',{value:Math.min(1,water.ratio),max:1,'aria-label':L('会话上下文','Context usage')}))
      var related = part[0]==='notes'
      return h('div',{className:'am-flow am-handoff'},
        iter5FlowPanel(heading?heading[1]:L('当前任务','Current task'),next),
        iter5FlowPanel(L('交接材料','Handoff materials'),refs,
          h('button',{'data-part':'board',disabled:running[0] || !iter5Services.view('plan'),onClick:function(){switchView('board')}},L('白板与接续设置','Board & settings'))),
        data.wsBound!==false && iter5Available('library') && h('section',{className:'am-flow-list am-related'},
          h('header',null,h('h2',null,L('工作区笔记','Workspace notes')),
            h('button',{'data-part':'notes','aria-expanded':related,onClick:function(){expand('notes')}},related?L('收起','Close'):L('查看笔记','View notes'))),
          related && (notes.error?h(Iter5Error,{error:notes.error,retry:notes.retry}):notes.loading?h(Loading):
            h(Iter5WorkspaceNotes,{data:notes.data,onNav:props.onNav}))))
    }
    function Iter5WorkspaceNotes(props) {
      var rows = (props.data && props.data.rows || []).filter(function(r){return r.scope==='project'}).slice(0,3)
      return rows.length ? rows.map(function(row){
        return iter5FlowRow(row.label,row.path.split(/[\\/]/).pop(),
          h('button',{onClick:function(){props.onNav('library',{path:row.path})}},L('阅读 →','Read →')),{key:row.path})
      }) : h('p',{className:'am-flow-hint'},L('暂无项目笔记或日志。','No project notes or logs yet.'))
    }
