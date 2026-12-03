#!/usr/bin/env node
/**
 * smoke-test-session-search-fallback.mjs —— sessions 检索兜底，调用真实 MemoryEngine 方法。
 *
 * 背景（用户报障实录）：宿主 `@deepseek-ai/dsh-session-format-v0-to-v1` 的 v0→v1 迁移器只认
 * `subagent/descriptor` data.version===3；本机 2026-08-19~23 的 39 个旧会话写的是 v2 ⇒ 任一
 * 冷会话重索引失败 ⇒ 整轮 persistence observation 抛 SESSION_QUERY_PERSISTENCE_FAILED ⇒
 * `sq.searchSessions` 整体不可用 ⇒ 「记忆检索|sessions」通道全死。
 *
 * 修法：`searchSessionHistory` 捕获宿主索引抛错后，走插件内**词法兜底扫描**
 * （多帧 zstd 解码 + 预算内逐文件扫描 + 跳过解不开的文件），通道从「全死」变「绕过毒会话继续搜」。
 *
 * 判据（断言对象 = 产线代码的执行结果，不是副本）：
 *  - 宿主抛错 ⇒ 兜底真被触发，返回非空结果，尾部带兜底口径说明行
 *  - 结果条目形状与宿主索引同构（`· [日期] cwd` + snippet 行）
 *  - 预算纪律：超巨型文件被跳过（负路径：全坏文件 ⇒ 空数组，绝不抛）
 *  - `sessionQuery` 缺失 ⇒ 恒 []（既有契约不回归：recall 侧打印「索引未部署」）
 *  - 宿主正常路径 ⇒ 兜底**不触发**（走原渲染，保持既有输出形状）
 *  - 负对照：命中结果缺少末行说明或扫描范围时，诊断断言拒绝结果
 */
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'

let pass = 0, fail = 0
const failures = []
function ok(cond, name, got) {
  if (cond) { pass++ } else { fail++; failures.push(name + (got === undefined ? '' : ' | got=' + JSON.stringify(got))) }
}

// Use the production class without starting the host or using its real session directory.
const tmpHome = mkdtempSync(join(tmpdir(), 'dam-sessfb-'))
process.env.DSH_HOME = tmpHome
process.once('exit', () => rmSync(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
const sourceRoot = process.env.SESSION_SEARCH_FALLBACK_SOURCE_ROOT
const { MemoryEngine } = await import(sourceRoot
  ? pathToFileURL(join(sourceRoot, 'tests', 'lib', 'audit-engine.mjs')).href
  : new URL('../lib/audit-engine.mjs', import.meta.url).href)
const host = Object.create(MemoryEngine.prototype)

function hasBoundedDiagnostic(lines) {
  return lines.length >= 2 && typeof lines.diagnostic === 'string' && lines.at(-1) === lines.diagnostic
    && lines.diagnostic.includes('兜底口径') && lines.diagnostic.includes('非全量')
}

function zstdFramesJsonl(lines) {
  // 每行一帧，且帧内容含行尾换行（与会话日志同构：逐事件独立 zstd 帧，解压拼接后是合法 JSONL）
  return Buffer.concat(lines.map((l) => zstdCompressSync(Buffer.from(l + '\n', 'utf8'))))
}
const wsName = '--D-dsh-auto-memory--'
function mkSession(sid, events) {
  const dir = join(tmpHome, 'sessions', wsName, sid)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.jsonl.zstd'), zstdFramesJsonl(events))
  return dir
}
const hdrOf = (id, cwd) => JSON.stringify({ type: 'session', version: 0, id, createdAt: 1787125212713, cwd })
const POISON_DESC = JSON.stringify({ type: 'subagent/descriptor', seq: 5, data: { version: 2, mode: 'one-shot', provider: 'spawn', label: 'Find closest prior art' } })

mkSession('aaaa-1111', [hdrOf('aaaa-1111', 'D:\\proj-a'), POISON_DESC,
  JSON.stringify({ type: 'user/message', seq: 6, data: { content: '讨论水位感知阈值的校准问题' } })])
mkSession('bbbb-2222', [hdrOf('bbbb-2222', 'D:\\proj-b'),
  JSON.stringify({ type: 'assistant/message', seq: 1, data: { content: '交接白板提到发布前必跑回归' } })])
// 超巨型文件（>16MB 原始）⇒ 必须被预算纪律跳过
{
  const dir = mkSession('cccc-3333', [hdrOf('cccc-3333', 'D:\\proj-c'),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: '水位 巨型会话也应可被跳过' } })])
  const f = join(dir, 'session.jsonl.zstd')
  const big = Buffer.concat([readFileSync(f), Buffer.alloc(17 * 1024 * 1024, 0)])
  writeFileSync(f, big)
}
// 全坏文件（非 zstd 魔数）⇒ 负路径
{
  const dir = join(tmpHome, 'sessions', wsName, 'dddd-4444')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.jsonl.zstd'), Buffer.from('not zstd at all'))
}

// ── ① 宿主索引抛错 ⇒ 兜底触发 ──
host._sessionQuery = { searchSessions: async () => { throw new Error('session-search persistence observation failed: subagent/descriptor 5 uses unsupported descriptor version 2; source v0 artifact remains unchanged') } }
const r1 = await host.searchSessionHistory('水位 感知', 8)
ok(Array.isArray(r1) && r1.length >= 2, '①兜底非空(命中+说明行)', r1.length)
ok(r1.some((l) => l.includes('水位感知阈值') || l.includes('水位')), '①命中词出现在 snippet')
ok(hasBoundedDiagnostic(r1), '①请求的兜底诊断也作为末行交付，并说明扫描范围', r1.diagnostic)
ok(r1[0].startsWith('· [2026-'), '①条目形状与宿主索引同构(日期头)', r1[0].slice(0, 20))
// 巨型文件（cccc-3333，17MB）必须被 16MB 预算纪律跳过 ⇒ 其专属命中词不成为条目
const r1b = await host.lexicalSessionScanFallback('巨型会话', 8)
ok(!r1b.some((l) => l.includes('cccc-3333') || l.includes('proj-c')), '①b超巨型文件被预算纪律跳过')

