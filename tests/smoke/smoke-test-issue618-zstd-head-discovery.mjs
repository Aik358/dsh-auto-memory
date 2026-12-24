#!/usr/bin/env node
/**
 * smoke-test-issue618-zstd-head-discovery.mjs
 *
 * Issue #618 真行为验收：
 *   - readFirstLine 的 .zstd 分支：4 KiB 起步递增有界读前缀（上限 256 KiB），只解完整首帧；
 *     绝不 readFile 整文件、绝不回退 zstdDecompressSync 整块多帧解压。
 *     覆盖 Node 24.22.3（Desktop 内置运行时，zstdDecompressSync 会同步解完所有拼接帧）与
 *     Node 24.18（只解首帧）运行时差异：用 FileHandle.read / fs.promises.readFile 读字节计量
 *     与 zstdDecompressSync 调用计数做跨运行时硬判据，并起 Electron Node 24.22.3 子进程实测。
 *   - discoverWorkspaces：完整遍历（无 walkLimit 提前停）+ mtime 降序 + 视图层按 workspaceDiscoverMax
 *     裁剪并挂非枚举 discoveryMeta（omitted / [降级] notice）；集中 5 分钟 TTL + in-flight 去重；
 *     故障恢复（_discoverShared finally 清空、不污染 _wsCache）与缓存快照隔离。
 *   - 变异验证 M1~M4：全部在临时副本中用 DAM_AUDIT_ENGINE_SOURCE 加载运行，绝不修改共享 lib/index.js。
 *
 * 临时文件根目录：C:/Users/JH Z/AppData/Local/Temp/（不使用 os.tmpdir()，避免沙箱 undefined\\temp）。
 */
import fs, { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, statSync, utimesSync } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

// 铁律：必须在 import audit-engine（进而加载 lib/index.js）之前设置隔离 DSH_HOME，绝不扫本机真实 ~/.dsh/sessions
const TEMP_BASE = 'C:/Users/JH Z/AppData/Local/Temp'
mkdirSync(TEMP_BASE, { recursive: true })
const TMP_ROOT = mkdtempSync(path.join(TEMP_BASE, 'i618-zstd-disc-'))
const ROOT_LIB_INDEX = path.resolve('D:/dsh-auto-memory/lib/index.js')
const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex')
const LIB_SHA_AT_START = sha256Of(readFileSync(ROOT_LIB_INDEX))

const homeAtStart = path.join(TMP_ROOT, 'home-bootstrap')
mkdirSync(path.join(homeAtStart, 'sessions'), { recursive: true })
process.env.DSH_HOME = homeAtStart

const { MemoryEngine } = await import('../lib/audit-engine.mjs')

let pass = 0, fail = 0
const failures = []
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg) }
}
const eq = (a, b, msg) => ok(a === b, msg + '  (got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b) + ')')

const useIsolatedHome = (label) => {
  const home = path.join(TMP_ROOT, 'home-' + label)
  mkdirSync(path.join(home, 'sessions'), { recursive: true })
  process.env.DSH_HOME = home
  return home
}

const zframe = (objOrStr, withNewline = true) => {
  const s = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr)
  return zstdCompressSync(Buffer.from(withNewline ? s + '\n' : s, 'utf8'))
}

/**
 * 在单次 readFirstLine 调用期间精确计量：
 *   - fs.promises.readFile 调用次数与目标文件读取字节（hook CJS exports + syncBuiltinESMExports，能拦到 ESM named import）
 *   - FileHandle.prototype.read 累计读取字节（prototype 方法动态查找，必被 fd.read 命中）
 *   - zlib.zstdDecompressSync 调用次数、累计输入字节、累计输出字节（验证只解 1 帧、只喂首帧字节）
 */
async function measureReadFirstLine(engine, targetFile) {
  const req = createRequire(import.meta.url)
  const fspCjs = req('node:fs/promises')
  const zlibCjs = req('node:zlib')
  const targetAbs = path.resolve(targetFile)
  const origRf = fspCjs.readFile
  const origZstd = zlibCjs.zstdDecompressSync
  const probeFh = await fsp.open(targetFile, 'r').catch(() => null)
  const proto = probeFh ? Object.getPrototypeOf(probeFh) : Object.getPrototypeOf(await fsp.open(ROOT_LIB_INDEX, 'r').then(async (h) => { await h.close(); return h }))
  if (probeFh) await probeFh.close()
  const origFdRead = proto.read

  let rfCalls = 0, rfBytesTarget = 0, fdReadBytes = 0, zCalls = 0, zInBytes = 0, zOutBytes = 0
  fspCjs.readFile = async (...a) => {
    const r = await origRf(...a)
    try { if (path.resolve(String(a[0])) === targetAbs) { rfCalls++; rfBytesTarget += Buffer.isBuffer(r) ? r.length : Buffer.byteLength(String(r)) } } catch (_) {}
    return r
  }
  proto.read = async function (...a) {
    const r = await origFdRead.apply(this, a)
    if (r && typeof r.bytesRead === 'number') fdReadBytes += r.bytesRead
    return r
  }
  zlibCjs.zstdDecompressSync = (...a) => {
    const out = origZstd(...a)
    zCalls++
    zInBytes += a[0] && a[0].length ? a[0].length : 0
    zOutBytes += out && out.length ? out.length : 0
    return out
  }
  req('node:module').syncBuiltinESMExports()
  try {
    let threw = null, line = null
    try { line = await engine.readFirstLine(targetFile) } catch (e) { threw = e }
    return { line, threw, rfCalls, rfBytesTarget, fdReadBytes, totalReadBytes: rfBytesTarget + fdReadBytes, zCalls, zInBytes, zOutBytes }
  } finally {
    fspCjs.readFile = origRf
    proto.read = origFdRead
    zlibCjs.zstdDecompressSync = origZstd
    req('node:module').syncBuiltinESMExports()
  }
}

