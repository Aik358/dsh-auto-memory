/**
 * python-runtime.js —— Python 解释器/引擎**运行时探测链**（2026-09-30 新增）。
 *
 * 设计原则（用户 2026-09-30 拍板的三条）：
 *   ① **判据 = 真跑通**：不以"文件在不在"判定可用性，以"有没有真反馈"判定。
 *      本模块对解释器做 deps 探测（import transformers/onnxruntime/numpy），
 *      对 worker 做协议往返（health 帧 → embedding 视图）；
 *   ② **健壮降级**：逐个候选往下试，任何一个失败**不中止整链**，能凑合跑就让它跑，
 *      并把失败原因如实带出（错误摆在用户脸上，而不是静默回落）；
 *   ③ **开发值显式识别**：命中开发树路径时标记 `isDev: true`，供 UI 提示"检测到开发值"。
 *
 * 为什么单独成模块：`lib/index.js` 与 `lib/python-setup.js` 都要用这条链，
 * 而后者被设计为零依赖纯逻辑（不 import index），共享逻辑放这里最干净。
 *
 * 边界：零第三方依赖（仅 node 内建）；所有函数 fail-soft 返回结构化结果，**绝不抛**；
 *      探测结果由调用方缓存（本模块不做缓存，避免隐藏状态）。
 * UTF-8 无 BOM。
 */
