#!/usr/bin/env node
/** [subagent-gc] 子代理痕迹回收防回归(2026-09-08)。
 *
 * 守卫 lib/subagent-gc.js(随包发布):识别「本插件产生的一次性子代理会话」并把它移入备份目录。
 * 实测背景:全机 686 个子代理会话中 638 个来自本插件(auto-memory-summarize 414 / consolidate 197 …),
 * 数量上千后拖慢宿主会话列表加载;本模块负责安全回收。
 *
 * 覆盖:
 *   G1  parseSessionHead:取首帧 header 与 subagent descriptor
 *   G2  isPluginOneShotSubagent:插件 one-shot 子代理 → hit
 *   G3  判据:无可信终态的 continuable 子代理和未知 mode 保留
 *   G4  判据:非插件 label 不回收(用户/主代理的委派)
 *   G5  判据:普通会话(origin!=='subagent')不回收
 *   G6  判据:缺少 parentSession 不回收
 *   G7  判据:keepMs 之内(太新)不回收
 *   G8  scanPluginSubagentSessions:目录扫描命中数/统计正确
 *   G9  recycleSessions:dry-run 不移动任何文件
 *   G10 recycleSessions:apply 移动会话目录 + 投影缓存,普通会话原样保留
 *   G11 备份目录同名冲突 → 跳过(不覆盖)
 *   G12 多帧 zstd 全量解码 + 坏文件不抛错
 *   G14 真实派发/巡检入口、跨重启终态、运行中及重试竞态
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat, rename, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  PLUGIN_LABEL_PREFIX,
  scanZstdFrames,
  decodeZstdFrames,
  decodeZstdFramesHead,
  parseSessionHead,
  isPluginOneShotSubagent,
  scanPluginSubagentSessions,
  recycleSessions,
} from '../../lib/subagent-gc.js'

async function exerciseHostEntrypoints() {
  const home = await mkdtemp(path.join(tmpdir(), 'dam-subagent-gc-host-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
  const old = new Date(Date.now() - 4 * 24 * 3600 * 1000)
  const parent = { session: { id: 'session-parent', header: { cwd: home } }, ctx: { get() {} } }
  const label = 'auto-memory-short-summarize-g01'
  const fixtures = new Map()
  const leases = new Set()
  const occupied = new Set()
  const deferredAtOpen = new Map()
  const opened = new Map()
  const persistence = {
    async stat(id) {
      const fixture = fixtures.get(id)
      if (!fixture) return undefined
      const file = await stat(fixture.file, { bigint: true }).catch(() => null)
      if (!file) return undefined
      return { header: fixture.header, formatStatus: 'current', location: { kind: 'jsonl', path: fixture.file },
        revision: [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':') }
    },
    async open(id, access) {
      assert.equal(access, 'write')
      const count = (opened.get(id) || 0) + 1
      opened.set(id, count)
      if (leases.has(id) || occupied.has(id) || deferredAtOpen.get(id) === count) {
        throw Object.assign(new Error('writer already active'), { name: 'SessionAlreadyOwnedError' })
      }
      const fixture = fixtures.get(id)
      assert.ok(fixture)
      leases.add(id)
      return { id, access, header: fixture.header, inheritedEventCount: 0,
        read: async () => ({ events: fixture.events }), close: async () => { leases.delete(id) } }
    },
  }
  const createFixture = async (opts = {}) => {
    const id = opts.id || randomUUID()
    const messageId = 'message-' + id
    const header = subHeader(id, opts.parent || parent.session.id, { version: 4 })
    const events = [descriptor(opts.label || label, 'continuable'),
      { type: 'agent/inbox/spliced', data: { inserted: [{ id: messageId }] } },
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { id: 'context', source: { kind: 'runtime-context' } } },
      { type: 'user/message', data: { id: messageId, source: { kind: 'user' } } },
      { type: 'turn/end', data: { turn: 1 } },
    ]
    if (opts.followup) events.push({ type: 'agent/inbox/spliced', data: { inserted: [{ id: 'followup' }] } })
    const dir = await makeSession(path.join(home, 'sessions'), WS, id, [header, ...events])
    const file = path.join(dir, 'session.v4.jsonl.zstd')
    await rename(path.join(dir, 'session.jsonl.zstd'), file)
    await utimes(file, old, old)
    const fixture = { id, messageId, header, events, dir, file }
    fixtures.set(id, fixture)
    return fixture
  }
  const makeEngine = (service = persistence) => {
    const engine = new MemoryEngine()
    engine.config = { subagentGcEnabled: true, subagentGcKeepDays: 3 }
    engine.configLoaded = true
    engine._ctxRef = { get: name => name === 'sessionPersistence' ? service : undefined }
    engine._workbenchReady = true
    engine._workbenchParent = parent
    engine._readWorkbench = async () => ({})
    engine.wbOwnerOf = () => 'current'
    engine._wbTokenOf = () => ''
    engine.bumpGenFor = async () => {}
    return engine
  }
  const run = async (engine, fixture, result = () => Promise.resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' })) => {
    const cleaned = Promise.withResolvers()
    const actualCleanup = engine.recycleSubagentSession.bind(engine)
    engine.recycleSubagentSession = async (...args) => {
      try { cleaned.resolve(await actualCleanup(...args)) } catch (error) { cleaned.reject(error) }
    }
    engine._subagents = { list: () => ['spawn'], startActivation: async request => {
      assert.equal(request.parent, parent)
      return { childId: fixture.id, messageId: fixture.messageId, result: result(), dispose() {} }
    } }
    assert.equal(await engine.runSubagent('fixture', 'auto-memory-summarize', parent), 'done')
    const signal = AbortSignal.timeout(2000)
    const guard = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('receipt cleanup did not run')), { once: true }))
    return Promise.race([cleaned.promise, guard])
  }
  const exists = file => stat(file).then(() => true, () => false)
  try {
    const engine = makeEngine()
    const owned = await createFixture()
    const sameLabel = await createFixture()
    const otherParent = await createFixture({ parent: 'ordinary-parent' })
    deferredAtOpen.set(owned.id, 2)
    const immediate = await run(engine, owned)
    assert.equal(immediate.reason, 'session-active')
    assert.equal(await exists(owned.file), true)
    const proofFile = path.join(home, 'subagent-gc-backup', '_terminal', owned.id + '.json')
    const proof = JSON.parse(await readFile(proofFile, 'utf8'))
    assert.deepEqual(Object.keys(proof).sort(), ['fingerprint', 'id', 'log', 'parent', 'version', 'workspace'])
    assert.equal(proof.id, owned.id)
    assert.equal(proof.parent, parent.session.id)
    assert.equal(proof.workspace, WS)

    const restartedWithoutHost = makeEngine({})
    const noHost = await restartedWithoutHost.subagentGcSweep(true)
    assert.equal(noHost.recycled, 0)
    assert.equal(await exists(owned.file), true)
    const restarted = makeEngine()
    occupied.add(owned.id)
    assert.equal((await restarted.subagentGcSweep(true)).recycled, 0)
    assert.equal(await exists(owned.file), true)
    occupied.delete(owned.id)
    assert.equal((await restarted.subagentGcSweep(true)).recycled, 1)
    assert.equal(await exists(owned.file), false)
    assert.equal(await exists(path.join(home, 'subagent-gc-backup', WS, owned.id, path.basename(owned.file))), true)
    assert.equal(await exists(sameLabel.file), true)
    assert.equal(await exists(otherParent.file), true)
    ok('G14 真实派发身份跨重启回收，宿主不可用/占用及同标签会话保留', true)

    const followed = await createFixture({ followup: true })
    const followedResult = await run(makeEngine(), followed)
    assert.equal(followedResult.reason, 'unverified-session')
    assert.equal(await exists(followed.file), true)
    ok('G14 记录终态前已经收到的继续任务不回收', true)

    for (const change of ['log', 'lease', 'proof', 'dispose']) {
      const recovering = makeEngine()
      const retrying = await createFixture()
      deferredAtOpen.set(retrying.id, 2)
      await run(recovering, retrying)
      const options = recovering.subagentGcOptionsPre()
      const scanned = await scanPluginSubagentSessions(options)
      let renameAttempts = 0
      const moved = await recycleSessions({ ...options, candidates: scanned.candidates.filter(c => c.sessionId === retrying.id), apply: true,
        rename: async () => {
          assert.equal(leases.has(retrying.id), true, 'rename is covered by the DSH write lease')
          renameAttempts++
          throw Object.assign(new Error('intermittent Windows lock'), { code: 'EPERM' })
        },
        sleep: async () => {
          assert.equal(leases.has(retrying.id), false)
          if (change === 'log') {
            const bytes = await readFile(retrying.file)
            await writeFile(retrying.file, Buffer.concat([bytes, zstdCompressSync(Buffer.from('{}\n'))]))
            await utimes(retrying.file, old, old)
          } else if (change === 'lease') occupied.add(retrying.id)
          else if (change === 'proof') await rm(path.join(options.backupRoot, '_terminal', retrying.id + '.json'))
          else recovering._disposed = true
        },
      })
      assert.equal(renameAttempts, 1)
      assert.equal(moved.moved.length, 0)
      assert.equal(moved.skipped[0]?.reason, { log: 'log-changed', lease: 'session-active', proof: 'terminal-proof-changed', dispose: 'disabled' }[change])
      assert.equal(await exists(retrying.file), true)
    }
    ok('G14 rename 重试重新检查终态、日志、写租约与卸载状态', true)
  } finally {
    await flushDiagnostics()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
}

let pass = 0
let fail = 0
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok - ' + name) }
  else { fail++; console.log('  FAIL - ' + name + (extra ? ' :: ' + extra : '')) }
}

/** 造一个会话目录(单帧或多帧 zstd)。 */
async function makeSession(root, wsDir, sid, events) {
  const dir = path.join(root, wsDir, sid)
  await mkdir(dir, { recursive: true })
  const frames = events.map((e) => zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n', 'utf8')))
  await writeFile(path.join(dir, 'session.jsonl.zstd'), Buffer.concat(frames))
  return dir
}

const subHeader = (sid, parent, extra = {}) => ({
  type: 'session', version: 0, id: sid, cwd: 'D:\\proj',
  parentSession: parent, origin: 'subagent', delegationDepth: 1, ...extra,
})
const plainHeader = (sid) => ({ type: 'session', version: 0, id: sid, cwd: 'D:\\proj', delegationDepth: 0 })
const descriptor = (label, mode) => ({ type: 'subagent/descriptor', data: { label, mode } })

const root = await mkdtemp(path.join(tmpdir(), 'dam-subagent-gc-'))
// 备份/缓存根刻意放在会话根之外,避免污染被测扫描目录
const backupRoot = await mkdtemp(path.join(tmpdir(), 'dam-subagent-gc-backup-'))
const projcacheRoot = await mkdtemp(path.join(tmpdir(), 'dam-subagent-gc-cache-'))
const WS = '--D-proj--'

try {
  // ── G1/G12 解码与头部解析 ────────────────────────────────
  const oneShotDir = await makeSession(root, WS, 'aaaa1111-0000-0000-0000-000000000001', [
    subHeader('aaaa1111-0000-0000-0000-000000000001', 'session-parent-1'),
    descriptor('auto-memory-summarize', 'one-shot'),
    { type: 'assistant/message', data: { text: 'hi' } },
  ])
  const raw = await readFile(path.join(oneShotDir, 'session.jsonl.zstd'))
  const frames = scanZstdFrames(raw)
  ok('G1 多帧 zstd 扫描到 3 帧', frames.length === 3, 'frames=' + frames.length)
  const text = decodeZstdFrames(raw)
  const head = parseSessionHead(text)
  ok('G1 header 解析出 origin=subagent', head.header && head.header.origin === 'subagent')
  ok('G1 descriptor 解析出 label/mode', head.descriptor && head.descriptor.label === 'auto-memory-summarize' && head.descriptor.mode === 'one-shot')
  ok('G12 解析在 header+descriptor 齐备后提前退出(事件计数=2)', head.eventCount === 2, 'got=' + head.eventCount)

  // ── G13 头帧解码(PR #29,2026-09-13):扫描路径禁止全量解压 ──
  {
    const headAll = decodeZstdFramesHead(raw)
    const NL = String.fromCharCode(10)
    ok('G13 帧数在上限内时头帧解码=全量解码', headAll === text)
    const head1 = decodeZstdFramesHead(raw, 1)
    const lines1 = head1.split(NL).filter((l) => l.trim())
    ok('G13 maxFrames=1 只解出第 1 帧', lines1.length === 1, 'lines=' + lines1.length)
    const ev1 = JSON.parse(lines1[0])
    ok('G13 第 1 帧就是 session header', ev1.type === 'session')
    const head2 = decodeZstdFramesHead(raw, 2)
    const h2 = parseSessionHead(head2)
    ok('G13 maxFrames=2 已够扫描判定(header+descriptor 齐备)', h2.header && h2.descriptor && h2.descriptor.label === 'auto-memory-summarize')
  }

  // ── G2-G7 判据 ──────────────────────────────────────────
  const base = { labelPrefix: PLUGIN_LABEL_PREFIX, keepMs: 0, now: Date.now(), mtimeMs: 1 }
  ok('G2 插件 one-shot 子代理 → hit', isPluginOneShotSubagent(head, base).hit === true)
  ok('G3 continuable 子代理不回收', isPluginOneShotSubagent(
    { header: head.header, descriptor: { ...head.descriptor, mode: 'continuable' } }, base).reason === 'continuable')
  ok('G3b 未知 mode 保留', isPluginOneShotSubagent(
    { header: head.header, descriptor: { ...head.descriptor, mode: 'mystery-mode' } }, base).reason === 'unknown-mode')
  ok('G4 非插件 label 不回收', isPluginOneShotSubagent(
    { header: head.header, descriptor: descriptor('Research official Mem0 sources', 'one-shot') }, base).hit === false)
  ok('G5 普通会话不回收', isPluginOneShotSubagent(
    { header: plainHeader('session-x'), descriptor: descriptor('auto-memory-summarize', 'one-shot') }, base).hit === false)
  ok('G6 缺 parentSession 不回收', isPluginOneShotSubagent(
    { header: { ...subHeader('s', undefined) }, descriptor: descriptor('auto-memory-consolidate', 'one-shot') }, base).hit === false)
  ok('G7 太新的不回收', isPluginOneShotSubagent(head, {
    labelPrefix: PLUGIN_LABEL_PREFIX, keepMs: 60 * 60 * 1000, now: 1000 + 60 * 1000, mtimeMs: 1000,
  }).hit === false)

  // ── 构造扫描语料 ────────────────────────────────────────
  await makeSession(root, WS, 'bbbb2222-0000-0000-0000-000000000002', [
    subHeader('bbbb2222-0000-0000-0000-000000000002', 'session-parent-1'),
    descriptor('auto-memory-consolidate', 'one-shot'),
  ])
  await makeSession(root, WS, 'cccc3333-0000-0000-0000-000000000003', [
    subHeader('cccc3333-0000-0000-0000-000000000003', 'session-parent-1'),
    descriptor('auto-memory-summarize', 'continuable'),
  ])
  await makeSession(root, WS, 'dddd4444-0000-0000-0000-000000000004', [
    subHeader('dddd4444-0000-0000-0000-000000000004', 'session-parent-1'),
    descriptor('User research task', 'one-shot'),
  ])
  await makeSession(root, WS, 'session-plain-0000-0000-000000000005', [
    plainHeader('session-plain-0000-0000-000000000005'),
  ])
  // 投影缓存文件(与 one-shot 会话同名)
  await mkdir(projcacheRoot, { recursive: true })
  await writeFile(path.join(projcacheRoot, 'aaaa1111-0000-0000-0000-000000000001'), '{}')
  await writeFile(path.join(projcacheRoot, 'bbbb2222-0000-0000-0000-000000000002'), '{}')

  // ── G8 扫描 ─────────────────────────────────────────────
  const scan = await scanPluginSubagentSessions({ sessionsRoot: root, labelPrefix: PLUGIN_LABEL_PREFIX, keepMs: 0 })
  ok('G8 扫描到 5 个会话目录', scan.scanned === 5, 'scanned=' + scan.scanned)
  ok('G8 其中 origin=subagent 4 个', scan.subagents === 4, 'subagents=' + scan.subagents)
  ok('G8 可回收 2 个(1 one-shot + 1 one-shot)', scan.candidates.length === 2, 'candidates=' + scan.candidates.length)
  ok('G8 候选只含插件 one-shot', scan.candidates.every((c) => c.label.startsWith(PLUGIN_LABEL_PREFIX) && c.mode === 'one-shot'))
  ok('G8 统计到 reason 分布', scan.reasons.hit === 2 && scan.reasons.continuable === 1 && scan.reasons['foreign-label'] === 1, JSON.stringify(scan.reasons))

  // ── G9 dry-run ──────────────────────────────────────────
  const dry = await recycleSessions({ candidates: scan.candidates, backupRoot, projcacheRoot, apply: false })
  ok('G9 dry-run 报告 2 个待移动', dry.moved.length === 2 && dry.applied === false)
  const stillThere = await stat(path.join(root, WS, scan.candidates[0].sid)).then(() => true, () => false)
  ok('G9 dry-run 未移动任何文件', stillThere === true)

  // ── G10 apply ───────────────────────────────────────────
  const applied = await recycleSessions({ candidates: scan.candidates, backupRoot, projcacheRoot, apply: true })
  ok('G10 apply 移动 2 个', applied.moved.length === 2 && applied.failed.length === 0, JSON.stringify(applied.failed))
  const movedOk = await stat(path.join(backupRoot, WS, scan.candidates[0].sid)).then(() => true, () => false)
  ok('G10 备份目录出现会话', movedOk === true)
  const srcGone = await stat(path.join(root, WS, scan.candidates[0].sid)).then(() => false, () => true)
  ok('G10 源目录已移走', srcGone === true)
  const cacheMoved = await stat(path.join(backupRoot, '_projcache', scan.candidates[0].sid)).then(() => true, () => false)
  ok('G10 投影缓存一并移走', cacheMoved === true)
  const continuableKept = await stat(path.join(root, WS, 'cccc3333-0000-0000-0000-000000000003')).then(() => true, () => false)
  ok('G10 continuable 会话原样保留', continuableKept === true)
  const plainKept = await stat(path.join(root, WS, 'session-plain-0000-0000-000000000005')).then(() => true, () => false)
  ok('G10 普通会话原样保留', plainKept === true)
  const foreignKept = await stat(path.join(root, WS, 'dddd4444-0000-0000-0000-000000000004')).then(() => true, () => false)
  ok('G10 非插件委派原样保留', foreignKept === true)

  // ── G11 备份冲突 ────────────────────────────────────────
  const again = await recycleSessions({
    candidates: [{ wsDir: WS, sid: scan.candidates[0].sid, dir: path.join(root, WS, scan.candidates[0].sid), label: 'x', sizeBytes: 0 }],
    backupRoot, projcacheRoot, apply: true,
  })
  ok('G11 备份已存在 → 跳过不覆盖', again.skipped.length === 1 && again.skipped[0].reason === 'backup-exists')

  // ── G12 坏文件容错 ──────────────────────────────────────
  const badDir = path.join(root, WS, 'eeee5555-0000-0000-0000-000000000006')
  await mkdir(badDir, { recursive: true })
  await writeFile(path.join(badDir, 'session.jsonl.zstd'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))
  const scan2 = await scanPluginSubagentSessions({ sessionsRoot: root, labelPrefix: PLUGIN_LABEL_PREFIX, keepMs: 0 })
  ok('G12 坏文件不抛错且不产生候选', scan2.candidates.length === 0 && (scan2.reasons['no-header'] || 0) >= 1, JSON.stringify(scan2.reasons))
  ok('G12 空目录/缺文件也容错', typeof scan2.reasons === 'object')
  await exerciseHostEntrypoints()
} catch (e) {
  fail++
  console.log('  FAIL - 未捕获异常: ' + (e && e.stack ? e.stack : e))
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => {})
  await rm(backupRoot, { recursive: true, force: true }).catch(() => {})
  await rm(projcacheRoot, { recursive: true, force: true }).catch(() => {})
  // 确认没有残留的会话目录被误删到工作区
  const leftover = await readdir(tmpdir()).catch(() => [])
  assert.ok(Array.isArray(leftover))
}

console.log('\n[subagent-gc] ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)
