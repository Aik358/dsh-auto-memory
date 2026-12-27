#!/usr/bin/env node
/** smoke-test-timeline-snapshot.mjs —— lib/timeline-snapshot.js CR-10 验收（三级焦点 / tBiz / 真实库字节实测）。
 *  所有临时文件只写 D:/mv2-research-output/tmp/tlmod-work/，绝不用 os.tmpdir()、不写 C 盘。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const mod = await import(new URL('../../lib/timeline-snapshot.js', import.meta.url).href)
const { eventStorePre } = await import(new URL('../../lib/event-store.js', import.meta.url).href)

const {
  buildTimelineSnapshotPre,
  checkTimelineScopePre,
  TIMELINE_SNAPSHOT_SCHEMA_PRE,
} = mod

let pass = 0, fail = 0
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('PASS ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
  else { fail++; console.log('FAIL ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
}
function eq(a, b, name) { ok(Object.is(a, b), name, JSON.stringify(a) + ' vs ' + JSON.stringify(b)) }

const now = new Date(2026, 11, 27, 18, 0, 0, 0).getTime()

// ── 1. 121 个 active + 1 个 sessionFocusEventIds → focus 长度=1 且 reason='session' ──
{
  const events = []
  for (let i = 0; i < 121; i++) {
    const id = 'evt_' + String(i + 1).padStart(8, '0')
    events.push({
      id,
      name: '活跃事件 #' + i,
      status: 'active',
      updatedAt: now - i * 1000,
      sections: { doing: '推进第 ' + i + ' 项工作', next: i % 3 === 0 ? '下一步动作 ' + i : '无' },
      checkpoints: [{ at: now - (i + 1) * 60_000, kind: 'progress', text: '业务进展 ' + i }],
    })
  }
  events.push({ id: 'evt_closed01', name: '已关闭事件', status: 'closed', sections: { doing: '已做完', next: '无' }, checkpoints: [{ at: now - 5000, kind: 'progress', text: 'closed 历史进展' }] })
  const chosenId = 'evt_' + String(57).padStart(8, '0')
  const snapOnlySession = buildTimelineSnapshotPre({ events, sessionId: 'sess-1', workspaceKey: 'D:/ws-a', sessionFocusEventIds: [chosenId], now })
  eq(snapOnlySession.schema, 'dam.timeline.v1', '[契约] schema=dam.timeline.v1')
  eq(TIMELINE_SNAPSHOT_SCHEMA_PRE, 'dam.timeline.v1', '[常量] TIMELINE_SNAPSHOT_SCHEMA_PRE')
  eq(snapOnlySession.focus.length, 1, '[焦点防泛滥] 121 个 active 但只给 1 个 sessionFocusEventIds ⇒ focus.length=1')
  eq(snapOnlySession.focus[0].reason, 'session', '[焦点防泛滥] focus[0].reason=session')
  eq(snapOnlySession.focus[0].eventId, chosenId, '[焦点防泛滥] 选中指定的会话焦点事件，其余 120 个不进 focus')
  eq(snapOnlySession.focus[0].next, undefined, '[焦点瘦身] next="无" 不输出无意义占位')
  ok(!snapOnlySession.focus.some((f) => f.eventId === 'evt_closed01'), '[焦点负路径] closed 事件不进入 focus')
  eq(snapOnlySession.focus[0].checkpoints, undefined, '[瘦身] focus 项不带 checkpoints 数组')
  ok((snapOnlySession.focus[0].doing || '').length <= 120 && (snapOnlySession.focus[0].next || '').length <= 120, '[瘦身] focus doing/next ≤120 字')

  // 同时给 session（主）与 bound（次）时：1 主 + 2 次合并，reason 各自如实标注
  const snap = buildTimelineSnapshotPre({ events, sessionId: 'sess-1', workspaceKey: 'D:/ws-a', sessionFocusEventIds: [chosenId], focusEventIds: ['evt_00000002'], now })
  eq(snap.focus.length, 2, '[主次焦点] session 1 主 + bound 1 次 ⇒ focus.length=2')
  ok(snap.focus[0].reason === 'session' && snap.focus[1].reason === 'bound' && snap.focus[1].eventId === 'evt_00000002', '[主次焦点] 第1为 session、第2为 bound，其余 119 个不进 focus')

  // 该工作区历史仍包含 closed 事件历史
  const cpSnap = buildTimelineSnapshotPre({ events, sessionId: 'sess-1', workspaceKey: 'D:/ws-a', mode: 'checkpoints', limit: 200, now })
  ok(cpSnap.history.items.some((x) => x.eventId === 'evt_closed01'), '[历史] closed 事件检查点仍在 history 中')
}

// ── 2. 焦点优先级 ① session → ② bound → ③ workspace-recent（tBiz 而非 updatedAt） ──
{
  const base = now - 30 * 86400_000
  const events = [
    // A：updatedAt 最新（刚被 merge 合并/审计刷过），但真正业务检查点 tBiz 在 10 天前
    { id: 'evt_000000a1', name: '只有 merge 刷新的旧事件', status: 'active', updatedAt: now - 1000, sections: { doing: '陈旧 doing', next: '无' },
      checkpoints: [{ at: now - 10 * 86400_000, kind: 'progress', text: '10 天前真实推进' }, { at: now - 1000, kind: 'merge', text: '刚合并进事件', idemKey: 'merge:evt_000000a1' }] },
    // B：updatedAt 5 天前，但 1 小时前有真实 progress 检查点（tBiz 最新）
    { id: 'evt_000000b2', name: '最近真实推进 B', status: 'active', updatedAt: now - 5 * 86400_000, sections: { doing: '正在做 B', next: '做 B 的下一步' },
      checkpoints: [{ at: now - 3600_000, kind: 'progress', text: '1 小时前真实推进 B' }] },
    // C：2 小时前有真实 progress 检查点（tBiz 第二新）
    { id: 'evt_000000c3', name: '最近真实推进 C', status: 'active', updatedAt: now - 100, sections: { doing: '正在做 C', next: '无' },
      checkpoints: [{ at: now - 7200_000, kind: 'progress', text: '2 小时前真实推进 C' }] },
    // D：3 小时前有真实 progress 检查点（tBiz 第三新，不应挤进最多 2 个的 workspace-recent）
    { id: 'evt_000000d4', name: '最近真实推进 D', status: 'active', updatedAt: now - 500, sections: { doing: 'D' },
      checkpoints: [{ at: now - 10800_000, kind: 'progress', text: '3 小时前真实推进 D' }] },
    // E：最近 closed（即使 updatedAt 最新也不进 focus）
    { id: 'evt_000000e5', name: '刚 close 的事件', status: 'closed', updatedAt: now - 10, sections: { doing: '完成 E' },
      checkpoints: [{ at: now - 600_000, kind: 'progress', text: '10 分钟前完成 E' }] },
  ]
  void base
  const snap = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: 'D:/ws-a', now })
  eq(snap.focus.length, 2, '[workspace-recent] 无 session/bound 焦点时最多给 2 个')
  ok(snap.focus.every((f) => f.reason === 'workspace-recent'), '[workspace-recent] 每个 reason=workspace-recent')
  ok(snap.focus[0].eventId === 'evt_000000b2' && snap.focus[1].eventId === 'evt_000000c3', '[tBiz排序] 按真实业务进展 tBiz 排（B 1h前 > C 2h前），不被 A 刚刷的 merge updatedAt 或 C 刚刷的 updatedAt 误导', JSON.stringify(snap.focus.map((f) => [f.eventId, f.lastProgressAt])))
  ok(!snap.focus.some((f) => f.eventId === 'evt_000000a1'), '[对抗 updatedAt] merge 刷 updatedAt 的事件不冒充最近推进')
  ok(!snap.focus.some((f) => f.eventId === 'evt_000000e5'), '[closed排除] 刚 close 的事件不进 focus')
  eq(snap.upcomingActions.length, 1, '[upcomingActions] 过滤「无」只保留真实 next')
  eq(snap.upcomingActions[0].eventId, 'evt_000000b2', '[upcomingActions] 来源为焦点事件')

  // ② bound 优先级高于 ③ workspace-recent
  const snapB = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: 'D:/ws-a', focusEventIds: ['evt_000000d4', 'evt_000000e5', 'evt_notexist'], now })
  eq(snapB.focus.length, 1, '[bound焦点] 只选存在且 active 的绑定焦点（closed 与不存在被剔除）')
  eq(snapB.focus[0].reason, 'bound', '[bound焦点] reason=bound')
  eq(snapB.focus[0].eventId, 'evt_000000d4', '[bound焦点] 选中 evt_000000d4')

  // ① session + ② bound 合计夹紧最多 3 个（1 主 + 2 次）
  const many = Array.from({ length: 8 }, (_, i) => ({ id: 'evt_' + String(i + 1).padStart(8, '0'), name: 'e' + i, status: 'active', sections: { next: 'n' + i }, checkpoints: [{ at: now - i * 1000, kind: 'progress', text: 't' + i }] }))
  const snapMany = buildTimelineSnapshotPre({ events: many, sessionId: 's1', workspaceKey: 'D:/ws-a', sessionFocusEventIds: ['evt_00000001', 'evt_00000002'], focusEventIds: ['evt_00000003', 'evt_00000004'], now })
  eq(snapMany.focus.length, 3, '[焦点上限] session 2 个 + bound 2 个 ⇒ 夹紧为 3 个（1主+2次）')
  ok(snapMany.focus[0].reason === 'session' && snapMany.focus[1].reason === 'session' && snapMany.focus[2].reason === 'bound', '[焦点优先级] 顺序为 session, session, bound')
  ok(snapMany.upcomingActions.length <= 10 && snapMany.upcomingActions.every((u) => u.label.length <= 80), '[upcomingActions约束] ≤10 条且 label ≤80 字')

  // 跨工作区防御：事件自带 workspaceKey 与当前请求不一致时不进 focus
  const crossWs = buildTimelineSnapshotPre({ events: [{ id: 'evt_00000009', name: '别的工作区', status: 'active', workspaceKey: 'D:/ws-OTHER', checkpoints: [{ at: now - 1000, kind: 'progress', text: 'other' }] }], sessionId: 's1', workspaceKey: 'D:/ws-a', sessionFocusEventIds: ['evt_00000009'], now })
  eq(crossWs.focus.length, 0, '[跨工作区负路径] 显式属于别的工作区的焦点事件不串入当前工作区 focus')
}

// ── 3. 未绑定工作区 / 无 sessionId 行为（安全空结构 or strictScope 400） ──
{
  const events = [{ id: 'evt_00000001', name: 'x', status: 'active', checkpoints: [{ at: now - 1000, kind: 'progress', text: 'hi' }] }]
  const noSid = buildTimelineSnapshotPre({ events, sessionId: '', workspaceKey: 'D:/ws-a', now })
  eq(noSid.schema, 'dam.timeline.v1', '[未绑定] 无 sessionId 默认返回合法 schema 空结构')
  eq(noSid.focus.length + noSid.history.items.length, 0, '[未绑定] 无 sessionId 时 focus 与 history 均为空（不读工作区冒充）')
  eq(noSid.nextCursor, null, '[未绑定] nextCursor=null')

  const noWs = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: '', now })
  eq(noWs.focus.length + noWs.history.items.length, 0, '[未绑定] workspaceKey 为空时安全空结构')

  let threwSid = false
  try { buildTimelineSnapshotPre({ events, sessionId: '', workspaceKey: 'D:/ws-a', strictScope: true, now }) } catch (e) { threwSid = e && e.status === 400 && e.code === 'session-required' }
  ok(threwSid, '[未绑定 strictScope] 缺 sessionId 抛 status=400 code=session-required')
  let threwWs = false
  try { buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: '', strictScope: true, now }) } catch (e) { threwWs = e && e.status === 400 && e.code === 'workspace-unbound' }
  ok(threwWs, '[未绑定 strictScope] 缺 workspaceKey 抛 status=400 code=workspace-unbound')
  ok(checkTimelineScopePre({ sessionId: 's', workspaceKey: 'w' }) === null, '[scope helper] 合法 scope 返回 null')
}

// ── 4. 版本指纹、游标稳定性、能力与字段约束 ──
{
  const events = Array.from({ length: 5 }, (_, i) => ({
    id: 'evt_' + String(i + 1).padStart(8, '0'), name: '事件' + i, status: 'active', updatedAt: now - i * 10000,
    sections: { next: '步骤 ' + i },
    checkpoints: [{ at: now - (i + 1) * 60000, kind: 'progress', text: '进展 ' + i, idemKey: 'k-' + i }],
  }))
  const s1 = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: 'D:/ws', now, capabilities: { relatedSearch: true } })
  const s2 = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: 'D:/ws', focusEventIds: ['evt_00000003'], now })
  eq(s1.version, s2.version, '[版本稳定] 仅切换 focus 不改变历史 version（不打断历史分页）')
  ok(s1.nextCursor === s2.nextCursor || (s1.nextCursor === null && s2.nextCursor === null), '[游标稳定] 切换 focus 不影响 history nextCursor')
  ok(s1.capabilities.verifyOrigin === true && s1.capabilities.relatedSearch === true && s1.capabilities.schedule === false, '[capabilities] 默认 verifyOrigin=true/relatedSearch=false/schedule=false 且支持布尔透传')
  ok(s1.timeBasis && s1.timeBasis.dayBoundaryMinutes === 450 && typeof s1.timeBasis.timeZone === 'string', '[timeBasis] 标明 dayBoundaryMinutes 与 timeZone')

  const s3 = buildTimelineSnapshotPre({ events: [...events, { ...events[0], updatedAt: now, checkpoints: [{ at: now - 100, kind: 'progress', text: '新检查点' }] }], sessionId: 's1', workspaceKey: 'D:/ws', now })
  ok(s3.version !== s1.version, '[版本变化] 新增检查点改变 version（供上层 stale 检测）')
  const s4 = buildTimelineSnapshotPre({ events, sessionId: 's1', workspaceKey: 'D:/ws', dayBoundaryMinutes: 840, now })
  ok(s4.version !== s1.version && s4.timeBasis.dayBoundaryMinutes === 840, '[日界纳入版本] dayBoundaryMinutes 改变 ⇒ version 改变')

  // 历史 keyset 游标无重复翻页集成
  const big = [{ id: 'evt_00000001', name: '大事件', status: 'active', checkpoints: Array.from({ length: 45 }, (_, i) => ({ at: now - i * 1000, kind: 'progress', text: 'c' + i })) }]
  const page1 = buildTimelineSnapshotPre({ events: big, sessionId: 's', workspaceKey: 'w', mode: 'checkpoints', limit: 10, now })
  const page2 = buildTimelineSnapshotPre({ events: big, sessionId: 's', workspaceKey: 'w', mode: 'checkpoints', limit: 10, before: page1.nextCursor, now })
  const k1 = new Set(page1.history.items.map((x) => x.key))
  ok(page2.history.items.every((x) => !k1.has(x.key)) && page2.history.items.length === 10, '[集成翻页] before=nextCursor 翻下一页无重复')
}

// ── 5. 纯函数：深冻结入参不被修改 ──
{
  const events = [{ id: 'evt_00000001', name: '冻结测试', status: 'active', sections: { doing: 'd', next: 'n' }, checkpoints: [{ at: now - 1000, kind: 'progress', text: 't' }] }]
  const freeze = (o) => { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) freeze(v) } return o }
  freeze(events)
  const s = buildTimelineSnapshotPre({ events, sessionId: 's', workspaceKey: 'w', now })
  eq(s.focus.length, 1, '[纯函数] 深冻结 events 下正常产出快照且不抛错')
}

// ── 6. 真实 136 事件 / 1,958 检查点库：只读复制到 D 盘，对比旧 /event-list?all=1 字节数 ──
{
  const workDir = 'D:/mv2-research-output/tmp/tlmod-work'
  fs.mkdirSync(workDir, { recursive: true })
  const copyPath = path.join(workDir, 'event-store-snapshot.json')
  if (!fs.existsSync(copyPath)) {
    const src = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'memory', 'workspaces', '--D--dsh-auto-memory--', 'handoff', 'event-store.json')
    if (fs.existsSync(src)) fs.copyFileSync(src, copyPath)
  }
  if (fs.existsSync(copyPath)) {
    const rawBuf = fs.readFileSync(copyPath)
    const store = JSON.parse(rawBuf.toString('utf8'))
    const evs = Array.isArray(store.events) ? store.events : []
    const totalCps = evs.reduce((n, e) => n + (Array.isArray(e.checkpoints) ? e.checkpoints.length : 0), 0)
    ok(evs.length === 136 && totalCps === 1958, '[真实库规模核对] 136 事件 / 1958 检查点', evs.length + ' events / ' + totalCps + ' cps')

    // 旧 /event-list?all=1 生产 list() 同参数调用
    const oldList = await eventStorePre.list(copyPath, { cursor: 0, limit: 50, all: true, status: null, withPercept: true, withTime: true, withKind: true, withMembers: true, withMeta: true, withCheckpointQuad: true })
    const oldBytes = Buffer.byteLength(JSON.stringify(oldList), 'utf8')

    const wsKey = 'D:\\dsh-auto-memory'
    const gSnap = buildTimelineSnapshotPre({ events: evs, sessionId: 'session-bench', workspaceKey: wsKey, mode: 'groups', limit: 30, now: Date.now() })
    const cSnap = buildTimelineSnapshotPre({ events: evs, sessionId: 'session-bench', workspaceKey: wsKey, mode: 'checkpoints', limit: 30, now: Date.now() })
    const gBytes = Buffer.byteLength(JSON.stringify(gSnap), 'utf8')
    const cBytes = Buffer.byteLength(JSON.stringify(cSnap), 'utf8')
    const gReduction = 1 - gBytes / oldBytes
    const cReduction = 1 - cBytes / oldBytes

    ok(gBytes <= 32768, '[真实库体积] groups 默认 limit=30 快照 ≤32KB', gBytes + ' B')
    ok(cBytes <= 32768, '[真实库体积] checkpoints 默认 limit=30 快照 ≤32KB', cBytes + ' B')
    ok(gReduction > 0.95, '[真实库缩减率] groups 相比旧全量列表缩减 >95%', (gReduction * 100).toFixed(2) + '%')
    ok(gSnap.focus.length >= 1 && gSnap.focus.length <= 3 && gSnap.focus.every((f) => f.reason === 'workspace-recent'), '[真实库焦点] 未传焦点时仅给 ≤3 个 workspace-recent')

    const measure = {
      measuredAt: new Date().toISOString(),
      events: evs.length,
      checkpoints: totalCps,
      storeFileBytes: rawBuf.length,
      compactStoreJsonBytes: Buffer.byteLength(JSON.stringify(store), 'utf8'),
      oldEventListAllBytes: oldBytes,
      snapshotGroupsLimit30Bytes: gBytes,
      snapshotCheckpointsLimit30Bytes: cBytes,
      groupsReductionPct: Number((gReduction * 100).toFixed(2)),
      checkpointsReductionPct: Number((cReduction * 100).toFixed(2)),
      focusSample: gSnap.focus.map((f) => ({ eventId: f.eventId, reason: f.reason, lastProgressAt: f.lastProgressAt })),
    }
    fs.writeFileSync(path.join(workDir, 'snapshot-bytes-measurement.json'), JSON.stringify(measure, null, 2), 'utf8')
    console.log('MEASURE ' + JSON.stringify(measure))
  } else {
    ok(false, '[真实库文件] 未找到真实库快照副本 ' + copyPath)
  }
}

console.log('\n── timeline-snapshot 验收：' + pass + ' PASS / ' + fail + ' FAIL ──')
if (fail > 0) process.exit(1)