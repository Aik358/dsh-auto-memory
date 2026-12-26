/**
 * smoke-test-ev-visible.mjs —— lib/event-visibility.js 真 import 行为测试
 *
 * 纪律：直接 import 真实模块 + node:assert/strict 断言返回值与引用，不做源码字符串断言、不用 new Function。
 * 覆盖：
 *   [1] focusEventIds 指定 updatedAt 较旧的 active：focus_first 下排 cards[0]，legacy 下仍按 updatedAt 降序
 *   [2] 3 个纯壳 + 1 个主 active：cards 含主事件且不会 2 张全是纯壳（另测全是纯壳时宁留空槽）
 *   [3] 90 个刚更新的 paused + 3 个 active：focus_first 目录 0 paused 且含剩余 active；legacy 按旧规则（含 paused）
 *   [4] 各模式多配置下 catalog 与 cards 无交集（id 不重复、引用为原对象、带原 id）
 *   [5] normalizeEventVisibilityModePre 未知值回 focus_first，合法三值原样返回，EVENT_VISIBILITY_MODES 冻结
 *   [6] isLowInfoShellEventPre 判定细则（status 非关键、log 条数、非 log 检查点、checkpointCount 回退）
 *   [7] no_paused_catalog 折中模式 + closed 可配规则 + maxShellCards 覆盖 + 输入不被修改
 */

import assert from 'node:assert/strict'
import {
  EVENT_VISIBILITY_MODES,
  normalizeEventVisibilityModePre,
  isLowInfoShellEventPre,
  selectVisibleEventsPre,
} from '../../lib/event-visibility.js'
import { filterCatalogVisiblePre } from '../../lib/event-render.js'

let pass = 0
const test = (name, fn) => {
  fn()
  pass++
  console.log('  ok - ' + name)
}

const DAY = 24 * 3600 * 1000
const NOW = 1_800_000_000_000
const ids = (arr) => arr.map((e) => e.id)

const mkActive = (id, updatedAt, extra = {}) => ({
  id,
  status: 'active',
  name: '事件 ' + id,
  summary: '主任务实质进展摘要 ' + id,
  checkpoints: [{ kind: 'progress', text: '完成阶段验证 ' + id }],
  updatedAt,
  ...extra,
})

const mkShell = (id, updatedAt, extra = {}) => ({
  id,
  status: 'active',
  name: '壳 ' + id,
  summary: '',
  checkpoints: [{ kind: 'log', text: '自动写入日志 ' + id }],
  updatedAt,
  ...extra,
})

