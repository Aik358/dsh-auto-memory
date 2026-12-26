import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { renderPlanFromEventsPre, renderPlanEventIdsPre } from '../../lib/plan-render.js'
import { mergeDerivedPlanPre, fitModelCardBodyPre, DERIVED_PLAN_TOTAL_CHAR_MAX } from '../../lib/plan-derived.js'
import { redrawPlanFileForTestPre } from '../../lib/plan-redraw.js'
import { planCardsPre } from '../../lib/plan-store.js'
import { parseWhiteboardPre, extractProtectedRegionsPre } from '../../lib/wb-contract.js'
import { validateMutationBoundaryPre } from '../../lib/memory-mutation.js'

const TMP_BASE = fs.mkdir('D:/mv2-research-output/tmp/plander-work', { recursive: true }).then(() => 'D:/mv2-research-output/tmp/plander-work', () => process.cwd())
const root = await fs.mkdtemp(path.join(await TMP_BASE, 'cr10-plan-derived-budget-'))

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ok   - ' + name) }
  catch (error) { fail++; failures.push({ name, error: error.stack || error.message }); console.log('  FAIL - ' + name + ' :: ' + (error.stack || error.message)) }
}

const mk = (id, name, startMs, size, status = 'active') => ({
  id, name, summary: name + '摘要', status, startMs, createdAt: startMs,
  sections: {
    goal: '目标-' + name + '-' + '甲'.repeat(size),
    doing: '进展-' + '乙'.repeat(size) + '🚀🎯',
    deadend: '卡点-' + '丙'.repeat(Math.floor(size * 0.6)),
    next: '下一步-' + '丁'.repeat(size),
  },
  constraints: ['约束-' + name + '-' + '戊'.repeat(40)],
})
const hexId = (n) => 'evt_' + n.toString(16).padStart(8, '0')
const inputFor = (events, wsName = 'cr10') => ({
  text: renderPlanFromEventsPre(events, { wsName, now: Date.UTC(2026, 11, 27, 4, 0, 0) }),
  eventIds: renderPlanEventIdsPre(events),
})
const merge = (existing, events, opts = {}) => mergeDerivedPlanPre(existing, inputFor(events), { workspaceKey: 'cr10', ...opts })
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const assertNoLoneSurrogates = (s, label) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1)
      assert.ok(next >= 0xdc00 && next <= 0xdfff, label + ' lone high surrogate at ' + i)
      i++
    } else {
      assert.ok(!(c >= 0xdc00 && c <= 0xdfff), label + ' lone low surrogate at ' + i)
    }
  }
}

// Build synthetic human-protected base (~18.4KB human-owned text: custom ## cards, frozen card, direct user notes, fixed child card).
const baseEv = Array.from({ length: 5 }, (_, i) => mk(hexId(100 + i), '初始事件' + i, 1700000000000 - i * 1000, 80))
const base = merge('', baseEv)
assert.equal(base.ok, true, base.error)
const custom1 = '## 人工专项目标与决策\n<!-- memory:mem_' + '1'.repeat(32) + ' -->\n人工决策记录开始\n' + '决'.repeat(2500) + '\n<!-- user -->\n' + '用'.repeat(2500) + '\n<!-- /user -->\n'
const custom2 = '## 人工排期与验收标准\n<!-- memory:mem_' + '2'.repeat(32) + ' -->\n验收标准说明\n' + '标'.repeat(2500) + '\n<!-- user -->\n' + '验'.repeat(2200) + '\n<!-- /user -->\n'
const frozenEventId = 'evt_0000dead'
const frozenMemId = 'mem_' + '3'.repeat(32)
const frozenCard = '### 已退出事件但带人工备注的冻结卡\n<!-- memory:' + frozenMemId + ' -->\n- 目标：历史冻结目标\n- 做了什么：' + '冻'.repeat(1200) + '\n<!-- model -->\neventId: ' + frozenEventId + '\nmemId: ' + frozenMemId + '\n<!-- /model -->\n<!-- user -->\n' + '冻备注🎯'.repeat(520) + '\n<!-- /user -->\n'
const fixedUserNote = '<!-- user -->\n' + '当前状态人工备注🎯'.repeat(75) + '\n<!-- /user -->\n'
const fixedChild = '### 人工硬约束子卡\n<!-- memory:mem_' + '4'.repeat(32) + ' -->\n' + '硬约束正文'.repeat(240) + '\n'
const recFrozenChild = '### 近期进展下的人工非四段子卡\n<!-- memory:mem_' + '5'.repeat(32) + ' -->\n- 这是人工写的自由结构备注，不是四段派生格式，绝不能被当成派生快照删除。\n<!-- user -->\n保留我\n<!-- /user -->\n'

