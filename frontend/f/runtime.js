// Each mount has its own scope, settings, view state and rendering dependencies.
if (!container || container.nodeType !== 1 || !options) throw Error('Expected a container and F options')
if (instances.has(container)) throw Error('F is already mounted here')
const {React, ReactDOM, source, policy, storage} = options
if (!React?.createElement || !React.useSyncExternalStore || !ReactDOM?.createRoot || !ReactDOM.createPortal)
  throw Error('F requires React and ReactDOM with createRoot and createPortal')
const {createElement:h, useState, useEffect, useRef} = React
const {createPortal} = ReactDOM
const prefix = 'auto-memory.f.'+encodeURIComponent(options.storageId || 'default')+'.'
const localStorage = storage ? {
  getItem:key=>storage.getItem(prefix+key),
  setItem:(key,value)=>storage.setItem(prefix+key,value)
} : (() => {
  const items = new Map()
  return {getItem:key=>items.get(key) ?? null, setItem:(key,value)=>items.set(key,String(value))}
})()
const locale = options.locale || 'zh'
const L = (zh,en) => locale === 'zh' ? zh : en
const FONT_SCALE_VALUES = {user: Number.isFinite(options.scale) ? Math.max(.8,Math.min(1.5,options.scale)) : 1}
const fontScale = 'user', accentTheme = 'deepseek', ACCENT_VALUES = {}
const graphDensity = options.graphDensity
const skinAssetUrl = (slot,deep) => options.artwork?.(slot,deep) || undefined
const pathName = path => String(path).split(/[\\/]/).pop()
const configOf = response => response?.config ?? response ?? {}
function fmtSize(n) {
  if (!Number.isFinite(n) || n<0) return '—'
  const i = Math.min(3,Math.floor(Math.log2(Math.max(1,n))/10))
  return (n/1024**i).toFixed(i?1:0)+' '+['B','KB','MB','GB'][i]
}
function Loading() { return h('p',{role:'status'},L('读取中…','Loading…')) }
function newCalendarDraft(date,time='09:00') {
  const fields = {title:'',date,time,quadrant:'重要不紧急',location:'',reminder:'',note:''}
  const operationId = crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-')
  return {...fields,initial:fields,operationId}
}
function memoryCalendarDirty(draft) {
  return !!draft && Object.keys(draft.initial).some(k=>draft[k]!==draft.initial[k])
}
const stageLabel = id => ({validated:'已验证',observed:'观察中',active:'已启用'})[id] || id
const whyNotPromotable = promotion => promotion?.reason || ''
const messages = {
  failed:'操作失败', saved:'已保存', storageDeleteHint:'选择语料和具体记忆标识，核对后再删除。',
  hubScopeWorkspace:'当前工作区',hubScopeGlobal:'全局',hubForcePromote:'强制提升',
  hubForcePromoteTitle:'请先核对风险和执行条件',hubToGlobal:'转为全局',hubToWorkspace:'转入工作区',
  hubScopeReasons:reason=>'未完成范围调整 · '+(reason || '未知原因'),
  hubEvLine:e=>'记录 '+(e.seen ?? '—')+' 次 · 成功 '+(e.success ?? '—')+' 次',
  hubInjectCriteria:'成功条件',hubScopeCounts:(a,b)=>'全局 '+a+' · 工作区 '+b,
  hubScopeWorkspaceHint:'已关联当前工作区',hubScopeUnknownWs:'尚未关联工作区',
  hubScopeCorrupt:'目录需要检查',hubFacts:'事实',hubConflicts:'待核对',hubEpisodic:'经历'
}
const t = key => options.messages?.[key] ?? messages[key] ?? key

// Keep appearance state private. Never mirror the host's old theme or renderer keys.
function choice(key, allowed) {
  let value = allowed[0]
  try {
    const saved = localStorage.getItem(key)
    if (allowed.includes(saved)) value = saved
  } catch {}
  const listeners = new Set()
  const subscribe = listener => {listeners.add(listener);return ()=>listeners.delete(listener)}
  const snapshot = () => value
  return {
    use:()=>React.useSyncExternalStore(subscribe,snapshot),
    set(next) {
      if (!allowed.includes(next) || next===value) return
      value=next
      try {localStorage.setItem(key,next)} catch {}
      listeners.forEach(listener=>listener())
    }
  }
}
const ITER5_STYLE_IDS = ['instrument','editorial','water']
const iter5StyleLabels = () => ['界面皮肤','','仪器','编辑','活水']
const {use:useIter5Style,set:iter5SetStyle} = choice('dsh-auto-memory.presentation.v1',ITER5_STYLE_IDS)
const {use:useIter5Mode,set:iter5SetMode} = choice('dsh-auto-memory.appearance.v1',['system','light','dark'])
const media = window.matchMedia('(prefers-color-scheme: dark)')
function watchTheme(listener) {
  media.addEventListener('change',listener)
  return ()=>media.removeEventListener('change',listener)
}
function useIter5Theme() {
  const mode = useIter5Mode()
  const dark = React.useSyncExternalStore(watchTheme,()=>media.matches)
  return mode==='system' ? dark : mode==='dark'
}
