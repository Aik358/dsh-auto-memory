#!/usr/bin/env node
/**
 * smoke-test-sidecar-watchdog-pre.mjs —— 上游 #107 / #108 守卫套件(Python 语义侧车)。
 *
 * #107(挂死无人收尸):health()/restart() 零调用;超时只发 cancel 不 kill;熔断计数被「每段 begin
 *   成功帧」清零 ⇒ 峰值恒 1、阈值 3 永不达。
 * #108(stderr 结构性丢弃):4KB 尾部只暴露字节数,内容无任何读者 ⇒ Python traceback 永远看不到。
 *
 * 纪律:
 *   - **不启动、不杀任何 python 进程**:假 worker 用 `process.execPath`(node)执行,收帧不回/回帧/
 *     写带唯一标记的 stderr 后非零退出,三种模式各一个脚本。
 *   - 每个断言都对着**行为**,不只看源码文本;文本级断言只用于「契约仍在/没有越界联动」的反向锁。
 *   - 只读被改文件与它自己的产物;不改仓库任何文件。
 */
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

const SRC = resolve('lib/python-sidecar-client.js')
if (!existsSync(SRC)) { console.error('请从仓库根运行(cwd=' + process.cwd() + ')'); process.exit(2) }
const CLIENT = await import(new URL('file://' + SRC).href)
// ★#602 卡 B：慢启动用真实编排入口验证「长预算索引同步走到 commit + 向量验收」。
const HOSTMOD = await import(new URL('file://' + resolve('lib/m7-index-sync-host.js')).href)
const createIndexSyncHostPre = HOSTMOD.createIndexSyncHostPre

