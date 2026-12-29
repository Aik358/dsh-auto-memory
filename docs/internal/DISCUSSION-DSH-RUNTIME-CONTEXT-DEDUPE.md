# Discussion 提案 1 —— `runtime-context` 的整数组去重导致跨插件互相拖累

> 目标仓库：`deepseek-ai/deepseek-harness`（`has_issues: false`，`has_discussions: true`，只能发 Discussion）
> 分类建议：**Ideas** 或 **Q&A**
> 标题建议：`Cross-plugin re-projection: RuntimeContextProjection compares the entire sections array`

---

## 正文（英文，可直接粘贴）

### Summary

When multiple plugins register `ctx.systemPrompt.context()` at the same time, any single contribution that changes causes **all** contributions to be appended again as a new `runtime-context` snapshot. With N plugins active, one plugin's volatile content amplifies every other plugin's re-delivery.

### Where this happens

`packages/core/agent-loop/src/runtime-context.ts`, `RuntimeContextProjection.project()` (lines 76-92 on `master`):

```ts
project(sections: readonly ContextSnapshotSection[]): UserMessage | undefined {
  const previous = this.retained?.sections
  if (this.retained === undefined && sections.length === 0) return
  if (previous !== undefined && deepEqualJson(previous, sections)) return   // ← whole array
  ...
  const body = sections.map(section => section.text).join('\n\n')
  const snapshot = sections.length === 0 ? CLEARED : `<system-reminder>...${body}...</system-reminder>`
  return createUserMessage({ content: [{ type: 'text', text: snapshot }],
    source: { kind: SOURCE, form: 'snapshot', sections } })
}
```

Comparing the **entire array** is the right call if the snapshot is a single indivisible unit. But `renderContextSections()` (`packages/core/system-prompt/src/index.ts`, lines 395-402) already preserves each contribution's `name`:

```ts
return assembly.contexts.map(context => ({ name: context.name, text: ... }))
  .filter(section => section.text.length > 0)
```

The name is available but not used for deduplication.

### Minimal reproduction

Two contexts are registered:
- `A` returns constant text every step.
- `B` returns different text on successive steps.

Expected: each `B` update appends only the delta for `B`.
Actual: every `B` update appends a new snapshot containing **both A and B**, so `A` is re-delivered each time even though it never changed.

### Why this is not hypothetical: the shipped Timeline package does it

`packages/experimental/timeline` registers two contexts whose text legitimately varies:
- `timeline:state` (`src/guidance.ts`, lines 49-53) — derives from the current task tree; changes whenever the plan changes.
- `timeline:maintenance` (`src/reminders.ts`, lines 79-83) — appears only when `state.stale >= config.reminderIterations`, so it also toggles.

With any third-party plugin also registering a context, a timeline plan update re-delivers that plugin's unchanged snapshot (and vice versa).

### Cost is not bounded by the per-snapshot size

`Session.append('user/message', context, { surfaceOp: 'append' })` is used in `packages/core/agent-loop/src/agent.ts` (lines 449 and 458) — the new snapshot is **appended**, not positionally replaced. Old snapshots stay on the model-visible surface until compaction.

So the accumulated `runtime-context` content grows with the number of changes, roughly O(changes), and every subsequent request pays for all of it. Under the shipped TokenMeter heuristic (`packages/.../token-meter/src/estimate.ts`: `ceil(len/4) + 4 block + 4 role`), a 700-character snapshot priced ~231 tokens; 100 changes leave ~23k tokens of history and ~1.16M tokens of cumulative input exposure across those 100 requests.

Compaction (`compaction-basic`) does reclaim older ranges — `region.ts` protects only surface node 0 and can summarise `runtime-context` messages — but it does not make re-delivery free, and it costs a summarisation call.

### Questions

1. Is whole-array comparison the intended contract, i.e. is a `runtime-context` snapshot deliberately an indivisible unit that must be replaced wholesale?
2. Would comparing retained contributions **per `name`** (only the changed contribution's text re-sent, unchanged ones marked as still-valid) fit the existing snapshot-replacement semantics? If not, what breaks — e.g. how should a contribution that disappears be signalled as retired?
3. For a plugin whose content legitimately changes often, what is the supported path today? We found:
   - `agent.inject(message)` — bypasses this projection, but has no text deduplication, and calling it inside `agent/pre-step` lands in the **next** step because the inbox claim precedes hook dispatch.
   - `systemPrompt.section()` — deduplicates per `name` via `admission.ts`, but each update is still an appended `system/message`.
   - low-level `Session.append(..., { surfaceOp: 'replace', startSeq, endSeq })` — bounded updates are possible, but the plugin must track every shadowed seq, and replacing an earlier node invalidates prefix-cache reuse from that point.
   - `session-reference` / `plugin-reference` sources exist, but they appear purpose-bound to explicit cross-session and plugin mentions rather than to arbitrary plugin-owned dynamic context.

We are asking to confirm the intended design and the recommended usage — not to prescribe a particular change. If whole-array comparison is deliberate, documenting the resulting O(changes) accumulation and the recommended mitigation for plugins with volatile content would already help.

### Disclosure

We also found a workaround in our own integration: we appended a monotonically increasing marker to make an otherwise identical scheduled reminder differ and survive deduplication. That was consumer-side noise, it worsened the accumulation, and we removed it. We are not presenting it as host-caused.

Thank you.

---

## 附：可复算证据（供你核对，不必粘进 Discussion）

| 事实 | 公开路径 | 行号 |
|---|---|---|
| 整数组 deepEqual | `packages/core/agent-loop/src/runtime-context.ts` | 76-92 |
| name 保留但不去重 | `packages/core/system-prompt/src/index.ts` | 395-402 |
| append 而非 replace | `packages/core/agent-loop/src/agent.ts` | 449, 458 |
| timeline:state 可变 | `packages/experimental/timeline/src/guidance.ts` | 49-53 |
| timeline:maintenance 条件式 | `packages/experimental/timeline/src/reminders.ts` | 79-83 |

**已验证**：以上四份公开源码我用 `raw.githubusercontent.com/.../master/...` 实际抓取过，`project()` 行号与本地 0.3.0-rc.4 asar **完全一致**。