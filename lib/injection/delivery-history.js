import { Buffer } from 'node:buffer';

const MAIN_CHANNEL = 'dsh:auto-memory-pre';
const M6_CHANNEL = 'dsh:m6-reference-tail-pre';
const MAX_ROWS = 25;
const MAX_EVENTS = 768;
const STEP_LOOKBEHIND = 64;
const PAGE_EVENTS = MAX_EVENTS - STEP_LOOKBEHIND;

const TIERS = new Set([
  'legacy', 'human_full', 'human_slim', 'run_full', 'run_slim',
  'post_compact', 'handoff_carry', 'hang_compensate', 'run_reminder', 'reminder',
]);
const TRIGGERS = new Set([
  'water', 'cadence', 'first', 'compaction', 'handoff', 'hang', 'reminder', 'other',
]);

function isSeq(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function unavailable() {
  return { status: 'unavailable', rows: [], hasOlder: false, hasNewer: false };
}

function deliverySource(event) {
  if (event.type !== 'user/message' || event.surfaceOp !== 'append') return null;
  const source = event.data?.source;
  if (source?.form !== 'snapshot' || !Array.isArray(source.sections)) return null;

  if (source.kind === 'auto-memory') {
    const { channel } = source;
    if (channel !== MAIN_CHANNEL && channel !== M6_CHANNEL) return null;
    const kind = channel === MAIN_CHANNEL ? 'main' : 'm6';
    if (source.sections.length === 0) return { kind: kind + '-clear', sections: [] };
    const sections = source.sections.filter(section => section?.name === channel && typeof section.text === 'string');
    return sections.length ? { kind, sections, source } : null;
  }

  if (source.kind !== 'runtime-context') return null;
  const sections = source.sections.filter(section =>
    (section?.name === MAIN_CHANNEL || section?.name === M6_CHANNEL) && typeof section.text === 'string');
  if (sections.length === 0) return null;
  const main = sections.some(section => section.name === MAIN_CHANNEL);
  const m6 = sections.some(section => section.name === M6_CHANNEL);
  const kind = main && m6 ? 'legacy-main+m6' : main ? 'legacy-main' : 'legacy-m6';
  return { kind, sections };
}

function projectRow({ event, kind, sections, source, stepStart }) {
  const receipt = kind === 'main' && source.autoMemoryDelivery?.version === 1
    ? source.autoMemoryDelivery : undefined;
  const declaredStep = receipt?.stepStartSeq;
  const matchingStep = stepStart && (!isSeq(declaredStep) || declaredStep === stepStart.seq);
  const row = {
    seq: event.seq,
    at: isSeq(event.time) ? event.time : null,
    turn: matchingStep ? stepStart.data.turn : null,
    step: matchingStep ? stepStart.data.step : null,
    kind,
    bytes: sections.reduce((size, section) => size + Buffer.byteLength(section.text, 'utf8'), 0),
  };
  if (receipt) {
    if (TIERS.has(receipt.tier)) row.tier = receipt.tier;
    if (TRIGGERS.has(receipt.trigger)) row.trigger = receipt.trigger;
    if (Number.isFinite(receipt.waterBand) && receipt.waterBand >= 0 && receipt.waterBand <= 100) {
      row.waterBand = receipt.waterBand;
    }
  } else if (kind === 'main' && source.reason === 'human-input') {
    row.trigger = 'human-input';
  }
  return row;
}

/** Page over the raw, zero-based Session log. Cursors delimit consumed offsets,
 *  including gaps between delivery rows. Both cursor inputs are exclusive.
 */
export function readDeliveryHistoryPage(session, { beforeSeq, afterSeq } = {}) {
  const eventCount = session?.seq;
  if (!isSeq(eventCount) || typeof session.snapshotEvents !== 'function') return unavailable();
  const hasBefore = isSeq(beforeSeq);
  const hasAfter = afterSeq === -1 || isSeq(afterSeq);
  const newer = hasAfter && !hasBefore;
  const upper = hasBefore ? Math.min(beforeSeq, eventCount) : eventCount;
  const lower = hasAfter ? Math.min(afterSeq + 1, upper) : 0;
  let first = newer ? lower : Math.max(lower, upper - PAGE_EVENTS);
  let end = newer ? first + Math.min(PAGE_EVENTS, upper - first) : upper;
  const selected = [];

  if (first < end) {
    const from = Math.max(0, first - STEP_LOOKBEHIND);
    let events;
    try {
      events = session.snapshotEvents(from, end);
    } catch {
      return unavailable();
    }
    if (!Array.isArray(events) || events.length !== end - from) return unavailable();

    let stepStart = null;
    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      if (event?.seq !== from + index) return unavailable();

      if (event.type === 'step/start') {
        stepStart = isSeq(event.data?.turn) && isSeq(event.data?.step) ? event : null;
      } else if (event.type === 'step/end' || event.type === 'turn/start' || event.type === 'turn/end') {
        stepStart = null;
      }
      if (event.seq < first) continue;

      const delivery = deliverySource(event);
      if (!delivery) continue;
      const nearbyStep = stepStart && event.seq - stepStart.seq <= STEP_LOOKBEHIND ? stepStart : null;
      selected.push({ event, ...delivery, stepStart: nearbyStep });
      if (newer && selected.length === MAX_ROWS) {
        end = event.seq + 1;
        break;
      }
      if (selected.length > MAX_ROWS) selected.shift();
    }
    if (!newer && selected.length === MAX_ROWS) first = selected[0].event.seq;
  }

  return {
    status: 'ready',
    rows: selected.reverse().map(projectRow),
    beforeSeq: first,
    afterSeq: end - 1,
    hasOlder: first > 0,
    hasNewer: end < eventCount,
  };
}
