    // Source embedded by tools/build-iter5-skin.mjs inside the host React factory.
    function iter5Identity() { return iter5Services.scope().identity }
    /* ★★2026-10-26 修「点上下文页卡死 / 渲染进程崩溃」：500ms 轮询无条件 setState。
     *   每 500ms 构造新字符串（值同引用不同）⇒ React 认不等 ⇒ 必然重渲染
     *   ⇒ 每秒 2 次全量重渲染 ⇒ CPU 打满 + 内存堆积 ⇒ 切页时渲染进程被系统杀掉。
     *   崩溃日志无 JS 异常、只有 ResizeObserver loop ⇒ 正是渲染循环持续触发的典型症状。
     *   修法：值不变则不 setState（唯一封装，所有 500ms 调用点共用）。
     */
    /* ★★#532（2026-11-04）：第二个形参 `readState` 是**状态值**、不是读取函数 —— 删掉它，统一函数式更新。
     *
     * 【真缺陷（真调用实测）】两个调用点传的都是 useState 的**值**（字符串，形如 "sid|ws"），
     *   旧实现却按函数调用 `readState()` ⇒ 抛 TypeError: "sid|ws" is not a function
     *   ⇒ 被本函数的 try/catch **静默吞掉** ⇒ setter **0 次**被调用
     *   ⇒ 切会话 / 切工作区后身份永不更新（页面一直停在旧工作区的数据上）。
     *   ★空字符串（首帧尚未取到会话时）`'' && ...` 恰好短路 ⇒ 看起来正常，
     *     这正是它长期没被发现的原因：只有拿到非空身份的机器才 100% 失效。
     *
     * 【修法】删掉该形参、只留 (setter)，统一用**函数式更新**：
     *   值相同 ⇒ 返回同一引用 ⇒ React bail out（不重渲染 ⇒ 500ms 轮询不产生渲染风暴）；
     *   值不同 ⇒ 正常提交。**不再保留「字符串或函数」的双契约**。
     *   ★改这个函数必须同批改两个调用点（ui.js 的 Iter5Page / surfaces.js 的 Iter5HostSettings）：
     *     本函数在生成区里被**定义两份**（ui.js / surfaces.js），只改一份 = 半修。
     */
    function iter5SyncIdentityIfChanged(setter) {
      try {
        var next = iter5Identity()
        setter(function (prev) { return prev === next ? prev : next })
      } catch (e) { /* fail-soft */ }
    }
    function Iter5Icon(props) {
      var paths = {
        spark: 'm12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6zM20 2v4M18 4h4',
        heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z',
        folder: 'M3 7V4h6l3 3h9v13H3zM3 9h18',
        timeline: 'M12 3a9 9 0 1 1-6.4 2.6M3 3v6h6M12 7v5l3 2',
        pulse: 'M2 12h5l3-8 4 16 3-8h5',
        note: 'M6 3h8l4 4v14H6zM14 3v5h5M9 12h6M9 16h6',
        search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
        check: 'm5 12 4 4L19 6M21 12a9 9 0 1 1-5-8',
        home: 'M3 11 12 3l9 8M5 10v11h5v-7h4v7h5V10',
        library: 'M4 4h16v16H4zM8 8h8M8 12h6',
        handoff: 'M7 7h10v10H7zM3 12V3h9M21 12v9h-9M10 14l4-4',
        calendar: 'M4 5h16v16H4zM8 3v4M16 3v4M4 11h16',
        skills: 'm12 3 3 6 6 3-6 3-3 6-3-6-6-3 6-3z',
        recall: 'M4 5h16v12H9l-5 4zM8 9h8M8 13h5',
        mindmap: 'M4 4h5v5H4zM15 15h5v5h-5zM4 15h5v5H4zM6 9v6M9 6h8v9',
        storage: 'M4 5h16v5H4zM4 14h16v5H4zM7 7h2M7 16h2',
        settings: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
        lock: 'M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4M12 14v3',
      }
      return h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[props.name] || paths.library }))
    }
    function Iter5Tabs(props) {
      return h('div', { className: 'i5-tabs', role: 'tablist', 'aria-label': props.label }, props.items.map(function (it, idx) {
        var selected = props.value === it[0]
        return h('button', { key: it[0], id: props.id + '-tab-' + it[0], role: 'tab', type: 'button', 'aria-selected': selected, 'aria-controls': props.id + '-panel', tabIndex: selected ? 0 : -1,
          onClick: function () { props.onChange(it[0]) },
          onKeyDown: function (e) {
            var next = e.key === 'Home' ? 0 : e.key === 'End' ? props.items.length - 1 : e.key === 'ArrowRight' ? (idx + 1) % props.items.length : e.key === 'ArrowLeft' ? (idx + props.items.length - 1) % props.items.length : -1
            if (next < 0) return
            e.preventDefault(); props.onChange(props.items[next][0])
            var node = e.currentTarget.parentNode.children[next]; if (node) node.focus()
          } }, it[1], it[2] ? h('span', { className: 'i5-dirty-dot', 'aria-label': L('未保存', 'Unsaved') }) : null)
      }))
    }
    function Iter5Screws() { return h(React.Fragment, null, ['tl','tr','bl','br'].map(function (corner) { return h('span', { key: corner, className: 'i5-screw i5-screw-' + corner, 'aria-hidden': true }) })) }
    function Iter5Card(props) { return h('section', { className: 'i5-card ' + (props.className || '') }, props.title ? h('h2', { className: 'i5-card-title' }, props.icon ? h('span', { className: 'i5-badge', 'data-hue': props.hue || 'blue' }, h(Iter5Icon, { name: props.icon })) : null, props.title) : null, props.children) }
    function Iter5Error(props) {
      // Only an explicit denial identifies this state; an unavailable service is not a permission failure.
      var denied = /\b(?:EACCES|EPERM|forbidden)\b|HTTP 403\b|权限不足|拒绝访问/i.test(String(props.error || ''))
      return h('div', { className: 'i5-error', 'data-denied': denied ? 'true' : undefined, role: 'alert' },
        denied ? h(Iter5Icon, { name: 'lock' }) : null,
        h('div', { className: 'i5-error-copy' }, h('strong', null, denied ? L('访问被拒绝', 'Access denied') : props.title || L('操作未完成', 'Action incomplete')), h('p', null, props.error), denied ? h('p', null, L('请核对当前目录和宿主的访问权限；权限恢复后可重试。', 'Check the current directory and host access permissions, then retry once access is restored.')) : null),
        props.retry ? h('button', { type: 'button', onClick: props.retry }, L('重试', 'Retry')) : null)
    }
    // Never accept a response issued for a different session/workspace or an unmounted view.
    function useIter5Data(loader, deps) {
      var pair = useState({ data: null, error: '', loading: true })
      var retry = useState(0)
      var identity = iter5Identity()
      var requestKey = JSON.stringify([identity, retry[0]].concat(deps || []))
      useEffect(function () {
        var alive = true
        pair[1]({ key: requestKey, data: null, error: '', loading: true })
        Promise.resolve().then(loader).then(function (data) {
          if (alive && identity === iter5Identity()) pair[1]({ key: requestKey, data: data, error: '', loading: false })
        }, function (e) {
          if (alive && identity === iter5Identity()) pair[1]({ key: requestKey, data: null, error: String(e && e.message || e), loading: false })
        })
        return function () { alive = false }
      }, [identity, retry[0]].concat(deps || []))
      // Do not show the previous file under a new selection before the effect runs.
      return Object.assign({}, pair[0].key === requestKey ? pair[0] : { data: null, error: '', loading: true }, { retry: function () { retry[1](function (n) { return n + 1 }) } })
    }
    function Iter5Browse(props) {
      var rowsData = useIter5Data(iter5Reads.library, [props.nonce])
      var intent = props.intent || {}
      var filter = useState(intent.category || 'all'), scope = useState(intent.scope || 'all'), query = useState(''), selected = useState(intent.path || '')
      var append = useState(function(){return !!iter5NoteDrafts[iter5Identity()]})
      var reader = useRef(null)
      var rows = rowsData.data ? rowsData.data.rows.filter(function (r) {
        return (filter[0] === 'all' || r.kind === filter[0]) && (scope[0] === 'all' || r.scope === scope[0]) && (r.label + ' ' + r.path).toLowerCase().indexOf(query[0].toLowerCase()) >= 0
      }) : []
      var chosen = rows.filter(function (r) { return r.path === selected[0] })[0] || rows[0]
      var path = chosen && chosen.path || ''
      var file = useIter5Data(function () { return iter5Reads.file(rowsData.data, path) }, [path, props.nonce])
      useEffect(function () {
        var el = reader.current, main = el && el.closest('.i5-main')
        if (!main) return
        function fit() {
          var top = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop
          el.style.setProperty('--i5-reading-height', Math.max(260, main.clientHeight - top - 20) + 'px')
        }
        fit()
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
        if (observer) {
          observer.observe(main)
          if (main.firstElementChild) observer.observe(main.firstElementChild)
          var toolbar = el.parentElement.previousElementSibling
          if (toolbar) observer.observe(toolbar)
        }
        return function () { if (observer) observer.disconnect() }
      }, [rowsData.loading, append[0], props.nonce])
      function selectFile(next) {
        selected[1](next)
        var el = reader.current, main = el && el.closest('.i5-main')
        if (main && main.clientWidth - 40 < 740) requestAnimationFrame(function () {
          if (!el.isConnected) return
          el.scrollIntoView({ block: 'start', behavior: 'instant' })
          el.querySelector('h2').focus({ preventScroll: true })
        })
      }
      if (rowsData.error) return h(Iter5Error, { error: rowsData.error, retry: rowsData.retry })
      if (rowsData.loading) return h(Iter5MemoryLoading)
      if (append[0]) return h('section', { className: 'i5-note-page' },
        h('h2', null, L('追加项目笔记', 'Append project note')),
        h('p', { className: 'i5-muted' }, L('记录决定、补充信息与下一步行动。', 'Record decisions, supporting details and next actions.')),
        h(Iter5Note, { source: rowsData.data.notesPath, sessionId: rowsData.data.noteSessionId, onSaved: rowsData.retry, onClose: function () { append[1](false) } }))
      return h('div', { className: 'i5-panel i5-instrument' }, h(Iter5Screws),
        h('div', { className: 'i5-ph' }, h('h2', null, L('记忆文件', 'Memory files')), h('span', { className: 'i5-ph-right i5-num' }, rows.length)),
        h('div', { className: 'i5-toolbar' },
          h('input', { type: 'search', placeholder: L('按标题或路径筛选', 'Filter titles or paths'), 'aria-label': L('筛选记忆文件', 'Filter memory files'), value: query[0], onChange: function (e) { query[1](e.target.value) } }),
          h('select', { 'aria-label': L('记忆范围', 'Memory scope'), value: scope[0], onChange: function (e) { scope[1](e.target.value) } }, [['all', L('全部范围', 'All scopes')], ['user', L('用户级', 'User')], ['project', L('本项目', 'This project')]].map(function (x) { return h('option', { key: x[0], value: x[0] }, x[1]) })),
          h('select', { 'aria-label': L('记忆分类', 'Memory category'), value: filter[0], onChange: function (e) { filter[1](e.target.value) } }, [['all', L('全部分类', 'All categories')], ['user', L('用户偏好', 'Preferences')], ['notes', L('项目笔记', 'Notes')], ['logs', L('日志', 'Logs')], ['reflections', L('反思', 'Reflections')]].map(function (x) { return h('option', { key: x[0], value: x[0] }, x[1]) })),
          h('button', { onClick: function () { if (append[0] && !window.confirm(L('关闭笔记编辑区？未保存的内容将丢失。', 'Close the note editor and discard unsaved text?'))) return; append[1](!append[0]) }, 'aria-expanded': append[0] }, L('追加笔记', 'Append note'))),
        h('div', { className: 'i5-list-detail', 'data-empty': String(rows.length === 0) },
          h('div', { className: 'i5-card i5-file-list', 'aria-label': L('记忆文件', 'Memory files') }, rows.length ? rows.map(function (r) {
              return h('button', { key: r.path, className: 'i5-file', 'aria-current': r.path === path ? 'true' : undefined, onClick: function () { selectFile(r.path) } }, h('span', { className: 'i5-type-led', 'aria-hidden': true, 'data-hue': r.kind === 'user' ? 'pink' : r.kind === 'reflections' ? 'purple' : 'blue' }, h(Iter5Icon, { name: r.kind === 'user' ? 'heart' : 'note' })), h('span', { className: 'i5-file-copy' }, h('strong', null, r.label), h('small', null, r.kind === 'user' ? L('长期偏好与规则', 'Lasting preferences and rules') : r.kind === 'notes' ? L('项目笔记', 'Project notes') : r.kind === 'logs' ? L('每日日志', 'Daily log') : L('反思记录', 'Reflection')), h('span', { className: 'i5-tag' }, r.scope === 'user' ? L('用户级', 'User') : L('本项目', 'Workspace'))), h('small', null, fmtSize(r.size)))
          }) : h('p', { className: 'i5-empty' }, L('没有符合条件的记忆文件', 'No matching memory files'))),
          h('section', { ref: reader, className: 'i5-card i5-source-card', 'aria-label': L('记忆详情', 'Memory detail') },
            h('div', { className: 'i5-source-heading' }, h('span', { className: 'i5-badge', 'data-hue': 'blue' }, h(Iter5Icon, { name: 'note' })), h('h2', { tabIndex: -1 }, chosen ? chosen.label : L('记忆详情', 'Memory detail'))),
            chosen ? h('div', { className: 'i5-source-meta' }, h('span', { className: 'i5-tag' }, chosen.scope === 'user' ? L('用户偏好', 'User preferences') : L('项目记忆', 'Project memory')), h('span', null, fmtSize(chosen.size)), chosen.date ? h('time', null, chosen.date) : null) : null,
            file.error ? h(Iter5Error, { title: L('读取失败', 'Unable to read'), error: file.error, retry: file.retry }) : file.loading && path ? h(Loading) : chosen && file.data ? h(Iter5Document, { text: file.data.content || L('文件暂无内容。', 'This file is empty.') }) : h(Iter5Empty, { title: query[0] || filter[0] !== 'all' || scope[0] !== 'all' ? L('没有符合条件的记忆文件', 'No matching memory files') : L('暂无记忆记录', 'No memory records yet'), text: L('调整筛选条件，或追加新的项目笔记。', 'Adjust the filters or append a project note.') }, h('button', { className: 'i5-primary', disabled: !iter5Ops.supports('submitDraft'), onClick: function () { append[1](true) } }, L('追加笔记', 'Append note'))),
            chosen ? h('div', { className: 'i5-source-origin' }, h('strong', null, L('文件来源', 'Source file')), h('small', null, file.data && file.data.path || path)) : null)))
    }
    function Iter5Page(props) {
      var page = useState(function () { return iter5Routes.fromTab(controller.panelTab()) })
      var refresh = useState(0), space = useState('drawer'), identityState = useState(iter5Identity), intent = useState(null), focus = useState(false)
      var lastTab = useRef(controller.panelTab())
      var root = useRef(null), navigation = useRef(null)
      var content = useRef(null)
      var deep = useIter5Theme(), skinStyle = useIter5Style(), identity = iter5Identity()
      useEffect(function () {
        var el = root.current
        if (!el) return
        function measure() {
          var w = el.clientWidth
          space[1](iter5NavSpace(w))
          el.setAttribute('data-narrow', String(w < 900))
        }
        measure()
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
        if (observer) observer.observe(el)
        return function () { if (observer) observer.disconnect() }
      }, [])
      // The host conversation surface scrolls above a floating composer. Use its
      // measured padding so our own scroller and save bar remain above that composer.
      useEffect(function () {
        var el = root.current, area = el && el.closest('[data-conversation-scroll]')
        if (!el || !area) return
        function fit() {
          var style = getComputedStyle(area)
          var height = area.clientHeight - (parseFloat(style.paddingBottom) || 0) - (parseFloat(style.paddingTop) || 0)
          var composer = document.querySelector('[data-composer-card]')
          if (composer) {
            var boundary = composer.getBoundingClientRect().top - area.getBoundingClientRect().top
            if (boundary > 0) height = Math.min(height, boundary)
          }
          el.style.height = Math.max(240, height) + 'px'
          el.style.maxHeight = Math.max(240, height) + 'px'
        }
        fit()
        var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
        var mo = typeof MutationObserver === 'function' ? new MutationObserver(fit) : null
        if (ro) ro.observe(area)
        var composer = document.querySelector('[data-composer-card]')
        if (ro && composer) ro.observe(composer)
        if (mo) mo.observe(area, { attributes: true, attributeFilter: ['style', 'class'] })
        window.addEventListener('resize', fit)
        return function () { if (ro) ro.disconnect(); if (mo) mo.disconnect(); window.removeEventListener('resize', fit) }
      }, [])
      useEffect(function () { return controller.subscribe(function () {
        var next = controller.panelTab()
        if (next !== lastTab.current) {
          var frame = navigation.current
          if (frame && (frame.editing || !canLeave())) return
          lastTab.current = next
          clearDraft()
          if (frame) frame.reset()
          intent[1](null); page[1](iter5Routes.fromTab(next))
        }
      }) }, [])
      // ★#532：只传 setter —— 身份值由函数式更新里的 prev 提供（旧第二实参 identityState[0] 是字符串，被当函数调用 ⇒ 静默 0 次）。
      useEffect(function () { var timer = setInterval(function () { iter5SyncIdentityIfChanged(identityState[1]) }, 500); return function () { clearInterval(timer) } }, [])
      function canLeave() {
        return !root.current || !root.current.querySelector('[data-i5-dirty="true"]') ||
          window.confirm(L('有未保存的修改，确定离开？','Discard unsaved changes and leave?'))
      }
      function clearDraft() {
        if (page[0] === 'settings') delete iter5SettingsDrafts[iter5Identity() + '|workbench']
      }
      function visit(id,options) {
        var target = iter5Routes.byId[id]
        clearDraft()
        intent[1](options || null); page[1](id)
        if (!target.local) {
          lastTab.current = target.tab
          controller.setPanelTab(target.tab)
        }
      }
      var nonce = String(props.nonce || 0) + ':' + refresh[0]
      var Component = iter5Routes.byId[page[0]].component
      var frame = useIter5Navigation({
        page:page[0], space:space[0], root:root, style:skinStyle, focus:focus[0],
        toggleFocus:function(){ focus[1](!focus[0]) },
        refresh:function(){ if(canLeave()){ clearDraft(); refresh[1](refresh[0]+1) } },
        canLeave:canLeave, clearDraft:clearDraft, visit:visit
      })
      navigation.current = frame
      useEffect(function () {
        var el = root.current
        if (!el || !el.addEventListener) return
        function jump(e) {
          if (iter5Routes.byId[e.detail]) navigation.current.visit(e.detail)
        }
        el.addEventListener('dam-assistant-visit',jump)
        return function () { el.removeEventListener('dam-assistant-visit',jump) }
      }, [])
      useEffect(function(){ if(content.current) content.current.scrollTop=0 },[frame.id])
      return h('div', { ref: root, 'data-iter5': '', 'data-am-skin': ITER5_APPEARANCE_ID, 'data-native-workbench': '', 'data-i5-style': skinStyle, 'data-page': frame.id,
        'data-nav':frame.mode, 'data-nav-editing':String(frame.editing), 'data-floating':String(frame.floating), 'data-deep': deep ? 'true' : 'false', 'data-focus': String(focus[0]), role: focus[0] ? 'dialog' : undefined, 'aria-modal': focus[0] ? true : undefined, 'aria-label': focus[0] ? L('记忆工作台', 'Memory workbench') : undefined, onKeyDown: function (e) {
        if (frame.onKey(e) || !focus[0]) return
        if (e.key === 'Escape' && !root.current.querySelector('.i5-dialog')) { e.stopPropagation(); focus[1](false) }
        if (e.key === 'Tab') {
          var nodes = Array.from(root.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea,[tabindex="0"]')).filter(function (n) { return n.offsetParent !== null && n.tabIndex >= 0 })
          if (!nodes.length) return
          if (e.shiftKey && document.activeElement === nodes[0]) { e.preventDefault(); nodes[nodes.length - 1].focus() }
          else if (!e.shiftKey && document.activeElement === nodes[nodes.length - 1]) { e.preventDefault(); nodes[0].focus() }
        }
      }, style: { '--am-nav-width':frame.width+'px', '--dam-user-scale': FONT_SCALE_VALUES[fontScale] || '1', '--i5-blue': accentTheme !== 'deepseek' && ACCENT_VALUES[accentTheme] ? 'color-mix(in srgb, ' + ACCENT_VALUES[accentTheme] + ' 70%, var(--i5-text))' : undefined, '--i5-fill': accentTheme !== 'deepseek' ? ACCENT_VALUES[accentTheme] : undefined } },
        frame.bar, frame.shade, frame.rail, frame.more,
        h('main', { ref:content, className:'i5-main', key:identity, 'aria-label':frame.title },
          frame.body || (!iter5Available(page[0]) ? h('p',{role:'status'},L('当前数据源未提供此功能。','Unavailable from this provider.')) : h(Component, { key:page[0]+':'+nonce+':'+JSON.stringify(intent[0]), nonce:nonce, actionHost:frame.actionHost, homeView:frame.homeView, onNav:frame.visit, intent:intent[0] }))))
    }
