import { createHash, randomBytes } from "node:crypto";
import {
  REINFORCE_SCHEMA_VERSION,
  REINFORCE_POLICY_VERSION,
  normalizeReinforceEventV2
} from "./schema.js";

const SCOPE_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MAX_KNOWN_TOKENS = 2000;
const MAX_RECEIPTS = 500;

const knownReceiptTokens = new Set();
const receiptStore = new Map();

const ZH_STOPWORDS = new Set([
  "的", "了", "是", "我们", "你", "你们", "可以", "需要", "进行", "这个", "那个", "以及",
  "如果", "因为", "所以", "什么", "怎么", "一个", "没有", "就是", "好的", "知道", "他们",
  "她们", "它们", "我", "他", "她", "它", "和", "与", "及", "或", "在", "于", "对", "把",
  "被", "给", "从", "到", "这", "那", "这些", "那些", "要", "会", "能", "能够", "应该",
  "也", "都", "还", "就", "很", "非常", "不", "没", "吗", "呢", "吧", "啊", "嗯", "好",
  "收到", "确认", "一下", "一种", "一些", "这样", "那样", "如何", "为什么", "已经", "还是",
  "或者", "但是", "不过", "然后", "之后", "之前", "现在", "当时", "其中", "包括", "通过",
  "对于", "关于", "相关", "问题", "情况", "时候", "方式", "方法", "东西", "事情"
]);

const ZH_STOP_LIST = [...ZH_STOPWORDS].sort((a, b) => b.length - a.length);

const EN_STOPWORDS = new Set([
  "function", "return", "import", "const", "let", "var", "export", "default", "async",
  "await", "from", "this", "that", "with", "true", "false", "null", "undefined",
  "the", "and", "for", "are", "was", "were", "have", "has", "not"
]);

const CORRECTION_RE = /不对[，,。!！\s]*不是|你记错了|记错了|搞错了|这条(结论)?(是错|不对|错了)|结论错了|这个结论有问题|撤回这条|这条不对/;
const ACCEPT_RE = /(确认采纳|采纳这条|确认这个结论|按这个方案定|就按这个结论|这条是对的|这条结论正确|记住这个结论|就是这个结论|确认无误)/;

function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function isPureStopwordPhrase(s) {
  if (ZH_STOPWORDS.has(s)) return true;
  let rest = s;
  for (const w of ZH_STOP_LIST) {
    if (!rest) break;
    rest = rest.split(w).join("");
  }
  return rest.length === 0;
}

function addHanShingles(text, out) {
  const runs = String(text).match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of runs) {
    const len = run.length;
    if (len >= 4) {
      for (let i = 0; i + 4 <= len; i += 2) {
        const sh = run.slice(i, i + 4);
        if (!isPureStopwordPhrase(sh)) out.add(sh);
      }
    } else if (len >= 2) {
      if (!isPureStopwordPhrase(run)) out.add(run);
    }
  }
}

function addLatinShingles(text, out) {
  const rawTokens = String(text).match(/[a-zA-Z_][a-zA-Z0-9_.-]{2,}/g) || [];
  const tokens = [];
  for (const tok of rawTokens) {
    const lower = tok.toLowerCase();
    if (EN_STOPWORDS.has(lower)) continue;
    tokens.push(lower);
    if (lower.length >= 3) out.add(lower);
  }
  for (let i = 0; i + 1 < tokens.length; i++) {
    const bg = tokens[i] + " " + tokens[i + 1];
    out.add(bg);
  }
}

function extractShingles(text) {
  const set = new Set();
  addHanShingles(text, set);
  addLatinShingles(text, set);
  return set;
}

function nonWsLen(s) {
  return s.replace(/\s+/g, "").length;
}

function stripShaPrefix(v) {
  return typeof v === "string" ? v.replace(/^sha256:/i, "").toLowerCase() : "";
}

export function markReceiptDelivered(receiptToken, { resultSeq, callId } = {}) {
  const stored = receiptStore.get(receiptToken);
  if (!stored) return false;
  if (callId && stored.callId && String(callId) !== String(stored.callId)) return false;
  if (Number.isInteger(resultSeq) && resultSeq < stored.eventSeq) return false;
  stored.delivered = true;
  if (Number.isInteger(resultSeq)) stored.deliverySeq = resultSeq;
  return true;
}

export function isKnownReceiptToken(token) {
  return typeof token === "string" && knownReceiptTokens.has(token);
}

export function _resetReceiptsForTest() {
  knownReceiptTokens.clear();
  receiptStore.clear();
}

