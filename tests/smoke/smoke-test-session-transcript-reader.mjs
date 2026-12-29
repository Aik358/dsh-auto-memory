import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { zstdCompressSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { searchSessionTranscript, formatSessionTranscriptResult, readSessionWindow, computeSessionWindowOriginDigest } from '../../lib/session-transcript.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-session-transcript-'))
const savedHome = process.env.DSH_HOME
let passCount = 0
let failCount = 0
const groupResults = []

function ok(cond, label) {
  assert.ok(cond, label)
  passCount++
}
function eq(a, b, label) {
  assert.equal(a, b, label + ' (got=' + JSON.stringify(a) + ', want=' + JSON.stringify(b) + ')')
  passCount++
}

// Build multi-frame .jsonl.zstd: each chunk is compressed independently then concatenated.
function packFrames(frameStrings) {
  const bufs = []
  for (const chunk of frameStrings) {
    const text = Array.isArray(chunk) ? chunk.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') + '\n' : chunk
    bufs.push(zstdCompressSync(Buffer.from(text, 'utf8')))
  }
  return Buffer.concat(bufs)
}

function mkSessionDir(sessionsRoot, wsSlug, sessionId, fileName = 'session.v4.jsonl.zstd') {
  const dir = path.join(sessionsRoot, wsSlug, sessionId)
  fs.mkdirSync(dir, { recursive: true })
  return { dir, filePath: path.join(dir, fileName) }
}

function writeSession(sessionsRoot, wsSlug, sessionId, header, frameGroups, opts = {}) {
  const { dir, filePath } = mkSessionDir(sessionsRoot, wsSlug, sessionId, opts.fileName || 'session.v4.jsonl.zstd')
  const groups = [[header], ...frameGroups]
  fs.writeFileSync(filePath, opts.customBytes || packFrames(groups))
  if (opts.mtimeMs != null) fs.utimesSync(filePath, new Date(opts.mtimeMs), new Date(opts.mtimeMs))
  return { dir, filePath }
}

const userEv = (seq, text, kind = 'user', extra = {}) => ({
  type: 'user/message', seq, time: Date.UTC(2026, 11, 20, 10, 0, 0) + seq * 1000,
  data: { role: 'user', content: [{ type: 'text', text }], source: { kind } },
  ...extra,
})
const asstEv = (seq, blocks, extra = {}) => ({
  type: 'assistant/message', seq, time: Date.UTC(2026, 11, 20, 10, 0, 0) + seq * 1000,
  data: { turn: 1, step: 1, message: { role: 'assistant', content: blocks } },
  ...extra,
})

async function runGroup(id, title, fn) {
  const t0 = Date.now()
  try {
    await fn()
    const ms = Date.now() - t0
    groupResults.push({ id, title, ok: true, ms })
    console.log('GROUP ' + id + ' PASS (' + ms + ' ms) — ' + title)
  } catch (err) {
    failCount++
    groupResults.push({ id, title, ok: false, ms: Date.now() - t0, error: err && err.stack ? err.stack : String(err) })
    console.error('GROUP ' + id + ' FAIL — ' + title)
    console.error(err && err.stack ? err.stack : err)
  }
}

