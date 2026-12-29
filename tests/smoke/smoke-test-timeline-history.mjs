#!/usr/bin/env node
/** smoke-test-timeline-history.mjs —— lib/timeline-history.js CR-10 验收（真 import → 真构造 → 真调用 + 负路径）。
 *  临时文件零写入（纯函数）；绝不使用 os.tmpdir()。
 */
import assert from 'node:assert/strict'

const mod = await import(new URL('../../lib/timeline-history.js', import.meta.url).href)
const { memDateOfPre, dateAtForMemDatePre, DEFAULT_DAY_BOUNDARY_MINUTES } = await import(new URL('../../lib/event-write.js', import.meta.url).href)

const {
  projectTimelineHistoryPre,
  buildEventTimelineDetailPre,
  encodeTimelineCursorPre,
  decodeTimelineCursorPre,
  detectTimelineBackfillPre,
} = mod

let pass = 0, fail = 0
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('PASS ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
  else { fail++; console.log('FAIL ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
}
function eq(a, b, name) { ok(Object.is(a, b), name, JSON.stringify(a) + ' vs ' + JSON.stringify(b)) }

const now = new Date(2026, 11, 28, 20, 0, 0, 0).getTime() // 2026-12-28 20:00 本地时间

// ── 1. 真导出与真实 memDateOfPre 同源核验 ──
ok(typeof projectTimelineHistoryPre === 'function', '[真import] projectTimelineHistoryPre 为函数')
ok(typeof buildEventTimelineDetailPre === 'function', '[真import] buildEventTimelineDetailPre 为函数')
ok(typeof encodeTimelineCursorPre === 'function' && typeof decodeTimelineCursorPre === 'function', '[真import] 游标编解码函数已导出')

{
  const boundary = DEFAULT_DAY_BOUNDARY_MINUTES
  const t0729 = new Date(2026, 11, 27, 7, 29, 0, 0).getTime()
  const t0730 = new Date(2026, 11, 27, 7, 30, 0, 0).getTime()
  const events = [{ id: 'evt_00000001', name: '日界事件', status: 'active', checkpoints: [
    { at: t0730, kind: 'progress', text: '07:30 的新记忆日开始' },
    { at: t0729, kind: 'progress', text: '07:29 的跨午夜工作' },
  ] }]
  const g = projectTimelineHistoryPre({ events, now, dayBoundaryMinutes: boundary, mode: 'groups' })
  const groupsByDay = new Map(g.items.map((x) => [x.day, x]))
  const g26 = groupsByDay.get('2026-12-26'), g27 = groupsByDay.get('2026-12-27')
  ok(!!g26 && g26.cpCount === 1 && g26.eventId === 'evt_00000001', '[记忆日] 07:29 归入 2026-12-26 组', JSON.stringify(g.items.map((x) => [x.day, x.cpCount])))
  ok(!!g27 && g27.cpCount === 1, '[记忆日] 07:30 归入 2026-12-27 组')
  eq(g26 && g26.crossDayMark, '次日 07:29', '[记忆日] 07:29 组附「次日 07:29」提示')
  eq(g27 && g27.crossDayMark, undefined, '[记忆日] 07:30 组不带次日标记')

  const c = projectTimelineHistoryPre({ events, now, dayBoundaryMinutes: boundary, mode: 'checkpoints' })
  const r0729 = c.items.find((x) => x.at === t0729), r0730 = c.items.find((x) => x.at === t0730)
  eq(r0729 && r0729.memDay, '2026-12-26', '[检查点流] 07:29 memDay=2026-12-26')
  eq(r0729 && r0729.crossDayMark, '次日 07:29', '[检查点流] 07:29 crossDayMark=次日 07:29')
  eq(r0729 && r0729.day, '2026-12-27', '[检查点流] 07:29 自然日 day=2026-12-27 保留真实日期')
  eq(r0730 && r0730.memDay, '2026-12-27', '[检查点流] 07:30 memDay=2026-12-27')

  // 非默认日界（14:00=840）必须走生产 memDateOfPre，证明不是硬编码 07:30
  const b840 = 840
  const t1330 = new Date(2026, 11, 27, 13, 30, 0, 0).getTime()
  const c840 = projectTimelineHistoryPre({ events: [{ id: 'evt_00000002', name: 'x', checkpoints: [{ at: t1330, text: '13:30' }] }], now, dayBoundaryMinutes: b840, mode: 'checkpoints' })
  eq(c840.items[0].memDay, memDateOfPre(t1330, b840), '[同源] boundary=840 与生产 memDateOfPre 完全一致')
  eq(c840.items[0].memDay, '2026-12-26', '[同源] boundary=840 时 13:30 属于前一天记忆日')
}

// ── 2. 无效时间 / 未来脏时间 / 非业务桩 / 水位过滤（含正向对照）与 closed 不过滤 ──
{
  const baseAt = now - 3600_000
  const events = [
    { id: 'evt_0000000a', name: 'closed 事件', status: 'closed', checkpoints: [{ at: baseAt + 100, kind: 'progress', text: 'closed 的真实历史' }] },
    { id: 'evt_0000000b', name: 'paused 事件', status: 'paused', checkpoints: [{ at: baseAt + 200, kind: 'progress', text: 'paused 的真实历史' }] },
    { id: 'evt_0000000c', name: '混合项', status: 'active', checkpoints: [
      { at: baseAt + 300, kind: 'progress', text: '正常业务检查点' },
      { at: baseAt + 400, kind: 'progress', text: '容差内 30 秒时钟漂移', }, // 改成未来 30s
      { at: now + 30000, kind: 'progress', text: '未来30秒时钟误差内允许' },
      { at: now + 60001, kind: 'progress', text: '未来超过60秒脏时间' },
      { at: new Date(2099, 0, 1).getTime(), kind: 'progress', text: '2099 未来脏数据' },
      { at: 0, kind: 'progress', text: '零时间戳' },
      { at: -100, kind: 'progress', text: '负时间戳' },
      { at: 'not-a-number', kind: 'progress', text: 'NaN 时间戳' },
      { at: baseAt + 500, kind: 'merge', text: 'merge 合并桩', idemKey: 'merge:1' },
      { at: baseAt + 600, kind: 'progress', text: '按前缀识别的 merge 桩', idemKey: 'merge:xyz' },
      { at: baseAt + 700, kind: 'plan-write-failed', text: 'plan 写失败桩' },
      { at: baseAt + 800, kind: 'water', text: '水位 90%', sourceRef: 'auto:water', idemKey: 'water:s1:compact:10' },
    ] },
  ]
  events[2].checkpoints.splice(1, 1) // 去掉占位那条
  const def = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 100 })
  const texts = def.items.map((x) => x.textPreview)
  ok(texts.includes('closed 的真实历史') && texts.includes('paused 的真实历史'), '[不按closed过滤] closed 与 paused 事件检查点均进入历史')
  ok(texts.includes('正常业务检查点') && texts.includes('未来30秒时钟误差内允许'), '[时钟误差] 正常项与未来30s（≤60s 误差）保留')
  ok(!texts.some((t) => t.includes('未来超过60秒') || t.includes('2099') || t.includes('零时间') || t.includes('负时间') || t.includes('NaN')), '[无效时间] 负/零/NaN/>now+60s/2099 全部默认排除')
  ok(!texts.some((t) => t.includes('merge') || t.includes('plan 写失败')), '[非业务桩] merge/plan-write-failed 默认排除', 'excluded=' + def.meta.opsStubsExcluded)
  ok(!texts.some((t) => t.includes('水位 90%')) && def.meta.waterFolded === 1, '[water默认折叠] kind=water 默认折叠计入元数据')

  const withStubs = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 100, includeOpsStubs: true })
  ok(withStubs.items.some((x) => x.textPreview.includes('merge 合并桩')) && withStubs.items.some((x) => x.textPreview.includes('按前缀识别')), '[正向对照 includeOpsStubs] 开启后非业务桩可见')
  const withWater = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 100, includeWater: true })
  ok(withWater.items.some((x) => x.textPreview.includes('水位 90%')), '[正向对照 includeWater] 开启后 water 项可见')
}

