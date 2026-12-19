/**
 * Editorial Ledger Workbench — EventView 的 iframe 单一真源。
 * 修改下列模板后运行 node tools/gen-ev4-blocks.mjs，再用 --check-inline 核验。
 * 宿主只传列表投影和当前选择的详情。每个窗口只接收对端的 dam-ev4 消息。
 * 界面只用 textContent 呈现外部文本，原始检查点正文按需展开。
 */
export const EV4_PROTO_HEAD = "<!doctype html>\n<html lang=\"zh-CN\" data-theme=\"light\" data-theme-mode=\"auto\" data-fs=\"1\"><head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content\">\n<meta name=\"color-scheme\" content=\"light dark\">\n<meta name=\"theme-color\" media=\"(prefers-color-scheme: light)\" content=\"#F6F7F9\" id=\"meta-theme\">\n<title>事件视图</title>"

/** L8：主题预置脚本（localStorage 读 wbEvt.theme） */
export const EV4_PROTO_THEME_SCRIPT = "<script>(function(){try{var R=document.documentElement;var m=localStorage.getItem(\"wbEvt.theme\");if(m!==\"light\"&&m!==\"dark\")m=\"auto\";var d=m===\"dark\"||(m===\"auto\"&&window.matchMedia(\"(prefers-color-scheme: dark)\").matches);R.dataset.theme=d?\"dark\":\"light\";R.dataset.themeMode=m;var f=localStorage.getItem(\"wbEvt.fontScale\");R.dataset.fs=(f===\"0\"||f===\"1\"||f===\"2\")?f:\"1\";}catch(e){}})();</script>"

