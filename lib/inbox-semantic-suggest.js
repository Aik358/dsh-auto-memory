/**
 * inbox-semantic-suggest.js —— 未归属随记进 Inbox 时的「只读归属建议」（绝不自动硬判写入）。
 *
 * 设计原则（来自用户裁定与两位 Astra 顾问共识）：
 * 1. 语义相似度只做「候选建议」，不做自动写入裁决（e5-small top1-top2 分差中位仅 0.006，硬判必误并）。
 * 2. 建议只在用户/模型已暂存 Inbox 后附在回执里，模型核对后显式认领：
 *    - 对：memory_event(action="append", eventId=建议ID, inboxRecordId=rec_xxx)
 *    - 不对：换正确 eventId 认领，或确认是独立新任务后再 create
 * 3. 优先用已预热的本地向量引擎（e5-small，零子代理/零 LLM 调用）；未预热或超预算时降级到中文双字词（bigram）词袋排序，绝不阻塞写盘。
 */

const STOP_BIGRAMS = new Set([
  '我们', '你们', '这个', '那个', '一下', '什么', '可以', '没有', '已经', '现在', '进行', '相关', '一个', '还是', '以及', '通过', '需要', '问题',
])

function bigramsOf(text) {
  const s = String(text || '').toLowerCase().replace(/<!--[\s\S]*?-->/g, ' ')
  const out = new Map()
  const add = (t, w) => { if (t && !STOP_BIGRAMS.has(t)) out.set(t, (out.get(t) || 0) + (w || 1)) }
  const cnRuns = s.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const run of cnRuns) {
    if (run.length === 2) { add(run, 1.5); continue }
    for (let i = 0; i < run.length - 1; i++) add(run.slice(i, i + 2), 1)
  }
  const enWords = s.match(/[a-z0-9_][a-z0-9_.-]{1,}/g) || []
  for (const w of enWords) add(w, 1.8)
  return out
}

function bigramScore(noteVec, evText) {
  const evVec = bigramsOf(evText)
  if (!noteVec.size || !evVec.size) return 0
  let dot = 0, n1 = 0, n2 = 0
  for (const [, v] of noteVec) n1 += v * v
  for (const [k, v2] of evVec) {
    n2 += v2 * v2
    const v1 = noteVec.get(k)
    if (v1) dot += v1 * v2
  }
  if (!dot || !n1 || !n2) return 0
  return dot / (Math.sqrt(n1) * Math.sqrt(n2))
}

function cosineOf(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0
}

/**
 * 给一条随记推荐最可能相关的 active 事件（排除空壳，最多 32 个最近活跃事件）。
 * 永不抛错；带时间预算（默认最多等待向量计算 900ms，超时回落 bigram）。
 */
