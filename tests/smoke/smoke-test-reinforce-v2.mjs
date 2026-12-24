import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  REINFORCE_SCHEMA_VERSION,
  REINFORCE_POLICY_VERSION,
  SIGNALS,
  SIGNAL_SPECS,
  canonicalJSON,
  buildReinforceEvidenceId,
  buildDedupeTuple,
  evidenceIdForEvent,
  targetKeyOf,
  normalizeReinforceEventV2,
  HALF_LIFE_DAYS,
  decayWeight,
  computeReinforceFactorV2,
  aggregateReinforceV2,
  createReinforceStore,
  appendReinforceEvidence,
  isKnownReceiptToken,
  _resetReceiptsForTest,
  observeRecallToolResult,
  computeSourceSupport,
  observeAssistantSupport,
  observeHumanAcceptanceOrCorrection,
  buildPromotionCandidates
} from "../../lib/reinforce-v2/index.js";

let passCount = 0;
let failCount = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passCount++;
    console.log("PASS " + name);
  } catch (err) {
    failCount++;
    const msg = err && err.stack ? err.stack : String(err);
    failures.push({ name, msg });
    console.error("FAIL " + name + "\n" + msg);
  }
}

function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
}

const SOURCE_TEXT = "我们这次采用多帧 zstd 流式解码配合游标续扫来恢复被压缩折叠的历史原话";
const ANSWER_GOOD = "上次已确认采用多帧 zstd 流式解码配合游标续扫的方案来恢复折叠的历史原话。";
const T0 = 1800000000000;

function makeUserEvent(text, { kind = "user", turn = 20, seq = 200, omitSource = false, sessionId } = {}) {
  const data = {
    content: [{ type: "text", text }],
    turn
  };
  if (!omitSource) data.source = { kind };
  const ev = { type: "user/message", seq, data };
  if (sessionId) ev.sessionId = sessionId;
  return ev;
}

function makeItem(idSuffix, overrides = {}) {
  return {
    sourceId: "event.checkpoint",
    itemId: "evt:" + idSuffix,
    parentId: idSuffix,
    kind: "event-checkpoint",
    embedText: SOURCE_TEXT,
    contentHash: sha256Hex(SOURCE_TEXT),
    status: "current",
    ...overrides
  };
}

function makeRawEvent(overrides = {}) {
  const signal = overrides.signal || "accepted";
  const spec = SIGNAL_SPECS[signal];
  const contentHash = overrides.contentHash || sha256Hex(SOURCE_TEXT);
  const target = {
    sourceId: "event.checkpoint",
    itemId: "evt:evt_base0001",
    parentId: "evt_base0001",
    kind: "event-checkpoint",
    scopeRef: "ws_default",
    contentHash,
    statusAtObservation: "current",
    ...(overrides.target || {})
  };
  const actor = {
    sessionRef: "sesr_default0001",
    turn: 1,
    ...(overrides.actor || {})
  };
  const proof = {
    method: spec.method,
    sourceDigest: contentHash,
    auditVersion: signal === "grounded-use" ? "support-audit-v1" : (signal === "correction" ? "human-correction-v1" : (signal === "accepted" ? "human-explicit-v1" : "source-state-v1")),
    ...(overrides.proof || {})
  };
  const base = {
    schemaVersion: REINFORCE_SCHEMA_VERSION,
    policyVersion: REINFORCE_POLICY_VERSION,
    target,
    signal,
    level: spec.level,
    reward: spec.reward,
    actor,
    proof,
    recordedAt: T0,
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => !["target", "actor", "proof"].includes(k)))
  };
  if (!base.level) base.level = spec.level;
  return base;
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

function snapshotTree(root) {
  return walkFiles(root).map((f) => ({
    rel: path.relative(root, f),
    size: fs.statSync(f).size,
    sha: sha256Hex(fs.readFileSync(f))
  }));
}

const BASE_TMP = "C:/Windows/Temp/p2-reinforce-v2-tests";
fs.mkdirSync(BASE_TMP, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(BASE_TMP, "run-"));

