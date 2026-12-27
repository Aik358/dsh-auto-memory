#!/usr/bin/env node
/** smoke-test-timeline-evidence.mjs —— lib/timeline-evidence.js CR-10 验收（真 import + 真合成会话核验 + 15 组反例）。
 *  临时目录显式放 D:/mv2-research-output/tmp/tlmod-work/（绝不用 os.tmpdir()、不写 C 盘），finally 中清理。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'

const mod = await import(new URL('../../lib/timeline-evidence.js', import.meta.url).href)
const { originForMemoryWrite, verifyCheckpointOrigin } = await import(new URL('../../lib/event-origin.js', import.meta.url).href)
const { readSessionWindow, computeSessionWindowOriginDigest } = await import(new URL('../../lib/session-transcript.js', import.meta.url).href)

const {
  EVIDENCE_LEVELS_PRE,
  classifyCheckpointEvidencePre,
  validateOriginTargetsStrictPre,
  parseWaterCheckpointRefPre,
} = mod

let pass = 0, fail = 0
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('PASS ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
  else { fail++; console.log('FAIL ' + name + (detail !== '' ? '  =>  ' + detail : '')) }
}
function eq(a, b, name) { ok(Object.is(a, b), name, JSON.stringify(a) + ' vs ' + JSON.stringify(b)) }

ok(JSON.stringify(EVIDENCE_LEVELS_PRE) === JSON.stringify(['A', 'B', 'C', 'D']), '[常量] EVIDENCE_LEVELS_PRE = [A,B,C,D]')
ok(typeof classifyCheckpointEvidencePre === 'function' && typeof validateOriginTargetsStrictPre === 'function', '[真import] 两个核心函数均已导出')

// ── 工具：构造符合 Lead 契约的 origin 与 window 消息（默认真人完整未截断） ──
const SID = 'session-evidence-test-0001'
function makeOrigin(seqs, overrides = {}) {
  return {
    version: 1,
    sessionId: SID,
    seqs: seqs.slice(),
    turn: 3,
    sourceHash: 'sha256:' + '0'.repeat(64), // 占位，下面按真实 digest 填入
    normalization: 'origin-visible-v1',
    ...overrides,
  }
}
function makeMsg(seq, text, extra = {}) {
  return { seq, role: 'user', text, sourceKind: 'user', legacyUser: false, truncated: false, surface: 'current', ...extra }
}
function buildVerifiedPair(seqsAndTexts) {
  const seqs = seqsAndTexts.map((x) => x[0])
  const messages = seqsAndTexts.map(([seq, text, extra]) => makeMsg(seq, text, extra))
  const hex = computeSessionWindowOriginDigest(SID, messages, seqs)
  const origin = makeOrigin(seqs, { sourceHash: 'sha256:' + hex })
  const window = {
    ok: true,
    sessionId: SID,
    messages,
    requestedSeqsFound: seqs.slice(),
    partial: false,
    originVerified: true,
  }
  return { origin, window }
}

// ── 0. 真实 verifyCheckpointOrigin + 真实合成 session.v4.jsonl.zstd 端到端核验 ──
const TMP_ROOT = 'D:/mv2-research-output/tmp/tlmod-work/evidence-e2e-' + process.pid + '-' + Date.now()
const workspaceCwd = path.join(TMP_ROOT, 'workspace')
const sessionsRoot = path.join(TMP_ROOT, 'sessions')
const groupDir = path.join(sessionsRoot, 'fake-ws')
const folder = path.join(groupDir, SID)
const logFile = path.join(folder, 'session.v4.jsonl.zstd')

const baseEv = (type, seq, data = {}) => ({ type, seq, time: 1700000000000 + seq, data })
const blocks = (t) => [{ type: 'text', text: t }]
const userEv = (seq, text, kind = 'user') => ({ ...baseEv('user/message', seq, { ...(kind ? { source: { kind } } : {}), content: blocks(text) }), surfaceOp: 'append' })
const callEv = (seq, callId = 'call-1') => baseEv('tool/call', seq, { callId, name: 'memory_event', arguments: '{}' })
const turnEv = (seq, turn = 1) => baseEv('turn/start', seq, { turn })

function captureOriginAndWindow(sessionEvents, { addIntegrityFields = true } = {}) {
  const pointer = originForMemoryWrite({
    agent: { session: { id: SID, snapshotEvents: () => sessionEvents } },
    callId: 'call-1',
  })
  if (!pointer) return { pointer: undefined }
  const rows = [{ type: 'session', id: SID, cwd: workspaceCwd, version: 4, createdAt: 1700000000000 }, ...sessionEvents]
    .map((v) => JSON.stringify(v)).join('\n') + '\n'
  fs.writeFileSync(logFile, zstdCompressSync(Buffer.from(rows, 'utf8')))
  return { pointer, logFile }
}

try {
  fs.mkdirSync(workspaceCwd, { recursive: true })
  fs.mkdirSync(folder, { recursive: true })

  // E2E 1: 明确真人消息 + 插件注入 + runtime-context 注入混合 → origin 只含真人 seq
  {
    const events = [
      turnEv(10, 1),
      userEv(11, '【记忆系统】自动投递内容', 'plugin'),
      userEv(12, '请帮我确认侧边栏四级证据的严格核验规则'),
      userEv(13, 'runtime context 注入块', 'runtime-context'),
      callEv(14, 'call-1'),
    ]
    const { pointer } = captureOriginAndWindow(events)
    ok(!!pointer && JSON.stringify(pointer.seqs) === '[12]' && typeof pointer.sourceHash === 'string', '[E2E真采集] originForMemoryWrite 只取 source.kind=user 的 seq 并产出真实 sha256', JSON.stringify(pointer && pointer.seqs))
    const vr = await verifyCheckpointOrigin({ origin: pointer, workspaceCwd, sessionsRoot })
    ok(vr.verified === true, '[E2E真核验] verifyCheckpointOrigin 对未改动的真实会话返回 verified=true')
    // 对真实窗口读回模拟补齐 search-p0 的 3 个新字段后：A 级放行
    const windowNew = { ...vr.window, messages: vr.window.messages.map((m) => ({ ...m, sourceKind: 'user', legacyUser: false, truncated: m.text.length >= 32768 })) }
    const strict = validateOriginTargetsStrictPre(pointer, windowNew)
    ok(strict.ok === true, '[E2E真指纹] 独立严格复核 + computeSessionWindowOriginDigest 重算指纹通过', JSON.stringify(strict.reasons))
    const clsA = classifyCheckpointEvidencePre({ kind: 'progress', text: '...', origin: pointer }, { workspaceAuthorized: true, verifyResult: { verified: true, window: windowNew } })
    eq(clsA.level, 'A', '[E2E分级] 真 origin + 补齐字段的真窗口 + 工作区授权 → A')
    eq(clsA.kindLabel, 'verified-dialogue', '[E2E分级] A 级 kindLabel=verified-dialogue')
    // 旧版 readSessionWindow 缺三字段的旧窗口：显式剥字段模拟旧返回，必须 fail-closed 绝不 A（新窗口 vr 现已自带三字段，给 A 属预期）
    const vrLegacyStripped = Object.assign({}, vr, { window: Object.assign({}, vr.window, { messages: (vr.window && vr.window.messages || []).map((m) => { const { sourceKind, legacyUser, truncated, ...rest } = m; return rest }) }) })
    const clsOld = classifyCheckpointEvidencePre({ kind: 'progress', origin: pointer }, { workspaceAuthorized: true, verifyResult: vrLegacyStripped })
    ok(clsOld.level !== 'A' && clsOld.warnings.length > 0, '[防旧窗口假 verified] 显式剥离三字段的旧窗口必须 fail-closed 不升级 A（而新窗口自动可升 A）', clsOld.level + ' warnings=' + clsOld.warnings.length)
  }

  // E2E 2: 06-blank 纯空白消息：verifyCheckpointOrigin 真返回 verified=true，但独立复核必须拦住
  {
    const { pointer } = captureOriginAndWindow([turnEv(10, 1), userEv(11, '   '), callEv(12, 'call-1')])
    const vr = await verifyCheckpointOrigin({ origin: pointer, workspaceCwd, sessionsRoot })
    ok(vr.verified !== true, '[防回归 §3.1-06] 修复后 verifyCheckpointOrigin 对纯空白消息不再误报 verified=true（旧版曾为 true）', String(vr.verified))
    const cls = classifyCheckpointEvidencePre({ kind: 'progress', origin: pointer }, { workspaceAuthorized: true, verifyResult: vr })
    ok(cls.level !== 'A', '[复现 §3.1-06] 纯空白消息绝不 A', 'level=' + cls.level)
  }

  // E2E 3: 07-mixed 正文+空白：[11,12] 只读到 [11]
  {
    const { pointer } = captureOriginAndWindow([turnEv(10, 1), userEv(11, 'One.'), userEv(12, '  '), callEv(13, 'call-1')])
    const vr = await verifyCheckpointOrigin({ origin: pointer, workspaceCwd, sessionsRoot })
    ok(vr.verified !== true, '[防回归 §3.1-07] 修复后 verifyCheckpointOrigin 对 [11,12] 只读 [11] 不再误报 verified=true（旧版曾为 true）', String(vr.verified))
    const cls = classifyCheckpointEvidencePre({ kind: 'progress', origin: pointer }, { workspaceAuthorized: true, verifyResult: vr })
    ok(cls.level !== 'A' && cls.warnings.some((w) => w.includes('锚点不完整')), '[复现 §3.1-07] [11,12] 缺 12 绝不 A 且明示锚点不完整', 'level=' + cls.level)
  }

  // E2E 4: 08-long 34000 字截成 32768：即使 search-p0 未正确标 truncated（漏标）也能靠指纹复核双保险；显式标 truncated 更拦得住
  {
    const longText = 'Q'.repeat(34000)
    const { pointer } = captureOriginAndWindow([turnEv(10, 1), userEv(11, longText), callEv(12, 'call-1')])
    const vr = await verifyCheckpointOrigin({ origin: pointer, workspaceCwd, sessionsRoot })
    eq(vr.verified, true, '[复现 §3.1-08] 真实 verifyCheckpointOrigin 对 34000→32768 截断也误报 verified=true')
    const cls = classifyCheckpointEvidencePre({ kind: 'progress', origin: pointer }, { workspaceAuthorized: true, verifyResult: vr })
    ok(cls.level !== 'A', '[复现 §3.1-08] 超长文本旧窗口无 truncated 标识 → 绝不 A')
  }

  // E2E 5: 09-legacy 无 source.kind 的旧式用户消息 → legacyUser=true → 绝不 A
  {
    const { pointer, logFile: lf } = (() => {
      const evs = [turnEv(10, 1), userEv(11, '旧式无来源用户消息', null), callEv(12, 'call-1')]
      // originForMemoryWrite 只认 source.kind==='user'，故手动构造 legacy 窗口消息验证窗口层拦截
      void evs
      return { pointer: null, logFile: null }
    })()
    void pointer; void lf
    const pair = buildVerifiedPair([[11, 'Legacy text']])
    const winLegacy = {
      ...pair.window,
      messages: [makeMsg(11, 'Legacy text', { legacyUser: true, sourceKind: undefined })],
    }
    const cls = classifyCheckpointEvidencePre({ kind: 'progress', origin: pair.origin }, { workspaceAuthorized: true, verifyResult: { verified: true, window: winLegacy } })
    ok(cls.level !== 'A' && cls.warnings.some((w) => w.includes('非明确真人来源')), '[复现 §3.1-09] legacyUser=true / 缺 source.kind=user → 绝不 A', cls.level)
  }

  // E2E 6: 11-changed 文本改变 → verifyCheckpointOrigin 真返回 verified=false, code=origin-hash-mismatch
  {
    const origEvents = [turnEv(10, 1), userEv(12, 'Original text before change'), callEv(13, 'call-1')]
    const { pointer } = captureOriginAndWindow(origEvents)
    captureOriginAndWindow([turnEv(10, 1), userEv(12, 'Changed text after write'), callEv(13, 'call-1')])
    const changed = await verifyCheckpointOrigin({ origin: pointer, workspaceCwd, sessionsRoot })
    eq(changed.verified, false, '[复现 §3.1-11] 真实文本被改后 verifyCheckpointOrigin verified=false')
    eq(changed.code, 'origin-hash-mismatch', '[复现 §3.1-11] 返回 code=origin-hash-mismatch')
    const cls = classifyCheckpointEvidencePre({ kind: 'progress', origin: pointer }, { workspaceAuthorized: true, verifyResult: changed })
    ok(cls.level !== 'A' && cls.warnings.some((w) => w.includes('指纹未通过')), '[哈希 mismatch] 绝不 A 且 warnings 含「指纹未通过」', 'level=' + cls.level + ' warn=' + JSON.stringify(cls.warnings))
  }
} finally {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch (_) {}
}

// ── 15 组系统反例矩阵（纯函数独立复核 validateOriginTargetsStrictPre + classifyCheckpointEvidencePre） ──
const matrix = []
function addCase(id, desc, origin, windowRes, vrExtra = {}, optsExtra = {}) {
  const verifyResult = windowRes
    ? { verified: true, window: windowRes, missingSeqs: [], partial: windowRes.partial === true, ...vrExtra }
    : { verified: false, code: (vrExtra && vrExtra.code) || 'origin-hash-mismatch', ...vrExtra }
  const strict = validateOriginTargetsStrictPre(origin, windowRes ? { ...windowRes, ...(vrExtra || {}) } : windowRes)
  const cls = classifyCheckpointEvidencePre({ kind: 'progress', text: 'x', origin }, { workspaceAuthorized: true, verifyResult, ...optsExtra })
  matrix.push({ id, desc, expectA: false, strict, cls })
  return cls
}

// 01 正常完整匹配 → A
{
  const p = buildVerifiedPair([[11, '真实用户问题一'], [12, '真实用户补充二']])
  const strict = validateOriginTargetsStrictPre(p.origin, p.window)
  const cls = classifyCheckpointEvidencePre({ origin: p.origin }, { workspaceAuthorized: true, verifyResult: { verified: true, window: p.window } })
  ok(strict.ok === true && cls.level === 'A', '[反例矩阵 01] 正常完整匹配 → strict.ok 且 level=A')
  // 附带 1 条邻近助手回复（非目标 seq）不能污染 A 判定也不能被当作用户原话
  const winWithNeighbor = { ...p.window, messages: [...p.window.messages, makeMsg(13, '助手回复', { role: 'assistant', sourceKind: undefined })] }
  const strictN = validateOriginTargetsStrictPre(p.origin, winWithNeighbor)
  ok(strictN.ok === true, '[反例矩阵 01b] 邻近助手消息不参与目标指纹且不影响目标严格核验')
}

// 02 目标 [11,12] 只读到 [11]（messages 少项）→ 绝不 A
addCase('02', 'missing 12 in messages',
  buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).origin,
  { ...buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).window, messages: [makeMsg(11, 'One.')], requestedSeqsFound: [11] })

// 02b §3.1-07 真源同构场景：seq 12 在写入时因纯空白被略过，故 origin.sourceHash 只覆盖了 [11] 的正文；
// 读回窗口已补齐新字段（sourceKind/truncated 均合格），seq 12 不在 messages 中（missingSeqs=['12']）。
// 此时重算哈希与 sourceHash 一致——【唯一】能拦住假 A 的就是 missingSeqs 目标完整性检查！
{
  const hexOnly11 = computeSessionWindowOriginDigest(SID, [{ seq: 11, role: 'user', text: 'One.' }], [11, 12])
  const originSkipBlank = makeOrigin([11, 12], { sourceHash: 'sha256:' + hexOnly11 })
  const winOnly11New = { ok: true, sessionId: SID, messages: [makeMsg(11, 'One.')], requestedSeqsFound: [11], missingSeqs: [12], partial: false, originVerified: true }
  const strictSB = validateOriginTargetsStrictPre(originSkipBlank, winOnly11New)
  const clsSB = classifyCheckpointEvidencePre({ origin: originSkipBlank }, { workspaceAuthorized: true, verifyResult: { verified: true, window: winOnly11New } })
  ok(strictSB.ok === false && strictSB.missingSeqs.includes(12) && clsSB.level !== 'A', '[CR-10 缺12] [11,12] 缺 12（sourceHash 仅覆盖 [11]、重算指纹相符但缺 12）→ 绝不 A', 'level=' + clsSB.level)
}

// 03 目标 [11,12] messages 有 12 但 requestedSeqsFound 缺 12 → 绝不 A
addCase('03', 'requestedSeqsFound missing 12',
  buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).origin,
  { ...buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).window, requestedSeqsFound: [11] })

// 04 显式 missingSeqs=['12'] → 绝不 A
addCase('04', 'explicit missingSeqs',
  buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).origin,
  buildVerifiedPair([[11, 'One.'], [12, 'Two.']]).window,
  { missingSeqs: ['12'] })

// 05 空白消息（text='   '）→ 绝不 A
addCase('05', 'blank text',
  buildVerifiedPair([[11, '   ']]).origin,
  buildVerifiedPair([[11, '   ']]).window)

// 06 单条截断 truncated=true → 绝不 A
{
  const long = 'A'.repeat(33000)
  const truncatedText = long.slice(0, 32768)
  // 注意：若有人把 origin 哈希直接算在截断文本上，truncated=true 单独也必须拦住！
  const hexOnTrunc = computeSessionWindowOriginDigest(SID, [{ seq: 11, role: 'user', text: truncatedText }], [11])
  const origin = makeOrigin([11], { sourceHash: 'sha256:' + hexOnTrunc })
  const win = { ok: true, sessionId: SID, messages: [makeMsg(11, truncatedText, { truncated: true })], requestedSeqsFound: [11], partial: false, originVerified: true }
  addCase('06', 'truncated=true even with matching hash', origin, win)
  // 08-long 场景：截断文本碰巧与 origin.sourceHash 一致（origin 写入端也截断），但消息 32768 未标 truncated=false 也拦
  const winNoFlag = { ...win, messages: [makeMsg(11, truncatedText, { truncated: undefined })] }
  const clsNoFlag = classifyCheckpointEvidencePre({ origin }, { workspaceAuthorized: true, verifyResult: { verified: true, window: winNoFlag } })
  ok(clsNoFlag.level !== 'A', '[反例矩阵 06b] truncated 未显式 false（缺字段）也 fail-closed 不升级 A')
}

// 07 legacyUser=true 但 sourceKind='user' → 绝不 A
addCase('07', 'legacyUser=true',
  buildVerifiedPair([[11, 'Legacy msg']]).origin,
  { ...buildVerifiedPair([[11, 'Legacy msg']]).window, messages: [makeMsg(11, 'Legacy msg', { legacyUser: true })] })

// 08 legacyUser=false 但 sourceKind='plugin' → 绝不 A
addCase('08', 'sourceKind=plugin',
  buildVerifiedPair([[11, 'Plugin injected']]).origin,
  { ...buildVerifiedPair([[11, 'Plugin injected']]).window, messages: [makeMsg(11, 'Plugin injected', { sourceKind: 'plugin' })] })

// 09 role='assistant'（助手复述用户话）→ 绝不 A
addCase('09', 'role=assistant',
  buildVerifiedPair([[11, 'Assistant quoting user']]).origin,
  { ...buildVerifiedPair([[11, 'Assistant quoting user']]).window, messages: [makeMsg(11, 'Assistant quoting user', { role: 'assistant' })] })

// 10 partial=true（未读完 EOF 提前停止）→ 绝不 A
addCase('10', 'partial=true',
  buildVerifiedPair([[11, 'Partial read text']]).origin,
  { ...buildVerifiedPair([[11, 'Partial read text']]).window, partial: true })

// 11 verifyResult.verified=true 但 allTruncatedFree=false → 绝不 A
{
  const p = buildVerifiedPair([[11, 'AllTruncatedFree false case']])
  const cls = classifyCheckpointEvidencePre({ origin: p.origin }, { workspaceAuthorized: true, verifyResult: { verified: true, window: p.window, allTruncatedFree: false } })
  ok(cls.level !== 'A', '[反例矩阵 11] allTruncatedFree=false → 绝不 A')
}

// 12 verifyResult.allNonEmpty=false → 绝不 A
{
  const p = buildVerifiedPair([[11, 'AllNonEmpty false case']])
  const cls = classifyCheckpointEvidencePre({ origin: p.origin }, { workspaceAuthorized: true, verifyResult: { verified: true, window: p.window, allNonEmpty: false } })
  ok(cls.level !== 'A', '[反例矩阵 12] allNonEmpty=false → 绝不 A')
}

// 13 工作区未授权 workspaceAuthorized=false → D 且不泄露 sessionId/seqs
{
  const p = buildVerifiedPair([[11, 'Secret text']])
  const cls = classifyCheckpointEvidencePre({ origin: p.origin }, { workspaceAuthorized: false, verifyResult: { verified: true, window: p.window } })
  const json = JSON.stringify(cls)
  ok(cls.level === 'D' && !json.includes(SID) && !json.includes('11'), '[反例矩阵 13] 工作区未授权 → D 级且不泄露坐标', 'level=' + cls.level)
  const clsUndef = classifyCheckpointEvidencePre({ origin: p.origin }, { verifyResult: { verified: true, window: p.window } })
  ok(clsUndef.level !== 'A', '[反例矩阵 13b] workspaceAuthorized 未显式 true → 绝不 A')
}

// 14 会话已删除 / 文件读回 ok=false code=session-not-found → 绝不 A
addCase('14', 'window session-not-found',
  buildVerifiedPair([[11, 'Deleted session msg']]).origin,
  { ok: false, code: 'session-not-found', messages: undefined },
  { verified: false, code: 'session-not-found' })

// 15 surface 后续被折叠窗口不完整（surfaceKnown=false）或 originVerified=false → 绝不 A
addCase('15a', 'surfaceKnown=false (后续折叠无法确认)',
  buildVerifiedPair([[11, 'Folded target text']]).origin,
  { ...buildVerifiedPair([[11, 'Folded target text']]).window, surfaceKnown: false })
addCase('15b', 'window.originVerified=false',
  buildVerifiedPair([[11, 'OriginVerified false text']]).origin,
  { ...buildVerifiedPair([[11, 'OriginVerified false text']]).window, originVerified: false })

for (const m of matrix) {
  ok(m.strict.ok === false && m.cls.level !== 'A', '[反例矩阵 ' + m.id + '] ' + m.desc + ' ⇒ strict.ok=false 且 level!=A', 'level=' + m.cls.level + ' kindLabel=' + m.cls.kindLabel)
}

// 候选搜索线索负路径：绝不泄露工具原始参数、密码 token 或超长日志
{
  const cp = { kind: 'progress', at: 1700000000000, idemKey: 'verify-tl-123456', text: '完成了 timeline-evidence 四级证据核验 password=hunter2supersecret123 token=abcdef0123456789abcdef0123456789 C:/Users/JH/.dsh/secret.md 「唯一短语证据核验」' }
  const cls = classifyCheckpointEvidencePre(cp, { eventId: 'evt_12345678' })
  const hintsJson = JSON.stringify(cls.searchHints || {})
  eq(cls.level, 'C', '[普通文本] 无 origin 的普通文本默认 C 级 candidate-search')
  eq(cls.kindLabel, 'candidate-search', '[普通文本] kindLabel=candidate-search')
  ok(!hintsJson.includes('hunter2') && !hintsJson.includes('abcdef0123456789') && !hintsJson.includes('secret.md'), '[检索词脱敏] searchHints 不含密码/token/本机用户路径', hintsJson)
  ok(hintsJson.includes('evt_12345678') && hintsJson.includes('verify-tl-123456'), '[定向线索] searchHints.targeted 携带 eventId 与 idemKey 供 tool-call 定向查')
}

// ── Inbox 来源分级 ──
{
  for (const cp of [
    { kind: 'progress', sourceRecordId: 'rec_abcdef01', text: '认领内容' },
    { kind: 'progress', idemKey: 'inbox-claim:rec_abcdef02', text: '认领内容' },
    { kind: 'progress', sourceRef: 'inbox:rec_abcdef03', text: '认领内容' },
  ]) {
    const cls = classifyCheckpointEvidencePre(cp, { eventId: 'evt_00000001' })
    eq(cls.level, 'B', '[Inbox] ' + (cp.sourceRecordId || cp.idemKey || cp.sourceRef) + ' → level=B')
    eq(cls.kindLabel, 'inbox-source', '[Inbox] kindLabel=inbox-source')
    ok(cls.actions.some((a) => a.id === 'viewInboxRecord' && a.label === '查看原始随记' && /^rec_/.test(a.inboxRecordId)), '[Inbox] 提供「查看原始随记」动作且只带内部 inboxRecordId')
    eq(cls.actions.some((a) => a.sessionId), false, '[Inbox] 不把随记 origin 字符串当对话 sessionId 动作')
  }
  // 关联校验：linkedEventId 相符 vs 不符
  const linked = classifyCheckpointEvidencePre({ sourceRecordId: 'rec_abcdef01' }, { eventId: 'evt_00000001', inboxRecord: { id: 'rec_abcdef01', status: 'claimed', linkedEventId: 'evt_00000001' } })
  ok(linked.level === 'B' && linked.inboxMeta.linkedToThisEvent === true, '[Inbox] linkedEventId 相符时确认关联仍为 B（对话仍非 A）')
  const mismatched = classifyCheckpointEvidencePre({ sourceRecordId: 'rec_abcdef01' }, { eventId: 'evt_00000001', inboxRecord: { id: 'rec_abcdef01', status: 'claimed', linkedEventId: 'evt_99999999' } })
  ok(mismatched.level === 'B' && mismatched.warnings.some((w) => w.includes('不一致')), '[Inbox负路径] linkedEventId 不符给出警示')
}

// ── 文件来源分级 ──
{
  const cp = { kind: 'handoff', sourceRef: 'handoff/handoff-2026-12-26-120000.md', quoteLine: 25, rawSha256: 'a'.repeat(64), normalizedSha256: 'b'.repeat(64) }
  const cls = classifyCheckpointEvidencePre(cp, { fileVerified: true })
  eq(cls.level, 'B', '[文件已核验] level=B')
  eq(cls.kindLabel, 'file-source', '[文件已核验] kindLabel=file-source')
  ok(cls.actions.some((a) => a.filePath === cp.sourceRef && a.line === 25), '[文件已核验] 带 {filePath, line: 25} 的 openFileLine 建议', JSON.stringify(cls.actions))

  // 负路径：文件指纹未核验 / 只有文件名 / quoteLine 非整数或负数 → 绝不生成打开动作
  const unver = classifyCheckpointEvidencePre({ ...cp }, { fileVerified: false })
  ok(unver.level !== 'B' || unver.kindLabel !== 'file-source', '[文件未核验负路径] fileVerified=false 不给 file-source')
  ok(!unver.actions.some((a) => a.filePath), '[文件未核验负路径] 不生成直接文件导航动作')
  const fakeLine = classifyCheckpointEvidencePre({ ...cp, quoteLine: -5 }, { fileVerified: true })
  ok(fakeLine.level === 'B' && !fakeLine.actions.some((a) => a.line !== undefined), '[文件行号负路径] quoteLine=-5 非法行号不附 line 参数')
  const bareName = classifyCheckpointEvidencePre({ kind: 'handoff', sourceRef: 'notes.md' }, { fileVerified: false })
  ok(!bareName.actions.some((a) => a.filePath), '[复现 §3.1-12] 单一文件名 pointer-unverified 不直接打开')
}

// ── 水位上下文解析（精确格式 + 负路径） ──
{
  const compactCp = { kind: 'water', sourceRef: 'auto:water', idemKey: 'water:' + encodeURIComponent('sess-abc-123') + ':compact:482', text: '水位 80%' }
  const parsed = parseWaterCheckpointRefPre(compactCp)
  ok(parsed && parsed.sessionId === 'sess-abc-123' && parsed.seq === 482 && parsed.edge === 'compact', '[水位解析] compact:<seq> 正确解析 sessionId 与 seq', JSON.stringify(parsed))
  const cls = classifyCheckpointEvidencePre(compactCp, { sessionAuthorized: true })
  eq(cls.level, 'B', '[水位解析] sessionAuthorized=true → B')
  eq(cls.kindLabel, 'water-context', '[水位解析] kindLabel=water-context')

  const overflowCp = { kind: 'water', sourceRef: 'auto:water', idemKey: 'water:sess%2Fspecial:overflow:99' }
  const pOver = parseWaterCheckpointRefPre(overflowCp)
  ok(pOver && pOver.seq === 99 && pOver.edge === 'overflow', '[水位解析] overflow:<seq> 与 URL 编码 sessionId 正确解析', JSON.stringify(pOver))

  // 负路径 1：water-band 后缀绝不解析为 seq
  const bandCp = { kind: 'water', sourceRef: 'auto:water', idemKey: 'water:sess-abc-123:water-band:high' }
  eq(parseWaterCheckpointRefPre(bandCp), null, '[水位负路径] idemKey 为 water-band:<band> → 返回 null')
  eq(parseWaterCheckpointRefPre({ kind: 'water', sourceRef: 'water-band-low', idemKey: 'water-band-low' }), null, '[水位负路径] sourceRef 塞进 water-band-low → 不被误解析')
  const bandCls = classifyCheckpointEvidencePre({ kind: 'water', sourceRef: 'auto:water', idemKey: 'water-band-low' }, { sessionAuthorized: true })
  ok(bandCls.level !== 'B' && bandCls.kindLabel !== 'water-context' && !bandCls.actions.some((a) => a.aroundSeq !== undefined), '[水位负路径] water-band-low 不生成带 seq 的 B 级动作', bandCls.level + '/' + bandCls.kindLabel)

  // 负路径 2：普通文本检查点塞进同样的 idemKey 但 kind/sourceRef 不符 → 不具备可信度
  eq(parseWaterCheckpointRefPre({ kind: 'progress', sourceRef: 'auto:water', idemKey: 'water:s1:compact:12' }), null, '[水位负路径] kind=progress 伪造 water 键 → 拒绝解析')
  eq(parseWaterCheckpointRefPre({ kind: 'water', sourceRef: 'user-note', idemKey: 'water:s1:compact:12' }), null, '[水位负路径] sourceRef!=auto:water → 拒绝解析')

  // 负路径 3：sessionAuthorized 非 true → 降级 D 且不泄露 sessionId
  const unauth = classifyCheckpointEvidencePre(compactCp, { sessionAuthorized: false })
  eq(unauth.level, 'D', '[水位权限] sessionAuthorized=false → D')
  ok(!JSON.stringify(unauth).includes('sess-abc-123'), '[水位权限] 未授权时不泄露 sessionId')
}

// 导出严格校验函数可直接复用（供 Lead 修 event-origin.js）
ok(typeof mod.validateOriginTargetsStrictPre === 'function', '[导出] validateOriginTargetsStrictPre 独立可复用')
{
  const p = buildVerifiedPair([[11, 'One.'], [12, 'Two.']])
  const directWrap = validateOriginTargetsStrictPre(p.origin, { verified: true, window: p.window, missingSeqs: ['12'] })
  ok(directWrap.ok === false && directWrap.missingSeqs.includes(12), '[兼容性] 直接传 verifyResult 包装对象时也能正确合并 missingSeqs')
}

console.log('\n── timeline-evidence 验收：' + pass + ' PASS / ' + fail + ' FAIL ──')
if (fail > 0) process.exit(1)