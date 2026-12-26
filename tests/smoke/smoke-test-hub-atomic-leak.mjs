/**
 * 原子写残留守卫（2026-12-14）—— hub-io 的 tmp 泄漏与 rename 退避。
 *
 * ── 被守卫的缺陷（本机实测证据）──
 * `~/.dsh/memory/hub/` 里堆了 16 个 `facts.json.tmp-<pid>-<uuid>`，合计 1.03 GB
 * （最大一个 85.7 MB），时间跨度 2026-10-14 ~ 2026-11-08。成因两处：
 *
 *  A. `atomicWrite()` 没有失败清理。`writeFileSync(tmp)` 已把整份快照写进 tmp 后，
 *     若 `renameSync(tmp, file)` 抛错（Windows 上 EPERM/EACCES/EBUSY 极常见：目标被
 *     其它进程持有句柄），tmp 永久留在目录里。兄弟模块 `lib/config-io.js` 的
 *     `writeTextAtomicPreSync` 有 `catch { rmSync(tmp, {force:true}) }`，hub-io 没有。
 *
 *  B. `atomicWrite()` 没有 rename 退避。config-io 有 `RENAME_RETRY_DELAYS_PRE_V1`
 *     `[0,50,150,400,1000]` 五档重试专门对付 Windows 的瞬时占用；hub-io 一次就放弃，
 *     于是失败率更高 ⇒ 留下的 tmp 更多。
 *
 * ── 为什么既有套件没抓到 ──
 * `smoke-test-issue110-hub-io.mjs` 的断言是 `!names.some(n => n.endsWith('.tmp'))`，
 * 而真实残留名是 `facts.json.tmp-<pid>-<uuid>` —— **不以 `.tmp` 结尾**，断言恒真。
 * 本套件改用「目录里除目标文件外不得有任何以目标名为前缀的临时文件」来判定。
 *
 * 纪律：每条断言都必须先在本仓库旧实现上变红，修复后才变绿。
 */
import { mkdtempSync, rmSync, readdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHubIoPre, createHubIoHealthPre } from '../../lib/hub-io.js'

let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓ ' + msg) } else { fail++; console.log('  ✗ FAIL: ' + msg) } }
const throws = (fn) => { try { fn(); return null } catch (e) { return e } }
const errno = (code) => Object.assign(new Error('injected ' + code), { code })

/** 目录里所有「以 name 为前缀的临时文件」（任意 tmp 命名形态）。 */
const leftovers = (dir, name) => readdirSync(dir).filter((n) => n.startsWith(name + '.tmp'))

const roots = []
const mkRoot = (label) => { const d = path.join(mkdtempSync(path.join(os.tmpdir(), 'hubtmp-' + label + '-')), 'hub'); roots.push(path.dirname(d)); return d }

