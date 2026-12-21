const MAIN = 'dsh:auto-memory-pre';
const SPINE_CHECKPOINT = 'spine-checkpoint';
const compactionBySession = new WeakMap();
const isSeq = value => Number.isSafeInteger(value) && value >= 0;

function recordMainSnapshot(state, event) {
  const source = event.data?.source;
  if (source?.form !== 'snapshot' || !Array.isArray(source.sections)) return;
  const dedicated = source.kind === 'auto-memory' && source.channel === MAIN;
  if (!dedicated && source.kind !== 'runtime-context') return;

  const section = source.sections.find(part => part?.name === MAIN);
  // A shared snapshot without main only supersedes an earlier shared main.
  if (!dedicated && !section && state.mainSource !== 'runtime-context') return;
  const text = section?.text;
  state.main = typeof text === 'string' && text.trim() ? { seq: event.seq, text } : null;
  state.mainSeq = event.seq;
  state.mainSource = source.kind;
  state.lostMain = null;
}

function recordReplacement(state, event) {
  const source = event.data?.source;
  const compaction = state.open.get(source?.compactionId);
  if (!compaction?.summary || event.surfaceOp?.op !== 'replace' || compaction.replaced) return;
  const references = event.sourceEventSeqs;
  if (!Array.isArray(references) || !references.includes(compaction.summary.seq)) return;

  compaction.replaced = true;
  compaction.small = source.kind === SPINE_CHECKPOINT;
  const shadowed = compaction.summary.data.shadowedSeqs;
  // Source references also include lifecycle events and can include other inputs.
  // The summary lists the surface nodes that the replacement actually shadowed.
  const main = state.main;
  if (main && Array.isArray(shadowed) && shadowed.includes(main.seq) && references.includes(main.seq)) {
    compaction.removed = main;
    state.main = null;
  }
}

function recordFull(state, seq) {
  state.fullSeq = Math.max(state.fullSeq, seq);
  state.latest = { seq, kind: 'full' };
  state.lostMain = null;
}

function finishCompaction(state, event, own) {
  const id = event.data?.compactionId;
  const compaction = state.open.get(id);
  if (!compaction) return;
  state.open.delete(id);
  if (!own || !compaction.own) return;

  if (event.data.error !== undefined || !compaction.replaced) {
    state.latest = { seq: event.seq, kind: 'failed' };
    return;
  }
  const { seq } = compaction.summary;
  if (!compaction.small) {
    recordFull(state, seq);
    return;
  }
  const main = compaction.removed;
  state.latest = { seq, kind: main ? 'small-removed' : 'small-retained' };
  if (main && main.seq === state.mainSeq) state.lostMain = { ...main, summarySeq: seq };
}

function foldEvent(state, event, own) {
  if (!isSeq(event?.seq)) return;
  if (event.type === 'user/message') {
    if (event.ignorable === true || (event.data?.role != null && event.data.role !== 'user')) return;
    recordReplacement(state, event);
    recordMainSnapshot(state, event);
    return;
  }

  const id = event.data?.compactionId;
  if (event.type === 'compaction/summary' && id == null) {
    if (own) recordFull(state, event.seq);
    return;
  }
  if (typeof id !== 'string' || !id) return;
  switch (event.type) {
    case 'compaction/start':
      state.open.set(id, { own });
      break;
    case 'compaction/summary': {
      const compaction = state.open.get(id);
      if (compaction && !compaction.replaced) compaction.summary = event;
      break;
    }
    case 'compaction/end':
      finishCompaction(state, event, own);
      break;
  }
}

/** Fold the append-only event log once per Session. Inherited entries supply
 * surface history, while the child's own entries supply delivery triggers.
 */
export function readDeliveryCompaction(session, events) {
  if (events === undefined) {
    try { events = session?.events ?? session?.snapshotEvents?.(); } catch (_) {}
  }
  if (!Array.isArray(events)) return { fullSeq: 0, latest: null, lostMain: null };

  const inherited = isSeq(session?.inheritedEventCount) ? session.inheritedEventCount : 0;
  const cacheable = session !== null && typeof session === 'object';
  let state = cacheable ? compactionBySession.get(session) : undefined;
  if (!state || state.inherited !== inherited || state.cursor > events.length
      || (state.cursor > 0 && events[state.cursor - 1] !== state.tail)) {
    state = { inherited, cursor: 0, open: new Map(), main: null, fullSeq: 0, latest: null, lostMain: null };
    if (cacheable) compactionBySession.set(session, state);
  }
  for (; state.cursor < events.length; state.cursor++) {
    const event = events[state.cursor];
    foldEvent(state, event, state.cursor >= inherited);
    state.tail = event;
  }
  return {
    fullSeq: state.fullSeq,
    latest: state.latest && { ...state.latest },
    lostMain: state.lostMain && { ...state.lostMain },
  };
}