// ── 3. 同毫秒 50 条检查点跨 3 页（limit=17）：0 重复 0 遗漏 + 稳定平局顺序 ──
function buildSameMsEvents(count, sameAt) {
  const events = []
  // 分布在 5 个事件里，每个事件内多条同 at（考验 eventId + checkpointIndex 复合平局键）
  for (let e = 0; e < 5; e++) {
    const cps = []
    for (let k = 0; k < Math.ceil(count / 5); k++) {
      const idx = e * 10 + k
      if (idx >= count) break
      cps.push({ at: sameAt, kind: 'progress', text: '同毫秒检查点 #' + idx, idemKey: 'same-ms-' + idx })
    }
    // 逆序放入，确保输出不依赖原始数组物理顺序而是排序键
    events.push({ id: 'evt_' + String(100 + (4 - e)).padStart(8, '0'), name: '事件' + (4 - e), status: 'active', checkpoints: cps })
  }
  return events
}
{
  const sameAt = now - 60_000
  const events = buildSameMsEvents(50, sameAt)
  const fullExpected = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 100 })
  const expectedOrder = fullExpected.items.map((x) => x.eventId + ':' + x.checkpointIndex)
  const p1 = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 17 })
  const p2 = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 17, beforeKey: p1.nextCursor })
  const p3 = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 17, beforeKey: p2.nextCursor })
  eq([p1.items.length, p2.items.length, p3.items.length].join(','), '17,17,16', '[同毫秒分页] 三页长度为 17,17,16')
  ok(p1.nextCursor && p2.nextCursor && p3.nextCursor === null && p3.hasMore === false, '[同毫秒分页] 第3页到末尾 nextCursor=null')
  const all = [...p1.items, ...p2.items, ...p3.items]
  const keySet = new Set(all.map((x) => x.eventId + ':' + x.checkpointIndex))
  eq(keySet.size, 50, '[同毫秒分页] 键集合大小=50（0 重复）')
  eq(all.length, 50, '[同毫秒分页] 拼接长度=50（0 遗漏）')
  ok(expectedOrder.every((k) => keySet.has(k)), '[同毫秒分页] 键集合与全集完全相同')
  const gotOrder = all.map((x) => x.eventId + ':' + x.checkpointIndex)
  ok(JSON.stringify(gotOrder) === JSON.stringify(expectedOrder), '[稳定排序] (at DESC, eventId ASC, checkpointKey ASC) 顺序精确一致')
  // 同毫秒桶内再向头部插入 5 条同 at 新检查点，旧游标翻第 2 页仍不重不漏原本第 2 页
  const sameMsMutated = events.map((ev, ei) => ei === 0 ? { ...ev, checkpoints: [...Array.from({ length: 5 }, (_, k) => ({ at: sameAt, kind: 'progress', text: '同毫秒新增插入 #' + k, idemKey: 'same-ms-new-' + k })), ...ev.checkpoints] } : ev)
  const afterSameMsP2 = projectTimelineHistoryPre({ events: sameMsMutated, now, mode: 'checkpoints', limit: 17, beforeKey: p1.nextCursor })
  const p1KeySet = new Set(p1.items.map((x) => x.key))
  let scanCur = p1.nextCursor, collectedAfter = [], guard = 0
  while (scanCur && guard++ < 20) {
    const pg = projectTimelineHistoryPre({ events: sameMsMutated, now, mode: 'checkpoints', limit: 17, beforeKey: scanCur })
    collectedAfter.push(...pg.items.map((x) => x.key))
    scanCur = pg.nextCursor
  }
  ok(collectedAfter.every((k) => !p1KeySet.has(k)), '[同毫秒头部插入] 与第1页 0 重复')
  const afterSet = new Set(collectedAfter)
  ok(p2.items.every((x) => afterSet.has(x.key)), '[同毫秒头部插入] 原第2页所有项在后续页 0 遗漏（不随同毫秒位移漂移）')
  void afterSameMsP2

  // groups 模式同 lastAt 平局分页稳定性
  const gEvents = Array.from({ length: 25 }, (_, i) => ({
    id: 'evt_' + String(i + 1).padStart(8, '0'), name: 'g' + i, status: 'active',
    checkpoints: [{ at: sameAt, kind: 'progress', text: '组内进展' + i }],
  }))
  const seenG = new Set()
  let cur = null, pages = 0
  while (true) {
    const page = projectTimelineHistoryPre({ events: gEvents, now, mode: 'groups', limit: 9, beforeKey: cur })
    for (const g of page.items) { ok(!seenG.has(g.key), '[组平局分页] 不重复出现组 ' + g.key) || 0; seenG.add(g.key) }
    pages++
    cur = page.nextCursor
    if (!cur || pages > 10) break
  }
  eq(seenG.size, 25, '[组平局分页] 25 个同 lastAt 组 3 页取全（0 重复 0 遗漏）')
}