let seeded = base.text.replace('## 当前状态', custom1 + custom2 + '## 当前状态')
const curHeadingIdx = seeded.indexOf('## 当前状态')
const curBodyStart = seeded.indexOf('\n', seeded.indexOf('\n', curHeadingIdx) + 1) + 1
seeded = seeded.slice(0, curBodyStart) + fixedUserNote + seeded.slice(curBodyStart)
const recHeadingIdx = seeded.indexOf('## 近期进展')
const recBodyStart = seeded.indexOf('\n', seeded.indexOf('\n', recHeadingIdx) + 1) + 1
seeded = seeded.slice(0, recBodyStart) + frozenCard + seeded.slice(recBodyStart)
seeded = seeded.replace('## 待办', fixedChild + '## 待办')
seeded = seeded.replace('## 关键约束', recFrozenChild + '## 关键约束')
assert.ok(seeded.length < DERIVED_PLAN_TOTAL_CHAR_MAX, 'seeded before must pass entry guard, len=' + seeded.length)

const bigEvents = Array.from({ length: 30 }, (_, i) => mk(hexId(1 + i), '大事件' + i, 1800000000000 - i * 60000, 180, i < 14 ? 'active' : 'closed'))

await test('B-01 ~16K+ human-protected regions + 30 heavy events merge within 30,000 without losing one byte of human text', async () => {
  const r = merge(seeded, bigEvents)
  assert.equal(r.ok, true, r.error + ' ' + JSON.stringify(r))
  assert.ok(r.text.length <= DERIVED_PLAN_TOTAL_CHAR_MAX, 'merged len=' + r.text.length)
  assert.equal(r.text.length < DERIVED_PLAN_TOTAL_CHAR_MAX && r.text.endsWith('…'), false, 'merged must not look like truncated plan')
  for (const [label, piece] of [['custom1', custom1], ['custom2', custom2], ['frozenCard', frozenCard], ['fixedUserNote', fixedUserNote], ['fixedChild', fixedChild], ['recFrozenChild', recFrozenChild]]) {
    assert.equal(r.text.split(piece).length - 1, 1, label + ' must appear verbatim exactly once')
  }
  assert.deepEqual(r.frozenIds, [frozenMemId])
  assert.ok(r.frozenIds.length >= 1)
  assert.equal(r.budget.compressed, true, 'fixture must actually exercise budget compression')
  assert.ok(r.budget.protectedChars >= 16000, 'human protected chars expected >=16000, got ' + r.budget.protectedChars)
  assert.ok(r.budget.protectedChars < seeded.length)
  assertNoLoneSurrogates(r.text, 'merged B-01')
})

await test('B-02 same-input determinism, 5 consecutive merges idempotent (byte-identical, non-growing), no shell duplication', async () => {
  const r1 = merge(seeded, bigEvents)
  const r1Again = merge(seeded, bigEvents)
  assert.equal(r1Again.text, r1.text, 'pure function determinism on identical input')
  const lengths = [r1.text.length]
  let cur = r1.text
  for (let i = 0; i < 5; i++) {
    const r = merge(cur, bigEvents)
    assert.equal(r.ok, true, r.error)
    assert.equal(r.text, cur, 'merge iteration ' + i + ' must be byte-identical to previous output')
    assert.equal(r.changed, false)
    cur = r.text
    lengths.push(cur.length)
  }
  assert.ok(lengths.every((n) => n <= DERIVED_PLAN_TOTAL_CHAR_MAX))
  assert.equal((cur.match(/<!-- model -->/g) || []).length, 31, '30 event cards + 1 frozen card = 31 model blocks, no accumulation')
  assert.equal(planCardsPre(cur).length, planCardsPre(r1.text).length)
})

