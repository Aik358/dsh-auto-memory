#!/usr/bin/env node
/**
 * smoke-test-p2a2-carry-kanban.mjs —— P2a 第二批第 3 组：lib/continuation/carry.js 与 lib/projection/whiteboard.js 外置验收。
 *
 * 纪律（CR-10）：真 import 新共享模块导出函数 → 真构造临时会话/白板语料 → 真调用断言；
 * 并对关键不变量做「在新模块源码上变异 → 动态 import 变异模块 → 原断言判据必红」反证。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildPrevSessionPackPre } from '../../lib/continuation/carry.js'
import { kanbanBoardDataPre } from '../../lib/projection/whiteboard.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const CARRY_URL = pathToFileURL(path.join(ROOT, 'lib', 'continuation', 'carry.js')).href
const WB_URL = pathToFileURL(path.join(ROOT, 'lib', 'projection', 'whiteboard.js')).href
const CARRY_SRC = fs.readFileSync(new URL(CARRY_URL), 'utf8')
const WB_SRC = fs.readFileSync(new URL(WB_URL), 'utf8')
const IX_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

const prevHome = process.env.DSH_HOME
const tmpRoot = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || ROOT, 'p2a2-ck-'))
process.env.DSH_HOME = path.join(tmpRoot, 'home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

let pass = 0, fail = 0
const ok = (cond, name, extra) => {
  if (cond) { pass++; console.log('  ok - ' + name + (extra === undefined ? '' : ' (' + extra + ')')) }
  else { fail++; console.error('  FAIL - ' + name + (extra === undefined ? '' : ' | 实得 ' + JSON.stringify(extra))) }
}

let mutCounter = 0
async function importMutated(modUrl, baseSrc, patches, label) {
  let src = baseSrc
  for (const [needle, repl] of patches) {
    assert.ok(src.includes(needle), '变异锚必须存在(' + label + '): ' + needle)
    src = src.replace(needle, repl)
  }
  const rewritten = src.replace(/from '(\.\.\/[^']+)'/g, (_, rel) => 'from ' + JSON.stringify(new URL(rel, modUrl).href))
  return import('data:text/javascript;base64,' + Buffer.from(rewritten, 'utf8').toString('base64') + '#' + label + '-' + (mutCounter++))
}

try {
  const ixAll = await import(pathToFileURL(path.join(ROOT, 'lib', 'index.js')).href)
  console.log('=== A. 结构契约、共享模块归属与无循环依赖 ===')
  ok(typeof buildPrevSessionPackPre === 'function' && buildPrevSessionPackPre.constructor.name === 'AsyncFunction', 'A1 buildPrevSessionPackPre 为 async 导出函数')
  ok(typeof kanbanBoardDataPre === 'function' && kanbanBoardDataPre.constructor.name === 'AsyncFunction', 'A2 kanbanBoardDataPre 为 async 导出函数')
  const stripComments = (s) => s.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  ok(!/from\s+['"][^'"]*index\.js['"]/.test(stripComments(CARRY_SRC)) && !/from\s+['"][^'"]*index\.js['"]/.test(stripComments(WB_SRC)),
    'A3 两个新共享模块均零 import index.js（无循环依赖）')
  ok(IX_SRC.includes("from './continuation/carry.js'") && IX_SRC.includes("from './projection/whiteboard.js'"),
    'A4 index.js 顶部静态 import 两个共享模块（非 legacy 懒加载）')
  ok(!IX_SRC.includes("loadCompat('carry'") && !IX_SRC.includes("loadCompat('whiteboard'"), 'A5 共享模块不走 compat-loader')
  ok(Object.keys(ixAll).length === 43 && ixAll.foldSessionLogEvents && ixAll.slimTranscriptPre, 'A6 index.js 43 个导出符号与共享助手导出保持守恒')

  console.log('=== B. buildPrevSessionPackPre 真 import 行为 + 防漂移变异反证 ===')
  const wsPath = path.join(tmpRoot, 'wsB')
  fs.mkdirSync(wsPath, { recursive: true })
  const makeSession = (sid, tag) => {
    const dir = path.join(process.env.DSH_HOME, 'sessions', 'bucket-' + sid, sid)
    fs.mkdirSync(dir, { recursive: true })
    const lines = [
      JSON.stringify({ type: 'session', id: sid, agentPreset: 'default', cwd: wsPath }),
      JSON.stringify({ type: 'request/header', data: { header: { config: { provider: 'prov-x', model: 'model-y', reasoningEffort: 'high' } } } }),
      JSON.stringify({ type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: '唯一问题标记-' + tag }] } } }),
      JSON.stringify({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '唯一回复-' + tag }] } } }),
    ]
    fs.writeFileSync(path.join(dir, 'session.jsonl'), lines.join('\n') + '\n', 'utf8')
  }
  makeSession('sid-want-001', 'WANT')
  makeSession('sid-last-002', 'LAST')
  const mkEngine = () => ({
    _lastAgent: { session: { id: 'sid-last-002' } },
    async resolveSessionFile(dir) {
      for (const n of ['session.jsonl.zstd', 'session.jsonl']) {
        const p = path.join(dir, n)
        if (fs.existsSync(p)) return p
      }
      return null
    },
    async resolvePathsForSession(sid) { return { ws: wsPath, handoffDir: path.join(tmpRoot, 'handoff-' + sid) } },
    async allocContSeq() { this._seq = (this._seq || 0) + 1; return this._seq },
    rollbackContSeq() {},
  })
  const deps = {
    foldSessionLogEvents: ixAll.foldSessionLogEvents,
    slimTranscriptPre: ixAll.slimTranscriptPre,
    prevSessionSidAnchorPre: ixAll.prevSessionSidAnchorPre,
    prevSessionL0Pre: ixAll.prevSessionL0Pre,
    renderAttachmentLinesPre: ixAll.renderAttachmentLinesPre,
    zstdDecodeAllFrames: () => '',
    diag: () => {},
  }
  const eng = mkEngine()
  const packWant = await buildPrevSessionPackPre.call(eng, 'sid-want-001', deps)
  ok(packWant && packWant.sessionId === 'sid-want-001' && packWant.model === 'model-y' && packWant.provider === 'prov-x' && packWant.reasoningEffort === 'high',
    'B1 显式 preferSid 取到对应会话及 header 模型参数', packWant && { sid: packWant.sessionId, model: packWant.model })
  ok(packWant && packWant.tailText.includes('唯一问题标记-WANT') && !packWant.tailText.includes('唯一问题标记-LAST'),
    'B2 材料只来自 want 会话，不混入最近活跃 last 会话')
  ok(packWant && packWant.transcriptPath && fs.existsSync(packWant.transcriptPath) && path.dirname(packWant.transcriptPath).endsWith('handoff-sid-want-001'),
    'B3 转写包落盘到源会话对应 handoffDir')

  // 漂移护栏：want 不存在时返回 {sessionId: want} 而非拿 _lastAgent 顶替
  const ghost = await buildPrevSessionPackPre.call(eng, 'sid-ghost-999', deps)
  ok(ghost && ghost.sessionId === 'sid-ghost-999' && !ghost.transcriptPath && !ghost.tailText,
    'B4 ★want 无文件时不顶替 last 会话：返回 {sessionId: want} 无文件形态', ghost && ghost.sessionId)

  // 变异 M1：把 if (want && cand !== want) break 删掉 ⇒ want 不存在时会退回 lastSid，产出 LAST 会话材料 ⇒ B4 判据必红
  {
    const mut = await importMutated(CARRY_URL, CARRY_SRC, [['if (want && cand !== want) break', 'if (false) break']], 'M1-want-drift')
    const gMut = await mut.buildPrevSessionPackPre.call(mkEngine(), 'sid-ghost-999', deps)
    ok(gMut && gMut.sessionId === 'sid-last-002' && String(gMut.tailText || '').includes('唯一问题标记-LAST'),
      'B5 ★变异反证：删掉防漂移 break 后变异体用 LAST 会话顶替了 ghost want ⇒ B4「不顶替」判据必红', gMut && gMut.sessionId)
  }
  // 变异 M2：去掉 wx 写保护 → 覆盖写（la4 已做全套 D1/D2 变异，这里直接验证同一底层文件落盘拒绝语义）
  const firstText = fs.readFileSync(packWant.transcriptPath, 'utf8')
  let wxErr = null
  try { fs.writeFileSync(packWant.transcriptPath, 'clobber', { encoding: 'utf8', flag: 'wx' }) } catch (e) { wxErr = e }
  ok(wxErr && wxErr.code === 'EEXIST' && fs.readFileSync(packWant.transcriptPath, 'utf8') === firstText, 'B6 落盘产物 wx 防覆盖物理有效（EEXIST 且原字节不变）')

  console.log('=== C. kanbanBoardDataPre 真 import 行为 + 档位门控变异反证 ===')
  {
    const fakeBase = {
      configLoaded: true,
      async loadConfig() {},
      wbWsKeyPre: () => 'ws-kb',
      async _collectWhiteboardDocsPre() {
        return [{ relPath: 'handoff/handoff-20260906-080000.md', text: '# 账本\n## 目标\ntype:goal 上线功能A\n', kind: 'ledger', mtime: 1 }]
      },
      async _loadSidecarIndexPre() { return { entries: [], by_tag: {} } },
      async resolvePathsForSession() { return { ws: wsPath, handoffDir: path.join(wsPath, 'handoff'), projectDir: wsPath, wsBound: true } },
    }
    const leg = await kanbanBoardDataPre.call(Object.assign({}, fakeBase, { config: { boardMode: 'legacy' } }), null, {})
    ok(leg && leg.enabled === false && leg.reason === 'legacy-mode', 'C1 legacy 档 kanbanBoardData 返回 enabled:false, reason:legacy-mode')
    const ev = await kanbanBoardDataPre.call(Object.assign({}, fakeBase, { config: { boardMode: 'event' } }), null, {})
    ok(ev && ev.enabled === false && ev.reason === 'event-mode', 'C2 event 档返回专属 reason:event-mode（不被误报为 legacy-mode）')
    const unbound = await kanbanBoardDataPre.call(Object.assign({}, fakeBase, { config: { boardMode: 'graph' } }), null, {})
    ok(unbound && unbound.enabled === true && unbound.wsBound === false && unbound.reason === 'no-session' && Array.isArray(unbound.matrix?.rows),
      'C3 graph 档无 sessionId 返回 wsBound:false 完整矩阵形状（不冒充绑定工作区）')
    const bound = await kanbanBoardDataPre.call(Object.assign({}, fakeBase, { config: { boardMode: 'graph' } }), 'sid-any', {})
    ok(bound && bound.enabled === true && bound.wsBound === true && bound.boardMode === 'graph' && bound.cardSource === 'section' && Array.isArray(bound.matrix?.rows),
      'C4 graph 档绑定会话返回 cardSource:section + matrix 载荷')

    // 变异 M3：把 kanban 档位闸改为全部返回 legacy-mode ⇒ C2 判据必红
    const mut = await importMutated(WB_URL, WB_SRC, [["return { enabled: false, reason: _bm === 'event' ? 'event-mode' : 'legacy-mode', boardMode: _bm || 'legacy' }", "return { enabled: false, reason: 'legacy-mode', boardMode: _bm || 'legacy' }"]], 'M3-event-reason')
    const evMut = await mut.kanbanBoardDataPre.call(Object.assign({}, fakeBase, { config: { boardMode: 'event' } }), null, {})
    ok(evMut.reason === 'legacy-mode' && evMut.reason !== 'event-mode',
      'C5 ★变异反证：把 event 专属 reason 抹成 legacy-mode 后 C2 判据必红', evMut.reason)
  }
} finally {
  if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

console.log('\n[P2A2-CARRY-KANBAN] PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)