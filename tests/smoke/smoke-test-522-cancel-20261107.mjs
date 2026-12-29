#!/usr/bin/env node
/** Scoped cancellation and preflight with the production continuation methods. */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = await mkdtemp(path.join(tmpdir(), 'dam-522-cancel-'))
process.env.DSH_HOME = home
const { MemoryEngine, flushDiagnostics } = await import('../lib/audit-engine.mjs')

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture(sessionId) {
  const engine = new MemoryEngine()
  // 第二组（显式回滚兼容）：显式 legacy_ritual 保留原 prompt 预检、仪式与通知契约；
  // 默认 compact_card 的新契约在下方独立用例中验证。
  engine.config.continueDeliveryMode = 'legacy_ritual'
  const edgeAt = 51
  const calls = []
  engine.config.autoContinueEnabled = true
  engine.config.handoffEnabled = false
  engine._autoContState = { armed: { sessionId, edgeAt } }
  engine._sessionController = {
    cancel: async () => { calls.push('cancel-source') },
    create: async () => { calls.push('create'); return { sessionId: 'session-successor' } },
    prompt: async () => { calls.push('prompt') },
  }
  engine.buildContinueCarry = async sid => {
    calls.push('prepare')
    assert.equal(engine.isContinuedSession(sid), true, 'material preparation follows ownership')
    return { ok: true, prevSessionId: sid, carryText: 'isolated source', ws: home }
  }
  engine.inheritPermissionForContinue = async () => ({ ok: true, preset: 'workspace-write' })
  return { engine, edgeAt, calls }
}

