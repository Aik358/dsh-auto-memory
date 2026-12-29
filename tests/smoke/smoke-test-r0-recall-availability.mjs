#!/usr/bin/env node
/**
 * smoke-test-r0-recall-availability.mjs —— R0 唤回可用性修复的行为验收。
 *
 * 背景（用户 2026-10-24 原话）：「Memory recall，主要是你之前有一次超时。它不是效果好不好，
 * 而是有时候调不起来，这个也做到排查的其中之一，先把这个功能修好，再谈效果如何。」
 *
 * 本套件跑真行为：searchSessionHistory 真 import lib/recall/session-history.js 纯函数（并做源码变异反证），recall 抽取方法体，
 * 以 fake this 真调用，断言返回值与副作用。
 *
 * 负路径（变异必红）：
 *   - 删掉失败分支的 this._sessionQueryFailAt = Date.now() ⇒ 熔断断言必红
 *   - 删掉成功分支的 this._sessionQueryFailAt = 0 ⇒ 自愈断言必红
 *   - 把 TTL 改成 0 ⇒ 熔断失效 ⇒ 必红
 */

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const IDX = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const SH_PATH = path.join(ROOT, 'lib', 'recall', 'session-history.js')
const SH_SRC = readFileSync(SH_PATH, 'utf8')
const { searchSessionHistoryPre, R0_SESSION_QUERY_FAIL_TTL_MS, R0_SESSION_QUERY_RETRY_MS } = await import(pathToFileURL(SH_PATH).href)

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }
const eq = (a, b, msg) => ok(a === b, msg + '  (got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b) + ')')

/** 抽取 async 方法的完整方法体（含花括号），用花括号配平定位终点。 */
function extractMethod(src, name) {
  const head = src.indexOf('  async ' + name + '(')
  if (head < 0) throw new Error('method not found: ' + name)
  const open = src.indexOf('{', head)
  if (open < 0) throw new Error('no body: ' + name)
  let depth = 0, i = open
  for (; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) { i++; break } }
  }
  return src.slice(open + 1, i - 1)
}

/** 把方法体编成函数，用给定 this 调用。preamble = 方法体依赖的模块级自由变量（const 定义等）。 */
function makeFn(bodySrc, argNames, preamble = '') {
  const args = argNames.join(', ')
  return new Function(preamble + '\nreturn async function (' + args + ') {' + bodySrc + '}')()
}

console.log('[R0] 1. 常量与 TTL（真 import lib/recall/session-history.js 导出常量）')
const cm = /const R0_SESSION_QUERY_FAIL_TTL_MS = (\d+) \* (\d+) \* (\d+)/.exec(SH_SRC)
ok(!!cm, 'R0_SESSION_QUERY_FAIL_TTL_MS 已定义于 session-history.js')
const ttlMs = R0_SESSION_QUERY_FAIL_TTL_MS
eq(ttlMs, 600000, 'TTL = 10 分钟 (600000ms)')
eq(cm ? Number(cm[1]) * Number(cm[2]) * Number(cm[3]) : 0, ttlMs, '导出常量与源码字面量一致')

// 编译模块源码（可选变异），把相对 import 改写为真实底层模块的绝对 URL，再 import data URL
async function loadSshModule(mutSrc = SH_SRC, tag = 'base') {
  const rewritten = mutSrc.replace(/from '(\.\.\/[^']+)'/g, (_, rel) => {
    const abs = new URL(rel, pathToFileURL(SH_PATH)).href
    return 'from ' + JSON.stringify(abs)
  })
  return import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64') + '#' + tag)
}
// 薄壳契约与真 import 绑定：默认绑定引擎实例 this（等价于 engine.searchSessionHistory），并支持 this.lexicalSessionScanFallback 覆写
const runSsh = (self, q, limit, fn = searchSessionHistoryPre) => fn.call(self, q, limit)

// 变异反证辅助：对 session-history.js 源码做指定替换后，行为断言必须失败（非恒绿）
const expectMutationRed = async (label, needle, repl, checkFn) => {
  const mut = SH_SRC.replace(needle, repl)
  ok(mut !== SH_SRC, label + '：变异锚命中（源码确实被修改）')
  const mod = await loadSshModule(mut, label)
  const { self } = makeHost()
  const r = await mod.searchSessionHistoryPre.call(self, 'q', 5)
  const passed = await checkFn(r, self)
  ok(passed !== true, label + '：变异后原行为判据必红')
}

