// Trusted Reinforce v2 bridge between host session/tool event stream and reinforce-v2 observers.
// Rules (Astra integration advisory §4 + P2 5B):
// - Receipts are NEVER minted from guessed callIds or before real delivery to the model.
// - Delivery paths recognized:
//   (a) Direct tool call: staged on real exec.callId -> real session 'tool/result' with matching callId.
//   (b) PTC sub-call (tools.memory_recall inside run_code): staged on real exec.callId (subCallId);
//       host emits 'tool/ptc-dispatch' { subCallId, name:'memory_recall', content, isError:false } AND
//       'tool/result' for the outer run_code. Receipt is minted ONLY when a real 'tool/ptc-dispatch'
//       event (or a 'tool/result' whose delivered text contains the staged output) arrives after
//       staging, and we cross-check that staged identifiers actually appear in the event's delivered
//       text (so tools filtered out by the model or isError results never produce rewards).
// - T2 grounded-use: SAME-turn assistant message with seq > deliverySeq, once per receipt.
// - T3 acceptance / correction: only unconsumed delivered receipts on the NEXT real human 'user/message'.
import {
  observeRecallToolResult,
  observeAssistantSupport,
  observeHumanAcceptanceOrCorrection,
  markReceiptDelivered,
  computeReadCoverage,
} from './reinforce-v2/observe.js'
import { appendReinforceEvidence, createReinforceStore } from './reinforce-v2/store.js'
import { reinforceScopeRefOf } from './recall-unified.js'
import { resolveDshHomePre } from './dsh-home.js'

const MAX_PENDING = 128
const MAX_DELIVERED = 256
const DEFAULT_TTL_MS = 30 * 60 * 1000

function textBlocksContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const out = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (typeof b.text === 'string') out.push(b.text)
  }
  return out.join('\n').trim()
}

function assistantTextOf(event) {
  const d = (event && event.data) || {}
  const msg = d.message
  return textBlocksContent(msg && msg.content) || textBlocksContent(d.content)
}

function toolResultCallIds(event) {
  const out = new Set()
  const d = (event && event.data) || {}
  if (d.callId) out.add(String(d.callId))
  if (d.toolCallId) out.add(String(d.toolCallId))
  const msg = d.message || {}
  if (msg.toolCallId) out.add(String(msg.toolCallId))
  if (msg.callId) out.add(String(msg.callId))
  if (msg.source && msg.source.callId) out.add(String(msg.source.callId))
  const blocks = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : [])
  for (const b of blocks) {
    if (b && b.toolCallId) out.add(String(b.toolCallId))
    if (b && b.callId) out.add(String(b.callId))
  }
  return [...out]
}

function toolResultDeliveredText(event) {
  const d = (event && event.data) || {}
  const msg = d.message || {}
  const blocks = Array.isArray(msg.content) ? msg.content : (Array.isArray(d.content) ? d.content : [])
  const parts = []
  for (const b of blocks) {
    if (b && typeof b === 'object') {
      if (typeof b.text === 'string') parts.push(b.text)
      if (Array.isArray(b.content)) {
        for (const bb of b.content) { if (bb && typeof bb.text === 'string') parts.push(bb.text) }
      }
    } else if (typeof b === 'string') parts.push(b)
  }
  if (!parts.length && typeof d.text === 'string') parts.push(d.text)
  return parts.join('\n')
}

function eventTurnOf(event, fallback) {
  const d = (event && event.data) || {}
  if (Number.isInteger(d.turn) && d.turn >= 0) return d.turn
  const msg = d.message || {}
  if (Number.isInteger(msg.turn) && msg.turn >= 0) return msg.turn
  return fallback
}