try {
  {
    const sid = 'session-preflight'
    const { engine, edgeAt, calls } = fixture(sid)
    delete engine._sessionController.prompt
    const result = await engine.decideAutoContinue('agree', edgeAt, sid)
    assert.match(result.error, /prompt unavailable/)
    assert.deepEqual(calls, [])
    assert.equal(engine.isContinuedSession(sid), false)
    console.log('PASS missing prompt leaves material and source untouched')
  }
  {
    const sid = 'session-preparing'
    const { engine, edgeAt, calls } = fixture(sid)
    const entered = deferred(), proceed = deferred()
    const build = engine.buildContinueCarry
    engine.buildContinueCarry = async sid => { entered.resolve(); await proceed.promise; return build(sid) }
    const attempt = engine.decideAutoContinue('agree', edgeAt, sid)
    await entered.promise
    assert.equal(engine.autoContinueState(sid).canCancel, true)
    assert.equal(engine.autoContinueState('another').executing, false)
    assert.equal((await engine.decideAutoContinue('cancel', edgeAt, 'another')).cancelled, undefined)
    assert.equal((await engine.decideAutoContinue('cancel', edgeAt - 1, sid)).cancelled, undefined)
    assert.equal((await engine.decideAutoContinue('cancel', edgeAt, sid)).cancelled, true)
    assert.equal(engine._autoContState.executing, true)
    proceed.resolve()
    assert.equal((await attempt).cancelled, true)
    assert.equal((await engine.decideAutoContinue('cancel', edgeAt, sid)).cancelled, true)
    assert.deepEqual(calls, ['prepare'])
    assert.equal(engine.isContinuedSession(sid), false)
    console.log('PASS owner releases only its reservation after matching pre-create cancellation')
  }
  {
    const sid = 'session-ritual'
    const { engine, edgeAt, calls } = fixture(sid)
    const sent = deferred()
    engine.config.handoffEnabled = true
    engine._ritualPollMs = 1
    engine.handoffMaterialStamp = async () => 'same-stamp'
    engine.refreshRitualPrompt = () => 'isolated ritual'
    engine._sessionController.prompt = async () => { calls.push('ritual'); sent.resolve() }
    const attempt = engine.decideAutoContinue('agree', edgeAt, sid)
    await sent.promise
    assert.equal((await engine.decideAutoContinue('cancel', edgeAt, sid)).cancelled, true)
    assert.equal((await attempt).cancelled, true)
    assert.deepEqual(calls, ['prepare', 'cancel-source', 'ritual'])
    assert.equal(engine.isContinuedSession(sid), false)
    console.log('PASS matching cancellation stops a refresh wait before create')
  }
  {
    const sid = 'session-creating'
    const { engine, edgeAt, calls } = fixture(sid)
    const entered = deferred(), proceed = deferred()
    engine._sessionController.create = async () => { calls.push('create'); entered.resolve(); await proceed.promise; throw Error('host outcome unknown') }
    const attempt = engine.decideAutoContinue('agree', edgeAt, sid)
    await entered.promise
    assert.equal(engine.autoContinueState(sid).canCancel, false)
    assert.match((await engine.decideAutoContinue('cancel', edgeAt, sid)).error, /creation already started/)
    proceed.resolve()
    assert.equal((await attempt).continuationPending, true)
    assert.equal(engine.isContinuedSession(sid), true)
    assert.deepEqual(calls, ['prepare', 'cancel-source', 'create'])
    console.log('PASS creation uncertainty retains its claim and rejects late cancellation')
  }
  {
    const sid = 'session-delivery-rejected'
    const { engine, edgeAt } = fixture(sid)
    engine._sessionController.prompt = async () => ({ accepted: false })
    const result = await engine.decideAutoContinue('agree', edgeAt, sid)
    assert.equal(result.continuationPending, true)
    assert.equal(engine.autoContinueState(sid).pending.successorId, 'session-successor')
    assert.equal(engine.autoContinueState(sid).completed, null)
    console.log('PASS explicit host delivery rejection cannot complete the reservation')
  }
  {
    const sid = 'session-agree-replay'
    const { engine, edgeAt, calls } = fixture(sid)
    const completed = await engine.decideAutoContinue('agree', edgeAt, sid)
    assert.equal(completed.ok, true)
    assert.deepEqual(await engine.decideAutoContinue('agree', edgeAt, sid), completed)
    assert.equal((await engine.decideAutoContinue('agree', edgeAt - 1, sid)).ok, false)
    assert.equal(calls.filter(call => call === 'create').length, 1)
  console.log('PASS a matching late agreement replays the original result')
  }
  // 第一组（新默认契约）：compact_card 免 prompt 预检（可回退 followup/sc.prompt），
  // 缺 prompt 且 followup 不可用时如实报「successor followup unavailable」，不产生旧的 preflight 静默假死。
  {
    const sid = 'session-compact-default'
    const { engine, edgeAt } = fixture(sid)
    engine.config.continueDeliveryMode = 'compact_card'
    delete engine._sessionController.prompt
    const result = await engine.decideAutoContinue('agree', edgeAt, sid)
    assert.equal(result.ok, false)
    assert.match(result.error, /successor followup unavailable and sessionController\.prompt missing/)
    assert.equal(result.refreshRitual, undefined)
    console.log('PASS compact_card default skips prompt preflight and reports followup/prompt unavailability honestly')
  }
  // 第一组补充：compact_card 下 cancel 失败（stopped=error/unavailable）时防并发写入门拦截并提示 force。
  {
    const sid = 'session-compact-cancel-gate'
    const { engine, edgeAt } = fixture(sid)
    engine.config.continueDeliveryMode = 'compact_card'
    engine._sessionController.cancel = async () => { throw new Error('cancel rejected') }
    const result = await engine.decideAutoContinue('agree', edgeAt, sid)
    assert.equal(result.ok, false)
    assert.match(result.error, /已放弃本次新建窗口以防并发写入同一任务/)
    assert.match(result.error, /force: true/)
    assert.equal(engine.isContinuedSession(sid), false)
    console.log('PASS compact_card cancel-failure gate refuses concurrent successor without force')
  }
} finally {
  await flushDiagnostics()
  await rm(home, { recursive: true, force: true })
}