/** 在最小隔离桩上真调用 engine.recall（discoverWorkspaces 保留真实实现或按场景注入），其余本地源全零命中。 */
function makeMinimalRecallEngine(home) {
  const engine = new MemoryEngine()
  engine.config.handoffEnabled = false
  engine.config.ledgerDocEnabled = false
  engine.resolvePaths = async () => ({
    ws: path.join(home, 'current-ws'),
    projectDir: path.join(home, 'mem-current'),
    reflectDir: path.join(home, 'mem-current', 'reflections'),
    notesPath: path.join(home, 'mem-current', 'MEMORY.md'),
    userFile: path.join(home, 'user-MEMORY.md'),
    logPath: path.join(home, 'log.md'),
    handoffDir: path.join(home, 'handoff'),
    planPath: path.join(home, 'handoff', 'PLAN.md'),
  })
  engine.searchHandoffCorpus = async () => []
  engine.listDailyLogs = async () => []
  engine.listReflections = async () => []
  engine.searchSessionHistory = async () => []
  engine.external = { search: async () => [] }
  return engine
}

/** 在给定 sessions 根下写一批不同 cwd 的 session.v4.jsonl.zstd；newestIndex 指定哪个 cwd 的 mtime 最新。 */
function writeSessionTree(sessionsDir, count, opts = {})
{
  const prefix = opts.slugPrefix || 'ws-'
  const newestIndex = opts.newestIndex !== undefined ? opts.newestIndex : count - 1
  const newestCwd = opts.newestCwd || ('D:/i618-ws/' + (opts.newestSlug || 'zzz-newest'))
  const baseMs = Date.now() - 7200_000
  const cwds = []
  for (let i = 0; i < count; i++) {
    const isNewest = i === newestIndex
    const slug = isNewest ? (opts.newestSlug || 'zzz-newest') : prefix + String(i).padStart(3, '0')
    const dir = path.join(sessionsDir, slug, 'sess-' + i)
    mkdirSync(dir, { recursive: true })
    const cwd = isNewest ? newestCwd : ('D:/i618-ws/' + prefix + String(i).padStart(3, '0'))
    cwds.push(cwd)
    const fp = path.join(dir, 'session.v4.jsonl.zstd')
    writeFileSync(fp, zframe({ type: 'session', version: 4, id: 'sess-' + i, cwd: cwd }))
    const mt = isNewest ? baseMs + 50_000_000 : baseMs + i * 1000
    utimesSync(fp, new Date(mt), new Date(mt))
  }
  return { cwds, newestCwd }
}

