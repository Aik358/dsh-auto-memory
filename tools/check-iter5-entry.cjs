// Exercise the generated entry in a fresh, network-isolated React host.
// Only the composition root and test probes are replaced in memory.
const fs = require('node:fs')
const path = require('node:path')
const original = fs.readFileSync(path.join(__dirname,'../lib/client.js'),'utf8')
function replaceOnce(code, anchor, replacement) {
  if (code.split(anchor).length !== 2) throw Error('Entry probe anchor drift: '+anchor)
  return code.replace(anchor, () => replacement)
}

module.exports = async function checkEntry(browser, umd, assert) {
  for (const mode of [null,'obsolete','classic','legacy']) {
    const compat = mode === 'classic' || mode === 'legacy'
    const context = await browser.newContext({serviceWorkers:'block'})
    try {
      const p = await context.newPage()
      p.setDefaultTimeout(4500)
      const errors = [], requests = []
      p.on('pageerror', e => errors.push(e.message))
      await context.route('**/*', route => {
        if (route.request().url() === 'http://localhost/' && route.request().isNavigationRequest())
          return route.fulfill({contentType:'text/html',body:'<!doctype html><div id="entry" style="height:680px"></div>'})
        requests.push(route.request().resourceType())
        return route.abort()
      })
      await p.goto('http://localhost/')
      for (const name of ['react','react-dom']) await p.addScriptTag({path:umd(name)})
      await p.evaluate(mode => {
        if (mode) {
          localStorage.setItem('dsh-auto-memory.frontend.v1',mode)
          localStorage.setItem('dam-skin','classic')
          localStorage.setItem('dam-skin-style','legacy')
          localStorage.setItem('dsh-auto-memory.home-view.v1','original')
        }
        window.__ModuleLoader__ = {load(def) { def.factory(name => {
          if (name === 'react') return React
          if (name === 'react-dom') return ReactDOM
          throw Error('Missing module: '+name)
        }) }}
        window.probe = {old:[],host:[],fail:mode==='obsolete',reads:0}
        window.provider = {
          scope:()=>({identity:'demo|one',sessionId:'demo',ws:'one'}),
          current:s=>s.identity==='demo|one',
          catalog:async()=>{ probe.reads++; return {rows:[{path:'entry.md',label:'Entry sample',kind:'notes'}]} },
          file:async()=>({content:'Sample preview'}),
          state:async()=>({autoStats:{count:0}}),
          conflicts:async()=>({pendingCount:0}),
          relationships:async()=>({workspaces:[
            {path:'two',name:'Other',items:['Test']},
            {path:'one',name:'Selected',items:['Test','Sample']}
          ],graph:{links:[]}}),
          handoff:async()=>({waterLevel:{window:100,ratio:0.25}}),
          semantic:async()=>({resolvedTier:'c3'})
          // No calendar and no writes. Partial data must keep the rest usable.
        }
      },mode)
      let code = original
      if (!compat) code = replaceOnce(code,'createIter5Services(iter5HostReads())','createIter5Services(window.provider)')
      code = replaceOnce(code,'    return module.exports',`
        if (damFrontendMode === 'f') {
          function blocked(name) { return function(){ probe.old.push(name); throw Error('Unexpected '+name) } }
          MEMORY_TABS = blocked('tabs')
          MemoryTabBody = blocked('body')
          memoryDraftIdentity = blocked('host drafts')
          Legacy5Page = blocked('frozen')
          CompatibilityMemoryPage = blocked('compatibility')
          apiGet = apiPost = function(){ probe.host.push('transport'); throw Error('Unexpected transport') }
          var realPage = Iter5Page
          Iter5Page = function(props) {
            if (probe.fail) throw Error('controlled render failure')
            return h(realPage,props)
          }
        } else {
          apiGet = async function(){ return {} }
        }
        probe.mode = damFrontendMode
        probe.picker = function() {
          var el = document.createElement('div')
          document.body.appendChild(el)
          ReactDOM.createRoot(el).render(h(SkinPicker,{}))
        }
        probe.ops = iter5Ops
        probe.mount = function() {
          ensureStyle()
          damSkinEnsureCss()
          ReactDOM.createRoot(document.querySelector('#entry')).render(h(MemoryPageView,{}))
        }
        return module.exports`)
      await p.addScriptTag({content:code})
      assert.deepEqual(errors,[])
      assert.equal(await p.evaluate(()=>probe.mode),compat ? mode : 'f')
      await p.evaluate(()=>probe.mount())
      if (compat) {
        await p.locator(mode==='classic'?'[data-dam-page-head]':'[data-dam-skin-v4-root] [data-iter5]').first().waitFor({state:'attached'})
        assert.equal(await p.locator('[data-am-frontend=f],[data-dam-skin-v4-err]').count(),0)
        assert.equal(await p.locator('[data-dam-skin-entry]:visible,[data-dam-skin-v4-exit]:visible').count(),0)
      } else {
        if (mode==='obsolete') {
          await p.locator('[data-am-render-error]').waitFor()
          assert.deepEqual(await p.evaluate(()=>[probe.old,probe.reads]),[[],0])
          await p.evaluate(()=>{probe.fail=false})
          await p.locator('[data-am-render-error] button').click()
        }
        const home = p.locator('[data-am-frontend=f] [data-home-view=daily]')
        await home.getByText('Entry sample',{exact:true}).waitFor()
        await home.locator('[role=status]').waitFor()
        assert.equal(await home.locator('progress').getAttribute('value'),'0.25')
        await p.evaluate(async()=>{
          probe.home=document.querySelector('[data-home-view]')
          localStorage.setItem('dsh-auto-memory.frontend.v1','legacy')
          window.dispatchEvent(new Event('dam-skin-changed'))
          probe.picker()
          if (probe.ops.supports('feedback')) throw Error('Unexpected write capability')
          await probe.ops.feedback({}).then(()=>{throw Error('Unexpected write')},err=>{
            if (!/unavailable|暂不可用/i.test(err.message)) throw err
          })
        })
        const pick = p.locator('[data-dam-skin-pick=water]')
        await pick.waitFor()
        assert.equal(await p.locator('[data-dam-skin-pick=classic],[data-dam-skin-pick=legacy]').count(),0)
        assert.equal(await p.locator('[data-dam-skin-lib-list]').isDisabled(),true)
        await pick.click()
        assert.deepEqual(await p.evaluate(()=>['dam-skin','dam-skin-style','dsh-auto-memory.presentation.v1'].map(k=>localStorage.getItem(k))),
          [mode?'classic':null,mode?'legacy':null,'water'])
        await p.locator('[data-i5-style=water]').first().waitFor({state:'attached'})
        assert.equal(await home.evaluate(el=>el===probe.home),true)
        assert.deepEqual(await p.evaluate(()=>[probe.old,probe.host,probe.reads]),[[],[],1])
        await home.getByText('Entry sample',{exact:true}).click()
        await p.locator('.am-reader .i5-document').getByText('Sample preview').waitFor()
        await p.locator('[data-i5-nav=mindmap]').click()
        await p.locator('.i5-map-detail h2').getByText('Selected',{exact:true}).waitFor()
        await p.locator('[data-i5-nav=handoff]').click()
        await p.locator('.am-next-step textarea').waitFor()
        assert.deepEqual(await p.evaluate(()=>[probe.old,probe.host]),[[],[]])
        assert.deepEqual(requests,[])
      }
      assert.deepEqual(errors,[])
    } finally { await context.close() }
  }
  console.log('Entry OK: isolated F, partial provider, retry, appearance, explicit classic and frozen')
}
