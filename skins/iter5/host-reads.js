    function iter5MemoryRows(list, state) {
      var out = []
      if (state.userFile && list.userSize > 0) out.push({ path: state.userFile, label: L('用户偏好', 'User memory'), kind: 'user', scope: 'user', size: list.userSize })
      if (state.notesPath && list.notesSize > 0) out.push({ path: state.notesPath, label: L('项目笔记', 'Project notes'), kind: 'notes', scope: 'project', size: list.notesSize })
      ;(list.logs || []).forEach(function (r) { out.push({ path: list.projectDir ? list.projectDir + '/' + r.name : r.name, label: r.date || r.name, date: r.date, kind: 'logs', scope: 'project', size: r.size }) })
      ;(list.reflections || []).forEach(function (r) { out.push({ path: (list.projectDir ? list.projectDir + '/' : '') + 'reflections/' + r.name, label: r.date || r.name, date: r.date, kind: 'reflections', scope: 'project', size: r.size }) })
      return out
    }

    // The only binding for these reads. Keep the existing DSH transport and session rules.
    function iter5HostReads() {
      return {
        // Temporary, explicitly hosted surfaces. A different provider never
        // inherits these components or their timers and transport.
        views: { team:TeamTab, logs:LogsTab, plan:PlanTab },
        drafts: { note:memoryNoteDrafts, calendar:calendarDrafts },
        scope: function () {
          var sessionId = currentSessionIdClient(), ws = currentWs()
          return { identity: String(sessionId || '') + '|' + String(ws || ''), sessionId: sessionId, ws: ws }
        },
        current: function (scope) { return scope.identity === this.scope().identity },
        state: function (scope) {
          return apiGet(API.state, { ws: scope.ws, sessionId: scope.sessionId })
        },
        catalog: async function (scope) {
          var state = await this.state(scope)
          if (!this.current(scope)) throw iter5ReadScopeError()
          iter5CheckBinding(scope,state)
          var list = await apiGet(API.list, { ws: scope.ws, sessionId: scope.sessionId })
          iter5CheckBinding(scope,list)
          if (state.ws && list.ws) iter5CheckBinding(state,list)
          var expected = String(state.notesPath || '').replace(/[\\/][^\\/]+$/, '').replace(/\\/g, '/')
          var actual = String(list.projectDir || '').replace(/\\/g, '/')
          if (expected && actual && iter5WorkspaceKey(expected) !== iter5WorkspaceKey(actual)) throw iter5ReadScopeError()
          return {
            rows: iter5MemoryRows(list, state), ws: state.ws || list.ws || scope.ws,
            notesPath: state.notesPath, noteSessionId: scope.sessionId, autoStats: state.autoStats
          }
        },
        file: function (scope, path) {
          return apiGet(API.file, { path: path, ws: scope.ws, sessionId: scope.sessionId })
        },
        handoff: function (scope, file) {
          var params = { sessionId:scope.sessionId }
          if (file) params.file = file
          return apiGet(API.handoffState, params)
        },
        skills: function () { return apiGet(API.memoryHub) },
        storage: function () { return apiGet(API.storageManage) },
        recall: function () { return apiGet(API.shadowRecent) },
        review: function () { return apiGet(API.reviewFeedback) },
        activity: function (scope) { return apiGet(API.eventList, {sessionId:scope.sessionId, limit:1}) },
        calendar: function () { return apiGet(API.calendar) },
        semantic: function () { return apiGet(API.semanticStatus) },
        continueSession: function (scope, options) { return runContinueFlow(options) },
        conflicts: function () { return apiGet(API.factsConflicts) },
        search: function (scope, mode, payload) { return apiPost(mode === 'recall' ? API.recall : API.smartRecall, payload) },
        // Keep source detail reads bound to the active workspace. Without ws,
        // the host may resolve a search result against its default workspace.
        sourceFile: function (scope, path) { return apiGet(API.file, {path:path,ws:scope.ws,sessionId:scope.sessionId}) },
        calendarChange: function (scope, body) { return apiPost(API.calendar, body) },
        feedback: function (scope, body) { return apiPost(API.reviewFeedback, body) },
        sources: function () { return apiGet(API.external) },
        sourceDetails: function (scope, id) { return apiGet(API.externalView,{source:id}) },
        brief: function (scope) { return apiGet(API.globalBrief,{sessionId:scope.sessionId}) },
        importSource: function (scope, body) { return apiPost(API.externalImport,body) },
        removeSource: function (scope, body) { return apiPost(API.externalRemove,body) },
        reflect: function () { return apiPost(API.reflectAuto,{}) },
        relationships: function (scope, force) { return apiPost(API.workspaces,{force:force}) },
        skinCenter: function (scope) { return this.state(scope) },
        skinLibrary: function (scope, payload) { return apiPost(API.skinLibraryFetch,payload) },
        config: function () { return apiGet(API.config) },
        diagnostics: function () { return apiGet(API.debug) },
        deliveryPreview: function (scope, payload) { return apiPost(API.deliveryPreview, payload) },
        saveConfig: function (scope, patch, options) { return saveConfigPatch(patch, options) },
        submitDraft: function (scope, kind, key, draft, body) {
          if (kind !== 'note' && kind !== 'calendar') throw Error('Unknown draft')
          return apiPost(kind==='note'?API.note:API.calendar,body)
        },
        skillChange: async function (scope, body) {
          var response = await fetch(API.memoryHub,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
          return readHubActionResponsePre(response)
        },
        models: function () { return apiGet(API.models) },
        browseDir: function (scope, input) { return apiPost(API.browseDir,input) },
        pickPack: function (scope,select,picking,alive,note,error) {
          migPickFilePre(select,picking,alive,note,error)
        },
        pickDir: function () { return apiPost(API.pickDir,{}) },
        version: function (scope, force) { return apiGet(API.updateCheck+(force?'?force=1':'')) },
        update: function () { return apiPost(API.update,{}) },
        pythonStatus: function () { return apiGet(API.pyStatus) },
        pythonConfig: function (scope, body) { return apiPost(API.pyConfig,body) },
        detect: function () { return apiGet(API.semanticDeepDetect) },
        emit: function (scope, input) { return apiPost(API.semanticEmit,input) },
        download: function (scope, input) { return apiPost(API.semanticDownload,input) },
        exportPack: function (scope, input) { return apiPost(API.migrateExport,input) },
        inspectPack: function (scope, input) { return apiPost(API.migrateInspect,input) },
        importPack: function (scope, input) { return apiPost(API.migrateImport,input) },
        indexChange: async function (scope, body) {
          var response = await fetch(API.storageManage,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
          var data = await response.json()
          if (!response.ok || !data || data.error) throw Error(data && (data.error || data.reason) || 'Request failed')
          return data
        },
        statistics: async function (scope, reset) {
          var response = await fetch(API.recallStats+(reset?'?reset=1':''),reset?{method:'POST'}:undefined)
          var data = await response.json()
          if (!response.ok || !data || data.ok === false) throw Error(data && (data.reason || data.error) || 'HTTP '+response.status)
          return data
        }
      }
    }