import { execFile } from 'node:child_process'
import { existsSync, statSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const PY_RUNTIME_VERSION = 'py_runtime_probe_v1'

/** 依赖探测脚本：import 三条核心依赖（与 python-setup 的 DEPS_PROBE 同源口径）。 */
export const PY_DEPS_PROBE_SCRIPT = 'import transformers, onnxruntime, numpy; print("deps-ok")'
/** 版本探测脚本。 */
export const PY_VERSION_PROBE_SCRIPT = 'import sys; print("%d.%d" % sys.version_info[:2])'

/**
 * A one-input, one-output float Add graph (opset 13). Building a session and
 * running it checks provider loading, even before the BGE model is downloaded.
 */
export const PY_MANAGED_DEPS_PROBE_SCRIPT = `import base64
from importlib.metadata import PackageNotFoundError, version
import json
import os
import sys

wanted = sys.argv[1]
other = 'onnxruntime' if wanted == 'onnxruntime-gpu' else 'onnxruntime-gpu'
try:
    version(wanted)
except PackageNotFoundError:
    raise RuntimeError('Missing ONNX Runtime distribution: ' + wanted) from None
try:
    version(other)
except PackageNotFoundError:
    pass
else:
    raise RuntimeError('Both ONNX Runtime distributions are installed')

os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
import numpy as np
import onnxruntime as ort
import transformers

cuda = wanted == 'onnxruntime-gpu'
provider = 'CUDAExecutionProvider' if cuda else 'CPUExecutionProvider'
options = ort.SessionOptions()
if cuda:
    options.add_session_config_entry('session.disable_cpu_ep_fallback', '1')
graph = base64.b64decode('CAg6PgoOCgF4CgF4EgF5IgNBZGQSCmRlcHNfcHJvYmVaDwoBeBIKCggIARIECgIIAWIPCgF5EgoKCAgBEgQKAggBQgIQDQ==')
session = ort.InferenceSession(graph, sess_options=options, providers=[provider])
session.disable_fallback()
if provider not in session.get_providers():
    raise RuntimeError('ONNX Runtime could not load ' + provider + '; check the CUDA/cuDNN installation' if cuda else 'ONNX Runtime could not load CPUExecutionProvider')
result = session.run(None, {'x': np.array([2], dtype=np.float32)})[0]
if result.tolist() != [4]:
    raise RuntimeError('ONNX Runtime probe returned an unexpected value')
if len(sys.argv) > 2:
    sys.path.insert(0, sys.argv[2])
    from m7_embedding_v1 import load_embedder
    model = load_embedder(json.loads(sys.argv[3]))
    try:
        model.session.disable_fallback()
        if provider not in model.session.get_providers():
            raise RuntimeError('BGE model session could not load ' + provider)
        vector = model.encode_query('DSH probe')
        if len(vector) != model.dimension or not np.isfinite(vector).all():
            raise RuntimeError('BGE model probe returned an invalid vector')
    finally:
        model.close()
print('deps-ok')`

export function pythonVenvExecutablePre(dir) {
  return process.platform === 'win32' ? path.join(dir, 'Scripts', 'python.exe') : path.join(dir, 'bin', 'python')
}

export function isManagedPythonVenvPre(value) {
  return typeof value === 'string' && value.length === 29 && /^venv-[0-9a-f]{24}$/.test(value)
}

// The publication record contains a generated directory name, never an executable path.
export function activeSetupPythonPre(dshHome, config = {}) {
  const id = config?.managedPythonVenv
  return pythonVenvExecutablePre(path.join(dshHome, 'python-engine', isManagedPythonVenvPre(id) ? id : '.venv'))
}

/**
 * 执行一次探测（fail-soft：超时/不存在/非零退出都返回结构化成败，绝不抛）。
 * @param {string} py 解释器路径或 PATH 命令名
 * @param {string[]} args 参数
 * @param {number} [timeoutMs]
 * @returns {Promise<{ok:boolean, out:string, ms:number, reason:string}>}
 */
export function probePythonPre(py, args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    try {
      execFile(String(py), args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err) {
          // ★2026-09-30（E 批 · 真机实证）：超时/被杀时 err.message 可能为**空串**，
          //   失败原因因此不可归因（前端只能显示「失败」）—— 面板显示「就绪」但 C3 实际
          //   没起来的盲区由此而来。实机复现：首次链路探测（系统 python 的 torch 导入抢
          //   CPU）把 venv 那条判成 FAIL 且 reason 为空；随后独立重测 4/4 全 OK（~1.8s）
          //   ⇒ 属**可重试的瞬时**失败。处置：①超时显式命名归因；②带出 stderr 尾部（真因常在）。
          const ms = Date.now() - t0
          const timedOut = err.killed === true || err.signal === 'SIGTERM' || ms >= timeoutMs - 150
          const bits = []
          if (timedOut) bits.push('探测超时(' + ms + 'ms/' + timeoutMs + 'ms；torch 首次导入较慢，可重试)')
          else bits.push(String((err && err.message) || err || '执行失败').split('\n')[0].slice(0, 120))
          // ★批次 W（2026-10-05，PR#210 拆取配套）：errTail 改取**尾部** 160 字符 ——
          //   Python 3.13+ 对 -c 脚本会回显整行源码+^^^定位行（>160 字符），旧写法
          //   slice(0,160) 恰好把最后的 ModuleNotFoundError 行截掉，失败又变回「不可归因」。
          const errTail = String(stderr || '').trim().split(/\r?\n/).slice(-2).join(' | ').slice(-160)
          if (errTail) bits.push(errTail)
          resolve({ ok: false, out: '', ms, reason: bits.join(' :: ').slice(0, 300), timedOut })
        } else {
          resolve({ ok: true, out: String(stdout || '').trim(), ms: Date.now() - t0, reason: '' })
        }
      })
    } catch (e) {
      resolve({ ok: false, out: '', ms: Date.now() - t0, reason: String((e && e.message) || e).slice(0, 300) })
    }
  })
}

/**
 * 带**一次重试**的探测（E 批）：仅对「超时/被杀」这类瞬时失败重试。
 * 为什么需要：deps 探测要 import torch（首次可达数秒），机器繁忙时单次可能假失败；
 * 实机已复现「链路里 FAIL、独立重测 4/4 通过」。若不重试，一次抖动就静默降级到 C2，
 * 用户看到面板「就绪」但 C3 不工作 —— 正是本次要根治的盲区。
 * 语义边界：**只重试瞬时失败**（timedOut）；依赖真缺失（ModuleNotFoundError）不重试（如实、省时）。
 */
export async function probePythonWithRetryPre(py, args, timeoutMs = 12000, retries = 1) {
  let last = await probePythonPre(py, args, timeoutMs)
  for (let i = 0; i < retries && !last.ok && last.timedOut; i++) {
    const again = await probePythonPre(py, args, Math.round(timeoutMs * 1.5))
    if (again.ok) return again
    last = again
  }
  return last
}