export const EV4_PROTO_CSS = String.raw`<style>
:root {
  color-scheme: light;
  --bg: #f6f7f9;
  --bg2: #eff2f6;
  --card: #ffffff;
  --card2: #fafbfd;
  --card3: #f1f4f8;
  --ink: #111827;
  --ink2: #374151;
  --ink3: #4b5563;
  --muted: #64748b;
  --line: #e2e6ee;
  --line2: #eceff5;
  --line3: #f3f5f9;
  --accent: #2563eb;
  --accent-soft: #eef4ff;
  --accent-line: #cbddfb;
  --accent-ink: #1d4ed8;
  --active: #b45309;
  --active-soft: #fef3e2;
  --active-line: #f5d5a7;
  --danger: #b91c1c;
  --danger-soft: #fef2f2;
  --danger-line: #fecaca;
  --done: #047857;
  --done-soft: #ecfdf5;
  --done-line: #a7f3d0;
  --paused: #475569;
  --paused-soft: #f1f5f9;
  --paused-line: #cbd5e1;
  --unknown: #64748b;
  --unknown-soft: #f3f4f6;
  --unknown-line: #e5e7eb;
  --sh1: 0 1px 2px rgba(16, 24, 40, 0.035);
  --scrim: rgba(12, 16, 24, 0.35);
  --dur-quick: 150ms;
  --dur-fast: 220ms;
  --ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1);
  --tr-title: -0.015em;
  --tr-body: 0em;
  --tr-small: 0.015em;
  --rail-w: 288px;
  --detail-w: 420px;
  --mid-w: 380px;
  --r1: 6px;
  --pad: 16px;
  /* 字号刻度（全部 rem，跟用户/系统字号走；最小档用 max() 兜住 11px 可读下限） */
  --fs-body: 0.9375rem; /* 15px */
  --fs-sm: 0.875rem; /* 14px */
  --fs-xs: 0.8125rem; /* 13px */
  --fs-2xs: max(11px, 0.6875rem); /* ≥11px */
  --fs-title: 1.0625rem; /* 17px */
  --fs-h: 1.1875rem; /* 19px */
  --lh-tight: 1.32;
  --lh-body: 1.62;
}
html[data-fs="0"] {
  font-size: 15px;
}
html[data-fs="1"] {
  font-size: 16px;
}
html[data-fs="2"] {
  font-size: 17.5px;
}
html[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0d1117;
  --bg2: #11161f;
  --card: #161c26;
  --card2: #1b2230;
  --card3: #121822;
  --ink: #e6ecf5;
  --ink2: #bcc6d6;
  --ink3: #95a3b8;
  --muted: #8494aa;
  --line: #252e3d;
  --line2: #1d2533;
  --line3: #18202d;
  --accent: #60a5fa;
  --accent-soft: rgba(96, 165, 250, 0.14);
  --accent-line: rgba(96, 165, 250, 0.3);
  --accent-ink: #93c5fd;
  --active: #fbbf24;
  --active-soft: rgba(251, 191, 36, 0.14);
  --active-line: rgba(251, 191, 36, 0.28);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.14);
  --danger-line: rgba(248, 113, 113, 0.28);
  --done: #34d399;
  --done-soft: rgba(52, 211, 153, 0.14);
  --done-line: rgba(52, 211, 153, 0.28);
  --paused: #94a3b8;
  --paused-soft: rgba(148, 163, 184, 0.14);
  --paused-line: rgba(148, 163, 184, 0.28);
  --unknown: #94a3b8;
  --unknown-soft: rgba(148, 163, 184, 0.1);
  --unknown-line: rgba(148, 163, 184, 0.22);
  --sh1: none;
  --scrim: rgba(0, 0, 0, 0.55);
}
/* ---------- 3. 基础 ---------- */
* {
  box-sizing: border-box;
}
html,
body {
  height: 100%;
}
html {
  -webkit-tap-highlight-color: transparent;
  -webkit-text-size-adjust: 100%;
}
body {
  margin: 0;
  height: 100dvh;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
  color: var(--ink);
  font-family:
    Inter, "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  letter-spacing: var(--tr-body);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  font-variant-numeric: tabular-nums;
  transition:
    background-color var(--dur-fast) var(--ease-smooth-out),
    color var(--dur-fast) var(--ease-smooth-out);
}
.mono {
  font-family:
    ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Consolas,
    "Liberation Mono", monospace;
  font-feature-settings: "liga" 0;
}
button {
  font: inherit;
  color: inherit;
}
input {
  font: inherit;
}
::selection {
  background: var(--accent-soft);
  color: var(--accent-ink);
}

[hidden] {
  display: none !important;
}
button,
input {
  appearance: none;
  background: none;
  border: 0;
  min-width: 0;
  padding: 0;
  color: inherit;
}
button,
summary {
  cursor: pointer;
  touch-action: manipulation;
}
button:disabled {
  cursor: default;
  color: var(--muted);
}
button:focus-visible,
summary:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
svg {
  flex: none;
  vertical-align: middle;
}
h2,
h3,
h4,
p {
  margin: 0;
}
h2,
h3 {
  font-size: var(--fs-title);
  font-weight: 660;
  letter-spacing: var(--tr-title);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
h4 {
  font-size: var(--fs-xs);
  font-weight: 660;
  line-height: 1.6;
}
.flex {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
}
.truncate {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  min-width: 0;
}
.icon-btn {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  flex: none;
  color: var(--ink3);
  border-radius: 6px;
  width: 30px;
  height: 30px;
}
.icon-btn:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent-ink);
}
.topbar {
  background: var(--card);
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 8px 16px;
  align-items: center;
  flex-wrap: wrap;
  min-height: 52px;
  padding: 8px 16px;
  flex: none;
}
.brand {
  font-weight: 700;
  letter-spacing: var(--tr-title);
  white-space: nowrap;
}
.vswitch,
.controls,
.fsctl,
.chips,
.tab,
.now-title,
.action,
.pills {
  display: flex;
  align-items: center;
}
.vswitch,
.fsctl {
  gap: 2px;
  background: var(--bg2);
  padding: 3px;
  border-radius: 8px;
}
.tab,
.fsctl button {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-weight: 550;
  white-space: nowrap;
  justify-content: center;
  font-size: var(--fs-xs);
  color: var(--ink3);
  padding: 4px 10px;
  border-radius: 6px;
  min-height: 28px;
}
.tab:hover,
.fsctl button:hover {
  color: var(--ink);
}
.tab.on,
.fsctl button[aria-pressed="true"] {
  background: var(--card);
  box-shadow: var(--sh1);
  color: var(--accent-ink);
}
.fsctl button {
  min-width: 27px;
  padding: 2px 5px;
  font-family: Inter, system-ui, sans-serif;
}
.fsctl .a0 {
  font-size: 12px;
}
.fsctl .a2 {
  font-size: 15px;
}
.controls {
  margin-left: auto;
  gap: 6px;
}
.chips {
  gap: 4px 12px;
  flex-wrap: wrap;
  color: var(--ink3);
  font-size: var(--fs-2xs);
}
.chip {
  white-space: nowrap;
}
.chip b {
  color: var(--ink2);
  font-size: var(--fs-xs);
  font-weight: 650;
}
#nav-rail,
.scrim {
  display: none;
}
#dtoggle[aria-expanded="true"] {
  color: var(--accent-ink);
  background: var(--accent-soft);
}
#toast {
  position: fixed;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(90%, 470px);
  width: max-content;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--ink);
  color: var(--card);
  font-size: var(--fs-xs);
  z-index: 100;
  pointer-events: none;
}
#toast:empty {
  display: none;
}
/* ---------- 5. 三栏骨架 ---------- */
.layout {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: grid;
  grid-template-columns: var(--rail-w) minmax(0, 1fr) var(--detail-w);
}
.col {
  overflow: auto;
  min-width: 0;
  min-height: 0;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--line) transparent;
}
.col::-webkit-scrollbar {
  width: 9px;
  height: 9px;
}
.col::-webkit-scrollbar-thumb {
  background: var(--line);
  border-radius: 9px;
  border: 2px solid transparent;
  background-clip: content-box;
}
.col::-webkit-scrollbar-thumb:hover {
  background: var(--muted);
  background-clip: content-box;
}
.col::-webkit-scrollbar-track {
  background: transparent;
}

/* ---------- 6. 左轨：时间轴（v4 重做） ---------- */
.rail {
  border-right: 1px solid var(--line);
  position: relative;
  background: var(--bg2);
  scroll-behavior: auto;
}
.rail-top {
  position: sticky;
  top: 0;
  z-index: 9;
  min-height: 56px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  flex-wrap: wrap;
  background: var(--card2);
  border-bottom: 1px solid var(--line2);
}
.rail-h {
  margin: 0;
  font-size: var(--fs-2xs);
  color: var(--muted);
  letter-spacing: 0.1em;
  text-transform: uppercase;
  font-weight: 680;
  white-space: nowrap;
}
.rail-hint {
  margin-left: auto;
  font-size: var(--fs-2xs);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.scalectl {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--card);
  overflow: hidden;
  flex: none;
}
.scalectl button {
  appearance: none;
  border: 0;
  background: none;
  font-size: var(--fs-2xs);
  color: var(--ink3);
  padding: 2px 6px;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
  transition:
    background-color var(--dur-quick) var(--ease-smooth-out),
    color var(--dur-quick) var(--ease-smooth-out);
}
.scalectl button + button {
  border-left: 1px solid var(--line2);
}
.scalectl button.on {
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-weight: 640;
}
.scalectl button:hover {
  color: var(--ink);
}
.scalectl button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.rail-body {
  padding: 6px 10px 88px 14px;
  position: relative;
}
.axis {
  position: relative;
  padding-left: 15px;
}
/* 主轴：从「最早」那条开始，到「今天」锚点结束 */
.axis:before {
  content: "";
  position: absolute;
  left: 4px;
  top: 6px;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  background: linear-gradient(
    180deg,
    var(--line) 0%,
    var(--line) calc(100% - 70px),
    var(--accent-line) 100%
  );
}

/* 月份 sticky 分隔：整月概览 + 日密度迷你柱状 */
.msep {
  position: sticky;
  top: 56px;
  z-index: 8;
  margin: 10px 0 6px;
  padding: 7px 8px 8px;
  border-radius: var(--r1);
  background: var(--card2);
  border: 1px solid var(--line2);
  box-shadow: var(--sh1);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
}
.msep .mlabel {
  font-size: var(--fs-2xs);
  font-weight: 700;
  color: var(--ink2);
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.msep .mcount {
  font-size: var(--fs-2xs);
  color: var(--muted);
  white-space: nowrap;
}
/* 日密度柱：31 根细柱，高度 ∝ 当天事件数 */
.mdens {
  display: flex;
  align-items: flex-end;
  gap: 1px;
  height: 14px;
  margin-left: auto;
  flex: none;
}
.mdens i {
  display: block;
  flex: none;
  width: 3px;
  border-radius: 1px;
  background: var(--accent);
  opacity: 0.34;
  min-height: 1px;
}
.mdens i.hi {
  opacity: 0.85;
}
.mdens i.empty {
  background: var(--line);
  opacity: 1;
}

/* 天分隔 */
.dsep {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 9px 0 3px;
  padding: 0 4px;
  font-size: var(--fs-2xs);
  color: var(--muted);
}
.dsep .dl {
  font-weight: 680;
  color: var(--ink3);
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}
.dsep .dw {
  color: var(--muted);
}
.dsep .dc {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.dsep .dbar {
  display: block;
  height: 3px;
  border-radius: 2px;
  background: var(--accent);
  opacity: 0.3;
  max-width: 96px;
  flex: none;
}
.dsep .dline {
  flex: 1;
  height: 1px;
  background: var(--line2);
}

/* 事件刻度 */
.tick {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  width: 100%;
  text-align: left;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
  border-radius: var(--r1);
  padding: 5px 6px 5px 2px;
  margin: 0 0 1px;
  transition: background-color var(--dur-quick) var(--ease-smooth-out);
}
.tick .tdot {
  position: absolute;
  left: -15px;
  top: 11px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--card);
  border: 1.5px solid var(--line);
  transition:
    border-color var(--dur-quick) var(--ease-smooth-out),
    box-shadow var(--dur-quick) var(--ease-smooth-out),
    transform var(--dur-quick) var(--ease-smooth-out);
}
.tick.s-done .tdot {
  border-color: var(--done);
}
.tick.s-active .tdot {
  border-color: var(--active);
  background: var(--active);
}
.tick.s-paused .tdot {
  border-color: var(--paused);
}
.tick.s-unknown .tdot {
  border-color: var(--line);
}
.tick .ttime {
  flex: none;
  font-size: var(--fs-2xs);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  padding-top: 1px;
  width: 3.1em;
}
.tick .tlabel {
  min-width: 0;
  flex: 1;
  display: block;
}
.tick .tlabel b {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: var(--fs-xs);
  font-weight: 520;
  line-height: 1.4;
  color: var(--ink2);
  letter-spacing: var(--tr-small);
  transition: color var(--dur-quick) var(--ease-smooth-out);
}
.tick .tlabel i {
  display: block;
  font-style: normal;
  font-size: var(--fs-2xs);
  color: var(--muted);
  margin-top: 1px;
  line-height: 1.3;
}
.tick:hover {
  background: var(--card);
}
.tick:hover .tlabel b {
  color: var(--ink);
}
.tick:hover .tdot {
  border-color: var(--accent);
  transform: scale(1.15);
}
.tick.on {
  background: var(--accent-soft);
}
.tick.on .tlabel b {
  color: var(--accent-ink);
  font-weight: 640;
}
.tick.on .tdot {
  background: var(--accent);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
}
.tick.in-view {
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}
.tick:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
/* 空档断开：>2h 在轨道上真断开（不只右栏提示） */
.rbreak {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 2px 0 2px 0;
  padding: 0 2px;
  height: 15px;
}
.rbreak:before {
  content: "";
  position: absolute;
  left: -11px;
  top: 0;
  bottom: 0;
  width: 0;
  border-left: 1px dashed var(--active-line);
}
.rbreak span {
  font-size: var(--fs-2xs);
  color: var(--active);
  background: var(--active-soft);
  border: 1px dashed var(--active-line);
  border-radius: 5px;
  padding: 0 5px;
  white-space: nowrap;
  line-height: 1.5;
  letter-spacing: 0.01em;
}
.rbreak .rline {
  flex: 1;
  border-top: 1px dashed var(--line);
}

/* 今天锚点：贴在轨道底部 */
.rail-today {
  position: sticky;
  bottom: 0;
  z-index: 8;
  margin-top: 10px;
  padding: 7px 10px 9px;
  width: 100%;
  background: var(--bg2);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--fs-2xs);
  color: var(--ink3);
}
.rail-today .tdot2 {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
  flex: none;
  margin-left: -4px;
}
.rail-today b {
  color: var(--ink2);
  font-weight: 660;
}
.rail-today .tl {
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--accent-line), transparent);
}

.mdens {
  min-width: 0;
  flex: 1;
}
.mdens i {
  flex: 1;
  min-width: 0;
}
.tick > svg {
  color: var(--active);
  width: 14px;
}
.rail-body {
  padding-bottom: 0;
}
.rail-hint {
  font-size: var(--fs-2xs);
  color: var(--ink3);
}
.rail-today:hover {
  color: var(--accent-ink);
}
.badge {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  line-height: 1.45;
  max-width: 100%;
  overflow-wrap: anywhere;
  padding: 2px 7px;
  color: var(--ink3);
  background: var(--card3);
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: var(--fs-2xs);
  font-weight: 560;
}
.badge.active,
.badge.mentioned,
.badge.unarchived,
.badge.fallback {
  color: var(--active);
  background: var(--active-soft);
  border-color: var(--active-line);
}
.badge.done,
.badge.full,
.badge.kept,
.badge.accepted {
  color: var(--done);
  background: var(--done-soft);
  border-color: var(--done-line);
}
.badge.paused,
.badge.retired,
.badge.retrieved {
  color: var(--paused);
  background: var(--paused-soft);
  border-color: var(--paused-line);
}
.badge.blocked,
.badge.broken {
  color: var(--danger);
  background: var(--danger-soft);
  border-color: var(--danger-line);
}
.badge.unknown {
  color: var(--ink3);
  background: var(--unknown-soft);
  border-color: var(--unknown-line);
}
.badge.skill,
.badge.used,
.badge.open,
.badge.delivered {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-line);
}
.badge.used {
  border-color: var(--accent);
  font-weight: 700;
}
.badge.loading:before {
  content: "";
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1px solid var(--line);
  border-top-color: var(--accent);
  animation: spin 900ms linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.badge.full:before,
.focus-card > strong:before {
  content: "";
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.mid {
  position: relative;
  scroll-padding-top: 150px;
  overflow-anchor: none;
}
#now {
  padding: 12px var(--pad) 6px;
}
#now > .flex {
  margin-bottom: 6px;
}
.now-title {
  gap: 6px;
  font-weight: 660;
  font-size: var(--fs-sm);
  margin-right: 4px;
  padding: 3px 0;
}
.now-title svg:first-child {
  color: var(--accent);
}
.now-title[aria-expanded="false"] svg:last-child,
.cp-head[aria-expanded="false"] svg,
.track:not([open]) .track-header svg {
  transform: rotate(-90deg);
}
.focus-card {
  display: grid;
  grid-template-columns: 1.3fr 1fr 1fr;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 8px;
  margin: 4px 0;
  padding: 7px 10px;
  font-size: var(--fs-xs);
}
.focus-card > strong {
  font-weight: 580;
}
.focus-card > strong:before {
  margin-right: 7px;
  vertical-align: 2px;
  background: var(--active);
}
.focus-card.s-paused > strong:before {
  background: var(--paused);
}
.focus-card .signal:only-of-type {
  grid-column: span 2;
}
.signal {
  display: flex;
  align-items: baseline;
  min-width: 0;
  gap: 7px;
  border-left: 2px solid;
  padding-left: 8px;
  color: var(--ink2);
}
.signal strong {
  flex: none;
  font-weight: 610;
  font-size: var(--fs-2xs);
}
.signal.blocker {
  border-color: var(--danger);
}
.signal.blocker strong {
  color: var(--danger);
}
.signal.next,
.signal.outcomes {
  border-color: var(--done);
}
.signal.next strong,
.signal.outcomes strong {
  color: var(--done);
}
.mid-top {
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--bg);
  padding: 10px var(--pad);
  border-bottom: 1px solid var(--line);
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line);
  background: var(--card);
  border-radius: 8px;
  padding: 3px 5px 3px 11px;
  color: var(--ink3);
}
.toolbar:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-line);
}
#q {
  flex: 1;
  min-width: 0;
  line-height: 1.6;
  color: var(--ink);
  font-size: var(--fs-sm);
  outline: none;
}
#q::placeholder {
  color: var(--ink3);
}
.cnt {
  font-size: var(--fs-2xs);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
#filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 8px;
}
.pills {
  flex-wrap: wrap;
  gap: 2px;
}
.pill {
  padding: 3px 7px;
  font-size: var(--fs-2xs);
  font-weight: 540;
  line-height: 1.6;
  color: var(--ink3);
  border-radius: 20px;
  border: 1px solid transparent;
  overflow-wrap: anywhere;
}
.pill:hover {
  color: var(--ink);
  background: var(--bg2);
}
.pill[aria-pressed="true"] {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-line);
}
#mid-body {
  padding: 12px var(--pad) 32px;
}
.card,
.track,
.lanes {
  display: block;
  background: var(--card);
  border: 1px solid var(--line);
  box-shadow: var(--sh1);
  border-radius: 10px;
  padding: 14px 16px;
  width: 100%;
  text-align: left;
  margin: 0 0 10px;
  overflow-wrap: anywhere;
}
.card {
  transition: border-color var(--dur-quick) ease;
  font-size: var(--fs-xs);
}
.card h3 {
  margin: 7px 0 4px;
  line-height: 1.44;
}
.card .summary {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--ink2);
  line-height: 1.65;
}
.card .signal {
  margin-top: 7px;
}
.card .kind,
.card-foot,
.skills {
  font-size: var(--fs-2xs);
  color: var(--ink3);
}
.card-foot {
  padding-top: 9px;
  margin-top: 10px;
  border-top: 1px solid var(--line2);
}
.card-foot .truncate {
  flex: 1;
}
.date {
  margin-left: auto;
  font-size: var(--fs-2xs);
  color: var(--ink3);
}
.skills {
  margin-top: 9px;
}
.card:hover,
.focus-card:hover {
  border-color: var(--accent-line);
  background: var(--card2);
}
.card.on,
.focus-card.on {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-line);
}
.action {
  gap: 6px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  border: 1px solid var(--accent-line);
  padding: 6px 12px;
  border-radius: 7px;
  font-size: var(--fs-xs);
  margin: 0 auto 12px;
  justify-content: center;
}
.action:hover {
  border-color: var(--accent);
}
div.empty, p.empty {
  text-align: center;
  padding: 34px 12px;
  color: var(--ink3);
}
.empty h3 {
  margin-bottom: 14px;
}

.track {
  padding: 0;
}
.track-header {
  display: block;
  list-style: none;
  padding: 12px 14px;
  border-radius: 10px;
}
.track-header:hover {
  background: var(--card2);
}
.track-header h3 {
  font-size: var(--fs-sm);
}
.track-header .date {
  color: var(--ink2);
  font-size: var(--fs-xs);
}
.meter {
  display: block;
  height: 6px;
  width: 100%;
  margin: 9px 0 10px;
  border-radius: 8px;
  accent-color: var(--done);
  appearance: none;
  overflow: hidden;
  border: none;
}
.meter::-webkit-progress-bar {
  background: var(--bg2);
}
.meter::-webkit-progress-value {
  background: var(--done);
  border-radius: 8px;
}
.stages {
  border-top: 1px solid var(--line);
}
.stage {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  text-align: left;
  width: 100%;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line2);
  font-size: var(--fs-xs);
}
.stage:last-child {
  border: 0;
  border-radius: 0 0 10px 10px;
}
.stage .mono {
  color: var(--muted);
  font-size: var(--fs-2xs);
}
.stage-title {
  flex: 1;
  min-width: 7em;
  font-weight: 560;
  overflow-wrap: anywhere;
}
.stage svg {
  color: var(--danger);
}
.stage:hover,
.stage.on {
  background: var(--accent-soft);
  color: var(--accent-ink);
}
.stages .more {
  margin: 6px 12px;
}
/* ---------- 9. 泳道 / 甘特 ---------- */
.lanes {
  padding: 0 0 64px;
}
.lanes-bar {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  margin: 2px 0 9px;
  font-size: var(--fs-2xs);
  color: var(--muted);
  line-height: 1.5;
}
.lanes-bar b {
  color: var(--ink2);
  font-weight: 660;
  font-size: var(--fs-xs);
}
.lanes-bar .sl {
  color: var(--muted);
}
.lgrid {
  position: relative;
  max-width: none;
}
.axis-row {
  display: grid;
  grid-template-columns: minmax(90px, 32%) minmax(0, 1fr);
  gap: 10px;
  padding: 4px 0 6px;
  position: sticky;
  top: 0;
  z-index: 6;
  background: linear-gradient(
    180deg,
    var(--bg) 78%,
    color-mix(in srgb, var(--bg) 0%, transparent)
  );
}
.axis-ticks {
  position: relative;
  height: 16px;
}
.axis-tick {
  position: absolute;
  top: 0;
  font-size: var(--fs-2xs);
  color: var(--muted);
  transform: translateX(-50%);
  white-space: nowrap;
  letter-spacing: var(--tr-small);
}
/* 首尾刻度贴边对齐，避免被中栏裁掉（真实浏览器实测 10/… 曾溢出） */
.axis-tick:first-child {
  transform: none;
}
.axis-tick:last-of-type {
  transform: translateX(-100%);
}
.axis-rule {
  position: absolute;
  left: 0;
  right: 0;
  top: 15px;
  border-top: 1px solid var(--line);
}
.lrow {
  display: grid;
  grid-template-columns: minmax(90px, 32%) minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  min-height: 38px;
  border-radius: 6px;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color var(--dur-quick) var(--ease-smooth-out);
}
.lrow:hover {
  background: var(--card3);
}
.lrow.on {
  background: var(--accent-soft);
}
.lrow:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.lname {
  font-size: var(--fs-2xs);
  color: var(--ink2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-left: 2px;
}
.lname i {
  font-style: normal;
  color: var(--muted);
  font-size: var(--fs-2xs);
  margin-left: 5px;
}
.ltrack {
  position: relative;
  height: 28px;
  border-left: 1px solid var(--line2);
}
.ltrack:after {
  content: "";
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  border-right: 1px solid var(--line3);
}
.lvline {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px dashed var(--line2);
  pointer-events: none;
}
.lline {
  position: absolute;
  top: 15px;
  height: 1px;
  background: var(--line);
}
.lseg {
  position: absolute;
  top: 10px;
  height: 8px;
  border-radius: 4px;
  background: var(--unknown);
  min-width: 10px;
  transition: filter var(--dur-quick) var(--ease-smooth-out);
}
.lrow:hover .lseg {
  filter: saturate(1.15) brightness(0.98);
}
.lrow.s-done .lseg {
  background: linear-gradient(
    90deg,
    var(--done),
    color-mix(in srgb, var(--done) 60%, var(--card))
  );
}
.lrow.s-active .lseg {
  background: linear-gradient(
    90deg,
    var(--active),
    color-mix(in srgb, var(--active) 60%, var(--card))
  );
}
.lrow.s-unknown .lseg {
  background: var(--unknown);
}
.lrow.s-paused .lseg {
  background: linear-gradient(
    90deg,
    var(--paused),
    color-mix(in srgb, var(--paused) 60%, var(--card))
  );
}
.lpt {
  position: absolute;
  top: 12.5px;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--card);
  box-shadow: 0 0 0 1px var(--muted);
  transform: translateX(-1.5px);
}
.lpt-single {
  position: absolute;
  top: 10px;
  width: 7px;
  height: 7px;
  margin-left: -3.5px;
  background: var(--card);
  box-shadow: 0 0 0 1.5px var(--unknown);
  border-radius: 50%;
}
.lrow.s-done .lpt-single {
  background: var(--done);
}
.lrow.s-active .lpt-single {
  background: var(--active);
}
.lrow.s-paused .lpt-single {
  background: var(--paused);
}
.lbrk {
  position: absolute;
  top: 6px;
  height: 16px;
  border-left: 1px dashed var(--active);
}
.lanes-hint {
  margin: 6px 0 0;
  font-size: var(--fs-2xs);
  color: var(--muted);
  line-height: 1.55;
}
.lane-today {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px dashed var(--accent);
  opacity: 0.55;
  pointer-events: none;
}
.lane-today b {
  position: absolute;
  top: -2px;
  left: 3px;
  font-size: var(--fs-2xs);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 0 4px;
  white-space: nowrap;
  font-weight: 660;
}

.lanes {
  padding: 10px;
}
.lanes-hint {
  margin: 0 0 8px;
  color: var(--ink3);
}
.axis-row {
  position: relative;
  background: transparent;
}
.lrow,
.axis-row {
  padding-inline: 6px;
}
.lrow + .lrow {
  border-top: 1px solid var(--line2);
}
.lpt-single {
  background: var(--unknown);
  box-shadow: none;
}
.lane-today {
  top: -6px;
  bottom: -6px;
}
.detail {
  background: var(--card2);
  border-left: 1px solid var(--line);
  overflow-wrap: anywhere;
  container-type: inline-size;
}
.detail-off .detail {
  visibility: hidden;
  border: none;
  overflow: hidden;
}
.detail-content {
  padding: 0 var(--pad) 28px;
  font-size: var(--fs-xs);
  color: var(--ink2);
}
.detail-head {
  padding: 14px 0 12px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 12px;
}
.dtitle {
  font-weight: 680;
  font-size: var(--fs-h);
  color: var(--ink);
  margin: 6px 0;
  line-height: 1.4;
}
.detail-head .mono,
.foot,
.hint {
  color: var(--ink3);
  font-size: var(--fs-2xs);
}
.detail-head .truncate {
  max-width: 16ch;
}
.sheet-close {
  margin-left: auto;
}
.prose {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.65;
}
.abstract {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--card);
  margin-bottom: 10px;
}
.sections,
.percepts,
.panels {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 172px), 1fr));
}
.percepts,
.hint,
.detail .skills,
.srcs,
.foot {
  margin-top: 14px;
}
.semantic,
.percept {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--card);
  padding: 9px 10px;
}
.semantic {
  border-left: 3px solid var(--paused-line);
}
.semantic h4,
.percept h4 {
  margin-bottom: 4px;
  color: var(--ink);
  font-size: var(--fs-2xs);
  letter-spacing: 0.02em;
}
.semantic.goal {
  border-left-color: var(--accent);
}
.semantic.goal h4,
.percept h4 svg {
  color: var(--accent-ink);
}
.semantic.dead,
.semantic.blocker {
  border-left-color: var(--danger);
  grid-column: 1/-1;
}
.semantic.dead h4,
.semantic.blocker h4 {
  color: var(--danger);
}
.semantic.next,
.semantic.outcomes {
  border-left-color: var(--done);
  grid-column: 1/-1;
}
.semantic.next h4,
.semantic.outcomes h4 {
  color: var(--done);
}
.semantic.constraints,
.semantic.body,
.semantic.log,
.raw {
  grid-column: 1/-1;
}
.semantic .prose + .prose,
.record + .record {
  border-top: 1px solid var(--line2);
  margin-top: 7px;
  padding-top: 7px;
}
.record {
  font-size: var(--fs-xs);
}
.record .flex:not(:empty) {
  margin: 6px 0;
}
.record .semantic {
  margin-top: 6px;
  background: var(--card3);
  padding: 5px 8px;
}
.record b {
  color: var(--ink);
  font-weight: 600;
}
.more {
  color: var(--accent-ink);
  font-size: var(--fs-2xs);
  font-weight: 600;
  line-height: 1.55;
  padding: 4px 0;
}
.more:hover {
  text-decoration: underline;
}
.cp-tools {
  border-top: 1px solid var(--line);
  padding: 12px 0 6px;
  margin-top: 14px;
}
.cp-tools h4 {
  margin-right: auto;
  color: var(--ink);
}
.dtl {
  position: relative;
}
.cp {
  border-bottom: 1px solid var(--line);
}
.cp-head {
  display: flex;
  gap: 7px;
  align-items: center;
  padding: 9px 0;
  text-align: left;
  width: 100%;
  font-size: var(--fs-2xs);
  color: var(--ink2);
}
.cp-head svg {
  width: 14px;
  color: var(--ink3);
  transition: transform var(--dur-quick) ease;
}
.cp-head b {
  font-weight: 580;
  white-space: nowrap;
}
.cp-head .truncate {
  margin-left: auto;
  color: var(--ink3);
}
.cp-head:hover,
.cp.open .cp-head {
  color: var(--accent-ink);
}
.cp-content {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--dur-fast) var(--ease-smooth-out);
}
.cp.open .cp-content {
  grid-template-rows: 1fr;
}
.cp-inner {
  min-height: 0;
  overflow: hidden;
}
.panels {
  padding-bottom: 10px;
}
.gap {
  color: var(--active);
  font-size: var(--fs-2xs);
  margin: 8px 0;
}
.gap:after {
  content: "";
  flex: 1;
  border-top: 1px dashed var(--active-line);
}
.raw {
  background: var(--card3);
  border: 1px solid var(--line);
  border-radius: 7px;
  min-width: 0;
  padding: 7px 10px;
}
.raw summary {
  font-size: var(--fs-2xs);
  color: var(--ink3);
}
.raw pre {
  margin: 8px 0 0;
  white-space: pre-wrap;
  font-size: var(--fs-xs);
  overflow-wrap: anywhere;
}
.srcs,
.foot {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.srcs h4 {
  margin-bottom: 5px;
}
.srcs .row {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--fs-2xs);
}
.row .p,
.row .t {
  font-family:
    ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Consolas, monospace;
}
.row .t,
.row .n {
  color: var(--ink3);
}
.row .p {
  overflow-wrap: anywhere;
}
.row:hover {
  background: var(--bg2);
}
.foot .flex {
  margin-top: 8px;
}
.foot code {
  font-size: var(--fs-xs);
  color: var(--ink);
}
@container (max-width:365px) {
  .row .t {
    display: none;
  }
  .srcs .row {
    grid-template-columns: auto 1fr auto;
  }
  .detail-content {
    padding-inline: 10px;
  }
}
@media (max-width:1439px){
  :root {
    --rail-w: 244px;
    --detail-w: 372px;
    --mid-w: 380px;
    --pad: 12px;
  }
  .topbar {
    gap: 6px 10px;
    padding-inline: 12px;
  }
  .chips {
    gap: 4px 8px;
  }
  .tab {
    padding-inline: 8px;
  }
  .rail-hint {
    display: none;
  }
  .focus-card {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .focus-card > strong {
    grid-column: 1/-1;
  }
  .card {
    padding: 12px;
  }
}
@media (max-width:1199px){
  :root {
    --rail-w: 192px;
    --detail-w: 306px;
    --mid-w: 386px;
    --pad: 10px;
  }
  .chips {
    order: 3;
    width: 100%;
    gap: 4px 14px;
  }
  .rail-top {
    gap: 5px;
    padding-inline: 8px;
  }
  .rail-body {
    padding-inline: 10px 6px;
  }
  .tick {
    flex-wrap: wrap;
    gap: 2px;
  }
  .tick .tlabel {
    flex-basis: 100%;
  }
  .mcount {
    display: none;
  }
  .focus-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
  }
  .pill {
    padding: 2px 6px;
  }
  .mid-top {
    padding-block: 8px;
  }
}
@media (max-width:900px){
  .layout {
    grid-template-columns: var(--rail-w) minmax(0, 1fr);
  }
  .detail {
    position: fixed;
    inset: 0 0 0 auto;
    width: min(440px, 85vw);
    z-index: 40;
    box-shadow: -4px 0 20px var(--scrim);
  }
  .detail-sheet .scrim,
  .rail-sheet .scrim {
    display: block;
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    background: var(--scrim);
    z-index: 30;
  }
  .topbar {
    min-height: 0;
    padding: 6px 10px;
  }
  .brand {
    font-size: var(--fs-sm);
  }
  .controls {
    gap: 4px;
  }
  .chips {
    gap: 4px 9px;
  }
}
@media (max-width:760px){
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
  #nav-rail {
    display: flex;
  }
  .rail {
    display: none;
    position: fixed;
    inset: 0 auto 0 0;
    width: min(300px, 85vw);
    z-index: 40;
  }
  .rail-sheet .rail {
    display: block;
  }
  .vswitch {
    order: 2;
    width: 100%;
  }
  .tab {
    flex: 1;
  }
  .chips {
    justify-content: center;
  }
}
@media (max-width:560px){
  :root {
    --pad: 10px;
  }
  .topbar {
    gap: 4px;
    padding: 6px 8px;
  }
  .fsctl {
    padding: 2px;
  }
  .fsctl button {
    min-width: 25px;
    padding-inline: 3px;
  }
  .controls {
    gap: 2px;
  }
  .vswitch {
    gap: 1px;
  }
  .tab {
    gap: 4px;
    padding: 4px 2px;
    font-size: var(--fs-2xs);
  }
  .chips {
    display: none;
  }
  #q {
    font-size: 16px;
  }
  #filters {
    gap: 4px 8px;
  }
  .pills {
    gap: 1px;
  }
  .pill {
    padding: 3px 5px;
  }
  .detail {
    inset: 0;
    width: 100%;
    max-width: none;
    padding-bottom: env(safe-area-inset-bottom);
    box-shadow: none;
  }
  .detail-head {
    padding-top: 10px;
  }
  .detail-sheet .detail {
    animation: sheet-in var(--dur-fast) var(--ease-smooth-out);
  }
  @keyframes sheet-in {
    from {
      transform: translateY(22px);
      opacity: 0.5;
    }
  }
  .card .date {
    margin-left: 0;
  }
  .card {
    padding: 10px;
  }
  .card h3 {
    font-size: var(--fs-body);
  }
  .stage {
    gap: 6px;
  }
  .stage .date {
    flex-basis: 100%;
  }
  #now {
    padding-top: 8px;
  }
  #mid-body {
    padding-top: 8px;
  }
}
@media (max-width:360px){
  .brand {
    display: none;
  }
  .tab svg {
    display: none;
  }
}
@media (max-height: 520px) {
  .mid-top {
    position: relative;
  }
  .chips {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  *,
  *:before,
  *:after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
}
@media (prefers-contrast: more) {
  .card,
  .track,
  .semantic,
  .badge,
  .pill,
  .focus-card,
  .toolbar,
  .percept {
    border-color: var(--ink3);
  }
}
</style>`

