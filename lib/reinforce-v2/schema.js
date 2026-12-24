import { createHash } from "node:crypto";

export const REINFORCE_SCHEMA_VERSION = 2;
export const REINFORCE_POLICY_VERSION = "reinforce_pre_v2";

export const SIGNALS = Object.freeze([
  "grounded-use",
  "accepted",
  "correction",
  "retracted",
  "superseded"
]);

export const SIGNAL_SPECS = Object.freeze({
  "grounded-use": Object.freeze({ level: "T2", reward: 0.25, method: "tool-result+coverage+answer-audit" }),
  accepted: Object.freeze({ level: "T3", reward: 1, method: "human-explicit" }),
  correction: Object.freeze({ level: "T-1", reward: -1, method: "human-correction" }),
  retracted: Object.freeze({ level: "status", reward: 0, method: "source-state" }),
  superseded: Object.freeze({ level: "status", reward: 0, method: "source-state" })
});

const SCOPE_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const EVIDENCE_ID_RE = /^rnf2_[0-9a-f]{32}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function normalizeHex64(v) {
  if (typeof v !== "string") return null;
  const stripped = v.startsWith("sha256:") ? v.slice(7) : v;
  return HEX64_RE.test(stripped.toLowerCase()) ? stripped.toLowerCase() : null;
}

export function canonicalJSON(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) return "null";
    if (value === undefined || typeof value === "function" || typeof value === "symbol") return "null";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJSON(item === undefined ? null : item)).join(",") + "]";
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function" && typeof value[k] !== "symbol").sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJSON(value[k])).join(",") + "}";
}

export function buildDedupeTuple(ev) {
  const target = ev?.target || {};
  const actor = ev?.actor || {};
  return [
    target.scopeRef,
    actor.sessionRef,
    actor.turn,
    target.sourceId,
    target.itemId,
    String(target.contentHash || "").replace(/^sha256:/i, "").toLowerCase(),
    ev?.signal
  ];
}

export function buildReinforceEvidenceId(tuple) {
  return "rnf2_" + sha256Hex("reinforce-v2\0" + canonicalJSON(tuple)).slice(0, 32);
}

export function evidenceIdForEvent(ev) {
  return buildReinforceEvidenceId(buildDedupeTuple(ev));
}

export function targetKeyOf(target) {
  const t = target || {};
  const ch = String(t.contentHash || "").replace(/^sha256:/i, "").toLowerCase();
  return String(t.sourceId) + "\0" + String(t.itemId) + "\0" + ch;
}