/**
 * 构造解释器候选链（按优先级；**不判存在性**——由 probe 逐个实测，这正是"不以文件论"）。
 *
 * 顺序设计（为什么是这个序）：
 *   ① 配置显式值 —— 用户/向导明确指定，最高优先（即使它在别的盘）。
 *   ② 用户位 venv —— 由已提交的 embedding 配置选择，旧安装沿用 `.venv`。
 *   ③ 开发树 bench venv（`<plugin>/python/bench/.venv`）—— 维护者开发路径（发布包不含
 *      bench，用户机上结构性不存在）。命中它 ⇒ 标 isDev，UI 提示"检测到开发值"。
 *   ④ 系统 PATH 的 python / python3 / py —— 兜底（可能缺依赖，由 deps 探测如实报出）。
 *
 * @param {object} o
 * @param {string} [o.configured] 配置里的 pythonBackendExecutable
 * @param {string} [o.dshHome] DSH 主目录
 * @param {string} [o.pluginDir] 插件根目录（用于开发树候选）
 * @param {object} [o.embeddingConfig] 本次解析使用的 embedding 配置快照
 * @returns {Array<{path:string,label:string,isDev:boolean,kind:string}>}
 */
export function buildPythonCandidatesPre(o = {}) {
  const out = []
  const push = (p, label, kind, isDev) => {
    const s = String(p || '').trim()
    if (!s) return
    if (out.some((x) => x.path === s)) return
    out.push({ path: s, label, kind, isDev: !!isDev })
  }
  const cfg = String(o.configured || '').trim()
  if (cfg) push(cfg, '配置指定的解释器', 'configured', false)
  const home = String(o.dshHome || '').trim()
  if (home) {
    push(activeSetupPythonPre(home, o.embeddingConfig), 'DSH Python 引擎 venv（推荐）', 'user-venv', false)
    // 经典 .venv 兜底：当 embedding-config.json 记录了 managedPythonVenv（venv-<24hex>）但用户后来
    // 手动删掉了 managed 目录、或手动把解释器装回标准 .venv 时，候选链必须仍能发现标准用户 venv。
    const classicVenv = pythonVenvExecutablePre(path.join(home, 'python-engine', '.venv'))
    if (classicVenv !== activeSetupPythonPre(home, o.embeddingConfig)) {
      push(classicVenv, 'DSH Python 引擎标准 .venv（用户目录）', 'user-venv', false)
    }
  }
  const pd = String(o.pluginDir || '').trim()
  if (pd) push(pythonVenvExecutablePre(path.join(pd, 'python', 'bench', '.venv')), '开发树 bench venv（开发值）', 'dev-venv', true)
  push('python', '系统 PATH: python', 'system', false)
  push('python3', '系统 PATH: python3', 'system', false)
  push('py', 'Windows py launcher', 'system', false)
  return out
}

/**
 * 逐个探测候选解释器，返回**首个 deps 就绪者** + 全部候选的完整探测结果。
 *
 * 健壮性（原则②）：任何候选失败只记录、**继续往下试**；全失败也返回结构化结果
 * （`chosen=''` + 每个候选的失败原因），绝不抛、绝不中止。
 *
 * @param {Array} candidates buildPythonCandidatesPre 的产出
 * @param {object} [opts] { timeoutMs }
 * @returns {Promise<{chosen:string, chosenIsDev:boolean, chosenReason:string, probed:Array}>}
 */
export async function resolvePythonInterpreterPre(candidates, opts = {}) {
  const tmo = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 12000
  const depsTmo = Number(opts.depsTimeoutMs) > 0 ? Number(opts.depsTimeoutMs) : tmo
  const probed = []
  let chosen = ''
  let chosenIsDev = false
  for (const c of Array.isArray(candidates) ? candidates : []) {
    const isPathLike = /[\\/]/.test(c.path)
    // 路径型候选先做存在性快检（省一次 spawn）；**但存在性只用于短路，不用于判"可用"**
    if (isPathLike && !existsSync(c.path)) {
      probed.push({ ...c, status: 'missing', version: '', deps: false, reason: '文件不存在', ms: 0 })
      continue
    }
    const v = await probePythonPre(c.path, ['-c', PY_VERSION_PROBE_SCRIPT], tmo)
    if (!v.ok) {
      probed.push({ ...c, status: 'unrunnable', version: '', deps: false, reason: v.reason || '无法执行', ms: v.ms })
      continue
    }
    const ver = String(v.out || '').trim()
    const d = await probePythonWithRetryPre(c.path, ['-c', PY_DEPS_PROBE_SCRIPT], depsTmo)
    const rec = {
      ...c, status: d.ok ? 'ready' : 'no-deps', version: ver, deps: !!d.ok,
      reason: d.ok ? '' : (d.reason || '缺少依赖（transformers/onnxruntime/numpy）'),
      ms: v.ms + d.ms,
    }
    probed.push(rec)
    if (d.ok && !chosen) { chosen = c.path; chosenIsDev = !!c.isDev }
    if (chosen && opts.stopOnReady === true) break
  }
  return {
    chosen,
    chosenIsDev,
    chosenReason: chosen ? 'deps 探测通过（可真正加载模型）' : '无候选解释器通过 deps 探测',
    probed,
  }
}