async function runGroup1(home) {
  console.log('\n== 组 1：readFirstLine 首行正确性、多帧隔离与有界 I/O ==')
  const dir = path.join(home, 'g1-files')
  mkdirSync(dir, { recursive: true })
  const engine = new MemoryEngine()

  // 构造 A：单帧 .jsonl.zstd（仅 header）
  const hdrA = JSON.stringify({ type: 'session', version: 4, cwd: 'D:/case/A-single-frame', createdAt: 1 })
  const fA = path.join(dir, 'A.jsonl.zstd')
  writeFileSync(fA, zframe(hdrA))
  const rA = await engine.readFirstLine(fA)
  eq(rA, hdrA, '组1-A：单帧 .jsonl.zstd 返回精确 header 行（无尾换行）')
  eq(JSON.parse(rA).cwd, 'D:/case/A-single-frame', '组1-A：返回行 JSON.parse 可解析出 cwd')

  // 构造 B：50 个拼接帧，首帧 header，后 49 帧不可压缩随机数据（解压后 > 3 MB，压缩文件 > 1 MB）
  const hdrB = JSON.stringify({ type: 'session', version: 4, cwd: 'D:/case/B-50-frames' })
  const frameB0 = zframe(hdrB)
  const partsB = [frameB0]
  let plainTotalB = Buffer.byteLength(hdrB) + 1
  for (let i = 1; i < 50; i++) {
    const raw = Buffer.concat([Buffer.from(JSON.stringify({ type: 'event', seq: i, cwd: 'D:/SHOULD-NEVER-APPEAR-IN-HEAD' }) + '\n'), randomBytes(90 * 1024)])
    plainTotalB += raw.length
    partsB.push(zstdCompressSync(raw))
  }
  const fB = path.join(dir, 'B-50-frames.jsonl.zstd')
  writeFileSync(fB, Buffer.concat(partsB))
  const sizeB = statSync(fB).size
  ok(sizeB > 1024 * 1024 && plainTotalB > 3 * 1024 * 1024,
    '组1-B 夹具前提：压缩文件 > 1 MB（' + sizeB + ' B）且解压总量 > 3 MB（' + plainTotalB + ' B）')
  const mB = await measureReadFirstLine(engine, fB)
  ok(mB.threw === null && mB.line === hdrB, '组1-B：50 帧拼接文件 readFirstLine 精确返回首帧 header')
  ok(mB.rfCalls === 0, '组1-B：不走 fs.promises.readFile 整文件读取（rfCalls=' + mB.rfCalls + '）')
  ok(mB.totalReadBytes > 0 && mB.totalReadBytes <= 16 * 1024,
    '组1-B 硬判据（Node 24.18 同样有效）：I/O 读取字节数 ≤ 16 KiB，绝不读整文件（got=' + mB.totalReadBytes + ' / 文件 ' + sizeB + ' B）')
  ok(mB.zCalls === 1 && mB.zInBytes === frameB0.length,
    '组1-B 铁证：zstdDecompressSync 调用次数恰好为 1 且输入仅为首帧 ' + frameB0.length + ' B（got calls=' + mB.zCalls + ', inBytes=' + mB.zInBytes + '）')
  // 对照自检：同运行时直接 readFile 读到的字节等于整文件大小，证明上面的读量判据确有鉴别力
  const legacyWholeRead = await fsp.readFile(fB)
  ok(legacyWholeRead.length === sizeB && legacyWholeRead.length > 1024 * 1024,
    '组1-B 对照：旧法 readFile 读取 ' + legacyWholeRead.length + ' B（远大于有界阈值 16 KiB）')

  // 构造 C：首帧压缩后 > 16 KiB 且 < 100 KiB（触发 4 KiB → 16 KiB → 64 KiB 递增扩窗）+ 后续 10 帧
  const hdrC = JSON.stringify({ type: 'session', version: 4, cwd: 'D:/case/C-large-header', pad: randomBytes(22 * 1024).toString('base64') })
  const frameC0 = zframe(hdrC)
  ok(frameC0.length > 16 * 1024 && frameC0.length < 100 * 1024,
    '组1-C 夹具前提：首帧压缩后大小在 (16 KiB, 100 KiB) 区间（got=' + frameC0.length + ' B，解压后 ' + hdrC.length + ' 字符）')
  const partsC = [frameC0]
  for (let i = 0; i < 10; i++) partsC.push(zframe({ type: 'turn', i, body: '后续帧内容不应混入' + 'x'.repeat(4000) }))
  const fC = path.join(dir, 'C-large-header.jsonl.zstd')
  writeFileSync(fC, Buffer.concat(partsC))
  const mC = await measureReadFirstLine(engine, fC)
  ok(mC.threw === null && mC.line === hdrC && JSON.parse(mC.line).cwd === 'D:/case/C-large-header',
    '组1-C：首帧 16~100 KiB（递增扩窗多轮读取）仍完整精确返回 header')
  ok(mC.zCalls === 1 && mC.totalReadBytes <= 128 * 1024,
    '组1-C：只解首帧 1 次且总读取字节数有界 ≤ 128 KiB（got reads=' + mC.totalReadBytes + ', zCalls=' + mC.zCalls + '）')

  // 构造 D：明文 .jsonl 多行
  const hdrD = JSON.stringify({ type: 'session', version: 3, cwd: 'D:/case/D-plain-jsonl' })
  const fD = path.join(dir, 'D-plain.jsonl')
  writeFileSync(fD, hdrD + '\n' + JSON.stringify({ type: 'msg', text: 'body' }) + '\n', 'utf8')
  const rD = await engine.readFirstLine(fD)
  ok(rD === hdrD && JSON.parse(rD).cwd === 'D:/case/D-plain-jsonl', '组1-D：明文 .jsonl 流式读首行返回 header 且不含换行')

  // 构造 E：header 后没有尾换行（zstd 单帧 + 明文各一）
  const hdrE = JSON.stringify({ type: 'session', version: 4, cwd: 'D:/case/E-no-trailing-newline' })
  const fE1 = path.join(dir, 'E1-no-nl.jsonl.zstd')
  writeFileSync(fE1, zframe(hdrE, false))
  const rE1 = await engine.readFirstLine(fE1)
  ok(rE1 === hdrE, '组1-E：.jsonl.zstd 单帧无尾换行仍返回完整 header')
  const fE2 = path.join(dir, 'E2-no-nl.jsonl')
  writeFileSync(fE2, hdrE, 'utf8')
  const rE2 = await engine.readFirstLine(fE2)
  ok(rE2 === hdrE, '组1-E 负对照：明文 .jsonl 无尾换行也返回完整 header')

  // 首帧完好 + 第二帧起损坏（非 zstd 垃圾字节 / 半个 zstd magic 截断）→ 仍返回完整首行
  const fGarbage = path.join(dir, 'tail-garbage.jsonl.zstd')
  writeFileSync(fGarbage, Buffer.concat([frameB0, Buffer.from('NOT-A-ZSTD-FRAME-TRAILING-GARBAGE'.repeat(10000))]))
  const rGarbage = await engine.readFirstLine(fGarbage)
  ok(rGarbage === hdrB, '组1-多帧隔离：首帧完好 + 后续非 zstd 垃圾字节 → 仍返回完整首行')

  const halfFrame = zframe({ type: 'event', data: 'partial frame that gets truncated' }).subarray(0, 7)
  const fHalf = path.join(dir, 'tail-half-frame.jsonl.zstd')
  writeFileSync(fHalf, Buffer.concat([frameB0, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x04]), halfFrame]))
  const rHalf = await engine.readFirstLine(fHalf)
  ok(rHalf === hdrB, '组1-多帧隔离：首帧完好 + 后续损坏的半个 zstd 帧（magic 开头但截断）→ 仍返回完整首行')

  // M4 专项双保险：① zstdDecompressSync 调用计数（任何换行布局都抓得住）② 首帧无尾换行 + 次帧短文本不超长
  const fCount = path.join(dir, 'm4-count.jsonl.zstd')
  writeFileSync(fCount, Buffer.concat([frameB0, ...Array.from({ length: 5 }, (_, k) => zframe({ type: 'ev', k }))]))
  const mCount = await measureReadFirstLine(engine, fCount)
  ok(mCount.line === hdrB && mCount.zCalls === 1 && mCount.zInBytes === frameB0.length,
    'M4 判别①：多帧正常文本只触发 1 次 zstdDecompressSync（若 maxFrames 被放大则调用次数 > 1；got=' + mCount.zCalls + '）')

  const m4Hdr = JSON.stringify({ type: 'session', cwd: 'D:/m4-exact-first-only', pad: 'p'.repeat(4000) })
  const m4f0 = zframe(m4Hdr, false) // 故意不加尾换行
  const fM4 = path.join(dir, 'm4-no-newline.jsonl.zstd')
  writeFileSync(fM4, Buffer.concat([m4f0, zframe('INJECTED_SECOND_FRAME_SENTINEL_XYZ')]))
  const rM4 = await engine.readFirstLine(fM4)
  ok(rM4 === m4Hdr,
    'M4 判别②：首帧无尾换行（远小于 256 KiB）+ 次帧短文本 → 返回值严格只含首帧内容、不混入第二帧也不被截空（len=' + (rM4 && rM4.length) + ' want=' + m4Hdr.length + '）')

  // 组 1 负路径：全部返回 ''，不抛错、不卡死、读取字节 ≤ 256 KiB 上限
  const negCases = []
  const fBadMagic = path.join(dir, 'neg-bad-magic.jsonl.zstd')
  writeFileSync(fBadMagic, Buffer.from('THIS-IS-NOT-ZSTD-MAGIC-0123456789abcdef', 'utf8'))
  negCases.push([fBadMagic, '坏 magic（非 0xFD2FB528）'])

  const f3 = path.join(dir, 'neg-3bytes.jsonl.zstd')
  writeFileSync(f3, Buffer.from([0x28, 0xb5, 0x2f]))
  negCases.push([f3, '只有 3 字节超短文件'])

  const fEmpty = path.join(dir, 'neg-empty.jsonl.zstd')
  writeFileSync(fEmpty, Buffer.alloc(0))
  negCases.push([fEmpty, '0 字节空文件'])

  const fTrunc = path.join(dir, 'neg-trunc-half-frame.jsonl.zstd')
  writeFileSync(fTrunc, frameC0.subarray(0, Math.floor(frameC0.length / 2)))
  negCases.push([fTrunc, '截断到一半的首帧（无任何完整帧）'])

  // 首帧压缩后 > 256 KiB
  const hdrHugeComp = JSON.stringify({ type: 'session', cwd: 'D:/neg/huge-comp', pad: randomBytes(300 * 1024).toString('base64') })
  const bufHugeComp = zframe(hdrHugeComp)
  const fHugeComp = path.join(dir, 'neg-huge-comp.jsonl.zstd')
  writeFileSync(fHugeComp, bufHugeComp)
  ok(bufHugeComp.length > 256 * 1024, '组1 负路径前提：首帧压缩后 ' + bufHugeComp.length + ' B > 256 KiB')
  negCases.push([fHugeComp, '首帧压缩后超 256 KiB'])

  // 首帧压缩后 < 256 KiB 但解压后 > 256 KiB（触发 maxOutputLength 限制）
  const hdrHugeOut = JSON.stringify({ type: 'session', cwd: 'D:/neg/huge-out', pad: randomBytes(220 * 1024).toString('base64') })
  const bufHugeOut = zframe(hdrHugeOut)
  const fHugeOut = path.join(dir, 'neg-huge-out.jsonl.zstd')
  writeFileSync(fHugeOut, bufHugeOut)
  ok(bufHugeOut.length < 256 * 1024 && Buffer.byteLength(hdrHugeOut) > 256 * 1024,
    '组1 负路径前提：首帧压缩后 ' + bufHugeOut.length + ' B < 256 KiB 但解压后 > 256 KiB')
  negCases.push([fHugeOut, '首帧解压后超 256 KiB 输出预算'])

  negCases.push([path.join(dir, 'does-not-exist.jsonl.zstd'), '不存在的文件'])

  for (const [fp, label] of negCases) {
    try {
      const m = await measureReadFirstLine(engine, fp)
      ok(m.threw === null && m.line === '', '组1 负路径：' + label + ' 返回 "" 且不抛错（got len=' + (m.line && m.line.length) + '）')
      ok(m.totalReadBytes <= 256 * 1024, '组1 负路径有界：' + label + ' 读取字节数 ≤ 256 KiB（got=' + m.totalReadBytes + '）')
    } catch (e) {
      ok(false, '组1 负路径：' + label + ' 测量未抛异常：' + ((e && e.message) || e))
    }
  }
  // 目录路径负路径不抛错
  const dirAsZstd = path.join(dir, 'fake-dir.jsonl.zstd')
  mkdirSync(dirAsZstd, { recursive: true })
  let dirThrew = false, dirRes = null
  try { dirRes = await engine.readFirstLine(dirAsZstd) } catch (_) { dirThrew = true }
  ok(!dirThrew && typeof dirRes === 'string', '组1 负路径：目录伪装成 .zstd 路径不抛错、返回字符串')
}