try {
  // ───────────────────────────────────────────────────────────
  console.log('== ① 失败路径：rename 抛错后不得留下 tmp（对照 config-io 的既有做法） ==')
  {
    const dir = mkRoot('rename-fail')
    const health = createHubIoHealthPre()
    const io = createHubIoPre({
      dir,
      health,
      fsApi: {
        mkdirSync: () => {},
        writeFileSync: (p, d, e) => writeFileSync(p, d, e),   // 真写，模拟"数据已落 tmp"
        renameSync: () => { throw errno('EPERM') },           // Windows 上目标被占用
        readFileSync,
        rmSync,
      },
    })
    const err = throws(() => io('facts.json').save({ facts: [{ factId: 'x' }] }))
    ok(err && err.code === 'EPERM', 'save 失败仍照原样抛出（不改变既有错误语义）')
    const left = leftovers(dir, 'facts.json')
    ok(left.length === 0, '★rename 失败后不残留 tmp（旧实现会留下 facts.json.tmp-<pid>-<uuid>）' + (left.length ? ' —— 实际残留: ' + left.join(', ') : ''))
    ok(!existsSync(path.join(dir, 'facts.json')), '失败写不得产生目标文件（原子性不变量：要么旧版要么新版）')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ② write 自身失败：同样要清掉半截 tmp ==')
  {
    const dir = mkRoot('write-fail')
    const io = createHubIoPre({
      dir,
      health: createHubIoHealthPre(),
      fsApi: {
        mkdirSync: () => {},
        // 写到一半抛错：文件可能已被创建（ENOSPC 典型形态）
        writeFileSync: (p) => { writeFileSync(p, '{"half":', 'utf8'); throw errno('ENOSPC') },
        renameSync: () => {},
        readFileSync,
        rmSync,
      },
    })
    const err = throws(() => io('facts.json').save({ a: 1 }))
    ok(err && err.code === 'ENOSPC', 'write 失败照原样抛出')
    ok(leftovers(dir, 'facts.json').length === 0, '★write 失败后不残留半截 tmp')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ③ 同步路径不做 rename 退避（与 config-io 同步版同口径） ==')
  {
    const dir = mkRoot('sync-no-retry')
    let attempts = 0
    const io = createHubIoPre({
      dir,
      health: createHubIoHealthPre(),
      fsApi: {
        mkdirSync: () => {},
        writeFileSync: (p, d, e) => writeFileSync(p, d, e),
        renameSync: () => { attempts++; throw errno('EPERM') },
        readFileSync, rmSync,
      },
    })
    const err = throws(() => io('facts.json').save({ facts: [] }))
    ok(err && err.code === 'EPERM', 'rename 失败照原样抛出')
    ok(attempts === 1, '★同步路径只尝试一次，不忙等自旋（退避属异步路径，见 config-io.renameBoundedRetryPre）')
    ok(leftovers(dir, 'facts.json').length === 0, '失败后不留 tmp（这才是本次修复的真收益）')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ④ 非瞬时错误不特殊处理、照抛 ==')
  {
    const dir = mkRoot('no-retry')
    let attempts = 0
    const io = createHubIoPre({
      dir,
      health: createHubIoHealthPre(),
      fsApi: {
        mkdirSync: () => {},
        writeFileSync: (p, d, e) => writeFileSync(p, d, e),
        renameSync: () => { attempts++; throw errno('ENOSPC') },
        readFileSync, rmSync,
      },
    })
    const err = throws(() => io('facts.json').save({}))
    ok(err && err.code === 'ENOSPC', 'ENOSPC 等非瞬时错误照原样抛出')
    ok(attempts === 1, '非瞬时错误只尝试一次（attempts=' + attempts + '）')
    ok(leftovers(dir, 'facts.json').length === 0, '非瞬时失败同样不留 tmp')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ⑤ 成功路径零回归 ==')
  {
    const dir = mkRoot('happy')
    let attempts = 0
    const io = createHubIoPre({
      dir,
      health: createHubIoHealthPre(),
      fsApi: {
        mkdirSync: () => {},
        writeFileSync: (p, d, e) => writeFileSync(p, d, e),
        renameSync: (from, to) => { attempts++; return renameSync(from, to) },
        readFileSync, rmSync,
      },
    })
    io('facts.json').save({ facts: [{ factId: 'ok' }] })
    ok(attempts === 1, '正常路径只 rename 一次（不引入延迟）')
    ok(JSON.parse(readFileSync(path.join(dir, 'facts.json'), 'utf8')).facts[0].factId === 'ok', '数据完整落盘')
    ok(leftovers(dir, 'facts.json').length === 0, '成功路径不留 tmp')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ⑥ 陈旧 tmp：只清扫已死进程留下的，活着的不动 ==')
  {
    const dir = mkRoot('sweep')
    const io = createHubIoPre({ dir, health: createHubIoHealthPre() })
    io('facts.json').save({ facts: [] })

    // 伪造：一个"已死 pid"的 tmp + 一个"本进程"（活着）的 tmp
    const deadPid = 999999 // 不会存在的 pid
    const mine = process.pid
    const deadTmp = path.join(dir, 'facts.json.tmp-' + deadPid + '-deadbeef')
    const liveTmp = path.join(dir, 'facts.json.tmp-' + mine + '-0123456789abcdef')
    writeFileSync(deadTmp, '{"stale":true}', 'utf8')
    writeFileSync(liveTmp, '{"in-flight":true}', 'utf8')

    const swept = io.sweepStaleTemporaries()
    ok(swept && swept.removed >= 1, 'sweepStaleTemporaries() 报告清理数量（removed=' + (swept && swept.removed) + '）')
    ok(!existsSync(deadTmp), '★已死进程的陈旧 tmp 被清掉')
    ok(existsSync(liveTmp), '★本进程正在写的 tmp 不被误删（避免删掉别人 hand-off 中的写入）')
    ok(existsSync(path.join(dir, 'facts.json')), '清扫不动目标文件本身')
    ok(JSON.parse(readFileSync(path.join(dir, 'facts.json'), 'utf8')).facts.length === 0, '目标文件内容未被破坏')
  }

  // ───────────────────────────────────────────────────────────
  console.log('== ⑦ 全仓接线：index.js 必须在启动时调用清扫 ==')
  {
    const INDEX = readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'lib', 'index.js'), 'utf8')
    ok(/sweepStaleTemporaries/.test(INDEX), 'lib/index.js 的启动流程调用 sweepStaleTemporaries（否则清扫器永远不跑）')
  }
} finally {
  for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch {} }
}

console.log('\n' + (fail === 0 ? 'PASS' : 'FAIL') + ': ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)