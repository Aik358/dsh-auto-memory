/**
 * continuation-wake-guard.js —— 已交接源会话的「迟到回传唤醒防冲突」护栏（纯模块，显式依赖注入）。
 *
 * 背景（研究报告 01-handoff-retirement-wake-research 实证）：
 * 免仪式短卡接续（compact_card / no_ritual_carry）不会给旧会话发「退役通知」消息。
 * 但宿主在以下情况仍会唤醒已经交接出去的旧会话开新 turn：
 *   - pinned subagent 结算回传（source.kind === 'subagent-settled'，idle 走 queue/followup，busy 走 steer）；
 *   - 后台任务完成唤醒（source.kind === 'tool-jobs'，默认 wakeup）；
 *   - 定时任务触发旧目标会话（source.kind === 'schedule'）。
 * 本模块不阻止、不取消任何 pinned child 或后台任务，也不把提示塞进 systemPrompt.context 主快照桶（零击穿主快照）；
 * 只在本次 pre-step 批次包含上述迟到唤醒消息时，通过独立 notice 消息追加一条简短的「回传范围约束」。
 */

export const RETIRED_WAKE_GUARD_MODES = Object.freeze(['targeted_once', 'off'])

export const LATE_WAKE_SOURCE_KINDS = Object.freeze(['subagent-settled', 'tool-jobs', 'schedule', 'agent-message'])

export function normalizeRetiredWakeGuardModePre(v) {
  return RETIRED_WAKE_GUARD_MODES.includes(v) ? v : 'targeted_once'
}

/** 提取消息中的文本摘要（有界、不抛错）。 */
function textOfMessagePre(m) {
  try {
    const c = m && m.content
    if (typeof c === 'string') return c.slice(0, 160)
    if (Array.isArray(c)) return c.map((b) => (b && b.text) || '').join(' ').slice(0, 160)
  } catch (_) {}
  return ''
}

/**
 * 判断 pre-step 入参 messages 中是否有迟到唤醒来源，并生成提醒文本（不写盘、不消费状态）。
 * 去重由 guardState（WeakMap<agent, Set>）按「回传消息的特征签名」完成：
 * 同一批迟到消息在首次 turn 提醒过一次后，本轮后续 tool-step 或重放不重复刷屏。
 */
export function planRetiredWakeNoticePre(input = {}) {
  const mode = normalizeRetiredWakeGuardModePre(input.mode)
  if (mode === 'off') return { emit: false, text: '' }
  const record = input.record
  if (!record || !record.from || !record.to) return { emit: false, text: '' }
  const msgs = Array.isArray(input.messages) ? input.messages : []
  const kinds = []
  let fpParts = []
  for (const m of msgs) {
    if (!m || !m.source) continue
    const k = String(m.source.kind || '')
    // 忽略插件自己发出的 notice/tail（source.kind === 'auto-memory'），防自我触发
    if (k !== 'subagent-settled' && k !== 'tool-jobs' && k !== 'schedule' && k !== 'agent-message') continue
    kinds.push(k)
    fpParts.push(k + ':' + textOfMessagePre(m).slice(0, 60))
  }
  if (!kinds.length) return { emit: false, text: '' }
  const sig = fpParts.join('|') + '|' + String(record.at || '') + '|' + String(record.to || '')
  const seen = input.seenSet
  if (seen && typeof seen.has === 'function' && seen.has(sig)) return { emit: false, text: '', signature: sig }
  const toId = String(record.to || '')
  const atStr = (() => { try { return new Date(Number(record.at) || Date.now()).toISOString().slice(0, 19).replace('T', ' ') } catch (_) { return '此前' } })()
  const evId = typeof record.eventId === 'string' && /^evt_[0-9a-z]{4,}$/i.test(record.eventId.trim()) ? record.eventId.trim() : ''
  const statusNote = record.status === 'pending' ? '交接状态为 pending（正在核实后继），请先不要在此推进主线' : '主线已于 ' + atStr + ' 交接给后继会话 ' + toId
  const lines = [
    '[主线已交接 · 回传范围提醒] 本会话（原会话）' + statusNote + '。当前这轮唤醒来自后台/子代理/定时回传（' + Array.from(new Set(kinds)).join(', ') + '），不是用户在原窗口发起的新主线任务：',
    '1. 请只处理本条回传结果本身（如收取子代理产出、确认后台命令结果、向用户简要说明或把结果转交/告知后继会话 ' + toId + '）；不要在本窗口与后继会话并行推进主线、不要重复修改同一批代码/配置文件。',
    evId
      ? ('2. 若确需把该回传沉淀进记忆，只向已确认的任务事件追加检查点（eventId="' + evId + '"，若它仍处 active/paused；若已 closed 或不确定归属则写 memory_log 进随记收件箱由用户核对）。')
      : '2. 若确需把该回传留存为记忆，用 memory_log 记入未归属随记收件箱（不写死事件、不挂最近事件），并提示用户去后继会话 ' + toId + ' 合并；若用户在原窗口直接发来新指令，以用户新指令为准。',
    '（本条提醒仅针对当前迟到回传，一次性提示，不锁死会话。）',
  ]
  return { emit: true, text: lines.join('\n'), signature: sig }
}

/** 简单工厂：封装按 agent 记忆已提醒签名（防重放与 step 级重复，容量上限 128）。 */
export function createRetiredWakeGuardStatePre() {
  const map = new WeakMap()
  return {
    seenSetFor(agent) {
      if (!agent || (typeof agent !== 'object' && typeof agent !== 'function')) return null
      let s = map.get(agent)
      if (!s) { s = new Set(); map.set(agent, s) }
      if (s.size > 128) { const first = s.values().next(); if (!first.done) s.delete(first.value) }
      return s
    },
  }
}

export default { RETIRED_WAKE_GUARD_MODES, LATE_WAKE_SOURCE_KINDS, normalizeRetiredWakeGuardModePre, planRetiredWakeNoticePre, createRetiredWakeGuardStatePre }