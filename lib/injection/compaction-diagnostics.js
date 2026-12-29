const WINDOW_MS = 60_000;
const MAX_WRITES = 8;
const KINDS = new Set(['small-retained', 'small-removed', 'full', 'failed']);

export function createCompactionDiagnostics(write, { now = Date.now } = {}) {
  const lastSeqBySession = new WeakMap();
  const writeTimes = [];
  let lastTime = -Infinity;
  let suppressed = 0;

  return function logCompaction(session, latest) {
    let reportedSuppressed = 0;
    try {
      if (session === null || typeof session !== 'object') return;
      const seq = latest?.seq;
      if (!Number.isSafeInteger(seq) || seq < 0 || seq <= (lastSeqBySession.get(session) ?? -1)) return;
      const kind = latest.kind;
      if (!KINDS.has(kind)) return;

      // Session event sequences increase. Mark the event before checking the write budget.
      lastSeqBySession.set(session, seq);
      const timestamp = now();
      if (!Number.isFinite(timestamp)) return;
      const time = Math.max(timestamp, lastTime);
      lastTime = time;
      while (writeTimes.length > 0 && time - writeTimes[0] >= WINDOW_MS) {
        writeTimes.shift();
      }
      if (writeTimes.length === MAX_WRITES) {
        suppressed = Math.min(suppressed + 1, Number.MAX_SAFE_INTEGER);
        return;
      }

      // Reserve the slot before calling the writer, including on a failed write attempt.
      writeTimes.push(time);
      reportedSuppressed = suppressed;
      suppressed = 0;
      const suffix = reportedSuppressed > 0 ? ' suppressed=' + reportedSuppressed : '';
      const result = write('[compaction] kind=' + kind + suffix);
      if (result !== undefined) void Promise.resolve(result).catch(() => {});
    } catch {
      suppressed = Math.min(suppressed + reportedSuppressed, Number.MAX_SAFE_INTEGER);
    }
  };
}
