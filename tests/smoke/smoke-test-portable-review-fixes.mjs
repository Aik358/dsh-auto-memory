#!/usr/bin/env node
/** smoke-test-portable-review-fixes: regression guards for subagent review fixes (2026-12-25). */
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { execFileSync } from "node:child_process"
import { loadPrivateEngine } from "../lib/load-private-engine.mjs"
import { modelWeightFingerprintShaPre } from "../../lib/python-runtime.js"
import { createRecallScheduler } from "../../lib/recall-scheduler.js"
import { createRecallVectorPools } from "../../lib/recall-vector-pools.js"
import { createPythonSidecarClientPre } from "../../lib/python-sidecar-client.js"

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log("PASS " + name) }
  catch (e) { fail++; console.error("FAIL " + name + " :: " + (e && e.message || e)); console.error(e && e.stack) }
}
const NL = String.fromCharCode(10);
const BS = String.fromCharCode(92);
const DQ = String.fromCharCode(34);
const normSlash = (s) => String(s).split(BS).join("/");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "dam-review-fixes-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
const prevEnv = { DSH_HOME: process.env.DSH_HOME, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
process.env.DSH_HOME = home;
process.env.USERPROFILE = path.join(root, "profile");
process.env.HOME = path.join(root, "profile");
fs.mkdirSync(process.env.USERPROFILE, { recursive: true });

function repoRootDir() {
  const p = decodeURIComponent(new URL("../../", import.meta.url).pathname);
  return p.length > 2 && p.charCodeAt(0) === 47 && p.charCodeAt(2) === 58 ? p.slice(1) : p;
}
function makeModelDir(dir, sizeBytes = 10485760 + 4096) {
  fs.mkdirSync(path.join(dir, "onnx"), { recursive: true });
  const abs = path.join(dir, "onnx", "model_int8.onnx");
  fs.writeFileSync(abs, "");
  fs.truncateSync(abs, sizeBytes);
  fs.writeFileSync(path.join(dir, "tokenizer.json"), "{}");
  fs.writeFileSync(path.join(dir, "config.json"), "{}");
  fs.writeFileSync(path.join(dir, "tokenizer_config.json"), "{}");
  return { dir, abs, rel: "onnx/model_int8.onnx" };
}

const { MemoryEngine, DEFAULT_CONFIG, createPythonPathsApiPre } = await loadPrivateEngine();
function makeEngine(cfgPath) {
  const eng = new MemoryEngine({});
  eng._configPath = cfgPath;
  eng.refresh = async () => {};
  eng.config = { ...DEFAULT_CONFIG };
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true }); fs.writeFileSync(cfgPath, JSON.stringify(eng.config, null, 2));
  createPythonPathsApiPre({
    engine: eng, resolveDshHome: () => home, pluginDir: () => path.join(root, "no-plugin-bench"),
    invalidateRuntime: () => {}, saveConfigFn: (patch) => eng.saveConfig(patch),
  });
  return eng;
}
const embCfgFile = path.join(home, "memory", "semantic", "embedding-config.json");
const devPy = path.join(repoRootDir(), "python", "bench", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");

await test("PRF-1 saveConfig dual-write rollback on main config write failure", async () => {
  const mA = makeModelDir(path.join(root, "mA"));
  const mB = makeModelDir(path.join(root, "mB"));
  const eng = makeEngine(path.join(root, "prf1", "cfg.json"));
  await eng.saveConfig({ pythonModelDir: mA.dir });
  const beforeEmb = fs.readFileSync(embCfgFile, "utf8");
  const beforeMain = fs.readFileSync(eng._configPath, "utf8");
  assert.equal(JSON.parse(beforeEmb).modelDir, normSlash(mA.dir));
  const blocker = path.join(root, "prf1-blocker-file");
  fs.writeFileSync(blocker, "regular file");
  const origCfgPath = eng._configPath;
  const origMemCfg = eng.config;
  try {
    eng._configPath = path.join(blocker, "child.json");
    await assert.rejects(() => eng.saveConfig({ pythonModelDir: mB.dir }), /Configuration save failed/);
  } finally { eng._configPath = origCfgPath; eng.config = origMemCfg; }
  assert.equal(fs.readFileSync(embCfgFile, "utf8"), beforeEmb, "embedding-config.json must roll back byte-for-byte");
  assert.equal(fs.readFileSync(origCfgPath, "utf8"), beforeMain, "main config unchanged");
});

await test("PRF-2 per-field independent apply-paths", async () => {
  assert.ok(fs.existsSync(devPy), "dev .venv python must exist");
  const eng = makeEngine(path.join(root, "prf2-cfg.json"));
  const mA = makeModelDir(path.join(root, "prf2-mA"));
  await eng.saveConfig({ pythonModelDir: mA.dir });
  const embBefore = fs.readFileSync(embCfgFile, "utf8");
  const r1 = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: devPy } });
  assert.equal(r1.httpCode, 200, JSON.stringify(r1.body).slice(0, 400));
  const disk1 = JSON.parse(fs.readFileSync(eng._configPath, "utf8"));
  assert.equal(disk1.pythonBackendExecutable, devPy);
  assert.equal(disk1.pythonModelDir, normSlash(mA.dir), "omitted modelDir must not be overwritten");
  assert.equal(fs.readFileSync(embCfgFile, "utf8"), embBefore, "omitted modelDir must not rewrite embedding-config.json");
  const mB = makeModelDir(path.join(root, "prf2-mB"));
  const r2 = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", modelDir: mB.dir } });
  assert.equal(r2.httpCode, 200, JSON.stringify(r2.body).slice(0, 400));
  const disk2 = JSON.parse(fs.readFileSync(eng._configPath, "utf8"));
  assert.equal(disk2.pythonBackendExecutable, devPy, "omitted pythonExe must not be cleared");
  assert.equal(disk2.pythonModelDir, normSlash(mB.dir));
  const r3 = await eng.handlePythonSetupConfigPre({ method: "POST", body: { action: "apply-paths", pythonExe: "" } });
  assert.equal(r3.httpCode, 200);
  assert.equal(JSON.parse(fs.readFileSync(eng._configPath, "utf8")).pythonBackendExecutable, "");
});