function runElectronChildCheck(home) {
  console.log('\n== 组 1b：DSH Desktop 内置 Node 24.22.3（Electron 子进程）实测 ==')
  const electronExe = 'G:/dsh_desktop/DeepSeek Harness.exe'
  if (!existsSync(electronExe)) {
    console.log('  SKIP：本机不存在 Electron 路径 ' + electronExe + '（跳过 24.22.3 子进程实测）')
    return
  }
  const scriptDir = path.join(TMP_ROOT, 'electron-script')
  const dataDir = path.join(TMP_ROOT, 'electron-data')
  mkdirSync(scriptDir, { recursive: true })
  mkdirSync(path.join(dataDir, 'dsh-home', 'sessions'), { recursive: true })
  const childScript = path.join(scriptDir, 'child.mjs')
  const childCode = [
    "import fs from 'node:fs'"
    ,"import fsp from 'node:fs/promises'"
    ,"import path from 'node:path'"
    ,"import { createRequire } from 'node:module'"
    ,"import { randomBytes } from 'node:crypto'"
    ,"import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'"
    ,"const dataDir = process.argv[2]"
    ,"process.env.DSH_HOME = path.join(dataDir, 'dsh-home')"
    ,"const { MemoryEngine } = await import('file:///D:/dsh-auto-memory/tests/lib/audit-engine.mjs')"
    ,"const engine = new MemoryEngine()"
    ,"const hdr = JSON.stringify({ type: 'session', cwd: 'D:/electron-24223/first-frame' })"
    ,"const f0 = zstdCompressSync(Buffer.from(hdr + '\\n'))"
    ,"const parts = [f0]"
    ,"for (let i = 0; i < 49; i++) parts.push(zstdCompressSync(randomBytes(80 * 1024)))"
    ,"const file = path.join(dataDir, 'big-50-frames.jsonl.zstd')"
    ,"fs.writeFileSync(file, Buffer.concat(parts))"
    ,"const fileSize = fs.statSync(file).size"
    ,"// 旧法：readFile + zstdDecompressSync"
    ,"const oldRf = await fsp.readFile(file)"
    ,"const oldDec = zstdDecompressSync(oldRf)"
    ,"// 新法：readFirstLine（带 FileHandle.read + readFile + zstdDecompressSync 三重计量）"
    ,"const req = createRequire(import.meta.url)"
    ,"const fspCjs = req('node:fs/promises')"
    ,"const zc = req('node:zlib')"
    ,"const fh = await fsp.open(file, 'r')"
    ,"const proto = Object.getPrototypeOf(fh)"
    ,"await fh.close()"
    ,"const oRf = fspCjs.readFile, oRd = proto.read, oZ = zc.zstdDecompressSync"
    ,"let rfCalls = 0, rfBytes = 0, fdBytes = 0, zCalls = 0, zIn = 0, zOut = 0"
    ,"fspCjs.readFile = async (...a) => { const r = await oRf(...a); if (String(a[0]) === file) { rfCalls++; rfBytes += r.length } return r }"
    ,"proto.read = async function(...a) { const r = await oRd.apply(this, a); if (r && r.bytesRead) fdBytes += r.bytesRead; return r }"
    ,"zc.zstdDecompressSync = (...a) => { const r = oZ(...a); zCalls++; zIn += a[0].length; zOut += r.length; return r }"
    ,"req('node:module').syncBuiltinESMExports()"
    ,"let newLine = null, newThrew = null"
    ,"try { newLine = await engine.readFirstLine(file) } catch (e) { newThrew = String(e) }"
    ,"finally { fspCjs.readFile = oRf; proto.read = oRd; zc.zstdDecompressSync = oZ; req('node:module').syncBuiltinESMExports() }"
    ,"// M4 判别：Electron 子进程内同样检查 zstdDecompressSync 只调 1 次"
    ,"process.stdout.write('@@JSON@@' + JSON.stringify({ version: process.version, fileSize, hdr, frame0Len: f0.length, oldReadBytes: oldRf.length, oldOutBytes: oldDec.length, rfCalls, rfBytes, fdBytes, totalReadBytes: rfBytes + fdBytes, zCalls, zIn, zOut, newLine, newThrew }))"
  ].join('\n')
  writeFileSync(childScript, childCode, 'utf8')
  // 注意：变异子进程也透传 DAM_AUDIT_ENGINE_SOURCE（由 audit-engine.mjs 原生读取）
  const r = spawnSync(electronExe, [childScript, dataDir], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (r.status !== 0) {
    ok(false, 'Electron 24.22.3 子进程正常退出（status=' + r.status + ' stderr=' + String(r.stderr || '').slice(0, 300) + '）')
    return
  }
  const idx = String(r.stdout || '').indexOf('@@JSON@@')
  ok(idx >= 0, 'Electron 子进程输出结构化结果标记（got stdout tail=' + String(r.stdout || '').slice(-120) + '）')
  if (idx < 0) return
  let j
  try { j = JSON.parse(String(r.stdout).slice(idx + 8)) } catch (e) { ok(false, 'Electron JSON 可解析：' + e.message); return }
  eq(j.version, 'v24.22.3', 'Electron 子进程确认为 Desktop 内置 Node v24.22.3')
  ok(j.oldReadBytes === j.fileSize && j.fileSize > 3 * 1024 * 1024,
    '24.22.3 旧法对照：readFile 读入整个文件 ' + j.oldReadBytes + ' B')
  ok(j.oldOutBytes > j.zOut * 1000,
    '24.22.3 运行时特性实证：zstdDecompressSync(整文件) 同步解完所有拼接帧，输出 ' + j.oldOutBytes + ' B（首帧自身输出仅 ' + j.zOut + ' B）')
  ok(j.newThrew === null && j.newLine === j.hdr,
    '24.22.3 新法正确性：readFirstLine 返回完整正确首行（got=' + String(j.newLine).slice(0, 80) + '）')
  ok(j.rfCalls === 0 && j.totalReadBytes > 0 && j.totalReadBytes <= 16 * 1024,
    '24.22.3 新法有界 I/O 铁证：readFirstLine 仅读取 ' + j.totalReadBytes + ' B（≤ 16 KiB），旧法读取 ' + j.oldReadBytes + ' B')
  ok(j.zCalls === 1 && j.zIn === j.frame0Len,
    '24.22.3 只解首帧铁证：zstdDecompressSync 仅调用 1 次、输入 ' + j.zIn + ' B、输出 ' + j.zOut + ' B（旧法输出 ' + j.oldOutBytes + ' B）')
}

async function runGroup2() {
  console.log('\n== 组 2：工作区发现全路径、#102 保护、降级覆盖提示与活读 cap ==')
  const home = useIsolatedHome('g2')
  const sessions = path.join(home, 'sessions')
  // 先造 25 个（供 cap=2 用），随后扩到 35 个（供全量发现与 cap=2 重测用）
  const first = writeSessionTree(sessions, 25, { newestIndex: 24, newestSlug: 'zzz-latest-25', newestCwd: 'D:/i618-g2/zzz-latest-25' })
  const engine = new MemoryEngine()
  engine.config.workspaceDiscoverMax = 2
  const rCap2 = await engine.discoverWorkspaces()
  ok(Array.isArray(rCap2) && rCap2.length === 2 && rCap2[0] === first.newestCwd,
    '组2：cap=2、25 个 cwd、最新 mtime 目录排在遍历最后（zzz-latest-25）→ 仍排第一（got=' + JSON.stringify(rCap2) + '）')
  ok(rCap2.discoveryMeta && rCap2.discoveryMeta.omitted === 23,
    '组2：cap=2 时 omitted === 25 - 2 = 23（got=' + (rCap2.discoveryMeta && rCap2.discoveryMeta.omitted) + '）')
  ok(rCap2.discoveryMeta && rCap2.discoveryMeta.notice.includes('[降级]') && rCap2.discoveryMeta.total === 25,
    '组2：cap=2 时 discoveryMeta.total=25 且 notice 含 [降级]')
  ok(!Object.keys(rCap2).includes('discoveryMeta'), '组2：discoveryMeta 为非枚举属性，不污染数组展开/JSON 序列化')

  // 再追加 10 个较旧的 cwd（mtimes 更小），凑满 35 个不同 cwd
  const baseOld = Date.now() - 14_400_000
  for (let i = 25; i < 35; i++) {
    const dir = path.join(sessions, 'ws-' + String(i).padStart(3, '0'), 'sess-' + i)
    mkdirSync(dir, { recursive: true })
    const fp = path.join(dir, 'session.v4.jsonl.zstd')
    writeFileSync(fp, zframe({ type: 'session', cwd: 'D:/i618-g2/ws-' + String(i).padStart(3, '0') }))
    utimesSync(fp, new Date(baseOld + i * 1000), new Date(baseOld + i * 1000))
  }
  engine.config.workspaceDiscoverMax = 100
  const r100 = await engine.discoverWorkspaces({ force: true }) // 绕过前一步 25-cwd 的 TTL 快照，真扫新增的 10 个目录
  ok(Array.isArray(r100) && r100.length === 35 && new Set(r100).size === 35 && r100.includes(first.newestCwd) && r100.includes('D:/i618-g2/ws-030') && r100.includes('D:/i618-g2/ws-034'),
    '组2 #102 保护：cap 足够（100）时 35 个 cwd 全部发现，第 31+ 个不丢（got=' + (r100 && r100.length) + '）')
  ok(r100.discoveryMeta && r100.discoveryMeta.omitted === 0 && r100.discoveryMeta.skipped === 0 && r100.discoveryMeta.notice === '',
    '组2 负路径：cap 充足且 0 跳过 → omitted=0、notice 为空字符串（不滥报降级）')
  ok(r100[0] === first.newestCwd, '组2：全量排序按 mtime 降序，最新 cwd 仍居首')

  for (const bad of ['not-a-number', 0, -5, NaN, Infinity]) {
    engine.config.workspaceDiscoverMax = bad
    const rb = await engine.discoverWorkspaces()
    ok(rb.discoveryMeta && rb.discoveryMeta.cap === 200 && rb.length === 35,
      '组2 负路径：cap=' + String(bad) + '（非正数/非有限数）回落 200 不抛 NaN（got cap=' + (rb.discoveryMeta && rb.discoveryMeta.cap) + '）')
  }

  // 活读 cap：TTL 内改 workspaceDiscoverMax 无需重扫即可按新 cap 裁剪视图
  engine.config.workspaceDiscoverMax = 5
  const view5 = await engine.discoverWorkspaces()
  engine.config.workspaceDiscoverMax = 12
  const view12 = await engine.discoverWorkspaces()
  ok(view5.length === 5 && view12.length === 12 && view12.discoveryMeta.omitted === 35 - 12,
    '组2 活读 cap：TTL 缓存内把 cap 从 5 改成 12，视图立即按 12 裁剪且 omitted=23（视图裁剪自完整快照）')

  // 真 recall 在 omitted>0 且跨工作区搜索零命中时输出 [降级]；无省略时不输出（负对照防恒真）
  const homeRec = useIsolatedHome('g2-recall')
  const rec = makeMinimalRecallEngine(homeRec)
  rec.config.workspaceDiscoverMax = 2
  rec._wsCache = undefined
  rec._discoverShared = undefined
  // 把同一棵 35 cwd 目录链接/复制太啰嗦，直接让 rec 使用同一个 sessions 根：
  process.env.DSH_HOME = home
  rec._wsCache = undefined
  const outDegraded = await rec.recall('zzz-never-match-618-unique-token', 8, undefined, 'all')
  ok(typeof outDegraded === 'string' && outDegraded.includes('[降级]') && outDegraded.includes('workspaceDiscoverMax=2'),
    '组2 recall 真路径：omitted>0 且跨工作区搜索零命中，输出字符串仍包含 [降级] 与 cap 说明')
  rec.config.workspaceDiscoverMax = 200
  const outFull = await rec.recall('zzz-never-match-618-unique-token', 8, undefined, 'all')
  ok(typeof outFull === 'string' && !outFull.includes('[降级]'),
    '组2 recall 负路径：cap 充足（omitted=0、skipped=0）时不输出 [降级]（防止恒真断言）')

  // workspaceOverview(force) 透传：discoveredTotal 是截断前真实发现总数 35，且带 discoveryNotice
  rec.config.workspaceDiscoverMax = 2
  const ov = await rec.workspaceOverview(undefined, true)
  ok(ov && ov.discoveredTotal === 35 && typeof ov.discoveryNotice === 'string' && ov.discoveryNotice.includes('[降级]'),
    '组2 workspaceOverview：cap=2 时 discoveredTotal=35（截断前真实总数）且返回 discoveryNotice')
  rec.config.workspaceDiscoverMax = 200
  const ovFull = await rec.workspaceOverview(undefined, true)
  ok(ovFull && ovFull.discoveredTotal === 35 && !ovFull.discoveryNotice,
    '组2 workspaceOverview 负路径：cap=200 时 discoveredTotal=35 且无 discoveryNotice')
}

async function runGroup3() {
  console.log('\n== 组 3：并发去重、故障恢复与缓存快照隔离 ==')
  const home = useIsolatedHome('g3')
  writeSessionTree(path.join(home, 'sessions'), 8, { newestSlug: 'zzz-g3' })

  // ① 5 并发只扫 1 次
  {
    const e = new MemoryEngine()
    let scans = 0
    const realScan = e._discoverWorkspacesScan.bind(e)
    e._discoverWorkspacesScan = async () => { scans++; await new Promise((r) => setTimeout(r, 40)); return realScan() }
    const rs = await Promise.all(Array.from({ length: 5 }, () => e.discoverWorkspaces()))
    eq(scans, 1, '组3-①：5 个并发 discoverWorkspaces() 底层 _discoverWorkspacesScan 恰好执行 1 次（got=' + scans + '）')
    ok(rs.every((r) => Array.isArray(r) && r.length === 8 && r[0] === rs[0][0]), '组3-①：5 个并发调用全部拿到一致完整结果')
  }

  // ② 故障恢复：首次扫描抛错 → reject、_discoverShared 清空、_wsCache 不污染、第二次正常重扫成功
  {
    const e = new MemoryEngine()
    eq(e._wsCache, undefined, '组3-② 前置：初始 _wsCache 为空')
    let calls = 0
    const realScan = e._discoverWorkspacesScan.bind(e)
    e._discoverWorkspacesScan = async () => {
      calls++
      if (calls === 1) throw new Error('I618-SIMULATED-SCAN-FAILURE')
      return realScan()
    }
    let firstRejected = false, errMsg = ''
    try { await e.discoverWorkspaces() } catch (err) { firstRejected = true; errMsg = String(err && err.message) }
    ok(firstRejected && errMsg.includes('I618-SIMULATED-SCAN-FAILURE'), '组3-②：首次扫描抛错时 discoverWorkspaces() 如实 reject（不吞错也不死锁）')
    ok(e._discoverShared === undefined, '组3-②：异常后 _discoverShared 已被 finally 清空（got=' + String(e._discoverShared) + '）')
    ok(!e._wsCache || !e._wsCache.snapshot, '组3-②：失败的扫描不写入 _wsCache.snapshot')
    const second = await e.discoverWorkspaces()
    ok(Array.isArray(second) && second.length === 8 && calls === 2 && e._discoverShared === undefined && !!e._wsCache,
      '组3-② 恢复：紧接着第二次调用正常重扫成功并写入缓存（calls=' + calls + ', len=' + (second && second.length) + '）')
    // 并发故障恢复：在飞 Promise reject 后，所有共享者都拿到 reject，后续调用仍能恢复
    const e2 = new MemoryEngine()
    let c2 = 0
    const real2 = e2._discoverWorkspacesScan.bind(e2)
    e2._discoverWorkspacesScan = async () => { c2++; await new Promise((r) => setTimeout(r, 10)); if (c2 === 1) throw new Error('boom-batch'); return real2() }
    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => e2.discoverWorkspaces()))
    ok(settled.every((s) => s.status === 'rejected') && c2 === 1, '组3-② 并发负路径：首次失败的 5 个并发共享者全部 reject 且只扫了 1 次（c2=' + c2 + '）')
    const after = await e2.discoverWorkspaces()
    ok(Array.isArray(after) && after.length === 8 && c2 === 2 && e2._discoverShared === undefined, '组3-② 并发恢复：批失败后下一次调用成功重扫')
  }

  // ③ 缓存快照隔离：pop/push/splice 返回数组不改变 TTL 内后续读取
  {
    const e = new MemoryEngine()
    let scans = 0
    const realScan = e._discoverWorkspacesScan.bind(e)
    e._discoverWorkspacesScan = async () => { scans++; return realScan() }
    const a1 = await e.discoverWorkspaces()
    const snapshot0 = a1.slice()
    a1.pop()
    a1.push('D:/polluted/injected-cwd')
    a1.reverse()
    const a2 = await e.discoverWorkspaces()
    ok(scans === 1 && a2.length === 8 && a2.join('|') === snapshot0.join('|'),
      '组3-③：对返回数组 pop/push/reverse 不污染共享缓存，TTL 内再读仍为原始 8 项顺序（scanCalls=' + scans + '）')
  }
}

