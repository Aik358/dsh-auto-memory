#!/usr/bin/env node
/**
 * smoke-test-python-portable-paths —— 解释器与模型路径可移植性 + 设置页手动绝对路径闭环守卫（2026-12-25）。
 * 普通用户可装在任意盘任意目录：自动检测、手动输入绝对路径先验证后落盘、同步 embedding-config.json。
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { loadPrivateEngine } from "../lib/load-private-engine.mjs"
import {
  buildPythonCandidatesPre, inspectModelLocationPre,
  resolveAutoModelLocationPre, expandPortablePathPre,
} from "../../lib/python-runtime.js"
import { semanticWorkerScriptPathPre, defaultWorkerScriptPathPre } from "../../lib/python-sidecar-client.js"

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log("PASS " + name) }
  catch (e) { fail++; console.error("FAIL " + name + " :: " + (e && e.message || e)); console.error(e && e.stack) }
}

const normSlash = (s) => String(s).split(String.fromCharCode(92)).join("/")
const root = fs.mkdtempSync(path.join(os.tmpdir(), "dam-portable-paths-"))
const home = path.join(root, "custom-home")
const userProfile = path.join(root, "fake-profile")
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(userProfile, { recursive: true })

const prevEnv = { DSH_HOME: process.env.DSH_HOME, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, DSH_M7_EMBEDDING_CONFIG: process.env.DSH_M7_EMBEDDING_CONFIG }
process.env.DSH_HOME = home
process.env.USERPROFILE = userProfile
process.env.HOME = userProfile
delete process.env.DSH_M7_EMBEDDING_CONFIG

function makeFakeModelDir(dir, layout = "onnx") {
  fs.mkdirSync(dir, { recursive: true })
  const rel = layout === "onnx" ? "onnx/model_int8.onnx" : "model_int8.onnx"
  const abs = path.join(dir, ...rel.split("/"))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, "")
  fs.truncateSync(abs, 568456694)
  fs.writeFileSync(path.join(dir, "tokenizer.json"), "{}")
  fs.writeFileSync(path.join(dir, "config.json"), "{}")
  fs.writeFileSync(path.join(dir, "tokenizer_config.json"), "{}")
  fs.writeFileSync(path.join(dir, "special_tokens_map.json"), "{}")
  return { dir, rel, abs }
}

function repoRootDir() {
  const p = new URL("../../", import.meta.url).pathname
  return p.startsWith("/") && /^[A-Za-z]:/.test(p.slice(1)) ? decodeURIComponent(p.slice(1)) : decodeURIComponent(p)
}

const { MemoryEngine, DEFAULT_CONFIG, createPythonPathsApiPre } = await loadPrivateEngine()
function bindPaths(eng) { createPythonPathsApiPre({ engine: eng, resolveDshHome: () => home, pluginDir: () => path.join(root, "fake-plugin"), invalidateRuntime: () => {}, saveConfigFn: (patch) => eng.saveConfig(patch) }); return eng }
await test("PPP-1 默认配置键与默认语义 worker：新增键默认空；worker 默认绝不落 fake worker_v1.py", async () => {
  assert.equal(DEFAULT_CONFIG.pythonModelDir, "")
  assert.equal(DEFAULT_CONFIG.pythonModelOnnxFile, "")
  assert.equal(DEFAULT_CONFIG.pythonBackendExecutable, "")
  const sem = semanticWorkerScriptPathPre()
  assert.ok(fs.existsSync(sem), "包内真语义 worker_semantic_v1.py 必须存在")
  assert.ok(sem.endsWith("worker_semantic_v1.py"))
  const ix = fs.readFileSync(new URL("../../lib/index.js", import.meta.url), "utf8")
  const scLine = ix.split(String.fromCharCode(10)).find((l) => l.trim().startsWith("scriptPath: () => String(engine.config.pythonBackendWorkerPath"))
  assert.ok(scLine && scLine.includes("semanticWorkerScriptPathPre()") && !scLine.includes("defaultWorkerScriptPathPre()"), "长驻侧车默认 worker 必须走 semanticWorkerScriptPathPre: " + scLine)
  const py = fs.readFileSync(path.join(repoRootDir(), "python", "worker_semantic_v1.py"), "utf8")
  assert.ok(py.includes("def handle_recall_embed"), "默认语义 worker 必须具备 recall_embed")
  const fakePy = fs.readFileSync(defaultWorkerScriptPathPre(), "utf8")
  assert.ok(!fakePy.includes("def handle_recall_embed"), "对照确认 worker_v1.py 没有 recall_embed")
})
await test("PPP-2 候选链兼容普通用户标准位与经典 .venv 兜底，且保留开发机后备", async () => {
  const managedId = "venv-0123456789abcdef01234567"
  const cands = buildPythonCandidatesPre({ configured: "", dshHome: home, pluginDir: path.join(root, "plugin"), embeddingConfig: { managedPythonVenv: managedId } })
  const kinds = cands.map((c) => c.kind)
  assert.ok(kinds.includes("user-venv"), "必须包含用户位活动 venv 候选")
  const managedCand = cands.find((c) => c.kind === "user-venv")
  assert.ok(managedCand.path.includes(managedId))
  const venvCandidates = cands.filter((c) => normSlash(c.path).includes(".venv/"))
  assert.ok(venvCandidates.length >= 2, "必须同时有 managed venv 与经典 .venv 兜底候选")
  assert.ok(kinds.includes("dev-venv"))
  const cands2 = buildPythonCandidatesPre({ dshHome: home, pluginDir: "" })
  const userVenvs = cands2.filter((c) => normSlash(c.path).endsWith(".venv/Scripts/python.exe") || normSlash(c.path).endsWith(".venv/bin/python"))
  assert.equal(userVenvs.length, 1, "未配置 managed venv 时经典 .venv 不得重复")
})
await test("PPP-3 inspectModelLocationPre 支持任意位置目录、onnx 子目录、直接给 .onnx 绝对路径、~ 路径与包裹引号", async () => {
  const customDir = path.join(root, "D-drive-sim", "my models", "bge-m3-custom")
  const m1 = makeFakeModelDir(customDir, "onnx")
  const rDir = inspectModelLocationPre(customDir)
  assert.equal(rDir.ok, true, rDir.reason)
  assert.equal(rDir.onnxFile, "onnx/model_int8.onnx")
  const rFile = inspectModelLocationPre("  " + String.fromCharCode(34) + m1.abs + String.fromCharCode(34) + "  ")
  assert.equal(rFile.ok, true, "直接传带引号的 .onnx 绝对路径也应识别: " + rFile.reason)
  assert.equal(rFile.modelDir, rDir.modelDir)
  assert.equal(rFile.onnxFile, "onnx/model_int8.onnx")
  const rootLayoutDir = path.join(root, "flat-model")
  const m2 = makeFakeModelDir(rootLayoutDir, "flat")
  const rFlat = inspectModelLocationPre(rootLayoutDir)
  assert.equal(rFlat.ok, true, rFlat.reason)
  assert.equal(rFlat.onnxFile, "model_int8.onnx")
  const rFlatFile = inspectModelLocationPre(m2.abs)
  assert.equal(rFlatFile.ok, true)
  assert.equal(rFlatFile.onnxFile, "model_int8.onnx")
  makeFakeModelDir(path.join(userProfile, "engines", "bge"), "flat")
  assert.equal(expandPortablePathPre("~/engines/bge", userProfile), path.join(userProfile, "engines", "bge"))
  const rTilde = inspectModelLocationPre("~/engines/bge", { homeDir: userProfile })
  assert.equal(rTilde.ok, true, "~ 展开路径应可用: " + rTilde.reason)
  const brokenDir = path.join(root, "broken-model")
  makeFakeModelDir(brokenDir, "onnx")
  fs.rmSync(path.join(brokenDir, "tokenizer.json"))
  const rBad = inspectModelLocationPre(brokenDir)
  assert.equal(rBad.ok, false)
  assert.ok(rBad.reason.includes("tokenizer.json"), rBad.reason)
  const rNo = inspectModelLocationPre(path.join(root, "does-not-exist"))
  assert.equal(rNo.ok, false)
  assert.ok(rNo.reason.includes("不存在"))
})
await test("PPP-4 真实解释器实测：dev .venv 通过 deps；坏解释器/坏模型被拒且零污染；重置恢复自动", async () => {
  const repoRoot = repoRootDir()
  const devPy = path.join(repoRoot, "python", "bench", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
  if (!fs.existsSync(devPy)) { console.log("SKIP PPP-4 (dev .venv not present)") ; return }
  const eng = bindPaths(new MemoryEngine({}))
  eng._configPath = path.join(home, "dsh-auto-memory.json")
  eng.refresh = async () => {}
  eng.config = { ...DEFAULT_CONFIG, pythonBackendExecutable: "", pythonModelDir: "", pythonModelOnnxFile: "" }
  fs.writeFileSync(eng._configPath, JSON.stringify(eng.config, null, 2))
  const goodModel = makeFakeModelDir(path.join(root, "good-model-auto"), "onnx")

  const okRes = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: devPy, modelDir: goodModel.abs } })
  assert.equal(okRes.httpCode, 200, JSON.stringify(okRes.body).slice(0, 600))
  assert.equal(okRes.body.ok, true)
  const diskCfg = JSON.parse(fs.readFileSync(eng._configPath, "utf8"))
  assert.equal(diskCfg.pythonBackendExecutable, devPy)
  assert.equal(diskCfg.pythonModelDir, normSlash(goodModel.dir))
  assert.equal(diskCfg.pythonModelOnnxFile, "onnx/model_int8.onnx")
  const embFile = path.join(home, "memory", "semantic", "embedding-config.json")
  const embCfg = JSON.parse(fs.readFileSync(embFile, "utf8"))
  assert.equal(embCfg.modelDir, normSlash(goodModel.dir), "embedding-config.json 必须同步到手动模型目录")
  assert.equal(embCfg.onnxFile, "onnx/model_int8.onnx")

  const beforeMain = fs.readFileSync(eng._configPath, "utf8")
  const beforeEmb = fs.readFileSync(embFile, "utf8")
  const badPyRes = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: path.join(root, "missing-python.exe"), modelDir: goodModel.dir } })
  assert.equal(badPyRes.httpCode, 400)
  assert.ok(badPyRes.body.error.includes("解释器"))
  assert.equal(fs.readFileSync(eng._configPath, "utf8"), beforeMain, "校验失败不得改主配置")
  assert.equal(fs.readFileSync(embFile, "utf8"), beforeEmb, "校验失败不得改 embedding-config.json")

  const badModelRes = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: devPy, modelDir: path.join(root, "broken-model") } })
  assert.equal(badModelRes.httpCode, 400)
  assert.equal(fs.readFileSync(eng._configPath, "utf8"), beforeMain)

  await assert.rejects(() => eng.saveConfig({ pythonModelDir: path.join(root, "does-not-exist-model") }), (e) => {
    assert.ok(e.fields && e.fields.pythonModelDir)
    return true
  })
  assert.equal(fs.readFileSync(eng._configPath, "utf8"), beforeMain)

  const autoRes = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: "", modelDir: "" } })
  assert.equal(autoRes.httpCode, 200, JSON.stringify(autoRes.body).slice(0, 400))
  const afterAutoDisk = JSON.parse(fs.readFileSync(eng._configPath, "utf8"))
  assert.equal(afterAutoDisk.pythonBackendExecutable, "")
  assert.equal(afterAutoDisk.pythonModelDir, "")
})
await test("PPP-5 自动发现模型：embedding-config.json 指向死链时能自动发现标准用户位 models", async () => {
  const stdModels = path.join(home, "python-engine", "models")
  makeFakeModelDir(stdModels, "onnx")
  const embFile = path.join(home, "memory", "semantic", "embedding-config.json")
  fs.mkdirSync(path.dirname(embFile), { recursive: true })
  fs.writeFileSync(embFile, JSON.stringify({ provider: "bge-m3-onnx-int8-pre-v1", modelDir: "Z:/nonexistent/old-drive-path", onnxFile: "model_int8.onnx", dimension: 1024 }))
  const auto = resolveAutoModelLocationPre({ dshHome: home, pluginDir: path.join(root, "nonexistent-plugin") })
  assert.ok(auto.chosen, "应自动发现标准用户位 models 目录")
  assert.equal(auto.chosen.modelDir, normSlash(stdModels))
  const devPy = path.join(repoRootDir(), "python", "bench", ".venv", "Scripts", "python.exe")
  const probe = await bindPaths(new MemoryEngine({})).probePythonPathsInputPre({ pythonExe: devPy, modelDir: "" })
  assert.equal(probe.model.ok, true, "空模型输入应自动发现标准 models 目录: " + probe.model.reason)
  assert.equal(probe.model.modelDir, normSlash(stdModels))
})
await test("PPP-6 前端三面同步且 Hooks 在 if (!cfg) 早退之前", async () => {
  const client = fs.readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8").split(String.fromCharCode(13)).join("")
  const frozen = fs.readFileSync(new URL("../../skins/legacy/iter5-325.js.frozen", import.meta.url), "utf8").split(String.fromCharCode(13)).join("")
  const iLB = client.indexOf("ITER5-LEGACY-GENERATED:BEGIN"), iLE = client.indexOf("ITER5-LEGACY-GENERATED:END")
  const iVB = client.indexOf("    // ITER5-GENERATED:BEGIN"), iVE = client.indexOf("    // ITER5-GENERATED:END")
  const legacySlice = client.slice(iLB, iLE)
  const v4Slice = client.slice(iVB, iVE)
  const classicSlice = client.slice(iVE)
  for (const [name, text] of [["legacy", legacySlice], ["v4", v4Slice], ["classic", classicSlice], ["frozen-source", frozen]]) {
    assert.ok(text.includes("data-py-paths-card"), name + " 面缺少路径设置卡片")
    assert.ok(text.includes("pythonModelDir"), name + " 面缺少模型路径输入绑定")
  }
  for (const [name, text] of [["classic", classicSlice], ["frozen", frozen]]) {
    const iHook = text.indexOf("pyPathsStatePair = useState")
    const iEarly = text.indexOf("if (!cfg) return err")
    assert.ok(iHook > 0 && iEarly > iHook, name + " 的 pyPaths Hooks 必须在 if (!cfg) 早退之前")
  }
})
await test("PPP-7 模拟普通用户下载机（无 dev bench）：标准用户位 venv/models 优先，不误用开发 bench", async () => {
  const pureUserHome = path.join(root, "pure-user-home")
  fs.mkdirSync(path.join(pureUserHome, "python-engine", ".venv", process.platform === "win32" ? "Scripts" : "bin"), { recursive: true })
  const fakePluginDir = path.join(root, "installed-plugin-no-bench")
  fs.mkdirSync(path.join(fakePluginDir, "python"), { recursive: true })
  const userVenvPy = path.join(pureUserHome, "python-engine", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
  fs.writeFileSync(userVenvPy, "fake")
  const cands = buildPythonCandidatesPre({ configured: "", dshHome: pureUserHome, pluginDir: fakePluginDir, embeddingConfig: {} })
  assert.equal(cands[0].kind, "user-venv", "未手动指定解释器时首候选必须是用户目录 venv")
  assert.equal(cands[0].path, userVenvPy)
  assert.ok(cands.filter((c) => c.kind === "dev-venv").every((c) => !fs.existsSync(c.path)), "普通用户机上 dev bench 候选文件不存在")
  makeFakeModelDir(path.join(pureUserHome, "python-engine", "models"), "onnx")
  const autoM = resolveAutoModelLocationPre({ dshHome: pureUserHome, pluginDir: fakePluginDir })
  assert.ok(autoM.chosen && autoM.chosen.modelDir === normSlash(path.join(pureUserHome, "python-engine", "models")))
  assert.ok(!autoM.candidates.some((c) => c.kind === "dev-bench-models"), "普通用户插件目录无 bench，候选里不得出现 dev-bench-models")
})

await test("PPP-8 前端运行时挂载卡片：按钮点击触发正确请求、输入框回填与状态展示（classic 与 v4 皆可交互）", async () => {
  const src = fs.readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8")
  let cursor = 0, states = [], effects = [], exposed = null
  const React = {
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({ type, props: Object.assign({}, props || {}, { children }) }),
    cloneElement: (node, props) => ({ ...node, props: Object.assign({}, node.props || {}, props) }),
    useState(init) { const i = cursor++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; return [states[i], (v) => { states[i] = typeof v === "function" ? v(states[i]) : v }] },
    useRef(init) { return React.useState(() => ({ current: init }))[0] },
    useReducer(fn, init) { const [st, set] = React.useState(init); return [st, (a) => set(fn(st, a))] },
    useEffect(fn, deps) { const i = cursor++; const old = states[i]; if (!old || !deps || deps.some((d, n) => !Object.is(d, old[n]))) { states[i] = deps || []; effects.push(fn) } },
  }
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  const windowObj = { localStorage, addEventListener() {}, removeEventListener() {}, confirm: () => true, setTimeout, clearTimeout, __ModuleLoader__: { load(def) { exposed = def.factory((n) => { if (n === "react") return React; throw new Error("no module " + n) }) } } }
  const documentObj = { documentElement: { getAttribute: () => "", style: { setProperty() {} }, classList: { contains: () => false } }, querySelector: () => null, getElementById: () => null, addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {} }, body: { appendChild() {}, removeChild() {} } }
  const ctx = vm.createContext({ window: windowObj, document: documentObj, localStorage, console: { log() {}, warn() {}, info() {}, error() {} }, navigator: { language: "zh-CN" }, URL, URLSearchParams, requestAnimationFrame: (f) => f(), setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, AbortController })
  const patched = src.replace("    return module.exports", "    exports.__test = { SettingsPage: SettingsPage, Iter5Settings: Iter5Settings, transport: function (g, p) { apiGet = g; apiPost = p } }\n    return module.exports")
  vm.runInContext(patched, ctx)
  const api = exposed.__test
  const calls = []
  let remoteCfg = { locale: "zh", semanticEngineMode: "python", pythonBackendExecutable: "", pythonModelDir: "" }
  api.transport(
    async (url) => {
      if (String(url).endsWith("/config")) return { config: Object.assign({}, remoteCfg) }
      if (String(url).includes("/python-setup/status")) return { pythonPaths: { ok: true, interpreter: { resolved: "D:/venv/python.exe", isAuto: true }, workerScript: { resolved: "D:/pkg/python/worker_semantic_v1.py", exists: true }, model: { ok: true, effectiveModelDir: "D:/models/bge", effectiveOnnxFile: "onnx/model_int8.onnx" } } }
      return {}
    },
    async (url, body) => {
      calls.push({ url: String(url), body })
      if (String(url).endsWith("/python-setup/config")) {
        if (body.action === "probe-paths") return { ok: true, message: "probe-ok", python: { resolved: "D:/venv/python.exe" }, model: { modelDir: "D:/models/bge" } }
        if (body.action === "apply-paths") {
          remoteCfg = Object.assign({}, remoteCfg, { pythonBackendExecutable: body.pythonExe || "", pythonModelDir: body.modelDir || "" })
          return { ok: true, message: "applied-ok", config: Object.assign({}, remoteCfg), status: { ok: true, interpreter: { resolved: body.pythonExe || "D:/venv/python.exe", isAuto: !body.pythonExe }, workerScript: { resolved: "D:/pkg/python/worker_semantic_v1.py", exists: true }, model: { ok: true, effectiveModelDir: body.modelDir || "D:/models/bge", effectiveOnnxFile: "onnx/model_int8.onnx" } } }
        }
      }
      if (String(url).endsWith("/config")) { remoteCfg = Object.assign({}, remoteCfg, body); return { config: Object.assign({}, remoteCfg) } }
      return { ok: true }
    },
  )
  const render = (Comp) => { cursor = 0; const tree = Comp({}); const pend = effects; effects = []; pend.forEach((f) => f()); return tree }
  const settle = async (Comp) => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); return render(Comp) }
  const allNodes = (n, out = []) => { if (!n) return out; if (Array.isArray(n)) { n.forEach((x) => allNodes(x, out)); return out } if (typeof n !== "object") return out; out.push(n); if (n.props) allNodes(n.props.children, out); return out }
  const flat = (n) => { if (n == null) return ""; if (typeof n === "string" || typeof n === "number") return String(n); if (Array.isArray(n)) return n.map(flat).join(""); if (n.props) return flat(n.props.children); return "" }
  for (const Comp of [api.SettingsPage, api.Iter5Settings]) {
    states = []; effects = []; calls.length = 0
    await settle(Comp)
    let tree = render(Comp)
    let card = allNodes(tree).find((n) => n.props && n.props["data-py-paths-card"])
    assert.ok(card, "组件必须渲染出路径设置卡片")
    const inputs = allNodes(card).filter((n) => n.type === "input")
    assert.equal(inputs.length, 2, "卡片应有解释器与模型两个路径输入框")
    inputs[0].props.onChange({ target: { value: "E:/my py/.venv/Scripts/python.exe" } })
    inputs[1].props.onChange({ target: { value: "F:/my models/bge-m3/onnx/model_int8.onnx" } })
    tree = render(Comp)
    const btns = allNodes(tree).filter((n) => n.type === "button")
    const btnTest = btns.find((b) => flat(b).includes("测试输入路径"))
    assert.ok(btnTest, "存在测试输入路径按钮")
    btnTest.props.onClick()
    await settle(Comp)
    assert.ok(calls.some((c) => c.body.action === "probe-paths" && c.body.pythonExe === "E:/my py/.venv/Scripts/python.exe" && c.body.modelDir === "F:/my models/bge-m3/onnx/model_int8.onnx"), "测试按钮必须把输入框绝对路径发给 probe-paths")
    const btnSave = allNodes(render(Comp)).find((n) => n.type === "button" && flat(n).includes("校验并保存"))
    assert.ok(btnSave)
    btnSave.props.onClick()
    await settle(Comp)
    assert.ok(calls.some((c) => c.body.action === "apply-paths" && c.body.pythonExe === "E:/my py/.venv/Scripts/python.exe"), "保存按钮必须发 apply-paths")
    const btnReset = allNodes(render(Comp)).find((n) => n.type === "button" && flat(n).includes("恢复自动检测"))
    btnReset.props.onClick()
    await settle(Comp)
    assert.ok(calls.some((c) => c.body.action === "apply-paths" && c.body.pythonExe === "" && c.body.modelDir === ""), "恢复自动检测必须清空两个字段提交")
  }
})
await test("PPP-9 解释器手动输入支持直接粘贴 venv 文件夹路径（自动定位内部 python.exe）", async () => {
  const repoRoot = repoRootDir()
  const venvDir = path.join(repoRoot, "python", "bench", ".venv")
  if (!fs.existsSync(venvDir)) { console.log("SKIP PPP-9 (venv dir absent)"); return }
  const eng = bindPaths(new MemoryEngine({}))
  const devPy = path.join(venvDir, process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
  const m1 = makeFakeModelDir(path.join(root, "ppp9-model"), "onnx")
  const r = await eng.probePythonPathsInputPre({ pythonExe: venvDir, modelDir: m1.dir })
  assert.equal(r.python.ok, true, "直接输入 venv 文件夹应通过: " + r.python.reason)
  assert.equal(r.python.resolved, devPy)
  assert.equal(r.ok, true)
})
process.on("beforeExit", () => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (_) {}
  console.log("SUMMARY PASS=" + pass + " FAIL=" + fail)
  if (fail > 0) process.exitCode = 1
})
