    // Frozen F V1.1 (541e6daf), workbench/app.js. Keep SVG geometry local to the client.
    var iter5NavPaths = {
      tuning: 'M7 6l-5 6 5 6m10-12 5 6-5 6M14 3l-4 18',
      menu: 'M3 4h18v16H3zM9 4v16',
      library: 'M4 5q4-3 8 0 4-3 8 0v15q-4-3-8 0-4-3-8 0zM12 5v15',
      home: 'M2 11l10-9 10 9M5 9v12h5v-7h4v7h5V9',
      handoff: 'M4 7h15l-4-4m4 4-4 4M20 17H5l4-4m-4 4 4 4',
      calendar: 'M3 5h18v16H3zM3 10h18M7 3v4m10-4v4',
      skills: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
      recall: 'M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v6l3 2',
      team: 'M15 21v-3a6 5 0 0 0-12 0v3M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 3q4 1 3 7',
      stats: 'M4 20V9m8 11V3m8 17v-7',
      storage: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h1m-1 10h1',
      settings: 'M3 7h6m4 0h8M9 4v6h4V4zM3 17h11m4 0h3m-7-3v6h4v-6z',
      packs: 'M12 2l10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5',
      mindmap: 'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
      focus: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
      close: 'M5 5l14 14M19 5 5 19',
      theme: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
      add:'M12 4v16M4 12h16',
      fold: 'm11 6-6 6 6 6m7-12-6 6 6 6',
      directory: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
      refresh: 'M20 5v6h-6M20 11a8 8 0 1 0-1 5',
      restore: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5'
    }
    var ITER5_NAV_KEY = 'dsh-auto-memory.navigation.v1.1'
    // Observe breakpoints on the plugin surface, including when DSH opens its own sidebar.
    function iter5NavSpace(width) { return width < 981 ? 'drawer' : width < 1120 ? 'pinnable' : 'wide' }
    function iter5NavIcon(id) {
      return h('svg', { width:18, height:18, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', strokeWidth:1.7,
        strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true }, h('path', { d:iter5NavPaths[id] || iter5NavPaths.packs }))
    }
    function iter5NavigationPrefs(raw) {
      var list = iter5Routes.entries, ids = list.map(function (p) { return p.id })
      var order = Array.isArray(raw.order) ? raw.order.filter(function (id) { return ids.indexOf(id) >= 0 }) : []
      var hidden = list.filter(function (p) {
        return !p.required && (order.indexOf(p.id) < 0 || !Array.isArray(raw.hidden) ? p.unlisted : raw.hidden.indexOf(p.id) >= 0)
      }).map(function (p) { return p.id })
      return { order:Array.from(new Set(order.concat(ids))), hidden:hidden,
        dock:['fixed','floating'].includes(raw.dock) ? raw.dock : 'auto',
        size:raw.size === 'compact' ? 'compact' : 'standard', folded:raw.folded === true,
        width:Math.max(172, Math.min(248, Number(raw.width) || 190)),
        compact:Math.max(138, Math.min(200, Number(raw.compact) || 146)) }
    }
    function iter5LoadNavigation() {
      try { return iter5NavigationPrefs(JSON.parse(localStorage.getItem(ITER5_NAV_KEY)) || {}) }
      catch (_) { return iter5NavigationPrefs({}) }
    }
    function useIter5Navigation(ctx) {
      var actionHost = useState(null), homeView = useState(iter5HomePreference)
      var prefs = useState(iter5LoadNavigation), draft = useState(null), trail = useState([])
      var popup = useState(''), trigger = useRef(null), drag = useRef(null), query = useState('')
      var editing = !!draft[0], config = draft[0] || prefs[0], screens = trail[0]
      var current = screens[screens.length-1] || ctx.page
      var floating = !editing && (ctx.focus || config.dock === 'floating' || ctx.space === 'drawer' || (config.dock === 'auto' && ctx.space !== 'wide'))
      var mode = editing ? 'compact' : config.folded ? 'icons' : config.size
      var width = editing ? 190 : mode === 'icons' ? 58 : mode === 'compact' ? config.compact : config.width
      var entries = config.order.map(function (id) { return iter5Routes.byId[id] })
      var pages = { directory:L('全部功能','All features'), appearance:L('外观设置','Appearance'), edit:L('编辑导航','Edit navigation') }
      function label(p) {
        if (p.id==='home' && homeView[0]==='diagnostics') return L('开发者工作台','Diagnostics')
        return L(p.zh,p.en)
      }
      function hint(p) {
        if (p.id==='home' && homeView[0]==='diagnostics') return L('用量 · 后台状态','Usage · Status')
        return L(p.hint,p.hintEn)
      }
      function selectHome(next) {
        if (!ctx.canLeave()) return
        homeView[1](next)
        try { localStorage.setItem(ITER5_HOME_KEY,next) } catch (_) {}
        if (popup[0]) dismiss()
      }
      function homeOptions() {
        return choices(L('首页视图','Home view'),'home',iter5HomeViews.map(function(item){
          return [item[0],L(item[1],item[2])]
        }),homeView[0],selectHome)
      }
      function shown(p) { return iter5Available(p) && !config.hidden.includes(p.id) }
      function save(next) {
        var clean = iter5NavigationPrefs(next)
        prefs[1](clean)
        try { localStorage.setItem(ITER5_NAV_KEY,JSON.stringify(clean)) } catch (_) {}
      }
      function update(patch) { save(Object.assign({},config,patch)) }
      function dismiss() {
        popup[1]('')
        if (trigger.current) trigger.current.focus()
      }
      function open(e, kind) {
        trigger.current = e.currentTarget
        popup[1](popup[0] === kind ? '' : kind)
      }
      useEffect(function () {
        if (!popup[0] || !ctx.root.current) return
        var first = ctx.root.current.querySelector('[data-am-popup] button:not(:disabled)')
        if (first) first.focus()
      }, [popup[0]])
      useEffect(function () { if (!floating && popup[0] === 'rail') dismiss() }, [floating])
      function reset() { trail[1]([]); popup[1](''); draft[1](null); query[1]('') }
      function go(id, back, options) {
        if (editing || (!pages[id] && !iter5Available(id)) || !ctx.canLeave()) return
        var next = back || (current === 'directory' && id !== 'directory' ? ['directory',id] : [id])
        if (!next.includes('directory')) query[1]('')
        if (id === 'edit') draft[1](prefs[0])
        if (!pages[id]) ctx.visit(id, options)
        else ctx.clearDraft()
        trail[1](next); popup[1]('')
      }
      function finish(commit) {
        if (commit) save(config)
        else if (JSON.stringify(config) !== JSON.stringify(prefs[0]) && !window.confirm(L('放弃导航修改？','Discard navigation changes?'))) return
        draft[1](null); trail[1](screens.slice(0,-1))
      }
      function toggle(p) {
        var hidden = shown(p) ? config.hidden.concat(p.id) : config.hidden.filter(function (id) { return id !== p.id })
        var next = Object.assign({},config,{hidden:hidden})
        if (editing) draft[1](next)
        else save(next)
      }
      function move(id, to) {
        var order = config.order.slice(), from = order.indexOf(id)
        if (from < 0 || to < 0 || to >= order.length || from === to) return
        order.splice(to,0,order.splice(from,1)[0])
        draft[1](Object.assign({},config,{order:order}))
      }
      function preview(p,i) {
        return h('button',{key:p.id,'data-preview':p.id, className:'navEditPreview '+(shown(p)?'isShown':'isHidden'),
          title:L('拖动排序，或 Alt + ↑ / ↓','Drag or press Alt + ↑ / ↓'),
          onKeyDown:function(e){ if (e.altKey && ['ArrowUp','ArrowDown'].includes(e.key)) {
            e.preventDefault(); move(p.id,config.order.indexOf(entries.filter(iter5Available)[i+(e.key==='ArrowUp'?-1:1)]?.id))
          }},
          onDragOver:function(e){if(drag.current) e.preventDefault()},
          onDrop:function(e){ e.preventDefault(); move(drag.current,config.order.indexOf(p.id)); drag.current=null }
        },h('span',{className:'navDragGrip',draggable:true,onDragStart:function(e){
          drag.current=p.id; e.dataTransfer.setData('text/plain',p.id); e.dataTransfer.effectAllowed='move'
        },onDragEnd:function(){drag.current=null}},'⠿'),iter5NavIcon(p.id),h('span',null,label(p)),
        p.required ? h('small',null,L('内置','Core')) : null)
      }
      function link(p) {
        return h('button',{key:p.id,'data-i5-nav':p.id,'data-a':p.id,title:label(p),
          'aria-label':label(p),'aria-current':current===p.id?'page':undefined,className:current===p.id?'on':'',
          onClick:function(){go(p.id,[p.id])}},iter5NavIcon(p.id),h('span',null,label(p),h('em',{className:'navHint'},hint(p))))
      }
      function action(id,icon,text) {
        return h('button',{'data-am-open':id,disabled:editing || (!pages[id] && !iter5Available(id)),'aria-label':text,title:text,className:current===id?'on':'',
          onClick:function(){go(id,id==='edit' ? (screens.length?screens:[current]).concat(id) : id==='directory'?[id]:undefined)}},iter5NavIcon(icon),h('span',null,text))
      }
      var rail = h('aside',{className:'am-rail'+(editing?' editingNavigation':''),hidden:floating && popup[0]!=='rail',
          'data-am-popup':floating && popup[0]==='rail'?'':undefined},
        h('nav',{className:'am-nav','aria-label':L('记忆导航','Memory navigation')}, editing ? entries.filter(iter5Available).map(preview) : entries.filter(shown).map(link)),
        h('div',{className:'navPrefs'},action('directory','directory',pages.directory),action('edit','settings',L('编辑','Edit'))))
      function iconButton(icon,text,click,props) {
        return h('button',Object.assign({'aria-label':text,title:text,onClick:click},props),icon ? iter5NavIcon(icon) : '•••')
      }
      var crumbIds = (current === 'home' ? [] : ['home']).concat(screens.slice(0,-1).filter(function (id) { return id !== 'home' }))
      function title(id) { return pages[id] || label(iter5Routes.byId[id]) }
      var bar = h('header',{className:'am-top'},
        h('div',{className:'brand'},
          h('button',{className:'railHome',disabled:editing,'aria-label':'Auto Memory',onClick:function(){go('home',['home'])}},
            h('span',{className:'logo'},iter5NavIcon('packs')),h('span',{className:'brandName'},'Auto Memory')),
          !editing && iconButton(floating?'menu':'fold',floating?L('打开导航','Navigation'):config.folded?L('展开导航','Expand'):L('折叠导航','Collapse'),
            function(e){ if(floating) open(e,'rail'); else update({folded:!config.folded}) },
            {className:'am-fold','aria-expanded':floating?popup[0]==='rail':!config.folded})),
        h('div',{className:'am-path'},crumbIds.map(function(id){
          return h('button',{key:id,disabled:editing,title:title(id),'aria-label':title(id),onClick:function(){go(id,id==='home'?['home']:screens.slice(0,screens.indexOf(id)+1))}},title(id),'  ›')
        }),h('h1',null,title(current))),
        h('div',{ref:actionHost[1],className:'am-page-slot'}),
        !editing && h('div',{className:'i5-page-actions'},
          (!pages[current] || ctx.focus) && iconButton(ctx.focus?'restore':'focus',ctx.focus?L('退出专注查看','Exit focus'):L('专注查看','Focus'),ctx.toggleFocus,{'aria-pressed':ctx.focus}),
          !pages[current] && iconButton('refresh',L('刷新当前页','Refresh'),ctx.refresh),
          iconButton(null,L('更多操作','More'),function(e){open(e,'more')},{'data-am-more':'','aria-expanded':popup[0]==='more'})))
      var more = popup[0]==='more' && h('div',{className:'am-more','data-am-popup':''},
        current==='home' && homeOptions(),
        action('appearance','theme',pages.appearance),action('settings','settings',title('settings')),
        iter5Available('tuning') && action('tuning','tuning',title('tuning')))
      function directory() {
        var filter = query[0].trim().toLowerCase()
        var tasks = filter && iter5Available('settings') ? iter5Preferences.search(filter) : []
        var matches = iter5Routes.entries.filter(function(p){
          return [label(p),hint(p),p.en,p.description].join(' ').toLowerCase().includes(filter)
        })
        matches.sort(function(a,b){return Number(iter5Available(b))-Number(iter5Available(a))})
        return h('section',{className:'am-directory'},
          h('div',{className:'am-options'},h('input',{type:'search',value:query[0],placeholder:L('搜索功能或设置','Find features or settings'),
            'aria-label':L('搜索功能或设置','Find features or settings'),onChange:function(e){query[1](e.target.value)}}),
            action('appearance','theme',pages.appearance),action('edit','settings',pages.edit)),
          h('div',{className:'am-directory-list'},matches.map(function(p){
            var available = iter5Available(p)
            return h('div',{key:p.id,'data-unavailable':!available || undefined},h('button',{'data-destination':p.id,disabled:!available,onClick:function(){go(p.id)}},
              iter5NavIcon(p.id),h('span',null,label(p),h('small',null,available ? hint(p) : L('当前数据源未提供','Unavailable from this provider')))),
              available && !p.required && iconButton(shown(p)?'close':'add',(shown(p)?L('从侧栏移除','Remove from sidebar'):L('加入侧栏','Add to sidebar'))+' · '+label(p),function(){toggle(p)}))
          }),tasks.map(function(hit){
            return h('div',{key:hit.field||hit.key},h('button',{'data-pref-hit':hit.key,onClick:function(){go(hit.page,null,{task:hit.key,field:hit.field})}},
              iter5NavIcon(hit.page),h('span',null,hit.label,h('small',null,title(hit.page)+' · '+hit.detail))))
          })), !matches.length && !tasks.length && h('p',null,L('没有匹配的页面','No matching pages')))
      }
      function editor() {
        return h('section',{className:'am-editor','data-i5-dirty':String(config!==prefs[0])},
          h('div',{className:'am-options'},h('strong',null,L('侧栏入口','Sidebar entries')),
            h('button',{onClick:function(){var defaults=iter5NavigationPrefs({})
              draft[1](Object.assign({},config,{order:defaults.order,hidden:defaults.hidden}))}},L('恢复默认','Reset order and visibility'))),
          h('p',null,L('拖动左侧的 ⠿ 排序。隐藏的入口仍可从「全部功能」打开。','Drag ⠿ to reorder. Hidden pages remain in All features.')),
          h('div',{className:'am-switches'},iter5Routes.entries.filter(function(p){return !p.required && iter5Available(p)}).map(function(p){
            return h('button',{key:p.id,role:'switch','aria-checked':shown(p),'data-show':p.id,onClick:function(){toggle(p)}},
              iter5NavIcon(p.id),label(p),h('i',{'aria-hidden':true}))
          })),
          h('footer',{className:'am-options'},h('span',null,entries.filter(shown).length+' / '+entries.filter(iter5Available).length),
            h('button',{onClick:function(){finish(false)}},L('取消','Cancel')),
            h('button',{className:'i5-primary','data-save-nav':'',onClick:function(){finish(true)}},L('保存导航','Save navigation'))))
      }
      var theme = useIter5Mode()
      function choices(text,key,options,value,change) {
        return h('div',{className:'am-options',role:'group','aria-label':text},h('strong',null,text),
          options.map(function(pair){
            return h('button',{key:pair[0],'data-choice':key+'-'+pair[0],'aria-pressed':value===pair[0],onClick:function(){change(pair[0])}},pair[1])
          }))
      }
      function appearance() {
        var compact = mode==='compact', names = iter5StyleLabels()
        return h('section',{className:'am-appearance'},
          choices(L('导航密度','Density'),'size',[['standard',L('标准','Standard')],['compact',L('紧凑','Compact')],['icons',L('仅图标','Icons')]],mode,
            function(v){update({folded:v==='icons',size:v==='icons'?config.size:v})}),
          choices(L('导航方式','Navigation'),'dock',[['floating',L('按需展开','On demand')],['auto',L('自动','Auto')],['fixed',L('固定侧栏','Pinned')]],config.dock,
            function(v){update({dock:v})}),
          mode!=='icons' && h('label',{className:'am-options'},h('strong',null,L('侧栏宽度','Sidebar width')),
            h('input',{type:'range',min:compact?138:172,max:compact?200:248,value:width,onChange:function(e){
              update(compact?{compact:Number(e.target.value)}:{width:Number(e.target.value)})
            }}),width+' px'),
          homeOptions(),
          choices(L('明暗模式','Theme'),'theme',[['system',L('跟随系统','System')],['light',L('浅色','Light')],['dark',L('深色','Dark')]],theme,iter5SetMode),
          choices(names[0],'skin',ITER5_STYLE_IDS.map(function(id,i){return [id,names[i+2]]}),ctx.style,iter5SetStyle),
          action('edit','settings',pages.edit))
      }
      function onKey(e) {
        if (popup[0] && e.key==='Tab') {
          var buttons = ctx.root.current.querySelectorAll('[data-am-popup] button:not(:disabled)')
          var first = buttons[0], last = buttons[buttons.length-1]
          if (e.shiftKey && document.activeElement===first) { e.preventDefault(); last.focus() }
          else if (!e.shiftKey && document.activeElement===last) { e.preventDefault(); first.focus() }
          return true
        }
        if (e.key!=='Escape' || ctx.root.current.querySelector('.i5-dialog')) return false
        if (popup[0]) dismiss()
        else if (editing) finish(false)
        else if (screens.length>1 && !ctx.focus) go(screens[screens.length-2],screens.slice(0,-1))
        else return false
        e.preventDefault(); e.stopPropagation()
        return true
      }
      return {actionHost:actionHost[0],homeView:homeView[0], mode:mode, width:width, floating:floating, editing:editing, title:title(current), id:current,
        bar:bar, rail:rail, more:more, shade:popup[0] && h('div',{className:'am-shade',onClick:dismiss}),
        body:current==='edit'?editor():current==='appearance'?appearance():current==='directory'?directory():null,
        onKey:onKey, reset:reset,
        // Move within one editor session, retaining its draft and the original directory search.
        switchTask:function(id,options){
          if (editing || !iter5Available(id) || !['settings','tuning'].includes(id)) return
          ctx.visit(id,options); trail[1](screens.slice(0,-1).concat(id)); popup[1]('')
        }, visit:function(id,options){ if(iter5Routes.byId[id]) go(id,[id],options) }}
    }
