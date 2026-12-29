// Optional test fixture only. The module builder has no React or fixture dependency.
import {createRequire} from 'node:module'
import {dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {buildFrontend} from './build-f-frontend.mjs'
import sample from './f-workbench-fixture.cjs'
import preferences from './iter5-preference-fixture.cjs'

const require = createRequire(import.meta.url)
function script(code) { return '<script>'+code.replace(/<\/script/gi,'<\\/script')+'</script>' }
function umd(name) {
  const file = require.resolve(name+'/package.json')
  if (!require(file).version.startsWith('18.')) throw Error('React 18 UMD required')
  return script(readFileSync(resolve(dirname(file),'umd',name+'.production.min.js'),'utf8'))
}
export function preview(files=buildFrontend()) {
  const {defaults,policy,makePreferenceFixture}=preferences
  return [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Auto Memory · F 独立构建验证</title>',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:">',
    '<style>body{margin:0}#app{height:calc(100dvh - 30px)}body>header{height:30px;text-align:center;background:#f4f7fb;color:#496582;font:13px/30px system-ui}',
    files['auto-memory-f.css'],'</style><body><header>Auto Memory · F 独立版　模拟数据 · 刷新重置</header><div id="app"></div>',
    umd('react'),umd('react-dom'),script(files['auto-memory-f.js']),
    script('(()=>{const source=Object.assign(('+sample+')(React),('+makePreferenceFixture+')('+JSON.stringify({defaults,policy})+'));'+
      'AutoMemoryF.mount(document.getElementById("app"),{React,ReactDOM,source})})()'),'</body></html>'
  ].join('\n')
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const target=resolve(process.argv[2] || 'artifacts/f-frontend/preview.html')
  mkdirSync(dirname(target),{recursive:true})
  writeFileSync(target,preview())
  console.log('F offline preview built')
}
