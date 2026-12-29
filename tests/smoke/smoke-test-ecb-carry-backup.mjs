#!/usr/bin/env node
/**
 * smoke-test-ecb-carry-backup.mjs
 * 验证 event-carry 接续选择器/绑定文案 + event-store-backup 快照回滚安全性。
 * 运行：node tests/smoke/smoke-test-ecb-carry-backup.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  pickCarryEventPre,
  renderEventBindingPre,
  eventCarriesMaterialPre,
} from '../../lib/event-carry.js'
import {
  BACKUP_DIRNAME,
  MAX_BACKUPS,
  snapshotStorePre,
  rollbackFromSnapshotPre,
  listBackupsPre,
} from '../../lib/event-store-backup.js'

let pass = 0
let fail = 0
async function check(name, fn) {
  try {
    await fn()
    pass++
    console.log('  PASS ' + name)
  } catch (e) {
    fail++
    console.error('  FAIL ' + name + ' -> ' + (e && e.stack || e))
  }
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const mkEv = (o = {}) => ({ id: 'evt_1', name: '测试', status: 'active', updatedAt: 100, checkpoints: [], sections: { next: '' }, ...o })

await check('① 全 closed / archived 列表返回 null，绝不选 closed', () => {
  assert.equal(pickCarryEventPre([
    mkEv({ id: 'c1', status: 'closed', updatedAt: 900, checkpoints: [{ text: 'x' }] }),
    mkEv({ id: 'c2', status: 'closed', updatedAt: 1000, checkpoints: [{ text: 'y' }] }),
    mkEv({ id: 'a1', status: 'archived', updatedAt: 1200, checkpoints: [{}] }),
  ]), null)
  // paused 无检查点也不选
  assert.equal(pickCarryEventPre([mkEv({ id: 'p0', status: 'paused', checkpoints: [] })]), null)
  // paused 有检查点时选它，但 closed 更新也不抢
  assert.equal(pickCarryEventPre([
    mkEv({ id: 'p1', status: 'paused', updatedAt: 50, checkpoints: [{}] }),
    mkEv({ id: 'c9', status: 'closed', updatedAt: 999, checkpoints: [{}] }),
  ]).id, 'p1')
  // preferEventId 指向 closed 不采纳
  assert.equal(pickCarryEventPre([
    mkEv({ id: 'c1', status: 'closed', updatedAt: 10 }),
    mkEv({ id: 'a1', status: 'active', updatedAt: 20 }),
  ], { preferEventId: 'c1' }).id, 'a1')
  assert.equal(eventCarriesMaterialPre(mkEv({ status: 'active' })), true) // 原逻辑不变
})

await check('② preferEventId 指向较旧 active 时优先选它', () => {
  const evs = [
    mkEv({ id: 'old-active', status: 'active', updatedAt: 10 }),
    mkEv({ id: 'new-active', status: 'active', updatedAt: 999 }),
    mkEv({ id: 'some-paused', status: 'paused', updatedAt: 500, checkpoints: [{}] }),
  ]
  assert.equal(pickCarryEventPre(evs, { preferEventId: 'old-active' }).id, 'old-active')
  assert.equal(pickCarryEventPre(evs, { preferEventId: 'some-paused' }).id, 'some-paused')
  assert.equal(pickCarryEventPre(evs).id, 'new-active')
  assert.equal(pickCarryEventPre(evs, { preferEventId: 'not-exist' }).id, 'new-active')
})

await check('③ renderEventBindingPre：paused 文案含恢复提示，温和文案不锁死', () => {
  const pTxt = renderEventBindingPre(mkEv({ id: 'evt_p', status: 'paused', sections: { next: '- 待办A' } }))
  assert.ok(pTxt.startsWith('【事件绑定】eventId=evt_p'))
  assert.ok(pTxt.includes('继续推进此任务时请使用 eventId=evt_p'))
  assert.ok(pTxt.includes('paused'))
  assert.ok(pTxt.includes('恢复'))
  assert.ok(pTxt.includes('status="active"') || pTxt.includes('恢复为 active'))
  assert.ok(pTxt.includes('【未完成项】'))
  const aTxt = renderEventBindingPre(mkEv({ id: 'evt_a', status: 'active' }))
  assert.ok(!aTxt.includes('恢复为 active'))
})

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ecb-carry-backup-'))
try {
  const storePath = path.join(tmpRoot, 'handoff', 'event-store.json')
  fs.mkdirSync(path.dirname(storePath), { recursive: true })
  const original = JSON.stringify({ events: [{ id: 'evt_1', name: '原始' }] })
  const modified = JSON.stringify({ events: [{ id: 'evt_1', name: '升级后' }, { id: 'evt_2', name: '新增' }] })
  const polluted = JSON.stringify({ events: [{ id: 'third-party', name: '第三方并发写入' }] })
  fs.writeFileSync(storePath, original, 'utf8')

  await check('常量导出兼容', () => {
    assert.equal(BACKUP_DIRNAME, '.event-store-backups')
    assert.equal(MAX_BACKUPS, 20)
  })

  let snap
  await check('④-a 备份 snapshotStorePre 返回 backupPath/sha256/bytes', async () => {
    snap = await snapshotStorePre(storePath, 'pre-upgrade')
    assert.equal(snap.ok, true)
    assert.equal(snap.sha256, sha(original))
    assert.equal(snap.bytes, Buffer.byteLength(original))
    assert.ok(fs.existsSync(snap.backupPath))
    assert.ok(path.dirname(snap.backupPath).endsWith(BACKUP_DIRNAME))
  })

  await check('⑤ 并发污染（expectedPostHash 不匹配且未 force）拒绝覆盖并保留第三方数据', async () => {
    fs.writeFileSync(storePath, polluted, 'utf8')
    const r = await rollbackFromSnapshotPre(storePath, snap.backupPath, { expectedPostHash: sha(modified) })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'concurrent-modification-detected')
    assert.equal(r.currentHash, sha(polluted))
    assert.equal(r.expectedHash, sha(modified))
    assert.equal(fs.readFileSync(storePath, 'utf8'), polluted)
  })

  await check('④-b 备份→修改→回滚成功（原子替换 + 回滚前自备份 + alreadyApplied 幂等）', async () => {
    fs.writeFileSync(storePath, modified, 'utf8')
    const r = await rollbackFromSnapshotPre(storePath, snap.backupPath, { expectedPostHash: sha(modified) })
    assert.equal(r.ok, true)
    assert.notEqual(r.alreadyApplied, true)
    assert.equal(fs.readFileSync(storePath, 'utf8'), original)
    assert.ok(r.safetyBackupPath && fs.existsSync(r.safetyBackupPath))
    assert.equal(fs.readFileSync(r.safetyBackupPath, 'utf8'), modified)
    // 幂等
    const r2 = await rollbackFromSnapshotPre(storePath, snap.backupPath, { expectedPostHash: sha(modified) })
    assert.deepEqual({ ok: r2.ok, alreadyApplied: r2.alreadyApplied }, { ok: true, alreadyApplied: true })
    // force 覆盖第三方
    fs.writeFileSync(storePath, polluted, 'utf8')
    const r3 = await rollbackFromSnapshotPre(storePath, snap.backupPath, { expectedPostHash: sha(modified), force: true })
    assert.equal(r3.ok, true)
    assert.equal(fs.readFileSync(storePath, 'utf8'), original)
    // 目录无遗留 .tmp
    const leftovers = fs.readdirSync(path.dirname(storePath)).filter((n) => n.endsWith('.tmp'))
    assert.equal(leftovers.length, 0)
  })

  await check('listBackupsPre 返回备份列表', async () => {
    const list = await listBackupsPre(storePath)
    assert.ok(Array.isArray(list) && list.length >= 2)
    assert.ok(list.every((b) => b.backupPath && b.sha256))
  })
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

console.log('PASS ' + pass + ' / FAIL ' + fail)
process.exit(fail ? 1 : 0)
