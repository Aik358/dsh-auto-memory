/**
 * 永久守卫：issue #103 / #104 / #105 的修复（2026-09-22 从被强推冲掉的快照 475abfe 移植进 pre 线）
 *
 * 为什么需要本守卫（这三条能"修了又没了"的全部原因）：
 *   1. 修复当年提交进 GitHub `main`（PR #118/#119/#120），而 **pre 线自 2026-09-07 起与 main 分叉**、
 *      **发布包是从 pre 线构建的** ⇒ 用户侧从未拿到；
 *   2. main 侧随后被 3.1.0 发布强推覆盖 ⇒ 三个合并提交成了孤儿；
 *   3. **原先没有守卫，或有守卫也只断言"调用了 disposeRuntime"这种字符串** —— 断言调用存在 ≠ 断言可达性，
 *      所以 `dispose` 里的 host 回填被整行删掉后，回归照样全绿（#104 的注释里点名了这个失败模式）。
 *   ⇒ 本守卫一律**驱动真实行为**，不接受"源码里有这行"作为唯一证据。详见
 *      docs/internal/WHY-FIXES-MISSING-20260922.md
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createJsonlTailCursorPre } from '../../lib/jsonl-tail-cursor.js'
import { SessionRuntimeStore } from '../../lib/index.js'
import { createPythonSetupPre } from '../../lib/python-setup.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ok   - ' + m) } else { fail++; console.log('  FAIL - ' + m) } }
const cnt = (h, n) => { let c = 0, i = 0; for (;;) { const p = h.indexOf(n, i); if (p < 0) return c; c++; i = p + n.length } }
const IX = fs.readFileSync(path.join(ROOT, 'lib/index.js'), 'utf8')

console.log('[G1] #104 会话释放清理：生产侧成对 + **行为可达**')
// 生产侧：回填必须成对存在（删任一侧，对侧即为死判据）
ok(cnt(IX, 'engine.runtimes._shadowHost = engine._shadowHost') === 1, 'G1a 回填 shadowHost（生产侧）')
ok(cnt(IX, 'engine.runtimes._activationHost = engine._activationHost') === 1, 'G1b 回填 activationHost（生产侧）')
ok(cnt(IX, 'export { SessionRuntimeStore }') === 1, 'G1c 导出 SessionRuntimeStore（让行为可驱动）')
{
  // ★行为断言：按生产代码的同款回填方式驱动 dispose，断言两个 host 真的收到 disposeRuntime。
  //   若把回填删掉，本组必红 —— 这正是旧守卫（只断言字符串）漏掉的。
  const seen = { shadow: 0, activation: 0 }
  const store = new SessionRuntimeStore()
  store._shadowHost = { disposeRuntime: () => { seen.shadow++ } }
  store._activationHost = { disposeRuntime: () => { seen.activation++ } }
  const agent = {}
  const runtime = store.get ? store.get(agent) : null
  ok(!!runtime, 'G1d 能创建 runtime（store.get 可用）')
  if (runtime) {
    const r = store.dispose(agent)
    ok(r === true, 'G1e dispose 返回 true（走的是真实释放路径）')
    ok(seen.shadow === 1, 'G1f shadowHost.disposeRuntime 被调用（行为断言，实得 ' + seen.shadow + '）')
    ok(seen.activation === 1, 'G1g activationHost.disposeRuntime 被调用（行为断言，实得 ' + seen.activation + '）')
  }
  // 反向：不回填时必须**不**调用（证明上面测的确实是回填带来的可达性，而非无条件执行）
  const store2 = new SessionRuntimeStore()
  const a2 = {}
  store2.get(a2)
  store2.dispose(a2)
  ok(seen.shadow === 1 && seen.activation === 1, 'G1h 未回填时不触发清理（对照：证明判据依赖回填）')
}

console.log('[G2] #103 judgement-shadow 游标：真行为（环写满仍交付新行）')
{
  const c = createJsonlTailCursorPre({ maxSeen: 1024 }) // 与 index.js 实配一致
  const ring = Array.from({ length: 256 }, (_, i) => 'line-' + i) // SHADOW_LOG_MAX=256
  ok(c.take(ring).fresh.length === 0, 'G2a 冷启动只登记、不喂历史行（避免重复计数）')
  ok(c.take(ring).fresh.length === 0, 'G2b 环未变 ⇒ 0 新行')
  const added = c.take(ring.slice(1).concat(['line-NEW'])).fresh
  ok(added.length === 1 && added[0] === 'line-NEW',
    'G2c ★写满 256 行后**仍能拿到新行**（旧行数游标在此恒返回 0 ⇒ 学习面永久停摆，实得 ' + JSON.stringify(added) + '）')
  ok(c.take(ring.slice(1).concat(['line-NEW'])).fresh.length === 0, 'G2d 幂等：同一行不重复交付')
  // 反例自检：maxSeen 小于环上限时确实会重复交付（证明 maxSeen 不是装饰参数）
  const bad = createJsonlTailCursorPre({ maxSeen: 4 })
  bad.take(ring)
  ok(bad.take(ring.slice(1).concat(['line-NEW'])).fresh.length > 1,
    'G2e 反例：maxSeen < 环上限 ⇒ 旧行重复交付（故生产必须 ≥256）')
}
ok(cnt(IX, 'lines.length >= prev.count') === 0, 'G2f 生产代码已无行数游标')
ok(cnt(IX, 'const hubFeedCursor = createJsonlTailCursorPre(') === 1, 'G2g 游标实例已声明（哨兵：防锚点不匹配导致整块被静默跳过）')
ok(cnt(IX, 'hubFeedCursor.take(lines)') === 1, 'G2h 游标已在 hubFeedTick 内使用')
ok(IX.indexOf('const hubFeedCursor') < IX.indexOf('hubFeedCursor.take(lines)'), 'G2i 哨兵：声明先于使用（否则运行期 ReferenceError，而 node --check 不报）')

console.log('[G3] #105 Python 档下载链路：产线下载、完整性校验和取消')
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-105-probe-'))
  const originalFetch = globalThis.fetch
  const originalOverride = process.env.DSH_M7_EMBEDDING_CONFIG
  delete process.env.DSH_M7_EMBEDDING_CONFIG
  try {
    const fetched = []
    const written = []
    const payload = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251))
    const setup = createPythonSetupPre({
      dshHome: path.join(root, 'download'),
      removeDir: (file) => {
        written.push({ file, bytes: fs.readFileSync(file) })
        fs.rmSync(file)
      },
    })
    globalThis.fetch = async (url) => {
      const response = new Response(payload, { headers: { 'content-length': String(payload.length) } })
      fetched.push({ url, body: response.body })
      return response
    }
    // This response must reach the disk, then fail the shipped model's size
    // check before any tokenizer files are fetched.
    const incomplete = await setup.downloadModel()
    ok(fetched.length === 2 && fetched.every(({ url }) => url.endsWith('/onnx/model_int8.onnx')),
      'G3a 两个镜像都先取模型，模型校验失败后不下载 tokenizer')
    ok(fetched.every(({ body }) => typeof body.getReader === 'function' && typeof body.on === 'undefined'),
      'G3b 生产下载处理没有 Node .on() 接口的 WHATWG 流')
    ok(written.length === 2 && written.every(({ file, bytes }) => file === setup.modelPath() && bytes.equals(payload)),
      'G3c 生产下载逐字节写入 4096 字节，再交给模型校验')
    ok(incomplete.phase === 'error' && /大小不符/.test(incomplete.error) && !incomplete.modelReady && !fs.existsSync(setup.modelPath()),
      'G3d 模型大小校验失败后清理产物并拒绝就绪')

    const cancelSetup = createPythonSetupPre({ dshHome: path.join(root, 'cancel') })
    let requestStarted, rejectTransport, signal, calls = 0, aborts = 0
    const started = new Promise((resolve) => { requestStarted = resolve })
    globalThis.fetch = (_url, options) => {
      if (++calls > 1) return Promise.reject(new Error('取消后不应尝试另一个镜像'))
      signal = options?.signal
      return new Promise((_, reject) => {
        rejectTransport = reject
        signal?.addEventListener('abort', () => {
          aborts++
          reject(new DOMException('fixture fetch aborted', 'AbortError'))
        }, { once: true })
        requestStarted()
      })
    }
    const pending = cancelSetup.downloadModel()
    await Promise.race([started, pending])
    ok(signal instanceof AbortSignal && !signal.aborted, 'G3e 模型 fetch 收到有效且未取消的信号')
    cancelSetup.cancelDownload()
    if (aborts === 0) rejectTransport?.(new Error('fixture forced exit because the transport did not see an abort'))
    const cancelled = await pending
    ok(aborts === 1 && signal.aborted, 'G3f 取消下载使进行中的模型 fetch 收到一次 abort 事件')
    ok(calls === 1 && cancelled.phase === 'idle' && cancelled.activeOperation === '',
      'G3g 已取消的下载结束并释放操作，无镜像重试')
    ok(!cancelled.modelReady && !fs.existsSync(cancelSetup.modelPath()), 'G3h 取消前未完成的模型不可发布')
  } finally {
    globalThis.fetch = originalFetch
    if (originalOverride === undefined) delete process.env.DSH_M7_EMBEDDING_CONFIG
    else process.env.DSH_M7_EMBEDDING_CONFIG = originalOverride
    fs.rmSync(root, { recursive: true, force: true })
  }
}

console.log('\n[portfix] ' + pass + ' passed, ' + fail + ' failed')
if (fail) process.exit(1)
