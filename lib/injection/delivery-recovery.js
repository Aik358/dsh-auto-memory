import { readDeliveryCompaction } from './delivery-compaction.js';

const MAIN = 'dsh:auto-memory-pre';
const STEP_RECORD = 'plugin:auto-memory/delivery-step';
const FULL = new Set(['legacy', 'human_full', 'run_full', 'post_compact', 'handoff_carry', 'hang_compensate']);
const SLIM = new Set(['human_slim', 'run_slim']);
const TRIGGERS = new Set(['water', 'cadence', 'first', 'compaction', 'handoff', 'hang', 'reminder', 'other']);
const LEGACY_COMPACT_HEAD = '[上下文已压缩] 刚才的对话历史已被宿主压缩。';
const SLIM_GRANT = /(?:^|\n)\[精简快照 · 第 ([1-9]\d*) 次\](?=\r?\n|$)/;
const replayBySession = new WeakMap();
const isSeq = n => Number.isSafeInteger(n) && n >= 0;
const isBand = n => Number.isFinite(n) && n >= 0 && n <= 100;
const isTier = tier => tier === null || tier === 'reminder' || FULL.has(tier) || SLIM.has(tier);

function acceptObservation(fold, data) {
  const open = fold.open;
  if (!open || data?.version !== 1 || data.stepStartSeq !== open.startSeq || !isSeq(data.stepSeq)
      || data.stepSeq === 0 || typeof data.waterReset !== 'boolean') return false;
  if (open.stepSeq === undefined) {
    if (data.stepSeq <= fold.receiptStepSeq) return false;
    if (!fold.receiptStepSeq) fold.legacyOffset = data.stepSeq - fold.ordinal;
    open.stepSeq = fold.receiptStepSeq = data.stepSeq;
  } else if (open.stepSeq !== data.stepSeq) {
    return false;
  }
  if (data.waterReset && !open.reset) {
    fold.waterBand = 0;
    open.reset = true;
  }
  return true;
}

function recordFull(fold, text, stepSeq) {
  fold.full = { ordinal: fold.ordinal, stepSeq, text };
  fold.slim = { ordinal: fold.ordinal, stepSeq };
}

function recordSlim(fold, stepSeq, grant) {
  fold.slim = { ordinal: fold.ordinal, stepSeq };
  fold.slimGranted = Math.max(fold.slimGranted + 1, grant);
}