// ────────────────────────────────────────────────────────────────────────────
// 可移植路径解析（2026-12-25：普通用户与开发机安装位置不同，必须支持任意安装位置
// + 自动检测 + 设置页手动输入绝对路径）。以下函数零第三方依赖、全部 fail-soft 不抛异常。
// ────────────────────────────────────────────────────────────────────────────

/** 展开路径中的 ~ 前缀、首尾空白与资源管理器复制来的包裹引号；纯空白返回空串。 */
export function expandPortablePathPre(value, homeDir) {
  try {
    let s = String(value == null ? '' : value).trim()
    if (!s) return ''
    if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
      s = s.slice(1, -1).trim()
    }
    if (!s) return ''
    const home = String(homeDir || homedir() || '').trim()
    if (s === '~' && home) return home
    if ((s.startsWith('~/') || s.startsWith('~' + String.fromCharCode(92))) && home) return path.join(home, s.slice(2))
    return s
  } catch (_) { return '' }
}

/** 规范化模型目录内的相对 ONNX 路径（统一正斜杠、禁止绝对路径与 .. 逃逸）。 */
function normalizeOnnxRelPre(rel) {
  const s = String(rel || '').trim().split(String.fromCharCode(92)).join('/')
  if (!s) return 'onnx/model_int8.onnx'
  if (path.isAbsolute(s) || s.startsWith('/') || /^[A-Za-z]:/.test(s)) return ''
  if (s.split('/').some((seg) => seg === '..')) return ''
  return s.startsWith('./') ? s.slice(2) : s
}

/** 在模型目录内挑选真实存在的 ONNX 相对路径（兼容根目录 model_int8.onnx 与 onnx/model_int8.onnx）。 */
function pickOnnxRelInDirPre(dir, preferredRel) {
  const candidates = []
  const push = (r) => { const n = normalizeOnnxRelPre(r); if (n && !candidates.includes(n)) candidates.push(n) }
  push(preferredRel)
  push('onnx/model_int8.onnx')
  push('model_int8.onnx')
  push('onnx/model_quantized.onnx')
  push('model.onnx')
  push('onnx/model.onnx')
  for (const rel of candidates) {
    try { if (existsSync(path.join(dir, ...rel.split('/')))) return rel } catch (_) {}
  }
  for (const sub of ['', 'onnx']) {
    try {
      const sd = sub ? path.join(dir, sub) : dir
      if (!existsSync(sd)) continue
      const hit = readdirSync(sd).filter((f) => f.toLowerCase().endsWith('.onnx') && f.toLowerCase().includes('int8')).sort()[0]
      if (hit) return sub ? sub + '/' + hit : hit
    } catch (_) {}
  }
  return normalizeOnnxRelPre(preferredRel) || 'onnx/model_int8.onnx'
}

/**
 * 解析模型位置（目录绝对路径、~ 路径，或直接是 .onnx 文件绝对路径），真实核验磁盘文件完整性。
 * 与 Python 端 m7_embedding_v1.py 及 python-setup.js configReadyForModels 口径一致：
 * onnx 存在且 >= 10MB、tokenizer.json 或 sentencepiece.bpe.model 存在、config.json 与 tokenizer_config.json 齐全。
 */
