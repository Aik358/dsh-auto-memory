    function renderIter5Maintenance(props,state,indexHealth,tabs) {
      var tab=state.mode
      return h('div',{className:'am-flow am-maintenance'},
        props.onNav && iter5FlowAction(props.actionHost,L('用量统计','Usage'),function(){props.onNav('stats')},'stats'),
        iter5FlowTabs(L('备份维护','Maintenance'),tabs,tab,state.choose,state.busy),
        state.confirmation,state.msg && h('p',{role:'status',className:'am-flow-hint'},state.msg),
        tab==='index'?indexHealth():tab==='diagnostics'?h(React.Fragment,null,
          h(DebugCenter),h('button',{onClick:function(){props.onNav('settings',{group:'behavior'})}},L('检查更新与高级设置','Updates and advanced settings'))):
          state.migration)
    }
    // The host owns pack contents and conflict handling; this view exposes its plan.
    function Iter5Migration(props) {
      var plan = props.plan, result = props.result, busy = !!props.busy || props.outPicking || props.packPicking
      var files = plan ? (plan.additions || []).map(function (f) { return { path: f.path, bytes: f.bytes, kind: 'add' } }).concat((plan.overwrites || []).map(function (f) { return { path: f.path, bytes: f.newBytes, oldBytes: f.oldBytes, kind: 'overwrite' } })) : []
      return h('section', { className: 'i5-migration', 'aria-label': t('migTitle') },

        props.error ? h(Iter5Error, { error: props.error }) : null,
        props.message && !(plan && !iter5CanImport(plan)) ? h('p', { className: 'i5-migration-message', role: 'status' }, props.message) : null,
        props.mode==='backup' && h('section', { className: 'i5-migration-export' },
          h('h3', null, L('工作区备份', 'Workspace backup')),
          h('p', { className: 'i5-muted' }, L('导出为 .dam-pack 文件。需要迁移或恢复时，先在「导入预览」中核对文件差异。','Export a .dam-pack file. Preview differences before importing a backup.')),
          h('div', { className: 'i5-migration-path' }, h(Iter5Icon, { name: 'folder' }), h('span', null, iter5Services.scope().ws || L('请先选择要备份的工作区', 'Select a workspace to export'))),
          h('label', { className: 'i5-form-field' }, L('输出目录', 'Output directory'), h('input', { value: props.out, disabled: busy, placeholder: L('留空使用默认导出目录', 'Leave empty for the default export directory'), onChange: function (e) { props.setOut(e.target.value) } })),
          h('div', { className: 'i5-dialog-footer' },
            h('button', { disabled: !iter5Ops.supports('pickDir') || busy, onClick: props.pickOut }, props.outPicking ? t('loading') : L('选择目录', 'Choose directory')),
            h('button', { className: 'i5-primary', disabled: !iter5Ops.supports('exportPack') || busy || !iter5Services.scope().ws, onClick: props.onExport }, props.busy === 'export' ? t('saving') : t('migExport')))),
        props.mode==='import' && h('section', { className: 'i5-migration-import' },
          h('h3', null, L('导入预览', 'Preview import')),
          h('p',{className:'am-flow-hint'},L('选择 .dam-pack 文件，先核对目标工作区和冲突处理方式。确认前不会写入。','Review the workspace and conflict policy. No changes are written before confirmation.')),
          h('label', { className: 'i5-form-field' }, t('migPickPack'), h('input', { value: props.pack, disabled: busy, placeholder: t('migPickPack'), onChange: function (e) { props.setPack(e.target.value) } })),
          h('div', { className: 'i5-toolbar' }, h('button', { disabled: !iter5Ops.supports('pickPack') || busy, onClick: props.pickPack }, props.packPicking ? t('loading') : t('migPickPack')), h('button', { disabled: !iter5Ops.supports('pickPack') || busy || !props.pack, onClick: props.onPreview }, props.busy === 'preview' ? t('loading') : t('migPreview'))),
        globalThis.__damMigrationOptIn.required() ? h('label', { className: 'i5-form-field am-pack-warning', 'data-dam-migration': 'legacy-opt-in' },
          h('input', { type: 'checkbox', checked: !!props.pack && props.confirmedLegacyPack === props.pack,
            disabled: busy || !props.pack, onChange: function (e) { props.setConfirmedLegacyPack(e.target.checked ? props.pack : '') } }),
          ' ' + L('旧版包（≤3.3.4）请勾选：用户级文件（如日历）未被摘要保护，仍要导入', 'Legacy pack (<= 3.3.4): user-level files (e.g. calendar) are not covered by the checksum. Import anyway')) : null,
          plan ? h('div', { className: 'i5-migration-preview' },
            h('h3', null, L('核对文件变更', 'Review changes')),
            h('div', { className: 'i5-migration-path' }, h(Iter5Icon, { name: 'folder' }), h('div', null, h('strong', null, L('目标工作区', 'Target workspace')), h('span', null, plan.target && plan.target.ws || plan.toPath || iter5Services.scope().ws || '—'), plan.pathChanged && h('small', null, L('来源：','From: ') + (plan.fromPath || '—')))),
            h('p', { className: 'i5-migration-counts' }, L('新增 ', 'Additions ') + (plan.additions || []).length, ' · ', L('覆盖 ', 'Replacements ') + (plan.overwrites || []).length, ' · ', L('将写入 ', 'Will write ') + (plan.stats && plan.stats.willWrite || 0)),
            h('div', { className: 'i5-storage-table-wrap' }, h('table', { className: 'i5-storage-table' },
              h('thead', null, h('tr', null, [L('文件', 'File'), L('状态', 'Status'), L('大小', 'Size')].map(function (label) { return h('th', { key: label, scope: 'col' }, label) }))),
              h('tbody', null, files.length ? files.map(function (f, i) { return h('tr', { key: i }, h('td', null, f.path), h('td', null, f.kind === 'add' ? L('新增', 'New') : L('冲突', 'Conflict')), h('td', null, f.oldBytes !== undefined ? fmtSize(f.oldBytes || 0) + ' → ' : '', fmtSize(f.bytes || 0))) }) : h('tr', null, h('td', { colSpan: 3 }, L('当前策略下没有新增或覆盖项。内容相同的文件计入宿主写入总数。', 'No additions or replacements under this policy. Identical files are included in the host write count.')))))),
            h('fieldset', { className: 'i5-migration-conflicts', disabled: busy }, h('legend', null, L('整包冲突处理', 'Conflict policy for this pack')),
              [['keep', t('migConflictKeep')], ['overwrite', t('migConflictOverwrite')], ['rename', t('migConflictRename')]].map(function (it) { return h('label', { key: it[0] }, h('input', { type: 'radio', checked: props.conflict === it[0], onChange: function () { props.setConflict(it[0]) } }), it[1]) })),
            h('details', { className: 'i5-secondary-details' }, h('summary', null, L('路径重写详情', 'Path rewrite details')), h('p', null, (plan.source && plan.source.slug || '—') + ' → ' + (plan.target && plan.target.slug || '—')), h('p', null, L('重写命中：', 'Rewrite hits: ') + (plan.rewrite && plan.rewrite.totalHits || 0)), (plan.rewrite && plan.rewrite.files || []).map(function (f, i) { return h('p', { key: i }, f.path + ' · ' + f.hits) })),
            // ★#425（2026-10-18）：计划层报「祖先不可写」时，把具体路径清单渲染成人话（与经典面同一判据）。
            (plan.blockedByAncestor && plan.blockedByAncestor.length) ? h('div', { className: 'i5-warning', role: 'status', 'data-dam-blocked-by-ancestor': '' },
              (L('⚠ ', '⚠ ')) + String(plan.blockedByAncestor.length)
                + (L(' 条路径不可写（祖先为根外链接/不可用条目）：', ' path(s) are not writable (ancestor is an out-of-root link or unusable entry): '))
                + plan.blockedByAncestor.map(function (b) { return String((b && b.path) || '') + '(' + String((b && b.ancestor) || '') + ':' + String((b && b.kind) || '') + ')' }).join(' · ')) : null,
            (plan.warnings || []).filter(function (w) { return w !== 'same-path' }).length ? h('div', { className: 'i5-warning', role: 'status' }, plan.warnings.filter(function (w) { return w !== 'same-path' }).join(' · ')) : null,
            h('p', { className: 'i5-warning' }, props.conflict === 'overwrite' ? L('确认导入将覆盖冲突文件。请先导出备份，再继续。', 'Importing will replace conflicting files. Export a backup before continuing.') : L('确认导入后，宿主将按所选策略写入目标工作区。', 'The host will write to the target workspace using the selected policy.')),
            h('div', { className: 'i5-dialog-footer' }, h('button', { disabled: !iter5Ops.supports('importPack') || busy, onClick: props.onCancelPreview }, L('取消预览', 'Cancel preview')), h('button', { className: 'i5-primary', disabled: !iter5Ops.supports('importPack') || busy || !iter5CanImport(plan), onClick: props.onApply }, props.busy === 'apply' ? t('saving') : t('migApply')))) : null,
          plan && !iter5CanImport(plan) && !(plan.blockedByAncestor || []).length && h('p',{role:'alert'},L('当前预览不可导入，请检查文件并重新预览。','Review the file and preview again.')),
          result ? h('div', { className: 'i5-migration-result', role: 'status' },
            h('h3', null, t('migWritten') + ': ' + (Array.isArray(result.written) ? result.written.length : result.written || 0)),
            h('p', null, migrationReceiptPre(result).text),
            h('p', null, t('migBackup') + ': ' + (result.backup || '—')),
            h('p', null, (result.onConflict || props.conflict) + ' · ' + (result.targetWs || '')),
            h('p', null, (result.summaryAction || '') + (result.summaryError ? ' · ' + result.summaryError : ''))) : null))
    }
    function Iter5DeleteConfirmation(props) {
      return h(Iter5Dialog, { title: L('确认删除记忆？', 'Delete this memory?'), onClose: props.onClose },
        h('div', { className: 'i5-delete-confirm' },
          h('p', null, L('此操作无法撤销，请核对语料文件与记忆标识。', 'This cannot be undone. Check the source file and memory identifier.')),
          h('dl', { className: 'i5-delete-target' }, h('dt', null, L('语料文件', 'Source file')), h('dd', null, props.payload.filePath), h('dt', null, L('记忆标识', 'Memory ID')), h('dd', null, props.payload.memoryId)),
          h('div', { className: 'i5-warning' }, L('删除目标记忆正文、清理在途唤起包，并撤销派生事实；已产生的 seen 证据保留。', 'Deletes the target memory text, clears pending recall packets and revokes derived facts. Existing seen evidence is preserved.')),
          h('div', { className: 'i5-dialog-footer' }, h('button', { onClick: props.onClose }, L('取消', 'Cancel')), h('button', { className: 'i5-danger-button', onClick: props.onConfirm }, L('确认删除', 'Delete memory')))))
    }
