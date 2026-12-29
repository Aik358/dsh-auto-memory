// Standalone F workbench. Only the files on this list may participate in assembly.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'
import { Script } from 'node:vm'
import { compileAppearance } from './iter5-appearance.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const shared = 'skins/iter5/'
const local = 'frontend/f/'
const js = [
  local+'runtime.js', shared+'memory-reads.js', local+'services.js',
  ...['preference-catalog','preferences','routes','navigation','library','flows','ui','views',
    'home','native-search','maintenance','native-team','native-map','native-skills'].map(name => shared+name+'.js'),
  local+'panels.js', local+'mount.js'
]
const styles = ['skin','layout','native-workbench','home','native-library','native-operations',
  'native-secondary','style-variants','shared-tokens','flows','library','navigation','explorer','preferences']
  .map(name => shared+name+'.css')
const manifest = shared+'appearance.json'
const types = local+'adapter.d.ts'
export const inputs = [...js, ...styles, manifest, types, 'tools/iter5-appearance.mjs','tools/build-f-frontend.mjs']
const read = file => readFileSync(resolve(root,file),'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trimEnd()

export function buildFrontend() {
  const skin = compileAppearance(JSON.parse(read(manifest)))
  const body = js.map(file => '// '+file+'\n'+read(file)).join('\n')
  if (/\b(?:iter5HostReads|apiGet|apiPost|fetch|XMLHttpRequest|WebSocket|__ModuleLoader__|__damMigrationOptIn|currentWs|currentSessionIdClient)\b|\bAPI\./.test(body))
    throw Error('F must use the injected adapter only')
  const code = [
    '(function (global) {',"'use strict'",'const instances = new WeakMap()',
    'function mount(container, options) {',
    'const ITER5_APPEARANCE_ID = '+JSON.stringify(skin.id),body,'}',
    'global.AutoMemoryF = Object.freeze({mount})','})(globalThis)',''
  ].join('\n')
  new Script(code,{filename:'auto-memory-f.js'})
  // Contain selectors shared with older surfaces, including color and focus rules.
  const css = '@scope ([data-am-frontend="f"]) {\n'+styles.map(read).join('\n')+'\n'+skin.css+'\n}\n'
  return { 'auto-memory-f.js':code, 'auto-memory-f.css':css, 'auto-memory-f.d.ts':read(types)+'\n' }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(process.argv[2] || 'artifacts/f-frontend')
  const files = buildFrontend()
  for (const [name,content] of Object.entries(files)) {
    const destination = resolve(target,name)
    mkdirSync(dirname(destination),{recursive:true})
    writeFileSync(destination,content)
    console.log(name,Buffer.byteLength(content),'bytes')
  }
}
