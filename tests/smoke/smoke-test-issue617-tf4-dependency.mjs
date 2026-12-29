#!/usr/bin/env node
/**
 * smoke-test-issue617-tf4-dependency.mjs —— Issue #617 依赖冲突回归锁。
 *
 * 缺陷根因：optionalDependencies['@huggingface/transformers'] = '^3.7.6' 解析到 3.8.1，
 * 其 dependencies.sharp = '^0.34.1'（落 0.34.5）被 pnpm hoist 到 profile 根，与
 * dsh-vision-router 的 optional peer 'sharp >=0.35.3 <1' 冲突（autoInstallPeers=false 下只警告）。
 * 修复：package.json 与 tools/release.mjs 同步精确锁定 '@huggingface/transformers': '4.3.2'。
 *
 * 环境变量覆盖（供变异验证在临时副本上运行，不污染共享文件）：
 *   DAM_PKG_JSON_PATH      —— package.json 路径（默认仓库根 package.json）
 *   DAM_RELEASE_MJS_PATH   —— tools/release.mjs 路径（默认仓库 tools/release.mjs）
 *   DAM_SEMANTIC_JS_PATH   —— lib/semantic-js.js 路径（可选，默认仓库真实路径）
 *   DAM_WORKER_JS_PATH     —— lib/semantic-js-worker.js 路径（可选，默认仓库真实路径）
 *   DAM_TF432_PKG_JSON     —— 本地已安装 TF 4.3.2 package.json 路径（可选，网络不可达时的回退提示）
 *
 * 纪律：绝不执行 npm install / pnpm install / release.mjs 构建本体。
 * npm view 只读查询仓库元数据（超时 15s，失败则回退读本机已装的 TF 4.3.2 package.json）。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

const PKG_JSON_PATH = process.env.DAM_PKG_JSON_PATH ? path.resolve(process.env.DAM_PKG_JSON_PATH) : path.join(ROOT, 'package.json')
const RELEASE_MJS_PATH = process.env.DAM_RELEASE_MJS_PATH ? path.resolve(process.env.DAM_RELEASE_MJS_PATH) : path.join(ROOT, 'tools', 'release.mjs')
const SEMANTIC_JS_PATH = process.env.DAM_SEMANTIC_JS_PATH ? path.resolve(process.env.DAM_SEMANTIC_JS_PATH) : path.join(ROOT, 'lib', 'semantic-js.js')
const WORKER_JS_PATH = process.env.DAM_WORKER_JS_PATH ? path.resolve(process.env.DAM_WORKER_JS_PATH) : path.join(ROOT, 'lib', 'semantic-js-worker.js')

const TMP_BASE = process.env.DAM_ISSUE617_TMP || path.join(os.tmpdir(), 'dam-issue617-test')
mkdirSync(TMP_BASE, { recursive: true })
const tmpRoot = mkdtempSync(path.join(TMP_BASE, 'run-'))

let pass = 0
let fail = 0
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ok   - ' + name + (detail !== undefined ? ' :: ' + detail : '')) }
  else { fail++; console.log('  FAIL - ' + name + (detail !== undefined ? ' :: ' + detail : '')) }
}

const parseVer = (s) => String(s).trim().split('.').map((n) => Number.parseInt(n, 10) || 0)
const cmpVer = (a, b) => {
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] - b[i] }
  return 0
}
/** 判断 range（精确 x.y.z 或 ^x.y.z）匹配的全部版本是否都落在 vision-router peer '>=0.35.3 <1' 内。 */
function rangeWithinVisionPeer(range) {
  const r = String(range || '').trim()
  let min
  let maxExcl
  if (/^\^\d+\.\d+\.\d+$/.test(r)) {
    min = parseVer(r.slice(1))
    const [a, b, c] = min
    maxExcl = a > 0 ? [a + 1, 0, 0] : (b > 0 ? [0, b + 1, 0] : [0, 0, c + 1])
  } else if (/^\d+\.\d+\.\d+$/.test(r)) {
    min = parseVer(r)
    maxExcl = [min[0], min[1], min[2] + 1]
  } else {
    return false
  }
  // [min, maxExcl) 是 peer [0.35.3, 1.0.0) 的子集 ⟺ min >= 0.35.3 且 maxExcl <= 1.0.0
  return cmpVer(min, [0, 35, 3]) >= 0 && cmpVer(maxExcl, [1, 0, 0]) <= 0
}

