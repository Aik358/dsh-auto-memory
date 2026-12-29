    // The hub owns eligibility. Never combine approval with activation.
    function iter5SkillActions(p,active) {
      var actions=[], decision=p.promotion && p.promotion.decision
      if(!active) {
        if(decision==='ask') actions.push('approve')
        if(!p.observationOnly && p.stage==='validated' && !p.approvalPending && !(p.requiresApproval && !p.approved))
          actions.push('activate')
        if(!p.observationOnly && (!p.promotion || decision==='promote')) actions.push('promote')
        if(p.promotion && p.promotion.overridable===true) actions.push('force-promote')
        actions.push('transfer-scope')
      }
      actions.push('pin','deprecate')
      return actions
    }
    function Iter5Skills(props) {
      var result=useIter5Data(iter5Reads.skills,[props.nonce])
      var busy=useState(false), lock=useRef(false), receipt=useState(null), identity=iter5Identity()
      async function change(p,active,action,label) {
        if(lock.current || !p.procedureId || !iter5SkillActions(p,active).includes(action)) return
        if(identity!==iter5Identity()) {result.retry();return}
        var title=p.title || p.procedureId
        if(action!=='pin' && !window.confirm(label+' · '+title+'？'+(action==='force-promote'?' '+t('hubForcePromoteTitle'):''))) return
        var body={action:action,procedureId:p.procedureId}
        if(action==='pin')body.v=!p.pinned
        if(action==='transfer-scope')body.scope=p.scope==='workspace'?'global':'workspace'
        lock.current=true;busy[1](true);receipt[1](null)
        try {
          var answer=await iter5Ops.skillChange(body)
          if(body.scope){
            var item=answer.results && answer.results[0]
            if(!item || !item.ok || answer.rolledBack)throw Error(t('hubScopeReasons')(answer.rolledBack?'phase-failed':item && item.reason))
          }
          var detail=[answer.decision || answer.reason].concat(answer.reasonCodes || []).filter(Boolean)
          receipt[1]({text:title+' · '+label+' · '+(detail.join(' / ') || L('已提交','Submitted'))})
          result.retry()
        } catch(e){receipt[1]({error:e.message})}
        finally{lock.current=false;busy[1](false)}
      }
      return h(Iter5SkillBrowser,{data:result.data || {},loading:result.loading,error:result.error,retry:result.retry,
        busy:busy[0],receipt:receipt[0],change:change})
    }
    function Iter5SkillBrowser(props) {
      var filter=useState('all'), query=useState('')
      var data=props.data, procs=data.procedures || {}, active=procs.active || [], pipeline=procs.pipeline || []
      var keyword=query[0].trim().toLowerCase()
      function matches(p){return String(p.title || p.procedureId || '').toLowerCase().includes(keyword)}
      function row(p,enabled) {
        var waiting=p.promotion && p.promotion.decision==='ask'
        var state=enabled?L('已启用','Enabled'):waiting?L('待审批','Approval needed'):stageLabel(p.stage)
        var scope=p.scope==='workspace'?t('hubScopeWorkspace'):t('hubScopeGlobal')
        var labels={approve:L('人工批准','Approve'),activate:L('激活','Activate'),promote:L('晋升','Promote'),
          'force-promote':t('hubForcePromote'),deprecate:L('弃用','Deprecate'),
          'transfer-scope':p.scope==='workspace'?t('hubToGlobal'):t('hubToWorkspace'),
          pin:p.pinned?L('取消置顶','Unpin'):L('置顶','Pin')}
        function action(id,primary){
          return h('button',{key:id,'data-skill-action':id,className:primary?'i5-primary':undefined,
            title:id==='force-promote'?t('hubForcePromoteTitle'):undefined,
            disabled:!iter5Ops.supports('skillChange') || props.busy || !p.procedureId,onClick:function(){props.change(p,enabled,id,labels[id])}},labels[id])
        }
        var actions=iter5SkillActions(p,enabled)
        var main=actions.filter(function(a){return ['approve','activate','promote'].includes(a)})
        var why=whyNotPromotable(p.promotion)
        var steps=p.steps || [], criteria=p.successCriteria || []
        return h('article',{key:p.procedureId,className:'am-flow-row','data-skill':p.procedureId},
          h('div',null,h('strong',null,p.title || p.procedureId),' ',h('span',{className:'am-skill-state','data-enabled':enabled},state),
            h('p',null,[scope,p.addedBy,p.pinned?L('已置顶','Pinned'):'',p.riskLevel==='high'?L('高风险','High risk'):'',
              p.observationOnly?L('仅观察','Observation only'):'',p.evidence?t('hubEvLine')(p.evidence):''].filter(Boolean).join(' · ')),
            why && h('p',null,why),
            (steps.length || criteria.length)?h('details',null,h('summary',null,L('执行步骤与成功条件','Steps and criteria')),
              h('ol',null,steps.map(function(s,i){return h('li',{key:i},typeof s==='string'?s:JSON.stringify(s))})),
              criteria.length>0 && h('p',null,t('hubInjectCriteria'),' ',criteria.join(' / '))):null),
          h('div',{className:'am-flow-actions'},
            main.map(function(a,i){return action(a,i===0)}),
            enabled && action('deprecate'),enabled && action('pin'),
            !enabled && h('details',null,h('summary',null,L('更多操作','More actions')),
              actions.filter(function(a){return !main.includes(a)}).map(function(a){return action(a)}))))
      }
      var groups=[['pending',L('观察与审批','Review'),pipeline.filter(matches)],['active',L('已启用','Enabled'),active.filter(matches)]]
      var tabs=[['all',L('全部','All')]].concat(groups.map(function(g){return [g[0],g[1]+' '+g[2].length]}))
      var msg=props.receipt
      return h('div',{className:'am-flow am-skills'},
        h('div',{className:'am-skill-tools'},iter5FlowTabs(L('筛选技能','Filter skills'),tabs,filter[0],filter[1]),
          h('input',{type:'search',value:query[0],'aria-label':L('搜索技能','Search skills'),placeholder:L('搜索技能名称','Search skills'),
            onChange:function(e){query[1](e.target.value)}})),
        msg && h('p',{className:'am-flow-hint',role:msg.error?'alert':'status'},msg.error || msg.text),
        props.error?h(Iter5Error,{error:props.error,retry:props.retry}):props.loading?h(Loading):
          groups.filter(function(g){return filter[0]==='all' || g[0]===filter[0]}).map(function(g){
            return h(React.Fragment,{key:g[0]},iter5FlowPanel(g[1]+' · '+g[2].length,
              g[2].length?g[2].map(function(p){return row(p,g[0]==='active')}):
              h('p',{className:'am-flow-hint'},keyword?L('没有匹配的技能。','No matches.'):g[0]==='active'?L('暂无已启用技能。','No enabled skills.'):L('没有待处理的技能。','Nothing to review.'))))
          }),
        !props.loading && !props.error && h(Iter5HubDetails,{data:data}))
    }
    function Iter5HubDetails(props) {
      var data=props.data, scope=data.scopeView, facts=data.facts || {}, episodes=data.episodic || {}, stats=facts.stats || {}
      return h('details',{className:'am-review-summary'},h('summary',null,L('记忆库归属、事实与经历','Scope, facts and episodes')),
        scope && h('p',null,t('hubScopeCounts')(scope.globalCount,scope.workspaceCount),' · ',scope.workspaceReady?t('hubScopeWorkspaceHint'):t('hubScopeUnknownWs'),
          (scope.globalDirCorrupt || scope.workspaceDirCorrupt) && t('hubScopeCorrupt')),
        h('h3',null,t('hubFacts'),' · ',facts.size || 0),
        (facts.recent || []).slice(0,6).map(function(f){return h('p',{key:f.factId},[f.subject,f.predicate,f.object].filter(Boolean).join(' · '))}),
        facts.pendingConflicts && facts.pendingConflicts.length>0 && h('p',null,t('hubConflicts'),' · ',facts.pendingConflicts.length),
        (stats.pruned>0 || stats.pruneProtected>0) && h('p',null,L('按保留上限淘汰 ','Evicted '),stats.pruned || 0,
          L(' 条，其中重要条目 ',' · Protected '),stats.pruneProtected || 0,stats.pruneProtected>0 && L('，请检查事实保留上限。','. Review the fact retention limit.')),
        h('h3',null,t('hubEpisodic'),' · ',episodes.size || 0),
        (episodes.recent || []).slice(0,6).map(function(e){return h('p',{key:e.episodeId},String(e.intent || '').slice(0,40),' · ',e.outcome || '—',e.success?' ✓':'')}),
        data.stats && h('p',null,L('中枢统计','Hub stats'),' · ',JSON.stringify(data.stats)))
    }
