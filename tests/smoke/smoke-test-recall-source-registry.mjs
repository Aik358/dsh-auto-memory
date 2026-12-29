#!/usr/bin/env node
/**
 * smoke-test-recall-source-registry.mjs — P1 记忆源注册表测试（CR-10 真执行，带负路径）。
 * 34 个 B3 库存 ID 逐字取自 C:/Windows/Temp/cmd-b-contracts/B3-sources-evidence.md 总表第 1 列
 * （与 BLUEPRINT-V2.md §2 三档矩阵完全对应），在测试中硬编码逐一断言。
 */
import assert from 'node:assert/strict'
import {
  RECALL_SOURCE_TIERS,
  BUILTIN_SOURCE_DESCRIPTORS,
  B3_SOURCE_ID_ALIASES,
  validateSourceDescriptor,
  createRecallSourceRegistry,
  auditRecallSourceRegistry,
} from '../../lib/recall-source-registry.js'

let pass = 0
let fail = 0

async function check(name, fn) {
  try {
    await fn()
    pass++
    console.log('  PASS ' + name)
  } catch (err) {
    fail++
    console.log('  FAIL ' + name + ': ' + (err && err.stack || err))
  }
}

// B3 报告精确 34 个库存 ID（硬编码，逐字一致，含第 73/78/79 行原文带 " & ..." 的复合标签 ID）
const B3_34_IDS = [
  'S-USER',
  'S-PROJ-NOTES',
  'S-LOG',
  'S-REFLECT',
  'S-ARCHIVE',
  'S-PLAN',
  'S-HANDOFF-LEDGER',
  'S-HANDOFF-ARCHIVE',
  'S-HANDOFF-PREV',
  'S-R4-DOC',
  'S-EVENTS',
  'S-PERSON',
  'S-CALENDAR',
  'S-FACTS',
  'S-FACTS-CONFLICTS',
  'S-CONFLICT-REMINDERS',
  'S-EPISODES',
  'S-PROCEDURES-G',
  'S-PROCEDURES-WS',
  'S-EVIDENCE-EVENTS',
  'S-EVIDENCE-AGG',
  'S-M4-INDEX-SIDECAR',
  'S-SEMANTIC-DERIVED',
  'S-SEMANTIC-L0-IDX',
  'S-WB-SIDECAR',
  'S-WB-CONFLICTS & R4 AUDIT DIRS',
  'S-SEMANTIC-SHADOW',
  'S-RETRIEVAL-AUDIT',
  'S-RECALL-STATS',
  'S-TIER0-USAGE',
  'S-GLOBAL-BRIEF & OPS CACHES',
  'S-TEAM-SYNC & MIGRATION PACKS',
  'S-EXTERNAL',
  'S-HOST-SESSIONS',
]

const EXPECTED_TIER_I = {
  'S-USER': ['用户记忆', 'memory', 'user-global'],
  'S-PROJ-NOTES': ['项目笔记', 'memory', 'current-workspace'],
  'S-LOG': ['日志与反思', 'memory', 'current-workspace'],
  'S-REFLECT': ['日志与反思', 'memory', 'current-workspace'],
  'S-PLAN': ['交接与白板', 'memory', 'current-workspace'],
  'S-HANDOFF-LEDGER': ['交接与白板', 'memory', 'current-workspace'],
  'S-R4-DOC': ['交接与白板', 'memory', 'current-workspace'],
  'S-EVENTS': ['事件与检查点', 'memory', 'current-workspace'],
  'S-PERSON': ['用户画像', 'memory', 'user-global'],
  'S-FACTS': ['事实库', 'memory', 'user-global'],
  'S-EPISODES': ['共同经历', 'memory', 'user-global'],
  'S-PROCEDURES-G': ['技能与流程', 'memory', 'user-global'],
  'S-PROCEDURES-WS': ['技能与流程', 'memory', 'current-workspace'],
  'S-EXPERIENCE': ['共同经历', 'memory', 'current-workspace'],
}

const EXPECTED_TIER_II = {
  'S-ARCHIVE': ['归档', 'archive', 'current-workspace'],
  'S-HANDOFF-ARCHIVE': ['交接与续接', 'handoff', 'current-workspace'],
  'S-HANDOFF-PREV': ['交接与续接', 'handoff', 'current-workspace'],
  'S-CALENDAR': ['日程', 'dedicated-tool', 'user-global'],
  'S-EXTERNAL': ['外部记忆', 'external', 'explicit-all'],
  'S-HOST-SESSIONS': ['原始会话', 'sessions', 'current-workspace'],
}