function extractRelPkg(releaseSrc) {
  assert.ok(/writeFileSync\(path\.join\(REL, 'package\.json'\), JSON\.stringify\(relPkg/.test(releaseSrc),
    'release.mjs 必须把 relPkg 写入发布包 package.json（未被旁路）')
  const declIdx = releaseSrc.indexOf('const relPkg = {')
  assert.ok(declIdx >= 0, 'release.mjs 中存在 const relPkg = { ... } 定义')
  const braceStart = releaseSrc.indexOf('{', declIdx)
  let depth = 0
  let quote = null
  let esc = false
  let end = -1
  for (let i = braceStart; i < releaseSrc.length; i++) {
    const ch = releaseSrc[i]
    if (quote) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  assert.ok(end > braceStart, 'relPkg 对象字面量括号闭合完整')
  const literal = releaseSrc.slice(braceStart, end)
  // relPkg 是纯数据对象字面量（唯一变量为 version），在隔离 VM 中求值，不执行 release.mjs 任何 IO。
  return vm.runInNewContext('(' + literal + ')', { version: '0.0.0-issue617' })
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
}

function findLocalTf432PackageJson() {
  const candidates = []
  if (process.env.DAM_TF432_PKG_JSON) candidates.push(path.resolve(process.env.DAM_TF432_PKG_JSON))
  const homeDsh = path.join(os.homedir(), '.dsh')
  const profilesDir = path.join(homeDsh, 'profiles')
  if (existsSync(profilesDir)) {
    let profiles = []
    try { profiles = readdirSync(profilesDir) } catch (_) {}
    for (const prof of profiles) {
      candidates.push(path.join(profilesDir, prof, 'node_modules', '@huggingface', 'transformers', 'package.json'))
      const pnpmDir = path.join(profilesDir, prof, 'node_modules', '.pnpm')
      if (existsSync(pnpmDir)) {
        let entries = []
        try { entries = readdirSync(pnpmDir) } catch (_) {}
        for (const ent of entries) {
          if (ent.startsWith('@huggingface+transformers@')) {
            candidates.push(path.join(pnpmDir, ent, 'node_modules', '@huggingface', 'transformers', 'package.json'))
          }
        }
      }
    }
  }
  candidates.push(path.join(homeDsh, 'node_modules', '@huggingface', 'transformers', 'package.json'))
  for (const c of candidates) {
    try {
      if (!existsSync(c)) continue
      const pkg = JSON.parse(readFileSync(c, 'utf8'))
      if (pkg && pkg.version === '4.3.2') return { pkg, source: c }
    } catch (_) {}
  }
  return null
}

try {
  console.log('=== Issue #617: transformers 4.3.2 exact pin & release.mjs consistency ===')
  ok(path.isAbsolute(PKG_JSON_PATH) && existsSync(PKG_JSON_PATH), '目标 package.json 路径有效（支持 DAM_PKG_JSON_PATH 覆盖）',
    (process.env.DAM_PKG_JSON_PATH ? '[override] ' : '[default] ') + PKG_JSON_PATH)
  ok(path.isAbsolute(RELEASE_MJS_PATH) && existsSync(RELEASE_MJS_PATH), '目标 release.mjs 路径有效（支持 DAM_RELEASE_MJS_PATH 覆盖）',
    (process.env.DAM_RELEASE_MJS_PATH ? '[override] ' : '[default] ') + RELEASE_MJS_PATH)

  // ---------- 1. package.json 与 release.mjs relPkg.optionalDependencies 完全一致 ----------
  const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8'))
  const releaseSrc = readFileSync(RELEASE_MJS_PATH, 'utf8')
  const relPkg = extractRelPkg(releaseSrc)
  const devOpt = pkg.optionalDependencies
  const relOpt = relPkg.optionalDependencies
  ok(devOpt && devOpt['@huggingface/transformers'] === '4.3.2',
    "package.json optionalDependencies['@huggingface/transformers'] 精确锁定 '4.3.2'", JSON.stringify(devOpt))
  ok(relOpt && relOpt['@huggingface/transformers'] === '4.3.2',
    "release.mjs relPkg.optionalDependencies['@huggingface/transformers'] 精确锁定 '4.3.2'", JSON.stringify(relOpt))
  ok(JSON.stringify(devOpt) === JSON.stringify(relOpt),
    'package.json 与 release.mjs relPkg.optionalDependencies 完全一致',
    JSON.stringify(devOpt) + ' vs ' + JSON.stringify(relOpt))

  // ---------- 2. 真依赖行为：TF 4.3.2 的 sharp 范围满足 vision-router peer ----------
  console.log('=== Issue #617: TF 4.3.2 transitive sharp vs dsh-vision-router peer (>=0.35.3 <1) ===')
  let tfMeta = null
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  // Windows 上 spawnSync npm.cmd 需要 shell:true（仅运行只读 npm view，参数全部为常量）
  const view = spawnSync(npmBin, ['view', '@huggingface/transformers@4.3.2', 'dependencies.sharp', 'dependencies.onnxruntime-node', '--json'], {
    encoding: 'utf8',
    timeout: 15000,
    shell: process.platform === 'win32',
    windowsHide: true,
    env: { ...process.env, npm_config_cache: path.join(tmpRoot, 'npm-cache'), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' },
  })
  if (view.status === 0 && view.stdout && view.stdout.trim()) {
    try {
      const parsed = JSON.parse(view.stdout.trim())
      const sharpRange = typeof parsed === 'string' ? parsed : parsed && parsed['dependencies.sharp']
      const ortVer = typeof parsed === 'object' && parsed ? parsed['dependencies.onnxruntime-node'] : undefined
      if (sharpRange) {
        tfMeta = { sharpRange, ortVer, source: 'npm view @huggingface/transformers@4.3.2 (registry read-only)' }
      }
    } catch (e) {
      console.log('  info - npm view 输出非 JSON，转入本地回退: ' + String(e && e.message))
    }
  }
  if (!tfMeta) {
    const local = findLocalTf432PackageJson()
    if (local) {
      tfMeta = {
        sharpRange: local.pkg.dependencies && local.pkg.dependencies.sharp,
        ortVer: local.pkg.dependencies && local.pkg.dependencies['onnxruntime-node'],
        source: 'local package.json (npm view 不可达回退): ' + local.source,
      }
    }
  }
  ok(tfMeta !== null, '取得 TF 4.3.2 的真实 dependencies.sharp（npm view 或本地已装 package.json）',
    tfMeta ? (tfMeta.sharpRange + ' / ort=' + tfMeta.ortVer + ' @ ' + tfMeta.source) : ('npm status=' + view.status + ' err=' + String(view.error || view.stderr || '').slice(0, 120)))
  if (tfMeta) {
    ok(tfMeta.sharpRange === '^0.35.4', 'TF 4.3.2 dependencies.sharp 为 ^0.35.4', tfMeta.sharpRange)
    ok(rangeWithinVisionPeer(tfMeta.sharpRange),
      'TF 4.3.2 的 sharp 依赖范围全部落在 dsh-vision-router peer >=0.35.3 <1 内', tfMeta.sharpRange)
  }

  // 合成 pnpm hoisted 布局（临时目录，纯 fs）：验证 hoisted sharp 0.35.x 满足 peer、旧 0.34.x 不满足
  const synthRoot = path.join(tmpRoot, 'hoisted-profile')
  const tfPkgDir = path.join(synthRoot, 'node_modules', '.pnpm', '@huggingface+transformers@4.3.2', 'node_modules', '@huggingface', 'transformers')
  const sharpDir = path.join(synthRoot, 'node_modules', 'sharp')
  const visionDir = path.join(synthRoot, 'node_modules', 'dsh-vision-router')
  mkdirSync(tfPkgDir, { recursive: true })
  mkdirSync(sharpDir, { recursive: true })
  mkdirSync(visionDir, { recursive: true })
  writeFileSync(path.join(tfPkgDir, 'package.json'), JSON.stringify({
    name: '@huggingface/transformers', version: '4.3.2',
    dependencies: { sharp: (tfMeta && tfMeta.sharpRange) || '^0.35.4', 'onnxruntime-node': '1.30.0' },
  }, null, 2))
  writeFileSync(path.join(sharpDir, 'package.json'), JSON.stringify({ name: 'sharp', version: '0.35.6' }, null, 2))
  writeFileSync(path.join(visionDir, 'package.json'), JSON.stringify({
    name: 'dsh-vision-router', version: '3.7.0',
    peerDependencies: { sharp: '>=0.35.3 <1' }, peerDependenciesMeta: { sharp: { optional: true } },
  }, null, 2))
  const hoistedSharp = JSON.parse(readFileSync(path.join(synthRoot, 'node_modules', 'sharp', 'package.json'), 'utf8')).version
  const visionPeerRange = JSON.parse(readFileSync(path.join(visionDir, 'package.json'), 'utf8')).peerDependencies.sharp
  ok(hoistedSharp === '0.35.6' && visionPeerRange === '>=0.35.3 <1' && cmpVer(parseVer(hoistedSharp), [0, 35, 3]) >= 0 && cmpVer(parseVer(hoistedSharp), [1, 0, 0]) < 0,
    '合成 hoisted 布局：根级 sharp 0.35.6 满足 vision-router peer >=0.35.3 <1', hoistedSharp)
  ok(!(cmpVer(parseVer('0.34.5'), [0, 35, 3]) >= 0),
    '负对照：旧版 3.8.1 hoist 的根级 sharp 0.34.5 不满足 peer >=0.35.3（判据有区分力）')

  // ---------- 3. 版本常量与 worker 无硬编码 3.x 路径 ----------
  console.log('=== Issue #617: engine version tag & worker clean code ===')
  const semSrc = readFileSync(SEMANTIC_JS_PATH, 'utf8')
  const verMatch = semSrc.match(/export const JS_SEMANTIC_ENGINE_VERSION = '([^']+)'/)
  ok(verMatch && verMatch[1] === 'js_semantic_engine_pre_v2_tf4',
    "semantic-js.js JS_SEMANTIC_ENGINE_VERSION 已更新为 'js_semantic_engine_pre_v2_tf4'",
    verMatch ? verMatch[1] : 'missing')
  const workerSrc = readFileSync(WORKER_JS_PATH, 'utf8')
  const workerCode = stripComments(workerSrc)
  ok(!/transformers@3/i.test(workerCode) && !/@huggingface\/transformers\/.*3\.\d/.test(workerCode),
    'worker 可执行代码段无硬编码 transformers@3 路径')
  ok(/pipeline\('feature-extraction', MODEL, \{ dtype: 'q8' \}\)/.test(workerCode) && /pooling: 'mean', normalize: true/.test(workerCode),
    'worker 核心推理契约未变（feature-extraction q8 + mean pooling + normalize）')
} catch (e) {
  fail++
  console.error('  FAIL - 套件异常: ' + ((e && e.stack) || e))
} finally {
  try { rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
}

console.log('')
console.log('[issue617-tf4] ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail === 0 ? 0 : 1)
