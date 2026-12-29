    // C35: a contextual record list, using the same guarded API reads as the library.
    function Iter5QuickPanel(props) {
      var result = useIter5Data(iter5Reads.quickPanel, [props.nonce])
      var query = useState(''), selected = useState(null), writing = useState(function () { return !!iter5NoteDrafts[iter5Identity()] })
      var state = result.data
      var rows = state ? state.recent : []
      rows = rows.filter(function (r) { return (r.label + ' ' + r.path).toLowerCase().indexOf(query[0].toLowerCase()) >= 0 })
      var chosen = rows.find(function (row) { return selected[0] && row.path === selected[0].path && selected[0].identity === state.scope.identity })
      var file = useIter5Data(function () { return iter5Reads.file(state, chosen && chosen.path) }, [chosen && chosen.path, props.nonce])
      function mayLeave() {
        var root = document.querySelector('[data-native-quick-panel]')
        if (!root || !root.querySelector('[data-i5-dirty=true]')) return true
        if (!window.confirm(L('有未保存的笔记，确定放弃并离开？', 'Discard the unsaved note and leave?'))) return false
        delete iter5NoteDrafts[iter5Identity()]
        return true
      }
      return h('div', { 'data-native-quick-panel': '', className: 'i5-native-quick' },
        h('div', { className: 'i5-quick-scroll' },
          h('div', { className: 'i5-quick-workspace' }, h(Iter5Icon, { name: 'folder' }), h('strong', null, L('当前工作区', 'Workspace')), h('span', { title: state && state.ws || '' }, state && state.ws ? pathName(state.ws) : L('尚未选择', 'Not selected'))),
          h('label', { className: 'i5-quick-search' }, h(Iter5Icon, { name: 'search' }), h('input', { type: 'search', value: query[0], placeholder: L('筛选记忆', 'Filter memories'), 'aria-label': L('筛选面板记忆', 'Filter panel memories'), onChange: function (e) { query[1](e.target.value) } })),
          result.error ? h(Iter5Error, { error: result.error, retry: result.retry }) : result.loading ? h(Loading) :
            h('div', { className: 'i5-quick-records' }, rows.length ? rows.slice(0, 3).map(function (r) {
              return h('button', { key: r.path, className: 'i5-quick-record', 'aria-expanded': !!chosen && chosen.path === r.path, onClick: function () { selected[1](chosen && chosen.path === r.path ? null : { path: r.path, identity: state.scope.identity }) } },
                h('span', { className: 'i5-quick-icon', 'data-kind': r.kind }, h(Iter5Icon, { name: r.kind === 'logs' ? 'calendar' : 'note' })),
                h('span', { className: 'i5-quick-copy' }, h('strong', null, r.kind === 'notes' ? L('项目笔记', 'Project notes') : r.kind === 'logs' ? L('每日日志', 'Daily log') : r.kind === 'reflections' ? L('阶段反思', 'Reflections') : r.label),
                  h('span', null, state.previews[r.path] || r.date || r.label), h('small', null, h(Iter5Icon, { name: 'folder' }), r.scope === 'user' ? L('用户级', 'User') : state && state.ws ? pathName(state.ws) : L('本项目', 'Workspace'), ' · ', r.date || fmtSize(r.size))))
            }) : h(Iter5Empty, { title: query[0] ? L('没有匹配的记忆', 'No matching memories') : L('还没有记录', 'No records yet'), text: L('调整筛选条件，或追加项目笔记。', 'Adjust the filter or append a project note.') })),
          chosen ? h('section', { className: 'i5-quick-detail' }, h('h3', null, chosen.label), file.error ? h(Iter5Error, { error: file.error, retry: file.retry }) : file.loading ? h(Loading) : h(Iter5Document, { text: file.data && file.data.content || '' })) : null,
          writing[0] ? h('section', { className: 'i5-quick-editor' }, h('h3', null, L('追加项目笔记', 'Append project note')), h(Iter5Note, { persistDraft: 'panel', source: state && state.notesPath, sessionId: state && state.noteSessionId, onSaved: result.retry })) : null),
        h('footer', { className: 'i5-quick-actions' },
          h('button', { 'data-dam-btn': '', 'aria-expanded': writing[0], disabled: !iter5Ops.supports('submitDraft'), onClick: function () { if (!writing[0] || mayLeave()) writing[1](!writing[0]) } }, h(Iter5Icon, { name: 'note' }), L('追加笔记', 'Append note')),
          h('button', { 'data-dam-btn': '', onClick: function () { if (mayLeave()) props.onExpand() } }, h(Iter5Icon, { name: 'library' }), L('展开分区', 'All sections')),
          h('button', { 'data-dam-btn': '', className: 'i5-quick-open', disabled: !iter5Services.scope().sessionId, onClick: function () { if (mayLeave()) props.onOpen() } }, h(Iter5Icon, { name: 'handoff' }), L('打开完整工作台', 'Open workbench'))))
    }
