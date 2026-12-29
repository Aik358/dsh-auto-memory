    function iter5ReadScopeError() {
      return Error(L('工作区数据正在切换，请刷新后重试。', 'Workspace data changed. Refresh and try again.'))
    }

    // A provider may canonicalize aliases before returning its scope. Only fold
    // case for Windows paths, never for POSIX paths or opaque workspace IDs.
    function iter5WorkspaceKey(value) {
      var path = String(value || '').replace(/\\/g, '/').replace(/([^/])\/+$/, '$1')
      return /^(?:[a-z]:\/|\/\/)/i.test(path) ? path.toLowerCase() : path
    }
    function iter5CheckBinding(scope, value, kind) {
      if (!value) return value
      if (value.ws && scope.ws && iter5WorkspaceKey(value.ws) !== iter5WorkspaceKey(scope.ws)) throw iter5ReadScopeError()
      if (value.wsBound === false) {
        // Handoff can still report the session meter without a project.
        if (kind === 'handoff') return { wsBound:false, waterLevel:value.waterLevel }
        throw iter5ReadScopeError()
      }
      return value
    }
    var ITER5_RECENT_LIMIT = 5
    // Frontend-only read contract. One scope per task, no process-wide cache or extra polling.
    function createIter5Reads(source, policy) {
      var budgets = {
        quickPanel: Object.assign({ limit: 3, length: 140, stripBullets: false }, policy && policy.quickPanel),
        overview: Object.assign({ limit: ITER5_RECENT_LIMIT, length: 120, stripBullets: true }, policy && policy.overview)
      }
      Object.values(budgets).forEach(function (budget) {
        if (!Number.isSafeInteger(budget.limit) || budget.limit < 0 ||
            !Number.isSafeInteger(budget.length) || budget.length < 0) throw Error('Invalid preview budget')
      })
      function check(scope) {
        if (!source.current(scope)) throw iter5ReadScopeError()
      }
      function scopedRead(name) {
        return async function () {
          if (typeof source[name] !== 'function') throw Error(L('此功能暂不可用。', 'This feature is unavailable.'))
          var scope = source.scope()
          var value = await source[name].apply(source, [scope].concat(Array.from(arguments)))
          check(scope)
          return name === 'handoff' ? iter5CheckBinding(scope,value,name) : value
        }
      }
      async function catalog(scope) {
        var data = await source.catalog(scope)
        check(scope)
        iter5CheckBinding(scope,data)
        if (!data || !Array.isArray(data.rows) || (data.noteSessionId && data.noteSessionId !== scope.sessionId)) throw iter5ReadScopeError()
        return Object.assign({}, data, { scope: scope })
      }
      async function file(data, path) {
        if (!data || !path) return null
        check(data.scope)
        if (!data.rows.some(function (row) { return row.path === path })) return null
        var result = await source.file(data.scope, path)
        check(data.scope)
        return iter5CheckBinding(data.scope,result)
      }
      async function recent(scope, budget) {
        var data = await catalog(scope)
        var rows = data.rows.slice().sort(function (a, b) {
          return String(b.date || '').localeCompare(String(a.date || ''))
        })
        data.recent = rows
        data.previews = budget ? await previewsFor(data,budget) : Object.create(null)
        return data
      }
      async function previewsFor(data, budget) {
        var scope = data.scope, rows = data.recent
        var previews = Object.create(null)
        var results = await Promise.allSettled(rows.slice(0, budget.limit).map(async function (row) {
          check(scope)
          return iter5CheckBinding(scope,await source.file(scope, row.path))
        }))
        check(scope)
        results.forEach(function (result, i) {
          if (result.status !== 'fulfilled' || !result.value || typeof result.value.content !== 'string') return
          previews[rows[i].path] = result.value.content.split('\n').filter(function (line) {
            return line.trim() && !/^\s*#/.test(line)
          }).map(function (line) {
            return budget.stripBullets ? line.replace(/^\s*[-*]\s+/, '') : line
          }).join(' ').slice(0, budget.length)
        })
        return previews
      }
      // Independent sources may fail separately. Keep unavailable data distinct from empty data.
      async function collect(tasks) {
        var scope = source.scope(), result = { partial: false }
        await Promise.all(Object.keys(tasks).map(async function (key) {
          try {
            result[key] = await tasks[key](scope)
          } catch (error) {
            result[key] = null
            result.partial = true
          }
        }))
        check(scope)
        return result
      }
      function overviewPreviews(data) {
        return previewsFor(data, Object.assign({},budgets.overview,{limit:Math.min(ITER5_RECENT_LIMIT,budgets.overview.limit)}))
      }
      return {
        overviewPreviews:overviewPreviews,
        handoff: scopedRead('handoff'),
        skills: scopedRead('skills'),
        storage: scopedRead('storage'),
        recall: scopedRead('recall'),
        review: scopedRead('review'),
        library: function () { return catalog(source.scope()) },
        quickPanel: function () { return recent(source.scope(), budgets.quickPanel) },
        assistant: function () {
          function read(key) {
            return async function (scope) {
              if (!scope.sessionId) return null
              var value = await source[key](scope)
              if (!value || value.ok === false || value.wsBound === false) throw iter5ReadScopeError()
              return iter5CheckBinding(scope,value)
            }
          }
          return collect({ handoff:read('handoff'), calendar:read('calendar'), activity:read('activity') })
        },
        overview: function (mode) {
          return collect({
            memory: async function (scope) {
              var data = await recent(scope)
              if (!mode || mode === 'daily') data.previews = await overviewPreviews(data)
              return data
            },
            handoff: async function (scope) { return iter5CheckBinding(scope,await source.handoff(scope),'handoff') },
            calendar: async function (scope) { return iter5CheckBinding(scope,await source.calendar(scope)) },
            semantic: function (scope) { return source.semantic(scope) }
          })
        },
        rail: function () {
          return collect({
            autoStats: async function (scope) { return (await source.state(scope)).autoStats },
            semantic: function (scope) { return source.semantic(scope) }
          })
        },
        file: file
      }
    }
    // Drafts belong to this service instance. Receipts are immutable so an
    // effect can detect a completion between render and subscription.
    function createIter5Drafts(source) {
      var values = source.drafts || {note:Object.create(null), calendar:Object.create(null)}
      var receipts = new Map(), listeners = new Map()
      function publish(id, receipt) {
        receipts.set(id, receipt)
        var set = listeners.get(id)
        if (set) set.forEach(function (apply) { apply(receipt,false) })
      }
      function useMemoryOperation(kind, key, apply) {
        var id = kind + ':' + key, rendered = receipts.get(id)
        var latest = useRef(apply)
        latest.current = apply
        useEffect(function () {
          var set = listeners.get(id) || new Set()
          function update(receipt,initial) {
            if (source.scope().identity === key) latest.current(receipt,initial)
          }
          set.add(update)
          listeners.set(id,set)
          var current = receipts.get(id)
          if (current) update(current,current === rendered)
          return function () { set.delete(update); if (!set.size) listeners.delete(id) }
        },[id])
      }
      function pending(kind,key) {
        var receipt = receipts.get(kind + ':' + key)
        return !!receipt && receipt.status === 'pending'
      }
      function submit(kind,key,draft,body) {
        var scope = source.scope(), id = kind + ':' + key
        if (typeof source.submitDraft !== 'function' || !source.current(scope) ||
            scope.identity !== key || (kind !== 'note' && kind !== 'calendar') ||
            !draft || values[kind][key] !== draft || pending(kind,key)) return false
        if (kind === 'note' && (!body.expectedNotesPath || !scope.sessionId || body.sessionId !== scope.sessionId)) return false
        if (kind === 'calendar' && draft.operationId) body = Object.assign({},body,{operationId:draft.operationId})
        publish(id,{status:'pending',submitted:draft,result:'',error:''})
        function finish(status,result,error) {
          if (status === 'saved' && values[kind][key] === draft) delete values[kind][key]
          publish(id,{status:status,submitted:draft,result:result,error:error})
        }
        function fail(error) { finish('failed','',String(error && error.message || error || t('failed'))) }
        try {
          Promise.resolve(source.submitDraft(scope,kind,key,draft,body)).then(function (reply) {
            if (!reply || reply.ok === false || reply.error || !(reply.ok === true || reply.result)) {
              fail(reply && (reply.error || reply.reason))
            } else finish('saved',reply.result || t('saved'),'')
          },fail)
        } catch (error) { fail(error) }
        return true
      }
      return {values:values, pending:pending, submit:submit, useMemoryOperation:useMemoryOperation}
    }
    // Generation belongs to the affected settings pane, not to the transport.
    var iter5SemanticGenerations = new WeakMap()
    function iter5RefreshSem(apply,onError,identity) {
      var target = identity || apply
      var generation = (iter5SemanticGenerations.get(target) || 0) + 1
      iter5SemanticGenerations.set(target,generation)
      iter5Ops.semantic().then(function(value) {
        if (iter5SemanticGenerations.get(target) === generation) apply(Object.assign({loaded:true},value))
      }).catch(function(error) {
        if (iter5SemanticGenerations.get(target) === generation && onError) onError(error)
      })
    }
    // Inject one provider for the lifetime of the frontend. A missing operation
    // fails locally and must never fall through to a second (live) provider.
    function createIter5Services(source, policy) {
      if (!source || typeof source.scope !== 'function' || typeof source.current !== 'function') {
        throw Error('F requires a scoped data provider')
      }
      var operations = Object.create(null)
      var names = ['continueSession','conflicts','search','sourceFile','calendar','calendarChange','feedback',
        'sources','sourceDetails','brief','importSource','removeSource','reflect','relationships',
        'skinCenter','skinLibrary','semantic','config','diagnostics','deliveryPreview','skillChange','models','browseDir',
        'pickDir','pickPack','version','update','handoff','pythonStatus','pythonConfig','detect','emit',
        'download','exportPack','inspectPack','importPack','indexChange','statistics']
      function supports(name) { return typeof source[name] === 'function' }
      names.forEach(function(name) {
        operations[name] = async function () {
          if (!supports(name)) throw Error(L('此功能暂不可用。','This feature is unavailable.'))
          var scope = source.scope()
          var result = await source[name].apply(source,[scope].concat(Array.from(arguments)))
          if (name !== 'continueSession' && !source.current(scope)) throw iter5ReadScopeError()
          return name === 'calendar' || name === 'handoff' ? iter5CheckBinding(scope,result,name) : result
        }
      })
      // saveConfigPatch registers success/error callbacks on its own promise.
      // Preserve that promise for callback-only callers (no detached rejection).
      operations.saveConfig = function (patch, hooks) {
        if (supports('saveConfig')) return source.saveConfig(source.scope(),patch,hooks)
        var failed = Promise.reject(Error(L('保存设置暂不可用。','Settings save unavailable.')))
        if (hooks && hooks.onError) failed.catch(hooks.onError)
        return failed
      }
      var drafts = createIter5Drafts(source)
      operations.submitDraft = drafts.submit
      operations.supports = supports
      function view(name) {
        return source.views && typeof source.views[name] === 'function' ? source.views[name] : null
      }
      return { scope:function () { return source.scope() }, reads:createIter5Reads(source,policy),
        operations:operations, drafts:drafts, view:view }
    }
    // Composition root. Replace this provider at assembly time, never via a UI setting.
    var iter5Services = createIter5Services(iter5HostReads())
    var iter5Reads = iter5Services.reads
    var iter5Ops = iter5Services.operations