// ── 4. 分页中途头部写入新检查点：旧游标翻第 2 页不重不漏 ──
{
  const t0 = now - 10_000_000
  const baseEvents = [{ id: 'evt_00000011', name: '迟到写入测试', status: 'active', checkpoints: [] }]
  for (let i = 0; i < 60; i++) baseEvents[0].checkpoints.push({ at: t0 + i * 60_000, kind: 'progress', text: '旧记录 ' + i, idemKey: 'old-' + i })

  const beforeInsertP1 = projectTimelineHistoryPre({ events: baseEvents, now, mode: 'checkpoints', limit: 17 })
  const beforeInsertP2 = projectTimelineHistoryPre({ events: baseEvents, now, mode: 'checkpoints', limit: 17, beforeKey: beforeInsertP1.nextCursor })

  // 第 1 页拿完后：头部新增 25 条更晚的检查点（at > 所有旧记录，模拟刚写入）
  const mutatedEvents = [{ id: 'evt_00000011', name: '迟到写入测试', status: 'active', checkpoints: [
    ...Array.from({ length: 25 }, (_, i) => ({ at: t0 + 100 * 60_000 + i * 1000, kind: 'progress', text: '分页中途新写入 ' + i, idemKey: 'new-head-' + i })),
    ...baseEvents[0].checkpoints,
  ] }]
  const afterInsertP2 = projectTimelineHistoryPre({ events: mutatedEvents, now, mode: 'checkpoints', limit: 17, beforeKey: beforeInsertP1.nextCursor })

  const p1Keys = new Set(beforeInsertP1.items.map((x) => x.key))
  const afterP2Keys = afterInsertP2.items.map((x) => x.key)
  ok(afterP2Keys.every((k) => !p1Keys.has(k)), '[游标无漂移] 头部新增 25 条后翻第2页：与第1页 0 重复')
  ok(afterP2Keys.every((k) => !k.startsWith('never')) && afterInsertP2.items.every((x) => !String(x.textPreview).includes('分页中途新写入')), '[游标无漂移] 第2页不含刚插入头部的新检查点')
  const expectedP2 = beforeInsertP2.items.map((x) => x.key)
  ok(JSON.stringify(afterP2Keys) === JSON.stringify(expectedP2), '[游标无漂移] 第2页键集合与插入前原第2页完全一致（不漏原本第2页的项）', afterP2Keys.length + ' items')

  // 游标非法容错：绝不抛错，当作首页
  const badCur = projectTimelineHistoryPre({ events: baseEvents, now, mode: 'checkpoints', limit: 5, beforeKey: '!!!not-base64!!!' })
  eq(badCur.items.length, 5, '[游标容错] 非法游标不抛异常并回退第一页')
  const dec = decodeTimelineCursorPre(encodeTimelineCursorPre({ mode: 'checkpoints', at: t0, eventId: 'evt_00000011', checkpointIndex: 3 }))
  ok(dec && dec.at === t0 && dec.eventId === 'evt_00000011' && dec.checkpointKey === '' && dec.mode === 'checkpoints', '[游标往返] encode/decode 字段完整还原')
}

