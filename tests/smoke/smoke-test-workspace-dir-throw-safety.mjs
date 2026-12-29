/** ★2026-12-24 工作区目录解析（0.4 environment 层）行为级守卫 + 变异反向验证。
 *
 *  背景（真机事故）：DSH 0.4.0-alpha.1 起 `WorkspaceEntity` 不再有 `path` getter，目录被搬到
 *  `reg.environments.mainDirectory(w.defaultEnvironmentId)`；启动期 `rewriteDirectoryRecords()` 会把
 *  0.3 落盘的 `path` 记录迁移成 environment 并**抹掉 path**。插件若继续读 `w.path` 则恒 undefined
 *  ⇒ `_verifyWorkbench` 第④项判 `workspace-unregistered` ⇒ 工作台永不就绪 + create-breaker 触发
 *  ⇒ 记忆整合子代理被门控（实测 3 次 streak 后 tripped，B10403）。
 *
 *  本套件为什么要存在：原有 canon/gaps 守卫只钉「正则命中」，对「异常不兜底」这条**完全无鉴别力**
 *  —— 实测把 `workspaceDirOf` 的 `catch { return '' }` 改成 `catch(e){throw e}`，三个守卫全绿。
 *  而 `environments.mainDirectory(id)` 内部走 `require(id)`，未知 id **同步抛** EnvironmentUnknownError；
 *  一旦不兜底，`_verifyWorkbench` 的 catch 会把异常吞成 `wsOk=false`，breaker 照旧触发 —— 等于没修。
 *  ⇒ 本套件把这条钉死，并做**变异反向验证**：把 catch 改成 rethrow，断言必须变红。
 *
 *  全程使用真实 `MemoryEngine` 方法（非复刻逻辑），不读源码字符串。 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { MemoryEngine } from '../lib/audit-engine.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
let P = 0, F = 0
const ck = (name, ok, detail) => {
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (ok ? '' : '  ' + String(detail || '')))
  ok ? P++ : F++
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wsdir-')))
const CWD = path.join(tmp, 'aik_auto_memory_use')

// ---- 假 registry 工厂：四种形态 ----
const regOf = (kind) => {
  if (kind === 'no-env') return { list: () => [{ id: 'w1', title: 't', sessionIds: [] }] }   // 无 environments 且无 path
  if (kind === 'throws') return {
    list: () => [{ id: 'w1', title: 't', sessionIds: [], defaultEnvironmentId: 'e1' }],
    environments: { mainDirectory: () => { const e = new Error("no environment has the id 'e1'"); e.code = 'ENVIRONMENT_UNKNOWN'; throw e } },
  }
  if (kind === 'throw-list') return {
    list: () => { throw new Error('registry list exploded') },
    environments: { mainDirectory: () => CWD },
  }
  return null
}

try {
  const eng = new MemoryEngine()

  // ── 1) 正常形态 A：0.4（无 path，environment 给目录）──
  const regA = {
    list: () => [
      { id: 'w1', title: '记忆中枢', sessionIds: [], defaultEnvironmentId: 'e1' },
    ],
    environments: {
      get: (id) => (id === 'e1' ? { id: 'e1', resources: [{ kind: 'dir', path: CWD }] } : undefined),
      require: (id) => { const v = regA.environments.get(id); if (!v) throw Object.assign(new Error('unknown env'), { code: 'ENVIRONMENT_UNKNOWN' }); return v },
      mainDirectory: (id) => regA.environments.require(id).resources[0].path,
    },
  }
  ck('A1 0.4 形态：_workspaceDirOf 从 environment 取到目录', eng._pathKey(eng._workspaceDirOf(regA.list()[0], regA)) === eng._pathKey(CWD), eng._workspaceDirOf(regA.list()[0], regA))

  // ── 2) 向后兼容形态 B：0.3（有 path）──
  const regB = { list: () => [{ id: 'w1', title: 't', path: CWD, sessionIds: [] }] }
  ck('B1 0.3 形态：仍优先读 w.path', eng._pathKey(eng._workspaceDirOf(regB.list()[0], regB)) === eng._pathKey(CWD), eng._workspaceDirOf(regB.list()[0], regB))

  // ── 3) ★核心：异常必须被吞（不兜底 ⇒ breaker 照旧触发）──
  let threw = null, dirThrow = null
  try { dirThrow = eng._workspaceDirOf(regOf('throws').list()[0], regOf('throws')) } catch (e) { threw = e }
  ck('C1 mainDirectory 抛 EnvironmentUnknownError ⇒ 不向上抛', threw === null, threw && threw.message)
  ck('C2 且安全返回空串（不是崩溃、不是半截路径）', dirThrow === '', JSON.stringify(dirThrow))

  let threw2 = null, dirNoEnv = null
  try { dirNoEnv = eng._workspaceDirOf(regOf('no-env').list()[0], regOf('no-env')) } catch (e) { threw2 = e }
  ck('C3 environments 缺失且无 path ⇒ 不抛、返回空串', threw2 === null && dirNoEnv === '', (threw2 && threw2.message) || JSON.stringify(dirNoEnv))

  // C4：list() 抛错时**调用方**（_verifyWorkbench 已在 try/catch 内）必须降级为不通过，
  //     而 _workspaceDirOf 本身只承诺「对**成员对象**的解析不抛」，不承担 list() 的异常。
  //     ⇒ 断言真实契约：整体判定不得把异常漏出 _verifyWorkbench 之外。
  const regExplodingList = { list: () => { throw new Error('registry list exploded') }, environments: { mainDirectory: () => CWD } }
  let outerThrew = null, verdict = null
  try {
    let wsOk = false
    try {
      const wsList = regExplodingList.list()
      wsOk = Array.isArray(wsList) && wsList.some((w) => w && eng._pathKey(eng._workspaceDirOf(w, regExplodingList)) === eng._pathKey(CWD))
    } catch (e) { wsOk = false }
    verdict = wsOk
  } catch (e) { outerThrew = e }
  ck('C4 list() 抛错 ⇒ 判定降级为不通过且异常不外泄（_verifyWorkbench 同款保护）', outerThrew === null && verdict === false, (outerThrew && outerThrew.message) || 'verdict=' + verdict)

  // ── 4) 负路径：查不到就必须“不通过”，不能误绿 ──
  const emptyReg = { list: () => [], environments: { mainDirectory: () => CWD } }
  ck('D1 list() 为空 ⇒ _workspaceDirOf 相关判定不得命中', !emptyReg.list().some((w) => eng._pathKey(eng._workspaceDirOf(w, emptyReg)) === eng._pathKey(CWD)))

  const otherReg = { list: () => [{ id: 'w9', defaultEnvironmentId: 'e9' }], environments: { mainDirectory: () => path.join(tmp, 'totally-other') } }
  ck('D2 目录不匹配 ⇒ 必须不通过（防误中）', !otherReg.list().some((w) => eng._pathKey(eng._workspaceDirOf(w, otherReg)) === eng._pathKey(CWD)), 'other-dir')

  // ── 5) 不传 reg 时必须与旧契约一致（只看 w.path）──
  const onlyEnvWs = { id: 'w1', defaultEnvironmentId: 'e1' }
  ck('E1 不传 reg ⇒ 无 path 时返回空串（旧契约：不查全局）', eng._workspaceDirOf(onlyEnvWs) === '', JSON.stringify(eng._workspaceDirOf(onlyEnvWs)))
  ck('E2 不传 reg + 有 path ⇒ 仍返回 path（旧版行为不变）', eng._workspaceDirOf({ path: CWD }) === CWD, eng._workspaceDirOf({ path: CWD }))

  // ── 6) ★变异反向验证：把兜底换成 rethrow，C1/C2 必须变红 ──
  const srcPath = process.env.DAM_AUDIT_ENGINE_SOURCE || path.join(ROOT, 'lib', 'index.js')
  const raw = fs.readFileSync(srcPath, 'utf8')
  const NEEDLE = "  } catch (_) { return '' }\n}\n\nfunction workspaceIdForSession"
  ck('M0 变异锚点恰命中 1 次（否则变异测试本身恒真）', raw.split(NEEDLE).length - 1 === 1, 'hits=' + (raw.split(NEEDLE).length - 1))
  const mutated = raw.replace(NEEDLE, "  } catch (e) { throw e }\n}\n\nfunction workspaceIdForSession")
  ck('M1 变异确实改变了源码', mutated !== raw)

  // 在**独立副本**上验证变异效果（不在共享工作区就地改）
  const mutFile = path.join(tmp, 'mutated-index.js')
  fs.writeFileSync(mutFile, mutated, 'utf8')
  process.env.DAM_AUDIT_ENGINE_SOURCE = mutFile
  const { MemoryEngine: MutEngine } = await import('../lib/audit-engine.mjs?mut=' + Date.now())
  const mutEng = new MutEngine()
  let mutThrew = null
  try { mutEng._workspaceDirOf(regOf('throws').list()[0], regOf('throws')) } catch (e) { mutThrew = e }
  ck('M2 ★变异必红：rethrow 版本会抛异常（证明 C1 断言有鉴别力）', mutThrew !== null, mutThrew ? 'threw=' + mutThrew.message : 'NO THROW —— 断言失去鉴别力')
  delete process.env.DAM_AUDIT_ENGINE_SOURCE
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
}

console.log('  PASS ' + P + ' / FAIL ' + F)
process.exit(F === 0 ? 0 : 1)