export function inspectModelLocationPre(input, opts = {}) {
  try {
    const expanded = expandPortablePathPre(input, opts.homeDir)
    const baseOut = {
      input: String(input == null ? '' : input), expanded, modelDir: '', onnxFile: '', onnxPath: '',
      dirExists: false, onnxExists: false, onnxBytes: 0, tokenizerOk: false, tokenizerFiles: [],
      missingFiles: [], ok: false, reason: '',
    }
    if (!expanded) { baseOut.reason = '模型路径为空'; return baseOut }
    let dir = expanded
    let rel = ''
    if (expanded.toLowerCase().endsWith('.onnx')) {
      dir = path.dirname(expanded)
      try { baseOut.dirExists = existsSync(dir) && statSync(dir).isDirectory() } catch (_) {}
      if (!baseOut.dirExists) { baseOut.modelDir = dir.split(String.fromCharCode(92)).join('/'); baseOut.reason = 'ONNX 所在目录不存在: ' + dir; return baseOut }
      rel = path.relative(dir, expanded).split(String.fromCharCode(92)).join('/')
      // 若给的是 <modelDir>/onnx/xxx.onnx 而上级才是含 tokenizer 的模型根目录，自动对齐到上级
      if (!existsSync(path.join(dir, 'tokenizer.json')) && !existsSync(path.join(dir, 'tokenizer_config.json'))) {
        const parent = path.dirname(dir)
        if (existsSync(path.join(parent, 'tokenizer.json')) || existsSync(path.join(parent, 'tokenizer_config.json'))) {
          dir = parent
          rel = path.relative(dir, expanded).split(String.fromCharCode(92)).join('/')
        }
      }
    } else {
      try { baseOut.dirExists = existsSync(dir) && statSync(dir).isDirectory() } catch (_) {}
      if (!baseOut.dirExists) {
        baseOut.modelDir = dir.split(String.fromCharCode(92)).join('/')
        baseOut.reason = '模型目录不存在: ' + dir
        return baseOut
      }
      rel = pickOnnxRelInDirPre(dir, opts.preferredOnnxFile)
    }
    const onnxPath = path.join(dir, ...rel.split('/'))
    let onnxExists = false, onnxBytes = 0
    try { const st = statSync(onnxPath); onnxExists = st.isFile(); onnxBytes = st.size } catch (_) {}
    const tokFiles = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json'].filter((f) => existsSync(path.join(dir, f)))
    const hasFastOrSlowTok = existsSync(path.join(dir, 'tokenizer.json')) || existsSync(path.join(dir, 'sentencepiece.bpe.model'))
    const hasCfg = existsSync(path.join(dir, 'config.json'))
    const hasTokCfg = existsSync(path.join(dir, 'tokenizer_config.json'))
    const missingFiles = []
    if (!onnxExists || onnxBytes < 10485760) missingFiles.push(onnxExists ? 'ONNX 文件过小（疑似损坏）: ' + rel : '缺少模型文件: ' + rel)
    if (!hasFastOrSlowTok) missingFiles.push('缺少 tokenizer.json 或 sentencepiece.bpe.model')
    if (!hasCfg) missingFiles.push('缺少 config.json')
    if (!hasTokCfg) missingFiles.push('缺少 tokenizer_config.json')
    const ok = missingFiles.length === 0
    return {
      ...baseOut,
      modelDir: dir.split(String.fromCharCode(92)).join('/'),
      onnxFile: rel.split(String.fromCharCode(92)).join('/'),
      onnxPath,
      onnxExists, onnxBytes,
      tokenizerOk: hasFastOrSlowTok && hasCfg && hasTokCfg,
      tokenizerFiles: tokFiles,
      missingFiles,
      ok,
      reason: ok ? '模型文件与 tokenizer 齐全' : ('模型不完整：' + missingFiles.join('；')),
    }
  } catch (e) {
    return { input: String(input || ''), expanded: '', modelDir: '', onnxFile: '', onnxPath: '', dirExists: false, onnxExists: false, onnxBytes: 0, tokenizerOk: false, tokenizerFiles: [], missingFiles: [String(e && e.message || e)], ok: false, reason: '路径检查异常: ' + String(e && e.message || e) }
  }
}