export function observeRecallToolResult({ callId, sessionSnapshot, resultText, itemsReturned, sourceTexts, workspaceRef } = {}) {
  if (!sessionSnapshot || typeof sessionSnapshot !== "object") return [];
  if (typeof sessionSnapshot.sessionId !== "string" || sessionSnapshot.sessionId.trim().length === 0) return [];
  if (!Number.isInteger(sessionSnapshot.turn) || sessionSnapshot.turn < 0) return [];
  if (!Number.isInteger(sessionSnapshot.seq)) return [];
  if (!Array.isArray(itemsReturned) || itemsReturned.length === 0) return [];

  const scopeRef = (typeof workspaceRef === "string" && SCOPE_RE.test(workspaceRef))
    ? workspaceRef
    : "wsr_" + sha256Hex(String(workspaceRef || "default")).slice(0, 32);
  const sessionRef = "sesr_" + sha256Hex(String(sessionSnapshot.sessionId)).slice(0, 32);
  const resultHash = sha256Hex(String(resultText || ""));

  const receipts = [];
  for (const item of itemsReturned) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.sourceId !== "string" || item.sourceId.trim().length === 0) continue;
    if (typeof item.itemId !== "string" || item.itemId.trim().length === 0) continue;

    let contentHash = stripShaPrefix(item.contentHash);
    if (!HEX64_RE.test(contentHash)) {
      if (typeof item.embedText === "string" && item.embedText.length > 0) {
        contentHash = sha256Hex(item.embedText);
      } else {
        continue;
      }
    }

    const receiptToken = "rct_" + randomBytes(24).toString("hex");
    const sourceText = String((sourceTexts && sourceTexts[item.itemId]) || item.embedText || item.lexicalText || "").slice(0, 4000);
    const receipt = {
      receiptToken,
      callId: String(callId || ""),
      sessionRef,
      sessionId: String(sessionSnapshot.sessionId),
      turn: sessionSnapshot.turn,
      eventSeq: sessionSnapshot.seq,
      workspaceRef: scopeRef,
      scopeRef,
      sourceText,
      resultHash,
      perceptStage: item.perceptStage || item.userPerceptStage || null,
      target: {
        sourceId: item.sourceId,
        itemId: item.itemId,
        parentId: item.parentId ?? null,
        kind: item.kind || "memory",
        scopeRef,
        contentHash,
        statusAtObservation: item.status || "current"
      }
    };

    if (receiptStore.size >= MAX_RECEIPTS && !receiptStore.has(receiptToken)) {
      const oldest = receiptStore.keys().next().value;
      if (oldest !== undefined) receiptStore.delete(oldest);
    }
    receiptStore.set(receiptToken, receipt);

    if (knownReceiptTokens.size >= MAX_KNOWN_TOKENS && !knownReceiptTokens.has(receiptToken)) {
      const oldest = knownReceiptTokens.values().next().value;
      if (oldest !== undefined) knownReceiptTokens.delete(oldest);
    }
    knownReceiptTokens.add(receiptToken);

    receipts.push(receipt);
  }
  return receipts;
}

export function computeReadCoverage(sourceText, deliveredText) {
  const src = extractShingles(String(sourceText || ""));
  if (src.size === 0) return 0;
  const out = extractShingles(String(deliveredText || ""));
  let hit = 0;
  for (const sh of src) { if (out.has(sh)) hit++; }
  return Math.min(1, Math.max(0, hit / src.size));
}

export function computeSourceSupport(sourceText, answerText) {
  const sourceShingles = extractShingles(sourceText);
  const answerShingles = extractShingles(String(answerText || "").slice(0, 8000));
  let matchedShingles = 0;
  let coreCharsMatched = 0;
  for (const sh of answerShingles) {
    if (sourceShingles.has(sh)) {
      matchedShingles += 1;
      coreCharsMatched += nonWsLen(sh);
    }
  }
  const precision = matchedShingles / Math.max(1, answerShingles.size);
  return { precision, matchedShingles, coreCharsMatched };
}

export function observeAssistantSupport({ receipt, assistantText, turn, seq, strictSameTurn = false, readCoverage = null } = {}) {
  if (!receipt || typeof receipt !== "object" || !isKnownReceiptToken(receipt.receiptToken)) return null;
  if (!receiptStore.has(receipt.receiptToken)) return null;
  if (typeof assistantText !== "string" || assistantText.trim().length === 0) return null;
  if (!Number.isInteger(turn) || !Number.isInteger(seq)) return null;

  const stored = receiptStore.get(receipt.receiptToken);
  if (turn < stored.turn || turn - stored.turn > (strictSameTurn ? 0 : 1) || seq <= stored.eventSeq) return null;
  if (strictSameTurn && (stored.delivered !== true || typeof readCoverage !== "number" || !(readCoverage > 0))) return null;

  const { precision, matchedShingles, coreCharsMatched } = computeSourceSupport(stored.sourceText, assistantText);
  if (!(matchedShingles >= 2 && coreCharsMatched >= 12 && precision >= 0.25)) return null;

  const raw = {
    schemaVersion: REINFORCE_SCHEMA_VERSION,
    policyVersion: REINFORCE_POLICY_VERSION,
    target: {
      sourceId: stored.target.sourceId,
      itemId: stored.target.itemId,
      parentId: stored.target.parentId ?? null,
      kind: stored.target.kind,
      scopeRef: stored.target.scopeRef,
      contentHash: stored.target.contentHash,
      statusAtObservation: stored.target.statusAtObservation
    },
    signal: "grounded-use",
    level: "T2",
    reward: 0.25,
    actor: {
      sessionRef: stored.sessionRef,
      turn,
      eventSeq: seq,
      workspaceRef: stored.workspaceRef
    },
    proof: {
      method: "tool-result+coverage+answer-audit",
      sourceDigest: stored.target.contentHash,
      readCoverage: (typeof readCoverage === "number" && Number.isFinite(readCoverage)) ? Math.min(1, Math.max(0, readCoverage)) : 1,
      supportScore: Math.min(1, precision),
      receiptToken: stored.receiptToken,
      auditVersion: "support-audit-v1"
    },
    recordedAt: Date.now()
  };
  const norm = normalizeReinforceEventV2(raw);
  return norm.ok ? norm.event : null;
}

