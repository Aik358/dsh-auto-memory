/**
 * inbox-semantic-suggest.js —— 未归属随记进 Inbox 时的「只读归属建议」（绝不自动硬判写入）。
 *
 * 设计原则（来自用户裁定与两位 Astra 顾问共识）：
 * 1. 语义相似度只做「候选建议」，不做自动写入裁决（e5-small top1-top2 分差中位仅 0.006，硬判必误并）。
 * 2. 建议只在随记已暂存 Inbox 后附在回执里，模型核对后显式认领：
 *    - 对：memory_event(action="append", eventId=建议ID, inboxRecordId=rec_xxx)
 *    - 不对：换正确 eventId 认领，或确认是独立新任务后再 create 再认领
 * 3. 优先用已预热的本地向量引擎（e5-small）；带 vectorCache 增量复用事件向量（仅嵌入缺失向量，池上限 32），
 *    失败、超时（默认 1200ms，钳 200..5000ms）或未预热时降级到中文双字词（bigram）词袋排序，绝不阻塞写盘。
 */

const STOP_BIGRAMS = new Set([
  '我们', '你们', '这个', '那个', '一下', '什么', '可以', '没有', '已经', '现在', '进行', '相关', '一个', '还是', '以及', '通过', '需要', '问题',
])

const VECTOR_CACHE_CAPACITY = 512
const VECTOR_CACHE_EVICT = 128
const MAX_POOL_SIZE = 128 // 覆盖 100+ active 工作区中非最近更新的任务，避免第 33 名以后的真实任务永远进不了推荐池
const VECTOR_CACHE_ORDER = new WeakMap()

function bigramsOf(text) {
  try {
    const s = String(text == null ? '' : text).toLowerCase().replace(/<!--[\s\S]*?-->/g, ' ')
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
  } catch (_) {
    return new Map()
  }
}

function bigramScore(noteVec, evText) {
  try {
    const evVec = bigramsOf(evText)
    if (!noteVec || !noteVec.size || !evVec.size) return 0
    let dot = 0, n1 = 0, n2 = 0
    for (const [, v] of noteVec) n1 += v * v
    for (const [k, v2] of evVec) {
      n2 += v2 * v2
      const v1 = noteVec.get(k)
      if (v1) dot += v1 * v2
    }
    if (!dot || !n1 || !n2) return 0
    return dot / (Math.sqrt(n1) * Math.sqrt(n2))
  } catch (_) {
    return 0
  }
}

function isVectorLike(v) {
  try {
    if (!v || (typeof v !== 'object')) return false
    if (!Array.isArray(v) && !ArrayBuffer.isView(v)) return false
    return typeof v.length === 'number' && v.length > 0
  } catch (_) {
    return false
  }
}

function cosineOf(a, b) {
  try {
    if (!isVectorLike(a) || !isVectorLike(b) || a.length !== b.length) return 0
    let dot = 0, na = 0, nb = 0
    for (let i = 0; i < a.length; i++) {
      const x = Number(a[i])
      const y = Number(b[i])
      if (!Number.isFinite(x) || !Number.isFinite(y)) return 0
      dot += x * y
      na += x * x
      nb += y * y
    }
    if (!na || !nb) return 0
    const c = dot / (Math.sqrt(na) * Math.sqrt(nb))
    if (!Number.isFinite(c)) return 0
    return Math.max(0, Math.min(1, c))
  } catch (_) {
    return 0
  }
}

function isShellEventPre(ev) {
  try {
    if (!ev || typeof ev !== 'object') return true
    const sec = ev.sections && typeof ev.sections === 'object' ? ev.sections : {}
    const hasSec = ['goal', 'doing', 'deadend', 'next'].some((k) => {
      try { return String(sec[k] == null ? '' : sec[k]).trim().length > 0 } catch (_) { return false }
    })
    const hasSum = String(ev.summary == null ? '' : ev.summary).trim().length > 0
    return !hasSec && !hasSum
  } catch (_) {
    return true
  }
}

