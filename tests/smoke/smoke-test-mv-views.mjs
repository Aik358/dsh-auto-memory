import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  VIEW_RENDERER_VERSION,
  computeViewsSourceHashPre,
  renderDayLogMarkdownPre,
  renderEventHandoffViewPre,
  renderPlanFromEventsV2Pre,
  parseGeneratedViewMetaPre,
} from "../../lib/memory-views.js"
import { parseLedgerSectionsPre } from "../../lib/event-write.js"

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-views-"))

function localMs(y, m, d, hh, mm) {
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime()
}

try {
  const date = "2026-10-24"
  // 02:30 本地时间在默认 450 分钟日界前 ⇒ 记忆日属于 2026-10-24；当日 23:40 属于 2026-10-24
  const atEarly = localMs(2026, 10, 25, 2, 30)
  const atLate = localMs(2026, 10, 24, 23, 40)
  const atOther = localMs(2026, 10, 25, 12, 0)

  const events = [
    {
      id: "evt_aaaaaaaa",
      name: "登录修复",
      status: "active",
      summary: "修复登录态丢失",
      updatedAt: atLate + 1000,
      constraints: ["不改宿主文件", "不改宿主文件", "纯函数零 IO"],
      sections: { goal: "保持登录稳定", doing: "补齐刷新链路", deadend: "旧方案→token 过期", next: "- 补回归测试\n- 已完成联调" },
      checkpoints: [
        { at: atLate, kind: "log", text: "第一行进展\n第二行补充说明", idemKey: "log:1" },
        { at: atEarly, kind: "progress", text: "凌晨进展：跨日界前仍显示本地时分", idemKey: "prog:1" },
        { at: atLate + 10, kind: "log", text: "自动沉淀条目", idemKey: "curate:abc" },
        { at: atLate + 20, kind: "log", text: "已认领 inbox 对应的重复条目 rec_c1", idemKey: "inbox:rec_c1" },
        { at: atLate + 30, kind: "decision", text: "采用纯函数投影方案", idemKey: "dec:1" },
      ],
    },
    {
      id: "evt_bbbbbbbb",
      name: "已关闭发布",
      status: "closed",
      summary: "旧发布任务",
      updatedAt: atOther,
      sections: { goal: "发布", doing: "收尾", deadend: "", next: "关闭事件待办不应出现在 PLAN" },
      checkpoints: [{ at: atOther, kind: "log", text: "非当日的日志", idemKey: "log:other" }],
    },
    {
      id: "evt_cccccccc",
      name: "空壳事件",
      status: "active",
      summary: "",
      sections: { goal: "", doing: "", deadend: "", next: "" },
      checkpoints: [],
    },
  ]

  const inboxRecords = [
    { id: "rec_u1", memDate: date, text: "未认领的 inbox 备忘\n含第二行", status: "unassigned", linkedEventId: null, at: atLate + 50 },
    { id: "rec_c1", memDate: date, text: "已认领且 checkpoint 已包含 rec_c1", status: "claimed", linkedEventId: "evt_aaaaaaaa", at: atLate + 60 },
    { id: "rec_c2", memDate: date, text: "已认领但 checkpoint 尚未投影", status: "claimed", linkedEventId: "evt_aaaaaaaa", at: atLate + 70 },
    { id: "rec_arc", memDate: date, text: "已归档 inbox 不应出现", status: "archived", linkedEventId: null, at: atLate + 80 },
  ]

  // ① 两次调用逐字节相同 + hash 稳定与排序无关
  const day1 = renderDayLogMarkdownPre({ date, events, inboxRecords })
  const day2 = renderDayLogMarkdownPre({ date, inboxRecords: inboxRecords.slice().reverse(), events: events.slice().reverse() })
  assert.equal(day1, day2, "同日视图两次渲染必须逐字节一致")
  const hash1 = computeViewsSourceHashPre({ events, inboxRecords })
  const hash2 = computeViewsSourceHashPre({ events: events.slice().reverse(), inboxRecords: inboxRecords.slice().reverse() })
  assert.equal(VIEW_RENDERER_VERSION, "mv1")
  assert.equal(hash1, hash2, "输入按 id 乱序不应改变 sourceHash")
  assert.match(hash1, /^[0-9a-f]{64}$/)

  // ② 所有进展行严格 "- HH:MM " 开头且无裸续行
  const dayLines = day1.split("\n").filter(Boolean)
  assert.equal(dayLines[0], "# " + date)
  for (const line of dayLines.slice(1)) {
    assert.match(line, /^- \d{2}:\d{2} /, "进展行格式不合法: " + line)
  }
  assert.ok(day1.includes("第一行进展；第二行补充说明 [evt_aaaaaaaa]"), "多行文本应以；折叠")
  assert.ok(day1.includes("- 02:30 "), "日界前时间仍显示本地时分 02:30")

  // ③ 日报无 curate: 条目、无 archived inbox
  assert.ok(!day1.includes("自动沉淀条目"), "curate: 检查点不得进入日报")
  assert.ok(!day1.includes("已归档 inbox"), "archived inbox 不得进入日报")
  assert.ok(!day1.includes("非当日的日志"), "非本记忆日检查点不得进入日报")

  // ④ 已关联 inbox 去重（已投影跳过、未投影标 [已关联:...]、未认领标 [inbox:...]）
  assert.ok(!day1.includes("已认领且 checkpoint 已包含"), "已由 checkpoint 表达的 inbox 记录不应重复")
  assert.ok(day1.includes("[inbox:rec_u1]"))
  assert.ok(day1.includes("[已关联:evt_aaaaaaaa]"))

  // 空日报只返回标题行加换行
  assert.equal(renderDayLogMarkdownPre({ date: "2026-01-01", events, inboxRecords }), "# 2026-01-01\n")

  // ⑤ 交接视图四个标题齐全且顺序对，兼容 parseLedgerSectionsPre，meta 幂等
  const handoff1 = renderEventHandoffViewPre({ event: events[0], inboxRecords, sourceHash: hash1 })
  const handoff2 = renderEventHandoffViewPre({ event: events[0], inboxRecords, sourceHash: hash1 })
  assert.equal(handoff1, handoff2, "交接账本不含实时时钟，必须逐字节幂等")
  const heads = handoff1.split("\n").filter((l) => l.startsWith("## "))
  assert.deepEqual(heads, ["## 任务状态", "## 目标", "## 已试方案与失败原因", "## 进度与下一步"])
  assert.ok(handoff1.startsWith("# 交接账本 · 登录修复\n"))
  const parsed = parseLedgerSectionsPre(handoff1)
  assert.ok(parsed.goal.includes("保持登录稳定"))
  assert.ok(parsed.deadend.includes("token 过期"))
  assert.ok(parsed.next.includes("补回归测试"))

  // ⑥ PLAN 中不含 closed 事件待办，且不含空壳事件，无 Markdown 表格
  const plan = renderPlanFromEventsV2Pre({ events, wsName: "dsh-auto-memory" })
  assert.ok(plan.startsWith("# 项目白板 · dsh-auto-memory"))
  assert.ok(plan.includes("## 当前状态"))
  assert.ok(plan.includes("## 近期进展（按时间倒序）"))
  assert.ok(plan.includes("## 关键约束"))
  assert.ok(plan.includes("## 待办"))
  assert.ok(!plan.includes("关闭事件待办不应出现在 PLAN"), "closed 事件待办不得进入 PLAN")
  assert.ok(!plan.includes("evt_cccccccc"), "空壳 active 事件不得进入当前状态")
  assert.ok(!plan.includes("已完成联调"), "含「已完成」的待办行被过滤")
  assert.ok(!plan.includes("|"), "PLAN 不使用 Markdown 表格")
  const todoPart = plan.split("## 待办")[1]
  assert.ok(todoPart.includes("补回归测试 [evt_aaaaaaaa]"))

  // ⑦ maxChars 生效且按整行截断
  const tiny = renderPlanFromEventsV2Pre({ events, wsName: "dsh-auto-memory", maxChars: 140 })
  assert.ok(tiny.length <= 140, "maxChars 限制总长度: " + tiny.length)
  const fullLines = plan.split("\n")
  assert.ok(tiny.split("\n").every((l) => fullLines.includes(l)), "截断后每一行都必须是完整行")

  // ⑧ parseGeneratedViewMetaPre 正反例
  const metaPos = parseGeneratedViewMetaPre(handoff1)
  assert.deepEqual(metaPos, { isGenerated: true, renderer: "mv1", eventId: "evt_aaaaaaaa" })
  assert.deepEqual(parseGeneratedViewMetaPre("# 手写账本\n## 目标\n无标记"), { isGenerated: false })
  assert.deepEqual(parseGeneratedViewMetaPre(""), { isGenerated: false })

  // 临时目录落一份样本供人工核对（测试数据隔离在系统临时目录）
  fs.writeFileSync(path.join(tmpDir, "day.md"), day1, "utf8")
  fs.writeFileSync(path.join(tmpDir, "plan.md"), plan, "utf8")
  console.log("PASS smoke-test-mv-views: all assertions passed")
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
