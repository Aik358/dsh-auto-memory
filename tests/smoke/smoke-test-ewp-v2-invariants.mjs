#!/usr/bin/env node
/**
 * smoke-test-ewp-v2-invariants.mjs —— EWP V2 日报单行规范投影 / 幂等派生 / 防自动造壳不变量
 * 运行：node tests/smoke/smoke-test-ewp-v2-invariants.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const M = await import(pathToFileURL(path.join(REPO, 'lib/event-write.js')).href)
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ewp-v2-inv-'))

let pass = 0
let fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log("PASS " + name) }
  catch (e) { fail++; console.log("FAIL " + name + " => " + (e && e.stack ? e.stack : e)) }
}
function mkCp(hour, min, kind, text, idemKey = null) {
  const at = new Date(2026, 10, 20, hour, min, 0).getTime()
  return { at, kind, text, idemKey, panels: [] }
}
function mkStore(cps, status = "active") {
  return { schema: "v4_event_store_v1", updatedAt: 1, events: [{ id: "evt_12345678", name: "测试事件", status, updatedAt: 1, checkpoints: cps }] }
}
function makeIo(logPath, withAnchor) {
  let n = 0
  return {
    readText: async (p) => { try { return fs.readFileSync(p, "utf8") } catch (_) { return "" } },
    appendText: async (p, text) => {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      const add = withAnchor
        ? ("<!-- memory:mem_" + String(++n).padStart(32, "0") + " -->\n\n" + text + "\n")
        : (text + "\n")
      fs.appendFileSync(p, add, "utf8")
      return fs.readFileSync(p, "utf8")
    },
  }
}
const countAnchors = (txt) => (String(txt).match(/<!-- memory:mem_/g) || []).length

try {
  await test("① 三行 entry（带 [kind:progress]）裸 io 连跑 3 次 derive 追加 [1,0,0] 且保留手写行", async () => {
    const logPath = path.join(ROOT, "bare.md")
    fs.writeFileSync(logPath, "# 手写标题\n- 08:00 [kind:fact] 用户手写行\n", "utf8")
    const store = mkStore([mkCp(9, 15, "log", "- 09:15 [kind:progress] 完成事件写入层单行投影改造\n补充：修复多行 memory_log 续行重复追加的问题\nD:/dsh-auto-memory/lib/event-write.js")])
    const io = makeIo(logPath, false)
    const a = []
    for (let i = 0; i < 3; i++) a.push((await M.deriveDayViewToDiskPre({ logPath }, store, "2026-11-20", io, 450)).appended)
    assert.deepEqual(a, [1, 0, 0])
    const txt = fs.readFileSync(logPath, "utf8")
    assert.ok(txt.includes("- 08:00 [kind:fact] 用户手写行"))
    assert.ok(txt.includes("# 手写标题"))
    const dashLines = txt.split("\n").filter((l) => l.startsWith("- "))
    assert.equal(dashLines.length, 2)
    assert.match(dashLines[1], /^- 09:15 \[kind:progress\] /)
    assert.ok(!dashLines[1].includes("event-write.js"))
    assert.equal(M.verifyDayViewConsistencyPre(txt, store, "2026-11-20", 450).consistent, true)
  })

  await test("①b 三行 entry 加锚点 io 连跑 3 次 derive 追加 [1,0,0] 且锚点与手写行保留", async () => {
    const logPath = path.join(ROOT, "anchor.md")
    fs.writeFileSync(logPath, "<!-- memory:mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa -->\n\n- 08:30 [kind:fact] 手写锚点段\n", "utf8")
    const store = mkStore([mkCp(9, 15, "log", "- 09:15 [kind:progress] 完成事件写入层单行投影改造\n补充：修复多行 memory_log 续行重复追加的问题\n继续补充更多背景说明文字")])
    const io = makeIo(logPath, true)
    const a = []
    for (let i = 0; i < 3; i++) a.push((await M.deriveDayViewToDiskPre({ logPath }, store, "2026-11-20", io, 450)).appended)
    assert.deepEqual(a, [1, 0, 0])
    const txt = fs.readFileSync(logPath, "utf8")
    assert.equal(countAnchors(txt), 2)
    assert.ok(txt.includes("<!-- memory:mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa -->"))
    assert.ok(txt.includes("- 08:30 [kind:fact] 手写锚点段"))
    assert.ok(txt.includes("；补充：修复多行 memory_log 续行重复追加的问题"))
  })

  await test("② 同前缀多条逐条消耗（磁盘旧主行数少于/等于目标行数）", async () => {
    const store = mkStore([
      mkCp(10, 0, "log", "- 10:00 [kind:fact] 同一个比较长的主段落标题甲\n第一补充说明内容", "k1"),
      mkCp(10, 0, "log", "- 10:00 [kind:fact] 同一个比较长的主段落标题乙\n第二补充说明内容", "k2"),
    ])
    const logPath1 = path.join(ROOT, "consume-one.md")
    fs.writeFileSync(logPath1, "- 10:00 [kind:fact] 同一个比较长的主段落标题\n", "utf8")
    // 构造两条 head 相同但摘要不同的场景：首段相同、续行不同 ⇒ 两行 head 相同
    const storeSameHead = mkStore([
      mkCp(10, 0, "log", "- 10:00 [kind:fact] 同一个比较长的主段落标题\n续行甲补充说明", "k1"),
      mkCp(10, 0, "log", "- 10:00 [kind:fact] 同一个比较长的主段落标题\n续行乙补充说明", "k2"),
    ])
    const r1 = await M.deriveDayViewToDiskPre({ logPath: logPath1 }, storeSameHead, "2026-11-20", makeIo(logPath1, false), 450)
    assert.equal(r1.appended, 1)
    assert.equal(r1.skipped, 1)
    // 重跑：磁盘现在已有 2 条 '- ' 行，逐条消耗后应 0 追加
    const r1Again = await M.deriveDayViewToDiskPre({ logPath: logPath1 }, storeSameHead, "2026-11-20", makeIo(logPath1, false), 450)
    assert.equal(r1Again.appended, 0)
    assert.equal(r1Again.skipped, 2)

    const logPath2 = path.join(ROOT, "consume-two.md")
    fs.writeFileSync(logPath2, "- 10:00 [kind:fact] 同一个比较长的主段落标题\n- 10:00 [kind:fact] 同一个比较长的主段落标题\n", "utf8")
    const r2 = await M.deriveDayViewToDiskPre({ logPath: logPath2 }, storeSameHead, "2026-11-20", makeIo(logPath2, false), 450)
    assert.equal(r2.appended, 0)
    assert.equal(r2.skipped, 2)
  })

  await test("②b projectDayViewRecordsPre 字段、排序与 summarizeLogPre 硬上限", () => {
    const s = mkStore([mkCp(9, 30, "log", "无时间前缀首行\n续行说明", "kk")])
    const recs = M.projectDayViewRecordsPre(s, "2026-11-20", 450)
    assert.equal(recs.length, 1)
    assert.equal(typeof recs[0].key, "string")
    assert.equal(recs[0].time, M.hhmmOfPre(s.events[0].checkpoints[0].at))
    assert.ok(recs[0].head.length > 0)
    assert.ok(recs[0].line.startsWith("- " + recs[0].time + " "))
    const longTxt = M.summarizeLogPre("首段\n" + "超长的后续补充内容描述句子".repeat(40))
    assert.ok(longTxt.length <= 180)
    assert.ok(!/[\r\n]/.test(longTxt))
  })

  await test("③ curate: idemKey 零投影，其他 kind 也不投影", () => {
    const store = mkStore([
      mkCp(9, 0, "log", "curate 归档正文不带横线", "curate:2026-11-20"),
      mkCp(9, 5, "log", "- 09:05 正常日志", "normal-1"),
      mkCp(9, 6, "plan", "- 09:06 计划不投影", "plan-1"),
    ])
    const recs = M.projectDayViewRecordsPre(store, "2026-11-20", 450)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].key, "normal-1")
    const view = M.renderDayViewPre(store, "2026-11-20", 450)
    assert.ok(!view.includes("curate"))
    assert.equal(view.trim().split("\n").length, 1)
  })

  await test("④ dayViewFormat: legacy_raw 保持旧原样拼接与旧派生行为", async () => {
    const store = mkStore([
      mkCp(9, 15, "log", "- 09:15 [kind:progress] 首行\n裸续行没有横线", "a"),
      mkCp(9, 5, "log", "- 09:05 [kind:fact] 更早一条", "b"),
      mkCp(9, 6, "log", "curate 文本", "curate:x"),
    ])
    const expectedLegacy = "- 09:05 [kind:fact] 更早一条\ncurate 文本\n- 09:15 [kind:progress] 首行\n裸续行没有横线\n"
    assert.equal(M.renderDayViewPre(store, "2026-11-20", 450, { dayViewFormat: "legacy_raw" }), expectedLegacy)
    const logPath = path.join(ROOT, "legacy.md")
    const io = makeIo(logPath, true)
    const r1 = await M.deriveDayViewToDiskPre({ logPath }, store, "2026-11-20", io, 450, { dayViewFormat: "legacy_raw" })
    assert.equal(r1.appended, 4) // legacy_raw 按非空行拆写（含裸续行与 curate），保持旧行为逐字节不变
    const txt = fs.readFileSync(logPath, "utf8")
    assert.ok(txt.includes("裸续行没有横线"))
    assert.ok(txt.includes("curate 文本"))
  })

  await test("⑤ appendHandoffCheckpointPre autoCreateEvent:false 无 eventId 抛 event-id-required 且 store 不变", async () => {
    const nonExist = path.join(ROOT, "no-shell-store.json")
    let err = null
    try {
      await M.appendHandoffCheckpointPre(nonExist, { ledgerText: "## 目标\n测试\n", autoCreateEvent: false })
    } catch (e) { err = e }
    assert.ok(err)
    assert.equal(err.code, "event-id-required")
    assert.ok(!fs.existsSync(nonExist))

    const existPath = path.join(ROOT, "exist-store.json")
    await M.createEventForWorkPre(existPath, { name: "已有活跃事件" })
    const before = fs.readFileSync(existPath, "utf8")
    err = null
    try {
      await M.appendHandoffCheckpointPre(existPath, { ledgerText: "## 目标\n测试\n", autoCreateEvent: false })
    } catch (e) { err = e }
    assert.ok(err)
    assert.equal(err.code, "event-id-required")
    assert.equal(fs.readFileSync(existPath, "utf8"), before)

    // 传了显式 eventId（即使 autoCreateEvent:false）正常追加
    const st = JSON.parse(before)
    const okRes = await M.appendHandoffCheckpointPre(existPath, { ledgerText: "## 目标\n显式归属\n", eventId: st.events[0].id, autoCreateEvent: false })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.eventId, st.events[0].id)
  })

  await test("⑥ mirrorPlanSectionsPre allowCreate:false 空库不建事件返回 ok:true 且不抛错", async () => {
    const storePath = path.join(ROOT, "mirror-empty.json")
    const res = await M.mirrorPlanSectionsPre(storePath, { planText: "## 目标\n测试白板目标\n", allowCreate: false })
    assert.equal(res.ok, true)
    assert.equal(res.mirrored, false)
    assert.equal(res.reason, "no-target-event")
    assert.ok(!fs.existsSync(storePath))

    // 有 active 事件时正常镜像；allowCreate 缺省 true 时保持旧兼容（自动建「项目白板」）
    const storePath2 = path.join(ROOT, "mirror-default.json")
    const defRes = await M.mirrorPlanSectionsPre(storePath2, { planText: "## 目标\n默认镜像目标\n" })
    assert.equal(defRes.ok, true)
    assert.ok(defRes.eventId)
  })
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true })
}

console.log("PASS " + pass + " / FAIL " + fail)
process.exit(fail ? 1 : 0)