function cacheKeyOf(ev) {
  try {
    const cpsLen = ev && ev.checkpoints && typeof ev.checkpoints.length === 'number' ? ev.checkpoints.length : 0
    return String(ev.id) + ':' + String(ev.updatedAt || 0) + ':' + String(cpsLen || 0)
  } catch (_) {
    return String(ev && ev.id) + ':0:0'
  }
}

function safeCacheGet(cache, key) {
  try {
    if (!cache || typeof cache.get !== 'function') return undefined
    return cache.get(key)
  } catch (_) {
    return undefined
  }
}

function cacheSizeOf(cache) {
  try {
    const raw = cache && typeof cache.size === 'function' ? cache.size() : cache && cache.size
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : NaN
  } catch (_) {
    return NaN
  }
}

function cacheOrderFor(cache) {
  try {
    if (!cache || (typeof cache !== 'object' && typeof cache !== 'function')) return null
    let order = VECTOR_CACHE_ORDER.get(cache)
    if (!Array.isArray(order)) { order = []; VECTOR_CACHE_ORDER.set(cache, order) }
    return order
  } catch (_) {
    return null
  }
}

function trimVectorCache(cache) {
  try {
    const size = cacheSizeOf(cache)
    if (!cache || !Number.isFinite(size) || size < VECTOR_CACHE_CAPACITY) return
    if (typeof cache.keys !== 'function' || typeof cache.delete !== 'function') return
    // Map/类 Map（迭代顺序即插入顺序）按最老优先删除 128 个（或当前一半，取较小量保证腾出空间）
    const it = cache.keys()
    if (!it || typeof it.next !== 'function') return
    const toDelete = []
    const target = Math.min(VECTOR_CACHE_EVICT, Math.max(1, Math.floor(size / 2)))
    for (let i = 0; i < target; i++) {
      const step = it.next()
      if (!step || step.done) break
      toDelete.push(step.value)
    }
    for (const k of toDelete) cache.delete(k)
  } catch (_) {}
}

function trimTrackedVectorCache(cache) {
  try {
    if (!cache || typeof cache.delete !== 'function') return
    const order = cacheOrderFor(cache)
    const size = cacheSizeOf(cache)
    if (!order || !Number.isFinite(size) || size < VECTOR_CACHE_CAPACITY) return
    const target = Math.min(VECTOR_CACHE_EVICT, Math.max(1, Math.floor(size / 2)), order.length)
    const keys = order.splice(0, target)
    for (const key of keys) cache.delete(key)
  } catch (_) {}
}

function safeCacheSet(cache, key, value) {
  try {
    if (!cache || typeof cache.set !== 'function') return
    const size = cacheSizeOf(cache)
    if (!Number.isFinite(size)) return
    const hasOrderedKeys = typeof cache.keys === 'function' && typeof cache.delete === 'function'
    if (size >= VECTOR_CACHE_CAPACITY) {
      if (hasOrderedKeys) trimVectorCache(cache)
      else trimTrackedVectorCache(cache)
    }
    const afterTrim = cacheSizeOf(cache)
    if (afterTrim >= VECTOR_CACHE_CAPACITY) {
      let alreadyPresent = false
      try { alreadyPresent = typeof cache.has === 'function' ? !!cache.has(key) : cache.get(key) !== undefined } catch (_) {}
      // A keyless Map-like cache cannot expose unknown old keys; never grow it past the hard cap.
      if (!alreadyPresent) return
    }
    cache.set(key, value)
    if (!hasOrderedKeys) {
      const order = cacheOrderFor(cache)
      if (order && !order.includes(key)) order.push(key)
    }
  } catch (_) {}
}

function timeoutMsOf(input) {
  try {
    const raw = input && input.timeoutMs
    if (raw === undefined || raw === null || raw === '') return 1200
    const n = Number(raw)
    if (!Number.isFinite(n)) return 1200
    return Math.max(200, Math.min(5000, n))
  } catch (_) {
    return 1200
  }
}

