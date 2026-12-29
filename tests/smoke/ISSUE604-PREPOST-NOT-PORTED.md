# 不移植：smoke-test-issue604-prepost-comparison.mjs

**结论**：该套件是**候选线专属**的「改动前/改动后」对比装置，不移植到 preview 集成树。

## 理由（可复算）

1. 它把公开基线提交 `9de89105`（3.4.9）的 `lib/index.js` 用 `git show` 取出，重写 import 到当前树后加载，
   再与当前树的 `runSubagentOutcomePre` 行为作对照。
2. 3.4.9 的 `lib/rules-layer.js` 导出 `hasStableEventizedContentPre`；**preview 线的 rules-layer 没有该导出**
   （preview HEAD 6b3d87aa 是 3.4.4 血缘）。
3. 因此基线模块在 preview 树上必然 `SyntaxError: does not provide an export named 'hasStableEventizedContentPre'`，
   属**结构性前提不成立**，不是产品缺陷；强行改基线文本等于伪造对照。

## 仍然保留的等价验收

同一批 #604 语义已由下列套件在 preview 树上直接验收（不依赖历史基线）：

- `smoke-test-issue604-implementation-selection.mjs`（9/0）：实现发现与选择、dispatch 与 LLM provider 命名空间分离。
- `smoke-test-issue604-rc1-receipts.mjs`（11/0）：RC1 终态回执、refusal/blocked/cancel/timeout 分档、诊断脱敏与限长。
- `smoke-test-issue604-rc1-native-contract.mjs`（exit 0）：RC1 原生契约（扁平 parent、result 形状、getProvider）。
