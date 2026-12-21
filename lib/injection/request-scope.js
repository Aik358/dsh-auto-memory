/** Host request identity for the dynamic memory section. No disk, clock or transcript text parsing. */
export function isUserInput(message) {
  if (!message || typeof message !== 'object' || (message.role != null && message.role !== 'user')) return false;
  const source = message.source;
  if (source == null) return message.role === 'user'; // legacy user envelope
  return typeof source === 'string' ? source === 'user' : source.kind === 'user';
}

const isSequence = n => Number.isSafeInteger(n) && n >= 0;
const position = data => data && isSequence(data.turn) && isSequence(data.step) ? data.turn + ':' + data.step : '';

// Both assemblies follow the same turn/start or previous step/end. Stop at the actual
// boundary, even when hundreds of tool and notification events lie between it and the tail.
export function deliveryRequestScope(events) {
  let open, newestHuman, openHuman;
  let key = '';
  if (Array.isArray(events)) for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (!e) continue;
    if (e.type === 'step/end' || e.type === 'turn/start' || e.type === 'turn/end') {
      const prefix = e.type === 'step/end' ? 'e:' : e.type === 'turn/start' ? 't:' : 'closed:';
      if (isSequence(e.seq)) key = prefix + e.seq;
      return { key, position: position(open?.data), phase: open ? 'open' : 'proposal',
        human: e.type !== 'turn/end' && !!newestHuman, humanSeq: e.type !== 'turn/end' ? newestHuman?.seq ?? null : null };
    }
    if (e.type === 'step/start') {
      if (open) break;
      open = e;
      openHuman = newestHuman;
    } else if (!newestHuman && e.type === 'user/message' && isUserInput(e.data)) {
      newestHuman = e;
    }
  }
  return { key: open && isSequence(open.seq) ? 's:' + open.seq : '', position: position(open?.data),
    phase: open ? 'open' : 'unknown', human: !!openHuman, humanSeq: openHuman?.seq ?? null };
}

export function claimedHuman(scope, claim) {
  if (scope.phase === 'open' && scope.position && claim?.position === scope.position &&
      (!claim.key || !scope.key || claim.key === scope.key)) return claim.human === true;
  return scope.human === true;
}

// The first assembly only proposes a request. Returning the last retained text avoids both
// spending a grant and introducing a main-section change just to open an otherwise empty step.
//
// The first assembly only proposes a request. Reading the last retained text keeps it from
// spending a grant, or changing the main section, just to open an otherwise empty step.
//
// Two carriers can describe a channel. A `runtime-context` snapshot is the complete shared
// picture, so an omission there supersedes the older value. An `auto-memory` delivery names
// the single channel it carries; a delivery for another channel leaves this answer alone,
// and an empty one is the explicit clear. Once a channel has been delivered on its own it no
// longer follows the shared frames above that delivery: the snapshot only governs a channel
// it still owns, which is what makes the delivery independent rather than a cache entry.
export function retainedSection(events, name) {
  if (!Array.isArray(events)) return '';
  let replaced;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (!e) continue;
    if (e.type === 'compaction/summary') return '';
    if (e.surfaceOp?.op === 'replace' && Array.isArray(e.sourceEventSeqs)) {
      replaced ??= new Set();
      for (const seq of e.sourceEventSeqs) replaced.add(seq);
    }
    const src = e.type === 'user/message' && e.data?.source;
    if (!src || src.form !== 'snapshot') continue;
    const sections = Array.isArray(src.sections) ? src.sections : [];
    if (replaced?.has(e.seq)) return '';
    if (src.kind === 'auto-memory') {
      if (src.channel !== name) continue;
      const hit = sections.find(s => s?.name === name);
      return typeof hit?.text === 'string' ? hit.text : '';
    }
    if (src.kind !== 'runtime-context') continue;
    // Any delivery of this channel anywhere in the log outranks the shared frames: once a
    // channel has been delivered on its own, a shared snapshot no longer speaks for it.
    let delivered;
    for (let j = events.length - 1; j >= 0; j--) {
      const inner = events[j]?.type === 'user/message' && events[j].data?.source;
      if (inner?.kind !== 'auto-memory' || inner.channel !== name) continue;
      if (replaced?.has(events[j].seq)) continue;
      const hit = (Array.isArray(inner.sections) ? inner.sections : []).find(s => s?.name === name);
      delivered = typeof hit?.text === 'string' ? hit.text : '';
      break;
    }
    if (delivered !== undefined) return delivered;
    const shared = sections.find(s => s?.name === name);
    return typeof shared?.text === 'string' ? shared.text : '';
  }
  return '';
}
