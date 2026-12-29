    // Keep the assistant and page on the same frontend for the entire session.
    function iter5AssistantEnabled() {
      return damFrontendMode === 'f'
    }
    function Iter5Assistant(props) {
      var identity = useState(iter5Identity), message = useState(''), sections = useState(false)
      var result = useIter5Data(iter5Reads.assistant, [props.nonce])
      useEffect(function () {
        var id = setInterval(function () { iter5SyncIdentityIfChanged(identity[1]) }, 500)
        return function () { clearInterval(id) }
      }, [])
      useEffect(function () { message[1]('') },[identity[0]])
      var data = result.data || {}, bound = !!iter5Services.scope().sessionId
      var plan = data.handoff && String(data.handoff.plan || '').trim()
      var heading = plan && plan.match(/^#{1,3}\s+(.+)$/m)
      var day = iter5Date(new Date()), entries = data.calendar && data.calendar.entries
      var today = Array.isArray(entries) ? entries.filter(function (item) {
        return item.date === day && !item.done
      }).sort(function (a,b) { return String(a.time || '').localeCompare(String(b.time || '')) }) : null
      var events = data.activity && data.activity.events
      var event = Array.isArray(events) && events[0]
      var missing = result.loading ? L('读取中…','Loading…') : L('暂不可用','Unavailable')
      function open(id) {
        if (identity[0] !== iter5Identity()) return
        var board = id === 'board'
        var slot = board ? 'auto-memory-pre-kanban' : 'auto-memory-pre-panel'
        var tab = document.querySelector('[role=tab][data-slot-id="'+slot+'"]')
        if (!tab) tab = Array.prototype.find.call(document.querySelectorAll('[role=tab]'), function (el) {
          return el.textContent.trim() === (board ? L('白板看板','Whiteboard') : L('记忆','Memory'))
        })
        if (!tab || tab.disabled || tab.getAttribute('aria-disabled') === 'true') {
          message[1](L('页签未显示，请先在会话中打开对应页签。','Show the destination tab in this conversation first.'))
          return
        }
        if (document.querySelector('[data-nav-editing=true], [data-native-workbench] [data-i5-dirty=true]')) {
          message[1](L('请先保存或取消当前编辑。','Save or cancel your edits first.'))
          return
        }
        if (!board && id) {
          var page = document.querySelector('[data-native-workbench]')
          if (page) page.dispatchEvent(new CustomEvent('dam-assistant-visit',{detail:id}))
          else controller.setPanelTab(iter5Routes.byId[id].tab)
        }
        tab.click()
        controller.close()
      }
      function row(id, title, text) {
        return h('button',{type:'button','data-assistant-go':id,disabled:!bound || (id==='board'?!iter5Ops.supports('activity'):!iter5Available(id)),onClick:function(){open(id)}},
          h('strong',null,title), h('span',null,text), h('i',{'aria-hidden':true},'›'))
      }
      if (sections[0]) return h('section',{className:'am-assistant am-sections','data-native-assistant':''},
        h('header',null,h('button',{type:'button','data-dam-btn':'',onClick:function(){sections[1](false)}},L('‹ 记忆助手','‹ Assistant'))),
        h('nav',{'aria-label':L('记忆分区','Memory sections')},iter5Routes.entries.filter(iter5Available).map(function(route){
          return h('button',{type:'button',key:route.id,disabled:!bound,'data-assistant-section':route.id,
            onClick:function(){open(route.id)}},iter5NavIcon(route.id),L(route.zh,route.en))
        })),
        h('div',{role:'status'},message[0]))
      var hour = new Date().getHours()
      return h('section',{className:'am-assistant','data-native-assistant':''},
        h('div',{className:'am-greeting'},hour<12?L('早上好','Good morning'):hour<18?L('下午好','Good afternoon'):L('晚上好','Good evening'),
          h('small',null, bound ? pathName(iter5Services.scope().ws || '') : L('请先选择会话','Select a conversation first'))),
        bound ? row('handoff',plan?L('继续上次工作','Resume work'):L('会话接续','Continue'),
          !data.handoff ? missing : heading ? heading[1] : plan ? plan.split('\n')[0] : L('填写下一步计划','Plan your next step')) : null,
        bound ? row('calendar',L('今日日程','Today')+(today?' · '+today.length:''),
          !today ? missing : !today.length ? L('今天没有未完成的日程','Nothing pending today') : [today[0].time,today[0].title].filter(Boolean).join(' ')) : null,
        bound ? row('board',L('当前事件','Current event'),event ? event.name : Array.isArray(events) ? L('暂无活跃事件','No active events') : missing) : null,
        h('div',{role:'status'},message[0] || (result.error || data.partial ? L('部分信息不可用，请刷新重试。','Some information is unavailable. Refresh to retry.') : '')),
        h('footer',null,h('button',{'data-dam-btn':'',disabled:!bound,onClick:function(){sections[1](true)}},L('展开分区','All sections')),
          h('button',{'data-dam-btn':'',disabled:!bound,onClick:function(){open()}},L('打开完整工作台','Open workbench'))))
    }
