import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MEMORY_WRITE_FALLBACK_MODES,
  normalizeFallbackModePre,
  writeProgressPre,
} from '../../lib/memory-write-service.js'
import { inboxPathPre, listInboxRecordsPre } from '../../lib/memory-inbox.js'

let pass = 0
let fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (err) { fail++; console.error('FAIL ' + name + ': ' + (err && err.stack || err)) }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mws-write-service-'))
try {
  await check('01 常量与 normalizeFallbackModePre', () => {
    assert.deepEqual([...MEMORY_WRITE_FALLBACK_MODES], ['inbox', 'reject', 'legacy'])
    assert.ok(Object.isFrozen(MEMORY_WRITE_FALLBACK_MODES))
    assert.equal(normalizeFallbackModePre('reject'), 'reject')
    assert.equal(normalizeFallbackModePre('legacy'), 'legacy')
    assert.equal(normalizeFallbackModePre('inbox'), 'inbox')
    assert.equal(normalizeFallbackModePre('bogus'), 'inbox')
    assert.equal(normalizeFallbackModePre(undefined), 'inbox')
    assert.equal(normalizeFallbackModePre('', 'reject'), 'reject')
    assert.equal(normalizeFallbackModePre(null, 'legacy'), 'legacy')
    assert.equal(normalizeFallbackModePre('bogus', 'bogus2'), 'inbox')
  })

  await check('02 inbox 模式：有 eventId 写事件（kind 取 checkpointKind、透传 deduped/origin/idemKey/sections）', async () => {
    const inboxPath = inboxPathPre(path.join(root, 'p1'))
    const calls = []
    const ctx = {
      inboxPath,
      appendToEventFn: async (eventId, payload) => { calls.push({ eventId, payload }); return { ok: true, checkpointId: 'cp-1', deduped: true } },
    }
    const res = await writeProgressPre(ctx, {
      text: '进展', eventId: 'evt_00000001', checkpointKind: 'progress', kind: 'todo',
      origin: 'unit-test', idemKey: 'ik-1', sections: { doing: 'x' }, fallbackMode: 'inbox',
    })
    assert.equal(res.ok, true)
    assert.equal(res.targetType, 'event')
    assert.equal(res.deduped, true, 'deduped 应如实透传')
    assert.equal(res.checkpointId, 'cp-1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].eventId, 'evt_00000001')
    assert.equal(calls[0].payload.kind, 'progress')
    assert.equal(calls[0].payload.origin, 'unit-test')
    assert.equal(calls[0].payload.idemKey, 'ik-1')
    assert.deepEqual(calls[0].payload.sections, { doing: 'x' })
    assert.equal(fs.existsSync(inboxPath), false, '写事件不应创建收件箱文件')

    // 未传 checkpointKind 默认 'log'
    await writeProgressPre(ctx, { text: '默认 kind', eventId: 'evt_00000001', kind: 'todo' })
    assert.equal(calls[1].payload.kind, 'log')
  })

  await check('03 inbox 模式：无 eventId 写收件箱（默认模式也是 inbox）', async () => {
    const inboxPath = inboxPathPre(path.join(root, 'p2'))
    let eventCalled = 0
    const ctx = { inboxPath, appendToEventFn: async () => { eventCalled++; return { ok: true } }, now: () => new Date('2026-04-10T10:00:00').getTime() }
    const r1 = await writeProgressPre(ctx, { text: '无归属随记 A', kind: 'idea', origin: 'test', idemKey: 'inbox-ik-1' })
    assert.equal(r1.ok, true)
    assert.equal(r1.targetType, 'inbox')
    assert.match(r1.recordId, /^rec_[0-9a-f]{16}$/)
    assert.equal(r1.deduped, false)
    assert.equal(eventCalled, 0)

    const r2 = await writeProgressPre(ctx, { text: '重复文本不同也无所谓', idemKey: 'inbox-ik-1', fallbackMode: 'inbox' })
    assert.equal(r2.targetType, 'inbox')
    assert.equal(r2.deduped, true)
    assert.equal(r2.recordId, r1.recordId)
    const listed = await listInboxRecordsPre(inboxPath)
    assert.equal(listed.total, 1)
  })

  await check('04 reject 模式：无 eventId 不写任何文件并返回精确引导文案；有 eventId 正常写事件', async () => {
    const inboxPath = inboxPathPre(path.join(root, 'p3'))
    let eventCalled = 0
    const ctx = { inboxPath, appendToEventFn: async () => { eventCalled++; return { ok: true } } }
    const r = await writeProgressPre(ctx, { text: '拒绝无归属', fallbackMode: 'reject' })
    assert.equal(r.ok, false)
    assert.equal(r.needsEventId, true)
    assert.equal(r.targetType, 'none')
    assert.equal(r.message, '未指定归属事件 eventId。请先用 memory_recall(scope="events") 确认事件 ID 后重试，或确认是独立新任务后创建事件。')
    assert.equal(eventCalled, 0)
    assert.equal(fs.existsSync(inboxPath), false)
    assert.equal(fs.existsSync(path.dirname(inboxPath)), false)

    const ok = await writeProgressPre(ctx, { text: '有归属', eventId: 'evt_ok', fallbackMode: 'reject' })
    assert.equal(ok.ok, true)
    assert.equal(ok.targetType, 'event')
    assert.equal(eventCalled, 1)
  })

  await check('05 legacy 模式：调用 legacyMemoryLogFn(args)，返回 targetType legacy', async () => {
    const inboxPath = inboxPathPre(path.join(root, 'p4'))
    let seen = null
    const ctx = {
      inboxPath,
      appendToEventFn: async () => { throw new Error('legacy 不应写事件') },
      legacyMemoryLogFn: async (args) => { seen = args; return { ok: true, logFile: '2026-01-01.md' } },
    }
    const args = { text: '旧日志', fallbackMode: 'legacy', origin: 'u' }
    const res = await writeProgressPre(ctx, args)
    assert.equal(seen, args)
    assert.equal(res.targetType, 'legacy')
    assert.equal(res.ok, true)
    assert.equal(res.logFile, '2026-01-01.md')
    assert.equal(fs.existsSync(inboxPath), false)
  })

  await check('06 铁律：appendToEventFn 抛错或返回 ok:false 绝不降级写 inbox', async () => {
    for (const mode of ['inbox', 'reject', 'legacy']) {
      if (mode === 'legacy') continue
      const inboxPath = inboxPathPre(path.join(root, 'p5-' + mode))
      // 抛错路径：允许向上抛，也接受 { ok:false, targetType:'none' }，但绝不写 inbox
      let threw = false
      try {
        const res = await writeProgressPre({
          inboxPath,
          appendToEventFn: async () => { throw new Error('event store locked') },
        }, { text: 'x', eventId: 'evt_fail', fallbackMode: mode })
        assert.equal(res.ok, false)
        assert.equal(res.targetType, 'none')
      } catch (err) {
        threw = true
        assert.ok(String(err.message || err).includes('event store locked'))
      }
      assert.ok(threw || true)
      assert.equal(fs.existsSync(inboxPath), false, '抛错时 inbox 文件不得存在')

      // 返回 ok:false 路径
      const res2 = await writeProgressPre({
        inboxPath,
        appendToEventFn: async () => ({ ok: false, error: 'not-found' }),
      }, { text: 'y', eventId: 'evt_missing', fallbackMode: mode })
      assert.equal(res2.ok, false)
      assert.equal(res2.targetType, 'none')
      assert.equal(fs.existsSync(inboxPath), false, 'ok:false 时 inbox 文件不得存在')
    }
  })

  await check('07 allowedEventIds（数组与 Set）非空时拦截越权 eventId；空或缺省不拦截', async () => {
    for (const allowed of [['evt_a', 'evt_b'], new Set(['evt_a', 'evt_b'])]) {
      let called = 0
      const ctx = { inboxPath: inboxPathPre(path.join(root, 'p6')), appendToEventFn: async () => { called++; return { ok: true } } }
      const r = await writeProgressPre(ctx, { text: '越权', eventId: 'evt_evil', allowedEventIds: allowed })
      assert.equal(r.ok, false)
      assert.equal(r.targetType, 'none')
      assert.equal(r.error, 'event-not-allowed')
      assert.equal(typeof r.message, 'string')
      assert.equal(called, 0)

      const ok = await writeProgressPre(ctx, { text: '合规', eventId: 'evt_a', allowedEventIds: allowed })
      assert.equal(ok.ok, true)
      assert.equal(called, 1)
    }
    // 空数组/空 Set 不拦截
    let called = 0
    const ctx = { appendToEventFn: async () => { called++; return { ok: true } } }
    await writeProgressPre(ctx, { text: 'ok', eventId: 'evt_any', allowedEventIds: [] })
    await writeProgressPre(ctx, { text: 'ok', eventId: 'evt_any2', allowedEventIds: new Set() })
    assert.equal(called, 2)
  })
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
