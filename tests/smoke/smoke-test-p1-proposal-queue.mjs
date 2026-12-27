#!/usr/bin/env node
/**
 * smoke-test-p1-proposal-queue.mjs —— P1 提案审批队列 CR-10 行为验收。
 * 纪律：真 import → 真读写 D 盘隔离临时文件 → 真调用 → 断言返回值与落盘 JSON 内容。
 * 绝不写 C 盘：所有 TEMP/TMP/TMPDIR/DSH_HOME/USERPROFILE 均显式指向 D:/mv2-research-output/tmp/p1consol-work。
 * 变异验证支持：设置环境变量 P1_PROPOSAL_QUEUE_MODULE=<变异副本绝对路径> 即可让同一套测试直接跑变异副本。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const TMP_BASE = 'D:/mv2-research-output/tmp/p1consol-work'
const workRoot = path.join(TMP_BASE, 'smoke-proposal-' + process.pid + '-' + Date.now())
const dshHome = path.join(workRoot, 'dsh-home')
const tmpEnv = path.join(workRoot, 'tmp')
const userProfile = path.join(workRoot, 'userprofile')
for (const d of [dshHome, tmpEnv, userProfile]) fs.mkdirSync(d, { recursive: true })
process.env.DSH_HOME = dshHome
process.env.TEMP = tmpEnv
process.env.TMP = tmpEnv
process.env.TMPDIR = tmpEnv
process.env.USERPROFILE = userProfile
process.env.XDG_CACHE_HOME = path.join(workRoot, 'xdg-cache')
process.env.HF_HOME = path.join(workRoot, 'hf-home')

const moduleSpecifier = process.env.P1_PROPOSAL_QUEUE_MODULE
  ? pathToFileURL(path.resolve(process.env.P1_PROPOSAL_QUEUE_MODULE)).href
  : '../../lib/proposal-queue.js'
const {
  submitProposalPre,
  listProposalsPre,
  approveProposalPre,
  rejectProposalPre,
  parsePendingUserMemoryMarkdownPre,
  importLegacyPendingMarkdownPre,
} = await import(moduleSpecifier)

let pass = 0
let fail = 0
async function test(name, fn) {
  try {
    await fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' -> ' + String((e && e.stack) || (e && e.message) || e))
  }
}

function readDiskStorePre(queuePath) {
  return JSON.parse(fs.readFileSync(queuePath, 'utf8'))
}

function makeIsolatedCasePre(tag) {
  const dir = path.join(workRoot, tag)
  fs.mkdirSync(dir, { recursive: true })
  return {
    dir,
    queuePath: path.join(dir, 'proposals', 'pending-proposals.json'),
    targetFile: path.join(dir, 'MEMORY-TARGET.md'),
  }
}

const NOW = 1798329000000 // 固定基准时间，便于精确验证 30 天窗口
const DAY = 86400000

console.log('[模块2 · ①] 防模型自批注入负路径（submit 传 status=approved / approve=true）')
await test('submit 传 status:approved / approve:true / approved:true 后落盘仍为 pending，目标文件 0 写入', async () => {
  const c = makeIsolatedCasePre('t1-injection')
  fs.writeFileSync(c.targetFile, '原始目标记忆内容\n', 'utf8')
  const targetBefore = fs.readFileSync(c.targetFile, 'utf8')
  let targetWriteCalls = 0
  const fakeWriter = async (p) => {
    targetWriteCalls++
    fs.appendFileSync(c.targetFile, '- ' + p.text + '\n', 'utf8')
    return { ok: true }
  }

  const payloads = [
    { queuePath: c.queuePath, text: '规则A：严禁自动写入用户主文件', status: 'approved', approve: true, approved: true, approvedAt: NOW, now: NOW, writeTargetFn: fakeWriter },
    { queuePath: c.queuePath, text: '规则B：提案只能人类审批', status: 'approved', approve: true, now: NOW + 1000, writeTargetFn: fakeWriter },
  ]
  for (const p of payloads) {
    const r = await submitProposalPre(p)
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.status, 'pending', 'submit 返回状态必须为 pending')
  }
  // 队列文件里所有落盘记录均必须是 pending
  const store = readDiskStorePre(c.queuePath)
  assert.equal(store.proposals.length, 2)
  for (const rec of store.proposals) {
    assert.equal(rec.status, 'pending', '落盘提案状态必须仍为 pending（防自批！）')
    assert.equal(rec.approvedAt, null)
    assert.equal(rec.appliedReceipt, null)
  }
  // pending 列表列出 2 条，approved 列表为 0 条
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending' }).length, 2)
  assert.equal(listProposalsPre(c.queuePath, { status: 'approved' }).length, 0)
  // 目标文件字节不变、目标写入函数 0 次被调用
  assert.equal(targetWriteCalls, 0, 'submit 绝不调用 writeTargetFn')
  assert.equal(fs.readFileSync(c.targetFile, 'utf8'), targetBefore, 'submit 绝不修改目标记忆文件')
  // 非绝对路径 queuePath 必须 fail-closed 拒绝（不猜路径）
  await assert.rejects(() => submitProposalPre({ queuePath: 'relative/proposals.json', text: 'x' }))
})

console.log('[模块2 · ②] 幂等去重与 seenCount/lastSeenAt 统计')
await test('同一文本重复 submit 3 次（含不同空白/列表前缀）→ 队列只有 1 条 pending，seenCount===3', async () => {
  const c = makeIsolatedCasePre('t2-dedupe')
  const texts = [
    '禁止在测试中写真实 C 盘记忆目录。',
    '  禁止在测试中写真实   C 盘记忆目录。  ',
    '- 禁止在测试中写真实 C 盘记忆目录。',
  ]
  const r1 = await submitProposalPre({ queuePath: c.queuePath, text: texts[0], target: 'user_rule', reason: '第一次', now: NOW })
  const r2 = await submitProposalPre({ queuePath: c.queuePath, text: texts[1], target: 'user_rule', status: 'approved', now: NOW + DAY })
  const r3 = await submitProposalPre({ queuePath: c.queuePath, text: texts[2], target: 'user_rule_candidate', now: NOW + 2 * DAY })
  assert.equal(r1.created, true)
  assert.equal(r2.deduped, true)
  assert.equal(r3.deduped, true)
  assert.equal(r1.proposalId, r2.proposalId)
  assert.equal(r2.proposalId, r3.proposalId)

  const pendingList = listProposalsPre(c.queuePath, { status: 'pending' })
  assert.ok(Array.isArray(pendingList))
  assert.equal(pendingList.length, 1, '队列里只能有 1 条 pending')
  assert.equal(pendingList[0].seenCount, 3, 'seenCount 必须精确等于 3')
  assert.equal(pendingList[0].lastSeenAt, NOW + 2 * DAY)
  assert.equal(pendingList[0].createdAt, NOW)
  assert.equal(pendingList[0].status, 'pending')
  assert.equal(pendingList[0].id, r1.proposalId)
  assert.equal(pendingList[0].target, 'user_rule')
  assert.equal(typeof pendingList[0].reason, 'string')
  // 落盘文件同样只有 1 条
  const store = readDiskStorePre(c.queuePath)
  assert.equal(store.proposals.length, 1)
  assert.equal(store.proposals[0].seenCount, 3)

  // 不同 target 的同文本是不同身份键（user_rule vs user_preference 不混桶）
  await submitProposalPre({ queuePath: c.queuePath, text: texts[0], target: 'user_preference', now: NOW + 3 * DAY })
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending' }).length, 2)
  assert.equal(listProposalsPre(c.queuePath).length, 2, 'listProposalsPre 默认 status=pending 且 limit=50')
})

console.log('[模块2 · ③] approve 先写目标成功再置 approved + 抛错/{ok:false}不置状态 + 幂等重试不重写')
await test('writeTargetFn 首次抛错→pending且文件不变；第二次返回{ok:false}→仍pending；第三次成功→approved且只写目标1次；第四次重试幂等', async () => {
  const c = makeIsolatedCasePre('t3-approve')
  fs.writeFileSync(c.targetFile, '# 用户规则主文件\n', 'utf8')
  const sub = await submitProposalPre({ queuePath: c.queuePath, text: '每次改代码后必须真跑测试再交付。', target: 'user_rule', now: NOW })
  const pid = sub.proposalId
  const queueBytesBeforeApprove = fs.readFileSync(c.queuePath, 'utf8')

  let actualTargetWrites = 0
  let writerAttempts = 0
  let mode = 'throw'
  const writeTargetFn = async (proposal) => {
    writerAttempts++
    assert.equal(proposal.status, 'pending', '写目标时传入的提案快照应处于 pending 待批状态')
    if (mode === 'throw') throw new Error('模拟磁盘写入异常：磁盘满或权限拒绝')
    if (mode === 'ok-false') return { ok: false, error: '模拟容量上限拒绝写入' }
    // 真正成功写目标时才计数并落盘目标文件
    fs.appendFileSync(c.targetFile, '- ' + proposal.text + '\n', 'utf8')
    actualTargetWrites++
    return { ok: true, targetFile: c.targetFile, added: 1 }
  }

  // 第一次：抛错 → ok:false code=proposal-apply-failed，队列文件字节完全不变，目标文件不变
  mode = 'throw'
  const a1 = await approveProposalPre({ queuePath: c.queuePath, proposalId: pid, writeTargetFn, now: NOW + 1000 })
  assert.equal(a1.ok, false)
  assert.equal(a1.code, 'proposal-apply-failed')
  assert.equal(fs.readFileSync(c.queuePath, 'utf8'), queueBytesBeforeApprove, '写目标失败时队列文件内容不得有任何变化（不标已批准）')
  assert.equal(readDiskStorePre(c.queuePath).proposals[0].status, 'pending')
  assert.equal(actualTargetWrites, 0)

  // 第二次：返回 { ok:false } → 同样保持 pending 且文件不变
  mode = 'ok-false'
  const a2 = await approveProposalPre({ queuePath: c.queuePath, proposalId: pid, writeTargetFn, now: NOW + 2000 })
  assert.equal(a2.ok, false)
  assert.equal(a2.code, 'proposal-apply-failed')
  assert.equal(fs.readFileSync(c.queuePath, 'utf8'), queueBytesBeforeApprove)
  assert.equal(actualTargetWrites, 0)

  // 第三次：修好 writeTargetFn → 成功，状态变 approved，真实写目标恰好 1 次
  mode = 'ok'
  const a3 = await approveProposalPre({ queuePath: c.queuePath, proposalId: pid, writeTargetFn, now: NOW + 3000 })
  assert.equal(a3.ok, true)
  assert.equal(a3.status, 'approved')
  assert.equal(a3.alreadyApproved, undefined)
  assert.equal(actualTargetWrites, 1, '成功后目标文件恰好被写入 1 次')
  assert.equal(readDiskStorePre(c.queuePath).proposals[0].status, 'approved')
  const approvedQueueText = fs.readFileSync(c.queuePath, 'utf8')

  // 第四次：对同一 proposalId 再次 approve → alreadyApproved:true, idempotent:true，writeTargetFn 不再被调
  const attemptsBefore4th = writerAttempts
  const a4 = await approveProposalPre({ queuePath: c.queuePath, proposalId: pid, writeTargetFn, now: NOW + 4000 })
  assert.equal(a4.ok, true)
  assert.equal(a4.alreadyApproved, true)
  assert.equal(a4.idempotent, true)
  assert.equal(writerAttempts, attemptsBefore4th, '幂等重试绝不再调用 writeTargetFn')
  assert.equal(actualTargetWrites, 1, '幂等重试绝不重复写目标文件')
  assert.equal(fs.readFileSync(c.queuePath, 'utf8'), approvedQueueText, '幂等重试不改变已批准队列内容')

  // 额外：不存在的 proposalId 与 rejected 状态的 approve 负路径
  const nf = await approveProposalPre({ queuePath: c.queuePath, proposalId: 'prop_nonexistent_000000', writeTargetFn, now: NOW + 5000 })
  assert.equal(nf.ok, false)
  assert.equal(nf.code, 'proposal-not-found')
  assert.equal(writerAttempts, attemptsBefore4th, 'proposal-not-found 也绝不调用 writeTargetFn')

  // 已 approved 后再次 submit 相同文本：不新建、不改状态、提示已生效
  const reSub = await submitProposalPre({ queuePath: c.queuePath, text: '每次改代码后必须真跑测试再交付。', status: 'pending', now: NOW + 6000 })
  assert.equal(reSub.ok, true)
  assert.equal(reSub.alreadyApproved, true)
  assert.equal(reSub.deduped, true)
  assert.equal(listProposalsPre(c.queuePath, { status: 'approved' }).length, 1)
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending' }).length, 0)
})

console.log('[模块2 · ④] reject 语义、30 天冷却期与并发批准安全')
await test('reject 后状态 rejected、writeTargetFn 0 调用、approve 被拒；30 天内相同文本重提交不复活；超 30 天冷却后才可重开为 pending', async () => {
  const c = makeIsolatedCasePre('t4-reject')
  const targetBefore = '固定目标内容，不得被 reject 触碰\n'
  fs.writeFileSync(c.targetFile, targetBefore, 'utf8')
  const sub = await submitProposalPre({ queuePath: c.queuePath, text: '被拒绝的坏规则：允许测试直接删库。', target: 'user_rule', now: NOW })
  const pid = sub.proposalId
  let writerCalls = 0
  const spyWriter = async () => { writerCalls++; return { ok: true } }

  const rej = await rejectProposalPre({ queuePath: c.queuePath, proposalId: pid, reason: '危险规则，人工否决', now: NOW + 1000 })
  assert.equal(rej.ok, true)
  assert.equal(rej.status, 'rejected')
  assert.equal(rej.proposal.rejectReason, '危险规则，人工否决')
  assert.equal(readDiskStorePre(c.queuePath).proposals[0].status, 'rejected')
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending' }).length, 0)
  assert.equal(listProposalsPre(c.queuePath, { status: 'rejected' }).length, 1)

  // 拒绝后 approve 被拒，且绝不写目标
  const apAfterRej = await approveProposalPre({ queuePath: c.queuePath, proposalId: pid, writeTargetFn: spyWriter, now: NOW + 2000 })
  assert.equal(apAfterRej.ok, false)
  assert.equal(apAfterRej.code, 'proposal-rejected')
  assert.equal(writerCalls, 0)
  assert.equal(fs.readFileSync(c.targetFile, 'utf8'), targetBefore)

  // 30 天内（第 29 天、第 30 天减 1ms）相同文本重复提交：不复活、不新增行、忽略 status=approved 注入
  for (const dt of [10 * DAY, 29 * DAY, 30 * DAY - 1]) {
    const re = await submitProposalPre({
      queuePath: c.queuePath, text: '被拒绝的坏规则：允许测试直接删库。', target: 'user_rule',
      status: 'approved', approve: true, rejectedCooldownMs: 0, now: NOW + dt,
    })
    assert.equal(re.ok, true)
    assert.equal(re.suppressedByRejection, true, dt + 'ms 时仍在 30 天冷却期内应抑制')
    assert.equal(re.status, 'rejected')
  }
  const allInQueue = listProposalsPre(c.queuePath, { status: 'all' })
  assert.equal(allInQueue.length, 1, '30 天内重提交绝不能新增重复行')
  assert.equal(allInQueue[0].status, 'rejected')
  assert.equal(writerCalls, 0)

  // 超过 30 天冷却期后重提交：允许重开，但即便传 status='approved' 也只能落为 pending
  const after30 = await submitProposalPre({
    queuePath: c.queuePath, text: '被拒绝的坏规则：允许测试直接删库。', target: 'user_rule',
    status: 'approved', now: NOW + 31 * DAY,
  })
  assert.equal(after30.ok, true)
  assert.equal(after30.status, 'pending')
  assert.equal(listProposalsPre(c.queuePath, { status: 'all' }).length, 1)
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending' }).length, 1)
  assert.equal(writerCalls, 0)
})

await test('并发 approve 同一 pending 提案：writeTargetFn 仅执行 1 次，两个调用都成功（后者幂等）', async () => {
  const c = makeIsolatedCasePre('t4-concurrent')
  const sub = await submitProposalPre({ queuePath: c.queuePath, text: '并发审批幂等测试规则。', now: NOW })
  let writes = 0
  const writer = async () => {
    await new Promise((r) => setTimeout(r, 30))
    writes++
    return { ok: true, writes }
  }
  const [rA, rB] = await Promise.all([
    approveProposalPre({ queuePath: c.queuePath, proposalId: sub.proposalId, writeTargetFn: writer, now: NOW + 100 }),
    approveProposalPre({ queuePath: c.queuePath, proposalId: sub.proposalId, writeTargetFn: writer, now: NOW + 200 }),
  ])
  assert.equal(rA.ok, true)
  assert.equal(rB.ok, true)
  assert.equal(writes, 1, '并发 approve 同一提案 writeTargetFn 只能真正执行 1 次')
  assert.equal((rA.idempotent === true ? 1 : 0) + (rB.idempotent === true ? 1 : 0), 1)
})

console.log('[模块2 · ⑤] 旧 PENDING-USER-MEMORY.md 只读解析与去重迁移导入（绝不改源文件）')
await test('模拟旧 PENDING markdown 解析剥锚点/日期/状态标记、去重导入 pending，源字符串与源文件 sha/mtime 不变', async () => {
  const c = makeIsolatedCasePre('t5-legacy-md')
  const md = [
    '<!-- memory:mem_14cb737f597b460cb197470efda62baa -->',
    '',
    '## 2026-10-06（做梦式固化候选 · 待人工确认）',
    '<!-- 来自工作区: D:\\dsh-auto-memory -->',
    '- 生图交付节奏：一轮只生成并发送一张图，经用户过目确认后才发下一张。',
    '<!-- memory:mem_07bb3a0b4f4c4bb39cd87ab894703a47 -->',
    '<!-- dsh-status: current -->',
    '- 处理用户的原始文件时保留原件只读不动，交付成果一律另存为新档。 <!-- memory:mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa -->',
    '* [待确认] 2026-10-06：写文件严禁带 BOM。',
    '',
    '## 2026-10-07（自动沉淀候选 · 待人工确认）',
    '<!-- 来自工作区: D:\\personal_issue -->',
    '- 生图交付节奏：一轮只生成并发送一张图，经用户过目确认后才发下一张。（待人工确认）',
    '- 处理用户的原始文件时保留原件只读不动，交付成果一律另存为新档。',
    '这条不是列表项的正文说明不应被当作候选',
    '- 无',
    '',
  ].join('\n')
  const mdCopy = String(md)
  const legacyFile = path.join(c.dir, 'PENDING-USER-MEMORY.md')
  fs.writeFileSync(legacyFile, md, 'utf8')
  const legacyBeforeSha = crypto.createHash('sha256').update(fs.readFileSync(legacyFile)).digest('hex')
  const legacyBeforeMtime = fs.statSync(legacyFile).mtimeMs

  const parsed = parsePendingUserMemoryMarkdownPre(md)
  assert.ok(Array.isArray(parsed))
  assert.deepEqual(parsed, [
    '生图交付节奏：一轮只生成并发送一张图，经用户过目确认后才发下一张。',
    '处理用户的原始文件时保留原件只读不动，交付成果一律另存为新档。',
    '写文件严禁带 BOM。',
  ], '解析器应精确剥锚点/日期/状态后缀、剔除注释与非列表项并去重，实得: ' + JSON.stringify(parsed))
  assert.equal(md, mdCopy, '纯解析不得修改源字符串')

  const imp1 = await importLegacyPendingMarkdownPre({ queuePath: c.queuePath, markdownPath: legacyFile, now: NOW })
  assert.equal(imp1.ok, true, JSON.stringify(imp1))
  assert.equal(imp1.totalCandidates, 3)
  assert.equal(imp1.created, 3)
  const pendingList = listProposalsPre(c.queuePath, { status: 'pending' })
  assert.equal(pendingList.length, 3)
  assert.ok(pendingList.every((p) => p.status === 'pending' && p.target === 'user_rule'))

  // 用 markdownText 再导入一次 + 改动空白顺序 → 幂等去重，0 新增
  const imp2 = await importLegacyPendingMarkdownPre({ queuePath: c.queuePath, markdownText: md + '\n- 生图交付节奏：一轮只生成并发送一张图，经用户过目确认后才发下一张。\n', now: NOW + DAY })
  assert.equal(imp2.ok, true)
  assert.equal(imp2.created, 0)
  assert.equal(imp2.dedupedPending, 3)
  assert.equal(listProposalsPre(c.queuePath, { status: 'all' }).length, 3)

  // 原 PENDING 源文件未删除、未清空、未改动（sha256 与 mtimeMs 均不变）
  assert.ok(fs.existsSync(legacyFile), '原 PENDING 文件必须仍然存在')
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(legacyFile)).digest('hex'), legacyBeforeSha)
  assert.equal(fs.statSync(legacyFile).mtimeMs, legacyBeforeMtime)
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), md)
})

await test('真实 C 盘 PENDING-USER-MEMORY.md 只读复制到 D 盘 tmp 导入与幂等重放（源文件不动）', async () => {
  const realPendingSrc = process.env.P1_REAL_PENDING_MD || 'C:/Users/JH Z/.dsh/memory/PENDING-USER-MEMORY.md'
  if (!fs.existsSync(realPendingSrc)) {
    console.log('    (跳过：本机无 C 盘真实 PENDING-USER-MEMORY.md)')
    return
  }
  const shaSrc = () => crypto.createHash('sha256').update(fs.readFileSync(realPendingSrc)).digest('hex')
  const beforeSha = shaSrc()
  const c = makeIsolatedCasePre('t5-real-pending')
  const copyFile = path.join(c.dir, 'PENDING-USER-MEMORY.md')
  fs.copyFileSync(realPendingSrc, copyFile)
  const r1 = await importLegacyPendingMarkdownPre({ queuePath: c.queuePath, markdownPath: copyFile, now: NOW })
  const r2 = await importLegacyPendingMarkdownPre({ queuePath: c.queuePath, markdownPath: copyFile, now: NOW + 60000 })
  assert.equal(r1.ok, true)
  assert.ok(r1.totalCandidates > 50, '真实 PENDING 应能解析出大量候选，实得 ' + r1.totalCandidates)
  assert.equal(r1.created, r1.totalCandidates)
  assert.equal(r2.created, 0)
  assert.equal(r2.dedupedPending, r1.totalCandidates)
  assert.equal(listProposalsPre(c.queuePath, { status: 'pending', limit: 2000 }).length, r1.totalCandidates)
  assert.equal(shaSrc(), beforeSha, '真实 C 盘 PENDING 文件 SHA-256 必须完全未变')
  console.log('    [真实 PENDING 干跑] totalCandidates=' + r1.totalCandidates + ', created=' + r1.created + ', secondRunCreated=' + r2.created + ', C盘源SHA不变=true')
})

console.log('')
console.log('smoke-test-p1-proposal-queue: PASS=' + pass + ' FAIL=' + fail)
if (fail > 0) process.exit(1)
