/**
 * recall-rank-v2 —— 词法打分、competition rank、跨臂 RRF 与事件簇融合(纯函数)。
 *
 * 纪律(A3 实测结论):
 * - 跨检索臂(词法 / C2 384d / C3 1024d)在统一 itemId 空间做 RRF 排名融合, 不设全局 cosine 硬阈值。
 * - 同一事件簇内聚合用 max(overviewBase, bestCheckpointBase) 加有上限的第二检查点小加分,
 *   绝不把低排名概览与最优检查点做池内 RRF 硬融合(避免 A3 方案 3b 把 detail R@5 拖垮)。
 * - learnedFactorOf 只乘在已出现在至少一个检索臂且 base>0 的条目/事件簇上, 绝不把臂外条目抬进榜。
 */

function countOccurrences(haystack, needle) {
  if (!needle || !haystack) return 0
  let count = 0
  let pos = 0
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos)
    if (idx < 0) break
    count++
    pos = idx + needle.length
  }
  return count
}

/**
 * 词法打分: 完整词项正文出现 +4*min(3,次数)、标题额外 +3、全部词项命中额外 +10;
 * 对无空格超 8 字中文长句额外抽取长度 4 步长 2 的至多 12 个滑窗片段, 按命中率给 +8*命中率(上限 8)。
 * 完全未命中任何词项/子片段时返回 0。
 */
export function lexicalScoreOf(item, query, terms = []) {
  if (!item || typeof item !== 'object') return 0
  const bodyText = String(item.lexicalText || item.embedText || '').toLowerCase()
  const titleText = String(item.displayTitle || '').toLowerCase()
  if (!bodyText && !titleText) return 0

  const fullTerms = []
  const fullSeen = new Set()
  const pushFull = (t) => {
    const v = String(t || '').trim().toLowerCase()
    if (v.length >= 2 && !fullSeen.has(v)) {
      fullSeen.add(v)
      fullTerms.push(v)
    }
  }

  if (Array.isArray(terms) && terms.length > 0) {
    for (const t of terms) pushFull(t)
  } else {
    const q = String(query || '').toLowerCase()
    for (const part of q.split(/[\s,，、;；。:：?!！？]+/)) pushFull(part)
  }

  const fragments = []
  const fragSeen = new Set()
  if (!(Array.isArray(terms) && terms.length > 0)) {
    for (const t of fullTerms) {
      const fragLen = t.length > 8 ? 4 : (t.length >= 4 ? (t.length >= 6 ? 3 : 2) : 0)
      const fragStep = t.length > 8 ? 2 : 1
      if (fragLen >= 2 && /[\u4e00-\u9fff]/.test(t)) {
        for (let i = 0; i + fragLen <= t.length && fragments.length < 16; i += fragStep) {
          const frag = t.slice(i, i + fragLen)
          if (!fullSeen.has(frag) && !fragSeen.has(frag)) {
            fragSeen.add(frag)
            fragments.push(frag)
          }
        }
      }    }
  }

  let score = 0
  let anyHit = false
  let hitFullCount = 0
  for (const term of fullTerms) {
    const bodyCount = countOccurrences(bodyText, term)
    const titleHit = titleText.includes(term)
    if (bodyCount > 0) score += 4 * Math.min(3, bodyCount)
    if (titleHit) score += 3
    if (bodyCount > 0 || titleHit) {
      anyHit = true
      hitFullCount++
    }
  }
  if (fullTerms.length > 0 && hitFullCount === fullTerms.length) score += 10

  let fragHits = 0
  for (const frag of fragments) {
    if (bodyText.includes(frag) || titleText.includes(frag)) fragHits++
  }
  if (fragHits > 0) {
    anyHit = true
    score += 8 * (fragHits / fragments.length)
  }

  return anyHit && score > 0 ? score : 0
}