function buildMutants() {
  const mutDir = path.join(TMP_ROOT, 'mutants')
  mkdirSync(mutDir, { recursive: true })
  const src = readFileSync(ROOT_LIB_INDEX, 'utf8')
  const replaceOnce = (text, anchor, replacement, tag) => {
    const cnt = text.split(anchor).length - 1
    if (cnt !== 1) throw new Error('变异锚点 '+ tag + ' 期望命中 1 次，实际 ' + cnt + ' 次')
    return text.replace(anchor, replacement)
  }

  // M1：退回旧 readFile + zstdDec 整块解压实现
  const rfStart = src.indexOf('  async readFirstLine(p) {')
  const rfEnd = src.indexOf('  /** 按当前 workspaceDiscoverMax', rfStart)
  if (rfStart < 0 || rfEnd < 0) throw new Error('找不到 readFirstLine 起止锚点')
  const legacyRf = [
    '  async readFirstLine(p) {',
    "    if (p.endsWith('.zstd')) {",
    "      if (!zstdDec) return ''",
    '      try {',
    '        const buf = await readFile(p)',
    "        const text = zstdDec(buf).toString('utf8')",
    "        const i = text.indexOf('\\n')",
    '        return i >= 0 ? text.slice(0, i) : text',
    "      } catch (_) { return '' }",
    '    }',
    '    return new Promise((resolve) => {',
    "      const rs = createReadStream(p, { encoding: 'utf8' })",
    "      let buf = ''",
    "      rs.on('data', (chunk) => {",
    '        buf += chunk',
    "        const i = buf.indexOf('\\n')",
    '        if (i >= 0) { rs.destroy(); resolve(buf.slice(0, i)) }',
    '      })',
    "      rs.on('end', () => resolve(buf))",
    "      rs.on('error', () => resolve(''))",
    '    })',
    '  }',
    '',
  ].join('\n')
  const m1Path = path.join(mutDir, 'mut-m1-legacy-readfile-zstddec.mjs')
  writeFileSync(m1Path, src.slice(0, rfStart) + legacyRf + src.slice(rfEnd), 'utf8')

  // M2：恢复遍历提前停（out.size >= 10 即提前 return，最新 cwd 在遍历最后必被漏掉）
  const m2Anchor = '        files.push(path.join(dir, en.name))'
  const m2Text = replaceOnce(src, m2Anchor, '        if (files.length >= 10) return\n        files.push(path.join(dir, en.name))', 'M2')
  const m2Path = path.join(mutDir, 'mut-m2-early-walk-stop.mjs')
  writeFileSync(m2Path, m2Text, 'utf8')

  // M3：去掉 _discoverShared 复用（每次都新建 scanPromise）
  const m3Text = replaceOnce(src, '    let shared = this._discoverShared', '    let shared = undefined // MUTANT M3: no in-flight sharing', 'M3')
  const m3Path = path.join(mutDir, 'mut-m3-no-inflight-dedup.mjs')
  writeFileSync(m3Path, m3Text, 'utf8')

  // M4：把 decodeZstdFramesHead 的 maxFrames 从 1 改成 8192（尝试多帧）
  const m4Text = replaceOnce(src, 'decodeZstdFramesHead(prefix.subarray(0, n), 1, LIMIT, info)', 'decodeZstdFramesHead(prefix.subarray(0, n), 8192, LIMIT, info)', 'M4')
  const m4Path = path.join(mutDir, 'mut-m4-multiframe-8192.mjs')
  writeFileSync(m4Path, m4Text, 'utf8')

  return [
    { id: 'M1', desc: '退回旧 readFile + zstdDec 整块解压', path: m1Path },
    { id: 'M2', desc: '恢复遍历 out.size 提前停止', path: m2Path },
    { id: 'M3', desc: '去掉 _discoverShared 复用', path: m3Path },
    { id: 'M4', desc: 'decodeZstdFramesHead maxFrames 1 → 8192', path: m4Path },
  ]
}