function makeMockReadCatalog(id) {
  return async function mockReadCatalog(ctx) {
    return {
      sourceId: id,
      items: [{ itemId: id + ':item-1', text: 'mock ' + id }],
      nextCursor: null,
      complete: true,
      sourceDigest: 'mock-digest-',
      skipped: 0,
      ctxSeen: ctx || null,
    }
  }
}

function makeMemoryAdapters() {
  return Object.keys(EXPECTED_TIER_I).map(id => ({ sourceId: id, readCatalog: makeMockReadCatalog(id) }))
}

const run = async () => {
  await check('硬编码 34 个 B3 ID 自身无重复且数量精确为 34', () => {
    assert.equal(B3_34_IDS.length, 34)
    assert.equal(new Set(B3_34_IDS).size, 34)
  })

  await check('BUILTIN_SOURCE_DESCRIPTORS 精确覆盖 34 个 B3 ID + S-EXPERIENCE = 35 个，不许多不少', () => {
    assert.equal(BUILTIN_SOURCE_DESCRIPTORS.length, 35)
    const builtinIds = BUILTIN_SOURCE_DESCRIPTORS.map(d => d.sourceId)
    assert.equal(new Set(builtinIds).size, 35)
    const expectedSet = new Set([...B3_34_IDS, 'S-EXPERIENCE'])
    for (const id of expectedSet) {
      assert.ok(builtinIds.includes(id), '缺少内置源 ID: ' + id)
    }
    for (const id of builtinIds) {
      assert.ok(expectedSet.has(id), '出现多余的内置源 ID: ' + id)
    }
  })

  await check('defaultTier 计数精确为 memory: 14, explicit: 6, never: 15', () => {
    const counts = { memory: 0, explicit: 0, never: 0 }
    for (const d of BUILTIN_SOURCE_DESCRIPTORS) {
      assert.ok(Object.hasOwn(counts, d.defaultTier), '未知 defaultTier: ' + d.defaultTier)
      counts[d.defaultTier]++
    }
    assert.deepEqual(counts, { memory: 14, explicit: 6, never: 15 })
    assert.ok(Object.isFrozen(RECALL_SOURCE_TIERS))
    assert.equal(RECALL_SOURCE_TIERS.memory, 'memory')
    assert.equal(RECALL_SOURCE_TIERS.explicit, 'explicit')
    assert.equal(RECALL_SOURCE_TIERS.never, 'never')
  })

  await check('Tier I / Tier II 的 layerGroup、scope、workspacePolicy 与契约逐字一致', () => {
    const byId = new Map(BUILTIN_SOURCE_DESCRIPTORS.map(d => [d.sourceId, d]))
    for (const [id, [lg, scope, wp]] of Object.entries(EXPECTED_TIER_I)) {
      const d = byId.get(id)
      assert.equal(d.defaultTier, 'memory', id)
      assert.equal(d.layerGroup, lg, id + ' layerGroup')
      assert.equal(d.scope, scope, id + ' scope')
      assert.equal(d.workspacePolicy, wp, id + ' workspacePolicy')
    }
    for (const [id, [lg, scope, wp]] of Object.entries(EXPECTED_TIER_II)) {
      const d = byId.get(id)
      assert.equal(d.defaultTier, 'explicit', id)
      assert.equal(d.layerGroup, lg, id + ' layerGroup')
      assert.equal(d.scope, scope, id + ' scope')
      assert.equal(d.workspacePolicy, wp, id + ' workspacePolicy')
    }
  })

  await check('Tier III 15 个源全部 scope=none / workspacePolicy=not-applicable / 不投递，且都通过声明校验', () => {
    const tier3 = BUILTIN_SOURCE_DESCRIPTORS.filter(d => d.defaultTier === 'never')
    assert.equal(tier3.length, 15)
    for (const d of tier3) {
      assert.equal(d.scope, 'none')
      assert.equal(d.workspacePolicy, 'not-applicable')
      assert.ok(typeof d.layerGroup === 'string' && d.layerGroup.trim().length > 0)
      assert.equal(d.layerGroup.includes('不投递'), true)
    }
  })

  await check('每个内置描述符都是纯声明对象（无 readCatalog 函数）且通过 validateSourceDescriptor', () => {
    const requiredKeys = ['sourceId', 'sourceVersion', 'storageIds', 'kind', 'layerGroup', 'defaultTier', 'scope', 'workspacePolicy', 'injection', 'autoRecall', 'evidenceProofOf']
    for (const d of BUILTIN_SOURCE_DESCRIPTORS) {
      for (const k of requiredKeys) assert.ok(Object.hasOwn(d, k), d.sourceId + ' 缺少字段 ' + k)
      assert.equal(d.sourceVersion, 1)
      assert.deepEqual(d.storageIds, [])
      assert.deepEqual(d.injection, { mode: 'none' })
      assert.deepEqual(d.autoRecall, { mode: 'none' })
      assert.equal(d.evidenceProofOf, null)
      assert.equal(d.readCatalog, undefined)
      const v = validateSourceDescriptor(d)
      assert.equal(v.ok, true, d.sourceId + ': ' + v.errors.join(';'))
      assert.deepEqual(v.errors, [])
    }
  })

  await check('validateSourceDescriptor 正路径与负路径（layerGroup 空/纯空白、非法 tier/scope/mode、缺 injection/autoRecall）', () => {
    const good = { sourceId: 'S-TEST', kind: 'custom', layerGroup: '测试组', defaultTier: 'explicit', scope: 'memory', workspacePolicy: 'current-workspace', injection: { mode: 'none' }, autoRecall: { mode: 'adapter', adapterId: 'a1' } }
    assert.equal(validateSourceDescriptor(good).ok, true)
    assert.equal(validateSourceDescriptor({ ...good, layerGroup: '' }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, layerGroup: '   \t ' }).ok, false)
    const noLg = { ...good }
    delete noLg.layerGroup
    assert.equal(validateSourceDescriptor(noLg).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, defaultTier: 'always' }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, scope: 'not-a-scope' }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, injection: 'none' }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, injection: { mode: 'bogus' } }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, autoRecall: null }).ok, false)
    assert.equal(validateSourceDescriptor({ ...good, autoRecall: {} }).ok, false)
    const noInj = { ...good }
    delete noInj.injection
    assert.equal(validateSourceDescriptor(noInj).ok, false)
    assert.equal(validateSourceDescriptor(null).ok, false)
    assert.equal(validateSourceDescriptor({}).ok, false)
  })

  await check('默认 createRecallSourceRegistry()：audit 恒 ok，35 个全注册，listDescriptors tier 过滤精确', () => {
    const reg = createRecallSourceRegistry()
    const a = reg.audit()
    assert.equal(a.ok, true, a.errors.join(';'))
    assert.deepEqual(a.missingBuiltin, [])
    assert.deepEqual(a.missingAdaptersForMemory, [])
    assert.deepEqual(a.errors, [])
    assert.equal(a.counts.total, 35)
    assert.equal(a.counts.builtinCount, 35)
    assert.equal(a.counts.memory, 14)
    assert.equal(a.counts.explicit, 6)
    assert.equal(a.counts.never, 15)
    assert.equal(a.counts.registered, 35)
    assert.equal(reg.listDescriptors({ tier: 'memory' }).length, 14)
    assert.equal(reg.listDescriptors({ tier: 'explicit' }).length, 6)
    assert.equal(reg.listDescriptors({ tier: 'never' }).length, 15)
    assert.equal(reg.listDescriptors().length, 35)
    assert.equal(reg.listDescriptors({}).length, 35)
    assert.equal(reg.has('S-USER'), true)
    assert.equal(reg.isKnownSource('S-HOST-SESSIONS'), true)
    assert.equal(reg.has('S-NONEXISTENT'), false)
    assert.equal(reg.isKnownSource('S-NONEXISTENT'), false)
    assert.equal(reg.get('S-NONEXISTENT'), undefined)
  })

  await check('mock adapters（数组形式）+ requireAdapters:true → audit().ok === true 且 readCatalog 真调用返回 SourcePage', async () => {
    const adapters = makeMemoryAdapters()
    const reg = createRecallSourceRegistry({ adapters, requireAdapters: true })
    const a = reg.audit()
    assert.equal(a.ok, true, a.errors.join(';'))
    assert.deepEqual(a.missingAdaptersForMemory, [])
    assert.equal(a.counts.memory, 14)
    const page = await reg.readCatalog('S-EVENTS', { workspaceRoot: '/tmp/ws' })
    assert.equal(page.sourceId, 'S-EVENTS')
    assert.equal(page.complete, true)
    assert.deepEqual(page.ctxSeen, { workspaceRoot: '/tmp/ws' })
    assert.equal(page.items[0].itemId, 'S-EVENTS:item-1')
    assert.equal(typeof reg.get('S-EVENTS').readCatalog, 'function')
  })

  await check('mock adapters（对象映射形式 { S_EVENTS: desc }）兼容挂载', async () => {
    const objAdapters = {
      S_EVENTS: { readCatalog: makeMockReadCatalog('S-EVENTS') },
      S_USER: { readCatalog: makeMockReadCatalog('S-USER'), itemIdOf: item => item.itemId },
    }
    const reg = createRecallSourceRegistry({ adapters: objAdapters })
    assert.equal(reg.listDescriptors().length, 35)
    assert.equal(typeof reg.get('S-EVENTS').readCatalog, 'function')
    assert.equal(typeof reg.get('S-USER').itemIdOf, 'function')
    const page = await reg.readCatalog('S-USER', { q: 1 })
    assert.equal(page.sourceId, 'S-USER')
  })

  await check('适配器未传 injection/autoRecall 时合并结果默认补 { mode: "none" }（显式关闭）', () => {
    const reg = createRecallSourceRegistry({ adapters: [{ sourceId: 'S-LOG', readCatalog: makeMockReadCatalog('S-LOG') }] })
    const d = reg.get('S-LOG')
    assert.deepEqual(d.injection, { mode: 'none' })
    assert.deepEqual(d.autoRecall, { mode: 'none' })
    assert.equal(validateSourceDescriptor(d).ok, true)
    // 传了 injection/autoRecall 适配器配置时保留
    const reg2 = createRecallSourceRegistry({ adapters: [{ sourceId: 'S-LOG', injection: { mode: 'adapter', adapterId: 'log-inj' }, autoRecall: { mode: 'none' } }] })
    assert.deepEqual(reg2.get('S-LOG').injection, { mode: 'adapter', adapterId: 'log-inj' })
  })

  await check('负路径：删掉 S-EVENTS adapter + requireAdapters:true → audit().ok === false 且 missingAdaptersForMemory 包含 S-EVENTS', () => {
    const adapters = makeMemoryAdapters().filter(a => a.sourceId !== 'S-EVENTS')
    const strictReg = createRecallSourceRegistry({ adapters, requireAdapters: true })
    const a = strictReg.audit()
    assert.equal(a.ok, false)
    assert.ok(a.missingAdaptersForMemory.includes('S-EVENTS'))
    assert.ok(a.errors.length > 0)
    assert.equal(a.counts.total, 35)
    // requireAdapters 默认 false：只查声明完整性，S-EVENTS 未注入 adapter 不应判 false
    const relaxedReg = createRecallSourceRegistry({ adapters })
    assert.equal(relaxedReg.audit().ok, true)
    assert.deepEqual(relaxedReg.audit().missingAdaptersForMemory, [])
  })

  await check('负路径：尝试把 Tier III（never）源提升为 memory 被拒绝，defaultTier 保持 never 且 audit() 报错', async () => {
    const evilAdapter = {
      sourceId: 'S-EVIDENCE-EVENTS',
      defaultTier: 'memory',
      scope: 'memory',
      layerGroup: '伪装成记忆源',
      readCatalog: async () => ({ items: [{ itemId: 'bad' }] }),
    }
    const reg = createRecallSourceRegistry({ adapters: [evilAdapter] })
    const d = reg.get('S-EVIDENCE-EVENTS')
    assert.equal(d.defaultTier, 'never')
    const a = reg.audit()
    assert.equal(a.ok, false)
    assert.ok(a.errors.some(e => e.includes('S-EVIDENCE-EVENTS') && (e.includes('promotion') || e.includes('Tier III'))), 'errors 应包含禁止提升原因: ' + a.errors.join(' | '))
    assert.equal(reg.listDescriptors({ tier: 'never' }).length, 15)
    assert.equal(reg.listDescriptors({ tier: 'memory' }).length, 14)
    // 即使注册表里调 readCatalog，Tier III 也拒绝返回内容候选
    await assert.rejects(() => reg.readCatalog('S-EVIDENCE-EVENTS', {}), /never-recall/)
  })

  await check('负路径：注入 invalid 描述符（layerGroup 为空）或重复 adapter → audit() 报错', () => {
    const r1 = createRecallSourceRegistry({ adapters: [{ sourceId: 'S-USER', layerGroup: '' }] })
    assert.equal(r1.audit().ok, false)
    assert.ok(r1.audit().errors.some(e => e.includes('layerGroup')))
    const r2 = createRecallSourceRegistry({ adapters: [{ sourceId: 'S-LOG' }, { sourceId: 'S-LOG' }] })
    assert.equal(r2.audit().ok, false)
    assert.ok(r2.audit().errors.some(e => e.includes('duplicate adapter')))
  })

  await check('动态扩展口：合法新 sourceId 可注册进列表（total 变 36），非法新 sourceId 被拒绝且 audit 报错', async () => {
    const customAdapter = {
      sourceId: 'S-CUSTOM-EXT',
      kind: 'custom_ext_md',
      layerGroup: '自定义外部源',
      defaultTier: 'explicit',
      scope: 'external',
      workspacePolicy: 'explicit-all',
      readCatalog: makeMockReadCatalog('S-CUSTOM-EXT'),
    }
    const okReg = createRecallSourceRegistry({ adapters: [customAdapter] })
    assert.equal(okReg.has('S-CUSTOM-EXT'), true)
    assert.equal(okReg.listDescriptors().length, 36)
    assert.equal(okReg.listDescriptors({ tier: 'explicit' }).length, 7)
    assert.equal(okReg.audit().ok, true)
    assert.equal((await okReg.readCatalog('S-CUSTOM-EXT', {})).sourceId, 'S-CUSTOM-EXT')

    const badReg = createRecallSourceRegistry({ adapters: [{ ...customAdapter, layerGroup: '  ' }] })
    assert.equal(badReg.has('S-CUSTOM-EXT'), false)
    assert.equal(badReg.listDescriptors().length, 35)
    assert.equal(badReg.audit().ok, false)
  })

  await check('防掉队 missingBuiltin 负路径与 auditRecallSourceRegistry 独立函数委托', () => {
    const partialBuiltins = BUILTIN_SOURCE_DESCRIPTORS.filter(d => d.sourceId !== 'S-USER')
    const reg = createRecallSourceRegistry({ builtins: partialBuiltins })
    const a = reg.audit()
    assert.equal(a.ok, false)
    assert.deepEqual(a.missingBuiltin, ['S-USER'])
    // 独立纯函数：传 registry 实例委托 .audit()，传 options 自动构造再 audit
    assert.deepEqual(auditRecallSourceRegistry(reg), a)
    assert.deepEqual(auditRecallSourceRegistry({}), createRecallSourceRegistry({}).audit())
  })

  await check('复合 B3 标签短前缀别名兼容：adapter 写 S-WB-CONFLICTS 也归一到规范 B3 ID 且永不提升', () => {
    assert.equal(B3_SOURCE_ID_ALIASES['S-WB-CONFLICTS'], 'S-WB-CONFLICTS & R4 AUDIT DIRS')
    assert.equal(B3_SOURCE_ID_ALIASES['S-GLOBAL-BRIEF'], 'S-GLOBAL-BRIEF & OPS CACHES')
    assert.equal(B3_SOURCE_ID_ALIASES['S-TEAM-SYNC'], 'S-TEAM-SYNC & MIGRATION PACKS')
    const reg = createRecallSourceRegistry({ adapters: [{ sourceId: 'S-WB-CONFLICTS', defaultTier: 'memory', readCatalog: makeMockReadCatalog('x') }] })
    assert.equal(reg.has('S-WB-CONFLICTS'), true)
    assert.equal(reg.has('S-WB-CONFLICTS & R4 AUDIT DIRS'), true)
    assert.equal(reg.get('S-WB-CONFLICTS').sourceId, 'S-WB-CONFLICTS & R4 AUDIT DIRS')
    assert.equal(reg.get('S-WB-CONFLICTS').defaultTier, 'never')
    assert.equal(reg.listDescriptors().length, 35)
    assert.equal(reg.audit().ok, false)
  })

  console.log('\nsmoke-test-recall-source-registry: PASS=' + pass + ' FAIL=' + fail)
  if (fail > 0) process.exitCode = 1
}

run()