await test("PRF-3 model weight fingerprint in modelRevision and Python parity", async () => {
  const m1 = makeModelDir(path.join(root, "fp-m1"), 10485760 + 1024);
  const m2 = makeModelDir(path.join(root, "fp-m2"), 10485760 + 2048);
  const fp1 = modelWeightFingerprintShaPre(m1.dir, m1.rel);
  const fp2 = modelWeightFingerprintShaPre(m2.dir, m2.rel);
  assert.ok(fp1.startsWith("fp:") && fp1.length === 19, fp1);
  assert.equal(fp1, modelWeightFingerprintShaPre(m1.dir, m1.rel));
  assert.notEqual(fp1, fp2);
  const eng = makeEngine(path.join(root, "prf3-cfg.json"));
  await eng.saveConfig({ pythonModelDir: m1.dir });
  assert.equal(JSON.parse(fs.readFileSync(embCfgFile, "utf8")).modelRevision, fp1);
  await eng.saveConfig({ pythonModelDir: m2.dir });
  assert.equal(JSON.parse(fs.readFileSync(embCfgFile, "utf8")).modelRevision, fp2);
  const pyDir = path.join(repoRootDir(), "python");
  const helper = path.join(root, "check_fp.py");
  const pyLines = [
    "import sys, json",
    "sys.path.insert(0, sys.argv[1])",
    "import worker_semantic_v1 as w",
    "cfg = w._with_model_revision_fingerprint(" + JSON.stringify({ modelDir: "__M1__", onnxFile: "onnx/model_int8.onnx" }).replace("__M1__", "PLACEHOLDER") + ")",
  ];
  const dq = String.fromCharCode(34);
  const dictLit = "{" + dq + "modelDir" + dq + ": sys.argv[2], " + dq + "onnxFile" + dq + ": " + dq + "onnx/model_int8.onnx" + dq + "}";
  const pyBody = ["import sys, json", "sys.path.insert(0, sys.argv[1])", "import worker_semantic_v1 as w", "cfg = w._with_model_revision_fingerprint(" + dictLit + ")", "print(cfg.get(" + dq + "modelRevision" + dq + "))"].join(NL);
  fs.writeFileSync(helper, pyBody + NL, "utf8");
  const pyOut = execFileSync(devPy, ["-B", helper, pyDir, m1.dir], { encoding: "utf8", env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8" }) }).trim();
  assert.equal(pyOut, fp1, "Python fp must equal JS fp: " + pyOut + " vs " + fp1);
});

await test("PRF-4 card save preserves unsaved drafts of other settings fields (classic and v4)", async () => {
  const src = fs.readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8");
  let cursor = 0, states = [], effects = [], exposed = null;
  const React = {
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({ type, props: Object.assign({}, props || {}, { children }) }),
    cloneElement: (node, props) => ({ ...node, props: Object.assign({}, node.props || {}, props) }),
    useState(init) { const i = cursor++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; return [states[i], (v) => { states[i] = typeof v === "function" ? v(states[i]) : v }] },
    useRef(init) { return React.useState(() => ({ current: init }))[0] },
    useReducer(fn, init) { const [st, set] = React.useState(init); return [st, (a) => set(fn(st, a))] },
    useEffect(fn, deps) { const i = cursor++; const old = states[i]; if (!old || !deps || deps.some((d, n) => !Object.is(d, old[n]))) { states[i] = deps || []; effects.push(fn) } },
  };
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const windowObj = { localStorage, addEventListener() {}, removeEventListener() {}, confirm: () => true, setTimeout, clearTimeout, __ModuleLoader__: { load(def) { exposed = def.factory((n) => { if (n === "react") return React; throw new Error("no module " + n) }) } } };
  const documentObj = { documentElement: { getAttribute: () => "", style: { setProperty() {} }, classList: { contains: () => false } }, querySelector: () => null, getElementById: () => null, addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {} }, body: { appendChild() {}, removeChild() {} } };
  const ctx = vm.createContext({ window: windowObj, document: documentObj, localStorage, console: { log() {}, warn() {}, info() {}, error() {} }, navigator: { language: "zh-CN" }, URL, URLSearchParams, requestAnimationFrame: (f) => f(), setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, AbortController });
  const expCode = "    exports.__test = { SettingsPage: SettingsPage, Iter5Settings: Iter5Settings, transport: function (g, p) { apiGet = g; apiPost = p } }" + NL + "    return module.exports";
  const patched = src.replace("    return module.exports", expCode);
  vm.runInContext(patched, ctx);
  const api = exposed.__test;
  const remoteCfg = { locale: "zh", memoryRoot: "D:/original-memory-root", userMemoryDir: "D:/original-user-dir", pythonBackendExecutable: "D:/old/python.exe", pythonModelDir: "", pythonModelOnnxFile: "" };
  api.transport(
    async (url) => {
      if (String(url).endsWith("/config")) return { config: Object.assign({}, remoteCfg) };
      if (String(url).includes("/python-setup/status")) return { pythonPaths: { ok: true, interpreter: { resolved: "D:/old/python.exe", isAuto: false }, workerScript: { resolved: "D:/pkg/python/worker_semantic_v1.py", exists: true }, model: { ok: true, effectiveModelDir: "D:/models/bge", effectiveOnnxFile: "onnx/model_int8.onnx" } } };
      return { waterLevel: null };
    },
    async (url, body) => {
      if (String(url).endsWith("/python-setup/config") && body.action === "apply-paths") {
        const savedRemote = Object.assign({}, remoteCfg, { pythonBackendExecutable: body.pythonExe || "", pythonModelDir: body.modelDir || "", pythonModelOnnxFile: body.modelDir ? "onnx/model_int8.onnx" : "" });
        return { ok: true, message: "applied", config: savedRemote, status: { ok: true, interpreter: { resolved: body.pythonExe || "D:/old/python.exe", isAuto: !body.pythonExe }, workerScript: { resolved: "D:/pkg/python/worker_semantic_v1.py", exists: true }, model: { ok: true, effectiveModelDir: body.modelDir || "D:/models/bge", effectiveOnnxFile: "onnx/model_int8.onnx" } } };
      }
      return { ok: true };
    },
  );
  const render = (Comp) => { cursor = 0; const tree = Comp({}); const pend = effects; effects = []; pend.forEach((f) => f()); return tree };
  const settle = async (Comp) => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); return render(Comp) };
  const allNodes = (n, out = []) => { if (!n) return out; if (Array.isArray(n)) { n.forEach((x) => allNodes(x, out)); return out } if (typeof n !== "object") return out; out.push(n); if (n.props) allNodes(n.props.children, out); return out };
  const flat = (n) => { if (n == null) return ""; if (typeof n === "string" || typeof n === "number") return String(n); if (Array.isArray(n)) return n.map(flat).join(""); if (n.props) return flat(n.props.children); return "" };
  for (const pair of [["SettingsPage(classic)", api.SettingsPage], ["Iter5Settings(v4)", api.Iter5Settings]]) {
    const name = pair[0], Comp = pair[1];
    states = []; effects = [];
    await settle(Comp);
    let tree = render(Comp);
    const memInput = allNodes(tree).find((n) => n.type === "input" && n.props && n.props.value === "D:/original-memory-root" && typeof n.props.onChange === "function");
    assert.ok(memInput, name + " memoryRoot input should render");
    const draftRoot = "D:/draft-unsaved-root-" + name.length;
    memInput.props.onChange({ target: { value: draftRoot } });
    tree = render(Comp);
    assert.ok(allNodes(tree).some((n) => n.type === "input" && n.props && n.props.value === draftRoot), name + " draft shown after edit");
    const card = allNodes(tree).find((n) => n.props && n.props["data-py-paths-card"]);
    const pyInputs = allNodes(card).filter((n) => n.type === "input");
    pyInputs[0].props.onChange({ target: { value: "E:/brand-new/.venv/Scripts/python.exe" } });
    tree = render(Comp);
    const btnSave = allNodes(tree).find((n) => n.type === "button" && flat(n).indexOf("校验并保存") >= 0);
    btnSave.props.onClick();
    tree = await settle(Comp);
    assert.ok(allNodes(tree).some((n) => n.type === "input" && n.props && n.props.value === draftRoot), name + " unsaved draft of memoryRoot must survive card save");
    const card2 = allNodes(tree).find((n) => n.props && n.props["data-py-paths-card"]);
    const pyInputs2 = allNodes(card2).filter((n) => n.type === "input");
    assert.equal(pyInputs2[0].props.value, "E:/brand-new/.venv/Scripts/python.exe", name + " card input updated to saved value");
  }
});