/** 标准 competition rank: 同分(浮点差 < 1e-12)共享同一名次, 如 1, 2, 2, 4; 结果与输入顺序无关。 */
export function competitionRanks(scoreEntries) {
  const list = Array.isArray(scoreEntries) ? scoreEntries.slice() : []
  list.sort((a, b) => {
    const sa = Number(a && a.score)
    const sb = Number(b && b.score)
    const diff = sb - sa
    if (Number.isFinite(diff) && Math.abs(diff) >= 1e-12) return diff > 0 ? 1 : -1
    const ia = String(a && a.id)
    const ib = String(b && b.id)
    return ia < ib ? -1 : ia > ib ? 1 : 0
  })
  const out = new Map()
  let currentRank = 1
  for (let i = 0; i < list.length; i++) {
    if (i > 0) {
      const prevScore = Number(list[i - 1].score)
      const curScore = Number(list[i].score)
      if (!(Number.isFinite(prevScore) && Number.isFinite(curScore) && Math.abs(curScore - prevScore) < 1e-12)) {
        currentRank = i + 1
      }
    }
    out.set(list[i].id, currentRank)
  }
  return out
}

function toScoreMap(input) {
  if (input instanceof Map || (input && typeof input.get === 'function' && typeof input.entries === 'function' && typeof input.set === 'function')) return input
  if (input && typeof input === 'object') return new Map(Object.entries(input))
  return new Map()
}

