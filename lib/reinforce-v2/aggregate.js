import { normalizeReinforceEventV2, targetKeyOf } from "./schema.js";
import { decayWeight } from "./policy.js";

function getBucket(map, key, target) {
  let b = map.get(key);
  if (!b) {
    b = {
      targetKey: key,
      target: { sourceId: target.sourceId, itemId: target.itemId, contentHash: target.contentHash },
      t3Sum: 0,
      nSum: 0,
      t2BySession: new Map(),
      correctionTurns: 0,
      positiveTurns: 0,
      positiveSessionsSet: new Set(),
      lastSignalAt: 0,
      hasStatusInvalidation: false
    };
    map.set(key, b);
  }
  return b;
}

export function aggregateReinforceV2(events, { now = Date.now(), registry } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const valid = [];
  const seenIds = new Set();
  if (Array.isArray(events)) {
    for (const raw of events) {
      const res = normalizeReinforceEventV2(raw, registry);
      if (!res.ok) continue;
      const ev = res.event;
      if (seenIds.has(ev.evidenceId)) continue;
      seenIds.add(ev.evidenceId);
      valid.push(ev);
    }
  }

  const byTarget = new Map();
  const groups = new Map();

  for (const ev of valid) {
    const tKey = targetKeyOf(ev.target);
    const bucket = getBucket(byTarget, tKey, ev.target);
    if (ev.recordedAt > bucket.lastSignalAt) bucket.lastSignalAt = ev.recordedAt;

    if (ev.signal === "retracted" || ev.signal === "superseded") {
      bucket.hasStatusInvalidation = true;
      continue;
    }

    const gKey = tKey + "\u0001" + ev.actor.sessionRef + "\u0001" + ev.actor.turn;
    let g = groups.get(gKey);
    if (!g) {
      g = { bucket, sessionRef: ev.actor.sessionRef, hasCorrection: false, hasAccepted: false, hasT2: false, lastRecordedAt: 0, correctionAt: 0, acceptedAt: 0, t2At: 0 };
      groups.set(gKey, g);
    }
    if (ev.recordedAt > g.lastRecordedAt) g.lastRecordedAt = ev.recordedAt;
    if (ev.signal === "correction") {
      g.hasCorrection = true;
      if (ev.recordedAt > g.correctionAt) g.correctionAt = ev.recordedAt;
    } else if (ev.signal === "accepted") {
      g.hasAccepted = true;
      if (ev.recordedAt > g.acceptedAt) g.acceptedAt = ev.recordedAt;
    } else if (ev.signal === "grounded-use") {
      g.hasT2 = true;
      if (ev.recordedAt > g.t2At) g.t2At = ev.recordedAt;
    }
  }

  for (const g of groups.values()) {
    const b = g.bucket;
    if (g.hasCorrection) {
      const ageDays = (nowMs - g.correctionAt) / 86400000;
      b.nSum += decayWeight("correction", ageDays);
      b.correctionTurns += 1;
    } else if (g.hasAccepted) {
      const ageDays = (nowMs - g.acceptedAt) / 86400000;
      b.t3Sum += decayWeight("accepted", ageDays);
      b.positiveTurns += 1;
      b.positiveSessionsSet.add(g.sessionRef);
    } else if (g.hasT2) {
      const ageDays = (nowMs - g.t2At) / 86400000;
      const w = 0.25 * decayWeight("grounded-use", ageDays);
      if (!b.t2BySession.has(g.sessionRef)) b.t2BySession.set(g.sessionRef, []);
      b.t2BySession.get(g.sessionRef).push(w);
    }
  }

  const result = new Map();
  for (const [key, b] of byTarget.entries()) {
    const t2SessionCount = b.t2BySession.size;
    let t2Sum = 0;
    for (const weights of b.t2BySession.values()) {
      if (weights.length === 0) continue;
      const sessionMean = weights.reduce((acc, w) => acc + w, 0) / weights.length;
      t2Sum += sessionMean;
    }
    if (t2SessionCount > 0) t2Sum = t2Sum / t2SessionCount;
    const positiveSessionCount = b.positiveSessionsSet.size + (t2SessionCount >= 2 ? t2SessionCount : 0);
    const P = Math.min(1, b.t3Sum + (t2SessionCount >= 2 ? t2Sum : 0));
    const N = Math.min(1, b.nSum);
    result.set(key, {
      targetKey: key,
      target: b.target,
      P,
      N,
      positiveRaw: b.t3Sum + t2Sum,
      negativeRaw: b.nSum,
      positiveSessionCount,
      t2SessionCount,
      correctionTurns: b.correctionTurns,
      lastSignalAt: b.lastSignalAt,
      hasStatusInvalidation: b.hasStatusInvalidation
    });
  }
  return result;
}
