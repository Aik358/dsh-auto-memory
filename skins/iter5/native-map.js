    // Preserve first-seen topic order; normalize only whitespace/case for duplicate labels.
    function iter5TopicLabel(topic) { return String(typeof topic === 'string' ? topic : topic && topic.label || JSON.stringify(topic) || '').trim() }
    function iter5UniqueTopics(topics) {
      var seen = new Set()
      return topics.filter(function (topic) { var key = iter5TopicLabel(topic).replace(/\s+/g, ' ').toLocaleLowerCase(); if (!key || seen.has(key)) return false; seen.add(key); return true })
    }
    function iter5MapLabel(label) {
      function units(text) { return Array.from(text).reduce(function (n, ch) { return n + (/[^\x00-\xff]/.test(ch) ? 2 : 1) }, 0) }
      var words = String(label).trim().match(/[A-Za-z0-9_-]+|[^\s]/gu) || [], lines = ['']
      words.forEach(function (word) {
        var tokens = Array.from(word).length > 18 ? Array.from(word) : [word]
        tokens.forEach(function (token) {
          var last = lines.length - 1, gap = /[A-Za-z0-9]$/.test(lines[last]) && /^[A-Za-z0-9]/.test(token) && tokens.length === 1 ? ' ' : ''
          if (units(lines[last] + gap + token) > 18 && lines[last]) lines.push(token)
          else lines[last] += gap + token
        })
      })
      if (lines.length > 2) lines[1] = Array.from(lines[1]).slice(0, 17).join('') + '…'
      return lines.slice(0, 2)
    }
    // Inspired by dsh-context's Agent Network: centered parents, wrapped bands and curved links.
    // Workspaces remain separate roots; wrapping never implies a topic-to-topic relationship.
    function iter5WorkspaceLayout(workspaces, graph, stageWidth) {
      var nodes = [], edges = [], centers = [], top = 32
      var width = Math.max(248, Number(stageWidth) || 1000), gap = graphDensity === 'compact' ? 16 : 24
      var columns = Math.max(1, Math.min(4, Math.floor((width - 32 + gap) / (208 + gap))))
      var cardW = Math.min(248, (width - 32 - (columns - 1) * gap) / columns), cardH = 112
      workspaces.forEach(function (ws, index) {
        var topics = iter5UniqueTopics(ws.graphTopics && ws.graphTopics.length ? ws.graphTopics : ws.items || [])
        var center = { x: width / 2, y: top + cardH / 2, width: cardW, height: cardH, workspace: ws, label: ws.name || pathName(ws.path), kind: 'workspace', id: 'w' + index, topicCount: topics.length }
        nodes.push(center); centers.push(center)
        topics.forEach(function (topic, i) {
          var row = Math.floor(i / columns), count = Math.min(columns, topics.length - row * columns)
          var node = { x: width / 2 + (i % columns - (count - 1) / 2) * (cardW + gap), y: center.y + (row + 1) * (cardH + 72), width: cardW, height: cardH, label: iter5TopicLabel(topic), detail: String(topic && topic.detail || ''), workspace: ws, kind: 'topic', id: 't' + index + '-' + i, hue: i % 6 }
          nodes.push(node); edges.push({ from: center, to: node, shared: false, hue: node.hue })
        })
        top += cardH + Math.ceil(topics.length / columns) * (cardH + 72) + 80
      })
      function find(value) { var matches = centers.filter(function (node) { return node.workspace.path === value || node.workspace.name === value }); return matches.length === 1 ? matches[0] : null }
      ;(graph && graph.links || []).forEach(function (link) { var from = find(link.from), to = find(link.to); if (from && to && from !== to) edges.push({ from: from, to: to, shared: true, label: link.label || '' }) })
      return { nodes: nodes, edges: edges, width: width, height: Math.max(248, top - 48) }
    }
    // One hop per click. Only include relationships supplied by the workspace index.
    function iter5Neighborhood(model, focus, growth, width) {
      var links = [], peers = new Map()
      model.edges.forEach(function (edge) {
        var other = edge.from === focus ? edge.to : edge.to === focus ? edge.from : null
        if (focus.kind === 'topic' && edge.shared && edge.label &&
            String(edge.label).trim() === focus.label) {
          if (edge.from.workspace === focus.workspace) other = edge.to
          if (edge.to.workspace === focus.workspace) other = edge.from
        }
        if (!other) return
        if (peers.has(other)) {
          if (edge.label) peers.get(other).labels.push(String(edge.label))
          return
        }
        var item = { node:other, shared:edge.shared, labels:edge.label?[String(edge.label)]:[] }
        links.push(item); peers.set(other,item)
      })
      var w = Math.max(560,width), card = Math.min(182,Math.floor(w/3)-20)
      var rows = Math.max(1,growth?links.length:Math.ceil(links.length/2))
      var height = Math.max(304,rows*74+12)
      focus.x = growth && links.length ? w*.21 : w/2
      focus.y = height/2
      links.forEach(function (edge,i) {
        var right = growth || i%2===0
        var total = growth?rows:right?rows:Math.floor(links.length/2)
        var index = growth?i:Math.floor(i/2)
        var mid = (index+.5)/total
        edge.node.x = growth ? w*(.76+.05*Math.sin(mid*Math.PI)) : right?w*.82:w*.18
        edge.node.y = total===1 ? height*.44 : 38+index*(height-76)/(total-1)
        edge.node.subtitle = edge.labels.join(' · ')
      })
      return {nodes:[focus].concat(Array.from(peers.keys())),edges:links,width:w,height:height,card:card}
    }
    function Iter5WorkspaceGraph(props) {
      var root = useRef(null), width = useState(1000), drag = useRef(null)
      var all = props.workspaces || [], first = props.current || all[0]
      var origin = all.find(function (w) { return w.path === iter5Services.scope().ws }) || all[0]
      var scope = useState(!!props.allWorkspaces), trail = useState([]), growing = useState(false)
      var state = trail[0][trail[0].length-1]
      var current = state && all.find(function (ws) { return ws.path === state.path }) || first
      var shown = scope[0] ? all : current ? [current] : []
      var model = iter5WorkspaceLayout(shown,props.graph,width[0])
      var center = model.nodes.find(function (n) {
        return n.workspace === current && (state && state.topic ? n.kind==='topic' && n.label===state.topic : n.kind==='workspace')
      }) || model.nodes.find(function (n) { return n.workspace===current })
      var layout = center && iter5Neighborhood(model,center,growing[0],width[0]-32)
      var fit = layout ? Math.min(1, Math.max(.65,(width[0]-32)/layout.width)) : 1
      var factor = fit * Math.max(.25,Number(props.scale)||1)
      function select(node) {
        if (node === center) return
        var steps = trail[0].length ? trail[0] : [{path:current.path}]
        trail[1](steps.slice(-31).concat({path:node.workspace.path,topic:node.kind==='topic'?node.label:null}))
        if (node.kind === 'workspace' && props.onSelect) props.onSelect(node.workspace,true)
      }
      function reset(ws) {
        trail[1]([])
        if (ws && props.onSelect) props.onSelect(ws,false)
      }
      function back() {
        var steps = trail[0].slice(0,-1), last = steps[steps.length-1]
        var ws = last && all.find(function (w) { return w.path === last.path })
        trail[1](steps)
        if (ws && current !== ws && props.onSelect) props.onSelect(ws,false)
      }
      useEffect(function () {
        var el = root.current
        if (!el) return
        function measure() { width[1](Math.max(1,el.clientWidth)) }
        measure()
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
        if (observer) observer.observe(el)
        return function () { if (observer) observer.disconnect() }
      }, [])
      useEffect(function () {
        var el = root.current
        if (!el || !layout) return
        el.scrollLeft = Math.max(0,center.x*factor-el.clientWidth/2+16)
        el.scrollTop = Math.max(0,center.y*factor-el.clientHeight/2+16)
      }, [props.fitKey,scope[0],state,growing[0],width[0],factor])
      function release(e) { if (!drag.current || e.pointerId !== drag.current.id) return; drag.current = null; if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) }
      if (!layout) return null
      function button(text,handler,attrs) {return h('button',Object.assign({type:'button',onClick:handler},attrs),text)}
      return h('div', { className:'i5-native-map-root am-explore', 'data-dam-network':'','data-layout':growing[0]?'growth':'network' },
        h('div',{className:'am-graph-tools'},
          h('label',{className:'i5-native-map-scope'},h('select',{'aria-label':L('关系图范围','Graph scope'),value:scope[0]?'__all':current.path,onChange:function(e){
            var value=e.target.value
            scope[1](value==='__all')
            reset(all.find(function (ws) {return ws.path===value}) || current)
          }},all.map(function (ws){return h('option',{key:ws.path,value:ws.path},ws.name||pathName(ws.path))}),h('option',{value:'__all'},L('全部工作区','All workspaces')))),
          h('div',{role:'group','aria-label':L('关系图布局','Layout')},
            button(L('神经网络','Network'),function(){growing[1](false)},{'aria-pressed':!growing[0]}),
            button(L('语义生长','Growth'),function(){growing[1](true)},{'aria-pressed':growing[0]})),
          button(L('上一步','Back'),back,{disabled:trail[0].length<2}),
          button(L('回到项目','Project'),function(){reset(origin)})),
        h('div',{className:'am-graph-caption','aria-live':'polite'},
          h('strong',null,center.label),h('small',null,layout.edges.length+L(' 条关系',' connections')),
          h('span',null,center.detail || L('选择节点切换中心','Select a node to refocus'))),

        h('div', { className: 'i5-native-map', 'data-dam-graph': '', ref: root, 'data-fit-scale': fit,
        onPointerDown: function (e) { if (e.button !== 0 || e.target.closest('[data-native-map-node]')) return; drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop }; e.currentTarget.setPointerCapture(e.pointerId) },
        onPointerMove: function (e) { var start = drag.current; if (!start || start.id !== e.pointerId) return; e.currentTarget.scrollLeft = start.left + start.x - e.clientX; e.currentTarget.scrollTop = start.top + start.y - e.clientY },
        onPointerUp: release, onPointerCancel: release, onLostPointerCapture: function () { drag.current = null } },
        h('svg', { viewBox: '0 0 ' + layout.width + ' ' + layout.height, style:{width:layout.width*factor,height:layout.height*factor}, role: 'group', 'aria-label': L('工作区与记忆主题关系图', 'Workspace and memory topic graph') },
          layout.edges.map(function (edge,i) {
            var dest=edge.node, dir=dest.x>center.x?1:-1
            var x=center.x+dir*layout.card/2, y=center.y, end=dest.x-dir*layout.card/2
            var branch=(end-x)*(growing[0] ? .35 : .56)
            var d='M '+x+' '+y+' C '+(x+branch)+' '+y+', '+(end-branch*.65)+' '+dest.y+', '+end+' '+dest.y
            return h('g',{key:dest.id,'data-dam-network-link':edge.shared?'shared':'topic'},
              h('title',null,edge.labels.join(' · ') || dest.label),
              h('path',{d:d,fill:'none',stroke:'var(--am-graph-edge, var(--i5-blue))',strokeOpacity:.66,
                strokeWidth:'var(--am-edge-width, 1.7)',strokeDasharray:edge.shared?'5 5':undefined}),
              h('circle',{cx:end,cy:dest.y,r:3.5,fill:'var(--am-graph-node, var(--i5-blue))'}))
          }),
          layout.nodes.map(function (node) {
            var picked=node===center
            var sub=node.subtitle || (node.kind==='topic'? L('记忆主题','Topic') : node.topicCount+L(' 个主题',' topics'))
            var text=node.label+' · '+(node.detail||sub)
            return h('g',{key:node.id,'data-native-map-node':node.kind,'data-dam-graph-node':'',role:'button',
              tabIndex:0,'aria-label':text,'aria-pressed':picked,onClick:function(){select(node)},
              onKeyDown:function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();select(node)}}},
              h('title',null,text),
              h('foreignObject',{x:node.x-layout.card/2,y:node.y-32,width:layout.card,height:64},
                h('div',{xmlns:'http://www.w3.org/1999/xhtml',className:'am-graph-point'},
                  h(Iter5Icon,{name:node.kind==='workspace'?'folder':'note'}),
                  h('strong',null,node.label),h('small',null,sub))))
          }))))
    }