/**
 * 带超时预算执行 fn；timer 在完成/异常/超时时均 clearTimeout。
 * 底层 promise 在 race 结束后仍挂 rejection 处理（由 workPromise.catch 吸收），绝不产生迟到 unhandledRejection。
 * 返回 { status: 'ok' | 'timeout' | 'error', value }。
 */
async function runWithBudgetPre(fn, timeoutMs) {
  let timerId = null
  let workPromise = null
  try {
    workPromise = Promise.resolve().then(fn)
  } catch (_) {
    return { status: 'error', value: undefined }
  }
  // 独立吸收 rejection，保证即使 race 已超时或已 settle，底层迟到 reject 也绝不触发 unhandledRejection
  const guarded = workPromise.then(
    (value) => ({ status: 'ok', value }),
    () => ({ status: 'error', value: undefined }),
  )
  try {
    const timeoutPromise = new Promise((resolve) => {
      timerId = setTimeout(() => resolve({ status: 'timeout', value: undefined }), timeoutMs)
      // 不 unref：测试与调用方需要真实等待最多 timeoutMs（200..5000ms）即返回
    })
    const outcome = await Promise.race([guarded, timeoutPromise])
    return outcome && typeof outcome.status === 'string' ? outcome : { status: 'error', value: undefined }
  } catch (_) {
    return { status: 'error', value: undefined }
  } finally {
    if (timerId !== null) {
      try { clearTimeout(timerId) } catch (_) {}
      timerId = null
    }
  }
}

function limitOf(input) {
  try {
    const n = Number(input && input.limit)
    if (!Number.isFinite(n) || n <= 0) return 3
    return Math.max(1, Math.min(10, Math.floor(n)))
  } catch (_) {
    return 3
  }
}

function normalizeSuggestion(s) {
  try {
    if (!s || typeof s !== 'object') return null
    const eventId = String(s.eventId || '').trim()
    if (!eventId) return null
    const scoreNum = Number(s.score)
    return {
      eventId,
      name: String(s.name == null ? '' : s.name).slice(0, 60),
      score: Number.isFinite(scoreNum) ? scoreNum : 0,
      reason: String(s.reason == null ? '' : s.reason).slice(0, 160),
    }
  } catch (_) {
    return null
  }
}

/**
 * 给一条随记推荐最可能相关的 active 事件（排除全空壳与 closed/paused，最多 32 个最近活跃事件）。
 * 永不抛错；返回 { method, source, suggestions }，其中 source 保持 vector/bigram/none 的旧值，method 区分超时与异常回落。
 * method 取值：vector / bigram / vector-timeout-fallback-bigram / vector-error-fallback-bigram；
 * 无任何候选时 method/source 为上述方法名或 'none'（保留候选来源语义，suggestions 为空数组）。
 */