try {
  await check("S0 schema/constants/canonicalJSON/registry 契约", () => {
    assert.equal(REINFORCE_SCHEMA_VERSION, 2);
    assert.equal(REINFORCE_POLICY_VERSION, "reinforce_pre_v2");
    assert.deepEqual([...SIGNALS].sort(), ["accepted", "correction", "grounded-use", "retracted", "superseded"]);
    assert.equal(SIGNAL_SPECS["grounded-use"].level, "T2");
    assert.equal(SIGNAL_SPECS["grounded-use"].reward, 0.25);
    assert.equal(SIGNAL_SPECS.accepted.reward, 1);
    assert.equal(SIGNAL_SPECS.correction.reward, -1);
    assert.equal(SIGNAL_SPECS.retracted.level, "status");
    assert.equal(SIGNAL_SPECS.superseded.reward, 0);
    assert.equal(canonicalJSON({ b: 1, a: { d: 2, c: [3, { y: 1, x: 2 }] } }), "{\"a\":{\"c\":[3,{\"x\":2,\"y\":1}],\"d\":2},\"b\":1}");

    const ev = makeRawEvent();
    const tuple = buildDedupeTuple(ev);
    assert.equal(tuple.length, 7);
    assert.ok(!tuple.includes(ev.actor.callId));
    const id1 = buildReinforceEvidenceId(tuple);
    assert.match(id1, /^rnf2_[0-9a-f]{32}$/);
    assert.equal(evidenceIdForEvent({ ...ev, actor: { ...ev.actor, callId: "other-call", eventSeq: 999, nativeSeq: 888 } }), id1);

    assert.equal(normalizeReinforceEventV2(ev).ok, true);
    assert.equal(normalizeReinforceEventV2({ ...ev, level: undefined, reward: undefined }).event.reward, 1);
    assert.equal(normalizeReinforceEventV2({ ...ev, reward: 0.9999999995 }).ok, true);
    assert.equal(normalizeReinforceEventV2({ ...ev, target: { ...ev.target, contentHash: "sha256:" + ev.target.contentHash.toUpperCase() } }).event.target.contentHash, ev.target.contentHash);

    const regReject = { isKnownSource: (s) => s === "known.source" };
    const rReject = normalizeReinforceEventV2(ev, regReject);
    assert.equal(rReject.ok, false);
    assert.equal(rReject.reason, "unknown-source");
    const rAccept = normalizeReinforceEventV2({ ...ev, target: { ...ev.target, sourceId: "known.source" } }, regReject);
    assert.equal(rAccept.ok, true);

    for (const bad of [
      { ...ev, schemaVersion: 1 },
      { ...ev, policyVersion: "other" },
      { ...ev, signal: "shown" },
      { ...ev, signal: "expand" },
      { ...ev, signal: "drilldown" },
      { ...ev, reward: 99 },
      { ...ev, level: "T3", signal: "grounded-use" },
      { ...ev, evidenceId: "rnf2_nothex" },
      { ...ev, target: { ...ev.target, scopeRef: "../bad" } },
      { ...ev, target: { ...ev.target, contentHash: "short" } },
      { ...ev, target: { ...ev.target, itemId: "x".repeat(513) } },
      { ...ev, actor: { ...ev.actor, turn: -1 } },
      { ...ev, proof: { ...ev.proof, method: "wrong" } },
      { ...ev, proof: { ...ev.proof, readCoverage: 1.5 } },
      { ...ev, proof: { ...ev.proof, sourceDigest: "zz" } }
    ]) {
      assert.equal(normalizeReinforceEventV2(bad).ok, false, "should reject: " + JSON.stringify(bad).slice(0, 80));
    }
  });

  await check("S1 展示/展开不加分、100 次曝光后 1 次纠正降权至 <=0.66、reward:99 拒绝", async () => {
    const root = path.join(tmpRoot, "s1");
    const scopeRef = "ws_s1";
    const store = createReinforceStore({ root });
    try {
      const item = makeItem("s1item001");
      let lastReceipt = null;
      for (let i = 0; i < 100; i++) {
        const receipts = observeRecallToolResult({
          callId: "call-exp-" + i,
          sessionSnapshot: { sessionId: "ses-exp", turn: i, seq: i * 10 },
          resultText: SOURCE_TEXT,
          itemsReturned: [item],
          workspaceRef: scopeRef
        });
        assert.equal(receipts.length, 1);
        lastReceipt = receipts[0];
        const nullEv = observeAssistantSupport({ receipt: receipts[0], assistantText: "好的", turn: i, seq: i * 10 + 1 });
        assert.equal(nullEv, null);
      }
      assert.equal(store.stats().appended, 0);

      const uEv = makeUserEvent("不对，这条结论是错的，刚才记错了", { turn: 101, seq: 5000 });
      const corr = observeHumanAcceptanceOrCorrection({ receipts: [lastReceipt], userEvent: uEv });
      assert.equal(corr.length, 1);
      assert.equal(corr[0].signal, "correction");
      assert.equal(corr[0].level, "T-1");
      assert.equal(corr[0].reward, -1);

      const ap = await appendReinforceEvidence(store, corr[0]);
      assert.equal(ap.ok, true);
      assert.equal(store.stats().appended, 1);

      const loaded = store.load(scopeRef);
      assert.equal(loaded.events.length, 1);
      assert.equal(loaded.badLines, 0);
      const aggMap = aggregateReinforceV2(loaded.events);
      const tKey = targetKeyOf(lastReceipt.target);
      const agg = aggMap.get(tKey);
      assert.ok(agg);
      const f = computeReinforceFactorV2(agg, "current");
      assert.equal(f.neutralized, false);
      assert.ok(f.factor <= 0.66 && f.factor < 1, "expected factor <= 0.66, got " + f.factor);

      const beforeRejected = store.stats().rejected;
      const forged = makeRawEvent({ signal: "grounded-use", reward: 99, target: { scopeRef } });
      const badRes = await store.append(forged);
      assert.equal(badRes.ok, false);
      assert.equal(store.stats().appended, 1);
      assert.ok(store.stats().rejected > beforeRejected);
    } finally {
      store.dispose();
    }
  });

  await check("S2 模型自评不可伪造 (untrusted-receipt)", async () => {
    const root = path.join(tmpRoot, "s2");
    const scopeRef = "ws_s2";
    const store = createReinforceStore({ root });
    try {
      const fakeRaw = makeRawEvent({
        signal: "grounded-use",
        target: { scopeRef },
        proof: { receiptToken: "fake-token" }
      });
      const norm = normalizeReinforceEventV2(fakeRaw);
      assert.equal(norm.ok, true);
      const before = store.stats().appended;
      const res = await appendReinforceEvidence(store, fakeRaw);
      assert.equal(res.ok, false);
      assert.equal(res.reason, "untrusted-receipt");
      assert.equal(store.stats().appended, before);

      const item = makeItem("s2item001");
      const [rcpt] = observeRecallToolResult({
        callId: "c-s2",
        sessionSnapshot: { sessionId: "ses-s2", turn: 3, seq: 30 },
        resultText: SOURCE_TEXT,
        itemsReturned: [item],
        workspaceRef: scopeRef
      });
      assert.ok(isKnownReceiptToken(rcpt.receiptToken));
      const t2 = observeAssistantSupport({ receipt: rcpt, assistantText: ANSWER_GOOD, turn: 3, seq: 31 });
      assert.ok(t2 && t2.signal === "grounded-use");
      const realRes = await appendReinforceEvidence(store, t2);
      assert.equal(realRes.ok, true);
      assert.equal(store.stats().appended, 1);

      const normWithReg = normalizeReinforceEventV2(t2, { isKnownSource: () => false });
      assert.equal(normWithReg.ok, false);
      assert.equal(normWithReg.reason, "unknown-source");
    } finally {
      store.dispose();
    }
  });

  await check("S3 T2 支持度审计 3 正反例 + 不落正文且保留 receiptToken", async () => {
    const root = path.join(tmpRoot, "s3");
    const scopeRef = "ws_s3";
    const store = createReinforceStore({ root });
    try {
      const sup = computeSourceSupport(SOURCE_TEXT, ANSWER_GOOD);
      assert.ok(sup.matchedShingles >= 2, "matchedShingles=" + sup.matchedShingles);
      assert.ok(sup.coreCharsMatched >= 12, "coreCharsMatched=" + sup.coreCharsMatched);
      assert.ok(sup.precision >= 0.25, "precision=" + sup.precision);

      const item = makeItem("s3item001");
      const [rcpt] = observeRecallToolResult({
        callId: "c-s3",
        sessionSnapshot: { sessionId: "ses-s3", turn: 7, seq: 70 },
        resultText: SOURCE_TEXT,
        itemsReturned: [item],
        sourceTexts: { [item.itemId]: SOURCE_TEXT },
        workspaceRef: scopeRef
      });

      const good = observeAssistantSupport({ receipt: rcpt, assistantText: ANSWER_GOOD, turn: 7, seq: 71 });
      assert.ok(good !== null);
      assert.equal(good.reward, 0.25);
      assert.equal(good.level, "T2");
      assert.equal(good.proof.receiptToken, rcpt.receiptToken);

      assert.equal(observeAssistantSupport({ receipt: rcpt, assistantText: "好的，我知道了。", turn: 7, seq: 72 }), null);
      assert.equal(observeAssistantSupport({ receipt: rcpt, assistantText: "Node 脚本运行成功，一切正常。", turn: 7, seq: 73 }), null);

      const forgedReceipt = { ...rcpt, receiptToken: "rct_" + "0".repeat(48) };
      assert.equal(observeAssistantSupport({ receipt: forgedReceipt, assistantText: ANSWER_GOOD, turn: 7, seq: 74 }), null);
      assert.equal(observeAssistantSupport({ receipt: rcpt, assistantText: ANSWER_GOOD, turn: 9, seq: 80 }), null);
      assert.equal(observeAssistantSupport({ receipt: rcpt, assistantText: ANSWER_GOOD, turn: 7, seq: 70 }), null);

      const ap = await appendReinforceEvidence(store, good);
      assert.equal(ap.ok, true);
      const dir = path.join(root, "memory", "reinforce", "v2", "events", scopeRef);
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
      assert.equal(files.length, 1);
      const rawText = fs.readFileSync(path.join(dir, files[0]), "utf8");
      assert.ok(!rawText.includes("多帧 zstd 流式解码"), "JSONL must not contain source body text");
      assert.ok(!rawText.includes("上次已确认"), "JSONL must not contain assistant answer text");
      assert.ok(rawText.includes(rcpt.receiptToken), "JSONL must preserve receiptToken");
      const parsed = JSON.parse(rawText.trim());
      assert.equal(parsed.proof.receiptToken, rcpt.receiptToken);
    } finally {
      store.dispose();
    }
  });

  await check("S4 多会话门槛: 单会话 10 turn T2 不加 P, 跨 2 会话后 P>0 且 factor ∈ (1.0,1.05]", async () => {
    const root = path.join(tmpRoot, "s4");
    const scopeRef = "ws_s4";
    const store = createReinforceStore({ root });
    try {
      const item = makeItem("s4item001");
      for (let t = 0; t < 10; t++) {
        const [rcpt] = observeRecallToolResult({
          callId: "c-s4-a-" + t,
          sessionSnapshot: { sessionId: "ses-s4-alpha", turn: t, seq: t * 100 },
          resultText: SOURCE_TEXT,
          itemsReturned: [item],
          workspaceRef: scopeRef
        });
        const t2 = observeAssistantSupport({ receipt: rcpt, assistantText: ANSWER_GOOD, turn: t, seq: t * 100 + 1 });
        assert.ok(t2 !== null);
        const r = await appendReinforceEvidence(store, t2);
        assert.equal(r.ok, true);
      }
      const loaded1 = store.load(scopeRef);
      assert.equal(loaded1.events.length, 10);
      const agg1 = aggregateReinforceV2(loaded1.events);
      const key = targetKeyOf(item);
      const e1 = agg1.get(key);
      assert.ok(e1);
      assert.equal(e1.t2SessionCount, 1);
      assert.equal(e1.P, 0);
      assert.equal(computeReinforceFactorV2(e1, "current").factor, 1);

      const [rcpt2] = observeRecallToolResult({
        callId: "c-s4-b-0",
        sessionSnapshot: { sessionId: "ses-s4-beta", turn: 2, seq: 500 },
        resultText: SOURCE_TEXT,
        itemsReturned: [item],
        workspaceRef: scopeRef
      });
      const t2b = observeAssistantSupport({ receipt: rcpt2, assistantText: ANSWER_GOOD, turn: 2, seq: 501 });
      assert.ok(t2b !== null);
      assert.notEqual(t2b.actor.sessionRef, loaded1.events[0].actor.sessionRef);
      assert.equal((await appendReinforceEvidence(store, t2b)).ok, true);

      const loaded2 = store.load(scopeRef);
      assert.equal(loaded2.events.length, 11);
      const agg2 = aggregateReinforceV2(loaded2.events);
      const e2 = agg2.get(key);
      assert.equal(e2.t2SessionCount, 2);
      assert.ok(e2.P > 0, "P should be > 0");
      const f2 = computeReinforceFactorV2(e2, "current");
      assert.ok(f2.factor > 1.0 && f2.factor <= 1.05, "factor=" + f2.factor + " P=" + e2.P);
    } finally {
      store.dispose();
    }
  });
  await check("S5 半衰期、上限、去重与 correction veto", async () => {
    assert.deepEqual({ ...HALF_LIFE_DAYS }, { "grounded-use": 45, accepted: 120, correction: 180 });
    assert.ok(decayWeight("grounded-use", 45) >= 0.49 && decayWeight("grounded-use", 45) <= 0.51);
    assert.ok(decayWeight("grounded-use", 90) >= 0.24 && decayWeight("grounded-use", 90) <= 0.26);
    assert.ok(Math.abs(decayWeight("accepted", 120) - 0.5) < 1e-9);
    assert.ok(Math.abs(decayWeight("correction", 180) - 0.5) < 1e-9);
    assert.equal(decayWeight("retracted", 1000), 1);
    assert.equal(decayWeight("grounded-use", -10), 1);

    const root = path.join(tmpRoot, "s5");
    const store = createReinforceStore({ root });
    try {
      const scopeRef = "ws_s5";
      const nowRef = T0;
      const t3s = [0, 1, 2].map((i) => makeRawEvent({
        signal: "accepted",
        target: { scopeRef, itemId: "evt:dup00001" },
        actor: { sessionRef: "sesr_s5a", turn: 5, callId: "call-dup-" + i, eventSeq: 50 + i },
        recordedAt: nowRef
      }));
      assert.equal(new Set(t3s.map((e) => e.evidenceId || evidenceIdForEvent(e))).size, 1);
      for (const e of t3s) assert.equal((await store.append(e)).ok, true);
      const l1 = store.load(scopeRef);
      assert.equal(l1.events.length, 3);
      const a1 = aggregateReinforceV2(l1.events, { now: nowRef }).get(targetKeyOf(t3s[0].target));
      assert.equal(a1.P, 1);
      assert.equal(a1.positiveRaw, 1);
      assert.equal(computeReinforceFactorV2(a1, "current").factor, 1.12);

      const sVeto = "ws_s5_veto";
      const evT3 = makeRawEvent({ signal: "accepted", target: { scopeRef: sVeto }, actor: { sessionRef: "sesr_s5v", turn: 8 }, recordedAt: nowRef });
      const evT2 = makeRawEvent({ signal: "grounded-use", target: { scopeRef: sVeto }, actor: { sessionRef: "sesr_s5v", turn: 8 }, proof: { receiptToken: "tok_unused" }, recordedAt: nowRef });
      const evCorr = makeRawEvent({ signal: "correction", target: { scopeRef: sVeto }, actor: { sessionRef: "sesr_s5v", turn: 8 }, recordedAt: nowRef });
      for (const e of [evT3, evT2, evCorr]) assert.equal((await store.append(e)).ok, true);
      const lv = store.load(sVeto);
      assert.equal(lv.events.length, 3);
      const av = aggregateReinforceV2(lv.events, { now: nowRef }).get(targetKeyOf(evT3.target));
      assert.equal(av.P, 0);
      assert.equal(av.positiveRaw, 0);
      assert.equal(av.correctionTurns, 1);
      assert.ok(av.N > 0.99);
      assert.ok(computeReinforceFactorV2(av, "current").factor < 1);

      const sSingle = "ws_s5_single";
      const singleT3 = makeRawEvent({ signal: "accepted", target: { scopeRef: sSingle }, actor: { sessionRef: "sesr_s5one", turn: 0 }, recordedAt: nowRef });
      const as = aggregateReinforceV2([singleT3], { now: nowRef }).get(targetKeyOf(singleT3.target));
      assert.equal(as.P, 1);
      const fsSingle = computeReinforceFactorV2(as, "current");
      assert.equal(fsSingle.factor, 1.12);
      assert.ok(Math.abs(fsSingle.bonusFactor - 0.12) < 1e-9);
    } finally {
      store.dispose();
    }
  });

  await check("S6 真人来源严格门、点名归因唯一性与 perceptStage 门槛", () => {
    const mkCand = (id) => ({
      receiptToken: "rct_" + id,
      sessionRef: "sesr_" + id,
      turn: 4,
      eventSeq: 40,
      perceptStage: null,
      target: {
        sourceId: "event.checkpoint",
        itemId: id,
        kind: "event-checkpoint",
        scopeRef: "ws_s6",
        contentHash: sha256Hex("content-for-" + id),
        statusAtObservation: "current"
      }
    });

    const c1 = mkCand("evt:evt_aaa00001");
    const c2 = mkCand("evt:evt_bbb00002");
    for (const kind of ["plugin", "runtime-context", "agent-message"]) {
      assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: makeUserEvent("确认采纳这个结论", { kind }) }), []);
    }
    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: makeUserEvent("确认采纳这个结论", { omitSource: true }) }), []);
    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: makeUserEvent("确认采纳这个结论", { omitSource: true, kind: "user" }) }), []);
    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: { type: "assistant/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "确认采纳" }] } } }), []);
    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "image", text: "确认采纳" }] } } }), []);

    for (const weak of ["好", "嗯", "收到", "可以"]) {
      assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1], userEvent: makeUserEvent(weak) }), [], "weak ack must not match: " + weak);
    }

    const namedText = "确认采纳 evt_aaa00001 这条结论";
    const namedRes = observeHumanAcceptanceOrCorrection({ receipts: [c1, c2], userEvent: makeUserEvent(namedText, { turn: 11, seq: 123 }) });
    assert.equal(namedRes.length, 1);
    assert.equal(namedRes[0].signal, "accepted");
    assert.equal(namedRes[0].level, "T3");
    assert.equal(namedRes[0].reward, 1);
    assert.equal(namedRes[0].target.itemId, "evt:evt_aaa00001");
    assert.equal(namedRes[0].actor.turn, 11);
    assert.equal(namedRes[0].actor.eventSeq, 123);
    assert.equal(namedRes[0].proof.quoteHash, sha256Hex(namedText));
    assert.equal(namedRes[0].proof.auditVersion, "human-explicit-v1");
    assert.equal(namedRes[0].proof.sourceDigest, c1.target.contentHash);

    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [c1, c2], userEvent: makeUserEvent("确认采纳这条结论") }), []);

    const mentioned = { ...mkCand("evt:evt_mmm00001"), perceptStage: "mentioned" };
    assert.deepEqual(observeHumanAcceptanceOrCorrection({ receipts: [mentioned], userEvent: makeUserEvent("确认采纳这条结论") }), []);
    const acceptedStage = { ...mkCand("evt:evt_acc00001"), perceptStage: "accepted" };
    assert.equal(observeHumanAcceptanceOrCorrection({ receipts: [acceptedStage], userEvent: makeUserEvent("确认采纳这条结论") }).length, 1);

    const corrOverride = observeHumanAcceptanceOrCorrection({
      receipts: [c1],
      userEvent: makeUserEvent("确认采纳这条结论，不对，不是这条，这条结论错了")
    });
    assert.equal(corrOverride.length, 1);
    assert.equal(corrOverride[0].signal, "correction");
    assert.equal(corrOverride[0].level, "T-1");
    assert.equal(corrOverride[0].reward, -1);
    assert.equal(corrOverride[0].proof.method, "human-correction");
    assert.equal(corrOverride[0].proof.auditVersion, "human-correction-v1");

    const byHash = observeHumanAcceptanceOrCorrection({
      receipts: [c1, c2],
      userEvent: makeUserEvent("采纳这条 " + c2.target.contentHash.slice(0, 12))
    });
    assert.equal(byHash.length, 1);
    assert.equal(byHash[0].target.itemId, "evt:evt_bbb00002");

    const crossS = mkCand("evt:evt_ccc00003");
    crossS.sessionRef = "sesr_other_session";
    const crossCorr = observeHumanAcceptanceOrCorrection({
      receipts: [c1, crossS],
      userEvent: makeUserEvent("不对，不是这条，你记错了，撤回这条 " + c1.target.itemId, { sessionId: "human-sess-1" })
    });
    assert.equal(crossCorr.length, 1);
    assert.equal(crossCorr[0].actor.sessionRef, "sesr_" + sha256Hex("human-sess-1").slice(0, 32));
  });

  await check("S7 retracted / superseded 硬门 neutralized", async () => {
    const root = path.join(tmpRoot, "s7");
    const store = createReinforceStore({ root });
    try {
      const scopeRef = "ws_s7";
      const events = [];
      for (let i = 0; i < 5; i++) {
        const e = makeRawEvent({
          signal: "accepted",
          target: { scopeRef, itemId: "evt:s7item01" },
          actor: { sessionRef: "sesr_s7_" + i, turn: i },
          recordedAt: T0
        });
        assert.equal((await store.append(e)).ok, true);
        events.push(e);
      }
      const agg = aggregateReinforceV2(events).get(targetKeyOf(events[0].target));
      assert.equal(agg.P, 1);
      const baseFactor = computeReinforceFactorV2(agg, "current");
      assert.equal(baseFactor.factor, 1.12);
      assert.equal(baseFactor.neutralized, false);

      for (const st of ["retracted", "superseded"]) {
        const f = computeReinforceFactorV2(agg, st);
        assert.equal(f.factor, 1);
        assert.equal(f.bonusFactor, 0);
        assert.equal(f.positive, 0);
        assert.equal(f.negative, 0);
        assert.equal(f.neutralized, true);
        assert.ok("positiveSessions" in f && "correctionTurns" in f);
      }

      for (const sig of ["superseded", "retracted"]) {
        const stEv = makeRawEvent({
          signal: sig,
          target: { scopeRef, itemId: "evt:s7item01" },
          actor: { sessionRef: "sesr_status", turn: 99 },
          proof: { method: "source-state", auditVersion: "source-state-v1" },
          recordedAt: T0 + 1000
        });
        const n = normalizeReinforceEventV2(stEv);
        assert.equal(n.ok, true);
        assert.equal(n.event.level, "status");
        assert.equal(n.event.reward, 0);
        assert.equal((await store.append(stEv)).ok, true);
        const aggWithStatus = aggregateReinforceV2([...events, n.event]).get(targetKeyOf(stEv.target));
        assert.equal(aggWithStatus.hasStatusInvalidation, true);
        assert.equal(aggWithStatus.P, 1);
        const fCur = computeReinforceFactorV2(aggWithStatus, "current");
        assert.equal(fCur.neutralized, true);
        assert.equal(fCur.factor, 1);
        assert.equal(fCur.bonusFactor, 0);
        assert.equal(fCur.positive, 0);
        assert.equal(fCur.negative, 0);
      }
    } finally {
      store.dispose();
    }
  });

  await check("S8 独立目录隔离、坏行容错、路径越界拒绝、contentHash 隔离与 promotion 零写盘", async () => {
    const root = path.join(tmpRoot, "s8");
    let currentMs = T0;
    const store = createReinforceStore({ root, clock: () => currentMs });
    try {
      const scopeRef = "ws_s8";
      const e1 = makeRawEvent({ signal: "accepted", target: { scopeRef, itemId: "evt:s8old001", contentHash: sha256Hex("v1") }, actor: { sessionRef: "sesr_s8", turn: 1 } });
      const e2 = makeRawEvent({ signal: "correction", target: { scopeRef, itemId: "evt:s8old002", contentHash: sha256Hex("v1b") }, actor: { sessionRef: "sesr_s8", turn: 2 } });
      assert.equal((await store.append(e1)).ok, true);
      assert.equal((await store.append(e2)).ok, true);

      assert.equal(fs.existsSync(path.join(root, "memory", "evidence")), false);
      const filesNow = walkFiles(root);
      assert.ok(filesNow.length >= 1);
      const v2Base = path.resolve(root, "memory", "reinforce", "v2");
      for (const f of filesNow) assert.ok(path.resolve(f).startsWith(v2Base + path.sep), "file outside v2 namespace: " + f);

      const targetFile = filesNow[0];
      fs.appendFileSync(targetFile, "{not valid json at all\n{\"schemaVersion\":1,\"foo\":\"bar\"}\n", "utf8");
      const loaded = store.load(scopeRef);
      assert.ok(loaded.badLines >= 2, "badLines=" + loaded.badLines);
      assert.equal(loaded.events.length, 2);
      assert.equal(loaded.filesRead, 1);

      const rejectBefore = store.stats().rejected;
      const escapeRes = await store.append(makeRawEvent({ signal: "accepted", target: { scopeRef: "../escape" } }));
      assert.equal(escapeRes.ok, false);
      assert.equal(escapeRes.code, "invalid-scope-ref");
      assert.ok(store.stats().rejected > rejectBefore);
      assert.equal(fs.existsSync(path.join(root, "memory", "escape")), false);
      assert.equal(fs.existsSync(path.join(root, "memory", "reinforce", "escape")), false);
      assert.equal(fs.existsSync(path.join(root, "escape")), false);
      assert.ok(fs.existsSync(path.join(root, "memory", "reinforce")));
      const outsideFiles = walkFiles(root).filter((f) => !path.resolve(f).startsWith(v2Base + path.sep));
      assert.deepEqual(outsideFiles, []);
      assert.deepEqual(store.load("../escape").events, []);
      const missLoad = store.load("no_such_scope");
      assert.deepEqual(missLoad, { events: [], badLines: 0, filesRead: 0, expiredSkipped: 0 });

      const bigToken = makeRawEvent({
        signal: "grounded-use",
        target: { scopeRef },
        proof: { receiptToken: "rct_" + "a".repeat(17000) }
      });
      const dropBefore = store.stats().dropped;
      const bigRes = await store.append(bigToken);
      assert.equal(bigRes.ok, false);
      assert.equal(bigRes.code, "row-too-large");
      assert.equal(store.stats().dropped, dropBefore + 1);

      const sShard = "ws_s8_shard";
      for (let i = 0; i < 513; i++) {
        const e = makeRawEvent({
          signal: "accepted",
          target: { scopeRef: sShard, itemId: "evt:sharditem" },
          actor: { sessionRef: "sesr_shard", turn: i }
        });
        assert.equal((await store.append(e)).ok, true);
      }
      const shardDir = path.join(v2Base, "events", sShard);
      const dateName = new Date(currentMs).getFullYear() + "-" + String(new Date(currentMs).getMonth() + 1).padStart(2, "0") + "-" + String(new Date(currentMs).getDate()).padStart(2, "0");
      const p1Lines = fs.readFileSync(path.join(shardDir, dateName + ".jsonl"), "utf8").trim().split("\n").length;
      const p2Lines = fs.readFileSync(path.join(shardDir, dateName + ".part2.jsonl"), "utf8").trim().split("\n").length;
      assert.equal(p1Lines, 512);
      assert.equal(p2Lines, 1);
      assert.equal(store.load(sShard).events.length, 513);

      currentMs = T0 + 40 * 86400000;
      const expiredLoad = store.load(sShard, { days: 30, now: currentMs });
      assert.ok(expiredLoad.expiredSkipped >= 2);
      assert.equal(expiredLoad.events.length, 0);
      currentMs = T0;

      const eNewContent = makeRawEvent({ signal: "accepted", target: { scopeRef, itemId: "evt:s8old001", contentHash: sha256Hex("v2-changed") }, actor: { sessionRef: "sesr_s8", turn: 3 } });
      assert.equal((await store.append(eNewContent)).ok, true);
      const loadedAll = store.load(scopeRef).events;
      const newOnly = loadedAll.filter((ev) => ev.target.contentHash === sha256Hex("v2-changed"));
      assert.equal(newOnly.length, 1);
      const newAgg = aggregateReinforceV2(newOnly);
      assert.equal(newAgg.get(targetKeyOf(e1.target)), undefined);
      assert.ok(newAgg.get(targetKeyOf(eNewContent.target)));
      assert.notEqual(targetKeyOf(e1.target), targetKeyOf(eNewContent.target));

      const promoItems = [
        { itemId: "evt:bbbb2222", checkpointIndex: 2, displayText: "B 细节原文片段", contentHash: "b".repeat(64), kind: "event-checkpoint" },
        { itemId: "evt:aaaa1111", checkpointIndex: 1, displayText: "A 细节原文片段".repeat(40), contentHash: "a".repeat(64), kind: "event-checkpoint", eventId: "aaaa1111" },
        { itemId: "mem_note0001", checkpointIndex: 0, displayText: "普通笔记", contentHash: "c".repeat(64), kind: "note" }
      ];
      const beforeSnap = snapshotTree(root);
      const promos = buildPromotionCandidates({ items: promoItems, aggregates: new Map(), queryRelevant: true, maxCandidates: 3 });
      const afterSnap = snapshotTree(root);
      assert.deepEqual(afterSnap, beforeSnap);
      assert.ok(Array.isArray(promos) && promos.length >= 1);
      assert.equal(promos[0].itemId, "evt:aaaa1111");
      assert.equal(promos[0].eventId, "aaaa1111");
      assert.match(promos[0].candidateId, /^promo_[0-9a-f]{16}$/);
      assert.ok(promos[0].suggestedDraft.length <= 200);
      assert.ok(promos[0].reason.includes("显式"));
      assert.ok(promos[0].actionHint.includes("memory_event"));
      const promos2 = buildPromotionCandidates({ items: promoItems, queryRelevant: true, maxCandidates: 2 });
      assert.equal(promos2.length, 2);
      assert.equal(promos2[1].eventId, "bbbb2222");
      assert.deepEqual(buildPromotionCandidates({ items: [] }), []);
      assert.deepEqual(buildPromotionCandidates(), []);
      assert.deepEqual(snapshotTree(root), beforeSnap);
    } finally {
      store.dispose();
    }
  });
} finally {
  _resetReceiptsForTest();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  try { fs.rmdirSync(BASE_TMP); } catch {}
}

console.log("SUMMARY PASS=" + passCount + " FAIL=" + failCount);
if (failCount > 0) {
  process.exitCode = 1;
}
