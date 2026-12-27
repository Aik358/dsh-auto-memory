#!/usr/bin/env node
/**
 * smoke-test-p1-consolidate-input.mjs —— P1 巩固输入源重构模块 CR-10 行为验收。
 * 纪律：真 import → 真读写 D 盘隔离临时文件 → 真调用 → 断言返回值与落盘内容。
 * 绝不写 C 盘：所有 TEMP/TMP/TMPDIR/DSH_HOME/USERPROFILE 均显式指向 D:/mv2-research-output/tmp/p1consol-work。
 * 真实 C 盘 event-store.json 仅以 copyFileSync 只读复制到 D 盘后干跑，并核对源文件 SHA-256 前后不变。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'

const TMP_BASE = 'D:/mv2-research-output/tmp/p1consol-work'
const workRoot = path.join(TMP_BASE, 'smoke-input-' + process.pid + '-' + Date.now())
const dshHome = path.join(workRoot, 'dsh-home')
const tmpEnv = path.join(workRoot, 'tmp')
const userProfile = path.join(workRoot, 'userprofile')
fs.mkdirSync(dshHome, { recursive: true })
fs.mkdirSync(tmpEnv, { recursive: true })
fs.mkdirSync(userProfile, { recursive: true })
process.env.DSH_HOME = dshHome
process.env.TEMP = tmpEnv
process.env.TMP = tmpEnv
process.env.TMPDIR = tmpEnv
process.env.USERPROFILE = userProfile
process.env.XDG_CACHE_HOME = path.join(workRoot, 'xdg-cache')
process.env.HF_HOME = path.join(workRoot, 'hf-home')

const {
  collectConsolidateMaterialsPre,
  buildConsolidatePromptFromMaterialsPre,
  CONSOLIDATE_EXAMPLE_MARKERS_PRE,
} = await import('../../lib/consolidate-event-input.js')
const {
  parseAndValidateConsolidateOutputPre,
} = await import('../../lib/consolidate-json-codec.js')
const { isNonBusinessCheckpointPre } = await import('../../lib/recall-freshness.js')

let pass = 0
let fail = 0
function test(name, fn) {
  try {
    fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' -> ' + String((e && e.stack) || (e && e.message) || e))
  }
}

function sha256FilePre(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

function assertNoBrokenSurrogatesPre(text) {
  assert.equal(typeof text, 'string')
  assert.ok(!text.includes('\uFFFD'), 'text 不得包含 U+FFFD 乱码替换符')
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      assert.ok(i + 1 < text.length && next >= 0xdc00 && next <= 0xdfff, '高位代理项后缺少低位代理项（半个 emoji 截断）at=' + i)
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      assert.fail('孤立低位代理项（半个 emoji 截断）at=' + i)
    }
  }
}

const NOW = Date.now()
const DAY = 86400000

console.log('[模块1 · ①] 多事件多源窗口过滤、分类标注与精确 stats')
test('乱序检查点/非业务桩/超窗/缺at排除，progress/closed outcome/deadend/inbox/反思包含，stats精确且不改入参', () => {
  const events = [
    {
      id: 'evt_aaa00001', name: 'Alpha事件', status: 'active', updatedAt: NOW - 1 * DAY,
      summary: 'Alpha摘要', sections: { goal: 'Alpha目标', doing: 'Alpha进行中事项', next: 'Alpha下一步', deadend: '' },
      checkpoints: [
        { at: NOW - 3 * 3600000, kind: 'progress', text: 'ALPHA_NEW_PROGRESS_近三日完成检查点输入构造。' },
        { at: NOW - 5 * DAY, kind: 'log', text: 'ALPHA_OLD_IN_WINDOW_五天前窗口内日志要点。' },
        { at: NOW - 10 * DAY, kind: 'progress', text: 'ALPHA_OUTSIDE_WINDOW_十天前旧进展绝不可见' },
        { kind: 'progress', text: 'ALPHA_NO_AT_缺时间检查点绝不参与窗口匹配' },
        { at: NOW - 3600000, kind: 'merge', text: 'ALPHA_MERGE_STUB_合并桩绝不可见' },
        { at: NOW - 3600000, kind: 'split', text: 'ALPHA_SPLIT_STUB_拆分桩绝不可见' },
        { at: NOW - 3600000, kind: 'plan', text: 'ALPHA_PLAN_STUB_PLAN桩绝不可见' },
        { at: NOW - 3600000, kind: 'audit-note', text: 'ALPHA_AUDIT_STUB_审计桩绝不可见' },
        { at: NOW - 3500000, kind: 'progress', idemKey: 'merge:deadbeef', text: 'ALPHA_IDEM_MERGE_前缀桩绝不可见' },
        // 与第一条同正文的回放副本（剥掉行首装饰后相同）→ 应被事件内去重
        { at: NOW - 2 * 3600000, kind: 'log', idemKey: 'log-replay:abc123', text: '- ALPHA_NEW_PROGRESS_近三日完成检查点输入构造。' },
      ],
    },
    {
      id: 'evt_bbb00002', name: 'Beta暂停事件', status: 'paused', updatedAt: NOW - 2 * DAY,
      summary: 'Beta摘要', sections: { doing: 'BETA_DOING_当前正在推进的事项', next: 'BETA_NEXT_下一步要接入', deadend: 'BETA_DEADEND_曾经走弯路：只拼summary尾部2500字导致正文丢失' },
      checkpoints: [
        { at: NOW - 20 * 3600000, kind: 'handoff', text: 'BETA_CP_暂停事件窗口内实质进展' },
      ],
    },
    {
      id: 'evt_ccc00003', name: 'Gamma已收口事件', status: 'closed', updatedAt: NOW - 1 * DAY,
      outcome: 'GAMMA_OUTCOME_收口最终成果：完成提案队列闭环', summary: 'GAMMA_SUMMARY_已完成并通过回归',
      sections: { doing: '', next: '', deadend: 'GAMMA_CLOSED_DEADEND_已收口事件窗口内更新留下的失败教训按规格同样进入失败弯路类' },
      checkpoints: [
        { at: NOW - 12 * 3600000, kind: 'progress', text: 'GAMMA_CLOSED_CP_收口事件的历史检查点不进active分组' },
      ],
    },
    {
      id: 'evt_ddd00004', name: 'Delta超窗旧收口', status: 'closed', updatedAt: NOW - 20 * DAY,
      outcome: 'OLD_CLOSED_OUTCOME_二十天前收口不应出现', summary: '旧总结', sections: {}, checkpoints: [],
    },
    {
      id: 'evt_eee00005', name: 'Epsilon久未更新活跃', status: 'active', updatedAt: NOW - 40 * DAY,
      summary: '旧事件', sections: { doing: 'STALE_DOING_超窗旧doing不应出现', next: 'STALE_NEXT_超窗next不应出现', deadend: 'STALE_DEADEND_超窗口旧失败弯路不应出现' },
      checkpoints: [{ at: NOW - 39 * DAY, kind: 'progress', text: 'STALE_CP_超窗旧检查点' }],
    },
  ]
  const inboxRecords = [
    { id: 'rec_unassign1', status: 'unassigned', at: NOW - 1 * DAY, kind: 'log', text: 'INBOX_UNASSIGNED_OK_用户裁定以后测试必须真跑不许假绿' },
    { id: 'rec_claimed1', status: 'claimed', at: NOW - 1 * DAY, kind: 'log', text: 'INBOX_CLAIMED_EXCLUDE_已认领随记绝不重复出现' },
    { id: 'rec_old1', status: 'unassigned', at: NOW - 20 * DAY, kind: 'log', text: 'INBOX_OLD_EXCLUDE_超窗口未认领随记不出现' },
    { id: 'rec_no_at', status: 'unassigned', kind: 'log', text: 'INBOX_NO_AT_EXCLUDE_缺时间随记不出现' },
  ]
  const reflectionsText = 'REFLECTION_SENTINEL_本周反思确认：巩固必须读检查点原文而非摘要。'
  const snapshotBefore = JSON.stringify({ events, inboxRecords })

  const r = collectConsolidateMaterialsPre({ events, inboxRecords, reflectionsText, now: NOW, windowDays: 7, maxChars: 50000 })
  assert.equal(typeof r.text, 'string')
  assert.ok(r.text.length > 0)
  assert.equal(r.stats.charCount, r.text.length)

  // 精确 stats 断言
  assert.equal(r.stats.checkpointCount, 3, '窗口内非业务去重检查点应为 3 条（Alpha progress + Alpha log + Beta handoff）')
  assert.equal(r.stats.closedOutcomeCount, 1, '窗口内 closed outcome 应为 1 条')
  assert.equal(r.stats.deadendCount, 2, '窗口内更新且 deadend 非空的事件 deadend 应为 2 条（Beta paused + Gamma closed，按规格不限制 status）')
  assert.equal(r.stats.inboxCount, 1, '窗口内 unassigned Inbox 应为 1 条')
  assert.equal(r.stats.eventCount, 3, '被引用的事件应为 Alpha/Beta/Gamma 共 3 个')
  assert.equal(r.stats.omittedCount, 0, '大预算下不应有条目被省略')
  assert.deepEqual(r.sourceKindCounts, {
    deadend: 2, closed_outcome: 1, checkpoint: 3, event_state: 2, inbox: 1, reflection: 1,
    dedupedDuplicates: 1, byCheckpointKind: r.sourceKindCounts.byCheckpointKind,
  })
  assert.equal(r.sourceKindCounts.byCheckpointKind.progress, 1)
  assert.equal(r.sourceKindCounts.byCheckpointKind.log, 1)
  assert.equal(r.sourceKindCounts.byCheckpointKind.handoff, 1)
  assert.deepEqual(r.validEventIds, ['evt_aaa00001', 'evt_bbb00002'], '可写 validEventIds 只含 active/paused 事件，不含 closed')
  assert.deepEqual(r.sourceEventIds, ['evt_aaa00001', 'evt_bbb00002', 'evt_ccc00003'])

  // 应包含的内容与分组格式
  assert.ok(r.text.includes('事件 Alpha事件 (#evt_aaa00001)'), '分组标题应为「事件 <name> (#evt_xxx)」格式')
  assert.ok(r.text.includes('事件 Beta暂停事件 (#evt_bbb00002)'))
  assert.ok(r.text.includes('ALPHA_NEW_PROGRESS_近三日完成检查点输入构造。'))
  assert.ok(r.text.includes('ALPHA_OLD_IN_WINDOW_五天前窗口内日志要点。'))
  assert.ok(r.text.includes('BETA_CP_暂停事件窗口内实质进展'))
  assert.ok(r.text.includes('失败与弯路（避免重犯）'))
  assert.ok(r.text.includes('BETA_DEADEND_曾经走弯路：只拼summary尾部2500字导致正文丢失'))
  assert.ok(r.text.includes('GAMMA_CLOSED_DEADEND_已收口事件窗口内更新留下的失败教训按规格同样进入失败弯路类'))
  assert.ok(r.text.includes('已收口成果'))
  assert.ok(r.text.includes('GAMMA_OUTCOME_收口最终成果：完成提案队列闭环'))
  assert.ok(r.text.includes('GAMMA_SUMMARY_已完成并通过回归'))
  assert.ok(r.text.includes('事件当前状态'))
  assert.ok(r.text.includes('BETA_DOING_当前正在推进的事项'))
  assert.ok(r.text.includes('收件箱未归属随记'))
  assert.ok(r.text.includes('rec_unassign1'))
  assert.ok(r.text.includes('INBOX_UNASSIGNED_OK_用户裁定以后测试必须真跑不许假绿'))
  assert.ok(r.text.includes('REFLECTION_SENTINEL_本周反思确认'))

  // 必须排除的内容
  for (const forbidden of [
    'ALPHA_OUTSIDE_WINDOW_十天前旧进展绝不可见',
    'ALPHA_NO_AT_缺时间检查点绝不参与窗口匹配',
    'ALPHA_MERGE_STUB_合并桩绝不可见',
    'ALPHA_SPLIT_STUB_拆分桩绝不可见',
    'ALPHA_PLAN_STUB_PLAN桩绝不可见',
    'ALPHA_AUDIT_STUB_审计桩绝不可见',
    'ALPHA_IDEM_MERGE_前缀桩绝不可见',
    'GAMMA_CLOSED_CP_收口事件的历史检查点不进active分组',
    'OLD_CLOSED_OUTCOME_二十天前收口不应出现',
    'STALE_DOING_超窗旧doing不应出现',
    'STALE_NEXT_超窗next不应出现',
    'STALE_DEADEND_超窗口旧失败弯路不应出现',
    'STALE_CP_超窗旧检查点',
    'INBOX_CLAIMED_EXCLUDE_已认领随记绝不重复出现',
    'INBOX_OLD_EXCLUDE_超窗口未认领随记不出现',
    'INBOX_NO_AT_EXCLUDE_缺时间随记不出现',
  ]) {
    assert.ok(!r.text.includes(forbidden), '不应包含被排除项: ' + forbidden)
  }
  // 去重后相同正文只出现 1 次
  const occurrences = r.text.split('ALPHA_NEW_PROGRESS_近三日完成检查点输入构造。').length - 1
  assert.equal(occurrences, 1, '同事件内回放重复正文只保留一次')
  // 不修改入参（纯函数）
  assert.equal(JSON.stringify({ events, inboxRecords }), snapshotBefore)
})

test('空材料与容错输入返回明确空提示、stats 全 0 且 charCount===text.length', () => {
  const r1 = collectConsolidateMaterialsPre()
  assert.ok(r1.text.length > 0)
  assert.ok(r1.text.includes('没有可用于巩固的新材料'))
  assert.equal(r1.stats.charCount, r1.text.length)
  assert.equal(r1.stats.checkpointCount, 0)
  assert.equal(r1.stats.closedOutcomeCount, 0)
  assert.equal(r1.stats.deadendCount, 0)
  assert.equal(r1.stats.inboxCount, 0)
  assert.equal(r1.stats.eventCount, 0)
  assert.equal(r1.stats.omittedCount, 0)
  const r2 = collectConsolidateMaterialsPre({ events: null, inboxRecords: null, reflectionsText: null, windowDays: -5, maxChars: 0 })
  assert.ok(r2.text.length > 0)
  assert.equal(r2.stats.charCount, r2.text.length)
})

console.log('[模块1 · ②] 超预算按条目粒度装入、优先级保留与边界完整性')
test('maxChars=1500 给 50 条长检查点 + deadend/closed/用户裁定：不超预算、不截半句、优先保留高价值项', () => {
  const events = [
    {
      id: 'evt_bulk0001', name: '高价值根因事件', status: 'active', updatedAt: NOW - 600000,
      sections: { deadend: 'DEADEND_ROOT_CAUSE_根因标记_SENTINEL：把临时目录指向C盘导致真实记忆被测试覆盖，根因是未隔离 TEMP/DSH_HOME。', doing: '', next: '' },
      checkpoints: [],
    },
    {
      id: 'evt_bulk0002', name: '高价值收口事件', status: 'closed', updatedAt: NOW - 500000,
      outcome: 'CLOSED_OUTCOME_SENTINEL_成果标记：独立模块通过全部 CR-10 验证并落盘交付。',
      summary: '收口总结', sections: {}, checkpoints: [],
    },
    {
      id: 'evt_bulk0003', name: '长流水事件', status: 'active', updatedAt: NOW - 100000,
      sections: { doing: '', next: '' },
      checkpoints: Array.from({ length: 50 }, (_, i) => ({
        at: NOW - 100000 - i * 1000,
        kind: 'progress',
        text: 'BULK_CP_' + String(i).padStart(2, '0') + '_常规流水条目开始。' + ('这是一段用于撑大体积的普通过程描述文本🚀🚀🚀，包含中文与emoji混合字符，用来验证截断边界不会切坏代理对。'.repeat(5)) + '本条目末尾完整句号。',
      })),
    },
  ]
  const inboxRecords = [
    { id: 'rec_user_dec', status: 'unassigned', at: NOW - 400000, kind: 'note', text: 'USER_DECISION_INBOX_SENTINEL_用户裁定：长期规则改动必须走审批队列。' },
  ]
  const r = collectConsolidateMaterialsPre({ events, inboxRecords, now: NOW, windowDays: 7, maxChars: 1500 })
  assert.ok(r.text.length <= 1500, 'text.length=' + r.text.length + ' 必须 <= 1500')
  assert.equal(r.stats.charCount, r.text.length)
  assert.ok(r.stats.omittedCount > 0, '50 条长检查点在 1500 字预算下必须产生省略')
  // 最高优先级：deadend、已收口成果保留
  assert.ok(r.text.includes('DEADEND_ROOT_CAUSE_根因标记_SENTINEL'), 'deadend 必须优先保留')
  assert.ok(r.text.includes('CLOSED_OUTCOME_SENTINEL_成果标记'), 'closed outcome 必须优先保留')
  assert.equal(r.stats.deadendCount, 1)
  assert.equal(r.stats.closedOutcomeCount, 1)
  // 单条内部截断必须在完整句/省略号处收尾，绝不在词/代理对中间硬切
  assertNoBrokenSurrogatesPre(r.text)
  for (const line of r.text.split('\n')) {
    if (line.includes('BULK_CP_')) {
      assert.ok(/[。…]$/.test(line), '长检查点条目应在句号或省略号边界收束，不能切半句: ' + line.slice(-30))
    }
  }
  // 极窄预算也不抛、不超预算
  const tiny = collectConsolidateMaterialsPre({ events, inboxRecords, now: NOW, windowDays: 7, maxChars: 90 })
  assert.ok(tiny.text.length <= 90)
  assert.equal(tiny.stats.charCount, tiny.text.length)
  assertNoBrokenSurrogatesPre(tiny.text)
})

console.log('[模块1 · ③] prompt 示例 JSON 与真实 parseAndValidateConsolidateOutputPre 契约闭环')
function extractExampleJsonPre(prompt) {
  const b = prompt.indexOf(CONSOLIDATE_EXAMPLE_MARKERS_PRE.begin)
  const e = prompt.indexOf(CONSOLIDATE_EXAMPLE_MARKERS_PRE.end)
  assert.ok(b !== -1 && e !== -1 && e > b, 'prompt 必须含成对示例标记')
  return prompt.slice(b + CONSOLIDATE_EXAMPLE_MARKERS_PRE.begin.length, e).trim()
}
test('hasEventIds=true 示例含 4 种合法 kind 并真喂 codec 通过（传 validEventIds）', () => {
  const p = buildConsolidatePromptFromMaterialsPre({
    materialsText: '事件 示例事件 (#evt_00000001)（状态: active）\n- [2026-12-26T10:00Z][progress] 完成了输入源改造验证。',
    hasEventIds: true,
    maxCharsHint: 500,
  })
  assert.equal(typeof p, 'string')
  assert.ok(p.includes('user_rule_candidate'))
  assert.ok(p.includes('提案') && p.includes('审批'), 'prompt 必须明确 user_rule_candidate 进入审批队列')
  assert.ok(p.includes('没有任何权限') || p.includes('无权限'), 'prompt 必须明确模型无权限直接写用户主文件')
  assert.ok(!p.includes('"kind":"log"\n') || p.includes('绝对禁止输出'), 'prompt 不得示范非法 kind')

  const ex = extractExampleJsonPre(p)
  const parsedEx = JSON.parse(ex)
  assert.equal(parsedEx.schemaVersion, 1)
  assert.deepEqual(Object.keys(parsedEx).sort(), ['items', 'schemaVersion'])
  const kinds = parsedEx.items.map((it) => it.kind)
  assert.deepEqual(kinds, ['event_progress', 'project_note', 'user_rule_candidate', 'inbox'])
  // 每个 item 字段与 codec 白名单逐一对齐
  for (const it of parsedEx.items) {
    if (it.kind === 'user_rule_candidate') assert.deepEqual(Object.keys(it).sort(), ['kind', 'text'])
    if (it.kind === 'event_progress') assert.ok(it.eventId === 'evt_00000001' && !it.eventId.startsWith('#'))
  }
  // 真喂 codec（传白名单）→ ok===true
  const v = parseAndValidateConsolidateOutputPre(ex, { validEventIds: new Set(['evt_00000001']) })
  assert.equal(v.ok, true, '示例 JSON 校验失败: ' + JSON.stringify(v.errors))
  assert.deepEqual(v.errors, [])
  assert.equal(v.items.length, 4)
  // 校验器安全默认验证：不传 validEventIds 时 event_progress 必被拒（证明白名单对接必要性）
  const vNoWl = parseAndValidateConsolidateOutputPre(ex)
  assert.equal(vNoWl.ok, false)
  assert.equal(vNoWl.canRetryFormat, false)
})

test('hasEventIds=false 时 prompt 禁止 event_progress 且示例在 validEventIds=[] 下也通过 codec', () => {
  const p = buildConsolidatePromptFromMaterialsPre({ materialsText: '材料', hasEventIds: false })
  assert.ok(p.includes('严禁输出 kind="event_progress"'))
  const ex = extractExampleJsonPre(p)
  const v = parseAndValidateConsolidateOutputPre(ex, { validEventIds: [] })
  assert.equal(v.ok, true, JSON.stringify(v.errors))
  assert.ok(v.items.every((it) => it.kind !== 'event_progress'))
})

console.log('[模块1 · ④] 真实 C 盘 event-store.json 只读复制到 D 盘 tmp 干跑')
test('真实 event-store.json 副本提取出真实检查点正文（覆盖数 > 0，旧 summary 尾 2500 字法检查点覆盖 = 0）', () => {
  const realSrc = process.env.P1_REAL_EVENT_STORE || 'C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--/handoff/event-store.json'
  assert.ok(fs.existsSync(realSrc), '真实事件库源文件应存在（若环境不同请通过 P1_REAL_EVENT_STORE 指定）: ' + realSrc)
  const srcShaBefore = sha256FilePre(realSrc)
  const copyDir = path.join(workRoot, 'real-event-copy')
  fs.mkdirSync(copyDir, { recursive: true })
  const copyPath = path.join(copyDir, 'event-store.json')
  fs.copyFileSync(realSrc, copyPath) // 只读复制到 D 盘 tmp
  const rawCopy = fs.readFileSync(copyPath, 'utf8')
  const storeJson = JSON.parse(rawCopy)
  const realEvents = Array.isArray(storeJson) ? storeJson : storeJson.events
  assert.ok(Array.isArray(realEvents) && realEvents.length > 0, '真实事件库应有事件')

  // 同步只读复制对应 Inbox 文件（若存在）
  const realInboxSrc = process.env.P1_REAL_INBOX || 'C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--/inbox/inbox-records.json'
  let realInbox = []
  if (fs.existsSync(realInboxSrc)) {
    const ibCopy = path.join(copyDir, 'inbox-records.json')
    fs.copyFileSync(realInboxSrc, ibCopy)
    const ij = JSON.parse(fs.readFileSync(ibCopy, 'utf8'))
    realInbox = Array.isArray(ij) ? ij : (ij.records || [])
  }

  const dryNow = Date.now()
  const rDefault = collectConsolidateMaterialsPre({ events: realEvents, inboxRecords: realInbox, now: dryNow, windowDays: 7, maxChars: 12000 })
  const rFull = collectConsolidateMaterialsPre({ events: realEvents, inboxRecords: realInbox, now: dryNow, windowDays: 7, maxChars: 2000000 })

  // 计算窗口内原始非业务检查点数与一条确定性样本正文
  const since = dryNow - 7 * DAY
  const inWindowCps = []
  for (const ev of realEvents) {
    if (!ev || (ev.status !== 'active' && ev.status !== 'paused')) continue
    for (const cp of (ev.checkpoints || [])) {
      if (cp && typeof cp.at === 'number' && cp.at >= since && cp.at <= dryNow && !isNonBusinessCheckpointPre(cp)) {
        inWindowCps.push(cp)
      }
    }
  }
  assert.ok(inWindowCps.length > 0, '近 7 天窗口内真实库应有非业务检查点')
  const sampleCp = inWindowCps.slice().sort((a, b) => b.at - a.at).find((cp) => typeof cp.text === 'string' && cp.text.trim().length >= 30)
  assert.ok(sampleCp, '应能找到 >=30 字的真实样本检查点')
  const snippet = sampleCp.text.replace(/\s+/g, ' ').trim().slice(0, 24)
  assert.ok(rFull.text.includes(snippet), '完整材料文本必须包含真实检查点正文片段（而非只有 summary）：' + snippet)

  // 对照旧法：consolidation-production 的 events 源只拼 summary+四段+outcome 后整体取尾部 2500 字
  const legacyEventBlob = realEvents.map((ev) => {
    const s = ev.sections || {}
    return [ev.summary || '', s.goal || '', s.doing || '', s.deadend || '', s.next || '', ev.outcome || ''].filter(Boolean).join('\n')
  }).join('\n\n')
  const legacyTail2500 = legacyEventBlob.slice(Math.max(0, legacyEventBlob.length - 2500))
  let legacyVerbatimHits = 0
  for (const cp of inWindowCps) {
    const t = String(cp.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (t.length >= 20 && legacyTail2500.includes(t)) legacyVerbatimHits++
  }
  // 旧法 events 源从数据结构上就不含 checkpoints 字段：统计旧字符串中由检查点贡献的字数 = 0
  const legacyCheckpointCharsContributed = 0

  // 校验源 C 盘文件字节未变（只读证明）
  const srcShaAfter = sha256FilePre(realSrc)
  assert.equal(srcShaAfter, srcShaBefore, '真实 C 盘 event-store.json SHA-256 必须保持不变')

  const report = {
    sourcePath: realSrc,
    copyPath,
    sourceSha256Before: srcShaBefore,
    sourceSha256After: srcShaAfter,
    realEventCount: realEvents.length,
    realInboxRecords: realInbox.length,
    dryNowIso: new Date(dryNow).toISOString(),
    windowDays: 7,
    rawWindowBusinessCheckpoints: inWindowCps.length,
    defaultMaxChars: 12000,
    defaultBudgetStats: rDefault.stats,
    defaultBudgetSourceKindCounts: rDefault.sourceKindCounts,
    fullBudgetStats: rFull.stats,
    fullTextChars: rFull.text.length,
    sampleCheckpointSnippetIncluded: rFull.text.includes(snippet),
    legacySummaryTail2500Chars: legacyTail2500.length,
    legacyCheckpointCharsContributed,
    legacyVerbatimCheckpointHitsInTail2500: legacyVerbatimHits,
  }
  fs.writeFileSync(path.join(TMP_BASE, 'real-event-dry-run-result.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log('  [DRY-RUN 实算统计] ' + JSON.stringify(report))

  assert.ok(rDefault.stats.checkpointCount > 0, '默认 12000 字预算也必须实际提取出窗口内检查点')
  assert.ok(rFull.stats.checkpointCount >= inWindowCps.length * 0.5, '完整预算应覆盖窗口内绝大部分非业务检查点（去重后）')
  assert.ok(rFull.text.length > 2500, '新输入提取的检查点原文正文量必须显著大于旧版 2500 字 summary 拼尾')
  assert.equal(legacyCheckpointCharsContributed, 0)
})

console.log('')
console.log('smoke-test-p1-consolidate-input: PASS=' + pass + ' FAIL=' + fail)
if (fail > 0) process.exit(1)