export async function suggestInboxTargetEventsPre(input = {}) {
  try {
    const inp = input && typeof input === 'object' ? input : {}
    const noteText = String(inp.noteText == null ? '' : inp.noteText).trim()
    const limit = limitOf(inp)
    const excludeIds = new Set(Array.isArray(inp.excludeEventIds) ? inp.excludeEventIds.map((x) => String(x)) : [])
    const storeObj = inp.store
    const store = storeObj && Array.isArray(storeObj.events) ? storeObj.events : []
    if (!noteText || !store.length) return { method: 'none', source: 'none', suggestions: [] }

    const pool = []
    for (const ev of store) {
      try {
        if (!ev || typeof ev !== 'object' || !ev.id) continue
        if (ev.status !== 'active') continue
        if (excludeIds.has(String(ev.id))) continue
        if (isShellEventPre(ev)) continue
        pool.push(ev)
      } catch (_) {}
    }
    pool.sort((a, b) => {
      try { return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) } catch (_) { return 0 }
    })
    const candidates = pool.slice(0, MAX_POOL_SIZE)
    if (!candidates.length) return { method: 'none', source: 'none', suggestions: [] }

    const textOfEv = (ev) => {
      try {
        const cps = Array.isArray(ev.checkpoints) ? ev.checkpoints.slice(-3) : []
        const cpText = cps.map((c) => {
          try { return String((c && c.text) || '') } catch (_) { return '' }
        }).join(' ')
        return (String(ev.name || '') + ' ' + String(ev.summary || '') + ' ' + cpText).slice(0, 480)
      } catch (_) {
        return ''
      }
    }

    const bigramSuggest = (method) => {
      try {
        const nv = bigramsOf(noteText)
        const scored = []
        for (const ev of candidates) {
          const s = bigramScore(nv, textOfEv(ev))
          if (s > 0.06) {
            scored.push({
              eventId: String(ev.id),
              name: String(ev.name || '').slice(0, 40),
              score: Number(s.toFixed(3)),
              reason: 'bigram 关键词重合度 ' + s.toFixed(2) + '（本地词袋相似度建议）',
            })
          }
        }
        scored.sort((a, b) => b.score - a.score)
        return { method, source: 'bigram', suggestions: scored.slice(0, limit).map(normalizeSuggestion).filter(Boolean) }
      } catch (_) {
        return { method, source: 'bigram', suggestions: [] }
      }
    }

    const sem = inp.semanticEngine
    let semReady = false
    try {
      if (sem && typeof sem.embedQuery === 'function' && typeof sem.embedPassages === 'function') {
        const st = typeof sem.status === 'function' ? (sem.status() || {}) : { ready: true }
        semReady = !!(st && st.ready && !st.disposed && !st.degraded)
      }
    } catch (_) {
      semReady = false
    }

    if (semReady) {
      const cache = inp.vectorCache
      const timeoutMs = timeoutMsOf(inp)
      const outcome = await runWithBudgetPre(async () => {
        const keys = candidates.map(cacheKeyOf)
        const evVecs = new Array(candidates.length).fill(null)
        const missIdx = []
        for (let i = 0; i < candidates.length; i++) {
          const cached = safeCacheGet(cache, keys[i])
          if (isVectorLike(cached)) evVecs[i] = cached
          else missIdx.push(i)
        }
        if (missIdx.length) {
          // 当前池最多 32，仅对缺失向量一次性 embedPassages，避免大并发
          const missTexts = missIdx.map((i) => textOfEv(candidates[i]))
          const got = await sem.embedPassages(missTexts)
          if (!Array.isArray(got) || got.length !== missIdx.length) {
            throw new Error('embedPassages 返回长度不符')
          }
          for (let j = 0; j < missIdx.length; j++) {
            const vec = got[j]
            if (isVectorLike(vec)) {
              evVecs[missIdx[j]] = vec
              safeCacheSet(cache, keys[missIdx[j]], vec)
            }
          }
        }
        const qv = await sem.embedQuery(noteText.slice(0, 800))
        if (!isVectorLike(qv)) throw new Error('embedQuery 返回空向量')
        const scored = []
        for (let i = 0; i < candidates.length; i++) {
          const v = evVecs[i]
          if (!isVectorLike(v) || v.length !== qv.length) continue
          const s = cosineOf(qv, v)
          if (s > 0.2) {
            scored.push({
              eventId: String(candidates[i].id),
              name: String(candidates[i].name || '').slice(0, 40),
              score: Number(s.toFixed(3)),
              reason: '向量余弦相似度 ' + s.toFixed(3) + '（仅相似度建议，需人工核对）',
            })
          }
        }
        scored.sort((a, b) => b.score - a.score)
        return scored.slice(0, limit)
      }, timeoutMs)

      if (outcome.status === 'ok') {
        const list = Array.isArray(outcome.value) ? outcome.value.map(normalizeSuggestion).filter(Boolean) : []
        return { method: 'vector', source: 'vector', suggestions: list }
      }
      if (outcome.status === 'timeout') return bigramSuggest('vector-timeout-fallback-bigram')
      return bigramSuggest('vector-error-fallback-bigram')
    }

    return bigramSuggest('bigram')
  } catch (_) {
    return { method: 'none', source: 'none', suggestions: [] }
  }
}