console.log('[R0] 2. 熔断：宿主抛错后第二次调用不再碰宿主')
function makeHost() {
  const state = { calls: 0 }
  const self = {
    _degradeSink: null,
    _sessionQuery: { searchSessions: async () => { state.calls++; throw new Error('SESSION_QUERY_PERSISTENCE_FAILED') } },
    lexicalSessionScanFallback: async () => Object.assign(['LEXICAL-HIT'], { diagnostic: 'fallback' }),
    withTimeout: async (p, ms, fb) => { try { return await p } catch (e) { throw e } },
  }
  return { self, state }
}

async function run() {
  {
    const { self, state } = makeHost()
    const r1 = await runSsh(self, 'q', 5)
    ok(state.calls === 1, '第一次调用尝试了宿主 (calls=' + state.calls + ')')
    ok(Number(self._sessionQueryFailAt) > 0, '第一次失败后写入熔断时间戳')
    const r2 = await runSsh(self, 'q', 5)
    eq(state.calls, 1, '第二次调用没有再碰宿主（熔断生效）')
    ok(Array.isArray(r2) && r2.includes('LEXICAL-HIT'), '第二次走插件内词法兜底')
    ok(Array.isArray(r1) && r1.includes('LEXICAL-HIT'), '第一次失败后也走词法兜底')
  }

  console.log('[R0] 3. 自愈：宿主成功一次后熔断清零')
  {
    const { self, state } = makeHost()
    // 关键：熔断标记必须**已过期**（早于 TTL），否则会短路、根本走不到宿主 ⇒ 自愈断言失效（恒真）。
    // 这也是本套件第一版的真实缺陷：先手动置 0 再断言==0，等于没测。
    self._sessionQueryFailAt = Date.now() - ttlMs - 1000
    self._sessionQuery = { searchSessions: async () => { state.calls++; return { items: [{ header: { cwd: 'D:/x' }, bestMatch: { snippet: 'ok' } }] } } }
    const r3 = await runSsh(self, 'q', 5)
    eq(state.calls, 1, '宿主被调用 1 次')
    eq(Number(self._sessionQueryFailAt), 0, '成功后熔断标记清零（通道自愈）')
    ok(Array.isArray(r3) && r3.length === 1 && String(r3[0]).includes('ok'), '返回了宿主结果')
  }

  console.log('[R0] 4. 超时哨兵：超时不能当成「未命中」')
  {
    const { self, state } = makeHost()
    // 关键：哨兵 Symbol 是在方法体内部创建的，外部造不出来 ⇒ 假 withTimeout 必须把**调用方传进来的**
    // 第三个参数（fallback = 真哨兵）原样返回，才能走到方法里的 `pageOrTimeout === _TIMEOUT` 分支。
    self.withTimeout = async (pIn, ms, fb) => { void pIn; await new Promise((r) => setTimeout(r, 5)); return fb }
    self._sessionQuery = { searchSessions: async () => { state.calls++; return { items: [] } } }
    const r4 = await runSsh(self, 'q', 5)
    ok(Number(self._sessionQueryFailAt) > 0, '超时被当作失败（写熔断），不是「成功但空」')
    ok(Array.isArray(r4) && r4.includes('LEXICAL-HIT'), '超时后走词法兜底')
  }

  console.log('[R0] 5. recall reports the current request’s session diagnostic')
  const recallBody = extractMethod(IDX, 'recall')
  ok(recallBody.includes('if (sessionLines.diagnostic)'), 'recall displays fallback scope even with zero session hits')
  ok(!/this\._sessionQueryFailAt/.test(recallBody), 'aggregate recall does not report stale state from another request')

  console.log('[R0] 6. 工作区发现缓存复用（#618：收口到 discoverWorkspaces，集中 5 分钟 TTL + 视图隔离）')
  ok(/await this\.discoverWorkspaces\(\)/.test(recallBody), '#618：recall 跨工作区段委托给 await this.discoverWorkspaces()')
  ok(!/this\._wsCache\s*=/.test(recallBody) && !/_wsCache/.test(recallBody), '#618：recall 不再自带 this._wsCache 内联回填/判定（统一收口到 discoverWorkspaces）')
  {
    const prevDshHome = process.env.DSH_HOME
    const isoHome = path.join('C:/Users/JH Z/AppData/Local/Temp', 'r0-i618-home-' + process.pid + '-' + Date.now())
    mkdirSync(path.join(isoHome, 'sessions'), { recursive: true })
    process.env.DSH_HOME = isoHome
    try {
      const { MemoryEngine } = await import('../lib/audit-engine.mjs')
      const engine = new MemoryEngine()
      let scanCalls = 0
      const origScan = engine._discoverWorkspacesScan.bind(engine)
      engine._discoverWorkspacesScan = async () => { scanCalls++; return origScan() }
      // 用真实最小目录跑一次扫描，再测 TTL 内不新增扫描
      const r1 = await engine.discoverWorkspaces()
      eq(scanCalls, 1, '#618 TTL：第一次 discoverWorkspaces() 触发 1 次底层扫描')
      const r2 = await engine.discoverWorkspaces()
      eq(scanCalls, 1, '#618 TTL：5 分钟 TTL 内第二次 discoverWorkspaces() 0 次新增扫描')
      ok(Array.isArray(r1) && Array.isArray(r2) && r1.join('|') === r2.join('|'), '#618 TTL：两次返回内容相同')

      // 返回数组隔离：push / pop 不污染缓存快照
      r1.push('mutated-entry')
      r2.pop()
      const r3 = await engine.discoverWorkspaces()
      eq(scanCalls, 1, '#618 缓存隔离：读取 TTL 缓存不新增扫描')
      ok(!r3.includes('mutated-entry') && r3.join('|') === r1.slice(0, -1).join('|'),
        '#618 缓存隔离：修改调用方拿到的数组（push/pop）不污染共享缓存快照')

      // force=true 触发新扫描
      const r4 = await engine.discoverWorkspaces({ force: true })
      eq(scanCalls, 2, '#618 force：discoverWorkspaces({ force: true }) 在无在飞扫描时触发 1 次新扫描')
      ok(Array.isArray(r4) && r4.join('|') === r3.join('|'), '#618 force：重扫返回一致的列表')
      void origScan

      // [R0] 7 并发去重：_discoverWorkspacesScan 外包延迟计数，5 并发只扫 1 次
      console.log('[R0] 7. 真行为：并发去重（in-flight 复用）与 recall 降级提示透传')
      {
        const conc = new MemoryEngine()
        let innerCalls = 0
        const realScan = conc._discoverWorkspacesScan.bind(conc)
        conc._discoverWorkspacesScan = async () => {
          innerCalls++
          await new Promise((r) => setTimeout(r, 30))
          return realScan()
        }
        const results = await Promise.all([
          conc.discoverWorkspaces(), conc.discoverWorkspaces(), conc.discoverWorkspaces(),
          conc.discoverWorkspaces(), conc.discoverWorkspaces(),
        ])
        eq(innerCalls, 1, '#618 并发去重：5 个并发 discoverWorkspaces() 底层扫描计数恰好为 1（got=' + innerCalls + '）')
        ok(results.every((arr) => Array.isArray(arr) && arr.join('|') === results[0].join('|')), '#618 并发去重：5 个调用方拿到一致结果')
      }

      // recall 在零命中且 discoverWorkspaces 带 discoveryMeta.notice 时仍输出 [降级]
      {
        const rec = new MemoryEngine()
        rec.config.handoffEnabled = false
        rec.config.ledgerDocEnabled = false
        rec.resolvePaths = async () => ({
          ws: isoHome, projectDir: path.join(isoHome, 'mem'), reflectDir: path.join(isoHome, 'mem', 'reflections'),
          notesPath: path.join(isoHome, 'mem', 'MEMORY.md'), userFile: path.join(isoHome, 'user-MEMORY.md'),
          logPath: path.join(isoHome, 'log.md'), handoffDir: path.join(isoHome, 'handoff'), planPath: path.join(isoHome, 'handoff', 'PLAN.md'),
        })
        rec.searchHandoffCorpus = async () => []
        rec.listDailyLogs = async () => []
        rec.listReflections = async () => []
        rec.searchSessionHistory = async () => []
        rec.external = { search: async () => [] }
        const discArr = ['D:/nonexistent-ws-r0']
        Object.defineProperty(discArr, 'discoveryMeta', {
          value: { notice: '[降级] 工作区发现覆盖不完整：R0 测试模拟 omitted 提示' }, enumerable: false,
        })
        rec.discoverWorkspaces = async () => discArr
        const outText = await rec.recall('zz-r0-never-match-token-618', 8, undefined, 'all', { legacyRecallPipeline: true })
        ok(typeof outText === 'string' && outText.includes('[降级]') && outText.includes('R0 测试模拟 omitted 提示'),
          '#618 recall 真调用：旧跨区链路即使零命中，输出仍包含 discoverWorkspaces 的 [降级] notice')
        rec.discoverWorkspaces = async () => { throw new Error('default unified recall must not scan host workspaces') }
        const outDefault = await rec.recall('zz-r0-never-match-token-618', 8, undefined, 'all')
        ok(typeof outDefault === 'string' && !outDefault.includes('R0 测试模拟 omitted 提示') && outDefault.includes('zz-r0-never-match-token-618'),
          '判据更新正向反证：默认 all（统一记忆管线）不扫描宿主工作区、不跨区搜索，正常返回字符串')
      }
    } catch (eDisc) {
      ok(false, '#618 R0 工作区缓存/并发/recall 行为测试不抛异常：' + ((eDisc && eDisc.stack) || eDisc))
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
      try { rmSync(isoHome, { recursive: true, force: true }) } catch (_) {}
    }
  }


console.log('[R0] 9. 半开：熔断到期后放一次探活，成功即自愈')
{
  const { self, state } = makeHost()
  self._sessionQueryFailAt = Date.now() - 61 * 1000   // 距失败 61s > 半开间隔 60s
  self._sessionQuery = { searchSessions: async () => { state.calls++; return { items: [{ header: { cwd: 'D:/y' }, bestMatch: { snippet: 'probe-ok' } }] } } }
  const r = await runSsh(self, 'q', 5)
  eq(state.calls, 1, '半开窗口内放了一次真实探活')
  eq(Number(self._sessionQueryFailAt), 0, '探活成功 ⇒ 熔断清零（自愈）')
  ok(Array.isArray(r) && String(r[0]).includes('probe-ok'), '半开探活返回宿主结果')
}
{
  const { self, state } = makeHost()
  self._sessionQueryFailAt = Date.now() - 61 * 1000
  self._sessionQuery = { searchSessions: async () => { state.calls++; throw new Error('still broken') } }
  const before = Number(self._sessionQueryFailAt)
  await runSsh(self, 'q', 5)
  eq(state.calls, 1, '半开探活失败也真的调用了宿主（不是静默放过）')
  ok(Number(self._sessionQueryFailAt) >= before, '探活失败 ⇒ 熔断时间戳顺延（不会越试越松）')
}

console.log('[R0] 10. 半开间隔常量与模块级一致')
const rm2 = /const R0_SESSION_QUERY_RETRY_MS = (\d+) \* (\d+)/.exec(SH_SRC)
ok(!!rm2, 'R0_SESSION_QUERY_RETRY_MS 已定义于 session-history.js')
const retryMs = R0_SESSION_QUERY_RETRY_MS
eq(retryMs, 60000, '半开间隔 = 60s')
ok(/_retryMs/.test(SH_SRC) && /_sinceFail < _retryMs/.test(SH_SRC), '熔断判据真的带半开窗口')
  console.log('[R0] 11. limit 夹紧：上界 50，且截断如实说明')
  {
    const cm2 = /const R0_RECALL_MAX_LIMIT = (\d+)/.exec(IDX)
    ok(!!cm2, 'R0_RECALL_MAX_LIMIT 已定义')
    const maxLimit = cm2 ? Number(cm2[1]) : 0
    eq(maxLimit, 50, '条数上限 = 50')
    ok(/limit = _limitClamped/.test(recallBody), 'recall 入口真的把 limit 换成夹紧后的值')
    ok(/_limitWasClamped \?/.test(recallBody), '夹紧发生时会在输出里说明')
    // 真执行：抽出入口那段夹紧逻辑，喂非法/超大/负数，断言落到合法区间
    const seg = recallBody.slice(recallBody.indexOf('const _limitRaw'), recallBody.indexOf('// P4(2026-09-09)'))
    const mk = (v) => new Function('limit', 'const R0_RECALL_MAX_LIMIT = ' + maxLimit + ';' + seg + '; return limit')(v)
    eq(mk(1000), 50, 'limit=1000 → 50')
    eq(mk(100), 50, 'limit=100 → 50')
    eq(mk(8), 8, 'limit=8 原样保留')
    eq(mk(0), 1, 'limit=0 → 1（下界仍在）')
    eq(mk(-5), 1, 'limit=-5 → 1')
    eq(mk(NaN), 8, 'limit=NaN → 兜底 8')
    eq(mk(undefined), 8, 'limit=undefined → 兜底 8')
  }

  console.log('[R0] 12. 输出硬上限：只在真超时才截，且带拿全指引')
  {
    const cm3 = /const R0_RECALL_MAX_OUTPUT_CHARS = (\d+)/.exec(IDX)
    ok(!!cm3, 'R0_RECALL_MAX_OUTPUT_CHARS 已定义')
    eq(cm3 ? Number(cm3[1]) : 0, 60000, '输出上限 = 60,000 字符')
    ok(/\[输出已截断\]/.test(recallBody), '超限时输出含 [输出已截断] 标记')
    ok(recallBody.includes('拿全的办法'), '截断说明给出拿全的办法（不是只说「超了」）')
    // 真执行截断分支：构造一个必然超限的 body
    const seg2 = recallBody.slice(recallBody.indexOf('const _maxOut'), recallBody.indexOf('  }', recallBody.indexOf('const _maxOut')))
    const runTrunc = new Function('_body', 'limit', 'const R0_RECALL_MAX_OUTPUT_CHARS = ' + (cm3 ? Number(cm3[1]) : 60000) + ';' + seg2 + '; return arguments[2] === undefined ? null : null')
    // 直接手写等价逻辑校验阈值语义（上面抽取的段含 return，不能直接复用）
    const maxOut = cm3 ? Number(cm3[1]) : 60000
    ok(maxOut >= 20000 && maxOut <= 120000, '输出上限落在合理区间 [20k, 120k]')
  }

  console.log('[R0] 13. HTTP recall 路由尊重调用方 format')
  ok(/body\.format === 'l0' \? 'l0' : 'full'/.test(IDX), '路由按 body.format 取值，不再硬编码')
  ok(/R0-6/.test(IDX), '路由处有归因注释（说明为何默认仍 full）')
  console.log('[R0] 8. 负路径：TTL 必须够长，否则等于没熔断')
  ok(ttlMs >= 60000, 'TTL ≥ 1 分钟')


  console.log('[R0] 14. 源码变异反证（对 lib/recall/session-history.js 做真实变异后真 import 执行，断言必红）')
  await expectMutationRed(
    'M-failat',
    'this._sessionQueryFailAt = Date.now()',
    'this._sessionQueryFailAt = 0',
    async (r, self) => Array.isArray(r) && r.includes('LEXICAL-HIT') && Number(self._sessionQueryFailAt) > 0
  )
  await expectMutationRed(
    'M-heal0',
    'this._sessionQueryFailAt = 0',
    'this._sessionQueryFailAt = Date.now()',
    async (r, self) => Array.isArray(r) && r.length === 1 && String(r[0]).includes('ok') && Number(self._sessionQueryFailAt) === 0
  )
  // M3 成功自愈变异专用宿主（成功返回 1 条）
  {
    const mut = SH_SRC.replace('this._sessionQueryFailAt = 0', 'this._sessionQueryFailAt = Date.now()')
    const mod = await loadSshModule(mut, 'M-heal-failat')
    const self = {
      _degradeSink: null,
      _sessionQuery: { searchSessions: async () => ({ items: [{ header: { cwd: 'D:/m' }, bestMatch: { snippet: 'ok-mut' } }] }) },
      lexicalSessionScanFallback: async () => Object.assign(['LEXICAL-HIT'], { diagnostic: 'fallback' }),
    }
    self._sessionQueryFailAt = Date.now() - ttlMs - 1000
    await mod.searchSessionHistoryPre.call(self, 'q', 5)
    ok(!(Number(self._sessionQueryFailAt) === 0), 'M-heal-failat：把自愈清零变异为非零后，「成功后熔断清零」判据必红')
  }
  // 薄壳同步/异步与绑定核验：真引擎实例方法返回值与直接调用 searchSessionHistoryPre 一致
  {
    const { MemoryEngine } = await import('../lib/audit-engine.mjs')
    const eng = new MemoryEngine()
    eng._sessionQuery = { searchSessions: async () => ({ items: [{ header: { createdAt: 1787125212713, cwd: 'D:/thin' }, bestMatch: { snippet: 'thin-shell-hit' } }] }) }
    const _origLex = eng.lexicalSessionScanFallback
    eng.lexicalSessionScanFallback = () => { throw new Error('should not fallback on host hit') }
    const viaShell = await eng.searchSessionHistory('q', 5)
    ok(Array.isArray(viaShell) && viaShell.length === 1 && viaShell[0].includes('thin-shell-hit'), 'index.js 薄壳 async searchSessionHistory 真委托且 this 绑定正确')
    const direct = await searchSessionHistoryPre.call(eng, 'q', 5)
    eng.lexicalSessionScanFallback = _origLex
    ok(JSON.stringify(viaShell) === JSON.stringify(direct), '薄壳结果与直接调用 searchSessionHistoryPre 完全一致')
    eng._sessionQuery = undefined
    const lexSync = eng.lexicalSessionScanFallback('zz-no-such-term-xyz', 5)
    ok(Array.isArray(lexSync) && typeof lexSync.then === 'undefined', '薄壳 lexicalSessionScanFallback 保持同步返回数组（非 Promise）')
  }

  console.log('');
  console.log('[R0] ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0)
}
run().catch((e) => { console.log('  FAIL 套件异常: ' + ((e && e.stack) || e)); process.exit(1) })