function runMutationChecks() {
  console.log('\n== 组 4：变异验证（临时副本 + DAM_AUDIT_ENGINE_SOURCE，不动共享 lib/index.js）==')
  const mutants = buildMutants()
  const selfPath = path.resolve('D:/dsh-auto-memory/tests/smoke/smoke-test-issue618-zstd-head-discovery.mjs')
  let caught = 0
  for (const m of mutants) {
    const r = spawnSync(process.execPath, [selfPath], {
      env: { ...process.env, DAM_AUDIT_ENGINE_SOURCE: m.path, I618_CHILD_MUTATION: '1', I618_SKIP_ELECTRON: '1' },
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 32 * 1024 * 1024,
    })
    const out = String(r.stdout || '') + String(r.stderr || '')
    const failedLines = out.split(/\r?\n/).filter((l) => l.includes('  FAIL ')).map((l) => l.replace(/^\s*FAIL\s+/, ''))
    if (r.status !== 0 && failedLines.length > 0) {
      caught++
      ok(true, m.id + ' CAUGHT（exit=' + r.status + '，' + m.desc + '）变红用例数=' + failedLines.length)
      for (const fl of failedLines.slice(0, 8)) console.log('       ↳ 变红用例: ' + fl)
      if (failedLines.length > 8) console.log('       ↳ …其余 ' + (failedLines.length - 8) + ' 条见子进程输出')
    } else {
      ok(false, m.id + ' SURVIVED / 异常失败（' + m.desc + '），exit=' + r.status + ' failedLines=' + failedLines.length + ' outTail=' + out.slice(-500))
    }
  }
  eq(caught, mutants.length, '组4 汇总：4/4 变异全部 CAUGHT（got=' + caught + '）')
}