/** 自动发现模型候选位置（去重；按优先级：用户标准位 → 指定 extraDirs → 插件目录 → 开发 bench）。 */
export function discoverModelCandidatesPre(o = {}) {
  const out = []
  const push = (p, label, kind) => {
    const s = expandPortablePathPre(p, o.homeDir)
    if (!s) return
    const norm = s.split(String.fromCharCode(92)).join('/').replace(/[/]+$/, '')
    if (out.some((x) => x.path.split(String.fromCharCode(92)).join('/').replace(/[/]+$/, '') === norm)) return
    out.push({ path: s, label: String(label || kind || '候选模型'), kind: String(kind || 'custom') })
  }
  const home = String(o.dshHome || '').trim()
  if (home) {
    push(path.join(home, 'python-engine', 'models'), 'DSH Python 引擎模型目录（标准用户位）', 'user-models')
    push(path.join(home, 'models', 'bge-m3'), 'DSH models/bge-m3', 'user-models-alt')
    push(path.join(home, 'models', 'bge-m3-int8'), 'DSH models/bge-m3-int8', 'user-models-alt')
  }
  for (const d of (Array.isArray(o.extraDirs) ? o.extraDirs : [])) push(d, '指定模型位置', 'extra')
  const pd = String(o.pluginDir || '').trim()
  if (pd) {
    push(path.join(pd, 'models', 'bge-m3-int8'), '插件目录 models/bge-m3-int8', 'plugin-models')
    try {
      const benchDir = path.join(pd, 'python', 'bench')
      if (existsSync(benchDir)) {
        for (const name of readdirSync(benchDir)) {
          if (/^models[-_]/i.test(name)) push(path.join(benchDir, name), '开发 bench 模型目录 ' + name, 'dev-bench-models')
        }
      }
    } catch (_) {}
  }
  return out
}

/** 返回首个模型文件 + tokenizer 齐全的自动发现结果（找不到 chosen=null，并附全部候选检查结果）。 */
export function resolveAutoModelLocationPre(o = {}) {
  const cands = discoverModelCandidatesPre(o)
  const checked = []
  for (const c of cands) {
    const info = inspectModelLocationPre(c.path, { homeDir: o.homeDir })
    checked.push({ ...c, ok: info.ok, modelDir: info.modelDir, onnxFile: info.onnxFile, reason: info.reason })
    if (info.ok) return { chosen: info, candidates: checked }
  }
  return { chosen: null, candidates: checked }
}

/**
 * 计算当前生效 Python 模型权重文件的身份指纹（用于 C3 向量池 manifest modelRevision 与 chunkId embedderId）：
 * 基于 modelDir + onnxFile + onnx 文件字节数与 mtime（稳定于同一文件多次读取，换模型文件必变）。
 * 同时指纹也可同步给 embedding-config.json 的 modelRevision 使 Python 侧车向量索引同步失效重建。
 */
/** 计算 ONNX 权重指纹（16 位 sha256 hex，与 worker_semantic_v1.py 完全同源）。 */
export function modelWeightFingerprintShaPre(modelDir, onnxFile) {
  try {
    const base = String(modelDir || '').trim()
    const rel = String(onnxFile || '').trim() || 'onnx/model_int8.onnx'
    if (!base) return ''
    const full = path.join(base, ...rel.split('/'))
    const st = statSync(full)
    if (!st.isFile()) return ''
    const mtimeSec = Math.floor(Number(st.mtimeMs || 0) / 1000)
    const key = (base.split(String.fromCharCode(92)).join('/') + '|' + rel + '|' + st.size + '|' + mtimeSec).toLowerCase()
    const cryptoMod = process.getBuiltinModule('node:crypto')
    return 'fp:' + cryptoMod.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16)
  } catch (_) { return '' }
}

/** 判断某路径是否落在开发树内（用于"检测到开发值"提示）。纯字符串判定，零 IO。 */
export function isDevTreePathPre(p, pluginDir) {
  try {
    const a = String(p || '').replace(/\\/g, '/').toLowerCase()
    const b = String(pluginDir || '').replace(/\\/g, '/').toLowerCase()
    if (!a || !b) return false
    return a.startsWith(b + '/')
  } catch (_) { return false }
}

/** 解释器文件是否存在且像可执行文件（仅用于 UI 快速显示，不用于就绪判定）。 */
export function interpreterFileInfoPre(p) {
  try {
    const s = String(p || '').trim()
    if (!s) return { exists: false, bytes: 0 }
    if (!/[\\/]/.test(s)) return { exists: true, bytes: 0 } // PATH 命令名：假定存在，由探测定夺
    if (!existsSync(s)) return { exists: false, bytes: 0 }
    return { exists: true, bytes: statSync(s).size }
  } catch (_) { return { exists: false, bytes: 0 } }
}
