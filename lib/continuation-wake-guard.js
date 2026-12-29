/**
 * continuation-wake-guard.js —— 已交接源会话的「迟到回传唤醒防冲突」护栏（纯模块，显式依赖注入）。
 *
 * 背景（研究报告 01-handoff-retirement-wake-research 实证）：
 * 免仪式短卡接续（compact_card / no_ritual_carry）不会给旧会话发「退役通知」消息。
 * 但宿主在以下情况仍会唤醒已经交接出去的旧会话开新 turn：
 *   - pinned subagent 结算回传（source.kind === 'subagent-settled'）；
 *   - 后台任务完成唤醒（source.kind === 'tool-jobs'）；
 *   - 定时任务触发旧目标会话（source.kind === 'schedule'）。
 * agent-message 属会话间消息，默认不作为迟到回传触发源（与 lib/index.js 预筛保持一致）。
 * 计划函数只做纯计算（不修改 state、不消费签名）；调用方在 notice 成功追加后执行 seenSet.add(signature)，
 * 由具备时间戳 admission 的 WakeSeenSet 记录消费时刻，实现每个 agent 60 分钟滑窗最多 4 次限流。
 */

export const RETIRED_WAKE_GUARD_MODES = Object.freeze(['targeted_once', 'off'])

export const LATE_WAKE_SOURCE_KINDS = Object.freeze(['subagent-settled', 'tool-jobs', 'schedule'])

const RATE_WINDOW_MS = 60 * 60 * 1000
const RATE_MAX_PER_WINDOW = 4
const MAX_SIGNATURES_PER_AGENT = 256

/**
 * 兼容 Set 接口的签名集合：重写 add() 记录 admission 时间戳（index.js 在 notice push 成功后调用 add）。
 * 计划函数只读 has(signature, now) 与 activeCount(now)，不写入、不消费。
 */
class WakeSeenSet extends Set {
  constructor() {
    super()
    this._admissions = []
  }

  add(signature, nowMs) {
    try {
      const key = String(signature)
      if (!super.has(key)) {
        const n = Number(nowMs)
        const at = Number.isFinite(n) && n > 0 ? n : Date.now()
        super.add(key)
        this._admissions.push({ signature: key, at })
        if (this._admissions.length > MAX_SIGNATURES_PER_AGENT) {
          const removed = this._admissions.splice(0, this._admissions.length - MAX_SIGNATURES_PER_AGENT)
          for (const r of removed) super.delete(r.signature)
        }
      }
    } catch (_) {}
    return this
  }

  has(signature, nowMs) {
    try {
      return super.has(String(signature))
    } catch (_) {
      return false
    }
  }

  /** 统计 nowMs 之前 60 分钟滑窗内的已消费提醒次数（顺带清理过期 admission）。 */
  activeCount(nowMs) {
    try {
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
      const cutoff = now - RATE_WINDOW_MS
      if (Array.isArray(this._admissions)) {
        while (this._admissions.length && this._admissions[0].at <= cutoff) this._admissions.shift()
        let n = 0
        for (const item of this._admissions) {
          if (item && Number.isFinite(item.at) && item.at > cutoff && item.at <= now + 60_000) n++
        }
        return n
      }
      return 0
    } catch (_) {
      return 0
    }
  }
}

export function normalizeRetiredWakeGuardModePre(v) {
  try {
    return RETIRED_WAKE_GUARD_MODES.includes(v) ? v : 'targeted_once'
  } catch (_) {
    return 'targeted_once'
  }
}

function safeNowPre(input) {
  try {
    const n = input && input.now
    const v = typeof n === 'function' ? n() : n
    const num = Number(v)
    return Number.isFinite(num) && num > 0 ? num : Date.now()
  } catch (_) {
    return Date.now()
  }
}

/** 提取消息中的文本摘要（有界、不抛错）。 */
function textOfMessagePre(m) {
  try {
    const c = m && m.content
    if (typeof c === 'string') return c.slice(0, 160)
    if (Array.isArray(c)) {
      const parts = []
      for (const b of c) {
        try {
          if (b && typeof b.text === 'string') parts.push(b.text)
        } catch (_) {}
      }
      return parts.join(' ').slice(0, 160)
    }
  } catch (_) {}
  return ''
}

function seenHasPre(seen, sig, nowMs) {
  try {
    if (!seen || typeof seen.has !== 'function') return false
    if (seen instanceof WakeSeenSet) return seen.has(sig, nowMs)
    // 外部自带 timestamps Map/Set 的兼容：若有 admissions/timestamps 记录且已过期则视为未见过
    const tsMap = seen.admissions instanceof Map ? seen.admissions : (seen.timestamps instanceof Map ? seen.timestamps : null)
    if (tsMap && tsMap.has(sig)) {
      const ts = Number(tsMap.get(sig))
      if (Number.isFinite(ts) && nowMs - ts >= RATE_WINDOW_MS) return false
    }
    return !!seen.has(sig)
  } catch (_) {
    return false
  }
}

