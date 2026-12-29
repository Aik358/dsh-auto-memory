const iter5Services = createIter5Services(source,policy)
const {reads:iter5Reads, operations:iter5Ops} = iter5Services
const scope = iter5Services.scope()
if (!scope || typeof scope.identity!=='string' || !scope.identity || !source.current(scope))
  throw Error('F requires a current scope with a stable identity')
let tab = options.tab || 'overview'
const listeners = new Set()
const controller = {
  panelTab:()=>tab,
  setPanelTab(next) {
    if (next===tab) return
    tab=next
    listeners.forEach(listener=>listener())
  },
  subscribe(listener) {listeners.add(listener);return ()=>listeners.delete(listener)}
}

// Only the adapter can signal a scope change. Never poll the host or measure its composer.
function useIter5SurfaceLifecycle(root,identityState) {
  useEffect(()=>{
    if (typeof source.subscribeScope!=='function') return
    const sync=()=>iter5SyncIdentityIfChanged(identityState[1])
    const unsubscribe=source.subscribeScope(sync)
    sync()
    return unsubscribe
  },[])
}