function extractUserText(userEvent) {
  const content = userEvent?.data?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

export function observeHumanAcceptanceOrCorrection({ receipts, userEvent } = {}) {
  if (userEvent?.type !== "user/message") return [];
  if (userEvent?.data?.source?.kind !== "user") return [];
  const text = extractUserText(userEvent);
  if (!text) return [];
  if (!Array.isArray(receipts) || receipts.length === 0) return [];

  const byKey = new Map();
  for (const r of receipts) {
    if (!r || typeof r !== "object" || !r.target) continue;
    const k = String(r.target.sourceId) + "\0" + String(r.target.itemId) + "\0" + String(r.target.contentHash);
    if (!byKey.has(k)) byKey.set(k, r);
  }
  const candidates = [...byKey.values()];
  if (candidates.length === 0) return [];

  const isCorrection = CORRECTION_RE.test(text);
  const isAccepted = !isCorrection && ACCEPT_RE.test(text);
  if (!isCorrection && !isAccepted) return [];

  const named = candidates.filter((cand) => {
    const itemId = String(cand.target.itemId || "");
    const stripped = itemId.replace(/^evt:/, "");
    const ch = String(cand.target.contentHash || "");
    return (itemId && text.includes(itemId)) ||
      (stripped && text.includes(stripped)) ||
      (ch.length >= 12 && text.includes(ch.slice(0, 12)));
  });

  let chosen = null;
  if (named.length === 1) chosen = named[0];
  else if (named.length === 0 && candidates.length === 1) chosen = candidates[0];
  else return [];

  const signal = isCorrection ? "correction" : "accepted";
  if (signal === "accepted") {
    const stage = chosen.perceptStage;
    if (stage !== null && stage !== undefined && stage !== "" && stage !== "accepted") return [];
  }

  const distinctSessions = new Set(receipts.map((r) => r && r.sessionRef).filter(Boolean));
  const sessionRef = (distinctSessions.size > 1 && userEvent.sessionId)
    ? "sesr_" + sha256Hex(String(userEvent.sessionId)).slice(0, 32)
    : (chosen.sessionRef || candidates[0].sessionRef);
  const turn = Number.isInteger(userEvent.data?.turn)
    ? userEvent.data.turn
    : (Number.isInteger(userEvent.turn) ? userEvent.turn : (chosen.turn ?? candidates[0].turn));

  const actor = { sessionRef, turn };
  if (Number.isInteger(userEvent.seq)) actor.eventSeq = userEvent.seq;
  const wsRef = chosen.workspaceRef || chosen.scopeRef || chosen.target.scopeRef;
  if (typeof wsRef === "string" && wsRef) actor.workspaceRef = wsRef;

  const proof = {
    method: signal === "accepted" ? "human-explicit" : "human-correction",
    sourceDigest: chosen.target.contentHash,
    quoteHash: sha256Hex(text),
    auditVersion: signal === "accepted" ? "human-explicit-v1" : "human-correction-v1"
  };
  if (Number.isInteger(chosen.eventSeq)) proof.originSeqs = [chosen.eventSeq];

  const raw = {
    schemaVersion: REINFORCE_SCHEMA_VERSION,
    policyVersion: REINFORCE_POLICY_VERSION,
    target: {
      sourceId: chosen.target.sourceId,
      itemId: chosen.target.itemId,
      parentId: chosen.target.parentId ?? null,
      kind: chosen.target.kind || "memory",
      scopeRef: chosen.target.scopeRef,
      contentHash: chosen.target.contentHash,
      statusAtObservation: chosen.target.statusAtObservation || "current"
    },
    signal,
    level: signal === "accepted" ? "T3" : "T-1",
    reward: signal === "accepted" ? 1 : -1,
    actor,
    proof,
    recordedAt: Date.now()
  };
  const norm = normalizeReinforceEventV2(raw);
  return norm.ok ? [norm.event] : [];
}