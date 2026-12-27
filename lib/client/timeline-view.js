/* ==========================================================================
 * lib/client/timeline-view.js — 进展与记忆 · 原生右栏时间线视图
 *
 * 纯 UMD / 工厂模块：不依赖全局 React、不含 ESM import、不硬编码 fetch 路径。
 * Lead 在 lib/client.js 工厂闭包内调用：
 *   createTimelineComponents({ h, React, useState, useEffect, useMemo, useRef, api })
 * 所有样式类名统一 `.dam-tl-` 前缀，颜色/圆角/表面只读宿主 --dsw-alias-* 变量。
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DamTimelineViewModule = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GRADE_LABELS = {
    A: 'A · 已核验原话',
    B: 'B · 原随记 / 写入上下文（未核验）',
    C: 'C · 可能相关的对话（未核验）',
    D: 'D · 未定位出处'
  };

  var NATIVE_VARS_USED = [
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-specific-sidebar-fill',
    '--dsw-alias-interactive-bg-hover', '--dsw-alias-interactive-bg-active',
    '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-radius-md', '--dsw-radius-sm',
    '--dsw-alias-state-business-primary', '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-primary', '--dsw-alias-link', '--dsw-elevation-panel'
  ];

  var TIMELINE_CSS_TEXT = [
    ".dam-tl-root, .dam-tl-root * { box-sizing: border-box }",
    ".dam-tl-root { container-type: inline-size; container-name: dam-tl; position: relative; width: 100%; max-width: 100%; min-width: 0; height: 100%; overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: var(--dsh-content-font-size, 13px); line-height: 1.45; background: var(--dsw-alias-bg-base, transparent); overflow-wrap: anywhere; scrollbar-width: thin }",
    ".dam-tl-root h2, .dam-tl-root h3, .dam-tl-root h4, .dam-tl-root p, .dam-tl-root ul, .dam-tl-root li { margin: 0; padding: 0 }",
    ".dam-tl-root ul { list-style: none }",
    ".dam-tl-root button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; transition: background-color 120ms ease, color 120ms ease }",
    ".dam-tl-root button:disabled { cursor: default; opacity: .5 }",
    ".dam-tl-root :is(button, [role=button]):focus-visible { outline: 2px solid var(--dsw-alias-link); outline-offset: 2px; border-radius: var(--dsw-radius-sm) }",
    ".dam-tl-num { font-variant-numeric: tabular-nums }",
    ".dam-tl-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 10px 12px 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l1) }",
    ".dam-tl-top-title { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary) }",
    ".dam-tl-top-scope { font-size: 11px; color: var(--dsw-alias-label-tertiary); font-weight: 400 }",
    ".dam-tl-body { padding: 8px 12px 16px 20px; position: relative; min-width: 0; max-width: 100% }",
    ".dam-tl-sec { position: relative }",
    ".dam-tl-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 28px; margin-bottom: 4px }",
    ".dam-tl-sec-title { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary) }",
    ".dam-tl-sec-sub { font-size: 11px; font-weight: 400; color: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-link { display: inline-flex; align-items: center; justify-content: center; min-height: 22px; padding: 1px 6px; border-radius: var(--dsw-radius-sm); font-size: 11px; line-height: 1.4; color: var(--dsw-alias-label-secondary); white-space: nowrap }",
    ".dam-tl-link:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary) }",
    ".dam-tl-link[aria-pressed=true], .dam-tl-link[aria-expanded=true] { background: var(--dsw-alias-interactive-bg-active); color: var(--dsw-alias-label-primary) }",
    ".dam-tl-track { position: relative; padding-left: 14px }",
    ".dam-tl-track:before { content: \"\"; position: absolute; top: 2px; bottom: 6px; left: 3px; border-left: 1px solid var(--dsw-alias-border-l1) }",
    ".dam-tl-track-future:before { border-left-style: dashed }",
    ".dam-tl-fitem { position: relative; padding: 5px 0 5px 4px; display: flex; align-items: baseline; gap: 8px; min-width: 0 }",
    ".dam-tl-fitem:before { content: \"\"; position: absolute; left: -15px; top: 10px; width: 6px; height: 6px; border: 1px solid var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-base); transform: rotate(45deg) }",
    ".dam-tl-fitem-main { flex: 1; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere }",
    ".dam-tl-fitem-meta { flex: none; display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums }",
    ".dam-tl-prio { font-size: 10px; color: var(--dsw-alias-label-secondary); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 4px; padding: 0 3px; line-height: 15px }",
    ".dam-tl-note { padding: 3px 0; font-size: 11px; line-height: 1.45; color: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-sched-empty { font-size: 11px; color: var(--dsw-alias-label-tertiary); padding: 2px 0 4px }",
    ".dam-tl-now { position: relative; display: flex; align-items: center; gap: 8px; margin: 10px -12px 8px -20px; padding: 6px 12px 6px 14px; border-radius: 4px }",
    ".dam-tl-now-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-business-primary) }",
    ".dam-tl-now-label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; white-space: nowrap }",
    ".dam-tl-now-line { flex: 1; height: 0; border-top: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, var(--dsw-alias-border-l1)) }",
    ".dam-tl-card { position: relative; margin: 0 0 6px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)); overflow: hidden }",
    ".dam-tl-card:hover { border-color: var(--dsw-alias-border-l2) }",
    ".dam-tl-card-open { display: block; width: 100%; text-align: start; padding: 8px 10px 7px; border-radius: 0 }",
    ".dam-tl-card-open:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover) }",
    ".dam-tl-card-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: nowrap; gap: 6px; min-width: 0 }",
    ".dam-tl-card-name { min-width: 0; flex: 1; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere }",
    ".dam-tl-card-time { flex: none; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums }",
    ".dam-tl-badge { display: inline-flex; align-items: center; gap: 4px; flex: 0 1 auto; min-width: 0; font-size: 10px; line-height: 16px; color: var(--dsw-alias-label-secondary); white-space: nowrap }",
    ".dam-tl-card-head > .dam-tl-card-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }",
    ".dam-tl-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-dot[data-tone=active] { background: var(--dsw-alias-state-business-primary) }",
    ".dam-tl-dot[data-tone=ok] { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 70%, var(--dsw-alias-label-primary)) }",
    ".dam-tl-dot[data-tone=warn] { background: var(--dsw-alias-state-warn-primary) }",
    ".dam-tl-dot[data-tone=muted] { background: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-card-text { margin-top: 3px; font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.45; overflow-wrap: anywhere }",
    ".dam-tl-card-next { margin-top: 2px; font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.4; overflow-wrap: anywhere }",
    ".dam-tl-card-next > span:first-child { color: var(--dsw-alias-label-tertiary); margin-right: 4px }",
    ".dam-tl-card-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; column-gap: 6px; row-gap: 2px; margin-top: 6px; padding-top: 4px; border-top: 0.5px solid var(--dsw-alias-border-l1); min-width: 0 }",
    ".dam-tl-card-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; min-width: 0 }",
    ".dam-tl-card-actions { display: flex; align-items: center; gap: 2px; flex: none }",
    ".dam-tl-focus-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px }",
    ".dam-tl-past-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; margin: 10px 0 6px }",
    ".dam-tl-seg { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border-radius: var(--dsw-radius-sm); background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); max-width: 100% }",
    ".dam-tl-seg-btn { flex: 1 1 auto; min-width: 0; padding: 2px 7px; min-height: 22px; border-radius: 6px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); white-space: nowrap }",
    ".dam-tl-seg-btn[aria-pressed=true] { background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); font-weight: 500 }",
    ".dam-tl-day-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; padding: 9px 0 5px; font-size: 11px; font-weight: 500; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums }",
    ".dam-tl-day-count { font-weight: 400; color: var(--dsw-alias-label-tertiary); font-size: 10px }",
    ".dam-tl-cp-list { border-top: 0.5px solid var(--dsw-alias-border-l1); padding: 2px 8px 6px; min-width: 0 }",
    ".dam-tl-cp-row { display: flex; align-items: baseline; gap: 6px; padding: 5px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l1); font-size: 11px }",
    ".dam-tl-cp-row:last-child { border-bottom: 0 }",
    ".dam-tl-cp-time { flex: none; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; min-width: 34px }",
    ".dam-tl-cp-text { flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere }",
    ".dam-tl-cp-btn { flex: none; font-size: 10px; padding: 1px 4px }",
    ".dam-tl-pager { display: flex; justify-content: center; gap: 6px; padding: 8px 0 4px }",
    ".dam-tl-more-btn { min-height: 28px; padding: 3px 10px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)); font-size: 11px; color: var(--dsw-alias-label-secondary) }",
    ".dam-tl-more-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary) }",
    ".dam-tl-bottom-bar { position: sticky; bottom: 0; display: flex; justify-content: center; padding: 6px 12px 8px; background: color-mix(in srgb, var(--dsw-alias-bg-base) 92%, transparent) }",
    ".dam-tl-empty { padding: 14px 12px; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-err { padding: 6px 0; font-size: 11px; color: var(--dsw-alias-state-warn-primary) }",
    ".dam-tl-drawer { margin: 6px 0 4px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)); overflow: hidden; animation: dam-tl-in 120ms ease-out; max-width: 100% }",
    ".dam-tl-drawer-anchor { display: block; margin: 4px 8px 8px; min-width: 0 }",
    ".dam-tl-cp-item { padding: 0 !important }",
    "@keyframes dam-tl-in { from { opacity: .7 } to { opacity: 1 } }",
    ".dam-tl-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; padding: 9px 10px 7px; border-bottom: 0.5px solid var(--dsw-alias-border-l1) }",
    ".dam-tl-grade { display: flex; flex-direction: column; gap: 3px; min-width: 0; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary); line-height: 1.4 }",
    ".dam-tl-grade-sub { font-size: 10px; font-weight: 400; color: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-drawer-body { padding: 8px 10px; max-height: 320px; overflow-y: auto; overflow-x: hidden }",
    ".dam-tl-msg { padding: 6px 8px; margin-bottom: 4px; border-radius: var(--dsw-radius-sm); border-inline-start: 2px solid transparent; background: transparent }",
    ".dam-tl-msg-target { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent); border-inline-start: 2px solid var(--dsw-alias-state-business-primary) }",
    ".dam-tl-msg-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 10px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; margin-bottom: 3px }",
    ".dam-tl-msg-role { font-weight: 500; color: var(--dsw-alias-label-secondary) }",
    ".dam-tl-msg-target .dam-tl-msg-role { color: var(--dsw-alias-label-primary) }",
    ".dam-tl-msg-text { font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere }",
    ".dam-tl-hit { display: block; width: 100%; text-align: start; padding: 7px 8px; margin-bottom: 5px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); }",
    ".dam-tl-hit:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover) }",
    ".dam-tl-hit-title { font-size: 11px; color: var(--dsw-alias-label-primary); margin-bottom: 2px }",
    ".dam-tl-hit-snip { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.45; overflow-wrap: anywhere }",
    ".dam-tl-inbox-box { margin: 4px 0 8px; padding: 7px 8px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; overflow-wrap: anywhere }",
    ".dam-tl-file-ref { margin: 4px 0; font-size: 11px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere }",
    ".dam-tl-drawer-foot { display: flex; flex-wrap: wrap; gap: 5px; padding: 8px 10px 10px; border-top: 0.5px solid var(--dsw-alias-border-l1) }",
    ".dam-tl-btn { min-height: 28px; padding: 3px 8px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); font-size: 11px; line-height: 1.4; color: var(--dsw-alias-label-primary); }",
    ".dam-tl-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover) }",
    ".dam-tl-btn[data-primary=true] { border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, var(--dsw-alias-border-l2)); color: var(--dsw-alias-state-business-primary) }",
    ".dam-tl-drawer-note { padding: 0 10px 8px; font-size: 10px; line-height: 1.4; color: var(--dsw-alias-label-tertiary) }",
    ".dam-tl-bottom-bar { display: none }",
    "@container dam-tl (max-width: 320px) {",
    "  .dam-tl-body { padding-left: 14px; padding-right: 8px }",
    "  .dam-tl-now { margin-left: -14px; margin-right: -8px; max-width: calc(100% + 22px); padding-left: 10px; padding-right: 8px }",
    "  .dam-tl-track { padding-left: 11px }",
    "  .dam-tl-fitem:before { left: -12px }",
    "  .dam-tl-sec-head, .dam-tl-past-head { flex-wrap: wrap; row-gap: 2px; column-gap: 4px }",
    "  .dam-tl-seg { flex: 0 1 auto; max-width: 100% }",
    "  .dam-tl-seg-btn { padding: 2px 6px }",
        "  .dam-tl-card-head > .dam-tl-card-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis }",
    "  .dam-tl-card-foot { column-gap: 4px }",
    "  .dam-tl-drawer-foot { gap: 4px }",
    "  .dam-tl-drawer-foot .dam-tl-btn { padding: 3px 6px }",
    "  .dam-tl-drawer-head { padding: 7px 8px 6px }",
    "  .dam-tl-drawer-body { padding: 6px 8px; max-height: 240px }",
    "}",
    ".dam-tl-root ::-webkit-scrollbar { width: 6px; height: 6px }",
    ".dam-tl-root ::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-bg-l2, rgba(128,128,128,.25)); border-radius: 3px }",
    "@media (prefers-reduced-motion: reduce) { .dam-tl-drawer { animation: none } .dam-tl-root * { transition: none !important } }",
      ].join("\n");

  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function fmtTime(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return "";
    var d = new Date(n);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtDayCn(dayStr) {
    if (!dayStr || typeof dayStr !== "string") return "";
    var parts = dayStr.split("-");
    if (parts.length !== 3) return dayStr;
    return Number(parts[1]) + " 月 " + Number(parts[2]) + " 日";
  }
  function localDayKey(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function memoryDayOf(ts, boundaryMinutes) {
    var b = Number(boundaryMinutes);
    if (!Number.isFinite(b)) b = 450;
    return localDayKey(new Date(Number(ts) - b * 60000));
  }
  function dayRelLabel(day, boundaryMinutes, nowTs) {
    if (!day) return "";
    var b = Number.isFinite(Number(boundaryMinutes)) ? Number(boundaryMinutes) : 450;
    var now = Number.isFinite(Number(nowTs)) ? Number(nowTs) : Date.now();
    var today = memoryDayOf(now, b);
    var yesterday = memoryDayOf(now - 86400000, b);
    var base = fmtDayCn(day);
    if (day === today) return "今天 · " + base;
    if (day === yesterday) return "昨天 · " + base;
    return base;
  }
  function mergeApi(depsApi, propsApi) {
    var out = {};
    var k;
    if (depsApi) for (k in depsApi) if (Object.prototype.hasOwnProperty.call(depsApi, k)) out[k] = depsApi[k];
    if (propsApi) for (k in propsApi) if (Object.prototype.hasOwnProperty.call(propsApi, k)) out[k] = propsApi[k];
    return out;
  }
  function rawGradeOf(ev) {
    if (!ev || typeof ev !== "object") return "D";
    var g = String(ev.grade || ev.level || "D").toUpperCase();
    if ("ABCD".indexOf(g) === -1) g = "D";
    // A 级完整性保护：缺目标 seq / 部分命中 / 明确未完整时不得展示已核验标签
    if (g === "A" && (ev.complete === false || ev.partial === true || (Array.isArray(ev.missingSeqs) && ev.missingSeqs.length > 0))) return "B";
    return g;
  }
  function copyTextSafe(text) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
      }
    } catch (e0) {}
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      if (typeof document === "undefined") return false;
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "readonly");
      ta.style.position = "fixed"; ta.style.left = "-9999px"; ta.style.opacity = "0";
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand("copy");
      ta.parentNode.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  function createTimelineComponents(deps) {
    deps = deps || {};
    var h = deps.h || (deps.React && deps.React.createElement);
    if (typeof h !== "function") throw new Error("createTimelineComponents: h is required");
    var useState = deps.useState || deps.React.useState.bind(deps.React);
    var useEffect = deps.useEffect || deps.React.useEffect.bind(deps.React);
    var useMemo = deps.useMemo || (deps.React && deps.React.useMemo ? deps.React.useMemo.bind(deps.React) : function (fn) { return fn(); });
    var useRef = deps.useRef || deps.React.useRef.bind(deps.React);
    var depsApi = deps.api || {};

    /* 小组件桥：只在确认 typeof useProjection === "function" 后由外层挂载，
     * 顶层无条件调用 useProjection("timeline")，经 onPlanChange 把值交回主视图。 */
    function TimelinePlanBridge(props) {
      var view = props.useProjection("timeline");
      useEffect(function () {
        if (typeof props.onPlanChange === "function") props.onPlanChange(view);
      }, [view, props.onPlanChange]);
      return null;
    }

    function TimelineDrawer(props) {
      var copiedPair = useState("");
      var copied = copiedPair[0], setCopied = copiedPair[1];
      var inboxOpenPair = useState(false);
      var inboxOpen = inboxOpenPair[0], setInboxOpen = inboxOpenPair[1];
      useEffect(function () {
        if (!props.open) return undefined;
        function onKeyDown(e) { if (e && e.key === "Escape" && typeof props.onClose === "function") props.onClose(); }
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onKeyDown);
          return function () { window.removeEventListener("keydown", onKeyDown); };
        }
        return undefined;
      }, [props.open, props.onClose]);

      if (!props.open) return null;
      var ev = props.evidence;
      var grade = rawGradeOf(ev);
      var api = mergeApi(depsApi, props.api);
      var source = (ev && ev.source && typeof ev.source === "object") ? ev.source : null;
      var srcSessionId = source && source.sessionId ? String(source.sessionId) : (ev && ev.sessionId ? String(ev.sessionId) : "");
      var srcSeqs = source && Array.isArray(source.seqs) && source.seqs.length ? source.seqs : (ev && Array.isArray(ev.seqs) ? ev.seqs : []);
      var firstSeq = srcSeqs.length ? Number(srcSeqs[0]) : (source && source.seq != null ? Number(source.seq) : null);
      // D 级绝不渲染任何对话正文或候选命中片段
      var messages = grade === "D" || !ev || !Array.isArray(ev.messages) ? [] : ev.messages;
      var hits = grade === "D" || !ev || !Array.isArray(ev.hits) ? [] : ev.hits;
      var filePath = ev && (ev.filePath || (ev.file && ev.filePath) || (ev.file && ev.file.filePath)) ? String(ev.filePath || ev.file.filePath) : "";
      var fileLine = ev && Number(ev.line || (ev.openFile && ev.openFile.line)) > 0 ? Number(ev.line || (ev.openFile && ev.openFile.line)) : null;
      var inboxContent = ev && (ev.inboxText || (ev.inboxRecord && (ev.inboxRecord.text || ev.inboxRecord.content || ev.inboxRecord.note))) ? String(ev.inboxText || ev.inboxRecord.text || ev.inboxRecord.content || ev.inboxRecord.note) : "";
      var hasInbox = !!(ev && (ev.inboxRecordId || ev.inboxRecord || inboxContent || ev.kindLabel === "inbox-source"));
      var canOpenSession = !!srcSessionId && grade !== "D";
      var canCopy = !!srcSessionId && grade !== "D";
      var copyPayload = JSON.stringify({ sessionId: srcSessionId, seq: firstSeq });

      var bodyNodes = [];
      if (props.loading) {
        bodyNodes.push(h("div", { key: "loading", className: "dam-tl-note" }, "正在核对出处与对话窗口…"));
      } else {
        if (ev && ev.reason && (grade === "D" || grade === "C")) {
          var reasonText = ev.reason === "evidence-api-disabled" ? "当前环境未启用原话核验接口，仅保留本地检查点记录。" : null;
          if (reasonText) bodyNodes.push(h("div", { key: "reason-note", className: "dam-tl-note" }, reasonText));
        }
        if (grade === "D") {
          bodyNodes.push(h("div", { key: "d-empty", className: "dam-tl-note", "data-dam-tl-d-empty": "1" },
            "仅有检查点本地记录，未定位到可核验的对话出处。找不到不等于从未发生，组件不会补造原文。"));
        }
        if (grade !== "D" && filePath) {
          bodyNodes.push(h("div", { key: "file-ref", className: "dam-tl-file-ref" }, "文件依据：" + filePath + (fileLine ? " · 第 " + fileLine + " 行" : "")));
        }
        if (grade !== "D" && (hasInbox || inboxContent) && inboxContent) {
          bodyNodes.push(h("div", { key: "inbox-box", className: "dam-tl-inbox-box" }, inboxContent));
        }
        if (messages.length) {
          bodyNodes.push(h("div", { key: "msgs", "data-dam-tl-messages": String(grade) },
            messages.map(function (m, idx) {
              var isTarget = !!m.target;
              var roleLabel = m.role === "user" ? (m.legacyUser && !m.humanSource ? "历史用户记录" : "用户") : "助手";
              var timeLabel = fmtTime(m.at || m.time);
              return h("div", { key: "m-" + (m.seq != null ? m.seq : idx), className: isTarget ? "dam-tl-msg dam-tl-msg-target" : "dam-tl-msg", "data-target": isTarget ? "true" : "false" },
                h("div", { className: "dam-tl-msg-head" },
                  h("span", { className: "dam-tl-msg-role" }, roleLabel + (isTarget ? " · 目标消息" : " · 邻近上下文")),
                  h("span", null, (timeLabel ? timeLabel + " · " : "") + (m.seq != null ? "seq " + m.seq : ""))),
                h("div", { className: "dam-tl-msg-text" }, String(m.text || "")));
            })));
        } else if (grade !== "D" && grade !== "C" && !props.loading && !inboxContent && !filePath) {
          bodyNodes.push(h("div", { key: "no-msg", className: "dam-tl-note" }, "该等级暂未返回可展示的消息窗口。"));
        }
        if (hits.length) {
          bodyNodes.push(h("div", { key: "hits" }, hits.map(function (hit, i) {
            var openHit = api.fetchEvidence && props.onFetchHit;
            return h("button", { key: "hit-" + (hit.hitKey || i), type: "button", className: "dam-tl-hit", disabled: !openHit, onClick: function () { if (props.onFetchHit) props.onFetchHit(hit); } },
              h("div", { className: "dam-tl-hit-title" }, (hit.title || "相关候选") + (hit.at ? " · " + fmtTime(hit.at) : "")),
              h("div", { className: "dam-tl-hit-snip" }, String(hit.snippet || hit.text || "")));
          })));
        }
        if (ev && Array.isArray(ev.warnings) && ev.warnings.length) {
          bodyNodes.push(h("div", { key: "warn", className: "dam-tl-note" }, String(ev.warnings[0])));
        }
      }

      var footButtons = [];
      if (canOpenSession) {
        footButtons.push(h("button", { key: "open-sess", type: "button", className: "dam-tl-btn", disabled: typeof api.openSession !== "function", title: typeof api.openSession === "function" ? "在主视图打开该来源会话" : "当前环境未启用打开会话能力", onClick: function () { if (typeof api.openSession === "function") api.openSession(srcSessionId); } }, "打开来源会话"));
      }
      if (canCopy) {
        footButtons.push(h("button", { key: "copy-loc", type: "button", className: "dam-tl-btn", onClick: function () {
          copyTextSafe(copyPayload).then(function (ok) { setCopied(ok ? "已复制会话与位置" : "已生成位置信息（当前环境限制自动复制）"); });
        } }, copied || "复制会话与位置"));
      }
      if (filePath && grade !== "D") {
        var fLabel = fileLine ? "打开文件到第 " + fileLine + " 行" : "打开文件依据";
        footButtons.push(h("button", { key: "open-file", type: "button", className: "dam-tl-btn", disabled: typeof api.openSourceFile !== "function", title: typeof api.openSourceFile === "function" ? "在右栏打开文件" : "当前环境未启用文件打开能力", onClick: function () { if (typeof api.openSourceFile === "function") api.openSourceFile(filePath, fileLine || undefined); } }, fLabel));
      }
      if (hasInbox) {
        var canFetchInbox = typeof api.fetchInboxRecord === "function" && ev && ev.inboxRecordId && !inboxContent;
        footButtons.push(h("button", { key: "inbox-btn", type: "button", className: "dam-tl-btn", disabled: !inboxContent && !canFetchInbox && !api.openInboxRecord, onClick: function () {
          if (inboxContent) { setInboxOpen(function (v) { return !v; }); return; }
          if (typeof api.openInboxRecord === "function" && (!ev || !ev.inboxRecordId)) { api.openInboxRecord(ev && ev.inboxRecordId); return; }
          if (canFetchInbox && typeof props.onLoadInbox === "function") { props.onLoadInbox(ev.inboxRecordId); return; }
          setInboxOpen(function (v) { return !v; });
        } }, "查看原始随记"));
      }
      if (grade === "D" || grade === "C") {
        if (typeof api.fetchEvidence === "function" && props.target && props.target.eventId && props.target.cpKey) {
          footButtons.push(h("button", { key: "search-cand", type: "button", className: "dam-tl-btn", disabled: !!props.loading, onClick: function () { if (props.onSearchCandidates) props.onSearchCandidates(); } }, "查找可能相关的对话"));
        }
      }

      return h("section", { className: "dam-tl-drawer", role: "region", "aria-label": "出处预览", "data-grade": grade, tabIndex: -1 },
        h("div", { className: "dam-tl-drawer-head" },
          h("div", { className: "dam-tl-grade" },
            h("span", { className: "dam-tl-grade-label" }, GRADE_LABELS[grade]),
            h("span", { className: "dam-tl-grade-sub" }, grade === "D" ? "仅本地记录 · 不展示未核实原文" : (ev && ev.kindLabel && ev.label ? String(ev.label) : (props.targetLabel ? "检查点 · " + props.targetLabel : "原话预览")))),
          h("button", { type: "button", className: "dam-tl-link", onClick: function () { if (props.onClose) props.onClose(); } }, "关闭")),
        h("div", { className: "dam-tl-drawer-body" }, bodyNodes),
        footButtons.length ? h("div", { className: "dam-tl-drawer-foot" }, footButtons) : null,
        h("div", { className: "dam-tl-drawer-note" }, canOpenSession ? "打开会话将切换主视图，原话定位与高亮仅在预览内完成。按 Esc 关闭。" : "按 Esc 关闭预览"));
    }

    function UnifiedTimelineView(props) {
      props = props || {};
      var sessionId = props.sessionId ? String(props.sessionId) : "";
      var api = mergeApi(depsApi, props.api);
      var initialSnapshot = props.snapshot || props.initialSnapshot || null;
      var snapPair = useState(initialSnapshot);
      var snapshot = snapPair[0], setSnapshot = snapPair[1];
      var loadErrPair = useState("");
      var loadErr = loadErrPair[0], setLoadErr = loadErrPair[1];
      var loadingPair = useState(false);
      var loading = loadingPair[0], setLoading = loadingPair[1];
      var modePair = useState(props.initialMode || "groups");
      var mode = modePair[0], setMode = modePair[1];
      var extraPair = useState({ items: [], nextCursor: null });
      var extra = extraPair[0], setExtra = extraPair[1];
      var pagingPair = useState(false);
      var paging = pagingPair[0], setPaging = pagingPair[1];
      var futureAllPair = useState(false);
      var futureAll = futureAllPair[0], setFutureAll = futureAllPair[1];
      var expandedPair = useState({});
      var expanded = expandedPair[0], setExpanded = expandedPair[1];
      var detailPair = useState({});
      var details = detailPair[0], setDetails = detailPair[1];
      var hostPlanPair = useState(props.planView || null);
      var hostPlan = hostPlanPair[0], setHostPlan = hostPlanPair[1];
      var clockPair = useState(function () { return Date.now(); });
      var nowTs = clockPair[0], setNowTs = clockPair[1];
      var drawerPair = useState(props.initialDrawer ? { open: true, loading: false, evidence: props.initialDrawer, target: props.initialDrawerTarget || {}, targetLabel: props.initialDrawerLabel || "" } : { open: false, loading: false, evidence: null, target: {} });
      var drawer = drawerPair[0], setDrawer = drawerPair[1];
      var drawerRef = useRef(null);
      var nowRef = useRef(null);
      var reqSeqRef = useRef(0);
      var scrollRootRef = useRef(null);

      // 外层可受控注入 planView 或 initialDrawer（测试/截图确定性入口）
      useEffect(function () { if (props.planView !== undefined) setHostPlan(props.planView); }, [props.planView]);
      useEffect(function () { if (props.snapshot) setSnapshot(props.snapshot); }, [props.snapshot]);

      var handlePlanChange = useMemo(function () {
        return function (v) { setHostPlan(v || null); };
      }, []);

      // 时钟与快照拉取（全部在顶层 effect 内处理分支）
      useEffect(function () {
        var timer = setInterval(function () { setNowTs(Date.now()); }, 30000);
        return function () { clearInterval(timer); };
      }, []);

      useEffect(function () {
        var alive = true;
        var seq = ++reqSeqRef.current;
        setExtra({ items: [], nextCursor: null });
        setExpanded({}); setDetails({});
        if (!props.snapshot && typeof api.fetchSnapshot === "function" && sessionId && props.visible !== false) {
          setLoading(true); setLoadErr("");
          Promise.resolve(api.fetchSnapshot({ sessionId: sessionId, mode: mode, cursor: null, tz: (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined) })).then(function (res) {
            if (!alive || seq !== reqSeqRef.current) return;
            setLoading(false);
            if (res && (res.schema === "dam.timeline.v1" || Array.isArray(res.focus) || res.history)) {
              setSnapshot(res);
            } else {
              setLoadErr("当前后端未返回时间线快照格式（可能尚未开启灰度接口），仅显示已有会话计划");
            }
          }, function (err) {
            if (!alive || seq !== reqSeqRef.current) return;
            setLoading(false);
            setLoadErr("时间线快照暂不可用：" + String((err && err.message) || err || "未知错误"));
          });
        }
        return function () { alive = false; };
      }, [sessionId, mode, props.visible, !!props.snapshot, typeof api.fetchSnapshot === "function"]);

      // 切会话时关闭抽屉
      useEffect(function () { setDrawer({ open: false, loading: false, evidence: null, target: {} }); }, [sessionId]);

      useEffect(function () {
        if (drawer.open) {
          try {
            var rootEl = scrollRootRef.current ? (scrollRootRef.current.closest ? (scrollRootRef.current.closest(".dam-tl-root") || scrollRootRef.current) : scrollRootRef.current) : null;
            var anchorNode = (drawer.target && drawer.target.anchorId && typeof document !== "undefined") ? document.querySelector('[data-drawer-anchor="' + String(drawer.target.anchorId).replace(/"/g, "") + '"]') : null;
            var targetNode = anchorNode || drawerRef.current;
            if (targetNode && rootEl) {
              var sr = rootEl.getBoundingClientRect(), tr = targetNode.getBoundingClientRect();
              var delta = 0;
              if (tr.top < sr.top + 8) delta = tr.top - sr.top - 8;
              else if (tr.bottom > sr.bottom - 12) delta = Math.min(tr.top - sr.top - 24, tr.bottom - sr.bottom + 12);
              if (Math.abs(delta) > 1) rootEl.scrollTop += delta;
            }
          } catch (e) {}
        }
      }, [drawer.open, drawer.target && drawer.target.anchorId]);

      // Esc 兜底关闭（Drawer 自身已监听，外层保活无副作用）
      var focusList = snapshot && Array.isArray(snapshot.focus) ? snapshot.focus : [];
      var boundaryMinutes = snapshot && snapshot.timeBasis && snapshot.timeBasis.dayBoundaryMinutes != null ? snapshot.timeBasis.dayBoundaryMinutes : 450;

      // ── ① 未来项合并：官方活动树未完成任务 + upcomingActions ──
      var planItems = [];
      if (Array.isArray(props.planTasks)) {
        planItems = props.planTasks.map(function (t, i) { return typeof t === "string" ? { id: "pt-" + i, title: t, source: "plan" } : { id: "pt-" + (t.id || i), title: String(t.title || t.label || ""), source: "plan", priority: t.priority }; });
      } else if (hostPlan && typeof hostPlan === "object") {
        var trees = Array.isArray(hostPlan.trees) ? hostPlan.trees : [];
        var activeTree = null;
        for (var ti = 0; ti < trees.length; ti++) { if (trees[ti] && trees[ti].id === hostPlan.activeTreeId) { activeTree = trees[ti]; break; } }
        if (activeTree && Array.isArray(activeTree.tasks)) {
          activeTree.tasks.forEach(function (task, idx) {
            if (!task || task.retired || !task.title) return;
            var st = String(task.status || "pending");
            if (st === "done" || st === "completed" || st === "retired") return;
            planItems.push({ id: "task-" + (task.id || idx), title: String(task.title), source: "plan", priority: task.priority });
          });
        }
      }
      var upcomingRaw = Array.isArray(props.upcomingActions) ? props.upcomingActions : (snapshot && Array.isArray(snapshot.upcomingActions) ? snapshot.upcomingActions : []);
      var seenFuture = Object.create(null);
      planItems.forEach(function (it) { seenFuture[it.title.trim()] = true; });
      var memoryItems = [];
      upcomingRaw.forEach(function (u, idx) {
        var label = typeof u === "string" ? u : (u && (u.label || u.title));
        if (!label) return;
        label = String(label);
        if (seenFuture[label.trim()]) return;
        seenFuture[label.trim()] = true;
        memoryItems.push({ id: "up-" + ((u && u.eventId) || idx) + "-" + idx, title: label, source: "memory" });
      });
      // 未来排序：计划项在前（P0 优先稳定序），记忆下一步随后
      planItems.sort(function (a, b) {
        var pa = /^P[0-3]$/.test(a.priority || "") ? Number(a.priority.slice(1)) : 9;
        var pb = /^P[0-3]$/.test(b.priority || "") ? Number(b.priority.slice(1)) : 9;
        return pa - pb;
      });
      var allFuture = planItems.concat(memoryItems);
      var FUTURE_LIMIT = 4;
      var visibleFuture = futureAll ? allFuture : allFuture.slice(0, FUTURE_LIMIT);
      var schedules = Array.isArray(props.schedules) ? props.schedules : [];

      // ── 历史数据 ──
      var historyObj = snapshot && snapshot.history ? snapshot.history : null;
      var baseItems = historyObj && Array.isArray(historyObj.items) ? historyObj.items : [];
      var histItems = baseItems.concat(extra.items);
      var nextCursor = extra.nextCursor !== null ? extra.nextCursor : (snapshot && snapshot.nextCursor ? snapshot.nextCursor : null);

      function toggleGroup(group) {
        var gkey = group.key || (group.day + ":" + group.eventId);
        var nextOpen = !expanded[gkey];
        setExpanded(function (prev) { var n = Object.assign({}, prev); n[gkey] = nextOpen; return n; });
        if (!nextOpen || details[gkey] || group.checkpoints || group.items) return;
        if (typeof api.fetchDetail === "function") {
          setDetails(function (prev) { var n = Object.assign({}, prev); n[gkey] = { loading: true, items: [] }; return n; });
          Promise.resolve(api.fetchDetail({ sessionId: sessionId, eventId: group.eventId, id: group.eventId, day: group.day, op: "day" })).then(function (res) {
            var list = Array.isArray(res) ? res : (res && (Array.isArray(res.checkpoints) ? res.checkpoints : (Array.isArray(res.items) ? res.items : [])));
            setDetails(function (prev) { var n = Object.assign({}, prev); n[gkey] = { loading: false, items: list || [] }; return n; });
          }, function (err) {
            setDetails(function (prev) { var n = Object.assign({}, prev); n[gkey] = { loading: false, error: String((err && err.message) || err), items: [] }; return n; });
          });
        }
      }

      function openEvidence(target, labelText, anchorId) {
        var t = { sessionId: sessionId, eventId: target.eventId || "", cpKey: target.cpKey || target.representativeKey || target.key || "", anchorId: anchorId || "" };
        var mapped = props.evidenceMap && props.evidenceMap[t.cpKey] !== undefined ? props.evidenceMap[t.cpKey] : null;
        setDrawer({ open: true, loading: true, evidence: null, target: t, targetLabel: labelText || "" });
        if (mapped) {
          setDrawer({ open: true, loading: false, evidence: mapped, target: t, targetLabel: labelText || "" });
          return;
        }
        if (typeof api.fetchEvidence === "function") {
          Promise.resolve(api.fetchEvidence(Object.assign({}, t, { op: "verify" }))).then(function (res) {
            setDrawer(function (prev) { return Object.assign({}, prev, { open: true, loading: false, evidence: res || { grade: "D" } }); });
          }, function (err) {
            setDrawer(function (prev) { return Object.assign({}, prev, { open: true, loading: false, evidence: { grade: "D", reason: "evidence-read-failed", warnings: [String((err && err.message) || err)] } }); });
          });
        } else {
          setDrawer({ open: true, loading: false, evidence: { grade: "D", reason: "evidence-api-disabled" }, target: t, targetLabel: labelText || "" });
        }
      }

      function handleLoadInbox(rid) {
        if (typeof api.fetchInboxRecord !== "function") return;
        api.fetchInboxRecord(rid).then(function (rec) {
          var text = rec && (rec.text || rec.content || rec.note);
          setDrawer(function (prev) {
            return Object.assign({}, prev, { evidence: Object.assign({}, prev.evidence, { inboxRecord: rec, inboxText: text }) });
          });
        });
      }
      function handleSearchCandidates() {
        var t = Object.assign({}, drawer.target || {}, { _search: true });
        openEvidence(t, drawer.targetLabel, (drawer.target && drawer.target.anchorId) || "");
      }
      function handleFetchHit(hit) {
        if (typeof api.fetchEvidence !== "function") return;
        setDrawer(function (prev) { return Object.assign({}, prev, { loading: true }); });
        Promise.resolve(api.fetchEvidence({
          sessionId: sessionId,
          eventId: (drawer.target && drawer.target.eventId) || "",
          cpKey: (drawer.target && drawer.target.cpKey) || "",
          op: "window", hitKey: hit.hitKey,
        })).then(function (res) {
          setDrawer(function (prev) { return Object.assign({}, prev, { loading: false, evidence: res }); });
        });
      }
      function renderDrawerNode(anchorId) {
        if (!drawer.open) return null;
        var want = String(anchorId || "");
        var curAnchor = String((drawer.target && drawer.target.anchorId) || "");
        if (want ? curAnchor !== want : curAnchor !== "") return null;
        return h("div", { key: "drawer-at-" + (want || "fallback"), ref: drawerRef, className: "dam-tl-drawer-anchor", "data-drawer-anchor-host": want }, h(TimelineDrawer, {
          open: true, loading: drawer.loading, evidence: drawer.evidence, target: drawer.target, targetLabel: drawer.targetLabel,
          api: api, onClose: function () { setDrawer(function (prev) { return Object.assign({}, prev, { open: false }); }); },
          onLoadInbox: handleLoadInbox,
          onSearchCandidates: handleSearchCandidates,
          onFetchHit: handleFetchHit
        }));
      }

      function renderCpList(items, prefix, groupEventFallback) {
        if (!items.length) return h("div", { className: "dam-tl-note", style: { padding: "4px 8px" } }, "这一天暂无展开的检查点（可尝试刷新）");
        return h("ul", { className: "dam-tl-cp-list" }, items.slice(0, 80).map(function (cp, idx) {
          var cpKey = cp.key || cp.checkpointKey || (groupSafeKey(cp, idx));
          var anchorId = "cp:" + (cp.eventId || groupEventFallback || "") + ":" + cpKey;
          var isA = drawer.open && drawer.target && String(drawer.target.anchorId || "") === anchorId;
          return h("li", { key: prefix + "-cp-" + cpKey, className: "dam-tl-cp-item", "data-drawer-anchor": anchorId },
            h("div", { className: "dam-tl-cp-row" },
              h("span", { className: "dam-tl-cp-time" }, fmtTime(cp.at || cp.latestAt || cp.time)),
              h("span", { className: "dam-tl-cp-text" }, String(cp.summary || cp.text || cp.title || cp.label || "检查点")),
              h("button", { type: "button", className: "dam-tl-link dam-tl-cp-btn", "aria-expanded": isA ? "true" : "false", onClick: function () { openEvidence({ eventId: cp.eventId, cpKey: cpKey }, cp.summary || cp.text, anchorId); } }, "查看原话")),
            renderDrawerNode(anchorId));
        }));
      }
      function groupSafeKey(cp, idx) { return "idx" + idx + "-" + (cp.at || 0); }

      function renderGroupCard(group, gi) {
        var gkey = group.key || (group.day + ":" + group.eventId);
        var isOpen = !!expanded[gkey];
        var dState = details[gkey];
        var cpItems = group.checkpoints || group.items || (dState && dState.items) || [];
        var count = group.count != null ? Number(group.count) : cpItems.length;
        var statusText = group.eventStatus === "closed" ? "已完成" : group.eventStatus === "paused" ? "已暂停" : "";
        var cardContent = [
          h("div", { key: "h", className: "dam-tl-card-head" },
            h("span", { className: "dam-tl-card-name" }, group.eventName || group.title || "未命名事件"),
            statusText ? h("span", { className: "dam-tl-badge" }, h("i", { className: "dam-tl-dot", "data-tone": statusText === "已完成" ? "ok" : "muted" }), statusText) : null,
            h("span", { className: "dam-tl-card-time" }, fmtTime(group.latestAt || group.at))),
          group.summary ? h("div", { key: "s", className: "dam-tl-card-text" }, String(group.summary)) : null,
          h("div", { key: "f", className: "dam-tl-card-foot" },
            h("span", { className: "dam-tl-card-meta" }, (Number.isFinite(count) ? count : 0) + " 个检查点" + (isOpen ? " · 收起 ▴" : " · 展开 ▾")),
            h("div", { className: "dam-tl-card-actions" },
              h("button", { type: "button", className: "dam-tl-link", "aria-expanded": (drawer.open && drawer.target && drawer.target.anchorId === "group:" + gkey) ? "true" : "false", onClick: function (e) { if (e && e.stopPropagation) e.stopPropagation(); openEvidence(group, group.eventName, "group:" + gkey); } }, "查看原话")))
        ];
        var children = [
          h("div", { key: "main", role: "button", tabIndex: 0, className: "dam-tl-card-open", "aria-expanded": isOpen ? "true" : "false", onClick: function () { toggleGroup(group); }, onKeyDown: function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleGroup(group); } } }, cardContent)
        ];
        if (isOpen) {
          if (dState && dState.loading) children.push(h("div", { key: "ld", className: "dam-tl-note", style: { padding: "4px 10px" } }, "加载当天检查点…"));
          else if (dState && dState.error) children.push(h("div", { key: "er", className: "dam-tl-err", style: { padding: "4px 10px" } }, "加载失败：" + dState.error));
          else children.push(h("div", { key: "list" }, renderCpList(cpItems, gkey, group.eventId || "")));
        }
        children.push(renderDrawerNode("group:" + gkey));
        return h("li", { key: gkey || ("g-" + gi), className: "dam-tl-card", "data-group-key": gkey, "data-drawer-anchor": "group:" + gkey }, children);
      }

      // 过去分组：按记忆日聚合展示
      var daySections = [];
      var dayIndexMap = Object.create(null);
      histItems.forEach(function (item, idx) {
        var day = item.day || (item.at ? localDayKey(new Date(Number(item.at))) : "未知日期");
        if (!dayIndexMap[day]) {
          dayIndexMap[day] = { day: day, items: [] };
          daySections.push(dayIndexMap[day]);
        }
        dayIndexMap[day].items.push(item);
      });

      var planStatusNote = null;
      if (typeof props.useProjection !== "function" && !hostPlan && !props.planTasks) {
        planStatusNote = "当前环境未提供官方 Timeline 投影，已展示记忆中的下一步。";
      } else if (hostPlan && hostPlan.error) {
        planStatusNote = "官方任务投影暂不可用，已展示记忆中的下一步。";
      } else if (typeof props.useProjection === "function" && !hostPlan && !props.planTasks && !props.planTasksReady) {
        planStatusNote = "正在读取本会话计划（或官方 Timeline 尚未生成任务）…";
      }

      function scrollToNow() {
        var el = nowRef.current;
        if (!el) return;
        var reduce = false;
        try { reduce = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}
        try { var rEl = el.closest ? el.closest(".dam-tl-root") : null; if (rEl) { var sr = rEl.getBoundingClientRect(), tr = el.getBoundingClientRect(); rEl.scrollTop += (tr.top - sr.top) - (sr.height * 0.3); } else { el.scrollIntoView({ block: "center", inline: "nearest" }); } } catch (e2) {}
        try { if (typeof el.focus === "function") el.focus({ preventScroll: true }); } catch (e4) { try { el.focus(); } catch (e5) {} }
      }

      var futureSection = h("section", { className: "dam-tl-sec dam-tl-future", "aria-label": "未来计划" },
        h("div", { className: "dam-tl-sec-head" },
          h("h2", { className: "dam-tl-sec-title" }, "↑ 未来", h("span", { className: "dam-tl-sec-sub" }, "计划 · 下一步")),
          allFuture.length > FUTURE_LIMIT ? h("button", { type: "button", className: "dam-tl-link", "aria-expanded": futureAll ? "true" : "false", onClick: function () { setFutureAll(function (v) { return !v; }); } }, futureAll ? "收起未来项" : "展开全部 " + allFuture.length + " 项") : null),
        h("div", { className: "dam-tl-track dam-tl-track-future" },
          visibleFuture.length ? h("ul", null, visibleFuture.map(function (item) {
            return h("li", { key: item.id, className: "dam-tl-fitem" },
              h("span", { className: "dam-tl-fitem-main" }, item.title),
              h("span", { className: "dam-tl-fitem-meta" }, item.priority && /^P[0-3]$/.test(item.priority) ? h("span", { className: "dam-tl-prio" }, item.priority) : null, item.source === "plan" ? "计划" : "记忆"));
          })) : h("div", { className: "dam-tl-note" }, "暂无待办下一步"),
          schedules.length ? h("div", { className: "dam-tl-sched" }, schedules.slice(0, 3).map(function (s, i) {
            var sLabel = s.scheduledAt ? fmtTime(s.scheduledAt) + " " : "";
            return h("div", { key: "sc-" + (s.id || i), className: "dam-tl-fitem" },
              h("span", { className: "dam-tl-fitem-main" }, (s.title || s.label || "定时提醒")),
              h("button", { type: "button", className: "dam-tl-link", disabled: typeof api.openSchedule !== "function", onClick: function () { if (api.openSchedule) api.openSchedule(s); } }, sLabel + "定时"));
          })) : h("div", { className: "dam-tl-sched-empty" }, "定时提醒：无本会话排期或未接入"),
          planStatusNote ? h("div", { className: "dam-tl-note" }, planStatusNote) : null));

      var nowSection = h("section", { className: "dam-tl-now-wrap", "aria-label": "现在焦点" },
        h("div", { ref: nowRef, tabIndex: -1, className: "dam-tl-now" },
          h("span", { className: "dam-tl-now-dot" }),
          h("span", { className: "dam-tl-now-label" }, "现在 · " + fmtTime(nowTs)),
          h("span", { className: "dam-tl-now-line" })),
        loading && !snapshot ? h("div", { className: "dam-tl-note" }, "正在加载工作区焦点与历史…") : null,
        loadErr ? h("div", { className: "dam-tl-err" }, loadErr) : null,
        h("div", { className: "dam-tl-focus-list" },
          focusList.length ? focusList.map(function (f, i) {
            var reason = String(f.reason || "workspace-recent");
            var isNow = reason === "session" || reason === "bound";
            var badgeText = isNow ? "正在推进" : "最近推进";
            var cpCount = f.checkpointCount != null ? f.checkpointCount : f.count;
            var fAnchor = "focus:" + (f.eventId || i);
            var isFA = drawer.open && drawer.target && String(drawer.target.anchorId || "") === fAnchor;
            return h("article", { key: "focus-" + (f.eventId || i), className: "dam-tl-card", "data-focus-reason": reason, "data-drawer-anchor": fAnchor },
              h("div", { style: { padding: "8px 10px 7px" } },
                h("div", { className: "dam-tl-card-head" },
                  h("span", { className: "dam-tl-card-name" }, f.name || f.title || "焦点事件"),
                  h("span", { className: "dam-tl-badge" }, h("i", { className: "dam-tl-dot", "data-tone": isNow ? "active" : "muted" }), badgeText)),
                f.doing ? h("div", { className: "dam-tl-card-text" }, String(f.doing)) : null,
                f.next ? h("div", { className: "dam-tl-card-next" }, h("span", null, "下一步"), h("span", null, String(f.next))) : null,
                h("div", { className: "dam-tl-card-foot" },
                  h("span", { className: "dam-tl-card-meta" }, cpCount != null ? (cpCount + " 个检查点") : (f.lastProgressAt ? fmtTime(f.lastProgressAt) : "工作区事件")),
                  h("div", { className: "dam-tl-card-actions" },
                    typeof api.openEvent === "function" ? h("button", { type: "button", className: "dam-tl-link", onClick: function () { api.openEvent(f.eventId, sessionId); } }, "事件详情") : null,
                    h("button", { type: "button", className: "dam-tl-link", "aria-expanded": isFA ? "true" : "false", onClick: function () { openEvidence({ eventId: f.eventId, cpKey: f.representativeKey || f.cpKey || "" }, f.name, fAnchor); } }, "查看原话")))),
              renderDrawerNode(fAnchor));
          }) : h("div", { className: "dam-tl-note" }, snapshot ? "当前会话尚未关联事件" : "")));

      var pastBodyNodes;
      if (!histItems.length) {
        pastBodyNodes = [h("div", { key: "past-empty", className: "dam-tl-note" }, snapshot ? "暂无历史检查点记录" : "历史记录将在此处按记忆日聚合显示")];
      } else if (mode === "groups") {
        pastBodyNodes = daySections.map(function (sec) {
          var dayCount = sec.items.reduce(function (acc, g) { return acc + (Number(g.count) || 0); }, 0);
          return h("div", { key: "day-" + sec.day, className: "dam-tl-day-group" },
            h("h3", { className: "dam-tl-day-head" }, h("span", null, dayRelLabel(sec.day, boundaryMinutes, nowTs)), h("span", { className: "dam-tl-day-count" }, dayCount + " 点")),
            h("ul", null, sec.items.map(function (g, gi) { return renderGroupCard(g, gi); })));
        });
      } else {
        pastBodyNodes = daySections.map(function (sec) {
          return h("div", { key: "stream-day-" + sec.day, className: "dam-tl-day-group" },
            h("h3", { className: "dam-tl-day-head" }, h("span", null, dayRelLabel(sec.day, boundaryMinutes, nowTs))),
            renderCpList(sec.items, "stream-" + sec.day));
        });
      }

      var pagerNode = null;
      if (nextCursor && typeof api.fetchSnapshot === "function") {
        pagerNode = h("div", { className: "dam-tl-pager" },
          h("button", { type: "button", className: "dam-tl-more-btn", disabled: paging, onClick: function () {
            if (paging) return;
            setPaging(true);
            Promise.resolve(api.fetchSnapshot({ sessionId: sessionId, mode: mode, cursor: nextCursor, before: nextCursor })).then(function (res) {
              setPaging(false);
              if (res && res.history && Array.isArray(res.history.items)) {
                setExtra(function (prev) { return { items: prev.items.concat(res.history.items), nextCursor: res.nextCursor || null }; });
              } else {
                setExtra(function (prev) { return { items: prev.items, nextCursor: null }; });
              }
            }, function () { setPaging(false); });
          } }, paging ? "正在加载…" : "加载更早"));
      }
      var pastHeadNode = h("div", { className: "dam-tl-past-head" },
        h("h2", { className: "dam-tl-sec-title" }, "↓ 过去", h("span", { className: "dam-tl-sec-sub" }, "记忆日")),
        h("div", { className: "dam-tl-seg", role: "group", "aria-label": "历史密度切换" },
          h("button", { type: "button", className: "dam-tl-seg-btn", "aria-pressed": mode === "groups" ? "true" : "false", onClick: function () { setMode("groups"); } }, "按天与事件"),
          h("button", { type: "button", className: "dam-tl-seg-btn", "aria-pressed": mode === "checkpoints" ? "true" : "false", onClick: function () { setMode("checkpoints"); } }, "全部检查点")));
      var pastSection = h("section", { className: "dam-tl-sec dam-tl-past", "aria-label": "过去记录" }, pastHeadNode, pastBodyNodes, pagerNode);

      var children = [
        h("style", { key: "style" }, TIMELINE_CSS_TEXT)
      ];
      if (typeof props.useProjection === "function") children.push(h(TimelinePlanBridge, { key: "plan-bridge", useProjection: props.useProjection, onPlanChange: handlePlanChange }));
      children.push(
        h("div", { key: "top", className: "dam-tl-top" },
          h("div", { className: "dam-tl-top-title" }, h("span", null, "进展与记忆"), h("span", { className: "dam-tl-top-scope" }, "计划 · 本会话 / 记忆 · 本工作区")),
          h("button", { type: "button", className: "dam-tl-link", onClick: scrollToNow }, "回到现在")),
        h("div", { key: "body", className: "dam-tl-body", ref: scrollRootRef }, futureSection, nowSection, pastSection,
          renderDrawerNode("")),
      );

      return h("div", { className: "dam-tl-root", "data-session-id": sessionId, ref: props.rootRef || undefined }, children);
    }

    function TimelineBody(props) {
      // 纯包装、零 Hook：无条件规则只交给内部 UnifiedTimelineView
      if (!props || !props.sessionId) return h("div", { className: "dam-tl-root dam-tl-empty" }, "当前未绑定会话，暂无法加载工作区时间线");
      var nextProps = Object.assign({}, props, {
        key: props.sessionId,
        sessionId: props.sessionId,
        useProjection: props.useProjection,
        visible: props.visible,
        api: mergeApi(depsApi, props.api)
      });
      return h(UnifiedTimelineView, nextProps);
    }

    return {
      TimelineBody: TimelineBody,
      UnifiedTimelineView: UnifiedTimelineView,
      TimelineDrawer: TimelineDrawer,
      TimelinePlanBridge: TimelinePlanBridge,
      TIMELINE_CSS_TEXT: TIMELINE_CSS_TEXT,
      NATIVE_VARS_USED: NATIVE_VARS_USED
    };
  }

  return { createTimelineComponents: createTimelineComponents, GRADE_LABELS: GRADE_LABELS, NATIVE_VARS_USED: NATIVE_VARS_USED, TIMELINE_CSS_TEXT: TIMELINE_CSS_TEXT };
});