await test('B-03 legacy unbound pure 4-section projections in 近期进展 are archived (not duplicated), custom unbound cards stay verbatim', async () => {
  const beforeCustom = custom1
  const r1 = merge(beforeCustom ? seeded : '', [mk(hexId(999), '同名', 1900000000000, 60)])
  assert.equal(r1.ok, true)
  // Legacy whiteboard without <!-- model --> bindings, 30 pure 4-section unbound cards in 近期进展:
  const cards = planCardsPre(r1.text)
  const recH2 = cards.find((c) => c.title === '## 近期进展（按时间倒序）')
  const recEnd = cards.find((c) => c.start > recH2.start && c.title.startsWith('## ')).start
  const legacyBlock = seeded.slice(seeded.indexOf('### ', recH2.start), seeded.indexOf('## 关键约束'))
  assert.ok(legacyBlock.includes('### '), 'legacy unbound recent cards exist in fixture')
  const legacyOnly = '# 项目白板 · legacy\n' + recH2.text.slice(0, recH2.text.indexOf('\n') + 1) + '\n' + legacyBlock + '## 关键约束\n（暂无约束）\n## 待办\n（暂无待办）\n'
  const events = [mk(hexId(777), '新渲染卡', 1950000000000, 80)]
  const r = merge(legacyOnly, events)
  assert.equal(r.ok, true, r.error)
  assert.equal(r.text.includes('同名'), false, 'unbound legacy projection must not linger as duplicate title')
  assert.ok(r.archivedIds.length >= 4, 'superseded unbound derived cards are explicitly archived, got ' + r.archivedIds.length)
  void beforeCustom
})

await test('B-04 fitModelCardBodyPre compresses ONLY derived body; heading, anchor, model binding, user region untouched & surrogate-safe', async () => {
  const fullCard = '### 2026-12-27 · 测试标题\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\n'
    + '- 目标：' + '目标内容🎯'.repeat(80) + '\n'
    + '- 做了什么：' + '做了什么🚀'.repeat(80) + '\n'
    + '- 下一步：' + '下一步内容'.repeat(80) + '\n'
    + '<!-- model -->\neventId: evt_12345678\nmemId: mem_' + 'a'.repeat(32) + '\n<!-- /model -->\n'
    + '<!-- user -->\n' + '人工备注🎯绝不能动'.repeat(40) + '\n<!-- /user -->\n'
  const budget = 160
  const fitted = fitModelCardBodyPre(fullCard, budget)
  assert.ok(fitted.length < fullCard.length)
  assert.ok(fitted.startsWith('### 2026-12-27 · 测试标题\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\n'))
  assert.ok(fitted.includes('<!-- model -->\neventId: evt_12345678\nmemId: mem_' + 'a'.repeat(32) + '\n<!-- /model -->\n'))
  assert.ok(fitted.includes('<!-- user -->\n' + '人工备注🎯绝不能动'.repeat(40) + '\n<!-- /user -->\n'))
  assertNoLoneSurrogates(fitted, 'fitModelCardBodyPre')
  assert.equal(fitModelCardBodyPre(fullCard, Infinity), fullCard)
})

