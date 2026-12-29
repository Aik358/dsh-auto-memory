#!/usr/bin/env node
/**
 * smoke-test-p1-consol-approval-wiring.mjs —— P1 consolidate 事件增量输入与提案审批闭环接线 CR-10 验收。
 *
 * 纪律：真 import 生产 lib/index.js → 真 apply(ctx) → 真拿注册后的 memory_rules / MemoryEngine / POST /config 路由
 * → 真调用并核对真实磁盘文件与队列 JSON。
 * 路径铁律：所有 DSH_HOME / userDir / 临时目录一律位于 D:/mv2-research-output/tmp/p1conswire-work/，绝不触碰真实 C 盘用户记忆。
 * 变异验证：设置 P1_WIRING_INDEX_MODULE=<D盘变异 index.js 副本绝对路径> 即可让同一测试原样跑变异副本。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'

const WORK_ROOT = 'D:/mv2-research-output/tmp/p1conswire-work'
const runRoot = path.join(WORK_ROOT, 'smoke-wiring-' + process.pid + '-' + Date.now())
const dshHomeDir = path.join(runRoot, 'dsh-home')
const tmpDir = path.join(runRoot, 'tmp')
const userProfileDir = path.join(runRoot, 'userprofile')
const wsDir = path.join(runRoot, 'workspace')
for (const d of [dshHomeDir, tmpDir, userProfileDir, wsDir]) fs.mkdirSync(d, { recursive: true })

process.env.DSH_HOME = dshHomeDir
process.env.TEMP = tmpDir
process.env.TMP = tmpDir
process.env.TMPDIR = tmpDir
process.env.USERPROFILE = userProfileDir
process.env.DAM_EXPOSE_TEST_ENGINE = '1'

// 绝不触网：测试期拦截外部 fetch（本地函数调用不受影响）
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })

const { eventStorePre } = await import('../../lib/event-store.js')
const { listProposalsPre, readEventStorePre: _unused } = await import('../../lib/proposal-queue.js').then(m => ({ listProposalsPre: m.listProposalsPre }))

let indexSpecifier = '../../lib/index.js'
if (process.env.P1_WIRING_INDEX_MODULE) {
  const mutPath = path.resolve(process.env.P1_WIRING_INDEX_MODULE)
  // 把 D 盘临时副本里的相对 import 重写回 worktree/lib 的绝对 file: URL，保证依赖真实解析
  let src = fs.readFileSync(mutPath, 'utf8')
  const libDirUrl = new URL('../../lib/', import.meta.url).href
  src = src.replace(/(\bfrom\s+|\bimport\()(['"])(\.\.?\/[^'"]+)\2/g, (_, kw, q, rel) => kw + q + new URL(rel, libDirUrl).href + q)
  const rewritten = path.join(path.dirname(mutPath), 'index-rewritten-' + path.basename(mutPath))
  fs.writeFileSync(rewritten, src, 'utf8')
  indexSpecifier = pathToFileURL(rewritten).href
}
const prodMod = await import(indexSpecifier)
assert.equal(typeof prodMod.apply, 'function', '必须真 import 到生产 apply')

let pass = 0, fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' -> ' + String((e && e.stack) || (e && e.message) || e))
  }
}
const sha256OfFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const readIfExists = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null)

// ── 真 apply：注册真实工具表与路由表 ──
const registeredTools = []
const routes = []
const disposers = []
const handlers = new Map()
const ctx = {
  get: () => undefined,
  on(name, fn) { handlers.set(name, fn); return () => handlers.delete(name) },
  effect(fn) { disposers.push(fn); return () => {} },
  systemPrompt: { section: () => () => {}, context: () => () => {} },
  tools: { register(tool) { registeredTools.push(tool); return () => {} }, get: (name) => registeredTools.find(t => t.name === name) },
  webServer: { register(route) { routes.push(route); return () => {} } },
}
prodMod.apply(ctx, {})
const engine = globalThis.__damTestEngineInstance
assert.ok(engine, 'apply 后拿到真实 MemoryEngine 实例')
engine.configLoaded = true
engine.config.autoConsolidate = true
engine.config.autoConsolidateCooldownMinutes = 1
engine.config.autoConsolidateMinChars = 80
engine.config.externalSources = {}
engine.config.teamEnabled = false

const userDir = engine.userDirOf()
assert.ok(path.resolve(userDir).startsWith(path.resolve(runRoot)), 'userDir 必须落在本测试 D 盘隔离目录内：' + userDir)
fs.mkdirSync(userDir, { recursive: true })
const userFile = path.join(userDir, 'MEMORY.md')
const legacyPendingFile = path.join(userDir, 'PENDING-USER-MEMORY.md')
const queuePath = path.join(userDir, 'proposals', 'pending-proposals.json')

const RULE_BASE = '初始基线规则：保留原有内容不得被清空或覆盖。'
const RULE_1 = '迁移候选规则第一条：所有跨项目写入必须经过显式审批。'
const RULE_2 = '迁移候选规则第二条：禁止自动脚本修改用户的系统环境变量。'
const RULE_3 = '迁移候选规则第三条：任何外部命令执行前必须检查参数边界。'
const LEGACY_MD = [
  '# 历史遗留 PENDING 死信箱',
  '<!-- 来自工作区: test-legacy-workspace -->',
  '## 2026-12-20（自动沉淀候选 · 待人工确认）',
  '- ' + RULE_1,
  '- [待确认] ' + RULE_2,
  '- 2026-12-21 ' + RULE_3,
  '',
].join('\n')
fs.writeFileSync(userFile, '# 用户级记忆\n\n- ' + RULE_BASE + '\n', 'utf8')
fs.writeFileSync(legacyPendingFile, LEGACY_MD, 'utf8')

const legacyBeforeSha = sha256OfFile(legacyPendingFile)
const legacyBeforeMtime = fs.statSync(legacyPendingFile).mtimeMs
const userMemBeforeSha = sha256OfFile(userFile)

const agent = {
  id: 'agent-p1-consol-wire',
  ctx: { get: () => undefined },
  session: { id: 'sess-p1-consol-wire', header: { id: 'sess-p1-consol-wire', cwd: wsDir } },
}
const callRules = (args) => engine.withAgent(agent, () => memoryRules.execute(args, { agent }))
const memoryRules = registeredTools.find(t => t.name === 'memory_rules')
const queueRows = (status = 'pending') => listProposalsPre(queuePath, { status, limit: 200 })

let pid0 = '', pid1 = '', pid2 = ''

try {
  await test('① 旧 PENDING-USER-MEMORY.md 一次性只读导入提案队列，源文件与 MEMORY.md 零改动', async () => {
    assert.ok(memoryRules, 'memory_rules 工具已真实注册')
    const text = await callRules({ op: 'proposals' })
    for (const r of [RULE_1, RULE_2, RULE_3]) assert.ok(text.includes(r), 'proposals 返回包含规则正文：' + r)
    const matches = [...text.matchAll(/proposalId=(prop_[0-9a-f]{24})/g)].map(m => m[1])
    assert.equal(new Set(matches).size, 3, '返回文本含 3 个不同的真实 proposalId')
    const rows = queueRows('pending')
    assert.equal(rows.length, 3, '队列 pending 共 3 条')
    pid0 = rows.find(r => r.text === RULE_1)?.proposalId
    pid1 = rows.find(r => r.text === RULE_2)?.proposalId
    pid2 = rows.find(r => r.text === RULE_3)?.proposalId
    assert.ok(pid0 && pid1 && pid2, '3 条规则对应 3 个 proposalId 均可定位')
    assert.ok(text.includes(pid0) && text.includes(pid1) && text.includes(pid2), '返回文本含全部 proposalId')
    assert.equal(sha256OfFile(legacyPendingFile), legacyBeforeSha, '原 PENDING-USER-MEMORY.md sha256 完全不变')
    assert.equal(fs.statSync(legacyPendingFile).mtimeMs, legacyBeforeMtime, '原 PENDING-USER-MEMORY.md mtimeMs 完全不变')
    assert.equal(sha256OfFile(userFile), userMemBeforeSha, '用户 MEMORY.md 字节零变化（未提前写入）')
    assert.equal(engine.state.userText.includes(RULE_1) && engine.state.userText.length > 0 ? !engine.state.userText.includes(RULE_1) : true, true, '引擎用户记忆缓存也不含未批规则')
    // 实例方法与并发重复导入幂等验证
    const imp2 = await engine.ensureProposalQueueImportedPre({ userDir })
    assert.equal(imp2.created || 0, 0, '重复导入 created=0')
    assert.equal(queueRows('pending').length, 3, '重复导入不新增行')
    assert.equal(sha256OfFile(legacyPendingFile), legacyBeforeSha, '重复导入后源 PENDING 文件仍不变')
  })

  await test('② 批准提案真实写入 MEMORY.md、队列变 approved，重复批准幂等不重复写', async () => {
    const t1 = await callRules({ op: 'approve', proposalId: pid0 })
    assert.ok(t1.includes('已批准提案') && t1.includes(pid0), 'approve 成功确认文案：' + t1)
    const memAfter1 = fs.readFileSync(userFile, 'utf8')
    assert.ok(memAfter1.includes(RULE_1), 'MEMORY.md 真实新增被批准的规则 1')
    assert.ok(memAfter1.includes(RULE_BASE), 'MEMORY.md 保留原有规则')
    assert.ok(!memAfter1.includes(RULE_2) && !memAfter1.includes(RULE_3), 'MEMORY.md 不含未批准的其他规则')
    assert.equal(queueRows('approved').find(r => r.proposalId === pid0)?.status, 'approved', '队列中该提案状态为 approved')
    assert.ok(String(engine.withAgent(agent, () => engine.state.userText) || '').includes(RULE_1), '引擎会话 runtime 的 state.userText 缓存已同步刷新')
    // 幂等：再次 approve
    const beforeShaAgain = sha256OfFile(userFile)
    const t2 = await callRules({ op: 'approve', proposalId: pid0 })
    assert.ok(t2.includes('此前已批准生效') && t2.includes('幂等'), '重复批准返回幂等提示：' + t2)
    assert.equal(sha256OfFile(userFile), beforeShaAgain, '重复批准后 MEMORY.md 字节不变')
    const rule1Count = fs.readFileSync(userFile, 'utf8').split(RULE_1).length - 1
    assert.equal(rule1Count, 1, 'MEMORY.md 中该规则只出现 1 次')
    // 缺 proposalId 友好提示
    const missing = await callRules({ op: 'approve' })
    assert.ok(missing.includes('proposalId'), '缺 proposalId 返回友好中文提示')
  })

  await test('③ 拒绝提案后状态 rejected、MEMORY.md 不含它，对已拒绝提案 approve 被拒且不写盘', async () => {
    const memShaBefore = sha256OfFile(userFile)
    const tj = await callRules({ op: 'reject', proposalId: pid1, reason: '不需要' })
    assert.ok(tj.includes('已拒绝提案') && tj.includes('rejected'), 'reject 确认文案：' + tj)
    assert.equal(queueRows('rejected').find(r => r.proposalId === pid1)?.status, 'rejected', '队列状态为 rejected')
    assert.equal(sha256OfFile(userFile), memShaBefore, 'reject 绝不写 MEMORY.md')
    const ta = await callRules({ op: 'approve', proposalId: pid1 })
    assert.ok(ta.includes('已被拒绝'), '对已拒绝提案 approve 返回拒绝原因：' + ta)
    assert.ok(!fs.readFileSync(userFile, 'utf8').includes(RULE_2), 'MEMORY.md 仍不含被拒绝的规则')
    assert.equal(sha256OfFile(userFile), memShaBefore, '被拒绝提案 approve 失败后 MEMORY.md 字节仍不变')
    // target 过滤：剩余待批里只有 pid2
    const listFiltered = await callRules({ op: 'proposals', target: 'user_rule' })
    assert.ok(listFiltered.includes(pid2) && !listFiltered.includes('proposalId=' + pid1), 'proposals 列表不再包含已拒绝提案')
  })

  await test('④ consolidateMemory 真读事件检查点增量材料、项目笔记直写、[USER] 落提案审批队列', async () => {
    const p = await engine.withAgent(agent, () => engine.resolvePaths(agent))
    assert.ok(p.userDir === userDir, 'engine 解析 userDir 与测试 userDir 一致')
    fs.mkdirSync(p.handoffDir, { recursive: true })
    fs.mkdirSync(p.projectDir, { recursive: true })
    const nowMs = Date.now()
    const storePath = path.join(p.handoffDir, 'event-store.json')
    const ev = await eventStorePre.create(storePath, {
      name: 'P1接线验收事件',
      summary: 'S-' + nowMs,
      sections: { goal: '验证事件增量巩固', doing: '进行中', deadend: '弯路根因DEAD456：把压缩摘要当事件全文导致关键决策丢失', next: '验证提案队列' },
    })
    await eventStorePre.append(storePath, ev.id, {
      checkpoint: { kind: 'progress', text: '事件库真实检查点正文XYZ987：完成了提案队列与巩固管线对接并通过验证。', at: nowMs, idemKey: 'wire-cp-' + nowMs },
    })
    // 未认领随记
    const { addInboxRecordPre } = await import('../../lib/memory-inbox.js')
    await addInboxRecordPre(path.join(p.projectDir, 'inbox', 'inbox-records.json'), { text: '未认领随记正文INBOX789：用户提到希望保留手动审批开关。', kind: 'log', origin: 'test-wire' })
    // 一份旧日志确保五源 prompt 非空
    fs.writeFileSync(path.join(p.projectDir, engine.memToday() + '.md'), '# 今日日志\n- 旧日报摘要行（不应成为唯一来源）\n', 'utf8')

    const NOTE_PT = '项目约定测试项XYZ长期架构约定（足够长度通过过滤）'
    const USER_PT = '建议新增测试用户规则ABC：跨项目硬规则候选内容（足够长度通过过滤）'
    engine._subagents = { start: async () => { throw new Error('should use runSubagentOutcomePre mock') } }
    let capturedPrompt = ''
    let capturedLabel = ''
    const origRun = engine.runSubagentOutcomePre
    engine.runSubagentOutcomePre = async (prompt, label) => {
      capturedPrompt = prompt
      capturedLabel = label
      return {
        kind: 'ok',
        text: '[TOPIC]\n巩固接线测试\n[LOG]\n(无)\n[NOTE]\n- ' + NOTE_PT + '\n[USER]\n- ' + USER_PT + '\n',
      }
    }
    const memShaBefore = sha256OfFile(userFile)
    const pendingShaBefore = sha256OfFile(legacyPendingFile)
    let retMsg = ''
    try {
      retMsg = await engine.withAgent(agent, () => engine.consolidateMemory(agent, 7))
    } finally {
      engine.runSubagentOutcomePre = origRun
    }
    assert.ok(capturedPrompt.includes('事件库真实检查点正文XYZ987'), 'capturedPrompt 含真实检查点正文（不再只读旧日志 summary）')
    assert.ok(capturedPrompt.includes('弯路根因DEAD456'), 'capturedPrompt 含 sections.deadend 失败弯路正文')
    assert.ok(capturedPrompt.includes('未认领随记正文INBOX789'), 'capturedPrompt 含未认领 Inbox 随记正文')
    assert.equal(capturedLabel, 'auto-memory-consolidate-logs', '子代理 label 保持兼容不变')
    const notesNow = readIfExists(p.notesPath) || ''
    assert.ok(notesNow.includes(NOTE_PT), '项目笔记真实写入项目约定要点：' + notesNow)
    assert.equal(sha256OfFile(userFile), memShaBefore, '用户 MEMORY.md 未被直接写入 [USER] 候选（字节完全不变）')
    assert.equal(sha256OfFile(legacyPendingFile), pendingShaBefore, '旧 PENDING-USER-MEMORY.md 未被写入')
    const prop = queueRows('pending').find(r => r.text === USER_PT)
    assert.ok(prop, '用户规则候选出现在 proposal-queue pending 列表里')
    assert.ok(retMsg.includes('待审批用户规则提案') && retMsg.includes(String(prop.proposalId).slice(0, 12)), '回执含提案 ID 摘要：' + retMsg)
    assert.ok(retMsg.includes("memory_rules(op='proposals')") && retMsg.includes("op='approve'") && retMsg.includes("op='reject'"), '回执含操作指引：' + retMsg)
    assert.ok(/本次参考事件检查点 \d+ 条、失败弯路 \d+ 条、未认领随记 \d+ 条（来自事件库而非旧日志摘要）/.test(retMsg), '回执含真实材料统计：' + retMsg)
    const listed = await callRules({ op: 'proposals' })
    assert.ok(listed.includes(USER_PT) && listed.includes(String(prop.proposalId)), 'op=proposals 能查到该新提案')
  })

  await test('⑤ consolidateTurn 非 legacy 提交提案队列、显式 legacy 仍写 PENDING-USER-MEMORY.md', async () => {
    const mkTurnAgent = (sid, userBody, asstBody) => ({
      id: 'ag-' + sid,
      ctx: { get: () => undefined },
      session: {
        id: sid,
        header: { id: sid, cwd: wsDir },
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: userBody }] } },
          { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: asstBody }] } } },
          { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
        ],
      },
    })
    const longU = '请把本轮关于跨项目规则审批的设计决定记录下来，并且注意不要直接写入用户的全局规则文件，必须先经过人工确认再落盘生效。'.repeat(2)
    const longA = '已按要求完成方案设计：所有用户级候选规则进入提案队列，人类批准后才调用规则写盘口生效。'.repeat(2)
    const origRun = engine.runSubagentOutcomePre
    try {
      // 非 legacy 默认
      engine.config.autoConsolidateWriteMode = 'bound_event'
      const RULE_TURN_NEW = '自动沉淀非legacy规则候选：所有跨会话通用约束一律先进提案队列审批后生效'
      engine.runSubagentOutcomePre = async () => ({ kind: 'ok', text: '[TOPIC]\n审批闭环测试\n[USER]\n- ' + RULE_TURN_NEW + '\n' })
      const ag1 = mkTurnAgent('sess-turn-nonlegacy', longU, longA)
      const memSha = sha256OfFile(userFile)
      const pendSha = sha256OfFile(legacyPendingFile)
      await engine.withAgent(ag1, () => engine.consolidateTurn(1, ag1))
      assert.equal(sha256OfFile(userFile), memSha, 'consolidateTurn 未直写用户 MEMORY.md')
      assert.equal(sha256OfFile(legacyPendingFile), pendSha, 'consolidateTurn 非 legacy 未写旧 PENDING 文件')
      assert.ok(queueRows('pending').some(r => r.text === RULE_TURN_NEW), 'consolidateTurn 非 legacy 候选已进入提案队列')

      // 显式 legacy
      engine.config.autoConsolidateWriteMode = 'legacy'
      const RULE_TURN_LEGACY = '自动沉淀显式legacy规则候选：显式回滚 legacy 模式时保留写旧 PENDING 文件行为'
      engine.runSubagentOutcomePre = async () => ({ kind: 'ok', text: '[TOPIC]\nlegacy回滚测试\n[USER]\n- ' + RULE_TURN_LEGACY + '\n' })
      const ag2 = mkTurnAgent('sess-turn-legacy', longU, longA)
      await engine.withAgent(ag2, () => engine.consolidateTurn(1, ag2))
      const legacyTextNow = fs.readFileSync(legacyPendingFile, 'utf8')
      assert.ok(legacyTextNow.includes(RULE_TURN_LEGACY), '显式 legacy 模式确实追加到 PENDING-USER-MEMORY.md')
      assert.ok(!queueRows('pending').some(r => r.text === RULE_TURN_LEGACY), '显式 legacy 候选不重复进提案队列')
      assert.equal(sha256OfFile(userFile), memSha, '显式 legacy 也不直写用户 MEMORY.md')
    } finally {
      engine.runSubagentOutcomePre = origRun
      engine.config.autoConsolidateWriteMode = 'bound_event'
    }
  })

  await test('⑤b project_note approve 写入提案来源项目而非当前会话项目；来源未知拒绝写入', async () => {
    const { submitProposalPre } = await import('../../lib/proposal-queue.js')
    const PN_TEXT = '经审批写入项目笔记的长期约定：所有巩固候选统一走事件增量材料与提案闭环。'
    const sourceWs = path.join(runRoot, 'source-project-A')
    fs.mkdirSync(sourceWs, { recursive: true })
    const sourceNotes = path.join(engine.projectDirOf(sourceWs), 'MEMORY.md')
    fs.mkdirSync(path.dirname(sourceNotes), { recursive: true })
    fs.writeFileSync(sourceNotes, '# Source A\n', 'utf8')
    const current = await engine.withAgent(agent, () => engine.resolvePaths(agent))
    const currentBefore = readIfExists(current.notesPath) || ''
    const userBefore = sha256OfFile(userFile)
    const sub = await submitProposalPre({ queuePath, target: 'project_note', text: PN_TEXT, reason: '项目笔记提案验证', originCwd: sourceWs, originNotesPath: sourceNotes, originLabel: 'source-project-A' })
    assert.equal(sub.ok, true)
    const ra = await callRules({ op: 'approve', proposalId: sub.proposalId })
    assert.ok(ra.includes('已批准提案'), 'project_note approve 回执正确：' + ra)
    assert.match(readIfExists(sourceNotes) || '', new RegExp(PN_TEXT))
    assert.equal(readIfExists(current.notesPath) || '', currentBefore, '当前会话项目 B 保持不变')
    assert.equal(sha256OfFile(userFile), userBefore, 'project_note 批准绝不触碰用户规则 MEMORY.md')
    const unknownText = '来源不明的 project_note 必须拒绝且不写当前项目。'
    const unknown = await submitProposalPre({ queuePath, target: 'project_note', text: unknownText, reason: 'unknown origin test' })
    const unknownReceipt = await callRules({ op: 'approve', proposalId: unknown.proposalId })
    assert.ok(unknownReceipt.includes('origin-workspace-unknown'), '来源不明必须返回 origin-workspace-unknown：' + unknownReceipt)
    assert.equal(readIfExists(current.notesPath) || '', currentBefore)
    assert.equal(sha256OfFile(userFile), userBefore)
  })

  await test('⑤c 目标写入失败时提案保持 pending（不假成功），且原 MEMORY.md 不被破坏', async () => {
    // 伪造超过 2000 字上限（绕过 submit 长度限制直接用底层超长但 <4000 的文本，approve 时按 2000 字上限拒绝）
    const { submitProposalPre } = await import('../../lib/proposal-queue.js')
    const LONG_TEXT = '超长规则应当拒绝截断写入：' + '甲'.repeat(2100)
    const sub = await submitProposalPre({ queuePath, target: 'user_rule', text: LONG_TEXT })
    assert.equal(sub.ok, true)
    const userShaBefore = sha256OfFile(userFile)
    const ra = await callRules({ op: 'approve', proposalId: sub.proposalId })
    assert.ok(ra.includes('仍保持待审批') && ra.includes('写入门拒绝'), 'stutter 触发写入门拒绝且提案保持 pending（带具体原因）：' + ra)
    // 再验证非复读正常文本超过 2000 字上限时同样拒绝且保持 pending
    const LONG_OK = Array.from({ length: 220 }, (_, i) => '第' + i + '款跨项目工程边界约束条款内容').join('；')
    const sub2 = await submitProposalPre({ queuePath, target: 'user_rule', text: LONG_OK })
    assert.equal(sub2.ok, true)
    const ra2 = await callRules({ op: 'approve', proposalId: sub2.proposalId })
    assert.ok(ra2.includes('仍保持待审批') && ra2.includes('2000 字上限'), '超 2000 字正常文本拒绝且不截断（带具体原因）：' + ra2)
    assert.equal(queueRows('pending').find(r => r.proposalId === sub2.proposalId)?.status, 'pending', '超长提案仍为 pending')
    await callRules({ op: 'reject', proposalId: sub2.proposalId, reason: '测试清理超长提案2' })
    assert.equal(queueRows('pending').find(r => r.proposalId === sub.proposalId)?.status, 'pending', '队列仍为 pending')
    assert.equal(sha256OfFile(userFile), userShaBefore, 'MEMORY.md 字节不变（未截断写入）')
    // 清理此失败测试提案避免干扰其他断言（不影响本测试）
    await callRules({ op: 'reject', proposalId: sub.proposalId, reason: '测试清理超长提案' })
  })

  await test('⑥ 工具契约与路由守恒 + DEFAULT_CONFIG 5 键可经 POST /config 写入', async () => {
    assert.equal(registeredTools.length, 22, '全仓工具数保持 22，绝不新增工具')
    assert.equal(routes.length, 89, '全仓 HTTP 路由数保持 89')
    assert.ok(memoryRules.description.includes('proposals') && memoryRules.description.includes('approve') && memoryRules.description.includes('reject'), 'memory_rules 描述包含 proposals/approve/reject')
    assert.deepEqual(memoryRules.parameters.properties.op.enum, ['list', 'add', 'update', 'remove', 'proposals', 'approve', 'reject'])
    assert.equal(memoryRules.parameters.properties.proposalId.required, undefined)
    assert.equal(memoryRules.parameters.required.includes('proposalId'), false, 'proposalId 不设全局 required')
    assert.equal(memoryRules.parameters.properties.target.enum.length, 3)

    // POST /config 白名单放行 5 个召回/生命周期配置键
    const cfgRoute = routes.find(r => r.path === prodMod.API.config)
    assert.ok(cfgRoute, '找到 API.config 路由')
    const patchBody = { lifecycleMode: 'apply', eventFoldEnabled: true, coldRecallMode: 'strict', recallFreshnessShadowEnabled: true, recallSecondCheckpointWeight: 0.35 }
    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3080' }, method: 'POST', url: '/api/dsh-auto-memory/config' }
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(patchBody)) }
    let status = 0, payload = null
    const res = { writeHead(s) { status = s }, end(b) { try { payload = JSON.parse(b) } catch (_) { payload = b } } }
    await cfgRoute.handler(req, res)
    assert.equal(status, 200, 'POST /config 接受 5 个新配置键，返回 200：' + JSON.stringify(payload))
    assert.equal(payload.config.lifecycleMode, 'apply')
    assert.equal(payload.config.eventFoldEnabled, true)
    assert.equal(payload.config.coldRecallMode, 'strict')
    assert.equal(payload.config.recallFreshnessShadowEnabled, true)
    assert.equal(payload.config.recallSecondCheckpointWeight, 0.35)
  })
} finally {
  for (const d of disposers.reverse()) { try { const fn = typeof d === 'function' ? d : null; if (fn) fn() } catch (_) {} }
  try { await engine.flushPendingWritesPre?.() } catch (_) {}
}

console.log('')
console.log('smoke-test-p1-consol-approval-wiring: PASS=' + pass + ' FAIL=' + fail)
process.exit(fail > 0 ? 1 : 0)
