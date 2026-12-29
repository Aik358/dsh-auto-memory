#!/usr/bin/env node
/** smoke-test-inbox-semantic-suggest.mjs —— 真实 import lib/inbox-semantic-suggest.js 的行为断言测试。 */
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import path from 'node:path'

process.env.DSH_HOME = 'D:/mv2-research-output/lead-d-work/test-dsh-home-' + process.pid
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'
process.env.TMPDIR = 'D:/mv2-research-output/tmp'

const TMP_ROOT = 'D:/mv2-research-output/tmp'
const LEAD_WORK = 'D:/mv2-research-output/lead-d-work'
mkdirSync(TMP_ROOT, { recursive: true })
mkdirSync(LEAD_WORK, { recursive: true })
const testHome = mkdtempSync(path.join(LEAD_WORK, 'test-dsh-home-'))
process.env.DSH_HOME = testHome

const mod = await import('../../lib/inbox-semantic-suggest.js')
const { suggestInboxTargetEventsPre, formatInboxSuggestionReceiptPre } = mod

const unhandled = []
process.on('unhandledRejection', (reason) => { unhandled.push(String(reason && reason.message || reason)) })

let pass = 0, fail = 0
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  PASS - ' + name) }
  else { fail++; console.log('  FAIL - ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 300) : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function makeEvents() {
  return [
    { id: 'evt_aaaaaaaa', status: 'active', name: '登录鉴权模块重构', summary: '修复 OAuth 登录鉴权 token 刷新与 session 过期问题', sections: { goal: '完善登录鉴权' }, checkpoints: [{ text: '完成刷新令牌轮换' }], updatedAt: 1000 },
    { id: 'evt_bbbbbbbb', status: 'active', name: '账单支付网关对接', summary: '微信支付与支付宝账单支付回调签名验证', sections: { goal: '对接支付网关' }, checkpoints: [], updatedAt: 2000 },
    { id: 'evt_cccccccc', status: 'closed', name: '登录鉴权模块重构', summary: '修复 OAuth 登录鉴权 token 刷新与 session 过期问题', sections: { goal: '历史登录鉴权' }, updatedAt: 3000 },
    { id: 'evt_dddddddd', status: 'active', name: '', summary: '', sections: { goal: '', doing: '  ', deadend: '', next: '' }, checkpoints: [{ text: '登录鉴权 token 自动切分碎片' }], updatedAt: 4000 },
    { id: 'evt_eeeeeeee', status: 'paused', name: '登录鉴权搁置任务', summary: '登录鉴权 token 刷新历史搁置', sections: { goal: '搁置' }, updatedAt: 3500 },
    { id: 'evt_ffffffff', status: 'active', name: '数据库迁移', summary: '数据库表结构迁移与索引优化', sections: { goal: '迁移数据库' }, updatedAt: 1500 },
  ]
}

try {
  console.log('[1] vector 排名、closed/paused/空壳过滤、字段契约')
  const events = makeEvents()
  let passageCalls = 0, lastPassageBatch = [], queryCalls = 0, totalPassageTexts = 0
  const semOk = {
    status: () => ({ ready: true, disposed: false, degraded: false }),
    embedQuery: async (q) => { queryCalls++; return [1, 0, 0] },
    embedPassages: async (texts) => {
      passageCalls++
      totalPassageTexts += texts.length
      lastPassageBatch = texts
      return texts.map((t) => {
        if (t.includes('OAuth 登录鉴权 token 刷新') || t.includes('完成刷新令牌轮换')) return [1, 0, 0]
        if (t.includes('账单支付')) return [0.8, 0.6, 0]
        return [0, 1, 0]
      })
    },
  }
  const store = { events }
  const cache = new Map()
  const v1 = await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token 刷新报错', store, semanticEngine: semOk, vectorCache: cache })
  ok(v1.method === 'vector' && v1.source === 'vector', '向量路径 method=vector 且兼容 source=vector', { method: v1.method, source: v1.source })
  ok(Array.isArray(v1.suggestions) && v1.suggestions.length === 2 && v1.suggestions[0].eventId === 'evt_aaaaaaaa' && v1.suggestions[1].eventId === 'evt_bbbbbbbb', 'vector 按余弦相似度从高到低排序（不被 updatedAt 顺序干扰）', v1.suggestions)
  ok(v1.suggestions.every((s) => typeof s.eventId === 'string' && typeof s.name === 'string' && typeof s.score === 'number' && s.score >= 0 && s.score <= 1 && typeof s.reason === 'string' && s.reason.length > 0), '每个建议含 eventId/name/score(0..1)/reason', v1.suggestions)
  const returnedIds = v1.suggestions.map((s) => s.eventId)
  ok(!returnedIds.includes('evt_cccccccc') && !returnedIds.includes('evt_dddddddd') && !returnedIds.includes('evt_eeeeeeee'), '严格排除 closed / paused / 全空壳事件', returnedIds)
  ok(lastPassageBatch.length === 3 && lastPassageBatch.every((t) => !t.includes('自动切分碎片')), 'embedPassages 只接收非空壳 active 事件文本（池内 3 个）', lastPassageBatch)

  console.log('[2] vectorCache：第二次 embedPassages 计数不增、key 公式精确、仅 embed 缺失向量')
  ok(passageCalls === 1 && cache.size === 3, '首轮写入 3 条向量缓存，embedPassages 调用 1 次', { passageCalls, size: cache.size })
  const expectedKeyA = 'evt_aaaaaaaa:' + (events[0].updatedAt || 0) + ':' + ((events[0].checkpoints && events[0].checkpoints.length) || 0)
  ok(cache.has(expectedKeyA), '缓存 key 精确等于 id:updatedAt:checkpoints.length（' + expectedKeyA + '）')
  const v2 = await suggestInboxTargetEventsPre({ noteText: 'token 刷新与登录鉴权', store, semanticEngine: semOk, vectorCache: cache })
  ok(v2.method === 'vector' && v2.suggestions[0].eventId === 'evt_aaaaaaaa' && passageCalls === 1, '第二次调用命中缓存，embedPassages 调用计数不增', { passageCalls, v2 })
  events[1].updatedAt = 2001 // 更新 updatedAt → 缓存 key 失效，仅该事件需重算
  const beforeMiss = totalPassageTexts
  await suggestInboxTargetEventsPre({ noteText: 'token 刷新', store, semanticEngine: semOk, vectorCache: cache })
  ok(passageCalls === 2 && totalPassageTexts - beforeMiss === 1, '部分事件变更后仅 embed 缺失的 1 个向量', { passageCalls, deltaTexts: totalPassageTexts - beforeMiss })
  const vExcl = await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token', store, semanticEngine: semOk, vectorCache: cache, excludeEventIds: ['evt_aaaaaaaa'], limit: 5 })
  ok(vExcl.suggestions.every((s) => s.eventId !== 'evt_aaaaaaaa'), 'excludeEventIds 生效')
  const vLim = await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token', store, semanticEngine: semOk, vectorCache: cache, limit: 1 })
  ok(vLim.suggestions.length === 1, 'input.limit 生效')

  console.log('[3] vectorCache 512+ 容量有界（先删最老再写）')
  const bigCache = new Map()
  for (let i = 0; i < 530; i++) bigCache.set('pre-existing:' + i, [0, 0, 1])
  await suggestInboxTargetEventsPre({ noteText: '登录鉴权', store, semanticEngine: semOk, vectorCache: bigCache })
  ok(bigCache.size <= 512, '预填 530 条后写入仍保持 size<=512（实际 ' + bigCache.size + '）', bigCache.size)
  ok(!bigCache.has('pre-existing:0') && bigCache.has('pre-existing:529'), '淘汰的是最老键而非最新键')
  // 连续多次写入不越过容量上限
  for (let round = 0; round < 5; round++) {
    const evsRound = [0, 1, 2].map((k) => ({ id: 'evt_' + round + '0' + k + 'zz', status: 'active', name: '任务' + round + '-' + k, summary: '内容' + k, updatedAt: 10000 + round * 10 + k }))
    await suggestInboxTargetEventsPre({ noteText: '内容', store: { events: evsRound }, semanticEngine: semOk, vectorCache: bigCache })
    if (bigCache.size > 512) break
  }
  ok(bigCache.size <= 512, '多轮持续写入后缓存容量始终 <=512（实际 ' + bigCache.size + '）', bigCache.size)

  console.log('[3b] 无 keys() 的 Map-like cache 也遵守 512 上限')
  const customBacking = new Map()
  for (let i = 0; i < 511; i++) customBacking.set('custom-pre-existing:' + i, [0, 0, 1])
  const customCache = {
    get(key) { return customBacking.get(key) },
    set(key, value) { customBacking.set(key, value); return this },
    delete(key) { return customBacking.delete(key) },
    get size() { return customBacking.size },
  }
  const customEvents = [{ id: 'evt_custom9999', status: 'active', name: '登录鉴权自定义缓存', summary: '登录鉴权相关任务', updatedAt: 1, checkpoints: [] }]
  await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token 刷新', store: { events: customEvents }, semanticEngine: semOk, vectorCache: customCache })
  const customKey1 = 'evt_custom9999:1:0'
  ok(customCache.size === 512 && customBacking.has(customKey1), 'get/set/size/delete cache 可用且首个向量写入不超过 512')
  customEvents[0].updatedAt = 2
  await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token 刷新', store: { events: customEvents }, semanticEngine: semOk, vectorCache: customCache })
  const customKey2 = 'evt_custom9999:2:0'
  ok(customCache.size <= 512 && !customBacking.has(customKey1) && customBacking.has(customKey2), 'keyless Map-like cache 淘汰已跟踪旧键后写入新向量')

  console.log('[4] embedPassages reject → vector-error-fallback-bigram 且中文 bigram 命中')
  const semReject = {
    status: () => ({ ready: true }),
    embedQuery: async () => [1, 0, 0],
    embedPassages: async () => { await sleep(20); throw new Error('embedPassages boom') },
  }
  const errRes = await suggestInboxTargetEventsPre({ noteText: '账单支付回调签名验证失败排查', store, semanticEngine: semReject })
  ok(errRes.method === 'vector-error-fallback-bigram' && errRes.source === 'bigram', 'reject 后 method=vector-error-fallback-bigram, source=bigram', { method: errRes.method, source: errRes.source })
  ok(errRes.suggestions.length > 0 && errRes.suggestions[0].eventId === 'evt_bbbbbbbb' && typeof errRes.suggestions[0].reason === 'string', 'bigram 中文命中「账单支付网关对接」且带 reason', errRes.suggestions)

  console.log('[5] bigram 直连（引擎未预热时不调 embed）')
  let notReadyCalled = 0
  const semCold = { status: () => ({ ready: false }), embedQuery: async () => { notReadyCalled++; return [1] }, embedPassages: async () => { notReadyCalled++; return [] } }
  const bgRes = await suggestInboxTargetEventsPre({ noteText: '登录鉴权 token 刷新与 session 过期', store, semanticEngine: semCold })
  ok(bgRes.method === 'bigram' && bgRes.source === 'bigram' && notReadyCalled === 0, '引擎未 ready 走 bigram 且零向量调用', { method: bgRes.method, notReadyCalled })
  ok(bgRes.suggestions.length > 0 && bgRes.suggestions[0].eventId === 'evt_aaaaaaaa' && !bgRes.suggestions.some((s) => s.eventId === 'evt_dddddddd' || s.eventId === 'evt_cccccccc'), 'bigram 中文命中目标 active 事件且排除空壳/closed', bgRes.suggestions)

  console.log('[6] never resolve + timeout 200ms (<1s) + 迟到 rejection 0 unhandled')
  const neverEngine = { status: () => ({ ready: true }), embedQuery: () => new Promise(() => {}), embedPassages: () => new Promise(() => {}) }
  const tStart = Date.now()
  const toRes = await suggestInboxTargetEventsPre({ noteText: '账单支付回调签名验证失败排查', store, semanticEngine: neverEngine, timeoutMs: 200 })
  const elapsed = Date.now() - tStart
  ok(elapsed >= 180 && elapsed < 1000, 'never resolve 在 timeoutMs=200 预算内返回（耗时 ' + elapsed + 'ms < 1s）', elapsed)
  ok(toRes.method === 'vector-timeout-fallback-bigram' && toRes.source === 'bigram', '超时回落 method=vector-timeout-fallback-bigram, source=bigram', toRes.method)
  ok(toRes.suggestions.some((s) => s.eventId === 'evt_bbbbbbbb'), '超时回落 bigram 仍给出中文匹配候选', toRes.suggestions)
  // timeoutMs 钳制下限 200：传 timeoutMs=10 也应在 ~200ms 返回而非立即返回
  const tClamp0 = Date.now()
  await suggestInboxTargetEventsPre({ noteText: '账单支付回调签名验证', store, semanticEngine: neverEngine, timeoutMs: 10 })
  const elapsedClamp = Date.now() - tClamp0
  ok(elapsedClamp >= 180 && elapsedClamp < 1000, 'timeoutMs=10 被钳到 >=200ms（实际 ' + elapsedClamp + 'ms）', elapsedClamp)
  // 竞速结束（200ms 超时）后底层 promise 在 300ms 迟到 reject：必须有 rejection handler 吸收
  const lateRejectEngine = {
    status: () => ({ ready: true }),
    embedPassages: () => new Promise((_, rej) => { setTimeout(() => rej(new Error('late reject after race')), 300) }),
    embedQuery: () => new Promise(() => {}),
  }
  const lateRes = await suggestInboxTargetEventsPre({ noteText: '账单支付回调签名验证', store, semanticEngine: lateRejectEngine, timeoutMs: 200 })
  await sleep(500) // 等 300ms 的迟到 reject 触发并跨过 unhandledRejection 判定
  ok(lateRes.method === 'vector-timeout-fallback-bigram' && unhandled.length === 0, '超时后底层迟到 reject 被捕获，unhandledRejection 计数为 0（实际 ' + unhandled.length + '）', unhandled)

  console.log('[7] formatInboxSuggestionReceiptPre 四种异常输入不抛错')
  const goodSg = { ok: true, method: 'vector', source: 'vector', suggestions: [{ eventId: 'evt_ab12cd34', name: '登录鉴权模块重构', score: 0.91, reason: '向量相似' }, { eventId: 'evt_bbbbbbbb', name: '账单支付网关对接', score: 0.75, reason: '向量相似' }] }
  let fmtNoThrow = true
  const fmtResults = []
  const fourCases = [
    ['', goodSg],
    [null, goodSg],
    ['rec_12345678', { ok: false, suggestions: goodSg.suggestions }],
    ['rec_12345678', { ok: true, method: 'bigram', suggestions: [] }],
  ]
  for (const [rArg, sArg] of fourCases) {
    try { fmtResults.push(formatInboxSuggestionReceiptPre(rArg, sArg)) } catch (e) { fmtNoThrow = false }
  }
  ok(fmtNoThrow, '空 recId / null / {ok:false} / 空建议 四种输入均不抛错')
  ok(fmtResults[0] === '' && fmtResults[1] === '' && fmtResults[2] === '', '前三种无效输入返回空串', fmtResults.slice(0, 3))
  ok(typeof fmtResults[3] === 'string' && !/memory_log\s*\(/.test(fmtResults[3]) && fmtResults[3].length <= 500, '空建议回执不引导重调 memory_log 且长度 <=500', fmtResults[3])

  console.log('[8] format 有候选回执文案完整、精确认领格式与禁止错误 memory_log 指引')
  const receipt = formatInboxSuggestionReceiptPre('rec_12345678', goodSg)
  ok(typeof receipt === 'string' && receipt.length > 50 && receipt.length <= 500, '有候选回执为中文且长度 <=500（实际 ' + (receipt && receipt.length) + '）', receipt.length)
  ok(receipt.includes('Inbox') && receipt.includes('rec_12345678'), '包含已暂存 Inbox 与 recId')
  ok(receipt.includes('#evt_ab12cd34') && receipt.includes('登录鉴权模块重构'), '包含 #evt_xxx 与事件名')
  ok(receipt.includes('相似度建议') && receipt.includes('核对'), '说明只是相似度建议需核对')
  ok(receipt.includes('memory_event(action="append", eventId="evt_ab12cd34", inboxRecordId="rec_12345678")'), '包含精确正向认领调用格式 memory_event(action="append", eventId="...", inboxRecordId="...")')
  ok(receipt.includes('eventId') && receipt.includes('memory_event(action="create"'), '负向指引含换正确 eventId 与确属独立任务才 create')
  ok(receipt.includes('memory_recall(scope="inbox", query="")'), '包含 memory_recall(scope="inbox", query="") 找回提示')
  const stripped = receipt.replace(/切勿重复调用 memory_log 造成重复记录/g, '')
  ok(stripped.indexOf('memory_log') === -1 && !receipt.includes('memory_log('), '除「切勿重复调用 memory_log 造成重复记录」外无任何 memory_log 指引', receipt)

  console.log('[9] 畸形输入不抛错')
  const throwingProxy = new Proxy({}, { get() { throw new Error('proxy boom') } })
  const badInputs = [undefined, null, 0, 'x', [], throwingProxy, { noteText: { toString() { throw new Error('ts boom') } }, store }, { noteText: '测试', store: { events: [null, 1, {}, { id: 'evt_z', status: 'active', get sections() { throw new Error('sec') } }] } }] 
  let sugNoThrow = true
  for (const b of badInputs) {
    try {
      const r = await suggestInboxTargetEventsPre(b)
      if (!r || !Array.isArray(r.suggestions)) sugNoThrow = false
    } catch (e) { sugNoThrow = false }
  }
  const fmtBad = [null, undefined, 123, 'str', { get suggestions() { throw new Error('s boom') } }, { suggestions: [null, 5, {}, { eventId: 'evt_ab12cd34', name: 'x' }] }]
  for (const fb of fmtBad) {
    try { formatInboxSuggestionReceiptPre('rec_x', fb) } catch (e) { sugNoThrow = false }
  }
  ok(sugNoThrow, 'suggest / format 遇畸形对象与抛错 getter 均不抛错')

  // 额外确认异步完成后的迟到微任务也已结算
  await sleep(50)
  ok(unhandled.length === 0, '收尾时 unhandledRejection 仍为 0', unhandled)
} finally {
  try { rmSync(testHome, { recursive: true, force: true }) } catch (_) {}
}

// 注意：刻意不调用 process.exit()，验证 timer clearTimeout 后 Node 进程可自然退出
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
if (fail > 0) process.exitCode = 1
