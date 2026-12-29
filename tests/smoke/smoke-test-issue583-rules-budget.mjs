import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import { message, startDeliveryHost } from '../lib/delivery-step-fixture.mjs'
import { detectLegacyFormatPre, extractRulesLayerPre, splitMemoryEntriesPre } from '../../lib/rules-layer.js'
import { renderRulesForTierPre } from '../../lib/injection/render-rules.js'
import { resolvePolicy } from '../../lib/injection/policy-v2.js'
import { composeUnitDeliveryPre } from '../../lib/injection/unit-delivery.js'

const user = '必须 keep blue ' + '甲'.repeat(4300)
const project = '不得 change green ' + '乙'.repeat(6100)
const userText = '## Fixture\n\n- ' + user
const notesText = '## Fixture\n\n- ' + project
const userRow = '- [用户规约] ## Fixture\n  \n  - ' + user
const projectRow = '- [项目规约] ## Fixture\n  \n  - ' + project
const settings = { rulesLayeringMode: 'self', userRulesWarnChars: 4000, projectRulesWarnChars: 6000 }
const digestRaw = text => createHash('sha256').update(text).digest('hex').slice(0, 16)
// 2026-12-26：仅把本轮有意更新的两条提示行精确替换回 HEAD 原文用于历史基线哈希比对，其余字节零豁免
const HEAD_GUIDE_LINE = '[记忆检索指引] 需要历史信息时：memory_recall（关键词/语义检索历史记忆；scope="events" 只搜事件库）· memory_read（按需取日志/笔记/反思/日历全文）。需要**当前在做什么**时：先看注入的事件卡片；需要项目进度/历史交接时：读 handoff/PLAN.md 与 handoff/*.md 交接账本（四段式：任务状态/目标/已试方案与失败原因/进度与下一步）。目录里看得到但正文未展开的内容，随时可用上述工具取全文。'
const CUR_GUIDE_LINE = '[记忆检索指引] 需要完整记忆全貌/完整用户规约时：memory_read(kind="overview") 一次拉取。需要历史信息时：memory_recall（关键词/语义检索历史记忆；scope="events" 只搜事件库）· memory_read（按需取日志/笔记/反思/日历全文）。当前进度与接续先看事件卡，按 eventId 展开；需要白板用 memory_read(kind="plan")。legacy_files 时再按需读 handoff/PLAN.md 与 handoff/*.md 四段账本（任务状态/目标/已试方案与失败原因/进度与下一步）。'
const normGuideOnly = (s) => s.replace(CUR_GUIDE_LINE, HEAD_GUIDE_LINE)
const digest = text => digestRaw(normGuideOnly(text))
const originalRuleRows = text => text.replaceAll('- [用户规约] ', '- ').replaceAll('- [项目规约] ', '- ')
const originalRuleUnits = text => text.replaceAll('\n[用户规约] ', '\n[规则] ').replaceAll('\n[项目规约] ', '\n[规则] ')