// ── ② 宿主正常 ⇒ 兜底不触发，走原渲染 ──
// ★2026-10-24 R0 归因：①把宿主打成失败态后，R0 的**熔断**会延续到下一次调用（这是修复的目的本身），
//   故此处必须先清熔断标记再测「正常路径」——否则测的是熔断、不是宿主正常路径。
//   定性：**判据过期**（新增了跨调用状态），不是真缺陷。同时补一条断言把这层状态显式测出来。
ok(Number(host._sessionQueryFailAt) > 0, '②前置：①留下的熔断标记存在（跨调用状态真实存在）')
host._sessionQueryFailAt = 0
host._sessionQuery = { searchSessions: async ({ query, limit }) => ({ items: [{ header: { createdAt: 1787125212713, cwd: 'D:\\x', id: 'zz' }, bestMatch: { snippet: 'host-index-hit' } }] }) }
const r2 = await host.searchSessionHistory('任意', 8)
ok(r2.length === 1 && r2[0].includes('host-index-hit') && !r2.join('').includes('兜底口径'), '②宿主正常路径不走兜底')

// ── ③ sessionQuery 缺失 ⇒ 恒 [] ──
host._sessionQuery = undefined
const r3 = await host.searchSessionHistory('水位', 8)
ok(Array.isArray(r3) && r3.length === 0, '③无索引恒空数组')

// ── ④ 全坏文件 + 未命中词 ⇒ 空数组，绝不抛 ──
host._sessionQuery = { searchSessions: async () => { throw new Error('boom') } }
const r4 = await host.searchSessionHistory('完全不相干的查询词组', 8)
ok(Array.isArray(r4) && r4.length === 0, '④未命中返回空(不抛)', r4.length)

// ── ⑤ 预算纪律：scan 帧预算上限生效（160 帧 / 4MB 头预算内正常返回）──
const r5 = await host.lexicalSessionScanFallback('发布前必跑回归', 8)
ok(r5.length >= 2 && r5.some((l) => l.includes('proj-b')), '⑤第二会话可命中', r5.length)

// ── ⑥ 诊断契约负对照：命中记录本身仍在，缺少说明时断言必须失败 ──
{
  const missingTail = Object.assign(r1.slice(0, -1), { diagnostic: r1.diagnostic })
  ok(!hasBoundedDiagnostic(missingTail), '⑥移除末行后拒绝结果，即使诊断属性仍在')
  const diagnostic = r1.diagnostic?.replace('非全量', '')
  const missingScope = Object.assign([...r1.slice(0, -1), diagnostic], { diagnostic })
  ok(!hasBoundedDiagnostic(missingScope), '⑥保留末行但移除范围标记后拒绝结果')
}

// ── ⑦ #331（2026-10-12）：**v4 命名宿主必须可扫到**（固定候选表缺陷回归）──
//   报告人实测：宿主已迁 `session.v4.jsonl.zstd`，而旧实现只认 v3 / 无版本两张**固定名**
//   ⇒ 一个候选都选不中、attempted 恒 0、`scope=sessions` 静默失效（与 #173 同缺陷类）。
//   本套件原夹具只用 `session.jsonl.zstd`，故修前也「全绿」——这正是漏网原因，此处补齐。
{
  const wsV4 = '--D-v4-only--'
  const mkV4 = (sid, events, fname) => {
    const dir = join(tmpHome, 'sessions', wsV4, sid)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, fname), zstdFramesJsonl(events))
    return dir
  }
  const d7 = mkV4('v4aaa-1111', [hdrOf('v4aaa-1111', 'D:\\proj-v4a'),
    JSON.stringify({ type: 'user/message', seq: 1, data: { content: 'v4 宿主下的水位感知校准结论' } })], 'session.v4.jsonl.zstd')
  // 负路径：同目录放一个**非会话**文件，不得被误当候选（也就不得假绿）
  writeFileSync(join(d7, '_debug_child.jsonl'), Buffer.from('{"type":"session","id":"bogus"}\n'))
  const r7 = host.lexicalSessionScanFallback('水位感知', 8)
  ok(r7.some((l) => l.includes('proj-v4a')), '⑦v4 命名会话可被扫到（修前恒 0 个候选）', r7.length)
  const diag7 = r7.diagnostic || ''
  ok(/本次尝试 [1-9]\d* 个/.test(diag7), '⑦诊断如实报出 attempted>0（修前恒 0）', diag7.slice(0, 48))
  // 负路径：该会话目录里只有非会话文件 ⇒ 不产生条目（不假绿）
  mkV4('v4bbb-2222', [JSON.stringify({ type: 'user/message', seq: 1, data: { content: '非会话文件不该被扫到' } })], '_debug_child.jsonl')
  const r7b = host.lexicalSessionScanFallback('非会话文件不该被扫到', 8)
  ok(!r7b.some((l) => l.includes('不该被扫到')), '⑦负路径：非会话文件不被当候选（不假绿）', r7b.length)
}

console.log(`PASS ${pass} / FAIL ${fail}`)
if (fail) { console.log('FAILURES:\n' + failures.map((f) => ' - ' + f).join('\n')); process.exit(1) }
