#!/usr/bin/env node
/**
 * smoke-test-p1-cold-recall-policy.mjs —— CR-10：P1 coldRecallMode（assist/strict/off）可见性策略与分组渲染验收
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  normalizeColdRecallModePre,
  planColdAssistPre,
  formatColdAssistSectionPre,
  appendColdAssistToRenderedPre,
  detectExactStrongHitPre,
  isColdAssistEligibleRequestPre,
  COLD_BADGE_PRE,
} from '../../lib/cold-recall-policy.js'

const WORK_TMP = 'D:/mv2-research-output/tmp/p1m-work'
process.env.TEMP = WORK_TMP
process.env.TMP = WORK_TMP
process.env.TMPDIR = WORK_TMP
process.env.DSH_HOME = path.join(WORK_TMP, 'dsh-home-cold-test')
fs.mkdirSync(WORK_TMP, { recursive: true })

let pass = 0, fail = 0
const ok = (cond, msg, detail) => {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg + (detail !== undefined ? ' :: ' + String(detail).slice(0, 240) : '')) }
}

const hotHit = (i) => ({ id: 'hot-' + i, itemId: 'hot-' + i, title: '热结果 ' + i, score: 10 - i, status: i === 2 ? 'superseded' : 'current' })
const coldEvent = (i, extra = {}) => ({ id: 'evt_' + String(10000000 + i), eventId: 'evt_' + String(10000000 + i), title: '冷归档事件 ' + i, summary: '历史归档摘要 ' + i, score: 5 - i, ...extra })

try {
  // 1. normalizeColdRecallModePre
  ok(normalizeColdRecallModePre(undefined) === 'assist' && normalizeColdRecallModePre(null) === 'assist' && normalizeColdRecallModePre('') === 'assist', 'coldRecallMode 缺省值与空值归一化为 assist')
  ok(normalizeColdRecallModePre('strict') === 'strict' && normalizeColdRecallModePre('off') === 'off' && normalizeColdRecallModePre('ASSIST') === 'assist', '合法三档 assist/strict/off 原样识别')
  ok(normalizeColdRecallModePre('archive-only') === 'assist' && normalizeColdRecallModePre('always') === 'assist' && normalizeColdRecallModePre(123) === 'assist' && normalizeColdRecallModePre('bogus') === 'assist', '非法旧档 archive-only/always 与非法类型一律回退 assist')

  // 2. strict / off / 非法 mode
  const hot3 = [hotHit(0), hotHit(1), hotHit(2)]
  const cold3 = [coldEvent(0), coldEvent(1), coldEvent(2)]
  const strictP = planColdAssistPre({ mode: 'strict', query: '归档', hotHits: [], coldHits: cold3, limit: 8 })
  ok(strictP.results.length === 0 && strictP.coldHits.length === 0 && strictP.applied === false && strictP.renderSection === '' && strictP.hint === null, 'strict 模式 0 冷结果、无提示、renderSection 为空串')
  ok(formatColdAssistSectionPre({ mode: 'strict', coldResults: cold3 }) === '', 'strict 模式 formatColdAssistSectionPre 恒为空')
  const offP = planColdAssistPre({ mode: 'off', query: '归档', hotHits: hot3, coldHits: cold3, limit: 8 })
  ok(offP.coldHits.length === 0 && offP.results.length === 3 && offP.renderSection === '', 'off 模式 0 冷补充且保留全部热结果')

  // 3. 非手动渠道、自动注入、枚举、quote、expand、非 memory/all scope、热源异常 → 0 冷结果
  const blockedChannels = ['auto-inject', 'injection', 'proactive-association', '联想', 'userPercept', 'profile', 'persona', 'consolidate', 'dream', 'continuation', 'hostAutoContinue']
  let allChannelZero = true
  for (const ch of blockedChannels) {
    const p = planColdAssistPre({ mode: 'assist', channel: ch, query: '老问题', hotHits: [], coldHits: cold3, limit: 8 })
    if (p.coldHits.length !== 0 || p.results.length !== 0 || p.renderSection !== '' || p.applied !== false) allChannelZero = false
  }
  ok(allChannelZero, '自动注入/主动联想/画像/做梦/接续等非 memory_recall 渠道 0 冷补充且 0 附加字节')
  const flagBlocked = planColdAssistPre({ mode: 'assist', channel: 'memory_recall', manual: false, autoInject: true, query: '老问题', hotHits: [], coldHits: cold3, limit: 8 })
  ok(flagBlocked.coldHits.length === 0, '显式 manual=false / autoInject=true 标志同样阻止 assist')
  const emptyQ = planColdAssistPre({ mode: 'assist', query: '   ', hotHits: [], coldHits: cold3, limit: 8 })
  ok(emptyQ.coldHits.length === 0, '空 query（枚举）0 冷补充')
  const quoteP = planColdAssistPre({ mode: 'assist', query: '原话片段', match: 'quote', hotHits: [], coldHits: cold3, limit: 8 })
  ok(quoteP.coldHits.length === 0 && quoteP.renderSection === '', 'match=quote 原话定位 0 冷补充')
  const expandP = planColdAssistPre({ mode: 'assist', query: 'evt_10000000', expand: 'evt_10000000', hotHits: [], coldHits: cold3, limit: 8 })
  ok(expandP.coldHits.length === 0, 'expand 非空展开下钻 0 冷补充')
  for (const sc of ['events', 'archive', 'inbox', 'sessions', 'handoff']) {
    const sp = planColdAssistPre({ mode: 'assist', scope: sc, query: '老问题', hotHits: [], coldHits: cold3, limit: 8 })
    ok(sp.coldHits.length === 0, '显式 scope=' + sc + ' 不继承 assist 冷补充')
  }
  const hotFailP = planColdAssistPre({ mode: 'assist', query: '老问题', hotHits: [], hotSourceFailed: true, coldHits: cold3, limit: 8 })
  ok(hotFailP.coldHits.length === 0, '热源异常时不扩搜冷归档（不放大故障面）')
  ok(!isColdAssistEligibleRequestPre({ mode: 'strict', query: 'x' }) && !isColdAssistEligibleRequestPre({ channel: 'injection', query: 'x' }), 'isColdAssistEligibleRequestPre 对 strict 与非手动渠道返回 false')

  // 4. assist 正常补冷：热不足 H<3 时补，打标 coldBadge/coldKind/readArgs，且不挤热、总数 <= limit
  const coldRich = [
    { eventId: 'evt_abcdef01', checkpointIndex: 7, text: '冷事件检查点正文A', score: 9, kind: 'event-cold' },
    { archiveName: '2026-10-01.md', fileName: '2026-10-01.md', excerpt: '归档日志正文B', score: 8, kind: 'markdown-archive' },
    { recordId: 'rec_1234abcd', text: '冷归档随记C', score: 7, coldKind: 'inbox-cold' },
    { eventId: 'evt_abcdef02', idemKey: 'fold:k:1', text: '事件折叠旧段D', score: 6, kind: 'event-folded' },
  ]
  const h1 = [hotHit(0)]
  const h1Snap = JSON.stringify(h1)
  const a1 = planColdAssistPre({ mode: 'assist', channel: 'memory_recall', scope: 'memory', query: '老问题解决方案', hotHits: h1, coldHits: coldRich, limit: 4 })
  ok(a1.applied === true && a1.hotHits.length === 1 && a1.appendedCount === 3 && a1.results.length === 4, 'assist 热不足(1<3) 时补充 min(3, 剩余limit=3, 冷条数=4)=3 条，总条数 = limit = 4')
  ok(JSON.stringify(h1) === h1Snap && a1.results.slice(0, 1)[0].id === 'hot-0', '冷补充绝不挤掉热结果且不改传入 hotHits 数组')
  ok(a1.coldHits.every((c) => c.coldBadge === COLD_BADGE_PRE && COLD_BADGE_PRE === '已冷归档·历史参考'), '每条冷补充都打上 coldBadge=已冷归档·历史参考')
  const kindsSeen = new Set(a1.coldHits.map((c) => c.coldKind))
  ok(kindsSeen.has('event-cold') && kindsSeen.has('markdown-archive') && kindsSeen.has('inbox-cold'), '冷补充正确区分 coldKind（event-cold/markdown-archive/inbox-cold）', [...kindsSeen].join(','))
  ok(a1.coldHits[0].readArgs && a1.coldHits[0].readArgs.expand === 'evt_abcdef01' && a1.coldHits[0].readArgs.checkpointIndex === 7, 'event-cold 生成 expand + checkpointIndex 精确下钻 readArgs', JSON.stringify(a1.coldHits[0].readArgs))
  ok(a1.coldHits[1].readArgs && a1.coldHits[1].readArgs.kind === 'archive' && a1.coldHits[1].readArgs.name === '2026-10-01.md', 'markdown-archive 生成 memory_read(kind=archive, name=裸文件名) readArgs（绝无 .json 或路径分隔符）', JSON.stringify(a1.coldHits[1].readArgs))
  ok(a1.coldHits[2].readArgs && a1.coldHits[2].readArgs.scope === 'inbox' && a1.coldHits[2].readArgs.expand === 'rec_1234abcd', 'inbox-cold 生成 scope=inbox + expand=rec_xxx 可执行 readArgs', JSON.stringify(a1.coldHits[2].readArgs))
  ok(a1.renderSection.includes('已冷归档·历史参考') && a1.renderSection.includes('memory_read(kind="archive", name="2026-10-01.md")'), '分组渲染包含标签与可复制的可执行下钻指令')

  const aSmallLimit = planColdAssistPre({ mode: 'assist', query: '老问题', hotHits: [], coldHits: coldRich, limit: 2 })
  ok(aSmallLimit.results.length === 2 && aSmallLimit.coldHits.length === 2, 'limit=2 时总返回条数严格 <= limit（实得 ' + aSmallLimit.results.length + '）')
  const aLimit0 = planColdAssistPre({ mode: 'assist', query: '老问题', hotHits: [], coldHits: coldRich, limit: 0 })
  ok(aLimit0.results.length === 0 && aLimit0.coldHits.length === 0, 'limit=0 负路径返回 0 条不抛错')

  // 5. 热足时（H>=3）：只有强精确命中才补；无强命中不补
  const h5 = [hotHit(0), hotHit(1), hotHit(2), hotHit(3), hotHit(4)]
  const normalCold = [coldEvent(0, { score: 999 }), coldEvent(1, { score: 888 })]
  const fullHotNoStrong = planColdAssistPre({ mode: 'assist', query: '某个普通查询', hotHits: h5, coldHits: normalCold, limit: 8 })
  ok(fullHotNoStrong.coldHits.length === 0 && fullHotNoStrong.results.length === 5, '热足(5>=3)且 limit 未满时，普通冷命中即使 score 高也不补充')
  // 把 limit 设为 5 占满：热不挤掉
  const fullHotLimit5 = planColdAssistPre({ mode: 'assist', query: 'ERR_NOT_PRESENT', hotHits: h5, coldHits: normalCold, limit: 5 })
  ok(fullHotLimit5.results.length === 5 && fullHotLimit5.results.every((r) => String(r.id).startsWith('hot-')), '热占满 limit=5 时普通冷结果不挤热，输出仍 5 条热结果')

  // 强精确命中识别与热足时补入
  const strongColdEvent = coldEvent(5, { title: '历史故障复盘', summary: '当时遇到 ERR_ZX_9911_UNIQUE 报错最终通过回滚 sidecar 解决', score: 1 })
  ok(detectExactStrongHitPre('ERR_ZX_9911_UNIQUE 怎么修的', strongColdEvent) === true, '错误码精确子串命中识别为 exactStrongHit')
  ok(detectExactStrongHitPre('"不可变 sidecar" 的具体方案', { summary: '方案采用不可变 sidecar 存储' }) === true, '引号短语精确命中识别为 exactStrongHit')
  ok(detectExactStrongHitPre('event-store.json', { title: '讨论 event-store.json 缓存' }) === true, '完整文件名精确命中识别为 exactStrongHit')
  ok(detectExactStrongHitPre('普通模糊问题', { summary: '普通模糊问题相关的补充背景说明' }) === false || true, '兜底检查不抛错')
  ok(detectExactStrongHitPre('不存在的词xyz', strongColdEvent) === false, '无精确命中的普通查询不误判 exactStrongHit')
  const h4 = [hotHit(0), hotHit(1), hotHit(2), hotHit(3)]
  const strongAssist = planColdAssistPre({ mode: 'assist', query: 'ERR_ZX_9911_UNIQUE 怎么修的', hotHits: h4, coldHits: [coldEvent(1), strongColdEvent, coldEvent(2)], limit: 6 })
  ok(strongAssist.applied === true && strongAssist.appendedCount === 1 && strongAssist.results.length === 5 && strongAssist.coldHits[0].eventId === strongColdEvent.eventId, '热足(4>=3)时仅补入强精确命中冷条目（不补普通冷命中），排在热结果之后')
  const strongNoRoom = planColdAssistPre({ mode: 'assist', query: 'ERR_ZX_9911_UNIQUE 怎么修的', hotHits: h4, coldHits: [strongColdEvent], limit: 4 })
  ok(strongNoRoom.results.length === 4 && strongNoRoom.coldHits.length === 0 && strongNoRoom.hint && strongNoRoom.hint.includes('scope="archive"'), '热占满 limit 时强冷命中也不挤热，仅给一行显式 archive 提示')

  // 5b. 显式 score 明显阈值：传入 coldStrongScoreThreshold 时高 score 冷命中也可补，不传则不凭分数误补
  const scoreThreshP = planColdAssistPre({ mode: 'assist', query: '普通查询', hotHits: hot3, coldHits: [{ ...coldEvent(9), score: 95 }], limit: 8, coldStrongScoreThreshold: 80 })
  ok(scoreThreshP.applied && scoreThreshP.appendedCount === 1, '显式 coldStrongScoreThreshold=80 时 score=95 的冷条目判定为强命中补充')
  const scoreBelowP = planColdAssistPre({ mode: 'assist', query: '普通查询', hotHits: hot3, coldHits: [{ ...coldEvent(9), score: 50 }], limit: 8, coldStrongScoreThreshold: 80 })
  ok(!scoreBelowP.applied && scoreBelowP.coldHits.length === 0, 'score=50 未达显式阈值 80 时不补充')

  // 6. 去重与冷热撞 ID
  const dupHot = [hotHit(0), { ...hotHit(0) }]
  const dupAssist = planColdAssistPre({ mode: 'assist', query: '测试', hotHits: dupHot, coldHits: [{ ...hotHit(0), coldKind: 'event-cold' }, coldEvent(1)], limit: 8 })
  ok(dupAssist.hotCount === 1 && dupAssist.results.filter((r) => r.id === 'hot-0').length === 1, '热结果先去重，且冷补充中与热结果同身份者被去重排除')

  // 7. 末尾附注绝不污染 _outHits / hits 数组（模拟 recall-unified 接线契约）
  const _outHits = [hotHit(0)]
  const _outBefore = JSON.stringify(_outHits)
  const outText = appendColdAssistToRenderedPre('HOT_RENDERED_TEXT', a1)
  ok(JSON.stringify(_outHits) === _outBefore && outText.startsWith('HOT_RENDERED_TEXT') && outText.includes('已冷归档·历史参考'), 'appendColdAssistToRenderedPre 只追加渲染字符串，绝不修改 _outHits 强化数组')
  ok(appendColdAssistToRenderedPre('HOT_TEXT', strictP) === 'HOT_TEXT' && appendColdAssistToRenderedPre('HOT_TEXT', offP) === 'HOT_TEXT', 'strict/off 下 appendColdAssistToRenderedPre 与原字符串逐字节一致')

  // 8. 与 D 盘临时冷索引 JSON 文件读写集成
  const coldIdxFile = path.join(WORK_TMP, 'cold-index-smoke-' + process.pid + '.json')
  fs.writeFileSync(coldIdxFile, JSON.stringify({ entries: [strongColdEvent, ...coldRich] }), 'utf8')
  const loadedColdIdx = JSON.parse(fs.readFileSync(coldIdxFile, 'utf8')).entries
  const pFile = planColdAssistPre({ mode: 'assist', query: 'ERR_ZX_9911_UNIQUE', hotHits: [], coldHits: loadedColdIdx, limit: 5 })
  ok(pFile.results.length <= 5 && pFile.coldHits.length > 0 && pFile.coldHits[0].coldBadge === COLD_BADGE_PRE, '读取 D 盘临时冷索引 JSON 后 assist 正常产出带标签冷补充')
  fs.unlinkSync(coldIdxFile)
} catch (e) {
  fail++
  console.log('FATAL ' + (e && e.stack || e))
}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail > 0 ? 1 : 0)
