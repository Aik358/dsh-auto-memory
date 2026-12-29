function Workbench() {
  const deep = useIter5Theme(), style = useIter5Style()
  return h('div',{'data-dam-page':'','data-dam-theme':'page','data-deep':String(deep),'data-i5-style':style},
    h(Iter5Page))
}
const boundary = document.createElement('div')
boundary.dataset.amFrontend = 'f'
boundary.style.cssText = 'height:100%;width:100%;min-height:0'
const kxPortal = node => createPortal(node,boundary)
const root = ReactDOM.createRoot(boundary)
container.appendChild(boundary)
const instance = Object.freeze({
  unmount() {
    if (instances.get(container)!==instance) return
    root.unmount()
    boundary.remove()
    instances.delete(container)
  }
})
instances.set(container,instance)
root.render(h(Workbench))
return instance
