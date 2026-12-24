import { createHash } from "node:crypto";

function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function indexAggregates(aggregates) {
  const byItemHash = new Map();
  if (aggregates instanceof Map) {
    for (const entry of aggregates.values()) {
      if (!entry || typeof entry !== "object") continue;
      const t = entry.target || {};
      if (t.itemId !== undefined && t.contentHash !== undefined) {
        byItemHash.set(String(t.itemId) + "\0" + String(t.contentHash).toLowerCase(), entry);
      }
    }
  }
  return byItemHash;
}

export function buildPromotionCandidates({ items, aggregates, queryRelevant = true, maxCandidates = 3 } = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Number.isFinite(Number(maxCandidates)) ? Math.max(0, Math.floor(Number(maxCandidates))) : 3;
  if (limit === 0) return [];
  const aggIndex = indexAggregates(aggregates);

  const ranked = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !item.itemId) continue;
    const itemKey = String(item.itemId) + "\0" + String(item.contentHash || "").toLowerCase();
    const agg = aggIndex.get(itemKey) || (aggregates instanceof Map ? aggregates.get(item.itemId) : undefined);
    const positiveRaw = Number(agg && agg.positiveRaw);
    const hasAggPos = aggregates instanceof Map && Number.isFinite(positiveRaw) && positiveRaw >= 0.5;
    const isCheckpoint = item.kind === "event-checkpoint";

    let tier = -1;
    if (isCheckpoint && (hasAggPos || queryRelevant)) tier = 0;
    else if (hasAggPos) tier = 1;
    else if (queryRelevant) tier = 2;
    if (tier < 0) continue;

    ranked.push({ tier, itemId: String(item.itemId), item });
  }

  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.itemId < b.itemId) return -1;
    if (a.itemId > b.itemId) return 1;
    return 0;
  });

  return ranked.slice(0, limit).map(({ item }) => {
    let eventId = typeof item.eventId === "string" && item.eventId ? item.eventId : "";
    if (!eventId) {
      const m = String(item.itemId).match(/^evt:([0-9a-f]{8,})/);
      eventId = m ? m[1] : "";
    }
    return {
      candidateId: "promo_" + sha256Hex(String(item.itemId) + String(item.contentHash)).slice(0, 16),
      eventId,
      checkpointIndex: item.checkpointIndex,
      itemId: item.itemId,
      contentHash: item.contentHash,
      reason: "该细节在检索中被多次验证有用，建议显式确认后写入事件摘要或日志",
      suggestedDraft: String(item.displayText || "").slice(0, 200),
      actionHint: "如需保存请显式调用 memory_event(action=append) 或 memory_log 写入，检索不会自动写入"
    };
  });
}