export function normalizeReinforceEventV2(raw, registry) {
  if (!isPlainObject(raw)) return { ok: false, reason: "invalid-event" };
  if (raw.schemaVersion !== REINFORCE_SCHEMA_VERSION) return { ok: false, reason: "invalid-schema-version" };
  const policyVersion = raw.policyVersion === undefined ? REINFORCE_POLICY_VERSION : raw.policyVersion;
  if (policyVersion !== REINFORCE_POLICY_VERSION) return { ok: false, reason: "invalid-policy-version" };

  const signal = raw.signal;
  if (typeof signal !== "string" || !SIGNALS.includes(signal)) return { ok: false, reason: "invalid-signal" };
  const spec = SIGNAL_SPECS[signal];

  if (raw.level !== undefined && raw.level !== spec.level) return { ok: false, reason: "level-mismatch" };
  if (raw.reward !== undefined) {
    if (typeof raw.reward !== "number" || !Number.isFinite(raw.reward) || Math.abs(raw.reward - spec.reward) >= 1e-9) {
      return { ok: false, reason: "reward-mismatch" };
    }
  }

  const t = raw.target;
  if (!isPlainObject(t)) return { ok: false, reason: "invalid-target" };
  if (!isNonEmptyString(t.sourceId)) return { ok: false, reason: "invalid-source-id" };
  if (registry && typeof registry.isKnownSource === "function") {
    let known = false;
    try { known = registry.isKnownSource(t.sourceId) === true; } catch { known = false; }
    if (!known) return { ok: false, reason: "unknown-source" };
  }
  if (typeof t.itemId !== "string" || t.itemId.trim().length === 0 || t.itemId.length > 512) {
    return { ok: false, reason: "invalid-item-id" };
  }
  if (!isNonEmptyString(t.kind)) return { ok: false, reason: "invalid-kind" };
  if (typeof t.scopeRef !== "string" || !SCOPE_RE.test(t.scopeRef)) return { ok: false, reason: "invalid-scope-ref" };
  const contentHash = normalizeHex64(t.contentHash);
  if (!contentHash) return { ok: false, reason: "invalid-content-hash" };
  if (!isNonEmptyString(t.statusAtObservation)) return { ok: false, reason: "invalid-status-at-observation" };
  if (t.parentId !== undefined && t.parentId !== null && typeof t.parentId !== "string") {
    return { ok: false, reason: "invalid-parent-id" };
  }

  const a = raw.actor;
  if (!isPlainObject(a)) return { ok: false, reason: "invalid-actor" };
  if (typeof a.sessionRef !== "string" || a.sessionRef.trim().length === 0 || a.sessionRef.length > 128) {
    return { ok: false, reason: "invalid-session-ref" };
  }
  if (!Number.isSafeInteger(a.turn) || a.turn < 0) return { ok: false, reason: "invalid-turn" };
  if (a.workspaceRef !== undefined && typeof a.workspaceRef !== "string") return { ok: false, reason: "invalid-workspace-ref" };
  if (a.eventSeq !== undefined && !Number.isSafeInteger(a.eventSeq)) return { ok: false, reason: "invalid-event-seq" };
  if (a.nativeSeq !== undefined && !Number.isSafeInteger(a.nativeSeq)) return { ok: false, reason: "invalid-native-seq" };
  if (a.callId !== undefined && typeof a.callId !== "string") return { ok: false, reason: "invalid-call-id" };

  const p = raw.proof;
  if (!isPlainObject(p)) return { ok: false, reason: "invalid-proof" };
  if (p.method !== spec.method) return { ok: false, reason: "invalid-proof-method" };
  const sourceDigest = normalizeHex64(p.sourceDigest);
  if (!sourceDigest) return { ok: false, reason: "invalid-source-digest" };
  if (!isNonEmptyString(p.auditVersion)) return { ok: false, reason: "invalid-audit-version" };
  if (p.readCoverage !== undefined && (typeof p.readCoverage !== "number" || !Number.isFinite(p.readCoverage) || p.readCoverage < 0 || p.readCoverage > 1)) {
    return { ok: false, reason: "invalid-read-coverage" };
  }
  if (p.supportScore !== undefined && (typeof p.supportScore !== "number" || !Number.isFinite(p.supportScore) || p.supportScore < 0 || p.supportScore > 1)) {
    return { ok: false, reason: "invalid-support-score" };
  }
  let quoteHash;
  if (p.quoteHash !== undefined) {
    quoteHash = normalizeHex64(p.quoteHash);
    if (!quoteHash) return { ok: false, reason: "invalid-quote-hash" };
  }
  if (p.originSeqs !== undefined && (!Array.isArray(p.originSeqs) || !p.originSeqs.every((n) => Number.isSafeInteger(n)))) {
    return { ok: false, reason: "invalid-origin-seqs" };
  }
  if (p.receiptToken !== undefined && !isNonEmptyString(p.receiptToken)) {
    return { ok: false, reason: "invalid-receipt-token" };
  }

  let recordedAt;
  if (raw.recordedAt === undefined) {
    recordedAt = Date.now();
  } else {
    if (typeof raw.recordedAt !== "number" || !Number.isFinite(raw.recordedAt) || !Number.isInteger(raw.recordedAt) || raw.recordedAt <= 0) {
      return { ok: false, reason: "invalid-recorded-at" };
    }
    recordedAt = raw.recordedAt;
  }

  const target = {
    sourceId: t.sourceId,
    itemId: t.itemId,
    parentId: t.parentId === undefined ? null : t.parentId,
    kind: t.kind,
    scopeRef: t.scopeRef,
    contentHash,
    statusAtObservation: t.statusAtObservation
  };
  const actor = { sessionRef: a.sessionRef, turn: a.turn };
  if (a.workspaceRef !== undefined) actor.workspaceRef = a.workspaceRef;
  if (a.eventSeq !== undefined) actor.eventSeq = a.eventSeq;
  if (a.nativeSeq !== undefined) actor.nativeSeq = a.nativeSeq;
  if (a.callId !== undefined) actor.callId = a.callId;

  const proof = { method: spec.method, sourceDigest, auditVersion: p.auditVersion };
  if (p.readCoverage !== undefined) proof.readCoverage = p.readCoverage;
  if (p.supportScore !== undefined) proof.supportScore = p.supportScore;
  if (quoteHash !== undefined) proof.quoteHash = quoteHash;
  if (p.originSeqs !== undefined) proof.originSeqs = [...p.originSeqs];
  if (p.receiptToken !== undefined) proof.receiptToken = p.receiptToken;

  const clean = {
    schemaVersion: REINFORCE_SCHEMA_VERSION,
    policyVersion,
    target,
    signal,
    level: spec.level,
    reward: spec.reward,
    actor,
    proof,
    recordedAt
  };
  if (raw.evidenceId !== undefined) {
    if (typeof raw.evidenceId !== "string" || !EVIDENCE_ID_RE.test(raw.evidenceId)) {
      return { ok: false, reason: "invalid-evidence-id" };
    }
    clean.evidenceId = raw.evidenceId;
  } else {
    clean.evidenceId = evidenceIdForEvent(clean);
  }
  return { ok: true, event: clean };
}
