# feat: add `memoryToolSet: 'full' | 'lite'` to shrink the model-facing tool surface

Associated issue: see `ISSUE-dsh-auto-memory-deferLoading.md` in this folder (will be linked after the issue is opened).

## What

Adds one config key `memoryToolSet` (default `'full'`). When set to `'lite'`, the plugin skips registering 7 low-frequency memory tools at `ctx.tools.register` time:

`memory_maintain`, `memory_consolidate`, `memory_upgrade`, `memory_conflict`, `memory_external`, `memory_procedure_list`, `memory_status`

`memory_reflect` is deliberately kept (the daily-reflection flow depends on it).

## Why

On DSH 0.4.0-rc.2 the 18 `memory_*` tool definitions cost ≈11.2K tokens **per request** (59% of all tool definitions in a typical profile). The 7 tools above are "低频维护" / one-off per the plugin's own GUIDANCE and account for ≈2.1K tokens. `deferLoading: true` was tested and is a no-op on `openai-completions` routes (see issue for the experiment), so a registration-time switch is the only effective option.

## Changes

- `lib/index.js`
  - new constant `MEMORY_TOOLSET_LITE_HIDDEN` (7 names) with rationale
  - `DEFAULT_CONFIG.memoryToolSet: 'full'` (so it passes the POST /config whitelist)
  - registration loop registers `_registeredTools` (filtered only when `lite`)
  - ready log reports the registered count and appends ` (lite)` when active

Diff: +27 / −2, one file. No build step (`lib/` is the source).

## Compatibility

- Default behaviour is unchanged: with `'full'` the filter is never applied, so the "20 工具硬约束" and every existing test remain as-is.
- The key is read once at registration time; changing it needs a plugin reload / restart (documented in the JSDoc).

## Verification (local, DSH 0.4.0-rc.2, web profile)

| | tools | `memory_*` | `memory_*` ≈tok | all tools ≈tok |
|---|---|---|---|---|
| full | 58 | 18 | 11,160 | 19,864 |
| lite | 51 | 11 | 9,024 | 17,728 |

`node --check lib/index.js` passes; plugin boots with `ready: engine + 15 tools (lite)`; `memory_event` / `memory_recall` / BGE-M3 sidecar all verified working after the change.
