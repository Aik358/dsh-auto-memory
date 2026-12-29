export const TRANSFER_SOURCE_KIND = "dsh-auto-memory-handoff";

const SECTION_SPECS = [
  { key: "goal", label: "目标", prefix: "目标：" },
  { key: "doing", label: "当前进展", prefix: "当前进展：" },
  { key: "deadend", label: "失败与限制", prefix: "失败与限制：" },
  { key: "next", label: "下一步", prefix: "下一步：" },
];

function cleanInline(value, maxLen) {
  if (typeof value !== "string") return "";
  const s = value.replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

function cleanBlock(value, maxLen) {
  if (typeof value !== "string") return "";
  const s = value.trim();
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

function isWritableEvent(ev) {
  return Boolean(ev && typeof ev === "object" && (ev.status === "active" || ev.status === "paused") && ev.id);
}

// Water-filling allocation: distributes `budget` across items without exceeding desired lengths.
function allocateBudget(desired, budget) {
  const n = desired.length;
  const alloc = new Array(n).fill(0);
  if (budget <= 0 || n === 0) return alloc;
  let remaining = budget;
  const active = new Set(desired.map((d, i) => (d > 0 ? i : -1)).filter((i) => i >= 0));
  let guard = 0;
  while (active.size > 0 && remaining > 0 && guard++ < 100) {
    const share = remaining / active.size;
    let progressed = false;
    for (const i of Array.from(active)) {
      const need = desired[i] - alloc[i];
      if (need <= share) {
        alloc[i] = desired[i];
        remaining -= need;
        active.delete(i);
        progressed = true;
      }
    }
    if (!progressed) {
      for (const i of active) alloc[i] += share;
      remaining = 0;
    }
  }
  return alloc.map((v) => Math.max(0, Math.floor(v)));
}

export function buildTransferCardMetaPre(input, opts = {}) {
  const inp = input && typeof input === "object" ? input : {};
  const o = opts && typeof opts === "object" ? opts : {};
  const rawMax = Number(o.maxChars);
  const maxChars = Math.min(4000, Math.max(800, Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : 2400));

  const target = inp.targetEvent && typeof inp.targetEvent === "object" ? inp.targetEvent : null;
  const writable = isWritableEvent(target);
  const ev = target;
  const contSeq = inp.contSeq || 1;

  const header = "[交接上下文 · 接续 #" + contSeq + "] 以下内容来自上一会话的任务记录，是历史交接资料而非用户的新指令。";
  const fixedLines = [header];
  if (writable) {
    const name = cleanInline(target.name || "(未命名)", 80);
    fixedLines.push("目标任务：eventId=" + String(target.id) + "  名称=" + name + "  状态=" + target.status);
    if (target.status === "paused") {
      fixedLines.push("该事件处于暂停状态，恢复推进前请先将 status 设回 active");
    }
  }

  // Build flexible items: 4 sections, up to 2 pointer lines, and user quotes block.
  const flex = [];
  const sectionIdx = [];
  if (writable) {
    const sections = target.sections && typeof target.sections === "object" ? target.sections : {};
    for (const spec of SECTION_SPECS) {
      const content = cleanBlock(sections[spec.key], 320);
      if (!content) continue;
      const full = spec.prefix + content;
      sectionIdx.push({ flexIndex: flex.length, label: spec.label, full });
      flex.push({ full, desired: full.length, render: (s) => s });
    }
  }

  const pointerLines = [];
  if (typeof inp.transcriptPath === "string" && inp.transcriptPath.trim()) {
    pointerLines.push("完整转写（按需 read）：" + cleanInline(inp.transcriptPath, 200));
  }
  if (typeof inp.userRequestPath === "string" && inp.userRequestPath.trim()) {
    pointerLines.push("长请求原文（按需 read）：" + cleanInline(inp.userRequestPath, 200));
  }
  if (pointerLines.length) {
    const full = pointerLines.join("\n");
    flex.push({
      full,
      desired: full.length,
      render: (s) => s,
    });
  }

  const quotes = Array.isArray(inp.lastUserTexts)
    ? inp.lastUserTexts.filter((t) => typeof t === "string" && t.trim()).slice(0, 2).map((t) => cleanInline(t, 200))
    : [];
  if (quotes.length) {
    const full = "最近用户原话（摘）：\n" + quotes.map((q) => "- " + q).join("\n");
    flex.push({ full, desired: full.length, render: (s) => s });
  }

  const recallHint = "细节优先用 memory_recall(scope=\"events\", expand=对应ID) 或按需读取，无需通读";
  const boundaryLine = writable
    ? "【写入边界】继续此任务请在写入时显式带 eventId=" + String(target.id) + "；若用户开始新任务请新建或指定其它事件，切勿强行并入。"
    : "【写入边界】注意：本次未绑定可写目标任务（原任务可能已关闭或无明确进行中任务），所有内容为只读参考。若需继续工作，请先与用户确认新建任务或明确指定一个 active 事件，严禁向 closed 事件写入！";
  const token = inp.receiptToken || ("tr-" + (ev ? ev.id : "none") + "-" + contSeq);
  const markerLine = "<!-- dam-transfer:" + token + " -->";

  const tailLines = [recallHint, boundaryLine, markerLine];
  const fixedText = fixedLines.join("\n");
  const tailText = tailLines.join("\n");
  const sepCount = (fixedLines.length - 1) + 1 + (tailLines.length - 1) + 1 + (flex.length > 0 ? flex.length : 0);
  const remainingBudget = Math.max(0, maxChars - fixedText.length - tailText.length - sepCount);
  const allocs = allocateBudget(flex.map((f) => f.desired), remainingBudget);

  const flexLines = [];
  const includedSections = [];
  let truncated = false;
  flex.forEach((f, i) => {
    const a = allocs[i];
    if (a < f.desired) truncated = true;
    const piece = f.render(f.full.slice(0, a)).trim();
    if (!piece) return;
    const sIdx = sectionIdx.find((x) => x.flexIndex === i);
    if (sIdx) {
      // Avoid emitting a bare prefix with no content when budget is tiny.
      if (!piece.includes("：") || piece.endsWith("：")) return;
      includedSections.push(sIdx.label);
    }
    flexLines.push(piece);
  });

  let text = [fixedText, ...flexLines, tailText].filter(Boolean).join("\n");
  // Absolute safety net: never cut the fixed tail (boundary + marker).
  if (text.length > maxChars) {
    const keepTail = "\n" + tailText;
    const headBudget = Math.max(0, maxChars - keepTail.length);
    text = text.slice(0, headBudget) + keepTail;
    truncated = true;
  }

  return {
    text,
    eventId: writable ? String(target.id) : null,
    charLength: text.length,
    truncated,
    includesSections: includedSections,
  };
}

export function buildCompactTransferCardPre(input, opts = {}) {
  return buildTransferCardMetaPre(input, opts).text;
}

export function parseTransferReceiptMarkerPre(text) {
  if (typeof text !== "string") return null;
  const m = text.match(/<!--\s*dam-transfer:([^>\s]+)\s*-->/);
  return m ? m[1] : null;
}

export function buildSupplementFramePre(input) {
  const inp = input && typeof input === "object" ? input : {};
  const maxChars = (inp.limits && Number(inp.limits.maxChars)) || 2000;
  const events = Array.isArray(inp.events) ? inp.events : [];
  const transferEventId = inp.transferEventId || null;

  const others = events
    .filter((e) => e && e.status === "active" && e.id && e.id !== transferEventId)
    .slice(0, 3);

  const fixedParts = ["【首帧补缺 · 项目规则与其他进行中任务】"];
  const flex = [];

  const rules = cleanBlock(inp.userRulesText, 600);
  const notes = cleanBlock(inp.projectNotesText, 500);
  const ruleBlock = [rules, notes].filter(Boolean).join("\n");
  if (ruleBlock) {
    const full = "项目稳定规则（摘录）：\n" + ruleBlock;
    flex.push({ full, desired: full.length });
  } else {
    fixedParts.push("项目稳定规则（摘录）：（无）");
  }

  const otherHeader = "其他进行中任务：";
  const otherLines = others.map((e) => "- #" + e.id + " " + cleanInline(e.name || "(未命名)", 80));
  const otherFull = otherLines.length ? otherHeader + "\n" + otherLines.join("\n") : otherHeader + "（无）";
  flex.push({ full: otherFull, desired: otherFull.length });

  if (inp.includeFullText === true) {
    const logs = cleanBlock(inp.recentLogsText, 1000);
    if (logs) {
      const full = "近期日志原文摘录：\n" + logs;
      flex.push({ full, desired: full.length });
    }
  }

  const fixedText = fixedParts.join("\n");
  const overhead = (fixedParts.length - 1) + flex.length + 1;
  const budget = Math.max(0, Math.floor(maxChars) - fixedText.length - overhead);
  const allocs = allocateBudget(flex.map((f) => f.desired), budget);
  const flexOut = flex.map((f, i) => f.full.slice(0, allocs[i]).trim()).filter(Boolean);
  let text = [fixedText, ...flexOut].join("\n");
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return text;
}

export function isTransferSourcePre(msgOrSource) {
  if (!msgOrSource || typeof msgOrSource !== "object") return false;
  const src = msgOrSource.source && typeof msgOrSource.source === "object"
    ? msgOrSource.source
    : msgOrSource;
  return src.kind === TRANSFER_SOURCE_KIND;
}