export const EV4_PROTO_BODY_SHELL = String.raw`</head><body data-view="stream">
<header class="topbar">
  <button type="button" class="icon-btn" id="nav-rail"></button>
  <div class="brand" id="brand"></div>
  <nav class="vswitch" id="views"></nav>
  <div class="chips" id="stats"><span>文档 <b>0</b></span><span>事件 <b>0</b></span><span>检查点 <b>0</b></span><span>最大事件 <b>0 点</b></span><span>单检查点 <b>0%</b></span></div>
  <div class="controls">
    <div class="fsctl" id="fsctl"></div>
    <button type="button" class="icon-btn" id="themebtn"></button>
    <button type="button" class="icon-btn" id="dtoggle"></button>
  </div>
</header>
<div class="layout" id="layout">
  <aside class="col rail" id="rail">
    <div class="rail-top">
      <h3 class="rail-h" id="rail-h"></h3>
      <div class="scalectl" id="scalectl"></div>
      <span class="rail-hint" id="rail-hint"></span>
    </div>
    <div class="rail-body"><div class="axis" id="rail-axis"></div></div>
  </aside>
  <main class="col mid" id="mid">
    <section id="now"></section>
    <div class="mid-top" id="history">
      <div class="toolbar"><span id="search-icon"></span><input id="q" type="search" autocomplete="off"><span class="cnt" id="cnt" aria-live="polite"></span><button type="button" id="clear"></button></div>
      <div id="filters"></div>
    </div>
    <div id="cards"><div id="mid-body"></div></div>
  </main>
  <section class="col detail" id="detail"></section>
</div>
<button type="button" class="scrim" id="scrim"></button>
<div id="toast" role="status"></div>`