// ── 5. 补记识别（高置信信号，不凭中午 12 点猜测） ──
{
  const writeAt = new Date(2026, 11, 27, 15, 42, 10, 0).getTime()
  const backAt = dateAtForMemDatePre('2026-12-24', 450, writeAt)
  ok(new Date(backAt).getHours() === 12, '[补记夹具] dateAtForMemDatePre 落在 24 日 12:00 合成时刻')
  const normalNoonAt = new Date(2026, 11, 24, 12, 0, 0, 0).getTime()
  const cps = [
    { at: backAt, kind: 'log', text: '24 日下午开会决定了方案', idemKey: 'log:2026-12-24:15:42:abcd12345678' },
    { at: backAt, kind: 'log', text: '[补记] 24 日的另一条记录', idemKey: 'log:2026-12-24:15:43:abcd12345679' },
    { at: normalNoonAt, kind: 'log', text: '当天中午 12 点正常写的日志', idemKey: 'log:2026-12-24:12:00:abcd12345680' },
    { at: new Date(2026, 11, 20, 10, 0, 0, 0).getTime(), kind: 'handoff', text: '旧交接', sourceRef: 'handoff-2026-12-19-100000.md' },
  ]
  const r = projectTimelineHistoryPre({ events: [{ id: 'evt_00000021', name: '补记测试', status: 'active', checkpoints: cps }], now, mode: 'checkpoints', limit: 20 })
  const items = r.items
  const backItem = items.find((x) => x.idemKey === 'log:2026-12-24:15:42:abcd12345678')
  const tagItem = items.find((x) => x.textPreview.includes('[补记]'))
  const noonItem = items.find((x) => x.idemKey === 'log:2026-12-24:12:00:abcd12345680')
  ok(backItem && backItem.isBackfill === true && backItem.timeLabel === '补记', '[补记] memory_log 反解合成时刻 + 时分不符 ⇒ isBackfill 且 timeLabel=补记')
  ok(tagItem && tagItem.isBackfill === true, '[补记] 文本开头 [补记 标记被识别')
  ok(noonItem && !noonItem.isBackfill, '[负路径·防误报] 仅凭中午 12:00 且 idemKey 时分相符时不误判为补记')
  ok(detectTimelineBackfillPre(cps[3], cps[3].at, 450) === true, '[补记] kind=handoff 且日期与 at 不符 ⇒ 补记')
  // boundary=840（14:00）时 dateAtForMemDatePre 落在 14:00，补记识别必须与生产合成时刻同源
  const back840 = dateAtForMemDatePre('2026-12-24', 840, writeAt)
  ok(new Date(back840).getHours() === 14 && detectTimelineBackfillPre({ kind: 'log', text: '补写', idemKey: 'log:2026-12-24:15:42:abcd12345688' }, back840, 840) === true, '[同源] boundary=840 的合成 14:00 补记与生产 dateAtForMemDatePre 一致识别')
  const g = projectTimelineHistoryPre({ events: [{ id: 'evt_00000021', name: '补记测试', status: 'active', checkpoints: cps }], now, mode: 'groups', dayBoundaryMinutes: 450 })
  ok(g.items.some((grp) => grp.hasBackfill === true), '[补记] 组级 hasBackfill 标记存在')
}

