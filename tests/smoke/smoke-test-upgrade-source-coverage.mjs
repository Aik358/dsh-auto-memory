#!/usr/bin/env node
/**
 * smoke-test-upgrade-source-coverage.mjs
 *
 * 真 import 运行 lib/upgrade-source-coverage.js，在 D 盘专属 DSH_HOME 子目录下造真实临时 fixture，
 * 精确断言 inspectWorkspaceSourcesPre 与 buildMigrationSourceGuidePre 的每个字段，
 * 并验证 migration-prompt.js 与 basis-prompt-v7.md 逐字节相等及 §2b 新政策与安全边界。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectWorkspaceSourcesPre, buildMigrationSourceGuidePre } from '../../lib/upgrade-source-coverage.js'
import MP_DEFAULT, {
  MEMORY_BASIS_MIGRATION_PROMPT,
  MEMORY_BASIS_MIGRATION_PROMPT_CHARS,
} from '../../lib/migration-prompt.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BASE_DSH_HOME = 'D:/mv2-research-output/lead-b-work/dsh-home'
const BASE_TMP = 'D:/mv2-research-output/tmp'
fs.mkdirSync(BASE_DSH_HOME, { recursive: true })
fs.mkdirSync(BASE_TMP, { recursive: true })

// 测试子目录：显式放在 DSH_HOME 下，finally 只清理本测试创建的子目录
const testRoot = path.join(BASE_DSH_HOME, `smoke-upgrade-source-coverage-${process.pid}-${Date.now()}`)
process.env.DSH_HOME = testRoot
process.env.TEMP = BASE_TMP
process.env.TMP = BASE_TMP
process.env.TMPDIR = BASE_TMP
fs.mkdirSync(testRoot, { recursive: true })
assert.equal(process.env.DSH_HOME, testRoot)
assert.ok(testRoot.startsWith(path.resolve(BASE_DSH_HOME) + path.sep), 'testRoot must live under D:/.../dsh-home')

let pass = 0
let fail = 0
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  PASS ' + name + (extra ? '  =>  ' + extra : '')) }
  else { fail++; console.error('  FAIL ' + name + (extra ? '  =>  ' + extra : '')) }
}
function check(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; console.error('  FAIL ' + name + '  =>  ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e))) }
}

const EXPECTED_KEYS = [
  'projectDir', 'hasPlan', 'planChars', 'logCount', 'logChars',
  'memoryNotesChars', 'hasMemoryNotes', 'ledgerCount', 'ledgerChars',
  'hasAnyMigratableContent', 'summaryLine',
].sort()

function assertShape(r, dirLabel) {
  assert.equal(typeof r, 'object')
  assert.notEqual(r, null)
  assert.equal(Array.isArray(r), false)
  assert.deepEqual(Object.keys(r).slice().sort(), EXPECTED_KEYS, dirLabel + ' keys mismatch')
  assert.equal(typeof r.projectDir, 'string')
  for (const k of ['hasPlan', 'hasMemoryNotes', 'hasAnyMigratableContent']) assert.equal(typeof r[k], 'boolean', dirLabel + '.' + k)
  for (const k of ['planChars', 'logCount', 'logChars', 'memoryNotesChars', 'ledgerCount', 'ledgerChars']) {
    assert.equal(Number.isInteger(r[k]) && r[k] >= 0, true, dirLabel + '.' + k + ' must be non-negative integer, got ' + r[k])
  }
  assert.equal(typeof r.summaryLine, 'string')
  assert.ok(!r.summaryLine.includes('\n') && !r.summaryLine.includes('\r'), 'summaryLine must be one line')
  assert.equal(r.hasAnyMigratableContent, r.hasPlan || r.logCount > 0 || r.hasMemoryNotes || r.ledgerCount > 0)
}

function writeFile(rel, content) {
  const fp = path.join(testRoot, rel)
  fs.mkdirSync(path.dirname(fp), { recursive: true })
  fs.writeFileSync(fp, content, 'utf8')
  return fp
}
function mkdirRel(rel) {
  const fp = path.join(testRoot, rel)
  fs.mkdirSync(fp, { recursive: true })
  return fp
}

// 无副作用快照：遍历 testRoot 下所有文件与目录（跳过缺失负路径本身不在 testRoot 内创建文件）
function snapshotTree(rootDir) {
  const out = {}
  function walk(cur, prefix) {
    const ents = fs.readdirSync(cur, { withFileTypes: true }).slice().sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of ents) {
      const full = path.join(cur, ent.name)
      const rel = prefix ? prefix + '/' + ent.name : ent.name
      if (ent.isDirectory()) {
        out[rel] = 'DIR'
        walk(full, rel)
      } else if (ent.isFile()) {
        const st = fs.statSync(full)
        out[rel] = 'FILE:' + st.size + ':' + st.mtimeMs + ':' + fs.readFileSync(full).toString('base64')
      } else {
        out[rel] = 'OTHER'
      }
    }
  }
  walk(rootDir, '')
  return out
}

const MODULE_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'upgrade-source-coverage.js'), 'utf8')
const FIXTURE_PATH = path.join(ROOT, 'tests', 'fixtures', 'migration', 'basis-prompt-v7.md')

try {
  console.log('[S1] 模块依赖约束与导出签名')
  check('S1-1 模块仅 import node:fs 与 node:path', () => {
    const specs = [...MODULE_SRC.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    assert.deepEqual(specs.slice().sort(), ['node:fs', 'node:path'])
  })
  check('S1-2 导出精确签名函数', () => {
    assert.equal(typeof inspectWorkspaceSourcesPre, 'function')
    assert.equal(typeof buildMigrationSourceGuidePre, 'function')
    assert.equal(inspectWorkspaceSourcesPre.length, 1)
    assert.equal(buildMigrationSourceGuidePre.length, 1)
  })

  console.log('')
  console.log('[S2] 真实 fixture：各来源形态精确字段断言')

  // Case 1: 纯 MEMORY.md 工作区
  const pureMemBody = '## 项目约定\n1. 所有缓存键加前缀 dam:。\n2. 禁止在渲染层直接写盘。\n'
  writeFile('pure-memory/MEMORY.md', pureMemBody)
  const pureMemDir = path.join(testRoot, 'pure-memory')
  check('S2-1 纯 MEMORY.md 工作区全字段精确', () => {
    const r = inspectWorkspaceSourcesPre(pureMemDir)
    assertShape(r, 'pure-memory')
    assert.deepEqual(r, {
      projectDir: path.resolve(pureMemDir),
      hasPlan: false,
      planChars: 0,
      logCount: 0,
      logChars: 0,
      memoryNotesChars: pureMemBody.trim().length,
      hasMemoryNotes: true,
      ledgerCount: 0,
      ledgerChars: 0,
      hasAnyMigratableContent: true,
      summaryLine: r.summaryLine,
    })
    assert.ok(r.summaryLine.includes('MEMORY.md ' + pureMemBody.trim().length + '字'))
    assert.ok(r.summaryLine.includes('白板0字') && r.summaryLine.includes('日志0篇') && r.summaryLine.includes('旧账本0篇'))
  })

  // Case 2: 纯 handoff 账本工作区（含 .bak / README / archive/ / 子目录 / handoff 下日期文件 干扰）
  const l1 = '## 任务状态\n进行中：账本归组\n## 目标\n完成迁移\n## 进度与下一步\n下一步：跑测试\n'
  const l2 = '## 目标\n第二篇目标\n## 进度与下一步\n补充验证\n'
  const l3 = '## 目标\n补充约定账本\n'
  writeFile('ledger-only/handoff/handoff-20261015-120000-a.md', l1)
  writeFile('ledger-only/handoff/handoff-20261016-120000-b.md', l2)
  writeFile('ledger-only/handoff/handoff-notes.md', l3)
  writeFile('ledger-only/handoff/README.md', '不要计入 README'.repeat(20))
  writeFile('ledger-only/handoff/handoff-20261015-120000-a.md.bak', '不要计入 bak'.repeat(50))
  writeFile('ledger-only/handoff/handoff-old.bak.md', '含 .bak 字样不计入'.repeat(20))
  writeFile('ledger-only/handoff/handoff-bakup.md.bak.md', '文件名含 .bak 不计入'.repeat(10))
  writeFile('ledger-only/handoff/handoff-20261015-120000-c.txt', '非 .md 不计入')
  writeFile('ledger-only/handoff/archive/handoff-20260101-000000-old.md', 'archive 子目录不计入'.repeat(50))
  writeFile('ledger-only/handoff/sub/handoff-20260102-000000-nested.md', '嵌套子目录不计入'.repeat(50))
  mkdirRel('ledger-only/handoff/handoff-20261231-235959-dir.md') // 目录同名伪账本，非普通文件
  writeFile('ledger-only/handoff/2026-10-15.md', 'handoff 下的日期文件不是根层日期日志，不计入 logCount')
  const ledgerOnlyDir = path.join(testRoot, 'ledger-only')
  check('S2-2 纯 handoff 旧账本工作区：只数第一层合规普通文件，忽略 .bak/README/archive/嵌套/伪文件', () => {
    const r = inspectWorkspaceSourcesPre(ledgerOnlyDir)
    assertShape(r, 'ledger-only')
    assert.equal(r.hasPlan, false)
    assert.equal(r.planChars, 0)
    assert.equal(r.logCount, 0, 'logCount 不得统计 handoff/ 下的日期文件')
    assert.equal(r.logChars, 0)
    assert.equal(r.memoryNotesChars, 0)
    assert.equal(r.hasMemoryNotes, false)
    assert.equal(r.ledgerCount, 3, '应恰好 3 篇有效 handoff-*.md')
    assert.equal(r.ledgerChars, l1.length + l2.length + l3.length)
    assert.equal(r.hasAnyMigratableContent, true)
    assert.ok(r.summaryLine.includes('旧账本3篇'))
    const guide = buildMigrationSourceGuidePre(r)
    assert.ok(guide.length <= 900 && guide.length > 100)
    for (const k of ['handoff/handoff-*.md', '共 3 篇', '只读', '80 行', '2500', '## 目标', '## 任务状态', '## 进度与下一步', 'memory_event', 'members', 'quoteRef', '不删', '不移', 'fromEvents=true']) {
      assert.ok(guide.includes(k), 'guide 缺少 ' + k)
    }
  })

  // Case 3: 根目录日期日志 + PLAN（handoff 下日期日志、目录型 .md、嵌套 .md 一律忽略）
  const planText = '# 项目白板\n\n## 当前状态\n迁移进行中\n'
  const d1 = '## 2026-12-01\n- 完成盘点\n'
  const d2 = '## 2026-12-02\n- 完成归组与验证\n'
  writeFile('logs-plan/handoff/PLAN.md', planText)
  writeFile('logs-plan/2026-12-01.md', d1)
  writeFile('logs-plan/2026-12-02.md', d2)
  writeFile('logs-plan/handoff/2026-12-03.md', 'handoff 下的日期文件不应计入'.repeat(10))
  mkdirRel('logs-plan/2026-12-04.md') // 同名目录不是普通文件
  writeFile('logs-plan/nested/2026-12-05.md', '嵌套日期文件不应计入')
  writeFile('logs-plan/2026-12-06.md.bak', 'bak 后缀不计入')
  writeFile('logs-plan/2026-12-07.txt', '非 md 不计入')
  writeFile('logs-plan/MEMORY.md', '<!-- c -->1234567890') // trim 后恰好 10 字 -> <=10 false
  const logsPlanDir = path.join(testRoot, 'logs-plan')
  check('S2-3 日期日志 + PLAN：只认根目录第一层普通日期文件，MEMORY.md 恰好 10 字 hasMemoryNotes=false', () => {
    const r = inspectWorkspaceSourcesPre(logsPlanDir)
    assertShape(r, 'logs-plan')
    assert.equal(r.hasPlan, true)
    assert.equal(r.planChars, planText.length)
    assert.equal(r.logCount, 2, '只统计 root 第一层 2 个日期日志')
    assert.equal(r.logChars, d1.length + d2.length)
    assert.equal(r.memoryNotesChars, 10)
    assert.equal(r.hasMemoryNotes, false)
    assert.equal(r.ledgerCount, 0)
    assert.equal(r.ledgerChars, 0)
    assert.equal(r.hasAnyMigratableContent, true)
  })

  // Case 4: 空白 PLAN（planChars 按原文计，hasPlan=false）
  writeFile('blank-plan/handoff/PLAN.md', '  \n\t\n  ')
  check('S2-4 纯空白 PLAN：planChars 为原文字符数、hasPlan=false、无其它来源时 hasAnyMigratableContent=false', () => {
    const r = inspectWorkspaceSourcesPre(path.join(testRoot, 'blank-plan'))
    assertShape(r, 'blank-plan')
    assert.equal(r.planChars, '  \n\t\n  '.length)
    assert.equal(r.hasPlan, false)
    assert.equal(r.hasAnyMigratableContent, false)
  })

  // Case 5: 完全空目录
  mkdirRel('empty-dir')
  const emptyDir = path.join(testRoot, 'empty-dir')
  check('S2-5 完全空目录：全零值 + summaryLine 单行', () => {
    const r = inspectWorkspaceSourcesPre(emptyDir)
    assertShape(r, 'empty-dir')
    assert.deepEqual(r, {
      projectDir: path.resolve(emptyDir),
      hasPlan: false, planChars: 0,
      logCount: 0, logChars: 0,
      memoryNotesChars: 0, hasMemoryNotes: false,
      ledgerCount: 0, ledgerChars: 0,
      hasAnyMigratableContent: false,
      summaryLine: '白板0字 · 日志0篇 · MEMORY.md 0字 · 旧账本0篇',
    })
  })

  // Case 6: 带 HTML 注释的 MEMORY.md（去全体注释再 trim，>10 / <=10 边界）
  writeFile('comment-memory/MEMORY.md', '<!-- mem_abcdef --><!-- dsh-status: current -->\n  短注释正文  \n<!-- 多行\n注释 -->')
  writeFile('comment-only/MEMORY.md', '<!-- 只有注释 --><!-- 还是注释 -->')
  writeFile('comment-threshold/MEMORY.md', '<!-- 头部注释 -->\n十一字约定内容测试甲乙\n<!-- 尾部注释 -->')
  check('S2-6 MEMORY.md 去全体 HTML 注释再 trim：1 字 / 0 字 false，11 字 true', () => {
    const r1 = inspectWorkspaceSourcesPre(path.join(testRoot, 'comment-memory'))
    assert.equal(r1.memoryNotesChars, '短注释正文'.length)
    assert.equal(r1.hasMemoryNotes, false)
    assert.equal(r1.hasAnyMigratableContent, false)

    const r2 = inspectWorkspaceSourcesPre(path.join(testRoot, 'comment-only'))
    assert.equal(r2.memoryNotesChars, 0)
    assert.equal(r2.hasMemoryNotes, false)
    assert.equal(r2.hasAnyMigratableContent, false)

    const r3 = inspectWorkspaceSourcesPre(path.join(testRoot, 'comment-threshold'))
    assert.equal(r3.memoryNotesChars, '十一字约定内容测试甲乙'.length)
    assert.ok(r3.memoryNotesChars > 10 && r3.hasMemoryNotes === true)
    assert.equal(r3.hasAnyMigratableContent, true)
  })

  // Case 7: 单篇超大账本只读前 512 KiB
  const bigLedger = 'x'.repeat(600 * 1024) // 600 KiB ASCII
  writeFile('big-ledger/handoff/handoff-20261101-000000-big.md', bigLedger)
  check('S2-7 超大旧账本 ledgerChars 封顶为前 512 KiB（ASCII 精确等于 512*1024）', () => {
    const r = inspectWorkspaceSourcesPre(path.join(testRoot, 'big-ledger'))
    assertShape(r, 'big-ledger')
    assert.equal(r.ledgerCount, 1)
    assert.equal(r.ledgerChars, 512 * 1024)
  })

  console.log('')
  console.log('[S3] 负路径与零副作用（不抛异常、不创建目录、不改任何文件）')
  writeFile('a-plain-file.txt', 'not a directory')
  writeFile('symlink-target/MEMORY.md', '这是链接目标里的长期项目约定，不能被工作区预检跟随读取。')
  writeFile('symlink-target/2026-12-12.md', '链接目标里的日期日志。')
  writeFile('symlink-target/handoff/PLAN.md', '# 链接目标白板\n')
  writeFile('symlink-target/handoff/handoff-20261212-120000-link.md', '链接目标里的旧账本。')
  mkdirRel('symlink-file-workspace')
  mkdirRel('symlink-handoff-workspace')
  const symlinkReady = { file: false, handoff: false, root: false }
  try {
    fs.symlinkSync(path.join(testRoot, 'symlink-target', 'MEMORY.md'), path.join(testRoot, 'symlink-file-workspace', 'MEMORY.md'), 'file')
    fs.symlinkSync(path.join(testRoot, 'symlink-target', '2026-12-12.md'), path.join(testRoot, 'symlink-file-workspace', '2026-12-12.md'), 'file')
    symlinkReady.file = true
  } catch (_) {}
  try {
    fs.symlinkSync(path.join(testRoot, 'symlink-target', 'handoff'), path.join(testRoot, 'symlink-handoff-workspace', 'handoff'), 'dir')
    symlinkReady.handoff = true
  } catch (_) {}
  try {
    fs.symlinkSync(path.join(testRoot, 'symlink-target'), path.join(testRoot, 'symlink-root-workspace'), 'dir')
    symlinkReady.root = true
  } catch (_) {}
  const beforeSnap = snapshotTree(testRoot)
  check('S3-1 缺失目录返回全零值且不创建该目录', () => {
    const missing = path.join(testRoot, 'no-such-dir-xyz-123')
    const r = inspectWorkspaceSourcesPre(missing)
    assertShape(r, 'missing')
    assert.equal(r.projectDir, path.resolve(missing))
    assert.equal(r.hasAnyMigratableContent, false)
    assert.equal(r.planChars + r.logCount + r.logChars + r.memoryNotesChars + r.ledgerCount + r.ledgerChars, 0)
    assert.equal(fs.existsSync(missing), false, 'inspect 不得创建缺失目录')
  })
  check('S3-2 undefined / null / 空串 / 纯空格 / 非字符串入参安全返回零值', () => {
    for (const bad of [undefined, null, '', '   \t\n ', 0, 123, false, true, {}, [], Symbol('x')]) {
      const r = inspectWorkspaceSourcesPre(bad)
      assertShape(r, 'bad-input')
      assert.equal(r.hasAnyMigratableContent, false)
      assert.equal(r.planChars, 0)
      assert.equal(r.logCount, 0)
      assert.equal(r.ledgerCount, 0)
      assert.equal(r.memoryNotesChars, 0)
      assert.equal(typeof r.summaryLine, 'string')
    }
  })
  check('S3-3 传入普通文件路径作为 projectDir 也不抛异常', () => {
    const fileAsDir = path.join(testRoot, 'a-plain-file.txt')
    const r = inspectWorkspaceSourcesPre(fileAsDir)
    assertShape(r, 'file-as-dir')
    assert.equal(r.hasAnyMigratableContent, false)
  })
  if (symlinkReady.file) {
    check('S3-4 文件符号链接不计数、不跟随读取', () => {
      const r = inspectWorkspaceSourcesPre(path.join(testRoot, 'symlink-file-workspace'))
      assertShape(r, 'symlink-file-workspace')
      assert.equal(r.memoryNotesChars, 0)
      assert.equal(r.logCount, 0)
      assert.equal(r.hasAnyMigratableContent, false)
    })
  } else {
    console.log('  SKIP S3-4 当前平台未授予文件符号链接创建能力')
  }
  if (symlinkReady.handoff) {
    check('S3-5 handoff 目录符号链接不跟随读取 PLAN 或账本', () => {
      const r = inspectWorkspaceSourcesPre(path.join(testRoot, 'symlink-handoff-workspace'))
      assertShape(r, 'symlink-handoff-workspace')
      assert.equal(r.hasPlan, false)
      assert.equal(r.planChars, 0)
      assert.equal(r.ledgerCount, 0)
      assert.equal(r.ledgerChars, 0)
      assert.equal(r.hasAnyMigratableContent, false)
    })
  } else {
    console.log('  SKIP S3-5 当前平台未授予目录符号链接创建能力')
  }
  if (symlinkReady.root) {
    check('S3-6 projectDir 符号链接安全返回零值', () => {
      const r = inspectWorkspaceSourcesPre(path.join(testRoot, 'symlink-root-workspace'))
      assertShape(r, 'symlink-root-workspace')
      assert.equal(r.hasAnyMigratableContent, false)
      assert.equal(r.planChars + r.logCount + r.logChars + r.memoryNotesChars + r.ledgerCount + r.ledgerChars, 0)
    })
  } else {
    console.log('  SKIP S3-6 当前平台未授予目录符号链接创建能力')
  }
  check('S3-7 buildMigrationSourceGuidePre 对 null/undefined/缺字段/脏类型/超大数值容错且 <=900', () => {
    const inputs = [
      undefined, null, '', 0, false, 'string', 42, [],
      {}, { hasMemoryNotes: true }, { ledgerCount: 5 }, { ledgerCount: 0, logCount: 12, hasPlan: true },
      { hasMemoryNotes: false, ledgerCount: 0, logCount: 0 },
      { hasMemoryNotes: 'yes', ledgerCount: '12', logCount: 'abc', memoryNotesChars: 'NaN' },
      { hasMemoryNotes: true, ledgerCount: 999999999, logCount: 999999999, memoryNotesChars: 888888888 },
      { hasMemoryNotes: true, ledgerCount: -3, logCount: -5, memoryNotesChars: -10 },
      { get ledgerCount() { throw new Error('getter bomb') } },
    ]
    for (const inp of inputs) {
      const g = buildMigrationSourceGuidePre(inp)
      assert.equal(typeof g, 'string')
      assert.ok(g.length > 0 && g.length <= 900, 'guide length out of (0,900]: ' + g.length)
      assert.ok(g.includes('不删') && g.includes('不移'), 'guide 必须含原件不删不移纪律')
      assert.ok(g.includes('fromEvents=true') || g.includes('fromEvents'), 'guide 必须说明 fromEvents 重绘')
    }
    const both = buildMigrationSourceGuidePre({ hasMemoryNotes: true, memoryNotesChars: 500, ledgerCount: 42, logCount: 0 })
    assert.ok(both.length <= 900, '组合指引也应 <=900，实测 ' + both.length)
    assert.ok(both.includes('共 42 篇') && both.includes("memory_note(kind='note',action='append'") && both.includes("memory_read(kind='notes'"))
  })
  check('S3-8 只读零副作用：所有 inspect/guide 调用前后 fixture 目录文件 size+mtime+内容完全一致', () => {
    // 再全量扫一遍所有合法 fixture 目录
    for (const name of fs.readdirSync(testRoot)) {
      const p = path.join(testRoot, name)
      if (fs.statSync(p).isDirectory()) {
        inspectWorkspaceSourcesPre(p)
        buildMigrationSourceGuidePre(inspectWorkspaceSourcesPre(p))
      }
    }
    assert.deepEqual(snapshotTree(testRoot), beforeSnap)
  })

  console.log('')
  console.log('[S4] 提示词导出、fixture byte-equal、§2b 新政策与安全边界')
  const FIXTURE_BUF = fs.readFileSync(FIXTURE_PATH)
  check('S4-1 导出符号完全不变', () => {
    assert.deepEqual(Object.keys(MP_DEFAULT).sort(), ['MEMORY_BASIS_MIGRATION_PROMPT', 'MEMORY_BASIS_MIGRATION_PROMPT_CHARS'])
    assert.equal(MP_DEFAULT.MEMORY_BASIS_MIGRATION_PROMPT, MEMORY_BASIS_MIGRATION_PROMPT)
    assert.equal(MP_DEFAULT.MEMORY_BASIS_MIGRATION_PROMPT_CHARS, MEMORY_BASIS_MIGRATION_PROMPT_CHARS)
  })
  check('S4-2 prompt 与 fixture 逐字节相等（Buffer.compare === 0）且 CHARS === .length', () => {
    const P_BUF = Buffer.from(MEMORY_BASIS_MIGRATION_PROMPT, 'utf8')
    assert.equal(Buffer.compare(P_BUF, FIXTURE_BUF), 0, 'prompt 与 fixture byte 不一致')
    assert.equal(MEMORY_BASIS_MIGRATION_PROMPT_CHARS, MEMORY_BASIS_MIGRATION_PROMPT.length)
    assert.equal(MEMORY_BASIS_MIGRATION_PROMPT.includes('\r'), false, '换行统一 LF')
  })
  check('S4-3 标题 v7、节标题 ## 0 到 ## 10 完整、长度 < 15000', () => {
    assert.ok(MEMORY_BASIS_MIGRATION_PROMPT.startsWith('# 记忆迁移 · 执行手册（v7 产出新白板）\n'))
    for (const k of ['## 0 ', '## 1 ', '## 2 ', '## 3 ', '## 4 ', '## 5 ', '## 6 ', '## 7 ', '## 8 ', '## 9 ', '## 10 ', '## 2b ', '## 2c ']) {
      assert.ok(MEMORY_BASIS_MIGRATION_PROMPT.includes(k), '缺少节标题 ' + k)
    }
    assert.ok(MEMORY_BASIS_MIGRATION_PROMPT.length < 15000, '长度必须 <15000，实测 ' + MEMORY_BASIS_MIGRATION_PROMPT.length)
  })
  check('S4-4 安全边界保留：同意已取得 / 没有提问通道 / 不乱猜归属 / 来源去重 / manifest 范围约束', () => {
    const P = MEMORY_BASIS_MIGRATION_PROMPT
    for (const k of ['同意已取得', '没有提问通道', '判据', 'WORKSPACE-MANIFEST', '不要自己再扫', 'members', 'rationale', 'authorResponse', '派子代理（你自己就是）', "memory_status({op:'upgrade-done'})"]) {
      assert.ok(P.includes(k), '缺少安全边界关键词 ' + k)
    }
    assert.ok(P.indexOf('必须先问用户') < 0, '严禁出现「必须先问用户」')
    assert.ok(/来源去重|去重/.test(P), '保留来源去重说明')
    assert.ok(P.includes('不乱猜归属') && P.includes('不造空壳事件'), '显式保留不乱猜归属/不造壳纪律')
    assert.ok(P.includes('同一个区全程用同一串值') || P.includes('照抄清单表格'), '保留 workspace 归属不串库纪律')
    assert.ok(P.includes('不在本次范围') || P.includes('清单') && P.includes('全部边界'), '保留 manifest 工作区范围约束')
  })
  check('S4-5 §2b 来源政策：默认 PLAN + root 日期日志 + MEMORY.md，项目约定走 note append，有界账本抽取', () => {
    const P = MEMORY_BASIS_MIGRATION_PROMPT
    const a = P.indexOf('## 2b · ')
    const b = P.indexOf('## 2c · ')
    assert.ok(a >= 0 && b > a)
    const s2b = P.slice(a, b)
    assert.ok(s2b.includes('MEMORY.md'), '§2b 含 MEMORY.md')
    assert.ok(s2b.includes('handoff/PLAN.md'), '§2b 含 PLAN.md')
    assert.ok(s2b.includes('YYYY-MM-DD.md') && s2b.includes('第一层') && s2b.includes('不在 `handoff/` 下'), '§2b 明确根层日期日志而非 handoff 下')
    assert.ok(s2b.includes("memory_note(kind='note', action='append'"), '§2b 长期约定走 memory_note kind=note action=append')
    assert.ok(s2b.includes('项目笔记层'), '§2b 说明保留到项目笔记层而非只塞任务事件')
    assert.ok(s2b.includes('80 行') && s2b.includes('2500'), '§2b 有界抽取上限（80 行 / 2500 字符）')
    for (const k of ['## 目标', '## 任务状态', '## 进度与下一步', '只读脚本', '分批', 'memory_event', 'quoteRef', 'members']) {
      assert.ok(s2b.includes(k), '§2b 缺少账本抽取要素 ' + k)
    }
    assert.ok(/禁止[^。\n]*全量|严禁[^。\n]*全量/.test(s2b), '§2b 明确禁止全量无界读取')
    assert.ok(s2b.includes('原件') && s2b.includes('不删') && s2b.includes('不移') && s2b.includes('不改写'), '§2b 明确原件不删不移不改写')
    assert.ok(s2b.includes('提取事实进事件库') && s2b.includes('fromEvents=true'), '§2b 明确迁移=提取事实进事件库+fromEvents 重绘')
  })
  check('S4-6 §2b 旧无条件禁止指令与旧表格行消失；「不读、不归组、不建事件」只存在于日志充分且事件已覆盖的条件句', () => {
    const P = MEMORY_BASIS_MIGRATION_PROMPT
    const a = P.indexOf('## 2b · ')
    const b = P.indexOf('## 2c · ')
    const s2b = P.slice(a, b)
    for (const oldCmd of [
      '| 迁移时 | ✅ **只读这个** | ❌ **不读、不归组、不建事件** |',
      '不要 `cat handoff/*.md`',
      '❌ **不读、不归组、不建事件**',
      '✅ **只读这个**',
      '读账本是纯浪费',
    ]) {
      assert.equal(s2b.includes(oldCmd), false, '§2b 不应再含旧指令: ' + oldCmd)
      assert.equal(P.includes(oldCmd), false, '全文不应再含旧指令: ' + oldCmd)
    }
    const phrase = '不读、不归组、不建事件'
    assert.ok(P.includes(phrase), '兼容 v5-p7 K-6 子串仍存在')
    const linesWithPhrase = P.split('\n').filter((ln) => ln.includes(phrase))
    assert.ok(linesWithPhrase.length >= 1)
    for (const ln of linesWithPhrase) {
      assert.ok(ln.includes('日志充分') && ln.includes('已覆盖'), '短语只能出现在「日志充分且事件已覆盖」条件句: ' + ln)
    }
  })
  check('S4-7 第 1 步读取路径与 §2b 新政策一致（含 MEMORY.md 与根层日期日志、只数账本数）', () => {
    const P = MEMORY_BASIS_MIGRATION_PROMPT
    assert.ok(P.includes('echo "=== MEMORY ==="'), '第 1 步 bash 读取 MEMORY.md')
    assert.ok(P.includes('=== LEDGER COUNT ==='), '第 1 步 bash 统计旧账本篇数')
    assert.equal(P.includes('cat "$D/handoff/handoff-'), false, '第 1 步 bash 不全量 cat 账本')
  })
  check('S4-8 白板说明：fromEvents=true 免先 memory_read、自动当前 revision CAS、主动传 expectedRevision 才严校验、自动归档旧 PLAN、事件库非空前提', () => {
    const P = MEMORY_BASIS_MIGRATION_PROMPT
    assert.ok(P.includes("memory_note(kind='plan', fromEvents=true, workspace="), '含带 workspace 的 fromEvents=true 调用')
    for (const k of ['免先', 'memory_read', 'CAS', 'expectedRevision', '自动归档', '事件库为空']) {
      assert.ok(P.includes(k), '白板重绘说明缺少 ' + k)
    }
    assert.ok(P.includes('只有调用方主动传了 `expectedRevision`') || P.includes('只有调用方主动传了'), '说明只有主动传 expectedRevision 才严格比较')
    assert.ok(P.includes('自动读取当前 PLAN.md 的 revision') || P.includes('自动读取当前 PLAN'), '说明服务端自动取当前 revision 作 CAS 基线')
  })
} finally {
  try {
    if (testRoot.startsWith(path.resolve(BASE_DSH_HOME) + path.sep)) {
      fs.rmSync(testRoot, { recursive: true, force: true })
    }
  } catch (e) {
    console.error('cleanup warning: ' + (e && e.message))
  }
}

console.log('')
console.log('[smoke-test-upgrade-source-coverage] ' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail ? 1 : 0)
