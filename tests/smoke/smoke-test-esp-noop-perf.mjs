#!/usr/bin/env node
/**
 * smoke-test-esp-noop-perf.mjs —— event-store 幂等 no-op 零落盘与脏标记性能契约验收
 * 纪律：直接 import 真实模块；全部数据落在 os.tmpdir() 临时目录；结束打印 PASS n / FAIL 0。
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { eventStorePre, readStorePre, activeStoreChainCountPre } from '../../lib/event-store.js'

const root = mkdtempSync(path.join(tmpdir(), 'dam-esp-noop-perf-'))
let pass = 0, fail = 0
const ok = (cond, msg) => {
  if (cond) { pass++; console.log("  PASS " + msg) }
  else { fail++; console.log("  FAIL " + msg) }
}
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const storePath = path.join(root, "ev", "event-store.json")

  console.log("[1] 建事件 + append 1 条 -> 同 idemKey 重放 20 次：sha256 与 mtimeMs 完全不变")
  const ev = await eventStorePre.create(storePath, { name: "性能验证事件", summary: "init" })
  assert.ok(ev && /^evt_[0-9a-f]{8}$/.test(ev.id))
  const first = await eventStorePre.append(storePath, ev.id, { checkpoint: { kind: "progress", text: "首条检查点", idemKey: "k-replay-1" } })
  assert.equal(first.appended, 1)
  assert.equal(first.checkpointCount, 1)
  await sleep(20)
  const beforeHash = sha256File(storePath)
  const beforeMtime = statSync(storePath).mtimeMs
  const beforeBytes = readFileSync(storePath, "utf8")
  const t0 = Date.now()
  for (let i = 0; i < 20; i++) {
    const r = await eventStorePre.append(storePath, ev.id, { checkpoint: { kind: "progress", text: "重放文本变化也不应写入", idemKey: "k-replay-1" } })
    assert.equal(r.deduped, true)
    assert.equal(r.appended, 0)
    assert.equal(r.checkpointCount, 1)
    assert.equal(r.updatedAt, first.updatedAt)
  }
  const replayAvgMs = (Date.now() - t0) / 20
  ok(true, "20 次 idemKey 重放全部 deduped:true（平均 " + replayAvgMs.toFixed(2) + " ms/次）")
  ok(sha256File(storePath) === beforeHash, "重放后文件 sha256 完全不变")
  ok(statSync(storePath).mtimeMs === beforeMtime, "重放后文件 stat.mtimeMs 完全不变")
  ok(readFileSync(storePath, "utf8") === beforeBytes, "重放后文件字节逐字节不变（根 updatedAt 未刷新）")

  console.log("[2] 再 append 新 idemKey 正常落盘、检查点数量 +1")
  await sleep(5)
  const second = await eventStorePre.append(storePath, ev.id, { checkpoint: { kind: "log", text: "第二条", idemKey: "k-replay-2" } })
  ok(second.deduped === false && second.appended === 1 && second.checkpointCount === 2, "新 idemKey append 成功且 checkpointCount=2")
  ok(sha256File(storePath) !== beforeHash, "真实追加后 sha256 发生变化")
  const afterSecond = JSON.parse(readFileSync(storePath, "utf8"))
  ok(afterSecond.events[0].checkpoints.length === 2, "磁盘重读检查点数为 2")

  console.log("[3] 存量坏事件隔离：给好事件 append 带 quarantined；写坏事件本身抛错且文件不变")
  const badEv = { id: "evt_deadbeef", name: "存量坏事件", status: "not-a-status", kind: "bad-kind", extraBad: true }
  const seeded = JSON.parse(readFileSync(storePath, "utf8"))
  seeded.events.push(badEv)
  writeFileSync(storePath, JSON.stringify(seeded, null, 2), "utf8")
  const rGood = await eventStorePre.append(storePath, ev.id, { checkpoint: { kind: "log", text: "第三条", idemKey: "k-good-3" } })
  ok(rGood.appended === 1 && rGood.checkpointCount === 3, "给好事件 append 成功且检查点数变为 3")
  ok(Array.isArray(rGood.quarantined) && rGood.quarantined.some((q) => q.id === "evt_deadbeef"), "回执带 quarantined 且点名 evt_deadbeef")
  ok(typeof rGood.quarantineNotice === "string" && rGood.quarantineNotice.includes("evt_deadbeef"), "回执带 quarantineNotice 提示")
  const diskWithBad = JSON.parse(readFileSync(storePath, "utf8"))
  ok(diskWithBad.events[1].status === "not-a-status" && !("startMs" in diskWithBad.events[1]), "未被触碰的存量坏事件未被改写或补齐字段")
  const beforeBadWriteBytes = readFileSync(storePath, "utf8")
  let threwBad = false
  try {
    await eventStorePre.set(storePath, "evt_deadbeef", { summary: "试图改坏事件" })
  } catch (e) {
    threwBad = /事件写入前校验失败/.test(String(e && e.message))
  }
  ok(threwBad, "给存量坏事件本身写入非法状态抛「事件写入前校验失败」")
  ok(readFileSync(storePath, "utf8") === beforeBadWriteBytes, "写坏事件被拒后磁盘文件逐字节不变")
  const beforeReplayQuarHash = sha256File(storePath)
  const rReplayQ = await eventStorePre.append(storePath, ev.id, { checkpoint: { kind: "log", text: "x", idemKey: "k-good-3" } })
  ok(rReplayQ.deduped === true && Array.isArray(rReplayQ.quarantined) && sha256File(storePath) === beforeReplayQuarHash, "带存量坏事件时幂等重放仍不写盘且报告 quarantined")

  console.log("[4] 并发 20 个 Promise 各 append 不同 idemKey：全部成功不丢数据，activeStoreChainCountPre 最终为 0")
  const cleanPath = path.join(root, "conc", "event-store.json")
  const cev = await eventStorePre.create(cleanPath, { name: "并发验证" })
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    eventStorePre.append(cleanPath, cev.id, { checkpoint: { kind: "log", text: "并发 " + i, idemKey: "conc-key-" + i } })
  ))
  ok(results.every((r) => r.appended === 1 && r.deduped === false), "20 个并发 append 均返回 appended=1")
  const concDisk = JSON.parse(readFileSync(cleanPath, "utf8"))
  const keysOnDisk = new Set(concDisk.events[0].checkpoints.map((c) => c.idemKey))
  ok(concDisk.events[0].checkpoints.length === 20 && Array.from({ length: 20 }, (_, i) => "conc-key-" + i).every((k) => keysOnDisk.has(k)), "磁盘上 20 条检查点齐全不丢写")
  await sleep(10)
  ok(activeStoreChainCountPre() === 0, "activeStoreChainCountPre() 最终为 0（实际 " + activeStoreChainCountPre() + "）")

  console.log("[5] close / set / rename 后磁盘数据与重读一致；create/close 幂等命中也不写盘")
  const rRename = await eventStorePre.rename(cleanPath, cev.id, "改名后的事件")
  ok(rRename.name === "改名后的事件", "rename 返回新名称")
  await sleep(5)
  const rSet = await eventStorePre.set(cleanPath, cev.id, { summary: "set 后的总览", sections: { goal: "G1" } })
  ok(rSet.summary === "set 后的总览" && rSet.sections.goal === "G1", "set 返回更新后的 summary/sections")
  await sleep(5)
  const rClose = await eventStorePre.close(cleanPath, cev.id, "顺利收口")
  ok(rClose.ok === true && rClose.alreadyClosed === false && rClose.event.status === "closed", "close 返回已关闭")
  const reread = await readStorePre(cleanPath)
  const diskEv = reread.events.find((e) => e.id === cev.id)
  ok(diskEv.name === "改名后的事件" && diskEv.summary === "set 后的总览" && diskEv.sections.goal === "G1" && diskEv.status === "closed" && diskEv.outcome === "顺利收口" && diskEv.checkpoints.length === 20, "readStorePre 重读磁盘数据与 close/set/rename 全部一致")
  const beforeIdemHash = sha256File(cleanPath)
  const beforeIdemMtime = statSync(cleanPath).mtimeMs
  await sleep(15)
  const cAgain = await eventStorePre.close(cleanPath, cev.id, "不同 outcome")
  const createAgain = await eventStorePre.create(cleanPath, { id: cev.id, name: "重放同名事件" })
  ok(cAgain.alreadyClosed === true && cAgain.event.outcome === "顺利收口", "重复 close 保持 alreadyClosed 且不覆盖 outcome")
  ok(createAgain.deduped === true, "显式 id 重复 create 返回 deduped:true")
  ok(sha256File(cleanPath) === beforeIdemHash && statSync(cleanPath).mtimeMs === beforeIdemMtime, "重复 close/create 后文件 sha256 与 mtimeMs 均不变")

  rmSync(root, { recursive: true, force: true })
  console.log("PASS " + pass + " / FAIL " + fail)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  try { rmSync(root, { recursive: true, force: true }) } catch (_) {}
  console.log("PASS " + pass + " / FAIL " + (fail + 1))
  process.exit(1)
})
