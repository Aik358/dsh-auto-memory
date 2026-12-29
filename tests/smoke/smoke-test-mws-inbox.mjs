import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  inboxPathPre,
  addInboxRecordPre,
  claimInboxRecordPre,
  beginInboxClaimPre,
  getInboxRecordPre,
  archiveInboxRecordPre,
  listInboxRecordsPre,
  renderDayInboxLinesPre,
} from '../../lib/memory-inbox.js'

let pass = 0
let fail = 0
async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name) }
  catch (err) { fail++; console.error('FAIL ' + name + ': ' + (err && err.stack || err)) }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mws-inbox-'))
try {
  const projectDir = path.join(root, 'proj-a')
  const storePath = inboxPathPre(projectDir)

  await check('01 路径计算与首次新增记录字段完整', async () => {
    assert.equal(storePath, path.join(projectDir, 'inbox', 'inbox-records.json'))
    const r = await addInboxRecordPre(storePath, { text: '  第一条随记  ', kind: 'todo', at: new Date('2026-05-01T09:05:00').getTime(), memDate: '2026-05-01', origin: 'test' })
    assert.equal(r.ok, true)
    assert.equal(r.deduped, false)
    assert.equal(r.appended, 1)
    assert.match(r.record.id, /^rec_[0-9a-f]{16}$/)
    assert.equal(r.record.text, '第一条随记')
    assert.equal(r.record.kind, 'todo')
    assert.equal(r.record.status, 'unassigned')
    assert.equal(r.record.linkedEventId, null)
    assert.equal(r.record.claimedAt, null)
    assert.equal(r.record.memDate, '2026-05-01')
    assert.ok(Array.isArray(r.record.history) && r.record.history.length === 1)
    const disk = JSON.parse(fs.readFileSync(storePath, 'utf8'))
    assert.equal(disk.schema, 'memory-inbox-v1')
    assert.equal(disk.records.length, 1)
    assert.ok(disk.updatedAt > 0)
  })

  await check('02 空文本抛错且不落盘', async () => {
    const before = fs.readFileSync(storePath)
    await assert.rejects(() => addInboxRecordPre(storePath, { text: '   ' }))
    await assert.rejects(() => addInboxRecordPre(storePath, {}))
    assert.ok(before.equals(fs.readFileSync(storePath)))
  })

  await check('03 idemKey 去重：不写盘、不改字节与 mtime、不刷新 updatedAt', async () => {
    await addInboxRecordPre(storePath, { text: '幂等原始', idemKey: 'k-dedup-1', memDate: '2026-05-01' })
    const buf1 = fs.readFileSync(storePath)
    const st1 = fs.statSync(storePath)
    await new Promise((r) => setTimeout(r, 40))
    const r2 = await addInboxRecordPre(storePath, { text: '幂等第二次（不同文本）', idemKey: 'k-dedup-1', memDate: '2026-05-01' })
    assert.equal(r2.ok, true)
    assert.equal(r2.deduped, true)
    assert.equal(r2.appended, 0)
    assert.equal(r2.record.text, '幂等原始')
    const buf2 = fs.readFileSync(storePath)
    const st2 = fs.statSync(storePath)
    assert.ok(buf1.equals(buf2), '文件字节不应变化')
    assert.equal(st2.mtimeMs, st1.mtimeMs, 'mtime 不应变化')
  })

  await check('04 同 idemKey 并发提交只落一条', async () => {
    const res = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      addInboxRecordPre(storePath, { text: '并发幂等 ' + i, idemKey: 'k-concurrent' })))
    const dedupCount = res.filter((x) => x.deduped).length
    assert.equal(dedupCount, 11)
    const list = await listInboxRecordsPre(storePath)
    assert.equal(list.items.filter((x) => x.idemKey === 'k-concurrent').length, 1)
  })

  await check('05 并发不同记录不丢更新', async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) =>
      addInboxRecordPre(storePath, { text: '并发普通 ' + i, memDate: '2026-05-02' })))
    const list = await listInboxRecordsPre(storePath, { memDate: '2026-05-02', limit: 100 })
    assert.equal(list.total, 30)
  })

  await check('06 认领幂等（字节/mtime 不变）与改派、history 上限 10', async () => {
    const created = await addInboxRecordPre(storePath, { text: '待认领记录', memDate: '2026-05-03' })
    const id = created.record.id
    const c1 = await claimInboxRecordPre(storePath, id, 'evt_aaaaaaaa', { note: '首次归属' })
    assert.equal(c1.ok, true)
    assert.equal(c1.deduped, false)
    assert.equal(c1.record.status, 'claimed')
    assert.equal(c1.record.linkedEventId, 'evt_aaaaaaaa')
    assert.equal(typeof c1.record.claimedAt, 'number')

    const buf1 = fs.readFileSync(storePath)
    const st1 = fs.statSync(storePath)
    await new Promise((r) => setTimeout(r, 40))
    const cDup = await claimInboxRecordPre(storePath, id, 'evt_aaaaaaaa')
    assert.equal(cDup.ok, true)
    assert.equal(cDup.deduped, true)
    assert.ok(buf1.equals(fs.readFileSync(storePath)), '幂等认领不得改字节')
    assert.equal(fs.statSync(storePath).mtimeMs, st1.mtimeMs, '幂等认领不得改 mtime')

    // Memory V2 契约更新：默认拒绝隐式跨事件改挂（防崩溃重试双写），显式 allowReassign:true 才允许改派
    const cRej = await claimInboxRecordPre(storePath, id, 'evt_bbbbbbbb', { note: '隐式改派应拒绝' })
    assert.equal(cRej.ok, false)
    assert.equal(cRej.error, 'inbox-already-claimed-elsewhere')
    const c2 = await claimInboxRecordPre(storePath, id, 'evt_bbbbbbbb', { allowReassign: true, note: '改派到另一事件' })
    assert.equal(c2.record.linkedEventId, 'evt_bbbbbbbb')
    assert.equal(c2.reassigned, true)
    assert.equal(c2.record.history.at(-1).note, '改派到另一事件')

    for (let i = 0; i < 20; i++) {
      await claimInboxRecordPre(storePath, id, 'evt_target_' + i, { allowReassign: true, note: '改派 ' + i })
    }
    const finalRec = (await listInboxRecordsPre(storePath)).items.find((x) => x.id === id)
    assert.equal(finalRec.history.length, 10, 'history 最多保留 10 条')
    assert.equal(finalRec.linkedEventId, 'evt_target_19')
    // 原记录保留，未复制
    const all = await listInboxRecordsPre(storePath, { linkedEventId: 'evt_target_19', limit: 100 })
    assert.equal(all.total, 1)
    // 原 linkedEventId 过滤
    const oldList = await listInboxRecordsPre(storePath, { linkedEventId: 'evt_aaaaaaaa' })
    assert.equal(oldList.total, 0)
  })

  await check('07 软配额：超过 dailySoftCap 照写但 softCapExceeded=true；认领后不再占 unassigned 配额', async () => {
    const sp = inboxPathPre(path.join(root, 'proj-cap'))
    const r1 = await addInboxRecordPre(sp, { text: '1', memDate: '2026-06-01', dailySoftCap: 2 })
    const r2 = await addInboxRecordPre(sp, { text: '2', memDate: '2026-06-01', dailySoftCap: 2 })
    assert.equal(r1.softCapExceeded, false)
    assert.equal(r2.softCapExceeded, false)
    const r3 = await addInboxRecordPre(sp, { text: '3', memDate: '2026-06-01', dailySoftCap: 2 })
    assert.equal(r3.ok, true)
    assert.equal(r3.softCapExceeded, true)
    assert.equal((await listInboxRecordsPre(sp)).total, 3)

    await claimInboxRecordPre(sp, r1.record.id, 'evt_cap')
    const r4stillFull = await addInboxRecordPre(sp, { text: '4-still-full', memDate: '2026-06-01', dailySoftCap: 2 })
    assert.equal(r4stillFull.softCapExceeded, true, '仅剩 1 个 unassigned 释放位，r4 后 unassigned=3 仍超 cap=2')
    await claimInboxRecordPre(sp, r2.record.id, 'evt_cap2')
    await claimInboxRecordPre(sp, r3.record.id, 'evt_cap3')
    const r4 = await addInboxRecordPre(sp, { text: '4-after-release', memDate: '2026-06-01', dailySoftCap: 2 })
    assert.equal(r4.softCapExceeded, false, '认领释放配额后不应超软配额')
    // 不同日期不共享配额
    const rOtherDay = await addInboxRecordPre(sp, { text: '次日', memDate: '2026-06-02', dailySoftCap: 2 })
    assert.equal(rOtherDay.softCapExceeded, false)
    // 默认 200 软配额验证
    const spDef = inboxPathPre(path.join(root, 'proj-cap-default'))
    let last
    for (let i = 0; i < 201; i++) last = await addInboxRecordPre(spDef, { text: 'd' + i, memDate: '2026-07-01' })
    assert.equal(last.softCapExceeded, true)
  })

  await check('08 归档：单字符串或数组、不物理删除、includeArchived 与 status 过滤、排序分页', async () => {
    const sp = inboxPathPre(path.join(root, 'proj-arch'))
    const a = await addInboxRecordPre(sp, { text: 'A', at: 1000, memDate: '2026-08-01' })
    const b = await addInboxRecordPre(sp, { text: 'B', at: 2000, memDate: '2026-08-01' })
    const c = await addInboxRecordPre(sp, { text: 'C', at: 3000, memDate: '2026-08-01' })
    const arc = await archiveInboxRecordPre(sp, a.record.id)
    assert.equal(arc.ok, true)
    assert.equal(arc.archived, 1)
    const disk = JSON.parse(fs.readFileSync(sp, 'utf8'))
    assert.equal(disk.records.length, 3, '归档绝不物理删除')
    assert.equal(disk.records.find((x) => x.id === a.record.id).status, 'archived')

    let l = await listInboxRecordsPre(sp)
    assert.equal(l.total, 2)
    assert.deepEqual(l.items.map((x) => x.text), ['C', 'B'], '按 at 倒序')

    l = await listInboxRecordsPre(sp, { includeArchived: true })
    assert.equal(l.total, 3)

    l = await listInboxRecordsPre(sp, { status: 'archived' })
    assert.equal(l.total, 1)
    assert.equal(l.items[0].id, a.record.id)

    await archiveInboxRecordPre(sp, [b.record.id])
    assert.equal((await listInboxRecordsPre(sp)).total, 1)

    // 分页
    const p1 = await listInboxRecordsPre(sp, { includeArchived: true, limit: 2, cursor: 0 })
    assert.equal(p1.items.length, 2)
    assert.equal(p1.nextCursor, 2)
    const p2 = await listInboxRecordsPre(sp, { includeArchived: true, limit: 2, cursor: p1.nextCursor })
    assert.equal(p2.items.length, 1)
    assert.equal(p2.nextCursor, null)
    assert.equal(c.record.id, p1.items[0].id)
  })

  await check('09 renderDayInboxLinesPre 单行格式、以 "- HH:MM " 开头、claimed 追加事件标记', async () => {
    const ts = new Date(2026, 4, 1, 7, 5, 0).getTime()
    const lines = renderDayInboxLinesPre([
      { at: ts, kind: 'todo', text: '第一行\n第二行  多余空格', status: 'unassigned', linkedEventId: null },
      { at: ts + 3600_000, kind: 'log', text: '已认领条目', status: 'claimed', linkedEventId: 'evt_12345678' },
      { at: ts + 7200_000, kind: 'log', text: '已归档条目', status: 'archived' },
    ])
    const arr = lines
    assert.ok(Array.isArray(lines), 'renderDayInboxLinesPre 返回行数组')
    assert.equal(arr.length, 3)
    assert.match(arr[0], /^- \d{2}:\d{2} /)
    assert.ok(arr[0].startsWith('- 07:05 '), '实际: ' + arr[0])
    assert.ok(arr[0].includes('[kind:todo]'))
    assert.ok(!arr[0].includes('\r') && arr[0].length === arr[0].trim().length)
    assert.ok(!/\n/.test(arr[0]) && !arr[0].includes('  '))
    assert.ok(arr[1].startsWith('- 08:05 '), '实际: ' + arr[1])
    assert.ok(arr[1].endsWith(' [已关联事件: #evt_12345678]'), '实际: ' + arr[1])
    // 兼容直接传查询结果对象
    assert.deepEqual(renderDayInboxLinesPre({ records: [{ at: ts, text: 'x' }] }), ['- 07:05 [kind:note] x'])
    assert.deepEqual(renderDayInboxLinesPre([]), [])
  })
  await check('10 两阶段认领崩溃恢复（beginInboxClaimPre）：崩溃后重试幂等、禁止隐式换目标、精确按 id 查询', async () => {
    const created = await addInboxRecordPre(storePath, { text: '崩溃恢复测试正文完整保留', memDate: '2026-05-04' })
    const rid = created.record.id
    const b1 = await beginInboxClaimPre(storePath, rid, 'evt_11111111')
    assert.equal(b1.ok, true)
    assert.equal(b1.idemKey, 'inbox-claim:' + rid)
    assert.equal(b1.alreadyClaimed, false)
    const bDiff = await beginInboxClaimPre(storePath, rid, 'evt_22222222')
    assert.equal(bDiff.ok, false)
    assert.equal(bDiff.error, 'inbox-claim-target-mismatch')
    const b2 = await beginInboxClaimPre(storePath, rid, 'evt_11111111')
    assert.equal(b2.ok, true)
    const done = await claimInboxRecordPre(storePath, rid, 'evt_11111111', { idemKey: b2.idemKey })
    assert.equal(done.ok, true)
    assert.equal(done.record.linkedEventId, 'evt_11111111')
    const fetched = await getInboxRecordPre(storePath, rid)
    assert.equal(fetched && fetched.id, rid)
    assert.equal(await getInboxRecordPre(storePath, 'rec_nonexistent'), null)
    const byId = await listInboxRecordsPre(storePath, { id: rid })
    assert.equal(byId.total, 1)
  })
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