await test("PRF-5 background scheduler re-enqueues failed items and retries automatically (C2 and C3)", async () => {
  const rootDir = path.join(root, "sched-retry");
  const pools = createRecallVectorPools({ cacheDir: rootDir, embedderIds: { c2: "c2-test-id", c3: "c3-test-id" } });
  const calls = { c2: 0, c3: 0 };
  const makeVec = (dim) => { const v = new Float32Array(dim); v[0] = 1; return v };
  const embedder = {
    embedPassages: async (poolName, inputs) => {
      calls[poolName]++;
      if (calls[poolName] === 1) return { ok: false, code: "transient", reason: "temporarily busy" };
      return { ok: true, results: inputs.map((it) => ({ chunkId: it.chunkId, itemId: it.itemId, vector: makeVec(poolName === "c2" ? 384 : 1024) })) };
    },
  };
  const sched = createRecallScheduler({ pools, embedder, budgetConfig: { backoffMsList: [80, 120, 160] } });
  try {
    const itemC3 = { itemId: "item-c3-retry-1", sourceId: "src1", contentHash: "hash-c3-1", text: "important c3 memory content for retry verification" };
    const itemC2 = { itemId: "item-c2-retry-1", sourceId: "src2", contentHash: "hash-c2-1", text: "important c2 memory content for retry verification" };
    sched.enqueueBackground("c3", [itemC3]);
    sched.enqueueBackground("c2", [itemC2]);
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      if (calls.c3 >= 2 && calls.c2 >= 2 && sched.status().queueSizes.c3 === 0 && sched.status().queueSizes.c2 === 0) {
        await new Promise((r) => setTimeout(r, 80));
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(calls.c3 >= 2, "C3 must auto-retry after failure, calls=" + calls.c3);
    assert.ok(calls.c2 >= 2, "C2 must auto-retry after failure, calls=" + calls.c2);
    const fg3 = await sched.ensureForeground("c3", [itemC3]);
    assert.equal(fg3.embedded, 0, "C3 already fresh after retry: " + JSON.stringify(fg3));
    assert.ok(fg3.skippedFresh >= 1, "C3 vector must be in pool: " + JSON.stringify(fg3));
    const fg2 = await sched.ensureForeground("c2", [itemC2]);
    assert.equal(fg2.embedded, 0, "C2 already fresh after retry: " + JSON.stringify(fg2));
    assert.ok(fg2.skippedFresh >= 1);
  } finally { sched.dispose(); }
});

await test("PRF-6 watchdog grace during business frames vs reaping on bad-JSON worker", async () => {
  const dir = path.join(root, "wd-liveness");
  fs.mkdirSync(dir, { recursive: true });
  const dq = String.fromCharCode(34);
  const mkClean = (mode) => [
    "let n = 0, ready = false;",
    "process.stdin.setEncoding(" + dq + "utf8" + dq + ");",
    "let b = " + dq + dq + ";",
    "const emit = (pv, rid, ep, type, payload, fid) => process.stdout.write(JSON.stringify({ protocolVersion: pv, frameId: fid, requestId: rid, workerEpoch: ep, type, payload, sentAt: Date.now() }) + String.fromCharCode(10));",
    "process.stdin.on(" + dq + "data" + dq + ", (c) => {",
      "b += c; let i;",
      "while ((i = b.indexOf(String.fromCharCode(10))) >= 0) {",
        "const l = b.slice(0, i); b = b.slice(i + 1); if (!l) continue;",
        "const f = JSON.parse(l); if (f.type !== " + dq + "health" + dq + ") continue;",
        "n++;",
        "if (!ready) { ready = true; emit(f.protocolVersion, f.requestId, f.workerEpoch, " + dq + "health_result" + dq + ", { ok: true }, " + dq + "h" + dq + " + f.requestId); continue; }",
        "if (" + (mode === "garbage" ? "true" : "false") + ") { process.stdout.write(" + dq + "not-json-at-all" + BS + "n" + dq + "); continue; }",
        "emit(f.protocolVersion, f.requestId, f.workerEpoch, " + dq + "index_ack" + dq + ", { phase: " + dq + "busy" + dq + ", n }, " + dq + "b" + dq + " + n + f.requestId);",
      "}",
    "});",
  ].join(NL);
  const busyPath = path.join(dir, "busy.mjs");
  fs.writeFileSync(busyPath, mkClean("busy"), "utf8");
  const cBusy = createPythonSidecarClientPre({ command: process.execPath, scriptPath: () => busyPath, requestTimeoutMs: 60, watchdogStallThreshold: 3, breakerFailureThreshold: 50, livenessWindowMs: 15000 });
  try {
    const h0 = await cBusy.request("health", {}, { timeoutMs: 2000 });
    assert.equal(h0.ok, true);
    for (let i = 0; i < 8; i++) { const r = await cBusy.request("health", {}, { timeoutMs: 80 }); assert.equal(r.code, "timeout"); }
    assert.equal(cBusy.debugView().watchdog.kills, 0, "worker emitting fresh business frames during health timeout streak must NOT be killed");
    assert.equal(cBusy.isStarted(), true);
  } finally { await cBusy.dispose("test-end"); }

  const garbagePath = path.join(dir, "garbage.mjs");
  fs.writeFileSync(garbagePath, mkClean("garbage"), "utf8");
  const cGar = createPythonSidecarClientPre({ command: process.execPath, scriptPath: () => garbagePath, requestTimeoutMs: 60, watchdogStallThreshold: 3, breakerFailureThreshold: 50 });
  try {
    const h0 = await cGar.request("health", {}, { timeoutMs: 2000 });
    assert.equal(h0.ok, true);
    for (let i = 0; i < 3; i++) await cGar.request("health", {}, { timeoutMs: 80 });
    assert.equal(cGar.debugView().watchdog.kills, 1, "bad-JSON frames must not refresh liveness; 3 timeouts must kill");
  } finally { await cGar.dispose("test-end"); }
});

await test("PRF-7 session-transcript defaultSessionsRoot trims DSH_HOME and falls back on whitespace", async () => {
  const stSrc = fs.readFileSync(new URL("../../lib/session-transcript.js", import.meta.url), "utf8");
  const fnStart = stSrc.indexOf("function defaultSessionsRoot() {");
  assert.ok(fnStart >= 0);
  const fnEnd = stSrc.indexOf(NL + "}", fnStart) + 2;
  const sliceCode = stSrc.slice(fnStart, fnEnd);
  const runWith = (val) => vm.runInNewContext(sliceCode + NL + "defaultSessionsRoot()", { process: { env: val === undefined ? {} : { DSH_HOME: val } }, path, os });
  assert.equal(runWith("   "), path.join(os.homedir(), ".dsh", "sessions"));
  assert.equal(runWith("  " + path.join(root, "custom dsh home") + "  "), path.join(root, "custom dsh home", "sessions"));
  assert.equal(runWith(undefined), path.join(os.homedir(), ".dsh", "sessions"));
});

process.on("beforeExit", () => {
  for (const k of Object.keys(prevEnv)) { const v = prevEnv[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (_) {}
  console.log("SUMMARY PASS=" + pass + " FAIL=" + fail);
  if (fail > 0) process.exitCode = 1;
});

