    // F V1.1 collection. Directory filters are local. Only an explicitly selected
    // file (or the initial preview) is fetched. Full-text search stays in Iter5Search.
    var Iter5LibraryText = typeof React.memo === 'function' ? React.memo(Iter5Document) : Iter5Document
    function Iter5Memory(props) {
      var intent = props.intent || {}
      var hostTab = controller.panelTab()
      var toolsEnabled = {search:iter5Ops.supports('search'),conflicts:iter5Ops.supports('conflicts'),
        reflections:iter5Ops.supports('reflect'),logs:!!iter5Services.view('logs'),append:iter5Ops.supports('submitDraft')}
      var initial = hostTab === 'search' && toolsEnabled.search ? 'search' : hostTab === 'conflicts' && toolsEnabled.conflicts ? 'conflicts' :
        iter5NoteDrafts[iter5Identity()] ? 'append' : 'browse'
      var task = useState(initial), menu = useState(false), trigger = useRef(null)
      var query = useState(''), category = useState(intent.category || (hostTab==='reflections' ? 'reflections' : intent.scope==='user'?'user':'all'))
      var project = useState(intent.scope==='project'), reading = useState(!!intent.path)
      var selected = useState(intent.path || ''), list = useRef(null)
      var visited = useState(initial==='browse' || initial==='append')
      var catalog = useIter5Data(function(){ return visited[0] ? iter5Reads.library() : null },[visited[0],props.nonce])
      var data = catalog.data, rows = data ? data.rows : []
      var term = query[0].trim().toLowerCase()
      var categories = [
        ['all', L('全部','All')], ['notes', L('项目笔记','Notes')], ['logs', L('日志','Logs')],
        ['reflections', L('反思','Reflections')], ['user', L('用户偏好','Preferences')]
      ]
      function belongs(row) {
        return (category[0]==='all' || row.kind===category[0]) && (!project[0] || row.scope==='project')
      }
      var scoped = rows.filter(belongs)
      var matches = term ? scoped.filter(function(row){ return (row.label+' '+row.path).toLowerCase().includes(term) }) : scoped
      var selectedRow = scoped.find(function(row){return row.path===selected[0]}) || scoped[0]
      var chosen = matches.includes(selectedRow) ? selectedRow : null
      var path = selectedRow && selectedRow.path
      var file = useIter5Data(function(){return iter5Reads.file(data,path)},[path,props.nonce])
      var badge = useIter5Data(function(){
        return !toolsEnabled.conflicts || task[0]==='conflicts' ? null : iter5Ops.conflicts()
      },[task[0]==='conflicts',props.nonce])
      var pending = Number(badge.data && badge.data.pendingCount) || 0
      var tasks = {
        search:L('检索记忆','Search memory'),conflicts:L('冲突处置','Conflicts'),
        reflections:L('生成反思','Generate reflection'),logs:L('原始日志与长期规则','Log tools')
      }
      function open(id) {
        menu[1](false)
        if (id==='browse' || id==='append') visited[1](true)
        task[1](id)
      }
      function closeMenu() {
        menu[1](false)
        if (trigger.current) trigger.current.focus()
      }
      useEffect(function(){
        if (!menu[0]) return
        var button = trigger.current
        if (!button) return
        var controls = button.parentElement
        function outside(e) { if (!controls.contains(e.target)) menu[1](false) }
        function escape(e) {
          if (e.key==='Escape') {e.preventDefault(); e.stopPropagation(); closeMenu()}
        }
        document.addEventListener('pointerdown',outside,true)
        document.addEventListener('focusin',outside,true)
        controls.addEventListener('keydown',escape)
        return function(){
          document.removeEventListener('pointerdown',outside,true)
          document.removeEventListener('focusin',outside,true)
          controls.removeEventListener('keydown',escape)
        }
      },[menu[0]])
      function tools() {
        if (task[0]==='append' && !catalog.error) return null
        if (task[0]!=='browse') return h('button',{className:'am-to-shelf',onClick:function(){open('browse')}}, L('‹ 返回目录','‹ Back to list'))
        return h('div',{className:'am-note-actions'},
          h('button',{ref:trigger,'data-note-menu':'','aria-label':L('笔记操作','Note actions'),'aria-expanded':menu[0],onClick:function(){menu[1](!menu[0])}},
            h('span',{className:'am-tools-text'},L('笔记操作','Tools')), pending>0 && h('span',{'data-i5-conflict-dot':'',title:tasks.conflicts},pending)),
          menu[0] && h('div',{className:'am-note-menu'},Object.keys(tasks).map(function(id){
            return h('button',{key:id,'data-note-tool':id,disabled:!toolsEnabled[id],onClick:function(){open(id)}},tasks[id],id==='conflicts' && pending>0?' · '+pending:'')
          })),
          h('button',{className:'i5-primary','data-note-append':'','aria-label':L('追加笔记','Append note'),title:L('追加笔记','Append note'),disabled:!data || !toolsEnabled.append || !data.notesPath || !iter5Services.scope().sessionId,onClick:function(){open('append')}},
            iter5NavIcon('add'),h('span',null,L('追加笔记','Append note'))))
      }
      function highlight(value) {
        var text = String(value || ''), i = term ? text.toLowerCase().indexOf(term) : -1
        if (i<0) return text
        return h(React.Fragment,null,text.slice(0,i),h('mark',null,text.slice(i,i+term.length)),text.slice(i+term.length))
      }
      function kind(row) {
        var type = categories.find(function(item){return item[0]===row.kind})
        return type ? type[1] : row.kind
      }
      function startList(){
        reading[1](false)
        if (list.current) list.current.scrollTop=0
      }
      function reset() {
        query[1](''); category[1]('all'); project[1](false); startList()
      }
      function scopeName(row) {return row.scope==='user'?L('用户级','User'):L('本项目','Project')}
      function entry(row) {
        var name = row.path.split(/[\\/]/).pop()
        return h('button',{key:row.path,className:'am-note-row',title:row.path,
          'aria-pressed':chosen===row,onClick:function(){selected[1](row.path); reading[1](true)}},
          h('span',{className:'noteTitle'},h('b',null,highlight(row.label)),h('small',null,fmtSize(row.size))),
          h('span',{className:'entryMeta'},iter5NavIcon(row.kind==='logs'?'calendar':row.kind==='reflections'?'skills':'library'),
            row.label===kind(row)?scopeName(row):kind(row),h('span',{className:'snippet'},highlight(name))))
      }
      function pane() {
        return h('section',{className:'catalogPane','aria-label':L('笔记目录','Note catalog')},
          h('label',{className:'queryBox'},iter5NavIcon('search'),h('input',{type:'search',
            'aria-label':L('筛选记忆文件','Filter memory files'),placeholder:L('搜索标题或路径','Filter titles or paths'),
            value:query[0],onChange:function(e){query[1](e.target.value);startList()}})),
          h('div',{className:'kindBar',role:'group','aria-label':L('记忆分类','Category')},categories.map(function(item){
            return h('button',{key:item[0],'data-kind':item[0],'aria-pressed':category[0]===item[0],
              onClick:function(){category[1](item[0]);if(item[0]==='user')project[1](false); startList()}},item[1])
          })),
          h('div',{className:'items',ref:list}, matches.length ? matches.map(entry) :
            h('p',null,rows.length?L('没有匹配的笔记','No matches'):L('暂无记忆记录','No memory yet')),
            term && toolsEnabled.search && h('button',{className:'am-search-more',onClick:function(){open('search')}},L('在记忆中检索','Search memory'),' →')),
          h('div',{className:'matchInfo'},h('small',{'aria-live':'polite'},matches.length+L(' 篇',' files')),
            h('button',{'aria-pressed':project[0],onClick:function(){
              if(category[0]==='user')category[1]('all')
              project[1](!project[0]); startList()
            }},L('仅本项目','Project only')),
            (term || category[0]!=='all' || project[0]) && h('button',{onClick:reset},L('重置','Reset'))))
      }
      function article() {
        return h('article',{className:'am-reader',key:chosen?chosen.path:'empty',tabIndex:0,'aria-label':L('笔记正文','Note content')},
          h('button',{className:'am-back-list',onClick:function(){reading[1](false)}},L('‹ 返回列表','‹ Back to list')),
          !chosen ? h('p',{className:'i5-muted'},matches.length?L('选择一篇笔记开始阅读','Select a note to read'):
            rows.length?L('试试其他关键词，或重置筛选。','Try a different filter.'):!toolsEnabled.append ? L('当前仅供阅读。','Read only.') : L('可从右上角追加项目笔记。','Use Append note to get started.')) :
          h('div',{className:'paperText'},h('h2',null,highlight(chosen.label)),
            h('div',{className:'entryMeta'},iter5NavIcon('library'),
              chosen.label!==kind(chosen) && h('span',null,kind(chosen),' · '),scopeName(chosen),
              h('span',null,'· ',fmtSize(chosen.size))),
            file.error ? h(Iter5Error,{title:L('读取失败','Read failed'),error:file.error,retry:file.retry}) :
            file.loading ? h(Loading) : h(Iter5LibraryText,{text:file.data && file.data.content || L('文件暂无内容。','This file is empty.')}),
            h('footer',null,L('文件来源　','Source  '),highlight(file.data && file.data.path || chosen.path))))
      }
      function body() {
        if (task[0]==='search') return h(Iter5Search,{nonce:props.nonce,intent:{query:term?query[0].trim():intent.query}})
        if (task[0]==='conflicts') return h(Iter5Conflicts,{nonce:props.nonce})
        if (task[0]==='logs') return h(iter5Services.view('logs'))
        if (task[0]==='reflections') return h(Iter5History,{kind:'reflections',nonce:props.nonce,actionOnly:true,onGenerated:catalog.retry})
        if (catalog.error) return h(Iter5Error,{error:catalog.error,retry:catalog.retry})
        if (!data) return h(Iter5MemoryLoading)
        if (task[0]==='append') return h('section',{className:'i5-note-page'},
          h('h2',null,L('追加项目笔记','Append project note')),
          h(Iter5Note,{source:data.notesPath,sessionId:data.noteSessionId,onSaved:function(){
            // A second draft typed during the write still belongs to the editor.
            if (iter5NoteDrafts[iter5Identity()]) return
            reset(); selected[1](data.notesPath); reading[1](true); open('browse'); catalog.retry()
          },onClose:function(){open('browse')}}))
        return null
      }
      var actions = tools()
      return h('div',{className:'am-library','data-task':task[0]},
        actions && (props.actionHost && createPortal ? createPortal(actions,props.actionHost) : h('div',{className:'am-inline-actions'},actions)),
        data && h('div',{className:'am-shelf',hidden:task[0]!=='browse','data-reading':String(reading[0])},pane(),article()),
        body())
    }