export function createRecallReinforceBridge({ dshHome, storeFactory, now = () => Date.now(), ttlMs = DEFAULT_TTL_MS, onDiag = null } = {}) {
  const pendingByCallId = new Map()
  const pendingFifo = []
  const knownPtcOuterCalls = new Set()   // callIds of outer run_code tool/call observed in this session
  const deliveredByCallId = new Map()
  const stats = {
    staged: 0, minted: 0, t2Produced: 0, t3Produced: 0, rejectedNoCallAnchor: 0,
    matchedDirectResult: 0, matchedPtcDispatch: 0, matchedDeliveredText: 0, expiredUserTurn: 0,
  }
  const diag = (kind) => { try { if (typeof onDiag === 'function') onDiag(kind, { ...stats }) } catch (_) {} }

  function getStore() {
    if (typeof storeFactory === 'function') return storeFactory()
    const root = resolveDshHomePre(dshHome)
    if (!root) return null
    return createReinforceStore({ root })
  }

  function persistEvents(events) {
    const list = (Array.isArray(events) ? events : []).filter(Boolean).slice(0, 8)
    if (!list.length) return
    let store = null
    try { store = getStore() } catch (_) { store = null }
    if (!store) return
    Promise.resolve().then(async () => {
      try {
        for (const ev of list) {
          try { await appendReinforceEvidence(store, ev) } catch (_) {}
        }
      } finally {
        try { if (typeof store.dispose === 'function') store.dispose() } catch (_) {}
      }
    }).catch(() => {})
  }

  function prune() {
    const t = now()
    for (const [k, v] of pendingByCallId.entries()) {
      if (t - v.createdAt > ttlMs) pendingByCallId.delete(k)
    }
    while (pendingByCallId.size > MAX_PENDING) {
      const oldest = pendingByCallId.keys().next().value
      pendingByCallId.delete(oldest)
    }
    while (pendingFifo.length && !pendingByCallId.has(pendingFifo[0].key)) pendingFifo.shift()
    for (const [k, v] of deliveredByCallId.entries()) {
      if (t - v.createdAt > ttlMs || !v.receipts.length) deliveredByCallId.delete(k)
    }
    while (deliveredByCallId.size > MAX_DELIVERED) deliveredByCallId.delete(deliveredByCallId.keys().next().value)
  }

  function mintReceiptsForDraft(key, draft, cid, seq, evTurn, deliveredText) {
    // Filter itemsReturned down to those genuinely present in what the model received.
    const text = String(deliveredText || draft.resultText || '')
    const actualItems = draft.itemsReturned.filter((it) => {
      const pid = String(it.itemId || '')
      const pub = pid.replace(/^evt:/, '')
      const snip = String(it.embedText || '').slice(0, 24)
      return (pid && text.includes(pid)) || (pub && text.includes(pub)) || (snip.length >= 12 && text.includes(snip))
    })
    // Fallback: if snippet-based filter rejects all (e.g. render summarized), still require at least 1 publicId or title in delivered text
    let usableItems = actualItems
    if (!usableItems.length && text.length > 0) {
      usableItems = draft.itemsReturned.filter((it) => {
        const pid = String(it.itemId || '').replace(/^evt:/, '')
        return pid && text.includes(pid)
      })
    }
    if (!usableItems.length && deliveredText && deliveredText !== draft.resultText) return 0

    const sourceTexts = {}
    for (const it of (usableItems.length ? usableItems : draft.itemsReturned)) sourceTexts[it.itemId] = it.embedText
    const receipts = observeRecallToolResult({
      callId: cid,
      sessionSnapshot: {
        sessionId: draft.sessionId,
        turn: Number.isInteger(evTurn) ? evTurn : draft.turn,
        seq,
        workspaceCwd: draft.workspaceCwd,
      },
      resultText: text,
      itemsReturned: usableItems.length ? usableItems : draft.itemsReturned,
      sourceTexts,
      workspaceRef: reinforceScopeRefOf(draft.workspaceCwd),
    })
    if (receipts && receipts.length) {
      for (const rc of receipts) markReceiptDelivered(rc.receiptToken, { resultSeq: seq, callId: cid })
      deliveredByCallId.set(key, {
        callId: cid, sessionId: draft.sessionId,
        turn: Number.isInteger(evTurn) ? evTurn : draft.turn,
        deliverySeq: seq,
        deliveredText: text,
        receipts,
        sourceTexts,
        workspaceRef: reinforceScopeRefOf(draft.workspaceCwd),
        createdAt: now(),
        t2Done: false,
      })
      stats.minted += receipts.length
      return receipts.length
    }
    return 0
  }

  function onRecallToolExecuted({ exec, resultText, hits } = {}) {
    try {
      const callId = exec && exec.callId ? String(exec.callId) : ''
      const agent = exec && exec.agent
      const s = (agent && agent.session) || (exec && exec.session) || null
      if (!callId || !s || !s.id || typeof resultText !== 'string' || !resultText) {
        stats.rejectedNoCallAnchor++
        return false
      }
      if (!Array.isArray(hits) || !hits.length) return false
      let turn = -1
      let stagedSeq = 0
      try {
        const events = typeof s.snapshotEvents === 'function' ? Array.from(s.snapshotEvents() || []) : []
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i]
          if (!ev) continue
          if (Number.isInteger(ev.seq)) stagedSeq = Math.max(stagedSeq, ev.seq)
          if (Number.isInteger(ev.data && ev.data.turn) && ev.data.turn > 0) { turn = ev.data.turn; break }
        }
      } catch (_) {}
      if (turn < 0) turn = Number.isInteger(s.header && s.header.lastTurn) ? s.header.lastTurn : 1
      if (turn < 0) turn = 1

      const itemsReturned = []
      const sourceTexts = {}
      for (const h of hits) {
        const it = (h && h.item) || {}
        const publicId = String(h.publicId || h.id || it.publicItemId || it.itemId || h.itemId || h.memoryId || '')
        const publicRefId = String(it.eventId || h.publicRefId || publicId.replace(/^evt:/, '').split('/')[0])
        const body = String(it.embedText || h.text || it.displayText || h.embedText || h.detailText || '')
        const snippetShown = String(h.snippet || it.displayText || '').slice(0, 24) || body.slice(0, 24)
        if (!publicId) continue
        const appeared = resultText.includes(publicRefId) || resultText.includes(publicId) || (snippetShown.length >= 12 && resultText.includes(snippetShown))
        if (!appeared) continue
        itemsReturned.push({
          sourceId: it.sourceId || h.sourceId || 'S-EVENTS',
          itemId: publicId,
          parentId: null,
          kind: it.kind || h.kind || 'memory',
          contentHash: it.contentHash || '',
          status: it.status || h.status || 'current',
          embedText: body,
          perceptStage: it.perceptStage || null,
        })
        sourceTexts[publicId] = body
      }
      if (!itemsReturned.length) return false

      const sessionId = String(s.id)
      const cwd = (s.header && s.header.cwd) || ''
      const key = sessionId + '\0' + callId
      const draft = {
        key, callId, sessionId, turn, stagedSeq,
        workspaceCwd: cwd,
        resultText,
        itemsReturned,
        sourceTexts,
        createdAt: now(),
      }
      pendingByCallId.set(key, draft)
      pendingFifo.push(draft)
      prune()
      stats.staged++
      diag('staged')
      return true
    } catch (_) { return false }
  }

  function onSessionEvent(session, event) {
    try {
      if (!session || !event || !session.id || !Number.isInteger(event.seq)) return
      prune()
      const sid = String(session.id)

      if (event.type === 'tool/call') {
        const d = event.data || {}
        if (d.name === 'run_code' && d.callId) {
          knownPtcOuterCalls.add(String(d.callId))
          if (knownPtcOuterCalls.size > 256) knownPtcOuterCalls.delete(knownPtcOuterCalls.values().next().value)
        }
        return
      }

      if (event.type === 'tool/result') {
        const cids = toolResultCallIds(event)
        const delivered = toolResultDeliveredText(event)
        const evTurn = eventTurnOf(event, undefined)
        for (const cid of cids) {
          const key = sid + '\0' + cid
          const draft = pendingByCallId.get(key)
          if (!draft) continue
          pendingByCallId.delete(key)
          if (event.seq <= (draft.stagedSeq || 0)) continue
          const n = mintReceiptsForDraft(key, draft, cid, event.seq, evTurn, delivered || draft.resultText)
          if (n > 0) { stats.matchedDirectResult++; diag('minted-direct') }
        }
        // PTC: only mint from content matching when THIS tool/result belongs to a known outer run_code call
        // (prevents arbitrary non-PTC tool/result carrying overlapping text from minting fake receipts).
        const isPtcOuterResult = cids.some(cid => knownPtcOuterCalls.has(cid))
        if (isPtcOuterResult && delivered && delivered.length >= 40 && pendingFifo.length) {
          for (const d of [...pendingFifo]) {
            if (!pendingByCallId.has(d.key)) continue
            if (d.sessionId !== sid) continue
            if (event.seq <= (d.stagedSeq || 0)) continue
            const probe = d.resultText.slice(0, 60)
            if (probe.length < 20 || !delivered.includes(probe)) continue
            pendingByCallId.delete(d.key)
            const n = mintReceiptsForDraft(d.key, d, d.callId, event.seq, evTurn !== undefined ? evTurn : d.turn, delivered)
            if (n > 0) { stats.matchedDeliveredText++; diag('minted-delivered-text') }
          }
        }
        // Human message handling fallback in prune/turn boundary: if user message arrives, handled in user/message branch.
        void handled
        prune()
        return
      }

      if (event.type === 'tool/ptc-dispatch') {
        const d = event.data || {}
        if (d.name !== 'memory_recall' || d.isError === true) return
        const sid2 = String(session.id)
        const subId = String(d.subCallId || d.callId || '')
        if (!subId) return
        const key = sid2 + '\0' + subId
        const draft = pendingByCallId.get(key)
        if (!draft) return
        pendingByCallId.delete(key)
        if (event.seq <= (draft.stagedSeq || 0)) return
        const delivered = textBlocksContent(d.content)
        const evTurn = eventTurnOf(event, draft.turn)
        const n = mintReceiptsForDraft(key, draft, subId, event.seq, evTurn, delivered)
        if (n > 0) { stats.matchedPtcDispatch++; diag('minted-ptc') }
        return
      }

      if (event.type === 'assistant/message') {
        const text = assistantTextOf(event)
        if (!text || text.length < 12) return
        const turn = Number.isInteger(event.data && event.data.turn) ? event.data.turn : -1
        if (turn < 0) return
        const produced = []
        for (const [key, bag] of deliveredByCallId.entries()) {
          if (!key.startsWith(sid + '\0')) continue
          if (bag.t2Done) continue
          if (turn !== bag.turn || event.seq <= bag.deliverySeq) continue
          bag.t2Done = true
          for (const rc of bag.receipts) {
            const srcText = bag.sourceTexts[rc.target.itemId] || rc.sourceText || ''
            const cov = computeReadCoverage(srcText, bag.deliveredText)
            try {
              const evT2 = observeAssistantSupport({
                receipt: rc, assistantText: text, turn, seq: event.seq,
                strictSameTurn: true, readCoverage: cov,
              })
              if (evT2) produced.push(evT2)
            } catch (_) {}
          }
        }
        if (produced.length) {
          stats.t2Produced += produced.length
          persistEvents(produced)
          diag('t2')
        }
        return
      }

      if (event.type === 'user/message') {
        const srcKind = event.data && event.data.source && event.data.source.kind
        if (srcKind !== 'user') return
        const produced = []
        const toDelete = []
        for (const [key, bag] of deliveredByCallId.entries()) {
          if (!key.startsWith(sid + '\0')) continue
          if (event.seq <= bag.deliverySeq) continue
          if (now() - bag.createdAt > ttlMs) { toDelete.push(key); continue }
          toDelete.push(key)
          try {
            const evForObs = Object.assign({}, event, { sessionId: sid })
            const out = observeHumanAcceptanceOrCorrection({ receipts: bag.receipts, userEvent: evForObs })
            if (Array.isArray(out) && out.length) produced.push(...out)
          } catch (_) {}
        }
        for (const k of toDelete) deliveredByCallId.delete(k)
        for (const [k, d] of pendingByCallId.entries()) {
          if (k.startsWith(sid + '\0') && d.sessionId === sid) pendingByCallId.delete(k)
        }
        stats.expiredUserTurn++
        if (produced.length) {
          stats.t3Produced += produced.length
          persistEvents(produced)
          diag('t3')
        }
      }
    } catch (_) {}
  }

  function dispose() {
    pendingByCallId.clear()
    deliveredByCallId.clear()
    pendingFifo.length = 0
    knownPtcOuterCalls.clear()
  }

  return { onRecallToolExecuted, onSessionEvent, dispose, stats, _debugMaps: { pendingByCallId, deliveredByCallId } }
}