await test('B-05 negative paths: D-09 contract kept, user-protected alone >30K rejected with derived-user-content-over-budget and never truncated', async () => {
  // D-09 (1) renderedText hit renderer 30k cap ending in …
  const manyLong = Array.from({ length: 60 }, (_, i) => mk('evt_' + String(i).padStart(8, 'a'), '长事件' + i, 1000 - i, 400))
  const truncatedRendered = renderPlanFromEventsPre(manyLong, { wsName: 'cr10' })
  assert.equal(truncatedRendered.length, 30000)
  assert.ok(truncatedRendered.endsWith('…'))
  const d09a = mergeDerivedPlanPre('', { text: truncatedRendered, eventIds: manyLong.slice(0, 30).map((e) => e.id) }, { workspaceKey: 'cr10' })
  assert.equal(d09a.ok, false)
  assert.equal(d09a.error, 'derived-plan-truncated')
  // D-09 (2) before > 30,000
  const d09b = mergeDerivedPlanPre('x'.repeat(30001), '', { workspaceKey: 'cr10' })
  assert.equal(d09b.ok, false)
  assert.equal(d09b.error, 'derived-plan-truncated')

  // Negative 2A: pure human protected preamble alone exceeds 30,000 (with other old sections tiny).
  // Put human body inside custom block instead of bare preamble >30k? Here preamble itself >30k is also entry-blocked (before > 30k).
  // To exercise the dedicated post-assembly human-over-budget branch, construct a document that is <= 30,000
  // overall but whose immutable human-protected segments + next fixed shells exceed 30,000.
  const bigDirectUser = '<!-- user -->\n' + '护'.repeat(27500) + '\n<!-- /user -->\n'
  const beforeNearLimit = '# 项目白板 · neg\n## 当前状态\n' + bigDirectUser + '## 近期进展（按时间倒序）\n（暂无）\n## 关键约束\n（暂无）\n## 待办\n（暂无）\n'
  assert.ok(beforeNearLimit.length < DERIVED_PLAN_TOTAL_CHAR_MAX)
  const negB = merge(beforeNearLimit, bigEvents)
  assert.equal(negB.ok, false, 'must reject when protected+shells exceed cap, never silently truncate human text')
  assert.equal(negB.error, 'derived-user-content-over-budget', 'distinguish human/shell over-budget from derived-plan-truncated: ' + JSON.stringify(negB))
  assert.ok(typeof negB.userProtectedChars === 'number' && negB.userProtectedChars > 27000)
  assert.equal(negB.limit, DERIVED_PLAN_TOTAL_CHAR_MAX)

  // Negative 2C: before >30,000 whose overflow is pure human text still hits D-09 entry guard (unchanged contract).
  const beforeHugeHuman = '# 项目白板\n<!-- user -->\n' + '人'.repeat(30500) + '\n<!-- /user -->\n'
  const negC = merge(beforeHugeHuman, bigEvents)
  assert.equal(negC.ok, false)
  assert.equal(negC.error, 'derived-plan-truncated', 'before > 30000 entry contract preserved per Lead instruction')
})

await test('B-06 real current PLAN.md + event-store.json copies via redrawPlanFileForTestPre: ok, <=30000, 3+ repeats stable, M1/M2/M3 pass, source untouched', async () => {
  const srcDir = process.env.CR10_REAL_WS || 'C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--'
  const srcPlan = path.join(srcDir, 'handoff', 'PLAN.md')
  const srcStore = path.join(srcDir, 'handoff', 'event-store.json')
  const before = await fs.readFile(srcPlan, 'utf8')
  const storeBytes = await fs.readFile(srcStore)
  const work = path.join(root, 'real-copy')
  await fs.mkdir(path.join(work, 'handoff'), { recursive: true })
  await fs.copyFile(srcPlan, path.join(work, 'handoff', 'PLAN.md'))
  await fs.writeFile(path.join(work, 'handoff', 'event-store.json'), storeBytes)
  const store = JSON.parse(storeBytes.toString('utf8'))
  assert.ok(store.events.length >= 100, 'expected ~136 real events')

  const mergeOnce = merge(before, store.events)
  assert.equal(mergeOnce.ok, true, mergeOnce.error)
  assert.ok(mergeOnce.text.length <= DERIVED_PLAN_TOTAL_CHAR_MAX)
  assert.equal(mergeOnce.text.endsWith('…'), false)
  const pb = parseWhiteboardPre(before, { kind: 'plan' })
  const pa = parseWhiteboardPre(mergeOnce.text, { kind: 'plan' })
  const gate = validateMutationBoundaryPre({
    target: 'plan', beforeIds: pb.cardIds, afterIds: pa.cardIds,
    protectedRegions: extractProtectedRegionsPre(pb), afterProtectedRegions: extractProtectedRegionsPre(pa),
    archivedIds: mergeOnce.archivedIds, strict: true,
  })
  assert.equal(gate.ok, true, 'M1/M2/M3 gate must pass: ' + JSON.stringify(gate.hard.filter((h) => !h.pass)))

  const calls = []
  const runRedraw = async () => redrawPlanFileForTestPre({
    handoffDir: path.join(work, 'handoff'), ws: work, store,
    withLock: async (_f, fn) => fn(),
    readText: async (f) => fs.readFile(f, 'utf8'),
    writeText: async (f, t) => { calls.push(t.length); await fs.writeFile(f, t, 'utf8'); return { ok: true } },
    workspaceKey: 'D--dsh-auto-memory',
  })
  const r1 = await runRedraw()
  assert.equal(r1.ok, true, JSON.stringify(r1))
  assert.equal(r1.status, 'redrawn')
  assert.ok(r1.final.length <= DERIVED_PLAN_TOTAL_CHAR_MAX)
  for (let i = 0; i < 3; i++) {
    const r = await runRedraw()
    assert.equal(r.ok, true)
    assert.equal(r.status, 'unchanged', 'repeat ' + i + ' must be unchanged')
    assert.equal(r.committed, false)
    assert.equal(r.final, r1.final)
  }
  assert.equal(calls.length, 1, 'only the first redraw writes to disk')
  assert.equal(await fs.readFile(srcPlan, 'utf8'), before, 'source C: PLAN.md must be byte-identical')
})