function countWindowAdmissionsPre(seen, nowMs) {
  try {
    if (!seen) return 0
    if (typeof seen.activeCount === 'function') return seen.activeCount(nowMs)
    const arr = Array.isArray(seen.admissions) ? seen.admissions : (Array.isArray(seen.timestamps) ? seen.timestamps : null)
    if (arr) {
      const cutoff = nowMs - RATE_WINDOW_MS
      let n = 0
      for (const item of arr) {
        const ts = typeof item === 'number' ? item : Number(item && item.at)
        if (Number.isFinite(ts) && ts > cutoff && ts <= nowMs) n++
      }
      return n
    }
    return 0
  } catch (_) {
    return 0
  }
}

/**
 * 判断 pre-step 入参 messages 中是否有迟到唤醒来源，并生成提醒文本（不写盘、不消费状态）。
 * 去重与限流：同 signature 已消费返回 duplicate；每个 agent 60 分钟滑窗内最多提醒 4 次，第 5 次起 rate-limited。
 */
export function planRetiredWakeNoticePre(input = {}) {
  try {
    if (!input || typeof input !== 'object') return { emit: false, text: '' }
    const mode = normalizeRetiredWakeGuardModePre(input.mode)
    if (mode === 'off') return { emit: false, text: '', reason: 'off' }
    const record = input.record
    if (!record || typeof record !== 'object') return { emit: false, text: '', reason: 'no-record' }
    const from = record.from
    const to = record.to
    if (typeof from !== 'string' || !from.trim() || typeof to !== 'string' || !to.trim()) {
      return { emit: false, text: '', reason: 'no-handoff-target' }
    }
    const msgs = Array.isArray(input.messages) ? input.messages : []
    const kinds = []
    const fpParts = []
    for (const m of msgs) {
      try {
        if (!m || typeof m !== 'object' || !m.source || typeof m.source !== 'object') continue
        const k = typeof m.source.kind === 'string' ? m.source.kind : ''
        // 忽略插件自己发出的 notice/tail（source.kind === 'auto-memory'），防自我触发；agent-message 默认不触发
        if (!LATE_WAKE_SOURCE_KINDS.includes(k)) continue
        kinds.push(k)
        fpParts.push(k + ':' + textOfMessagePre(m).slice(0, 60))
      } catch (_) {}
    }
    if (!kinds.length) return { emit: false, text: '', reason: 'no-late-wake-source' }

    const sig = fpParts.join('|') + '|' + String(record.at || '') + '|' + String(to) + '|' + String(from)
    const nowMs = safeNowPre(input)
    const seen = input.seenSet
    if (seenHasPre(seen, sig, nowMs)) return { emit: false, text: '', reason: 'duplicate', signature: sig }
    if (countWindowAdmissionsPre(seen, nowMs) >= RATE_MAX_PER_WINDOW) {
      return { emit: false, text: '', reason: 'rate-limited', signature: sig }
    }

    const toId = to.trim().slice(0, 200)
    const atStr = (() => { try { return new Date(Number(record.at) || nowMs).toISOString().slice(0, 19).replace('T', ' ') } catch (_) { return '此前' } })()
    const evRaw = typeof record.eventId === 'string' ? record.eventId.trim() : ''
    const evId = /^evt_[0-9a-z]{4,}$/i.test(evRaw) ? evRaw : ''
    const statusNote = record.status === 'pending'
      ? '交接状态为 pending（正在核实后继会话 ' + toId + '），请先不要在此推进主线'
      : '主线已于 ' + atStr + ' 交接（handoff）给后继会话（successor/to）' + toId
    const lines = [
      '[主线已交接 · 回传范围提醒] 本会话（原会话）' + statusNote + '。当前这轮唤醒来自后台/子代理/定时迟到回传（' + Array.from(new Set(kinds)).join(', ') + '），不是用户在原窗口发起的新主线任务：',
      '1. 请只处理本条回传结果本身（如收取子代理产出、确认后台命令结果、向用户简要说明或把结果转交/告知后继会话 successor/to=' + toId + '）；不要在本窗口与后继会话并行推进主线、不要重复修改同一批代码/配置文件。',
      evId
        ? ('2. 若确需把该回传沉淀进记忆，只向已确认的任务事件追加检查点（eventId="' + evId + '"，#' + evId + '，若它仍处 active/paused；若已 closed 或不确定归属则先 memory_recall(scope="events", query="") 核实）。')
        : '2. 若确需把该回传留存为记忆，先用 memory_recall(scope="events", query="") 核实归属事件后带 eventId 追加检查点，或交由后继会话 ' + toId + ' 合并；若用户在原窗口直接发来新指令，以用户新指令为准。',
      '（本条提醒仅针对当前迟到回传，一次性提示，不锁死会话。）',
    ]
    return { emit: true, text: lines.join('\n'), signature: sig }
  } catch (_) {
    return { emit: false, text: '' }
  }
}

/** 工厂：封装按 agent 记忆已提醒签名与 admission 时间戳（WeakMap<agent, WakeSeenSet>）。 */
export function createRetiredWakeGuardStatePre() {
  const map = new WeakMap()
  return {
    seenSetFor(agent) {
      try {
        if (!agent || (typeof agent !== 'object' && typeof agent !== 'function')) return null
        let s = map.get(agent)
        if (!s) { s = new WakeSeenSet(); map.set(agent, s) }
        return s
      } catch (_) {
        return null
      }
    },
  }
}

export default { RETIRED_WAKE_GUARD_MODES, LATE_WAKE_SOURCE_KINDS, normalizeRetiredWakeGuardModePre, planRetiredWakeNoticePre, createRetiredWakeGuardStatePre }
