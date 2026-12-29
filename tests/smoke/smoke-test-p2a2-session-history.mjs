#!/usr/bin/env node
/**
 * smoke-test-p2a2-session-history.mjs —— P2a 第二批第 1 组：lib/recall/session-history.js 外置验收。
 *
 * 纪律（CR-10）：真 import 新共享模块导出函数 → 真构造临时目录/真引擎实例 → 真调用断言返回值与副作用；
 * 每条关键不变量配「在新模块源码上变异 → 动态 import 变异模块 → 原断言判据必红」反证，绝不改松断言。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createDegradeSinkPre } from '../../lib/degrade.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const MOD_PATH = path.join(ROOT, 'lib', 'recall', 'session-history.js')
const MOD_URL = pathToFileURL(MOD_PATH).href
const MOD_SRC = fs.readFileSync(MOD_PATH, 'utf8')
const IX_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const prevHome = process.env.DSH_HOME

let pass = 0, fail = 0
const ok = (cond, name, extra) => {
  if (cond) { pass++; console.log('  ok - ' + name + (extra === undefined ? '' : ' (' + extra + ')')) }
  else { fail++; console.error('  FAIL - ' + name + (extra === undefined ? '' : ' | 实得 ' + JSON.stringify(extra))) }
}

const {
  searchHandoffCorpusPre, searchSessionHistoryPre, lexicalSessionScanFallbackPre,
} = await import(MOD_URL)

// 在模块源码上做真实文本变异后动态 import（data URL，相对 import 重写为绝对 file URL）
let mutCounter = 0
async function importMutated(needle, repl, label) {
  assert.ok(MOD_SRC.includes(needle), '变异锚必须真实存在: ' + label)
  const src = MOD_SRC.replace(needle, repl)
  assert.notEqual(src, MOD_SRC, '变异后源码必须变化: ' + label)
  const rewritten = src.replace(/from '(\.\.\/[^']+)'/g, (_, rel) => {
    return 'from ' + JSON.stringify(new URL(rel, MOD_URL).href)
  })
  return import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64') + '#' + label + '-' + (mutCounter++))
}

try {
  console.log('=== A. 导出契约、同步契约与无循环依赖 ===')
  ok(typeof searchHandoffCorpusPre === 'function' && searchHandoffCorpusPre.constructor.name === 'AsyncFunction',
    'A1 searchHandoffCorpusPre 导出为 async 函数')
  ok(typeof searchSessionHistoryPre === 'function' && searchSessionHistoryPre.constructor.name === 'AsyncFunction',
    'A2 searchSessionHistoryPre 导出为 async 函数')
  ok(typeof lexicalSessionScanFallbackPre === 'function' && lexicalSessionScanFallbackPre.constructor.name === 'Function',
    'A3 lexicalSessionScanFallbackPre 导出为同步函数（constructor.name === Function，非 AsyncFunction）')
  const codeLines = MOD_SRC.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  ok(!/from\s+['"][^'"]*index\.js['"]/.test(codeLines), 'A4 新模块无任何 import lib/index.js（零循环依赖）')
  ok(IX_SRC.includes("import { searchHandoffCorpusPre, searchSessionHistoryPre, lexicalSessionScanFallbackPre } from './recall/session-history.js'"),
    'A5 index.js 顶部静态 import 共享模块（非懒加载）')
  {
    const ixMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
    const keys = Object.keys(ixMod).sort()
    ok(keys.length === 43, 'A6 lib/index.js ESM 导出符号总数保持 43（实测 ' + keys.length + '）')
    ok(IX_SRC.split('path: API[').length - 1 === 58 && IX_SRC.split('path: API.').length - 1 === 31,
      'A7 index.js 路由词法计数 path: API[ = 58 且 path: API. = 31（合计 89）')
  }

  console.log('=== B. searchHandoffCorpusPre 真 import 行为 + 变异反证 ===')
  const tmpRoot = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || ROOT, 'p2a2-shc-'))
  try {
    const hd = path.join(tmpRoot, 'handoff')
    fs.mkdirSync(path.join(hd, 'archive'), { recursive: true })
    fs.writeFileSync(path.join(hd, 'PLAN.md'), '# 白板\n计划含斑马条纹')
    fs.writeFileSync(path.join(hd, 'handoff-20260906-080001.md'), '# 交接账本\n进度:长颈鹿观测完毕')
    fs.writeFileSync(path.join(hd, 'prev-session-abcd1234-120000.md'), '# 转写\n旧会话里提过企鹅漫步')
    const fake = {
      config: { handoffEnabled: true, boardMode: 'legacy' },
      async readTextSafe(p) { try { return fs.readFileSync(p, 'utf8') } catch (_) { return '' } },
      async listHandoffLedgers(dir) {
        try { return fs.readdirSync(dir).filter(n => /^(?:handoff-|PLAN-)\d{8}-\d{6}/.test(n)).sort().reverse() } catch (_) { return [] }
      },
      async listPrevSessionTranscripts(dir) {
        try { return fs.readdirSync(dir).filter(n => /^prev-session-.*\.md$/.test(n)) } catch (_) { return [] }
      },
    }
    const hits = await searchHandoffCorpusPre.call(fake, ['斑马', '长颈鹿', '企鹅'], 10, { handoffDir: hd, projectDir: tmpRoot })
    const whereAll = hits.map(h => h.where).join('|')
    ok(hits.length >= 3 && whereAll.includes('白板 PLAN.md') && whereAll.includes('交接账本/handoff-20260906-080001.md') && whereAll.includes('旧会话转写/prev-session-abcd1234-120000.md'),
      'B1 searchHandoffCorpusPre 覆盖 PLAN + 账本 + 旧会话转写', whereAll)
    ok(hits.every(h => !h.where.includes('白板归档/')), 'B1b 语料互不串扰（本例 archive 为空，无归档命中）')

    const offFake = Object.assign({}, fake, { config: { handoffEnabled: false } })
    const offRes = await searchHandoffCorpusPre.call(offFake, ['斑马'], 10, { handoffDir: hd, projectDir: tmpRoot })
    ok(Array.isArray(offRes) && offRes.length === 0, 'B2 handoffEnabled=false 返回空数组')

    // 结构化臂（by_tag 倒排优先）
    const fakeGraph = Object.assign({}, fake, {
      config: { handoffEnabled: true, boardMode: 'graph' },
      _loadSidecarIndexPre: async () => ({
        by_tag: { '主题:斑马': ['mem_0123456789abcdef0123456789abcdef'] },
        by_cue: {},
        entries: [{ id: 'mem_0123456789abcdef0123456789abcdef', source: 'plan', section: '目标', preview: '结构化预览' }],
      }),
    })
    const gHits = await searchHandoffCorpusPre.call(fakeGraph, ['斑马'], 10, { handoffDir: hd, projectDir: tmpRoot })
    ok(gHits.length >= 1 && gHits[0].where.startsWith('白板结构化/') && gHits[0].matches[0] === '§目标',
      'B3 graph 档 tag 倒排结构化臂置前且带「白板结构化/」标签', gHits[0] && gHits[0].where)

    // 变异 M1：关闭 handoffEnabled 门控 ⇒ B2 判据必红
    const m1 = await importMutated('if (this.config.handoffEnabled === false) return hits', 'if (false) return hits', 'M1-handoff-gate')
    const m1Res = await m1.searchHandoffCorpusPre.call(offFake, ['斑马'], 10, { handoffDir: hd, projectDir: tmpRoot })
    ok(m1Res.length > 0, 'B4 ★变异反证：删掉 handoffEnabled 门控后「off 返回空」判据必红（变异体返回 ' + m1Res.length + ' 条）')

    // 变异 M2：去掉结构化标签前缀 ⇒ B3 判据必红
    const m2 = await importMutated("where: '白板结构化/' + e.source", "where: '普通/' + e.source", 'M2-graph-label')
    const m2Hits = await m2.searchHandoffCorpusPre.call(fakeGraph, ['斑马'], 10, { handoffDir: hd, projectDir: tmpRoot })
    ok(m2Hits[0].where.startsWith('普通/') && !(m2Hits[0].where.startsWith('白板结构化/') && m2Hits[0].matches[0] === '§目标'),
      'B5 ★变异反证：改掉「白板结构化/」标签后结构化臂断言必红')
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }

  console.log('=== C. searchSessionHistoryPre 分类器真实接线（#476 姿态语义）+ 变异反证 ===')
  {
    const disabledErr = Object.assign(new Error('session query disabled'), { code: 'SESSION_QUERY_SEARCH_DISABLED' })
    const mkH = () => ({
      _sessionQueryFailAt: 0,
      _degradeSink: createDegradeSinkPre(),
      lexicalSessionScanFallback(query, limit, explanation) {
        return lexicalSessionScanFallbackPre.call(this, query, limit, explanation)
      },
    })
    // 无 sessionQuery
    {
      const h = mkH()
      const r = await searchSessionHistoryPre.call(h, 'q', 5)
      ok(Array.isArray(r) && r.length === 0 && /宿主会话检索能力未提供/.test(r.diagnostic || ''),
        'C1 宿主 sessionQuery 缺席 ⇒ 诚实空数组 + diagnostic')
    }
    // disabled（预期部署态）⇒ 0 条 session-search 降级台账
    {
      const h = mkH()
      h._sessionQuery = { searchSessions: async () => { throw disabledErr } }
      const r = await searchSessionHistoryPre.call(h, 'q', 5)
      ok(h._degradeSink.countOf('session-search') === 0, 'C2 ★ disabled 预期姿态**不写** session-search 降级台账（真 import 生效）', h._degradeSink.countOf('session-search'))
      ok(h._sessionQueryFailAt > 0, 'C3 失败后仍写熔断时间戳防反复等待', h._sessionQueryFailAt)
      ok(/disabled|关闭|openAt/i.test(r.diagnostic || ''), 'C4 diagnostic 含分类器给出的可操作提示', r.diagnostic && r.diagnostic.slice(0, 90))

      // 变异 M3：强制 _ssRecord 恒 true ⇒ disabled 也会写台账 ⇒ C2 判据必红
      const m3 = await importMutated(`_ssRecord = (typeof shouldRecordSessionSearchPre === 'function')`, `_ssRecord = true; if (false) _ssRecord = (typeof shouldRecordSessionSearchPre === 'function')`, 'M3-always-record')
      const h2 = mkH()
      h2._sessionQuery = { searchSessions: async () => { throw disabledErr } }
      await m3.searchSessionHistoryPre.call(h2, 'q', 5)
      ok(h2._degradeSink.countOf('session-search') === 1,
        'C5 ★变异反证：强制 _ssRecord=true 后 disabled 产生 1 条台账 ⇒ C2「disabled 0 台账」判据必红')
    }
    // 成功路径自愈清零 + 超时护栏
    {
      const h = mkH()
      h._sessionQueryFailAt = Date.now() - 700000 // 熔断早已到期
      h._sessionQuery = { searchSessions: async () => ({ items: [{ header: { createdAt: 1787125212713, cwd: 'D:/ok' }, bestMatch: { snippet: 'snip' } }] }) }
      const r = await searchSessionHistoryPre.call(h, 'q', 5)
      ok(r.length === 1 && r[0].includes('D:/ok') && h._sessionQueryFailAt === 0, 'C6 宿主正常返回时渲染条目并清零熔断标记')
    }
  }

  console.log('=== D. lexicalSessionScanFallbackPre 同步契约、reasoning 隐私与变异反证 ===')
  {
    const home = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || ROOT, 'p2a2-lex-'))
    const oldHome = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = home
      const dir = path.join(home, 'sessions', '--ws--', 's1')
      fs.mkdirSync(dir, { recursive: true })
      const frames = [
        { type: 'session', id: 's1', createdAt: 1787125212713, cwd: 'D:/scan-proj' },
        { type: 'reasoning', data: { content: '内部推理含绝密推理词ultrasecret思维链' } },
        { type: 'user/message', data: { content: '公开结论包含蓝莓派配方' } },
      ]
      fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(frames.map(f => zstdCompressSync(Buffer.from(JSON.stringify(f) + '\n')))))

      const host = { _degradeSink: createDegradeSinkPre() }
      const rSync = lexicalSessionScanFallbackPre.call(host, '蓝莓派', 8)
      ok(Array.isArray(rSync) && typeof rSync.then === 'undefined' && rSync.length >= 1 && rSync[0].includes('D:/scan-proj'),
        'D1 同步扫描命中 user/message 且返回 Array 非 Promise（兼容 v4 命名）', rSync.length)

      const rReason = lexicalSessionScanFallbackPre.call(host, 'ultrasecret', 8)
      ok(rReason.length === 0, 'D2 ★reasoning/thinking 内部推理帧不参与词法扫描（0 命中）', rReason.length)

      // 变异 M4：删掉 reasoning 过滤 ⇒ 内部推理词被搜出 ⇒ D2 判据必红
      const m4 = await importMutated("if (_ft === 'reasoning' || _ft === 'thinking' || _ft === 'reasoning_content') continue", 'if (false) continue', 'M4-reasoning-leak')
      const host2 = { _degradeSink: createDegradeSinkPre() }
      const m4Res = m4.lexicalSessionScanFallbackPre.call(host2, 'ultrasecret', 8)
      ok(m4Res.length >= 1, 'D3 ★变异反证：去掉 reasoning 过滤后内部推理被搜出 ⇒ D2「推理 0 命中」判据必红', m4Res.length)

      // 薄壳同步契约：Object.create 或直接原型方法调用
      const { MemoryEngine } = await import('../lib/audit-engine.mjs')
      const eng = Object.create(MemoryEngine.prototype)
      eng._degradeSink = createDegradeSinkPre()
      const shellRes = eng.lexicalSessionScanFallback('蓝莓派', 8)
      ok(Array.isArray(shellRes) && typeof shellRes.then === 'undefined' && shellRes.length >= 1 && shellRes.diagnostic === shellRes.at(-1),
        'D4 MemoryEngine.prototype.lexicalSessionScanFallback 同步薄壳真委托且带兜底说明末行')
    } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
      fs.rmSync(home, { recursive: true, force: true })
    }
  }
} finally {
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
}

console.log('\n[P2A2-SESSION-HISTORY] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
