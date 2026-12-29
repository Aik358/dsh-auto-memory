    // Both routes edit one scoped snapshot. The host settings dialog remains independent.
    function Iter5Preferences(props) {
      const result = useIter5Data(iter5Ops.readPreferences, [props.nonce])
      if (result.loading) return h('p',{role:'status'},'正在读取设置…')
      if (result.error || !result.data?.values || !result.data?.defaults || !result.data?.policy?.scenarios) {
        return h('p',{role:'alert'},'设置暂时无法读取。',h('button',{onClick:result.retry},'重试'))
      }
      return h(Iter5PreferenceEditor, Object.assign({},props,{snapshot:result.data}))
    }

    function Iter5PreferenceEditor(props) {
      const {tasks,catalogues,fieldIndex,available,label,owner,prefHints,prefOptions,candidatePresets,
        requiresOn,relatedSettings,readOnlySettings,autoNumbers,immediateFields,promptKeys,promptNames}=iter5Preferences
      const [saved,setSaved]=useState(props.snapshot)
      const [draft,setDraft]=useState({})
      const [invalid,setInvalid]=useState({})
      const [busy,setBusy]=useState(false)
      const [notice,setNotice]=useState(null)
      const [rawTimes,setRawTimes]=useState(null)
      const [scenario,setScenario]=useState('human_full')
      const scroller=useRef(null), session=useRef({cooldown:saved.lastCooldown || 3})
      const professional=props.page==='tuning'
      const target=props.intent || {}
      const key=target.task || target.group
      const task=available(key) && tasks[key].page===props.page ? tasks[key] : null
      const count=Object.keys(draft).length
      const bad=Object.keys(invalid).length>0
      const writable=iter5Ops.supports('savePreferences') && !busy
      const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
      const configKey=id=>fieldIndex[id].key
      const valueOfKey=k=>Object.hasOwn(draft,k)?draft[k]:saved.values[k]
      const value=id=>valueOfKey(configKey(id))
      const custom=value('fCandScheme')==='custom'
      const [n,size]=candidatePresets[value('fCandScheme')] || [value('fCandN'),value('fJsExcerpt')]
      const mode=prefOptions.fEmitMode[value('fEmitMode')]
      const off=[!value('fAssocEngine') && '主动查找',!value('fInboxGate') && '允许将唤回结果交给 AI'].filter(Boolean)
      const recall=off.length?'「'+off.join('」和「')+'」已关闭，暂停提供唤回结果。':
        ({shadow:'只观察，记录判断结果，不交给 AI。','canary-explicit':'仅在你明确要求回忆时，才向 AI 提供相关结果。',
          active:'主动提供通过相关性判断的结果。'})[value('fEmitMode')]
      const candidate=n+' 条 × '+size+' 字符'
      const hints={
        engine:off.length?'暂停提供':mode, window:value('fInject')?'近 '+value('fDays')+' 天':'背景已关闭',
        handoff:value('fHandoff')?'已开启':'已关闭',capacity:value('fAutoConsolidate')?'每天最多 '+value('fConsolidateMax')+' 次':'已关闭',
        journal:value('fReflect')?'每日反思已开':'每日反思已关',team:value('teamEnabled')?'已选共享':'共享已关闭',
        schedule:[value('fConsSchedule')&&value('fConsScheduleTime'),value('fMaintSchedule')&&value('fMaintScheduleTime')].filter(Boolean).join(' · '),
        skills:value('fMemoryHub')?'积累已开启':'积累已关闭',sources:value('fGlobalBrief')?'已开启':'已关闭',
        auto:value('fUnattended')?'免打扰':value('fUnattendedAuto')?'自动免打扰':'正常提醒',look:prefOptions.fLocale[value('fLocale')],
        dev:candidate,devBudget:value('fBudget')+' 字符 / 轮',devHandoff:value('fWaterMode')==='auto'?'自动估算':'固定 '+Math.round(value('fWaterThreshold')*100)+'%'
      }
      const outcomes={
        engine:recall, dev:recall+' 候选摘要最多 '+n+' × '+size+' = '+n*size+' 字符。'+(custom?'实际提供量取决于命中结果。':'选「自定义」可调整条数和长度。'),
        window:value('fInject')?'选择允许进入对话的内容。实际使用范围还取决于对话场景。':'对话背景已关闭。重新开启后恢复下方选择。',
        devHandoff:'当前交接阈值为'+hints.devHandoff+'。'+(value('fWaterMode')==='fixed'?'自动估算参数暂不参与计算。':'留空时沿用宿主设置。'),
        team:hints.team+'。本机用量记录单独控制。',
        devConnection:hints.team+'。请勿在演示中填写真实地址或凭据。',devSync:hints.team+'。演示不会发起同步。'
      }

      useEffect(function(){
        const el=scroller.current
        el.scrollTop=target.y || 0
        const dest=target.field && Array.from(el.querySelectorAll('[data-id]')).find(row=>row.dataset.id===target.field)
        if (dest) {
          const fold=dest.closest('details')
          if (fold) fold.open=true
          dest.focus({preventScroll:true})
          dest.scrollIntoView({block:'center'})
        } else {
          const anchor=target.focus && Array.from(el.querySelectorAll('[data-pref]')).find(b=>b.dataset.pref===target.focus)
          ;(anchor || el.querySelector('h2'))?.focus({preventScroll:true})
        }
      },[props.intent,props.page])

      function stage(patch) {
        const next={...draft}
        for (const [k,v] of Object.entries(patch)) {
          if (same(saved.values[k],v)) delete next[k]
          else next[k]=v
        }
        setDraft(next)
        if (!notice?.undo) setNotice(null)
      }
      function discard() {
        setDraft({});setInvalid({});setRawTimes(null);session.current={cooldown:saved.lastCooldown || 3}
        if (!notice?.undo) setNotice(null)
      }
      async function persist(patch,instant,undo) {
        if (!writable || session.current.pending) return
        session.current.pending=true
        setBusy(true)
        try {
          const receipt=await iter5Ops.savePreferences({patch,revision:saved.revision})
          if (!receipt?.ok || !receipt.values || receipt.revision==null || receipt.revision===saved.revision ||
              !Object.keys(saved.values).every(k=>Object.hasOwn(receipt.values,k)) ||
              !Object.keys(patch).every(k=>same(receipt.values[k],patch[k]))) throw Error('Missing preference receipt')
          setSaved({...saved,...receipt})
          if (!instant) {setDraft({});setInvalid({});setRawTimes(null);session.current.custom=null}
          setNotice({text:instant?(undo?'已撤销即时修改':'已即时生效'):(saved.simulated?'已保存到本次演示，刷新后重置':'设置已保存'),
            undo:instant && !undo ? {[instant]:saved.values[instant]} : null})
        } catch (_) {
          setNotice({error:true,text:'未能确认保存，原有设置和待保存项已保留。请重试。',undo:undo && patch})
        } finally {
          session.current.pending=false
          setBusy(false)
        }
      }
      function locked(id) {
        if (!writable) return true
        if (requiresOn[id]) return !value(requiresOn[id])
        if (id==='fEmitMode') return off.length>0
        if (id==='fCandN' || id==='fJsExcerpt') return !custom
        if (id==='fWaterThreshold') return value('fWaterMode')!=='fixed'
        if (id==='fActivationDeliveryCooldownMinutes') return value(id)==null
        return false
      }
      function change(id,v) {
        const k=configKey(id)
        if (locked(id) || same(value(id),v)) return
        if (immediateFields.has(id)) return persist({[k]:v},k)
        const patch={[k]:v}
        if (id==='fCandScheme') {
          const keys=[configKey('fCandN'),configKey('fJsExcerpt')]
          if (custom) {
            session.current.custom=[n,size]
            for (const name of keys) patch[name]=saved.values[name]
          }
          if (v==='custom' && session.current.custom) keys.forEach((name,i)=>{patch[name]=session.current.custom[i]})
        }
        stage(patch)
      }
      function move(next) {
        if (busy || bad) return
        props.switchTask(next.page,{...next,inEditor:true})
      }
      function open(id) {
        if (id===target.from?.task) return move(target.from)
        move({page:tasks[id].page,task:id,from:{...target,task:task?.key,page:props.page,field:null,y:scroller.current.scrollTop,focus:id}})
      }
      function back() {
        move(target.from || {page:props.page,focus:key})
      }
      function jump(id,text) {
        return available(id) && h('button',{type:'button','data-pref':id,disabled:busy||bad,onClick:()=>open(id)},text+' →')
      }
      function choices(id,opts,selected,choose) {
        return h('div',{className:'fp-options',role:'group','aria-label':id==='policyPreset'?'预览场景':label(id)},
          Object.entries(opts).map(([v,text])=>h('button',{type:'button',key:v,'data-value':v,
            disabled:busy||bad,'aria-pressed':selected===v,onClick:()=>choose(v)},text)))
      }
      function check(k,text,checked,onChange,disabled) {
        return h('label',{key:k},h('input',{type:'checkbox','data-pref-key':k,checked,disabled:disabled||!writable,onChange:e=>onChange(e.target.checked)}),text)
      }
      function scenarioView() {
        const {scenarios,links,needsHandoff}=saved.policy
        const names={rules:'规则',plan:'白板计划',handoff:'交接记录',events:'事件',portrait:'用户画像',semantic:'语义记忆',
          calendar:'日程',externalMemory:'外部记忆',workspaceMap:'工作区关系',recentLogs:'近期日志',reflection:'反思',diagnostics:'诊断'}
        const allow=value('fInject'),handoff=value('fHandoff'),preset=scenarios[scenario]
        return h('section',{className:'fp-policy'},
          h('div',{'data-id':'policyPreset'},choices('policyPreset',prefOptions.policyPreset,scenario,setScenario)),
          h('p',null,'切换场景只改变预览。日常对应对话，自动化对应后台任务。'),
          h('div',{className:'fp-head'},h('h3',null,'沿用对话设置'),jump('window','调整内容范围'),!handoff && jump('handoff','查看交接设置')),
          h('div',{className:'fp-scope'},Object.entries(links).map(([id,name])=>{
            const why=!allow?'记忆使用已关':value('fPromptSections')[name]===false?'内容已关闭':
              !handoff && needsHandoff.includes(id)?'交接已关闭':!preset[id]?'本场景省略':'允许'
            return h('div',{key:id,'data-scope':id},names[id],h('b',null,why))
          })),
          h('h3',null,'本场景的补充内容'),
          h('div',{className:'fp-checks'},Object.entries(preset).filter(([id])=>!links[id]).map(([id,on])=>{
            const k='module:'+scenario+':'+id
            return check(k,names[id]||id,allow && (valueOfKey(k)??on),v=>stage({[k]:v}),!allow)
          })))
      }

      function input(id) {
        const field=fieldIndex[id],v=value(id),disabled=locked(id)
        const attrs={'aria-label':label(id),'aria-invalid':!!invalid[id],disabled}
        if (readOnlySettings[id]) return h('small',null,readOnlySettings[id])
        if (id==='fPromptSections') return h('div',{className:'fp-checks'},promptKeys.map((name,i)=>
          check('prompt:'+name,promptNames[i],v[name]!==false,checked=>{
            const next={...v}
            if (checked && !Object.hasOwn(saved.values[field.key],name)) delete next[name]
            else next[name]=checked
            change(id,next)
          },['plan-update-request','water-advisory'].includes(name))))
        if (prefOptions[id]) {
          const opts={...prefOptions[id]}
          if (id==='fCandScheme') {
            opts.balanced='平衡 · 3 × 40';opts.dense='广泛 · 6 × 20'
            if (!professional && !custom) delete opts.custom
          }
          return choices(id,opts,v,next=>change(id,next))
        }
        if (id==='fActivationDeliveryCooldown' || typeof v==='boolean') {
          const cooldown=id==='fActivationDeliveryCooldown'
          return h('input',{...attrs,type:'checkbox',role:'switch',checked:cooldown?v!=null:v,disabled:disabled||bad,
            onChange:e=>{
              if (!cooldown) return change(id,e.target.checked)
              if (!e.target.checked) session.current.cooldown=v
              change(id,e.target.checked?(session.current.cooldown??saved.lastCooldown??3):null)
            }})
        }
        function validate(e) {
          const el=e.target,raw=el.value
          const errors={...invalid}
          let next=raw,error=''
          if (!el.validity.valid) error=el.type==='number'?'请输入 '+el.min+(el.max?'–'+el.max:' 或以上')+'，步长 '+el.step+'。':'请填写有效时间。'
          if (el.type==='number' || el.type==='range') next=raw===''?null:el.valueAsNumber
          if (id==='fDayBoundary') next=el.valueAsNumber/60000
          if (id==='fExclude') next=raw?raw.split(/\r?\n/):[]
          if (id==='fAutoSum') {
            setRawTimes(raw)
            next=raw.split(/[,，]/).map(t=>t.trim()).filter(Boolean)
            if (next.some(t=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) error='请使用 24 小时时间，例如 09:00,18:00。'
          }
          if (id==='fInjectWaterPct') {
            next=raw.trim().replaceAll('，',',')
            if (!['0','off'].includes(next) && next.split(/[,;\s]+/).some(x=>!(Number(x)>=1&&Number(x)<=100))) error='请输入 1–100 的百分比，或填 off 关闭。'
          }
          if (error) errors[id]={raw,error}
          else {delete errors[id];change(id,next)}
          setInvalid(errors)
        }
        const common={...attrs,onChange:validate}
        if (id==='fPromptCustom' || id==='fExclude') return h('textarea',{...common,rows:3,value:Array.isArray(v)?v.join('\n'):v||''})
        if (id==='fDayBoundary' || id.endsWith('Time')) {
          const time=id==='fDayBoundary'?[Math.floor(v/60),v%60].map(i=>String(i).padStart(2,'0')).join(':'):v
          return h('input',{...common,type:'time',required:true,value:invalid[id]?.raw??time})
        }
        if (typeof v==='number' || field.min!=null) {
          const amount=id==='fCandN'?n:id==='fJsExcerpt'?size:v
          const number={...common,min:field.min??0,max:field.max,step:field.step||1}
          const automatic=autoNumbers.has(id)
          return h('div',{className:'fp-number'},
            field.max!=null && !automatic && h('input',{...number,type:'range','aria-label':label(id)+'滑杆',value:amount??number.min}),
            h('input',{...number,type:'number',required:!automatic && !disabled,placeholder:automatic?'自动':'关闭',value:invalid[id]?.raw??amount??''}))
        }
        return h('input',{...common,type:'text',value:invalid[id]?.raw??(id==='fAutoSum'?rawTimes??v.join(','):v??'')})
      }
      function row(id) {
        if (id==='fCandScheme' && !professional && available('dev')) {
          return h('div',{className:'fp-row',key:id},h('span',null,'候选方案 · '+candidate),jump('dev','调整候选摘要'))
        }
        const field=fieldIndex[id], hint=prefHints[id]??field.hint
        const bounds=field.min==null?'':' · '+field.min+(field.max==null?' 起':'–'+field.max)
        return h('div',{key:id,'data-id':id,'data-config-key':field.key,tabIndex:-1,
          className:'fp-row'+(Object.hasOwn(draft,field.key)?' changed':''),'aria-disabled':!!readOnlySettings[id]},
          h('div',null,h('strong',null,label(id)),immediateFields.has(id) && h('em',null,'即时生效 · 可撤销'),
            !readOnlySettings[id] && hint && h('small',null,hint),
            professional && h('code',null,field.key+bounds),
            invalid[id] && h('small',{role:'alert'},invalid[id].error)),
          h('fieldset',{'aria-label':label(id),disabled:locked(id)||!!readOnlySettings[id]},input(id)))
      }
      function index() {
        return h('div',{className:'fp-index'},catalogues[props.page].map(([name,rows])=>{
          const entries=rows.filter(([id])=>available(id))
          return entries.length>0 && h('section',{key:name},h('h2',{tabIndex:-1},name),entries.map(([id,title,hint,glyph])=>{
            const dirty=tasks[id].ids.some(f=>owner(f)===id && Object.hasOwn(draft,configKey(f))) ||
              id==='policy' && Object.keys(draft).some(k=>k.startsWith('module:'))
            const icon=({advanced:'tuning',preferences:'settings',graph:'mindmap',note:'library',inbox:'packs'})[glyph]||glyph
            return h('button',{type:'button',key:id,'data-pref':id,onClick:()=>open(id),disabled:busy},
              iter5NavIcon(icon),h('span',null,h('strong',null,title),h('small',null,hint)),
              h('span',{className:'fp-summary'},dirty?'待保存':hints[id]),h('span',{'aria-hidden':true},'›'))
          }))
        }))
      }
      function detail() {
        const related=relatedSettings[key]
        const defaults={}
        for (const id of task.ids) {
          const name=configKey(id)
          if (!readOnlySettings[id] && Object.hasOwn(saved.defaults,name)) defaults[name]=saved.defaults[name]
        }
        const reset=professional && (bad || Object.keys(defaults).some(k=>!same(valueOfKey(k),defaults[k])))
        const from=tasks[target.from?.task]
        return h('div',{className:'fp-detail',key,'data-section':key},
          h('div',{className:'fp-head'},
            h('button',{type:'button',className:'fp-back',onClick:back,disabled:bad||busy},'‹ '+(from?.title || (professional?'参数目录':'偏好目录'))),
            h('h2',{tabIndex:-1},task.title),
            reset && h('button',{type:'button',disabled:!writable,onClick:()=>{
              session.current.custom=null;setInvalid({});stage(defaults)
            }},'恢复本页默认'),
            related && related[0]!==from?.key && jump(...related)),
          outcomes[key] && h('p',{className:'fp-outcome',role:'status'},bad?'请先修正参数，再查看预览。':outcomes[key]),
          key==='policy' && scenarioView(),
          key==='about' && h('section',null,h('h3',null,saved.version || 'Auto Memory'),
            h('p',null,saved.simulated?'离线展示使用虚构数据，不会下载更新或读写本机记忆。':''),
            iter5Available('storage') && h('button',{type:'button',onClick:()=>props.onNav('storage')},'打开备份维护 →')),
          task.blocks.map(([title,ids,fold])=>h(fold?'details':'section',
            {key:title,open:fold==='team'?!!value('teamEnabled'):undefined},
            h(fold?'summary':'h3',null,title),ids.map(row))),
          key==='look' && h('details',null,h('summary',null,'重看使用引导'),h('p',null,'在工作总览查看变化，在「全部功能」搜索功能或设置，在唤回记录核对投递原因。')),
          ['engine','dev'].includes(key) && iter5Available('recall') &&
            h('button',{type:'button',onClick:()=>props.onNav('recall')},'查看唤回记录 →'))
      }
      const dirty=!!count||bad
      return h('form',{className:'fp','data-pref-editor':'','data-pref-busy':String(busy),'data-i5-dirty':String(dirty),
        autoComplete:'off',noValidate:true,onSubmit:e=>{e.preventDefault();if(count&&!bad) persist(draft)},
        onKeyDown:e=>{
          if(e.key==='Escape' && task && !e.currentTarget.closest('[data-iter5]').querySelector('[data-am-popup]')){
            e.stopPropagation();e.preventDefault();back()
          }
        }},
        h('div',{ref:scroller,className:'fp-scroll'},task?detail():index()),
        (notice || dirty || busy || !writable) && h('footer',null,
          h('span',{role:notice?.error?'alert':'status'},busy?'正在保存…':!writable?'当前仅可查看':notice?.text,
            notice?.undo && h('button',{type:'button',disabled:busy,onClick:()=>persist(notice.undo,Object.keys(notice.undo)[0],true)},'撤销')),
          dirty && h('small',null,bad?'请修正标出的输入':count+' 项待保存'),
          dirty && h('button',{type:'button',disabled:busy,onClick:discard},'放弃待保存项'),
          dirty && h('button',{type:'submit',className:'i5-primary',disabled:!writable||bad||!count},'保存修改')))
    }