// ── 6. 按 idemKey 去重（不因重复文本误去重）+ 不修改入参（深冻结） ──
{
  const events = [{ id: 'evt_00000031', name: '去重测试', status: 'active', checkpoints: [
    { at: now - 5000, kind: 'progress', text: '相同的文本', idemKey: 'dup-key' },
    { at: now - 4000, kind: 'progress', text: '重放的旧文本', idemKey: 'dup-key' },
    { at: now - 3000, kind: 'progress', text: '相同文本但不同键' },
    { at: now - 2000, kind: 'progress', text: '相同文本但不同键' },
  ] }]
  const freezeDeep = (o) => { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) freezeDeep(v) } return o }
  freezeDeep(events)
  const r = projectTimelineHistoryPre({ events, now, mode: 'checkpoints', limit: 10 })
  eq(r.items.length, 3, '[去重] 显式同 idemKey 去重；重复文本不同键不误去重（4→3）')
  ok(r.items.some((x) => x.textPreview === '相同的文本') && !r.items.some((x) => x.textPreview === '重放的旧文本'), '[去重] 保留首条真实检查点')
}

// ── 7. buildEventTimelineDetailPre 二级抽屉详情 ──
{
  const b = 450
  const t0729 = new Date(2026, 11, 27, 7, 29, 0, 0).getTime()
  const t1000 = new Date(2026, 11, 27, 10, 0, 0, 0).getTime()
  const ev = {
    id: 'evt_00000041', name: '详情事件', status: 'closed', outcome: '已交付',
    checkpoints: [
      { at: t0729, kind: 'water', text: '系统水位', sourceRef: 'auto:water', idemKey: 'water:s1:compact:9', panels: [{ kind: 'state', text: 'p' }] },
      { at: t1000, kind: 'progress', text: '完整正文：确认了契约字段', state: '已完成联调', next: '写测试', origin: { version: 1, sessionId: 's1', seqs: [12], turn: 1, sourceHash: 'sha256:' + 'a'.repeat(64) }, quoteLine: 25, quoteRef: 'notes.md' },
    ],
  }
  const d = buildEventTimelineDetailPre({ event: ev, day: null, limit: 10 })
  eq(d.items.length, 2, '[详情] 默认详情保留原始 water 记录（详情可细查，与总览折叠区分）')
  eq(d.eventId, 'evt_00000041', '[详情] 返回 eventId')
  const item = d.items.find((x) => x.at === t1000)
  ok(item && item.checkpointIndex === 1 && item.text.includes('完整正文') && item.sections.state === '已完成联调' && item.quoteLine === 25 && !!item.origin && item.memDay === '2026-12-27', '[详情] 含 checkpointIndex/kind/text/sections/quad/origin/quoteLine/memDay')
  const dDay = buildEventTimelineDetailPre({ event: ev, day: '2026-12-26', limit: 10, dayBoundaryMinutes: b })
  eq(dDay.items.length, 1, '[详情] day 参数按记忆日过滤：07:29 归 2026-12-26')
  eq(dDay.items[0].at, t0729, '[详情] 07:29 确实命中 2026-12-26 记忆日')
}

console.log('\n── timeline-history 验收：' + pass + ' PASS / ' + fail + ' FAIL ──')
if (fail > 0) process.exit(1)