let suiteError = null
try {
  await runGroup1(useIsolatedHome('g1'))
  if (!process.env.I618_SKIP_ELECTRON) runElectronChildCheck(homeAtStart)
  await runGroup2()
  await runGroup3()
  // 只有当本进程不是「被父进程作为变异副本子进程跑行为断言」时，才执行组 4 变异测试，避免递归派生
  if (!process.env.I618_CHILD_MUTATION && !process.env.DAM_AUDIT_ENGINE_SOURCE) {
    runMutationChecks()
  }
} catch (e) {
  suiteError = e
  ok(false, '套件执行未捕获异常：' + ((e && e.stack) || e))
} finally {
  const libShaAtEnd = sha256Of(readFileSync(ROOT_LIB_INDEX))
  ok(libShaAtEnd === LIB_SHA_AT_START, '共享 lib/index.js 未被污染：SHA256 前后一致（' + libShaAtEnd.slice(0, 16) + '…）')
  try { rmSync(TMP_ROOT, { recursive: true, force: true }) } catch (_) {}
}

console.log('\n== smoke-test-issue618-zstd-head-discovery 结果 == PASS ' + pass + ' / FAIL ' + fail + (failures.length ? '\n失败清单：\n - ' + failures.join('\n - ') : ''))
if (suiteError || fail > 0) process.exit(1)
process.exit(0)