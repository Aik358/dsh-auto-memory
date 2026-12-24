export const HALF_LIFE_DAYS = Object.freeze({
  "grounded-use": 45,
  accepted: 120,
  correction: 180
});

export function clamp(min, max, value) {
  return Math.min(max, Math.max(min, value));
}

export function decayWeight(signal, ageDays) {
  const halfLife = HALF_LIFE_DAYS[signal];
  if (!halfLife) return 1;
  const age = Number(ageDays);
  return Math.pow(2, -Math.max(0, Number.isFinite(age) ? age : 0) / halfLife);
}

export function computeReinforceFactorV2(aggEntry, itemStatus, { now = Date.now() } = {}) {
  void now;
  const invalidated = itemStatus === "retracted" ||
    itemStatus === "superseded" ||
    aggEntry?.hasStatusInvalidation === true;
  if (invalidated) {
    return {
      factor: 1,
      bonusFactor: 0,
      positive: 0,
      negative: 0,
      neutralized: true,
      positiveSessions: Number(aggEntry?.positiveSessionCount) || 0,
      correctionTurns: Number(aggEntry?.correctionTurns) || 0
    };
  }
  const P = Number.isFinite(Number(aggEntry?.P)) ? Number(aggEntry.P) : 0;
  const N = Number.isFinite(Number(aggEntry?.N)) ? Number(aggEntry.N) : 0;
  const factor = Math.min(1.12, Math.max(0.6, 1 + 0.12 * P - 0.35 * N));
  return {
    factor,
    bonusFactor: factor - 1,
    positive: P,
    negative: N,
    neutralized: false,
    positiveSessions: Number(aggEntry?.positiveSessionCount) || 0,
    correctionTurns: Number(aggEntry?.correctionTurns) || 0
  };
}
