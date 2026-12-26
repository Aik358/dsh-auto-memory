import { planCardsPre, planRevisionPre } from './plan-store.js'
import { applyAnchorsPre } from './wb-sidecar.js'

export const DERIVED_PLAN_TOTAL_CHAR_MAX = 30000
export const DERIVED_PLAN_RECENT_TITLE = '近期进展（按时间倒序）'
const FIXED_TITLES = new Set(['当前状态', DERIVED_PLAN_RECENT_TITLE, '关键约束', '待办'])
const EVENT_ID_RE = /^evt_[0-9a-f]{8}$/
const MEM_ID_RE = /^mem_[0-9a-f]{32}$/
const LINE_RE = /[^\n]*(?:\n|$)/g
const MEMORY_LINE_RE = /^<!--\s*memory:mem_[a-f0-9]{32}\s*-->[ \t]*(?:\r?\n|$)/

const failure = (error, extra = {}) => ({ ok: false, error, reason: error, archivedIds: [], ...extra })
const headingName = (card) => String(card.title || '').replace(/^#{2,4}\s+/, '').trim()
const headingLevel = (card) => (String(card.title || '').match(/^#{2,4}/) || ['##'])[0].length
const firstLine = (text) => String(text || '').match(/^[^\n]*(?:\n|$)/)?.[0] || ''
const eolOf = (text) => String(text || '').includes('\r\n') ? '\r\n' : '\n'
function marker(kind, close = false) {
  if (kind === 'user') return close ? /<!--\s*\/user\s*-->/ : /<!--\s*user\s*-->/
  return close ? /<!--\s*\/model\s*-->/ : /<!--\s*model\s*-->/
}
function regionsOf(text, kind) {
  const source = String(text || '')
  const output = []
  let start = -1
  let fence = false
  for (const match of source.matchAll(LINE_RE)) {
    const line = match[0]
    if (!line) continue
    if (/^\s*\`\`\`/.test(line)) fence = !fence
    if (fence) continue
    if (start < 0 && marker(kind).test(line)) start = match.index
    if (start >= 0 && marker(kind, true).test(line)) {
      const end = match.index + line.length
      output.push({ start, end, text: source.slice(start, end) })
      start = -1
    }
  }
  return output
}
function validateRegions(text) {
  for (const kind of ['user', 'model']) {
    let depth = 0
    let fence = false
    for (const match of String(text || '').matchAll(LINE_RE)) {
      const line = match[0]
      if (!line) continue
      if (/^\s*\`\`\`/.test(line)) fence = !fence
      if (fence) continue
      if (marker(kind).test(line)) {
        if (depth) return failure('derived-' + kind + '-nested')
        depth++
      }
      if (marker(kind, true).test(line)) {
        if (!depth) return failure('derived-' + kind + '-unclosed')
        depth--
      }
    }
    if (depth) return failure('derived-' + kind + '-unclosed')
  }
  return null
}
function modelBinding(card) {
  const regions = regionsOf(card.text, 'model')
  if (!regions.length) return null
  if (regions.length !== 1) return { error: 'derived-binding-duplicate' }
  const eventId = regions[0].text.match(/\beventId\s*[:=]\s*(evt_[0-9a-f]{8})\b/)?.[1] || ''
  const memId = regions[0].text.match(/\bmemId\s*[:=]\s*(mem_[0-9a-f]{32})\b/)?.[1] || ''
  if (!EVENT_ID_RE.test(eventId) || !MEM_ID_RE.test(memId)) return { error: 'derived-binding-missing' }
  if (card.id !== memId) return { error: 'derived-binding-mismatch' }
  return { eventId, memId }
}
function hasUser(card) { return regionsOf(card.text, 'user').length > 0 }
function userBytes(card) { return regionsOf(card.text, 'user').map((region) => region.text).join('') }
function withoutMetadata(card) {
  const first = firstLine(card.text)
  let body = card.text.slice(first.length).replace(MEMORY_LINE_RE, '')
  for (const region of [...regionsOf(body, 'model'), ...regionsOf(body, 'user')].sort((a, b) => b.start - a.start)) {
    body = body.slice(0, region.start) + body.slice(region.end)
  }
  return first + body
}
function truncated(text) {
  return text.length > DERIVED_PLAN_TOTAL_CHAR_MAX || (text.length >= DERIVED_PLAN_TOTAL_CHAR_MAX && text.endsWith('…'))
}
function parseDocument(text) {
  const invalid = validateRegions(text)
  if (invalid) return invalid
  const cards = planCardsPre(text).map((card, index) => ({ ...card, index, level: headingLevel(card), name: headingName(card), parent: null }))
  const anchors = new Map()
  const events = new Map()
  const fixed = new Map()
  const stack = []
  for (const card of cards) {
    while (stack.length && stack[stack.length - 1].level >= card.level) stack.pop()
    card.parent = stack.at(-1) || null
    stack.push(card)
    if (card.id) {
      if (anchors.has(card.id)) return failure('derived-anchor-duplicate', { memId: card.id })
      anchors.set(card.id, card)
    }
    const binding = modelBinding(card)
    if (binding?.error) return failure(binding.error, { memId: card.id || null })
    card.model = binding
    if (binding) {
      if (events.has(binding.eventId)) return failure('derived-binding-duplicate', { eventId: binding.eventId })
      events.set(binding.eventId, card)
    }
    if (card.level === 2 && FIXED_TITLES.has(card.name)) {
      if (fixed.has(card.name)) return failure('derived-section-duplicate', { title: card.name })
      fixed.set(card.name, card)
    }
  }
  const preamble = cards.length ? text.slice(0, cards[0].start) : text
  if (regionsOf(preamble, 'model').length) return failure('derived-binding-missing')
  return { ok: true, text, cards, anchors, events, fixed, preamble }
}
function blockEnd(doc, card) {
  return doc.cards.find((candidate) => candidate.start > card.start && candidate.level <= card.level)?.start ?? doc.text.length
}
function blockText(doc, card) { return doc.text.slice(card.start, blockEnd(doc, card)) }
function childrenOf(doc, card) { return doc.cards.filter((candidate) => candidate.parent === card) }
function directEnd(doc, card) {
  return doc.cards.find((candidate) => candidate.start > card.start)?.start ?? doc.text.length
}
function directText(doc, card) { return doc.text.slice(card.start, directEnd(doc, card)) }
// ── Model-body budget fitting ────────────────────────────────────────────────
// Only derived body lines are ever compressed. Headings, <!-- memory:... --> anchors,
// <!-- model --> bindings and <!-- user --> regions are never shortened or removed.
const CUT_MARK = '…'

function cutCodePointsPre(value, maxChars) {
  const s = String(value == null ? '' : value)
  const n = Math.max(0, Math.floor(Number(maxChars) || 0))
  if (s.length <= n) return s
  if (n === 0) return ''
  if (n === 1) return CUT_MARK
  let end = n - 1
  const code = s.charCodeAt(end)
  if (code >= 0xdc00 && code <= 0xdfff) end -= 1
  return s.slice(0, Math.max(0, end)) + CUT_MARK
}

function linePrefixLength(line) {
  const m = /^\s*- [^：\n]{1,12}：/.exec(line)
  return m ? m[0].length : 0
}

function linePriority(line, pos) {
  if (/^\|[\s:|-]+\|$/.test(line.trim())) return -2 // table separator
  if (line.trimStart().startsWith('|') && pos <= 1) return -1 // table header rows
  if (line.startsWith('- 目标')) return 0
  if (line.startsWith('- 做了什么')) return 1
  if (line.startsWith('- 下一步')) return 2
  if (line.startsWith('- 卡点')) return 3
  return line.trimStart().startsWith('|') ? 4 : 5
}

function fitSingleLinePre(line, maxChars) {
  if (maxChars <= 0) return ''
  if (line.length <= maxChars) return line
  const trimmed = line.trim()
  if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
    const cells = trimmed.split('|').slice(1, -1).map((c) => c.trim())
    const overhead = 3 * cells.length + 1 // "| " + cells.join(" | ") + " |"
    if (cells.length && maxChars > overhead + cells.length) {
      let remaining = maxChars - overhead
      const alloc = cells.map((c) => Math.min(c.length, Math.min(c.length, 4)))
      remaining -= alloc.reduce((n, x) => n + x, 0)
      const weights = cells.map((_, i) => (i === 0 ? 3 : i === 1 && cells.length > 2 ? 1 : 1.5))
      let guard = 0
      while (remaining > 0 && guard++ < 64) {
        const open = cells.map((c, i) => ({ c, i })).filter((x) => alloc[x.i] < x.c.length)
        if (!open.length) break
        const wSum = open.reduce((n, x) => n + weights[x.i], 0)
        let gave = 0
        for (const x of open) {
          const add = Math.min(x.c.length - alloc[x.i], Math.max(1, Math.floor((remaining * weights[x.i]) / wSum)))
          alloc[x.i] += add
          gave += add
        }
        remaining -= gave
        if (!gave) break
      }
      const out = '| ' + cells.map((c, i) => cutCodePointsPre(c, alloc[i])).join(' | ') + ' |'
      if (out.length <= maxChars) return out
    }
  }
  return cutCodePointsPre(line, maxChars)
}

function compressBodyTextPre(bodyText, budgetChars, eol) {
  const src = String(bodyText == null ? '' : bodyText)
  if (budgetChars === Infinity || src.length <= budgetChars) return src
  const max = Math.max(0, Math.floor(Number(budgetChars) || 0))
  if (max === 0) return ''
  const nl = String(eol || '\n')
  const lines = src.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0)
  if (!lines.length) return ''
  const items = lines.map((line, idx) => ({ line, idx, pr: linePriority(line, idx), des: line.length, alloc: 0 }))
  const ranked = items.slice().sort((a, b) => (a.pr - b.pr) || (a.idx - b.idx))
  // Choose how many lines fit with at least their label prefix (+1 char where possible).
  const availTotal = max - nl.length // reserve trailing newline
  let chosen = []
  let used = 0
  for (const item of ranked) {
    const minNeed = Math.min(item.des, linePrefixLength(item.line) + 1)
    const sep = chosen.length ? nl.length : 0
    if (used + sep + minNeed <= availTotal) {
      chosen.push(item)
      used += sep + minNeed
      item.alloc = minNeed
    }
  }
  if (!chosen.length) {
    // Budget smaller than even one minimal line: emit one shortest line cut to fit.
    const shortest = ranked.slice().sort((a, b) => (a.des - b.des) || (a.pr - b.pr))[0]
    const cap = Math.max(1, availTotal)
    const out = fitSingleLinePre(shortest.line, cap)
    const res = out ? out + nl : nl
    return res.length <= max ? res : ''
  }
  // Water-fill remaining budget equally among chosen lines up to their natural length.
  let remaining = availTotal - chosen.reduce((n, it) => n + it.alloc, 0) - (chosen.length - 1) * nl.length
  let guard = 0
  while (remaining > 0 && guard++ < 128) {
    const open = chosen.filter((it) => it.alloc < it.des)
    if (!open.length) break
    const share = Math.max(1, Math.floor(remaining / open.length))
    let gave = 0
    for (const it of open) {
      if (gave >= remaining) break
      const add = Math.min(it.des - it.alloc, share, remaining - gave)
      it.alloc += add
      gave += add
    }
    remaining -= gave
    if (!gave) break
  }
  chosen.sort((a, b) => a.idx - b.idx)
  const rendered = chosen.map((it) => fitSingleLinePre(it.line, it.alloc)).filter((s) => s.length > 0)
  let out = rendered.length ? rendered.join(nl) + nl : ''
  if (out.length > max) {
    const trimmed = cutCodePointsPre(rendered.join(nl), Math.max(0, max - nl.length)).replace(/[\uD800-\uDBFF]$/, '')
    out = trimmed ? trimmed + nl : ''
  }
  return out
}

/**
 * Pure, code-point-safe compressor for a generated model card's derived body.
 * Compresses ONLY the derived bullet/table body. Heading, <!-- memory:... --> anchor,
 * <!-- model -->eventId/memId binding block and <!-- user --> regions are kept byte-for-byte.
 * @param {string} cardOrBodyText full generated card text, or just its derived body text
 * @param {number} budgetChars max characters allowed for the derived body portion
 * @param {string} [eol] newline sequence to use for re-joined body lines
 */
export function fitModelCardBodyPre(cardOrBodyText, budgetChars, eol) {
  const src = String(cardOrBodyText == null ? '' : cardOrBodyText)
  const nl = eol || eolOf(src)
  if (budgetChars === Infinity || budgetChars == null) return src
  const userRegs = regionsOf(src, 'user')
  const modelRegs = regionsOf(src, 'model')
  if (modelRegs.length === 1) {
    const mStart = modelRegs[0].start
    const beforeModel = src.slice(0, mStart)
    const first = firstLine(beforeModel)
    let bodyStart = first.length
    const restBefore = beforeModel.slice(bodyStart)
    const anchorMatch = restBefore.match(/^<!--\s*memory:mem_[a-f0-9]{32}\s*-->[ \t]*(?:\r?\n|$)/)
    if (anchorMatch) bodyStart += anchorMatch[0].length
    // Preserve any user regions sitting inside the pre-model region verbatim by not touching them:
    // normally pre-model region is only body lines (user regions live after <!-- /model -->).
    const bodyPart = src.slice(bodyStart, mStart)
    const fitted = userRegs.some((r) => r.start >= bodyStart && r.end <= mStart)
      ? bodyPart // defensive: never compress if a user block sits inside this span
      : compressBodyTextPre(bodyPart, budgetChars, nl)
    return src.slice(0, bodyStart) + fitted + src.slice(mStart)
  }
  if (userRegs.length) {
    // Multiple spans separated by user blocks: compress each non-user body chunk independently.
    let out = ''
    let cursor = 0
    let remainingBudget = Math.max(0, Math.floor(Number(budgetChars) || 0))
    for (const r of userRegs.sort((a, b) => a.start - b.start)) {
      const chunk = src.slice(cursor, r.start)
      const share = chunk.length
      const fitted = compressBodyTextPre(chunk, Math.min(remainingBudget, share), nl)
      out += fitted + r.text
      remainingBudget = Math.max(0, remainingBudget - fitted.length)
      cursor = r.end
    }
    const tail = src.slice(cursor)
    out += compressBodyTextPre(tail, remainingBudget, nl)
    return out
  }
  return compressBodyTextPre(src, budgetChars, nl)
}

// Weighted max-min water-filling with minimum floors and per-item natural caps.
function allocateWeightedBudgets(lengths, weights, floors, pool) {
  const n = lengths.length
  const alloc = new Array(n).fill(0)
  if (pool <= 0 || n === 0) return alloc
  let remaining = pool
  const floorSum = floors.reduce((a, b) => a + b, 0)
  if (floorSum <= remaining) {
    for (let i = 0; i < n; i++) { alloc[i] = Math.min(lengths[i], floors[i]); remaining -= alloc[i] }
  } else {
    const wSum = weights.reduce((a, b) => a + b, 0)
    for (let i = 0; i < n; i++) alloc[i] = Math.min(lengths[i], Math.floor((pool * weights[i]) / wSum))
    remaining = pool - alloc.reduce((a, b) => a + b, 0)
  }
  let guard = 0
  while (remaining > 0 && guard++ < 256) {
    const open = []
    let wSum = 0
    for (let i = 0; i < n; i++) if (alloc[i] < lengths[i]) { open.push(i); wSum += weights[i] }
    if (!open.length) break
    let gave = 0
    for (const i of open) {
      if (remaining - gave <= 0) break
      const exact = ((remaining - gave) * weights[i]) / wSum
      const add = Math.max(1, Math.floor(exact))
      const take = Math.min(lengths[i] - alloc[i], add, remaining - gave)
      alloc[i] += take
      gave += take
    }
    remaining -= gave
    if (!gave) break
  }
  return alloc
}

// Unbound cards left in recent progress that are pure renderer 4-section projections
// (no model binding, no user notes, no child cards, only "- 目标/做了什么/卡点/下一步" bullets)
// are derived snapshots, not human-authored content. Archive/supersede them instead of duplicating.
function isUnboundDerivedRecentCard(doc, card) {
  if (card.model || card.level !== 3 || hasUser(card) || childrenOf(doc, card).length) return false
  const lines = blockText(doc, card).split(/\r?\n/).slice(1)
  let bullets = 0
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || /^<!--\s*memory:mem_[a-f0-9]{32}\s*-->$/.test(line)) continue
    if (/^- (目标|做了什么|卡点|下一步)：/.test(line) || line === '- （本事件暂未填四段）') { bullets++; continue }
    return false
  }
  return bullets > 0
}

/**
 * Pure derived-PLAN merge. The caller must supply existing from inside PLAN.lock.
 * rendered may be a string or {text,eventIds}; IDs follow the actual recent ###
 * cards, not input order or ordinal. No title-only event adoption is permitted.
 *
 * Budget discipline: when the assembled document would exceed DERIVED_PLAN_TOTAL_CHAR_MAX,
 * only derived model-body segments are compressed (code-point safe). Human user blocks,
 * custom blocks, frozen cards, anchors and model bindings are preserved byte-for-byte.
 */
export function mergeDerivedPlanPre(existing, rendered, options = {}) {
  try {
    const before = String(existing == null ? '' : existing)
    const renderedText = String(typeof rendered === 'string' ? rendered : rendered?.text ?? rendered?.content ?? '')
    const suppliedIds = Object.prototype.hasOwnProperty.call(options, 'eventIds') ? options.eventIds : (typeof rendered === 'object' && rendered ? rendered.eventIds : undefined)
    if (suppliedIds !== undefined && !Array.isArray(suppliedIds)) return failure('derived-event-ids-invalid')
    if (truncated(before) || truncated(renderedText)) return failure('derived-plan-truncated')
    const old = parseDocument(before)
    if (!old.ok) return old
    const next = parseDocument(renderedText)
    if (!next.ok) return next
    const nextRecent = next.fixed.get(DERIVED_PLAN_RECENT_TITLE)
    const oldRecent = old.fixed.get(DERIVED_PLAN_RECENT_TITLE)
    const nextEvents = nextRecent ? childrenOf(next, nextRecent) : []
    if (!suppliedIds || suppliedIds.length !== nextEvents.length) return failure('derived-event-ids-mismatch')
    const workspaceKey = options.workspaceKey || 'workspace'
    const targetMax = DERIVED_PLAN_TOTAL_CHAR_MAX - 1

    const currentInputEvents = new Set()
    for (let i = 0; i < nextEvents.length; i++) currentInputEvents.add(suppliedIds[i] || nextEvents[i].model?.eventId || '')
    const seenEvents = new Set()
    const inherited = []
    const newEventIds = []
    const generated = []
    const archivedIds = []
    const preservedIds = []
    const frozenIds = []
    const retainedRecent = []
    const usedIds = new Set()
    const reserveIdsInText = (text) => {
      for (const m of String(text || '').matchAll(/mem_[a-f0-9]{32}/g)) usedIds.add(m[0])
    }

    for (const raw of oldRecent ? childrenOf(old, oldRecent) : []) {
      const text = blockText(old, raw)
      if (raw.model && currentInputEvents.has(raw.model.eventId)) continue
      if (raw.model && !hasUser(raw)) {
        archivedIds.push(raw.id)
        continue
      }
      if (!raw.model && isUnboundDerivedRecentCard(old, raw)) {
        if (raw.id) archivedIds.push(raw.id)
        continue
      }
      if (raw.model) frozenIds.push(raw.id)
      if (raw.id) preservedIds.push(raw.id)
      retainedRecent.push({ text })
      reserveIdsInText(text)
    }

    const titleOrdinals = new Map()
    for (let index = 0; index < nextEvents.length; index++) {
      const raw = nextEvents[index]
      const suppliedId = suppliedIds?.[index] ?? ''
      const eventId = suppliedId || raw.model?.eventId || ''
      if (!EVENT_ID_RE.test(eventId)) return failure('derived-binding-missing', { title: raw.name, index })
      if (seenEvents.has(eventId)) return failure('derived-binding-duplicate', { eventId })
      seenEvents.add(eventId)
      if (raw.model && suppliedId && raw.model.eventId !== suppliedId) return failure('derived-binding-mismatch', { eventId: suppliedId })
      const previous = old.events.get(eventId) || null
      if (previous) inherited.push({ eventId, memId: previous.id })
      else newEventIds.push(eventId)
      const body = withoutMetadata({ ...raw, text: blockText(next, raw) })
      const first = firstLine(body)
      const eol = eolOf(body)
      let memId = previous ? previous.id : ''
      if (!memId) {
        const titleKey = first.trim()
        let ordinal = titleOrdinals.get(titleKey) || 0
        while (true) {
          const probe = applyAnchorsPre(workspaceKey, 'handoff/PLAN.md', first, () => ordinal).text
          const candidate = probe.match(/memory:(mem_[0-9a-f]{32})/)?.[1] || ''
          if (candidate && !usedIds.has(candidate)) { memId = candidate; titleOrdinals.set(titleKey, ordinal + 1); break }
          ordinal++
        }
      }
      usedIds.add(memId)
      const anchor = '<!-- memory:' + memId + ' -->' + eol
      const binding = '<!-- model -->' + eol + 'eventId: ' + eventId + eol + 'memId: ' + memId + eol + '<!-- /model -->' + eol
      const tail = binding + (previous ? userBytes(previous) : '')
      generated.push({ index, memId, eventId, head: first + anchor, body: body.slice(first.length), tail, eol })
    }
    const recentRetainedText = retainedRecent.map((item) => item.text).join('')

    const customBlocks = []
    let previousFixed = null
    for (const card of old.cards.filter((candidate) => candidate.level === 2)) {
      if (FIXED_TITLES.has(card.name)) previousFixed = card.name
      else if (!card.model) customBlocks.push({ before: previousFixed, text: blockText(old, card) })
    }
    for (const block of customBlocks) if (block.text.match(/<!--\s*memory:(mem_[0-9a-f]{32})\s*-->/)) preservedIds.push(...block.text.matchAll(/<!--\s*memory:(mem_[a-f0-9]{32})\s*-->/g).map((match) => match[1]))
    const fixedChildren = new Map()
    for (const card of old.cards.filter((candidate) => !candidate.model && candidate.parent && candidate.parent.level === 2 && FIXED_TITLES.has(candidate.parent.name) && candidate.parent.name !== DERIVED_PLAN_RECENT_TITLE)) {
      const title = card.parent.name
      if (!fixedChildren.has(title)) fixedChildren.set(title, [])
      fixedChildren.get(title).push(blockText(old, card))
      if (card.id) preservedIds.push(card.id)
    }
    for (const block of customBlocks) reserveIdsInText(block.text)
    for (const list of fixedChildren.values()) for (const text of list) reserveIdsInText(text)
    const firstFixedCard = old.cards.find((card) => card.level === 2 && FIXED_TITLES.has(card.name))
    const oldPreamble = old.text.slice(0, firstFixedCard?.start ?? old.text.length)
    const oldPreambleCards = old.cards.filter((card) => !card.model && !card.parent && card.start < (firstFixedCard?.start ?? old.text.length))
    const customPreamble = oldPreambleCards.length || regionsOf(oldPreamble, 'user').length || (oldPreamble && !oldPreamble.startsWith('# 项目白板 · '))
    for (const card of oldPreambleCards) reserveIdsInText(blockText(old, card))

    const segments = []
    const addFixed = (text, isProtected = false) => { if (text) segments.push({ kind: isProtected ? 'protected' : 'modelShell', text }) }
    const addModelShell = (text) => { if (text) segments.push({ kind: 'modelShell', text }) }
    const addModelBody = (text, eol, weight, floor) => { if (text) segments.push({ kind: 'modelBody', text, eol, weight, floor, length: text.length }) }

    if (customPreamble) {
      addFixed(oldPreamble, true)
    } else {
      addFixed(next.preamble)
    }

    const customBefore = (title) => {
      for (const block of customBlocks.filter((candidate) => candidate.before === title)) addFixed(block.text, true)
    }
    if (!customPreamble) customBefore(null)

    const nextFixedCards = next.cards.filter((card) => card.level === 2 && FIXED_TITLES.has(card.name))
    for (const raw of nextFixedCards) {
      const previous = old.fixed.get(raw.name) || null
      const direct = directText(next, raw)
      const first = firstLine(direct)
      const eol = eolOf(first)
      addModelShell(first + (previous?.id ? '<!-- memory:' + previous.id + ' -->' + eol : ''))
      const directBody = direct.slice(first.length)
      if (raw.name === DERIVED_PLAN_RECENT_TITLE) {
        if (directBody.trim()) addModelBody(directBody, eol, 0.5, 0)
        else addModelShell(directBody)
      } else {
        const weight = raw.name === '当前状态' ? 1.6 : raw.name === '待办' ? 1.3 : 1.2
        const floor = raw.name === '当前状态' ? 96 : 48
        addModelBody(directBody, eol, weight, Math.min(directBody.length, floor))
      }
      if (previous) addFixed(userBytes({ text: directText(old, previous) }), true)
      if (raw.name === DERIVED_PLAN_RECENT_TITLE) {
        for (const item of generated) {
          addModelShell(item.head)
          const weight = item.index < 5 ? 4 : item.index < 12 ? 2.5 : item.index < 20 ? 1.6 : 1
          const floor = Math.min(item.body.length, item.index < 10 ? 48 : 20)
          addModelBody(item.body, item.eol, weight, floor)
          const firstUserIdx = item.tail.indexOf('<!-- user -->')
          const bindPart = firstUserIdx >= 0 ? item.tail.slice(0, firstUserIdx) : item.tail
          const userPart = firstUserIdx >= 0 ? item.tail.slice(firstUserIdx) : ''
          addModelShell(bindPart)
          if (userPart) addFixed(userPart, true)
        }
        if (recentRetainedText) addFixed(recentRetainedText, true)
      } else {
        for (const childText of fixedChildren.get(raw.name) || []) addFixed(childText, true)
      }
      customBefore(raw.name)
    }
    customBefore('__end__')

    const bodySegs = segments.filter((seg) => seg.kind === 'modelBody')
    const protectedChars = segments.filter((seg) => seg.kind === 'protected').reduce((n, seg) => n + seg.text.length, 0)
    const modelShellChars = segments.filter((seg) => seg.kind === 'modelShell').reduce((n, seg) => n + seg.text.length, 0)
    if (protectedChars > DERIVED_PLAN_TOTAL_CHAR_MAX || protectedChars + modelShellChars > targetMax) {
      return failure('derived-user-content-over-budget', {
        userProtectedChars: protectedChars, modelShellChars,
        limit: DERIVED_PLAN_TOTAL_CHAR_MAX,
        detail: 'user-protected segments (' + protectedChars + ') plus required shells (' + modelShellChars + ') leave no room for model bodies under limit ' + DERIVED_PLAN_TOTAL_CHAR_MAX,
      })
    }
    const pool = targetMax - protectedChars - modelShellChars
    const bodyBudgets = allocateWeightedBudgets(
      bodySegs.map((seg) => seg.length),
      bodySegs.map((seg) => seg.weight),
      bodySegs.map((seg) => seg.floor),
      pool,
    )
    let merged = ''
    let bodyCursor = 0
    for (const seg of segments) {
      if (seg.kind === 'modelBody') {
        merged += fitModelCardBodyPre(seg.text, bodyBudgets[bodyCursor], seg.eol)
        bodyCursor++
      } else merged += seg.text
    }
    if (truncated(merged)) {
      // Only reachable if model-body convergence was bypassed or failed to respect its budget.
      return failure('derived-plan-truncated', {
        userProtectedChars: protectedChars, modelShellChars,
        modelBodyChars: merged.length - protectedChars - modelShellChars,
        mergedChars: merged.length, limit: DERIVED_PLAN_TOTAL_CHAR_MAX,
      })
    }
    const finalDoc = parseDocument(merged)
    if (!finalDoc.ok) return { ...finalDoc, debugMerged: merged }
    for (const eventId of seenEvents) if (!finalDoc.events.has(eventId)) return failure('derived-binding-missing', { eventId })
    const eventBindings = [...finalDoc.events.entries()].map(([eventId, card]) => ({ eventId, memId: card.id }))
    return {
      ok: true, text: merged, content: merged,
      changed: merged !== before, revision: planRevisionPre(merged), bytes: Buffer.byteLength(merged, 'utf8'),
      archivedIds: [...new Set(archivedIds)], preservedIds: [...new Set(preservedIds)], frozenIds: [...new Set(frozenIds)],
      inherited, newEventIds, eventBindings, bindings: Object.fromEntries(eventBindings.map((item) => [item.eventId, item.memId])),
      cardCount: finalDoc.cards.length, anchorCount: finalDoc.anchors.size,
      budget: {
        limit: DERIVED_PLAN_TOTAL_CHAR_MAX,
        protectedChars,
        modelShellChars,
        modelBodyChars: merged.length - protectedChars - modelShellChars,
        compressed: bodySegs.some((seg, i) => bodyBudgets[i] < seg.length),
      },
    }
  } catch (error) {
    return failure('derived-merge-threw: ' + String(error?.message || error))
  }
}