export async function suggestInboxTargetEventsPre(input = {}) {
  const noteText = String(input.noteText || '').trim()
  const store = input.store && Array.isArray(input.store.events) ? input.store.events : []
  const limit = Math.min(3, Math.max(1, Number(input.limit) || 2))
  const excludeIds = new Set(Array.isArray(input.excludeEventIds) ? input.excludeEventIds.map(String) : [])
  if (!noteText || !store.length) return { source: 'none', suggestions: [] }

  const isShell = (ev) => {
    const sec = (ev && ev.sections) || {}
    const hasSec = ['goal', 'doing', 'deadend', 'next'].some((k) => String(sec[k] == null ? '' : sec[k]).trim())
    return !hasSec && !String(ev.summary || '').trim()
  }
  const pool = store
    .filter((ev) => ev && ev.id && ev.status === 'active' && !excludeIds.has(String(ev.id)) && !isShell(ev))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, 32)
  if (!pool.length) return { source: 'none', suggestions: [] }

  const textOfEv = (ev) => {
    const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints.slice(-3) : []
    return (String(ev.name || '') + ' ' + String(ev.summary || '') + ' ' + cps.map((c) => String((c && c.text) || '')).join(' ')).slice(0, 420)
  }

  // 1) Try vector suggestion only when local embedder is already ready (zero cold-start block)
  const sem = input.semanticEngine
  if (sem && typeof sem.embedQuery === 'function' && typeof sem.embedPassages === 'function') {
    try {
      const st = typeof sem.status === 'function' ? (sem.status() || {}) : {}
      if (st.ready && !st.disposed && !st.degraded) {
        const runVec = async () => {
          const qv = await sem.embedQuery(noteText.slice(0, 800))
          const evTexts = pool.map(textOfEv)
          const evVecs = await sem.embedPassages(evTexts)
          const scored = []
          for (let i = 0; i < pool.length; i++) {
            const s = cosineOf(qv, evVecs && evVecs[i])
            if (s > 0.2) scored.push({ eventId: String(pool[i].id), name: String(pool[i].name || '').slice(0, 40), score: Number(s.toFixed(3)) })
          }
          scored.sort((a, b) => b.score - a.score)
          return scored.slice(0, limit)
        }
        const timeoutMs = Math.max(100, Math.min(2000, Number(input.timeoutMs) || 900))
        const timer = new Promise((resolve) => { const t = setTimeout(() => resolve(null), timeoutMs); if (t && typeof t.unref === 'function') t.unref() })
        const list = await Promise.race([runVec().catch(() => null), timer])
        if (Array.isArray(list) && list.length) return { source: 'vector', suggestions: list }
      }
    } catch (_) { /* fall back to bigram */ }
  }

  // 2) Deterministic bigram fallback (pure JS, <5ms, never blocks event loop on IO)
  const nv = bigramsOf(noteText)
  const scored = []
  for (const ev of pool) {
    const s = bigramScore(nv, textOfEv(ev))
    if (s > 0.06) scored.push({ eventId: String(ev.id), name: String(ev.name || '').slice(0, 40), score: Number(s.toFixed(3)) })
  }
  scored.sort((a, b) => b.score - a.score)
  return { source: scored.length ? 'bigram' : 'none', suggestions: scored.slice(0, limit) }
}

/** 生成附在 Inbox 回执后的「核对并认领」引导文案（只写操作指引，不自动改归属）。 */
export function formatInboxSuggestionReceiptPre(recId, suggestResult) {
  const rid = String(recId || '').trim()
  if (!rid) return ''
  const sg = suggestResult && Array.isArray(suggestResult.suggestions) ? suggestResult.suggestions : []
  const lines = ['【归属核对与一键认领】']
  if (sg.length) {
    const srcLabel = suggestResult.source === 'vector' ? '本地语义向量' : '关键词相关度'
    lines.push('系统通过' + srcLabel + '建议这条随记可能属于以下任务（仅为建议，未自动写入任何事件）：')
    sg.forEach((s, i) => lines.push((i + 1) + '. ' + s.name + '（eventId=' + s.eventId + '）'))
    lines.push('请根据任务实际内容核对：')
    const topId = sg[0].eventId
    lines.push('· 若建议**对**：调用 memory_event(action="append", eventId="' + topId + '", inboxRecordId="' + rid + '") 认领归入该事件（不要重调 memory_log 写重复正文）。')
    const alt = sg[1] ? '，或改用第 2 个建议 eventId=' + sg[1].eventId : ''
    lines.push('· 若建议**不对**：换成真正归属的事件 eventId 调同一认领接口（memory_event action="append" + inboxRecordId="' + rid + '"）' + alt + '；若它是一条独立新任务，先用 memory_event(action="create", name=...) 建任务再认领；若只是无需归任务的备忘，留在收件箱即可。')
  } else {
    lines.push('暂未找到足够相关的现有进行中任务（未自动新建空壳事件）。')
    lines.push('请按需处理：①已有归属任务时用 memory_recall(scope="events", query="关键词") 查其 eventId，再调 memory_event(action="append", eventId=目标ID, inboxRecordId="' + rid + '") 认领；②确属全新任务时 memory_event(action="create", name=...) 后再认领；③普通备忘可继续留在收件箱。')
  }
  return '\n' + lines.join('\n')
}

export default { suggestInboxTargetEventsPre, formatInboxSuggestionReceiptPre }