let pass = 0, fail = 0
const ok = (c, name, extra) => {
  if (c) { pass++; console.log('  ok - ' + name) }
  else { fail++; console.error('  FAIL - ' + name + (extra == null ? '' : '  << ' + extra)) }
}
const eq = (a, b, name) => ok(a === b, name, 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hex = () => randomBytes(8).toString('hex')

const DIR = mkdtempSync(join(tmpdir(), 'sw-watchdog-'))
const NODE = process.execPath

/** 假 worker:收帧不回(挂死),进程常驻 —— 用来触发超时/心跳缺失。 */
const HANG = join(DIR, 'fake-hang.mjs')
writeFileSync(HANG, [
  'process.stdin.resume()',
  'setInterval(() => {}, 1000)',
  '',
].join('\n'), 'utf8')

/** 假 worker:合法回帧(终态成功路径)。payload 内容客户端不校验,只校验 envelope + type 对应。 */
const OKW = join(DIR, 'fake-ok.mjs')
writeFileSync(OKW, [
  'let buf = \'\'',
  'process.stdin.setEncoding(\'utf8\')',
  'process.stdin.on(\'data\', (d) => {',
  '  buf += d',
  '  let i',
  '  while ((i = buf.indexOf(String.fromCharCode(10))) !== -1) {',
  '    const line = buf.slice(0, i); buf = buf.slice(i + 1)',
  '    let req',
  '    try { req = JSON.parse(line) } catch (_) { continue }',
  '    if (!req || !req.requestId) continue',
  '    const t = req.type',
  '    const respType = t === \'health\' ? \'health_result\' : (t === \'context_push\' ? \'context_ack\' : \'index_ack\')',
  '    process.stdout.write(JSON.stringify({',
  '      protocolVersion: \'m7_wire_pre_v1\', frameId: \'f-\' + req.requestId, requestId: req.requestId,',
  '      workerEpoch: req.workerEpoch, type: respType, payload: {}, sentAt: Date.now(),',
  '    }) + String.fromCharCode(10))',
  '  }',
  '})',
  '',
].join('\n'), 'utf8')

/**
 * ★#602 卡 B 夹具：假 worker 只在**本进程**回答第一帧（证明通信就绪），之后静默常驻。
 * markerPath 非空时：首个进程回答后写 marker，后续进程从启动起完全静默（用于「击杀后重生代仍挂死」）；
 * delayMs > 0 时延迟挂上 stdin 监听（模拟「先加载模型、后读 stdin」的慢启动）。
 */
function mkAnswerOnceWorker(file, markerPath, delayMs) {
  writeFileSync(file, [
    'import { existsSync, writeFileSync } from "node:fs"',
    'const MARK = ' + JSON.stringify(String(markerPath || '')),
    'let buf = ""',
    'let answered = MARK ? existsSync(MARK) : false',
    'const boot = () => {',
    '  process.stdin.setEncoding("utf8")',
    '  process.stdin.on("data", (d) => {',
    '    buf += d',
    '    let i',
    '    while ((i = buf.indexOf(String.fromCharCode(10))) !== -1) {',
    '      const line = buf.slice(0, i); buf = buf.slice(i + 1)',
    '      if (answered) continue',
    '      let req',
    '      try { req = JSON.parse(line) } catch (_) { continue }',
    '      if (!req || !req.requestId) continue',
    '      answered = true',
    '      if (MARK) { try { writeFileSync(MARK, "1") } catch (_) {} }',
    '      const t = req.type',
    '      const respType = t === "health" ? "health_result" : (t === "context_push" ? "context_ack" : "index_ack")',
    '      process.stdout.write(JSON.stringify({ protocolVersion: "m7_wire_pre_v1", frameId: "f-" + req.requestId, requestId: req.requestId, workerEpoch: req.workerEpoch, type: respType, payload: {}, sentAt: Date.now() }) + String.fromCharCode(10))',
    '    }',
    '  })',
    '}',
    'if (' + Number(delayMs || 0) + ' > 0) setTimeout(boot, ' + Number(delayMs || 0) + '); else boot()',
    '',
  ].join('\n'), 'utf8')
  return file
}

/** ★#602 卡 B 夹具：慢启动 worker —— 延迟 delayMs 后才读 stdin，之后回答**所有**帧（commit 带合法 vectors）。 */
function mkSlowStartWorker(file, delayMs) {
  writeFileSync(file, [
    'const boot = () => {',
    '  let buf = ""',
    '  process.stdin.setEncoding("utf8")',
    '  process.stdin.on("data", (d) => {',
    '    buf += d',
    '    let i',
    '    while ((i = buf.indexOf(String.fromCharCode(10))) !== -1) {',
    '      const line = buf.slice(0, i); buf = buf.slice(i + 1)',
    '      let req',
    '      try { req = JSON.parse(line) } catch (_) { continue }',
    '      if (!req || !req.requestId) continue',
    '      const t = req.type',
    '      const respType = t === "health" ? "health_result" : (t === "context_push" ? "context_ack" : "index_ack")',
    '      let payload = {}',
    '      if (t === "index_sync_begin" || t === "index_sync_page") payload = { accepted: true }',
    '      else if (t === "index_sync_commit") payload = { accepted: true, vectors: { "wsr_x|Workspace": {} } }',
    '      process.stdout.write(JSON.stringify({ protocolVersion: "m7_wire_pre_v1", frameId: "f-" + req.requestId, requestId: req.requestId, workerEpoch: req.workerEpoch, type: respType, payload, sentAt: Date.now() }) + String.fromCharCode(10))',
    '    }',
    '  })',
    '}',
    'setTimeout(boot, ' + Number(delayMs || 0) + ')',
    '',
  ].join('\n'), 'utf8')
  return file
}

/** 假 worker:往 stderr 写带唯一标记的 traceback 后非零退出(#108 的核心场景)。 */
function mkCrashWorker(marker, lines) {
  const p = join(DIR, 'fake-crash-' + marker + '.mjs')
  const body = []
  body.push('process.stderr.write(\'Traceback (most recent call last):\' + String.fromCharCode(10))')
  for (let k = 1; k <= lines; k++) {
    const text = k === lines ? marker : ('line-' + String(k).padStart(3, '0') + '-filler')
    body.push('process.stderr.write(\'' + text + '\' + String.fromCharCode(10))')
  }
  // 延迟 80ms 再退出:保证请求帧已在飞,退出落在 in-flight 期间 ⇒ 必然结算为 crashed
  body.push('setTimeout(() => process.exit(3), 80)')
  body.push('')
  writeFileSync(p, body.join('\n'), 'utf8')
  return p
}

/** 假 worker:stderr 零输出后非零退出(区分「确实没打印」与「输出被截」)。 */
const QUIET = join(DIR, 'fake-quiet-crash.mjs')
writeFileSync(QUIET, ['setTimeout(() => process.exit(7), 80)', ''].join('\n'), 'utf8')

function mkClient(over = {}) {
  return CLIENT.createPythonSidecarClientPre({
    command: NODE,
    scriptPath: () => (typeof over.scriptPath === 'function' ? over.scriptPath() : (over.script || HANG)),
    dshHome: '',
    requestTimeoutMs: over.requestTimeoutMs || 150,
    breakerCooldownMs: over.breakerCooldownMs === undefined ? 600 : over.breakerCooldownMs,
    breakerFailureThreshold: over.breakerFailureThreshold || 3,
    watchdogStallThreshold: over.watchdogStallThreshold === undefined ? 3 : over.watchdogStallThreshold,
    // ★#602 卡 B：可在测试中缩短的独立启动时限（缺省走 180s）。
    startupDeadlineMs: over.startupDeadlineMs,
  })
}

/** 生成一个与出站请求严格对齐的 PY 帧(用于把「段内进度帧成功」喂进解析器)。 */
function feedAckFor(c, phase) {
  const f = c._lastFrameForTest()
  const line = JSON.stringify({
    protocolVersion: 'm7_wire_pre_v1', frameId: 'f-' + f.requestId, requestId: f.requestId,
    workerEpoch: f.workerEpoch, type: 'index_ack', payload: { phase }, sentAt: Date.now(),
  }) + '\n'
  c._feedForTest(line)
  return f
}

/** 等到条件成立或超时(用于等 exit/close 事件落地)。 */
async function until(fn, ms = 2500) {
  const t0 = Date.now()
  for (;;) {
    let v = false
    try { v = fn() } catch (_) { v = false }
    if (v) return true
    if (Date.now() - t0 > ms) return false
    await sleep(25)
  }
}

console.log('\n[G1] 契约与影响面(源码级反向锁,不起进程)')
{
  const src = readFileSync(SRC, 'utf8')
  ok(src.includes('入站帧 epoch 不匹配即丢弃(fail closed)'), 'G1 #72 的 fail-closed 契约仍原文在场')
  ok(/if \(!epoch \|\| frame\.workerEpoch !== epoch\)/.test(src), 'G1 入站 epoch 门仍是 fail-closed 判据')
  ok(/const TERMINAL_SUCCESS_TYPES_PRE_V1 = new Set\(\['health', 'context_push', 'index_sync_commit'\]\)/.test(src),
    'G1 终态成功集合 = health/context_push/index_sync_commit')
  ok(!/TERMINAL_SUCCESS_TYPES_PRE_V1 = new Set\(\[[^\]]*index_sync_begin/.test(src),
    'G1 段内进度帧 index_sync_begin 不在终态集合(否则熔断永不可达)')
  ok(!/TERMINAL_SUCCESS_TYPES_PRE_V1 = new Set\(\[[^\]]*index_sync_page/.test(src),
    'G1 段内进度帧 index_sync_page 不在终态集合')
  // 影响面:只 import node 内置 + wire 模块;不得引用 JS 语义侧任何模块
  // ★2026-09-29：白名单补 `node:fs` —— 新增的 worker 路径死链自愈（resolveWorkerScriptPathPre）
  //   需 existsSync 判存在性；仍属 **node 内置**，未引入任何 JS 语义侧模块（守卫本意不变）。
  const imports = [...src.matchAll(/^import[\s\S]*?from '([^']+)'/gm)].map((m) => m[1])
  // ★2026-10-18：白名单补 `node:os` —— spawn 子进程前必须补回被宿主裁剪的用户目录环境
  //   （USERPROFILE/HOME/APPDATA），否则 Python 的 site.py 把 user site-packages 推导成字面 `~`
  //   ⇒ 用户已装好的 onnxruntime 导入失败 ⇒ embedder=None ⇒ 候选恒空 ⇒ 全部 suppress。
  //   实测：补回后 C:\Python314 能 import 到 Roaming\Python\Python314\site-packages。
  //   仍属 **node 内置**，守卫本意（不引用 JS 语义侧模块）不变。
  const allowed = new Set(['node:child_process', 'node:os', 'node:crypto', 'node:fs', 'node:path', 'node:url', './m7-wire.js'])
  ok(imports.every((m) => allowed.has(m)), 'G1 依赖面收敛(Python 档自身)', JSON.stringify(imports))
  ok(!/semantic-js-pre|memory-hub-pre|fact-store-pre|procedure-store-pre|context-host-pre/.test(src),
    'G1 本模块不引用 JS 端语义模块(无联动)')
  // ★2026-10-19 判据更新（原判据「缺省回落 'python'」已被证伪并撤销，不得回滚成旧写法）：
  //   旧断言 /resolveOpt('command') \|\| 'python'/ 断言的**正是本事故的入口** ——
  //   探测缓存未命中时静默拿系统 python 起进程 ⇒ 无 transformers ⇒ embedder=None ⇒ 恒 suppress
  //   （真机实测 256/256 shadow 决策全 suppress_low_signal，且进程终身不自愈）。
  //   新不变量（更强，且由 a29 套件 A 组做真执行验收）：
  //     ① 命令不再有裸 'python' 兜底；
  //     ② 验证模式（requireVerifiedCommand）下拿不到已验证命令 ⇒ 拒绝 spawn（fail-closed）；
  //     ③ 命令仍可由调用方覆盖（resolveCommand / 显式 command）。
  ok(!/resolveOpt\('command'\) \|\| 'python'/.test(src), 'G1 ★裸 python 兜底已移除（历史 bug 不得回归）')
  ok(/requireVerifiedCommand/.test(src), 'G1 验证闸开关存在')
  ok(/interpreter-unverified/.test(src), 'G1 拿不到已验证解释器时 fail-closed 的结构化归因码存在')
  ok(/rawOpt\('resolveCommand'/.test(src), 'G1 resolveCommand 以函数本体取得（不得被 opt() 当场求值，见 a29 B1 踩坑）')
}
console.log('\n[G2] 熔断口径:段内进度帧成功不清零 / 终态成功才清零(#107)')
{
  // 场景 A:超时与「begin ack 成功」交替 ⇒ 累计失败必须继续累加,第 3 次真失败即开闸。
  //   旧实现在每次 begin 成功时就清零 ⇒ consecutiveFailures 峰值恒 1、阈值不可达。
  //   ★#602 卡 B：冷启动期超时不累计熔断 ⇒ 旧常态断言移到**已就绪阶段**（先取得一次健康回包）。
  const A1W = mkAnswerOnceWorker(join(DIR, 'fake-g2-answers-once.mjs'), '', 0)
  const c = mkClient({ scriptPath: () => A1W, watchdogStallThreshold: 99, requestTimeoutMs: 120 })
  eq((await c.request('health', {}, { timeoutMs: 2000 })).ok, true, 'G2 A0 先取得通信就绪证据（首帧健康回包）')
  const r1 = await c.request('health')
  eq(r1.code, 'timeout', 'G2 A1 无响应 worker → 结构化 timeout')
  const f1 = c.debugView().breaker.consecutiveFailures
  eq(f1, 1, 'G2 A2 首次失败计 1')
  // 段内进度帧:index_sync_begin + 一条合法 index_ack → 成功,但**不得**清零
  const p = c.request('index_sync_begin', { syncId: 'syn_pre_' + '0'.repeat(32) })
  feedAckFor(c, 'begin')
  const rb = await p
  ok(rb.ok === true, 'G2 A3 段内 begin 帧构造为成功', JSON.stringify(rb && rb.code))
  eq(c.debugView().breaker.consecutiveFailures, 1, 'G2 A4 ★ 段内成功不清零(旧实现此处归 0 ⇒ 熔断永不触发)')
  await c.request('health')
  eq(c.debugView().breaker.consecutiveFailures, 2, 'G2 A5 第 2 次真失败累加到 2')
  await c.request('health')
  ok(c.breakerOpenForTest(), 'G2 A6 第 3 次真失败 → 熔断打开(阈值 3 真正可达)')
  await c.dispose('G2A')

  // 场景 B:终态成功必须清零。
  const c2 = mkClient({ scriptPath: () => OKW, requestTimeoutMs: 1500, breakerFailureThreshold: 3 })
  const bad = c2.request('index_sync_begin', { syncId: 'syn_pre_' + '0'.repeat(32) }, { timeoutMs: 120 })
  feedAckFor(c2, 'page') // 类型对但阶段无关:客户端只看 type ⇒ 这算成功
  const rbad = await bad
  void rbad
  const okh = await c2.request('health', {}, { timeoutMs: 2000 })
  ok(okh.ok === true, 'G2 B1 正常 worker 的 health 成功', JSON.stringify(okh && okh.code))
  eq(c2.debugView().breaker.consecutiveFailures, 0, 'G2 B2 ★ 终态成功(health)清零累计失败')
  await c2.dispose('G2B')
}
console.log('\n[G3] #108 stderr 尾部必须可见(内容有读者,不再只有字节数)')
{
  const marker = 'SW_TB_MARKER_' + hex()
  const crash = mkCrashWorker(marker, 3)
  const c = mkClient({ scriptPath: () => crash, requestTimeoutMs: 1200 })
  const r = await c.request('health')
  eq(r.code, 'crashed', 'G3 1 崩溃退出 → in-flight 请求结构化 crashed')
  ok(await until(() => c.debugView().lastStderrTail.includes(marker)), 'G3 2 ★ debugView().lastStderrTail 含 traceback 唯一标记(内容真的读得到了)')
  const dv = c.debugView()
  ok(dv.stats.lastStderrTail.includes(marker), 'G3 3 stats.lastStderrTail 同步可见')
  ok(dv.lastStderrTail.includes('Traceback (most recent call last):'), 'G3 4 首行 traceback 形状原样保留')
  ok(dv.stderrTailBytes > 0, 'G3 5 stderrTailBytes 仍保留(>0)')
  eq(dv.lastStderrTailTruncated, false, 'G3 6 短输出不触发截断')
  eq(dv.stats.exits, 1, 'G3 7 exits 计 1')
  const exitDiags = c._diagRingForTest.filter((d) => d.message.includes(marker) && d.message.includes('—— stderr 原文 ——'))
  eq(exitDiags.length, 1, 'G3 8 ★ 同一次退出只落一条退出诊断')
  const note = String(dv.stats.lastExitNote || '')
  ok(note.includes('第 1 代') && note.includes('code=3') && note.includes('崩溃退出'), 'G3 9 lastExitNote 是人话(代次/退出码/归因)', note)
  ok((dv.stats.exitKinds.crash || 0) >= 1, 'G3 10 exitKinds.crash 计入')
  ok(dv.recentDiag.some((d) => d.message.includes('stderr 原文')), 'G3 11 diag 带「stderr 原文」小节')
  await c.dispose('G3')

  const marker2 = 'SW_TAIL_MARKER_' + hex()
  const crash2 = mkCrashWorker(marker2, 40)
  const c2 = mkClient({ scriptPath: () => crash2, requestTimeoutMs: 1200 })
  await c2.request('health')
  ok(await until(() => c2.debugView().lastStderrTail.includes(marker2)), 'G3 12 长 stderr 也已捕获')
  const dv2 = c2.debugView()
  eq(dv2.lastStderrTailTruncated, true, 'G3 13 40 行 stderr → 标记为已截断')
  ok(dv2.lastStderrTail.includes('已按行/字符截断'), 'G3 14 截断时留说明(读者不会误以为这是全部输出)')
  ok(dv2.lastStderrTail.includes(marker2), 'G3 15 保留的是**尾部**(最后一行仍在)')
  ok(!dv2.lastStderrTail.includes('Traceback (most recent call last):'), 'G3 16 头部行按截断策略让位')
  ok(dv2.lastStderrTail.length < 1400, 'G3 17 单条 diag 文本长度有界', String(dv2.lastStderrTail.length))
  await c2.dispose('G3-2')

  const c3 = mkClient({ scriptPath: () => QUIET, requestTimeoutMs: 1200 })
  await c3.request('health')
  ok(await until(() => (c3.debugView().stats.exits || 0) >= 1), 'G3 18 静默崩溃进程已退出')
  await sleep(250)
  const dv3 = c3.debugView()
  eq(dv3.lastStderrTail, '', 'G3 19 零 stderr → lastStderrTail 为空串')
  eq(dv3.lastStderrTailTruncated, false, 'G3 20 零 stderr 与「被截断」可区分')
  ok(c3._diagRingForTest.some((d) => d.message.includes('确实没打印')), 'G3 21 diag 明说「确实没打印,不是被截断」')
  await c3.dispose('G3-3')
}
console.log('\n[G4] #107 看门狗:连续心跳缺失达阈值 ⇒ kill + 下次请求重生(真进程实测)')
{
  // ★#602 卡 B：旧常态断言移到**已就绪阶段**；首个进程回答一帧后静默，被击杀后的重生代从启动起静默。
  const G4W = mkAnswerOnceWorker(join(DIR, 'fake-g4-ready-then-hang.mjs'), join(DIR, 'g4-ready.marker'), 0)
  const c = mkClient({ scriptPath: () => G4W, requestTimeoutMs: 250, watchdogStallThreshold: 3, breakerFailureThreshold: 50 })
  eq((await c.request('health', {}, { timeoutMs: 2000 })).ok, true, 'G4 0 先取得通信就绪证据（首帧健康回包）')
  eq((await c.request('health')).code, 'timeout', 'G4 1 第 1 次心跳缺失 → timeout')
  const oldChild = c.processForTest()
  const oldPid = oldChild.pid
  const epoch1 = c.currentEpoch()
  eq(c.debugView().watchdog.kills, 0, 'G4 2 未达阈值不击杀(避免偶发慢帧被误杀)')
  await c.request('health')
  eq(c.debugView().watchdog.kills, 0, 'G4 3 第 2 次仍未击杀')
  eq((await c.request('health')).code, 'timeout', 'G4 4 第 3 次仍先给调用方结构化 timeout')
  eq(c.debugView().watchdog.kills, 1, 'G4 5 ★ 达阈值 → 看门狗击杀旧进程(旧实现只发 cancel,从不 kill)')
  eq(c.debugView().watchdog.lastReason, '连续超时', 'G4 6 击杀原因记账')
  eq(c.isStarted(), false, 'G4 7 击杀后立即置空(不再向挂死进程发帧)')
  ok(await until(() => oldChild.exitCode !== null || oldChild.signalCode !== null, 3000),
    'G4 8 ★ 旧进程确实终止(exitCode/signalCode 已落地)', 'exitCode=' + oldChild.exitCode + ' signal=' + oldChild.signalCode)
  eq(c.debugView().stats.exitKinds.watchdog, 1, 'G4 9 归因记 watchdog,不与 crash 混计')
  ok(String(c.debugView().stats.lastExitNote).includes('看门狗主动击杀'), 'G4 10 lastExitNote 用中文说明是看门狗击杀')
  ok(c._diagRingForTest.some((d) => d.message.includes('心跳缺失')), 'G4 11 diag 说明连续心跳缺失与即将重生')
  eq((await c.request('health')).code, 'timeout', 'G4 12 重生后的新进程同样收帧不回 → 新一次 timeout')
  eq(c.debugView().stats.starts, 2, 'G4 13 ★ 下次请求确实重生新进程(lazy respawn)')
  ok(c.processForTest().pid !== oldPid, 'G4 14 新进程 pid 与旧不同')
  ok(c.currentEpoch() !== epoch1, 'G4 15 新 epoch ⇒ 旧 in-flight 与旧 index 缓存必然作废')
  eq(c.debugView().watchdog.respawns, 1, 'G4 16 重生计数与击杀分离记账')
  eq(c.debugView().stderrTailBytes, 0, 'G4 17 stderr 按世系隔离(新代未输出 ⇒ 0)')
  await c.dispose('G4')
}
console.log('\n[G5] 主动重启 / 崩溃退出 / dispose 三者归因必须分离')
{
  const c = mkClient({ scriptPath: () => HANG, requestTimeoutMs: 5000, watchdogStallThreshold: 99 })
  ok(c.ensureStarted().ok, 'G5 1 显式启动成功')
  const child = c.processForTest()
  c.restart('守卫套件:主动换代')
  eq(c.debugView().stats.restarts, 1, 'G5 2 restarts 计 1')
  ok(await until(() => child.exitCode !== null || child.signalCode !== null, 3000), 'G5 3 restart 后旧进程确实终止')
  eq(c.debugView().stats.exitKinds.restart, 1, 'G5 4 归因记 restart')
  ok(String(c.debugView().stats.lastExitNote).includes('restart() 主动重启'), 'G5 5 lastExitNote 明说「刻意换代,不是故障」')
  eq(c.debugView().stats.exitKinds.crash, 0, 'G5 6 ★ 主动重启不计入 crash(旧实现两者混在一个 exits 里)')
  await c.dispose('G5')
}
console.log('\n[G6] 模型友好:Python 档未启用时零进程零 IO,不作为 JS 语义生效的前提')
{
  const c = mkClient({})
  eq(c.debugView().stats.starts, 0, 'G6 1 仅构造不发进程(lazy start)')
  eq(c.debugView().started, false, 'G6 2 未启动')
  ok(!/semantic-js-pre|semantic-json|memory-hub-pre/.test(readFileSync(SRC, 'utf8')), 'G6 3 本模块不触碰 JS 语义实现')
  ok(readFileSync(SRC, 'utf8').includes('JS 语义默认 / Python 发烧友可选'), 'G6 4 文件头写明两条线互不联动')
  await c.dispose('G6')
  eq(c.debugView().stats.starts, 0, 'G6 5 空 dispose 同样零进程')
}

// =====================================================================
console.log('\n[G7] #602 卡 B：慢启动不误杀 + 长预算索引同步走到 commit（向量验收通过）')
// =====================================================================
{
  function mkSyncSnapshot() {
    const d = (ch) => ch.repeat(64)
    return {
      memoryIndexVersion: 'idx_pre_' + '1'.repeat(32),
      sources: [{ scope: 'Workspace', sourceRef: 'workspace:a.md', sourceEpoch: 'ep-1', sourceVersion: 1, fileDigest: d('d') }],
      records: [{ memoryId: 'mem_' + 'a'.repeat(32), anchorId: 'anchor_' + 'a'.repeat(24), scope: 'Workspace', sourceRef: 'workspace:a.md', sourceEpoch: 'ep-1', sourceVersion: 1, fileDigest: d('d'), recordDigest: d('e'), heading: null, text: 'hello world workspace record', bytes: 27 }],
      counts: { sources: 1, records: 1, legacyConflicts: 0, rawHits: 0, kept: 0, dropped: 0 },
      dropped: [],
    }
  }
  const slow = mkSlowStartWorker(join(DIR, 'fake-slow-start.mjs'), 350)
  const c = mkClient({ scriptPath: () => slow, requestTimeoutMs: 80, startupDeadlineMs: 5000, breakerFailureThreshold: 3, watchdogStallThreshold: 3 })
  const shortCodes = []
  const shortDurations = []
  for (let i = 0; i < 3; i++) {
    const s = Date.now()
    const r = await c.request('health')
    shortDurations.push(Date.now() - s)
    shortCodes.push(r.code)
  }
  ok(shortCodes.every((x) => x === 'timeout'), 'G7 1 三个短请求按原截止返回 timeout', JSON.stringify(shortCodes))
  ok(shortDurations.every((ms) => ms >= 40 && ms < 900), 'G7 2 短请求实测耗时贴近原预算(≈80ms)', JSON.stringify(shortDurations))
  ok(c.isStarted() && !!c.processForTest(), 'G7 3 ★ 冷启动短超时后 worker 仍存活（未被看门狗击杀）')
  eq(c.debugView().stats.watchdog.kills, 0, 'G7 4 冷启动期看门狗击杀增量 0')
  eq(c.debugView().breaker.consecutiveFailures, 0, 'G7 5 冷启动期熔断失败增量 0')
  eq(c.debugView().consecutiveTimeouts, 0, 'G7 6 冷启动期心跳缺失累计 0')
  ok(c.debugView().stats.startup.coldTimeouts >= 3, 'G7 7 冷超时已单独记账（不累计熔断）', JSON.stringify(c.debugView().stats.startup))
  const host = createIndexSyncHostPre({ engine: { config: { associativeMemoryEnabled: true, contextBridgeEnabled: true, pythonBackendEnabled: true, contextSinkMode: 'python' }, _pythonSidecar: c }, now: () => 1000 })
  const results = await host.ensureWorkspaceIndexReady(mkSyncSnapshot(), { workspaceKey: 'D:\\proj' }, { runtimeKey: '(G7)' })
  ok(results.length === 1 && results[0] && results[0].ready === true, 'G7 8 ★ 长预算索引同步随后走到 commit 且向量验收通过', JSON.stringify(results))
  ok(c.debugView().stats.succeeded >= 3, 'G7 9 index_sync_begin/page/commit 均获真实应答', String(c.debugView().stats.succeeded))
  ok(c.debugView().startup.ready === true, 'G7 10 当前代已取得通信就绪证据')
  ok(c.debugView().startup.readyMs >= 300, 'G7 11 就绪耗时覆盖慢启动(≈350ms)', String(c.debugView().startup.readyMs))
  eq(c.debugView().stats.watchdog.kills, 0, 'G7 12 全程零看门狗击杀')
  eq(c.debugView().breaker.consecutiveFailures, 0, 'G7 13 全程熔断失败 0')
  await c.dispose('G7')
}

// =====================================================================
console.log('\n[G8] #602 卡 B：独立启动时限回收（单请求挂死、此后无新请求）')
// =====================================================================
{
  const c = mkClient({ scriptPath: () => HANG, requestTimeoutMs: 80, startupDeadlineMs: 600 })
  const t0 = Date.now()
  eq((await c.request('health')).code, 'timeout', 'G8 1 单请求按原预算 timeout')
  ok(Date.now() - t0 < 600, 'G8 2 返回时刻仍在启动时限内')
  ok(await until(() => c.debugView().startup.reclaims === 1, 2500), 'G8 3 ★ 即使此后没有新请求，独立启动时限仍回收该进程一次', JSON.stringify(c.debugView().startup))
  ok(await until(() => c.processForTest() === null, 500), 'G8 4 回收后不再持有挂死进程')
  eq(c.debugView().stats.watchdog.kills, 0, 'G8 5 启动回收不计入看门狗击杀')
  eq(c.debugView().breaker.consecutiveFailures, 1, 'G8 6 无挂起请求时，整代启动到期仍计一次熔断失败')
  ok(await until(() => c.debugView().stats.exitKinds.startup >= 1, 1500), 'G8 7 退出归因记 startup（与 watchdog 分离）')
  const n = c.debugView().startup.reclaims
  await sleep(400)
  eq(c.debugView().startup.reclaims, n, 'G8 8 只回收一次（不重复击杀）')
  await c.dispose('G8')
}

// =====================================================================
console.log('\n[G9] #602 卡 B：迟到就绪证据 / 就绪后真挂死回收 / 代际隔离')
// =====================================================================
{
  // A. 短请求先超时，健康 worker 随后给出当代就绪证据 ⇒ 业务结果保持 timeout，启动回收取消
  const slowOne = mkAnswerOnceWorker(join(DIR, 'fake-g9-slow-one.mjs'), join(DIR, 'g9-ready.marker'), 300)
  const c = mkClient({ scriptPath: () => slowOne, requestTimeoutMs: 80, startupDeadlineMs: 2000 })
  eq((await c.request('health')).code, 'timeout', 'G9 A1 短请求按原预算 timeout（迟到回包不改变已结算结果）')
  ok(await until(() => c.debugView().startup.ready === true, 1500), 'G9 A2 ★ 迟到回包证明当代可通信 ⇒ 通信就绪')
  ok(String(c.debugView().startup.readyEvidence).indexOf('frame:health_result') !== -1, 'G9 A3 就绪证据来自经协议校验的健康回包', String(c.debugView().startup.readyEvidence))
  const pidA = c.processForTest() && c.processForTest().pid
  await sleep(2400)
  eq(c.debugView().startup.reclaims, 0, 'G9 A4 就绪后启动回收已取消（超过原启动时限仍不回收）')
  eq(c.processForTest() && c.processForTest().pid, pidA, 'G9 A5 进程未被回收')
  // B. 就绪后真挂死：按原常规阈值（3 次超时）回收
  const codes = []
  for (let i = 0; i < 3; i++) codes.push((await c.request('health')).code)
  eq(codes.join(','), 'timeout,timeout,timeout', 'G9 B1 就绪后短超时仍按原预算返回')
  ok(await until(() => c.debugView().stats.exitKinds.watchdog >= 1, 1500), 'G9 B2 ★ 就绪后真挂死按原看门狗阈值回收')
  eq(c.debugView().stats.watchdog.kills, 1, 'G9 B3 看门狗击杀计 1')
  eq(c.debugView().stats.watchdog.lastReason, '连续超时', 'G9 B4 击杀归因仍是连续超时')
  eq(c.debugView().stats.startup.reclaims, 0, 'G9 B5 常规挂死不走启动回收')
  await c.dispose('G9A')

  // C. 代际隔离：每代各有独立启动时限；旧代定时器不得回收新代
  let deadline = 1200
  const c2 = mkClient({ scriptPath: () => HANG, requestTimeoutMs: 80, startupDeadlineMs: () => deadline })
  eq((await c2.request('health')).code, 'timeout', 'G9 C1 第 1 代冷启动短超时按原预算返回')
  eq(c2.debugView().startup.armed, true, 'G9 C2 第 1 代已装独立启动时限')
  c2.restart('generation-isolation')
  deadline = 400
  eq((await c2.request('health')).code, 'timeout', 'G9 C3 第 2 代冷启动短超时按原预算返回')
  const gen2 = c2.debugView().generation
  eq(c2.debugView().startup.generation, gen2, 'G9 C4 启动时限归属当前代')
  ok(await until(() => c2.debugView().startup.reclaims === 1, 2000), 'G9 C5 第 2 代按自己的较短时限被回收一次')
  await sleep(1500)
  eq(c2.debugView().startup.reclaims, 1, 'G9 C6 ★ 旧代定时器未额外回收新代（代际隔离）')
  eq(c2.debugView().stats.watchdog.kills, 0, 'G9 C7 启动回收不计入看门狗击杀')
  eq(c2.debugView().stats.exitKinds.startup >= 1, true, 'G9 C8 退出归因记 startup')
  await c2.dispose('G9C')
}

console.log('\n[G10] #602 连续启动到期只按进程计数，并恢复熔断限流')
{
  let worker = HANG
  const c = mkClient({ scriptPath: () => worker, requestTimeoutMs: 2000, startupDeadlineMs: 200, breakerCooldownMs: 1200 })
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const acks = await Promise.all([c.request('health'), c.request('health')])
      eq(acks.map((r) => r.code).join(','), 'startup-reclaim,startup-reclaim', 'G10 两个挂起请求收到启动回收回执')
      eq(c.debugView().startup.reclaims, attempt, 'G10 该代只回收一次')
      eq(c.debugView().breaker.consecutiveFailures, attempt, 'G10 该代只计一次熔断失败')
    }
    const after = c.debugView()
    eq(after.stats.failed.startupReclaim, 6, 'G10 请求级启动回收用专属统计桶')
    eq(after.stats.failed.protocol, 0, 'G10 启动回收不写协议错误桶')
    eq(after.watchdog.kills, 0, 'G10 启动回收归因与常态看门狗分离')
    eq((await c.request('health')).code, 'circuit-open', 'G10 第四个请求被熔断限制')
    eq(c.debugView().stats.starts, 3, 'G10 熔断期间不重开进程')
    worker = OKW
    ok(await until(() => !c.breakerOpenForTest()), 'G10 熔断冷却结束')
    eq((await c.request('health', {}, { timeoutMs: 1500 })).ok, true, 'G10 冷却后健康 worker 可恢复服务')
    eq(c.debugView().breaker.consecutiveFailures, 0, 'G10 健康终态重置累计失败')
  } finally { await c.dispose('G10') }
}

console.log('\n[G11] #602 异常回包不解除启动回收')
{
  const c = mkClient({ scriptPath: () => HANG, requestTimeoutMs: 120, startupDeadlineMs: 600 })
  try {
    const pending = c.request('health')
    const f = c._lastFrameForTest()
    const reply = { ...f, frameId: 'g11-reply', type: 'health_result', payload: {} }
    c._feedForTest(JSON.stringify({ ...reply, requestId: 'unsolicited' }) + '\n')
    c._feedForTest(JSON.stringify({ ...reply, workerEpoch: 'previous-worker' }) + '\n')
    c._feedForTest(JSON.stringify({ ...reply, type: 'index_ack' }) + '\n')
    eq(c.debugView().stats.dropped.typeMismatch, 1, 'G11 已收到并丢弃错类型回包')
    eq(c.debugView().startup.ready, false, 'G11 待处理请求无有效匹配，仍未就绪')
    eq((await pending).code, 'timeout', 'G11 无匹配响应，业务请求仍按期超时')
    c._feedForTest(JSON.stringify({ ...reply, type: 'index_ack' }) + '\n')
    eq(c.debugView().startup.armed, true, 'G11 错类型的迟到回包不撤销启动时限')
    ok(await until(() => c.debugView().startup.reclaims === 1, 1500), 'G11 无有效应答仍会回收该进程')
  } finally { await c.dispose('G11') }
}

console.log('\n[G12] #602 运行中 stderr 诊断保留当次异常细节')
{
  const worker = join(DIR, 'fake-live-stderr.mjs')
  const detail = 'ValueError: isolated model fixture rejected a tensor'
  const output = ['Traceback (most recent call last):', '  /fixture/load.py', detail, ''].join('\n')
  writeFileSync(worker, [
    'const report = ' + JSON.stringify(output),
    'process.stderr.write(report)',
    'setTimeout(() => process.stderr.write(report), 80)',
    readFileSync(OKW, 'utf8'),
  ].join('\n'), 'utf8')
  const c = mkClient({ scriptPath: () => worker, requestTimeoutMs: 1500 })
  try {
    eq((await c.request('health')).ok, true, 'G12 worker 仍能应答')
    ok(await until(() => c.debugView().stderrTailBytes >= 2 * output.length), 'G12 已收到重复 stderr 块')
    eq(c.debugView().stats.exits, 0, 'G12 进程退出前即可读取诊断')
    const alerts = c.debugView().recentDiag.filter(d => d.message.includes('活着但残废'))
    eq(alerts.length, 1, 'G12 重复的 stderr 告警在当前代去重')
    ok(alerts.some(d => d.message.includes(detail)), 'G12 即时告警包含同一块的实际异常')
  } finally { await c.dispose('G12') }
}

try { rmSync(DIR, { recursive: true, force: true }) } catch (_) {}
console.log('\n[sidecar-watchdog] ' + pass + ' passed, ' + fail + ' failed')
if (fail) process.exit(1)
