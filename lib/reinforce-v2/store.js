import fs from "node:fs";
import path from "node:path";
import { normalizeReinforceEventV2 } from "./schema.js";
import { isKnownReceiptToken } from "./observe.js";

const SCOPE_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const FILE_RE = /^(\d{4}-\d{2}-\d{2})(?:\.part(\d+))?\.jsonl$/;
const MAX_ROW_BYTES = 16 * 1024;
const MAX_SHARD_ROWS = 512;
const MAX_SHARD_BYTES = 1024 * 1024;
const MAX_LOAD_ROWS = 100000;

function formatLocalDate(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + day;
}

function shardName(dateStr, partIdx) {
  return partIdx === 0 ? dateStr + ".jsonl" : dateStr + ".part" + (partIdx + 1) + ".jsonl";
}

function scanFileInfo(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length === 0) return { rows: 0, bytes: 0 };
    let rows = 0;
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) rows++;
    if (buf[buf.length - 1] !== 10) rows++;
    return { rows, bytes: buf.length };
  } catch {
    return { rows: 0, bytes: 0 };
  }
}

export function createReinforceStore({ root, clock = () => Date.now() } = {}) {
  if (typeof root !== "string" || root.trim().length === 0) {
    throw new Error("invalid-root");
  }
  const baseEventsDir = path.resolve(root, "memory", "reinforce", "v2", "events");
  const resolvedRoot = path.resolve(root);
  if (baseEventsDir !== resolvedRoot && !baseEventsDir.startsWith(resolvedRoot + path.sep)) {
    throw new Error("invalid-root");
  }

  const counters = { appended: 0, rejected: 0, dropped: 0, bytesWritten: 0 };
  const fileInfoCache = new Map();
  let disposed = false;

  function resolveScopeDir(scopeRef) {
    if (typeof scopeRef !== "string" || !SCOPE_RE.test(scopeRef)) {
      throw new Error("invalid-scope-ref");
    }
    const dir = path.resolve(baseEventsDir, scopeRef);
    if (!dir.startsWith(baseEventsDir + path.sep)) {
      throw new Error("invalid-scope-ref");
    }
    return dir;
  }

  function getFileInfo(filePath) {
    let info = fileInfoCache.get(filePath);
    if (!info) {
      info = scanFileInfo(filePath);
      fileInfoCache.set(filePath, info);
    }
    return info;
  }

  function pickShardFile(dir, dateStr, rowBytes) {
    let partIdx = 0;
    for (let guard = 0; guard < 100000; guard++) {
      const filePath = path.join(dir, shardName(dateStr, partIdx));
      const info = getFileInfo(filePath);
      if (info.rows < MAX_SHARD_ROWS && (info.bytes === 0 || info.bytes + rowBytes <= MAX_SHARD_BYTES)) {
        return { filePath, info };
      }
      partIdx++;
    }
    throw new Error("shard-exhausted");
  }

  async function append(ev) {
    if (disposed) {
      counters.dropped++;
      return { ok: false, code: "disposed" };
    }
    const scopeRef = ev && ev.target && typeof ev.target === "object" ? ev.target.scopeRef : undefined;
    if (typeof scopeRef !== "string" || !SCOPE_RE.test(scopeRef)) {
      counters.rejected++;
      return { ok: false, code: "invalid-scope-ref" };
    }

    const norm = normalizeReinforceEventV2(ev);
    if (!norm.ok) {
      counters.rejected++;
      return { ok: false, code: "invalid-event", reason: norm.reason };
    }

    let dir;
    try {
      dir = resolveScopeDir(norm.event.target.scopeRef);
    } catch (e) {
      counters.rejected++;
      return { ok: false, code: e && e.message === "invalid-scope-ref" ? "invalid-scope-ref" : "invalid-path" };
    }

    const line = JSON.stringify(norm.event) + "\n";
    const rowBytes = Buffer.byteLength(line, "utf8");
    if (rowBytes > MAX_ROW_BYTES) {
      counters.dropped++;
      return { ok: false, code: "row-too-large" };
    }

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const dateStr = formatLocalDate(clock());
      const { filePath, info } = pickShardFile(dir, dateStr, rowBytes);
      await fs.promises.appendFile(filePath, line, "utf8");
      info.rows += 1;
      info.bytes += rowBytes;
      counters.appended += 1;
      counters.bytesWritten += rowBytes;
      return { ok: true, evidenceId: norm.event.evidenceId };
    } catch (e) {
      counters.dropped++;
      return { ok: false, code: "write-failed", reason: e && e.message ? String(e.message) : "write-failed" };
    }
  }

  function load(scopeRef, { days = 365, now = clock() } = {}) {
    const out = { events: [], badLines: 0, filesRead: 0, expiredSkipped: 0 };
    let dir;
    try {
      dir = resolveScopeDir(scopeRef);
    } catch {
      return out;
    }

    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return out;
    }

    const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const maxDays = Number.isFinite(Number(days)) ? Number(days) : 365;

    const candidates = [];
    for (const name of names) {
      const m = FILE_RE.exec(name);
      if (!m) continue;
      const fileDateMs = new Date(m[1] + "T00:00:00").getTime();
      const ageDays = (nowMs - fileDateMs) / 86400000;
      if (ageDays > maxDays) {
        out.expiredSkipped++;
        continue;
      }
      candidates.push(name);
    }
    candidates.sort();

    let processed = 0;
    for (const name of candidates) {
      if (processed >= MAX_LOAD_ROWS) {
        out.truncated = true;
        break;
      }
      const full = path.join(dir, name);
      let content;
      try {
        content = fs.readFileSync(full, "utf8");
      } catch {
        continue;
      }
      out.filesRead++;
      const lines = content.split("\n");
      for (const rawLine of lines) {
        if (processed >= MAX_LOAD_ROWS) {
          out.truncated = true;
          break;
        }
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        processed++;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          out.badLines++;
          continue;
        }
        const norm = normalizeReinforceEventV2(parsed);
        if (!norm.ok) {
          out.badLines++;
          continue;
        }
        out.events.push(norm.event);
      }
    }
    return out;
  }

  function stats() {
    return {
      appended: counters.appended,
      rejected: counters.rejected,
      dropped: counters.dropped,
      bytesWritten: counters.bytesWritten
    };
  }

  function dispose() {
    disposed = true;
    fileInfoCache.clear();
  }

  return { append, load, stats, dispose };
}

export async function appendReinforceEvidence(store, observation, registry) {
  try {
    if (!store || typeof store.append !== "function") {
      return { ok: false, code: "invalid-store", reason: "invalid-store" };
    }
    const norm = normalizeReinforceEventV2(observation, registry);
    if (!norm.ok) return { ok: false, reason: norm.reason, code: "invalid-event" };
    const event = norm.event;
    if (event.signal === "grounded-use" && !isKnownReceiptToken(event.proof && event.proof.receiptToken)) {
      return { ok: false, reason: "untrusted-receipt" };
    }
    return await store.append(event);
  } catch (e) {
    return { ok: false, reason: e && e.message ? String(e.message) : "store-error" };
  }
}
