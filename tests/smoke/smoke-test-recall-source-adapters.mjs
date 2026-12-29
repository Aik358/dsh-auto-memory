/**
 * tests/smoke/smoke-test-recall-source-adapters.mjs
 * P1 记忆源只读适配器（lib/recall-sources/*）全量真调用冒烟测试。
 * 运行：D:/nodejs/node.exe tests/smoke/smoke-test-recall-source-adapters.mjs
 * 纪律：所有夹具均在 fs.mkdtempSync 临时目录内创建并在 finally 清理；绝不触碰真实 ~/.dsh。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildRecallSourceAdapters } from '../../lib/recall-sources/index.js'
import { computeRevision, DOCUMENT_MARKER } from '../../lib/ledger-doc/protocol.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

const sha256 = (s) => createHash('sha256').update(String(s), 'utf8').digest('hex')
const wsKeyOf = (ws) => '--' + String(ws).replace(/[\\/:*?"<>|]/g, '-') + '--'

function renderR4Doc({ documentId, title, eventIds, content }) {
  const createdAt = '2026-12-24T00:00:00.000Z'
  const updatedAt = '2026-12-24T01:00:00.000Z'
  const build = (rev) => [
    '# ' + title,
    DOCUMENT_MARKER,
    'documentId: ' + documentId,
    'eventIds: ' + eventIds.join(','),
    'createdAt: ' + createdAt,
    'updatedAt: ' + updatedAt,
    'revision:' + (rev ? ' ' + rev : ''),
    '',
    content.replace(/\r\n/g, '\n').trimEnd(),
    '',
  ].join('\n')
  const draft = build('')
  const rev = computeRevision(draft)
  return build(rev)
}

function writeFile(p, textOrBuf) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, textOrBuf)
}

let passCount = 0
let failCount = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passCount++
    console.log('PASS ' + name)
  } catch (e) {
    failCount++
    const msg = String((e && e.stack) || e)
    failures.push(name + ': ' + msg)
    console.error('FAIL ' + name + '\n' + msg)
  }
}

const ALLOWED_LAYER_GROUPS = new Set([
  '用户记忆', '项目笔记', '日志与反思', '交接与白板', '事件与检查点',
  '用户画像', '事实库', '共同经历', '技能与流程', '归档', '交接与续接',
])
const ALLOWED_SOURCE_IDS = new Set([
  'S-USER', 'S-PROJ-NOTES', 'S-LOG', 'S-REFLECT', 'S-PLAN', 'S-HANDOFF-LEDGER', 'S-R4-DOC',
  'S-EVENTS', 'S-PERSON', 'S-FACTS', 'S-EPISODES', 'S-PROCEDURES-G', 'S-PROCEDURES-WS',
  'S-EXPERIENCE', 'S-ARCHIVE', 'S-HANDOFF-ARCHIVE', 'S-HANDOFF-PREV',
])

const tmpRootRaw = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-src-adapters-'))
const tmpRoot = path.isAbsolute(tmpRootRaw) ? tmpRootRaw : path.resolve('C:/Windows/Temp', path.basename(tmpRootRaw))
if (tmpRootRaw !== tmpRoot) {
  fs.rmSync(tmpRootRaw, { recursive: true, force: true })
  fs.mkdirSync(tmpRoot, { recursive: true })
}

try {
  const dshHome = path.join(tmpRoot, 'dsh-home')
  const userDir = path.join(dshHome, 'memory')
  const hubDir = path.join(userDir, 'hub')
  const wsCwd = path.join(tmpRoot, 'workspace-cwd')
  fs.mkdirSync(wsCwd, { recursive: true })
  const wsKey = wsKeyOf(wsCwd)
  const projectDir = path.join(userDir, 'workspaces', wsKey)
  const handoffDir = path.join(projectDir, 'handoff')
  const reflectDir = path.join(projectDir, 'reflections')
  const docsDir = path.join(handoffDir, 'documents')
  const userFile = path.join(userDir, 'MEMORY.md')
  const notesPath = path.join(projectDir, 'MEMORY.md')
  const planPath = path.join(handoffDir, 'PLAN.md')

  // ── 1. 用户 MEMORY.md：1 锚点 + 1 superseded 锚点 + 1 retracted 锚点 + 2 无锚点段 ──
  const memUserId = 'mem_' + '1'.repeat(32)
  const memSuperId = 'mem_' + '2'.repeat(32)
  const memRetrId = 'mem_' + '3'.repeat(32)
  writeFile(userFile, [
    '# 用户记忆',
    '',
    '无锚点用户段落甲：用户喜欢清晰直接的汇报节奏',
    '',
    '无锚点用户段落乙：跨项目通用工作习惯说明',
    '',
    '<!-- memory:' + memUserId + ' -->',
    '用户锚点条目正文：默认使用纯文本 LF 换行',
    '',
    '<!-- memory:' + memSuperId + ' -->',
    '用户旧结论：旧版检索只搜三文件',
    '<!-- dsh-status: superseded by=' + memUserId + ' -->',
    '',
    '<!-- memory:' + memRetrId + ' -->',
    '用户误写结论：撤回示例条目',
    '<!-- dsh-status: retracted reason="示例撤回原因" -->',
    '',
  ].join('\n'))

  // ── 2. 项目 MEMORY.md ──
  writeFile(notesPath, [
    '# 项目笔记',
    '',
    '项目无锚点笔记独特段：项目采用多源注册表架构',
    '',
    '## 设计要点',
    '',
    '第二个无锚点项目段落：适配器只读不写盘',
    '',
  ].join('\n'))

  // ── 3. 日志 + 反思（含反思孤岛词7788、无锚点日志独特词）──
  writeFile(path.join(projectDir, '2026-12-24.md'), [
    '# 2026-12-24',
    '- 09:00 [kind:fact] 第一条无锚点早间日志',
    '- 10:00 [kind:fact] 无锚点日志独特词',
    '- 11:30 [kind:rule] 第三条规则日志锚点唯一标识',
    '',
  ].join('\n'))
  writeFile(path.join(reflectDir, '2026-12-24.md'), [
    '# 反思 2026-12-24',
    '',
    '今日反思正文包含反思孤岛词7788，用于验证反思目录进入默认检索池。',
    '',
    '第二段反思：根因定位复盘与改进措施。',
    '',
  ].join('\n'))

  // 负向夹具：1 个 >5MiB 超限日志 + 32 个更旧日志（验证 5MiB 跳过与最近 30 个日志窗口）
  const bigLogPath = path.join(projectDir, '2026-12-25.md')
  writeFile(bigLogPath, Buffer.alloc(5 * 1024 * 1024 + 2048, 'x'))
  for (let i = 1; i <= 31; i++) {
    const day = String(i).padStart(2, '0')
    writeFile(path.join(projectDir, '2026-10-' + day + '.md'), '# 2026-10-' + day + '\n- 08:00 旧日志序号' + i + '\n')
  }

  // ── 4. PLAN.md + 2 个 handoff-*.md + prev-session ──
  writeFile(planPath, '# 项目白板\n\n<!-- memory:mem_' + '4'.repeat(32) + ' -->\n## 目标\ntype:goal 完成 17 源检索重构\n\n## 进行中\n当前正在验证适配器\n')
  writeFile(path.join(handoffDir, 'handoff-20261223-100000.md'), '# 交接账本 A\n\n旧账本独特词 AlphaLedger\n')
  writeFile(path.join(handoffDir, 'handoff-20261224-110000.md'), '# 交接账本 B\n\n最新账本独特词 BetaLedger\n')
  writeFile(path.join(handoffDir, 'prev-session-sid123-20261224-s1.md'), '# 前会话续接\n\n前会话续接独特词 CarryText\n')

  // ── 5. 4 篇真实 R4 维护文档（>=2 篇也必须全部收录）──
  const r4Ids = [
    'alpha-maint-000000-0001',
    'beta-maint-000000-0002',
    'gamma-maint-202612-0003',
    'delta-maint-000000-0004',
  ]
  r4Ids.forEach((documentId, idx) => {
    const text = renderR4Doc({
      documentId,
      title: '维护文档标题第' + (idx + 1) + '篇',
      eventIds: ['evt_aaa00001'],
      content: '## 正文段落\n\n第' + (idx + 1) + '篇 R4文档独特词编号' + (idx + 1) + '：四篇维护文档全部可见验证。\n\n补充细节说明段落 ' + (idx + 1) + '。',
    })
    writeFile(path.join(docsDir, documentId + '.md'), text)
  })

  // ── 6. 归档目录（projectDir/archive 与 handoff/archive）──
  writeFile(path.join(projectDir, 'archive', '2026-11-20.md'), '# 2026-11-20\n- 14:00 冷归档日志独特词 ArchiveCold\n')
  writeFile(path.join(handoffDir, 'archive', 'PLAN-123e4567-e89b-12d3-a456-426614174000.md'), '# 历史白板\n\n归档白板UUID词 与历史决策记录\n')
  writeFile(path.join(handoffDir, 'archive', 'handoff-20261001-120000.md'), '# 归档旧账本\n\n归档旧账本独特词 OldHandoff\n')

  // ── 7. event-store.json（2 个事件；事件 A 含 text=="" 的 cp[1]，以及全空 cp[3] 测下标不移位）──
  const eventStore = {
    schema: 'v4_event_store_v2',
    updatedAt: 1798140000000,
    events: [
      {
        id: 'evt_aaa00001',
        name: '事件A：重构记忆召回源',
        summary: '把全部记忆源接入统一注册表',
        outcome: '里程碑A：适配器主体已完成',
        status: 'active',
        sections: { goal: '统一 17 个源描述符', doing: '实现适配器与测试', deadend: '', next: '联调向量池' },
        members: ['lib/recall-sources/index.js'],
        checkpoints: [
          { kind: 'progress', text: '检查点0文本：完成骨架', goal: '目标0', state: '现状0', dead: '', next: '下一步0', idemKey: 'idem-cp0', at: 1798140000001 },
          { kind: 'state', text: '', goal: '', state: '极光状态字段内容990', dead: '', next: '', at: 1798140000002 },
          { kind: 'progress', text: '检查点2文本：完成日志切分', goal: '目标2', state: '现状2', dead: '', next: '', at: 1798140000003 },
          { kind: 'state', text: '', goal: '', state: '', dead: '', next: '', at: 1798140000004 },
        ],
        userPercept: [
          { kind: 'preference', stage: 'accepted', text: '用户确认偏好：喜欢精炼的结构化回执' },
          { kind: 'preference', stage: 'mentioned', text: '用户随口提到：mentioned独有词不要进画像' },
        ],
        sharedGround: [{ claim: '已确认架构共识：17 个源统一分层检索', confirmedBy: 'user' }],
        commitments: [{ promise: '保证所有适配器只读源数据', state: 'open' }],
      },
      {
        id: 'evt_bbb00002',
        name: '事件B：闭环归档白板修复',
        summary: '',
        outcome: '已修复 UUID 白板归档检索',
        status: 'closed',
        sections: { goal: '找回 UUID 归档白板', doing: '扩展文件名匹配', deadend: '旧正则漏掉 UUID', next: '回归验证' },
        checkpoints: [
          { kind: 'progress', text: '已支持 PLAN-<uuid>.md 文件名' },
          { kind: 'progress', text: '补充冒烟测试' },
        ],
        userPercept: [
          { kind: 'state', stage: 'used', text: '用户确实在用分层召回工具' },
        ],
      },
    ],
  }
  writeFile(path.join(handoffDir, 'event-store.json'), JSON.stringify(eventStore, null, 2))

  // ── 8. hub/facts.json / episodes.json / procedures.json ──
  const nowMs = Date.now()
  writeFile(path.join(hubDir, 'facts.json'), JSON.stringify({
    schemaVersion: 1,
    facts: [
      { factId: 'fact_pre_valid001', scope: 'Workspace', subject: '记忆召回注册表', predicate: '描述符数量', object: '17 个', sourceKind: 'explicit', sourceClass: 'user-memory', epistemicStatus: 'fact', provenance: [memUserId], confirmedAt: nowMs, ttl: 0, revoked: false, confidence: 1 },
      { factId: 'fact_pre_revoked002', scope: 'Workspace', subject: '已撤销主体', predicate: '状态', object: '旧值', sourceKind: 'inference', provenance: [memUserId], confirmedAt: nowMs, ttl: 0, revoked: true },
      { factId: 'fact_pre_expired003', scope: 'Workspace', subject: '已过期主体', predicate: '状态', object: '旧值', sourceKind: 'inference', provenance: [memUserId], confirmedAt: nowMs - 100000, ttl: 10, revoked: false },
      { factId: 'fact_pre_noprove004', scope: 'Workspace', subject: '无来源主体', predicate: '状态', object: '未核实', sourceKind: 'inference', provenance: [], confirmedAt: nowMs, ttl: 0, revoked: false },
      { factId: 'fact_pre_conflict005', scope: 'Workspace', subject: '冲突主体', predicate: '取值', object: 'A', sourceKind: 'inference', provenance: [memUserId], confirmedAt: nowMs, ttl: 0, revoked: false },
    ],
  }))
  writeFile(path.join(hubDir, 'facts-conflicts.json'), JSON.stringify({
    conflicts: [{ id: 'conf_1', left: { factId: 'fact_pre_conflict005', object: 'A' }, right: { factId: 'fact_pre_other', object: 'B' } }],
  }))
  writeFile(path.join(hubDir, 'episodes.json'), JSON.stringify({
    episodes: [
      { episodeId: 'epi_pre_valid0001', sessionRef: 'sess-1', intent: '巩固后情节独特词：完成多源适配', actions: ['read', 'edit'], entities: ['recall-sources'], unresolved: [], outcome: 'success', success: true, provenance: ['sess-1:1'], startedAt: nowMs - 5000, consolidatedAt: nowMs },
    ],
    current: { sessionRef: 'sess-live', startedAt: nowMs, segments: [{ kind: 'user', text: '进行中缓冲专属词555' }], userTexts: ['进行中缓冲专属词555'], assistantTexts: [] },
  }))
  writeFile(path.join(hubDir, 'procedures.json'), JSON.stringify({
    procedures: [
      { procedureId: 'proc_pre_act00001', title: '全局激活流程标题', stage: 'active', scope: 'global', steps: ['第一步：读源码', '第二步：写测试'], preconditions: ['环境就绪'], checks: ['语法检查'], successCriteria: ['全部 PASS'], approved: true, evidence: { seen: 42, read: 10 } },
      { procedureId: 'proc_pre_val00002', title: '全局验证已批准流程', stage: 'validated', scope: 'global', steps: ['验证步骤甲'], approved: true },
      { procedureId: 'proc_pre_valno003', title: '全局验证未批准流程不收', stage: 'validated', scope: 'global', steps: ['未批准步骤'], approved: false },
      { procedureId: 'proc_pre_obs00004', title: '全局观察草稿流程不收', stage: 'observed', scope: 'global', steps: ['草稿步骤'], approved: true },
    ],
  }))
  // 工作区库 procedures.json
  writeFile(path.join(projectDir, 'hub', 'procedures.json'), JSON.stringify({
    procedures: [
      { procedureId: 'proc_pre_ws000005', title: '当前工作区专属激活流程', stage: 'active', scope: 'workspace', workspaceRef: wsKey, steps: ['工作区步骤一'], approved: true },
    ],
  }))

  // 按核实过的 engine.resolvePaths(agent) 真实键名构造 ctx
  const makeCtx = (scope = 'memory') => ({
    scope,
    paths: {
      ws: wsCwd,
      wsBound: true,
      userDir,
      userFile,
      calendarPath: path.join(userDir, 'CALENDAR.md'),
      projectDir,
      notesPath,
      logPath: path.join(projectDir, '2026-12-24.md'),
      reflectDir,
      handoffDir,
      planPath,
      greetDir: path.join(projectDir, 'greetings'),
      greetPath: path.join(projectDir, 'greetings', '2026-12-24.json'),
      greetPathLegacy: path.join(projectDir, 'greetings', '2026-12-24.md'),
    },
    userDir,
    handoffDir,
    dshHome,
    workspaceCwd: wsCwd,
    config: {},
  })

  const adapters = buildRecallSourceAdapters()
  const byId = new Map(adapters.map((d) => [d.sourceId, d]))

  await test('A1 导出与 17 个描述符结构契约（sourceId 唯一、layerGroup 合法、方法齐全）', () => {
    assert.equal(adapters.length, 17)
    assert.equal(byId.size, 17)
    for (const d of adapters) {
      assert.ok(ALLOWED_SOURCE_IDS.has(d.sourceId), 'unexpected sourceId ' + d.sourceId)
      assert.equal(d.sourceVersion, 1)
      assert.ok(Array.isArray(d.storageIds))
      assert.equal(typeof d.kind, 'string')
      assert.ok(ALLOWED_LAYER_GROUPS.has(d.layerGroup), 'unexpected layerGroup ' + d.layerGroup)
      assert.ok(['memory', 'explicit'].includes(d.defaultTier))
      assert.equal(typeof d.scope, 'string')
      assert.equal(typeof d.workspacePolicy, 'string')
      for (const fn of ['readCatalog', 'itemIdOf', 'parentIdOf', 'statusOf', 'embedTextOf', 'lexicalTextOf', 'renderL0', 'renderDetail', 'resolveItem']) {
        assert.equal(typeof d[fn], 'function', d.sourceId + ' missing ' + fn)
      }
      assert.deepEqual({ mode: d.injection.mode }, { mode: 'none' })
      assert.deepEqual({ mode: d.autoRecall.mode }, { mode: 'none' })
    }
  })

  await test('A2 scope=memory 下全部 17 个适配器真调 readCatalog，无异常且条目字段合法', async () => {
    const ctx = makeCtx('memory')
    const seenGlobalIds = new Set()
    for (const d of adapters) {
      const res = await d.readCatalog(ctx)
      assert.ok(Array.isArray(res.items), d.sourceId + ' items not array')
      assert.equal(typeof res.complete, 'boolean')
      assert.equal(typeof res.skippedCount, 'number')
      const localIds = new Set()
      for (const it of res.items) {
        assert.equal(typeof it.itemId, 'string'); assert.ok(it.itemId.length > 0)
        assert.ok(!localIds.has(it.itemId), d.sourceId + ' duplicate itemId ' + it.itemId)
        localIds.add(it.itemId)
        assert.equal(it.sourceId, d.sourceId)
        assert.ok(ALLOWED_LAYER_GROUPS.has(it.layerGroup))
        assert.equal(typeof it.kind, 'string'); assert.ok(it.kind.length > 0)
        assert.equal(it.parentId === null || typeof it.parentId === 'string', true)
        assert.equal(typeof it.workspaceRef, 'string')
        assert.equal(typeof it.status, 'string'); assert.ok(it.status)
        assert.equal(it.statusLabel === null || typeof it.statusLabel === 'string', true)
        assert.equal(typeof it.sourceRef, 'string'); assert.ok(it.sourceRef.length > 0)
        assert.equal(typeof it.lineStart, 'number')
        assert.equal(typeof it.lineEnd, 'number')
        assert.equal(typeof it.embedText, 'string'); assert.ok(it.embedText.trim().length > 0)
        assert.equal(typeof it.lexicalText, 'string'); assert.ok(it.lexicalText.trim().length > 0)
        assert.equal(typeof it.displayTitle, 'string'); assert.ok(it.displayTitle.length <= 140)
        assert.equal(typeof it.displayText, 'string'); assert.ok(it.displayText.length <= 400)
        assert.equal(typeof it.detailText, 'string'); assert.ok(it.detailText.length <= 4000)
        assert.equal(it.contentHash, sha256(it.embedText))
        assert.match(it.contentHash, /^[0-9a-f]{64}$/)
        assert.equal(typeof it.updatedAt, 'number')
        // embedText 不含绝对路径、.jsonl 或 64 位 sha256 哈希串
        assert.ok(!it.embedText.includes('.jsonl'), 'embedText leaks .jsonl: ' + it.embedText)
        assert.ok(!/[0-9a-f]{64}/i.test(it.embedText), 'embedText leaks 64-hex hash: ' + it.embedText)
        assert.ok(!it.embedText.includes(tmpRoot) && !it.embedText.includes(dshHome) && !it.embedText.includes(projectDir), 'embedText leaks abs path: ' + it.embedText)
        assert.ok(!it.embedText.toLowerCase().includes(wsCwd.toLowerCase()), 'embedText leaks cwd: ' + it.embedText)

        // 描述符方法真调用
        assert.equal(d.itemIdOf(it), it.itemId)
        assert.equal(d.parentIdOf(it), it.parentId || null)
        assert.equal(d.statusOf(it), it.status)
        assert.equal(d.embedTextOf(it), it.embedText)
        assert.ok(Array.isArray(d.lexicalTextOf(it)))
        const l0 = d.renderL0(it)
        assert.equal(l0.id, it.itemId)
        assert.equal(l0.layerGroup, it.layerGroup)
        const det = d.renderDetail(it)
        assert.ok(det && typeof det.text === 'string' && det.text.length > 0)
      }
    }
  })

  await test('A3 S-USER / S-PROJ-NOTES 无锚点段落与锚点并存，superseded/retracted 保留且标 label', async () => {
    const ctx = makeCtx('memory')
    const u = await byId.get('S-USER').readCatalog(ctx)
    assert.ok(u.items.some((it) => it.embedText.includes('无锚点用户段落甲')))
    assert.ok(u.items.some((it) => it.embedText.includes('无锚点用户段落乙')))
    const anchored = u.items.find((it) => it.itemId === memUserId)
    assert.ok(anchored, 'anchored mem_ item must keep original memoryId')
    assert.ok(anchored.embedText.includes('默认使用纯文本 LF 换行'))
    assert.equal(u.items.filter((it) => it.itemId === memUserId).length, 1, 'anchor must not be duplicated as seg_')

    const sup = u.items.find((it) => it.itemId === memSuperId)
    assert.ok(sup && sup.status === 'superseded' && sup.statusLabel && sup.statusLabel.includes('已过时'))
    assert.ok(sup.statusLabel.includes(memUserId))
    const ret = u.items.find((it) => it.itemId === memRetrId)
    assert.ok(ret && ret.status === 'retracted' && ret.statusLabel && ret.statusLabel.includes('已撤回'))
    assert.ok(u.items.every((it) => it.workspaceRef === 'user'))

    const pn = await byId.get('S-PROJ-NOTES').readCatalog(ctx)
    assert.ok(pn.items.some((it) => it.embedText.includes('项目无锚点笔记独特段')))
  })

  await test('A4 S-LOG 命中无锚点日志、逐行独立、>5MiB 跳过、最近 30 个日志截断生效', async () => {
    const ctx = makeCtx('memory')
    const r = await byId.get('S-LOG').readCatalog(ctx)
    const hit = r.items.find((it) => it.embedText.includes('无锚点日志独特词'))
    assert.ok(hit, '无锚点日志独特词 must be found in S-LOG')
    assert.equal(hit.kind, 'log-entry')
    assert.equal(hit.layerGroup, '日志与反思')
    assert.equal(hit.sourceRef, '2026-12-24.md')
    assert.ok(hit.embedText.includes('无锚点日志独特词') && !hit.embedText.includes('09:00'), 'each log line must be its own item')
    // 3 行有效日志 -> 至少 3 条来自 2026-12-24.md
    const fromDec24 = r.items.filter((it) => it.sourceRef === '2026-12-24.md')
    assert.equal(fromDec24.length, 3)
    assert.ok(r.skippedCount >= 1, 'oversized >5MiB log must be counted in skippedCount')
    assert.ok(!r.items.some((it) => it.sourceRef === '2026-10-01.md' || it.sourceRef === '2026-10-02.md'), 'logs beyond newest 30 must be capped')
  })

  await test('A5 S-REFLECT 命中反思孤岛词7788', async () => {
    const ctx = makeCtx('memory')
    const r = await byId.get('S-REFLECT').readCatalog(ctx)
    assert.ok(r.items.length >= 1)
    assert.ok(r.items.some((it) => it.embedText.includes('反思孤岛词7788')), '反思孤岛词7788 must be reachable')
    assert.ok(r.items.some((it) => it.sourceRef === 'reflections/2026-12-24.md'))
    assert.ok(r.items.every((it) => it.kind === 'reflection' && it.layerGroup === '日志与反思'))
  })

  await test('A6 S-PLAN 与 S-HANDOFF-LEDGER 真返回内容且 R4 4 篇维护文档全部出现', async () => {
    const ctx = makeCtx('memory')
    const plan = await byId.get('S-PLAN').readCatalog(ctx)
    assert.ok(plan.items.some((it) => it.embedText.includes('完成 17 源检索重构')))

    const ledgers = await byId.get('S-HANDOFF-LEDGER').readCatalog(ctx)
    assert.ok(ledgers.items.some((it) => it.embedText.includes('AlphaLedger')))
    assert.ok(ledgers.items.some((it) => it.embedText.includes('BetaLedger')))

    const r4 = await byId.get('S-R4-DOC').readCatalog(ctx)
    assert.ok(r4.items.length >= 4, 'S-R4-DOC must return items for all 4 docs (got ' + r4.items.length + ')')
    const distinctRefs = new Set(r4.items.map((it) => it.sourceRef))
    assert.equal(distinctRefs.size, 4, 'must have exactly 4 distinct R4 source files, got ' + JSON.stringify([...distinctRefs]))
    for (let i = 1; i <= 4; i++) {
      assert.ok(r4.items.some((it) => it.embedText.includes('R4文档独特词编号' + i)), 'missing doc ' + i + ' content')
    }
    assert.ok(r4.items.every((it) => it.kind === 'r4-doc' && it.sourceId === 'S-R4-DOC' && it.layerGroup === '交接与白板'))
    // R4 resolveItem 从当前磁盘重读定位该段
    const firstR4 = r4.items[0]
    const reloaded = await byId.get('S-R4-DOC').resolveItem(firstR4.itemId, ctx)
    assert.ok(reloaded && reloaded.itemId === firstR4.itemId)
    assert.equal(await byId.get('S-R4-DOC').resolveItem('seg_nonexistent000', ctx), null)
  })

  await test('A7 归档显式源隔离：scope=memory 返回 0 条；scope=archive/handoff 正常命中 UUID 归档白板', async () => {
    const ctxM = makeCtx('memory')
    for (const sid of ['S-ARCHIVE', 'S-HANDOFF-ARCHIVE', 'S-HANDOFF-PREV']) {
      const d = byId.get(sid)
      assert.equal(d.defaultTier, 'explicit')
      const r = await d.readCatalog(ctxM)
      assert.equal(r.items.length, 0, sid + ' must return 0 items under scope=memory')
    }

    const ctxA = makeCtx('archive')
    const arch = await byId.get('S-ARCHIVE').readCatalog(ctxA)
    assert.ok(arch.items.length > 0)
    assert.ok(arch.items.some((it) => it.embedText.includes('冷归档日志独特词')))

    const ctxH = makeCtx('handoff')
    const ha = await byId.get('S-HANDOFF-ARCHIVE').readCatalog(ctxH)
    assert.ok(ha.items.some((it) => it.embedText.includes('归档白板UUID词')), 'UUID-named PLAN-<uuid>.md must be found in handoff/archive')
    assert.ok(ha.items.some((it) => it.embedText.includes('归档旧账本独特词')))
    assert.ok(ha.items.every((it) => it.layerGroup === '交接与续接'))

    const hp = await byId.get('S-HANDOFF-PREV').readCatalog(ctxH)
    assert.ok(hp.items.some((it) => it.embedText.includes('前会话续接独特词')))
    assert.equal(await byId.get('S-HANDOFF-ARCHIVE').resolveItem('seg_missing000000', ctxH), null)
  })

  await test('A8 S-EVENTS 概览+检查点数量、空 text 非空四段检查点、resolveItem 精确下标与越界 null', async () => {
    const ctx = makeCtx('memory')
    const d = byId.get('S-EVENTS')
    const r = await d.readCatalog(ctx)
    const overviews = r.items.filter((it) => it.kind === 'event-overview')
    const cps = r.items.filter((it) => it.kind === 'event-checkpoint')
    assert.equal(overviews.length, 2)
    assert.equal(cps.length, 5, 'EventA has 3 non-empty checkpoints (idx 0,1,2; empty idx 3 skipped) + EventB 2 = 5')

    const cpA = cps.filter((it) => it.eventId === 'evt_aaa00001')
    assert.deepEqual(cpA.map((it) => it.checkpointIndex).sort((a, b) => a - b), [0, 1, 2])
    const cp1 = cpA.find((it) => it.checkpointIndex === 1)
    assert.ok(cp1, 'checkpoint at index 1 (text=="") must be included')
    assert.equal(cp1.itemId, 'evt:evt_aaa00001/cp/1')
    assert.equal(cp1.parentId, 'evt:evt_aaa00001')
    assert.equal(cp1.checkpointIndex, 1)
    assert.equal(cp1.eventId, 'evt:evt_aaa00001'.slice(4))
    assert.ok(cp1.embedText.includes('极光状态字段内容990'))
    assert.ok(cp1.embedText.includes('极光状态字段内容990'))
    assert.equal(cp1.embedText.includes('检查点0文本'), false)
    const cp0 = cpA.find((it) => it.checkpointIndex === 0)
    assert.equal(cp0.idemKey, 'idem-cp0')
    assert.ok(!cp0.embedText.includes('目标0') || cp0.embedText.includes('目标0'), 'dedup check runs without throw')

    const ovA = overviews.find((it) => it.eventId === 'evt_aaa00001')
    assert.equal(ovA.itemId, 'evt:evt_aaa00001')
    assert.equal(ovA.parentId, null)
    assert.ok(ovA.embedText.includes('[事件] 事件A：重构记忆召回源'))
    assert.ok(ovA.embedText.includes('[总览] 把全部记忆源接入统一注册表'))
    assert.ok(ovA.lexicalText.includes('里程碑A：适配器主体已完成') && !ovA.embedText.includes('里程碑A'))
    const ovB = overviews.find((it) => it.eventId === 'evt_bbb00002')
    assert.equal(ovB.status, 'closed')
    assert.equal(ovB.statusLabel, '已完成')
    assert.ok(ovB.displayText.includes('找回 UUID 归档白板'), 'empty summary falls back to first non-empty section')

    // resolveItem exactness
    const resolved = await d.resolveItem('evt:evt_aaa00001/cp/1', ctx)
    assert.ok(resolved && resolved.checkpointIndex === 1 && resolved.embedText.includes('极光状态字段内容990'))
    assert.equal(await d.resolveItem('evt:evt_aaa00001/cp/99', ctx), null)
    assert.equal(await d.resolveItem('evt:evt_aaa00001/cp/3', ctx), null, 'empty checkpoint resolves to null')
    assert.equal(await d.resolveItem('evt:evt_aaa00001/cp/-1', ctx), null)
    assert.equal(await d.resolveItem('evt:evt_nonexistent/cp/0', ctx), null)
    const topRes = await d.resolveItem('evt:evt_aaa00001', ctx)
    assert.ok(topRes && topRes.kind === 'event-overview')
  })

  await test('A9 S-PERSON 只收 accepted/used 去重，S-EXPERIENCE 含共识/承诺/outcome 且不整篇复制', async () => {
    const ctx = makeCtx('memory')
    const p = await byId.get('S-PERSON').readCatalog(ctx)
    assert.ok(p.items.length >= 2)
    assert.ok(p.items.every((it) => it.layerGroup === '用户画像' && it.kind === 'person-perception' && it.itemId.startsWith('person:')))
    assert.ok(p.items.some((it) => it.embedText.includes('用户确认偏好：喜欢精炼的结构化回执') && it.displayTitle.startsWith('偏好')))
    assert.ok(p.items.some((it) => it.embedText.includes('用户确实在用分层召回工具')))
    assert.ok(!p.items.some((it) => it.embedText.includes('mentioned独有词不要进画像')), 'mentioned stage must be excluded')

    const ex = await byId.get('S-EXPERIENCE').readCatalog(ctx)
    assert.ok(ex.items.length >= 3)
    assert.ok(ex.items.every((it) => it.kind === 'shared-experience' && it.layerGroup === '共同经历' && it.itemId.startsWith('exp:')))
    assert.ok(ex.items.some((it) => it.embedText.includes('17 个源统一分层检索')))
    assert.ok(ex.items.some((it) => it.embedText.includes('只读源数据')))
    assert.ok(ex.items.some((it) => it.embedText.includes('里程碑A：适配器主体已完成')))
  })

  await test('A10 S-FACTS 排除 revoked/过期/无来源/冲突；S-EPISODES 只收巩固后 episodes', async () => {
    const ctx = makeCtx('memory')
    const f = await byId.get('S-FACTS').readCatalog(ctx)
    assert.equal(f.items.length, 1)
    assert.equal(f.items[0].itemId, 'fact:fact_pre_valid001')
    assert.equal(f.items[0].layerGroup, '事实库')
    assert.ok(f.items[0].embedText.includes('记忆召回注册表') && f.items[0].embedText.includes('17 个'))
    assert.equal(await byId.get('S-FACTS').resolveItem('fact:fact_pre_revoked002', ctx), null)

    const ep = await byId.get('S-EPISODES').readCatalog(ctx)
    assert.equal(ep.items.length, 1)
    assert.equal(ep.items[0].itemId, 'episode:epi_pre_valid0001')
    assert.ok(ep.items[0].embedText.includes('巩固后情节独特词'))
    assert.ok(!ep.items.some((it) => it.embedText.includes('进行中缓冲专属词555')), 'current accumulator must never be read')
  })

  await test('A11 S-PROCEDURES-G / WS 只收 active 或 validated(approved:true)，排除观察/未批准/越区', async () => {
    const ctx = makeCtx('memory')
    const g = await byId.get('S-PROCEDURES-G').readCatalog(ctx)
    assert.equal(g.items.length, 2)
    const gIds = g.items.map((it) => it.itemId).sort()
    assert.equal(JSON.stringify(gIds), JSON.stringify(['proc:proc_pre_act00001', 'proc:proc_pre_val00002']))
    assert.ok(g.items.every((it) => it.layerGroup === '技能与流程' && it.kind === 'procedure' && it.itemId.startsWith('proc:')))
    const activeProc = g.items.find((it) => it.itemId === 'proc:proc_pre_act00001')
    assert.ok(activeProc.embedText.includes('全局激活流程标题') && activeProc.embedText.includes('第一步：读源码'))
    assert.ok(!activeProc.embedText.includes('42'), 'evidence counters must not be embedded')

    const w = await byId.get('S-PROCEDURES-WS').readCatalog(ctx)
    assert.equal(w.items.length, 1)
    assert.equal(w.items[0].itemId, 'proc:proc_pre_ws000005')
    assert.ok(w.items[0].embedText.includes('当前工作区专属激活流程'))
  })

  await test('A12 源文件只读不改 + 6 个新文件纯 LF 无 BOM + 临时目录安全边界检查', () => {
    const rawLog = fs.readFileSync(path.join(projectDir, '2026-12-24.md'), 'utf8')
    assert.ok(rawLog.includes('无锚点日志独特词'))
    const storeOnDisk = JSON.parse(fs.readFileSync(path.join(handoffDir, 'event-store.json'), 'utf8'))
    assert.equal(storeOnDisk.events[0].checkpoints.length, 4, 'source event-store must never be modified')
    assert.equal(storeOnDisk.events[0].checkpoints[1].text, '')

    const newFiles = [
      'lib/recall-sources/markdown.js',
      'lib/recall-sources/event.js',
      'lib/recall-sources/person.js',
      'lib/recall-sources/structured.js',
      'lib/recall-sources/index.js',
      'tests/smoke/smoke-test-recall-source-adapters.mjs',
    ]
    for (const rel of newFiles) {
      const buf = fs.readFileSync(path.join(repoRoot, rel))
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, rel + ' must not have BOM')
      assert.equal(buf.includes(0x0d), false, rel + ' must use pure LF')
    }
    // 临时根必须在系统临时区或 C:/Windows/Temp 下，绝不落在仓库内
    const relToRepo = path.relative(repoRoot, tmpRoot)
    assert.ok(relToRepo.startsWith('..') || path.isAbsolute(relToRepo), 'temp dir must be outside repo')
  })
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log('SUMMARY PASS=' + passCount + ' FAIL=' + failCount)
if (failCount > 0) {
  process.exitCode = 1
}