export const EV4_PROTO_RUNTIME = String.raw`(function () {
  "use strict";
  var DATA = JSON.parse(document.getElementById("payload").textContent);

  /* EV 升序：EV[0] 最早、EV[N-1] 最新。倒叙由「锚点 + 窗口」实现，不改数组。 */
  var EV = DATA.events;
  var N = EV.length;
  var LS_VIEW = "wbEvt.viewMode",
    LS_DETAIL = "wbEvt.detailOpen",
    LS_THEME = "wbEvt.theme";
  var LS_FS = "wbEvt.fontScale",
    LS_SCALE = "wbEvt.railScale";
  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  var INIT_WINDOW = 36; /* 初始 36 个：≈4 屏卡片 + 两个月的轴长；30–50 区间取中偏小，首屏最快 */
  var CHUNK = 24; /* 每次向上加载 24 个：约 2.5 屏，滚一次够看一阵 */

  var viewMode = (function () {
    var s = lsGet(LS_VIEW);
    return s === "lanes" || s === "workflow" ? s : "stream";
  })();
  var detailOpen = lsGet(LS_DETAIL) !== "false";
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }

  var railScale = lsGet(LS_SCALE) === "real" ? "real" : "even";

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function pad2(n) {
    return n < 10 ? "0" + n : "" + n;
  }
  function isoToLocal(ms) {
    var d = new Date(ms);
    return (
      d.getFullYear() +
      "-" +
      pad2(d.getMonth() + 1) +
      "-" +
      pad2(d.getDate()) +
      " " +
      pad2(d.getHours()) +
      ":" +
      pad2(d.getMinutes())
    );
  }
  function fmtHours(h) {
    return (Math.round(h * 10) / 10).toFixed(1);
  }
  var GAP_H = 2;
  var GAP_MS = GAP_H * 3600000;
  function gapsOf(ev) {
    var out = [];
    for (var i = 1; i < ev.checkpoints.length; i++) {
      var d = ev.checkpoints[i].ms - ev.checkpoints[i - 1].ms;
      if (d > GAP_MS)
        out.push({
          afterIdx: i - 1,
          hours: d / 3600000,
          from: ev.checkpoints[i - 1].at,
          to: ev.checkpoints[i].at,
        });
    }
    return out;
  }
  function segmentsOf(ev) {
    var segs = [],
      cur = [ev.checkpoints[0]];
    for (var i = 1; i < ev.checkpoints.length; i++) {
      if (ev.checkpoints[i].ms - ev.checkpoints[i - 1].ms > GAP_MS) {
        segs.push(cur);
        cur = [];
      }
      cur.push(ev.checkpoints[i]);
    }
    segs.push(cur);
    return segs;
  }
  /* 事件之间的空档（用于 rail 上把时间「断开」） */
  function idleBefore(i) {
    if (i <= 0) return 0;
    var gap = EV[i].startMs - EV[i - 1].endMs;
    return gap > 0 ? gap : 0;
  }

  const I18N = {
    zh: {
      brand: "事件视图",
      stream: "时间流",
      lanes: "泳道甘特",
      workflow: "主线进度",
      views: "视图切换",
      rail: "时间轴",
      even: "等距",
      real: "真实",
      density: "每日事件数",
      today: "今天",
      latest: "最新",
      weekdays: "周日 周一 周二 周三 周四 周五 周六",
      gap: "空档",
      longest: "最长",
      close: "关闭",
      showDetail: "展开详情",
      hideDetail: "收起详情",
      auto: "跟随系统",
      light: "浅色",
      dark: "暗色",
      font: "字号",
      docs: "文档",
      events: "事件",
      checkpoints: "检查点",
      maxEvent: "最大事件",
      singleCpPct: "单检查点",
      points: "点",
      unarchived: "未归档账本",
      tip: "使用记忆面板或 memory_event 归并未归档账本。",
      now: "当前焦点",
      active: "进行中",
      blocked: "有阻塞",
      paused: "已搁置",
      done: "已完成",
      unknown: "未判定",
      high: "高置信",
      medium: "中置信",
      low: "低置信",
      unrated: "置信度未知",
      unnamed: "未命名事件",
      undated: "时间未知",
      event: "事件",
      ledger: "账本事件",
      project: "项目",
      mechanical: "机械归并",
      sessionTranscript: "会话转写",
      planSnapshot: "白板快照",
      note: "说明",
      unplanned: "待归并",
      milestones: "项目里程碑",
      main: "主线推进",
      days: "天",
      breaks: "断点",
      laneHint: "实心点表示单个检查点，横条断口表示间隔超过两小时。",
      search: "检索事件、检查点、路径、技能或主线",
      clear: "清空筛选",
      all: "全部",
      anytime: "全部时间",
      seven: "近 7 天",
      month: "近 30 天",
      kinds: "全部类型",
      noMatch: "没有匹配的事件",
      rescue: "查看全部 {n} 条历史事件",
      more: "展开全部 {n} 条",
      load: "加载更多",
      collapse: "收起",
      expand: "展开",
      expandAll: "全部展开",
      collapseAll: "全部折叠",
      goal: "目标",
      doing: "当前进展",
      dead: "阻塞与弯路",
      blocker: "阻塞",
      reason: "搁置原因",
      next: "下一步",
      outcomes: "成果",
      constraints: "约束",
      body: "正文",
      log: "日志",
      userPercept: "用户记忆",
      agentTrace: "Agent 轨迹",
      sharedGround: "共同认知",
      commitments: "关系约定",
      retrieved: "已检索",
      delivered: "已投递",
      used: "已采用",
      mentioned: "已提及",
      accepted: "已确认",
      refuted: "已证伪",
      confirmed: "确认方",
      correction: "修正",
      boundary: "边界",
      open: "待履行",
      kept: "已履行",
      broken: "未履行",
      retired: "已终止",
      noPercept: "本事件暂无结构化感知记录",
      loading: "正在加载完整检查点…",
      full: "完整详情",
      fallback: "列表摘要（详情接口不可用）",
      source: "来源",
      sources: "来源文件",
      raw: "查看原始检查点文本",
      noBody: "无检查点正文",
      hit: "命中 {n} 次",
      rationale: "归组理由",
      fingerprint: "溯源指纹",
      noHash: "列表摘要不含指纹，加载详情后可见",
      missingHash: "未提供检查点指纹",
      copyPath: "复制路径",
      copyId: "复制事件 ID",
      copyHash: "复制完整 SHA-256",
      copied: "已复制",
      copyFailed: "复制失败",
      sourceUnknown: "未记录来源",
      history: "历史检索",
      emptyDetail: "选择事件查看详情",
    },
    en: {
      brand: "Events",
      stream: "Stream",
      lanes: "Timeline",
      workflow: "Tracks",
      views: "Switch view",
      rail: "Index",
      even: "Even",
      real: "Scaled",
      density: "Events per day",
      today: "Today",
      latest: "Latest",
      weekdays: "Sun Mon Tue Wed Thu Fri Sat",
      gap: "Gap",
      longest: "Longest",
      close: "Close",
      showDetail: "Show details",
      hideDetail: "Hide details",
      auto: "System theme",
      light: "Light",
      dark: "Dark",
      font: "Text size",
      docs: "Docs",
      events: "Events",
      checkpoints: "Checkpoints",
      maxEvent: "Largest",
      singleCpPct: "Single",
      points: "CP",
      unarchived: "Unarchived",
      tip: "Group these records in Memory or with memory_event.",
      now: "Now",
      active: "Active",
      blocked: "Blocked",
      paused: "Paused",
      done: "Done",
      unknown: "Unknown",
      high: "High confidence",
      medium: "Medium confidence",
      low: "Low confidence",
      unrated: "Unrated",
      unnamed: "Untitled event",
      undated: "Date unknown",
      event: "Event",
      ledger: "Ledger",
      project: "Project",
      mechanical: "Mechanical",
      sessionTranscript: "Transcripts",
      planSnapshot: "Plan snapshots",
      note: "Note",
      unplanned: "Unassigned",
      milestones: "Project milestones",
      main: "Main track",
      days: "days",
      breaks: "Gaps",
      laneHint: "Dots mark single checkpoints. Breaks indicate gaps over two hours.",
      search: "Search events, checkpoints, paths, skills or tracks",
      clear: "Clear filters",
      all: "All",
      anytime: "Any time",
      seven: "7 days",
      month: "30 days",
      kinds: "All types",
      noMatch: "No matching events",
      rescue: "Search all {n} events",
      more: "Show all {n}",
      load: "Load more",
      collapse: "Collapse",
      expand: "Expand",
      expandAll: "Expand all",
      collapseAll: "Collapse all",
      goal: "Goal",
      doing: "Progress",
      dead: "Blockers and dead ends",
      blocker: "Blocker",
      reason: "Pause reason",
      next: "Next",
      outcomes: "Outcomes",
      constraints: "Constraints",
      body: "Text",
      log: "Log",
      userPercept: "User memory",
      agentTrace: "Agent trace",
      sharedGround: "Shared understanding",
      commitments: "Commitments",
      retrieved: "Retrieved",
      delivered: "Delivered",
      used: "Used",
      mentioned: "Mentioned",
      accepted: "Accepted",
      refuted: "Refuted",
      confirmed: "Confirmed by",
      correction: "Correction",
      boundary: "Boundary",
      open: "Open",
      kept: "Kept",
      broken: "Broken",
      retired: "Retired",
      noPercept: "No structured records for this event",
      loading: "Loading checkpoints…",
      full: "Full details",
      fallback: "List summary (details unavailable)",
      source: "Source",
      sources: "Source files",
      raw: "View original checkpoint",
      noBody: "No checkpoint text",
      hit: "{n} skill hits",
      rationale: "Grouping rationale",
      fingerprint: "Fingerprint",
      noHash: "Fingerprints require full details",
      missingHash: "No checkpoint fingerprint available",
      copyPath: "Copy path",
      copyId: "Copy event ID",
      copyHash: "Copy full SHA-256",
      copied: "Copied",
      copyFailed: "Copy failed",
      sourceUnknown: "Source not recorded",
      history: "History",
      emptyDetail: "Select an event for details",
    },
  };
  const meta = DATA.meta || {};
  const stats = DATA.stats || {};
  const byId = new Map(EV.map((ev) => [ev.id, ev]));
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement,
    mid = $("mid"),
    body = $("mid-body"),
    detail = $("detail"),
    q = $("q");
  let tickEls = Object.create(null),
    curId = null,
    nextCopy = 0,
    toastTimer,
    inView;
  let nowOpen = lsGet("wbEvt.nowOpen") !== "false";
  let status = "all",
    kind = "",
    period = "anytime",
    matches = [],
    limit = INIT_WINDOW,
    filtered = false;
  const pending = new Set();
  const stateOf = new Map();
  function L(key, n) {
    const pack = meta.locale === "en" ? I18N.en : I18N.zh;
    const label = Object.hasOwn(pack, key) ? pack[key] : String(key || "");
    return n == null ? label : label.replace("{n}", n);
  }
  function title(ev) {
    return ev.title === "(未命名事件)" ? L("unnamed") : ev.title;
  }
  function kindLabel(k) {
    return L(k);
  }
  function fmtDate(ms, options) {
    return ms > 0
      ? new Date(ms).toLocaleDateString(meta.locale === "en" ? "en-US" : "zh-CN", options)
      : L("undated");
  }
  function showTime(ms) {
    return fmtDate(ms, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  function span(ev) {
    return (
      showTime(ev.startMs) +
      (ev.endMs && ev.endMs !== ev.startMs ? " – " + showTime(ev.endMs) : "")
    );
  }
  function blocker(ev) {
    return ev.pausedReason || ev.sections.deadend;
  }
  function outcomeText(item) {
    return typeof item === "string" ? item : (item && item.text) || "";
  }
  function outcomes(ev) {
    const rows = ev.outcomes.map(outcomeText).filter(Boolean);
    return rows.length ? rows : ev.outcome ? [ev.outcome] : [];
  }
  function svgIcon(name) {
    const icons = {
      stream: "M3 3h10M3 8h10M3 13h10",
      workflow: "M2 2h4v4H2zM10 10h4v4h-4zM4 6v6h6M10 4h4",
      lanes: "M2 3h6M6 8h8M3 13h7",
      rail: "M2 2h12v12H2zM6 2v12",
      detail: "M2 2h12v12H2zM10 2v12",
      close: "M3 3l10 10M3 13L13 3",
      auto: "M2 2h12v9H2zM5 14h6M8 11v3",
      dark: "M14 9a6 6 0 0 1-7-7 6 6 0 1 0 7 7Z",
      light:
        "M11 8a3 3 0 1 1-6 0a3 3 0 1 1 6 0ZM8 1v1M8 14v1M1 8h1M14 8h1M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1",
      search: "M11 6.5a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0ZM10 10l4 4",
      copy: "M6 6h8v8H6zM10 4V2H2v8h2",
      arrow: "M4 6l4 4 4-4",
      pause: "M5 3v10M11 3v10",
      now: "M1 8h3l2-5 4 10 2-5h3",
      userPercept: "M11 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0ZM2 14c1-6 11-6 12 0",
      agentTrace: "M2 4l4 4-4 4M8 12h6",
      sharedGround: "M2 2h12v9H8l-4 3v-3H2zM5 6h6",
      commitments: "M3 3h10v11H3zM6 2h4v3H6zM6 9l1.5 1.5L11 7",
      alert: "M8 2l7 12H1zM8 6v3M8 11v.1",
      check: "M2 8l4 4 8-8",
    };
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"),
      path = document.createElementNS(ns, "path");
    Object.entries({
      width: 16,
      height: 16,
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    }).forEach(([k, v]) => svg.setAttribute(k, v));
    path.setAttribute("d", icons[name]);
    svg.append(path);
    return svg;
  }
  function btn(cls, label, action, icon) {
    const b = el("button", cls);
    b.type = "button";
    if (icon) b.append(svgIcon(icon));
    if (label) b.append(el("span", "", label));
    b.addEventListener("click", action);
    return b;
  }
  function iconLabel(b, key, icon) {
    b.title = L(key);
    b.setAttribute("aria-label", b.title);
    b.replaceChildren(svgIcon(icon));
    return b;
  }
  function badge(label, tone) {
    return el("span", "badge " + (tone || ""), label);
  }
  function post(type, fields) {
    try {
      if (window.parent === window) return false;
      window.parent.postMessage(Object.assign({ channel: "dam-ev4", type }, fields), "*");
      return true;
    } catch (e) {
      return false;
    }
  }
  function toast(text) {
    $("toast").textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($("toast").textContent = ""), 2800);
  }
  function copyButton(key, text) {
    return iconLabel(
      btn("icon-btn", null, async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast(L("copied"));
        } catch (e) {
          const reqId = String(++nextCopy);
          pending.add(reqId);
          if (!post("copy", { reqId, text })) {
            pending.delete(reqId);
            toast(L("copyFailed"));
          }
        }
      }),
      key,
      "copy",
    );
  }

  function monthDensity(mk) {
    var days = {},
      dim = new Date(Number(mk.slice(0, 4)), Number(mk.slice(5, 7)), 0).getDate();
    /* dim = 该月真实天数（2026-09 → 30 / 2026-10 → 31），密度柱按真实天数画 */
    for (var i = 0; i < N; i++) {
      if (EV[i].start.slice(0, 7) === mk) {
        var dd = Number(EV[i].start.slice(8, 10));
        days[dd] = (days[dd] || 0) + 1;
      }
    }
    var max = 0;
    for (var k in days) if (days[k] > max) max = days[k];
    return { days: days, max: max, dim: dim };
  }
  function monthLabel(mk) {
    return fmtDate(new Date(mk + "-01T12:00:00").getTime(), {
      year: "numeric",
      month: "long",
    });
  }

  function renderRail() {
    var box = document.getElementById("rail-axis");
    if (!box) return;
    box.replaceChildren();
    tickEls = Object.create(null);
    var items = EV;
    var lastMonth = "",
      lastDay = "";

    for (var i = 0; i < items.length; i++) {
      var ev = items[i];
      var mk = ev.start.slice(0, 7),
        dk = ev.start.slice(0, 10);

      if (mk !== lastMonth) {
        lastMonth = mk;
        lastDay = "";
        var md = monthDensity(mk);
        var sep = el("div", "msep");
        sep.appendChild(el("span", "mlabel", monthLabel(mk)));
        var cntM = 0;
        for (var dk2 in md.days) cntM += md.days[dk2];
        sep.appendChild(el("span", "mcount", cntM + " " + L("events")));
        var dens = el("div", "mdens");
        dens.title = monthLabel(mk) + " " + L("density");
        for (var d = 1; d <= md.dim; d++) {
          var c = md.days[d] || 0;
          var bar = el("i", c ? (c >= Math.max(2, md.max * 0.6) ? "hi" : "") : "empty");
          bar.style.height = c
            ? Math.max(3, Math.round((14 * c) / md.max)) + "px"
            : "1px";
          dens.appendChild(bar);
        }
        sep.appendChild(dens);
        box.appendChild(sep);
      }

      /* 事件间空档 > 2h：轨道断开 */
      var idle = idleBefore(i);
      if (idle > GAP_MS) {
        var br = el("div", "rbreak");
        br.appendChild(
          el("span", null, " " + L("gap") + " " + fmtHours(idle / 3600000) + "h"),
        );
        br.appendChild(el("span", "rline"));
        box.appendChild(br);
        lastDay = "";
      } else if (railScale === "real" && i > 0) {
        var h = Math.log(1 + idle / 60000) / Math.log(2);
        var pad = Math.min(64, Math.max(0, Math.round(h * 7)));
        if (pad > 0) box.appendChild(el("div", null)).style.height = pad + "px";
      }

      if (dk !== lastDay) {
        lastDay = dk;
        var sep2 = el("div", "dsep");
        var sameDay = 0;
        for (var j = i; j < items.length && items[j].start.slice(0, 10) === dk; j++)
          sameDay++;
        var dbar = el("span", "dbar");
        dbar.style.width = Math.min(96, 8 + sameDay * 12) + "px";
        sep2.appendChild(dbar);
        sep2.appendChild(el("span", "dl", dk.slice(5)));
        sep2.appendChild(
          el("span", "dw", L("weekdays").split(" ")[new Date(ev.startMs).getDay()]),
        );
        sep2.appendChild(el("span", "dc", sameDay));
        sep2.appendChild(el("span", "dline"));
        box.appendChild(sep2);
      }

      var b = el("button", "tick s-" + (ev.status || "unknown"));
      b.type = "button";
      b.setAttribute("data-id", ev.id);
      b.setAttribute("data-idx", String(i));
      var dot = el("span", "tdot");
      b.appendChild(dot);
      b.appendChild(el("span", "ttime", ev.start.slice(11, 16)));
      var lab = el("span", "tlabel");
      lab.appendChild(el("b", null, title(ev)));
      var sub =
        (ev.date || L("undated")) + " · " + ev.checkpoints.length + " " + L("points");
      lab.appendChild(el("i", null, sub));
      b.appendChild(lab);
      var gcount = gapsOf(ev).length;
      if (gcount) b.appendChild(svgIcon("pause"));
      b.title =
        title(ev) +
        " · " +
        ev.start +
        (ev.end !== ev.start ? " → " + ev.end : "") +
        " · " +
        ev.checkpoints.length +
        " " +
        L("checkpoints") +
        (gcount ? " · " + L("gap") + " " + gcount : "");
      b.addEventListener(
        "click",
        (function (id) {
          return function () {
            select(id, { scroll: true, openDetail: true });
          };
        })(ev.id),
      );
      box.appendChild(b);
      tickEls[ev.id] = b;
    }

    /* 今天 / 最新 锚点 */
    var last = items[items.length - 1];
    if (last) {
      var today = btn("rail-today", null, () =>
        select(last.id, { scroll: true, openDetail: true }),
      );
      today.appendChild(el("span", "tdot2"));
      var same = last.start.slice(0, 10) === isoToLocal(Date.now()).slice(0, 10);
      var tb = el("b", null, same ? L("today") : L("latest"));
      today.appendChild(tb);
      today.appendChild(el("span", null, last.start.slice(5, 16)));
      today.appendChild(el("span", "tl"));
      box.appendChild(today);
    }
    var hint = document.getElementById("rail-hint");
    if (hint) hint.textContent = N + " " + L("events");
    /* 倒叙：时间轴同样贴底（最新在下方），向上滚 = 回溯历史 */
    scrollRailToNewest();
  }
  /** 时间轴贴底 = 倒叙在左轨上的同一语义 */
  function scrollRailToNewest() {
    var rail = document.getElementById("rail");
    if (!rail) return;
    rail.scrollTop = rail.scrollHeight;
    requestAnimationFrame(function () {
      rail.scrollTop = rail.scrollHeight;
    });
  }
  /** 让某个 tick 在 rail 内可见（只滚 rail，不动主文档） */
  function railEnsureVisible(id) {
    var rail = document.getElementById("rail");
    var t = tickEls[id];
    if (!rail || !t) return;
    var rt = rail.getBoundingClientRect(),
      tt = t.getBoundingClientRect();
    var padT = 70,
      padB = 76;
    if (tt.top < rt.top + padT) rail.scrollTop -= rt.top + padT - tt.top;
    else if (tt.bottom > rt.bottom - padB)
      rail.scrollTop += tt.bottom - (rt.bottom - padB);
  }

  function tracksOfEvent(ev) {
    const ids = new Set();
    const pattern =
      /(?:^|[^A-Za-z0-9])([PRG]\d{1,2}|[EF]\s*线|Track\s*[A-Z0-9]+|Phase\s*\d+|#\d{2,5})(?![0-9A-Za-z])/gi;
    for (const m of (title(ev) + " " + ev.summary).matchAll(pattern)) {
      ids.add(
        m[1]
          .replace(/\s+/g, "")
          .toUpperCase()
          .replace(/^TRACK/, "Track ")
          .replace(/^PHASE/, "Phase "),
      );
    }
    return ids.size
      ? [...ids]
      : [
          L(
            ev.kind === "project"
              ? "milestones"
              : ["planSnapshot", "sessionTranscript"].includes(ev.kind)
                ? ev.kind
                : "main",
          ),
        ];
  }
  function indexEvent(ev) {
    ev.tracks = tracksOfEvent(ev);
    ev._hay = [
      ev.id,
      title(ev),
      ev.summary,
      ev.rationale,
      ev.pausedReason,
      ev.outcome,
      ...outcomes(ev),
      ...Object.values(ev.sections),
      ...ev.members,
      ...ev.skills.names,
      ...ev.constraints,
      ...ev.panelDigest.map((item) => item?.text),
      ev.date,
      ev.start,
      ev.end,
      ev.kind,
      kindLabel(ev.kind),
      ...ev.tracks,
      ...ev.checkpoints.flatMap((c) => [
        ...c.goal,
        ...c.state,
        ...c.dead,
        ...c.next,
        c.text,
        c.fallbackText,
        c.rel,
        c.checkpointId,
        c.phase,
        ...c.panels.flatMap((p) => p.items),
      ]),
      ...ev.userPercept.map((i) => i.text),
      ...ev.agentTrace.flatMap((i) => [i.action, i.result]),
      ...ev.sharedGround.flatMap((i) => [i.claim, i.correction, i.confirmedBy]),
      ...ev.commitments.flatMap((i) => [i.promise, i.boundary, i.state]),
    ]
      .join(" ")
      .normalize("NFKC")
      .toLowerCase();
  }
  function makeCard(ev, cls) {
    const card = btn(cls + " s-" + ev.status, null, () =>
      select(ev.id, { openDetail: true }),
    );
    card.dataset.id = ev.id;
    card.classList.toggle("on", curId === ev.id);
    card.title = title(ev);
    return card;
  }
  function signal(key, text) {
    const row = el("div", "signal " + key);
    row.append(el("strong", "", L(key)), el("span", "truncate", text.split("\n")[0]));
    row.title = text;
    return row;
  }
  function kpi(key, n) {
    const node = badge(L(key) + " " + n, n ? key : "");
    if (key === "unarchived" && n) {
      const tip = btn("badge unarchived", node.textContent, () => toast(L("tip")));
      tip.title = L("tip");
      return tip;
    }
    return node;
  }
  function renderNow() {
    const now = $("now");
    now.replaceChildren();
    const current = EV.filter((ev) => ["active", "paused"].includes(ev.status));
    const active = current.filter((ev) => ev.status === "active").length;
    const blocked = current.filter(blocker).length;
    now.hidden = viewMode !== "stream" || !(active || blocked || meta.unarchivedCount);
    if (now.hidden) return;
    const header = el("div", "flex");
    const fold = btn(
      "now-title",
      L("now"),
      () => {
        nowOpen = !nowOpen;
        lsSet("wbEvt.nowOpen", String(nowOpen));
        renderNow();
      },
      "now",
    );
    fold.setAttribute("aria-expanded", String(nowOpen));
    fold.append(svgIcon("arrow"));
    header.append(
      fold,
      kpi("active", active),
      kpi("blocked", blocked),
      kpi("paused", current.length - active),
      kpi("unarchived", meta.unarchivedCount || 0),
    );
    now.append(header);
    if (!nowOpen) return;
    current.sort(
      (a, b) =>
        Number(!!blocker(b)) - Number(!!blocker(a)) ||
        (b.updatedAt || b.endMs || 0) - (a.updatedAt || a.endMs || 0),
    );
    for (const ev of current.slice(0, 3)) {
      const card = makeCard(ev, "focus-card");
      const name = el("strong", "truncate", title(ev));
      card.append(name);
      if (blocker(ev)) card.append(signal("blocker", blocker(ev)));
      if (ev.sections.next) card.append(signal("next", ev.sections.next));
      now.append(card);
    }
  }
  function skillRow(ev) {
    const row = el("div", "flex skills");
    row.append(el("b", "", L("hit", ev.skills.hitCount)));
    ev.skills.names.forEach((name) => row.append(badge(name, "skill")));
    return row;
  }
  function renderCard(ev, card = makeCard(ev, "card")) {
    card.replaceChildren();
    const h = el("div", "flex");
    h.append(
      badge(L(ev.status), ev.status),
      el("span", "kind", kindLabel(ev.kind)),
      el("span", "date mono", span(ev)),
    );
    card.append(h, el("h3", "", title(ev)));
    if (ev.summary) card.append(el("p", "summary", ev.summary));
    if (blocker(ev)) card.append(signal("blocker", blocker(ev)));
    if (ev.sections.next) card.append(signal("next", ev.sections.next));
    if (outcomes(ev).length) card.append(signal("outcomes", outcomes(ev).join(" · ")));
    if (ev.skills.touched) card.append(skillRow(ev));
    const foot = el("div", "flex card-foot");
    foot.append(
      svgIcon("workflow"),
      el("span", "truncate", ev.tracks.join(" · ")),
      el("span", "date", L("checkpoints") + " " + ev.checkpoints.length),
    );
    card.append(foot);
    return card;
  }
  function setFilter(type, value) {
    if (type === "status") status = value;
    if (type === "period") period = value;
    if (type === "kind") kind = value;
    applyFilters();
  }
  function pills(type, keys, selected) {
    const group = el("div", "pills");
    for (const key of keys) {
      const b = btn(
        "pill",
        type === "kind" ? (key ? kindLabel(key) : L("kinds")) : L(key),
        () => setFilter(type, key),
      );
      b.dataset.filter = type;
      b.dataset.value = key;
      b.setAttribute("aria-pressed", String(key === selected));
      group.append(b);
    }
    return group;
  }
  function renderFilters() {
    const filters = $("filters");
    filters.replaceChildren(
      pills("status", ["all", "active", "blocked", "paused", "done"], status),
      pills("period", ["anytime", "today", "seven", "month"], period),
    );
    const kinds = [...new Set(EV.map((ev) => ev.kind))];
    if (kinds.length > 1) filters.append(pills("kind", ["", ...kinds], kind));
    $("clear").disabled = !filtered;
    $("cnt").textContent = matches.length + " / " + N;
  }
  function computeMatches() {
    const query = q.value.trim().normalize("NFKC").toLowerCase();
    filtered = !!(query || status !== "all" || kind || period !== "anytime");
    const today = new Date();
    const days = { today: 1, seven: 7, month: 30 }[period];
    const cutoff = days
      ? new Date(
          today.getFullYear(),
          today.getMonth(),
          today.getDate() + 1 - days,
        ).getTime()
      : 0;
    const until = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() + 1,
    ).getTime();
    matches = EV.filter((ev) => {
      const ms = ev.updatedAt || ev.endMs || ev.startMs;
      return (
        (!kind || ev.kind === kind) &&
        (status === "all" ||
          (status === "blocked" ? !!blocker(ev) : ev.status === status)) &&
        (!days || (ms >= cutoff && ms < until)) &&
        ev._hay.includes(query)
      );
    }).reverse();
  }
  function applyFilters() {
    computeMatches();
    limit = filtered ? 60 : INIT_WINDOW;
    renderFilters();
    renderResults();
    mid.scrollTop = filtered ? $("history").offsetTop : 0;
  }
  function resetFilters() {
    q.value = "";
    kind = "";
    period = "anytime";
    status = "all";
    applyFilters();
  }
  function loadNext() {
    if (limit >= matches.length) return;
    limit = filtered ? matches.length : limit + CHUNK;
    const more = body.querySelector(".load-next");
    if (more) more.remove();
    appendStream(body.querySelectorAll(".card").length);
  }
  function appendStream(from) {
    const items = matches.slice(from, limit);
    for (const ev of items) body.append(renderCard(ev));
    if (limit < matches.length)
      body.append(
        btn(
          "load-next action",
          filtered
            ? L("more", matches.length)
            : L("load") + " · " + limit + " / " + matches.length,
          loadNext,
        ),
      );
  }
  function renderResults() {
    body.replaceChildren();
    if (!matches.length) {
      const empty = el("div", "empty");
      empty.append(el("h3", "", L("noMatch")), btn("action", L("clear"), resetFilters));
      body.append(empty);
    }
    if (meta.scope === "active" && meta.totalAll > N) {
      body.append(
        btn(
          "rescue action",
          L("rescue", meta.totalAll),
          () => {
            post("request-scope", { scope: "all", search: q.value });
          },
          "search",
        ),
      );
    }
    if (!matches.length) return;
    if (viewMode === "lanes") renderLanes(body);
    else if (viewMode === "workflow") renderWorkflow(body);
    else appendStream(0);
  }
  function scrollStream() {
    if (viewMode !== "stream") return;
    if (
      !filtered &&
      mid.scrollTop > 0 &&
      mid.scrollHeight - mid.clientHeight - mid.scrollTop < 180
    )
      loadNext();
    const top = $("history").getBoundingClientRect().bottom;
    for (const card of body.querySelectorAll(".card")) {
      if (card.getBoundingClientRect().bottom <= top) continue;
      if (inView) inView.classList.remove("in-view");
      inView = tickEls[card.dataset.id];
      if (inView) inView.classList.add("in-view");
      break;
    }
  }

  function renderWorkflow(container) {
    const groups = new Map();
    for (const ev of matches) {
      for (const name of ev.tracks) {
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(ev);
      }
    }
    let expanded = 0;
    for (const [name, items] of groups) {
      items.sort((a, b) => (a.startMs || 0) - (b.startMs || 0));
      const total = items.length;
      const count = (key) => items.filter((ev) => ev.status === key).length;
      const active = count("active"),
        done = count("done"),
        blocked = items.filter(blocker).length;
      const progress = Math.round((100 * done) / total);
      const group = el("details", "track");
      group.open = !!(active && expanded++ < 4);
      const head = el("summary", "track-header");
      const row = el("div", "flex");
      row.append(
        svgIcon("arrow"),
        el("h3", "", name),
        el("strong", "date", done + "/" + total + " · " + progress + "%"),
      );
      const meter = el("progress", "meter");
      meter.max = total;
      meter.value = done;
      meter.setAttribute("aria-label", name);
      const details = el("div", "flex");
      details.append(kpi("active", active));
      if (blocked) details.append(kpi("blocked", blocked));
      const times = items.flatMap((ev) => [ev.startMs, ev.endMs]).filter(Boolean);
      if (times.length) {
        const days = Math.ceil((Math.max(...times) - Math.min(...times)) / 86400000) || 1;
        details.append(badge(days + " " + L("days")));
      }
      details.append(
        badge(L("breaks") + " " + items.reduce((n, e) => n + gapsOf(e).length, 0)),
      );
      head.append(row, meter, details);
      const stages = el("div", "stages");
      function draw(all) {
        stages.replaceChildren();
        let start = !all && total > 15 ? total - 8 : 0;
        for (let i = start; i < total; i++) {
          const ev = items[i];
          const stage = makeCard(ev, "stage");
          const time = ev.start
            ? ev.start.slice(0, 10) +
              (ev.date !== ev.end.slice(0, 10) ? " – " + ev.end.slice(0, 10) : "")
            : L("undated");
          stage.append(
            el("span", "mono", i + 1),
            badge(L(ev.status), ev.status),
            el("b", "stage-title", title(ev)),
            badge(kindLabel(ev.kind)),
          );
          if (blocker(ev)) stage.append(svgIcon("alert"));
          stage.append(
            el("span", "date", ev.checkpoints.length + " " + L("points") + " · " + time),
          );
          stages.append(stage);
        }
        if (total > 15)
          stages.append(
            btn("more", all ? L("collapse") : L("more", total), () => draw(!all)),
          );
      }
      draw(false);
      group.append(head, stages);
      container.append(group);
    }
  }

  var MIN_BAR = 10;
  function timeScale(items) {
    var min = Infinity,
      max = -Infinity;
    for (var i = 0; i < items.length; i++)
      for (var j = 0; j < items[i].checkpoints.length; j++) {
        var ms = items[i].checkpoints[j].ms;
        if (ms < min) min = ms;
        if (ms > max) max = ms;
      }
    // ★★2026-10-27 修（真缺陷 · 泳道/甘特时间轴从 1/1 00:00 起）：
    //   列表态下占位检查点无 ms ⇒ min=Infinity ⇒ 回落 0/1 ⇒ 1/1 00:00。
    //   修法：缺 ms 时退到事件自身的 startMs/endMs（业务时间），绝不伪造 0。
    {
      for (var k = 0; k < items.length; k++) {
        var s0 = Number(items[k].startMs),
          e0 = Number(items[k].endMs);
        if (isFinite(s0) && s0 > 0 && s0 < min) min = s0;
        if (isFinite(e0) && e0 > 0 && e0 > max) max = e0;
        if (isFinite(s0) && s0 > 0 && s0 > max) max = s0;
      }
    }
    if (!isFinite(min)) {
      return null;
    }
    if (max - min < 6 * 3600000) max = min + 6 * 3600000;
    return { min: min, max: max };
  }
  function pctOf(scale, ms) {
    return ((ms - scale.min) / (scale.max - scale.min)) * 100;
  }
  function fmtAxis(ms, span) {
    var d = new Date(ms),
      p = function (n) {
        return n < 10 ? "0" + n : "" + n;
      };
    if (span > 3 * 86400000) return d.getMonth() + 1 + "/" + d.getDate();
    return (
      d.getMonth() +
      1 +
      "/" +
      d.getDate() +
      " " +
      p(d.getHours()) +
      ":" +
      p(d.getMinutes())
    );
  }
  function laneCanvas(items, scale) {
    var wrap = el("div", "lgrid");
    var ticks = mid.clientWidth > 700 ? 4 : 2;
    const latest = Math.max(...items.map((ev) => ev.endMs || ev.startMs || 0));
    const now = Date.now();
    const reference = scale && now >= scale.min && now <= scale.max ? now : latest;
    var head = el("div", "axis-row");
    head.appendChild(el("div", null, ""));
    var tk = el("div", "axis-ticks");
    for (var t = 0; scale && t <= ticks; t++) {
      var ms = scale.min + (scale.max - scale.min) * (t / ticks);
      var lab = el("div", "axis-tick", fmtAxis(ms, scale.max - scale.min));
      lab.style.left = (100 * t) / ticks + "%";
      if (t === ticks) lab.style.transform = "translateX(-100%)";
      tk.appendChild(lab);
    }
    tk.appendChild(el("div", "axis-rule"));
    head.appendChild(tk);
    wrap.appendChild(head);
    for (var i = 0; i < items.length; i++) {
      var ev = items[i];
      var row = el("div", "lrow s-" + (ev.status || "unknown"));
      row.setAttribute("data-id", ev.id);
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      row.title = [
        title(ev),
        span(ev),
        L("goal") + " " + ev.sections.goal,
        L("next") + " " + ev.sections.next,
      ].join("\n");
      row.classList.toggle("on", ev.id === curId);
      var nm = el("div", "lname", title(ev));
      nm.appendChild(el("i", null, ev.checkpoints.length + " " + L("points")));
      row.appendChild(nm);
      var track = el("div", "ltrack");
      for (var v = 1; v < ticks; v++) {
        var vl = el("div", "lvline");
        vl.style.left = (100 * v) / ticks + "%";
        track.appendChild(vl);
      }
      const timed = ev.checkpoints.filter((c) => c.ms > 0);
      if (scale && reference) {
        const marker = el("div", "lane-today");
        marker.style.left = pctOf(scale, reference) + "%";
        marker.title = L(reference === now ? "today" : "latest");
        track.append(marker);
      }
      var single = timed.length <= 1;
      if (!scale || (!timed.length && !ev.startMs))
        track.append(el("span", "", L("undated")));
      else if (single) {
        var dot = el("div", "lpt-single");
        dot.style.left = pctOf(scale, timed.length ? timed[0].ms : ev.startMs) + "%";
        track.appendChild(dot);
      } else {
        var segs = segmentsOf({ checkpoints: timed });
        var line = el("div", "lline");
        line.style.left = pctOf(scale, segs[0][0].ms) + "%";
        line.style.width =
          Math.max(
            0.4,
            pctOf(scale, segs[segs.length - 1][segs[segs.length - 1].length - 1].ms) -
              pctOf(scale, segs[0][0].ms),
          ) + "%";
        track.appendChild(line);
        for (var s = 0; s < segs.length; s++) {
          var a2 = pctOf(scale, segs[s][0].ms),
            b2 = pctOf(scale, segs[s][segs[s].length - 1].ms);
          var bar = el("div", "lseg");
          bar.style.left = a2 + "%";
          bar.style.width = Math.max(0, b2 - a2) + "%";
          bar.style.minWidth = MIN_BAR + "px";
          track.appendChild(bar);
          for (var k = 0; k < segs[s].length; k++) {
            var pt = el("div", "lpt");
            pt.style.left = pctOf(scale, segs[s][k].ms) + "%";
            track.appendChild(pt);
          }
        }
      }
      var gaps = gapsOf(ev);
      for (var g = 0; g < gaps.length; g++) {
        var brk = el("div", "lbrk");
        brk.style.left = pctOf(scale, ev.checkpoints[gaps[g].afterIdx + 1].ms) + "%";
        track.appendChild(brk);
      }
      row.appendChild(track);
      row.addEventListener(
        "click",
        (function (id) {
          return function () {
            select(id, { openDetail: true });
          };
        })(ev.id),
      );
      row.addEventListener(
        "keydown",
        (function (id) {
          return function (e) {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              select(id, { openDetail: true });
            }
          };
        })(ev.id),
      );

      wrap.appendChild(row);
    }
    return wrap;
  }

  function renderLanes(container) {
    const items = matches.slice().reverse(),
      scale = timeScale(items);
    const lanes = el("div", "lanes");
    lanes.append(el("p", "lanes-hint", L("laneHint")), laneCanvas(items, scale));
    container.append(lanes);
  }

  function labeled(parent, key, text, tone) {
    if (!text) return;
    const panel = el("section", "semantic " + (tone || key));
    panel.append(el("h4", "", L(key)), el("div", "prose", text));
    parent.append(panel);
  }
  function expandable(box, items, max, draw) {
    const rows = el("div", "entries");
    box.append(rows);
    let expanded = false;
    const more = btn("more", "", () => {
      expanded = !expanded;
      refresh();
    });
    if (items.length > max) box.append(more);
    function refresh() {
      rows.replaceChildren();
      for (const item of items.slice(0, expanded ? items.length : max))
        rows.append(draw(item));
      more.textContent = expanded ? L("collapse") : L("more", items.length);
      more.setAttribute("aria-expanded", String(expanded));
    }
    refresh();
  }
  function perceptEntry(key, item) {
    const row = el("div", "record");
    const top = el("div", "flex");
    row.append(top);
    if (key === "userPercept") {
      if (item.kind) top.append(badge(item.kind));
      if (item.stage) top.append(badge(L(item.stage), item.stage));
      row.append(el("div", "prose", item.text));
    } else if (key === "agentTrace") {
      if (item.wasRefuted === true) top.append(badge(L("refuted"), "blocked"));
      row.append(el("b", "", item.action), el("div", "prose", item.result));
    } else if (key === "sharedGround") {
      if (item.confirmedBy) top.append(badge(L("confirmed") + " · " + item.confirmedBy));
      row.append(el("div", "prose", item.claim));
      labeled(row, "correction", item.correction, "blocker");
    } else {
      if (item.state) top.append(badge(L(item.state), item.state));
      row.append(el("div", "prose", item.promise));
      labeled(row, "boundary", item.boundary);
    }
    return row;
  }
  function renderPercept(box, ev) {
    const records = el("div", "percepts");
    for (const key of ["userPercept", "agentTrace", "sharedGround", "commitments"]) {
      const items = ev[key];
      if (!items.length) continue;
      const block = el("section", "percept");
      block.dataset.percept = key;
      const h = el("h4", "flex");
      h.append(svgIcon(key), el("span", "", L(key)), badge(items.length));
      block.append(h);
      expandable(block, items.slice().reverse(), 5, (item) => perceptEntry(key, item));
      records.append(block);
    }
    box.append(records.children.length ? records : el("p", "hint", L("noPercept")));
  }
  function panelLabel(p) {
    const fallback = {
      "目标 · GOAL": "goal",
      "现状 · STATE": "doing",
      "失败 · DEAD": "dead",
      "下一步 · NEXT": "next",
      正文: "body",
    };
    const mapping = {
      goal: "goal",
      state: "doing",
      log: "log",
      dead: "dead",
      next: "next",
      userPercept: "userPercept",
      commitment: "commitments",
    };
    return fallback[p.label] || mapping[p.kind] || "body";
  }
  function renderPanels(cp) {
    const panels = el("div", "panels");
    for (const p of cp.panels) {
      if (!p.items?.length) continue;
      const key = panelLabel(p);
      const block = el("section", "semantic " + key);
      block.append(el("h4", "", L(key)));
      expandable(block, p.items, 3, (text) => el("div", "prose", text));
      panels.append(block);
    }
    if (!panels.children.length)
      panels.append(
        el("p", "prose", cp.fallbackText || cp.text.split("\n")[0] || L("noBody")),
      );
    if (cp.text) {
      const raw = el("details", "raw");
      raw.append(
        el(
          "summary",
          "",
          L("raw") +
            " (" +
            L("source") +
            " · " +
            (cp.sourceRef || L("sourceUnknown")) +
            ")",
        ),
        el("pre", "mono", cp.text),
      );
      panels.append(raw);
    }
    return panels;
  }
  function checkpointRow(cp, index, newest) {
    const row = el("section", "cp");
    const content = el("div", "cp-content");
    const inner = el("div", "cp-inner");
    const head = btn(
      "cp-head",
      null,
      () => setOpen(!row.classList.contains("open")),
      "arrow",
    );
    head.append(
      el("span", "mono", "#" + (index + 1)),
      el("b", "", showTime(cp.ms)),
      el("span", "truncate mono", cp.rel),
    );
    head.title = [cp.checkpointId, cp.phase, cp.rel].filter(Boolean).join(" · ");
    function setOpen(open) {
      if (open && !inner.children.length) inner.append(renderPanels(cp));
      head.setAttribute("aria-expanded", String(open));
      row.classList.toggle("open", open);
      inner.inert = !open;
    }
    setOpen(newest);
    content.append(inner);
    row.append(head, content);
    return { row, setOpen };
  }
  function checkpointList(box, ev) {
    const cps = ev.checkpoints;
    if (!cps.length) return;
    const tools = el("div", "flex cp-tools");
    const timeline = el("div", "dtl");
    const rows = [];
    for (const [i, cp] of cps.entries()) {
      const delta = i ? cp.ms - cps[i - 1].ms : 0;
      if (delta > GAP_MS) {
        const gap = el("div", "gap flex");
        gap.append(
          svgIcon("pause"),
          el("span", "", L("gap") + " " + fmtHours(delta / 3600000) + "h"),
        );
        timeline.append(gap);
      }
      const entry = checkpointRow(cp, i, i === cps.length - 1);
      rows.push(entry);
      timeline.append(entry.row);
    }
    tools.append(
      el("h4", "", L("checkpoints") + " · " + cps.length),
      btn("more", L("expandAll"), () => rows.forEach((r) => r.setOpen(true))),
      btn("more", L("collapseAll"), () => rows.forEach((r) => r.setOpen(false))),
    );
    const gaps = gapsOf(ev);
    if (gaps.length)
      tools.append(
        badge(
          L("gap") +
            " >2h " +
            gaps.length +
            " · " +
            L("longest") +
            " " +
            fmtHours(Math.max(...gaps.map((g) => g.hours))) +
            "h",
          "active",
        ),
      );
    box.append(tools, timeline);
  }
  function enhanceSrcsWithCopyAndExpand(srcs, ev) {
    srcs.firstChild.textContent = L("sources") + " · " + ev.members.length;
    function enhance(row) {
      const path = row.children[1].textContent;
      if (path) row.append(copyButton("copyPath", path));
    }
    srcs.querySelectorAll(".row").forEach(enhance);
    const more = srcs.querySelector(".more");
    if (!more) return;
    const rest = el("div", "remaining");
    const toggle = btn("more", L("more", ev.members.length), () => {
      if (!rest.children.length) {
        ev.members.slice(8).forEach((path, i) => {
          const row = el("div", "row");
          const cp = ev.checkpoints[i + 8];
          row.append(
            el("span", "n", "#" + (i + 9)),
            el("span", "p", path || cp?.rel || ""),
            el("span", "t", cp?.at || ""),
          );
          enhance(row);
          rest.append(row);
        });
      }
      rest.hidden = !rest.hidden;
      toggle.textContent = rest.hidden ? L("more", ev.members.length) : L("collapse");
      toggle.setAttribute("aria-expanded", String(!rest.hidden));
    });
    rest.hidden = true;
    more.remove();
    srcs.append(rest, toggle);
  }
  function renderDetail(ev, preserve = false) {
    const scroll = preserve ? detail.scrollTop : 0;
    const box = el("article", "detail-content");
    if (!ev) {
      detail.replaceChildren(el("p", "empty", L("emptyDetail")));
      return;
    }
    const state = stateOf.get(ev.id) || "loading";
    const head = el("div", "detail-head");
    const metaRow = el("div", "flex");
    metaRow.append(
      badge(L(ev.status), ev.status),
      badge(kindLabel(ev.kind)),
      badge(L(ev.confidence === "unknown" ? "unrated" : ev.confidence)),
    );
    const close = iconLabel(
      btn("icon-btn sheet-close", null, () => setDetailOpen(false)),
      "close",
      "close",
    );
    close.id = "sheet-close";
    metaRow.append(close);
    const tags = el("div", "flex");
    const shortId = el("span", "mono truncate", ev.id.slice(0, 16));
    shortId.title = ev.id;
    tags.append(
      shortId,
      copyButton("copyId", ev.id),
      el("span", "", L("checkpoints") + " " + ev.checkpoints.length),
    );
    const loading = badge(L(state), state);
    loading.setAttribute("role", "status");
    tags.append(loading);
    head.append(
      metaRow,
      el("h2", "dtitle", title(ev)),
      tags,
      el("div", "mono", span(ev)),
    );
    box.append(head);
    if (ev.summary) box.append(el("p", "prose abstract", ev.summary));
    const sections = el("div", "sections");
    labeled(sections, "goal", ev.sections.goal);
    labeled(sections, "doing", ev.sections.doing);
    labeled(sections, "reason", ev.pausedReason, "blocker");
    labeled(sections, "dead", ev.sections.deadend);
    labeled(sections, "next", ev.sections.next);
    labeled(sections, "outcomes", outcomes(ev).join("\n"));
    labeled(sections, "constraints", ev.constraints.join("\n"));
    box.append(sections);
    renderPercept(box, ev);
    checkpointList(box, ev);
    if (ev.skills.touched) box.append(skillRow(ev));
    var srcs = el("div", "srcs");
    srcs.appendChild(el("h4", null, "本事件来源 · " + ev.members.length + " 篇原始账本"));
    var lim = Math.min(ev.members.length, 8);
    for (var mi = 0; mi < lim; mi++) {
      var cp2 = (ev.checkpoints && ev.checkpoints[mi]) || null;
      var row = el("div", "row");
      row.appendChild(el("span", "n", "#" + (mi + 1)));
      row.appendChild(el("span", "p", String(ev.members[mi] || (cp2 && cp2.rel) || "")));
      row.appendChild(el("span", "t", (cp2 && cp2.at) || ""));
      srcs.appendChild(row);
    }
    if (ev.members.length > lim) srcs.appendChild(el("div", "more", "… 还有 " + (ev.members.length - lim) + " 篇（events.json → members[]）"));
    box.appendChild(srcs);

    enhanceSrcsWithCopyAndExpand(srcs, ev);
    const foot = el("footer", "foot");
    labeled(foot, "rationale", ev.rationale);
    const trace = el("div", "flex");
    trace.append(el("strong", "", L("fingerprint")));
    const sha = ev.checkpoints
      .map((cp) => cp.sha256?.trim().replace(/^sha256:/i, ""))
      .find((value) => /^[a-f0-9]{64}$/i.test(value));
    if (sha)
      trace.append(el("code", "mono", sha.slice(0, 12)), copyButton("copyHash", sha));
    else trace.append(el("span", "", L(state === "full" ? "missingHash" : "noHash")));
    foot.append(trace);
    box.append(foot);
    detail.replaceChildren(box);
    detail.scrollTop = scroll;
  }

  function isNarrow() {
    return window.matchMedia("(max-width: 560px)").matches;
  }
  function reducedNow() {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) {
      return false;
    }
  }

  var spring = {
    x: detailOpen ? 0 : 1,
    v: 0,
    target: detailOpen ? 0 : 1,
    raf: 0,
    last: 0,
  };

  function cssNum(name, fb) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    var n = parseFloat(v);
    return isFinite(n) ? n : fb;
  }
  function applyDrawer(x) {
    var layout = $("layout");
    if (!layout) return;
    if (overlay()) {
      layout.style.gridTemplateColumns = "";
      layout.classList.toggle("detail-off", x >= 0.9995);
      return;
    }
    var railW = cssNum("--rail-w", 336);
    var midW = cssNum("--mid-w", 392);
    var avail = Math.max(0, layout.clientWidth - railW);
    var detailOpenW = Math.min(cssNum("--detail-w", 420), Math.max(0, avail - midW));
    /* ★★2026-10-26（用户实报「默认窗口下右栏点不开，动画滑了一下就没了」）：
       原算法 detailOpenW = avail - midW，默认窗口下常为 0 ⇒ 右栏宽 0，
       但 detailOpen 仍是 true ⇒ 按钮显示「收起右栏」，点了只是把 0 宽再动画一次。
       ⇒ 空间不足时**直接落定收起态并诚实更新按钮**，别让用户对着 0 宽空壳反复点。 */
    var DETAIL_MIN_W = 240;
    if (detailOpenW < DETAIL_MIN_W && x < 0.9995) {
      spring.x = 1;
      spring.target = 1;
      spring.v = 0;
      spring.last = 0;
      if (spring.raf) {
        cancelAnimationFrame(spring.raf);
        spring.raf = 0;
      }
      x = 1;
      if (detailOpen) { detailOpen = false; lsSet(LS_DETAIL, "false"); updateDetailToggle(); }
    }
    var detailW = detailOpenW * (1 - x);
    layout.style.gridTemplateColumns =
      Math.round(railW) +
      "px " +
      Math.round(avail - detailW) +
      "px " +
      Math.round(detailW) +
      "px";
    layout.classList.toggle("detail-off", x >= 0.9995);
  }
  function springStep(ts) {
    if (!spring.last) spring.last = ts;
    var dt = Math.min(0.064, Math.max(0.001, (ts - spring.last) / 1000));
    spring.last = ts;
    var k = Math.pow((2 * Math.PI) / 0.3, 2);
    var c = (4 * Math.PI * 0.8) / 0.3;
    var a = -k * (spring.x - spring.target) - c * spring.v;
    spring.v += a * dt;
    spring.x += spring.v * dt;
    if (Math.abs(spring.x - spring.target) < 0.001 && Math.abs(spring.v) < 0.02) {
      spring.x = spring.target;
      spring.v = 0;
      spring.last = 0;
      spring.raf = 0;
      applyDrawer(spring.x);
      updateDetailToggle();
      return;
    }
    applyDrawer(spring.x);
    spring.raf = requestAnimationFrame(springStep);
  }
  function setDetailOpen(open) {
    detailOpen = open;
    detail.inert = !open;
    lsSet(LS_DETAIL, open ? "true" : "false");
    updateDetailToggle();
    if (overlay()) {
      document.body.classList.toggle("detail-sheet", open);
      applyDrawer(open ? 0 : 1);
      return;
    }
    if (reducedNow()) {
      spring.x = open ? 0 : 1;
      spring.v = 0;
      spring.last = 0;
      spring.target = spring.x;
      if (spring.raf) {
        cancelAnimationFrame(spring.raf);
        spring.raf = 0;
      }
      applyDrawer(spring.x);
      return;
    }
    spring.target = open ? 0 : 1;
    if (!spring.raf) {
      spring.last = 0;
      spring.raf = requestAnimationFrame(springStep);
    }
  }

  function overlay() {
    return isNarrow() || window.matchMedia("(max-width: 900px)").matches;
  }
  function updateDetailToggle() {
    const b = iconLabel($("dtoggle"), detailOpen ? "hideDetail" : "showDetail", "detail");
    b.setAttribute("aria-expanded", String(detailOpen));
    detail.inert = !detailOpen;
  }
  function resize() {
    if (spring.raf) cancelAnimationFrame(spring.raf);
    detailOpen = !overlay() && lsGet(LS_DETAIL) !== "false";
    document.body.classList.remove("detail-sheet", "rail-sheet");
    spring.x = spring.target = detailOpen ? 0 : 1;
    spring.v = spring.last = spring.raf = 0;
    applyDrawer(spring.x);
    updateDetailToggle();
  }
  var THEMES = ["auto", "light", "dark"];
  function mqlDark() {
    if (meta.hostTheme) return meta.hostTheme === "dark";
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch (e) {
      return false;
    }
  }
  function themeMode() {
    var m = lsGet(LS_THEME);
    return THEMES.indexOf(m) >= 0 ? m : "auto";
  }
  function resolvedTheme(mode) {
    return mode === "dark"
      ? "dark"
      : mode === "light"
        ? "light"
        : mqlDark()
          ? "dark"
          : "light";
  }
  function applyTheme(mode) {
    var r = resolvedTheme(mode);
    document.documentElement.dataset.theme = r;
    document.documentElement.dataset.themeMode = mode;
    lsSet(LS_THEME, mode);

    iconLabel($("themebtn"), mode, mode);
    $("meta-theme").setAttribute("content", r === "dark" ? "#0D1117" : "#F6F7F9");
  }
  function cycleTheme() {
    var m = themeMode();
    applyTheme(THEMES[(THEMES.indexOf(m) + 1) % THEMES.length]);
  }

  /* 字号三档：只改 html 根字号（rem 全站联动） */
  var FSS = ["0", "1", "2"];
  function fsIndex() {
    var v = lsGet(LS_FS);
    return FSS.indexOf(v) >= 0 ? v : "1";
  }

  function select(id, options = {}) {
    const ev = byId.get(id);
    if (!ev) return;
    const changed = curId !== id;
    curId = id;
    document.body.classList.remove("rail-sheet");
    if (options.scroll) {
      if (!matches.includes(ev)) resetFilters();
      const pos = matches.indexOf(ev);
      if (viewMode === "stream" && pos >= limit) {
        limit = pos + 1;
        renderResults();
      }
    }
    for (const row of document.querySelectorAll("[data-id]")) {
      row.classList.toggle("on", row.dataset.id === id);
    }
    railEnsureVisible(id);
    if (options.scroll) {
      const row = Array.from(body.querySelectorAll("[data-id]")).find(
        (n) => n.dataset.id === id,
      );
      if (row) {
        const group = row.closest(".track");
        if (group) group.open = true;
        row.scrollIntoView({ block: "center" });
      }
    }
    if (options.openDetail && !detailOpen) setDetailOpen(true);
    if (changed || !detail.children.length) renderDetail(ev);
    if (!options.initial) post("select", { eventId: id });
  }
  function renderStats() {
    const chips = $("stats");
    chips.replaceChildren();
    for (const name of ["docs", "events", "checkpoints", "maxEvent", "singleCpPct"]) {
      const chip = el("span", "chip", L(name) + " ");
      chip.append(
        el(
          "b",
          "",
          String(stats[name] || 0) +
            (name === "singleCpPct" ? "%" : name === "maxEvent" ? " " + L("points") : ""),
        ),
      );
      chips.append(chip);
    }
    if (meta.unarchivedCount) chips.append(kpi("unarchived", meta.unarchivedCount));
  }
  function renderTabs() {
    document.body.dataset.view = viewMode;
    $("views").setAttribute("aria-label", L("views"));
    $("views").replaceChildren(
      ...["stream", "workflow", "lanes"].map((mode) => {
        const b = btn(
          "tab",
          L(mode),
          () => {
            viewMode = mode;
            lsSet(LS_VIEW, mode);
            renderTabs();
            renderNow();
            renderResults();
            mid.scrollTop = 0;
            $("views").querySelector(".on")?.focus();
          },
          mode,
        );
        b.dataset.view = mode;
        b.setAttribute("aria-pressed", String(viewMode === mode));
        b.classList.toggle("on", viewMode === mode);
        return b;
      }),
    );
  }
  function renderFont(index) {
    root.dataset.fs = index;
    $("fsctl").replaceChildren(
      ...FSS.map((id, i) => {
        const b = btn("a" + id, ["A-", "A", "A+"][i], () => {
          lsSet(LS_FS, id);
          renderFont(id);
        });
        b.title = L("font") + " · " + [15, 16, 17.5][i] + "px";
        b.dataset.fs = id;
        b.setAttribute("aria-pressed", String(id === index));
        return b;
      }),
    );
  }
  function renderScale() {
    $("scalectl").replaceChildren(
      ...["even", "real"].map((scale) => {
        const b = btn("", L(scale), () => {
          railScale = scale;
          lsSet(LS_SCALE, scale);
          renderScale();
          renderRail();
          if (curId) tickEls[curId]?.classList.add("on");
        });
        b.classList.toggle("on", scale === railScale);
        b.setAttribute("aria-pressed", String(scale === railScale));
        return b;
      }),
    );
  }
  function translate() {
    root.lang = meta.locale === "en" ? "en" : "zh-CN";
    document.title = L("brand");
    $("brand").textContent = L("brand");
    $("rail-h").textContent = L("rail");
    iconLabel($("nav-rail"), "rail", "rail");
    $("scrim").setAttribute("aria-label", L("close"));
    $("history").setAttribute("aria-label", L("history"));
    q.placeholder = L("search") + "  /";
    q.setAttribute("aria-label", L("search"));
    $("search-icon").replaceChildren(svgIcon("search"));
    iconLabel($("clear"), "clear", "close");
    renderFont(fsIndex());
    applyTheme(themeMode());
    updateDetailToggle();
    renderStats();
    renderTabs();
    renderScale();
    EV.forEach(indexEvent);
    renderRail();
    renderNow();
    computeMatches();
    renderFilters();
    renderResults();
    if (curId) {
      tickEls[curId]?.classList.add("on");
      renderDetail(byId.get(curId), true);
    }
  }
  function receive(e) {
    const m = e.data;
    if (e.source !== window.parent || !m || m.channel !== "dam-ev4") return;
    if (m.type === "detail" && curId && m.eventId === curId) {
      const ev = byId.get(curId);
      if (m.ok) {
        if (!m.event || m.event.id !== curId || !Array.isArray(m.event.checkpoints))
          return;
        const data = m.event;
        const previous = ev.checkpoints;
        // Older hosts may omit list-only members, summaries or checkpoint projections.
        for (const [key, value] of Object.entries(data)) {
          if (Array.isArray(value) && !value.length && ev[key]?.length) continue;
          if (!value && ev[key]) continue;
          if (key === "skills" && !value.touched && ev.skills.touched) continue;
          if (key === "sections") {
            for (const [name, text] of Object.entries(value))
              if (text) ev.sections[name] = text;
          } else ev[key] = value;
        }
        ev.checkpoints.forEach((cp, i) => {
          const summary = previous[i];
          if (!summary) return;
          if (!cp.panels.length) cp.panels = summary.panels;
          if (!cp.fallbackText) cp.fallbackText = summary.fallbackText;
        });
        stateOf.set(curId, "full");
        indexEvent(ev);
        // /event-list can omit skills, the singular outcome and pause reason.
        // Keep the selected button (and keyboard focus) in place while filling them.
        const card = Array.from(body.querySelectorAll(".card")).find((row) => row.dataset.id === curId);
        if (card) renderCard(ev, card);
        renderNow();
      } else stateOf.set(curId, "fallback");
      renderDetail(ev, true);
    } else if (m.type === "meta") {
      if (m.hostTheme && m.hostTheme !== meta.hostTheme) {
        meta.hostTheme = m.hostTheme;
        if (themeMode() === "auto") applyTheme("auto");
      }
      const languageChanged = m.locale && meta.locale !== m.locale;
      const scopeChanged = meta.totalAll !== m.totalAll || meta.scope !== m.scope;
      for (const key of ["locale", "scope", "unarchivedCount", "totalAll"])
        if (m[key] != null) meta[key] = m[key];
      if (languageChanged) translate();
      else {
        renderStats();
        renderNow();
        if (scopeChanged) renderResults();
      }
    } else if (m.type === "copy-result" && pending.delete(m.reqId)) {
      toast(L(m.ok ? "copied" : "copyFailed"));
    }
  }
  function keydown(e) {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      if (document.body.classList.contains("rail-sheet"))
        document.body.classList.remove("rail-sheet");
      else if (overlay() && detailOpen) setDetailOpen(false);
      else {
        resetFilters();
        q.blur();
      }
      return;
    }
    if (e.target === q) return;
    if (e.key === "/") {
      e.preventDefault();
      q.focus();
      return;
    }
    if (!matches.length || !["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const pos = matches.indexOf(byId.get(curId));
    const next =
      pos < 0
        ? 0
        : Math.min(
            matches.length - 1,
            Math.max(0, pos + (e.key === "ArrowDown" ? 1 : -1)),
          );
    select(matches[next].id, { scroll: true, openDetail: true });
  }
  function boot() {
    window.addEventListener("message", receive);
    window.addEventListener("keydown", keydown);
    let width = window.innerWidth;
    window.addEventListener("resize", () => {
      if (width === window.innerWidth) return;
      width = window.innerWidth;
      resize();
      if (viewMode === "lanes") renderResults();
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
      if (themeMode() === "auto") applyTheme("auto");
    });
    $("dtoggle").addEventListener("click", () => setDetailOpen(!detailOpen));
    $("themebtn").addEventListener("click", cycleTheme);
    $("nav-rail").addEventListener("click", () =>
      document.body.classList.toggle("rail-sheet"),
    );
    $("scrim").addEventListener("click", () => {
      document.body.classList.remove("rail-sheet");
      if (overlay() && detailOpen) setDetailOpen(false);
    });
    $("clear").addEventListener("click", resetFilters);
    q.addEventListener("input", applyFilters);
    mid.addEventListener("scroll", scrollStream, { passive: true });
    resize();
    translate();
    if (DATA.params?.search) {
      q.value = DATA.params.search;
      applyFilters();
    }
    if (N) {
      const initial = byId.get(DATA.params?.selection) || matches[0] || EV[N - 1];
      select(initial.id, { initial: true });
    }
    post("ready", { curId });
  }
  boot();
})();
`