function formatEventLabel(s) {
  try {
    const id = String(s.eventId || '').trim()
    return '#' + id + '「' + String(s.name || '').slice(0, 30) + '」'
  } catch (_) {
    return '#未知事件'
  }
}

/**
 * 生成附在 Inbox 回执后的「核对并认领」引导文案（只写操作指引，不自动改归属）。
 * 空 recId / null / {ok:false} 返回 ''；空建议返回不含候选的简短找回提示；有候选时返回 <=500 字中文回执。
 */
export function formatInboxSuggestionReceiptPre(recId, suggestResult) {
  try {
    if (typeof recId !== 'string' && typeof recId !== 'number') return ''
    const rid = String(recId).trim()
    if (!rid) return ''
    if (!suggestResult || typeof suggestResult !== 'object') return ''
    if (suggestResult.ok === false) return ''
    const rawList = Array.isArray(suggestResult.suggestions) ? suggestResult.suggestions : []
    const sg = rawList.map(normalizeSuggestion).filter(Boolean).slice(0, 5)
    if (!sg.length) {
      const emptyLines = [
        '【Inbox 归属核对】本条随记已暂存 Inbox（recId=' + rid + '），暂未找到足够相似的现有 active 任务候选。',
        '请先调用 memory_recall(scope="inbox", query="") 找回该随记核对；确认目标事件后用 memory_event(action="append", eventId="<目标eventId>", inboxRecordId="' + rid + '") 认领，确属独立新任务才先 memory_event(action="create", name=...) 再认领。切勿重复调用 memory_log 造成重复记录。',
      ]
      return '\n' + emptyLines.join('\n').slice(0, 498)
    }

    const method = String(suggestResult.method || suggestResult.source || '')
    const srcLabel = method.indexOf('vector') === 0 && method.indexOf('fallback') === -1 ? '本地语义向量' : '关键词相关度'
    const topId = sg[0].eventId
    const labelFn = (s, maxName) => '#' + String(s.eventId || '').trim() + '「' + String(s.name || '').slice(0, maxName) + '」'
    const buildLines = (shown, maxName) => [
      '【Inbox 归属核对】随记已暂存 Inbox（recId=' + rid + '），未自动写入事件：',
      '候选（' + srcLabel + '）：' + shown.map((s) => labelFn(s, maxName)).join('；') + '。',
      '注意：以上只是相似度建议，需核对随记内容确认，不是自动归属判定。',
      '· 正向（建议正确）：调用 memory_event(action="append", eventId="' + topId + '", inboxRecordId="' + rid + '") 精确认领；失败请对同一 eventId 重试。',
      '· 负向（建议不对）：换正确 eventId 调 memory_event(action="append", eventId="正确eventId", inboxRecordId="' + rid + '")；仅确属独立任务才先 memory_event(action="create", name=...) 再认领。',
      '· 找回提示：可随时调 memory_recall(scope="inbox", query="") 找回 Inbox 待认领记录。',
      '· 切勿重复调用 memory_log 造成重复记录。',
    ]
    for (const spec of [[3, 30], [2, 30], [1, 30], [2, 18], [1, 22], [1, 16], [1, 12]]) {
      const text = '\n' + buildLines(sg.slice(0, spec[0]), spec[1]).join('\n')
      if (text.length <= 500) return text
    }
    // 极端长 recId/eventId 兜底：只保留完整行，绝不把任何一行从中间切成半截（如半截 query=）
    const compact = buildLines([sg[0]], 6)
    const picked = []
    let acc = 1
    for (const line of compact) { if (acc + line.length + 1 > 500) break; picked.push(line); acc += line.length + 1 }
    return '\n' + picked.join('\n')
  } catch (_) {
    return ''
  }
}

export default { suggestInboxTargetEventsPre, formatInboxSuggestionReceiptPre }
