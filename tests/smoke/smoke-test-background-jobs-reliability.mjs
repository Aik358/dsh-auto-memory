import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

const childDirectory = process.argv[2] === '--claim-owner' ? process.argv[3] : ''
const base = process.env.DAM_JOBS_TEST_ROOT || tmpdir()
if (!childDirectory) await mkdir(base, { recursive: true })
const root = childDirectory || await mkdtemp(path.join(base, 'dam-job-reliability-'))
const dirForPaths = (e) => (e && e._fixtureDir) ? e._fixtureDir : root
process.env.DSH_HOME = root
const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')
const nextTick = () => new Promise(resolve => setImmediate(resolve))
const result = text => ({ stopReason: 'completed', output: [{ type: 'text', text }] })
const user = { id: 'user-fixture', session: { id: 'user-fixture', header: { cwd: root }, events: [] }, ctx: { get() {} } }

function engine(dir = root) {
  const fixture = Object.create(MemoryEngine.prototype)
  Object.defineProperty(fixture, 'state', { value: {} })
  return Object.assign(fixture, {
    config: { subagentTimeoutSeconds: 240 }, configLoaded: true,
    _inflightUpgradeJobs: new Map(), _subagentInflight: 0, _ownSubagents: new WeakSet(),
    _workbenchReady: true, _workbenchParent: user, _workbenchEpoch: () => '',
    _readWorkbench: async () => ({}), wbOwnerOf: () => 'current', _wbTokenOf: () => '',
    bumpGenFor: async () => {}, resolvePaths: async () => ({ userDir: dir }),
    _subagents: {},
  })
}