/** 各块物理量（供套件断言，免得每次 .length） */
export const EV4_PROTO_SIZES = Object.freeze({
  head: EV4_PROTO_HEAD.length,
  theme: EV4_PROTO_THEME_SCRIPT.length,
  css: EV4_PROTO_CSS.length,
  bodyShell: EV4_PROTO_BODY_SHELL.length,
  runtime: EV4_PROTO_RUNTIME.length,
})

/** 拼装顺序（可断言，防重复/漏拼） */
export const EV4_PROTO_PART_ORDER = Object.freeze([
  "head", "theme", "css", "bodyShell", "payload", "runtime",
])

/**
 * 拼一份完整可跑的 iframe HTML。
 * @param {object} payload 事件数据（原型 schema: { events: [...] }）
 * @returns {string}
 */
/**
 * 用真实统计替换外壳里**硬编码**的 chips 数字（原型里写死 839/127/839/26/24.4%）。
 * ★不替换的话：明明只有 2 个事件，顶栏却显示「事件 127」= 假数据。
 */
function patchShellStatsPre(shell, stats) {
  const s = stats || {}
  let out = shell
  const subs = [
    [/文档 <b>\d+<\/b>/, '文档 <b>' + (s.docs != null ? s.docs : 0) + '</b>'],
    [/事件 <b>\d+<\/b>/, '事件 <b>' + (s.events != null ? s.events : 0) + '</b>'],
    [/检查点 <b>\d+<\/b>/, '检查点 <b>' + (s.checkpoints != null ? s.checkpoints : 0) + '</b>'],
    [/最大事件 <b>\d+ 点<\/b>/, '最大事件 <b>' + (s.maxEvent != null ? s.maxEvent : 0) + ' 点</b>'],
    [/单检查点 <b>[\d.]+%<\/b>/, '单检查点 <b>' + (s.singleCpPct != null ? s.singleCpPct : 0) + '%</b>'],
  ]
  for (const [re, rep] of subs) out = out.replace(re, rep)
  return out
}

/**
 * 拼一份完整可跑的 iframe HTML。
 * @param {object} payload 事件数据（原型 schema: { events: [...] }）
 * @returns {string}
 */
export function buildEv4IframeHtmlPre(payload) {
  const p = payload && typeof payload === "object" ? payload : { events: [] }
  const json = JSON.stringify(p).replace(/</g, "\\u003c")
  const shell = patchShellStatsPre(EV4_PROTO_BODY_SHELL, p.stats)
  return [
    EV4_PROTO_HEAD,
    EV4_PROTO_THEME_SCRIPT,
    EV4_PROTO_CSS,
    shell,
    '<script type="application/json" id="payload">' + json + '</script>',
    '<script>' + EV4_PROTO_RUNTIME + '</script>',
    '</body></html>',
  ].join('\n')
}
