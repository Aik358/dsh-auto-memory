(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DamTimelineViewModule = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_LOGO_DATA_URI = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzYiIGhlaWdodD0iMzYiIHZpZXdCb3g9IjAgMCAzNiAzNiIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KICA8ZGVmcz4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iZyIgeDE9IjcuNSIgeTE9IjcuNSIgeDI9IjI4LjUiIHkyPSIyOC41IiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CiAgICAgIDxzdG9wIHN0b3AtY29sb3I9IiM2Qjg3RkIiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM5QjcyRjciLz48L2xpbmVhckdyYWRpZW50PgogICAgPHJhZGlhbEdyYWRpZW50IGlkPSJjIiBjeD0iMCIgY3k9IjAiIHI9IjEiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBncmFkaWVudFRyYW5zZm9ybT0idHJhbnNsYXRlKDE4IDE4KSByb3RhdGUoOTApIHNjYWxlKDkpIj4KICAgICAgPHN0b3Agc3RvcC1jb2xvcj0iI2ZmZiIgc3RvcC1vcGFjaXR5PSIuOTUiLz48c3RvcCBvZmZzZXQ9Ii40NSIgc3RvcC1jb2xvcj0iI2ZmZiIgc3RvcC1vcGFjaXR5PSIuMzUiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNmZmYiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+CiAgPC9kZWZzPgogIDxyZWN0IHg9IjkuNCIgeT0iOS40IiB3aWR0aD0iMTcuMiIgaGVpZ2h0PSIxNy4yIiByeD0iNC42IiB0cmFuc2Zvcm09InJvdGF0ZSg0NSAxOCAxOCkiIGZpbGw9InVybCgjZykiLz4KICA8cmVjdCB4PSIxMy4xIiB5PSIxMy4xIiB3aWR0aD0iOS44IiBoZWlnaHQ9IjkuOCIgcng9IjIuNiIgdHJhbnNmb3JtPSJyb3RhdGUoNDUgMTggMTgpIiBmaWxsPSIjZmZmIiBmaWxsLW9wYWNpdHk9Ii4xOCIvPgogIDxjaXJjbGUgY3g9IjE4IiBjeT0iMTgiIHI9IjkiIGZpbGw9InVybCgjYykiLz4KPC9zdmc+';

  var GRADE_LABELS = {
    A: 'A · 已核验原话',
    B: 'B · 原随记 / 写入上下文（未核验）',
    C: 'C · 可能相关的对话（未核验）',
    D: 'D · 未定位出处'
  };

  var GRADE_NOTES = {
    A: '模拟核验已通过，目标句与来源会话的对应消息一致。',
    B: '保留写入前后的原始上下文或随记，尚未确认为真人原话。',
    C: '按关键词匹配到的候选对话，仍需核实它与检查点的关系。',
    D: '仅保留检查点本地摘要，缺少对应的会话和消息定位信息。'
  };

  var NATIVE_VARS_USED = [
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2',
    '--dsw-alias-interactive-bg-hover', '--dsw-alias-interactive-bg-active',
    '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-border-l4',
    '--dsw-radius-md', '--dsw-radius-sm', '--dsw-radius-lg',
    '--dsw-alias-state-success-primary', '--dsw-alias-state-business-primary', '--dsw-alias-state-warn-primary',
    '--dsw-alias-link', '--dsw-alias-markdown-tag', '--dsw-elevation-panel'
  ];

  var GLYPHS = {
    logo: 'M6 3v18M3 8h6M3 16h6M13 6h7M13 12h5M13 18h7',
    filter: 'M3 5h18l-7 8v5l-4 2v-7z',
    list: 'M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2',
    stack: 'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
    down: 'm6 9 6 6 6-6',
    close: 'M5 5l14 14M5 19 19 5',
    quote: 'M4 6h6v6q0 5-6 6l3-6H4zM14 6h6v6q0 5-6 6l3-6h-3z',
    point: 'M12 2v5M12 17v5M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0',
    back: 'M4 7v9a4 4 0 0 0 4 4h8a4 4 0 0 0 4-4V7M8 8l4-4 4 4M12 4v10',
    open: 'M14 3h7v7M21 3l-10 10M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5',
    copy: 'M9 9h12v12H9zM15 6V3H3v12h3'
  };

  var TIMELINE_CSS_TEXT = [
    '.dam-tl-root, .dam-tl-root * { box-sizing: border-box }',
    '.dam-tl-root { container-type: inline-size; container-name: dam-tl; position: relative; width: 100%; max-width: 100%; min-width: 0; height: 100%; display: flex; flex-direction: column; color: var(--dsw-alias-label-primary); font-family: inherit; font-size: var(--dsh-content-font-size, 13px); line-height: 1.55; font-variant-numeric: tabular-nums; background: var(--dsw-alias-bg-base); overflow: hidden }',
    '.dam-tl-root h1, .dam-tl-root h2, .dam-tl-root h3, .dam-tl-root p, .dam-tl-root ul { margin: 0; padding: 0 }',
    '.dam-tl-root ul { list-style: none }',
    '.dam-tl-root button { font: inherit; color: inherit; border: 0; background: none; padding: 0; cursor: pointer; text-align: inherit; outline-offset: 2px; border-radius: var(--dsw-radius-sm); transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease }',
    '.dam-tl-root button:hover:enabled { background-color: var(--dsw-alias-interactive-bg-hover) }',
    '.dam-tl-root button:disabled { cursor: not-allowed; opacity: .45 }',
    '.dam-tl-root button:focus-visible { outline: 2px solid var(--dsw-alias-link) }',
    '.dam-tl-root svg { width: 15px; height: 15px; flex-shrink: 0; display: block; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round }',
    '.dam-tl-row { display: flex; align-items: center; gap: 6px; min-width: 0 }',
    '.dam-tl-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0 }',
    '.dam-tl-muted { color: var(--dsw-alias-label-tertiary) }',
    '.dam-tl-subtle { font-size: 11px; color: var(--dsw-alias-label-tertiary); line-height: 1.4 }',
    '.dam-tl-header { position: relative; flex-shrink: 0; min-height: 50px; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base) }',
    '.dam-tl-brand { display: flex; align-items: center; gap: 7px; min-width: 0 }',
    '.dam-tl-mark { width: 24px; height: 24px; border-radius: 7px; display: flex; align-items: center; justify-content: center; color: var(--dsw-alias-bg-base); background: var(--dsw-alias-state-success-primary); flex-shrink: 0 }',
    '.dam-tl-mark svg { width: 17px; height: 17px; stroke-width: 2 }',
    '.dam-tl-brand h1 { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary); letter-spacing: .01em; white-space: nowrap }',
    '.dam-tl-controls { display: flex; align-items: center; gap: 1px; flex-shrink: 0 }',
    '.dam-tl-action { display: inline-flex; align-items: center; justify-content: center; gap: 3px; min-height: 28px; font-size: 12px; padding: 0 6px; color: var(--dsw-alias-label-secondary); font-weight: 500; white-space: nowrap }',
    '.dam-tl-action.dam-tl-active { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); color: var(--dsw-alias-state-success-primary) }',
    '.dam-tl-filters { position: absolute; right: 10px; top: 48px; z-index: 15; width: 208px; max-width: calc(100% - 20px); background: var(--dsw-alias-bg-base); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); box-shadow: var(--dsw-elevation-panel, 0 6px 24px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent)); padding: 10px 12px }',
    '.dam-tl-filters label { display: flex; align-items: center; gap: 7px; padding: 5px 0; font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer }',
    '.dam-tl-filters input { accent-color: var(--dsw-alias-state-success-primary); margin: 0 }',
    '.dam-tl-timeline { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 10px 11px 18px 17px; scrollbar-width: thin }',
    '.dam-tl-track { padding-left: 15px; position: relative; min-width: 0 }',
    '.dam-tl-track:before { content: ""; position: absolute; top: 0; bottom: 0; left: 0; border-left: 1px solid var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)) }',
    '.dam-tl-future-track:before { top: 15px; bottom: 2px; border-left: 1px dashed var(--dsw-alias-label-tertiary); opacity: .55 }',
    '.dam-tl-history-track { padding-top: 12px }',
    '.dam-tl-history-track:before { top: 12px; bottom: 8px }',
    '.dam-tl-heading { min-height: 30px; width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary) }',
    '.dam-tl-count { display: inline-grid; place-items: center; border-radius: 6px; min-width: 18px; padding: 0 4px; line-height: 17px; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-weight: 500; background: var(--dsw-alias-bg-layer-2) }',
    '.dam-tl-rotate { transform: rotate(180deg) }',
    '.dam-tl-node { position: relative }',
    '.dam-tl-node:before { content: ""; position: absolute; width: 7px; height: 7px; border-radius: 50%; top: 50%; left: -19px; box-sizing: border-box; background: var(--dsw-alias-label-tertiary); box-shadow: 0 0 0 3px var(--dsw-alias-bg-base); transform: translateY(-50%) }',
    '.dam-tl-future-item:before { width: 9px; height: 9px; left: -20px; border: 1.5px solid var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-base) }',
    '.dam-tl-sched { display: block; width: 100%; padding: 6px 0; color: var(--dsw-alias-label-secondary); font-size: 12px; text-align: left }',
    '.dam-tl-sched-inner { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0 }',
    '.dam-tl-when { font-size: 11px; color: var(--dsw-alias-label-tertiary); font-weight: 500; flex-shrink: 0 }',
    '.dam-tl-sched-title { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }',
    '.dam-tl-chip { color: var(--dsw-alias-label-tertiary); font-size: 10px; border: 0.5px solid var(--dsw-alias-border-l2); padding: 0 4px; border-radius: 4px; white-space: nowrap; flex-shrink: 0; margin-left: auto }',
    '.dam-tl-pending { margin: 3px 0 5px; padding: 6px 9px; background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l1); font-size: 12px; color: var(--dsw-alias-label-secondary); border-radius: var(--dsw-radius-sm); line-height: 1.7; list-style: none }',
    '.dam-tl-fitem-inline { padding: 5px 0; display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-fitem-title { min-width: 0; overflow-wrap: anywhere }',
    '.dam-tl-now { display: flex; align-items: center; gap: 8px; position: relative; margin: 6px 0 8px 0; padding: 4px 0 6px 15px; color: var(--dsw-alias-state-success-primary); font-weight: 700; font-size: 13px; width: 100%; max-width: 100%; background: transparent !important }',
    '.dam-tl-now:before { content: ""; position: absolute; width: 11px; height: 11px; left: -15px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-base)); top: 50%; transform: translateY(-50%) }',
    '.dam-tl-now-line { flex: 1; height: 2px; border-radius: 3px; background: linear-gradient(to right, var(--dsw-alias-state-success-primary), color-mix(in srgb, var(--dsw-alias-state-success-primary) 25%, var(--dsw-alias-bg-base))) }',
    '.dam-tl-focus { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, var(--dsw-alias-bg-base)); color: var(--dsw-alias-label-primary); border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-md); padding: 10px 11px; margin-bottom: 8px; box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 3%, transparent) }',
    '.dam-tl-focus-title { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }',
    '.dam-tl-status { font-weight: 600; color: var(--dsw-alias-state-success-primary); font-size: 11px; flex-shrink: 0 }',
    '.dam-tl-focus p { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 5px; line-height: 1.5; overflow-wrap: anywhere }',
    '.dam-tl-progress { margin: 8px 0 4px; font-size: 12px; color: var(--dsw-alias-state-success-primary); font-weight: 600; gap: 8px }',
    '.dam-tl-bar { height: 5px; border-radius: 5px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, var(--dsw-alias-bg-base)); flex: 1; overflow: hidden }',
    '.dam-tl-bar > span { display: block; height: 100%; background: var(--dsw-alias-state-success-primary); border-radius: 5px }',
    '.dam-tl-next { display: flex; align-items: baseline; gap: 7px }',
    '.dam-tl-next b { font-weight: 600; white-space: nowrap; color: var(--dsw-alias-state-success-primary) }',
    '.dam-tl-card-end { font-size: 11px; color: var(--dsw-alias-label-tertiary); gap: 5px }',
    '.dam-tl-focus .dam-tl-card-end, .dam-tl-focus-foot { border-top: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 25%, var(--dsw-alias-border-l1)); margin-top: 8px; padding-top: 6px; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-link { display: inline-flex; align-items: center; gap: 3px; font-weight: 500; color: var(--dsw-alias-state-success-primary); font-size: 12px; padding: 2px 4px; min-height: 24px; white-space: nowrap; flex-shrink: 0 }',
    '.dam-tl-link:hover:enabled { background: transparent !important; text-decoration: underline }',
    '.dam-tl-link svg { width: 13px; height: 13px }',
    '.dam-tl-day { padding: 8px 0 5px; font-size: 12px; color: var(--dsw-alias-label-tertiary); font-weight: 500 }',
    '.dam-tl-event { margin-bottom: 7px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 10px; position: relative; background: var(--dsw-alias-bg-base); overflow: hidden }',
    '.dam-tl-event:hover { border-color: var(--dsw-alias-border-l4, var(--dsw-alias-label-tertiary)) }',
    '.dam-tl-event-details { display: block; width: 100%; padding: 8px 10px 7px; cursor: pointer; border-radius: 10px 10px 0 0; background: transparent }',
    '.dam-tl-event-details:hover { background: var(--dsw-alias-interactive-bg-hover) !important }',
    '.dam-tl-caption { font-weight: 600; font-size: 13px; color: var(--dsw-alias-label-primary); min-width: 0 }',
    '.dam-tl-caption > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }',
    '.dam-tl-caption svg { color: var(--dsw-alias-label-tertiary); width: 13px; height: 13px }',
    '.dam-tl-last { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 19px; margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-event-end { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 9px 6px 10px }',
    '.dam-tl-points { border-top: 0.5px solid var(--dsw-alias-border-l1); margin: 0 10px }',
    '.dam-tl-point { padding: 7px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l1); font-size: 12px; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-point:last-child { border-bottom: none }',
    '.dam-tl-point p { margin: 2px 0 0; line-height: 1.5; overflow-wrap: anywhere }',
    '.dam-tl-cp-row { display: flex; align-items: baseline; gap: 6px; width: 100%; padding: 6px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l1); font-size: 12px; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-cp-text { flex: 1; min-width: 0; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary) }',
    '.dam-tl-note { padding: 8px 0; font-size: 12px; color: var(--dsw-alias-label-tertiary); line-height: 1.5 }',
    '.dam-tl-footer { flex-shrink: 0; padding: 7px 12px 9px; border-top: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base) }',
    '.dam-tl-return { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 32px; font-size: 12px; font-weight: 600; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); border-radius: var(--dsw-radius-sm) }',
    '.dam-tl-overlay { position: absolute; inset: 0; background: color-mix(in srgb, var(--dsw-alias-bg-base) 40%, color-mix(in srgb, var(--dsw-alias-label-primary) 28%, transparent)); backdrop-filter: blur(1.5px); display: flex; align-items: flex-end; z-index: 25; overflow: hidden }',
    '.dam-tl-drawer { width: 100%; max-height: 94%; overflow-y: auto; overflow-x: hidden; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); padding: 9px 13px 14px; border-radius: 16px 16px 0 0; border-top: 0.5px solid var(--dsw-alias-border-l2); box-shadow: 0 -8px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent); animation: dam-tl-rise .18s ease-out }',
    '.dam-tl-handle { width: 32px; height: 4px; border-radius: 4px; margin: 0 auto 9px; background: var(--dsw-alias-border-l2) }',
    '.dam-tl-drawer-title { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary) }',
    '.dam-tl-icon-btn { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-secondary); border: 0.5px solid var(--dsw-alias-border-l1); flex-shrink: 0 }',
    '.dam-tl-badge { display: inline-flex; align-items: center; gap: 6px; color: var(--dam-tl-grade-color); background: var(--dam-tl-grade-bg); padding: 3px 8px; font-size: 11.5px; font-weight: 600; border-radius: 6px; line-height: 1.45; max-width: 100% }',
    '.dam-tl-badge b { font-weight: 700; border-right: 1px solid currentColor; padding-right: 6px; line-height: 1.1; flex-shrink: 0 }',
    '.dam-tl-badge-text { min-width: 0; overflow-wrap: anywhere }',
    '.dam-tl-drawer [data-grade="A"] { --dam-tl-grade-color: var(--dsw-alias-state-success-primary); --dam-tl-grade-bg: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent) }',
    '.dam-tl-drawer[data-grade="A"] { --dam-tl-grade-color: var(--dsw-alias-state-success-primary); --dam-tl-grade-bg: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent) }',
    '.dam-tl-drawer[data-grade="B"] { --dam-tl-grade-color: var(--dsw-alias-link); --dam-tl-grade-bg: color-mix(in srgb, var(--dsw-alias-link) 13%, transparent) }',
    '.dam-tl-drawer[data-grade="C"] { --dam-tl-grade-color: var(--dsw-alias-state-warn-primary); --dam-tl-grade-bg: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent) }',
    '.dam-tl-drawer[data-grade="D"] { --dam-tl-grade-color: var(--dsw-alias-label-secondary); --dam-tl-grade-bg: var(--dsw-alias-bg-layer-2) }',
    '.dam-tl-drawer .dam-tl-badge { margin: 8px 0 6px }',
    '.dam-tl-summary { font-size: 11.5px; line-height: 1.55; color: var(--dsw-alias-label-tertiary) }',
    '.dam-tl-context { background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l1); margin: 9px 0; padding: 0 10px; border-radius: 10px; max-height: 230px; overflow-y: auto }',
    '.dam-tl-msg { padding: 8px 0; font-size: 12px; color: var(--dsw-alias-label-secondary); border-bottom: 0.5px solid var(--dsw-alias-border-l1); line-height: 1.6 }',
    '.dam-tl-msg:last-child { border-bottom: 0 }',
    '.dam-tl-msg-role { font-size: 11px; color: var(--dsw-alias-label-tertiary) }',
    '.dam-tl-msg-time { font-size: 10.5px; color: var(--dsw-alias-label-tertiary) }',
    '.dam-tl-msg-text { margin-top: 3px; color: var(--dsw-alias-label-primary); white-space: pre-wrap; overflow-wrap: anywhere }',
    '.dam-tl-mark { display: inline; background: var(--dam-tl-grade-bg, color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent)); color: var(--dam-tl-grade-color, var(--dsw-alias-state-success-primary)); border-radius: 3px; font-weight: 600; padding: 0 2px }',
    '.dam-tl-msg-target .dam-tl-msg-text { color: var(--dsw-alias-label-primary) }',
    '.dam-tl-msg-target .dam-tl-msg-target-text { background: var(--dam-tl-grade-bg, color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent)); color: var(--dam-tl-grade-color, var(--dsw-alias-state-success-primary)); border-radius: 3px; padding: 1px 2px; font-weight: 500 }',
    '.dam-tl-inbox-box { font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; overflow-wrap: anywhere }',
    '.dam-tl-file-ref { font-size: 12px; color: var(--dsw-alias-link); margin: 6px 0; overflow-wrap: anywhere }',
    '.dam-tl-ref { color: var(--dsw-alias-label-tertiary); font: 11px/1.5 Consolas, monospace; overflow-wrap: anywhere; margin-top: 2px }',
    '.dam-tl-drawer-foot { display: flex; flex-direction: column; gap: 6px; margin-top: 8px }',
    '.dam-tl-intent { width: 100%; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; font-size: 12px; font-weight: 600; line-height: 1.4; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary) }',
    '.dam-tl-intent.dam-tl-primary { background: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-bg-base); margin-top: 2px }',
    '.dam-tl-intent.dam-tl-primary:hover:enabled { background: var(--dsw-alias-state-success-primary); filter: brightness(1.06); color: var(--dsw-alias-bg-base) }',
    '.dam-tl-drawer-note { margin-top: 6px; font-size: 11px; color: var(--dsw-alias-label-tertiary); text-align: center; line-height: 1.45 }',
    '.dam-tl-pager { display: flex; justify-content: center; padding: 6px 0 2px }',
    '@keyframes dam-tl-rise { from { transform: translateY(22px); opacity: .5 } to { transform: translateY(0); opacity: 1 } }',
    '@media (prefers-reduced-motion: reduce) { .dam-tl-drawer { animation: none } .dam-tl-root * { transition: none !important } }',
    '.dam-tl-mark-logo { background: var(--dsw-alias-bg-layer-1) !important; border: 0.5px solid var(--dsw-alias-border-l2); }',
    '.dam-tl-event-detail { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 12px 14px 24px; scrollbar-width: thin; display: flex; flex-direction: column; gap: 12px }',
    '.dam-tl-detail-topbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0 }',
    '.dam-tl-back-btn { display: inline-flex; align-items: center; gap: 5px; min-height: 28px; padding: 0 9px; font-size: 12px; font-weight: 500; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border: 0.5px solid var(--dsw-alias-border-l2); cursor: pointer }',
    '.dam-tl-back-btn:hover:enabled { background: var(--dsw-alias-interactive-bg-hover) }',
    '.dam-tl-detail-card { padding: 13px 14px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l2); display: flex; flex-direction: column; gap: 10px; min-width: 0 }',
    '.dam-tl-detail-title { font-size: 16px; font-weight: 650; line-height: 1.42; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere }',
    '.dam-tl-status-pill { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 500; background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent); color: var(--dsw-alias-state-business-primary); border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 28%, transparent) }',
    '.dam-tl-sec-block { padding: 9px 11px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-base); border: 0.5px solid var(--dsw-alias-border-l1); min-width: 0 }',
    '.dam-tl-sec-label { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-tertiary); margin-bottom: 4px; letter-spacing: .02em }',
    '.dam-tl-sec-text { font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; white-space: pre-wrap }',
    '.dam-tl-detail-cp-list { display: flex; flex-direction: column; gap: 8px }',
    '.dam-tl-detail-cp-item { padding: 10px 11px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); border: 0.5px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 6px; min-width: 0 }'
  ].join('\n');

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
    return Number(parts[1]) + "月" + Number(parts[2]) + "日";
  }
  function fmtShortDay(dayStr) {
    if (!dayStr || typeof dayStr !== "string") return dayStr || "";
    var parts = dayStr.split("-");
    if (parts.length !== 3) return dayStr;
    return parts[1] + "-" + parts[2];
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
    var base = day.slice(0, 10);
    var rel = day === today ? "今天" : day === yesterday ? "昨天" : "";
    return rel ? base + " · " + rel : base;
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
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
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
    var ReactObj = deps.React || { createElement: h };
    var useState = deps.useState || ReactObj.useState.bind(ReactObj);
    var useEffect = deps.useEffect || ReactObj.useEffect.bind(ReactObj);
    var useMemo = deps.useMemo || (ReactObj.useMemo ? ReactObj.useMemo.bind(ReactObj) : function (fn) { return fn(); });
    var useRef = deps.useRef || ReactObj.useRef.bind(ReactObj);
    var depsApi = deps.api || {};
    var logoDataUri = (deps.logoDataUri ? String(deps.logoDataUri) : DEFAULT_LOGO_DATA_URI);
    function logoImg(size) {
      var s = size || 20;
      return h("img", { src: logoDataUri, width: s, height: s, alt: "", "aria-hidden": "true", "data-dam-plugin-logo": "1", style: { width: s + "px", height: s + "px", display: "block", flexShrink: 0, borderRadius: Math.max(4, Math.round(s * 0.22)) + "px", objectFit: "contain" } });
    }
    var FUTURE_PREVIEW = 2;

    function icon(name, turn) {
      return h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", className: turn ? "dam-tl-rotate" : undefined, key: "ic-" + name },
        h("path", { d: GLYPHS[name] || GLYPHS.point }));
    }

    function gradeBadge(grade) {
      var lbl = GRADE_LABELS[grade] || GRADE_LABELS.D;
      var sp = lbl.indexOf(" ");
      var code = sp > 0 ? lbl.slice(0, sp) : grade;
      var rest = sp > 0 ? lbl.slice(sp + 1) : lbl;
      return h("span", { className: "dam-tl-badge" },
        h("b", null, code + " ·"),
        h("span", { className: "dam-tl-badge-text" }, rest),
        h("span", { style: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)" } }, lbl));
    }

    // Hidden full label span above ensures exact string GRADE_LABELS[grade] exists for a11y & text checks
    // But simpler: render visible text "A · 已核验原话" directly when not needing <b> split? We keep <b>code ·</b> + rest contiguous:
    function gradeBadgeClean(grade) {
      var lbl = GRADE_LABELS[grade] || GRADE_LABELS.D;
      var rest = lbl.slice(lbl.indexOf(" ") + 1).replace(/^·\s*/, "");
      return h("span", { className: "dam-tl-badge", "aria-label": lbl }, h("b", null, lbl.slice(0, 1)), rest);
    }

    function TimelineDrawer(props) {
      var copiedPair = useState("");
      var copied = copiedPair[0], setCopied = copiedPair[1];
      var noticePair = useState("");
      var notice = noticePair[0], setNotice = noticePair[1];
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
      var messages = grade === "D" || !ev || !Array.isArray(ev.messages) ? [] : ev.messages;
      var hits = grade === "D" || !ev || !Array.isArray(ev.hits) ? [] : ev.hits;
      var filePath = ev && (ev.filePath || (ev.file && ev.filePath)) ? String(ev.filePath || ev.file.filePath) : "";
      var fileLine = ev && Number(ev.line || (ev.openFile && ev.openFile.line)) > 0 ? Number(ev.line || (ev.openFile && ev.openFile.line)) : null;
      var inboxContent = ev && (ev.inboxText || (ev.inboxRecord && (ev.inboxRecord.text || ev.inboxRecord.content || ev.inboxRecord.note))) ? String(ev.inboxText || ev.inboxRecord.text || ev.inboxRecord.content || ev.inboxRecord.note) : "";
      var hasInbox = !!(ev && (ev.inboxRecordId || ev.inboxRecord || inboxContent || ev.kindLabel === "inbox-source"));
      var canOpenSession = !!srcSessionId && grade !== "D";
      var copyPayload = srcSessionId ? JSON.stringify(firstSeq != null ? { sessionId: srcSessionId, seq: firstSeq } : { sessionId: srcSessionId }) : "";

      var noteText = (ev && ev.summary && grade === "D") ? String(ev.summary) : GRADE_NOTES[grade];
      if (ev && ev.reason === "origin-hash-mismatch") noteText = "原话指纹与记录不一致（原话可能被编辑或删除），不展示为已核验。";

      var ctxChildren = [];
      if (props.loading) {
        ctxChildren.push(h("div", { key: "ld", className: "dam-tl-note", style: { padding: "12px 0" } }, "正在核对出处与对话窗口…"));
      } else {
        if (grade === "D") {
          ctxChildren.push(h("section", { key: "d1", className: "dam-tl-msg", "data-dam-tl-d-empty": "1" },
            h("div", { className: "dam-tl-msg-role" }, "检查点摘要"),
            h("p", { className: "dam-tl-msg-text" }, (ev && (ev.text || ev.summary || props.targetLabel)) ? String(ev.text || ev.summary || props.targetLabel) : "仅保留检查点摘要，缺少对应的会话和消息序号。")));
          ctxChildren.push(h("section", { key: "d2", className: "dam-tl-msg" },
            h("div", { className: "dam-tl-msg-role" }, "来源状态"),
            h("p", { className: "dam-tl-msg-text" }, "找不到不等于从未发生，不会补造未核实的原文。")));
        } else {
          if (messages.length) {
            for (var i = 0; i < messages.length; i++) {
              (function (m, idx) {
                var isTarget = !!m.target;
                var roleLabel = m.role === "user" ? (m.legacyUser && !m.humanSource ? "历史用户记录" : "用户") : "助手";
                var tl = fmtTime(m.at || m.time || m.timeMs);
                ctxChildren.push(h("section", { key: "m-" + (m.seq != null ? m.seq : idx), className: "dam-tl-msg dam-tl-msg-item" + (isTarget ? " dam-tl-msg-target" : ""), "data-target": isTarget ? "true" : "false" },
                  h("div", { className: "dam-tl-between" },
                    h("span", { className: "dam-tl-msg-role" }, roleLabel),
                    tl ? h("span", { className: "dam-tl-msg-time" }, tl) : null),
                  h("p", { className: "dam-tl-msg-text" },
                    isTarget ? h("span", { className: "dam-tl-msg-target-text" }, String(m.text || "")) : String(m.text || ""))));
              })(messages[i], i);
            }
          } else if (inboxContent) {
            ctxChildren.push(h("section", { key: "ib", className: "dam-tl-msg" },
              h("div", { className: "dam-tl-msg-role" }, "原始随记"),
              h("p", { className: "dam-tl-inbox-box" }, inboxContent)));
          } else if (filePath) {
            ctxChildren.push(h("section", { key: "fl" }, h("div", { className: "dam-tl-file-ref" }, "文件依据：" + filePath + (fileLine ? " · 第 " + fileLine + " 行" : ""))));
          } else if (grade !== "C") {
            ctxChildren.push(h("section", { key: "none", className: "dam-tl-msg" },
              h("p", { className: "dam-tl-msg-text" }, props.targetLabel ? String(props.targetLabel) : "该等级暂未返回可展示的消息窗口。")));
          }

          if (grade === "B" && (hasInbox || inboxContent)) {
            ctxChildren.push(h("section", { key: "inbox-extra", className: "dam-tl-msg" },
              h("button", { type: "button", className: "dam-tl-link", onClick: function () {
                if (!inboxContent && typeof api.fetchInboxRecord === "function" && ev && ev.inboxRecordId && typeof props.onLoadInbox === "function") {
                  props.onLoadInbox(ev.inboxRecordId);
                } else setInboxOpen(function (v) { return !v; });
              } }, "查看原始随记")));
          }
          if (hits.length) {
            for (var hi = 0; hi < hits.length; hi++) {
              (function (hit, idx) {
                ctxChildren.push(h("button", { key: "hit-" + (hit.hitKey || idx), type: "button", className: "dam-tl-msg dam-tl-hit-btn", style: { display: "block", width: "100%", textAlign: "left" }, onClick: function () { if (typeof props.onFetchHit === "function") props.onFetchHit(hit); } },
                  h("div", { style: { fontWeight: 600, color: "var(--dsw-alias-label-primary)", fontSize: "12px" } }, hit.title || "相关候选对话"),
                  h("p", { className: "dam-tl-msg-text" }, String(hit.snippet || hit.text || ""))));
              })(hits[hi], hi);
            }
          } else if (grade === "C") {
            ctxChildren.push(h("section", { key: "c-none" },
              h("p", { className: "dam-tl-msg-text", style: { padding: "8px 0 0" } }, props.targetLabel ? String(props.targetLabel) : "未找到可确认的关联片段。")));
          }
        }
      }

      var footBtns = [];
      if (grade === "C" && props.target && props.target.eventId) {
        footBtns.push(h("button", { key: "find-cand", type: "button", className: "dam-tl-intent", disabled: !!props.loading, onClick: function () { if (typeof props.onSearchCandidates === "function") props.onSearchCandidates(); } }, "查找可能相关的对话"));
      }
      footBtns.push(h("button", {
        key: "source", type: "button", className: "dam-tl-intent dam-tl-primary",
        disabled: !canOpenSession || typeof api.openSession !== "function",
        onClick: function () {
          if (canOpenSession && typeof api.openSession === "function") {
            api.openSession(srcSessionId);
            setNotice("已触发打开来源会话（请在主聊天窗口查看完整上下文）。");
          }
        }
      }, icon("open"), "打开来源会话"));
      footBtns.push(h("button", {
        key: "copy", type: "button", className: "dam-tl-intent",
        disabled: !canCopyLocation(canOpenSession, copyPayload),
        onClick: function () {
          if (!canOpenSession) return;
          copyTextSafe(copyPayload).then(function (ok) {
            setCopied(ok ? "已复制 sessionId / seq" : "复制受限");
            setNotice(ok ? "已复制 sessionId 和 seq。" : "当前环境限制自动复制，请手动记录上方定位信息。");
          });
        }
      }, icon("copy"), copied || "复制 sessionId / seq"));

      return h("section", { className: "dam-tl-drawer", role: "dialog", "aria-modal": "true", "aria-label": "原话上下文", "data-grade": grade },
        h("div", { className: "dam-tl-handle" }),
        h("div", { className: "dam-tl-between" },
          h("h2", { className: "dam-tl-drawer-title" }, "原话上下文"),
          h("button", { type: "button", className: "dam-tl-icon-btn", "aria-label": "关闭预览", onClick: function () { if (typeof props.onClose === "function") props.onClose(); } }, icon("close"))),
        h("div", { className: "dam-tl-grade-anchor" }, gradeBadgeClean(grade)),
        h("p", { className: "dam-tl-summary" }, noteText),
        h("div", { className: "dam-tl-context" }, ctxChildren),
        props.targetLabel ? h("div", { className: "dam-tl-between", style: { fontSize: "12px" } }, h("span", { style: { fontWeight: 500, color: "var(--dsw-alias-label-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, String(props.targetLabel))) : null,
        h("div", { className: "dam-tl-ref" }, canOpenSession ? (srcSessionId + " / " + (firstSeq != null ? "seq " + firstSeq : "坐标")) : "—"),
        h("div", { className: "dam-tl-drawer-foot" }, footBtns),
        h("p", { className: "dam-tl-drawer-note", role: "status" }, notice || (canOpenSession ? "定位原文默认在预览中查看；切换会话仅在点击后发生。" : "暂无会话坐标可打开或复制。按 Esc 关闭。"))
      );
    }

    function canCopyLocation(canOpen, payload) { return !!(canOpen && payload); }

    function TimelinePlanBridge(props) {
      var view = props.useProjection("timeline");
      var cbRef = useRef(props.onPlanChange);
      cbRef.current = props.onPlanChange;
      useEffect(function () { if (typeof cbRef.current === "function") cbRef.current(view || null); }, [view]);
      return null;
    }

    function UnifiedTimelineView(props) {
      var sessionId = props.sessionId ? String(props.sessionId) : "";
      var api = mergeApi(depsApi, props.api);
      var snapshotState = useState(props.snapshot || props.initialSnapshot || null);
      var snapshot = snapshotState[0], setSnapshot = snapshotState[1];
      var modePair = useState(props.initialMode || "groups");
      var mode = modePair[0], setMode = modePair[1];
      var loadingPair = useState(false);
      var loading = loadingPair[0], setLoading = loadingPair[1];
      var errPair = useState("");
      var loadErr = errPair[0], setLoadErr = errPair[1];
      var futureOpenPair = useState(true);
      var futureOpen = futureOpenPair[0], setFutureOpen = futureOpenPair[1];
      var futureAllPair = useState(false);
      var futureAll = futureAllPair[0], setFutureAll = futureAllPair[1];
      var pendingOpenPair = useState(false);
      var pendingOpen = pendingOpenPair[0], setPendingOpen = pendingOpenPair[1];
      var filterOpenPair = useState(false);
      var filterOpen = filterOpenPair[0], setFilterOpen = filterOpenPair[1];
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
      var focusEvPair = useState({ loading: false, data: null, error: "" });
      var focusEv = focusEvPair[0], setFocusEv = focusEvPair[1];
      var focusEvId = props.focusEventId ? String(props.focusEventId) : "";
      var focusSeq = Number(props.focusSeq) || 0;
      var extraPair = useState({ items: [], nextCursor: null });
      var extra = extraPair[0], setExtra = extraPair[1];
      var pagingPair = useState(false);
      var paging = pagingPair[0], setPaging = pagingPair[1];

      var timelineRef = useRef(null);
      var nowRef = useRef(null);
      var reqSeqRef = useRef(0);
      var prevFocusRef = useRef(null);

      useEffect(function () { if (props.planView !== undefined) setHostPlan(props.planView); }, [props.planView]);
      useEffect(function () { if (props.snapshot) setSnapshot(props.snapshot); }, [props.snapshot]);

      useEffect(function () {
        var timer = setInterval(function () { setNowTs(Date.now()); }, 30000);
        return function () { clearInterval(timer); };
      }, []);

      useEffect(function () {
        var alive = true;
        var seq = ++reqSeqRef.current;
        setExtra({ items: [], nextCursor: null });
        setExpanded({}); setDetails({});
        setDrawer({ open: false, loading: false, evidence: null, target: {} });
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

      useEffect(function () {
        if (!drawer.open) return undefined;
        function onOverlayKey(e) { if (e && e.key === "Escape") setDrawer(function (prev) { return Object.assign({}, prev, { open: false }); }); }
        window.addEventListener("keydown", onOverlayKey);
        return function () { window.removeEventListener("keydown", onOverlayKey); };
      }, [drawer.open]);

      useEffect(function () {
        if (!focusEvId) { setFocusEv({ loading: false, data: null, error: "" }); return undefined; }
        var alive = true;
        if (props.initialFocusEventData && props.initialFocusEventData.eventId === focusEvId) {
          setFocusEv({ loading: false, data: props.initialFocusEventData, error: "" });
          return undefined;
        }
        setFocusEv({ loading: true, data: null, error: "" });
        if (typeof api.fetchEvent === "function") {
          Promise.resolve(api.fetchEvent({ sessionId: sessionId, eventId: focusEvId })).then(function (res) {
            if (!alive) return;
            if (res && res.ok !== false && res.eventId) setFocusEv({ loading: false, data: res, error: "" });
            else setFocusEv({ loading: false, data: null, error: String((res && (res.error || res.code)) || "未在当前工作区找到该事件") });
          }, function (err) {
            if (alive) setFocusEv({ loading: false, data: null, error: String((err && err.message) || err) });
          });
        } else setFocusEv({ loading: false, data: null, error: "当前环境未提供事件详情接口" });
        return function () { alive = false; };
      }, [focusEvId, focusSeq, sessionId, typeof api.fetchEvent === "function"]);

      useEffect(function () {
        if (!focusEvId) return;
        try {
          if (timelineRef && timelineRef.current) timelineRef.current.scrollTop = 0;
          else if (props.rootRef && props.rootRef.current && props.rootRef.current.parentElement) props.rootRef.current.parentElement.scrollTop = 0;
        } catch (eScr) {}
      }, [focusEvId, focusSeq]);

      var focusList = snapshot && Array.isArray(snapshot.focus) ? snapshot.focus : [];
      var boundaryMinutes = snapshot && snapshot.timeBasis && snapshot.timeBasis.dayBoundaryMinutes != null ? snapshot.timeBasis.dayBoundaryMinutes : 450;

      // Future items: scheduled (with time) and pending plan/upcoming actions
      var planItems = [];
      if (Array.isArray(props.planTasks) && props.planTasks.length) {
        planItems = props.planTasks.map(function (t, i) { return typeof t === "string" ? { id: "pt-" + i, title: t, source: "plan" } : { id: "pt-" + (t.id || i), title: t.title || t.text || "任务", priority: t.priority, source: "plan", status: t.status }; });
      } else if (hostPlan && Array.isArray(hostPlan.trees)) {
        var trees = hostPlan.trees;
        var activeTree = null;
        for (var ti = 0; ti < trees.length; ti++) if (trees[ti] && trees[ti].id === hostPlan.activeTreeId) activeTree = trees[ti];
        if (!activeTree && trees.length) activeTree = trees[0];
        var tasks = activeTree && Array.isArray(activeTree.tasks) ? activeTree.tasks : [];
        planItems = tasks.filter(function (t) { return t && t.status !== "done" && t.status !== "completed"; }).map(function (t, i) { return { id: "plan-" + (t.id || i), title: t.title || t.text || "计划任务", priority: t.priority, source: "plan", status: t.status }; });
      }
      var upcomingRaw = Array.isArray(props.upcomingActions) ? props.upcomingActions : (snapshot && Array.isArray(snapshot.upcomingActions) ? snapshot.upcomingActions : []);
      var seenFuture = Object.create(null);
      var allFuture = [];
      planItems.concat(upcomingRaw).forEach(function (it, idx) {
        if (!it) return;
        var title = String(it.title || it.label || it.text || "").trim();
        if (!title) return;
        var key = title + "|" + (it.scheduledAt || it.at || "");
        if (seenFuture[key]) return;
        seenFuture[key] = true;
        allFuture.push({ id: it.id || ("fu-" + idx), title: title, priority: it.priority, scheduledAt: it.scheduledAt || it.at || null, source: it.source || (it.scheduledAt ? "日程" : "记忆") });
      });
      var scheduledFuture = allFuture.filter(function (x) { return !!x.scheduledAt; });
      var pendingFuture = allFuture.filter(function (x) { return !x.scheduledAt; });

      var historyObj = snapshot && snapshot.history ? snapshot.history : null;
      var baseItems = historyObj && Array.isArray(historyObj.items) ? historyObj.items : [];
      var histItems = baseItems.concat(extra.items || []);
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

      function openEvidence(target, labelText) {
        if (drawer.open === false && typeof document !== "undefined") prevFocusRef.current = document.activeElement;
        var t = { sessionId: sessionId, eventId: target.eventId || "", cpKey: target.cpKey || target.representativeKey || target.key || "" };
        var mapped = props.evidenceMap && props.evidenceMap[t.cpKey] !== undefined ? props.evidenceMap[t.cpKey] : null;
        setDrawer({ open: true, loading: !mapped, evidence: mapped || null, target: t, targetLabel: labelText || "" });
        if (mapped) return;
        if (typeof api.fetchEvidence === "function") {
          Promise.resolve(api.fetchEvidence(Object.assign({}, t, { op: "verify" }))).then(function (res) {
            setDrawer(function (prev) { return prev.open ? Object.assign({}, prev, { loading: false, evidence: res || { grade: "D" } }) : prev; });
          }, function (err) {
            setDrawer(function (prev) { return prev.open ? Object.assign({}, prev, { loading: false, evidence: { grade: "D", reason: "evidence-read-failed", warnings: [String((err && err.message) || err)] } }) : prev; });
          });
        } else {
          setDrawer({ open: true, loading: false, evidence: { grade: "D", reason: "evidence-api-disabled" }, target: t, targetLabel: labelText || "" });
        }
      }

      function handleLoadInbox(rid) {
        if (typeof api.fetchInboxRecord !== "function") return;
        api.fetchInboxRecord(rid, sessionId).then(function (rec) {
          var text = rec && (rec.text || rec.content || rec.note);
          setDrawer(function (prev) { return prev.open ? Object.assign({}, prev, { evidence: Object.assign({}, prev.evidence, { inboxRecord: rec, inboxText: text }) }) : prev; });
        });
      }
      function handleSearchCandidates() {
        openEvidence(Object.assign({}, drawer.target || {}, { _search: true, cpKey: (drawer.target && drawer.target.cpKey || "") + "|search" }), drawer.targetLabel);
        if (typeof api.searchCandidates === "function") {
          Promise.resolve(api.searchCandidates(drawer.target || {})).then(function (res) {
            setDrawer(function (prev) { return prev.open ? Object.assign({}, prev, { evidence: res }) : prev; });
          });
        }
      }
      function handleFetchHit(hit) {
        if (typeof api.fetchEvidence !== "function") return;
        setDrawer(function (prev) { return Object.assign({}, prev, { loading: true }); });
        Promise.resolve(api.fetchEvidence({ sessionId: sessionId, eventId: (drawer.target && drawer.target.eventId) || "", cpKey: (drawer.target && drawer.target.cpKey) || "", op: "window", hitKey: hit.hitKey })).then(function (res) {
          setDrawer(function (prev) { return prev.open ? Object.assign({}, prev, { loading: false, evidence: res }) : prev; });
        });
      }

      function renderFutureSched(item, idx) {
        var key = item.id || ("fs-" + idx);
        var whenText = item.scheduledAt ? (fmtShortDay(localDayKey(new Date(Number(item.scheduledAt)))) + " " + fmtTime(Number(item.scheduledAt))) : "";
        var chipText = item.source === "plan" ? "计划" : item.source === "日程" ? "日程" : "记忆";
        return h("div", { key: key, className: "dam-tl-node dam-tl-future-item" },
          h("div", { className: "dam-tl-sched" },
            h("div", { className: "dam-tl-sched-inner" },
              whenText ? h("span", { className: "dam-tl-when" }, whenText) : null,
              h("span", { className: "dam-tl-sched-title" }, item.title),
              item.priority && /^P[0-2]$/.test(item.priority) ? h("span", { className: "dam-tl-chip" }, item.priority) : h("span", { className: "dam-tl-chip" }, chipText))));
      }

      var shownSched = futureAll ? scheduledFuture : scheduledFuture.slice(0, 4);
      var futureSection = h("section", { className: "track future dam-tl-track dam-tl-future-track dam-tl-future", "aria-label": "未来计划" },
        h("button", { type: "button", className: "dam-tl-heading dam-tl-between dam-tl-node", "aria-expanded": futureOpen ? "true" : "false", onClick: function () { setFutureOpen(function (v) { return !v; }); } },
          h("span", { className: "dam-tl-row" }, "未来", allFuture.length ? h("span", { className: "dam-tl-count" }, String(allFuture.length)) : null),
          h("span", { className: "dam-tl-subtle dam-tl-row" }, futureOpen ? "收起" : "展开", icon("down", futureOpen))),
        futureOpen ? h("div", { style: { paddingTop: "2px" } },
          shownSched.length ? shownSched.map(renderFutureSched) : null,
          scheduledFuture.length > FUTURE_PREVIEW && scheduledFuture.length > shownSched.length ? h("button", { type: "button", className: "dam-tl-sched dam-tl-node", onClick: function () { setFutureAll(true); } },
            h("span", { className: "dam-tl-sched-inner" }, h("b", { className: "dam-tl-sched-title" }, "展开全部排期（" + scheduledFuture.length + "）"))) : null,
          pendingFuture.length ? h("div", { className: "dam-tl-node", style: { paddingTop: "3px" } },
            h("button", { type: "button", className: "dam-tl-sched", "aria-expanded": (pendingOpen || futureAll) ? "true" : "false", onClick: function () { setPendingOpen(function (v) { return !v; }); } },
              h("span", { className: "dam-tl-sched-inner" },
                h("span", { className: "dam-tl-sched-title" }, (pendingOpen || futureAll) ? "收起未排期事项" : ("接下来未排期 " + pendingFuture.length + " 项")),
                icon("down", pendingOpen || futureAll)),
              !(pendingOpen || futureAll) ? h("span", { className: "dam-tl-subtle", style: { display: "block", marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, pendingFuture.slice(0, 3).map(function (x) { return x.title; }).join(" / ")) : null),
            (pendingOpen || futureAll) ? h("ul", { className: "dam-tl-pending dam-tl-pending-list" }, pendingFuture.map(function (x, i) { return h("li", { key: x.id || i }, x.title); })) : null) : null,
          !allFuture.length ? h("div", { className: "dam-tl-note", style: { padding: "4px 0" } }, "暂无待办下一步") : null,
          h("div", { className: "dam-tl-note", style: { fontSize: "11px", padding: "4px 0 0" } }, "定时提醒：无本会话排期或未接入")
        ) : null
      );

      function scrollToNow() {
        var sc = timelineRef.current;
        var nowEl = nowRef.current;
        if (sc && nowEl) {
          var sr = sc.getBoundingClientRect(), nr = nowEl.getBoundingClientRect();
          sc.scrollTo({ top: sc.scrollTop + (nr.top - sr.top) - 10, behavior: "smooth" });
        } else if (sc) sc.scrollTop = 0;
      }

      var mainFocus = focusList.length ? focusList[0] : null;
      function renderFocusCard(f, idx) {
        var reason = String(f.reason || "workspace-recent");
        var isNow = reason === "session" || reason === "bound";
        var badgeText = f.statusLabel || (f.status === "paused" ? "已暂停" : (isNow ? "进行中" : "最近推进"));
        var cpCount = f.checkpointCount != null ? f.checkpointCount : f.count;
        var pct = (typeof f.progress === "number" && Number.isFinite(f.progress)) ? Math.max(0, Math.min(100, Math.round(f.progress))) : null;
        return h("article", { key: "focus-" + (f.eventId || idx), className: "dam-tl-focus", "data-focus-reason": reason },
          h("div", { className: "dam-tl-between" },
            h("h2", { className: "dam-tl-focus-title" }, f.name || f.title || "当前焦点"),
            h("span", { className: "dam-tl-status" }, badgeText)),
          f.doing ? h("p", null, String(f.doing)) : null,
          pct !== null ? h("div", { className: "dam-tl-row dam-tl-progress" },
            h("div", { className: "dam-tl-bar", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "当前进度" }, h("span", { style: { width: pct + "%" } })),
            h("span", null, pct + "%")) : null,
          f.next ? h("p", { className: "dam-tl-next" }, h("b", null, "下一步"), h("span", null, String(f.next))) : null,
          h("div", { className: "dam-tl-between dam-tl-focus-foot" },
            h("span", { className: "dam-tl-row dam-tl-card-end" }, icon("point"), h("span", null, cpCount != null ? (cpCount + " 个检查点") : "工作区焦点")),
            h("div", { className: "dam-tl-row" },
              typeof api.openEvent === "function" ? h("button", { type: "button", className: "dam-tl-link", onClick: function () { api.openEvent(f.eventId, sessionId); } }, "事件详情") : null,
              h("button", { type: "button", className: "dam-tl-link", onClick: function () { openEvidence({ eventId: f.eventId, cpKey: f.representativeKey || f.cpKey || "" }, f.name || f.title); } }, icon("quote"), "查看原话"))));
      }

      var nowSection = h("section", { className: "dam-tl-now-wrap", "aria-label": "现在焦点" },
        h("h2", { ref: nowRef, tabIndex: -1, className: "dam-tl-now" }, h("span", null, "现在 · " + fmtTime(nowTs)), h("span", { className: "dam-tl-now-line" })),
        loading && !snapshot ? h("div", { className: "dam-tl-note" }, "正在加载工作区焦点与历史…") : null,
        loadErr ? h("div", { className: "dam-tl-note", style: { color: "var(--dsw-alias-state-warn-primary)" } }, loadErr) : null,
        h("div", { className: "dam-tl-track" },
          focusList.length ? focusList.map(renderFocusCard) : h("div", { className: "dam-tl-note" }, snapshot ? "当前会话尚未关联事件" : "")
        )
      );

      var daySections = [];
      var dayIndexMap = Object.create(null);
      histItems.forEach(function (item) {
        var day = item.day || (item.at ? localDayKey(new Date(Number(item.at))) : "未知日期");
        if (!dayIndexMap[day]) { dayIndexMap[day] = { day: day, items: [] }; daySections.push(dayIndexMap[day]); }
        dayIndexMap[day].items.push(item);
      });

      function renderPointsList(items, groupEventId) {
        if (!items.length) return h("div", { className: "dam-tl-note", style: { padding: "6px 0" } }, "这一天暂无展开的检查点");
        return h("div", { className: "dam-tl-points" }, items.slice(0, 80).map(function (cp, idx) {
          var cpKey = cp.key || cp.checkpointKey || ("idx" + idx + "-" + (cp.at || 0));
          return h("div", { key: "cp-" + cpKey + "-" + idx, className: "dam-tl-point" },
            h("div", { className: "dam-tl-between" },
              h("span", { className: "dam-tl-subtle" }, fmtTime(cp.at || cp.latestAt || cp.time) || "—"),
              h("button", { type: "button", className: "dam-tl-link", style: { minHeight: "20px", fontSize: "11px" }, onClick: function () { openEvidence({ eventId: cp.eventId || groupEventId, cpKey: cpKey }, cp.summary || cp.text || cp.label); } }, icon("quote"), "查看原话")),
            h("p", null, String(cp.summary || cp.text || cp.title || cp.label || "检查点")));
        }));
      }

      function renderGroupCard(group, gi) {
        var gkey = group.key || (group.day + ":" + group.eventId);
        var isOpen = !!expanded[gkey];
        var dState = details[gkey];
        var cpItems = group.checkpoints || group.items || (dState && dState.items) || [];
        var count = group.count != null ? Number(group.count) : cpItems.length;
        return h("article", { key: gkey || ("g-" + gi), className: "dam-tl-event", "data-group-key": gkey },
          h("button", { type: "button", className: "dam-tl-event-details", "aria-expanded": isOpen ? "true" : "false", onClick: function () { toggleGroup(group); } },
            h("span", { className: "dam-tl-between dam-tl-caption" }, h("span", null, group.eventName || group.title || "未命名事件"), icon("down", isOpen)),
            group.summary || group.latestAt ? h("span", { className: "dam-tl-last" }, (fmtTime(group.latestAt || group.at) ? fmtTime(group.latestAt || group.at) + " · " : "") + String(group.summary || group.latestPreview || "")) : null),
          h("div", { className: "dam-tl-event-end" },
            h("span", { className: "dam-tl-row dam-tl-card-end" }, icon("point"), h("span", null, (Number.isFinite(count) ? count : 0) + " 个检查点")),
            h("button", { type: "button", className: "dam-tl-link", onClick: function () { openEvidence(group, group.eventName || group.title); } }, icon("quote"), "查看原话")),
          isOpen ? (
            dState && dState.loading ? h("div", { className: "dam-tl-note", style: { padding: "6px 10px" } }, "加载当天检查点…") :
            dState && dState.error ? h("div", { className: "dam-tl-note", style: { padding: "6px 10px", color: "var(--dsw-alias-state-warn-primary)" } }, "加载失败：" + dState.error) :
            renderPointsList(cpItems, group.eventId || "")
          ) : null);
      }

      var pastBodyNodes;
      if (!histItems.length) {
        pastBodyNodes = [h("div", { key: "past-empty", className: "dam-tl-note" }, snapshot ? "暂无历史检查点记录" : "历史记录将在此处按记忆日聚合显示")];
      } else if (mode === "groups") {
        pastBodyNodes = daySections.map(function (sec) {
          var dayCount = sec.items.reduce(function (acc, g) { return acc + (Number(g.count) || 0); }, 0);
          return h("div", { key: "day-" + sec.day, className: "dam-tl-day-group" },
            h("h3", { className: "dam-tl-day dam-tl-node", title: dayCount + " 个检查点" }, dayRelLabel(sec.day, boundaryMinutes, nowTs)),
            sec.items.map(function (g, gi) { return renderGroupCard(g, gi); }));
        });
      } else {
        pastBodyNodes = daySections.map(function (sec) {
          return h("div", { key: "stream-day-" + sec.day, className: "dam-tl-day-group" },
            h("h3", { className: "dam-tl-day dam-tl-node" }, dayRelLabel(sec.day, boundaryMinutes, nowTs)),
            h("div", { className: "dam-tl-past-stream" }, sec.items.slice(0, 80).map(function (cp, idx) {
              var cpKey = cp.key || cp.checkpointKey || ("s" + idx);
              return h("div", { key: cpKey + "-" + idx, className: "dam-tl-cp-row", "data-flow-row": "1" },
                h("span", { className: "dam-tl-when" }, fmtTime(cp.at || cp.latestAt || cp.time)),
                h("span", { className: "dam-tl-cp-text" }, String(cp.summary || cp.text || cp.title || cp.label || "检查点")),
                h("button", { type: "button", className: "dam-tl-link", style: { fontSize: "11px", minHeight: "20px" }, onClick: function () { openEvidence({ eventId: cp.eventId, cpKey: cpKey }, cp.summary || cp.text); } }, "查看原话"));
            })));
        });
      }

      var planStatusNote = null;
      if (hostPlan && hostPlan.error) planStatusNote = "官方任务投影暂不可用，已展示记忆中的下一步。";

      var detailOverlay = drawer.open ? h("div", { key: "overlay", className: "dam-tl-overlay", onClick: function (e) { if (e && e.target === e.currentTarget) setDrawer(function (prev) { return Object.assign({}, prev, { open: false }); }); } },
        h(TimelineDrawer, {
          open: true, loading: drawer.loading, evidence: drawer.evidence, target: drawer.target, targetLabel: drawer.targetLabel,
          api: api,
          onClose: function () { setDrawer(function (prev) { return Object.assign({}, prev, { open: false }); }); },
          onLoadInbox: handleLoadInbox,
          onSearchCandidates: handleSearchCandidates,
          onFetchHit: handleFetchHit
        })) : null;

      function renderDirectEventDetail() {
        var d = focusEv.data;
        var statusLabel = d && d.status === "closed" ? "已结束" : d && d.status === "paused" ? "已暂停" : "进行中";
        var secPairs = [
          { k: "goal", label: "目标" },
          { k: "doing", label: "当前进展" },
          { k: "deadend", label: "已试方案与卡点" },
          { k: "next", label: "下一步" }
        ];
        var hasSec = d && d.sections ? secPairs.some(function (s) { return !!String(d.sections[s.k] || "").trim(); }) : false;
        var items = d && Array.isArray(d.items) ? d.items : [];
        return h("div", { key: "event-detail", className: "dam-tl-event-detail", "data-dam-event-detail": focusEvId, "aria-label": "事件详情" },
          h("div", { className: "dam-tl-detail-topbar" },
            h("button", { type: "button", className: "dam-tl-back-btn", "data-dam-back-timeline": "1", onClick: function () { if (typeof props.onClearFocusEvent === "function") props.onClearFocusEvent(); } }, icon("back"), "返回进展时间线"),
            h("div", { className: "dam-tl-row", style: { gap: "8px" } },
              d ? h("span", { className: "dam-tl-status-pill" }, statusLabel) : null,
              d ? h("span", { className: "dam-tl-subtle" }, "共 " + (d.totalCheckpoints || items.length) + " 个检查点") : null)),
          focusEv.loading && !d ? h("div", { className: "dam-tl-detail-card" },
              h("div", { className: "dam-tl-subtle" }, "正在打开事件 " + focusEvId + " …")) : null,
          focusEv.error ? h("div", { className: "dam-tl-detail-card", "data-dam-detail-error": "1" },
              h("div", { className: "dam-tl-detail-title", style: { color: "var(--dsw-alias-state-warn-primary)" } }, "未能在当前工作区打开该事件"),
              h("div", { className: "dam-tl-sec-text" }, focusEv.error),
              h("div", { className: "dam-tl-subtle" }, "可能原因：事件属于另一个工作区，或当前会话尚未绑定到对应工作区。")) : null,
          d ? h("div", { className: "dam-tl-detail-card" },
              h("div", { className: "dam-tl-between", style: { alignItems: "flex-start" } },
                h("div", { className: "dam-tl-detail-title" }, d.name || focusEvId),
                logoImg(24)),
              h("div", { className: "dam-tl-subtle" }, "事件编号 " + (d.eventId || focusEvId)),
              d.summary ? h("div", { className: "dam-tl-sec-block" },
                  h("div", { className: "dam-tl-sec-label" }, "事件摘要"),
                  h("div", { className: "dam-tl-sec-text" }, d.summary)) : null,
              hasSec ? h("div", { style: { display: "flex", flexDirection: "column", gap: "7px" } },
                secPairs.map(function (s) {
                  var txt = String((d.sections && d.sections[s.k]) || "").trim();
                  if (!txt) return null;
                  return h("div", { key: s.k, className: "dam-tl-sec-block" },
                    h("div", { className: "dam-tl-sec-label" }, s.label),
                    h("div", { className: "dam-tl-sec-text" }, txt));
                })) : null,
              d.outcome ? h("div", { className: "dam-tl-sec-block" },
                  h("div", { className: "dam-tl-sec-label" }, "最终成果"),
                  h("div", { className: "dam-tl-sec-text" }, d.outcome)) : null) : null,
          d ? h("div", null,
            h("div", { className: "dam-tl-between", style: { padding: "0 2px 8px" } },
              h("h2", { style: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" } }, "检查点时间线（最新在前）"),
              h("span", { className: "dam-tl-subtle" }, items.length + (d.totalCheckpoints > items.length ? " / " + d.totalCheckpoints : "") + " 条")),
            h("div", { className: "dam-tl-detail-cp-list" },
              items.length ? items.map(function (cp, ci) {
                return h("div", { key: cp.key || ci, className: "dam-tl-detail-cp-item", "data-dam-detail-cp": cp.key || String(ci) },
                  h("div", { className: "dam-tl-between" },
                    h("span", { className: "dam-tl-subtle" }, (cp.day || "") + (fmtTime(cp.at) ? " " + fmtTime(cp.at) : "") + (cp.kind ? " · " + cp.kind : "")),
                    h("button", { type: "button", className: "dam-tl-link", style: { fontSize: "11px", flexShrink: 0 }, onClick: function () { openEvidence({ eventId: d.eventId, cpKey: cp.key }, cp.summary || cp.text); } }, "查看原话")),
                  h("div", { style: { fontSize: "12.5px", lineHeight: 1.58, color: "var(--dsw-alias-label-secondary)", overflowWrap: "anywhere", whiteSpace: "pre-wrap" } }, cp.summary || cp.text || "检查点"));
              }) : h("div", { className: "dam-tl-subtle", style: { padding: "8px 2px" } }, "该事件暂无检查点"))) : null
        );
      }

      if (focusEvId) {
        var detailChildren = [
          h("style", { key: "style" }, TIMELINE_CSS_TEXT),
          h("header", { key: "header", className: "dam-tl-header" },
            h("div", { className: "dam-tl-brand" },
              h("span", { className: "dam-tl-mark dam-tl-mark-logo" }, logoImg(20)),
              h("h1", null, "事件详情"))),
          renderDirectEventDetail(),
          detailOverlay
        ];
        if (typeof props.useProjection === "function") detailChildren.push(h(TimelinePlanBridge, { key: "plan-bridge", useProjection: props.useProjection, onPlanChange: function (v) { setHostPlan(v || null); } }));
        return h("div", { className: "dam-tl-root", "data-session-id": sessionId, "data-dam-focus-active": "1", ref: props.rootRef || undefined }, detailChildren);
      }

      var children = [
        h("style", { key: "style" }, TIMELINE_CSS_TEXT)
      ];
      if (typeof props.useProjection === "function") children.push(h(TimelinePlanBridge, { key: "plan-bridge", useProjection: props.useProjection, onPlanChange: function (v) { setHostPlan(v || null); } }));

      children.push(
        h("header", { key: "header", className: "dam-tl-header" },
          h("div", { className: "dam-tl-brand" },
            h("span", { className: "dam-tl-mark dam-tl-mark-logo" }, logoImg(20)),
            h("h1", null, "进展与记忆")),
          h("div", { className: "dam-tl-controls" },
            h("button", { type: "button", className: "dam-tl-action" + (filterOpen ? " dam-tl-active" : ""), "aria-expanded": filterOpen ? "true" : "false", "aria-label": "来源筛选", onClick: function () { setFilterOpen(function (v) { return !v; }); } }, icon("filter"), h("span", null, "来源")),
            h("button", { type: "button", className: "dam-tl-action" + (mode === "checkpoints" ? " dam-tl-active" : ""), "aria-label": mode === "checkpoints" ? "聚合" : "流水", onClick: function () { setMode(mode === "checkpoints" ? "groups" : "checkpoints"); } }, icon(mode === "checkpoints" ? "stack" : "list"), h("span", null, mode === "checkpoints" ? "聚合" : "流水"))),
          filterOpen ? h("div", { className: "dam-tl-filters", role: "region", "aria-label": "筛选来源" },
            h("div", { className: "dam-tl-between", style: { fontSize: "12px", marginBottom: "4px" } }, h("b", null, "展示密度与来源"), h("button", { type: "button", className: "dam-tl-link", onClick: function () { setFilterOpen(false); } }, "完成")),
            h("p", { className: "dam-tl-subtle", style: { marginTop: "4px" } }, "过去记录当前按「" + (mode === "groups" ? "记忆日 × 事件" : "全部检查点流水") + "」展示。点击右上角切换密度。")) : null),
        h("div", { key: "timeline", className: "dam-tl-timeline", ref: timelineRef, tabIndex: 0, "aria-label": "时间轴" },
          futureSection, nowSection,
          h("section", { className: "track dam-tl-track dam-tl-history-track dam-tl-past", "aria-label": "过去记录" },
            h("div", { className: "dam-tl-between", style: { minHeight: "26px" } },
              h("h2", { style: { fontSize: "13px", fontWeight: 600 } }, "过去"),
              h("span", { className: "dam-tl-subtle" }, mode === "checkpoints" ? "全部检查点流水" : "记忆日 × 事件")),
            pastBodyNodes,
            nextCursor && typeof api.fetchSnapshot === "function" ? h("div", { className: "dam-tl-pager" },
              h("button", { type: "button", className: "dam-tl-return", style: { minHeight: "28px", maxWidth: "140px", background: "var(--dsw-alias-bg-layer-1)" }, disabled: paging, onClick: function () {
                if (paging) return;
                setPaging(true);
                Promise.resolve(api.fetchSnapshot({ sessionId: sessionId, mode: mode, cursor: nextCursor, before: nextCursor })).then(function (res) {
                  setPaging(false);
                  if (res && res.history && Array.isArray(res.history.items)) setExtra(function (prev) { return { items: prev.items.concat(res.history.items), nextCursor: res.nextCursor || null }; });
                  else setExtra(function (prev) { return { items: prev.items, nextCursor: null }; });
                }, function () { setPaging(false); });
              } }, paging ? "正在加载…" : "加载更早")) : null)),
        h("footer", { key: "footer", className: "dam-tl-footer" },
          h("button", { type: "button", className: "dam-tl-return", onClick: scrollToNow }, icon("back"), "回到现在")),
        detailOverlay
      );

      return h("div", { className: "dam-tl-root", "data-session-id": sessionId, ref: props.rootRef || undefined }, children);
    }

    function TimelineBody(props) {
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
      NATIVE_VARS_USED: NATIVE_VARS_USED,
      logoImg: logoImg,
      DEFAULT_LOGO_DATA_URI: DEFAULT_LOGO_DATA_URI
    };
  }

  return { createTimelineComponents: createTimelineComponents, GRADE_LABELS: GRADE_LABELS, NATIVE_VARS_USED: NATIVE_VARS_USED, TIMELINE_CSS_TEXT: TIMELINE_CSS_TEXT };
});
