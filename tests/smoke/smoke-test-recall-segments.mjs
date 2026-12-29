#!/usr/bin/env node
/**
 * smoke-test-recall-segments.mjs — P1 无锚点 Markdown 分段器与 seg_ 展开校验测试（CR-10 真执行）。
 * 所有临时目录用 fs.mkdtempSync 建在 C:/Windows/Temp 下并在 finally 清理。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseAnchors } from '../../lib/memory-anchor.js'
import {
  segmentMarkdownItems,
  verifySegmentExpansion,
  extractRawParagraphs,
  computeSegmentId,
  normalizeRelativeSourceRef,
} from '../../lib/recall-segments.js'

let pass = 0
let fail = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  PASS ' + name)
  } catch (err) {
    fail++
    failures.push({ name, error: err })
    console.log('  FAIL ' + name + ': ' + (err && err.message))
  }
}

const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex')
const M1 = '<!-- memory:mem_' + '1a'.repeat(16) + ' -->'
const M2 = '<!-- memory:mem_' + '2b'.repeat(16) + ' -->'
assert.equal(M1, '<!-- memory:mem_1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a -->')

// 构造真实 Markdown：2 个合法锚点段（parseAnchors 可解析出 2 条 anchored 记录）+ 前言无锚点多段 + 纯注释 + 重复段 + superseded 段
const LF_MARKDOWN = [
  '# 顶层笔记标题',
  '',
  '无锚点首段正文，带有独特暗号 UNIQUE-PHRASE-9001。',
  '',
  '<!-- 纯 HTML 注释行：不应生成段落，也不应混进相邻正文 -->',
  '',
  '完全相同的重复段落内容，用来验证出现序号。',
  '',
  '完全相同的重复段落内容，用来验证出现序号。',
  '',
  '<!-- dsh-status: superseded -->',
  '旧方案已被新方案取代，这段正文本身不含注释标记。',
  '',
  '正文里内嵌状态注释的旧条目 <!-- dsh-status: superseded --> 需要剥离注释。',
  '',
  '## 二级子标题',
  '',
  'dsh-status: retracted',
  '已撤回的规则正文，前面一行是纯文本状态标记。',
  '',
  '- 列表项第一条保持完整边界',
  '- 列表项第二条保持完整边界',
  '',
  M1,
  '第一条锚点正文 anchored-secret-AAA，绝不能再生成 seg_。',
  '锚点内续行也不应生成无锚点段。',
  '',
  M2,
  '第二条锚点正文 anchored-secret-BBB，绝不能再生成 seg_。',
  '',
].join('\n')

const CRLF_MARKDOWN = LF_MARKDOWN.replace(/\n/g, '\r\n')

const tmpRoots = []
function makeTempRoot(label) {
  const dir = fs.mkdtempSync(path.join('C:/Windows/Temp', 'dam-seg-' + label + '-'))
  tmpRoots.push(dir)
  return dir
}

try {
  check('parseAnchors 对夹具真实解析出 2 条 anchored 记录', () => {
    const parsed = parseAnchors(Buffer.from(LF_MARKDOWN, 'utf8'))
    const anchored = parsed.records.filter(r => r.kind === 'anchored')
    assert.equal(anchored.length, 2)
    assert.equal(parsed.status, 'clean')
  })

  const rootA = makeTempRoot('rootA')
  const rootB = makeTempRoot('rootB')
  const relPath = path.join('logs', '2026-12-24.md')
  fs.mkdirSync(path.join(rootA, 'logs'), { recursive: true })
  fs.mkdirSync(path.join(rootB, 'logs'), { recursive: true })
  const absA = path.join(rootA, relPath)
  const absB = path.join(rootB, relPath)
  fs.writeFileSync(absA, LF_MARKDOWN, 'utf8')
  fs.writeFileSync(absB, LF_MARKDOWN, 'utf8')

  const baseOpts = { sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA }
  const base = segmentMarkdownItems(LF_MARKDOWN, baseOpts)

  check('返回结构包含 items / anchoredByteSpans / diagnostics 数组', () => {
    assert.ok(Array.isArray(base.items))
    assert.ok(Array.isArray(base.anchoredByteSpans))
    assert.ok(Array.isArray(base.diagnostics))
    assert.equal(base.anchoredByteSpans.length, 2)
  })

  check('锚点块内正文不生成任何无锚点 seg_ 条目（防双重计数）', () => {
    for (const it of base.items) {
      assert.ok(!it.text.includes('anchored-secret-AAA'), '锚点1泄漏: ' + it.text)
      assert.ok(!it.text.includes('anchored-secret-BBB'), '锚点2泄漏: ' + it.text)
      assert.ok(!it.text.includes('锚点内续行'), '锚点续行泄漏: ' + it.text)
      assert.ok(!it.text.includes('memory:mem_'), 'marker 混入正文: ' + it.text)
    }
    for (const span of base.anchoredByteSpans) {
      assert.match(span.memoryId, /^mem_[0-9a-f]{32}$/)
      assert.ok(span.lineEnd >= span.lineStart)
      assert.ok(span.byteEnd > span.byteStart)
    }
  })

  check('每个无锚点 item 字段齐全、itemId 为 seg_<16hex>、status 合法', () => {
    assert.ok(base.items.length >= 7, '期望至少 7 个无锚点段，实得 ' + base.items.length)
    const ids = new Set()
    for (const it of base.items) {
      assert.match(it.itemId, /^seg_[0-9a-f]{16}$/)
      assert.equal(it.kind, 'segment')
      assert.equal(typeof it.text, 'string')
      assert.equal(it.lexicalText, it.text)
      assert.ok(it.lineStart >= 1 && it.lineEnd >= it.lineStart)
      assert.ok(it.byteStart >= 0 && it.byteEnd > it.byteStart)
      assert.ok(Array.isArray(it.headingPath))
      assert.match(it.contentHash, /^[0-9a-f]{64}$/)
      assert.equal(it.sourceId, 'S-LOG')
      assert.equal(it.sourceRef, relPath)
      assert.ok(['current', 'superseded', 'retracted'].includes(it.status))
      ids.add(it.itemId)
    }
    assert.equal(ids.size, base.items.length, '所有 itemId 应互不重复')
  })

  check('原始输入 UTF-8 Buffer.subarray(byteStart, byteEnd) 切片非空且对应该段文字（无 CRLF 错位）', () => {
    const rawBuf = Buffer.from(LF_MARKDOWN, 'utf8')
    for (const it of base.items) {
      const slice = rawBuf.subarray(it.byteStart, it.byteEnd).toString('utf8')
      assert.ok(slice.length > 0)
      // 切片按行边界截取，段内行中注释属于同一行字节；验证切片剥除 HTML 注释后正文一致且不串相邻段落
      const stripped = slice.replace(/<!--[\s\S]*?-->/g, ' ').replace(/[ \t]{2,}/g, ' ').replace(/\s+\n/g, '\n').trim()
      assert.equal(stripped, it.text, '切片剥离注释后与 item.text 不一致')
      // 行号校验：切片恰对应 lineStart..lineEnd 这几行
      const expectedLines = LF_MARKDOWN.split('\n').slice(it.lineStart - 1, it.lineEnd).join('\n')
      assert.equal(slice, expectedLines, '字节区间没有精确对应 lineStart..lineEnd 的原始字节')
    }
  })

  check('CRLF 原文：行号与 LF 一致、itemId 不变、原始字节切片不含错位', () => {
    const crlfRes = segmentMarkdownItems(CRLF_MARKDOWN, baseOpts)
    assert.equal(crlfRes.items.length, base.items.length)
    const crlfBuf = Buffer.from(CRLF_MARKDOWN, 'utf8')
    for (let i = 0; i < base.items.length; i++) {
      const a = base.items[i]
      const b = crlfRes.items[i]
      assert.equal(b.itemId, a.itemId)
      assert.equal(b.lineStart, a.lineStart)
      assert.equal(b.lineEnd, a.lineEnd)
      const slice = crlfBuf.subarray(b.byteStart, b.byteEnd).toString('utf8')
      const expectedLines = CRLF_MARKDOWN.split('\r\n').slice(b.lineStart - 1, b.lineEnd).join('\r\n')
      assert.equal(slice, expectedLines, 'CRLF 字节区间与行区间不精确对应')
    }
  })

  check('纯 HTML 注释行不生成段落且不混入相邻正文 text', () => {
    for (const it of base.items) {
      assert.ok(!it.text.includes('纯 HTML 注释行'))
      assert.ok(!it.text.includes('<!--'))
    }
  })

  check('完全相同段落出现两次生成两个不同 itemId（duplicateOccurrence 0 与 1）', () => {
    const dupText = '完全相同的重复段落内容，用来验证出现序号。'
    const dups = base.items.filter(i => i.text === dupText)
    assert.equal(dups.length, 2)
    assert.notEqual(dups[0].itemId, dups[1].itemId)
    assert.equal(dups[0].contentHash, dups[1].contentHash)
    assert.deepEqual(dups[0].headingPath, dups[1].headingPath)
    assert.equal(dups[0].contentHash, sha256(dupText.normalize('NFC')))
    // 用公式独立复算 duplicateOccurrence = 0 与 1
    const id0 = computeSegmentId({ sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, headingPath: dups[0].headingPath, contentHash: dups[0].contentHash, duplicateOccurrence: 0 })
    const id1 = computeSegmentId({ sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, headingPath: dups[0].headingPath, contentHash: dups[0].contentHash, duplicateOccurrence: 1 })
    assert.equal(dups[0].itemId, id0)
    assert.equal(dups[1].itemId, id1)
  })

  check('同文件重跑 itemId 完全一致', () => {
    const again = segmentMarkdownItems(LF_MARKDOWN, baseOpts)
    assert.deepEqual(again.items.map(i => i.itemId), base.items.map(i => i.itemId))
  })

  check('移动到另一个临时 rootDir 下相同相对路径时 itemId 完全一致且不含盘符/绝对目录', () => {
    const fromAbsB = segmentMarkdownItems(LF_MARKDOWN, { sourceId: 'S-LOG', sourceRef: absB, rootDir: rootB })
    const fromRelB = segmentMarkdownItems(LF_MARKDOWN, { sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootB })
    assert.deepEqual(fromAbsB.items.map(i => i.itemId), base.items.map(i => i.itemId))
    assert.deepEqual(fromRelB.items.map(i => i.itemId), base.items.map(i => i.itemId))
    const normAbsA = normalizeRelativeSourceRef(absA, rootA)
    assert.equal(normAbsA, 'logs/2026-12-24.md')
    assert.ok(!normAbsA.includes(':'))
    // 绝对路径传绝对路径但 rootDir 不同且不在 rootDir 内时也不把盘符放进 hash 源串
    const normOutside = normalizeRelativeSourceRef('C:\\Users\\Someone\\secret\\note.md', rootA)
    assert.ok(!normOutside.includes(':'), '不应残留盘符: ' + normOutside)
  })

  check('status 识别：紧邻上一行 HTML 注释、段内注释、行首 dsh-status: 文本标记均生效且不混入 text', () => {
    const sup1 = base.items.find(i => i.text === '旧方案已被新方案取代，这段正文本身不含注释标记。')
    assert.ok(sup1, '未找到 superseded 段落 1')
    assert.equal(sup1.status, 'superseded')
    const sup2 = base.items.find(i => i.text.includes('正文里内嵌状态注释的旧条目'))
    assert.ok(sup2, '未找到 superseded 段落 2')
    assert.equal(sup2.status, 'superseded')
    assert.ok(!sup2.text.includes('dsh-status'))
    const ret = base.items.find(i => i.text.includes('已撤回的规则正文'))
    assert.ok(ret, '未找到 retracted 段落')
    assert.equal(ret.status, 'retracted')
    assert.ok(!ret.text.includes('dsh-status'))
    const normal = base.items.find(i => i.text.includes('UNIQUE-PHRASE-9001'))
    assert.equal(normal.status, 'current')
    assert.deepEqual(normal.headingPath, ['顶层笔记标题'])
    const listItems = base.items.find(i => i.text.includes('列表项第一条'))
    assert.ok(listItems.text.includes('列表项第二条'), '同一列表块应保留在一起')
    assert.deepEqual(listItems.headingPath, ['顶层笔记标题', '二级子标题'])
  })

  check('headingPath 维护多级标题栈并按层级弹栈', () => {
    const md = '# A\n\n段A\n\n## B\n\n段B\n\n### C\n\n段C\n\n## D\n\n段D\n'
    const { items } = segmentMarkdownItems(md, { sourceId: 'S-LOG', sourceRef: 'h.md', rootDir: rootA })
    const byText = t => items.find(i => i.text === t).headingPath
    assert.deepEqual(byText('段A'), ['A'])
    assert.deepEqual(byText('段B'), ['A', 'B'])
    assert.deepEqual(byText('段C'), ['A', 'B', 'C'])
    assert.deepEqual(byText('段D'), ['A', 'D'])
  })

  check('单段超 2000 字符时优先在换行处切块，每块 <= 2000 字符且字节区间精确', () => {
    const line = '甲'.repeat(99) // 每行 99 字符（297 字节）
    const md = '## 长段\n\n' + Array.from({ length: 25 }, () => line).join('\n') + '\n\n收尾短段\n'
    const { items } = segmentMarkdownItems(md, { sourceId: 'S-LOG', sourceRef: 'long.md', rootDir: rootA })
    const longChunks = items.filter(i => i.text.startsWith(line.slice(0, 20)))
    assert.ok(longChunks.length >= 2, '长段应被切为至少 2 块，实际 ' + longChunks.length)
    const rawBuf = Buffer.from(md, 'utf8')
    assert.ok(longChunks.some(ch => ch.text.length > 1900), '第一块应接近 2000 字符上限')
    for (const ch of longChunks) {
      assert.ok(ch.text.length <= 2000)
      assert.ok(ch.text.length >= 450)
      const slice = rawBuf.subarray(ch.byteStart, ch.byteEnd).toString('utf8')
      assert.equal(slice.replace(/\r\n/g, '\n'), ch.text)
    }
    assert.ok(items.some(i => i.text === '收尾短段'))
  })

  check('verifySegmentExpansion：原段返回 ok:true，改正文一字后返回 source-stale（不传/传 expectedContentHash 均覆盖）', () => {
    const target = base.items.find(i => i.text.includes('UNIQUE-PHRASE-9001'))
    // 方式 1：传 expectedContentHash（无需 sourceId/sourceRef）
    const ok1 = verifySegmentExpansion({ itemId: target.itemId, text: LF_MARKDOWN, expectedContentHash: target.contentHash })
    assert.equal(ok1.ok, true)
    assert.equal(ok1.text, target.text)
    // 方式 2：传 sourceId/sourceRef 精确重算 itemId（与 segmentMarkdownItems 完全一致）
    const ok2 = verifySegmentExpansion({ itemId: target.itemId, sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, text: LF_MARKDOWN, expectedContentHash: target.contentHash })
    assert.equal(ok2.ok, true)
    assert.equal(ok2.text, target.text)
    const ok2NoHash = verifySegmentExpansion({ itemId: target.itemId, sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, text: LF_MARKDOWN })
    assert.equal(ok2NoHash.ok, true)

    // 负路径：正文改一个字
    const mutated = LF_MARKDOWN.replace('UNIQUE-PHRASE-9001', 'UNIQUE-PHRASE-9002')
    assert.notEqual(mutated, LF_MARKDOWN)
    const stale1 = verifySegmentExpansion({ itemId: target.itemId, text: mutated, expectedContentHash: target.contentHash })
    assert.deepEqual(stale1, { ok: false, code: 'source-stale' })
    const stale2 = verifySegmentExpansion({ itemId: target.itemId, sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, text: mutated, expectedContentHash: target.contentHash })
    assert.deepEqual(stale2, { ok: false, code: 'source-stale' })
    const stale3 = verifySegmentExpansion({ itemId: target.itemId, sourceId: 'S-LOG', sourceRef: relPath, rootDir: rootA, text: mutated })
    assert.deepEqual(stale3, { ok: false, code: 'source-stale' })
    // 负路径：错误 expectedContentHash / 空输入
    const stale4 = verifySegmentExpansion({ itemId: target.itemId, text: LF_MARKDOWN, expectedContentHash: '0'.repeat(64) })
    assert.equal(stale4.ok, false)
    assert.equal(stale4.code, 'source-stale')
    assert.equal(verifySegmentExpansion({}).code, 'source-stale')
  })

  check('extractRawParagraphs 纯按文本提取候选段落（含 contentHash、headingPath、duplicateOccurrence）', () => {
    const raws = extractRawParagraphs(LF_MARKDOWN)
    assert.ok(raws.length >= 7)
    for (const r of raws) {
      assert.equal(typeof r.text, 'string')
      assert.match(r.contentHash, /^[0-9a-f]{64}$/)
      assert.ok(Array.isArray(r.headingPath))
      assert.equal(typeof r.duplicateOccurrence, 'number')
    }
    const rawOnly = extractRawParagraphs('孤立段落甲\n\n孤立段落乙')
    assert.equal(rawOnly.length, 2)
  })

  check('无锚点 Markdown（0 个 mem_ 标记）全部生成段落，anchoredByteSpans 为空', () => {
    const plain = '# 反思 2026-12-24\n\n第一段反思内容。\n\n第二段反思内容。\n'
    const res = segmentMarkdownItems(plain, { sourceId: 'S-REFLECT', sourceRef: 'reflections/2026-12-24.md', rootDir: rootA })
    assert.equal(res.items.length, 2)
    assert.equal(res.anchoredByteSpans.length, 0)
    assert.equal(parseAnchors(Buffer.from(plain, 'utf8')).records[0].kind, 'legacy')
  })

  check('多行 HTML 注释块内部文字不生成段落，注释后正文正常识别', () => {
    const md = '<!-- 注释开始\n注释里的隐藏内容不应出现\n注释结束 -->\n\n真实可见段落正文。\n'
    const { items } = segmentMarkdownItems(md, { sourceId: 'S-LOG', sourceRef: 'c.md', rootDir: rootA })
    assert.equal(items.length, 1)
    assert.equal(items[0].text, '真实可见段落正文。')
  })

  check('负路径：空文本 / 纯空白 / 纯注释 / 非法输入不抛异常且返回空 items', () => {
    for (const bad of ['', '   \n\n  ', '<!-- 只有注释 -->\n', null, undefined]) {
      const res = segmentMarkdownItems(bad, { sourceId: 'S-LOG', sourceRef: 'x.md', rootDir: rootA })
      assert.equal(res.items.length, 0, '输入不应产生 item: ' + String(bad))
      assert.ok(Array.isArray(res.diagnostics))
    }
  })

  console.log('\nsmoke-test-recall-segments: PASS=' + pass + ' FAIL=' + fail)
  if (fail > 0) {
    process.exitCode = 1
  }
} finally {
  for (const dir of tmpRoots) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}
