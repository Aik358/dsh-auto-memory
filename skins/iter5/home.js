    // Display preference only. No feature permissions or backend settings are changed.
    var ITER5_HOME_KEY = 'dsh-auto-memory.home-view.v1'
    var iter5HomeViews = [
      ['daily', '日常', 'Daily'], ['diagnostics', '专业', 'Diagnostics']
    ]
    function iter5HomePreference() {
      try {
        var saved = localStorage.getItem(ITER5_HOME_KEY)
        if (iter5HomeViews.some(function (item) { return item[0] === saved })) return saved
      } catch (_) {}
      return 'daily'
    }
    function iter5WeekActivity(rows) {
      var end = new Date()
      var days = Array.from({length:7},function (_,i) {
        var d = new Date(end)
        d.setDate(end.getDate() - 6 + i)
        return { date:iter5Date(d), count:0 }
      })
      var byDate = new Map(days.map(function (item) {return [item.date,item]}))
      rows.forEach(function (row) {
        if (row.kind !== 'logs' && row.kind !== 'reflections') return
        var day = byDate.get(row.date)
        if (day) day.count++
      })
      var peak = Math.max(1, ...days.map(function (item) {return item.count}))
      return h('figure',{className:'am-home-week'},
        h('figcaption',null,L('近七天 · 日志与反思','Last seven days · logs and reflections')),
        h('ol',null,days.map(function (item) {
          return h('li',{key:item.date,'data-active':item.count>0,title:item.date + ' · ' + item.count},
            h('span',null,item.count),h('i',{'aria-hidden':true,style:{height:(item.count/peak*36)+'px'}}),
            h('time',{dateTime:item.date},item.date.slice(5).replace('-','/')))
        })))
    }
    function Iter5Home(props) {
      var choice = props.homeView || 'daily'
      var result = useIter5Data(function(){ return iter5Reads.overview('summary') }, [props.nonce])
      var data = result.data || {}, memory = data.memory, handoff = data.handoff
      var pro = choice === 'diagnostics'

      // Keep the meter and agenda interactive while snippets load.
      var snippets = useState(null)
      useEffect(function () {
        if (!memory || pro || !memory.recent.length) return
        var active = true
        iter5Reads.overviewPreviews(memory).then(function (values) {
          if (active) snippets[1]({ memory:memory, values:values })
        }, function () { /* stale catalog: use sizes until the new scope is loaded */ })
        return function () { active = false }
      },[memory,pro])
      var previews = snippets[0] && snippets[0].memory === memory ? snippets[0].values : {}
      var water = handoff && handoff.waterLevel
      var known = water && water.modelKnown !== false && water.window > 0 && Number.isFinite(water.ratio) && water.ratio >= 0
      var threshold = water && Number.isFinite(water.threshold) && water.threshold > 0 ? water.threshold : null
      var hot = known && threshold !== null && water.ratio >= threshold
      var missing = result.loading ? L('读取中…','Loading…') : L('暂不可用','Unavailable')
      var recent = memory && memory.recent
      var stats = memory && memory.autoStats
      var timestamp = stats && stats.lastAt
      var last = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp).toLocaleString() : null
      var day = iter5Date(new Date())
      var events = data.calendar && Array.isArray(data.calendar.entries) ? data.calendar.entries.filter(function (e) {return e.date === day})
        .sort(function (a,b) {return String(a.time || '').localeCompare(String(b.time || ''))}) : null
      function link(page, text, kind) {
        return h('button', {className:kind || 'i5-link', 'data-home-link':page, disabled:!iter5Available(page), onClick:function () { props.onNav(page) }},text)
      }
      function metric(label, value) {
        return h('div',null,h('dt',null,label),h('dd',null,value == null || value === '' ? missing : value))
      }
      function percent(value) { return Math.round(value * 100) + '%' }
      var status = !memory ? missing : memory.rows.length ? L('记忆库可读取','Library available') : L('记忆库暂无记录','Library is empty')
      var issues = result.error || data.partial
      var head = h('section',{className:'am-home-status','data-warning':!!(issues || hot)},
        h('div',null,h('strong',null,status),h('small',null,last ? L('上次自动沉淀 · ','Last capture · ') + last :
          memory ? L('暂无自动沉淀时间','No capture time available') : L('当前工作区','Current workspace'))),
        issues ? h('button',{onClick:result.retry},L('重试读取','Retry')) : link('library',L('打开记忆库','Open library'),'i5-primary'))
      var context = h('section',null,h('header',null,h('h3',null,L('会话接续','Handoff')),link('handoff',L('查看接续','Open handoff'))),
        h('strong',null, handoff && handoff.wsBound === false ? L('未绑定工作区','No workspace') : hot ? L('已达到接续阈值 · ','Handoff threshold reached · ') + percent(water.ratio) :
          known ? L('上下文已用 ','Context used ') + percent(water.ratio) : missing),
        known ? h('progress',{max:1,value:Math.min(1,water.ratio),'aria-label':L('上下文用量','Context usage')}) : null,
        pro ? h('dl',null,
          metric(L('已用 / 容量','Used / capacity'),known && Number.isFinite(water.tokens) ? water.tokens.toLocaleString() + ' / ' + water.window.toLocaleString() : null),
          metric(L('接续阈值','Threshold'),threshold === null ? null : percent(threshold)),
          metric(L('计量来源','Meter source'),water && (water.source || water.meter))) : null)
      var content
      if (pro) {
        content = h('div',{className:'am-home-columns'},context,
          h('section',null,h('header',null,h('h3',null,L('检索与记录','Retrieval and records')),link('recall',L('唤起回顾','Recall review'))),
            h('dl',null,metric(L('检索档位','Retrieval tier'),data.semantic && data.semantic.resolvedTier),
              metric(L('记忆文件','Memory files'),memory && memory.rows.length),
              metric(L('自动沉淀','Auto captures'),stats && stats.count),
              metric(L('今日日程','Today’s events'),events && events.length)),
            link('storage',L('存储与维护','Storage and maintenance')),
            iter5Available('tuning') && link('tuning',L('开发者参数','Developer parameters'))))
      } else {
        content = h('div',{className:'am-home-columns'},
          h('section',null,h('header',null,h('h3',null,L('最近记录','Recent records')),link('mindmap',L('工作区关系','Connections'))),
            memory && memory.rows.length ? iter5WeekActivity(memory.rows) : null,
            h('div',{className:'i5-native-recent'},recent && recent.length ? recent.slice(0,ITER5_RECENT_LIMIT).map(function (row) {
              return h('button',{key:row.path,onClick:function(){props.onNav('library',{path:row.path})}},
                h('strong',null,row.kind === 'logs' ? L('日志 · ','Log · ') + row.label : row.kind === 'reflections' ? L('反思 · ','Reflection · ') + row.label : row.label),h('small',null,previews[row.path] || fmtSize(row.size)))
            }) : memory ? L('新记录会显示在这里。','New records will appear here.') : missing)),
          h('div',null,context,
            h('section',null,h('header',null,h('h3',null,L('今日日程','Today’s schedule')), h('small',null,day)),
              h('button',{className:'i5-daily-card',disabled:!iter5Available('calendar'),onClick:function(){props.onNav('calendar')}},
                events ? events.length ? [events[0].time,events[0].title].filter(Boolean).join(' · ') : L('今天没有安排','No events today') : missing))))
      }
      return h('div', {className:'am-home','data-home-view':choice,'aria-busy':result.loading},head,
        issues ? h('p',{role:'status'},result.error || L('部分数据暂不可用，已保留可读取的内容。','Some data is unavailable.')) : null,content)
    }