test('rules budget tracks admitted delivery and labels actual sources', async t => {
  const host = await startDeliveryHost()
  const policy = resolvePolicy({ tier: 'human_full' }).policy
  async function session(overrides = {}) {
    // 第二组（显式回滚 promptPolicyMode='legacy'）：冻结铭文基线哈希在 legacy 铭文下逐字节守恒。
    const result = host.session({ promptPolicyMode: 'legacy', ...settings, ...overrides })
    Object.assign(result.state, { ws: 'fixture-workspace', notesPath: 'fixture-notes', userText, notesText })
    await host.persistConfig()
    return result
  }
  async function panels() {
    const config = (await host.get('/api/dsh-auto-memory/config')).rulesBudget
    const debug = (await host.get('/api/dsh-auto-memory/debug')).associativeMemory.rulesBudget
    assert.deepEqual(config, debug, 'both registered routes project the same reading')
    return config
  }
  try {
    await t.test('event view measures emitted rows and warns only in the shared readout', async () => {
      assert.equal((await panels()).available, false)
      const on = await session()
      const { text } = await on.request([message()], { repeat: true, toolStep: true })
      assert(text.includes(userRow + '\n' + projectRow), 'user then legacy unmarked project rule, with original bodies intact')
      assert.doesNotMatch(text, /规约超预算线/)
      // Before #583/#576, this fixture rendered the same full frame without the two source labels.
      assert.equal(digest(originalRuleRows(text)), 'a87d58879f5ded41') // 2026-12-29 root-cure: snapshotInscription event_views/legacy_files split + memory_log kind guidance
      const view = await panels()
      assert.equal(view.available, true)
      assert.equal(view.truncation, false)
      assert.deepEqual([view.user.chars, view.project.chars], [userRow.length, projectRow.length])
      assert.deepEqual([view.user.budget, view.project.budget], [4000, 6000])
      assert(view.user.overBudget && view.project.overBudget && view.anyOver)
      assert.equal(view.totalChars, userRow.length + projectRow.length + 2, 'includes the segment and inter-source newlines')
      assert.equal(view.totalChars, on.state.envelopeMeta.chars.rules)
      assert(!Object.hasOwn((await host.get('/api/dsh-auto-memory/config')).config, '_rulesBudget'))

      const reminder = await on.request([], { repeat: true })
      // 2026-12-29 root-cure: reminder includes intentional snapshotSlimMaintain updates (lib/index.js e8d9ff06).
      assert.equal(digest(reminder.text), '0748273d57145e24')
      assert.equal((await panels()).available, false)

      const exact = await session({ userRulesWarnChars: userRow.length, projectRulesWarnChars: projectRow.length })
      assert.equal((await exact.request([message()])).text, text, 'changing warning thresholds leaves the prompt unmodified')
      const atLimit = await panels()
      assert.equal(atLimit.anyOver, false)
      assert.equal(atLimit.user.pct, 100)
      assert.equal(atLimit.project.pct, 100)
    })

    await t.test('disabled slim retains the admitted reading instead of the newly prepared candidate', async () => {
      const on = await session({ snapshotTieredInject: false, runTierInjectEnabled: true })
      const first = await on.request([message()], { toolStep: true })
      const measured = await panels()
      assert.equal(measured.available, true)
      const next = await on.request([message()], { newTurn: true, repeat: true, beforeRefresh: () => {
        on.state._snapLogFp = 'older-log-fingerprint'
        on.state.userText = '- 必须 keep blue'
      } })
      assert.equal(next.firstPostText, first.text)
      assert.equal(next.changed, false)
      assert.deepEqual(await panels(), measured)
    })

    await t.test('slim, whole-frame rejection and disabled rules clear the rendered-body reading', async () => {
      const slim = await session({ runTierInjectEnabled: true, slimEveryRounds: 1 })
      await slim.request([message()], { toolStep: true })
      assert.equal((await panels()).available, true)
      const next = await slim.request([message()], { newTurn: true, beforeRefresh: () => {
        slim.state._snapLogFp = 'older-log-fingerprint'
      } })
      assert.equal(next.kind, 'human-slim')
      assert.equal((await panels()).available, false)

      const seed = await session()
      await seed.request([message()])
      assert.equal((await panels()).available, true)
      const rejected = await session({ deliveryPolicy: { ...policy, transport: { strength: 'hard', jsChars: 100 } } })
      assert.equal((await rejected.request([message()], { repeat: true })).firstPostText, '')
      assert.equal(rejected.state._deliveryTransportReceiptPre.ok, false)
      assert.equal((await panels()).available, false)

      const disabled = await session({ rulesLayeringMode: 'off' })
      assert.doesNotMatch((await disabled.request([message()])).text, /\[(?:用户|项目)规约\]/)
      assert.equal((await panels()).available, false)
    })

    await t.test('units account for selected representations and source labels', async () => {
      const on = await session({ injectBudgetChars: 50000, deliveryPolicy: { ...policy, deliveryMode: 'units' } })
      const frame = await on.request([message()], { repeat: true, toolStep: true })
      const userUnit = '\n[用户规约] ' + userText
      const projectUnit = '\n[项目规约] ' + notesText
      assert(frame.text.includes(userUnit + projectUnit))
      assert.equal(digest(originalRuleUnits(frame.text)), 'a84199aa2468455c') // 2026-12-29 root-cure: snapshotInscription event_views/legacy_files split + memory_log kind guidance
      const view = await panels()
      assert.deepEqual([view.user.chars, view.project.chars], [userUnit.length, projectUnit.length])
      assert.equal(view.totalChars, userUnit.length + projectUnit.length)
      // 2026-12-29 root-cure: same intentional snapshotSlimMaintain reminder update in units mode (lib/index.js e8d9ff06).
      assert.equal(digest((await on.request([], { repeat: true })).text), '72929ba524ce26dc')
      assert.equal((await panels()).available, false)

      const result = composeUnitDeliveryPre({
        policy: { ...policy, modules: { ...policy.modules, rules: { ...policy.modules.rules, view: 'pointer' } } },
        phase: 'human_full', budgetChars: 50000,
        sources: { rules: extractRulesLayerPre({ userText, notesText, ...settings }) },
      })
      const labels = result.text.split('\n').slice(1)
      assert.deepEqual(labels.map(line => line.slice(0, 6)), ['[用户规约]', '[项目规约]'])
      assert(!result.text.includes(user) && !result.text.includes(project))
      assert.deepEqual(result.receipt.rulesBudget, {
        user: labels[0].length + 1, project: labels[1].length + 1, totalChars: result.text.length,
      })
    })

    await t.test('an interleaved rules array retains order, explanations and legacy project selection', () => {
      const sample = renderRulesForTierPre({ tier: 'human_full', rules: [
        { layer: 'project', text: 'project one' },
        { layer: 'user', text: 'user one' },
        { layer: 'project', kind: 'note', text: '（说明）project note' },
      ] })
      assert.deepEqual(sample.text.split('\n'), [
        '- [项目规约] project one', '- [用户规约] user one', '- （说明）[项目规约] project note',
      ])
      const [projectRow, userRow, projectNote] = sample.text.split('\n')
      assert.equal(sample.chars.project, projectRow.length + projectNote.length)
      assert.equal(sample.chars.user, userRow.length)
      assert.equal(sample.chars.text, sample.chars.project + sample.chars.user + 2)
      const onlyProject = extractRulesLayerPre({ userText, notesText, rulesLayeringMode: 'none' })
      assert.deepEqual(onlyProject.rules.map(item => item.layer), ['project'])
    })

    await t.test('workspace legacy detection ignores unrelated global user anchors/text', () => {
      const globalUser = '## User memory\n\n- A global preference without an anchor.'
      const workspaceNotes = '## Project notes\n\n- Project content still awaiting eventization.'
      const onlyGlobal = detectLegacyFormatPre({ userText: globalUser, notesText: '', eventStore: [], logCount: 0, legacyScope: 'workspace' })
      assert.equal(onlyGlobal.legacy, false, 'global-only content does not create a workspace migration prompt')
      assert.equal(onlyGlobal.counts.userEntries, 1, 'global entries remain visible in counts')
      const emptyShell = { id:'evt_empty', summary:'old shell', sections:{goal:'',doing:'',deadend:'',next:''}, checkpoints:[], outcome:'', rationale:'', outcomes:[], userPercept:[], agentTrace:[], sharedGround:[], commitments:[], constraints:[] }
      const shellOnly = detectLegacyFormatPre({ userText: globalUser, notesText: workspaceNotes, eventStore:[emptyShell], logCount:4, legacyScope:'workspace' })
      assert.equal(shellOnly.eventized,true,'raw event count remains visible as metadata')
      assert.equal(shellOnly.stableEventized,false,'empty event shell is not completion evidence')
      assert.equal(shellOnly.legacy,true,'an empty event cannot hide visible unanchored project notes')
      assert(shellOnly.reasons.some(reason => reason.startsWith('event-store-incomplete')),'empty event yields an actionable advisory')
      const migrated = detectLegacyFormatPre({ userText: globalUser, notesText: workspaceNotes, eventStore: [{ id: 'evt_existing', sections:{goal:'Project content migrated',doing:'Imported records',deadend:'',next:''}, checkpoints:[{text:'Converted project note into an event'}] }], logCount: 4, legacyScope: 'workspace' })
      assert.equal(migrated.eventized, true)
      assert.equal(migrated.stableEventized,true,'non-empty structured event content proves prior migration')
      assert.equal(migrated.counts.anchors, 0, 'workspace anchor count excludes global user text')
      assert.equal(migrated.legacy, false, 'stable eventized workspace does not loop only because legacy markdown lacks anchors')
      assert(migrated.reasons.some(reason => reason.startsWith('eventized-no-anchors')), 'advisory preserves the reason without looping the upgrade prompt')
      const legacy = detectLegacyFormatPre({ userText: globalUser, notesText: workspaceNotes, eventStore: [], logCount: 4, legacyScope: 'workspace' })
      assert.equal(legacy.legacy, true, 'logs and notes without anchors and events remain migration candidates')
      const anchoredProject = '<!-- memory:mem_0123456789abcdef0123456789abcdef -->\n- Project rule'
      assert.equal(detectLegacyFormatPre({ userText: globalUser, notesText: anchoredProject, eventStore: [], logCount: 1, legacyScope: 'workspace' }).legacy, false, 'workspace anchor is sufficient when global source has none')
      assert.equal(detectLegacyFormatPre({ userText: globalUser, notesText: '', eventStore: [], logCount: 0 }).legacy, true, 'default combined scope remains backward compatible')
      const anchoredUser = '<!-- memory:mem_0123456789abcdef0123456789abcdef -->\n- Global rule'
      const isolatedNotes = '## Project\n\n- Historical project note'
      const isolatedInput = { userText: anchoredUser, notesText: isolatedNotes, eventStore: [], logCount: 1, legacyScope: 'workspace' }
      assert.equal(detectLegacyFormatPre(isolatedInput).legacy, true, 'workspace legacy ignores a global anchor')
      const source = detectLegacyFormatPre.toString()
      const mutatedSource = source.replace('workspaceOnly ? notesText :', 'false ? notesText :')
      assert.notEqual(mutatedSource, source, 'legacy scope mutation was applied')
      const mutatedDetector = new Function('clean', 'splitMemoryEntriesPre', 'hasStableEventizedContentPre', 'return (' + mutatedSource + ')')(value => String(value == null ? '' : value), splitMemoryEntriesPre, value => Array.isArray(value) && value.some(event => event && event.sections && Object.values(event.sections).some(text => typeof text === 'string' && text.trim())))
      assert.equal(mutatedDetector(isolatedInput).legacy, false, 'removing workspace scope lets a global anchor mask legacy project content')
    })

    await t.test('settings decode the API readout and keep it out of the write patch', async () => {
      const client = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
      function clientFunction(name) {
        const start = client.indexOf('    function ' + name + '(')
        assert(start >= 0, name)
        const end = client.indexOf('\n    }', start)
        return vm.runInNewContext('(' + client.slice(start, end + 6) + ')')
      }
      const readout = { available: true, anyOver: true }
      const configOf = clientFunction('configOf')
      const display = configOf({ config: { locale: 'zh' }, rulesBudget: readout })
      assert.equal(display._rulesBudget, readout)
      assert.equal(configOf({ config: { locale: 'zh' } })._rulesBudget, undefined)
      const patch = clientFunction('prepareSettingsPatch')(display)
      assert(!Object.hasOwn(patch, '_rulesBudget'))
      assert.equal(patch.locale, 'zh')
    })

    await t.test('V2 unified default prompt swaps inscription while preserving rules budget accounting', async () => {
      const onUnified = await session({ promptPolicyMode: 'unified' })
      const { text } = await onUnified.request([message()], { repeat: true, toolStep: true })
      assert(text.includes(userRow + '\n' + projectRow), 'unified frame still renders original rule rows')
      assert(text.includes('记忆写入规则 · unified'), 'unified frame carries the unified write-policy inscription')
      assert.doesNotMatch(text, /规约超预算线/)
      const view = await panels()
      assert.equal(view.available, true)
      assert.deepEqual([view.user.chars, view.project.budget], [userRow.length, 6000])
      assert.equal(view.totalChars, userRow.length + projectRow.length + 2)
      assert.equal(view.totalChars, onUnified.state.envelopeMeta.chars.rules)
    })
  } finally {
    await host.close()
  }
})
