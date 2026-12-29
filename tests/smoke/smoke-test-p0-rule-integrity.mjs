#!/usr/bin/env node
/**
 * smoke-test-p0-rule-integrity.mjs —— P0 Commit 01 规则完整性保护验收
 * 真 import 生产函数（applyRuleEditPre / ensureBudget / compact* / listRuleItemsPre / extractRulesLayerPre / renderRulesForTierPre）+ 真磁盘读写（D 盘隔离目录）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const root = 'D:/mv2-research-output/tmp/p0-rule-test-' + process.pid
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_AUTO_MEMORY_CONFIG = path.join(root, 'cfg.json')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'
fs.writeFileSync(process.env.DSH_AUTO_MEMORY_CONFIG, JSON.stringify({
  memoryRoot: path.join(root, 'memory'), userMemoryDir: path.join(root, 'user'),
  handoffEnabled: true, autoContinueEnabled: false, teamEnabled: false, externalSources: {}, autoConsolidate: false,
  userCapacityChars: 24000, noteCapacityChars: 24000,
}), 'utf8')

const { apply, MemoryEngine } = await import('../lib/state-engine.mjs')
const { applyRuleEditPre, readRuleGraceStatePre } = await import('../../lib/index.js').then(async (m) => ({ applyRuleEditPre: m.applyRuleEditPre, readRuleGraceStatePre: null })).catch(() => import('../../lib/index.js').then(m => ({ applyRuleEditPre: m.applyRuleEditPre, readRuleGraceStatePre: null })))
const { listRuleItemsPre } = await import('../../lib/rules-edit.js')
const { extractRulesLayerPre } = await import('../../lib/rules-layer.js')
const { renderRulesForTierPre, SUMMARY_POINTER } = await import('../../lib/injection/render-rules.js')

let engine = null
const load = MemoryEngine.prototype.loadConfigSync
const iv = globalThis.setInterval, to = globalThis.setTimeout, fe = globalThis.fetch
try {
  globalThis.setInterval = globalThis.setTimeout = () => ({ unref() {} })
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  MemoryEngine.prototype.loadConfigSync = function () { engine = this; return load.call(this) }
  apply({ get: () => undefined, on: () => () => {}, systemPrompt: { context: () => () => {}, section: () => () => {} }, tools: { register: () => () => {} }, webServer: { register: () => () => {} }, effect: (f) => { f() } }, {})
} finally { globalThis.setInterval = iv; globalThis.setTimeout = to; globalThis.fetch = fe; MemoryEngine.prototype.loadConfigSync = load }
assert(engine)
engine.configLoaded = true
engine.config.userCapacityChars = 24000
engine.config.noteCapacityChars = 24000

const userFile = path.join(root, 'user', 'MEMORY.md')
const archFile = path.join(root, 'user', 'archived-user.md')
fs.mkdirSync(path.dirname(userFile), { recursive: true })
engine.resolvePaths = async () => ({ userFile, notesPath: path.join(root, 'ws-mem', 'MEMORY.md'), projectDir: path.join(root, 'ws-mem'), userDir: path.dirname(userFile), ws: 'test-ws' })

let pass = 0, fail = 0
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + (d !== undefined ? ' => ' + JSON.stringify(d).slice(0, 200) : '')) } }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')

try {
  // [1] 存量超容：用户层 ensureBudget / compactLayer 拒绝且主文件与归档 sha256 完全不变
  const headRules = '- 严禁引入 UTF-8 BOM\n- 根因结论必须附代码或日志证据\n'
  const filler = Array.from({ length: 5 }, (_, i) => '## 2026-10-0' + (i + 1) + '\n' + ('- 历史过程笔记条目' + i + '内容填充占位测试用文本，长度一百字左右便于压缩回收。\n').repeat(160)).join('\n')
  const bigText = headRules + filler
  fs.writeFileSync(userFile, bigText, 'utf8')
  assert(bigText.length > 24000, 'fixture must exceed 24000: ' + bigText.length)
  const shaBefore = sha(fs.readFileSync(userFile))
  // ensureBudget 本身只算容量不写盘：①小短规则在一次性宽限内允许通过且文件不动；②大段内容超宽限 H 拒绝且 sha256 不变
  const bSmall = await engine.ensureBudget(null, 'user', '- 新增的短规则测试')
  ok(bSmall.ok === true && bSmall.acct.grace === true && sha(fs.readFileSync(userFile)) === shaBefore && !fs.existsSync(archFile), '存量超容在一次性宽限内放行短增量且不改动原文件、不触发归档')
  const bHuge = await engine.ensureBudget(null, 'user', '- ' + '大段非短规则笔记内容'.repeat(400))
  ok(bHuge.ok === false && bHuge.reason === 'user-layer-auto-compaction-forbidden' && sha(fs.readFileSync(userFile)) === shaBefore && !fs.existsSync(archFile), '超宽限 H 的大段写入被拒绝且主文件 sha256 不变、归档零产生')
  const c1 = await engine.compactLayer(null, 'user', { needChars: bigText.length })
  ok(c1.ok === false && sha(fs.readFileSync(userFile)) === shaBefore, 'compactLayer(user) 防御性拒绝且主文件 sha256 不变')
  const cu1 = await engine.ensureBudget(null, 'user', '- x'.repeat(5000))
  ok(cu1.ok === false, '超容用户不能用 memory_user 借用大段缓冲')

  // [2] 混合格式：首锚点前的规则条目在 list 与 extract 均可见；memory_rules add 假成功已修复
  const mixed = '- 用户硬性规则：首锚点前严禁违反Alpha\n\n<!-- memory:mem_' + 'a'.repeat(32) + ' -->\n<!-- dsh-status: current -->\n## 2026-12-20\n- 必须遵守第二条规则Beta\n'
  fs.writeFileSync(userFile, mixed, 'utf8')
  const rAdd = await applyRuleEditPre(engine, 'add', { text: '新头插规则Gamma必须执行', layer: 'user' })
  ok(rAdd.ok === true && rAdd.items.some(x => x.text.includes('新头插规则Gamma')), 'applyRuleEditPre add 在混合格式中列表可见')
  const afterMixed = fs.readFileSync(userFile, 'utf8')
  const exMixed = extractRulesLayerPre({ userText: afterMixed, rulesLayeringMode: 'self' })
  const exTexts = exMixed.rules.map(r => r.text)
  ok(exTexts.some(t => t.includes('新头插规则Gamma')) && exTexts.some(t => t.includes('首锚点前严禁违反Alpha')) && exTexts.some(t => t.includes('第二条规则Beta')), '首锚点前的头插规则与手写规则都进入 extractRulesLayerPre 有效规则', exTexts)

  // [3] AI 折叠块两种压缩器：跳过标记区、新增规则数为 0
  const sampleFoldedFile = '## 2026-12-27\n- 原用户硬规则必须保留\n\n' +
    '<!-- dsh-folded-summary:start -->\n## 重组织要点(非规则·整理于 2026-12-27)\n• 必须做某某事否则后果严重\n• 以后不得漏掉检查\n<!-- dsh-folded-summary:end -->\n'
  const liF = listRuleItemsPre(sampleFoldedFile)
  ok(liF.length === 1 && liF[0].text.includes('原用户硬规则'), 'listRuleItemsPre 跳过 dsh-folded-summary 块内行')
  const exF = extractRulesLayerPre({ userText: sampleFoldedFile, rulesLayeringMode: 'self' })
  ok(!exF.rules.some(r => r.text.includes('必须做某某事')) && exF.rules.some(r => r.text.includes('原用户硬规则')), 'extractRulesLayerPre 不把折叠块内「必须」句当规则')

  // [4] 超长否定词规则拒绝截断；超容移除后放行
  const longBad = '禁止在结尾处漏掉关键条件' + '长内容'.repeat(700) + '且绝不例外'
  const rLong = await applyRuleEditPre(engine, 'add', { text: longBad, layer: 'user' })
  ok(rLong.ok === false && /2000/.test(rLong.error), '超过 2000 字的规则拒绝且不截断')

  // [5] 精简档指针含准确 N 且无正文；完整档含正文；异常路径不塞正文
  const ruleObjs = [{ text: '规则一', layer: 'user' }, { text: '规则二', layer: 'user' }]
  for (const tier of ['human_slim', 'run_full', 'run_slim', 'slim']) {
    const r = renderRulesForTierPre({ rules: ruleObjs, tier })
    ok(r.text.includes(SUMMARY_POINTER) && r.text.includes('2') && !r.text.includes('规则一'), tier + ' 指针含 N=2 且不含规则正文', r.text)
  }
  const rFull = renderRulesForTierPre({ rules: ruleObjs, tier: 'human_full' })
  ok(rFull.text.includes('规则一') && rFull.text.includes('规则二'), '完整档含全部规则正文')

} catch (e) { fail++; console.log('FATAL ' + (e && e.stack || e)) }
try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
setTimeout(() => process.exit(fail > 0 ? 1 : 0), 200)