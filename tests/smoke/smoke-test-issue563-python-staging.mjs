import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createPythonSetupPre } from '../../lib/python-setup.js'
import { buildPythonCandidatesPre, pythonVenvExecutablePre, PY_MANAGED_DEPS_PROBE_SCRIPT } from '../../lib/python-runtime.js'
import { acquireSharedStateLockSync } from '../../lib/shared-state-lock.js'

const root = fs.mkdtempSync(path.join(tmpdir(), 'dam-563-staging-'))
const originalOverride = process.env.DSH_M7_EMBEDDING_CONFIG
delete process.env.DSH_M7_EMBEDDING_CONFIG
const ok = (stdout = '') => ({ ok: true, stdout })
const failed = (stderr) => ({ ok: false, stderr })

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function fixture(name, { withModel = false, onChange } = {}) {
  const home = path.join(root, name)
  const engineRoot = path.join(home, 'python-engine')
  const legacy = pythonVenvExecutablePre(path.join(engineRoot, '.venv'))
  const file = path.join(home, 'memory', 'semantic', 'embedding-config.json')
  const modelDir = path.join(engineRoot, 'models')
  const model = path.join(modelDir, 'model_int8.onnx')
  const cfg = { gpu: false, extra: { keep: true } }
  if (withModel) {
    Object.assign(cfg, { provider: 'bge-m3-onnx-int8-pre-v1', dimension: 1024, modelDir, onnxFile: 'model_int8.onnx' })
    fs.mkdirSync(modelDir, { recursive: true })
    fs.writeFileSync(model, 'existing local model fixture')
    for (const token of ['tokenizer.json', 'config.json', 'tokenizer_config.json']) fs.writeFileSync(path.join(modelDir, token), '{}')
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(cfg))
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, 'legacy interpreter')
  const calls = { pip: [], verify: [], staged: [], activate: [] }
  const hooks = { pip: () => ok(), verify: () => ok('deps-ok'), configured: '' }
  const runCommand = async (command, args, opts) => {
    if (args[1] === 'venv') {
      const dir = args[2]
      assert.equal(path.dirname(dir), engineRoot)
      assert.match(path.basename(dir), /^venv-[0-9a-f]{24}$/)
      const exe = pythonVenvExecutablePre(dir)
      fs.mkdirSync(path.dirname(exe), { recursive: true })
      fs.writeFileSync(exe, 'staged interpreter')
      calls.staged.push(dir)
      return ok()
    }
    if (args[1] === 'pip') {
      const dir = args[args.indexOf('--prefix') + 1]
      assert.equal(command, pythonVenvExecutablePre(dir))
      assert.ok(calls.staged.includes(dir))
      assert.ok(!args.includes('uninstall'))
      const entry = { dir, args, opts, wheels: args.filter((arg) => /^onnxruntime(-gpu)?$/.test(arg)) }
      calls.pip.push(entry)
      return hooks.pip(entry)
    }
    const script = args[args.indexOf('-c') + 1]
    if (script === PY_MANAGED_DEPS_PROBE_SCRIPT) {
      const entry = { command, args, signal: opts.signal }
      calls.verify.push(entry)
      return hooks.verify(entry)
    }
    if (script.includes('sys._base_executable')) return ok('fixture-base-python')
    if (script.includes('sys.version_info')) return ok('3.12')
    throw new Error('Unexpected setup command')
  }
  const makeSetup = () => createPythonSetupPre({
    dshHome: home, runCommand, configuredPython: () => hooks.configured,
    download: async () => { throw new Error('Dependency setup must not download the model') },
    onConfigChanged: () => { calls.activate.push(read()); onChange?.() },
  })
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  return { home, file, legacy, model, read, calls, hooks, makeSetup, setup: makeSetup() }
}