function numericScoreOf(raw) {
  if (raw && typeof raw === 'object') {
    const n = Number(raw.score)
    return Number.isFinite(n) ? n : null
  }
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

function buildRankMap(map) {
  const entries = []
  for (const [id, score] of map.entries()) {
    const n = numericScoreOf(score)
    if (n !== null) entries.push({ id, score: n })
  }
  return competitionRanks(entries)
}

function lookupItem(itemsById, id) {
  if (itemsById instanceof Map || (itemsById && typeof itemsById.get === 'function' && typeof itemsById.has === 'function')) return itemsById.get(id)
  if (itemsById && typeof itemsById === 'object' && Object.prototype.hasOwnProperty.call(itemsById, id)) {
    return itemsById[id]
  }
  return undefined
}

function statusLabelOf(item) {
  if (!item || typeof item !== 'object') return null
  if (item.statusLabel !== undefined && item.statusLabel !== null && item.statusLabel !== '') return item.statusLabel
  if (item.status === 'superseded') return '已取代（历史版本）'
  if (typeof item.status === 'string' && item.status) return item.status
  return item.statusLabel ?? null
}

function eventIdOf(item, groupKey) {
  if (item && item.eventId !== undefined && item.eventId !== null && item.eventId !== '') return item.eventId
  const g = String(groupKey || '')
  return g.startsWith('evt:') ? g.slice(4) : g
}

function safeFactor(learnedFactorOf, id, item) {
  if (typeof learnedFactorOf !== 'function') return 1
  try {
    const f = Number(learnedFactorOf(id, item))
    return Number.isFinite(f) && f > 0 ? f : 1
  } catch {
    return 1
  }
}

/**
 * 跨臂 RRF + 事件簇 max 聚合。
 * 三个分数臂接受 Map 或普通对象; 只要 key 出现在某臂 Map 中即参与该臂 competition rank 排名。
 */
export function fuseRecallResults({
  lexicalScores,
  c2Scores,
  c3Scores,
  itemsById,
  weights,
  rrfK = 60,
  limit = 10,
  learnedFactorOf = null,
  allowedIds = null,
} = {}) {
  const lexMap = toScoreMap(lexicalScores)
  const c2Map = toScoreMap(c2Scores)
  const c3Map = toScoreMap(c3Scores)

  const rankLex = buildRankMap(lexMap)
  const rankC2 = buildRankMap(c2Map)
  const rankC3 = buildRankMap(c3Map)

  const wLex = weights && Number.isFinite(weights.wLex) ? weights.wLex : 1.0
  const wC2 = weights && Number.isFinite(weights.wC2) ? weights.wC2 : 1.15
  const wC3 = weights && Number.isFinite(weights.wC3) ? weights.wC3 : 1.35
  const k = Number.isFinite(rrfK) ? rrfK : 60

  const baseRRF = (id) => {
    let s = 0
    const rl = rankLex.get(id)
    const r2 = rankC2.get(id)
    const r3 = rankC3.get(id)
    if (rl !== undefined) s += wLex / (k + rl)
    if (r2 !== undefined) s += wC2 / (k + r2)
    if (r3 !== undefined) s += wC3 / (k + r3)
    return s
  }

  const allowSet = allowedIds instanceof Set ? allowedIds : null
  const candidateIds = new Set([...rankLex.keys(), ...rankC2.keys(), ...rankC3.keys()])
  const candidates = []
  for (const id of candidateIds) {
    const rawItem = lookupItem(itemsById, id)
    // Never emit dummy items from stale pool vectors that are absent from the current catalog.
    if (!rawItem || typeof rawItem !== 'object') continue
    if (allowSet && !allowSet.has(id)) continue
    const item = rawItem
    const itemId = item.itemId !== undefined && item.itemId !== null ? item.itemId : id
    const base = baseRRF(id)
    const lexRank = rankLex.has(id) ? rankLex.get(id) : null
    const c2Rank = rankC2.has(id) ? rankC2.get(id) : null
    const c3Rank = rankC3.has(id) ? rankC3.get(id) : null
    const matchedVia = []
    if (lexRank !== null) matchedVia.push('lexical')
    if (c2Rank !== null) matchedVia.push('c2')
    if (c3Rank !== null) matchedVia.push('c3')
    const groupKey = (item.kind === 'event-overview' || item.kind === 'event-checkpoint')
      ? (item.kind === 'event-overview' ? item.itemId : (item.parentId || item.itemId))
      : null
    candidates.push({ key: id, itemId, item, base, arms: { lexRank, c2Rank, c3Rank }, matchedVia, groupKey })
  }

  const nonEvents = []
  const clusters = new Map()
  for (const c of candidates) {
    if (c.groupKey === null || c.groupKey === undefined) {
      nonEvents.push(c)
    } else {
      let cl = clusters.get(c.groupKey)
      if (!cl) {
        cl = { groupKey: c.groupKey, members: [], overview: null, checkpoints: [] }
        clusters.set(c.groupKey, cl)
      }
      cl.members.push(c)
      if (c.item.kind === 'event-overview') {
        if (!cl.overview) cl.overview = c
      } else if (c.item.kind === 'event-checkpoint') {
        cl.checkpoints.push(c)
      }
    }
  }

  const fused = []
  for (const c of nonEvents) {
    if (!(c.base > 0)) continue
    const factor = safeFactor(learnedFactorOf, c.itemId, c.item)
    fused.push({
      id: c.itemId,
      kind: c.item.kind,
      layerGroup: c.item.layerGroup,
      sourceId: c.item.sourceId,
      item: c.item,
      score: c.base * factor,
      arms: c.arms,
      matchedVia: c.matchedVia,
      status: c.item.status,
      statusLabel: statusLabelOf(c.item),
      bestCheckpoint: null,
      otherCheckpointCount: 0,
      retainSelectors: [],
    })
  }

  for (const cl of clusters.values()) {
    const overviewCand = cl.overview
    const overviewBase = overviewCand ? overviewCand.base : 0
    const sortedCks = cl.checkpoints.slice().sort((a, b) => (b.base - a.base) || (String(a.itemId) < String(b.itemId) ? -1 : String(a.itemId) > String(b.itemId) ? 1 : 0))
    const ckBases = sortedCks.filter((c) => c.base > 0).map((c) => c.base)
    const bestCkBase = ckBases[0] || 0
    const secondCkBase = ckBases[1] || 0
    const secondCkWeight = weights && Number.isFinite(weights.secondCheckpointWeight) ? weights.secondCheckpointWeight : 0
    const eventScore = Math.max(overviewBase, bestCkBase) + (secondCkWeight > 0 ? Math.min(secondCkWeight * bestCkBase, secondCkWeight * secondCkBase) : 0)
    if (!(eventScore > 0)) continue

    let bestCkCand = sortedCks.length && sortedCks[0].base > 0 ? sortedCks[0] : null
    let bestCkFromBase = Boolean(bestCkCand)
    if (!bestCkCand) {
      let bestLex = 0
      for (const ck of cl.checkpoints) {
        const lv = numericScoreOf(lexMap.get(ck.key)) ?? 0
        if (Number.isFinite(lv) && lv > bestLex) {
          bestLex = lv
          bestCkCand = ck
        }
      }
      if (!bestCkCand) {
        for (const [ik, raw] of (itemsById instanceof Map ? itemsById.entries() : Object.entries(itemsById || {}))) {
          if (!raw || raw.kind !== 'event-checkpoint') continue
          const ckGroup = raw.parentId || raw.itemId || ik
          if (ckGroup !== cl.groupKey) continue
          const lv = numericScoreOf(lexMap.get(raw.itemId ?? ik)) ?? 0
          if (Number.isFinite(lv) && lv > 0 && lv > bestLex) {
            bestLex = lv
            bestCkCand = { item: raw, itemId: raw.itemId ?? ik, key: raw.itemId ?? ik, base: baseRRF(raw.itemId ?? ik) }
            bestCkFromBase = false
          }
        }
      }
    }

    const overviewInMap = lookupItem(itemsById, cl.groupKey)
    const overviewItem = (overviewInMap && overviewInMap.kind === 'event-overview' ? overviewInMap : null)
      || (overviewCand ? overviewCand.item : null)
      || lookupItem(itemsById, overviewCand ? overviewCand.itemId : '')
      || null
    const overviewMissing = !overviewInMap && !(overviewCand && overviewCand.item && overviewCand.item.kind === 'event-overview')
    const repMember = overviewCand || bestCkCand || cl.members.slice().sort((a, b) => b.base - a.base)[0]
    const itemForHit = overviewItem || (repMember ? repMember.item : { itemId: cl.groupKey })

    let factor = 1
    if (typeof learnedFactorOf === 'function') {
      if (overviewItem && overviewItem.itemId !== undefined) factor = safeFactor(learnedFactorOf, overviewItem.itemId, overviewItem)
      else if (bestCkCand) factor = safeFactor(learnedFactorOf, bestCkCand.itemId, bestCkCand.item)
    }

    const arms = {
      lexRank: null,
      c2Rank: null,
      c3Rank: null,
    }
    const viaSet = new Set()
    for (const m of cl.members) {
      for (const key of ['lexRank', 'c2Rank', 'c3Rank']) {
        const v = m.arms[key]
        if (v !== null && (arms[key] === null || v < arms[key])) arms[key] = v
      }
      for (const via of m.matchedVia) viaSet.add(via)
    }
    const matchedVia = ['lexical', 'c2', 'c3'].filter((v) => viaSet.has(v))

    let bestCheckpoint = null
    if (bestCkCand) {
      const ci = bestCkCand.item || {}
      bestCheckpoint = {
        itemId: bestCkCand.itemId,
        checkpointIndex: ci.checkpointIndex,
        idemKey: ci.idemKey,
        eventId: eventIdOf(ci, cl.groupKey),
        displayText: ci.displayText !== undefined ? ci.displayText : (ci.displayTitle ?? ''),
        detailText: ci.detailText !== undefined ? ci.detailText : (ci.text ?? ''),
        score: bestCkFromBase ? bestCkCand.base : (ckBases[0] || bestCkCand.base || 0),
      }
    }
    const positiveCkCount = ckBases.length
    const otherCheckpointCount = bestCkFromBase ? Math.max(0, positiveCkCount - 1) : positiveCkCount

    const selectorPool = sortedCks.filter((c) => c.base > 0)
    for (const c of sortedCks) {
      if (selectorPool.length >= 2) break
      if (!selectorPool.includes(c)) selectorPool.push(c)
    }
    const retainSelectors = selectorPool.slice(0, 2).map((c) => {
      const ci = c.item || {}
      return {
        eventId: eventIdOf(ci, cl.groupKey),
        checkpointIndex: ci.checkpointIndex,
        idemKey: ci.idemKey,
      }
    })

    fused.push({
      id: cl.groupKey,
      kind: 'event-cluster',
      layerGroup: '事件与检查点',
      sourceId: itemForHit.sourceId,
      item: itemForHit,
      score: eventScore * factor,
      arms,
      matchedVia,
      status: itemForHit.status,
      statusLabel: statusLabelOf(itemForHit),
      bestCheckpoint,
      otherCheckpointCount,
      retainSelectors,
      ...(overviewMissing ? { overviewMissing: true } : {}),
    })
  }

  fused.sort((a, b) => {
    const diff = b.score - a.score
    if (Math.abs(diff) >= 1e-12) return diff > 0 ? 1 : -1
    const ia = String(a.id)
    const ib = String(b.id)
    return ia < ib ? -1 : ia > ib ? 1 : 0
  })

  const lim = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 10
  return {
    hits: fused.slice(0, lim),
    stats: {
      candidates: candidateIds.size,
      armsUsed: { lexical: rankLex.size > 0, c2: rankC2.size > 0, c3: rankC3.size > 0 },
    },
  }
}