// Zero-install isolation test. Browser tests are separate and require React 18.
import {inputs,buildFrontend} from './build-f-frontend.mjs'
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'

const root=fileURLToPath(new URL('../',import.meta.url))
const scratch=mkdtempSync(resolve(tmpdir(),'am-f-check-'))
try {
  for (const file of inputs) {
    assert.match(file,/^(?:frontend\/f\/|skins\/iter5\/|tools\/(?:build-f-frontend|iter5-appearance)\.mjs$)/)
    assert.doesNotMatch(file,/\.\.|host-|legacy|fixture|client\.js|native-storage|policy-settings|surfaces/)
    const local=resolve(scratch,file)
    mkdirSync(dirname(local),{recursive:true})
    writeFileSync(local,readFileSync(resolve(root,file)))
  }
  assert(!existsSync(resolve(scratch,'lib')))
  execFileSync(process.execPath,['tools/build-f-frontend.mjs','out'],{cwd:scratch,env:{...process.env,NODE_PATH:''}})
  for(const [file,expected] of Object.entries(buildFrontend())) {
    const output=readFileSync(resolve(scratch,'out',file),'utf8')
    assert.equal(output===expected,true,file+' differs in isolated build')
    assert.doesNotMatch(output,/\b(?:iter5HostReads|SettingsPage|Iter5PolicySettings|MemoryPageView|__ModuleLoader__|setInterval)\b|data-py-paths-card|\/api\/|星河笔记|[A-Za-z]:[\\/]Users[\\/]/i)
  }
  console.log('PASS isolated build without host, legacy client, fixtures, React or node_modules')
} finally {rmSync(scratch,{recursive:true,force:true})}