function foldMainAppend(fold, event) {
  if (event.surfaceOp !== 'append' || event.data?.role !== 'user') return;
  const src = event.data.source;
  const main = src?.kind === 'auto-memory' && src.channel === MAIN;
  if (src?.form !== 'snapshot' || (!main && src.kind !== 'runtime-context') || !Array.isArray(src.sections)) return;
  const sections = src.sections.filter(section => section?.name === MAIN);
  if (sections.length !== 1 || typeof sections[0].text !== 'string' || !sections[0].text.trim()) return;
  const text = sections[0].text;
  const grant = Number(SLIM_GRANT.exec(text)?.[1]);
  const slimCount = Number.isSafeInteger(grant) ? grant : 0;

  if (main && Object.hasOwn(src, 'autoMemoryDelivery')) {
    const receipt = src.autoMemoryDelivery;
    const newRebuild = receipt?.tier === 'post_compact' && receipt.compactionSeq <= fold.compactionSeq
      && receipt.compactionSeq > fold.rebuiltCompactionSeq;
    if (!receipt || !isTier(receipt.tier) || !TRIGGERS.has(receipt.trigger)
        || (receipt.waterBand !== null && !isBand(receipt.waterBand))
        || !isSeq(receipt.compactionSeq) || receipt.compactionSeq > fold.compactionSeq
        || !acceptObservation(fold, receipt)) return;
    // A retry can observe a reset without earning another full or slim grant on this step.
    if (fold.open.main && !newRebuild) return;
    fold.open.main = true;
    if (FULL.has(receipt.tier)) {
      recordFull(fold, text, receipt.stepSeq);
      if (receipt.waterBand !== null) fold.waterBand = receipt.waterBand;
      if (newRebuild) {
        fold.rebuiltCompactionSeq = receipt.compactionSeq;
      }
    } else if (SLIM.has(receipt.tier) && receipt.trigger === 'cadence') {
      recordSlim(fold, receipt.stepSeq, slimCount);
    }
    return;
  }

  // Older full and slim frames share a header. Only the fixed rebuild notice and release suffix identify them.
  // The human-input reason describes input origin and says nothing about water grants.
  if (fold.open.main || fold.receiptStepSeq) return;
  if (text.trimStart().startsWith(LEGACY_COMPACT_HEAD)) {
    recordFull(fold, text);
    fold.rebuiltCompactionSeq = fold.compactionSeq;
  } else if (slimCount && /<\/memory_system>\r?\n\[精简快照 · 第 /.test(text)) {
    recordSlim(fold, undefined, slimCount);
  } else {
    return;
  }
  fold.open.main = true;
}

function foldEvent(fold, event) {
  if (event.type === 'step/start') {
    const { turn, step } = event.data ?? {};
    fold.open = isSeq(turn) && isSeq(step) ? { startSeq: event.seq } : null;
    if (fold.open) fold.ordinal++;
  } else if (event.type === 'step/end' || event.type === 'turn/start' || event.type === 'turn/end') {
    fold.open = null;
  } else if (event.type === 'compaction/summary') {
    fold.compactionSeq = event.seq;
  } else if (fold.open && event.seq > fold.open.startSeq) {
    if (event.type === STEP_RECORD && event.ignorable === true && event.surfaceOp === undefined) {
      acceptObservation(fold, event.data);
    } else if (event.type === 'user/message') {
      foldMainAppend(fold, event);
    }
  }
}

/** Project append-only facts. A compacted full still anchors cadence even after it leaves the model surface. */
export function readDeliveryCadence(session, events) {
  const inherited = session?.inheritedEventCount ?? 0;
  if (!Array.isArray(events) || !isSeq(inherited) || !isSeq(session?.seq)
      || session.seq !== events.length || inherited > session.seq) return null;
  let fold = replayBySession.get(session);
  if (!fold || fold.cursor > events.length || fold.inherited !== inherited) {
    fold = { inherited, cursor: inherited, open: null, ordinal: 0, receiptStepSeq: 0, legacyOffset: 0,
      slimGranted: 0, compactionSeq: 0, rebuiltCompactionSeq: 0 };
    replayBySession.set(session, fold);
  }
  for (; fold.cursor < events.length; fold.cursor++) {
    const event = events[fold.cursor];
    if (event?.seq === fold.cursor) foldEvent(fold, event);
  }
  const checkpointStep = checkpoint => checkpoint?.stepSeq
    ?? (checkpoint ? Math.max(0, checkpoint.ordinal + fold.legacyOffset) : undefined);
  const openCommitted = fold.open?.stepSeq !== undefined || (!fold.receiptStepSeq && fold.open?.main === true);
  const { fullSeq: compactionSeq } = readDeliveryCompaction(session, events);
  return {
    stepStartSeq: fold.open?.startSeq ?? null,
    openCommitted,
    stepSeq: fold.receiptStepSeq || (fold.ordinal - (fold.open && !openCommitted ? 1 : 0)),
    lastFullStepSeq: checkpointStep(fold.full),
    lastFullText: fold.full?.text,
    lastSlimStepSeq: checkpointStep(fold.slim),
    slimGranted: fold.slimGranted,
    waterBand: fold.waterBand,
    compactionSeq,
    // Before the first versioned fact, preserve the historical compaction baseline used by stock hosts.
    postCompactPending: fold.receiptStepSeq > 0 && compactionSeq > fold.rebuiltCompactionSeq,
  };
}

/** Attach metadata to the final bytes selected by the renderer. The host decides if any bytes are appended. */
export function createDeliveryDraft(state, frame, text) {
  const { stepStartSeq, compactionSeq } = frame;
  const previous = state._deliveryCandidatePre;
  const sameStep = previous?.receipt.stepStartSeq === stepStartSeq;
  const replay = sameStep && previous.text === text;
  const tier = text.trim() ? (frame.tier ?? (replay ? previous.receipt.tier : null)) : null;
  const waterReset = frame.waterReset || (sameStep && previous.receipt.waterReset);
  const isFull = FULL.has(tier);
  const band = state._waterPctFired;
  const freshBand = isFull && isBand(band) && band > (frame.waterReset ? 0 : frame.priorWater);
  const waterBand = freshBand ? band : isFull && replay && !frame.waterReset ? previous.receipt.waterBand : null;
  const stepSeq = Math.max(1, Number(state._stepSeq) || frame.stepSeq);
  let trigger = frame.trigger;
  if (!tier) trigger = 'other';
  else if (!trigger && replay) trigger = previous.receipt.trigger;
  if (!trigger) {
    if (tier === 'reminder') trigger = 'reminder';
    else if (tier === 'post_compact') trigger = 'compaction';
    else if (tier === 'handoff_carry') trigger = 'handoff';
    else if (tier === 'hang_compensate') trigger = 'hang';
    else if (isFull && !frame.hadFull) trigger = 'first';
    else if ((isFull && state._lastFullStepSeq === stepSeq && frame.priorFullStep !== stepSeq)
        || (SLIM.has(tier) && state._lastSlimStepSeq === stepSeq && frame.priorSlimStep !== stepSeq)) trigger = 'cadence';
    else trigger = 'other';
  }
  const draft = { stepStartSeq, text,
    receipt: { version: 1, stepStartSeq, stepSeq, tier, trigger, waterBand, waterReset: !!waterReset, compactionSeq } };
  state._deliveryCandidatePre = draft;
  return draft;
}