try {
  const f = fixture('switch', { withModel: true })
  const legacyConfig = f.read()
  assert.equal(buildPythonCandidatesPre({ dshHome: f.home, embeddingConfig: legacyConfig })[0].path, f.legacy)
  assert.equal(buildPythonCandidatesPre({ dshHome: f.home, embeddingConfig: { managedPythonVenv: '../../outside' } })[0].path, f.legacy)
  const cpu = await f.setup.ensureDeps({ gpu: false })
  assert.equal(cpu.phase, 'idle'); assert.equal(cpu.depsOk, true); assert.equal(cpu.configOk, true)
  assert.deepEqual(f.calls.pip[0].wheels, ['onnxruntime'])
  assert.notEqual(cpu.venvPython, f.legacy)
  assert.equal(fs.readFileSync(f.legacy, 'utf8'), 'legacy interpreter')
  assert.equal(JSON.parse(f.calls.verify.at(-1).args.at(-1)).modelDir, path.dirname(f.model))
  const reused = await f.setup.ensureDeps({ gpu: false })
  assert.equal(reused.venvPython, cpu.venvPython); assert.equal(f.calls.pip.length, 1)
  const gpu = await f.setup.ensureDeps({ gpu: true })
  assert.equal(gpu.wantGpu, true); assert.equal(f.read().gpu, true)
  assert.deepEqual(f.calls.pip.at(-1).wheels, ['onnxruntime-gpu'])
  assert.equal(buildPythonCandidatesPre({ dshHome: f.home, embeddingConfig: f.read() })[0].path, gpu.venvPython)
  const switchedBack = await f.setup.ensureDeps({ gpu: false })
  assert.equal(switchedBack.wantGpu, false); assert.deepEqual(f.calls.pip.at(-1).wheels, ['onnxruntime'])
  assert.equal(f.calls.activate.length, 3)
  assert.ok(fs.existsSync(gpu.venvPython)); assert.ok(fs.existsSync(cpu.venvPython))
  assert.equal(fs.readFileSync(f.model, 'utf8'), 'existing local model fixture')
  assert.deepEqual(f.read().extra, legacyConfig.extra)
  console.log('PASS exact CPU/GPU wheels, both switches, reuse, shared active selection, model and legacy preservation')

  const before = f.read()
  const running = deferred(), closed = deferred()
  f.hooks.pip = ({ opts }) => { running.resolve(opts.signal); return closed.promise }
  const switching = f.setup.ensureDeps({ gpu: true })
  const signal = await running.promise
  assert.equal(f.setup.status().deps.stage, 'pip')
  assert.deepEqual(f.read(), before)
  assert.equal(f.setup.status().venvPython, switchedBack.venvPython)
  const other = f.makeSetup()
  assert.throws(() => other.uninstall(), /state-lock-timeout/)
  const rejected = await other.ensureDeps({ gpu: true })
  assert.match(rejected.error, /另一窗口/)
  assert.equal(rejected.activeOperation, '')
  const interrupted = f.setup.cancelDownload()
  assert.equal(interrupted.deps.cancelling, true); assert.equal(signal.aborted, true)
  assert.equal(f.setup.status().activeOperation, 'deps', 'operation owns the candidate until its child settles')
  const pipCount = f.calls.pip.length
  closed.resolve(failed('NewConnectionError: cancelled child closed'))
  const cancelled = await switching
  assert.equal(cancelled.activeOperation, ''); assert.equal(cancelled.depsOk, true)
  assert.match(cancelled.error, /已取消/)
  assert.equal(f.calls.pip.length, pipCount, 'cancellation must never start the mirror')
  assert.deepEqual(f.read(), before)
  assert.equal(fs.existsSync(f.calls.staged.at(-1)), false)
  console.log('PASS cancellation waits for child, leaves active environment, and blocks competing install and uninstall')

  f.hooks.pip = () => failed('ResolutionImpossible: deterministic fake pip error')
  assert.match((await f.setup.ensureDeps({ gpu: true })).error, /ResolutionImpossible/)
  assert.equal(f.calls.pip.length, pipCount + 1)
  assert.deepEqual(f.read(), before)
  f.hooks.pip = () => ok()
  f.hooks.verify = () => failed('CUDAExecutionProvider absent from session')
  const noCuda = await f.setup.ensureDeps({ gpu: true })
  assert.equal(noCuda.depsOk, true); assert.equal(noCuda.wantGpu, false)
  assert.match(noCuda.error, /CUDAExecutionProvider absent/)
  assert.deepEqual(f.read(), before)
  f.hooks.verify = () => ok('fixture exited without a probe result')
  assert.match((await f.setup.ensureDeps({ gpu: true })).error, /探测未确认/)
  assert.deepEqual(f.read(), before)
  f.hooks.verify = () => ok('deps-ok')
  const releaseConfig = acquireSharedStateLockSync(f.file)
  try {
    const publishFailed = await f.setup.ensureDeps({ gpu: true })
    assert.match(publishFailed.error, /config-lock-busy/)
    assert.deepEqual(f.read(), before)
    assert.equal(fs.existsSync(f.calls.staged.at(-1)), false)
  } finally { releaseConfig() }
  f.hooks.pip = ({ args }) => args.includes('-i') ? ok() : failed('ReadTimeoutError: fixture network interruption')
  const recovered = await f.setup.ensureDeps({ gpu: true })
  const [primary, mirror] = f.calls.pip.slice(-2)
  assert.equal(recovered.phase, 'idle'); assert.equal(recovered.wantGpu, true); assert.equal(recovered.error, '')
  assert.notEqual(primary.dir, mirror.dir); assert.equal(fs.existsSync(primary.dir), false)
  assert.ok(mirror.opts.timeoutMs <= primary.opts.timeoutMs)
  assert.deepEqual(mirror.wheels, ['onnxruntime-gpu'])
  console.log('PASS resolver/install/ORT/config failures preserve active state; only a transport failure retries with a fresh venv')

  const explicit = fixture('explicit')
  explicit.hooks.configured = path.join(explicit.home, 'selected Python.exe')
  assert.match((await explicit.setup.ensureDeps({ gpu: true })).error, /显式配置/)
  assert.equal(explicit.calls.pip.length, 0)
  assert.equal(buildPythonCandidatesPre({ configured: explicit.hooks.configured, dshHome: explicit.home, embeddingConfig: f.read() })[0].path, explicit.hooks.configured)
  const callback = fixture('callback', { onChange: () => { throw new Error('fixture runtime refresh failed') } })
  const published = await callback.setup.ensureDeps({ gpu: false })
  assert.equal(published.depsOk, true); assert.equal(published.configOk, false)
  assert.match(published.error, /fixture runtime refresh failed/)
  assert.equal(fs.existsSync(published.venvPython), true, 'a post-commit callback must not remove the published venv')
  console.log('PASS explicit interpreter stays authoritative, fresh install with no model, and post-commit callback failure')

  const pythonFixture = `import importlib.metadata as meta
import sys
from types import SimpleNamespace
wanted, case = sys.argv[1:]
expected = 'CUDAExecutionProvider' if wanted.endswith('-gpu') else 'CPUExecutionProvider'
def version(name):
    if name == wanted or case == 'mixed': return 'fixture'
    raise meta.PackageNotFoundError(name)
meta.version = version
class Options:
    def add_session_config_entry(self, key, value):
        assert (key, value) == ('session.disable_cpu_ep_fallback', '1')
        self.cuda = True
class Session:
    def __init__(self, graph, sess_options, providers):
        assert isinstance(graph, bytes) and len(graph) > 50
        assert providers == [expected]
        assert getattr(sess_options, 'cuda', False) == wanted.endswith('-gpu')
        self.disabled = False
    def get_providers(self):
        return ['CPUExecutionProvider'] if case == 'fallback' else [expected]
    def disable_fallback(self): self.disabled = True
    def run(self, names, feeds):
        assert self.disabled and feeds == {'x': [2]}
        return [SimpleNamespace(tolist=lambda: [4])]
sys.modules.update(numpy=SimpleNamespace(array=lambda x, **args: x, float32='float32'),
                   transformers=SimpleNamespace(),
                   onnxruntime=SimpleNamespace(SessionOptions=Options, InferenceSession=Session,
                                              get_available_providers=lambda: [expected]))
sys.argv = ['probe', wanted]
exec(compile(sys.stdin.read(), '<production-ort-probe>', 'exec'))`
  for (const [wheel, scenario, expected] of [
    ['onnxruntime', 'ok', /deps-ok/], ['onnxruntime-gpu', 'ok', /deps-ok/],
    ['onnxruntime-gpu', 'mixed', /Both ONNX Runtime distributions/],
    ['onnxruntime-gpu', 'fallback', /could not load CUDAExecutionProvider/],
  ]) {
    const python = spawnSync('python', ['-I', '-B', '-c', pythonFixture, wheel, scenario], {
      input: PY_MANAGED_DEPS_PROBE_SCRIPT, encoding: 'utf8', timeout: 10000, windowsHide: true,
    })
    if (python.error) throw python.error
    assert.equal(python.status === 0, scenario === 'ok', python.stderr)
    assert.match(python.stdout + python.stderr, expected)
  }
  console.log('PASS production Python probe with mocked ORT rejects both wheels and actual CPU fallback')
} finally {
  if (originalOverride === undefined) delete process.env.DSH_M7_EMBEDDING_CONFIG
  else process.env.DSH_M7_EMBEDDING_CONFIG = originalOverride
  fs.rmSync(root, { recursive: true, force: true })
}