if (childDirectory) {
  const claimed = await engine().claimUpgradeJobPre(user, {})
  process.on('message', () => process.disconnect())
  process.send({ ok: claimed.ok, jobId: claimed.jobId })
} else {
  const useClock = () => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date('2026-12-03T09:30:00') })
  const check = async (name, fn) => { await fn(); console.log('PASS ' + name) }
  const hosts = (e, start) => {
    let launches = 0
    e._subagents = { list: () => ['spawn'], async startActivation(spec) { launches++; return start(spec) } }
    return () => launches
  }
  const setupContext = (e) => {
    const runtime = { pendingConsolidations: [] }, writes = []
    user.session.events.length = 0
    user.session.events.push({ type: 'turn/start', data: { turn: 17 } })
    for (const role of ['user', 'assistant']) {
      user.session.events.push({ type: role + '/message', data: { message: {
        role, content: [{ type: 'text', text: ('A stable fixture sentence for ' + role + '. ').repeat(7) }],
      } } })
    }
    user.session.events.push({ type: 'turn/end', data: { turn: 17, reason: { kind: 'completed' } } })
    e._fixtureDir = root
    Object.defineProperty(e, 'autoStats', { value: { count: 0 } })
    Object.assign(e, {
      runtimeFor: () => runtime, refresh: async () => {}, memToday: () => '2026-12-03',
      _saveAutoCallState() {},
      resolvePaths: async () => ({ logPath: 'original-round-log', projectDir: dirForPaths(e), handoffDir: path.join(dirForPaths(e), 'handoff'), userDir: path.join(dirForPaths(e), 'user') }),
      async appendText(file, text) { writes.push({ file, text }); return text },
    })
    return { writes, runtime }
  }

  try {
    await check('40s only diagnoses, and the same 227s activation writes once', async () => {
      useClock()
      try {
        const e = engine(), { writes, runtime } = setupContext(e), delayed = Promise.withResolvers()
        e.config = { ...e.config, autoConsolidateWriteMode: 'inbox' }
        const launches = hosts(e, () => ({ result: delayed.promise }))
        const work = e.consolidateTurn(17, user)
        await nextTick()
        assert.equal(launches(), 1)
        mock.timers.tick(40000)
        await nextTick()
        assert.ok(runtime.consolidating)
        assert.equal(writes.length, 0)
        assert.equal(runtime.pendingConsolidations.length, 0)
        mock.timers.tick(187000)
        delayed.resolve(result('[LOG]\n- Stable fixture decision recorded once.'))
        await work
        // 判据更新（2026-12-28 防洪治理）：显式 autoConsolidateWriteMode='inbox' 仍写收件箱、不直写日报 appendText（本用例核心验证 227s 延迟只写一次+落点忠实）；
        // 默认 bound_event 无焦点时不再写 Inbox（另由 smoke-test-consolidate-no-inbox-flood 专项覆盖）。
        assert.equal(writes.length, 0, 'inbox 模式不得直写日报 appendText')
        const fsPromises = await import('node:fs/promises')
        const relFiles = await fsPromises.readdir(root, { recursive: true })
        const inboxChunks = []
        for (const rel of relFiles) {
          if (!String(rel).includes('inbox')) continue
          try { inboxChunks.push(await readFile(path.join(root, String(rel)), 'utf8')) } catch (_) {}
        }
        const inboxWritten = inboxChunks.join('\n')
        assert.match(inboxWritten, /Stable fixture decision/, '显式 inbox 模式须把该要点写入收件箱且含正文')
        // 正向反证：显式 legacy 模式仍走原 appendText 日报路径
        const eLegacy = engine(), { writes: legacyWrites } = setupContext(eLegacy)
        eLegacy.config = { subagentTimeoutSeconds: 240, autoConsolidateWriteMode: 'legacy' }
        hosts(eLegacy, () => ({ result: Promise.resolve(result('[LOG]\n- Legacy direct log fixture.')) }))
        await eLegacy.consolidateTurn(17, user)
        assert.equal(legacyWrites.length, 1, '显式 legacy 模式应直写 1 次日历志')
        assert.equal(legacyWrites[0].file, 'original-round-log')
        assert.match(legacyWrites[0].text, /Legacy direct log fixture/)
        await e.consolidateTurn(17, user)
        assert.equal(launches(), 1)
      } finally { mock.timers.reset() }
    })

    await check('hard deadline keeps the unsettled activation and stops it exactly once', async () => {
      useClock()
      try {
        const e = engine(), delayed = Promise.withResolvers()
        let cancellations = 0
        const launches = hosts(e, () => ({ result: delayed.promise,
          async dispose() { cancellations++; throw new Error('cancellation not confirmed') } }))
        const call = () => e.runSubagentOutcomePre('same task', 'auto-memory-consolidate', user)
        const first = call()
        await nextTick()
        mock.timers.tick(240000)
        assert.equal((await first).kind, 'uncertain')
        assert.equal((await call()).kind, 'uncertain')
        assert.equal(launches(), 1)
        assert.equal(cancellations, 1)
        assert.equal(e._subagentInflight, 1)
        delayed.resolve(result('fixture settled after the hard cutoff'))
        await nextTick()
        assert.equal(e._subagentInflight, 0)
        assert.equal(e._subagentPromptFlight.size, 0)
      } finally { mock.timers.reset() }
    })

    await check('a host start that returns late gets exact cancellation without replay', async () => {
      useClock()
      try {
        const e = engine(), start = Promise.withResolvers(), stop = Promise.withResolvers()
        let cancellations = 0
        const launches = hosts(e, () => start.promise)
        const call = () => e.runSubagentOutcomePre('late start', 'auto-memory-distill', user)
        const first = call()
        await nextTick()
        mock.timers.tick(240000)
        assert.equal((await first).timeoutMs, 240000)
        assert.equal((await call()).kind, 'uncertain')
        assert.equal(launches(), 1)
        start.resolve({ result: new Promise(() => {}), dispose() { cancellations++; return stop.promise } })
        await nextTick()
        assert.equal(cancellations, 1)
        assert.equal(e._subagentInflight, 1)
        stop.resolve()
        await nextTick()
        assert.equal(e._subagentInflight, 0)
        assert.equal(e._subagentPromptFlight.size, 0)
      } finally { mock.timers.reset() }
    })

    await check('runner distinguishes empty, missing receipt, rejection and error with text', async () => {
      for (const [name, make, kind] of [
        ['empty', () => ({ result: Promise.resolve({ stopReason: 'completed', output: [] }) }), 'empty'],
        ['missing', () => null, 'uncertain'],
        ['rejected', () => ({ result: Promise.reject(Object.assign(new Error('fixture failure'), { code: 'ACCOUNT_QUOTA' })) }), 'failed'],
        ['failure-with-text', () => ({ result: Promise.resolve({ ...result('discard this partial output'), stopReason: 'error' }) }), 'failed'],
        ['completed', () => ({ result: Promise.resolve(result('ordinary text')) }), 'ok'],
      ]) {
        const e = engine()
        hosts(e, make)
        const outcome = await e.runSubagentOutcomePre(name, 'auto-memory-consolidate-logs', user)
        assert.equal(outcome.kind, kind, name)
        assert.equal(outcome.text, kind === 'ok' ? 'ordinary text' : undefined)
        assert.equal(await e.runSubagent(name, 'auto-memory-consolidate-logs', user), kind === 'ok' ? 'ordinary text' : '')
      }
    })

    await check('same-engine and peer starts reuse the claim and protect snooze and stale writes', async () => {
      const dir = path.join(root, 'shared-within-process')
      const owner = engine(dir), peer = engine(dir)
      let launches = 0
      const pending = Promise.withResolvers()
      for (const e of [owner, peer]) Object.assign(e, {
        buildWorkspaceInventoryPre: async () => [], buildWorkspaceManifestPre: async () => '',
        snapshotUpgradeEvidencePre: async () => [], resolveUpgradeScopeRowsPre: () => ({ rows: [] }),
        replayUpgradePendingWritesPre: async () => {}, runSubagent: async () => { launches++; return pending.promise },
        expandUserPath: () => dir,
      })
      const [a, b, c] = await Promise.all([
        owner.startUpgradeJobPre(user, {}), owner.startUpgradeJobPre(user, {}), peer.startUpgradeJobPre(user, {}),
      ])
      assert.ok(a.ok && b.ok && c.ok)
      assert.equal(new Set([a.jobId, b.jobId, c.jobId]).size, 1)
      await nextTick()
      assert.equal(launches, 1)
      const live = await owner.readUpgradeStatePre(user)
      const stale = await peer.writeUpgradeStatePre(user, { phase: 'done' }, { expected: { jobId: 'other-id', epoch: live.epoch } })
      assert.equal(stale.dropped, true)
      await peer.writeUpgradeStatePre(user, { declined: true, at: 123 })
      assert.equal((await owner.readUpgradeStatePre(user)).phase, 'running')
      const winningEngine = owner._inflightUpgradeJobs.has(a.jobId) ? owner : peer
      const settled = await winningEngine.finishUpgradeJobPre(user, a.jobId, { phase: 'unavailable', finishedAt: 42 })
      assert.ok(settled.ok)
      pending.resolve('late duplicate fixture result')
      await nextTick()
      const final = await owner.readUpgradeStatePre(user)
      assert.equal(final.phase, 'unavailable')
      assert.equal(final.at, 123)
      assert.equal(final.declined, true)
    })

    await check('cross-process live ownership is preserved and a proven dead unstarted owner recovers', async () => {
      const dir = path.join(root, 'shared-with-peer-process')
      await mkdir(dir)
      const child = fork(fileURLToPath(import.meta.url), ['--claim-owner', dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
      const exit = once(child, 'exit')
      const e = engine(dir)
      const [claim] = await Promise.race([
        once(child, 'message'), exit.then(() => { throw new Error('child exited before claiming its fixture') }),
      ])
      try {
        assert.equal(claim.ok, true)
        const live = await e.claimUpgradeJobPre(user, {})
        assert.equal(live.reused, true)
        assert.equal(live.jobId, claim.jobId)
      } finally {
        child.send('exit')
        await exit
      }
      assert.equal((await e.upgradeJobStatusPre(user)).canStart, true)
      const recovered = await e.claimUpgradeJobPre(user, {})
      assert.equal(recovered.ok, true)
      assert.notEqual(recovered.jobId, claim.jobId)
    })

    await check('legacy, foreign, and external owners and corrupt state block claims', async () => {
      for (const [name, owner] of [
        ['legacy', undefined], ['remote', { host: 'unverified-host', pid: process.pid, dispatch: 'local' }],
        ['external', { host: hostname(), pid: 2147483647, dispatch: 'unverified' }],
      ]) {
        const dir = path.join(root, name)
        await mkdir(dir)
        const state = path.join(dir, 'upgrade-state.json')
        const bytes = JSON.stringify({ phase: 'running', epoch: 'other', jobId: 'fixture', owner })
        await writeFile(state, bytes)
        const e = engine(dir)
        const refused = await e.startUpgradeJobPre(user, {})
        assert.equal(refused.ok, false, name)
        assert.equal((await e.upgradeJobStatusPre(user)).canStart, false)
        assert.equal(await readFile(state, 'utf8'), bytes)
      }
      const dir = path.join(root, 'corrupt')
      await mkdir(dir)
      const state = path.join(dir, 'upgrade-state.json')
      await writeFile(state, '{ incomplete fixture')
      const e = engine(dir)
      assert.equal((await e.startUpgradeJobPre(user, {})).ok, false)
      assert.equal((await e.upgradeJobStatusPre(user)).phase, 'unknown')
      assert.equal(await readFile(state, 'utf8'), '{ incomplete fixture')
    })
  } finally {
    await flushDiagnostics()
    await rm(root, { recursive: true, force: true })
  }
}
