    function iter5CanImport(plan) {
      return !!(plan && plan.previewToken && plan.ok!==false && !(plan.blockedByAncestor || []).length && !(plan.errors || []).length)
    }
    function iter5Maintenance(props,state) {
      var tab=state.mode, scan=state.scan, data=scan.data || {}
      var tabs=[['backup',L('备份导出','Export backup')],['import',L('导入预览','Preview import')],
        ['index',L('索引检查','Check index')],['diagnostics',L('调试中心','Diagnostics')]]
      function indexHealth(){
        if(scan.error || data.error)return h(Iter5Error,{error:scan.error || data.error,retry:scan.retry})
        if(scan.loading || !scan.data)return h(Loading)
        var counts=data.counts || {}, stale=data.stale || [], enabled=data.indexEnabled!==false
        var sources=(data.sources || []).filter(function(s){return !!s.file})
        var target=sources.find(function(s){return s.file===state.delFile})
        var audit=(data.audit || []).slice(-4)
        function repair(){
          state.act('repair',{items:stale.map(function(s){return {file:s.file,sourceRef:s.sourceRef}})})
        }
        function remove(){
          if(target && state.delId.trim())state.act('delete',{filePath:target.file,memoryId:state.delId.trim()},function(){state.setDelId('')})
        }
        return h(React.Fragment,null,
          iter5FlowPanel(L('记忆索引','Memory index'),h(React.Fragment,null,
            iter5FlowRow(enabled?L('索引一致 ','Consistent ')+(counts.ok ?? '—')+' / '+(counts.total ?? '—'):L('记忆锚定索引未启用','Anchor index disabled'),
              enabled?L('待重建 ','Rebuild ')+(counts.stale ?? '—')+L(' · 需人工检查 ',' · Inspect ')+(counts.unrepairable ?? '—'):
                L('如需修复或删除，请在设置中启用记忆锚定索引。','Enable the anchor index in settings to repair or delete.'),
              enabled && stale.length>0 && h('button',{className:'i5-primary',disabled:!iter5Ops.supports('indexChange') || state.busy,onClick:repair},L('修复全部','Repair all'),' · ',stale.length)),
            h(Iter5StorageSources,{data:data,act:state.act,busy:state.busy}),
            audit.length>0 && h('small',null,L('近期操作','Recent actions'),' · ',audit.map(function(a){return a.action}).join(' / '))),
            h('button',{disabled:!iter5Ops.supports('indexChange') || state.busy,onClick:function(){state.act('scan')}},L('重新扫描','Rescan'))),
          enabled && sources.length>0 && h('details',{className:'am-review-summary am-delete','data-i5-dirty':String(!!state.delId)},
            h('summary',null,L('删除指定记忆','Delete a memory')),
            h('p',null,t('storageDeleteHint')),
            h('div',{className:'am-source-options',role:'group','aria-label':L('语料文件','Source file')},
              sources.map(function(s){return h('button',{key:s.sourceRef,'aria-pressed':s.file===state.delFile,title:s.file,
                disabled:!iter5Ops.supports('indexChange') || state.busy,onClick:function(){if(s.file!==state.delFile){state.setDelFile(s.file);state.setDelId('')}}},s.sourceRef)})),
            target && h('small',null,target.file),
            h('div',{className:'am-flow-actions'},
              h('input',{placeholder:'mem_…','aria-label':L('记忆标识','Memory ID'),value:state.delId,disabled:!target || state.busy,onChange:function(e){state.setDelId(e.target.value)}}),
              h('button',{className:'i5-danger-button',disabled:!iter5Ops.supports('indexChange') || state.busy || !target || !state.delId.trim(),onClick:remove},L('删除','Delete')))))
      }
      return renderIter5Maintenance(props,state,indexHealth,tabs)
    }
    function Iter5StorageSources(props) {
      var data = props.data
      return h('div', { className: 'i5-storage-table-wrap' }, h('table', { className: 'i5-storage-table' },
        h('thead', null, h('tr', null, [L('来源','Source'), L('索引状态','Index status'), L('说明','Details'), L('操作','Actions')].map(function (label) { return h('th', { key: label, scope: 'col' }, label) }))),
        h('tbody', null, (data.sources || []).map(function (source) {
          var enabled = data.indexEnabled !== false
          var status = !enabled ? L('未启用','Disabled') : source.status === 'ok' ? L('一致','Consistent') : source.status === 'stale' ? L('待重建','Needs rebuild') : L('需检查','Needs inspection')
          return h('tr', { key: source.sourceRef },
            h('td', null, h('strong', null, source.sourceRef), source.file ? h('small', null, source.file) : null),
            h('td', null, h('span', { className: 'i5-tag', 'data-state': enabled ? source.status : 'disabled' }, status)),
            h('td', null, (source.reasons || []).join(' · ') || '—'),
            h('td', null, h('button', { disabled: !iter5Ops.supports('indexChange') || props.busy || !enabled || source.status !== 'stale', onClick: function () { props.act('repair', { items: [{ file: source.file, sourceRef: source.sourceRef }] }) } }, L('修复索引','Repair index'))))
        }))))
    }