try {
  process.env.DSH_HOME = tmpRoot
  const sessionsRoot = path.join(tmpRoot, 'sessions')
  fs.mkdirSync(sessionsRoot, { recursive: true })
  const wsA = path.join(tmpRoot, 'workspace-alpha')
  const wsB = path.join(tmpRoot, 'workspace-beta')
  fs.mkdirSync(wsA, { recursive: true })
  fs.mkdirSync(wsB, { recursive: true })
  const now = Date.now()

  // ── 1. 真人 vs 注入过滤 ───────────────────────────────────────────────────
  await runGroup(1, '真人 vs 注入过滤（50+ 条 plugin/runtime-context/skill-catalog 跳过，计数准确）', async () => {
    const sRoot = path.join(tmpRoot, 'g1-sessions')
    const injectedKinds = ['plugin', 'runtime-context', 'skill-catalog']
    const injectEvents = []
    let seq = 10
    for (let i = 0; i < 60; i++) {
      const kind = injectedKinds[i % 3]
      injectEvents.push(userEv(seq++, '【注入噪声词 ZebraNoise883】第 ' + i + ' 条，也含共享词 凤凰协议', kind))
    }
    injectEvents.push({ type: 'user/message', seq: seq++, data: { content: [{ type: 'text', text: '<system-reminder>提醒内容含 ZebraNoise883</system-reminder>' }] } })
    injectEvents.push({ type: 'user/message', seq: seq++, data: { content: [{ type: 'text', text: '无 source 老格式 桂花陈999' }] } })
    writeSession(sRoot, 'ws-a', 's-g1-0001', { type: 'session', version: 4, id: 's-g1-0001', cwd: wsA, createdAt: now }, [injectEvents, [
      userEv(seq++, '真人提出的问题是关于 凤凰协议 的取舍', 'user'),
      userEv(seq++, '第二条真人发言 凤凰协议 细节确认', 'user'),
    ]], { mtimeMs: now })

    const rNoise = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: 'ZebraNoise883', budgetMs: 10000 })
    eq(rNoise.results.length, 0, '纯注入专属词 ZebraNoise883 必须 0 命中（got=' + rNoise.results.length + '）')
    // 2026-12-25 判据更新（Lead 裁定）：无 source 的 legacy <system-reminder> 现同样计入 nonHumanUserSkipped（60 条非 user source.kind + 1 条 legacy reminder = 61），而正常 legacy 真人记录不计入；计数更完整一致，非产品缺陷。
    ok(rNoise.coverage.nonHumanUserSkipped === 61, 'nonHumanUserSkipped 精确等于 61（60 非 user source.kind + 1 legacy reminder，got=' + rNoise.coverage.nonHumanUserSkipped + '）')

    const rShared = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '凤凰协议', limit: 50, budgetMs: 10000 })
    ok(rShared.results.length === 2, '共享词只命中 2 条真人消息（got=' + rShared.results.length + '）')
    ok(rShared.results.every(h => h.role === 'user' && !h.legacyUser), '命中均为非 legacy 真人 user')
    ok(rShared.results.every(h => !h.text.includes('ZebraNoise883')), '结果不含注入文本')
    ok(rShared.coverage.nonHumanUserSkipped === 61, '共享词查询同样跳过 61 条非真人注入（60 source.kind + 1 legacy reminder）')
    const onlyUser = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '取舍', roles: ['user'], budgetMs: 10000 })
    ok(onlyUser.results.length === 1, "roles=['user'] 正常工作")
  const rLegacy = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '桂花陈999', budgetMs: 10000 })
  ok(rLegacy.results.length === 1 && rLegacy.results[0].legacyUser === true, '无 source 非 reminder 老消息标 legacyUser=true（历史用户记录）')
  const fmtR = formatSessionTranscriptResult(rLegacy)
  ok(fmtR.includes('历史用户记录'), 'legacyUser 格式化标签为「历史用户记录」')
  ok(!fmtR.includes('成因未归类') && !fmtR.includes('已记入降级台账'), '无禁用词')
  })

  // ── 2. 助手 text 提取，排除 reasoning / tool-call 参数 ──────────────────────
  await runGroup(2, '助手可见回复提取，reasoning 与 tool-call 参数绝不命中', async () => {
    const sRoot = path.join(tmpRoot, 'g2-sessions')
    writeSession(sRoot, 'ws-a', 's-g2-0001', { type: 'session', version: 4, id: 's-g2-0001', cwd: wsA, createdAt: now }, [[
      asstEv(2, [
        { type: 'reasoning', text: '推理秘密词 NebulaSecret556 绝不可被搜到' },
        { type: 'tool-call', id: 'tc1', name: 'NebulaToolArg999', arguments: JSON.stringify({ cmd: 'ToolArgSecret888 --flag' }) },
        { type: 'text', text: '这是助手给出的可见结论：缓存雪崩靠随机过期时间来缓解。' },
      ]),
      { type: 'tool/call', seq: 3, data: { name: 'NebulaToolArg999', arguments: 'ToolArgSecret888' } },
      { type: 'tool/result', seq: 4, data: { content: [{ type: 'text', text: 'ToolResultOnly777 输出内容' }] } },
      { type: 'system/message', seq: 5, data: { content: [{ type: 'text', text: 'SystemOnlyMsg666' }] } },
      { type: 'reasoning', seq: 6, data: { text: 'TopReasoning555' } },
      // fallback ev.data.content path
      { type: 'assistant/message', seq: 7, time: now, data: { content: [{ type: 'text', text: '降级 content 字段的助手原话 薄荷糖521' }, { type: 'reasoning', text: 'FallbackReason999' }] } },
    ]], { mtimeMs: now })

    const hit = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '缓存雪崩', budgetMs: 10000 })
    eq(hit.results.length, 1, '命中助手可见 text')
    eq(hit.results[0].role, 'assistant', '角色为 assistant')
    ok(!hit.results[0].text.includes('NebulaSecret556'), '返回文本不含 reasoning')
    for (const forbidden of ['NebulaSecret556', 'NebulaToolArg999', 'ToolArgSecret888', 'ToolResultOnly777', 'SystemOnlyMsg666', 'TopReasoning555', 'FallbackReason999']) {
      const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: forbidden, budgetMs: 10000 })
      eq(r.results.length, 0, forbidden + ' 必须 0 命中')
    }
    const fb = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '薄荷糖521', budgetMs: 10000 })
    eq(fb.results.length, 1, 'ev.data.content fallback 生效')
  })

  // ── 3. 损坏容错与 >16 MiB 大文件 ──────────────────────────────────────────
  await runGroup(3, '损坏容错恢复 + >16 MiB 不可压缩大会话完整读取', async () => {
    const sRoot = path.join(tmpRoot, 'g3-sessions')
    // 3a: seq 跳号 + 坏 JSON 行 + 两合法帧之间夹垃圾字节（含伪 magic 前缀）
    const hdr = { type: 'session', version: 4, id: 's-g3-corrupt', cwd: wsA, createdAt: now }
    const f1 = zstdCompressSync(Buffer.from(JSON.stringify(hdr) + '\n' + JSON.stringify(userEv(10, '第一段幸存 桂花糕101')) + '\n' + '{"type":"user/message","seq":11,"data":{"content":[{"type":"text","text":"半截坏JSON', 'utf8'))
    const garbage = Buffer.concat([Buffer.from('THIS-IS-GARBAGE-BYTES\x00\x01\x02\x28\xb5\x2f\xfd\xff\xff\xff', 'latin1'), randomBytes(512)])
    const f2 = zstdCompressSync(Buffer.from(JSON.stringify(userEv(50, '垃圾字节之后恢复的 梅花烙202')) + '\n' + JSON.stringify(userEv(55, '跳号后的另一条 竹叶青303')) + '\n', 'utf8'))
    writeSession(sRoot, 'ws-a', 's-g3-corrupt', hdr, [], { customBytes: Buffer.concat([f1, garbage, f2]), mtimeMs: now })
    const rRecover = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '梅花烙202', budgetMs: 10000 })
    eq(rRecover.results.length, 1, '垃圾字节后拼接的合法帧必须恢复并命中')
    eq(rRecover.results[0].seq, 50, '恢复事件 seq 准确')
    ok(rRecover.coverage.failedFrames >= 1, 'failedFrames 计入损坏段（got=' + rRecover.coverage.failedFrames + '）')
    ok(rRecover.coverage.badJsonLines >= 1, 'badJsonLines 计入未闭合坏行（got=' + rRecover.coverage.badJsonLines + '）')
    const rRecover2 = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '竹叶青303', budgetMs: 10000 })
    eq(rRecover2.results.length, 1, '后续帧继续可读')

    // 3b: >16 MiB compressed size using randomBytes base64 (incompressible).
    const bigRoot = path.join(tmpRoot, 'g3-big-sessions')
    const targetId = 's-g3-bigfile'
    const bigDir = path.join(bigRoot, 'ws-a', targetId)
    fs.mkdirSync(bigDir, { recursive: true })
    const bigPath = path.join(bigDir, 'session.v4.jsonl.zstd')
    const fd = fs.openSync(bigPath, 'w')
    try {
      fs.writeSync(fd, zstdCompressSync(Buffer.from(JSON.stringify(hdrOfBig()) + '\n', 'utf8')))
      const targetCompressed = 17.5 * 1024 * 1024
      let approxCompressed = 0
      let seq = 1
      while (approxCompressed < targetCompressed) {
        const lines = []
        for (let k = 0; k < 16; k++) {
          const payload = randomBytes(48 * 1024).toString('base64') // ~64 KiB incompressible per line
          lines.push(JSON.stringify(userEv(seq++, '随机填充块 ' + payload.slice(0, 64) + ' 数据段 ' + payload)))
        }
        const chunk = Buffer.from(lines.join('\n') + '\n', 'utf8')
        const comp = zstdCompressSync(chunk)
        fs.writeSync(fd, comp)
        approxCompressed += comp.length
      }
      // Buried keyword at the very tail
      const tailEv = userEv(seq, '深水区的最终答案藏在 深渊回响999 里')
      fs.writeSync(fd, zstdCompressSync(Buffer.from(JSON.stringify(tailEv) + '\n', 'utf8')))
    } finally {
      fs.closeSync(fd)
    }
    function hdrOfBig() { return { type: 'session', version: 4, id: targetId, cwd: wsA, createdAt: now } }
    const bigSize = fs.statSync(bigPath).size
    ok(bigSize > 16 * 1024 * 1024, '大文件压缩后尺寸 > 16 MiB（实际 ' + (bigSize / 1024 / 1024).toFixed(2) + ' MiB）')
    const tBig0 = Date.now()
    const rBig = await searchSessionTranscript({ sessionsRoot: bigRoot, currentCwd: wsA, query: '深渊回响999', budgetMs: 60000 })
    const bigMs = Date.now() - tBig0
    eq(rBig.results.length, 1, '尾部关键词 深渊回响999 命中')
    eq(rBig.coverage.oversizedFilesScanned, 1, 'oversizedFilesScanned === 1')
    eq(rBig.coverage.partial, false, '大文件完整读完 partial=false')
    ok(rBig.coverage.framesDecoded >= 20, '分多帧解码帧数 >=20（got=' + rBig.coverage.framesDecoded + '）')
    ok(bigMs < 30000, '单大文件墙钟合理（' + bigMs + ' ms < 30000 ms）')
    console.log('  [METRIC] >16MiB 大文件压缩后=' + (bigSize / 1024 / 1024).toFixed(2) + ' MiB，解压字节=' + (rBig.coverage.bytesRead / 1024 / 1024).toFixed(2) + ' MiB，搜索墙钟=' + bigMs + ' ms，运行时=' + process.version)
  })

  // ── 4. 中文 2 字子串 ─────────────────────────────────────────────────────
  await runGroup(4, '中文 2 字子串「死锁」命中长句', async () => {
    const sRoot = path.join(tmpRoot, 'g4-sessions')
    writeSession(sRoot, 'ws-a', 's-g4-0001', { type: 'session', version: 4, id: 's-g4-0001', cwd: wsA, createdAt: now }, [[
      userEv(1, '在高并发下会不会产生死锁，需要怎么压测验证？'),
      asstEv(2, [{ type: 'text', text: '建议检查锁顺序与事务隔离级别。' }]),
    ]], { mtimeMs: now })
    const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '死锁', budgetMs: 10000 })
    eq(r.results.length, 1, '「死锁」命中 1 条')
    ok(r.results[0].excerpt.includes('死锁'), 'snippet 含关键词')
    const tooShort = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '锁', budgetMs: 10000 })
    eq(tooShort.results.length, 0, '单字查询返回空结果')
    ok(tooShort.note && tooShort.note.includes('查询过短'), '注明查询过短提示')
  })

  // ── 5. shadowed 压缩历史 ─────────────────────────────────────────────────
  await runGroup(5, 'surfaceOp replace 标记 shadowed，普通消息保持 current', async () => {
    const sRoot = path.join(tmpRoot, 'g5-sessions')
    writeSession(sRoot, 'ws-a', 's-g5-0001', { type: 'session', version: 4, id: 's-g5-0001', cwd: wsA, createdAt: now }, [[
      userEv(2, '老需求代号 蓝鲸计划777 第一版方案'),
      userEv(3, '保留不压缩的隔壁消息 蓝鲸计划777 补充说明'),
      userEv(4, '普通未被替换消息 蓝鲸计划777 旁证'),
      { type: 'compaction/summary', seq: 20, data: { summary: '压缩摘要' }, surfaceOp: { op: 'replace', start: 2, end: 2 } },
      userEv(21, '压缩之后的新消息 蓝鲸计划777 后续'),
    ]], { mtimeMs: now })
    const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '蓝鲸计划777', limit: 20, budgetMs: 10000 })
    ok(r.results.length >= 3, 'shadowed 历史消息依然能搜到（got=' + r.results.length + '）')
    const bySeq = new Map(r.results.map(h => [h.seq, h]))
    ok(bySeq.get(2) && bySeq.get(2).surface === 'shadowed', 'seq=2 surface === shadowed（got=' + JSON.stringify(bySeq.get(2) && bySeq.get(2).surface) + '）')
    ok(bySeq.get(4) && bySeq.get(4).surface === 'current', 'seq=4 surface === current')
    ok(bySeq.get(21) && bySeq.get(21).surface === 'current', 'seq=21 surface === current')
    const text = formatSessionTranscriptResult(r)
    ok(text.includes('surface=shadowed（已压缩折叠）'), '格式化文本含 shadowed 折叠标签')
    ok(text.includes('surface=current'), '格式化文本含 surface=current')
  })

  // ── 6. workspaceScope 与 excludeSessionId ────────────────────────────────
  await runGroup(6, "workspaceScope='current' / 'all' 与 excludeSessionId 过滤", async () => {
    const sRoot = path.join(tmpRoot, 'g6-sessions')
    writeSession(sRoot, 'ws-a', 'sess-alpha-1111', { type: 'session', version: 4, id: 'sess-alpha-1111', cwd: wsA, createdAt: now }, [[userEv(1, '跨区暗号 珊瑚岛404 在 A 工作区')]], { mtimeMs: now - 1000 })
    writeSession(sRoot, 'ws-b', 'sess-beta-2222', { type: 'session', version: 4, id: 'sess-beta-2222', cwd: wsB, createdAt: now }, [[userEv(1, '跨区暗号 珊瑚岛404 在 B 工作区')]], { mtimeMs: now })
    writeSession(sRoot, 'ws-a', 'sess-alpha-3333', { type: 'session', version: 4, id: 'sess-alpha-3333', cwd: wsA, createdAt: now }, [[userEv(1, '跨区暗号 珊瑚岛404 在 A 另一个会话')]], { mtimeMs: now - 2000 })
    // Also verify ignore backup / corrupt files & non-session names
    writeSession(sRoot, 'ws-a', 'sess-ignored-9', { type: 'session', version: 4, id: 'sess-ignored-9', cwd: wsA, createdAt: now }, [[userEv(1, '跨区暗号 珊瑚岛404 备份不应读')]], { fileName: 'session.v4.jsonl.zstd.backup', mtimeMs: now })
    writeSession(sRoot, 'ws-a', 'sess-corruptname-9', { type: 'session', version: 4, id: 'sess-corruptname-9', cwd: wsA, createdAt: now }, [[userEv(1, '跨区暗号 珊瑚岛404 corrupt 文件不应读')]], { fileName: 'session.corrupt.jsonl.zstd', mtimeMs: now })

    const rCur = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, workspaceScope: 'current', query: '珊瑚岛404', limit: 20, budgetMs: 10000 })
    ok(rCur.results.length > 0 && rCur.results.every(h => h.workspaceCwd === wsA || normalizeCmp(h.cwd) === normalizeCmp(wsA)), 'current 只含 currentCwd 会话', rCur.results.length)
    eq(rCur.results.length, 2, 'current 范围恰有 2 个目标会话命中')
    ok(rCur.coverage.filesTotal === 2, 'filesTotal 仅计过滤后的目标文件 2（got=' + rCur.coverage.filesTotal + '）')

    const rAll = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, workspaceScope: 'all', query: '珊瑚岛404', limit: 20, budgetMs: 10000 })
    eq(rAll.results.length, 3, 'all 范围含两个工作区共 3 个会话')
    const textAll = formatSessionTranscriptResult(rAll)
    ok(textAll.includes('[工作区: ' + wsB + ']'), 'all 格式化标签带其它工作区 cwd')

    const rExcl = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, workspaceScope: 'all', excludeSessionId: 'sess-alpha-1111', query: '珊瑚岛404', limit: 20, budgetMs: 10000 })
    eq(rExcl.results.length, 2, 'excludeSessionId 排除 sess-alpha-1111')
    ok(rExcl.results.every(h => h.sessionId !== 'sess-alpha-1111'), '排除后无该 sessionId')
    // Real-world id style: session-19c2a80d-xxxx vs bare UUID in excludeSessionId
    writeSession(sRoot, 'ws-a', 'session-19c2a80d-aaaa-bbbb-cccc-dddddddddddd', { type: 'session', version: 4, id: 'session-19c2a80d-aaaa-bbbb-cccc-dddddddddddd', cwd: wsA, createdAt: now }, [[userEv(1, '前缀测试暗号 紫罗兰615')]], { mtimeMs: now + 5000 })
    writeSession(sRoot, 'ws-a', 'session-9ae6bbfd-1111-2222-3333-444444444444', { type: 'session', version: 4, id: 'session-9ae6bbfd-1111-2222-3333-444444444444', cwd: wsA, createdAt: now }, [[userEv(1, '前缀测试暗号 紫罗兰615')]], { mtimeMs: now + 4000 })
    const rPre = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '紫罗兰615', budgetMs: 10000 })
    eq(rPre.results.length, 2, '前缀会话两条命中')
    const fmtPre = formatSessionTranscriptResult(rPre)
    ok(fmtPre.includes('[session: 19c2a80d]'), '格式化 session 标签剥掉 session- 前缀显示前8位（如 19c2a80d）')
    ok(fmtPre.includes('[session: 9ae6bbfd]'), '格式化 session 标签含 9ae6bbfd')
    ok(!fmtPre.includes('[session: session-]'), '绝不出现 [session: session-]')
    const rPreExcl1 = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, excludeSessionId: '19c2a80d-aaaa-bbbb-cccc-dddddddddddd', query: '紫罗兰615', budgetMs: 10000 })
    eq(rPreExcl1.results.length, 1, 'excludeSessionId 传纯 UUID（无 session- 前缀）也能排除 session-xxx 日志')
    eq(rPreExcl1.results[0].sessionId, 'session-9ae6bbfd-1111-2222-3333-444444444444', '排除后留下另一会话')
    const rPreExcl2 = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, excludeSessionId: 'session-19c2a80d-aaaa-bbbb-cccc-dddddddddddd', query: '紫罗兰615', budgetMs: 10000 })
    eq(rPreExcl2.results.length, 1, 'excludeSessionId 传带 session- 前缀同样可排除')
    function normalizeCmp(p) { return process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p) }
  })

  // ── 7. 预算与 cursor 多轮续扫 ────────────────────────────────────────────
  await runGroup(7, '预算耗尽与 cursor 续扫直到 partial=false，无遗漏无重复文件', async () => {
    const sRoot = path.join(tmpRoot, 'g7-sessions')
    const FILE_COUNT = 50
    for (let i = 0; i < FILE_COUNT; i++) {
      const sid = 'sess-budget-' + String(i).padStart(3, '0')
      const rows = []
      // Moderate file size (~350 KB plain text each -> 50 files ~17 MB plain) with pseudo-random content
      for (let k = 0; k < 220; k++) {
        rows.push(userEv(k + 1, '第 ' + i + ' 个会话第 ' + k + ' 行填充 ' + randomBytes(300).toString('hex')))
      }
      const tailText = i === 37 ? ' 藏在第37个文件里的 琥珀密码707 ' : (k => '普通尾行 ' + k)(221)
      rows.push(userEv(500, '会话收尾标记 ' + tailText))
      writeSession(sRoot, 'ws-a', sid, { type: 'session', version: 4, id: sid, cwd: wsA, createdAt: now }, [rows.slice(0, 110), rows.slice(110)], { mtimeMs: now - i * 1000 })
    }
    // Verify single full pass finds the needle cleanly
    const full = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '琥珀密码707', budgetMs: 60000, limit: 20 })
    ok(full.coverage.partial === false && full.results.length === 1, '基线：充足预算一次扫完命中目标')

    // Now paginate with tiny budget (300ms clamp min) and heavy session count, plus adversarial small budget via mid-file stop.
    // Force multiple partial rounds by using budgetMs=300 and monkey-free natural pacing over 50 files (~15MB random text per file).
    // To guarantee partial rounds on fast machines, also use query='会话收尾标记' with limit=3? Better: use tiny per-round budget via cursor + real budget.
    const seenFilesPerRound = []
    const mergedHits = []
    let cursor = null
    let rounds = 0
    const tStart = Date.now()
    while (rounds < 200) {
      rounds++
      const r = await searchSessionTranscript({
        sessionsRoot: sRoot, currentCwd: wsA, query: '会话收尾标记', limit: 50,
        budgetMs: 300, cursor,
      })
      // We want to assert no file is *rescanned from scratch*; verify via nextFileIndex monotonicity and partial flags.
      const text = formatSessionTranscriptResult(r)
      ok(!text.includes('成因未归类') && !text.includes('已记入降级台账') && !text.includes('cordis.patch.yml'), '格式化文本绝不含禁用词')
      if (r.coverage.partial) {
        ok(text.includes('部分扫描') && text.includes('未命中不代表'), 'partial=true 文本含「部分扫描」「未命中不代表」')
        ok(typeof r.coverage.cursor === 'string' && r.coverage.cursor.length > 10, 'partial=true 返回非空 cursor')
        ok(r.coverage.cursor.length <= 120, 'cursor 编码长度 ≤ 120 字符（实测 ' + r.coverage.cursor.length + '）')
        eq(text.split(r.coverage.cursor).length - 1, 1, '格式化文本中 cursor 只出现一次（不重复打印）')
        const decoded = JSON.parse(Buffer.from(r.coverage.cursor, 'base64url').toString('utf8'))
        assert.ok(Array.isArray(Object.keys(decoded)) && decoded.v === 1 && typeof decoded.n === 'number' && typeof decoded.fp === 'string')
      } else {
        eq(r.coverage.cursor, null, 'partial=false 时 cursor === null')
      }
      seenFilesPerRound.push({ scanned: r.coverage.filesScanned, partial: r.coverage.partial, cursor: r.coverage.cursor })
      for (const h of r.results) mergedHits.push(h.sessionId + ':' + h.seq + ':' + h.text)
      cursor = r.coverage.cursor
      if (!r.coverage.partial) break
    }
    ok(rounds >= 1 && Date.now() - tStart < 120000, '多轮游标扫描在时限内收敛（rounds=' + rounds + '）')
    ok(seenFilesPerRound.at(-1).partial === false, '最后一轮 partial === false')
    // Check no duplicate (sessionId, seq) in merged hits
    const uniq = new Set(mergedHits)
    eq(uniq.size, mergedHits.length, '各轮合并结果无重复消息')
    // Cursors strictly advance filesScanned across partial rounds (monotonic progress, never restarting from 0)
    for (let k = 1; k < seenFilesPerRound.length; k++) {
      ok(seenFilesPerRound[k].scanned >= seenFilesPerRound[k - 1].scanned, 'filesScanned 单调不减（第 ' + (k + 1) + ' 轮）')
    }
    ok(seenFilesPerRound.at(-1).scanned === FILE_COUNT, '最终 filesScanned === 50（got=' + seenFilesPerRound.at(-1).scanned + '）')

    // Deterministic multi-round pagination over 50 files: make each file contain a matching term and assert all 50 files represented in union of hits per round (limit=50)
    // Use quote match with term present once per file so sorting never drops any file's hit.
    const commonNeedle = '唯一每文件标记9527'
    for (let i = 0; i < FILE_COUNT; i++) {
      const sid = 'sess-budget-' + String(i).padStart(3, '0')
      const extraFrame = packFrames([[userEv(600, '补充 ' + commonNeedle + ' 会话号 ' + i)]])
      fs.appendFileSync(path.join(sRoot, 'ws-a', sid, 'session.v4.jsonl.zstd'), extraFrame)
      const st = fs.statSync(path.join(sRoot, 'ws-a', sid, 'session.v4.jsonl.zstd'))
      fs.utimesSync(path.join(sRoot, 'ws-a', sid, 'session.v4.jsonl.zstd'), st.atime, st.mtime)
    }
    // With tiny budget per round, verify every one of the 50 files' distinct hit appears across rounds (limit=2 per round so all emitted).
    const foundSessionIds = new Set()
    const allEmittedKeys = []
    let c2 = null
    let rCount = 0
    const roundScannedSeq = []
    while (rCount < 100) {
      rCount++
      const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: commonNeedle, match: 'quote', limit: 2, budgetMs: 300, cursor: c2 })
      for (const h of r.results) foundSessionIds.add(h.sessionId)
      for (const h of r.results) allEmittedKeys.push(h.sessionId + '#' + h.seq)
      roundScannedSeq.push({ filesScanned: r.coverage.filesScanned, partial: r.coverage.partial, filesTotal: r.coverage.filesTotal })
      if (!r.coverage.partial) {
        eq(r.coverage.filesScanned, 50, '完成轮 filesScanned=50')
        break
      }
      // Each partial round must strictly emit new unreturned results (limit=2) and/or advance cursor
      ok(r.results.length > 0 || (roundScannedSeq.length < 2) || r.coverage.filesScanned >= roundScannedSeq.at(-2).filesScanned, '部分轮有推进（emit=' + r.results.length + '）')
      c2 = r.coverage.cursor
    }
    ok(roundScannedSeq.at(-1).partial === false, '第二组游标循环收敛到 partial=false')
    eq(foundSessionIds.size, 50, '跨轮合并命中覆盖全部 50 个不同会话文件，无遗漏（got=' + foundSessionIds.size + '）')
    eq(new Set(allEmittedKeys).size, allEmittedKeys.length, '跨轮合并命中无重复返回同一消息（limit=2 分批场景）')
    console.log('  [METRIC] 50 会话游标分页收敛轮数 r1=' + rounds + ', r2=' + rCount)
  })

  // ── 7b. 跨文件与文件内续扫的 shadowed 精确性 & limit 截断不漏不重 ─────────────
  await runGroup('7b', '游标不含 deletedRanges 时：同文件中帧续扫仍精确还原 shadowed，且不漏不重', async () => {
    const sRoot = path.join(tmpRoot, 'g7b-sessions')
    for (let f = 0; f < 6; f++) {
      const sid = 'session-surf-' + f
      const rows = []
      for (let k = 1; k <= 80; k++) rows.push(userEv(k, '第' + f + '文件第' + k + '行 琥珀代号556 号' + k + ' ' + randomBytes(400).toString('hex')))
      const replaceEv = { type: 'compaction/summary', seq: 200, data: { summary: 'sum' }, surfaceOp: { op: 'replace', start: 1, end: 80 } }
      // Frame 1: header + rows 1..40; Frame 2: rows 41..80; Frame 3: replace surfaceOp
      writeSession(sRoot, 'ws-a', sid, { type: 'session', version: 4, id: sid, cwd: wsA, createdAt: now }, [rows.slice(0, 40), rows.slice(40, 80)], { mtimeMs: now - f * 1000 })
      fs.appendFileSync(path.join(sRoot, 'ws-a', sid, 'session.v4.jsonl.zstd'), packFrames([[replaceEv]]))
    }
    const base = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '琥珀代号556', limit: 50, budgetMs: 60000 })
    eq(base.results.length, 50, '基线单轮满额 50 条命中（got=' + base.results.length + '）')
    ok(base.results.every(h => h.surface === 'shadowed'), '基线全部 shadowed')

    // Multi-round with limit=50: each file's 2nd frame triggers rewind-to-frame-start + s skip.
    let cur = null
    let round = 0
    const all = new Map()
    let partialRounds = 0
    while (round < 100) {
      round++
      const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '琥珀代号556', limit: 50, budgetMs: 30000, cursor: cur })
      for (const h of r.results) {
        const k = h.sessionId + ':' + h.seq
        ok(!all.has(k), '跨轮绝不重复返回同一命中 ' + k)
        all.set(k, h)
      }
      if (r.coverage.partial) {
        partialRounds++
        ok(r.coverage.cursor.length <= 120, 'cursor ≤ 120 字符（' + r.coverage.cursor.length + '）')
        ok(!r.coverage.cursor.includes('deletedRanges'), 'cursor 不含 deletedRanges 字段')
      }
      cur = r.coverage.cursor
      if (!r.coverage.partial) break
    }
    ok(partialRounds >= 3, '确实发生了多轮部分扫描（partialRounds=' + partialRounds + '）')
    eq(all.size, 480, '多轮合并覆盖全部 480 个命中，0 遗漏（got=' + all.size + '）')
    ok([...all.values()].every(h => h.surface === 'shadowed'), '跨文件/文件内游标续扫后 shadowed 标记全部准确无漂移')
  })

  // ── 8. 预 abort 的 AbortSignal ───────────────────────────────────────────
  await runGroup(8, '预 abort 的 AbortSignal 快速返回且 aborted=true, partial=true', async () => {
    const sRoot = path.join(tmpRoot, 'g1-sessions')
    const ac = new AbortController()
    ac.abort()
    const t0 = Date.now()
    const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '凤凰协议', signal: ac.signal })
    const ms = Date.now() - t0
    eq(r.coverage.aborted, true, 'coverage.aborted === true')
    eq(r.coverage.partial, true, 'coverage.partial === true')
    ok(ms < 200, '快速返回 < 200 ms（实测 ' + ms + ' ms）')
    ok(formatSessionTranscriptResult(r).includes('部分扫描'), 'aborted 格式化提示部分扫描')
    console.log('  [METRIC] 预 abort 返回墙钟=' + ms + ' ms')
  })

  // ── 9. match: 'quote' 精确原话 ───────────────────────────────────────────
  await runGroup(9, "match:'quote' 精确原话全角标点匹配与负向拒绝", async () => {
    const sRoot = path.join(tmpRoot, 'g9-sessions')
    writeSession(sRoot, 'ws-a', 's-g9-0001', { type: 'session', version: 4, id: 's-g9-0001', cwd: wsA, createdAt: now }, [[
      userEv(1, '排查事故时注意：回滚顺序不能颠倒。先停写入，再切流量。'),
      userEv(2, '注意:回滚顺序不能颠倒。（这是半角标点）'),
    ]], { mtimeMs: now })
    const qHit = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '注意：回滚顺序不能颠倒。', match: 'quote', budgetMs: 10000 })
    ok(qHit.results.length >= 1, '全角标点原话精确命中（got=' + qHit.results.length + '）')
    const qHalf = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '注意:回滚顺序不能颠倒。', match: 'quote', budgetMs: 10000 })
    ok(qHalf.results.length >= 1, '全半角标点归一后匹配')
    for (const badQ of ['颠倒不能顺序回滚注意', '注意：回滚顺序不能颠倒2', '不能颠倒注意回滚顺序']) {
      const r = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: badQ, match: 'quote', budgetMs: 10000 })
      eq(r.results.length, 0, 'quote 模式改变顺序/数字必须 0 命中: ' + badQ)
    }
    const fmt = formatSessionTranscriptResult(qHit)
    ok(fmt.startsWith('[原话检索] "注意：回滚顺序不能颠倒。"（模式：精确原话，范围：当前工作区）'), '头部格式正确: ' + fmt.split('\n')[0])
  })

  // ── 10. readSessionWindow ────────────────────────────────────────────────
  await runGroup(10, 'readSessionWindow 邻域读取（含 shadowed）与 workspace-mismatch / session-not-found', async () => {
    const sRoot = path.join(tmpRoot, 'g10-sessions')
    const sid = 'sess-window-abcdef99'
    const rows = []
    for (let s = 1; s <= 60; s++) {
      if (s % 3 === 0) rows.push(asstEv(s, [{ type: 'reasoning', text: '隐藏推理' + s }, { type: 'text', text: '助手可见回复 ' + s }]))
      else rows.push(userEv(s, '用户消息 ' + s))
    }
    rows.push(userEv(61, '窗口外消息 61'))
    writeSession(sRoot, 'ws-a', sid, { type: 'session', version: 4, id: sid, cwd: wsA, createdAt: now }, [rows.slice(0, 30), rows.slice(30)], { mtimeMs: now })
    // Append replace event in a new frame
    fs.appendFileSync(path.join(sRoot, 'ws-a', sid, 'session.v4.jsonl.zstd'), packFrames([[
      { type: 'compaction/summary', seq: 100, data: { summary: 's' }, surfaceOp: { op: 'replace', startSeq: 19, endSeq: 21 } },
    ]]))

    const w = await readSessionWindow({ sessionsRoot: sRoot, sessionId: sid, seqs: [20], radius: 5, workspaceCwd: wsA })
    eq(w.ok, true, '窗口读取 ok=true')
    eq(w.cwd, wsA, '返回 cwd')
    ok(w.requestedSeqsFound.includes(20), 'requestedSeqsFound 包含 20')
    ok(w.messages.every(m => m.seq >= 15 && m.seq <= 25), '所有消息 seq 落在 [15,25] 窗口内')
    const m20 = w.messages.find(m => m.seq === 20)
    ok(m20 && m20.surface === 'shadowed', 'seq=20 surface === shadowed')
    const m15 = w.messages.find(m => m.seq === 15)
    ok(m15 && m15.surface === 'current', 'seq=15 surface === current')
    const m21 = w.messages.find(m => m.seq === 21)
    ok(m21 && m21.surface === 'shadowed', '闭区间 end=21 同样 shadowed')
    ok(!w.messages.some(m => m.seq === 61), '窗口外 seq=61 不包含')
    ok(w.messages.filter(m => m.role === 'assistant').every(m => !m.text.includes('隐藏推理')), '不泄露 thinking 文本')
    ok(!JSON.stringify(w).includes('arguments'), '不泄露 tool 参数')

    const wMismatch = await readSessionWindow({ sessionsRoot: sRoot, sessionId: sid, seqs: [20], radius: 5, workspaceCwd: wsB })
    eq(wMismatch.ok, false, '错 workspaceCwd ok=false')
    eq(wMismatch.code, 'workspace-mismatch', '错误码 workspace-mismatch')
    const wMissing = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'sess-does-not-exist-xyz', seqs: [20], radius: 5, workspaceCwd: wsA })
    eq(wMissing.ok, false, '不存在 session ok=false')
    eq(wMissing.code, 'session-not-found', '错误码 session-not-found')
  })

  // ── 11. P0 收口边界与 origin 契约（Lead 2026-12-25）──────────────────────────
  await runGroup(11, '空 cwd fail-closed / sessionId 路径与模糊匹配拒绝 / legacy 注入过滤 / cursor pre-abort / expectedSessionId 与拒歧义 / 预算与 origin digest', async () => {
    const sRoot = path.join(tmpRoot, 'g11-sessions')
    const wsA = path.join(tmpRoot, 'g11-ws-a')
    const wsB = path.join(tmpRoot, 'g11-ws-b')
    fs.mkdirSync(wsA, { recursive: true })
    fs.mkdirSync(wsB, { recursive: true })
    writeSession(sRoot, '--ws-a--', 'alpha-1111', { type: 'session', id: 'alpha-1111', cwd: wsA }, [
      [userEv(1, '极光边界标记777 真人原话'), { type: 'user/message', seq: 2, time: Date.UTC(2026, 11, 20, 10, 0, 2), data: { content: [{ type: 'text', text: '<skill_content>极光边界标记777 技能注入</skill_content>' }] } },
       { type: 'user/message', seq: 3, time: Date.UTC(2026, 11, 20, 10, 0, 3), data: { content: [{ type: 'text', text: '<!-- 极光边界标记777 注释 -->' }] } },
       { type: 'user/message', seq: 4, time: Date.UTC(2026, 11, 20, 10, 0, 4), data: { content: [{ type: 'text', text: '<memory_system>极光边界标记777 规约</memory_system>' }] } }],
    ])
    writeSession(sRoot, '--ws-b--', 'beta-2222', { type: 'session', id: 'beta-2222', cwd: wsB }, [[userEv(1, '极光边界标记777 另一工作区原话')]])

    const rNoCwd = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: '', workspaceScope: 'current', query: '极光边界标记777', limit: 10 })
    eq(rNoCwd.ok, false, '空 cwd current 检索 ok=false')
    eq(rNoCwd.code, 'workspace-unavailable', '空 cwd current 返回 workspace-unavailable')
    eq(rNoCwd.coverage.filesScanned, 0, '空 cwd current 一个文件都未扫描')
    const fmtNoCwd = formatSessionTranscriptResult(rNoCwd)
    ok(fmtNoCwd.includes('未完成') && fmtNoCwd.includes('非未命中结论') && !fmtNoCwd.includes('未发现匹配原话'), '空 cwd 格式化文案明确标未完成而非未命中')
    const rAllNoCwd = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: '', workspaceScope: 'all', query: '极光边界标记777', limit: 10 })
    eq(rAllNoCwd.ok, true, '显式 workspaceScope=all 即使 cwd 为空也可跨区检索')
    ok(rAllNoCwd.results.some(h => h.text.includes('另一工作区原话')), 'workspaceScope=all 能跨到 B 区')

    const rCur = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, workspaceScope: 'current', query: '极光边界标记777', limit: 10 })
    eq(rCur.results.filter(h => h.role === 'user').length, 1, 'legacy 的 skill/comment/memory_system 包装全部被滤掉，只剩 1 条真人')
    ok(rCur.results.some(h => h.seq === 1 && h.legacyUser === false), '命中的是 seq=1 真人消息')

    const wNoCwd = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', seqs: [1], radius: 2, workspaceCwd: '' })
    eq(wNoCwd.ok, false, 'readSessionWindow 空 workspaceCwd 拒绝')
    eq(wNoCwd.code, 'workspace-unavailable', 'readSessionWindow 空 workspaceCwd code')
    for (const badId of ['../alpha-1111', '..\\alpha-1111', 'a/b', '..', '.', 'alpha-1111/extra']) {
      const wr = await readSessionWindow({ sessionsRoot: sRoot, sessionId: badId, seqs: [1], radius: 2, workspaceCwd: wsA })
      eq(wr.ok, false, '非法 sessionId 拒绝: ' + badId)
      eq(wr.code, 'invalid-session-id', '非法 sessionId code: ' + badId)
    }
    const wShort = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha', seqs: [1], radius: 2, workspaceCwd: wsA })
    eq(wShort.ok, false, '前缀子串 alpha 不再通过 includes 模糊匹配到 alpha-1111')
    eq(wShort.code, 'session-not-found', '前缀子串返回 session-not-found')
    const wCross = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'beta-2222', seqs: [1], radius: 2, workspaceCwd: wsA })
    eq(wCross.ok, false, '跨工作区 sessionId 用 A 区 cwd 读取被拒')
    eq(wCross.code, 'workspace-mismatch', '跨工作区读取返回 workspace-mismatch')

    const ac = new AbortController(); ac.abort()
    const rPre = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsB, workspaceScope: 'current', query: '极光边界标记777', signal: ac.signal })
    eq(rPre.coverage.partial, true, 'pre-abort partial=true')
    ok(typeof rPre.coverage.cursor === 'string', 'pre-abort 返回 cursor')
    const decPre = JSON.parse(Buffer.from(rPre.coverage.cursor, 'base64url').toString('utf8'))
    eq(decPre.n, 0, 'pre-abort cursor 解码后 n===0（修 nextFileIndex 字段名错位）')
    const rResume = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsB, workspaceScope: 'current', query: '极光边界标记777', cursor: rPre.coverage.cursor, limit: 10, budgetMs: 10000 })
    ok(rResume.results.some(h => h.text.includes('另一工作区原话')), '用 pre-abort cursor 续扫能正常拿到结果')

    writeSession(sRoot, '--ws-a--', 'session-alpha-1111', { type: 'session', id: 'impostor-9999', cwd: wsA }, [[userEv(1, '冒充同前缀目录的消息')]])
    const wAmb = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', seqs: [1], radius: 2, workspaceCwd: wsA })
    eq(wAmb.ok, false, '两个不同 header.id 目录同时匹配时拒绝歧义')
    eq(wAmb.code, 'ambiguous-session', '歧义返回 ambiguous-session')
    const wExpOk = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', expectedSessionId: 'alpha-1111', seqs: [1], radius: 2, workspaceCwd: wsA })
    eq(wExpOk.ok, true, 'expectedSessionId 精确指定后消歧成功')
    eq(wExpOk.sessionId, 'alpha-1111', '消歧后拿到正确的 header.id')
    const wExpWrong = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', expectedSessionId: 'nonexistent-id', seqs: [1], radius: 2, workspaceCwd: wsA })
    eq(wExpWrong.ok, false, 'expectedSessionId 不匹配时拒绝')

    const goodDigest = computeSessionWindowOriginDigest('alpha-1111', wExpOk.messages, [1])
    ok(typeof goodDigest === 'string' && goodDigest.length === 64, 'computeSessionWindowOriginDigest 输出 64 位 hex')
    const wHashOk = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', expectedSessionId: 'alpha-1111', seqs: [1], radius: 2, workspaceCwd: wsA, expectedOriginHash: goodDigest })
    eq(wHashOk.ok, true, 'origin digest 匹配 ok=true')
    eq(wHashOk.originVerified, true, 'originVerified===true')
    const wHashBad = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'alpha-1111', expectedSessionId: 'alpha-1111', seqs: [1], radius: 2, workspaceCwd: wsA, expectedOriginHash: '0'.repeat(64) })
    eq(wHashBad.ok, false, '篡改的 origin digest 被拒 ok=false')
    eq(wHashBad.code, 'origin-hash-mismatch', '篡改 hash 返回 origin-hash-mismatch')
    eq(wHashBad.originVerified, false, '篡改 hash originVerified===false')

    const bigGroups = []
    for (let g = 0; g < 30; g++) {
      const arr = []
      for (let j = 0; j < 40; j++) arr.push(asstEv(1000 + g * 40 + j, [{ type: 'text', text: '块' + g + '-' + j + '-' + randomBytes(900).toString('hex') }]))
      bigGroups.push(arr)
    }
    writeSession(sRoot, '--ws-a--', 'big-window-1', { type: 'session', id: 'big-window-1', cwd: wsA }, bigGroups)
    const wCap = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'big-window-1', seqs: [1], radius: 0, workspaceCwd: wsA, maxBytesRead: 4096, budgetMs: 30000 })
    eq(wCap.ok, true, 'maxBytesRead 窗口读取正常返回')
    eq(wCap.partial, true, '触发 maxBytesRead 上限时 partial===true（如实报告未读到 EOF）')
    ok(wCap.bytesRead < fs.statSync(path.join(sRoot, '--ws-a--', 'big-window-1', 'session.v4.jsonl.zstd')).size, '实际读取字节数小于整档大小（预算截断生效）')
    const wFull = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'big-window-1', seqs: [1000 + 29 * 40 + 39], radius: 0, workspaceCwd: wsA })
    eq(wFull.ok, true, '不限字节预算窗口读取文件尾 seq 成功')
    eq(wFull.partial, false, '不限字节预算时 partial===false（读到 EOF）')
    ok(wFull.requestedSeqsFound.includes(1000 + 29 * 40 + 39), '文件尾目标 seq 确实被读到（与截断对照互补）')
  })
  // ── 12. Sol 6.2 独立单元测试复核修复回归（2026-12-25 Lead）───────────────────────
  await runGroup(12, 'Sol 复核修复：header 帧上限 / 超长无换行恢复 / cursor 越界回退 / sessionsRoot 不存在不假绿 / 精确 nodes 折叠 / 非真人计数', async () => {
    const sRoot = path.join(tmpRoot, 'g12-sessions')
    const wsA = path.join(tmpRoot, 'g12-ws-a')
    fs.mkdirSync(wsA, { recursive: true })

    // 12.1 目录不存在与非目录路径 → ok:false 明确错误码，绝不伪装 0 命中
    const rMissDir = await searchSessionTranscript({ sessionsRoot: path.join(tmpRoot, 'g12-no-such-root'), currentCwd: wsA, query: '某关键词' })
    eq(rMissDir.ok, false, 'sessionsRoot 不存在 ok=false')
    eq(rMissDir.code, 'sessions-directory-not-found', 'sessionsRoot 不存在 code')
    const fmtMiss = formatSessionTranscriptResult(rMissDir)
    ok(fmtMiss.includes('非未命中结论') && !fmtMiss.includes('未发现匹配原话'), 'sessionsRoot 不存在格式化输出明确非未命中')
    const fileRootPath = path.join(tmpRoot, 'g12-a-file')
    fs.writeFileSync(fileRootPath, 'not a dir')
    const rFileRoot = await searchSessionTranscript({ sessionsRoot: fileRootPath, currentCwd: wsA, query: '某关键词' })
    eq(rFileRoot.ok, false, 'sessionsRoot 指向文件时 ok=false')
    eq(rFileRoot.code, 'sessions-directory-unreadable', 'sessionsRoot 指向文件 code')

    // 12.2 超长无换行 leftover（>4MiB）跨帧后恢复，后续正常行仍能命中
    const bigNoNl = 'X'.repeat(5 * 1024 * 1024)
    const fBuf = Buffer.concat([
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', seq: 0, id: 'longline-1', cwd: wsA }) + '\n' + bigNoNl, 'utf8')),
      zstdCompressSync(Buffer.from('\n' + JSON.stringify(userEv(1, '长坏行之后正常命中标记ABC')) + '\n', 'utf8')),
    ])
    writeSession(sRoot, '--ws-a--', 'longline-1', { type: 'session', id: 'longline-1', cwd: wsA }, [], { customBytes: fBuf })
    const rLong = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '长坏行之后正常命中标记ABC', limit: 5 })
    eq(rLong.ok, true, '超长无换行会话扫描 ok=true')
    eq(rLong.results.length, 1, '超长无换行坏行丢弃后，跨帧正常 JSON 行仍能命中（不吞下一帧首行）')
    ok(rLong.coverage.badJsonLines >= 1, '超长坏行计入 badJsonLines')

    // 12.3 cursor 越界 n 与畸形 cursor 回退从头扫描 + note 如实提示
    writeSession(sRoot, '--ws-a--', 'normal-cursor-1', { type: 'session', id: 'normal-cursor-1', cwd: wsA }, [[userEv(1, '越界游标恢复标记XYZ')]])
    const baseR = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '越界游标恢复标记XYZ', limit: 10 })
    ok(baseR.results.length === 1, '基准查询命中 1 条')
    const badCursors = ['not-base64!!', Buffer.from(JSON.stringify({ v: 1, n: 999999, fp: 'mismatchfp' })).toString('base64url'), Buffer.from(JSON.stringify({ v: 1, n: -5, fp: 'x' })).toString('base64url')]
    for (const bc of badCursors) {
      const rc = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '越界游标恢复标记XYZ', limit: 10, cursor: bc })
      eq(rc.results.length, 1, '损坏/越界 cursor 回退从头扫描仍能命中，绝不返回假 0 命中')
      ok(typeof rc.note === 'string' && rc.note.includes('从头重新扫描'), 'cursor 回退时 note 如实说明已从头重新扫描')
    }

    // 12.4 精确宿主 nodes 折叠模型：非连续重排后的 nodes 区间只 shadow 当前 nodes 里的 seq，不误伤数值区间内其它 seq
    const sRoot2 = path.join(tmpRoot, 'g12-surface-sessions')
    writeSession(sRoot2, '--ws-a--', 'surface-nodes-1', { type: 'session', id: 'surface-nodes-1', cwd: wsA }, [[
      { type: 'user/message', seq: 20, time: Date.UTC(2026, 11, 20), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '节点折叠对照 二十' }] }, surfaceOp: 'append' },
      { type: 'user/message', seq: 5, time: Date.UTC(2026, 11, 20), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '节点折叠对照 五' }] }, surfaceOp: 'append' },
      { type: 'user/message', seq: 7, time: Date.UTC(2026, 11, 20), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '节点折叠对照 七 不应被误标' }] }, surfaceOp: 'append' },
      { type: 'system/message', seq: 21, time: Date.UTC(2026, 11, 20), data: { message: { content: [{ type: 'text', text: 'summary' }] } }, surfaceOp: { op: 'replace', startSeq: 20, endSeq: 5 } },
    ]])
    const rSurf = await searchSessionTranscript({ sessionsRoot: sRoot2, currentCwd: wsA, query: '节点折叠对照', limit: 20 })
    const bySeq = new Map(rSurf.results.map(h => [h.seq, h.surface]))
    eq(bySeq.get(20), 'shadowed', 'seq=20 被 replace 折叠标 shadowed')
    eq(bySeq.get(5), 'shadowed', 'seq=5 被 replace 折叠标 shadowed')
    eq(bySeq.get(7), 'current', 'seq=7 不在当前 nodes[startIdx..endIdx] 内，绝不能因数值落在 [5,20] 区间被误标 shadowed')
    const wSurf = await readSessionWindow({ sessionsRoot: sRoot2, sessionId: 'surface-nodes-1', seqs: [5, 7, 20], radius: 0, workspaceCwd: wsA })
    eq(wSurf.ok, true, 'readSessionWindow 读取 surface-nodes-1 成功')
    const wBySeq = new Map(wSurf.messages.map(m => [m.seq, m.surface]))
    eq(wBySeq.get(7), 'current', 'readSessionWindow 同样保持 seq=7 为 current')
    eq(wBySeq.get(20), 'shadowed', 'readSessionWindow 同样标 seq=20 为 shadowed')

    // 12.5 无 source 的 legacy system-reminder 计入 nonHumanUserSkipped 而非漏计
    writeSession(sRoot, '--ws-a--', 'cnt-skip-1', { type: 'session', id: 'cnt-skip-1', cwd: wsA }, [[
      { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '<system-reminder>计数对照提醒</system-reminder>' }] } },
      userEv(2, '真人计数标记999', 'user'),
    ]])
    const rCnt = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: '计数对照提醒', limit: 5 })
    eq(rCnt.results.length, 0, 'legacy system-reminder 不被当作真人命中')
    ok(rCnt.coverage.nonHumanUserSkipped >= 1, 'legacy system-reminder 计入 nonHumanUserSkipped（实测 ' + rCnt.coverage.nonHumanUserSkipped + '）')
    // 12.6 精确复刻 Sol 复验 case5：20MiB 纯 'X' 无换行帧紧接正常 JSON 帧（中间无 \n），后一帧必须完整命中
    const hG5 = { type: 'session', seq: 0, id: 'sol-case5-1', cwd: wsA }
    const f5 = Buffer.concat([
      zstdCompressSync(Buffer.from(JSON.stringify(hG5) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify(userEv(1, 'BEFORE-SOL5')) + '\n')),
      zstdCompressSync(Buffer.alloc(20 * 1024 * 1024, 0x58)),
      zstdCompressSync(Buffer.from(JSON.stringify(userEv(2, 'AFTER-SOL5')) + '\n')),
    ])
    writeSession(sRoot, '--ws-a--', 'sol-case5-1', hG5, [], { customBytes: f5 })
    const r5 = await searchSessionTranscript({ sessionsRoot: sRoot, currentCwd: wsA, query: 'AFTER-SOL5', limit: 10, budgetMs: 5000 })
    eq(r5.results.length, 1, 'Sol case5：20MiB 无换行帧后紧邻的正常 JSON 帧完整命中')
    ok(r5.coverage.badJsonLines >= 1, 'Sol case5：超长坏行计入 badJsonLines')
    const w5 = await readSessionWindow({ sessionsRoot: sRoot, sessionId: 'sol-case5-1', seqs: [1, 2], radius: 0, workspaceCwd: wsA })
    ok(w5.ok && w5.messages.some(m => m.seq === 2), 'Sol case5：readSessionWindow 也命中后续 seq=2')
  })
  console.log('')
  console.log('========================================================')
  console.log('SESSION_TRANSCRIPT_TEST SUMMARY: PASS_ASSERTIONS=' + passCount + ' FAIL_GROUPS=' + failCount + ' GROUPS_OK=' + groupResults.filter(g => g.ok).length + '/' + groupResults.length + ' runtime=' + process.version)
  for (const g of groupResults) {
    console.log((g.ok ? '  PASS' : '  FAIL') + ' Group ' + g.id + ' (' + g.ms + ' ms): ' + g.title)
  }
  if (failCount > 0) process.exitCode = 1
} finally {
  if (savedHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedHome
  try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (e) { console.error('cleanup warning:', e && e.message) }
  console.log('CLEANUP_DONE ' + (!fs.existsSync(tmpRoot)))
}