# Discussion 提案 2 —— Timeline 自身的两个 context 也会互相触发重投

> 目标仓库：`deepseek-ai/deepseek-harness`
> 位置：`packages/experimental/timeline/`（Timeline 是**官方包**，不是第三方插件，仓库内没有独立 repo）
> 分类建议：**General** 或 **Ideas**（这是官方包自身的行为观察）
> 标题建议：`Timeline: how much of the plan tree should reach the model on every change?`

---

> ⚠️ **重要提醒**：Timeline 没有独立仓库，它在 `deepseek-ai/deepseek-harness` 的 `packages/experimental/timeline/` 里。
> 所以**第二份不要另开讨论**——会变成对同一仓库的重复提问，容易被维护者合并或忽略。
> 建议做法：**只发提案 1**，把本文件内容作为提案 1 的**一条后续评论**（reply），上下文更完整。
> 若你仍希望单独发，请用下方「独立版」正文。

---

## A. 作为提案 1 的后续评论（推荐）

### 正文（英文，可直接粘贴）

Adding a concrete instance from a shipped package, since it may be more convincing than a hypothetical:

`packages/experimental/timeline` registers **two** `systemPrompt.context()` contributions whose text legitimately varies during normal work:

- `timeline:state` — `src/guidance.ts:49-53`（`required: true`, `order: 120`）. Its `text()` derives from `storage.stateOf(agent.session).view.trees`; it carries the current plan as JSON, so **any task-tree edit changes this section**.
- `timeline:maintenance` — `src/reminders.ts:79-83`（`required: true`, `order: 121`）. Returns `''` until `state.stale >= config.reminderIterations`, then returns a progress-checkpoint reminder. So the section **appears and disappears** as the counter crosses the threshold.

Two consequences follow from whole-array comparison:

1. When the user edits the plan, `timeline:state` changes → a new snapshot is appended containing `timeline:state` **and** every other registered contribution (including any third-party plugin's unchanged text).
2. When `timeline:maintenance` crosses its threshold and starts (or stops) returning text, that section **entering or leaving the array** also changes the array. Combined with `renderContextSections()`'s `.filter(text.length > 0)`, a section toggling between text and `''` is a genuine array change, not a no-op.

So a single timeline warning can re-deliver an unrelated plugin's snapshot, and a plugin's volatile section can re-deliver the whole plan JSON. The amplification runs in both directions.

Is this acceptable for `timeline:state` by design — i.e. is re-sending the plan with every task-tree edit intended? If the plan JSON is considered a must-be-current unit, that is a reasonable product choice; we are asking mainly whether the resulting **cross-contribution** re-delivery is expected, and whether per-`name` retention would be the intended way to avoid it.

If the plan is that `timeline:maintenance` toggles are meant to notify the agent, note that a toggled section and a stable section are indistinguishable at the projection layer — both simply make the array differ.

---

## B. 独立版（若你决定单独发）

### 正文（英文，可直接粘贴）

### Summary

Timeline registers two model-visible `systemPrompt.context()` contributions that both change during normal use. Because `RuntimeContextProjection.project()` compares the entire `sections` array, each such change re-delivers the complete snapshot — including the other contribution, and including contributions registered by any other plugin.

### The two contributions

**`timeline:state`** — `packages/experimental/timeline/src/guidance.ts`, lines 49-53:

```ts
ctx.systemPrompt.context({
  name: 'timeline:state',
  order: 120,
  required: true,
  interpolate: false,
  text: ({ agent, signal }) => {
    if (agent === undefined) return ''
    const saved = signal === undefined ? undefined : snapshots.get(signal)
    if (saved !== undefined) return saved
...
```

Its content derives from the saved task tree, so it changes whenever the plan changes. It is a large JSON payload, so re-sending it is the most expensive single contribution in the aggregate.

**`timeline:maintenance`** — `packages/experimental/timeline/src/reminders.ts`, lines 79-87:

```ts
ctx.systemPrompt.context({
  name: 'timeline:maintenance',
  order: 121,
  required: true,
  interpolate: false,
  text: ({ agent }) => {
    if (agent === undefined || isWorker(agent) || !storage.available(agent.session)) return ''
    const state = activity.get(agent)
    if (state === undefined || state.stale < config.reminderIterations) return ''
    return 'Task progress checkpoint: ...'
  },
})
```

This section toggles between `''` and a reminder as `state.stale` crosses `config.reminderIterations`. `renderContextSections()` filters empty text, so the toggling itself changes the array.

### The interaction

`packages/core/agent-loop/src/runtime-context.ts` (lines 76-92): if `deepEqualJson(previous, sections)` is false, a **complete** snapshot is created and then appended via `agent.ts:449`/`:458` with `surfaceOp: 'append'`. Old snapshots are not positionally replaced, so they remain on the model-visible surface until compaction.

Therefore:
- A plan edit re-delivers the whole aggregate (including unrelated plugins' contributions).
- A third-party plugin's change re-delivers `timeline:state`, i.e. the full plan JSON, even though the plan did not change.
- A maintenance reminder crossing its threshold does the same.

### Questions

1. Is re-sending the complete plan JSON on every task-tree edit intended? If so, is the accompanying re-delivery of unrelated contributions also intended?
2. Would it be reasonable for the Timeline contributions to be compared per `name`, so an unchanged plan is not re-sent when a different contribution changes?
3. Is there a supported way for a contribution to signal 'the previously delivered text is still current' without making the array differ — or is the only option to keep the text byte-identical?
4. Should `timeline:maintenance` toggling between `''` and a reminder be modelled as a separate, lightweight notice channel rather than as a snapshot section?

We are asking about intent and recommended usage, not prescribing a change. Happy to provide request-level measurements from a long session if useful.

---

## 附：两份提案的关系（给你自己看）

**提案 1 是主问题**（宿主机制层），**提案 2 是它的一个实例**（官方包自己受影响）。

| | 提案 1 | 提案 2 |
|---|---|---|
| 层面 | 宿主 `runtime-context` 机制 | 官方 timeline 包的具体行为 |
| 主张 | 整数组去重导致跨插件放大 | timeline 两个 context 也互触发 |
| 独立性 | 可独立成立 | **依赖提案 1 的机制事实** |

**结论**：先发提案 1，观察回应；若维护者确认机制，再以评论形式补 timeline 实例最有说服力。