try {
  test('EVENT_VISIBILITY_MODES 与 normalizeEventVisibilityModePre 归一化', () => {
    assert.deepEqual([...EVENT_VISIBILITY_MODES], ['focus_first', 'no_paused_catalog', 'legacy'])
    assert.ok(Object.isFrozen(EVENT_VISIBILITY_MODES))
    for (const m of EVENT_VISIBILITY_MODES) assert.equal(normalizeEventVisibilityModePre(m), m)
    for (const bad of [undefined, null, '', 'unknown', 'FOCUS_FIRST', 'focus', 1, 0, true, {}, []]) {
      assert.equal(normalizeEventVisibilityModePre(bad), 'focus_first')
    }
  })

  test('[5] 未知 mode 传入 selectVisibleEventsPre 时回退 focus_first', () => {
    const focusOld = mkActive('evt_old00001', NOW - 10 * DAY)
    const fresh1 = mkActive('evt_new00001', NOW - 1000)
    const fresh2 = mkActive('evt_new00002', NOW - 2000)
    const r = selectVisibleEventsPre([fresh1, fresh2, focusOld], { mode: 'not-a-mode', focusEventIds: ['evt_old00001'] })
    assert.equal(r.cards[0], focusOld)
  })

  test('[1] focusEventIds 较旧 active：focus_first 排 cards[0]，legacy 按 updatedAt 降序', () => {
    const oldFocus = mkActive('evt_focus001', NOW - 30 * DAY)
    const newest = mkActive('evt_newest01', NOW - 1 * DAY)
    const second = mkActive('evt_second01', NOW - 2 * DAY)
    const input = [oldFocus, second, newest]
    const snapshotOrder = ids(input)

    const rFocus = selectVisibleEventsPre(input, { mode: 'focus_first', focusEventIds: ['evt_focus001'] })
    assert.equal(rFocus.cards[0], oldFocus)
    assert.equal(rFocus.cards.length, 2)
    assert.deepEqual(ids(rFocus.cards), ['evt_focus001', 'evt_newest01'])
    // 焦点卡在卡片里 ⇒ 目录绝不重复出现
    assert.ok(!ids(rFocus.catalog).includes('evt_focus001'))

    const rLegacy = selectVisibleEventsPre(input, { mode: 'legacy', focusEventIds: ['evt_focus001'] })
    assert.deepEqual(ids(rLegacy.cards), ['evt_newest01', 'evt_second01'])
    assert.ok(rLegacy.cards[0] !== oldFocus)
    assert.ok(ids(rLegacy.catalog).includes('evt_focus001'))

    // 输入数组顺序未被原地排序破坏
    assert.deepEqual(ids(input), snapshotOrder)
  })

  test('[1b] focusEventIds 多个时按传入顺序优先入卡（非 active 与不存在 id 跳过）', () => {
    const a = mkActive('evt_a0000001', NOW - 9000)
    const b = mkActive('evt_b0000001', NOW - 8000)
    const c = mkActive('evt_c0000001', NOW - 1000)
    const pausedFocus = { id: 'evt_p0000001', status: 'paused', summary: 'p', updatedAt: NOW }
    const r = selectVisibleEventsPre([a, b, c, pausedFocus], {
      mode: 'focus_first',
      activeLimit: 3,
      focusEventIds: ['evt_missing1', 'evt_p0000001', 'evt_b0000001', 'evt_a0000001'],
    })
    assert.deepEqual(ids(r.cards), ['evt_b0000001', 'evt_a0000001', 'evt_c0000001'])
  })

  test('[2] 3 纯壳 + 1 主 active：含主事件且不会 2 张全是纯壳', () => {
    const main = mkActive('evt_main0001', NOW - 5 * DAY) // updatedAt 最旧
    const s1 = mkShell('evt_shell001', NOW - 100)
    const s2 = mkShell('evt_shell002', NOW - 200)
    const s3 = mkShell('evt_shell003', NOW - 300)
    const r = selectVisibleEventsPre([s1, s2, s3, main], { mode: 'focus_first' })
    assert.ok(r.cards.includes(main))
    assert.equal(r.cards[0], main)
    const shellsInCards = r.cards.filter(isLowInfoShellEventPre)
    assert.ok(shellsInCards.length <= 1)
    assert.ok(!(r.cards.length === 2 && r.cards.every(isLowInfoShellEventPre)))

    // 只有纯壳时：宁可第 2 卡槽留空也不塞满纯壳
    const onlyShells = selectVisibleEventsPre([s1, s2, s3], { mode: 'focus_first', activeLimit: 2 })
    assert.equal(onlyShells.cards.length, 1)
    assert.equal(onlyShells.cards[0], s1)

    // 主事件有非 log 检查点（即便 summary 为空）也不算壳
    const handoffMain = mkActive('evt_main0002', NOW - 6 * DAY, { summary: '', checkpoints: [{ kind: 'handoff', text: '交接账本' }] })
    assert.equal(isLowInfoShellEventPre(handoffMain), false)
    const r2 = selectVisibleEventsPre([s1, s2, s3, handoffMain], { mode: 'focus_first' })
    assert.equal(r2.cards[0], handoffMain)
  })

  test('[3] 90 刚更新 paused + 3 active：focus_first 目录 0 paused 且含剩余 active，legacy 按旧规则', () => {
    const paused = Array.from({ length: 90 }, (_, i) => ({
      id: 'evt_pause' + String(i).padStart(3, '0'),
      status: 'paused',
      name: '暂停 ' + i,
      summary: '暂停任务 ' + i,
      checkpoints: [{ kind: 'progress', text: '之前进度' }],
      updatedAt: NOW - i * 1000, // 全部比 active 新
    }))
    const a1 = mkActive('evt_act00001', NOW - 200 * 1000)
    const a2 = mkActive('evt_act00002', NOW - 300 * 1000)
    const a3 = mkActive('evt_act00003', NOW - 400 * 1000)
    const all = [...paused, a1, a2, a3]

    const rFocus = selectVisibleEventsPre(all, { mode: 'focus_first' })
    assert.equal(rFocus.pausedCount, 90)
    assert.equal(rFocus.catalog.filter((e) => e.status === 'paused').length, 0)
    assert.equal(rFocus.cards.length, 2)
    assert.deepEqual(ids(rFocus.catalog), ids([a3]).concat([]).length === 1 ? ids([a3]) : []) // 剩余未展开 active 为 a3
    assert.equal(rFocus.stats.totalActive, 3)
    assert.equal(rFocus.stats.hiddenPausedFromCatalog, 90)

    // legacy：目录包含 paused（且按 updatedAt 降序、排除已展开卡片），与 filterCatalogVisiblePre 口径一致
    const rLegacy = selectVisibleEventsPre(all, { mode: 'legacy' })
    assert.deepEqual(ids(rLegacy.cards), ['evt_act00001', 'evt_act00002'])
    const legacyPausedInCatalog = rLegacy.catalog.filter((e) => e.status === 'paused')
    assert.ok(legacyPausedInCatalog.length > 0)
    const expectedLegacyVisible = filterCatalogVisiblePre(all, { now: NOW, recentClosedDays: 14 }).visible
    const expectedIds = expectedLegacyVisible
      .filter((e) => !ids(rLegacy.cards).includes(e.id))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
      .map((e) => e.id)
    assert.deepEqual(ids(rLegacy.catalog), expectedIds)

    // no_paused_catalog：卡片同旧版，但目录也不含 paused
    const rComp = selectVisibleEventsPre(all, { mode: 'no_paused_catalog', focusEventIds: ['evt_act00003'] })
    assert.deepEqual(ids(rComp.cards), ['evt_act00001', 'evt_act00002'])
    assert.equal(rComp.catalog.filter((e) => e.status === 'paused').length, 0)
    assert.deepEqual(ids(rComp.catalog), ['evt_act00003'])
  })

  test('[4] 全模式多配置下 catalog 与 cards 无交集、引用不克隆且带原 id', () => {
    const events = [
      ...Array.from({ length: 6 }, (_, i) => mkActive('evt_a' + String(i).padStart(7, '0'), NOW - (i + 1) * 60000)),
      ...Array.from({ length: 8 }, (_, i) => mkShell('evt_s' + String(i).padStart(7, '0'), NOW - i * 1000)),
      ...Array.from({ length: 5 }, (_, i) => ({ id: 'evt_p' + i, status: 'paused', summary: 'p' + i, updatedAt: NOW - i })),
      { id: 'evt_closed1', status: 'closed', summary: '已完结', outcome: '交付了模块并通过测试', updatedAt: NOW - DAY },
      { id: 'evt_closed2', status: 'closed', summary: '无成果完结', outcome: '', updatedAt: NOW - 2 * DAY },
      { id: 'evt_closed3', status: 'closed', summary: '过期完结', outcome: '旧成果', updatedAt: NOW - 40 * DAY },
      { id: 'evt_arch1', status: 'archived', summary: '已归档', updatedAt: NOW - DAY },
    ]
    for (const mode of EVENT_VISIBILITY_MODES) {
      for (const includeClosedInCatalog of [false, true]) {
        for (const activeLimit of [0, 1, 2, 5]) {
          const r = selectVisibleEventsPre(events, {
            mode,
            activeLimit,
            catalogLimit: 12,
            focusEventIds: ['evt_s0000003', 'evt_a0000004', 'evt_p1'],
            includeClosedInCatalog,
            now: NOW,
          })
          const cardIds = new Set(ids(r.cards))
          assert.equal(cardIds.size, r.cards.length, 'cards 内 id 不重复')
          for (const ev of r.cards) {
            assert.ok(ev && typeof ev.id === 'string' && ev.id.length > 0)
            assert.ok(events.includes(ev), 'cards 元素为原始引用')
          }
          const catIds = new Set(ids(r.catalog))
          assert.equal(catIds.size, r.catalog.length, 'catalog 内 id 不重复')
          for (const ev of r.catalog) {
            assert.ok(ev && typeof ev.id === 'string' && ev.id.length > 0)
            assert.ok(events.includes(ev), 'catalog 元素为原始引用')
            assert.ok(!cardIds.has(ev.id), 'catalog 与 cards 无交集: ' + ev.id)
          }
          if (mode !== 'legacy') {
            assert.equal(r.catalog.filter((e) => e.status === 'paused').length, 0)
            assert.equal(r.catalog.filter((e) => e.status === 'archived').length, 0)
            const closedInCat = r.catalog.filter((e) => e.status === 'closed')
            if (includeClosedInCatalog) {
              assert.ok(closedInCat.length <= 1)
              for (const c of closedInCat) assert.ok(String(c.outcome || '').trim().length > 0 && NOW - c.updatedAt <= 14 * DAY)
            } else {
              assert.equal(closedInCat.length, 0)
            }
          }
        }
      }
    }
  })

  test('[6] isLowInfoShellEventPre 判定规则（status 非关键）', () => {
    assert.equal(isLowInfoShellEventPre(mkShell('s1', NOW, { status: 'paused' })), true)
    assert.equal(isLowInfoShellEventPre(mkShell('s2', NOW, { status: 'closed' })), true)
    assert.equal(isLowInfoShellEventPre({ checkpoints: [{ kind: 'log' }, { kind: 'log' }] }), true)
    assert.equal(isLowInfoShellEventPre({ checkpoints: [{ kind: 'log' }, { kind: 'log' }, { kind: 'log' }] }), false)
    assert.equal(isLowInfoShellEventPre({ summary: '一句话', checkpoints: [{ kind: 'log' }] }), true)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpoints: [{ kind: 'log' }, { kind: 'progress' }] }), false)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpoints: [{ kind: 'handoff' }] }), false)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpointCount: 1 }), true)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpointCount: 0 }), true)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpointCount: 2 }), false)
    assert.equal(isLowInfoShellEventPre({ summary: '有摘要', checkpointCount: 1 }), false)
    assert.equal(isLowInfoShellEventPre({ summary: '', checkpoints: [] }), true)
    assert.equal(isLowInfoShellEventPre(null), false)
    assert.equal(isLowInfoShellEventPre('x'), false)
  })

  test('[7] maxShellCards 显式覆盖与目录实质优先排序', () => {
    const main = mkActive('evt_m1', NOW - 10 * DAY)
    const m2 = mkActive('evt_m2', NOW - 9 * DAY)
    const s1 = mkShell('evt_s1', NOW - 10)
    const s2 = mkShell('evt_s2', NOW - 20)
    // maxShellCards: 0 ⇒ 一张纯壳卡都不放，空槽留空
    const r0 = selectVisibleEventsPre([s1, s2], { mode: 'focus_first', maxShellCards: 0 })
    assert.equal(r0.cards.length, 0)
    // 目录排序：实质内容优先于纯壳，即使纯壳 updatedAt 更新
    const rCat = selectVisibleEventsPre([s1, s2, m2, main], { mode: 'focus_first', activeLimit: 1, focusEventIds: ['evt_m1'] })
    assert.equal(rCat.cards[0], main)
    assert.deepEqual(ids(rCat.catalog), ['evt_m2', 'evt_s1', 'evt_s2'])
  })

  console.log('PASS ' + pass)
  process.exit(0)
} catch (err) {
  console.error('FAIL after ' + pass + ' passed:', err && err.stack ? err.stack : err)
  process.exit(1)
}