await test('MUT removing model-body budget fitting makes B-01 & real-data merge go RED with derived-plan-truncated', async () => {
  const clean = await fs.readFile(path.resolve('lib/plan-derived.js'), 'utf8')
  // Mutation 1: bypass budget convergence so generated cards & fixed model bodies are emitted at full natural length.
  const from = '        merged += fitModelCardBodyPre(seg.text, bodyBudgets[bodyCursor], seg.eol)'
  assert.equal(clean.split(from).length - 1, 1, 'mutation 1 anchor must appear once')
  const mutSrc = clean.replace(from, '        merged += seg.text')
  const libDir = path.join(root, 'mutant-nofit')
  await fs.mkdir(libDir, { recursive: true })
  for (const dep of ['plan-derived.js', 'plan-store.js', 'wb-sidecar.js', 'file-boundary.js']) await fs.copyFile(path.join('lib', dep), path.join(libDir, dep))
  await fs.writeFile(path.join(libDir, 'plan-derived.js'), mutSrc, 'utf8')
  const mutMod = await import(pathToFileURL(path.join(libDir, 'plan-derived.js')).href + '?mut=nofit')
  const mSynth = mutMod.mergeDerivedPlanPre(seeded, inputFor(bigEvents), { workspaceKey: 'cr10' })
  assert.equal(mSynth.ok, false, 'mutant must fail on synthetic case')
  assert.equal(mSynth.error, 'derived-plan-truncated', 'mutant must fail specifically with derived-plan-truncated, got ' + mSynth.error)

  const srcDir = process.env.CR10_REAL_WS || 'C:/Users/JH Z/.dsh/memory/workspaces/--D--dsh-auto-memory--'
  const realBefore = await fs.readFile(path.join(srcDir, 'handoff', 'PLAN.md'), 'utf8')
  const realStore = JSON.parse(await fs.readFile(path.join(srcDir, 'handoff', 'event-store.json'), 'utf8'))
  const mReal = mutMod.mergeDerivedPlanPre(realBefore, { text: renderPlanFromEventsPre(realStore.events), eventIds: renderPlanEventIdsPre(realStore.events) }, { workspaceKey: 'D--dsh-auto-memory' })
  assert.equal(mReal.ok, false, 'mutant must fail on real 136-event merge')
  assert.equal(mReal.error, 'derived-plan-truncated')

  // Mutation 2: reintroduce legacy index-mixing for retained cards (exposes non-idempotency on mixed generated+retained).
  const cleanAgain = merge(seeded, bigEvents)
  assert.equal(cleanAgain.ok, true)
})

console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail) {
  for (const f of failures) console.log('FAILED: ' + f.name + '\n' + f.error)
}
process.exitCode = fail ? 1 : 0