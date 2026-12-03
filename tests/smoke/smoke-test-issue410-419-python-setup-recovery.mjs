import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import cp from 'node:child_process'
import { promisify } from 'node:util'
import { syncBuiltinESMExports } from 'node:module'
import { pythonVenvExecutablePre, PY_MANAGED_DEPS_PROBE_SCRIPT } from '../../lib/python-runtime.js'

const dir = fs.mkdtempSync(path.join(tmpdir(), 'dam-python-recovery-'))
const originalExec = cp.execFile, originalStat = fs.statSync
const fakeExec = () => {}
fakeExec[promisify.custom] = async () => ({ stdout: '3.12', stderr: '' })
cp.execFile = fakeExec; syncBuiltinESMExports()
const { createPythonSetupPre } = await import('../../lib/python-setup.js')
const modelBytes = 568456694
function writeArtifact(file) { fs.mkdirSync(path.dirname(file), { recursive: true }); if (file.endsWith('.onnx')) { fs.writeFileSync(file, ''); fs.truncateSync(file, modelBytes) } else fs.writeFileSync(file, file.endsWith('.json') ? '{}' : 'xx') }
try {
  const home = path.join(dir, 'retry'), downloads = []
  let tokenFailure = true
  const setup = createPythonSetupPre({ dshHome: home, download: async (_, file) => { downloads.push(path.basename(file)); if (file.endsWith('tokenizer.json') && tokenFailure) throw Error('fixture tokenizer network failure'); writeArtifact(file) } })
  const failed = await setup.downloadModel()
  assert.equal(failed.phase, 'error'); assert.equal(failed.modelReady, false)
  assert.equal(downloads.filter((name) => name.endsWith('.onnx')).length, 1, 'a tokenizer failure must retain the verified model')
  assert.ok(fs.existsSync(setup.modelPath()))
  tokenFailure = false; downloads.length = 0
  const ready = await setup.downloadModel()
  assert.equal(ready.modelReady, true); assert.equal(ready.configOk, true)
  assert.ok(!downloads.some((name) => name.endsWith('.onnx')), 'retry downloads only missing artifacts')
  const cfg = path.join(home, 'memory', 'semantic', 'embedding-config.json')
  const saved = fs.readFileSync(cfg, 'utf8'); fs.writeFileSync(cfg, '{broken')
  const configFailure = await setup.repairConfig()
  assert.equal(configFailure.phase, 'error'); assert.equal(configFailure.modelReady, true)
  assert.equal(fs.readFileSync(cfg, 'utf8'), '{broken')
  fs.writeFileSync(cfg, saved); downloads.length = 0
  assert.equal((await setup.repairConfig()).configOk, true)
  assert.equal(downloads.length, 0, 'configuration repair does not redownload assets')
  let stopped = false
  const occupied = createPythonSetupPre({ dshHome: home, beforeUninstall: () => { stopped = true }, onConfigChanged: () => { stopped = false }, removeDir: () => { throw Object.assign(Error('fixture directory occupied'), { code: 'EBUSY' }) } })
  await occupied.detect()
  assert.throws(() => occupied.uninstall(), /occupied/)
  assert.equal(stopped, true); assert.ok(fs.existsSync(occupied.engineRoot()))
  assert.equal((await occupied.repairConfig()).configOk, true)
  assert.equal(stopped, false, 'intact assets after a failed uninstall have an explicit verified repair path')
  const cancelHome = path.join(dir, 'cancel')
  let cancelSetup, tokenizerCalls = 0, modelStats = 0
  fs.statSync = (file, ...args) => {
    const result = originalStat(file, ...args)
    if (String(file) === path.join(cancelHome, 'python-engine', 'models', 'model_int8.onnx') && ++modelStats === 1) queueMicrotask(() => cancelSetup.cancelDownload())
    return result
  }
  syncBuiltinESMExports()
  cancelSetup = createPythonSetupPre({ dshHome: cancelHome, download: async (_, file) => { if (!file.endsWith('.onnx')) tokenizerCalls++; writeArtifact(file) } })
  const cancelled = await cancelSetup.downloadModel()
  assert.equal(cancelled.activeOperation, ''); assert.equal(cancelled.phase, 'idle')
  assert.equal(tokenizerCalls, 0, 'one cancellation at the verification boundary prevents the next transfer')
  fs.statSync = originalStat; syncBuiltinESMExports()
  const finalCancelHome = path.join(dir, 'cancel-final-verify')
  let finalSetup, finalModelStats = 0
  fs.statSync = (file, ...args) => {
    const result = originalStat(file, ...args)
    if (String(file) === path.join(finalCancelHome, 'python-engine', 'models', 'model_int8.onnx') && ++finalModelStats === 2) queueMicrotask(() => finalSetup.cancelDownload())
    return result
  }
  syncBuiltinESMExports()
  finalSetup = createPythonSetupPre({ dshHome: finalCancelHome, download: async (_, file) => writeArtifact(file) })
  const finalCancelled = await finalSetup.downloadModel()
  assert.equal(finalCancelled.phase, 'idle')
  assert.ok(!fs.existsSync(path.join(finalCancelHome, 'memory', 'semantic', 'embedding-config.json')), 'cancellation during the final verification must not publish configuration')
  fs.statSync = originalStat; syncBuiltinESMExports()
  const pipHome = path.join(dir, 'pip')
  const venv = path.join(pipHome, 'python-engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  fs.mkdirSync(path.dirname(venv), { recursive: true }); fs.writeFileSync(venv, 'fixture interpreter')
  let failPip = true
  const pip = createPythonSetupPre({ dshHome: pipHome, runCommand: async (_, args) => {
    if (args[1] === 'venv') {
      const staged = pythonVenvExecutablePre(args[2])
      fs.mkdirSync(path.dirname(staged), { recursive: true })
      fs.writeFileSync(staged, 'fixture interpreter')
    }
    if (args.includes('pip') && failPip) {
      failPip = false
      return { ok: false, stderr: 'fixture pip failed' }
    }
    return { ok: true, stdout: args.includes(PY_MANAGED_DEPS_PROBE_SCRIPT) ? 'deps-ok' : '3.12' }
  } })
  await pip.detect()
  assert.match((await pip.ensureDeps({ gpu: false })).error, /fixture pip failed/)
  const recovered = await pip.ensureDeps({ gpu: false })
  assert.equal(recovered.depsOk, true); assert.equal(recovered.error, '')
  console.log('PASS #410/#417/#418/#419 Python setup preserves verified assets and recovers config, cancellation and retries')
} finally { cp.execFile = originalExec; fs.statSync = originalStat; syncBuiltinESMExports(); fs.rmSync(dir, { recursive: true, force: true }) }
