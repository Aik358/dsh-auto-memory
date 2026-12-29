    // Product views: reference artwork informs layout, never invents data or actions.
    function Iter5Art(props) {
      var deep = useIter5Theme()
      return h('img', { className: props.className || 'i5-art', src: skinAssetUrl(props.slot || 'hero.welcome', deep), alt: '', 'aria-hidden': true, loading: 'lazy' })
    }
    function Iter5Stat(props) {
      var activate = typeof props.onClick === 'function' ? props.onClick : null
      function keyActivate(e) { if (!activate || (e.key !== 'Enter' && e.key !== ' ')) return; e.preventDefault(); activate(e) }
      return h('div', { className: 'i5-stat', role: activate ? 'button' : undefined, tabIndex: activate ? 0 : undefined, 'aria-pressed': activate ? !!props.active : undefined, 'data-active': activate ? String(!!props.active) : undefined, onClick: activate || undefined, onKeyDown: activate ? keyActivate : undefined }, h('div', { className: 'i5-stat-top' }, h('span', { className: 'i5-badge', 'data-hue': props.hue || 'blue' }, h(Iter5Icon, { name: props.icon || 'library' })), h('span', null, props.label)), h('strong', null, props.value === null || props.value === undefined ? '—' : props.value), h('small', null, props.hint))
    }
    function Iter5Empty(props) {
      return h('div', { className: 'i5-empty-state' },
        h(Iter5Art, { slot: 'empty.library', className: 'i5-empty-art' }),
        h('h3', null, props.title || L('还没有记录', 'No records yet')), h('p', null, props.text || L('有了新的记录，它们会出现在这里。', 'New records will appear here.')), props.children)
    }
    function Iter5MemoryLoading() {
      return h('div', { className: 'i5-memory-loading', role: 'status', 'aria-busy': true },
        h('div', { className: 'i5-loading-list', 'aria-hidden': true }, [0,1,2,3,4].map(function (i) { return h('div', { key: i }, h('i'), h('span')) })),
        h('div', { className: 'i5-loading-content' }, h(Loading, { label: L('正在读取记忆…', 'Reading memory…') }), h('p', null, L('正在加载本地记忆文件，请稍候。', 'Loading local memory files. Please wait.'))))
    }
    function Iter5Document(props) {
      var lines = String(props.text || '').split('\n'), code = false
      return h('div', { className: 'i5-document' }, lines.map(function (line, i) {
        if (line.trim().indexOf('```') === 0) { code = !code; return null }
        if (code) return h('pre', { key: i }, line || ' ')
        var heading = /^(#{1,6})\s+(.+)$/.exec(line)
        if (heading) return h(heading[1].length < 3 ? 'h3' : 'h4', { key: i }, heading[2])
        if (/^\s*[-*]\s+/.test(line)) return h('div', { key: i, className: 'i5-doc-bullet' }, h('i', { 'aria-hidden': true }), line.replace(/^\s*[-*]\s+/, ''))
        if (/^>\s?/.test(line)) return h('blockquote', { key: i }, line.replace(/^>\s?/, ''))
        return line.trim() ? h('p', { key: i }, line) : h('div', { key: i, className: 'i5-doc-space' })
      }))
    }
    function iter5Date(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
    function iter5LedgerTitle(name) {
      var value=String(name||'')
      var match=/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(value)
      return match?match[1]+'-'+match[2]+'-'+match[3]+' '+match[4]+':'+match[5]:value
    }
    function Iter5Dialog(props) {
      var ref = useRef(null)
      var deep = useIter5Theme(), skinStyle = useIter5Style()
      useEffect(function () {
        var before = document.activeElement
        var node = ref.current && (ref.current.querySelector('input:not(:disabled),textarea:not(:disabled),select:not(:disabled)') || ref.current.querySelector('button'))
        if (node) node.focus()
        return function () { if (before && before.isConnected && before.focus) before.focus() }
      }, [])
      return kxPortal(h('div', { 'data-iter5': '', 'data-am-skin': ITER5_APPEARANCE_ID, 'data-deep': deep ? 'true' : 'false', className: 'i5-overlay-root', 'data-i5-style': skinStyle, style: { position: 'fixed', inset: 0, zIndex: 2147483200, height: 'auto', background: 'transparent', display: 'block' } }, h('div', { className: 'i5-dialog-backdrop', onMouseDown: function (e) { if (e.target === e.currentTarget) props.onClose() } },
        h('section', { ref: ref, className: 'i5-dialog', role: 'dialog', 'aria-modal': true, 'aria-label': props.title, onKeyDown: function (e) {
          if (e.key === 'Escape') { e.stopPropagation(); props.onClose() }
          if (e.key !== 'Tab') return
          var all = Array.from(e.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]')).filter(function (node) { return node.offsetParent !== null })
          if (!all.length) return
          if (e.shiftKey && document.activeElement === all[0]) { e.preventDefault(); all[all.length - 1].focus() }
          else if (!e.shiftKey && document.activeElement === all[all.length - 1]) { e.preventDefault(); all[0].focus() }
        } }, h('div', { className: 'i5-section-heading' }, h('h2', null, props.title), h('button', { onClick: props.onClose, 'aria-label': L('关闭对话框', 'Close dialog') }, h('svg', { width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': true }, h('path', { d: 'M1 1L9 9M9 1L1 9', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 })))), props.children))))
    }
    function Iter5Calendar(props) {
      var current = new Date(), today = iter5Date(current)
      var month = useState(new Date(current.getFullYear(), current.getMonth(), 1)), selected = useState(today)
      var scope = useState('day'), removed = useState(null)
      // ★批次 Y（#213 claim2）：日历草稿按会话|工作区作用域共享（calendarDrafts）——换肤/重挂不丢。
      var calendarKey=iter5Identity(),calendarAlive=useRef(true)
      var draftState=useState(function(){return iter5CalendarDrafts[calendarKey] || null})
      var calendarCurrent=useRef(draftState[0])
      var draft=[draftState[0],function(value){var next=typeof value==='function'?value(calendarCurrent.current):value;calendarCurrent.current=next;if(next)iter5CalendarDrafts[calendarKey]=next;else delete iter5CalendarDrafts[calendarKey];draftState[1](next)}]
      var busy = useState(false), error = useState(''), changed = useState(0)
      useEffect(function(){calendarAlive.current=true;function protect(e){if(!memoryCalendarDirty(iter5CalendarDrafts[calendarKey]))return;e.preventDefault();e.returnValue=''}window.addEventListener('beforeunload',protect);return function(){calendarAlive.current=false;window.removeEventListener('beforeunload',protect)}},[calendarKey])
      var response = useIter5Data(function () { return iter5Ops.calendar() }, [props.nonce, changed[0]])
      var entries = response.data && response.data.entries || []
      var identity = iter5Identity()
      var monthPrefix = iter5Date(month[0]).slice(0,7), inMonth = entries.filter(function (e) { return String(e.date).indexOf(monthPrefix) === 0 })
      var counts = response.data ? [entries.filter(function (e) { return !e.done }).length, entries.filter(function (e) { return e.date === today && !e.done }).length, entries.filter(function (e) { return e.done }).length, inMonth.length] : [null,null,null,null]
      var scopedEntries = scope[0] === 'day' ? entries.filter(function (e) { return e.date === selected[0] }) : scope[0] === 'pending' ? entries.filter(function (e) { return !e.done }) : scope[0] === 'today' ? entries.filter(function (e) { return e.date === today && !e.done }) : scope[0] === 'done' ? entries.filter(function (e) { return e.done }) : inMonth
      var days = scopedEntries.slice().sort(function (a,b) { return String(a.date || '').localeCompare(String(b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')) })
      var scopeTitle = scope[0] === 'day' ? selected[0] : scope[0] === 'pending' ? L('全部待办','All pending') : scope[0] === 'today' ? L('今日待办','Due today') : scope[0] === 'done' ? L('已完成','Completed') : L('本月日程','This month')
      function chooseScope(key) { scope[1](scope[0] === key ? 'day' : key) }
      var calendarMessage=useState('')
      iter5Services.drafts.useMemoryOperation('calendar',calendarKey,function(operation,initial){
        busy[1](operation.status==='pending');error[1](operation.error);calendarMessage[1](operation.result)
        if(!initial && operation.status==='saved'){
          if(calendarCurrent.current===operation.submitted){calendarCurrent.current=null;draftState[1](null)}
          changed[1](function(n){return n+1})
        }
      })
      function act(body, close, onSaved) {
        if (busy[0] || iter5Services.drafts.pending('calendar',calendarKey) || identity!==iter5Identity()) return
        if(close){
          if (!iter5Ops.submitDraft('calendar',calendarKey,iter5CalendarDrafts[calendarKey],body))
            error[1](L('日程保存暂不可用。','Calendar save unavailable.'))
          return
        }
        busy[1](true); error[1]('')
        iter5Ops.calendarChange(body).then(function (d) {
          if (d && (d.ok === false || d.error)) throw Error(d.error || d.reason || L('操作失败', 'Action failed'))
          if(!calendarAlive.current || identity!==iter5Identity())return
          changed[1](function(n){return n+1})
          if(typeof onSaved === 'function') onSaved(d)
        }).catch(function(e){if(calendarAlive.current && identity===iter5Identity())error[1](e.message)}).finally(function(){if(calendarAlive.current)busy[1](false)})
      }
      function undoRemoved() { if (!removed[0] || busy[0]) return; act({ action: 'restore', item: removed[0] }, false, function () { removed[1](null) }) }
      function completeEvent(e) { act({ action: e.done ? 'undone' : 'done', id: e.id, date: e.date, time: e.time, title: e.title }) }
      function removeEvent(e) { if (busy[0] || !window.confirm(L('确认删除日程：','Delete event: ') + e.title + '？')) return; act({ action:'remove', id:e.id, date:e.date, time:e.time, title:e.title }, false, function () { removed[1](Object.assign({}, e)) }) }
      function renderEventCard(e, i) { return h('article', { className:'i5-event-card', key:e.id || i }, h('span', { className:'i5-lamp', 'data-lit':String(!e.done), 'aria-hidden':true }), h('div', { className:'i5-event-copy' }, h('strong', null, e.title), e.note ? h('p', null, e.note) : null, h('div', { className:'i5-event-meta' }, h('span', null, e.time || '—'), h('span', { className:'i5-tag' }, e.quadrant || L('未分类','Unclassified')))), h('div', { className:'i5-event-actions' }, h('button', { 'aria-label':(e.done ? L('撤销完成：','Undo completion: ') : L('标记完成：','Complete: ')) + e.title, disabled:busy[0]||!iter5Ops.supports('calendarChange'), onClick:function(){ completeEvent(e) } }, e.done ? L('撤销完成','Undo done') : L('完成','Done')), h('button', { className:'i5-link i5-danger', 'aria-label':L('删除日程：','Delete event: ') + e.title, disabled:busy[0]||!iter5Ops.supports('calendarChange'), onClick:function(){ removeEvent(e) } }, L('删除','Delete')))) }
      function newEvent() { draft[1](iter5CalendarDrafts[calendarKey] || newCalendarDraft(selected[0])) }
      function closeDraft() { if (busy[0]) return; if (memoryCalendarDirty(draft[0]) && !window.confirm(L('放弃尚未添加的日程？', 'Discard this unsaved event?'))) return; draft[1](null) }
      function setField(k,v) { draft[1](function (d) { return Object.assign({}, d, (function () { var o={};o[k]=v;return o })()) }) }
      var cells = [], y = month[0].getFullYear(), m = month[0].getMonth()
      for (var i = 0; i < new Date(y,m,1).getDay(); i++) cells.push(null)
      for (var d = 1; d <= new Date(y,m+1,0).getDate(); d++) cells.push(iter5Date(new Date(y,m,d)))
      while (cells.length % 7) cells.push(null)
      return h('div', { className: 'i5-calendar-view i5-panel i5-instrument', 'data-i5-dirty':memoryCalendarDirty(draft[0])?'true':'false' },h(Iter5Screws),
        response.error ? h(Iter5Error, { error: response.error, retry: response.retry }) : null,
        error[0] ? h(Iter5Error, { error: error[0] }) : null,
        calendarMessage[0] ? h('p',{role:'status'},calendarMessage[0]) : null,
        h('div', { className:'i5-stats i5-stats-four', role:'group', 'aria-label':L('点击统计卡筛选日程','Filter events with the summary cards') }, [
          ['calendar','blue',L('待办事项','Pending'),counts[0],L('所有未完成日程','All unfinished events'),'pending'], ['timeline','orange',L('今日待办','Due today'),counts[1],L('今天需要关注的事项','Items to focus on today'),'today'], ['check','green',L('已完成','Completed'),counts[2],L('已标记完成的日程','Events marked complete'),'done'], ['calendar','purple',L('本月日程','This month'),counts[3],monthPrefix,'month'],
        ].map(function (a) { return h(Iter5Stat, { key:a[2],icon:a[0],hue:a[1],label:a[2],value:a[3],hint:a[4],active:scope[0]===a[5],onClick:function(){chooseScope(a[5])} }) })),
        removed[0] ? h('div', { className:'i5-info-callout i5-calendar-undo', role:'status' }, h('span', null, L('已删除：','Deleted: ') + removed[0].title), h('button', { disabled:busy[0], onClick:undoRemoved }, L('撤销','Undo')), h('button', { disabled:busy[0], onClick:function(){removed[1](null)} }, L('知道了','Dismiss'))) : null,
        h('div', { className: 'i5-calendar-columns' },
          h(Iter5Card, { className:'i5-month' }, h('div', { className:'i5-section-heading' }, h('h2',null,y+L(' 年 ',' / ')+(m+1)+L(' 月','')), h('div',{className:'i5-button-group'}, h('button',{'aria-label':L('上个月','Previous month'),onClick:function(){month[1](new Date(y,m-1,1))}},'‹'), h('button',{onClick:function(){month[1](new Date(current.getFullYear(),current.getMonth(),1));selected[1](today);scope[1]('day')}},L('今天','Today')),h('button',{'aria-label':L('下个月','Next month'),onClick:function(){month[1](new Date(y,m+1,1))}},'›'))),
            h('div',{className:'i5-month-grid',role:'group','aria-label':L('选择日期','Choose date')}, (locale==='zh'?['日','一','二','三','四','五','六']:['Su','Mo','Tu','We','Th','Fr','Sa']).map(function(w){return h('small',{key:w},w)}),cells.map(function(date, idx){
              if(!date)return h('span',{key:'empty'+idx})
              var es=entries.filter(function(e){return e.date===date})
              return h('button',{key:date,'aria-label':date+(es.length?' · '+es.length+L(' 项日程',' events'):''),'aria-pressed':scope[0]==='day'&&date===selected[0],'data-today':String(date===today),onClick:function(){selected[1](date);scope[1]('day')}},h('span',null,Number(date.slice(-2))),h('div',{className:'i5-day-dots'},es.slice(0,3).map(function(e,j){return h('i',{key:j,'data-done':String(!!e.done)})}),es.length>3?h('small',{className:'i5-day-overflow'},'+'+(es.length-3)):null))
            })),h('div',{className:'i5-calendar-legend'},h('i'),L('有日程','Scheduled'),h('i',{'data-done':'true'}),L('已完成','Completed'))),
          h(Iter5Card,{className:'i5-day-agenda'},h('div',{className:'i5-section-heading'},h('h2',null,scopeTitle),h('button',{className:'i5-primary',disabled:!iter5Ops.supports('submitDraft'),onClick:newEvent},'+ ',L('添加事项','Add event'))),
            response.loading ? h(Loading) : days.length ? days.map(renderEventCard) : h(Iter5Empty,{slot:'empty.timeline',title:L('这一天，还留着空白','Room for something new'),text:L('添加待办、会议或提醒，让重要的事按时发生。','Add a task, meeting or reminder for this day.')},h('button',{className:'i5-primary-soft',disabled:!iter5Ops.supports('submitDraft'),onClick:newEvent},'+ ',L('添加第一项日程','Add your first event'))))),
        draft[0]?h(Iter5Dialog,{title:L('添加日程','Add event'),onClose:closeDraft},h('form',{className:'i5-calendar-form',onSubmit:function(e){e.preventDefault();if(!draft[0].title.trim())return;var v=draft[0];act({date:v.date,time:v.time,quadrant:v.quadrant,title:v.title.trim(),note:[v.location?L('地点: ','Location: ')+v.location:'',v.reminder?L('提醒: ','Reminder: ')+v.reminder:'',v.note].filter(Boolean).join(' | ')},true)}},
          [['title',L('标题','Title'),'text'],['date',L('日期','Date'),'date'],['time',L('时间','Time'),'time'],['location',L('地点','Location'),'text'],['reminder',L('提醒说明','Reminder note'),'text']].map(function(f){return h('label',{key:f[0],className:'i5-form-field'},f[1],h('input',{required:f[0]==='title'||f[0]==='date',type:f[2],value:draft[0][f[0]],onChange:function(e){setField(f[0],e.target.value)}}))}),
          h('label',{className:'i5-form-field'},L('优先级','Priority'),h('select',{value:draft[0].quadrant,onChange:function(e){setField('quadrant',e.target.value)}},['重要紧急','重要不紧急','紧急不重要','不重要不紧急','未分类'].map(function(q){return h('option',{value:q,key:q},q)}))),
          h('label',{className:'i5-form-field'},L('备注','Notes'),h('textarea',{rows:3,value:draft[0].note,onChange:function(e){setField('note',e.target.value)}})),error[0]?h(Iter5Error,{error:error[0]}):null,h('div',{className:'i5-dialog-footer'},h('button',{type:'button',disabled:busy[0],onClick:closeDraft},L('取消','Cancel')),h('button',{className:'i5-primary',type:'submit',disabled:busy[0]||!iter5Ops.supports('submitDraft')},busy[0]?L('保存中…','Saving…'):L('添加日程','Add event'))))):null)
    }
    function Iter5Recall(props) {
      var response = useIter5Data(iter5Reads.recall,[props.nonce])
      var review = useIter5Data(iter5Reads.review,[props.nonce])
      var filter=useState('all'), sent=useState(Object.create(null)), busy=useState(''), error=useState(null)
      var identity=iter5Identity(), alive=useRef(true), lock=useRef(false)
      useEffect(function(){alive.current=true;return function(){alive.current=false}},[])
      function current(){return alive.current && identity===iter5Identity()}
      var data=response.data || {}, rows=data.rows || [], health=data.health
      var feedback=review.data || {}, votes=Object.create(null)
      ;(feedback.queue || []).forEach(function(item){if(item.observationId)votes[item.observationId]=item.choice})
      var labels={all:L('全部','All'),emit:L('投递','Emit'),prefetch:L('预取','Prefetch'),suppress:L('抑制','Suppress')}
      var choices={A:L('应该提供','Provide'),P:L('仅需预取','Prefetch only'),S:L('不应提供','Suppress'),H:L('有害','Harmful'),E:L('目标有误','Wrong target')}
      function send(id,choice) {
        if(!id || !iter5Ops.supports('feedback') || !review.data || lock.current || votes[id] || sent[0][id]) return
        lock.current=true; busy[1](id);error[1](null)
        iter5Ops.feedback({observationId:id,choice:choice}).then(function(d){
          if(!current())return
          if(!d || !d.ok)throw Error(d && (d.reason || d.error) || L('反馈未被接受','Feedback rejected'))
          sent[1](function(old){var n=Object.assign(Object.create(null),old);n[id]=choice;return n})
        }).catch(function(e){if(current())error[1]({id:id,text:e.message})})
          .finally(function(){lock.current=false;if(current())busy[1]('')})
      }
      function count(key){return key==='all'?rows.length:rows.filter(function(row){return row.decision===key}).length}
      function outcome(row) {
        if(row.delivery)return L('已确认投递','Delivery confirmed')+(Number.isInteger(row.delivery.count)?L(' · '+row.delivery.count+' 个引用',' · '+row.delivery.count+' references'):'')
        if(row.decision==='emit')return L('已判定投递，暂无直接回执','Selected for delivery · unconfirmed')
        if(row.decision==='prefetch')return L('候选已预取，等待使用','Prefetched for later use')
        if(row.decision==='suppress')return L('本轮判定不提供','Suppressed for this turn')
        return L('暂无可核实的判定','Decision unavailable')
      }
      function metric(n){return Number.isFinite(n)?(Number.isInteger(n)?n:n.toFixed(3)):'—'}
      function record(row,index) {
        var id=row.observationId, vote=sent[0][id] || votes[id], active=busy[0]===id && !!id
        var lane=row.lane==='explicit'?L('明确召回','Explicit recall'):row.lane?L('主动观测','Proactive observation'):L('记忆判定','Memory decision')
        var date=row.ts?new Date(row.ts*1000).toLocaleString():L('时间未知','Unknown time')
        var evidence = h('details',null,h('summary',null,L('查看依据','View evidence')),
          h('p',null,L('判定来源','Source'),' · ',row.source==='js'?'JS':row.source==='python'?'Python':'—',' · ',row.lane||'—'),
          h('p',null,L('意图概率 ','Intent '),metric(row.intentProb),L(' · 间隔分值 ',' · Margin '),metric(row.margin),L(' · 候选引用 ',' · References '),metric(row.memoryRefCount)),
          h('p',null,L('原因码','Reason codes'),' · ',(row.reasonCodes || []).join(' / ') || L('未提供','Not supplied')),
          h('p',null,L('引用锚点','Anchors'),' · ',(row.anchors || []).join(' / ') || L('未提供','Not supplied')))
        function choice(key) {
          return h('button',{key:key,'data-vote':key,disabled:!review.data || !!busy[0],onClick:function(){send(id,key)}},choices[key])
        }
        var actions = !iter5Ops.supports('feedback') && !vote ? h('small',null,L('仅供查看','Read only')) : !id ? h('small',null,L('缺少记录标识，无法反馈','Missing record ID')) :
          vote ? h('span',{role:'status'},L('已反馈 · ','Submitted · '),Object.hasOwn(choices,vote)?choices[vote]:String(vote)) :
          active ? h('span',{role:'status'},L('提交中…','Submitting…')) :
          h(React.Fragment,null,['A','P','S'].map(choice),
            h('details',null,h('summary',null,L('更多反馈','More feedback')),choice('H'),choice('E')))
        return h('article',{key:[row.source,id,row.ts,index].join(':'),className:'am-flow-row am-review-row','data-am-decision':row.decision},
          h('div',null,
            h('div',{className:'am-why'},h('b',null,Object.hasOwn(labels,row.decision)?labels[row.decision]:L('未知','Unknown')),outcome(row)),
            h('strong',null,lane),h('time',null,date),
            h('p',null,row.candidateHit===false?L('未匹配到候选记忆','No matching candidate'):
              Number.isFinite(row.memoryRefCount)?L('候选记忆 '+row.memoryRefCount+' 条','Candidates: '+row.memoryRefCount):L('未提供候选数量','Candidate count unavailable')),
            evidence),
          h('div',{className:'am-flow-actions'},actions,error[0] && error[0].id===id && h('p',{role:'alert'},error[0].text)))
      }
      var visible=filter[0]==='all'?rows:rows.filter(function(row){return row.decision===filter[0]})
      return h('div',{className:'am-flow am-recall'},
        iter5Available('settings') && iter5FlowAction(props.actionHost,L('唤回设置','Recall settings'),function(){props.onNav('settings',{group:'engine'})},'recall-settings'),
        h('div',{className:'am-recall-bar',role:'group','aria-label':L('按判定筛选','Filter decisions')},
          Object.keys(labels).map(function(key){return h('button',{key:key,'aria-pressed':key===filter[0],'data-filter':key,
            onClick:function(){filter[1](key)}},labels[key],response.data?' '+count(key):'')})),
        h('p',{className:'am-flow-hint'},L('投递判定不等于已送达。反馈会追加到审查队列，不能撤销，也不会补发或改写记忆。','A decision does not confirm delivery. Feedback is append-only and will not send or rewrite memory.')),
        response.error?h(Iter5Error,{error:response.error,retry:response.retry}):response.loading?h(Loading):
          h('section',{className:'am-flow-list','aria-label':L('唤回记录','Recall records')},visible.length?visible.map(record):
            h('p',{className:'am-flow-hint'},rows.length?L('当前筛选下没有记录。','No results for this filter.'):L('暂无唤回记录。','No recall records yet.'))),
        review.error && h(Iter5Error,{error:review.error,retry:review.retry}),
        (health || (feedback.queue || []).length>0 || (feedback.hints || []).length>0 || Object.keys(sent[0]).length>0) &&
          h('details',{className:'am-review-summary'},h('summary',null,L('运行状态与审查队列','Runtime and review queue')),
            health && h('p',null,L('本次运行已确认投递 ','Confirmed deliveries '),metric(health.delivered),
              L(' · 无 Agent 跳过 ',' · No agent '),metric(health.noAgentSkips),L(' · 范围回退 ',' · Scope fallback '),metric(health.scopeFallbacks)),
            review.data && h('p',null,Object.keys(choices).map(function(key){
              var added=Object.values(sent[0]).filter(function(v){return v===key}).length
              return choices[key]+' '+(((feedback.byChoice||{})[key]||0)+added)
            }).join(' · ')),(feedback.hints||[]).map(function(text,i){return h('p',{key:i},text)})))
    }
    function Iter5External(props) {
      var revision=useState(0), selected=useState(''), busy=useState(false), message=useState(''), error=useState(''), search=useState('')
      var response=useIter5Data(function(){return iter5Ops.sources()},[props.nonce,revision[0]])
      var sources=response.data&&response.data.sources||[]
      var source=sources.find(function(s){return s.id===selected[0]})||sources[0]
      var id=source&&source.id||''
      var detail=useIter5Data(function(){return id?iter5Ops.sourceDetails(id):Promise.resolve(null)},[id,revision[0]])
      // ★2026-10-01（用户裁定 B 方案）：全局简报状态 —— 与「外部来源」同页展示。
      //   语义归位：简报 = 继承其他 Agent 的记忆，属「外部记忆」而非「长会话接续」。
      //   形态：**一行汇总 + 抽屉展开**（展开后是逐条清单），故取数与渲染都放在本组件内。
      var briefData=useIter5Data(function(){return iter5Ops.brief()},[props.nonce,revision[0]])
      var briefOpen=useState(false)
      var brief=briefData.data||null
      var identity=iter5Identity(), alive=useRef(true), lookup=useRef(0), activeSource=useRef(id)
      activeSource.current=id
      useEffect(function(){lookup.current++;search[1]('');error[1]('');busy[1](false)},[id])
      useEffect(function(){return function(){alive.current=false}},[])
      function ok(){return alive.current&&identity===iter5Identity()}
      async function act(task){
        if(busy[0])return
        busy[1](true);message[1]('');error[1]('')
        try{var r=await task();if(!ok())return;if(r&&(r.ok===false||r.error))throw Error(r.error||r.reason||L('操作未完成','Action incomplete'));message[1](r&&r.result||L('操作已完成','Action completed'));revision[1](function(n){return n+1})}
        catch(e){if(ok())error[1](e.message)}finally{if(alive.current)busy[1](false)}
      }
      function toggle(s){act(async function(){var current=configOf(await iter5Ops.config());var values=Object.assign({},current.externalSources||{});values[s.id]=s.enabled===false;return iter5Ops.saveConfig({externalSources:values})})}
      function importOne(target){act(function(){return iter5Ops.importSource({source:id,target:target})})}
      function removeOne(target){if(!window.confirm(L('从已接入的记忆中移除该来源？原始来源文件不会被删除。','Remove this imported source from memory? Original files are preserved.')+'\n'+source.name))return;act(function(){return iter5Ops.removeSource({source:id,target:target})})}
      function findSource(){
        if(!source||busy[0])return
        var request=++lookup.current, selectedId=id
        busy[1](true);search[1]('');error[1]('')
        iter5Ops.search('recall',{query:source.name||source.tool||''}).then(function(r){if(ok()&&request===lookup.current&&selectedId===activeSource.current)search[1](r.result||L('没有找到相关片段','No matching passages'))}).catch(function(e){if(ok()&&request===lookup.current&&selectedId===activeSource.current)error[1](e.message)}).finally(function(){if(ok()&&request===lookup.current&&selectedId===activeSource.current)busy[1](false)})
      }
      var briefChanged=brief&&brief.changed||[]
      var briefCount=briefChanged.length
      var briefWhen=brief&&brief.at?new Date(brief.at).toLocaleTimeString():''
      var briefOn=brief&&brief.enabled===true
      // 一行汇总：状态 + 计数 + 上次检查时间；点箭头抽屉展开（展开后是逐条清单 = A 形态）
      var briefRow=h('div',{className:'i5-brief-row','data-dam-brief':''},
        h('button',{className:'i5-brief-head',type:'button','data-dam-brief-toggle':'','aria-expanded':briefOpen[0]?'true':'false',onClick:function(){briefOpen[1](!briefOpen[0])}},
          h(Iter5Icon,{name:briefCount?'note':'check'}),
          h('div',{className:'i5-brief-title'},
            h('strong',null,L('接续其他 Agent 记忆文档','Inherit other agents\' memory docs')),
            h('small',null,
              !briefOn?L('未开启：到设置里打开后才会检测','Off: enable it in settings to start watching')
              :briefCount?L('检测到 ','Detected ')+briefCount+L(' 处变化',' changes')+(briefWhen?' · '+L('上次检查 ','last check ')+briefWhen:'')
              :L('暂无变化','No changes yet')+(briefWhen?' · '+L('上次检查 ','last check ')+briefWhen:''))),
          h('i',{className:'i5-brief-caret','data-open':briefOpen[0]?'true':'false'})),
        // 详情（抽屉）：逐条列「路径 · 类型 · 来源」；未开启时给去设置的行动提示
        briefOpen[0]?h('div',{className:'i5-brief-body','data-dam-brief-body':''},
          !briefOn?h('p',{className:'i5-muted'},L('该功能已被关闭。可在「设置 → 存储与外部记忆 → 接续其他 Agent 记忆文档」重新开启；开启后这里会列出被检测到的文件变化。','This feature is off by default. Enable it under Settings → Storage → Inherit other agents\' memory docs; changes will then be listed here.'))
          :briefChanged.length?h('ul',{className:'i5-brief-list'},
            briefChanged.map(function(c,i){return h('li',{key:String(c.path||i),'data-dam-brief-item':''},
              h('span',{className:'i5-brief-kind','data-kind':String(c.kind||'')},c.kind==='added'?L('新增','added'):c.kind==='removed'?L('移除','removed'):L('变更','changed')),
              h('code',{className:'i5-brief-path'},String(c.path||'')),
              c.source?h('span',{className:'i5-brief-src'},String(c.source)):null)}) )
          :h('p',{className:'i5-muted'},L('自上次检查以来没有变化。','No changes since the last check.')),
          h('p',{className:'i5-muted i5-brief-foot'},L('只报位置与时间，不摘录内容；模型按需读取绝对路径。','Reports locations and times only, never content; the model reads absolute paths on demand.')))
        :null)
      return h('div',{className:'i5-external-view'},
        briefRow,
        h('div',{className:'i5-info-callout'},h(Iter5Icon,{name:'handoff'}),h('div',null,h('h2',null,L('接入外部来源','Connect external sources')),h('p',null,L('查看已发现的工具记忆，按用户级或项目级接入。','Review discovered tool memories and import them to user or project memory.'))),h('button',{onClick:response.retry,disabled:busy[0]},L('重新扫描','Rescan'))),
        response.error?h(Iter5Error,{error:response.error,retry:response.retry}):null,
        message[0]?h('p',{className:'i5-success',role:'status'},message[0]):null,error[0]?h(Iter5Error,{error:error[0]}):null,
        response.loading?h(Loading):sources.length?h('div',{className:'i5-external-columns'},
          h('section',{className:'i5-card i5-external-index','aria-label':L('外部来源列表','External source list')},h('h2',null,L('我的来源','My sources'),' (',sources.length,')'),
            sources.map(function(s){return h('div',{className:'i5-external-source',key:s.id,'data-selected':String(id===s.id)},
              h('button',{className:'i5-external-select','aria-current':id===s.id?'true':undefined,onClick:function(){selected[1](s.id);search[1]('')}},h(Iter5Icon,{name:s.kind==='sessions'?'timeline':'folder'}),h('div',null,h('strong',null,s.name),h('small',null,s.tool),h('span',{className:'i5-tag'},s.importedUser||s.importedNotes?L('已接入','Imported'):L('已发现','Discovered')))),
              h('button',{className:'i5-source-toggle',role:'switch','aria-label':L('启用来源：','Enable source: ')+s.name,'aria-checked':s.enabled!==false,disabled:busy[0],onClick:function(){toggle(s)}},h('i')))}),
            h('button',{className:'i5-primary-soft',disabled:busy[0]||!sources.length,onClick:function(){act(async function(){var rows=sources.filter(function(s){return s.kind!=='sessions'&&s.enabled!==false&&!s.importedNotes});var added=0,skipped=sources.filter(function(s){return s.kind!=='sessions'&&s.enabled!==false&&s.importedNotes}).length,failed=[];for(var i=0;i<rows.length;i++){try{var r=await iter5Ops.importSource({source:rows[i].id,target:'project'});if(r&&(r.ok===false||r.error))throw Error(r.error||r.reason);if(r.skipped)skipped++;else added++}catch(e){failed.push(rows[i].name+': '+e.message)}}return{result:L('新增 / 跳过 / 失败：','Added / skipped / failed: ')+added+' / '+skipped+' / '+failed.length+(failed.length?'\n'+failed.join('\n'):''),partial:failed.length>0}})}},L('接入全部可用来源','Import all available'))),
          source?h(Iter5Card,{className:'i5-external-detail'},h('div',{className:'i5-section-heading'},h('h2',null,h(Iter5Icon,{name:'folder'}),source.name),h('span',{className:'i5-tag'},L('只读来源','Read-only source'))),
            h('div',{className:'i5-source-meta'},h('span',null,source.tool||''),h('span',null,source.kind==='sessions'?String(source.fileCount===undefined?'—':source.fileCount)+L(' 个会话文件',' session files'):L('记忆文件','Memory file'))),
            h('div',{className:'i5-external-content'},detail.error?h(Iter5Error,{error:detail.error,retry:detail.retry}):detail.loading?h(Loading):h(Iter5Document,{text:detail.data&&detail.data.content||L('该来源没有可展示的内容。','No displayable content in this source.')})),
            h('div',{className:'i5-info-callout'},h(Iter5Icon,{name:'check'}),h('p',null,L('接入只保存源文件链接；移动或删除原文件会影响读取；移除只处理已导入的片段，不删除原始来源文件。','Import saves source file links only. Moving or deleting the originals affects later reads. Removal never deletes source files.'))),
            h('div',{className:'i5-handoff-actions'},source.kind!=='sessions'?h(React.Fragment,null,h('button',{className:'i5-primary-soft',disabled:busy[0],onClick:function(){source.importedUser?removeOne('user'):importOne('user')}},source.importedUser?L('移除用户级接入','Remove user import'):L('接入用户级记忆','Import to user memory')),h('button',{className:'i5-primary',disabled:busy[0],onClick:function(){source.importedNotes?removeOne('project'):importOne('project')}},source.importedNotes?L('移除项目接入','Remove project import'):L('接入项目笔记','Import to project notes'))):null,h('button',{disabled:busy[0],onClick:findSource},L('在记忆中查找','Find in memory'))),search[0]?h('div',{className:'i5-info-callout'},h(Iter5Document,{text:search[0]})):null):null)
          :h(Iter5Empty,{title:L('尚未发现外部记忆','No external memory discovered'),text:L('安装或使用支持的工具后，重新扫描即可查看可用来源。','Rescan after using a supported tool to discover its memory.')}))
    }
    var iter5NoteDrafts = iter5Services.drafts.values.note
    var iter5CalendarDrafts = iter5Services.drafts.values.calendar
    function Iter5Note(props) {
      // ★批次 Y：draftKey=iter5Identity()（会话|工作区作用域，跨皮肤共享）；
      //   提交与回执均走当前提供者，按会话和工作区防重。
      //   载荷带 sessionId + expectedNotesPath（服务端 X2 必填；有快照时必须与当前会话相同）。
      var identity=iter5Identity(),draftKey=identity
      var draft=useState(function(){return draftKey && iter5NoteDrafts[draftKey] || ''}),busy=useState(false),error=useState(''),message=useState('')
      var alive=useRef(true)
      useEffect(function(){alive.current=true;function protect(e){if(!draft[0].trim())return;e.preventDefault();e.returnValue=''}window.addEventListener('beforeunload',protect);return function(){alive.current=false;window.removeEventListener('beforeunload',protect)}},[draft[0]])
      iter5Services.drafts.useMemoryOperation('note',draftKey,function(operation,initial){
        busy[1](operation.status==='pending');error[1](operation.error);message[1](operation.result)
        if(!initial && operation.status==='saved'){
          draft[1](function(current){return current===operation.submitted?'':current});if(props.onSaved)props.onSaved()
        }
      })
      function save(e){
        e.preventDefault();if(!draft[0].trim()||busy[0]||iter5Services.drafts.pending('note',draftKey))return
        var sid = iter5Services.scope().sessionId
        if(!sid || !props.source || (props.sessionId && sid !== props.sessionId)){error[1](L('会话或目标已变化，请刷新笔记表单。','Session or destination changed. Reload the note form.'));return}
        if (identity !== iter5Identity() || !iter5Ops.submitDraft('note',draftKey,draft[0],{content:draft[0].trim(),sessionId:sid,expectedNotesPath:props.source}))
          error[1](L('笔记保存暂不可用，请核对当前会话。','Note save unavailable. Check the session.'))
      }
      return h('form',{onSubmit:save,'data-i5-dirty':draft[0].trim()?'true':'false',className:'i5-note-form'},props.source?h('div',{className:'i5-note-destination'},h(Iter5Icon,{name:'note'}),h('div',null,h('strong',null,L('项目笔记','Project notes')),h('small',null,props.source))):null,h('label',{className:'i5-form-field'},L('值得记住的内容','Something worth remembering'),h('textarea',{'aria-label':L('追加项目笔记','Append project note'),rows:5,value:draft[0],placeholder:L('写下决定、发现，或下一次需要记住的细节…','A decision, a discovery, or a detail for next time…'),onChange:function(e){draft[1](e.target.value);if(draftKey){if(e.target.value)iter5NoteDrafts[draftKey]=e.target.value;else delete iter5NoteDrafts[draftKey]}}})),h('div',{className:'i5-toolbar i5-note-footer'},props.onClose?h('button',{type:'button',disabled:busy[0],onClick:function(){if(draft[0].trim()&&!window.confirm(L('放弃尚未保存的笔记？','Discard this unsaved note?')))return;delete iter5NoteDrafts[draftKey];draft[1]('');props.onClose()}},L('取消','Cancel')):null,h('button',{type:'submit',className:'i5-primary',disabled:busy[0]||!draft[0].trim()||!iter5Ops.supports('submitDraft')||!props.source},busy[0]?L('保存中…','Saving…'):L('追加','Append')),h('small',null,L('以追加方式保存，不覆盖已有笔记。','Appends without overwriting existing notes.'))),message[0]?h('p',{className:'i5-success',role:'status'},message[0]):null,error[0]?h(Iter5Error,{error:error[0]}):null)
    }
    function Iter5History(props) {
      var busy=useState(false),error=useState(''),message=useState(''),revision=useState(0)
      function reflect(){if(busy[0])return;busy[1](true);error[1]('');message[1]('');iter5Ops.reflect().then(function(r){if(r&&(r.ok===false||r.error))throw Error(r.error||r.reason);message[1](r.result||L('反思已生成','Reflection generated'));revision[1](revision[0]+1);if(props.onGenerated)props.onGenerated()}).catch(function(e){error[1](e.message)}).finally(function(){busy[1](false)})}
      return h('div',{className:'i5-history'},props.kind==='reflections'?h('div',{className:'i5-info-callout'},h(Iter5Icon,{name:'spark'}),h('div',null,h('strong',null,L('让经历，变成下一次的经验','Turn experience into a lesson for next time')),h('p',null,L('基于已有记录生成反思，保留原文供你回顾。','Generate a reflection from existing records, and keep the source for review.'))),h('button',{className:'i5-primary-soft',disabled:busy[0],onClick:reflect},busy[0]?L('生成中…','Generating…'):L('生成反思','Generate reflection'))):null,error[0]?h(Iter5Error,{error:error[0]}):null,message[0]?h('p',{className:'i5-success',role:'status'},message[0]):null,!props.actionOnly&&h(Iter5Browse,{key:props.kind+revision[0],nonce:props.nonce,intent:{category:props.kind,scope:'project'}}),props.kind==='logs' && iter5Services.view('logs')?h('details',{className:'i5-card i5-secondary-details'},h('summary',null,L('长期规则与原始日志工具','Long-term rules and original log tools')),h('div',{className:'i5-hosted'},h(iter5Services.view('logs')))):null)
    }
    function Iter5Workspaces(props) {
      var revision=useState(0),scale=useState(1),selected=useState(null),fitKey=useState(0)
      var result=useIter5Data(function(){return iter5Ops.relationships(revision[0]>0)},[props.nonce,revision[0]])
      var data=result.data,workspaces=data&&data.workspaces||[]
      var current=selected[0]&&workspaces.find(function(w){return w.path===selected[0].path})||workspaces.find(function(w){return w.path===iter5Services.scope().ws})||workspaces[0]
      var logs=workspaces.every(function(w){return typeof w.logCount==='number'})?workspaces.reduce(function(n,w){return n+w.logCount},0):null
      function resize(n){scale[1](Math.max(.55,Math.min(1.75,n)))}
      return h('div',{className:'i5-workspaces-view am-relationship'},h('details', { className: 'i5-native-summary' }, h('summary', null, L('工作区统计', 'Workspace statistics')), h('div',{className:'i5-stats i5-stats-three'},
        h(Iter5Stat,{icon:'folder',hue:'green',label:L('已发现工作区','Discovered workspaces'),value:data?workspaces.length:null,hint:(function(){var n=data&&data.workspaces?data.workspaces.length:0;var tot=data&&data.discoveredTotal?Number(data.discoveredTotal):0;var lim=data&&data.sampleLimit?Number(data.sampleLimit):0;if(lim&&tot>n)return L('活跃前 '+n+'（共发现 '+tot+' 个目录，按活跃度排序）','Top '+n+' of '+tot+' discovered, ranked by activity');return L('有记忆记录的工作空间','Workspaces with memory records')})()}),
        h(Iter5Stat,{icon:'timeline',hue:'purple',label:L('日志文件','Log files'),value:data?logs:null,hint:L('这些工作区中的记录累计','Records in these workspaces')}),
        h(Iter5Stat,{icon:'mindmap',hue:'blue',label:L('主题关联','Topic connections'),value:data&&data.graph&&Array.isArray(data.graph.links)?data.graph.links.length:null,hint:L('宿主返回的工作区关联','Workspace connections returned by the host')}))),
        result.error?h(Iter5Error,{error:result.error,retry:result.retry}):null,
        h('div',{className:'i5-map-columns'},h('section',{className:'i5-map-card'},h('div',{className:'i5-section-heading'},h('h2',null,L('记忆之间的连接','Connections between memories')),h('div',{className:'i5-button-group'},h('button',{'aria-label':L('缩小关系图','Zoom out'),onClick:function(){resize(scale[0]-.1)}},'−'),h('span',{className:'i5-muted'},Math.round(scale[0]*100)+'%'),h('button',{'aria-label':L('放大关系图','Zoom in'),onClick:function(){resize(scale[0]+.1)}},'+'),h('button',{onClick:function(){scale[1](1);fitKey[1](fitKey[0]+1)}},L('适应','Fit')))),
          result.loading?h(Loading):workspaces.length?h('div',{className:'i5-map-canvas'},h(Iter5WorkspaceGraph,{current:current,workspaces:workspaces,graph:data.graph,scale:scale[0],fitKey:fitKey[0],onSelect:selected[1]})):h(Iter5Empty,{title:L('连接，从第一份记忆开始','Connections start with your first memory'),text:L('工作区积累了日志与主题后，关系会在这里逐渐展开。','As workspaces collect records and topics, their connections appear here.')}),
          h('div',{className:'i5-map-legend'},h('span',null,L('中心：当前选择','Center: selection')),h('span',null,L('实线：主题归属','Solid: source')),h('span',null,L('虚线：共享主题','Dashed links: shared topics')))),
          current?h('section',{className:'i5-map-detail'},h('div',{className:'i5-source-heading'},h('span',{className:'i5-badge i5-badge-lg','data-hue':'green'},h(Iter5Icon,{name:'folder'})),h('div',null,h('h2',null,current.name||pathName(current.path)),h('small',null,L('工作区记忆节点','Workspace memory node')))),
            current.summary?h(Iter5Document,{text:current.summary}):h('p',{className:'i5-muted'},L('这个工作区暂未生成摘要。','No summary has been generated for this workspace.')),
            h('h3',null,L('记忆主题','Memory topics')),iter5UniqueTopics(current.items||[]).length?h('div',{className:'i5-topic-list'},iter5UniqueTopics(current.items||[]).map(function(item,i){return h('div',{key:i},h(Iter5Icon,{name:'note'}),typeof item==='string'?item:JSON.stringify(item))})):h('p',{className:'i5-muted'},L('暂无主题','No topics yet')),
            h('div',{className:'i5-source-origin'},h('strong',null,L('工作区来源','Workspace source')),h('small',null,current.path),current.dateRange?h('small',null,current.dateRange):null),
            current.path===iter5Services.scope().ws?h('button',{className:'i5-primary-soft',onClick:function(){props.onNav('library')}},L('查看本工作区记忆','Open workspace memory'),' →'):h('p',{className:'i5-muted'},L('可在宿主侧栏切换到该工作区，继续查看记忆。','Switch to this workspace in the host sidebar to explore its memory.'))):null),
        h('div',{className:'i5-toolbar'},h('button',{disabled:result.loading,onClick:function(){revision[1](revision[0]+1)}},result.loading?L('更新中…','Refreshing…'):L('重新整理工作区','Refresh workspace map')),h('small',null,data&&data.generatedAt?L('生成于 ','Generated at ')+new Date(data.generatedAt).toLocaleString():L('摘要与关系来自宿主工作区汇总。','Summaries and links come from the host workspace index.'))))
    }
