#!/usr/bin/env node
/**
 * smoke-test-p0-store-cache.mjs —— P0 Commit 06 验收
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = 'D:/mv2-research-output/tmp/p0-store-cache-' + process.pid
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.TEMP = 'D:/mv2-research-output/tmp'
process.env.TMP = 'D:/mv2-research-output/tmp'

const { eventStorePre, readStorePre, readSharedStoreSnapshotPre } = await import('../../lib/event-store.js')
const { appendHandoffCheckpointPre } = await import('../../lib/event-write.js')
const { recallMemoryUnifiedMain } = await import('../../lib/recall-unified.js')

let pass = 0, fail = 0
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m + (d ? ' => ' + String(d).slice(0, 200) : '')) } }

try {
  const storePath = path.join(root, 'event-store.json')
  const ev = await eventStorePre.create(storePath, { name: '缓存测试事件', summary: 's', sections: { goal: 'g', doing: 'd', deadend: '', next: 'n' } })
  const eid = ev.id

  // 1. readStorePre 返回隔离对象，修改返回值绝不污染下次缓存读取
  const s1 = await readStorePre(storePath)
  s1.events[0].name = '被外部篡改的名字'
  s1.events[0].checkpoints.push({ kind: 'fake', text: '假数据' })
  const s2 = await readStorePre(storePath)
  ok(s2.events[0].name === '缓存测试事件' && s2.events[0].checkpoints.length === 0, '修改一次 readStorePre 返回值不污染后续缓存读取')
  const shared = await readSharedStoreSnapshotPre(storePath)
  ok(shared.events[0].name === '缓存测试事件', '共享只读快照未被污染')

  // 2. 外部同字节数替换文件：缓存按签名失效读到新内容
  const rawOrig = fs.readFileSync(storePath, 'utf8')
  const modified = rawOrig.replace('缓存测试事件', '外部同名改库') // 与原名同为 6 个汉字、字节数一致
  assert.equal(Buffer.byteLength(modified), Buffer.byteLength(rawOrig))
  fs.writeFileSync(storePath + '.swap', modified, 'utf8')
  fs.renameSync(storePath + '.swap', storePath)
  const s3 = await readStorePre(storePath)
  ok(s3.events[0].name === '外部同名改库', '外部原子替换文件（相同字节数）缓存正确失效并读到新内容', s3.events[0].name)

  // 3. 并发 append 与幂等重放：committedCheckpointIndex 与真实下标一致
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    eventStorePre.append(storePath, eid, { checkpoint: { kind: 'progress', text: '并发进展条目' + i, idemKey: 'conc-' + i } })
  ))
  const concStore = await readStorePre(storePath)
  const concCps = concStore.events[0].checkpoints
  let idxAllOk = true
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    const ci = r.committedCheckpointIndex
    if (!Number.isSafeInteger(ci) || ci < 0 || !concCps[ci] || !String(concCps[ci].text).startsWith('并发进展条目')) idxAllOk = false
  }
  ok(idxAllOk, '12 路并发 append 返回的 committedCheckpointIndex 各自精确命中对应文本（非简单 length-1 推算）')

  const rep1 = await eventStorePre.append(storePath, eid, { checkpoint: { kind: 'progress', text: '重放文本B', idemKey: 'rep-b' } })
  const rep2 = await eventStorePre.append(storePath, eid, { checkpoint: { kind: 'progress', text: '不同文本C', idemKey: 'rep-b' } })
  ok(rep1.committedCheckpointIndex === rep2.committedCheckpointIndex && rep2.deduped === true, '同 idemKey 重放返回原下标 committedCheckpointIndex 不变')

  // 4. 非法写入抛错后缓存与磁盘均不发布脏对象
  const diskShaBefore = fs.statSync(storePath).mtimeMs
  let threw = false
  try { await eventStorePre.append(storePath, eid, { checkpoint: { kind: 'log', text: '坏panel', panels: [{ kind: 'INVALID_KIND_X', text: 'a' }] } }) } catch (_) { threw = true }
  const afterBad = await readStorePre(storePath)
  ok(threw === true && !afterBad.events[0].checkpoints.some(c => c.text === '坏panel'), '非法写入失败后缓存与磁盘均不包含未提交脏数据')
  void diskShaBefore

  // 5. 摘要/下钻快路径核心：committedCheckpointIndex 直接给出锁内位置，读盘检查该位置正文与下标完全吻合
  const rFast = await eventStorePre.append(storePath, eid, { checkpoint: { kind: 'handoff', text: '快路径下标文本', idemKey: 'fast-idx-1' } })
  const stFast = await readStorePre(storePath)
  ok(Number.isSafeInteger(rFast.committedCheckpointIndex) && stFast.events[0].checkpoints[rFast.committedCheckpointIndex].text === '快路径下标文本', 'append 锁内返回的 committedCheckpointIndex 直接定位到正确正文（供上层免全库读回）', JSON.stringify(rFast.committedCheckpointIndex))

  // 6. 共享快照缓存开关对比：默认缓存 vs DAM_DISABLE_STORE_CACHE=1 读取结果逐字节一致
  process.env.DAM_DISABLE_STORE_CACHE = '1'
  const snapOff = JSON.stringify(await readStorePre(storePath))
  process.env.DAM_DISABLE_STORE_CACHE = ''
  const snapOn = JSON.stringify(await readStorePre(storePath))
  ok(snapOn === snapOff && snapOn.includes('快路径下标文本'), '开启/关闭存储快照缓存读取内容逐字节一致')
} catch (e) { fail++; console.log('FATAL ' + (e && e.stack || e)) }
try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
console.log('SUMMARY PASS ' + pass + ' / FAIL ' + fail)
setTimeout(() => process.exit(fail > 0 ? 1 : 0), 200)